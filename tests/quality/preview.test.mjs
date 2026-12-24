import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep, posix } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';

const expected = ['css/design-tokens-v4.css','css/navigation-v4.css','css/public-v4.css',
  'friends.html','css/friends.css','css/friend-room.css','js/friend-room.js','js/friend-session.js','js/friend-record.js','js/friend-blocks.js','js/social-locale.js','js/social-ui-copy.js','js/my-statistics.js','js/friend-notifications.js','js/friends-api.js','js/friends-ui.js',
  '_headers','js/avatar-picker.js','css/admin.css','js/community-admin.js','js/community-api.js',
  'js/admin-transport.js','js/auth-invite-return.js','js/pixel-admin.js','js/pixel-palette.js','js/telegram-link.js','js/admin-telegram.js','community-admin.html','index.html','account.html','css/style.css','js/account.js',
  'js/community-session.js','js/preview-start.js','js/preview-config.js',
  'css/legal.css','js/legal-ui.js','legal/ru.html','legal/en.html','legal/ro.html'].sort();

test('isolated account build and overwrite guard', t => {
  const root = mkdtempSync(join(tmpdir(),'account-check-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const build = () => spawnSync(process.execPath,['preview/build.mjs',root],{encoding:'utf8',env:{...process.env,PREVIEW_FIREBASE_WEB_KEY:'',PREVIEW_FIREBASE_PROJECT:'',PREVIEW_FIREBASE_OWNER_UID:''}});
  assert.equal(build().status,0,'Preview build failed');
  const assets = readdirSync(root,{recursive:true,withFileTypes:true});
  assert.ok(!assets.some(entry => entry.isSymbolicLink()));
  const inventory = () => readdirSync(root,{recursive:true}).map(path => path.split(sep).join('/')).sort();
  assert.deepEqual(inventory(), [...expected,'css','js','legal'].sort());
  const read = path => readFileSync(join(root,path),'utf8');
  const forbidden = /firebaseio|firebasedatabase|firebaseapp|cloudinary|dragosvsegda\.online|service[_-]?role|sb_secret_|private[_ ]key|api[_-]?secret|AIza[\w-]{30}|eyJ[\w-]+\.[\w-]+\.|sb_publishable_[\w-]{12,}/i;
  const production = readFileSync('js/community-session.js','utf8').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)[1];
  const preview = 'udsvbdusippbtoppkteq';
  for (const path of expected) {
    const text = read(path);
    assert.ok(text.length && !forbidden.test(text) && !text.includes(production), 'Isolation check: '+path);
    for (const [,ref] of text.matchAll(/([\w-]+)\.supabase\.co/g)) assert.ok(ref===preview);
  }

  const original = readFileSync('js/community-admin.js','utf8');
  for (const pattern of [/const ownerId = '([^']+)'/, /projectId:\s*'([^']+)'/]) {
    const value = original.match(pattern)?.[1];
    assert.ok(value && expected.every(path => !read(path).includes(value)), 'Production identity isolation');
  }
  const admin = read('js/community-admin.js');
  assert.ok(admin.includes('const auth=null;') && !admin.includes('initializeApp({'));
  for (const page of ['index.html','account.html','community-admin.html','friends.html','legal/ru.html','legal/en.html','legal/ro.html']) {
    for (const [,url] of read(page).matchAll(/(?:src|href)="([^"]+)"/g)) {
      if (!/^(https:\/\/|#|\.\/$)/.test(url)) assert.ok(expected.includes(posix.join(posix.dirname(page),url.split(/[?#]/)[0])),page+' local asset');
    }
  }
  assert.match(read('friends.html'), /await import\("\.\/js\/friends-api\.js(?:\?v=[\w-]+)?"\)[\s\S]+await import\("\.\/js\/friends-ui\.js\?v=/);
  assert.ok(read('js/friends-api.js').includes("from './community-session.js'"));
  assert.ok(read('account.html').includes('href="friends.html"'));
  const config = read('js/preview-config.js').replace(/^export /gm,'');
  for (const ref of [preview,production,'other',preview+'.invalid']) {
    const key = 'sb_publishable_fixture';
    const context = {localStorage:{getItem:()=>JSON.stringify({ref,key})},document:{getElementById:()=>null}};
    const result = runInNewContext(config+'\n;[projectUrl,validateConfig(ref,key),validateConfig(ref,"invalid")]',{...context,ref,key},{timeout:1000});
    assert.ok(result[0]===(ref===preview?'https://'+preview+'.supabase.co':'') && result[1]===(ref===preview) && !result[2]);
  }
  assert.ok(read('js/community-session.js').includes('projectUrl ? createClient(projectUrl, publishableKey'));
  assert.match(read('friends.html'), /import \{ projectUrl \} from "\.\/js\/preview-config\.js"[\s\S]+Подключить тестовый Supabase/);
  assert.ok(read('account.html').includes('js/preview-start.js'));
  writeFileSync(join(root,'index.html'),'sentinel');
  const second = build();
  assert.ok(second.status===1 && second.stderr.includes('empty preview output directory'));
  assert.ok(read('index.html')==='sentinel');
});
