// Local demo only: live switching must not submit forms, reset drafts or translate author content.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const dir=await mkdtemp(join(tmpdir(),'dsv-social-locale-'));
let server,browser;
try {
  execFileSync(process.execPath,['preview/demo-build.mjs',dir]);
  server=spawn(process.execPath,['preview/demo-serve.mjs',dir,'0'],{stdio:['ignore','pipe','inherit']});
  const [msg]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Server stopped')})]);
  const base=String(msg).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(base);
  browser=await chromium.launch({headless:true,executablePath:process.argv[2]});
  const ctx=await browser.newContext({locale:'ru-RU',viewport:{width:390,height:844},serviceWorkers:'block'});
  await ctx.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
  const page=await ctx.newPage(),errors=[],writes=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',r=>{if(r.method()!=='GET')writes.push(r.method());});
  const select=async lang=>{await page.locator('header [data-language="'+lang+'"]').click();assert.equal(await page.locator('html').getAttribute('lang'),lang)};
  await page.goto(base+'posts.html');
  const post=page.locator('article.post').first();
  await post.waitFor();
  const author=await post.locator('h2').innerText(), body=await post.locator('.post-body').innerText();
  const summary=post.locator('summary'), draft=post.locator('textarea');
  await summary.click();await draft.fill('Черновик: не переводить');
  await select('en');assert.equal(await summary.innerText(),'Comments');
  assert.equal(await post.locator('h2').innerText(),author);
  assert.equal(await post.locator('.post-body').innerText(),body);
  assert.equal(await draft.inputValue(),'Черновик: не переводить');
  await select('ru');assert.equal(await summary.innerText(),'Комментарии');
  assert.equal(await draft.inputValue(),'Черновик: не переводить');
  console.log('PASS author posts + open comment draft in both languages');
  await page.goto(base+'chats.html');const line=page.locator('#chatMessages li > p').first();await line.waitFor();
  const content=await line.innerText();
  await select('en');assert.equal(await line.innerText(),content);assert.equal(await page.locator('#chatTitle').innerText(),'Public chat');
  await select('ru');assert.equal(await line.innerText(),content);
  console.log('PASS chat body stays intact; room title switches live');
  await page.goto(base+'friends.html');
  const search=page.locator('#userSearchInput');
  // Guest search may be intentionally disabled; always verify accessible placeholders.
  await select('en');assert.equal(await search.getAttribute('placeholder'),'Example: dragosh');
  await select('ru');assert.match(await search.getAttribute('placeholder'),/Например/);
  console.log('PASS friends hints switch live');
  await page.goto(base+'account.html');
  await select('en');assert.equal(await page.locator('#accountHeading').textContent(),'My Profile');
  await select('ru');assert.equal(await page.locator('#accountHeading').textContent(),'Мой профиль');
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log('PASS profile and RU/EN round trips; zero unexpected writes / JS errors');
}finally{
  await browser?.close();
  if(server && server.exitCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
  await rm(dir,{recursive:true,force:true});
}
