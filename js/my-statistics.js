import { client } from './community-session.js';
const panel=document.getElementById('mineStats');
let version=0;
client.auth.onAuthStateChange((_event,session)=>{
  const current=++version;
  panel.hidden=!session;
  if (!session) return;
  const line=panel.querySelector('p');
  line.textContent='Загрузка…';
  setTimeout(async ()=>{
    const {data,error}=await client.rpc('button_stats');
    if (current!==version) return;
    line.textContent=error?'Не удалось загрузить статистику.':'Нажатия: '+data.mine+' · Место: '+(data.place ?? '—');
  },0);
});
