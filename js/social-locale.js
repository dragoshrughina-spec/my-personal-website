// Explicit UI preference only. Never derive locale from an account or send it off-device.
export const LANGUAGE_KEY = 'dsv-language';
export const LANGUAGE_EVENT = 'dsv:languagechange';
const valid = value => value === 'ru' || value === 'en';
let preference = null;
try {
  const saved = globalThis.localStorage?.getItem(LANGUAGE_KEY);
  if (valid(saved)) preference = saved;
} catch { /* Storage may be disabled. The in-memory switch still works. */ }

export function getLanguage() {
  return preference || (/^en(?:-|$)/i.test(globalThis.navigator?.language || '') ? 'en' : 'ru');
}
export function socialText(ru, en) { return getLanguage() === 'en' ? en : ru; }

const menuLabels = new Map([
  ['index.html', ['Привет', 'Home']], ['links.html', ['Ссылки', 'Links']],
  ['games.html', ['Сыграть', 'Games']], ['posts.html', ['Посты', 'Posts']],
  ['chats.html', ['Чаты', 'Chats']], ['friends.html', ['Друзья', 'Friends']],
  ['pixel.html', ['Pixel Battle', 'Pixel Battle']], ['button.html', ['Кнопка', 'Button']],
  ['chess.html', ['Шахматы', 'Chess']]
]);

export function localizeNavigation(doc) {
  if (!doc?.querySelector) return;
  const header = doc.querySelector('header.site-navigation');
  if (!header) return;
  const language = getLanguage();
  doc.documentElement.lang = language;
  const skip = header.querySelector('.dsv-skip-link');
  if (skip) skip.textContent = socialText('Перейти к содержимому', 'Skip to content');
  const menu = header.querySelector('nav.dsv-nav-links');
  if (menu) {
    menu.setAttribute('aria-label', socialText('Разделы', 'Sections'));
    for (const link of menu.querySelectorAll('a[href]')) {
      const labels = menuLabels.get(link.getAttribute('href'));
      if (labels) link.textContent = socialText(...labels);
    }
  }
  // Keep the existing header links and their order. A keyboard-operable group
  // of two native buttons sits beside (not inside) the account link.
  let group = header.querySelector('.dsv-language');
  if (!group) {
    group = doc.createElement('div');
    group.className = 'dsv-language';
    group.setAttribute('role', 'group');
    for (const [code, label] of [['ru', 'Русский'], ['en', 'English']]) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.dataset.language = code;
      button.lang = code;
      button.textContent = code.toUpperCase();
      button.title = label;
      button.setAttribute('aria-label', label);
      button.addEventListener('click', () => setLanguage(code));
      group.append(button);
    }
    (header.querySelector('.dsv-nav-lead') || header).append(group);
  }
  group.setAttribute('aria-label', socialText('Язык интерфейса', 'Interface language'));
  for (const button of group.querySelectorAll('button[data-language]')) {
    button.setAttribute('aria-pressed', String(button.dataset.language === language));
  }
}

const attrs = [['','textContent'], ['-aria-label','aria-label'], ['-placeholder','placeholder'], ['-title','title']];
const originals = new WeakMap();
// Only static, explicitly marked interface strings. Do not scan user text,
// replace a control's children, or overwrite a label repurposed by a renderer.
export function localizeInterface(doc = globalThis.document) {
  if (!doc?.documentElement || !doc.querySelectorAll) return;
  const lang = getLanguage();
  doc.documentElement.lang = lang;
  for (const [suffix, prop] of attrs) {
    const text = !suffix;
    for (const el of doc.querySelectorAll('[data-en'+suffix+']')) {
      if (text && el.childElementCount) continue;
      const current = text ? el.textContent : el.getAttribute(prop);
      let baseline = originals.get(el);
      if (!baseline) { baseline = new Map(); originals.set(el, baseline); }
      const en = el.getAttribute('data-en'+suffix);
      if (!baseline.has(prop)) baseline.set(prop, el.getAttribute('data-ru'+suffix) ?? current);
      const ru = el.getAttribute('data-ru'+suffix) ?? baseline.get(prop);
      if (current !== ru && current !== en) continue;
      const next = lang === 'en' ? en : ru;
      if (next === current) continue;
      if (text) el.textContent = next;
      else if (next === null) el.removeAttribute(prop);
      else el.setAttribute(prop,next);
    }
  }
  localizeNavigation(doc);
}

function notify() {
  localizeInterface();
  globalThis.window?.dispatchEvent(new CustomEvent(LANGUAGE_EVENT, {detail:{language:getLanguage()}}));
}
export function setLanguage(language) {
  if (!valid(language)) return false;
  const previous = getLanguage();
  preference = language;
  try { globalThis.localStorage?.setItem(LANGUAGE_KEY, language); } catch { /* Session only. */ }
  if (previous !== language) notify();
  return true;
}
if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.addEventListener) {
  // Non-async module scripts run after markup parsing. An early dynamic import
  // can see a loading document: retry once parsing has finished.
  localizeInterface();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => localizeInterface(), {once:true});
  window.addEventListener('storage', e => {
    if ((e.key !== LANGUAGE_KEY && e.key !== null) || (e.newValue !== null && !valid(e.newValue))) return;
    const previous = getLanguage();
    preference = e.newValue;
    if (previous !== getLanguage()) notify();
  });
}
