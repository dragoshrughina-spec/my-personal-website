import { socialText as t, localizeNavigation } from './social-locale.js';

localizeNavigation(document);
const entry = document.querySelector('.account-entry');
let request = 0;
let userId;
const originalHref=entry.getAttribute('href');
let incomingDirect=null;
if(location.search.startsWith('?room=')){
  const {INVITE_RETURN_ROUTES,gameAccountHref}=await import('./auth-invite-return.js');
  const route=INVITE_RETURN_ROUTES.find(r=>r.path===location.pathname.split('/').at(-1));
  incomingDirect=route&&gameAccountHref(route.tag,location.search,location.hash);
  if(incomingDirect)entry.setAttribute('href',incomingDirect);
}

let currentBadge;
function show(state, format) {
  currentBadge = () => show(state, format);
  const label = format();
  entry.dataset.accountState = state;
  entry.textContent = label;
  entry.setAttribute('aria-busy', String(state === 'loading'));
  if (state === 'signed-in') entry.setAttribute('aria-label', t('Вход выполнен. Аккаунт ', 'Signed in. Account ') + label);
  else entry.removeAttribute('aria-label');
}

window.addEventListener('dsv:languagechange', () => currentBadge?.());
show('loading', () => t('Проверяем вход…', 'Checking sign-in…'));

try {
  const { client } = await import('./community-session.js');

  async function refreshProfile(id, revision) {
    try {
      const { data, error } = await client.from('community_profiles')
        .select('display_name,username,avatar').eq('user_id', id).maybeSingle();
      if (revision !== request) return;
      if (error) throw error;
      if (data?.display_name?.trim() && data?.username) {
        const badge = await client.rpc('profile_is_site_owner', { profile_id: id });
        if (revision !== request) return;
        show('signed-in', () => (badge.data === true ? t('👑 Владелец сайта ', '👑 Site owner ') : '') + (data.avatar || '🐾') + ' @' + data.username);
      } else {
        show('incomplete', () => t('Завершить регистрацию', 'Finish sign-up'));
      }
    } catch {
      if (revision === request) show('unavailable', () => t('Аккаунт', 'Account'));
    }
  }

  client.auth.onAuthStateChange((_event, session) => {
    const id = session?.user?.id ?? null;
    if (id === userId) return;
    if(incomingDirect)entry.setAttribute('href', id || userId ? originalHref : incomingDirect);
    userId = id;
    const revision = ++request;
    if (!id) {
      show('guest', () => t('Войти', 'Sign in'));
      return;
    }
    show('loading', () => t('Проверяем профиль…', 'Checking profile…'));
    // Supabase locks its auth client while notifying listeners.
    setTimeout(() => {
      if (revision === request) void refreshProfile(id, revision);
    }, 0);
  });

  document.addEventListener('community-profile-saved', () => {
    if (userId) void refreshProfile(userId, ++request);
  });
} catch {
  show('unavailable', () => t('Аккаунт', 'Account'));
}
