/* DRAGOSVSEGDA 4.2 — Friends System Frontend UI (Sprint 04C.2)
 *
 * Порядок загрузки:
 *   1. js/community-session.js (единый клиент Supabase; также импортируется внутри js/friends-api.js)
 *   2. js/friends-api.js (устанавливает window.DragosFriendsAPI)
 *   3. js/friends-ui.js
 */

import { socialText as t } from './social-locale.js';
import { connectFriendBlocks } from './friend-blocks.js';
import { clearRecord, showRecord } from './friend-record.js';
import { observeFriendsAuth } from './friend-session.js';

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
const DEFAULT_SEARCH_PROMPT = 'Введи точный @username (3–24 латинских символа, цифры или «_»).';

export const IMPLEMENTED_GAMES = Object.freeze([
  Object.freeze({
    id: SUPPORTED_GAME_ID,
    name: 'Крестики-нолики (онлайн)',
    icon: '🎮',
    href: 'games.html#game',
    supported: true,
    description: 'После принятия откройте партию прямо в списке приглашений.',
  }),
]);

export const ERROR_MESSAGES = Object.freeze({
  AUTH_REQUIRED: 'Для раздела друзей нужно войти в аккаунт.',
  PROFILE_REQUIRED:
    'Сейчас этому аккаунту недоступен раздел друзей. Возможно, нужно завершить настройку профиля или требуется проверка статуса аккаунта.',
  INVALID_INPUT: 'Некорректные данные запроса. Обнови страницу и попробуй снова.',
  INVALID_USERNAME: 'Нужен точный @username: от 3 до 24 латинских букв, цифр или «_».',
  SELF_REQUEST: 'Нельзя отправить заявку в друзья самому себе.',
  PAIR_EXISTS: 'Вы уже друзья или заявка между вами уже существует.',
  INVALID_DECISION: 'Недопустимое решение. Доступны только «Принять» или «Отклонить».',
  INVALID_GAME: 'Эта игра сейчас не поддерживается для приглашений.',
  INVITE_PENDING: t('Входящее приглашение можно принять или отклонить. Для исходящего дождись ответа. Если партия уже началась, открой её и доиграй перед реваншем.', 'Accept or decline the incoming challenge, wait for a reply to yours, or finish the active game first.'),
  EXPIRED: 'Срок действия приглашения (15 минут) истёк. Отправь новое приглашение.',
  RATE_LIMITED:
    'Сейчас нельзя отправить новую заявку: получатель недавно отклонил запрос или достигнут лимит ожидающих заявок. Попробуй позже.',
  NOT_FOUND: 'Пользователь, заявка или приглашение не найдены либо устарели. Обнови список.',
  REQUEST_FAILED: 'Не удалось выполнить запрос к серверу. Обнови список и попробуй ещё раз.',
  API_UNAVAILABLE: 'Друзья временно недоступны.',
});

const INVITE_STATUS_LABELS = Object.freeze({
  pending: 'Ожидает ответа',
  accepted: 'Согласие подтверждено',
  declined: 'Отклонено',
  expired: 'Истекло',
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
  const displayName = String(raw.displayName ?? raw.display_name ?? (username ? '@' + username : 'Пользователь')).trim();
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
    name: 'Неподдерживаемая игра',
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
  return INVITE_STATUS_LABELS[status] || status || 'Ожидает ответа';
}

function formatExpiryTime(isoString) {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return '';
  try {
    return new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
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
} = {}) {
  if (!root || !doc) return null;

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
  };

  const state = {
    api: hasFriendsApi(api) ? api : null,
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

  function setStatus(el, text, tone = '') {
    if (!el) return;
    el.textContent = text;
    if (tone) el.dataset.tone = tone;
    else delete el.dataset.tone;
  }

  function setBanner(mode, title, text, { showRetry = false, showAccount = false } = {}) {
    state.bannerMode = mode;
    if (!dom.banner) return;
    dom.banner.dataset.state = mode;
    if (dom.bannerTitle) dom.bannerTitle.textContent = title;
    if (dom.bannerText) dom.bannerText.textContent = text;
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
    if (dom.inviteGameSelect) {
      dom.inviteGameSelect.replaceChildren(
        ...IMPLEMENTED_GAMES.map(game =>
          createEl(doc, 'option', { attrs: { value: game.id }, text: `${game.icon} ${game.name}` })
        )
      );
    }

    if (dom.inviteDialogGames) {
      dom.inviteDialogGames.replaceChildren(
        ...IMPLEMENTED_GAMES.map((game, index) => {
          const input = createEl(doc, 'input', {
            type: 'radio',
            attrs: { name: 'gameId', value: game.id, checked: index === 0 },
          });
          const copy = createEl(
            doc,
            'span',
            { className: 'friends-game-option-copy' },
            createEl(doc, 'strong', { text: `${game.icon} ${game.name}` }),
            createEl(doc, 'span', { text: game.description })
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
        createEl(doc, 'option', { attrs: { value: '' }, text: 'Нет друзей для приглашения' })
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
      text: user.username ? '@' + user.username : 'без @username',
    });
    const identity = createEl(doc, 'div', { className: 'friends-identity' }, nameRow, handle);
    return createEl(doc, 'div', { className: 'friends-card-head' }, avatar, identity);
  }

  function clearProfileDialogDom() {
    blocks?.profile(null);
    clearRecord(dom.profileMatches);
    if (dom.profileAvatar) dom.profileAvatar.textContent = '🐾';
    if (dom.profileTitle) dom.profileTitle.textContent = 'Профиль';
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
    if (dom.profileHandle) dom.profileHandle.textContent = user.username ? '@' + user.username : 'Логин не указан';
    if (dom.profileMeta) dom.profileMeta.textContent = contextText || '';
    if (dom.profileDmStub) {
      dom.profileDmStub.textContent = 'Когда-нибудь в будущем здесь можно будет переписываться с друзьями…';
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
    container.replaceChildren(createEl(doc, 'li', { className: 'friends-empty-box', text }));
  }

  function cancelScheduledAuthRefresh() {
    if (state.authRefreshTimer !== null) {
      clearTimeout(state.authRefreshTimer);
      state.authRefreshTimer = null;
    }
  }

  function resetTransientUiState() {
    blocks?.reset();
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
  }

  function isolateOnAuthFailure(authFailure, { invalidateLoads = false } = {}) {
    const code = authFailure?.code === 'PROFILE_REQUIRED' ? 'PROFILE_REQUIRED' : 'AUTH_REQUIRED';
    state.accessDeniedCode = code;
    if (invalidateLoads) state.loadToken += 1;
    state.searchToken += 1;
    state.invitesToken += 1;
    win?.DragosFriendRoom?.close();
    win?.DragosFriendInbox?.reset();
    state.friends = [];
    state.incomingRequests = [];
    state.outgoingRequests = [];
    state.incomingInvites = [];
    state.outgoingInvites = [];
    resetTransientUiState();
    const authErrText = formatUserError(authFailure);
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
      code === 'PROFILE_REQUIRED' ? 'Раздел друзей сейчас недоступен' : 'Требуется вход в аккаунт',
      authErrText,
      { showRetry: true, showAccount: true }
    );
  }

  function renderInitializingState() {
    setControlsEnabled(false);
    setBanner(
      'loading',
      'Проверяем вход…',
      'Ожидаем подтверждения текущей сессии перед загрузкой данных.'
    );
    setStatus(dom.searchStatus, 'Ожидаем проверки входа…');
    setStatus(dom.friendsListStatus, 'Проверяем вход…');
    setStatus(dom.incomingStatus, 'Проверяем вход…');
    setStatus(dom.outgoingStatus, 'Проверяем вход…');
    setStatus(dom.gameInvitesStatus, 'Проверяем вход…');
    renderEmptyBox(dom.friendsList, 'Проверяем текущую сессию…');
    renderEmptyBox(dom.incomingList, 'Проверяем текущую сессию…');
    renderEmptyBox(dom.outgoingList, 'Проверяем текущую сессию…');
    renderEmptyBox(dom.incomingGameInvites, 'Проверяем текущую сессию…');
    renderEmptyBox(dom.outgoingGameInvites, 'Проверяем текущую сессию…');
    updateCounters();
    renderFriendSelectOptions();
  }

  function clearSocialState({ reason = 'signed_out' } = {}) {
    cancelScheduledAuthRefresh();
    state.authEpoch += 1;
    state.accessDeniedCode = null;
    win?.DragosFriendRoom?.close();
    win?.DragosFriendInbox?.reset();
    state.loadToken += 1;
    state.searchToken += 1;
    state.invitesToken += 1;
    state.friends = [];
    state.incomingRequests = [];
    state.outgoingRequests = [];
    state.incomingInvites = [];
    state.outgoingInvites = [];
    resetTransientUiState();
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
      setBanner('auth', 'Требуется вход в аккаунт', ERROR_MESSAGES.AUTH_REQUIRED, {
        showRetry: true,
        showAccount: true,
      });
      setStatus(dom.friendsListStatus, ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.incomingStatus, ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.outgoingStatus, ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.gameInvitesStatus, ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      setStatus(dom.searchStatus, ERROR_MESSAGES.AUTH_REQUIRED, 'error');
      renderEmptyBox(dom.friendsList, ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.incomingList, ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.outgoingList, ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.incomingGameInvites, ERROR_MESSAGES.AUTH_REQUIRED);
      renderEmptyBox(dom.outgoingGameInvites, ERROR_MESSAGES.AUTH_REQUIRED);
      return;
    }

    setBanner(
      'loading',
      'Переключаем аккаунт…',
      'Очищаем прежние данные и загружаем раздел друзей для нового аккаунта.'
    );
    setStatus(dom.searchStatus, DEFAULT_SEARCH_PROMPT);
    setStatus(dom.friendsListStatus, 'Загружаем список друзей…');
    setStatus(dom.incomingStatus, 'Загружаем входящие заявки…');
    setStatus(dom.outgoingStatus, 'Загружаем исходящие заявки…');
    setStatus(dom.gameInvitesStatus, 'Загружаем игровые приглашения…');
    renderEmptyBox(dom.friendsList, 'Загружаем список друзей…');
    renderEmptyBox(dom.incomingList, 'Загружаем входящие заявки…');
    renderEmptyBox(dom.outgoingList, 'Загружаем исходящие заявки…');
    renderEmptyBox(dom.incomingGameInvites, 'Загружаем входящие приглашения…');
    renderEmptyBox(dom.outgoingGameInvites, 'Загружаем отправленные приглашения…');
  }

  function renderFriendsList({ preserveStatus = false } = {}) {
    if (!dom.friendsList) return;
    if (!state.api) {
      renderEmptyBox(dom.friendsList, 'Список друзей станет доступен после восстановления связи.');
      return;
    }
    if (!state.friends.length) {
      if (!preserveStatus) {
        setStatus(dom.friendsListStatus, 'Пока друзей нет — найди кого-нибудь через точный поиск по @username справа.');
      }
      renderEmptyBox(dom.friendsList, 'У тебя пока нет добавленных друзей.');
      renderFriendSelectOptions();
      return;
    }

    if (!preserveStatus) {
      setStatus(dom.friendsListStatus, `В списке друзей: ${state.friends.length}.`);
    }

    const cards = state.friends.map(friend => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: 'Профиль',
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(friend, { canInvite: true, contextText: 'У тебя в друзьях' }, profileBtn);
      });

      const inviteBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-mint friends-btn-sm',
        text: 'Позвать в игру',
      });
      inviteBtn.addEventListener('click', () => openGameInviteModal(friend, inviteBtn));

      const removeBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-danger friends-btn-sm',
        text: 'Удалить',
        attrs: { 'aria-label': `Удалить ${friend.displayName} из друзей` },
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
          text: 'Подтвердить',
        });
        const confirmNo = createEl(doc, 'button', {
          type: 'button',
          className: 'again friends-btn-secondary friends-btn-sm',
          text: 'Отмена',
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
            setStatus(dom.friendsListStatus, `${friend.displayName} удалён(а) из друзей.`, 'ok');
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
          createEl(doc, 'span', { text: `Удалить @${friend.username} из друзей?` }),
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
      renderEmptyBox(dom.searchResults, `Пользователь «@${state.searchQuery}» не найден.`);
      return;
    }

    const cards = state.searchResults.map(user => {
      const relation = findRelationshipForUser(user, state);
      const pills = [];
      if (relation === 'friend') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--mint', text: 'Уже в друзьях' }));
      } else if (relation === 'outgoing') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: 'Заявка отправлена' }));
      } else if (relation === 'incoming') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--lemon', text: 'Хочет в друзья' }));
      }

      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: 'Профиль',
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(user, { canInvite: relation === 'friend' }, profileBtn);
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, profileBtn);

      if (relation === 'none') {
        const addBtn = createEl(doc, 'button', {
          type: 'button',
          className: 'again friends-btn-primary friends-btn-sm',
          text: 'Добавить в друзья',
        });
        addBtn.addEventListener('click', async () => {
          if (!canUseSocialControls()) return;
          if (!user.username) {
            setStatus(dom.searchStatus, ERROR_MESSAGES.INVALID_USERNAME, 'error');
            return;
          }
          const actionEpoch = state.authEpoch;
          addBtn.disabled = true;
          addBtn.textContent = 'Отправляем…';
          try {
            await callFriendsApi(state.api, 'sendFriendRequest', user.username);
            if (state.destroyed || actionEpoch !== state.authEpoch) return;
            setStatus(dom.searchStatus, `Заявка пользователю @${user.username} отправлена.`, 'ok');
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
            addBtn.textContent = 'Добавить в друзья';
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
      renderEmptyBox(dom.incomingList, 'Входящие заявки станут доступны после восстановления связи.');
      return;
    }
    if (!state.incomingRequests.length) {
      if (!preserveStatus) {
        setStatus(dom.incomingStatus, 'Новых входящих заявок нет.');
      }
      renderEmptyBox(dom.incomingList, 'Сейчас никто не ждёт подтверждения дружбы.');
      return;
    }

    if (!preserveStatus) {
      setStatus(dom.incomingStatus, `Ожидают решения: ${state.incomingRequests.length}.`);
    }

    const cards = state.incomingRequests.map(req => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: 'Профиль',
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(req.user, { canInvite: false, contextText: 'Входящая заявка в друзья' }, profileBtn);
      });

      const acceptBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-mint friends-btn-sm',
        text: 'Принять',
      });
      const declineBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-danger friends-btn-sm',
        text: 'Отклонить',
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
              ? `Заявка от @${req.user.username} принята.`
              : `Заявка от @${req.user.username} отклонена.`,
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
          createEl(doc, 'span', { className: 'friends-pill friends-pill--lemon', text: 'Хочет дружить' }),
        ]),
        actions
      );
    });

    dom.incomingList.replaceChildren(...cards);
  }

  function renderOutgoingRequests({ preserveStatus = false } = {}) {
    if (!dom.outgoingList) return;
    if (!state.api) {
      renderEmptyBox(dom.outgoingList, 'Исходящие заявки станут доступны после восстановления связи.');
      return;
    }
    if (!state.outgoingRequests.length) {
      if (!preserveStatus) {
        setStatus(dom.outgoingStatus, 'Отправленных заявок без ответа нет.');
      }
      renderEmptyBox(dom.outgoingList, 'У тебя нет ожидающих исходящих заявок.');
      return;
    }

    if (!preserveStatus) {
      setStatus(dom.outgoingStatus, `Отправлено заявок: ${state.outgoingRequests.length}.`);
    }

    const cards = state.outgoingRequests.map(req => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: 'Профиль',
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(req.user, { canInvite: false, contextText: 'Исходящая заявка ожидает ответа' }, profileBtn);
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, profileBtn);
      return createEl(
        doc,
        'li',
        { className: 'friends-card', dataset: { requestId: req.requestId } },
        buildUserCardHead(req.user, [
          createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: 'Ожидает ответа' }),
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
      nodes.push(createEl(doc, 'span', { className: 'friends-pill', text: `До ${expiryLabel}` }));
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
    if (!win?.DragosFriendRoom) {
      setStatus(dom.gameInvitesStatus, 'Игра не загрузилась. Обнови страницу.', 'error');
      return;
    }
    win.DragosFriendRoom.open(inv.inviteId, inv.user.userId, () => {
      if (state.destroyed || epoch !== state.authEpoch || !canUseSocialControls()) return;
      const peer = state.friends.find(friend => friend.userId === inv.user.userId);
      if (peer) openGameInviteModal(peer, dom.quickInviteSubmit);
    });
  }

  function addRoomAction(inv, actions) {
    const epoch = state.authEpoch;
    const button = createEl(doc, 'button', {
      type: 'button', className: 'again friends-btn-mint friends-btn-sm', text: 'Открыть партию',
    });
    button.addEventListener('click', () => launchRoom(inv, epoch));
    actions.append(button);
    return createEl(doc, 'p', {
      className: 'friends-notice-box', text: 'Доступна обоим игрокам 30 минут после принятия.',
    });
  }

  function renderGameInvites({ preserveStatus = false } = {}) {
    if (!dom.incomingGameInvites || !dom.outgoingGameInvites) return;
    if (!state.api) {
      renderEmptyBox(dom.incomingGameInvites, 'Входящие приглашения появятся после восстановления связи.');
      renderEmptyBox(dom.outgoingGameInvites, 'Отправленные приглашения появятся после восстановления связи.');
      return;
    }

    const total = state.incomingInvites.length + state.outgoingInvites.length;
    if (!preserveStatus) {
      setStatus(
        dom.gameInvitesStatus,
        total ? `Записей приглашений: ${total}.` : 'Пока нет активных приглашений в игры.'
      );
    }

    if (!state.incomingInvites.length) {
      renderEmptyBox(dom.incomingGameInvites, 'Тебя пока никто не позвал в игру.');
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
            text: 'Принять',
          });
          const declineBtn = createEl(doc, 'button', {
            type: 'button',
            className: 'again friends-btn-danger friends-btn-sm',
            text: 'Отклонить',
          });

          const replyInvite = async decision => {
            if (!canUseSocialControls()) return;
            const actionEpoch = state.authEpoch;
            acceptBtn.disabled = true;
            declineBtn.disabled = true;
            try {
              await callFriendsApi(state.api, 'respondToGameInvite', inv.inviteId, decision);
              if (state.destroyed || actionEpoch !== state.authEpoch) return;
              setStatus(
                dom.gameInvitesStatus,
                decision === 'accept'
                  ? t('Приглашение принято. Партию можно открыть снова из списка.', 'Accepted. Reopen the match from the list at any time.')
                  : `Приглашение в «${inv.gameMeta.name}» от @${inv.user.username} отклонено.`,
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
      renderEmptyBox(dom.outgoingGameInvites, 'Ты ещё не отправлял приглашения в игру.');
    } else {
      const outgoingCards = state.outgoingInvites.map(inv => {
        const actions = createEl(doc, 'div', { className: 'friends-card-actions' });
        let roomNote = null;
        if (inv.status === 'accepted' && inv.gameMeta.supported) {
          roomNote = addRoomAction(inv, actions);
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
    setControlsEnabled(false);
    setBanner(
      'unavailable',
      'Друзья временно недоступны',
      'Проверь интернет и обнови страницу. Если это не поможет, загляни чуть позже.',
      { showRetry: true, showAccount: true }
    );
    setStatus(dom.friendsListStatus, 'Не удалось загрузить друзей.', 'error');
    setStatus(dom.searchStatus, 'Поиск недоступен до восстановления связи.');
    setStatus(dom.incomingStatus, 'Недоступно до восстановления связи.');
    setStatus(dom.outgoingStatus, 'Недоступно до восстановления связи.');
    setStatus(dom.gameInvitesStatus, 'Игровые приглашения недоступны до восстановления связи.');
    renderFriendsList();
    renderFriendSelectOptions();
    renderIncomingRequests();
    renderOutgoingRequests();
    renderGameInvites();
    renderSearchResults();
    updateCounters();
  }

  async function refreshAll({ preserveStatuses = false, skipInbox = false } = {}) {
    if (state.destroyed) return false;

    if (!state.authInitialized) {
      setControlsEnabled(false);
      if (!preserveStatuses) {
        setBanner(
          'loading',
          'Проверяем вход…',
          'Ожидаем подтверждения текущей сессии перед загрузкой данных.'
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

    if (!preserveStatuses) {
      setBanner('loading', 'Загружаем раздел друзей…', 'Получаем список друзей, заявки и игровые приглашения.');
      setStatus(dom.friendsListStatus, 'Загружаем список друзей…');
      setStatus(dom.incomingStatus, 'Загружаем входящие заявки…');
      setStatus(dom.outgoingStatus, 'Загружаем исходящие заявки…');
      setStatus(dom.gameInvitesStatus, 'Загружаем игровые приглашения…');
    }

    const [friendsRes, reqsRes, invitesRes] = await Promise.allSettled([
      callFriendsApi(state.api, 'listFriends'),
      callFriendsApi(state.api, 'listFriendRequests'),
      callFriendsApi(state.api, 'listGameInvites'),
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
      renderFriendsList({ preserveStatus: preserveStatuses });
    } else {
      failures.push(friendsRes.reason);
      state.friends = [];
      setStatus(dom.friendsListStatus, formatUserError(friendsRes.reason, ERROR_MESSAGES.REQUEST_FAILED), 'error');
      renderEmptyBox(dom.friendsList, formatUserError(friendsRes.reason, ERROR_MESSAGES.REQUEST_FAILED));
    }

    if (reqsRes.status === 'fulfilled') {
      const normalizedReqs = normalizeFriendRequests(reqsRes.value);
      state.incomingRequests = normalizedReqs.incoming;
      state.outgoingRequests = normalizedReqs.outgoing;
      renderIncomingRequests({ preserveStatus: preserveStatuses });
      renderOutgoingRequests({ preserveStatus: preserveStatuses });
    } else {
      failures.push(reqsRes.reason);
      state.incomingRequests = [];
      state.outgoingRequests = [];
      const reqErrText = formatUserError(reqsRes.reason, ERROR_MESSAGES.REQUEST_FAILED);
      setStatus(dom.incomingStatus, reqErrText, 'error');
      setStatus(dom.outgoingStatus, reqErrText, 'error');
      renderEmptyBox(dom.incomingList, reqErrText);
      renderEmptyBox(dom.outgoingList, reqErrText);
    }

    if (invitesRes.status === 'fulfilled') {
      const normalizedInvites = normalizeGameInvites(invitesRes.value);
      state.incomingInvites = normalizedInvites.incoming;
      state.outgoingInvites = normalizedInvites.outgoing;
      renderGameInvites({ preserveStatus: preserveStatuses });
    } else {
      failures.push(invitesRes.reason);
      state.incomingInvites = [];
      state.outgoingInvites = [];
      const invErrText = formatUserError(invitesRes.reason, ERROR_MESSAGES.REQUEST_FAILED);
      setStatus(dom.gameInvitesStatus, invErrText, 'error');
      renderEmptyBox(dom.incomingGameInvites, invErrText);
      renderEmptyBox(dom.outgoingGameInvites, invErrText);
    }

    if (failures.length === 0 && !state.hasSearched) {
      setStatus(dom.searchStatus, DEFAULT_SEARCH_PROMPT);
    }

    updateCounters();
    renderFriendSelectOptions();
    if (state.hasSearched) renderSearchResults();

    if (failures.length === 3) win?.DragosFriendInbox?.reset();
    else if (!skipInbox) win?.DragosFriendInbox?.refresh();

    if (failures.length === 3) {
      setBanner(
        'error',
        'Не удалось загрузить данные друзей',
        formatUserError(failures[0], ERROR_MESSAGES.REQUEST_FAILED),
        { showRetry: true, showAccount: false }
      );
    } else if (failures.length > 0) {
      setBanner(
        'error',
        'Часть данных не загрузилась',
        formatUserError(failures[0], ERROR_MESSAGES.REQUEST_FAILED),
        { showRetry: true, showAccount: false }
      );
    } else {
      setBanner(
        'ready',
        'Раздел друзей готов',
        'Все списки актуальны. Ищи друзей по точному @username, отвечай на заявки и отправляй приглашения в крестики-нолики.',
        { showRetry: false, showAccount: false }
      );
    }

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
      state.accessDeniedCode = null;
      setStatus(dom.searchStatus, DEFAULT_SEARCH_PROMPT);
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
    state.authSubscription = observeFriendsAuth(client, handleAuthStateChange);
    return true;
  }

  function attachAuthListener() {
    const deny = () => {
      if (state.destroyed) return;
      handleAuthStateChange('SIGNED_OUT', null);
      setBanner('error', 'Не удалось проверить вход', 'Проверь интернет и перезагрузи страницу.', { showAccount: true });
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
        ? 'Ожидаем проверки входа…'
        : state.accessDeniedCode
          ? localizeApiError(state.accessDeniedCode)
          : DEFAULT_SEARCH_PROMPT,
      state.accessDeniedCode ? 'error' : ''
    );
    renderSearchResults();
    dom.searchInput?.focus();
  });

  dom.searchForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.authInitialized) {
      setStatus(dom.searchStatus, 'Ожидаем проверки входа…');
      return;
    }
    if (state.authStatus === 'signed_out') {
      setStatus(dom.searchStatus, ERROR_MESSAGES.AUTH_REQUIRED, 'error');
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
      setStatus(dom.searchStatus, ERROR_MESSAGES.INVALID_USERNAME, 'error');
      dom.searchInput?.focus();
      return;
    }

    const actionEpoch = state.authEpoch;
    const token = ++state.searchToken;
    state.searchQuery = query;
    setStatus(dom.searchStatus, `Ищем «@${query}»…`);
    if (dom.searchSubmit) dom.searchSubmit.disabled = true;
    if (dom.searchResults) {
      renderEmptyBox(dom.searchResults, 'Выполняем поиск…');
    }

    try {
      const data = await callFriendsApi(state.api, 'searchUsers', query);
      if (state.destroyed || actionEpoch !== state.authEpoch || token !== state.searchToken || state.accessDeniedCode) return;
      state.searchResults = (Array.isArray(data) ? data : []).map(normalizeUser).filter(Boolean);
      state.hasSearched = true;
      setStatus(
        dom.searchStatus,
        state.searchResults.length
          ? `Найден пользователь: @${state.searchResults[0].username}.`
          : `Пользователь «@${query}» не найден.`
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
      setStatus(dom.quickInviteStatus, 'Выбери друга из списка.', 'error');
      return;
    }
    const actionEpoch = state.authEpoch;
    const gameMeta = resolveGameMeta(gameId);
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = true;
    setStatus(dom.quickInviteStatus, 'Отправляем приглашение…');
    try {
      await callFriendsApi(state.api, 'createGameInvite', friendUserId, gameId);
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      setStatus(
        dom.quickInviteStatus,
        `Приглашение в «${gameMeta.name}» отправлено (действует 15 минут). Когда друг примет приглашение, обнови список и открой партию.`,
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
    setStatus(dom.inviteDialogStatus, 'Отправляем приглашение…');

    try {
      await callFriendsApi(state.api, 'createGameInvite', targetUser.userId, gameId);
      if (state.destroyed || actionEpoch !== state.authEpoch) return;
      setStatus(
        dom.gameInvitesStatus,
        `Приглашение в «${gameMeta.name}» для @${targetUser.username} отправлено (действует 15 минут). Когда друг примет приглашение, обнови список и открой партию.`,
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
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('dragos-friends-api-ready', onApiReady);
  }

  function destroy() {
    blocks?.reset();
    state.destroyed = true;
    win?.DragosFriendRoom?.close();
    win?.DragosFriendInbox?.reset();
    cancelScheduledAuthRefresh();
    if (typeof state.authSubscription?.unsubscribe === 'function') {
      state.authSubscription.unsubscribe();
    }
    state.authSubscription = null;
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('dragos-friends-api-ready', onApiReady);
    }
  }

  renderGameSelectors();
  applyFilter('all');
  renderInitializingState();
  attachAuthListener();

  return {
    refresh: refreshAll,
    applyFilter,
    getState: () => state,
    destroy,
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.getElementById('friends')) {
  initFriendsPage();
}
