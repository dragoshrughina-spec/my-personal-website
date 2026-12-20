// Disposable local PostgreSQL, independent transactions, synthetic auth.uid().
import assert from 'node:assert/strict';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {board,id,place,scalar,setupPixel,stats} from './fixtures/pixel.mjs';
import {verifyTurns} from './pixel-turns.mjs';

await withLocalPostgres(process.argv[2],process.argv[3],async(db,a,b)=>{
  await setupPixel(db);
  const event=(await board(db)).eventId;
  for(const n of [3,4]){
    await scalar(db,"select set_config('test.uid',$1,false)",[id(n)]);
    await place(db,event,n,8,11,n-2);
  }
  const players=[a,b];
  for(const [i,conn] of players.entries()){
    await scalar(conn,"select set_config('test.uid',$1,false)",[id(i+1)]);
    await conn.query("set role authenticated");
  }
  const submit=(i,v)=>scalar(players[i],
    'select public.pixel_place(p_event=>$1,p_request=>$2,p_x=>$3,p_y=>$4,p_color=>$5)',
    [v.p_event,v.p_request,v.p_x,v.p_y,v.p_color]);
  const result=await verifyTurns({event,read:i=>board(players[i],event),submit});
  assert.equal((await stats(db,event)).total,5);
  assert.equal(await scalar(db,'select count(*)::int from private_community.pixel_outbox'),5);
  await db.query("insert into private_community.account_admin_state(user_id,blocked_at,blocked_by,block_reason) values($1,now(),'test','test')",[id(2)]);
  assert.equal((await board(b,event)).canPlay,false);
  await assert.rejects(place(b,event,201,12,11,6),/PROFILE_REQUIRED/);
  assert.equal((await board(a,event)).revision,5);
  assert.equal(await scalar(db,'select count(*)::int from private_community.pixel_outbox'),5);
  console.log('PASS PostgreSQL two independent sessions, real 60s cooldown, fresh block, no extra envelopes',result);
});
