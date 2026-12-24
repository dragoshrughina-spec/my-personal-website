import { client } from './community-session.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';

const ownerAuth = getAuth(initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'}, 'cms'));
const endpoint = 'https://iekbkygmbhaogjlewnfk.supabase.co/functions/v1/site-posts';
const ownerId = 'j8tdNlMHZjPpkNWJLch9F2l5TCw1';
const subscribeOwner = fn => onAuthStateChanged(ownerAuth, fn, () => fn(null));
import { watchChatIdentity } from './chat-identity.js';
import { socialText as t } from './social-locale.js';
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
let identity = null, permissions, legendButton;
let loadVersion = 0, accessVersion=0;
let roomVersion = 0;
let roomWork = new AbortController();
const captions = { get public(){return t('Мой чатик','Public chat')}, get legend(){return t('Чат легенд','Legends chat')} };
const submit = send.querySelector('button[type="submit"]');
publicButton.textContent = captions.public;
apply.textContent = t('Подать заявку','Request access');
submit.textContent = t('Отправить','Send');
byId('chatLabel').textContent = t('Сообщение','Message');
byId('chatHeading').textContent = t('Чаты','Chats');

async function chatRequest(selected, body, authenticated = true, work = roomWork.signal) {
  const address = new URL(endpoint);
  address.search = new URLSearchParams({ mode:'chat', room:selected });
  const headers = new Headers();
  const actor = identity;
  const signal = AbortSignal.any([work, AbortSignal.timeout(12000)]);
  if (authenticated) {
    if (!actor?.token) throw Error('AUTH_REQUIRED');
    headers.set('Authorization','Bearer ' + await actor.token());
  }
  signal.throwIfAborted();
  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch(address, { headers, signal, method:body ? 'POST' : 'GET',
    body:body ? JSON.stringify(body) : undefined });
  if (!response.ok) throw Object.assign(Error('CHAT_FAILED'), { status:response.status });
  return response.json();
}

function createMessage(entry) {
  const row = document.createElement('li');
  const name = document.createElement('strong');
  name.textContent = [entry.owner_message ? '' : entry.author_avatar, entry.author_name,
    entry.author_username ? '@' + entry.author_username : '', entry.site_owner ? t('👑 Владелец сайта','👑 Site owner') : entry.owner_message ? t('· Владелец','· Owner') : ''].filter(Boolean).join(' ');
  const time = document.createElement('time');
  time.dateTime = entry.created_at;
  time.textContent = new Date(entry.created_at).toLocaleString(t('ru-RU','en'), { dateStyle: 'short', timeStyle: 'short' });
  const text = document.createElement('p');
  text.textContent = entry.body;
  row.tabIndex = -1;
  row.dataset.message = entry.id;
  row.append(name, time);
  const mine = entry.is_mine === true;
  if (mine) {
    row.classList.add('chat-mine');
    name.append(t(' · Ты',' · You'));
  }
  const flags = [];
  if (entry.reply_for_me === true) flags.push(t('Ответ тебе','Reply to you'));
  if (entry.mentions_me === true) flags.push(t('Тебя упомянули','Mentioned you'));
  if (flags.length) {
    // Own posts stay blue, even when replying to or mentioning yourself.
    if (!mine) row.classList.add('for-me');
    const tag = document.createElement('strong');
    tag.className = 'chat-personal';
    tag.textContent = flags.join(' · ');
    row.append(tag);
  }
  if (entry.reply_to) {
    const label = entry.reply_name ? t('В ответ для ','Reply to ') + entry.reply_name :
      t('К исходному сообщению','Original message');
    row.append(messageButton('↩ ' + label, () => {
      const parent = [...messages.children].find(li => li.dataset.message === entry.reply_to);
      if (parent) {
        parent.focus({ preventScroll:true });
        parent.scrollIntoView({ block:'nearest' });
      } else status.textContent = t('Исходное сообщение за пределами ленты.','The original message is outside this feed.');
    },'chat-parent'));
  }
  row.append(text);
  if (!send.hidden && entry.id) {
    const button = messageButton(t('Ответить','Reply'), () => {
      if (send.hidden || !row.isConnected) return;
      chooseReply(entry);
      message.focus();
    },'chat-answer');
    button.setAttribute('aria-label',t('Ответить · ','Reply to ') + entry.author_name);
    row.append(button);
  }
  return row;
}

const replyPanel = byId('chatReply');
const replyLabel = byId('chatReplyLabel');
const latest = byId('chatLatest');
let replyTo = null;
let lastFeed = '';
let displayedFeed = null, replyEntry = null;
byId('chatCancelReply').textContent = t('Отменить ответ','Cancel reply');
byId('chatHint').textContent = t('Упомянуть участника можно через @username.','Mention someone with @username.');
latest.textContent = t('К новым сообщениям ↓','Latest messages ↓');
latest.onclick = () => {
  messages.scrollTop = messages.scrollHeight;
  messages.focus({ preventScroll:true });
  latest.hidden = true;
};
messages.addEventListener('scroll', () => {
  latest.hidden = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 32;
});
function chooseReply(item) {
  replyEntry = item;
  replyTo = item?.id ?? null;
  replyPanel.hidden = !replyTo;
  replyLabel.textContent = item ? t('Ответ для ','Reply to ') + item.author_name + ' · ' + item.body.slice(0,90) : '';
}
byId('chatCancelReply').onclick = () => { chooseReply(null); message.focus(); };

function messageButton(label, action, className) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = className;
  control.textContent = label;
  control.onclick = action;
  return control;
}

function renderFeed(entries) {
  displayedFeed = entries;
  const key = JSON.stringify([t('ru','en'), send.hidden, entries]);
  if (key === lastFeed) return;
  const end = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 32;
  const top = messages.getBoundingClientRect().top;
  const anchor = end ? null : [...messages.children].find(li => li.getBoundingClientRect().bottom > top);
  const offset = anchor?.getBoundingClientRect().top;
  const focus = messages.contains(document.activeElement) ? document.activeElement : null;
  const selected = focus?.closest('li')?.dataset.message;
  const rows = new Map();
  for (const item of entries.slice().reverse()) rows.set(item.id, createMessage(item));
  messages.replaceChildren(...rows.values());
  lastFeed = key;
  const current = rows.get(selected);
  if (current) {
    const replacement = [...current.children].find(node => node.className === focus.className);
    (replacement || current).focus({ preventScroll:true });
  }
  if (end) messages.scrollTop = messages.scrollHeight;
  else if (anchor && rows.has(anchor.dataset.message)) {
    messages.scrollTop += rows.get(anchor.dataset.message).getBoundingClientRect().top - offset;
  }
  latest.hidden = messages.scrollHeight - messages.clientHeight - messages.scrollTop < 32;
}

function cancelRoom() {
  displayedFeed = null;
  lastFeed = '';
  chooseReply(null);
  latest.hidden = true;
  roomWork.abort();
  roomWork = new AbortController();
  roomVersion++;
  loadVersion++;
  messages.replaceChildren();
  status.textContent = message.value = '';
  submit.disabled = apply.disabled = false;
}

function closeLegend() {
  legendButton?.remove();
  legendButton = null;
  if (permissions) permissions.legend = false;
}

async function loadMessages() {
  const selected = room;
  const request = ++loadVersion;
  try {
    let data;
    try {
      data = await chatRequest(selected, null, selected !== 'public' || !!identity?.token);
    } catch (error) {
      if (request !== loadVersion || selected !== 'public' || !(error.status === 401 || error.message === 'AUTH_REQUIRED')) throw error;
      // Fall back to the anonymous projection only. No personalized flags survive.
      displayedFeed = null;
      lastFeed = '';
      messages.replaceChildren();
      send.hidden = apply.hidden = true;
      chooseReply(null);
      closeLegend();
      permissions = null;
      access.textContent = t('Для отправки войди снова.','Sign in again to send messages.');
      data = await chatRequest('public',null,false);
    }
    if (request !== loadVersion) return;
    renderFeed(data.messages);
    status.textContent = data.messages.length ? '' : t('Пока нет сообщений.','No messages yet.');
  } catch (error) {
    if (request !== loadVersion) return;
    if (selected === 'legend') {
      messages.replaceChildren();
      displayedFeed = null;
      lastFeed = '';
      if ([401,403,404].includes(error.status) || error.message === 'AUTH_REQUIRED') {
        closeLegend();
        showRoom('public');
        access.textContent = t('Закрытый чат недоступен.','Private chat unavailable.');
        return;
      }
    }
    status.textContent = t('Не удалось обновить сообщения.','Could not refresh messages.');
  }
}

function showRoom(selected, reload = true) {
  if (selected === 'legend' && !permissions?.legend) return;
  if (room !== selected) cancelRoom();
  room = selected;
  roomTitle.textContent = captions[room];
  publicButton.setAttribute('aria-pressed', String(room === 'public'));
  legendButton?.setAttribute('aria-pressed', String(room === 'legend'));
  const writable = room === 'legend' ? (permissions?.legend_write ?? permissions?.legend) : permissions?.verified && permissions?.application === 'approved';
  send.hidden = !writable;
  apply.hidden = room !== 'public' || permissions?.policyEnabled === true || !permissions?.verified || Boolean(permissions?.application);
  access.replaceChildren();
  if (room === 'public' && !writable) {
    if (!identity?.token) {
      const link = document.createElement('a');
      link.href = 'account.html';
      link.textContent = t('Войти','Sign in');
      access.append(t('Чат открыт для чтения. ','Read-only chat. '), link);
    } else if (permissions?.policyEnabled) {
      const link=document.createElement('a');link.href='account.html';link.textContent=t('Открыть аккаунт','Open account');
      access.append(t('Для записи прими условия и привяжи Telegram. ','Accept the terms and link Telegram to write. '),link);
    } else if (!permissions?.verified) {
      access.textContent = t('Для заявки нужен подтверждённый аккаунт.','Verify your account to request access.');
    } else if (permissions.application === 'pending') {
      access.textContent = t('Заявка на проверке.','Request pending.');
    } else if (permissions.application) {
      access.textContent = t('Сейчас тебе доступно чтение.','You have read-only access.');
    }
  }
  if (reload) void loadMessages();
}

publicButton.onclick = () => showRoom('public');
apply.onclick = async () => {
  if (apply.disabled || apply.hidden || permissions?.policyEnabled) return;
  const version = roomVersion;
  apply.disabled = true;
  try {
    const result = await chatRequest('application', {});
    if (version !== roomVersion) return;
    if (!result.submitted) throw Error();
    permissions.application = 'pending';
    showRoom('public');
  } catch {
    if (version === roomVersion) access.textContent = t('Не удалось подать заявку. Проверь профиль.','Request failed. Check your profile.');
  } finally { if (version === roomVersion) apply.disabled = false; }
};
send.onsubmit = async event => {
  event.preventDefault();
  const text = message.value.trim();
  if (!text || send.hidden || submit.disabled) return;
  const version = roomVersion;
  submit.disabled = true;
  try {
    const parent = replyTo;
    const result = await chatRequest(room, parent ? { text, reply_to:parent } : { text });
    if (version !== roomVersion) return;
    if (!result.sent) throw Error();
    if (replyTo === parent && message.value.trim() === text) {
      message.value = '';
      chooseReply(null);
    }
    await loadMessages();
  } catch (error) {
    if (version !== roomVersion) return;
    if (error.status === 409) {
      chooseReply(null);
      status.textContent = t('Ответ недоступен. Текст сохранён в поле ввода.', 'Reply unavailable. Your draft is still here.');
      return;
    }
    if ([401,403,404].includes(error.status)) {
      if (room === 'legend') closeLegend();
      send.hidden = true;
      chooseReply(null);
      message.value = '';
      if (room === 'legend') showRoom('public');
      else if (permissions) permissions.verified = false;
      access.textContent = t('Отправка недоступна. Проверь доступ в аккаунте.','Cannot send. Check access in your account.');
    } else status.textContent = t('Нет подтверждения отправки. Проверь чат перед повтором.',
      'Delivery not confirmed. Check the chat before retrying.');
  } finally { if (version === roomVersion) submit.disabled = false; }
};

async function loadAccess(actor) {
  if (actor !== identity || !actor.token) return;
  const check=++accessVersion;
  try {
    const result = await chatRequest('access', null, true, actor.signal);
    if (actor !== identity||check!==accessVersion) return;
    permissions = result;
    if(!permissions.legend&&legendButton)closeLegend();
    if (permissions.legend&&!legendButton) {
      legendButton = document.createElement('button');
      legendButton.type = 'button';
      legendButton.className = 'again';
      legendButton.textContent = captions.legend;
      legendButton.onclick = () => showRoom('legend');
      byId('chatRooms').append(legendButton);
    }
    showRoom(room==='legend'&&permissions.legend?'legend':'public');
  } catch {
    if (actor === identity&&check===accessVersion) {permissions=null;closeLegend();showRoom('public');access.textContent = t('Не удалось проверить доступ к чату.','Could not check your access.');}
  }
}

window.addEventListener('dsv:languagechange', () => {
  publicButton.textContent = captions.public;
  byId('chatHint').textContent = t('Упомянуть участника можно через @username.','Mention someone with @username.');
  if (legendButton) legendButton.textContent = captions.legend;
  // Refresh local presentation only. Never reload the feed or clear the current draft.
  showRoom(room, false);
  chooseReply(replyEntry);
  if (displayedFeed) {
    renderFeed(displayedFeed);
    if (!displayedFeed.length) status.textContent = t('Пока нет сообщений.', 'No messages yet.');
  }
});
showRoom('public');
watchChatIdentity(client, subscribeOwner, ownerId, actor => {
  const initial = !identity;
  if (!initial) cancelRoom();
  closeLegend();
  permissions = null;
  identity = actor;
  room = 'public';
  showRoom('public', !initial);
  if (actor.token) {
    access.textContent = t('Проверяем доступ…','Checking access…');
    // Do not await a Supabase operation from inside its own auth callback.
    setTimeout(() => void loadAccess(actor), 0);
  }
});
window.addEventListener('focus',()=>{if(identity?.token)void loadAccess(identity);});
setInterval(() => { if (!document.hidden && identity) void loadMessages(); }, 15000);
