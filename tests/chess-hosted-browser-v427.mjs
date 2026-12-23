// Real chess.html in two isolated Chromium contexts; real RPC SQL/Edge rules in throwaway PG.
// The SDK session/gateway and realtime delivery are local test doubles. No hosted traffic.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {install,value,alice,bobby} from './fixtures/rooms.mjs';
import {chessMatch} from '../supabase/functions/site-posts/chess-match.mjs';
import {addChessAssets} from '../preview/chess-hosted-assets.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const src=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
const origin='http://127.0.0.1:8799';
const assets={'js/community-session.js':'','index.html':''};await addChessAssets(assets,src);
assets['js/preview-config.js']="export const projectUrl=location.origin,publishableKey='fixture';";
await withLocalPostgres(process.argv[2],process.argv[3],async(db,a,b)=>{
  await install(db);
  for(const name of ['20261223000000_native_chess_match','20261224010000_native_chess_admission','20261224011000_native_chess_wakeup'])
    await db.query(await src('supabase/migrations/'+name+'.sql'));
  await db.query('insert into private_community.friend_links(sender,recipient,accepted_at) values($1,$2,now())',[alice,bobby]);
  const browser=await chromium.launch({executablePath:process.argv[4],headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const peers=[],outside=[],errors=[];
  // Reach only clients whose own PostgreSQL/RLS signal actually changed.
  async function deliver(){for(const p of peers){
    const seq=await value(p.conn,'select coalesce(max(seq),0)::int from public.chess_wakeups');
    if(p.seq!==seq){p.seq=seq;await p.page.evaluate(()=>window.dispatchEvent(new Event('chess-signal'))).catch(()=>{});}
  }}
  async function user(conn,uid){
    await conn.query('set role authenticated');await conn.query("select set_config('test.uid',$1,false)",[uid]);
    const ctx=await browser.newContext({locale:'en',serviceWorkers:'block'});
    const p=await ctx.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message));
    const token='synthetic-'+uid;
    const sdk=`const user={id:${JSON.stringify(uid)}},session={user,access_token:${JSON.stringify(token)}};
export const client={nativeChess:true,chessAdmission:'chess_room',auth:{async getSession(){return {data:{session}};},
onAuthStateChange(f){queueMicrotask(()=>f('INITIAL_SESSION',session));return {data:{subscription:{unsubscribe(){}}}};}},
rpc(name,args){let signal,headers;return {setHeader(k,v){headers={[k]:v};return this;},abortSignal(s){signal=s;return this;},
then(ok,no){return fetch('/rpc/'+name,{method:'POST',headers,body:JSON.stringify(args),signal}).then(r=>r.json()).then(ok,no);}}},
channel(){let callback;return {on(_,filter,fn){if(filter.filter!=='player=eq.'+user.id)throw Error('unexpected channel');callback=fn;return this;},
subscribe(f){window.addEventListener('chess-signal',callback);queueMicrotask(()=>f('SUBSCRIBED'));return this;}};},removeChannel(){}};`;
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());if(url.origin!==origin){outside.push(url.origin);return route.abort();}
      const path=url.pathname.slice(1);
      if(path.startsWith('rpc/')||path==='functions/v1/site-posts'){
        const args=JSON.parse(req.postData()||'{}');assert.equal(req.headers().authorization,'Bearer '+token);
        if(path==='functions/v1/site-posts'){
          assert.equal(url.searchParams.get('mode'),'chess-match');
          const result=await chessMatch(args,uid,async(fn,params)=>{
            try{return {data:await value(db,'select public.'+fn+'('+Object.values(params).map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(params))};}
            catch(e){return {error:{message:e.message}};}
          },(json,status)=>({json,status}));
          await route.fulfill(result);if(args.action!=='snapshot')await deliver();return;
        }
        const rpc=path.slice(4);let data;
        if(rpc==='friends_mvp')data=await value(conn,'select public.friends_mvp($1)',[args.operation]);
        else if(['chess_home','chess_invitations','native_chess_rating'].includes(rpc))data=await value(conn,'select public.'+rpc+'()');
        else{assert.equal(rpc,'chess_room');data=await value(conn,'select public.chess_room($1,$2,$3,$4,$5,$6,$7)',
          [args.p_action,args.p_game,args.p_room,args.p_peer,args.p_code==null?null:JSON.stringify(args.p_code),args.p_request,args.p_control]);}
        await route.fulfill({json:{data,error:null}});if(args.p_action&&args.p_action!=='get')await deliver();return;
      }
      if(path==='js/community-session.js')return route.fulfill({contentType:'text/javascript',body:sdk});
      const files=new Set(['js/social-locale.js','js/friend-session.js','css/style.css','css/design-tokens-v4.css','css/navigation-v4.css','css/public-v4.css']);
      const body=assets[path]??(files.has(path)?await src(path):null);
      if(body==null)return route.fulfill({status:404,body:''});
      return route.fulfill({contentType:path.endsWith('.js')||path.endsWith('.mjs')?'text/javascript':path.endsWith('.css')?'text/css':'text/html',body});
    });
    peers.push({conn,page:p,seq:0});await p.goto(origin+'/chess.html');return p;
  }
  try{
    const w=await user(a,alice),k=await user(b,bobby);
    await w.click('#chessCreate');await w.locator('#chessGameStatus').filter({hasText:/\d{6}/}).waitFor();
    const code=(await w.locator('#chessGameStatus').textContent()).match(/\d{6}/)[0];
    await k.fill('#chessCode',code);await k.click('#chessJoin');
    await w.locator('#chessGameStatus').filter({hasText:/you: White/i}).waitFor();
    await k.locator('#chessGameStatus').filter({hasText:/you: Black/i}).waitFor();
    const ply=async(p,from,to)=>{await p.click('[data-square='+from+']');await p.click('[data-square='+to+'].move');};
    await ply(w,'f2','f3');await k.locator('#chessMoves').filter({hasText:'f3'}).waitFor();
    await k.reload();await k.locator('#chessMoves').filter({hasText:'f3'}).waitFor();
    await ply(k,'e7','e5');await w.locator('#chessMoves').filter({hasText:'e5'}).waitFor();
    await ply(w,'g2','g4');await k.locator('#chessMoves').filter({hasText:'g4'}).waitFor();
    await ply(k,'d8','h4');await w.locator('#chessGameStatus').filter({hasText:'0-1'}).waitFor();
    await k.reload();await k.locator('#chessGameStatus').filter({hasText:'1212'}).waitFor();
    assert.equal(await value(db,'select count(*)::int from private_community.chess_results'),1);
    assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
    console.log('PASS two real chess pages: code → admitted pair → opponent updates → reload → four-ply mate and Elo; zero external requests');
    await w.click('#chessReset');await k.click('#chessReset');
    await w.selectOption('#chessPeer',bobby);await w.click('#chessFriend');
    await w.locator('#chessGameStatus').filter({hasText:/waiting for your friend/i}).waitFor();
    const [invite]=await value(b,'select public.chess_invitations()');
    await k.goto(origin+'/chess.html?room='+invite.roomId+'&invite='+invite.inviteId);
    await k.locator('#chessConfirm').waitFor();assert.equal(await value(db,'select count(*)::int from private_community.chess_matches'),1);
    await k.click('#chessAccept');await w.locator('#chessGameStatus').filter({hasText:/you: White/i}).waitFor();
    await ply(w,'e2','e4');await k.locator('#chessMoves').filter({hasText:'e4'}).waitFor();
    assert.deepEqual(errors,[]);assert.deepEqual(outside,[]);
    console.log('PASS exact friend link requires confirmation; both real pages share accepted board');
  }finally{await browser.close();}
});
