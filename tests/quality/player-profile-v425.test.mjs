import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { AVATAR_CATEGORIES, isProfileAvatar } from '../../js/avatar-picker.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readRepo = rel => readFile(join(repoRoot, rel), 'utf8');

async function importWithStubbedSession(relPath) {
  const fullPath = join(repoRoot, relPath);
  const dir = dirname(fullPath);
  let src = await readFile(fullPath, 'utf8');
  src = src.replace(
    /import\s*\{\s*client\s*\}\s*from\s*['"]\.\/community-session\.js['"];?/,
    'const client = null;'
  );
  src = src.replace(
    /(from\s*['"])(\.\/[^'"]+)(['"])/g,
    (_, pre, spec, post) => pre + pathToFileURL(resolve(dir, spec)).href + post
  );
  return import('data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64'));
}

const accountMod = await importWithStubbedSession('js/account.js');
const statsMod = await importWithStubbedSession('js/my-statistics.js');

test('deriveVerificationFlags maps only factual verification fields without conflating identity', () => {
  assert.deepEqual(accountMod.deriveVerificationFlags(), {
    isOwner: false,
    emailConfirmed: false,
    chatVerified: false,
  });

  assert.deepEqual(
    accountMod.deriveVerificationFlags({
      user: { email: 'a@example.test', email_confirmed_at: '2026-01-01T00:00:00Z' },
      isOwner: false,
      canChat: false,
    }),
    { isOwner: false, emailConfirmed: true, chatVerified: false }
  );

  // Unconfirmed email + chat access enabled: emailConfirmed stays false, chatVerified is true.
  assert.deepEqual(
    accountMod.deriveVerificationFlags({
      user: { email: 'b@example.test', email_confirmed_at: null },
      isOwner: false,
      canChat: true,
    }),
    { isOwner: false, emailConfirmed: false, chatVerified: true }
  );

  // Non-boolean truthy values for isOwner/canChat are rejected strictly.
  assert.deepEqual(
    accountMod.deriveVerificationFlags({
      user: { email_confirmed_at: '' },
      isOwner: 'yes',
      canChat: 1,
    }),
    { isOwner: false, emailConfirmed: false, chatVerified: false }
  );

  assert.deepEqual(
    accountMod.deriveVerificationFlags({
      user: { email_confirmed_at: '2026-04-01T12:00:00Z' },
      isOwner: true,
      canChat: true,
    }),
    { isOwner: true, emailConfirmed: true, chatVerified: true }
  );
});

test('parseButtonStats returns truthful rank/clicks and unavailable on errors (no fake zero)', () => {
  assert.deepEqual(
    statsMod.parseButtonStats({ data: { mine: 42, place: 3 }, error: null }),
    { status: 'ok', clicks: 42, place: 3 }
  );
  assert.deepEqual(
    statsMod.parseButtonStats({ data: { mine: 0, place: null }, error: null }),
    { status: 'ok', clicks: 0, place: null }
  );
  assert.deepEqual(
    statsMod.parseButtonStats({ data: null, error: { code: 'REQUEST_FAILED' } }),
    { status: 'unavailable' }
  );
  assert.deepEqual(
    statsMod.parseButtonStats({ data: { mine: -1, place: 1 }, error: null }),
    { status: 'unavailable' }
  );
  assert.deepEqual(
    statsMod.parseButtonStats({ data: { mine: 5, place: 0 }, error: null }),
    { status: 'unavailable' }
  );
  assert.deepEqual(statsMod.parseButtonStats(null), { status: 'unavailable' });
});

test('parseFriendMatches parses friends X/O record and never fabricates zero on failure', () => {
  assert.deepEqual(
    statsMod.parseFriendMatches({ data: { wins: 4, draws: 1, losses: 2 }, error: null }),
    { status: 'ok', wins: 4, draws: 1, losses: 2, total: 7 }
  );
  assert.deepEqual(
    statsMod.parseFriendMatches({ data: { wins: 0, draws: 0, losses: 0 }, error: null }),
    { status: 'ok', wins: 0, draws: 0, losses: 0, total: 0 }
  );
  assert.deepEqual(
    statsMod.parseFriendMatches({ data: null, error: { code: 'UNAVAILABLE' } }),
    { status: 'unavailable' }
  );
  assert.deepEqual(
    statsMod.parseFriendMatches({ data: { wins: 1, draws: 'bad', losses: 0 }, error: null }),
    { status: 'unavailable' }
  );
});

test('parseBattleshipStats parses real battleship stats RPC and rejects errors cleanly', () => {
  assert.deepEqual(
    statsMod.parseBattleshipStats({ data: { wins: 5, losses: 3, abandoned: 1 }, error: null }),
    { status: 'ok', wins: 5, losses: 3, abandoned: 1, total: 9 }
  );
  assert.deepEqual(
    statsMod.parseBattleshipStats({ data: { wins: 0, losses: 0 }, error: null }),
    { status: 'ok', wins: 0, losses: 0, abandoned: 0, total: 0 }
  );
  assert.deepEqual(
    statsMod.parseBattleshipStats({ data: null, error: { code: 'RPC_MISSING' } }),
    { status: 'unavailable' }
  );
  assert.deepEqual(
    statsMod.parseBattleshipStats({ data: { wins: -2, losses: 1, abandoned: 0 }, error: null }),
    { status: 'unavailable' }
  );
});

test('readLocalChessHandles reads account-scoped chess handles and sanitizes invalid values', () => {
  const backing = new Map();
  const storage = { getItem: k => (backing.has(k) ? backing.get(k) : null) };

  backing.set('dragos.chess.user-1', JSON.stringify({ chesscom: 'Hikaru_01', lichess: 'DrNykterstein' }));
  backing.set('dragos.chess.user-2', JSON.stringify({ chesscom: '<script>', lichess: 'valid-user' }));
  backing.set('dragos.chess.user-bad', '{not-json');

  assert.deepEqual(statsMod.readLocalChessHandles('user-1', storage), {
    chesscom: 'Hikaru_01',
    lichess: 'DrNykterstein',
  });
  assert.deepEqual(statsMod.readLocalChessHandles('user-2', storage), {
    chesscom: null,
    lichess: 'valid-user',
  });
  assert.deepEqual(statsMod.readLocalChessHandles('user-3', storage), {
    chesscom: null,
    lichess: null,
  });
  assert.deepEqual(statsMod.readLocalChessHandles('user-bad', storage), {
    chesscom: null,
    lichess: null,
  });
  assert.deepEqual(statsMod.readLocalChessHandles(null, storage), {
    chesscom: null,
    lichess: null,
  });
});

test('avatar catalog validates profile emojis and rejects arbitrary strings', () => {
  assert.ok(AVATAR_CATEGORIES.length >= 5);
  assert.equal(isProfileAvatar('🐾'), true);
  assert.equal(isProfileAvatar('♟️'), true);
  assert.equal(isProfileAvatar('🚀'), true);
  assert.equal(isProfileAvatar(''), false);
  assert.equal(isProfileAvatar('<img src=x>'), false);
  assert.equal(isProfileAvatar('A'), false);
});

test('profile HTML/JS contracts keep public/private separation, demo markers, and safe DOM rendering', async () => {
  const [html, accountJs, pickerJs, statsJs] = await Promise.all([
    readRepo('account.html'),
    readRepo('js/account.js'),
    readRepo('js/avatar-picker.js'),
    readRepo('js/my-statistics.js'),
  ]);

  // Public hero card, stats cards, guest card, and private settings section exist and are separate.
  assert.match(html, /id="guestAccountCard"/);
  assert.match(html, /id="playerProfileHero"/);
  assert.match(html, /id="mineStatsCards"/);
  assert.match(html, /data-stat-game="button"/);
  assert.match(html, /data-stat-game="xo"/);
  assert.match(html, /data-stat-game="battleship"/);
  assert.match(html, /data-stat-game="chess"/);
  assert.match(html, /id="accountPrivateSection"/);

  // Private status/settings must appear after the public hero card (not mixed inside it).
  const heroEnd = html.indexOf('</section>', html.indexOf('id="playerProfileHero"'));
  const privateStart = html.indexOf('id="accountPrivateSection"');
  const statusPos = html.indexOf('id="accountStatus"');
  const formPos = html.indexOf('id="communityProfile"');
  assert.ok(heroEnd > 0 && privateStart > heroEnd, 'Private section must follow public hero card');
  assert.ok(statusPos > privateStart && formPos > privateStart, 'Private email/status and edit form must live inside #accountPrivateSection');

  // Preserve preview/demo-build.mjs and stage3 contracts.
  assert.match(html, /<header class="site-navigation">/);
  assert.match(html, /Войти через Google/);
  assert.match(accountJs, /const returnTo = 'https:\/\/dragosvsegda\.online\/account\.html';/);
  assert.match(accountJs, /community_respond_support_request/);
  assert.match(accountJs, /community_revoke_support_request/);

  // No innerHTML in profile scripts.
  for (const [name, src] of [['account.js', accountJs], ['avatar-picker.js', pickerJs], ['my-statistics.js', statsJs]]) {
    assert.doesNotMatch(src, /\.innerHTML\b/, `${name} must not use innerHTML`);
  }
});
