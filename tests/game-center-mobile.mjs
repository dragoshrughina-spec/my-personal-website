import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
import { snapshot } from './browser.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';

const [root, browser] = process.argv.slice(2);
const pages = ['tic-tac-toe','button'];
const driver = `
try {
const frames = [...document.querySelectorAll('iframe')];
await Promise.all(frames.map(frame => new Promise(resolve => {
  if (frame.contentDocument.readyState === 'complete' && frame.contentWindow.location.pathname.endsWith('.html')) resolve();
  else frame.addEventListener('load',resolve,{once:true});
})));
for(let attempt=0;attempt<50 && frames.some(f=>f.contentDocument.querySelector('main[data-policy-game]')?.hidden);attempt++)await new Promise(r=>setTimeout(r,20));
if(frames.some(f=>f.contentDocument.querySelector('main[data-policy-game]')?.hidden))throw Error('Disabled policy status did not open the game');
const docs = Object.fromEntries(frames.map(f => [f.dataset.page,f.contentDocument]));
const games = docs['tic-tac-toe'];
// The default is random. Explicitly exercise the player-first reset path here.
const first = games.querySelector('#botFirst');
first.value='player';
first.dispatchEvent(new Event('change',{bubbles:true}));
const cell = games.querySelector('#board button');
cell.click();
const played = cell.textContent.includes('✕') || cell.textContent.includes('X');
games.querySelector('#again').click();
const reset = !games.querySelector('#board button').textContent.trim();
games.querySelector('#netMode').click();
games.querySelector('#onlineMode').click();
const input=games.querySelector('#roomInput');
input.focus();
const roomControls=!games.querySelector('#netPanel').hidden && games.activeElement===input;
games.querySelector('#soloMode').click();
const b=docs.button;
await new Promise(r=>setTimeout(r,200));
const before=b.querySelectorAll('#leaders li').length;
b.querySelector('#moreRanks').click();
const expanded=b.querySelectorAll('#leaders li').length===10;
b.querySelector('#moreRanks').click();
const collapsed=b.querySelectorAll('#leaders li').length===3;
document.body.dataset.result=JSON.stringify({
 played,reset,roomControls,ranking:before===3 && expanded && collapsed,
 minimumCell:Math.min(games.querySelector('#board button').offsetWidth,games.querySelector('#board button').offsetHeight),
 overflow:frames.filter(f=>f.contentDocument.documentElement.scrollWidth>f.clientWidth).map(f=>f.dataset.page),
 width:frames[0].clientWidth,height:frames[0].clientHeight,
 navigation:docs.button.querySelector('a[href="account.html"]')!==null,
 loaded:Object.values(docs).filter(d=>d.title && d.querySelector('main')).length
});
} catch (e) { document.body.dataset.failure = e.message; }
`;
const server = createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  try {
    if(u.pathname==='/check'){
      const w=Number(u.searchParams.get('w')),h=Number(u.searchParams.get('h'));
      res.setHeader('Content-Type','text/html');
      res.end('<!doctype html><body>'+pages.map(p=>'<iframe data-page="'+p+'" src="/'+p+'.html" style="width:'+w+'px;height:'+h+'px;border:0"></iframe>').join('')+'<script type="module" src="/driver.js"></script>');
      return;
    }
    if(u.pathname==='/driver.js'){res.setHeader('Content-Type','text/javascript');res.end(driver);return;}
    if(!/^\/(?:[a-z-]+\.html|(?:css|js|games)\/[a-z0-9.-]+)$/i.test(u.pathname)){res.writeHead(404).end();return;}
    if(u.pathname==='/js/community-session.js'){
      res.setHeader('Content-Type','text/javascript');
      res.end(disabledPolicyFixture("export const client={auth:{onAuthStateChange:f=>f('INITIAL_SESSION',null)},rpc:async()=>({data:{total:55,mine:0,place:null,leaders:Array.from({length:10},(_,i)=>({username:'fixture'+i,avatar:'🐾',score:10-i}))}})}"));
      return;
    }
    const file=join(root,u.pathname.slice(1));
    const data=await readFile(file);
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'none'");
    res.setHeader('Content-Type',({'.html':'text/html','.css':'text/css','.js':'text/javascript'})[extname(file)]+'; charset=utf-8');
    res.end(data);
  } catch {res.writeHead(404).end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
  for(const [w,h] of [[360,800],[390,844],[768,1024],[1280,844]]){
    const stdout = await snapshot(browser, 'http://127.0.0.1:'+server.address().port+'/check?w='+w+'&h='+h, 'body[data-result], body[data-failure]');
    const raw=stdout.match(/data-result="([^"]+)"/)?.[1];
    assert.ok(raw, stdout.match(/data-failure="([^"]+)/)?.[1] || 'UI interaction did not complete: '+stdout.slice(0,100));
    const result=JSON.parse(raw.replaceAll('&quot;','"'));
    console.log(result);
    assert.equal(result.width,w);
    assert.equal(result.height,h);
    assert.equal(result.loaded,pages.length);
    assert.deepEqual(result.overflow,[]);
    assert.ok(result.played && result.reset && result.roomControls && result.ranking && result.navigation && result.minimumCell>=44);
  }
}finally{server.close();}
