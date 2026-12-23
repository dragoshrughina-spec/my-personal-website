import assert from 'node:assert/strict';
import {fstatSync,createReadStream} from 'node:fs';
export const ref='udsvbdusippbtoppkteq', api='https://'+ref+'.supabase.co', ui='http://127.0.0.1:8799';
const read=new Set(['room_invites','friend_notifications','friend_alert_settings','friend_match_record','profile_is_site_owner','native_chess_rating','chess_home','chess_invitations','chess_friend_notifications','pixel_board','community_account_can_participate','community_my_support_requests']);
const writable=new Set(['game_room','chess_room','friends_mvp','battleship','play_friend_move','friend_room','friend_blocks']);
export function validateTicket(t){
  assert.match(t.run,/^[0-9a-f]{12}$/);assert.match(t.key,/^sb_publishable_[a-zA-Z0-9_-]+$/);
  assert.equal(t.project,ref);assert.equal(t.players?.length,2);assert.equal(new Set(t.players.map(p=>p.id)).size,2);
  t.players.forEach((p,i)=>{const s='ab'[i];assert.match(p.id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    assert.ok(p.email==='dsvqa-'+t.run+'-'+s+'@example.invalid');assert.ok(p.username==='qa'+t.run+s);
    assert.ok(typeof p.password==='string'&&p.password.length>=20&&p.password.length<256);});
  return t;
}
export async function ticketFromPipe(){
  const fd=3;if(!fstatSync(fd).isFIFO()&&!fstatSync(fd).isSocket())throw Error('Private pipe on FD 3 required');
  let s='';for await(const c of createReadStream(null,{fd,autoClose:false})){s+=c;if(s.length>8192)throw Error('Input too large');}
  return validateTicket(JSON.parse(s));
}
export function allowedHTTP(url,method,live){
  const u=new URL(url);
  if(u.username||u.password)return false;
  if(u.origin===ui)return ['GET','HEAD'].includes(method);
  if(!live||u.origin!==api)return false;
  if(u.pathname==='/auth/v1/token')return method==='POST'&&['password','refresh_token'].includes(u.searchParams.get('grant_type'));
  if(u.pathname==='/rest/v1/community_profiles')return method==='GET';
  if(u.pathname==='/auth/v1/user')return method==='GET';
  if(u.pathname==='/auth/v1/logout')return method==='POST'&&u.searchParams.get('scope')==='local';
  if(u.pathname==='/functions/v1/site-posts')return method==='POST'&&['battleship-ticket','battleship-move','chess-match'].includes(u.searchParams.get('mode'));
  if(u.pathname.startsWith('/rest/v1/rpc/')&&method==='POST'){
    const name=u.pathname.slice('/rest/v1/rpc/'.length);return read.has(name)||writable.has(name);
  }
  return false;
}
export function websocketOK(url,live){
  const u=new URL(url);return live&&!u.username&&!u.password&&u.protocol==='wss:'&&u.host===ref+'.supabase.co'&&u.pathname==='/realtime/v1/websocket';
}
export function bodyOK(url,body,job){
  const {pathname:p,searchParams:q}=new URL(url),n=p.split('/').at(-1);
  if(p==='/auth/v1/token'&&q.get('grant_type')==='password')return body?.email===job.self.email;
  if(p==='/auth/v1/token')return q.get('grant_type')==='refresh_token';
  if(p==='/functions/v1/site-posts'){
    if(q.get('mode')==='chess-match') return job.rooms.has(body?.room)&&['snapshot','move','resign'].includes(body?.action);
    if(q.get('mode')==='battleship-ticket') return job.rooms.has(body?.p_room);
    return job.rooms.has(body?.p_room)&&['ready','shoot','resign'].includes(body?.p_action);
  }
  if(!p.startsWith('/rest/v1/rpc/'))return true;
  if(read.has(n))return true;
  if(n==='friend_blocks')return body?.p_action==='list';
  if(n==='friends_mvp'){
    return ['friends','requests','invites','presence','profile'].includes(body?.operation)
      ||(body?.operation==='send'&&body?.handle===job.peer.username)
      ||(body?.operation==='respond'&&body?.decision==='accept'&&job.requests.has(body?.target));
  }
  if(n==='game_room'||n==='chess_room'){
    if(!['xo','battleship','chess'].includes(body?.p_game))return false;
    switch(body.p_action){
      case 'create':case 'get': return true;
      case 'invite':return body.p_peer===job.peer.id;
      case 'join':return job.codes.has(body.p_code);
      case 'accept':case 'decline':case 'cancel':return job.rooms.has(body.p_room);
    }
    return false;
  }
  if(n==='battleship')return ['list','stats'].includes(body?.p_action)||job.rooms.has(body?.p_room)&&['auto','snapshot'].includes(body?.p_action);
  if(n==='friend_room'||n==='play_friend_move')return job.invites.has(body?.p_invite_id);
  return false;
}
