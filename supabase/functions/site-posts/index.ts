import { limitedBody, readJson } from "./request-limits.ts";
import { chessMatch } from "./chess-match.mjs";
import { drainPixel, pixelConfig, pixelTicket } from "./pixel-relay.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { battleshipRoute } from "./battleship-relay.ts";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@6";

const keys = createRemoteJWKSet(new URL(
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
));
const requiredEnv = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error("Missing required server configuration: " + name);
  return value;
};
const url = requiredEnv("SUPABASE_URL");
const firebaseProject = "ndnmdnm-4a4da";
const owner = "j8tdNlMHZjPpkNWJLch9F2l5TCw1";
const inviteCallback = "https://dragosvsegda.online/account.html";
const publicDb = createClient(url, requiredEnv("SUPABASE_ANON_KEY"));
const ownerDb = createClient(url, requiredEnv("SUPABASE_SERVICE_ROLE_KEY"));
// The service RPC interface can only dequeue committed events, never a client message.
const relayRpc=(name:string,args:Record<string,unknown>={})=>ownerDb.rpc(name,args);
async function relayAfterCommit(config:ReturnType<typeof pixelConfig>) {
  if(!config) return;
  const task=drainPixel(config,relayRpc).catch(()=>undefined);
  const runtime=(globalThis as {EdgeRuntime?:{waitUntil:(p:Promise<unknown>)=>void}}).EdgeRuntime;
  if(runtime) runtime.waitUntil(task);
  else await task;
}
const allowedOrigins = new Set(["https://dragosvsegda.online", "https://www.dragosvsegda.online"]);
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
const editorFields = `${fields},post_photos(${photoFields})` as const;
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

type Delivery = { key:string; op:string; status:string; payload: {email?:string;photo_bytes?:string;mime?:string} };
async function deliver(job:Delivery) {
  let accountId:string|null=null;
  if(job.op==="account.invite_requested" && job.status==="sending"){
    // An accepted Auth invitation can be reconciled without sending another email.
    return ownerDb.rpc("admin_finish_delivery",{k:job.key,account_id:null});
  }
  const redirectTo=Deno.env.get("COMMUNITY_INVITE_REDIRECT");
  const cloud=mediaCredentials();
  if(job.op==="account.invite_requested" && redirectTo!==inviteCallback) throw Error("Invite configuration unavailable");
  if(job.op==="post.photo.requested" && !cloud) throw Error("Media configuration unavailable");
  const claim=await ownerDb.rpc("admin_claim_delivery",{k:job.key});
  if(claim.data!==true) throw Error("Delivery already claimed");
  if(job.op==="account.invite_requested"){
    const sent=await ownerDb.auth.admin.inviteUserByEmail(job.payload.email!,{redirectTo});
    if(sent.error || !sent.data.user) throw Error("Invitation delivery unconfirmed");
    accountId=sent.data.user.id;
  } else {
    const bytes=Uint8Array.from(atob(job.payload.photo_bytes!),c=>c.charCodeAt(0));
    await uploadImage(cloud!,new File([bytes],"photo",{type:job.payload.mime}),"site-posts/"+job.key);
  }
  return ownerDb.rpc("admin_finish_delivery",{k:job.key,account_id:accountId});
}

async function resumeDelivery(){
  const {data,error}=await ownerDb.rpc("admin_pending_delivery");
  if(error) throw error;
  if(data){ const finish=await deliver(data); if(finish.error) throw finish.error; }
}

async function verifiedOwnerUid(request: Request): Promise<string | null> {
  if (!owner || !firebaseProject) return null;
  const token = request.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if (!token) return null;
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
      typeof payload.auth_time === "number" && payload.auth_time <= now ? payload.sub : null;
  } catch {
    return null;
  }
}

async function isOwner(request: Request) {
  return (await verifiedOwnerUid(request)) !== null;
}

const actorToken = (request: Request) => request.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1] ?? null;
const unsafeAuditReason = (value: unknown) => typeof value === "string" &&
  (value.length > 500 || /(?:\+?\d[\d\s().-]{5,}\d|password|token|sms\s*code|secret)/i.test(value));

async function moderationActor(request: Request, permission: string) {
  if (await isOwner(request)) return { id: owner, kind: "firebase_owner" as const };
  const token = actorToken(request);
  if (!token) return null;
  const { data, error } = await ownerDb.auth.getUser(token);
  if (error || !data.user) return null;
  const { data: allowed, error: permissionError } = await ownerDb.rpc("admin_has_permission", {
    p_user_id: data.user.id, p_permission: permission,
  });
  return permissionError || allowed !== true ? null : { id: data.user.id, kind: "supabase_user" as const };
}

async function ownerActor(request: Request) {
  const uid = await verifiedOwnerUid(request);
  return uid ? { id: uid, kind: "firebase_owner" as const } : null;
}

const commentFields = "id,post_id,display_name,body,created_at,profile_username,profile_avatar";
const moderationWords = /(?:^|[^\p{L}])(?:бля(?:д[ьи]|ть)?|пизд[\p{L}]*|ху[йеяю][\p{L}]*|мудак[\p{L}]*|г[ао]ндон[\p{L}]*|п[иі]д(?:[ао]р|ор|ер)[\p{L}]*|[её]б(?:а|л|н|у)[\p{L}]*|нахуй|fuck[\p{L}]*|shit[\p{L}]*)(?=$|[^\p{L}])/iu;

function commentNeedsReview(text: string) {
  const normalized = text.normalize("NFKC").replace(/[\u200b-\u200f\u2060\ufeff]/g, "");
  return moderationWords.test(normalized) || /(?:https?:\/\/|www\.|t\.me\/)/i.test(normalized);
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
  // Exact local origin for chess-only Preview requests; other modes keep their original policy.
  const previewChess = new URL(request.url).searchParams.get("mode")==="chess-match"
    && origin==="http://127.0.0.1:8799" && url==="https://udsvbdusippbtoppkteq.supabase.co"
    && Deno.env.get("CHESS_HOSTED_PREVIEW")==="1";
  const originAllowed = Boolean(origin && (allowedOrigins.has(origin)||previewChess));
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Origin", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  if (origin && originAllowed) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "authorization, content-type, idempotency-key, x-profile-token" + (new URL(request.url).searchParams.get("mode")==="chess-match" ? ", apikey" : ""));
  }
  const reply = (data: unknown, status = 200) => Response.json(data, { status, headers });

  if (origin && !originAllowed) return reply({ error: "Origin denied" }, 403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const key = request.headers.get("Idempotency-Key") ?? "";
  const command = (actor: {id:string;kind:string}, op:string, args:Record<string,unknown>) =>
    ownerDb.rpc("admin_command", {k:key,actor:actor.id,kind:actor.kind,op,args});
  const ownerIdentity = {id:owner,kind:"firebase_owner"};
  const readPost = async (id:string) => {
    const {data,error} = await ownerDb.from("posts").select(editorFields).eq("id",id).single();
    return error ? reply({error:"Could not read post"},502) : reply({post:data});
  };
  const params = new URL(request.url).searchParams;
  const mode = params.get("mode");
  if (mode === "chess-match") {
    // Prepared Preview candidate only. No UI or environment opt-in is changed here.
    if (Deno.env.get("CHESS_HOSTED_PREVIEW") !== "1") return reply({error:"Disabled"},404);
    if (request.method !== "POST") return reply({error:"POST required"},405);
    if (!originAllowed) return reply({error:"Origin required"},403);
    const token=actorToken(request);
    if (!token) return reply({error:"Unauthorized"},401);
    const {data,error}=await ownerDb.auth.getUser(token);
    if (error || !data.user) return reply({error:"Unauthorized"},401);
    return chessMatch(await readJson(request,512),data.user.id,relayRpc,reply);
  }
  if (mode === "battleship-ticket" || mode === "battleship-move") {
    if (request.method !== "POST") return reply({error:"POST required"},405);
    if (!origin || !allowedOrigins.has(origin)) return reply({error:"Origin required"},403);
    const auth = request.headers.get("Authorization") || "";
    if (!/^Bearer [\w.-]+$/.test(auth)) return reply({error:"Unauthorized"},401);
    const args = await readJson(request,2048);
    // PostgREST authenticates the user and the RPC checks their current room membership.
    return battleshipRoute(mode,args,Deno.env.get("ABLY_BATTLESHIP_KEY"),
      input => publicDb.rpc("battleship",input).setHeader("Authorization",auth),reply);
  }
  if (mode === "pixel-ticket" || mode === "pixel-drain" || mode === "pixel-place") {
    if (request.method !== "POST") return reply({error:"POST required"},405);
    const config = pixelConfig(Deno.env.get("ABLY_PIXEL_KEY"),Deno.env.get("ABLY_PIXEL_PREFIX"));
    if (mode === "pixel-ticket") {
      if(!config) return reply({disabled:true});
      // Public spectator ticket, no client-defined channels or claims.
      if (!origin || !allowedOrigins.has(origin)) return reply({error:"Origin required"},403);
      const body=await readJson(request,64);
      if (!body || typeof body!=="object" || Array.isArray(body) || Object.keys(body).length)
        return reply({error:"Empty object required"},400);
      try { return reply(await pixelTicket(config,relayRpc)); }
      catch { return reply({error:"Stream unavailable"},503); }
    }
    const auth = request.headers.get("Authorization") || "";
    if (mode === "pixel-drain") {
      const secret = Deno.env.get("ABLY_PIXEL_DRAIN_SECRET");
      if(origin || !secret || secret.length<32 || auth!=="Bearer "+secret) return reply({error:"Forbidden"},403);
      if(!config) return reply({error:"Disabled"},503);
      try { return reply(await drainPixel(config,relayRpc)); }
      catch { return reply({error:"Relay unavailable"},503); }
    }
    if (!/^Bearer [\w.-]+$/.test(auth)) return reply({error:"Unauthorized"},401);
    const args=await readJson(request,512);
    const fields=["p_event","p_request","p_x","p_y","p_color"];
    if (!args || typeof args!=="object" || Object.keys(args).length!==5 ||
      !fields.every(k=>Object.hasOwn(args,k)) ||
      ![args.p_event,args.p_request].every(v=>typeof v==="string" && /^[a-f0-9-]{36}$/i.test(v)) ||
      ![args.p_x,args.p_y,args.p_color].every(Number.isSafeInteger)) return reply({error:"Invalid pixel"},400);
    // PostgREST verifies the supplied JWT. Never place via the service role.
    const {data,error}=await publicDb.rpc("pixel_place",args).setHeader("Authorization",auth);
    if (error) {
      const expected=error.code==="P0001" && /^[A-Z_]{3,48}$/.test(error.message);
      return reply({error:{message:expected?error.message:"UNAVAILABLE"}},expected?409:403);
    }
    await relayAfterCommit(config);
    return reply({data,error:null});
  }
  if (mode === "pixel-admin") {
    const uid = await verifiedOwnerUid(request);
    if (!uid) return reply({error:"Owner required"},403);
    if (request.method !== "POST") return reply({error:"Method not allowed"},405);
    const body = await readJson(request,4096);
    const action = body?.operation;
    const args = body?.args;
    if (!["list","create","history","pause","resume","finish","archive","undo","cooldown"].includes(action) ||
        !args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(body).some(k => k !== "operation" && k !== "args")) {
      return reply({error:"Invalid operation"},400);
    }
    const fields = action === "list" ? [] : action === "create" ? ["title","size","cooldown","palette"]
      : action === "cooldown" ? ["eventId","cooldown","confirm"]
      : action === "history" ? ["eventId","before"] : action === "undo" ? ["eventId","revisions","confirm"]
      : ["eventId","confirm"];
    if (Object.keys(args).some(k => !fields.includes(k)) ||
        (fields.includes("confirm") && args.confirm !== true)) return reply({error:"Invalid arguments"},400);
    if (action==="cooldown" && (!Number.isInteger(args.cooldown) || args.cooldown<1 || args.cooldown>86400))
      return reply({error:"Invalid interval"},400);
    const {data,error} = action==="cooldown"
      ? await ownerDb.rpc("admin_pixel_cooldown",{p_actor:uid,p_args:args})
      : await ownerDb.rpc("admin_pixel",{p_action:action,p_actor:uid,p_args:args});
    if (error) {
      const conflict = ["EVENT_EXISTS","INVALID_STATE","NOT_FOUND","INVALID_UNDO"].includes(error.message);
      return reply({error:"Pixel operation rejected"},conflict ? 409 :
        error.code === "P0001" || error.code?.startsWith("22") ? 400 : 502);
    }
    if (action!=="list" && action!=="history")
      await relayAfterCommit(pixelConfig(Deno.env.get("ABLY_PIXEL_KEY"),Deno.env.get("ABLY_PIXEL_PREFIX")));
    return reply(data);
  }
  if (mode === "owner-profile") {
    const uid = await verifiedOwnerUid(request);
    if (!uid) return reply({error:"Owner required"},403);
    if (request.method !== "POST") return reply({error:"Method not allowed"},405);
    const body = await readJson(request,1024);
    if (body?.operation !== "link" && body?.operation !== "unlink") return reply({error:"Invalid operation"},400);
    const linking = body.operation === "link";
    let profileId: string | null = null;
    if (linking) {
      const token = request.headers.get("X-Profile-Token");
      if (!token) return reply({error:"Profile session required"},401);
      const {data,error} = await ownerDb.auth.getUser(token);
      if (error || !data.user || data.user.id !== body.profile_id) return reply({error:"Profile session mismatch"},403);
      profileId = data.user.id;
    }
    const {data,error} = await ownerDb.rpc("change_owner_profile",{actor:uid,profile_id:profileId,linking});
    return error || !data ? reply({error:"Profile unavailable or already linked"},409) : reply({linked:linking});
  }
  if (mode === "roles" || mode === "admin-audit" || mode === "support" || mode === "support-account") {
    const actor = await ownerActor(request);
    if (!actor) return reply({ error: "Owner login required" }, 401);
    if (mode === "roles") {
      if (request.method === "GET") {
        const { data, error } = await ownerDb.rpc("admin_roles_catalog");
        return error ? reply({ error: "Could not read roles" }, 500) : reply(data);
      }
      if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
      const action = await readJson(request, 5000);
      if (action?.type === "save") {
        if (action.id === "system.owner") return reply({error:"Protected owner"},403);
        const {data:id,error}=await command(actor,action.archived ? "role.archived":"role.saved",action);
        return error ? reply({error:"Could not save role"},409) : reply({saved:true,id});
      }
      if (action?.type === "permissions") {
        if (typeof action.role_id !== "string" || action.role_id === "system.owner" ||
            !Array.isArray(action.permissions) || action.permissions.length > 40 ||
            action.permissions.some((item: unknown) => typeof item !== "string")) {
          return reply({ error: "Invalid status permissions" }, 400);
        }
        const {error}=await command(actor,"role.permissions.changed",{id:action.role_id,permissions:action.permissions});
        return error ? reply({error:"Could not change permissions"},409) : reply({updated:true});
      }
      if (action?.type === "assign" || action?.type === "revoke") {
        if (!validId(action.user_id) || typeof action.role_id !== "string" || action.role_id === "system.owner") {
          return reply({ error: "The owner status cannot be assigned" }, 403);
        }
        if (unsafeAuditReason(action.reason)) return reply({ error: "The reason contains sensitive data or is too long" }, 400);
        const {error}=await command(actor,action.type === "assign" ? "role.assigned":"role.revoked",{id:action.user_id,role_id:action.role_id,reason:action.reason});
        return error ? reply({error:"Could not change role"},409) : reply({updated:true});
      }
      return reply({ error: "Invalid status action" }, 400);
    }
    if (mode === "admin-audit") {
      if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405);
      const page = Math.min(10000, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
      const target = params.get("user")?.slice(0, 128) ?? null;
      const action = params.get("action")?.slice(0, 64) ?? null;
      const { data, error } = await ownerDb.rpc("admin_read_audit", { p_user_id: target, p_action: action, p_page: page });
      if (error) return reply({ error: "Could not read action history" }, 500);
      const rows = Array.isArray(data) ? data : [];
      return reply({ entries: rows.slice(0, 30), next: rows.length > 30 ? page + 1 : null });
    }
    if (mode === "support") {
      await ownerDb.rpc("admin_expire_support_requests");
      if (request.method === "GET") {
        const page = Math.min(10000, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
        const { data, error } = await ownerDb.rpc("admin_support_requests", { p_page: page });
        if (error) return reply({ error: "Could not read support requests" }, 500);
        const rows = Array.isArray(data) ? data : [];
        return reply({ requests: rows.slice(0, 30), next: rows.length > 30 ? page + 1 : null });
      }
      if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
      const action = await readJson(request, 2000);
      if (action?.type === "request") {
        if (!validId(action.user_id) || !Array.isArray(action.scopes) || action.scopes.length < 1 || action.scopes.length > 2 ||
            action.scopes.some((scope: unknown) => !["profile.read", "profile.update"].includes(scope as string)) ||
            new Set(action.scopes).size !== action.scopes.length) return reply({ error: "Invalid support request" }, 400);
        const {data:id,error}=await command(actor,"support.requested",{id:action.user_id,scopes:action.scopes});
        return error ? reply({error:"Could not request support"},409) : reply({created:true,id},201);
      }
      if(action?.type==="complete" && validId(action.request_id)){
        const {error}=await command(actor,"support.completed",{id:action.request_id});
        return error ? reply({error:"Could not complete support"},409) : reply({completed:true});
      }
      return reply({ error: "Invalid support action" }, 400);
    }
    if (mode === "support-account") {
      await ownerDb.rpc("admin_expire_support_requests");
      const requestId = params.get("id");
      if (!validId(requestId)) return reply({ error: "Support permission not found" }, 404);
      const { data: grant, error: grantError } = await ownerDb.rpc("admin_get_support_request", { p_request_id: requestId });
      if (grantError || !grant || grant.status !== "approved" || grant.requested_by !== actor.id ||
          !grant.active_until || Date.parse(grant.active_until) <= Date.now()) return reply({ error: "Support permission expired or revoked" }, 403);
      if (request.method === "GET") {
        if (!grant.requested_scopes.includes("profile.read")) return reply({ error: "Profile reading was not approved" }, 403);
        const { data: profile, error } = await ownerDb.rpc("admin_read_supported_profile", { p_request_id: requestId, p_actor: actor.id });
        return error ? reply({ error: "Could not read the approved profile fields" }, 500) : profile ? reply({ profile }) : reply({ error: "Support access ended" }, 403);
      }
      if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
      if (!grant.requested_scopes.includes("profile.update")) return reply({ error: "Profile changes were not approved" }, 403);
      const action = await readJson(request, 1000);
      const values: Record<string, string> = {};
      if (typeof action?.display_name === "string") values.display_name = action.display_name.trim();
      if (typeof action?.avatar === "string") values.avatar = action.avatar;
      if (!Object.keys(values).length || Object.keys(action).some(key => !["display_name", "avatar"].includes(key))) {
        return reply({ error: "Only the approved nickname and avatar fields can be changed" }, 400);
      }
      const { data, error } = await command(actor,"support.profile.updated",{id:requestId,values});
      if (error || !data) return reply({ error: "Could not update the approved profile fields" }, 400);
      return reply({ profile: data });
    }
  }
  async function withBadges(rows: {id:string}[], source:string, field:string, extra:Record<string,unknown> = {}) {
    if (!rows.length) return reply({...extra,[field]:[]});
    const {data,error} = await ownerDb.rpc("owner_badged_entries",{source,ids:rows.map(row=>row.id)});
    if (error) return reply({error:"Could not read badges"},500);
    const badges = new Set(data);
    return reply({...extra,[field]:rows.map(row=>({...row,site_owner:badges.has(row.id)}))});
  }
  if (mode === "game-stats") {
    if (request.method !== "GET") return reply({error:"Method not allowed"},405);
    if (!await isOwner(request)) return reply({error:"Owner required"},403);
    const page = Number(params.get("page") || 0);
    if (!Number.isSafeInteger(page) || page < 0 || page > 100000) return reply({error:"Invalid page"},400);
    const {data,error}=await ownerDb.rpc("admin_game_stats",{page_no:page});
    return error ? reply({error:"Statistics unavailable"},500) : reply(data);
  }
  if (mode === "chat") {
    const room = params.get("room");
    if (room === "public" && request.method === "GET" && !actorToken(request)) {
      const { data, error } = await publicDb.from("public_chat_messages")
        .select("id,body,created_at,author_name,author_username,author_avatar,owner_message,reply_to")
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(50);
      return error ? reply({ error: "Could not read chat" }, 500) : withBadges(data || [],room,"messages");
    }
    const token = request.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
    const ownerSession = token ? await isOwner(request) : false;
    const account = token && !ownerSession ? (await ownerDb.auth.getUser(token)).data.user : null;
    const id = account?.id ?? null;
    if (!id && !ownerSession) return reply({ error: room === "legend" ? "Not found" : "Sign in first" }, room === "legend" ? 404 : 401);

    if (room === "access" && request.method === "GET") {
      if (ownerSession) {
        const {data,error}=await ownerDb.rpc("community_policy_owner_chat_access");
        return error ? reply({error:"Could not read access"},500) : reply(data);
      }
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
    if (request.method === "GET") {
      const { data, error } = await ownerDb.rpc("read_community_chat_feed", { account_id: id, as_owner: ownerSession, room });
      return error ? reply({ error: "Could not read chat" }, 500) : withBadges(data || [],room,"messages");
    }
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    const body = await readJson(request, 12500);
    const message = typeof body?.text === "string" ? body.text.trim() : "";
    if (!message || message.length > 2000) return reply({ error: "Invalid message" }, 400);
    const parent = body?.reply_to ?? null;
    if (parent !== null && !validId(parent)) return reply({ error: "Invalid reply" }, 400);
    const { data, error } = await ownerDb.rpc("send_community_chat_entry", {
      account_id: id, as_owner: ownerSession, room, message, p_reply: parent,
    });
    return error ? reply({ error: "Could not send message" }, 500)
      : data ? reply({ sent: true }, 201)
      : parent ? reply({ error: "Reply unavailable" }, 409) : reply({ error: "Write access required" }, 403);
  }

  if (mode === "comments") {
    const post = params.get("id");
    if (!validId(post)) return reply({ error: "Post not found" }, 404);
    if (request.method === "GET") {
      const page = Math.min(10000, Math.max(0, Math.floor(Number(params.get("page")) || 0)));
      const { data, error } = await publicDb.from("post_comments").select(commentFields).eq("post_id", post)
        .order("created_at", { ascending: false }).order("id").range(page * 20, page * 20 + 19);
      return error ? reply({ error: "Could not read comments" }, 500) : withBadges(data || [],"comments","comments");
    }
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    const body = await readJson(request, 12500);
    let name = typeof body?.name === "string" ? body.name.trim() : "";
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    let accountId: string | null = null;
    if (request.headers.has("Authorization")) {
      const token = actorToken(request);
      if (!token) return reply({error:"Invalid session"},401);
      const {data,error} = await ownerDb.auth.getUser(token);
      if (error || !data.user) return reply({error:"Invalid session"},401);
      accountId = data.user.id;
      const profileDb = createClient(url, requiredEnv("SUPABASE_ANON_KEY"), {global:{headers:{Authorization:"Bearer " + token}}});
      const profile = await profileDb.from("community_profiles").select("display_name,username").eq("user_id",accountId).maybeSingle();
      if (profile.error || !profile.data?.username) return reply({error:"Complete profile"},409);
      name = profile.data.display_name;
    }
    if (!name || name.length > 80 || !text || text.length > 2000) return reply({ error: "Invalid comment" }, 400);
    const { data, error } = await ownerDb.rpc(accountId ? "submit_profile_comment" : "submit_post_comment", {
      target_post: post, ...(accountId ? {account_id:accountId,expected_name:name} : {author_name:name}), comment_body: text, queued: commentNeedsReview(name + " " + text),
    });
    if (error) return reply({ error: "Could not save comment" }, 500);
    if (data === "policy_required") return reply({error:"Account and current terms required"},403);
    if (data === "profile_required") return reply({error:"Complete profile"},409);
    if (data === "not_found") return reply({ error: "Post not found" }, 404);
    if (data === "rate_limited") return reply({ error: "Try again in a minute" }, 429);
    if (data !== "approved" && data !== "pending") return reply({ error: "Could not save comment" }, 500);
    return reply({ status: data }, 201);
  }

  if (mode === "moderation" || mode === "published-comments" || mode === "accounts") {
    const actor = mode === "accounts" ? await ownerActor(request)
      : await moderationActor(request, mode === "published-comments" ? "comments.delete_any" : "comments.moderate");
    if (!actor) return reply({ error: "Required administrative permission is missing" }, 401);
    if (mode === "accounts") {
      if(request.method==="GET") { try { await resumeDelivery(); } catch { console.error("Administrative delivery pending"); } }
      const id = params.get("id");
      if (request.method === "POST") {
        const action = await readJson(request, 2000);
        if (action?.type === "invite") {
          const email = typeof action.email === "string" ? action.email.trim().toLowerCase() : "";
          if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return reply({ error: "Invalid email" }, 400);
          }
          const redirectTo = Deno.env.get("COMMUNITY_INVITE_REDIRECT");
          if (redirectTo !== inviteCallback) {
            return reply({ error: "Invitations are not configured" }, 503);
          }
          const queued=await command(actor,"account.invite_requested",{email});
          if(queued.error) return reply({error:"Could not queue invitation"},409);
          if(queued.data?.done) return reply({invited:true,approved:true});
          let finish;
          try { finish=await deliver({key,op:"account.invite_requested",status:"pending",payload:{email}}); }
          catch { return reply({error:"Invitation pending reconciliation"},502); }
          return finish.error ? reply({error:"Invitation pending reconciliation"},502) : reply({invited:true,approved:true},201);
        }
        if (!validId(id)) return reply({ error: "Account not found" }, 404);
        if (action?.type === "chat-access") {
          if (!["approve", "reject", "revoke", "legend-grant", "legend-revoke"].includes(action.change)) {
            return reply({ error: "Invalid chat action" }, 400);
          }
          if (unsafeAuditReason(action.reason)) return reply({ error: "The reason contains sensitive data or is too long" }, 400);
          const {error}=await command(actor,"chat.access.changed",{id,change:action.change,reason:action.reason});
          return error ? reply({error:"Could not update chat"},409) : reply({updated:true});
        }
        if(action?.type==="manual-approval" && typeof action.enabled==="boolean"){
          const {error}=await command(actor,action.enabled?"account.manually_approved":"account.manual_approval_revoked",{id});
          return error ? reply({error:"Could not change approval"},409) : reply({updated:true});
        }
        if (action?.type === "block" || action?.type === "restore") {
          if (action.type === "block" && (typeof action.reason !== "string" || !action.reason.trim() || unsafeAuditReason(action.reason))) {
            return reply({ error: "A reason of up to 500 characters is required" }, 400);
          }
          const blocked = action.type === "block";
          const {error}=await command(actor,blocked?"account.blocked":"account.restored",{id,reason:blocked?action.reason.trim():null});
          return error ? reply({error:"Could not change block"},409) : reply({updated:true});
        }
        if (action?.type === "delete") {
          return reply({ error: "Account deletion is disabled until the separate data-retention flow is implemented" }, 409);
        }
        return reply({ error: "Invalid account action" }, 400);
      }
      if (request.method !== "GET") return reply({ error: "Method not allowed" }, 405);
      if (id !== null) {
        if (!validId(id)) return reply({ error: "Account not found" }, 404);
        const { data: account, error: detailError } = await ownerDb.rpc("admin_community_user_detail", { p_user_id: id });
        if (detailError || !account) return reply({ error: "Could not read account profile" }, 502);
        const { data: history, error: historyError } = await ownerDb.rpc("admin_read_audit", {
          p_user_id: id, p_action: null, p_page: 1,
        });
        if (historyError) return reply({ error: "Could not read account history" }, 502);
        const { data: chat, error: chatError } = await ownerDb.rpc("community_chat_permissions", { account_id: id });
        if (chatError) return reply({ error: "Could not read chat access" }, 502);
        return reply({ account: { ...account, suspended: account.auth_blocked || account.blocked, chat }, history: (history || []).slice(0, 30) });
      }
      const page = Math.min(10000, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
      const query = params.get("q")?.trim().slice(0, 80) || null;
      const role = params.get("role")?.trim().slice(0, 64) || null;
      const status = params.get("status")?.trim().slice(0, 32) || "all";
      const sort = params.get("sort")?.trim().slice(0, 32) || "created_desc";
      const { data, error } = await ownerDb.rpc("admin_list_community_users", {
        p_query: query, p_role: role, p_status: status, p_sort: sort, p_page: page,
      });
      if (error) return reply({ error: "Could not read accounts" }, 500);
      const rows = Array.isArray(data) ? data : [];
      return reply({ accounts: rows.slice(0, 30), next: rows.length > 30 ? page + 1 : null });
    }
    const publishedComments = mode === "published-comments";
    if (request.method === "GET") {
      const page = Math.min(10000, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
      const { data, error } = await ownerDb.from("post_comments").select(`${commentFields},posts(title)` as const)
        .eq("status", publishedComments ? "approved" : "pending")
        .order("created_at", { ascending: !publishedComments }).order("id")
        .range((page - 1) * 30, page * 30 - 1);
      return error ? reply({ error: "Could not read comments" }, 500)
        : withBadges(data || [],"comments","comments",{next:data.length === 30 ? page + 1 : null});
    }
    if (request.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    const action = await readJson(request, 1000);
    if (publishedComments) {
      if (!validId(action?.id) || action?.hide !== true) return reply({ error: "Invalid comment" }, 400);
      const {error}=await command(actor,"comment.hidden",{id:action.id});
      return error ? reply({error:"Could not hide comment"},409) : reply({removed:true});
    }
    if (!validId(action?.id) || typeof action.approve!=="boolean") return reply({error:"Invalid review"},400);
    const {error}=await command(actor,action.approve?"comment.approved":"comment.rejected",{id:action.id});
    return error ? reply({error:"Could not review comment"},409) : reply({reviewed:true});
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
    const payloadBody = await limitedBody(request, maxBytes + 16384);
    if (payloadBody.status === 413) return reply({ error: "Photo too large", code: "photo_size" }, 413);
    if (payloadBody.status !== 200) return reply({ error: "Invalid photo form", code: "photo_type" }, 400);
    let form;
    try { form = await new Response(payloadBody.bytes, {headers: {"Content-Type": request.headers.get("Content-Type")!}}).formData(); }
    catch { return reply({ error: "Invalid photo form", code: "photo_type" }, 400); }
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
    const cloud = mediaCredentials();
    if (!cloud) return reply({ error: "Photo storage unavailable", code: "photo_storage" }, 503);

    const digest=await crypto.subtle.digest("SHA-256",await photo.arrayBuffer());
    const hash=Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,"0")).join("");
    const bytes=new Uint8Array(await photo.arrayBuffer());
    let binary="";
    for(let i=0;i<bytes.length;i+=16384) binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    const payload={id,alt:alt.trim(),hash,photo_bytes:btoa(binary),mime:photo.type};
    const queued=await command(ownerIdentity,"post.photo.requested",payload);
    if(queued.error) return reply({error:"Could not queue photo"},409);
    if(queued.data?.done) return readPost(id);
    let finish;
    try { finish=await deliver({key,op:"post.photo.requested",status:"pending",payload}); }
    catch { return reply({error:"Photo pending reconciliation"},502); }
    return finish.error ? reply({error:"Photo pending reconciliation"},502) : readPost(id);
  }

  if (!request.headers.get("Content-Type")?.startsWith("application/json")) return reply({ error: "Use JSON" }, 415);
  const postBody = await limitedBody(request, 130000 * 4);
  if (postBody.status === 413) return reply({ error: "Request too large" }, 413);
  if (postBody.status !== 200) return reply({ error: "Invalid JSON" }, 400);
  const bytes = new TextDecoder().decode(postBody.bytes);
  if (bytes.length > 130000) return reply({ error: "Request too large" }, 413);
  let body;
  try { body = JSON.parse(bytes); } catch { return reply({ error: "Invalid JSON" }, 400); }
  const { id, action, title, body: text } = body ?? {};
  if (id !== undefined && !validId(id)) {
    return reply({ error: "Invalid post" }, 400);
  }
  if (action === "archive" || action === "restore") {
    if (!id) return reply({ error: "Invalid post" }, 400);
    const {error}=await command(ownerIdentity,action==="archive"?"post.archived":"post.restored",{id});
    return error ? reply({error:"Could not update post"},409) : readPost(id);
  }
  if ((action !== "save" && action !== "publish") ||
      typeof title !== "string" || !title.trim() || title.trim().length > 200 ||
      typeof text !== "string" || !text.trim() || text.trim().length > 20000) {
    return reply({ error: "Invalid title or text" }, 400);
  }
  const {data,error}=await command(ownerIdentity,action==="publish"?"post.published":"post.saved",{id,title:title.trim(),body:text.trim()});
  return error ? reply({error:"Could not save post"},409) : readPost(data);
});
