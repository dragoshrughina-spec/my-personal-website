import { Chess } from './vendor/chess-1.4.0.mjs';
import { send } from './chess-transport.js';
import { socialText as t } from './social-locale.js';
const id=s=>document.getElementById(s), board=id('chessBoard'), status=id('chessGameStatus'), issue=id('chessIssue');
const glyph={w:{p:'♙',r:'♖',n:'♘',b:'♗',q:'♕',k:'♔'},b:{p:'♟',r:'♜',n:'♞',b:'♝',q:'♛',k:'♚'}};
const labels={p:t('пешка','pawn'),r:t('ладья','rook'),n:t('конь','knight'),b:t('слон','bishop'),q:t('ферзь','queen'),k:t('король','king')};
let practice=new Chess(), game=practice, room=null, rating=1200, selected=null, busy=false, pending=null, received=0;
const live=()=>room?.status==='playing';
const active=()=>live()||room?.status==='waiting';
const color=c=>c==='w'?t('Белые','White'):t('Чёрные','Black');
const messages={mate:t('мат','checkmate'),draw:t('ничья','draw'),time:t('время истекло','time expired'),resignation:t('сдача','resignation')};
function clocks(c){const ms=room.clock[c]-(live()&&room.turn===c?Math.max(0,performance.now()-received):0);const s=Math.ceil(Math.max(0,ms)/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
function announce(){
  const turn=t('Ход: ','To move: ')+color(game.turn()), check=game.isCheck()?t(' · шах',' · check'):'';
  if(!room)status.textContent=game.isCheckmate()?t('Мат. Победитель: ','Checkmate. Winner: ')+color(game.turn()==='w'?'b':'w'):game.isDraw()?t('Ничья','Draw'):turn+check;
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
  const options=selected?game.moves({square:selected,verbose:true}).map(m=>m.to):[];
  for(const {p,i,j,s} of squares){
    const b=document.createElement('button');b.type='button';b.className='chess-square '+((i+j)%2?'chess-dark':'chess-light')+(options.includes(s)?' move':'');
    b.dataset.square=s;b.setAttribute('aria-pressed',String(s===selected));b.setAttribute('aria-label',s+' '+(p?color(p.color)+' '+labels[p.type]:t('пусто','empty')));
    if(p)b.append(glyph[p.color][p.type]+'\uFE0E');const coord=document.createElement('small');coord.textContent=s;b.append(coord);
    b.onclick=()=>pick(s);board.append(b);
  }
  if(focus)board.querySelector('[data-square="'+focus+'"]')?.focus({preventScroll:true});
  const h=room?room.moves:practice.history();id('chessMoves').textContent=h.map((m,i)=>(i%2?'':(i/2+1)+'. ')+m).join(' ');
  id('chessReset').hidden=!!active();id('chessLeave').hidden=!active();
  id('chessLeave').textContent=live()?t('Сдаться','Resign'):t('Закрыть комнату','Cancel room');
  id('chessLobby').hidden=!send||active();
  id('chessMode').textContent=send?t('Мой рейтинг на тестовом стенде: ','My preview rating: ')+rating+(!room?t('. Сейчас тренировка на одном устройстве.','. Practicing on one device.'):''):t('Тренировка вдвоём на одном устройстве. Без регистрации и без рейтинга.','Two-player practice on one device. No registration or rating.');
  for(const el of [id('chessCreate'),id('chessJoin'),id('chessLeave')])el.disabled=busy;
  announce();
}
function load(data){
  if(room&&data.id===room.id&&data.revision<room.revision)return;
  if(!room||room.id!==data.id||room.revision!==data.revision)selected=null;
  room=data;rating=data.rating;received=performance.now();game=new Chess(data.fen);draw();
}
async function watch(){
  pending?.abort();const ctrl=new AbortController();pending=ctrl;
  while(active()&&!ctrl.signal.aborted){
    try{const v=await send({action:'wait',room:room.id,revision:room.revision},ctrl.signal);if(ctrl.signal.aborted)return;load(v);issue.textContent='';}
    catch{if(ctrl.signal.aborted)return;issue.textContent=t('Соединение прервано. Переподключаемся…','Connection lost. Reconnecting…');await new Promise(r=>setTimeout(r,2500));}
  }
}
async function act(d){
  if(busy)return;busy=true;issue.textContent='';draw();
  try{const v=await send(d);load(v);void watch();}
  catch{issue.textContent=t('Не удалось выполнить действие. Проверь код, очередь хода или состояние комнаты.','Action failed. Check the code, turn or room status.');
    if(room)try{load(await send({action:'snapshot',room:room.id}));}catch{/* next wait handles reconnect */}
  }finally{busy=false;draw();}
}
function pick(s){
  if(busy||(room&&(!live()||room.seat!==game.turn()))||(!room&&game.isGameOver()))return;
  const p=game.get(s);if(s===selected){selected=null;draw(s);return;}
  if(p&&p.color===game.turn()){selected=s;draw(s);return;}
  if(!selected)return;
  const move={from:selected,to:s,promotion:id('chessPromotion').value};
  if(!game.moves({square:selected,verbose:true}).some(m=>m.to===s))return;
  selected=null;
  if(room)void act({action:'move',room:room.id,revision:room.revision,...move});
  else {practice.move(move);draw(s);}
}
id('chessLeave').onclick=()=>{if(room&&(!live()||confirm(t('Сдаться в этой партии?','Resign this game?'))))void act({action:live()?'resign':'cancel',room:room.id,revision:room.revision});};
id('chessCreate').onclick=()=>void act({action:'create',control:id('chessControl').value});
id('chessJoin').onclick=()=>{const code=id('chessCode').value.trim();if(!/^\d{6}$/.test(code)){issue.textContent=t('Введи шесть цифр.','Enter six digits.');return;}void act({action:'join',code});};
id('chessReset').onclick=()=>{if(practice.history().length&&!confirm(t('Начать тренировку заново?','Start a new practice game?')))return;pending?.abort();room=null;practice=new Chess();game=practice;selected=null;draw();};
id('chessPgn').onclick=()=>{
  if(!room)practice.setHeader('Result',practice.isCheckmate()?(practice.turn()==='w'?'0-1':'1-0'):practice.isDraw()?'1/2-1/2':'*');
  const url=URL.createObjectURL(new Blob([room?room.pgn:practice.pgn()],{type:'application/x-chess-pgn'}));const a=document.createElement('a');
  a.href=url;a.download='dragosvsegda-chess.pgn';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
window.addEventListener('pagehide',()=>pending?.abort());
setInterval(()=>{if(live()&&!document.hidden)announce();},1000);
draw();
if(send){try{const me=await send({action:'me'});rating=me.rating;if(me.room){load(me.room);void watch();}else draw();}catch{issue.textContent=t('Онлайн сейчас недоступен; тренировка работает.','Online unavailable; practice still works.');}}
