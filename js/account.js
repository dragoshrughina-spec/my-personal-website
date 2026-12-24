import {bindAccountPolicy} from './account-policy.js';
import {bindAccountTelegram} from './account-telegram.js';
import {isUnsafeTelegramCallback,isTelegramCallbackLocation,TELEGRAM_CALLBACK_BLOCKED_SYMBOL} from './telegram-link.js';
import { createUsernameCheck, normalizeUsername, usernameProblem } from './username-availability.js';
import { client } from './community-session.js';
import { uiLabel, refreshUiLabel } from './social-ui-copy.js';
import { connectAvatarPicker, isProfileAvatar } from './avatar-picker.js';
import { socialText as t } from './social-locale.js';
import {
  bindPendingInviteToUser,
  buildSafeInviteDestination,
  clearPendingInvite,
  formatRemainingMinutes,
  formatShortRoomId,
  gameDisplayName,
  inviteNoticeText,
  isRecoveryContext,
  loadPendingInvite,
  parseAccountInvite,
  savePendingInvite,
  scrubInviteParamsFromUrl,
} from './auth-invite-return.js';

export function deriveVerificationFlags({ user = null, isOwner = false, canChat = false } = {}) {
  return {
    isOwner: isOwner === true,
    emailConfirmed: typeof user?.email_confirmed_at === 'string' &&
      /^\d{4}-\d{2}-\d{2}T/.test(user.email_confirmed_at) && Number.isFinite(Date.parse(user.email_confirmed_at)),
    chatVerified: canChat === true,
  };
}

const returnTo = 'https://dragosvsegda.online/account.html';

function resolveAuthRedirect(recovery = false) {
  const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  const base = local ? new URL('account.html', location.href) : new URL(returnTo, location.href);
  if (recovery) base.searchParams.set('flow', 'recovery');
  return base.href;
}

function getInviteStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function localizeAccountContent() {
  const google = document.getElementById('googleSignIn');
  if (google) google.textContent = document.querySelector('[data-demo-banner]')
    ? t('Войти в демо', 'Sign in to Demo') : t('Войти через Google', 'Sign in with Google');
}

function initAccountPage() {
  // If the blocking head script failed or couldn't run, neither the SDK
  // nor the manual Supabase callback path may see Telegram authorization data.
  if (isUnsafeTelegramCallback()) {
    const notice = document.getElementById('authInviteNotice');
    if (notice) {
      notice.textContent = t('Не удалось безопасно завершить привязку Telegram. Открой профиль заново.',
        'Could not safely finish linking Telegram. Open your profile again.');
      notice.hidden = false;
    }
    if (!globalThis[TELEGRAM_CALLBACK_BLOCKED_SYMBOL] && isTelegramCallbackLocation()) {
      try { location.replace(location.pathname); } catch {}
    }
    return;
  }
  const main = document.getElementById('account');
  const profileForm = document.getElementById('communityProfile');
  if (!main || !profileForm || !client?.auth) return;

  localizeAccountContent(main);

  const { auth } = client;
  const accountPolicy=bindAccountPolicy(client);
  const status = document.getElementById('accountStatus');
  const guestCard = document.getElementById('guestAccountCard');
  const guestStatus = document.getElementById('guestStatus');
  const accountTelegram = bindAccountTelegram(client, {
    onGuestNotice: message => {
      if (guestStatus && !guestStatus.textContent) guestStatus.textContent = message;
    },
    onLinkChanged: () => {
      if (currentSession) {
        accountPolicy.setSession(currentSession);
        showAccess(accessRequest);
      }
    },
  });
  const hero = document.getElementById('playerProfileHero');
  const privateSection = document.getElementById('accountPrivateSection');
  const heroAvatarEmoji = document.getElementById('playerAvatarEmoji');
  const heroDisplayName = document.getElementById('playerDisplayName');
  const heroHandle = document.getElementById('playerHandle');
  const ownerBadge = document.getElementById('ownerBadge');
  const emailConfirmedBadge = document.getElementById('emailConfirmedBadge');
  const chatAccessBadge = document.getElementById('chatAccessBadge');
  const badgesList = document.getElementById('playerBadges');
  const avatarHeroTrigger = document.getElementById('avatarHeroTrigger');
  const avatarEditBtn = document.getElementById('avatarEditBtn');
  const avatarUnsavedHint = document.getElementById('avatarUnsavedHint');

  const profileStatus = document.getElementById('profileStatus');
  const profileSubmit = profileForm.querySelector('button[type="submit"]');
  const nickname = profileForm.elements.namedItem('displayName');
  const username = profileForm.elements.namedItem('username');
  const avatar = profileForm.elements.namedItem('avatar');

  let savedAvatar = '🐾';
  let profileUser = null;
  let accessRequest = 0;
  let loadedProfile = false;
  let existingProfile = false;
  let currentUsername = '';
  let isOwnerFlag = false;
  let canChatFlag = false;

  function syncHeroCard() {
    const currentEmoji = avatar.value || '🐾';
    const shownName = nickname.value.trim() || t('Игрок', 'Player');
    const shownUser = normalizeUsername(username.value || currentUsername);
    if (heroAvatarEmoji) heroAvatarEmoji.textContent = currentEmoji;
    if (heroDisplayName) heroDisplayName.textContent = shownName;
    if (heroHandle) {
      heroHandle.textContent = shownUser ? '@' + shownUser : t('@без_имени', '@no_username');
    }
    if (avatarUnsavedHint) {
      const dirtyAvatar = loadedProfile && currentEmoji !== savedAvatar;
      avatarUnsavedHint.hidden = !dirtyAvatar;
      avatarUnsavedHint.textContent = dirtyAvatar
        ? t('Эмодзи изменён. Нажми «Сохранить профиль» в настройках ниже, чтобы закрепить его.',
            'Emoji changed. Press “Save profile” in settings below to apply it.')
        : '';
    }
    const flags = deriveVerificationFlags({ user: profileUser, isOwner: isOwnerFlag, canChat: canChatFlag });
    if (ownerBadge) ownerBadge.hidden = !flags.isOwner;
    if (emailConfirmedBadge) emailConfirmedBadge.hidden = !flags.emailConfirmed;
    if (chatAccessBadge) chatAccessBadge.hidden = !flags.chatVerified;
    if (badgesList) {
      badgesList.hidden = !(flags.isOwner || flags.emailConfirmed || flags.chatVerified);
    }
  }

  const renderAvatar = connectAvatarPicker(nickname, avatar, {
    triggers: [avatarHeroTrigger, avatarEditBtn],
    onChange: () => syncHeroCard(),
  });

  const localizeUsernameMessage = message => {
    if (!message || t('ru', 'en') !== 'en') return message;
    if (message.includes('3–24')) return 'Username must be 3–24 Latin letters, digits, or underscores.';
    if (message.includes('зарезервировано')) return 'This username is reserved.';
    if (message.includes('текущее имя')) return '✓ Your current username';
    if (message.includes('Проверяем')) return 'Checking username…';
    if (message.includes('свободно')) return '✓ Username is available';
    if (message.includes('занято')) return '✕ Username is already taken';
    if (message.includes('Не удалось проверить')) return 'Could not verify username. It will be checked on save.';
    return message;
  };

  const usernameStatus = document.getElementById('usernameStatus');
  const availability = createUsernameCheck(
    candidate => client.rpc('available_community_username', { candidate }),
    (state, message) => {
      if (!usernameStatus) return;
      usernameStatus.dataset.state = state;
      usernameStatus.textContent = localizeUsernameMessage(message);
    }
  );
  nickname.addEventListener('input', syncHeroCard);
  username.addEventListener('input', () => {
    availability.input(username.value, currentUsername);
    syncHeroCard();
  });

  function readProfile(id) {
    return client.from('community_profiles')
      .select('display_name,username,avatar').eq('user_id', id).maybeSingle();
  }

  function fillProfile(data) {
    nickname.value = data?.display_name || '';
    availability.reset();
    currentUsername = data?.username || '';
    username.value = currentUsername;
    savedAvatar = data?.avatar || '🐾';
    avatar.value = savedAvatar;
    renderAvatar();
    syncHeroCard();
    existingProfile = Boolean(data);
  }

  async function loadProfile(request, user) {
    isOwnerFlag = false;
    syncHeroCard();
    uiLabel(profileStatus, () => t('Загрузка профиля…', 'Loading profile…'));
    try {
      const { data, error } = await readProfile(user.id);
      if (request !== accessRequest) return;
      if (error) throw error;
      fillProfile(data);
      void (async () => {
        try {
          const { data: linked } = await client.rpc('profile_is_site_owner', { profile_id: user.id });
          if (request === accessRequest) {
            isOwnerFlag = linked === true;
            syncHeroCard();
          }
        } catch {
          // Non-fatal: badge stays hidden when owner check is unavailable.
        }
      })();
      loadedProfile = true;
      profileSubmit.disabled = false;
      profileStatus.textContent = '';
    } catch {
      if (request === accessRequest) {
        uiLabel(profileStatus, () => t('Не удалось загрузить профиль.', 'Could not load profile.'));
      }
    }
  }

  profileForm.onsubmit = async event => {
    event.preventDefault();
    if (!loadedProfile || !profileUser || profileSubmit.disabled) return;
    const request = accessRequest;
    const id = profileUser.id;
    const values = {
      display_name: nickname.value.trim(),
      username: normalizeUsername(username.value),
      avatar: avatar.value,
    };
    if (!values.display_name) {
      uiLabel(profileStatus, () => t('Введи никнейм.', 'Enter a display name.'));
      return;
    }
    const problem = usernameProblem(values.username);
    if (problem) {
      profileStatus.textContent = localizeUsernameMessage(problem);
      return;
    }
    if (!isProfileAvatar(values.avatar)) {
      uiLabel(profileStatus, () => t('Выбери эмодзи из списка.', 'Choose an emoji from the list.'));
      return;
    }
    profileSubmit.disabled = true;
    availability.reset();
    uiLabel(profileStatus, () => t('Сохранение…', 'Saving…'));
    try {
      const table = client.from('community_profiles');
      const operation = existingProfile
        ? table.update(values).eq('user_id', id)
        : table.insert({ user_id: id, ...values });
      const { data, error } = await operation.select('username').maybeSingle();
      if (request !== accessRequest) return;
      if (error?.code === '23505') {
        // Two tabs may both have loaded the account before its profile existed.
        if (!existingProfile) {
          const { data: saved, error: readError } = await readProfile(id);
          if (request !== accessRequest) return;
          if (readError) throw readError;
          if (saved) {
            fillProfile(saved);
            document.dispatchEvent(new Event('community-profile-saved'));
            uiLabel(profileStatus, () => t(
              'Профиль уже сохранён в другой вкладке. Загружена сохранённая версия.',
              'Profile was already saved in another tab. Loaded the saved version.'
            ));
            return;
          }
        }
        uiLabel(profileStatus, () => t('Это имя пользователя уже занято.', 'That username is already taken.'));
        return;
      }
      if (error || !data) throw error || new Error();
      existingProfile = true;
      nickname.value = values.display_name;
      currentUsername = data.username;
      username.value = currentUsername;
      savedAvatar = values.avatar;
      renderAvatar();
      syncHeroCard();
      document.dispatchEvent(new Event('community-profile-saved'));
      uiLabel(profileStatus, () => t('Профиль сохранён.', 'Profile saved.'));
    } catch {
      if (request === accessRequest) {
        uiLabel(profileStatus, () => t('Не удалось сохранить профиль.', 'Could not save profile.'));
      }
    } finally {
      if (request === accessRequest) profileSubmit.disabled = false;
    }
  };

  const access = document.getElementById('accountAccess');
  const signIn = document.getElementById('googleSignIn');
  const signOut = document.getElementById('accountSignOut');
  const params = new URL(location.href).searchParams;
  const callbackFailed = params.has('error') || params.has('error_description');

  async function showAccess(request) {
    canChatFlag = false;
    syncHeroCard();
    try {
      const { data, error } = await client.rpc('community_account_can_participate');
      if (request !== accessRequest) return;
      if (error) throw error;
      canChatFlag = data === true;
      syncHeroCard();
      uiLabel(access, () => canChatFlag
        ? t('Доступ к чатам открыт (проверяется сервером).', 'Chat access is enabled (server-verified).')
        : t('Для записи в чат проверь доступ и условия в аккаунте.',
            'Check your account access and terms to write in chat.'));
    } catch {
      if (request === accessRequest) {
        uiLabel(access, () => t('Не удалось проверить статус доступа к чатам.', 'Could not verify chat access status.'));
      }
    }
  }

  const supportPanel = document.getElementById('accountSupport');
  const supportStatus = document.getElementById('supportRequestsStatus');
  const supportList = document.getElementById('supportRequestsList');

  const supportNames = {
    'profile.read': t('Чтение имени, username и эмодзи', 'Read display name, username, and emoji'),
    'profile.update': t('Изменение имени и эмодзи', 'Edit display name and emoji'),
  };

  async function loadSupportRequests(request) {
    supportList.replaceChildren();
    uiLabel(supportStatus, () => t('Загрузка запросов…', 'Loading requests…'));
    try {
      const { data, error } = await client.rpc('community_my_support_requests');
      if (request !== accessRequest) return;
      if (error) throw error;
      const requests = Array.isArray(data) ? data : [];
      supportStatus.textContent = requests.length ? '' : t('Активных запросов нет.', 'No active requests.');
      for (const item of requests) {
        const row = document.createElement('li');
        const details = document.createElement('p');
        const locale = t('ru-RU', 'en-US');
        details.textContent =
          (item.scopes || []).map(scope => supportNames[scope] || t('Ограниченное право', 'Limited scope')).join(' · ') +
          ' · ' +
          (item.status === 'approved'
            ? t('разрешение активно до ', 'active until ') + new Date(item.active_until).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
            : item.status === 'expired'
              ? t('срок запроса истёк', 'request expired')
              : t('ожидает решения', 'awaiting decision'));
        row.append(details);
        const act = async (rpc, args, message) => {
          const buttons = row.querySelectorAll('button');
          buttons.forEach(button => { button.disabled = true; });
          try {
            const { data: changed, error: updateError } = await client.rpc(rpc, args);
            if (request !== accessRequest) return;
            if (updateError) throw updateError;
            if (!changed) throw new Error(t('Запрос уже недоступен или его срок истёк.', 'Request is no longer available or has expired.'));
            await loadSupportRequests(request);
            if (request === accessRequest) supportStatus.textContent = message;
          } catch (error) {
            if (request === accessRequest) {
              supportStatus.textContent = error.message || t('Не удалось обновить разрешение.', 'Could not update permission.');
            }
            buttons.forEach(button => { button.disabled = false; });
          }
        };
        if (item.status === 'pending') {
          const accept = document.createElement('button');
          accept.type = 'button';
          accept.className = 'again';
          accept.textContent = t('Разрешить на 30 минут', 'Allow for 30 minutes');
          accept.onclick = () => {
            if (confirm(t('Разрешить владельцу только указанные действия на 30 минут?', 'Allow the site owner only the listed actions for 30 minutes?'))) {
              void act('community_respond_support_request', { p_request_id: item.id, p_decision: 'approve' }, t('Ограниченное разрешение выдано.', 'Limited permission granted.'));
            }
          };
          const deny = document.createElement('button');
          deny.type = 'button';
          deny.className = 'again';
          deny.textContent = t('Отклонить', 'Decline');
          deny.onclick = () => void act('community_respond_support_request', { p_request_id: item.id, p_decision: 'deny' }, t('Запрос отклонён.', 'Request declined.'));
          row.append(accept, deny);
        } else if (item.status === 'approved') {
          const revoke = document.createElement('button');
          revoke.type = 'button';
          revoke.className = 'again';
          revoke.textContent = t('Отозвать сейчас', 'Revoke now');
          revoke.onclick = () => {
            if (confirm(t('Немедленно отозвать доступ поддержки?', 'Immediately revoke support access?'))) {
              void act('community_revoke_support_request', { p_request_id: item.id }, t('Доступ поддержки отозван.', 'Support access revoked.'));
            }
          };
          row.append(revoke);
        }
        supportList.append(row);
      }
    } catch {
      if (request === accessRequest) {
        uiLabel(supportStatus, () => t('Не удалось загрузить запросы поддержки.', 'Could not load support requests.'));
      }
    }
  }

  const inviteStorage = getInviteStorage();
  const inviteNotice = document.getElementById('authInviteNotice');
  const inviteCard = document.getElementById('authInviteConfirm');
  const inviteHeading = document.getElementById('authInviteHeading');
  const inviteGamePill = document.getElementById('authInviteGamePill');
  const inviteMeta = document.getElementById('authInviteMeta');
  const inviteCopy = document.getElementById('authInviteCopy');
  const inviteContinueBtn = document.getElementById('authInviteContinue');
  const inviteCancelBtn = document.getElementById('authInviteCancel');

  const authPanel = document.getElementById('accountAuth');
  const emailForm = document.getElementById('emailAuth');
  const emailStatus = document.getElementById('emailAuthStatus');
  const emailInput = emailForm?.elements.namedItem('email');
  const passwordInput = emailForm?.elements.namedItem('password');
  const emailSubmit = emailForm?.querySelector('[type="submit"]');
  const termsCheck = emailForm?.elements.namedItem('terms');
  const authModeButtons = main.querySelectorAll('[data-auth-mode]');
  const recoveryForm = document.getElementById('newPassword');
  const recoveryStatus = document.getElementById('recoveryStatus');
  const recoverySubmit = recoveryForm?.querySelector('[type="submit"]');
  const cancelRecoveryBtn = document.getElementById('cancelRecovery');
  const statsSection = document.getElementById('mineStats');

  const initialUrl = new URL(location.href);
  const fragmentParams = new URLSearchParams(initialUrl.hash.slice(1));
  const recoveryCallback = isRecoveryContext(initialUrl.search, initialUrl.hash);
  const callbackCode = initialUrl.searchParams.get('code');
  const callbackHasError = ['error', 'error_code', 'error_description'].some(
    key => initialUrl.searchParams.has(key) || fragmentParams.has(key)
  );
  const supportsEmailAuth = !document.querySelector('[data-demo-banner]') && typeof auth.signInWithPassword === 'function';

  let pendingInvite = null;
  let recovering = false;
  let recoveryUserId = null;
  let recoveryBusy = false;
  let recoveryCallbackPending = recoveryCallback;
  let authMode = 'login';
  let authBusy = false;
  let currentSession = null;

  function showInviteNotice(message) {
    if (!inviteNotice) return;
    inviteNotice.textContent = message || '';
    inviteNotice.hidden = !message;
  }

  function clearInviteState(noticeMessage = '') {
    pendingInvite = null;
    clearPendingInvite(inviteStorage);
    if (inviteCard) inviteCard.hidden = true;
    if (noticeMessage) showInviteNotice(noticeMessage);
  }

  function renderInviteCard() {
    if (!inviteCard) return;
    if (recovering) {
      inviteCard.hidden = true;
      return;
    }
    const loaded = loadPendingInvite(inviteStorage, Date.now(), profileUser?.id);
    if (!loaded.ok) {
      pendingInvite = null;
      inviteCard.hidden = true;
      if (loaded.reason === 'EXPIRED' || loaded.reason === 'ACCOUNT_MISMATCH') {
        showInviteNotice(inviteNoticeText(loaded.reason));
      }
      return;
    }
    pendingInvite = loaded.invite;
    const signedIn = Boolean(profileUser);
    if (inviteHeading) {
      inviteHeading.textContent = signedIn
        ? t('Подтверди вход в комнату', 'Confirm room invitation')
        : t('Приглашение в игровую комнату', 'Room invitation');
    }
    if (inviteGamePill) inviteGamePill.textContent = gameDisplayName(pendingInvite.game);
    if (inviteMeta) {
      const shortRoom = formatShortRoomId(pendingInvite.roomId);
      const ttl = formatRemainingMinutes(pendingInvite.expiresAt);
      inviteMeta.textContent = signedIn
        ? `${pendingInvite.path} · #${shortRoom} · ${pendingInvite.kind==='direct' ? t('личное приглашение','private invitation') : t('код', 'code')+' '+pendingInvite.code} · ${ttl}`
        : `${pendingInvite.path} · #${shortRoom} · ${ttl}`;
    }
    if (inviteCopy) {
      inviteCopy.textContent = signedIn
        ? t(
            'Автоматический вход отключён. Нажми «Перейти в комнату», чтобы открыть игру и подтвердить подключение к этой комнате.',
            'Automatic join is disabled. Press “Continue to room” to open the game and confirm joining this exact room.'
          )
        : t(
            'Войди в аккаунт ниже, чтобы перейти к подтверждению входа в эту комнату. Гостевой режим остаётся доступным.',
            'Sign in below to confirm joining this exact room. Guest mode remains available.'
          );
    }
    if (inviteContinueBtn) inviteContinueBtn.hidden = !signedIn;
    inviteCard.hidden = false;
  }

  function authMessage(error, fallback) {
    if (error?.status === 429 || error?.code?.startsWith('over_')) {
      return t('Слишком много попыток. Подожди немного и попробуй снова.', 'Too many attempts. Please wait and try again.');
    }
    if (error?.code === 'email_not_confirmed') {
      return t('Сначала подтверди почту по ссылке из письма.', 'Please confirm your email address first.');
    }
    if (error?.code === 'invalid_credentials') {
      return t(
        'Неверная почта или пароль. Если входил через Google, используй кнопку Google.',
        'Invalid email or password. If you signed up with Google, use the Google button.'
      );
    }
    if (error?.code === 'weak_password') {
      return t('Пароль не соответствует требованиям. Выбери более длинный пароль.', 'Password is too weak. Choose a stronger password.');
    }
    if (error?.code === 'same_password') {
      return t('Выбери пароль, который отличается от текущего.', 'Choose a password different from your current one.');
    }
    if (['otp_expired', 'flow_state_expired', 'flow_state_not_found', 'pkce_verifier_not_found', 'session_not_found', 'bad_jwt'].includes(error?.code)) {
      return t(
        'Ссылка истекла, уже использована или открыта в другом браузере. Запроси новую.',
        'This link expired, was already used, or opened in another browser. Request a new one.'
      );
    }
    if (error?.name === 'AuthRetryableFetchError' || error instanceof TypeError) {
      return t('Не удалось связаться с сервером. Проверь интернет и попробуй снова.', 'Could not reach the server. Check your connection and try again.');
    }
    return fallback;
  }

  function clearAuthCallbackUrl() {
    const url = new URL(location.href);
    let changed = false;
    for (const key of ['code', 'flow', 'sb_flow_id', 'error', 'error_code', 'error_description']) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (url.hash && (url.hash.includes('access_token=') || url.hash.includes('type=recovery') || url.hash.includes('error='))) {
      url.hash = '';
      changed = true;
    }
    if (changed) {
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  }

  function renderAuthModeLabels() {
    if (!emailForm || !emailSubmit || !passwordInput) return;
    const labels = {
      login: [t('Вход по почте', 'Sign in with email'), t('Войти', 'Sign in')],
      register: [t('Регистрация по почте', 'Sign up with email'), t('Зарегистрироваться', 'Sign up')],
      reset: [t('Восстановление пароля', 'Reset password'), t('Отправить письмо', 'Send reset email')],
    };
    const [headingText, actionText] = labels[authMode];
    const authHeading = document.getElementById('authHeading');
    if (authHeading) authHeading.textContent = headingText;
    emailSubmit.textContent = actionText;
  }
  function changeAuthMode(nextMode) {
    if (!emailForm || !emailSubmit || !passwordInput) return;
    authMode = nextMode;
    const legal = document.getElementById('registerLegal');
    if (legal && termsCheck) {
      legal.hidden = nextMode !== 'register'; termsCheck.disabled = legal.hidden;
      termsCheck.required = !legal.hidden; termsCheck.checked = false;
    }
    renderAuthModeLabels();
    const needsPassword = authMode !== 'reset';
    const pwLabel = document.getElementById('emailPasswordLabel');
    if (pwLabel) pwLabel.hidden = !needsPassword;
    passwordInput.disabled = !needsPassword;
    passwordInput.required = needsPassword;
    passwordInput.autocomplete = authMode === 'register' ? 'new-password' : 'current-password';
    passwordInput.minLength = authMode === 'register' ? 8 : 0;
    passwordInput.value = '';
    for (const btn of authModeButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.authMode === authMode));
    }
    if (emailStatus) emailStatus.textContent = '';
  }

  function setAuthBusy(value) {
    authBusy = value;
    if (emailSubmit) emailSubmit.disabled = value;
    if (emailInput) emailInput.readOnly = value;
    if (passwordInput) passwordInput.readOnly = value;
    if (signIn) signIn.disabled = value;
    for (const btn of authModeButtons) btn.disabled = value;
    emailForm?.setAttribute('aria-busy', String(value));
  }

  function enterRecoveryMode(user) {
    recovering = true;
    recoveryCallbackPending = false;
    recoveryUserId = user?.id || null;
    clearInviteState();
    showInviteNotice('');
    if (guestCard) guestCard.hidden = true;
    if (hero) hero.hidden = true;
    if (statsSection) statsSection.hidden = true;
    if (privateSection) privateSection.hidden = true;
    profileForm.hidden = true;
    supportPanel.hidden = true;
    access.hidden = true;
    signIn.hidden = true;
    signOut.hidden = true;
    if (recoveryForm) recoveryForm.hidden = false;
    if (recoveryStatus) {
      uiLabel(recoveryStatus, () => t('Задай новый пароль для аккаунта.', 'Set a new password for your account.'));
    }
  }

  // Parse and immediately scrub incoming ?from=...#join=... before any auth calls.
  const incomingInvite = parseAccountInvite(initialUrl.search, initialUrl.hash);
  scrubInviteParamsFromUrl();
  if (incomingInvite?.status === 'recovery_blocked' || recoveryCallback) {
    clearInviteState();
  } else if (incomingInvite?.status === 'invalid') {
    clearInviteState(inviteNoticeText(incomingInvite.reason));
  } else if (incomingInvite?.status === 'ok') {
    savePendingInvite(inviteStorage, incomingInvite.invite);
    pendingInvite = incomingInvite.invite;
    showInviteNotice('');
  } else {
    const existingInvite = loadPendingInvite(inviteStorage);
    if (existingInvite.ok) {
      pendingInvite = existingInvite.invite;
    } else if (existingInvite.reason === 'EXPIRED') {
      showInviteNotice(inviteNoticeText('EXPIRED'));
    }
  }

  if (inviteContinueBtn) {
    inviteContinueBtn.onclick = () => {
      if (recovering || !profileUser) return;
      const loaded = loadPendingInvite(inviteStorage, Date.now(), profileUser.id);
      if (!loaded.ok) {
        clearInviteState(inviteNoticeText(loaded.reason === 'ACCOUNT_MISMATCH' ? 'ACCOUNT_MISMATCH' : 'EXPIRED'));
        return;
      }
      const dest = buildSafeInviteDestination(loaded.invite, Date.now(), profileUser.id);
      if (!dest) {
        clearInviteState(inviteNoticeText('EXPIRED'));
        return;
      }
      clearPendingInvite(inviteStorage);
      pendingInvite = null;
      inviteCard.hidden = true;
      location.assign(dest);
    };
  }

  if (inviteCancelBtn) {
    inviteCancelBtn.onclick = () => {
      clearInviteState();
      showInviteNotice('');
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) renderInviteCard();
  });

  function applySessionState(event, session) {
    currentSession = session || null;
    const isRecoveryEvent = event === 'PASSWORD_RECOVERY' || (recoveryCallbackPending && Boolean(session));
    if (isRecoveryEvent && session?.user) {
      accountPolicy.setSession(null);
      accountTelegram.setSession(null);
      enterRecoveryMode(session.user);
      return;
    }
    recoveryCallbackPending = false;
    if (recovering && session?.user?.id === recoveryUserId) {
      return;
    }
    accountPolicy.setSession(session);
    recovering = false;
    recoveryUserId = null;
    if (recoveryForm) recoveryForm.hidden = true;

    const request = ++accessRequest;
    renderAvatar.close?.({ restoreFocus: false });
    const previousId = profileUser?.id;
    profileUser = session?.user || null;
    loadedProfile = false;
    isOwnerFlag = false;
    canChatFlag = false;
    if (!profileUser || profileUser.id !== previousId) {
      // The next profile read can fail. Never display a previous account while waiting.
      fillProfile(null);
      profileStatus.textContent = '';
      supportStatus.textContent = '';
    } else {
      availability.reset();
    }

    if (!session) {
      if (previousId) {
        clearInviteState();
      } else {
        const current = loadPendingInvite(inviteStorage);
        if (current.ok && current.invite.boundUserId !== null) {
          clearInviteState();
        }
      }
    } else {
      const bound = bindPendingInviteToUser(inviteStorage, session.user.id);
      if (!bound.ok && (bound.reason === 'EXPIRED' || bound.reason === 'ACCOUNT_MISMATCH')) {
        clearInviteState(inviteNoticeText(bound.reason));
      }
    }

    if (guestCard) guestCard.hidden = Boolean(session);
    if (authPanel) authPanel.hidden = Boolean(session) || !supportsEmailAuth;
    if (hero) hero.hidden = !session;
    if (statsSection) statsSection.hidden = !session;
    if (privateSection) privateSection.hidden = !session;
    profileForm.hidden = !session;
    supportPanel.hidden = !session;
    supportList.replaceChildren();
    profileSubmit.disabled = true;
    access.hidden = !session;
    access.textContent = '';
    signIn.hidden = Boolean(session);
    signOut.hidden = !session;
    if (session) {
      const emailPart = session.user.email ? ' ' + session.user.email : '';
      uiLabel(status, () => t('Вход выполнен.', 'Signed in.') + emailPart);
      if (guestStatus) guestStatus.textContent = '';
      syncHeroCard();
      renderInviteCard();
      setTimeout(() => {
        if (request !== accessRequest) return;
        showAccess(request);
        loadProfile(request, session.user);
        void loadSupportRequests(request);
      }, 0);
    } else {
      const failText = callbackFailed || callbackHasError
        ? t('Не удалось завершить вход. Попробуй ещё раз.', 'Could not finish sign-in. Please try again.')
        : '';
      status.textContent = failText;
      if (guestStatus) guestStatus.textContent = failText;
      syncHeroCard();
      renderInviteCard();
    }
    accountTelegram.setSession(session);
  }

  window.addEventListener('dsv:languagechange', () => {
    localizeAccountContent();
    if (supportsEmailAuth) renderAuthModeLabels();
    syncHeroCard();
    if (!inviteCard?.hidden) renderInviteCard();
    for (const el of [profileStatus, status, access, emailStatus, guestStatus, recoveryStatus, supportStatus]) refreshUiLabel(el);
  });

  let callbackPending = Boolean(callbackCode && !callbackHasError && typeof auth.exchangeCodeForSession === 'function');

  auth.onAuthStateChange((event, session) => {
    currentSession = session || null;
    if (callbackPending) return;
    applySessionState(event, session);
  });

  if (callbackPending) {
    void (async () => {
      let callbackErrorText = '';
      let recovered = null;
      try {
        const existing = await auth.getSession?.();
        let activeSession = existing?.data?.session || null;
        if (!activeSession) {
          const { data, error } = await auth.exchangeCodeForSession(callbackCode);
          if (error) throw error;
          activeSession = data?.session || (await auth.getSession?.())?.data?.session || null;
          if (data?.redirectType === 'recovery' || recoveryCallback) {
            recovered = activeSession?.user || null;
          }
        } else if (recoveryCallback) {
          recovered = activeSession.user;
        }
        currentSession = activeSession;
      } catch (error) {
        callbackErrorText = authMessage(
          error,
          t('Не удалось завершить вход. Ссылка могла истечь. Попробуй снова.', 'Could not finish sign-in. The link may have expired. Please try again.')
        );
      } finally {
        clearAuthCallbackUrl();
        callbackPending = false;
      }
      if (recovered && currentSession?.user?.id === recovered.id) {
        enterRecoveryMode(recovered);
        return;
      }
      applySessionState(currentSession ? 'SIGNED_IN' : 'SIGNED_OUT', currentSession);
      if (recoveryCallback && !currentSession && supportsEmailAuth) changeAuthMode('reset');
      if (callbackErrorText) {
        status.textContent = callbackErrorText;
        if (guestStatus) guestStatus.textContent = callbackErrorText;
      }
    })();
  } else if (callbackHasError) {
    clearAuthCallbackUrl();
  }

  if (supportsEmailAuth && emailForm) {
    changeAuthMode('login');
    for (const btn of authModeButtons) {
      btn.onclick = () => {
        if (!authBusy) changeAuthMode(btn.dataset.authMode);
      };
    }
    emailForm.onsubmit = async event => {
      event.preventDefault();
      if (authBusy || authPanel?.hidden) return;
      if (authMode === 'register' && !termsCheck?.checked) {
        if (emailStatus) emailStatus.textContent = t('Для регистрации прими условия использования.', 'Accept the terms to register.');
        termsCheck?.focus(); return;
      }
      const address = emailInput.value.trim();
      const credentials = { email: address, password: passwordInput.value };
      setAuthBusy(true);
      if (emailStatus) emailStatus.textContent = t('Подожди…', 'Please wait…');
      try {
        if (authMode === 'login') {
          const { error } = await auth.signInWithPassword(credentials);
          if (error) throw error;
          if (emailStatus) emailStatus.textContent = '';
        } else if (authMode === 'register') {
          const { data, error } = await auth.signUp({
            ...credentials,
            options: { emailRedirectTo: resolveAuthRedirect(false) },
          });
          if (error && !['user_already_exists', 'email_exists'].includes(error.code)) throw error;
          if (!data?.session) changeAuthMode('login');
          if (emailStatus) {
            emailStatus.textContent = data?.session
              ? ''
              : t(
                  'Если адрес подходит для регистрации, придёт письмо для подтверждения. Если аккаунт уже есть, войди привычным способом или восстанови пароль.',
                  'If this email can be registered, a confirmation email will arrive. If an account already exists, sign in or reset your password.'
                );
          }
        } else {
          // Password recovery must never mix with a pending room invitation.
          clearInviteState();
          const { error } = await auth.resetPasswordForEmail(address, {
            redirectTo: resolveAuthRedirect(true),
          });
          if (error && !['user_not_found', 'email_not_found'].includes(error.code)) throw error;
          if (emailStatus) {
            emailStatus.textContent = t(
              'Если для этого адреса доступно восстановление, придёт письмо. Открой его в том же браузере.',
              'If recovery is available for this email, a reset link will arrive. Open it in the same browser.'
            );
          }
        }
      } catch (error) {
        if (emailStatus) {
          emailStatus.textContent = authMessage(
            error,
            t('Не удалось завершить запрос. Попробуй ещё раз.', 'Could not complete the request. Please try again.')
          );
        }
      } finally {
        passwordInput.value = '';
        setAuthBusy(false);
      }
    };
  }

  if (recoveryForm && recoverySubmit && cancelRecoveryBtn) {
    recoveryForm.onsubmit = async event => {
      event.preventDefault();
      if (!recovering || currentSession?.user?.id !== recoveryUserId || recoveryBusy) return;
      const newPw = recoveryForm.elements.namedItem('password').value;
      const confirmPw = recoveryForm.elements.namedItem('confirmation').value;
      if (newPw !== confirmPw) {
        uiLabel(recoveryStatus, () => t('Пароли не совпадают.', 'Passwords do not match.'));
        return;
      }
      recoveryBusy = recoverySubmit.disabled = cancelRecoveryBtn.disabled = true;
      recoveryForm.setAttribute('aria-busy', 'true');
      uiLabel(recoveryStatus, () => t('Сохраняем пароль…', 'Saving password…'));
      try {
        const { error } = await auth.updateUser({ password: newPw });
        if (error) throw error;
        if (!recovering || currentSession?.user?.id !== recoveryUserId) return;
        recovering = false;
        recoveryUserId = null;
        clearInviteState();
        applySessionState('USER_UPDATED', currentSession);
        uiLabel(status, () => t('Пароль обновлён.', 'Password updated.'));
      } catch (error) {
        recoveryStatus.textContent = authMessage(
          error,
          t('Не удалось обновить пароль. Попробуй ещё раз.', 'Could not update password. Please try again.')
        );
      } finally {
        recoveryForm.reset();
        recoveryBusy = recoverySubmit.disabled = cancelRecoveryBtn.disabled = false;
        recoveryForm.setAttribute('aria-busy', 'false');
      }
    };

    cancelRecoveryBtn.onclick = async () => {
      if (cancelRecoveryBtn.disabled) return;
      cancelRecoveryBtn.disabled = true;
      clearInviteState();
      try {
        const { error } = await auth.signOut({ scope: 'local' });
        if (error) throw error;
        recovering = false;
        recoveryUserId = null;
        recoveryForm.reset();
        recoveryStatus.textContent = '';
        if (supportsEmailAuth) changeAuthMode('login');
      } catch {
        uiLabel(recoveryStatus, () => t('Не удалось выйти. Попробуй ещё раз.', 'Could not sign out. Please try again.'));
      } finally {
        cancelRecoveryBtn.disabled = false;
      }
    };
  }

  const beginOAuth = async () => {
    if (authBusy) return;
    signIn.disabled = true;
    try {
      const { error } = await auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: resolveAuthRedirect(false) },
      });
      if (error) throw error;
    } catch {
      const msg = t('Не удалось начать вход через Google.', 'Could not start Google sign-in.');
      status.textContent = msg;
      if (guestStatus) guestStatus.textContent = msg;
      signIn.disabled = false;
    }
  };

  const oauthLegal = document.getElementById('oauthLegal');
  signIn.onclick = () => {
    if (authBusy) return;
    if (document.querySelector('[data-demo-banner]')) return beginOAuth();
    if (!oauthLegal) return;
    oauthLegal.reset(); oauthLegal.hidden = false; oauthLegal.querySelector('[type=submit]')?.focus();
  };
  if (oauthLegal) {
    oauthLegal.onsubmit = event => {
      event.preventDefault();
      if (oauthLegal.hidden) return;
      oauthLegal.hidden = true; beginOAuth();
    };
    oauthLegal.querySelector('[data-oauth-cancel]').onclick = () => {
      oauthLegal.hidden = true; oauthLegal.reset(); signIn.focus();
    };
  }

  signOut.onclick = async () => {
    signOut.disabled = true;
    clearInviteState();
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      if (error) throw error;
    } catch {
      uiLabel(status, () => t('Не удалось выйти. Попробуй ещё раз.', 'Could not sign out. Please try again.'));
    } finally {
      signOut.disabled = false;
    }
  };
}

if (typeof document !== 'undefined') {
  initAccountPage();
}
