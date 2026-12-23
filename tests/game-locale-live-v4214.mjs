// Exercise the actual demo entry point. No cloud adapters, user data or screenshots.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const [executablePath,existing]=process.argv.slice(2);
let base=existing,folder,server,browser;
try{
  if(!base){
    folder=await mkdtemp(join(tmpdir(),'dragos-catalog-'));
    execFileSync(process.execPath,['preview/demo-build.mjs',folder]);
    server=spawn(process.execPath,['preview/demo-serve.mjs',folder,'0'],{stdio:['ignore','pipe','inherit']});
    const [ready]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo unavailable');})]);
    base=ready.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  }
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  browser=await chromium.launch({executablePath,headless:true});
  const context=await browser.newContext({locale:'ru',viewport:{width:1024,height:800},serviceWorkers:'block'});
  await context.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
  const page=await context.newPage(), errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const el=s=>page.locator(s),open=name=>page.goto(base+name+'.html');
  page.setDefaultTimeout(6000);
  async function language(code){await el('header button[data-language="'+code+'"]').click();await el('html[lang="'+code+'"]').waitFor();}
  async function has(s,re){await el(s).filter({hasText:re}).first().waitFor({state:'attached'});}
  await open('games');await language('en');assert.deepEqual(await el('.game-card a').allTextContents(),Array(5).fill('Play'));
  await open('tic-tac-toe');await el('#netMode').click();await el('#localMode').click();await el('#localBoard button').first().click();
  await has('#localStatus',/Turn: O/);await language('ru');await has('#localStatus',/Ход: O/);assert.match(await el('#localBoard button').first().textContent(),/✕/);
  await language('en');await el('#localBoard button').nth(1).click();await has('#localStatus',/Turn: X/);
  await open('chess');await el('[data-square=e2]').click();await el('[data-square=e4]').click();await has('#chessMoves',/e4/);
  await el('#lichessHandle').fill('dragos_test');await language('ru');await has('#chessGameStatus',/Чёрные/);
  assert.equal(await el('#lichessHandle').inputValue(),'dragos_test');assert.match(await el('[data-square=e4]').getAttribute('aria-label'),/пешка/);
  await language('en');assert.match(await el('[data-square=e4]').getAttribute('aria-label'),/pawn/);await has('#chessMoves',/e4/);
  await open('pixel');await el('#pixelX').fill('8');await el('#pixelY').fill('7');await language('ru');assert.equal(await el('#pixelBoard').getAttribute('aria-label'),'Игровое поле');
  await language('en');assert.equal(await el('#pixelX').inputValue(),'8');assert.equal(await el('#pixelY').inputValue(),'7');assert.equal(await el('#pixelBoard').getAttribute('aria-label'),'Pixel board');
  await open('battleship');await has('#seaNotice',/needs a server/);await language('ru');await has('#seaNotice',/нужен сервер/);await language('en');await has('#seaNotice',/needs a server/);
  await open('button');await has('main h1',/Pointless/);await language('ru');await has('#pointButton',/Жми/);await language('en');await has('#pointButton',/Press/);
  await context.close();assert.deepEqual(errors,[]);console.log('PASS live language switch: catalog, XO hotseat, chess move and draft, pixel coordinates, battleship notice, clicker; no game reload');
}finally{
  await browser?.close();
  if(server && server.exitCode===null){const done=once(server,'exit');server.kill();await done;}
  if(folder)await rm(folder,{recursive:true,force:true});
}
