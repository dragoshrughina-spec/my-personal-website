import { randomBytes } from 'node:crypto';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import { isIPv4 } from 'node:net';
import { once } from 'node:events';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { previewRelay } from './multiplayer/pixel-relay.mjs';
import { assets, pagePolicy } from './multiplayer/assets.mjs';
import { handoffLifetime, validateReturn, loginLocation, withinLifetime } from './multiplayer/join-return.js';
import { createDatabase } from './multiplayer/database.mjs';

const types={'.mjs':'text/javascript; charset=utf-8','.txt':'text/plain; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.ico':'image/x-icon','.png':'image/png','.json':'application/manifest+json'};
const token=()=>randomBytes(24).toString('base64url');
const lifetime=2*60*60*1000;
const object=value=>!!value && typeof value==='object' && !Array.isArray(value);

async function payload(req) {
  if (req.headers['content-type']!=='application/json') return;
  const chunks=[];
  let length=0;
  for await (const chunk of req) {
    if ((length+=chunk.length)>16384) return;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { return; }
}

export async function startPreview({engine,port=8796,lan,cert,key,ablyKey,viewerTtl,prepareFixture,chessDir}={}) {
  // In-process test setup only. Never exposed through requests or CLI flags.
  if(prepareFixture && (port!==0 || lan || ablyKey)) throw Error('Fixture requires an ephemeral loopback server');
  if (!engine || !Number.isInteger(port) || port<0 || port>65535 || (port && port<1024)) throw Error('Invalid engine or port');
  if (lan!==undefined && (!isIPv4(lan) || !/^(?:192\.168|10\.\d+|172\.(?:1[6-9]|2\d|3[01]))\./.test(lan) || !cert || !key)) {
    throw Error('LAN requires a private IPv4 address and a trusted certificate with its private key');
  }
  if(chessDir&&(lan||ablyKey||prepareFixture||cert||key))throw Error('Persistent test data requires isolated loopback');
  const host=lan || '127.0.0.1';
  const server=lan ? https({cert:await readFile(cert),key:await readFile(key),minVersion:'TLSv1.2'}) : http();
  const cache=await assets(Boolean(ablyKey));
  const db=await createDatabase(engine,prepareFixture,chessDir);
  const pixels=previewRelay(db,ablyKey,viewerTtl);
  // Synthetic sessions receive only a revision hint. The database is the
  // sole source of room membership, stream ids and participant projections.
  const chess=db.chess;
  const battles=new Map();
  const heartbeat=setInterval(()=>{
    for(const [res,entry] of battles) {
      if(Date.now()>=entry.until) res.end();
      else res.write(': live\n\n');
    }
  },20000);
  const revokeBattle=sid=>{
    for(const [res,entry] of battles) if(entry.sid===sid) res.end();
  };
  const codes=new Map(db.players.map(player=>[token(),player]));
  const sessions=new Map();
  const returns=new Map();
  function discardReturn(sid) {
    clearTimeout(returns.get(sid)?.timer);
    returns.delete(sid);
  }
  const expires=Date.now()+lifetime;
  const cookie='dragos_preview';
  const attributes='; HttpOnly; SameSite=Strict; Path=/'+(lan?'; Secure':'');
  let origin;
  let capacity=60;
  let reset=0;

  async function respond(req,res) {
    const security=pagePolicy(req.url.split('?')[0].slice(1),Boolean(ablyKey));
    res.setHeader('Content-Security-Policy',security+"; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    const finish=status=>res.writeHead(status).end();
    const json=data=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    if(req.headers.host!==host+':'+server.address()?.port || Date.now()>=expires) return finish(403);
    const path=req.url.split('?')[0];
    const sid=(req.headers.cookie || '').split(/;\s*/).find(p=>p.startsWith(cookie+'='))?.slice(cookie.length+1);
    const player=sessions.get(sid);
    if (path.startsWith('/api/')) {
      if (req.method!=='POST' || req.headers.origin!==origin) return finish(403);
      const data=await payload(req);
      if (!object(data)) return finish(400);
      if (path==='/api/login') {
        if (Date.now()>reset) {capacity=60;reset=Date.now()+60000;}
        if (--capacity<0) return finish(429);
        const invited=codes.get(data.code);
        if (!invited || player) return finish(403);
        codes.delete(data.code);
        const session=token();
        sessions.set(session,invited);
        res.setHeader('Set-Cookie',cookie+'='+session+attributes);
        const link=validateReturn(data.link);
        if(link){
          const once=token();
          const timer=setTimeout(()=>discardReturn(session),handoffLifetime);
          returns.set(session,{link,once,timer,started:Date.now()});
          return json({ok:true,once});
        }
        return json({ok:true});
      }
      if (!player) return finish(401);
      if (path==='/api/me') {
        const pending=returns.get(sid);
        if(pending && pending.once===data.once){
          discardReturn(sid); // consume before any await, including concurrent requests
          const {link,started}=pending;
          if(data.path===link.path && withinLifetime(started,Date.now(),handoffLifetime)
              && await db.canResume(player,link) && sessions.get(sid)===player
              && withinLifetime(started,Date.now(),handoffLifetime)) {
            return json({...await db.identity(player),loginJoin:link});
          }
        }
        return json(await db.identity(player));
      }
      // Prevent a stale page in a different tab from acting on a new cookie.
      if (req.headers['x-preview-player']!==player.id) return finish(401);
      if (path==='/api/profile') return json(await db.updateProfile(player,data));
      if (path==='/api/chess') {
        try {
          if(data.action!=='wait')return json(await chess.command(player,data));
          const abort=new AbortController();res.once('close',()=>abort.abort());
          const room=await chess.wait(player,data,abort.signal);
          if(res.destroyed)return;
          if(sessions.get(sid)!==player)return finish(401);
          return json(room);
        }catch(error){return finish(error.message==='rate'?429:['stale','draw'].includes(error.message)?409:400);}
      }
      if(path==='/api/pixel-ticket') return json(await pixels.ticket());
      if(path==='/api/pixel-stream') return pixels.attach(res,sid,()=>sessions.has(sid));
      if(path==='/api/battleship-stream') {
        if(battles.size>=20 || typeof data.room!=='string') return finish(403);
        const {data:room}=await db.rpc(player,'battleship',{p_action:'snapshot',p_room:data.room});
        if(!room?.stream || !room.peer || !sessions.has(sid) || res.destroyed) return finish(403);
        battles.set(res,{sid,stream:room.stream,until:Date.now()+300000});
        res.on('close',()=>battles.delete(res));
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        return res.write(': connected\n\n');
      }
      if (path==='/api/logout') {
        revokeBattle(sid);
        pixels.revoke(sid);
        discardReturn(sid);
        sessions.delete(sid);
        res.setHeader('Set-Cookie',cookie+'=; Max-Age=0'+attributes);
        return json({ok:true});
      }
      if (path==='/api/rpc' && typeof data.name==='string' && object(data.args)) {
        const answer=await db.rpc(player,data.name,data.args);
        // Admission replies omit stream identifiers. Resolve the participant's
        // private stream locally so the waiting peer gets the same revision hint.
        let changed;
        if(!answer.error && !answer.data?.error && !answer.data?.replayed) {
          if(data.name==='battleship' && ['accept','decline','cancel','ready','shoot','resign'].includes(data.args.p_action)) {
            changed=answer.data;
          } else if(data.name==='game_room' && answer.data?.game==='battleship' &&
              answer.data.via==='friend' && ['accept','decline','cancel'].includes(data.args.p_action)) {
            changed=(await db.rpc(player,'battleship',{p_action:'snapshot',p_room:answer.data.roomId})).data;
          }
        }
        if(changed?.stream) {
          const message={name:'changed',data:{revision:changed.revision}};
          for(const [target,entry] of battles) {
            if(entry.stream===changed.stream && !target.write('data: '+JSON.stringify(message)+'\n\n')) target.end();
          }
        }
        if(data.name==='pixel_place' && answer.data) void pixels.flush();
        return json(answer);
      }
      if (path==='/api/chat') {
        const answer=await db.chat(player,data.room,data.body);
        return answer.error ? finish(answer.error) : json(answer);
      }
      return finish(400);
    }
    if (!['GET','HEAD'].includes(req.method)) return finish(405);
    if (path==='/' || (path.endsWith('.html') && !player) || (player && path==='/login')) {
      return res.writeHead(303,{Location:player?'/friends.html#':loginLocation(req.url)}).end();
    }
    const file=cache.get(path);
    if (!file) return finish(404);
    return res.writeHead(200,{'Content-Type':types[extname(path)] || types['.html']}).end(req.method==='HEAD'?undefined:file);
  }

  server.requestTimeout=15000;
  server.headersTimeout=10000;
  server.maxConnections=48;
  server.on('request',(req,res)=>void respond(req,res).catch(()=>{if (!res.headersSent) res.writeHead(400);res.end();}));
  try {
    server.listen(port,host);
    await once(server,'listening');
    origin=(lan?'https':'http')+'://'+host+':'+server.address().port;
  } catch(error) { clearInterval(heartbeat);pixels.close();await db.close(); throw error; }
  const invitations=Object.fromEntries([...codes].map(([code,p])=>[p.fixture,code]));
  // The in-process harness can drive the owner RPC. Never an HTTP control.
  return {origin,invitations,streamCount:()=>pixels.count,
    async pixelControl(action,args){
      const result=await db.control(action,args);
      await pixels.flush();
      return result;
    },
    async close(){
    pixels.close();
    clearInterval(heartbeat);
    for(const res of battles.keys()) res.end();
    codes.clear();
    for(const sid of returns.keys()) discardReturn(sid);
    sessions.clear();
    const stopped=once(server,'close');
    server.close();
    server.closeAllConnections();
    await stopped;
    await db.close();
  }};
}

async function launch() {
  const [engine,...flags]=process.argv.slice(2);
  const options={engine};
  for (let i=0;i<flags.length;i+=2) {
    const flag=flags[i],value=flags[i+1];
    if (!['--port','--lan','--cert','--key','--chessDir'].includes(flag) || !value) throw Error('Invalid options');
    options[flag.slice(2)]=flag==='--port'?Number(value):value;
  }
  if (Boolean(options.lan)!==Boolean(options.cert || options.key)) throw Error('Invalid LAN configuration');
  if(process.env.PIXEL_LIVE_TEST==='1'){
    if(!process.env.ABLY_TEST_KEY) throw Error('Missing test key');
    options.ablyKey=process.env.ABLY_TEST_KEY;
    delete process.env.ABLY_TEST_KEY;
  }
  const preview=await startPreview(options);
  const dir=await mkdtemp(join(tmpdir(),'dragos-invitations-'));
  const access=join(dir,'access.txt');
  let closed=false;
  async function stop(){
    if (closed) return;
    closed=true;
    await rm(dir,{recursive:true,force:true});
    await preview.close();
  }
  try {
    // Restrict the new empty directory before writing one-time codes.
    if (process.platform==='win32') {
      const run=promisify(execFile);
      const id=(await run('whoami.exe',['/user','/fo','csv','/nh'],{windowsHide:true})).stdout.match(/S-1-[\d-]+/)?.[0];
      if (!id) throw Error('Local account unavailable');
      await run('icacls.exe',[dir,'/inheritance:r','/grant:r','*'+id+':(OI)(CI)F'],{windowsHide:true});
    }
    await writeFile(access,Object.entries(preview.invitations).map(([user,code])=>user+' '+code).join('\n'),{flag:'wx',mode:0o600});
    console.log('Multiplayer Preview',preview.origin,'· 2h · Ctrl+C');
    console.log('One-time codes:',access);
    for(const signal of ['SIGINT','SIGTERM']) process.once(signal,stop);
    setTimeout(stop,lifetime).unref();
  } catch(error) { await stop(); throw error; }
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  launch().catch(error=>{
    console.error('Cannot start preview. Check PGlite path, build, port, TLS and local permissions.',error.code || '');
    process.exitCode=1;
  });
}
