import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {Chess} from '../js/vendor/chess-1.4.0.mjs';
import {pathToFileURL} from 'node:url';import{isAbsolute}from'node:path';
// DB responses contain only synthetic, server-owned fixtures. A candidate adapter may be
// supplied as an absolute local filename; the default checks deployable repository source.
const engines=[await import('../supabase/functions/site-posts/chess-match.mjs')];
const candidate=process.env.CHESS_CANDIDATE_MODULE;
if(candidate){assert.ok(isAbsolute(candidate));engines.push(await import(pathToFileURL(candidate).href));}
export const finalIndex=engines.length-1;
export const start='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const castle='r3k2r/ppp2ppp/8/8/8/8/PPP2PPP/R3K2R w KQkq - 0 1';
export const ep='7k/3p4/8/4P3/8/8/P7/6K1 b - - 0 1';
export const promo='7k/P7/8/8/8/8/7p/5K2 w - - 0 1';
export function fixture(idx,position=start) {
 const id=randomUUID(),w=randomUUID(),b=randomUUID(),init=new Chess(position);
 init.setHeader('Event','Test');init.setHeader('White','white');init.setHeader('Black','black');init.setHeader('Result','*');
 const now=1234567;let state={id,w,b,rev:2,status:'playing',control:'5+0',clock:{w:300000,b:300000},inc:0,created:now,since:now,joined:now,result:'*',reason:null,pgn:init.pgn()};
 const rpc=async(fn,args)=>{assert.equal(args.p_match,id);assert.ok([w,b].includes(args.p_actor));if(fn==='chess_server_commit'){assert.equal(args.p_revision,state.rev);state=args.p_next;}else assert.equal(fn,'chess_server_read');return{data:{state,scores:[],now}};};
 const api=(player,body)=>engines[idx].chessMatch({...body,room:id},player,rpc,(data,status)=>({data:data.data,error:data.error,status}));
 const actor=()=>{const g=new Chess();g.loadPgn(state.pgn);return g.turn()==='w'?w:b;};
 const move=async(from,to,extras={})=>api(actor(),{action:'move',revision:state.rev,from,to,...extras});
 const play=async(from,to,extra={})=>{const r=await move(from,to,extra);assert.equal(r.status,200,JSON.stringify({from,to,err:r.error}));return r.data;};
 const deny=async(from,to,extra={})=>{const rev=state.rev,pgn=state.pgn;const r=await move(from,to,extra);assert.ok([400,409].includes(r.status),JSON.stringify({from,to,res:r.status}));assert.equal(state.rev,rev);assert.equal(state.pgn,pgn);};
 return{play,deny,api,move,actor,id,w,b,state:()=>state};
}
export async function check(idx){
 let n=0; const ok=()=>{n++};
 for(const [from,to,k,r] of [['e1','g1','g1','f1'],['e1','c1','c1','d1']]){
  const f=fixture(idx,castle),x=await f.play(from,to),g=new Chess(x.fen);assert.equal(g.get(k).type,'k');assert.equal(g.get(r).type,'r');ok();
 }
 for(const [fen,label] of [
 ['k3r3/8/8/8/8/8/8/4K2R w K - 0 1','out of check'],
 ['k4r2/8/8/8/8/8/8/4K2R w K - 0 1','through check'],
 ['k5r1/8/8/8/8/8/8/4K2R w K - 0 1','into check'],
 ['k7/8/8/8/8/8/8/4KB1R w K - 0 1','blocked path']]){
  await fixture(idx,fen).deny('e1','g1');ok();
 }
 for(const [piece,away] of [['e1','e2'],['h1','g1']]){
  const f=fixture(idx,castle);await f.play(piece,away);await f.play('a7','a6');await f.play(away,piece);await f.play('a6','a5');await f.deny('e1','g1');ok();
 }
 let f=fixture(idx,ep);await f.play('d7','d5');let x=await f.play('e5','d6');let board=new Chess(x.fen);
 assert.equal(board.get('d5'),undefined);assert.equal(board.get('d6').type,'p');ok();
 f=fixture(idx,ep);await f.play('d7','d5');await f.play('a2','a3');await f.play('h8','h7');await f.deny('e5','d6');ok();
 f=fixture(idx,'k3r3/3p4/8/4P3/8/8/8/4K3 b - - 0 1');await f.play('d7','d5');await f.deny('e5','d6');ok();
 for(const type of ['q','r','b','n']){
  f=fixture(idx,promo);x=await f.play('a7','a8',{promotion:type});assert.equal(new Chess(x.fen).get('a8').type,type);assert.match(x.pgn,new RegExp('a8='+type.toUpperCase()));ok();
 }
 f=fixture(idx,promo);x=await f.play('a7','a8');assert.equal(new Chess(x.fen).get('a8').type,'q');ok();
 for(const type of ['k','p','X','']){f=fixture(idx,promo);await f.deny('a7','a8',{promotion:type});ok();}
 f=fixture(idx);x=await f.play('e2','e4');assert.equal(new Chess(x.fen).get('e4').type,'p');ok();
 f=fixture(idx);x=await f.play('e2','e4',{promotion:'n'});assert.equal(new Chess(x.fen).get('e4').type,'p');ok();
 f=fixture(idx);await f.play('f2','f3');await f.play('e7','e5');await f.play('g2','g4');x=await f.play('d8','h4');assert.equal(x.result,'0-1');assert.equal(x.reason,'mate');assert.equal(x.check,true);await f.deny('a2','a3');ok();
 // Black, queenside and capture-promotions must behave symmetrically.
 for (const to of ['c8','g8']){
   f=fixture(idx,castle.replace(' w ',' b '));x=await f.play('e8',to);
   const g=new Chess(x.fen);assert.equal(g.get(to).color,'b');assert.equal(g.get(to==='c8'?'d8':'f8').type,'r');ok();
 }
 for(const t of ['q','r','b','n']){
   f=fixture(idx,'7k/8/8/8/8/8/p7/1R3K2 b - - 0 1');x=await f.play('a2','b1',{promotion:t});
   const g=new Chess(x.fen);assert.equal(g.get('b1').type,t);assert.equal(g.get('b1').color,'b');assert.equal(g.get('a2'),undefined);ok();
 }
 return n;
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)for(let i=0;i<engines.length;i++)console.log(i?'candidate':'repository',await check(i),'PASS');
