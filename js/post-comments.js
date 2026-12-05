import { client } from './community-session.js';
import { communityRequest } from './community-api.js';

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
  const summary = make('summary', 'Комментарии');
  const status = make('p');
  status.setAttribute('role', 'status');
  const list = make('ul');
  list.className = 'comment-list';
  const more = make('button', 'Показать ещё');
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
  const nameLabel = make('label', 'Имя (необязательно)');
  nameLabel.append(nameInput);
  const textLabel = make('label', 'Комментарий');
  textLabel.append(text);
  const submit = make('button', 'Отправить');
  submit.type = 'submit';
  submit.className = 'again';
  const formStatus = make('p');
  formStatus.setAttribute('role', 'status');
  const identity = make('p');
  const complete = make('a', 'Завершить регистрацию');
  complete.href = 'account.html';
  nameLabel.hidden = complete.hidden = true;
  submit.disabled = true;
  let sending = false;
  let displayedId;
  let revision = 0;
  async function renderIdentity() {
    const current = ++revision;
    submit.disabled = true;
    nameLabel.hidden = complete.hidden = true;
    identity.textContent = 'Проверяем профиль…';
    try {
      const {data,error} = await client.auth.getSession();
      if (error) throw error;
      const session = data.session;
      const profile = session ? await getProfile(session.user.id) : null;
      if (revision !== current) return;
      displayedId = session?.user.id ?? null;
      nameLabel.hidden = Boolean(session);
      complete.hidden = !session || Boolean(profile?.username);
      identity.textContent = profile?.username ? profile.avatar + ' @' + profile.username : '';
      submit.disabled = sending || !complete.hidden;
    } catch { if (current === revision) identity.textContent = 'Не удалось проверить профиль.'; }
  }
  details.addEventListener('comment-session', renderIdentity);
  form.append(identity, complete, nameLabel, textLabel, submit, formStatus);
  details.append(summary, status, list, more, form);
  let page = 0;
  let loading = false;
  let refreshNeeded = false;

  async function load(reset = false) {
    if (loading) return;
    loading = true;
    more.disabled = true;
    status.textContent = 'Загрузка…';
    try {
      const requested = reset ? 0 : page;
      const { comments } = await communityRequest('comments', { id: postId, page: requested });
      if (requested === 0) list.replaceChildren();
      for (const comment of comments) {
        const row = make('li');
        row.append(make('strong', comment.profile_username ? comment.profile_avatar + ' @' + comment.profile_username : comment.display_name), make('small', comment.site_owner ? '👑 Владелец сайта' : comment.profile_username ? 'Аккаунт' : 'Гостевой комментарий'), make('p', comment.body));
        list.append(row);
      }
      more.textContent = 'Показать ещё';
      more.hidden = comments.length < 20;
      status.textContent = requested === 0 && !comments.length ? 'Комментариев пока нет.' : '';
      page = requested + 1;
    } catch (error) {
      status.textContent = error.message;
      more.hidden = false;
      more.textContent = 'Повторить';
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
    formStatus.textContent = 'Отправка…';
    try {
      const {data,error} = await client.auth.getSession();
      if (error || (data.session?.user.id ?? null) !== displayedId) throw Error('Сессия изменилась. Проверь профиль.');
      const result = await communityRequest('comments', {
        id: postId, user: data.session, action: { ...(data.session ? {} : {name: nameInput.value.trim() || 'Гость'}), text: text.value.trim() },
      });
      text.value = '';
      formStatus.textContent = result.status === 'pending'
        ? 'Комментарий отправлен на проверку.' : 'Комментарий опубликован.';
      if (result.status === 'approved') {
        // An in-flight initial read can finish before the new comment is visible.
        if (loading) refreshNeeded = true;
        else load(true);
      }
    } catch (error) {
      formStatus.textContent = error.message;
    } finally {
      sending = false;
      void renderIdentity();
    }
  };
  return details;
}
