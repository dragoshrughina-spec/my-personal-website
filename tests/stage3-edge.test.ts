// Deno test --allow-env tests/stage3-edge.test.ts

import strict from "node:assert/strict";
Deno.test("HTTP handler denies unsigned administrative calls and limits CORS", async () => {
  Deno.env.set("SUPABASE_URL", "http://127.0.0.1:1");
  Deno.env.set("SUPABASE_ANON_KEY", "synthetic-public");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "synthetic-server");
  let handler!: (r: Request) => Promise<Response>;
  const serve = Deno.serve;
  try {
    Object.defineProperty(Deno, "serve", {value: (fn: typeof handler) => { handler = fn; }, configurable: true});
    await import("../supabase/functions/site-posts/index.ts");
    for (const mode of ["roles","accounts","admin-audit","support","support-account","moderation","published-comments"]) {
      const response = await handler(new Request("http://localhost/?mode="+mode));
      strict.equal(response.status,401,mode);
    }
    for (const [origin,status] of [["https://dragosvsegda.online",204],["https://www.dragosvsegda.online",204],["http://localhost:8765",403],["https://example.invalid",403]] as const) {
      const response = await handler(new Request("http://localhost/",{method:"OPTIONS",headers:{Origin:origin}}));
      strict.equal(response.status,status);
      strict.equal(response.headers.get("Access-Control-Allow-Origin"),status===204?origin:null);
    }
    const invalid = await handler(new Request("http://localhost/?mode=roles", {
      headers:{Authorization:"Bearer invalid-test-token"}
    }));
    strict.equal(invalid.status,401);
  } finally {
    Object.defineProperty(Deno,"serve",{value:serve});
  }
});
