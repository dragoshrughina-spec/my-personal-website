// node tests/invite-ux-v424.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// Verifies DRAGOSVSEGDA 4.2.4 frontend/UX fixes on isolated PGlite + Multiplayer Preview:
// 1. Two simultaneous Battleship invites -> notification opens exact room (?room=<uuid>) with explicit Accept;
//    general lobby remains separate; invalid room IDs are handled safely.
// 2. Incoming X/O invite appears in already-open Friends without F5; active X/O match restores after F5
//    preserving board/turn and without creating a new room; resume bar works after manual close.
// 3. Battleship 10x10 (20 decks) draft survives F5 before Ready and clears on Ready or accepting another room.
// 4. Zero RU/EN mixing in EN locale and clean 320px/390px/1280px layout with all external requests blocked.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPreview } from '../preview/multiplayer.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview = await startPreview({ engine: process.argv[2], port: 0 });
const { origin, invitations } = preview;
let browser;
const problems = [];
const pages = [];

const idle = p => p.locator('#battleshipGame:not([aria-busy=true])').waitFor();
const roomId = p => new URL(p.url()).searchParams.get('room');
const square = (board, i) => '#' + board + ' [data-cell="' + i + '"]';

async function checkViewportFit(page, rootSelector = 'main') {
  const result = await page.evaluate(sel => {
    const root = document.querySelector(sel);
    const overflow = document.documentElement.scrollWidth - innerWidth;
    const clipped = [...(root ? root.querySelectorAll('button, select, input, .sea-grid') : [])].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1);
    }).length;
    return { overflow, clipped };
  }, rootSelector);
  assert.equal(result.overflow, 0, 'Horizontal overflow on ' + page.url());
  assert.equal(result.clipped, 0, 'Clipped controls on ' + page.url());
}

async function assertNoCyrillicInMain(page) {
  const text = await page.evaluate(() => {
    const main = document.querySelector('main');
    const nav = document.querySelector('header.site-navigation');
    const footer = document.querySelector('footer');
    const room = document.querySelector('#friendRoom');
    return [nav, main, footer, room?.open ? room : null].filter(Boolean).map(el => el.innerText).join('\n');
  });
  assert.doesNotMatch(text, /[А-Яа-яЁё]/, 'Unexpected Cyrillic in EN UI on ' + page.url() + ': ' + text.slice(0, 300));
}

async function login(user, width, height, locale) {
  const context = await browser.newContext({
    locale,
    viewport: { width, height },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(15000);
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    problems.push('Blocked external request: ' + route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  pages.push(page);
  page.on('pageerror', err => problems.push('pageerror: ' + err.message));
  page.on('response', res => {
    if (res.status() >= 400) problems.push(res.status() + ' ' + new URL(res.url()).pathname);
  });
  await page.goto(origin);
  await page.fill('input[name=code]', invitations[user]);
  await page.click('form button');
  await page.locator('#friendsGlobalBanner').filter({ hasText: /Раздел друзей готов|Friends ready/ }).waitFor();
  return page;
}

async function clickSea(page, selector) {
  await idle(page);
  await page.click(selector);
  await idle(page);
}

try {
  browser = await chromium.launch({ headless: true, executablePath: process.argv[3] });
  const alice = await login('alice', 1280, 844, 'ru-RU');
  const bobby = await login('bobby', 390, 844, 'en-US');
  const carol = await login('carol', 320, 568, 'ru-RU');

  await checkViewportFit(alice);
  await checkViewportFit(bobby);
  await checkViewportFit(carol);
  await assertNoCyrillicInMain(bobby);

  // Establish friendships: alice <-> bobby and carol <-> bobby.
  for (const sender of [alice, carol]) {
    await sender.fill('#userSearchInput', '@bobby');
    await sender.click('#userSearchSubmit');
    await sender.locator('#userSearchResults button').filter({ hasText: 'Добавить' }).first().click();
    await sender.locator('#outgoingRequestsList').filter({ hasText: '@bobby' }).waitFor();
  }
  await bobby.reload();
  await bobby.locator('#friendsGlobalBanner').filter({ hasText: 'Friends ready' }).waitFor();
  for (let i = 0; i < 2; i++) {
    await bobby.locator('#incomingRequestsList button').filter({ hasText: 'Accept' }).first().click();
    await bobby.waitForTimeout(250);
  }
  await bobby.locator('#friendsList').filter({ hasText: '@alice' }).waitFor();
  await bobby.locator('#friendsList').filter({ hasText: '@carol' }).waitFor();

  // 1. Two simultaneous Battleship invitations (alice first, carol second -> carol is newer in lobby).
  for (const [page, label] of [[alice, 'alice'], [carol, 'carol']]) {
    await page.goto(origin + '/battleship.html');
    await page.waitForSelector('#lobby');
    await checkViewportFit(page);
    await page.selectOption('#peer', { label: /@bobby/ });
    await clickSea(page, '#invite');
    await page.locator('#phase').filter({ hasText: 'Приглашение отправлено' }).waitFor();
    assert.ok(roomId(page), 'Expected room UUID for ' + label);
  }
  const roomAlice = roomId(alice);
  const roomCarol = roomId(carol);
  assert.notEqual(roomAlice, roomCarol);

  // Bobby checks Friends (EN, 390px): per-room Battleship links + separate general list link.
  await bobby.click('#friendsRefresh');
  await bobby.locator('#battleshipInvitesList').waitFor();
  const aliceHref = await bobby.locator('#battleshipInvitesList a[href*="' + roomAlice + '"]').getAttribute('href');
  const carolHref = await bobby.locator('#battleshipInvitesList a[href*="' + roomCarol + '"]').getAttribute('href');
  assert.equal(aliceHref, 'battleship.html?room=' + roomAlice);
  assert.equal(carolHref, 'battleship.html?room=' + roomCarol);
  assert.equal(await bobby.locator('#battleshipInvites > a').getAttribute('href'), 'battleship.html');

  // Notification bell routes directly to Alice's exact room (not Carol's newer room, not general lobby) with explicit Accept.
  await bobby.click('#friendAlerts');
  await bobby.locator('#friendInboxList button').filter({ hasText: '@alice' }).first().click();
  await bobby.waitForSelector('#accept');
  assert.equal(roomId(bobby), roomAlice);
  assert.equal(await bobby.textContent('#opponent'), '@alice');
  await assertNoCyrillicInMain(bobby);
  await checkViewportFit(bobby);

  // Invalid room link is handled safely without breaking or auto-opening a room.
  await bobby.goto(origin + '/battleship.html?room=not-a-valid-uuid');
  await bobby.waitForSelector('#lobby');
  assert.equal(roomId(bobby), null);
  await bobby.locator('#seaNotice').filter({ hasText: /Invalid room ID/ }).waitFor();
  assert.equal(await bobby.locator('#seaCreateCodeSoon').isDisabled(), true);
  assert.equal(await bobby.locator('#seaJoinCodeSoon').isDisabled(), true);

  // 3. Battleship 10x10 (20 decks) draft survives F5 before Ready and clears on accepting another room / Ready.
  await bobby.goto(origin + '/battleship.html?room=' + roomAlice);
  await clickSea(bobby, '#accept');
  await bobby.waitForSelector('#placement');
  for (const cell of [0, 5, 20, 24, 27, 40, 43, 45, 47, 49]) {
    await clickSea(bobby, square('own', cell));
  }
  assert.equal(await bobby.locator('#own .ship').count(), 20);
  await bobby.reload();
  await bobby.waitForSelector('#placement');
  assert.equal(await bobby.locator('#own .ship').count(), 20);
  assert.equal(await bobby.locator('#ready').isEnabled(), true);
  await bobby.locator('#seaNotice').filter({ hasText: /Placement draft restored/ }).waitFor();

  // Accepting Carol's room clears Alice's unsaved draft and starts clean.
  await bobby.goto(origin + '/battleship.html?room=' + roomCarol);
  await clickSea(bobby, '#accept');
  await bobby.waitForSelector('#placement');
  assert.equal(await bobby.locator('#own .ship').count(), 0);
  await clickSea(bobby, '#auto');
  assert.equal(await bobby.locator('#own .ship').count(), 20);
  await clickSea(bobby, '#ready');
  assert.equal(await bobby.evaluate(() => sessionStorage.getItem('dragos.battleship.draft.v1')), null);

  // 2. Incoming X/O invite appears in already-open Friends without F5 + active match restores after F5.
  await bobby.goto(origin + '/friends.html');
  await bobby.locator('#friendsGlobalBanner').filter({ hasText: 'Friends ready' }).waitFor();
  await alice.goto(origin + '/friends.html');
  await alice.locator('#friendsGlobalBanner').filter({ hasText: 'Раздел друзей готов' }).waitFor();
  await alice.selectOption('#inviteFriendSelect', { label: /@bobby/ });
  await alice.click('#quickGameInviteSubmit');
  await alice.locator('#outgoingGameInvites').filter({ hasText: '@bobby' }).waitFor();

  // Wait for Bobby's already-open Friends tab to sync WITHOUT reloading (well under 76s).
  await bobby.locator('#incomingGameInvites').filter({ hasText: '@alice' }).waitFor({ timeout: 14000 });
  await bobby.locator('#incomingGameInvites button').filter({ hasText: 'Accept' }).click();
  await bobby.locator('#friendRoom[open]').waitFor();
  await bobby.locator('#friendRoomStatus').filter({ hasText: 'Opponent’s turn.' }).waitFor();
  await assertNoCyrillicInMain(bobby);

  // Alice opens match and plays center cell (X).
  await alice.click('#friendsRefresh');
  await alice.locator('#outgoingGameInvites button').filter({ hasText: 'Open match' }).or(
    alice.locator('#outgoingGameInvites button').filter({ hasText: 'Открыть партию' })
  ).first().click();
  await alice.locator('#friendRoomStatus').filter({ hasText: 'Твой ход.' }).waitFor();
  await alice.click('#friendRoomBoard [data-cell="4"]');
  await alice.locator('#friendRoomBoard [data-cell="4"][data-value="X"]').waitFor();

  // Bobby reloads (F5) mid-match: match restores automatically with X in cell 4 and Bobby's turn, no new room.
  await bobby.reload();
  await bobby.locator('#friendRoom[open]').waitFor();
  await bobby.locator('#friendRoomBoard [data-cell="4"][data-value="X"]').waitFor();
  await bobby.locator('#friendRoomStatus').filter({ hasText: 'Your turn.' }).waitFor();
  await assertNoCyrillicInMain(bobby);

  // Bobby closes modal -> Resume match bar stays available and reopens the same room.
  await bobby.click('#friendRoomClose');
  await bobby.locator('#friendsResumeMatch').filter({ hasText: 'Resume match' }).waitFor();
  await checkViewportFit(bobby);
  await bobby.locator('#friendsResumeMatch button').first().click();
  await bobby.locator('#friendRoomBoard [data-cell="4"][data-value="X"]').waitFor();
  await bobby.click('#friendRoomBoard [data-cell="0"]');
  await bobby.locator('#friendRoomBoard [data-cell="0"][data-value="O"]').waitFor();

  assert.deepEqual(problems, []);
  console.log('PASS v4.2.4 invite UX: 2 Battleship invites + exact room, invalid room guard, 20-deck draft F5/clear, X/O live sync without F5, X/O F5 restore + resume bar, RU/EN & 320/390/1280px');
} catch (error) {
  console.error('Problems:', problems);
  throw error;
} finally {
  await browser?.close();
  await preview.close();
}
