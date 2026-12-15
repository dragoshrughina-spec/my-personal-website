// Only local interface labels. Profile names and user content are never translated.
export function socialText(ru, en) {
  const language = globalThis.navigator?.language || 'ru';
  return /^en(?:-|$)/i.test(language) ? en : ru;
}
