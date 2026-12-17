import { sendCommand } from './admin-transport.js';
export const endpoint = 'https://iekbkygmbhaogjlewnfk.supabase.co/functions/v1/site-posts';

export async function communityRequest(mode, { id, page, user, action, params, profileSession } = {}) {
  const url = new URL(endpoint);
  url.searchParams.set('mode', mode);
  if (id) url.searchParams.set('id', id);
  if (page) url.searchParams.set('page', page);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  const headers = new Headers();
  if (user) headers.set('Authorization', 'Bearer ' + (typeof user.getIdToken === 'function' ? await user.getIdToken() : user.access_token));
  if (mode === 'owner-profile' && profileSession) headers.set('X-Profile-Token', profileSession.access_token);
  if (action) headers.set('Content-Type', 'application/json');
  const response = await (action && user && !['comments','owner-profile','pixel-admin'].includes(mode) ? sendCommand : fetch)(url, {
    method: action ? 'POST' : 'GET', headers,
    body: action ? JSON.stringify(action) : undefined,
  });
  if (!response.ok) {
    throw new Error({
      400: 'Проверь введённые данные.',
      401: 'Для действия требуется авторизация с нужными правами.',
      404: 'Запись недоступна.',
      409: 'Состояние записи изменилось. Обнови список.',
      429: 'Слишком много комментариев. Попробуй через минуту.',
    }[response.status] || 'Не удалось выполнить запрос. Попробуй ещё раз.');
  }
  return response.json();
}
