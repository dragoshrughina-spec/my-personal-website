import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setupPixel,board,place,id,scalar} from './fixtures/pixel.mjs';
const {PGlite}=await import(pathToFileURL(process.argv[2]).href);
const dir=await mkdtemp(join(tmpdir(),'pixel-restart-'));
let db=new PGlite(dir);
const claim=()=>scalar(db,'select public.pixel_claim_delivery()');
const ack=(batch)=>scalar(db,'select public.pixel_ack_delivery($1,$2::uuid[])',[batch.lease,batch.items.map(i=>i.id)]);
try{
  await setupPixel(db);
  const event=(await board(db)).eventId;
  await scalar(db,"select set_config('test.uid',$1,false)",[id(1)]);
  await db.exec('set role authenticated');
  await place(db,event,100,2,2,3);
  await db.exec('reset role;set role service_role');
  const lost=await claim();
  assert.equal(lost.items.length,1);
  await db.close();
  db=new PGlite(dir);
  assert.deepEqual((await board(db,event)).cells,[[2,2,3]]);
  await db.exec('set role service_role');
  assert.equal((await claim()).items.length,0);
  // Advance only the local fixture's lease deadline.
  await db.exec("reset role;update private_community.pixel_outbox set available_at=now()-interval '1 minute';set role service_role");
  const retry=await claim();
  assert.deepEqual(retry.items,lost.items);
  assert.notEqual(retry.lease,lost.lease);
  assert.equal(await ack(lost),0);
  assert.equal(await ack(retry),1);
  assert.equal(await ack(retry),0);
  await db.close();
  db=new PGlite(dir);
  assert.equal((await claim()).items.length,0);
  console.log('PASS durable outbox, expired lease, stale/duplicate ACK and restart');
} finally {await db.close();}
