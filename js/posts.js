import { photoUrl, requestPosts } from './posts-api.js?v=photos-1';
import { createCommentSection } from './post-comments.js';

const status = document.getElementById('postsStatus');
const list = document.getElementById('postList');
const more = document.getElementById('morePosts');
let page = 0;

function createPost(post) {
  const article = document.createElement('article');
  article.className = 'post';
  const title = document.createElement('h2');
  title.textContent = post.title;
  const date = document.createElement('time');
  date.dateTime = post.published_at;
  date.textContent = new Date(post.published_at).toLocaleString('ru-RU', { dateStyle: 'long', timeStyle: 'short' });
  const body = document.createElement('p');
  body.className = 'post-body';
  body.textContent = post.body;
  article.append(title, date, body);
  if (post.post_photos?.length) {
    const photos = document.createElement('div');
    photos.className = 'post-photos';
    for (const photo of [...post.post_photos].sort((a, b) => a.position - b.position)) {
      const image = document.createElement('img');
      image.src = photoUrl(post.id, photo.position);
      image.alt = photo.alt_text || '';
      image.loading = 'lazy';
      image.decoding = 'async';
      photos.append(image);
    }
    article.append(photos);
  }
  article.append(createCommentSection(post.id));
  return article;
}

async function loadPosts() {
  more.disabled = true;
  status.textContent = 'Загрузка…';
  try {
    const { posts } = await requestPosts({ page });
    list.append(...posts.map(createPost));
    status.textContent = page === 0 && !posts.length
      ? 'Пока нет опубликованных постов.'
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
