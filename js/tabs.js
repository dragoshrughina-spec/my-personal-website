
// ---------- Вкладки ----------
const tabs=[...document.querySelectorAll('nav button')];
function show(id){
  tabs.forEach(b=>b.setAttribute('aria-selected',b.dataset.tab===id));
  document.querySelectorAll('.panel').forEach(p=>p.classList.toggle('on',p.id===id));
}
tabs.forEach(b=>b.addEventListener('click',()=>{show(b.dataset.tab);history.replaceState(null,'','#'+b.dataset.tab)}));
const start=location.hash.slice(1);
if(['hello','links','game'].includes(start)) show(start);

