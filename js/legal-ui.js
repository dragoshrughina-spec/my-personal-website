// Informational only. No network and no optional tracking.
import {getLanguage,LANGUAGE_EVENT} from './social-locale.js';
const key='dsv-storage-notice-v1', note=document.querySelector('[data-storage-notice]');
if(note){
  let dismissed=false;
  try{dismissed=localStorage.getItem(key)==='1';}catch{}
  note.hidden=dismissed;
  note.querySelector('button').addEventListener('click',()=>{
    note.hidden=true;document.querySelector('.legal-links a')?.focus({preventScroll:true});
    try{localStorage.setItem(key,'1');}catch{}
  });
  window.addEventListener('storage',e=>{if(e.key===key||e.key===null)note.hidden=e.key===key&&e.newValue==='1';});
}
function language(){for(const a of document.querySelectorAll('a[data-legal-section]'))a.setAttribute('href','legal/'+getLanguage()+'.html#'+a.dataset.legalSection);}
language();window.addEventListener(LANGUAGE_EVENT,language);
