import {isRoomUuid,parseJoinHash} from './friend-session.js';
import {localizeNavigation} from './social-locale.js';

// Bookmarks from the combined catalog/board. Never forward arbitrary query
// strings, credentials or ambiguous room + invitation fragments.
export function legacyXO(search,hash){
  const page='tic-tac-toe.html';
  if(!search && hash==='#game')return page;
  if(hash.startsWith('#join=') && (!search || search==='?from=games')){
    const link=parseJoinHash(hash);
    if(link?.ok && link.game==='xo' && hash.toLowerCase()==='#join=xo.'+link.roomId+'.'+link.code)
      return page+hash;
  }
  if(!search || (hash && hash!=='#game'))return null;
  const match=/^\?room=([\da-f-]{36})(?:&invite=([\da-f-]{36}))?$/i.exec(search);
  if(!match || !isRoomUuid(match[1]) || (match[2] && !isRoomUuid(match[2])))return null;
  return page+search.toLowerCase();
}

if(typeof document!=='undefined'){
  const forward=()=>{
    const next=legacyXO(location.search,location.hash);
    if(next)location.replace(next);
  };
  forward();
  window.addEventListener('hashchange',forward);
  localizeNavigation(document);
  if(document.documentElement.lang==='en'){
    document.title='Games · DRAGOSVSEGDA';
    for(const el of document.querySelectorAll('[data-en]'))el.textContent=el.dataset.en;
  }
}
