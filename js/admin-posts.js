import { requestPosts } from './posts-api.js?v=feed-2';

export function connectPostsEditor() {
  const get = id => document.getElementById(id);
  const panel = get('postsEditor');
  const form = get('postEditor');
  const fields = get('postEditorFields');
  const status = get('postEditorStatus');
  const list = get('adminPosts');
  const title = form.elements.namedItem('postTitle');
  const body = form.elements.namedItem('postBody');
  const newPost = get('newPost');
  const archiveButton = get('postArchive');
  let user, editing;
  let posts = [];
  let busy = false;
  let ready = false;
  let archive = false;
  let session = 0;

  function render() {
    fields.disabled = busy;
    newPost.disabled = busy || !ready;
    newPost.hidden = archive;
    archiveButton.hidden = !ready;
    archiveButton.disabled = busy;
    archiveButton.textContent = archive ? 'К текущим постам' : 'Открыть архив';
    list.replaceChildren();
    const visible = posts.filter(post => Boolean(post.archived_at) === archive);
    if (ready && !visible.length) {
      const empty = document.createElement('li');
      empty.textContent = archive ? 'Архив пуст.' : 'Здесь пока нет постов.';
      list.append(empty);
    }
    for (const post of visible) {
      const row = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = post.title + (post.archived_at ? ' — в архиве' : post.published_at ? ' — опубликован' : ' — черновик');
      row.append(label, document.createElement('br'));
      const edit = button('Редактировать', () => open(post));
      row.append(edit);
      if (post.published_at) {
        const action = post.archived_at ? 'restore' : 'archive';
        row.append(button(post.archived_at ? 'Вернуть из архива' : 'В архив', () => {
          save({ action, id: post.id }, false);
        }));
      }
      list.append(row);
    }
  }

  function button(label, handler) {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'again';
    element.textContent = label;
    element.disabled = busy;
    element.onclick = handler;
    return element;
  }

  function open(post) {
    editing = post;
    title.value = post?.title ?? '';
    body.value = post?.body ?? '';
    get('postEditorHeading').textContent = post ? 'Редактирование поста' : 'Новый пост';
    get('savePost').textContent = post?.published_at ? 'Сохранить изменения' : 'Сохранить черновик';
    get('publishPost').hidden = Boolean(post?.published_at);
    form.hidden = false;
    title.focus();
  }

  async function save(action, closeForm) {
    if (!user || busy || !ready) return;
    const current = session;
    busy = true;
    status.textContent = 'Сохранение…';
    render();
    try {
      const { post } = await requestPosts({ user, action });
      if (current !== session) return;
      const previousIndex = posts.findIndex(item => item.id === post.id);
      if (previousIndex >= 0) posts[previousIndex] = post;
      else posts.unshift(post);
      if (editing?.id === post.id) editing = post;
      if (closeForm) form.hidden = true;
      status.textContent = { publish: 'Пост опубликован.', archive: 'Пост перенесён в архив.', restore: 'Пост возвращён из архива.' }[action.action]
        ?? (post.published_at ? 'Изменения сохранены.' : 'Черновик сохранён.');
    } catch (error) {
      if (current === session) status.textContent = error.message;
    } finally {
      if (current === session) {
        busy = false;
        render();
      }
    }
  }

  archiveButton.onclick = () => {
    archive = !archive;
    form.hidden = true;
    status.textContent = '';
    render();
  };
  newPost.onclick = () => open();
  get('closePostEditor').onclick = () => { form.hidden = true; };
  form.onsubmit = event => {
    event.preventDefault();
    if (!title.value.trim() || !body.value.trim()) {
      status.textContent = 'Заполни заголовок и текст.';
      return;
    }
    save({
      action: event.submitter?.value || 'save',
      id: editing?.id,
      title: title.value,
      body: body.value
    }, true);
  };

  return async account => {
    const current = ++session;
    user = account;
    editing = undefined;
    archive = false;
    posts = [];
    busy = false;
    ready = false;
    form.hidden = true;
    panel.hidden = !user;
    render();
    if (!user) return;
    status.textContent = 'Загрузка…';
    try {
      const result = await requestPosts({ user });
      if (current !== session) return;
      posts = result.posts;
      ready = true;
      status.textContent = '';
      render();
    } catch (error) {
      if (current === session) status.textContent = error.message;
    }
  };
}
