// Isolated copy of the real chat UI. SDKs and endpoint are restricted to local fixtures.
import { readFile } from 'node:fs/promises';

export const base='http://127.0.0.1:8966/';
const auth=`
  let user, observer;
  window.sign=id=>{
    user=id;
    observer(id?'SIGNED_IN':'SIGNED_OUT',id?{user:{id}}:null);
  };
  export const client={auth:{
    onAuthStateChange(fn){observer=fn;window.sign('alice');return {};},
    async getSession(){
      if(window.delayAuth) {
        window.delayAuth=false;
        await new Promise(resolve=>window.finishAuth=resolve);
      }
      return {data:{session:user?{user:{id:user},access_token:user}:null}};
    }
  }};
`;
const sdk=`export const getAuth=()=>({}),initializeApp=()=>({}),onAuthStateChanged=(_,fn)=>fn(null);`;
const chats=(await readFile('js/chats.js','utf8'))
  .replaceAll(/https:\/\/www\.gstatic\.com\/firebasejs\/[^']+/g,'./mock-firebase.js')
  .replace(/const endpoint = '[^']+';/,"const endpoint = '"+base+"api';");
const html=(await readFile('chats.html','utf8'))
  .replace(/<link[^>]+(?:https?:|rel="(?:manifest|icon|apple-touch-icon)")[^>]*>/g,'')
  .replace(/<script[^>]+src="js\/(?:site-settings|account-indicator)[^>]*><\/script>/g,'');
export async function installChat(page) {
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const name=url.pathname.slice(1);
    if(url.origin+'/'!==base) {errors.push('external resource');return route.abort();}
    if(name==='chats.html')return route.fulfill({contentType:'text/html',body:html});
    if(/^css\/[\w.-]+\.css$/.test(name))return route.fulfill({path:name});
    const fixture=({'js/chats.js':chats,'js/community-session.js':auth,'js/mock-firebase.js':sdk})[name];
    if(fixture)return route.fulfill({body:fixture,contentType:'text/javascript'});
    if(['js/social-locale.js','js/chat-identity.js','js/legal-ui.js'].includes(name))return route.fulfill({path:name});
    errors.push(name);
    return route.abort();
  });
  return errors;
}
