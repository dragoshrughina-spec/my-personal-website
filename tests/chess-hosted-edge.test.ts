import assert from "node:assert/strict";

Deno.test("chess-match is opt-in; actor comes only from verified Supabase Auth",async()=>{
  Deno.env.set("SUPABASE_URL","https://udsvbdusippbtoppkteq.supabase.co");
  Deno.env.set("SUPABASE_ANON_KEY","fixture-anon");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY","fixture-service");
  Deno.env.delete("CHESS_HOSTED_PREVIEW");
  const room="11111111-2222-4333-8444-555555555555",user="aaaaaaaa-2222-4333-8444-555555555555";
  let handler!: (r:Request)=>Promise<Response>;
  const origFetch=globalThis.fetch,origServe=Deno.serve;
  const calls:string[]=[];
  try{
    Object.defineProperty(Deno,"serve",{configurable:true,value:(f:typeof handler)=>{handler=f;}});
    globalThis.fetch=async(input,init)=>{
      const r=new Request(input,init);const {hostname,pathname}=new URL(r.url);
      assert.equal(hostname,"udsvbdusippbtoppkteq.supabase.co");calls.push(pathname);
      if(pathname==="/auth/v1/user")return r.headers.get("Authorization")==="Bearer fixture-user"?
        Response.json({id:user}):Response.json({message:"invalid"},{status:401});
      assert.equal(pathname,"/rest/v1/rpc/chess_server_read");
      assert.equal(r.headers.get("apikey"),"fixture-service");
      assert.deepEqual(await r.json(),{p_match:room,p_actor:user});
      return Response.json({message:"UNAVAILABLE",code:"P0001"},{status:400});
    };
    await import("../supabase/functions/site-posts/index.ts");
    const send=(body:object,token="fixture-user",origin="https://dragosvsegda.online")=>handler(
      new Request("https://isolated.invalid/?mode=chess-match",{method:"POST",
        headers:{"Content-Type":"application/json",Origin:origin,...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body)}));
    const args={room,action:"snapshot"};
    assert.equal((await send(args)).status,404);assert.equal(calls.length,0);
    Deno.env.set("CHESS_HOSTED_PREVIEW","1");
    assert.equal((await send(args,"","https://dragosvsegda.online")).status,401);
    assert.equal((await send(args,"fixture-user","https://outside.invalid")).status,403);
    assert.equal(calls.length,0);
    const pre=(mode:string,origin:string)=>handler(new Request("https://isolated.invalid/?mode="+mode,{method:"OPTIONS",headers:{Origin:origin}}));
    const local=await pre("chess-match","http://127.0.0.1:8799");assert.equal(local.status,204);
    assert.equal(local.headers.get("Access-Control-Allow-Origin"),"http://127.0.0.1:8799");
    assert.ok(local.headers.get("Access-Control-Allow-Headers")?.includes("apikey"));
    assert.equal((await pre("chess-match","http://127.0.0.1:8798")).status,403);
    assert.equal((await pre("battleship-move","http://127.0.0.1:8799")).status,403);
    assert.equal((await send(args,"expired")).status,401);
    assert.equal((await send({...args,p_actor:user})).status,400);
    assert.ok(calls.every(p=>p==="/auth/v1/user"));
    assert.equal((await send(args)).status,404);
    assert.equal(calls.filter(p=>p.endsWith("/chess_server_read")).length,1);
  }finally{
    globalThis.fetch=origFetch;
    Object.defineProperty(Deno,"serve",{value:origServe});
    Deno.env.delete("CHESS_HOSTED_PREVIEW");
  }
});
