import test from 'node:test';
import assert from 'node:assert/strict';
import { FLEET, cells, canPlace, validFleet, relocate } from '../../js/battleship-engine.js';

const ship = (x, y, length, axis = 'H') => ({ x, y, length, axis });
const fleet = [
  ship(0, 0, 4), ship(5, 0, 3), ship(9, 0, 3, 'V'),
  ship(0, 2, 2), ship(3, 2, 2), ship(6, 2, 2),
  ship(0, 4, 1), ship(2, 4, 1), ship(4, 4, 1), ship(9, 9, 1, 'V')
];

test('classic fleet has ten non-touching ships, twenty decks, arbitrary order', () => {
  assert.deepEqual(FLEET, [4, 3, 3, 2, 2, 2, 1, 1, 1, 1]);
  assert.equal(fleet.flatMap(cells).length, 20);
  assert.ok(validFleet(fleet));
  assert.ok(validFleet([...fleet].reverse()));
  assert.ok(!validFleet(fleet.slice(1)));
  assert.ok(!validFleet([...fleet, ship(6, 6, 1)]));
  assert.ok(!validFleet([ship(0, 0, 3), ...fleet.slice(1)]));
  assert.ok(!canPlace([fleet[0]], ship(0, 6, 4)));
  assert.ok(!canPlace(fleet.slice(6), ship(0, 6, 1)));
});

test('placement checks each deck, including overlap, side, end and diagonal contact', () => {
  assert.deepEqual(cells(ship(7, 9, 3)), [{x:7,y:9}, {x:8,y:9}, {x:9,y:9}]);
  assert.deepEqual(cells(ship(9, 8, 3, 'V')), [{x:9,y:8}, {x:9,y:9}, {x:9,y:10}]);
  const draft = [ship(3, 3, 4)];
  for (const other of [
    ship(5, 2, 3, 'V'), ship(4, 4, 2), ship(7, 3, 1), ship(0, 2, 3),
    ship(7, 4, 1), ship(0, -1, 1), ship(-1, 0, 1), ship(8, 9, 3), ship(9, 8, 3, 'V')
  ]) assert.equal(canPlace(draft, other), false);
  assert.ok(canPlace(draft, ship(8, 3, 2)));
  assert.ok(canPlace(draft, ship(2, 5, 3, 'V')));
});

test('malformed drafts and noninteger input are rejected before geometry checks', () => {
  for (const invalid of [
    null, undefined, 1, 'x', {}, [], ship('1', 0, 1), ship(0, 0.1, 1), ship(NaN, 0, 1),
    ship(0, 0, 0), ship(0, 0, 1.5), ship(0, 0, Infinity), ship(0, 0, 5), ship(0, 0, 1, 'D')
  ]) {
    assert.deepEqual(cells(invalid), []);
    assert.equal(canPlace([], invalid), false);
    assert.equal(validFleet([invalid, ...fleet.slice(1)]), false);
  }
  for (const invalid of [null, {}, 'x', Array(10), [null], [fleet[0], fleet[0]]]) {
    assert.equal(canPlace(invalid, ship(0, 8, 1)), false);
    assert.equal(validFleet(invalid), false);
  }
});

test('rotating or moving ignores old footprint, preserves length and leaves input untouched', () => {
  const draft = Object.freeze([Object.freeze(ship(4, 4, 3)), Object.freeze(ship(8, 4, 1))]);
  const rotated = relocate(draft, 0, ship(4, 4, 3, 'V'));
  assert.deepEqual(rotated, [ship(4, 4, 3, 'V'), draft[1]]);
  assert.deepEqual(relocate(rotated, 0, ship(4, 5, 3, 'V')), [ship(4, 5, 3, 'V'), draft[1]]);
  assert.deepEqual(rotated[0], ship(4, 4, 3, 'V'));
  assert.deepEqual(draft[0], ship(4, 4, 3));
  assert.equal(relocate(draft, 0, ship(5, 4, 3)), null);
  assert.equal(relocate(draft, 0, ship(4, 4, 2)), null);
  assert.equal(relocate(fleet, 2, ship(9, 0, 3, 'H')), null);
  assert.ok(validFleet(relocate(fleet, 9, ship(6, 4, 1))));
  for (const index of [-1, 0.5, '0', 2]) assert.equal(relocate(draft, index, draft[0]), null);
});

// Independent geometry oracle: rectangles separated by at least one empty row
// or column. Generate deterministic test layouts without shipping a client bot.
test('randomized partial and complete fleets agree with rectangle separation', () => {
  let seed = 42;
  const random = n => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * n);
  };
  const right = s => s.x + (s.axis === 'H' ? s.length : 1);
  const bottom = s => s.y + (s.axis === 'V' ? s.length : 1);
  for (let round = 0; round < 100; round++) {
    const draft = [];
    for (const length of FLEET) {
      let accepted = false;
      for (let attempt = 0; attempt < 500 && !accepted; attempt++) {
        const s = ship(random(10), random(10), length, random(2) ? 'H' : 'V');
        accepted = right(s) <= 10 && bottom(s) <= 10 && draft.every(p =>
          right(p) < s.x || right(s) < p.x || bottom(p) < s.y || bottom(s) < p.y);
        assert.equal(canPlace(draft, s), accepted);
        if (accepted) draft.push(s);
      }
      assert.ok(accepted);
    }
    assert.ok(validFleet(draft));
  }
});
