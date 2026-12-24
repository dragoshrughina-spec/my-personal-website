import { client } from './community-session.js';
import {policyRequest,policyTestHarness} from './policy-state.js';
import { communityRequest } from './community-api.js';
import { socialText as t } from './social-locale.js';

// Only translate known application errors. Never put a raw server response in the UI.
const errors = new Map([
  ['Проверь введённые данные.', 'Check the information you entered.'],
  ['Для действия требуется авторизация с нужными правами.', 'Sign in with an account that can do this.'],
  ['Запись недоступна.', 'This item is unavailable.'],
  ['Состояние записи изменилось. Обнови список.', 'This item changed. Refresh the list.'],
  ['Слишком много комментариев. Попробуй через минуту.', 'Too many comments. Try again in a minute.'],
  ['Сессия изменилась. Проверь профиль.', 'Your session changed. Check your profile.']
]);
function commentError(error) {
  const message = error?.message;
  return errors.has(message) ? t(message, errors.get(message))
    : t('Не удалось выполнить запрос. Попробуй ещё раз.', 'Request failed. Try again.');
}

// Track only interface labels; never match or transform names, comments, or drafts.
function refreshKnownLabel(node, pairs) {
  const value = node.textContent;
  const pair = pairs.find(([ru,en]) => value === ru || value === en);
  if (pair) node.textContent = t(...pair);
}

let cachedId, profileRequest;
function getProfile(id) {
  if (cachedId !== id || !profileRequest) {
    cachedId = id;
    profileRequest = client.from('community_profiles').select('username,avatar').eq('user_id',id).maybeSingle()
      .then(({data,error}) => { if (error) { if (cachedId === id) profileRequest = null; throw error; } return data; });
  }
  return profileRequest;
}
client.auth.onAuthStateChange(() => {
  cachedId = undefined;
  profileRequest = null;
  setTimeout(() => {
    for (const section of document.querySelectorAll('details.post-comments[open]')) {
      section.dispatchEvent(new Event('comment-session'));
    }
  }, 0);
});
export function createCommentSection(postId) {
  const make = (tag, text) => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
  };
  const details = make('details');
  details.className = 'post-comments';
  const summary = make('summary', t('Комментарии', 'Comments'));
  const status = make('p');
  status.setAttribute('role', 'status');
  const list = make('ul');
  list.className = 'comment-list';
  const more = make('button', t('Показать ещё', 'Show more'));
  more.type = 'button';
  more.className = 'again';
  more.hidden = true;
  const form = make('form');
  const nameInput = make('input');
  nameInput.maxLength = 80;
  nameInput.autocomplete = 'nickname';
  const text = make('textarea');
  text.maxLength = 2000;
  text.rows = 3;
  text.required = true;
  const nameLabel = make('label', t('Имя (необязательно)', 'Name (optional)'));
  nameLabel.append(nameInput);
  const textLabel = make('label', t('Комментарий', 'Comment'));
  textLabel.append(text);
  const submit = make('button', t('Отправить', 'Send'));
  submit.type = 'submit';
  submit.className = 'again';
  const formStatus = make('p');
  formStatus.setAttribute('role', 'status');
  const identity = make('p');
  const policyLink=make('a',t('Открыть аккаунт','Open account'));
  policyLink.href='account.html';policyLink.hidden=true;
  const complete = make('a', t('Завершить регистрацию', 'Finish signing up'));
  complete.href = 'account.html';
  nameLabel.hidden = complete.hidden = true;
  submit.disabled = true;
  let sending = false;
  let displayedId;
  let revision = 0;
  async function renderIdentity() {
    const current = ++revision;
    submit.disabled = true;
    nameLabel.hidden = complete.hidden = policyLink.hidden = true;
    textLabel.hidden=submit.hidden=true;
    identity.textContent = t('Проверяем профиль…', 'Checking profile…');
    try {
      const {data,error} = await client.auth.getSession();
      if (error) throw error;
      const session = data.session;
      if(!policyTestHarness()){
        const policy=await policyRequest(client,session);
        if(revision!==current)return;
        if(policy.enabled&&(!session||!policy.accepted||!policy.acceptanceAvailable)){
          identity.textContent=t('Для комментария войди и прими действующие условия.','Sign in and accept the current terms to comment.');
          policyLink.hidden=false;return;
        }
      }
      textLabel.hidden=submit.hidden=false;
      const profile = session ? await getProfile(session.user.id) : null;
      if (revision !== current) return;
      displayedId = session?.user.id ?? null;
      nameLabel.hidden = Boolean(session);
      complete.hidden = !session || Boolean(profile?.username);
      identity.textContent = profile?.username ? profile.avatar + ' @' + profile.username : '';
      submit.disabled = sending || !complete.hidden;
    } catch { if (current === revision) identity.textContent = t('Не удалось проверить профиль.', 'Could not check your profile.'); }
  }
  details.addEventListener('comment-session', renderIdentity);
  details.addEventListener('comment-language', () => {
    summary.textContent = t('Комментарии', 'Comments');
    nameLabel.firstChild.nodeValue = t('Имя (необязательно)', 'Name (optional)');
    textLabel.firstChild.nodeValue = t('Комментарий', 'Comment');
    submit.textContent = t('Отправить', 'Send');
    complete.textContent = t('Завершить регистрацию', 'Finish signing up');
    policyLink.textContent=t('Открыть аккаунт','Open account');
    refreshKnownLabel(identity,[['Для комментария войди и прими действующие условия.','Sign in and accept the current terms to comment.']]);
    refreshKnownLabel(more, [['Показать ещё','Show more'],['Повторить','Retry']]);
    refreshKnownLabel(status, [...errors,['Загрузка…','Loading…'],['Комментариев пока нет.','No comments yet.'],['Не удалось выполнить запрос. Попробуй ещё раз.','Request failed. Try again.']]);
    refreshKnownLabel(formStatus, [...errors,['Отправка…','Sending…'],['Комментарий отправлен на проверку.','Comment submitted for review.'],['Комментарий опубликован.','Comment published.'],['Не удалось выполнить запрос. Попробуй ещё раз.','Request failed. Try again.']]);
    for (const badge of list.querySelectorAll('li > small')) refreshKnownLabel(badge, [['👑 Владелец сайта','👑 Site owner'],['Аккаунт','Account'],['Гостевой комментарий','Guest comment']]);
  });
  form.append(identity, complete, policyLink, nameLabel, textLabel, submit, formStatus);
  details.append(summary, status, list, more, form);
  let page = 0;
  let loading = false;
  let refreshNeeded = false;

  async function load(reset = false) {
    if (loading) return;
    loading = true;
    more.disabled = true;
    status.textContent = t('Загрузка…', 'Loading…');
    try {
      const requested = reset ? 0 : page;
      const { comments } = await communityRequest('comments', { id: postId, page: requested });
      if (requested === 0) list.replaceChildren();
      for (const comment of comments) {
        const row = make('li');
        row.append(make('strong', comment.profile_username ? comment.profile_avatar + ' @' + comment.profile_username : comment.display_name), make('small', comment.site_owner ? t('👑 Владелец сайта', '👑 Site owner') : comment.profile_username ? t('Аккаунт', 'Account') : t('Гостевой комментарий', 'Guest comment')), make('p', comment.body));
        list.append(row);
      }
      more.textContent = t('Показать ещё', 'Show more');
      more.hidden = comments.length < 20;
      status.textContent = requested === 0 && !comments.length ? t('Комментариев пока нет.', 'No comments yet.') : '';
      page = requested + 1;
    } catch (error) {
      status.textContent = commentError(error);
      more.hidden = false;
      more.textContent = t('Повторить', 'Retry');
    } finally {
      loading = false;
      more.disabled = false;
      if (refreshNeeded) { refreshNeeded = false; load(true); }
    }
  }

  details.ontoggle = () => { if (details.open) { void renderIdentity(); if (!page) load(); } };
  more.onclick = () => load();
  form.onsubmit = async event => {
    event.preventDefault();
    if (sending || submit.disabled || !text.value.trim()) return;
    sending = true;
    submit.disabled = true;
    formStatus.textContent = t('Отправка…', 'Sending…');
    try {
      const {data,error} = await client.auth.getSession();
      if (error || (data.session?.user.id ?? null) !== displayedId) throw Error('Сессия изменилась. Проверь профиль.');
      const result = await communityRequest('comments', {
        id: postId, user: data.session, action: { ...(data.session ? {} : {name: nameInput.value.trim() || 'Гость'}), text: text.value.trim() },
      });
      text.value = '';
      formStatus.textContent = result.status === 'pending'
        ? t('Комментарий отправлен на проверку.', 'Comment submitted for review.') : t('Комментарий опубликован.', 'Comment published.');
      if (result.status === 'approved') {
        // An in-flight initial read can finish before the new comment is visible.
        if (loading) refreshNeeded = true;
        else load(true);
      }
    } catch (error) {
      formStatus.textContent = commentError(error);
    } finally {
      sending = false;
      void renderIdentity();
    }
  };
  return details;
}
