// Admin entry page with synthetic auth and local resources only.
import {readFile} from 'node:fs/promises';

const read = name => readFile(new URL('../../'+name,import.meta.url),'utf8');
const ownerId = (await read('js/community-admin.js')).match(/^const ownerId = '([^']+)'/m)[1];
const imports = Object.fromEntries(['app','auth'].map(name=>[
  'https://www.gstatic.com/firebasejs/11.10.0/firebase-'+name+'.js','/'+name+'.js'
]));
const html = (await read('admin.html')).replace('<head>',
  '<head><script type="importmap">'+JSON.stringify({imports})+'</script>');
const local = new Set(['css/style.css','css/admin.css','js/community-admin.js','js/community-api.js',
  'js/admin-transport.js','js/social-locale.js','js/pixel-admin.js','js/pixel-palette.js',
  'js/telegram-link.js','js/admin-telegram.js']);
const replacements = {
  'app.js':'export const initializeApp=()=>({});',
  'auth.js':`
    export const signInWithEmailAndPassword=()=>{},setPersistence=()=>{},browserSessionPersistence={};
    export const getAuth=()=>({currentUser:location.search==='?owner'
      ?{uid:${JSON.stringify(ownerId)},getIdToken:async()=>'test-only'}:null});
    export const onAuthStateChanged=(auth,callback)=>{
      window.logout=()=>{auth.currentUser=null;callback(null);};
      queueMicrotask(()=>callback(auth.currentUser));
    };`,
  'js/admin-site.js':'export {};',
  'js/community-session.js':`
    const session=location.search==='?moderator' ? {access_token:'fixture',user:{id:'mod'}} : null;
    export const client={
      auth:{onAuthStateChange:fn=>queueMicrotask(()=>fn('INITIAL_SESSION',session)),getSession:async()=>({data:{session}})},
      rpc:async(name,args)=>({data:name==='pixel_board'?{eventId:args.p_event,cells:[[1,2,1]]}:['comments.moderate']})
    };`
};


export async function serveAdminFixture(page,origin='http://127.0.0.1'){
  await page.route(origin+'/**',async route=>{
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name==='js/community-api.js'){
      // Nothing in this harness may resolve the site's real endpoint.
      const code=(await read(name)).replace(/^export const endpoint = .*;$/m,
        "export const endpoint = location.origin + '/api/fixture-posts';");
      if(!code.includes("location.origin + '/api/fixture-posts'"))throw Error('fixture endpoint');
      return route.fulfill({contentType:'text/javascript',body:code});
    }
    if (name==='admin.html') return route.fulfill({contentType:'text/html',body:html});
    if (!local.has(name) && !Object.hasOwn(replacements,name)) return route.abort();
    return route.fulfill({contentType:name.endsWith('.css')?'text/css':'text/javascript',
      body:replacements[name] ?? await read(name)});
  });
}

// Only this Playwright page can reach the in-process owner adapter. No HTTP
// admin endpoint is installed on the players' Preview server.
export async function openPixelOwner(owner,server,{trace=[],faults=[]}={}){
  const {origin}=server;
  await serveAdminFixture(owner,origin);
  await owner.route(origin+'/api/fixture-posts**',async route=>{
    const req=route.request();
    if(new URL(req.url()).searchParams.get('mode')!=='pixel-admin')return route.fulfill({json:{}});
    // Playwright binding, never an administrative endpoint in the HTTP server.
    if(req.method()!=='POST' || req.headers().authorization!=='Bearer test-only')
      return route.fulfill({status:403});
    const {operation,args}=req.postDataJSON();
    if(!['list','history','cooldown','undo'].includes(operation))return route.fulfill({status:400});
    try {
      const result=await server.pixelControl(operation,args);
      trace.push({operation,args,result});
      await route.fulfill({json:result});
    } catch {
      faults.push('control:'+operation);
      await route.fulfill({status:500});
    }
  });
  await owner.goto(origin+'/admin.html?owner#pixel');
}
