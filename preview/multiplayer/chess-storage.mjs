// Private tables on the same local PGlite connection; never exposed by public RPC.
import {chessRooms} from './chess-rooms.mjs';
import {authorize,admit,notifyFriend,parseAdmission} from './chess-admission.mjs';
export const schema=`
create table if not exists private_community.native_chess_rooms (
 id uuid primary key, host uuid not null references public.community_profiles(user_id) on delete cascade,
 guest uuid references public.community_profiles(user_id) on delete cascade, revision integer not null,
 state jsonb not null, check(host is distinct from guest)
);
create table if not exists private_community.native_chess_ratings (
 player uuid primary key references public.community_profiles(user_id) on delete cascade,
 rating integer not null
);
create table if not exists private_community.native_chess_settled (
 room uuid primary key references private_community.native_chess_rooms(id) on delete cascade,
 result text not null check(result in ('0-1','1-0','1/2-1/2'))
);
alter table private_community.native_chess_rooms enable row level security;
alter table private_community.native_chess_ratings enable row level security;
alter table private_community.native_chess_settled enable row level security;
revoke all on private_community.native_chess_rooms,private_community.native_chess_ratings,
 private_community.native_chess_settled from public,anon,authenticated,service_role;
`;
export async function persistentChess(db) {
  await db.exec(schema);
  const records=(await db.query('select state from private_community.native_chess_rooms order by (state->>\'created\')::bigint,id')).rows.map(x=>x.state);
  const ranks=(await db.query('select player,rating from private_community.native_chess_ratings')).rows.map(x=>[x.player,x.rating]);
  const dirty=new Set(),revisions=new Map(records.map(x=>[x.id,x.rev])),listeners=new Map();
  const core=chessRooms({initialRooms:records,initialScores:ranks,changed:key=>dirty.add(key)});
  // This process owns the database. Serialize commands, publish notifications only after commit.
  // On any persistence error abandon the possibly advanced in-memory view until restart.
  let tail=Promise.resolve(),failed=false,closed=false;
  async function execute(user,d,shared){
    if(closed||failed)throw Error('unavailable');
    let outcome,logicError,committed=[];
    try{
      await db.transaction(async tx=>{
        try{
          await authorize(tx,core,user,d);
          outcome=await admit(tx,core,user,d,shared);
        }catch(e){
          if(!['NOT_FOUND','INVALID_REQUEST','PROFILE_REQUIRED','REQUEST_CONFLICT','CODE_UNAVAILABLE',
              'ROUND_CLOSED','already','ended','rate','stale','move','draw','unavailable'].includes(e.message))throw e;
          logicError=e;
        }
        for(const id of dirty){
          const s=core.saved(id),prev=revisions.get(id);
          const ans=prev===undefined?
            await tx.query('insert into private_community.native_chess_rooms(id,host,guest,revision,state) values($1,$2,$3,$4,$5) returning id',[id,s.w,s.b,s.rev,JSON.stringify(s)]):
            await tx.query('update private_community.native_chess_rooms set guest=$2,revision=$3,state=$4 where id=$1 and revision=$5 returning id',[id,s.b,s.rev,JSON.stringify(s),prev]);
          if(ans.rows.length!==1)throw Error('concurrent chess owner');
          if(s.status==='done'){
            const once=await tx.query('insert into private_community.native_chess_settled(room,result) values($1,$2) on conflict do nothing returning room',[id,s.result]);
            if(once.rows.length!==1)throw Error('result already applied');
            for(const player of [s.w,s.b])await tx.query('insert into private_community.native_chess_ratings(player,rating) values($1,$2) on conflict(player) do update set rating=excluded.rating',[player,core.rating(player)]);
          }
          await notifyFriend(tx,s);
          committed.push([id,s.rev]);
        }
      });
    }catch(error){failed=true;throw error;}
    for(const [id,rev] of committed){revisions.set(id,rev);dirty.delete(id);for(const fn of [...(listeners.get(id)||[])])fn();}
    if(logicError)throw logicError;
    return outcome;
  }
  function enqueue(user,d,shared){
    const op=tail.then(()=>execute(user,d,shared));
    tail=op.catch(()=>{});
    return op;
  }
  function command(user,d){
    if(['offer_draw','accept_draw','decline_draw'].includes(d.action) && (Object.keys(d).some(k=>!['action','room','revision'].includes(k)) || !Number.isSafeInteger(d.revision)))throw Error('INVALID_REQUEST');
    if(!['me','create','join','cancel','move','resign','offer_draw','accept_draw','decline_draw','snapshot'].includes(d.action))throw Error('unavailable');
    if(d.action==='create'){
      if(typeof d.control!=='string')throw Error('unavailable');
      return enqueue(user,{action:'create',control:d.control},false);
    }
    return enqueue(user,d,false);
  }
  async function room(user,args){
    try{return {data:await enqueue(user,parseAdmission(args),true),error:null};}
    catch(e){
      if(e.message==='rate'||e.message==='CODE_UNAVAILABLE'||(args.p_action==='join' && e.message==='unavailable')){
        return {data:{error:e.message==='rate'?'RATE_LIMITED':'CODE_UNAVAILABLE'},error:null};
      }
      const known=['REQUEST_CONFLICT','PROFILE_REQUIRED','INVALID_REQUEST','NOT_FOUND','ROUND_CLOSED'];
      return {data:null,error:{code:'P0001',message:known.includes(e.message)?e.message:
        e.message==='already'?'INVITE_PENDING':'UNAVAILABLE'}};
    }
  }
  async function wait(user,d,signal){
    const view=await command(user,{action:'snapshot',room:d.room});
    if(view.revision!==d.revision||!['playing','waiting'].includes(view.status))return view;
    if(closed||signal.aborted)throw Error('unavailable');
    const set=listeners.get(view.id)||new Set();if(set.size>=6)throw Error('unavailable');listeners.set(view.id,set);
    await new Promise(ok=>{
      const done=()=>{clearTimeout(timer);set.delete(done);if(!set.size)listeners.delete(view.id);signal.removeEventListener('abort',done);ok();};
      const timer=setTimeout(done,Math.max(1,Math.min(25000,view.status==='playing'?view.clock[view.turn]+2:25000)));
      set.add(done);signal.addEventListener('abort',done,{once:true});
      if(revisions.get(view.id)!==view.revision)done();
    });
    if(closed||signal.aborted)throw Error('unavailable');
    return command(user,{action:'snapshot',room:view.id});
  }
  return {command,room,wait,async close(){closed=true;for(const set of listeners.values())for(const fn of [...set])fn();await tail;core.close();}};
}
