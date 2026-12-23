import { client } from './community-session.js';
import { friendsRpc, observeFriendsAuth } from './friend-session.js';
import { clearRecord, showRecord } from './friend-record.js';
import { socialText as t } from './social-locale.js';

const CHESS_HANDLE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const nonNegInt = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const posInt = value => Number.isSafeInteger(value) && value >= 1 ? value : null;

export function parseButtonStats(response) {
  if (!response || response.error || !response.data || typeof response.data !== 'object') {
    return { status: 'unavailable' };
  }
  const clicks = nonNegInt(response.data.mine);
  if (clicks === null) return { status: 'unavailable' };
  const place = response.data.place === null || response.data.place === undefined
    ? null
    : posInt(response.data.place);
  if (response.data.place !== null && response.data.place !== undefined && place === null) {
    return { status: 'unavailable' };
  }
  return { status: 'ok', clicks, place };
}

export function parseFriendMatches(response) {
  if (!response || response.error || !response.data || typeof response.data !== 'object') {
    return { status: 'unavailable' };
  }
  const wins = nonNegInt(response.data.wins);
  const draws = nonNegInt(response.data.draws);
  const losses = nonNegInt(response.data.losses);
  if (wins === null || draws === null || losses === null) {
    return { status: 'unavailable' };
  }
  return { status: 'ok', wins, draws, losses, total: wins + draws + losses };
}

export function parseBattleshipStats(response) {
  if (!response || response.error || !response.data || typeof response.data !== 'object') {
    return { status: 'unavailable' };
  }
  const wins = nonNegInt(response.data.wins);
  const losses = nonNegInt(response.data.losses);
  const abandoned = nonNegInt(response.data.abandoned ?? 0);
  if (wins === null || losses === null || abandoned === null) {
    return { status: 'unavailable' };
  }
  return { status: 'ok', wins, losses, abandoned, total: wins + losses + abandoned };
}

export function readLocalChessHandles(userId, storage) {
  if (!userId || !storage) return { chesscom: null, lichess: null };
  try {
    const raw = storage.getItem('dragos.chess.' + userId);
    if (!raw) return { chesscom: null, lichess: null };
    const parsed = JSON.parse(raw);
    const clean = val => (typeof val === 'string' && CHESS_HANDLE_RE.test(val.trim()) ? val.trim() : null);
    return {
      chesscom: clean(parsed?.chesscom),
      lichess: clean(parsed?.lichess),
    };
  } catch {
    return { chesscom: null, lichess: null };
  }
}

function makeEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function metricCell(label, value, muted = false) {
  const box = makeEl('div', 'player-stat-metric' + (muted ? ' is-muted' : ''));
  box.append(makeEl('dt', '', label), makeEl('dd', '', value));
  return box;
}

function renderCard(card, { icon, title, scope, metrics, note, noteTone, href, linkText }) {
  card.replaceChildren();
  const head = makeEl('div', 'player-stat-card-head');
  const titleWrap = makeEl('div', 'player-stat-card-title-wrap');
  const iconEl = makeEl('span', 'player-stat-icon', icon);
  iconEl.setAttribute('aria-hidden', 'true');
  const titleEl = makeEl('h3', 'player-stat-title', title);
  titleWrap.append(iconEl, titleEl);
  head.append(titleWrap);
  if (scope) head.append(makeEl('span', 'player-stat-scope', scope));
  card.append(head);

  if (Array.isArray(metrics) && metrics.length) {
    const dl = makeEl('dl', 'player-stat-metrics');
    for (const m of metrics) dl.append(metricCell(m.label, m.value, m.muted));
    card.append(dl);
  }
  if (note) {
    const p = makeEl('p', 'player-stat-note' + (noteTone ? ' is-' + noteTone : ''), note);
    card.append(p);
  }
  if (href && linkText) {
    const link = makeEl('a', 'player-stat-link', linkText);
    link.href = href;
    card.append(link);
  }
}

function getChessStorage() {
  try {
    const offline = Boolean(document.querySelector('[data-demo-banner]'));
    return offline ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function initProfileStatistics() {
  const panel = document.getElementById('mineStats');
  if (!panel || !client) return;

  const cardsRoot = document.getElementById('mineStatsCards');
  const legacyLine = panel.querySelector(':scope > p');
  const matches = document.getElementById('mineMatches');

  const cardNodes = cardsRoot ? {
    button: cardsRoot.querySelector('[data-stat-game="button"]'),
    xo: cardsRoot.querySelector('[data-stat-game="xo"]'),
    battleship: cardsRoot.querySelector('[data-stat-game="battleship"]'),
    chess: cardsRoot.querySelector('[data-stat-game="chess"]'),
  } : null;

  function renderLoadingCards() {
    if (!cardNodes) return;
    const loading = t('Загрузка…', 'Loading…');
    if (cardNodes.button) {
      renderCard(cardNodes.button, {
        icon: '🟡',
        title: t('Кнопка бессмысленности', 'The Pointless Button'),
        scope: t('Общий рейтинг', 'Global board'),
        note: loading,
        href: 'button.html',
        linkText: t('Открыть игру →', 'Open game →'),
      });
    }
    if (cardNodes.xo) {
      renderCard(cardNodes.xo, {
        icon: '✕◯',
        title: t('Крестики-нолики', 'Tic-Tac-Toe'),
        scope: t('Партии с друзьями', 'Friends matches'),
        note: loading,
        href: 'friends.html',
        linkText: t('К друзьям →', 'Go to Friends →'),
      });
    }
    if (cardNodes.battleship) {
      renderCard(cardNodes.battleship, {
        icon: '⚓',
        title: t('Морской бой', 'Battleship'),
        scope: t('Личный счёт', 'Personal record'),
        note: loading,
        href: 'battleship.html',
        linkText: t('Открыть игру →', 'Open game →'),
      });
    }
    if (cardNodes.chess) {
      renderCard(cardNodes.chess, {
        icon: '♟️',
        title: t('Шахматы', 'Chess'),
        scope: t('Внешние профили', 'External profiles'),
        note: loading,
        href: 'chess.html',
        linkText: t('Профили и рейтинги →', 'Profiles & ratings →'),
      });
    }
  }

  let version = 0;
  let renderCurrent = null;
  window.addEventListener('dsv:languagechange', () => renderCurrent?.());
  observeFriendsAuth(client, (event, session) => {
    const current = ++version;
    renderCurrent = null;
    const userId = session?.user?.id || null;
    panel.hidden = !userId || event === 'SIGNED_OUT';
    if (legacyLine) legacyLine.textContent = '';
    clearRecord(matches);
    if (panel.hidden) {
      if (cardNodes) {
        for (const node of Object.values(cardNodes)) node?.replaceChildren();
      }
      return;
    }

    // Simplified preview/auth/account.html fallback (no #mineStatsCards container).
    if (!cardNodes) {
      if (legacyLine) legacyLine.textContent = t('Загрузка…', 'Loading…');
      setTimeout(async () => {
        if (current !== version) return;
        void showRecord(matches, () => friendsRpc(client, 'friend_match_record', {}), true);
        try {
          const response = await friendsRpc(client, 'button_stats', {});
          if (current !== version) return;
          const parsed = parseButtonStats(response);
          if (parsed.status !== 'ok') throw Error('Unavailable');
          if (legacyLine) {
            legacyLine.textContent =
              t('Нажатия: ', 'Clicks: ') + parsed.clicks + t(' · Место: ', ' · Rank: ') + (parsed.place ?? '—');
          }
        } catch {
          if (current === version && legacyLine) {
            legacyLine.textContent = t('Не удалось загрузить статистику.', 'Statistics unavailable.');
          }
        }
      }, 0);
      return;
    }

    renderCurrent = renderLoadingCards;
    renderCurrent();
    setTimeout(async () => {
      if (current !== version) return;

      // Read the signed-in player only. An unrated profile has no row in the local ledger.
      const safeRpc = (name, args = {}) =>
        friendsRpc(client, name, args).catch(() => ({ data: null, error: { code: 'UNAVAILABLE' } }));

      const [buttonRes, xoRes, seaRes, ratingRes] = await Promise.all([
        safeRpc('button_stats', {}),
        safeRpc('friend_match_record', {}),
        safeRpc('battleship', { p_action: 'stats' }),
        (client.roomAdmission === 'game_room' || client.chessAdmission === 'chess_room') ? safeRpc('native_chess_rating') : null,
      ]);
      if (current !== version) return;


      renderCurrent = () => {
      if (cardNodes.chess) {
        const handles = readLocalChessHandles(userId, getChessStorage());
        const rating = ratingRes?.error ? undefined : ratingRes?.data?.rating;
        const rated = Number.isSafeInteger(rating);
        const chessMetrics = [
          {
            label: 'Chess.com',
            value: handles.chesscom || t('Не привязан', 'Not linked'),
            muted: !handles.chesscom,
          },
          {
            label: 'Lichess',
            value: handles.lichess || t('Не привязан', 'Not linked'),
            muted: !handles.lichess,
          },
          {
            label: t('Рейтинг на сайте', 'Site rating'),
            value: rated ? String(rating) : rating === null ? t('Нет партий', 'Unrated') : t('Недоступен', 'Unavailable'),
            muted: !rated,
          },
        ];
        renderCard(cardNodes.chess, {
          icon: '♟️',
          title: t('Шахматы', 'Chess'),
          scope: t('Личный рейтинг', 'Personal rating'),
          metrics: chessMetrics,
          note: handles.chesscom || handles.lichess
            ? t('Рейтинги Chess.com и Lichess открываются на странице шахмат.', 'Open Chess to view live Chess.com / Lichess ratings.')
            : t('Для игры на сайте внешние аккаунты не нужны.', 'No external accounts are needed to play here.'),
          href: 'chess.html',
          linkText: t('Профили и рейтинги →', 'Profiles & ratings →'),
        });
      }

      const btn = parseButtonStats(buttonRes);
      if (cardNodes.button) {
        if (btn.status === 'ok') {
          renderCard(cardNodes.button, {
            icon: '🟡',
            title: t('Кнопка бессмысленности', 'The Pointless Button'),
            scope: t('Общий рейтинг', 'Global board'),
            metrics: [
              {
                label: t('Место', 'Rank'),
                value: btn.place !== null ? '#' + btn.place : t('Без места', 'Unranked'),
                muted: btn.place === null,
              },
              {
                label: t('Нажатия', 'Clicks'),
                value: String(btn.clicks),
              },
            ],
            href: 'button.html',
            linkText: t('Открыть игру →', 'Open game →'),
          });
        } else {
          renderCard(cardNodes.button, {
            icon: '🟡',
            title: t('Кнопка бессмысленности', 'The Pointless Button'),
            scope: t('Общий рейтинг', 'Global board'),
            note: t('Нет данных', 'No data'),
            noteTone: 'muted',
            href: 'button.html',
            linkText: t('Открыть игру →', 'Open game →'),
          });
        }
      }

      const xo = parseFriendMatches(xoRes);
      if (cardNodes.xo) {
        if (xo.status === 'ok') {
          renderCard(cardNodes.xo, {
            icon: '✕◯',
            title: t('Крестики-нолики', 'Tic-Tac-Toe'),
            scope: t('Партии с друзьями', 'Friends matches'),
            metrics: xo.total > 0
              ? [
                  { label: t('Победы', 'Wins'), value: String(xo.wins) },
                  { label: t('Ничьи', 'Draws'), value: String(xo.draws) },
                  { label: t('Поражения', 'Losses'), value: String(xo.losses) },
                ]
              : [],
            note: xo.total === 0
              ? t('Пока нет завершённых партий с друзьями.', 'No completed friend matches yet.')
              : t('Учитываются только завершённые партии с друзьями.', 'Counts completed matches with friends only.'),
            href: 'friends.html',
            linkText: t('К друзьям →', 'Go to Friends →'),
          });
        } else {
          renderCard(cardNodes.xo, {
            icon: '✕◯',
            title: t('Крестики-нолики', 'Tic-Tac-Toe'),
            scope: t('Партии с друзьями', 'Friends matches'),
            note: t('Нет данных', 'No data'),
            noteTone: 'muted',
            href: 'friends.html',
            linkText: t('К друзьям →', 'Go to Friends →'),
          });
        }
      }

      const sea = parseBattleshipStats(seaRes);
      if (cardNodes.battleship) {
        if (sea.status === 'ok') {
          renderCard(cardNodes.battleship, {
            icon: '⚓',
            title: t('Морской бой', 'Battleship'),
            scope: t('Личный счёт', 'Personal record'),
            metrics: sea.total > 0
              ? [
                  { label: t('Победы', 'Wins'), value: String(sea.wins) },
                  { label: t('Поражения', 'Losses'), value: String(sea.losses) },
                  { label: t('Прерваны', 'Abandoned'), value: String(sea.abandoned) },
                ]
              : [],
            note: sea.total === 0
              ? t('Пока нет завершённых партий.', 'No completed matches yet.')
              : '',
            href: 'battleship.html',
            linkText: t('Открыть игру →', 'Open game →'),
          });
        } else {
          renderCard(cardNodes.battleship, {
            icon: '⚓',
            title: t('Морской бой', 'Battleship'),
            scope: t('Личный счёт', 'Personal record'),
            note: t('Нет данных', 'No data'),
            noteTone: 'muted',
            href: 'battleship.html',
            linkText: t('Открыть игру →', 'Open game →'),
          });
        }
      }
      };
      renderCurrent();
    }, 0);
  });
}

if (typeof document !== 'undefined') {
  initProfileStatistics();
}
