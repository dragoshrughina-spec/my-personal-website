import { createUsernameCheck, normalizeUsername, usernameProblem } from './username-availability.js';
import { client } from './community-session.js';

import { connectAvatarPicker, isProfileAvatar } from './avatar-picker.js';

const returnTo = 'https://dragosvsegda.online/account.html';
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
let currentUsername = '';
const usernameStatus = document.getElementById('usernameStatus');
const availability = createUsernameCheck(
  candidate => client.rpc('available_community_username', { candidate }),
  (state, message) => {
    usernameStatus.dataset.state = state;
    usernameStatus.textContent = message;
  }
);
username.addEventListener('input', () => availability.input(username.value, currentUsername));

function readProfile(id) {
  return client.from('community_profiles')
    .select('display_name,username,avatar').eq('user_id', id).maybeSingle();
}

function fillProfile(data) {
  nickname.value = data?.display_name || '';
  availability.reset();
  currentUsername = data?.username || '';
  username.value = currentUsername;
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
  const values = { display_name: nickname.value.trim(), username: normalizeUsername(username.value), avatar: avatar.value };
  if (!values.display_name) {
    profileStatus.textContent = 'Введи никнейм.';
    return;
  }
  const problem = usernameProblem(values.username);
  if (problem) {
    profileStatus.textContent = problem;
    return;
  }
  if (!isProfileAvatar(values.avatar)) {
    profileStatus.textContent = 'Выбери эмодзи из списка.';
    return;
  }
  profileSubmit.disabled = true;
  availability.reset();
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
    currentUsername = data.username;
    username.value = currentUsername;
    renderAvatar();
    document.dispatchEvent(new Event('community-profile-saved'));
    location.assign(new URL('index.html', location.href));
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

const supportPanel = document.getElementById('accountSupport');
const supportStatus = document.getElementById('supportRequestsStatus');
const supportList = document.getElementById('supportRequestsList');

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
  const request = ++accessRequest;
  availability.reset();
  currentUsername = '';
  profileUser = session?.user;
  loadedProfile = false;
  profileForm.hidden = !session;
  supportPanel.hidden = !session;
  supportList.replaceChildren();
  profileSubmit.disabled = true;
  access.hidden = !session;
  access.textContent = '';
  signIn.hidden = Boolean(session);
  signOut.hidden = !session;
  status.textContent = session
    ? 'Вход выполнен. ' + (session.user.email || '')
    : callbackFailed ? 'Не удалось завершить вход через Google. Попробуй ещё раз.' : '';
  if (session) setTimeout(() => { showAccess(request); loadProfile(request, session.user); void loadSupportRequests(request); }, 0);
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
