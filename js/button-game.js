import { client } from './community-session.js';

const el = id => document.getElementById(id);
const button = el('pointButton');
let identity;
let generation = 0;
let confirmed = 0;
let pending = 0;
let batch;
let busy = false;
let timer;
let expanded = false;
let leaders = [];

function draw() {
  el('myClicks').textContent = confirmed + pending;
  el('saveClicks').textContent = pending ? 'Ожидают сохранения: ' + pending : 'Сохранено';
}
function ranking() {
  const list = el('leaders');
  list.replaceChildren();
  leaders.slice(0, expanded ? 10 : 3).forEach((row, i) => {
    const item = document.createElement('li');
    item.textContent = (['🥇','🥈','🥉'][i] || (i+1)+'.') + ' ' + (row.owner ? '👑 ' : '') + row.avatar + ' @' + row.username + ' · ' + row.score;
    list.append(item);
  });
  el('moreRanks').textContent = expanded ? 'Свернуть' : 'Показать ТОП-10';
  el('moreRanks').setAttribute('aria-expanded', String(expanded));
}
async function read(g) {
  const {data,error} = await client.rpc('button_stats');
  if (g !== generation) return;
  if (error) throw error;
  confirmed = data.mine;
  el('totalClicks').textContent = data.total;
  el('myPlace').textContent = data.place ?? '—';
  leaders = data.leaders;
  ranking();
  draw();
}
async function flush() {
  timer = null;
  if (busy || !pending || !identity) return;
  busy = true;
  const g = generation;
  batch ??= {batch_id: Date.now()+'-'+crypto.randomUUID(), clicks: Math.min(100,pending), expected_player:identity};
  let delay = 1500;
  try {
    const {error} = await client.rpc('save_button_batch',batch);
    if (g !== generation) return;
    if (error) throw error;
    pending -= batch.clicks;
    confirmed += batch.clicks;
    batch = null;
    draw();
    await read(g);
  } catch (error) {
    if (g !== generation) return;
    if (['expired_batch','profile_required','invalid_batch'].includes(error.message)) {
      pending = 0; batch = null;
      if (error.message === 'profile_required') button.disabled = true;
      draw();
      el('saveClicks').textContent = 'Пакет отклонён. Обнови страницу для сверки счёта.';
    } else {
      el('saveClicks').textContent = pending ? 'Ожидают сохранения: '+pending+'. Повторим автоматически.' : 'Счёт сохранён. Рейтинг временно недоступен.';
      delay = 5000;
    }
  } finally {
    if (g === generation) {
      busy = false;
      if (pending) timer = setTimeout(flush,delay);
    }
  }
}
button.onclick = () => {
  if (button.disabled) return;
  pending++;
  draw();
  if (!timer && !busy) timer=setTimeout(flush,1500);
};
el('moreRanks').onclick=()=>{ expanded=!expanded; ranking(); };
client.auth.onAuthStateChange((_event,session)=>{
  const id=session?.user.id ?? null;
  if (identity===id) return;
  identity=id;
  const g=++generation;
  clearTimeout(timer); timer=null; pending=0; batch=null; busy=false; confirmed=0;
  button.disabled=true; draw();
  el('accessHint').hidden=false;
  el('accessHint').textContent=id?'Проверяем профиль…':'Для игры войди в аккаунт.';
  setTimeout(async ()=>{
    try {
      await read(g);
      if (!id || g!==generation) return;
      const {data,error}=await client.from('community_profiles').select('display_name,username').eq('user_id',id).maybeSingle();
      if (g!==generation) return;
      if (error) throw error;
      button.disabled=!(data?.display_name?.trim() && data?.username);
      el('accessHint').textContent=button.disabled?'Заверши регистрацию в аккаунте.':'';
    } catch {
      if (g===generation) el('accessHint').textContent='Не удалось загрузить данные. Обнови страницу.';
    }
  },0);
});
window.addEventListener('beforeunload',event=>{
  if (pending) {event.preventDefault(); event.returnValue='';}
});
