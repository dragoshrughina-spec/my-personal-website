// Serve the checked-in profile bytes and the Multiplayer build in separate contexts.
// Both use the same real loopback API and synthetic identities. No hosted login.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
let pg;
const server=await startPreview({engine:process.argv[2],port:0,prepareFixture(db){pg=db;}});
const {origin,invitations}=server;
const browser=await chromium.launch({executablePath:process.argv[3]});
const errors=[];
async function open(name,width,locale,raw){
  const ctx=await browser.newContext({locale,viewport:{width,height:820},serviceWorkers:'block'});
  ctx.setDefaultTimeout(7000);
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(u.origin!==origin)return r.abort();
    if(raw && u.pathname!=='/css/demo.css' && /^\/(account\.html|js\/(account|my-statistics|account-indicator|social-locale|avatar-picker|username-availability|friend-record|friend-session|site-settings)\.js|css\/[\w-]+\.css)$/.test(u.pathname))
      return r.fulfill({path:u.pathname.slice(1)});
    return r.continue();
  });
  const p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.name));
  await p.goto(origin+'/login');
  await p.fill('[name=code]',invitations[name]);
  await p.click('form button');
  await p.waitForURL(origin+'/friends.html');
  await p.click('.account-entry');
  await p.waitForSelector('#communityProfile [type=submit]:enabled');
  assert.equal(await p.locator('[data-demo-banner]').count(),raw?0:1);
  return p;
}
const stat=p=>p.locator('[data-stat-game=chess] dd').last();
try{
  const a=await open('alice',320,'en-US',true);
  const b=await open('bobby',390,'ru-RU',false);
  for(const [p,en,emoji] of [[a,true,'🐶'],[b,false,'🐼']]){
    assert.equal(await p.getAttribute('html','lang'),en?'en':'ru');
    assert.equal(await p.textContent('#accountHeading'),en?'My Profile':'Мой профиль');
    await stat(p).filter({hasText:en?'Unrated':'Нет партий'}).waitFor();
    assert.ok(await p.isVisible('#emailConfirmedBadge'));
    assert.ok(await p.isHidden('#ownerBadge'));
    assert.ok(await p.isHidden('#avatarPickerDialog'));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    const trigger=p.locator('#avatarHeroTrigger');
    await trigger.press('Enter');
    await p.getByRole('dialog').waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'),'true');
    await p.keyboard.press('ArrowRight');
    assert.ok(await p.evaluate(()=>document.activeElement.matches('.avatar-choice')));
    await p.keyboard.press('Escape');
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    await p.click('#avatarEditBtn');
    await p.locator('.avatar-choice[value="'+emoji+'"]').click();
    await p.click('#avatarPickerDone');
    assert.ok(await p.isHidden('#avatarPickerDialog'));
    assert.ok(await p.isVisible('#avatarUnsavedHint'));
    await p.fill('[name=displayName]',en?'Игрок Alice':'Player Bob');
    if(en)await p.fill('[name=username]','alice_test');
    await p.click('#communityProfile [type=submit]');
    await p.locator('#profileStatus').filter({hasText:/Profile saved|Профиль сохранён/}).waitFor();
    await p.reload();
    await p.waitForSelector('#communityProfile [type=submit]:enabled');
    assert.equal(await p.textContent('#playerAvatarEmoji'),emoji);
    assert.equal(await p.textContent('#playerHandle'),en?'@alice_test':'@bobby');
    assert.equal(await p.textContent('#playerDisplayName'),en?'Игрок Alice':'Player Bob');
    assert.ok(await p.isHidden('#avatarPickerDialog'));
  }
  console.log('PASS repository account.html + Multiplayer, EN/RU 320/390, closed dialog, keyboard, Escape focus, save and F5');
  const send=(p,d)=>p.evaluate(async d=>(await import('/js/community-session.js')).request('chess',d),d);
  const invalid=await a.evaluate(async()=>{
    const {request}=await import('/js/community-session.js');
    const fields={display_name:'Test',username:'bobby',avatar:'🐼'};
    return [(await request('profile',fields)).error?.code,
      (await request('profile',{...fields,username:'forged',user_id:crypto.randomUUID()})).error?.code,
      (await request('me')).username];
  });
  assert.deepEqual(invalid,['23505','INVALID_REQUEST','alice_test']);
  const r=await send(a,{action:'create',control:'3+2'});
  const start=await send(b,{action:'join',code:r.code});
  await send(a,{action:'resign',room:r.id,revision:start.revision});
  await Promise.all([a.reload(),b.reload()]);
  await stat(a).filter({hasText:'1188'}).waitFor();
  await stat(b).filter({hasText:'1212'}).waitFor();
  await pg.exec("update auth.users set email_confirmed_at=null where id=(select user_id from public.community_profiles where username='carol')");
  const c=await open('carol',1280,'en-US',false);
  assert.ok(await c.isHidden('#emailConfirmedBadge'));
  await stat(c).filter({hasText:'Unrated'}).waitFor();
  const bad=await c.evaluate(async()=>{const {client}=await import('/js/community-session.js');return client.rpc('native_chess_rating',{player:crypto.randomUUID()});});
  assert.ok(bad.error);
  // Separate negative case. Simulate the public SDK switching accounts in place
  // and failing the next read. The Preview normally navigates on a session change.
  await a.route(origin+'/js/community-session.js',async route=>{
    const response=await route.fetch();
    await route.fulfill({response,body:(await response.text())+`
      const handlers=[],subscribe=client.auth.onAuthStateChange;
      client.auth.onAuthStateChange=fn=>{handlers.push(fn);return subscribe(fn);};
      window.switchFixture=(logout)=>{
        client.rpc=async()=>({error:{code:'UNAVAILABLE'}});
        client.from=()=>{throw Error('failed profile read');};
        if(logout)for(const fn of handlers)fn('SIGNED_OUT',null);
        const next={user:{id:crypto.randomUUID()}};
        client.auth.getSession=async()=>({data:{session:next}});
        for(const fn of handlers)fn('SIGNED_IN',next);
      };`});
  });
  for(const logout of [false,true]){
    await a.reload();
    await a.waitForSelector('#communityProfile [type=submit]:enabled');
    await stat(a).filter({hasText:'1188'}).waitFor();
    await a.click('#avatarEditBtn');
    const clean=await a.evaluate(logout=>{
      window.switchFixture(logout);
      const get=id=>document.getElementById(id);
      return !get('avatarPickerDialog').open && !get('profileStatus').textContent &&
        !get('supportRequestsStatus').textContent && get('emailConfirmedBadge').hidden &&
        !get('mineStatsCards').textContent.includes('1188') &&
        get('playerHandle').textContent==='@no_username' && get('playerDisplayName').textContent==='Player';
    },logout);
    assert.ok(clean,'clear old identity synchronously');
    await a.locator('#profileStatus').filter({hasText:'Could not load profile'}).waitFor();
    assert.equal(await a.inputValue('[name=displayName]'),'');
    assert.equal(await a.inputValue('[name=username]'),'');
    assert.equal(await a.textContent('#playerAvatarEmoji'),'🐾');
    assert.ok(await a.isDisabled('#communityProfile [type=submit]'));
  }
  console.log('PASS simulated auth change and failed profile read clear prior identity, rating and dialog');
  assert.deepEqual(errors,[]);
  console.log('PASS native ledger → profile 1188/1212, unrated third player, unconfirmed badge absent, foreign rating denied');
}finally{await browser.close();await server.close();}
