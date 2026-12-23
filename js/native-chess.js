import { Chess } from './vendor/chess-1.4.0.mjs';
import {parseJoinHash, clearJoinHash, buildJoinUrl, copyRoomText, isRoomUuid,
  observeFriendsAuth, friendsRpc, callGameRoom, localizeRoomError} from './friend-session.js';
import { send } from './chess-transport.js';
import { socialText as t } from './social-locale.js';
const id=s=>document.getElementById(s), board=id('chessBoard'), status=id('chessGameStatus'), issue=id('chessIssue');
// Original six vector silhouettes for DRAGOSVSEGDA (not a chess font or external artwork).
// All paths are local constants. Colours follow the player, never the system emoji font.
// Obtain the browser's SVG namespace from an inert inline SVG. This keeps the
// offline-preview asset scanner strict: this module contains no network URLs.
const svgTemplate=document.createElement('template');
svgTemplate.innerHTML='<svg></svg>';
const svgNS=svgTemplate.content.firstElementChild.namespaceURI;
const shapes={
 p:['M17 46c1-4 5-6 7-10l2-6c-4-2-6-5-6-9a8 8 0 0 1 16 0c0 4-2 7-6 9l2 6c2 4 6 6 7 10Z','M22 33h12'],
 r:['M17 43l3-21-5-3V9h6v5h5V9h5v5h5V9h6v10l-6 3 3 21Z','M20 23h16M21 39h14'],
 n:['M16 44c5-3 6-8 7-15l-6 4-6-3 3-8 9-9 1-7 6 5 4-5 1 8c9 6 11 18 6 30Z','M17 26l3-2m2-4 2-1m12 0c4 7 4 14 1 19'],
 b:['M17 44c5-4 7-9 7-13-5-2-7-5-7-9 0-6 6-12 11-16 5 4 11 10 11 16 0 4-2 7-7 9 0 4 2 9 7 13Z','M29 14l-5 9m-3 10h14'],
 q:['M18 41l-6-21 11 9 5-17 6 17 10-9-6 21Z','M19 37h18M21 31h14'],
 k:['M18 43l3-11c-5-2-7-5-7-9 0-5 4-8 8-6l6 4 6-4c4-2 8 1 8 6 0 4-2 7-7 9l3 11Z','M28 7v12m-5-7h10m-13 21h16']
};
function sv(tag,attrs){const el=document.createElementNS(svgNS,tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el;}
function chessPiece(piece){
 const svg=sv('svg',{viewBox:'0 0 56 56',class:'board-piece piece-'+piece.color,'aria-hidden':'true',focusable:'false'}), [shape,detail]=shapes[piece.type];
 svg.append(sv('path',{d:shape,class:'piece-body'}));
 if(piece.type==='q')for(const [cx,cy] of [[11,18],[28,11],[45,18]])svg.append(sv('circle',{cx,cy,r:'2.7',class:'piece-body'}));
 svg.append(sv('path',{d:detail,class:'piece-line'}),sv('path',{d:'M17 42h22l-1 4H18z M17 46h22l4 5H13z',class:'piece-body'}));
 return svg;
}
const edgeLabel=(kind,value)=>{const el=document.createElement('small');el.className='edge-'+kind;el.setAttribute('aria-hidden','true');el.textContent=value;return el;};
let lastMove=null;
let issueLabels;
function setIssue(format){issueLabels=[format(ru=>ru),format((_,en)=>en)];issue.textContent=t(...issueLabels);}
const labels=()=>({p:t('пешка','pawn'),r:t('ладья','rook'),n:t('конь','knight'),b:t('слон','bishop'),q:t('ферзь','queen'),k:t('король','king')});
let client,signedIn=false,requestToConfirm=null,initializing=Boolean(send);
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
const messages=()=>({mate:t('мат','checkmate'),draw:t('ничья','draw'),time:t('время истекло','time expired'),resignation:t('сдача','resignation'),agreement:t('ничья по соглашению','draw by agreement')});
function clocks(c){const ms=room.clock[c]-(live()&&room.turn===c?Math.max(0,performance.now()-received):0);const s=Math.ceil(Math.max(0,ms)/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
function showClock(c){
 const el=id(c==='w'?'chessClockWhite':'chessClockBlack'),row=id('chessClocks');if(!row||!el)return;
 row.hidden=!room?.clock; if(row.hidden)return;
 const text=clocks(c);if(el.textContent!==text)el.textContent=text;
 el.parentElement.classList.toggle('clock-running',live()&&room.turn===c);
}
function announce(){
  showClock('w');showClock('b');
  const turn=t('Ход: ','To move: ')+color(game.turn()), check=game.isCheck()?t(' · шах',' · check'):'';
  if(!room)status.textContent=game.isCheckmate()?t('Мат. Победитель: ','Checkmate. Winner: ')+color(game.turn()==='w'?'b':'w'):game.isDraw()?t('Ничья','Draw'):turn+check;
  else if(room.status==='waiting'&&room.via==='friend')status.textContent=t('Приглашение отправлено. Ждём друга.','Invitation sent. Waiting for your friend.');
  else if(room.status==='declined')status.textContent=t('Друг отклонил приглашение.','Invitation declined.');
  else if(room.status==='waiting')status.textContent=t('Код комнаты: ','Room code: ')+room.code+t(' · ждём соперника',' · waiting for opponent');
  else if(live()){const next=turn+check+' · '+t('вы: ','you: ')+color(room.seat);if(status.textContent!==next)status.textContent=next;}
  else if(room.status==='done')status.textContent=room.result+' · '+(messages()[room.reason]||t('партия завершена','game over'))+' · '+t('ваш рейтинг: ','your rating: ')+room.rating;
  else status.textContent=t('Комната закрыта.','Room closed.');
}
function draw(focus=null){
  // A new position or a pending server action invalidates an unfinished gesture.
  if(gesture){suppressClick=true;clearPointer();}
  if(chooser){chooser.close();chooser.remove();chooser=null;}
  if(document.activeElement?.classList.contains('chess-square'))focus??=document.activeElement.dataset.square;
  board.replaceChildren();
  const squares=game.board().flatMap((row,i)=>row.map((p,j)=>({p,j,i,s:'abcdefgh'[j]+(8-i)})));
  if(room?.seat==='b')squares.reverse();
  const movable=canMove();
  const legal=selected?game.moves({square:selected,verbose:true}):[];
  const optsPawn=legal.some(m=>m.promotion)?selected:null;
  if(optsPawn!==promotionPawn)promotion.value='q';
  promotionPawn=optsPawn;promotionField.hidden=!optsPawn;promotion.disabled=!optsPawn;
  const options=new Set(legal.map(m=>m.to)), flipped=room?.seat==='b', check=game.isCheck();
  board.setAttribute('aria-label',t('Шахматная доска','Chessboard'));
  for(const {p,i,j,s} of squares){
    const b=document.createElement('button');b.type='button';b.className='chess-square '+((i+j)%2?'chess-dark':'chess-light')+(options.has(s)?' move':'')+(options.has(s)&&p?' can-capture':'')+(s===lastMove?.from||s===lastMove?.to?' last-move':'')+(check&&p?.type==='k'&&p.color===game.turn()?' checked-king':'');
    b.dataset.square=s;b.setAttribute('aria-pressed',String(s===selected));b.setAttribute('aria-label',s+' '+(p?color(p.color)+' '+labels()[p.type]:t('пусто','empty')));
    if(p){
      b.append(chessPiece(p));
      if(p.color===game.turn() && movable)b.classList.add('draggable-piece');
    }
    if(j===(flipped?7:0))b.append(edgeLabel('rank',s[1]));
    if(i===(flipped?0:7))b.append(edgeLabel('file',s[0]));
    b.onclick=e=>pick(s,e.detail===0);board.append(b);
  }
  if(focus)board.querySelector('[data-square="'+focus+'"]')?.focus({preventScroll:true});
  const h=room?room.moves:practice.history();id('chessMoves').textContent=h.map((m,i)=>(i%2?'':(i/2+1)+'. ')+m).join(' ');
  id('chessReset').hidden=!!active();id('chessLeave').hidden=!active();
  id('chessLeave').textContent=live()?t('Сдаться','Resign'):t('Закрыть комнату','Cancel room');
  id('chessLobby').hidden=!send||!signedIn||active()||!!requestToConfirm||initializing;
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
  id('chessMode').textContent=send&&signedIn?t('Мой рейтинг на тестовом стенде: ','My preview rating: ')+(rating===undefined?'—':rating??t('Нет партий','Unrated'))+(!room?t('. Сейчас тренировка на одном устройстве.','. Practicing on one device.'):''):t('Тренировка вдвоём на одном устройстве. Без регистрации и без рейтинга.','Two-player practice on one device. No registration or rating.');
  for(const el of [id('chessCreate'),id('chessJoin'),id('chessLeave')])el.disabled=busy;
  const can=live()&&typeof room?.canOfferDraw==='boolean';
  const own=can&&room.drawOffer===room.seat, other=can&&room.drawOffer&&room.drawOffer!==room.seat;
  id('chessDraw').hidden=!can||(!own&&!other&&!room.canOfferDraw);
  id('chessDrawNotice').hidden=!own&&!other;
  id('chessDrawNotice').textContent=own?t('Ты предложил ничью.','You offered a draw.'):other?t('Соперник предлагает ничью.','Your opponent offers a draw.'):'';
  id('chessOfferDraw').hidden=!can||!room.canOfferDraw||!!room.drawOffer;
  id('chessAcceptDraw').hidden=id('chessDeclineDraw').hidden=!other;
  for(const el of [id('chessOfferDraw'),id('chessAcceptDraw'),id('chessDeclineDraw')])el.disabled=busy;
  announce();
}
function load(data){
  if(room&&data.id===room.id&&data.revision<room.revision)return;
  if(!room||room.id!==data.id||room.revision!==data.revision)selected=null;
  if(send && location.search!=='?room='+data.id)history.replaceState(null,'',location.pathname+'?room='+data.id);
  if(!room || room.id!==data.id || data.pgn!==room.pgn){
    lastMove=null;
    if(data.moves?.length&&data.pgn)try{const replay=new Chess();replay.loadPgn(data.pgn);lastMove=replay.history({verbose:true}).at(-1);}catch{/* optional history highlight only */}
  }
  const samePosition=room && data.id===room.id && data.revision===room.revision &&
    data.seat===room.seat && data.status===room.status && data.fen===room.fen;
  room=data;rating=data.rated?data.rating:null;received=performance.now();
  if(samePosition && (gesture||chooser)){announce();return;}
  game=new Chess(data.fen);draw();
}
async function watch(){
  pending?.abort();const ctrl=new AbortController();pending=ctrl;
  while(active()&&!ctrl.signal.aborted){
    try{const v=await send({action:'wait',room:room.id,revision:room.revision},ctrl.signal);if(ctrl.signal.aborted)return;load(v);setIssue(tr=>'');}
    catch(error){
      if(ctrl.signal.aborted)return;
      if([400,401,403].includes(error.status)){
        room=null;lastMove=practice.history({verbose:true}).at(-1)||null;game=practice;selected=null;
        history.replaceState(null,'',location.pathname);
        setIssue(tr=>tr('Комната недоступна.', 'Room unavailable.'));
        draw();return;
      }
      setIssue(tr=>tr('Соединение прервано. Переподключаемся…','Connection lost. Reconnecting…'));
      await new Promise(r=>setTimeout(r,2500));
    }
  }
}
async function act(d){
  if(busy)return;busy=true;setIssue(tr=>'');draw();
  try{const v=await send(d);load(v);void watch();}
  catch{setIssue(tr=>tr('Не удалось выполнить действие. Проверь код, очередь хода или состояние комнаты.','Action failed. Check the code, turn or room status.'));
    if(room)try{load(await send({action:'snapshot',room:room.id}));}catch{/* next wait handles reconnect */}
  }finally{busy=false;draw();}
}
// Capture on the button so mouse clicks and keyboard activation stay native.
let gesture=null, chooser=null, suppressClick=false;
function canMove(){
  return !busy && (room ? live() && room.seat===game.turn() : !game.isGameOver());
}
function clearPointer(){
  const g=gesture;
  if(!g)return;
  gesture=null;
  if(g.source.hasPointerCapture(g.id))g.source.releasePointerCapture(g.id);
  if(g.dragging){
    board.classList.remove('dragging');
    g.source.classList.remove('drag-source');
    g.icon.style.removeProperty('transform');
    g.hover?.classList.remove('drop-target');
  }
}
function cancelDrag(){
  if(!gesture)return;
  suppressClick=true;
  const redraw=gesture.dragging;
  clearPointer();
  if(redraw){selected=null;draw();}
}
function choosePromotion(from,to){
  // A drag has no pause between selection and drop. Commit only after a choice.
  const dialog=document.createElement('dialog');
  chooser=dialog;
  dialog.id='chessDropPromotion';
  const title=document.createElement('strong');
  title.textContent=t('Превратить пешку в','Promote pawn to');
  dialog.setAttribute('aria-label',title.textContent);
  dialog.append(title);
  const finish=type=>{
    if(chooser!==dialog)return;
    chooser=null;dialog.close();dialog.remove();
    if(!type){board.querySelector('[data-square="'+from+'"]')?.focus({preventScroll:true});return;}
    selected=from;promotion.value=type;pick(to);
  };
  for(const {value} of promotion.options){
    const button=document.createElement('button');
    button.type='button';button.value=value;
    button.append(chessPiece({type:value,color:game.turn()}),labels()[value]);
    button.onclick=()=>finish(value);
    dialog.append(button);
  }
  const cancel=document.createElement('button');
  cancel.type='button';cancel.textContent=t('Отмена','Cancel');cancel.onclick=()=>finish();
  dialog.append(cancel);
  // A quick touch after the pawn drag can also arrive without a click.
  // Activate on release over the same button only. finish() is single-use.
  let pressed;
  dialog.onpointerdown=e=>{
    if(e.isPrimary && e.pointerType==='touch')pressed=e.target.closest('button');
  };
  dialog.onpointerup=e=>{
    if(!e.isPrimary || e.pointerType!=='touch')return;
    const button=pressed;
    pressed=null;
    if(button && button.contains(document.elementFromPoint(e.clientX,e.clientY)))button.click();
  };
  dialog.onpointercancel=()=>{pressed=null;};
  dialog.oncancel=e=>{e.preventDefault();finish();};
  id('nativeChess').append(dialog);dialog.showModal();
}
board.addEventListener('pointerdown',e=>{
  if(gesture || !e.isPrimary || e.button!==0)return;
  suppressClick=false;
  const source=e.target.closest('.chess-square');
  if(!source || !canMove())return;
  const from=source.dataset.square;
  if(game.get(from)?.color!==game.turn())return;
  source.setPointerCapture(e.pointerId);
  gesture={source,from,id:e.pointerId,x:e.clientX,y:e.clientY,icon:source.querySelector('svg')};
});
board.addEventListener('click',e=>{
  if(suppressClick && e.detail!==0){e.preventDefault();e.stopPropagation();}
},true);
function track(e){
  const g=gesture;
  if(!g || g.id!==e.pointerId)return;
  if(!g.dragging){
    if(Math.hypot(e.clientX-g.x,e.clientY-g.y)<6)return;
    g.dragging=true;suppressClick=true;
    g.moves=game.moves({square:g.from,verbose:true});
    const destinations=new Set(g.moves.map(m=>m.to));
    for(const cell of board.children){
      const legal=destinations.has(cell.dataset.square);
      cell.classList.toggle('move',legal);
      cell.classList.toggle('can-capture',legal && !!cell.querySelector('svg'));
      cell.setAttribute('aria-pressed',String(cell===g.source));
    }
    board.classList.add('dragging');
    g.source.classList.add('drag-source');
  }
  const box=g.source.getBoundingClientRect();
  const x=e.clientX-box.left-box.width/2,y=e.clientY-box.top-box.height/2;
  g.icon.style.transform='translate('+x+'px,'+y+'px)';
  const hit=document.elementFromPoint(e.clientX,e.clientY)?.closest('.chess-square.move');
  if(g.hover!==hit){
    g.hover?.classList.remove('drop-target');
    g.hover=hit && board.contains(hit)?hit:null;
    g.hover?.classList.add('drop-target');
  }
}
board.addEventListener('pointermove',track);
board.addEventListener('pointerup',e=>{
  const g=gesture;
  if(!g||g.id!==e.pointerId)return;
  track(e);
  const to=g.hover?.dataset.square;
  clearPointer();
  if(!g.dragging){
    // Mobile browsers may omit the compatibility click just after a drag.
    // Resolve a tap once, and ignore any following pointer-generated click.
    if(e.pointerType==='touch'){suppressClick=true;pick(g.from);}
    return;
  }
  const move=g.moves.find(m=>m.to===to);
  selected=null;
  if(!move||!canMove()){draw();return;}
  if(move.promotion){draw();choosePromotion(g.from,to);return;}
  selected=g.from;pick(to);
});
for(const name of ['pointercancel','lostpointercapture']){
  board.addEventListener(name,e=>{if(gesture?.id===e.pointerId)cancelDrag();});
}
board.addEventListener('contextmenu',e=>{if(gesture)e.preventDefault();});
window.addEventListener('blur',cancelDrag);
window.addEventListener('pagehide',cancelDrag);
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelDrag();});
document.addEventListener('keydown',e=>{
  if(gesture && e.key==='Escape'){e.preventDefault();cancelDrag();}
},true);

function pick(s,keyboard=false){
  if(!canMove())return;
  const p=game.get(s);if(s===selected){selected=null;draw(s);return;}
  if(p&&p.color===game.turn()){selected=s;draw(s);if(keyboard&&promotionPawn)promotion.focus();return;}
  if(!selected)return;
  const candidates=game.moves({square:selected,verbose:true}).filter(m=>m.to===s);
  if(!candidates.length)return;
  const move={from:selected,to:s};
  if(candidates.some(m=>m.promotion))move.promotion=promotion.value;
  selected=null;
  if(room)void act({action:'move',room:room.id,revision:room.revision,...move});
  else {lastMove=practice.move(move);draw(s);}
}
// Admission always resolves the exact ticket before loading the native snapshot.
const admission=params=>callGameRoom(client,{game:'chess',...params},AbortSignal.timeout(12000));
async function enter(params){
  if(busy || !client)return;
  busy=true;setIssue(tr=>'');draw();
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
      setIssue(tr=>localizeRoomError(result.code,tr));
      return;
    }
    const ticket=result.data;
    requestToConfirm=null;
    id('chessCode').value='';
    if(ticket.status==='declined'){
      history.replaceState(null,'',location.pathname);
      setIssue(tr=>tr('Приглашение отклонено.', 'Invitation declined.'));
      return;
    }
    const snapshot=await send({action:'snapshot',room:ticket.roomId});
    if(snapshot.id!==ticket.roomId)throw Error('unavailable');
    load(snapshot);void watch();
  }catch{setIssue(tr=>tr('Комната недоступна. Обнови страницу.', 'Room unavailable. Reload the page.'));}
  finally{busy=false;draw();}
}
for(const [name,action] of [['chessOfferDraw','offer_draw'],['chessAcceptDraw','accept_draw'],['chessDeclineDraw','decline_draw']]){
  id(name).onclick=()=>{
    if(!live()||busy||typeof room.canOfferDraw!=='boolean')return;
    if(action==='offer_draw'?!room.canOfferDraw||room.drawOffer:!room.drawOffer||room.drawOffer===room.seat)return;
    void act({action,room:room.id,revision:room.revision});
  };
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
  else {requestToConfirm=null;setIssue(tr=>'');draw();}
};
id('chessCopy').onclick=async()=>{
  if(room?.code && await copyRoomText(buildJoinUrl('chess',room.id,room.code),t))
    setIssue(tr=>tr('Ссылка скопирована.', 'Link copied.'));
};
id('chessReset').onclick=()=>{if(practice.history().length&&!confirm(t('Начать тренировку заново?','Start a new practice game?')))return;pending?.abort();if(send)history.replaceState(null,'',location.pathname);room=null;lastMove=null;practice=new Chess();game=practice;selected=null;draw();};
id('chessPgn').onclick=()=>{
  if(!room)practice.setHeader('Result',practice.isCheckmate()?(practice.turn()==='w'?'0-1':'1-0'):practice.isDraw()?'1/2-1/2':'*');
  const url=URL.createObjectURL(new Blob([room?room.pgn:practice.pgn()],{type:'application/x-chess-pgn'}));const a=document.createElement('a');
  a.href=url;a.download='dragosvsegda-chess.pgn';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
window.addEventListener('pagehide',()=>pending?.abort());
setInterval(()=>{if(live()&&!document.hidden)announce();},1000);
function language(){
  if(issueLabels)issue.textContent=t(...issueLabels);
  id('nativeChess').lang=t('ru','en');
  // A settings change is not a move: preserve the active promotion choice and drag.
  if(chooser){
    const heading=t('Превратить пешку в','Promote pawn to');chooser.querySelector('strong').textContent=heading;chooser.setAttribute('aria-label',heading);
    for(const b of chooser.querySelectorAll('button')){if(b.value)b.lastChild.nodeValue=labels()[b.value];else b.textContent=t('Отмена','Cancel');}
  }
  if(chooser||gesture){announce();return;}
  draw();
}
window.addEventListener('dsv:languagechange',language);
language();
function linkFromHash(){
  const link=parseJoinHash(location.hash);
  if(!link)return null;
  clearJoinHash();
  if(!link.ok||link.game!=='chess')throw Error('invalid link');
  return link;
}
async function startOnline(){
  let link;
  ({client}=await import('./community-session.js'));
  await new Promise(resolve=>observeFriendsAuth(client,resolve));
  const actor=(await client.auth.getSession()).data.session?.user?.id;
  if(!actor)return; // Practice remains available; do not consume a guest invitation.
  signedIn=true;
  const query=new URLSearchParams(location.search),direct=query.has('room')||query.has('invite');
  if(direct && (location.hash || query.getAll('room').length!==1 || query.getAll('invite').length>1 ||
    [...query.keys()].some(k=>!['room','invite'].includes(k)) || !isRoomUuid(query.get('room')) ||
    (query.has('invite')&&!isRoomUuid(query.get('invite')))))throw Error('invalid private destination');
  try{link=linkFromHash();}catch{link={ok:false};}
  const resumed=client.takeLoginJoin?.('chess',actor);
  const friends=await friendsRpc(client,'friends_mvp',{operation:'friends'});
  const select=id('chessPeer');
  for(const peer of friends.data||[])select.add(new Option('@'+peer.username,peer.userId));
  if(!select.length)select.add(new Option(t('Нет друзей','No friends yet'),''));
  if(link && !link.ok)throw Error('invalid link');
  if(link||resumed||direct){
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
    if(!ok || data.roomId!==target || (query.has('invite')&&(data.via!=='friend'||query.get('invite')!==data.inviteId)))throw Error('unavailable');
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
    }catch{setIssue(tr=>tr('Нельзя открыть эту ссылку.', 'Cannot open this link.'));}
  });
  try{await startOnline();}
  catch{setIssue(tr=>tr('Комната или подключение недоступны. Тренировка работает.','Room or connection unavailable. Practice still works.'));}
  finally{initializing=false;draw();}
}
