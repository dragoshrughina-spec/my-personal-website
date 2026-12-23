import { isolatedBrowser } from './browser.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [browser] = process.argv.slice(2);
const temp = await mkdtemp(join(tmpdir(),'dragos-demo-check-'));
let server;
try {
  execFileSync(process.execPath,['preview/demo-build.mjs',temp]);
  server=spawn(process.execPath,['preview/demo-serve.mjs',temp,'0'],{stdio:['ignore','pipe','inherit']});
  const [data]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo server stopped')})]);
  const base=data.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(base);
  await isolatedBrowser(browser,async page=>{
    page.setDefaultTimeout(5000);
    // Chromium mobile layout and touch input, synthetic cutout and keyboard viewport.
    // This is not a physical Android or iOS device.
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    const viewport=async(width,height,side=0)=>{
      await cdp.send('Emulation.setDeviceMetricsOverride',{mobile:true,width,height,deviceScaleFactor:2});
      await cdp.send('Emulation.setSafeAreaInsetsOverride',{insets:{left:side,right:side,top:side?0:24,bottom:26}});
    };
    async function visible(selector,side,bottom=0){
      const rect=await page.locator(selector).evaluate(el=>{
        const r=el.getBoundingClientRect();
        return [r.left,r.right,r.top,r.bottom,innerWidth,innerHeight,el.scrollWidth-el.clientWidth];
      });
      const [left,right,top,end,w,h,overflow]=rect;
      assert.ok(left>=side && right<=w-side && top>=0 && end<=h-bottom+1 && overflow<=1,
        selector+' '+JSON.stringify(rect));
    }
    await viewport(390,844);
    await page.goto(base+'chats.html');
    const rowColor=text=>page.locator('#chatMessages li').filter({has:page.locator('p').filter({hasText:text})})
      .evaluate(li=>getComputedStyle(li).backgroundColor);
    await page.locator('#chatSend textarea:visible').waitFor();
    await page.fill('#chatSend textarea','@demo самому себе');
    await page.click('#chatSend [type=submit]');
    await page.locator('#chatMessages p').filter({hasText:'@demo самому себе'}).waitFor();
    assert.equal(await rowColor('Кто сыграет партию?'),'rgb(237, 240, 242)');
    assert.equal(await rowColor('@demo, сыграем вместе?'),'rgb(255, 241, 172)');
    assert.equal(await rowColor('@demo самому себе'),'rgb(220, 236, 255)');
    console.log('PASS offline demo, three viewer-relative colors including own self-mention');
    await page.goto(base+'friends.html');
    await page.waitForSelector('#friendsList button');
    await page.locator('#friendsList button').filter({hasText:/Профиль|Profile/}).first().tap();
    await visible('#friendProfileDialog',0,26);
    await page.tap('#profileDialogInviteBtn');
    await visible('#gameInviteDialog',0,26);
    await page.tap('#inviteDialogCancelBtn');
    await page.locator('#incomingGameInvites button').filter({hasText:/Принять|Accept/}).tap();
    await page.waitForSelector('#friendRoomBoard [data-value=X]');
    await viewport(844,390,40);
    await visible('#friendRoom',40,26);
    await visible('#friendRoomBoard',40,26);
    await page.tap('#friendRoomBoard [data-cell="0"]');
    await page.waitForSelector('#friendRoomBoard [data-cell="0"][data-value="O"]');
    await page.tap('#friendRoomClose');
    for (const [name,input] of [['friends','#userSearchInput'],['chess','#chesscomHandle'],['pixel','#pixelX'],['chats','#chatSend textarea']]) {
      await viewport(390,844);
      await page.goto(base+name+'.html');
      await page.locator(input+':enabled').waitFor();
      await page.tap(input);
      await viewport(390,355);
      await page.fill(input,name==='pixel'?'17':'fixture');
      await page.locator(input).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      assert.ok(await page.locator(input).evaluate(el=>el===document.activeElement));
      await visible(input,0,26);
      assert.doesNotMatch(await page.locator('meta[name=viewport]').getAttribute('content'),/user-scalable\s*=\s*no|maximum-scale\s*=\s*1/);
      await viewport(844,390,40);
      await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      await visible('.site-navigation',40);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS mobile viewport: touch dialogs, landscape board, safe insets, focus on keyboard resize, page zoom allowed.');
  },{hasTouch:true,isMobile:true});
} finally {
  if(server?.exitCode===null){ const exit=once(server,'exit'); server.kill(); await exit; }
  // Only the fresh scratch build of this test is disposable.
  await rm(temp,{recursive:true,force:true});
}
