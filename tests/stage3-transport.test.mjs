import test from 'node:test';
import assert from 'node:assert/strict';
import { sendCommand } from '../js/admin-transport.js';

test('a lost transport response retries the same administrative command key', async () => {
  const original=globalThis.fetch;
  const keys=[];
  try {
    globalThis.fetch=async (_url, options)=>{
      keys.push(options.headers.get('Idempotency-Key'));
      if(keys.length===1) throw new TypeError('synthetic network failure');
      return new Response('{}');
    };
    assert.equal((await sendCommand('http://localhost/',{method:'POST',body:'{}'})).status,200);
    assert.ok(keys[0]);
    assert.deepEqual(keys,[keys[0],keys[0]]);
  } finally {globalThis.fetch=original;}
});
