// Real opt-in DOM + real disposable SQL. Only the SDK/session/HTTP bridge are
// synthetic. No request leaves the browser, no Supabase token/project is used.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {install,alice,bobby,value} from './fixtures/rooms.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const origin='http://127.0.0.1:8765';
const out=await mkdtemp(join(tmpdir(),'rooms-hosted-entry-'));
const gitRoot=new URL('..',import.meta.url);
try{
  for(const [name,flags] of [['off',[]],['on',['--rooms-check']],['combined',['--rooms-check','--chess-check']]]) {
    execFileSync(process.execPath,['preview/build.mjs',join(out,name),...flags],{cwd:gitRoot,stdio:'inherit'});
  }
  await assert.rejects(access(join(out,'off','rooms-check.html')),{code:'ENOENT'});
  assert.match(await readFile(join(out,'on','account.html'),'utf8'),/href="rooms-check.html"/);
  assert.match(await readFile(join(out,'combined','account.html'),'utf8'),/href="rooms-check.html"/);
  assert.match(await readFile(join(out,'combined','index.html'),'utf8'),/href="chess.html"/);
  await access(join(out,'combined','js','vendor','chess-1.4.0.mjs'));
  await access(join(out,'combined','chess.html'));
  await withLocalPostgres(process.argv[2],process.argv[3],async(db,ad,bd)=>{
    await install(db);
    const browser=await chromium.launch({executablePath:process.argv[4],headless:true,args:['--no-sandbox']});
    const unexpected=[],errors=[];
    async function inRole(conn,id,fn) {
      await conn.query('begin');
      try {
        await value(conn,"select set_config('test.uid',$1,true)",[id]);
        await conn.query('set local role authenticated');
        const result=await fn();await conn.query('commit');return result;
      }catch(e){await conn.query('rollback');throw e;}
    }
    const fr=await inRole(ad,alice,()=>value(ad,"select public.friends_mvp('send','bobby')"));
    await inRole(bd,bobby,()=>value(bd,"select public.friends_mvp('respond',target=>$1,decision=>'accept')",[fr.id]));
    async function session(id,conn,missing=false){
      const context=await browser.newContext({serviceWorkers:'block'});
      const writes=[];
      const sdk=`export function createClient(){const session={user:{id:${JSON.stringify(id)}},access_token:'qa-only'};
        return {auth:{onAuthStateChange:f=>{f('INITIAL_SESSION',session);return {data:{}};},getSession:async()=>({data:{session}})},
          rpc:(name,args)=>{const q={setHeader(){return q;},abortSignal(){return q;},then(a,b){return fetch('/_rpc',
          {method:'POST',body:JSON.stringify({name,args})}).then(r=>r.json()).then(a,b);}};return q;}};}`;
      await context.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.href==='https://esm.sh/@supabase/supabase-js@2.117.2')return route.fulfill({body:sdk,contentType:'text/javascript',headers:{'access-control-allow-origin':'*'}});
        if(url.origin!==origin){unexpected.push(url.origin);return route.abort();}
        if(url.pathname==='/_rpc'){
          const {name,args}=route.request().postDataJSON();
          let data=null,error=null;
          try{
            if(missing===name)error={code:'PGRST202'};
            else if(name==='room_invites')data=await inRole(conn,id,()=>value(conn,'select public.room_invites()'));
            else if(name==='game_room'){
              if(args.p_action!=='get')writes.push(args.p_action);
              data=await inRole(conn,id,()=>value(conn,'select public.game_room($1,$2,$3,$4,$5,$6)',
                ['p_action','p_game','p_room','p_peer','p_code','p_request'].map(k=>args[k]??null)));
            }else throw Error('Unexpected RPC');
          }catch(e){error={code:e.code||'UNAVAILABLE',message:e.message};}
          return route.fulfill({json:{data,error}});
        }
        if(!/^\/(rooms-check\.html|js\/[\w-]+\.js|css\/style\.css)$/.test(url.pathname))return route.fulfill({status:404,body:''});
        return route.fulfill({path:join(out,'on',url.pathname.slice(1))});
      });
      await context.addInitScript(()=>localStorage.setItem('dragosvsegda-preview-config',JSON.stringify({ref:'udsvbdusippbtoppkteq',key:'sb_publishable_qaSynthetic'})));
      const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));
      p.setDefaultTimeout(8000);
      await p.goto(origin+'/rooms-check.html');
      await p.waitForFunction(m=>document.querySelector('#status').textContent.includes(m),missing?'недоступны':'доступен');
      return {p,writes,context};
    }
    const act=async(p,name)=>{await p.locator('button[value="'+name+'"]').click();await p.waitForFunction(()=>!document.querySelector('#controls').disabled);};
    const has=(p,word)=>p.waitForFunction(s=>document.querySelector('#status').textContent.includes(s),word);
    try {
      for(const rpc of ['room_invites','game_room']) {
      const offline=await session(alice,ad,rpc);
      assert.equal(await offline.p.locator('button[value=create]').isDisabled(),true);
      assert.deepEqual(offline.writes,[]);await offline.context.close();
      }
      const a=await session(alice,ad),b=await session(bobby,bd);
      for(const game of ['xo','battleship']){
        for(const {p} of [a,b])await p.selectOption('#game',game);
        await act(a.p,'create');await has(a.p,'Код:');
        const code=(await a.p.locator('#status').innerText()).match(/Код: (\d{6})/)[1];
        const rid=await a.p.inputValue('#room');
        await b.p.fill('#code',code);await act(b.p,'join');await has(b.p,rid);
        const count=a.writes.length;await a.p.reload();await has(a.p,rid);
        assert.equal(await a.p.inputValue('#game'),game);assert.equal(a.writes.length,count);
        assert.doesNotMatch(await a.p.locator('#status').innerText(),/Код:/);
        await a.p.fill('#peer',bobby);await act(a.p,'invite');await has(a.p,'waiting');
        const iid=await a.p.inputValue('#room');
        await b.p.fill('#room',iid);await act(b.p,'decline');await has(b.p,game==='xo'?'declined':'cancelled');
        await act(a.p,'invite');await has(a.p,'waiting');
        const newi=await a.p.inputValue('#room');await b.p.fill('#room',newi);await act(b.p,'accept');
        await has(b.p,newi);assert.doesNotMatch(await b.p.locator('#status').innerText(),/waiting|declined|cancelled/);
      }
      assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
      console.log('PASS opt-in link, disabled by default, missing RPC fails closed, two Chromium accounts / real SQL: XO + Battleship create/join/F5, invite/decline/accept. No external requests.');
    }finally{await browser.close();}
  });
}finally{await rm(out,{recursive:true,force:true});}
