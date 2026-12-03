import { client } from './community-session.js';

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
let loadedProfile = false;
let existingProfile = false;

async function loadProfile(request, user) {
  profileStatus.textContent = 'Загрузка профиля…';
  try {
    const { data, error } = await client.from('community_profiles')
      .select('display_name,username,avatar').eq('user_id', user.id).maybeSingle();
    if (request !== accessRequest) return;
    if (error) throw error;
    nickname.value = data?.display_name || '';
    username.value = data?.username || '';
    avatar.value = data?.avatar || '🐾';
    existingProfile = Boolean(data);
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
  if (!values.display_name || !/^[a-z0-9_]{3,24}$/.test(values.username)) {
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
    if (error?.code === '23505') { profileStatus.textContent = 'Это имя пользователя уже занято.'; return; }
    if (error || !data) throw error || new Error();
    existingProfile = true;
    username.value = data.username;
    profileStatus.textContent = 'Профиль сохранён.';
  } catch {
    if (request === accessRequest) profileStatus.textContent = 'Не удалось сохранить профиль.';
  } finally {
    if (request === accessRequest) profileSubmit.disabled = false;
  }
};
const access = document.getElementById('accountAccess');
const signIn = document.getElementById('googleSignIn');
const signOut = document.getElementById('accountSignOut');
const params = new URL(location.href).searchParams;
const callbackFailed = params.has('error') || params.has('error_description');

let accessRequest = 0;

async function showAccess(request) {
  try {
    const { data, error } = await client.rpc('community_account_can_participate');
    if (request !== accessRequest) return;
    if (error) throw error;
    access.textContent = data
      ? 'Аккаунт подтверждён.'
      : 'Для участия в чатах потребуется подтверждение номера. Отправка кодов пока недоступна.';
  } catch {
    if (request === accessRequest) access.textContent = 'Не удалось проверить статус аккаунта.';
  }
}

auth.onAuthStateChange((_event, session) => {
  const request = ++accessRequest;
  profileUser = session?.user;
  loadedProfile = false;
  profileForm.hidden = !session;
  profileSubmit.disabled = true;
  access.hidden = !session;
  access.textContent = '';
  signIn.hidden = Boolean(session);
  signOut.hidden = !session;
  status.textContent = session
    ? 'Вход выполнен. ' + (session.user.email || '')
    : callbackFailed ? 'Не удалось завершить вход через Google. Попробуй ещё раз.' : '';
  if (session) setTimeout(() => { showAccess(request); loadProfile(request, session.user); }, 0);
});

signIn.onclick = async () => {
  signIn.disabled = true;
  try {
    const { error } = await auth.signInWithOAuth({
      provider: 'google', options: { redirectTo: returnTo }
    });
    if (error) throw error;
  } catch {
    status.textContent = 'Не удалось начать вход через Google.';
    signIn.disabled = false;
  }
};

signOut.onclick = async () => {
  signOut.disabled = true;
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (error) throw error;
  } catch {
    status.textContent = 'Не удалось выйти. Попробуй ещё раз.';
  } finally {
    signOut.disabled = false;
  }
};
