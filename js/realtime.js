// Generic, receive-only SSE transport. No game rules or saved credentials.
// The server decides all channels. Renewal drops the old stream before opening
// the next one. The caller rechecks its durable cursor after each connection.
export function subscribe({ticket,connect,ready,receive,offline,clock=globalThis,random=Math.random}) {
  const root=new AbortController();
  let timer, attempt=0, active, cached, renewAt=0;
  const cancel=()=>{root.abort();cached=null;active?.abort();clock.clearTimeout(timer);};
  async function run() {
    if(root.signal.aborted) return;
    const session=active=new AbortController();
    const signal=session.signal;
    let renewing=false, watch;
    const timeout=ms=>{
      clock.clearTimeout(watch);
      watch=clock.setTimeout(()=>session.abort(),ms);
    };
    let renewal;
    try {
      timeout(12000);
      // If the SSE endpoint is down, don't mint a new JWT at every retry.
      const now=Date.now();
      const reuse=cached && renewAt>now+12000;
      const grant=reuse?cached:await ticket(signal);
      signal.throwIfAborted();
      if(grant.disabled) {offline();return;}
      if(!Number.isFinite(grant.ttl) || grant.ttl<30 || grant.ttl>3600) throw Error('Invalid TTL');
      if(!reuse && grant.token) {cached=grant;renewAt=now+grant.ttl*900;}
      const response=await connect(grant,signal);
      if(response.status===401 || response.status===403) cached=null;
      signal.throwIfAborted();
      if(!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream'))
        throw Error('Stream unavailable');
      const lifetime=cached?Math.max(0,renewAt-Date.now()):grant.ttl*900;
      cached=null; // reconnects after a successful attachment must rediscover the current game
      renewal=clock.setTimeout(()=>{renewing=true;session.abort();},lifetime);
      timeout(90000);
      ready(grant);
      let tail='';
      for await(const bytes of response.body.pipeThrough(new TextDecoderStream())) {
        signal.throwIfAborted();
        timeout(90000);
        const frames=(tail+bytes).split(/\r?\n\r?\n/);
        tail=frames.pop();
        if(tail.length>65536) throw Error('Frame too large');
        for(const frame of frames){
          signal.throwIfAborted(); // A prior frame may have caused room exit.
          if(frame.length>65536 || /^event:\s*(error|disconnect)/m.test(frame)) throw Error('Stream interrupted');
          const data=frame.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
          if(!data) continue; // SSE comments and keepalives
          const msg=JSON.parse(data);
          if(msg.name && msg.data!=null) receive(msg);
          attempt=0;
        }
      }
    } catch { /* Offline mode uses the authoritative store, never local writes. */ }
    finally {
      session.abort();
      clock.clearTimeout(watch);
      clock.clearTimeout(renewal);
    }
    if(root.signal.aborted) return;
    offline();
    if(root.signal.aborted) return;
    const delay=renewing?0:Math.min(60000,2000*2**Math.min(5,attempt++))*(1+random()*.2);
    timer=clock.setTimeout(run,delay);
  }
  void run();
  return cancel;
}

// The browser never supplies a key, publish operation, or clientId. Avoid
// putting the short-lived JWT into a URL, log, cookie or persistent store.
export function ablyStream(grant,signal) {
  if (!Array.isArray(grant.channels) || !grant.channels.length ||
    !grant.channels.every(c=>/^[a-z0-9-]+:[a-z0-9-]+$/.test(c)) || !grant.token)
    throw Error('Invalid grant');
  const url=new URL('https://main.realtime.ably.net/event-stream');
  url.searchParams.set('channels',grant.channels.join(','));
  url.searchParams.set('v','1.2');
  return fetch(url,{headers:{Authorization:'Bearer '+grant.token,Accept:'text/event-stream'},
    signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'});
}
