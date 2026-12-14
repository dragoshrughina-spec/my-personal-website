// node tests/friends-schema.mjs /absolute/path/to/pglite/dist/index.js
// In-memory PostgreSQL only. Synthetic auth and pre-v4.1 schema, no hosted connection.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const { PGlite } = await import(pathToFileURL(process.argv[2]));
const db = new PGlite();
const sql = async (file) => db.exec(await readFile(new URL(file, import.meta.url), 'utf8'));
const rows = async (query, args=[]) => (await db.query(query,args)).rows;
const value = async (query,args=[]) => (await rows('select '+query+' as result',args))[0].result;
const migrations = [
  '20261204000000_stage3_admin_roles_support.sql',
  '20261204010000_atomic_admin.sql',
  '20261206000000_expand_profile_avatars.sql',
  '20261206010000_owner_profile_comments.sql',
  '20261207000000_game_statistics.sql',
  '20261207010000_username_availability.sql',
];
const [a,b,c] = [1,2,3].map(i=>'00000000-0000-4000-8000-00000000000'+i);
const login = async id => {
  await db.exec('reset role');
  await value("set_config('test.uid',$1,false)",[id]);
  await db.exec('set role authenticated');
};
const rpc = (operation, params={}) => {
  const keys = Object.keys(params);
  assert.ok(keys.every(k=>['target','handle','decision','game_id'].includes(k)));
  const args = ['operation => $1',...keys.map((key,i)=>key+' => $'+(i+2))];
  return value('public.friends_mvp('+args.join(',')+')',[operation,...Object.values(params)]);
};
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, created_at timestamptz,
      last_sign_in_at timestamptz, email_confirmed_at timestamptz, banned_until timestamptz,
      invited_at timestamptz, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select current_setting('test.uid',true)::uuid
    $$;
    grant usage on schema auth to anon,authenticated,service_role;
  `);
  await sql('../preview/schema.sql');
  await sql('fixtures/friends-schema.sql');
  for (const [id, name] of [[a,'alice'],[b,'bobby'],[c,'carol']]) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id]);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",[id,name]);
  }
  const profiles = () => rows('select * from public.community_profiles order by username');
  const initial = await profiles();
  for (const file of migrations) await sql('../supabase/migrations/'+file);
  await sql('../supabase/migrations/20261213000000_friends_mvp.sql');
  assert.deepEqual(await profiles(),initial);
  const [signature] = await rows(`
    select pronargs,pronargdefaults,proargnames,prosecdef,proconfig,
      has_function_privilege('anon',oid,'execute') as guest,
      has_function_privilege('authenticated',oid,'execute') as member
    from pg_proc where pronamespace='public'::regnamespace and proname='friends_mvp'`);
  assert.deepEqual(signature.proargnames,['operation','handle','target','decision','game_id']);
  assert.equal(signature.pronargdefaults,4);
  assert.equal(signature.prosecdef,true);
  assert.deepEqual(signature.proconfig,['search_path=""']);
  assert.equal(signature.guest,false);
  assert.equal(signature.member,true);
  await login(a);
  assert.equal((await profiles()).length,1);
  assert.equal(await value("public.available_community_username('BOBBY')"),false);
  assert.equal((await rpc('search',{handle:'@BOBBY'}))[0].userId,b);
  const request = await rpc('send',{handle:'bobby'});
  // PGlite serializes transactions. Do not treat these retries as a parallel client race.
  await login(b);
  await assert.rejects(rpc('send',{handle:'alice'}),/PAIR_EXISTS/);
  assert.equal((await rpc('requests'))[0].id,request.id);
  await rpc('respond',{decision:'accept',target:request.id});
  assert.equal((await rpc('friends'))[0].userId,a);
  const game_id='games/tic-tac-toe-online.js';
  const invite = await rpc('invite',{game_id,target:a});
  await login(c);
  assert.deepEqual(await rpc('invites'),[]);
  await assert.rejects(rpc('answer',{target:invite.id,decision:'accept'}),/NOT_FOUND/);
  await login(a);
  await rpc('answer',{decision:'accept',target:invite.id});
  await rpc('remove',{target:b});
  assert.deepEqual(await rpc('invites'),[]);
  await db.exec('reset role');
  assert.deepEqual(await profiles(),initial);
  console.log('PASS 4.1 schema + Friends, all nine named SQL calls, permissions, profile preservation');
} catch (error) {
  console.error(error.code, error.message.slice(0,260), error.stack?.match(/friends-schema.mjs:\d+/)?.[0]);
  process.exitCode=1;
} finally {
  await db.close();
}
