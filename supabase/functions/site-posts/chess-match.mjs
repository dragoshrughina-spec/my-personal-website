// Stateless Edge adapter. Rules, PGN, timing and result detection are the SAME
// engine used by the multiplayer Preview. No browser fields can specify a player,
// clock, new position, result or rating. All persisted state is server-owned.
import {chessRooms} from '../../../preview/multiplayer/chess-rooms.mjs';
const uuid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export async function chessMatch(args,actor,rpc,reply){
  const invalid=()=>reply({error:'INVALID'},400);
  if(!args || typeof args!=='object'||Array.isArray(args)||typeof args.room!=='string'||!uuid.test(args.room) ||
     !['snapshot','move','resign','offer_draw','accept_draw','decline_draw'].includes(args.action))return invalid();
  const keys=args.action==='move'?['action','room','revision','from','to','promotion']:
    args.action==='snapshot'?['action','room']:['action','room','revision'];
  if(Object.keys(args).some(k=>!keys.includes(k)) || (args.action!=='snapshot'&&
     (!Number.isSafeInteger(args.revision)||args.revision<2)) ||
     (args.action==='move'&&(!/^[a-h][1-8]$/.test(args.from??'')||
      !/^[a-h][1-8]$/.test(args.to??'')||!['q','r','b','n'].includes(args.promotion??'q'))))return invalid();
  const dbError=e=>e?.message==='STALE'?reply({error:'STALE'},409):
    e?.message==='UNAVAILABLE'?reply({error:'UNAVAILABLE'},404):reply({error:'UNAVAILABLE'},503);
  const ctx={p_match:args.room,p_actor:actor};
  let core;
  try{
    const row=await rpc('chess_server_read',ctx);
    if(row.error||!row.data)return dbError(row.error);
    const {state,scores,now}=row.data;
    let dirty=false;
    core=chessRooms({now:()=>now,initialRooms:[state],initialScores:scores,changed:()=>{dirty=true;}});
    let view;
    try{view=core.command({id:actor},args);}
    catch(e){
      // A command arriving just after flag fall may both discover the final
      // result and be refused as stale. Still save the adjudication exactly once.
      if(dirty && core.saved(state.id).reason==='time'){
        view=core.command({id:actor},{action:'snapshot',room:state.id});
      }else if(['stale','ended','move','draw'].includes(e.message))return reply({error:e.message.toUpperCase()},409);
      else throw e;
    }
    if(dirty){
      const r=await rpc('chess_server_commit',{...ctx,p_revision:state.rev,p_next:core.saved(state.id)});
      if(r.error||!r.data)return dbError(r.error);
      // Other rooms can settle concurrently: only the committed DB value wins.
      const score=r.data.scores.find(([player])=>player===actor);
      view.rating=score?.[1]??1200;view.rated=Boolean(score);
    }
    return reply({data:view},200);
  }catch{return reply({error:'UNAVAILABLE'},503);}
  finally{core?.close();}
}
