// Prepare an artifact only. No Supabase client, credentials, network call or deployment.
import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';import {isAbsolute,join} from 'node:path';
const [prior,out]=process.argv.slice(2);
if(!prior||!out||!isAbsolute(prior)||!isAbsolute(out))throw Error('Supply the verified absolute v14 manifest and a NEW private output directory');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const raw=await readFile(prior);
assert.equal(digest(raw),'4d02a33f927ea30ebf9e0c86eb88bf7ebc32384557d77102559d55e47bbe2820','The v14 manifest changed; stop and review');
const doc=JSON.parse(raw);assert.equal(doc.project_id,'udsvbdusippbtoppkteq');assert.equal(doc.name,'site-posts');assert.equal(doc.verify_jwt,false);
const files=doc.files;const before=new Map(files.map(f=>[f.name,digest(f.content)]));
assert.equal(before.size,8);assert.equal(before.get('chess-match.mjs'),'08526ee2e234a1ddc83e2f0a36dd6a85daca3f6968425e7b06f9ff55038a1dd1');
assert.equal(before.get('chess-rooms.mjs'),'4b1c64820a0c61abf6db2b718d2a08e8b24ce3e45e87f6652d60e3969e854210');
for(const [file,source,from,to] of [
 ['chess-match.mjs','supabase/functions/site-posts/chess-match.mjs','../../../preview/multiplayer/chess-rooms.mjs','./chess-rooms.mjs'],
 ['chess-rooms.mjs','preview/multiplayer/chess-rooms.mjs','../../js/vendor/chess-1.4.0.mjs','./chess-1.4.0.mjs']]){
  const code=await readFile(new URL('../'+source,import.meta.url),'utf8');assert.equal(code.split(from).length,2);
  files.find(f=>f.name===file).content=code.replace(from,to);
}
const changed=files.filter(f=>before.get(f.name)!==digest(f.content)).map(f=>f.name).sort();assert.deepEqual(changed,['chess-match.mjs','chess-rooms.mjs']);
await mkdir(out,{mode:0o700}); // EEXIST is intentional; do not replace an approved artifact.
await mkdir(join(out,'edge'),{mode:0o700});
const save=(p,s)=>writeFile(p,s,{mode:0o600,flag:'wx'});
for(const f of files){assert.match(f.name,/^[\w.-]+$/);await save(join(out,'edge',f.name),f.content);}
await save(join(out,'rollback-v14.json'),raw);
const draft=JSON.stringify(doc);await save(join(out,'deploy-manifest.json'),draft);
const info={verifiedPrior:digest(raw),candidate:digest(draft),changed,files:Object.fromEntries(files.map(f=>[f.name,digest(f.content)]))};
await save(join(out,'integrity.json'),JSON.stringify(info,null,2));console.log(JSON.stringify(info,null,2));
