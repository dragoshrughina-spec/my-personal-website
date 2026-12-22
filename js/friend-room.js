import { socialText as t } from './social-locale.js';
import { clearRecord, showRecord } from './friend-record.js';
import { friendsRpc } from './friend-session.js';
import { client } from './community-session.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_ROOM_KEY = 'dragos.friendRoom.active.v1';

function roomStorage() {
  try { return window.sessionStorage; } catch { return null; }
}

function clearStoredInvite() {
  try { roomStorage()?.removeItem(ACTIVE_ROOM_KEY); } catch { /* ignore unavailable storage */ }
}

function saveStoredRoom(userId, inviteId, roomId = null, via = 'friend') {
  if (!UUID_RE.test(String(userId || '').trim()) || !UUID_RE.test(String(inviteId || '').trim())) return;
  const cleanRoomId = UUID_RE.test(String(roomId || '').trim()) ? String(roomId).trim().toLowerCase() : null;
  try {
    roomStorage()?.setItem(ACTIVE_ROOM_KEY, JSON.stringify({
      v: 1,
      userId: String(userId).trim().toLowerCase(),
      inviteId: String(inviteId).trim().toLowerCase(),
      roomId: cleanRoomId,
      via: via === 'code' ? 'code' : 'friend',
    }));
  } catch { /* ignore unavailable storage */ }
}

function getStoredRoom(expectedUserId) {
  const uid = String(expectedUserId || '').trim().toLowerCase();
  if (!UUID_RE.test(uid)) return null;
  try {
    const raw = roomStorage()?.getItem(ACTIVE_ROOM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.v !== 1 || parsed.userId !== uid || !UUID_RE.test(String(parsed.inviteId || ''))) {
      clearStoredInvite();
      return null;
    }
    return {
      inviteId: parsed.inviteId.toLowerCase(),
      roomId: UUID_RE.test(String(parsed.roomId || '')) ? parsed.roomId.toLowerCase() : null,
      via: parsed.via === 'code' ? 'code' : 'friend',
    };
  } catch {
    clearStoredInvite();
    return null;
  }
}

function getStoredInviteId(expectedUserId) {
  return getStoredRoom(expectedUserId)?.inviteId || null;
}

const dialog = document.createElement('dialog');
dialog.id = 'friendRoom';
dialog.setAttribute('aria-labelledby', 'friendRoomTitle');
dialog.setAttribute('aria-describedby', 'friendRoomStatus');

function element(tag, id, text) {
  const el = document.createElement(tag);
  el.id = id;
  el.textContent = text;
  return el;
}

const title = element('h2', 'friendRoomTitle', t('Крестики-нолики', 'Tic-Tac-Toe'));
const mark = element('p', 'friendRoomMark', '');
const status = element('p', 'friendRoomStatus', '');
status.setAttribute('role', 'status');
status.setAttribute('aria-live', 'polite');
const board = element('div', 'friendRoomBoard', '');
board.setAttribute('role', 'group');
board.setAttribute('aria-label', t('Игровое поле', 'Game board'));
const cells = Array.from({ length: 9 }, (_, index) => {
  const cell = document.createElement('button');
  cell.type = 'button';
  cell.dataset.cell = String(index);
  cell.addEventListener('click', () => {
    if (active && canMove(active, index)) void request(active, index);
  });
  board.append(cell);
  return cell;
});
const refresh = element('button', 'friendRoomRefresh', t('Обновить', 'Refresh'));
const closeButton = element('button', 'friendRoomClose', t('Закрыть', 'Close'));
refresh.type = closeButton.type = 'button';
const controls = element('div', 'friendRoomControls', '');
const replay = element('button', 'friendRoomReplay', t('Реванш', 'Rematch'));
replay.hidden = true;
replay.type = 'button';
replay.addEventListener('click', () => {
  if (!active?.state?.result || !active.rematch || active.busy) return;
  const again = active.rematch;
  close();
  again();
});
controls.append(refresh, replay, closeButton);
const record = element('p', 'friendRoomRecord', '');
record.setAttribute('aria-live', 'polite');
record.hidden = true;
dialog.append(title, mark, status, board, record, controls);
document.body.append(dialog);

let active = null;

function canMove(room, cell) {
  const state = room.state;
  return Boolean(state && !room.busy && !room.failed && !state.result &&
    state.turn === state.mark && state.board[cell] === '');
}

function render(room, message) {
  const state = room.state;
  const demo = client.simulatedOpponent ? t('Демо · соперник — бот. ', 'Demo · simulated opponent. ') : '';
  const viaTag = room.via === 'code' ? t('Комната по коду · ', 'Code room · ') : '';
  mark.textContent = state ? demo + viaTag + t('Ты играешь за ', 'You play as ') + state.mark : demo + viaTag;
  if (message) status.textContent = message;
  else if (state.result === 'draw') status.textContent = t('Ничья!', 'Draw!');
  else if (state.result) status.textContent = state.result === state.mark ? t('Ты победил!', 'You won!') : t('Победил соперник.', 'Opponent won.');
  else status.textContent = state.turn === state.mark ? t('Твой ход.', 'Your turn.') : t('Сейчас ход соперника.', 'Opponent’s turn.');
  replay.textContent = room.via === 'code' ? t('Новая комната по коду', 'New code room') : t('Реванш', 'Rematch');
  replay.hidden = !state?.result || !room.rematch || room.busy;
  board.hidden = !state;
  board.setAttribute('aria-busy', String(room.busy));
  cells.forEach((cell, index) => {
    const value = state?.board[index] || '';
    cell.textContent = value;
    cell.dataset.value = value;
    cell.setAttribute('aria-label', t('Ряд ', 'Row ') + (1 + Math.floor(index / 3)) +
      t(', столбец ', ', column ') + (1 + index % 3) + ', ' + (value || t('пусто', 'empty')));
    // Keep keyboard focus on the previously played cell during a refresh.
    cell.setAttribute('aria-disabled', String(!canMove(room, index)));
  });
  refresh.disabled = room.busy;
  refresh.textContent = room.failed ? t('Попробовать снова', 'Try again') : t('Обновить', 'Refresh');
}

function schedule(room) {
  clearTimeout(room.timer);
  const state = room.state;
  if (!state || !dialog.open || document.hidden || room.busy || room.failed || state.result) return;
  if (state.turn !== state.mark) room.timer = setTimeout(() => request(room), 4000);
}

const AUTH_ERROR_CODES = new Set(['AUTH_REQUIRED', 'PGRST301', 'PGRST303', '42501']);
const UNAVAILABLE_MESSAGES = new Set(['AUTH_REQUIRED', 'PROFILE_REQUIRED', 'NOT_FOUND', 'ROOM_UNAVAILABLE', 'EXPIRED']);

async function request(room, cell) {
  if (active !== room || room.busy || !dialog.open) return;
  clearTimeout(room.timer);
  room.busy = true;
  const ticket = ++room.sequence;
  const moving = cell !== undefined;
  const abort = new AbortController();
  room.abort = abort;
  const deadline = setTimeout(() => abort.abort(), 12000);
  render(room, moving ? t('Сохраняем ход…', 'Saving move…') : room.state ? '' : t('Открываем партию…', 'Opening match…'));
  try {
    const args = { p_invite_id: room.inviteId };
    if (moving) Object.assign(args, { p_cell: cell, p_revision: room.state.revision });
    const { data, error } = await friendsRpc(client, moving ? 'play_friend_move' : 'friend_room', args, abort.signal);
    if (active !== room || room.sequence !== ticket || !dialog.open) return;
    if (error) throw error;
    if (!data || !Array.isArray(data.board) || data.board.length !== 9 ||
        !data.board.every(value => ['', 'X', 'O'].includes(value)) ||
        !['X', 'O'].includes(data.mark) || !Number.isInteger(data.revision)) throw Error();
    if (room.expectedRoomId && String(data.roomId || '').toLowerCase() !== room.expectedRoomId) {
      throw Object.assign(Error('NOT_FOUND'), { message: 'NOT_FOUND' });
    }
    room.roomId = UUID_RE.test(String(data.roomId || '')) ? String(data.roomId).toLowerCase() : room.expectedRoomId;
    room.state = data;
    room.failed = false;
    room.busy = false;
    if (data.result) clearStoredInvite();
    else if (room.userId) saveStoredRoom(room.userId, room.inviteId, room.roomId, room.via);
    render(room);
    window.dispatchEvent(new CustomEvent('dragos-friend-room-state', {
      detail: {
        inviteId: room.inviteId,
        roomId: room.roomId || null,
        via: room.via,
        result: data.result || null,
        open: dialog.open,
      },
    }));
    if (data.result && room.via !== 'code' && room.peerId && !room.recordShown) {
      room.recordShown = true;
      void showRecord(record, () => window.DragosFriendsAPI.getMatchRecord(room.peerId));
    }
    schedule(room);
  } catch (error) {
    if (active !== room || room.sequence !== ticket || !dialog.open) return;
    room.busy = false;
    if (moving && ['STALE_REVISION', 'GAME_OVER', 'WRONG_TURN', 'OCCUPIED'].includes(error?.message)) {
      // Resync without replaying an uncertain write.
      return request(room);
    }
    clearRecord(record);
    room.recordShown = false;
    room.failed = true;
    room.state = null;
    const unavailable = AUTH_ERROR_CODES.has(error?.code) || UNAVAILABLE_MESSAGES.has(error?.message);
    if (unavailable) clearStoredInvite();
    render(room, error?.message === 'EXPIRED'
      ? t('Срок партии истёк. Отправь новое приглашение.', 'This match has expired. Send a new invitation.')
      : unavailable
        ? t('Партия недоступна. Проверь приглашение и вход в аккаунт.', 'Match unavailable. Check the invitation and sign-in.')
        : moving
          ? t('Ход не подтверждён. Обнови поле, чтобы проверить результат.', 'Move not confirmed. Refresh the board to check the result.')
          : t('Не удалось загрузить партию. Проверь соединение и попробуй снова.', 'Could not load the match. Check your connection and try again.'));
  } finally {
    clearTimeout(deadline);
  }
}

function teardown({ preserveStored = false } = {}) {
  const room = active;
  active = null;
  clearRecord(record);
  if (!preserveStored) clearStoredInvite();
  if (room) {
    room.sequence += 1;
    clearTimeout(room.timer);
    room.abort?.abort();
  }
  if (dialog.open) dialog.close();
  render({ state: null, busy: false, via: 'friend' }, t('Партия закрыта.', 'Match closed.'));
  if (room && !preserveStored) {
    window.dispatchEvent(new CustomEvent('dragos-friend-room-state', {
      detail: {
        inviteId: room.inviteId,
        roomId: room.roomId || null,
        via: room.via,
        result: room.state?.result || null,
        open: false,
      },
    }));
  }
}

function close() {
  teardown({ preserveStored: false });
}

function open(inviteId, peerId, rematch, userId, options = {}) {
  if (active) close();
  const expectedRoomId = UUID_RE.test(String(options?.roomId || '').trim())
    ? String(options.roomId).trim().toLowerCase()
    : null;
  const via = options?.via === 'code' ? 'code' : 'friend';
  const room = {
    inviteId,
    peerId,
    rematch,
    userId: userId || null,
    expectedRoomId,
    roomId: expectedRoomId,
    via,
    state: null,
    failed: false,
    busy: false,
    sequence: 0,
  };
  active = room;
  if (room.userId) saveStoredRoom(room.userId, room.inviteId, room.roomId, room.via);
  render(room, t('Открываем партию…', 'Opening match…'));
  dialog.showModal();
  void request(room);
}

refresh.addEventListener('click', () => { if (active) void request(active); });
closeButton.addEventListener('click', close);
dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
dialog.addEventListener('close', () => { if (!dialog.open && active) close(); });
document.addEventListener('visibilitychange', () => {
  if (!active) return;
  if (document.hidden) clearTimeout(active.timer);
  else if (!active.failed && !active.state?.result) void request(active);
});
window.addEventListener('pagehide', () => teardown({ preserveStored: true }));

// The Friends controller also calls close() during account changes.
window.DragosFriendRoom = Object.freeze({
  open,
  close,
  isOpen: () => Boolean(active && dialog.open),
  getStoredInviteId,
  getStoredRoom,
  clearStoredInvite,
});
