import { client } from './community-session.js';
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
  loadPendingInvite,
  parseAccountInvite,
  savePendingInvite,
  scrubInviteParamsFromUrl,
} from './auth-invite-return.js';

const returnTo = new URL('account.html', location.href).href;
const inviteStorage = (() => { try { return window.sessionStorage; } catch { return null; } })();
const { auth } = client;
const status = document.getElementById('accountStatus');
const profileForm = document.getElementById('communityProfile');
const profileStatus = document.getElementById('profileStatus');
const profileSubmit = profileForm.querySelector('button[type="submit"]');
const nickname = profileForm.elements.namedItem('displayName');
const username = profileForm.elements.namedItem('username');
const avatar = profileForm.elements.namedItem('avatar');
const renderAvatar = connectAvatarPicker(nickname, avatar);
let profileUser;
let accessRequest = 0;
let loadedProfile = false;
let existingProfile = false;

function readProfile(id) {
  return client.from('community_profiles')
    .select('display_name,username,avatar').eq('user_id', id).maybeSingle();
}

function fillProfile(data) {
  nickname.value = data?.display_name || '';
  username.value = data?.username || '';
  avatar.value = data?.avatar || '🐾';
  renderAvatar();
  existingProfile = Boolean(data);
}

async function loadProfile(request, user) {
  document.getElementById('ownerBadge').hidden = true;
  profileStatus.textContent = 'Загрузка профиля…';
  try {
    const { data, error } = await readProfile(user.id);
    if (request !== accessRequest) return;
    if (error) throw error;
    fillProfile(data);
    void client.rpc('profile_is_site_owner', {profile_id:user.id}).then(({data: linked}) => {
      if (request === accessRequest) document.getElementById('ownerBadge').hidden = linked !== true;
    });
    loadedProfile = true;
    profileSubmit.disabled = false;
    profileStatus.textContent = '';
  } catch {
    if (request === accessRequest) profileStatus.textContent = 'Не удалось загрузить профиль.';
  }
}

profileForm.onsubmit = async event => {
  event.preventDefault();
  if (!loadedProfile || !profileUser || profileSubmit.disabled) return;
  const request = accessRequest;
  const id = profileUser.id;
  const values = { display_name: nickname.value.trim(), username: username.value.trim().toLowerCase(), avatar: avatar.value };
  if (!values.display_name) {
    profileStatus.textContent = 'Введи никнейм.';
    return;
  }
  if (!/^[a-z0-9_]{3,24}$/.test(values.username)) {
    profileStatus.textContent = 'Для @username нужны 3–24 латинские буквы, цифры или подчёркивания.';
    return;
  }
  if (values.username === 'dragos') {
    profileStatus.textContent = 'Это имя пользователя зарезервировано.';
    return;
  }
  if (!isProfileAvatar(values.avatar)) {
    profileStatus.textContent = 'Выбери эмодзи из списка.';
    return;
  }
  profileSubmit.disabled = true;
  profileStatus.textContent = 'Сохранение…';
  try {
    const table = client.from('community_profiles');
    const operation = existingProfile ? table.update(values).eq('user_id', id)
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
          profileStatus.textContent = 'Профиль уже сохранён в другой вкладке. Загружена сохранённая версия.';
          return;
        }
      }
      profileStatus.textContent = 'Это имя пользователя уже занято.';
      return;
    }
    if (error || !data) throw error || new Error();
    existingProfile = true;
    nickname.value = values.display_name;
    username.value = data.username;
    renderAvatar();
    document.dispatchEvent(new Event('community-profile-saved'));
    profileStatus.textContent = 'Профиль сохранён.';
  } catch {
    if (request === accessRequest) profileStatus.textContent = 'Не удалось сохранить профиль.';
  } finally {
    if (request === accessRequest) profileSubmit.disabled = false;
  }
};
const access = document.getElementById('accountAccess');
const supportPanel = document.getElementById('accountSupport');
const supportStatus = document.getElementById('supportRequestsStatus');
const supportList = document.getElementById('supportRequestsList');
const google = document.getElementById('googleSignIn');
const signOut = document.getElementById('accountSignOut');
const authPanel = document.getElementById('accountAuth');
const emailForm = document.getElementById('emailAuth');
const emailStatus = document.getElementById('emailAuthStatus');
const email = emailForm.elements.namedItem('email');
const password = emailForm.elements.namedItem('password');
const emailSubmit = emailForm.querySelector('[type="submit"]');
const modes = document.querySelectorAll('[data-auth-mode]');
const recoveryForm = document.getElementById('newPassword');
const recoveryStatus = document.getElementById('recoveryStatus');
const recoverySubmit = recoveryForm.querySelector('[type="submit"]');
const cancelRecovery = document.getElementById('cancelRecovery');
const recoveryUrl = new URL(returnTo);
recoveryUrl.searchParams.set('flow', 'recovery');

const initialUrl = new URL(location.href);
const fragment = new URLSearchParams(initialUrl.hash.slice(1));
const recoveryCallback = initialUrl.searchParams.get('flow') === 'recovery' || fragment.get('type') === 'recovery';
const callbackFailed = ['error', 'error_code', 'error_description'].some(key =>
  initialUrl.searchParams.has(key) || fragment.has(key)
);
const callbackCode = initialUrl.searchParams.get('code');
const callbackPresent = recoveryCallback || callbackFailed || initialUrl.searchParams.has('code')
  || fragment.has('access_token') || fragment.has('refresh_token');
const expired = 'Ссылка истекла, уже использована или открыта в другом браузере. Запроси новую и открой её в том же браузере.';
const registrationSent = 'Если адрес подходит для регистрации, придёт письмо для подтверждения. Если аккаунт уже есть, войди привычным способом или восстанови пароль.';
const resetSent = 'Если для этого адреса доступно восстановление, придёт письмо. Открой его в том же браузере, где запросил восстановление.';

const inviteNotice = document.getElementById('authInviteNotice');
const inviteCard = document.getElementById('authInviteConfirm');
const inviteHeading = document.getElementById('authInviteHeading');
const inviteGamePill = document.getElementById('authInviteGamePill');
const inviteMeta = document.getElementById('authInviteMeta');
const inviteCopy = document.getElementById('authInviteCopy');
const inviteContinueBtn = document.getElementById('authInviteContinue');
const inviteCancelBtn = document.getElementById('authInviteCancel');

let mode = 'login';
let busy = false;
let recovering = false;
let recoveryUserId;
let callbackPending = callbackPresent;
let currentSession;
let recoveryBusy = false;
let pendingInvite = null;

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
          'Войди в аккаунт ниже, чтобы перейти к подтверждению входа в эту комнату.',
          'Sign in below to confirm joining this exact room.'
        );
  }
  if (inviteContinueBtn) {
    inviteContinueBtn.textContent = t('Перейти в комнату', 'Continue to room');
    inviteContinueBtn.hidden = !signedIn;
  }
  if (inviteCancelBtn) {
    inviteCancelBtn.textContent = t('Отменить приглашение', 'Cancel invitation');
  }
  inviteCard.hidden = false;
}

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

function changeMode(next) {
  mode = next;
  const [heading, action] = {
    login: ['Вход по почте', 'Войти'],
    register: ['Регистрация по почте', 'Зарегистрироваться'],
    reset: ['Восстановление пароля', 'Отправить письмо']
  }[mode];
  document.getElementById('authHeading').textContent = heading;
  emailSubmit.textContent = action;
  const needsPassword = mode !== 'reset';
  document.getElementById('emailPasswordLabel').hidden = !needsPassword;
  password.disabled = !needsPassword;
  password.required = needsPassword;
  password.autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  password.minLength = mode === 'register' ? 8 : 0;
  password.value = '';
  for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.authMode === mode));
  emailStatus.textContent = '';
}

function setBusy(value) {
  busy = value;
  emailSubmit.disabled = value;
  email.readOnly = value;
  password.readOnly = value;
  google.disabled = value;
  for (const button of modes) button.disabled = value;
  emailForm.setAttribute('aria-busy', String(value));
}

function authMessage(error, fallback) {
  if (error?.status === 429 || error?.code?.startsWith('over_')) return 'Слишком много попыток. Подожди немного и попробуй снова.';
  if (error?.code === 'email_not_confirmed') return 'Сначала подтверди почту по ссылке из письма.';
  if (error?.code === 'invalid_credentials') return 'Неверная почта или пароль. Если входил через Google, используй кнопку Google.';
  if (error?.code === 'weak_password') return 'Пароль не соответствует требованиям. Попробуй более длинный и уникальный пароль.';
  if (error?.code === 'same_password') return 'Выбери пароль, который отличается от текущего.';
  if (['otp_expired', 'flow_state_expired', 'flow_state_not_found', 'pkce_verifier_not_found', 'session_not_found', 'bad_jwt'].includes(error?.code)) return expired;
  if (error?.name === 'AuthRetryableFetchError' || error instanceof TypeError) return 'Не удалось связаться с сервером. Проверь интернет и попробуй снова.';
  return fallback;
}

function clearCallback() {
  const url = new URL(location.href);
  for (const key of ['code', 'flow', 'sb_flow_id', 'error', 'error_code', 'error_description']) url.searchParams.delete(key);
  url.hash = '';
  history.replaceState(history.state, '', url.pathname + url.search);
}

async function showAccess(request) {
  try {
    const { data, error } = await client.rpc('community_account_can_participate');
    if (request !== accessRequest) return;
    if (error) throw error;
    access.textContent = data
      ? 'Аккаунт допущен к участию. Права для каждого чата проверяются отдельно.'
      : 'Для участия в чатах можно запросить ручное одобрение у владельца. SMS пока недоступны.';
  } catch {
    if (request === accessRequest) access.textContent = 'Не удалось проверить статус аккаунта.';
  }
}

function renderSession(session) {
  const user = session?.user;
  const previousId = profileUser?.id;
  authPanel.hidden = Boolean(user);
  recoveryForm.hidden = true;
  signOut.hidden = !user;
  status.textContent = user ? 'Вход выполнен. ' + (user.email || '') : '';
  if (!user) {
    if (previousId) {
      clearInviteState();
    } else {
      const current = loadPendingInvite(inviteStorage);
      if (current.ok && current.invite.boundUserId !== null) {
        clearInviteState();
      }
    }
  } else {
    const bound = bindPendingInviteToUser(inviteStorage, user.id);
    if (!bound.ok && (bound.reason === 'EXPIRED' || bound.reason === 'ACCOUNT_MISMATCH')) {
      clearInviteState(inviteNoticeText(bound.reason));
    }
  }
  if (user && previousId === user.id) {
    renderInviteCard();
    return;
  }
  const request = ++accessRequest;
  profileUser = user;
  loadedProfile = false;
  fillProfile(null);
  profileStatus.textContent = '';
  profileForm.hidden = !user;
  supportPanel.hidden = !user;
  profileSubmit.disabled = true;
  access.hidden = !user;
  access.textContent = '';
  renderInviteCard();
  if (user) setTimeout(() => {
    if (request !== accessRequest) return;
    showAccess(request);
    loadProfile(request, user);
    loadSupportRequests(request);
  }, 0);
}

const supportNames = { 'profile.read': 'Чтение имени, username и эмодзи', 'profile.update': 'Изменение имени и эмодзи' };

async function loadSupportRequests(request) {
  supportList.replaceChildren();
  supportStatus.textContent = 'Загрузка запросов…';
  try {
    const { data, error } = await client.rpc('community_my_support_requests');
    if (request !== accessRequest) return;
    if (error) throw error;
    const requests = Array.isArray(data) ? data : [];
    supportStatus.textContent = requests.length ? '' : 'Активных запросов нет.';
    for (const item of requests) {
      const row = document.createElement('li');
      const details = document.createElement('p');
      details.textContent = (item.scopes || []).map(scope => supportNames[scope] || 'Ограниченное право').join(' · ') +
        ' · ' + (item.status === 'approved' ? 'разрешение активно до ' + new Date(item.active_until).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
          : item.status === 'expired' ? 'срок запроса истёк' : 'ожидает решения');
      row.append(details);
      const act = async (rpc, args, message) => {
        const buttons = row.querySelectorAll('button'); buttons.forEach(button => button.disabled = true);
        try {
          const { data: changed, error: updateError } = await client.rpc(rpc, args);
          if (updateError) throw updateError;
          if (!changed) throw new Error('Запрос уже недоступен или его срок истёк.');
          await loadSupportRequests(request);
          supportStatus.textContent = message;
        } catch (error) {
          if (request === accessRequest) supportStatus.textContent = error.message || 'Не удалось обновить разрешение.';
          buttons.forEach(button => button.disabled = false);
        }
      };
      if (item.status === 'pending') {
        const accept = document.createElement('button'); accept.type = 'button'; accept.className = 'again'; accept.textContent = 'Разрешить на 30 минут';
        accept.onclick = () => { if (confirm('Разрешить владельцу только указанные действия на 30 минут?')) void act('community_respond_support_request', { p_request_id: item.id, p_decision: 'approve' }, 'Ограниченное разрешение выдано.'); };
        const deny = document.createElement('button'); deny.type = 'button'; deny.className = 'again'; deny.textContent = 'Отклонить';
        deny.onclick = () => void act('community_respond_support_request', { p_request_id: item.id, p_decision: 'deny' }, 'Запрос отклонён.');
        row.append(accept, deny);
      } else if (item.status === 'approved') {
        const revoke = document.createElement('button'); revoke.type = 'button'; revoke.className = 'again'; revoke.textContent = 'Отозвать сейчас';
        revoke.onclick = () => { if (confirm('Немедленно отозвать доступ поддержки?')) void act('community_revoke_support_request', { p_request_id: item.id }, 'Доступ поддержки отозван.'); };
        row.append(revoke);
      }
      supportList.append(row);
    }
  } catch {
    if (request === accessRequest) supportStatus.textContent = 'Не удалось загрузить запросы поддержки.';
  }
}

auth.onAuthStateChange((_event, session) => {
  currentSession = session;
  // INITIAL_SESSION and PASSWORD_RECOVERY may arrive during the exchange.
  if (callbackPending) return;
  if (recovering && session?.user.id === recoveryUserId) return;
  recovering = false;
  recoveryUserId = undefined;
  renderSession(session);
});

async function finishCallback() {
  const failedLink = recoveryCallback
    ? expired
    : 'Не удалось завершить вход или подтвердить почту. Ссылка могла истечь или уже быть использована. Попробуй снова в том же браузере.';
  let message = failedLink;
  let recoveredUser;
  try {
    if (callbackCode && !callbackFailed) {
      const { data, error } = await auth.exchangeCodeForSession(callbackCode);
      if (error) throw error;
      if (data?.session?.user) {
        const { data: active, error: sessionError } = await auth.getSession();
        if (sessionError) throw sessionError;
        currentSession = active?.session;
        if (data.redirectType === 'recovery') {
          recoveredUser = data.session.user;
        } else if (!recoveryCallback) {
          message = '';
        }
      }
    }
  } catch (error) {
    message = authMessage(error, failedLink);
  } finally {
    // The SDK may also read PKCE parameters from the current URL.
    clearCallback();
    callbackPending = false;
  }

  if (recoveredUser && currentSession?.user.id === recoveredUser.id) {
    recovering = true;
    recoveryUserId = recoveredUser.id;
    clearInviteState();
    status.textContent = 'Задай новый пароль для аккаунта.';
    recoveryForm.hidden = false;
    return;
  }
  renderSession(currentSession);
  if (recoveryCallback && !currentSession) changeMode('reset');
  if (message) status.textContent = message;
}

if (callbackPresent) void finishCallback();

for (const button of modes) button.onclick = () => { if (!busy) changeMode(button.dataset.authMode); };

emailForm.onsubmit = async event => {
  event.preventDefault();
  if (busy || authPanel.hidden) return;
  const address = email.value.trim();
  const credentials = { email: address, password: password.value };
  setBusy(true);
  emailStatus.textContent = 'Подожди…';
  try {
    if (mode === 'login') {
      const { error } = await auth.signInWithPassword(credentials);
      if (error) throw error;
      emailStatus.textContent = '';
    } else if (mode === 'register') {
      const { data, error } = await auth.signUp({
        ...credentials, options: { emailRedirectTo: returnTo }
      });
      if (error && !['user_already_exists', 'email_exists'].includes(error.code)) throw error;
      if (!data?.session) changeMode('login');
      emailStatus.textContent = data?.session ? '' : registrationSent;
    } else {
      clearInviteState();
      const { error } = await auth.resetPasswordForEmail(address, { redirectTo: recoveryUrl.href });
      if (error && !['user_not_found', 'email_not_found'].includes(error.code)) throw error;
      emailStatus.textContent = resetSent;
    }
  } catch (error) {
    emailStatus.textContent = authMessage(error, 'Не удалось завершить запрос. Попробуй ещё раз.');
  } finally {
    password.value = '';
    setBusy(false);
  }
};

recoveryForm.onsubmit = async event => {
  event.preventDefault();
  if (!recovering || currentSession?.user.id !== recoveryUserId || recoveryBusy) return;
  const newPassword = recoveryForm.elements.namedItem('password').value;
  if (newPassword !== recoveryForm.elements.namedItem('confirmation').value) {
    recoveryStatus.textContent = 'Пароли не совпадают.';
    return;
  }
  recoveryBusy = recoverySubmit.disabled = cancelRecovery.disabled = true;
  recoveryForm.setAttribute('aria-busy', 'true');
  recoveryStatus.textContent = 'Сохраняем пароль…';
  try {
    const { error } = await auth.updateUser({ password: newPassword });
    if (error) throw error;
    if (!recovering || currentSession?.user.id !== recoveryUserId) return;
    recovering = false;
    recoveryUserId = undefined;
    clearInviteState();
    renderSession(currentSession);
    status.textContent = 'Пароль обновлён.';
  } catch (error) {
    recoveryStatus.textContent = authMessage(error, 'Не удалось обновить пароль. Попробуй ещё раз.');
  } finally {
    recoveryForm.reset();
    recoveryBusy = recoverySubmit.disabled = cancelRecovery.disabled = false;
    recoveryForm.setAttribute('aria-busy', 'false');
  }
};

google.onclick = async () => {
  if (busy) return;
  setBusy(true);
  emailStatus.textContent = 'Открываем Google…';
  try {
    const { error } = await auth.signInWithOAuth({
      provider: 'google', options: { redirectTo: returnTo }
    });
    if (error) throw error;
  } catch (error) {
    emailStatus.textContent = authMessage(error, 'Не удалось начать вход через Google.');
    setBusy(false);
  }
};

async function endSession() {
  if (signOut.disabled || cancelRecovery.disabled) return;
  signOut.disabled = cancelRecovery.disabled = true;
  clearInviteState();
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (error) throw error;
    recoveryForm.reset();
    recoveryStatus.textContent = '';
    changeMode('login');
  } catch {
    (recovering ? recoveryStatus : status).textContent = 'Не удалось выйти. Попробуй ещё раз.';
  } finally {
    signOut.disabled = cancelRecovery.disabled = false;
  }
}

signOut.onclick = endSession;
cancelRecovery.onclick = endSession;
