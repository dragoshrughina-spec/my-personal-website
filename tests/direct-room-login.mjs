// Browser, three independent cookie jars and a real in-process PostgreSQL DB.
// No cloud calls or provider keys. The test stops at confirmation, except for
// one explicit recipient action to prove that login never accepted the invite.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.argv[3]});
async function check(tag,game){
  let players;
  const preview=await startPreview({port:0,engine:process.argv[2],async prepareFixture(db){
    players=Object.fromEntries((await db.query('select username,user_id as id from public.community_profiles')).rows.map(p=>[p.username,p.id]));
    await db.query('insert into private_community.friend_links(sender,recipient,accepted_at) values($1,$2,now())',[players.alice,players.bobby]);
  }});
  const {origin,invitations}=preview, contexts=[],admissions=[];
  const path='/'+tag+'.html';
  async function pageFor(){
    const ctx=await browser.newContext({serviceWorkers:'block',locale:'en-US',viewport:{width:390,height:844}});
    contexts.push(ctx);ctx.setDefaultTimeout(14000);
    await ctx.route('**/*',r=>{
      const req=r.request(),url=new URL(req.url());assert.equal(url.origin,origin);
      if(url.pathname==='/api/rpc' && ['join','accept'].includes(req.postDataJSON().args?.p_action))admissions.push(req.postDataJSON().args.p_action);
      return r.continue();
    });
    return ctx.newPage();
  }
  async function auth(p,user){
    await p.locator('form input[name=code]').fill(invitations[user]);
    await p.locator('form button').click();
    await p.locator('[data-demo-banner]').filter({hasText:'@'+user}).waitFor();
  }
  const rpc=(p,args)=>p.evaluate(async a=>(await import('/js/community-session.js')).client.rpc('game_room',a),args);
  try{
    const host=await pageFor(),guest=await pageFor(),other=await pageFor();
    await host.goto(origin);await auth(host,'alice');
    const created=await rpc(host,{p_action:'invite',p_game:game,p_peer:players.bobby,p_request:randomUUID()});
    assert.ok(created.data?.roomId,JSON.stringify(created));
    const r=created.data,query='?room='+r.roomId+(game==='battleship'?'':'&invite='+r.inviteId);
    const href=origin+path+query, inspect=async()=>(await rpc(host,{p_action:'get',p_game:game,p_room:r.roomId})).data;
    await other.goto(href);await auth(other,'carol');
    assert.equal(new URL(other.url()).search,'');assert.equal((await inspect()).status,'waiting');
    await guest.goto(href);await guest.waitForURL(origin+'/login');await guest.reload();
    assert.equal(await guest.evaluate(()=>history.state.link.kind),'direct');
    await auth(guest,'bobby');
    await guest.waitForURL(u=>u.pathname===path&&u.search===query);
    assert.equal((await inspect()).status,'waiting');assert.deepEqual(admissions,[]);
    await guest.reload();await guest.locator('[data-demo-banner]').filter({hasText:'@bobby'}).waitFor();
    assert.equal(new URL(guest.url()).search,query);assert.equal((await inspect()).status,'waiting');
    if(game==='chess')await guest.locator('#chessConfirm button').first().click();
    else if(game==='battleship')await guest.locator('#accept').click();
    else await rpc(guest,{p_action:'accept',p_game:game,p_room:r.roomId,p_request:randomUUID()});
    await host.waitForFunction(async ([game,id])=>(await(await import('/js/community-session.js')).client.rpc('game_room',
      {p_action:'get',p_game:game,p_room:id})).data.status!=='waiting',[game,r.roomId]);
    assert.deepEqual(admissions,['accept']);
    console.log('PASS '+game+': wrong account denied, actual recipient login and F5 preserve exact invite; only explicit accept starts game.');
  }finally{await Promise.all(contexts.map(c=>c.close()));await preview.close();}
}
try{for(const [tag,game] of [['games','xo'],['battleship','battleship'],['chess','chess']])await check(tag,game);}
finally{await browser.close();}
