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

export const IMPLEMENTED_GAMES = Object.freeze([
  Object.freeze({
    id: 'tic-tac-toe',
    name: 'Крестики-нолики',
    icon: '🎮',
    href: 'games.html#game',
    description: 'Партия с другом в онлайн-комнате или против бота.',
  }),
  Object.freeze({
    id: 'button',
    name: 'Кнопка бессмысленности',
    icon: '🔴',
    href: 'button.html',
    description: 'Соревнование по нажатиям с общим рейтингом игроков.',
  }),
]);

const REQUEST_STATUS_LABELS = Object.freeze({
  pending: 'Ожидает ответа',
  accepted: 'Принято',
  declined: 'Отклонено',
  rejected: 'Отклонено',
  cancelled: 'Отменено',
  canceled: 'Отменено',
  expired: 'Истекло',
});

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

export function normalizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const userId = String(raw.userId ?? raw.user_id ?? raw.friendUserId ?? raw.friend_user_id ?? raw.id ?? '').trim();
  const username = normalizeSearchQuery(raw.username ?? raw.handle ?? raw.userName ?? '');
  const displayName = String(raw.displayName ?? raw.display_name ?? raw.name ?? (username ? '@' + username : 'Пользователь')).trim();
  const avatar = String(raw.avatar ?? raw.emoji ?? '🐾').trim() || '🐾';
  return {
    userId,
    username,
    displayName,
    avatar,
    owner: Boolean(raw.owner ?? raw.isOwner ?? raw.is_owner),
    relationship: String(raw.relationship ?? raw.relation ?? raw.friendshipStatus ?? raw.friendship_status ?? '').trim().toLowerCase(),
    requestId: String(raw.requestId ?? raw.request_id ?? '').trim(),
    bio: String(raw.bio ?? raw.statusText ?? raw.status_text ?? '').trim(),
    since: String(raw.friendsSince ?? raw.friends_since ?? raw.createdAt ?? raw.created_at ?? '').trim(),
  };
}

function unwrapArray(raw, keys) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  for (const key of keys) {
    if (Array.isArray(raw[key])) return raw[key];
  }
  if (raw.data && typeof raw.data === 'object') return unwrapArray(raw.data, keys);
  return [];
}

export function normalizeFriendsList(raw) {
  return unwrapArray(raw, ['friends', 'items', 'list', 'results'])
    .map(item => normalizeUser(item?.friend ?? item?.profile ?? item?.user ?? item))
    .filter(Boolean);
}

export function normalizeFriendRequests(raw) {
  const source = raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
  let incomingRaw = [];
  let outgoingRaw = [];

  if (source && typeof source === 'object' && !Array.isArray(source) && (Array.isArray(source.incoming) || Array.isArray(source.outgoing))) {
    incomingRaw = Array.isArray(source.incoming) ? source.incoming : [];
    outgoingRaw = Array.isArray(source.outgoing) ? source.outgoing : [];
  } else {
    const all = unwrapArray(source, ['requests', 'items', 'list']);
    for (const item of all) {
      const dir = String(item?.direction ?? item?.kind ?? item?.type ?? '').toLowerCase();
      if (dir === 'outgoing' || dir === 'sent') outgoingRaw.push(item);
      else incomingRaw.push(item);
    }
  }

  const mapReq = (item, fallbackDir) => {
    if (!item || typeof item !== 'object') return null;
    const requestId = String(item.requestId ?? item.request_id ?? item.id ?? '').trim();
    const userSource = item.user ?? item.profile ?? item.fromUser ?? item.from_user ?? item.toUser ?? item.to_user ?? item.sender ?? item.recipient ?? item;
    const user = normalizeUser(userSource);
    const status = String(item.status ?? 'pending').trim().toLowerCase() || 'pending';
    return {
      requestId,
      direction: String(item.direction ?? fallbackDir).toLowerCase(),
      status,
      createdAt: String(item.createdAt ?? item.created_at ?? '').trim(),
      user,
    };
  };

  return {
    incoming: incomingRaw.map(r => mapReq(r, 'incoming')).filter(r => r && r.user),
    outgoing: outgoingRaw.map(r => mapReq(r, 'outgoing')).filter(r => r && r.user),
  };
}

export function resolveGameMeta(gameId) {
  const normalized = String(gameId ?? '').trim().toLowerCase();
  if (['tic-tac-toe', 'tic_tac_toe', 'tictactoe'].includes(normalized)) {
    return IMPLEMENTED_GAMES[0];
  }
  if (['button', 'button-game', 'point-button', 'useless-button'].includes(normalized)) {
    return IMPLEMENTED_GAMES[1];
  }
  return {
    id: normalized || 'unknown',
    name: String(gameId || 'Игра'),
    icon: '🎲',
    href: '',
    description: '',
  };
}

export function safeGameHref(url, fallbackGameId) {
  const candidate = typeof url === 'string' ? url.trim() : '';
  if (candidate) {
    if (/^(?:\/)?(?:games\.html|button\.html)(?:[?#][^\s\u0000-\u001f\u007f]*)?$/i.test(candidate)) {
      return candidate.startsWith('/') ? candidate.slice(1) : candidate;
    }
    if (/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?(?:[\/?#][^\s\u0000-\u001f\u007f\\]*)?$/i.test(candidate)) {
      try {
        const parsed = new URL(candidate);
        if (parsed.protocol === 'https:') return parsed.href;
      } catch {
        // Fall through to implemented game fallback
      }
    }
  }
  const meta = resolveGameMeta(fallbackGameId);
  return meta.href || '';
}

export function normalizeGameInvites(raw) {
  const source = raw?.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
  let incomingRaw = [];
  let outgoingRaw = [];

  if (source && typeof source === 'object' && !Array.isArray(source) && (Array.isArray(source.incoming) || Array.isArray(source.outgoing))) {
    incomingRaw = Array.isArray(source.incoming) ? source.incoming : [];
    outgoingRaw = Array.isArray(source.outgoing) ? source.outgoing : [];
  } else {
    const all = unwrapArray(source, ['invites', 'items', 'list']);
    for (const item of all) {
      const dir = String(item?.direction ?? item?.kind ?? item?.type ?? '').toLowerCase();
      if (dir === 'outgoing' || dir === 'sent') outgoingRaw.push(item);
      else incomingRaw.push(item);
    }
  }

  const mapInvite = (item, fallbackDir) => {
    if (!item || typeof item !== 'object') return null;
    const inviteId = String(item.inviteId ?? item.invite_id ?? item.id ?? '').trim();
    const gameId = String(item.gameId ?? item.game_id ?? item.game ?? '').trim();
    const gameMeta = resolveGameMeta(gameId);
    const userSource = item.user ?? item.friend ?? item.fromUser ?? item.from_user ?? item.toUser ?? item.to_user ?? item.sender ?? item.recipient ?? item;
    const user = normalizeUser(userSource);
    const status = String(item.status ?? 'pending').trim().toLowerCase() || 'pending';
    const roomCode = String(item.roomCode ?? item.room_code ?? '').trim();
    const joinUrl = safeGameHref(item.joinUrl ?? item.join_url ?? item.url, gameMeta.id);
    return {
      inviteId,
      direction: String(item.direction ?? fallbackDir).toLowerCase(),
      gameId: gameMeta.id,
      gameMeta,
      status,
      roomCode,
      joinUrl,
      createdAt: String(item.createdAt ?? item.created_at ?? '').trim(),
      user,
    };
  };

  return {
    incoming: incomingRaw.map(i => mapInvite(i, 'incoming')).filter(i => i && i.user),
    outgoing: outgoingRaw.map(i => mapInvite(i, 'outgoing')).filter(i => i && i.user),
  };
}

export function isAuthError(err) {
  const code = String(err?.code ?? err?.status ?? '').toLowerCase();
  const msg = String(err?.message ?? err ?? '').toLowerCase();
  return code === '401' || code === 'auth_required' || /unauth|auth|login|войд|сесси|требуется вход/.test(msg);
}

export function formatUserError(err, fallback = 'Не удалось выполнить операцию. Попробуй ещё раз.') {
  if (!err) return fallback;
  if (isAuthError(err)) {
    return 'Для этого раздела нужно войти в аккаунт и заполнить профиль.';
  }
  const msg = typeof err === 'string' ? err.trim() : String(err?.message ?? '').trim();
  if (!msg) return fallback;
  if (/not[_ -]?supported|unsupported|не поддержива/i.test(msg)) {
    return 'Это действие пока не поддерживается сервером.';
  }
  return msg;
}

function formatStatusLabel(status) {
  return REQUEST_STATUS_LABELS[status] || status || 'Ожидает ответа';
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
    loadToken: 0,
    searchToken: 0,
  };

  function setStatus(el, text, tone = '') {
    if (!el) return;
    el.textContent = text;
    if (tone) el.dataset.tone = tone;
    else delete el.dataset.tone;
  }

  function setBanner(mode, title, text, { showRetry = false, showAccount = false } = {}) {
    if (!dom.banner) return;
    dom.banner.dataset.state = mode;
    if (dom.bannerTitle) dom.bannerTitle.textContent = title;
    if (dom.bannerText) dom.bannerText.textContent = text;
    if (dom.retryBtn) dom.retryBtn.hidden = !showRetry;
    if (dom.accountLink) dom.accountLink.hidden = !showAccount;
  }

  function setControlsEnabled(enabled) {
    if (dom.refreshBtn) dom.refreshBtn.disabled = !enabled;
    if (dom.searchInput) dom.searchInput.disabled = !enabled;
    if (dom.searchSubmit) dom.searchSubmit.disabled = !enabled;
    if (dom.inviteFriendSelect) dom.inviteFriendSelect.disabled = !enabled || state.friends.length === 0;
    if (dom.inviteGameSelect) dom.inviteGameSelect.disabled = !enabled;
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = !enabled || state.friends.length === 0;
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
    dom.inviteFriendSelect.disabled = !state.api;
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = !state.api;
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
      user.owner ? createEl(doc, 'span', { className: 'friends-pill friends-pill--lemon', text: '👑 Владелец' }) : null,
      ...extraPills
    );
    const handle = createEl(doc, 'p', {
      className: 'friends-handle',
      text: user.username ? '@' + user.username : 'без @username',
    });
    const identity = createEl(doc, 'div', { className: 'friends-identity' }, nameRow, handle);
    return createEl(doc, 'div', { className: 'friends-card-head' }, avatar, identity);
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

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
    if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === 'function') {
      state.lastFocusedElement.focus();
      state.lastFocusedElement = null;
    }
  }

  function openProfileModal(user, { canInvite = false, contextText = '' } = {}, triggerEl = null) {
    if (!user || !dom.profileDialog) return;
    state.activeProfileUser = user;
    if (dom.profileAvatar) dom.profileAvatar.textContent = user.avatar || '🐾';
    if (dom.profileTitle) dom.profileTitle.textContent = (user.owner ? '👑 ' : '') + user.displayName;
    if (dom.profileHandle) dom.profileHandle.textContent = user.username ? '@' + user.username : 'Логин не указан';
    if (dom.profileMeta) {
      const parts = [];
      if (contextText) parts.push(contextText);
      if (user.bio) parts.push(user.bio);
      dom.profileMeta.textContent = parts.join(' · ');
    }
    if (dom.profileDmStub) {
      dom.profileDmStub.textContent = 'Когда-нибудь в будущем здесь можно будет переписываться с друзьями…';
    }
    setStatus(dom.profileStatus, '');
    if (dom.profileInviteBtn) {
      dom.profileInviteBtn.hidden = !canInvite || !state.api;
    }
    openDialog(dom.profileDialog, triggerEl);
  }

  function openGameInviteModal(user, triggerEl = null) {
    if (!user || !dom.inviteDialog || !state.api) return;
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

  function renderFriendsList() {
    if (!dom.friendsList) return;
    if (!state.api) {
      renderEmptyBox(dom.friendsList, 'Список друзей станет доступен после подключения window.DragosFriendsAPI.');
      return;
    }
    if (!state.friends.length) {
      setStatus(dom.friendsListStatus, 'Пока друзей нет — найди кого-нибудь через поиск по @username справа.');
      renderEmptyBox(dom.friendsList, 'У тебя пока нет добавленных друзей.');
      renderFriendSelectOptions();
      return;
    }

    setStatus(dom.friendsListStatus, `В списке друзей: ${state.friends.length}.`);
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
        renderFriendsList();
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
          confirmYes.disabled = true;
          confirmNo.disabled = true;
          try {
            await state.api.removeFriend(friend.userId);
            state.pendingRemovalId = null;
            setStatus(dom.friendsListStatus, `${friend.displayName} удалён(а) из друзей.`, 'ok');
            await refreshAll({ preserveStatuses: true });
          } catch (err) {
            confirmYes.disabled = false;
            confirmNo.disabled = false;
            setStatus(dom.friendsListStatus, formatUserError(err, 'Не удалось удалить друга.'), 'error');
          }
        });
        confirmNo.addEventListener('click', () => {
          state.pendingRemovalId = null;
          renderFriendsList();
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

  function findRelationshipForUser(user) {
    if (state.friends.some(f => (user.userId && f.userId === user.userId) || (user.username && f.username.toLowerCase() === user.username.toLowerCase()))) {
      return 'friend';
    }
    if (state.incomingRequests.some(r => (user.userId && r.user.userId === user.userId) || (user.username && r.user.username.toLowerCase() === user.username.toLowerCase()))) {
      return 'incoming';
    }
    if (state.outgoingRequests.some(r => (user.userId && r.user.userId === user.userId) || (user.username && r.user.username.toLowerCase() === user.username.toLowerCase()))) {
      return 'outgoing';
    }
    return user.relationship || 'none';
  }

  function renderSearchResults() {
    if (!dom.searchResults) return;
    if (!state.api) {
      dom.searchResults.replaceChildren();
      return;
    }
    if (!state.hasSearched) {
      dom.searchResults.replaceChildren();
      return;
    }
    if (!state.searchResults.length) {
      renderEmptyBox(dom.searchResults, `Пользователи по запросу «@${state.searchQuery}» не найдены.`);
      return;
    }

    const cards = state.searchResults.map(user => {
      const relation = findRelationshipForUser(user);
      const pills = [];
      if (relation === 'friend' || relation === 'friends') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--mint', text: 'Уже в друзьях' }));
      } else if (relation === 'outgoing' || relation === 'requested' || relation === 'pending_outgoing') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: 'Заявка отправлена' }));
      } else if (relation === 'incoming' || relation === 'pending_incoming') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--lemon', text: 'Хочет в друзья' }));
      } else if (relation === 'self') {
        pills.push(createEl(doc, 'span', { className: 'friends-pill', text: 'Это ты' }));
      }

      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: 'Профиль',
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(user, { canInvite: relation === 'friend' || relation === 'friends' }, profileBtn);
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, profileBtn);

      if (!['friend', 'friends', 'outgoing', 'requested', 'pending_outgoing', 'incoming', 'pending_incoming', 'self'].includes(relation)) {
        const addBtn = createEl(doc, 'button', {
          type: 'button',
          className: 'again friends-btn-primary friends-btn-sm',
          text: 'Добавить в друзья',
        });
        addBtn.addEventListener('click', async () => {
          if (!user.username) {
            setStatus(dom.searchStatus, 'У пользователя не указан @username.', 'error');
            return;
          }
          addBtn.disabled = true;
          addBtn.textContent = 'Отправляем…';
          try {
            await state.api.sendFriendRequest(user.username);
            setStatus(dom.searchStatus, `Заявка пользователю @${user.username} отправлена.`, 'ok');
            user.relationship = 'outgoing';
            await refreshAll({ preserveStatuses: true });
            renderSearchResults();
          } catch (err) {
            addBtn.disabled = false;
            addBtn.textContent = 'Добавить в друзья';
            setStatus(dom.searchStatus, formatUserError(err, 'Не удалось отправить заявку в друзья.'), 'error');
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

  function renderIncomingRequests() {
    if (!dom.incomingList) return;
    if (!state.api) {
      renderEmptyBox(dom.incomingList, 'Входящие заявки станут доступны после подключения API.');
      return;
    }
    if (!state.incomingRequests.length) {
      setStatus(dom.incomingStatus, 'Новых входящих заявок нет.');
      renderEmptyBox(dom.incomingList, 'Сейчас никто не ждёт подтверждения дружбы.');
      return;
    }

    setStatus(dom.incomingStatus, `Ожидают решения: ${state.incomingRequests.length}.`);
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
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        try {
          await state.api.respondToFriendRequest(req.requestId, decision);
          setStatus(
            dom.incomingStatus,
            decision === 'accept'
              ? `Заявка от @${req.user.username} принята.`
              : `Заявка от @${req.user.username} отклонена.`,
            'ok'
          );
          await refreshAll({ preserveStatuses: true });
        } catch (err) {
          acceptBtn.disabled = false;
          declineBtn.disabled = false;
          setStatus(dom.incomingStatus, formatUserError(err, 'Не удалось обработать заявку.'), 'error');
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

  function renderOutgoingRequests() {
    if (!dom.outgoingList) return;
    if (!state.api) {
      renderEmptyBox(dom.outgoingList, 'Исходящие заявки станут доступны после подключения API.');
      return;
    }
    if (!state.outgoingRequests.length) {
      setStatus(dom.outgoingStatus, 'Отправленных заявок без ответа нет.');
      renderEmptyBox(dom.outgoingList, 'У тебя нет ожидающих исходящих заявок.');
      return;
    }

    setStatus(dom.outgoingStatus, `Отправлено заявок: ${state.outgoingRequests.length}.`);
    const cards = state.outgoingRequests.map(req => {
      const profileBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-secondary friends-btn-sm',
        text: 'Профиль',
      });
      profileBtn.addEventListener('click', () => {
        openProfileModal(req.user, { canInvite: false, contextText: 'Исходящая заявка в друзья' }, profileBtn);
      });

      const cancelBtn = createEl(doc, 'button', {
        type: 'button',
        className: 'again friends-btn-danger friends-btn-sm',
        text: 'Отменить',
      });
      cancelBtn.addEventListener('click', async () => {
        cancelBtn.disabled = true;
        try {
          await state.api.respondToFriendRequest(req.requestId, 'cancel');
          setStatus(dom.outgoingStatus, `Заявка для @${req.user.username} отменена.`, 'ok');
          await refreshAll({ preserveStatuses: true });
        } catch (err) {
          cancelBtn.disabled = false;
          setStatus(dom.outgoingStatus, formatUserError(err, 'Не удалось отменить исходящую заявку.'), 'error');
        }
      });

      const actions = createEl(doc, 'div', { className: 'friends-card-actions' }, cancelBtn, profileBtn);
      return createEl(
        doc,
        'li',
        { className: 'friends-card', dataset: { requestId: req.requestId } },
        buildUserCardHead(req.user, [
          createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: formatStatusLabel(req.status) }),
        ]),
        actions
      );
    });

    dom.outgoingList.replaceChildren(...cards);
  }

  function renderGameInvites() {
    if (!dom.incomingGameInvites || !dom.outgoingGameInvites) return;
    if (!state.api) {
      renderEmptyBox(dom.incomingGameInvites, 'Входящие приглашения появятся после подключения API.');
      renderEmptyBox(dom.outgoingGameInvites, 'Отправленные приглашения появятся после подключения API.');
      return;
    }

    const total = state.incomingInvites.length + state.outgoingInvites.length;
    setStatus(
      dom.gameInvitesStatus,
      total ? `Активных приглашений: ${total}.` : 'Пока нет активных приглашений в игры.'
    );

    if (!state.incomingInvites.length) {
      renderEmptyBox(dom.incomingGameInvites, 'Тебя пока никто не позвал в игру.');
    } else {
      const incomingCards = state.incomingInvites.map(inv => {
        const metaParts = [
          createEl(doc, 'span', {
            className: 'friends-pill friends-pill--lemon',
            text: `${inv.gameMeta.icon} ${inv.gameMeta.name}`,
          }),
          createEl(doc, 'span', {
            className: inv.status === 'accepted' ? 'friends-pill friends-pill--mint' : 'friends-pill',
            text: formatStatusLabel(inv.status),
          }),
        ];
        if (inv.roomCode) {
          metaParts.push(createEl(doc, 'span', { className: 'friends-pill friends-pill--sky', text: `Код: ${inv.roomCode}` }));
        }

        const actions = createEl(doc, 'div', { className: 'friends-card-actions' });
        if (inv.status === 'accepted' && inv.joinUrl) {
          actions.append(
            createEl(doc, 'a', {
              className: 'again friends-btn-mint friends-btn-sm',
              href: inv.joinUrl,
              text: 'Открыть игру →',
            })
          );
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
            acceptBtn.disabled = true;
            declineBtn.disabled = true;
            try {
              const res = await state.api.respondToGameInvite(inv.inviteId, decision);
              inv.status = decision === 'accept' ? 'accepted' : 'declined';
              const nextHref = safeGameHref(res?.joinUrl ?? res?.join_url ?? res?.url, inv.gameId);
              if (nextHref) inv.joinUrl = nextHref;
              setStatus(
                dom.gameInvitesStatus,
                decision === 'accept'
                  ? `Приглашение в «${inv.gameMeta.name}» от @${inv.user.username} принято.`
                  : `Приглашение в «${inv.gameMeta.name}» от @${inv.user.username} отклонено.`,
                'ok'
              );
              await refreshAll({ preserveStatuses: true });
            } catch (err) {
              acceptBtn.disabled = false;
              declineBtn.disabled = false;
              setStatus(dom.gameInvitesStatus, formatUserError(err, 'Не удалось ответить на приглашение.'), 'error');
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
          createEl(doc, 'div', { className: 'friends-card-meta' }, ...metaParts),
          actions.childNodes.length ? actions : null
        );
      });
      dom.incomingGameInvites.replaceChildren(...incomingCards);
    }

    if (!state.outgoingInvites.length) {
      renderEmptyBox(dom.outgoingGameInvites, 'Ты ещё не отправлял приглашения в игру.');
    } else {
      const outgoingCards = state.outgoingInvites.map(inv => {
        const metaParts = [
          createEl(doc, 'span', {
            className: 'friends-pill friends-pill--sky',
            text: `${inv.gameMeta.icon} ${inv.gameMeta.name}`,
          }),
          createEl(doc, 'span', {
            className: inv.status === 'accepted' ? 'friends-pill friends-pill--mint' : 'friends-pill',
            text: formatStatusLabel(inv.status),
          }),
        ];
        if (inv.roomCode) {
          metaParts.push(createEl(doc, 'span', { className: 'friends-pill', text: `Код: ${inv.roomCode}` }));
        }
        return createEl(
          doc,
          'li',
          { className: 'friends-card', dataset: { inviteId: inv.inviteId } },
          buildUserCardHead(inv.user),
          createEl(doc, 'div', { className: 'friends-card-meta' }, ...metaParts)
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
      'Сервис друзей ещё не подключён',
      'Интерфейс ожидает модуль window.DragosFriendsAPI. Когда серверная часть будет загружена на странице, нажми «Проверить подключение».',
      { showRetry: true, showAccount: true }
    );
    setStatus(dom.friendsListStatus, 'Недоступно: window.DragosFriendsAPI не обнаружен.', 'error');
    setStatus(dom.searchStatus, 'Поиск недоступен без подключения к window.DragosFriendsAPI.');
    setStatus(dom.incomingStatus, 'Недоступно без подключения к window.DragosFriendsAPI.');
    setStatus(dom.outgoingStatus, 'Недоступно без подключения к window.DragosFriendsAPI.');
    setStatus(dom.gameInvitesStatus, 'Игровые приглашения недоступны без подключения к window.DragosFriendsAPI.');
    renderFriendsList();
    renderFriendSelectOptions();
    renderIncomingRequests();
    renderOutgoingRequests();
    renderGameInvites();
    renderSearchResults();
    updateCounters();
  }

  async function refreshAll({ preserveStatuses = false } = {}) {
    const candidateApi = win?.DragosFriendsAPI || state.api;
    if (!hasFriendsApi(candidateApi)) {
      state.api = null;
      renderUnavailable();
      return false;
    }

    state.api = candidateApi;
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
      state.api.listFriends(),
      state.api.listFriendRequests(),
      state.api.listGameInvites(),
    ]);

    if (token !== state.loadToken) return false;

    const failures = [];

    if (friendsRes.status === 'fulfilled') {
      state.friends = normalizeFriendsList(friendsRes.value);
      renderFriendsList();
    } else {
      failures.push(friendsRes.reason);
      setStatus(dom.friendsListStatus, formatUserError(friendsRes.reason, 'Не удалось загрузить друзей.'), 'error');
    }

    if (reqsRes.status === 'fulfilled') {
      const normalizedReqs = normalizeFriendRequests(reqsRes.value);
      state.incomingRequests = normalizedReqs.incoming;
      state.outgoingRequests = normalizedReqs.outgoing;
      renderIncomingRequests();
      renderOutgoingRequests();
    } else {
      failures.push(reqsRes.reason);
      setStatus(dom.incomingStatus, formatUserError(reqsRes.reason, 'Не удалось загрузить входящие заявки.'), 'error');
      setStatus(dom.outgoingStatus, formatUserError(reqsRes.reason, 'Не удалось загрузить исходящие заявки.'), 'error');
    }

    if (invitesRes.status === 'fulfilled') {
      const normalizedInvites = normalizeGameInvites(invitesRes.value);
      state.incomingInvites = normalizedInvites.incoming;
      state.outgoingInvites = normalizedInvites.outgoing;
      renderGameInvites();
    } else {
      failures.push(invitesRes.reason);
      setStatus(dom.gameInvitesStatus, formatUserError(invitesRes.reason, 'Не удалось загрузить игровые приглашения.'), 'error');
    }

    updateCounters();
    renderFriendSelectOptions();
    if (state.hasSearched) renderSearchResults();

    if (failures.some(isAuthError)) {
      setBanner(
        'auth',
        'Требуется вход в аккаунт',
        'Войди в свой аккаунт DRAGOSVSEGDA и укажи никнейм с @username, чтобы пользоваться друзьями.',
        { showRetry: true, showAccount: true }
      );
    } else if (failures.length === 3) {
      setBanner(
        'error',
        'Не удалось загрузить данные друзей',
        formatUserError(failures[0], 'Проверь подключение и попробуй снова.'),
        { showRetry: true, showAccount: false }
      );
    } else if (failures.length > 0) {
      setBanner(
        'error',
        'Часть данных не загрузилась',
        formatUserError(failures[0], 'Некоторые блоки обновились с ошибкой.'),
        { showRetry: true, showAccount: false }
      );
    } else {
      setBanner(
        'ready',
        'Раздел друзей готов',
        'Все списки актуальны. Ищи друзей по @username, отвечай на заявки и приглашай в игры.',
        { showRetry: false, showAccount: false }
      );
    }

    return failures.length === 0;
  }

  // Event bindings
  for (const btn of dom.filterBtns) {
    btn.addEventListener('click', () => applyFilter(btn.dataset.friendsFilter || 'all'));
  }

  dom.refreshBtn?.addEventListener('click', () => {
    void refreshAll();
  });

  dom.retryBtn?.addEventListener('click', () => {
    void refreshAll();
  });

  dom.searchInput?.addEventListener('input', () => {
    if (dom.searchClear) dom.searchClear.hidden = !dom.searchInput.value.trim();
  });

  dom.searchClear?.addEventListener('click', () => {
    if (dom.searchInput) dom.searchInput.value = '';
    dom.searchClear.hidden = true;
    state.searchQuery = '';
    state.searchResults = [];
    state.hasSearched = false;
    setStatus(dom.searchStatus, 'Введи никнейм или @username, чтобы найти друзей.');
    renderSearchResults();
    dom.searchInput?.focus();
  });

  dom.searchForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.api) {
      renderUnavailable();
      return;
    }

    const query = normalizeSearchQuery(dom.searchInput?.value);
    if (!query) {
      setStatus(dom.searchStatus, 'Введи хотя бы один символ логина @username для поиска.', 'error');
      dom.searchInput?.focus();
      return;
    }

    const token = ++state.searchToken;
    state.searchQuery = query;
    setStatus(dom.searchStatus, `Ищем «@${query}»…`);
    if (dom.searchSubmit) dom.searchSubmit.disabled = true;
    if (dom.searchResults) {
      renderEmptyBox(dom.searchResults, 'Выполняем поиск…');
    }

    try {
      const raw = await state.api.searchUsers(query);
      if (token !== state.searchToken) return;
      state.searchResults = unwrapArray(raw, ['users', 'results', 'items'])
        .map(normalizeUser)
        .filter(Boolean);
      state.hasSearched = true;
      setStatus(
        dom.searchStatus,
        state.searchResults.length
          ? `Найдено пользователей: ${state.searchResults.length}.`
          : `По запросу «@${query}» никого не найдено.`
      );
      renderSearchResults();
    } catch (err) {
      if (token !== state.searchToken) return;
      state.searchResults = [];
      state.hasSearched = false;
      setStatus(dom.searchStatus, formatUserError(err, 'Не удалось выполнить поиск пользователей.'), 'error');
      dom.searchResults?.replaceChildren();
    } finally {
      if (token === state.searchToken && dom.searchSubmit) {
        dom.searchSubmit.disabled = !state.api;
      }
    }
  });

  dom.quickInviteForm?.addEventListener('submit', async event => {
    event.preventDefault();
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
    const gameMeta = resolveGameMeta(gameId);
    if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = true;
    setStatus(dom.quickInviteStatus, `Отправляем приглашение в «${gameMeta.name}»…`);
    try {
      await state.api.createGameInvite(friendUserId, gameMeta.id);
      setStatus(dom.quickInviteStatus, `Приглашение в «${gameMeta.name}» отправлено.`, 'ok');
      await refreshAll({ preserveStatuses: true });
    } catch (err) {
      setStatus(dom.quickInviteStatus, formatUserError(err, 'Не удалось отправить приглашение в игру.'), 'error');
    } finally {
      if (dom.quickInviteSubmit) dom.quickInviteSubmit.disabled = !state.api || !state.friends.length;
    }
  });

  dom.profileCloseBtn?.addEventListener('click', () => closeDialog(dom.profileDialog));
  dom.profileInviteBtn?.addEventListener('click', () => {
    const user = state.activeProfileUser;
    const returnTarget = state.lastFocusedElement;
    closeDialog(dom.profileDialog);
    if (user) openGameInviteModal(user, returnTarget);
  });

  dom.inviteDialogCancelBtn?.addEventListener('click', () => closeDialog(dom.inviteDialog));
  dom.inviteDialogForm?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.api || !state.activeInviteUser) return;
    const selected = dom.inviteDialogGames?.querySelector('input[name="gameId"]:checked');
    const gameId = selected ? selected.value : IMPLEMENTED_GAMES[0].id;
    const gameMeta = resolveGameMeta(gameId);

    if (dom.inviteDialogSubmitBtn) dom.inviteDialogSubmitBtn.disabled = true;
    setStatus(dom.inviteDialogStatus, `Отправляем приглашение в «${gameMeta.name}»…`);

    try {
      await state.api.createGameInvite(state.activeInviteUser.userId, gameMeta.id);
      setStatus(dom.gameInvitesStatus, `Приглашение в «${gameMeta.name}» для @${state.activeInviteUser.username} отправлено.`, 'ok');
      closeDialog(dom.inviteDialog);
      await refreshAll({ preserveStatuses: true });
    } catch (err) {
      if (dom.inviteDialogSubmitBtn) dom.inviteDialogSubmitBtn.disabled = false;
      setStatus(dom.inviteDialogStatus, formatUserError(err, 'Не удалось отправить приглашение в игру.'), 'error');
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

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('dragos-friends-api-ready', () => {
      void refreshAll();
    });
  }

  renderGameSelectors();
  applyFilter('all');
  void refreshAll();

  return {
    refresh: refreshAll,
    applyFilter,
    getState: () => state,
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.getElementById('friends')) {
  initFriendsPage();
}
