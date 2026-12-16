import { socialText as t } from './social-locale.js';
import { clearRecord, showRecord } from './friend-record.js';
import { friendsRpc } from './friend-session.js';
import { client } from './community-session.js';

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

const title = element('h2', 'friendRoomTitle', 'Крестики-нолики');
const mark = element('p', 'friendRoomMark', '');
const status = element('p', 'friendRoomStatus', '');
status.setAttribute('role', 'status');
status.setAttribute('aria-live', 'polite');
const board = element('div', 'friendRoomBoard', '');
board.setAttribute('role', 'group');
board.setAttribute('aria-label', 'Игровое поле');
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
const refresh = element('button', 'friendRoomRefresh', 'Обновить');
const closeButton = element('button', 'friendRoomClose', 'Закрыть');
refresh.type = closeButton.type = 'button';
const controls = element('div', 'friendRoomControls', '');
const replay = element('button', 'friendRoomReplay', t('Реванш','Rematch'));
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
  mark.textContent = state ? demo + 'Ты играешь за ' + state.mark : demo;
  if (message) status.textContent = message;
  else if (state.result === 'draw') status.textContent = 'Ничья!';
  else if (state.result) status.textContent = state.result === state.mark ? 'Ты победил!' : 'Победил соперник.';
  else status.textContent = state.turn === state.mark ? 'Твой ход.' : 'Сейчас ход соперника.';
  replay.hidden = !state?.result || !room.rematch || room.busy;
  board.hidden = !state;
  board.setAttribute('aria-busy', String(room.busy));
  cells.forEach((cell, index) => {
    const value = state?.board[index] || '';
    cell.textContent = value;
    cell.dataset.value = value;
    cell.setAttribute('aria-label', 'Ряд ' + (1 + Math.floor(index / 3)) +
      ', столбец ' + (1 + index % 3) + ', ' + (value || 'пусто'));
    // Keep keyboard focus on the previously played cell during a refresh.
    cell.setAttribute('aria-disabled', String(!canMove(room, index)));
  });
  refresh.disabled = room.busy;
  refresh.textContent = room.failed ? 'Попробовать снова' : 'Обновить';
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
  render(room, moving ? 'Сохраняем ход…' : room.state ? '' : 'Открываем партию…');
  try {
    const args = { p_invite_id: room.inviteId };
    if (moving) Object.assign(args, { p_cell: cell, p_revision: room.state.revision });
    const { data, error } = await friendsRpc(client, moving ? 'play_friend_move' : 'friend_room', args, abort.signal);
    if (active !== room || room.sequence !== ticket || !dialog.open) return;
    if (error) throw error;
    if (!data || !Array.isArray(data.board) || data.board.length !== 9 ||
        !data.board.every(value => ['', 'X', 'O'].includes(value)) ||
        !['X', 'O'].includes(data.mark) || !Number.isInteger(data.revision)) throw Error();
    room.state = data;
    room.failed = false;
    room.busy = false;
    render(room);
    if (data.result && room.peerId && !room.recordShown) {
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
    render(room, error?.message === 'EXPIRED' ? 'Срок партии истёк. Отправьте новое приглашение.' : unavailable ? 'Партия недоступна. Проверь приглашение и вход в аккаунт.'
      : moving ? 'Ход не подтверждён. Обнови поле, чтобы проверить результат.'
        : 'Не удалось загрузить партию. Проверь соединение и попробуй снова.');
  } finally {
    clearTimeout(deadline);
  }
}

function close() {
  const room = active;
  active = null;
  clearRecord(record);
  if (room) {
    room.sequence += 1;
    clearTimeout(room.timer);
    room.abort?.abort();
  }
  if (dialog.open) dialog.close();
  render({ state: null, busy: false }, 'Партия закрыта.');
}

function open(inviteId, peerId, rematch) {
  if (active) close();
  const room = { inviteId, peerId, rematch, state: null, failed: false, busy: false, sequence: 0 };
  active = room;
  render(room, 'Открываем партию…');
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
window.addEventListener('pagehide', close);

// The Friends controller also calls close() during account changes.
window.DragosFriendRoom = Object.freeze({ open, close });
