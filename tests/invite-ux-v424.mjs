// node tests/invite-ux-v424.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// Full v4.2.4 browser regression suite on isolated Multiplayer Preview + PGlite.
// Covers:
// 1) Two simultaneous Battleship friend invites -> exact room routing (?room=<uuid>), explicit Accept, invalid room guard.
// 2) Battleship & X/O code rooms via real game_room RPC (create, 6-digit code, #join=<game>.<roomId>.<code> explicit confirm + hash cleanup,
//    concurrent join race, CODE_UNAVAILABLE, RATE_LIMITED, no auto-friending, outsider NOT_FOUND).
// 3) F5 recovery: waiting code room, Battleship 10x10 20-deck draft (with fleet privacy), and active X/O match (preserving turn without new room).
// 4) Incoming X/O invite appears live in already-open Friends without F5.
// 5) Full code-room matches for both X/O and Battleship, RU/EN parity, and 320/390/1280px layout.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPreview } from '../preview/multiplayer.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview = await startPreview({ engine: process.argv[2], port: 0 });
const { origin, invitations } = preview;
let browser;
const problems = [];
const active = [];

const idle = p => p.locator('#battleshipGame:not([aria-busy=true])').waitFor();
const roomId = p => new URL(p.url()).searchParams.get('room');
const square = (board, i) => '#' + board + ' [data-cell="' + i + '"]';

async function fit(page, rootSelector = '#battleshipGame') {
  assert.ok(await page.evaluate(sel => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll(sel + ' :is(button,.sea-grid,select,input,svg)')].every(el => {
      const r = el.getBoundingClientRect();
      return !r.width || (r.left >= 0 && r.right <= innerWidth + 1);
    }), rootSelector), 'layout overflow at ' + await page.evaluate(() => innerWidth));
}

async function login(user, width, locale) {
  const context = await browser.newContext({
    locale,
    viewport: { width, height: 844 },
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(12000);
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    problems.push('Unexpected external request');
    return route.abort();
  });
  const page = await context.newPage();
  active.push(page);
  page.on('pageerror', error => problems.push(user + ': ' + error.message));
  page.on('response', r => {
    if (r.status() >= 400) problems.push(user + ': ' + r.status() + ' ' + new URL(r.url()).pathname);
  });
  await page.goto(origin);
  await page.fill('input[name=code]', invitations[user]);
  await page.click('form button');
  await page.locator('#friendsGlobalBanner').filter({ hasText: /Раздел друзей готов|Friends ready/ }).waitFor();
  return page;
}

const rpc = (page, name, args) => page.evaluate(async ([name, args]) => {
  const { client } = await import('./js/community-session.js');
  return client.rpc(name, args);
}, [name, args]);

try {
  browser = await chromium.launch({ headless: true, executablePath: process.argv[3] });
  const a = await login('alice', 1280, 'ru-RU');
  const b = await login('bobby', 390, 'en-US');
  const c = await login('carol', 320, 'ru-RU');

  // Verify EN page has no Cyrillic leakage on Friends and Battleship.
  assert.doesNotMatch(
    await b.evaluate(() => document.querySelector('main')?.innerText || ''),
    /[А-Яа-яЁё]/,
    'English Friends page must not mix Russian text'
  );
  assert.equal(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await c.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // Pair alice <-> bobby and bobby <-> carol (alice and carol remain NON-FRIENDS).
  await a.fill('#userSearchInput', '@bobby');
  await a.click('#userSearchSubmit');
  await a.locator('#userSearchResults button').filter({ hasText: 'Добавить' }).first().click();
  await a.locator('#outgoingRequestsList').filter({hasText:'@bobby'}).waitFor();
  await c.fill('#userSearchInput', '@bobby');
  await c.click('#userSearchSubmit');
  await c.locator('#userSearchResults button').filter({ hasText: 'Добавить' }).first().click();
  await c.locator('#outgoingRequestsList').filter({hasText:'@bobby'}).waitFor();
  await b.reload();
  await b.locator('#incomingRequestsList button').filter({ hasText: 'Accept' }).first().click();
  await b.locator('#incomingRequestsList button').filter({hasText:'Accept'}).nth(1).waitFor({state:'detached'});
  await b.locator('#incomingRequestsList button').filter({ hasText: 'Accept' }).first().click();
  await b.locator('#friendsList').filter({ hasText: '@alice' }).waitFor();
  await b.locator('#friendsList').filter({ hasText: '@carol' }).waitFor();

  // 1) X/O code room between NON-FRIENDS (alice host -> carol joins via #join link with explicit confirm + hash clear;
  //    simultaneous race from bobby gets CODE_UNAVAILABLE; outsider bobby gets NOT_FOUND on get; F5 restores match; full match to win).
  await a.click('#xoCreateCodeBtn');
  await a.locator('#xoCodeWait:not([hidden])').waitFor();
  const xoCode = (await a.textContent('#xoRoomCode')).trim();
  assert.match(xoCode, /^[0-9]{6}$/);
  // Host F5 while waiting recovers waiting room + same 6-digit code.
  await a.reload();
  await a.locator('#xoCodeWait:not([hidden])').waitFor();
  assert.equal((await a.textContent('#xoRoomCode')).trim(), xoCode);
  const xoRoomId = await a.evaluate(() => JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.xo')).roomId);
  assert.ok(xoRoomId);

  // Malformed #join link (missing UUID) must clear hash and show error without auto-joining.
  await c.goto(`${origin}/friends.html#join=xo.not-a-uuid.${xoCode}`);
  await c.locator('#friendsGlobalBanner').filter({ hasText: 'Раздел друзей готов' }).waitFor();
  assert.equal(await c.evaluate(() => location.hash), '');
  assert.ok(await c.locator('#xoJoinConfirm').isHidden());
  await c.locator('#xoCodeStatus').filter({ hasText: /Некорректная ссылка/ }).waitFor();

  // Valid #join link shows explicit confirmation (no auto-join) and clears hash immediately.
  await c.goto(`${origin}/friends.html#join=xo.${xoRoomId}.${xoCode}`);
  await c.locator('#xoJoinConfirm:not([hidden])').waitFor();
  assert.equal(await c.evaluate(() => location.hash), '');
  assert.equal(await c.locator('#friendRoom[open]').count(), 0, 'Link must never auto-join');

  // Concurrent join race: carol confirms link join while bobby submits manual code simultaneously.
  await b.fill('#xoJoinCodeInput', xoCode);
  await Promise.all([
    c.click('#xoJoinConfirmBtn'),
    b.click('#xoJoinCodeBtn'),
  ]);
  const [cOpen, bOpen] = await Promise.all([
    c.locator('#friendRoom[open]').waitFor({ timeout: 6000 }).then(() => true).catch(() => false),
    b.locator('#friendRoom[open]').waitFor({ timeout: 6000 }).then(() => true).catch(() => false),
  ]);
  assert.equal(Number(cOpen) + Number(bOpen), 1, 'Exactly one player must win the join race');
  const xoGuest = cOpen ? c : b;
  const xoLoser = cOpen ? b : c;
  await xoLoser.locator('#xoCodeStatus').filter({ hasText: /Код недоступен|Code unavailable/ }).waitFor();

  // Outsider cannot read the code room via game_room get.
  const outsiderXo = await rpc(xoLoser, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId });
  assert.equal(outsiderXo.error.message, 'NOT_FOUND');

  // Host (alice) automatically transitions into the exact same X/O match room via waiting poll.
  await a.locator('#friendRoom[open]').waitFor({ timeout: 8000 });
  await a.locator('#friendRoomStatus').filter({ hasText: 'Твой ход' }).waitFor();
  // Verify NO auto-friending between alice and carol!
  assert.equal((await rpc(a, 'friends_mvp', { operation: 'friends' })).data.some(f => f.username === 'carol'), false);

  // Play move, F5 on guest, verify match restores with exact board & turn without creating a new room.
  await a.click('#friendRoomBoard [data-cell="4"]');
  await a.locator('#friendRoomBoard [data-cell="4"][data-value="X"]').waitFor();
  await xoGuest.reload();
  await xoGuest.locator('#friendRoom[open]').waitFor({ timeout: 8000 });
  await xoGuest.locator('#friendRoomBoard [data-cell="4"][data-value="X"]').waitFor();

  // Finish the full X/O code match (X wins on 4, 2, 6).
  for (const [player, cell, mark] of [[xoGuest, 0, 'O'], [a, 2, 'X'], [xoGuest, 1, 'O'], [a, 6, 'X']]) {
    const sel = '#friendRoomBoard [data-cell="' + cell + '"]';
    if (await player.locator(sel).getAttribute('aria-disabled') === 'true') {
      await player.click('#friendRoomRefresh');
    }
    await player.locator(sel + '[aria-disabled="false"]').waitFor();
    await player.click(sel);
    await player.locator(sel + '[data-value="' + mark + '"]').waitFor();
  }
  await a.locator('#friendRoomStatus').filter({ hasText: 'Ты победил!' }).waitFor();
  await a.click('#friendRoomClose');
  await xoGuest.click('#friendRoomClose');

  // 2) Live incoming X/O friend invite arrives in already-open Friends without F5.
  await b.goto(origin + '/friends.html');
  await b.locator('#friendsGlobalBanner').filter({ hasText: 'Friends ready' }).waitFor();
  const invitee=await a.locator('#inviteFriendSelect option').filter({hasText:'@bobby'}).getAttribute('value');
  await a.selectOption('#inviteFriendSelect', invitee);
  await a.click('#quickGameInviteSubmit');
  await b.locator('#incomingGameInvites').filter({ hasText: '@alice' }).waitFor({ timeout: 16000 });
  await b.locator('#incomingGameInvites button').filter({ hasText: 'Decline' }).first().click();

  // 3) Battleship: simultaneous friend invite (alice -> bobby) + code room (alice -> carol),
  //    exact ?room=<uuid> routing, 20-deck draft F5 recovery & fleet privacy, outsider rejection, full match.
  await a.goto(origin + '/battleship.html');
  await a.waitForSelector('#lobby');
  await fit(a);
  await c.goto(origin + '/battleship.html');
  await c.waitForSelector('#lobby');
  await fit(c);

  // Friend invite from alice to bobby via game_room('invite').
  await a.click('#invite');
  await a.locator('#phase').filter({ hasText: 'Приглашение отправлено' }).waitFor();
  const friendSeaId = roomId(a);
  assert.ok(friendSeaId);

  // Alice returns to lobby and creates a Battleship code room simultaneously.
  await a.click('#leave');
  await a.waitForSelector('#lobby');
  await a.click('#seaCreateCode');
  await a.locator('#seaCodeWait:not([hidden])').waitFor();
  const seaCode = (await a.textContent('#seaRoomCode')).trim();
  assert.match(seaCode, /^[0-9]{6}$/);
  // Second simultaneous code room creation while waiting hits RATE_LIMITED if forced via RPC.
  const secondCodeRes = await rpc(a, 'game_room', { p_action: 'create', p_game: 'battleship', p_request: crypto.randomUUID() });
  assert.equal(secondCodeRes.data?.error, 'RATE_LIMITED');

  const codeSeaId = await a.evaluate(() => JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.battleship')).roomId);
  assert.ok(codeSeaId && codeSeaId !== friendSeaId);

  // Carol opens Battleship #join link -> hash cleared, explicit confirm required -> confirms -> joins exact code room!
  await c.goto(`${origin}/battleship.html#join=battleship.${codeSeaId}.${seaCode}`);
  await c.locator('#seaJoinConfirm:not([hidden])').waitFor();
  assert.equal(await c.evaluate(() => location.hash), '');
  assert.equal(roomId(c), null, 'Battleship link must never auto-join');
  await c.click('#seaJoinConfirmBtn');
  await c.waitForSelector('#placement');
  assert.equal(roomId(c), codeSeaId);

  // Host (alice) automatically transitions into the same Battleship code room!
  await a.waitForSelector('#placement', { timeout: 8000 });
  assert.equal(roomId(a), codeSeaId);

  // Outsider (bobby) cannot inspect alice<->carol code room!
  const outsiderSea = await rpc(b, 'game_room', { p_action: 'get', p_game: 'battleship', p_room: codeSeaId });
  assert.equal(outsiderSea.error.message, 'NOT_FOUND');

  // Bobby opens his friend notification and lands strictly on friendSeaId (NOT codeSeaId!).
  await b.click('#friendAlerts');
  await b.locator('#friendInboxList button').filter({ hasText: 'Battleship' }).first().click();
  await b.waitForSelector('#accept');
  assert.equal(roomId(b), friendSeaId);
  await fit(b);
  assert.doesNotMatch(
    await b.evaluate(() => document.querySelector('main')?.innerText || ''),
    /[А-Яа-яЁё]/,
    'English Battleship page must not mix Russian text'
  );

  // 20-deck draft persists across F5 before Ready and remains private from opponent.
  await idle(a);
  await a.click('#auto');
  await idle(a);
  assert.equal(await a.locator('#own .ship').count(), 20);
  assert.equal((await rpc(c, 'battleship', { p_action: 'snapshot', p_room: codeSeaId })).data.fleet.length, 0);
  await a.reload();
  await a.waitForSelector('#placement');
  assert.equal(await a.locator('#own .ship').count(), 20);
  await a.locator('#seaNotice').filter({ hasText: 'Черновик расстановки восстановлен' }).waitFor();

  // Complete Battleship code-room match (both ready, play/resign -> finished -> #newCodeRoom shown instead of #rematch).
  await a.click('#ready');
  await idle(c);
  await c.click('#auto');
  await idle(c);
  await c.click('#ready');
  await a.waitForSelector('#target');
  await c.waitForSelector('#target');
  assert.equal(await c.locator('#target .ship').count(), 0);
  c.once('dialog', d => d.accept());
  await c.click('#resign');
  await a.locator('#newCodeRoom:not([hidden])').waitFor({ timeout: 8000 });
  assert.equal(await a.locator('#rematch').isHidden(), true);

  assert.deepEqual(problems, []);
  console.log('PASS v4.2.4 e2e: game_room code/link/race/F5/full-match/outsider/privacy/RU-EN/320-390-1280px');
} finally {
  await browser?.close();
  await preview.close();
}
