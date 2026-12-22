import {
  FLEET, cells, canPlace, validFleet, relocate,
  isRoomId, saveRoomDraft, loadRoomDraft, clearRoomDraft, clearForeignDraft,
} from './battleship-engine.js';
import { friendsRpc, observeFriendsAuth } from './friend-session.js';
import { socialText as t } from './social-locale.js';

const el=id=>document.getElementById(id);
const show=(id,visible)=>{el(id).hidden=!visible;};
const say=(id,value)=>{if(el(id).textContent!==value) el(id).textContent=value;};
const notice=value=>say('seaNotice',value);
const active=r=>r && ['waiting','placing','playing'].includes(r.status);
const name=r=>r.peer?'@'+r.username:t('Бот','Bot');
const letters=t('АБВГДЕЖЗИК','ABCDEFGHIJ');
const outcome={hit:t('Попадание','Hit'),sunk:t('Потоплен','Sunk'),miss:t('Мимо','Miss')};
const invalid=t('Оставь зазор между кораблями и проверь границы поля.','Leave a gap between ships and stay inside the board.');
const coord=(x,y)=>letters[x]+(y+1);
const notSigned=t('Для игры нужен подтверждённый профиль.','Sign in with a confirmed profile to play.');
const draftStorage=(()=>{try{return window.sessionStorage;}catch{return null;}})();
if(t('ru','en')==='en') {
  document.documentElement.lang='en';
  document.title='Battleship · DRAGOSVSEGDA';
  for(const element of document.querySelectorAll('[data-en]')) element.textContent=element.dataset.en;
  for(const element of document.querySelectorAll('[data-en-aria-label]')) {
    element.setAttribute('aria-label',element.dataset.enAriaLabel);
  }
}
let client,openStream,actor,room,busy=false,epoch=0,refreshQueued=false,authSeen=false;
let draft=[],length=4,axis='H',selected=-1;
let disconnect,checkTimer,streamId,connected=false,pendingRevision=0;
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
      label.textContent=y===-1 ? letters[x] || '' : y+1;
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
  const fired=new Map(shots.map(s=>[s.y*10+s.x,s.outcome]));
  buttons.forEach((button,index)=>{
    const result=fired.get(index);
    const ship=decks.get(index);
    const label=result?outcome[result]:ship!==undefined?t('Корабль','Ship'):t('Вода','Water');
    button.className='square '+(result || (ship!==undefined?'ship':''))+(ship===selected?' selected':'');
    button.textContent=({hit:'×',miss:'•',sunk:'✹'})[result] || '';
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
    if(!length) return notice(t('Выбери корабль для перемещения.','Select a ship to move it.'));
    const next=selected===-1 ? (canPlace(draft,ship)?[...draft,ship]:null) : relocate(draft,selected,ship);
    if(!next) return notice(invalid);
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
    } else notice(t('В этом месте не повернуть. Выбери новую клетку.','No room to rotate here. Choose a new square.'));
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
  say('phase',phase(r)+(last?' · '+(last.seat===r.seat?t('Ты','You'):name(r))+' '+coord(last.x,last.y)+' — '+outcome[last.outcome]:''));
  el('phase').dataset.active=String(play && r.turn===r.seat || r.winner===r.seat);
  say('connection',active(r) && r.peer ? (connected?t('На связи','Live'):t('Проверяем связь','Syncing periodically')):'');
  say('deadline',active(r)?t('Без действий игра завершится в ','If idle, this game ends at ')+new Date(r.expiresAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}):'');
  show('accept',r.status==='waiting' && r.seat===2);
  show('decline',!el('accept').hidden);
  show('cancel',setup || r.status==='waiting' && r.seat===1);
  show('resign',play);
  show('rematch',done);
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
function apply(r) {
  if(!r || !isRoomId(r.id) || !Array.isArray(r.fleet) || !Array.isArray(r.shots)) throw Error('UNAVAILABLE');
  if(room?.id===r.id && r.revision<room.revision) return;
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
  url(r.id);
  watch();
  draw();
  if(restoredDraft) {
    notice(t('Черновик расстановки восстановлен. Нажми «Готов», чтобы закрепить флот.','Placement draft restored. Press Ready to lock in your fleet.'));
  }
}
function lobby([rooms,friends,record],warning='') {
  clearRoom();
  url();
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
const failures={
  INVALID_FLEET:invalid,
  PROFILE_REQUIRED:notSigned,
  AUTH_REQUIRED:notSigned,
  RATE_LIMITED:t('Слишком много приглашений. Подожди минуту.','Too many invitations. Wait a minute.'),
  INVITE_PENDING:t('Уже есть комната. Открой её в списке.','You already have a room. Open it in the list.'),
  NOT_FOUND:t('Эта комната недоступна.','This room is unavailable.'),
  ALREADY_SHOT:t('В эту клетку уже стреляли.','That square has already been fired on.'),
  NOT_YOUR_TURN:t('Сейчас ход соперника.','It’s your opponent’s turn.'),
  STALE_REVISION:t('Партия обновилась. Проверь поле.','Game updated. Check the board.'),
  ROUND_CLOSED:t('Этап завершён. Обновляем поле.','That phase has ended. Updating the board.')
};
async function run(task,accept,{keepNotice=false}={}) {
  if(!actor || busy || !navigator.onLine) return;
  const version=epoch;
  busy=true;
  el('placement').inert=true;
  el('battleshipGame').setAttribute('aria-busy','true');
  if(!keepNotice) notice('');
  try {
    const data=await task();
    if(version===epoch) accept(data);
  } catch(error) {
    if(version!==epoch) return;
    const code=error.code==='AUTH_REQUIRED'?error.code:error.message;
    if(['AUTH_REQUIRED','PROFILE_REQUIRED','NOT_FOUND'].includes(code)) {
      clearRoomDraft(draftStorage);
      clearRoom();
      url();
      if(code==='NOT_FOUND') refreshQueued=true;
      else { clearLobby();show('login',true); }
    }
    if(room && ['STALE_REVISION','ROUND_CLOSED','NOT_YOUR_TURN','ALREADY_SHOT'].includes(code)) refreshQueued=true;
    notice(failures[code] || t('Нет ответа от сервера. Нажми «Обновить», чтобы проверить партию.','No response. Sync to check the game.'));
  } finally {
    if(version===epoch) {
      busy=false;
      el('placement').inert=false;
      el('battleshipGame').removeAttribute('aria-busy');
      const missed=room && pendingRevision>room.revision;
      pendingRevision=0;
      if(refreshQueued || missed) {refreshQueued=false;sync({keepNotice:true});}
      else scheduleCheck();
    }
  }
}
const openRoom=(id,opts)=>run(()=>rpc('snapshot',{p_room:id}),apply,opts);
function sync(opts) {
  const options=opts && typeof opts==='object' && 'keepNotice' in opts ? opts : {};
  if(!actor || document.hidden || !navigator.onLine) return;
  if(busy) {refreshQueued=true;return;}
  if(room?.id && isRoomId(room.id)) return openRoom(room.id,options);
  const rawId=new URLSearchParams(location.search).get('room');
  if(rawId!==null) {
    if(isRoomId(rawId)) return openRoom(rawId.trim(),options);
    url();
    const invalidLinkNotice=t(
      'Некорректный ID комнаты в ссылке. Открыт общий список комнат.',
      'Invalid room ID in link. Showing the general room list.'
    );
    return run(()=>Promise.all([rpc('list'),friends(),rpc('stats')]),data=>lobby(data,invalidLinkNotice));
  }
  return run(()=>Promise.all([rpc('list'),friends(),rpc('stats')]),lobby,options);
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
el('bot').onclick=()=>action('bot');
el('invite').onclick=()=>action('create',{p_peer:el('peer').value});
el('auto').onclick=()=>run(()=>rpc('auto',{p_room:room.id}),result=>{
  if(!validFleet(result)) throw Error('INVALID_FLEET');
  draft=result;
  nextShip();
  persistDraft();
  draw();
});
el('ready').onclick=()=>action('ready',{p_fleet:structuredClone(draft)});
for(const id of ['accept','decline','cancel','rematch']) el(id).onclick=()=>action(id);
el('resign').onclick=()=>{
  if(!busy && confirm(t('Сдаться и засчитать поражение?','Resign and record a loss?'))) action('resign');
};
el('leave').onclick=()=>{
  if(busy) return;
  if(draft.length && !confirm(t('Расстановка ещё не сохранена. Выйти?','This draft is unsaved. Leave?'))) return;
  clearRoomDraft(draftStorage);
  clearRoom();
  url();
  sync();
};
el('refresh').onclick=sync;
window.addEventListener('online',sync);
window.addEventListener('offline',()=>{
  stopWatching();
  if(room) draw();
  notice(t('Связь прервалась. Партия ждёт до указанного срока.','Connection lost. Rejoin before the deadline.'));
});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) stopWatching();
  else sync();
});
function clearLobby() {
  show('lobby',false);
  el('peer').replaceChildren();
  el('rooms').replaceChildren();
  say('stats','');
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

try {
  ({client,openStream}=await import('./battleship-network.js'));
  if(!client) {
    el('refresh').disabled=true;
    notice(t('Для игры нужен сервер. Используй Multiplayer Preview.','This game needs a server. Use Multiplayer Preview.'));
  } else observeFriendsAuth(client,(_event,session)=>{
    const id=session?.user?.id || null;
    if(authSeen && id===actor) return;
    const switched=authSeen;
    authSeen=true;
    if(switched) {
      clearRoomDraft(draftStorage);
      if(actor) url();
    } else if(id) {
      clearForeignDraft(draftStorage,id);
    } else {
      clearRoomDraft(draftStorage);
    }
    actor=id;
    reset();
    show('login',!actor);
    el('refresh').disabled=!actor;
    notice(actor?'':notSigned);
    if(actor) setTimeout(sync,0);
  });
} catch {
  notice(t('Не удалось подключиться. Обнови страницу.','Could not connect. Reload this page.'));
}
