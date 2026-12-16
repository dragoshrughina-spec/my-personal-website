// Offline-only fixture, copied into the local build instead of the Supabase module.
import { demoPixel } from './demo-pixel.js';
const key = 'dragos-offline-demo-42';
const uuid = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const user = (n,username,displayName,avatar) => ({userId:uuid(n),username,displayName,avatar});
const luna = user(2,'luna','Луна','🦊');
const orion = user(3,'orion','Орион','🐻');
const people = [luna,orion,user(4,'pixel','Пиксель','👾'),user(5,'mars','Марс','🚀')];
const now = () => new Date().toISOString();
function row(user,direction) { return {id:crypto.randomUUID(), user, direction, createdAt:now()}; }
function invitation(user,direction) {
  return {...row(user,direction),status:'pending',gameId:'games/tic-tac-toe-online.js',
    expiresAt:new Date(Date.now()+900000).toISOString()};
}
const state = JSON.parse(sessionStorage.getItem(key)) || {
  signedIn:true, profile:{username:'demo',display_name:'Игрок',avatar:'🦉'}, clicks:18,
  friends:[luna], requests:[row(orion,'incoming'),row(people[3],'outgoing')],
  invites:[invitation(luna,'incoming')]
};
state.notifications ??= [
  {id:crypto.randomUUID(),kind:'friend_request',username:orion.username,createdAt:now(),read:false},
  {id:crypto.randomUUID(),kind:'game_invite',username:luna.username,createdAt:new Date(Date.now()-60000).toISOString(),read:false}
];
state.noticeSettings ??= {friends:true,games:true};
state.blocks ??= [];
const visible = user => user && !state.blocks.some(entry=>entry.userId===user.userId);
function blocks({p_action:action,p_peer:peer}) {
  if(action==='list') return ok({items:state.blocks,next:null});
  const user=people.find(person=>person.userId===peer);
  if(!user) return fail('NOT_FOUND');
  if(action==='block') {
    if(visible(user)) state.blocks.push({userId:peer,username:user.username,blockedAt:now()});
    return ok({userId:peer,status:'blocked'});
  }
  if(action!=='unblock' || visible(user)) return fail('NOT_FOUND');
  state.blocks=state.blocks.filter(item=>item.userId!==peer);
  return ok({userId:peer,status:'unblocked'});
}
function save() { sessionStorage.setItem(key,JSON.stringify(state)); }
save();
const session = () => state.signedIn ? {user:{id:uuid(1)}} : null;
const listeners = new Set();
function sign(active) {
  state.signedIn=active;
  save();
  for(const fn of listeners) fn(active?'SIGNED_IN':'SIGNED_OUT',session());
  return {error:null};
}
const fail = message => ({error:{code:'P0001',message}});
function ok(data) { save(); return {data:structuredClone(data),error:null}; }
function notifications({p_action:action,p_id:id}) {
  const items=state.notifications.filter(item=>!state.blocks.some(peer=>peer.username===item.username));
  if(action==='read') {
    const item=items.find(n=>n.id===id);
    if(!item) return fail('NOT_FOUND');
    item.read=true;
  } else if(action==='read_all') {
    for(const item of items) item.read=true;
  } else if(action!=='list') return fail('INVALID_OPERATION');
  return ok({unread:items.filter(n=>!n.read).length,items});
}
// Only the offline fixture answers for a bot. A real invitation is always decided by its recipient.
function acceptDemoChallenges() {
  for (const item of state.invites) {
    if (item.status !== 'pending' || item.direction !== 'outgoing' || !visible(item.user) ||
        !state.friends.some(f => f.userId === item.user.userId) || !(Date.parse(item.expiresAt) > Date.now())) continue;
    item.status = 'accepted';
    item.room = makeRoom(item);
    if (state.noticeSettings.games) state.notifications.unshift({
      id: crypto.randomUUID(), kind: 'game_accepted', username: item.user.username, createdAt: now(), read: false
    });
  }
}
function friends({operation,target,handle,decision,game_id}) {
  const match = people.find(p=>p.username===handle?.trim().toLowerCase().replace(/^@/,''));
  const friend = state.friends.find(p=>p.userId===target && visible(p));
  const requests = state.requests;
  const cooldowns = (state.cooldowns ??= {});
  const status = decision==='accept'?'accepted':'declined';
  for (const i of state.invites) {
    if (i.status==='pending' && Date.parse(i.expiresAt)<=Date.now()) i.status='expired';
    if (i.status==='accepted' && i.room && Date.parse(i.room.expiresAt)<=Date.now()) i.status='expired';
  }
  switch(operation) {
    case 'search': return ok(visible(match)?[match]:[]);
    case 'friends': return ok(state.friends.filter(visible).slice(0,200));
    case 'requests': return ok(requests.filter(r=>visible(r.user)).slice(0,200));
    case 'invites':
      acceptDemoChallenges();
      return ok(state.invites.filter(i=>visible(i.user)).slice(0,200).map(({room,...invite})=>({
      ...invite,
      expiresAt:invite.status==='accepted'&&room?.expiresAt?room.expiresAt:invite.expiresAt
    })));
    case 'send': {
      if (!visible(match)) return fail('NOT_FOUND');
      if (requests.some(r=>r.user.userId===match.userId) || state.friends.some(p=>p.userId===match.userId))
        return fail('PAIR_EXISTS');
      if ((cooldowns[match.userId] || 0) > Date.now() || requests.filter(r=>r.direction==='outgoing').length >= 20)
        return fail('RATE_LIMITED');
      const item=row(match,'outgoing');
      requests.unshift(item);
      return ok({id:item.id,status:'pending'});
    }
    case 'respond': {
      const item=requests.find(r=>r.id===target && r.direction==='incoming' && visible(r.user));
      if(!item) return fail('NOT_FOUND');
      if(decision==='accept') {
        state.friends.push(item.user);
        delete cooldowns[item.user.userId];
      }
      state.requests=requests.filter(r=>r!==item);
      return ok({id:target,status});
    }
    case 'remove':
      if(!friend) return fail('NOT_FOUND');
      state.friends=state.friends.filter(p=>p!==friend);
      state.invites=state.invites.filter(i=>i.user.userId!==target);
      return ok({id:target,status:'removed'});
    case 'invite': {
      if(!friend) return fail('NOT_FOUND');
      const item=invitation(friend,'outgoing');
      if(game_id!==item.gameId) return fail('INVALID_GAME');
      if(state.invites.some(i=>i.user.userId===target && (i.status==='pending' ||
         (i.room && !i.room.result && Date.parse(i.room.expiresAt)>Date.now())))) return fail('INVITE_PENDING');
      state.invites=[item,...state.invites.filter(i=>i.user.userId!==target)];
      return ok({id:item.id,status:item.status,expiresAt:item.expiresAt});
    }
    case 'answer': {
      const item=state.invites.find(i=>i.id===target && i.direction==='incoming' && visible(i.user));
      if(item?.status==='expired') return fail('EXPIRED');
      if(item?.status!=='pending') return fail('NOT_FOUND');
      item.status=status;
      if(status==='accepted') item.room=makeRoom(item);
      return ok({id:target,status});
    }
    default: return fail('NOT_FOUND');
  }
}
// Local bot stands in for the sender. Persist progress only in this demo tab.
const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
function place(room,cell) {
  const {board,turn}=room;
  board[cell]=turn;
  room.revision++;
  if(lines.some(line=>line.every(i=>board[i]===turn))) room.result=turn;
  else if(board.every(Boolean)) room.result='draw';
  room.turn=turn==='X'?'O':'X';
}
function playBot(room) {
  if(room.result || room.turn===room.mark) return;
  const cell=[4,0,2,6,8,1,3,5,7].find(i=>!room.board[i]);
  place(room,cell);
}
function makeRoom(invite) {
  const room={
    roomId:crypto.randomUUID(), board:Array(9).fill(''),
    mark:invite.direction==='incoming'?'O':'X', turn:'X',
    result:null, revision:0, expiresAt:new Date(Date.now()+1800000).toISOString()
  };
  playBot(room);
  return room;
}
function friendRoom({p_invite_id:id,p_cell:cell,p_revision:revision},write) {
  const invite=state.invites.find(item=>item.id===id && item.status==='accepted');
  if(!invite || !visible(invite.user) || !state.friends.some(f=>f.userId===invite.user.userId)) return fail('NOT_FOUND');
  const room=invite.room ??= makeRoom(invite);
  if(Date.parse(room.expiresAt)<=Date.now()) return fail('EXPIRED');
  if(write) {
    if(!Number.isInteger(cell) || cell<0 || cell>8) return fail('INVALID_CELL');
    if(revision!==room.revision) return fail('STALE_REVISION');
    if(room.result) return fail('GAME_OVER');
    if(room.turn!==room.mark) return fail('WRONG_TURN');
    if(room.board[cell]) return fail('OCCUPIED');
    place(room,cell);
    playBot(room);
    if (room.result) {
      const scores = state.scores ??= {};
      const record = scores[invite.user.userId] ??= {wins:0, losses:0, draws:0};
      record[room.result==='draw' ? 'draws' : room.result===room.mark ? 'wins' : 'losses']++;
    }
  }
  return ok(room);
}
const countKey = 'dragos:demo:counter';
function counter() {
  return JSON.parse(localStorage.getItem(countKey)) || { total:state.clicks ?? 18, batches:{} };
}
function saveBatch({expected_player, batch_id, clicks}) {
  if (expected_player !== session()?.user.id) return fail('AUTH_REQUIRED');
  if (!/^\d+-[a-f0-9-]{36}$/i.test(batch_id) || !Number.isInteger(clicks) || clicks<1 || clicks>100) return fail('invalid_batch');
  return navigator.locks.request(countKey, () => {
    if (expected_player !== session()?.user.id) return fail('AUTH_REQUIRED');
    const data=counter();
    if (data.batches[batch_id] && data.batches[batch_id]!==clicks) return fail('invalid_batch');
    if (!data.batches[batch_id]) {
      data.total+=clicks;
      data.batches[batch_id]=clicks;
      localStorage.setItem(countKey, JSON.stringify(data));
    }
    return ok(null);
  });
}
export const client={
  simulatedOpponent:true,
  auth:{
    async getSession(){return {data:{session:session()}};},
    onAuthStateChange(fn){
      listeners.add(fn);
      queueMicrotask(()=>{ if(listeners.has(fn)) fn('INITIAL_SESSION',session()); });
      return {data:{subscription:{unsubscribe:()=>listeners.delete(fn)}}};
    },
    async signOut(){return sign(false);},
    async signInWithOAuth(){return sign(true);}
  },
  from(name){
    if(name!=='community_profiles') throw Error('Unknown demo table');
    return {
      select(){return this;},eq(){return this;},
      update(values){this.values=values;return this;},
      async maybeSingle(){
        if(!session()) return fail('AUTH_REQUIRED');
        if(this.values) Object.assign(state.profile,this.values);
        return ok(state.profile);
      }
    };
  },
  async rpc(name,args={}){
    if (name.startsWith('pixel_')) return demoPixel(name,args,session()?state.profile:null);
    if(name==='button_stats'){
      const clicks=counter().total;
      const leaders=Array.from({length:9},(_,i)=>({username:'bot_'+i,score:(9-i)*7,avatar:'🤖'}));
      leaders.push({username:state.profile.username,score:clicks,avatar:state.profile.avatar});
      leaders.sort((a,b)=>b.score-a.score);
      return ok({leaders,mine:session()?clicks:0,total:clicks+315,place:session()?leaders.findIndex(p=>p.username===state.profile.username)+1:null});
    }
    if(!session()) return fail('AUTH_REQUIRED');
    switch(name){
      case 'friend_match_record': {
        const total={wins:0,losses:0,draws:0};
        if (args.p_peer && !state.friends.some(f=>f.userId===args.p_peer && visible(f))) return fail('NOT_FOUND');
        for (const [id,row] of Object.entries(state.scores || {})) {
          if (!args.p_peer || args.p_peer===id) for (const key of Object.keys(total)) total[key]+=row[key];
        }
        return ok(total);
      }
      case 'friend_blocks': return blocks(args);
      case 'friends_mvp': return friends(args);
      case 'friend_notifications': return notifications(args);
      case 'friend_notification_settings':
        if (Object.keys(args).length) {
          if (typeof args.p_friends !== 'boolean' || typeof args.p_games !== 'boolean') return fail('INVALID_OPERATION');
          state.noticeSettings={friends:args.p_friends,games:args.p_games};
        }
        return ok(state.noticeSettings);
      case 'friend_room': return friendRoom(args,false);
      case 'play_friend_move': return friendRoom(args,true);
      case 'community_account_can_participate': return ok(true);
      case 'profile_is_site_owner': return ok(false);
      case 'community_my_support_requests': return ok([]);
      case 'available_community_username': return ok(!people.some(p=>p.username===args.candidate));
      case 'save_button_batch': return saveBatch(args);
      default: return fail('REQUEST_FAILED');
    }
  }
};
export const demoProfile = () => state.signedIn ? state.profile : null;
