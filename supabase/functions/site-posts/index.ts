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

const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const heifBrands = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

async function supportedPhoto(file: File) {
  if (imageTypes.has(file.type)) return true;
  // Some browsers omit the MIME type for HEIC and HEIF files.
  if (!/\.hei[cf]$/i.test(file.name) && file.type !== "image/heic" && file.type !== "image/heif") return false;
  const bytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const brand = (position: number) => String.fromCharCode(...bytes.subarray(position, position + 4));
  if (bytes.length < 16 || brand(4) !== "ftyp") return false;
  if (heifBrands.has(brand(8))) return true;
  for (let offset = 16; offset + 4 <= bytes.length; offset += 4) {
    if (heifBrands.has(brand(offset))) return true;
  }
  return false;
}
const maxBytes = 5 * 1024 * 1024;
const maxPhotos = 8;
const photoFields = "position,alt_text";
const editorFields = fields + ",post_photos(" + photoFields + ")";
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

function mediaCredentials() {
  const raw = Deno.env.get("CLOUDINARY_URL")?.trim().replace(/^CLOUDINARY_URL\s*=\s*/i, "");
  if (!raw) return null;
  try {
    const config = new URL(raw);
    const secret = decodeURIComponent(config.password);
    if (config.protocol !== "cloudinary:" || !config.username || !/^[a-z0-9_-]+$/i.test(config.hostname) ||
        !secret || /^[*•]+$/.test(secret) || secret.startsWith("<")) return null;
    return { cloud: config.hostname, key: decodeURIComponent(config.username), secret };
  } catch {
    return null;
  }
}

type MediaCredentials = NonNullable<ReturnType<typeof mediaCredentials>>;

async function signedMediaParams(config: MediaCredentials, params: Record<string, string>) {
  const sorted = Object.keys(params).sort().map(key => key + "=" + params[key]).join("&");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sorted + config.secret));
  const signature = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return { ...params, signature, api_key: config.key };
}

function mediaEndpoint(config: MediaCredentials, action: string) {
  return "https://api.cloudinary.com/v1_1/" + config.cloud + "/image/" + action;
}

async function uploadImage(config: MediaCredentials, file: File, publicId: string) {
  const params = await signedMediaParams(config, {
    type: "authenticated", public_id: publicId, format: "jpg", overwrite: "false",
    transformation: "c_limit,h_1800,q_auto,w_1800",
    timestamp: String(Math.floor(Date.now() / 1000)),
  });
  const form = new FormData();
  for (const [key, value] of Object.entries(params)) form.set(key, value);
  form.set("file", file);
  const response = await fetch(mediaEndpoint(config, "upload"), { method: "POST", body: form });
  if (!response.ok) {
    console.error("Cloudinary upload HTTP status:", response.status);
    throw new Error("Cloudinary image upload failed");
  }
  const result = await response.json();
  if (result.type !== "authenticated" || result.format !== "jpg" || result.public_id !== publicId) {
    throw new Error("Cloudinary image verification failed");
  }
}

async function destroyImage(config: MediaCredentials, publicId: string) {
  const params = await signedMediaParams(config, {
    type: "authenticated", public_id: publicId, timestamp: String(Math.floor(Date.now() / 1000)),
  });
  const response = await fetch(mediaEndpoint(config, "destroy"), { method: "POST", body: new URLSearchParams(params) });
  if (!response.ok) throw new Error("Cloudinary cleanup failed");
}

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

const commentFields = "id,post_id,display_name,body,created_at";
const moderationWords = /(?:^|[^\p{L}])(?:бля(?:д[ьи]|ть)?|пизд[\p{L}]*|ху[йеяю][\p{L}]*|мудак[\p{L}]*|г[ао]ндон[\p{L}]*|п[иі]д(?:[ао]р|ор|ер)[\p{L}]*|[её]б(?:а|л|н|у)[\p{L}]*|нахуй|fuck[\p{L}]*|shit[\p{L}]*)(?=$|[^\p{L}])/iu;

function commentNeedsReview(text: string) {
  const normalized = text.normalize("NFKC").replace(/[\u200b-\u200f\u2060\ufeff]/g, "");
  return moderationWords.test(normalized) || /(?:https?:\/\/|www\.|t\.me\/)/i.test(normalized);
}

async function readJson(request: Request, maxLength: number) {
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return null;
  if (Number(request.headers.get("Content-Length")) > maxLength * 4) return null;
  const value = await request.text();
  if (value.length > maxLength) return null;
  try { return JSON.parse(value); } catch { return null; }
}

const accountSummary = (user: {id: string; email?: string; created_at: string; last_sign_in_at?: string;
  email_confirmed_at?: string; banned_until?: string; user_metadata?: Record<string, unknown>}) => ({
  id: user.id, email: user.email ?? "", created_at: user.created_at,
  last_sign_in_at: user.last_sign_in_at ?? null, confirmed: Boolean(user.email_confirmed_at),
  suspended: Boolean(user.banned_until && Date.parse(user.banned_until) > Date.now()),
  display_name: typeof user.user_metadata?.display_name === "string" ? user.user_metadata.display_name.slice(0, 80) : "",
});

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
  const params = new URL(request.url).searchParams;
  const mode = params.get("mode");
  if (mode === "chat") {
    const room = params.get("room");
    if (room === "public" && request.method === "GET") {
      const { data, error } = await publicDb.from("public_chat_messages")
        .select("id,body,created_at,author_name,author_username,author_avatar,owner_message")
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(50);
      return error ? reply({ error: "Could not read chat" }, 500) : reply({ messages: data });
    }
    const token = request.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
    const ownerSession = token ? await isOwner(request) : false;
    const account = token && !ownerSession ? (await ownerDb.auth.getUser(token)).data.user : null;
    const id = account?.id ?? null;
    if (!id && !ownerSession) return reply({ error: room === "legend" ? "Not found" : "Sign in first" }, room === "legend" ? 404 : 401);

    if (room === "access" && request.method === "GET") {
      if (ownerSession) return reply({ verified: true, application: "approved", legend: true });
      const { data, error } = await ownerDb.rpc("community_chat_permissions", { account_id: id });
      return error ? reply({ error: "Could not read access" }, 500) : reply(data);
    }
    if (room === "application" && request.method === "POST" && !ownerSession) {
      const { data, error } = await ownerDb.rpc("submit_community_chat_application", { account_id: id });
      return error ? reply({ error: "Could not apply" }, 500)
        : data ? reply({ submitted: true }) : reply({ error: "Application unavailable" }, 409);
    }
    if (room !== "public" && room !== "legend") return reply({ error: "Not found" }, 404);
    if (room === "legend" && !ownerSession) {
      const { data, error } = await ownerDb.rpc("community_chat_permissions", { account_id: id });
      if (error || !data?.legend) return reply({ error: "Not found" }, 404);
    }
    if (room === "legend" && request.method === "GET") {
      const { data, error } = await ownerDb.rpc("read_community_legend_chat", { account_id: id, as_owner: ownerSession });
      return error ? reply({ error: "Could not read chat" }, 500) : reply({ messages: data });
    }
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    const body = await readJson(request, 12500);
    const message = typeof body?.text === "string" ? body.text.trim() : "";
    if (!message || message.length > 2000) return reply({ error: "Invalid message" }, 400);
    const { data, error } = await ownerDb.rpc("send_community_chat", {
      account_id: id, as_owner: ownerSession, room, message,
    });
    return error ? reply({ error: "Could not send message" }, 500)
      : data ? reply({ sent: true }, 201) : reply({ error: "Write access required" }, 403);
  }

  if (mode === "comments") {
    const post = params.get("id");
    if (!validId(post)) return reply({ error: "Post not found" }, 404);
    if (request.method === "GET") {
      const page = Math.min(10000, Math.max(0, Math.floor(Number(params.get("page")) || 0)));
      const { data, error } = await publicDb.from("post_comments").select(commentFields).eq("post_id", post)
        .order("created_at", { ascending: false }).order("id").range(page * 20, page * 20 + 19);
      return error ? reply({ error: "Could not read comments" }, 500) : reply({ comments: data });
    }
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    const body = await readJson(request, 12500);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!name || name.length > 80 || !text || text.length > 2000) return reply({ error: "Invalid comment" }, 400);
    const { data, error } = await ownerDb.rpc("submit_post_comment", {
      target_post: post, author_name: name, comment_body: text, queued: commentNeedsReview(name + " " + text),
    });
    if (error) return reply({ error: "Could not save comment" }, 500);
    if (data === "not_found") return reply({ error: "Post not found" }, 404);
    if (data === "rate_limited") return reply({ error: "Try again in a minute" }, 429);
    if (data !== "approved" && data !== "pending") return reply({ error: "Could not save comment" }, 500);
    return reply({ status: data }, 201);
  }

  if (mode === "moderation" || mode === "published-comments" || mode === "accounts") {
    if (!await isOwner(request)) return reply({ error: "Owner login required" }, 401);
    if (mode === "accounts") {
      const id = params.get("id");
      if (request.method === "POST") {
        const action = await readJson(request, 2000);
        if (action?.type === "invite") {
          const email = typeof action.email === "string" ? action.email.trim().toLowerCase() : "";
          if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return reply({ error: "Invalid email" }, 400);
          }
          const redirectTo = Deno.env.get("COMMUNITY_INVITE_REDIRECT");
          if (redirectTo !== "https://dragosvsegda.online/account.html") {
            return reply({ error: "Invitations are not configured" }, 503);
          }
          const { data, error } = await ownerDb.auth.admin.inviteUserByEmail(email, { redirectTo });
          if (error || !data.user) return reply({ error: "Could not send invite" }, 502);
          const { error: approvalError } = await ownerDb.rpc("set_community_manual_approval", {
            target_user: data.user.id, enabled: true,
          });
          return approvalError
            ? reply({ invited: true, approved: false }, 201)
            : reply({ invited: true, approved: true }, 201);
        }
        if (!validId(id)) return reply({ error: "Account not found" }, 404);
        if (action?.type === "chat-access") {
          if (!["approve", "reject", "revoke", "legend-grant", "legend-revoke"].includes(action.change)) {
            return reply({ error: "Invalid chat action" }, 400);
          }
          const { data, error } = await ownerDb.rpc("manage_community_chat_access", { account_id: id, change: action.change });
          return error ? reply({ error: "Could not update chat access" }, 502)
            : data ? reply({ updated: true }) : reply({ error: "Chat access unavailable" }, 409);
        }
        if (action?.type === "manual-approval" && typeof action.enabled === "boolean") {
          const { error } = await ownerDb.rpc("set_community_manual_approval", {
            target_user: id, enabled: action.enabled,
          });
          return error ? reply({ error: "Could not update approval" }, 502) : reply({ updated: true });
        }
        if (action?.type === "suspend" || action?.type === "restore") {
          const { error } = await ownerDb.auth.admin.updateUserById(id, {
            ban_duration: action.type === "suspend" ? "876000h" : "none",
          });
          return error ? reply({ error: "Could not update account" }, 502) : reply({ updated: true });
        }
        if (action?.type === "delete") {
          const { data, error } = await ownerDb.auth.admin.getUserById(id);
          if (error || !data.user) return reply({ error: "Account not found" }, 404);
          // Require confirmation tied to the exact account, never just a click.
          const expected = data.user.email || id;
          if (action.confirm !== expected) return reply({ error: "Account confirmation does not match" }, 400);
          const { error: removeError } = await ownerDb.auth.admin.deleteUser(id);
          return removeError ? reply({ error: "Could not remove account" }, 502) : reply({ removed: true });
        }
        return reply({ error: "Invalid account action" }, 400);
      }
      if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405);
      if (id !== null) {
        if (!validId(id)) return reply({ error: "Account not found" }, 404);
        const { data, error } = await ownerDb.auth.admin.getUserById(id);
        if (error || !data.user) return reply({ error: "Account not found" }, 404);
        const { data: review, error: reviewError } = await ownerDb.rpc("read_community_owner_profile", { target_user: id });
        if (reviewError) return reply({ error: "Could not read account profile" }, 502);
        const { data: chat, error: chatError } = await ownerDb.rpc("community_chat_permissions", { account_id: id });
        if (chatError) return reply({ error: "Could not read chat access" }, 502);
        return reply({ account: { ...accountSummary(data.user), ...review, chat } });
      }
      const page = Math.min(10000, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
      const { data, error } = await ownerDb.auth.admin.listUsers({ page, perPage: 30 });
      if (error) return reply({ error: "Could not read accounts" }, 500);
      return reply({ accounts: data.users.map(accountSummary), next: data.users.length === 30 ? page + 1 : null });
    }
    const publishedComments = mode === "published-comments";
    if (request.method === "GET") {
      const page = Math.min(10000, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
      const { data, error } = await ownerDb.from("post_comments").select(commentFields + ",posts(title)")
        .eq("status", publishedComments ? "approved" : "pending")
        .order("created_at", { ascending: !publishedComments }).order("id")
        .range((page - 1) * 30, page * 30 - 1);
      return error ? reply({ error: "Could not read comments" }, 500)
        : reply({ comments: data, next: data.length === 30 ? page + 1 : null });
    }
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    const action = await readJson(request, 1000);
    if (publishedComments) {
      if (!validId(action?.id) || action?.hide !== true) return reply({ error: "Invalid comment" }, 400);
      const { data, error } = await ownerDb.from("post_comments").update({ status: "rejected" })
        .eq("id", action.id).eq("status", "approved").select("id").maybeSingle();
      return error ? reply({ error: "Could not remove comment" }, 500)
        : data ? reply({ removed: true }) : reply({ error: "Comment already removed" }, 409);
    }
    if (!validId(action?.id) || typeof action?.approve !== "boolean") return reply({ error: "Invalid review" }, 400);
    const { data, error } = await ownerDb.rpc("review_post_comment", { comment_id: action.id, approve: action.approve });
    return error ? reply({ error: "Could not review comment" }, 500)
      : data ? reply({ reviewed: true }) : reply({ error: "Comment already reviewed" }, 409);
  }

  if (request.method === "GET" && (mode === "photo" || mode === "editor-photo")) {
    const id = params.get("id");
    const index = params.get("position");
    const position = Number(index);
    if (!validId(id) || index === null || !Number.isInteger(position) ||
        position < 0 || position >= maxPhotos) return reply({ error: "Photo not found" }, 404);

    const ownerPreview = mode === "editor-photo";
    if (ownerPreview && !await isOwner(request)) return reply({ error: "Owner login required" }, 401);
    const db = ownerPreview ? ownerDb : publicDb;
    const { data, error } = await db.from("post_photos").select("cloudinary_public_id")
      .eq("post_id", id).eq("position", position).maybeSingle();
    if (error) return reply({ error: "Could not read photo" }, 500);
    if (!data) return reply({ error: "Photo not found" }, 404);
    const cloud = mediaCredentials();
    if (!cloud) return reply({ error: "Photo storage unavailable" }, 503);
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const params = await signedMediaParams(cloud, {
        public_id: data.cloudinary_public_id, format: "jpg", type: "authenticated",
        timestamp: String(timestamp), expires_at: String(timestamp + 60),
      });
      const upstream = await fetch(mediaEndpoint(cloud, "download") + "?" + new URLSearchParams(params));
      if (!upstream.ok || !upstream.body) return reply({ error: "Photo storage unavailable" }, 502);
      headers.set("Content-Type", "image/jpeg");
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(upstream.body, { headers });
    } catch {
      return reply({ error: "Photo storage unavailable" }, 502);
    }
  }
  if (request.method === "GET" && mode !== "editor") {
    const page = Math.min(10000, Math.max(0, Math.floor(Number(new URL(request.url).searchParams.get("page")) || 0)));
    const archive = mode === "archive";
    const query = publicDb.from("posts").select(editorFields)
      .order("published_at", { ascending: false }).order("id").range(page * 20, page * 20 + 19);
    const { data, error } = await (archive ? query.not("archived_at", "is", null) : query.is("archived_at", null));
    return error ? reply({ error: "Could not read posts" }, 500) : reply({ posts: data });
  }

  if (request.method !== "GET" && request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  if (!await isOwner(request)) return reply({ error: "Owner login required" }, 401);
  if (request.method === "GET") {
    const { data, error } = await ownerDb.from("posts").select(editorFields)
      .order("created_at", { ascending: false }).order("id");
    return error ? reply({ error: "Could not read posts" }, 500) : reply({ posts: data });
  }

  if (mode === "upload-photo") {
    if (!request.headers.get("Content-Type")?.startsWith("multipart/form-data")) {
      return reply({ error: "Use a photo form", code: "photo_type" }, 415);
    }
    const declaredSize = Number(request.headers.get("Content-Length"));
    if (declaredSize > maxBytes + 16384) return reply({ error: "Photo too large", code: "photo_size" }, 413);
    let form;
    try { form = await request.formData(); } catch { return reply({ error: "Invalid photo form", code: "photo_type" }, 400); }
    const id = form.get("id");
    const photo = form.get("photo");
    const alt = form.get("alt");
    if (!validId(id) || !(photo instanceof File) || typeof alt !== "string" ||
        alt.trim().length > 300) {
      return reply({ error: "Invalid photo", code: "photo_type" }, 400);
    }
    if (!photo.size || photo.size > maxBytes) return reply({ error: "Photo too large", code: "photo_size" }, 413);
    if (!await supportedPhoto(photo)) return reply({ error: "Invalid photo", code: "photo_type" }, 400);
    const { data: post, error: readError } = await ownerDb.from("posts").select(editorFields)
      .eq("id", id).maybeSingle();
    if (readError) return reply({ error: "Could not read post" }, 500);
    if (!post) return reply({ error: "Post not found" }, 404);
    const used = new Set(post.post_photos.map(photo => photo.position));
    if (used.size >= maxPhotos) return reply({ error: "Photo limit reached", code: "photo_limit" }, 409);
    const cloud = mediaCredentials();
    if (!cloud) return reply({ error: "Photo storage unavailable", code: "photo_storage" }, 503);

    const publicId = "site-posts/" + crypto.randomUUID();
    try {
      await uploadImage(cloud, photo, publicId);
    } catch {
      console.error("Cloudinary image upload failed");
      return reply({ error: "Photo storage unavailable", code: "photo_storage" }, 502);
    }

    for (let position = 0; position < maxPhotos; position++) {
      if (used.has(position)) continue;
      const { data: attached, error } = await ownerDb.from("post_photos").insert({
        post_id: id, position, cloudinary_public_id: publicId, alt_text: alt.trim(),
      }).select(photoFields).single();
      if (attached) {
        post.post_photos.push(attached);
        return reply({ post });
      }
      if (error?.code !== "23505") {
        // The request may have committed despite a dropped connection.
        // Keep the media so a committed attachment remains readable.
        console.error("Could not confirm photo association");
        return reply({ error: "Could not confirm photo association", code: "photo_storage" }, 502);
      }
    }
    try { await destroyImage(cloud, publicId); }
    catch { console.error("Could not clean up unattached photo"); }
    return reply({ error: "Photo limit reached", code: "photo_limit" }, 409);
  }

  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return reply({ error: "Use JSON" }, 415);
  const bytes = await request.text();
  if (bytes.length > 130000) return reply({ error: "Request too large" }, 413);
  let body;
  try { body = JSON.parse(bytes); } catch { return reply({ error: "Invalid JSON" }, 400); }
  const { id, action, title, body: text } = body ?? {};
  if (id !== undefined && !validId(id)) {
    return reply({ error: "Invalid post" }, 400);
  }
  if (action === "archive" || action === "restore") {
    if (!id) return reply({ error: "Invalid post" }, 400);
    const { data, error } = await ownerDb.from("posts")
      .update({ archived_at: action === "archive" ? new Date().toISOString() : null })
      .eq("id", id).not("published_at", "is", null).select(editorFields).maybeSingle();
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
  const { data, error } = await change.select(editorFields).maybeSingle();
  return error ? reply({ error: "Could not save post" }, 500)
    : data ? reply({ post: data }) : reply({ error: "Post not found" }, 404);
});
