import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || 'work/account-preview');
const production = 'iekbkygmbhaogjlewnfk';
const read = path => readFile(join(root, path), 'utf8').then(text => text.replaceAll('\r\n','\n'));
const from = async (path, search, replacement) => {
  const content = await read(path);
  if (!search.test(content)) throw new Error('Preview source changed: ' + path);
  return content.replace(search, replacement);
};

const html = await read('preview/auth/account.html');
const account = await read('preview/auth/account.js');
const session = await read('preview/auth/community-session.js');
const assets = {
  'account.html': html,
  'index.html': await read('preview/setup.html'),
  'css/style.css': await read('css/style.css'),
  'js/account.js': account,
  'js/avatar-picker.js': await read('js/avatar-picker.js'),
  'css/admin.css': await read('css/admin.css'),
  'js/community-session.js': session,
  'js/preview-config.js': await read('preview/config.js'),
  'js/preview-start.js': await read('preview/start.js'),
  '_headers': '/\n  X-Robots-Tag: noindex\n/*\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex\n'
};
// Without a test Firebase configuration the preview still supports Supabase moderators.
const apiKey=process.env.PREVIEW_FIREBASE_WEB_KEY || '';
const previewFirebase=JSON.parse(await read('preview/firebase.json'));
const projectId=process.env.PREVIEW_FIREBASE_PROJECT || (apiKey ? previewFirebase.projectId : '');
const ownerId=process.env.PREVIEW_FIREBASE_OWNER_UID || (apiKey ? previewFirebase.ownerUid : '');
if (projectId && (projectId !== previewFirebase.projectId || ownerId !== previewFirebase.ownerUid)) throw Error('Invalid preview identity');
if ([projectId,apiKey,ownerId].some(Boolean) && ![projectId,apiKey,ownerId].every(Boolean)) throw Error('Incomplete preview Firebase configuration');
if(projectId && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw Error('Invalid Firebase project');
for(const name of ['js/legal-ui.js','css/legal.css']) assets[name]=await read(name);
for(const lang of ['ru','en','ro']) {
  const name='legal/'+lang+'.html';
  assets[name]=(await read(name)).replace(/<a href="\.\.\/links\.html">([^<]+)<\/a>/g,'$1').replaceAll('dragosvsegda.online','DRAGOSVSEGDA').replaceAll('Cloudinary', {ru:'Медиа-хостинг',en:'Media hosting',ro:'Găzduirea media'}[lang]); // No production host or contact page in the test harness.
}
const installOwner=projectId
  ? 'const auth=getAuth(initializeApp('+JSON.stringify({projectId,apiKey,authDomain:projectId+'.firebaseapp.com'})+",'cms'));"
  : 'const auth=null;';
let admin=await from('js/community-admin.js',/^const auth = getAuth\(initializeApp\(.*\nconst ownerId = .*;\r?$/m,
  installOwner+'\nconst ownerId='+JSON.stringify(ownerId)+';');
admin=admin.replace('const actor = auth.currentUser;', 'const actor = auth?.currentUser;').replace('onAuthStateChanged(auth, account =>','if(auth) onAuthStateChanged(auth, account =>');
if (!projectId) admin+="\nlogin.hidden=true; login.inert=true; login.querySelector('button').disabled=true;\n";
assets['js/community-admin.js']=admin;
assets['js/community-api.js']=await from('js/community-api.js',/https:\/\/iekbkygmbhaogjlewnfk\.supabase\.co/, 'https://udsvbdusippbtoppkteq.supabase.co');
assets['js/admin-transport.js']=await read('js/admin-transport.js');
assets['community-admin.html']=(await read('admin.html'))
  .replace(/^<link rel="(?:icon|apple-touch-icon|manifest)".*\n/gm, '')
  .replace(/<p><a href="posts.html">.*?<\/a><\/p>/, '')
  .replace(/<script[^>]*js\/admin-site\.js[^>]*><\/script>\n/, '')
  .replace(/<!-- site editors -->[\s\S]*?<!-- end site editors -->/, '')
  .replace(/<button[^>]*id="logout"[^>]*>[^<]*<\/button>/, '')
  .replace(/<button[^>]*data-admin-view="(?:appearance|links|posts)"[^>]*>[^<]*<\/button>\n?/g, '');

const friendsSource = await read('friends.html');
if (!/<script type="module">[\s\S]*?\.\/js\/friends-ui\.js/.test(friendsSource)) {
  throw new Error('Preview source changed: friends.html inline module');
}
assets['friends.html'] = friendsSource
  .replace(/^.*id="battleshipInvites".*\n/m, line => process.argv.slice(3).includes('--rooms-check') ? line : '')
  .replace(/^<link rel="(?:icon|apple-touch-icon|manifest)".*\n/gm, '')
  .replace(/<nav [^>]*>[\s\S]*?<\/nav>/, '<nav><a href="index.html">Настройка Preview</a></nav>')
  .replace(/^<script .*src="js\/(?:site-settings|account-indicator)\.js.*\n/gm, '')
  .replace('<a class="account-entry" href="account.html">Войти</a>', '<a href="account.html">Аккаунт</a>')
  .replace(
    /(<script type="module">\n)([\s\S]*?)(<\/script>)/,
    (_, openTag, body, closeTag) =>
      openTag +
      '  import { projectUrl } from "./js/preview-config.js";\n' +
      '  if (!projectUrl) {\n' +
      '    const banner = document.getElementById("friendsGlobalBanner");\n' +
      '    if (banner) banner.dataset.state = "setup";\n' +
      '    document.getElementById("friendsGlobalTitle").textContent = "Подключи тестовый Supabase";\n' +
      '    document.getElementById("friendsGlobalText").textContent = "Сначала укажи тестовый проект Supabase на странице настройки Preview.";\n' +
      '    const link = document.getElementById("friendsAccountLink");\n' +
      '    link.href = "./";\n' +
      '    link.textContent = "Подключить тестовый Supabase";\n' +
      '    link.hidden = false;\n' +
      '    for (const id of ["friendsRefresh", "userSearchInput", "userSearchSubmit", "inviteFriendSelect", "inviteGameSelect", "quickGameInviteSubmit"]) {\n' +
      '      const control = document.getElementById(id);\n' +
      '      if (control) control.disabled = true;\n' +
      '    }\n' +
      '    for (const id of ["friendsListStatus", "incomingRequestsStatus", "outgoingRequestsStatus", "gameInvitesStatus", "userSearchStatus"]) {\n' +
      '      const status = document.getElementById(id);\n' +
      '      if (status) status.textContent = "Сначала настрой тестовый Supabase.";\n' +
      '    }\n' +
      '  } else {\n' +
      body +
      '  }\n' +
      closeTag
  );
assets['account.html'] = html.replace('</header>', ' <a href="friends.html">Друзья</a></header>');
for (const style of ['friends','friend-room','design-tokens-v4','navigation-v4','public-v4']) {
  assets['css/'+style+'.css'] = await read('css/'+style+'.css');
}
for (const file of ['auth-invite-return','social-locale','social-ui-copy','friend-record','friend-blocks','my-statistics','pixel-admin','pixel-palette','telegram-link','admin-telegram']) {
  assets['js/'+file+'.js'] = await read('js/'+file+'.js');
}
assets['js/friend-session.js'] = await read('js/friend-session.js');
assets['js/friend-notifications.js'] = await read('js/friend-notifications.js');
assets['js/friend-room.js'] = await read('js/friend-room.js');
assets['js/friends-api.js'] = await read('js/friends-api.js');
// The isolated Preview has no Firebase games page. Keep the game ID, omit the link.
assets['js/friends-ui.js'] = process.argv.slice(3).includes('--rooms-check') ? await read('js/friends-ui.js') : await from('js/friends-ui.js', /href: 'tic-tac-toe\.html'/, "href: ''");
// Explicit build-time opt-in, not URL/localStorage flags on the public site.
if (process.argv.includes('--rooms-check')) {
  const {addHostedRoomGames}=await import('./rooms/game-assets.mjs');
  await addHostedRoomGames(assets,read);
  assets['rooms-check.html']=await read('preview/rooms/check.html');
  assets['js/rooms-hosted-check.js']=await read('preview/rooms/check.js');
  assets['account.html']=assets['account.html'].replace('</header>',' <a href="rooms-check.html">Тест комнат</a></header>');
}
if (process.argv.slice(3).includes('--chess-check')) {
  const {addChessAssets}=await import('./chess-hosted-assets.mjs');
  await addChessAssets(assets,read);
}
if (process.argv.slice(3).some(flag=>['--rooms-check','--chess-check'].includes(flag))) {
  for(const p of ['css/game-focus.css','js/game-focus.js'])assets[p]=await read(p);
  const {attachGuestEntry}=await import('./rooms/game-assets.mjs');await attachGuestEntry(assets,read);
}
// The scoped room QA package does not ship Pixel Battle or the button.
// Keep the full five-card catalog in the website, demo and multiplayer build.
if (assets['games.html']) {
  assets['games.html'] = assets['games.html'].replace(/<section class="game-card">[\s\S]*?<\/section>/g, card => {
    const target = card.match(/<a href="([a-z-]+\.html)"/)?.[1];
    if (!target) throw Error('Review catalog card');
    return Object.hasOwn(assets,target) ? card : '';
  });
}
for (const [path, content] of Object.entries(assets)) {
  if ((path !== 'js/preview-config.js' && content.includes(production))
      || /https?:\/\/(?:[\w.-]+\.)?(?:firebaseio\.com|firebasedatabase\.app|cloudinary\.com|dragosvsegda\.online)\b/i.test(content)) {
    throw new Error('Production address in preview: ' + path);
  }
}
await mkdir(output, { recursive: true });
if ((await readdir(output)).length) {
  throw new Error('Use an empty preview output directory.');
}
await mkdir(join(output, 'js'));
if (assets['js/vendor/chess-1.4.0.mjs']) await mkdir(join(output,'js/vendor'));
if(assets['games/tic-tac-toe-online.js']) await mkdir(join(output,'games'));
await mkdir(join(output, 'css'));
await mkdir(join(output, 'legal'));
await Promise.all(Object.entries(assets).map(([path, content]) => writeFile(join(output, path), content)));
