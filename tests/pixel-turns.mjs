// One controlled run on the synthetic checkpoint. Transport supplied by the
// caller. No account setup, credentials, logs of payloads, or automatic retries.
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

export async function verifyTurns({event,read,submit,signal}){
  const checkpoint=async(revision,expected)=>{
    const states=await Promise.all([read(0),read(1)]);
    for(const b of states){
      assert.equal(b?.eventId,event);
      assert.ok(b.full && b.status==='active' && b.canPlay && b.size===100 &&
        b.palette.length===32 && b.cooldown===60 && b.revision===revision);
      assert.deepEqual(b.cells.slice().sort((a,b)=>a[0]-b[0]),expected);
    }
    return states;
  };
  const start=[[8,11,2]];
  const states=await checkpoint(2,start);
  assert.ok(states.every(b=>!b.nextAt || Date.parse(b.nextAt)<=Date.parse(b.serverTime)));
  const make=(x,color)=>({p_event:event,p_request:crypto.randomUUID(),p_x:x,p_y:11,p_color:color});
  const requests=[make(9,3),make(10,4)];
  const repeat=make(11,5);
  signal?.throwIfAborted();
  // Both submissions must settle before cleanup or error reporting.
  const pair=await Promise.allSettled(requests.map((req,i)=>submit(i,req)));
  assert.ok(pair.every(r=>r.status==='fulfilled' && r.value.replayed===false));
  const revisions=pair.map(r=>r.value.revision);
  assert.deepEqual([...revisions].sort(),[3,4]);
  await assert.rejects(submit(0,repeat),e=>e.message==='COOLDOWN');
  const replay=await submit(0,requests[0]);
  assert.equal(replay.replayed,true);
  assert.equal(replay.revision,revisions[0]);
  const changed=[...start,[9,11,3],[10,11,4]];
  const [first]=await checkpoint(4,changed);
  const left=Date.parse(first.nextAt)-Date.parse(first.serverTime);
  assert.ok(left>0 && left<=60000);
  await wait(left+150,undefined,{signal});
  // Re-read once before the final mutation. Never touch an unexpected board.
  const [ready]=await checkpoint(4,changed);
  assert.ok(Date.parse(ready.serverTime)>=Date.parse(ready.nextAt));
  const receipt=await submit(0,repeat);
  assert.equal(receipt.revision,5);
  assert.equal(receipt.replayed,false);
  await checkpoint(5,[...changed,[11,11,5]]);
  return {revisions,early:'COOLDOWN',replay:replay.revision,final:5};
}
