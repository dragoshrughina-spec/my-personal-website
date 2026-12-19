// Independent of transport and UI. Call after server identity and message type
// validation, once per visible game scope. Only the consumer commits a cursor.
export function revisionStep(scope, current, incomingScope, revision) {
  if(typeof scope!=='string' || !scope || incomingScope!==scope) return 'ignore';
  if(!Number.isSafeInteger(current) || current<0 ||
     !Number.isSafeInteger(revision) || revision<0) return 'gap';
  if(revision<=current) return 'ignore';
  return revision===current+1?'apply':'gap';
}
