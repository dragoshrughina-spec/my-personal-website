import { authorizationUrl, B64URL43, limitedText, object, randomToken, stateDigest, telegramIdentity, UUID, type OAuth } from "./oidc.ts";
import type { JWTPayload } from "npm:jose@6.2.19";

export type Actor = { id: string; kind: "supabase_user" | "firebase_owner" };
export type HandlerDeps = {
  identify: (token:string, allowOwner:boolean) => Promise<Actor|null>;
  rpc: (name:string,args:Record<string,unknown>) => Promise<unknown>;
  exchange: (config:OAuth,code:string,verifier:string,nonce:string) => Promise<JWTPayload>;
};
const statuses = {
  // Fixture-only error: first hosted test does not request phone access.
  PREVIEW_PHONE_DISABLED:400,
  DISABLED:503, UNAUTHORIZED:401, NOT_ELIGIBLE:403, INVALID:400, STATE_EXPIRED:409,
  TELEGRAM_UNAVAILABLE:409, ALREADY_LINKED:409, UPSTREAM:502, UNAVAILABLE:503, RATE_LIMITED:429,
} as const;
export type ErrorCode=keyof typeof statuses;
export class Failure extends Error {
  constructor(readonly code:ErrorCode) { super(code); }
}
export function rpcFailure(message:unknown):Failure {
  return new Failure(typeof message==="string" && Object.hasOwn(statuses,message) ? message as ErrorCode:"UNAVAILABLE");
}
const exact = (v:Record<string,unknown>, fields:string[]) => Object.keys(v).every(k=>fields.includes(k));
const validDate=(v:unknown):v is string=>typeof v==="string" && v.length<=64 && Number.isFinite(Date.parse(v));
function summarize(value:unknown) {
  if(!object(value)||!Object.hasOwn(value,"link"))throw new Failure("UNAVAILABLE");
  const x=value.link;if(x===null)return null;
  if(!object(x) || !(x.telegramId===null||typeof x.telegramId==="string"&&/^[1-9][0-9]{0,19}$/.test(x.telegramId)) ||
    !(x.username===null||typeof x.username==="string"&&/^[A-Za-z0-9_]{1,32}$/.test(x.username)) ||
    !(x.phoneMasked===null||typeof x.phoneMasked==="string"&&/^••••[0-9]{4}$/.test(x.phoneMasked)) ||
    typeof x.phoneVerified!=="boolean" || x.phoneVerified!==(x.phoneMasked!==null) || !validDate(x.linkedAt)) {
    throw new Failure("UNAVAILABLE");
  }
  // Explicit projection: even an unexpected RPC field cannot leak a subject,
  // token, code verifier, full phone, or another user's metadata.
  return {telegramId:x.telegramId,username:x.username,phoneVerified:x.phoneVerified,phoneMasked:x.phoneMasked,linkedAt:x.linkedAt};
}

export function createHandler(config:{origin:string|null;oauth:OAuth|null},deps:HandlerDeps) {
  return async function handle(request:Request):Promise<Response>{
    const origin=request.headers.get("Origin");
    const cors=!!config.origin&&origin===config.origin;
    const headers=new Headers({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Vary":"Origin"});
    if(cors){
      headers.set("Access-Control-Allow-Origin",origin!);
      headers.set("Access-Control-Allow-Methods","POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers","authorization, apikey, content-type, x-client-info");
    }
    const reply=(body:unknown,status=200)=>Response.json(body,{status,headers});
    try {
      if(!config.origin)throw new Failure("DISABLED");
      if(!cors)throw new Failure("UNAUTHORIZED");
      if(request.method==="OPTIONS") {
        if(request.headers.get("Access-Control-Request-Method")!=="POST")return reply({ok:false,error:"INVALID"},405);
        return new Response(null,{status:204,headers});
      }
      if(request.method!=="POST")return reply({ok:false,error:"INVALID"},405);
      if(new URL(request.url).search)throw new Failure("INVALID"); // secrets/codes go only in POST body.
      const auth=request.headers.get("Authorization")??"";
      if(auth.length>8192||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(auth))
        throw new Failure("UNAUTHORIZED");
      const tipo=request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
      if(tipo!=="application/json")throw new Failure("INVALID");
      let body:unknown;
      try{body=JSON.parse(await limitedText(request,8192));}catch{throw new Failure("INVALID");}
      if(!object(body)||typeof body.action!=="string")throw new Failure("INVALID");
      const admin=body.action==="admin-status";
      const actor=await deps.identify(auth.slice(7),admin);
      if(!actor || (actor.kind==="firebase_owner"&&!admin) ||
        (actor.kind==="supabase_user"&&!UUID.test(actor.id)))throw new Failure("UNAUTHORIZED");
      const status=(x:unknown)=>reply({ok:true,link:summarize(x),enabled:!!config.oauth});
      switch(body.action){
        case "status":
          if(!exact(body,["action"]))throw new Failure("INVALID");
          return status(await deps.rpc("telegram_link_status",{p_actor:actor.id}));
        case "admin-status":
          if(!exact(body,["action","userId"])||typeof body.userId!=="string"||!UUID.test(body.userId))
            throw new Failure("INVALID");
          return status(await deps.rpc("telegram_link_admin_status",{p_actor:actor.id,p_kind:actor.kind,p_target:body.userId}));
        case "unlink":
          if(!exact(body,["action","confirm"])||body.confirm!==true)throw new Failure("INVALID");
          return status(await deps.rpc("telegram_link_unlink",{p_actor:actor.id}));
        case "start": {
          if(!exact(body,["action","phoneConsent","replace"]) ||
            (Object.hasOwn(body,"phoneConsent")&&typeof body.phoneConsent!=="boolean") ||
            (Object.hasOwn(body,"replace")&&typeof body.replace!=="boolean"))throw new Failure("INVALID");
          if(!config.oauth)throw new Failure("DISABLED");
          const state=randomToken(),nonce=randomToken(),verifier=randomToken();
          const phoneConsent=body.phoneConsent===true;
          const result=await deps.rpc("telegram_link_start",{p_actor:actor.id,p_attempt:crypto.randomUUID(),
            p_state_digest:await stateDigest(state),p_nonce:nonce,p_verifier:verifier,
            p_phone:phoneConsent,p_replace:body.replace===true});
          if(!object(result)||!validDate(result.expiresAt))throw new Failure("UNAVAILABLE");
          const url=await authorizationUrl(config.oauth,state,nonce,verifier,phoneConsent);
          return reply({ok:true,authorizationUrl:url,expiresAt:result.expiresAt});
        }
        case "finish": {
          if(!exact(body,["action","code","state"])||typeof body.state!=="string"||!B64URL43.test(body.state)||
            typeof body.code!=="string"||body.code.length<1||body.code.length>2048||/[^\x21-\x7e]/.test(body.code))
            throw new Failure("INVALID");
          if(!config.oauth)throw new Failure("DISABLED");
          const claim=await deps.rpc("telegram_link_claim",{p_actor:actor.id,p_state_digest:await stateDigest(body.state)});
          if(!object(claim)||typeof claim.attemptId!=="string"||!UUID.test(claim.attemptId)||
            typeof claim.nonce!=="string"||!B64URL43.test(claim.nonce)||typeof claim.verifier!=="string"||
            !B64URL43.test(claim.verifier)||typeof claim.phoneConsent!=="boolean")throw new Failure("UNAVAILABLE");
          try {
            let identity;
            try {
              const verified=await deps.exchange(config.oauth,body.code,claim.verifier,claim.nonce);
              identity=telegramIdentity(verified,claim.phoneConsent);
            } catch { throw new Failure("UPSTREAM"); }
            return status(await deps.rpc("telegram_link_complete",{p_actor:actor.id,p_attempt:claim.attemptId,
              p_subject:identity.subject,p_telegram_id:identity.telegramId,p_username:identity.username,
              p_phone_masked:identity.phoneMasked}));
          } catch (err) {
            // Never retry an OAuth code. Abort only the exact claimed attempt;
            // an intervening new start/unlink must not be deleted by late response.
            try{await deps.rpc("telegram_link_abort",{p_actor:actor.id,p_attempt:claim.attemptId});}catch{/* expires naturally */}
            throw err;
          }
        }
        default: throw new Failure("INVALID");
      }
    }catch(err){
      const code=err instanceof Failure?err.code:"UNAVAILABLE";
      return reply({ok:false,error:code},statuses[code]);
    }
  };
}
