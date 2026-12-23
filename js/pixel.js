import {client,openStream} from './pixel-network.js';
import {classifyDelta} from './pixel-delta.js';
import { friendsRpc, observeFriendsAuth } from './friend-session.js';
import { socialText as t } from './social-locale.js';

const $ = id => document.getElementById('pixel'+id);
const board = $('Board'), ctx = board.getContext('2d');
const bitmap = document.createElement('canvas'), pixels = bitmap.getContext('2d');
const clamp = (n,lo,hi) => Math.min(hi,Math.max(lo,n));
const pointers = new Map();
let event, account, loaded=false, online=false, color=0, selected, pending, writing=false;
let scale=1, left=0, top=0, gesture, timer, next=0, failures=0, sequence=0, ranking=0, expanded=false;
let result=()=>'';
const say = message => {result=typeof message==='function'?message:()=>message;$('Result').textContent=result();};

function draw() {
  const w=board.width;
  left=clamp(left,1-scale,0);
  top=clamp(top,1-scale,0);
  ctx.clearRect(0,0,w,w);
  if (!event) return;
  ctx.imageSmoothingEnabled=false;
  ctx.drawImage(bitmap,left*w,top*w,scale*w,scale*w);
  const step=w*scale/event.size;
  if (step>=22) {
    ctx.strokeStyle='#39215c25';
    ctx.lineWidth=1;
    ctx.beginPath();
    for (let x=(left*w)%step;x<w;x+=step) { ctx.moveTo(x,0); ctx.lineTo(x,w); }
    for (let y=(top*w)%step;y<w;y+=step) { ctx.moveTo(0,y); ctx.lineTo(w,y); }
    ctx.stroke();
  }
  if (selected) {
    const x=selected.x*step+left*w, y=selected.y*step+top*w;
    const width=Math.max(step,9);
    for (const [stroke,line] of [['#fff',5],['#251b36',2]]) {
      ctx.strokeStyle=stroke; ctx.lineWidth=line;
      ctx.strokeRect(x+(step-width)/2,y+(step-width)/2,width,width);
    }
  }
}
new ResizeObserver(()=>{
  const w=Math.min(2048,Math.round(board.clientWidth*Math.max(2,devicePixelRatio)));
  if (w && w!==board.width) { board.width=board.height=w; draw(); }
}).observe(board);

function select(x,y,center=false) {
  if (!event) return;
  const valid=n=>Number.isInteger(n) && n>=0 && n<event.size;
  selected=valid(x)&&valid(y)?{x,y}:null;
  if (selected) {
    $('X').value=x+1; $('Y').value=y+1;
    if (center) { left=.5-(x+.5)*scale/event.size; top=.5-(y+.5)*scale/event.size; }
  }
  draw();
  update();
}
for (const id of ['X','Y']) $(id).oninput=()=>select($('X').valueAsNumber-1,$('Y').valueAsNumber-1,true);
board.onkeydown=e=>{
  const offset={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if (!event || !offset) return;
  e.preventDefault();
  const middle=Math.floor(event.size/2);
  select(clamp((selected?.x??middle)+offset[0],0,event.size-1),clamp((selected?.y??middle)+offset[1],0,event.size-1),true);
};
function zoom(factor,x=.5,y=.5) {
  const old=scale;
  scale=clamp(old*factor,1,32);
  left=x-(x-left)*scale/old;
  top=y-(y-top)*scale/old;
  draw();
}
$('In').onclick=()=>zoom(2);
$('Out').onclick=()=>zoom(.5);
$('Fit').onclick=()=>zoom(1/scale);
function point(e) {
  const rect=board.getBoundingClientRect();
  return {x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height};
}
board.addEventListener('wheel',e=>{
  if (e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  const {x,y}=point(e);
  zoom(Math.exp(-e.deltaY*.002),x,y);
},{passive:false});
function measure() {
  const [a,b]=pointers.values();
  return b ? {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.hypot(b.x-a.x,b.y-a.y)} : a;
}
board.onpointerdown=e=>{
  if (!event || e.button!==0 || pointers.size>=2) return;
  board.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId,point(e));
  gesture={start:measure(),last:measure(),drag:pointers.size>1};
};
function move(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId,point(e));
  const p=measure(), {last,start}=gesture;
  if (Math.hypot(p.x-start.x,p.y-start.y)*board.clientWidth>5) gesture.drag=true;
  if (!gesture.drag) return;
  left+=p.x-last.x; top+=p.y-last.y;
  zoom(p.d&&last.d?p.d/last.d:1,p.x,p.y);
  gesture.last=p;
}
board.onpointermove=move;
function finish(e) {
  if (!pointers.has(e.pointerId)) return;
  if (e.type==='pointerup') {
    move(e);
    const p=point(e);
    if (event && !gesture.drag && p.x>=0 && p.x<1 && p.y>=0 && p.y<1) {
      select(Math.floor((p.x-left)/scale*event.size),Math.floor((p.y-top)/scale*event.size));
    }
  }
  pointers.delete(e.pointerId);
  update();
  if (pointers.size) gesture={start:measure(),last:measure(),drag:true};
}
board.onpointerup=board.onpointercancel=board.onlostpointercapture=finish;

function choose(i) {
  color=i;
  $('Hex').textContent=event.palette[i];
  [...$('Palette').children].forEach((el,n)=>el.setAttribute('aria-pressed',String(n===i)));
}
function resetBoard(data) {
  pointers.clear(); selected=null; pending=null; next=0;
  scale=1; left=top=0;
  bitmap.width=bitmap.height=data?.size||1;
  for (const id of ['X','Y']) { $(id).value=''; $(id).max=data?.size||1; }
  lastStats=null;
  $('Stats').textContent=$('Hex').textContent='';
  $('Leaders').replaceChildren(); $('Palette').replaceChildren();
  if (!data) return;
  for (const [i,hex] of data.palette.entries()) {
    const button=document.createElement('button');
    button.type='button';
    button.style.setProperty('--swatch',hex);
    button.title=hex;
    button.setAttribute('aria-label',t('Цвет ','Color ')+(i+1)+' '+hex);
    button.onclick=()=>choose(i);
    $('Palette').append(button);
  }
  choose(data.palette.indexOf('#6A5CFF')>=0?data.palette.indexOf('#6A5CFF'):0);
}

let countdown, initialSync;
function update() {
  const wait=Math.max(0,Math.ceil((next-performance.now())/1000));
  const writable=online && event?.status==='active' && event.canPlay && account?.id;
  clearTimeout(countdown);
  if(writable && wait && !document.hidden) {
    // Wake only when the displayed remaining second changes.
    countdown=setTimeout(update,Math.max(1,Math.ceil(next-performance.now()-(wait-1)*1000)));
  }
  $('Place').disabled=Boolean(!writable || writing || checking || wait || !selected || pointers.size);
  $('More').disabled=!online || !event;
  $('Place').textContent=writing?t('Сохраняем…','Saving…'):t('Закрасить','Place pixel')+
      (selected?' ('+(selected.x+1)+', '+(selected.y+1)+')':'');
  $('Access').textContent=!loaded?'':!online?t('Связь потеряна. Повторим при подключении.','Offline. Will reconnect automatically.')
    :!event?t('Нет открытого события.','No active event.')
    :event.status==='paused'?t('Событие на паузе.','Event paused.')
    :event.status!=='active'?t('Событие завершено. Нажми «Обновить», чтобы найти следующее.', 'Event finished. Use Sync to look for the next one.')
    :!account?.id?t('Войди, чтобы рисовать.','Sign in to paint.')
    :!event.canPlay?t('Рисование недоступно для этого профиля или события.','Painting is unavailable for this profile or event.')
    :wait?t('Следующий ход через ','Next move in ')+wait+t(' с',' s')
    :t('Выбери клетку и цвет.','Choose a cell and color.');
}


async function read(name,args,extra=[]) {
  const signal=AbortSignal.any([readScope.signal,AbortSignal.timeout(12000),...extra]);
  const query=account.id ? friendsRpc(client,name,args,signal) : client.rpc(name,args);
  const {data,error}=await (query.abortSignal ? query.abortSignal(signal) : query);
  if (error) throw error;
  return data;
}
function renderStats(data){
    $('Stats').textContent=t('Ходов ','Moves ')+data.total+t(' · Участников ',' · Players ')+data.players+
      (account.id?t(' · Мои ',' · Mine ')+data.mine+t(' · Место ',' · Rank ')+(data.place||'—'):'');
    $('Leaders').replaceChildren(...data.leaders.map(row=>{
      const el=document.createElement('li');
      el.textContent='#'+row.place+' '+(row.username?(row.avatar||'')+' @'+row.username:t('Участник','Player'))+' · '+row.score;
      return el;
    }));
}
let lastStats=null,scoredAt=0, rankedRevision=-1, rankingRead, rankKey;
async function stats(){
  if (!event || !visible() || navigator.onLine===false) return;
  const key=[event.eventId,event.revision,expanded].join(':');
  if(rankKey===key) return;
  rankKey=key;
  clearTimeout(rankTimer);rankTimer=null;
  rankingRead?.abort();
  rankingRead=new AbortController();
  const ticket=++ranking;
  try {
    const id=event.eventId, revision=event.revision;
    const data=await read('pixel_stats',{p_event:id,p_limit:expanded?10:3},[rankingRead.signal]);
    if (ticket!==ranking || event?.eventId!==id) return;
    rankedRevision=revision;
    scoredAt=performance.now();
    lastStats=data;
    renderStats(data);
  } catch {
    if (ticket===ranking) {
      lastStats=false;
      $('Stats').textContent=t('Рейтинг временно недоступен.','Rankings unavailable.');
      $('Leaders').replaceChildren();
      rankedRevision=-1;
    }
  } finally {
    if(ticket===ranking) rankKey=null;
  }
}
$('More').onclick=()=>{
  expanded=!expanded;
  $('More').textContent=expanded?t('Свернуть','Show top 3'):t('Показать ТОП-10','Show top 10');
  $('More').setAttribute('aria-expanded',String(expanded));
  void stats();
};

let checking=false,connected=false,subscribedTo,stop,buffer=[],missed=false,discover=false;
let lastCreated, rankTimer, readScope=new AbortController(),lastPlaced=null,detached=false;
const visible=()=>!document.hidden && !detached;
function resume(){
  clearTimeout(timer);
  if(!visible() || !account || writing || checking || navigator.onLine===false) return;
  // A closed board is immutable apart from moderation. When streaming,
  // heartbeat reconciliation is still a delta, never another large image.
  if(!connected && online && ['finished','archived'].includes(event?.status)) return;
  const delay=failures?Math.min(60000,3000*2**Math.min(5,failures)):
    connected?120000:event?.status==='active'?12000:45000;
  timer=setTimeout(()=>sync(),delay);
}
function paint(cells) {
  for(const [x,y,index] of cells) {
    if(index===-1) pixels.clearRect(x,y,1,1);
    else {pixels.fillStyle=event.palette[index];pixels.fillRect(x,y,1,1);}
  }
}
function title(){
  $('Game').dataset.revision=String(event?.revision??'');
  $('Game').dataset.stream=connected?'connected':'fallback';
  $('Event').textContent=event?
    event.title+' · '+event.size+'×'+event.size+' · '+event.cooldown+t(' с между ходами',' s per move')+
    (client.simulatedOpponent?t(' · Другие игроки имитируются',' · Other players are simulated'):''):
    t('События пока нет','No current event');
}
function rankLater(){
  if(rankTimer || !visible() || !event || event.revision===rankedRevision) return;
  rankTimer=setTimeout(()=>{
    rankTimer=null;
    if(visible() && online && event && event.revision!==rankedRevision) void stats();
  },Math.max(1000,30000-performance.now()+scoredAt));
}
function shutdown(){
  stop?.(); stop=null; connected=false; subscribedTo=undefined;
  $('Game').dataset.stream='closed';
  clearTimeout(timer); clearTimeout(rankTimer); rankTimer=null;
  clearTimeout(countdown); clearTimeout(initialSync);
  rankingRead?.abort(); rankKey=null;
  buffer=[]; missed=discover=false;lastCreated=null;
  readScope.abort(); readScope=new AbortController();
  if(checking) { ++sequence; checking=false; }
  ++ranking;
}
function ingest(message){
  if(!visible() || !connected) return;
  if(checking || writing){
    if(buffer.length<128) buffer.push(message); else missed=true;
    return;
  }
  const delta=classifyDelta(event,message);
  if(delta==='ignore') return;
  if(delta==='discover' || delta==='gap') {
    if(delta==='discover') {
      if(lastCreated===message.data) return;
      lastCreated=message.data;
      discover=true;
    }
    void sync(); return;
  }
  const previous=event.status;
  event.revision=delta.revision;
  event.status=delta.status;
  event.cooldown=delta.cooldown;
  if(lastPlaced!==null) next=Math.max(0,lastPlaced+event.cooldown*1000);
  if(delta.fullBoard || event.status!=='active') event.canPlay=false;
  paint(delta.cells);
  title(); draw(); update(); rankLater();
  if(previous==='paused' && event.status==='active') void sync();
  if(event.status==='archived') {discover=true;void sync();}
}
function listen(){
  if(!openStream || !visible() || stop || !account || navigator.onLine===false) return;
  stop=openStream({
    ready(grant){
      connected=true;
      subscribedTo=grant.eventId;
      discover=(event?.eventId??null)!==subscribedTo;
      // Close the initial GET -> subscribe window on every attachment.
      if(checking || writing) missed=true;
      else void sync();
    },
    receive:ingest,
    offline(){
      const lost=connected;
      connected=false;
      $('Game').dataset.stream='fallback';
      // Failed handshakes must not keep postponing the fallback poll.
      if(lost) resume();
    }
  });
}
async function sync(force=false) {
  if (!account || writing || checking || !visible() || navigator.onLine===false) return;
  clearTimeout(timer);
  checking=true;
  const ticket=++sequence;
  const find=discover || (event && ['finished','archived'].includes(event.status) && (force || !connected));
  discover=false;
  try {
    const last=find?null:event;
    const data=await read('pixel_board',{p_event:last?.eventId??null,p_since:last?.revision??null});
    if (ticket!==sequence) return;
    const changed=data?.eventId!==event?.eventId;
    const becameClosed=last && ['active','paused'].includes(last.status) &&
      ['finished','archived'].includes(data?.status);
    if(!changed && data && data.revision<event.revision) throw Error('Stale cursor');
    event=data;
    if (changed) { ++ranking; rankKey=null; rankingRead?.abort(); rankedRevision=-1; resetBoard(data); say(''); lastPlaced=null; }
    if (data) {
      const until=data.nextAt?Date.parse(data.nextAt)-Date.parse(data.serverTime):0;
      lastPlaced=data.nextAt?performance.now()+until-data.cooldown*1000:null;
      next=until>0?performance.now()+until:0;
      if(data.full) pixels.clearRect(0,0,data.size,data.size);
      paint(data.cells);
      if(force || changed || rankedRevision<0) void stats();
      else rankLater();
    }
    title();online=true;failures=0;draw();
    if(connected && (event?.eventId??null)!==subscribedTo) {
      stop?.(); stop=null;connected=false;
    }
    if(becameClosed && openStream) discover=true;
    listen();
  } catch {
    if (ticket!==sequence) return;
    if(find) discover=true;
    failures++; online=false;
    if(!event){$('Event').dataset.ru='Не удалось получить поле.';$('Event').dataset.en='Board unavailable.';$('Event').textContent=t($('Event').dataset.ru,$('Event').dataset.en);}
  } finally {
    if(ticket===sequence){
      checking=false;loaded=true;update();resume();
      const backlog=buffer;buffer=[];
      if(online && connected) for(const item of backlog) ingest(item);
      if(online && (missed || discover)) {missed=false;void sync();}
    }
  }
}
$('Refresh').onclick=()=>sync(true);
const errors=()=>({
  EVENT_PAUSED:t('Событие приостановлено.','Event paused.'),
  EVENT_CLOSED:t('Событие завершено.','Event finished.'),
  EVENT_FULL:t('Достигнут предел ходов.','Move limit reached.'),
  COOLDOWN:t('Дождись следующего хода.','Please wait for your next move.'),
  PROFILE_REQUIRED:t('Проверь доступ и профиль.','Check your profile and access.'),
  INVALID_COLOR:t('Выбери цвет из палитры.','Choose a palette color.'),
  INVALID_CELL:t('Выбери клетку на поле.','Choose a cell on the board.'),
  REQUEST_CONFLICT:t('Ход уже учтён с другими параметрами.','This request already recorded a different move.'),
});
$('Place').onclick=async()=>{
  if ($('Place').disabled || !account?.id || !selected || !event?.canPlay || !online || writing) return;
  if(checking || !visible()) return;
  const who=account, id=event.eventId;
  const {x,y}=selected;
  if (!pending || pending.p_event!==id || pending.p_x!==x || pending.p_y!==y || pending.p_color!==color) {
    pending={p_event:id,p_x:x,p_y:y,p_color:color,p_request:crypto.randomUUID()};
  }
  writing=true; checking=false; ++sequence; clearTimeout(timer);
  say(''); update();
  try {
    const {data,error}=await friendsRpc(client,'pixel_place',pending,AbortSignal.timeout(12000));
    if (who!==account) return;
    if (error || !Number.isInteger(data?.revision)) throw error;
    next=performance.now()+event.cooldown*1000;
    pending=null;
    say(()=>t('Пиксель сохранён.','Pixel saved.'));
  } catch (error) {
    if (who!==account) return;
    const code=error?.message;
    const known=Object.hasOwn(errors(),code);
    if (known) pending=null;
    else online=false;
    say(()=>known?errors()[code]:t('Нет подтверждения. Проверь поле и повтори тот же ход.','Unconfirmed. Check the board and retry the same move.'));
  } finally {
    if (who===account) {
      writing=false;
      update();
      void sync(true);
    }
  }
};
observeFriendsAuth(client,(_,session)=>{
  const id=session?.user?.id||null;
  if (account?.id===id) return;
  shutdown(); lastPlaced=null;
  account={id}; ++sequence; ++ranking;
  checking=writing=online=loaded=false;
  event=null;
  resetBoard(null); draw(); say(''); update();
  initialSync=setTimeout(()=>sync(true),0);
});
function suspend(){shutdown();online=false;update();}
function wake(){
  if(visible() && account && navigator.onLine!==false) {
    if(event && ['finished','archived'].includes(event.status)) discover=true;
    void sync();
  }
}
document.addEventListener('visibilitychange',()=>document.hidden?suspend():wake());
window.addEventListener('pagehide',()=>{detached=true;suspend();});
window.addEventListener('pageshow',e=>{if(e.persisted){detached=false;wake();}});
window.addEventListener('offline',suspend);
window.addEventListener('online',wake);

window.addEventListener('dsv:languagechange',()=>{
  update(); if(event||loaded)title();
  $('Result').textContent=result();
  $('More').textContent=expanded?t('Свернуть','Show top 3'):t('Показать ТОП-10','Show top 10');
  if(lastStats)renderStats(lastStats);else if(lastStats===false)$('Stats').textContent=t('Рейтинг временно недоступен.','Rankings unavailable.');
  [...$('Palette').children].forEach((b,i)=>b.setAttribute('aria-label',t('Цвет ','Color ')+(i+1)+' '+b.title));
});
