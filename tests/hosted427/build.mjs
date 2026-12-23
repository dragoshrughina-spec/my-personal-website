import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ui} from './scope.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
// An operator must explicitly name the reviewed UI; never bless an arbitrary HEAD.
export const originalUI='4bcbf6c1fe2e6f62607f2212a0e657e110c97624';
export const promotionUI='be3e27b59593ed15301fb75ca44c1b3d4587f690';
export const boardUI='3e4026d5363f18e38a4fe1c9cd46b95f2eb0de23';
export const focusUI='1f01025b5ef28b8b89a3c29379f18614b1e17e6f';
export const hotseatUI='4fc0b3652843c7b619c964bc564f6aa074e9ae8d';
export const friendRouteUI='b8c7858616ea1a0302ba98cc53079ff051504780';
export async function serve(sdkPath,reviewed=friendRouteUI){
  assert.ok([originalUI,promotionUI,boardUI,focusUI,hotseatUI,friendRouteUI].includes(reviewed));
  const sdk=await readFile(sdkPath);
  assert.equal(createHash('sha256').update(sdk).digest('hex'),'59d39487c3589843b410322d8a3d562ce022aba1e5ccb16898ef3fb2a0da2ecd','Supabase 2.117.2 UMD mismatch');
  execFileSync('git',['diff','--quiet',reviewed,'--','preview','js','games','css','*.html'],{cwd:root});
  const tmp=await mkdtemp(join(tmpdir(),'dsv427-hosted-run-')), files=new Map();
  try{
    execFileSync(process.execPath,['preview/build.mjs',tmp,'--rooms-check','--chess-check'],{cwd:root,env:{PATH:process.env.PATH},stdio:'pipe'});
    for(const f of await readdir(tmp,{recursive:true,withFileTypes:true})){
      if(!f.isFile())continue;
      const name=join(f.parentPath,f.name).slice(tmp.length);
      files.set(name,await readFile(join(f.parentPath,f.name)));
    }
  }finally{await rm(tmp,{recursive:true});}
  const session=files.get('/js/community-session.js').toString();
  const pin='https://esm.sh/@supabase/supabase-js@2.117.2';
  assert.ok(session.includes(pin)&&session.includes('chessAdmission')&&session.includes("roomAdmission='game_room'"));
  files.set('/js/community-session.js',session.replace(pin,'/qa-sdk.mjs'));
  files.set('/qa-sdk.mjs',Buffer.concat([sdk,Buffer.from("\nexport const {createClient}=supabase;\n")]));
  files.set('/qa-entry.html','<!doctype html><title>QA: isolated 4.2.7</title>');
  const types={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.png':'image/png','.svg':'image/svg+xml'};
  const server=createServer((req,res)=>{
    if(req.headers.host!=='127.0.0.1:8799'||!['GET','HEAD'].includes(req.method)){res.writeHead(403).end();return;}
    const path=new URL(req.url,ui).pathname,body=files.get(path);
    res.writeHead(body===undefined?404:200,{'Content-Type':types[extname(path)]||'application/octet-stream','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    res.end(req.method==='HEAD'?'':body);
  });
  await new Promise((res,rej)=>{server.once('error',rej);server.listen(8799,'127.0.0.1',res)});
  return async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));};
}
