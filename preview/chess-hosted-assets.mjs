// Only used by the dedicated Preview builder. Project configuration already
// rejects every project except the named Preview and accepts publishable keys only.
export async function addChessAssets(assets,read){
  for(const path of ['js/policy-state.js','js/policy-game-entry.js','css/chess.css','css/game-center.css','js/chess.js','js/native-chess.js',
    'js/chess-hosted-transport.js','js/vendor/chess-1.4.0.mjs'])assets[path]=await read(path);
  assets['chess.html']=(await read('chess.html')).replace('<body ','<body data-hosted-rooms="opt-in" ').replace(/^<script [^>]*src="js\/(site-settings|account-indicator)\.js[^>]*><\/script>\n?/gm,'')
    .replace(/^<link [^>]*(?:fonts\.google|favicon|apple-touch-icon|manifest\.json)[^>]*>\n?/gm,'');
  assets['js/community-session.js']+="\nif(client){client.nativeChess=true;client.chessAdmission='chess_room';}\n";
  assets['js/chess-transport.js']=`import {client} from './community-session.js';
import {projectUrl,publishableKey} from './preview-config.js';
import {createHostedChessTransport} from './chess-hosted-transport.js';
const edge=async(body,signal)=>{
  const session=(await client.auth.getSession()).data.session;
  signal.throwIfAborted();if(!session)throw Object.assign(Error('Sign in'),{status:401});
  const response=await fetch(projectUrl+'/functions/v1/site-posts?mode=chess-match',{method:'POST',
    credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal,
    headers:{Authorization:'Bearer '+session.access_token,apikey:publishableKey,'Content-Type':'application/json'},
    body:JSON.stringify(body)});
  const json=await response.json();
  if(!response.ok||!json.data)throw Object.assign(Error('Room unavailable'),{status:response.status});
  return json.data;
};
export const send=createHostedChessTransport(client,edge);\n`;
  // The setup template closes <main> but uses an implicit HTML body.
  if(assets['index.html']) {
    if(!assets['index.html'].includes('</main>'))throw Error('Preview setup entry changed');
    assets['index.html']=assets['index.html'].replace('</main>','<p><a href="chess.html">Шахматы · Preview</a></p></main>');
  }
}
