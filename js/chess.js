// Only public data is requested. Never attach Supabase or chess credentials.
// If authenticated Lichess actions are added, keep them in a separate adapter
// (OAuth authorization code + PKCE S256, state, consent, minimum scopes).
const playLinks = { chesscom: 'https://www.chess.com/play/online', lichess: 'https://lichess.org/' };
const cache = new Map();
const cooldown = new Map();
const pending = new Set();
const number = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const counts = row => [number(row?.win), number(row?.loss), number(row?.draw)];
const fail = code => { throw new Error(code); };

function normalize(platform, username, profile, stats) {
  const lichess = platform === 'lichess';
  const data = lichess ? (profile.perfs ?? {}) : stats;
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('INVALID');
  const rows = [];
  for (const [key, value] of Object.entries(data)) {
    if (!value || !/^[A-Za-z0-9_]{1,40}$/.test(key)) continue;
    if (!lichess && !(value.last || value.record)) continue;
    const rating = number(lichess ? value.rating : value.last?.rating);
    const games = number(value.games);
    if (lichess && (!games || rating === null)) continue;
    const results = counts(value.record);
    if (rating !== null || results.some(n => n !== null)) {
      rows.push({ key, rating, provisional: value.prov === true, games, results });
    }
  }
  return {
    username: profile.username, rows,
    results: lichess ? counts(profile.count) : null,
    url: (lichess ? 'https://lichess.org/@/' : 'https://www.chess.com/member/') + username,
  };
}

async function request(platform, url, signal) {
  const res = await fetch(url, {
    method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer',
    redirect: 'error', headers: { Accept: 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (res.status === 429) {
    const retry = res.headers.get('Retry-After');
    const until = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    cooldown.set(platform, Math.max(Date.now() + 60000, until || 0));
    fail('LIMIT');
  }
  if (res.status === 404 || res.status === 410) fail('MISSING');
  if (res.status === 401 || res.status === 403) fail('DENIED');
  if (!res.ok) fail('NETWORK');
  return res.json();
}

async function serial(platform, work) {
  if (cooldown.get(platform) > Date.now()) fail('LIMIT');
  if (pending.has(platform)) fail('BUSY');
  pending.add(platform);
  try { return await work(); }
  finally { pending.delete(platform); }
}

async function publicProfile(platform, handle, signal) {
  if (!Object.hasOwn(playLinks, platform) || !/^[A-Za-z0-9_-]{1,32}$/.test(handle)) fail('INVALID');
  const user = handle.toLowerCase();
  const key = platform + ':' + user;
  const cached = cache.get(key);
  if (cached?.until > Date.now()) return cached.value;
  return serial(platform, async () => {
    const lichess = platform === 'lichess';
    const url = lichess ? 'https://lichess.org/api/user/' + user + '?profile=false'
      : 'https://api.chess.com/pub/player/' + user;
    const profile = await request(platform, url, signal);
    if (profile?.disabled === true || profile?.closed === true) fail('MISSING');
    if (typeof profile?.username !== 'string' || profile.username.toLowerCase() !== user) fail('INVALID');
    const stats = lichess ? null : await request(platform, url + '/stats', signal);
    signal.throwIfAborted();
    const value = normalize(platform, user, profile, stats);
    if (cache.size >= 12) cache.delete(cache.keys().next().value);
    cache.set(key, { value, until: Date.now() + 600000 });
    return value;
  });
}

import { socialText as t } from './social-locale.js';


const byId = id => document.getElementById(id);
const page = byId('chess');
const platforms = { chesscom: 'Chess.com', lichess: 'Lichess' };
const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(value);
const offline = !!document.querySelector('[data-demo-banner]');
const element = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
function link(url, label) {
  const a = element('a', label);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function button(label) {
  const b = element('button', label, 'again');
  b.type = 'button';
  return b;
}

function renderPrivacy(){
page.lang=t('ru','en');
byId('chessPrivacy').textContent = offline
  ? t('Демо. Имена сохраняются в этой вкладке. Внешние запросы и игры отключены.',
    'Demo. Names are saved in this tab. External lookups and games are disabled.')
  : t('Имена хранятся локально в этом браузере. По кнопке «Показать» браузер отправит имя выбранной платформе. Результаты кешируются на 10 минут.',
    'Names are saved in this browser. Show sends the username to the selected platform. Results are cached for 10 minutes.');

}
renderPrivacy();
const formats = () => new Map([
  ['rapid', t('Рапид','Rapid')], ['blitz', t('Блиц','Blitz')],
  ['daily', t('Заочные','Daily')], ['bullet', t('Пуля','Bullet')],
  ['ultraBullet', t('Ультрапуля','UltraBullet')], ['puzzle', t('Задачи','Puzzles')],
  ['classical', t('Классика','Classical')], ['correspondence', t('Заочные','Correspondence')],
]);

function record(values) {
  return [t('Победы','Wins'), t('Поражения','Losses'), t('Ничьи','Draws')]
    .map((label, i) => label + ' ' + (values[i] ?? '—')).join(' · ');
}

function showProfile(target, data) {
  target.replaceChildren(link(data.url, data.username + ' ↗'));
  if (data.results) target.append(element('p', record(data.results)));
  if (!data.rows.length) {
    target.append(element('p', t('Пока нет рейтингов.', 'No ratings yet.')));
    return;
  }
  const list = element('ul');
  for (const row of data.rows) {
    const key = row.key.replace(/^chess_/, '');
    const label = formats().get(key) || key.replaceAll('_', ' ');
    const item = element('li');
    item.append(element('b', label + ' · ' + (row.rating ?? '—') + (row.provisional ? '?' : '')));
    if (row.games !== null) item.append(t('Партий ', 'Games ') + row.games);
    if (row.results.some(n => n !== null)) item.append(record(row.results));
    list.append(item);
  }
  target.append(list);
}

function externalError(error,tr=t) {
  switch (error.message) {
    case 'LIMIT': return tr('Лимит запросов. Подожди хотя бы минуту.', 'Rate limit. Wait at least one minute.');
    case 'MISSING': return tr('Профиль недоступен. Проверь имя.', 'Profile unavailable. Check the username.');
    case 'DENIED': return tr('Платформа ограничила доступ.', 'Access restricted by the platform.');
    case 'BUSY': return tr('Дождись ответа платформы.', 'A request is already in progress.');
    default: return tr('Нет ответа от платформы. Попробуй позже.', 'Platform unavailable. Try again later.');
  }
}

let account, saved = {};
let lifetime = new AbortController();
const controls = [];
const note=(node,ru,en)=>{node.dataset.ru=ru;node.dataset.en=en;node.textContent=t(ru,en);};

function renderControls() {
  for (const c of controls) {
    const name = saved[c.platform];
    c.label.textContent = name ? t('Сохранено ', 'Saved ') + name : '';
    // An arriving INITIAL_SESSION must never erase text entered while importing the SDK.
    c.input.disabled = account === undefined;
    c.save.hidden = !account;
    c.save.disabled = c.input.value.trim() === name;
    c.remove.hidden = !account || !name;
  }
}

function profiles(action, platform, username) {
  const status = byId('chessAccount');
  try {
    const key = 'dragos.chess.' + account;
    const storage = offline ? sessionStorage : localStorage;
    const data = JSON.parse(storage.getItem(key)) || {};
    if (action === 'save') data[platform] = username;
    if (action === 'remove') delete data[platform];
    if (action !== 'list') storage.setItem(key, JSON.stringify(data));
    saved = {};
    for (const c of controls) {
      const name = data[c.platform];
      if (valid(name)) saved[c.platform] = name;
      if (action === 'list') c.input.value = saved[c.platform] || '';
      if (action === 'remove' && platform === c.platform) c.clear();
    }
    if(action==='list')note(status,'','');else if(action==='save')note(status,'Имя сохранено.','Username saved.');else note(status,'Имя удалено.','Username removed.');
  } catch {
    note(status,'Локальное хранилище недоступно.', 'Browser storage is unavailable.');
  }
  renderControls();
}

for (const [platform, name] of Object.entries(platforms)) {
  const card = element('section', null, 'game-card');
  const title = element('h2', name);
  title.id = platform + 'Title';
  card.setAttribute('aria-labelledby', title.id);
  const form = element('form');
  const input = element('input');
  input.id = platform + 'Handle';
  input.maxLength = 32;
  input.autocomplete = 'off';
  input.autocapitalize = 'none';
  input.spellcheck = false;
  const field = element('label', t('Имя на ', 'Username on ') + name);
  field.append(input);
  const label = element('p');
  const actions = element('div', null, 'chess-actions');
  const show = button(t('Показать', 'Show'));
  show.type = 'submit';
  show.hidden = offline;
  const save = button(t('Сохранить', 'Save'));
  const remove = button(t('Удалить', 'Remove'));
  const status = element('p');
  status.setAttribute('role', 'status');
  const target = element('div', null, 'chess-results');
  let displayed=null;
  const reset = () => {
    displayed=null;
    note(status,'','');
    target.replaceChildren();
  };
  const clear = () => { input.value = ''; show.disabled = false; reset(); };
  const readName = () => {
    const handle = input.value.trim();
    if (valid(handle)) return handle;
    note(status,'Используй латиницу, цифры, дефис и подчёркивание.',
      'Use Latin letters, digits, a hyphen or an underscore.');
    input.focus();
  };
  input.addEventListener('input', () => { reset(); renderControls(); });
  save.onclick = () => {
    const handle = readName();
    if (account && handle) profiles('save', platform, handle);
  };
  remove.onclick = () => {
    if (account) profiles('remove', platform);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (offline || show.disabled) return;
    const handle = readName();
    if (!handle) return;
    const { signal } = lifetime;
    show.disabled = true;
    reset();
    note(status,'Загрузка…', 'Loading…');
    try {
      const data = await publicProfile(platform, handle, signal);
      if (signal.aborted || input.value.trim() !== handle) return;
      note(status,'','');
      displayed=data;showProfile(target, data);
    } catch (error) {
      if (!signal.aborted && input.value.trim() === handle) note(status,externalError(error,ru=>ru),externalError(error,(_,en)=>en));
    } finally {
      if (!signal.aborted) show.disabled = false;
    }
  };
  actions.append(show, save, remove);
  form.append(field, label, actions, status);
  card.append(title, form, target);
  if (!offline) card.append(link(playLinks[platform], t('Играть на ', 'Play on ') + name + ' ↗'));
  byId('chessProfiles').append(card);
  controls.push({ platform, label, save, remove, clear, input,translate(){
    field.firstChild.nodeValue=t('Имя на ', 'Username on ')+name;
    show.textContent=t('Показать','Show');save.textContent=t('Сохранить','Save');remove.textContent=t('Удалить','Remove');
    const play=card.querySelector(':scope > a');if(play)play.textContent=t('Играть на ','Play on ')+name+' ↗';
    if(displayed)showProfile(target,displayed);
  }});
}

byId('chessInvite').hidden = offline;

function identity(id) {
  if (account === id) return;
  lifetime.abort();
  lifetime = new AbortController();
  cache.clear();
  account = id;
  saved = {};

  for (const c of controls) c.clear();
  renderControls();
  const status = byId('chessAccount');
  note(status,'','');
  if (!id) {
    const signIn = element('a', t('Войди, чтобы сохранить имя в профиле.', 'Sign in to save names in your profile.'));
    signIn.href = 'account.html';
    status.append(signIn);
    return;
  }
  profiles('list');
}

renderControls();
import('./community-session.js').then(({ client }) => {
  client.auth.onAuthStateChange((event, session) => {
    identity(event === 'SIGNED_OUT' ? null : session?.user?.id || null);
  });
}).catch(() => identity(null));

window.addEventListener('dsv:languagechange',()=>{
  renderPrivacy();renderControls();for(const c of controls)c.translate();
  const signIn=byId('chessAccount').querySelector('a');if(signIn)signIn.textContent=t('Войди, чтобы сохранить имя в профиле.','Sign in to save names in your profile.');
});
