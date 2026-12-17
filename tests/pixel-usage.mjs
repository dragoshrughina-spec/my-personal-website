// Offline traffic model. 60 identical steady-state minutes per participant.
// Count RPC calls, not SQL statements. Serialize actual envelope shapes without
// opening sockets. Local byte counts are not a quote for provider billing.
import {randomUUID} from 'node:crypto';
import {palette} from '../js/pixel-palette.js';
import {classifyDelta} from '../js/pixel-delta.js';
import assert from 'node:assert/strict';
const bytes=value=>Buffer.byteLength(JSON.stringify(value));
const eventId=randomUUID(),time='2026-12-17T00:00:12.345678+00:00';
const board={eventId,title:'Pixel Battle',size:100,palette,status:'active',cooldown:60,
  revision:0,serverTime:time,nextAt:time,canPlay:true,full:false,cells:[]};
const ranking={players:123,total:10000,mine:54,place:12,
  leaders:[1,2,3].map(place=>({place,username:'test'+place,score:100,avatar:'🐾'}))};
const receipt={revision:10000,nextAt:time,replayed:false};
const rounds=60;
console.log('players mode board stats writes relay tickets RPC pub delivered DB-client-MB publish-MB SSE-MB');
for(const n of [10,50,100,500]){
  let published=0,deliveries=0,polled=0;
  board.revision=0;
  const cells=[];
  for(let i=0;i<rounds*n;i++){
    const k=(i*179)%10000, cell=[k%100,Math.floor(k/100),i%32];
    const data={id:randomUUID(),eventId,revision:i+1,status:'active',cooldown:60,fullBoard:false,cells:[cell]};
    const msg={clientId:'pixel-server',name:'board',data:JSON.stringify(data)};
    const delta=classifyDelta(board,msg);
    assert.equal(delta.revision,i+1);
    board.revision++;
    published+=bytes([msg]);
    deliveries+=n*('data: \n\n'.length+bytes(msg));
    cells.push(cell);
    if(cells.length===n/5){
      polled+=n*bytes({...board,cells});
      cells.length=0;
    }
  }
  for(const mode of ['poll','sse','outage']){
    // All players active: forced read after each placement preempts the
    // healthy 120s watchdog. 7 attachments/hour (initial + 6 renewals).
    const live=mode==='sse',relay=mode!=='poll';
    const grants=relay?7*n:0, moves=n*rounds;
    const reads=n+(live?moves+grants:5*moves);
    const stats=n+2*moves;
    const attempts=relay?moves+rounds+(live?moves:0):0;
    const calls=reads+stats+moves+attempts+grants;
    const traffic=n*bytes({...board,full:true,revision:0})+moves*bytes(receipt)+stats*bytes(ranking)
      +(live?moves*bytes({...board,cells:[[91,67,16]]})+grants*bytes(board):polled);
    console.log(n,mode,reads,stats,moves,attempts,grants,calls,live?moves:0,live?n*moves:0,
      ...[traffic,live?published:0,live?deliveries:0].map(v=>(v/1e6).toFixed(2)));
  }
}
