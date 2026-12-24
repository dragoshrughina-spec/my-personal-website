import {anonymousDisabledPolicyClient} from './fixtures/disabled-policy.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {isolatedBrowser} from './browser.mjs';

// The actual page, bot and online mode controller, with no external accounts
// or provider. After load switch the browser offline; record every request.
const root=resolve(process.argv[3]||'.');
await isolatedBrowser(process.argv[2],async page=>{
  page.setDefaultTimeout(4000);
  const issues=[],requests=[];
  page.on('pageerror',e=>issues.push(e.message));
  page.on('request',r=>requests.push(r.url()));
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url()), p=u.pathname;
    if(u.hostname!=='127.0.0.1')return route.abort();
    if(!process.argv[3]&&['/js/site-settings.js','/js/account-indicator.js'].includes(p))
      return route.fulfill({contentType:'text/javascript',body:''});
    if(!process.argv[3]&&p==='/js/community-session.js')
      return route.fulfill({contentType:'text/javascript',body:anonymousDisabledPolicyClient});
    if(!/^\/(tic-tac-toe\.html|(?:games|js|css)\/[\w.-]+|play\/(?:js|css)\/game-focus-v429-[a-f0-9]{12}\.(?:js|css)|[\w.-]+\.(?:ico|png|json))$/.test(p))return route.abort();
    const path=resolve(root,'.'+p);
    const type=p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':p.endsWith('.html')?'text/html; charset=utf-8':'application/octet-stream';
    return route.fulfill({contentType:type,body:await readFile(path)}).catch(()=>{});
  });
  await page.addInitScript(()=>{Object.defineProperty(navigator,'language',{value:location.search.slice(1)});});
  for(const lang of ['ru','en']){
    const ru=lang==='ru';
    await page.setViewportSize({width:ru?320:390,height:844});
    await page.goto('http://127.0.0.1/tic-tac-toe.html?'+lang);
    await page.waitForLoadState('networkidle');
    await page.context().setOffline(true);requests.length=0;
    const keys=()=>page.evaluate(()=>JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)]));
    const before=await keys(),botStatus=await page.locator('#botStats').innerText();
    const cell=i=>page.locator('#localBoard button').nth(i),status=()=>page.locator('#localStatus').innerText();
    await page.getByRole('button',{name:ru?'Играть с другом':'Play with a friend',exact:true}).tap();
    assert.ok(await page.locator('#localPanel').isHidden()); assert.ok(await page.locator('#netPanel').isHidden());
    await page.getByRole('button',{name:ru?'На одном устройстве':'On one device',exact:true}).tap();
    assert.equal(await status(),ru?'Ход: X':'Turn: X');
    assert.equal(await page.locator('#localBoard button:enabled').count(),9);
    assert.ok(await page.evaluate(()=>Array.from(document.querySelectorAll('#localBoard .cell')).every(c=>c.offsetHeight>=44&&c.offsetWidth>=44)&&document.documentElement.scrollWidth<=innerWidth));
    // Enter while focus is on a real board square. No game tree, score or network may be recreated.
    const fullscreen=page.locator('#game > [data-game-focus-toggle]');
    await fullscreen.waitFor();await cell(0).focus();await page.keyboard.press('f');
    await page.waitForFunction(()=>document.querySelector('[data-game-focus-toggle]').getAttribute('aria-pressed')==='true');
    await cell(0).focus();await page.keyboard.press('Enter');
    assert.ok(await cell(1).evaluate(e=>e===document.activeElement));
    await page.keyboard.press('Space');assert.equal(await status(),ru?'Ход: X':'Turn: X');
    await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('[data-game-focus-toggle]').getAttribute('aria-pressed')==='false');
    assert.equal(await page.locator('#localBoard button:disabled').count(),2);
    // Switching away pauses local input and preserves the two played squares.
    await page.locator('#onlineMode').tap();assert.ok(await page.locator('#netPanel').isVisible());assert.ok(await page.locator('#localPanel').isHidden());
    if(process.argv[3])assert.ok(await page.locator('#createRoom').isDisabled());
    await page.locator('#localMode').tap();assert.equal(await page.locator('#localBoard button:disabled').count(),2);
    for(const i of [4,2,8])await cell(i).tap();
    assert.equal(await status(),ru?'Победитель: X':'Winner: X');
    assert.equal(await page.locator('#localBoard .win').count(),3);
    assert.equal(await page.locator('#localBoard button:enabled').count(),0);
    await page.locator('#localAgain').tap();
    for(const i of [0,3,1,4,8,5])await cell(i).tap();
    assert.equal(await status(),ru?'Победитель: O':'Winner: O');
    await page.locator('#localAgain').tap();
    for(const i of [0,1,2,4,3,5,7,6,8])await cell(i).tap();
    assert.equal(await status(),ru?'Ничья':'Draw');
    assert.equal(await page.locator('#localBoard .win').count(),0);
    await page.locator('#localAgain').tap();await cell(3).tap();await page.locator('#localAgain').tap();
    assert.equal(await page.locator('#localBoard button:enabled').count(),9);
    assert.equal(await keys(),before,'local play cannot change account/bot/room storage');
    assert.deepEqual(requests,[],'no requests throughout local play incl. mode selection');
    await page.locator('#soloMode').tap();assert.ok(await page.locator('#soloPanel').isVisible());assert.ok(await page.locator('#friendModes').isHidden());
    assert.equal(await page.locator('#botStats').innerText(),botStatus);
    await page.context().setOffline(false);
    console.log('PASS mobile '+lang+': X and O wins, draw, replay/reset, keyboard/touch, mode switch; no requests or stats writes');
  }
  assert.deepEqual(issues,[]);
},{hasTouch:true,isMobile:true});
