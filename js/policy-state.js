// Versioned policy is an authoritative server decision, never a localStorage flag.
export const DOCUMENT_VERSION='dsv-policy-2026-12-24.1';
export function policyTestHarness(doc=document) {
  // Existing deliberately isolated game demos have no policy backend.
  return !!doc.querySelector('[data-demo-banner]') || doc.body?.dataset.hostedRooms==='opt-in';
}
export async function policyRequest(client,session,name='community_policy_status',args={}) {
  const actor=session?.user?.id??null;
  const query=client.rpc(name,args);
  if (actor) {
    // Bind to the checked account's token, not another account selected mid-request.
    if(!session.access_token || typeof query.setHeader!=='function')throw Error('Policy session unavailable');
    query.setHeader('Authorization','Bearer '+session.access_token);
  }
  const {data,error}=await query;
  if(error||!data||data.userId!==actor||typeof data.enabled!=='boolean'||
    typeof data.accepted!=='boolean'||typeof data.fullAccess!=='boolean'||
    typeof data.telegramLinked!=='boolean'||typeof data.acceptanceAvailable!=='boolean')throw Error('Policy unavailable');
  return data;
}
