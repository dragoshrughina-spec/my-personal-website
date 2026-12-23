import assert from 'node:assert/strict';
import { LocalRound } from '../games/bot-engine.js';

// Traverse game histories, not just positions; a tenth or post-win move must never work.
const counts={X:0,O:0,draw:0};
function walk(game) {
  if (game.result) {
    counts[game.result]++;
    assert.equal(game.move(game.board.indexOf('')),false);
    return;
  }
  for(let i=0;i<9;i++) if(!game.board[i]){
    const copy=Object.assign(new LocalRound(),game,{board:[...game.board]});
    assert.ok(copy.move(i));
    assert.equal(copy.board[i],game.turn);
    assert.equal(copy.move(i),false);
    walk(copy);
  }
}
walk(new LocalRound());
assert.deepEqual(counts,{X:131184,O:77904,draw:46080});
const game=new LocalRound();
for(const invalid of [NaN,-1,9,0.5,null,'1'])assert.equal(game.move(invalid),false);
console.log('Hotseat: 255,168 legal terminal games',counts);
