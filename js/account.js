import { client } from './community-session.js?v=account-pkce-3';

const returnTo = 'https://dragosvsegda.online/account.html';
const { auth } = client;
const status = document.getElementById('accountStatus');
const profileForm = document.getElementById('communityProfile');
const profileStatus = document.getElementById('profileStatus');
const profileSubmit = profileForm.querySelector('button');
const nickname = profileForm.elements.namedItem('displayName');
const username = profileForm.elements.namedItem('username');
const avatar = profileForm.elements.namedItem('avatar');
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
  existingProfile = Boolean(data);
}

async function loadProfile(request, user) {
  profileStatus.textContent = 'Загрузка профиля…';
  try {
    const { data, error } = await readProfile(user.id);
    if (request !== accessRequest) return;
    if (error) throw error;
    fillProfile(data);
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
    profileStatus.textContent = 'Профиль сохранён.';
  } catch {
    if (request === accessRequest) profileStatus.textContent = 'Не удалось сохранить профиль.';
  } finally {
    if (request === accessRequest) profileSubmit.disabled = false;
  }
};
const access = document.getElementById('accountAccess');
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

let mode = 'login';
let busy = false;
let recovering = false;
let recoveryUserId;
let callbackPending = callbackPresent;
let currentSession;
let recoveryBusy = false;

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
  if (user && previousId === user.id) return;
  const request = ++accessRequest;
  profileUser = user;
  loadedProfile = false;
  fillProfile(null);
  profileStatus.textContent = '';
  profileForm.hidden = !user;
  profileSubmit.disabled = true;
  access.hidden = !user;
  access.textContent = '';
  if (user) setTimeout(() => {
    if (request !== accessRequest) return;
    showAccess(request);
    loadProfile(request, user);
  }, 0);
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
