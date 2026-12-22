// Served only by the multiplayer harness. No SDK credentials or browser-provided actor.
import {bindGamesTo} from './game-storage.js';
let profile;
function signOut(){
  bindGamesTo(null);
  location.replace('/login');
}
export async function request(path,body={},signal) {
  const res=await fetch('/api/'+path,{signal,method:'POST',cache:'no-store',mode:'same-origin',
    headers:{'Content-Type':'application/json','X-Preview-Player':profile?.id || ''},body:JSON.stringify(body)});
  if (res.status===401) signOut();
  if (!res.ok) throw Object.assign(Error('Unavailable'),{status:res.status});
  return res.json();
}
export async function stream(signal,room) {
  const res=await fetch(room?'/api/battleship-stream':'/api/pixel-stream',{method:'POST',cache:'no-store',mode:'same-origin',signal,
    headers:{'Content-Type':'application/json','X-Preview-Player':profile.id},body:JSON.stringify(room?{room}:{})});
  if(res.status===401) signOut();
  return res;
}
profile=await request('me');
bindGamesTo(profile.id);
const session={user:{id:profile.id}};
const banner=document.querySelector('[data-demo-banner]');
const logout=document.createElement('button');
logout.type='button';
logout.textContent='Выйти / Sign out';
logout.onclick=async()=>{
  await request('logout');
  signOut();
};
banner.append(' · @'+profile.username+' ',logout);
window.addEventListener('pageshow',event=>{ if(event.persisted) location.reload(); });

export const client={
  roomAdmission:'game_room',
  auth:{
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
      eq(column,id){this.own=column==='user_id' && id===profile.id;return this;},
      async maybeSingle(){return {data:this.own ? {...profile} : null,error:null};}
    };
  },
  async rpc(name,args={}){
    if(name==='profile_is_site_owner') return {data:false,error:null};
    return request('rpc',{name,args});
  }
};
