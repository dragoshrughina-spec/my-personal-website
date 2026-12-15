import { getDatabase, ref, onValue, set } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js';
import { onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { auth, ownerId } from './community-admin.js?v=42-record';
import { connectLinksEditor } from './admin-links.js';
import { connectPostsEditor } from './admin-posts.js?v=photos-2';

const database = getDatabase(auth.app);
const site = ref(database, 'site');
const showLinksEditor = connectLinksEditor(database);
const showPostsEditor = connectPostsEditor();
const byId = id => document.getElementById(id);
const editor = byId('editor');
const save = byId('save');
const status = byId('message');
const fields = ['title', 'description', 'color'];
const defaults = {
  title: 'Я ДРАГОШ',
  description: "Мне просто нечего делать, поэтому я создал этот сайт. Он чисто МОЙ, и здесь я буду делать всё, что душе угодно.\n\nСо временем, в течение года, я превращу этот сайт в какой-то лютый бред.\n\nЧто здесь будет дальше? Я и сам не знаю.\n\nКороче, добро пожаловать. Мяу.",
  color: '#c9b8ff'
};
let stop;

onAuthStateChanged(auth, user => {
  stop?.();
  save.disabled = true;
  const isOwner = user?.uid === ownerId;
  showLinksEditor(isOwner);
  showPostsEditor(isOwner ? user : null);
  editor.hidden = !isOwner;
  if (!isOwner) return;
  status.textContent = 'Загрузка…';
  stop = onValue(site, snapshot => {
    const settings = snapshot.val() || defaults;
    for (const key of fields) byId(key).value = settings[key];
    save.disabled = false;
    status.textContent = 'Можно редактировать';
  }, error => { status.textContent = 'Ошибка чтения: ' + error.code; }, { onlyOnce: true });
});

editor.onsubmit = async event => {
  event.preventDefault();
  if (auth.currentUser?.uid !== ownerId || save.disabled) return;
  save.disabled = true;
  try {
    await set(site, Object.fromEntries(fields.map(key => [key, byId(key).value])));
    status.textContent = 'Опубликовано!';
  } catch (error) {
    status.textContent = 'Ошибка сохранения: ' + error.code;
  } finally {
    save.disabled = auth.currentUser?.uid !== ownerId;
  }
};

byId('logout').onclick = () => signOut(auth);
