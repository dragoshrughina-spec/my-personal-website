// Server-only. Ably JWTs never include the signing secret. The browser
// cannot select a channel, identity, capability, lease or publication.
type Config = {key: string; prefix: string};
type Batch = {lease:string;handoff?:boolean;items:{id:string;body:{eventId:string; revision:number}}[]};
type RPC = (name:string,args?:Record<string,unknown>)=>PromiseLike<{data:unknown;error:unknown}>;
const host="https://main.realtime.ably.net";
const encode=(text:string)=>btoa(text).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export function pixelConfig(key?:string,prefix?:string):Config|null {
  return key && /^[\w-]+\.[\w-]+:[^:\s]+$/.test(key) && prefix && /^[a-z0-9-]{4,48}$/.test(prefix)
    ? {key,prefix} : null;
}

export async function sign(config:Config,channels:string[],publish=false,ttl=600,publisher="pixel-server") {
  const [kid,secret]=config.key.split(":");
  const now=Math.floor(Date.now()/1000);
  const claims={
    iat:now, exp:now+(publish?60:ttl),
    "x-ably-clientId":publish?publisher:"viewer-"+crypto.randomUUID(),
    "x-ably-capability":JSON.stringify(Object.fromEntries(channels.map(c=>[c,[publish?"publish":"subscribe"]])))
  };
  const message=encode(JSON.stringify({alg:"HS256",typ:"JWT",kid}))+"."+encode(JSON.stringify(claims));
  const bytes=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",bytes.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const signature=await crypto.subtle.sign("HMAC",key,bytes.encode(message));
  return message+"."+encode(String.fromCharCode(...new Uint8Array(signature)));
}

// All spectators can read the public board. Only a content-free change
// hint uses the lobby. No usernames, player ids or request ids on the wire.
export async function pixelTicket(config:Config,rpc:RPC,ttl=600) {
  // Only the in-process acceptance harness shortens the lifetime. No HTTP field.
  if(!Number.isInteger(ttl) || ttl<30 || ttl>600) throw Error("Invalid viewer lifetime");
  const {data:id,error}=await rpc("pixel_stream_current");
  if (error || (id!==null && (typeof id!=="string" || !uuid.test(id)))) throw Error("No stream");
  const channels=[config.prefix+":lobby"];
  if(id) channels.push(config.prefix+":"+id);
  return {token:await sign(config,channels,false,ttl),channels,eventId:id,ttl};
}

// A failed POST or ACK only leaves a retryable lease. Acknowledgements
// are fenced by lease UUID. Re-delivery is safe at the revision boundary.
export async function drainPixel(config:Config,rpc:RPC,send=fetch) {
  const {data,error}=await rpc("pixel_claim_delivery");
  if (error || !data) throw Error("No batch");
  return publishBatch(config,rpc,send,data as Batch,16);
}

async function publishBatch(config:Config,rpc:RPC,send:typeof fetch,batch:Batch,capacity:number):Promise<{claimed:number;acked:number}> {
  const {items,lease}=batch;
  if(items.length>capacity) throw Error("Oversized delivery");
  if(!items.length) return {claimed:0,acked:0};
  const groups=new Map<string,typeof items>();
  for(const item of items) {
    if(!uuid.test(item.body.eventId)||!uuid.test(item.id)) throw Error("Bad queue item");
    const topic=config.prefix+":"+(item.body.revision===0?"lobby":item.body.eventId);
    if(!groups.has(topic)) groups.set(topic,[]);
    groups.get(topic)!.push(item);
  }
  const ids:string[]=[];
  await Promise.all(Array.from(groups,async ([topic,rows])=>{
    const jwt=await sign(config,[topic],true);
    const messages=rows.map(({id,body})=>({
      clientId:"pixel-server",name:body.revision===0?"created":"board",
      data:JSON.stringify(body.revision===0?{id}:{...body,id})
    }));
    try {
      const result=await send(host+"/channels/"+encodeURIComponent(topic)+"/messages",{
        method:"POST",headers:{authorization:"Bearer "+jwt,"content-type":"application/json"},
        redirect:"error",signal:AbortSignal.timeout(3500),body:JSON.stringify(messages)
      });
      await result.body?.cancel();
      if(result.ok) ids.push(...rows.map(row=>row.id));
    } catch { /* durable lease expires independently of the isolate */ }
  }));
  if(!ids.length) return {claimed:items.length,acked:0};
  // Older databases lack handoff. Never claim after a partial failure.
  // At most 2 sends per topic and 16 envelopes in total per invocation.
  if(batch.handoff && capacity===16 && items.length<16 && ids.length===items.length) {
    const receipt=await rpc("pixel_finish_delivery",{p_lease:lease,p_ids:ids});
    const done=receipt.data as {acked:number;next?:Batch};
    if(receipt.error || !Number.isInteger(done?.acked) || done.acked<0 || done.acked>ids.length) throw Error("Handoff rejected");
    const next=done.acked===ids.length && done.next?.items.length
      ? await publishBatch(config,rpc,send,done.next,capacity-items.length)
      : {claimed:0,acked:0};
    return {claimed:items.length+next.claimed,acked:done.acked+next.acked};
  }
  const ack=await rpc("pixel_ack_delivery",{p_lease:lease,p_ids:ids});
  if(ack.error || typeof ack.data!=="number" || !Number.isInteger(ack.data) || ack.data<0 || ack.data>ids.length) throw Error("Ack rejected");
  return {claimed:items.length,acked:ack.data};
}
