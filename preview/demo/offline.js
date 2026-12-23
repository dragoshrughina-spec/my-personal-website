const byId = id => document.getElementById(id);
const phrase = (ru,en) => document.documentElement.lang === 'en' ? en : ru;
const onlineInfo = () => phrase('В этом демо онлайн-комнаты недоступны. Можно играть на одном устройстве или с ботом.',
  'Online rooms are unavailable in this demo. Play on one device or against the bot.');
let offlineRoomsNotice = '';
if (byId('onlineMode')) {
  for(const id of ['createRoom','joinRoom','roomInput']) byId(id).disabled=true;
  byId('onlineMode').addEventListener('click',()=>{
    byId('netInfo').textContent = offlineRoomsNotice = onlineInfo();
  });
}
const banner = document.querySelector('[data-demo-banner]');
let externalLinkNotice = false;
function refreshNotice() {
  if (externalLinkNotice && banner) banner.textContent = phrase('Демо · Внешние ссылки отключены.', 'Demo · External links are disabled.');
  const info = byId('netInfo');
  if (info && offlineRoomsNotice && info.textContent === offlineRoomsNotice) {
    info.textContent = offlineRoomsNotice = onlineInfo();
  }
}
for (const link of document.querySelectorAll('[data-demo-link]')) {
  link.addEventListener('click', e => { e.preventDefault(); externalLinkNotice = true; refreshNotice(); });
}
window.addEventListener('dsv:languagechange',refreshNotice);
