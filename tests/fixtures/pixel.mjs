import { readFile } from 'node:fs/promises';
import { migrations } from './friends-migrations.mjs';

export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
export const scalar = async (db, sql, args=[]) => Object.values((await db.query(sql,args)).rows[0])[0];
export const place = (db, event, request, x=0, y=0, color=1) => scalar(db,
  'select public.pixel_place(p_event => $1,p_request => $2,p_x => $3,p_y => $4,p_color => $5)',
  [event, id(request), x, y, color]);
export const board = (db, event=null, since=null) => scalar(db,
  'select public.pixel_board(p_event => $1,p_since => $2)', [event,since]);
export const stats = (db, event, limit=3) => scalar(db,
  'select public.pixel_stats(p_event => $1,p_limit => $2)', [event,limit]);

export async function setupPixel(db) {
  const exec = sql => db.exec ? db.exec(sql) : db.query(sql);
  const chain = [...migrations,'20261216010000_pixel_battle.sql','20261217010000_pixel_realtime.sql','20261219200000_pixel_delivery_recovery.sql'];
  for (const name of ['friends-auth.sql','../../preview/schema.sql','friends-schema.sql',
    ...chain.map(file=>'../../supabase/migrations/'+file)]) {
    await exec(await readFile(new URL(name,import.meta.url),'utf8'));
  }
  for (let n=1; n<=6; n++) {
    await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id(n)]);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values($1,$2,$2,'🐾')",
      [id(n),'pixeltest'+n]);
  }
}
