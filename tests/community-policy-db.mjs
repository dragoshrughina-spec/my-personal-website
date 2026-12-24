// Local disposable PGlite database only. Never use a hosted database.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {install,alice,bobby,carol,unconfirmed,value,room} from './fixtures/rooms.mjs';
const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const one=(sql,args=[])=>value(db,sql,args);
const sql=async file=>db.exec(await readFile(new URL('../'+file,import.meta.url),'utf8'));
const migration=n=>sql('supabase/migrations/'+n+'.sql');
const policy='dsv-policy-2026-12-24.1';
const request=randomUUID(),post=randomUUID(),empty=randomUUID();
const as=async (role,actor=null)=>{
 await db.exec('reset role');
 await one("select set_config('test.uid',$1,false)",[actor||'']);
 await db.exec('set role '+role);
};
const call=(name,args=[])=>one('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args);
const status=()=>call('community_policy_status');
const accept=v=>call('community_policy_accept',[v||policy]);
const full=()=>room('create')(db);
const reject=(p,s)=>assert.rejects(p,new RegExp(s));
const admin=async(action)=>{
 await db.exec('reset role');
 return action();
};
try {
 await install(db);
 await db.exec("create or replace function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;");
 for(const n of ['20261216010000_pixel_battle','20261217010000_pixel_realtime','20261219200000_pixel_delivery_recovery','20261223000000_native_chess_match','20261224010000_native_chess_admission','20261224011000_native_chess_wakeup'])await migration(n);
 if(process.env.TELEGRAM_TEST_MIGRATION)await db.exec(await readFile(process.env.TELEGRAM_TEST_MIGRATION,'utf8'));
 else await migration('20261224133649_telegram_link_mvp');
 await migration('20261224135200_community_policy_gate');
 await db.query("insert into public.posts(id,title,body,published_at) values($1,'Fixture','Fixture',now())",[post]);

 // Default is OFF. Real prior account room writes and guest comments continue unchanged.
 await as('anon');assert.equal((await status()).enabled,false);
 await reject(accept(),'permission denied');
 await as('authenticated',alice);assert.equal((await status()).fullAccess,true);
 const prior=await full();assert.ok(prior.roomId);await room('cancel','xo',{id:prior.roomId})(db);
 await as('service_role');assert.equal(await call('submit_post_comment',[post,'Guest','legacy',false]),'approved');

 // An approved immutable policy version + explicit enable is required. Not provisioned -> fail closed.
 await admin(()=>db.exec("update private_community.policy_settings set enabled=true"));
 await as('authenticated',alice);
 assert.equal((await status()).acceptanceAvailable,false);
 await reject(accept(),'POLICY_VERSION_UNAVAILABLE');
 await reject(full(),'POLICY_REQUIRED');
 await admin(()=>db.exec("update private_community.policy_versions set approved_at=now(),document_sha256=repeat('a',64)"));
 await reject(db.exec("update private_community.policy_versions set document_sha256=repeat('x',64)"),'POLICY_VERSION_IMMUTABLE');
 for(const role of ['anon','authenticated'])for(const table of ['public.posts','public.post_comments','public.public_chat_messages','public.chat_applications'])
   assert.equal(await one("select has_table_privilege($1,$2,'INSERT')",[role,table]),false);
 await as('anon');assert.equal((await status()).fullAccess,false);
 await reject(accept(),'permission denied');
 await as('authenticated',unconfirmed);await reject(accept(),'AUTH_REQUIRED');
 await as('authenticated',alice);await reject(accept('bogus'),'POLICY_VERSION_UNAVAILABLE');
 assert.equal((await status()).accepted,false);

 // Authenticated users cannot bypass via old private implementations or table writes.
 for(const role of ['anon','authenticated','service_role']){
   await db.exec('reset role');
   assert.equal(await one("select has_table_privilege($1,'private_community.policy_acceptances','INSERT')",[role]),false);
   assert.equal(await one("select has_function_privilege($1,'private_community.policy_legacy_game_room(text,text,uuid,uuid,text,uuid)','EXECUTE')",[role]),false);
   assert.equal(await one("select count(*)::int from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private_community' and p.proname like 'policy_legacy_%' and has_function_privilege($1,p.oid,'EXECUTE')",[role]),0);
 }
 await as('authenticated',alice);
 for(const [query,args] of [
  ["select public.game_room('create','xo',null,null,null,$1)",[request]],
  ["select public.battleship('create')",[]],
  ["select public.friend_room($1)",[empty]],
  ["select public.play_friend_move($1,0,1)",[empty]],
  ["select public.chess_room('create','chess',null,null,null,$1)",[request]],
  ["select public.pixel_place($1,1,1,0,$2)",[empty,request]],
  ["select public.save_button_batch('fixture',1,$1)",[alice]],
  ["select public.friends_mvp('send','bobby')",[]]
 ])await reject(one(query,args),'POLICY_REQUIRED');
 await reject(one("insert into private_community.policy_acceptances(user_id,version) values($1,$2)",[alice,policy]),'permission denied');
 await as('service_role');
 assert.equal(await call('submit_post_comment',[post,'Guest','blocked',false]),'policy_required');
 assert.equal(await call('submit_profile_comment',[post,alice,'alice','blocked',false]),'policy_required');
 assert.equal(await call('send_community_chat_entry',[alice,false,'public','blocked',null]),false);
 await reject(call('chess_server_read',[empty,alice]),'POLICY_REQUIRED');
 await reject(call('chess_server_commit',[empty,alice,1,'{}']),'POLICY_REQUIRED');
 assert.equal(await call('submit_community_chat_application',[alice]),false);

 // Acknowledgement is self/version/date bound, idempotent, no optional consent inferred.
 await as('authenticated',alice);const accepted=await accept();
 assert.equal(accepted.userId,alice);assert.equal(accepted.accepted,true);
 assert.ok(Date.parse(accepted.acceptedAt)>0);assert.equal((await accept()).acceptedAt,accepted.acceptedAt);
 assert.equal(accepted.telegramLinked,false);assert.equal(accepted.fullAccess,false);
 await reject(full(),'TELEGRAM_REQUIRED');
 await reject(one("select public.friends_mvp('invite',null,$1,null,'games/tic-tac-toe-online.js')",[bobby]),'TELEGRAM_REQUIRED');
 const friends=await call('friends_mvp',['send','bobby']);assert.ok(friends.id);
 await as('authenticated',bobby);assert.equal((await status()).accepted,false);
 await as('service_role');
 assert.equal(await call('submit_profile_comment',[post,alice,'alice','terms only',false]),'approved');
 assert.equal(await call('send_community_chat_entry',[alice,false,'public','no Telegram',null]),false);

 // Existing Legends eligibility is separate. A legacy grant is not destroyed by the new gate.
 await admin(async()=>{
    await db.query("insert into private_community.account_manual_approvals(user_id) values($1)",[alice]);
    await db.query("insert into private_community.legend_members(user_id) values($1)",[alice]);
 });
 await as('service_role');const beforeLink=await call('community_chat_permissions',[alice]);
 assert.equal(beforeLink.legend_write,true);assert.equal(beforeLink.verified,false);
 assert.equal(await call('send_community_chat_entry',[alice,false,'legend','legacy',null]),true);
 // Only a synthetic, real link table entry. No Telegram call or phone supplied.
 await admin(()=>db.query("insert into private_community.telegram_links(user_id,telegram_subject) values($1,'fixture-sub-a')",[alice]));
 await as('authenticated',alice);assert.equal((await status()).fullAccess,true);
 const enabledRoom=await full();assert.ok(enabledRoom.roomId, JSON.stringify(enabledRoom));
 await as('service_role');const linked=await call('community_chat_permissions',[alice]);
 assert.equal(linked.application,'approved');assert.equal(linked.policyEnabled,true);
 assert.equal(await call('send_community_chat_entry',[alice,false,'public','linked',null]),true);
 assert.equal(await call('submit_community_chat_application',[alice]),false);
 // Revoke immediately on next call, while profile, privacy controls and prior acceptance survive.
 await admin(()=>db.query('delete from private_community.telegram_links where user_id=$1',[alice]));
 await as('authenticated',alice);assert.equal((await status()).accepted,true);assert.equal((await status()).fullAccess,false);
 await reject(full(),'TELEGRAM_REQUIRED');
 await call('friend_blocks',['list',null,null]);
 await call('community_my_support_requests');
 await admin(()=>db.exec("insert into private_community.policy_versions values('dsv-policy-next',now(),repeat('b',64)); update private_community.policy_settings set version='dsv-policy-next';"));
 await as('authenticated',alice);assert.equal((await status()).accepted,false);
 await reject(accept(),'POLICY_VERSION_UNAVAILABLE');
 await reject(full(),'POLICY_REQUIRED');
 await accept('dsv-policy-next');
 console.log('PASS policy disabled/enabled, self version acknowledgement, direct RPC enforcement, public chat/Legend separation, Friends/comments without Telegram, unlink and policy rotation');
}finally{await db.close();}
