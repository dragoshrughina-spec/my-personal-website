// Real PGlite PostgreSQL and server workflows. No external endpoints, no real accounts.
import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {createRequire} from 'node:module';
import {startPreview} from '../preview/multiplayer.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright');
let fixtureDb,preview=await startPreview({engine:process.argv[2],port:0,async prepareFixture(db){fixtureDb=db;}}),browser;
const origin=preview.origin, outside=[],writes=[],errors=[];
async function login(name){
 const ctx=await browser.newContext({viewport:{width:390,height:844},locale:'en-US',serviceWorkers:'block'});ctx.setDefaultTimeout(9000);
 await ctx.route('**/*',r=>{const q=r.request(),u=new URL(q.url());if(u.origin!==origin){outside.push(u.hostname);return r.abort();}
 if(u.pathname==='/api/rpc'&&q.method()==='POST'){const d=q.postDataJSON();if(d.name==='game_room'&&['accept','join','decline'].includes(d.args?.p_action))writes.push([name,d.args.p_action]);}return r.continue();});
 const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.name));await p.goto(origin);await p.fill('[name=code]',preview.invitations[name]);
 await p.click('form button');await p.waitForURL(origin+'/friends.html');return p;
}
async function rpc(p,name,args,ok=true){const out=await p.evaluate(async([n,x])=>(await import('/js/community-session.js')).client.rpc(n,x),[name,args]);if(ok){assert.equal(out.error,null);return out.data;}return out;}
const get=(p,r)=>rpc(p,'game_room',{p_action:'get',p_game:'xo',p_room:r});
const url=(r,i)=>origin+'/tic-tac-toe.html?room='+r+'&invite='+i;
const pending=(p)=>p.locator('#netJoinConfirm:not([hidden])');
async function terminal(p){await p.locator('#netInfo').filter({hasText:/not found|unavailable|expired|closed/i}).waitFor();assert.ok(await pending(p).count()===0);assert.ok(await p.locator('#netBoard button:enabled').count()===0);}
try{
 browser=await chromium.launch({executablePath:process.argv[3]});const [a,b,c]=await Promise.all(['alice','bobby','carol'].map(login));
 const l=await rpc(a,'friends_mvp',{operation:'send',handle:'bobby'});await rpc(b,'friends_mvp',{operation:'respond',decision:'accept',target:l.id});
 await a.reload();await a.locator('#friendsList').filter({hasText:'@bobby'}).waitFor();await a.click('#quickGameInviteSubmit:enabled');
 const waitLink=a.locator('#outgoingGameInvites a[href*="tic-tac-toe.html?room="]').first();await waitLink.waitFor();
 const [i]=await rpc(a,'room_invites',{}),r=i.roomId;assert.ok(r&&i.id!==r);const canonical=url(r,i.id);
 assert.equal(new URL(await waitLink.getAttribute('href'),origin).href,canonical);await waitLink.click();await a.waitForURL(canonical);
 await a.locator('#netStatus').filter({hasText:/Waiting for your friend/i}).waitFor();assert.ok(await a.locator('#copyRoomLink').isHidden());
 await b.reload();await b.click('#friendAlerts');await b.locator('[data-xo-room="'+r+'"]').click();await b.waitForURL(canonical);await pending(b).waitFor();
 assert.equal((await get(a,r)).status,'waiting');assert.equal(writes.length,0);
 await c.goto(canonical);await terminal(c);await b.goto(url(r,randomUUID()));await terminal(b);
 await b.goto(origin+'/tic-tac-toe.html?room='+r);await terminal(b);
 for(const suffix of ['&room='+r,'&extra=1','#join=xo.'+r+'.012345']){await b.goto(canonical+suffix);await terminal(b);}
 await b.goto(canonical);await pending(b).waitFor();await b.reload();await pending(b).waitFor();
 assert.equal(writes.length,0);await b.click('#netJoinConfirmBtn');await b.waitForSelector('#netJoinConfirm',{state:'hidden'});
 await a.waitForSelector('#netBoard button:enabled');await a.locator('#netBoard button').nth(0).click();await b.waitForSelector('#netBoard button.x');
 await b.locator('#netBoard button').nth(3).click();await a.waitForSelector('#netBoard button.o');await Promise.all([a.reload(),b.reload()]);
 for(const p of [a,b]){await p.waitForSelector('#netBoard button.o');assert.equal(await p.locator('#netBoard button.x').count(),1);assert.equal(p.url(),canonical);}
 for(const [p,n]of [[a,1],[b,4],[a,2]]){await p.locator('#netBoard button').nth(n).click();}
 await b.waitForSelector('#netBoard button.win');assert.equal((await get(a,r)).status,'finished');
 assert.equal(writes.filter(v=>v[1]==='accept').length,1);assert.equal(writes.filter(v=>v[1]==='join').length,0);
 console.log('PASS sender waiting link + exact notification → tic-tac-toe.html; named recipient only, explicit accept; two-sided real moves, F5 and victory; no synthetic public-code join.');
 await a.reload();await a.waitForSelector('#netAgain:enabled');await a.click('#netAgain');await a.waitForURL(u=>u.searchParams.get('room')!==r);
 const rr=new URL(a.url()).searchParams.get('room'),ri=new URL(a.url()).searchParams.get('invite');assert.equal((await get(a,rr)).via,'friend');
 await b.goto(url(rr,ri));await pending(b).waitFor();await b.click('#netJoinCancelBtn');await b.locator('#netInfo').filter({hasText:/declined/i}).waitFor();
 assert.equal((await get(a,rr)).status,'declined');await b.goto(url(rr,ri));await terminal(b);
 const target=(await rpc(a,'friends_mvp',{operation:'friends'}))[0].userId;
 const make=()=>rpc(a,'game_room',{p_game:'xo',p_action:'invite',p_peer:target,p_request:randomUUID()});
 const expired=await make();await fixtureDb.query("update private_community.friend_games set created_at=now()-interval '20 minutes', expires_at=now()-interval '1 second' where id=$1",[expired.inviteId]);
 await b.goto(url(expired.roomId,expired.inviteId));await terminal(b);assert.equal((await get(a,expired.roomId)).status,'expired');
 const blocked=await make();await b.goto(url(blocked.roomId,blocked.inviteId));await pending(b).waitFor();await rpc(a,'friend_blocks',{p_action:'block',p_peer:target});
 await b.click('#netJoinConfirmBtn');await terminal(b);await b.reload();await terminal(b);
 assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);console.log('PASS friend-only rematch/decline, closed old link, genuine past deadline, block after display, reload after block. No information or board after denial.');
 // Accepting directly on Friends is also an explicit action; the board still belongs on Games.
 const cb=await rpc(c,'friends_mvp',{operation:'send',handle:'bobby'});await rpc(b,'friends_mvp',{operation:'respond',decision:'accept',target:cb.id});
 const peer=target;
 const cardInvite=await rpc(c,'game_room',{p_game:'xo',p_action:'invite',p_peer:peer,p_request:randomUUID()});
 await b.goto(origin+'/friends.html');
 const acceptCard=b.locator('#incomingGameInvites [data-invite-id="'+cardInvite.inviteId+'"] button').filter({hasText:/^Accept$/});
 await acceptCard.click();await b.waitForURL(url(cardInvite.roomId,cardInvite.inviteId));await b.waitForSelector('#netBoard button');
 const active=await get(c,cardInvite.roomId);assert.equal(active.status,'playing');assert.ok(await b.locator('#friendRoomDialog[open]').count()===0);assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
 console.log('PASS explicit acceptance on Friends opens the same active tic-tac-toe.html board; no embedded Friends game.');
}finally{await browser?.close();await preview.close();}
