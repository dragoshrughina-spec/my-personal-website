import {selectXoView} from './tic-tac-toe-local.js';
import { socialText as t } from '../js/social-locale.js';
import {
  observeFriendsAuth, friendsRpc, callGameRoom, localizeRoomError,
  parseJoinHash, buildJoinUrl, copyRoomText, clearJoinHash, isRoomCode, isRoomUuid,
  isPreviewRoomsEnv, saveGameRoomPointer, loadGameRoomPointer, clearGameRoomPointer,
} from '../js/friend-session.js';

const $=id=>document.getElementById(id);
let infoLabels;
function setInfo(format){
  // Capture only rendered UI strings, not room/account objects. Changing language never reruns room actions.
  infoLabels=[format((ru)=>ru),format((_,en)=>en)];
  $('netInfo').textContent=t(...infoLabels);
}
const storage=(()=>{try{return window.sessionStorage;}catch{return null;}})();
let api,uid,room,unsubscribe,current,busy=false;
let previewClient=null,previewActor=null,previewRoom=null,previewPoll=null,pendingLink=null;
// Named invitations are not room codes: only participants can even read the match.
function readDirect(search){
  const q=new URLSearchParams(search);
  if(!q.has('room')&&!q.has('invite'))return null;
  const room=q.get('room'),invite=q.get('invite');
  if(!isRoomUuid(room)||q.getAll('room').length!==1||q.getAll('invite').length>1||
      (q.has('invite')&&!isRoomUuid(invite))||[...q.keys()].some(k=>!['room','invite'].includes(k))||location.hash)return {invalid:true};
  return {room:room.toLowerCase(),invite:invite?.toLowerCase()||null};
}
let directRoute=readDirect(location.search),friendPrompt=null;
function clearDirect(){friendPrompt=null;if(directRoute){directRoute=null;history.replaceState(null,'',location.pathname);}}
const lines=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const win=b=>lines.find(l=>b[l[0]]!=='-'&&l.every(i=>b[i]===b[l[0]]));
const ended=b=>!!win(b)||!b.includes('-');
const empty='---------'; const pack=b=>Object.fromEntries([...b].map((v,i)=>['c'+i,v])); const unpack=r=>Array.from({length:9},(_,i)=>r.board['c'+i]).join('');
const symbol=(r,u)=>!r?null:r.x===u?(r.round%2===0?'X':'O'):r.o===u?(r.round%2===0?'O':'X'):null;
const buttons=Array.from({length:9},(_,i)=>{const b=document.createElement('button');b.className='cell';b.setAttribute('aria-label',t('Клетка ','Cell ')+(i+1));b.disabled=true;b.onclick=()=>handleCellClick(i);$('netBoard').append(b);return b});

function useServerRooms(){
  return isPreviewRoomsEnv()||Boolean(directRoute);
}
function stopPreviewPoll(){clearTimeout(previewPoll);previewPoll=null;}
function showNetPanel(){selectXoView('online');}

function renderPreview(){
  const pr=previewRoom,st=pr?.state;
  const b=st?st.board.map(c=>c||'-').join(''):empty;
  const w=st?win(b):null;
  buttons.forEach((el,i)=>{
    el.textContent=b[i]==='X'?'✕':b[i]==='O'?'◯':'';
    el.className='cell '+(b[i]==='-'?'':b[i].toLowerCase())+(w?.includes(i)?' win':'');
    el.disabled=busy||!st||Boolean(st.result)||st.turn!==st.mark||b[i]!=='-';
  });
  $('copyRoomLink').hidden=!(pr?.status==='waiting'&&pr.roomId&&pr.code);
  $('leaveRoom').hidden=!pr;
  $('createRoom').disabled=busy||Boolean(pr);
  $('joinRoom').disabled=busy||Boolean(pr);
  $('netAgain').hidden=!(st&&st.result);
  $('netAgain').disabled=busy;
  if(!pr){$('netStatus').textContent='';return;}
  if(pr.status==='waiting'&&pr.via==='friend'){$('netStatus').textContent=t('Ожидаем ответа друга.','Waiting for your friend.');return;}
  if(pr.status==='waiting'){$('netStatus').textContent=t('Ждём соперника по коду…','Waiting for opponent by code…');return;}
  if(!st){$('netStatus').textContent=t('Загружаем партию…','Loading match…');return;}
  const resText=st.result==='draw'?t('Ничья 🤝','Draw 🤝'):st.result?(st.result===st.mark?t('Ты победил! 🎉','You won! 🎉'):t('Соперник победил!','Opponent won!')):st.turn===st.mark?t('Твой ход (','Your turn (')+st.mark+')':t('Ход соперника','Opponent’s turn');
  $('netStatus').textContent=t('Ты ','You ')+st.mark+' · '+resText;
}

function render(){
  if(useServerRooms()) return renderPreview();
  const r=current,b=r?unpack(r):empty,me=symbol(r,uid),turn=b.split('X').length===b.split('O').length?'X':'O',w=win(b);
  buttons.forEach((el,i)=>{el.textContent=b[i]==='X'?'✕':b[i]==='O'?'◯':'';el.className='cell '+(b[i]==='-'?'':b[i].toLowerCase())+(w?.includes(i)?' win':'');el.disabled=busy||!r?.o||ended(b)||me!==turn||b[i]!=='-'});
  $('copyRoomLink').hidden=true;
  $('netAgain').hidden=!r?.o||!ended(b);$('netAgain').disabled=busy;
  $('netStatus').textContent=!r?'':!r.o?t('Ждём друга…','Waiting for a friend…'):w?(b[w[0]]===me?t('Ты победил! 🎉','You won! 🎉'):t('Друг победил!','Friend won!')):ended(b)?t('Ничья 🤝','Draw 🤝'):me===turn?t('Твой ход (','Your turn (')+me+')':t('Ход друга','Friend’s turn');
  if(r?.o)$('netStatus').textContent=t('Партия ','Round ')+(r.round+1)+' · '+t('Ты ','You ')+me+' · '+$('netStatus').textContent;
}

async function ensurePreviewClient(){
  if(previewClient) return previewClient;
  const mod=await import('../js/community-session.js');
  previewClient=mod?.client||null;
  if(previewClient?.auth?.onAuthStateChange){
    await new Promise(resolve=>{
      let settled=false;
      observeFriendsAuth(previewClient,(_ev,session)=>{
        const nextId=session?.user?.id||null;
        if(previewActor&&nextId!==previewActor){
          clearDirect();clearGameRoomPointer(storage,'xo');
          leavePreview({cancelServer:false});
          pendingLink=null;
          renderJoinConfirm();
        }
        previewActor=nextId;
        if(!settled){settled=true;resolve();}
      });
    });
  }
  return previewClient;
}

function renderJoinConfirm(){
  const box=$('netJoinConfirm');
  if(!box) return;
  box.hidden=!pendingLink&&!friendPrompt;
  if(friendPrompt){$('netJoinConfirmText').textContent=t('Друг приглашает сыграть в крестики-нолики. Принять приглашение?','Your friend invited you to play Tic-Tac-Toe. Accept the invitation?');$('netJoinConfirmBtn').textContent=t('Принять','Accept');$('netJoinCancelBtn').textContent=t('Отклонить','Decline');return;}
  $('netJoinConfirmBtn').textContent=t('Войти в комнату','Confirm join');$('netJoinCancelBtn').textContent=t('Отмена','Cancel');
  if($('netJoinConfirmText')) {
    $('netJoinConfirmText').textContent=pendingLink
      ? t('Открыта ссылка в комнату Крестиков-ноликов. Подтверди вход.','Opened a Tic-Tac-Toe room link. Confirm to join.')
      : '';
  }
}

function schedulePreviewPoll(){
  stopPreviewPoll();
  if(!previewRoom||$('netPanel').hidden||document.hidden||navigator.onLine===false) return;
  if(previewRoom.status==='waiting'){
    previewPoll=setTimeout(()=>void pollPreviewRoom(),3000);
  }else if(previewRoom.state&&!previewRoom.state.result&&previewRoom.state.turn!==previewRoom.state.mark){
    previewPoll=setTimeout(()=>void syncPreviewBoard(),3500);
  }
}

async function syncPreviewBoard(){
  if(!previewRoom?.inviteId||!previewClient) return;
  const target=previewRoom;
  try{
    const {data,error}=await friendsRpc(previewClient,'friend_room',{p_invite_id:target.inviteId},AbortSignal.timeout(12000));
    if(previewRoom!==target) return;
    if(error||!data) throw error||Error('UNAVAILABLE');
    if(target.roomId&&String(data.roomId||'').toLowerCase()!==target.roomId) throw Error('NOT_FOUND');
    target.state=data;
    target.status=data.result?'finished':'playing';
    if(data.result) clearGameRoomPointer(storage,'xo');
    else if(previewActor&&target.roomId) saveGameRoomPointer(storage,'xo',previewActor,{roomId:target.roomId,inviteId:target.inviteId,via:target.via||'code'});
    renderPreview();
    schedulePreviewPoll();
  }catch(err){
    if(previewRoom!==target) return;
    const code=err?.code==='P0001'?err.message:(err?.code||err?.message||'UNAVAILABLE');
    setInfo(tr=>localizeRoomError(code,tr));
    if(['NOT_FOUND','EXPIRED','AUTH_REQUIRED','PROFILE_REQUIRED','FORBIDDEN','BLOCKED'].includes(code)){
      await leavePreview({cancelServer:false,keepInfo:true});
    }else schedulePreviewPoll();
  }
}

async function pollPreviewRoom(){
  if(!previewRoom?.roomId||!previewClient||previewRoom.status!=='waiting') return;
  const target=previewRoom;
  const res=await callGameRoom(previewClient,{action:'get',game:'xo',room:target.roomId},AbortSignal.timeout(12000));
  if(previewRoom!==target) return;
  if(!res.ok){
    if(['NOT_FOUND','EXPIRED','ROUND_CLOSED','AUTH_REQUIRED','PROFILE_REQUIRED'].includes(res.code)){
      setInfo(tr=>localizeRoomError(res.code,tr));
      leavePreview({cancelServer:false,keepInfo:true});
      return;
    }
    schedulePreviewPoll();
    return;
  }
  const data=res.data;
  if(data.status==='waiting'){
    if(data.code) target.code=data.code;
    schedulePreviewPoll();
    return;
  }
  if(['playing','finished'].includes(data.status)&&isRoomUuid(data.inviteId)){
    if(target.via==='friend'&&target.inviteId!==data.inviteId){await leavePreview({cancelServer:false});return;}
    target.status=data.status;
    target.inviteId=data.inviteId.toLowerCase();
    target.code=null;
    setInfo(tr=>tr('Соперник вошёл в комнату.','Opponent joined the room.'));
    saveGameRoomPointer(storage,'xo',previewActor,{roomId:target.roomId,inviteId:target.inviteId,via:target.via||'code'});
    await syncPreviewBoard();
    return;
  }
  setInfo(tr=>data.status==='expired'?localizeRoomError('EXPIRED',tr):tr('Ожидание комнаты завершено.','Room waiting ended.'));
  leavePreview({cancelServer:false,keepInfo:true});
}

async function enterPreview({create=false,code='',roomId=null}){
  if(busy||previewRoom) return;
  busy=true;renderPreview();
  try{
    const client=await ensurePreviewClient();
    if(!client||!previewActor){
      setInfo(tr=>localizeRoomError('AUTH_REQUIRED',tr));
      return;
    }
    const request=crypto.randomUUID();
    if(create){
      const res=await callGameRoom(client,{action:'create',game:'xo',request},AbortSignal.timeout(15000));
      if(!res.ok){setInfo(tr=>localizeRoomError(res.code,tr));return;}
      const data=res.data;
      previewRoom={roomId:data.roomId.toLowerCase(),code:data.code||null,inviteId:data.inviteId||null,status:data.status,state:null};
      saveGameRoomPointer(storage,'xo',previewActor,{roomId:previewRoom.roomId,inviteId:previewRoom.inviteId,via:'code'});
      setInfo(tr=>tr('Код комнаты: ','Room code: ')+previewRoom.code+tr(' — отправь другу или скопируй ссылку',' — share with a friend or copy the link'));
      renderPreview();
      schedulePreviewPoll();
    }else{
      const normalized=String(code||'').trim();
      if(!isRoomCode(normalized)){setInfo(tr=>localizeRoomError('INVALID_CODE',tr));return;}
      const params={action:'join',game:'xo',code:normalized,request};
      if(roomId) params.room=roomId;
      const res=await callGameRoom(client,params,AbortSignal.timeout(15000));
      if(!res.ok){setInfo(tr=>localizeRoomError(res.code,tr));return;}
      const data=res.data;
      pendingLink=null;renderJoinConfirm();
      $('roomInput').value='';
      previewRoom={roomId:data.roomId.toLowerCase(),code:null,inviteId:data.inviteId.toLowerCase(),status:'playing',state:null};
      saveGameRoomPointer(storage,'xo',previewActor,{roomId:previewRoom.roomId,inviteId:previewRoom.inviteId,via:'code'});
      setInfo(tr=>tr('Вход в серверную комнату выполнен.','Joined server room.'));
      await syncPreviewBoard();
    }
  }catch{
    // Never silently fall back to legacy Firebase in Preview or #join mode.
    setInfo(tr=>localizeRoomError('UNAVAILABLE',tr));
  }finally{busy=false;renderPreview();}
}

async function movePreview(i){
  if(busy||!previewRoom?.inviteId||!previewRoom.state||!previewClient) return;
  busy=true;renderPreview();
  try{
    const {data,error}=await friendsRpc(previewClient,'play_friend_move',{
      p_invite_id:previewRoom.inviteId,p_cell:i,p_revision:previewRoom.state.revision
    },AbortSignal.timeout(12000));
    if(error){
      if(['STALE_REVISION','GAME_OVER','WRONG_TURN','OCCUPIED'].includes(error.message)){await syncPreviewBoard();return;}
      throw error;
    }
    previewRoom.state=data;
    previewRoom.status=data.result?'finished':'playing';
    if(data.result) clearGameRoomPointer(storage,'xo');
    renderPreview();
    schedulePreviewPoll();
  }catch(err){
    const code=err?.code==='P0001'?err.message:(err?.code||err?.message||'UNAVAILABLE');
    setInfo(tr=>localizeRoomError(code,tr));
  }finally{busy=false;renderPreview();}
}

async function leavePreview({cancelServer=true,keepInfo=false}={}){
  stopPreviewPoll();
  const prev=previewRoom;
  if(cancelServer&&prev?.status==='waiting'&&prev.roomId&&previewClient){
    busy=true;
    renderPreview();
    try{
      const res=await callGameRoom(previewClient,{action:'cancel',game:'xo',room:prev.roomId,request:crypto.randomUUID()},AbortSignal.timeout(12000));
      if(previewRoom!==prev || prev.status!=='waiting') return;
      if(!res.ok && !['NOT_FOUND','EXPIRED'].includes(res.code)){
        setInfo(tr=>localizeRoomError(res.code,tr));
        await pollPreviewRoom();
        return;
      }
    }finally{busy=false;renderPreview();}
  }
  previewRoom=null;clearDirect();
  clearGameRoomPointer(storage,'xo');
  if(!keepInfo) setInfo(tr=>'');
  renderPreview();
}

function consumeJoinHash(){
  if(directRoute)return; // Ambiguous direct query + code fragment never becomes a code join.
  const parsed=parseJoinHash(location.hash);
  if(!parsed) return;
  clearJoinHash();
  if(!isPreviewRoomsEnv()) return;
  showNetPanel();
  if(!parsed.ok){
    pendingLink=null;renderJoinConfirm();
    setInfo(tr=>localizeRoomError('INVALID_LINK',tr));
    return;
  }
  if(parsed.game!=='xo'){
    pendingLink=null;renderJoinConfirm();
    setInfo(tr=>tr('Эта ссылка для Морского боя. Открой её на странице Морского боя.','This link is for Battleship. Open it on the Battleship page.'));
    return;
  }
  // A second invitation can change only the fragment of this very page.
  // Retire the finished board, but never discard a live game implicitly.
  if(previewRoom?.status==='finished') void leavePreview({cancelServer:false});
  if(busy||previewRoom){
    pendingLink=null;
    renderJoinConfirm();
    setInfo(tr=>tr('Сначала выйди из текущей комнаты и открой ссылку снова.','Leave the current room first, then open the link again.'));
    return;
  }
  pendingLink={roomId:parsed.roomId,code:parsed.code};
  setInfo(tr=>'');
  renderJoinConfirm();
}

async function readDirectRoom(client,route,actor){
  showNetPanel();friendPrompt=null;renderJoinConfirm();
  const unavailable=()=>{setInfo(tr=>localizeRoomError('NOT_FOUND',tr));renderPreview();};
  if(route.invalid){unavailable();return;}
  if(!actor){setInfo(tr=>tr('Войди в аккаунт, которому адресовано приглашение.','Sign in to the account that received this invitation.'));return;}
  if(client?.roomAdmission!=='game_room'){unavailable();return;}
  const res=await callGameRoom(client,{action:'get',game:'xo',room:route.room},AbortSignal.timeout(10000));
  if(route!==directRoute||actor!==previewActor)return;
  const d=res.data;
  if(!res.ok||d?.roomId!==route.room||![1,2].includes(d.seat)||
     (route.invite?(d.via!=='friend'||d.inviteId!==route.invite):d.via!=='code')||
     !['playing','waiting','finished'].includes(d.status)){unavailable();return;}
  if(d.status==='waiting'&&d.via==='friend'&&d.seat===2){
    friendPrompt={route,actor};setInfo(tr=>'');renderJoinConfirm();return;
  }
  previewRoom={roomId:d.roomId,inviteId:d.inviteId||null,code:d.code||null,status:d.status,via:d.via,peer:d.peer||null,state:null};
  saveGameRoomPointer(storage,'xo',actor,previewRoom);
  if(d.status==='waiting'){
    setInfo(tr=>d.via==='friend'?tr('Личное приглашение другу.','Private invitation to your friend.'):tr('Код комнаты: ','Room code: ')+(d.code||''));
    renderPreview();schedulePreviewPoll();return;
  }
  await syncPreviewBoard();
}
async function answerDirect(action){
  const p=friendPrompt;if(!p||busy||p.route!==directRoute||p.actor!==previewActor)return;
  busy=true;$('netJoinConfirmBtn').disabled=$('netJoinCancelBtn').disabled=true;
  try{
    const res=await callGameRoom(previewClient,{action,game:'xo',room:p.route.room,request:crypto.randomUUID()},AbortSignal.timeout(10000));
    if(p!==friendPrompt||p.actor!==previewActor)return;
    if(!res.ok){friendPrompt=null;renderJoinConfirm();setInfo(tr=>localizeRoomError(res.code,tr));return;}
    if(action==='decline'){clearDirect();renderJoinConfirm();setInfo(tr=>tr('Приглашение отклонено.','Invitation declined.'));return;}
    await readDirectRoom(previewClient,p.route,p.actor);
  }finally{busy=false;$('netJoinConfirmBtn').disabled=$('netJoinCancelBtn').disabled=false;renderPreview();}
}

async function restorePreviewIfAny(){
  if((!isPreviewRoomsEnv()&&!directRoute) || pendingLink) return;
  try{
    const client=await ensurePreviewClient();
    if(directRoute){await readDirectRoom(client,directRoute,previewActor);return;}
    if(!client||!previewActor) return;
    const link=client.takeLoginJoin?.('xo',previewActor);
    if(link && !pendingLink){
      pendingLink=link;
      if($('localPanel').hidden) showNetPanel();
      renderJoinConfirm();
      return;
    }
    const saved=loadGameRoomPointer(storage,'xo',previewActor);
    if(!saved?.roomId) return;
    const res=await callGameRoom(client,{action:'get',game:'xo',room:saved.roomId},AbortSignal.timeout(12000));
    if(!res.ok){if(res.code!=='UNAVAILABLE') clearGameRoomPointer(storage,'xo');return;}
    const data=res.data;
    if(saved.via==='friend'&&isRoomUuid(saved.inviteId)&&data.via==='friend'&&data.inviteId===saved.inviteId){
      directRoute={room:data.roomId,invite:data.inviteId};await readDirectRoom(client,directRoute,previewActor);return;
    }
    if(data.status==='waiting'&&data.code){
      if($('localPanel').hidden) showNetPanel();
      previewRoom={roomId:data.roomId.toLowerCase(),code:data.code,inviteId:null,status:'waiting',state:null};
      setInfo(tr=>tr('Код комнаты: ','Room code: ')+data.code+tr(' — отправь другу или скопируй ссылку',' — share with a friend or copy the link'));
      renderPreview();schedulePreviewPoll();
    }else if(data.status==='playing'&&isRoomUuid(data.inviteId)){
      if($('localPanel').hidden) showNetPanel();
      previewRoom={roomId:data.roomId.toLowerCase(),code:null,inviteId:data.inviteId.toLowerCase(),status:'playing',state:null};
      await syncPreviewBoard();
    }else{
      clearGameRoomPointer(storage,'xo');
    }
  }catch{ /* stay cleanly in UI without Firebase fallback */ }
}

// Legacy public Firebase 6-digit X/O rooms (with anonymous guest mode) — untouched on public site.
async function connect(){if(api)return;const [a,d,h]=await Promise.all(['app','database','auth'].map(x=>import('https://www.gstatic.com/firebasejs/11.10.0/firebase-'+x+'.js')));const app=a.initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'});const auth=h.getAuth(app);await auth.authStateReady();if(!auth.currentUser)await h.signInAnonymously(auth);uid=auth.currentUser.uid;api={...d,db:d.getDatabase(app)};}
function leave(){if(useServerRooms()) return void leavePreview({cancelServer:true});unsubscribe?.();unsubscribe=null;room=null;current=null;setInfo(tr=>'');$('leaveRoom').hidden=true;$('createRoom').disabled=false;$('joinRoom').disabled=false;render()}
function watch(code){room=code;setInfo(tr=>tr('Код комнаты: ','Room code: ')+code+tr(' — отправь другу',' — share with a friend'));$('leaveRoom').hidden=false;$('createRoom').disabled=true;$('joinRoom').disabled=true;unsubscribe=api.onValue(api.ref(api.db,'rooms/'+code),s=>{current=s.val();render()},e=>{$('netStatus').textContent=e.message})}
async function enter(create){
 if(useServerRooms()) return enterPreview({create,code:$('roomInput').value});
 if(busy||room)return;busy=true;
 try{
  await connect();
  const code=create?Array.from(crypto.getRandomValues(new Uint32Array(6)),n=>String(n%10)).join(''):$('roomInput').value.trim();
  if(!/^\d{6}$/.test(code))throw Error(t('Введи 6 цифр','Enter 6 digits'));
  const ref=api.ref(api.db,'rooms/'+code);
  const r=(await api.get(ref)).val();
  if(create){
   if(r)throw Error(t('Код уже занят. Создай комнату ещё раз.','Code already taken. Create a room again.'));
   await api.set(ref,{x:uid,o:'',board:pack(empty),round:0});
  }else{
   if(!r)throw Error(t('Комната не найдена. Проверь код.','Room not found. Check the code.'));
   if(r.x!==uid&&r.o!==uid){
    if(r.o)throw Error(t('В комнате уже два игрока.','This room already has two players.'));
    await api.set(api.ref(api.db,'rooms/'+code+'/o'),uid);
   }
  }
  watch(code);
 }catch(e){setInfo(tr=>tr('Ошибка: ','Error: ')+e.message)}finally{busy=false;render()}
}
async function act(i){if(busy||!room||!current)return;busy=true;render();try{await api.runTransaction(api.ref(api.db,'rooms/'+room),r=>{if(!r?.o)return;const b=unpack(r),me=symbol(r,uid),turn=b.split('X').length===b.split('O').length?'X':'O';if(!me)return;if(i===null)return ended(b)?{...r,board:pack(empty),round:r.round+1}:undefined;if(ended(b)||turn!==me||b[i]!=='-')return;return {...r,board:pack(b.slice(0,i)+me+b.slice(i+1))}},{applyLocally:false})}catch(e){setInfo(tr=>tr('Ошибка: ','Error: ')+e.message)}finally{busy=false;render()}}
function handleCellClick(i){if(useServerRooms()) return void movePreview(i);return void act(i);}

document.addEventListener('xo-viewchange',()=>{
  if($('netPanel').hidden) stopPreviewPoll();
  else if(previewRoom) schedulePreviewPoll();
});
$('createRoom').onclick=()=>void enter(true);
$('joinRoom').onclick=()=>void enter(false);
$('leaveRoom').onclick=()=>{if(!busy)leave()};
$('netAgain').onclick=async()=>{
  if(!useServerRooms())return void act(null);
  if(!previewRoom||busy)return;
  if(previewRoom.via!=='friend')return void leavePreview({cancelServer:false}).then(()=>enterPreview({create:true}));
  const previous=previewRoom,actor=previewActor;
  if(previous.status!=='finished'||!isRoomUuid(previous.peer))return;
  busy=true;renderPreview();
  try{
    const res=await callGameRoom(previewClient,{action:'invite',game:'xo',peer:previous.peer,request:crypto.randomUUID()},AbortSignal.timeout(10000));
    if(previewRoom!==previous||previewActor!==actor)return;
    if(!res.ok||!isRoomUuid(res.data?.roomId)||!isRoomUuid(res.data?.inviteId)){setInfo(tr=>localizeRoomError(res.code||'NOT_FOUND',tr));return;}
    location.assign('tic-tac-toe.html?room='+res.data.roomId+'&invite='+res.data.inviteId);
  }finally{busy=false;renderPreview();}
};
if($('copyRoomLink')){$('copyRoomLink').onclick=async()=>{if(!previewRoom?.roomId||!previewRoom.code)return;const link=buildJoinUrl('xo',previewRoom.roomId,previewRoom.code);if(!await copyRoomText(link,t))return; setInfo(tr=>tr('Ссылка скопирована. Передай её сопернику.','Invite link copied. Share it with your opponent.'));};}
if($('netJoinConfirmBtn')){$('netJoinConfirmBtn').onclick=()=>{if(friendPrompt)return void answerDirect('accept');if(!pendingLink)return;void enterPreview({create:false,roomId:pendingLink.roomId,code:pendingLink.code});};}
if($('netJoinCancelBtn')){$('netJoinCancelBtn').onclick=()=>{if(friendPrompt)return void answerDirect('decline');pendingLink=null;renderJoinConfirm();setInfo(tr=>tr('Вход по ссылке отменён.','Link join cancelled.'));};}
window.addEventListener('hashchange',consumeJoinHash);
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPreviewPoll();else if(previewRoom)schedulePreviewPoll();});
window.addEventListener('pagehide',stopPreviewPoll);
window.addEventListener('online',()=>{
  if($('netPanel').hidden) return;
  if(previewRoom?.status==='waiting') void pollPreviewRoom();
  else if(previewRoom?.status==='playing') void syncPreviewBoard();
});
consumeJoinHash();
void restorePreviewIfAny();

window.addEventListener('dsv:languagechange',()=>{if(infoLabels)$('netInfo').textContent=t(...infoLabels);renderJoinConfirm();render();});
