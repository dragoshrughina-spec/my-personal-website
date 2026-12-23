// Real Chromium + two authenticated cookie jars + disposable SQL per destination.
// No HTTP response stubs. All outgoing requests must remain on loopback.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.argv[3]});

const rpc=(p,args)=>p.evaluate(async args=>{
  const {client}=await import('/js/community-session.js');
  return client.rpc('game_room',args);
},args);
async function scenario(name,game,button,active,width) {
  let db;
  const server=await startPreview({engine:process.argv[2],port:0,prepareFixture(pg){db=pg;}});
  const {origin,invitations}=server;
  const path='/'+(name==='games'?'tic-tac-toe':name)+'.html';
  const contexts=[],joins=[],errors=[];
  let proof,otherAccepted;
  async function tab(){
    const context=await browser.newContext({locale:'en-US',viewport:{width,height:850},serviceWorkers:'block'});
    contexts.push(context);
    context.setDefaultTimeout(10000);
    await context.route('**/*',async r=>{
      const req=r.request(),url=new URL(req.url());
      if(url.origin!==origin){errors.push('external');return r.abort();}
      if(url.search.includes('join') || url.search.includes('000034')) errors.push('sensitive query');
      if(url.pathname==='/api/rpc' && req.postDataJSON().args?.p_action==='join') joins.push(req.postDataJSON().args);
      if(url.pathname==='/api/me' && req.postDataJSON().once) {
        proof=req.postDataJSON();
        // Try the tab handle under another valid cookie before its first redemption.
        const other=await contexts[0].request.post(origin+'/api/me',{data:proof,headers:{Origin:origin}});
        otherAccepted=Boolean((await other.json()).loginJoin);
      }
      return r.continue();
    });
    const p=await context.newPage();
    p.on('pageerror',e=>errors.push(e.name));
    return p;
  }
  async function login(p,who,target='/friends.html'){
    await p.waitForURL(origin+'/login');
    await p.fill('[name=code]',invitations[who]);
    await p.click('form button');
    await p.waitForURL(origin+target);
    await p.locator('[data-demo-banner]').filter({hasText:'@'+who}).waitFor();
    assert.equal(new URL(p.url()).hash,'');
  }
  async function clean(p) {
    assert.ok(await p.evaluate(()=>!sessionStorage.getItem('dragos.preview.returnOnce') &&
      !JSON.stringify([localStorage,sessionStorage]).includes('000034')));
  }
  try{
    const a=await tab(),b=await tab(),c=await tab();
    await a.goto(origin);
    await login(a,'alice');
    const create=async()=>(await rpc(a,{p_action:'create',p_game:game,p_request:randomUUID()})).data.roomId;
    const id=await create();
    await db.query("update private_community.room_codes set code='000034' where id=$1",[id]);
    const href=origin+path+'#join='+game+'.'+id+'.000034';
    const get=()=>rpc(a,{p_action:'get',p_game:game,p_room:id});
    await b.goto(href);
    await b.waitForURL(origin+'/login');
    await clean(b);
    await login(b,'bobby',path);
    await b.waitForSelector(button+':enabled');
    await clean(b);
    assert.equal((await get()).data.status,'waiting');
    assert.equal(joins.length,0);
    assert.ok(proof?.once);
    assert.equal(otherAccepted,false);
    const replay=async p=>(await p.context().request.post(origin+'/api/me',{data:proof,headers:{Origin:origin}})).json();
    assert.equal(Boolean((await replay(b)).loginJoin),false);
    assert.equal(Boolean((await replay(a)).loginJoin),false);
    assert.ok(await b.evaluate(async game=>{
      const {client}=await import('/js/community-session.js');
      const user=(await client.auth.getSession()).data.session.user;
      return !client.takeLoginJoin(game,user.id);
    },game));
    assert.equal((await rpc(b,{p_action:'get',p_game:game,p_room:id})).error.message,'NOT_FOUND');
    await b.click(button);
    if(name==='friends')await b.waitForURL(origin+'/tic-tac-toe.html?room='+id);
    await b.waitForSelector(active);
    assert.equal(joins.length,1);
    assert.ok(joins[0].p_room===id && joins[0].p_code==='000034' && joins[0].p_game===game);
    assert.equal((await get()).data.status,game==='xo'?'playing':'placing');
    assert.equal(await b.locator(button).isVisible(),false);
    await b.reload();
    await b.waitForSelector(active);
    assert.equal(await b.locator(button).isVisible(),false);
    assert.equal(joins.length,1);
    console.log('PASS login → '+path+' exact link, one-use session, leading zeros and explicit SQL join');
    if(name==='friends'){
      for(const target of ['chats','button','pixel']){
        await b.goto(origin+'/'+target+'.html');
        await b.waitForSelector('.account-entry[data-account-state="signed-in"]');
        assert.equal(await b.locator('html').getAttribute('lang'),'en');
        assert.deepEqual(await b.locator('nav.dsv-nav-links a').allTextContents(),['Friends','Chats','Pixel Battle','Button','Games','Chess']);
      }
      console.log('PASS Multiplayer adapter EN menu, signed-in identity and lang');
    }
    const second=await create();
    const secondCode=(await rpc(a,{p_action:'get',p_game:game,p_room:second})).data.code;
    const fragment='#join='+game+'.'+second+'.'+secondCode;
    if(name==='friends'){
      await c.goto(origin+path+fragment);
      await db.query("update private_community.room_codes set expires_at=now()-interval '1 second' where id=$1",[second]);
      await login(c,'carol',path);
    }else if(name==='games'){
      await c.goto(origin+path+fragment);
      await c.waitForURL(origin+'/login');
      await c.clock.install();
      await c.clock.fastForward(301000);
      await login(c,'carol');
    }else{
      await c.goto(origin+path+'?next=//invalid.example'+fragment);
      await login(c,'carol');
    }
    await c.waitForSelector('#xoCreateCodeBtn:enabled');
    await clean(c);
    assert.equal(await c.locator('#xoJoinConfirmBtn').isVisible(),false);
    assert.equal(joins.length,1);
    assert.equal((await rpc(c,{p_action:'get',p_game:game,p_room:id})).error.message,'NOT_FOUND');
    assert.deepEqual(errors,[]);
    console.log('PASS '+name+' rejected '+({friends:'expired reservation',games:'login timeout',battleship:'untrusted redirect'})[name]+', no guest seat');
  }finally{
    await Promise.all(contexts.map(ctx=>ctx.close()));
    await server.close();
  }
}
try{
  await scenario('friends','xo','#xoJoinConfirmBtn','#netPanel:not([hidden]) #netBoard .cell',390);
  await scenario('games','xo','#netJoinConfirmBtn','#netStatus',1280);
  await scenario('battleship','battleship','#seaJoinConfirmBtn','#placement',320);
} finally { await browser.close(); }
