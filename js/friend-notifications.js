import { client } from './community-session.js';

// No server-provided URL, HTML or selector is ever used.
const targets = new Map([
  ['friend_request', ['Заявка в друзья', 'requests', 'incomingRequestsSection']],
  ['friend_accepted', ['Теперь вы друзья', 'friends', 'friendsListSection']],
  ['game_invite', ['Приглашение в игру', 'invites', 'gameInvitesSection']],
  ['game_accepted', ['Приглашение принято', 'invites', 'gameInvitesSection']],
  ['game_declined', ['Приглашение отклонено', 'invites', 'gameInvitesSection']],
]);
const byId = id => document.getElementById(id);
const button = byId('friendAlerts');
const count = byId('friendAlertCount');
const dialog = byId('friendInbox');
const status = byId('friendInboxStatus');
const list = byId('friendInboxList');
const all = byId('friendReadAll');
const dates = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
let generation = 0;
let sequence = 0;
let pending = null;

function reset() {
  generation++;
  sequence++;
  pending?.abort();
  pending = null;
  if (dialog.open) dialog.close();
  button.hidden = true;
  button.removeAttribute('aria-label');
  count.textContent = status.textContent = '';
  list.replaceChildren();
  all.disabled = true;
}

function entry(item) {
  const [title, filter, section] = targets.get(item.kind);
  const li = document.createElement('li');
  li.classList.toggle('unread', !item.read);
  const action = document.createElement('button');
  action.type = 'button';
  const label = document.createElement('strong');
  label.textContent = (item.read ? '' : 'Новое · ') + title;
  const time = document.createElement('time');
  time.dateTime = item.createdAt;
  time.textContent = dates.format(new Date(item.createdAt));
  action.append(label);
  if (item.username) action.append(document.createTextNode('@' + item.username));
  action.append(time);
  const owner = generation;
  action.addEventListener('click', async () => {
    if (owner !== generation || pending || !dialog.open) return;
    const updatedInbox = !item.read;
    if (updatedInbox && !await request('read', item.id)) return;
    if (owner !== generation || !dialog.open) return;
    dialog.close();
    document.querySelector('[data-friends-filter="' + filter + '"]').click();
    const destination = byId(section);
    destination.tabIndex = -1;
    destination.focus();
    destination.scrollIntoView({ block: 'start' });
    const refreshBtn = byId('friendsRefresh');
    if (refreshBtn && !refreshBtn.disabled) {
      if (updatedInbox) refreshBtn.dispatchEvent(new MouseEvent('click', { detail: -1 }));
      else refreshBtn.click();
    }
  });
  li.append(action);
  return li;
}

const HIDE_ON_ERROR_CODES = new Set(['AUTH_REQUIRED', 'PGRST202', '42883', 'PGRST301', 'PGRST303', '42501']);

async function request(action = 'list', id) {
  const ticket = ++sequence;
  pending?.abort();
  const abort = pending = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 12000);
  all.disabled = true;
  list.inert = true;
  status.textContent = action === 'list' ? 'Загружаем уведомления…' : 'Сохраняем…';
  try {
    if (!client) {
      const err = new Error('AUTH_REQUIRED');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }
    if (typeof client.auth?.getSession === 'function') {
      const sessionResult = await client.auth.getSession();
      if (ticket !== sequence) return false;
      if (!sessionResult?.data?.session) {
        const err = new Error('AUTH_REQUIRED');
        err.code = 'AUTH_REQUIRED';
        throw err;
      }
    }
    const args = { p_action: action };
    if (id) args.p_id = id;
    const rpc = client.rpc('friend_notifications', args);
    const { data, error } = await (rpc.abortSignal ? rpc.abortSignal(abort.signal) : rpc);
    if (ticket !== sequence) return false;
    if (error) throw error;
    if (!Array.isArray(data?.items) || !Number.isInteger(data.unread)) throw Error();
    list.replaceChildren(...data.items.filter(item => targets.has(item.kind)).map(entry));
    count.textContent = data.unread ? String(data.unread) : '';
    button.setAttribute('aria-label', 'Уведомления. Непрочитанных ' + data.unread);
    button.hidden = false;
    status.textContent = !list.childElementCount ? 'Здесь пока тихо.' :
      data.unread ? 'Непрочитанных — ' + data.unread : 'Всё прочитано.';
    all.disabled = !data.unread;
    return true;
  } catch (error) {
    if (ticket !== sequence) return false;
    list.replaceChildren();
    count.textContent = '';
    all.disabled = true;
    const shouldHide = !dialog.open || HIDE_ON_ERROR_CODES.has(error?.code) ||
      ['AUTH_REQUIRED', 'PROFILE_REQUIRED'].includes(error?.message);
    if (shouldHide) {
      if (dialog.open) dialog.close();
      button.hidden = true;
      button.removeAttribute('aria-label');
    } else {
      button.setAttribute('aria-label', 'Уведомления');
    }
    status.textContent = 'Нет подтверждения от сервера. Закрой и снова открой уведомления.';
    return false;
  } finally {
    clearTimeout(deadline);
    if (ticket === sequence) {
      list.inert = false;
      pending = null;
    }
  }
}

button.addEventListener('click', () => {
  if (button.hidden) return;
  dialog.showModal();
  if (!pending) void request();
});
byId('friendInboxClose').addEventListener('click', () => dialog.close());
all.addEventListener('click', () => {
  if (dialog.open && !pending) void request('read_all');
});

// Only the controller that has already received a confirmed session enables this.
window.DragosFriendInbox = Object.freeze({
  reset,
  refresh() {
    if (!pending || !dialog.open) void request();
  },
});
