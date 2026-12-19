// Opt-in live Ably acceptance. The only database is disposable PGlite.
// No trace, HAR, URLs with credentials, API keys in argv, or raw exception logs.
import {createRequire} from 'node:module';
import {createHmac,randomUUID} from 'node:crypto';
import {startPreview} from '../preview/multiplayer.mjs';
import {pixelConfig} from '../supabase/functions/site-posts/pixel-relay.ts';

const [mode,engine,executablePath]=process.argv.slice(2);
const live=mode==='--live';
const host='https://main.realtime.ably.net';
const send=globalThis.fetch;
const connections=new Set();
let accepted=0, deliveries=0, receivedBytes=0, deniedCode=0;
let preview,browser,stage='setup',status=0;
function verify(condition){if(!condition) throw Error('acceptance check');}
const passed=label=>console.log((live?'PASS live ':'PASS fixture ')+label);

async function run() {
  verify(live || mode==='--fixture');
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
  let key='';
  if(live){
    stage='test key';
    if(!process.stdin.isTTY)for await(const part of process.stdin){
      key+=part.toString();
      verify(key.length<512);
    }
    key=key.trim();
    if(!pixelConfig(key,'pixel-preview')){
      console.log('BLOCKED: test key missing or malformed on stdin');
      process.exitCode=2;
      return;
    }
  }else key='local.fixture:'+randomUUID();
  const label=live?'live':'fixture';
  console.log('Mode',label);
  // Offline double: check signature, audience channel and signed operations,
  // then feed the same wire envelopes through the real browser SSE parser.
  async function transmit(url,options){
    const target=new URL(url);
    const match=/^\/channels\/([^/]+)\/messages$/.exec(target.pathname);
    verify(target.origin===host && match);
    const topic=decodeURIComponent(match[1]);
    verify(/^pixel-preview:(?:lobby|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.test(topic));
    if(live)return send(url,options);
    const [h,b,s]=options.headers.authorization.slice(7).split('.');
    verify(createHmac('sha256',key.split(':')[1]).update(h+'.'+b).digest('base64url')===s);
    const claims=JSON.parse(Buffer.from(b,'base64url'));
    verify(claims.exp>Date.now()/1000);
    const rights=JSON.parse(claims['x-ably-capability']);
    if(!rights[topic]?.includes('publish'))
      return Response.json({error:{code:40160}},{status:401});
    verify(Object.keys(rights).length===1 && rights[topic].join()==='publish');
    const rows=JSON.parse(options.body);
    for(const p of connections) await p.evaluate(({topic,rows})=>window.feed?.(topic,rows),{topic,rows});
    return new Response(null,{status:201});
  }
  // Count only successful server publications. No access to account-wide stats needed.
  globalThis.fetch=async(url,opts)=>{
    if(!String(url).startsWith(host+'/channels/')) return send(url,opts);
    const r=await transmit(url,opts);
    status=r.status;
    if(r.ok) accepted+=JSON.parse(opts.body).length;
    return r;
  };
  stage='preview startup';
  preview=await startPreview({engine,port:live?8799:0,ablyKey:key,viewerTtl:35});
  const {origin,invitations}=preview;
  console.log('Isolated preview',origin);
  browser=await chromium.launch({headless:true,executablePath,args:['--disable-background-networking']});
  async function open(username,width) {
    const ctx=await browser.newContext({locale:'en-US',viewport:{width,height:820},serviceWorkers:'block'});
    ctx.setDefaultTimeout(12000);
    await ctx.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin===origin || (live && u.origin===host && u.pathname==='/event-stream')) return r.continue();
      return r.abort();
    });
    const page=await ctx.newPage();
    connections.add(page);
    await page.exposeFunction('countDelivery',bytes=>{deliveries++;receivedBytes+=bytes;});
    await page.addInitScript(({host,live})=>{
      const request=window.fetch;
      const viewers=new Set();
      window.openings=0;
      window.reads=0;
      window.viewers=0;
      window.received=[];
      window.fetch=async(input,init)=>{
        const url=new URL(input,location.href);
        if(url.origin===location.origin && url.pathname==='/api/rpc' &&
          JSON.parse(init.body).name==='pixel_board')window.reads++;
        if(url.origin!==host)return request(input,init);
        const jwt=init.headers.Authorization.slice(7);
        const claims=JSON.parse(atob(jwt.split('.')[1].replaceAll('-','+').replaceAll('_','/')));
        const topics=url.searchParams.get('channels').split(',');
        const cap=JSON.parse(claims['x-ably-capability']);
        if(claims.exp-claims.iat!==35 || !topics.includes('pixel-preview:lobby') ||
          !topics.every(t=>t.startsWith('pixel-preview:')) || !topics.every(t=>cap[t]?.join()==='subscribe') ||
          Object.keys(cap).length!==topics.length)throw Error('Unexpected grant');
        const response=live?await request(input,init):new Response(new ReadableStream({
          start(c){
            window.feed=(topic,rows)=>{
              if(topics.includes(topic) && !init.signal.aborted)for(const row of rows)
                c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(row)+'\n\n'));
            };
            init.signal.addEventListener('abort',()=>c.close(),{once:true});
          }
        }),{headers:{'Content-Type':'text/event-stream'}});
        if(response.ok && response.headers.get('content-type')?.startsWith('text/event-stream')){
          window.openings++;
          viewers.add(claims['x-ably-clientId']);
          window.viewers=viewers.size;
          // Count complete application messages, not heartbeat frames or billed units.
          void (async()=>{
            let tail='';
            for await(const chunk of response.clone().body.pipeThrough(new TextDecoderStream())){
              const frames=(tail+chunk).split(/\r?\n\r?\n/);
              tail=frames.pop();
              for(const frame of frames){
                const data=frame.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n');
                if(!data)continue;
                const m=JSON.parse(data);
                if(m.clientId!=='pixel-server'||!['board','created'].includes(m.name))continue;
                window.received.push(JSON.parse(m.data).revision);
                await window.countDelivery(new TextEncoder().encode(frame).length);
              }
            }
          })().catch(()=>{});
        }
        return response;
      };
    },{host,live});
    await page.goto(origin);
    await page.fill('[name=code]',invitations[username]);
    await page.click('form button');
    await page.waitForURL(origin+'/friends.html');
    const r=await page.goto(origin+'/pixel.html');
    verify(r.headers()['content-security-policy'].includes(host));
    await connected(page,0);
    await page.waitForFunction(()=>window.openings===1);
    return page;
  }
  const connected=(p,n)=>p.waitForSelector('#pixelGame[data-stream="connected"][data-revision="'+n+'"]');
  stage='SSE attachment';
  const [a,b]=await Promise.all([open('alice',1280),open('bobby',390)]);
  passed('two separate browser contexts');
  stage='subscriber publish denial';
  const grant=await b.evaluate(async()=> (await import('./js/community-session.js')).request('pixel-ticket'));
  const eventId=grant.eventId;
  const topic=grant.channels.find(c=>c==='pixel-preview:'+eventId);
  verify(topic && grant.ttl===35 && grant.channels.length===2 && grant.channels.includes('pixel-preview:lobby'));
  // Harmless invalid game payload. A bad credential or network error is NOT a denial.
  const denial=await transmit(host+'/channels/'+encodeURIComponent(topic)+'/messages',{
    method:'POST',headers:{authorization:'Bearer '+grant.token,'content-type':'application/json'},
    body:JSON.stringify({name:'board',data:'{}'}),redirect:'error',signal:AbortSignal.timeout(8000)
  });
  deniedCode=(await denial.json().catch(()=>null))?.error?.code;
  verify([401,403].includes(denial.status)&&deniedCode===40160);
  passed('spectator publish denied (40160)');
  const both=n=>Promise.all([connected(a,n),connected(b,n)]);
  const control=(op,args={})=>preview.pixelControl(op,{eventId,confirm:true,...args});
  const choose=async(p,color)=>{
    await p.fill('#pixelX','9');await p.fill('#pixelY','12');
    await p.locator('#pixelPalette button').nth(color).click();
  };
  const color=p=>p.locator('#pixelBoard').evaluate(el=>{
    const at=n=>Math.floor((n+.5)*el.width/100);
    return Array.from(el.getContext('2d').getImageData(at(8),at(11),1,1).data).join(',');
  });
  stage='first delivery';
  await Promise.all([choose(a,1),choose(b,2)]);
  const before=await b.evaluate(()=>window.reads);
  await a.click('#pixelPlace');await both(1);
  await b.waitForFunction(()=>window.received.includes(1));
  verify(await b.evaluate(()=>window.reads)===before);
  verify(await color(b)==='212,215,217,255');
  passed('SSE cell without polling');
  stage='cooldown';
  await control('cooldown',{cooldown:86400});await both(2);
  verify(await a.isDisabled('#pixelPlace') && /86\d{3}/.test(await a.textContent('#pixelAccess')));
  await control('cooldown',{cooldown:1});await both(3);
  await a.waitForSelector('#pixelPlace:enabled');
  passed('both cooldown directions');
  stage='concurrent writes';
  await Promise.all([a.click('#pixelPlace'),b.click('#pixelPlace')]);
  await both(5);
  const board=await a.evaluate(async()=> (await (await import('./js/community-session.js')).client.rpc('pixel_board')).data);
  verify(board.revision===5 && board.cells.length===1);
  const rgb=board.palette[board.cells[0][2]].slice(1).match(/../g).map(s=>parseInt(s,16)).concat(255).join(',');
  verify(await color(a)===rgb && await color(b)===rgb);
  passed('concurrent same-cell writes agree with SQL');
  stage='disconnect and restoration';
  await b.context().setOffline(true);
  await b.waitForSelector('#pixelGame[data-stream="closed"]');
  await control('pause');await connected(a,6);
  await b.context().setOffline(false);await connected(b,6);
  verify(await b.isDisabled('#pixelPlace')&&await color(b)===rgb);
  await control('resume');await both(7);
  await b.reload();await connected(b,7);
  verify(await color(b)===rgb);
  passed('reconnect, missed revision and reload');
  stage='automatic token renewal';
  // No clock manipulation. Require a new signed viewer identity and a
  // fresh stream with a post-renewal delivery, not a cached snapshot.
  const previous=await b.evaluate(()=>window.viewers);
  await b.waitForFunction(n=>window.viewers>n,previous,{timeout:47000});
  await connected(b,7);
  await control('undo',{revisions:[4,5]});await both(8);
  await b.waitForFunction(()=>window.received.includes(8));
  verify(await color(b)==='212,215,217,255');
  passed('renewal and subsequent undo delivery');
  verify(accepted===8 && deliveries>0);
}

try {await run();}
catch {
  console.error('FAIL',stage,'last publisher HTTP',status,'denial code',Number(deniedCode)||0);
  process.exitCode=1;
} finally {
  await browser?.close();
  await preview?.close();
  globalThis.fetch=send;
  console.log(live?'Live counters':'Fixture counters',{accepted,deliveries,receivedBytes});
}
