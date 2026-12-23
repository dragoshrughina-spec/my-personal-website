// Real child OS process restarts, actual Preview HTTP login and filesystem PGlite.
// Only disposable synthetic identities. No cloud DNS, remote browser or admin credentials.
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startPreview} from '../preview/multiplayer.mjs';
import {Chess} from '../js/vendor/chess-1.4.0.mjs';
const self=fileURLToPath(import.meta.url);
if(process.argv[2]==='--worker'){
 const s=await startPreview({engine:resolve(process.argv[3]),port:0,chessDir:process.argv[4]});
 process.send({origin:s.origin,invitations:s.invitations});
 process.on('message',async m=>{if(m==='stop'){await s.close();process.disconnect();}});
}else{
 const parent=await mkdtemp(join(tmpdir(),'dsv-chess-persistence-'));
 let proc=null;
 async function boot(){
  proc=fork(self,['--worker',resolve(process.argv[2]),join(parent,'fixture')],{stdio:['ignore','ignore','inherit','ipc']});
  const [{origin,invitations}]=await once(proc,'message');
  async function client(name){
   const req=(api,data,headers={})=>fetch(origin+'/api/'+api,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify(data)});
   const r=await req('login',{code:invitations[name]});assert.equal(r.status,200);const Cookie=r.headers.get('set-cookie').split(';')[0];
   const {id}=await (await req('me',{},{Cookie})).json();
   return {id,async call(data,expect=200){
     const resp=await req('chess',data,{Cookie,'X-Preview-Player':id});assert.equal(resp.status,expect);
     if(expect===200)return resp.json();},async block(action,peer){
     const resp=await req('rpc',{name:'friend_blocks',args:{p_action:action,p_peer:peer}},{Cookie,'X-Preview-Player':id});
     assert.equal(resp.status,200);assert.equal((await resp.json()).error,null);}};
  }
  return Promise.all(['alice','bobby','carol'].map(client));
 }
 async function stop(){if(proc){const exited=once(proc,'exit');proc.send('stop');assert.deepEqual(await exited,[0,null]);proc=null;}}
 try{
  let [a,b,c]=await boot();let room=await a.call({action:'create',control:'5+0'});const oldId=a.id;
  room=await b.call({action:'join',code:room.code});
  async function move(actor,from,to){room=await actor.call({action:'move',room:room.id,revision:room.revision,from,to});}
  await move(a,'f2','f3');await move(b,'e7','e5');const saved=room.fen;
  room=await b.call({action:'offer_draw',room:room.id,revision:room.revision});assert.equal(room.drawOffer,'b');
  await stop();[a,b,c]=await boot();assert.equal(a.id,oldId);room=(await a.call({action:'me'})).room;assert.equal(room.fen,saved);
  await c.call({action:'snapshot',room:room.id},400);
  assert.equal(room.drawOffer,'b');await c.call({action:'accept_draw',room:room.id,revision:room.revision},400);
  await b.call({action:'accept_draw',room:room.id,revision:room.revision},409);
  room=await a.call({action:'decline_draw',room:room.id,revision:room.revision});assert.equal(room.drawOffer,null);
  await b.call({action:'offer_draw',room:room.id,revision:room.revision},409);
  console.log('PASS pending offer survives real process restart; only opposite seat may accept/decline; no repeat same ply');
  await move(a,'g2','g4');await move(b,'d8','h4');const final=room;assert.equal(final.rating,1212);
  await stop();[a,b,c]=await boot();
  const last=(await a.call({action:'me'})).room;assert.equal(last.result,'0-1');assert.equal(last.rating,1188);assert.equal(last.pgn,final.pgn);
  await a.call({action:'resign',room:last.id,revision:last.revision},400);
  assert.equal((await b.call({action:'me'})).rating,1212);
  const replay=new Chess();replay.loadPgn(last.pgn);assert.equal(replay.fen(),final.fen);
  // Blocked users cannot share a new match; a mid-match block + unblock cannot resurrect it.
  let fresh=await a.call({action:'create',control:'3+2'});await a.block('block',c.id);
  await c.call({action:'join',code:fresh.code},400);room=await b.call({action:'join',code:fresh.code});
  await move(a,'e2','e4');await b.block('block',a.id);await b.block('unblock',a.id);
  const closed=await b.call({action:'snapshot',room:room.id});assert.equal(closed.status,'cancelled');
  assert.equal((await a.call({action:'me'})).rating,1188);
  console.log('PASS: three process starts on one durable local PostgreSQL directory, stable profile IDs, mid-game FEN+turn restored, PGN identical after restart, terminal Elo exactly once, stranger denied and block/unblock enforcement.');
 }finally{await stop();await rm(parent,{force:true,recursive:true});}
}
