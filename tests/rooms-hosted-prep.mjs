// Throwaway cluster only. No Supabase project, real accounts or connection strings.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {withLocalPostgres} from './fixtures/local-postgres.mjs';
import {migrations} from './fixtures/friends-migrations.mjs';
const text=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
const unified=await text('supabase/migrations/20261223124927_unified_xo_battleship_rooms.sql');
const checklist=await text('preview/rooms/hosted-preflight.sql');
const match='20261215010000_friend_match_records.sql';
const battle='20261220010000_battleship.sql';
await withLocalPostgres(process.argv[2],process.argv[3],async db=>{
  const run=async f=>db.query(await text(f));
  for(const f of ['tests/fixtures/friends-auth.sql','preview/schema.sql','tests/fixtures/friends-schema.sql'])await run(f);
  // Match the known Preview sequence; purposefully leave out admin summaries,
  // notification settings, chat migrations, matches and Battleship.
  for(const f of migrations.filter(f=>f<= '20261215000000_friends_sender_quota.sql' || f.includes('friend_blocks')))await run('supabase/migrations/'+f);
  const gates=async()=> (await db.query(checklist)).rows.map(g=>g.ready);
  assert.deepEqual(await gates(),[true,true,true,false,true,false,false,false,false,false]);
  for(const [expected,next] of [['friend_match_records',match],['battleship',battle]]){
    await assert.rejects(db.query(unified),e=>e.message.includes('ROOMS_PREREQUISITE:')&&e.message.includes(expected));
    await db.query('rollback');
    assert.equal((await db.query("select to_regclass('private_community.room_codes') as relation")).rows[0].relation,null);
    await run('supabase/migrations/'+next);
  }
  await db.query(unified);
  assert.deepEqual(await gates(),[true,true,true,true,true,true,true,true,true,false]);
  const v=(await db.query('show server_version')).rows[0].server_version;
  console.log('PASS PostgreSQL',v,'two prerequisite failures rolled back, then minimum migration chain and 10 catalog checks');
});
