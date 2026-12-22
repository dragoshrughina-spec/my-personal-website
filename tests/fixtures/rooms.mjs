// Synthetic identities and disposable databases only. Never read a connection URL.
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {migrations} from './friends-migrations.mjs';

export const [alice,bobby,carol,david,unconfirmed]=Array.from({length:5},()=>randomUUID());
export async function install(db, beforePreview) {
  const file=path=>readFile(new URL('../../'+path,import.meta.url),'utf8');
  const run=sql=>db.exec ? db.exec(sql) : db.query(sql);
  for(const path of ['tests/fixtures/friends-auth.sql','preview/schema.sql','tests/fixtures/friends-schema.sql',
    ...[...migrations,'20261220010000_battleship.sql'].map(name=>'supabase/migrations/'+name)]) {
    await run(await file(path));
  }
  for(const [i,id] of [alice,bobby,carol,david,unconfirmed].entries()) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,$2)',[id,id===unconfirmed?null:new Date()]);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [id,['alice','bobby','carol','david','eve'][i]]);
  }
  await beforePreview?.();
  for(const name of ['001_engines','002_admission']) await run(await file('preview/rooms/'+name+'.sql'));
}

export const value=async(db,sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
export const room=(action,game='xo',{id,peer,code,request=action==='get'?null:randomUUID()}={})=>
  db=>value(db,'select public.game_room($1,$2,$3,$4,$5,$6)',[action,game,id??null,peer??null,code??null,request]);
