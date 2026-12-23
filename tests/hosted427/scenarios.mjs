import assert from 'node:assert/strict';
import {ui} from './scope.mjs';
const visible=(p,s)=>p.locator(s).waitFor({state:'visible'});
const sq=(p,from,to)=>p.click('[data-square='+from+']').then(()=>p.click('[data-square='+to+'].move'));
const rpc=(p,name,args)=>p.evaluate(async([name,args])=>{
  const {client}=await import('/js/community-session.js'),r=await client.rpc(name,args);
  if(r.error)throw Error('RPC not ready');return r.data;
},[name,args]);
async function get(p,game,id){
  return rpc(p,game==='chess'?'chess_room':'game_room',{p_game:game,p_action:'get',p_room:id});
}
function check(b,msg){if(!b)throw Error(msg);}
async function verifyIdentity(p,player){
  const ok=await p.evaluate(async expected=>{
    const {client}=await import('/js/community-session.js');
    const {data,error}=await client.auth.getUser();
    return !error&&data.user?.id===expected.id&&data.user?.email===expected.email;
  },{id:player.id,email:player.email});assert.equal(ok,true);
}
export async function runScenarios({a,b,players,scope,step,signals,resume}){
  const [A,B]=players;
  if(resume==='sea-proof'){
    await step('finished-code-room-read-only-ui',async()=>{
      await b.goto(ui+'/qa-entry.html');
      check(await b.evaluate(async({email,password})=>{const {client}=await import('/js/community-session.js');return !(await client.auth.signInWithPassword({email,password})).error;},{email:B.email,password:B.password}),'Login failed');
      await verifyIdentity(b,B);
      const own=await rpc(b,'battleship',{p_action:'list'});
      const finished=own.filter(x=>x.status==='finished'&&x.peer===A.id);
      const found=[];
      for(const row of finished){const m=await get(b,'battleship',row.id);if(m.via==='code'&&m.status==='finished')found.push(row.id);}
      check(found.length===1,'Expected one finished code match for this isolated QA pair');
      scope.rooms.add(found[0]);await b.goto(ui+'/battleship.html?room='+found[0]);
      await visible(b,'#newCodeRoom');check(await b.locator('#rematch').isHidden(),'Code rematch control must be hidden');
    });return;
  }
  if(resume){
    await step('resume-only-authorized-test-pair',async()=>{
      for(const [p,u,peer] of [[a,A,B],[b,B,A]]){
        await p.goto(ui+'/qa-entry.html');
        const ok=await p.evaluate(async({email,password})=>{const {client}=await import('/js/community-session.js');return !(await client.auth.signInWithPassword({email,password})).error;},{email:u.email,password:u.password});assert.ok(ok);
        await verifyIdentity(p,u);
        const f=await rpc(p,'friends_mvp',{operation:'friends'});check(f.length===1&&f[0].userId===peer.id,'Not the existing isolated QA pair');
      }
    });
  }
  let pixelOK=true;
  if(!resume){
  await step('real-auth-host',async()=>{
    await a.goto(ui+'/qa-entry.html');
    const ok=await a.evaluate(async({email,password})=>{
      const {client}=await import('/js/community-session.js');
      const {error}=await client.auth.signInWithPassword({email,password});return !error;
    },{email:A.email,password:A.password});assert.equal(ok,true);
    await verifyIdentity(a,A);
    check((await rpc(a,'friends_mvp',{operation:'friends'})).length===0,'Not a fresh QA profile');
    await a.goto(ui+'/rooms-check.html');await a.waitForSelector('#controls:enabled');
  });
  await step('pixel-read-only',async()=>{
    // No pixel_place, event settings, personal statistics or leaderboards.
    const board=await rpc(a,'pixel_board',{p_event:null,p_since:2147483647});
    if(!board)throw Error('No Preview Pixel event');
    check(Number.isInteger(board.revision)&&Number.isFinite(board.cooldown),'Invalid board metadata');
    console.log('Pixel read only: '+board.status+', cooldown '+board.cooldown+'s; no move submitted');
  }).catch(()=>{pixelOK=false;console.log('BLOCKED pixel-read-only; game QA continues');});
  let xo;
  await step('xo-create-and-auth-return',async()=>{
    await a.goto(ui+'/tic-tac-toe.html');await a.click('#netMode');await a.click('#onlineMode');
    await a.click('#createRoom');await visible(a,'#copyRoomLink');
    xo=await a.evaluate(()=>JSON.parse(sessionStorage.getItem('dragos.gameRoom.v1.xo'))?.roomId);
    check(typeof xo==='string' && scope.rooms.has(xo),'Unrecognized new X/O room');
    const room=await get(a,'xo',xo);check(/^\d{6}$/.test(room.code),'Missing code');scope.codes.add(room.code);
    await b.goto(ui+'/tic-tac-toe.html#join=xo.'+xo+'.'+room.code);
    const link=b.locator('a[href*="account.html?from="]').first();await link.click();
    await b.locator('#accountAuth [name=email]').fill(B.email);
    await b.locator('#accountAuth [name=password]').fill(B.password);
    await b.locator('#accountAuth form [type=submit]').click();
    await b.click('#authInviteContinue');
    await visible(b,'#netJoinConfirmBtn');await verifyIdentity(b,B);
    const pre=await get(a,'xo',xo);check(pre.status==='waiting','Guest joined before explicit acceptance');
    await b.click('#netJoinConfirmBtn');
    await a.waitForSelector('#netBoard button:enabled');
  });
  await step('xo-complete-and-F5',async()=>{
    const cell=(p,n)=>p.locator('#netBoard button').nth(n);
    await cell(a,0).click();await b.reload();await visible(b,'#netBoard button.x');
    for(const [p,n] of [[b,3],[a,1],[b,4],[a,2]])await cell(p,n).click();
    await a.locator('#netStatus').filter({hasText:/вы победили|ты победил|you won|you win/i}).waitFor();
    check((await get(a,'xo',xo)).status==='finished','X/O match not finished');
  });
  await step('friendship-synthetic-pair-only',async()=>{
    check((await rpc(b,'friends_mvp',{operation:'friends'})).length===0,'Not a fresh QA guest');
    const link=await rpc(a,'friends_mvp',{operation:'send',handle:B.username});
    check(typeof link?.id==='string','Request missing');scope.requests.add(link.id);
    await rpc(b,'friends_mvp',{operation:'respond',target:link.id,decision:'accept'});
    const friends=await rpc(a,'friends_mvp',{operation:'friends'});check(friends.length===1&&friends[0].userId===B.id,'Unexpected friendship');
  });
  await step('xo-second-route-friend-decline',async()=>{
    const d=await rpc(a,'game_room',{p_action:'invite',p_game:'xo',p_peer:B.id,p_request:crypto.randomUUID()});
    check(d.roomId && d.inviteId && !d.code,'Invalid private invitation');
    scope.rooms.add(d.roomId);scope.invites.add(d.inviteId);
    const inbox=await rpc(b,'room_invites',{});
    check(inbox.some(r=>r.roomId===d.roomId),'Wrong recipient or invitation');
    const result=await rpc(b,'game_room',{p_action:'decline',p_game:'xo',p_room:d.roomId,p_request:crypto.randomUUID()});
    check(['expired','declined','cancelled'].includes(result.status),'Decline did not close invitation');
  });
  let sea;
  await step('battleship-invite-and-confirm',async()=>{
    await a.goto(ui+'/rooms-check.html');await a.waitForSelector('#controls:enabled');
    await a.selectOption('#game','battleship');await a.fill('#peer',B.id);
    await a.click('button[value=invite]');await a.waitForFunction(()=>Boolean(document.querySelector('#room')?.value));
    sea=await a.inputValue('#room');check(scope.rooms.has(sea),'Unrecognized new sea room');
    await b.goto(ui+'/rooms-check.html');await b.waitForSelector('#controls:enabled');await b.selectOption('#game','battleship');await b.fill('#room',sea);
    check((await get(a,'battleship',sea)).status==='waiting','Premature sea join');
    await b.click('button[value=accept]');await b.locator('#status').filter({hasText:'placing'}).waitFor();
    await Promise.all([a,b].map(p=>p.goto(ui+'/battleship.html?room='+sea)));
  });
  await step('battleship-complete-and-F5',async()=>{
    const fleet=async p=>p.locator('#own .ship').evaluateAll(xs=>xs.map(x=>Number(x.dataset.cell)));
    await a.click('#auto');await b.click('#auto');
    await Promise.all([a,b].map(p=>p.waitForFunction(()=>document.querySelectorAll('#own .ship').length===20)));
    const fleets=[await fleet(a),await fleet(b)];check(fleets.every(f=>f.length===20),'Incomplete own fleet');
    await a.click('#ready');await b.click('#ready');
    await Promise.all([a,b].map(p=>visible(p,'#target')));
    const seat=await rpc(a,'battleship',{p_action:'snapshot',p_room:sea});
    check([1,2].includes(seat.turn)&&[1,2].includes(seat.seat),'Turn missing');
    const turn=seat.turn===seat.seat?0:1;
    const [shooter,opponent]=turn===0?[a,b]:[b,a];
    // Both players consent; only the owning QA browser reads its own synthetic fleet.
    const targets=fleets[1-turn];
    check(await shooter.locator('#target .ship').count()===0,'Opponent board exposed');
    for(const [i,c] of targets.entries()){
      const sel='.square[data-cell="'+c+'"]';await shooter.click('#target '+sel);
      if(i===0){await opponent.reload();await visible(opponent,'#own '+sel+':is(.hit,.sunk)');}
      else if(i<19)await visible(shooter,'#target '+sel+':is(.hit,.sunk)');
    }
    await Promise.all([a,b].map(p=>visible(p,'#rematch')));
  });
  }
  if(!resume||resume==='sea-code')await step('battleship-second-route-code',async()=>{
    let previous;
    if(resume==='sea-code'){
      const candidates=(await rpc(a,'battleship',{p_action:'list'})).filter(x=>['waiting','placing','playing'].includes(x.status));
      check(candidates.length<=1,'Multiple synthetic matches; no side effects');
      if(candidates.length){
        const row=candidates[0];const ctl=await get(a,'battleship',row.id);
        check(ctl.game==='battleship'&&ctl.roomId===row.id,'Room identity mismatch');
        check(row.peer===B.id||(row.seat===1&&!row.peer&&row.status==='waiting'),'Unexpected peer');
        previous={...row,code:ctl.code};scope.rooms.add(row.id);if(ctl.code)scope.codes.add(ctl.code);
        console.log('READBACK authorized existing synthetic code match: '+row.status);
      }else{throw Error('No existing sea-code fixture; not opening an additional conflicting match');}
    }
    if(previous&&['placing','playing'].includes(previous.status)){
      const guest=await get(b,'battleship',previous.id);check(guest.roomId===previous.id&&guest.status===previous.status,'Guest does not occupy exact room');
      await a.goto(ui+'/battleship.html?room='+previous.id);await b.goto(ui+'/battleship.html?room='+previous.id);
    }else{
    await a.goto(ui+'/battleship.html'+(previous?'?room='+previous.id:''));if(!previous)await a.click('#seaCreateCode');
    await visible(a,'#seaCodeWait:not([hidden])');
    const code=(await a.textContent('#seaRoomCode')).trim();check(scope.codes.has(code),'Unexpected sea code');
    await b.goto(ui+'/battleship.html');await b.fill('#seaJoinCodeInput',code);await b.click('#seaJoinCodeBtn');
    }
    check(new URL(a.url()).searchParams.get('room')===new URL(b.url()).searchParams.get('room'),'Different sea games');
    // Leave only this QA fixture; never use an administrative delete.
    if(previous?.status!=='playing'){
      await visible(a,'#placement');await visible(b,'#placement');
      for(const p of [a,b]){
        // Existing fixture may already have one ready fleet after a previous timeout.
        await p.waitForSelector('#battleshipGame:not([aria-busy=true])');
        if(!await p.locator('#auto').isDisabled()){await p.click('#auto');await p.click('#ready:enabled');}
      }
    }
    await visible(b,'#target');await b.waitForSelector('#battleshipGame:not([aria-busy=true])');
    b.once('dialog',dialog=>dialog.accept());await b.click('#resign');
    await visible(a,'#newCodeRoom');
  });
  if(resume==='sea-code')return;
  let match;
  await step('chess-invite-and-explicit-confirm',async()=>{
    await a.goto(ui+'/chess.html');await a.selectOption('#chessPeer',B.id);
    const sent=a.waitForResponse(r=>r.url().endsWith('/rpc/chess_room')&&r.request().postDataJSON()?.p_action==='invite');
    await a.click('#chessFriend');const d=await (await sent).json();match=d.roomId;check(scope.rooms.has(match)&&d.inviteId,'Unknown chess room');
    await b.goto(ui+'/chess.html?room='+match+'&invite='+d.inviteId);await visible(b,'#chessConfirm');
    check((await get(a,'chess',match)).status==='waiting','Premature chess join');await b.click('#chessAccept');
    await a.locator('#chessGameStatus').filter({hasText:/White|бел/i}).waitFor();
  });
  await step('chess-mate-F5-and-private-realtime',async()=>{
    await sq(a,'f2','f3');await b.locator('#chessMoves').filter({hasText:'f3'}).waitFor();
    await b.reload();await b.locator('#chessMoves').filter({hasText:'f3'}).waitFor();
    await sq(b,'e7','e5');await a.locator('#chessMoves').filter({hasText:'e5'}).waitFor();
    await sq(a,'g2','g4');await b.locator('#chessMoves').filter({hasText:'g4'}).waitFor();
    await sq(b,'d8','h4');await a.locator('#chessGameStatus').filter({hasText:'0-1'}).waitFor();
    await b.reload();await b.locator('#chessGameStatus').filter({hasText:'1212'}).waitFor();
    check(signals(A.id)>0&&signals(B.id)>0,'No verified own-player Realtime event for both actors: polling alone is not a PASS');
  });
  await step('chess-second-route-code',async()=>{
    await a.goto(ui+'/chess.html');await a.click('#chessCreate');
    await a.locator('#chessGameStatus').filter({hasText:/\d{6}/}).waitFor();
    const code=(await a.textContent('#chessGameStatus')).match(/\d{6}/)[0];check(scope.codes.has(code),'Unexpected chess code');
    await b.goto(ui+'/chess.html');await b.fill('#chessCode',code);await b.click('#chessJoin');
    await b.locator('#chessGameStatus').filter({hasText:/you: Black/i}).waitFor();
    b.once('dialog',dialog=>dialog.accept());await b.click('#chessLeave');
    await a.locator('#chessGameStatus').filter({hasText:/1-0/}).waitFor();
  });
  if(!pixelOK)throw Error('Pixel independent gate incomplete');
}
