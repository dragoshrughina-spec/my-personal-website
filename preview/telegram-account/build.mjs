import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve,join,dirname} from 'node:path';
import {build} from 'esbuild';
import {ASSET_PATHS,SOURCE_ASSETS,PREVIEW_ORIGIN,PREVIEW_SUPABASE,SDK_VERSION} from './asset-list.mjs';

const here=fileURLToPath(new URL('.',import.meta.url));
const root=resolve(here,'../..');
const [mode, destination, ...rest]=process.argv.slice(2);
if (!['--synthetic','--hosted-preview'].includes(mode)||!destination||rest.length) throw Error('Usage: node build.mjs --synthetic|--hosted-preview <empty output directory>');
const hosted=mode==='--hosted-preview';
const syntheticKey='sb_publishable_SYNTHETIC_INVALID_42';
const key=hosted?process.env.DSV_PREVIEW_PUBLISHABLE_KEY:syntheticKey;
if (!key||!/^sb_publishable_[A-Za-z0-9_-]{15,200}$/.test(key)||hosted&&key.includes('SYNTHETIC')) throw Error('A reviewed Preview-only sb_publishable_ key is required for hosted build');
const output=resolve(destination);
if (output===root || root.startsWith(output+'/')) throw Error('Do not build over source files');
await mkdir(output,{recursive:true});
if ((await readdir(output)).length) throw Error('Use an empty output directory');
const assets=join(output,'assets');
const read=p=>readFile(join(root,p),'utf8').then(x=>x.replaceAll('\r\n','\n'));
const put=async(p,content)=>{
  const f=join(assets,p);
  await mkdir(dirname(f),{recursive:true});await writeFile(f,content);
};
function once(source,pattern,replacement){
  const found=source.match(pattern);
  if(!found||found.length!==1)throw Error('Expected one reviewed source marker: '+pattern);
  return source.replace(pattern,replacement);
}
const sourceAccount=await read('account.html');
if(/data-telegram-(?:verify-phone|confirm-phone|cancel-phone|phone(?:[-\w]*))|name="telegram[^"]*phone/i.test(sourceAccount))
  throw Error('First account test must use the final phone-free profile; rebuild from reviewed source');
const migration=await readFile(join(root,'supabase/migrations/20261224133649_telegram_link_mvp.sql'));
const migrationSha256=createHash('sha256').update(migration).digest('hex');
let account=once(sourceAccount,/<meta name="referrer" content="strict-origin">/g,'<meta name="referrer" content="no-referrer">');
account=once(account,/<link rel="manifest" href="manifest\.json">\n/g,'');
account=once(account,/<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com">\n/g,'');
account=once(account,/<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin>\n/g,'');
account=once(account,/<link href="https:\/\/fonts\.googleapis\.com\/[^"]+" rel="stylesheet">\n/g,'');
account=once(account,/<script type="module" src="js\/site-settings\.js[^"]*"><\/script>\n/g,'');
account=once(account,/<main class="panel on" id="account">/g,`<main class="panel on" id="account">
<p class="legal-draft"><strong>PREVIEW · только тестовый аккаунт / test account only / cont de test.</strong> Игры, чаты и модерация здесь не включены. Не используй настоящую почту или Telegram до согласования теста.</p>`);
if (account.includes('data-demo-banner')||account.includes('data-hosted-rooms')) throw Error('Test bypass markers are forbidden');
for(const p of SOURCE_ASSETS){
  if(p==='account.html'){await put(p,account);continue;}
  if(p==='js/account.js'){
    // Preserve the original app flow, change only non-local redirect destination.
    const text=once(await read(p),/const returnTo = 'https:\/\/dragosvsegda\.online\/account\.html';/g,
      'const returnTo = '+JSON.stringify(PREVIEW_ORIGIN+'/account.html')+';');
    await put(p,text);continue;
  }
  // Exact source bytes for legal drafts and Telegram/policy modules.
  await put(p,await readFile(join(root,p)));
}
await put('js/preview-supabase.js',`// Exact test project only; this is a public key, never a service key.
export const projectUrl = ${JSON.stringify(PREVIEW_SUPABASE)};
export const publishableKey = ${JSON.stringify(key)};
export function previewFetch(input, init) {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if(url.origin !== projectUrl || url.username || url.password)
    return Promise.reject(new Error('Preview destination denied'));
  return fetch(new Request(request, {redirect:'error',referrerPolicy:'no-referrer',credentials:'omit'}));
}
`);
await put('js/community-session.js',`import {createClient} from './vendor/supabase-preview.mjs';
import {projectUrl,publishableKey,previewFetch} from './preview-supabase.js';
import {isUnsafeTelegramCallback} from './telegram-link.js';
export const client = isUnsafeTelegramCallback() ? null : createClient(projectUrl,publishableKey,{
  auth:{flowType:'pkce',detectSessionInUrl:true,storageKey:'dsv-telegram-preview-auth-v1'},
  global:{fetch:previewFetch},
});
`);
await put('index.html',`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>DRAGOSVSEGDA — account only Preview</title><link rel="stylesheet" href="/css/legal.css"></head><body class="legal-doc"><main><h1>DRAGOSVSEGDA — Preview</h1><p>Здесь проверяется только новый профиль, условия и привязка Telegram. Игры, чаты, посты, друзья и админка не входят в этот пакет. Никаких настоящих данных до согласованного теста.</p><p>Account, policy and Telegram acceptance only. Other sections are intentionally not served.</p><p>Doar profil, condiții și conectare Telegram; celelalte secțiuni nu sunt disponibile.</p><p><a href="/account.html">Профиль / Account / Profil</a></p></main></body></html>`);
const installed=JSON.parse(await readFile(join(here,'node_modules/@supabase/supabase-js/package.json'),'utf8'));
if(installed.version!==SDK_VERSION)throw Error('Incorrect installed SDK version');
const bundled=await build({stdin:{contents:"export {createClient} from '@supabase/supabase-js';",resolveDir:here,sourcefile:'supabase-browser-entry.js'},bundle:true,write:false,platform:'browser',format:'esm',target:'es2022',minify:true,legalComments:'inline',logLevel:'warning',metafile:true});
if(bundled.outputFiles.length!==1||bundled.metafile.outputs[Object.keys(bundled.metafile.outputs)[0]].imports.length)throw Error('SDK bundle is not self-contained');
await put('js/vendor/supabase-preview.mjs',bundled.outputFiles[0].contents);
// Retain license notices for every dependency included in the browser bundle.
const packages=new Set(Object.keys(bundled.metafile.inputs).map(path=>path.match(/node_modules\/(@[^/]+\/[^/]+|[^/]+)/)?.[1]).filter(Boolean));
const notices=[];
for(const pkg of [...packages].sort()){
  const directory=join(here,'node_modules',pkg);
  const files=(await readdir(directory)).filter(x=>/^LICENSE(?:\..*)?$/i.test(x));
  if(!files.length)throw Error('Missing browser dependency license: '+pkg);
  for(const name of files)notices.push(pkg+' / '+name+'\n'+await readFile(join(directory,name),'utf8'));
}
await put('THIRD-PARTY-NOTICES.txt',notices.join('\n\n'));

const manifest={sourceAccountSha256:createHash('sha256').update(sourceAccount).digest('hex'),
  migrationSha256,phoneMode:'not-requested-or-stored',
  mode:hosted?'hosted-preview':'synthetic-invalid-key',workerOrigin:PREVIEW_ORIGIN,projectUrl:PREVIEW_SUPABASE,sdk:SDK_VERSION,assets:{}};
for(const path of ASSET_PATHS) {
  const buf=await readFile(join(assets,path.slice(1)));
  if(/\.(?:m?js|html|css)$/.test(path)&&!path.includes('/legal/')){
    const content=buf.toString();
    if(/iekbkygmbhaogjlewnfk|ndnmdnm-4a4da|firebaseio\.com|firebasedatabase\.app|firebaseapp\.com|https?:\/\/(?:www\.)?dragosvsegda\.online/i.test(content))
      throw Error('Production destination in '+path);
    if(!path.includes('/vendor/')&&/(?:from|import)\s*\(?\s*["']https?:\/\//.test(content))throw Error('External script import in '+path);
  }
  manifest.assets[path]=createHash('sha256').update(buf).digest('hex');
}
await writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
for(const name of ['worker.mjs','asset-list.mjs'])await writeFile(join(output,name),await readFile(join(here,name)));
if(hosted){
  // Deliberately no conventional wrangler.jsonc: operator must explicitly
  // review and select this isolated historical test Worker and approve deploy.
  await writeFile(join(output,'wrangler.preview.example.json'),await readFile(join(here,'wrangler.preview.example.json')));
}
console.log('Account-only Preview artifact built:',Object.keys(manifest.assets).length,'assets; mode',manifest.mode);
