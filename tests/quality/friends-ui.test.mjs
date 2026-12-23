import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ALLOWED_DECISIONS,
  ERROR_MESSAGES,
  FriendsApiError,
  IMPLEMENTED_GAMES,
  REQUIRED_API_METHODS,
  SUPPORTED_GAME_ID,
  callFriendsApi,
  findRelationshipForUser,
  formatUserError,
  getMissingApiMethods,
  hasFriendsApi,
  initFriendsPage,
  isAuthError,
  isSameUserIdentity,
  isStableUuid,
  normalizeFriendRequests,
  normalizeFriendsList,
  normalizeGameInvites,
  normalizeSearchQuery,
  normalizeUser,
  resolveGameMeta,
  unwrapApiResult,
} from '../../js/friends-ui.js';

const friendsHtml = readFileSync('friends.html', 'utf8');
const friendsCss = readFileSync('css/friends.css', 'utf8');
const friendsJs = readFileSync('js/friends-ui.js', 'utf8');

const ok = data => ({ ok: true, data, error: null });
const fail = code => ({ ok: false, data: null, error: { code } });

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushAsync(ms = 25) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

function createFakeDom() {
  class FakeElement {
    constructor(doc, tagName) {
      this.doc = doc;
      this.tagName = tagName.toUpperCase();
      this.id = '';
      this.className = '';
      this._text = '';
      this.value = '';
      this.disabled = false;
      this.hidden = false;
      this.checked = false;
      this.open = false;
      this.type = '';
      this.href = '';
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
    }

    get childNodes() {
      return this.children;
    }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join('');
    }

    set textContent(val) {
      this.children = [];
      this._text = String(val ?? '');
    }

    setAttribute(name, val) {
      const str = String(val);
      this.attributes.set(name, str);
      if (name === 'id') {
        this.id = str;
        this.doc.byIdMap.set(str, this);
      } else if (name === 'checked') {
        this.checked = val !== false && val !== 'false';
      } else if (name === 'open') {
        this.open = true;
      } else if (name === 'value') {
        this.value = str;
      } else if (name === 'href') {
        this.href = str;
      } else if (name === 'type') {
        this.type = str;
      }
    }

    getAttribute(name) {
      if (name === 'id' && this.id) return this.id;
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'open') this.open = false;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    append(...nodes) {
      for (const n of nodes) {
        if (n === null || n === undefined || n === false) continue;
        const item = typeof n === 'string' ? new FakeTextNode(n) : n;
        if (item instanceof FakeElement) item.parentNode = this;
        this.children.push(item);
      }
    }

    prepend(...nodes) {
      const normalized = nodes
        .filter(n => n !== null && n !== undefined && n !== false)
        .map(n => {
          const item = typeof n === 'string' ? new FakeTextNode(n) : n;
          if (item instanceof FakeElement) item.parentNode = this;
          return item;
        });
      this.children.unshift(...normalized);
    }

    replaceChildren(...nodes) {
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }

    async dispatchEvent(event) {
      const ev = {
        preventDefault() {},
        target: this,
        ...event,
      };
      const list = [...(this.listeners.get(ev.type) || [])];
      for (const fn of list) {
        await fn(ev);
      }
    }

    click() {
      return this.dispatchEvent({ type: 'click' });
    }

    focus() {
      this.doc.activeElement = this;
    }

    showModal() {
      this.open = true;
      this.attributes.set('open', '');
    }

    close() {
      this.open = false;
      this.attributes.delete('open');
    }

    _walk(pred, out = []) {
      for (const child of this.children) {
        if (!(child instanceof FakeElement)) continue;
        if (pred(child)) out.push(child);
        child._walk(pred, out);
      }
      return out;
    }

    querySelectorAll(selector) {
      if (selector === '[data-friends-filter]') {
        return this._walk(el => el.dataset.friendsFilter !== undefined);
      }
      if (selector === '.friends-section[data-section]') {
        return this._walk(
          el => el.className.split(/\s+/).includes('friends-section') && el.dataset.section !== undefined
        );
      }
      if (selector === 'input[name="gameId"]') {
        return this._walk(el => el.tagName === 'INPUT' && el.getAttribute('name') === 'gameId');
      }
      if (selector === 'input[name="gameId"]:checked') {
        return this._walk(el => el.tagName === 'INPUT' && el.getAttribute('name') === 'gameId' && el.checked);
      }
      if (selector === 'button') {
        return this._walk(el => el.tagName === 'BUTTON');
      }
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return this._walk(el => el.className.split(/\s+/).includes(cls));
      }
      return [];
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  class FakeTextNode {
    constructor(text) {
      this.textContent = String(text ?? '');
    }
  }

  const doc = {
    byIdMap: new Map(),
    activeElement: null,
    createElement(tag) {
      return new FakeElement(this, tag);
    },
    getElementById(id) {
      return this.byIdMap.get(id) || null;
    },
  };

  function make(tag, id, className = '') {
    const el = doc.createElement(tag);
    if (id) el.setAttribute('id', id);
    if (className) el.className = className;
    return el;
  }

  const root = make('main', 'friends');
  const filters = ['all', 'friends', 'search', 'requests', 'invites'].map(key => {
    const b = make('button');
    b.dataset.friendsFilter = key;
    return b;
  });
  const sections = ['friends', 'invites', 'search', 'requests', 'requests'].map(key => {
    const s = make('section', '', 'friends-section');
    s.dataset.section = key;
    return s;
  });

  const ids = [
    ['button', 'friendsRefresh'],
    ['span', 'countFriends'],
    ['span', 'countIncoming'],
    ['span', 'countOutgoing'],
    ['span', 'countInvites'],
    ['span', 'friendsSectionBadge'],
    ['span', 'incomingSectionBadge'],
    ['span', 'outgoingSectionBadge'],
    ['span', 'invitesSectionBadge'],
    ['div', 'friendsGlobalBanner'],
    ['h2', 'friendsGlobalTitle'],
    ['p', 'friendsGlobalText'],
    ['button', 'friendsRetryConnect'],
    ['a', 'friendsAccountLink'],
    ['p', 'friendsListStatus'],
    ['ul', 'friendsList'],
    ['form', 'userSearchForm'],
    ['input', 'userSearchInput'],
    ['button', 'userSearchSubmit'],
    ['button', 'userSearchClear'],
    ['p', 'userSearchStatus'],
    ['ul', 'userSearchResults'],
    ['p', 'incomingRequestsStatus'],
    ['ul', 'incomingRequestsList'],
    ['p', 'outgoingRequestsStatus'],
    ['ul', 'outgoingRequestsList'],
    ['form', 'quickGameInviteForm'],
    ['select', 'inviteFriendSelect'],
    ['select', 'inviteGameSelect'],
    ['button', 'quickGameInviteSubmit'],
    ['p', 'quickGameInviteStatus'],
    ['p', 'gameInvitesStatus'],
    ['ul', 'incomingGameInvites'],
    ['ul', 'outgoingGameInvites'],
    ['dialog', 'friendProfileDialog'],
    ['div', 'profileDialogAvatar'],
    ['h2', 'profileDialogTitle'],
    ['p', 'profileDialogHandle'],
    ['p', 'profileDialogMeta'],
    ['p', 'profileDialogDmStub'],
    ['p', 'profileDialogStatus'],
    ['button', 'profileDialogInviteBtn'],
    ['button', 'profileDialogCloseBtn'],
    ['dialog', 'gameInviteDialog'],
    ['form', 'gameInviteDialogForm'],
    ['div', 'inviteDialogAvatar'],
    ['p', 'inviteDialogRecipient'],
    ['div', 'inviteDialogGames'],
    ['p', 'inviteDialogStatus'],
    ['button', 'inviteDialogSubmitBtn'],
    ['button', 'inviteDialogCancelBtn'],
  ];
  for (const [tag, id] of ids) {
    root.append(make(tag, id));
  }
  root.append(...filters, ...sections);

  const win = {
    listeners: new Map(),
    DragosFriendsAPI: null,
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
  };

  return { doc, root, win };
}

function createMockAuthClient() {
  let listener = null;
  let unsubscribed = false;
  return {
    get unsubscribed() {
      return unsubscribed;
    },
    auth: {
      onAuthStateChange(cb) {
        listener = cb;
        return {
          data: {
            subscription: {
              unsubscribe() {
                unsubscribed = true;
                listener = null;
              },
            },
          },
        };
      },
    },
    emit(event, session) {
      assert.ok(listener, 'Auth state listener must be registered before emit');
      const ret = listener(event, session);
      assert.equal(ret, undefined, 'onAuthStateChange callback must remain synchronous and non-blocking');
    },
  };
}

test('friends page preserves XSS-safe DOM creation, loading docs, and honest MVP constraints', () => {
  assert.doesNotMatch(friendsJs, /\.innerHTML\s*=/);
  assert.doesNotMatch(friendsJs, /insertAdjacentHTML/);
  assert.doesNotMatch(friendsJs, /mockUsers|fakeUsers|demoFriends/i);
  assert.doesNotMatch(friendsHtml, /mockUsers|fakeUsers|demoFriends/i);

  // Do not add broken <script src="js/friends-api.js"> while absent from base branch
  const liveFriendsHtml = friendsHtml.replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(liveFriendsHtml, /<script[^>]+src=["']js\/friends-api\.js/i);
  assert.match(friendsHtml, /community-session\.js/);
  assert.match(friendsHtml, /js\/friends-api\.js/);
  assert.match(friendsHtml, /js\/friends-ui\.js\?v=42-4&rooms=6-replay/);

  // Shared Supabase client reuse & synchronous onAuthStateChange
  assert.match(friendsJs, /import\(['"]\.\/community-session\.js['"]\)/);
  assert.doesNotMatch(friendsJs, /\bcreateClient\s*\(/);
  assert.doesNotMatch(friendsJs, /onAuthStateChange\s*\(\s*async\b/);

  // Only games/tic-tac-toe-online.js is supported in Sprint 04A
  assert.equal(SUPPORTED_GAME_ID, 'games/tic-tac-toe-online.js');
  assert.deepEqual(IMPLEMENTED_GAMES.map(g => g.id), ['games/tic-tac-toe-online.js']);
  assert.doesNotMatch(friendsJs, /'tic-tac-toe'|button\.html|Кнопка бессмысленности/);
  // Battleship has its own authenticated lobby. The original game registry
  // must still accept only Tic-tac-toe, and no other games are advertised.
  const seaLink=/<a href="battleship\.html"[^>]*>Морской бой · Приглашения и комнаты<\/a>/;
  assert.match(friendsHtml, seaLink);
  assert.doesNotMatch(friendsHtml.replace(seaLink, ''), /Кнопка бессмысленности|шашк|морской\s+бой|мафи|пиксель/i);

  // Neutral PROFILE_REQUIRED copy (covers both profile completion and account status review)
  assert.doesNotMatch(friendsJs, /Нужно заполнить профиль|Заполни профиль в аккаунте/);

  // No unsupported outgoing cancellation
  assert.deepEqual(ALLOWED_DECISIONS, ['accept', 'decline']);
  assert.doesNotMatch(friendsJs, /respondToFriendRequest[^;]*['"]cancel['"]/);
  assert.doesNotMatch(friendsHtml, /Отменить/);
  assert.match(friendsHtml, /Отмена отправленной заявки в текущей версии не поддерживается/);

  // Honest Firebase room limitation and non-interactive DM stub
  assert.match(friendsHtml, /Онлайн-комната Firebase не создаётся автоматически/);
  assert.match(friendsHtml, /Когда-нибудь в будущем здесь можно будет переписываться с друзьями/);
  assert.doesNotMatch(friendsHtml, /<textarea|sendPrivateMessage|directMessageInput/i);
  assert.doesNotMatch(friendsJs, /isOwner|is_owner|\.owner\b/);

  // Accessibility & responsive CSS markers
  assert.match(friendsHtml, /href="css\/friends\.css\?v=42-blocks"/);
  assert.match(friendsHtml, /src="js\/friend-notifications\.js\?v=42-settings"/);
  assert.match(friendsCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(friendsCss, /max-width:\s*359px/);
  for (const method of REQUIRED_API_METHODS) {
    assert.ok(friendsJs.includes(method), `Missing API method reference: ${method}`);
  }
});

test('API contract detection checks all nine required methods', () => {
  assert.equal(hasFriendsApi(null), false);
  assert.equal(getMissingApiMethods({}).length, 9);

  const fullMock = Object.fromEntries(REQUIRED_API_METHODS.map(name => [name, async () => ok([])]));
  assert.equal(hasFriendsApi(fullMock), true);
  assert.deepEqual(getMissingApiMethods(fullMock), []);
});

test('unwrapApiResult and callFriendsApi handle exact {ok, data, error} envelopes', async () => {
  assert.deepEqual(unwrapApiResult(ok([1, 2])), [1, 2]);
  assert.throws(() => unwrapApiResult(null), err => err instanceof FriendsApiError && err.code === 'REQUEST_FAILED');
  assert.throws(() => unwrapApiResult(fail('PAIR_EXISTS')), err => err instanceof FriendsApiError && err.code === 'PAIR_EXISTS');

  // Successful user search
  let api = {
    searchUsers: async q => ok([{ userId: UUID_1, username: q, displayName: 'Саша', avatar: '🚀' }]),
  };
  const found = await callFriendsApi(api, 'searchUsers', 'sasha_pro');
  assert.equal(found.length, 1);
  assert.equal(found[0].username, 'sasha_pro');

  // Failed user search (INVALID_USERNAME, REQUEST_FAILED)
  api = {
    searchUsers: async () => fail('INVALID_USERNAME'),
    listFriends: async () => fail('REQUEST_FAILED'),
  };
  await assert.rejects(
    () => callFriendsApi(api, 'searchUsers', 'x'),
    err => err instanceof FriendsApiError && err.code === 'INVALID_USERNAME' && err.message === ERROR_MESSAGES.INVALID_USERNAME
  );
  await assert.rejects(
    () => callFriendsApi(api, 'listFriends'),
    err => err instanceof FriendsApiError && err.code === 'REQUEST_FAILED'
  );

  // Promise.allSettled must treat ok:false as rejected, never success
  const settled = await Promise.allSettled([
    callFriendsApi({ listFriends: async () => fail('AUTH_REQUIRED') }, 'listFriends'),
  ]);
  assert.equal(settled[0].status, 'rejected');
  assert.equal(settled[0].reason.code, 'AUTH_REQUIRED');
  assert.equal(isAuthError(settled[0].reason), true);
});

test('contract tests cover all friend request, removal, and game invitation scenarios', async () => {
  // 1. Successful & duplicate friend request
  const sent = await callFriendsApi(
    { sendFriendRequest: async () => ok({ id: UUID_1, status: 'pending' }) },
    'sendFriendRequest',
    'sasha_pro'
  );
  assert.deepEqual(sent, { id: UUID_1, status: 'pending' });

  await assert.rejects(
    () => callFriendsApi({ sendFriendRequest: async () => fail('PAIR_EXISTS') }, 'sendFriendRequest', 'sasha_pro'),
    err => err instanceof FriendsApiError && err.code === 'PAIR_EXISTS'
  );

  // 2. Authentication & access restriction failures (AUTH_REQUIRED, PROFILE_REQUIRED)
  for (const code of ['AUTH_REQUIRED', 'PROFILE_REQUIRED']) {
    await assert.rejects(
      () => callFriendsApi({ listFriends: async () => fail(code) }, 'listFriends'),
      err => err instanceof FriendsApiError && err.code === code && isAuthError(err) && formatUserError(err) === ERROR_MESSAGES[code]
    );
  }

  // 3. Successful & failed friend request acceptance
  const accepted = await callFriendsApi(
    { respondToFriendRequest: async () => ok({ id: UUID_1, status: 'accepted' }) },
    'respondToFriendRequest',
    UUID_1,
    'accept'
  );
  assert.deepEqual(accepted, { id: UUID_1, status: 'accepted' });

  await assert.rejects(
    () => callFriendsApi({ respondToFriendRequest: async () => fail('NOT_FOUND') }, 'respondToFriendRequest', UUID_1, 'accept'),
    err => err instanceof FriendsApiError && err.code === 'NOT_FOUND'
  );

  // 4. Unsupported cancellation prevention (client guard prevents calling backend with 'cancel')
  let backendCalled = false;
  await assert.rejects(
    () =>
      callFriendsApi(
        {
          respondToFriendRequest: async () => {
            backendCalled = true;
            return ok({ id: UUID_1, status: 'declined' });
          },
        },
        'respondToFriendRequest',
        UUID_1,
        'cancel'
      ),
    err => err instanceof FriendsApiError && err.code === 'INVALID_DECISION'
  );
  assert.equal(backendCalled, false);

  // 5. Friend removal
  const removed = await callFriendsApi(
    { removeFriend: async id => ok({ id, status: 'removed' }) },
    'removeFriend',
    UUID_2
  );
  assert.deepEqual(removed, { id: UUID_2, status: 'removed' });

  // 6. Successful game invitation & INVALID_GAME handling
  const invited = await callFriendsApi(
    {
      createGameInvite: async (target, gameId) => {
        assert.equal(target, UUID_2);
        assert.equal(gameId, 'games/tic-tac-toe-online.js');
        return ok({ id: UUID_3, status: 'pending', expiresAt: '2026-12-13T22:30:00Z' });
      },
    },
    'createGameInvite',
    UUID_2,
    'games/tic-tac-toe-online.js'
  );
  assert.equal(invited.status, 'pending');

  // Client guard blocks unsupported gameId before backend, AND backend INVALID_GAME is handled
  let inviteCalled = false;
  await assert.rejects(
    () =>
      callFriendsApi(
        {
          createGameInvite: async () => {
            inviteCalled = true;
            return ok({});
          },
        },
        'createGameInvite',
        UUID_2,
        'button'
      ),
    err => err instanceof FriendsApiError && err.code === 'INVALID_GAME'
  );
  assert.equal(inviteCalled, false);

  await assert.rejects(
    () =>
      callFriendsApi(
        { createGameInvite: async () => fail('INVALID_GAME') },
        'createGameInvite',
        UUID_2,
        SUPPORTED_GAME_ID
      ),
    err => err instanceof FriendsApiError && err.code === 'INVALID_GAME' && err.message === ERROR_MESSAGES.INVALID_GAME
  );

  // 7. Game invitation acceptance, rejection, and EXPIRED handling
  const inviteAccepted = await callFriendsApi(
    { respondToGameInvite: async () => ok({ id: UUID_3, status: 'accepted' }) },
    'respondToGameInvite',
    UUID_3,
    'accept'
  );
  assert.deepEqual(inviteAccepted, { id: UUID_3, status: 'accepted' });

  const inviteDeclined = await callFriendsApi(
    { respondToGameInvite: async () => ok({ id: UUID_3, status: 'declined' }) },
    'respondToGameInvite',
    UUID_3,
    'decline'
  );
  assert.deepEqual(inviteDeclined, { id: UUID_3, status: 'declined' });

  await assert.rejects(
    () => callFriendsApi({ respondToGameInvite: async () => fail('EXPIRED') }, 'respondToGameInvite', UUID_3, 'accept'),
    err => err instanceof FriendsApiError && err.code === 'EXPIRED' && err.message === ERROR_MESSAGES.EXPIRED
  );
});

test('normalizers parse exact Sprint 04A response structures cleanly', () => {
  assert.equal(normalizeSearchQuery('  @@Alex_1  '), 'Alex_1');

  const u = normalizeUser({ userId: UUID_1, username: 'alex_1', displayName: 'Алекс', avatar: '🦊' });
  assert.deepEqual(u, { userId: UUID_1, username: 'alex_1', displayName: 'Алекс', avatar: '🦊' });

  const friends = normalizeFriendsList([{ userId: UUID_1, username: 'alex_1', displayName: 'Алекс', avatar: '🦊' }]);
  assert.equal(friends.length, 1);
  assert.equal(friends[0].userId, UUID_1);

  const reqs = normalizeFriendRequests([
    { id: UUID_1, direction: 'incoming', createdAt: '2026-12-13T20:00:00Z', user: { userId: UUID_2, username: 'mira', displayName: 'Мира', avatar: '🌙' } },
    { id: UUID_2, direction: 'outgoing', createdAt: '2026-12-13T20:01:00Z', user: { userId: UUID_3, username: 'vika', displayName: 'Вика', avatar: '😺' } },
  ]);
  assert.equal(reqs.incoming.length, 1);
  assert.equal(reqs.outgoing.length, 1);
  assert.equal(reqs.incoming[0].requestId, UUID_1);
  assert.equal(reqs.outgoing[0].user.username, 'vika');

  const invites = normalizeGameInvites([
    {
      id: UUID_3,
      direction: 'incoming',
      gameId: 'games/tic-tac-toe-online.js',
      status: 'pending',
      createdAt: '2026-12-13T20:05:00Z',
      expiresAt: '2026-12-13T20:20:00Z',
      user: { userId: UUID_2, username: 'mira', displayName: 'Мира', avatar: '🌙' },
    },
    {
      id: UUID_1,
      direction: 'outgoing',
      gameId: 'unknown/other-game.js',
      status: 'expired',
      createdAt: '2026-12-13T19:00:00Z',
      expiresAt: '2026-12-13T19:15:00Z',
      user: { userId: UUID_3, username: 'vika', displayName: 'Вика', avatar: '😺' },
    },
  ]);
  assert.equal(invites.incoming.length, 1);
  assert.equal(invites.incoming[0].gameMeta.supported, true);
  assert.equal(invites.incoming[0].gameMeta.href, 'tic-tac-toe.html');
  assert.equal(invites.outgoing.length, 1);
  assert.equal(invites.outgoing[0].gameMeta.supported, false);
  assert.equal(invites.outgoing[0].gameMeta.href, '');
  assert.equal(resolveGameMeta('games/tic-tac-toe-online.js').supported, true);
  assert.equal(resolveGameMeta('tic-tac-toe').supported, false);
});

test('R-05: user identity comparison uses stable UUIDs exclusively when both exist, falling back to username only when absent', () => {
  assert.equal(isStableUuid(UUID_1), true);
  assert.equal(isStableUuid('not-a-uuid'), false);

  // Two distinct accounts sharing the exact same username must NEVER collide
  assert.equal(
    isSameUserIdentity(
      { userId: UUID_1, username: 'alex' },
      { userId: UUID_2, username: 'alex' }
    ),
    false
  );
  assert.equal(
    findRelationshipForUser(
      { userId: UUID_4, username: 'alex' },
      {
        friends: [{ userId: UUID_1, username: 'alex' }],
        incomingRequests: [{ requestId: UUID_3, user: { userId: UUID_2, username: 'alex' } }],
        outgoingRequests: [{ requestId: UUID_5, user: { userId: UUID_3, username: 'alex' } }],
      }
    ),
    'none'
  );

  // Same UUID matches even if username casing/handle changed
  assert.equal(
    findRelationshipForUser(
      { userId: UUID_1.toUpperCase(), username: 'new_alex' },
      { friends: [{ userId: UUID_1, username: 'old_alex' }] }
    ),
    'friend'
  );

  // Fallback to case-insensitive username ONLY when a stable UUID is missing
  assert.equal(
    findRelationshipForUser(
      { userId: '', username: 'alex_fallback' },
      { outgoingRequests: [{ requestId: UUID_2, user: { userId: UUID_3, username: 'Alex_Fallback' } }] }
    ),
    'outgoing'
  );
});

test('R-01: logout clears all social state, dialogs, search, and counters immediately and drops late responses', async () => {
  const { doc, root, win } = createFakeDom();
  const authClient = createMockAuthClient();

  let slowLists = null;
  let slowSearch = null;
  const api = {
    listFriends: async () => (slowLists ? slowLists.promise : ok([{ userId: UUID_2, username: 'alice_a', displayName: 'Алиса А', avatar: '🦊' }])),
    listFriendRequests: async () =>
      ok([
        { id: UUID_3, direction: 'incoming', createdAt: '2026-12-13T20:00:00Z', user: { userId: UUID_4, username: 'bob_a', displayName: 'Боб А', avatar: '🐻' } },
        { id: UUID_5, direction: 'outgoing', createdAt: '2026-12-13T20:01:00Z', user: { userId: UUID_1, username: 'claire_a', displayName: 'Клэр А', avatar: '🌙' } },
      ]),
    listGameInvites: async () =>
      ok([
        {
          id: 'aaaa1111-1111-4111-8111-111111111111',
          direction: 'incoming',
          gameId: SUPPORTED_GAME_ID,
          status: 'pending',
          createdAt: '2026-12-13T20:02:00Z',
          expiresAt: '2026-12-13T20:17:00Z',
          user: { userId: UUID_2, username: 'alice_a', displayName: 'Алиса А', avatar: '🦊' },
        },
      ]),
    searchUsers: async q => (slowSearch ? slowSearch.promise : ok([{ userId: '66666666-6666-4666-8666-666666666666', username: q, displayName: 'Гость А', avatar: '🚀' }])),
    sendFriendRequest: async () => ok({ id: UUID_4, status: 'pending' }),
    respondToFriendRequest: async () => ok({ id: UUID_3, status: 'accepted' }),
    removeFriend: async id => ok({ id, status: 'removed' }),
    createGameInvite: async () => ok({ id: UUID_5, status: 'pending', expiresAt: '2026-12-13T20:30:00Z' }),
    respondToGameInvite: async () => ok({ id: UUID_5, status: 'accepted' }),
  };

  const controller = initFriendsPage({ root, api, doc, win, authClient });
  authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
  await flushAsync();

  // Populate search results and open profile dialog
  doc.getElementById('userSearchInput').value = 'guest_a';
  await doc.getElementById('userSearchForm').dispatchEvent({ type: 'submit' });
  const profileBtn = doc.getElementById('friendsList').querySelectorAll('button')[0];
  await profileBtn.click();
  assert.equal(doc.getElementById('friendProfileDialog').open, true);
  assert.equal(controller.getState().friends.length, 1);
  assert.equal(controller.getState().searchResults.length, 1);

  // Trigger slow pending operations BEFORE logout
  slowLists = deferred();
  slowSearch = deferred();
  const pendingRefresh = controller.refresh();
  doc.getElementById('userSearchInput').value = 'late_user';
  const pendingSearch = doc.getElementById('userSearchForm').dispatchEvent({ type: 'submit' });

  const prevLoadToken = controller.getState().loadToken;
  const prevSearchToken = controller.getState().searchToken;

  // Fire SIGNED_OUT
  authClient.emit('SIGNED_OUT', null);

  // Synchronous immediate cleanup checks
  const st = controller.getState();
  assert.equal(st.friends.length, 0);
  assert.equal(st.incomingRequests.length, 0);
  assert.equal(st.outgoingRequests.length, 0);
  assert.equal(st.incomingInvites.length, 0);
  assert.equal(st.outgoingInvites.length, 0);
  assert.equal(st.searchResults.length, 0);
  assert.equal(st.searchQuery, '');
  assert.equal(st.activeProfileUser, null);
  assert.equal(st.activeInviteUser, null);
  assert.ok(st.loadToken > prevLoadToken);
  assert.ok(st.searchToken > prevSearchToken);
  assert.equal(doc.getElementById('friendProfileDialog').open, false);
  assert.equal(doc.getElementById('userSearchInput').value, '');
  assert.equal(doc.getElementById('userSearchResults').children.length, 0);
  assert.equal(doc.getElementById('countFriends').textContent, '0');
  assert.equal(doc.getElementById('countIncoming').textContent, '0');
  assert.equal(doc.getElementById('countOutgoing').textContent, '0');
  assert.equal(doc.getElementById('countInvites').textContent, '0');
  assert.equal(doc.getElementById('friendsGlobalBanner').dataset.state, 'auth');

  // Resolve late pending responses after SIGNED_OUT — must NOT repopulate
  slowLists.resolve(ok([{ userId: UUID_2, username: 'alice_a', displayName: 'Алиса А', avatar: '🦊' }]));
  slowSearch.resolve(ok([{ userId: UUID_3, username: 'late_user', displayName: 'Поздний', avatar: '👻' }]));
  await Promise.all([pendingRefresh, pendingSearch]);
  await flushAsync();

  assert.equal(controller.getState().friends.length, 0);
  assert.equal(controller.getState().searchResults.length, 0);
  assert.equal(doc.getElementById('friendsList').textContent.includes('Алиса'), false);
  assert.equal(doc.getElementById('userSearchResults').children.length, 0);

  controller.destroy();
  assert.equal(authClient.unsubscribed, true);
});

test('R-01: switching accounts clears previous user immediately, defers new fetch past onAuthStateChange, and ignores late responses', async () => {
  const { doc, root, win } = createFakeDom();
  const authClient = createMockAuthClient();

  let activeUser = 'A';
  let slowFriendFromA = null;
  let listCalls = 0;

  const api = {
    listFriends: async () => {
      listCalls += 1;
      if (slowFriendFromA && activeUser === 'A') return slowFriendFromA.promise;
      if (activeUser === 'A') {
        return ok([{ userId: UUID_2, username: 'friend_of_a', displayName: 'Друг А', avatar: '🅰️' }]);
      }
      return ok([{ userId: UUID_3, username: 'friend_of_b', displayName: 'Друг Б', avatar: '🅱️' }]);
    },
    listFriendRequests: async () => ok([]),
    listGameInvites: async () => ok([]),
    searchUsers: async () => ok([]),
    sendFriendRequest: async () => ok({ id: UUID_4, status: 'pending' }),
    respondToFriendRequest: async () => ok({ id: UUID_4, status: 'accepted' }),
    removeFriend: async id => ok({ id, status: 'removed' }),
    createGameInvite: async () => ok({ id: UUID_4, status: 'pending', expiresAt: '2026-12-13T20:30:00Z' }),
    respondToGameInvite: async () => ok({ id: UUID_4, status: 'accepted' }),
  };

  const controller = initFriendsPage({ root, api, doc, win, authClient });
  authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
  await flushAsync();
  assert.equal(controller.getState().friends[0].username, 'friend_of_a');

  // TOKEN_REFRESHED for same user must NOT wipe state
  authClient.emit('TOKEN_REFRESHED', { user: { id: UUID_1 } });
  assert.equal(controller.getState().friends.length, 1);

  // Start slow request under A, then switch synchronously to user B
  slowFriendFromA = deferred();
  const lateAPromise = controller.refresh();
  const callsBeforeSwitch = listCalls;
  activeUser = 'B';

  authClient.emit('SIGNED_IN', { user: { id: UUID_4 } });

  // Synchronously cleared & NO API call ran inside onAuthStateChange
  assert.equal(controller.getState().friends.length, 0);
  assert.equal(listCalls, callsBeforeSwitch, 'API calls must be deferred outside onAuthStateChange');
  assert.equal(doc.getElementById('friendsList').textContent.includes('Друг А'), false);

  // Wait for deferred refresh of B, then resolve late response from A
  await flushAsync();
  slowFriendFromA.resolve(ok([{ userId: UUID_2, username: 'friend_of_a', displayName: 'Друг А', avatar: '🅰️' }]));
  await lateAPromise;
  await flushAsync();

  assert.equal(controller.getState().friends.length, 1);
  assert.equal(controller.getState().friends[0].username, 'friend_of_b');
  assert.equal(doc.getElementById('friendsList').textContent.includes('Друг А'), false);

  controller.destroy();
});

test('R-03: expired invitation response refreshes invite list, removes pending actions, shows expired state, and preserves server enforcement', async () => {
  const { doc, root, win } = createFakeDom();
  const inviteId = 'bbbb1111-1111-4111-8111-111111111111';
  let serverStatus = 'pending';
  let inviteListCalls = 0;

  const api = {
    listFriends: async () => ok([{ userId: UUID_2, username: 'dragosh', displayName: 'Драгош', avatar: '🎮' }]),
    listFriendRequests: async () => ok([]),
    listGameInvites: async () => {
      inviteListCalls += 1;
      return ok([
        {
          id: inviteId,
          direction: 'incoming',
          gameId: SUPPORTED_GAME_ID,
          status: serverStatus,
          createdAt: '2026-12-13T18:00:00Z',
          // Even a past timestamp preserves pending buttons if server status is pending (server-side enforcement)
          expiresAt: '2020-01-01T00:00:00Z',
          user: { userId: UUID_2, username: 'dragosh', displayName: 'Драгош', avatar: '🎮' },
        },
      ]);
    },
    searchUsers: async () => ok([]),
    sendFriendRequest: async () => ok({ id: UUID_3, status: 'pending' }),
    respondToFriendRequest: async () => ok({ id: UUID_3, status: 'accepted' }),
    removeFriend: async id => ok({ id, status: 'removed' }),
    createGameInvite: async () => ok({ id: UUID_3, status: 'pending', expiresAt: '2026-12-13T20:30:00Z' }),
    respondToGameInvite: async () => {
      serverStatus = 'expired';
      return fail('EXPIRED');
    },
  };

  const authClient = createMockAuthClient();
  const controller = initFriendsPage({ root, api, doc, win, authClient });
  authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
  await flushAsync();

  const initialButtons = doc.getElementById('incomingGameInvites').querySelectorAll('button');
  assert.equal(initialButtons.length, 2, 'Server status pending keeps buttons until server says expired/EXPIRED');
  const callsBeforeClick = inviteListCalls;

  await initialButtons[0].click();
  await flushAsync();

  assert.ok(inviteListCalls > callsBeforeClick, 'listGameInvites must be refreshed after EXPIRED');
  const afterButtons = doc.getElementById('incomingGameInvites').querySelectorAll('button');
  assert.equal(afterButtons.length, 0, 'Pending actions must be removed from expired invitation');
  assert.match(doc.getElementById('incomingGameInvites').textContent, /Истекло|Expired/);
  assert.equal(doc.getElementById('gameInvitesStatus').dataset.tone, 'error');
  assert.equal(doc.getElementById('gameInvitesStatus').textContent, ERROR_MESSAGES.EXPIRED);

  controller.destroy();
});

test('R-04: clicking search Reset mid-flight increments searchToken, restores button, clears UI, and ignores late search response', async () => {
  const { doc, root, win } = createFakeDom();
  const delayedSearch = deferred();

  const api = {
    listFriends: async () => ok([]),
    listFriendRequests: async () => ok([]),
    listGameInvites: async () => ok([]),
    searchUsers: async () => delayedSearch.promise,
    sendFriendRequest: async () => ok({ id: UUID_3, status: 'pending' }),
    respondToFriendRequest: async () => ok({ id: UUID_3, status: 'accepted' }),
    removeFriend: async id => ok({ id, status: 'removed' }),
    createGameInvite: async () => ok({ id: UUID_3, status: 'pending', expiresAt: '2026-12-13T20:30:00Z' }),
    respondToGameInvite: async () => ok({ id: UUID_3, status: 'accepted' }),
  };

  const authClient = createMockAuthClient();
  const controller = initFriendsPage({ root, api, doc, win, authClient });
  authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
  await flushAsync();

  const input = doc.getElementById('userSearchInput');
  const submit = doc.getElementById('userSearchSubmit');
  const clearBtn = doc.getElementById('userSearchClear');
  input.value = 'delayed_user';
  const submitPromise = doc.getElementById('userSearchForm').dispatchEvent({ type: 'submit' });

  assert.equal(submit.disabled, true);
  const tokenDuringSearch = controller.getState().searchToken;

  await clearBtn.click();
  assert.ok(controller.getState().searchToken > tokenDuringSearch);
  assert.equal(submit.disabled, false);
  assert.equal(input.value, '');
  assert.equal(doc.getElementById('userSearchResults').children.length, 0);

  delayedSearch.resolve(ok([{ userId: UUID_2, username: 'delayed_user', displayName: 'Поздний', avatar: '🐢' }]));
  await submitPromise;
  await flushAsync();

  assert.equal(controller.getState().hasSearched, false);
  assert.equal(controller.getState().searchResults.length, 0);
  assert.equal(doc.getElementById('userSearchResults').children.length, 0);
  assert.equal(doc.getElementById('userSearchStatus').dataset.tone, undefined);

  controller.destroy();
});

test('PROFILE_REQUIRED shows neutral access/profile/review wording in both error helper and page banner', async () => {
  const { doc, root, win } = createFakeDom();
  const api = {
    listFriends: async () => fail('PROFILE_REQUIRED'),
    listFriendRequests: async () => fail('PROFILE_REQUIRED'),
    listGameInvites: async () => fail('PROFILE_REQUIRED'),
    searchUsers: async () => fail('PROFILE_REQUIRED'),
    sendFriendRequest: async () => fail('PROFILE_REQUIRED'),
    respondToFriendRequest: async () => fail('PROFILE_REQUIRED'),
    removeFriend: async id => fail('PROFILE_REQUIRED'),
    createGameInvite: async () => fail('PROFILE_REQUIRED'),
    respondToGameInvite: async () => fail('PROFILE_REQUIRED'),
  };

  const authClient = createMockAuthClient();
  const controller = initFriendsPage({ root, api, doc, win, authClient });
  authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
  await flushAsync();

  assert.equal(doc.getElementById('friendsGlobalBanner').dataset.state, 'auth');
  assert.match(doc.getElementById('friendsGlobalTitle').textContent, /Раздел друзей сейчас недоступен|Friends section is currently unavailable/);
  assert.match(doc.getElementById('friendsGlobalText').textContent, /недоступен раздел друзей|currently unavailable for this account/);
  assert.match(doc.getElementById('friendsGlobalText').textContent, /проверка статуса аккаунта|account status review/);
  assert.doesNotMatch(doc.getElementById('friendsGlobalText').textContent, /Заполни профиль/i);

  controller.destroy();
});


/* Sprint 04C.1: exercise the public controller, including the period before
 * Supabase delivers its first session. No network or wall-clock delays. */
function authRegressionFixture(t) {
  const { doc, root, win } = createFakeDom();
  const authClient = createMockAuthClient();
  const calls = [];
  const previous = [
    { userId: UUID_3, username: 'first_a', displayName: 'First A', avatar: '🦊' },
    { userId: UUID_4, username: 'second_a', displayName: 'Second A', avatar: '🦉' },
  ];
  const current = { userId: UUID_5, username: 'only_b', displayName: 'Only B', avatar: '🐼' };
  // Before initialization, simulate a stale SDK cache belonging to A.
  let sessionId;
  const api = Object.fromEntries(REQUIRED_API_METHODS.map(method => [method, async () => {
    calls.push({ method, sessionId });
    if (method === 'listFriends') return ok(sessionId === UUID_2 ? [current] : previous);
    if (method === 'listFriendRequests' || method === 'listGameInvites') return ok([]);
    assert.fail('Unexpected API call: ' + method);
  }]));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = initFriendsPage({ root, doc, win, api, authClient });
  t.after(() => controller.destroy());
  const turn = () => new Promise(resolve => setImmediate(resolve));
  return {
    controller, calls, previous, current,
    el: id => doc.getElementById(id),
    emit(event, id) {
      sessionId = id;
      authClient.emit(event, id ? { user: { id } } : null);
    },
    ready() {
      win.DragosFriendsAPI = api;
      for (const fn of win.listeners.get('dragos-friends-api-ready') || []) fn();
    },
    async settle() {
      // Drain promises, then run the controller's deferred auth refresh.
      await turn();
      t.mock.timers.tick(1);
      await turn();
    },
  };
}

for (const event of ['SIGNED_OUT', 'SIGNED_IN']) {
  test('S-01: scrub both dialog DOMs on ' + (event === 'SIGNED_OUT' ? 'logout' : 'A -> B'), async t => {
    const { el, previous, emit, settle } = authRegressionFixture(t);
    emit('INITIAL_SESSION', UUID_1);
    await settle();
    const [first, second] = previous;
    const buttons = el('friendsList').querySelectorAll('button');
    await buttons.find(b => /^(Профиль|Profile)$/.test(b.textContent)).click();
    assert.equal(el('friendProfileDialog').open, true);
    // Simulate a second action via the fake DOM to populate both dialogs.
    await buttons.filter(b => /^(Позвать в игру|Invite to play)$/.test(b.textContent))[1].click();
    assert.equal(el('gameInviteDialog').open, true);

    const fields = ['profileDialogAvatar', 'profileDialogTitle', 'profileDialogHandle',
      'profileDialogMeta', 'inviteDialogAvatar', 'inviteDialogRecipient'];
    const contents = () => fields.map(id => el(id).textContent.trim());
    const before = contents();
    assert.deepEqual(before.slice(0, 3), [first.avatar, first.displayName, '@' + first.username]);
    assert.ok(before[3].length > 0);
    assert.equal(before[4], second.avatar);
    assert.ok(before[5].includes(second.displayName) && before[5].includes('@' + second.username));

    emit(event, event === 'SIGNED_OUT' ? null : UUID_2);
    function snapshot() {
      return {
        open: ['friendProfileDialog', 'gameInviteDialog'].filter(id => el(id).open),
        // Empty content or the original non-personal HTML placeholders only.
        stale: fields.filter((id, i) => {
          const value = el(id).textContent.trim();
          const defaults = [
            ['🐾'],
            ['Профиль', 'Profile'],
            ['@username'],
            [''],
            ['🎮'],
            ['@friend'],
          ][i];
          return value !== '' && !defaults.includes(value);
        }),
      };
    }
    const immediate = snapshot();
    await settle();
    const clean = { open: [], stale: [] };
    assert.deepEqual({ immediate, settled: snapshot() }, { immediate: clean, settled: clean });
  });
}

for (const initialId of [UUID_2, null]) {
  test('S-02: delayed INITIAL_SESSION ' + (initialId ? 'for B' : 'signed out'), async t => {
    const { controller, calls, current, el, emit, ready, settle } = authRegressionFixture(t);
    const observations = {};
    function record(stage) {
      observations[stage] = {
        calls: calls.splice(0).map(c => c.method),
        rows: controller.getState().friends.map(user => user.username),
        visibleA: /first_a|second_a|First A|Second A/.test(el('friendsList').textContent),
      };
    }
    await settle();
    record('startup');
    ready();
    await settle();
    record('apiReady');
    await controller.refresh();
    await settle();
    record('publicRefresh');

    emit('INITIAL_SESSION', initialId);
    await settle();
    if (initialId) {
      assert.ok(calls.every(call => call.sessionId === initialId));
      observations.afterSession = {
        methods: [...new Set(calls.map(c => c.method))].sort(),
        rows: controller.getState().friends.map(user => user.username),
        visibleB: el('friendsList').textContent.includes(current.username),
        visibleA: /first_a|second_a|First A|Second A/.test(el('friendsList').textContent),
      };
    } else {
      record('signedOut');
      ready();
      await settle();
      record('signedOutReady');
      await controller.refresh();
      await settle();
      record('signedOutRefresh');
    }
    const empty = { calls: [], rows: [], visibleA: false };
    assert.deepEqual(observations, {
      startup: empty, apiReady: empty, publicRefresh: empty,
      ...(initialId ? { afterSession: {
        methods: ['listFriendRequests', 'listFriends', 'listGameInvites'],
        rows: [current.username], visibleB: true, visibleA: false,
      } } : { signedOut: empty, signedOutReady: empty, signedOutRefresh: empty }),
    });
  });
}

test('no personalized reads or actions when the shared auth client is missing or fails', async t => {
  for (const loadAuthClient of [null, async () => ({}), async () => { throw Error('offline'); },
    async () => ({ client: {auth:{onAuthStateChange() { throw Error('subscription'); }}} })]) {
    const { doc, root, win } = createFakeDom();
    const calls = [];
    const api = Object.fromEntries(REQUIRED_API_METHODS.map(method => [method, async () => {
      calls.push(method);
      return ok([]);
    }]));
    const controller = initFriendsPage({ root, api, doc, win, loadAuthClient });
    t.after(() => controller.destroy());
    await new Promise(resolve => setImmediate(resolve));
    win.DragosFriendsAPI = api;
    for (const fn of win.listeners.get('dragos-friends-api-ready') || []) fn();
    await controller.refresh();
    doc.getElementById('userSearchInput').value = 'alice';
    await doc.getElementById('userSearchForm').dispatchEvent({type: 'submit'});
    assert.equal(controller.getState().authStatus, 'signed_out');
    assert.equal(doc.getElementById('userSearchSubmit').disabled, true);
    assert.deepEqual(calls, []);
  }
});

test('D-01: PROFILE_REQUIRED and AUTH_REQUIRED close open room/dialogs, drop mixed RPC lists and late searches, and disable social controls while keeping refresh retryable', async () => {
  for (const authCode of ['PROFILE_REQUIRED', 'AUTH_REQUIRED']) {
    const { doc, root, win } = createFakeDom();
    const authClient = createMockAuthClient();
    let roomOpen = false;
    let roomCloseCalls = 0;
    let inboxResetCalls = 0;
    win.DragosFriendRoom = {
      open() { roomOpen = true; },
      close() { roomOpen = false; roomCloseCalls += 1; },
    };
    win.DragosFriendInbox = {
      refresh() {},
      reset() { inboxResetCalls += 1; },
    };

    let mode = 'ok';
    let delayedSearch = null;
    const peer = { userId: UUID_2, username: 'bobby', displayName: 'Bobby', avatar: '🦊' };
    const api = {
      listFriends: async () => ok([peer]),
      listFriendRequests: async () =>
        mode === 'mixed_fail'
          ? ok([{ id: UUID_3, direction: 'incoming', createdAt: '2026-12-14T00:00:00Z', user: peer }])
          : mode === 'ok'
            ? ok([])
            : fail(authCode),
      // In mixed_fail mode, listFriends and listFriendRequests succeed while listGameInvites fails with authCode
      listGameInvites: async () =>
        mode === 'ok'
          ? ok([{
              id: UUID_4,
              direction: 'outgoing',
              gameId: SUPPORTED_GAME_ID,
              status: 'accepted',
              createdAt: '2026-12-14T00:00:00Z',
              expiresAt: '2026-12-14T00:15:00Z',
              user: peer,
            }])
          : fail(authCode),
      searchUsers: async () => (delayedSearch ? delayedSearch.promise : ok([peer])),
      sendFriendRequest: async () => ok({ id: UUID_3, status: 'pending' }),
      respondToFriendRequest: async () => ok({ id: UUID_3, status: 'accepted' }),
      removeFriend: async id => ok({ id, status: 'removed' }),
      createGameInvite: async () => ok({ id: UUID_4, status: 'pending', expiresAt: '2026-12-14T00:15:00Z' }),
      respondToGameInvite: async () => ok({ id: UUID_4, status: 'accepted' }),
    };

    const controller = initFriendsPage({ root, api, doc, win, authClient });
    authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
    await flushAsync();

    // Populate search results, open profile modal, and open friend room
    doc.getElementById('userSearchInput').value = 'bobby';
    await doc.getElementById('userSearchForm').dispatchEvent({ type: 'submit' });
    assert.equal(controller.getState().searchResults.length, 1);

    const openRoomBtn = doc.getElementById('outgoingGameInvites').querySelectorAll('button')
      .find(b => /^(Открыть партию|Open match)$/.test(b.textContent));
    await openRoomBtn.click();
    assert.equal(roomOpen, true);

    const profileBtn = doc.getElementById('friendsList').querySelectorAll('button')
      .find(b => /^(Профиль|Profile)$/.test(b.textContent));
    await profileBtn.click();
    assert.equal(doc.getElementById('friendProfileDialog').open, true);

    // Start an in-flight search right before mixed fulfilled/authFailure refresh completes
    delayedSearch = deferred();
    doc.getElementById('userSearchInput').value = 'late_bobby';
    const pendingSearch = doc.getElementById('userSearchForm').dispatchEvent({ type: 'submit' });

    mode = 'mixed_fail';
    const prevRoomCloses = roomCloseCalls;
    const prevInboxResets = inboxResetCalls;
    await controller.refresh();

    // Even with mixed fulfilled RPCs, auth failure must wipe all lists, close room & dialogs, and disable controls
    const st = controller.getState();
    assert.equal(roomOpen, false);
    assert.ok(roomCloseCalls > prevRoomCloses);
    assert.ok(inboxResetCalls > prevInboxResets);
    assert.equal(doc.getElementById('friendProfileDialog').open, false);
    assert.deepEqual(st.friends, []);
    assert.deepEqual(st.incomingRequests, []);
    assert.deepEqual(st.outgoingInvites, []);
    assert.deepEqual(st.searchResults, []);
    assert.equal(doc.getElementById('userSearchInput').value, '');
    assert.equal(doc.getElementById('userSearchResults').children.length, 0);
    assert.equal(doc.getElementById('userSearchInput').disabled, true);
    assert.equal(doc.getElementById('userSearchSubmit').disabled, true);
    assert.equal(doc.getElementById('inviteFriendSelect').disabled, true);
    assert.equal(doc.getElementById('inviteGameSelect').disabled, true);
    assert.equal(doc.getElementById('quickGameInviteSubmit').disabled, true);
    assert.equal(doc.getElementById('friendsRefresh').disabled, false, 'Manual refresh stays clickable to retry');
    assert.equal(doc.getElementById('friendsGlobalBanner').dataset.state, 'auth');
    assert.equal(doc.getElementById('userSearchStatus').textContent, ERROR_MESSAGES[authCode]);

    // Late search resolution must NOT repopulate results or re-enable searchSubmit
    delayedSearch.resolve(ok([peer]));
    await pendingSearch;
    await flushAsync();
    assert.equal(controller.getState().searchResults.length, 0);
    assert.equal(doc.getElementById('userSearchResults').children.length, 0);
    assert.equal(doc.getElementById('userSearchSubmit').disabled, true);

    // Recovery via manual refresh (or TOKEN_REFRESHED for AUTH_REQUIRED) restores normal state
    delayedSearch = null;
    mode = 'ok';
    if (authCode === 'AUTH_REQUIRED') {
      authClient.emit('TOKEN_REFRESHED', { user: { id: UUID_1 } });
      await flushAsync();
    } else {
      await doc.getElementById('friendsRefresh').click();
      await flushAsync();
    }
    assert.equal(controller.getState().friends.length, 1);
    assert.equal(doc.getElementById('userSearchInput').disabled, false);
    assert.equal(doc.getElementById('userSearchSubmit').disabled, false);
    assert.equal(doc.getElementById('friendsGlobalBanner').dataset.state, 'ready');

    controller.destroy();
  }
});

test('D-04 & D-06: RATE_LIMITED surfaces localized cooldown error and expired accepted room omits dead open-room button', async () => {
  await assert.rejects(
    () => callFriendsApi({ sendFriendRequest: async () => fail('RATE_LIMITED') }, 'sendFriendRequest', 'bobby'),
    err => err instanceof FriendsApiError && err.code === 'RATE_LIMITED' && formatUserError(err) === ERROR_MESSAGES.RATE_LIMITED
  );

  const { doc, root, win } = createFakeDom();
  const authClient = createMockAuthClient();
  const peer = { userId: UUID_2, username: 'bobby', displayName: 'Bobby', avatar: '🦊' };
  const api = {
    listFriends: async () => ok([peer]),
    listFriendRequests: async () => ok([]),
    listGameInvites: async () => ok([{
      id: UUID_4,
      direction: 'outgoing',
      gameId: SUPPORTED_GAME_ID,
      status: 'expired',
      createdAt: '2026-12-14T00:00:00Z',
      expiresAt: '2026-12-14T00:30:00Z',
      user: peer,
    }]),
    searchUsers: async () => ok([peer]),
    sendFriendRequest: async () => fail('RATE_LIMITED'),
    respondToFriendRequest: async () => ok({ id: UUID_3, status: 'accepted' }),
    removeFriend: async id => ok({ id, status: 'removed' }),
    createGameInvite: async () => ok({ id: UUID_4, status: 'pending', expiresAt: '2026-12-14T00:15:00Z' }),
    respondToGameInvite: async () => ok({ id: UUID_4, status: 'accepted' }),
  };

  const controller = initFriendsPage({ root, api, doc, win, authClient });
  authClient.emit('INITIAL_SESSION', { user: { id: UUID_1 } });
  await flushAsync();

  const outgoingText = doc.getElementById('outgoingGameInvites').textContent;
  assert.match(outgoingText, /Истекло|Expired/);
  assert.doesNotMatch(outgoingText, /Открыть партию|Open match/);
  assert.equal(doc.getElementById('outgoingGameInvites').querySelectorAll('button').length, 0);

  controller.destroy();
});
