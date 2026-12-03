import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getDatabase,ref,onValue,query,orderByChild,equalTo} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { defaultLinks, isLinkColor, linkForeground, safeHttps, sortedLinks } from './links.js';
const app=initializeApp({apiKey:'AIzaSyDcsvb23Ew8ujucXauYVXUrovoUkzgT760',authDomain:'ndnmdnm-4a4da.firebaseapp.com',databaseURL:'https://ndnmdnm-4a4da-default-rtdb.europe-west1.firebasedatabase.app',projectId:'ndnmdnm-4a4da',appId:'1:992915207854:web:8701cd5e381d00e0031f3f'},'cms');


const database = getDatabase(app);
const title = document.getElementById('siteTitle');
const description = document.getElementById('siteDescription');
onValue(ref(database, 'site'), snapshot => {
  const settings = snapshot.val();
  if (!settings) return;
  if (title) title.textContent = settings.title;
  if (description) description.textContent = settings.description;
  if (/^#[0-9a-f]{6}$/i.test(settings.color)) {
    document.documentElement.style.setProperty('--lilac', settings.color);
  }
}, error => console.warn('CMS', error));

const links = document.getElementById('publicLinks');
if (links) {
  const fallback = [...links.children];
  let initialized = false;
  let visibleItems;

  function renderLinks() {
    if (!initialized) {
      links.replaceChildren(...fallback);
      return;
    }
    if (visibleItems === undefined) return;

    const cards = [];
    for (const [id, link] of sortedLinks(visibleItems)) {
      const url = safeHttps(link.url);
      if (!url || link.visible !== true) continue;
      const card = document.createElement('a');
      card.className = 'link';
      if (Object.hasOwn(defaultLinks, id)) card.classList.add(id);
      if (isLinkColor(link.color)) {
        card.style.backgroundColor = link.color;
        card.style.color = linkForeground(link.color);
        card.classList.add('custom-link-color');
      }
      card.href = url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';

      const icon = document.createElement('div');
      icon.className = 'ico';
      icon.textContent = link.icon || '🔗';
      const text = document.createElement('div');
      const title = document.createElement('b');
      title.textContent = link.title;
      const description = document.createElement('span');
      description.textContent = link.description || '';
      text.append(title, description);
      card.append(icon, text);
      cards.push(card);
    }
    if (!cards.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Пока нет открытых ссылок.';
      cards.push(empty);
    }
    links.replaceChildren(...cards);
  }

  onValue(ref(database, 'links/initialized'), snapshot => {
    initialized = snapshot.val() === true;
    renderLinks();
  }, error => console.warn('Links initialization', error));

  onValue(query(ref(database, 'links/items'), orderByChild('visible'), equalTo(true)), snapshot => {
    visibleItems = snapshot.val() ?? {};
    renderLinks();
  }, error => console.warn('Public links', error));
}
