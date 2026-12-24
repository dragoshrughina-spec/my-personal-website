import assert from "node:assert/strict";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "npm:jose@6.2.19";
import { createHandler, Failure, type HandlerDeps } from "../supabase/functions/telegram-link/handler.ts";
import { b64Digest, configFrom, exchangeVerified, stateDigest, telegramIdentity, TELEGRAM_ISSUER, verifyTelegramToken } from "../supabase/functions/telegram-link/oidc.ts";

const origin="https://fixture.example.invalid";
const endpoint="https://db.fixture.invalid/functions/v1/telegram-link";
const actorA="00000000-0000-4000-8000-000000000001", actorB="00000000-0000-4000-8000-000000000002";
const fixtureOAuth={clientId:"123456789",clientSecret:"fixture-only-configuration",redirectUri:origin+"/account.html?telegram=callback"};
const tokenA="fixture.auth.a",tokenB="fixture.auth.b";
const request=(payload:unknown,token:string=tokenA,site=origin)=>new Request(endpoint,{
  method:"POST",headers:{Origin:site,"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(payload)
});
const asData=async(res:Response)=>({status:res.status,data:await res.json()});
const linkedAt="2026-12-24T13:00:00.000Z";

Deno.test("Telegram API entry: voluntary code flow, server identity, explicit phone scope, no full phone, one-time finish",async()=>{
  let pending:Record<string,unknown>|null=null,link:Record<string,unknown>|null=null;
  let expectedNonce="", expectedVerifier="", exchangeCount=0;
  const calls:Array<{name:string,args:Record<string,unknown>}>=[];
  const deps:HandlerDeps={
    identify:async(token)=>token===tokenA?{id:actorA,kind:"supabase_user"}:token===tokenB?{id:actorB,kind:"supabase_user"}:null,
    rpc:async(name,args)=>{
      calls.push({name,args});
      if(name==="telegram_link_status")return{link:args.p_actor===actorA?link:null};
      if(name==="telegram_link_start"){
        if(link&&!args.p_replace)throw new Failure("ALREADY_LINKED");
        pending={...args,claimed:false};return{expiresAt:linkedAt};
      }
      if(name==="telegram_link_claim"){
        if(!pending||pending.claimed||pending.p_actor!==args.p_actor||pending.p_state_digest!==args.p_state_digest)
          throw new Failure("STATE_EXPIRED");
        pending.claimed=true;return{attemptId:pending.p_attempt,nonce:pending.p_nonce,verifier:pending.p_verifier,phoneConsent:pending.p_phone};
      }
      if(name==="telegram_link_complete"){
        assert.equal(args.p_actor,actorA);
        assert.equal(args.p_attempt,pending?.p_attempt);
        assert.equal(args.p_subject,"fixture-user");
        assert.equal(args.p_telegram_id,"987654321");
        assert.ok(!("phone_number" in args));
        link={telegramId:args.p_telegram_id,username:args.p_username,phoneMasked:args.p_phone_masked,
          phoneVerified:args.p_phone_masked!==null,linkedAt,internalSubject:"fixture-never-return"};
        pending=null;return{link};
      }
      if(name==="telegram_link_unlink"){link=null;pending=null;return{link:null};}
      if(name==="telegram_link_abort"){pending=null;return true;}
      throw new Error("unexpected test operation");
    },
    exchange:async(config,code,verifier,nonce)=>{
      assert.equal(config.redirectUri,fixtureOAuth.redirectUri);assert.equal(code,"fixture-authorization-code");
      assert.equal(verifier,expectedVerifier);assert.equal(nonce,expectedNonce);
      exchangeCount++;return{sub:"fixture-user",id:987654321,preferred_username:"fixture_name",
        phone_number:"+12025550123",phone_number_verified:true};
    },
  };
  const handle=createHandler({origin,oauth:fixtureOAuth},deps);
  const preflight=await handle(new Request(endpoint,{method:"OPTIONS",headers:{Origin:origin,"Access-Control-Request-Method":"POST"}}));
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get("Access-Control-Allow-Origin"),origin);
  assert.equal((await handle(request({action:"status"},tokenA,"https://other.invalid"))).status,401);
  assert.equal((await handle(request({action:"status"},"fixture.bad.token"))).status,401);
  assert.deepEqual(await asData(await handle(request({action:"status"}))),{status:200,data:{ok:true,link:null,enabled:true}});
  const run=async(phoneConsent:boolean,replace:boolean)=>{
    const started=await asData(await handle(request({action:"start",phoneConsent,replace})));
    assert.equal(started.status,200);const u=new URL(started.data.authorizationUrl);
    assert.equal(u.origin,TELEGRAM_ISSUER);assert.equal(u.pathname,"/auth");
    assert.equal(u.searchParams.get("response_type"),"code");assert.equal(u.searchParams.get("code_challenge_method"),"S256");
    assert.equal(u.searchParams.get("redirect_uri"),fixtureOAuth.redirectUri);
    assert.equal(u.searchParams.get("scope"),phoneConsent?"openid profile phone":"openid profile");
    assert.ok(!u.href.includes(fixtureOAuth.clientSecret));
    assert.ok(pending);
    const p:Record<string,unknown>=pending;
    expectedVerifier=String(p.p_verifier);expectedNonce=String(p.p_nonce);
    assert.equal(u.searchParams.get("code_challenge"),await b64Digest(expectedVerifier));
    assert.equal(u.searchParams.get("nonce"),expectedNonce);
    const state=u.searchParams.get("state")!;
    assert.equal(await stateDigest(state),p.p_state_digest);assert.notEqual(state,expectedNonce);
    // A different authenticated fixture cannot consume the state for this account.
    assert.equal((await asData(await handle(request({action:"finish",code:"fixture-authorization-code",state},tokenB)))).data.error,"STATE_EXPIRED");
    const response=await handle(request({action:"finish",code:"fixture-authorization-code",state}));
    assert.equal(response.headers.get("Cache-Control"),"no-store");
    const result=await asData(response);assert.equal(result.status,200);
    assert.equal(result.data.link.phoneVerified,phoneConsent);assert.equal(result.data.link.phoneMasked,phoneConsent?"••••0123":null);
    assert.equal(result.data.link.username,"fixture_name");assert.ok(!("internalSubject" in result.data.link));
    assert.equal((await asData(await handle(request({action:"finish",code:"fixture-authorization-code",state})))).data.error,"STATE_EXPIRED");
  };
  await run(false,false);
  assert.equal((await asData(await handle(request({action:"start"})))).data.error,"ALREADY_LINKED");
  await run(true,true);assert.equal(exchangeCount,2);
  assert.equal((await asData(await handle(request({action:"unlink"})))).status,400);
  assert.deepEqual(await asData(await handle(request({action:"unlink",confirm:true}))),{status:200,data:{ok:true,link:null,enabled:true}});
  assert.ok(calls.every(x=>!JSON.stringify(x.args).includes("+12025550123")));
});

Deno.test("OIDC JWT verifies a locally signed fixture, checks Telegram claims and optional consent",async()=>{
  const pair=await generateKeyPair("RS256");
  const publicJwk=await exportJWK(pair.publicKey);publicJwk.kid="fixture-key";
  const keys=createLocalJWKSet({keys:[publicJwk]});
  const nonce="a".repeat(43);
  const now=Math.floor(Date.now()/1000);
  const sign=(audience=fixtureOAuth.clientId,claimNonce:string|undefined=nonce,expiry=now+60)=>new SignJWT({
      id:987654321,preferred_username:"fixture_name",phone_number:"+12025550123",phone_number_verified:true,
      ...(claimNonce===undefined?{}:{nonce:claimNonce})
    }).setProtectedHeader({alg:"RS256",kid:"fixture-key"}).setIssuer(TELEGRAM_ISSUER).setAudience(audience)
      .setSubject("fixture-user").setIssuedAt(now).setExpirationTime(expiry).sign(pair.privateKey);
  const raw=await sign();
  const payload=await verifyTelegramToken(raw,fixtureOAuth.clientId,nonce,keys);
  assert.deepEqual(telegramIdentity(payload,false),{subject:"fixture-user",telegramId:"987654321",username:"fixture_name",phoneMasked:null});
  assert.equal(telegramIdentity(payload,true).phoneMasked,"••••0123");
  assert.equal(telegramIdentity({...payload,phone_number_verified:false},true).phoneMasked,null);
  assert.equal(telegramIdentity({sub:"fixture-user"},true).telegramId,null);
  await assert.rejects(()=>verifyTelegramToken(raw,fixtureOAuth.clientId,"b".repeat(43),keys));
  await assert.rejects(async()=>verifyTelegramToken(await sign("987654321"),fixtureOAuth.clientId,nonce,keys));
  await assert.rejects(async()=>verifyTelegramToken(await sign(fixtureOAuth.clientId,undefined,now-60),fixtureOAuth.clientId,nonce,keys));
  const noNonce=await new SignJWT({}).setProtectedHeader({alg:"RS256",kid:"fixture-key"}).setIssuer(TELEGRAM_ISSUER)
    .setAudience(fixtureOAuth.clientId).setSubject("fixture-user").setIssuedAt(now).setExpirationTime(now+60).sign(pair.privateKey);
  await assert.rejects(()=>verifyTelegramToken(noNonce,fixtureOAuth.clientId,nonce,keys));
  // Exercise the real code exchange against only local in-memory HTTP doubles.
  const oldFetch=globalThis.fetch;
  const seen:string[]=[];
  try{
    globalThis.fetch=async(input,init)=>{
      const req=new Request(input,init);seen.push(new URL(req.url).pathname);
      if(req.url===TELEGRAM_ISSUER+"/token"){
        assert.equal(req.method,"POST");assert.equal(req.redirect,"error");
        assert.equal(req.headers.get("Authorization"),"Basic "+btoa(fixtureOAuth.clientId+":"+fixtureOAuth.clientSecret));
        const form=new URLSearchParams(await req.text());
        assert.equal(form.get("code"),"fixture-code");assert.equal(form.get("code_verifier"),"v".repeat(43));
        assert.equal(form.get("redirect_uri"),fixtureOAuth.redirectUri);
        return Response.json({id_token:raw,access_token:"fixture-unused"});
      }
      if(req.url===TELEGRAM_ISSUER+"/.well-known/jwks.json")return Response.json({keys:[publicJwk]});
      throw Error("NETWORK_BLOCKED");
    };
    assert.equal((await exchangeVerified(fixtureOAuth,"fixture-code","v".repeat(43),nonce)).sub,"fixture-user");
    assert.deepEqual(seen,["/token","/.well-known/jwks.json"]);
  }finally{globalThis.fetch=oldFetch;}
});

Deno.test("disabled link retains self status/unlink; admin requires verified actor plus scoped DB authorization",async()=>{
  const calls:string[]=[];
  const handle=createHandler({origin,oauth:null},{
    identify:async(token,allowOwner)=>{
      if(token===tokenA)return{id:actorA,kind:"supabase_user"};
      if(allowOwner&&token==="fixture.owner.jwt")return{id:"fixture-owner",kind:"firebase_owner"};
      return null;
    },
    rpc:async(name,args)=>{
      calls.push(name);
      if(name==="telegram_link_admin_status"){
        if(args.p_kind!=="firebase_owner")throw new Failure("UNAUTHORIZED");
        return{link:{telegramId:"123",username:null,phoneMasked:"••••1234",phoneVerified:true,linkedAt,neverExpose:"fixture"}};
      }
      if(name==="telegram_link_status"||name==="telegram_link_unlink")return{link:null};
      throw Error("unexpected");
    },
    exchange:async()=>{throw Error("must not exchange")},
  });
  assert.equal((await asData(await handle(request({action:"start",phoneConsent:true})))).data.error,"DISABLED");
  assert.equal((await asData(await handle(request({action:"status"})))).data.enabled,false);
  assert.equal((await asData(await handle(request({action:"admin-status",userId:actorB})))).status,401);
  const admin=await asData(await handle(request({action:"admin-status",userId:actorB},"fixture.owner.jwt")));
  assert.equal(admin.status,200);assert.equal(admin.data.link.phoneMasked,"••••1234");assert.ok(!("neverExpose" in admin.data.link));
  assert.equal((await handle(request({action:"unlink",confirm:true},"fixture.owner.jwt"))).status,401);
  assert.equal((await asData(await handle(request({action:"unlink",confirm:true})))).data.link,null);
  assert.ok(!calls.includes("telegram_link_start"));
  assert.equal((await handle(request({action:"status",actor:actorB}))).status,400);
  assert.equal((await handle(request({action:"status",padding:"x".repeat(9000)}))).status,400);
});

Deno.test("configuration refuses alternate redirect, never enables messaging scope",()=>{
  const settings:Record<string,string>={
    TELEGRAM_WEB_ORIGIN:origin,TELEGRAM_LINK_ENABLED:"1",TELEGRAM_CLIENT_ID:fixtureOAuth.clientId,
    TELEGRAM_CLIENT_SECRET:fixtureOAuth.clientSecret,TELEGRAM_REDIRECT_URI:fixtureOAuth.redirectUri,
  };
  assert.ok(configFrom(k=>settings[k]).oauth);
  assert.equal(configFrom(k=>k==="TELEGRAM_REDIRECT_URI"?origin+"/elsewhere":settings[k]).oauth,null);
  assert.equal(configFrom(k=>k==="TELEGRAM_LINK_ENABLED"?"0":settings[k]).oauth,null);
});


Deno.test("actual mounted Telegram Edge adapter verifies Supabase user and sends server-owned actor to service RPC",async()=>{
  const settings:Record<string,string>={
    SUPABASE_URL:"https://fixture.invalid",SUPABASE_SERVICE_ROLE_KEY:"fixture-svc",
    TELEGRAM_WEB_ORIGIN:origin,TELEGRAM_LINK_ENABLED:"0",
  };
  // This test process is synthetic; overwrite exact keys rather than reading or
  // retaining any pre-existing value. No network escapes Deno's deny-net.
  const keys=["SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","TELEGRAM_WEB_ORIGIN","TELEGRAM_LINK_ENABLED",
    "TELEGRAM_CLIENT_ID","TELEGRAM_CLIENT_SECRET","TELEGRAM_REDIRECT_URI",
    "TELEGRAM_ADMIN_FIREBASE_PROJECT","TELEGRAM_ADMIN_FIREBASE_UID"];
  const oldFetch=globalThis.fetch, oldServe=Deno.serve;
  const calls:string[]=[];let mounted:((req:Request)=>Promise<Response>)|undefined;
  try{
    for(const k of keys){Deno.env.delete(k);if(settings[k])Deno.env.set(k,settings[k]);}
    Object.defineProperty(Deno,"serve",{configurable:true,value:(fn:typeof mounted)=>{mounted=fn;return {}}});
    globalThis.fetch=async(input,init)=>{
      const req=new Request(input,init),u=new URL(req.url);
      assert.equal(u.origin,"https://fixture.invalid");calls.push(u.pathname);
      if(u.pathname==="/auth/v1/user"){
        if(req.headers.get("Authorization")==="Bearer "+tokenA)return Response.json({id:actorA});
        return Response.json({message:"fixture unknown user"},{status:401});
      }
      if(u.pathname==="/rest/v1/rpc/telegram_link_status"){
        assert.equal(req.headers.get("Authorization"),"Bearer fixture-svc");
        assert.deepEqual(await req.json(),{p_actor:actorA});
        return Response.json({link:null});
      }
      throw Error("UNEXPECTED_NETWORK");
    };
    await import("../supabase/functions/telegram-link/index.ts");
    assert.ok(mounted);
    const handle:(r:Request)=>Promise<Response>=mounted;
    const valid=await asData(await handle(request({action:"status"})));
    assert.deepEqual(valid,{status:200,data:{ok:true,link:null,enabled:false}});
    assert.deepEqual(calls,["/auth/v1/user","/rest/v1/rpc/telegram_link_status"]);
    assert.equal((await handle(request({action:"status"},tokenB))).status,401);
    assert.deepEqual(calls,["/auth/v1/user","/rest/v1/rpc/telegram_link_status","/auth/v1/user"]);
  }finally{
    globalThis.fetch=oldFetch;Object.defineProperty(Deno,"serve",{configurable:true,value:oldServe});
    for(const k of keys)Deno.env.delete(k);
  }
});
