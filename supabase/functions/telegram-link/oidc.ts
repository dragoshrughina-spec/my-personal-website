import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey, type JWTPayload } from "npm:jose@6.2.19";

export const TELEGRAM_ISSUER = "https://oauth.telegram.org";
const TOKEN_URL = TELEGRAM_ISSUER + "/token";
const TELEGRAM_KEYS = createRemoteJWKSet(new URL(TELEGRAM_ISSUER + "/.well-known/jwks.json"), { timeoutDuration: 5000 });
const FIREBASE_KEYS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"), { timeoutDuration: 5000 });
export type OAuth = { clientId: string; clientSecret: string; redirectUri: string };
export type VerifiedTelegram = { subject: string; telegramId: string | null; username: string | null; phoneMasked: string | null };

export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export const B64URL43 = /^[A-Za-z0-9_-]{43}$/;
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const randomToken = () => encode(crypto.getRandomValues(new Uint8Array(32)));
export async function sha256(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
export const b64Digest = async (value: string) => encode(await sha256(value));
export const stateDigest = async (value: string) => [...await sha256(value)].map(x => x.toString(16).padStart(2, "0")).join("");

export async function limitedText(message: Request | Response, max: number): Promise<string> {
  const length = Number(message.headers.get("Content-Length"));
  if (length > max) {
    void message.body?.cancel().catch(() => {});
    throw Error("BODY_LIMIT");
  }
  if (!message.body) throw Error("BODY_REQUIRED");
  const reader = message.body.getReader();
  let size = 0;
  try {
    const chunks: Uint8Array[] = [];
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value.byteLength > max - size) {
        void reader.cancel().catch(() => {});
        throw Error("BODY_LIMIT");
      }
      // Ignore zero-length chunks to keep list length bounded by byte count.
      if (value.byteLength) { chunks.push(value); size += value.byteLength; }
    }
    const joined = new Uint8Array(size);
    let offset = 0;
    for (const c of chunks) { joined.set(c, offset); offset += c.length; }
    return new TextDecoder("utf-8", {fatal:true}).decode(joined);
  } finally { reader.releaseLock(); }
}

export async function authorizationUrl(config: OAuth, state: string, nonce: string, verifier: string, phone: boolean) {
  const url = new URL(TELEGRAM_ISSUER + "/auth");
  url.search = new URLSearchParams({
    client_id:config.clientId, redirect_uri:config.redirectUri, response_type:"code",
    scope:phone ? "openid profile phone" : "openid profile", state, nonce,
    code_challenge:await b64Digest(verifier), code_challenge_method:"S256",
  }).toString();
  return url.href;
}

// The signing algorithm and network endpoints are fixed, not taken from user input.
// Official Telegram documentation lists RS256 as the default. Other algorithms
// require an explicit future code review rather than accepting arbitrary JWT alg.
export async function verifyTelegramToken(raw: string, clientId: string, nonce: string, keys: JWTVerifyGetKey = TELEGRAM_KEYS): Promise<JWTPayload> {
  const {payload, protectedHeader} = await jwtVerify(raw, keys, {
    issuer:TELEGRAM_ISSUER, audience:clientId, algorithms:["RS256"],
    requiredClaims:["iss","aud","exp","iat","sub","nonce"], maxTokenAge:"10m", clockTolerance:5,
  });
  const audience = payload.aud;
  if (!(audience === clientId || Array.isArray(audience) && audience.length === 1 && audience[0] === clientId) ||
      typeof protectedHeader.kid !== "string" || payload.nonce !== nonce ||
      typeof payload.sub !== "string" || !/^[A-Za-z0-9._~-]{1,255}$/.test(payload.sub)) throw Error("INVALID_IDENTITY");
  return payload;
}

export function telegramIdentity(claims: JWTPayload, phoneConsent: boolean): VerifiedTelegram {
  // Call only after verifyTelegramToken. 'sub' is the canonical globally unique
  // Telegram OIDC subject. Numeric profile 'id' is additionally unique if given.
  const subject = claims.sub;
  if (typeof subject !== "string" || !/^[A-Za-z0-9._~-]{1,255}$/.test(subject)) throw Error("INVALID_IDENTITY");
  let telegramId: string | null = null;
  if (claims.id !== undefined && claims.id !== null) {
    if (typeof claims.id === "number" && Number.isSafeInteger(claims.id) && claims.id > 0) telegramId=String(claims.id);
    else if (typeof claims.id === "string" && /^[1-9][0-9]{0,19}$/.test(claims.id)) telegramId=claims.id;
    else throw Error("INVALID_IDENTITY");
  }
  const username = typeof claims.preferred_username === "string" && /^[A-Za-z0-9_]{1,32}$/.test(claims.preferred_username)
    ? claims.preferred_username : null;
  // Do not persist a full number, unverified number, or a hash of either.
  const phone = phoneConsent && claims.phone_number_verified === true &&
    typeof claims.phone_number === "string" && /^\+?[1-9][0-9]{6,14}$/.test(claims.phone_number)
    ? "••••"+claims.phone_number.slice(-4) : null;
  return {subject,telegramId,username,phoneMasked:phone};
}

export async function exchangeVerified(config: OAuth, code: string, verifier: string, nonce: string): Promise<JWTPayload> {
  // No request/response bodies, Authorization, OAuth codes, or token values
  // are ever logged. The bearer access token is deliberately ignored.
  const response = await fetch(TOKEN_URL, {
    method:"POST", redirect:"error", signal:AbortSignal.timeout(10000),
    headers:{"Content-Type":"application/x-www-form-urlencoded",
      Authorization:"Basic "+btoa(config.clientId+":"+config.clientSecret),"Accept":"application/json"},
    body:new URLSearchParams({grant_type:"authorization_code",code,redirect_uri:config.redirectUri,
      client_id:config.clientId,code_verifier:verifier}),
  });
  if (!response.ok) { void response.body?.cancel().catch(()=>{}); throw Error("TOKEN_EXCHANGE"); }
  const data: unknown = JSON.parse(await limitedText(response, 65536));
  if (!object(data) || typeof data.id_token !== "string" || data.id_token.length > 32768) throw Error("TOKEN_RESPONSE");
  return await verifyTelegramToken(data.id_token, config.clientId, nonce);
}

export type OwnerConfig = {project: string; uid: string};
export async function verifiedFirebaseOwner(token:string, config:OwnerConfig|null):Promise<string|null> {
  if (!config) return null;
  const issuer="https://securetoken.google.com/"+config.project;
  try {
    // Routing only: no decoded untrusted claims confer authority.
    if(decodeJwt(token).iss!==issuer) return null;
    const {payload,protectedHeader}=await jwtVerify(token,FIREBASE_KEYS,{
      algorithms:["RS256"],issuer,audience:config.project,requiredClaims:["exp","iat","sub","auth_time"],
    });
    const now=Date.now()/1000;
    return typeof protectedHeader.kid==="string" && payload.aud===config.project &&
      payload.sub===config.uid && typeof payload.iat==="number" && payload.iat<=now &&
      typeof payload.auth_time==="number" && payload.auth_time<=now ? config.uid:null;
  } catch { return null; }
}

export function configFrom(read:(name:string)=>string|undefined) {
  let origin:string|null=null,oauth:OAuth|null=null,owner:OwnerConfig|null=null;
  // One environment, one exact HTTPS origin. No production aliases,
  // wildcard, callback params supplied by the browser, or loopback opt-in.
  const raw=read("TELEGRAM_WEB_ORIGIN")?.trim()??"";
  try {
    const u=new URL(raw);
    if(u.protocol==="https:" && u.origin===raw && !u.username && !u.password)origin=u.origin;
  } catch { /* fail closed */ }
  try {
    const clientId=read("TELEGRAM_CLIENT_ID")??"",clientSecret=read("TELEGRAM_CLIENT_SECRET")??"";
    const redirectUri=read("TELEGRAM_REDIRECT_URI")??"",u=new URL(redirectUri);
    if(read("TELEGRAM_LINK_ENABLED")==="1" && origin && /^[1-9][0-9]{0,31}$/.test(clientId) &&
      /^[\x21-\x7e]{16,512}$/.test(clientSecret) && u.origin===origin && !u.username && !u.password &&
      u.pathname==="/account.html" && u.search==="?telegram=callback" && !u.hash && u.href===redirectUri) {
      oauth={clientId,clientSecret,redirectUri};
    }
  } catch { /* disabled */ }
  const project=read("TELEGRAM_ADMIN_FIREBASE_PROJECT")??"",uid=read("TELEGRAM_ADMIN_FIREBASE_UID")??"";
  if(/^[a-z][a-z0-9-]{4,62}$/.test(project) && /^[A-Za-z0-9_-]{1,128}$/.test(uid)) owner={project,uid};
  return {origin,oauth,owner};
}
