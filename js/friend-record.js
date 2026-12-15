// Both views use the same three server counters. Never manufacture 0 on a failed read.
import { socialText as t } from './social-locale.js';
const requests = new WeakMap();

export function clearRecord(element) {
  if (!element) return;
  requests.delete(element);
  element.hidden = true;
  element.textContent = '';
}

export async function showRecord(element, load, personal = false) {
  if (!element) return;
  const request = {};
  requests.set(element, request);
  element.hidden = false;
  element.textContent = t('Загружаем счёт…', 'Loading scores…');
  try {
    const { data, error } = await load();
    if (requests.get(element) !== request) return;
    if (error || !data || ![data.wins, data.draws, data.losses].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw Error('Score unavailable');
    }
    const { wins, draws, losses } = data;
    const scope = personal ? t('Крестики-нолики с друзьями', 'Tic-tac-toe with friends') : t('Наши партии', 'Head-to-head');
    const scores = wins + draws + losses
      ? t(`Победы ${wins}, ничьи ${draws}, поражения ${losses}`, `Wins ${wins}, draws ${draws}, losses ${losses}`)
      : t('Пока нет завершённых партий', 'No completed matches yet');
    element.textContent = scope + ' — ' + scores;
  } catch {
    if (requests.get(element) === request) element.textContent = t('Счёт пока недоступен.', 'Scores are unavailable.');
  }
}
