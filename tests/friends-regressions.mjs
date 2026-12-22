// node tests/friends-regressions.mjs <built-preview-dir> <chrome-executable>
// Browser regression checks for post-audit remediation findings D-01, D-02, D-03, and D-05.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolatedBrowser } from './browser.mjs';

const [previewDir, browserPath] = process.argv.slice(2);
const origin = 'http://127.0.0.1:8991';

function servePreview(route, sdkBody) {
  const u = new URL(route.request().url());
  if (u.href === 'https://esm.sh/@supabase/supabase-js@2.117.2') {
    return route.fulfill({
      body: sdkBody,
      contentType: 'text/javascript',
      headers: { 'Access-Control-Allow-Origin': '*' },
    });
  }
  if (u.origin === origin) {
    const p = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    try {
      const body = readFileSync(join(previewDir, p));
      const ext = p.endsWith('.js')
        ? 'text/javascript'
        : p.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8';
      return route.fulfill({ body, contentType: ext });
    } catch {
      return route.fulfill({ status: 404, body: 'not found' });
    }
  }
  return route.abort();
}

// 1. D-03: Unconfigured Preview (empty localStorage) must show setup link without uncaught supabaseUrl errors
await isolatedBrowser(browserPath, async page => {
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const strictSdk = `
    export function createClient(url, key) {
      if (!url || !url.trim()) throw new Error('supabaseUrl is required.');
      if (!key || !key.trim()) throw new Error('supabaseKey is required.');
      return {
        auth: {
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          getSession: async () => ({ data: { session: null } }),
        },
      };
    }
  `;
  await page.route('**/*', route => servePreview(route, strictSdk));

  await page.goto(origin + '/account.html');
  await page.locator('#accountStatus a').filter({ hasText: 'Подключить тестовый Supabase' }).waitFor();
  assert.deepEqual(pageErrors, []);

  await page.goto(origin + '/friends.html');
  await page.locator('#friendsGlobalBanner[data-state="setup"]').waitFor();
  assert.equal(await page.locator('#friendsGlobalTitle').textContent(), 'Подключи тестовый Supabase');
  assert.equal(await page.locator('#friendsAccountLink').getAttribute('href'), './');
  assert.equal(await page.locator('#friendsAccountLink').isVisible(), true);
  assert.equal(await page.locator('#friendAlerts').isHidden(), true);
  assert.equal(await page.locator('#userSearchInput').isDisabled(), true);
  assert.equal(await page.locator('#userSearchSubmit').isDisabled(), true);
  assert.deepEqual(pageErrors, []);
});

// 2. D-01, D-02, D-05: Runtime browser checks for inbox single-RPC/PGRST202, room PostgREST auth codes, and mixed/auth UI isolation
await isolatedBrowser(browserPath, async page => {
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  const runtimeSdk = `
    export function createClient() {
      let session = { user: { id: '00000000-0000-4000-8000-000000000001' } };
      window.mode = 'ok';
      return {
        auth: {
          getSession: async () => ({ data: { session: window.mode === 'no_session' ? null : session } }),
          onAuthStateChange(fn) {
            setTimeout(() => fn('INITIAL_SESSION', session), 0);
            return { data: { subscription: { unsubscribe() {} } } };
          },
        },
        async rpc(name, args) {
          if (window.mode === 'blocked') {
            return { data: null, error: { code: 'P0001', message: 'PROFILE_REQUIRED' } };
          }
          if (window.mode === 'mixed_blocked' && name === 'friends_mvp' && args.operation === 'invites') {
            return { data: null, error: { code: 'P0001', message: 'PROFILE_REQUIRED' } };
          }
          if (window.mode === 'jwt_expired') {
            return { data: null, error: { code: 'PGRST301', message: 'JWT expired' } };
          }
          if (window.mode === 'unmigrated_inbox' && name === 'friend_notifications') {
            return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.friend_notifications' } };
          }
          if (name === 'friend_blocks') {
            if (window.mode === 'old_backend') return { data:null,error:{code:'PGRST202'} };
            if (window.mode === 'wrong_peer') return { data:{userId:session.user.id,status:'blocked'},error:null };
            if (window.mode === 'wrong_action') return { data:{userId:args.p_peer,status:'unblocked'},error:null };
            return { data:{items:[],next:null},error:null };
          }
          if (name === 'friends_mvp') {
            const peer = { userId: '00000000-0000-4000-8000-000000000002', username: 'bobby', displayName: 'Bobby', avatar: '🦊' };
            if (args.operation === 'friends') return { data: [peer], error: null };
            if (args.operation === 'search') return { data: [peer], error: null };
            if (args.operation === 'requests') return { data: [], error: null };
            if (args.operation === 'invites') {
              return {
                data: [{
                  id: '00000000-0000-4000-8000-000000000099',
                  user: peer,
                  direction: 'outgoing',
                  createdAt: new Date().toISOString(),
                  expiresAt: new Date(Date.now() + 1800000).toISOString(),
                  gameId: 'games/tic-tac-toe-online.js',
                  status: 'accepted',
                }],
                error: null,
              };
            }
          }
          if (name === 'friend_notification_settings') return {error:{code:'PGRST202'},data:null};
          if (name === 'friend_notifications') {
            window.inboxCalls = (window.inboxCalls || 0) + 1;
            const items = Array.from({ length: 20 }, (_, i) => ({
              id: '00000000-0000-4000-8000-' + String(100 + i).padStart(12, '0'),
              kind: 'friend_request',
              username: 'user_' + i,
              createdAt: new Date().toISOString(),
              read: i > 0,
            }));
            return { data: { unread: args.p_action === 'read' ? 0 : 1, items }, error: null };
          }
          if (name === 'friend_room') {
            return {
              data: {
                roomId: '00000000-0000-4000-8000-000000000777',
                board: ['', '', '', '', '', '', '', '', ''],
                mark: 'X',
                turn: 'X',
                result: null,
                revision: 0,
                expiresAt: new Date(Date.now() + 600000).toISOString(),
              },
              error: null,
            };
          }
          if (name === 'play_friend_move') {
            return { data: null, error: { code: 'PGRST301', message: 'JWT expired' } };
          }
          return { data: [], error: null };
        },
      };
    }
  `;

  await page.addInitScript(()=>Object.defineProperty(navigator,'language',{value:'en-US'}));
  await page.route('**/*', route => servePreview(route, runtimeSdk));
  await page.addInitScript(() =>
    localStorage.setItem(
      'dragosvsegda-preview-config',
      JSON.stringify({ ref: 'udsvbdusippbtoppkteq', key: 'sb_publishable_fixture' })
    )
  );

  await page.goto(origin + '/friends.html');
  await page.locator('#friendsGlobalBanner[data-state="ready"]').waitFor();

  // D-05: 320px overflow check & single RPC call on unread notification click
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('#friendAlerts:not([hidden])').waitFor();
  await page.click('#friendAlerts');
  await page.locator('#friendInboxList li.unread').waitFor();
  await page.click('#friendPreferenceTitle');
  await page.locator('#friendPreferenceStatus').filter({hasText:'No confirmation'}).waitFor();
  assert.ok(await page.isHidden('#friendPreferenceOptions'));
  assert.equal(await page.locator('#friendInboxTitle').textContent(),'Notifications');
  const noOverflow320 = await page.locator('#friendInbox').evaluate(d => d.scrollWidth <= d.clientWidth);
  assert.equal(noOverflow320, true);

  await page.evaluate(() => { window.inboxCalls = 0; });
  await page.locator('#friendInboxList li.unread button').click();
  await page.locator('#friendInbox').waitFor({ state: 'hidden' });
  await page.locator('#friendsGlobalBanner[data-state="ready"]').waitFor();
  assert.equal(await page.evaluate(() => window.inboxCalls), 1);
  await page.click('[data-friends-filter="all"]');

  // D-05: Staged rollout where friend_notifications is missing (PGRST202) hides the button cleanly
  await page.evaluate(() => { window.mode = 'unmigrated_inbox'; });
  await page.click('#friendsRefresh');
  await page.waitForTimeout(100);
  const stagedBtn = await page.evaluate(() => {
    const b = document.getElementById('friendAlerts');
    return { hidden: b.hidden, ariaLabel: b.getAttribute('aria-label') };
  });
  assert.deepEqual(stagedBtn, { hidden: true, ariaLabel: null });

  // A blocked list must fail closed on the previous schema. Never report a
  // successful write on a mismatched acknowledgment, even if ok=true.
  await page.evaluate(() => { window.mode = 'old_backend'; });
  await page.click('#friendBlocksOpen');
  await page.locator('#friendBlocksStatus').filter({hasText:'No confirmation'}).waitFor();
  assert.equal(await page.locator('#friendBlocksList').textContent(),'');
  await page.click('#friendBlocksClose');
  await page.locator('#friendsList button').filter({hasText:'Profile'}).first().click();
  for (const mode of ['old_backend','wrong_peer','wrong_action']) {
    await page.evaluate(m=>{window.mode=m;},mode);
    await page.click('#profileBlockButton');
    await page.locator('#profileBlockButton').filter({hasText:'Confirm block'}).waitFor();
    await page.click('#profileBlockButton');
    await page.locator('#profileDialogStatus').filter({hasText:'No confirmation'}).waitFor();
    assert.ok(await page.isVisible('#friendProfileDialog'));
    assert.equal(await page.locator('#friendBlocksResult').textContent(),'');
    assert.equal(await page.locator('#countFriends').textContent(),'1');
  }
  await page.click('#profileDialogCloseBtn');
  await page.evaluate(() => { window.mode='blocked'; });
  await page.click('#friendBlocksOpen');
  await page.locator('#friendsGlobalBanner[data-state="auth"]').waitFor();
  assert.ok(await page.isHidden('#friendBlocksDialog'));
  assert.ok(await page.isHidden('#friendBlocksOpen'));
  assert.equal(await page.locator('#friendBlocksList').textContent(),'');
  assert.equal(await page.locator('#friendBlocksStatus').textContent(),'');
  console.log('PASS block permissions: unconfigured RPC, peer/action mismatch, profile denial, EN at 320px');

  // D-02: PostgREST PGRST301 on play_friend_move reports unavailable room / check login
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.evaluate(() => { window.mode = 'ok'; });
  await page.click('#friendsRefresh');
  await page.locator('#friendsGlobalBanner[data-state="ready"]').waitFor();
  await page.fill('#userSearchInput', 'bobby');
  await page.click('#userSearchSubmit');
  await page.locator('#userSearchResults .friends-card').waitFor();

  await page.locator('#outgoingGameInvites button', { hasText: 'Open match' }).click();
  await page.locator('#friendRoomStatus', { hasText: 'Your turn.' }).waitFor();
  await page.click('#friendRoomBoard [data-cell="0"]');
  await page.locator('#friendRoomStatus', {
    hasText: 'Match unavailable. Check the invitation and sign-in.',
  }).waitFor();
  await page.click('#friendRoomClose');

  // D-01: Mixed fulfilled + PROFILE_REQUIRED refresh closes open room, wipes stale cards/search, disables controls
  await page.locator('#outgoingGameInvites button', { hasText: 'Open match' }).click();
  await page.locator('#friendRoomStatus', { hasText: 'Your turn.' }).waitFor();
  await page.evaluate(() => {
    window.mode = 'mixed_blocked';
    document.getElementById('friendsRefresh').click();
  });
  await page.locator('#friendsGlobalBanner[data-state="auth"]').waitFor();
  const afterMixedBlocked = await page.evaluate(() => ({
    roomOpen: document.getElementById('friendRoom').open,
    friendsCards: document.querySelectorAll('#friendsList .friends-card').length,
    searchCards: document.querySelectorAll('#userSearchResults .friends-card').length,
    searchInputDisabled: document.getElementById('userSearchInput').disabled,
    searchSubmitDisabled: document.getElementById('userSearchSubmit').disabled,
    refreshDisabled: document.getElementById('friendsRefresh').disabled,
  }));
  assert.deepEqual(afterMixedBlocked, {
    roomOpen: false,
    friendsCards: 0,
    searchCards: 0,
    searchInputDisabled: true,
    searchSubmitDisabled: true,
    refreshDisabled: false,
  });

  // D-01: PGRST301 (AUTH_REQUIRED) also keeps UI isolated and room closed
  await page.evaluate(() => {
    window.mode = 'jwt_expired';
    document.getElementById('friendsRefresh').click();
  });
  await page.locator('#friendsGlobalTitle', { hasText: /Требуется вход в аккаунт|Sign-in required/ }).waitFor();
  assert.equal(await page.locator('#userSearchInput').isDisabled(), true);
  assert.equal(await page.locator('#userSearchSubmit').isDisabled(), true);
  assert.deepEqual(pageErrors, []);
});

console.log('PASS Friends browser regressions (D-01 auth/mixed isolation, D-02 PostgREST room codes, D-03 unconfigured Preview, D-05 inbox rollout & single-RPC)');
