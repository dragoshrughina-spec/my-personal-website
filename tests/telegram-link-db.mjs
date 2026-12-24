// node tests/telegram-link-db.mjs /absolute/path/to/@electric-sql/pglite/dist/index.js
// Disposable PGlite only. No external database, accounts, or tokens.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const sql=async file=>db.exec(await readFile(new URL(file,import.meta.url),'utf8'));
const val=async(q,args=[]) => (await db.query('select '+q+' as result',args)).rows[0].result;
const [a,b,admin,unconfirmed,blocked]=Array.from({length:5},(_,i)=>'00000000-0000-4000-8000-00000000000'+(i+1));
async function elevated(fn){
  await db.exec('set role service_role');
  try{return await fn()}finally{await db.exec('reset role')}
}
const call=(name,args)=>elevated(()=>val('public.telegram_link_'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args));
const status=async actor=>(await call('status',[actor])).link;
const make=()=>({attempt:randomUUID(),digest:randomBytes(32).toString('hex'),nonce:randomBytes(32).toString('base64url'),verifier:randomBytes(32).toString('base64url')});
const start=async(actor,phone=false,replace=false,r=make())=>{
  const d=await call('start',[actor,r.attempt,r.digest,r.nonce,r.verifier,phone,replace]);
  assert.ok(Date.parse(d.expiresAt)>Date.now());return r;
};
const claim=async(actor,r)=>{
  const x=await call('claim',[actor,r.digest]);assert.equal(x.attemptId,r.attempt);assert.equal(x.nonce,r.nonce);assert.equal(x.verifier,r.verifier);return x;
};
const complete=(actor,r,subject,telegramId,username=null,mask=null)=>call('complete',[actor,r.attempt,subject,telegramId,username,mask]);
const reject=(promise,error)=>assert.rejects(promise,new RegExp(error));
try{
  await sql('fixtures/friends-auth.sql');await sql('../preview/schema.sql');await sql('fixtures/friends-schema.sql');
  await sql('../supabase/migrations/20261204000000_stage3_admin_roles_support.sql');
  await sql('../supabase/migrations/20261224133649_telegram_link_mvp.sql');
  for(const id of [a,b,admin,unconfirmed,blocked])await db.query('insert into auth.users(id,email_confirmed_at) values($1,$2)',[id,id===unconfirmed?null:new Date()]);
  await db.query("insert into private_community.account_admin_state(user_id,blocked_at,blocked_by,block_reason) values($1,now(),'synthetic','fixture')",[blocked]);
  const gate=actor=>val('private_community.telegram_link_active($1)',[actor]);
  assert.equal(await gate(a),false);
  assert.equal(await gate(null),false);
  for(const role of ['anon','authenticated','service_role']){
    assert.equal(await val("has_function_privilege($1,'private_community.telegram_link_active(uuid)','EXECUTE')",[role]),false);
  }
  const perms=(await db.query(`select proname,
    has_function_privilege('anon',p.oid,'EXECUTE') a,
    has_function_privilege('authenticated',p.oid,'EXECUTE') b,
    has_function_privilege('service_role',p.oid,'EXECUTE') s
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and proname like 'telegram_link_%'`)).rows;
  assert.equal(perms.length,8);assert.ok(perms.every(x=>!x.a&&!x.b&&x.s));
  const tables=(await db.query(`select relname,relrowsecurity,
    has_table_privilege('anon',c.oid,'SELECT') a,has_table_privilege('authenticated',c.oid,'SELECT') b,
    has_table_privilege('service_role',c.oid,'SELECT') s
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='private_community' and relname in ('telegram_links','telegram_link_attempts')`)).rows;
  assert.equal(tables.length,2);assert.ok(tables.every(x=>x.relrowsecurity&&!x.a&&!x.b&&!x.s));
  assert.equal(await val("(select count(*)::int from private_community.community_role_permissions where permission_id='accounts.telegram.read')"),0);
  console.log('PASS private RLS, no direct table grants, service-only RPC and no default admin permission');

  await reject(start(unconfirmed),'NOT_ELIGIBLE');await reject(start(blocked),'NOT_ELIGIBLE');
  let r=await start(a);await reject(start(a),'RATE_LIMITED');
  assert.equal((await claim(a,r)).phoneConsent,false);
  await reject(call('claim',[a,r.digest]),'STATE_EXPIRED');
  await reject(complete(a,r,'fixture-subject-a','101','alice','••••0123'),'INVALID');
  const first=(await complete(a,r,'fixture-subject-a','101','alice')).link;
  assert.deepEqual(Object.keys(first).sort(),['telegramId','username','linkedAt'].sort());
  assert.equal(await val('(select phone_masked is null and phone_consent_at is null and phone_verified_at is null from private_community.telegram_links where user_id=$1)',[a]),true);
  assert.equal((await status(a)).username,'alice');assert.equal(await status(b),null);
  assert.equal(await gate(a),true);assert.equal(await gate(b),false);
  await db.query("insert into private_community.account_admin_state(user_id,blocked_at,blocked_by,block_reason) values($1,now(),'synthetic','fixture')",[a]);
  assert.equal(await gate(a),false);
  await db.query("delete from private_community.account_admin_state where user_id=$1",[a]);
  assert.equal(await gate(a),true);

  await reject(start(a),'ALREADY_LINKED');
  console.log('PASS eligible self-only enrollment and one-time state; no contact data');

  await reject(start(b,true),'INVALID');
  assert.equal(await val('(select count(*)::int from private_community.telegram_link_attempts where user_id=$1)',[b]),0);
  let rb=await start(b,false);assert.equal((await claim(b,rb)).phoneConsent,false);
  await reject(complete(b,rb,'fixture-subject-b','102',null,'••••9876'),'INVALID');
  const bLink=(await complete(b,rb,'fixture-subject-b','102')).link;
  assert.deepEqual(Object.keys(bLink).sort(),['telegramId','username','linkedAt'].sort());assert.equal(bLink.username,null);
  await reject(db.query("update private_community.telegram_links set phone_masked='••••9876' where user_id=$1",[b]),'check constraint');
  // Both actors explicitly start independent replacements. Unique DB constraints
  // ensure either one wins the requested identity or receives the generic conflict.
  const [ra2,rb2]=[await start(a,false,true),await start(b,false,true)];
  await claim(a,ra2);await claim(b,rb2);
  await complete(a,ra2,'fixture-shared','103','alice2');
  await reject(complete(b,rb2,'fixture-shared','104'),'TELEGRAM_UNAVAILABLE');
  assert.equal((await status(b)).telegramId,'102'); // failed replacement preserves existing link.
  await call('abort',[b,rb2.attempt]);
  const rb3=await start(b,false,true);await claim(b,rb3);
  await reject(complete(b,rb3,'fixture-other','103'),'TELEGRAM_UNAVAILABLE');
  assert.equal((await status(b)).telegramId,'102');
  await call('abort',[b,rb3.attempt]);
  console.log('PASS duplicate OIDC subject AND numeric Telegram ID, failed replacement preserves original');

  // A late completion must not replace after unlink or a new start. Age the
  // fixture attempt to advance the cooldown without real waiting.
  const ra3=await start(a,false,true);await claim(a,ra3);
  await call('unlink',[a]);assert.equal(await status(a),null);
  await reject(complete(a,ra3,'late-fixture','105'),'STATE_EXPIRED');
  const ra4=await start(a,false);await claim(a,ra4);
  await db.query("update private_community.telegram_link_attempts set created_at=statement_timestamp()-interval '4 seconds',expires_at=statement_timestamp()+interval '4 minutes 56 seconds' where user_id=$1",[a]);
  const ra5=await start(a,false);
  await call('abort',[a,ra4.attempt]);await reject(complete(a,ra4,'late-new-start','106'),'STATE_EXPIRED');
  await claim(a,ra5);await complete(a,ra5,'fresh-fixture',null,null);
  assert.equal((await status(a)).telegramId,null);assert.equal(await gate(a),true);
  console.log('PASS unlink invalidates in-flight completion, new start invalidates old attempt, no numeric ID required');

  await reject(call('admin_status',[admin,'supabase_user',b]),'UNAUTHORIZED');
  await db.query("insert into private_community.community_roles(role_id,label) values('fixture.telegram','Fixture role')");
  await db.query("insert into private_community.community_role_permissions(role_id,permission_id) values('fixture.telegram','accounts.telegram.read')");
  await db.query("insert into private_community.community_user_roles(user_id,role_id,assigned_by) values($1,'fixture.telegram','fixture-owner')",[admin]);
  const profile=(await call('admin_status',[admin,'supabase_user',b])).link;
  assert.equal(profile.telegramId,'102');assert.deepEqual(Object.keys(profile).sort(),['telegramId','username','linkedAt'].sort());
  const owner=(await call('admin_status',['fixture-owner','firebase_owner',b])).link;assert.deepEqual(owner,profile);
  const audit=(await db.query("select actor_id,target_id,details from private_community.admin_audit_log where action_key='accounts.telegram.read' order by id")).rows;
  assert.equal(audit.length,2);assert.deepEqual(audit.map(x=>x.target_id),[b,b]);assert.ok(audit.every(x=>Object.keys(x.details).length===0));
  await db.query("delete from private_community.community_user_roles where user_id=$1",[admin]);
  await reject(call('admin_status',[admin,'supabase_user',b]),'UNAUTHORIZED');
  console.log('PASS explicit permission, admin-only profile metadata, audit actor/target only, revocation enforced');

  const exp=await start(a,false,true);
  await db.query("update private_community.telegram_link_attempts set created_at=statement_timestamp()-interval '10 minutes',expires_at=statement_timestamp()-interval '5 minutes' where user_id=$1",[a]);
  await reject(call('claim',[a,exp.digest]),'STATE_EXPIRED');assert.equal(await call('purge_expired',[5]),1);
  const before=(await status(a)).linkedAt;
  // Unlink does not delete credentials or other profiles; deleting a synthetic
  // auth user itself cascades only that account's optional link and attempts.
  await call('unlink',[a]);assert.equal(await status(a),null);assert.equal(await gate(a),false);
  assert.equal(await val("(select count(*)::int from auth.users where id=$1)",[a]),1);
  assert.ok(before);
  await db.query('delete from auth.users where id=$1',[b]);
  assert.equal(await val("(select count(*)::int from private_community.telegram_links where user_id=$1)",[b]),0);
  console.log('PASS expiration/purge, unlink leaves base Auth, account deletion cascade');
}finally{await db.close()}
