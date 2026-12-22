import {client as sdk} from './community-session.js';
import {endpoint} from './community-api.js';
import {friendsRpc} from './friend-session.js';
import {subscribe,ablyStream} from './realtime.js';

async function edge(ticket,args,auth,signal) {
  if(!auth || signal?.aborted) throw Error('Session ended');
  const response=await fetch(endpoint+'?mode=battleship-'+(ticket?'ticket':'move'),{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:auth},
    body:JSON.stringify(args),cache:'no-store',credentials:'omit',redirect:'error',signal
  });
  if(response.status===401 || response.status===403) return {error:{code:'42501'}};
  if(!response.ok && response.status!==409) throw Error('Unavailable');
  return response.json();
}

// friendsRpc pins the checked account's JWT and abort signal before awaiting
// this builder. Snapshots and lobby reads do not need a relay round trip.
// Public 4.2.3 adapter. Admission mode is fixed before sending any request.
export const client={
  roomAdmission:'legacy',
  auth:sdk.auth,
  rpc(name,args) {
    const ticket=name==='battleship_ticket';
    if(!ticket && (name!=='battleship' || ['list','stats','snapshot','auto'].includes(args.p_action)))
      return sdk.rpc(name,args);
    let auth,signal;
    return {
      setHeader(key,value){if(key==='Authorization') auth=value;return this;},
      abortSignal(value){signal=value;return this;},
      then(ok,fail){return edge(ticket,args,auth,signal).then(ok,fail);}
    };
  }
};

export const openStream=(roomId,handlers)=>subscribe({
  ...handlers,
  ticket:async signal=>{
    const grant=await friendsRpc(client,'battleship_ticket',{p_room:roomId},signal);
    return grant.error ? {disabled:true} : grant;
  },
  connect:ablyStream,
  receive(message) {
    if(message.clientId!=='battleship-server' || message.name!=='changed') return;
    let data;
    try { data=JSON.parse(message.data); } catch { return; }
    if(Number.isSafeInteger(data?.revision) && data.revision>=0)
      handlers.receive({name:'changed',data:{revision:data.revision}});
  }
});
