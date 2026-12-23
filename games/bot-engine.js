const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
export const levels = ['easy', 'medium', 'impossible'];
const opposite = mark => mark === 'X' ? 'O' : 'X';

export function settings(raw) {
  return {
    difficulty: levels.includes(raw?.difficulty) ? raw.difficulty : 'medium',
    first: ['player', 'bot'].includes(raw?.first) ? raw.first : 'random',
    mode: raw?.mode === 'single' ? 'single' : 'match',
    rounds: [3, 5, 7, 10].includes(raw?.rounds) ? raw.rounds : 5,
  };
}

export function statistics(raw) {
  const totals = {};
  for (const level of levels) {
    const row = totals[level] = {};
    for (const key of ['won', 'lost', 'drawn', 'matches', 'victories']) {
      const n = raw?.[level]?.[key];
      row[key] = Number.isSafeInteger(n) && n >= 0 ? n : 0;
    }
  }
  return totals;
}

function win(board) {
  return lines.find(([a,b,c]) => board[a] && board[a] === board[b] && board[a] === board[c]);
}

function threat(board, mark) {
  for (const line of lines) {
    const cell = line.find(i => !board[i]);
    if (cell !== undefined && line.every(i => i === cell || board[i] === mark)) return cell;
  }
}

// Negamax. Weight a terminal loss by remaining cells plus one, so that a
// forced win is taken as soon as possible. The cache holds no account data.
const cache = new Map();
function solve(board, mark) {
  const key = mark + board.join('.');
  if (cache.has(key)) return cache.get(key);
  const empty = board.filter(x => !x).length;
  if (win(board)) return { value: -empty - 1 };
  if (!empty) return { value: 0 };
  let best = { value: -Infinity };
  for (const i of [4,0,2,6,8,1,3,5,7]) {
    if (board[i]) continue;
    board[i] = mark;
    const value = -solve(board, opposite(mark)).value;
    board[i] = '';
    if (value > best.value) best = { value, i };
  }
  cache.set(key, best);
  return best;
}

export function chooseMove(board, mark, level, random = Math.random) {
  if (win(board) || !board.includes('')) return null;
  if (level === 'impossible') return solve([...board], mark).i;
  if (level === 'medium') {
    const choice = threat(board, mark) ?? threat(board, opposite(mark)) ?? (!board[4] ? 4 : undefined);
    if (choice !== undefined) return choice;
  }
  const free = board.flatMap((v, i) => v ? [] : [i]);
  return free[Math.floor(random() * free.length)];
}

export class BotMatch {
  constructor(options, random = Math.random) {
    this.options = settings(options);
    const { first, mode, rounds } = this.options;
    this.limit = mode === 'single' ? 1 : rounds;
    this.player = (first === 'random' ? random() < 0.5 : first === 'player') ? 'X' : 'O';
    this.round = 1;
    this.points = { player: 0, bot: 0, draws: 0 };
    this.startRound();
  }

  get complete() { return !!this.outcome && this.round === this.limit; }
  get remaining() { return this.limit - this.round; }
  get playerTurn() { return !this.outcome && this.turn === this.player; }
  get started() { return this.round > 1 || this.board.includes(this.player); }
  get champion() {
    if (!this.complete) return null;
    const { player, bot } = this.points;
    return player === bot ? 'drawn' : player > bot ? 'won' : 'lost';
  }

  startRound() {
    if (this.complete) return;
    if (this.outcome) {
      this.player = opposite(this.player);
      this.round++;
    }
    this.board = Array(9).fill('');
    this.line = [];
    this.outcome = null;
    this.turn = 'X';
  }

  move(cell, actor, stats) {
    if (this.outcome || actor !== this.turn || this.board[cell] !== '') return false;
    this.board[cell] = actor;
    this.line = win(this.board) || [];
    this.turn = opposite(actor);
    if (this.line.length) this.outcome = actor === this.player ? 'won' : 'lost';
    else if (!this.board.includes('')) this.outcome = 'drawn';
    if (!this.outcome) return true;

    const row = stats[this.options.difficulty];
    row[this.outcome]++;
    if (this.outcome === 'drawn') {
      this.points.draws++;
      this.points.player += 0.5;
      this.points.bot += 0.5;
    } else this.points[this.outcome === 'won' ? 'player' : 'bot']++;
    if (this.complete && this.limit > 1) {
      row.matches++;
      if (this.champion === 'won') row.victories++;
    }
    return true;
  }
}

// Only the board and current turn. No bot, storage, account or rating hooks.
export class LocalRound {
  constructor() {
    this.board = Array(9).fill('');
    this.turn = 'X';
    this.line = [];
    this.result = null;
  }
  move(index) {
    if (this.result || !Number.isInteger(index) || index < 0 || index >= 9 || this.board[index]) return false;
    this.board[index] = this.turn;
    this.line = win(this.board) || [];
    if (this.line.length) this.result = this.turn;
    else if (!this.board.includes('')) this.result = 'draw';
    else this.turn = opposite(this.turn);
    return true;
  }
}
