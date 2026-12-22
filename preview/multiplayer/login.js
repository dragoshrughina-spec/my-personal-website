import {bindGamesTo} from './js/game-storage.js';
bindGamesTo(null);
const form=document.querySelector('form');
form.onsubmit=async event=>{
  event.preventDefault();
  const input=form.elements.code;
  const code=input.value.trim();
  input.value='';
  try {
    const result = await fetch('/api/login',{method:'POST',mode:'same-origin',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});
    if (result.ok) return location.replace('/friends.html');
  } catch { /* offline */ }
  document.querySelector('[role=status]').textContent='Код недействителен или сервер недоступен. / Invalid code or server unavailable.';
};
