// Progressive enhancement: one persistent game tree; nothing is reparented, refreshed or played.
// Only act on a visible game and an explicit button/F key. Do not take another element's fullscreen.
const installations=new WeakMap();
const frame='[data-game-focus]', button='button[data-game-focus-toggle]';
const edits='input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="spinbutton"],[role="searchbox"]';
const tabStops='a[href],button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';
// Native feature support is separate from the owner's product policy: on ALL iOS/iPadOS
// browsers this feature is off, including desktop-mode iPad Safari. Never create a fallback there.
export function gameFocusSupported(nav={}){
  const ua=String(nav.userAgent||''),platform=String(nav.platform||''),ch=String(nav.userAgentData?.platform||'');
  if(/iPhone|iPad|iPod|iOS/i.test(ua+' '+platform+' '+ch))return false;
  if(/Macintosh|MacIntel|macOS/i.test(ua+' '+platform+' '+ch)&&Number(nav.maxTouchPoints)>1)return false;
  const os=ua+' '+platform+' '+ch;
  if(/Windows Phone|IEMobile|BlackBerry|BB10|KaiOS|Symbian|Series60|Tizen|webOS|Silk\/|Kindle|SMART-TV|HbbTV/i.test(os))return false;
  if(/Android/i.test(os))return true;
  if(nav.userAgentData?.mobile===true||/Mobi|Tablet|Phone|Opera Mini/i.test(os))return false;
  // Unknown devices must not gain a mobile control just because they are not iOS.
  return /Windows|Win32|Win64|Macintosh|MacIntel|macOS|X11|Linux|CrOS|Chrome OS|FreeBSD/i.test(os);
}
export function focusShortcut(e){
  if(e.defaultPrevented||e.repeat||e.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return '';
  if(e.key==='Escape')return 'exit';
  return e.key==='f'||e.key==='F'?'toggle':'';
}
function glyph(doc){
  const template=doc.createElement('template');template.innerHTML='<svg></svg>';
  const svg=template.content.firstElementChild;
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
  for(const [mode,d] of [['open','M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5'],['close','M3 8h5V3m13 5h-5V3M8 21v-5H3m13 5v-5h5']]){
    const path=doc.createElementNS(svg.namespaceURI,'path');path.setAttribute('class','gf-'+mode);
    path.setAttribute('d',d);svg.append(path);
  }
  return svg;
}
export function installGameFocus(doc,win){
  if(installations.has(doc))return installations.get(doc);
  if(!gameFocusSupported(win.navigator)){
    for(const b of doc.querySelectorAll(button))b.hidden=true;
    const idle={destroy:()=>installations.delete(doc)};installations.set(doc,idle);return idle;
  }
  const registered=new Map(),off=[];let current=null;
  const listen=(el,type,fn)=>{el.addEventListener(type,fn);off.push(()=>el.removeEventListener(type,fn));};
  const fs=()=>doc.fullscreenElement||doc.webkitFullscreenElement||null;
  const text=()=>/^en(?:-|$)/i.test(doc.documentElement.lang||win.navigator.language||'')?['Full screen','Exit full screen']:['Во весь экран','Выйти из полного экрана'];
  const visible=el=>!!el?.isConnected&&!el.closest('[hidden],[inert]')&&el.getClientRects().length>0&&win.getComputedStyle(el).visibility!=='hidden';
  const focus=el=>{if(visible(el)&&typeof el.focus==='function')el.focus({preventScroll:true});};
  const paint=(g,on)=>{
    const label=text()[on?1:0];g.b.setAttribute('aria-label',label);g.b.title=label+' (F'+(on?' / Esc':'')+')';
    if(on&&g.el.dataset.gameFocusMode==='viewport')g.b.title+=/^en(?:-|$)/i.test(doc.documentElement.lang||win.navigator.language||'')?' · Browser viewport':' · В окне браузера';
    g.b.setAttribute('aria-pressed',String(on));g.label.textContent=label;
  };
  const finish=(s,restore=true)=>{
    if(s!==current)return;
    current=null;delete s.g.el.dataset.gameFocusMode;doc.documentElement.classList.remove('game-focus-open');paint(s.g,false);
    for(const node of s.inert)node.removeAttribute('inert');
    s.g.el.scrollTop=s.innerY;s.g.el.scrollLeft=s.innerX;
    if(restore){focus(s.prior===doc.body||s.prior===doc.documentElement?s.g.b:visible(s.prior)?s.prior:s.g.b);
      if(Math.abs(win.scrollY-s.y)>1||Math.abs(win.scrollX-s.x)>1)win.scrollTo({left:s.x,top:s.y,behavior:'instant'});}
  };
  const exitNative=()=>{const fn=doc.exitFullscreen||doc.webkitExitFullscreen;return fn?.call(doc);};
  const exit=()=>{
    const s=current;if(!s)return false;
    if(fs()===s.g.el){
      // Keep a truthful pressed state until the browser actually leaves; native Escape also works.
      try{Promise.resolve(exitNative()).then(()=>{if(!fs())finish(s);}).catch(()=>{if(!fs())finish(s);});}
      catch{if(!fs())finish(s);}
    }else finish(s);
    return true;
  };
  const nativeChange=()=>{
    const s=current;if(!s)return;
    if(fs()===s.g.el){s.sawNative=true;s.g.el.dataset.gameFocusMode='native';paint(s.g,true);}
    else if(fs())finish(s,false);else if(s.sawNative)finish(s);
  };
  const enter=(g)=>{
    if(current||fs()||!g||!visible(g.el))return;
    const s={g,prior:doc.activeElement,x:win.scrollX,y:win.scrollY,innerX:g.el.scrollLeft,innerY:g.el.scrollTop,inert:[],sawNative:false};current=s;
    // Inert only siblings along this game's ancestor chain; preserve already-inert nodes.
    for(let n=g.el;n&&n!==doc.body;n=n.parentElement)for(const sib of n.parentElement?.children||[]){
      if(sib===n||sib.hasAttribute('inert')||/^(SCRIPT|LINK|STYLE|META|TEMPLATE)$/.test(sib.tagName))continue;
      sib.setAttribute('inert','');s.inert.push(sib);
    }
    doc.documentElement.classList.add('game-focus-open');g.el.dataset.gameFocusMode='viewport';paint(g,true);
    g.el.scrollTop=0;focus(g.b);
    const modern=g.el.requestFullscreen,legacy=g.el.webkitRequestFullscreen;
    const request=typeof modern==='function'&&doc.fullscreenEnabled!==false?modern:
      typeof legacy==='function'&&doc.webkitFullscreenEnabled!==false?legacy:null;
    if(!request)return;
    try{
      // Emergency/rejection path is the CSS viewport, not an error or a permission workaround.
      Promise.resolve(request.call(g.el)).then(()=>{
        if(s===current)nativeChange();
        else if(fs()===g.el&&current?.g!==g)Promise.resolve(exitNative()).catch(()=>{});
      }).catch(()=>{if(current===s&&!fs())g.el.dataset.gameFocusMode='viewport';});
    }catch{/* non-video fullscreen unavailable; the accessible viewport mode is already active */}
  };
  const toggle=g=>current?exit():enter(g);
  for(const el of doc.querySelectorAll(frame)){
    const b=[...el.querySelectorAll(button)].find(x=>x.closest(frame)===el);if(!b)continue;
    const label=doc.createElement('span');label.className='gf-label';const g={el,b,label};registered.set(el,g);
    b.type='button';b.replaceChildren(glyph(doc),label);paint(g,false);b.hidden=false;b.setAttribute('aria-keyshortcuts','F');
    listen(b,'click',e=>{e.preventDefault();e.stopPropagation();toggle(g);});
  }
  const choose=e=>{
    const elem=e.target?.nodeType===1?e.target:doc.body,within=registered.get(elem.closest(frame));if(within&&visible(within.el))return within;
    // Do not commandeer site navigation or links outside the game. A neutral page only
    // shortcuts to a *single* in-viewport game; never choose an offscreen/ambiguous room.
    if(elem!==doc.body&&elem!==doc.documentElement)return null;
    const candidates=[...registered.values()].filter(g=>{const r=g.el.getBoundingClientRect();return visible(g.el)&&r.bottom>0&&r.right>0&&r.left<win.innerWidth&&r.top<win.innerHeight;});
    return candidates.length===1?candidates[0]:null;
  };
  const modal=()=>[...doc.querySelectorAll('dialog[open],[role="dialog"][aria-modal="true"]')].some(visible);
  listen(doc,'keydown',e=>{
    if(modal())return;
    if(e.key==='Tab'&&current&&current.g.el.dataset.gameFocusMode==='viewport'){
      const stops=[...current.g.el.querySelectorAll(tabStops)].filter(el=>el.tabIndex>=0&&visible(el));
      if(stops.length&&((e.shiftKey&&doc.activeElement===stops[0])||(!e.shiftKey&&doc.activeElement===stops.at(-1)))){
        e.preventDefault();focus(e.shiftKey?stops.at(-1):stops[0]);
      }
      return;
    }
    const k=focusShortcut(e);if(!k||e.composedPath().some(el=>el?.matches?.(edits)||el?.isContentEditable))return;
    if(k==='exit'&&!current)return;
    const g=current?.g||choose(e);if(!g)return;
    e.preventDefault();if(k==='exit')exit();else toggle(g);
  });
  listen(doc,'fullscreenchange',nativeChange);listen(doc,'webkitfullscreenchange',nativeChange);
  listen(win,'dsv:languagechange',()=>{for(const g of registered.values())paint(g,current?.g===g);});
  listen(win,'pagehide',()=>{if(current)finish(current,false);});
  const api={destroy(){if(current){const s=current;if(fs()===s.g.el)try{Promise.resolve(exitNative()).catch(()=>{});}catch{}finish(s);}
    for(const fn of off)fn();for(const g of registered.values())g.b.hidden=true;installations.delete(doc);}};
  installations.set(doc,api);return api;
}
if(typeof document!=='undefined')installGameFocus(document,window);
