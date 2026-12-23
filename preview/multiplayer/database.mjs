// Local, transient PostgreSQL only. No endpoint, connection string or cloud key.
import { persistentChess } from './chess-storage.mjs';
import { openPreviewDirectory } from './chess-directory.mjs';
import { readFile,writeFile,readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { migrations } from '../../tests/fixtures/friends-migrations.mjs';

const files = new Set([...migrations,'20261216010000_pixel_battle.sql','20261217010000_pixel_realtime.sql','20261219200000_pixel_delivery_recovery.sql','20261220010000_battleship.sql']);
const fixture = path => readFile(new URL('../../'+path,import.meta.url),'utf8');
const allowed = new Map([
  ['available_community_username',['candidate']],
  ['community_account_can_participate',[]],['community_my_support_requests',[]],
  ['room_invites',[]],
  ['game_room',['p_action','p_game','p_room','p_peer','p_code','p_request']],
  ['battleship',['p_action','p_room','p_peer','p_request','p_revision','p_fleet','p_x','p_y']],
  ['friends_mvp',['operation','handle','target','decision','game_id']],
  ['friend_blocks',['p_action','p_peer','p_after']],
  ['friend_notifications',['p_action','p_id']],
  ['friend_notification_settings',['p_friends','p_games']],
  ['friend_match_record',['p_peer']],
  ['friend_room',['p_invite_id']],
  ['play_friend_move',['p_invite_id','p_cell','p_revision']],
  ['pixel_board',['p_event','p_since']],
  ['pixel_stats',['p_event','p_limit']],
  ['pixel_place',['p_event','p_x','p_y','p_color','p_request']],
  ['button_stats',[]],
  ['save_button_batch',['batch_id','clicks','expected_player']]
]);

export async function createDatabase(engine,prepareFixture,chessDir) {
  const { PGlite } = await import(pathToFileURL(engine));
  if(chessDir&&prepareFixture)throw Error('Do not persist fixtures supplied by the caller');
  const disk=chessDir?await openPreviewDirectory(chessDir):null;
  const db = new PGlite(disk?.path);
  let players = ['alice','bobby','carol'].map((username,i) => ({
    id:randomUUID(),username,display_name:['Alice','Bobby','Carol'][i],avatar:['🐾','🦊','🦉'][i]
  }));
  try {
    const reopening=disk&&(await readdir(chessDir)).includes('ready');
    if(reopening){
      players=(await db.query(`select user_id as id,username,display_name,avatar,
        coalesce(u.raw_user_meta_data->>'fixture',username) as fixture
        from public.community_profiles p join auth.users u on u.id=p.user_id
        where coalesce(u.raw_user_meta_data->>'fixture',username) in ('alice','bobby','carol') order by fixture`)).rows;
      if(players.length!==3)throw Error('Incomplete synthetic identities');
    }else{
    if(disk&&(await readdir(chessDir)).includes('postgres')&&(await db.query("select to_regclass('public.community_profiles') as base")).rows[0].base)throw Error('Unfinished fixture bootstrap; choose a new empty folder');
    for (const path of ['tests/fixtures/friends-auth.sql','preview/schema.sql','tests/fixtures/friends-schema.sql']) {
      await db.exec(await fixture(path));
    }
    for (const file of files) await db.exec(await fixture('supabase/migrations/'+file));
    await db.exec(await fixture('supabase/migrations/20261223124927_unified_xo_battleship_rooms.sql'));
    for (const p of players) {
      await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[p.id]);
      await db.query('insert into public.community_profiles(user_id,username,display_name,avatar) values ($1,$2,$3,$4)',
        [p.id,p.username,p.display_name,p.avatar]);
      await db.query('insert into private_community.account_manual_approvals(user_id) values ($1)',[p.id]);
      await db.query("insert into public.chat_applications(user_id,status) values ($1,'approved')",[p.id]);
      if (p !== players[2]) await db.query('insert into private_community.legend_members(user_id) values($1)',[p.id]);
    }
    await prepareFixture?.(db);
    if(disk)await writeFile(disk.ready,'ready\n',{flag:'wx',mode:0o600});
    }
    // Synthetic login slots must survive an editable username, including old fixtures.
    for(const p of players){
      p.fixture??=p.username;
      await db.query("update auth.users set raw_user_meta_data=jsonb_build_object('fixture',$2::text) where id=$1",[p.id,p.fixture]);
    }
  } catch (error) { await db.close();await disk?.unlock(); throw error; }

  async function identity(player) {
    const {rows}=await db.query(`select u.id,u.email_confirmed_at,p.username,p.display_name,p.avatar
      from auth.users u join public.community_profiles p on p.user_id=u.id where u.id=$1`,[player.id]);
    return rows[0];
  }

  async function updateProfile(player,values) {
    const invalid={data:null,error:{code:'INVALID_REQUEST'}};
    if(!values || Object.keys(values).length!==3 ||
        !['display_name','username','avatar'].every(k=>typeof values[k]==='string' && values[k].trim()))return invalid;
    try {
      const saved=await db.transaction(async tx=>{
        await tx.exec('set local role authenticated');
        await tx.query("select set_config('test.uid',$1,true)",[player.id]);
        const {rows}=await tx.query(`update public.community_profiles set display_name=$1,username=$2,avatar=$3
          where user_id=auth.uid() returning display_name,username,avatar`,
          [values.display_name.trim(),values.username,values.avatar]);
        return rows[0];
      });
      if(!saved)return invalid;
      Object.assign(player,saved);
      return {data:saved,error:null};
    } catch(e){return e.code==='23505'?{data:null,error:{code:'23505'}}:invalid;}
  }

  // Only server-owned allowlists supply SQL identifiers. Actor comes exclusively
  // from the authenticated session, never from a request field or URL parameter.
  async function rpc(player,name,args) {
    if(name==='game_room' && args.p_game==='chess')return chess.room(player,args);
    if(name==='chess_invitations' && !Object.keys(args).length){
      const data=await db.transaction(async tx=>{
        await tx.query("select set_config('test.uid',$1,true)",[player.id]);
        const {rows}=await tx.query(`select c.id as "roomId",c.state->>'inviteId' as "inviteId",
          c.host=auth.uid() as outgoing, p.username
          from private_community.native_chess_rooms c
          join private_community.friend_links f on f.id::text=c.state->>'link' and f.accepted_at is not null
          join public.community_profiles p on p.user_id=case when c.host=auth.uid()
            then (c.state->>'invited')::uuid else c.host end
          where auth.uid() in (c.host,(c.state->>'invited')::uuid)
            and private_community.friend_card(auth.uid()) is not null
            and private_community.friend_card(p.user_id) is not null
            and not exists (select from private_community.friend_blocks b
              where ((b.blocker=auth.uid() and b.peer=p.user_id) or (b.blocker=p.user_id and b.peer=auth.uid()))
                and b.blocked_at>=to_timestamp((c.state->>'created')::float8/1000))
            and c.state->>'status'='waiting' and to_timestamp((c.state->>'created')::float8/1000)>now()-interval '10 minutes'
          order by c.state->>'created' desc`);
        return rows;
      });
      return {data,error:null};
    }
    if(name==='native_chess_rating' && !Object.keys(args).length){
      const {rows}=await db.query('select rating from private_community.native_chess_ratings where player=$1',[player.id]);
      return {data:{rating:rows[0]?.rating??null},error:null};
    }
    if (name==='battleship' && Array.isArray(args.p_fleet)) {
      args={...args,p_fleet:JSON.stringify(args.p_fleet)};
    }
    // PostgreSQL text parameters would silently coerce JSON numbers, losing leading zeros.
    if (name==='game_room' && args.p_code!=null && typeof args.p_code!=='string') {
      return {error:{code:'INVALID_REQUEST'}};
    }
    const keys = Object.keys(args);
    const schema = allowed.get(name);
    if (!schema || !keys.every(k => schema.includes(k)) ||
        Object.values(args).some(v=>v!==null && !['string','number','boolean'].includes(typeof v))) {
      return {error:{code:'INVALID_REQUEST'}};
    }
    const params = keys.map((k,i)=>k+' => $'+(i+1)).join(',');
    try {
      const data = await db.transaction(async tx=>{
        await tx.exec('set local role authenticated');
        await tx.query("select set_config('test.uid',$1,true)",[player.id]);
        const rows = await tx.query('select public.'+name+'('+params+') as data',Object.values(args));
        return rows.rows[0].data ?? null;
      });
      if(name==='friend_notifications' && data?.items?.length){
        // Enrich only events already returned to this authenticated recipient.
        const {rows}=await db.query(`select n.id,c.id as "roomId",n.source_id as "inviteId"
          from private_community.friend_notifications n join private_community.native_chess_rooms c
            on n.source_id::text=c.state->>'inviteId'
          where n.recipient=$1 and n.kind like 'game_%' and
            $1 in (c.host,(c.state->>'invited')::uuid) and n.actor in (c.host,(c.state->>'invited')::uuid)`,[player.id]);
        for(const item of data.items){
          const hit=rows.find(n=>n.id===item.id);
          if(hit)Object.assign(item,{game:'chess',roomId:hit.roomId,inviteId:hit.inviteId});
        }
      }
      return {data,error:null};
    } catch (error) {
      if (error.code==='P0001' && /^[A-Za-z_]{1,64}$/.test(error.message)) {
        return {data:null,error:{code:'P0001',message:error.message}};
      }
      return {data:null,error:{code:'INVALID_REQUEST'}};
    }
  }

  // Mirror only three operations of the Edge chat adapter. The elevated role
  // is synthetic, scoped to this transaction and never available to /rpc.
  async function chat(player, room, body) {
    if (!['access','public','legend'].includes(room)) return {error:400};
    return db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      await tx.query("select set_config('test.uid',$1,true)",[player.id]);
      if (room==='access') {
        return (await tx.query('select public.community_chat_permissions($1) as info',[player.id])).rows[0].info;
      }
      if (body) {
        const reply = body.reply_to ?? null;
        if (typeof body.text!=='string' || !body.text.trim() || body.text.length>2000 ||
            (reply!==null && (typeof reply!=='string' || !/^[a-f0-9-]{36}$/i.test(reply)))) return {error:400};
        const {rows} = await tx.query('select public.send_community_chat_entry($1,false,$2,$3,$4) as sent',
          [player.id,room,body.text,reply]);
        return rows[0].sent ? {sent:true} : {error:reply?409:403};
      }
      const result=await tx.query('select * from public.read_community_chat_feed($1,false,$2)',[player.id,room]);
      return {messages:result.rows};
    });
  }

  // A single read for a just-authenticated login, never exposed as a lookup RPC.
  // No game snapshot, peer data or seat reservation. Join repeats all checks.
  async function canResume(player,link) {
    if(link.kind==='direct'){
      // Actor is the authenticated cookie holder. Use the same admission
      // projection the game reads; never claim a seat or translate an ID into a code.
      const {data:r,error}=await rpc(player,'game_room',{p_action:'get',p_game:link.game,p_room:link.roomId});
      return !error && r?.via==='friend' && r.roomId===link.roomId && (r.seat===1 || r.seat===2) &&
        (link.game==='battleship' ? link.inviteId===null : r.inviteId===link.inviteId) &&
        ['waiting','placing','playing'].includes(r.status);
    }
    return db.transaction(async tx=>{
      await tx.query("select set_config('test.uid',$1,true)",[player.id]);
      if(link.game==='chess'){
        const {rows}=await tx.query(`select exists(select from private_community.native_chess_rooms
          where id=$1 and state->>'code'=$2 and state->>'status'='waiting' and guest is null
          and host<>auth.uid() and private_community.friend_card(auth.uid()) is not null
          and private_community.friend_card(host) is not null
          and to_timestamp((state->>'created')::float8/1000)>now()-interval '10 minutes') as ok`,
          [link.roomId,link.code]);
        return rows[0].ok;
      }
      const result=await tx.query(`select exists (
        select 1 from private_community.room_codes
        where id=$1 and game=$2 and code=$3 and reserved and not cancelled
          and guest is null and host<>auth.uid() and expires_at>clock_timestamp()
          and private_community.friend_card(auth.uid()) is not null
          and private_community.friend_card(host) is not null
      ) as eligible`,[link.roomId,link.game,link.code]);
      return result.rows[0].eligible;
    });
  }

  // Internal methods only. No admin or relay method is exposed through /api/rpc.
  const service=async(sql,args=[])=>db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(sql,args)).rows[0].value;
  });
  async function relay(name,args) {
    if(name==='pixel_stream_current') return {data:await service('select public.pixel_stream_current() as value')};
    if(name==='pixel_claim_delivery') return {data:await service('select public.pixel_claim_delivery() as value')};
    if(name==='pixel_ack_delivery') return {data:await service('select public.pixel_ack_delivery($1,$2::uuid[]) as value',
      [args.p_lease,args.p_ids])};
    if(name==='pixel_finish_delivery') return {data:await service('select public.pixel_finish_delivery($1,$2::uuid[]) as value',
      [args.p_lease,args.p_ids])};
    throw Error('Unknown relay method');
  }
  const control=(action,args)=>action==='cooldown'?
    service("select public.admin_pixel_cooldown('fixture',$1) as value",[JSON.stringify(args)]):
    service("select public.admin_pixel($1,'fixture',$2) as value",[action,JSON.stringify(args)]);
  let chess;
  try{chess=await persistentChess(db);}catch(e){await db.close();await disk?.unlock();throw e;}
  return {players,rpc,chat,relay,control,identity,updateProfile,canResume,chess,async close(){await chess.close();await db.close();await disk?.unlock();}};
}
