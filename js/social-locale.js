// Only local interface labels. Profile names and user content are never translated.
export function socialText(ru, en) {
  const language = globalThis.navigator?.language || 'ru';
  return /^en(?:-|$)/i.test(language) ? en : ru;
}

// Public pages and the smaller Multiplayer menu share the same destinations.
// Limit changes to the site header, even when authors use the same words.
const menuLabels = new Map([
  ['index.html', 'Home'], ['links.html', 'Links'], ['games.html', 'Games'],
  ['posts.html', 'Posts'], ['chats.html', 'Chats'], ['friends.html', 'Friends'],
  ['pixel.html', 'Pixel Battle'], ['button.html', 'Button'], ['chess.html', 'Chess']
]);

export function localizeNavigation(doc) {
  const header = doc.querySelector('header.site-navigation');
  if (!header) return;
  doc.documentElement.lang = socialText('ru', 'en');
  if (doc.documentElement.lang !== 'en') return;
  const skip = header.querySelector('.dsv-skip-link');
  if (skip) skip.textContent = 'Skip to content';
  const menu = header.querySelector('nav.dsv-nav-links');
  if (!menu) return;
  menu.setAttribute('aria-label', 'Sections');
  for (const link of menu.querySelectorAll('a[href]')) {
    const label = menuLabels.get(link.getAttribute('href'));
    if (label) link.textContent = label;
  }
}
