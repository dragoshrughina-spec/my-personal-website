// Shared by the Preview server and login page. Never accept a URL as a destination.
import {isRoomCode,isRoomUuid,parseJoinHash} from '../../js/friend-session.js';

const routes = [
  {path:'/chess.html', search:'?from=chess', game:'chess'},
  {path:'/friends.html', search:'?from=friends', game:'xo'},
  {path:'/games.html', search:'?from=games', game:'xo'},
  {path:'/battleship.html', search:'?from=battleship', game:'battleship'}
];
export const loginLifetime = 5 * 60 * 1000;
export const handoffLifetime = 30 * 1000;
export const tabKey = 'dragos.preview.returnOnce';

export function loginLocation(requestTarget) {
  const route = routes.find(r=>r.path===requestTarget);
  return '/login'+(route?.search || '');
}

export function invitation(search, hash) {
  const route = routes.find(r=>r.search===search);
  if (!route || typeof hash!=='string' || hash.length>64) return null;
  const link = parseJoinHash(hash);
  if (!link?.ok || link.game!==route.game ||
      hash.toLowerCase()!=='#join='+route.game+'.'+link.roomId+'.'+link.code) return null;
  return {path:route.path, game:route.game, roomId:link.roomId, code:link.code};
}

// POST input is untrusted even if it looks like the login page's output.
export function validateReturn(raw) {
  const route=routes.find(r=>r.path===raw?.path && r.game===raw?.game);
  if(!route || !isRoomUuid(raw.roomId) || raw.roomId.length!==36 || !isRoomCode(raw.code)) return null;
  return {path:route.path,game:route.game,roomId:raw.roomId.toLowerCase(),code:raw.code};
}

export function withinLifetime(start,now,ttl) {
  return now>=start && now-start<ttl;
}
