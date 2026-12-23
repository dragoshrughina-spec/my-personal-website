// Shipped only by --rooms-check. Never accept a project URL or role from a query string.
import {projectUrl} from './preview-config.js';
import {client} from './community-session.js';
import {observeFriendsAuth,friendsRpc,callGameRoom,isRoomUuid} from './friend-session.js';

const byId=id=>document.getElementById(id), controls=byId('controls'), status=byId('status');
const games=['xo','battleship'], store='dsv.rooms.hosted-check.v1';
let actor=null, generation=0, ready=false, busy=false;
const show=s=>{status.textContent=s;};
function clear(){byId('room').value='';byId('peer').value='';byId('code').value='';}
function remember(game,id){try{sessionStorage.setItem(store,JSON.stringify({actor,game,id}));}catch{}}
function restore(){
  try {const r=JSON.parse(sessionStorage.getItem(store));
    if(r?.actor===actor && games.includes(r.game) && isRoomUuid(r.id))return r;
  } catch{} return null;
}
async function action(name) {
  if(!actor || !ready || busy)return;
  const current=generation, game=byId('game').value;
  if(!games.includes(game))return;
  const args={action:name,game};
  if(name==='join')args.code=byId('code').value.trim();
  if(name==='invite')args.peer=byId('peer').value.trim();
  if(['get','accept','decline','cancel'].includes(name))args.room=byId('room').value.trim();
  if(name!=='get')args.request=crypto.randomUUID();
  busy=true;controls.disabled=true;
  try {
    const r=await callGameRoom(client,args,AbortSignal.timeout(12000));
    if(current!==generation)return;
    if(!r.ok){show('Не выполнено: '+r.code);return;}
    const d=r.data;byId('room').value=d.roomId;remember(game,d.roomId);
    show('Состояние: '+d.status+' · Комната: '+d.roomId+(d.code?' · Код: '+d.code:''));
  } catch {if(current===generation)show('Ответ не получен. Проверь состояние перед повторной отправкой.');}
  finally {if(current===generation){busy=false;controls.disabled=!ready;}}
}
byId('roomForm').addEventListener('submit',event=>{event.preventDefault();if(event.submitter?.value)void action(event.submitter.value);});
if(projectUrl!=='https://udsvbdusippbtoppkteq.supabase.co'||!client)show('Настрой тестовый проект Preview. Действия отключены.');
else observeFriendsAuth(client,(_event,session)=>{
  const id=session?.user?.id||null;
  if(id===actor && generation>0)return;
  const current=++generation;actor=id;ready=false;busy=false;controls.disabled=true;clear();
  if(!id){show('Войди в тестовый аккаунт.');return;}
  // Do not run asynchronous auth methods inside the Supabase auth callback.
  setTimeout(async()=>{
    try {
      if(current!==generation)return;
      const result=await friendsRpc(client,'room_invites',{},AbortSignal.timeout(12000));
      if(current!==generation)return;
      if(result?.error || !Array.isArray(result?.data))throw Error();
      // Both RPCs must actually be visible to this JWT before any write is enabled.
      const probe=await callGameRoom(client,{action:'get',game:'xo',room:crypto.randomUUID()},AbortSignal.timeout(12000));
      if(current!==generation)return;
      if(!probe.ok && probe.code!=='NOT_FOUND')throw Error();
      ready=true;controls.disabled=false;show('Сервер комнат доступен.');
      const saved=restore();if(saved){byId('game').value=saved.game;byId('room').value=saved.id;await action('get');}
    } catch {if(current===generation){ready=false;controls.disabled=true;show('Комнаты недоступны. Проверь миграции, вход и профиль.');}}
  },0);
});
