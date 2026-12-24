// Host/actor boundary for a deliberately separate Preview-only deployment.
// Not the production index.ts. All caller identity comes from verified Auth.
import {createHandler, Failure, type HandlerDeps} from "./handler.ts";
import {configFrom, object, UUID, type OAuth} from "./oidc.ts";

export const PREVIEW_PROJECT = "https://udsvbdusippbtoppkteq.supabase.co";
export const PREVIEW_ORIGIN = "https://dragosvsegda-account-preview.dragoshrughina.workers.dev";
export const PREVIEW_CALLBACK = PREVIEW_ORIGIN + "/account.html?telegram=callback";
export const PREVIEW_ACTOR_KEY = "TELEGRAM_PREVIEW_QA_USER_ID";
type Env = (key:string)=>string|undefined;
export type PreviewSettings = Readonly<{actorId:string; origin:string; oauth:OAuth|null}>;

export function previewSettings(read:Env):PreviewSettings|null {
  const project = read("SUPABASE_URL");
  const actor = read(PREVIEW_ACTOR_KEY);
  // A wrong project/host, absent/malformed QA actor, or unapproved redirect
  // leaves the whole adapter disabled before creating a privileged client.
  if (project !== PREVIEW_PROJECT && project !== PREVIEW_PROJECT+"/") return null;
  if (read("TELEGRAM_WEB_ORIGIN") !== PREVIEW_ORIGIN || !actor || !UUID.test(actor)) return null;
  // This fixture intentionally never loads owner-specific environment values.
  const cfg=configFrom(name=>name.startsWith("TELEGRAM_ADMIN_")?undefined:read(name));
  if (cfg.origin !== PREVIEW_ORIGIN || cfg.oauth && cfg.oauth.redirectUri !== PREVIEW_CALLBACK) return null;
  return Object.freeze({actorId:actor.toLowerCase(),origin:PREVIEW_ORIGIN,oauth:cfg.oauth});
}

type PreviewDeps = {
  // Production fixture's concrete adapter calls ONLY service.auth.getUser(token).
  getVerifiedUserId:(token:string)=>Promise<string|null>;
  rpc:HandlerDeps["rpc"];
  exchange:HandlerDeps["exchange"];
};
const SELF_RPCS = new Set([
  "telegram_link_status", "telegram_link_start", "telegram_link_claim",
  "telegram_link_complete", "telegram_link_abort", "telegram_link_unlink",
]);

export function createPreviewHandler(settings:PreviewSettings|null,deps:PreviewDeps) {
  return createHandler(
    settings ? {origin:settings.origin,oauth:settings.oauth} : {origin:null,oauth:null},
    {
      async identify(token,admin) {
        // Skip verification/upstream calls entirely for any admin operation.
        if (!settings || admin) return null;
        const verified=await deps.getVerifiedUserId(token);
        if (typeof verified!=="string" || !UUID.test(verified) ||
            verified.toLowerCase()!==settings.actorId) return null;
        return {id:settings.actorId,kind:"supabase_user"};
      },
      async rpc(name,args) {
        // Defense-in-depth: no administrative or arbitrary actor RPC can get
        // to the service-role adapter, even if the shared handler later changes.
        if (!settings || !SELF_RPCS.has(name) || args.p_actor!==settings.actorId)
          throw new Failure("UNAUTHORIZED");
        // First acceptance is deliberately without phone scope. Reject
        // opt-in explicitly; never pretend to honor it or silently downgrade.
        if ((name==="telegram_link_start" && args.p_phone!==false) ||
            (name==="telegram_link_complete" && args.p_phone_masked!==null))
          throw new Failure("PREVIEW_PHONE_DISABLED");
        const result=await deps.rpc(name,args);
        // Do not exchange an older consented attempt if one unexpectedly
        // exists: unlink clears its exact actor's attempt during cleanup.
        if (name==="telegram_link_claim" && object(result) && result.phoneConsent===true)
          throw new Failure("PREVIEW_PHONE_DISABLED");
        return result;
      },
      async exchange(config,code,verifier,nonce) {
        if (!settings || !settings.oauth || config!==settings.oauth)
          throw new Failure("DISABLED");
        return await deps.exchange(config,code,verifier,nonce);
      },
    },
  );
}

// Supabase API requests carry an Auth bearer / service credential. Never
// follow redirects or send those credentials to a different origin.
export function previewFetch(input:RequestInfo|URL,init?:RequestInit):Promise<Response> {
  const req=new Request(input,init);
  const u=new URL(req.url);
  if (u.origin!==PREVIEW_PROJECT || u.username || u.password)
    return Promise.reject(Error("PREVIEW_DESTINATION_DENIED"));
  return fetch(new Request(req,{redirect:"error",credentials:"omit",referrerPolicy:"no-referrer"}));
}
