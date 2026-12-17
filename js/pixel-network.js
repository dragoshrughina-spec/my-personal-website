import {client as sdk} from './community-session.js';
import {endpoint} from './community-api.js';
import {subscribe, ablyStream} from './realtime.js';

async function edge(mode,body,signal,bearer) {
  const headers={'Content-Type':'application/json'};
  if(bearer) headers.Authorization=bearer;
  const response=await fetch(endpoint+'?mode=pixel-'+mode,{method:'POST',headers,
    body:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',signal});
  if(!response.ok && response.status!==409) throw Error('Unavailable');
  return response.json();
}

// friendsRpc attaches the checked JWT and generation abort signal before
// awaiting the builder. Never fall back to a second write on timeout.
export const client={
  auth:sdk.auth,
  rpc(name,args) {
    if(name!=='pixel_place') return sdk.rpc(name,args);
    let auth, signal;
    return {
      setHeader(name,value){if(name==='Authorization') auth=value;return this;},
      abortSignal(value){signal=value;return this;},
      then(ok,fail) {
        if(!auth || signal?.aborted) return fail(Error('Session ended'));
        return edge('place',args,signal,auth).then(ok,fail);
      }
    };
  }
};

export const openStream=handlers=>subscribe({
  ...handlers,ticket:signal=>edge('ticket',{},signal),connect:ablyStream
});
