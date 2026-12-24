// Build an alternative account-only Preview Worker with no ASSETS binding.
// The verified account asset bytes are copied verbatim into the Worker module.
import {readFile,writeFile,mkdir,readdir,copyFile} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import {createHash} from 'node:crypto';
const [input,output,...rest]=process.argv.slice(2);if(!input||!output||rest.length)throw Error('Usage: node pack-embedded.mjs <verified built artifact> <empty output directory>');
const src=resolve(input),dst=resolve(output);if(src===dst||src.startsWith(dst+'/'))throw Error('Do not overwrite source');
const manifest=JSON.parse(await readFile(join(src,'manifest.json'),'utf8'));
if(!['hosted-preview','synthetic-invalid-key'].includes(manifest.mode)||manifest.phoneMode!=='not-requested-or-stored'||manifest.migrationSha256!=='07f73f7a96f362e827ba5cfba5f32c6d5db7fc7f6fc3699f9abb9e1922d7b5e7'||manifest.workerOrigin!=='https://dragosvsegda-account-preview.dragoshrughina.workers.dev'||manifest.projectUrl!=='https://udsvbdusippbtoppkteq.supabase.co') throw Error('Unexpected profile-only Preview manifest');
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.mjs':'application/javascript; charset=utf-8','.txt':'text/plain; charset=utf-8','.png':'image/png','.ico':'image/x-icon'};
const assets=Object.create(null);for(const [path,v] of Object.entries(manifest.assets)){
 if(!/^\/[A-Za-z0-9_.\/-]+$/.test(path)||path.split('/').some(x=>x==='..'||x==='.')||!types[extname(path)])throw Error('Unexpected asset path');
 const raw=await readFile(join(src,'assets',path.slice(1)));const expected=typeof v==='string'?v:v.sha256;if(createHash('sha256').update(raw).digest('hex')!==expected)throw Error('Manifest mismatch: '+path);
 assets[path]={type:types[extname(path)],base64:raw.toString('base64')};
}
if(Object.keys(assets).length!==33)throw Error('Expected exactly 33 assets');
await mkdir(dst,{recursive:true});if((await readdir(dst)).length)throw Error('Use an empty output directory');
await writeFile(join(dst,'embedded-assets.mjs'),'// Verified account-only Preview artifact: every byte from approved manifest. No secrets or dynamic fetch.\nexport const ASSETS=Object.freeze('+JSON.stringify(assets)+');\n');
await copyFile(join(src,'asset-list.mjs'),join(dst,'asset-list.mjs'));await copyFile(join(src,'manifest.json'),join(dst,'manifest.json'));
let worker=await readFile(join(src,'worker.mjs'),'utf8');const imp="import { ASSET_PATHS, PREVIEW_ORIGIN, PREVIEW_SUPABASE } from './asset-list.mjs';";const old="response = await env.ASSETS.fetch(new Request('https://assets.local' + asset, {method:request.method,redirect:'error'}));";
if(worker.split(imp).length!==2||worker.split(old).length!==2)throw Error('Source Worker changed');
worker=worker.replace(imp,imp+"\nimport { ASSETS } from './embedded-assets.mjs';").replace(old,"const entry = Object.hasOwn(ASSETS, asset) ? ASSETS[asset] : null;\n      if (!entry) return unavailable(502);\n      const body = request.method === 'HEAD' ? null : Uint8Array.from(atob(entry.base64), c => c.charCodeAt(0));\n      response = new Response(body, {status:200, headers:{'Content-Type':entry.type}});");
await writeFile(join(dst,'worker.mjs'),worker);
if(manifest.mode==='hosted-preview'){
 const cfg=JSON.parse(await readFile(join(src,'wrangler.preview.example.json'),'utf8'));if(cfg.name!=='dragosvsegda-account-preview'||cfg.main!=='worker.mjs'||cfg.workers_dev!==true||cfg.preview_urls!==false||cfg.observability?.enabled!==false||cfg.assets?.run_worker_first!==true||cfg.assets?.html_handling!=='none'||cfg.routes||cfg.route||cfg.triggers||cfg.durable_objects||cfg.kv_namespaces||cfg.r2_buckets||cfg.d1_databases||cfg.vars||cfg.env)throw Error('Unexpected deployment config');
 delete cfg.assets; await writeFile(join(dst,'wrangler.preview.example.json'),JSON.stringify(cfg,null,2)+'\n');
}
console.log('Embedded exact 33 profile-only Preview assets.');
