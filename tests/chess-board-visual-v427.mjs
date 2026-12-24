import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {Chess} from '../js/vendor/chess-1.4.0.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const root=new URL('../',import.meta.url),base='http://127.0.0.1:8799',id='deadbeef-abcd-4abc-8abc-012345678901';
const b=await chromium.launch({executablePath:process.argv[2]}); let total=0;
try{for(const [width,locale,flipped] of [[320,'ru',false],[390,'en',true],[1280,'ru',false]]){
 const ctx=await b.newContext({viewport:{width,height:850},locale,isMobile:width<600,hasTouch:width<600}),p=await ctx.newPage();
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 let pos=new Chess(),seat=flipped?'b':'w',offer=null,webEnabled=true,status='playing',rev=1,events=[];
 function snap(){return {id,fen:pos.fen(),pgn:pos.pgn(),moves:pos.history(),turn:pos.turn(),seat,status,revision:rev,clock:{w:300000,b:300000},rating:1200,result:status==='done'?'1/2-1/2':'*',reason:status==='done'?'agreement':null,...webEnabled?{drawOffer:offer,canOfferDraw:status==='playing'&&offer===null}:{}};}
 await p.exposeFunction('localChessCommand',async req=>{
  if(req.action==='me')return {room:snap(),rating:1200,rated:true};if(req.action==='snapshot')return snap();
  assert.equal(req.room,id);assert.equal(req.revision,rev);events.push(req.action);
  if(req.action==='offer_draw')offer=seat;
  else if(req.action==='decline_draw')offer=null;
  else if(req.action==='accept_draw'){offer=null;status='done';}
  else if(req.action==='move')pos.move(req);else throw Error('unexpected command');rev++;return snap();
 });
 await ctx.route('**/*',async r=>{
  const u=new URL(r.request().url()),path=u.pathname.slice(1);if(u.origin!==base)return r.abort();
  let body;let contentType=path.endsWith('.css')?'text/css':path.endsWith('.html')?'text/html':'text/javascript';
  if(path==='js/chess-transport.js')body="export const send=(d,s)=>d.action==='wait'?new Promise((_,no)=>s.addEventListener('abort',()=>no(s.reason),{once:true})):window.localChessCommand(d);";
  else if(path==='js/community-session.js')body=disabledPolicyFixture("const user={id:'deadbeef-abcd-4abc-8abc-012345678901'};export const client={auth:{onAuthStateChange(f){queueMicrotask(()=>f('INITIAL_SESSION',{user}));return{}},async getSession(){return{data:{session:{user}}}}},rpc(){return Promise.resolve({data:[],error:null})}};");
  else if(['js/site-settings.js','js/account-indicator.js','js/chess.js'].includes(path))body='';
  else {try{body=await readFile(new URL(path,root));}catch{return r.fulfill({status:404,body:''});}}
  return r.fulfill({contentType,body});
 });
 async function visit(){await p.goto(base+'/chess.html');await p.locator('#chessClockWhite').filter({hasText:/\d:\d\d/}).waitFor();}
 await visit();
 async function geo(){
  const v=await p.locator('#chessBoard').evaluate(el=>{
   const sq=[...el.querySelectorAll('button')].map(x=>x.getBoundingClientRect());
   return {h:sq.map(x=>x.height),w:sq.map(x=>x.width),rank:[...el.querySelectorAll('.edge-rank')].map(e=>e.textContent).join(''),file:[...el.querySelectorAll('.edge-file')].map(e=>e.textContent).join(''),board:el.getBoundingClientRect().width,over:document.documentElement.scrollWidth-innerWidth,svg:el.querySelectorAll('button svg').length,first:el.querySelector('button').dataset.square,aria:[...el.querySelectorAll('button')].every(e=>e.hasAttribute('aria-label'))};
  });
  assert.equal(v.w.length,64);assert.equal(v.aria,true);assert.equal(v.over,0);
  assert.ok(Math.max(...v.h)-Math.min(...v.h)<1&&Math.max(...v.w)-Math.min(...v.w)<1&&v.w.every((w,i)=>Math.abs(w-v.h[i])<1));
  assert.equal(v.file,flipped?'hgfedcba':'abcdefgh');assert.equal(v.rank,flipped?'12345678':'87654321');assert.equal(v.first,flipped?'h1':'a8');return v;
 }
 const normal=await geo();assert.equal(normal.svg,32);
 if(!flipped){await p.click('[data-square=e2]');assert.equal(await p.locator('.chess-square.move').count(),2);await p.click('[data-square=e4].move');await p.locator('#chessMoves').filter({hasText:'e4'}).waitFor();assert.equal(await p.locator('.last-move').count(),2);}
 if(process.env.CHESS_SHOTS){await mkdir(process.env.CHESS_SHOTS,{recursive:true});await p.locator('#nativeChess').screenshot({path:process.env.CHESS_SHOTS+'/'+width+'.png'});}
 pos=new Chess('4k3/8/8/8/8/8/8/4K3 w - - 0 1');await visit();const sparse=await geo();assert.equal(sparse.svg,2);
 await p.click('#chessOfferDraw');await p.locator('#chessDrawNotice').filter({hasText:flipped?'You offered':'Ты предложил'}).waitFor();assert.ok(await p.locator('#chessAcceptDraw').isHidden());
 offer=flipped?'w':'b';rev++;await visit();await p.click('#chessDeclineDraw');await p.locator('#chessOfferDraw').waitFor();
 offer=flipped?'w':'b';rev++;await visit();await p.click('#chessAcceptDraw');await p.locator('#chessGameStatus').filter({hasText:'1/2-1/2'}).waitFor();assert.ok(await p.locator('#chessDraw').isHidden());
 assert.deepEqual(events.filter(k=>k.endsWith('draw')),['offer_draw','decline_draw','accept_draw']);
 status='playing';webEnabled=false;await visit();assert.ok(await p.locator('#chessDraw').isHidden());assert.deepEqual(errors,[]);
 console.log('PASS layout '+width+' '+locale+', side '+seat+', square '+normal.w[0].toFixed(2)+'px: full board, 6 empty ranks, labels, interaction, revisioned draw controls, legacy gate');total++;await ctx.close();
 }}finally{await b.close();}
console.log(total+' viewport scenarios, offline UI/command contract only.');
