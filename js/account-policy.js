import {DOCUMENT_VERSION,policyRequest,policyTestHarness} from './policy-state.js';
import {getLanguage,LANGUAGE_EVENT} from './social-locale.js';
const wording={
  ru:{title:'Условия использования сайта',intro:'Прочитай действующие условия и информацию о твоих данных. Это не согласие на рекламу, cookies или передачу номера телефона.',terms:'Пользовательское соглашение',privacy:'Политика конфиденциальности',agree:'Принимаю условия использования',submit:'Принять условия',retry:'Проверить снова',pending:'Проверяем действующую версию…',error:'Не удалось проверить условия. Вход и настройки остаются доступны. Попробуй ещё раз.',unavailable:'Эта версия условий ещё не готова. Принятие недоступно.',linked:'Условия приняты. Telegram привязан. Игры и запись в «Мой чатик» доступны при выполнении остальных правил.',link:'Условия приняты. Для игр и записи в «Мой чатик» привяжи Telegram в аккаунте. Номер телефона необязателен.',language:'Язык документов'},
  en:{title:'Site terms of use',intro:'Read the current terms and privacy information. This is not consent to advertising, cookies or sharing a phone number.',terms:'Terms of use',privacy:'Privacy notice',agree:'I accept the terms of use',submit:'Accept terms',retry:'Check again',pending:'Checking the current version…',error:'Could not check the terms. Sign-in and account settings remain available. Try again.',unavailable:'This version of the terms is not ready. It cannot be accepted.',linked:'Terms accepted and Telegram linked. Games and public chat writing are available subject to other rules.',link:'Terms accepted. Link Telegram in your account to play games and write in public chat. Phone number is optional.',language:'Document language'},
  ro:{title:'Condițiile de utilizare a site-ului',intro:'Citește condițiile actuale și informațiile privind datele tale. Aceasta nu înseamnă consimțământ pentru publicitate, cookie-uri sau transmiterea numărului de telefon.',terms:'Condiții de utilizare',privacy:'Politica de confidențialitate',agree:'Accept condițiile de utilizare',submit:'Acceptă condițiile',retry:'Verifică din nou',pending:'Se verifică versiunea actuală…',error:'Condițiile nu au putut fi verificate. Autentificarea și setările contului rămân disponibile. Încearcă din nou.',unavailable:'Această versiune nu este încă pregătită. Acceptarea nu este disponibilă.',linked:'Condiții acceptate, Telegram conectat. Jocurile și mesajele în chatul public sunt disponibile cu respectarea celorlalte reguli.',link:'Condiții acceptate. Conectează Telegram la cont pentru jocuri și pentru a scrie în chatul public. Numărul de telefon este opțional.',language:'Limba documentelor'}
};
export function bindAccountPolicy(client) {
  const panel=document.getElementById('accountPolicy');
  if(!panel||policyTestHarness())return {setSession(){}};
  const form=panel.querySelector('form'),checkbox=form.elements.terms;
  const accept=form.querySelector('[type=submit]'),retry=panel.querySelector('[data-policy-retry]');
  const select=panel.querySelector('select'),status=panel.querySelector('[role=status]');
  let language=getLanguage(),chosen=false,session=null,state=null,generation=0,phase='pending',busy=false;
  function render(){
    const copy=wording[language]||wording.ru;
    panel.hidden=!session||state?.enabled===false;
    panel.lang=language;select.value=language;select.setAttribute('aria-label',copy.language);
    for(const node of panel.querySelectorAll('[data-policy-copy]'))node.textContent=copy[node.dataset.policyCopy]||'';
    for(const link of panel.querySelectorAll('[data-policy-document]'))link.href='legal/'+language+'.html#'+link.dataset.policyDocument;
    const canAccept=state?.enabled&&state.acceptanceAvailable&&state.version===DOCUMENT_VERSION&&!state.accepted;
    form.hidden=!canAccept;accept.disabled=busy;checkbox.disabled=busy;
    const text=phase==='error'?'error':phase==='pending'?'pending':state?.accepted&&state.acceptanceAvailable?(state.telegramLinked?'linked':'link'):canAccept?null:'unavailable';
    status.textContent=text?copy[text]:'';
    panel.querySelector('[data-policy-version]').textContent=state?.version===DOCUMENT_VERSION?DOCUMENT_VERSION:'';
    retry.disabled=busy;
  }
  async function refresh(){
    if(!session||busy)return;
    const epoch=++generation,current=session;
    phase='pending';render();
    try {
      const result=await policyRequest(client,current);
      if(epoch!==generation)return;
      if(state?.version!==result.version)checkbox.checked=false;
      state=result;phase='ready';
    } catch {if(epoch!==generation)return;state=null;phase='error';}
    render();
  }
  function setSession(next){
    const prior=session?.user?.id;session=next?.user?.id?next:null;
    generation++;busy=false;
    if(prior!==session?.user?.id){state=null;checkbox.checked=false;phase='pending';}
    render();
    if(session)setTimeout(()=>void refresh(),0);
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!session||busy||form.hidden||!checkbox.checked||state?.version!==DOCUMENT_VERSION)return;
    const current=session,epoch=++generation;
    busy=true;render();
    try {
      const result=await policyRequest(client,current,'community_policy_accept',{p_version:DOCUMENT_VERSION});
      if(epoch!==generation)return;
      if(!result.accepted||result.version!==DOCUMENT_VERSION)throw Error('Policy acknowledgement unavailable');
      state=result;phase='ready';checkbox.checked=false;
    }catch{if(epoch!==generation)return;state=null;phase='error';}
    finally{if(epoch===generation){busy=false;render();}}
  });
  retry.addEventListener('click',()=>void refresh());
  select.addEventListener('change',()=>{chosen=true;language=select.value;render();});
  window.addEventListener(LANGUAGE_EVENT,()=>{if(!chosen){language=getLanguage();render();}});
  window.addEventListener('focus',()=>{if(session)void refresh();});
  render();
  return {setSession};
}
