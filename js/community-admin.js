import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, setPersistence, browserSessionPersistence } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { socialText as t } from './social-locale.js';
import { client } from './community-session.js';
import { communityRequest } from './community-api.js?v=42-pixel';
import { createAdminTelegramCard } from './admin-telegram.js';

const auth = getAuth(initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'}, 'cms'));
const ownerId = 'j8tdNlMHZjPpkNWJLch9F2l5TCw1';
export { auth, ownerId };
const $ = id => document.getElementById(id);
const make = (tag, text) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = String(text); return node; };
const date = value => value ? new Date(value).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const labelFor = values => values?.length ? values.join(', ') : '—';
const state = { actor: null, owner: false, session: 0, roles: [], permissions: [], accountsPage: 1,
  moderationPage: 1, supportPage: 1, auditPage: 1, published: false, query: {}, auditQuery: {} };

const login = $('communityLogin');
const moderatorLogin = $('moderatorLogin');
const moderatorToggle = $('moderatorLoginToggle');
const controls = $('communityOwner');
const accountList = $('accountsList');
const profile = $('accountProfile');
let activeAdminTelegram = null;

// Invalidate each panel independently: a list refresh and a role lookup can run together.
const reads = new Map();
function ownerRead(panel) {
  const session = state.session;
  const ticket = {};
  reads.set(panel, ticket);
  return () => state.owner && session === state.session && reads.get(panel) === ticket;
}

function clearPrivatePanels() {
  reads.clear();
  activeAdminTelegram?.clear();
  activeAdminTelegram = null;
  state.roles = []; state.permissions = [];
  state.query = {}; state.auditQuery = {};
  profile.hidden = true;
  for (const id of ['accountProfile','accountsList','auditList','rolesList','permissionsList',
    'supportModeList','supportList','moderationList','gamePlayers','gameActivity','ownerProfile','pixelAdmin',
    'accountsStatus','moderationStatus','supportModeStatus','supportStatus','auditStatus','rolesStatus','linkStatus']) {
    $(id)?.replaceChildren();
  }
  for (const id of ['accountFilters','auditFilters','inviteAccount']) $(id)?.reset();
  renderRoleOptions();
}

function button(text, onClick, className = 'again') {
  const item = make('button', text); item.type = 'button'; item.className = className; item.addEventListener('click', onClick); return item;
}

async function loadMode() {
  const current = state.session;
  const { data } = await client.auth.getSession();
  if (current !== state.session || state.owner || !data.session) return;
  state.actor = { access_token: data.session.access_token, id: data.session.user.id };
  const { data: perms } = await client.rpc('community_effective_permissions');
  if (current !== state.session) return;
  state.permissions = Array.isArray(perms) ? perms : [];
  const canModerate = state.permissions.includes('comments.moderate');
  const canDelete = state.permissions.includes('comments.delete_any');
  controls.hidden = !(state.owner || canModerate || canDelete);
  if (!state.owner) {
    state.published = !canModerate && canDelete;
    $('togglePublishedComments').hidden = !canDelete;
    $('refreshModeration').hidden = !canModerate;
    for (const nav of document.querySelectorAll('[data-admin-view]')) nav.hidden = nav.dataset.adminView !== 'comments';
    $('moderatorSignOut').hidden = controls.hidden;
    $('communityStatus').textContent = controls.hidden ? 'Нет разрешения на модерацию комментариев.' : 'Вход модератора выполнен.';
    login.hidden = !controls.hidden; moderatorToggle.hidden = !controls.hidden;
    if (controls.hidden) return;
    switchView('comments');
  }
}

const menuToggle = $('menuToggle');
const sections = [...document.querySelectorAll('[data-admin-view]')];

menuToggle.onclick = () => menuToggle.setAttribute('aria-expanded', String(menuToggle.getAttribute('aria-expanded') !== 'true'));

function switchView(view, focus = false) {
  if (!state.owner && view !== 'comments') return;
  if (!sections.some(item => !item.hidden && item.dataset.adminView === view)) return;
  menuToggle.setAttribute('aria-expanded', 'false');
  for (const item of document.querySelectorAll('[data-admin-view]')) item.setAttribute('aria-pressed', String(item.dataset.adminView === view));
  for (const panel of document.querySelectorAll('[data-view-panel]')) panel.hidden = panel.dataset.viewPanel !== view;
  if (focus) {
    const heading = document.querySelector('[data-view-panel="' + view + '"]:not([hidden]) h2');
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }
  if (view === 'comments') { showQueue(); void loadQueue(); }
  if (view === 'roles') void loadRoles();
  if (view === 'users') { void loadRoles(); void loadAccounts({ reset: true }); }
  if (view === 'statistics') void loadStatistics(0);
  if (view === 'pixel') void openPixelAdmin();
  if (view === 'audit') void loadAudit();
  if (view === 'support') { void loadSupportRequests(); void loadSupportMode(); }
}

for (const item of document.querySelectorAll('[data-admin-view]')) item.addEventListener('click', () => switchView(item.dataset.adminView, true));

async function openPixelAdmin() {
  const current = ownerRead('pixel');
  const root = $('pixelAdmin');
  root.textContent = t('Загрузка…','Loading…');
  try {
    const { mountPixelAdmin } = await import('./pixel-admin.js');
    if (!current()) return;
    const actor = state.actor;
    mountPixelAdmin(root, {
      current,
      request: (operation, args) => communityRequest('pixel-admin', {user:actor, action:{operation,args}}),
      board: eventId => client.rpc('pixel_board',{p_event:eventId,p_since:null})
    });
  } catch {
    if (current()) root.textContent = t('Панель недоступна.', 'Panel unavailable.');
  }
}

async function loadStatistics(page) {
  if (!state.owner) return;
  const current = ownerRead('statistics');
  $('prevStats').disabled = $('nextStats').disabled = true;
  $('gamePlayers').replaceChildren();
  $('gameActivity').textContent = t('Загрузка…','Loading…');
  try {
    const data = await communityRequest('game-stats',{user:state.actor,params:{page}});
    if (!current()) return;
    const matches = Number.isSafeInteger(data.matches) ? data.matches : '—';
    $('gameActivity').textContent = t(
      `Игроков: ${data.players}. Нажатий: ${data.clicks}. Партий с друзьями: ${matches}.`,
      `Players: ${data.players}. Clicks: ${data.clicks}. Friend matches: ${matches}.`);
    $('gamePlayers').replaceChildren(...data.rows.map(row => {
      const played = Number.isSafeInteger(row.played) ? row.played : '—';
      const li = make('li');
      li.append(make('strong','@'+row.username),make('p',t(
        `Нажатия: ${row.score}. Партии: ${played}.`, `Clicks: ${row.score}. Matches: ${played}.`)),
        make('small',date(row.updated_at)));
      return li;
    }));
    $('prevStats').disabled = page === 0;
    $('nextStats').disabled = !(data.hasMore ?? (data.rows.length === 25));
    $('prevStats').onclick = () => loadStatistics(page-1);
    $('nextStats').onclick = () => loadStatistics(page+1);
  } catch {
    if (current()) $('gameActivity').textContent = t('Не удалось загрузить статистику.', 'Statistics unavailable.');
  }
}

function renderRoleOptions() {
  const select = $('accountFilters').elements.namedItem('role');
  const selected = select.value;
  select.replaceChildren(new Option('Все роли', ''));
  for (const role of state.roles.filter(item => !item.archived)) select.add(new Option(role.label, role.id));
  select.value = selected;
}

async function loadRoles() {
  if (!state.owner) return;
  const current = ownerRead('loadRoles');
  $('rolesStatus').textContent = 'Загрузка статусов…';
  try {
    const { roles, permissions } = await communityRequest('roles', { user: state.actor });
    if (!current()) return;
    state.roles = roles || []; state.permissions = permissions || state.permissions;
    renderRoleOptions(); renderRoles(); renderPermissions(); $('rolesStatus').textContent = '';
  } catch (error) { if (current()) $('rolesStatus').textContent = error.message; }
}

function renderPermissions() {
  const list = $('permissionsList'); list.replaceChildren();
  for (const permission of state.permissions) {
    const row = make('li');
    row.append(make('strong', permission.label), make('span', ' · ' + permission.id), make('p', permission.description),
      make('span', permission.available ? 'Доступна' : 'Будущая функция — не активна'));
    list.append(row);
  }
}

function renderRoles() {
  const root = $('rolesList'); root.replaceChildren();
  for (const role of [...state.roles].sort((a, b) => a.position - b.position || a.label.localeCompare(b.label, 'ru'))) {
    const card = make('article'); card.className = 'admin-role';
    const name = document.createElement('input'); name.value = role.label; name.maxLength = 48; name.setAttribute('aria-label', 'Название статуса');
    const color = document.createElement('input'); color.type = 'color'; color.value = /^#[0-9a-f]{6}$/i.test(role.color) ? role.color : '#c9b8ff'; color.setAttribute('aria-label', 'Цвет статуса');
    const description = document.createElement('input'); description.value = role.description || ''; description.maxLength = 240; description.setAttribute('aria-label', 'Описание статуса');
    const position = document.createElement('input'); position.type = 'number'; position.min = '0'; position.max = '10000'; position.value = String(role.position); position.setAttribute('aria-label', 'Порядок отображения');
    const heading = make('h3', role.label); heading.style.borderInlineStart = '6px solid ' + color.value; heading.style.paddingInlineStart = '10px';
    const status = make('p', role.system ? 'Системный статус' : role.archived ? 'Архивирован' : 'Пользовательский статус');
    const fields = document.createElement('div'); fields.className = 'admin-role-fields';
    for (const [label, input] of [['Название', name], ['Цвет', color], ['Описание', description], ['Порядок', position]]) {
      const wrap = make('label', label); wrap.append(input); fields.append(wrap);
    }
    const checkboxes = document.createElement('fieldset');
    const legend = make('legend', 'Привилегии статуса'); checkboxes.append(legend);
    for (const permission of state.permissions) {
      const label = make('label'); const input = document.createElement('input'); input.type = 'checkbox';
      input.value = permission.id; input.checked = (role.permissions || []).includes(permission.id);
      input.disabled = role.id === 'system.owner' || !permission.available;
      label.append(input, document.createTextNode(' ' + permission.label + (permission.available ? '' : ' (пока выключена)')));
      checkboxes.append(label);
    }
    const feedback = make('p', ''); feedback.setAttribute('role', 'status');
    const save = button('Сохранить статус', async () => {
      save.disabled = true; feedback.textContent = 'Сохранение…';
      try {
        const permissions = [...checkboxes.querySelectorAll('input:checked')].map(input => input.value);
        await communityRequest('roles', { user: state.actor, action: { type: 'save', id: role.id,
          label: name.value.trim(), color: color.value, description: description.value.trim(), position: Number(position.value), permissions } });
        await loadRoles(); feedback.textContent = 'Изменения сохранены.';
      } catch (error) { feedback.textContent = error.message; }
      finally { save.disabled = false; }
    });
    card.append(heading, status, fields, checkboxes, save, feedback);
    if (role.id === 'system.owner') { name.disabled = color.disabled = description.disabled = position.disabled = save.disabled = true; }
    if (!role.system && !role.archived) card.append(button('Архивировать', async () => {
      if (!confirm('Архивировать статус? Привилегии перестанут действовать для всех участников.')) return;
      try { await communityRequest('roles', { user: state.actor, action: { type: 'save', id: role.id, label: name.value,
        color: color.value, description: description.value, position: Number(position.value), archived: true } }); await loadRoles(); }
      catch (error) { feedback.textContent = error.message; }
    }));
    root.append(card);
  }
}

$('newRole').onsubmit = async event => {
  event.preventDefault(); const form = event.currentTarget; const label = form.elements.namedItem('label').value.trim();
  $('rolesStatus').textContent = 'Создание статуса…';
  try { await communityRequest('roles', { user: state.actor, action: { type: 'save', label, color: form.elements.namedItem('color').value, description: '', position: state.roles.length * 10 } });
    form.reset(); await loadRoles(); $('rolesStatus').textContent = 'Статус создан.';
  } catch (error) { $('rolesStatus').textContent = error.message; }
};

function accountRow(account) {
  const row = make('li'); row.dataset.accountId = account.id;
  const identity = make('div'); identity.className = 'account-identity';
  identity.append(make('span', account.avatar || '🐾'), make('strong', account.display_name || 'Без никнейма'),
    make('span', account.username ? '@' + account.username : 'Username не задан'), make('span', account.email || 'Почта недоступна'));
  const status = make('p', [account.email_confirmed ? 'Почта подтверждена' : 'Почта не подтверждена',
    account.manual_approved ? 'одобрен вручную' : 'без ручного одобрения',
    account.phone_verified ? 'телефон подтверждён' : 'без подтверждения телефона',
    account.suspended || account.manual_blocked || account.auth_blocked ? 'заблокирован' : 'активен',
    account.application === 'pending' ? 'заявка в чат ожидает' : account.application === 'approved' ? 'публичный чат открыт' : 'публичный чат закрыт',
    (account.roles || []).map(role => role.label).join(', ') || (account.legacy_legend ? 'Легенда · старое членство' : 'обычный пользователь')].join(' · '));
  row.append(identity, status, button('Открыть карточку', () => void showProfile(account.id)));
  return row;
}

async function loadAccounts({ reset = false, keepProfile = false } = {}) {
  if (!state.owner) return;
  const current = ownerRead('accounts');
  if (reset) {
    state.accountsPage = 1;
    accountList.replaceChildren();
    if (!keepProfile) {
      reads.delete('profile');
      profile.replaceChildren();
      profile.hidden = true;
    }
  }
  const more = $('moreAccounts'); more.disabled = true; $('accountsStatus').textContent = 'Загрузка…';
  try {
    const { accounts, next } = await communityRequest('accounts', { user: state.actor, page: state.accountsPage, params: state.query });
    if (!current()) return;
    for (const account of accounts || []) accountList.append(accountRow(account));
    state.accountsPage = next || state.accountsPage; more.hidden = !next;
    $('accountsStatus').textContent = accountList.children.length ? '' : 'Пользователи не найдены.';
  } catch (error) { if (current()) { $('accountsStatus').textContent = error.message; more.hidden = false; } }
  finally { if (current()) more.disabled = false; }
}

function infoList(entries) {
  const dl = document.createElement('dl');
  for (const [key, value] of entries) dl.append(make('dt', key), make('dd', value ?? '—'));
  return dl;
}

async function showProfile(id) {
  if (!state.owner) return;
  const current = ownerRead('profile');
  activeAdminTelegram?.clear();
  activeAdminTelegram = null;
  async function reload() {
    if (!current()) return;
    await loadAccounts({ reset: true, keepProfile: true });
    if (current()) await showProfile(id);
  }
  profile.hidden = false; profile.replaceChildren(make('p', 'Загрузка профиля…'));
  try {
    const { account, history } = await communityRequest('accounts', { user: state.actor, id });
    if (!current()) return;
    if (!account || account.id !== id) throw new Error('Профиль недоступен.');
    const roles = account.roles || []; const roleIds = new Set(roles.map(role => role.id));
    const details = infoList([
      ['Имя', account.display_name], ['Username', account.username ? '@' + account.username : '—'], ['Эмодзи', account.avatar || '🐾'],
      ['Email', account.email], ['ID пользователя', account.id], ['Дата регистрации', date(account.created_at)],
      ['Почта подтверждена', account.email_confirmed ? 'Да' : 'Нет'], ['Телефон подтверждён по SMS', account.phone_verified ? 'Да' : 'Нет'],
      ['Телефон (маска)', account.masked_phone || 'Не указан'], ['Одобрение владельца', account.manual_approved ? 'Да' : 'Нет'],
      ['Статус аккаунта', account.suspended || account.blocked ? 'Заблокирован' : 'Активен'], ['Причина блокировки', account.block_reason || '—'],
      ['Публичный чат', account.chat?.application === 'approved' ? 'Разрешено писать' : account.chat?.application === 'pending' ? 'Заявка ожидает' : 'Нет разрешения'],
      ['Чат легенд', account.chat?.legend || account.legend_access ? 'Есть доступ' : 'Нет доступа'],
      ['Сообщения', String(account.message_count ?? 0)], ['Эффективные привилегии', labelFor(account.permissions)],
    ]);
    const heading = make('h3', 'Карточка пользователя');
    const roleLine = make('p', 'Статусы: ' + (roles.map(role => role.label).join(', ') || 'Обычный пользователь'));
    const roleActions = document.createElement('div'); roleActions.className = 'admin-inline-actions';
    const assign = document.createElement('select'); assign.setAttribute('aria-label', 'Назначить статус'); assign.add(new Option('Выбрать статус', ''));
    for (const role of state.roles.filter(item => item.assignable && !item.archived && item.id !== 'system.owner' && !roleIds.has(item.id))) assign.add(new Option(role.label, role.id));
    const assignButton = button('Назначить', async () => {
      if (!assign.value) return; assignButton.disabled = true;
      try { await communityRequest('roles', { user: state.actor, action: { type: 'assign', user_id: id, role_id: assign.value } }); await reload(); }
      catch (error) { feedback.textContent = error.message; } finally { assignButton.disabled = false; }
    });
    roleActions.append(assign, assignButton);
    for (const role of roles) {
      const remove = button('Снять «' + role.label + '»', async () => {
        if (!confirm('Снять статус «' + role.label + '»? Его привилегии перестанут действовать.')) return;
        try { await communityRequest('roles', { user: state.actor, action: { type: 'revoke', user_id: id, role_id: role.id } }); await reload(); }
        catch (error) { feedback.textContent = error.message; }
      }); roleActions.append(remove);
    }
    const feedback = make('p', ''); feedback.setAttribute('role', 'status');
    const actions = document.createElement('div'); actions.className = 'admin-inline-actions';
    if (!account.suspended && !account.blocked && !account.auth_blocked) actions.append(button('Заблокировать', async () => {
      const reason = prompt('Укажи причину блокировки (до 500 знаков):'); if (!reason?.trim()) return;
      if (!confirm('Заблокировать пользователя? Его право писать в чатах будет приостановлено.')) return;
      await act({ type: 'block', reason: reason.trim() });
    }));
    else actions.append(button('Восстановить доступ', async () => {
      if (confirm('Восстановить доступ пользователю?')) await act({ type: 'restore' });
    }));
    actions.append(button(account.manual_approved ? 'Отозвать ручное одобрение' : 'Одобрить вручную', async () => {
      if (confirm(account.manual_approved ? 'Отозвать ручное одобрение? Подтверждение телефона не изменится.' : 'Одобрить аккаунт вручную? Телефон не будет отмечен подтверждённым.'))
        await act({ type: 'manual-approval', enabled: !account.manual_approved });
    }));
    if (account.chat?.application === 'pending') {
      actions.append(button('Одобрить заявку в чат', () => void act({ type: 'chat-access', change: 'approve' })),
        button('Отклонить заявку', () => void act({ type: 'chat-access', change: 'reject' })));
    }
    if (account.chat?.application === 'approved') actions.append(button('Отозвать право писать в публичном чате', () => {
      if (confirm('Отозвать разрешение писать в публичном чате?')) void act({ type: 'chat-access', change: 'revoke' });
    }));
    if (account.phone_verified || account.manual_approved) actions.append(button(account.chat?.legend ? 'Убрать доступ к чату легенд' : 'Добавить в легенды', () => {
      void act({ type: 'chat-access', change: account.chat?.legend ? 'legend-revoke' : 'legend-grant' });
    }));
    async function act(action) {
      try { await communityRequest('accounts', { user: state.actor, id, action }); await reload(); }
      catch (error) { feedback.textContent = error.message; }
    }
    const telegramCard = createAdminTelegramCard({
      userId: id,
      getActor: () => state.actor,
      isCurrent: current,
      client,
    });
    activeAdminTelegram = telegramCard;
    const support = document.createElement('fieldset'); support.className = 'admin-support-form';
    support.append(make('legend', 'Запрос ограниченной поддержки'));
    const readLabel = make('label'); const read = document.createElement('input'); read.type = 'checkbox'; read.checked = true; readLabel.append(read, document.createTextNode(' Читать имя, username и эмодзи'));
    const updateLabel = make('label'); const update = document.createElement('input'); update.type = 'checkbox'; updateLabel.append(update, document.createTextNode(' Исправлять имя и эмодзи'));
    const supportFeedback = make('p', ''); supportFeedback.setAttribute('role', 'status');
    support.append(readLabel, updateLabel, button('Отправить запрос пользователю', async () => {
      const scopes = [...(read.checked ? ['profile.read'] : []), ...(update.checked ? ['profile.update'] : [])];
      if (!scopes.length) { supportFeedback.textContent = 'Выбери нужный объём доступа.'; return; }
      try { await communityRequest('support', { user: state.actor, action: { type: 'request', user_id: id, scopes } }); supportFeedback.textContent = 'Запрос отправлен; доступ откроется только после согласия.'; }
      catch (error) { supportFeedback.textContent = error.message; }
    }), supportFeedback);
    const historyList = document.createElement('ol'); historyList.className = 'admin-audit-list';
    for (const entry of history || []) historyList.append(auditRow(entry));
    const game = make('section');
    game.className = 'player-record';
    game.append(make('h4',t('Игровая статистика','Game statistics')));
    const stats = account.game_stats;
    if (stats && ['clicks','wins','draws','losses'].every(key=>Number.isSafeInteger(stats[key]) && stats[key]>=0)) {
      game.append(infoList([
        [t('Нажатия','Clicks'),stats.clicks],
        [t('Победы с друзьями','Friend match wins'),stats.wins],
        [t('Ничьи','Draws'),stats.draws],
        [t('Поражения','Losses'),stats.losses],
      ]));
    } else game.append(make('p',t('Статистика недоступна.','Statistics unavailable.')));
    profile.replaceChildren(heading, details, telegramCard.element, roleLine, roleActions, actions, feedback, support, make('h4', 'История действий'), historyList, game);
  } catch (error) { if (current()) profile.replaceChildren(make('p', error.message)); }
}

$('accountFilters').onsubmit = event => {
  event.preventDefault(); const form = event.currentTarget;
  state.query = { q: form.elements.namedItem('q').value.trim(), status: form.elements.namedItem('status').value,
    role: form.elements.namedItem('role').value, sort: form.elements.namedItem('sort').value };
  void loadAccounts({ reset: true });
};
$('moreAccounts').onclick = () => void loadAccounts();
$('openPendingAccounts').onclick = () => {
  $('accountFilters').elements.namedItem('status').value = 'chat-pending';
  state.query = { status: 'chat-pending' }; switchView('users', true);
};

$('inviteAccount').onsubmit = async event => {
  event.preventDefault(); const form = event.currentTarget; const email = form.elements.namedItem('inviteEmail').value.trim();
  if (!confirm('Отправить приглашение на ' + email + '?')) return;
  $('accountsStatus').textContent = 'Отправка приглашения…';
  try { await communityRequest('accounts', { user: state.actor, action: { type: 'invite', email } }); form.reset(); $('accountsStatus').textContent = 'Приглашение отправлено.'; await loadAccounts({ reset: true }); }
  catch (error) { $('accountsStatus').textContent = error.message; }
};

function showQueue() {
  $('moderationHeading').textContent = state.published ? 'Опубликованные комментарии' : 'Комментарии на проверке';
  $('togglePublishedComments').textContent = state.published ? 'К очереди проверки' : 'Опубликованные комментарии';
}

async function loadQueue({ append = false } = {}) {
  const current = state.session; const page = append ? state.moderationPage : 1;
  const list = $('moderationList'); const status = $('moderationStatus'); const more = $('moreModeration');
  if (!append) list.replaceChildren();
  showQueue(); status.textContent = 'Загрузка…'; more.disabled = true;
  try {
    const { comments, next } = await communityRequest(state.published ? 'published-comments' : 'moderation', { user: state.actor, page });
    if (current !== state.session) return;
    state.moderationPage = next || 1; more.hidden = !next;
    status.textContent = comments?.length ? '' : state.published ? 'Одобренных комментариев пока нет.' : 'Очередь проверки пуста.';
    for (const item of comments || []) {
      const row = make('li'); row.append(make('strong', (item.profile_username ? item.profile_avatar + ' @' + item.profile_username : item.display_name || 'Гость') + (item.site_owner ? ' 👑 Владелец сайта' : '') + ' · ' + date(item.created_at)),
        make('p', item.posts?.title || 'Комментарий'), make('p', item.body));
      if (state.published) row.append(button('Убрать из обсуждения', async () => {
        if (!confirm('Скрыть опубликованный комментарий?')) return;
        try { await communityRequest('published-comments', { user: state.actor, action: { id: item.id, hide: true } }); await loadQueue(); }
        catch (error) { status.textContent = error.message; }
      }));
      else for (const approve of [true, false]) row.append(button(approve ? 'Одобрить' : 'Отклонить', async () => {
        try { await communityRequest('moderation', { user: state.actor, action: { id: item.id, approve } }); await loadQueue(); }
        catch (error) { status.textContent = error.message; }
      }));
      list.append(row);
    }
  } catch (error) { status.textContent = error.message; }
  finally { more.disabled = false; }
}
$('refreshModeration').onclick = () => void loadQueue();
$('moreModeration').onclick = () => void loadQueue({ append: true });
$('togglePublishedComments').onclick = () => {
  if (!state.owner && !state.permissions.includes('comments.delete_any')) return;
  state.published = !state.published; state.moderationPage = 1; void loadQueue();
};

async function loadSupportRequests(append = false) {
  if (!state.owner) return;
  const current = ownerRead('loadSupportRequests');
  const page = append ? state.supportPage : 1; const list = $('supportList');
  if (!append) list.replaceChildren(); $('supportStatus').textContent = 'Загрузка…';
  try {
    const { requests, next } = await communityRequest('support', { user: state.actor, page });
    if (!current()) return;
    state.supportPage = next || 1; $('moreSupport').hidden = !next;
    $('supportStatus').textContent = requests?.length ? '' : 'Запросов поддержки пока нет.';
    for (const request of requests || []) {
      const row = make('li'); row.append(make('strong', request.display_name || 'Пользователь'),
        make('p', (request.username ? '@' + request.username + ' · ' : '') + request.email),
        make('p', labelFor(request.requested_scopes) + ' · ' + request.status + ' · ' + date(request.created_at)));
      if (request.status === 'approved') row.append(button('Завершить доступ', async () => {
        try { await communityRequest('support', { user: state.actor, action: { type: 'complete', request_id: request.id } }); await loadSupportRequests(); }
        catch (error) { $('supportStatus').textContent = error.message; }
      }));
      list.append(row);
    }
  } catch (error) { if (current()) $('supportStatus').textContent = error.message; }
}
$('moreSupport').onclick = () => void loadSupportRequests(true);

function auditRow(entry) {
  const row = make('li'); row.append(make('strong', entry.action_key), make('p',
    entry.actor_kind + ' · ' + entry.actor_id + ' · ' + entry.target_type + ' ' + (entry.target_id || '') + ' · ' + date(entry.created_at)));
  if (entry.reason) row.append(make('p', 'Причина: ' + entry.reason));
  const safeDetails = Object.entries(entry.details || {}).map(([key, value]) => key + ': ' + (Array.isArray(value) ? value.join(', ') : value)).join(' · ');
  if (safeDetails) row.append(make('p', safeDetails));
  return row;
}
async function loadAudit(append = false) {
  if (!state.owner) return;
  const current = ownerRead('loadAudit');
  const page = append ? state.auditPage : 1; const list = $('auditList'); if (!append) list.replaceChildren();
  $('auditStatus').textContent = 'Загрузка…';
  try {
    const { entries, next } = await communityRequest('admin-audit', { user: state.actor, page, params: state.auditQuery });
    if (!current()) return;
    state.auditPage = next || 1; $('moreAudit').hidden = !next;
    $('auditStatus').textContent = entries?.length ? '' : 'Записей не найдено.';
    for (const entry of entries || []) list.append(auditRow(entry));
  } catch (error) { if (current()) $('auditStatus').textContent = error.message; }
}
$('auditFilters').onsubmit = event => {
  event.preventDefault(); const form = event.currentTarget;
  state.auditQuery = { user: form.elements.namedItem('user').value.trim(), action: form.elements.namedItem('action').value };
  void loadAudit();
};
$('moreAudit').onclick = () => void loadAudit(true);

async function loadSupportMode() {
  if (!state.owner) return;
  const current = ownerRead('loadSupportMode');
  const list = $('supportModeList'); list.replaceChildren(); $('supportModeStatus').textContent = 'Загрузка…';
  try {
    const { requests } = await communityRequest('support', { user: state.actor });
    if (!current()) return;
    $('supportModeStatus').textContent = requests?.length ? '' : 'Активных запросов нет.';
    for (const request of requests || []) {
      const row = make('li'); row.append(make('strong', request.display_name || 'Пользователь'), make('p', labelFor(request.requested_scopes)));
      if (request.status === 'approved') {
        row.append(button('Открыть разрешённый профиль', async () => {
          try {
            const profile = request.requested_scopes.includes('profile.read') ? (await communityRequest('support-account', { user: state.actor, id: request.id })).profile : null;
            if (!current() || !row.isConnected) return;
            if (profile) row.append(infoList([['Имя', profile?.display_name], ['Username', profile?.username ? '@' + profile.username : '—'], ['Эмодзи', profile?.avatar]]));
            if (request.requested_scopes.includes('profile.update')) {
              const name = document.createElement('input'); name.value = profile?.display_name || ''; name.maxLength = 40; name.setAttribute('aria-label', 'Новое имя');
              row.append(name, button('Сохранить имя', async () => {
                try { await communityRequest('support-account', { user: state.actor, id: request.id, action: { display_name: name.value.trim() } }); $('supportModeStatus').textContent = 'Профиль сохранён.'; }
                catch (error) { $('supportModeStatus').textContent = error.message; }
              }));
            }
          } catch (error) { $('supportModeStatus').textContent = error.message; }
        }));
      }
      if (request.status === 'approved') row.append(button('Завершить режим поддержки', async () => {
        try { await communityRequest('support', { user: state.actor, action: { type: 'complete', request_id: request.id } }); await loadSupportMode(); }
        catch (error) { $('supportModeStatus').textContent = error.message; }
      }));
      list.append(row);
    }
  } catch (error) { if (current()) $('supportModeStatus').textContent = error.message; }
}

login.onsubmit = async event => {
  event.preventDefault(); const form = event.currentTarget; const submit = form.querySelector('button'); submit.disabled = true;
  try { await setPersistence(auth, browserSessionPersistence); await signInWithEmailAndPassword(auth,
    form.elements.namedItem('email').value, form.elements.namedItem('password').value); }
  catch { $('communityStatus').textContent = 'Не удалось войти. Проверь почту и пароль владельца.'; }
  finally { form.elements.namedItem('password').value = ''; submit.disabled = false; }
};
moderatorToggle.onclick = () => { moderatorLogin.hidden = !moderatorLogin.hidden; moderatorToggle.setAttribute('aria-expanded', String(!moderatorLogin.hidden)); };
moderatorLogin.onsubmit = async event => {
  event.preventDefault(); const form = event.currentTarget; const submit = form.querySelector('button'); submit.disabled = true;
  try { const { error } = await client.auth.signInWithPassword({ email: form.elements.namedItem('email').value, password: form.elements.namedItem('password').value });
    if (error) throw error; }
  catch { $('communityStatus').textContent = 'Не удалось войти как модератор.'; }
  finally { form.elements.namedItem('password').value = ''; submit.disabled = false; }
};
$("moderatorSignOut").onclick = async () => {
  await client.auth.signOut({ scope: 'local' });
  $("moderatorSignOut").hidden = true; moderatorToggle.hidden = false; login.hidden = false;
  controls.hidden = true; $('communityStatus').textContent = 'Ты вышел из режима модератора.';
};

client.auth.onAuthStateChange((_event, session) => {
  if (!session?.user) {
    if (!state.owner) {
      state.session++; state.actor = null; controls.hidden = true;
      clearPrivatePanels();
      $('moderatorSignOut').hidden = true; login.hidden = false; moderatorToggle.hidden = false;
    }
    return;
  }
  if (state.owner) return;
  state.session++;
  clearPrivatePanels();
  state.actor = { access_token: session.access_token, id: session.user.id }; state.owner = false;
  login.hidden = true; moderatorLogin.hidden = true; moderatorToggle.hidden = true;
  setTimeout(loadMode, 0);
});

onAuthStateChanged(auth, account => {
  state.session++;
  clearPrivatePanels();
  state.owner = account?.uid === ownerId;
  state.actor = state.owner ? account : null;
  login.hidden = state.owner;
  moderatorLogin.hidden = true;
  $('moderatorSignOut').hidden = true;
  moderatorToggle.hidden = state.owner;
  controls.hidden = !state.owner;
  if (!state.owner) {
    void loadMode();
    $('communityStatus').textContent = account ? 'Эта страница доступна владельцу сайта или модератору.' : 'Войди как владелец или модератор.';
    return;
  }
  for (const nav of document.querySelectorAll('[data-admin-view]')) nav.hidden = false;
  $('refreshModeration').hidden = false; $('togglePublishedComments').hidden = false;
  $('ownerProfile').textContent = 'Владелец сайта · ' + (account.email || '');
  $('communityStatus').textContent = '';
  state.published = false;
  const requested = location.hash.slice(1);
  switchView(sections.some(item => item.dataset.adminView === requested) ? requested : sections[0].dataset.adminView);
});

for (const [id, operation] of [['linkProfile','link'], ['unlinkProfile','unlink']]) {
  const control = $(id);
  if (!control) continue;
  control.onclick = async () => {
    const actor = auth.currentUser;
    if (!actor || actor.uid !== ownerId || control.disabled) return;
    const current = ownerRead('link');
    const status = $('linkStatus');
    control.disabled = true;
    try {
      let session;
      if (operation === 'link') {
        session = (await client.auth.getSession()).data.session;
        if (!current()) return;
        if (!session) throw Error('Сначала войди в аккаунт сообщества.');
        const {data,error} = await client.from('community_profiles').select('username').eq('user_id', session.user.id).maybeSingle();
        if (!current()) return;
        if (error || !data?.username) throw Error('Заверши регистрацию профиля.');
        if (!confirm('Привязать @' + data.username + ' к владельцу сайта?')) return;
      } else if (!confirm('Отключить профиль владельца и убрать его знак?')) return;
      await communityRequest('owner-profile',{user:actor,profileSession:session,action:{operation,profile_id:session?.user.id}});
      if (current()) status.textContent = operation === 'link' ? 'Профиль привязан.' : 'Привязка отключена.';
    } catch (error) { if (current()) status.textContent = error.message; }
    finally { control.disabled = false; }
  };
}
