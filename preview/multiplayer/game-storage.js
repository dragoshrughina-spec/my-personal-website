// A tab can survive logout or resume under a different Preview cookie.
const owner='dragos.preview.gameOwner';
export function bindGamesTo(player) {
  try {
    if(player && sessionStorage.getItem(owner)===player) return;
    for(const key of ['dragos.gameRoom.v1.xo','dragos.gameRoom.v1.battleship',
        'dragos.battleship.draft.v1','dragos.friendRoom.active.v1',owner]){
      sessionStorage.removeItem(key);
    }
    if(player) sessionStorage.setItem(owner,player);
  } catch { /* Storage disabled. Login and logout must still work. */ }
}
