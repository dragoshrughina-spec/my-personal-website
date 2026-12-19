import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac,randomUUID} from 'node:crypto';
import {pixelTicket,pixelConfig,drainPixel} from '../../supabase/functions/site-posts/pixel-relay.ts';
import {revisionStep} from '../../js/game-revision.js';
import {classifyDelta} from '../../js/pixel-delta.js';
import {subscribe,ablyStream} from '../../js/realtime.js';

const secret=randomUUID(), config=pixelConfig('safe.qa:'+secret,'test-pixel');
const eventId=randomUUID(),event={eventId,revision:2,size:50,palette:['#333','#fff']};
const change={eventId,revision:3,fullBoard:false,status:'active',cooldown:15,cells:[[4,4,1]]};
function claims(jwt) {
  const [h,b,s]=jwt.split('.');
  assert.equal(s,createHmac('sha256',secret).update(h+'.'+b).digest('base64url'));
  const json=x=>JSON.parse(Buffer.from(x,'base64url'));
  assert.equal(json(h).kid,'safe.qa');
  return json(b);
}
test('anonymous SSE grants are signed, subscribe only and bound to a single public board',async()=>{
  assert.equal(pixelConfig(undefined,'safe'),null);
  assert.equal(pixelConfig('safe.qa:'+secret,'*'),null);
  const t=await pixelTicket(config,async name=>{assert.equal(name,'pixel_stream_current');return {data:eventId}});
  assert.ok(!JSON.stringify(t).includes(secret));
  const payload=claims(t.token);
  const cap=JSON.parse(payload['x-ably-capability']);
  assert.equal(payload.exp-payload.iat,600);
  assert.deepEqual(cap,{'test-pixel:lobby':['subscribe'],['test-pixel:'+eventId]:['subscribe']});
  assert.ok(!cap['test-pixel:'+eventId].includes('publish'));
  assert.match(payload['x-ably-clientId'],/^viewer-/);
  assert.deepEqual((await pixelTicket(config,async()=>({data:null}))).channels,['test-pixel:lobby']);
  await assert.rejects(pixelTicket(config,async()=>({data:'*'})));
  const native=globalThis.fetch;
  try {
    globalThis.fetch=(url,options)=>{
      assert.equal(url.host,'main.realtime.ably.net');
      assert.deepEqual(url.searchParams.get('channels').split(','),t.channels);
      assert.ok(!url.href.includes(t.token));
      assert.equal(options.headers.Authorization,'Bearer '+t.token);
      assert.equal(options.credentials,'omit');
      return 'tested';
    };
    assert.equal(ablyStream(t,new AbortController().signal),'tested');
  }finally{globalThis.fetch=native;}
});

test('failed publishing is not acknowledged, retry sends same ID, no viewer data in lobby',async()=>{
  const id=randomUUID(),lease=randomUUID(),items=[{id,body:change}];
  const acks=[];
  const rpc=async(name,args)=>{
    if(name==='pixel_claim_delivery')return {data:{lease,items}};
    assert.equal(name,'pixel_ack_delivery');acks.push(args);return {data:args.p_ids.length};
  };
  const seen=[];
  const send=async(url,o)=>{
    const [message]=JSON.parse(o.body);
    const topic=decodeURIComponent(new URL(url).pathname.split('/')[2]);
    const data=JSON.parse(message.data);
    const jwt=claims(o.headers.authorization.slice(7));
    seen.push({topic,data,cap:JSON.parse(jwt['x-ably-capability'])});
    return new Response(null,{status:seen.length===1?503:201});
  };
  assert.equal((await drainPixel(config,rpc,send)).acked,0);
  assert.deepEqual(acks,[]);
  assert.equal((await drainPixel(config,rpc,send)).acked,1);
  assert.deepEqual(acks,[{p_lease:lease,p_ids:[id]}]);
  assert.deepEqual(seen[0],seen[1]);
  assert.deepEqual(seen[1].cap,{['test-pixel:'+eventId]:['publish']});
  items[0].body={...change,revision:0};
  await drainPixel(config,rpc,send);
  assert.deepEqual(seen[2].data,{id});
  assert.equal(seen[2].topic,'test-pixel:lobby');
});

test('application cursor rejects duplicate, forged, out-of-order and cross-event traffic',()=>{
  const message=(overrides={},clientId='pixel-server')=>({name:'board',clientId,data:JSON.stringify({...change,id:'a',...overrides})});
  for(const revision of [2,1])assert.equal(classifyDelta(event,message({revision})),'ignore');
  for(const bad of [{revision:4},{cells:[[1,1,99]]},{cells:[[50,2,0]]},{cooldown:-1},{status:'unknown'}])
    assert.equal(classifyDelta(event,message(bad)),'gap');
  assert.equal(classifyDelta(event,message({eventId:randomUUID()})),'ignore');
  assert.equal(classifyDelta(event,message({},'guest')),'ignore');
  assert.deepEqual(classifyDelta(event,message()),{...change,id:'a'});
});

const tick=()=>new Promise(r=>setImmediate(r));
test('outage reuses only a valid handshake ticket, 401 invalidates it',async()=>{
  let next,issued=0;
  const clock={setTimeout(fn){next=fn;return fn;},clearTimeout(){}};
  const used=[];
  const cancel=subscribe({clock,
    ticket:async()=>({ttl:600,token:'fake-'+(++issued)}),
    connect:async g=>{
      used.push(g.token);
      if(used.length===2) return new Response(null,{status:401});
      throw Error('test outage');
    },ready:assert.fail,offline:()=>{}});
  await tick();next();await tick();next();await tick();cancel();
  assert.deepEqual(used,['fake-1','fake-1','fake-2']);
});

test('SSE partial records, failed attach, renewal, reconnect, and cleanup without timers left behind', async()=>{
  const jobs=new Map();
  const clock={setTimeout(fn,ms){jobs.set(fn,ms);return fn;},clearTimeout(fn){jobs.delete(fn);}};
  const step=async ms=>{
    const fn=Array.from(jobs.keys()).find(f=>jobs.get(f)===ms);
    assert.ok(fn,'missing timer '+ms);jobs.delete(fn);fn();await tick();
  };
  const logs=[];
  let count=0,open=0;
  const cancel=subscribe({clock,random:()=>0,
    ticket:async()=>({ttl:30,n:++count}),
    connect:async(grant,signal)=>{
      if(grant.n===1)throw Error('offline');
      assert.equal(++open,1);
      const stream=new ReadableStream({start(c){
        signal.addEventListener('abort',()=>{--open;c.error(Error('gone'));},{once:true});
        const line='data: '+JSON.stringify({name:'board',data:'x'})+'\r\n\r\n';
        for(const s of [': tick\n\n',line.slice(0,9),line.slice(9)])c.enqueue(new TextEncoder().encode(s));
      }});
      return new Response(stream,{headers:{'content-type':'text/event-stream'}});
    },ready:g=>logs.push(g.n),receive:m=>logs.push(m.data),offline:()=>logs.push('off')});
  await tick();await step(2000);await step(27000);
  assert.deepEqual(logs,['off',2,'x','off']);
  await step(0);assert.deepEqual(logs.slice(-2),[3,'x']);
  await step(90000);await step(2000);
  assert.deepEqual(logs.slice(-3),['off',4,'x']);
  cancel();await tick();
  assert.equal(open,0);assert.equal(jobs.size,0);
});

test('game cursor never joins different rooms, rounds or private projections',()=>{
  const scope='game:room:round:shared';
  for(const other of ['game:room:round:private','game:room:rematch:shared','game:other:round:shared',null]){
    assert.equal(revisionStep(scope,4,other,5),'ignore');
  }
  for(const n of [0,2,4])assert.equal(revisionStep(scope,4,scope,n),'ignore');
  for(const n of [-1,6,null,'5',5.5,2**53])assert.equal(revisionStep(scope,4,scope,n),'gap');
  assert.equal(revisionStep(scope,4,scope,5),'apply');
  assert.equal(revisionStep('',0,'',1),'ignore');
});

test('leaving inside the first SSE message discards already decoded frames and timers',async()=>{
  const jobs=new Set(),seen=[];
  const clock={setTimeout(fn){jobs.add(fn);return fn},clearTimeout(fn){jobs.delete(fn)}};
  const line=v=>'data: '+JSON.stringify({name:'board',data:v})+'\n\n';
  const exit=subscribe({clock,ticket:async()=>({ttl:600}),
    connect:async()=>new Response(line('first')+line('stale'),{headers:{'content-type':'text/event-stream'}}),
    ready(){},receive(msg){seen.push(msg.data);exit()},offline:()=>assert.fail('closed subscription')});
  await tick();
  assert.deepEqual(seen,['first']);
  assert.equal(jobs.size,0);
});

test('leaving in offline callback does not create a reconnect timer',async()=>{
  const jobs=new Set();
  const clock={setTimeout(fn){jobs.add(fn);return fn},clearTimeout(fn){jobs.delete(fn)}};
  let offline=0;
  const exit=subscribe({clock,ticket:async()=>{throw Error('offline')},
    connect:assert.fail,ready:assert.fail,receive:assert.fail,offline(){offline++;exit()}});
  await tick();
  assert.equal(offline,1);
  assert.equal(jobs.size,0);
});
