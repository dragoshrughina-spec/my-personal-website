// The real game DOM/engines pointed only at the explicitly configured Preview.
// The public pages and their guest Firebase adapter are not modified.
export async function addHostedRoomGames(assets,read){
  const html=async path=>(await read(path)).replace(/^<script [^>]*src="js\/(site-settings|account-indicator)\.js[^>]*><\/script>\n?/gm,'')
    .replace(/^<link [^>]*(?:fonts\.google|favicon|apple-touch-icon|manifest\.json)[^>]*>\n?/gm,'');
  for(const p of ['games.html','tic-tac-toe.html','battleship.html'])assets[p]=(await html(p)).replace('<body ','<body data-hosted-rooms="opt-in" ');
  for(const p of ['js/policy-state.js','js/policy-game-entry.js','js/game-catalog.js','css/bot-game.css','css/battleship.css','css/game-center.css','js/battleship.js','js/battleship-engine.js','js/realtime.js','games/tic-tac-toe.js','games/tic-tac-toe-local.js','games/bot-engine.js'])assets[p]=await read(p);
  const xo=(await read('games/tic-tac-toe-online.js')).replace(/^async function connect\(\).*$/m,"async function connect(){throw Error('Firebase disabled on isolated hosted Preview');}");
  if(!xo.includes('Firebase disabled on isolated hosted Preview') || /https?:|firebaseapp|firebasedatabase/i.test(xo))throw Error('Review X/O isolation');
  assets['games/tic-tac-toe-online.js']=xo;
  const session=assets['js/friend-session.js'];
  if(!session.includes("doc?.body?.dataset.roomPreview === 'local'"))throw Error('Review X/O gate');
  assets['js/friend-session.js']=session.replace("doc?.body?.dataset.roomPreview === 'local'","doc?.body?.dataset.roomPreview === 'local' || doc?.body?.dataset.hostedRooms === 'opt-in'");
  assets['js/battleship-network.js']=(await read('js/battleship-network.js')).replace("roomAdmission:'legacy'","roomAdmission:'game_room'");
  assets['js/community-session.js']+="\nif(client)client.roomAdmission='game_room';\n";

}
export async function attachGuestEntry(assets,read){
  assets['js/hosted-guest-entry.js']=await read('preview/rooms/guest-entry.js');
  for(const p of ['games/tic-tac-toe-online.js','js/battleship.js','js/friends-ui.js','js/native-chess.js']){
    if(p==='js/friends-ui.js' && !assets['tic-tac-toe.html'])continue;
    if(assets[p])assets[p]='import '+JSON.stringify(p.startsWith('games/')?'../js/hosted-guest-entry.js':'./hosted-guest-entry.js')+';\n'+assets[p];
  }
}
