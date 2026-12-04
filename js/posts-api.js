import { sendCommand } from './admin-transport.js';
const endpoint = 'https://iekbkygmbhaogjlewnfk.supabase.co/functions/v1/site-posts';

export async function requestPosts({ page = 0, user, action } = {}) {
  const url = new URL(endpoint);
  const headers = new Headers();
  if (user) {
    headers.set('Authorization', 'Bearer ' + await user.getIdToken());
    url.searchParams.set('mode', 'editor');
  } else {
    url.searchParams.set('page', page);
  }
  if (action) headers.set('Content-Type', 'application/json');
  const response = await (action ? sendCommand : fetch)(url, {
    method: action ? 'POST' : 'GET',
    headers,
    body: action ? JSON.stringify(action) : undefined
  });
  if (!response.ok) throw new Error(response.status === 401
    ? 'Войди снова под учётной записью владельца.'
    : 'Не удалось связаться с сервисом постов.');
  return response.json();
}

export function photoUrl(id, position, editor = false) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ mode: editor ? 'editor-photo' : 'photo', id, position });
  return url;
}

export async function attachPostPhoto(user, id, photo, alt) {
  const url = new URL(endpoint);
  url.searchParams.set('mode', 'upload-photo');
  const form = new FormData();
  form.set('id', id);
  form.set('photo', photo);
  form.set('alt', alt);
  const response = await sendCommand(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await user.getIdToken() },
    body: form
  });
  if (response.ok) return response.json();
  if (response.status === 401) throw new Error('Войди снова под учётной записью владельца.');
  if (response.status === 413) throw new Error('Размер фото не должен превышать 5 МБ.');
  const data = await response.json().catch(() => ({}));
  throw new Error({
    photo_type: 'Выбери фото в формате JPEG, PNG, WebP, GIF или HEIC.',
    photo_limit: 'К посту можно добавить до восьми фотографий.',
    photo_storage: 'Хранилище фото пока недоступно. Попробуй ещё раз.'
  }[data.code] || 'Не удалось добавить фото.');
}

export async function previewPostPhoto(user, id, position) {
  const response = await fetch(photoUrl(id, position, true), {
    headers: { Authorization: 'Bearer ' + await user.getIdToken() },
  });
  if (!response.ok) throw new Error('Не удалось открыть фото.');
  return response.blob();
}
