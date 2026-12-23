import { BotMatch, chooseMove, levels, statistics } from './bot-engine.js';
import { socialText as t } from '../js/social-locale.js';

const get = id => document.getElementById(id);
const panel = get('soloPanel');
const board = get('board');
const options = {
  difficulty: get('botDifficulty'), first: get('botFirst'),
  mode: get('botMode'), rounds: get('botRounds'),
};
const labels = {
  won: t('Твоя победа!', 'You won!'),
  lost: t('Бот победил', 'Bot won'),
  drawn: t('Ничья', 'Draw'),
};
const glyph = mark => mark === 'X' ? '✕' : '◯';
const points = n => String(n).replace('.', t(',', '.'));

const lang = t('ru', 'en');
panel.lang = lang;
document.documentElement.lang = lang;
if (lang === 'en') {
  document.title = 'Tic-Tac-Toe · DRAGOSVSEGDA';
  for (const node of document.querySelectorAll('[data-en]')) node.textContent = node.dataset.en;
  for (const node of document.querySelectorAll('[data-en-placeholder]')) node.setAttribute('placeholder', node.dataset.enPlaceholder);
  for (const node of document.querySelectorAll('[data-en-aria-label]')) node.setAttribute('aria-label', node.dataset.enAriaLabel);
}
board.setAttribute('aria-label', t('Игровое поле', 'Board'));
const cells = Array.from({ length: 9 }, (_, i) => {
  const cell = document.createElement('button');
  cell.type = 'button';
  cell.addEventListener('click', () => {
    if (match.playerTurn && !panel.hidden) play(i);
  });
  board.append(cell);
  return cell;
});

let match, stats, timer, storageKey, store;
function read() {
  try { return store && JSON.parse(store.getItem(storageKey)) || {}; }
  catch { return {}; }
}

function persist() {
  if (!store) return;
  try {
    store.setItem(storageKey, JSON.stringify({ options: match.options, stats }));
  } catch {
    store = null;
  }
}

function renderStats() {
  get('botStorage').textContent = !store
    ? t('Только до закрытия страницы.', 'Only until you leave this page.')
    : t('Локальная статистика в этом браузере. Без рейтинга.', 'Local to this browser. Unranked.');
  const list = get('botStats');
  list.replaceChildren();
  for (const [i, level] of levels.entries()) {
    const row = stats[level];
    const title = document.createElement('h3');
    title.textContent = options.difficulty.options[i].textContent;
    const games = document.createElement('p');
    games.textContent = t(
      'Побед ' + row.won + ' · Поражений ' + row.lost + ' · Ничьих ' + row.drawn,
      'Wins ' + row.won + ' · Losses ' + row.lost + ' · Draws ' + row.drawn
    );
    const series = document.createElement('p');
    series.textContent = t(
      'Соревнования · побед ' + row.victories + ' из ' + row.matches,
      'Competitions · won ' + row.victories + ' of ' + row.matches
    );
    list.append(title, games, series);
  }
}

function syncOptions() {
  for (const [key, select] of Object.entries(options)) select.value = String(match.options[key]);
  options.rounds.disabled = match.limit === 1;
}

function render() {
  const { player, limit, round, remaining, outcome, complete } = match;
  get('botRound').hidden = limit === 1;
  get('botRound').textContent = t(
    'Раунд ' + round + ' из ' + limit + ' · Осталось ' + remaining,
    'Round ' + round + ' of ' + limit + ' · Remaining ' + remaining
  );
  get('botPlayer').textContent = t('Ты', 'You') + ' (' + glyph(player) + ')';
  get('botOpponent').textContent = t('Бот', 'Bot') + ' (' + glyph(player === 'X' ? 'O' : 'X') + ')';
  get('sp').textContent = points(match.points.player);
  get('sd').textContent = match.points.draws;
  get('sb').textContent = points(match.points.bot);
  let status = labels[outcome] || (match.playerTurn ? t('Твой ход', 'Your move') : t('Бот думает…', 'Bot is thinking…'));
  if (complete && limit > 1) status += t(' · Итог соревнования — ', ' · Final result — ') + labels[match.champion];
  get('status').textContent = status;
  get('again').textContent = complete ? t('Реванш', 'Rematch')
    : outcome ? t('Следующий раунд', 'Next round') : t('Начать заново', 'Restart');
  cells.forEach((cell, i) => {
    const mark = match.board[i];
    cell.className = 'cell' + (mark ? ' ' + mark.toLowerCase() : '') + (match.line.includes(i) ? ' win' : '');
    cell.textContent = mark ? glyph(mark) : '';
    cell.setAttribute('aria-label', t('Клетка ', 'Cell ') + (i + 1) + ', ' + (mark || t('свободна', 'empty')));
    cell.disabled = !!mark || !match.playerTurn;
  });
  schedule();
}

function play(i) {
  if (!match.move(i, match.turn, stats)) return;
  if (match.outcome) {
    persist();
    renderStats();
  }
  render();
}

function schedule() {
  clearTimeout(timer);
  if (panel.hidden || document.hidden || match.outcome || match.playerTurn) return;
  const round = match.board;
  timer = setTimeout(() => {
    if (round !== match.board || panel.hidden || document.hidden || match.outcome || match.playerTurn) return;
    play(chooseMove(round, match.turn, match.options.difficulty));
  }, 450);
}

new MutationObserver(schedule).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
document.addEventListener('visibilitychange', schedule);
get('again').addEventListener('click', () => {
  if (match.complete) match = new BotMatch(match.options);
  else match.startRound();
  render();
});

for (const [key, select] of Object.entries(options)) {
  select.addEventListener('change', () => {
    const value = key === 'rounds' ? Number(select.value) : select.value;
    if (value === match.options[key]) return;
    if (match.limit > 1 && match.started && !match.complete && !confirm(t(
      'Начать новую игру с этими настройками? Счёт текущего соревнования сбросится.',
      'Start a new game with these settings? The competition score will reset.'
    ))) {
      syncOptions();
      return;
    }
    match = new BotMatch({ ...match.options, [key]: value });
    syncOptions();
    persist();
    renderStats();
    render();
  });
}

function switchAccount(id) {
  const key = id === undefined ? null : 'dragos.bot.v1.' + (id || 'guest');
  if (key === storageKey) return;
  storageKey = key;
  try { store = key && (id ? localStorage : sessionStorage); }
  catch { store = null; }
  const saved = read();
  stats = statistics(saved.stats);
  match = new BotMatch(saved.options);
  get('botRecord').open = false;
  syncOptions();
  renderStats();
  render();
}

// Until the shared session resolves (or offline), keep only ephemeral results.
switchAccount(undefined);
import('../js/community-session.js').then(({ client }) => {
  client.auth.onAuthStateChange((event, session) => {
    switchAccount(event === 'SIGNED_OUT' ? null : session?.user?.id ?? null);
  });
}).catch(() => { /* The bot also works without the account service. */ });
