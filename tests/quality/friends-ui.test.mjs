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
  formatUserError,
  getMissingApiMethods,
  hasFriendsApi,
  isAuthError,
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
  assert.match(friendsHtml, /js\/friends-ui\.js\?v=42-2/);

  // Only games/tic-tac-toe-online.js is supported in Sprint 04A
  assert.equal(SUPPORTED_GAME_ID, 'games/tic-tac-toe-online.js');
  assert.deepEqual(IMPLEMENTED_GAMES.map(g => g.id), ['games/tic-tac-toe-online.js']);
  assert.doesNotMatch(friendsJs, /'tic-tac-toe'|button\.html|Кнопка бессмысленности/);
  assert.doesNotMatch(friendsHtml, /Кнопка бессмысленности|шашк|морской\s+бой|мафи|пиксель/i);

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
  assert.match(friendsHtml, /href="css\/friends\.css\?v=42-2"/);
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

  // 2. Authentication failures (AUTH_REQUIRED, PROFILE_REQUIRED)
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
  assert.equal(invites.incoming[0].gameMeta.href, 'games.html#game');
  assert.equal(invites.outgoing.length, 1);
  assert.equal(invites.outgoing[0].gameMeta.supported, false);
  assert.equal(invites.outgoing[0].gameMeta.href, '');
  assert.equal(resolveGameMeta('games/tic-tac-toe-online.js').supported, true);
  assert.equal(resolveGameMeta('tic-tac-toe').supported, false);
});
