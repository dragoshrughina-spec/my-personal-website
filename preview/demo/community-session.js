// Offline-only fixture, copied into the local build instead of the Supabase module.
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
function friends({operation,target,handle,decision,game_id}) {
  const match = people.find(p=>p.username===handle?.trim().toLowerCase().replace(/^@/,''));
  const friend = state.friends.find(p=>p.userId===target);
  const requests = state.requests;
  const status = decision==='accept'?'accepted':'declined';
  for (const i of state.invites) {
    if (i.status==='pending' && Date.parse(i.expiresAt)<=Date.now()) i.status='expired';
  }
  switch(operation) {
    case 'search': return ok(match?[match]:[]);
    case 'friends': return ok(state.friends);
    case 'requests': return ok(requests);
    case 'invites': return ok(state.invites);
    case 'send': {
      if (!match) return fail('NOT_FOUND');
      if (requests.some(r=>r.user.userId===match.userId) || state.friends.some(p=>p.userId===match.userId))
        return fail('PAIR_EXISTS');
      const item=row(match,'outgoing');
      requests.unshift(item);
      return ok({id:item.id,status:'pending'});
    }
    case 'respond': {
      const item=requests.find(r=>r.id===target && r.direction==='incoming');
      if(!item) return fail('NOT_FOUND');
      if(decision==='accept') state.friends.push(item.user);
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
      if(state.invites.some(i=>i.user.userId===target && i.status==='pending')) return fail('INVITE_PENDING');
      state.invites=[item,...state.invites.filter(i=>i.user.userId!==target)];
      return ok({id:item.id,status:item.status,expiresAt:item.expiresAt});
    }
    case 'answer': {
      const item=state.invites.find(i=>i.id===target && i.direction==='incoming');
      if(item?.status==='expired') return fail('EXPIRED');
      if(item?.status!=='pending') return fail('NOT_FOUND');
      item.status=status;
      return ok({id:target,status});
    }
    default: return fail('NOT_FOUND');
  }
}
export const client={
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
    if(name==='button_stats'){
      const leaders=Array.from({length:9},(_,i)=>({username:'bot_'+i,score:(9-i)*7,avatar:'🤖'}));
      leaders.push({username:state.profile.username,score:state.clicks,avatar:state.profile.avatar});
      leaders.sort((a,b)=>b.score-a.score);
      return ok({leaders,mine:state.clicks,total:state.clicks+315,place:leaders.findIndex(p=>p.username===state.profile.username)+1});
    }
    if(!session()) return fail('AUTH_REQUIRED');
    switch(name){
      case 'friends_mvp': return friends(args);
      case 'community_account_can_participate': return ok(true);
      case 'profile_is_site_owner': return ok(false);
      case 'community_my_support_requests': return ok([]);
      case 'available_community_username': return ok(!people.some(p=>p.username===args.candidate));
      case 'save_button_batch': state.clicks+=args.clicks; return ok(null);
      default: return fail('REQUEST_FAILED');
    }
  }
};
export const demoProfile = () => state.signedIn ? state.profile : null;
