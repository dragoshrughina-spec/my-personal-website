import {client,request,stream} from './community-session.js';
import {subscribe,ablyStream} from './realtime.js';
export {client};
export const openStream=handlers=>subscribe({...handlers,
  ticket:signal=>request('pixel-ticket',{},signal),
  connect:(grant,signal)=>grant.local?stream(signal):ablyStream(grant,signal)
});
