import { LocalRound } from './bot-engine.js';
import { socialText as t } from '../js/social-locale.js';

const el = id => document.getElementById(id);
const panel = el('localPanel');
let round = new LocalRound();

// A share link or room restored after a reload must reveal the same online branch
// as an explicit click. Switching panels never resets a local game or submits a move.
function revealFriendChoices(open) {
  el('friendModes').hidden = !open;
  el('netMode').setAttribute('aria-expanded', String(open));
}
export function selectXoView(view) {
  const friends = view !== 'bot';
  revealFriendChoices(friends);
  el('soloMode').setAttribute('aria-pressed', String(!friends));
  el('soloPanel').hidden = friends;
  panel.hidden = view !== 'local';
  el('netPanel').hidden = view !== 'online';
  el('localMode').setAttribute('aria-pressed', String(view === 'local'));
  el('onlineMode').setAttribute('aria-pressed', String(view === 'online'));
  document.dispatchEvent(new Event('xo-viewchange'));
}

for (const [id,view] of [['soloMode','bot'],['localMode','local'],['onlineMode','online']]) {
  el(id).addEventListener('click', () => selectXoView(view));
}

// Folding the chooser is not leaving the room, making a move, or switching opponent.
el('netMode').addEventListener('click', () => {
  if (!el('soloPanel').hidden) selectXoView('friends');
  else revealFriendChoices(el('friendModes').hidden);
});

const cells = Array.from({length:9}, (_,i) => {
  const cell = document.createElement('button');
  cell.type = 'button';
  cell.addEventListener('click', () => {
    if (panel.hidden || !round.move(i)) return;
    render();
    // Disabled buttons lose focus. Keep keyboard users on the next legal move.
    if (keyboard) {
      (cells.find((b,j) => j > i && !b.disabled) || cells.find(b => !b.disabled) || el('localAgain')).focus();
    }
  });
  el('localBoard').append(cell);
  return cell;
});
let keyboard=false;
panel.addEventListener('keydown', () => { keyboard=true; });
panel.addEventListener('pointerdown', () => { keyboard=false; });
el('localAgain').addEventListener('click', () => {
  round = new LocalRound();
  render();
  if (keyboard) cells[0].focus();
});

function render() {
  el('localStatus').textContent = round.result === 'draw' ? t('Ничья', 'Draw')
    : round.result ? t('Победитель: ', 'Winner: ') + round.result
    : t('Ход: ', 'Turn: ') + round.turn;
  el('localAgain').textContent = round.result ? t('Реванш', 'Play again') : t('Начать заново', 'Start over');
  cells.forEach((cell,i) => {
    const mark=round.board[i];
    cell.className='cell' + (mark ? ' '+mark.toLowerCase() : '') + (round.line.includes(i) ? ' win' : '');
    cell.textContent=mark==='X'?'✕':mark==='O'?'◯':'';
    cell.setAttribute('aria-label',t('Клетка ','Cell ')+(i+1)+', '+(mark || t('свободна','empty')));
    cell.disabled=Boolean(round.result || mark);
  });
}
render();

window.addEventListener('dsv:languagechange',render);
