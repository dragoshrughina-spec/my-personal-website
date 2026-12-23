import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
import {Chess} from '../js/vendor/chess-1.4.0.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const [engine,binary]=process.argv.slice(2);const server=await startPreview({engine,port:0});
let browser;
try{
 browser=await chromium.launch({headless:true,executablePath:binary});const origin=server.origin;
 async function login(who){
 const ctx=await browser.newContext({viewport:{width:390,height:844},locale:'en-US',serviceWorkers:'block'});
 await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const p=await ctx.newPage();p.setDefaultTimeout(6000);
 await p.goto(origin+'/login');await p.locator('input').fill(server.invitations[who]);
 await p.locator('button').click();await p.waitForURL('**/friends.html');await p.goto(origin+'/chess.html');await p.locator('#chessCreate').waitFor();
 return p;
 }
 const white=await login('alice'),black=await login('bobby');
 assert.equal(await white.locator('#chessBoard button').count(),64);
 await white.locator('#chessCreate').click();await white.waitForFunction(()=>/\d{6}/.test(document.querySelector('#chessGameStatus').textContent));
 const code=(await white.locator('#chessGameStatus').textContent()).match(/\d{6}/)[0];
 await black.locator('#chessCode').fill(code);await black.locator('#chessJoin').click();
 async function move(page,from,to,expect){
  await page.locator('[data-square="'+from+'"]').click();await page.locator('[data-square="'+to+'"].move').click();
  for(const p of [white,black])await p.waitForFunction(text=>document.getElementById('chessMoves').textContent.includes(text),expect);
 }
 await white.waitForFunction(()=>document.querySelector('#chessGameStatus').textContent.includes('you: White'));
 await move(white,'f2','f3','f3');await move(black,'e7','e5','e5');
 await white.reload();await white.waitForFunction(()=>document.getElementById('chessMoves').textContent.includes('e5'));
 await move(white,'g2','g4','g4');await move(black,'d8','h4','Qh4#');
 assert.match(await white.locator('#chessGameStatus').textContent(),/0-1.*1188/);
 assert.match(await black.locator('#chessGameStatus').textContent(),/0-1.*1212/);
 const file=black.waitForEvent('download');await black.locator('#chessPgn').click();
 const pgn=await readFile(await (await file).path(),'utf8');const replay=new Chess();replay.loadPgn(pgn);assert.equal(replay.isCheckmate(),true);
 assert.equal(await white.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
 console.log('PASS: two signed-in isolated contexts, 64 squares, explicit code join, synchronized 4-ply mate, F5, native ratings, downloaded/replayed PGN, 390px. No external services.');
}finally{await browser?.close();await server.close();}
