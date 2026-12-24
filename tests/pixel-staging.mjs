// Run from repository root. Local assets only; live requests are never mocked.
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const ref='udsvbdusippbtoppkteq', db='https://'+ref+'.supabase.co';
const origin='http://127.0.0.1:8799', ably='https://main.realtime.ably.net';
const endpoint=db+'/functions/v1/site-posts';
const read=file=>readFile(file,'utf8');
const files=new Map();
const html=(await read('pixel.html')).replace(/<script[^>]*src="js\/(?:site-settings|account-indicator)[^>]*><\/script>/g,'')
  .replace(/<link[^>]+https:\/\/fonts\.[^>]+>/g,'');
files.set('/pixel.html',html);
files.set('/login.html','<!doctype html><title>Preview Auth</title>');
for(const m of html.matchAll(/href="(css\/[^"?]+)/g)) files.set('/'+m[1],await read(m[1]));
for(const name of ['pixel','pixel-network','game-revision','pixel-delta','friend-session','social-locale','realtime','legal-ui','policy-state','policy-game-entry'])
  files.set('/js/'+name+'.js',await read('js/'+name+'.js'));
files.set('/js/community-session.js',await read('preview/auth/community-session.js'));
files.set('/js/preview-config.js',await read('preview/config.js'));
files.set('/js/community-api.js','export const endpoint='+JSON.stringify(endpoint));
for(const body of files.values()){
  assert(!/iekbkygmbhaogjlewnfk|dragosvsegda\.online|firebaseio|service_role|sb_secret_/i.test(body));
  for(const m of body.matchAll(/from ['"]\.\/([^'"]+)['"]/g)) assert(files.has('/js/'+m[1]),m[1]);
}
assert.deepEqual([...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m=>m[1]),['js/social-locale.js','js/pixel.js','js/legal-ui.js','js/policy-game-entry.js']);
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const live=process.argv[2]==='--live';
const spectator=process.argv[2]==='--spectator';
assert(live || spectator || process.argv[2]==='--offline');
let streams=0;
const sessions=[], waiting=new Set();
const writesReady=Promise.withResolvers();
let browser, stage='inputs',event,key,passed=false,invalidRequest=false;

async function bounded(task,ms=20000) {
  let timer;
  try{
    return await Promise.race([task,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('Timeout')),ms);
    })]);
  }finally{clearTimeout(timer);}
}

// Check the actual outgoing request before forwarding it. Only Ably can
// authenticate this JWT; the harness additionally checks least privilege.
function verifyStream(url,auth,eventId) {
  const channels=['pixel-preview:lobby','pixel-preview:'+eventId];
  assert.deepEqual([...url.searchParams.keys()].sort(),['channels','v']);
  assert.deepEqual(url.searchParams.get('channels').split(',').sort(),[...channels].sort());
  assert(url.searchParams.get('v')==='1.2');
  assert(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth));
  const claims=JSON.parse(Buffer.from(auth.split('.')[1],'base64url'));
  assert(Number.isSafeInteger(claims.exp) && Number.isSafeInteger(claims.iat) &&
    claims.exp>Date.now()/1000 && claims.exp-claims.iat===600);
  assert(/^viewer-[a-f0-9-]{36}$/.test(claims['x-ably-clientId']));
  assert.deepEqual(JSON.parse(claims['x-ably-capability']),
    Object.fromEntries(channels.map(c=>[c,['subscribe']])));
}

try{
  if(spectator){
    // Only the existing public Preview settings are needed. No account or write.
    if(process.stdin.isTTY || process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG)throw Error();
    let raw='';
    for await(const chunk of process.stdin){raw+=chunk;if(raw.length>1024)throw Error();}
    const cfg=JSON.parse(raw);
    assert(cfg.ref===ref && /^sb_publishable_[\w-]+$/.test(cfg.publishable));
    assert(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(cfg.event));
    key=cfg.publishable;event=cfg.event;
  }
  if(live){
    if(process.stdin.isTTY || process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG) throw Error();
    let raw='';
    for await(const part of process.stdin){raw+=part;if(raw.length>4096) throw Error();}
    const cfg=JSON.parse(raw);
    raw='';
    key=cfg.key;
    assert(Array.isArray(cfg.users) && typeof key==='string');
    assert(/^sb_publishable_[\w-]+$/.test(key) && cfg.users.length===2);
    assert(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(cfg.event));
    assert(new Set(cfg.users.map(u=>u.email)).size===2);
    for(const u of cfg.users) assert(typeof u.email==='string' && /^[a-z0-9._+-]+@example\.invalid$/.test(u.email) &&
      typeof u.password==='string' && u.password.length>0);
    stage='preview auth';
    for(const u of cfg.users){
      const res=await fetch(db+'/auth/v1/token?grant_type=password',{method:'POST',redirect:'error',
        signal:AbortSignal.timeout(12000),headers:{apikey:key,'Content-Type':'application/json'},body:JSON.stringify({email:u.email,password:u.password})});
      u.password='';
      assert(res.ok);
      const s=await res.json();
      sessions.push(s);
      assert(s.access_token && s.refresh_token && s.user.id && s.user.email===u.email && s.user.email_confirmed_at);
    }
    assert(sessions[0].user.id!==sessions[1].user.id);
    event=cfg.event;
  }
  stage='browser';
  browser=await chromium.launch({executablePath:process.argv[3],args:['--disable-background-networking']});
  async function open(i){
    const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:i?390:1280,height:820}});
    ctx.setDefaultTimeout(20000);
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===origin && files.has(url.pathname))return route.fulfill({
        body:files.get(url.pathname),contentType:url.pathname.endsWith('.js')?'text/javascript':
          url.pathname.endsWith('.css')?'text/css':'text/html; charset=utf-8'});
      if((live || spectator) && (url.origin===db || url.origin==='https://esm.sh' ||
        (url.origin===ably && url.pathname==='/event-stream'))){
        try{
          if(spectator && req.method()!=='OPTIONS'){
            const read=url.origin===db && /^\/rest\/v1\/rpc\/(?:pixel_(board|stats)|community_policy_status)$/.test(url.pathname) && req.method()==='POST';
            const ticket=url.href===endpoint+'?mode=pixel-ticket' && req.method()==='POST';
            const asset=url.origin==='https://esm.sh' && req.method()==='GET';
            assert(read || ticket || asset || url.origin===ably);
          }
          if(url.origin===ably && req.method()!=='OPTIONS'){
            streams++;
            assert(req.method()==='GET');
            verifyStream(url,await bounded(req.headerValue('authorization'),5000),event);
          }
          if(url.href===endpoint+'?mode=pixel-place' && req.method()!=='OPTIONS'){
            assert(stage==='parallel writes' && req.method()==='POST' && !waiting.has(i));
            assert(await bounded(req.headerValue('authorization'),5000)==='Bearer '+sessions[i].access_token);
            const move=req.postDataJSON();
            assert(move.p_event===event && move.p_x===8 && move.p_y===11 && move.p_color===i+1);
            // Release both real writes together or neither on a failed precondition.
            waiting.add(i);
            if(waiting.size===2)writesReady.resolve();
            await bounded(writesReady.promise,5000);
          }
          assert(!invalidRequest);
        }catch{
          invalidRequest=true;
          return route.abort();
        }
        return route.continue();
      }
      return route.abort();
    });
    const p=await ctx.newPage();
    await p.goto(origin+'/login.html');
    if(spectator){
      await p.evaluate(({ref,key})=>localStorage.setItem('dragosvsegda-preview-config',JSON.stringify({ref,key})),{ref,key});
      stage='spectator attach';
      await p.goto(origin+'/pixel.html');
      await p.waitForSelector('#pixelGame[data-stream="connected"]');
      return p;
    }
    if(!live){
      await p.evaluate(async()=>{await import('/js/preview-config.js'); await import('/js/pixel-delta.js')});
      return p;
    }
    const {access_token,refresh_token,user}=sessions[i];
    await bounded(p.evaluate(async ({ref,key,access_token,refresh_token,id})=>{
      localStorage.setItem('dragosvsegda-preview-config',JSON.stringify({ref,key}));
      const {client}=await import('/js/community-session.js');
      const {error}=await client.auth.setSession({access_token,refresh_token});
      if(error || (await client.auth.getUser()).data.user?.id!==id)throw Error();
    },{ref,key,access_token,refresh_token,id:user.id}));
    await p.addInitScript(()=>{
      window.revisions=[];
      window.bytes=0;
      const request=window.fetch.bind(window);
      window.fetch=async(input,init)=>{
        const res=await request(input,init);
        if(String(input).startsWith('https://main.realtime.ably.net/event-stream?') && res.ok &&
          res.headers.get('content-type')?.startsWith('text/event-stream')){
          void (async()=>{
            let tail='';
            for await(const data of res.clone().body.pipeThrough(new TextDecoderStream())){
              window.bytes+=new TextEncoder().encode(data).length;
              const frames=(tail+data).split(/\r?\n\r?\n/);tail=frames.pop();
              for(const frame of frames){
                const data=frame.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5)).join('\n');
                if(!data)continue;
                const msg=JSON.parse(data);
                if(msg.name==='board' && msg.clientId==='pixel-server')window.revisions.push(JSON.parse(msg.data));
              }
            }
          })().catch(()=>{});
        }
        return res;
      };
    });
    await p.goto(origin+'/pixel.html');
    await p.waitForSelector('#pixelGame[data-stream="connected"]');
    return p;
  }
  const pages=spectator?[await open(1)]:await Promise.all([open(0),open(1)]);
  if(spectator){
    const [p]=pages;
    const state=()=>p.evaluate(()=>({
      revision:document.querySelector('#pixelGame').dataset.revision,
      disabled:document.querySelector('#pixelPlace').disabled,
      fits:document.documentElement.scrollWidth<=innerWidth
    }));
    await p.fill('#pixelX','9');await p.fill('#pixelY','12');
    await p.locator('#pixelPalette button').nth(1).click();
    const before=await state();
    assert(before.fits && before.disabled && /^\d+$/.test(before.revision) && streams===1 && !invalidRequest);
    stage='spectator reattach';
    await p.context().setOffline(true);
    await p.waitForSelector('#pixelGame[data-stream="closed"]');
    await p.context().setOffline(false);
    await p.waitForSelector('#pixelGame[data-stream="connected"]');
    assert.deepEqual(await state(),before);
    assert(streams===2 && !invalidRequest);
    console.log('PASS Preview spectator, 390px, no writes, real SSE reconnect without reload; revision',before.revision);
  }
  else if(!live){
    const id=crypto.randomUUID(), channels=['pixel-preview:lobby','pixel-preview:'+id];
    const stream=new URL(ably+'/event-stream');
    stream.searchParams.set('channels',channels.join(','));
    stream.searchParams.set('v','1.2');
    // Offline checks exercise parsing and refusal only, not signing or Ably authentication.
    const {pixelTicket}=await import('../supabase/functions/site-posts/pixel-relay.ts');
    const grant=await pixelTicket({key:'local.fixture:'+crypto.randomUUID(),prefix:'pixel-preview'},
      async()=>({data:id,error:null}));
    const bearer='Bearer '+grant.token;
    verifyStream(stream,bearer,id);
    assert.throws(()=>verifyStream(stream,bearer,crypto.randomUUID()));
    const segments=bearer.split('.');
    const payload=JSON.parse(Buffer.from(segments[1],'base64url'));
    const caps=JSON.parse(payload['x-ably-capability']);
    caps[channels[1]].push('publish');
    payload['x-ably-capability']=JSON.stringify(caps);
    segments[1]=Buffer.from(JSON.stringify(payload)).toString('base64url');
    assert.throws(()=>verifyStream(stream,segments.join('.'),id));
    console.log('PASS offline asset isolation and two local contexts only');
    console.log('PASS offline SSE grant shape, wrong event and extra permission rejected');
  }
  else{
    const board=p=>bounded(p.evaluate(async()=>{
      const {client}=await import('/js/community-session.js');
      const r=await client.rpc('pixel_board',{p_event:null,p_since:null});
      if(r.error)throw Error();
      return r.data;
    }));
    stage='dedicated event';
    const initial=await Promise.all(pages.map(board));
    for(const b of initial)assert(b.eventId===event && b.status==='active' && b.canPlay &&
      b.revision===initial[0].revision && b.size>=12 && b.cooldown<=60 && b.palette.length>=3 &&
      (!b.nextAt || Date.parse(b.nextAt)<=Date.parse(b.serverTime)));
    for(const [i,p] of pages.entries()){
      await p.fill('#pixelX','9');await p.fill('#pixelY','12');
      await p.locator('#pixelPalette button').nth(i+1).click();
      await p.waitForSelector('#pixelPlace:enabled');
    }
    stage='parallel writes';
    const results=await Promise.all(pages.map(async p=>{
      const [res]=await Promise.all([p.waitForResponse(r=>r.url()===endpoint+'?mode=pixel-place' &&
        r.request().method()==='POST'),p.click('#pixelPlace')]);
      assert(res.ok());
      const receipt=await bounded(res.json());
      assert(receipt.error===null && receipt.data.replayed===false);
      return receipt.data.revision;
    }));
    const n=initial[0].revision;
    assert.deepEqual(results.slice().sort((a,b)=>a-b),[n+1,n+2]);
    stage='SSE and durable state';
    for(const p of pages){
      await p.waitForFunction(({id,n,results})=>[n+1,n+2].every(r=>window.revisions.some(d=>
        d.eventId===id && d.revision===r && d.id && d.cells.length===1 &&
        d.cells[0][0]===8 && d.cells[0][1]===11 && d.cells[0][2]===results.indexOf(r)+1)),
        {id:event,n,results});
      await p.waitForSelector('#pixelGame[data-revision="'+(n+2)+'"]');
      const b=await board(p);
      assert(b.eventId===event && b.revision===n+2 && b.cooldown===initial[0].cooldown &&
        Number.isFinite(Date.parse(b.nextAt)) && b.cells.some(([x,y,c])=>x===8&&y===11&&c===results.indexOf(n+2)+1));
      console.log('SSE',await p.evaluate(()=>({deliveries:window.revisions.length,bytes:window.bytes})));
    }
    assert(!invalidRequest && waiting.size===2);
    passed=true;
  }
}catch{
  console.error('FAIL',stage);process.exitCode=1;
}finally{
  try{await bounded(browser?.close(),10000);}
  catch{console.error('FAIL browser cleanup');process.exitCode=1;}
  for(const s of sessions)try{
    const res=await fetch(db+'/auth/v1/logout?scope=local',{method:'POST',redirect:'error',
      headers:{apikey:key,Authorization:'Bearer '+s.access_token},signal:AbortSignal.timeout(8000)});
    if(!res.ok)throw Error();
  }catch{console.error('FAIL session cleanup');process.exitCode=1;}
}
if(passed && !process.exitCode)console.log('PASS live Preview: two verified users, concurrent writes, SSE, SQL, logout');
