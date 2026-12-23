// Full function request/auth boundary with synthetic Auth/PostgREST; no network.
import assert from "node:assert/strict";
Deno.test("native offer/decline/accept through verified Edge identity",async()=>{
 const url="https://udsvbdusippbtoppkteq.supabase.co",origin="http://127.0.0.1:8799";
 const w=crypto.randomUUID(),b=crypto.randomUUID(),id=crypto.randomUUID(),now=Date.now();
 let state={id,w,b,rev:2,status:"playing",control:"5+0",clock:{w:300000,b:300000},inc:0,
    created:now,since:now,joined:now,result:"*",reason:null,pgn:'[Result "*"]\n\n*'};
 const env={SUPABASE_URL:url,SUPABASE_ANON_KEY:"fixture-anon",SUPABASE_SERVICE_ROLE_KEY:"fixture-service",CHESS_HOSTED_PREVIEW:"1"};
 const prev=Object.entries(env).map(([key,val])=>{const old=Deno.env.get(key);Deno.env.set(key,val);return [key,old] as const;});
 const origFetch=globalThis.fetch,origServe=Deno.serve;let handler!:(r:Request)=>Promise<Response>,writes=0;
 try{
  Object.defineProperty(Deno,"serve",{configurable:true,value:(f:typeof handler)=>{handler=f;}});
  globalThis.fetch=async(input,init)=>{
    const r=new Request(input,init),u=new URL(r.url);assert.equal(u.origin,url);
    if(u.pathname==="/auth/v1/user"){
      const token=r.headers.get("Authorization");return token==="Bearer local-white"||token==="Bearer local-black"?
        Response.json({id:token.endsWith("white")?w:b}):Response.json({message:"expired"},{status:401});
    }
    const arg=await r.json();assert.equal(arg.p_match,id);assert.ok([w,b].includes(arg.p_actor));assert.equal(r.headers.get("apikey"),env.SUPABASE_SERVICE_ROLE_KEY);
    if(u.pathname==="/rest/v1/rpc/chess_server_commit"){assert.equal(arg.p_revision,state.rev);state=arg.p_next;writes++;}
    else assert.equal(u.pathname,"/rest/v1/rpc/chess_server_read");
    return Response.json({state,scores:[],now:Date.now()});
  };
  if(Deno.args[0]){assert.ok(Deno.args[0].startsWith("file:"));await import(Deno.args[0]);}
  else await import("../supabase/functions/site-posts/index.ts");
  const post=(token:string,action:string,revision:number,extra={})=>handler(new Request(url+"/functions/v1/site-posts?mode=chess-match",{method:"POST",
    headers:{Origin:origin,Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({action,room:id,revision,...extra})}));
  assert.equal((await post("expired","offer_draw",2)).status,401);
  assert.equal((await post("local-white","offer_draw",2,{result:"1/2-1/2"})).status,400);
  let response=await post("local-white","offer_draw",2);assert.equal(response.status,200);assert.equal((await response.json()).data.drawOffer,"w");
  assert.equal((await post("local-white","accept_draw",3)).status,409);assert.equal(writes,1);
  response=await post("local-black","decline_draw",3);assert.equal(response.status,200);assert.equal((await response.json()).data.drawOffer,null);
  response=await post("local-black","offer_draw",4);assert.equal(response.status,200);
  response=await post("local-white","accept_draw",5);assert.equal(response.status,200);const done=(await response.json()).data;
  assert.equal(done.reason,"agreement");assert.equal(done.result,"1/2-1/2");assert.equal(done.drawOffer,null);assert.equal(writes,4);
 }finally{globalThis.fetch=origFetch;Object.defineProperty(Deno,"serve",{configurable:true,value:origServe});
   for(const [key,old] of prev)if(old===undefined)Deno.env.delete(key);else Deno.env.set(key,old);}
});
