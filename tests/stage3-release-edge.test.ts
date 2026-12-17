import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "npm:jose@6";

Deno.test("release Edge authorization and public read contracts", async () => {
  Deno.env.set("SUPABASE_URL", "https://isolated.invalid");
  Deno.env.set("SUPABASE_ANON_KEY", "fixture-anon");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fixture-service");
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...await exportJWK(publicKey), kid: "fixture", alg: "RS256", use: "sig" };
  const owner = "j8tdNlMHZjPpkNWJLch9F2l5TCw1";
  const project = "ndnmdnm-4a4da";
  const now = Math.floor(Date.now() / 1000);
  const token = (uid: string, expiration = now + 60) => new SignJWT({ auth_time: now })
    .setProtectedHeader({ alg: "RS256", kid: "fixture" })
    .setIssuer("https://securetoken.google.com/" + project)
    .setAudience(project).setSubject(uid).setIssuedAt(now).setExpirationTime(expiration).sign(privateKey);
  const moderator = "00000000-0000-4000-8000-000000000001";
  const ordinary = "00000000-0000-4000-8000-000000000002";
  const calls: string[] = [];
  const chatCalls: unknown[] = [];
  const pixelCalls: unknown[] = [];
  let handler!: (r: Request) => Promise<Response>;
  const originalFetch = globalThis.fetch;
  const originalServe = Deno.serve;
  try {
    Object.defineProperty(Deno, "serve", { configurable: true, value: (fn: typeof handler) => { handler = fn; } });
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.hostname === "www.googleapis.com") return Response.json({ keys: [jwk] });
      assert.equal(url.hostname, "isolated.invalid");
      calls.push(url.pathname);
      if (url.pathname === "/auth/v1/user") {
        const credential = request.headers.get("Authorization");
        if (credential === "Bearer fixture-moderator") return Response.json({ id: moderator });
        if (credential === "Bearer fixture-user") return Response.json({ id: ordinary });
        return Response.json({ message: "fixture invalid token" }, { status: 401 });
      }
      if (url.pathname.endsWith("/pixel_stream_current")) return Response.json(ordinary);
      if (url.pathname.endsWith("/pixel_place")) {
        if (request.headers.get("Authorization")!=="Bearer fixture-user")
          return Response.json({message:"invalid jwt",code:"PGRST301"},{status:401});
        return Response.json({revision:1,replayed:false});
      }
      if (url.pathname.endsWith("/admin_pixel") || url.pathname.endsWith("/admin_pixel_cooldown")) {
        pixelCalls.push(await request.json());
        return Response.json({revision:3});
      }
      if (url.pathname.endsWith("/admin_has_permission")) {
        const args = await request.json();
        return Response.json(args.p_user_id === moderator && args.p_permission === "comments.moderate");
      }
      if (url.pathname.endsWith("/admin_list_community_users")) return Response.json([{ id: ordinary, username: "fixture" }]);
      if (url.pathname.endsWith("/admin_pending_delivery")) return Response.json(null);
      if (url.pathname.endsWith("/community_chat_permissions")) return Response.json({ legend: false });
      if (url.pathname.endsWith("/read_community_chat_feed")) {
        chatCalls.push(await request.json());
        return Response.json([{id:moderator, mentions_me:true}]);
      }
      if (url.pathname.endsWith("/send_community_chat_entry")) {
        const args = await request.json();
        chatCalls.push(args);
        return Response.json(args.p_reply === moderator);
      }
      return Response.json([]);
    };
    await import("../supabase/functions/site-posts/index.ts");
    const read = (query: string, jwt?: string) => handler(new Request("https://isolated.invalid/?" + query, {
      headers: { Origin: "https://dragosvsegda.online", ...(jwt ? { Authorization: "Bearer " + jwt } : {}) },
    }));
    const valid = await token(owner);
    const pixel = (bearer:string, operation:string, args:Record<string,unknown>, extra={}) =>
      handler(new Request("https://isolated.invalid/?mode=pixel-admin&p_actor=spoof",{
        method:"POST",headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json"},
        body:JSON.stringify({operation,args,...extra})
      }));
    for (const bad of ["fixture-moderator","fixture-user",await token(ordinary),await token(owner,now-1)]) {
      assert.equal((await pixel(bad,"list",{})).status,403);
    }
    assert.equal((await read("mode=pixel-admin",valid)).status,405);
    assert.equal((await pixel(valid,"delete",{})).status,400);
    assert.equal((await pixel(valid,"pause",{eventId:ordinary})).status,400);
    assert.equal((await pixel(valid,"list",{actor:ordinary})).status,400);
    assert.equal((await pixel(valid,"list",{},{p_actor:ordinary})).status,400);
    assert.equal(pixelCalls.length,0);
    const confirmed = {eventId:ordinary,revisions:[2],confirm:true};
    assert.equal((await pixel(valid,"undo",confirmed)).status,200);
    assert.deepEqual(pixelCalls,[{p_action:"undo",p_actor:owner,p_args:confirmed}]);
    const delay={eventId:ordinary,cooldown:1,confirm:true};
    for(const bad of ["fixture-moderator",await token(owner,now-2),"invalid"]) {
      assert.equal((await pixel(bad,"cooldown",delay)).status,403);
    }
    for (const cooldown of [0,86401,3.5,"1"]) assert.equal((await pixel(valid,"cooldown",{...delay,cooldown})).status,400);
    assert.equal((await pixel(valid,"cooldown",{...delay,p_actor:"spoof"})).status,400);
    assert.equal((await pixel(valid,"cooldown",delay)).status,200);
    assert.deepEqual(pixelCalls[1],{p_actor:owner,p_args:delay});
    // Server verifies the caller through PostgREST; do not use the owner credential to write.
    const postPixel=(mode:string, args:unknown, jwt?:string)=>handler(new Request("https://isolated.invalid/?mode=pixel-"+mode,{
      method:"POST",headers:{Origin:"https://dragosvsegda.online","Content-Type":"application/json",
        ...(jwt?{authorization:"Bearer "+jwt}:{})},body:JSON.stringify(args)
    }));
    const args={p_event:ordinary,p_request:moderator,p_x:1,p_y:2,p_color:0};
    assert.equal((await postPixel("place",args)).status,401);
    assert.equal((await postPixel("place",{...args,actor:owner},"fixture-user")).status,400);
    assert.equal((await postPixel("place",args,"expired")).status,403);
    assert.equal((await postPixel("place",args,"fixture-user")).status,200);
    assert.equal((await postPixel("drain",{},"fixture-user")).status,403);
    Deno.env.set("ABLY_PIXEL_KEY","test.only:"+crypto.randomUUID());
    Deno.env.set("ABLY_PIXEL_PREFIX","test-preview");
    try {
      assert.equal((await postPixel("ticket",{channels:["*"]})).status,400);
      const grant=await (await postPixel("ticket",{})).json();
      assert.deepEqual(grant.channels,["test-preview:lobby","test-preview:"+ordinary]);
      assert.equal(grant.ttl,600);
    } finally {
      Deno.env.delete("ABLY_PIXEL_KEY");
      Deno.env.delete("ABLY_PIXEL_PREFIX");
    }
    const profiles = await read("mode=accounts", valid);
    assert.equal(profiles.status, 200);
    assert.deepEqual((await profiles.json()).accounts, [{ id: ordinary, username: "fixture" }]);
    for (const invalid of [await token(ordinary), await token(owner, now - 1), "bad-token"]) {
      assert.equal((await read("mode=accounts", invalid)).status, 401);
    }
    assert.equal((await read("mode=accounts", "fixture-moderator")).status, 401);
    assert.equal((await read("mode=moderation", "fixture-moderator")).status, 200);
    assert.equal((await read("mode=moderation", "fixture-user")).status, 401);
    assert.equal((await read("mode=chat&room=legend", "fixture-user")).status, 404);
    assert.equal((await read("mode=chat&room=public")).status, 200);
    assert.equal((await read("mode=comments&id=" + ordinary)).status, 200);
    assert.ok(calls.includes("/rest/v1/post_comments"));
    assert.ok(calls.includes("/rest/v1/public_chat_messages"));
    const feed = await read("mode=chat&room=public&as_owner=true", "fixture-user");
    assert.equal(feed.headers.get("Cache-Control"),"no-store");
    assert.equal((await feed.json()).messages[0].mentions_me,true);
    assert.deepEqual(chatCalls.pop(),{account_id:ordinary,as_owner:false,room:"public"});
    const send = (parent:string, bearer:string) => handler(new Request("https://isolated.invalid/?mode=chat&room=public",{
      method:"POST",headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json"},
      body:JSON.stringify({text:"test",reply_to:parent,account_id:moderator,as_owner:true,mentions:[ordinary]})
    }));
    assert.equal((await send("invalid","fixture-user")).status,400);
    assert.equal((await send(moderator,"invalid")).status,401);
    assert.equal(chatCalls.length,0);
    assert.equal((await send(moderator,"fixture-user")).status,201);
    assert.deepEqual(chatCalls.pop(),{account_id:ordinary,as_owner:false,room:"public",message:"test",p_reply:moderator});
    assert.equal((await send(ordinary,valid)).status,409);
    assert.deepEqual(chatCalls.pop(),{account_id:null,as_owner:true,room:"public",message:"test",p_reply:ordinary});
    for (const [origin,status] of [["https://dragosvsegda.online",204],["https://example.invalid",403],["http://localhost:8765",403]] as const) {
      const result = await handler(new Request("https://isolated.invalid/", { method: "OPTIONS", headers: { Origin: origin } }));
      assert.equal(result.status,status);
    }
  } finally {
    globalThis.fetch = originalFetch;
    Object.defineProperty(Deno, "serve", { value: originalServe });
  }
});
