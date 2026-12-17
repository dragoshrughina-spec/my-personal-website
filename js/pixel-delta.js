// Never accept a pixel outside the current server snapshot, and never
// interpret a received object as a profile, a permission grant or markup.
export function classifyDelta(event,msg) {
  if(msg?.clientId!=='pixel-server' || typeof msg.data!=='string') return 'ignore';
  let d;
  try { d=JSON.parse(msg.data); } catch { return 'gap'; }
  if(!d || typeof d.id!=='string' || !d.id) return 'gap';
  if(msg.name==='created') return 'discover';
  if(!event || msg.name!=='board' || d.eventId!==event.eventId) return 'ignore';
  if(!Number.isSafeInteger(d.revision)) return 'gap';
  if(d.revision<=event.revision) return 'ignore';
  const validRow=row=>Array.isArray(row) && row.length===3 && row.every(Number.isInteger) &&
    row[0]>=0 && row[1]>=0 && row[0]<event.size && row[1]<event.size &&
    row[2]>=-1 && row[2]<event.palette.length;
  if(d.revision!==event.revision+1 || !Array.isArray(d.cells) || d.cells.length>20 ||
    !d.cells.every(validRow) || !Number.isInteger(d.cooldown) || d.cooldown<1 ||
    d.cooldown>86400 || typeof d.fullBoard!=='boolean' ||
    !['active','paused','finished','archived'].includes(d.status)) return 'gap';
  return d;
}
