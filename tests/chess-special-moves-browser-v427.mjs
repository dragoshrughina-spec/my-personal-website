import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';
import{createRequire}from'node:module';import{fixture,promo,castle,start,finalIndex}from'./chess-special-moves-v427.mjs';
import{Chess}from'../js/vendor/chess-1.4.0.mjs';
const{chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
const root=new URL('../',import.meta.url),base='http://127.0.0.1:8799';
const browser=await chromium.launch({executablePath:process.argv[2],args:['--no-sandbox'],headless:true});
try{
const ctx=await browser.newContext({locale:'en'}),p=await ctx.newPage();p.setDefaultTimeout(4500);
let f,calls=[];
await p.exposeBinding('chessTest',async(_,args)=>{
 if(args.action==='me'){const r=await f.api(f.w,{action:'snapshot'});return{room:r.data,rated:false,rating:1200};}
 const r=await f.api(f.w,args);calls.push({args,status:r.status,data:r.data});if(r.status!==200)throw Error(r.error);return r.data;
});
const included=new Set(['chess.html','js/native-chess.js','js/vendor/chess-1.4.0.mjs','js/friend-session.js','js/social-locale.js']);
await ctx.route('**/*',async route=>{
 const u=new URL(route.request().url()),path=u.pathname.slice(1);
 if(u.origin!==base)return route.abort();
 let body='';
 if(included.has(path))body=await readFile(new URL(path,root),'utf8');
 else if(path==='js/chess-transport.js')body="export const send=(args,signal)=>args.action==='wait'?new Promise((_,no)=>signal.addEventListener('abort',()=>no(signal.reason),{once:true})):window.chessTest(args);";
 else if(path==='js/community-session.js')body=`const user={id:${JSON.stringify(f.w)}};export const client={auth:{onAuthStateChange(f){queueMicrotask(()=>f('INITIAL_SESSION',{user}));return{}},async getSession(){return{data:{session:{user}}}}},rpc(){return Promise.resolve({data:[],error:null})}};`;
 const contentType=path==='chess.html'?'text/html':path.endsWith('.css')?'text/css':'text/javascript';
 return route.fulfill({contentType,body});
});
async function board(pos,setup){
 f=fixture(finalIndex,pos);calls=[];if(setup)await setup(f);
 await p.goto(base+'/chess.html');await p.locator('#chessGameStatus').filter({hasText:'you: White'}).waitFor();
}
async function pick(fr,to){await p.click('[data-square='+fr+']');await p.click('[data-square='+to+'].move');await p.waitForFunction(()=>!document.querySelector('#chessCreate').disabled);}
let n=0;
for(const type of ['q','r','b','n']){
 await board(promo);assert.deepEqual(await p.locator('#chessPromotion option').evaluateAll(os=>os.map(o=>o.value)),['q','r','b','n']);
 await p.selectOption('#chessPromotion',type);await pick('a7','a8');
 assert.equal(calls[0].args.promotion,type);assert.equal(new Chess(calls[0].data.fen).get('a8').type,type);
 assert.ok((await p.locator('#chessMoves').textContent()).includes('a8='+type.toUpperCase()));n++;
}
await board(start);await p.selectOption('#chessPromotion','n');await pick('e2','e4');assert.equal(new Chess(calls[0].data.fen).get('e4').type,'p');n++;
await board(castle);await pick('e1','g1');assert.equal(new Chess(calls[0].data.fen).get('f1').type,'r');n++;
for(const pos of ['k3r3/8/8/8/8/8/8/4K2R w K - 0 1','k4r2/8/8/8/8/8/8/4K2R w K - 0 1','k5r1/8/8/8/8/8/8/4K2R w K - 0 1']){
 await board(pos);await p.click('[data-square=e1]');assert.equal(await p.locator('[data-square=g1].move').count(),0);
 await p.click('[data-square=g1]');assert.equal(calls.length,0);n++;
}
const ep='7k/3p4/8/4P3/8/8/P7/6K1 b - - 0 1';
await board(ep,async f=>f.play('d7','d5'));await pick('e5','d6');assert.equal(new Chess(calls[0].data.fen).get('d5'),undefined);n++;
await board(ep,async f=>{await f.play('d7','d5');await f.play('a2','a3');await f.play('h8','h7');});await p.click('[data-square=e5]');assert.equal(await p.locator('[data-square=d6].move').count(),0);await p.click('[data-square=d6]');assert.equal(calls.length,0);n++;
console.log('Chromium chess.html + native UI + server move handler:',n,'PASS');
}finally{await browser.close();}
