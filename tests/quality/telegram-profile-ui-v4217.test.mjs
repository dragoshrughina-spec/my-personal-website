import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import {
  TELEGRAM_CALLBACK_SYMBOL,
  TELEGRAM_COPY,
  TELEGRAM_ERROR_CODES,
  buildTelegramRequestBody,
  consumeTelegramCallback,
  createTelegramClient,
  extractAndScrubTelegramCallback,
  normalizeTelegramErrorCode,
  parseTelegramResponse,
  resolveTelegramConfig,
  sanitizeTelegramLink,
  telegramErrorMessage,
  validateTelegramAuthUrl,
} from '../../js/telegram-link.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readRepo = rel => readFile(join(repoRoot, rel), 'utf8');

const ORIGIN = 'https://fixture.invalid';
const VALID_STATE = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v';
const VALID_UUID = '11111111-1111-4111-8111-111111111111';
function buildAuthUrl(phoneConsent = false, changes = {}) {
  const url = new URL('https://oauth.telegram.org/auth');
  url.search = new URLSearchParams({
    client_id: '123456',
    redirect_uri: ORIGIN + '/account.html?telegram=callback',
    response_type: 'code',
    scope: phoneConsent ? 'openid profile phone' : 'openid profile',
    state: VALID_STATE,
    nonce: 'N'.repeat(43),
    code_challenge: 'C'.repeat(43),
    code_challenge_method: 'S256',
    ...changes,
  }).toString();
  return url.href;
}
const VALID_AUTH_URL = buildAuthUrl();

test('validateTelegramAuthUrl strictly allowlists HTTPS Telegram OIDC /auth URLs', () => {
  assert.equal(validateTelegramAuthUrl(VALID_AUTH_URL, {origin:ORIGIN}), VALID_AUTH_URL);

  for (const bad of [
    '',
    null,
    123,
    'http://oauth.telegram.org/auth?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    'https://evil.example/auth?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    'https://oauth.telegram.org.evil.example/auth?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    'https://oauth.telegram.org:8443/auth?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    'https://user:pass@oauth.telegram.org/auth?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    'https://oauth.telegram.org/other?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    VALID_AUTH_URL + '#frag',
    'https://oauth.telegram.org/auth?client_id=1&response_type=token&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=S256',
    'https://oauth.telegram.org/auth?client_id=1&response_type=code&state=short&code_challenge=abc&code_challenge_method=S256',
    'https://oauth.telegram.org/auth?client_id=1&response_type=code&state=' + VALID_STATE + '&code_challenge=abc&code_challenge_method=plain',
    'javascript:alert(1)',
  ]) {
    assert.equal(validateTelegramAuthUrl(bad, {origin:ORIGIN}), null, `Expected rejection for: ${String(bad)}`);
  }
});

test('validateTelegramAuthUrl enforces the exact Edge redirect, PKCE, nonce, scopes, and singular parameters', () => {
  assert.equal(validateTelegramAuthUrl(buildAuthUrl(true), {origin:ORIGIN,phoneConsent:true}),buildAuthUrl(true));
  assert.equal(validateTelegramAuthUrl(buildAuthUrl(true), {origin:ORIGIN}),null);
  assert.equal(validateTelegramAuthUrl(VALID_AUTH_URL, {origin:ORIGIN,phoneConsent:true}),null);
  for(const changes of [
    {redirect_uri:'https://other.invalid/account.html?telegram=callback'},
    {redirect_uri:ORIGIN+'/other.html?telegram=callback'},
    {redirect_uri:ORIGIN+'/account.html?telegram=callback&extra=1'},
    {client_id:'not-a-numeric-id'},
    {scope:'openid profile phone telegram:bot_access'},
    {nonce:'short'},
    {code_challenge:'short'},
    {state:'short'},
    {extra:'1'},
  ]) assert.equal(validateTelegramAuthUrl(buildAuthUrl(false,changes),{origin:ORIGIN}),null);
  assert.equal(validateTelegramAuthUrl(VALID_AUTH_URL+'&state='+VALID_STATE,{origin:ORIGIN}),null);
  assert.equal(validateTelegramAuthUrl(VALID_AUTH_URL,{origin:'http://fixture.invalid'}),null);
  const expired={ok:true,authorizationUrl:VALID_AUTH_URL,expiresAt:new Date(Date.now()-1000).toISOString()};
  assert.deepEqual(parseTelegramResponse('start',200,expired,{origin:ORIGIN}),{ok:false,error:'UNAVAILABLE'});
});

test('phone disclosure is separate from ordinary profile linking and has localized privacy copy',async()=>{
  const html=await readRepo('account.html');
  const card=html.slice(html.indexOf('id="accountTelegram"'),html.indexOf('id="accountSupport"'));
  assert.doesNotMatch(card,/type="checkbox"|data-telegram-phone-consent|data-telegram-replace-phone/);
  const linkPanel=card.slice(card.indexOf('data-telegram-link-panel'),card.indexOf('data-telegram-linked-actions'));
  assert.match(linkPanel,/aria-describedby="telegramPrivacyNote"/);
  assert.match(linkPanel,/data-telegram-privacy-link/);
  assert.doesNotMatch(linkPanel,/data-telegram-confirm-phone|data-telegram-verify-phone/);
  assert.match(card,/data-telegram-confirm="phone"/);
  assert.match(card,/aria-describedby="telegramPhoneConfirmCopy telegramPhoneReplacementCopy" data-telegram-confirm-phone/);
  for(const lang of ['ru','en','ro']){
    for(const key of ['profileDataNote','profileDataLink','phoneConfirmTitle','phoneConfirmCopy','phoneConfirmReplacement','phoneConfirmSubmit']){
      assert.ok(TELEGRAM_COPY[lang][key].length>12,lang+': '+key);
    }
  }
});

test('sanitizeTelegramLink validates contract and strips telegramId and unexpected fields', () => {
  assert.equal(sanitizeTelegramLink(null), null);

  const sanitized = sanitizeTelegramLink({
    telegramId: '987654321',
    username: 'alice_tg',
    phoneVerified: true,
    phoneMasked: '••••1234',
    linkedAt: '2026-12-24T13:00:00Z',
    secretField: 'must-not-leak',
  });
  assert.deepEqual(sanitized, {
    username: 'alice_tg',
    phoneVerified: true,
    phoneMasked: '••••1234',
    linkedAt: '2026-12-24T13:00:00Z',
  });
  assert.equal('telegramId' in sanitized, false);
  assert.equal('secretField' in sanitized, false);

  const noPhone = sanitizeTelegramLink({
    telegramId: null,
    username: null,
    phoneVerified: false,
    phoneMasked: null,
    linkedAt: '2026-12-24T13:00:00Z',
  });
  assert.deepEqual(noPhone, {
    username: null,
    phoneVerified: false,
    phoneMasked: null,
    linkedAt: '2026-12-24T13:00:00Z',
  });

  // Invalid shapes rejected cleanly (including raw phone numbers or mismatched verification flags).
  for (const invalid of [
    undefined,
    'bad',
    [],
    { telegramId: '0123', username: 'ok', phoneVerified: false, phoneMasked: null, linkedAt: '2026-12-24T13:00:00Z' },
    { telegramId: '123', username: 'bad user!', phoneVerified: false, phoneMasked: null, linkedAt: '2026-12-24T13:00:00Z' },
    { telegramId: '123', username: 'ok', phoneVerified: true, phoneMasked: '+37369123456', linkedAt: '2026-12-24T13:00:00Z' },
    { telegramId: '123', username: 'ok', phoneVerified: true, phoneMasked: null, linkedAt: '2026-12-24T13:00:00Z' },
    { telegramId: '123', username: 'ok', phoneVerified: false, phoneMasked: '••••1234', linkedAt: '2026-12-24T13:00:00Z' },
    { telegramId: '123', username: 'ok', phoneVerified: false, phoneMasked: null, linkedAt: 'not-a-date' },
  ]) {
    assert.equal(sanitizeTelegramLink(invalid), undefined);
  }
});

test('buildTelegramRequestBody enforces exact backend action schemas', () => {
  assert.deepEqual(buildTelegramRequestBody('status'), { action: 'status' });
  assert.deepEqual(buildTelegramRequestBody('start'), { action: 'start', phoneConsent: false, replace: false });
  assert.deepEqual(buildTelegramRequestBody('start', { phoneConsent: true, replace: true }), {
    action: 'start',
    phoneConsent: true,
    replace: true,
  });
  assert.deepEqual(buildTelegramRequestBody('finish', { code: 'tg_code_123', state: VALID_STATE }), {
    action: 'finish',
    code: 'tg_code_123',
    state: VALID_STATE,
  });
  assert.equal(buildTelegramRequestBody('finish', { code: 'bad code', state: VALID_STATE }), null);
  assert.equal(buildTelegramRequestBody('finish', { code: 'tg_code_123', state: 'short' }), null);
  assert.deepEqual(buildTelegramRequestBody('unlink', { confirm: true }), { action: 'unlink', confirm: true });
  assert.equal(buildTelegramRequestBody('unlink', { confirm: false }), null);
  assert.equal(buildTelegramRequestBody('unlink', {}), null);
  assert.deepEqual(buildTelegramRequestBody('admin-status', { userId: VALID_UUID }), {
    action: 'admin-status',
    userId: VALID_UUID,
  });
  assert.equal(buildTelegramRequestBody('admin-status', { userId: 'not-a-uuid' }), null);
  assert.equal(buildTelegramRequestBody('unknown'), null);
});

test('parseTelegramResponse validates responses and maps all 10 error codes across RU/EN/RO', () => {
  assert.deepEqual(
    parseTelegramResponse('status', 200, { ok: true, enabled: true, link: null }),
    { ok: true, enabled: true, link: null }
  );
  const expiresAt = new Date(Date.now()+300000).toISOString();
  assert.deepEqual(
    parseTelegramResponse('start', 200, { ok: true, authorizationUrl: VALID_AUTH_URL, expiresAt },{origin:ORIGIN}),
    { ok: true, authorizationUrl: VALID_AUTH_URL, expiresAt }
  );
  // Rejects evil redirect URL from server.
  assert.deepEqual(
    parseTelegramResponse('start', 200, { ok: true, authorizationUrl: 'https://evil.example/auth', expiresAt: '2026-12-24T13:05:00Z' }),
    { ok: false, error: 'UNAVAILABLE' }
  );
  // Unknown server error string never leaks raw message.
  assert.deepEqual(
    parseTelegramResponse('status', 500, { ok: false, error: 'POSTGRES_INTERNAL_STACK' }),
    { ok: false, error: 'UNAVAILABLE' }
  );
  assert.equal(normalizeTelegramErrorCode('UNKNOWN', 401), 'UNAUTHORIZED');
  assert.equal(normalizeTelegramErrorCode('UNKNOWN', 429), 'RATE_LIMITED');

  for (const lang of ['ru', 'en', 'ro']) {
    assert.ok(TELEGRAM_COPY[lang].heading.length > 0);
    assert.ok(TELEGRAM_COPY[lang].admin.heading.length > 0);
    for (const code of TELEGRAM_ERROR_CODES) {
      const msg = telegramErrorMessage(code, lang);
      assert.ok(typeof msg === 'string' && msg.length > 8, `Missing ${lang} message for ${code}`);
      assert.doesNotMatch(msg, /POSTGRES|STACK|SQL/i);
    }
  }
});

test('early scrub script and callback extractor scrub URL immediately, consume once, and ignore OAuth/recovery/invites', async () => {
  const scrubSource = await readRepo('js/telegram-callback-scrub.js');

  function runScrub(href) {
    const replaced = [];
    const sandbox = {
      URL,
      Symbol,
      Object,
      location: { href },
      history: {
        state: { keep: 1 },
        replaceState(state, title, nextUrl) {
          replaced.push({ state, title, nextUrl });
          sandbox.location.href = new URL(nextUrl, href).href;
        },
      },
    };
    sandbox.globalThis = sandbox;
    runInNewContext(scrubSource, sandbox, { timeout: 1000 });
    return { sandbox, replaced };
  }

  // Valid Telegram callback: extracted once, URL scrubbed immediately, slot deleted after consumption.
  const okRun = runScrub(
    `https://dragosvsegda.online/account.html?telegram=callback&code=tg_auth_code_99&state=${VALID_STATE}`
  );
  assert.equal(okRun.replaced.length, 1);
  assert.equal(okRun.replaced[0].nextUrl, '/account.html');
  assert.equal(okRun.sandbox.location.href, 'https://dragosvsegda.online/account.html');
  assert.deepEqual({ ...consumeTelegramCallback(okRun.sandbox) }, {
    kind: 'callback',
    code: 'tg_auth_code_99',
    state: VALID_STATE,
  });
  assert.equal(consumeTelegramCallback(okRun.sandbox), null);
  assert.equal(okRun.sandbox[TELEGRAM_CALLBACK_SYMBOL], undefined);

  // Denied callback: discards error_description completely and scrubs URL.
  const deniedRun = runScrub(
    'https://dragosvsegda.online/account.html?telegram=callback&error=access_denied&error_description=sensitive_provider_msg'
  );
  assert.equal(deniedRun.replaced[0].nextUrl, '/account.html');
  assert.deepEqual({ ...consumeTelegramCallback(deniedRun.sandbox) }, { kind: 'denied' });

  // Malformed callback: invalid state does not keep raw params.
  const badRun = runScrub('https://dragosvsegda.online/account.html?telegram=callback&code=abc&state=too_short');
  assert.equal(badRun.replaced[0].nextUrl, '/account.html');
  assert.deepEqual({ ...consumeTelegramCallback(badRun.sandbox) }, { kind: 'invalid' });

  // Non-Telegram URLs (Supabase OAuth, recovery, room invite) are NEVER modified.
  for (const untouched of [
    'https://dragosvsegda.online/account.html?code=supabase-pkce-code',
    'https://dragosvsegda.online/account.html?flow=recovery&code=recovery-code',
    'https://dragosvsegda.online/account.html?from=games#join=xo.' + VALID_UUID + '.000034',
  ]) {
    const res = runScrub(untouched);
    assert.equal(res.replaced.length, 0, `Must not touch ${untouched}`);
    assert.equal(res.sandbox.location.href, untouched);
    assert.equal(consumeTelegramCallback(res.sandbox), null);
  }

  const mixed = runScrub(ORIGIN+'/account.html?telegram=other&telegram=callback&code=abc&state='+VALID_STATE+'#access_token=synthetic');
  assert.equal(mixed.sandbox.location.href,ORIGIN+'/account.html');
  assert.deepEqual({...consumeTelegramCallback(mixed.sandbox)},{kind:'invalid'});

  // Direct fallback helper works identically when early script was not run.
  const directLoc = { href: `https://dragosvsegda.online/account.html?telegram=callback&code=abc&state=${VALID_STATE}` };
  let directClean = null;
  const directHist = { state: null, replaceState(_s, _t, u) { directClean = u; directLoc.href = new URL(u,directLoc.href).href; } };
  assert.deepEqual(extractAndScrubTelegramCallback(directLoc, directHist), {
    kind: 'callback',
    code: 'abc',
    state: VALID_STATE,
  });
  assert.equal(directClean, '/account.html');
});

test('createTelegramClient fails closed with zero network calls when backend is missing and sends exact headers when configured', async () => {
  let fetchCalls = 0;
  const disabledClient = createTelegramClient({
    endpoint: null,
    apiKey: null,
    fetchImpl: () => {
      fetchCalls++;
      throw new Error('Must not call network');
    },
  });
  assert.equal(disabledClient.configured, false);
  assert.deepEqual(await disabledClient.request('status', { token: 'tok' }), {
    ok: false,
    error: 'DISABLED',
    noNetwork: true,
  });
  assert.equal(fetchCalls, 0);

  // resolveTelegramConfig rejects missing or insecure non-loopback endpoints.
  assert.equal(resolveTelegramConfig(null), null);
  assert.equal(resolveTelegramConfig({ supabaseUrl: 'http://example.com', supabaseKey: 'pk' }), null);
  assert.deepEqual(resolveTelegramConfig({ supabaseUrl: 'http://127.0.0.1:54321/', supabaseKey: 'pk_test' }), {
    endpoint: 'http://127.0.0.1:54321/functions/v1/telegram-link',
    apiKey: 'pk_test',
  });

  const captured = [];
  const activeClient = createTelegramClient({
    endpoint: 'http://127.0.0.1:54321/functions/v1/telegram-link',
    apiKey: 'pk_synthetic',
    fetchImpl: async (url, init) => {
      captured.push({ url, init });
      return {
        status: 200,
        async json() {
          return {
            ok: true,
            enabled: true,
            link: {
              telegramId: '555666777',
              username: 'synthetic_user',
              phoneVerified: false,
              phoneMasked: null,
              linkedAt: '2026-12-24T13:00:00Z',
            },
          };
        },
      };
    },
  });
  const res = await activeClient.request('status', { token: 'jwt.payload.sig' });
  assert.equal(res.ok, true);
  assert.equal(res.enabled, true);
  assert.deepEqual(res.link, {
    username: 'synthetic_user',
    phoneVerified: false,
    phoneMasked: null,
    linkedAt: '2026-12-24T13:00:00Z',
  });
  assert.equal('telegramId' in res.link, false);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, 'http://127.0.0.1:54321/functions/v1/telegram-link');
  assert.equal(captured[0].init.method, 'POST');
  assert.equal(captured[0].init.referrerPolicy, 'no-referrer');
  assert.equal(captured[0].init.cache, 'no-store');
  assert.equal(captured[0].init.redirect, 'error');
  assert.equal(captured[0].init.headers.Authorization, 'Bearer jwt.payload.sig');
  assert.equal(captured[0].init.headers.apikey, 'pk_synthetic');
  assert.equal(captured[0].init.headers['Content-Type'], 'application/json');
  assert.equal(captured[0].init.body, JSON.stringify({ action: 'status' }));
});

test('HTML/JS security contracts: scrub precedes external resources, private separation, no innerHTML, no reveal, no Friends/Firebase regressions', async () => {
  const [accountHtml, scrubJs, linkJs, accountTgJs, adminTgJs, friendsHtml, tttOnline] = await Promise.all([
    readRepo('account.html'),
    readRepo('js/telegram-callback-scrub.js'),
    readRepo('js/telegram-link.js'),
    readRepo('js/account-telegram.js'),
    readRepo('js/admin-telegram.js'),
    readRepo('friends.html'),
    readRepo('games/tic-tac-toe-online.js'),
  ]);

  // Early scrub comes after referrer+CSP meta tags and BEFORE Google Fonts and module scripts.
  const cspIdx = accountHtml.indexOf('http-equiv="Content-Security-Policy"');
  const scrubIdx = accountHtml.indexOf('src="js/telegram-callback-scrub.js"');
  const localeIdx = accountHtml.indexOf('src="js/social-locale.js"');
  const fontsIdx = accountHtml.indexOf('fonts.googleapis.com');
  assert.ok(cspIdx > 0 && scrubIdx > cspIdx && scrubIdx < localeIdx && scrubIdx < fontsIdx);

  // Telegram card lives strictly inside #accountPrivateSection, never in guest card or public hero.
  const privateStart = accountHtml.indexOf('id="accountPrivateSection"');
  const tgStart = accountHtml.indexOf('id="accountTelegram"');
  const guestEnd = accountHtml.indexOf('</section>', accountHtml.indexOf('id="guestAccountCard"'));
  assert.ok(privateStart > guestEnd && tgStart > privateStart);

  // No innerHTML or storage persistence of Telegram data in any Telegram module.
  for (const [name, src] of [
    ['js/telegram-callback-scrub.js', scrubJs],
    ['js/telegram-link.js', linkJs],
    ['js/account-telegram.js', accountTgJs],
    ['js/admin-telegram.js', adminTgJs],
  ]) {
    assert.doesNotMatch(src, /\.innerHTML\b/, `${name} must not use innerHTML`);
    assert.doesNotMatch(src, /sessionStorage|localStorage\.setItem/, `${name} must not persist Telegram data in browser storage`);
    assert.doesNotMatch(src, /console\.(?:log|info|warn|error|debug)\s*\(/, `${name} must not log to console`);
  }

  // Admin Telegram module executable code never references telegramId or a reveal button.
  const adminCodeOnly = adminTgJs.replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(adminCodeOnly, /telegramId|reveal|показать номер|show phone/i);

  // Friends page does not expose Telegram identifiers; legacy Firebase X/O remains intact.
  assert.doesNotMatch(friendsHtml, /accountTelegram|telegram-link/);
  assert.match(tttOnline, /Legacy public Firebase 6-digit X\/O rooms/);
});
