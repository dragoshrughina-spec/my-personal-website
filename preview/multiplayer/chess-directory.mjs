// Explicit opt-in for local synthetic data. Never adopt an arbitrary existing database.
import {join,isAbsolute,resolve} from 'node:path';
import {lstat,readFile,readdir,writeFile,mkdir,unlink,realpath} from 'node:fs/promises';
const marker='DRAGOSVSEGDA local QA database v425\n';
export async function openPreviewDirectory(dir) {
  if(typeof dir!=='string'||!isAbsolute(dir)||resolve(dir)!==dir)throw Error('Expected an absolute local directory');
  let newDir=false;
  try{await mkdir(dir,{mode:0o700});newDir=true;}catch(e){if(e.code!=='EEXIST')throw e;}
  if((await realpath(dir))!==dir||!(await lstat(dir)).isDirectory())throw Error('Use a dedicated nonsymlink directory');
  const flag=join(dir,'.dsv-qa425'),lock=join(dir,'.running');
  if(newDir)await writeFile(flag,marker,{flag:'wx',mode:0o600});
  if(await readFile(flag,'utf8')!==marker)throw Error('Not a DRAGOSVSEGDA chess QA database');
  const children=await readdir(dir,{withFileTypes:true});
  if(children.some(n=>n.isSymbolicLink()||!['.dsv-qa425','.running','postgres','ready'].includes(n.name)))throw Error('Unexpected files in fixture directory');
  await writeFile(lock,String(process.pid)+'\n',{flag:'wx',mode:0o600});
  return {path:join(dir,'postgres'),ready:join(dir,'ready'),async unlock(){await unlink(lock);}};
}
