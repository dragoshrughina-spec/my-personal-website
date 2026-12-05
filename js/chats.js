import { client } from './community-session.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';

const ownerAuth = getAuth(initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'}, 'cms'));
const endpoint = 'https://iekbkygmbhaogjlewnfk.supabase.co/functions/v1/site-posts';
const byId = id => document.getElementById(id);
const send = byId('chatSend');
const message = send.elements.namedItem('message');
const status = byId('chatStatus');
const access = byId('chatAccess');
const apply = byId('applyForChat');
const roomTitle = byId('chatTitle');
const messages = byId('chatMessages');
const publicButton = byId('publicRoom');
let room = 'public';
let permissions, getToken, legendButton;
let loadVersion = 0;
const captions = { public: 'Мой чатик', legend: 'Чат легенд' };

async function chatRequest(selected, body, authenticated = true) {
  const address = new URL(endpoint);
  address.search = new URLSearchParams({ mode: 'chat', room: selected });
  const headers = new Headers();
  const token = authenticated && getToken ? await getToken() : null;
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch(address, { headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined });
  if (!response.ok) throw Error(response.status === 404 ? 'Чат недоступен.' : 'Не удалось выполнить запрос.');
  return response.json();
}

function createMessage(entry) {
  const row = document.createElement('li');
  const name = document.createElement('strong');
  name.textContent = [entry.owner_message ? '' : entry.author_avatar, entry.author_name,
    entry.author_username ? '@' + entry.author_username : '', entry.site_owner ? '👑 Владелец сайта' : entry.owner_message ? '· Владелец' : ''].filter(Boolean).join(' ');
  const time = document.createElement('time');
  time.dateTime = entry.created_at;
  time.textContent = new Date(entry.created_at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
  const text = document.createElement('p');
  text.textContent = entry.body;
  row.append(name, time, text);
  return row;
}

async function loadMessages() {
  const selected = room;
  const request = ++loadVersion;
  try {
    const data = await chatRequest(selected, null, selected !== 'public');
    if (request !== loadVersion) return;
    messages.replaceChildren(...data.messages.slice().reverse().map(createMessage));
    status.textContent = data.messages.length ? '' : 'Пока нет сообщений.';
  } catch (error) {
    if (request === loadVersion) status.textContent = error.message;
  }
}

function showRoom(selected) {
  if (selected === 'legend' && !permissions?.legend) return;
  if (room !== selected) messages.replaceChildren();
  room = selected;
  roomTitle.textContent = captions[room];
  publicButton.setAttribute('aria-pressed', String(room === 'public'));
  legendButton?.setAttribute('aria-pressed', String(room === 'legend'));
  const writable = room === 'legend' ? permissions?.legend : permissions?.verified && permissions?.application === 'approved';
  send.hidden = !writable;
  apply.hidden = room !== 'public' || !permissions?.verified || Boolean(permissions?.application);
  access.replaceChildren();
  if (room === 'public' && !writable) {
    if (!getToken) {
      const link = document.createElement('a');
      link.href = 'account.html';
      link.textContent = 'Войти и подать заявку';
      access.append('Чат открыт для чтения. ', link);
    } else if (!permissions?.verified) {
      access.textContent = 'Для заявки нужен подтверждённый аккаунт.';
    } else if (permissions.application === 'pending') {
      access.textContent = 'Заявка на проверке.';
    } else if (permissions.application) {
      access.textContent = 'Сейчас тебе доступно чтение.';
    }
  }
  loadMessages();
}

publicButton.onclick = () => showRoom('public');
apply.onclick = async () => {
  apply.disabled = true;
  try {
    await chatRequest('application', {});
    permissions.application = 'pending';
    showRoom('public');
  } catch {
    access.textContent = 'Не удалось подать заявку. Проверь, заполнен ли профиль.';
  } finally { apply.disabled = false; }
};
send.onsubmit = async event => {
  event.preventDefault();
  const submit = send.querySelector('button');
  const text = message.value.trim();
  if (!text || send.hidden || submit.disabled) return;
  submit.disabled = true;
  try {
    await chatRequest(room, { text });
    message.value = '';
    await loadMessages();
  } catch (error) {
    status.textContent = error.message;
  } finally { submit.disabled = false; }
};

async function loadAccess() {
  const results = await Promise.allSettled([ownerAuth.authStateReady(), client.auth.getSession()]);
  if (ownerAuth.currentUser?.uid === 'j8tdNlMHZjPpkNWJLch9F2l5TCw1') {
    getToken = () => ownerAuth.currentUser.getIdToken();
  } else if (results[1].status === 'fulfilled' && results[1].value.data.session) {
    getToken = async () => (await client.auth.getSession()).data.session?.access_token;
  }
  if (!getToken) return;
  try {
    permissions = await chatRequest('access');
    if (permissions.legend) {
      legendButton = document.createElement('button');
      legendButton.type = 'button';
      legendButton.className = 'again';
      legendButton.textContent = captions.legend;
      legendButton.onclick = () => showRoom('legend');
      byId('chatRooms').append(legendButton);
    }
    showRoom('public');
  } catch {
    access.textContent = 'Не удалось проверить доступ к чату.';
  }
}
showRoom('public');
loadAccess();
setInterval(() => { if (!document.hidden) loadMessages(); }, 15000);
