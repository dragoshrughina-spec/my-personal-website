import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@6";

const firebaseProject = "ndnmdnm-4a4da";
const owner = "j8tdNlMHZjPpkNWJLch9F2l5TCw1";
const keys = createRemoteJWKSet(new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
));
const url = Deno.env.get("SUPABASE_URL")!;
const publicDb = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!);
const ownerDb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const allowedOrigins = new Set(["https://dragosvsegda.online", "https://www.dragosvsegda.online", "http://localhost:8765"]);
const fields = "id,title,body,created_at,published_at,archived_at";

async function isOwner(request: Request) {
  const token = request.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if (!token) return false;
  try {
    const { payload, protectedHeader } = await jwtVerify(token, keys, {
      algorithms: ["RS256"],
      issuer: "https://securetoken.google.com/" + firebaseProject,
      audience: firebaseProject,
      requiredClaims: ["exp", "iat", "sub", "auth_time"],
    });
    const now = Date.now() / 1000;
    return typeof protectedHeader.kid === "string" && payload.aud === firebaseProject &&
      payload.sub === owner && typeof payload.iat === "number" && payload.iat <= now &&
      typeof payload.auth_time === "number" && payload.auth_time <= now;
  } catch {
    return false;
  }
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "authorization, content-type");
  }
  const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });

  if (origin && !allowedOrigins.has(origin)) return reply({ error: "Origin denied" }, 403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const mode = new URL(request.url).searchParams.get("mode");
  if (request.method === "GET" && mode !== "editor") {
    const page = Math.min(10000, Math.max(0, Math.floor(Number(new URL(request.url).searchParams.get("page")) || 0)));
    const archive = mode === "archive";
    const query = publicDb.from("posts").select(fields + ",post_photos(position,cloudinary_public_id,alt_text)")
      .order("published_at", { ascending: false }).order("id").range(page * 20, page * 20 + 19);
    const { data, error } = await (archive ? query.not("archived_at", "is", null) : query.is("archived_at", null));
    return error ? reply({ error: "Could not read posts" }, 500) : reply({ posts: data });
  }

  if (request.method !== "GET" && request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  if (!await isOwner(request)) return reply({ error: "Owner login required" }, 401);
  if (request.method === "GET") {
    const { data, error } = await ownerDb.from("posts").select(fields)
      .order("created_at", { ascending: false }).order("id");
    return error ? reply({ error: "Could not read posts" }, 500) : reply({ posts: data });
  }

  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return reply({ error: "Use JSON" }, 415);
  const bytes = await request.text();
  if (bytes.length > 130000) return reply({ error: "Request too large" }, 413);
  let body;
  try { body = JSON.parse(bytes); } catch { return reply({ error: "Invalid JSON" }, 400); }
  const { id, action, title, body: text } = body ?? {};
  if (id !== undefined && (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
    return reply({ error: "Invalid post" }, 400);
  }
  if (action === "archive" || action === "restore") {
    if (!id) return reply({ error: "Invalid post" }, 400);
    const { data, error } = await ownerDb.from("posts")
      .update({ archived_at: action === "archive" ? new Date().toISOString() : null })
      .eq("id", id).not("published_at", "is", null).select(fields).maybeSingle();
    return error ? reply({ error: "Could not update archive" }, 500)
      : data ? reply({ post: data }) : reply({ error: "Published post not found" }, 404);
  }
  if ((action !== "save" && action !== "publish") ||
      typeof title !== "string" || !title.trim() || title.trim().length > 200 ||
      typeof text !== "string" || !text.trim() || text.trim().length > 20000) {
    return reply({ error: "Invalid title or text" }, 400);
  }
  const values: {title: string; body: string; published_at?: string} = { title: title.trim(), body: text.trim() };
  if (action === "publish" && id) {
    const { data, error } = await ownerDb.from("posts").select("published_at").eq("id", id).maybeSingle();
    if (error) return reply({ error: "Could not read post" }, 500);
    if (!data) return reply({ error: "Post not found" }, 404);
    if (!data.published_at) values.published_at = new Date().toISOString();
  }
  if (action === "publish" && !id) values.published_at = new Date().toISOString();
  const change = id ? ownerDb.from("posts").update(values).eq("id", id) : ownerDb.from("posts").insert(values);
  const { data, error } = await change.select(fields).maybeSingle();
  return error ? reply({ error: "Could not save post" }, 500)
    : data ? reply({ post: data }) : reply({ error: "Post not found" }, 404);
});
