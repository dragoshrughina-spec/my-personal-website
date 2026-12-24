import {client} from './community-session.js';
import {policyRequest,policyTestHarness} from './policy-state.js';
import {socialText as t,LANGUAGE_EVENT} from './social-locale.js';
const main=document.querySelector('main[data-policy-game]');
const notice=document.getElementById('policyGameAccess');
if(main&&notice){
  // Preview guest-entry may rewrite the account link to preserve an invitation.
  const message=notice.querySelector('[role=status]'),account=notice.querySelector('a.again');
  let session=null,generation=0,reason='checking';
  function render(){
    const texts={
      checking:t('Проверяем доступ к игре…','Checking game access…'),
      signIn:t('Для игры войди и прими условия использования. Затем привяжи Telegram.','To play, sign in, accept the terms and link Telegram.'),
      terms:t('Для игры прими действующие условия в аккаунте.','Accept the current terms in your account to play.'),
      telegram:t('Для игры привяжи Telegram в аккаунте. Номер телефона не запрашивается.','Link Telegram in your account to play. No phone number is requested.'),
      unavailable:t('Не удалось проверить доступ. Попробуй ещё раз.','Could not check access. Try again.')
    };
    const allowed=reason==='allowed';
    main.hidden=!allowed;main.inert=!allowed;notice.hidden=allowed;
    message.textContent=texts[reason]||'';
    if(account)account.textContent=t('Открыть аккаунт','Open account');
  }
  async function check(){
    const epoch=++generation,current=session;
    try {
      const result=await policyRequest(client,current);
      if(epoch!==generation)return;
      reason=!result.enabled||result.fullAccess?'allowed':!current?'signIn':!result.accepted?'terms':'telegram';
    }catch{if(epoch!==generation)return;reason='unavailable';}
    render();
  }
  if(policyTestHarness()){reason='allowed';render();}
  else {
    render();
    client?.auth?.onAuthStateChange((event,next)=>{
      const actor=next?.user?.id??null;
      if(actor!==(session?.user?.id??null)){reason='checking';render();}
      session=event==='SIGNED_OUT'?null:next||null;
      generation++;setTimeout(()=>void check(),0);
    });
    notice.querySelector('button').addEventListener('click',()=>void check());
    window.addEventListener('focus',()=>void check());
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)void check();});
    window.addEventListener(LANGUAGE_EVENT,render);
  }
}
