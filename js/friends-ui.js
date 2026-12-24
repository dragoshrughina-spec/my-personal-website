/* DRAGOSVSEGDA 4.2 — Friends System Frontend UI (Sprint 04C.2)
 *
 * Порядок загрузки:
 *   1. js/community-session.js (единый клиент Supabase; также импортируется внутри js/friends-api.js)
 *   2. js/friends-api.js (устанавливает window.DragosFriendsAPI)
 *   3. js/friends-ui.js
 */

import { socialText as t } from './social-locale.js';
import { uiLabel, refreshUiLabel } from './social-ui-copy.js';
import { connectFriendBlocks } from './friend-blocks.js';
import { clearRecord, showRecord } from './friend-record.js';
import {
  friendsRpc, observeFriendsAuth, callGameRoom, localizeRoomError,
  parseJoinHash, buildJoinUrl, copyRoomText, clearJoinHash, isRoomCode, isRoomUuid,
  saveGameRoomPointer, loadGameRoomPointer, clearGameRoomPointer,
} from './friend-session.js';

export const REQUIRED_API_METHODS = Object.freeze([
  'searchUsers',
  'listFriends',
  'listFriendRequests',
  'sendFriendRequest',
  'respondToFriendRequest',
  'removeFriend',
  'listGameInvites',
  'createGameInvite',
  'respondToGameInvite',
]);

export const SUPPORTED_GAME_ID = 'games/tic-tac-toe-online.js';

export const ALLOWED_DECISIONS = Object.freeze(['accept', 'decline']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_SEARCH_PROMPT = () => t(
  'Введи точный @username (3–24 латинских символа, цифры или «_»).',
  'Enter an exact @username (3–24 Latin letters, digits, or “_”).'
);

export const IMPLEMENTED_GAMES = Object.freeze([
  Object.freeze({
    id: SUPPORTED_GAME_ID,
    get name() { return t('Крестики-нолики (онлайн)', 'Tic-Tac-Toe (online)'); },
    icon: '🎮',
    href: 'tic-tac-toe.html',
    supported: true,
    get description() { return t(
      'После принятия откройте партию прямо в списке приглашений.',
      'Once accepted, open the match right from the invitations list.'
    ); },
  }),
]);

export const ERROR_MESSAGES = Object.freeze({
  get AUTH_REQUIRED() { return t('Для раздела друзей нужно войти в аккаунт.', 'Sign in to use the Friends section.'); },
  get POLICY_REQUIRED(){return t('Прими действующие условия в аккаунте.','Accept the current terms in your account.');},
  get TELEGRAM_REQUIRED(){return t('Привяжи Telegram в аккаунте для игры.','Link Telegram in your account to play.');},
  get PROFILE_REQUIRED() { return t(
    'Сейчас этому аккаунту недоступен раздел друзей. Возможно, нужно завершить настройку профиля или требуется проверка статуса аккаунта.',
    'The Friends section is currently unavailable for this account. Your profile setup or account status review may be required.'
  ); },
  get INVALID_INPUT() { return t('Некорректные данные запроса. Обнови страницу и попробуй снова.', 'Invalid request data. Reload the page and try again.'); },
  get INVALID_USERNAME() { return t('Нужен точный @username: от 3 до 24 латинских букв, цифр или «_».', 'Enter an exact @username: 3 to 24 Latin letters, digits, or “_”.'); },
  get SELF_REQUEST() { return t('Нельзя отправить заявку в друзья самому себе.', 'You cannot send a friend request to yourself.'); },
  get PAIR_EXISTS() { return t('Вы уже друзья или заявка между вами уже существует.', 'You are already friends or a request already exists.'); },
  get INVALID_DECISION() { return t('Недопустимое решение. Доступны только «Принять» или «Отклонить».', 'Invalid decision. Only Accept or Decline are allowed.'); },
  get INVALID_GAME() { return t('Эта игра сейчас не поддерживается для приглашений.', 'This game is not currently supported for invitations.'); },
  get INVITE_PENDING() { return t(
    'Входящее приглашение можно принять или отклонить. Для исходящего дождись ответа. Если партия уже началась, открой её и доиграй перед реваншем.',
    'Accept or decline the incoming challenge, wait for a reply to yours, or finish the active game first.'
  ); },
  get EXPIRED() { return t('Срок действия приглашения (15 минут) истёк. Отправь новое приглашение.', 'This invitation expired (15 minutes). Send a new one.'); },
  get RATE_LIMITED() { return t(
    'Сейчас нельзя отправить новую заявку: получатель недавно отклонил запрос или достигнут лимит ожидающих заявок. Попробуй позже.',
    'Cannot send a new request right now: the recipient recently declined a request or the pending limit was reached. Try again later.'
  ); },
  get NOT_FOUND() { return t('Пользователь, заявка или приглашение не найдены либо устарели. Обнови список.', 'User, request, or invitation not found or expired. Refresh the list.'); },
  get REQUEST_FAILED() { return t('Не удалось выполнить запрос к серверу. Обнови список и попробуй ещё раз.', 'Server request failed. Refresh the list and try again.'); },
  get API_UNAVAILABLE() { return t('Друзья временно недоступны.', 'Friends are temporarily unavailable.'); },
});

const INVITE_STATUS_LABELS = Object.freeze({
  get pending() { return t('Ожидает ответа', 'Pending'); },
  get accepted() { return t('Согласие подтверждено', 'Accepted'); },
  get declined() { return t('Отклонено', 'Declined'); },
  get expired() { return t('Истекло', 'Expired'); },
});

export class FriendsApiError extends Error {
  constructor(code, message) {
    super(message || localizeApiError(code));
    this.name = 'FriendsApiError';
    this.code = String(code || 'REQUEST_FAILED');
  }
}

export function localizeApiError(code, fallback = ERROR_MESSAGES.REQUEST_FAILED) {
  const normalized = String(code ?? '').trim();
  return ERROR_MESSAGES[normalized] || fallback;
}

export function unwrapApiResult(result) {
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    throw new FriendsApiError('REQUEST_FAILED', localizeApiError('REQUEST_FAILED'));
  }
  if (result.ok === false) {
    const code = String(result.error?.code ?? '').trim() || 'REQUEST_FAILED';
    throw new FriendsApiError(code, localizeApiError(code));
  }
  return result.data;
}

export async function callFriendsApi(api, methodName, ...args) {
  if (!api || typeof api[methodName] !== 'function') {
    throw new FriendsApiError('API_UNAVAILABLE', localizeApiError('API_UNAVAILABLE'));
  }

  if (methodName === 'respondToFriendRequest' || methodName === 'respondToGameInvite') {
    const decision = args[1];
    if (!ALLOWED_DECISIONS.includes(decision)) {
      throw new FriendsApiError('INVALID_DECISION', localizeApiError('INVALID_DECISION'));
    }
  }

  if (methodName === 'createGameInvite') {
    const gameId = args[1];
    if (gameId !== SUPPORTED_GAME_ID) {
      throw new FriendsApiError('INVALID_GAME', localizeApiError('INVALID_GAME'));
    }
  }

  let rawResult;
  try {
    rawResult = await api[methodName](...args);
  } catch (err) {
    if (err instanceof FriendsApiError) throw err;
    const code = String(err?.code ?? '').trim();
    if (code && Object.hasOwn(ERROR_MESSAGES, code)) {
      throw new FriendsApiError(code, localizeApiError(code));
    }
    throw new FriendsApiError('REQUEST_FAILED', localizeApiError('REQUEST_FAILED'));
  }

  return unwrapApiResult(rawResult);
}

export function getMissingApiMethods(api) {
  if (!api || typeof api !== 'object') return [...REQUIRED_API_METHODS];
  return REQUIRED_API_METHODS.filter(name => typeof api[name] !== 'function');
}

export function hasFriendsApi(api) {
  return getMissingApiMethods(api).length === 0;
}

export function normalizeSearchQuery(raw) {
  return String(raw ?? '').trim().replace(/^@+/, '');
}

export function isStableUuid(value) {
  return UUID_RE.test(String(value ?? '').trim());
}

export function isSameUserIdentity(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const idA = String(a.userId ?? '').trim();
  const idB = String(b.userId ?? '').trim();
  if (isStableUuid(idA) && isStableUuid(idB)) {
    return idA.toLowerCase() === idB.toLowerCase();
  }
  const nameA = normalizeSearchQuery(a.username).toLowerCase();
  const nameB = normalizeSearchQuery(b.username).toLowerCase();
  return Boolean(nameA && nameB && nameA === nameB);
}

export function findRelationshipForUser(
  user,
  { friends = [], incomingRequests = [], outgoingRequests = [] } = {}
) {
  if (!user) return 'none';
  if (friends.some(other => isSameUserIdentity(user, other))) return 'friend';
  if (incomingRequests.some(req => isSameUserIdentity(user, req?.user))) return 'incoming';
  if (outgoingRequests.some(req => isSameUserIdentity(user, req?.user))) return 'outgoing';
  return 'none';
}

export function normalizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const userId = String(raw.userId ?? raw.user_id ?? raw.id ?? '').trim();
  const username = normalizeSearchQuery(raw.username ?? raw.handle ?? '');
  const displayName = String(raw.displayName ?? raw.display_name ?? (username ? '@' + username : t('Пользователь', 'User'))).trim();
  const avatar = String(raw.avatar ?? '🐾').trim() || '🐾';
  return {
    userId,
    username,
    displayName,
    avatar,
  };
}

export function normalizeFriendsList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  return list.map(item => normalizeUser(item?.user ?? item)).filter(Boolean);
}

export function normalizeFriendRequests(raw) {
  const incoming = [];
  const outgoing = [];

  const mapRow = (item, fallbackDir) => {
    if (!item || typeof item !== 'object') return null;
    const requestId = String(item.id ?? item.requestId ?? '').trim();
    const user = normalizeUser(item.user);
    if (!requestId || !user) return null;
    const direction = String(item.direction ?? fallbackDir ?? 'incoming').trim().toLowerCase();
    return {
      requestId,
      direction: direction === 'outgoing' ? 'outgoing' : 'incoming',
      status: 'pending',
      createdAt: String(item.createdAt ?? '').trim(),
      user,
    };
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      const mapped = mapRow(item, item?.direction);
      if (!mapped) continue;
      if (mapped.direction === 'outgoing') outgoing.push(mapped);
      else incoming.push(mapped);
    }
  } else if (raw && typeof raw === 'object') {
    for (const item of Array.isArray(raw.incoming) ? raw.incoming : []) {
      const mapped = mapRow(item, 'incoming');
      if (mapped) incoming.push(mapped);
    }
    for (const item of Array.isArray(raw.outgoing) ? raw.outgoing : []) {
      const mapped = mapRow(item, 'outgoing');
      if (mapped) outgoing.push(mapped);
    }
  }

  return { incoming, outgoing };
}

export function resolveGameMeta(gameId) {
  const raw = String(gameId ?? '').trim();
  if (raw === SUPPORTED_GAME_ID) {
    return IMPLEMENTED_GAMES[0];
  }
  return {
    id: raw || 'unsupported',
    name: t('Неподдерживаемая игра', 'Unsupported game'),
    icon: '🎲',
    href: '',
    supported: false,
    description: '',
  };
}

export function normalizeGameInvites(raw) {
  const incoming = [];
  const outgoing = [];

  const mapInvite = (item, fallbackDir) => {
    if (!item || typeof item !== 'object') return null;
    const inviteId = String(item.id ?? item.inviteId ?? '').trim();
    const user = normalizeUser(item.user);
    if (!inviteId || !user) return null;
    const direction = String(item.direction ?? fallbackDir ?? 'incoming').trim().toLowerCase();
    const gameId = String(item.gameId ?? '').trim();
    const gameMeta = resolveGameMeta(gameId);
    const status = String(item.status ?? 'pending').trim().toLowerCase() || 'pending';
    return {
      inviteId,
      ...(isRoomUuid(item.roomId) ? { roomId:item.roomId.toLowerCase() } : {}),
      direction: direction === 'outgoing' ? 'outgoing' : 'incoming',
      gameId,
      gameMeta,
      status,
      expiresAt: String(item.expiresAt ?? '').trim(),
      createdAt: String(item.createdAt ?? '').trim(),
      user,
    };
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      const mapped = mapInvite(item, item?.direction);
      if (!mapped) continue;
      if (mapped.direction === 'outgoing') outgoing.push(mapped);
      else incoming.push(mapped);
    }
  } else if (raw && typeof raw === 'object') {
    for (const item of Array.isArray(raw.incoming) ? raw.incoming : []) {
      const mapped = mapInvite(item, 'incoming');
      if (mapped) incoming.push(mapped);
    }
    for (const item of Array.isArray(raw.outgoing) ? raw.outgoing : []) {
      const mapped = mapInvite(item, 'outgoing');
      if (mapped) outgoing.push(mapped);
    }
  }

  return { incoming, outgoing };
}

export function isAuthError(err) {
  const code = String(err?.code ?? '').trim();
  return code === 'AUTH_REQUIRED' || code === 'PROFILE_REQUIRED';
}

export function formatUserError(err, fallback = ERROR_MESSAGES.REQUEST_FAILED) {
  if (!err) return fallback;
  const code = String(err?.code ?? '').trim();
  if (code && Object.hasOwn(ERROR_MESSAGES, code)) {
    return ERROR_MESSAGES[code];
  }
  if (err instanceof FriendsApiError && err.message) return err.message;
  return fallback;
}

function formatInviteStatusLabel(status) {
  return INVITE_STATUS_LABELS[status] || status || t('Ожидает ответа', 'Pending');
}

function formatExpiryTime(isoString) {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return '';
  try {
    return new Intl.DateTimeFormat(t('ru-RU', 'en-US'), { hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
  } catch {
    return '';
  }
}

function createEl(doc, tag, opts = {}, ...children) {
  const node = doc.createElement(tag);
  if (opts.className) node.className = opts.className;
  if (opts.id) node.id = opts.id;
  if (opts.type) node.type = opts.type;
  if (opts.href) node.href = opts.href;
  if (opts.text !== undefined) node.textContent = String(opts.text);
  if (opts.dataset) {
    for (const [k, v] of Object.entries(opts.dataset)) {
      if (v !== undefined && v !== null) node.dataset[k] = String(v);
    }
  }
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) node.append(child);
  }
  return node;
}

export function initFriendsPage({
  root = typeof document !== 'undefined' ? document.getElementById('friends') : null,
  api = typeof window !== 'undefined' ? window.DragosFriendsAPI : undefined,
  win = typeof window !== 'undefined' ? window : undefined,
  doc = typeof document !== 'undefined' ? document : undefined,
  authClient = null,
  loadAuthClient = () => import('./community-session.js'),
  syncIntervalMs = 10000,
  minSyncGapMs = 3000,
} = {}) {
  if (!root || !doc) return null;
  // Shared bootstrap handles markup; live statuses below retain their own state.

  const byId = id => doc.getElementById(id);
  const dom = {
    refreshBtn: byId('friendsRefresh'),
    countFriends: byId('countFriends'),
    countIncoming: byId('countIncoming'),
    countOutgoing: byId('countOutgoing'),
    countInvites: byId('countInvites'),
    friendsSectionBadge: byId('friendsSectionBadge'),
    incomingSectionBadge: byId('incomingSectionBadge'),
    outgoingSectionBadge: byId('outgoingSectionBadge'),
    invitesSectionBadge: byId('invitesSectionBadge'),
    banner: byId('friendsGlobalBanner'),
    bannerTitle: byId('friendsGlobalTitle'),
    bannerText: byId('friendsGlobalText'),
    retryBtn: byId('friendsRetryConnect'),
    accountLink: byId('friendsAccountLink'),
    resumeBar: byId('friendsResumeMatch'),
    battleshipInvites: byId('battleshipInvites'),
    chessInvites: byId('chessInvites'),
    filterBtns: [...root.querySelectorAll('[data-friends-filter]')],
    sections: [...root.querySelectorAll('.friends-section[data-section]')],
    friendsListStatus: byId('friendsListStatus'),
    friendsList: byId('friendsList'),
    searchForm: byId('userSearchForm'),
    searchInput: byId('userSearchInput'),
    searchSubmit: byId('userSearchSubmit'),
    searchClear: byId('userSearchClear'),
    searchStatus: byId('userSearchStatus'),
    searchResults: byId('userSearchResults'),
    incomingStatus: byId('incomingRequestsStatus'),
    incomingList: byId('incomingRequestsList'),
    outgoingStatus: byId('outgoingRequestsStatus'),
    outgoingList: byId('outgoingRequestsList'),
    quickInviteForm: byId('quickGameInviteForm'),
    inviteFriendSelect: byId('inviteFriendSelect'),
    inviteGameSelect: byId('inviteGameSelect'),
    quickInviteSubmit: byId('quickGameInviteSubmit'),
    quickInviteStatus: byId('quickGameInviteStatus'),
    gameInvitesStatus: byId('gameInvitesStatus'),
    incomingGameInvites: byId('incomingGameInvites'),
    outgoingGameInvites: byId('outgoingGameInvites'),
    profileDialog: byId('friendProfileDialog'),
    profileAvatar: byId('profileDialogAvatar'),
    profileTitle: byId('profileDialogTitle'),
    profileHandle: byId('profileDialogHandle'),
    profileMeta: byId('profileDialogMeta'),
    profileMatches: byId('profileMatches'),
    profileDmStub: byId('profileDialogDmStub'),
    profileStatus: byId('profileDialogStatus'),
    profileInviteBtn: byId('profileDialogInviteBtn'),
    profileCloseBtn: byId('profileDialogCloseBtn'),
    inviteDialog: byId('gameInviteDialog'),
    inviteDialogForm: byId('gameInviteDialogForm'),
    inviteDialogAvatar: byId('inviteDialogAvatar'),
    inviteDialogRecipient: byId('inviteDialogRecipient'),
    inviteDialogGames: byId('inviteDialogGames'),
    inviteDialogStatus: byId('inviteDialogStatus'),
    inviteDialogSubmitBtn: byId('inviteDialogSubmitBtn'),
    inviteDialogCancelBtn: byId('inviteDialogCancelBtn'),
    xoCodeRoomBox: byId('xoCodeRoomBox'),
    xoCreateCodeBtn: byId('xoCreateCodeBtn'),
    xoJoinCodeForm: byId('xoJoinCodeForm'),
    xoJoinCodeInput: byId('xoJoinCodeInput'),
    xoJoinCodeBtn: byId('xoJoinCodeBtn'),
    xoJoinConfirm: byId('xoJoinConfirm'),
    xoJoinConfirmText: byId('xoJoinConfirmText'),
    xoJoinConfirmBtn: byId('xoJoinConfirmBtn'),
    xoJoinCancelBtn: byId('xoJoinCancelBtn'),
    xoCodeWait: byId('xoCodeWait'),
    xoRoomCode: byId('xoRoomCode'),
    xoCopyCodeBtn: byId('xoCopyCodeBtn'),
    xoCopyLinkBtn: byId('xoCopyLinkBtn'),
    xoCancelCodeBtn: byId('xoCancelCodeBtn'),
    xoCodeExpires: byId('xoCodeExpires'),
    xoCodeStatus: byId('xoCodeStatus'),
  };

  const state = {
    api: hasFriendsApi(api) ? api : null,
    sessionClient: null,
    activeFilter: 'all',
    bannerMode: 'loading',
    authStatus: 'initializing',
    authInitialized: false,
    currentAuthUserId: undefined,
    friends: [],
    incomingRequests: [],
    outgoingRequests: [],
    incomingInvites: [],
    outgoingInvites: [],
    battleshipRooms: [],
    finishedRoomInviteIds: new Set(),
    restoredRoomAttempted: false,
    xoCodeBusy: false,
    waitingXoCode: null,
    xoWaitTimer: null,
    pendingXoLinkJoin: null,
    activeCodeXo: null,
    searchQuery: '',
    searchResults: [],
    hasSearched: false,
    pendingRemovalId: null,
    activeProfileUser: null,
    activeInviteUser: null,
    lastFocusedElement: null,
    authEpoch: 0,
    loadToken: 0,
    searchToken: 0,
    invitesToken: 0,
    accessDeniedCode: null,
    authSubscription: null,
    authRefreshTimer: null,
    backgroundSyncTimer: null,
    backgroundSyncing: false,
    lastSyncAt: 0,
    destroyed: false,
  };

  const blocks = connectFriendBlocks({
    doc, isId:isStableUuid,
    available: () => canUseSocialControls() &&
      ['listBlockedUsers','blockUser','unblockUser'].every(method => typeof state.api[method] === 'function'),
    call: (method, arg) => callFriendsApi(state.api, method, arg),
    authFailure(error) {
      if (!isAuthError(error)) return false;
      isolateOnAuthFailure(error, { invalidateLoads:true });
      return true;
    },
    changed() {
      // Invalidate pre-block searches, room reads, pending actions and the previous inbox.
      clearSocialState({ reason:'privacy' });
      void refreshAll();
    },
  });

  function canRunAuthenticatedRequests() {
    if (state.destroyed || !state.authInitialized) return false;
    if (state.authStatus === 'authenticated') return Boolean(state.currentAuthUserId);
    return false;
  }

  function canUseSocialControls() {
    return Boolean(state.api) && canRunAuthenticatedRequests() && !state.accessDeniedCode;
  }

  function hasServerRoomsSupport() {
    return Boolean(
      dom.battleshipInvites &&
      state.sessionClient?.roomAdmission === 'game_room' &&
      typeof state.sessionClient.rpc === 'function' &&
      !state.sessionClient.simulatedOpponent
    );
  }

  function hasChessRoomsSupport() {
    return Boolean(state.sessionClient?.nativeChess && !state.sessionClient.simulatedOpponent &&
      typeof state.sessionClient.rpc === 'function' && (hasServerRoomsSupport() || state.sessionClient.chessAdmission === 'chess_room'));
  }

  function getRoomStorage() {
    try { return win?.sessionStorage || null; } catch { return null; }
  }

  function setStatus(el, text, tone = '') {
    if (!el) return;
    el.removeAttribute?.('data-en');
    uiLabel(el, text);
    if (tone) el.dataset.tone = tone;
    else delete el.dataset.tone;
  }

  function setBanner(mode, title, text, { showRetry = false, showAccount = false } = {}) {
    state.bannerMode = mode;
    if (!dom.banner) return;
    dom.banner.dataset.state = mode;
    dom.bannerTitle?.removeAttribute?.('data-en');
    dom.bannerText?.removeAttribute?.('data-en');
    uiLabel(dom.bannerTitle, title);
    uiLabel(dom.bannerText, text);
    if (dom.retryBtn) dom.retryBtn.hidden = !showRetry;
    if (dom.accountLink) dom.accountLink.hidden = !showAccount;
  }

  function setControlsEnabled(enabled, { keepRefresh = false } = {}) {
    const canAuth = canRunAuthenticatedRequests();
    const allowed = Boolean(enabled) && canAuth && !state.accessDeniedCode;
    blocks?.enable(allowed);
    if (dom.refreshBtn) dom.refreshBtn.disabled = !(allowed || (keepRefresh && canAuth));
    if (dom.searchInput) dom.searchInput.disabled = !allowed;
    if (dom.searchSubmit) dom.searchSubmit.disabled = !allowed;
    if (dom.inviteFriendSelect) dom.inviteFriendSelect.disabled = !allowed || state.friends.length === 0;
    if (dom.inviteGameSelect) dom.inviteGameSelect.disabled = !allowed;
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = !allowed || state.friends.length === 0;
    const roomsReady = allowed && hasServerRoomsSupport();
    if (dom.xoCodeRoomBox) dom.xoCodeRoomBox.hidden = !roomsReady;
    if (dom.xoCreateCodeBtn) dom.xoCreateCodeBtn.disabled = !roomsReady || state.xoCodeBusy || Boolean(state.waitingXoCode);
    if (dom.xoJoinCodeInput) dom.xoJoinCodeInput.disabled = !roomsReady || state.xoCodeBusy;
    if (dom.xoJoinCodeBtn) dom.xoJoinCodeBtn.disabled = !roomsReady || state.xoCodeBusy;
  }

  function updateCounters() {
    const friendsCount = state.friends.length;
    const incomingCount = state.incomingRequests.length;
    const outgoingCount = state.outgoingRequests.length;
    const invitesCount = state.incomingInvites.length + state.outgoingInvites.length;

    if (dom.countFriends) dom.countFriends.textContent = String(friendsCount);
    if (dom.countIncoming) dom.countIncoming.textContent = String(incomingCount);
    if (dom.countOutgoing) dom.countOutgoing.textContent = String(outgoingCount);
    if (dom.countInvites) dom.countInvites.textContent = String(invitesCount);
    if (dom.friendsSectionBadge) dom.friendsSectionBadge.textContent = String(friendsCount);
    if (dom.incomingSectionBadge) dom.incomingSectionBadge.textContent = String(incomingCount);
    if (dom.outgoingSectionBadge) dom.outgoingSectionBadge.textContent = String(outgoingCount);
    if (dom.invitesSectionBadge) dom.invitesSectionBadge.textContent = String(invitesCount);
  }

  function renderGameSelectors() {
    const demo = Boolean(state.sessionClient?.simulatedOpponent);
    const rooms = hasServerRoomsSupport();
    const games = [
      {...IMPLEMENTED_GAMES[0], disabled:false,
        name:demo ? t('Крестики-нолики (демо)', 'Tic-Tac-Toe (demo)') : IMPLEMENTED_GAMES[0].name},
      {id:'battleship', icon:'⚓', name:t('Морской бой', 'Battleship'), disabled:!rooms,
        description:t('Прими приглашение и расставь флот.', 'Accept the invitation and place your fleet.')},
      {id:'chess', icon:'♟', name:t('Шахматы', 'Chess'), disabled:!hasChessRoomsSupport(),
        description:t('По 5 минут на игрока.', '5 minutes per player.')},
    ];
    const unavailable = t('нужен игровой сервер', 'game server required');
    const notice = t('Это локальное демо: X/O с тестовым соперником. Реальные приглашения для всех трёх игр доступны на многопользовательском стенде.',
          'Local demo: Tic-Tac-Toe uses a simulated opponent. Live invitations for all three games are available in Multiplayer Preview.');
    for (const form of [dom.quickInviteForm, dom.inviteDialogForm]) {
      const note = form?.querySelector?.('.friends-notice-box');
      if (demo && note) {
        note.textContent = notice + ' ';
        note.append(createEl(doc, 'a', {
          href:'chess.html', text:t('Попробовать шахматы на одном экране', 'Try chess on one screen'),
        }));
      }
    }
    if (dom.inviteGameSelect) {
      dom.inviteGameSelect.replaceChildren(
        ...games.map(game =>
          createEl(doc, 'option', { attrs: { value: game.id, disabled:game.disabled }, text: `${game.icon} ${game.name}${game.disabled ? " · "+unavailable : ""}` })
        )
      );
    }

    if (dom.inviteDialogGames) {
      dom.inviteDialogGames.replaceChildren(
        ...games.map((game, index) => {
          const input = createEl(doc, 'input', {
            type: 'radio',
            attrs: { name: 'gameId', value: game.id, checked: index === 0, disabled:game.disabled },
          });
          const copy = createEl(
            doc,
            'span',
            { className: 'friends-game-option-copy' },
            createEl(doc, 'strong', { text: `${game.icon} ${game.name}` }),
            createEl(doc, 'span', { text: game.disabled ? unavailable : game.description })
          );
          return createEl(doc, 'label', { className: 'friends-game-option' }, input, copy);
        })
      );
    }
  }

  function renderFriendSelectOptions() {
    if (!dom.inviteFriendSelect) return;
    const interactive = canUseSocialControls();
    if (!state.friends.length) {
      dom.inviteFriendSelect.replaceChildren(
        createEl(doc, 'option', { attrs: { value: '' }, text: t('Нет друзей для приглашения', 'No friends to invite yet') })
      );
      dom.inviteFriendSelect.disabled = true;
      if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = true;
      return;
    }

    const previous = dom.inviteFriendSelect.value;
    dom.inviteFriendSelect.replaceChildren(
      ...state.friends.map(friend =>
        createEl(doc, 'option', {
          attrs: { value: friend.userId },
          text: `${friend.avatar} ${friend.displayName} (@${friend.username})`,
        })
      )
    );
    if (previous && state.friends.some(f => f.userId === previous)) {
      dom.inviteFriendSelect.value = previous;
    }
    dom.inviteFriendSelect.disabled = !interactive;
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = !interactive;
  }

  function buildUserCardHead(user, extraPills = []) {
    const avatar = createEl(doc, 'div', {
      className: 'friends-avatar',
      text: user.avatar || '🐾',
      attrs: { 'aria-hidden': 'true' },
    });
    const nameRow = createEl(
      doc,
      'div',
      { className: 'friends-name-row' },
      createEl(doc, 'span', { className: 'friends-name', text: user.displayName }),
      ...extraPills
    );
    const handle = createEl(doc, 'p', {
      className: 'friends-handle',
      text: user.username ? '@' + user.username : t('без @username', 'no @username'),
    });
    const identity = createEl(doc, 'div', { className: 'friends-identity' }, nameRow, handle);
    return createEl(doc, 'div', { className: 'friends-card-head' }, avatar, identity);
  }

  function clearProfileDialogDom() {
    blocks?.profile(null);
    clearRecord(dom.profileMatches);
    if (dom.profileAvatar) dom.profileAvatar.textContent = '🐾';
    if (dom.profileTitle) dom.profileTitle.textContent = t('Профиль', 'Profile');
    if (dom.profileHandle) dom.profileHandle.textContent = '@username';
    if (dom.profileMeta) dom.profileMeta.textContent = '';
    if (dom.profileInviteBtn) dom.profileInviteBtn.hidden = true;
    setStatus(dom.profileStatus, '');
  }

  function clearInviteDialogDom() {
    if (dom.inviteDialogAvatar) dom.inviteDialogAvatar.textContent = '🎮';
    if (dom.inviteDialogRecipient) dom.inviteDialogRecipient.textContent = '@friend';
    if (dom.inviteDialogSubmitBtn) dom.inviteDialogSubmitBtn.disabled = false;
    const firstRadio = dom.inviteDialogGames?.querySelector('input[name="gameId"]');
    if (firstRadio) firstRadio.checked = true;
    setStatus(dom.inviteDialogStatus, '');
  }

  function clearDialogDom() {
    clearProfileDialogDom();
    clearInviteDialogDom();
  }

  function openDialog(dialog, triggerEl) {
    if (!dialog) return;
    state.lastFocusedElement = triggerEl || doc.activeElement;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDialog(dialog, { restoreFocus = true } = {}) {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    }
    dialog.removeAttribute('open');
    if (dialog === dom.profileDialog) {
      state.activeProfileUser = null;
      clearProfileDialogDom();
    } else if (dialog === dom.inviteDialog) {
      state.activeInviteUser = null;
      clearInviteDialogDom();
    }
    const focusTarget = state.lastFocusedElement;
    state.lastFocusedElement = null;
    if (
      restoreFocus &&
      focusTarget &&
      typeof focusTarget.focus === 'function' &&
      focusTarget.isConnected !== false
    ) {
      focusTarget.focus();
    }
  }

  function openProfileModal(user, { canInvite = false, contextText = '' } = {}, triggerEl = null) {
    if (!user || !dom.profileDialog || !canUseSocialControls()) return;
    state.activeProfileUser = user;
    blocks?.profile(user);
    if (dom.profileAvatar) dom.profileAvatar.textContent = user.avatar || '🐾';
    if (dom.profileTitle) dom.profileTitle.textContent = user.displayName;
    if (dom.profileHandle) dom.profileHandle.textContent = user.username ? '@' + user.username : t('Логин не указан', 'Username unavailable');
    if (dom.profileMeta) dom.profileMeta.textContent = contextText || '';
    if (dom.profileDmStub) {
      dom.profileDmStub.textContent = t(
        'Когда-нибудь в будущем здесь можно будет переписываться с друзьями…',
        'Direct messaging with friends may be added here in the future…'
      );
    }
    setStatus(dom.profileStatus, '');
    if (dom.profileInviteBtn) {
      dom.profileInviteBtn.hidden = !canInvite || !canUseSocialControls();
    }
    clearRecord(dom.profileMatches);
    if (canInvite && typeof state.api.getMatchRecord === 'function') {
      void showRecord(dom.profileMatches, () => state.api.getMatchRecord(user.userId));
    }
    openDialog(dom.profileDialog, triggerEl);
  }

  function openGameInviteModal(user, triggerEl = null) {
    if (!user || !dom.inviteDialog || !canUseSocialControls()) return;
    state.activeInviteUser = user;
    if (dom.inviteDialogAvatar) dom.inviteDialogAvatar.textContent = user.avatar || '🎮';
    if (dom.inviteDialogRecipient) {
      dom.inviteDialogRecipient.textContent = `${user.displayName} (@${user.username})`;
    }
    setStatus(dom.inviteDialogStatus, '');
    if (dom.inviteDialogSubmitBtn) dom.inviteDialogSubmitBtn.disabled = false;
    const firstRadio = dom.inviteDialogGames?.querySelector('input[name="gameId"]');
    if (firstRadio) firstRadio.checked = true;
    openDialog(dom.inviteDialog, triggerEl);
  }

  function renderEmptyBox(container, text) {
    if (!container) return;
    const box = createEl(doc, 'li', { className: 'friends-empty-box' });
    uiLabel(box, text);
    container.replaceChildren(box);
  }

  function renderResumeBar() {
    if (!dom.resumeBar) return;
    if (!canUseSocialControls()) {
      dom.resumeBar.hidden = true;
      dom.resumeBar.replaceChildren();
      return;
    }
    const activeMatches = [...state.incomingInvites, ...state.outgoingInvites].filter(
      inv => inv.status === 'accepted' && inv.gameMeta.supported && !state.finishedRoomInviteIds.has(inv.inviteId.toLowerCase())
    );
    const activeCode =
      state.activeCodeXo &&
      isRoomUuid(state.activeCodeXo.inviteId) &&
      !state.finishedRoomInviteIds.has(state.activeCodeXo.inviteId.toLowerCase())
        ? state.activeCodeXo
        : null;
    if (!activeMatches.length && !activeCode) {
      dom.resumeBar.hidden = true;
      dom.resumeBar.replaceChildren();
      return;
    }
    const epoch = state.authEpoch;
    const totalActive = activeMatches.length + (activeCode ? 1 : 0);
    const primary = activeMatches[0];
    const copy = createEl(
      doc,
      'div',
      { className: 'friends-resume-bar-copy' },
      createEl(doc, 'strong', { text: t('Активная партия в крестики-нолики', 'Active Tic-Tac-Toe match') }),
      createEl(doc, 'span', {
        text: activeCode && !primary
          ? t('Открыта партия по коду комнаты. Продолжи с текущего хода.', 'Active code-room match. Resume from the current turn.')
          : totalActive > 1
            ? t(`Активных партий: ${totalActive}. Продолжи нужную партию с текущего хода.`,
                `${totalActive} active matches. Resume any match from its current turn.`)
            : t(`Соперник: @${primary.user.username}. Продолжи партию с текущего хода.`,
                `Opponent: @${primary.user.username}. Resume from the current turn.`),
      })
    );
    const actions = createEl(doc, 'div', { className: 'friends-resume-bar-actions' });
    if (activeCode) {
      const codeBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-primary friends-btn-sm',
        text: totalActive > 1
          ? t('Продолжить · по коду', 'Resume · code room')
          : t('Продолжить партию по коду', 'Resume code match'),
      });
      codeBtn.addEventListener('click', () => openCodeXoRoom(activeCode, epoch));
      actions.append(codeBtn);
    }
    for (const inv of activeMatches.slice(0, 3)) {
      const btn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-primary friends-btn-sm',
        text: totalActive > 1
          ? t(`Продолжить · @${inv.user.username}`, `Resume · @${inv.user.username}`)
          : t('Продолжить партию', 'Resume match'),
      });
      btn.addEventListener('click', () => launchRoom(inv, epoch));
      actions.append(btn);
    }
    dom.resumeBar.replaceChildren(copy, actions);
    dom.resumeBar.hidden = false;
  }

  function cancelXoWaitPoll() {
    if (state.xoWaitTimer !== null) {
      clearTimeout(state.xoWaitTimer);
      state.xoWaitTimer = null;
    }
  }

  function renderXoCodeUi() {
    const roomsReady = canUseSocialControls() && hasServerRoomsSupport();
    if (dom.xoCodeRoomBox) dom.xoCodeRoomBox.hidden = !roomsReady;
    const showWait = Boolean(roomsReady && state.waitingXoCode);
    const showConfirm = Boolean(roomsReady && state.pendingXoLinkJoin);
    if (dom.xoCodeWait) dom.xoCodeWait.hidden = !showWait;
    if (dom.xoJoinConfirm) dom.xoJoinConfirm.hidden = !showConfirm;
    if (dom.xoCreateCodeBtn) dom.xoCreateCodeBtn.disabled = !roomsReady || state.xoCodeBusy || showWait;
    if (dom.xoJoinCodeInput) dom.xoJoinCodeInput.disabled = !roomsReady || state.xoCodeBusy;
    if (dom.xoJoinCodeBtn) dom.xoJoinCodeBtn.disabled = !roomsReady || state.xoCodeBusy;
    if (dom.xoJoinConfirmBtn) dom.xoJoinConfirmBtn.disabled = !showConfirm || state.xoCodeBusy;
    if (dom.xoCancelCodeBtn) dom.xoCancelCodeBtn.disabled = !showWait || state.xoCodeBusy;
    if (showWait) {
      if (dom.xoRoomCode) dom.xoRoomCode.textContent = state.waitingXoCode.code || '';
      if (dom.xoCodeExpires) {
        const until = formatExpiryTime(state.waitingXoCode.expiresAt);
        dom.xoCodeExpires.textContent = until
          ? t(`Код действует до ${until}.`, `Code valid until ${until}.`)
          : '';
      }
    } else {
      if (dom.xoRoomCode) dom.xoRoomCode.textContent = '';
      if (dom.xoCodeExpires) dom.xoCodeExpires.textContent = '';
    }
    if (showConfirm && dom.xoJoinConfirmText) {
      dom.xoJoinConfirmText.textContent = t(
        'Открыта ссылка в комнату Крестиков-ноликов. Подтверди вход, чтобы начать партию.',
        'You opened a Tic-Tac-Toe room link. Confirm to join the match.'
      );
    } else if (dom.xoJoinConfirmText) {
      dom.xoJoinConfirmText.textContent = '';
    }
  }

  function clearXoWaitingState({ clearPointer = true } = {}) {
    cancelXoWaitPoll();
    state.waitingXoCode = null;
    if (clearPointer) clearGameRoomPointer(getRoomStorage(), 'xo');
    renderXoCodeUi();
  }

  function openCodeXoRoom(entry, epoch) {
    if (state.destroyed || epoch !== state.authEpoch || !canUseSocialControls()) return;
    if (!entry || !isRoomUuid(entry.inviteId)) return;
    if (hasServerRoomsSupport() && isRoomUuid(entry.roomId)) {
      saveGameRoomPointer(getRoomStorage(),'xo',state.currentAuthUserId,{...entry,via:'code'});
      win.location.assign('tic-tac-toe.html?room='+encodeURIComponent(entry.roomId.toLowerCase()));
      return;
    }
    if (!win?.DragosFriendRoom) {
      setStatus(dom.xoCodeStatus, () => t('Модуль партии не загрузился. Обнови страницу.', 'The match module failed to load. Reload the page.'), 'error');
      return;
    }
    const clean = {
      roomId: isRoomUuid(entry.roomId) ? entry.roomId.toLowerCase() : null,
      inviteId: entry.inviteId.toLowerCase(),
      peer: isRoomUuid(entry.peer) ? entry.peer.toLowerCase() : null,
      via: 'code',
    };
    state.activeCodeXo = clean;
    if (clean.roomId) {
      saveGameRoomPointer(getRoomStorage(), 'xo', state.currentAuthUserId, clean);
    }
    renderResumeBar();
    win.DragosFriendRoom.open(
      clean.inviteId,
      clean.peer,
      () => {
        if (state.destroyed || epoch !== state.authEpoch || !canUseSocialControls()) return;
        void createXoCodeRoom();
      },
      state.currentAuthUserId,
      { roomId: clean.roomId, via: 'code' }
    );
  }

  function scheduleXoWaitPoll() {
    cancelXoWaitPoll();
    if (state.destroyed || !state.waitingXoCode || !canUseSocialControls() || !hasServerRoomsSupport()) return;
    if (doc.hidden || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    // A join before the deadline can commit after the local clock passes it.
    // Only get() can distinguish that match from an expired waiting room.
    const delay = 3000;
    state.xoWaitTimer = setTimeout(() => {
      state.xoWaitTimer = null;
      void pollWaitingXoCode();
    }, delay);
    state.xoWaitTimer?.unref?.();
  }

  async function pollWaitingXoCode() {
    if (state.destroyed || !state.waitingXoCode || !canUseSocialControls() || !hasServerRoomsSupport()) return;
    if (doc.hidden || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const targetId = state.waitingXoCode.roomId;
    const actionEpoch = state.authEpoch;
    const res = await callGameRoom(
      state.sessionClient,
      { action: 'get', game: 'xo', room: targetId },
      AbortSignal.timeout(12000)
    );
    if (state.destroyed || actionEpoch !== state.authEpoch || !state.waitingXoCode || state.waitingXoCode.roomId !== targetId) {
      return;
    }
    if (!res.ok) {
      if (['NOT_FOUND', 'EXPIRED', 'ROUND_CLOSED', 'AUTH_REQUIRED', 'PROFILE_REQUIRED', 'RPC_UNAVAILABLE'].includes(res.code)) {
        clearXoWaitingState({ clearPointer: true });
        setStatus(dom.xoCodeStatus, localizeRoomError(res.code, t), 'error');
        return;
      }
      scheduleXoWaitPoll();
      return;
    }
    const data = res.data;
    if (data.status === 'waiting') {
      if (data.code) state.waitingXoCode.code = data.code;
      if (data.expiresAt) state.waitingXoCode.expiresAt = data.expiresAt;
      renderXoCodeUi();
      scheduleXoWaitPoll();
      return;
    }
    if (data.status === 'playing' && isRoomUuid(data.inviteId)) {
      clearXoWaitingState({ clearPointer: false });
      setStatus(dom.xoCodeStatus, () => t('Соперник вошёл в комнату. Открываем партию…', 'Opponent joined. Opening match…'), 'ok');
      openCodeXoRoom(
        { roomId: data.roomId, inviteId: data.inviteId, peer: data.peer, via: 'code' },
        actionEpoch
      );
      return;
    }
    clearXoWaitingState({ clearPointer: true });
    setStatus(
      dom.xoCodeStatus,
      data.status === 'expired' ? localizeRoomError('EXPIRED', t) : t('Ожидание комнаты завершено.', 'Room waiting ended.')
    );
  }

  async function createXoCodeRoom() {
    if (state.destroyed || state.xoCodeBusy || !canUseSocialControls() || !hasServerRoomsSupport()) return;
    const actionEpoch = state.authEpoch;
    const request = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '';
    state.xoCodeBusy = true;
    renderXoCodeUi();
    setStatus(dom.xoCodeStatus, () => t('Создаём комнату…', 'Creating room…'));
    try {
      let res = await callGameRoom(
        state.sessionClient,
        { action: 'create', game: 'xo', request },
        AbortSignal.timeout(15000)
      );
      if (!res.ok && res.code === 'UNAVAILABLE' && actionEpoch === state.authEpoch && navigator.onLine !== false) {
        res = await callGameRoom(
          state.sessionClient,
          { action: 'create', game: 'xo', request },
          AbortSignal.timeout(15000)
        );
      }
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      if (!res.ok) {
        if (res.code === 'AUTH_REQUIRED' || res.code === 'PROFILE_REQUIRED') {
          isolateOnAuthFailure(new FriendsApiError(res.code), { invalidateLoads: true });
          return;
        }
        setStatus(dom.xoCodeStatus, localizeRoomError(res.code, t), 'error');
        return;
      }
      const data = res.data;
      if (data.status === 'waiting' && data.code) {
        state.waitingXoCode = { roomId: data.roomId, code: data.code, expiresAt: data.expiresAt };
        saveGameRoomPointer(getRoomStorage(), 'xo', state.currentAuthUserId, { roomId: data.roomId, via: 'code' });
        setStatus(dom.xoCodeStatus, () => t('Комната открыта. Ждём второго игрока…', 'Room is open. Waiting for the second player…'), 'ok');
        renderXoCodeUi();
        scheduleXoWaitPoll();
      } else if (data.status === 'playing' && isRoomUuid(data.inviteId)) {
        openCodeXoRoom({ roomId: data.roomId, inviteId: data.inviteId, peer: data.peer, via: 'code' }, actionEpoch);
      }
    } finally {
      if (!state.destroyed && actionEpoch === state.authEpoch) {
        state.xoCodeBusy = false;
        renderXoCodeUi();
      }
    }
  }

  async function joinXoCodeRoom({ roomId = null, code = '' } = {}) {
    if (state.destroyed || state.xoCodeBusy || !canUseSocialControls() || !hasServerRoomsSupport()) return;
    const normalizedCode = String(code ?? '').trim();
    if (!isRoomCode(normalizedCode)) {
      setStatus(dom.xoCodeStatus, localizeRoomError('INVALID_CODE', t), 'error');
      return;
    }
    const actionEpoch = state.authEpoch;
    const request = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '';
    state.xoCodeBusy = true;
    renderXoCodeUi();
    setStatus(dom.xoCodeStatus, () => t('Подключаемся к комнате…', 'Joining room…'));
    try {
      const params = { action: 'join', game: 'xo', code: normalizedCode, request };
      if (roomId) params.room = roomId;
      let res = await callGameRoom(state.sessionClient, params, AbortSignal.timeout(15000));
      if (!res.ok && res.code === 'UNAVAILABLE' && actionEpoch === state.authEpoch && navigator.onLine !== false) {
        res = await callGameRoom(state.sessionClient, params, AbortSignal.timeout(15000));
      }
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      if (!res.ok) {
        if (res.code === 'AUTH_REQUIRED' || res.code === 'PROFILE_REQUIRED') {
          isolateOnAuthFailure(new FriendsApiError(res.code), { invalidateLoads: true });
          return;
        }
        setStatus(dom.xoCodeStatus, localizeRoomError(res.code, t), 'error');
        return;
      }
      const data = res.data;
      state.pendingXoLinkJoin = null;
      if (dom.xoJoinCodeInput) dom.xoJoinCodeInput.value = '';
      clearXoWaitingState({ clearPointer: false });
      setStatus(dom.xoCodeStatus, () => t('Вход выполнен. Открываем партию…', 'Joined room. Opening match…'), 'ok');
      openCodeXoRoom({ roomId: data.roomId, inviteId: data.inviteId, peer: data.peer, via: 'code' }, actionEpoch);
    } finally {
      if (!state.destroyed && actionEpoch === state.authEpoch) {
        state.xoCodeBusy = false;
        renderXoCodeUi();
      }
    }
  }

  async function cancelXoWaitingCode() {
    if (state.destroyed || state.xoCodeBusy || !state.waitingXoCode || !canUseSocialControls() || !hasServerRoomsSupport()) return;
    const targetId = state.waitingXoCode.roomId;
    const actionEpoch = state.authEpoch;
    const request = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '';
    state.xoCodeBusy = true;
    renderXoCodeUi();
    try {
      const res = await callGameRoom(
        state.sessionClient,
        { action: 'cancel', game: 'xo', room: targetId, request },
        AbortSignal.timeout(15000)
      );
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      if (state.waitingXoCode?.roomId !== targetId) return;
      if (!res.ok && res.code === 'ROUND_CLOSED') {
        await pollWaitingXoCode();
        return;
      }
      if (!res.ok && !['NOT_FOUND', 'EXPIRED'].includes(res.code)) {
        setStatus(dom.xoCodeStatus, localizeRoomError(res.code, t), 'error');
        return;
      }
      clearXoWaitingState({ clearPointer: true });
      setStatus(dom.xoCodeStatus, () => t('Ожидание комнаты закрыто.', 'Room waiting closed.'));
    } finally {
      if (!state.destroyed && actionEpoch === state.authEpoch) {
        state.xoCodeBusy = false;
        renderXoCodeUi();
      }
    }
  }

  function consumeXoJoinHash() {
    const hash = win?.location?.hash || '';
    const parsed = parseJoinHash(hash);
    if (!parsed) return;
    clearJoinHash(win);
    if (!parsed.ok) {
      state.pendingXoLinkJoin = null;
      setStatus(dom.xoCodeStatus, localizeRoomError('INVALID_LINK', t), 'error');
      renderXoCodeUi();
      return;
    }
    if (parsed.game !== 'xo') {
      state.pendingXoLinkJoin = null;
      setStatus(
        dom.xoCodeStatus,
        () => t(
          'Эта ссылка предназначена для другой игры. Открой её на странице соответствующей игры.',
          'This link is for another game. Open it on that game’s page.'
        ),
        'error'
      );
      renderXoCodeUi();
      return;
    }
    state.pendingXoLinkJoin = { roomId: parsed.roomId, code: parsed.code };
    applyFilter('invites');
    setStatus(dom.xoCodeStatus, '');
    renderXoCodeUi();
  }

  async function restoreXoCodeRoomIfAny({ autoOpen = false } = {}) {
    if (state.destroyed || !canUseSocialControls() || !hasServerRoomsSupport()) return false;
    const storage = getRoomStorage();
    const storedRoom = win?.DragosFriendRoom?.getStoredRoom?.(state.currentAuthUserId) || null;
    const savedPtr = loadGameRoomPointer(storage, 'xo', state.currentAuthUserId);
    const targetRoomId = (storedRoom?.via === 'code' && storedRoom.roomId) || (savedPtr?.via === 'code' && savedPtr.roomId) || null;
    if (!targetRoomId) return false;
    const actionEpoch = state.authEpoch;
    const res = await callGameRoom(
      state.sessionClient,
      { action: 'get', game: 'xo', room: targetRoomId },
      AbortSignal.timeout(12000)
    );
    if (state.destroyed || actionEpoch !== state.authEpoch) return false;
    if (!res.ok) {
      if (res.code !== 'UNAVAILABLE') {
        clearGameRoomPointer(storage, 'xo');
        if (storedRoom?.via === 'code') win?.DragosFriendRoom?.clearStoredInvite?.();
      }
      return false;
    }
    const data = res.data;
    if (data.status === 'waiting' && data.via === 'code' && data.code) {
      state.waitingXoCode = { roomId: data.roomId, code: data.code, expiresAt: data.expiresAt };
      renderXoCodeUi();
      scheduleXoWaitPoll();
      return true;
    }
    if (data.status === 'playing' && isRoomUuid(data.inviteId)) {
      state.activeCodeXo = { roomId: data.roomId, inviteId: data.inviteId, peer: data.peer, via: 'code' };
      renderResumeBar();
      if (autoOpen && storedRoom?.via === 'code' && !win?.DragosFriendRoom?.isOpen?.()) {
        openCodeXoRoom(state.activeCodeXo, actionEpoch);
      }
      return true;
    }
    clearGameRoomPointer(storage, 'xo');
    if (storedRoom?.via === 'code') win?.DragosFriendRoom?.clearStoredInvite?.();
    return false;
  }

  async function createFriendXoInvite(friendUserId, gameId) {
    if (gameId === SUPPORTED_GAME_ID && hasServerRoomsSupport()) {
      const request = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : '';
      const res = await callGameRoom(
        state.sessionClient,
        { action: 'invite', game: 'xo', peer: friendUserId, request },
        AbortSignal.timeout(15000)
      );
      if (res.ok) return res.data;
      throw new FriendsApiError(res.code, localizeRoomError(res.code, t));
    }
    return callFriendsApi(state.api, 'createGameInvite', friendUserId, gameId);
  }

  async function sendRoomInvite(game, peer, epoch) {
    if (!['chess','battleship'].includes(game) || (game === 'chess' ? !hasChessRoomsSupport() : !hasServerRoomsSupport())) throw new FriendsApiError('INVALID_GAME');
    const params = {action:'invite', game, peer};
    if (game === 'chess') params.control = '5+0';
    const result = await callGameRoom(state.sessionClient, params, AbortSignal.timeout(12000));
    if (state.destroyed || epoch !== state.authEpoch) return;
    if (!result.ok) throw new FriendsApiError(result.code, localizeRoomError(result.code, t));
    const path = game === 'chess' ? 'chess.html' : 'battleship.html';
    win.location.assign(path + '?room=' + encodeURIComponent(result.data.roomId));
  }

  function showChessInvites(items = []) {
    if (!dom.chessInvites) return;
    dom.chessInvites.replaceChildren();
    dom.chessInvites.hidden = !items.length;
    for (const item of items) {
      if (!isRoomUuid(item.roomId) || !isRoomUuid(item.inviteId)) continue;
      dom.chessInvites.append(createEl(doc, 'a', {
        href:'chess.html?room='+item.roomId+'&invite='+item.inviteId,
        dataset:{chessRoom:item.roomId},
        text:t('Шахматы · ', 'Chess · ')+'@'+item.username+' · '+(item.outgoing
          ? t('Ожидание', 'Waiting') : t('Открыть приглашение', 'Open invitation')),
      }));
    }
  }

  function renderBattleshipInvites() {
    if (!dom.battleshipInvites) return;
    const generalLink = createEl(doc, 'a', {
      href: 'battleship.html',
      text: t('Морской бой · Общий список комнат', 'Battleship · All rooms'),
    });
    const activeRooms = state.battleshipRooms.filter(r => r && ['waiting', 'placing', 'playing'].includes(r.status));
    if (!activeRooms.length) {
      dom.battleshipInvites.replaceChildren(generalLink);
      return;
    }
    const list = createEl(doc, 'ul', {
      className: 'friends-list friends-battleship-list',
      id: 'battleshipInvitesList',
    });
    for (const r of activeRooms) {
      const validId = isStableUuid(r.id);
      const label = r.peer && r.username ? '@' + r.username : t('Бот', 'Bot');
      const statusText = r.status === 'waiting'
        ? (r.seat === 2 ? t('Входящее приглашение', 'Incoming invitation') : t('Приглашение отправлено', 'Invitation sent'))
        : r.status === 'placing' ? t('Расстановка флота', 'Fleet deployment')
          : t('Идёт партия', 'Match in progress');
      const actionNode = validId
        ? createEl(doc, 'a', {
            className: 'again friends-btn-mint friends-btn-sm',
            href: 'battleship.html?room=' + encodeURIComponent(String(r.id).trim()),
            text: r.status === 'waiting' && r.seat === 2
              ? t('Открыть приглашение', 'Open invitation')
              : t('Открыть комнату', 'Open room'),
          })
        : createEl(doc, 'span', {
            className: 'friends-pill friends-pill--danger',
            text: t('Некорректный ID комнаты', 'Invalid room ID'),
          });
      list.append(
        createEl(
          doc,
          'li',
          { className: 'friends-card', dataset: validId ? { battleshipRoom: String(r.id).trim() } : { battleshipInvalid: 'true' } },
          createEl(
            doc,
            'div',
            { className: 'friends-card-meta' },
            createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: label }),
            createEl(doc, 'span', { className: r.status === 'waiting' && r.seat === 2 ? 'friends-pill friends-pill--lemon' : 'friends-pill friends-pill--mint', text: statusText })
          ),
          createEl(doc, 'div', { className: 'friends-card-actions' }, actionNode)
        )
      );
    }
    dom.battleshipInvites.replaceChildren(generalLink, list);
  }

  async function loadBattleshipRooms() {
    if (!dom.battleshipInvites || !state.sessionClient || typeof state.sessionClient.rpc !== 'function' || state.sessionClient.simulatedOpponent) {
      return [];
    }
    try {
      const { data, error } = await friendsRpc(state.sessionClient, 'battleship', { p_action: 'list' }, AbortSignal.timeout(12000));
      if (error || !Array.isArray(data)) return [];
      return data;
    } catch {
      return [];
    }
  }

  function cancelScheduledAuthRefresh() {
    if (state.authRefreshTimer !== null) {
      clearTimeout(state.authRefreshTimer);
      state.authRefreshTimer = null;
    }
  }

  function cancelBackgroundSync() {
    if (state.backgroundSyncTimer !== null) {
      clearTimeout(state.backgroundSyncTimer);
      state.backgroundSyncTimer = null;
    }
  }

  function resetTransientUiState() {
    blocks?.reset();
    cancelXoWaitPoll();
    state.waitingXoCode = null;
    state.xoCodeBusy = false;
    state.activeCodeXo = null;
    state.searchQuery = '';
    state.searchResults = [];
    state.hasSearched = false;
    state.pendingRemovalId = null;
    state.activeProfileUser = null;
    state.activeInviteUser = null;
    state.lastFocusedElement = null;
    closeDialog(dom.profileDialog, { restoreFocus: false });
    closeDialog(dom.inviteDialog, { restoreFocus: false });
    clearDialogDom();
    if (dom.searchInput) dom.searchInput.value = '';
    if (dom.searchClear) dom.searchClear.hidden = true;
    dom.searchResults?.replaceChildren();
    setStatus(dom.quickInviteStatus, '');
    setStatus(dom.xoCodeStatus, '');
    renderXoCodeUi();
  }

  function isolateOnAuthFailure(authFailure, { invalidateLoads = false } = {}) {
    cancelBackgroundSync();
    cancelXoWaitPoll();
    const code = authFailure?.code === 'PROFILE_REQUIRED' ? 'PROFILE_REQUIRED' : 'AUTH_REQUIRED';
    state.accessDeniedCode = code;
    if (invalidateLoads) state.loadToken += 1;
    state.searchToken += 1;
    state.invitesToken += 1;
    win?.DragosFriendRoom?.close();
    win?.DragosFriendInbox?.reset();
    clearGameRoomPointer(getRoomStorage(), 'xo');
    state.friends = [];
    state.incomingRequests = [];
    state.outgoingRequests = [];
    state.incomingInvites = [];
    state.outgoingInvites = [];
    state.battleshipRooms = [];
    showChessInvites();
    state.pendingXoLinkJoin = null;
    state.finishedRoomInviteIds.clear();
    state.restoredRoomAttempted = false;
    resetTransientUiState();
    renderResumeBar();
    renderBattleshipInvites();
    const authErrText = () => formatUserError(authFailure);
    setStatus(dom.friendsListStatus, authErrText, 'error');
    setStatus(dom.incomingStatus, authErrText, 'error');
    setStatus(dom.outgoingStatus, authErrText, 'error');
    setStatus(dom.gameInvitesStatus, authErrText, 'error');
    setStatus(dom.searchStatus, authErrText, 'error');
    renderEmptyBox(dom.friendsList, authErrText);
    renderEmptyBox(dom.incomingList, authErrText);
    renderEmptyBox(dom.outgoingList, authErrText);
    renderEmptyBox(dom.incomingGameInvites, authErrText);
    renderEmptyBox(dom.outgoingGameInvites, authErrText);
    updateCounters();
    renderFriendSelectOptions();
    setControlsEnabled(false, { keepRefresh: true });
    setBanner(
      'auth',
      code === 'PROFILE_REQUIRED'
        ? t('Раздел друзей сейчас недоступен', 'Friends section is currently unavailable')
        : t('Требуется вход в аккаунт', 'Sign-in required'),
      authErrText,
      { showRetry: true, showAccount: true }
    );
  }

  function renderInitializingState() {
    setControlsEnabled(false);
    setBanner(
      'loading',
      () => t('Проверяем вход…', 'Checking sign-in…'),
      () => t('Ожидаем подтверждения текущей сессии перед загрузкой данных.', 'Waiting for session confirmation before loading data.')
    );
    setStatus(dom.searchStatus, () => t('Ожидаем проверки входа…', 'Waiting for sign-in check…'));
    setStatus(dom.friendsListStatus, () => t('Проверяем вход…', 'Checking sign-in…'));
    setStatus(dom.incomingStatus, () => t('Проверяем вход…', 'Checking sign-in…'));
    setStatus(dom.outgoingStatus, () => t('Проверяем вход…', 'Checking sign-in…'));
    setStatus(dom.gameInvitesStatus, () => t('Проверяем вход…', 'Checking sign-in…'));
    renderEmptyBox(dom.friendsList, () => t('Проверяем текущую сессию…', 'Checking current session…'));
    renderEmptyBox(dom.incomingList, () => t('Проверяем текущую сессию…', 'Checking current session…'));
    renderEmptyBox(dom.outgoingList, () => t('Проверяем текущую сессию…', 'Checking current session…'));
    renderEmptyBox(dom.incomingGameInvites, () => t('Проверяем текущую сессию…', 'Checking current session…'));
    renderEmptyBox(dom.outgoingGameInvites, () => t('Проверяем текущую сессию…', 'Checking current session…'));
    renderResumeBar();
    updateCounters();
    renderFriendSelectOptions();
  }

  function clearSocialState({ reason = 'signed_out' } = {}) {
    cancelScheduledAuthRefresh();
    cancelBackgroundSync();
    cancelXoWaitPoll();
    state.authEpoch += 1;
    state.accessDeniedCode = null;
    win?.DragosFriendRoom?.close();
    win?.DragosFriendInbox?.reset();
    if (reason === 'signed_out' || reason === 'account_switch') {
      clearGameRoomPointer(getRoomStorage(), 'xo');
      state.pendingXoLinkJoin = null;
    }
    state.loadToken += 1;
    state.searchToken += 1;
    state.invitesToken += 1;
    state.friends = [];
    state.incomingRequests = [];
    state.outgoingRequests = [];
    state.incomingInvites = [];
    state.outgoingInvites = [];
    state.battleshipRooms = [];
    showChessInvites();
    state.finishedRoomInviteIds.clear();
    state.restoredRoomAttempted = false;
    resetTransientUiState();
    renderResumeBar();
    renderBattleshipInvites();
    updateCounters();
    renderFriendSelectOptions();

    if (!state.api) {
      renderUnavailable();
      return;
    }

    setControlsEnabled(false);

    if (reason === 'privacy') {
      for (const el of [dom.friendsList, dom.incomingList, dom.outgoingList, dom.incomingGameInvites, dom.outgoingGameInvites]) {
        el?.replaceChildren();
      }
      return;
    }

    if (reason === 'signed_out') {
      setBanner('auth', () => t('Требуется вход в аккаунт', 'Sign-in required'), () => ERROR_MESSAGES.AUTH_REQUIRED, {
        showRetry: true,
        showAccount: true,
      });
      setStatus(dom.friendsListStatus, () => ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.incomingStatus, () => ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.outgoingStatus, () => ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.gameInvitesStatus, () => ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.searchStatus, () => ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      renderEmptyBox(dom.friendsList, () => ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.incomingList, () => ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.outgoingList, () => ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.incomingGameInvites, () => ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.outgoingGameInvites, () => ERROR_MESSAGES.AUTH_REQUIRED);
      return;
    }

    setBanner(
      'loading',
      () => t('Переключаем аккаунт…', 'Switching account…'),
      () => t('Очищаем прежние данные и загружаем раздел друзей для нового аккаунта.', 'Clearing previous data and loading Friends for the new account.')
    );
    setStatus(dom.searchStatus, DEFAULT_SEARCH_PROMPT());
    setStatus(dom.friendsListStatus, () => t('Загружаем список друзей…', 'Loading friends…'));
    setStatus(dom.incomingStatus, () => t('Загружаем входящие заявки…', 'Loading incoming requests…'));
    setStatus(dom.outgoingStatus, () => t('Загружаем исходящие заявки…', 'Loading outgoing requests…'));
    setStatus(dom.gameInvitesStatus, () => t('Загружаем игровые приглашения…', 'Loading game invitations…'));
    renderEmptyBox(dom.friendsList, () => t('Загружаем список друзей…', 'Loading friends…'));
    renderEmptyBox(dom.incomingList, () => t('Загружаем входящие заявки…', 'Loading incoming requests…'));
    renderEmptyBox(dom.outgoingList, () => t('Загружаем исходящие заявки…', 'Loading outgoing requests…'));
    renderEmptyBox(dom.incomingGameInvites, () => t('Загружаем входящие приглашения…', 'Loading incoming invitations…'));
    renderEmptyBox(dom.outgoingGameInvites, () => t('Загружаем отправленные приглашения…', 'Loading sent invitations…'));
  }

  function renderFriendsList({ preserveStatus = false } = {}) {
    if (!dom.friendsList) return;
    if (!state.api) {
      renderEmptyBox(dom.friendsList, () => t('Список друзей станет доступен после восстановления связи.', 'Your friends list will appear once the connection returns.'));
      return;
    }
    if (!state.friends.length) {
      if (!preserveStatus) {
        setStatus(dom.friendsListStatus, () => t('Пока друзей нет — найди кого-нибудь через точный поиск по @username справа.', 'No friends yet — find someone by exact @username in Search.'));
      }
      renderEmptyBox(dom.friendsList, () => t('У тебя пока нет добавленных друзей.', 'You have not added any friends yet.'));
      renderFriendSelectOptions();
      return;
    }

    if (!preserveStatus) {
      setStatus(dom.friendsListStatus, () => t(`В списке друзей: ${state.friends.length}.`, `Friends in list: ${state.friends.length}.`));
    }

    const cards = state.friends.map(friend => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: t('Профиль', 'Profile'),
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(friend, { canInvite: true, contextText: t('У тебя в друзьях', 'In your friends list') }, profileBtn);
      });

      const inviteBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-mint friends-btn-sm',
        text: t('Позвать в игру', 'Invite to play'),
      });
      inviteBtn.addEventListener('click', () => openGameInviteModal(friend, inviteBtn));

      const removeBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-danger friends-btn-sm',
        text: t('Удалить', 'Remove'),
        attrs: { 'aria-label': t(`Удалить ${friend.displayName} из друзей`, `Remove ${friend.displayName} from friends`) },
      });
      removeBtn.addEventListener('click', () => {
        state.pendingRemovalId = state.pendingRemovalId === friend.userId ? null : friend.userId;
        renderFriendsList({ preserveStatus: true });
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, profileBtn, inviteBtn, removeBtn);
      let confirmBox = null;
      if (state.pendingRemovalId === friend.userId) {
        const confirmYes = createEl(doc, 'button', {
          type: 'button',
          className: 'again friends-btn-danger friends-btn-sm',
          text: t('Подтвердить', 'Confirm'),
        });
        const confirmNo = createEl(doc, 'button', {
          type: 'button',
          className: 'again friends-btn-secondary friends-btn-sm',
          text: t('Отмена', 'Cancel'),
        });
        confirmYes.addEventListener('click', async () => {
          if (!canRunAuthenticatedRequests()) return;
          const actionEpoch = state.authEpoch;
          confirmYes.disabled = true;
          confirmNo.disabled = true;
          try {
            await callFriendsApi(state.api, 'removeFriend', friend.userId);
            if (state.destroyed || actionEpoch !== state.authEpoch) return;
            state.pendingRemovalId = null;
            setStatus(dom.friendsListStatus, () => t(`${friend.displayName} удалён(а) из друзей.`, `${friend.displayName} removed from friends.`), 'ok');
            await refreshAll({ preserveStatuses: true });
          } catch (err) {
            if (state.destroyed || actionEpoch !== state.authEpoch) return;
            if (isAuthError(err)) {
              isolateOnAuthFailure(err, { invalidateLoads: true });
              return;
            }
            confirmYes.disabled = false;
            confirmNo.disabled = false;
            setStatus(dom.friendsListStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
          }
        });
        confirmNo.addEventListener('click', () => {
          state.pendingRemovalId = null;
          renderFriendsList({ preserveStatus: true });
        });
        confirmBox = createEl(
          doc,
          'div',
          { className: 'friends-inline-confirm' },
          createEl(doc, 'span', { text: t(`Удалить @${friend.username} из друзей?`, `Remove @${friend.username} from friends?`) }),
          confirmYes,
          confirmNo
        );
      }

      return createEl(
        doc,
        'li',
        { className: 'friends-card', dataset: { friendId: friend.userId } },
        buildUserCardHead(friend),
        actions,
        confirmBox
      );
    });

    dom.friendsList.replaceChildren(...cards);
    renderFriendSelectOptions();
  }

  function renderSearchResults() {
    if (!dom.searchResults) return;
    if (!state.api || !state.hasSearched) {
      dom.searchResults.replaceChildren();
      return;
    }
    if (!state.searchResults.length) {
      renderEmptyBox(dom.searchResults, () => t(`Пользователь «@${state.searchQuery}» не найден.`, `User “@${state.searchQuery}” was not found.`));
      return;
    }

    const cards = state.searchResults.map(user => {
      const relation = findRelationshipForUser(user, state);
      const pills = [];
      if (relation === 'friend') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--mint', text: t('Уже в друзьях', 'Already friends') }));
      } else if (relation === 'outgoing') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: t('Заявка отправлена', 'Request sent') }));
      } else if (relation === 'incoming') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--lemon', text: t('Хочет в друзья', 'Sent you a request') }));
      }

      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: t('Профиль', 'Profile'),
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(user, { canInvite: relation === 'friend' }, profileBtn);
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, profileBtn);

      if (relation === 'none') {
        const addBtn = createEl(doc, 'button', {
          type: 'button',
          className: 'again friends-btn-primary friends-btn-sm',
          text: t('Добавить в друзья', 'Add friend'),
        });
        addBtn.addEventListener('click', async () => {
          if (!canUseSocialControls()) return;
          if (!user.username) {
            setStatus(dom.searchStatus, () => ERROR_MESSAGES.INVALID_USERNAME, 'error');
            return;
          }
          const actionEpoch = state.authEpoch;
          addBtn.disabled = true;
          addBtn.textContent = t('Отправляем…', 'Sending…');
          try {
            await callFriendsApi(state.api, 'sendFriendRequest', user.username);
            if (state.destroyed || actionEpoch !== state.authEpoch) return;
            setStatus(dom.searchStatus, () => t(`Заявка пользователю @${user.username} отправлена.`, `Friend request sent to @${user.username}.`), 'ok');
            await refreshAll({ preserveStatuses: true });
            if (state.destroyed || actionEpoch !== state.authEpoch || state.accessDeniedCode) return;
            renderSearchResults();
          } catch (err) {
            if (state.destroyed || actionEpoch !== state.authEpoch) return;
            if (isAuthError(err)) {
              isolateOnAuthFailure(err, { invalidateLoads: true });
              return;
            }
            addBtn.disabled = false;
            addBtn.textContent = t('Добавить в друзья', 'Add friend');
            setStatus(dom.searchStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
          }
        });
        actions.prepend(addBtn);
      }

      return createEl(
        doc,
        'li',
        { className: 'friends-card', dataset: { username: user.username } },
        buildUserCardHead(user, pills),
        actions
      );
    });

    dom.searchResults.replaceChildren(...cards);
  }

  function renderIncomingRequests({ preserveStatus = false } = {}) {
    if (!dom.incomingList) return;
    if (!state.api) {
      renderEmptyBox(dom.incomingList, () => t('Входящие заявки станут доступны после восстановления связи.', 'Incoming requests will appear once the connection returns.'));
      return;
    }
    if (!state.incomingRequests.length) {
      if (!preserveStatus) {
        setStatus(dom.incomingStatus, () => t('Новых входящих заявок нет.', 'No new incoming requests.'));
      }
      renderEmptyBox(dom.incomingList, () => t('Сейчас никто не ждёт подтверждения дружбы.', 'Nobody is waiting for a friend confirmation right now.'));
      return;
    }

    if (!preserveStatus) {
      setStatus(dom.incomingStatus, () => t(`Ожидают решения: ${state.incomingRequests.length}.`, `Awaiting response: ${state.incomingRequests.length}.`));
    }

    const cards = state.incomingRequests.map(req => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: t('Профиль', 'Profile'),
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(req.user, { canInvite: false, contextText: t('Входящая заявка в друзья', 'Incoming friend request') }, profileBtn);
      });

      const acceptBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-mint friends-btn-sm',
        text: t('Принять', 'Accept'),
      });
      const declineBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-danger friends-btn-sm',
        text: t('Отклонить', 'Decline'),
      });

      const respond = async decision => {
        if (!canUseSocialControls()) return;
        const actionEpoch = state.authEpoch;
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        try {
          await callFriendsApi(state.api, 'respondToFriendRequest', req.requestId, decision);
          if (state.destroyed || actionEpoch !== state.authEpoch) return;
          setStatus(
            dom.incomingStatus,
            decision === 'accept'
              ? t(`Заявка от @${req.user.username} принята.`, `Friend request from @${req.user.username} accepted.`)
              : t(`Заявка от @${req.user.username} отклонена.`, `Friend request from @${req.user.username} declined.`),
            'ok'
          );
          await refreshAll({ preserveStatuses: true });
        } catch (err) {
          if (state.destroyed || actionEpoch !== state.authEpoch) return;
          if (isAuthError(err)) {
            isolateOnAuthFailure(err, { invalidateLoads: true });
            return;
          }
          acceptBtn.disabled = false;
          declineBtn.disabled = false;
          setStatus(dom.incomingStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
        }
      };

      acceptBtn.addEventListener('click', () => respond('accept'));
      declineBtn.addEventListener('click', () => respond('decline'));

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, acceptBtn, declineBtn, profileBtn);
      return createEl(
        doc,
        'li',
        { className: 'friends-card', dataset: { requestId: req.requestId } },
        buildUserCardHead(req.user, [
          createEl(doc, 'span', { className: 'friends-pill friends-pill--lemon', text: t('Хочет дружить', 'Wants to connect') }),
        ]),
        actions
      );
    });

    dom.incomingList.replaceChildren(...cards);
  }

  function renderOutgoingRequests({ preserveStatus = false } = {}) {
    if (!dom.outgoingList) return;
    if (!state.api) {
      renderEmptyBox(dom.outgoingList, () => t('Исходящие заявки станут доступны после восстановления связи.', 'Outgoing requests will appear once the connection returns.'));
      return;
    }
    if (!state.outgoingRequests.length) {
      if (!preserveStatus) {
        setStatus(dom.outgoingStatus, () => t('Отправленных заявок без ответа нет.', 'No pending outgoing requests.'));
      }
      renderEmptyBox(dom.outgoingList, () => t('У тебя нет ожидающих исходящих заявок.', 'You have no pending outgoing requests.'));
      return;
    }

    if (!preserveStatus) {
      setStatus(dom.outgoingStatus, () => t(`Отправлено заявок: ${state.outgoingRequests.length}.`, `Sent requests: ${state.outgoingRequests.length}.`));
    }

    const cards = state.outgoingRequests.map(req => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: t('Профиль', 'Profile'),
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(req.user, { canInvite: false, contextText: t('Исходящая заявка ожидает ответа', 'Outgoing request awaiting reply') }, profileBtn);
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, profileBtn);
      return createEl(
        doc,
        'li',
        { className: 'friends-card', dataset: { requestId: req.requestId } },
        buildUserCardHead(req.user, [
          createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: t('Ожидает ответа', 'Pending') }),
        ]),
        actions
      );
    });

    dom.outgoingList.replaceChildren(...cards);
  }

  function buildInviteMetaNodes(inv) {
    const nodes = [
      createEl(doc, 'span', {
        className: inv.direction === 'incoming' ? 'friends-pill friends-pill--lemon' : 'friends-pill friends-pill--sky',
        text: `${inv.gameMeta.icon} ${inv.gameMeta.name}`,
      }),
      createEl(doc, 'span', {
        className:
          inv.status === 'accepted'
            ? 'friends-pill friends-pill--mint'
            : inv.status === 'declined' || inv.status === 'expired'
              ? 'friends-pill friends-pill--danger'
              : 'friends-pill',
        text: formatInviteStatusLabel(inv.status),
      }),
    ];

    const expiryLabel = formatExpiryTime(inv.expiresAt);
    if (inv.status === 'pending' && expiryLabel) {
      nodes.push(createEl(doc, 'span', { className: 'friends-pill', text: t(`До ${expiryLabel}`, `Until ${expiryLabel}`) }));
    }
    return nodes;
  }

  async function refreshGameInvites({ preserveStatus = true } = {}) {
    if (!canUseSocialControls()) return false;
    const candidateApi = win?.DragosFriendsAPI || state.api;
    if (!hasFriendsApi(candidateApi)) return false;
    state.api = candidateApi;
    const actionEpoch = state.authEpoch;
    const loadSnap = state.loadToken;
    const token = ++state.invitesToken;
    try {
      const rawInvites = await callFriendsApi(state.api, 'listGameInvites');
      if (
        state.destroyed ||
        actionEpoch !== state.authEpoch ||
        loadSnap !== state.loadToken ||
        token !== state.invitesToken ||
        state.accessDeniedCode
      ) {
        return false;
      }
      const normalized = normalizeGameInvites(rawInvites);
      state.incomingInvites = normalized.incoming;
      state.outgoingInvites = normalized.outgoing;
      renderGameInvites({ preserveStatus });
      renderResumeBar();
      updateCounters();
      return true;
    } catch (err) {
      if (
        state.destroyed ||
        actionEpoch !== state.authEpoch ||
        loadSnap !== state.loadToken ||
        token !== state.invitesToken
      ) {
        return false;
      }
      if (isAuthError(err)) {
        isolateOnAuthFailure(err, { invalidateLoads: true });
        return false;
      }
      if (!preserveStatus) {
        setStatus(dom.gameInvitesStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
      }
      return false;
    }
  }

  function launchRoom(inv, epoch) {
    if (state.destroyed || epoch !== state.authEpoch || !canUseSocialControls() || !inv.gameMeta.supported) return;
    if (hasServerRoomsSupport()) {
      if (!isRoomUuid(inv.roomId) || !isRoomUuid(inv.inviteId)) {
        setStatus(dom.gameInvitesStatus,localizeRoomError('NOT_FOUND',t),'error');return;
      }
      win.location.assign('tic-tac-toe.html?room='+inv.roomId.toLowerCase()+'&invite='+inv.inviteId.toLowerCase());
      return;
    }
    if (!win?.DragosFriendRoom) {
      setStatus(dom.gameInvitesStatus, () => t('Игра не загрузилась. Обнови страницу.', 'The game module failed to load. Reload the page.'), 'error');
      return;
    }
    win.DragosFriendRoom.open(inv.inviteId, inv.user.userId, () => {
      if (state.destroyed || epoch !== state.authEpoch || !canUseSocialControls()) return;
      const peer = state.friends.find(friend => friend.userId === inv.user.userId);
      if (peer) openGameInviteModal(peer, dom.quickInviteSubmit);
    }, state.currentAuthUserId, { roomId:inv.roomId, via:'friend' });
  }

  async function answerXo(inv, action) {
    if (!hasServerRoomsSupport()) return callFriendsApi(state.api, 'respondToGameInvite', inv.inviteId, action);
    if (!isRoomUuid(inv.roomId)) throw new FriendsApiError('NOT_FOUND', localizeRoomError('NOT_FOUND', t));
    const result = await callGameRoom(state.sessionClient,
      { action, game:'xo', room:inv.roomId, request:crypto.randomUUID() }, AbortSignal.timeout(15000));
    if (!result.ok) throw new FriendsApiError(result.code, localizeRoomError(result.code, t));
    if (result.data.inviteId !== inv.inviteId || result.data.roomId !== inv.roomId) {
      throw new FriendsApiError('NOT_FOUND', localizeRoomError('NOT_FOUND', t));
    }
  }

  function addRoomAction(inv, actions) {
    const epoch = state.authEpoch;
    const button = createEl(doc, 'button', {
      type: 'button',
      className: 'again friends-btn-mint friends-btn-sm',
      text: t('Открыть партию', 'Open match'),
    });
    button.addEventListener('click', () => launchRoom(inv, epoch));
    actions.append(button);
    return createEl(doc, 'p', {
      className: 'friends-notice-box',
      text: t('Доступна обоим игрокам 30 минут после принятия.', 'Available to both players for 30 minutes after acceptance.'),
    });
  }

  function renderGameInvites({ preserveStatus = false } = {}) {
    if (!dom.incomingGameInvites || !dom.outgoingGameInvites) return;
    if (!state.api) {
      renderEmptyBox(dom.incomingGameInvites, () => t('Входящие приглашения появятся после восстановления связи.', 'Incoming invitations will appear once the connection returns.'));
      renderEmptyBox(dom.outgoingGameInvites, () => t('Отправленные приглашения появятся после восстановления связи.', 'Sent invitations will appear once the connection returns.'));
      return;
    }

    const total = state.incomingInvites.length + state.outgoingInvites.length;
    if (!preserveStatus) {
      setStatus(
        dom.gameInvitesStatus,
        total
          ? t(`Записей приглашений: ${total}.`, `Invitations listed: ${total}.`)
          : t('Пока нет активных приглашений в игры.', 'No active game invitations yet.')
      );
    }

    if (!state.incomingInvites.length) {
      renderEmptyBox(dom.incomingGameInvites, () => t('Тебя пока никто не позвал в игру.', 'Nobody has invited you to a game yet.'));
    } else {
      const incomingCards = state.incomingInvites.map(inv => {
        const actions = createEl(doc, 'div', { className: 'friends-card-actions' });
        let roomNote = null;

        if (inv.status === 'accepted' && inv.gameMeta.supported) {
          roomNote = addRoomAction(inv, actions);
        } else if (inv.status === 'pending') {
          const acceptBtn = createEl(doc, 'button', {
            type: 'button',
            className: 'again friends-btn-mint friends-btn-sm',
            text: t('Принять', 'Accept'),
          });
          const declineBtn = createEl(doc, 'button', {
            type: 'button',
            className: 'again friends-btn-danger friends-btn-sm',
            text: t('Отклонить', 'Decline'),
          });

          const replyInvite = async decision => {
            if (!canUseSocialControls()) return;
            const actionEpoch = state.authEpoch;
            acceptBtn.disabled = true;
            declineBtn.disabled = true;
            try {
              await answerXo(inv, decision);
              if (state.destroyed || actionEpoch !== state.authEpoch) return;
              setStatus(
                dom.gameInvitesStatus,
                decision === 'accept'
                  ? t('Приглашение принято. Партию можно открыть снова из списка.', 'Accepted. Reopen the match from the list at any time.')
                  : t(
                      `Приглашение в «${inv.gameMeta.name}» от @${inv.user.username} отклонено.`,
                      `Invitation to “${inv.gameMeta.name}” from @${inv.user.username} declined.`
                    ),
                'ok'
              );
              if (decision === 'accept') launchRoom(inv, actionEpoch);
              await refreshAll({ preserveStatuses: true });
            } catch (err) {
              if (state.destroyed || actionEpoch !== state.authEpoch) return;
              if (isAuthError(err)) {
                isolateOnAuthFailure(err, { invalidateLoads: true });
                return;
              }
              setStatus(dom.gameInvitesStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
              if (err?.code === 'EXPIRED') {
                inv.status = 'expired';
                renderGameInvites({ preserveStatus: true });
                await refreshGameInvites({ preserveStatus: true });
                return;
              }
              acceptBtn.disabled = false;
              declineBtn.disabled = false;
            }
          };

          acceptBtn.addEventListener('click', () => replyInvite('accept'));
          declineBtn.addEventListener('click', () => replyInvite('decline'));
          actions.append(acceptBtn, declineBtn);
        }

        return createEl(
          doc,
          'li',
          { className: 'friends-card', dataset: { inviteId: inv.inviteId } },
          buildUserCardHead(inv.user),
          createEl(doc, 'div', { className: 'friends-card-meta' }, ...buildInviteMetaNodes(inv)),
          roomNote,
          actions.childNodes.length ? actions : null
        );
      });
      dom.incomingGameInvites.replaceChildren(...incomingCards);
    }

    if (!state.outgoingInvites.length) {
      renderEmptyBox(dom.outgoingGameInvites, () => t('Ты ещё не отправлял приглашения в игру.', 'You have not sent any game invitations yet.'));
    } else {
      const outgoingCards = state.outgoingInvites.map(inv => {
        const actions = createEl(doc, 'div', { className: 'friends-card-actions' });
        let roomNote = null;
        if (inv.status === 'accepted' && inv.gameMeta.supported) {
          roomNote = addRoomAction(inv, actions);
        } else if (inv.status === 'pending' && hasServerRoomsSupport() && inv.roomId) {
          if (isRoomUuid(inv.roomId) && isRoomUuid(inv.inviteId)) actions.append(createEl(doc,'a',{
            href:'tic-tac-toe.html?room='+inv.roomId.toLowerCase()+'&invite='+inv.inviteId.toLowerCase(),
            text:t('Открыть комнату','Open room'),className:'again friends-btn-sm'
          }));
          const cancel = createEl(doc, 'button', {
            type:'button', className:'again friends-btn-danger friends-btn-sm',
            text:t('Отозвать приглашение', 'Cancel invitation'),
          });
          const epoch = state.authEpoch;
          cancel.addEventListener('click', async () => {
            if (!canUseSocialControls() || epoch !== state.authEpoch) return;
            cancel.disabled = true;
            try {
              await answerXo(inv, 'cancel');
              if (state.destroyed || epoch !== state.authEpoch) return;
              setStatus(dom.gameInvitesStatus, () => t('Приглашение отозвано.', 'Invitation cancelled.'), 'ok');
              await refreshGameInvites({preserveStatus:true});
            } catch (error) {
              if (state.destroyed || epoch !== state.authEpoch) return;
              cancel.disabled = false;
              setStatus(dom.gameInvitesStatus, formatUserError(error, ERROR_MESSAGES.REQUEST_FAILED), 'error');
            }
          });
          actions.append(cancel);
        }
        return createEl(
          doc,
          'li',
          { className: 'friends-card', dataset: { inviteId: inv.inviteId } },
          buildUserCardHead(inv.user),
          createEl(doc, 'div', { className: 'friends-card-meta' }, ...buildInviteMetaNodes(inv)),
          roomNote,
          actions.childNodes.length ? actions : null
        );
      });
      dom.outgoingGameInvites.replaceChildren(...outgoingCards);
    }
  }

  function applyFilter(filterKey) {
    state.activeFilter = filterKey;
    for (const btn of dom.filterBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.friendsFilter === filterKey));
    }
    for (const section of dom.sections) {
      section.hidden = filterKey !== 'all' && section.dataset.section !== filterKey;
    }
  }

  function renderUnavailable() {
    cancelBackgroundSync();
    setControlsEnabled(false);
    setBanner(
      'unavailable',
      () => t('Друзья временно недоступны', 'Friends are temporarily unavailable'),
      () => t('Проверь интернет и обнови страницу. Если это не поможет, загляни чуть позже.', 'Check your connection and reload the page. If that does not help, try again later.'),
      { showRetry: true, showAccount: true }
    );
    setStatus(dom.friendsListStatus, () => t('Не удалось загрузить друзей.', 'Could not load friends.'), 'error');
    setStatus(dom.searchStatus, () => t('Поиск недоступен до восстановления связи.', 'Search is unavailable until the connection returns.'));
    setStatus(dom.incomingStatus, () => t('Недоступно до восстановления связи.', 'Unavailable until the connection returns.'));
    setStatus(dom.outgoingStatus, () => t('Недоступно до восстановления связи.', 'Unavailable until the connection returns.'));
    setStatus(dom.gameInvitesStatus, () => t('Игровые приглашения недоступны до восстановления связи.', 'Game invitations are unavailable until the connection returns.'));
    renderFriendsList();
    renderFriendSelectOptions();
    renderIncomingRequests();
    renderOutgoingRequests();
    renderGameInvites();
    renderResumeBar();
    renderSearchResults();
    updateCounters();
  }

  function maybeRestoreActiveRoom() {
    if (state.restoredRoomAttempted || !canUseSocialControls()) return;
    const roomApi = win?.DragosFriendRoom;
    state.restoredRoomAttempted = true;
    const storedRoom = roomApi?.getStoredRoom?.(state.currentAuthUserId) || null;
    const storedId = storedRoom?.inviteId || roomApi?.getStoredInviteId?.(state.currentAuthUserId) || null;
    if (hasServerRoomsSupport()) {
      const savedPtr = loadGameRoomPointer(getRoomStorage(), 'xo', state.currentAuthUserId);
      if (storedRoom?.via === 'code' || savedPtr?.via === 'code') {
        void restoreXoCodeRoomIfAny({ autoOpen: storedRoom?.via === 'code' });
        if (storedRoom?.via === 'code') return;
      }
    }
    if (!roomApi || !storedId) return;
    if (typeof roomApi.isOpen === 'function' && roomApi.isOpen()) return;
    const allInvites = [...state.incomingInvites, ...state.outgoingInvites];
    const match = allInvites.find(
      inv => inv.status === 'accepted' && inv.gameMeta.supported && inv.inviteId.toLowerCase() === storedId
    );
    if (match) {
      launchRoom(match, state.authEpoch);
    } else {
      roomApi.clearStoredInvite?.();
    }
  }

  function canRunBackgroundSync() {
    if (state.destroyed || !canUseSocialControls() || state.backgroundSyncing) return false;
    if (doc.hidden) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (win?.DragosFriendRoom?.isOpen?.()) return false;
    return true;
  }

  function scheduleBackgroundSync() {
    cancelBackgroundSync();
    if (!Number.isFinite(syncIntervalMs) || syncIntervalMs <= 0) return;
    if (!canRunBackgroundSync()) return;
    state.backgroundSyncTimer = setTimeout(() => {
      state.backgroundSyncTimer = null;
      void syncBackground();
    }, syncIntervalMs);
    state.backgroundSyncTimer?.unref?.();
  }

  async function syncBackground({ skipInbox = false, force = false } = {}) {
    if (state.destroyed || !canUseSocialControls() || state.backgroundSyncing) return false;
    if (!force) {
      if (!canRunBackgroundSync()) return false;
      if (Date.now() - state.lastSyncAt < minSyncGapMs) {
        scheduleBackgroundSync();
        return false;
      }
    }
    state.backgroundSyncing = true;
    cancelBackgroundSync();
    try {
      return await refreshAll({ preserveStatuses: true, skipInbox, silent: true });
    } finally {
      state.backgroundSyncing = false;
      if (!state.destroyed) scheduleBackgroundSync();
    }
  }

  async function refreshAll({ preserveStatuses = false, skipInbox = false, silent = false } = {}) {
    if (state.destroyed) return false;

    if (!state.authInitialized) {
      setControlsEnabled(false);
      if (!preserveStatuses && !silent) {
        setBanner(
          'loading',
          () => t('Проверяем вход…', 'Checking sign-in…'),
          () => t('Ожидаем подтверждения текущей сессии перед загрузкой данных.', 'Waiting for session confirmation before loading data.')
        );
      }
      return false;
    }

    if (!canRunAuthenticatedRequests()) {
      clearSocialState({ reason: 'signed_out' });
      return false;
    }

    const candidateApi = win?.DragosFriendsAPI || state.api;
    if (!hasFriendsApi(candidateApi)) {
      state.api = null;
      renderUnavailable();
      return false;
    }

    state.api = candidateApi;
    state.accessDeniedCode = null;
    const actionEpoch = state.authEpoch;
    const token = ++state.loadToken;
    setControlsEnabled(true);

    if (!preserveStatuses && !silent) {
      setBanner(
        'loading',
        () => t('Загружаем раздел друзей…', 'Loading Friends…'),
        () => t('Получаем список друзей, заявки и игровые приглашения.', 'Fetching friends, requests, and game invitations.')
      );
      setStatus(dom.friendsListStatus, () => t('Загружаем список друзей…', 'Loading friends…'));
      setStatus(dom.incomingStatus, () => t('Загружаем входящие заявки…', 'Loading incoming requests…'));
      setStatus(dom.outgoingStatus, () => t('Загружаем исходящие заявки…', 'Loading outgoing requests…'));
      setStatus(dom.gameInvitesStatus, () => t('Загружаем игровые приглашения…', 'Loading game invitations…'));
    }

    const [friendsRes, reqsRes, invitesRes, seaRooms, chessItems] = await Promise.all([
      callFriendsApi(state.api, 'listFriends').then(
        value => ({ status: 'fulfilled', value }),
        reason => ({ status: 'rejected', reason })
      ),
      callFriendsApi(state.api, 'listFriendRequests').then(
        value => ({ status: 'fulfilled', value }),
        reason => ({ status: 'rejected', reason })
      ),
      callFriendsApi(state.api, 'listGameInvites').then(
        value => ({ status: 'fulfilled', value }),
        reason => ({ status: 'rejected', reason })
      ),
      loadBattleshipRooms(),
      state.sessionClient?.nativeChess
        ? friendsRpc(state.sessionClient, 'chess_invitations', {}, AbortSignal.timeout(10000))
          .then(res => Array.isArray(res.data) ? res.data : []).catch(() => [])
        : [],
    ]);

    if (state.destroyed || actionEpoch !== state.authEpoch || token !== state.loadToken) return false;

    const settledFailures = [friendsRes, reqsRes, invitesRes]
      .filter(res => res.status === 'rejected')
      .map(res => res.reason);
    const authFailure = settledFailures.find(isAuthError);
    if (authFailure) {
      isolateOnAuthFailure(authFailure);
      return false;
    }

    const failures = [];

    if (friendsRes.status === 'fulfilled') {
      state.friends = normalizeFriendsList(friendsRes.value);
      renderFriendsList({ preserveStatus: preserveStatuses || silent });
    } else {
      failures.push(friendsRes.reason);
      if (!silent) {
        state.friends = [];
        setStatus(dom.friendsListStatus, formatUserError(friendsRes.reason, ERROR_MESSAGES.REQUEST_FAILED), 'error');
        renderEmptyBox(dom.friendsList, formatUserError(friendsRes.reason, ERROR_MESSAGES.REQUEST_FAILED));
      }
    }

    if (reqsRes.status === 'fulfilled') {
      const normalizedReqs = normalizeFriendRequests(reqsRes.value);
      state.incomingRequests = normalizedReqs.incoming;
      state.outgoingRequests = normalizedReqs.outgoing;
      renderIncomingRequests({ preserveStatus: preserveStatuses || silent });
      renderOutgoingRequests({ preserveStatus: preserveStatuses || silent });
    } else {
      failures.push(reqsRes.reason);
      if (!silent) {
        state.incomingRequests = [];
        state.outgoingRequests = [];
        const reqErrText = formatUserError(reqsRes.reason, ERROR_MESSAGES.REQUEST_FAILED);
        setStatus(dom.incomingStatus, reqErrText, 'error');
        setStatus(dom.outgoingStatus, reqErrText, 'error');
        renderEmptyBox(dom.incomingList, reqErrText);
        renderEmptyBox(dom.outgoingList, reqErrText);
      }
    }

    if (invitesRes.status === 'fulfilled') {
      const normalizedInvites = normalizeGameInvites(invitesRes.value);
      state.incomingInvites = normalizedInvites.incoming;
      state.outgoingInvites = normalizedInvites.outgoing;
      renderGameInvites({ preserveStatus: preserveStatuses || silent });
      renderResumeBar();
      maybeRestoreActiveRoom();
    } else {
      failures.push(invitesRes.reason);
      if (!silent) {
        state.incomingInvites = [];
        state.outgoingInvites = [];
        renderResumeBar();
        const invErrText = formatUserError(invitesRes.reason, ERROR_MESSAGES.REQUEST_FAILED);
        setStatus(dom.gameInvitesStatus, invErrText, 'error');
        renderEmptyBox(dom.incomingGameInvites, invErrText);
        renderEmptyBox(dom.outgoingGameInvites, invErrText);
      }
    }

    showChessInvites(chessItems);
    state.battleshipRooms = Array.isArray(seaRooms) ? seaRooms : [];
    renderBattleshipInvites();
    renderXoCodeUi();

    if (failures.length === 0 && !state.hasSearched && !silent) {
      setStatus(dom.searchStatus, DEFAULT_SEARCH_PROMPT());
    }

    updateCounters();
    renderFriendSelectOptions();
    if (state.hasSearched) renderSearchResults();

    if (failures.length === 3) {
      if (!silent) win?.DragosFriendInbox?.reset();
    } else if (!skipInbox) {
      win?.DragosFriendInbox?.refresh();
    }

    if (!silent) {
      if (failures.length === 3) {
        setBanner(
          'error',
          () => t('Не удалось загрузить данные друзей', 'Could not load Friends data'),
          formatUserError(failures[0], ERROR_MESSAGES.REQUEST_FAILED),
          { showRetry: true, showAccount: false }
        );
      } else if (failures.length > 0) {
        setBanner(
          'error',
          () => t('Часть данных не загрузилась', 'Some data failed to load'),
          formatUserError(failures[0], ERROR_MESSAGES.REQUEST_FAILED),
          { showRetry: true, showAccount: false }
        );
      } else {
        setBanner(
          'ready',
          () => t('Раздел друзей готов', 'Friends ready'),
          () => t(
            'Все списки актуальны. Ищи друзей по точному @username, отвечай на заявки и отправляй приглашения в крестики-нолики.',
            'All lists are up to date. Search friends by exact @username, reply to requests, and send Tic-Tac-Toe invitations.'
          ),
          { showRetry: false, showAccount: false }
        );
      }
    }

    state.lastSyncAt = Date.now();
    scheduleBackgroundSync();

    return failures.length === 0;
  }

  function scheduleDeferredRefresh(expectedUserId) {
    cancelScheduledAuthRefresh();
    const scheduledEpoch = state.authEpoch;
    const scheduledLoadToken = state.loadToken;
    state.authRefreshTimer = setTimeout(() => {
      state.authRefreshTimer = null;
      if (
        state.destroyed ||
        !state.authInitialized ||
        state.authStatus !== 'authenticated' ||
        state.authEpoch !== scheduledEpoch ||
        state.loadToken !== scheduledLoadToken ||
        state.currentAuthUserId !== expectedUserId
      ) {
        return;
      }
      void refreshAll();
    }, 0);
  }

  function handleAuthStateChange(event, session) {
    if (state.destroyed) return;
    const rawUserId = typeof session?.user?.id === 'string' ? session.user.id.trim() : '';
    const nextUserId = rawUserId || null;
    const wasInitialized = state.authInitialized;
    const previousUserId = state.currentAuthUserId;

    if (event === 'SIGNED_OUT' || !nextUserId) {
      state.authInitialized = true;
      state.authStatus = 'signed_out';
      state.currentAuthUserId = null;
      clearSocialState({ reason: 'signed_out' });
      return;
    }

    if (!wasInitialized) {
      state.authInitialized = true;
      state.authStatus = 'authenticated';
      state.currentAuthUserId = nextUserId;
      const link = state.sessionClient?.takeLoginJoin?.('xo', nextUserId);
      if (link && !state.pendingXoLinkJoin) {
        state.pendingXoLinkJoin = link;
        applyFilter('invites');
      }
      state.accessDeniedCode = null;
      setStatus(dom.searchStatus, DEFAULT_SEARCH_PROMPT());
      scheduleDeferredRefresh(nextUserId);
      return;
    }

    if (state.authStatus === 'authenticated' && previousUserId === nextUserId) {
      if (state.accessDeniedCode === 'AUTH_REQUIRED' && event === 'TOKEN_REFRESHED') {
        state.accessDeniedCode = null;
        scheduleDeferredRefresh(nextUserId);
      }
      return;
    }

    state.authInitialized = true;
    state.authStatus = 'authenticated';
    state.currentAuthUserId = nextUserId;
    clearSocialState({ reason: 'account_switch' });
    scheduleDeferredRefresh(nextUserId);
  }

  function subscribeToClientAuth(client) {
    if (state.destroyed || !client?.auth || typeof client.auth.onAuthStateChange !== 'function') {
      return false;
    }
    state.sessionClient = client;
    renderGameSelectors();
    state.authSubscription = observeFriendsAuth(client, handleAuthStateChange);
    return true;
  }

  function attachAuthListener() {
    const deny = () => {
      if (state.destroyed) return;
      handleAuthStateChange('SIGNED_OUT', null);
      setBanner(
        'error',
        () => t('Не удалось проверить вход', 'Could not verify sign-in'),
        () => t('Проверь интернет и перезагрузи страницу.', 'Check your internet connection and reload the page.'),
        { showAccount: true }
      );
    };
    const attach = client => {
      try {
        if (!subscribeToClientAuth(client)) deny();
      } catch { deny(); }
    };
    if (authClient) return attach(authClient);
    if (typeof loadAuthClient !== 'function') return deny();
    Promise.resolve().then(loadAuthClient).then(mod => attach(mod?.client), deny);
  }

  for (const btn of dom.filterBtns) {
    btn.addEventListener('click', () => applyFilter(btn.dataset.friendsFilter || 'all'));
  }

  dom.refreshBtn?.addEventListener('click', (event) => {
    void refreshAll({ skipInbox: Boolean(event?.detail && event.detail === -1) });
  });

  dom.retryBtn?.addEventListener('click', () => {
    void refreshAll();
  });

  dom.searchInput?.addEventListener('input', () => {
    if (dom.searchClear) dom.searchClear.hidden = !dom.searchInput.value.trim();
  });

  dom.searchClear?.addEventListener('click', () => {
    state.searchToken += 1;
    if (dom.searchInput) dom.searchInput.value = '';
    dom.searchClear.hidden = true;
    state.searchQuery = '';
    state.searchResults = [];
    state.hasSearched = false;
    if (dom.searchSubmit) {
      dom.searchSubmit.disabled = !canUseSocialControls();
    }
    setStatus(
      dom.searchStatus,
      !state.authInitialized
        ? t('Ожидаем проверки входа…', 'Waiting for sign-in check…')
        : state.accessDeniedCode
          ? localizeApiError(state.accessDeniedCode)
          : DEFAULT_SEARCH_PROMPT(),
      state.accessDeniedCode ? 'error' : ''
    );
    renderSearchResults();
    dom.searchInput?.focus();
  });

  dom.searchForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.authInitialized) {
      setStatus(dom.searchStatus, () => t('Ожидаем проверки входа…', 'Waiting for sign-in check…'));
      return;
    }
    if (state.authStatus === 'signed_out') {
      setStatus(dom.searchStatus, () => ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      return;
    }
    if (state.accessDeniedCode) {
      setStatus(dom.searchStatus, localizeApiError(state.accessDeniedCode), 'error');
      return;
    }
    if (!state.api) {
      renderUnavailable();
      return;
    }

    const query = normalizeSearchQuery(dom.searchInput?.value);
    if (!query) {
      setStatus(dom.searchStatus, () => ERROR_MESSAGES.INVALID_USERNAME, 'error');
      dom.searchInput?.focus();
      return;
    }

    const actionEpoch = state.authEpoch;
    const token = ++state.searchToken;
    state.searchQuery = query;
    setStatus(dom.searchStatus, () => t(`Ищем «@${query}»…`, `Searching for “@${query}”…`));
    if (dom.searchSubmit) dom.searchSubmit.disabled = true;
    if (dom.searchResults) {
      renderEmptyBox(dom.searchResults, () => t('Выполняем поиск…', 'Searching…'));
    }

    try {
      const data = await callFriendsApi(state.api, 'searchUsers', query);
      if (state.destroyed || actionEpoch !== state.authEpoch || token !== state.searchToken || state.accessDeniedCode) return;
      state.searchResults = (Array.isArray(data) ? data : []).map(normalizeUser).filter(Boolean);
      state.hasSearched = true;
      setStatus(
        dom.searchStatus,
        state.searchResults.length
          ? t(`Найден пользователь: @${state.searchResults[0].username}.`, `Found user: @${state.searchResults[0].username}.`)
          : t(`Пользователь «@${query}» не найден.`, `User “@${query}” was not found.`)
      );
      renderSearchResults();
    } catch (err) {
      if (state.destroyed || actionEpoch !== state.authEpoch || token !== state.searchToken) return;
      if (isAuthError(err)) {
        isolateOnAuthFailure(err, { invalidateLoads: true });
        return;
      }
      state.searchResults = [];
      state.hasSearched = false;
      setStatus(dom.searchStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
      dom.searchResults?.replaceChildren();
    } finally {
      if (!state.destroyed && actionEpoch === state.authEpoch && token === state.searchToken && dom.searchSubmit) {
        dom.searchSubmit.disabled = !canUseSocialControls();
      }
    }
  });

  dom.quickInviteForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!canUseSocialControls()) return;
    if (!state.api) {
      renderUnavailable();
      return;
    }
    const friendUserId = String(dom.inviteFriendSelect?.value || '').trim();
    const gameId = String(dom.inviteGameSelect?.value || '').trim();
    if (!friendUserId) {
      setStatus(dom.quickInviteStatus, () => t('Выбери друга из списка.', 'Choose a friend from the list.'), 'error');
      return;
    }
    const actionEpoch = state.authEpoch;
    const gameMeta = resolveGameMeta(gameId);
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = true;
    setStatus(dom.quickInviteStatus, () => t('Отправляем приглашение…', 'Sending invitation…'));
    try {
      if (gameId === 'chess' || gameId === 'battleship') return await sendRoomInvite(gameId, friendUserId, actionEpoch);
      await createFriendXoInvite(friendUserId, gameId);
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      setStatus(
        dom.quickInviteStatus,
        () => t(
          `Приглашение в «${gameMeta.name}» отправлено (действует 15 минут). Когда друг примет приглашение, открой партию в списке.`,
          `Invitation to “${gameMeta.name}” sent (active for 15 minutes). Once your friend accepts, open the match from the list.`
        ),
        'ok'
      );
      await refreshAll({ preserveStatuses: true });
    } catch (err) {
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      if (isAuthError(err)) {
        isolateOnAuthFailure(err, { invalidateLoads: true });
        return;
      }
      if (err.code === 'INVITE_PENDING') void refreshGameInvites();
      setStatus(dom.quickInviteStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
    } finally {
      if (!state.destroyed && actionEpoch === state.authEpoch && dom.quickInviteSubmit) {
        dom.quickInviteSubmit.disabled = !canUseSocialControls() || !state.friends.length;
      }
    }
  });

  dom.profileCloseBtn?.addEventListener('click', () => closeDialog(dom.profileDialog));
  dom.profileInviteBtn?.addEventListener('click', () => {
    const user = state.activeProfileUser;
    const returnTarget = state.lastFocusedElement;
    closeDialog(dom.profileDialog, { restoreFocus: false });
    if (user) openGameInviteModal(user, returnTarget);
  });

  dom.inviteDialogCancelBtn?.addEventListener('click', () => closeDialog(dom.inviteDialog));
  dom.inviteDialogForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!canUseSocialControls() || !state.activeInviteUser) return;
    const actionEpoch = state.authEpoch;
    const targetUser = state.activeInviteUser;
    const selected = dom.inviteDialogGames?.querySelector('input[name="gameId"]:checked');
    const gameId = selected ? selected.value : SUPPORTED_GAME_ID;
    const gameMeta = resolveGameMeta(gameId);

    if (dom.inviteDialogSubmitBtn) dom.inviteDialogSubmitBtn.disabled = true;
    setStatus(dom.inviteDialogStatus, () => t('Отправляем приглашение…', 'Sending invitation…'));

    try {
      if (gameId === 'chess' || gameId === 'battleship') return await sendRoomInvite(gameId, targetUser.userId, actionEpoch);
      await createFriendXoInvite(targetUser.userId, gameId);
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      setStatus(
        dom.gameInvitesStatus,
        () => t(
          `Приглашение в «${gameMeta.name}» для @${targetUser.username} отправлено (действует 15 минут). Когда друг примет приглашение, открой партию в списке.`,
          `Invitation to “${gameMeta.name}” for @${targetUser.username} sent (active for 15 minutes). Once accepted, open the match from the list.`
        ),
        'ok'
      );
      closeDialog(dom.inviteDialog);
      await refreshAll({ preserveStatuses: true });
    } catch (err) {
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      if (isAuthError(err)) {
        isolateOnAuthFailure(err, { invalidateLoads: true });
        return;
      }
      if (dom.inviteDialogSubmitBtn) dom.inviteDialogSubmitBtn.disabled = false;
      if (err.code === 'INVITE_PENDING') void refreshGameInvites();
      setStatus(dom.inviteDialogStatus, formatUserError(err, ERROR_MESSAGES.REQUEST_FAILED), 'error');
    }
  });

  dom.xoCreateCodeBtn?.addEventListener('click', () => {
    void createXoCodeRoom();
  });
  dom.xoJoinCodeForm?.addEventListener('submit', event => {
    event.preventDefault();
    void joinXoCodeRoom({ code: dom.xoJoinCodeInput?.value || '' });
  });
  dom.xoJoinConfirmBtn?.addEventListener('click', () => {
    if (!state.pendingXoLinkJoin) return;
    void joinXoCodeRoom({
      roomId: state.pendingXoLinkJoin.roomId,
      code: state.pendingXoLinkJoin.code,
    });
  });
  dom.xoJoinCancelBtn?.addEventListener('click', () => {
    state.pendingXoLinkJoin = null;
    renderXoCodeUi();
    setStatus(dom.xoCodeStatus, () => t('Вход по ссылке закрыт.', 'Link join dismissed.'));
  });
  dom.xoCopyCodeBtn?.addEventListener('click', async () => {
    const code = state.waitingXoCode?.code;
    if (!code) return;
    if (!await copyRoomText(code, t, win)) return;
    setStatus(dom.xoCodeStatus, () => t(`Код скопирован: ${code}`, `Code copied: ${code}`), 'ok');
  });
  dom.xoCopyLinkBtn?.addEventListener('click', async () => {
    const waiting = state.waitingXoCode;
    if (!waiting?.roomId || !waiting?.code) return;
    const link = buildJoinUrl('xo', waiting.roomId, waiting.code, win?.location);
    if (!link) return;
    if (!await copyRoomText(link, t, win)) return;
    setStatus(dom.xoCodeStatus, () => t('Ссылка скопирована. Передай её сопернику.', 'Invite link copied. Share it with your opponent.'), 'ok');
  });
  dom.xoCancelCodeBtn?.addEventListener('click', () => {
    void cancelXoWaitingCode();
  });

  for (const dialog of [dom.profileDialog, dom.inviteDialog].filter(Boolean)) {
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      closeDialog(dialog);
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) closeDialog(dialog);
    });
  }

  const onApiReady = () => {
    if (state.destroyed) return;
    const candidateApi = win?.DragosFriendsAPI || state.api;
    if (hasFriendsApi(candidateApi)) {
      state.api = candidateApi;
    }
    if (!canRunAuthenticatedRequests()) {
      if (state.authStatus === 'signed_out') {
        clearSocialState({ reason: 'signed_out' });
      }
      return;
    }
    void refreshAll();
  };
  const onVisibilityChange = () => {
    if (state.destroyed) return;
    if (doc.hidden) {
      cancelBackgroundSync();
      cancelXoWaitPoll();
    } else {
      void syncBackground();
      if (state.waitingXoCode) scheduleXoWaitPoll();
    }
  };
  const onWindowFocusOrOnline = () => {
    if (state.destroyed) return;
    void syncBackground();
    if (state.waitingXoCode) scheduleXoWaitPoll();
  };
  const onHashChange = () => {
    if (state.destroyed) return;
    consumeXoJoinHash();
  };
  const onInboxOpened = () => {
    if (state.destroyed) return;
    void syncBackground({ skipInbox: true, force: true });
  };
  const onXoNoticeOpen = async event => {
    if (state.destroyed || !canUseSocialControls()) return;
    const detail = event?.detail || {};
    const actionEpoch = state.authEpoch;
    await refreshAll({ preserveStatuses: true, skipInbox: true });
    if (state.destroyed || actionEpoch !== state.authEpoch) return;
    const targetInviteId = isRoomUuid(detail.inviteId) ? detail.inviteId.toLowerCase() : null;
    if (detail.status === 'playing' && targetInviteId) {
      const allInvites = [...state.incomingInvites, ...state.outgoingInvites];
      const inv = allInvites.find(item => item.inviteId.toLowerCase() === targetInviteId);
      if (inv) {
        win?.DragosFriendRoom?.open(inv.inviteId, inv.user.userId, () => {
          if (state.destroyed || actionEpoch !== state.authEpoch || !canUseSocialControls()) return;
          const peer = state.friends.find(friend => friend.userId === inv.user.userId);
          if (peer) openGameInviteModal(peer, dom.quickInviteSubmit);
        }, state.currentAuthUserId, { roomId: detail.roomId, via: detail.via || 'friend' });
        return;
      }
    }
    if (targetInviteId) {
      const card = doc.querySelector?.(`[data-invite-id="${targetInviteId}"]`);
      if (card) {
        card.tabIndex = -1;
        card.focus?.();
        card.scrollIntoView?.({ block: 'center' });
      }
    }
  };
  const onRoomState = event => {
    if (state.destroyed) return;
    const detail = event?.detail;
    if (detail?.inviteId && detail?.result) {
      const finId = String(detail.inviteId).trim().toLowerCase();
      state.finishedRoomInviteIds.add(finId);
      if (state.activeCodeXo?.inviteId === finId) {
        state.activeCodeXo = null;
        clearGameRoomPointer(getRoomStorage(), 'xo');
      }
      renderResumeBar();
    }
    if (!detail?.open) scheduleBackgroundSync();
  };
  const onLanguage = () => {
    // No RPC, automatic acceptance, focus changes or draft resets on language change.
    if (state.destroyed) return;
    const previous = dom.inviteGameSelect?.value;
    const radio = dom.inviteDialogGames?.querySelector?.('input:checked')?.value;
    renderGameSelectors();
    if (previous && dom.inviteGameSelect) dom.inviteGameSelect.value = previous;
    if (radio) for (const el of dom.inviteDialogGames?.querySelectorAll?.('input') || []) el.checked = el.value === radio;
    for (const node of Object.values(dom)) refreshUiLabel(node);
    for (const box of root.querySelectorAll('.friends-empty-box')) refreshUiLabel(box);
    if (canUseSocialControls()) {
      renderFriendsList({preserveStatus:true});
      renderIncomingRequests({preserveStatus:true});
      renderOutgoingRequests({preserveStatus:true});
      renderGameInvites({preserveStatus:true});
      renderSearchResults();
      renderFriendSelectOptions();
      renderResumeBar();
    }
  };
  const uiBridge = Object.freeze({
    getGameInvites: () => [...state.incomingInvites, ...state.outgoingInvites],
  });
  if (win) {
    win.DragosFriendsUI = uiBridge;
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('dsv:languagechange', onLanguage);
      win.addEventListener('dragos-friends-api-ready', onApiReady);
      win.addEventListener('focus', onWindowFocusOrOnline);
      win.addEventListener('online', onWindowFocusOrOnline);
      win.addEventListener('hashchange', onHashChange);
      win.addEventListener('dragos-friends-inbox-opened', onInboxOpened);
      win.addEventListener('dragos-friends-open-xo-notice', onXoNoticeOpen);
      win.addEventListener('dragos-friend-room-state', onRoomState);
    }
  }
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVisibilityChange);
  }

  function destroy() {
    blocks?.reset();
    state.destroyed = true;
    state.sessionClient = null;
    win?.DragosFriendRoom?.close();
    win?.DragosFriendInbox?.reset();
    cancelScheduledAuthRefresh();
    cancelBackgroundSync();
    cancelXoWaitPoll();
    if (typeof state.authSubscription?.unsubscribe === 'function') {
      state.authSubscription.unsubscribe();
    }
    state.authSubscription = null;
    if (win) {
      if (win.DragosFriendsUI === uiBridge) delete win.DragosFriendsUI;
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('dsv:languagechange', onLanguage);
        win.removeEventListener('dragos-friends-api-ready', onApiReady);
        win.removeEventListener('focus', onWindowFocusOrOnline);
        win.removeEventListener('online', onWindowFocusOrOnline);
        win.removeEventListener('hashchange', onHashChange);
        win.removeEventListener('dragos-friends-inbox-opened', onInboxOpened);
        win.removeEventListener('dragos-friends-open-xo-notice', onXoNoticeOpen);
        win.removeEventListener('dragos-friend-room-state', onRoomState);
      }
    }
    if (typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }
  }

  renderGameSelectors();
  applyFilter('all');
  consumeXoJoinHash();
  renderInitializingState();
  attachAuthListener();

  return {
    refresh: refreshAll,
    syncNow: syncBackground,
    applyFilter,
    getState: () => state,
    destroy,
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.getElementById('friends')) {
  initFriendsPage();
}
