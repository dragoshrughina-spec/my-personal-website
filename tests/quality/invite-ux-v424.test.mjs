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

test('v4.2.4 UI concept keeps legacy Firebase X/O code rooms intact and does not fake Battleship code rooms', () => {
  const gamesHtml = readFileSync('games.html', 'utf8');
  const battleshipHtml = readFileSync('battleship.html', 'utf8');
  const battleshipJs = readFileSync('js/battleship.js', 'utf8');
  const friendsHtml = readFileSync('friends.html', 'utf8');

  // Legacy X/O Firebase room controls preserved alongside unified 3-action structure.
  assert.match(gamesHtml, /id="inviteFriendLink"[^>]*href="friends\.html"/);
  assert.match(gamesHtml, /id="createRoom"[^>]*data-en="Create room"/);
  assert.match(gamesHtml, /id="roomInput"[^>]*data-en-placeholder="Room code"/);
  assert.match(gamesHtml, /id="joinRoom"[^>]*data-en="Join by code"/);
  assert.match(gamesHtml, /src="games\/tic-tac-toe-online\.js"/);

  // Battleship upcoming code actions are honestly disabled with no fake code handler.
  assert.match(battleshipHtml, /id="seaCreateCodeSoon"[^>]*disabled/);
  assert.match(battleshipHtml, /id="seaJoinCodeSoon"[^>]*disabled/);
  assert.doesNotMatch(battleshipJs, /seaCreateCodeSoon|seaJoinCodeSoon/);

  // Navigation and key headings carry data-en attributes on all three pages, and account-indicator.js localizes itself.
  const accountIndicatorJs = readFileSync('js/account-indicator.js', 'utf8');
  assert.match(accountIndicatorJs, /socialText/);
  for (const html of [gamesHtml, battleshipHtml, friendsHtml]) {
    assert.doesNotMatch(html, /class="account-entry"[^>]*data-en=/);
    assert.match(html, /href="friends\.html"[^>]*data-en="Friends"/);
    assert.match(html, /class="dsv-footer-copy"[^>]*data-en="/);
  }
});
