import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isolatedBrowser } from './browser.mjs';

// Synthetic browser fixtures only. No user data, OAuth, real chess requests or challenges.
await isolatedBrowser(process.argv[2], async page => {
  const errors = [], requests = [];
  page.setDefaultTimeout(4500);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => Object.defineProperty(navigator, 'language', { value: location.search.slice(1) }));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const script = body => route.fulfill({ body, contentType: 'text/javascript' });
    if (url.hostname === '127.0.0.1') {
      if (url.pathname === '/js/community-session.js') return script(disabledPolicyFixture(`
        export const client = { auth: { onAuthStateChange(fn) {
          window.mockUser = id => fn(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null);
          if (location.search !== '?ru') fn('INITIAL_SESSION', { user: { id: 'fixture-a' } });
        } } };`));
      if (!/^\/(chess\.html|css\/[a-z0-9-]+\.css|js\/(chess|social-locale|policy-state|policy-game-entry)\.js)$/.test(url.pathname)) return script('');
      return route.fulfill({ body: await readFile('.' + url.pathname),
        contentType: url.pathname.endsWith('.html') ? 'text/html; charset=utf-8'
          : url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
    }
    if (!['api.chess.com', 'lichess.org'].includes(url.hostname)) return route.abort();
    requests.push(req.url());
    if (req.method() !== 'GET' || req.headers().authorization || req.headers().cookie || req.headers().referer) {
      errors.push('unexpected data or method');
    }
    const json = (value, status = 200) => route.fulfill({ status, json: value, headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1' } });
    if (url.pathname.endsWith('/missing')) return json({}, 404);
    if (url.pathname.endsWith('/limit')) return json({}, 429);
    if (url.pathname.endsWith('/restricted')) return json({}, 403);
    if (url.pathname.endsWith('/baduser')) return json({ username: '<img src=x>' });
    if (url.pathname === '/pub/player/fixture-a') return json({ username: 'Fixture-A', url: 'javascript:void(0)' });
    if (url.pathname === '/pub/player/fixture-a/stats') return json({
      chess_blitz: { last: { rating: 1349 }, record: { win: 5, loss: 1, draw: 2 } },
      tactics: { highest: { rating: 800 } },
    });
    if (url.pathname === '/api/user/fixture-b') return json({
      username: 'Fixture-B', perfs: { rapid: { games: 17, rating: 1698, prov: true }, blitz: { games: 0, rating: 1500 } },
      count: { win: 12, loss: 2, draw: 3 },
    });
    errors.push('unexpected chess request');
    return route.abort();
  });
  const input = page.locator('#chesscomHandle');
  const card = page.locator('#chessProfiles section').first();
  const result = card.locator('.chess-results');
  const show = card.locator('button[type=submit]');
  await page.goto('http://127.0.0.1/chess.html?ru');
  await page.waitForFunction(() => !!window.mockUser);
  assert.equal(requests.length, 0);
  assert.equal(await input.isDisabled(), true);
  await page.evaluate(()=>window.mockUser('fixture-a'));
  assert.equal(await input.isEnabled(), true);
  await input.fill('bad/name');
  await show.click();
  assert.match(await card.textContent(), /латиницу/);
  assert.equal(requests.length, 0);
  await input.fill('Fixture-A');
  await card.getByRole('button', { name:'Сохранить' }).click();
  assert.equal(requests.length, 0);
  await show.click();
  await result.locator('li').waitFor();
  assert.match(await result.textContent(), /1349.*Победы 5.*Поражения 1.*Ничьи 2/);
  assert.equal(await result.locator('a').getAttribute('href'), 'https://www.chess.com/member/fixture-a');
  await show.click();
  await result.locator('li').waitFor();
  assert.deepEqual(requests, ['https://api.chess.com/pub/player/fixture-a','https://api.chess.com/pub/player/fixture-a/stats']);
  const second = page.locator('#chessProfiles section').last();
  await second.locator('input').fill('Fixture-B');
  await second.locator('button[type=submit]').click();
  await second.locator('li').waitFor();
  assert.match(await second.textContent(), /Победы 12.*Поражения 2.*Ничьи 3.*1698\?.*17/);
  assert.doesNotMatch(await second.textContent(), /1500/);
  assert.equal(await second.locator('.chess-results a').getAttribute('href'), 'https://lichess.org/@/fixture-b');
  assert.equal(await page.locator('#chessInvite a').getAttribute('href'), 'https://lichess.org/#friend');
  assert.equal(requests[2], 'https://lichess.org/api/user/fixture-b?profile=false');
  for (const [width,height] of [[320,568],[360,800],[390,844],[768,1024],[844,390],[1280,844],[1440,900]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.evaluate(() => {
      const root = document.querySelector('#chess');
      return root.scrollWidth <= root.clientWidth + 1 && [...root.querySelectorAll('input, button, a')]
        .filter(n => n.getClientRects().length).every(n => {
          const r = n.getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth && r.height >= 44;
        });
    }), 'controls at ' + width);
  }
  await page.evaluate(() => window.mockUser('fixture-b'));
  assert.equal(await input.inputValue(), '');
  assert.equal(await result.textContent(), '');
  await page.evaluate(() => window.mockUser(null));
  assert.equal(await card.getByRole('button', { name:'Сохранить' }).count(), 0);
  await page.goto('http://127.0.0.1/chess.html?en');
  await page.waitForFunction(() => !!window.mockUser);
  assert.equal(await input.inputValue(), 'Fixture-A');
  assert.equal(requests.length, 3);
  await card.getByRole('button', { name:'Remove' }).click();
  assert.equal(await input.inputValue(), '');
  for (const [name, message] of [['missing','Profile unavailable'],['restricted','Access restricted'],
    ['baduser','Platform unavailable'], ['limit','Rate limit'], ['cooldown','Rate limit']]) {
    await input.fill(name);
    await show.click();
    await card.getByText(message, { exact:false }).waitFor();
    assert.equal(await result.textContent(), '');
  }
  assert.equal(requests.length, 7, '429 cooldown suppresses the next network attempt');
  assert.deepEqual(errors, []);
  console.log('Chess UI OK: mock GETs only, RU/EN, 7 viewports, cache, errors, auth isolation and local names.');
});
