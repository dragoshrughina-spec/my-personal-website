import {
  FLEET, cells, canPlace, validFleet, relocate, shotMarkers,
  isRoomId, saveRoomDraft, loadRoomDraft, clearRoomDraft, clearForeignDraft,
} from './battleship-engine.js';
import {
  friendsRpc, observeFriendsAuth, callGameRoom, localizeRoomError,
  parseJoinHash, buildJoinUrl, copyRoomText, clearJoinHash, isRoomCode,
  saveGameRoomPointer, loadGameRoomPointer, clearGameRoomPointer,
} from './friend-session.js';
import { socialText as t } from './social-locale.js';

const el=id=>document.getElementById(id);
const show=(id,visible)=>{const node=el(id); if(node) node.hidden=!visible;};
const say=(id,value)=>{const node=el(id); if(node && node.textContent!==value) node.textContent=value;};
const notices=new Map();
function remember(id,format){
  const pair=typeof format==='function'?[format(ru=>ru),format((_,en)=>en)]:[format,format];
  notices.set(id,pair);say(id,t(...pair));
}
const notice=value=>remember('seaNotice',value);
const codeStatus=value=>remember('seaCodeStatus',value);
const active=r=>r && ['waiting','placing','playing'].includes(r.status);
const name=r=>r.peer?'@'+r.username:t('Бот','Bot');
const letters=()=>t('АБВГДЕЖЗИК','ABCDEFGHIJ');
const outcome=()=>({hit:t('Попадание','Hit'),sunk:t('Потоплен','Sunk'),miss:t('Мимо','Miss'),watermark:t('Гарантированно пустая клетка','Known empty square')});
const invalid=(tr=t)=>tr('Оставь зазор между кораблями и проверь границы поля.','Leave a gap between ships and stay inside the board.');
const coord=(x,y)=>letters()[x]+(y+1);
const notSigned=(tr=t)=>tr('Для игры нужен подтверждённый профиль.','Sign in with a confirmed profile to play.');
const draftStorage=(()=>{try{return window.sessionStorage;}catch{return null;}})();
let client,openStream,actor,room,busy=false,epoch=0,refreshQueued=false,authSeen=false;
let draft=[],length=4,axis='H',selected=-1;
let disconnect,checkTimer,streamId,connected=false,pendingRevision=0;
let waitingCodeRoom=null,waitPollTimer=null,pendingLinkJoin=null;
const roomVia=new Map();
function persistDraft() {
  if(actor && room?.id && room.status==='placing' && !room.ready?.[room.seat-1] && draft.length) {
    saveRoomDraft(draftStorage,actor,room.id,draft);
  } else {
    clearRoomDraft(draftStorage);
  }
}

function board(id) {
  const grid=el(id);
  const buttons=[];
  for(let y=-1;y<10;y++) for(let x=-1;x<10;x++) {
    if(y===-1 || x===-1) {
      const label=document.createElement('span');
      if(y===-1 && x>=0)label.dataset.seaColumn=String(x);
      label.textContent=y===-1 ? letters()[x] || '' : y+1;
      label.setAttribute('aria-hidden','true');
      grid.append(label);
      continue;
    }
    const button=document.createElement('button');
    button.className='square';
    button.dataset.cell=y*10+x;
    button.tabIndex=buttons.length?-1:0;
    button.onfocus=()=>{
      grid.querySelector('[tabindex="0"]').tabIndex=-1;
      button.tabIndex=0;
    };
    button.onkeydown=event=>{
      const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
      if(!move) return;
      event.preventDefault();
      const a=x+move[0],b=y+move[1];
      if(a>=0 && a<10 && b>=0 && b<10) buttons[b*10+a].focus();
    };
    button.onclick=()=>{
      if(busy || !room || button.getAttribute('aria-disabled')!=='false') return;
      if(id==='own') place(x,y);
      else action('shoot',{p_x:x,p_y:y});
    };
    grid.append(button);
    buttons.push(button);
  }
  return buttons;
}
const own=board('own'),target=board('target');

function paint(buttons,ships,shots,enabled) {
  const decks=new Map();
  ships.forEach((ship,i)=>cells(ship).forEach(({x,y})=>decks.set(y*10+x,i)));
  const fired=shotMarkers(shots);
  buttons.forEach((button,index)=>{
    const result=fired.get(index);
    const ship=decks.get(index);
    const label=result?outcome()[result]:ship!==undefined?t('Корабль','Ship'):t('Вода','Water');
    button.className='square '+(result || (ship!==undefined?'ship':''))+(ship===selected?' selected':'');
    button.textContent=({hit:'×',miss:'•',sunk:'✹',watermark:'•'})[result] || '';
    button.setAttribute('aria-label',coord(index%10,Math.floor(index/10))+' · '+label);
    button.setAttribute('aria-disabled',String(!enabled || Boolean(result)));
  });
}

// Keep only this seat's own draft in sessionStorage (scoped by actor + room)
// across reloads. Never store layouts in URLs or streams; Ready commits on server.
const remaining=n=>FLEET.filter(i=>i===n).length-draft.filter(s=>s.length===n).length;
function nextShip() {
  selected=-1;
  length=FLEET.find(n=>remaining(n)>0) || 0;
  axis='H';
}
function place(x,y) {
  notice('');
  const index=draft.findIndex(s=>cells(s).some(c=>c.x===x && c.y===y));
  // Sliding along the same hull is legal, including a one-cell shift.
  if(index!==-1 && (index!==selected || (draft[index].x===x && draft[index].y===y))) {
    if(index===selected) nextShip();
    else {
      selected=index;
      length=draft[index].length;
      axis=draft[index].axis;
    }
  } else {
    const ship={x,y,length,axis};
    if(!length) return notice(tr=>tr('Выбери корабль для перемещения.','Select a ship to move it.'));
    const next=selected===-1 ? (canPlace(draft,ship)?[...draft,ship]:null) : relocate(draft,selected,ship);
    if(!next) return notice(tr=>invalid(tr));
    draft=next;
    nextShip();
    persistDraft();
  }
  draw();
}
for(const size of new Set(FLEET)) {
  const b=document.createElement('button');
  b.dataset.size=size;
  b.onclick=()=>{selected=-1;length=size;axis='H';notice('');draw();};
  el('lengths').append(b);
}
el('rotate').onclick=()=>{
  axis=axis==='H'?'V':'H';
  notice('');
  if(selected!==-1) {
    const moved=relocate(draft,selected,{...draft[selected],axis});
    if(moved) {
      draft=moved;
      persistDraft();
    } else notice(tr=>tr('В этом месте не повернуть. Выбери новую клетку.','No room to rotate here. Choose a new square.'));
  }
  draw();
};
el('remove').onclick=()=>{draft=draft.filter((_,i)=>i!==selected);nextShip();persistDraft();notice('');draw();};
el('clear').onclick=()=>{draft=[];nextShip();clearRoomDraft(draftStorage);notice('');draw();};

function phase(r) {
  if(r.status==='waiting') return r.seat===1?t('Приглашение отправлено','Invitation sent'):t('Тебя пригласили в игру','You’re invited');
  if(r.status==='placing') {
    if(r.ready?.[r.seat-1]) return t('Флот готов. Ждём соперника.','Fleet ready. Waiting for your opponent.');
    return r.ready?.[2-r.seat]?t('Соперник готов. Расставь флот.','Opponent ready. Deploy your fleet.'):t('Расстановка','Deployment');
  }
  if(r.status==='playing') return r.turn===r.seat?t('Твой ход','Your turn'):t('Ход соперника','Opponent’s turn');
  if(r.status==='finished') return r.winner===r.seat?t('Ты победил!','You won!'):t('Победа соперника','Opponent won');
  return r.status==='abandoned'?t('Партия прервана без победителя','Game abandoned without a winner'):t('Игра отменена','Game cancelled');
}
function draw() {
  const r=room;
  if(!r) return;
  const setup=r.status==='placing',play=r.status==='playing',done=r.status==='finished';
  const edit=setup && !r.ready[r.seat-1];
  const ownShots=r.shots.filter(s=>s.seat===r.seat),enemyShots=r.shots.filter(s=>s.seat!==r.seat);
  const last=r.shots.at(-1);
  const hits=list=>list.filter(s=>s.outcome!=='miss').length;
  show('room',true);
  show('entry',false);
  say('opponent',name(r));
  say('phase',phase(r)+(last?' · '+(last.seat===r.seat?t('Ты','You'):name(r))+' '+coord(last.x,last.y)+' — '+outcome()[last.outcome]:''));
  el('phase').dataset.active=String(play && r.turn===r.seat || r.winner===r.seat);
  say('connection',active(r) && r.peer ? (connected?t('На связи','Live'):t('Проверяем связь','Syncing periodically')):'');
  say('deadline',active(r)?t('Без действий игра завершится в ','If idle, this game ends at ')+new Date(r.expiresAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'');
  const isCodeRoom=roomVia.get(String(r.id || '').toLowerCase())==='code';
  show('accept',r.status==='waiting' && r.seat===2);
  show('decline',!el('accept').hidden);
  show('cancel',setup || r.status==='waiting' && r.seat===1);
  show('resign',play);
  show('rematch',done && !isCodeRoom);
  show('newCodeRoom',done && isCodeRoom);
  show('tables',setup || play || done);
  show('placement',edit);
  show('targetSide',play || done);
  show('legend',play || done);
  say('fired',t('Попадания ','Hits ')+hits(ownShots)+'/20 · '+t('Выстрелы ','Shots ')+ownShots.length);
  say('damage',edit?t('Корабли ','Ships ')+draft.length+'/10 · '+t('Палубы ','Decks ')+draft.flatMap(cells).length+'/20':
    t('Целых палуб ','Decks left ')+(20-hits(enemyShots))+'/20');
  paint(own,edit?draft:r.fleet,enemyShots,edit);
  paint(target,[],ownShots,play && r.turn===r.seat);
  if(!edit) return;
  for(const b of el('lengths').children) {
    const n=Number(b.dataset.size);
    b.textContent='▪'.repeat(n)+' × '+remaining(n);
    b.setAttribute('aria-label',t('Длина ','Length ')+n+t(', осталось ',', left ')+remaining(n));
    b.setAttribute('aria-pressed',String(length===n));
    b.disabled=remaining(n)===0;
  }
  el('rotate').disabled=length<2;
  say('rotate',(axis==='H'?'↔ ':'↕ ')+t('Повернуть','Rotate'));
  el('remove').disabled=selected===-1;
  el('clear').disabled=!draft.length;
  el('ready').disabled=!validFleet(draft);
}

function stopWatching() {
  disconnect?.();
  disconnect=null;
  streamId=null;
  pendingRevision=0;
  connected=false;
  clearTimeout(checkTimer);
}
function scheduleCheck() {
  clearTimeout(checkTimer);
  if(!active(room) || document.hidden || !navigator.onLine) return;
  // Expiry is authoritative on the next server read. A slow repair covers
  // a lost hint without polling each turn, and solo games need no stream.
  const deadline=Math.max(5000,Date.parse(room.expiresAt)-Date.now()+1000);
  const interval=room.peer?(connected?120000:30000):Infinity;
  checkTimer=setTimeout(sync,Math.min(deadline,interval));
}
function watch() {
  if(!active(room) || !room.peer || document.hidden || !navigator.onLine) stopWatching();
  else if(streamId!==room.stream) {
    stopWatching();
    const id=streamId=room.stream;
    disconnect=openStream(room.id,{
      ready(){
        if(streamId!==id) return;
        connected=true;
        sync({keepNotice:true});
      },
      receive({data}){
        if(streamId!==id || !(data?.revision>room.revision)) return;
        // A hint for our own move can precede its HTTP reply.
        if(busy) pendingRevision=Math.max(pendingRevision,data.revision);
        else sync();
      },
      offline(){
        if(streamId!==id) return;
        connected=false;
        draw();
        scheduleCheck();
      }
    });
  }
  scheduleCheck();
}
function clearRoom() {
  stopWatching();
  room=null;
  draft=[];
  nextShip();
  paint(own,[],[],false);
  paint(target,[],[],false);
  for(const id of ['phase','opponent','connection','deadline','fired','damage']) say(id,'');
  show('room',false);
  show('entry',true);
}
function url(id) {
  history.replaceState(null,'',location.pathname+(id?'?room='+encodeURIComponent(id):''));
}
function stopWaitPoll() {
  clearTimeout(waitPollTimer);
  waitPollTimer=null;
}
function renderPendingLinkJoin() {
  const activeConfirm=Boolean(client?.roomAdmission==='game_room' && pendingLinkJoin && actor && !room);
  show('seaJoinConfirm',activeConfirm);
  if(activeConfirm) {
    say('seaJoinConfirmText',t(
      'Открыта ссылка в комнату Морского боя. Подтверди вход, чтобы занять место второго игрока.',
      'You opened a Battleship room link. Confirm to join as the second player.'
    ));
  } else {
    say('seaJoinConfirmText','');
  }
}
function renderWaitingCodeRoom() {
  const showWait=Boolean(waitingCodeRoom && actor && !room);
  show('seaCodeWait',showWait);
  if(el('seaCreateCode')) el('seaCreateCode').disabled=busy || showWait || !actor;
  if(el('seaJoinCodeBtn')) el('seaJoinCodeBtn').disabled=busy || !actor;
  if(el('seaJoinCodeInput')) el('seaJoinCodeInput').disabled=busy || !actor;
  if(showWait) {
    say('seaRoomCode',waitingCodeRoom.code || '');
    const exp=waitingCodeRoom.expiresAt
      ? t('Код действует до ','Code valid until ')+new Date(waitingCodeRoom.expiresAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
      : '';
    say('seaCodeExpires',exp);
  } else {
    say('seaRoomCode','');
    say('seaCodeExpires','');
  }
}
function clearWaitingCodeRoom({ clearPointer=true }={}) {
  stopWaitPoll();
  waitingCodeRoom=null;
  if(clearPointer) clearGameRoomPointer(draftStorage,'battleship');
  renderWaitingCodeRoom();
}
function scheduleWaitPoll() {
  stopWaitPoll();
  if(!waitingCodeRoom || !actor || room || document.hidden || !navigator.onLine) return;
  // Only the server knows whether a join committed before the deadline.
  const delay=3000;
  waitPollTimer=setTimeout(()=>void pollWaitingCodeRoom(),delay);
}
async function pollWaitingCodeRoom() {
  if(!waitingCodeRoom || !actor || room || document.hidden || !navigator.onLine) return;
  const targetId=waitingCodeRoom.roomId;
  const version=epoch;
  const res=await callGameRoom(client,{ action:'get', game:'battleship', room:targetId },AbortSignal.timeout(12000));
  if(version!==epoch || busy || !waitingCodeRoom || waitingCodeRoom.roomId!==targetId || room) return;
  if(!res.ok) {
    if(['NOT_FOUND','EXPIRED','ROUND_CLOSED','AUTH_REQUIRED','PROFILE_REQUIRED','RPC_UNAVAILABLE'].includes(res.code)) {
      clearWaitingCodeRoom({ clearPointer:true });
      codeStatus(tr=>localizeRoomError(res.code,tr));
      return;
    }
    scheduleWaitPoll();
    return;
  }
  const data=res.data;
  if(data.status==='waiting') {
    if(data.code) waitingCodeRoom.code=data.code;
    if(data.expiresAt) waitingCodeRoom.expiresAt=data.expiresAt;
    renderWaitingCodeRoom();
    scheduleWaitPoll();
    return;
  }
  if(data.status==='placing' || data.status==='playing') {
    roomVia.set(data.roomId.toLowerCase(),data.via || 'code');
    clearWaitingCodeRoom({ clearPointer:false });
    saveGameRoomPointer(draftStorage,'battleship',actor,{ roomId:data.roomId, via:data.via || 'code' });
    codeStatus('');
    openRoom(data.roomId);
    return;
  }
  clearWaitingCodeRoom({ clearPointer:true });
  codeStatus(tr=>data.status==='expired'?localizeRoomError('EXPIRED',tr):tr('Ожидание комнаты завершено.','Room waiting ended.'));
}
function consumeJoinHash() {
  if(location.search && location.hash)return; // Do not replace an ambiguous private route with a code join.
  const parsed=parseJoinHash(location.hash);
  if(!parsed) return;
  clearJoinHash();
  if(!parsed.ok) {
    pendingLinkJoin=null;
    const msg=tr=>localizeRoomError('INVALID_LINK',tr);
    codeStatus(msg);
    notice(msg);
    renderPendingLinkJoin();
    return;
  }
  if(parsed.game!=='battleship') {
    pendingLinkJoin=null;
    const msg=tr=>tr(
      'Эта ссылка ведёт в Крестики-нолики. Открой её в разделе «Друзья» или «Сыграть».',
      'This link is for Tic-Tac-Toe. Open it on the Friends or Games page.'
    );
    codeStatus(msg);
    notice(msg);
    renderPendingLinkJoin();
    return;
  }
  pendingLinkJoin={ roomId:parsed.roomId, code:parsed.code };
  codeStatus('');
  renderPendingLinkJoin();
}
function apply(r) {
  if(!r || !isRoomId(r.id) || !Array.isArray(r.fleet) || !Array.isArray(r.shots)) throw Error('UNAVAILABLE');
  if(room?.id===r.id && r.revision<room.revision) return;
  const normalizedId=r.id.toLowerCase();
  if(!roomVia.has(normalizedId)) {
    const savedPtr=loadGameRoomPointer(draftStorage,'battleship',actor);
    if(savedPtr?.roomId===normalizedId && savedPtr.via) roomVia.set(normalizedId,savedPtr.via);
  }
  clearWaitingCodeRoom({ clearPointer:false });
  let restoredDraft=false;
  const canEdit=r.status==='placing' && !r.ready?.[r.seat-1];
  if(!canEdit) {
    draft=[];
    nextShip();
    if(r.status!=='waiting') clearRoomDraft(draftStorage);
  } else if(room?.id!==r.id) {
    const saved=loadRoomDraft(draftStorage,actor,r.id);
    if(saved?.length) {
      draft=saved;
      nextShip();
      restoredDraft=true;
    } else {
      draft=[];
      nextShip();
      clearRoomDraft(draftStorage);
    }
  }
  room=r;
  if(active(r)) {
    saveGameRoomPointer(draftStorage,'battleship',actor,{
      roomId:normalizedId,
      via:roomVia.get(normalizedId) || (r.peer?'friend':null),
    });
  } else {
    clearGameRoomPointer(draftStorage,'battleship');
  }
  url(r.id);
  renderPendingLinkJoin();
  watch();
  draw();
  if(restoredDraft) {
    notice(tr=>tr('Черновик расстановки восстановлен. Нажми «Готов», чтобы закрепить флот.','Placement draft restored. Press Ready to lock in your fleet.'));
  }
}
function lobby([rooms,friends,record],warning='') {
  clearRoom();
  url();
  lobbyView={rooms,friends,record};
  renderLobby(lobbyView,warning);
}
let lobbyView;
function renderLobby({rooms,friends,record},warning=''){
  show('login',false);
  show('lobby',true);
  const previous=el('peer').value;
  el('peer').replaceChildren(...friends.map(friend=>{
    const user=friend.user || friend;
    return new Option((user.avatar || '')+' @'+user.username,user.userId);
  }));
  if([...el('peer').options].some(o=>o.value===previous)) el('peer').value=previous;
  el('invite').disabled=el('peer').disabled=!friends.length;
  if(!friends.length) el('peer').add(new Option(t('Нет друзей','No friends yet'),''));
  el('rooms').replaceChildren(...rooms.map(r=>{
    const row=document.createElement('li'),button=document.createElement('button');
    row.className='sea-line';
    const validId=isRoomId(r?.id);
    button.textContent=!validId
      ? t('Некорректный ID','Invalid ID')
      : r.status==='waiting' && r.seat===2 ? t('К приглашению','View invitation') : t('Открыть','Open');
    button.disabled=!validId;
    if(validId) button.onclick=()=>openRoom(r.id);
    row.append(name(r)+' · '+phase(r),button);
    return row;
  }));
  say('stats',t('Победы ','Wins ')+record.wins+' · '+t('Поражения ','Losses ')+record.losses+' · '+t('Прерваны ','Abandoned ')+record.abandoned);
  renderPendingLinkJoin();
  renderWaitingCodeRoom();
  if(warning) notice(warning);
}
async function rpc(p_action,args={}) {
  const {data,error}=await friendsRpc(client,'battleship',{p_action,...args},AbortSignal.timeout(15000));
  if(error) throw Error(error.code==='P0001'?error.message:
    ['PGRST301','PGRST303','42501'].includes(error.code)?'AUTH_REQUIRED':'UNAVAILABLE');
  return data;
}
async function friends() {
  const {data,error}=await friendsRpc(client,'friends_mvp',{operation:'friends'},AbortSignal.timeout(15000));
  if(error) throw Error(error.message);
  return data;
}
const failures=(tr=t)=>({
  INVALID_FLEET:invalid(tr),
  PROFILE_REQUIRED:notSigned(tr),
  AUTH_REQUIRED:notSigned(tr),
  RATE_LIMITED:tr('Слишком много приглашений. Подожди минуту.','Too many invitations. Wait a minute.'),
  INVITE_PENDING:tr('Уже есть комната. Открой её в списке.','You already have a room. Open it in the list.'),
  NOT_FOUND:tr('Эта комната недоступна.','This room is unavailable.'),
  ALREADY_SHOT:tr('В эту клетку уже стреляли.','That square has already been fired on.'),
  NOT_YOUR_TURN:tr('Сейчас ход соперника.','It’s your opponent’s turn.'),
  STALE_REVISION:tr('Партия обновилась. Проверь поле.','Game updated. Check the board.'),
  ROUND_CLOSED:tr('Этап завершён. Обновляем поле.','That phase has ended. Updating the board.')
});
async function run(task,accept,{keepNotice=false}={}) {
  if(!actor || busy || !navigator.onLine) return;
  const version=epoch;
  busy=true;
  el('placement').inert=true;
  el('battleshipGame').setAttribute('aria-busy','true');
  renderWaitingCodeRoom();
  if(!keepNotice) notice('');
  try {
    const data=await task();
    if(version===epoch) accept(data);
  } catch(error) {
    if(version!==epoch) return;
    const code=error.code==='AUTH_REQUIRED'?error.code:error.message;
    if(['AUTH_REQUIRED','PROFILE_REQUIRED','NOT_FOUND'].includes(code)) {
      clearRoomDraft(draftStorage);
      clearGameRoomPointer(draftStorage,'battleship');
      clearRoom();
      url();
      if(code==='NOT_FOUND') refreshQueued=true;
      else { clearLobby();show('login',true); }
    }
    if(room && ['STALE_REVISION','ROUND_CLOSED','NOT_YOUR_TURN','ALREADY_SHOT'].includes(code)) refreshQueued=true;
    notice(tr=>failures(tr)[code] || localizeRoomError(code,tr));
  } finally {
    if(version===epoch) {
      busy=false;
      el('placement').inert=false;
      el('battleshipGame').removeAttribute('aria-busy');
      renderWaitingCodeRoom();
      const missed=room && pendingRevision>room.revision;
      pendingRevision=0;
      if(refreshQueued || missed) {refreshQueued=false;sync({keepNotice:true});}
      else {
        scheduleCheck();
        scheduleWaitPoll();
      }
    }
  }
}
const openRoom=(id,opts)=>run(async()=>{
  const snap=await rpc('snapshot',{p_room:id});
  if(!snap || String(snap.id || '').toLowerCase()!==String(id).trim().toLowerCase()) throw Error('NOT_FOUND');
  // A deep link or reload after completion can have no session pointer.
  if(client.roomAdmission==='game_room' && snap.peer && !roomVia.has(snap.id)) {
    const meta=await callGameRoom(client,{action:'get',game:'battleship',room:snap.id},AbortSignal.timeout(12000));
    if(!meta.ok) throw Error(meta.code);
    roomVia.set(snap.id,meta.data.via);
  }
  return snap;
},apply,opts);
async function restoreSavedRoomIfAny() {
  if(client.roomAdmission!=='game_room' || room || waitingCodeRoom || pendingLinkJoin) return false;
  const saved=loadGameRoomPointer(draftStorage,'battleship',actor);
  if(!saved) return false;
  const version=epoch;
  const res=await callGameRoom(client,{ action:'get', game:'battleship', room:saved.roomId },AbortSignal.timeout(12000));
  if(version!==epoch) return true;
  if(!res.ok) {
    if(res.code!=='UNAVAILABLE') clearGameRoomPointer(draftStorage,'battleship');
    return false;
  }
  const data=res.data;
  if(data.status==='waiting' && data.via==='code' && data.code) {
    waitingCodeRoom={ roomId:data.roomId, code:data.code, expiresAt:data.expiresAt };
    roomVia.set(data.roomId.toLowerCase(),'code');
    renderWaitingCodeRoom();
    scheduleWaitPoll();
    return false;
  }
  if(data.status==='placing' || data.status==='playing') {
    roomVia.set(data.roomId.toLowerCase(),data.via || saved.via || 'friend');
    openRoom(data.roomId);
    return true;
  }
  clearGameRoomPointer(draftStorage,'battleship');
  return false;
}
function sync(opts) {
  const options=opts && typeof opts==='object' && 'keepNotice' in opts ? opts : {};
  if(!actor || document.hidden || !navigator.onLine) return;
  if(busy) {refreshQueued=true;return;}
  if(room?.id && isRoomId(room.id)) return openRoom(room.id,options);
  const destination=new URLSearchParams(location.search),rawId=destination.get('room');
  if(destination.has('room')||destination.has('invite')) {
    if([...destination].length===1&&!location.hash&&isRoomId(rawId))return openRoom(rawId.trim(),options);
    url();
    const invalidLinkNotice=tr=>tr(
      'Некорректный ID комнаты в ссылке. Открыт общий список комнат.',
      'Invalid room ID in link. Showing the general room list.'
    );
    return run(()=>Promise.all([rpc('list'),friends(),rpc('stats')]),data=>lobby(data,invalidLinkNotice));
  }
  return run(()=>Promise.all([rpc('list'),friends(),rpc('stats')]),data=>{
    lobby(data);
    if(waitingCodeRoom) scheduleWaitPoll();
    else void restoreSavedRoomIfAny();
  },options);
}
function action(kind,extra={}) {
  if(busy || !actor) return;
  const args={...extra,p_request:crypto.randomUUID()};
  if(room) Object.assign(args,{p_room:room.id,p_revision:room.revision});
  const version=epoch;
  return run(async()=>{
    try {return await rpc(kind,args);}
    catch(error) {
      // One retry with the very same receipt for an uncertain network failure.
      if(version===epoch && navigator.onLine && (error instanceof TypeError || error.name==='TimeoutError')) return rpc(kind,args);
      throw error;
    }
  },data=>{
    if(['accept','ready','decline','cancel','resign','rematch'].includes(kind)) clearRoomDraft(draftStorage);
    apply(data);
  });
}
async function roomAdmissionAction(kind,params,legacyAction) {
  if(busy || !actor) return;
  const request=crypto.randomUUID();
  const version=epoch;
  return run(async()=>{
    if(client.roomAdmission==='legacy') return {snapshot:await legacyAction(request)};
    if(client.roomAdmission!=='game_room') throw Error('RPC_UNAVAILABLE');
    let res=await callGameRoom(client,{ ...params, action:kind, game:'battleship', request },AbortSignal.timeout(15000));
    if(!res.ok && res.code==='UNAVAILABLE' && version===epoch && navigator.onLine) {
      res=await callGameRoom(client,{ ...params, action:kind, game:'battleship', request },AbortSignal.timeout(15000));
    }
    if(!res.ok) throw Error(res.code);
    const snap=await rpc('snapshot',{p_room:res.data.roomId});
    if(!snap || String(snap.id || '').toLowerCase()!==res.data.roomId.toLowerCase()) throw Error('NOT_FOUND');
    return { meta:res.data, snapshot:snap };
  },result=>{
    if(['accept','decline','cancel'].includes(kind)) clearRoomDraft(draftStorage);
    if(result.meta?.roomId && result.meta.via) roomVia.set(result.meta.roomId.toLowerCase(),result.meta.via);
    apply(result.snapshot);
  });
}
async function createCodeRoom() {
  if(client?.roomAdmission!=='game_room' || busy || !actor || waitingCodeRoom) return;
  const request=crypto.randomUUID();
  const version=epoch;
  codeStatus('');
  return run(async()=>{
    let res=await callGameRoom(client,{ action:'create', game:'battleship', request },AbortSignal.timeout(15000));
    if(!res.ok && res.code==='UNAVAILABLE' && version===epoch && navigator.onLine) {
      res=await callGameRoom(client,{ action:'create', game:'battleship', request },AbortSignal.timeout(15000));
    }
    if(!res.ok) throw Error(res.code);
    return res.data;
  },data=>{
    if(data.status==='waiting' && data.code) {
      waitingCodeRoom={ roomId:data.roomId, code:data.code, expiresAt:data.expiresAt };
      roomVia.set(data.roomId.toLowerCase(),'code');
      saveGameRoomPointer(draftStorage,'battleship',actor,{ roomId:data.roomId, via:'code' });
      codeStatus('');
      renderWaitingCodeRoom();
      scheduleWaitPoll();
    } else if(isRoomId(data.roomId)) {
      roomVia.set(data.roomId.toLowerCase(),data.via || 'code');
      openRoom(data.roomId);
    }
  });
}
async function joinCodeRoom({ roomId, code }) {
  if(client?.roomAdmission!=='game_room') return;
  if(busy || !actor) return;
  const normalizedCode=String(code ?? '').trim();
  if(!isRoomCode(normalizedCode)) {
    const msg=tr=>localizeRoomError('INVALID_CODE',tr);
    codeStatus(msg);
    notice(msg);
    return;
  }
  const request=crypto.randomUUID();
  const version=epoch;
  codeStatus('');
  return run(async()=>{
    const params={ action:'join', game:'battleship', code:normalizedCode, request };
    if(roomId) params.room=roomId;
    let res=await callGameRoom(client,params,AbortSignal.timeout(15000));
    if(!res.ok && res.code==='UNAVAILABLE' && version===epoch && navigator.onLine) {
      res=await callGameRoom(client,params,AbortSignal.timeout(15000));
    }
    if(!res.ok) {
      codeStatus(tr=>localizeRoomError(res.code,tr));
      throw Error(res.code);
    }
    const snap=await rpc('snapshot',{p_room:res.data.roomId});
    if(!snap || String(snap.id || '').toLowerCase()!==res.data.roomId.toLowerCase()) throw Error('NOT_FOUND');
    return { meta:res.data, snapshot:snap };
  },({ meta, snapshot })=>{
    pendingLinkJoin=null;
    clearRoomDraft(draftStorage);
    clearWaitingCodeRoom({ clearPointer:false });
    if(el('seaJoinCodeInput')) el('seaJoinCodeInput').value='';
    roomVia.set(meta.roomId.toLowerCase(),meta.via || 'code');
    codeStatus('');
    renderPendingLinkJoin();
    apply(snapshot);
  });
}
async function cancelWaitingCodeRoom() {
  if(busy || !actor || !waitingCodeRoom) return;
  const targetId=waitingCodeRoom.roomId;
  const request=crypto.randomUUID();
  let recheck=false;
  await run(async()=>{
    const res=await callGameRoom(client,{ action:'cancel', game:'battleship', room:targetId, request },AbortSignal.timeout(15000));
    if(!res.ok && !['ROUND_CLOSED','NOT_FOUND','EXPIRED'].includes(res.code)) {
      codeStatus(tr=>localizeRoomError(res.code,tr));
      throw Error(res.code);
    }
    return res;
  },res=>{
    if(waitingCodeRoom?.roomId!==targetId) return;
    if(!res.ok && res.code==='ROUND_CLOSED') {recheck=true;return;}
    clearWaitingCodeRoom({ clearPointer:true });
    codeStatus(tr=>tr('Ожидание комнаты отменено.','Room waiting cancelled.'));
  });
  // openRoom uses run(), so reconcile only once the cancel releases busy.
  if(recheck && waitingCodeRoom?.roomId===targetId) await pollWaitingCodeRoom();
}
async function copyText(text,okMessage) {
  if(await copyRoomText(text,t)) codeStatus(okMessage);
}

el('bot').onclick=()=>action('bot');
el('invite').onclick=()=>{
  const peerId=el('peer').value;
  if(!peerId) return;
  void roomAdmissionAction('invite',{ peer:peerId },req=>rpc('create',{ p_peer:peerId, p_request:req }));
};
el('auto').onclick=()=>run(()=>rpc('auto',{p_room:room.id}),result=>{
  if(!validFleet(result)) throw Error('INVALID_FLEET');
  draft=result;
  nextShip();
  persistDraft();
  draw();
});
el('ready').onclick=()=>action('ready',{p_fleet:structuredClone(draft)});
for(const id of ['accept','decline']) {
  el(id).onclick=()=>{
    if(!room) return;
    void roomAdmissionAction(id,{ room:room.id },req=>rpc(id,{ p_room:room.id, p_revision:room.revision, p_request:req }));
  };
}
el('cancel').onclick=()=>{
  if(!room) return;
  if(room.status==='waiting') {
    void roomAdmissionAction('cancel',{ room:room.id },req=>rpc('cancel',{ p_room:room.id, p_revision:room.revision, p_request:req }));
  } else {
    void action('cancel');
  }
};
el('rematch').onclick=()=>action('rematch');
if(el('newCodeRoom')) {
  el('newCodeRoom').onclick=()=>{
    if(busy) return;
    clearRoomDraft(draftStorage);
    clearGameRoomPointer(draftStorage,'battleship');
    clearRoom();
    url();
    show('lobby',true);
    void createCodeRoom();
  };
}
if(el('seaCreateCode')) el('seaCreateCode').onclick=()=>void createCodeRoom();
if(el('seaJoinCodeForm')) {
  el('seaJoinCodeForm').onsubmit=event=>{
    event.preventDefault();
    void joinCodeRoom({ code:el('seaJoinCodeInput')?.value || '' });
  };
}
if(el('seaJoinConfirmBtn')) {
  el('seaJoinConfirmBtn').onclick=()=>{
    if(!pendingLinkJoin) return;
    void joinCodeRoom({ roomId:pendingLinkJoin.roomId, code:pendingLinkJoin.code });
  };
}
if(el('seaJoinCancelBtn')) {
  el('seaJoinCancelBtn').onclick=()=>{
    pendingLinkJoin=null;
    renderPendingLinkJoin();
    codeStatus(tr=>tr('Вход по ссылке отменён.','Link join cancelled.'));
  };
}
if(el('seaCopyCode')) {
  el('seaCopyCode').onclick=()=>{
    if(!waitingCodeRoom?.code) return;
    const code=waitingCodeRoom.code;void copyText(code,tr=>tr('Код скопирован: ','Code copied: ')+code);
  };
}
if(el('seaCopyLink')) {
  el('seaCopyLink').onclick=()=>{
    if(!waitingCodeRoom?.roomId || !waitingCodeRoom?.code) return;
    const link=buildJoinUrl('battleship',waitingCodeRoom.roomId,waitingCodeRoom.code);
    if(!link) return;
    void copyText(link,tr=>tr('Ссылка скопирована. Передай её сопернику.','Invite link copied. Share it with your opponent.'));
  };
}
if(el('seaCancelCode')) el('seaCancelCode').onclick=()=>void cancelWaitingCodeRoom();
el('resign').onclick=()=>{
  if(!busy && confirm(t('Сдаться и засчитать поражение?','Resign and record a loss?'))) action('resign');
};
el('leave').onclick=()=>{
  if(busy) return;
  if(draft.length && !confirm(t('Расстановка ещё не сохранена. Выйти?','This draft is unsaved. Leave?'))) return;
  clearRoomDraft(draftStorage);
  clearGameRoomPointer(draftStorage,'battleship');
  clearRoom();
  url();
  sync();
};
el('refresh').onclick=sync;
window.addEventListener('hashchange',consumeJoinHash);
window.addEventListener('online',()=>{
  sync();
  if(waitingCodeRoom) scheduleWaitPoll();
});
window.addEventListener('offline',()=>{
  stopWatching();
  stopWaitPoll();
  if(room) draw();
  notice(tr=>tr('Связь прервалась. Партия ждёт до указанного срока.','Connection lost. Rejoin before the deadline.'));
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) {
    stopWatching();
    stopWaitPoll();
  } else {
    sync();
    if(waitingCodeRoom) scheduleWaitPoll();
  }
});
function clearLobby() {
  lobbyView=null;
  stopWaitPoll();
  waitingCodeRoom=null;
  show('lobby',false);
  show('seaCodeWait',false);
  show('seaJoinConfirm',false);
  el('peer').replaceChildren();
  el('rooms').replaceChildren();
  say('stats','');
  codeStatus('');
}
function reset() {
  epoch++;
  busy=false;
  el('placement').inert=false;
  refreshQueued=false;
  el('battleshipGame').removeAttribute('aria-busy');
  clearRoom();
  clearLobby();
}
window.addEventListener('pagehide',reset);
window.addEventListener('pageshow',event=>{if(event.persisted) location.reload();});
consumeJoinHash();

try {
  ({client,openStream}=await import('./battleship-network.js'));
  show('seaCodeControls',client?.roomAdmission==='game_room');
  if(!client) {
    el('refresh').disabled=true;
    notice(tr=>tr('Для игры нужен сервер. Используй Multiplayer Preview.','This game needs a server. Use Multiplayer Preview.'));
  } else observeFriendsAuth(client,(_event,session)=>{
    const id=session?.user?.id || null;
    if(authSeen && id===actor) return;
    const switched=authSeen;
    authSeen=true;
    if(switched) {
      pendingLinkJoin=null;
      clearRoomDraft(draftStorage);
      clearGameRoomPointer(draftStorage,'battleship');
      roomVia.clear();
      if(actor) url();
    } else if(id) {
      clearForeignDraft(draftStorage,id);
      const link=client.takeLoginJoin?.('battleship',id);
      if(link && !pendingLinkJoin) pendingLinkJoin=link;
    } else {
      pendingLinkJoin=null;
      clearRoomDraft(draftStorage);
      clearGameRoomPointer(draftStorage,'battleship');
      roomVia.clear();
    }
    actor=id;
    reset();
    show('login',!actor);
    el('refresh').disabled=!actor;
    notice(tr=>actor?'':notSigned(tr));
    renderPendingLinkJoin();
    if(actor) setTimeout(sync,0);
  });
} catch {
  notice(tr=>tr('Не удалось подключиться. Обнови страницу.','Could not connect. Reload this page.'));
}

window.addEventListener('dsv:languagechange',()=>{
  for(const col of document.querySelectorAll('[data-sea-column]'))col.textContent=letters()[Number(col.dataset.seaColumn)];
  if(room)draw();else if(lobbyView && !el('lobby').hidden)renderLobby(lobbyView);
  renderPendingLinkJoin();renderWaitingCodeRoom();
  for(const [id,pair] of notices)say(id,t(...pair));
});
