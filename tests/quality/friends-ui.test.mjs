import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  IMPLEMENTED_GAMES,
  REQUIRED_API_METHODS,
  formatUserError,
  getMissingApiMethods,
  hasFriendsApi,
  normalizeFriendRequests,
  normalizeFriendsList,
  normalizeGameInvites,
  normalizeSearchQuery,
  normalizeUser,
  resolveGameMeta,
  safeGameHref,
} from '../../js/friends-ui.js';

const friendsHtml = readFileSync('friends.html', 'utf8');
const friendsCss = readFileSync('css/friends.css', 'utf8');
const friendsJs = readFileSync('js/friends-ui.js', 'utf8');

test('friends page uses safe DOM creation without innerHTML or mock users in production code', () => {
  assert.doesNotMatch(friendsJs, /\.innerHTML\s*=/);
  assert.doesNotMatch(friendsJs, /insertAdjacentHTML/);
  assert.doesNotMatch(friendsJs, /mockUsers|fakeUsers|demoFriends/i);
  assert.doesNotMatch(friendsHtml, /mockUsers|fakeUsers|demoFriends/i);
  assert.match(friendsJs, /window\.DragosFriendsAPI/);
  for (const method of REQUIRED_API_METHODS) {
    assert.ok(friendsJs.includes(method), `Missing API method reference: ${method}`);
  }
});

test('friends page excludes unimplemented games and private messaging forms', () => {
  const gameIds = IMPLEMENTED_GAMES.map(game => game.id).sort();
  assert.deepEqual(gameIds, ['button', 'tic-tac-toe']);
  for (const unimplemented of [/шашк/i, /морской\s+бой/i, /шахмат/i, /мафи/i, /пиксель\s*батл/i]) {
    assert.doesNotMatch(friendsHtml, unimplemented);
    assert.doesNotMatch(friendsJs, unimplemented);
  }
  assert.match(friendsHtml, /Когда-нибудь в будущем здесь можно будет переписываться с друзьями/);
  assert.doesNotMatch(friendsHtml, /<textarea|sendPrivateMessage|directMessageInput/i);
});

test('friends page preserves v4.1 head metadata, reduced-motion support, and responsive rules', () => {
  assert.match(friendsHtml, /href="css\/style\.css\?v=ux41"/);
  assert.match(friendsHtml, /href="css\/friends\.css\?v=42-1"/);
  assert.match(friendsHtml, /src="js\/account-indicator\.js\?v=ux31"/);
  assert.match(friendsHtml, /src="js\/friends-ui\.js\?v=42-1"/);
  assert.match(friendsCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(friendsCss, /max-width:\s*359px/);
});

test('API contract detection checks all nine required methods', () => {
  assert.equal(hasFriendsApi(null), false);
  assert.equal(getMissingApiMethods({}).length, 9);

  const partial = { searchUsers: async () => [], listFriends: async () => [] };
  assert.equal(hasFriendsApi(partial), false);
  assert.equal(getMissingApiMethods(partial).length, 7);

  const fullMock = Object.fromEntries(REQUIRED_API_METHODS.map(name => [name, async () => []]));
  assert.equal(hasFriendsApi(fullMock), true);
  assert.deepEqual(getMissingApiMethods(fullMock), []);
});

test('pure normalizers handle camelCase, snake_case, and safe URL filtering', () => {
  assert.equal(normalizeSearchQuery('  @@dragosh  '), 'dragosh');

  const user = normalizeUser({
    user_id: 'u-1',
    username: '@alex',
    display_name: 'Алекс',
    avatar: '🦊',
    is_owner: false,
  });
  assert.equal(user.userId, 'u-1');
  assert.equal(user.username, 'alex');
  assert.equal(user.displayName, 'Алекс');
  assert.equal(user.avatar, '🦊');

  const friends = normalizeFriendsList({
    friends: [{ friend: { id: 'u-2', username: 'mira', displayName: 'Мира', avatar: '🌙' } }],
  });
  assert.equal(friends.length, 1);
  assert.equal(friends[0].username, 'mira');

  const reqs = normalizeFriendRequests({
    incoming: [{ id: 'req-1', from_user: { id: 'u-3', username: 'nik', display_name: 'Ник' } }],
    outgoing: [{ request_id: 'req-2', status: 'pending', to_user: { id: 'u-4', username: 'vika', display_name: 'Вика' } }],
  });
  assert.equal(reqs.incoming.length, 1);
  assert.equal(reqs.incoming[0].requestId, 'req-1');
  assert.equal(reqs.outgoing.length, 1);
  assert.equal(reqs.outgoing[0].user.username, 'vika');

  const invites = normalizeGameInvites([
    { id: 'inv-1', direction: 'incoming', game_id: 'tic_tac_toe', status: 'pending', from_user: { id: 'u-2', username: 'mira' } },
    { id: 'inv-2', direction: 'outgoing', gameId: 'button', status: 'accepted', joinUrl: 'javascript:alert(1)', toUser: { id: 'u-5', username: 'leo' } },
  ]);
  assert.equal(invites.incoming.length, 1);
  assert.equal(invites.incoming[0].gameId, 'tic-tac-toe');
  assert.equal(invites.incoming[0].joinUrl, 'games.html#game');
  assert.equal(invites.outgoing.length, 1);
  assert.equal(invites.outgoing[0].joinUrl, 'button.html');

  assert.equal(resolveGameMeta('tic-tac-toe').href, 'games.html#game');
  assert.equal(resolveGameMeta('button').href, 'button.html');
  assert.equal(safeGameHref('javascript:alert(1)', 'button'), 'button.html');
  assert.equal(safeGameHref('data:text/html,xss', 'tic-tac-toe'), 'games.html#game');
  assert.equal(safeGameHref('https://dragosvsegda.online/games.html', 'tic-tac-toe'), 'https://dragosvsegda.online/games.html');

  assert.match(formatUserError({ status: 401, message: 'Unauthorized' }), /войти в аккаунт/i);
  assert.match(formatUserError(new Error('not supported')), /не поддерживается/i);
});
