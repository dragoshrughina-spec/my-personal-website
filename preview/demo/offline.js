const byId = id => document.getElementById(id);
if (byId('netMode')) {
  for(const id of ['createRoom','joinRoom','roomInput']) byId(id).disabled=true;
  byId('netMode').onclick=()=>{
    byId('soloPanel').hidden=true;
    byId('netPanel').hidden=false;
    byId('netInfo').textContent='В демо доступны партии с ботом. Сетевые комнаты отключены.';
  };
  byId('soloMode').onclick=()=>{byId('soloPanel').hidden=false;byId('netPanel').hidden=true;};
}
for (const link of document.querySelectorAll('[data-demo-link]')) {
  link.onclick=e=>{e.preventDefault();document.querySelector('[data-demo-banner]').textContent='Демо · Внешние ссылки отключены.';};
}
