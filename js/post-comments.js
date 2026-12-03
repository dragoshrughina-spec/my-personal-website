import { communityRequest } from './community-api.js';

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
  form.append(nameLabel, textLabel, submit, formStatus);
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
        row.append(make('strong', comment.display_name), make('p', comment.body));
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

  details.ontoggle = () => { if (details.open && !page) load(); };
  more.onclick = () => load();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || !text.value.trim()) return;
    submit.disabled = true;
    formStatus.textContent = 'Отправка…';
    try {
      const result = await communityRequest('comments', {
        id: postId, action: { name: nameInput.value.trim() || 'Гость', text: text.value.trim() },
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
      submit.disabled = false;
    }
  };
  return details;
}
