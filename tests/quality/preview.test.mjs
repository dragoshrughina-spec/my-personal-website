import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';

const expected = ['_headers','index.html','account.html','css/style.css','js/account.js',
  'js/community-session.js','js/preview-start.js','js/preview-config.js'].sort();

test('isolated account build and overwrite guard', t => {
  const root = mkdtempSync(join(tmpdir(),'account-check-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const build = () => spawnSync(process.execPath,['preview/build.mjs',root],{encoding:'utf8'});
  assert.equal(build().status,0,'Preview build failed');
  const assets = readdirSync(root,{recursive:true,withFileTypes:true});
  assert.ok(!assets.some(entry => entry.isSymbolicLink()));
  const inventory = () => readdirSync(root,{recursive:true}).map(path => path.split(sep).join('/')).sort();
  assert.deepEqual(inventory(), [...expected,'css','js'].sort());
  const read = path => readFileSync(join(root,path),'utf8');
  const forbidden = /firebase|cloudinary|dragosvsegda\.online|service[_-]?role|sb_secret_|private[_ ]key|api[_-]?secret|AIza[\w-]{30}|eyJ[\w-]+\.[\w-]+\.|sb_publishable_[\w-]{12,}/i;
  const production = readFileSync('js/community-session.js','utf8').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1];
  const preview = 'udsvbdusippbtoppkteq';
  for (const path of expected) {
    const text = read(path);
    assert.ok(text.length && !forbidden.test(text) && !text.includes(production), 'Isolation check: '+path);
    for (const [,ref] of text.matchAll(/([\w-]+)\.supabase\.co/g)) assert.ok(ref===preview);
  }
  const config = read('js/preview-config.js').replace(/^export /gm,'');
  for (const ref of [preview,production,'other',preview+'.invalid']) {
    const key = 'sb_publishable_fixture';
    const context = {localStorage:{getItem:()=>JSON.stringify({ref,key})},document:{getElementById:()=>null}};
    const result = runInNewContext(config+'\n;[projectUrl,validateConfig(ref,key),validateConfig(ref,"invalid")]',{...context,ref,key},{timeout:1000});
    assert.ok(result[0]===(ref===preview?'https://'+preview+'.supabase.co':'') && result[1]===(ref===preview) && !result[2]);
  }
  assert.ok(read('js/community-session.js').includes('createClient(projectUrl, publishableKey'));
  assert.ok(read('account.html').includes('js/preview-start.js'));
  writeFileSync(join(root,'index.html'),'sentinel');
  const second = build();
  assert.ok(second.status===1 && second.stderr.includes('empty preview output directory'));
  assert.ok(read('index.html')==='sentinel');
});
