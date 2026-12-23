// Account-bound native chess engine. Storage and authenticated transport are separate.
import { randomInt, randomUUID } from 'node:crypto';
import { Chess } from '../../js/vendor/chess-1.4.0.mjs';
const controls = { '3+2': [180000,2000], '5+0': [300000,0], '10+0':[600000,0] };
const deny = message => { throw new Error(message); };
export function chessRooms({ now=Date.now, code=()=>String(randomInt(1000000)).padStart(6,'0'),initialRooms=[],initialScores=[],changed=()=>{} }={}) {
  const rooms=new Map(), scores=new Map(), attempts=new Map();
  for(const saved of initialRooms){
    const {pgn,...fields}=saved;const game=new Chess();game.loadPgn(pgn);
    rooms.set(fields.id,{...fields,game,listeners:new Set()});
  }
  for(const [user,score] of initialScores)scores.set(user,score);
  const rating=id=>scores.get(id)??1200;
  function notify(r){r.rev++;changed(r.id);for(const fire of [...r.listeners])fire();}
  // Permanent position ordinal (not FEN text or revision): declining an offer is
  // not a move. Each seat may offer at most once per ply, including after reconnect.
  const ply=r=>r.game.moveNumber()*2+(r.game.turn()==='b'?1:0);
  const mayOffer=(r,side)=>r.status==='playing'&&!r.drawOffer&&r.lastDrawPly?.[side]!==ply(r);
  function finish(r,result,reason){
    if(r.status!=='playing')return;
    r.result=result; r.status='done'; r.reason=reason; r.drawOffer=null;
    r.game.setHeader('Result',result);
    const a=rating(r.w), b=rating(r.b);
    const delta=Math.round(24*((result==='1-0'?1:result==='0-1'?0:0.5)-1/(1+10**((b-a)/400))));
    scores.set(r.w,a+delta);scores.set(r.b,b-delta);notify(r);
  }
  function remaining(r,c){return Math.max(0,r.clock[c]-(r.status==='playing'&&c===r.game.turn()?Math.max(0,now()-r.since):0));}
  function tick(r){
    if(r.status==='waiting'&&now()-r.created>=600000){r.status='expired';notify(r);}
    if(r.status!=='playing'||remaining(r,r.game.turn())>0)return;
    r.clock[r.game.turn()]=0;
    // Casual preview rule: no time win for a bare king; not FIDE adjudication.
    const opp=r.game.turn()==='w'?'b':'w';
    const canWin=r.game.board().flat().some(p=>p?.color===opp&&p.type!=='k');
    finish(r,canWin?(opp==='w'?'1-0':'0-1'):'1/2-1/2','time');
  }
  function get(id,user){const r=rooms.get(id);if(!r||!(r.w===user||r.b===user))deny('unavailable');tick(r);return r;}
  function view(r,user){
    return {id:r.id,via:r.inviteId?'friend':'code',inviteId:r.inviteId??null,code:r.status==='waiting'&&r.w===user?r.code:null,revision:r.rev,seat:r.w===user?'w':'b',
      drawOffer:r.status==='playing'?(r.drawOffer??null):null,canOfferDraw:mayOffer(r,r.w===user?'w':'b'),
      status:r.status,control:r.control,clock:{w:remaining(r,'w'),b:remaining(r,'b')},fen:r.game.fen(),moves:r.game.history(),
      check:r.game.isCheck(),turn:r.game.turn(),pgn:r.game.pgn(),rating:rating(user),rated:scores.has(user),result:r.result,reason:r.reason};
  }
  function command(user,d){
    if(!user?.id||!d||typeof d!=='object') deny('unavailable');
    const uid=user.id;
    if(d.action==='me'){
      const all=[...rooms.values()].filter(r=>r.w===uid||r.b===uid).reverse(); all.forEach(tick);
      const r=all.find(r=>['playing','waiting'].includes(r.status))||all.find(r=>r.status==='done');
      return {rating:rating(uid),rated:scores.has(uid),room:r?view(r,uid):null};
    }
    if(['accept','decline'].includes(d.action)){
      const r=rooms.get(d.room);
      if(!r || r.invited!==uid || !r.inviteId)deny('unavailable');
      tick(r);
      if(r.status!=='waiting')deny('ended');
      if(d.action==='decline'){r.status='declined';notify(r);return view(r,uid);}
      for(const other of rooms.values()){
        if(other.w!==uid && other.b!==uid)continue;
        tick(other);
        if(['waiting','playing'].includes(other.status))deny('already');
      }
      r.b=uid;r.game.setHeader('Black',user.username);r.since=now();r.joined=r.since;
      r.status='playing';notify(r);return view(r,uid);
    }
    if(['create','invite','join'].includes(d.action)){
      const t=now(); const bucket=(attempts.get(uid)||[]).filter(n=>t-n<60000);
      if(bucket.length>=12) deny('rate');bucket.push(t);attempts.set(uid,bucket);
      for(const r of rooms.values()){if(r.w===uid||r.b===uid||r.status==='waiting')tick(r);if((r.w===uid||r.b===uid)&&['playing','waiting'].includes(r.status))deny('already');}
      if(d.action==='create'||d.action==='invite'){
        if(!Object.hasOwn(controls,d.control)||rooms.size>=256)deny('unavailable');
        let c=null;
        if(d.action==='create'){
          for(let i=0;i<32;i++){const x=code();if(![...rooms.values()].some(r=>r.code===x)){c=x;break;}}
          if(!c)deny('unavailable');
        }else if(!d.peer || d.peer===uid || !d.link)deny('unavailable');
        const [ms,inc]=controls[d.control], game=new Chess();game.setHeader('White',user.username);game.setHeader('Event','DRAGOSVSEGDA Preview');game.setHeader('TimeControl',ms/1000+'+'+inc/1000);
        const r={id:randomUUID(),w:uid,b:null,code:c,rev:1,status:'waiting',control:d.control,clock:{w:ms,b:ms},inc,created:t,since:t,game,listeners:new Set(),result:'*',reason:null};
        if(d.action==='invite')Object.assign(r,{invited:d.peer,inviteId:randomUUID(),link:d.link});
        rooms.set(r.id,r);changed(r.id);return view(r,uid);
      }
      if(typeof d.code!=='string'||!/^\d{6}$/.test(d.code))deny('unavailable');
      const r=[...rooms.values()].find(r=>r.code===d.code&&r.status==='waiting'&&(!d.room||r.id===d.room));if(!r)deny('unavailable');
      r.b=uid;r.game.setHeader('Black',user.username);r.since=t;r.joined=t;r.status='playing';notify(r);return view(r,uid);
    }
    const r=get(d.room,uid);
    if(d.action==='snapshot')return view(r,uid);
    if(d.revision!==r.rev)deny('stale');
    if(d.action==='cancel'&&r.status==='waiting'&&r.w===uid){r.status='cancelled';notify(r);return view(r,uid);}
    if(r.status!=='playing')deny('ended');
    const side=r.w===uid?'w':'b';
    if(d.action==='offer_draw'){
      if(!mayOffer(r,side))deny('draw');
      r.drawOffer=side;r.lastDrawPly={...r.lastDrawPly,[side]:ply(r)};
      notify(r);return view(r,uid);
    }
    if(d.action==='decline_draw'||d.action==='accept_draw'){
      if(!r.drawOffer||r.drawOffer===side)deny('draw');
      if(d.action==='accept_draw'){
        const turn=r.game.turn();r.clock[turn]=remaining(r,turn);
        finish(r,'1/2-1/2','agreement');
      }else{r.drawOffer=null;notify(r);}
      return view(r,uid);
    }
    if(d.action==='resign'){r.clock[r.game.turn()]=remaining(r,r.game.turn());finish(r,side==='w'?'0-1':'1-0','resignation');return view(r,uid);}
    if(d.action!=='move'||r.game.turn()!==side||typeof d.from!=='string'||typeof d.to!=='string'||!/^([a-h][1-8])$/.test(d.from)||!/^([a-h][1-8])$/.test(d.to)||!['q','r','b','n'].includes(d.promotion??'q'))deny('move');
    const left=remaining(r,side);
    try{r.game.move({from:d.from,to:d.to,promotion:d.promotion??'q'});}catch{deny('move');}
    // Playing instead of answering declines the opponent's offer, never an illegal attempt.
    if(r.drawOffer&&r.drawOffer!==side)r.drawOffer=null;
    r.clock[side]=left+r.inc;r.since=now();
    if(r.game.isCheckmate())finish(r,side==='w'?'1-0':'0-1','mate');
    else if(r.game.isDraw())finish(r,'1/2-1/2','draw');
    else notify(r);
    return view(r,uid);
  }
  // One held request per active tab (not periodic DB reads). No player data leaves after logout.
  async function wait(user,d,signal){
    const r=get(d.room,user.id);if(d.revision!==r.rev||!['waiting','playing'].includes(r.status))return view(r,user.id);
    if(r.listeners.size>=6||signal.aborted)deny('unavailable');
    await new Promise(done=>{
      const fire=()=>{clearTimeout(timer);r.listeners.delete(fire);signal.removeEventListener('abort',fire);done();};
      const timer=setTimeout(fire,Math.max(1,Math.min(25000,r.status==='playing'?remaining(r,r.game.turn())+2:25000)));
      r.listeners.add(fire);signal.addEventListener('abort',fire,{once:true});
    });
    tick(r);return view(r,user.id);
  }
  return {command,wait, saved(id){
    const {game,listeners,...entry}=rooms.get(id);return {...entry,pgn:game.pgn()};
  },rating,
  ticket(id,uid){
    const r=rooms.get(id);
    if(!r||![r.w,r.b,r.invited].includes(uid))deny('NOT_FOUND');
    tick(r);
    const host=r.w===uid;
    return {game:'chess',roomId:r.id,via:r.inviteId?'friend':'code',inviteId:r.inviteId??null,
      seat:host?1:2,peer:host?(r.b??r.invited??null):r.w,control:r.control,revision:r.rev,
      status:r.status==='done'?'finished':r.status,expiresAt:new Date(r.created+600000).toISOString(),
      ...(host && r.status==='waiting' && r.code ? {code:r.code}:{})};
  },
  opponent(id,uid){
    const r=rooms.get(id);
    return r && (r.w===uid ? r.b??r.invited : r.b===uid||r.invited===uid ? r.w : null);
  },
  activePairs(uid){
    return [...rooms.values()].filter(r=>(r.status==='playing'||(r.invited&&r.status==='waiting')) &&
      [r.w,r.b,r.invited].includes(uid)).map(r=>({id:r.id,a:r.w,b:r.b??r.invited,
        link:r.status==='waiting'?r.link:null,created:r.joined??r.created}));
  },
  byCode(code){return [...rooms.values()].find(r=>r.code && r.code===code && r.status==='waiting')?.w;},
  block(id){const r=rooms.get(id);if(r&&['waiting','playing'].includes(r.status)){r.status='cancelled';r.reason='block';notify(r);}},
  close(){for(const r of rooms.values())for(const fn of [...r.listeners])fn();rooms.clear();}};
}
