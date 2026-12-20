// Node 24. Exercise the actual Edge entry point, authenticated JS adapter and
// SSE decoder. No service, key, SDK or external network required.
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {friendsRpc,observeFriendsAuth} from '../js/friend-session.js';

test('Battleship Edge and browser transport',async t=>{
  const key=randomUUID(),user=randomUUID(),bearer='Bearer '+user;
  const channel='battleship-preview:'+randomUUID();
  const state={id:randomUUID(),seat:1,peer:randomUUID(),status:'playing',revision:7,
    stream:channel.split(':')[1],fleet:[{x:4,y:7,axis:'V',length:2}],username:'private-name'};
  const scope={p_room:state.id};
  const shot={...scope,p_action:'shoot',p_x:4,p_y:7,p_request:randomUUID(),p_revision:6};
  const origin='https://dragosvsegda.online',endpoint='https://api.invalid/site-posts';
  const env={SUPABASE_URL:'https://db.invalid',SUPABASE_ANON_KEY:randomUUID(),
    SUPABASE_SERVICE_ROLE_KEY:randomUUID(),ABLY_BATTLESHIP_KEY:'test.local:'+key};
  const upstream=[],publications=[],streams=[];
  let handler,dbReply={data:state,error:null},outage=false;
  const session={user:{id:randomUUID()},access_token:user};
  const sdk={auth:{getSession:async()=>({data:{session}}),
    onAuthStateChange(fn){fn('INITIAL_SESSION',session);return {};}},rpc:rpc('browser')};
  function rpc(apiKey){
    return (name,args)=>({
      setHeader(header,value){
        upstream.push({apiKey,name,args,header,value});
        return Promise.resolve(dbReply);
      }
    });
  }
  globalThis.testClient=(_url,apiKey)=>({rpc:rpc(apiKey)});
  globalThis.testSdk=sdk;
  globalThis.Deno={env:{get:name=>env[name]},serve:fn=>{handler=fn;}};
  const stubs=new Map([
    ['npm:@supabase/supabase-js@2','export const createClient=globalThis.testClient;'],
    ['npm:jose@6','export const createRemoteJWKSet=()=>null,jwtVerify=()=>{throw Error()};'],
    ['./community-session.js','export const client=globalThis.testSdk;'],
    ['./community-api.js','export const endpoint="'+endpoint+'";']
  ]);
  const hooks=registerHooks({resolve(specifier,context,next){
    if(stubs.has(specifier)) return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(stubs.get(specifier))};
    return next(specifier,context);
  }});
  const nativeFetch=globalThis.fetch;
  t.after(()=>{
    globalThis.fetch=nativeFetch;
    delete globalThis.testClient;
    delete globalThis.testSdk;
    delete globalThis.Deno;
    hooks.deregister();
  });
  globalThis.fetch=async(input,init)=>{
    const req=new Request(input,init);
    if(req.url.startsWith(endpoint+'?mode=battleship-')){
      req.headers.set('origin',origin);
      return handler(req);
    }
    if(req.url.startsWith('https://main.realtime.ably.net/channels/')){
      publications.push({url:req.url,auth:req.headers.get('authorization'),messages:await req.json()});
      if(outage) throw Error('synthetic network failure');
      return new Response(null,{status:201});
    }
    if(req.url.startsWith('https://main.realtime.ably.net/event-stream?')){
      streams.push(req);
      const frame=publications[0].messages[0];
      const body=new ReadableStream({start(controller){
        for(const msg of [{...frame,clientId:'outsider'},{...frame,data:'{'},frame]){
          controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(msg)+'\n\n'));
        }
        req.signal.addEventListener('abort',()=>controller.error(Error('closed')));
      }});
      return new Response(body,{headers:{'content-type':'text/event-stream'}});
    }
    throw Error('Unexpected network call');
  };
  await import('../supabase/functions/site-posts/index.ts');
  const {client,openStream}=await import('../js/battleship-network.js');
  observeFriendsAuth(client);
  const request=(mode,args,auth=bearer,source=origin)=>handler(new Request(endpoint+'?mode=battleship-'+mode,{
    method:'POST',headers:{origin:source,'content-type':'application/json',Authorization:auth},body:JSON.stringify(args)
  }));
  function claims(token,capability,ttl) {
    const [header,body,signature]=token.split('.');
    assert.equal(signature,createHmac('sha256',key).update(header+'.'+body).digest('base64url'));
    const payload=JSON.parse(Buffer.from(body,'base64url'));
    assert.equal(payload.exp-payload.iat,ttl);
    assert.deepEqual(JSON.parse(payload['x-ably-capability']),{[channel]:[capability]});
    return payload['x-ably-clientId'];
  }
  await t.test('reject untrusted callers and fields before the database',async()=>{
    assert.equal((await request('ticket',scope,'')).status,401);
    assert.equal((await request('move',shot,bearer,'https://unknown.invalid')).status,403);
    assert.equal((await request('ticket',{...scope,channels:['*']})).status,400);
    for(const args of [{...shot,player:user},{...shot,p_x:10},{...shot,p_action:'snapshot'},
      {...shot,p_request:null},{...shot,p_revision:-1},{...shot,stream:state.stream}]){
      assert.equal((await request('move',args)).status,400);
    }
    assert.equal(upstream.length,0);
  });
  await t.test('tickets verify current membership with player JWT and grant one private channel',async()=>{
    const r=await request('ticket',scope);
    assert.equal(r.headers.get('cache-control'),'no-store');
    const grant=await r.json();
    assert.deepEqual(upstream.at(-1),{apiKey:env.SUPABASE_ANON_KEY,name:'battleship',
      args:{...scope,p_action:'snapshot'},header:'Authorization',value:bearer});
    assert.deepEqual(Object.keys(grant).sort(),['channels','token','ttl']);
    assert.deepEqual(grant.channels,[channel]);
    assert.match(claims(grant.token,'subscribe',300),/^viewer-/);
    assert(!JSON.stringify(grant).includes(key));
    for(const change of [{peer:null},{seat:3},{stream:'*'},{status:'finished'},{id:randomUUID()}]){
      dbReply={data:{...state,...change},error:null};
      const disabled=await (await request('ticket',scope)).json();
      assert(!disabled.token && !disabled.channels);
    }
    dbReply={error:{code:'P0001',message:'NOT_FOUND'}};
    assert.equal((await request('ticket',scope)).status,409);
    dbReply={error:{code:'PGRST301',message:'private upstream details'}};
    assert.deepEqual(await (await request('ticket',scope)).json(),{error:{message:'UNAVAILABLE'}});
    dbReply={data:state,error:null};
  });
  await t.test('one revision hint after commit, no fleet or identity in Ably, skip retries and bot rooms',async()=>{
    const play=()=>friendsRpc(client,'battleship',shot);
    assert.deepEqual(await play(),dbReply);
    assert.deepEqual(upstream.at(-1),{apiKey:env.SUPABASE_ANON_KEY,name:'battleship',
      args:shot,header:'Authorization',value:bearer});
    const [{url,messages,auth}]=publications;
    assert.equal(url,'https://main.realtime.ably.net/channels/'+encodeURIComponent(channel)+'/messages');
    assert.equal(claims(auth.slice(7),'publish',60),'battleship-server');
    assert.deepEqual(messages,[{clientId:'battleship-server',name:'changed',data:'{"revision":7}'}]);
    for(const reply of [{data:{...state,replayed:true}},{data:{...state,peer:null}},
        {error:{code:'P0001',message:'STALE_REVISION'}}]){
      dbReply=reply;
      await play();
    }
    assert.equal(publications.length,1);
    dbReply={data:state,error:null};
    outage=true;
    assert.deepEqual(await play(),dbReply);
    assert.equal(publications.length,2);
    outage=false;
  });
  await t.test('browser opens receive-only SSE and ignores unexpected or malformed messages',async()=>{
    const seen=[];
    const incoming=Promise.withResolvers();
    const stop=openStream(state.id,{ready(){},offline:()=>incoming.reject(Error('stream failed')),
      receive:msg=>{seen.push(msg);incoming.resolve();}});
    try {
      await incoming.promise;
      const [req]=streams;
      assert.deepEqual(seen,[{name:'changed',data:{revision:7}}]);
      assert.equal(new URL(req.url).searchParams.get('channels'),channel);
      assert.match(claims(req.headers.get('authorization').slice(7),'subscribe',300),/^viewer-/);
    } finally {stop();}
  });
  await t.test('no signing configuration required for authenticated writes or direct reads',async()=>{
    delete env.ABLY_BATTLESHIP_KEY;
    assert.deepEqual(await (await request('ticket',scope)).json(),{disabled:true});
    const fleet=Array.from({length:10},()=>({x:1,y:1,axis:'V',length:1}));
    const ready={...scope,p_action:'ready',p_request:randomUUID(),p_revision:1,p_fleet:fleet};
    assert.deepEqual(await friendsRpc(client,'battleship',ready),dbReply);
    assert.deepEqual(upstream.at(-1).args,ready); // actual geometry is checked in SQL
    assert.equal(publications.length,2);
    await friendsRpc(client,'battleship',{...scope,p_action:'snapshot'});
    assert.equal(upstream.at(-1).apiKey,'browser');
  });
});
