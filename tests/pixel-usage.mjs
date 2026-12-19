// No sockets, no provider usage: serialize one delta per successful SQL revision.
// See docs/reports/DRAGOSVSEGDA_RESOURCE_USAGE.md for the model boundaries.
import {randomUUID} from 'node:crypto';
import {palette} from '../js/pixel-palette.js';
import {classifyDelta} from '../js/pixel-delta.js';
import assert from 'node:assert/strict';
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
const eventId=randomUUID(),time='2026-12-17T00:00:12.345678+00:00';
const ranking={players:123,total:10000,mine:54,place:12,
  leaders:[1,2,3].map(place=>({place,username:'test'+place,score:100,avatar:'🐾'}))};
const receipt={revision:10000,nextAt:time,replayed:false};
const MB=b=>(b/1e6).toFixed(2);

function hour(n,cooldown){
  const rounds=3600/cooldown, moves=rounds*n, tickets=7*n;
  assert(moves<250000);
  const board={eventId,title:'Pixel Battle',size:100,palette,status:'active',cooldown,
    revision:0,serverTime:time,nextAt:time,canPlay:true,full:false,cells:[]};
  const initial=n*bytes({...board,full:true});
  let published=0,delivered=0,maxMessage=0;
  for(let i=0;i<moves;i++){
    const k=(i*179)%10000, cell=[k%100,Math.floor(k/100),i%32];
    const data={id:randomUUID(),eventId,revision:i+1,status:'active',cooldown,fullBoard:false,cells:[cell]};
    const msg={clientId:'pixel-server',name:'board',data:JSON.stringify(data)};
    const delta=classifyDelta(board,msg);
    assert.equal(delta.revision,i+1);
    board.revision=delta.revision;
    maxMessage=Math.max(maxMessage,bytes(msg));
    published+=bytes([msg]);
    delivered+=n*Buffer.byteLength('data: '+JSON.stringify(msg)+'\n\n');
  }
  assert(maxMessage<5120);
  // Healthy path, no batching, staggered play; own post forces reconciliation.
  const boards=n+tickets+moves, stats=n+(n===1?moves:Math.max(moves,120*n));
  const reads=boards+stats+tickets, mutations=moves*3;
  const replies=initial+tickets*bytes(board)+moves*(bytes(receipt)+bytes({...board,cells:[[91,67,16]]}))+stats*bytes(ranking);
  assert.equal(boards+stats+tickets+mutations,reads+3*moves);
  const deliveries=n*moves;
  assert.equal(deliveries/n,board.revision);
  return {cooldown,n,reads,mutations,sql:reads+mutations,rows:8*moves,edge:moves+tickets,
    pub:moves,deliveries,rate:((deliveries+moves)/3600).toFixed(2),dbMB:MB(replies),pubMB:MB(published),sseMB:MB(delivered)};
}
const rows=[60,15].flatMap(c=>[1,10,50,100,500,1000].map(n=>hour(n,c)));
assert.equal(rows[3].deliveries,600000);
assert.equal(rows.at(-1).pub,240000);
assert.equal(rows.at(-1).deliveries,240000000);
console.log(Object.keys(rows[0]).join(' '));
for(const row of rows)console.log(Object.values(row).join(' '));
// Comparative baseline: one idle visible tab without an SSE connection and
// the healthy 120s watchdog. Failures use exponential delay instead.
console.log('Idle read opportunities/hour/tab (excluding attach): fallback',3600/12,'SSE',3600/120);
console.log('Proposed idle recovery checks/hour',60,'external requests',0);
