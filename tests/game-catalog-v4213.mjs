// Exercise the actual demo entry point. No cloud adapters, user data or screenshots.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const [executablePath,existing]=process.argv.slice(2);
const pages=new Map([
  ['tic-tac-toe','#board button'],['button','#pointButton'],['pixel','#pixelBoard'],
  ['chess','#chessBoard button'],['battleship','#seaNotice']
]);
let base=existing,folder,server,browser;
try{
  if(!base){
    folder=await mkdtemp(join(tmpdir(),'dragos-catalog-'));
    execFileSync(process.execPath,['preview/demo-build.mjs',folder]);
    server=spawn(process.execPath,['preview/demo-serve.mjs',folder,'0'],{stdio:['ignore','pipe','inherit']});
    const [ready]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('demo unavailable');})]);
    base=ready.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
  }
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  browser=await chromium.launch({executablePath,headless:true});
  for(const width of [320,390,1280])for(const locale of ['ru','en']){
    const touch=width<500,errors=[];
    const ctx=await browser.newContext({viewport:{width,height:800},locale,isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
    await ctx.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
    const p=await ctx.newPage(),go=loc=>touch?loc.tap():loc.click();
    p.setDefaultTimeout(6000);
    p.on('pageerror',e=>errors.push(e.name));
    p.on('response',r=>{if(r.status()>=400)errors.push(new URL(r.url()).pathname);});
    await p.goto(base+'games.html');
    const cards=p.locator('.game-card');
    await p.waitForSelector('html[lang='+locale+'] .game-card');
    assert.equal(await cards.count(),5);
    assert.equal(await p.locator('#game,#board,#netBoard,#soloPanel,#gameFocus,script[src*="tic-tac-toe"]').count(),0);
    assert.deepEqual(await cards.locator('a').allTextContents(),Array(5).fill(locale==='ru'?'Играть':'Play'));
    const dims=await p.evaluate(()=>({
      overflow:document.documentElement.scrollWidth-innerWidth,
      first:[...document.querySelectorAll('.game-card')].map(el=>el.offsetTop),
      fit:[...document.querySelectorAll('.game-card')].every(el=>{
        const link=el.querySelector('a');
        return el.querySelector('h2').textContent.trim() && el.querySelector('p').textContent.trim() &&
          el.scrollWidth<=el.clientWidth+1 && link.offsetHeight>=44;
      })
    }));
    assert.ok(dims.overflow<=1 && dims.fit);
    assert.equal(dims.first.filter(y=>y===dims.first[0]).length,touch?1:3);
    if(width===1280){
      // The owner's short laptop viewport should show both rows at once.
      await p.setViewportSize({width:1186,height:686});
      assert.ok(await cards.evaluateAll(items=>items.every(el=>el.getBoundingClientRect().bottom<=innerHeight)));
      await p.setViewportSize({width:800,height:800});
      assert.equal(await cards.evaluateAll(items=>items.filter(el=>el.offsetTop===items[0].offsetTop).length),2);
      await p.setViewportSize({width,height:800});
    }
    for(const [game,target] of pages){
      await go(cards.locator('a[href="'+game+'.html"]'));
      await p.waitForURL(base+game+'.html');
      await p.locator(target).first().waitFor();
      if(game==='battleship'){
        // The CSP-locked static demo has no authoritative game server.
        // tests/battleship-browser.mjs checks play from the same card with local SQL.
        await p.locator('#seaNotice').filter({hasText:locale==='ru'?'нужен сервер':'needs a server'}).waitFor();
        assert.ok(await p.locator('#lobby').isHidden());
      }
      if(game==='tic-tac-toe'){
        await p.selectOption('#botFirst','player');
        await go(p.locator('#board button').first());
        await p.waitForFunction(()=>document.querySelectorAll('#board :is(.x,.o)').length===2);
        await go(p.locator('#netMode'));
        await go(p.locator('#localMode'));
        for(const i of [0,3,1,4,2])await go(p.locator('#localBoard button').nth(i));
        assert.equal(await p.locator('#localBoard .win').count(),3);
        assert.equal((await p.locator('.xo-back span').last().textContent()),locale==='ru'?'К играм':'Back to games');
        await go(p.locator('.xo-back'));
      }else await go(p.locator('nav a[href="games.html"]'));
      await p.waitForURL(base+'games.html');
    }
    if(width===1280){
      const room='11111111-1111-4111-8111-111111111111',invite='22222222-2222-4222-8222-222222222222';
      for(const part of ['#game','?room='+room,'?room='+room+'&invite='+invite,'#join=xo.'+room+'.000034']){
        await p.goto(base+'games.html'+part);
        await p.waitForURL(base+'tic-tac-toe.html'+(part==='#game'?'':part));
        await p.waitForSelector('#soloPanel');
      }
    }
    assert.deepEqual(errors,[]);
    await ctx.close();
    console.log('PASS',width,locale,touch?'touch':'mouse','5 games, bot reply, local win, back');
  }
}finally{
  await browser?.close();
  if(server && server.exitCode===null){const done=once(server,'exit');server.kill();await done;}
  if(folder)await rm(folder,{recursive:true,force:true});
}
