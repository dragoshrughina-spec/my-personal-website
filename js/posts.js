import { requestPosts } from './posts-api.js';

const archive = new URLSearchParams(location.search).get('archive') === '1';
const mode = document.getElementById('postsMode');
const status = document.getElementById('postsStatus');
const list = document.getElementById('postList');
const more = document.getElementById('morePosts');
if (archive) {
  document.querySelector('#posts h1').textContent = 'Архив постов';
  mode.textContent = 'К свежим постам';
  mode.href = 'posts.html';
}
let page = 0;

function createPost(post) {
  const article = document.createElement('article');
  article.className = 'post';
  const title = document.createElement('h2');
  title.textContent = post.title;
  const date = document.createElement('time');
  date.dateTime = post.published_at;
  date.textContent = new Date(post.published_at).toLocaleDateString('ru-RU', { dateStyle: 'long' });
  const body = document.createElement('p');
  body.className = 'post-body';
  body.textContent = post.body;
  article.append(title, date, body);
  return article;
}

async function loadPosts() {
  more.disabled = true;
  status.textContent = 'Загрузка…';
  try {
    const { posts } = await requestPosts({ page, archive });
    list.append(...posts.map(createPost));
    status.textContent = page === 0 && !posts.length
      ? (archive ? 'В архиве пока нет постов.' : 'Пока нет опубликованных постов.')
      : '';
    more.hidden = posts.length < 20;
    more.textContent = 'Показать ещё';
    page += 1;
  } catch (error) {
    status.textContent = error.message;
    more.hidden = false;
    more.textContent = 'Попробовать ещё раз';
  } finally {
    more.disabled = false;
  }
}

more.onclick = loadPosts;
loadPosts();
