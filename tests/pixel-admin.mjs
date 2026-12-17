// node tests/pixel-admin.mjs <browser executable>. Only local assets and synthetic responses.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isolatedBrowser } from './browser.mjs';

const read = name => readFile(new URL('../'+name,import.meta.url),'utf8');
const ownerId = (await read('js/community-admin.js')).match(/^const ownerId = '([^']+)'/m)[1];
const imports = Object.fromEntries(['app','auth'].map(name=>[
  'https://www.gstatic.com/firebasejs/11.10.0/firebase-'+name+'.js','/'+name+'.js'
]));
const html = (await read('admin.html')).replace('<head>',
  '<head><script type="importmap">'+JSON.stringify({imports})+'</script>');
const local = new Set(['css/style.css','css/admin.css','js/community-admin.js','js/community-api.js',
  'js/admin-transport.js','js/social-locale.js','js/pixel-admin.js','js/pixel-palette.js']);
const replacements = {
  'app.js':'export const initializeApp=()=>({});',
  'auth.js':`
    export const signInWithEmailAndPassword=()=>{},setPersistence=()=>{},browserSessionPersistence={};
    export const getAuth=()=>({currentUser:location.search==='?owner'
      ?{uid:${JSON.stringify(ownerId)},getIdToken:async()=>'test-only'}:null});
    export const onAuthStateChanged=(auth,callback)=>{
      window.logout=()=>{auth.currentUser=null;callback(null);};
      queueMicrotask(()=>callback(auth.currentUser));
    };`,
  'js/admin-site.js':'export {};',
  'js/community-session.js':`
    const session=location.search==='?moderator' ? {access_token:'fixture',user:{id:'mod'}} : null;
    export const client={
      auth:{onAuthStateChange:fn=>queueMicrotask(()=>fn('INITIAL_SESSION',session)),getSession:async()=>({data:{session}})},
      rpc:async(name,args)=>({data:name==='pixel_board'?{eventId:args.p_event,cells:[[1,2,1]]}:['comments.moderate']})
    };`
};

await isolatedBrowser(process.argv[2],async page=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.route('http://127.0.0.1/**',async route=>{
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name==='admin.html') return route.fulfill({contentType:'text/html',body:html});
    if (!local.has(name) && !Object.hasOwn(replacements,name)) return route.abort();
    return route.fulfill({contentType:name.endsWith('.css')?'text/css':'text/javascript',
      body:replacements[name] ?? await read(name)});
  });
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
