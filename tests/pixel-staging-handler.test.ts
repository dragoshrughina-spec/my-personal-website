// Run explicitly with --deny-net, the real exported v6 and the generated file (file: URLs).
// Deno.serve is captured, not bound. Only upstream dependencies are simulated.
import assert from "node:assert/strict";
import { SignJWT, jwtVerify, generateKeyPair, exportJWK } from "npm:jose@6";

const local = "http://127.0.0.1:8799";
const existing = ["http://localhost:8765","https://dragosvsegda-account-preview.dragoshrughina.workers.dev"];
const preview = "https://udsvbdusippbtoppkteq.supabase.co";
type Handler = (req: Request) => Promise<Response>;
const [oldFile, newFile] = Deno.args;
const bytes = (s: string) => new TextEncoder().encode(s);
const authKey = bytes(crypto.randomUUID());
const eventId = crypto.randomUUID();
const args = {p_event:eventId,p_request:crypto.randomUUID(),p_color:1,p_x:8,p_y:11};
const anon = crypto.randomUUID(), service = crypto.randomUUID(), drain = crypto.randomUUID();
const signing = crypto.randomUUID();
const fakeEnv: Record<string,string> = {
  SUPABASE_URL:preview, SUPABASE_ANON_KEY:anon, SUPABASE_SERVICE_ROLE_KEY:service,
  ABLY_PIXEL_KEY:"test.local:"+signing, ABLY_PIXEL_PREFIX:"pixel-preview", ABLY_PIXEL_DRAIN_SECRET:drain
};

Deno.test("exported Preview v6 + Pixel overlay: isolated HTTP contracts", async t => {
  assert(oldFile?.startsWith("file:") && newFile?.startsWith("file:") && oldFile!==newFile);
  const saved = Object.getOwnPropertyDescriptor(Deno,"serve")!;
  const nativeFetch = globalThis.fetch;
  const prior = Object.keys(fakeEnv).map(k=>[k,Deno.env.get(k)] as const);
  let captured: Handler | undefined;
  const load = async (file:string) => {
    captured=undefined;
    await import(file);
    const fn = captured as Handler | undefined;
    assert(fn,"Missing Deno.serve");
    return fn;
  };
  const uid=crypto.randomUUID();
  const userJWT=(ttl:number)=>new SignJWT({role:"authenticated"}).setSubject(uid)
    .setProtectedHeader({alg:"HS256"}).setExpirationTime(Math.floor(Date.now()/1000)+ttl).sign(authKey);
  const valid=await userJWT(120), expired=await userJWT(-10);
  const ownerPackage=Deno.args[2]==="--owner-controls";
  const source=ownerPackage?await Deno.readTextFile(new URL(newFile)):"";
  const pinned=source.match(/const owner = preview \? "([^"]+)"/)?.[1];
  const project=source.match(/const firebaseProject = preview \? "([^"]+)"/)?.[1];
  const pair=await generateKeyPair("RS256");
  const jwk={...await exportJWK(pair.publicKey),alg:"RS256",kid:"local-test"};
  const ownerCalls:string[]=[];
  // Optional in-memory transcript from the isolated UI + PostgreSQL fixture.
  type Interaction={operation:string;args:Record<string,unknown>;result:unknown};
  let replay:Interaction|undefined;
  const calls:string[]=[];
  const violations:string[]=[];
  try {
    for (const [k,v] of Object.entries(fakeEnv)) Deno.env.set(k,v);
    Object.defineProperty(Deno,"serve",{configurable:true,value:(h:Handler)=>{captured=h;}});
    globalThis.fetch=async (input,init)=>{
      const req=new Request(input,init);
      const url=new URL(req.url);
      const rpc=url.pathname.split("/").at(-1)!;
      const auth=req.headers.get("authorization");
      const key=req.headers.get("apikey");
      if(ownerPackage && req.method==="GET" &&
        url.href==="https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
        return Response.json({keys:[jwk]});
      calls.push(rpc);
      const reject=()=>{violations.push("unexpected upstream call or credential");return new Response(null,{status:403});};
      if(url.origin!==preview || url.pathname!=="/rest/v1/rpc/"+rpc || req.method!=="POST")return reject();
      if(rpc==="pixel_place"){
        if(key!==anon || auth==="Bearer "+service)return reject();
        // Synthetic PostgREST boundary verifies the forwarded player JWT.
        try {
          const {payload}=await jwtVerify(auth?.slice(7)??"",authKey,{algorithms:["HS256"],subject:uid});
          if(payload.role!=="authenticated")return reject();
        } catch {
          return Response.json({code:"PGRST301",message:"Invalid token"},{status:401});
        }
        assert.deepEqual(await req.json(),args);
        return Response.json({revision:1,replayed:false});
      }
      if(key!==service || auth!=="Bearer "+service)return reject();
      if(ownerPackage && (rpc==="admin_pixel" || rpc==="admin_pixel_cooldown")){
        const input=await req.json();
        if(!pinned || input.p_actor!==pinned) return reject();
        const op=rpc==="admin_pixel_cooldown"?"cooldown":input.p_action;
        if(!["list","history","cooldown","undo"].includes(op))return reject();
        if(replay){
          if(op!==replay.operation || rpc!==(op==="cooldown"?"admin_pixel_cooldown":"admin_pixel"))return reject();
          assert.deepEqual(input.p_args,replay.args);
          ownerCalls.push(op);
          return Response.json(replay.result);
        }
        if(op!=="list" && input.p_args.eventId!==eventId)return reject();
        if(["undo","cooldown"].includes(op) && input.p_args.confirm!==true)return reject();
        if(op==="cooldown" && input.p_args.cooldown!==15)return reject();
        ownerCalls.push(op);
        return Response.json(op==="list" || op==="history"?[]:{revision:3});
      }
      if(rpc==="pixel_stream_current")return Response.json(eventId);
      if(rpc==="pixel_claim_delivery")return Response.json({lease:crypto.randomUUID(),items:[]});
      return reject();
    };
    const baseline=await load(oldFile);
    const handler=await load(newFile);
    const request=async (fn:Handler,mode:string,origin?:string,method="POST",jwt?:string,body:unknown={})=>{
      const headers=new Headers({"Content-Type":"application/json"});
      if(origin!==undefined)headers.set("Origin",origin);
      if(jwt)headers.set("Authorization","Bearer "+jwt);
      const r=await fn(new Request(preview+"/functions/v1/site-posts?mode="+mode,{
        method, headers, body:method==="POST"?JSON.stringify(body):undefined
      }));
      const cors=r.headers.get("access-control-allow-origin");
      assert.notEqual(cors,"*");
      const raw=await r.text();
      for(const value of [signing,drain,service,valid,expired,anon]){
        assert(!raw.includes(value) && !Array.from(r.headers.values()).some(h=>h.includes(value)),"credential leak");
      }
      return {status:r.status,cors,body:raw?JSON.parse(raw):null};
    };
    await t.step("v6 routes and original CORS unchanged",async()=>{
      for(const origin of [...existing,local,"https://untrusted.invalid"]){
        for(const mode of ["accounts","admin-audit","chat","comments","owner-profile","support","game-stats",""]){
          const preflight=await request(handler,mode,origin,"OPTIONS");
          assert.deepEqual(preflight,await request(baseline,mode,origin,"OPTIONS"));
          assert.equal(preflight.cors,existing.includes(origin)?origin:null);
        }
        const accounts=await request(handler,"accounts",origin,"GET");
        assert.deepEqual(accounts,await request(baseline,"accounts",origin,"GET"));
        assert.equal(accounts.status,existing.includes(origin)?401:403);
      }
      assert.equal(calls.length,0);
    });
    await t.step("8799 preflight and nested ticket check, server-signed viewer access",async()=>{
      for(const origin of [local,...existing]){
        for(const mode of ["pixel-place","pixel-ticket"]){
          const preflight=await request(handler,mode,origin,"OPTIONS");
          assert.equal(preflight.status,204);
          assert.equal(preflight.cors,origin);
        }
        const ticket=await request(handler,"pixel-ticket",origin);
        assert.equal(ticket.status,200,"ticket for "+origin+" returned "+ticket.status);
        assert.equal(ticket.cors,origin);
        const {payload}=await jwtVerify(ticket.body.token,bytes(signing),{algorithms:["HS256"]});
        const topics=["pixel-preview:lobby","pixel-preview:"+eventId];
        assert.deepEqual(ticket.body.channels,topics);
        assert.equal(ticket.body.ttl,600);
        assert.equal(payload.exp!-payload.iat!,600);
        assert.match(String(payload["x-ably-clientId"]),/^viewer-/);
        assert.deepEqual(JSON.parse(String(payload["x-ably-capability"])),Object.fromEntries(topics.map(k=>[k,["subscribe"]])));
      }
      assert.equal((await request(handler,"pixel-ticket",local,"POST",undefined,{channels:["*"]})).status,400);
      assert.equal((await request(handler,"pixel-ticket")).status,403);
    });
    await t.step("no administrative, drain or ambiguous origin exception",async()=>{
      const count=calls.length;
      for(const method of ["POST","OPTIONS"]){
        for(const mode of ["pixel-admin","pixel-drain","admin-audit","accounts","pixel-ticket&mode=accounts","pixel-place&mode=pixel-drain"]){
          const denied=await request(handler,mode,local,method,drain);
          assert.equal(denied.status,403,mode);
          assert.equal(denied.cors,null);
        }
        for(const origin of ["http://localhost:8799","http://127.0.0.1:8797","https://127.0.0.1:8799","http://127.0.0.1:8799.invalid","null","https://untrusted.invalid"]){
          for(const mode of ["pixel-ticket","pixel-place"]){
            const denied=await request(handler,mode,origin,method,valid,args);
            assert.equal(denied.status,403); assert.equal(denied.cors,null);
          }
        }
      }
      assert.equal(calls.length,count);
    });
    await t.step("user JWT only for placement; refuse expired, invalid and forged arguments",async()=>{
      const place=(token?:string,body:unknown=args)=>request(handler,"pixel-place",local,"POST",token,body);
      assert.equal((await place()).status,401);
      assert.equal((await place(valid,{...args,user_id:uid})).status,400);
      assert.equal((await place(expired)).status,403);
      assert.equal((await place("invalid")).status,403);
      const r=await place(valid);
      assert.equal(r.status,200);assert.equal(r.cors,local);
      assert.equal(r.body.data.revision,1);
      assert.deepEqual(calls.slice(-2),["pixel_place","pixel_claim_delivery"]);
    });
    if(ownerPackage)await t.step("owner-only staging controls, real RS256 with isolated test keys and mocked RPC",async()=>{
      assert(pinned && project);
      const sign=(sub:string,aud=project,ttl=60)=>new SignJWT({auth_time:Math.floor(Date.now()/1000)})
        .setProtectedHeader({alg:"RS256",kid:"local-test"}).setSubject(sub)
        .setAudience(aud).setIssuer("https://securetoken.google.com/"+aud)
        .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+ttl).sign(pair.privateKey);
      const owner=await sign(pinned);
      const change={operation:"cooldown",args:{eventId,confirm:true,cooldown:15}};
      const run=(token?:string,body:unknown=change,origin=existing[0])=>
        request(handler,"pixel-admin",origin,"POST",token,body);
      for(const token of [undefined,valid,await sign(uid),await sign(pinned,"wrong-project"),await sign(pinned,project,-1)])
        assert.equal((await run(token)).status,403);
      assert.equal((await run(owner,change,local)).status,403);
      assert.equal((await request(handler,"pixel-admin",undefined,"POST",owner,change)).status,403);
      assert.equal((await request(handler,"pixel-admin&mode=accounts",existing[0],"POST",owner,change)).status,403);
      for(const body of [{...change,args:{...change.args,confirm:false}},
        {...change,args:{...change.args,cooldown:0}},{...change,operation:"archive"},
        {...change,actor:uid},{...change,args:{...change.args,p_actor:uid}}])
        assert.equal((await run(owner,body)).status,400);
      const reads=[{operation:"list",args:{}},{operation:"history",args:{eventId}}];
      for(const body of reads){
        assert.equal((await run(valid,body)).status,403);
        assert.equal((await run(owner,body,local)).status,403);
      }
      for(const operation of ["pause","resume","finish","create","archive"])
        assert.equal((await run(owner,{operation,args:{eventId,confirm:true}})).status,400);
      assert.deepEqual(ownerCalls,[]);
      const beforeRead=calls.length;
      for(const body of reads) assert.equal((await run(owner,body)).status,200);
      // Picking an event or viewing history must never drain the queue.
      assert.deepEqual(calls.slice(beforeRead),["admin_pixel","admin_pixel"]);
      assert.equal((await run(owner)).status,200);
      assert.equal((await run(owner,{operation:"undo",args:{eventId,revisions:[2],confirm:true}})).status,200);
      assert.deepEqual(ownerCalls,["list","history","cooldown","undo"]);
      if(Deno.args[3]==="--ui-replay"){
        const trace:Interaction[]=JSON.parse(await new Response(Deno.stdin.readable).text());
        assert.deepEqual(trace.map(x=>x.operation),["list","cooldown","list","cooldown","list","history","undo","history","cooldown","list"]);
        const start=ownerCalls.length;
        for(const item of trace){
          replay=item;
          const result=await run(owner,{operation:item.operation,args:item.args});
          assert.equal(result.status,200);
          assert.deepEqual(result.body,item.result);
        }
        replay=undefined;
        assert.deepEqual(ownerCalls.slice(start),trace.map(x=>x.operation));
      }
    });
    await t.step("drain needs server secret and no browser origin; prefix pinned",async()=>{
      const count=calls.length;
      for(const token of [undefined,valid,"invalid"])assert.equal((await request(handler,"pixel-drain",undefined,"POST",token)).status,403);
      assert.equal((await request(handler,"pixel-drain",existing[0],"POST",drain)).status,403);
      assert.equal(calls.length,count);
      const ok=await request(handler,"pixel-drain",undefined,"POST",drain);
      assert.equal(ok.status,200);assert.deepEqual(ok.body,{claimed:0,acked:0});
      Deno.env.set("ABLY_PIXEL_PREFIX","other-app");
      assert.deepEqual((await request(handler,"pixel-ticket",local)).body,{disabled:true});
      assert.equal((await request(handler,"pixel-drain",undefined,"POST",drain)).status,503);
      assert.equal(calls.length,count+1);
    });
    await t.step("generated handler refuses non-Preview project",async()=>{
      Deno.env.set("SUPABASE_URL","https://isolated.invalid");
      await assert.rejects(load(newFile+"?wrong-project"),/Preview only/);
    });
    assert.deepEqual(violations,[]);
  } finally {
    globalThis.fetch=nativeFetch;
    Object.defineProperty(Deno,"serve",saved);
    for(const [k,v] of prior)if(v===undefined)Deno.env.delete(k);else Deno.env.set(k,v);
  }
});
