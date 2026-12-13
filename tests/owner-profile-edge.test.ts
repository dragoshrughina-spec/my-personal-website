import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "npm:jose@6";

Deno.test("owner linkage requires both identities and signed comments ignore claimed identity", async () => {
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
      if (url.pathname.endsWith("/community_profiles")) return Response.json({display_name:"QA",username:"tester"});
      if (url.pathname.endsWith("/change_owner_profile")) {
        const args = await request.json();
        assert.equal(args.actor,owner);
        assert.equal(args.profile_id,args.linking ? ordinary : null);
        return Response.json(true);
      }
      if (url.pathname.endsWith("/submit_profile_comment")) {
        const args = await request.json();
        assert.equal(args.account_id,ordinary);
        assert.equal(args.expected_name,"QA");
        return Response.json("approved");
      }
      throw Error("Unexpected request " + url.pathname);
    };
    await import("../supabase/functions/site-posts/index.ts");
    const post = (mode:string, bearer:string, body:object, profileToken="") => handler(new Request("https://isolated.invalid/?mode="+mode,{
      method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+bearer,"X-Profile-Token":profileToken},
      body:JSON.stringify(body)
    }));
    const valid = await token(owner);
    const link = {operation:"link",profile_id:ordinary};
    assert.equal((await post("owner-profile",await token(moderator),link,"fixture-user")).status,403);
    assert.equal((await post("owner-profile",valid,link)).status,401);
    assert.equal((await post("owner-profile",valid,link,"invalid")).status,403);
    assert.equal((await post("owner-profile",valid,{...link,profile_id:moderator},"fixture-user")).status,403);
    assert.ok(!calls.some(path=>path.endsWith("/change_owner_profile")));
    assert.equal((await post("owner-profile",valid,link,"fixture-user")).status,200);
    assert.equal((await post("owner-profile","fixture-user",{operation:"unlink"})).status,403);
    assert.equal((await post("owner-profile",valid,{operation:"unlink"})).status,200);
    const forged={text:"text",name:"Someone Else",profile_id:moderator,site_owner:true};
    assert.equal((await post("comments&id="+ordinary,"invalid",forged)).status,401);
    assert.equal((await post("comments&id="+ordinary,"fixture-user",forged)).status,201);
  } finally {
    globalThis.fetch = originalFetch;
    Object.defineProperty(Deno, "serve", {value:originalServe});
  }
});
