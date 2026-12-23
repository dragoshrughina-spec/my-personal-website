import { Chess } from './vendor/chess-1.4.0.mjs';
import {parseJoinHash, clearJoinHash, buildJoinUrl, copyRoomText, isRoomUuid,
  observeFriendsAuth, friendsRpc, callGameRoom, localizeRoomError} from './friend-session.js';
import { send } from './chess-transport.js';
import { socialText as t } from './social-locale.js';
const id=s=>document.getElementById(s), board=id('chessBoard'), status=id('chessGameStatus'), issue=id('chessIssue');
const glyph={w:{p:'♙',r:'♖',n:'♘',b:'♗',q:'♕',k:'♔'},b:{p:'♟',r:'♜',n:'♞',b:'♝',q:'♛',k:'♚'}};
const labels={p:t('пешка','pawn'),r:t('ладья','rook'),n:t('конь','knight'),b:t('слон','bishop'),q:t('ферзь','queen'),k:t('король','king')};
let client,requestToConfirm=null,initializing=Boolean(send);
const promotionField=id('chessPromotionField'),promotion=id('chessPromotion');
let promotionPawn=null;
// Keyboard entry: Tab from the chooser goes straight to a legal destination.
// No preference change, focus event or keyboard navigation commits a move.
promotion.addEventListener('keydown',e=>{
  if(e.key==='Tab'&&!e.shiftKey&&!promotionField.hidden){
    const target=board.querySelector('button.move');
    if(target){e.preventDefault();target.focus();}
  }
});
let practice=new Chess(), game=practice, room=null, rating, selected=null, busy=false, pending=null, received=0;
const live=()=>room?.status==='playing';
const active=()=>live()||room?.status==='waiting';
const color=c=>c==='w'?t('Белые','White'):t('Чёрные','Black');
const messages={mate:t('мат','checkmate'),draw:t('ничья','draw'),time:t('время истекло','time expired'),resignation:t('сдача','resignation')};
function clocks(c){const ms=room.clock[c]-(live()&&room.turn===c?Math.max(0,performance.now()-received):0);const s=Math.ceil(Math.max(0,ms)/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
function announce(){
  const turn=t('Ход: ','To move: ')+color(game.turn()), check=game.isCheck()?t(' · шах',' · check'):'';
  if(!room)status.textContent=game.isCheckmate()?t('Мат. Победитель: ','Checkmate. Winner: ')+color(game.turn()==='w'?'b':'w'):game.isDraw()?t('Ничья','Draw'):turn+check;
  else if(room.status==='waiting'&&room.via==='friend')status.textContent=t('Приглашение отправлено. Ждём друга.','Invitation sent. Waiting for your friend.');
  else if(room.status==='declined')status.textContent=t('Друг отклонил приглашение.','Invitation declined.');
  else if(room.status==='waiting')status.textContent=t('Код комнаты: ','Room code: ')+room.code+t(' · ждём соперника',' · waiting for opponent');
  else if(live())status.textContent=turn+check+' · '+t('вы: ','you: ')+color(room.seat)+' · '+clocks('w')+' / '+clocks('b');
  else if(room.status==='done')status.textContent=room.result+' · '+messages[room.reason]+' · '+t('ваш рейтинг: ','your rating: ')+room.rating;
  else status.textContent=t('Комната закрыта.','Room closed.');
}
function draw(focus=null){
  if(document.activeElement?.classList.contains('chess-square'))focus??=document.activeElement.dataset.square;
  board.replaceChildren();
  const squares=game.board().flatMap((row,i)=>row.map((p,j)=>({p,j,i,s:'abcdefgh'[j]+(8-i)})));
  if(room?.seat==='b')squares.reverse();
  const legal=selected?game.moves({square:selected,verbose:true}):[];
  const optsPawn=legal.some(m=>m.promotion)?selected:null;
  if(optsPawn!==promotionPawn)promotion.value='q';
  promotionPawn=optsPawn;promotionField.hidden=!optsPawn;promotion.disabled=!optsPawn;
  const options=legal.map(m=>m.to);
  for(const {p,i,j,s} of squares){
    const b=document.createElement('button');b.type='button';b.className='chess-square '+((i+j)%2?'chess-dark':'chess-light')+(options.includes(s)?' move':'');
    b.dataset.square=s;b.setAttribute('aria-pressed',String(s===selected));b.setAttribute('aria-label',s+' '+(p?color(p.color)+' '+labels[p.type]:t('пусто','empty')));
    if(p)b.append(glyph[p.color][p.type]+'\uFE0E');const coord=document.createElement('small');coord.textContent=s;b.append(coord);
    b.onclick=e=>pick(s,e.detail===0);board.append(b);
  }
  if(focus)board.querySelector('[data-square="'+focus+'"]')?.focus({preventScroll:true});
  const h=room?room.moves:practice.history();id('chessMoves').textContent=h.map((m,i)=>(i%2?'':(i/2+1)+'. ')+m).join(' ');
  id('chessReset').hidden=!!active();id('chessLeave').hidden=!active();
  id('chessLeave').textContent=live()?t('Сдаться','Resign'):t('Закрыть комнату','Cancel room');
  id('chessLobby').hidden=!send||active()||!!requestToConfirm||initializing;
  id('chessCopy').hidden=!send||!room?.code||room.status!=='waiting';
  id('chessConfirm').hidden=!requestToConfirm;
  if(requestToConfirm){
    const friend=requestToConfirm.via==='friend';
    id('chessPrompt').textContent=friend
      ? t('Приглашение на партию · ','Invitation to play · ')+requestToConfirm.control
      : t('Войти в шахматную комнату по ссылке?', 'Join the linked chess room?');
    id('chessAccept').textContent=friend?t('Принять','Accept'):t('Войти','Confirm join');
    id('chessDecline').textContent=friend?t('Отклонить','Decline'):t('Закрыть','Close');
  }
  id('chessFriend').disabled=busy||!id('chessPeer').value;
  id('chessAccept').disabled=id('chessDecline').disabled=busy;
  id('chessMode').textContent=send?t('Мой рейтинг на тестовом стенде: ','My preview rating: ')+(rating===undefined?'—':rating??t('Нет партий','Unrated'))+(!room?t('. Сейчас тренировка на одном устройстве.','. Practicing on one device.'):''):t('Тренировка вдвоём на одном устройстве. Без регистрации и без рейтинга.','Two-player practice on one device. No registration or rating.');
  for(const el of [id('chessCreate'),id('chessJoin'),id('chessLeave')])el.disabled=busy;
  announce();
}
function load(data){
  if(room&&data.id===room.id&&data.revision<room.revision)return;
  if(!room||room.id!==data.id||room.revision!==data.revision)selected=null;
  if(send && location.search!=='?room='+data.id)history.replaceState(null,'',location.pathname+'?room='+data.id);
  room=data;rating=data.rated?data.rating:null;received=performance.now();game=new Chess(data.fen);draw();
}
async function watch(){
  pending?.abort();const ctrl=new AbortController();pending=ctrl;
  while(active()&&!ctrl.signal.aborted){
    try{const v=await send({action:'wait',room:room.id,revision:room.revision},ctrl.signal);if(ctrl.signal.aborted)return;load(v);issue.textContent='';}
    catch(error){
      if(ctrl.signal.aborted)return;
      if([400,401,403].includes(error.status)){
        room=null;game=practice;selected=null;
        history.replaceState(null,'',location.pathname);
        issue.textContent=t('Комната недоступна.', 'Room unavailable.');
        draw();return;
      }
      issue.textContent=t('Соединение прервано. Переподключаемся…','Connection lost. Reconnecting…');
      await new Promise(r=>setTimeout(r,2500));
    }
  }
}
async function act(d){
  if(busy)return;busy=true;issue.textContent='';draw();
  try{const v=await send(d);load(v);void watch();}
  catch{issue.textContent=t('Не удалось выполнить действие. Проверь код, очередь хода или состояние комнаты.','Action failed. Check the code, turn or room status.');
    if(room)try{load(await send({action:'snapshot',room:room.id}));}catch{/* next wait handles reconnect */}
  }finally{busy=false;draw();}
}
function pick(s,keyboard=false){
  if(busy||(room&&(!live()||room.seat!==game.turn()))||(!room&&game.isGameOver()))return;
  const p=game.get(s);if(s===selected){selected=null;draw(s);return;}
  if(p&&p.color===game.turn()){selected=s;draw(s);if(keyboard&&promotionPawn)promotion.focus();return;}
  if(!selected)return;
  const candidates=game.moves({square:selected,verbose:true}).filter(m=>m.to===s);
  if(!candidates.length)return;
  const move={from:selected,to:s};
  if(candidates.some(m=>m.promotion))move.promotion=promotion.value;
  selected=null;
  if(room)void act({action:'move',room:room.id,revision:room.revision,...move});
  else {practice.move(move);draw(s);}
}
// Admission always resolves the exact ticket before loading the native snapshot.
const admission=params=>callGameRoom(client,{game:'chess',...params},AbortSignal.timeout(12000));
async function enter(params){
  if(busy || !client)return;
  busy=true;issue.textContent='';draw();
  try{
    const request=crypto.randomUUID();
    let result=await admission({...params,request});
    if(!result.ok && result.code==='UNAVAILABLE')result=await admission({...params,request});
    if(!result.ok && params.action==='cancel' && result.code==='ROUND_CLOSED')
      result=await admission({action:'get',room:params.room});
    if(!result.ok){
      if(requestToConfirm && ['NOT_FOUND','ROUND_CLOSED','CODE_UNAVAILABLE'].includes(result.code)){
        requestToConfirm=null;
        history.replaceState(null,'',location.pathname);
      }
      issue.textContent=localizeRoomError(result.code,t);
      return;
    }
    const ticket=result.data;
    requestToConfirm=null;
    id('chessCode').value='';
    if(ticket.status==='declined'){
      history.replaceState(null,'',location.pathname);
      issue.textContent=t('Приглашение отклонено.', 'Invitation declined.');
      return;
    }
    const snapshot=await send({action:'snapshot',room:ticket.roomId});
    if(snapshot.id!==ticket.roomId)throw Error('unavailable');
    load(snapshot);void watch();
  }catch{issue.textContent=t('Комната недоступна. Обнови страницу.', 'Room unavailable. Reload the page.');}
  finally{busy=false;draw();}
}
id('chessLeave').onclick=()=>{
  if(!room)return;
  if(!live())void enter({action:'cancel',room:room.id});
  else if(confirm(t('Сдаться в этой партии?','Resign this game?')))void act({action:'resign',room:room.id,revision:room.revision});
};
id('chessCreate').onclick=()=>void enter({action:'create',control:id('chessControl').value});
id('chessFriend').onclick=()=>void enter({action:'invite',peer:id('chessPeer').value,control:id('chessControl').value});
id('chessJoin').onclick=()=>void enter({action:'join',code:id('chessCode').value.trim()});
id('chessAccept').onclick=()=>{
  const link=requestToConfirm;
  if(link)void enter(link.via==='friend'?{action:'accept',room:link.roomId}:{action:'join',room:link.roomId,code:link.code});
};
id('chessDecline').onclick=()=>{
  if(requestToConfirm?.via==='friend')void enter({action:'decline',room:requestToConfirm.roomId});
  else {requestToConfirm=null;issue.textContent='';draw();}
};
id('chessCopy').onclick=async()=>{
  if(room?.code && await copyRoomText(buildJoinUrl('chess',room.id,room.code),t))
    issue.textContent=t('Ссылка скопирована.', 'Link copied.');
};
id('chessReset').onclick=()=>{if(practice.history().length&&!confirm(t('Начать тренировку заново?','Start a new practice game?')))return;pending?.abort();if(send)history.replaceState(null,'',location.pathname);room=null;practice=new Chess();game=practice;selected=null;draw();};
id('chessPgn').onclick=()=>{
  if(!room)practice.setHeader('Result',practice.isCheckmate()?(practice.turn()==='w'?'0-1':'1-0'):practice.isDraw()?'1/2-1/2':'*');
  const url=URL.createObjectURL(new Blob([room?room.pgn:practice.pgn()],{type:'application/x-chess-pgn'}));const a=document.createElement('a');
  a.href=url;a.download='dragosvsegda-chess.pgn';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
window.addEventListener('pagehide',()=>pending?.abort());
setInterval(()=>{if(live()&&!document.hidden)announce();},1000);
draw();
function linkFromHash(){
  const link=parseJoinHash(location.hash);
  if(!link)return null;
  clearJoinHash();
  if(!link.ok||link.game!=='chess')throw Error('invalid link');
  return link;
}
async function startOnline(){
  let link;
  try{link=linkFromHash();}catch{link={ok:false};}
  ({client}=await import('./community-session.js'));
  await new Promise(resolve=>observeFriendsAuth(client,resolve));
  const actor=(await client.auth.getSession()).data.session.user.id;
  const resumed=client.takeLoginJoin?.('chess',actor);
  const friends=await friendsRpc(client,'friends_mvp',{operation:'friends'});
  const select=id('chessPeer');
  for(const peer of friends.data||[])select.add(new Option('@'+peer.username,peer.userId));
  if(!select.length)select.add(new Option(t('Нет друзей','No friends yet'),''));
  if(link && !link.ok)throw Error('invalid link');
  const query=new URLSearchParams(location.search);
  if(link||resumed||query.has('invite')||query.has('room')){
    const result=await friendsRpc(client,'native_chess_rating',{});
    rating=result.data?.rating;
  }
  if(link||resumed){
    if(location.search)throw Error('conflicting destinations');
    requestToConfirm=link||resumed;
    return;
  }
  if(query.has('room')||query.has('invite')){
    const target=query.get('room');
    if(!isRoomUuid(target))throw Error('invalid room');
    const {ok,data}=await admission({action:'get',room:target});
    if(!ok || data.roomId!==target || (query.has('invite')&&query.get('invite')!==data.inviteId))throw Error('unavailable');
    if(data.via==='friend' && data.status==='waiting' && data.seat===2){requestToConfirm=data;return;}
    if(data.status==='declined' && data.seat===2)throw Error('closed');
    load(await send({action:'snapshot',room:target}));void watch();
    return;
  }
  const me=await send({action:'me'});
  rating=me.rated?me.rating:null;
  if(me.room){load(me.room);void watch();}
}
if(send){
  window.addEventListener('hashchange',()=>{
    try{
      const link=linkFromHash();
      if(!link)return;
      if(initializing||busy||active()||requestToConfirm)throw Error('busy');
      history.replaceState(null,'',location.pathname);
      requestToConfirm=link;draw();
    }catch{issue.textContent=t('Нельзя открыть эту ссылку.', 'Cannot open this link.');}
  });
  try{await startOnline();}
  catch{issue.textContent=t('Комната или подключение недоступны. Тренировка работает.','Room or connection unavailable. Practice still works.');}
  finally{initializing=false;draw();}
}
