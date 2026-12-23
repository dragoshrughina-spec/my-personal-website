// Imported before game modules in opted-in Preview assets only, so the game's
// history.replaceState cannot discard a valid invitation before a guest signs in.
import {INVITE_RETURN_ROUTES,gameAccountHref,parseAccountInvite,withinInviteLifetime} from './auth-invite-return.js';
const route=INVITE_RETURN_ROUTES.find(r=>location.pathname.split('/').at(-1)===r.path);
const decorated=new Map();
let invite=null;
function clear(){for(const [link,original] of decorated)link.setAttribute('href',original);decorated.clear();invite=null;}
function capture(){
  clear();
  if(!route)return;
  const target=gameAccountHref(route.tag,location.search,location.hash);
  if(!target)return;
  const at=target.indexOf('#');
  invite=parseAccountInvite('?from='+route.tag,target.slice(at)).invite;
  for(const link of document.querySelectorAll('a[href="account.html"],a[href="./account.html"]')){
    decorated.set(link,link.getAttribute('href'));link.setAttribute('href',target);
  }
}
capture();
window.addEventListener('hashchange',capture);
document.addEventListener('click',()=>{if(invite&&!withinInviteLifetime(invite.createdAt,invite.expiresAt))clear();},true);
