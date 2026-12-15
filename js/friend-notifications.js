import { socialText as t } from './social-locale.js';
import { friendsRpc } from './friend-session.js';
import { client } from './community-session.js';

// No server-provided URL, HTML or selector is ever used.
const targets = new Map([
  ['friend_request', [t('Заявка в друзья','Friend request'), 'requests', 'incomingRequestsSection']],
  ['friend_accepted', [t('Теперь вы друзья','You are now friends'), 'friends', 'friendsListSection']],
  ['game_invite', [t('Приглашение в игру','Game invitation'), 'invites', 'gameInvitesSection']],
  ['game_accepted', [t('Приглашение принято','Invitation accepted'), 'invites', 'gameInvitesSection']],
  ['game_declined', [t('Приглашение отклонено','Invitation declined'), 'invites', 'gameInvitesSection']],
]);
const byId = id => document.getElementById(id);
const button = byId('friendAlerts');
const count = byId('friendAlertCount');
const dialog = byId('friendInbox');
const status = byId('friendInboxStatus');
const list = byId('friendInboxList');
const all = byId('friendReadAll');
const dates = new Intl.DateTimeFormat(t('ru','en'), { dateStyle: 'medium', timeStyle: 'short' });
let generation = 0;
let sequence = 0;
let pending = null;

const prefs = byId('friendPreferences');
const options = byId('friendPreferenceOptions');
const feedback = byId('friendPreferenceStatus');
const save = byId('friendPreferenceSave');
const friends = byId('notifyFriends');
const games = byId('notifyGames');
let settingsTask = null;
byId('friendInboxTitle').textContent = byId('friendAlertsText').textContent = t('Уведомления','Notifications');
byId('friendInboxClose').textContent = t('Закрыть','Close');
all.textContent = t('Прочитать все','Mark all as read');
byId('friendPreferenceTitle').textContent = t('Что присылать','Notification settings');
byId('notifyFriendsText').textContent = t('Заявки в друзья и их принятие','Friend requests and acceptances');
byId('notifyGamesText').textContent = t('Приглашения в игру и ответы','Game invitations and responses');
byId('friendPreferenceHint').textContent = t(
  'Настройки влияют только на новые уведомления. Сами заявки и приглашения останутся в своих разделах.',
  'Only new alerts are affected. Requests and invitations will still arrive in their tabs.');
save.textContent = t('Сохранить','Save');
function clearSettings() {
  settingsTask?.abort();
  settingsTask = null;
  prefs.open = false;
  options.disabled = options.hidden = true;
  friends.checked = games.checked = false;
  feedback.textContent = '';
}
async function settings(update = false) {
  if (!prefs.open || !dialog.open || settingsTask || (update && options.disabled)) return;
  const task = settingsTask = new AbortController();
  const timeout = setTimeout(() => task.abort(), 12000);
  const args = update ? { p_friends:friends.checked, p_games:games.checked } : {};
  options.disabled = true;
  if (!update) options.hidden = true;
  feedback.textContent = update ? t('Сохраняем…','Saving…') : t('Загрузка…','Loading…');
  try {
    const { data, error } = await friendsRpc(client, 'friend_notification_settings', args, task.signal);
    if (task !== settingsTask) return;
    if (error || typeof data?.friends !== 'boolean' || typeof data.games !== 'boolean' ||
        (update && (data.friends !== args.p_friends || data.games !== args.p_games))) throw Error();
    friends.checked = data.friends;
    games.checked = data.games;
    options.hidden = options.disabled = false;
    feedback.textContent = update ? t('Настройки сохранены.','Settings saved.') : '';
  } catch {
    if (task !== settingsTask) return;
    options.hidden = true;
    feedback.textContent = t('Нет подтверждения. Сверни и открой настройки снова.',
      'No confirmation. Close and reopen settings to retry.');
  } finally {
    clearTimeout(timeout);
    if (task === settingsTask) settingsTask = null;
  }
}
prefs.addEventListener('toggle', () => {
  if (prefs.open && options.hidden) void settings();
});
save.addEventListener('click', () => void settings(true));
dialog.addEventListener('close', () => {
  if (!dialog.open) clearSettings();
});

function reset() {
  clearSettings();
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
  label.textContent = (item.read ? '' : t('Новое · ','New · ')) + title;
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
  status.textContent = action === 'list' ? t('Загружаем уведомления…','Loading notifications…') : t('Сохраняем…','Saving…');
  try {
    const args = { p_action: action };
    if (id) args.p_id = id;
    const { data, error } = await friendsRpc(client, 'friend_notifications', args, abort.signal);
    if (ticket !== sequence) return false;
    if (error) throw error;
    if (!Array.isArray(data?.items) || !Number.isInteger(data.unread)) throw Error();
    list.replaceChildren(...data.items.filter(item => targets.has(item.kind)).map(entry));
    count.textContent = data.unread ? String(data.unread) : '';
    button.setAttribute('aria-label', t('Уведомления. Непрочитанных ','Notifications. Unread: ') + data.unread);
    button.hidden = false;
    status.textContent = !list.childElementCount ? t('Здесь пока тихо.','No notifications yet.') :
      data.unread ? t('Непрочитанных — ','Unread: ') + data.unread : t('Всё прочитано.','All caught up.');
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
      button.setAttribute('aria-label', t('Уведомления','Notifications'));
    }
    status.textContent = t('Нет подтверждения от сервера. Закрой и снова открой уведомления.','No confirmation. Reopen notifications to try again.');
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
