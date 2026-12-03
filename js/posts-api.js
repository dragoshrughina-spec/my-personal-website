const endpoint = 'https://iekbkygmbhaogjlewnfk.supabase.co/functions/v1/site-posts';

export async function requestPosts({ page = 0, archive = false, user, action } = {}) {
  const url = new URL(endpoint);
  const headers = new Headers();
  if (user) {
    headers.set('Authorization', 'Bearer ' + await user.getIdToken());
    url.searchParams.set('mode', 'editor');
  } else {
    url.searchParams.set('page', page);
    if (archive) url.searchParams.set('mode', 'archive');
  }
  if (action) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, {
    method: action ? 'POST' : 'GET',
    headers,
    body: action ? JSON.stringify(action) : undefined
  });
  if (!response.ok) throw new Error(response.status === 401
    ? 'Войди снова под учётной записью владельца.'
    : 'Не удалось связаться с сервисом постов.');
  return response.json();
}
