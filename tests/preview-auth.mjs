import { isolatedBrowser } from './browser.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = mkdtempSync(join(tmpdir(),'preview-auth-'));
const base = 'http://127.0.0.1:8181/account.html';
const fixture = `
export function createClient(url,key,{auth:options}) {
  if (!options || options.flowType !== 'pkce' || options.detectSessionInUrl !== false ||
      url !== 'https://udsvbdusippbtoppkteq.supabase.co') throw Error('Unexpected SDK configuration');
  const session = {user:{id:'fixture'}};
  window.calls=[];
  const record = (name,redirect) => { calls.push([name,redirect]); return {data:{}}; };
  return {
    rpc:async()=>({data:[]}),
    from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null})})})}),
    auth:{
      onAuthStateChange:fn=>fn('INITIAL_SESSION',null),
      signInWithPassword:async()=>record('login'),
      signUp:async p=>record('register',p.options.emailRedirectTo),
      resetPasswordForEmail:async (_,p)=>record('reset',p.redirectTo),
      signInWithOAuth:async p=>record(p.provider,p.options.redirectTo),
      exchangeCodeForSession:async code=>{
        record('exchange',code);
        return {data:{session,redirectType:location.search.includes('flow=recovery')?'recovery':'signin'}};
      },
      getSession:async()=>({data:{session}}),
      updateUser:async()=>record('update')
    }
  };
}`;
try {
  execFileSync(process.execPath,['preview/build.mjs',root],{env:{...process.env,
    PREVIEW_FIREBASE_WEB_KEY:'',PREVIEW_FIREBASE_PROJECT:'',PREVIEW_FIREBASE_OWNER_UID:''}});
  const files = new Set(readdirSync(root,{recursive:true}).map(p=>p.replaceAll('\\','/')));
  await isolatedBrowser(process.argv[2],async page=>{
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.name));
    await page.route('**/*',route=>{
      const u=new URL(route.request().url());
      if(u.href==='https://esm.sh/@supabase/supabase-js@2.117.2')
        return route.fulfill({contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'},body:fixture});
      const path=u.pathname.slice(1);
      if(u.origin!==new URL(base).origin || !files.has(path)) return route.abort();
      return route.fulfill({body:readFileSync(join(root,path)),contentType:path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html; charset=utf-8'});
    });
    await page.addInitScript(()=>localStorage.setItem('dragosvsegda-preview-config',
      JSON.stringify({ref:'udsvbdusippbtoppkteq',key:'sb_publishable_fixture'})));
    await page.goto(base);
    for(const mode of ['login','register','reset']){
      await page.click('[data-auth-mode="'+mode+'"]');
      await page.fill('#emailAuth input[type=email]','fixture@example.invalid');
      if(mode!=='reset') await page.fill('#emailAuth input[type=password]','fixture-only');
      await page.click('#emailAuth button[type=submit]');
    }
    await page.click('#googleSignIn');
    assert.deepEqual(await page.evaluate(()=>calls.map(([a,b])=>[a,b||null])),
      [['login',null],['register',base],['reset',base+'?flow=recovery'],['google',base]]);
    await page.goto(base+'?code=mock');
    await page.waitForSelector('#communityProfile');
    assert.equal(page.url(),base);
    assert.equal(await page.isVisible('#newPassword'),false);
    await page.goto(base+'?flow=recovery&code=mock');
    await page.waitForSelector('#newPassword');
    assert.equal(page.url(),base);
    for(const field of await page.locator('#newPassword input').all()) await field.fill('fixture-updated');
    await page.click('#newPassword button[type=submit]');
    assert.deepEqual(await page.evaluate(()=>calls.map(c=>c[0])),['exchange','update']);
    assert.deepEqual(errors,[]);
    console.log('Preview email, registration, reset, Google redirect, PKCE callbacks and password change passed (mock SDK)');
  });
} finally { rmSync(root,{recursive:true,force:true}); }
