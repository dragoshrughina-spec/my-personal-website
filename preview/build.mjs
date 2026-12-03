import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] || 'work/account-preview');
const production = 'iekbkygmbhaogjlewnfk';
const read = path => readFile(join(root, path), 'utf8');
const from = async (path, search, replacement) => {
  const content = await read(path);
  if (!search.test(content)) throw new Error('Preview source changed: ' + path);
  return content.replace(search, replacement);
};

let html = await from('account.html', /<header class="site-navigation">[\s\S]*?<\/header>/,
  '<header><p>Тестовый аккаунт DRAGOSVSEGDA</p></header>');
html = html.replace(/^.*src="js\/site-settings\.js[^"]*".*\r?\n/m, '')
  .replace(/<script type="module" src="js\/account\.js[^"]*"><\/script>/,
    '<script type="module" src="js/preview-start.js"></script>');
if (html.includes('site-settings') || !html.includes('js/preview-start.js')) throw new Error('Preview page entry was not isolated.');
const account = await from('js/account.js', /const returnTo = '[^']+';/,
  "const returnTo = new URL('account.html', location.href).href;");
const sharedSession = await from('js/community-session.js',
  /import \{ supabasePublishableKey \} from '[^']+';\s+export const client = createClient\('[^']+', supabasePublishableKey,/,
  "import { projectUrl, publishableKey } from './preview-config.js';\n\nexport const client = createClient(projectUrl, publishableKey,");
// Only the account page is shipped. It owns callback handling on every URL alias.
const session = sharedSession.replace(/detectSessionInUrl: [^\r\n]+/, 'detectSessionInUrl: false');
if (!session.includes('detectSessionInUrl: false')) throw new Error('Preview must own the Auth callback.');
if (!session.includes('supabase-js@2.117.2')) throw new Error('Expected verified SDK version.');

const assets = {
  'account.html': html,
  'index.html': await read('preview/setup.html'),
  'css/style.css': await read('css/style.css'),
  'js/account.js': account,
  'js/community-session.js': session,
  'js/preview-config.js': await read('preview/config.js'),
  'js/preview-start.js': await read('preview/start.js'),
  '_headers': '/\n  X-Robots-Tag: noindex\n/*\n  Referrer-Policy: no-referrer\n  X-Robots-Tag: noindex\n'
};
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
await mkdir(join(output, 'css'));
await Promise.all(Object.entries(assets).map(([path, content]) => writeFile(join(output, path), content)));
