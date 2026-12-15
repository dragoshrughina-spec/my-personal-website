import test from 'node:test';
import assert from 'node:assert/strict';
import { clearRecord, showRecord } from '../../js/friend-record.js';

test('account switch and reopening a profile invalidate late score results',async()=>{
  const line={};
  const gate=Promise.withResolvers();
  const pending=showRecord(line,()=>gate.promise);
  clearRecord(line);
  gate.resolve({data:{wins:7,draws:0,losses:9}});
  await pending;
  assert.equal(line.hidden,true);
  assert.equal(line.textContent,'');
  const older=Promise.withResolvers();
  const previous=showRecord(line,()=>older.promise);
  await showRecord(line,async()=>({data:{wins:4,losses:2,draws:1}}));
  older.reject(Error('private'));
  await previous;
  assert.deepEqual(line.textContent.match(/\d+/g),['4','1','2']);
});

test('no fabricated zeros on missing RPC, negative scores or malformed results',async()=>{
  for (const data of [null,{}, {wins:0,losses:0,draws:-1}]) {
    const line={};
    await showRecord(line,async()=>({data}));
    assert.match(line.textContent,/недоступен|unavailable/);
  }
});