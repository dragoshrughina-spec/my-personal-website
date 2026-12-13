const entry = document.querySelector('.account-entry');
let request = 0;
let userId;

function show(state, label) {
  entry.dataset.accountState = state;
  entry.textContent = label;
  entry.setAttribute('aria-busy', String(state === 'loading'));
  if (state === 'signed-in') entry.setAttribute('aria-label', 'Вход выполнен. Аккаунт ' + label);
  else entry.removeAttribute('aria-label');
}

show('loading', 'Проверяем вход…');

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
        show('signed-in', (badge.data === true ? '👑 Владелец сайта ' : '') + (data.avatar || '🐾') + ' @' + data.username);
      } else {
        show('incomplete', 'Завершить регистрацию');
      }
    } catch {
      if (revision === request) show('unavailable', 'Аккаунт');
    }
  }

  client.auth.onAuthStateChange((_event, session) => {
    const id = session?.user?.id ?? null;
    if (id === userId) return;
    userId = id;
    const revision = ++request;
    if (!id) {
      show('guest', 'Войти');
      return;
    }
    show('loading', 'Проверяем профиль…');
    // Supabase locks its auth client while notifying listeners.
    setTimeout(() => {
      if (revision === request) void refreshProfile(id, revision);
    }, 0);
  });

  document.addEventListener('community-profile-saved', () => {
    if (userId) void refreshProfile(userId, ++request);
  });
} catch {
  show('unavailable', 'Аккаунт');
}
