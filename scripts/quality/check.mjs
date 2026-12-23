import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { spawnSync } from 'node:child_process';

const ignored = new Set(['.git','node_modules','dist','build','coverage','work','tmp','.stage3-release','.playwright-mcp','.cache']);
function discover(dir = '.') {
  return readdirSync(dir, {withFileTypes:true}).flatMap(entry => {
    const path = posix.join(dir, entry.name);
    if (entry.isDirectory()) return ignored.has(entry.name) ? [] : discover(path);
    if (entry.isSymbolicLink()) throw Error('Unsupported symlink: ' + path);
    return [path];
  });
}

const files = new Set(discover());
const scripts = [...files].filter(file => /\.[cm]?js$/i.test(file));
const pages = [...files].filter(file => /\.html?$/i.test(file));
function fail(file, reason) {
  console.error(file + ': ' + reason);
  process.exitCode = 1;
}
if (!scripts.length || !pages.length) fail('.', 'Missing JS or HTML input');
for (const file of scripts) {
  const result = spawnSync(process.execPath, ['--check', file], {encoding:'utf8'});
  if (result.status !== 0) fail(file, result.error?.code || 'syntax error');
}

let references = 0;
for (const page of pages) {
  const html = readFileSync(page, 'utf8').replace(/<!--[\s\S]*?-->/g,'')
    .replace(/(<(?:script|style)\b[^>]*>)[\s\S]*?<\/(?:script|style)>/gi,'$1');
  if (!/^\s*<!doctype\s+html\s*>/i.test(html) || !/<html\s[^>]*\blang\s*=\s*["']?[a-z]+/i.test(html)
      || !/<title\b[^>]*>\s*[^<\s][^<]*<\/title>/i.test(html) || !/<(?:body|main)\b/i.test(html))
    fail(page,'Check doctype, html lang, title and body/main');
  let viewport = false;
  for (const [, tag, attrs] of html.matchAll(/<([a-z][\w-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    const fields = {};
    for (const [, key, double, single, bare] of attrs.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
      fields[key.toLowerCase()] = double ?? single ?? bare;
    if (tag.toLowerCase()==='meta' && fields.name?.toLowerCase()==='viewport'
        && /width\s*=\s*device-width/i.test(fields.content)) viewport = true;
    const urls = [fields.href, fields.src, fields.poster];
    if (tag.toLowerCase()==='object') urls.push(fields.data);
    if (fields.srcset && !/data:/i.test(fields.srcset))
      urls.push(...fields.srcset.split(',').map(item => item.trim().split(/\s/)[0]));
    for (const url of urls) {
      if (!url || /^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(url.trim())) continue;
      references++;
      try {
        const path = decodeURIComponent(url.trim().split(/[?#]/)[0]);
        const base = ['preview/setup.html','preview/auth/account.html','preview/rooms/check.html'].includes(page) ? '.' : posix.dirname(page);
        const target = posix.normalize(path.startsWith('/') ? path.slice(1) : posix.join(base,path));
        if (page === 'preview/setup.html' && target === 'js/preview-config.js' && files.has('preview/config.js')) continue;
        if (page === 'preview/rooms/check.html' && target === 'js/rooms-hosted-check.js' && files.has('preview/rooms/check.js')) continue;
        if (page === 'preview/auth/account.html' && target === 'js/preview-start.js' && files.has('preview/start.js')) continue;
        if (!files.has(target) && !files.has(posix.join(target,'index.html')))
          fail(page,'missing ' + target);
      } catch { fail(page,'invalid URL encoding'); }
    }
  }
  if (!viewport) fail(page,'Missing mobile viewport');
}
console.log('Checked JS, HTML and local references:', scripts.length, pages.length, references);
