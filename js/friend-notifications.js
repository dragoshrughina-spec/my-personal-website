import { socialText as t } from './social-locale.js';
import { friendsRpc, callGameRoom } from './friend-session.js';
import { client } from './community-session.js';

// No server-provided URL, HTML or selector is ever used.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GAME_KINDS = new Set(['game_invite', 'game_accepted', 'game_declined']);
const isUuid = value => typeof value === 'string' && UUID_RE.test(value.trim());
const normalizeName = value => String(value || '').trim().replace(/^@+/, '').toLowerCase();

const targets = new Map([
  ['friend_request', [() => t('Заявка в друзья','Friend request'), 'requests', 'incomingRequestsSection']],
  ['friend_accepted', [() => t('Теперь вы друзья','You are now friends'), 'friends', 'friendsListSection']],
  ['game_invite', [() => t('Приглашение в игру','Game invitation'), 'invites', 'gameInvitesSection']],
  ['game_accepted', [() => t('Приглашение принято','Invitation accepted'), 'invites', 'gameInvitesSection']],
  ['game_declined', [() => t('Приглашение отклонено','Invitation declined'), 'invites', 'gameInvitesSection']],
]);
const byId = id => document.getElementById(id);
const button = byId('friendAlerts');
const count = byId('friendAlertCount');
const dialog = byId('friendInbox');
const status = byId('friendInboxStatus');
const list = byId('friendInboxList');
const all = byId('friendReadAll');
const dates = { format: value => new Intl.DateTimeFormat(t('ru','en'), { dateStyle: 'medium', timeStyle: 'short' }).format(value) };
let generation = 0;
let sequence = 0;
let pending = null;
let cachedSeaRooms = [];
let enrichedContractSeen = false;

const prefs = byId('friendPreferences');
const options = byId('friendPreferenceOptions');
const feedback = byId('friendPreferenceStatus');
const save = byId('friendPreferenceSave');
const friends = byId('notifyFriends');
const games = byId('notifyGames');
let settingsTask = null;
let shownNotices = [];
function renderNotificationLabels() {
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
}
renderNotificationLabels();
window.addEventListener('dsv:languagechange', () => {
  renderNotificationLabels();
  if (shownNotices.length) list.replaceChildren(...shownNotices.map(entry));
  if (!button.hidden) button.setAttribute('aria-label', t('Уведомления. Непрочитанных ','Notifications. Unread: ') + (count.textContent || '0'));
});

function hasBattleshipSupport() {
  return Boolean(byId('battleshipInvites')) && !client?.simulatedOpponent;
}

function hasMatchingXoInvite(item, xoInvites) {
  const actor = normalizeName(item?.username);
  if (!actor || !Array.isArray(xoInvites)) return false;
  return xoInvites.some(inv => {
    if (normalizeName(inv?.user?.username) !== actor) return false;
    if (item.kind === 'game_invite') return inv.direction === 'incoming' && inv.status === 'pending';
    if (item.kind === 'game_accepted') return inv.direction === 'outgoing' && inv.status === 'accepted';
    if (item.kind === 'game_declined') return inv.direction === 'outgoing' && inv.status === 'declined';
    return false;
  });
}

function findBattleshipRoomForNotice(item, rooms) {
  if (!Array.isArray(rooms) || !rooms.length) return null;
  const actor = normalizeName(item?.username);
  if (!actor) return null;
  const byPeer = rooms.filter(r => r && r.peer && normalizeName(r.username) === actor);
  if (!byPeer.length) return null;
  if (item.kind === 'game_invite') {
    return byPeer.find(r => r.status === 'waiting' && r.seat === 2) ||
      byPeer.find(r => r.status === 'placing' || r.status === 'playing') ||
      null;
  }
  if (item.kind === 'game_accepted') {
    return byPeer.find(r => (r.status === 'placing' || r.status === 'playing') && r.seat === 1) ||
      byPeer.find(r => r.status === 'placing' || r.status === 'playing') ||
      null;
  }
  if (item.kind === 'game_declined') {
    return byPeer.find(r => r.status === 'cancelled') || null;
  }
  return null;
}

export function resolveNotificationAction(
  item,
  { battleshipRooms = [], xoInvites = [], battleshipEnabled = false, enrichedContract = false } = {}
) {
  const explicitGame = String(item?.game || item?.gameId || '').trim().toLowerCase();
  const explicitRoom = item?.roomId ?? item?.room_id ?? item?.sourceId ?? item?.source_id;
  const explicitInvite = item?.inviteId ?? item?.invite_id;
  if (explicitGame === 'chess') {
    if (!isUuid(explicitRoom) || !isUuid(explicitInvite)) return {type:'stale-game'};
    return {type:'chess',roomId:explicitRoom,inviteId:explicitInvite};
  }
  if (explicitGame === 'battleship') {
    if (!battleshipEnabled) return { type: 'section' };
    if (isUuid(explicitRoom)) return { type: 'battleship', roomId: explicitRoom.trim().toLowerCase(), exact: true };
    return { type: 'battleship-invalid' };
  }
  if (explicitGame === 'xo') {
    if (isUuid(explicitRoom)) {
      return {
        type: 'xo',
        roomId: explicitRoom.trim().toLowerCase(),
        inviteId: isUuid(explicitInvite) ? explicitInvite.trim().toLowerCase() : null,
      };
    }
    return { type: 'stale-game' };
  }
  if (!GAME_KINDS.has(item?.kind)) return { type: 'section' };
  if (enrichedContract && !explicitGame && explicitRoom === undefined) {
    return { type: 'stale-game' };
  }
  if (!battleshipEnabled) return { type: 'section' };
  if (explicitRoom !== undefined && explicitRoom !== null) {
    if (isUuid(explicitRoom)) {
      const exact = battleshipRooms.find(r => isUuid(r?.id) && r.id.trim().toLowerCase() === explicitRoom.trim().toLowerCase());
      if (exact) return { type: 'battleship', roomId: exact.id.trim().toLowerCase(), exact: true };
    } else if (String(explicitRoom).trim() !== '' && !hasMatchingXoInvite(item, xoInvites)) {
      return { type: 'battleship-invalid' };
    }
  }
  const matched = findBattleshipRoomForNotice(item, battleshipRooms);
  if (!matched || hasMatchingXoInvite(item, xoInvites)) return { type: 'section' };
  if (!isUuid(matched.id)) return { type: 'battleship-invalid' };
  return { type: 'battleship', roomId: matched.id.trim().toLowerCase(), exact: false };
}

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
  cachedSeaRooms = [];
  enrichedContractSeen = false;
  if (dialog.open) dialog.close();
  button.hidden = true;
  button.removeAttribute('aria-label');
  count.textContent = status.textContent = '';
  shownNotices = [];
  list.replaceChildren();
  all.disabled = true;
}

function entry(item) {
  const [makeTitle, filter, section] = targets.get(item.kind);
  const baseTitle = makeTitle();
  const xoInvites = window.DragosFriendsUI?.getGameInvites?.() || [];
  const resolution = resolveNotificationAction(item, {
    battleshipRooms: cachedSeaRooms,
    xoInvites,
    battleshipEnabled: hasBattleshipSupport(),
    enrichedContract: enrichedContractSeen,
  });
  const isSea = resolution.type === 'battleship' || resolution.type === 'battleship-invalid';
  const isXo = resolution.type === 'xo';
  const isStale = resolution.type === 'stale-game';
  const title = resolution.type === 'chess' ? baseTitle + t(' · Шахматы', ' · Chess') : isSea
    ? baseTitle + ' · ' + t('Морской бой', 'Battleship')
    : isXo
      ? baseTitle + ' · ' + t('Крестики-нолики', 'Tic-Tac-Toe')
      : isStale
        ? baseTitle + ' · ' + t('Устарело', 'Outdated')
        : baseTitle;
  const li = document.createElement('li');
  li.classList.toggle('unread', !item.read);
  const action = document.createElement('button');
  action.type = 'button';
  if (resolution.type === 'chess') action.dataset.chessRoom = resolution.roomId;
  else if (resolution.type === 'battleship') action.dataset.battleshipRoom = resolution.roomId;
  else if (resolution.type === 'battleship-invalid') action.dataset.battleshipInvalid = 'true';
  else if (resolution.type === 'xo') {
    action.dataset.xoRoom = resolution.roomId;
    if (resolution.inviteId) action.dataset.xoInvite = resolution.inviteId;
  } else if (isStale) {
    action.dataset.staleGame = 'true';
  }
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
    if (resolution.type === 'chess' && client.nativeChess) {
      const check=await callGameRoom(client,{game:'chess',action:'get',room:resolution.roomId},AbortSignal.timeout(10000));
      if (owner !== generation || !dialog.open) return;
      if (!check.ok || check.data.roomId!==resolution.roomId || check.data.via!=='friend' || check.data.inviteId !== resolution.inviteId ||
          !['waiting','playing','finished'].includes(check.data.status)) {
        status.textContent=t('Приглашение уже закрыто или недоступно.', 'Invitation closed or unavailable.');
        return;
      }
      dialog.close();
      window.location.assign('chess.html?room='+resolution.roomId+'&invite='+resolution.inviteId);
      return;
    }
    if (resolution.type === 'battleship' && isUuid(resolution.roomId)) {
      if (resolution.exact && hasBattleshipSupport()) {
        const check = await callGameRoom(client, { action: 'get', game: 'battleship', room: resolution.roomId }, AbortSignal.timeout(10000));
        if (owner !== generation || !dialog.open) return;
        if ((!check.ok && (client.roomAdmission==='game_room'||['NOT_FOUND','EXPIRED','ROUND_CLOSED'].includes(check.code))) ||
            (check.ok&&client.roomAdmission==='game_room'&&(check.data.roomId!==resolution.roomId||check.data.via!=='friend'||![1,2].includes(check.data.seat)||!['waiting','placing','playing','finished'].includes(check.data.status)))) {
          status.textContent = t(
            'Это уведомление устарело — комната уже закрыта или недоступна.',
            'This alert is outdated — the room is closed or unavailable.'
          );
          return;
        }
      }
      dialog.close();
      window.location.assign('battleship.html?room=' + encodeURIComponent(resolution.roomId));
      return;
    }
    if (resolution.type === 'battleship-invalid') {
      status.textContent = t(
        'У этого приглашения нет корректного ID комнаты. Открой общий список комнат Морского боя.',
        'This invitation has no valid room ID. Open the general Battleship room list.'
      );
      return;
    }
    if (resolution.type === 'stale-game') {
      status.textContent = t(
        'Это событие устарело — исходная партия уже завершена или заменена.',
        'This alert is outdated — the original match was closed or replaced.'
      );
      return;
    }
    if (resolution.type === 'xo' && isUuid(resolution.roomId)) {
      let verified = null;
      if(client.roomAdmission==='game_room'){
        const check=await callGameRoom(client,{action:'get',game:'xo',room:resolution.roomId},AbortSignal.timeout(10000));
        if(owner!==generation || !dialog.open)return;
        const d=check.data;
        if(!check.ok || d?.roomId!==resolution.roomId || d.via!=='friend' ||
            !isUuid(resolution.inviteId) || d.inviteId!==resolution.inviteId || ![1,2].includes(d.seat) ||
            !['waiting','playing','finished'].includes(d.status)){
          status.textContent=t('Приглашение уже закрыто или недоступно.','This invitation is closed or unavailable.');return;
        }
        window.location.assign('tic-tac-toe.html?room='+d.roomId+'&invite='+d.inviteId);return;
      }
      if (hasBattleshipSupport()) {
        const check = await callGameRoom(client, { action: 'get', game: 'xo', room: resolution.roomId }, AbortSignal.timeout(10000));
        if (owner !== generation || !dialog.open) return;
        if (!check.ok && ['NOT_FOUND', 'EXPIRED', 'ROUND_CLOSED'].includes(check.code)) {
          status.textContent = t(
            'Это событие устарело — исходная партия уже завершена или заменена.',
            'This alert is outdated — the original match was closed or replaced.'
          );
          return;
        }
        if (check.ok) verified = check.data;
      }
      dialog.close();
      document.querySelector('[data-friends-filter="invites"]')?.click();
      const destination = byId('gameInvitesSection');
      if (destination) {
        destination.tabIndex = -1;
        destination.focus();
        destination.scrollIntoView({ block: 'start' });
      }
      window.dispatchEvent(new CustomEvent('dragos-friends-open-xo-notice', {
        detail: {
          roomId: resolution.roomId,
          inviteId: verified?.inviteId || resolution.inviteId || null,
          status: verified?.status || null,
          seat: verified?.seat || null,
          peer: verified?.peer || null,
          via: verified?.via || 'friend',
        },
      }));
      return;
    }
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

async function request(action = 'list', id, { userOpened = false } = {}) {
  const ticket = ++sequence;
  pending?.abort();
  const abort = pending = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 12000);
  all.disabled = true;
  list.inert = true;
  for (const itemBtn of list.querySelectorAll('button')) itemBtn.disabled = true;
  status.textContent = action === 'list' ? t('Загружаем уведомления…','Loading notifications…') : t('Сохраняем…','Saving…');
  try {
    const args = { p_action: action };
    if (id) args.p_id = id;
    const { data, error } = await friendsRpc(client, 'friend_notifications', args, abort.signal);
    if (ticket !== sequence) return false;
    if (error) throw error;
    if (!Array.isArray(data?.items) || !Number.isInteger(data.unread)) throw Error();
    const visibleItems = data.items.filter(item => targets.has(item.kind));
    if (client?.roomAdmission === 'game_room' || visibleItems.some(item => typeof item?.game === 'string' && item.game.trim() !== '')) {
      enrichedContractSeen = true;
    }
    if (action === 'list') {
      const needsLegacyCorrelation =
        hasBattleshipSupport() &&
        !enrichedContractSeen &&
        visibleItems.some(item => GAME_KINDS.has(item.kind));
      if (needsLegacyCorrelation) {
        try {
          const sea = await friendsRpc(client, 'battleship', { p_action: 'list' }, abort.signal);
          if (ticket !== sequence) return false;
          cachedSeaRooms = !sea.error && Array.isArray(sea.data) ? sea.data : [];
        } catch {
          if (ticket !== sequence) return false;
          cachedSeaRooms = [];
        }
      } else {
        cachedSeaRooms = [];
      }
    }
    shownNotices = visibleItems;
    list.replaceChildren(...visibleItems.map(entry));
    count.textContent = data.unread ? String(data.unread) : '';
    button.setAttribute('aria-label', t('Уведомления. Непрочитанных ','Notifications. Unread: ') + data.unread);
    button.hidden = false;
    status.textContent = !list.childElementCount ? t('Здесь пока тихо.','No notifications yet.') :
      data.unread ? t('Непрочитанных — ','Unread: ') + data.unread : t('Всё прочитано.','All caught up.');
    all.disabled = !data.unread;
    if (userOpened) {
      window.dispatchEvent(new CustomEvent('dragos-friends-inbox-opened', { detail: { unread: data.unread } }));
    }
    return true;
  } catch (error) {
    if (ticket !== sequence) return false;
    shownNotices = [];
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
  if (!pending) void request('list', undefined, { userOpened: true });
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
