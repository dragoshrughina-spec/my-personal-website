// Real game entry, real SQL, independent signed-in browser contexts; no production services.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const preview=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=preview, problems=[], shootRequests=[];
const hulls=[[7,9,3],[0,7,4],[5,7,3],[0,5,2],[4,5,2],[7,5,2],[0,0,1],[9,0,1],[2,3,1],[4,3,1]];
const fleets=[null,...[0,1].map(offset=>hulls.map(([x,y,length],i)=>({x,y:y+(i===9?offset:0),length,axis:'H'})))];
// Change one deck far from the test hull without changing the test targets.
fleets[2][9]={x:6,y:2,length:1,axis:'H'};
let browser;
async function login(name,locale,width){
 const c=await browser.newContext({locale,viewport:{width,height:820},serviceWorkers:'block'});c.setDefaultTimeout(10000);
 await c.route('**/*',r=>{const q=r.request(),u=new URL(q.url());
  if(u.origin!==origin){problems.push('external '+u.hostname);return r.abort();}
  if(u.pathname==='/api/rpc'&&q.method()==='POST'&&q.postDataJSON()?.args?.p_action==='shoot')shootRequests.push(name);
  return r.continue();});
 const p=await c.newPage();p.on('pageerror',e=>problems.push(e.message));
 await p.goto(origin);await p.fill('[name=code]',invitations[name]);await p.click('form button');await p.waitForURL(origin+'/friends.html');return p;
}
async function rpc(p,name,args){
 const {data,error}=await p.evaluate(async([n,v])=>(await import('/js/community-session.js')).client.rpc(n,v),[name,args]);assert.equal(error,null);return data;
}
const sea=(p,action,args={})=>rpc(p,'battleship',{p_action:action,...args});
const snap=(p,id)=>sea(p,'snapshot',{p_room:id});
const write=(p,action,state,args={})=>sea(p,action,{p_room:state.id,p_revision:state.revision,p_request:randomUUID(),...args});
const sq=(p,board,i)=>p.locator('#'+board+' [data-cell="'+i+'"]');
const mark=async(p,board,i,kind)=>{await p.locator('#'+board+' [data-cell="'+i+'"].'+kind).waitFor();};
const click=(p,i)=>sq(p,'target',i).click();
const open=(p,id)=>p.goto(origin+'/battleship.html?room='+id);
const hull=[97,98,99], water=[86,87,88,96], single=[1,10,11];
async function compare(p,board,withSingle){
 for(const i of hull){await mark(p,board,i,'sunk');assert.equal(await sq(p,board,i).textContent(),'✹');}
 for(const i of [...water,...(withSingle?single:[])]){await mark(p,board,i,'watermark');assert.equal(await sq(p,board,i).textContent(),'•');assert.equal(await sq(p,board,i).getAttribute('aria-disabled'),'true');}
 await mark(p,board,89,'miss');assert.equal(await p.locator('#'+board+' .watermark').count(),water.length+(withSingle?single.length:0));
 if(withSingle)await mark(p,board,0,'sunk');
}
try{
 browser=await chromium.launch({executablePath:process.argv[3],headless:true});
 const [a,b,c]=await Promise.all([login('alice','ru-RU',1100),login('bobby','en-US',390),login('carol','en-US',390)]);
 const l=await rpc(a,'friends_mvp',{operation:'send',handle:'bobby'});
 await rpc(b,'friends_mvp',{operation:'respond',target:l.id,decision:'accept'});
 const [peer]=await rpc(a,'friends_mvp',{operation:'friends'});
 const offer=await sea(a,'create',{p_peer:peer.userId,p_request:randomUUID()});
 const consent=await write(b,'accept',offer);
 await write(a,'ready',await snap(a,offer.id),{p_fleet:fleets[1]});
 const game=await write(b,'ready',await snap(b,offer.id),{p_fleet:fleets[2]});
 const id=game.id, [first,other]=game.turn===1?[a,b]:[b,a];
 await Promise.all([open(a,id),open(b,id)]);
 for(const [p,language] of [[a,'ru'],[b,'en']]){await p.locator('button[data-language="'+language+'"]').click();await p.locator('html[lang="'+language+'"]').waitFor();}
 await click(first,89);await mark(other,'own',89,'miss');
 await click(other,59);await mark(first,'own',59,'miss');
 await click(first,97);await mark(other,'own',97,'hit');await click(first,99);await mark(other,'own',99,'hit');
 assert.equal(await first.locator('#target .watermark').count(),0);
 assert.equal(await other.locator('#own .watermark').count(),0);
 const pre=await snap(first,id);
 await other.context().setOffline(true);await other.waitForFunction(()=>!navigator.onLine);
 await click(first,98);await compare(first,'target',false);
 await other.context().setOffline(false);await compare(other,'own',false);
 const raw=await snap(first,id);assert.equal(raw.turn,pre.turn);assert.equal(raw.shots.length,pre.shots.length+1);assert.equal(raw.revision,pre.revision+1);
 assert.deepEqual(raw.shots.filter(s=>s.seat===raw.seat).map(s=>s.outcome),['miss','hit','hit','sunk']);
 assert.deepEqual(raw.fleet,fleets[raw.seat]);assert.ok(!Object.keys(raw).some(k=>/opponentFleet|enemyFleet|watermark/i.test(k)));
 for(const s of raw.shots)assert.deepEqual(Object.keys(s).sort(),['outcome','seat','x','y']);assert.equal(await first.locator('#target .ship').count(),0);
 assert.match(await first.locator('#fired').textContent(),/3\/20.*4/);
 const blocked=sq(first,'target',88),n=shootRequests.length;
 await blocked.dispatchEvent('click');await blocked.focus();await first.keyboard.press('Enter');
 const same=await snap(first,id);assert.equal(n,shootRequests.length);assert.equal(same.revision,raw.revision);assert.deepEqual(same.shots,raw.shots);assert.equal(same.turn,raw.turn);
 await click(first,0);await compare(first,'target',true);await compare(other,'own',true);
 for(const [p,lang,board] of [[a,'ru',a===first?'target':'own'],[b,'en',b===first?'target':'own']]){
  assert.match(await sq(p,board,88).getAttribute('aria-label'),lang==='en'?/known empty square/i:/гарантированно пустая клетка/i);
  await p.reload();await compare(p,board,true);
 }
 console.log('PASS two signed-in browsers, bottom edge and corner, middle finishing blow, miss and shot counts preserved, disabled pointer and keyboard actions, RU/EN labels, F5 and offline recovery');
 first.once('dialog',d=>d.accept());await first.click('#resign');await first.locator('#rematch').click();
 await first.waitForURL(url=>url.searchParams.has('room') && url.searchParams.get('room')!==id);
 const nextId=new URL(first.url()).searchParams.get('room');assert.notEqual(nextId,id);
 await write(other,'accept',await snap(other,nextId));
 for(const p of [first,other]){const put=await snap(p,nextId);await write(p,'ready',put,{p_fleet:fleets[put.seat]});}
 await Promise.all([open(first,nextId),open(other,nextId)]);
 for(const p of [first,other]){await p.locator('#target').waitFor();assert.equal(await p.locator('.square:is(.hit,.sunk,.watermark,.miss)').count(),0);assert.deepEqual((await snap(p,nextId)).shots,[]);}
 console.log('PASS clean rematch, no persisted client marks or ghost shots');
 await c.goto(origin+'/battleship.html');await c.click('#bot');await c.click('#auto');await c.click('#ready:enabled');await c.locator('#target').waitFor();
 // Never query the bot fleet: shoot visible, untried cells; pursue naturally occurring orange hits.
 const botId=new URL(c.url()).searchParams.get('room');
 for(let n=0;n<100 && !await c.locator('#target .sunk').count();n++){
  const candidate=await c.locator('#target').evaluate(board=>{
   const hits=[...board.querySelectorAll('.hit')].map(e=>+e.dataset.cell);
   const live=[...board.querySelectorAll('.square[aria-disabled=false]')].map(e=>+e.dataset.cell);
   return live.find(i=>hits.some(j=>Math.abs(j%10-i%10)+Math.abs(Math.floor(j/10)-Math.floor(i/10))===1))??live[0];
  });
  assert.notEqual(candidate,undefined);await click(c,candidate);await c.locator('#target [data-cell="'+candidate+'"]:is(.hit,.sunk,.miss)').waitFor();
 }
 assert.ok(await c.locator('#target .sunk').count()>0);
 assert.ok(await c.locator('#target .watermark').count()>0);
 const bot=await snap(c,botId);assert.equal(await c.locator('#target :is(.miss,.hit,.sunk)').count(),bot.shots.filter(s=>s.seat===bot.seat).length);
 assert.deepEqual(problems,[]);console.log('PASS real server bot, visible targets only; inferred water does not count as a shot; no external requests');
} finally {await browser?.close();await preview.close();}
