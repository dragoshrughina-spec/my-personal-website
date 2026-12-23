// Only the local Preview maps game_room to the same serialized native engine.
// This runs within the transaction that saves the revision, PGN and Elo.
import {randomUUID} from 'node:crypto';
import {isRoomCode,isRoomUuid} from '../../js/friend-session.js';

const uuid=v=>isRoomUuid(v)&&v.length===36;
const reject=message=>{throw Error(message);};
export function parseAdmission(args) {
  const {p_action:action,p_room:room,p_code:code,p_request:request,p_peer:peer,p_control:control='5+0'}=args;
  const create=['create','invite'].includes(action);
  if(!['create','invite','accept','decline','join','get','cancel'].includes(action) ||
    Object.keys(args).some(k=>!['p_game','p_action','p_room','p_code','p_request','p_peer','p_control'].includes(k)) ||
    (action==='get'?request!=null:!uuid(request)) ||
    (create?room!=null:!(action==='join'&&room==null)&&!uuid(room)) ||
    (action==='invite'?!uuid(peer):peer!=null) ||
    (action==='join'?!isRoomCode(code):code!=null) ||
    (create?!['3+2','5+0','10+0'].includes(control):args.p_control!=null))reject('INVALID_REQUEST');
  return {action,room:room?.toLowerCase(),code,request,peer:peer?.toLowerCase(),control};
}

async function visible(tx,id){
  return (await tx.query('select private_community.friend_card($1) is not null as ok',[id])).rows[0].ok;
}
export async function authorize(tx,core,user,d) {
  const uid=user.id;
  await tx.query("select set_config('test.uid',$1,true)",[uid]);
  if(!await visible(tx,uid))reject('PROFILE_REQUIRED');
  // Even a 'me' or create command can tick another active clock. Revoke
  // invalid pairs before any clock can settle or a pending invite can revive.
  for(const pair of core.activePairs(uid)){
    const peer=pair.a===uid?pair.b:pair.a;
    const {rows}=await tx.query(`select private_community.friend_card($1) is null
      or exists (select from private_community.friend_blocks where
        ((blocker=$1 and peer=$2) or (blocker=$2 and peer=$1))
        and (lifted_at is null or blocked_at>=to_timestamp($3::double precision/1000)))
      or ($4::uuid is not null and not exists(select from private_community.friend_links
        where id=$4 and accepted_at is not null)) as invalid`,[peer,uid,pair.created,pair.link]);
    if(rows[0].invalid)core.block(pair.id);
  }
  // A previously settled PGN or replayed receipt may also identify a blocked player.
  const opponent=core.opponent(d.room,uid);
  if(opponent && d.action!=='join' && !await visible(tx,opponent))reject('NOT_FOUND');
  if(d.action==='invite'){
    if(d.peer===uid || !await visible(tx,d.peer))reject('NOT_FOUND');
    const {rows}=await tx.query(`select id from private_community.friend_links where accepted_at is not null
      and ((sender=$1 and recipient=$2) or (sender=$2 and recipient=$1))`,[uid,d.peer]);
    if(!rows.length)reject('NOT_FOUND');
    d.link=rows[0].id;
  }
}

export async function admit(tx,core,user,d,shared) {
  const uid=user.id;
  const fingerprint=[d.action,'chess',d.room??null,d.peer??null,d.control??null];
  if(shared && d.request){
    const {rows:[prev]}=await tx.query('select args,room from private_community.room_receipts where actor=$1 and request=$2',[uid,d.request]);
    if(prev){
      if(JSON.stringify(prev.args)!==JSON.stringify(fingerprint) ||
          (d.action==='join' && core.saved(prev.room).code!==d.code))reject('REQUEST_CONFLICT');
      const peer=core.opponent(prev.room,uid);
      if(peer && !await visible(tx,peer))reject('NOT_FOUND');
      return {...core.ticket(prev.room,uid),replayed:true};
    }
  }
  if(d.action==='join'){
    await tx.query("delete from private_community.room_attempts where actor=$1 and attempted_at<=now()-interval '10 minutes'",[uid]);
    const {rows}=await tx.query('select count(*)::int as n from private_community.room_attempts where actor=$1',[uid]);
    if(rows[0].n>=10)reject('rate');
    await tx.query('insert into private_community.room_attempts(actor) values($1)',[uid]);
    const host=core.byCode(d.code);
    if(!host||host===uid||!(await tx.query('select private_community.friend_card($1) is not null as ok',[host])).rows[0].ok)
      reject('CODE_UNAVAILABLE');
  }
  if(!shared && d.action!=='create'){
    const result=core.command(user,d);
    if(d.action==='me' && result.room){
      const peer=core.opponent(result.room.id,uid);
      if(peer && !await visible(tx,peer))result.room=null;
    }
    return result;
  }
  // Legacy create also spends the shared creation quota. It has no client request key.
  if(!shared)d.request=randomUUID();
  if(d.action==='get')return core.ticket(d.room,uid);
  if(['create','invite'].includes(d.action)){
    const {rows}=await tx.query(`select count(*)::int as n from private_community.room_receipts
      where actor=$1 and args->>0=$2 and created_at>now()-interval '10 minutes'`,[uid,d.action]);
    if(rows[0].n>=(d.action==='create'?5:10))reject('rate');
  }
  if(['accept','decline','cancel'].includes(d.action)){
    const ticket=core.ticket(d.room,uid);
    if(ticket.status!=='waiting')reject('ROUND_CLOSED');
    if(d.action==='cancel'?ticket.seat!==1:ticket.seat!==2||ticket.via!=='friend')reject('NOT_FOUND');
    d.revision=ticket.revision;
  }
  const view=core.command(user,d);
  await tx.query('insert into private_community.room_receipts(actor,request,room,args) values($1,$2,$3,$4)',
    [uid,d.request,view.id,JSON.stringify(fingerprint)]);
  return shared?core.ticket(view.id,uid):view;
}

export async function notifyFriend(tx,state){
  if(!state.inviteId)return;
  const kind=state.rev===1?'game_invite':state.rev===2&&state.status==='playing'?'game_accepted':
    state.status==='declined'?'game_declined':null;
  if(!kind)return;
  const [actor,recipient]=state.rev===1?[state.w,state.invited]:[state.invited,state.w];
  // Existing notification trigger applies game mute settings.
  await tx.query(`insert into private_community.friend_notifications(recipient,actor,source_id,kind)
    values($1,$2,$3,$4) on conflict(source_id,kind) do nothing`,[recipient,actor,state.inviteId,kind]);
  await tx.query(`delete from private_community.friend_notifications where id in
    (select id from private_community.friend_notifications where recipient=$1 order by created_at desc,id desc offset 50)`,[recipient]);
}
