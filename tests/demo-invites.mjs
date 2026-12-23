import { isolatedBrowser } from './browser.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const [browser] = process.argv.slice(2);
const temp = await mkdtemp(join(tmpdir(),'dragos-demo-check-'));
let server;
try {
  execFileSync(process.execPath,['preview/demo-build.mjs',temp]);
  server=spawn(process.execPath,['preview/demo-serve.mjs',temp,'0'],{stdio:['ignore','pipe','inherit']});
  const [data]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo server stopped')})]);
  const base=data.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  assert.ok(base);
  await isolatedBrowser(browser,async page=>{
    page.setDefaultTimeout(5000);
    await page.setViewportSize({width:320,height:680});
    const key='dragos-offline-demo-42';
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    await page.goto(base+'friends.html');
    const challenge = title => page.locator('#incomingGameInvites button').filter({hasText:title}).click();
    const read = () => page.evaluate(k=>JSON.parse(sessionStorage[k]),key);
    await page.waitForSelector('#quickGameInviteSubmit:enabled');
    assert.deepEqual(await page.locator('#inviteGameSelect option').evaluateAll(els=>els.map(el=>[el.value,el.disabled])),
      [['games/tic-tac-toe-online.js',false],['battleship',true],['chess',true]]);
    assert.match(await page.locator('#quickGameInviteForm .friends-notice-box').innerText(),/тестовым соперником|simulated opponent/i);
    assert.equal(await page.locator('#quickGameInviteForm .friends-notice-box a').getAttribute('href'),'chess.html');
    const original = await read();
    const restore = async value => {
      await page.evaluate(([k,v])=>{sessionStorage[k]=JSON.stringify(v)},[key,value]);
      await page.reload();
      await page.waitForSelector('#quickGameInviteSubmit:enabled');
    };
    await challenge(/Принять|Accept/);
    const cell = i=>'#friendRoomBoard [data-cell="'+i+'"]';
    await page.waitForSelector(cell(4)+'[data-value=X]');
    await page.click('#friendRoomClose');
    await page.click('#quickGameInviteSubmit');
    await page.waitForSelector('#quickGameInviteStatus[data-tone=error]');
    await challenge(/Открыть партию|Open match/);
    for (const n of [0,1]) await page.click(cell(n));
    await page.click('#friendRoomReplay');
    await page.click('#inviteDialogSubmitBtn');
    const play = page.locator('#outgoingGameInvites button').filter({hasText:/Открыть партию|Open match/});
    await play.click();
    await page.waitForSelector(cell(4)+'[data-value=""]');
    const rematch=await read();
    assert.equal(rematch.invites[0].direction,'outgoing');
    assert.equal(rematch.notifications.filter(n=>n.kind==='game_accepted').length,1);
    await page.reload();
    await play.waitFor();
    assert.equal((await read()).notifications.filter(n=>n.kind==='game_accepted').length,1);
    await restore(original);
    await challenge(/Отклонить|Decline/);
    await page.locator('#incomingGameInvites').filter({hasText:/тклон|Declined/i}).waitFor();
    await page.click('#quickGameInviteSubmit');
    await play.waitFor();
    original.invites[0].expiresAt=new Date(0).toISOString();
    await restore(original);
    await page.locator('#incomingGameInvites').filter({hasText:/Истекло|Expired/}).waitFor();
    await page.click('#quickGameInviteSubmit');
    await play.waitFor();
    const pending=(await read());
    const invite=pending.invites[0];
    delete invite.room;
    invite.status='pending';
    pending.notifications=[];
    await restore(pending);
    await play.click();
    assert.equal((await read()).invites[0].id,invite.id);
    assert.deepEqual(errors,[]);
    console.log('PASS Luna: accept, reopen, active conflict, finish, rematch, notices, decline, expiry and persisted outgoing.');
  });
} finally {
  if(server?.exitCode===null){ const exit=once(server,'exit'); server.kill(); await exit; }
  // Only the fresh scratch build of this test is disposable.
  await rm(temp,{recursive:true,force:true});
}
