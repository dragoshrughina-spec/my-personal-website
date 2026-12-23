// The client receives only shot coordinates and outcomes for one seat.
import test from 'node:test';
import assert from 'node:assert/strict';
import {shotMarkers} from '../js/battleship-engine.js';
const shot=(i,outcome)=>Object.freeze({seat:1,x:i%10,y:Math.floor(i/10),outcome});
const indices=(map,marker)=>[...map].filter(([,m])=>m===marker).map(([i])=>i).sort((a,b)=>a-b);
test('a hit does not imply a sunk ship or reveal nearby water',()=>{
 const raw=Object.freeze([shot(97,'hit'),shot(99,'hit'),shot(89,'miss')]);
 const m=shotMarkers(raw); assert.deepEqual(indices(m,'hit'),[97,99]);assert.equal(m.size,3);assert.equal(m.get(89),'miss');
});
test('the last shot bridges prior hits, independent of history order; the bottom-right edge never wraps',()=>{
 const raw=Object.freeze([shot(97,'hit'),shot(99,'hit'),shot(89,'miss'),shot(98,'sunk'),shot(31,'hit')]);
 for(const history of [raw,[...raw].reverse()]){
  const m=shotMarkers(history);assert.deepEqual(indices(m,'sunk'),[97,98,99]);assert.deepEqual(indices(m,'watermark'),[86,87,88,96]);assert.deepEqual(indices(m,'miss'),[89]);assert.deepEqual(indices(m,'hit'),[31]);
 }
 assert.equal(raw[0].outcome,'hit');assert.equal(raw.length,5);
});
test('all legal single and horizontal/vertical ship positions get precisely their in-bounds halo',()=>{
 for(const axis of ['H','V'])for(const length of [1,2,3,4])for(let y=0;y<10;y++)for(let x=0;x<10;x++){
  if(axis==='H'?x+length>10:y+length>10)continue;
  const hull=Array.from({length},(_,i)=>[x+(axis==='H'?i:0),y+(axis==='V'?i:0)]);
  const raw=Object.freeze(hull.map(([a,b],i)=>shot(10*b+a,i===Math.floor(length/2)?'sunk':'hit')));
  const m=shotMarkers(raw);
  for(let i=0;i<100;i++){
   const d=Math.min(...hull.map(([a,b])=>Math.max(Math.abs(i%10-a),Math.abs(Math.floor(i/10)-b))));
   assert.equal(m.get(i),d===0?'sunk':d===1?'watermark':undefined,JSON.stringify({axis,length,x,y,i}));
  }
 }
});
test('two separate sunk hulls retain all actual shots and share water without double marks; empty rematch',()=>{
 const m=shotMarkers([shot(0,'sunk'),shot(2,'sunk'),shot(11,'miss'),shot(33,'hit')]);
 assert.deepEqual(indices(m,'sunk'),[0,2]);assert.deepEqual(indices(m,'watermark'),[1,3,10,12,13]);assert.equal(m.get(11),'miss');assert.equal(m.get(33),'hit');assert.equal(shotMarkers([]).size,0);
});
