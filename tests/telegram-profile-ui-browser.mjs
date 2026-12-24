// Isolated Chromium browser regression suite for 4.2.17 Telegram profile & admin frontend.
// Serves real account.html and admin.html on loopback 127.0.0.1 with synthetic local fixtures only.
// Zero real Telegram/Supabase/Firebase calls, zero live data, zero credentials.
// Usage: PLAYWRIGHT_PATH=/path/to/playwright/index.js node tests/telegram-profile-ui-browser.mjs [/path/to/chrome]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const repoRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const OWNER_UID = 'j8tdNlMHZjPpkNWJLch9F2l5TCw1';
const SYNTH_STATE = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';
const SYNTH_CODE = 'tg_synth_auth_code_998877';
const SYNTH_TG_ID = '9876543210123';
const SYNTH_RAW_PHONE = '+37369123456';
const SYNTH_MASKED_PHONE = '••••3456';
// Match the exact Edge-generated authorization contract. This mock uses the
// isolated loopback origin; no actual provider navigation occurs.
function buildAuthUrl(origin, phoneConsent = false) {
  const url = new URL('https://oauth.telegram.org/auth');
  url.search = new URLSearchParams({
    client_id:'123456',redirect_uri:origin+'/account.html?telegram=callback',
    response_type:'code',scope:phoneConsent?'openid profile phone':'openid profile',
    state:SYNTH_STATE,nonce:'N'.repeat(43),code_challenge:'C'.repeat(43),code_challenge_method:'S256',
  }).toString();
  return url.href;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

function makeAccountSessionMock({ origin, configured = true }) {
  return `
const listeners = new Set();
let currentSession = null;
const PROFILES = {
  '${USER_A}': { display_name: 'Алиса', username: 'alice_tg_test', avatar: '🦊' },
  '${USER_B}': { display_name: 'Боб', username: 'bob_tg_test', avatar: '🐻' },
};
function emit(event, session) {
  currentSession = session;
  for (const fn of listeners) fn(event, session);
}
window.__SET_SESSION__ = (userId) => {
  if (!userId) {
    emit('SIGNED_OUT', null);
    return;
  }
  emit('SIGNED_IN', {
    access_token: 'synth.jwt.' + userId,
    user: { id: userId, email: userId === '${USER_A}' ? 'alice@example.invalid' : 'bob@example.invalid', email_confirmed_at: '2026-12-20T00:00:00Z' },
  });
};
window.__MOCK_AUTH_CALLS__ = [];
export const client = {
  ${configured ? `supabaseUrl: ${JSON.stringify(origin)}, supabaseKey: 'pk_synthetic_local_test',` : ''}
  auth: {
    async getSession() { return { data: { session: currentSession }, error: null }; },
    onAuthStateChange(fn) {
      listeners.add(fn);
      Promise.resolve(window.__INITIAL_USER_ID__ ? window.__INITIAL_USER_ID__() : null).then(uid => {
        if (!listeners.has(fn)) return;
        currentSession = uid ? {
          access_token: 'synth.jwt.' + uid,
          user: { id: uid, email: uid === '${USER_A}' ? 'alice@example.invalid' : 'bob@example.invalid', email_confirmed_at: '2026-12-20T00:00:00Z' },
        } : null;
        fn(currentSession ? 'INITIAL_SESSION' : 'SIGNED_OUT', currentSession);
      });
      return { data: { subscription: { unsubscribe() { listeners.delete(fn); } } } };
    },
    async exchangeCodeForSession(code) {
      window.__MOCK_AUTH_CALLS__.push(['exchange', code]);
      return { data: { session: currentSession }, error: null };
    },
    async signInWithPassword({ email }) {
      window.__MOCK_AUTH_CALLS__.push(['login', email]);
      return { data: { session: null }, error: null };
    },
    async signUp({ email }) {
      window.__MOCK_AUTH_CALLS__.push(['register', email]);
      return { data: { session: null }, error: null };
    },
    async resetPasswordForEmail(email) {
      window.__MOCK_AUTH_CALLS__.push(['reset', email]);
      return { data: {}, error: null };
    },
    async signInWithOAuth({ provider }) {
      window.__MOCK_AUTH_CALLS__.push(['oauth', provider]);
      return { data: {}, error: null };
    },
    async signOut() {
      window.__MOCK_AUTH_CALLS__.push(['signOut']);
      emit('SIGNED_OUT', null);
      return { error: null };
    },
  },
  from() {
    const q = {
      select() { return q; },
      eq(_col, id) { q._id = id; return q; },
      async maybeSingle() { return { data: PROFILES[q._id] || null, error: null }; },
    };
    return q;
  },
  rpc(name,args={}) {
    let policyHeader=null;
    const q = {
      setHeader(key,value) { if(key==='Authorization')policyHeader=value;return q; },
      abortSignal() { return q; },
      then(ok, fail) {
        const actor = currentSession?.user?.id ?? null;
        if((name==='community_policy_status'||name==='community_policy_accept')&&typeof window.__TG_POLICY_RPC__==='function'){
          return window.__TG_POLICY_RPC__(name,args,policyHeader,actor).then(ok,fail);
        }
        const out = name === 'community_policy_status'
          ? { data: { userId: actor, enabled: false, version: 'dsv-policy-2026-12-24.1', acceptanceAvailable: false, accepted: false, acceptedAt: null, telegramLinked: false, fullAccess: true }, error: null }
          : name === 'community_account_can_participate' ? { data: false, error: null }
          : name === 'profile_is_site_owner' ? { data: false, error: null }
          : name === 'community_my_support_requests' ? { data: [], error: null }
          : { data: null, error: null };
        return Promise.resolve(out).then(ok, fail);
      },
    };
    return q;
  },
};
`;
}

const ADMIN_FIREBASE_APP_MOCK = `export function initializeApp(cfg, name) { return { cfg, name }; }`;
const ADMIN_FIREBASE_AUTH_MOCK = `
const listeners = new Set();
let currentUser = {
  uid: '${OWNER_UID}',
  email: 'owner@example.invalid',
  async getIdToken() { return 'firebase.owner.token'; },
};
window.__ADMIN_SET_OWNER__ = (signedIn) => {
  currentUser = signedIn ? {
    uid: '${OWNER_UID}',
    email: 'owner@example.invalid',
    async getIdToken() { return 'firebase.owner.token'; },
  } : null;
  for (const fn of listeners) fn(currentUser);
};
export function getAuth() {
  return { get currentUser() { return currentUser; } };
}
export function onAuthStateChanged(_auth, fn) {
  listeners.add(fn);
  queueMicrotask(() => { if (listeners.has(fn)) fn(currentUser); });
  return () => listeners.delete(fn);
}
export async function signInWithEmailAndPassword() { return { user: currentUser }; }
export async function setPersistence() {}
export const browserSessionPersistence = 'session';
`;

const ADMIN_COMMUNITY_API_MOCK = `
const ACCOUNTS = {
  '${USER_A}': {
    id: '${USER_A}',
    display_name: 'Алиса',
    username: 'alice_tg_test',
    avatar: '🦊',
    email: 'alice@example.invalid',
    created_at: '2026-12-01T10:00:00Z',
    email_confirmed: true,
    phone_verified: false,
    masked_phone: null,
    manual_approved: false,
    suspended: false,
    blocked: false,
    roles: [],
    permissions: [],
    message_count: 2,
    game_stats: { clicks: 5, wins: 1, draws: 0, losses: 0 },
  },
  '${USER_B}': {
    id: '${USER_B}',
    display_name: 'Боб',
    username: 'bob_tg_test',
    avatar: '🐻',
    email: 'bob@example.invalid',
    created_at: '2026-12-02T10:00:00Z',
    email_confirmed: true,
    phone_verified: false,
    masked_phone: null,
    manual_approved: false,
    suspended: false,
    blocked: false,
    roles: [],
    permissions: [],
    message_count: 0,
    game_stats: { clicks: 0, wins: 0, draws: 0, losses: 0 },
  },
};
export async function communityRequest(mode, { id } = {}) {
  if (mode === 'roles') return { roles: [], permissions: [] };
  if (mode === 'game-stats') return { players: 2, clicks: 5, matches: 1, rows: [], hasMore: false };
  if (mode === 'accounts' && !id) return { accounts: Object.values(ACCOUNTS), next: null };
  if (mode === 'accounts' && id) return { account: ACCOUNTS[id] || null, history: [] };
  return {};
}
`;

// Mutable synthetic Telegram Edge backend handler for the loopback server.
let telegramApiHandler = null;
const telegramRequests = [];

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/functions/v1/telegram-link' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try { body = JSON.parse(rawBody); } catch { body = null; }
    const entry = {
      method: req.method,
      search: url.search,
      headers: {
        authorization: req.headers['authorization'] || '',
        apikey: req.headers['apikey'] || '',
        contentType: req.headers['content-type'] || '',
        referer: req.headers['referer'] || '',
      },
      body,
    };
    telegramRequests.push(entry);
    const out = telegramApiHandler ? await telegramApiHandler(entry) : { status: 503, body: { ok: false, error: 'DISABLED' } };
    res.writeHead(out.status || 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out.body));
    return;
  }

  const cleanPath = decodeURIComponent(url.pathname);
  const target = resolve(repoRoot, '.' + (cleanPath === '/' ? '/account.html' : cleanPath));
  if (!target.startsWith(repoRoot + sep) && target !== repoRoot) {
    res.writeHead(403).end();
    return;
  }
  try {
    const data = await readFile(target);
    res.writeHead(200, { 'Content-Type': MIME[extname(target)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404).end('Not found');
  }
});

await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
const origin = 'http://127.0.0.1:' + server.address().port;
const VALID_AUTH_URL = buildAuthUrl(origin);
const VALID_PHONE_AUTH_URL = buildAuthUrl(origin,true);

async function assertNoOverflow(page, label) {
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  assert.ok(sw <= iw + 1, `Horizontal overflow on ${label}: ${sw} > ${iw}`);
}

async function assertNoLeakedSecrets(page, label, extraForbidden = []) {
  const snapshot = await page.evaluate(() => {
    const ls = {};
    const ss = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      ls[k] = localStorage.getItem(k);
    }
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      ss[k] = sessionStorage.getItem(k);
    }
    return {
      html: document.documentElement.outerHTML,
      href: location.href,
      ls: JSON.stringify(ls),
      ss: JSON.stringify(ss),
    };
  });
  const forbidden = [SYNTH_TG_ID, SYNTH_RAW_PHONE, SYNTH_CODE, SYNTH_STATE, 'oauth.telegram.org', ...extraForbidden];
  for (const needle of forbidden) {
    assert.ok(!snapshot.html.includes(needle), `${label}: DOM leaked ${needle}`);
    assert.ok(!snapshot.href.includes(needle), `${label}: URL leaked ${needle}`);
    assert.ok(!snapshot.ls.includes(needle), `${label}: localStorage leaked ${needle}`);
    assert.ok(!snapshot.ss.includes(needle), `${label}: sessionStorage leaked ${needle}`);
  }
}

async function captureCard(card, name) {
  const dir=process.env.DSV_PHONE_UI_SCREENSHOT_DIR;
  if(!dir)return;
  await mkdir(dir,{recursive:true});
  await card.screenshot({path:resolve(dir,name+'.png'),animations:'disabled',scale:'css'});
}

async function assertReadablePrivacy(card, lang) {
  const note=card.locator('#telegramPrivacyNote');
  await note.waitFor();
  const link=note.locator('[data-telegram-privacy-link]');
  assert.equal(await link.getAttribute('href'),'legal/'+lang+'.html#privacy');
  assert.ok(await link.isVisible());
  const legibility=await note.evaluate(node=>{
    const color=getComputedStyle(node).color,background=getComputedStyle(node.closest('.telegram-card')).backgroundColor;
    const link=node.querySelector('a'),linkColor=getComputedStyle(link).color;
    function luminance(rgb){
      const channels=rgb.match(/[0-9.]+/g).slice(0,3).map(x=>Number(x)/255).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
      return channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722;
    }
    const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
    return {font:parseFloat(getComputedStyle(node).fontSize),contrast:contrast(color,background),
      linkContrast:contrast(linkColor,background),underline:getComputedStyle(link).textDecorationLine.includes('underline')};
  });
  assert.ok(legibility.font>=14,JSON.stringify(legibility));
  assert.ok(legibility.contrast>=4.5&&legibility.linkContrast>=4.5&&legibility.underline,JSON.stringify(legibility));
}

const browser = await chromium.launch({ headless: true, executablePath: process.argv[2] });

try {
  // 1) Guest mode, missing backend (zero network), disabled/failed backend, widths 320/390/1280, RU/EN/RO
  for (const width of [320, 390, 1280]) {
    telegramRequests.length = 0;
    const ctx = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 850 }, serviceWorkers: 'block' });
    let initialUid = null;
    await ctx.exposeFunction('__INITIAL_USER_ID__', () => initialUid);
    await ctx.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://fonts.googleapis.com/')) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      if (!url.startsWith(origin)) return route.abort();
      if (/\/js\/community-session\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: makeAccountSessionMock({ origin, configured: false }) });
      }
      if (/\/js\/site-settings\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: 'export {};' });
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    const pageErrors = [];
    const consoleLogs = [];
    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('console', msg => consoleLogs.push(msg.text()));

    // Guest visit: no Telegram login button, card hidden, zero requests.
    await page.goto(origin + '/account.html');
    await page.locator('#guestAccountCard').waitFor();
    assert.equal(await page.locator('#accountTelegram').isHidden(), true);
    assert.equal(await page.locator('#guestAccountCard').textContent().then(t => /telegram/i.test(t || '')), false);
    assert.equal(telegramRequests.length, 0);
    await assertNoOverflow(page, `guest-${width}`);

    // Signed in with missing backend: safe disabled state, ZERO network calls, never fabricated active!
    await page.evaluate(uid => window.__SET_SESSION__(uid), USER_A);
    const tgCard = page.locator('#accountTelegram');
    await tgCard.waitFor();
    await tgCard.locator('[data-telegram-status]').filter({ hasText: 'отключена' }).waitFor();
    assert.equal(await tgCard.locator('[data-telegram-link-panel]').isHidden(), true);
    assert.equal(await tgCard.locator('[data-telegram-details]').isHidden(), true);
    assert.equal(telegramRequests.length, 0, 'Missing backend must make zero network calls');
    await assertNoOverflow(page, `disabled-${width}`);

    // RU -> EN -> RO switching
    await tgCard.locator('[data-telegram-lang]').selectOption('en');
    assert.equal(await tgCard.getAttribute('lang'), 'en');
    await tgCard.locator('[data-telegram-status]').filter({ hasText: 'disabled' }).waitFor();
    await tgCard.locator('[data-telegram-copy="intro"]').filter({ hasText: 'optional for registration' }).waitFor();
    await assertNoOverflow(page, `disabled-en-${width}`);

    await tgCard.locator('[data-telegram-lang]').selectOption('ro');
    assert.equal(await tgCard.getAttribute('lang'), 'ro');
    await tgCard.locator('[data-telegram-status]').filter({ hasText: 'dezactivată' }).waitFor();
    await tgCard.locator('[data-telegram-copy="intro"]').filter({ hasText: 'opțională la înregistrare' }).waitFor();
    await assertNoOverflow(page, `disabled-ro-${width}`);

    assert.deepEqual(pageErrors, []);
    await ctx.close();
  }
  console.log('PASS widths 320/390/1280, guest unchanged, missing backend zero-network disabled, RU/EN/RO');

  // 2) Full active Telegram lifecycle: link, optional unchecked phone consent, allowlist check,
  //    early callback scrub BEFORE network/external resources, finish, masked display, replace,
  //    unlink confirmation + Escape keyboard handling, error/expired states, account switch & stale async guard.
  {
    const ctx = await browser.newContext({ locale: 'ru-RU', viewport: { width: 390, height: 850 }, serviceWorkers: 'block' });
    let initialUid = USER_A;
    await ctx.exposeFunction('__INITIAL_USER_ID__', () => initialUid);

    const externalRequests = [];
    const navAttempts = [];
    await ctx.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://oauth.telegram.org/')) {
        navAttempts.push(url);
        return route.fulfill({ status: 204, body: '' });
      }
      if (url.startsWith('https://fonts.googleapis.com/')) {
        externalRequests.push({ url, referer: route.request().headers()['referer'] || '' });
        return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      }
      if (!url.startsWith(origin)) {
        externalRequests.push({ url, referer: route.request().headers()['referer'] || '' });
        return route.abort();
      }
      if (/\/js\/community-session\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: makeAccountSessionMock({ origin, configured: true }) });
      }
      if (/\/js\/site-settings\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: 'export {};' });
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    const pageErrors = [];
    const consoleLogs = [];
    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('console', msg => consoleLogs.push(msg.text()));

    // Track exact ordering between history.replaceState scrub and any fetch/network call.
    await page.addInitScript(() => {
      window.__EVENT_ORDER__ = [];
      const origReplace = history.replaceState.bind(history);
      history.replaceState = function (state, title, url) {
        window.__EVENT_ORDER__.push(['replaceState', String(url), location.search]);
        return origReplace(state, title, url);
      };
      const origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        const href = typeof input === 'string' ? input : input?.url || '';
        window.__EVENT_ORDER__.push(['fetch', href, location.search]);
        return origFetch(input, init);
      };
    });

    // 2a) Server error -> Retry -> Not linked -> Accessible privacy note -> Unsafe/overbroad scope rejected -> Safe no-phone URL
    telegramRequests.length = 0;
    let statusCalls = 0;
    let startUrlToReturn = 'https://evil.example/phish?response_type=code&state=' + SYNTH_STATE;
    telegramApiHandler = async req => {
      if (req.body.action === 'status') {
        statusCalls++;
        if (statusCalls === 1) return { status: 503, body: { ok: false, error: 'UNAVAILABLE' } };
        return { status: 200, body: { ok: true, enabled: true, link: null } };
      }
      if (req.body.action === 'start') {
        return { status: 200, body: { ok: true, authorizationUrl: startUrlToReturn, expiresAt: new Date(Date.now() + 300000).toISOString() } };
      }
      return { status: 400, body: { ok: false, error: 'INVALID' } };
    };

    await page.goto(origin + '/account.html');
    const tgCard = page.locator('#accountTelegram');
    await tgCard.locator('[data-telegram-retry]').waitFor();
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'временно недоступен' }).waitFor();

    // Retry recovers to not-linked state.
    await tgCard.locator('[data-telegram-retry]').click();
    const linkBtn = tgCard.locator('[data-telegram-link]');
    await linkBtn.waitFor();
    assert.equal(await tgCard.locator('input[type=checkbox]').count(),0,'No phone checkbox on the initial flow');
    assert.equal(await tgCard.locator('[data-telegram-verify-phone]').isVisible(),false,'Phone verification only belongs to a linked profile');
    const langSelect=tgCard.locator('[data-telegram-lang]');
    for (const [lang,phrase] of [['ru','Номер телефона не запрашивается'],['en','phone number is not requested'],['ro','Numărul de telefon nu este solicitat']]) {
      await langSelect.selectOption(lang);
      await tgCard.locator('[data-telegram-copy="profileDataNote"]').filter({hasText:phrase}).waitFor();
      for(const width of [320,390,1280]){
        await page.setViewportSize({width,height:850});
        await assertReadablePrivacy(tgCard,lang);
        await assertNoOverflow(page,'unlinked-privacy-'+lang+'-'+width);
        if(lang==='ru'&&[390,1280].includes(width))await captureCard(tgCard,'telegram-unlinked-ru-'+width);
        if(width===390){
          // The actual URL emitted by the account UI must load the same
          // language's source legal page, not merely match a string.
          const destination=await tgCard.locator('[data-telegram-privacy-link]').evaluate(a=>a.href);
          const legal=await ctx.newPage();
          try{
            await legal.setViewportSize({width,height:850});
            const response=await legal.goto(destination);
            assert.equal(response.status(),200,lang+' privacy link response');
            assert.equal(new URL(legal.url()).hash,'#privacy');
            assert.equal(await legal.locator('html').getAttribute('lang'),lang);
            assert.ok(await legal.locator('#privacy h2').isVisible());
            assert.ok(await legal.locator('#privacy #telegram-privacy').isVisible());
            assert.ok(await legal.locator('#privacy #telegram-phone').isVisible());
            await assertNoOverflow(legal,'privacy-link-destination-'+lang);
          }finally{await legal.close();}
        }
      }
    }
    await langSelect.selectOption('ru');
    await page.setViewportSize({width:390,height:850});

    // Touch target check at 390px
    const btnHeight = await linkBtn.evaluate(el => el.getBoundingClientRect().height);
    assert.ok(btnHeight >= 44, `Link button height ${btnHeight} < 44`);

    // Unsafe authorizationUrl from server MUST be rejected (zero navigation!).
    await linkBtn.click();
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'временно недоступен' }).waitFor();
    assert.equal(navAttempts.length, 0, 'Unsafe authorizationUrl must never trigger navigation');
    assert.equal(telegramRequests.at(-1).body.phoneConsent, false);
    assert.equal(telegramRequests.at(-1).body.replace, false);

    // Even Telegram's valid origin must be rejected if its response tries
    // requesting phone scope without the separate explicit opt-in.
    startUrlToReturn = VALID_PHONE_AUTH_URL;
    await tgCard.locator('[data-telegram-retry]').click();
    await linkBtn.click();
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'временно недоступен' }).waitFor();
    assert.equal(navAttempts.length,0);
    assert.equal(telegramRequests.at(-1).body.phoneConsent,false);

    // Ordinary linking uses openid/profile ONLY, with no consent checkbox.
    startUrlToReturn = VALID_AUTH_URL;
    await tgCard.locator('[data-telegram-retry]').click();
    await linkBtn.waitFor();
    await Promise.all([
      page.waitForRequest(req => req.url().startsWith('https://oauth.telegram.org/')),
      linkBtn.click(),
    ]);
    assert.equal(await page.evaluate(() => document.querySelector('#accountTelegram')?.dataset.telegramPhase), 'redirecting');
    assert.equal(telegramRequests.at(-1).body.action, 'start');
    assert.equal(telegramRequests.at(-1).body.phoneConsent, false);
    assert.equal(telegramRequests.at(-1).body.replace, false);
    assert.equal(navAttempts.length, 1);
    assert.equal(navAttempts[0], VALID_AUTH_URL);

    // 2b) Callback scrub BEFORE network & before external resources + Finish + Masked display + Zero leaks
    telegramRequests.length = 0;
    externalRequests.length = 0;
    let pendingPhoneConsent = false;
    let linkedRecord = {
      telegramId: SYNTH_TG_ID,
      username: 'alice_tg',
      phoneVerified: false,
      phoneMasked: null,
      linkedAt: '2026-12-24T13:00:00Z',
    };
    telegramApiHandler = async req => {
      if (req.body.action === 'finish') {
        assert.equal(req.body.code, SYNTH_CODE);
        assert.equal(req.body.state, SYNTH_STATE);
        assert.equal(req.headers.authorization, 'Bearer synth.jwt.' + USER_A);
        assert.equal(req.headers.apikey, 'pk_synthetic_local_test');
        assert.equal(req.search, '');
        linkedRecord={...linkedRecord,phoneVerified:pendingPhoneConsent,phoneMasked:pendingPhoneConsent?SYNTH_MASKED_PHONE:null};
        return { status: 200, body: { ok: true, enabled: true, link: linkedRecord } };
      }
      if (req.body.action === 'status') {
        return { status: 200, body: { ok: true, enabled: true, link: linkedRecord } };
      }
      if (req.body.action === 'start') {
        pendingPhoneConsent=req.body.phoneConsent===true;
        return { status: 200, body: { ok: true, authorizationUrl: pendingPhoneConsent?VALID_PHONE_AUTH_URL:VALID_AUTH_URL, expiresAt: new Date(Date.now() + 300000).toISOString() } };
      }
      if (req.body.action === 'unlink') {
        assert.equal(req.body.confirm, true);
        linkedRecord = null;
        return { status: 200, body: { ok: true, enabled: true, link: null } };
      }
      return { status: 400, body: { ok: false, error: 'INVALID' } };
    };

    await page.goto(`${origin}/account.html?telegram=callback&code=${SYNTH_CODE}&state=${SYNTH_STATE}`);
    await tgCard.locator('[data-telegram-handle]').filter({ hasText: '@alice_tg' }).waitFor();
    await tgCard.locator('[data-telegram-phone]').filter({ hasText: 'Не передан' }).waitFor();
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'успешно привязан' }).waitFor();

    // Verify URL scrub occurred BEFORE any fetch and before external font request!
    const eventOrder = await page.evaluate(() => window.__EVENT_ORDER__);
    const scrubIdx = eventOrder.findIndex(e => e[0] === 'replaceState' && e[1] === '/account.html');
    const firstFetchIdx = eventOrder.findIndex(e => e[0] === 'fetch');
    assert.ok(scrubIdx === 0, `Expected replaceState scrub to be first event, got: ${JSON.stringify(eventOrder)}`);
    assert.ok(firstFetchIdx > scrubIdx, `Expected fetch after scrub: ${JSON.stringify(eventOrder)}`);
    assert.equal(eventOrder[firstFetchIdx][2], '', 'location.search must already be empty when fetch runs');
    assert.equal(new URL(page.url()).search, '');
    assert.equal(await page.evaluate(() => window.__MOCK_AUTH_CALLS__.length), 0, 'Telegram callback must not trigger Supabase exchangeCodeForSession');
    for (const ext of externalRequests) {
      assert.ok(!ext.referer.includes(SYNTH_CODE) && !ext.referer.includes(SYNTH_STATE), 'External request referer leaked callback secrets');
    }
    await assertNoLeakedSecrets(page, 'after-finish');
    assert.ok(!consoleLogs.join('\n').includes(SYNTH_CODE), 'Console leaked code');
    assert.ok(!consoleLogs.join('\n').includes(SYNTH_STATE), 'Console leaked state');
    assert.ok(!consoleLogs.join('\n').includes(SYNTH_TG_ID), 'Console leaked telegramId');

    // Separate, optional phone verification in the already linked settings.
    const phoneBtn=tgCard.locator('[data-telegram-verify-phone]');
    const phonePanel=tgCard.locator('[data-telegram-confirm="phone"]');
    await phoneBtn.waitFor();
    await captureCard(tgCard,'telegram-linked-settings-ru-390');
    const beforePhoneCalls=telegramRequests.length;
    await phoneBtn.click();
    await phonePanel.waitFor();
    assert.equal(telegramRequests.length,beforePhoneCalls,'Opening phone panel does not authorize anything');
    for(const [lang,phrase] of [['ru','Полный номер не хранится'],['en','full number is never stored'],['ro','Numărul complet nu este stocat']]){
      await tgCard.locator('[data-telegram-lang]').selectOption(lang);
      await phonePanel.locator('[data-telegram-copy="phoneConfirmCopy"]').filter({hasText:phrase}).waitFor();
      assert.ok(await phonePanel.locator('[data-telegram-copy="phoneConfirmReplacement"]').isVisible());
      for(const width of [320,390,1280]){
        await page.setViewportSize({width,height:850});
        await assertNoOverflow(page,'optional-phone-'+lang+'-'+width);
      }
    }
    await tgCard.locator('[data-telegram-lang]').selectOption('ru');
    await page.setViewportSize({width:390,height:850});
    await captureCard(tgCard,'telegram-optional-phone-confirm-ru-390');
    await page.keyboard.press('Escape');
    await phonePanel.waitFor({state:'hidden'});
    assert.equal(telegramRequests.length,beforePhoneCalls);
    assert.equal(await phoneBtn.evaluate(el=>document.activeElement===el),true);
    await phoneBtn.click();await phonePanel.waitFor();
    await tgCard.locator('[data-telegram-cancel-phone]').click();
    await phonePanel.waitFor({state:'hidden'});
    assert.equal(telegramRequests.length,beforePhoneCalls,'Cancelling without affirmative consent sends nothing');

    async function authorizePhone(){
      await phoneBtn.click();await phonePanel.waitFor();
      navAttempts.length=0;
      await Promise.all([page.waitForResponse(res=>res.url().startsWith('https://oauth.telegram.org/')&&res.status()===204),
        tgCard.locator('[data-telegram-confirm-phone]').click()]);
      assert.equal(telegramRequests.at(-1).body.phoneConsent,true);
      assert.equal(telegramRequests.at(-1).body.replace,true);
      assert.equal(navAttempts.length,1);
      assert.equal(navAttempts[0],VALID_PHONE_AUTH_URL);
    }

    // Refusal of Telegram authorization itself leaves the previous link alone.
    await authorizePhone();
    telegramRequests.length=0;
    await page.goto(origin+'/account.html?telegram=callback&error=access_denied');
    await tgCard.locator('[data-telegram-handle]').filter({hasText:'@alice_tg'}).waitFor();
    await tgCard.locator('[data-telegram-phone]').filter({hasText:'Не передан'}).waitFor();
    await tgCard.locator('[data-telegram-feedback]').filter({hasText:'отменена'}).waitFor();
    assert.equal(telegramRequests.filter(r=>r.body.action==='finish').length,0);

    // A later explicit choice is the only way to request/receive masked data.
    await authorizePhone();
    await page.goto(origin+'/account.html?telegram=callback&code='+SYNTH_CODE+'&state='+SYNTH_STATE);
    await tgCard.locator('[data-telegram-phone]').filter({hasText:SYNTH_MASKED_PHONE}).waitFor();
    await phoneBtn.filter({hasText:'Обновить подтверждение номера'}).waitFor();
    await assertNoLeakedSecrets(page,'optional-phone-masked');

    // 2c) Explicit Replace confirmation + Escape keyboard cancel + Explicit Replace submit
    const replaceBtn = tgCard.locator('[data-telegram-replace]');
    const replacePanel = tgCard.locator('[data-telegram-confirm="replace"]');
    const beforeReplaceCalls = telegramRequests.length;
    await replaceBtn.click();
    await replacePanel.waitFor();
    assert.equal(telegramRequests.length, beforeReplaceCalls, 'Opening Replace confirmation must not call start');
    assert.equal(await replacePanel.locator('input[type=checkbox]').count(),0);
    await page.keyboard.press('Escape');
    await replacePanel.waitFor({ state: 'hidden' });
    assert.equal(await replaceBtn.evaluate(el => document.activeElement === el), true, 'Escape must restore focus to Replace button');

    await replaceBtn.click();
    await replacePanel.waitFor();
    navAttempts.length = 0;
    await Promise.all([
      page.waitForRequest(req => req.url().startsWith('https://oauth.telegram.org/')),
      tgCard.locator('[data-telegram-confirm-replace]').click(),
    ]);
    assert.equal(await page.evaluate(() => document.querySelector('#accountTelegram')?.dataset.telegramPhase), 'redirecting');
    assert.equal(telegramRequests.at(-1).body.action, 'start');
    assert.equal(telegramRequests.at(-1).body.replace, true);
    assert.equal(telegramRequests.at(-1).body.phoneConsent, false);
    assert.equal(navAttempts.length, 1);

    // 2d) Denied callback keeps existing link intact & discards error_description
    telegramRequests.length = 0;
    await page.goto(`${origin}/account.html?telegram=callback&error=access_denied&error_description=DO_NOT_LEAK_DESC`);
    await tgCard.locator('[data-telegram-handle]').filter({ hasText: '@alice_tg' }).waitFor();
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'отменена' }).waitFor();
    assert.equal(telegramRequests.filter(r => r.body.action === 'finish').length, 0, 'Denied callback must never call finish');
    await tgCard.locator('[data-telegram-phone]').filter({hasText:SYNTH_MASKED_PHONE}).waitFor();
    await assertNoLeakedSecrets(page, 'denied-callback', ['DO_NOT_LEAK_DESC']);

    // A successful ordinary replacement removes the old verified phone mask.
    await replaceBtn.click();await replacePanel.waitFor();
    await Promise.all([page.waitForRequest(req=>req.url().startsWith('https://oauth.telegram.org/')),
      tgCard.locator('[data-telegram-confirm-replace]').click()]);
    assert.equal(telegramRequests.at(-1).body.phoneConsent,false);
    assert.equal(telegramRequests.at(-1).body.replace,true);
    await page.goto(origin+'/account.html?telegram=callback&code='+SYNTH_CODE+'&state='+SYNTH_STATE);
    await tgCard.locator('[data-telegram-phone]').filter({hasText:'Не передан'}).waitFor();

    // 2e) STATE_EXPIRED callback preserves existing link and never resends old code
    telegramRequests.length = 0;
    telegramApiHandler = async req => {
      if (req.body.action === 'finish') return { status: 409, body: { ok: false, error: 'STATE_EXPIRED' } };
      if (req.body.action === 'status') return { status: 200, body: { ok: true, enabled: true, link: linkedRecord } };
      if (req.body.action === 'unlink') {
        assert.equal(req.body.confirm, true);
        linkedRecord = null;
        return { status: 200, body: { ok: true, enabled: true, link: null } };
      }
      return { status: 400, body: { ok: false, error: 'INVALID' } };
    };
    await page.goto(`${origin}/account.html?telegram=callback&code=${SYNTH_CODE}&state=${SYNTH_STATE}`);
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'истекла' }).waitFor();
    await tgCard.locator('[data-telegram-handle]').filter({ hasText: '@alice_tg' }).waitFor();
    assert.equal(telegramRequests.filter(r => r.body.action === 'finish').length, 1);

    // 2f) Explicit Unlink confirmation + Escape cancel + Explicit confirm unlink
    const unlinkBtn = tgCard.locator('[data-telegram-unlink]');
    const unlinkPanel = tgCard.locator('[data-telegram-confirm="unlink"]');
    const beforeUnlinkCalls = telegramRequests.length;
    await unlinkBtn.click();
    await unlinkPanel.waitFor();
    assert.equal(telegramRequests.length, beforeUnlinkCalls, 'Opening Unlink confirmation must not call unlink');
    await page.keyboard.press('Escape');
    await unlinkPanel.waitFor({ state: 'hidden' });
    assert.equal(await unlinkBtn.evaluate(el => document.activeElement === el), true, 'Escape must restore focus to Unlink button');

    await unlinkBtn.click();
    await tgCard.locator('[data-telegram-confirm-unlink]').click();
    await tgCard.locator('[data-telegram-link]').waitFor();
    await tgCard.locator('[data-telegram-feedback]').filter({ hasText: 'отвязан' }).waitFor();
    assert.equal(await tgCard.locator('[data-telegram-details]').isHidden(), true);

    // 2g) Stale async status response guard on account switch + signout cleanup
    let releaseStaleA = null;
    telegramApiHandler = async req => {
      if (req.headers.authorization === 'Bearer synth.jwt.' + USER_A) {
        await new Promise(resolveDelay => { releaseStaleA = resolveDelay; });
        return {
          status: 200,
          body: {
            ok: true,
            enabled: true,
            link: {
              telegramId: SYNTH_TG_ID,
              username: 'stale_alice_tg',
              phoneVerified: true,
              phoneMasked: '••••9999',
              linkedAt: '2026-12-24T13:00:00Z',
            },
          },
        };
      }
      return { status: 200, body: { ok: true, enabled: true, link: null } };
    };
    await page.evaluate(uid => window.__SET_SESSION__(uid), USER_B);
    await tgCard.locator('[data-telegram-link]').waitFor();
    // Switch to User A (starts delayed fetch), immediately switch back to User B before A resolves.
    await page.evaluate(uid => window.__SET_SESSION__(uid), USER_A);
    await page.waitForFunction(() => document.querySelector('#accountTelegram')?.dataset.telegramPhase === 'loading');
    await page.evaluate(uid => window.__SET_SESSION__(uid), USER_B);
    await tgCard.locator('[data-telegram-link]').waitFor();
    assert.ok(releaseStaleA, 'Expected delayed User A request');
    releaseStaleA();
    await page.waitForTimeout(80);
    assert.equal(await tgCard.locator('[data-telegram-details]').isHidden(), true, 'Stale User A link must not render for User B');
    assert.ok(!(await tgCard.textContent()).includes('stale_alice_tg'), 'Stale username leaked across account switch');

    // Logout clears all Telegram UI state and hides card.
    await page.evaluate(() => window.__SET_SESSION__(null));
    await page.locator('#guestAccountCard').waitFor();
    assert.equal(await tgCard.isHidden(), true);
    assert.equal(await tgCard.locator('[data-telegram-handle]').textContent(), '');
    assert.equal(await tgCard.locator('[data-telegram-phone]').textContent(), '');

    // 2h) Signed-out callback: URL scrubbed, ZERO finish call, friendly guest notice.
    initialUid = null;
    telegramRequests.length = 0;
    await page.goto(`${origin}/account.html?telegram=callback&code=${SYNTH_CODE}&state=${SYNTH_STATE}`);
    await page.locator('#guestStatus').filter({ hasText: 'Telegram' }).waitFor();
    assert.equal(new URL(page.url()).search, '');
    assert.equal(telegramRequests.length, 0, 'Signed-out callback must never call telegram-link');
    await assertNoLeakedSecrets(page, 'signed-out-callback');

    // 2i) A restricted browser History API must discard the callback and
    // navigate cleanly, without a Telegram finish or Supabase code exchange.
    initialUid = USER_A;
    telegramRequests.length = 0;
    telegramApiHandler = async req => req.body.action === 'status'
      ? {status:200,body:{ok:true,enabled:true,link:null}}
      : {status:400,body:{ok:false,error:'INVALID'}};
    await page.addInitScript(() => {
      if (new URL(location.href).searchParams.get('telegram') === 'callback') {
        history.replaceState = () => { throw Error('synthetic restricted history'); };
      }
    });
    await page.goto(`${origin}/account.html?telegram=callback&code=${SYNTH_CODE}&state=${SYNTH_STATE}`).catch(()=>{});
    await page.waitForURL(origin+'/account.html');
    await tgCard.locator('[data-telegram-link]').waitFor();
    assert.equal(telegramRequests.filter(r=>r.body.action==='finish').length,0);
    assert.equal(await page.evaluate(()=>window.__MOCK_AUTH_CALLS__.length),0);
    await assertNoLeakedSecrets(page,'restricted-history-callback');


    assert.deepEqual(pageErrors, []);
    await ctx.close();
  }
  console.log('PASS normal phone-free link/replace, readable RU/EN/RO privacy note, separate optional confirmation/cancel/masked status, allowlist, scrub, stale actor, signout, zero leaks');

  // Combined staged authorization: a real verified-account acceptance screen
  // and the real Telegram profile card consume the same synthetic server state.
  // No UI checkbox may substitute for either independent server decision.
  {
    const ctx=await browser.newContext({locale:'ru-RU',viewport:{width:390,height:850},serviceWorkers:'block'});
    const version='dsv-policy-2026-12-24.1';
    let accepted=false,record=null,acceptedCalls=0;
    telegramRequests.length=0;
    await ctx.exposeFunction('__INITIAL_USER_ID__',()=>USER_A);
    await ctx.exposeFunction('__TG_POLICY_RPC__',(name,args,header,actor)=>{
      assert.equal(header,actor?'Bearer synth.jwt.'+actor:null);
      if(name==='community_policy_accept'){
        assert.equal(actor,USER_A);
        assert.deepEqual(args,{p_version:version});
        assert.equal(accepted,false);accepted=true;acceptedCalls++;
      }
      const terms=actor===USER_A&&accepted,linked=actor===USER_A&&record!==null;
      return {data:{userId:actor,enabled:true,version,acceptanceAvailable:actor===USER_A,
        accepted:terms,acceptedAt:terms?'2026-12-24T14:00:00Z':null,telegramLinked:linked,fullAccess:terms&&linked},error:null};
    });
    telegramApiHandler=async req=>{
      assert.equal(req.headers.authorization,'Bearer synth.jwt.'+USER_A);
      if(req.body.action==='status')return {status:200,body:{ok:true,enabled:true,link:record}};
      if(req.body.action==='start'){
        assert.equal(req.body.phoneConsent,false);
        return {status:200,body:{ok:true,authorizationUrl:VALID_AUTH_URL,expiresAt:new Date(Date.now()+240000).toISOString()}};
      }
      if(req.body.action==='finish'){
        assert.equal(req.body.code,SYNTH_CODE);assert.equal(req.body.state,SYNTH_STATE);
        record={telegramId:null,username:'fixture_tg',phoneVerified:false,phoneMasked:null,linkedAt:'2026-12-24T14:01:00Z'};
        return {status:200,body:{ok:true,enabled:true,link:record}};
      }
      if(req.body.action==='unlink'){
        assert.equal(req.body.confirm,true);record=null;
        return {status:200,body:{ok:true,enabled:true,link:null}};
      }
      throw Error('Unexpected fixture request '+req.body.action);
    };
    await ctx.route('**/*',route=>{
      const url=route.request().url();
      if(url.startsWith('https://oauth.telegram.org/'))return route.fulfill({status:204,body:''});
      if(!url.startsWith(origin))return route.abort();
      if(/\/js\/community-session\.js(?:\?|$)/.test(url))return route.fulfill({contentType:'application/javascript',body:makeAccountSessionMock({origin,configured:true})});
      if(/\/js\/site-settings\.js(?:\?|$)/.test(url))return route.fulfill({contentType:'application/javascript',body:'export {};'});
      return route.continue();
    });
    const page=await ctx.newPage();
    await page.goto(origin+'/account.html');
    const card=page.locator('#accountPolicy'),tg=page.locator('#accountTelegram'),form=card.locator('form');
    await form.waitFor();
    await tg.locator('[data-telegram-link]').waitFor();
    assert.equal(await tg.locator('input[type=checkbox]').count(),0);assert.equal(acceptedCalls,0);
    // Link settings are already accessible while agreement acknowledgement is still pending.
    assert.ok(await page.locator('#playerProfileHero').isVisible());
    for(const lang of ['en','ro','ru']){
      await card.locator('select').selectOption(lang);
      assert.equal(await card.getAttribute('lang'),lang);
      assert.equal(await tg.getAttribute('lang'),lang);
      assert.ok(await card.locator('a[href="legal/'+lang+'.html#terms"]').isVisible());
      await assertNoOverflow(page,'combined-'+lang);
    }
    await form.locator('[name=terms]').check();await form.locator('[type=submit]').click();
    await card.locator('[role=status]').filter({hasText:'привяжи Telegram'}).waitFor();
    assert.equal(acceptedCalls,1);
    assert.equal(await tg.locator('input[type=checkbox]').count(),0,'Terms acknowledgement does not add phone consent');
    assert.equal(await tg.locator('[data-telegram-verify-phone]').isVisible(),false);
    await Promise.all([page.waitForRequest(req=>req.url().startsWith('https://oauth.telegram.org/')),tg.locator('[data-telegram-link]').click()]);
    assert.equal(telegramRequests.at(-1).body.phoneConsent,false);
    await page.goto(origin+'/account.html?telegram=callback&code='+SYNTH_CODE+'&state='+SYNTH_STATE);
    await card.locator('[role=status]').filter({hasText:'Telegram привязан'}).waitFor();
    assert.equal(acceptedCalls,1);assert.ok(await form.isHidden());
    await tg.locator('[data-telegram-phone]').filter({hasText:'Не передан'}).waitFor();
    await page.goto(origin+'/tic-tac-toe.html');await page.locator('main[data-policy-game]').waitFor();
    await page.goto(origin+'/account.html');await tg.locator('[data-telegram-unlink]').waitFor();
    await tg.locator('[data-telegram-unlink]').click();
    await tg.locator('[data-telegram-confirm-unlink]').click();
    await card.locator('[role=status]').filter({hasText:'привяжи Telegram'}).waitFor();
    assert.equal(acceptedCalls,1);
    assert.ok(await page.locator('#playerProfileHero').isVisible());
    assert.ok(await form.isHidden());
    await page.goto(origin+'/tic-tac-toe.html');
    await page.locator('#policyGameAccess [role=status]').filter({hasText:'Telegram'}).waitFor();
    assert.ok(await page.locator('main[data-policy-game]').isHidden());
    await page.goto(origin+'/games.html');assert.ok(await page.locator('main').isVisible());
    await ctx.close();
  }
  console.log('PASS combined enabled policy: RU/EN/RO, terms acknowledged once, Telegram link without phone opens game, unlink closes game but preserves account and catalog');

  // 3) Admin account detail: explicit request only, server-denied, masked-only (no telegramId, no raw phone, no reveal), stale target switch & signout cleanup
  for (const width of [390, 1280]) {
    telegramRequests.length = 0;
    const ctx = await browser.newContext({ locale: 'ru-RU', viewport: { width, height: 850 }, serviceWorkers: 'block' });
    await ctx.route('**/*', route => {
      const url = route.request().url();
      if (url.startsWith('https://fonts.googleapis.com/')) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      if (url.includes('firebase-app.js')) return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: ADMIN_FIREBASE_APP_MOCK });
      if (url.includes('firebase-auth.js')) return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: ADMIN_FIREBASE_AUTH_MOCK });
      if (!url.startsWith(origin)) return route.abort();
      if (/\/js\/community-session\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: makeAccountSessionMock({ origin, configured: true }) });
      }
      if (/\/js\/community-api\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: ADMIN_COMMUNITY_API_MOCK });
      }
      if (/\/js\/admin-site\.js(?:\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: 'export {};' });
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(String(err)));

    let adminMode = 'denied';
    let releaseStaleAdmin = null;
    telegramApiHandler = async req => {
      assert.equal(req.body.action, 'admin-status');
      assert.equal(req.headers.authorization, 'Bearer firebase.owner.token');
      assert.equal(req.headers.apikey, 'pk_synthetic_local_test');
      if (adminMode === 'denied') {
        return { status: 401, body: { ok: false, error: 'UNAUTHORIZED' } };
      }
      if (adminMode === 'delayed') {
        await new Promise(resolveDelay => { releaseStaleAdmin = resolveDelay; });
        return {
          status: 200,
          body: {
            ok: true,
            enabled: true,
            link: {
              telegramId: SYNTH_TG_ID,
              username: 'stale_admin_tg',
              phoneVerified: true,
              phoneMasked: '••••7777',
              linkedAt: '2026-12-24T13:00:00Z',
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          ok: true,
          enabled: true,
          link: {
            telegramId: SYNTH_TG_ID,
            username: 'alice_tg',
            phoneVerified: true,
            phoneMasked: SYNTH_MASKED_PHONE,
            linkedAt: '2026-12-24T13:00:00Z',
          },
        },
      };
    };

    await page.goto(origin + '/admin.html#users');
    await page.locator('#accountsList li').first().waitFor();
    await page.locator('#accountsList li').first().locator('button').click();
    const adminTg = page.locator('[data-admin-telegram]');
    await adminTg.waitFor();

    // Opening account detail MUST NOT auto-fetch admin-status!
    assert.equal(telegramRequests.length, 0, 'Admin account detail must not auto-request Telegram status');

    // Explicit click -> UNAUTHORIZED denied state (no data leaked).
    await adminTg.locator('[data-admin-telegram-check]').click();
    await adminTg.locator('[data-admin-telegram-status]').filter({ hasText: 'отклонил' }).waitFor();
    assert.equal(await adminTg.locator('[data-admin-telegram-result]').isHidden(), true);
    assert.equal(telegramRequests.length, 1);
    assert.equal(telegramRequests[0].body.userId, USER_A);

    // Explicit click -> authorized masked response (shows @alice_tg and masked phone, NEVER telegramId or reveal button).
    adminMode = 'ok';
    await adminTg.locator('[data-admin-telegram-check]').click();
    await adminTg.locator('[data-admin-telegram-result]').filter({ hasText: '@alice_tg' }).waitFor();
    const resultText = await adminTg.locator('[data-admin-telegram-result]').textContent();
    assert.ok(resultText.includes('@alice_tg'));
    assert.ok(resultText.includes(SYNTH_MASKED_PHONE));
    assert.ok(!resultText.includes(SYNTH_TG_ID), 'Admin card must never show telegramId');
    assert.ok(!/reveal|показать номер/i.test(await adminTg.textContent() || ''), 'Admin card must not have a reveal control');
    await assertNoLeakedSecrets(page, `admin-masked-${width}`);
    await assertNoOverflow(page, `admin-${width}`);

    // Stale admin response discarded when switching to User B card.
    adminMode = 'delayed';
    await adminTg.locator('[data-admin-telegram-check]').click();
    await adminTg.locator('[data-admin-telegram-status]').filter({ hasText: 'Запрашиваем' }).waitFor();
    await page.locator('#accountsList li').nth(1).locator('button').click();
    await page.locator('#accountProfile').filter({ hasText: '@bob_tg_test' }).waitFor();
    assert.ok(releaseStaleAdmin, 'Expected delayed admin request');
    releaseStaleAdmin();
    await page.waitForTimeout(80);
    assert.ok(!(await page.locator('#accountProfile').textContent()).includes('stale_admin_tg'), 'Stale admin Telegram response leaked across target switch');

    // Owner signout clears accountProfile and all Telegram DOM immediately.
    await page.evaluate(() => window.__ADMIN_SET_OWNER__(false));
    await page.locator('#accountProfile').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#accountProfile').textContent(), '');

    assert.deepEqual(pageErrors, []);
    await ctx.close();
  }
  console.log('PASS admin explicit-only request, denied/masked/no-reveal, stale target switch, signout cleanup at 390/1280');
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
