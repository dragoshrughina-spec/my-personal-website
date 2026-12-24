import {anonymousDisabledPolicyClient} from './fixtures/disabled-policy.mjs';
// Serve real repository pages/scripts; only the isolated auth/RPC seam states policy is disabled.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.argv[2]});
const origin='http://127.0.0.1:8887';
const failures=[];
try {
  for(const [locale,width] of [['en-US',320],['ru-RU',1280]]){
    const en=locale.startsWith('en');
    const context=await browser.newContext({locale,viewport:{width,height:800},serviceWorkers:'block'});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin || !/^\/(?:js\/(?:vendor\/)?|css\/|games\/)?[\w.-]+\.(html|mjs|js|css|png|ico|webmanifest)$/.test(url.pathname))
        return route.abort();
      if(url.pathname==='/js/community-session.js')return route.fulfill({body:anonymousDisabledPolicyClient,contentType:'text/javascript'});
      const path=resolve(url.pathname.slice(1));
      return existsSync(path)?route.fulfill({path,contentType:path.endsWith('.mjs')?'text/javascript':undefined}):route.fulfill({status:404});
    });
    const p=await context.newPage();
    p.setDefaultTimeout(6000);
    for(const name of ['index','account','links','button','chats','pixel','posts']){
      await p.goto(origin+'/'+name+'.html');
      await p.waitForSelector('.account-entry[data-account-state]');
      if (name==='posts' || name==='chats') {
        const content=await p.evaluate(async()=>{
          const container=document.getElementById('postList') || document.getElementById('chatMessages');
          const author=document.createElement('a');
          author.href='friends.html';
          author.textContent='Привет, Друзья! 🐾';
          container.append(author);
          (await import('/js/social-locale.js')).localizeNavigation(document);
          return author.textContent;
        });
        assert.equal(content,'Привет, Друзья! 🐾');
      }
      const header=await p.locator('.site-navigation').evaluate(h=>({
        lang:document.documentElement.lang,skip:h.querySelector('.dsv-skip-link').textContent,
        label:h.querySelector('nav').getAttribute('aria-label'),
        links:Array.from(h.querySelectorAll('nav a'),a=>a.textContent.trim())
      }));
      try {
        assert.deepEqual(header,en?
          {lang:'en',skip:'Skip to content',label:'Sections',links:['Home','Links','Games','Posts','Chats','Friends']}:
          {lang:'ru',skip:'Перейти к содержимому',label:'Разделы',links:['Привет','Ссылки','Сыграть','Посты','Чаты','Друзья']});
      } catch { failures.push([name,locale,header.lang,header.links.join(' ')]); }
    }
    // The public guest adapter must remain separate even if a Preview link is pasted.
    p.on('dialog',d=>d.accept());
    await p.goto(origin+'/games.html#join=xo.11111111-1111-4111-8111-111111111111.000034');
    await p.waitForSelector('#board button');
    assert.equal(new URL(p.url()).pathname,'/tic-tac-toe.html');
    assert.equal(await p.locator('#netJoinConfirm').isHidden(),true);
    assert.equal(await p.locator('#soloPanel').isVisible(),true);
    await p.selectOption('#botFirst','player');
    await p.locator('#board button:enabled').first().click();
    await p.waitForFunction(()=>document.querySelectorAll('#board .x, #board .o').length===2);
    await p.goto(origin+'/chess.html');
    await p.click('#chessBoard [data-square=e2]');
    await p.click('#chessBoard [data-square=e4].move');
    await p.locator('#chessMoves').filter({hasText:'e4'}).waitFor();
    assert.ok(await p.isHidden('#chessLobby'));
    await context.close();
  }
  assert.deepEqual(failures,[]);
  console.log('PASS real static HTML/JS with isolated disabled-policy auth, external requests blocked, navigation and lang RU/EN on seven pages plus guest X/O bot and offline chess');
} finally { await browser.close(); }
