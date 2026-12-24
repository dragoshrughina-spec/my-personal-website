import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
// Browser entry point + actual candidate game handler; in-memory synthetic repository only.
// Use CHESS_CANDIDATE_MODULE for out-of-tree Edge review. No hosted calls or credentials.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fixture,finalIndex,start} from './chess-special-moves-v427.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const f=fixture(finalIndex,start),base='http://127.0.0.1:8799',root=new URL('../',import.meta.url),calls=[];
const browser=await chromium.launch({executablePath:process.argv[2]});
try{
 async function user(actor,locale){
  const c=await browser.newContext({locale,isMobile:true,viewport:{width:390,height:844},hasTouch:true}),p=await c.newPage();p.setDefaultTimeout(5000);
  await p.exposeFunction('candidate',async body=>{
   const r=await f.api(actor,body.action==='me'?{action:'snapshot'}:body);if(r.status!==200)throw Error(String(r.status)+' '+r.error);
   calls.push([actor,body.action]);return body.action==='me'?{room:r.data,rating:null,rated:false}:r.data;
  });
  await c.route('**/*',async r=>{
   const u=new URL(r.request().url()),path=u.pathname.slice(1);if(u.origin!==base)return r.abort();
   let body;if(path==='js/chess-transport.js')body="export const send=(d,s)=>d.action==='wait'?new Promise((_,no)=>s.addEventListener('abort',()=>no(s.reason),{once:true})):window.candidate(d);";
   else if(path==='js/community-session.js')body=disabledPolicyFixture('const user={id:'+JSON.stringify(actor)+'};export const client={auth:{onAuthStateChange(fn){queueMicrotask(()=>fn("INITIAL_SESSION",{user}));return{};},getSession:async()=>({data:{session:{user}}})},rpc:async()=>({data:[],error:null})};');
   else if(['js/site-settings.js','js/account-indicator.js','js/chess.js'].includes(path))body='';
   else {try{body=await readFile(new URL(path,root));}catch{return r.fulfill({status:404,body:''});}}
   return r.fulfill({body,contentType:path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'text/javascript'});
  });
  await p.goto(base+'/chess.html');return p;
 }
 const w=await user(f.w,'ru'),b=await user(f.b,'en');
 const reopen=p=>p.goto(base+'/chess.html'); // explicit re-read; not claiming hosted Realtime
 await w.locator('#chessOfferDraw').tap();await w.locator('#chessDrawNotice').filter({hasText:'Ты предложил'}).waitFor();
 assert.ok(await w.locator('#chessAcceptDraw').isHidden());
 await reopen(b);await b.locator('#chessDeclineDraw').tap();await b.locator('#chessOfferDraw').waitFor();
 await reopen(w);await w.locator('#chessGameStatus').filter({hasText:'Белые'}).waitFor();
 assert.ok(await w.locator('#chessOfferDraw').isHidden()); // one offer per ply after decline
 await b.locator('#chessOfferDraw').tap();await b.locator('#chessDrawNotice').filter({hasText:'You offered'}).waitFor();
 await reopen(w);await w.locator('#chessAcceptDraw').tap();await w.locator('#chessGameStatus').filter({hasText:'ничья по соглашению'}).waitFor();
 await reopen(b);await b.locator('#chessGameStatus').filter({hasText:'1/2-1/2 · draw by agreement'}).waitFor();
 assert.ok(await b.locator('#chessDraw').isHidden());assert.equal(f.state().result,'1/2-1/2');assert.equal(f.state().reason,'agreement');
 assert.deepEqual(calls.filter(c=>c[1].endsWith('draw')).map(c=>c[1]),['offer_draw','decline_draw','offer_draw','accept_draw']);
 console.log('PASS two mobile Chromium contexts + actual chess-match handler: offer → opponent declines → other seat offers → accept → bilateral agreement and stored PGN result. Synthetic repository, localhost request handling, no external traffic.');
}finally{await browser.close();}
