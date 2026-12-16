import { client } from './community-session.js';
import { friendsRpc, observeFriendsAuth } from './friend-session.js';
import { socialText as t } from './social-locale.js';

const $ = id => document.getElementById('pixel'+id);
for (const node of document.querySelectorAll('[data-en]')) node.textContent=t(node.textContent,node.dataset.en);
for (const node of document.querySelectorAll('[data-label]')) node.setAttribute('aria-label',t(node.getAttribute('aria-label'),node.dataset.label));
const board = $('Board'), ctx = board.getContext('2d');
const bitmap = document.createElement('canvas'), pixels = bitmap.getContext('2d');
const clamp = (n,lo,hi) => Math.min(hi,Math.max(lo,n));
const pointers = new Map();
let event, account, loaded=false, online=false, color=0, selected, pending, writing=false;
let scale=1, left=0, top=0, gesture, timer, next=0, failures=0, sequence=0, ranking=0, expanded=false;
const say = message => { $('Result').textContent=message; };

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

function update() {
  const wait=Math.max(0,Math.ceil((next-performance.now())/1000));
  const writable=online && event?.status==='active' && event.canPlay && account?.id;
  $('Place').disabled=Boolean(!writable || writing || wait || !selected || pointers.size);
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
setInterval(()=>{if (!document.hidden && next) {update(); if (next<=performance.now()) next=0;}},500);

async function read(name,args) {
  const signal=AbortSignal.timeout(12000);
  const query=account.id ? friendsRpc(client,name,args,signal) : client.rpc(name,args);
  const {data,error}=await (query.abortSignal ? query.abortSignal(signal) : query);
  if (error) throw error;
  return data;
}
let scoredAt=0, rankedRevision=-1;
async function stats(){
  if (!event) return;
  const ticket=++ranking;
  try {
    const id=event.eventId, revision=event.revision;
    const data=await read('pixel_stats',{p_event:id,p_limit:expanded?10:3});
    if (ticket!==ranking || event?.eventId!==id) return;
    rankedRevision=revision;
    scoredAt=performance.now();
    $('Stats').textContent=t('Ходов ','Moves ')+data.total+t(' · Участников ',' · Players ')+data.players+
      (account.id?t(' · Мои ',' · Mine ')+data.mine+t(' · Место ',' · Rank ')+(data.place||'—'):'');
    $('Leaders').replaceChildren(...data.leaders.map(row=>{
      const el=document.createElement('li');
      el.textContent='#'+row.place+' '+(row.username?(row.avatar||'')+' @'+row.username:t('Участник','Player'))+' · '+row.score;
      return el;
    }));
  } catch {
    if (ticket===ranking) {
      $('Stats').textContent=t('Рейтинг временно недоступен.','Rankings unavailable.');
      $('Leaders').replaceChildren();
      rankedRevision=-1;
    }
  }
}
$('More').onclick=()=>{
  expanded=!expanded;
  $('More').textContent=expanded?t('Свернуть','Show top 3'):t('Показать ТОП-10','Show top 10');
  $('More').setAttribute('aria-expanded',String(expanded));
  void stats();
};

let checking=false;
function resume() {
  clearTimeout(timer);
  // Finished boards can contain 40,000 cells. Do not fetch another full
  // snapshot until the user returns to the page or requests a new event.
  if (online && ['finished','archived'].includes(event?.status)) return;
  if (!document.hidden && account && !writing && !checking) {
    const delay=failures?Math.min(60000,3000*2**failures):event?.status==='active'?12000:45000;
    timer=setTimeout(()=>sync(),delay);
  }
}
async function sync(force=false) {
  if (!account || writing || checking || document.hidden) return;
  clearTimeout(timer);
  checking=true;
  const ticket=++sequence;
  try {
    const last=event && ['active','paused'].includes(event.status)?event:null;
    const data=await read('pixel_board',{p_event:last?.eventId??null,p_since:last?.revision??null});
    if (ticket!==sequence) return;
    const changed=data?.eventId!==event?.eventId;
    event=data;
    if (changed) { ++ranking; rankedRevision=-1; resetBoard(data); say(''); }
    if (data) {
      const until=data.nextAt?Date.parse(data.nextAt)-Date.parse(data.serverTime):0;
      next=until>0?performance.now()+until:0;
      if (data.full) pixels.clearRect(0,0,data.size,data.size);
      for (const [x,y,index] of data.cells) {
        if (index===-1) pixels.clearRect(x,y,1,1);
        else { pixels.fillStyle=data.palette[index]; pixels.fillRect(x,y,1,1); }
      }
      $('Event').textContent=data.title+' · '+data.size+'×'+data.size+' · '+data.cooldown+t(' с между ходами',' s per move')+
        (client.simulatedOpponent?t(' · Другие игроки имитируются',' · Other players are simulated'):'');
      if (force || changed || rankedRevision<0 || (rankedRevision!==data.revision && performance.now()-scoredAt>=30000)) void stats();
    } else $('Event').textContent=t('События пока нет','No current event');
    online=true;
    failures=0;
    draw();
  } catch {
    if (ticket!==sequence) return;
    failures++;
    online=false;
    if (!event) $('Event').textContent=t('Не удалось получить поле.','Board unavailable.');
  } finally {
    if (ticket===sequence) { checking=false; loaded=true; update(); resume(); }
  }
}
$('Refresh').onclick=()=>sync(true);
const errors={
  EVENT_PAUSED:t('Событие приостановлено.','Event paused.'),
  EVENT_CLOSED:t('Событие завершено.','Event finished.'),
  EVENT_FULL:t('Достигнут предел ходов.','Move limit reached.'),
  COOLDOWN:t('Дождись следующего хода.','Please wait for your next move.'),
  PROFILE_REQUIRED:t('Проверь доступ и профиль.','Check your profile and access.'),
  INVALID_COLOR:t('Выбери цвет из палитры.','Choose a palette color.'),
  INVALID_CELL:t('Выбери клетку на поле.','Choose a cell on the board.'),
  REQUEST_CONFLICT:t('Ход уже учтён с другими параметрами.','This request already recorded a different move.'),
};
$('Place').onclick=async()=>{
  if ($('Place').disabled || !account?.id || !selected || !event?.canPlay || !online || writing) return;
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
    say(t('Пиксель сохранён.','Pixel saved.'));
  } catch (error) {
    if (who!==account) return;
    const msg=Object.hasOwn(errors,error?.message)?errors[error.message]:null;
    if (msg) pending=null;
    else online=false;
    say(msg || t('Нет подтверждения. Проверь поле и повтори тот же ход.','Unconfirmed. Check the board and retry the same move.'));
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
  account={id}; ++sequence; ++ranking;
  checking=writing=online=loaded=false;
  event=null;
  resetBoard(null); draw(); say(''); update();
  setTimeout(()=>sync(true),0);
});
document.addEventListener('visibilitychange',()=>document.hidden?clearTimeout(timer):sync());
window.addEventListener('offline',()=>{online=false;update();});
window.addEventListener('online',()=>sync(true));
