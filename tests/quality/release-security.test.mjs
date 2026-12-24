import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readdirSync, readFileSync} from 'node:fs';
const root = new URL('../../', import.meta.url);
const source = file => readFileSync(new URL(file, root), 'utf8');
test('Page protection precedes any subresource load in every root HTML entry', () => {
  const files=readdirSync(root).filter(x=>x.endsWith('.html'));
  assert.ok(files.length>=14);
  for (const file of files) {
    const html=source(file), head=html.slice(0,html.search(/<\/head>/i));
    const first=head.search(/<(?:script|link|style|img|base)\b/i);
    const early=first===-1?head:head.slice(0,first);
    assert.match(early,/<meta name="referrer" content="(?:strict-origin|no-referrer)"\s*\/?>/i,file);
    const [,policy]=early.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i)||[];
    assert.ok(policy,file);
    for (const d of ["base-uri 'none'","object-src 'none'","form-action 'self'","script-src-attr 'none'"]) {
      assert.ok(policy.split(';').some(x=>x.trim()===d),file+': '+d);
    }
    assert.doesNotMatch(html,/\son(?:click|load|error|submit|change|input|keydown)\s*=/i,file);
  }
});
test('production and test account sessions explicitly pin the same browser SDK', () => {
  const pin = /from ['"](https:\/\/esm\.sh\/@supabase\/supabase-js@\d+\.\d+\.\d+)['"]/;
  const sdk=source('js/community-session.js').match(pin)?.[1];
  assert.ok(sdk);
  assert.equal(source('preview/auth/community-session.js').match(pin)?.[1],sdk);
});

test('admin entry pages opt out of indexing without replacing server auth', () => {
  for (const file of ['admin.html','community-admin.html']) assert.match(source(file),/<meta name="robots" content="noindex,nofollow">/i);
});
