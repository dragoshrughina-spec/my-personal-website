import { createUsernameCheck, normalizeUsername, usernameProblem } from './username-availability.js';
import { client } from './community-session.js';
import { connectAvatarPicker, isProfileAvatar } from './avatar-picker.js';
import { socialText as t } from './social-locale.js';

export function deriveVerificationFlags({ user = null, isOwner = false, canChat = false } = {}) {
  return {
    isOwner: isOwner === true,
    emailConfirmed: typeof user?.email_confirmed_at === 'string' &&
      /^\d{4}-\d{2}-\d{2}T/.test(user.email_confirmed_at) && Number.isFinite(Date.parse(user.email_confirmed_at)),
    chatVerified: canChat === true,
  };
}

const returnTo = 'https://dragosvsegda.online/account.html';

function localizeAccountContent(root) {
  if (!root || t('ru', 'en') !== 'en') return;
  document.documentElement.lang = 'en';
  document.title = 'My Profile — DRAGOSVSEGDA';
  for (const node of root.querySelectorAll('[data-en]')) {
    node.textContent = node.dataset.en;
  }
  for (const node of root.querySelectorAll('[data-en-aria-label]')) {
    node.setAttribute('aria-label', node.dataset.enAriaLabel);
  }
  const googleBtn = document.getElementById('googleSignIn');
  if (googleBtn) {
    googleBtn.textContent = document.querySelector('[data-demo-banner]') ? 'Sign in to Demo' : 'Sign in with Google';
  }
}

function initAccountPage() {
  const main = document.getElementById('account');
  const profileForm = document.getElementById('communityProfile');
  if (!main || !profileForm || !client?.auth) return;

  localizeAccountContent(main);

  const { auth } = client;
  const status = document.getElementById('accountStatus');
  const guestCard = document.getElementById('guestAccountCard');
  const guestStatus = document.getElementById('guestStatus');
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
    profileStatus.textContent = t('Загрузка профиля…', 'Loading profile…');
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
        profileStatus.textContent = t('Не удалось загрузить профиль.', 'Could not load profile.');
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
      profileStatus.textContent = t('Введи никнейм.', 'Enter a display name.');
      return;
    }
    const problem = usernameProblem(values.username);
    if (problem) {
      profileStatus.textContent = localizeUsernameMessage(problem);
      return;
    }
    if (!isProfileAvatar(values.avatar)) {
      profileStatus.textContent = t('Выбери эмодзи из списка.', 'Choose an emoji from the list.');
      return;
    }
    profileSubmit.disabled = true;
    availability.reset();
    profileStatus.textContent = t('Сохранение…', 'Saving…');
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
            profileStatus.textContent = t(
              'Профиль уже сохранён в другой вкладке. Загружена сохранённая версия.',
              'Profile was already saved in another tab. Loaded the saved version.'
            );
            return;
          }
        }
        profileStatus.textContent = t('Это имя пользователя уже занято.', 'That username is already taken.');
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
      profileStatus.textContent = t('Профиль сохранён.', 'Profile saved.');
    } catch {
      if (request === accessRequest) {
        profileStatus.textContent = t('Не удалось сохранить профиль.', 'Could not save profile.');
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
      access.textContent = canChatFlag
        ? t('Доступ к чатам открыт (проверяется сервером).', 'Chat access is enabled (server-verified).')
        : t('Для участия в чатах потребуется одобрение или подтверждение. SMS пока недоступны.',
            'Chat participation requires approval or verification. SMS is not available yet.');
    } catch {
      if (request === accessRequest) {
        access.textContent = t('Не удалось проверить статус доступа к чатам.', 'Could not verify chat access status.');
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
    supportStatus.textContent = t('Загрузка запросов…', 'Loading requests…');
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
        supportStatus.textContent = t('Не удалось загрузить запросы поддержки.', 'Could not load support requests.');
      }
    }
  }

  auth.onAuthStateChange((_event, session) => {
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
    if (guestCard) guestCard.hidden = Boolean(session);
    if (hero) hero.hidden = !session;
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
      status.textContent = t('Вход выполнен.', 'Signed in.') + emailPart;
      if (guestStatus) guestStatus.textContent = '';
      syncHeroCard();
      setTimeout(() => {
        if (request !== accessRequest) return;
        showAccess(request);
        loadProfile(request, session.user);
        void loadSupportRequests(request);
      }, 0);
    } else {
      const failText = callbackFailed
        ? t('Не удалось завершить вход через Google. Попробуй ещё раз.', 'Could not finish Google sign-in. Please try again.')
        : '';
      status.textContent = failText;
      if (guestStatus) guestStatus.textContent = failText;
      syncHeroCard();
    }
  });

  signIn.onclick = async () => {
    signIn.disabled = true;
    try {
      const { error } = await auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: returnTo },
      });
      if (error) throw error;
    } catch {
      const msg = t('Не удалось начать вход через Google.', 'Could not start Google sign-in.');
      status.textContent = msg;
      if (guestStatus) guestStatus.textContent = msg;
      signIn.disabled = false;
    }
  };

  signOut.onclick = async () => {
    signOut.disabled = true;
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      if (error) throw error;
    } catch {
      status.textContent = t('Не удалось выйти. Попробуй ещё раз.', 'Could not sign out. Please try again.');
    } finally {
      signOut.disabled = false;
    }
  };
}

if (typeof document !== 'undefined') {
  initAccountPage();
}
