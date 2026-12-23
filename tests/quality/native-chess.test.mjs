import test from 'node:test';
import assert from 'node:assert/strict';
import {chessRooms} from '../../preview/multiplayer/chess-rooms.mjs';
import {Chess} from '../../js/vendor/chess-1.4.0.mjs';
const a={id:'w',username:'alice'},b={id:'b',username:'bobby'},x={id:'x',username:'outsider'};
function fixture(){
  let time=10;const s=chessRooms({now:()=>time,code:()=>'012345'});
  const fresh=s.command(a,{action:'create',control:'3+2'});assert.equal(fresh.code,'012345');
  const start=s.command(b,{action:'join',code:'012345'});assert.equal(start.code,null);
  const get=(user=a)=>s.command(user,{action:'snapshot',room:start.id});
  const move=(user,from,to,more={})=>s.command(user,{action:'move',room:start.id,revision:get(user).revision,from,to,...more});
  return {s,start,get,move,advance(ms){time+=ms;}};
}
test('authenticated seats, string codes, turn, revision, legality, time increment',()=>{
 const {s,start,get,move,advance}=fixture();
 assert.throws(()=>s.command(x,{action:'snapshot',room:start.id}));
 assert.throws(()=>move(b,'e7','e5'));assert.throws(()=>move(a,'e2','e5'));
 assert.equal(get().revision,start.revision);advance(5000);move(a,'e2','e4');
 assert.equal(get().clock.w,177000);assert.equal(get().turn,'b');
 assert.throws(()=>s.command(b,{action:'move',room:start.id,revision:start.revision,from:'e7',to:'e5'}));
 assert.equal(s.command(a,{action:'me'}).room.id,start.id);
});
test('checkmate scores once, users see own rating, exported PGN replays identical position',()=>{
 const {s,start,get,move}=fixture();
 move(a,'f2','f3');move(b,'e7','e5');move(a,'g2','g4');const end=move(b,'d8','h4');
 assert.deepEqual([end.status,end.reason,end.result,end.rating],['done','mate','0-1',1212]);assert.equal(get(a).rating,1188);
 const replay=new Chess();replay.loadPgn(end.pgn);assert.equal(replay.fen(),end.fen);assert.match(end.pgn,/Qh4# 0-1/);
 assert.throws(()=>s.command(b,{action:'resign',room:start.id,revision:end.revision}));
 assert.equal(get(b).rating,1212);
});
test('server clock expires, threefold draws, registration-free rule engine supports special moves',()=>{
 let f=fixture();f.advance(180001);assert.equal(f.get().reason,'time');assert.equal(f.get().result,'0-1');
 f=fixture();for(let i=0;i<2;i++){f.move(a,'g1','f3');f.move(b,'g8','f6');f.move(a,'f3','g1');f.move(b,'f6','g8');}
 assert.equal(f.get().result,'1/2-1/2');
 for(const [fen,move] of [['4k3/8/8/8/8/8/8/4K2R w K - 0 1','O-O'],['4k3/P7/8/8/8/8/8/4K3 w - - 0 1','a8=N'],['4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1','exd6']]){
  assert.doesNotThrow(()=>new Chess(fen).move(move));}
});
test('waiting room expiry and failed code entry quota',()=>{
 let n=0;const s=chessRooms({now:()=>n,code:()=>'000001'});const r=s.command(a,{action:'create',control:'10+0'});n+=600000;
 assert.throws(()=>s.command(b,{action:'join',code:'000001'}));assert.equal(s.command(a,{action:'snapshot',room:r.id}).status,'expired');
 for(let i=0;i<11;i++)assert.throws(()=>s.command(b,{action:'join',code:1}),/unavailable/);
 assert.throws(()=>s.command(b,{action:'join',code:'000002'}),/rate/);
});
