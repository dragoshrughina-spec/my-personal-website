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
    page.setDefaultTimeout(8000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    // Offline adapter with deterministic network faults. Only this isolated test replaces the module.
    await page.route(base+'js/community-session.js',async route=>{
      const source=await (await route.fetch()).text();
      await route.fulfill({contentType:'text/javascript',body:source+`
        window.calls=[]; window.testSize=Number(sessionStorage.testSize);
        const rpc=client.rpc.bind(client);
        client.rpc=async(name,args)=>{
          if(!name.startsWith('pixel_')) return rpc(name,args);
          window.calls.push([name,args]);
          if(window.disconnected) throw Error('simulated outage');
          if(window.hang && name==='pixel_board') {
            window.hang=false;
            return new Promise(()=>{window.stalled=true;});
          }
          if(window.drop && name==='pixel_place') {
            window.drop=false;
            throw Error('lost before delivery');
          }
          const answer=await rpc(name,args);
          if (name==='pixel_board' && window.testSize) {
            answer.data.size=window.testSize;
            answer.data.cells=[];
            answer.data.full=true;
          }
          return answer;
        };
        window.logout=()=>client.auth.signOut();
      `});
    });
    const canvas=page.locator('#pixelBoard');
    const place=page.locator('#pixelPlace');
    const see=(selector,re)=>page.locator(selector).filter({hasText:re}).waitFor();
    await page.goto(base+'games.html');
    await page.click('a[href="pixel.html"]');
    await see('#pixelEvent',/100×100/);
    assert.equal(await page.locator('#pixelPalette button').count(),32);
    assert.ok(await place.isDisabled());
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await page.setViewportSize({width:390,height:844});
    await canvas.scrollIntoViewIfNeeded();
    const box=await canvas.boundingBox();
    const x=box.x+box.width/2, y=box.y+box.height/2;
    const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([dx,dy],id)=>({x:x+dx,y:y+dy,id}))});
    await touch('touchStart',[[-21,0],[21,0]]);
    await touch('touchMove',[[-63,0],[63,0]]);
    await touch('touchEnd',[]);
    assert.equal(await page.inputValue('#pixelX'),'');
    await touch('touchStart',[[64,0]]);
    await touch('touchEnd',[]);
    const zoomed=Number(await page.inputValue('#pixelX'));
    assert.ok(zoomed>50 && zoomed<65,'pinch changed the coordinate mapping: '+zoomed);
    await touch('touchStart',[[0,0]]);
    await touch('touchMove',[[60,20]]);
    await touch('touchEnd',[]);
    assert.equal(Number(await page.inputValue('#pixelX')),zoomed);
    await touch('touchStart',[[64,0]]);
    await touch('touchEnd',[]);
    assert.ok(Number(await page.inputValue('#pixelX'))<zoomed);
    await page.click('#pixelFit');
    await canvas.focus();
    await page.keyboard.press('ArrowRight');
    await page.fill('#pixelX','101');
    assert.ok(await place.isDisabled());
    await page.fill('#pixelX','20');
    await page.fill('#pixelY','30');
    await page.locator('#pixelPalette button').nth(7).click();
    assert.equal(await page.evaluate(()=>calls.filter(([n])=>n==='pixel_place').length),0);
    await page.evaluate(()=>{window.disconnected=true;window.dispatchEvent(new Event('offline'));});
    await see('#pixelAccess',/Связь потеряна|Offline/);
    assert.ok(await place.isDisabled());
    await page.evaluate(()=>{window.disconnected=false;window.dispatchEvent(new Event('online'));});
    await page.waitForSelector('#pixelPlace:enabled');
    // Exercise cancellation without waiting twelve real seconds.
    await page.evaluate(()=>{
      const timeout=AbortSignal.timeout;
      window.hang=true;
      AbortSignal.timeout=ms=>{
        if(ms!==12000) return timeout(ms);
        const controller=new AbortController();
        AbortSignal.timeout=timeout;
        window.trip=()=>controller.abort(new DOMException('Deadline','TimeoutError'));
        return controller.signal;
      };
    });
    await page.click('#pixelRefresh');
    await page.waitForFunction(()=>window.stalled && !!window.trip);
    await page.evaluate(()=>window.trip());
    await see('#pixelAccess',/Связь потеряна|Offline/);
    assert.ok(await place.isDisabled());
    await page.click('#pixelRefresh');
    await page.waitForSelector('#pixelPlace:enabled');
    await page.evaluate(()=>{window.drop=true});
    await place.click();
    await see('#pixelResult',/подтверждения|Unconfirmed/);
    await place.click();
    await see('#pixelStats',/Мои 1|Mine 1/);
    await see('#pixelAccess',/Следующий ход|Next move/);
    assert.ok(await place.isDisabled());
    const requests=await page.evaluate(()=>calls.filter(([n])=>n==='pixel_place').map(([,a])=>a));
    assert.equal(requests.length,2);
    assert.deepEqual(requests[0],requests[1]);
    assert.deepEqual([requests[1].p_x,requests[1].p_y,requests[1].p_color],[19,29,7]);
    assert.ok(await page.evaluate(()=>calls.some(([n,a])=>n==='pixel_board' && a.p_since>0)));
    await page.click('#pixelMore');
    assert.equal(await page.getAttribute('#pixelMore','aria-expanded'),'true');
    await page.evaluate(()=>window.logout());
    await see('#pixelAccess',/Войди|Sign in/);
    assert.ok(await place.isDisabled());
    assert.doesNotMatch(await page.innerText('#pixelStats'),/Мои|Mine/);
    for (const [size,width,height] of [[50,320,568],[200,844,390],[100,1440,900]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(n=>{sessionStorage.testSize=String(n)},size);
      await page.reload();
      await see('#pixelEvent',String(size)+'×'+size);
      await canvas.click({position:{x:10,y:10}});
      assert.equal(await page.getAttribute('#pixelX','max'),String(size));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Pixel demo: pinch, pan, tap, keyboard, bounds, network, same-id retry, delta, cooldown, guest and three sizes.');
  });
} finally {
  if(server?.exitCode===null){ const exit=once(server,'exit'); server.kill(); await exit; }
  // Only the fresh scratch build of this test is disposable.
  await rm(temp,{recursive:true,force:true});
}
