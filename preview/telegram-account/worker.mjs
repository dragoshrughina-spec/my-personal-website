// This Worker serves static files only. Never forward callback parameters,
// cookies, Origin, Referer or inbound authorization headers to ASSETS.
import { ASSET_PATHS, PREVIEW_ORIGIN, PREVIEW_SUPABASE } from './asset-list.mjs';
const CSP = [
  "default-src 'none'", "script-src 'self'", "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
  "connect-src " + PREVIEW_SUPABASE, "base-uri 'none'", "object-src 'none'",
  "frame-ancestors 'none'", "frame-src 'none'", "form-action 'self'", "worker-src 'none'",
].join('; ');
const protection = {
  'Content-Security-Policy': CSP,
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};
function secure(body, status, type) {
  return new Response(body, {status,headers:{...protection,'Content-Type':type}});
}
const unavailable = status => secure('Account-only Preview. This resource is not available.',status,'text/plain; charset=utf-8');
export default {
  async fetch(request, env) {
    let u;
    try { u = new URL(request.url); } catch { return unavailable(400); }
    if (u.origin !== PREVIEW_ORIGIN) return unavailable(421);
    if (!['GET','HEAD'].includes(request.method)) return unavailable(405);
    // No canonical redirect, even for the callback. Only exact /account.html
    // is valid for Telegram. A historical clean /account entry is an alias.
    if (u.pathname === '/account' && u.search) return unavailable(404);
    const path = u.pathname === '/' ? '/index.html'
      : u.pathname === '/account' ? '/account.html' : u.pathname;
    const scopedOut = !ASSET_PATHS.has(path);
    // Unknown assets must not fall back to anything publicly hosted. Show an
    // explicit scoped-out page only for HTML navigations to site pages.
    if (scopedOut && !/^\/[a-z-]+\.html$/.test(path)) return unavailable(404);
    const asset = scopedOut ? '/index.html' : path;
    let response;
    try {
      response = await env.ASSETS.fetch(new Request('https://assets.local' + asset, {method:request.method,redirect:'error'}));
    } catch { return unavailable(502); }
    // A misconfigured canonical HTML handler must fail closed, not redirect.
    if (response.status !== 200 || response.headers.has('location') || response.redirected) return unavailable(502);
    let type = response.headers.get('Content-Type') || '';
    const expected = /\.html$/.test(asset) ? /^text\/html\b/i
      : /\.css$/.test(asset) ? /^text\/css\b/i
      : /\.m?js$/.test(asset) ? /^(?:text|application)\/(?:javascript|ecmascript)\b/i
      : /\.txt$/.test(asset) ? /^text\/plain\b/i
      : /\.png$/.test(asset) ? /^image\/png\b/i : /^image\/(?:x-icon|vnd\.microsoft\.icon)\b/i;
    if (!expected.test(type)) return unavailable(502);
    // Do not copy an unexpected Set-Cookie, Location, or other asset headers.
    return secure(request.method === 'HEAD' ? null : response.body,scopedOut?404:200,type);
  }
};
