import { client } from './community-session.js';
import { socialText as t } from './social-locale.js';

const el = id => document.getElementById(id);
const button = el('pointButton');
const status = el('saveClicks');
const hint = el('accessHint');
const setLabel=(node,ru,en)=>{node.dataset.ru=ru;node.dataset.en=en;node.textContent=t(ru,en);};
const clearLabel=node=>{delete node.dataset.ru;delete node.dataset.en;node.textContent='';};
const prefix = 'dragos:button:v1:';
let active;
let leaders = [];
let expanded = false;
let writing = 0;

// Cross-tab localStorage mirrors can lag a released Web Lock. Only IndexedDB
// transactions read or mutate the outbox. The channel carries invalidations,
// never click counts or credentials. The server still validates the player.
const updates = typeof BroadcastChannel==='function' ? new BroadcastChannel('dragos-button-queue') : null;
let database;
function openQueue() {
  if (!database) database = new Promise((resolve,reject) => {
    const request = indexedDB.open('dragos-button',1);
    request.onupgradeneeded = () => request.result.createObjectStore('queues');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  return database;
}
async function edit(s, action) {
  const db = await openQueue();
  return new Promise((resolve,reject) => {
    const tx = db.transaction('queues',action ? 'readwrite' : 'readonly');
    const store = tx.objectStore('queues');
    const get = store.get(s.key);
    let q, changed=false, legacy;
    get.onsuccess = () => {
      try {
        // Import a pre-upgrade queue once, preserving any unconfirmed batch ID.
        if (!get.result && action) legacy = localStorage.getItem(s.key);
        q = get.result || (legacy && JSON.parse(legacy)) || { waiting:0, batch:null };
        const before = JSON.stringify(q);
        action?.(q);
        if (action && (!get.result || before!==JSON.stringify(q))) {
          q.revision = (q.revision || 0)+1;
          store.put(q,s.key);
          changed=true;
        }
      } catch { tx.abort(); }
    };
    tx.onabort = () => reject(tx.error || Error('Unavailable'));
    tx.oncomplete = () => {
      try {
        if (legacy && localStorage.getItem(s.key)===legacy) {
          localStorage.setItem(s.key,JSON.stringify({waiting:0,batch:null,migrated:true}));
        }
      } catch { /* The durable IndexedDB record takes precedence. */ }
      if ((s.queue?.revision||0)<=(q.revision||0)) s.queue=q;
      if (changed) updates?.postMessage(s.key);
      resolve(q);
    };
  });
}
function load(s) {
  return s.queue || {waiting:0,batch:null};
}
function storageError(s) {
  if (s !== active) return;
  button.disabled = true;
  setLabel(status,'Не удалось записать нажатия. Проверь доступ к памяти браузера.',
    'Could not store clicks. Check browser storage access.');
  clearTimeout(s.timer);
}
function draw(s) {
  if (s !== active || !s.id || button.disabled) return;
  try {
    const queue = load(s);
    const pending = queue.waiting + (queue.batch?.clicks || 0) + s.writing;
    // Do not add an uncertain batch to a server total that may already include it.
    status.textContent = pending
      ? t('Ждут подтверждения: ', 'Awaiting confirmation: ') + pending +
        (!navigator.onLine ? t(' · Нет сети', ' · Offline') : s.retry ? t(' · Повторим автоматически', ' · Retrying automatically') : '')
      : t('Сохранено', 'Saved');
  } catch { storageError(s); }
}
function ranking() {
  const list = el('leaders');
  list.replaceChildren();
  leaders.slice(0, expanded ? 10 : 3).forEach((row, i) => {
    const item = document.createElement('li');
    item.textContent = (['🥇','🥈','🥉'][i] || (i+1)+'.') + ' ' + (row.owner ? '👑 ' : '') + row.avatar + ' @' + row.username + ' · ' + row.score;
    list.append(item);
  });
  el('rankTitle').textContent = t('ТОП-', 'TOP ') + (expanded ? 10 : 3) + t(' чемпионов по бессмысленности', ' champions of pointlessness');
  el('moreRanks').textContent = expanded ? t('Свернуть','Collapse') : t('Показать ТОП-10','Show top 10');
  el('moreRanks').setAttribute('aria-expanded', String(expanded));
}

async function refresh(s) {
  if (s !== active) return;
  clearTimeout(s.refresh);
  const version = ++s.version;
  try {
    const {data,error} = await client.rpc('button_stats');
    if (s !== active || s.version !== version) return;
    if (error || !data) throw Error();
    el('myClicks').textContent = s.id ? data.mine : '—';
    el('totalClicks').textContent = data.total;
    el('myPlace').textContent = s.id ? data.place ?? '—' : '—';
    leaders = data.leaders;
    ranking();
    el('rankError').hidden = true;
  } catch {
    if (s !== active || s.version !== version) return;
    el('rankError').hidden = false;
    setLabel(el('rankError'),'Счёт и рейтинг временно недоступны.', 'Score and ranking temporarily unavailable.');
    if (!s.retried) {
      s.retried = true;
      s.refresh = setTimeout(() => refresh(s), 5000);
    }
  }
}
function schedule(s, delay = 1500) {
  if (s !== active || button.disabled || s.timer || s.busy || !navigator.onLine) return;
  s.timer = setTimeout(() => flush(s), delay);
}
async function flush(s) {
  s.timer = null;
  if (s !== active || button.disabled || s.busy || !navigator.onLine) return;
  s.busy = true;
  let delay = 1500;
  try {
    const {batch} = await edit(s, q => {
      if (!q.batch && q.waiting) {
        const clicks = Math.min(100, q.waiting);
        q.waiting -= clicks;
        q.batch = {batch_id: Date.now() + '-' + crypto.randomUUID(), clicks};
      }
    });
    if (!batch || s !== active) return;
    let error;
    try {
      ({error} = await client.rpc('save_button_batch', {...batch, expected_player:s.id}));
    } catch { error = {message:'offline'}; }
    if (s !== active) return;
    if (error?.message === 'profile_required') {
      button.disabled = true;
      setLabel(status,'Нет доступа. Нажатия остались в этом браузере.', 'Access denied. Clicks remain in this browser.');
      return;
    }
    if (error && !['expired_batch','invalid_batch'].includes(error.message)) {
      s.retry = true;
      delay = error.message === 'rate_limit' ? 10500 : 5000;
      return;
    }
    // Unknown replies are retried unchanged. Never mint a replacement key for
    // an expired batch, which might already have counted before a lost reply.
    s.retry = false;
    await edit(s, q => {
      if (q.batch?.batch_id === batch.batch_id) {
        q.batch = null;
        q.ack = (q.ack || 0)+1;
      }
    });
    if (s !== active) return;
    if (error) setLabel(hint,'Сервер отклонил пакет. Проверь счёт и часы устройства.',
      'Batch rejected. Check the score and your device clock.');
    void refresh(s);
  } catch { storageError(s); }
  finally {
    s.busy = false;
    if (s === active && !button.disabled) {
      draw(s);
      try {
        const q = load(s);
        if (q.batch || q.waiting) schedule(s, delay);
      } catch { storageError(s); }
    }
  }
}

button.onclick = async () => {
  const s = active;
  if (button.disabled || !s?.id) return;
  writing++;
  s.writing++;
  draw(s);
  try {
    await edit(s, q => { q.waiting++; });
    schedule(s);
  } catch { storageError(s); }
  finally {
    writing--;
    s.writing--;
    draw(s);
  }
};
el('moreRanks').onclick = () => { expanded = !expanded; ranking(); };

async function start(s) {
  if (s !== active) return;
  void refresh(s);
  if (!s.id) return;
  try {
    const {data,error} = await client.from('community_profiles').select('display_name,username').eq('user_id',s.id).maybeSingle();
    if (s !== active) return;
    if (error) throw error;
    if (!data?.display_name?.trim() || !data.username) {
      setLabel(hint,'Заверши регистрацию в аккаунте.', 'Complete your profile first.');
      return;
    }
    clearLabel(hint);
    if (!globalThis.indexedDB || !crypto.randomUUID) return storageError(s);
    try { await edit(s, () => {}); } catch { return storageError(s); }
    if (s !== active) return;
    button.disabled = false;
    draw(s);
    schedule(s, 0);
  } catch {
    if (s !== active) return;
    s.failed = true;
    setLabel(hint,'Не удалось загрузить профиль. Обнови страницу.', 'Could not load profile. Reload the page.');
  }
}
client.auth.onAuthStateChange((event, session) => {
  const id = event === 'SIGNED_OUT' ? null : session?.user?.id ?? null;
  if (active?.id === id) return;
  clearTimeout(active?.timer);
  clearTimeout(active?.refresh);
  const s = active = {id, key:prefix + id, version:0, writing:0};
  button.disabled = true;
  clearLabel(status);
  for (const id of ['myClicks','myPlace','totalClicks']) el(id).textContent = '—';
  leaders = [];
  expanded = false;
  ranking();
  if(id)setLabel(hint,'Проверяем профиль…','Checking profile…');else setLabel(hint,'Для игры войди в аккаунт.','Sign in to play.');
  setTimeout(() => start(s), 0);
});
window.addEventListener('beforeunload', event => {
  if (writing) { event.preventDefault(); event.returnValue = ''; }
});
updates?.addEventListener('message', async event => {
  const s = active;
  if (!s?.id || event.data !== s.key) return;
  const before = s.queue?.ack || 0;
  try {
    await edit(s);
    if (s !== active) return;
    draw(s);
    if ((s.queue.ack || 0) !== before) void refresh(s);
    if (s.queue.waiting || s.queue.batch) schedule(s);
  } catch { storageError(s); }
});
function resume() {
  const s = active;
  if (!s) return;
  if (s.failed) {
    s.failed = false;
    void start(s);
    return;
  }
  void refresh(s);
  draw(s);
  clearTimeout(s.timer);
  s.timer = null;
  schedule(s, 0);
}
window.addEventListener('offline', () => { if (active) draw(active); });
window.addEventListener('online', resume);
window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });

window.addEventListener('dsv:languagechange',()=>{ranking();if(active)draw(active);});
