import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isolatedBrowser } from './browser.mjs';

// Use the real page and bot. All requests are fulfilled in memory or blocked.
// No external SDK, profile or room is involved.
await isolatedBrowser(process.argv[2], async page => {
  const issues = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => issues.push(error.message));
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 10000));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname !== '127.0.0.1') return route.abort();
    const script = body => route.fulfill({ body, contentType: 'text/javascript' });
    if (url.pathname === '/js/community-session.js') return script(disabledPolicyFixture(`
      export const client = { auth: { onAuthStateChange(fn) {
        window.changeBotUser = id => fn(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null);
        fn('INITIAL_SESSION', { user: { id: 'fixture-a' } });
      } } };`));
    if (url.pathname === '/games/tic-tac-toe-online.js') return script(`
      for (const id of ['netMode','soloMode']) document.getElementById(id).onclick = () => {
        document.getElementById('soloPanel').hidden = id === 'netMode';
      };`);
    if (!/^\/(tic-tac-toe\.html|css\/[a-z0-9-]+\.css|games\/(bot-engine|tic-tac-toe)\.js|js\/(?:social-locale|policy-state|policy-game-entry)\.js)$/.test(url.pathname)) {
      return route.fulfill({ body: '', contentType: 'text/javascript' });
    }
    return route.fulfill({ body: await readFile('.' + url.pathname),
      contentType: url.pathname.endsWith('.html') ? 'text/html; charset=utf-8'
        : url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.addInitScript(() => {
    Math.random = () => 0.999;
    Object.defineProperty(navigator, 'language', { value: location.search.slice(1) });
  });
  const filled = () => page.locator('#board .x, #board .o').count();
  const cell = i => page.locator('#board button').nth(i);
  const select = (id, value) => page.selectOption('#bot' + id, value);
  const tick = () => page.clock.runFor(500);
  for (const language of ['ru', 'en']) {
    await page.goto('http://127.0.0.1/tic-tac-toe.html?' + language);
    await page.waitForFunction(() => !!window.changeBotUser, null, { polling: 30 });
    await page.clock.runFor(5);
    await page.locator('main[data-policy-game]').waitFor();
    assert.equal(await page.getAttribute('#soloPanel', 'lang'), language);
    if (language === 'en') {
      assert.match(await page.textContent('#status'), /thinking/);
      assert.equal(await page.inputValue('#botMode'), 'single');
      assert.equal(await page.inputValue('#botFirst'), 'bot');
    } else {
      assert.equal(await page.inputValue('#botRounds'), '5');
      assert.equal(await page.inputValue('#botDifficulty'), 'medium');
      assert.equal(await page.inputValue('#botFirst'), 'random');
      assert.equal(await page.inputValue('#botMode'), 'match');
    }
    await page.locator('#botRecord summary').click();
    for (const [width,height] of [[320,568],[360,800],[390,844],[768,1024],[844,390],[1280,844],[1440,900]]) {
      await page.setViewportSize({ width, height });
      assert.ok(await page.evaluate(() => {
        const root = document.querySelector('#soloPanel');
        const controls = root.querySelectorAll('select, button, summary');
        return root.scrollWidth <= root.clientWidth + 1 && [...controls].every(node => {
          const rect = node.getBoundingClientRect();
          return rect.width >= 44 && rect.height >= 44 && rect.left >= 0 && rect.right <= innerWidth;
        });
      }), language + ' ' + width);
    }
    if (language === 'en') break;
    await page.click('#netMode');
    await tick();
    assert.equal(await filled(), 0, 'bot pauses in online mode');
    await page.click('#soloMode');
    await tick();
    assert.equal(await filled(), 1);
    await select('First', 'player');
    await page.evaluate(() => {
      const cells = document.querySelectorAll('#board button');
      cells[0].click(); cells[1].click();
    });
    assert.equal(await filled(), 1);
    await page.click('#again');
    await tick();
    assert.equal(await filled(), 0, 'no late move after restart');
    await select('Difficulty', 'easy');
    await cell(0).click();
    page.once('dialog', d => d.dismiss());
    await select('Rounds', '3');
    assert.equal(await page.inputValue('#botRounds'), '5');
    assert.equal(await filled(), 1);
    page.once('dialog', d => d.accept());
    await select('Difficulty', 'impossible');
    await tick();
    assert.equal(await filled(), 0);
    await select('Difficulty', 'easy');
    await select('Rounds', '3');
    for (let i = 0; i < 3; i++) {
      if (i === 1) await tick();
      for (const j of (i === 1 ? [6,3,0] : [0,1,2])) {
        await cell(j).click();
        await tick();
      }
      assert.equal(await page.textContent('#sp'), String(i+1));
      if (i < 2) await page.click('#again');
    }
    assert.match(await page.textContent('#status'), /Итог соревнования/);
    assert.match(await page.textContent('#botStats'), /побед 1 из 1/);
    await page.click('#again');
    assert.equal(await page.textContent('#sp'), '0');
    await select('Mode', 'single');
    await select('First', 'bot');
    await page.evaluate(() => window.changeBotUser('fixture-b'));
    assert.equal(await page.inputValue('#botRounds'), '5');
    assert.equal(await page.inputValue('#botDifficulty'), 'medium');
    assert.doesNotMatch(await page.textContent('#botStats'), /побед 1 из 1/);
    await page.evaluate(() => window.changeBotUser(null));
    assert.doesNotMatch(await page.textContent('#botStats'), /побед 1 из 1/);
    await page.evaluate(() => window.changeBotUser('fixture-a'));
    assert.match(await page.textContent('#botStats'), /побед 1 из 1/);
    await tick();
    assert.equal(await filled(), 1, 'one bot move after auth transitions');
    assert.equal(await cell(8).textContent(), '✕');
  }
  assert.deepEqual(issues, []);
  console.log('Bot UI OK: RU/EN, seven viewports, controls, clock, scoring, local settings and account isolation.');
});
