import test from 'node:test';
import assert from 'node:assert/strict';
import { containsSecret } from '../../scripts/quality/secrets.mjs';

test('local scan distinguishes public identifiers and synthetic privileged markers', () => {
  const jwt = claims => 'eyJ0ZXN0IjoxfQ.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
  for (const line of ['sb_secret_' + 'a'.repeat(25), 'ghp_' + 'b'.repeat(40),
    '-----BEGIN ' + 'PRIVATE KEY-----', 'postgresql://' + 'user:fixture@localhost',
    jwt({role:'service_role'}),jwt({role:'authenticated',sub:'mock'})]) {
    assert.equal(containsSecret(line),true);
  }
  assert.equal(containsSecret(jwt({role:'anon'})),false);
  assert.equal(containsSecret('sb_publishable_fixture'),false);
});
