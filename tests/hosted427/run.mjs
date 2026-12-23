// Default --smoke: real opt-in pages and pinned SDK, zero remote requests.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {api,ui,ref,allowedHTTP,websocketOK,bodyOK,ticketFromPipe} from './scope.mjs';
import {serve,originalUI,promotionUI,boardUI,focusUI,hotseatUI,friendRouteUI} from './build.mjs';
import {runScenarios} from './scenarios.mjs';
const mode=process.argv[2]||'--smoke',live=mode==='--live-confirmed';
const pw=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
let browser,close,browserHome,stage='preflight',pages=[],phase=[],denied=0;const diag=[];
const note=(url,tag)=>{try{const u=new URL(url);if(u.origin===ui&&['/qa-entry.html','/rooms-check.html','/js/community-session.js','/qa-sdk.mjs'].includes(u.pathname)){diag.push('local'+u.pathname+':'+tag);if(diag.length>24)diag.shift();return;}if(u.origin!==api)return;const name=u.pathname.split('/').at(-1);if(/^[a-z_]{1,48}$/.test(name)){diag.push(name+':'+tag);if(diag.length>24)diag.shift();}}catch{}};
const step=async(label,fn)=>{stage=label;await fn();phase.push(label);console.log('PASS '+label);};
try {
  assert.ok(live||mode==='--smoke');const resume=process.env.DSV427_RESUME_ONLY||'';assert.ok(['','chess','sea-code','sea-proof'].includes(resume));
  let reviewed=friendRouteUI;
  if(live){
    reviewed=[originalUI,promotionUI,boardUI,focusUI,hotseatUI,friendRouteUI].find(sha=>process.env.DSV427_PREVIEW_GO===`${ref}:${sha.slice(0,7)}:qa-pair-only`);
    assert.ok(reviewed,'Explicit go for a reviewed UI snapshot required');
  }
  // No inherited verbose protocol logging, screenshots, HAR, traces or user browser profiles.
  assert.ok(!process.env.DEBUG&&!process.env.PWDEBUG&&!process.env.SSLKEYLOGFILE);
  const ticket=live?await ticketFromPipe():{key:'sb_publishable_offline_test',players:[{},{}]};
  close=await serve(process.env.DSV427_SDK_UMD,reviewed);
  const transport=live&&(process.env.HTTPS_PROXY||process.env.https_proxy);
  const proxyArgs=transport?['--proxy-server='+transport,'--proxy-bypass-list=127.0.0.1;localhost']:[];
  let browserEnv;
  if(transport&&process.env.NODE_EXTRA_CA_CERTS){
    // Headless Chromium doesn't inherit Node's OS-managed CA. Only import a CA
    // already verified against the system bundle, only into a disposable NSS DB.
    // No ignoreHTTPSErrors, selective exceptions or certificate verification switches.
    const ca=process.env.NODE_EXTRA_CA_CERTS;
    execFileSync('openssl',['verify','-CAfile','/etc/ssl/certs/ca-certificates.crt',ca],{stdio:'ignore'});
    browserHome=await mkdtemp(join(tmpdir(),'dsv427-browser-'));
    const db=join(browserHome,'.pki/nssdb');await mkdir(db,{recursive:true,mode:0o700});
    execFileSync('certutil',['-N','--empty-password','-d','sql:'+db],{stdio:'ignore'});
    execFileSync('certutil',['-A','-d','sql:'+db,'-n','environment-managed-CA','-t','C,,','-i',ca],{stdio:'ignore'});
    browserEnv={...process.env,HOME:browserHome,XDG_CONFIG_HOME:join(browserHome,'.config')};
  }
  browser=await pw.chromium.launch({env:browserEnv,executablePath:process.env.QA_BROWSER,headless:true,args:['--disable-background-networking',...proxyArgs]});
  const rooms=new Set(),invites=new Set(),codes=new Set(),requests=new Set(),signals=new Map();
  for(let i=0;i<2;i++){
    const player=ticket.players[i],job={self:player,peer:ticket.players[1-i],rooms,invites,codes,requests};
    const ctx=await browser.newContext({locale:'en-US',viewport:{width:i?390:980,height:850},serviceWorkers:'block',acceptDownloads:false});
    ctx.setDefaultTimeout(45000);
    await ctx.addInitScript(({origin,ref,key})=>{if(location.origin===origin)localStorage.setItem('dragosvsegda-preview-config',JSON.stringify({ref,key}));},{origin:ui,ref,key:ticket.key});
    await ctx.route('**/*',async r=>{
      const req=r.request(),url=req.url(),method=req.method();let ok=false;
      try{
        const u=new URL(url);
        // Browser preflight is allowed only for the same approved POST/GET routes.
        const verb=method==='OPTIONS'?(await req.headerValue('access-control-request-method')||''):method;
        ok=allowedHTTP(url,verb,live);
        if(ok&&live&&u.origin===api&&method==='POST'){
          const post=req.postData()?req.postDataJSON():{};
          ok=bodyOK(url,post,job);
          if(!ok&&['friend_room','play_friend_move'].includes(u.pathname.split('/').at(-1))){
            await new Promise(resolve=>setTimeout(resolve,100));
            ok=bodyOK(url,post,job);
          }
        }
        if(ok&&live&&u.pathname.startsWith('/rest/v1/')&&!u.pathname.startsWith('/rest/v1/rpc/')){
          ok=u.pathname==='/rest/v1/community_profiles'&&u.searchParams.get('user_id')==='eq.'+player.id;
        }
      }catch{ok=false;}
      if(!ok){denied++;note(url,'scope');return r.abort();}return r.continue();
    });
    await ctx.routeWebSocket('**/*',ws=>{
      if(!websocketOK(ws.url(),live)){denied++;ws.close({code:1000,reason:'out of scope'});return;}
      const server=ws.connectToServer();
      server.onMessage(data=>{
        try{
          const raw=JSON.parse(String(data)),ev=Array.isArray(raw)?raw[3]:raw.event;
          const payload=Array.isArray(raw)?raw[4]:raw.payload;
          if(ev==='postgres_changes'&&payload?.data?.schema==='public'&&payload.data.table==='chess_wakeups'&&payload.data.record?.player===player.id)
            signals.set(player.id,(signals.get(player.id)||0)+1);
        }catch{}
        ws.send(data);
      });
    });
    const p=await ctx.newPage();pages.push(p);
    p.on('requestfailed',r=>{const err=String(r.failure()?.errorText||'').match(/ERR_[A-Z_]+/);note(r.url(),err?.[0]||'failed');});
    p.on('response',async response=>{note(response.url(),response.status());
      try{
        const req=response.request(),u=new URL(req.url());if(!live||u.origin!==api||req.method()!=='POST'||!response.ok())return;
        const name=u.pathname.split('/').at(-1);if(!['game_room','chess_room'].includes(name))return;
        const args=req.postDataJSON(),d=await response.json();
        if(['create','invite'].includes(args.p_action)&&d?.roomId)rooms.add(d.roomId);
        if(rooms.has(d?.roomId)){if(d.inviteId)invites.add(d.inviteId);if(d.code)codes.add(d.code);}
      }catch{}
    });
  }
  if(!live){
    await step('exact-build-local-real-sdk-opt-ins',async()=>{
      for(const p of pages){
        await p.goto(ui+'/qa-entry.html');
        const x=await p.evaluate(async()=>{
          const {client}=await import('/js/community-session.js');
          const {projectUrl}=await import('/js/preview-config.js');
          return [projectUrl,client?.roomAdmission,client?.chessAdmission,typeof client?.auth?.signInWithPassword];
        });assert.deepEqual(x,[api,'game_room','chess_room','function']);
        for(const [path,id] of [['rooms-check.html','#roomForm'],['games.html','.game-card a[href="tic-tac-toe.html"]'],['tic-tac-toe.html','#netBoard'],['battleship.html','#battleshipGame'],['chess.html','#chessBoard']]){
          await p.goto(ui+'/'+path);await p.locator(id).waitFor({state:'attached'});
        }
      }
    });
    console.log('SMOKE ONLY: no accounts, no hosted requests authorized; remote attempts blocked: '+denied);
  }else{
    await runScenarios({resume,a:pages[0],b:pages[1],players:ticket.players,scope:{rooms,invites,codes,requests},step,signals:id=>signals.get(id)||0});
    console.log('PASS hosted scripted scenarios; blocked out-of-scope resource attempts: '+denied);
  }
}catch(err){
  if(!live)console.error('Offline diagnostic: '+err.message.slice(0,240));else console.error('Class: '+String(err?.name||'Error').replace(/[^A-Za-z]/g,'').slice(0,30)+' '+(String(err?.message||'').match(/ERR_[A-Z_]+|#[a-zA-Z][a-zA-Z0-9]{1,36}/)?.[0]||''));
  // Browser errors can include passwords/headers/room links. Emit stage and nothing from exception.
  console.error('BLOCKED '+stage+'; completed: '+phase.join(', ')+'; diagnostic: '+diag.join(' '));process.exitCode=1;
}finally{
  if(live)for(const p of pages)try{
    await p.goto(ui+'/qa-entry.html',{timeout:7000});
    await p.evaluate(async()=>{const {client}=await import('/js/community-session.js');await client.auth.signOut({scope:'local'});});
  }catch{}
  await browser?.close();await close?.();if(browserHome)await rm(browserHome,{recursive:true,force:true});
}
