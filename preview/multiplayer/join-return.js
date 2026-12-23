// Shared by the Preview server and login page. Never accept a URL as a destination.
import {isRoomCode,isRoomUuid,parseJoinHash} from '../../js/friend-session.js';

import {readDirectRoom,directRoomQuery} from '../../js/auth-invite-return.js';

const routes = [
  {path:'/chess.html', search:'?from=chess', game:'chess'},
  {path:'/friends.html', search:'?from=friends', game:'xo'},
  {path:'/tic-tac-toe.html', search:'?from=games', game:'xo'},
  {path:'/battleship.html', search:'?from=battleship', game:'battleship'}
];
export const loginLifetime = 5 * 60 * 1000;
export const handoffLifetime = 30 * 1000;
export const tabKey = 'dragos.preview.returnOnce';

export function loginLocation(requestTarget) {
  // Keep old GET links usable, but return only the canonical game destination.
  if(requestTarget==='/games.html' || (typeof requestTarget==='string' && requestTarget.startsWith('/games.html?')))
    requestTarget='/tic-tac-toe.html'+requestTarget.slice('/games.html'.length);
  const queryAt=typeof requestTarget==='string'?requestTarget.indexOf('?'):-1;
  if(queryAt>=0){
    const path=requestTarget.slice(0,queryAt), query=requestTarget.slice(queryAt), r=routes.find(x=>x.path===path);
    const direct=r && readDirectRoom(r.search.slice(6),query,'');
    // Leave any original fragment in place on redirect: the login page must
    // reject a direct invitation combined with a code fragment, not prefer one.
    return direct ? '/login'+r.search+'&'+query.slice(1) : '/login';
  }
  const route = routes.find(r=>r.path===requestTarget);
  return '/login'+(route?.search || '');
}

export function invitation(search, hash) {
  if(typeof search==='string' && search.includes('&')){
    const at=search.indexOf('&'), r=routes.find(x=>x.search===search.slice(0,at));
    const direct=r && readDirectRoom(r.search.slice(6),'?'+search.slice(at+1),hash);
    return direct ? {path:r.path,game:r.game,...direct} : null;
  }
  const route = routes.find(r=>r.search===search);
  if (!route || typeof hash!=='string' || hash.length>64) return null;
  const link = parseJoinHash(hash);
  if (!link?.ok || link.game!==route.game ||
      hash.toLowerCase()!=='#join='+route.game+'.'+link.roomId+'.'+link.code) return null;
  return {path:route.path, game:route.game, roomId:link.roomId, code:link.code};
}

// POST input is untrusted even if it looks like the login page's output.
export function validateReturn(raw) {
  const path=raw?.path==='/games.html' ? '/tic-tac-toe.html' : raw?.path;
  const route=routes.find(r=>r.path===path && r.game===raw?.game);
  if(raw?.kind==='direct'){
    if(!route || !Object.hasOwn(raw,'inviteId') || Object.keys(raw).some(k=>!['path','game','kind','roomId','inviteId'].includes(k)))return null;
    const query=directRoomQuery(route.search.slice(6),raw.roomId,raw.inviteId);
    const fields=query && readDirectRoom(route.search.slice(6),query,'');
    return fields?{path:route.path,game:route.game,...fields}:null;
  }
  if(raw && ('kind' in Object(raw)||'inviteId' in Object(raw)))return null;
  if(!route || !isRoomUuid(raw.roomId) || raw.roomId.length!==36 || !isRoomCode(raw.code)) return null;
  return {path:route.path,game:route.game,roomId:raw.roomId.toLowerCase(),code:raw.code};
}

export function withinLifetime(start,now,ttl) {
  return now>=start && now-start<ttl;
}

export function directDestination(raw){
  const checked=validateReturn(raw);
  if(checked?.kind!=='direct')return null;
  const route=routes.find(r=>r.path===checked.path);
  return checked.path+directRoomQuery(route.search.slice(6),checked.roomId,checked.inviteId);
}
