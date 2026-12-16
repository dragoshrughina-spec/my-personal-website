// Standalone Node 24 diagnostic. Never import into the site or include in a build.
// Offline: node preview/ably-check.mjs --self-test
// Live: use an isolated Ably app, publish + subscribe on dragos-pixel-test only.
// PowerShell (from repo root, no key in terminal history):
// $k = Read-Host "Ably test key" -AsSecureString
// try { $env:ABLY_TEST_KEY = [Net.NetworkCredential]::new('', $k).Password
//       node preview/ably-check.mjs --live
// } finally { Remove-Item Env:ABLY_TEST_KEY -ErrorAction SilentlyContinue; $k.Dispose() }
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const host = 'https://main.realtime.ably.net';
const channel = 'dragos-pixel-test';
const subscribe = host + '/event-stream?channels=' + channel + '&v=1.2';
const publish = host + '/channels/' + channel + '/messages';
const name = 'pixel.test';
const clientId = 'dragos-pixel-probe';

async function failure(phase, response) {
  const body = await response.json().catch(() => null);
  const code = Number(body?.error?.code || response.headers.get('x-ably-errorcode'));
  return phase + ' HTTP ' + response.status + (Number.isSafeInteger(code) && code > 0 ? ' (Ably ' + code + ')' : '');
}

async function check(key, request, timeout = 15000) {
  if (!key || !/^[^\s:]+:[^\s:]+$/.test(key)) return 'missing or malformed ABLY_TEST_KEY';
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeout);
  const options = { signal: stop.signal, redirect: 'error' };
  const authorization = 'Basic ' + Buffer.from(key).toString('base64');
  const data = JSON.stringify({ id: randomUUID(), x: 4, y: 2, color: 7 });
  let phase = 'subscribe';
  try {
    const stream = await request(subscribe, { ...options, headers: { authorization, accept: 'text/event-stream' } });
    if (!stream.ok) return await failure('subscribe', stream);
    if (!stream.headers.get('content-type')?.startsWith('text/event-stream')) return 'unexpected response';
    phase = 'publish';
    const sent = await request(publish, { ...options, method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ name, data, clientId }) });
    if (!sent.ok) return await failure('publish', sent);
    phase = 'receive';
    let buffer = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop();
      if (buffer.length > 65536) return 'oversized event';
      for (const event of events) {
        const fields = event.split(/\r?\n/);
        if (fields.includes('event: error')) return 'stream error';
        const payload = fields.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (!payload) continue;
        const msg = JSON.parse(payload);
        if (msg.name === name && msg.data === data) return 'ok';
      }
    }
    return 'stream closed without matching pixel';
  } catch {
    return phase + (stop.signal.aborted ? ' timeout' : ' failed');
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
}

async function test() {
  const fake = 'dummy:local';
  const mock = mode => {
    let writer;
    return async (url, opts) => {
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers.authorization, 'Basic ' + Buffer.from(fake).toString('base64'));
      if (url === subscribe) {
        if (mode === 'denied') return new Response(null, { status: 403 });
        const body = new ReadableStream({ start(c) {
          writer = c;
          opts.signal.addEventListener('abort', () => c.error(Error('closed')));
        } });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      assert.equal(url, publish);
      assert.equal(opts.method, 'POST');
      assert.equal(JSON.parse(opts.body).clientId, 'dragos-pixel-probe');
      if (mode === 'identified') return Response.json({ error: { code: 40161 } }, { status: 401 });
      if (mode === 'limit') return new Response(null, { status: 429 });
      writer.enqueue(Buffer.from(': heartbeat\r\n\r\ndata: {"name":"pixel.test","data":"other"}\n\n'));
      if (mode === 'echo') {
        writer.enqueue(Buffer.from('da'));
        writer.enqueue(Buffer.from('ta: ' + opts.body + '\r\n\r\n'));
      }
      if (mode !== 'timeout') writer.close();
      return new Response(null, { status: 201 });
    };
  };
  assert.match(await check('', mock('echo')), /missing/);
  assert.equal(await check(fake, mock('echo')), 'ok');
  assert.equal(await check(fake, mock('wrong')), 'stream closed without matching pixel');
  assert.equal(await check(fake, mock('denied')), 'subscribe HTTP 403');
  assert.equal(await check(fake, mock('limit')), 'publish HTTP 429');
  assert.equal(await check(fake, mock('timeout'), 50), 'receive timeout');
  assert.equal(await check(fake, mock('identified')), 'publish HTTP 401 (Ably 40161)');
  console.log('PASS 7 offline checks. No external connection.');
}

if (process.argv[2] === '--self-test') await test();
else if (process.argv[2] === '--live') {
  const key = process.env.ABLY_TEST_KEY;
  delete process.env.ABLY_TEST_KEY;
  const result = await check(key, fetch);
  console.log('Ably test:', result);
  if (result !== 'ok') process.exitCode = 1;
} else {
  console.log('Use --self-test or --live');
  process.exitCode = 2;
}
