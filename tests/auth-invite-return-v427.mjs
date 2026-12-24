// Isolated Chromium browser test for DRAGOSVSEGDA 4.2.7 hosted auth + safe room invite return.
// Tests BOTH real repository account.html AND built preview/auth/account.html on loopback servers
// using a local Supabase-compatible Auth mock (no cloud DB, no real accounts, zero external traffic).
// Usage: PLAYWRIGHT_PATH=... node tests/auth-invite-return-v427.mjs [/path/to/chromium]
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const pw = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const browserKind=process.argv[3] || 'chromium';
assert.ok(['webkit','chromium'].includes(browserKind));
const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const ROOM_ID = 'abcde123-0000-4000-8000-000000000abc';
const CODE = '000034';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function startStaticServer(rootDir) {
  return new Promise(resolveServer => {
    const baseDir = resolve(rootDir);
    const server = http.createServer((req, res) => {
      const cleanPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const target = resolve(baseDir, '.' + (cleanPath === '/' ? '/account.html' : cleanPath));
      if (!target.startsWith(baseDir + sep) && target !== baseDir) {
        res.writeHead(403); res.end(); return;
      }
      try {
        const body = readFileSync(target);
        res.writeHead(200, { 'Content-Type': MIME[extname(target)] || 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404); res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveServer({ server, origin: `http://127.0.0.1:${port}` });
    });
  });
}

// Local Supabase-compatible Auth mock (strictly in-memory + sessionStorage per browser tab).
// Limitations: does NOT verify real Supabase JWTs, GoTrue email delivery, or Google OAuth consent.
const MOCK_AUTH_MODULE = `
const SESSION_KEY = 'mock.supabase.auth.session.v1';
const USERS = {
  'alice@example.test': { id: '11111111-1111-4111-8111-111111111111', email: 'alice@example.test', email_confirmed_at: '2026-04-01T00:00:00Z', password: 'password123', username: 'alice_v427', display_name: 'Alice', avatar: '🦊' },
  'bob@example.test': { id: '22222222-2222-4222-8222-222222222222', email: 'bob@example.test', email_confirmed_at: '2026-04-01T00:00:00Z', password: 'password456', username: 'bob_v427', display_name: 'Bob', avatar: '🐻' },
};
function loadSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
}
function saveSession(session) {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {}
}
let currentSession = loadSession();
const listeners = new Set();
window.__MOCK_AUTH_CALLS__ = [];

function notify(event, session) {
  currentSession = session;
  saveSession(session);
  for (const fn of listeners) fn(event, session);
}

window.__MOCK_SWITCH_USER__ = (email) => {
  const u = USERS[email];
  notify('SIGNED_IN', u ? { access_token: 'mock-tok-' + u.id, user: { id: u.id, email: u.email, email_confirmed_at: u.email_confirmed_at } } : null);
};

function makeClient() {
  return {
    auth: {
      async getSession() { return { data: { session: currentSession }, error: null }; },
      onAuthStateChange(fn) {
        listeners.add(fn);
        setTimeout(() => fn(currentSession ? 'INITIAL_SESSION' : 'SIGNED_OUT', currentSession), 0);
        return { data: { subscription: { unsubscribe() { listeners.delete(fn); } } } };
      },
      async signInWithPassword({ email, password }) {
        window.__MOCK_AUTH_CALLS__.push(['password', email]);
        const u = USERS[email];
        if (!u || u.password !== password) return { data: { session: null }, error: { code: 'invalid_credentials', message: 'Invalid login' } };
        const s = { access_token: 'mock-tok-' + u.id, user: { id: u.id, email: u.email, email_confirmed_at: u.email_confirmed_at } };
        notify('SIGNED_IN', s);
        return { data: { session: s }, error: null };
      },
      async signUp({ email, options }) {
        window.__MOCK_AUTH_CALLS__.push(['signup', email, options?.emailRedirectTo || null]);
        return { data: { session: null }, error: null };
      },
      async resetPasswordForEmail(email, options) {
        window.__MOCK_AUTH_CALLS__.push(['reset', email, options?.redirectTo || null]);
        return { data: {}, error: null };
      },
      async signInWithOAuth({ provider, options }) {
        const redirectTo = options?.redirectTo || '';
        window.__MOCK_AUTH_CALLS__.push(['oauth', provider, redirectTo]);
        if (window.__MOCK_OAUTH_AUTOCOMPLETE__) {
          const target = new URL(redirectTo, location.href);
          target.searchParams.set('code', 'oauth-pkce-1');
          location.assign(target.href);
        }
        return { data: { url: redirectTo }, error: null };
      },
      async exchangeCodeForSession(code) {
        window.__MOCK_AUTH_CALLS__.push(['exchange', code]);
        const u = USERS['alice@example.test'];
        const s = { access_token: 'mock-tok-' + u.id, user: { id: u.id, email: u.email, email_confirmed_at: u.email_confirmed_at } };
        currentSession = s;
        saveSession(s);
        const isRec = location.search.includes('flow=recovery') || code === 'rec-1';
        return { data: { session: s, redirectType: isRec ? 'recovery' : 'signin' }, error: null };
      },
      async updateUser({ password }) {
        window.__MOCK_AUTH_CALLS__.push(['updateUser', Boolean(password)]);
        return { data: { user: currentSession?.user || null }, error: null };
      },
      async signOut() {
        window.__MOCK_AUTH_CALLS__.push(['signOut']);
        notify('SIGNED_OUT', null);
        return { error: null };
      },
    },
    from() {
      const active = Object.values(USERS).find(u => u.id === currentSession?.user?.id);
      return {
        select() { return { eq() { return { async maybeSingle() { return { data: active ? { display_name: active.display_name, username: active.username, avatar: active.avatar } : null, error: null }; } }; } }; },
      };
    },
    rpc(name,args) {
      if(['game_room','chess_room'].includes(name) && args?.p_action==='join'){
        sessionStorage.setItem('fixture.join.count',String(1+Number(sessionStorage.getItem('fixture.join.count')||0)));
      }
      let policyHeader=null;
      const builder = {
        setHeader(key,value) { if(key==='Authorization')policyHeader=value; return builder; },
        abortSignal() { return builder; },
        then(resolve, reject) {
          const actor=currentSession?.user?.id??null;
          const policyExpected=actor?'Bearer '+currentSession.access_token:null;
          const out = name==='community_policy_status' ? (policyHeader===policyExpected?{
              data:{userId:actor,enabled:false,version:'dsv-policy-2026-12-24.1',acceptanceAvailable:false,
                accepted:false,acceptedAt:null,telegramLinked:false,fullAccess:true},error:null
            }:{data:null,error:{code:'INVALID_FIXTURE_SESSION'}})
            : name === 'community_account_can_participate' ? { data: true, error: null }
            : name === 'profile_is_site_owner' ? { data: false, error: null }
            : name === 'community_my_support_requests' ? { data: [], error: null }
            : name==='battleship' && args?.p_action==='list' ? {data:[],error:null}
            : name==='battleship' && args?.p_action==='stats' ? {data:{wins:0,losses:0,abandoned:0},error:null}
            : ['friends_mvp','room_invites','chess_invitations'].includes(name) ? {data:[],error:null}
            : name === 'button_stats' ? { data: { mine: 10, place: 5 }, error: null }
            : name === 'friend_match_record' ? { data: { wins: 1, draws: 0, losses: 0 }, error: null }
            : { data: null, error: { code: 'UNAVAILABLE' } };
          return Promise.resolve(out).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}
export function createClient() { return makeClient(); }
export const client = makeClient();
`;

async function assertNoOverflow(page, label) {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(sw <= iw + 1, `Horizontal overflow on ${label}: ${sw} > ${iw}`);
}

const previewDir = mkdtempSync(join(tmpdir(), 'v427-preview-'));
execFileSync(process.execPath, ['preview/build.mjs', previewDir,'--rooms-check','--chess-check'], {
  cwd: repoRoot,
  env: { ...process.env, PREVIEW_FIREBASE_WEB_KEY: '', PREVIEW_FIREBASE_PROJECT: '', PREVIEW_FIREBASE_OWNER_UID: '' },
});

const realSrv = await startStaticServer(repoRoot);
const prevSrv = await startStaticServer(previewDir);
const browser = await pw[browserKind].launch({ headless: true, executablePath: process.argv[2] });

try {
  // 1) Real account.html: email/password error -> login -> F5 -> explicit confirm (xo/battleship/chess) + OAuth + recovery + switch + expiry + open redirect + EN/RU + 320/390px
  const ctx = await browser.newContext({ locale: 'ru-RU', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('https://fonts.googleapis.com/')) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (!url.startsWith(realSrv.origin)) return route.abort();
    if (/\/js\/community-session\.js(?:\?|$)/.test(url)) return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: MOCK_AUTH_MODULE });
    if (/\/js\/site-settings\.js(?:\?|$)/.test(url)) return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: 'export {};' });
    return route.continue();
  });
  const page = await ctx.newPage();
  const errors = [];
  const navUrls = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navUrls.push(frame.url()); });

  await page.goto(`${realSrv.origin}/account.html?from=games#join=xo.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteConfirm:not([hidden])');
  assert.equal(new URL(page.url()).search, '');
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await page.locator('#authInviteContinue').isVisible(), false);
  assert.equal(await page.locator('#guestAccountCard a[href="games.html"]').isVisible(), true);
  await assertNoOverflow(page, 'real-guest-390');

  // F5 while signed out keeps invite banner
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteConfirm:not([hidden])');

  // Login error keeps invite intact
  await page.fill('#emailAuth input[name="email"]', 'alice@example.test');
  await page.fill('#emailAuth input[name="password"]', 'wrong-pass');
  await page.click('#emailAuth button[type="submit"]');
  await page.locator('#emailAuthStatus').filter({ hasText: 'Неверная почта или пароль' }).waitFor();
  assert.equal(await page.locator('#authInviteConfirm').isVisible(), true);

  // Valid login -> explicit confirm card (NO auto-redirect)
  await page.fill('#emailAuth input[name="password"]', 'password123');
  await page.click('#emailAuth button[type="submit"]');
  await page.waitForSelector('#authInviteContinue:visible');
  assert.equal(new URL(page.url()).pathname, '/account.html');
  assert.ok((await page.textContent('#authInviteMeta')).includes(CODE));

  // F5 while signed in preserves bound invite for alice
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteContinue:visible');

  // Explicit click navigates to exact xo room and consumes storage
  navUrls.length = 0;
  await Promise.all([
    page.waitForURL(u => u.pathname === '/tic-tac-toe.html'),
    page.click('#authInviteContinue'),
  ]);
  assert.ok(navUrls.some(u => new URL(u).pathname === '/tic-tac-toe.html' && new URL(u).hash === `#join=xo.${ROOM_ID}.${CODE}`));
  assert.equal(await page.evaluate(() => sessionStorage.getItem('dragos.authInviteReturn.v1')), null);

  // Account switch clears previous user's bound invite
  await page.goto(`${realSrv.origin}/account.html?from=battleship#join=battleship.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteContinue:visible');
  await page.evaluate(() => window.__MOCK_SWITCH_USER__('bob@example.test'));
  await page.waitForSelector('#authInviteNotice:not([hidden])');
  assert.equal(await page.locator('#authInviteConfirm').isVisible(), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('dragos.authInviteReturn.v1')), null);

  // Expiry rejected cleanly without navigation
  await page.goto(`${realSrv.origin}/account.html?from=chess#join=chess.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteContinue:visible');
  await page.evaluate(() => {
    const rec = JSON.parse(sessionStorage.getItem('dragos.authInviteReturn.v1'));
    rec.createdAt = Date.now() - 11 * 60 * 1000;
    rec.expiresAt = Date.now() - 1000;
    sessionStorage.setItem('dragos.authInviteReturn.v1', JSON.stringify(rec));
  });
  await page.click('#authInviteContinue');
  await page.waitForSelector('#authInviteNotice:not([hidden])');
  assert.equal(new URL(page.url()).pathname, '/account.html');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('dragos.authInviteReturn.v1')), null);

  // Open redirect rejected
  await page.goto(`${realSrv.origin}/account.html?next=https://evil.example#join=xo.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteNotice:not([hidden])');
  assert.equal(new URL(page.url()).search, '');
  assert.equal(await page.locator('#authInviteConfirm').isVisible(), false);

  // Sign out -> OAuth same-tab round-trip for chess -> explicit confirm
  await page.click('#accountSignOut');
  await page.waitForSelector('#guestAccountCard:not([hidden])');
  await page.goto(`${realSrv.origin}/account.html?from=chess#join=chess.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteConfirm:not([hidden])');
  await page.evaluate(() => { window.__MOCK_OAUTH_AUTOCOMPLETE__ = true; });
  await page.click('#googleSignIn');
  await page.waitForSelector('#oauthLegal:not([hidden])');
  // The 4.2.17 agreement is acknowledged by the verified account, not as
  // a repeated pre-auth OAuth checkbox. Keep the explicit continue/cancel step.
  assert.equal(await page.locator('#oauthLegal [name="terms"]').count(),0);
  assert.equal(await page.locator('#oauthLegal a[href*="#terms"]').isVisible(),true);
  assert.equal(await page.evaluate(()=>window.__MOCK_AUTH_CALLS__.filter(x=>x[0]==='oauth').length),0);
  assert.equal(await page.locator('#authInviteConfirm').isVisible(),true);
  await page.click('#oauthLegal [data-oauth-cancel]');
  assert.equal(await page.locator('#oauthLegal').isHidden(),true);
  assert.equal(await page.evaluate(()=>window.__MOCK_AUTH_CALLS__.filter(x=>x[0]==='oauth').length),0);
  await page.click('#googleSignIn');
  await Promise.all([
    page.waitForSelector('#authInviteContinue:visible'),
    page.click('#oauthLegal button[type="submit"]'),
  ]);
  assert.equal(new URL(page.url()).search, '');
  navUrls.length = 0;
  await Promise.all([
    page.waitForURL(u => u.pathname === '/chess.html'),
    page.click('#authInviteContinue'),
  ]);
  assert.ok(navUrls.some(u => new URL(u).pathname === '/chess.html' && new URL(u).hash === `#join=chess.${ROOM_ID}.${CODE}`));

  // Recovery isolation: flow=recovery clears invite and never mixes
  await page.goto(`${realSrv.origin}/account.html?from=battleship#join=battleship.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#authInviteContinue:visible');
  await page.click('#accountSignOut');
  await page.waitForSelector('#guestAccountCard:not([hidden])');
  await page.goto(`${realSrv.origin}/account.html?flow=recovery&code=rec-1#join=xo.${ROOM_ID}.${CODE}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#newPassword:not([hidden])');
  assert.equal(await page.locator('#authInviteConfirm').isVisible(), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('dragos.authInviteReturn.v1')), null);
  await page.fill('#newPassword input[name="password"]', 'newpass123');
  await page.fill('#newPassword input[name="confirmation"]', 'newpass123');
  await page.click('#newPassword button[type="submit"]');
  await page.waitForSelector('#playerProfileHero:not([hidden])');
  assert.equal(await page.locator('#authInviteConfirm').isVisible(), false);
  assert.deepEqual(errors, []);
  await ctx.close();

  // 2) Preview Auth adapter (preview/auth/account.html) in EN + 320px
  const pCtx = await browser.newContext({ locale: 'en-US', viewport: { width: 320, height: 740 }, serviceWorkers: 'block' });
  await pCtx.addInitScript(() => localStorage.setItem('dragosvsegda-preview-config', JSON.stringify({ ref: 'udsvbdusippbtoppkteq', key: 'sb_publishable_fixture' })));
  await pCtx.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('https://esm.sh/@supabase/supabase-js@')) return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: MOCK_AUTH_MODULE });
    if (url.startsWith('https://fonts.googleapis.com/')) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    if (!url.startsWith(prevSrv.origin)) return route.abort();
    return route.continue();
  });
  const pPage = await pCtx.newPage();
  const pErrors = [];
  const pNavUrls = [];
  pPage.on('pageerror', e => pErrors.push(String(e)));
  pPage.on('framenavigated', frame => { if (frame === pPage.mainFrame()) pNavUrls.push(frame.url()); });

  pPage.setDefaultTimeout(10000);
  await pPage.goto(prevSrv.origin+'/games.html');
  await pPage.locator('a.account-entry[href="account.html"]').waitFor({state:'visible'});
  assert.equal(new URL(pPage.url()).pathname,'/games.html');
  assert.equal(await pPage.locator('a[href^="account.html?from="]').count(),0);
  assert.equal(await pPage.locator('#game,#board,#netBoard').count(),0);
  assert.deepEqual(await pPage.locator('.game-card a').evaluateAll(els=>els.map(el=>el.getAttribute('href'))),
    ['tic-tac-toe.html','chess.html','battleship.html']);
  console.log('PASS scoped room catalog has only bundled games; normal account link remains plain.');
  for(const [tag,game,confirm] of [['battleship','battleship','#seaJoinConfirm'],['games','xo','#netJoinConfirm'],
    ['friends','xo','#xoJoinConfirm'],['chess','chess','#chessConfirm']]){
    await pPage.goto(prevSrv.origin+'/index.html');
    await pPage.evaluate(()=>sessionStorage.clear());
    await pPage.goto(prevSrv.origin+'/'+tag+'.html#join='+game+'.'+ROOM_ID+'.'+CODE);
    const expected='account.html?from='+tag+'#join='+game+'.'+ROOM_ID+'.'+CODE;
    const signIn=pPage.locator('a[href="'+expected+'"]:visible').first();
    await signIn.waitFor();
    await signIn.click();
    await pPage.waitForSelector('#authInviteConfirm:not([hidden])');
    await assertNoOverflow(pPage,'preview guest '+tag);
    await pPage.fill('#emailAuth input[name="email"]','alice@example.test');
    await pPage.fill('#emailAuth input[name="password"]','password123');
    await pPage.click('#emailAuth button[type="submit"]');
    await pPage.waitForSelector('#authInviteContinue:visible');
    assert.equal(new URL(pPage.url()).pathname,'/account.html');
    pNavUrls.length=0;
    await Promise.all([pPage.waitForURL(u=>u.pathname==='/'+(tag==='games'?'tic-tac-toe':tag)+'.html'),pPage.click('#authInviteContinue')]);
    assert.ok(pNavUrls.some(u=>new URL(u).hash==='#join='+game+'.'+ROOM_ID+'.'+CODE));
    await pPage.locator(confirm).waitFor({state:'visible',timeout:8000});
    const state=await pPage.evaluate(()=>[sessionStorage.getItem('dragos.authInviteReturn.v1'),sessionStorage.getItem('fixture.join.count')]);
    assert.deepEqual(state,[null,null]); // consumed once; actual game still requires an explicit click
    console.log('PASS real guest '+tag+' link → sign in → explicit Continue → game confirmation; no join writes.');
  }
  for(const tag of ['games','battleship','chess']){
    const other='abcde123-0000-4000-8000-000000000def';
    const query='?room='+ROOM_ID+(tag==='battleship'?'':'&invite='+other);
    await pPage.goto(prevSrv.origin+'/index.html');await pPage.evaluate(()=>sessionStorage.clear());
    await pPage.goto(prevSrv.origin+'/'+tag+'.html'+query);
    const sign=pPage.locator('a[href^="account.html?from='+tag+'#direct="]:visible').first();
    await sign.click();
    await pPage.waitForSelector('#authInviteConfirm:not([hidden])');
    assert.equal(new URL(pPage.url()).hash,'');
    await pPage.reload();
    await pPage.fill('#emailAuth input[name="email"]','alice@example.test');
    await pPage.fill('#emailAuth input[name="password"]','password123');
    await pPage.click('#emailAuth button[type="submit"]');await pPage.waitForSelector('#authInviteContinue:visible');
    assert.ok(!(await pPage.locator('#authInviteConfirm').innerText()).includes('undefined'));
    await Promise.all([pPage.waitForURL(u=>u.pathname==='/'+(tag==='games'?'tic-tac-toe':tag)+'.html'&&u.search===query),pPage.click('#authInviteContinue')]);
    assert.equal(await pPage.evaluate(()=>sessionStorage.getItem('fixture.join.count')),null);
    console.log('PASS hosted guest+email+reload+explicit Continue: exact direct '+tag+' URI, no automatic join');
  }
  assert.deepEqual(pErrors, []);
  await pCtx.close();

  console.log('PASS v4.2.7 real account.html and preview/auth/account.html (email/password, OAuth, recovery isolation, switch, expiry, open redirect, RU/EN, 320/390px)');
} finally {
  await browser.close();
  realSrv.server.close();
  prevSrv.server.close();
  rmSync(previewDir, { recursive: true, force: true });
}
