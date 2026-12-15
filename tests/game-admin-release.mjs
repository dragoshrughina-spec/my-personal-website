import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isolatedBrowser, snapshot } from './browser.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { promisify } from 'node:util';

const [root, sha, browser] = process.argv.slice(2);
const run = promisify(execFile);
const git = async path => sha === 'WORKTREE'
  ? readFile(resolve(root, path), 'utf8')
  : (await run('git', ['-C', root, 'show', sha + ':' + path])).stdout;
const admin = await git('admin.html');
const controller = await git('js/community-admin.js');
const tree = await run('git', ['-C', root, 'ls-tree', '-r', '--name-only', sha === 'WORKTREE' ? 'HEAD' : sha, 'js', 'css']);
const assets = new Map(await Promise.all(tree.stdout.trim().split(/\r?\n/)
  .filter(path => /\.(?:js|css)$/.test(path))
  .map(async path => [path, await git(path)])));
const ownerId = controller.match(/^const ownerId = '([^']+)'/m)[1];
const token = 'simulated-firebase-token';
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/admin.html') {
      const imports = Object.fromEntries(['app', 'auth', 'database'].map(name => [
        'https://www.gstatic.com/firebasejs/11.10.0/firebase-' + name + '.js', '/mock-' + name + '.js'
      ]));
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'none'");
      res.end(admin.replace('<head>', `<head>
        <script type="importmap">${JSON.stringify({imports})}</script>
        <script>
          addEventListener('error', event => { document.documentElement.dataset.testError=event.message; });
          window.statsCalls=0;
          window.fetch=async (url,options)=>{
            const params=new URL(url).searchParams;
            if(params.get('mode')==='accounts') {
              if(options.headers.get('Authorization')!=='Bearer ${token}') return Response.json({}, {status:403});
              const accounts=['first','second'].map(id=>({id,username:id,email:id+'@example.invalid'}));
              const id=params.get('id');
              if(!id) return Response.json({accounts});
              if(id==='first') await new Promise(resolve=>window.finishFirst=()=>{delete window.finishFirst;resolve();});
              const account=accounts.find(a=>a.id===id);
              return Response.json({account:{...account,game_stats:{clicks:17,wins:6,draws:0,losses:2}},history:[]});
            }
            if(params.get('mode')!=='game-stats') return Response.json({});
            window.statsCalls++;
            if(options.headers.get('Authorization')!=='Bearer ${token}') return Response.json({}, {status:403});
            return Response.json({players:2,clicks:19,matches:7,rows:[{username:'fixture',score:11,played:4}]});
          };
        </script><script src="/assert.js" defer></script>`));
      return;
    }
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    if (url.pathname === '/mock-app.js') return res.end('export const initializeApp=()=>({});');
    if (url.pathname === '/mock-database.js') return res.end('export const getDatabase=()=>({}),ref=()=>({}),onValue=()=>{},set=()=>{},push=()=>{},runTransaction=()=>{};');
    if (url.pathname === '/mock-auth.js') return res.end(`
      const owner=new URL(location.href).searchParams.get('as')==='owner';
      const auth={currentUser:owner?{uid:'${ownerId}',getIdToken:async()=>'${token}'}:null};
      export const getAuth=()=>auth,onAuthStateChanged=(_,f)=>{
        (window.listeners??=[]).push(f);
        window.endSession=()=>{auth.currentUser=null;for(const fn of listeners)fn(null);};
        setTimeout(()=>f(auth.currentUser),0);
      };
      export const signInWithEmailAndPassword=()=>{},setPersistence=()=>{},browserSessionPersistence={},signOut=()=>{};
    `);
    if (url.pathname === '/js/community-session.js') return res.end(`
      const role=new URL(location.href).searchParams.get('as');
      const session=['member','moderator'].includes(role)?{user:{id:'fixture'},access_token:'member-token'}:null;
      export const client={auth:{onAuthStateChange:f=>setTimeout(()=>f('INITIAL_SESSION',session),0),getSession:async()=>({data:{session}})},
        rpc:async()=>({data:role==='moderator'?['comments.moderate']:[]})};
    `);
    if (url.pathname === '/assert.js') return res.end(`
      const role=new URL(location.href).searchParams.get('as');
      if(!new URL(location.href).searchParams.has('race')) addEventListener('load',()=>setTimeout(()=>{
        const nav=document.querySelector('[data-admin-view="statistics"]');
        const panel=document.querySelector('[data-view-panel="statistics"]');
        const controls=document.querySelector('#communityOwner');
        if(role==='owner' && panel.hidden) nav.click();
        if(role!=='owner') nav.click();
        setTimeout(()=>{
          const visible=el=>!!el.getClientRects().length;
          const ok=!document.documentElement.dataset.testError && (role==='owner'
            ? visible(nav)&&visible(panel)&&statsCalls>0&&gameActivity.textContent.includes('19')&&gameActivity.textContent.includes('7')&&gamePlayers.textContent.includes('@fixture')&&gamePlayers.textContent.includes('4')
            : !visible(nav)&&!visible(panel)&&statsCalls===0&&(role!=='moderator'||visible(controls)));
          document.body.dataset.testResult=ok?'pass':'fail';
          document.body.dataset.testDetails=[visible(nav),visible(panel),visible(controls),statsCalls].join(',');
        },200);
      },200),{once:true});
    `);
    if (/^\/css\/[\w.-]+\.css$/.test(url.pathname)) res.setHeader('Content-Type','text/css');
    if (assets.has(url.pathname.slice(1))) return res.end(assets.get(url.pathname.slice(1)));
    res.writeHead(404).end();
  } catch {
    res.writeHead(500).end();
  }
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  for (const role of ['owner', 'moderator', 'member', 'guest']) {
    const stdout = await snapshot(browser, 'http://127.0.0.1:' + server.address().port + '/admin.html?as=' + role + '#statistics', 'body[data-test-result]');
    assert.ok(/data-test-result="pass"/.test(stdout), role + ' ' + stdout.match(/data-test-(?:details|error)="[^"]+"/g));
    console.log(role + ': pass');
  }
  await isolatedBrowser(browser, async page => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width:390, height:844 });
    await page.goto('http://127.0.0.1:' + server.address().port + '/admin.html?as=owner&race=1#users');
    const open = id => page.locator('[data-account-id="' + id + '"] button').click({timeout:5000});
    const pending = async () => {
      await open('first');
      await page.waitForFunction(()=>typeof window.finishFirst==='function', null, {timeout:3000});
    };
    const release = () => page.evaluate(async () => {
      window.finishFirst();
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    });
    await pending();
    await open('second');
    const profile=page.locator('#accountProfile');
    await profile.locator('.player-record').waitFor({timeout:3000});
    await release();
    assert.match(await profile.textContent(), /second@example\.invalid/);
    assert.doesNotMatch(await profile.textContent(), /first@example\.invalid/);
    assert.deepEqual(await profile.locator('.player-record dd').allTextContents(),['17','6','0','2']);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await pending();
    await page.evaluate(()=>window.endSession());
    await release();
    assert.equal(await profile.textContent(),'');
    assert.equal(await page.locator('#accountsList').textContent(),'');
    assert.equal(await profile.isHidden(),true);
    assert.deepEqual(errors,[]);
    console.log('mobile: latest account only, zero draws, owner logout during pending read: pass');
  });
} finally {
  server.close();
}
