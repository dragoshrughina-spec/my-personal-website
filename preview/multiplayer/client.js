// WebKit otherwise sends Origin:null on POST with the Preview's document-wide no-referrer policy.
// These same-origin, non-redirecting requests send only the origin, never the page path.
// Served only by the multiplayer harness. No SDK credentials or browser-provided actor.
import {bindGamesTo} from './game-storage.js';
import {tabKey} from './join-return.js';
let profile,loginJoin;
function signOut(){
  loginJoin=null;
  bindGamesTo(null);
  location.replace('/login');
}
export async function request(path,body={},signal) {
  const res=await fetch('/api/'+path,{signal,method:'POST',cache:'no-store',mode:'same-origin',redirect:'error',referrerPolicy:'origin',
    headers:{'Content-Type':'application/json','X-Preview-Player':profile?.id || ''},body:JSON.stringify(body)});
  if (res.status===401) signOut();
  if (!res.ok) throw Object.assign(Error('Unavailable'),{status:res.status});
  return res.json();
}
export async function stream(signal,room) {
  const res=await fetch(room?'/api/battleship-stream':'/api/pixel-stream',{method:'POST',cache:'no-store',mode:'same-origin',redirect:'error',referrerPolicy:'origin',signal,
    headers:{'Content-Type':'application/json','X-Preview-Player':profile.id},body:JSON.stringify(room?{room}:{})});
  if(res.status===401) signOut();
  return res;
}
let once;
try {
  once=sessionStorage.getItem(tabKey);
  sessionStorage.removeItem(tabKey);
} catch { /* storage disabled */ }
profile=await request('me',once && !location.search && !location.hash ? {once,path:location.pathname} : {});
once=null;
loginJoin=profile.loginJoin;
delete profile.loginJoin;
bindGamesTo(profile.id);
const session={user:{id:profile.id,email_confirmed_at:profile.email_confirmed_at}};
const banner=document.querySelector('[data-demo-banner]');
const logout=document.createElement('button');
logout.type='button';
logout.textContent='Выйти / Sign out';
logout.onclick=async()=>{
  await request('logout');
  signOut();
};
banner?.append(' · @'+profile.username+' ',logout);
window.addEventListener('pageshow',event=>{ if(event.persisted) location.reload(); });

export const client={
  roomAdmission:'game_room',
  nativeChess:true,
  takeLoginJoin(game,userId) {
    const link=loginJoin;
    loginJoin=null;
    return link?.game===game && profile.id===userId && link.path===location.pathname ? link : null;
  },
  auth:{
    async signOut(){await request('logout');signOut();return {error:null};},
    async getSession(){ return {data:{session}}; },
    onAuthStateChange(fn){
      let active=true;
      queueMicrotask(()=>{if(active) fn('INITIAL_SESSION',session);});
      return {data:{subscription:{unsubscribe(){active=false;}}}};
    }
  },
  from(name){
    if(name!=='community_profiles') throw Error('Unknown table');
    return {
      select(){return this;},
      update(values){this.values=values;return this;},
      eq(column,id){this.own=column==='user_id' && id===profile.id;return this;},
      async maybeSingle(){
        if(!this.own)return {data:null,error:{code:'NOT_FOUND'}};
        if(!this.values)return {data:{...profile},error:null};
        const result=await request('profile',this.values);
        if(!result.error)Object.assign(profile,result.data);
        return result;
      }
    };
  },
  async rpc(name,args={}){
    if(name==='profile_is_site_owner') return {data:false,error:null};
    return request('rpc',{name,args});
  }
};
