// node tests/language-version-v4214.mjs <chromium> [http://127.0.0.1:8814/]
// Test through the actual header, in fresh browser contexts. No cloud calls or screenshots.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const [executablePath,existing]=process.argv.slice(2);
const labels={
  ru:['Привет','Ссылки','Сыграть','Посты','Чаты','Друзья'],
  en:['Home','Links','Games','Posts','Chats','Friends']
};
const sw='header.site-navigation button[data-language]';
const nav='header.site-navigation .dsv-nav-links a';

async function header(p,lang){
  await p.locator('html[lang="'+lang+'"] '+sw+'[data-language="'+lang+'"][aria-pressed="true"]').waitFor();
  const where=new URL(p.url()).pathname+' '+lang;
  assert.equal(await p.locator(sw).count(),2,where);
  assert.equal(await p.locator(sw+'[data-language="'+(lang==='en'?'ru':'en')+'"]').getAttribute('aria-pressed'),'false',where);
  assert.deepEqual((await p.locator(nav).allTextContents()).map(s=>s.trim()),labels[lang],where);
  const result=await p.evaluate(({sw,nav})=>{
    const controls=[...document.querySelectorAll(sw)];
    const rect=el=>el.getBoundingClientRect();
    const siblings=[...document.querySelectorAll(nav+',header.site-navigation .account-entry,header.site-navigation .dsv-brand-stamp,'+sw)];
    return {
      overflow:document.documentElement.scrollWidth-innerWidth,
      controls:controls.map(el=>{
        const r=rect(el);
        const overlap=siblings.some(other=>{
          if(other===el)return false;
          const b=rect(other);
          return Math.min(b.right,r.right)-Math.max(b.left,r.left)>1 &&
            Math.min(b.bottom,r.bottom)-Math.max(b.top,r.top)>1;
        });
        return {label:el.hasAttribute('aria-label')||!!el.closest('[role=group][aria-label]'),
          visible:r.width>0&&r.height>0&&r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1,
          overlap,keyboard:el.tabIndex>=0&&!el.disabled};
      })
    };
  },{sw,nav});
  assert.ok(result.overflow<=1,where+' page overflow: '+result.overflow);
  for(const state of result.controls)assert.deepEqual(state,{label:true,visible:true,overlap:false,keyboard:true},where);
}
async function version(p,lang){
  const footer=p.locator('footer.dsv-footer');
  const text=await footer.innerText();
  assert.match(text,/©\s*2026/);
  assert.match(text,lang==='ru'?/Сделано от скуки/i:/made out of boredom/i);
  // The release label must match this candidate, not merely any version-shaped text.
  assert.equal(text.match(/\bv\d+\.\d+\.\d+\s*·\s*Beta\b/g)?.length,1);
  assert.equal(await footer.count(),1);
  const badge=footer.locator('.dsv-version');
  assert.equal(await p.locator('.dsv-version').count(),1,'exactly one version badge on the page');
  assert.ok(await badge.isVisible(),'version badge must be visible');
  assert.match(await badge.innerText(),/^v4\.2\.16\s*·\s*Beta$/);
  assert.equal(await badge.getAttribute('role'),'group');
  assert.equal(await badge.getAttribute('aria-label'),lang==='ru'?'Версия сайта':'Site version');
}

let base=existing,folder,server,browser;
try{
  if(!base){
    folder=await mkdtemp(join(tmpdir(),'dragos-locale-'));
    execFileSync(process.execPath,['preview/demo-build.mjs',folder]);
    server=spawn(process.execPath,['preview/demo-serve.mjs',folder,'0'],{stdio:['ignore','pipe','inherit']});
    const [ready]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo unavailable');})]);
    base=ready.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  }
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  browser=await chromium.launch({executablePath,headless:true});
  for(const [width,locale] of [[320,'ru-RU'],[390,'fr-FR'],[1280,'ru-RU'],[1280,'en-US']]){
    const touch=width<500,errors=[];
    const ctx=await browser.newContext({viewport:{width,height:800},locale,isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
    try{
      await ctx.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
      const p=await ctx.newPage(),go=loc=>touch?loc.tap():loc.click();
      p.setDefaultTimeout(6500);
      p.on('pageerror',e=>errors.push(e.name));
      p.on('response',r=>{if(r.status()>=400)errors.push(new URL(r.url()).pathname);});
      const choose=async lang=>{
        const button=p.locator(sw+'[data-language="'+lang+'"]');
        if(!touch&&lang==='ru')await button.press('Enter');
        else await go(button);
        await header(p,lang);
      };
      const visit=async(name,lang)=>{
        await go(p.locator(nav+'[href="'+name+'.html"]'));
        await p.waitForURL(base+name+'.html');
        await header(p,lang);
      };
      await p.goto(base+'index.html');
      const initial=locale==='en-US'?'en':'ru';
      await header(p,initial);
      await version(p,initial);
      if(initial==='ru')await choose('en');
      await version(p,'en');
      await visit('games','en');
      await p.reload();
      await header(p,'en');
      assert.deepEqual(await p.locator('.game-card a').allTextContents(),Array(5).fill('Play'));
      if(width===390){
        for(const [path,selector,expected] of [
          ['tic-tac-toe','#soloMode',/Vs Bot/i],['chess','#chessGameStatus',/To move: White/i],
          ['battleship','#seaNotice',/needs a server/i],['pixel','#pixelPlace',/Place pixel/i],
          ['button','main h1',/pointless/i],['friends','main h1',/Friends/],
          ['account','#accountHeading',/profile|account/i],['links','main h1',/[a-z]/i],
          ['posts','main h1',/Posts/],['chats','main h1',/Chats/]
        ]){
          await p.goto(base+path+'.html');
          await header(p,'en');
          await p.locator(selector).filter({hasText:expected}).first().waitFor({state:'attached'});
          if(path==='posts')await p.getByText('Партия на перемене 🎮',{exact:true}).first().waitFor();
          if(path==='chats')await p.locator('#chatMessages').filter({hasText:'сыграем вместе?'}).waitFor();
        }
      }
      // Verify language changes the *current* page. A translated reload can
      // look correct yet silently discard an unsent draft, game or invite.
      if(width===390){
        await p.goto(base+'chats.html');
        const message=p.locator('textarea[name="message"]');
        const draft='Home / Играть / Prieteni: 007';
        await message.fill(draft);
        await p.evaluate(()=>{
          window.__localeQaChanges=0;
          window.addEventListener('dsv:languagechange',()=>window.__localeQaChanges++);
        });
        await choose('ru');
        assert.equal(await message.inputValue(),draft,'switch must not clear or translate an unsent draft');
        await choose('en');
        assert.equal(await message.inputValue(),draft);
        assert.equal(await p.evaluate(()=>window.__localeQaChanges),2,'one event per change, no document reload');
        assert.equal(await p.evaluate(()=>localStorage.getItem('dsv-language')),'en');
        await p.locator('#chatMessages').filter({hasText:'сыграем вместе?'}).waitFor();
        console.log('PASS chat draft, original message, two in-place language events');
      }
      if(width===1280&&locale==='en-US'){
        await p.goto(base+'tic-tac-toe.html');
        await go(p.locator('#netMode'));
        await go(p.locator('#localMode'));
        const cell=i=>p.locator('#localBoard button').nth(i);
        for(const i of [0,3])await go(cell(i));
        const grid=()=>p.locator('#localBoard button').evaluateAll(cells=>cells.map(c=>[c.disabled,c.textContent.trim()]));
        const before=await grid();
        assert.equal(before.filter(([disabled])=>disabled).length,2);
        await choose('ru');
        assert.deepEqual(await grid(),before,'switch must not reset or swap moves');
        for(const i of [1,4,2])await go(cell(i));
        assert.equal(await p.locator('#localBoard .win').count(),3,'same match can be completed');
        await choose('en');
        assert.equal(await p.locator('#localBoard .win').count(),3);
        const route='tic-tac-toe.html?room=11111111-1111-4111-8111-111111111111&invite=22222222-2222-4222-8222-222222222222';
        await p.goto(base+route);
        await header(p,'en');
        const inviteUrl=p.url();
        await choose('ru'); await choose('en');
        assert.equal(p.url(),inviteUrl,'language alone cannot alter room intent or accept an invitation');
        console.log('PASS hotseat win across locale change, preserved room URL');
      }
      await visit('index','en');
      await choose('ru');
      await p.reload();
      await header(p,'ru');
      await version(p,'ru');
      await visit('games','ru');
      assert.deepEqual(await p.locator('.game-card a').allTextContents(),Array(5).fill('Играть'));
      assert.deepEqual(errors,[]);
      console.log('PASS',width,locale,'language preference, reload, header, navigation, build badge');
    }finally{await ctx.close();}
  }
}finally{
  await browser?.close();
  if(server&&server.exitCode===null){const done=once(server,'exit');server.kill();await done;}
  if(folder)await rm(folder,{recursive:true,force:true});
}
