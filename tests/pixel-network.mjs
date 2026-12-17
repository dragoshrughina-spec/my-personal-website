// Browser-facing production adapter, fake SDK and synthetic network only.
import {isolatedBrowser} from './browser.mjs';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
await isolatedBrowser(process.argv[2],async page=>{
  const files=new Set(['pixel-network','friend-session','realtime','community-api','admin-transport']);
  const external=[];
  page.on('request',r=>{if(new URL(r.url()).hostname!=='127.0.0.1') external.push('external request');});
  await page.route('http://127.0.0.1/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>isolated</title>'});
    const module=path.match(/^\/js\/([a-z-]+)\.js$/)?.[1];
    if(module==='community-session')return route.fulfill({contentType:'text/javascript',body:`
      export const client={auth:{
        onAuthStateChange(fn){window.change=fn;},
        getSession(){return Promise.resolve({data:{session:window.actor}});}
      },rpc(){throw Error('unexpected direct write')}};
    `});
    if(!files.has(module))return route.abort();
    return route.fulfill({contentType:'text/javascript',body:await readFile('js/'+module+'.js','utf8')});
  });
  await page.goto('http://127.0.0.1/');
  const result=await page.evaluate(async()=>{
    const {client,openStream}=await import('./js/pixel-network.js');
    const {observeFriendsAuth,friendsRpc}=await import('./js/friend-session.js');
    const sub=observeFriendsAuth(client,()=>{});
    const who=id=>{window.actor=id?{user:{id},access_token:'synthetic-'+id}:null;window.change(id?'SIGNED_IN':'SIGNED_OUT',window.actor);};
    const log=[];
    let waiting,stream;
    window.fetch=async(url,init)=>{
      const u=new URL(url);
      if(u.hostname==='main.realtime.ably.net'){
        log.push([u.pathname,init.headers.Authorization==='Bearer simulation',!u.href.includes('simulation')]);
        return new Response(new ReadableStream({start(controller){
          stream=controller;
          init.signal.addEventListener('abort',()=>controller.close(),{once:true});
        }}),{headers:{'Content-Type':'text/event-stream'}});
      }
      const mode=u.searchParams.get('mode');
      if(mode==='pixel-ticket'){
        log.push([mode,init.headers.Authorization==null,init.body==='{}']);
        return Response.json({channels:['test42:lobby'],token:'simulation',eventId:null,ttl:600});
      }
      log.push([mode,init.headers.Authorization==='Bearer synthetic-A',init.body==='{"p_x":7}']);
      if(waiting) return new Promise((_,reject)=>{
        init.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true});
        waiting();
      });
      return Response.json({error:{message:'COOLDOWN'}},{status:409});
    };
    const place=()=>friendsRpc(client,'pixel_place',{p_x:7}).then(r=>r.error.message,e=>e.code);
    who(null);
    const guest=await place();
    await new Promise((resolve,reject)=>{
      const close=openStream({ready(){close();resolve()},receive:reject,offline:reject});
    });
    who('A');
    const denied=await place();
    const started=new Promise(resolve=>{waiting=resolve});
    const inflight=place();
    await started;
    who(null);const dropped=await inflight;
    who('A');const old=place();who('B');who('A');const stale=await old;
    sub.unsubscribe();
    return {guest,denied,dropped,stale,log,attached:!!stream};
  });
  assert.deepEqual(external,[]);
  assert.deepEqual(result,{guest:'AUTH_REQUIRED',denied:'COOLDOWN',dropped:'AUTH_REQUIRED',stale:'AUTH_REQUIRED',attached:true,
    log:[['pixel-ticket',true,true],['/event-stream',true,true],['pixel-place',true,true],['pixel-place',true,true]]});
  console.log('PASS actual Pixel web adapter with stubbed SDK/HTTP: guest read, no guest write, bound token, cooldown, logout, A-B-A');
});
