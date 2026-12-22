import { socialText as t } from '../js/social-locale.js';

const $=id=>document.getElementById(id);
let api,uid,room,unsubscribe,current,busy=false;
const lines=[[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const win=b=>lines.find(l=>b[l[0]]!=='-'&&l.every(i=>b[i]===b[l[0]]));
const ended=b=>!!win(b)||!b.includes('-');
const empty='---------'; const pack=b=>Object.fromEntries([...b].map((v,i)=>['c'+i,v])); const unpack=r=>Array.from({length:9},(_,i)=>r.board['c'+i]).join('');
const symbol=(r,u)=>!r?null:r.x===u?(r.round%2===0?'X':'O'):r.o===u?(r.round%2===0?'O':'X'):null;
const buttons=Array.from({length:9},(_,i)=>{const b=document.createElement('button');b.className='cell';b.setAttribute('aria-label',t('Клетка ','Cell ')+(i+1));b.disabled=true;b.onclick=()=>act(i);$('netBoard').append(b);return b});
function render(){const r=current,b=r?unpack(r):empty,me=symbol(r,uid),turn=b.split('X').length===b.split('O').length?'X':'O',w=win(b);buttons.forEach((el,i)=>{el.textContent=b[i]==='X'?'✕':b[i]==='O'?'◯':'';el.className='cell '+(b[i]==='-'?'':b[i].toLowerCase())+(w?.includes(i)?' win':'');el.disabled=busy||!r?.o||ended(b)||me!==turn||b[i]!=='-'});$('netAgain').hidden=!r?.o||!ended(b);$('netAgain').disabled=busy;$('netStatus').textContent=!r?'':!r.o?t('Ждём друга…','Waiting for a friend…'):w?(b[w[0]]===me?t('Ты победил! 🎉','You won! 🎉'):t('Друг победил!','Friend won!')):ended(b)?t('Ничья 🤝','Draw 🤝'):me===turn?t('Твой ход (','Your turn (')+me+')':t('Ход друга','Friend’s turn');if(r?.o)$('netStatus').textContent=t('Партия ','Round ')+(r.round+1)+' · '+t('Ты ','You ')+me+' · '+$('netStatus').textContent;}
async function connect(){if(api)return;const [a,d,h]=await Promise.all(['app','database','auth'].map(x=>import('https://www.gstatic.com/firebasejs/11.10.0/firebase-'+x+'.js')));const app=a.initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'});const auth=h.getAuth(app);await auth.authStateReady();if(!auth.currentUser)await h.signInAnonymously(auth);uid=auth.currentUser.uid;api={...d,db:d.getDatabase(app)};}
function leave(){unsubscribe?.();unsubscribe=null;room=null;current=null;$('netInfo').textContent='';$('leaveRoom').hidden=true;$('createRoom').disabled=false;$('joinRoom').disabled=false;render()}
function watch(code){room=code;$('netInfo').textContent=t('Код комнаты: ','Room code: ')+code+t(' — отправь другу',' — share with a friend');$('leaveRoom').hidden=false;$('createRoom').disabled=true;$('joinRoom').disabled=true;unsubscribe=api.onValue(api.ref(api.db,'rooms/'+code),s=>{current=s.val();render()},e=>{$('netStatus').textContent=e.message})}
async function enter(create){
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
 }catch(e){$('netInfo').textContent=t('Ошибка: ','Error: ')+e.message}finally{busy=false;render()}
}
async function act(i){if(busy||!room||!current)return;busy=true;render();try{await api.runTransaction(api.ref(api.db,'rooms/'+room),r=>{if(!r?.o)return;const b=unpack(r),me=symbol(r,uid),turn=b.split('X').length===b.split('O').length?'X':'O';if(!me)return;if(i===null)return ended(b)?{...r,board:pack(empty),round:r.round+1}:undefined;if(ended(b)||turn!==me||b[i]!=='-')return;return {...r,board:pack(b.slice(0,i)+me+b.slice(i+1))}},{applyLocally:false})}catch(e){$('netInfo').textContent=t('Ошибка: ','Error: ')+e.message}finally{busy=false;render()}}
$('soloMode').onclick=()=>{$('soloPanel').hidden=false;$('netPanel').hidden=true};$('netMode').onclick=()=>{$('soloPanel').hidden=true;$('netPanel').hidden=false};$('createRoom').onclick=()=>enter(true);$('joinRoom').onclick=()=>enter(false);$('leaveRoom').onclick=()=>{if(!busy)leave()};$('netAgain').onclick=()=>act(null);
