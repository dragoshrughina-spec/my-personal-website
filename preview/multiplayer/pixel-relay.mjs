// Same signer/outbox as the Edge Function. Only an explicit test key
// selects the real Ably transport. Otherwise no packet leaves loopback.
import {randomBytes} from 'node:crypto';
import {pixelConfig,pixelTicket,drainPixel} from '../../supabase/functions/site-posts/pixel-relay.ts';

export function previewRelay(db,key,viewerTtl) {
  const prefix='pixel-preview-'+randomBytes(6).toString('hex');
  const config=pixelConfig(key??'test.local:'+randomBytes(32).toString('hex'),prefix);
  if(!config) throw Error('Invalid test configuration');
  const streams=new Map();
  let draining=false,again=false;
  async function localSend(url,options){
    const topic=decodeURIComponent(new URL(url).pathname.split('/')[2]);
    const rows=JSON.parse(options.body);
    for(const [res,s] of streams){
      if(!s.topics.includes(topic)) continue;
      for(const row of rows) if(!res.write('data: '+JSON.stringify(row)+'\n\n')){
        res.end();streams.delete(res);break;
      }
    }
    return new Response(null,{status:201});
  }
  async function flush(){
    if(draining){again=true;return;}
    draining=true;
    try {
      do {
        again=false;
        const r=await drainPixel(config,db.relay,key?fetch:localSend);
        if(r.claimed===16 && r.acked) again=true;
      } while(again);
    }catch{ /* lease will become available to the next pass */ }
    finally{draining=false;}
  }
  const retry=setInterval(()=>void flush(),30000);
  const heartbeat=setInterval(()=>{
    for(const res of streams.keys()) res.write(': live\n\n');
  },20000);
  return {
    flush,
    async ticket(){
      const grant=await pixelTicket(config,db.relay,viewerTtl);
      return key?grant:{eventId:grant.eventId,ttl:grant.ttl,local:true};
    },
    async attach(res,sid,valid) {
      if(key || streams.size>=20) return res.writeHead(403).end();
      const grant=await pixelTicket(config,db.relay);
      if(res.destroyed || !valid()) return res.writeHead(401).end();
      streams.set(res,{sid,topics:grant.channels});
      res.on('close',()=>streams.delete(res));
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.write(': connected\n\n');
    },
    revoke(sid){for(const [res,s] of streams) if(s.sid===sid) res.end();},
    close(){
      clearInterval(heartbeat);clearInterval(retry);
      for(const res of streams.keys())res.end();
      streams.clear();
    },
    get count(){return streams.size;}
  };
}
