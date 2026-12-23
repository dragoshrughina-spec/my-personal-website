const byId = id => document.getElementById(id);
if (byId('onlineMode')) {
  for(const id of ['createRoom','joinRoom','roomInput']) byId(id).disabled=true;
  byId('onlineMode').addEventListener('click',()=>{
    byId('netInfo').textContent=document.documentElement.lang==='en'
      ? 'Online rooms are unavailable in this demo. Play on one device or against the bot.'
      : 'В этом демо онлайн-комнаты недоступны. Можно играть на одном устройстве или с ботом.';
  });
}
for (const link of document.querySelectorAll('[data-demo-link]')) {
  link.onclick=e=>{e.preventDefault();document.querySelector('[data-demo-banner]').textContent='Демо · Внешние ссылки отключены.';};
}
