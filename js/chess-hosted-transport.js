// Imported by the opt-in Preview build only. The public Pages adapter remains null.
import {friendsRpc,observeFriendsAuth} from './friend-session.js';
import {Chess} from './vendor/chess-1.4.0.mjs';
export function createHostedChessTransport(client, edge){
  if(!client||typeof edge!=='function')return null;
  let account=null,controller=new AbortController(),channel=null,generation=0;
  const waiters=new Set(), last=new Map();
  const wake=()=>{generation++;for(const notify of [...waiters])notify();};
  const drop=()=>{if(channel)void client.removeChannel(channel);channel=null;last.clear();controller.abort();controller=new AbortController();wake();};
  observeFriendsAuth(client,(_,session)=>{const id=session?.user?.id??null;if(id!==account){const prior=account;drop();account=id;if(prior)location.replace(location.pathname);}});
  const start=()=>{
    if(!account||channel||!client.channel)return;
    channel=client.channel('chess-updates:'+account).on('postgres_changes',
      {event:'*',schema:'public',table:'chess_wakeups',filter:'player=eq.'+account},wake)
      .subscribe(status=>{if(status==='SUBSCRIBED')wake();});
  };
  const err=(status)=>Object.assign(new Error('Room unavailable'),{status});
  const rpc=async(n,args,s)=>{
    const result=await friendsRpc(client,n,args,s);
    if(result.error||!result.data)throw err(result.error?.code==='P0001'?403:503);return result.data;
  };
  // The standby timer is only for expiry, missed messages or a disconnected provider.
  // A single private/RLS-filtered subscription persists between moves; idle lobby opens none.
  const park=(n,signal,delay)=>new Promise((ok,no)=>{
    let timer;const end=()=>{clearTimeout(timer);waiters.delete(end);signal.removeEventListener('abort',end);signal.aborted?no(signal.reason):ok();};
    if(signal.aborted||n!==generation)return end();waiters.add(end);signal.addEventListener('abort',end,{once:true});timer=setTimeout(end,delay);
  });
  const snapshot=async(ticket,signal)=>{
    if(['playing','finished'].includes(ticket.status))return edge({action:'snapshot',room:ticket.roomId},signal);
    const board=new Chess(),base=Number(ticket.control.split('+')[0])*60000;
    return {id:ticket.roomId,via:ticket.via,inviteId:ticket.inviteId??null,code:ticket.code??null,revision:ticket.revision,
      seat:ticket.seat===1?'w':'b',status:ticket.status,control:ticket.control,clock:{w:base,b:base},turn:'w',fen:board.fen(),
      pgn:board.pgn(),moves:[],result:'*',reason:null};
  };
  const send=async(body,external)=>{
    if(!account)throw err(401);
    const signal=external?AbortSignal.any([external,controller.signal]):controller.signal;
    const {room,action}=body;
    if(action==='wait'){
      const memo=last.get(room);
      // If an event arrived after our previous read, fetch immediately. Otherwise listen.
      start();const till=memo?.data.clock?.[memo.data.turn]??30000;
      await park(memo?.n??-1,signal,Math.max(350,Math.min(30000,till+100)));
    }
    const n=generation;let data;
    if(action==='me'){
      const info=await rpc('chess_home',{},signal);
      data=info.room?await snapshot(info.room,signal):null;
      signal.throwIfAborted();if(data)last.set(data.id,{n,data});
      return {rating:info.rating??1200,rated:info.rating!=null,room:data};
    }
    if(action==='wait'||action==='snapshot'){
      const ticket=await rpc('chess_room',{p_action:'get',p_game:'chess',p_room:room},signal);
      data=await snapshot(ticket,signal);
    }else data=await edge(body,signal);
    signal.throwIfAborted();last.clear();last.set(room,{n,data});return data;
  };
  return send;
}
