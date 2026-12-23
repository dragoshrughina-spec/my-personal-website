import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DRAFT_STORAGE_KEY,
  isRoomId,
  sanitizeDraft,
  saveRoomDraft,
  loadRoomDraft,
  clearRoomDraft,
  clearForeignDraft,
  validFleet,
} from '../../js/battleship-engine.js';
import { initFriendsPage } from '../../js/friends-ui.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const ROOM_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOM_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const INVITE_1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const VALID_20_DECK_FLEET = [
  { x: 0, y: 0, length: 4, axis: 'H' },
  { x: 5, y: 0, length: 3, axis: 'H' },
  { x: 0, y: 2, length: 3, axis: 'H' },
  { x: 4, y: 2, length: 2, axis: 'H' },
  { x: 7, y: 2, length: 2, axis: 'H' },
  { x: 0, y: 4, length: 2, axis: 'H' },
  { x: 3, y: 4, length: 1, axis: 'H' },
  { x: 5, y: 4, length: 1, axis: 'H' },
  { x: 7, y: 4, length: 1, axis: 'H' },
  { x: 9, y: 4, length: 1, axis: 'H' },
];

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(String(key), String(value)); },
    removeItem: key => { map.delete(String(key)); },
    size: () => map.size,
  };
}

test('v4.2.4 Battleship room UUID validation rejects invalid or unsafe IDs', () => {
  assert.equal(isRoomId(ROOM_1), true);
  assert.equal(isRoomId(ROOM_1.toUpperCase()), true);
  for (const bad of ['', '   ', 'not-a-uuid', '../battleship.html', '123456', ROOM_1 + '&evil=1', null, undefined, 42]) {
    assert.equal(isRoomId(bad), false, 'Should reject: ' + String(bad));
  }
});

test('v4.2.4 Battleship 10x10 20-deck draft persists per actor+room and clears on switch, corruption, or reset', () => {
  assert.equal(validFleet(VALID_20_DECK_FLEET), true);
  const store = memoryStorage();

  // Save and restore full 20-deck draft for actor A in room 1.
  assert.equal(saveRoomDraft(store, UUID_A, ROOM_1, VALID_20_DECK_FLEET), true);
  const restored = loadRoomDraft(store, UUID_A, ROOM_1);
  assert.deepEqual(restored, VALID_20_DECK_FLEET);

  // Another room/round does not inherit room 1's draft.
  assert.equal(loadRoomDraft(store, UUID_A, ROOM_2), null);

  // Another player cannot read actor A's draft and triggers cleanup.
  assert.equal(loadRoomDraft(store, UUID_B, ROOM_1), null);
  assert.equal(store.getItem(DRAFT_STORAGE_KEY), null);

  // clearForeignDraft purges drafts belonging to a different actor.
  assert.equal(saveRoomDraft(store, UUID_A, ROOM_1, VALID_20_DECK_FLEET), true);
  clearForeignDraft(store, UUID_B);
  assert.equal(store.getItem(DRAFT_STORAGE_KEY), null);

  // Tampered/touching ships in storage are rejected and purged.
  store.setItem(DRAFT_STORAGE_KEY, JSON.stringify({
    v: 1,
    actor: UUID_A,
    room: ROOM_1,
    ships: [{ x: 0, y: 0, length: 4, axis: 'H' }, { x: 0, y: 1, length: 3, axis: 'H' }],
  }));
  assert.equal(loadRoomDraft(store, UUID_A, ROOM_1), null);
  assert.equal(store.getItem(DRAFT_STORAGE_KEY), null);

  // sanitizeDraft strips unknown fields and rejects invalid shapes.
  assert.equal(sanitizeDraft([{ x: 0, y: 0, length: 5, axis: 'H' }]), null);
  assert.deepEqual(sanitizeDraft([{ x: 0, y: 0, length: 4, axis: 'H', extra: true }]), [{ x: 0, y: 0, length: 4, axis: 'H' }]);

  // Explicit clear wipes storage.
  assert.equal(saveRoomDraft(store, UUID_A, ROOM_1, VALID_20_DECK_FLEET), true);
  clearRoomDraft(store);
  assert.equal(store.getItem(DRAFT_STORAGE_KEY), null);
});

function createMinimalFriendsDom() {
  class El {
    constructor(doc, tag) {
      this.doc = doc;
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this._text = '';
      this.value = '';
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.href = '';
      this.dataset = {};
      this.attrs = new Map();
      this.children = [];
      this.listeners = new Map();
    }
    get childNodes() { return this.children; }
    get textContent() { return this._text + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
    set textContent(v) { this.children = []; this._text = String(v ?? ''); }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'id') { this.id = String(v); this.doc.map.set(this.id, this); } }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...nodes) { this.children.push(...nodes.filter(Boolean)); }
    replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
    addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children || []) {
          if (typeof c === 'string') continue;
          if (sel === 'button' && c.tagName === 'BUTTON') out.push(c);
          if (sel === '[data-friends-filter]' && c.dataset.friendsFilter !== undefined) out.push(c);
          if (sel === '.friends-section[data-section]' && c.dataset.section !== undefined) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    click() { for (const fn of this.listeners.get('click') || []) fn({ preventDefault() {}, target: this }); }
  }
  const listeners = new Map();
  const doc = {
    hidden: false,
    documentElement: { lang: 'ru' },
    title: 'Друзья',
    map: new Map(),
    createElement(tag) { return new El(this, tag); },
    getElementById(id) { return this.map.get(id) || null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (list) { const i = list.indexOf(fn); if (i !== -1) list.splice(i, 1); }
    },
    emit(type) { for (const fn of [...(listeners.get(type) || [])]) fn({ type }); },
  };
  const root = doc.createElement('main');
  root.setAttribute('id', 'friends');
  for (const id of [
    'friendsRefresh', 'countFriends', 'countIncoming', 'countOutgoing', 'countInvites',
    'friendsSectionBadge', 'incomingSectionBadge', 'outgoingSectionBadge', 'invitesSectionBadge',
    'friendsGlobalBanner', 'friendsGlobalTitle', 'friendsGlobalText', 'friendsRetryConnect',
    'friendsAccountLink', 'friendsResumeMatch', 'friendsListStatus', 'friendsList',
    'userSearchStatus', 'userSearchResults', 'incomingRequestsStatus', 'incomingRequestsList',
    'outgoingRequestsStatus', 'outgoingRequestsList', 'inviteFriendSelect', 'inviteGameSelect',
    'quickGameInviteSubmit', 'quickGameInviteStatus', 'gameInvitesStatus',
    'incomingGameInvites', 'outgoingGameInvites',
  ]) {
    const el = doc.createElement('div');
    el.setAttribute('id', id);
    root.append(el);
  }
  const winListeners = new Map();
  const openedRooms = [];
  const win = {
    DragosFriendInbox: { refresh() {}, reset() {} },
    DragosFriendRoom: {
      stored: null,
      openFlag: false,
      open(inviteId, peerId, rematch, userId) {
        this.openFlag = true;
        openedRooms.push({ inviteId, peerId, userId });
      },
      close() { this.openFlag = false; },
      isOpen() { return this.openFlag; },
      getStoredInviteId(uid) { return this.stored && this.stored.userId === uid ? this.stored.inviteId : null; },
      clearStoredInvite() { this.stored = null; },
    },
    addEventListener(type, fn) { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (list) { const i = list.indexOf(fn); if (i !== -1) list.splice(i, 1); }
    },
    emit(type, detail) { for (const fn of [...(winListeners.get(type) || [])]) fn({ type, detail }); },
  };
  return { doc, root, win, openedRooms };
}

test('v4.2.4 Friends live sync pulls incoming X/O invite without reload, respects hidden pause, and restores F5 match without creating a new room', async () => {
  const { doc, root, win, openedRooms } = createMinimalFriendsDom();
  let invites = [];
  let inviteCalls = 0;
  let createCalls = 0;
  let authCb = null;

  const ok = data => ({ ok: true, data, error: null });
  const peer = { userId: UUID_B, username: 'bobby', displayName: 'Bobby', avatar: '🦊' };
  const api = {
    searchUsers: async () => ok([]),
    listFriends: async () => ok([peer]),
    listFriendRequests: async () => ok([]),
    sendFriendRequest: async () => ok({}),
    respondToFriendRequest: async () => ok({}),
    removeFriend: async () => ok({}),
    listGameInvites: async () => { inviteCalls += 1; return ok(invites); },
    createGameInvite: async () => { createCalls += 1; return ok({}); },
    respondToGameInvite: async () => ok({}),
  };
  const authClient = {
    auth: {
      onAuthStateChange(fn) { authCb = fn; return { data: { subscription: { unsubscribe() {} } } }; },
    },
  };

  // Simulate reload with an active open X/O match stored for UUID_A.
  invites = [{
    id: INVITE_1,
    direction: 'incoming',
    status: 'accepted',
    gameId: 'games/tic-tac-toe-online.js',
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    createdAt: new Date().toISOString(),
    user: peer,
  }];
  win.DragosFriendRoom.stored = { userId: UUID_A, inviteId: INVITE_1 };

  const controller = initFriendsPage({
    root, doc, win, api, authClient,
    syncIntervalMs: 40,
    minSyncGapMs: 10,
  });

  try {
    authCb('INITIAL_SESSION', { user: { id: UUID_A } });
    await new Promise(r => setTimeout(r, 30));

    // Active match restored automatically without calling createGameInvite.
    assert.equal(openedRooms.length, 1);
    assert.deepEqual(openedRooms[0], { inviteId: INVITE_1, peerId: UUID_B, userId: UUID_A });
    assert.equal(createCalls, 0);
    assert.equal(doc.getElementById('friendsResumeMatch').hidden, false);

    // Finish room -> resume bar hides, background sync resumes.
    win.DragosFriendRoom.close();
    win.emit('dragos-friend-room-state', { inviteId: INVITE_1, result: 'X', open: false });
    assert.equal(doc.getElementById('friendsResumeMatch').hidden, true);

    // New incoming X/O invite arrives while Friends is already open (no F5).
    const INVITE_2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    invites = [{
      id: INVITE_2,
      direction: 'incoming',
      status: 'pending',
      gameId: 'games/tic-tac-toe-online.js',
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      createdAt: new Date().toISOString(),
      user: peer,
    }];
    await new Promise(r => setTimeout(r, 90));
    assert.match(doc.getElementById('incomingGameInvites').textContent, /@bobby/);
    assert.equal(doc.getElementById('countInvites').textContent, '1');

    // Hidden tab pauses background sync (no request spam).
    doc.hidden = true;
    doc.emit('visibilitychange');
    const callsWhileHidden = inviteCalls;
    await new Promise(r => setTimeout(r, 110));
    assert.equal(inviteCalls, callsWhileHidden);
  } finally {
    controller.destroy();
  }
});

test('v4.2.4 UI connects Battleship and X/O to game_room RPC while preserving legacy Firebase public mode', () => {
  const gamesHtml = readFileSync('tic-tac-toe.html', 'utf8');
  const tttOnlineJs = readFileSync('games/tic-tac-toe-online.js', 'utf8');
  const battleshipHtml = readFileSync('battleship.html', 'utf8');
  const battleshipJs = readFileSync('js/battleship.js', 'utf8');
  const friendsHtml = readFileSync('friends.html', 'utf8');
  const friendsJs = readFileSync('js/friends-ui.js', 'utf8');

  // Legacy X/O Firebase room controls preserved alongside unified 3-action structure & link confirm.
  assert.match(gamesHtml, /id="inviteFriendLink"[^>]*href="friends\.html"/);
  assert.match(gamesHtml, /id="createRoom"[^>]*data-en="Create room"/);
  assert.match(gamesHtml, /id="roomInput"[^>]*data-en-placeholder="Room code"/);
  assert.match(gamesHtml, /id="joinRoom"[^>]*data-en="Join by code"/);
  assert.match(gamesHtml, /id="netJoinConfirm"/);
  assert.match(gamesHtml, /src="games\/tic-tac-toe-online\.js"/);
  assert.match(tttOnlineJs, /signInAnonymously/);
  assert.match(tttOnlineJs, /callGameRoom/);
  assert.match(tttOnlineJs, /if\s*\(useServerRooms\(\)\)\s*return enterPreview/);

  // Battleship connects real create/join/link-confirm/waiting controls to game_room.
  assert.match(battleshipHtml, /id="seaCreateCode"/);
  assert.match(battleshipHtml, /id="seaJoinCodeInput"/);
  assert.match(battleshipHtml, /id="seaJoinCodeBtn"/);
  assert.match(battleshipHtml, /id="seaJoinConfirm"/);
  assert.match(battleshipHtml, /id="seaCodeWait"/);
  assert.match(battleshipJs, /callGameRoom/);
  assert.match(battleshipJs, /parseJoinHash/);
  assert.match(battleshipJs, /clearJoinHash/);

  // Friends X/O connects real create/join/link-confirm/waiting controls to game_room.
  assert.match(friendsHtml, /id="xoCodeRoomBox"[^>]*hidden/);
  assert.match(friendsHtml, /id="xoCreateCodeBtn"/);
  assert.match(friendsHtml, /id="xoJoinCodeInput"/);
  assert.match(friendsHtml, /id="xoJoinConfirm"/);
  assert.match(friendsHtml, /id="xoCodeWait"/);
  assert.match(friendsJs, /callGameRoom/);
  assert.match(friendsJs, /consumeXoJoinHash/);

  // Navigation and key headings carry data-en attributes on all three pages, and account-indicator.js localizes itself.
  const accountIndicatorJs = readFileSync('js/account-indicator.js', 'utf8');
  assert.match(accountIndicatorJs, /socialText/);
  for (const html of [gamesHtml, battleshipHtml, friendsHtml]) {
    assert.doesNotMatch(html, /class="account-entry"[^>]*data-en=/);
    assert.match(html, /href="friends\.html"[^>]*data-en="Friends"/);
    assert.match(html, /class="dsv-footer-copy"[^>]*data-en="/);
  }
});

test('v4.2.4 game_room contract helpers parse/clean #join hash, preserve leading-zero strings, and surface transport + data.error', async () => {
  const {
    observeFriendsAuth,
    isRoomUuid,
    isRoomCode,
    parseJoinHash,
    buildJoinUrl,
    clearJoinHash,
    callGameRoom,
    localizeRoomError,
    saveGameRoomPointer,
    loadGameRoomPointer,
    clearGameRoomPointer,
  } = await import('../../js/friend-session.js');

  assert.equal(isRoomUuid(ROOM_1), true);
  assert.equal(isRoomUuid('not-a-uuid'), false);
  assert.equal(isRoomCode('004219'), true);
  assert.equal(isRoomCode('12345'), false);
  assert.equal(isRoomCode(4219), false);

  // Valid #join hash parsing (leading zeros preserved) and URL generation.
  const parsedXo = parseJoinHash(`#join=xo.${ROOM_1}.004219`);
  assert.deepEqual(parsedXo, { ok: true, game: 'xo', roomId: ROOM_1, code: '004219' });
  const parsedSea = parseJoinHash(`#join=battleship.${ROOM_2}.090100`);
  assert.deepEqual(parsedSea, { ok: true, game: 'battleship', roomId: ROOM_2, code: '090100' });
  assert.equal(
    buildJoinUrl('battleship', ROOM_2, '090100', { origin: 'http://127.0.0.1:8796', pathname: '/battleship.html' }),
    `http://127.0.0.1:8796/battleship.html#join=battleship.${ROOM_2}.090100`
  );

  // Malformed #join hashes (missing UUID, bad digits, unknown game) are rejected cleanly.
  assert.equal(parseJoinHash('#join=xo.not-a-uuid.004219').ok, false);
  assert.equal(parseJoinHash('#join=xo..004219').ok, false);
  assert.equal(parseJoinHash(`#join=unknown.${ROOM_1}.004219`).ok, false);
  assert.deepEqual(parseJoinHash(`#join=chess.${ROOM_1}.004219`), {ok:true, game:'chess',roomId:ROOM_1,code:'004219'});
  assert.equal(parseJoinHash(`#join=xo.${ROOM_1}.12345`).ok, false);
  assert.equal(parseJoinHash('#game'), null);

  // clearJoinHash strips #join fragment via history.replaceState.
  let replacedUrl = null;
  const fakeWin = {
    location: { pathname: '/battleship.html', search: '?a=1', hash: `#join=battleship.${ROOM_2}.090100` },
    history: { replaceState: (_s, _t, next) => { replacedUrl = next; } },
  };
  assert.equal(clearJoinHash(fakeWin), true);
  assert.equal(replacedUrl, '/battleship.html?a=1');

  // callGameRoom passes exact arguments, omits p_request on get, preserves string p_code, and handles data.error + transport errors.
  const rpcCalls = [];
  let nextRpcReply = { data: { game: 'xo', via: 'code', roomId: ROOM_1, seat: 1, status: 'waiting', code: '004219' }, error: null };
  const fakeClient = {
    auth: {
      onAuthStateChange(fn) {
        fn('INITIAL_SESSION', { user: { id: UUID_A } });
        return { data: { subscription: { unsubscribe() {} } } };
      },
      getSession: async () => ({ data: { session: { user: { id: UUID_A } } } }),
    },
    rpc(name, args) {
      rpcCalls.push({ name, args });
      return Promise.resolve(nextRpcReply);
    },
  };
  const sub = observeFriendsAuth(fakeClient, () => {});
  try {
    const created = await callGameRoom(fakeClient, { action: 'create', game: 'xo', request: INVITE_1 });
    assert.equal(created.ok, true);
    assert.equal(created.data.code, '004219');
    assert.deepEqual(rpcCalls.at(-1), {
      name: 'game_room',
      args: { p_action: 'create', p_game: 'xo', p_request: INVITE_1 },
    });

    // get omits p_request.
    nextRpcReply = { data: { game: 'xo', via: 'code', roomId: ROOM_1, seat: 1, status: 'waiting', code: '004219' }, error: null };
    const fetched = await callGameRoom(fakeClient, { action: 'get', game: 'xo', room: ROOM_1 });
    assert.equal(fetched.ok, true);
    assert.deepEqual(rpcCalls.at(-1).args, { p_action: 'get', p_game: 'xo', p_room: ROOM_1 });

    // data.error: CODE_UNAVAILABLE and RATE_LIMITED are handled as normal non-ok results.
    nextRpcReply = { data: { error: 'CODE_UNAVAILABLE' }, error: null };
    const badCode = await callGameRoom(fakeClient, { action: 'join', game: 'xo', code: '000001', request: ROOM_2 });
    assert.equal(badCode.ok, false);
    assert.equal(badCode.code, 'CODE_UNAVAILABLE');
    assert.equal(typeof rpcCalls.at(-1).args.p_code, 'string');
    assert.equal(rpcCalls.at(-1).args.p_code, '000001');

    nextRpcReply = { data: { error: 'RATE_LIMITED' }, error: null };
    const limited = await callGameRoom(fakeClient, { action: 'create', game: 'battleship', request: ROOM_2 });
    assert.equal(limited.ok, false);
    assert.equal(limited.code, 'RATE_LIMITED');

    // Transport P0001 error and missing-RPC PGRST202 detection.
    nextRpcReply = { data: null, error: { code: 'P0001', message: 'NOT_FOUND' } };
    const notFound = await callGameRoom(fakeClient, { action: 'get', game: 'battleship', room: ROOM_2 });
    assert.equal(notFound.ok, false);
    assert.equal(notFound.code, 'NOT_FOUND');
    assert.equal(notFound.rpcMissing, false);

    nextRpcReply = { data: null, error: { code: 'PGRST202', message: 'missing' } };
    const missing = await callGameRoom(fakeClient, { action: 'get', game: 'battleship', room: ROOM_2 });
    assert.equal(missing.ok, false);
    assert.equal(missing.rpcMissing, true);

    assert.match(localizeRoomError('CODE_UNAVAILABLE', (_ru, en) => en), /Code unavailable/i);
    assert.match(localizeRoomError('RATE_LIMITED', ru => ru), /Слишком много|комната ожидания/i);
  } finally {
    sub.unsubscribe();
  }

  // Scoped room pointer isolates per userId + game and never stores the 6-digit code.
  const store = memoryStorage();
  assert.equal(saveGameRoomPointer(store, 'xo', UUID_A, { roomId: ROOM_1, inviteId: INVITE_1, via: 'code' }), true);
  assert.deepEqual(loadGameRoomPointer(store, 'xo', UUID_A), {
    game: 'xo',
    userId: UUID_A,
    roomId: ROOM_1,
    inviteId: INVITE_1,
    via: 'code',
  });
  assert.equal(loadGameRoomPointer(store, 'battleship', UUID_A), null);
  assert.equal(loadGameRoomPointer(store, 'xo', UUID_B), null);
  clearGameRoomPointer(store, 'xo');
  assert.equal(loadGameRoomPointer(store, 'xo', UUID_A), null);
});
