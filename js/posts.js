import { photoUrl, requestPosts } from './posts-api.js?v=photos-1';
import { createCommentSection } from './post-comments.js';
import { socialText as t } from './social-locale.js';

const status = document.getElementById('postsStatus');
const list = document.getElementById('postList');
const more = document.getElementById('morePosts');
let page = 0;
let view = 'loading';
function renderLabels() {
  status.textContent = view === 'loading' ? t('Загрузка…', 'Loading…')
    : view === 'empty' ? t('Пока нет опубликованных постов.', 'No posts yet.')
    : view === 'error' ? t('Не удалось связаться с сервисом постов.', 'Could not load posts.') : '';
  more.textContent = view === 'error' ? t('Попробовать ещё раз', 'Try again') : t('Показать ещё', 'Show more');
}
window.addEventListener('dsv:languagechange', () => {
  renderLabels();
  for (const date of list.querySelectorAll('article.post > time')) date.textContent = formatDate(date.dateTime);
  for (const section of list.querySelectorAll('details.post-comments')) section.dispatchEvent(new Event('comment-language'));
});
const formatDate = iso => new Date(iso).toLocaleString(t('ru-RU','en'), { dateStyle:'long', timeStyle:'short' });

function createPost(post) {
  const article = document.createElement('article');
  article.className = 'post';
  const title = document.createElement('h2');
  title.textContent = post.title;
  const date = document.createElement('time');
  date.dateTime = post.published_at;
  date.textContent = formatDate(post.published_at);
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
  view = 'loading'; renderLabels();
  try {
    const { posts } = await requestPosts({ page });
    list.append(...posts.map(createPost));
    view = page === 0 && !posts.length ? 'empty' : 'ready';
    renderLabels();
    more.hidden = posts.length < 20;
    page += 1;
  } catch {
    view = 'error'; renderLabels();
    more.hidden = false;
  } finally {
    more.disabled = false;
  }
}

more.onclick = loadPosts;
loadPosts();
