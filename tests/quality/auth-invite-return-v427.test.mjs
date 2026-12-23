import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import {
  AUTH_INVITE_STORAGE_KEY,
  INVITE_RETURN_ROUTES,
  INVITE_RETURN_TTL_MS,
  bindPendingInviteToUser,
  buildSafeInviteDestination,
  clearPendingInvite,
  isRecoveryContext,
  loadPendingInvite,
  parseAccountInvite,
  savePendingInvite,
  validateStoredInvite,
  withinInviteLifetime,
} from '../../js/auth-invite-return.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const readRepo = rel => readFile(join(repoRoot, rel), 'utf8');

const ROOM_ID = 'abcde123-0000-4000-8000-000000000abc';
const CODE = '000034';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    size: () => map.size,
  };
}

test('allowlisted routes parse canonical invites for xo, battleship, and chess preserving leading zeros', () => {
  const now = 1_700_000_000_000;
  for (const route of INVITE_RETURN_ROUTES) {
    const hash = `#join=${route.game}.${ROOM_ID.toUpperCase()}.${CODE}`;
    const parsed = parseAccountInvite(`?from=${route.tag}`, hash, now);
    assert.equal(parsed?.status, 'ok', `Expected ok for ${route.tag}`);
    assert.deepEqual(parsed.invite, {
      v: 1,
      tag: route.tag,
      path: route.path,
      game: route.game,
      roomId: ROOM_ID,
      code: CODE,
      createdAt: now,
      expiresAt: now + INVITE_RETURN_TTL_MS,
      boundUserId: null,
    });
    assert.equal(
      buildSafeInviteDestination(parsed.invite, now + 1000),
      `${route.path}#join=${route.game}.${ROOM_ID}.${CODE}`
    );
  }
  // Normal account visit returns null.
  assert.equal(parseAccountInvite('', ''), null);
  assert.equal(parseAccountInvite('?code=pkce-123', ''), null);
});

test('open redirects, path/game mismatches, and malformed room IDs or codes are strictly rejected', () => {
  const xoHash = `#join=xo.${ROOM_ID}.${CODE}`;
  const seaHash = `#join=battleship.${ROOM_ID}.${CODE}`;

  // Open redirects & forbidden params
  for (const search of [
    '?next=https://evil.example',
    '?redirect=//evil.example/games.html',
    '?returnTo=javascript:alert(1)',
    '?from=games&next=https://evil.example',
    '?from=games&redirect=//evil.example',
    '?url=https://evil.example',
    '?from=//evil.example',
    '?from=/\\evil.example',
    '?from=../account.html',
    '?from=account',
    '?from=%67ames',
    '?from=games&from=games',
    '?from=games&extra=1',
  ]) {
    const res = parseAccountInvite(search, xoHash);
    assert.equal(res?.status, 'invalid', `Expected invalid for search=${search}`);
  }

  // Mismatched game vs route
  assert.equal(parseAccountInvite('?from=chess', xoHash)?.status, 'invalid');
  assert.equal(parseAccountInvite('?from=games', seaHash)?.status, 'invalid');
  assert.equal(parseAccountInvite('?from=battleship', xoHash)?.status, 'invalid');

  // Missing ?from= or malformed #join=
  for (const hash of [
    '',
    '#other',
    xoHash + '\n',
    xoHash + '#',
    xoHash + '0',
    `#join=xo.not-a-uuid.${CODE}`,
    `#join=xo.${ROOM_ID}.12345`,
    `#join=xo.${ROOM_ID}.12a456`,
    `#join=xo.${ROOM_ID}.１２３４５６`,
    `#join=unknown.${ROOM_ID}.${CODE}`,
  ]) {
    assert.equal(parseAccountInvite('?from=games', hash)?.status, 'invalid', `Expected invalid for hash=${hash}`);
  }
  assert.equal(parseAccountInvite('', xoHash)?.status, 'invalid');

  // Tampered stored payload cannot escape allowlist
  const valid = parseAccountInvite('?from=chess', `#join=chess.${ROOM_ID}.${CODE}`, 1000).invite;
  for (const patch of [
    { path: 'https://evil.example/chess.html' },
    { path: '//evil.example/chess.html' },
    { path: 'account.html' },
    { path: 'games.html' }, // mismatched with tag=chess
    { game: 'xo' },
    { roomId: ' ' + ROOM_ID },
    { code: 34 },
    { code: '12345' },
    { v: 2 },
  ]) {
    assert.equal(validateStoredInvite({ ...valid, ...patch }, 1000).ok, false);
    assert.equal(buildSafeInviteDestination({ ...valid, ...patch }, 1000), null);
  }
});

test('password recovery context is strictly isolated from invite transfer', () => {
  const xoHash = `#join=xo.${ROOM_ID}.${CODE}`;
  assert.equal(isRecoveryContext('?flow=recovery', ''), true);
  assert.equal(isRecoveryContext('?flow=recovery&code=abc', ''), true);
  assert.equal(isRecoveryContext('', '#access_token=abc&type=recovery'), true);
  assert.equal(isRecoveryContext('?from=games', xoHash), false);

  assert.equal(parseAccountInvite('?flow=recovery', xoHash)?.status, 'recovery_blocked');
  assert.equal(parseAccountInvite('?flow=recovery&from=games', xoHash)?.status, 'recovery_blocked');
  assert.equal(parseAccountInvite('?from=games', '#type=recovery')?.status, 'recovery_blocked');
});

test('expiry boundary, clock rollback, account binding, and account-switch cleanup work safely', () => {
  const t0 = 1_700_000_000_000;
  assert.equal(withinInviteLifetime(t0, t0 + INVITE_RETURN_TTL_MS, t0 - 1), false);
  assert.equal(withinInviteLifetime(t0, t0 + INVITE_RETURN_TTL_MS, t0), true);
  assert.equal(withinInviteLifetime(t0, t0 + INVITE_RETURN_TTL_MS, t0 + INVITE_RETURN_TTL_MS - 1), true);
  assert.equal(withinInviteLifetime(t0, t0 + INVITE_RETURN_TTL_MS, t0 + INVITE_RETURN_TTL_MS), false);
  assert.equal(withinInviteLifetime(t0, t0 + INVITE_RETURN_TTL_MS + 1, t0), false);
  assert.equal(withinInviteLifetime(t0, t0 + INVITE_RETURN_TTL_MS, NaN), false);

  const storage = makeMemoryStorage();
  const parsed = parseAccountInvite('?from=battleship', `#join=battleship.${ROOM_ID}.${CODE}`, t0);
  savePendingInvite(storage, parsed.invite);

  // Guest F5 reload keeps unbound invite valid within TTL.
  const guestLoad = loadPendingInvite(storage, t0 + 5_000);
  assert.equal(guestLoad.ok, true);
  assert.equal(guestLoad.invite.boundUserId, null);

  // First signed-in account binds the invite.
  const boundA = bindPendingInviteToUser(storage, 'user-a', t0 + 10_000);
  assert.equal(boundA.ok, true);
  assert.equal(boundA.invite.boundUserId, 'user-a');

  // Same user F5 reload preserves bound invite.
  const reloadA = loadPendingInvite(storage, t0 + 20_000, 'user-a');
  assert.equal(reloadA.ok, true);
  assert.equal(
    buildSafeInviteDestination(reloadA.invite, t0 + 20_000, 'user-a'),
    `battleship.html#join=battleship.${ROOM_ID}.${CODE}`
  );

  // Switching to user-b rejects AND clears storage immediately.
  const switchB = bindPendingInviteToUser(storage, 'user-b', t0 + 25_000);
  assert.equal(switchB.ok, false);
  assert.equal(switchB.reason, 'ACCOUNT_MISMATCH');
  assert.equal(storage.getItem(AUTH_INVITE_STORAGE_KEY), null);

  // Expired invite is rejected and cleared automatically.
  savePendingInvite(storage, parsed.invite);
  const expired = loadPendingInvite(storage, t0 + INVITE_RETURN_TTL_MS);
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'EXPIRED');
  assert.equal(storage.getItem(AUTH_INVITE_STORAGE_KEY), null);

  // Manual clear works cleanly.
  savePendingInvite(storage, parsed.invite);
  clearPendingInvite(storage);
  assert.equal(storage.size(), 0);
});

test('source and preview auth adapters enforce explicit confirmation, safe DOM, guest mode, and legacy Firebase preservation', async () => {
  const [accountHtml, accountJs, previewHtml, previewJs, inviteMod, tttOnline] = await Promise.all([
    readRepo('account.html'),
    readRepo('js/account.js'),
    readRepo('preview/auth/account.html'),
    readRepo('preview/auth/account.js'),
    readRepo('js/auth-invite-return.js'),
    readRepo('games/tic-tac-toe-online.js'),
  ]);

  for (const [name, src] of [
    ['js/account.js', accountJs],
    ['preview/auth/account.js', previewJs],
    ['js/auth-invite-return.js', inviteMod],
  ]) {
    assert.doesNotMatch(src, /\.innerHTML\b/, `${name} must not use innerHTML`);
    assert.match(src, /buildSafeInviteDestination/, `${name} must use allowlisted destination builder`);
  }

  // Real account.html keeps guest mode, Google button, hosted email auth, recovery form, and explicit confirm card.
  assert.match(accountHtml, /id="authInviteConfirm"/);
  assert.match(accountHtml, /id="authInviteContinue"/);
  assert.match(accountHtml, /id="authInviteCancel"/);
  assert.match(accountHtml, /id="emailAuth"/);
  assert.match(accountHtml, /id="newPassword"/);
  assert.match(accountHtml, /href="games\.html"[^>]*data-en="Play as guest"/);

  // Preview auth adapter has matching explicit confirm card and keeps recovery form.
  assert.match(previewHtml, /id="authInviteConfirm"/);
  assert.match(previewHtml, /id="authInviteContinue"/);
  assert.match(previewHtml, /id="newPassword"/);

  // Legacy Firebase X/O remains intact and untouched.
  assert.match(tttOnline, /Legacy public Firebase 6-digit X\/O rooms/);
  assert.match(tttOnline, /signInAnonymously/);
});
