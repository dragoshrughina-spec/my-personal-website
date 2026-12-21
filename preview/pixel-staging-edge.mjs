// Offline overlay on an exported Preview v6 source. Never deploy from this script.
import {mkdir,readFile,mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {stripTypeScriptTypes} from 'node:module';
import assert from 'node:assert/strict';
const read=p=>readFile(p,'utf8').then(s=>s.replaceAll('\r\n','\n'));
const dir='supabase/functions/site-posts/';
const src=await read(dir+'index.ts');
const relay=await read(dir+'pixel-relay.ts');
const guard='const preview = new URL(url).hostname === "udsvbdusippbtoppkteq.supabase.co";';
const mode='  const mode = params.get("mode");';
const origin='  const origin = request.headers.get("Origin");';
const deny='  if (origin && !allowedOrigins.has(origin))';
const allow='  if (origin && allowedOrigins.has(origin))';
const self=process.argv[2]==='--self-test';
const base=self?[guard,'async function handler(request:Request){',origin,allow+' {}',deny+' return;',mode,'}'].join('\n'):await read(process.argv[2]);
// SHA-256 of the LF-normalized index.ts exported from the Preview project, not the bundle hash.
const baseHash=createHash('sha256').update(base).digest('hex');
if(!self) assert.equal(baseHash,'8dd5c112dc28578c52d4731ddd3239215199e9b92ac72d3aac47bb0b5d05c820',
  'Expected the reviewed Preview v6 export. Stop and review a changed base.');
assert(!base.includes('pixel-ticket') && !base.includes('pixel-relay'));
for(const marker of [guard,mode,origin,deny,allow])assert(base.split(marker).length===2);
function section(a,b){
  const start=src.indexOf(a),end=src.indexOf(b,start);
  assert(start>=0 && end>start);
  return src.slice(start,end);
}
const routes=section('  if (mode === "pixel-ticket"', '  if (mode === "pixel-admin")');
assert(routes.includes('pixel-place') && routes.includes('pixel-drain'));
const ticketCheck='if (!origin || !allowedOrigins.has(origin))';
const prefix='Deno.env.get("ABLY_PIXEL_PREFIX")';
const drainCheck='if(origin || !secret';
for(const marker of [ticketCheck,prefix,drainCheck])assert(routes.split(marker).length===2);
const pixelRoutes=routes.replace(ticketCheck,'if (!origin || !originAllowed)')
  .replace(drainCheck,'if(origin!==null || !secret')
  .replace(prefix,'Deno.env.get("ABLY_PIXEL_PREFIX")==="pixel-preview" ? "pixel-preview" : undefined');
// Keep the default Preview package unchanged. An explicitly selected owner
// package reuses the canonical Firebase verifier and the same SQL contracts.
const controls=process.argv[4]==='--owner-controls';
assert(!process.argv[4] || controls);
let admin='';
if(controls){
  assert(!self && base.includes('async function verifiedOwnerUid('));
  const code=section('  if (mode === "pixel-admin")', '  if (mode === "owner-profile")');
  const actions='["list","create","history","pause","resume","finish","archive","undo","cooldown"]';
  assert(code.split(actions).length===2 && code.split(prefix).length===2);
  assert(code.includes('await verifiedOwnerUid(request)') && code.includes('p_actor:uid'));
  admin=code.replace('    const uid =', '    if (pixelModes.length!==1 || !origin || !allowedOrigins.has(origin)) return reply({error:"Forbidden"},403);\n    const uid =')
    // The owner UI loads the picker and undo checklist through these two reads.
    .replace(actions,'["list","history","cooldown","undo"]')
    .replace(prefix,'Deno.env.get("ABLY_PIXEL_PREFIX")==="pixel-preview" ? "pixel-preview" : undefined');
}
const output=section('import { drainPixel','import { createClient')+
  base.replace(guard,guard+'\nif (!preview) throw Error("Preview only");\n'+section('const relayRpc=', 'const allowedOrigins'))
    .replace(origin,origin+`
  const pixelModes = new URL(request.url).searchParams.getAll("mode");
  const pixelLocal = origin === "http://127.0.0.1:8799" && pixelModes.length === 1 &&
    (pixelModes[0] === "pixel-place" || pixelModes[0] === "pixel-ticket");
  const originAllowed = origin !== null && (pixelLocal || allowedOrigins.has(origin));`)
    .replace(allow,'  if (origin && originAllowed)')
    .replace(deny,'  if (origin && !originAllowed)')
    .replace(mode,()=>mode+'\n'+pixelRoutes+admin);
assert(output.includes('==="pixel-preview"') && output.includes('pixel-admin')===controls);
for(const source of [output,relay])stripTypeScriptTypes(source);
if(self)console.log('PASS overlay markers and TS syntax on synthetic wrapper only');
else{
  const out=process.argv[3]?resolve(process.argv[3]):await mkdtemp(join(tmpdir(),'pixel-stage-'));
  if(process.argv[3])await mkdir(out,{mode:0o700}); // Never reuse an older build directory.
  for(const [file,data] of [['index.ts',output],['pixel-relay.ts',relay]])
    await writeFile(join(out,file),data,{flag:'wx',mode:0o600});
  console.log('Review locally before deployment:',out);
}
