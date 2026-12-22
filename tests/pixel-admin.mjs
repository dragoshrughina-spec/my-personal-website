// node tests/pixel-admin.mjs <browser executable>. Only local assets and synthetic responses.
import assert from 'node:assert/strict';
import {serveAdminFixture} from './fixtures/pixel-admin-page.mjs';
import { isolatedBrowser } from './browser.mjs';

await isolatedBrowser(process.argv[2],async page=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await serveAdminFixture(page);
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'language',{value:'en'});
    const event = {eventId:'test-event',title:'<img src=x>',status:'active',size:100,
      createdAt:'2026-01-01T00:00:00Z',cooldown:60,palette:['#000000','#FFFFFF']};
    const moves = [3,2,1].map(revision=>({revision,username:'fixture',x:1,y:2,color:1,at:event.createdAt}));
    window.calls=[];
    window.fetch=async(url,options)=>{
      if(new URL(url).searchParams.get('mode')!=='pixel-admin') return Response.json({});
      const {operation,args}=JSON.parse(options.body);
      window.calls.push({operation,args,token:options.headers.get('Authorization'),retry:options.headers.has('Idempotency-Key')});
      if(window.fail) throw new TypeError('synthetic network failure');
      if(window.delay) await new Promise(resolve=>{window.finish=resolve;});
      if(operation==='list') return Response.json([event]);
      if(operation==='cooldown') event.cooldown=args.cooldown;
      if(operation==='history') return Response.json(moves);
      if(operation==='create') Object.assign(event,args,{status:'active'});
      if(operation==='undo') for(const row of moves) if(args.revisions.includes(row.revision)) row.undone=true;
      if(['pause','resume','finish','archive'].includes(operation)) {
        event.status={pause:'paused',resume:'active',finish:'finished',archive:'archived'}[operation];
      }
      return Response.json({eventId:event.eventId});
    };
  });

  const visit=role=>page.goto('http://127.0.0.1/admin.html?'+role+'#pixel');
  const panel=page.locator('#pixelAdmin');
  const button=name=>panel.getByRole('button',{name,exact:true});
  const act=async(name,accept=true)=>{
    page.once('dialog',d=>accept?d.accept():d.dismiss());
    await button(name).click();
  };
  await visit('moderator');
  await page.locator('[data-view-panel="comments"]').waitFor();
  assert.equal(await panel.isVisible(),false);
  assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  await page.setViewportSize({width:360,height:800});
  await visit('owner');
  await button('Pause').waitFor();
  assert.equal(await panel.locator('img').count(),0);
  await act('Pause',false);
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  const delay=panel.locator('[name="runtimeCooldown"]');
  await delay.fill('0');
  await button('Change interval').click();
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  await delay.fill('86400');
  await act('Change interval');
  await panel.getByText(/ · 86400 s · /).waitFor();
  await act('Pause');
  await delay.fill('1');
  await act('Change interval');
  await panel.getByText(/ · 1 s · /).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c.operation==='cooldown').map(c=>c.args)),
    [86400,1].map(cooldown=>({eventId:'test-event',cooldown,confirm:true})));
  await act('Resume');
  await button('History').click();
  await panel.getByRole('checkbox').nth(0).check();
  await panel.getByRole('checkbox').nth(1).check();
  await act('Undo selected moves');
  assert.deepEqual(await page.evaluate(()=>window.calls.find(c=>c.operation==='undo').args),
    {eventId:'test-event',revisions:[3,2],confirm:true});
  await act('Finish');
  // Wait for the server response and re-render, not just the confirm click.
  await button('Archive').waitFor();
  assert.equal(await delay.count(),0);
  await act('Archive');
  await button('View board').click();
  await panel.locator('canvas').waitFor();
  await panel.locator('summary').click();
  await panel.locator('[name="title"]').fill('QA');
  await panel.locator('[name="size"]').selectOption('200');
  await panel.locator('[name="cooldown"]').fill('15');
  await panel.locator('[name="palette"]').fill('#aabbcc #AABBCC');
  await button('Create event').click();
  assert.match(await panel.getByRole('status').textContent(),/distinct/);
  await panel.locator('[name="palette"]').fill('#123456 #abcdef');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await act('Create event');
  await button('Pause').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls.find(c=>c.operation==='create').args),
    {title:'QA',size:200,cooldown:15,palette:['#123456','#ABCDEF']});
  assert.ok(await page.evaluate(()=>window.calls.every(c=>c.token==='Bearer test-only'&&!c.retry)));
  const before = await page.evaluate(()=>{window.fail=true;return window.calls.length;});
  await act('Pause');
  await panel.getByText(/Result unconfirmed/).waitFor();
  assert.equal(await page.evaluate(()=>window.calls.length),before+1);
  await page.evaluate(()=>{window.fail=false;window.delay=true;});
  await button('History').click();
  await page.waitForFunction(()=>Boolean(window.finish));
  await page.evaluate(async()=>{window.logout();window.finish();await new Promise(requestAnimationFrame);});
  assert.equal(await panel.textContent(),'');
  assert.deepEqual(errors,[]);
  console.log('PASS isolated Pixel Battle admin — moderator, mobile, confirmation, history, undo, archive, create, no retry, logout');
});
