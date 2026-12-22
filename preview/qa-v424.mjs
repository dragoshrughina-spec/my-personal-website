// Local QA only. Three independent authenticated players and a separate
// Playwright owner fixture share the same transient PGlite and Pixel relay.
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startPreview} from './multiplayer.mjs';
import {openPixelOwner} from '../tests/fixtures/pixel-admin-page.mjs';

export async function startQA({engine,executablePath,headless=true}) {
  const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
  const server=await startPreview({engine,port:0});
  const {origin,invitations}=server;
  let browser;
  async function close() {
    try { await browser?.close(); } finally { await server.close(); }
  }
  try {
    browser=await chromium.launch({executablePath,headless});
    async function page(locale,width) {
      const context=await browser.newContext({locale,viewport:{width,height:860},
        isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin
        ? route.continue() : route.abort());
      return context.newPage();
    }
    async function login(name,locale,width) {
      const p=await page(locale,width);
      await p.goto(origin);
      await p.fill('[name=code]',invitations[name]);
      await p.click('form button');
      await p.waitForURL(origin+'/friends.html');
      await p.waitForSelector('#xoCreateCodeBtn:enabled');
      return p;
    }
    const [alice,bobby,carol,owner]=await Promise.all([
      login('alice','ru-RU',1280),login('bobby','en-US',390),
      login('carol','ru-RU',320),page('en-US',1280)
    ]);
    await openPixelOwner(owner,server);
    await owner.locator('#pixelAdmin').getByRole('button',{name:'History',exact:true}).waitFor();
    return {origin,alice,bobby,carol,owner,browser,close};
  } catch(error) {
    await close();
    throw error;
  }
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [engine,executablePath,flag]=process.argv.slice(2);
  if(!engine || !executablePath || (flag && flag!=='--smoke')) throw Error('Expected PGLITE_PATH BROWSER [--smoke]');
  const qa=await startQA({engine,executablePath,headless:flag==='--smoke'});
  try {
    console.log('PASS local QA',qa.origin,'alice, bobby, carol and isolated Pixel owner');
    if(!flag){
      console.log('Close Chromium or press Ctrl+C to stop. Preview expires after 2 hours.');
      await new Promise(done=>{
        const timer=setTimeout(done,2*60*60*1000);
        timer.unref();
        qa.browser.once('disconnected',done);
        process.once('SIGTERM',done);
        process.once('SIGINT',done);
      });
    }
  } finally { await qa.close(); }
}
