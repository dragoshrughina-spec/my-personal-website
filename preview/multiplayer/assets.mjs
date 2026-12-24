import { execFile } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { policy as offline } from '../demo/policy.mjs';

// The offline builder provides the vetted allowlist and strips cloud endpoints.
// Serve just the connected screens and replace every offline data adapter.
export const policy = offline.replace("connect-src 'none'","connect-src 'self'");
export const pagePolicy=(name,live)=>live && name==='pixel.html'
  ? policy.replace("connect-src 'self'","connect-src 'self' https://main.realtime.ably.net") : policy;
const pages=['friends','chats','pixel','button','games','chess','tic-tac-toe','battleship','account'];
const navigation=pages.slice(0,-3).map((page,i)=>'<a href="'+page+'.html" data-en="'+['Friends','Chats','Pixel Battle','Button','Games','Chess'][i]+'">'+['Друзья','Чаты','Pixel Battle','Кнопка','Сыграть','Шахматы'][i]+'</a>').join('');
const login=`<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>DRAGOSVSEGDA · Multiplayer Preview</title>
<style>body{font:1rem/1.6 system-ui;background:#f7f3ff;color:#231335}main{max-width:28rem;margin:10vh auto;padding:1rem}input,button{display:block;font:inherit;max-width:100%;box-sizing:border-box;padding:.65rem 1rem;border-radius:1rem;margin:.5rem 0}input{width:100%}button{background:#c9b8ff;color:inherit}</style></head>
<body><main><h1>Multiplayer Preview</h1><p>Только тестовые данные. Не вводи личный пароль.<br>Test data only. Never enter your password.</p>
<form method="post" autocomplete="off"><label>Одноразовый код / One-time code
<input name="code" type="password" autocomplete="off" maxlength="64" required></label>
<button>Войти / Sign in</button></form><p role="status"></p></main><script src="/login.js" type="module"></script></body></html>`;

export async function assets(live=false) {
  // Only the game may open a provider stream.
  const path = await mkdtemp(join(tmpdir(),'dragos-preview-static-'));
  const cache = new Map();
  try {
    await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../demo-build.mjs',import.meta.url)),path],{windowsHide:true});
    const files=JSON.parse(await readFile(join(path,'.demo-files.json'),'utf8'));
    for (const name of ['js/native-chess.js','js/vendor/chess-1.4.0.mjs','js/vendor/chess-LICENSE.txt','js/chess.js']) {
      cache.set('/'+name,await readFile(join(path,name)));
    }
    cache.set('/js/chess-transport.js', "import { request } from './community-session.js';export const send=(body,signal)=>request('chess',body,signal);");
    for (const name of files) {
      if (/^legal\/(?:ru|en|ro)\.html$/.test(name)) {
        const html=(await readFile(join(path,name),'utf8')).replaceAll('../index.html','../friends.html').replace(/<a href="\.\.\/links\.html">([^<]+)<\/a>/g,'$1');
        cache.set('/'+name,html); continue;
      }
      if (!/^(?:(?:js|css|games)\/)?[\w-]+\.(?:js|css|html|ico|png|json)$/.test(name)) continue;
      const url='/'+name;
      if (name.endsWith('.html')) {
        if (!pages.includes(name.slice(0,-5))) continue;
        const security=pagePolicy(name,live);
        const html=(await readFile(join(path,name),'utf8'))
          .replace(offline,security)
          .replace(/<script[^>]*js\/offline\.js[^>]*><\/script>/g,'')
          .replace(/<div data-demo-banner[^>]*>.*?<\/div>/,
            '<div data-demo-banner id="demo" role="status" data-en="Multiplayer Preview · Test data">Multiplayer Preview · Тестовые данные</div>')
          .replace(/(<nav class="dsv-nav-links"[^>]*>)[\s\S]*?<\/nav>/,'$1'+navigation+'</nav>')
          // Keep the game center cards for games served by this harness.
          .replace('<script type="module" src="games/tic-tac-toe.js"></script>',
            '$&<script type="module" src="games/tic-tac-toe-online.js"></script>')
          .replace('<body ', '<body data-room-preview="local" ');
        if (!html.includes('Multiplayer Preview') || !html.includes(security) || html.includes('js/offline.js')) throw Error('Wrong preview page: '+name);
        cache.set(url,name==='pixel.html'?html.replaceAll('Multiplayer Preview ·',live?'Preview · Ably ·':'Preview · Local SSE ·'):html);
      } else if (name==='js/chats.js') {
        const chats=await readFile(join(path,name),'utf8');
        cache.set(url,chats+'\nsetInterval(() => { if (!document.hidden && identity) void loadMessages(); }, 15000);\n');
      } else if (!name.startsWith('js/') || /^js\/(?:legal-ui|policy-state|account-policy|policy-game-entry|telegram-callback-scrub|telegram-link|account-telegram|account|auth-invite-return|my-statistics|avatar-picker|username-availability|account-indicator|social-locale|social-ui-copy|friend[\w-]*|button-game|battleship(?:-engine)?|game-revision|game-focus|game-catalog|pixel[\w-]*|chat-identity|tabs)\.js$/.test(name)) {
        cache.set(url,await readFile(join(path,name)));
      }
    }
  } finally { await rm(path,{recursive:true,force:true}); }
  if (pages.some(p=>!cache.has('/'+p+'.html'))) throw Error('Missing multiplayer preview page');
  for(const module of ['pixel','pixel-delta','game-revision','game-catalog']) {
    if(!cache.has('/js/'+module+'.js')) throw Error('Missing multiplayer module: '+module);
  }
  // The public guest adapter stays outside the local asset set. Fail closed
  // if its boundary changes, even though Preview CSP also forbids remote scripts.
  const online=(await readFile(new URL('../../games/tic-tac-toe-online.js',import.meta.url),'utf8'))
    .replace(/^async function connect\(\).*$/m, "async function connect(){throw Error('Preview only');}");
  if(!online.includes("throw Error('Preview only')") || /https?:|firebaseapp|firebasedatabase/i.test(online))
    throw Error('Review X/O adapter isolation');
  cache.set('/games/tic-tac-toe-online.js',online);
  cache.set('/js/battleship-network.js',await readFile(new URL('./battleship-network.js',import.meta.url)));
  cache.set('/js/pixel-network.js',await readFile(new URL('./pixel-network.js',import.meta.url)));
  cache.set('/js/realtime.js',await readFile(new URL('../../js/realtime.js',import.meta.url)));
  cache.set('/js/game-storage.js',await readFile(new URL('./game-storage.js',import.meta.url)));
  cache.set('/js/join-return.js',await readFile(new URL('./join-return.js',import.meta.url)));
  cache.set('/login',login);
  cache.set('/login.js',await readFile(new URL('./login.js',import.meta.url)));
  cache.set('/js/community-session.js',await readFile(new URL('./client.js',import.meta.url)));
  cache.set('/js/data.js',`import {request} from './community-session.js';
export function chatRequest(room,body){return request('chat',{room,body});}`);
  return cache;
}
