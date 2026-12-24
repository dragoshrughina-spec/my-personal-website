import {disabledPolicyFixture} from './fixtures/disabled-policy.mjs';
import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';
import{createRequire}from'node:module';import{fixture,promo,castle,start,finalIndex}from'./chess-special-moves-v427.mjs';
import{Chess}from'../js/vendor/chess-1.4.0.mjs';
const{chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const root=new URL('../',import.meta.url),base='http://127.0.0.1:8799';
const browser=await chromium.launch({executablePath:process.argv[2],args:['--no-sandbox'],headless:true});
try{
const ctx=await browser.newContext({locale:process.env.CHESS_UI_LOCALE||'en',viewport:{width:390,height:844},hasTouch:true,isMobile:true}),p=await ctx.newPage();p.setDefaultTimeout(4500);
let f,calls=[],practice=false;
await p.exposeBinding('chessTest',async(_,args)=>{
 if(args.action==='me'){const r=await f.api(f.w,{action:'snapshot'});return{room:r.data,rated:false,rating:1200};}
 const r=await f.api(f.w,args);calls.push({args,status:r.status,data:r.data});if(r.status!==200)throw Error(r.error);return r.data;
});
const included=new Set(['chess.html','js/native-chess.js','js/vendor/chess-1.4.0.mjs','js/friend-session.js','js/social-locale.js','js/policy-state.js','js/policy-game-entry.js','js/chess.js','css/chess.css','css/design-tokens-v4.css','css/game-center.css','css/style.css','css/navigation-v4.css','css/public-v4.css','css/legal.css']);
await ctx.route('**/*',async route=>{
 const u=new URL(route.request().url()),path=u.pathname.slice(1);
 if(u.origin!==base)return route.abort();
 let body='';
 if(included.has(path))body=await readFile(new URL(path,root),'utf8');
 else if(path==='js/chess-transport.js' && practice)body='export const send=null;';
 else if(path==='js/chess-transport.js')body="export const send=(args,signal)=>args.action==='wait'?new Promise((_,no)=>signal.addEventListener('abort',()=>no(signal.reason),{once:true})):window.chessTest(args);";
 else if(path==='js/community-session.js')body=disabledPolicyFixture(`const user={id:${JSON.stringify(f.w)}};export const client={auth:{onAuthStateChange(f){queueMicrotask(()=>f('INITIAL_SESSION',{user}));return{}},async getSession(){return{data:{session:{user}}}}},rpc(){return Promise.resolve({data:[],error:null})}};`);
 const contentType=path==='chess.html'?'text/html':path.endsWith('.css')?'text/css':'text/javascript';
 return route.fulfill({contentType,body});
});
async function board(pos,setup){
 f=fixture(finalIndex,pos);calls=[];if(setup)await setup(f);
 await p.goto(base+'/chess.html');await p.locator('#chessGameStatus').filter({hasText:/you: White|вы: Белые/i}).waitFor();
}
async function pick(fr,to){await p.click('[data-square='+fr+']');await p.click('[data-square='+to+'].move');await p.waitForFunction(()=>!document.querySelector('#chessCreate').disabled);}
let n=0;
for(const type of ['q','r','b','n']){
 await board(promo);assert.deepEqual(await p.locator('#chessPromotion option').evaluateAll(os=>os.map(o=>o.value)),['q','r','b','n']);
 assert.ok(await p.locator('#chessPromotion').isHidden());
 await p.tap('[data-square=a7]');assert.ok(await p.locator('#chessPromotion').isVisible());
 assert.equal(await p.locator('#chessPromotion').inputValue(),'q');
 const sel=p.locator('#chessPromotion');assert.equal(await sel.locator('option[value=n]').textContent(),process.env.CHESS_UI_LOCALE==='ru'?'Конь':'Knight');
 await sel.selectOption(type);await p.tap('[data-square=a8].move');
 await p.locator('#chessMoves').filter({hasText:'a8='+type.toUpperCase()}).waitFor();await p.locator('#chessPromotion').waitFor({state:'hidden'});
 assert.equal(calls[0].args.promotion,type);assert.equal(new Chess(calls[0].data.fen).get('a8').type,type);
 assert.ok((await p.locator('#chessMoves').textContent()).includes('a8='+type.toUpperCase()));n++;
}
await board(start);await p.click('[data-square=e2]');assert.ok(await p.locator('#chessPromotion').isHidden());
await p.click('[data-square=e4].move');assert.equal(new Chess(calls[0].data.fen).get('e4').type,'p');
assert.ok(!Object.hasOwn(calls[0].args,'promotion'));n++;
await board(promo);await p.locator('[data-square=a7]').focus();await p.keyboard.press('Enter');
assert.ok(await p.locator('#chessPromotion').evaluate(el=>el===document.activeElement));
await p.keyboard.press('End');await p.keyboard.press('Tab');assert.ok(await p.locator('[data-square=a8]').evaluate(el=>el===document.activeElement));assert.equal(calls.length,0);
await p.keyboard.press('Enter');await p.locator('#chessMoves').filter({hasText:'a8=N'}).waitFor();n++;
await board(promo);await p.click('[data-square=a7]');await p.selectOption('#chessPromotion','n');
await p.click('[data-square=a7]');assert.ok(await p.locator('#chessPromotion').isHidden());
await p.click('[data-square=a7]');assert.equal(await p.locator('#chessPromotion').inputValue(),'q');n++;
await board('r6k/P7/8/8/8/8/7p/5K2 w - - 0 1');await p.click('[data-square=a7]');assert.ok(await p.locator('#chessPromotion').isHidden());n++;
await board(castle);await pick('e1','g1');assert.equal(new Chess(calls[0].data.fen).get('f1').type,'r');n++;
for(const pos of ['k3r3/8/8/8/8/8/8/4K2R w K - 0 1','k4r2/8/8/8/8/8/8/4K2R w K - 0 1','k5r1/8/8/8/8/8/8/4K2R w K - 0 1']){
 await board(pos);await p.click('[data-square=e1]');assert.equal(await p.locator('[data-square=g1].move').count(),0);
 await p.click('[data-square=g1]');assert.equal(calls.length,0);n++;
}
const ep='7k/3p4/8/4P3/8/8/P7/6K1 b - - 0 1';
await board(ep,async f=>f.play('d7','d5'));await pick('e5','d6');assert.equal(new Chess(calls[0].data.fen).get('d5'),undefined);n++;
await board(ep,async f=>{await f.play('d7','d5');await f.play('a2','a3');await f.play('h8','h7');});await p.click('[data-square=e5]');assert.equal(await p.locator('[data-square=d6].move').count(),0);await p.click('[data-square=d6]');assert.equal(calls.length,0);n++;
// Public offline hotseat: no server, fixture position or virtual move. Play from move one.
practice=true;await p.goto(base+'/chess.html');await p.locator('[data-square=a2]').waitFor();
assert.ok(await p.locator('#chessPromotion').isHidden());
for(const [fr,to] of [['a2','a4'],['h7','h5'],['a4','a5'],['h5','h4'],['a5','a6'],['h4','h3'],['a6','b7'],['h3','g2']])await pick(fr,to);
await p.tap('[data-square=b7]');assert.equal(await p.locator('#chessPromotion').inputValue(),'q');
await p.selectOption('#chessPromotion','n');await p.tap('[data-square=a8].move');
await p.locator('#chessMoves').filter({hasText:'bxa8=N'}).waitFor();
assert.ok(await p.locator('#chessPromotion').isHidden());n++;
console.log('Chromium chess.html + native UI + server move handler:',n,'PASS');
}finally{await browser.close();}
