// node tests/invite-ux-v424.mjs ABSOLUTE_PGLITE_PATH CHROMIUM_EXECUTABLE
// Full v4.2.4 browser regression suite on isolated Multiplayer Preview + PGlite.
// Covers:
// 1) Concurrent friend and code Battleship rooms, exact inbox route and explicit Accept prompt.
// 2) Battleship & X/O code rooms via real game_room RPC (create, 6-digit code, #join=<game>.<roomId>.<code> explicit confirm + hash cleanup,
//    concurrent join race, CODE_UNAVAILABLE, RATE_LIMITED, no auto-friending, outsider NOT_FOUND).
// 3) F5 recovery: waiting code room, Battleship 10x10 20-deck draft (with fleet privacy), and active X/O match (preserving turn without new room).
// 4) Incoming X/O invite appears live in already-open Friends without F5.
// 5) X/O win, Battleship surrender, RU/EN and 320/390/1280px. The 20-hit game is in rooms-e2e-v424.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startPreview } from '../preview/multiplayer.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const preview = await startPreview({ engine: process.argv[2], port: 0 });
const { origin, invitations } = preview;
let browser;
const problems = [];

const idle = p => p.locator('#battleshipGame:not([aria-busy=true])').waitFor();
const roomId = p => new URL(p.url()).searchParams.get('room');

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
  assert.ok((await a.textContent('#xoRoomCode')).trim() === xoCode);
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
  assert.equal(new URL(c.url()).pathname, '/friends.html', 'Link must never auto-join');
  const waitingXo = await rpc(a, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId });
  assert.equal(waitingXo.data?.status, 'waiting');
  const unconfirmedXo = await rpc(c, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId });
  assert.equal(unconfirmedXo.error?.message, 'NOT_FOUND');

  // Concurrent join race: Carol confirms link join while Bobby submits manual code simultaneously.
  await b.fill('#xoJoinCodeInput', xoCode);
  await Promise.all([c.click('#xoJoinConfirmBtn'), b.click('#xoJoinCodeBtn')]);
  const matchUrl = origin + '/tic-tac-toe.html?room=' + xoRoomId;
  const wonAdmission = p => p.waitForURL(matchUrl, { timeout: 12000 }).then(() => true).catch(() => false);
  const [cOpen, bOpen] = await Promise.all([wonAdmission(c), wonAdmission(b)]);
  assert.equal(Number(cOpen) + Number(bOpen), 1, 'Exactly one player must win the join race');
  const xoGuest = cOpen ? c : b;
  const xoLoser = cOpen ? b : c;
  assert.equal(new URL(xoLoser.url()).pathname, '/friends.html');
  await xoLoser.locator('#xoCodeStatus').filter({ hasText: /Код недоступен|Code unavailable/ }).waitFor();

  // Outsider cannot read the code room via RPC or open the winner's game URL.
  const outsiderXo = await rpc(xoLoser, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId });
  assert.equal(outsiderXo.error?.message, 'NOT_FOUND');
  await xoLoser.goto(matchUrl);
  await xoLoser.locator('#netInfo').filter({ hasText: /не найдена|недоступ|not found|unavailable/i }).waitFor();
  assert.equal(await xoLoser.locator('#netBoard button:enabled').count(), 0, 'Outsider must not gain a playable board');
  await xoLoser.goto(origin + '/friends.html');

  // Host automatically enters the exact same canonical X/O match via the waiting poll.
  await a.waitForURL(matchUrl, { timeout: 12000 });
  await a.locator('#netBoard button:enabled').first().waitFor();
  await xoGuest.locator('#netBoard button').first().waitFor();
  assert.equal((await rpc(a, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId })).data.status, 'playing');
  await fit(a, '#netPanel'); await fit(xoGuest, '#netPanel');
  // Joining the code did not grant an automatic friendship between Alice and Carol.
  assert.equal((await rpc(a, 'friends_mvp', { operation: 'friends' })).data.some(f => f.username === 'carol'), false);

  const xoCell = (player, i) => player.locator('#netBoard button').nth(i);
  await xoCell(a, 4).click();
  await a.waitForSelector('#netBoard button.x');
  await xoGuest.reload();
  assert.equal(xoGuest.url(), matchUrl);
  await xoGuest.locator('#netBoard button.x').waitFor();
  assert.match(await xoCell(xoGuest, 4).getAttribute('class'), /\bx\b/);
  await xoGuest.locator('#netStatus').filter({ hasText: /Твой ход|Your turn/i }).waitFor();
  await a.locator('#netStatus').filter({ hasText: /Ход соперника/ }).waitFor();
  assert.equal(await a.locator('#netBoard button:enabled').count(), 0);
  assert.equal((await rpc(a, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId })).data.status, 'playing');

  // Finish the entire game. Both views must converge after every real move.
  for (const [player, i, mark] of [[xoGuest, 0, 'o'], [a, 2, 'x'], [xoGuest, 1, 'o'], [a, 6, 'x']]) {
    await xoCell(player, i).click();
    for (const viewer of [a, xoGuest]) {
      await viewer.waitForFunction(([idx, cls]) => document.querySelectorAll('#netBoard button')[idx]?.classList.contains(cls), [i, mark]);
    }
  }
  await a.locator('#netStatus').filter({ hasText: 'Ты победил!' }).waitFor();
  await xoGuest.locator('#netStatus').filter({ hasText: /Соперник победил|Opponent won/ }).waitFor();
  assert.equal((await rpc(a, 'game_room', { p_action: 'get', p_game: 'xo', p_room: xoRoomId })).data.status, 'finished');
  // New round creates a distinct waiting code room, never grants access to the previous opponent.
  await a.click('#netAgain');
  await a.locator('#copyRoomLink').waitFor();
  const newXo = await a.evaluate(() => JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.xo')).roomId);
  assert.notEqual(newXo, xoRoomId);
  const newState = (await rpc(a, 'game_room', { p_action: 'get', p_game: 'xo', p_room: newXo })).data;
  assert.equal(newState.status, 'waiting');
  assert.match(newState.code, /^[0-9]{6}$/);
  assert.equal((await rpc(xoGuest, 'game_room', { p_action: 'get', p_game: 'xo', p_room: newXo })).error?.message, 'NOT_FOUND');
  await a.click('#leaveRoom');
  await a.waitForFunction(() => !sessionStorage.getItem('dragos.gameRoom.v1.xo'));
  assert.equal((await rpc(a, 'game_room', { p_action: 'get', p_game: 'xo', p_room: newXo })).data.status, 'cancelled');
  await Promise.all([a.goto(origin + '/friends.html'), xoGuest.goto(origin + '/friends.html')]);
  await a.locator('#friendsList').filter({ hasText: '@bobby' }).waitFor();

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
