// One synchronous auth observer per shared Supabase client. Never retain a JWT.
// A generation is an object, so even A -> B -> A invalidates the original intent.
const states = new WeakMap();
const denied = () => Object.assign(new Error('AUTH_REQUIRED'), { code: 'AUTH_REQUIRED' });

export function observeFriendsAuth(client, listener) {
  if (!client?.auth?.onAuthStateChange) throw denied();
  let state = states.get(client);
  if (!state) {
    state = { current: null, initialized: false, listeners: new Set() };
    const result = client.auth.onAuthStateChange((event, session) => {
      const id = event === 'SIGNED_OUT' ? null : session?.user?.id || null;
      const previous = state.current;
      if (!id || previous?.id !== id) {
        state.current = id ? { id, abort: new AbortController() } : null;
        previous?.abort.abort();
      }
      state.initialized = true;
      for (const notify of state.listeners) notify(event, session);
    });
    state.subscription = result?.data?.subscription ?? result?.subscription ?? result;
    states.set(client, state);
  }
  if (!listener) return;
  state.listeners.add(listener);
  if (state.initialized) {
    const user = state.current ? { id: state.current.id } : null;
    listener('INITIAL_SESSION', user ? { user } : null);
  }
  return {
    unsubscribe() {
      if (!state.listeners.delete(listener) || state.listeners.size) return;
      states.delete(client);
      state.current?.abort.abort();
      state.subscription?.unsubscribe?.();
    },
  };
}

// Called synchronously by each click handler, before its first await.
// The server still validates the JWT and determines the actor with auth.uid().
export async function friendsRpc(client, name, args, signal) {
  const state = states.get(client);
  const intent = state?.current;
  if (!intent || signal?.aborted) throw denied();
  const authSignal = intent.abort.signal;
  const pending = signal ? AbortSignal.any([authSignal, signal]) : authSignal;
  let cancel;
  const cancelled = new Promise((_, reject) => {
    cancel = () => reject(authSignal.aborted ? denied() : pending.reason);
    pending.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([client.auth.getSession(), cancelled]);
    const session = result?.data?.session;
    if (result?.error || session?.user?.id !== intent.id || state.current !== intent || authSignal.aborted) {
      throw denied();
    }
    pending.throwIfAborted();
    const query = client.rpc(name === 'friend_notifications' && client.chessAdmission === 'chess_room' ? 'chess_friend_notifications' : name, args);
    // PostgREST builders start fetch lazily. Bind this request to the checked
    // token so a later SDK lookup cannot substitute the next account's JWT.
    if (session.access_token) query.setHeader('Authorization', 'Bearer ' + session.access_token);
    if (query.abortSignal) query.abortSignal(pending);
    const response = await Promise.race([query, cancelled]);
    if (state.current !== intent || authSignal.aborted) throw denied();
    pending.throwIfAborted();
    return response;
  } finally {
    pending.removeEventListener('abort', cancel);
  }
}

const ROOM_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOM_CODE_RE = /^[0-9]{6}$/;
const ROOM_GAMES = new Set(['xo', 'battleship', 'chess']);
const ROOM_ACTIONS = new Set(['create', 'join', 'invite', 'accept', 'decline', 'cancel', 'get']);
const ROOM_STORAGE_PREFIX = 'dragos.gameRoom.v1.';
const KNOWN_ROOM_CODES = new Set([
  'CODE_UNAVAILABLE',
  'RATE_LIMITED',
  'POLICY_REQUIRED',
  'TELEGRAM_REQUIRED',
  'PROFILE_REQUIRED',
  'AUTH_REQUIRED',
  'INVALID_REQUEST',
  'REQUEST_CONFLICT',
  'CODE_BUSY',
  'NOT_FOUND',
  'INVITE_PENDING',
  'EXPIRED',
  'ROUND_CLOSED',
  'STALE_REVISION',
  'INVALID_LINK',
  'INVALID_CODE',
  'RPC_UNAVAILABLE',
]);

export function isRoomUuid(value) {
  return typeof value === 'string' && ROOM_UUID_RE.test(value.trim());
}

export function isRoomCode(value) {
  return typeof value === 'string' && ROOM_CODE_RE.test(value);
}

export function parseJoinHash(hash) {
  const raw = typeof hash === 'string' ? hash.trim() : '';
  if (!raw.startsWith('#join=')) return null;
  const payload = raw.slice('#join='.length);
  const parts = payload.split('.');
  const rawGame = (parts[0] || '').trim().toLowerCase();
  const game = ROOM_GAMES.has(rawGame) ? rawGame : null;
  if (parts.length !== 3 || !game) {
    return { ok: false, code: 'INVALID_LINK', game };
  }
  const roomId = parts[1].trim();
  const code = parts[2];
  if (!isRoomUuid(roomId) || !isRoomCode(code)) {
    return { ok: false, code: 'INVALID_LINK', game };
  }
  return {
    ok: true,
    game,
    roomId: roomId.toLowerCase(),
    code,
  };
}

export function buildJoinUrl(game, roomId, code, loc) {
  const locationObj = loc || (typeof window !== 'undefined' ? window.location : null);
  if (!locationObj || !ROOM_GAMES.has(game) || !isRoomUuid(roomId) || !isRoomCode(code)) return '';
  const origin = String(locationObj.origin || '');
  const pathname = String(locationObj.pathname || '');
  if (!origin || origin === 'null') return '';
  return `${origin}${pathname}#join=${game}.${roomId.trim().toLowerCase()}.${code}`;
}

// Browser clipboard access can be disabled even on loopback. Offer a manual
// copy instead of claiming success or putting the capability in a log.
export async function copyRoomText(value, t, win = globalThis.window) {
  try {
    await win.navigator.clipboard.writeText(value);
    return true;
  } catch {
    win.prompt(t('Скопируй вручную', 'Copy manually'), value);
    return false;
  }
}

export function clearJoinHash(win) {
  const target = win || (typeof window !== 'undefined' ? window : null);
  const hash = target?.location?.hash || '';
  if (!hash.startsWith('#join=')) return false;
  try {
    target.history?.replaceState?.(null, '', (target.location.pathname || '') + (target.location.search || ''));
    return true;
  } catch {
    return false;
  }
}

export function isPreviewRoomsEnv(doc = globalThis.document) {
  return doc?.body?.dataset.roomPreview === 'local';
}

function normalizeRoomErrorCode(raw) {
  const code = String(raw || '').trim();
  if (!code) return 'UNAVAILABLE';
  if (['PGRST301', 'PGRST303', '42501', 'AUTH_REQUIRED'].includes(code)) return 'AUTH_REQUIRED';
  if (KNOWN_ROOM_CODES.has(code)) return code;
  return 'UNAVAILABLE';
}

export async function callGameRoom(client, params, signal) {
  const action = String(params?.action || params?.p_action || '').trim();
  const game = String(params?.game || params?.p_game || '').trim();
  if (!ROOM_ACTIONS.has(action) || !ROOM_GAMES.has(game)) {
    return { ok: false, data: null, code: 'INVALID_REQUEST', rpcMissing: false };
  }
  const args = { p_action: action, p_game: game };
  if (game === 'chess' && params.control) args.p_control = params.control;
  const room = params?.room ?? params?.p_room;
  const peer = params?.peer ?? params?.p_peer;
  const code = params?.code ?? params?.p_code;
  const request = params?.request ?? params?.p_request;

  if (room !== undefined && room !== null && room !== '') {
    if (!isRoomUuid(String(room))) {
      return { ok: false, data: null, code: 'INVALID_REQUEST', rpcMissing: false };
    }
    args.p_room = String(room).trim().toLowerCase();
  }
  if (action === 'invite') {
    if (!isRoomUuid(String(peer || ''))) {
      return { ok: false, data: null, code: 'INVALID_REQUEST', rpcMissing: false };
    }
    args.p_peer = String(peer).trim().toLowerCase();
  }
  if (action === 'join') {
    if (typeof code !== 'string' || !isRoomCode(code)) {
      return { ok: false, data: null, code: 'INVALID_CODE', rpcMissing: false };
    }
    args.p_code = code;
  }
  if (action !== 'get') {
    const reqId = request ? String(request).trim() : (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '');
    if (!isRoomUuid(reqId)) {
      return { ok: false, data: null, code: 'INVALID_REQUEST', rpcMissing: false };
    }
    args.p_request = reqId.toLowerCase();
  }

  try {
    const response = await friendsRpc(client, game === 'chess' && client.chessAdmission === 'chess_room' ? 'chess_room' : 'game_room', args, signal);
    const data = response?.data;
    const error = response?.error;
    if (error) {
      const rpcMissing =
        error.code === 'PGRST202' ||
        error.code === '42883' ||
        (error.code === 'INVALID_REQUEST' && !error.message && data == null);
      if (rpcMissing) {
        return { ok: false, data: null, code: 'RPC_UNAVAILABLE', rpcMissing: true };
      }
      const raw = error.code === 'P0001' ? error.message : (error.code || error.message);
      return { ok: false, data: null, code: normalizeRoomErrorCode(raw), rpcMissing: false };
    }
    if (data && typeof data === 'object' && typeof data.error === 'string') {
      return { ok: false, data, code: normalizeRoomErrorCode(data.error), rpcMissing: false };
    }
    if (!data || typeof data !== 'object' || !isRoomUuid(data.roomId)) {
      return { ok: false, data: null, code: 'UNAVAILABLE', rpcMissing: false };
    }
    return { ok: true, data, code: null, rpcMissing: false };
  } catch (err) {
    if (err?.code === 'AUTH_REQUIRED' || err?.message === 'AUTH_REQUIRED') {
      return { ok: false, data: null, code: 'AUTH_REQUIRED', rpcMissing: false };
    }
    return { ok: false, data: null, code: 'UNAVAILABLE', rpcMissing: false };
  }
}

export function localizeRoomError(code, t) {
  const pick = typeof t === 'function' ? t : (ru => ru);
  switch (String(code || '').trim()) {
    case 'CODE_UNAVAILABLE':
      return pick(
        'Код недоступен: неверный, просроченный, отменённый или уже занятый.',
        'Code unavailable: invalid, expired, cancelled, or already taken.'
      );
    case 'RATE_LIMITED':
      return pick(
        'Слишком много попыток или уже есть открытая комната ожидания. Подожди немного.',
        'Too many attempts or you already have an open waiting room. Wait a bit.'
      );
    case 'NOT_FOUND':
      return pick(
        'Комната не найдена или недоступна.',
        'Room not found or unavailable.'
      );
    case 'ROUND_CLOSED':
      return pick(
        'Ожидание завершено: место уже занято или комната закрыта.',
        'Waiting has ended: the seat is already taken or the room is closed.'
      );
    case 'EXPIRED':
      return pick(
        'Срок действия кода или приглашения истёк.',
        'This code or invitation has expired.'
      );
    case 'INVITE_PENDING':
      return pick(
        'С этим другом уже есть активное приглашение или партия.',
        'There is already an active invitation or match with this friend.'
      );
    case 'POLICY_REQUIRED': return t('Прими действующие условия в аккаунте.','Accept the current terms in your account.');
    case 'TELEGRAM_REQUIRED': return t('Привяжи Telegram в аккаунте для игры.','Link Telegram in your account to play.');
    case 'PROFILE_REQUIRED':
    case 'AUTH_REQUIRED':
      return pick(
        'Для серверной комнаты нужен вход с подтверждённым профилем.',
        'Sign in with a confirmed profile to use server rooms.'
      );
    case 'REQUEST_CONFLICT':
      return pick(
        'Запрос конфликтует с предыдущей операцией. Попробуй снова.',
        'This request conflicts with a previous attempt. Try again.'
      );
    case 'CODE_BUSY':
      return pick(
        'Не удалось подобрать свободный код. Попробуй ещё раз.',
        'Could not allocate a free room code right now. Try again.'
      );
    case 'INVALID_LINK':
      return pick(
        'Некорректная ссылка на комнату. Проверь ссылку или введи 6 цифр вручную.',
        'Invalid room link. Check the link or enter the 6-digit code manually.'
      );
    case 'INVALID_CODE':
      return pick(
        'Введи ровно 6 цифр кода комнаты.',
        'Enter exactly 6 digits for the room code.'
      );
    case 'RPC_UNAVAILABLE':
      return pick(
        'Комнаты по коду ещё не подключены на этом сервере.',
        'Code rooms are not enabled on this server yet.'
      );
    case 'STALE_REVISION':
      return pick(
        'Состояние комнаты обновилось. Обновляем данные…',
        'Room state changed. Refreshing…'
      );
    default:
      return pick(
        'Не удалось выполнить запрос к комнате. Попробуй снова.',
        'Could not complete the room request. Please try again.'
      );
  }
}

export function saveGameRoomPointer(storage, game, userId, entry) {
  if (!storage || !ROOM_GAMES.has(game) || !isRoomUuid(userId) || !isRoomUuid(entry?.roomId)) return false;
  try {
    const payload = {
      v: 1,
      game,
      userId: userId.trim().toLowerCase(),
      roomId: entry.roomId.trim().toLowerCase(),
      inviteId: isRoomUuid(entry?.inviteId) ? entry.inviteId.trim().toLowerCase() : null,
      via: entry?.via === 'code' || entry?.via === 'friend' ? entry.via : null,
    };
    storage.setItem(ROOM_STORAGE_PREFIX + game, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadGameRoomPointer(storage, game, expectedUserId) {
  if (!storage || !ROOM_GAMES.has(game) || !isRoomUuid(expectedUserId)) return null;
  const uid = expectedUserId.trim().toLowerCase();
  try {
    const raw = storage.getItem(ROOM_STORAGE_PREFIX + game);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.v !== 1 || parsed.game !== game || parsed.userId !== uid || !isRoomUuid(parsed.roomId)) {
      storage.removeItem(ROOM_STORAGE_PREFIX + game);
      return null;
    }
    return {
      game,
      userId: uid,
      roomId: parsed.roomId.toLowerCase(),
      inviteId: isRoomUuid(parsed.inviteId) ? parsed.inviteId.toLowerCase() : null,
      via: parsed.via === 'code' || parsed.via === 'friend' ? parsed.via : null,
    };
  } catch {
    try { storage.removeItem(ROOM_STORAGE_PREFIX + game); } catch { /* ignore */ }
    return null;
  }
}

export function clearGameRoomPointer(storage, game) {
  if (!storage || !ROOM_GAMES.has(game)) return;
  try { storage.removeItem(ROOM_STORAGE_PREFIX + game); } catch { /* ignore */ }
}
