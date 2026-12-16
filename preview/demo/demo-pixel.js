import { palette } from './pixel-palette.js';

// Stand-in for the offline demo only. The multiplayer preview replaces this transport.
const key='dragos:demo:pixel';
const peers=[{username:'luna',avatar:'🦊'},{username:'orion',avatar:'🐻'}];
function seed() {
  const s={changes:[],nextAt:null,last:null,botAt:Date.now(),scores:[0,0,0]};
  for (let x=0;x<100;x++) {
    s.changes.push([x,Math.round(48+8*Math.sin(x/10)),x%2?19:20]);
    s.scores[x%2]++;
  }
  return s;
}
const fail=message=>({error:{message,code:'P0001'}});
export function demoPixel(name,a,profile) {
  const s=JSON.parse(sessionStorage.getItem(key))||seed(), now=Date.now();
  if (now-s.botAt>=12000) {
    const n=s.changes.length;
    s.changes.push([n%100,Math.floor(n/100)%100,n%32]);
    s.scores[n%2]++;
    s.botAt=now;
  }
  let data;
  if (name==='pixel_board') {
    const full=!a.p_event || a.p_since==null;
    data={eventId:'demo',title:'Pixel Battle',size:100,palette,cooldown:60,status:'active',
      revision:s.changes.length,serverTime:new Date(now).toISOString(),nextAt:s.nextAt,
      canPlay:!!profile,full,cells:s.changes.slice(full?0:a.p_since)};
  } else if (name==='pixel_place') {
    if (!profile) return fail('PROFILE_REQUIRED');
    if (a.p_request===s.last) data={revision:s.changes.length,nextAt:s.nextAt,replayed:true};
    else {
      if (Date.parse(s.nextAt)>now) return fail('COOLDOWN');
      if (![a.p_x,a.p_y].every(n=>Number.isInteger(n)&&n>=0&&n<100)) return fail('INVALID_CELL');
      if (!palette[a.p_color]) return fail('INVALID_COLOR');
      s.changes.push([a.p_x,a.p_y,a.p_color]);
      s.scores[2]++;
      s.nextAt=new Date(now+60000).toISOString();
      s.last=a.p_request;
      data={revision:s.changes.length,nextAt:s.nextAt,replayed:false};
    }
  } else {
    const entries=[...peers,profile||{username:'demo',avatar:'🦉'}].map((user,i)=>({
      username:user.username,avatar:user.avatar,score:s.scores[i],place:1+s.scores.filter(n=>n>s.scores[i]).length
    }));
    const leaders=entries.filter(r=>r.score).sort((a,b)=>b.score-a.score);
    data={players:leaders.length,total:s.changes.length,mine:profile?s.scores[2]:0,
      place:profile&&s.scores[2]?entries[2].place:null,leaders};
  }
  sessionStorage.setItem(key,JSON.stringify(s));
  return {data,error:null};
}
