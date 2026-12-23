// Private tables on the same local PGlite connection; never exposed by public RPC.
import {chessRooms} from './chess-rooms.mjs';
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
  async function execute(user,d){
    if(closed||failed)throw Error('unavailable');
    let outcome,logicError,committed=[];
    try{
      await db.transaction(async tx=>{
        const pair=core.admission(user,d);
        if(pair){
          const blocked=(await tx.query(`select exists(select from private_community.friend_blocks
            where ((blocker=$1 and peer=$2) or (blocker=$2 and peer=$1))
              and (lifted_at is null or ($3::boolean=false and blocked_at>=to_timestamp($4::double precision/1000)))) as v`,
            [pair.a,pair.b,!!pair.joining,pair.created])).rows[0].v;
          if(blocked&&pair.joining){logicError=Error('unavailable');return;}
          if(blocked)core.block(pair.id);
        }
        try{outcome=core.command(user,d);}catch(e){logicError=e;}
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
          committed.push([id,s.rev]);
        }
      });
    }catch(error){failed=true;throw error;}
    for(const [id,rev] of committed){revisions.set(id,rev);dirty.delete(id);for(const fn of [...(listeners.get(id)||[])])fn();}
    if(logicError)throw logicError;
    return outcome;
  }
  function command(user,d){const op=tail.then(()=>execute(user,d));tail=op.catch(()=>{});return op;}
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
  return {command,wait,async close(){closed=true;for(const set of listeners.values())for(const fn of [...set])fn();await tail;core.close();}};
}
