// Real Chromium across three isolated site logins. No response fixtures.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const server=await startPreview({engine:process.argv[2],port:0});
const {origin,invitations}=server;
const browser=await chromium.launch({executablePath:process.argv[3]});
const errors=[];
async function tab(width){
  const ctx=await browser.newContext({locale:'en-US',viewport:{width,height:850},serviceWorkers:'block'});
  ctx.setDefaultTimeout(10000);
  await ctx.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin)return route.continue();
    errors.push('external');return route.abort();
  });
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.name));
  return p;
}
async function login(p,name,url=origin){
  await p.goto(url);
  await p.fill('[name=code]',invitations[name]);
  await p.click('form button');
  await p.waitForURL(u=>u.pathname!=='/login');
}
const rpc=(p,name,args)=>p.evaluate(async ([name,args])=>(await import('/js/community-session.js')).client.rpc(name,args),[name,args]);
const room=p=>new URL(p.url()).searchParams.get('room');
const see=(p,s,text)=>p.locator(s).filter({hasText:text}).waitFor();
const status=(p,text)=>see(p,'#chessGameStatus',text);
const friends=async p=>{
  await p.goto(origin+'/friends.html');
  await see(p,'#friendsList',/@alice|@bobby/);
};
const invite=async a=>{
  await friends(a);
  await a.selectOption('#inviteGameSelect','chess');
  await a.click('#quickGameInviteSubmit:enabled');
  await status(a,'Invitation sent');
  assert.ok(room(a));
  return room(a);
};
try{
  const [a,b,c]=await Promise.all([tab(1280),tab(390),tab(320)]);
  await login(a,'alice');await login(b,'bobby');
  const req=await rpc(a,'friends_mvp',{operation:'send',handle:'bobby'});
  await rpc(b,'friends_mvp',{operation:'respond',target:req.data.id,decision:'accept'});
  const first=await invite(a);
  await a.click('#chessLeave');
  await status(a,'Room closed');
  const second=await invite(a);
  assert.notEqual(second,first);
  await friends(b);
  await b.click('#friendAlerts');
  const notice=b.locator('#friendInboxList button[data-chess-room="'+second+'"]');
  await notice.waitFor();
  await notice.click();
  await b.waitForSelector('#chessDecline');
  assert.equal(room(b),second);
  const exact=b.url();
  for(const suffix of ['&room='+second,'&other=x','#unexpected']){
    await b.goto(exact+suffix);await see(b,'#chessIssue',/unavailable/i);
    assert.ok(await b.locator('#chessAccept').isHidden());
  }
  await b.goto(exact);await b.waitForSelector('#chessDecline');
  assert.ok(new URL(b.url()).searchParams.get('invite'));
  await b.reload();
  await b.click('#chessDecline');
  await status(a,'declined');
  console.log('PASS Friends invite/cancel, second notification targets exact chess room, F5 and decline');
  await a.click('#chessFriend:enabled');
  await status(a,'Invitation sent');
  const id=room(a);
  assert.ok(id && id!==second);
  await friends(b);
  await b.click('#chessInvites a[data-chess-room="'+id+'"]');
  await b.waitForSelector('#chessAccept');
  assert.equal(room(b),id);
  assert.equal((await rpc(a,'game_room',{p_game:'chess',p_action:'get',p_room:id})).data.status,'waiting');
  await b.click('#chessAccept');
  await Promise.all([status(a,'you: White'),status(b,'you: Black')]);
  await a.click('[data-square=e2]');await a.click('[data-square=e4].move');
  await see(b,'#chessMoves','e4');
  b.once('dialog',d=>d.accept());
  await b.click('#chessLeave');
  await status(a,'1212');await status(b,'1188');
  console.log('PASS native friend picker, exact Friends list, explicit accept, synchronized move and rated result');
  await a.context().grantPermissions(['clipboard-write','clipboard-read'],{origin});
  await a.click('#chessCreate');
  await a.waitForSelector('#chessCopy');
  await a.click('#chessCopy');await see(a,'#chessIssue','Link copied');
  const url=new URL(await a.evaluate(()=>navigator.clipboard.readText()));
  const next=room(a);
  assert.ok(url.origin===origin && url.pathname==='/chess.html' && !url.search);
  assert.ok(url.hash.startsWith('#join=chess.'+next+'.'));
  await login(c,'carol',url.href);
  await c.waitForSelector('#chessAccept');
  assert.equal(new URL(c.url()).hash,'');
  assert.equal((await rpc(a,'game_room',{p_game:'chess',p_action:'get',p_room:next})).data.status,'waiting');
  await c.click('#chessAccept');
  await status(c,'you: Black');
  assert.equal(room(c),next);
  assert.deepEqual((await rpc(c,'friends_mvp',{operation:'friends'})).data,[]);
  await b.goto(origin+'/chess.html?room='+next);
  await see(b,'#chessIssue','unavailable');
  assert.equal(await b.locator('#chessMoves').textContent(),'');
  assert.deepEqual(errors,[]);
  console.log('PASS fresh chess link through login, no auto-join/friendship, hash cleared and outsider denied');
}finally{await browser.close();await server.close();}
