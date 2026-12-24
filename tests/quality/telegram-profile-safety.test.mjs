import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { bindAccountTelegram } from '../../js/account-telegram.js';
import { consumeTelegramCallback, extractAndScrubTelegramCallback, isUnsafeTelegramCallback, TELEGRAM_CALLBACK_SYMBOL } from '../../js/telegram-link.js';

const source = readFileSync(new URL('../../js/telegram-callback-scrub.js', import.meta.url),'utf8');
const ORIGIN = 'https://fixture.invalid';
const STATE = 'A'.repeat(43);
const ADDRESS = ORIGIN + '/account.html?telegram=callback&code=synthetic&state='+STATE;
function blockedLocation() {
  return {
    href: ADDRESS,
    replaced: 0,
    replace(next) {
      this.replaced++;
      this.href = new URL(next,this.href).href;
    },
  };
}
function failingHistory(mode) {
  return mode === 'absent' ? null : {
    state: null,
    replaceState() { if(mode==='throw') throw Error('synthetic restricted history'); },
  };
}

for (const mode of ['throw','absent','no-op']) {
  test('head scrub failure ('+mode+') discards rather than releases callback', () => {
    const sandbox={URL,Symbol,location:blockedLocation(),history:failingHistory(mode)};
    sandbox.globalThis=sandbox;
    runInNewContext(source,sandbox);
    assert.notEqual(sandbox[TELEGRAM_CALLBACK_SYMBOL]?.()?.kind,'callback');
    assert.notEqual(consumeTelegramCallback(sandbox)?.kind,'callback');
    assert.equal(sandbox.location.href,ORIGIN+'/account.html');
    assert.equal(sandbox.location.replaced,1);
  });
  test('fallback scrub failure ('+mode+') discards rather than releases callback', () => {
    const loc=blockedLocation();
    assert.notEqual(extractAndScrubTelegramCallback(loc,failingHistory(mode))?.kind,'callback');
    assert.equal(loc.href,ORIGIN+'/account.html');
    assert.equal(loc.replaced,1);
  });
}

test('a refused replacement navigation stays blocked and cannot initialize the Supabase client',()=>{
  const loc=blockedLocation();loc.replace=()=>{throw Error('synthetic restricted navigation');};
  const sandbox={URL,Symbol,location:loc,history:failingHistory('throw')};
  sandbox.globalThis=sandbox;
  runInNewContext(source,sandbox);
  assert.equal(isUnsafeTelegramCallback(sandbox),true);
  assert.equal(runInNewContext("Boolean(globalThis[Symbol.for('dsv.telegram.callback.blocked.v1')])",sandbox),true);
  assert.notEqual(consumeTelegramCallback(sandbox)?.kind,'callback');

  // Execute the actual session initializer with only its imports stubbed:
  // no SDK, provider key, network, or Supabase instance is used.
  const init=readFileSync(new URL('../../js/community-session.js',import.meta.url),'utf8')
    .replace(/^import .*;$/gm,'')
    .replace('export const client','globalThis.client');
  let initialized=0;
  sandbox.createClient=()=>{initialized++;return {}};
  sandbox.supabasePublishableKey='synthetic';
  sandbox.isUnsafeTelegramCallback=()=>isUnsafeTelegramCallback(sandbox);
  runInNewContext(init,sandbox);
  assert.equal(initialized,0);
  assert.equal(sandbox.client,null);

  // A normal Supabase OAuth callback is unaffected.
  const normal={URL,Symbol,location:{href:ORIGIN+'/account.html?code=synthetic-auth'},createClient:sandbox.createClient,supabasePublishableKey:'synthetic'};
  normal.globalThis=normal;
  normal.isUnsafeTelegramCallback=()=>isUnsafeTelegramCallback(normal);
  runInNewContext(init,normal);
  assert.equal(initialized,1);
  assert.ok(normal.client);
});

function node() {
  return Object.assign(new EventTarget(),{
    dataset:{}, checked:false, hidden:false, disabled:false, textContent:'',
    setAttribute(){}, focus(){},
  });
}
const USER='11111111-1111-4111-8111-111111111111';
const otherUser='22222222-2222-4222-8222-222222222222';
const session=(id=USER,token='first')=>({user:{id},access_token:'fixture.'+token});
const LINK={username:'synthetic',phoneVerified:false,phoneMasked:null,linkedAt:'2026-01-01T00:00:00Z'};
const ready=(link=null)=>({ok:true,enabled:true,link});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred() {
  let resolve;
  const promise=new Promise(r=>resolve=r);
  return {promise,resolve};
}
function fixture(initialCallback=null) {
  const original={window:globalThis.window,document:globalThis.document,callback:globalThis[TELEGRAM_CALLBACK_SYMBOL]};
  globalThis.window=new EventTarget();
  globalThis.document={querySelector:()=>null,body:{dataset:{}}};
  if(initialCallback)globalThis[TELEGRAM_CALLBACK_SYMBOL]=()=>initialCallback;
  const children=new Map();
  const root=Object.assign(node(),{
    querySelector(selector){if(!children.has(selector))children.set(selector,node());return children.get(selector);},
    querySelectorAll(){return [];},
  });
  const runs=[];
  const navigations=[];
  const controller=bindAccountTelegram(null,{root,navigate:url=>navigations.push(url),transport:{
    configured:true,
    request(action,request) {
      const pending=deferred();
      runs.push({action,request,...pending});
      return pending.promise;
    },
  }});
  delete globalThis[TELEGRAM_CALLBACK_SYMBOL];
  const click=name=>root.querySelector('[data-telegram-'+name+']').dispatchEvent(new Event('click'));
  return {root,controller,runs,navigations,click,finish(){
    controller.destroy();
    if(original.window===undefined)delete globalThis.window;else globalThis.window=original.window;
    if(original.document===undefined)delete globalThis.document;else globalThis.document=original.document;
    if(original.callback!==undefined)globalThis[TELEGRAM_CALLBACK_SYMBOL]=original.callback;
  }};
}

for(const action of ['status','start','finish','unlink']) {
  test('same-actor refresh during '+action+' settles exactly once, without replay',async()=>{
    const f=fixture(action==='finish'?{kind:'callback',code:'synthetic',state:STATE}:null);
    try {
      f.controller.setSession(session());
      if(action==='start'||action==='unlink') {
        f.runs[0].resolve(ready(action==='unlink'?LINK:null));
        await tick();
        if(action==='unlink'){f.click('unlink');f.click('confirm-unlink');}else f.click('link');
      }
      const current=f.runs.at(-1);
      assert.equal(current.action,action);
      const count=f.runs.length;
      f.controller.setSession(session(USER,'refreshed'));
      assert.equal(f.runs.length,count);
      current.resolve(action==='start'?{ok:true,authorizationUrl:ORIGIN+'/synthetic',expiresAt:new Date(Date.now()+500).toISOString()}:ready(action==='finish'?LINK:null));
      await tick();
      if(action==='start') {
        assert.equal(f.navigations.length,1);
        await new Promise(resolve=>setTimeout(resolve,550));
        assert.equal(f.root.dataset.telegramPhase,'expired');
      }else {
        assert.equal(f.root.dataset.telegramPhase,'ready');
      }
      assert.equal(f.runs.length,count,'must not replay request on same-actor session refresh');
    } finally {f.finish();}
  });
}

test('different actor still invalidates previous result',async()=>{
  const f=fixture();
  try {
    f.controller.setSession(session());
    f.controller.setSession(session(otherUser));
    assert.equal(f.runs.length,2);
    f.runs[1].resolve(ready());await tick();
    f.runs[0].resolve(ready(LINK));await tick();
    assert.equal(f.root.dataset.telegramPhase,'ready');
    assert.equal(f.root.querySelector('[data-telegram-handle]').textContent,'');
  }finally {f.finish();}
});

test('initial link ignores legacy or injected consent controls and hidden phone confirmation',async()=>{
  const f=fixture();
  try {
    f.controller.setSession(session());f.runs[0].resolve(ready());await tick();
    // These nonexistent legacy inputs simulate stale/injected browser state.
    f.root.querySelector('[data-telegram-phone-consent]').checked=true;
    f.root.querySelector('[data-telegram-replace-phone]').checked=true;
    f.click('verify-phone');f.click('confirm-phone');f.click('confirm-replace');
    assert.equal(f.runs.length,1,'unlinked actor cannot start a hidden phone flow');
    f.click('link');f.click('link');
    assert.equal(f.runs.length,2,'duplicate submission does not create another attempt');
    assert.deepEqual(f.runs[1].request.params,{replace:false,phoneConsent:false});
    f.runs[1].resolve({ok:false,error:'UPSTREAM'});await tick();
    assert.equal(f.navigations.length,0);
  } finally {f.finish();}
});

test('linked phone verification requires its own explicit affirmative action, cancellation and ordinary replacement never opt in',async()=>{
  const f=fixture();
  try {
    f.controller.setSession(session());f.runs[0].resolve(ready(LINK));await tick();
    f.click('confirm-phone');
    assert.equal(f.runs.length,1,'direct hidden submit must do nothing');
    f.click('verify-phone');f.click('confirm-replace');f.click('cancel-phone');f.click('confirm-phone');
    assert.equal(f.runs.length,1,'opening then cancelling must do nothing');
    f.click('replace');
    f.root.querySelector('[data-telegram-replace-phone]').checked=true;
    f.click('confirm-phone');f.click('confirm-replace');f.click('confirm-replace');
    assert.equal(f.runs.length,2,'ordinary replacement starts exactly once');
    assert.deepEqual(f.runs[1].request.params,{replace:true,phoneConsent:false});
    f.runs[1].resolve({ok:false,error:'UPSTREAM'});await tick();
    f.click('verify-phone');f.click('confirm-phone');f.click('confirm-phone');
    f.controller.setSession(session(USER,'refreshed'));
    assert.equal(f.runs.length,3);
    assert.deepEqual(f.runs[2].request.params,{replace:true,phoneConsent:true});
    f.runs[2].resolve({ok:true,authorizationUrl:ORIGIN+'/synthetic',expiresAt:new Date(Date.now()+1000).toISOString()});await tick();
    assert.equal(f.navigations.length,1,'one explicit phone confirmation navigates once');
  } finally {f.finish();}
});

test('switching account cancels an open phone confirmation; a new linked actor needs fresh explicit choice',async()=>{
  const f=fixture();
  try {
    f.controller.setSession(session());f.runs[0].resolve(ready(LINK));await tick();
    f.click('verify-phone');
    f.controller.setSession(session(otherUser,'other'));
    f.click('confirm-phone');assert.equal(f.runs.length,2);
    f.runs[1].resolve(ready(LINK));await tick();
    f.click('confirm-phone');assert.equal(f.runs.length,2);
    f.click('verify-phone');f.click('confirm-phone');
    assert.equal(f.runs.length,3);
    assert.deepEqual(f.runs[2].request,{token:'fixture.other',params:{replace:true,phoneConsent:true}});
    f.runs[2].resolve({ok:false,error:'UPSTREAM'});await tick();
  } finally {f.finish();}
});
