import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { policy } from './demo/policy.mjs';

const root=await realpath(resolve(process.argv[2] || join(tmpdir(),'dragos-v42-demo')));
const port=Number(process.argv[3] || 8794);
const types={'.mjs':'text/javascript; charset=utf-8','.txt':'text/plain; charset=utf-8','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.ico':'image/x-icon','.png':'image/png','.json':'application/manifest+json'};
const cache=new Map();
for(const name of JSON.parse(await readFile(join(root,'.demo-files.json'),'utf8'))){
  const path=join(root,name);
  const type=types[extname(name)];
  const chessAsset=['js/vendor/chess-1.4.0.mjs','js/vendor/chess-LICENSE.txt'].includes(name);
  const legalAsset=/^legal\/(?:ru|en|ro)\.html$/.test(name);
  if((!chessAsset&&!legalAsset&&!/^(?:(?:js|css|games)\/)?[\w-]+\.\w+$/.test(name))||!type||await realpath(path)!==path) throw Error('Invalid demo file');
  const body=await readFile(path);
  if(name.endsWith('.html') && !body.includes('data-demo-banner')) throw Error('Wrong build type');
  cache.set('/'+name,{type,body});
}
const server=createServer((req,res)=>{
  res.setHeader('Content-Security-Policy',policy+"; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cache-Control','no-store');
  if(req.headers.host!=='127.0.0.1:'+server.address().port) return res.writeHead(403).end();
  if(!['HEAD','GET'].includes(req.method)) return res.writeHead(405).end();
  const path=req.url.split('?')[0];
  const file=cache.get(path==='/'?'/index.html':path);
  if(!file) return res.writeHead(404).end();
  res.writeHead(200,{'Content-Type':file.type}).end(req.method==='HEAD'?undefined:file.body);
});
server.listen(port,'127.0.0.1',()=>console.log('DRAGOSVSEGDA demo http://127.0.0.1:'+server.address().port+'/'));
