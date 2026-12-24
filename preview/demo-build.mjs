import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { policy } from './demo/policy.mjs';

const source = fileURLToPath(new URL('../',import.meta.url));
const out = resolve(process.argv[2] || join(tmpdir(),'dragos-v42-demo'));
const read = async p => (await readFile(join(source,p),'utf8')).replaceAll('\r\n','\n');
const files = new Map();
const pages=['index','account','friends','chats','posts','games','tic-tac-toe','button','pixel','chess','battleship','links'];
for(const page of pages) {
  const html=(await read(page+'.html'))
    .replace(/<link\b[^>]*https?:[^>]*>/g,'')
    .replace(/<a\b([^>]*)href="https?:[^"]+"[^>]*>/g,'<a$1href="#demo" data-demo-link>')
    .replace(/<script[^>]+src="(?:js\/site-settings|games\/tic-tac-toe-online)\.js[^"]*"[^>]*><\/script>/g,'')
    .replace('<head>', '<head>\n<meta http-equiv="Content-Security-Policy" content="'+policy+'">\n<meta name="robots" content="noindex">')
    .replace('</head>', '<link rel="stylesheet" href="css/demo.css">\n<script type="module" src="js/offline.js"></script>\n</head>')
    .replace(/<body[^>]*>/,'$&\n<div data-demo-banner id="demo" role="status" data-en="Local demo · sample data · nothing is sent to the server">Локальное демо · тестовые данные · без отправки на сервер</div>')
    .replace('Войти через Google','Войти в демо')
    .replace(/<script type="module">([\s\S]*?)<\/script>/g,(_,body)=>{
      if(page!=='friends'|| !body.includes('./js/friends-api.js')) throw Error('Review inline scripts before demo build');
      files.set('js/friends-start.js',body.replaceAll('./js/','./'));
      return '<script type="module" src="js/friends-start.js"></script>';
    });
  if (!html.includes('data-demo-banner') || !html.includes(policy)) throw Error('Missing demo markers on '+page);
  files.set(page+'.html',html);
}
for (const lang of ['ru','en','ro']) {
  const name='legal/'+lang+'.html';
  // Offline copies do not navigate to or load external services.
  const html=(await read(name)).replace(/<a href="https:[^"]+">([^<]+)<\/a>/g,'$1').replaceAll('dragosvsegda.online','DRAGOSVSEGDA').replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="'+policy+'">').replace('<main>','<main><div id="demo" data-demo-banner>Local preview · Test data</div>');
  files.set(name,html);
}
for(const file of ['legal','game-focus','style','bot-game','button-game','pixel','chess','battleship','friends','friend-room','chat-thread','game-center','design-tokens-v4','navigation-v4','home-v4','links-v4','public-v4']) {
  files.set('css/'+file+'.css',await read('css/'+file+'.css'));
}
for(const file of ['legal-ui','policy-state','account-policy','policy-game-entry','telegram-callback-scrub','telegram-link','account-telegram','game-catalog','game-focus','account-indicator','auth-invite-return','social-locale','social-ui-copy','friend-record','friend-blocks','friend-session','friends-api','friends-ui','friend-room','friend-notifications','button-game','battleship','battleship-engine','pixel','game-revision','pixel-delta','pixel-palette','tabs','username-availability','my-statistics','avatar-picker']) {
  files.set('js/'+file+'.js',await read('js/'+file+'.js'));
}
// Keep only the local profile form. No third-party URLs, credentials or network code.
const chess=await read('js/chess.js');
const begin=chess.indexOf("import { socialText as t } from './social-locale.js'");
if(begin<0 || !chess.includes('const offline = !!document.querySelector')) throw Error('Review offline chess boundary');
files.set('js/chess.js',"const cache = new Map();\nconst playLinks = null;\n"+chess.slice(begin));
files.set('js/native-chess.js',await read('js/native-chess.js'));
files.set('js/chess-transport.js','export const send=null;');
files.set('js/vendor/chess-LICENSE.txt',await read('js/vendor/chess-LICENSE.txt'));
// Upstream URL comments are not runtime requests. Strip only those comments in this offline build.
files.set('js/vendor/chess-1.4.0.mjs',(await read('js/vendor/chess-1.4.0.mjs')).split('\n').filter(line=>!/^\s*(?:\/\/|\*)[^\n]*https?:\/\//.test(line)).join('\n'));
files.set('games/bot-engine.js',await read('games/bot-engine.js'));
files.set('games/tic-tac-toe-local.js',await read('games/tic-tac-toe-local.js'));
files.set('games/tic-tac-toe.js',await read('games/tic-tac-toe.js'));
files.set('js/account.js',(await read('js/account.js')).replace(/const returnTo = '[^']+';/,"const returnTo = 'account.html';"));
files.set('js/posts.js',(await read('js/posts.js')).replace(/\.\/posts-api\.js[^']*/,'./data.js'));
files.set('js/post-comments.js',(await read('js/post-comments.js')).replace('./community-api.js','./data.js'));
files.set('js/battleship-network.js',"export const client=null, openStream=null;");
files.set('js/pixel-network.js',"export {client} from './community-session.js'; export const openStream=null;");
files.set('js/chat-identity.js',await read('js/chat-identity.js'));
files.set('js/chats.js',(await read('js/chats.js'))
  .replace(/^[\s\S]*?import \{ watchChatIdentity \}/, `import { chatRequest } from './data.js';
import { client } from './community-session.js';
const subscribeOwner = fn => fn(null), ownerId = 'no-owner';
import { watchChatIdentity }`)
  .replace(/async function chatRequest[\s\S]*?function createMessage/,'function createMessage')
  .replace(/^setInterval.*$/m,''));
for (const file of ['community-session.js','demo-pixel.js','offline.js','data.js']) files.set('js/'+file,await read('preview/demo/'+file));
files.set('css/demo.css',await read('preview/demo/demo.css'));
files.set('manifest.json',await read('manifest.json'));
for(const file of ['favicon.ico','favicon.png','apple-touch-icon.png','icon-192.png','icon-512.png']){
  files.set(file,await readFile(join(source,file)));
}
for(const [path,text] of files){
  if(typeof text!=='string') continue;
  if(/https?:\/\/|dragosvsegda\.online|firebaseapp|firebasedatabase|supabase\.co|cloudinary\.com|AIza[\w-]{30}|sb_(?:publishable|secret)_|BEGIN .*PRIVATE KEY|(?:fetch|WebSocket|XMLHttpRequest)\s*\(/i.test(text)) throw Error('Unexpected network or configuration marker: '+path);
  if(!path.endsWith('.html')) continue;
  for (const [,url] of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if(!url.startsWith('#') && !files.has(posix.join(posix.dirname(path),url.split(/[?#]/)[0]))) throw Error('Missing local demo reference in '+path);
  }
}
await mkdir(out,{recursive:true});
if ((await readdir(out)).length) throw Error('Choose an empty demo directory.');
for (const [name,data] of files) {
  const dest=join(out,name);
  await mkdir(dirname(dest),{recursive:true});
  await writeFile(dest,data,{flag:'wx'});
}
await writeFile(join(out,'.demo-files.json'),JSON.stringify([...files.keys()]),{flag:'wx'});
console.log('Offline demo built:',out,files.size,'files');
