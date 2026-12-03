const endpoint = 'https://iekbkygmbhaogjlewnfk.supabase.co/functions/v1/site-posts';

export async function communityRequest(mode, { id, page, user, action } = {}) {
  const url = new URL(endpoint);
  url.searchParams.set('mode', mode);
  if (id) url.searchParams.set('id', id);
  if (page) url.searchParams.set('page', page);
  const headers = new Headers();
  if (user) headers.set('Authorization', 'Bearer ' + await user.getIdToken());
  if (action) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, {
    method: action ? 'POST' : 'GET', headers,
    body: action ? JSON.stringify(action) : undefined,
  });
  if (!response.ok) {
    throw new Error({
      400: 'Проверь имя и текст комментария.',
      401: 'Войди под учётной записью владельца.',
      404: 'Запись недоступна.',
      409: 'Этот комментарий уже проверен.',
      429: 'Слишком много комментариев. Попробуй через минуту.',
    }[response.status] || 'Не удалось выполнить запрос. Попробуй ещё раз.');
  }
  return response.json();
}
