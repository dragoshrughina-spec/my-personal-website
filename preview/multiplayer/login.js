// WebKit otherwise sends Origin:null on POST with the Preview's document-wide no-referrer policy.
// These same-origin, non-redirecting requests send only the origin, never the page path.
import {bindGamesTo} from './js/game-storage.js';
import {invitation,validateReturn,loginLifetime,tabKey,withinLifetime} from './js/join-return.js';

bindGamesTo(null);
try { sessionStorage.removeItem(tabKey); } catch { /* storage disabled */ }
let started=Date.now();
const tick=performance.now();
let pending=invitation(location.search,location.hash);
const prior=history.state;
if(!pending&&!location.search&&!location.hash && withinLifetime(prior?.started,Date.now(),loginLifetime)){
  const restored=validateReturn(prior?.link);
  if(restored?.kind==='direct'){pending=restored;started=prior.started;}
}
// Only this history entry may restore the direct invitation on F5; code
// handoffs remain ephemeral. Never store auth credentials or join codes here.
history.replaceState(pending?.kind==='direct'?{started,link:pending}:null,'','/login');
const discard=()=>{pending=null;history.replaceState(null,'','/login');};
setTimeout(discard,Math.max(0,loginLifetime-(Date.now()-started)));
window.addEventListener('pagehide',()=>{pending=null;});
const fresh=()=>withinLifetime(started,Date.now(),loginLifetime) &&
  withinLifetime(tick,performance.now(),loginLifetime);

const form=document.querySelector('form');
form.onsubmit=async event=>{
  event.preventDefault();
  const button=form.querySelector('button');
  if(button.disabled) return;
  button.disabled=true;
  const input=form.elements.code;
  const code=input.value.trim();
  input.value='';
  const link=fresh()?pending:null;
  try {
    const result=await fetch('/api/login',{method:'POST',mode:'same-origin',redirect:'error',referrerPolicy:'origin',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({code,link})});
    if(result.ok){
      const {once}=await result.json();
      const resume=link && pending===link && fresh() && typeof once==='string';
      discard();
      if(resume){
        // Only this tab gets the one-use handle. Never persist the room code.
        try { sessionStorage.setItem(tabKey,once); } catch { return location.replace('/friends.html'); }
        return location.replace(link.path);
      }
      return location.replace('/friends.html');
    }
  } catch { /* offline */ }
  button.disabled=false;
  document.querySelector('[role=status]').textContent='Код недействителен или сервер недоступен. / Invalid code or server unavailable.';
};
