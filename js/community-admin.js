import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, setPersistence, browserSessionPersistence } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { communityRequest } from './community-api.js';

const auth = getAuth(initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'}, 'cms'));
const ownerId = 'j8tdNlMHZjPpkNWJLch9F2l5TCw1';
const get = id => document.getElementById(id);
const login = get('communityLogin');
const controls = get('communityOwner');
const mainStatus = get('communityStatus');
const queue = get('moderationList');
const moderationStatus = get('moderationStatus');
const accounts = get('accountsList');
const accountsStatus = get('accountsStatus');
const profile = get('accountProfile');
const more = get('moreAccounts');
const inviteForm = get('inviteAccount');
let user, nextPage, session = 0, profileRequest = 0;

const make = (tag, text) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
};
const date = time => time ? new Date(time).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

function button(text, onClick) {
  const el = make('button', text);
  el.type = 'button';
  el.className = 'again';
  el.onclick = onClick;
  return el;
}

const moderationHeading = get('moderationHeading');
const nextComments = get('moreModeration');
const toggleComments = get('togglePublishedComments');
let published = false;
let moderationPage = 1;
let queueRequest = 0;

async function loadQueue({ append = false, notice = '' } = {}) {
  if (!user) return;
  const current = session;
  const request = ++queueRequest;
  const viewingPublished = published;
  const mode = viewingPublished ? 'published-comments' : 'moderation';
  const page = append ? moderationPage : 1;
  moderationHeading.textContent = viewingPublished ? 'Опубликованные комментарии' : 'Комментарии на проверке';
  toggleComments.textContent = viewingPublished ? 'К очереди проверки' : 'Опубликованные комментарии';
  moderationStatus.textContent = 'Загрузка…';
  nextComments.disabled = true;
  if (!append) queue.replaceChildren();
  try {
    const { comments, next } = await communityRequest(mode, { user, page });
    if (current !== session || request !== queueRequest) return;
    moderationPage = next;
    nextComments.hidden = !next;
    moderationStatus.textContent = notice || (queue.children.length || comments.length ? ''
      : viewingPublished ? 'Опубликованных комментариев пока нет.' : 'Очередь пуста.');
    for (const item of comments) {
      const row = make('li');
      const review = async (action, message) => {
        for (const control of actions) control.disabled = true;
        try {
          await communityRequest(mode, { user, action: { id: item.id, ...action } });
          if (current === session && request === queueRequest) await loadQueue({ notice: message });
        } catch (error) {
          if (current !== session || request !== queueRequest) return;
          moderationStatus.textContent = error.message;
          for (const control of actions) control.disabled = false;
        }
      };
      const actions = viewingPublished
        ? [button('Убрать из обсуждения', () => review({ hide: true }, 'Комментарий убран из обсуждения.'))]
        : [button('Одобрить', () => review({ approve: true }, 'Комментарий одобрен.')),
           button('Отклонить', () => review({ approve: false }, 'Комментарий отклонён.'))];
      row.append(make('strong', item.display_name + ' · ' + date(item.created_at)),
        make('p', item.posts?.title || 'Пост'), make('p', item.body), ...actions);
      queue.append(row);
    }
  } catch (error) {
    if (current === session && request === queueRequest) moderationStatus.textContent = error.message;
  } finally {
    if (current === session && request === queueRequest) nextComments.disabled = false;
  }
}

async function showProfile(id) {
  const current = session;
  const activeProfile = ++profileRequest;
  profile.hidden = false;
  profile.replaceChildren(make('p', 'Загрузка профиля…'));
  try {
    const { account } = await communityRequest('accounts', { user, id });
    if (current !== session || activeProfile !== profileRequest) return;
    const info = make('dl');
    for (const [key, value] of [
      ['Имя', account.profile_name || account.display_name || '—'], ['Имя пользователя', account.username ? '@' + account.username : '—'],
      ['Почта', account.email || '—'], ['Номер подтверждён по SMS', account.verified_phone || '—'],
      ['Одобрен вручную', account.manual_approved ? 'Да' : 'Нет'],
      ['Статус', account.suspended ? 'Заблокирован' : 'Активен'],
      ['Сообщения', String(account.message_count ?? 0)],
      ['Заявка в чат', ({pending:'На проверке',approved:'Одобрена',rejected:'Отклонена',revoked:'Доступ отозван'})[account.chat?.application] || '—'],
      ['Доступ к чату легенд', account.chat?.legend ? 'Есть' : 'Нет'],
      ['Регистрация', date(account.created_at)], ['Последний вход', date(account.last_sign_in_at)],
      ['Почта подтверждена', account.confirmed ? 'Да' : 'Нет'], ['Идентификатор', account.id],
    ]) info.append(make('dt', key), make('dd', value));
    const feedback = make('p');
    feedback.setAttribute('role', 'status');
    const run = async (action, message) => {
      for (const control of actions) control.disabled = true;
      feedback.textContent = 'Сохранение…';
      try {
        await communityRequest('accounts', { user, id, action });
        if (current !== session || activeProfile !== profileRequest) return;
        if (action.type === 'delete') {
          profile.hidden = true;
          const row = [...accounts.children].find(el => el.dataset.accountId === id);
          row?.remove();
          accountsStatus.textContent = message;
        } else {
          await showProfile(id);
        }
      } catch (error) {
        if (current === session && activeProfile === profileRequest) feedback.textContent = error.message;
      } finally {
        if (current === session && activeProfile === profileRequest) {
          for (const control of actions) control.disabled = false;
        }
      }
    };
    const actions = [
      button(account.suspended ? 'Восстановить доступ' : 'Заблокировать', () =>
        run({ type: account.suspended ? 'restore' : 'suspend' })),
      button(account.manual_approved ? 'Отозвать ручное одобрение' : 'Одобрить вручную', () =>
        run({ type: 'manual-approval', enabled: !account.manual_approved })),
      button('Удалить аккаунт', () => {
        const expected = account.email || id;
        if (prompt('Удаление необратимо. Для подтверждения введи ' + expected) !== expected) return;
        run({ type: 'delete', confirm: expected }, 'Аккаунт удалён.');
      }),
    ];
    const chatAction = (label, change) => button(label, () => run({ type: 'chat-access', change }));
    if (account.chat?.application === 'pending') actions.push(chatAction('Разрешить писать', 'approve'), chatAction('Отклонить заявку', 'reject'));
    if (account.chat?.application === 'approved') actions.push(chatAction('Отозвать право писать', 'revoke'));
    if (account.chat?.verified) actions.push(account.chat.legend
      ? chatAction('Убрать доступ к легендам', 'legend-revoke') : chatAction('Добавить в легенды', 'legend-grant'));
    profile.replaceChildren(make('h3', 'Профиль пользователя'), info, ...actions, feedback);
  } catch (error) {
    if (current === session && activeProfile === profileRequest) profile.replaceChildren(make('p', error.message));
  }
}

async function loadAccounts() {
  if (!user || !nextPage || more.disabled) return;
  const current = session;
  more.disabled = true;
  accountsStatus.textContent = 'Загрузка…';
  try {
    const { accounts: page, next } = await communityRequest('accounts', { user, page: nextPage });
    if (current !== session) return;
    for (const account of page) {
      const row = make('li');
      row.dataset.accountId = account.id;
      const label = account.display_name || account.email || account.id;
      row.append(make('span', label), button('Профиль', () => showProfile(account.id)));
      accounts.append(row);
    }
    accountsStatus.textContent = accounts.children.length ? '' : 'Зарегистрированных аккаунтов пока нет.';
    nextPage = next;
    more.hidden = !next;
    more.textContent = 'Показать ещё';
  } catch (error) {
    if (current !== session) return;
    accountsStatus.textContent = error.message;
    more.hidden = false;
    more.textContent = 'Повторить';
  } finally {
    if (current === session) more.disabled = false;
  }
}

get('refreshModeration').onclick = () => loadQueue();
nextComments.onclick = () => loadQueue({ append: true });
toggleComments.onclick = () => { published = !published; loadQueue(); };
more.onclick = loadAccounts;
inviteForm.onsubmit = async event => {
  event.preventDefault();
  const current = session;
  const email = inviteForm.elements.namedItem('inviteEmail').value.trim();
  const submit = inviteForm.querySelector('button');
  if (!user || submit.disabled || !email) return;
  if (!confirm('Отправить приглашение на ' + email + '?')) return;
  submit.disabled = true;
  accountsStatus.textContent = 'Отправка приглашения…';
  try {
    const result = await communityRequest('accounts', { user, action: { type: 'invite', email } });
    if (current !== session) return;
    inviteForm.reset();
    accounts.replaceChildren();
    nextPage = 1;
    await loadAccounts();
    if (current === session) accountsStatus.textContent = result.approved
      ? 'Приглашение отправлено. Аккаунт одобрен вручную.'
      : 'Приглашение отправлено. Одобрение можно выдать в профиле.';
  } catch {
    if (current === session) accountsStatus.textContent = 'Приглашение не отправлено. Проверь настройки отправки писем в Supabase.';
  } finally {
    submit.disabled = false;
  }
};
login.onsubmit = async event => {
  event.preventDefault();
  const { email, password } = login.elements;
  const submit = login.querySelector('button');
  submit.disabled = true;
  try {
    await setPersistence(auth, browserSessionPersistence);
    await signInWithEmailAndPassword(auth, email.value, password.value);
  } catch {
    mainStatus.textContent = 'Не удалось войти. Проверь почту и пароль админки.';
  } finally {
    password.value = '';
    submit.disabled = false;
  }
};

onAuthStateChanged(auth, account => {
  session += 1;
  user = account?.uid === ownerId ? account : null;
  login.hidden = Boolean(user);
  controls.hidden = !user;
  accounts.replaceChildren();
  queue.replaceChildren();
  published = false;
  nextComments.hidden = true;
  profile.replaceChildren();
  profile.hidden = true;
  more.hidden = true;
  more.disabled = false;
  mainStatus.textContent = account && !user ? 'Эта страница доступна владельцу сайта.' : '';
  if (!user) return;
  get('ownerProfile').textContent = 'Владелец сайта · ' + (user.email || '');
  nextPage = 1;
  loadQueue();
  loadAccounts();
});
