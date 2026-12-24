// Test-only Supabase auth/RPC seam for older local renderer fixtures.
// The policy migration defaults to a real disabled singleton, so these tests
// must return the same explicit status (never use a DOM bypass flag).
// Keep all existing game RPCs unchanged and support multiple auth subscribers.
export function disabledPolicyFixture(source) {
  return source + String.raw`
const __policyAuth=client.auth;
const __policyOriginalObserver=__policyAuth.onAuthStateChange.bind(__policyAuth);
const __policyOriginalRpc=client.rpc?.bind(client);
const __policyObservers=new Set();
let __policySubscribed=false,__policySeen=false,__policyCurrent=null,__policyEvent=null;
const __policyId=s=>s?.user?.id??null;
function __policySession(session){
  if(!__policyId(session))return null;
  return session.access_token?session:{...session,access_token:'fixture-policy:'+session.user.id};
}
__policyAuth.onAuthStateChange=function(listener){
  __policyObservers.add(listener);
  if(!__policySubscribed){
    __policySubscribed=true;
    __policyOriginalObserver((event,session)=>{
      __policySeen=true;__policyEvent=event;__policyCurrent=__policySession(session);
      for(const notify of __policyObservers)notify(event,__policyCurrent);
    });
  }else if(__policySeen)listener(__policyEvent,__policyCurrent);
  return {data:{subscription:{unsubscribe(){__policyObservers.delete(listener);}}}};
};
client.rpc=function(name,...args){
  if(name!=='community_policy_status'){
    if(!__policyOriginalRpc)throw Error('Unexpected fixture RPC: '+name);
    return __policyOriginalRpc(name,...args);
  }
  let header=null;
  const query={
    setHeader(key,value){if(key==='Authorization')header=value;return query;},
    then(resolve,reject){
      const actor=__policyId(__policyCurrent);
      const expected=actor?'Bearer '+__policyCurrent.access_token:null;
      if(header!==expected)return Promise.resolve({data:null,error:{message:'Invalid fixture identity'}}).then(resolve,reject);
      return Promise.resolve({data:{userId:actor,enabled:false,version:'dsv-policy-2026-12-24.1',
        acceptanceAvailable:false,accepted:false,acceptedAt:null,telegramLinked:false,fullAccess:true},error:null}).then(resolve,reject);
    }
  };
  return query;
};
`;
}
export const anonymousDisabledPolicyClient=disabledPolicyFixture(
  'export const client={auth:{onAuthStateChange(f){queueMicrotask(()=>f("INITIAL_SESSION",null));},async getSession(){return{data:{session:null}}}}};');
