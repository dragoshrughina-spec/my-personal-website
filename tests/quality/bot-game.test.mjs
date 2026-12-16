import test from 'node:test';
import assert from 'node:assert/strict';
import { BotMatch, settings, statistics, chooseMove } from '../../games/bot-engine.js';

test('impossible always attains the game-theoretic result in every legal position, X and O', () => {
  // Independent oracle using two 9-bit masks. Explore every legal continuation,
  // including positions the deployed strategy never reaches, stopping at wins.
  const wins = [7,56,448,73,146,292,273,84];
  const values = new Map();
  const turns = { X: 0, O: 0 };
  const won = mask => wins.some(line => (mask & line) === line);
  function visit(x, o, mark) {
    const key = x * 512 + o;
    if (values.has(key)) return values.get(key);
    let value;
    if (won(x)) value = 1;
    else if (won(o)) value = -1;
    else if ((x | o) === 511) value = 0;
    else {
      turns[mark]++;
      const board = Array.from({ length: 9 }, (_, i) => x & (1 << i) ? 'X' : o & (1 << i) ? 'O' : '');
      const outcomes = new Map();
      for (let i = 0; i < 9; i++) {
        if (board[i]) continue;
        const bit = 1 << i;
        outcomes.set(i, mark === 'X' ? visit(x | bit, o, 'O') : visit(x, o | bit, 'X'));
      }
      const move = chooseMove(Object.freeze(board), mark, 'impossible');
      value = (mark === 'X' ? Math.max : Math.min)(...outcomes.values());
      assert.equal(outcomes.get(move), value, JSON.stringify({ board, mark, move }));
    }
    values.set(key, value);
    return value;
  }
  assert.equal(visit(0, 0, 'X'), 0);
  assert.equal(values.size, 5478);
  assert.deepEqual(turns, { X: 2423, O: 2097 });
});

test('medium prioritizes wins, threats, center then a legal square, easy can miss wins', () => {
  for (const [me, other] of [['X','O'], ['O','X']]) {
    const board = [me, me, '', other, other, '', '', '', ''];
    assert.equal(chooseMove(board, me, 'medium'), 2);
    assert.equal(chooseMove(board, me, 'easy', () => 0.99), 8);
    board[0] = '';
    assert.equal(chooseMove(board, me, 'medium'), 5);
    board[4] = '';
    assert.equal(chooseMove(board, me, 'medium'), 4);
    board[1] = '';
    board[4] = me;
    assert.equal(chooseMove(board, me, 'medium', () => 0), 0);
    board[1] = me;
    board[7] = me;
    assert.equal(chooseMove(board, me, 'impossible'), null);
  }
});

test('settings defaults, random starter, single games and incomplete resets', () => {
  assert.deepEqual(settings({ rounds: 8, difficulty: 'bad' }),
    { rounds: 5, difficulty: 'medium', mode: 'match', first: 'random' });
  const stats = statistics();
  const m = new BotMatch({ mode: 'single' }, () => 0.95);
  assert.equal(m.player, 'O');
  assert.equal(new BotMatch({}, () => 0.05).player, 'X');
  assert.equal(m.move(0, 'O', stats), false);
  assert.equal(m.move(0, 'X', stats), true);
  assert.equal(m.move(1, 'X', stats), false);
  assert.equal(m.move(0, 'O', stats), false);
  m.startRound();
  assert.deepEqual(stats, statistics());
  assert.equal(m.player, 'O');
  for (const i of [0,3,1,4,2]) assert.ok(m.move(i, m.turn, stats));
  assert.equal(m.champion, 'lost');
  assert.deepEqual(stats.medium, { won: 0, drawn: 0, lost: 1, matches: 0, victories: 0 });
});

test('all competition lengths alternate starters, split draws, score once and isolate levels', () => {
  for (const rounds of [3,5,7,10]) for (const first of ['bot', 'player']) {
    const stats = statistics();
    const m = new BotMatch({ first, rounds, difficulty: 'easy' });
    for (let i = 0; i < rounds; i++) {
      assert.equal(m.round, i + 1);
      assert.equal(m.remaining, rounds - 1 - i);
      assert.equal(m.playerTurn, (i % 2 === 0) === (first === 'player'));
      const sequence = i === 0 ? [0,1,2,4,3,5,7,6,8]
        : m.playerTurn ? [0,3,1,4,2] : [0,3,1,4,8,5];
      for (const n of sequence) assert.ok(m.move(n, m.turn, stats));
      assert.equal(m.move(6, m.turn, stats), false);
      assert.equal(m.points.player, i + 0.5);
      assert.equal(m.points.bot, 0.5);
      assert.equal(stats.easy.matches, i === rounds - 1 ? 1 : 0);
      m.startRound();
    }
    assert.equal(m.champion, 'won');
    assert.deepEqual(stats.easy, { won: rounds-1, drawn: 1, lost: 0, matches: 1, victories: 1 });
    assert.deepEqual(stats.medium, statistics().medium);
    assert.deepEqual(stats.impossible, statistics().impossible);
  }
});

test('a tied competition has no winner, a bot victory counts as a completed match', () => {
  const stats = statistics();
  for (const tied of [true, false]) {
    const m = new BotMatch({ rounds: 3, first: 'player', difficulty: 'impossible' });
    for (let i = 0; i < 3; i++) {
      const moves = i === 2 && tied ? [0,1,2,4,3,5,7,6,8]
        : i === 2 ? [0,3,1,4,8,5] : [0,3,1,4,2];
      for (const n of moves) assert.ok(m.move(n, m.turn, stats));
      m.startRound();
    }
    assert.equal(m.champion, tied ? 'drawn' : 'lost');
  }
  assert.equal(stats.impossible.matches, 2);
  assert.equal(stats.impossible.victories, 0);
});
