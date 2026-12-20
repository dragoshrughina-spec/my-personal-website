import {client, stream} from './community-session.js';
import {subscribe} from './realtime.js';
export {client};
export const openStream=(room,handlers)=>subscribe({
  ...handlers,
  ticket:async()=>({ttl:300}),
  connect:(_,signal)=>stream(signal,room)
});
