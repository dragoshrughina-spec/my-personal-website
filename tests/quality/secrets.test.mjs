import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { containsSecret, scanWorkingTree } from '../../scripts/quality/secrets.mjs';

test('local scan distinguishes public identifiers and synthetic privileged markers', () => {
  const jwt = claims => 'eyJ0ZXN0IjoxfQ.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
  for (const line of ['sb_secret_' + 'a'.repeat(25), 'ghp_' + 'b'.repeat(40),
    '-----BEGIN ' + 'PRIVATE KEY-----', 'postgresql://' + 'user:fixture@localhost',
    'TELEGRAM_CLIENT_' + 'SECRET="' + 'x'.repeat(25) + '"',
    jwt({role:'service_role'}),jwt({role:'authenticated',sub:'mock'})]) {
    assert.equal(containsSecret(line),true);
  }
  assert.equal(containsSecret(jwt({role:'anon'})),false);
  assert.equal(containsSecret('sb_publishable_fixture'),false);
});

test('D-08: scanWorkingTree inspects untracked files, skips gitignored files, and tolerates deleted tracked files', t => {
  const repo = mkdtempSync(join(tmpdir(), 'secrets-scan-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(repo, 'tracked.txt'), 'safe tracked text\n');
  writeFileSync(join(repo, 'deleted.txt'), 'will be unlinked before scan\n');
  execFileSync('git', ['add', '.gitignore', 'tracked.txt', 'deleted.txt'], { cwd: repo });
  unlinkSync(join(repo, 'deleted.txt'));

  // Ignored file with synthetic secret must be skipped; untracked file with synthetic secret must be caught
  writeFileSync(join(repo, 'ignored.txt'), 'sb_secret_' + 'x'.repeat(24) + '\n');
  writeFileSync(join(repo, 'untracked.txt'), 'line 1\n' + 'ghp_' + 'z'.repeat(36) + '\n');

  const result = scanWorkingTree(repo);
  assert.equal(result.scanned, 3); // .gitignore, tracked.txt, untracked.txt
  assert.deepEqual(result.findings, [{ path: 'untracked.txt', line: 2 }]);
});

test('D-07: Jekyll _config.yml excludes internal docs/ directory and friends.html versions all local Friends assets', () => {
  const config = readFileSync('_config.yml', 'utf8');
  assert.match(config, /^\s*-\s*docs\s*$/m);

  const friendsHtml = readFileSync('friends.html', 'utf8');
  assert.match(friendsHtml, /href="css\/friend-room\.css\?v=[\w-]+"/);
  assert.match(friendsHtml, /src="js\/friend-notifications\.js\?v=[\w-]+"/);
  assert.match(friendsHtml, /src="js\/friend-room\.js\?v=[\w-]+"/);
  assert.match(friendsHtml, /import\("\.\/js\/friends-api\.js\?v=[\w-]+"\)/);
  assert.match(friendsHtml, /import\("\.\/js\/friends-ui\.js\?v=[\w&-]+=[\w-]+"\)/);
});
