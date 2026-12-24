import assert from "node:assert/strict";
import {Failure} from "./handler.ts";
import {createPreviewHandler, PREVIEW_ACTOR_KEY, PREVIEW_CALLBACK, PREVIEW_ORIGIN, PREVIEW_PROJECT, previewFetch, previewSettings} from "./preview-guard.ts";
import {stateDigest} from "./oidc.ts";

const USER_A="00000000-0000-4000-8000-000000000001";
const USER_B="00000000-0000-4000-8000-000000000002";
const TOKEN_A="fixture.auth.a",TOKEN_B="fixture.auth.b",UNKNOWN="fixture.auth.unknown";
const SOURCE_FIXTURE={
  SUPABASE_URL:PREVIEW_PROJECT,
  TELEGRAM_WEB_ORIGIN:PREVIEW_ORIGIN,
  [PREVIEW_ACTOR_KEY]:USER_A,
  TELEGRAM_LINK_ENABLED:"1",
  TELEGRAM_CLIENT_ID:"123456789",
  TELEGRAM_CLIENT_SECRET:"synthetic-only-fixture-configuration",
  TELEGRAM_REDIRECT_URI:PREVIEW_CALLBACK,
};
const config=(changes:Record<string,string|undefined>={})=>{
  const fixture:Record<string,string|undefined>={...SOURCE_FIXTURE,...changes};
  return previewSettings(name=>{
    assert.ok(!name.startsWith("TELEGRAM_ADMIN_"),"fixture must not read admin config");
    return fixture[name];
  });
};
const request=(body:unknown,token=TOKEN_A,origin=PREVIEW_ORIGIN)=>new Request(
  PREVIEW_PROJECT+"/functions/v1/telegram-link",{
    method:"POST",headers:{Origin:origin,"Content-Type":"application/json",Authorization:"Bearer "+token},
    body:JSON.stringify(body),
  });
const asData=async(r:Response)=>({status:r.status,data:await r.json()});
const status={action:"status"};
const start={action:"start",phoneConsent:false,replace:false};
const unlink={action:"unlink",confirm:true};

Deno.test("wrong/missing project, origin, or actor denies all actions before Auth/RPC",async()=>{
  const disabledChanges:Record<string,string|undefined>[]=[
    {SUPABASE_URL:undefined},
    {SUPABASE_URL:"https://other.invalid"},
    {SUPABASE_URL:PREVIEW_PROJECT+"/extra"},
    {[PREVIEW_ACTOR_KEY]:undefined},
    {[PREVIEW_ACTOR_KEY]:"not-a-uuid"},
    {[PREVIEW_ACTOR_KEY]:USER_A+","+USER_B},
    {TELEGRAM_WEB_ORIGIN:"https://other.invalid"},
    {TELEGRAM_WEB_ORIGIN:undefined},
  ];
  for (const change of disabledChanges) {
    const cfg=config(change);
    assert.equal(cfg,null);
    let calls=0;
    const h=createPreviewHandler(cfg,{
      getVerifiedUserId:async()=>{calls++;throw Error("unexpected Auth");},
      rpc:async()=>{calls++;throw Error("unexpected RPC");},
      exchange:async()=>{calls++;throw Error("unexpected exchange");},
    });
    for (const body of [status,start,unlink,{action:"finish",state:"A".repeat(43),code:"synthetic"},{action:"admin-status",userId:USER_A}])
      assert.equal((await asData(await h(request(body)))).data.error,"DISABLED");
    assert.equal(calls,0);
  }
});

Deno.test("disabled OAuth allows only selected actor status/unlink, never start/finish/admin",async()=>{
  const cfg=config({TELEGRAM_LINK_ENABLED:"0"});
  assert.ok(cfg);assert.equal(cfg.oauth,null);
  const calls:Array<{name:string,args:Record<string,unknown>}>=[];
  let verifiedCalls=0;
  const h=createPreviewHandler(cfg,{
    getVerifiedUserId:async token=>{verifiedCalls++;return token===TOKEN_A?USER_A:token===TOKEN_B?USER_B:null;},
    rpc:async(name,args)=>{calls.push({name,args});return{link:null};},
    exchange:async()=>{throw Error("no exchange in disabled mode");},
  });
  assert.deepEqual(await asData(await h(request(status))),{status:200,data:{ok:true,link:null,enabled:false}});
  const deniedStart=await asData(await h(request(start)));
  assert.equal(deniedStart.data.error,"DISABLED");
  assert.equal((await asData(await h(request({action:"finish",code:"synthetic",state:"A".repeat(43)})))).data.error,"DISABLED");
  for(const token of [TOKEN_B,UNKNOWN]){
    assert.equal((await h(request(status,token))).status,401);
    assert.equal((await h(request(start,token))).status,401);
    assert.equal((await h(request(unlink,token))).status,401);
  }
  const beforeAdmin=verifiedCalls;
  assert.equal((await h(request({action:"admin-status",userId:USER_A}))).status,401);
  assert.equal(verifiedCalls,beforeAdmin,"admin must not invoke Auth");
  assert.equal((await h(request(status,TOKEN_A,"https://other.invalid"))).status,401);
  assert.equal((await h(request({action:"status",p_actor:USER_B}))).status,400);
  assert.deepEqual(await asData(await h(request(unlink))),{status:200,data:{ok:true,link:null,enabled:false}});
  assert.deepEqual(calls,[
    {name:"telegram_link_status",args:{p_actor:USER_A}},
    {name:"telegram_link_unlink",args:{p_actor:USER_A}},
  ]);
});

Deno.test("synthetic complete/rollback exercise real shared handler for one actor only",async()=>{
  const cfg=config();assert.ok(cfg?.oauth);
  type Attempt=Record<string,unknown>;
  let pending:Attempt|null=null,link:Record<string,unknown>|null=null;
  let exchangeCount=0;
  const calls:string[]=[];
  const deps={
    getVerifiedUserId:async(token:string)=>token===TOKEN_A?USER_A:token===TOKEN_B?USER_B:null,
    rpc:async(name:string,args:Record<string,unknown>)=>{
      assert.equal(args.p_actor,USER_A);
      calls.push(name);
      if(name==="telegram_link_start"){pending={...args};return{expiresAt:new Date(Date.now()+300000).toISOString()};}
      if(name==="telegram_link_claim"){
        if(!pending||pending.p_state_digest!==args.p_state_digest||pending.claimed)throw new Failure("STATE_EXPIRED");
        pending.claimed=true;
        return{attemptId:pending.p_attempt,nonce:pending.p_nonce,verifier:pending.p_verifier,phoneConsent:pending.p_phone};
      }
      if(name==="telegram_link_complete"){
        assert.equal(args.p_phone_masked,null);
        link={telegramId:args.p_telegram_id,username:args.p_username,linkedAt:new Date().toISOString()};
        pending=null;return{link};
      }
      if(name==="telegram_link_abort"){pending=null;return true;}
      if(name==="telegram_link_status")return{link};
      if(name==="telegram_link_unlink"){pending=link=null;return{link:null};}
      throw Error("unexpected fixture operation");
    },
    exchange:async(_oauth:unknown,code:string,verifier:string,nonce:string)=>{
      assert.ok(pending);
      assert.equal(code,"synthetic-code");assert.equal(verifier,pending.p_verifier);assert.equal(nonce,pending.p_nonce);
      exchangeCount++;
      return{sub:"synthetic-user",id:12345,preferred_username:"synthetic",phone_number:"12025550123",phone_number_verified:true};
    },
  };
  const h=createPreviewHandler(cfg,deps);
  assert.deepEqual(await asData(await h(request({...start,phoneConsent:true}))),{status:400,data:{ok:false,error:"INVALID"}});
  assert.deepEqual(calls,[],"phone consent must never create an attempt");
  assert.equal((await h(request(start,TOKEN_B))).status,401);
  const begin=await asData(await h(request(start)));assert.equal(begin.status,200);
  const url=new URL(begin.data.authorizationUrl);
  assert.equal(url.searchParams.get("redirect_uri"),PREVIEW_CALLBACK);
  assert.equal(url.searchParams.get("scope"),"openid profile");
  const state=url.searchParams.get("state")!;assert.ok(pending);
  const started:Attempt=pending;
  assert.equal(await stateDigest(state),started.p_state_digest);
  const finish={action:"finish",code:"synthetic-code",state};
  assert.equal((await h(request(finish,TOKEN_B))).status,401);
  assert.equal(exchangeCount,0);
  const done=await asData(await h(request(finish)));assert.equal(done.status,200);assert.deepEqual(Object.keys(done.data.link).sort(),["linkedAt","username"]);assert.equal(done.data.link.username,"synthetic");
  assert.equal(exchangeCount,1);
  assert.equal((await h(request(unlink,TOKEN_B))).status,401);
  assert.equal((await h(request({action:"admin-status",userId:USER_A}))).status,401);

  // Operational rollback: turn off new links and completion; exact actor can
  // inspect/unlink their old record. Other fixture's account remains denied.
  const off=config({TELEGRAM_LINK_ENABLED:"0"});assert.ok(off);
  const rollback=createPreviewHandler(off,deps);
  const disabledStatus=await asData(await rollback(request(status)));
  assert.equal(disabledStatus.data.enabled,false);
  assert.deepEqual(Object.keys(disabledStatus.data.link).sort(),["linkedAt","username"]);
  assert.equal((await asData(await rollback(request(start)))).data.error,"DISABLED");
  assert.equal((await asData(await rollback(request(finish)))).data.error,"DISABLED");
  assert.equal((await rollback(request(status,TOKEN_B))).status,401);
  assert.deepEqual(await asData(await rollback(request(unlink))),{status:200,data:{ok:true,link:null,enabled:false}});
  assert.equal(exchangeCount,1);
  assert.deepEqual(calls,["telegram_link_start","telegram_link_claim","telegram_link_complete","telegram_link_status","telegram_link_unlink"]);
});

Deno.test("an unexpectedly pre-existing phone-consented attempt cannot reach the provider",async()=>{
  const cfg=config();assert.ok(cfg?.oauth);
  let exchanges=0;
  const calls:string[]=[];
  const h=createPreviewHandler(cfg,{
    getVerifiedUserId:async()=>USER_A,
    rpc:async(name,args)=>{
      assert.equal(args.p_actor,USER_A);
      calls.push(name);
      return {attemptId:USER_A,nonce:"N".repeat(43),verifier:"C".repeat(43),phoneConsent:true};
    },
    exchange:async()=>{exchanges++;throw Error("must never exchange consented code");},
  });
  const res=await asData(await h(request({action:"finish",code:"synthetic",state:"A".repeat(43)})));
  assert.equal(res.data.error,"INVALID");assert.equal(exchanges,0);
  assert.deepEqual(calls,["telegram_link_claim"]);
});

Deno.test("invalid callback config fails closed; SDK transport denies external destinations",async()=>{
  const bad=config({TELEGRAM_REDIRECT_URI:PREVIEW_ORIGIN+"/other"});
  assert.ok(bad);assert.equal(bad.oauth,null);
  const realFetch=globalThis.fetch;
  let fetchCount=0;
  try{
    globalThis.fetch=async(input,init)=>{
      fetchCount++;
      const req=new Request(input,init);
      assert.equal(new URL(req.url).origin,PREVIEW_PROJECT);
      assert.equal(req.redirect,"error");assert.equal(req.credentials,"omit");assert.equal(req.referrerPolicy,"no-referrer");
      return Response.json({ok:true});
    };
    await assert.rejects(()=>previewFetch("https://other.invalid/auth/v1/user"));
    assert.equal(fetchCount,0);
    assert.equal((await previewFetch(PREVIEW_PROJECT+"/auth/v1/user")).status,200);
    assert.equal(fetchCount,1);
  }finally{globalThis.fetch=realFetch;}
});

Deno.test("hard-disabled installation entry reads no environment and cannot call Auth or RPC",async()=>{
  const originalServe=Deno.serve,originalFetch=globalThis.fetch,originalEnvGet=Deno.env.get;
  let mounted:((req:Request)=>Promise<Response>)|undefined;
  let upstreamCalls=0,envReads=0;
  try{
    Object.defineProperty(Deno,"serve",{configurable:true,value:(fn:typeof mounted)=>{mounted=fn;return {};}});
    Object.defineProperty(Deno.env,"get",{configurable:true,value:()=>{envReads++;throw Error("environment access forbidden in disabled install");}});
    globalThis.fetch=async()=>{upstreamCalls++;throw Error("must not use network");};
    await import("./install-disabled.ts");assert.ok(mounted);
    const h:(r:Request)=>Promise<Response>=mounted;
    const preflight=await h(new Request(PREVIEW_PROJECT+"/functions/v1/telegram-link",{
      method:"OPTIONS",headers:{Origin:PREVIEW_ORIGIN,"Access-Control-Request-Method":"POST"},
    }));
    assert.equal(preflight.status,503);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"),null);
    assert.equal(preflight.headers.get("Cache-Control"),"no-store");
    for(const body of [status,start,unlink,{action:"finish",code:"synthetic",state:"A".repeat(43)},{action:"admin-status",userId:USER_A}])
      assert.deepEqual(await asData(await h(request(body))),{status:503,data:{ok:false,error:"DISABLED"}});
    assert.equal(envReads,0);assert.equal(upstreamCalls,0);
  }finally{
    globalThis.fetch=originalFetch;Object.defineProperty(Deno,"serve",{configurable:true,value:originalServe});
    Object.defineProperty(Deno.env,"get",{configurable:true,value:originalEnvGet});
  }
});

Deno.test("actual mounted index without configured QA UID is disabled even when link flag is on",async()=>{
  const env:Record<string,string>={...SOURCE_FIXTURE,SUPABASE_SERVICE_ROLE_KEY:"synthetic-service"};
  const keys=Object.keys(env);
  const originalServe=Deno.serve,originalFetch=globalThis.fetch;
  let mounted:((req:Request)=>Promise<Response>)|undefined;
  let upstreamCalls=0;
  try{
    for(const [key,value] of Object.entries(env)){if(key!==PREVIEW_ACTOR_KEY)Deno.env.set(key,value);}
    Deno.env.delete(PREVIEW_ACTOR_KEY);
    Object.defineProperty(Deno,"serve",{configurable:true,value:(fn:typeof mounted)=>{mounted=fn;return {};}});
    globalThis.fetch=async()=>{upstreamCalls++;throw Error("fixture must not use network");};
    await import("./index.ts?disabled-fixture");assert.ok(mounted);
    const h:(r:Request)=>Promise<Response>=mounted;
    assert.deepEqual(await asData(await h(request(status))),{status:503,data:{ok:false,error:"DISABLED"}});
    assert.deepEqual(await asData(await h(request(start))),{status:503,data:{ok:false,error:"DISABLED"}});
    assert.equal(upstreamCalls,0);
  }finally{
    globalThis.fetch=originalFetch;Object.defineProperty(Deno,"serve",{configurable:true,value:originalServe});
    for(const key of keys)Deno.env.delete(key);
  }
});

Deno.test("actual mounted index verifies Auth on exact Preview project, rejects other actor and admin before RPC",async()=>{
  // The test launcher clears the process environment and denies external
  // networks. Only these synthetic runtime fixture values are set.
  const env={...SOURCE_FIXTURE,TELEGRAM_LINK_ENABLED:"0",SUPABASE_SERVICE_ROLE_KEY:"fixture-service"};
  const keys=Object.keys(env);
  const originalServe=Deno.serve,originalFetch=globalThis.fetch;
  let mounted:((req:Request)=>Promise<Response>)|undefined;
  const paths:string[]=[];
  try{
    for(const [key,value] of Object.entries(env))Deno.env.set(key,value);
    Object.defineProperty(Deno,"serve",{configurable:true,value:(fn:typeof mounted)=>{mounted=fn;return {};}});
    globalThis.fetch=async(input,init)=>{
      const req=new Request(input,init),url=new URL(req.url);
      assert.equal(url.origin,PREVIEW_PROJECT);assert.equal(req.redirect,"error");
      paths.push(url.pathname);
      if(url.pathname==="/auth/v1/user"){
        const token=req.headers.get("Authorization");
        if(token==="Bearer "+TOKEN_A)return Response.json({id:USER_A});
        if(token==="Bearer "+TOKEN_B)return Response.json({id:USER_B});
        return Response.json({message:"synthetic denied"},{status:401});
      }
      if(url.pathname==="/rest/v1/rpc/telegram_link_status"){
        assert.equal(req.headers.get("Authorization"),"Bearer fixture-service");
        assert.deepEqual(await req.json(),{p_actor:USER_A});return Response.json({link:null});
      }
      throw Error("unexpected network path");
    };
    await import("./index.ts");assert.ok(mounted);
    const h:(r:Request)=>Promise<Response>=mounted;
    assert.deepEqual(await asData(await h(request(status))),{status:200,data:{ok:true,link:null,enabled:false}});
    assert.equal((await h(request(status,TOKEN_B))).status,401);
    assert.equal((await h(request({action:"admin-status",userId:USER_A}))).status,401);
    assert.deepEqual(paths,["/auth/v1/user","/rest/v1/rpc/telegram_link_status","/auth/v1/user"]);
  }finally{
    globalThis.fetch=originalFetch;Object.defineProperty(Deno,"serve",{configurable:true,value:originalServe});
    for(const key of keys)Deno.env.delete(key);
  }
});
