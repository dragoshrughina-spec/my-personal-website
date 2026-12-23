// Local PostgreSQL in WASM, synthetic roles. No auth secrets or cloud access.
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { migrations } from './fixtures/friends-migrations.mjs';

const {PGlite}=await import(pathToFileURL(process.argv[2]));
const db=new PGlite();
const sql=file=>readFile(file,'utf8').then(body=>db.exec(body));
const rows=async (s,args=[])=>(await db.query(s,args)).rows;
const value=async (s,args=[])=>(await rows('select '+s+' as val',args))[0].val;
const [a,b,c,d]=[1,2,3,4].map(i=>'00000000-0000-4000-8000-00000000000'+i);
const send=(id,room,body,parent=null)=>value(
  'public.send_community_chat_entry(account_id=>$1,room=>$2,message=>$3,p_reply=>$4,as_owner=>$5)',
  [id,room,body,parent,id===null]);
const feed=(id,room='public')=>rows(
  'select * from public.read_community_chat_feed(room=>$2,as_owner=>$3,account_id=>$1)',[id,room,id===null]);
const permissions=id=>value('public.community_chat_permissions($1)',[id]);
try {
  await sql('tests/fixtures/friends-auth.sql');
  await sql('preview/schema.sql');
  await sql('tests/fixtures/friends-schema.sql');
  for(const file of migrations) await sql('supabase/migrations/'+file);
  for(const [id,name] of [[a,'alice'],[b,'bobby'],[c,'carol'],[d,'dave']]){
    await db.query('insert into auth.users(id,email_confirmed_at) values ($1,now())',[id]);
    await db.query("insert into public.community_profiles(user_id,username,display_name,avatar) values ($1,$2,$2,'🐾')",[id,name]);
    if(id!==d) await db.query('insert into private_community.account_manual_approvals(user_id) values ($1)',[id]);
    if(id===a||id===b) await db.query('insert into private_community.legend_members(user_id) values ($1)',[id]);
    if(id!==c) await db.query("insert into public.chat_applications(user_id,status) values ($1,'approved')",[id]);
  }
  await db.exec("insert into private_community.community_roles(role_id,label) values ('read.only','Reader');"+
    "insert into private_community.community_role_permissions(role_id,permission_id) values ('read.only','chat.legend.read')");
  await db.query("insert into private_community.community_user_roles(user_id,role_id,assigned_by) values ($1,'read.only','fixture')",[c]);
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(send(null,'legend','forged'),/permission denied/);
    await assert.rejects(feed(null),/permission denied/);
    await assert.rejects(rows('select * from private_community.chat_mentions'),/permission denied/);
    await assert.rejects(rows('select author_id from public.public_chat_messages'),/permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  assert.equal((await permissions(c)).legend_write,false);
  assert.equal((await permissions(c)).legend,true);
  assert.equal((await permissions(a)).legend_write,true);
  assert.equal(await send(c,'public','no application'),false);
  assert.equal(await send(c,'legend','read only'),false);
  assert.equal(await send(d,'public','missing verification'),false);
  assert.equal(await send(a,'invalid','unknown'),false);
  assert.equal(await value("public.send_community_chat($1,false,'public','original')",[a]),true);
  const root=(await feed(a))[0];
  assert.equal(root.reply_to,null);
  assert.equal(root.is_mine,true);
  assert.equal((await feed(b))[0].is_mine,false);
  assert.equal(await send(a,'legend','secret'),true);
  const closed=(await feed(b,'legend'))[0];
  assert.equal(await send(b,'public','wrong room',closed.id),false);
  assert.equal(await send(b,'legend','wrong room',root.id),false);
  assert.equal(await send(b,'public','missing',c),false);
  assert.equal(await send(b,'public','Hey @CAROL! @carol test@alice.example @@dave',root.id),true);
  const response=(await feed(a))[0];
  assert.equal(response.reply_to,root.id);
  assert.equal(response.reply_name,'alice');
  assert.equal(response.reply_for_me,true);
  assert.equal(response.is_mine,false);
  assert.equal((await feed(b))[0].is_mine,true);
  assert.equal(response.mentions_me,false);
  assert.ok(!JSON.stringify(response).includes(a) && !JSON.stringify(response).includes(c));
  assert.equal((await feed(c))[0].mentions_me,true);
  assert.equal((await feed(c))[0].reply_for_me,false);
  assert.equal((await feed(d))[0].mentions_me,false);
  await db.exec('reset role');
  assert.equal(await value('(select count(*)::int from private_community.chat_mentions)'),1);
  await db.query("update public.community_profiles set username='renamed' where user_id=$1",[c]);
  await db.query("update public.community_profiles set username='carol' where user_id=$1",[b]);
  await db.exec('set role service_role');
  assert.equal((await feed(c))[0].mentions_me,true);
  assert.equal((await feed(b))[0].mentions_me,false);
  assert.equal((await feed(b))[0].is_mine,true,'owner remains the same after handle change');
  assert.equal((await feed(c))[0].is_mine,false);
  assert.equal(await send(b,'legend','@renamed',closed.id),true);
  assert.equal((await feed(a,'legend'))[0].reply_for_me,true);
  assert.equal((await feed(c,'legend'))[0].mentions_me,true);
  assert.deepEqual(await feed(d,'legend'),[]);
  assert.equal(await send(null,'legend','owner message'),true);
  const ownerPost=(await feed(a,'legend'))[0];
  assert.equal(ownerPost.is_mine,false);
  assert.equal((await feed(null,'legend'))[0].is_mine,true);
  assert.equal(await send(a,'legend','owner reply',ownerPost.id),true);
  assert.equal((await feed(null,'legend'))[0].reply_for_me,true);
  assert.equal((await feed(b,'legend'))[0].reply_for_me,false);
  assert.equal(await value("public.change_owner_profile('fixture',$1,true)",[a]),true);
  const linked=await feed(a,'legend');
  assert.equal(linked.find(row=>row.id===ownerPost.id).is_mine,true);
  assert.equal(linked[0].reply_for_me,true);
  assert.equal((await feed(null,'legend')).find(row=>row.id===closed.id).is_mine,true);
  assert.equal(await value("public.change_owner_profile('fixture',$1,false)",[a]),true);
  await db.exec('reset role');
  await db.query("update auth.users set banned_until=now()+interval '1 hour' where id=$1",[b]);
  await db.exec('set role service_role');
  assert.deepEqual(await feed(b,'legend'),[]);
  assert.equal(await send(b,'legend','blocked',closed.id),false);
  assert.equal(await send(b,'public','blocked',root.id),false);
  await db.exec('reset role;set role anon');
  assert.deepEqual((await rows('select reply_to from public.public_chat_messages where reply_to is not null')),[{reply_to:root.id}]);
  console.log('PASS chat SQL: grants, role vs legacy, application, ban, owner, room boundaries, reply target, private mentions and username reuse');
  if (process.argv[3]) {
    await db.exec('reset role;set role service_role');
    const { isolatedBrowser }=await import('./browser.mjs');
    const { installChat,base }=await import('./fixtures/local-chat.mjs');
    await isolatedBrowser(process.argv[3],async page=>{
      const errors=await installChat(page);
      await page.setViewportSize({width:320,height:710});
      await page.exposeFunction('chatRpc',async (identity,room,body)=>{
        const id={alice:a,reader:c,dave:d}[identity];
        if(!id) {
          assert.equal(room,'public');
          assert.equal(body,null);
          return {messages:await rows('select id,body,created_at,author_name,author_username,author_avatar,owner_message,reply_to from public.public_chat_messages order by created_at desc limit 50')};
        }
        if(room==='access') return permissions(id);
        if(body) return {sent:await send(id,room,body.text,body.reply_to)};
        return {messages:await feed(id,room)};
      });
      await page.addInitScript(()=>{
        Object.defineProperty(navigator,'language',{value:'ru'});
        window.fetch=async(url,init)=>{
          if(url.hostname!=='127.0.0.1') throw Error('unexpected host');
          return Response.json(await window.chatRpc(init.headers.get('Authorization')?.split(' ')[1],
            url.searchParams.get('room'),JSON.parse(init.body||'null')));
        };
      });
      await page.goto(base+'chats.html');
      const original=page.locator('#chatMessages li').filter({hasText:'original'});
      await original.locator('button.chat-answer').click();
      assert.match(await page.locator('#chatReplyLabel').textContent(),/original/);
      const input=page.locator('textarea');
      await input.fill('проверка @renamed <b>не HTML</b>');
      await page.locator('#chatSend [type=submit]').click();
      const reply=page.locator('#chatMessages li').filter({hasText:'проверка'});
      await reply.locator('strong.chat-personal').filter({hasText:'Ответ тебе'}).waitFor();
      assert.equal(await reply.locator('b').count(),0);
      assert.ok(await page.locator('#chatReply').isHidden());
      await reply.locator('.chat-parent').click();
      assert.equal(await original.evaluate(el=>el===document.activeElement),true);
      await original.locator('.chat-answer').click();
      await page.click('#chatCancelReply');
      assert.ok(await page.isHidden('#chatReply'));
      await page.evaluate(()=>window.sign('reader'));
      await reply.locator('strong.chat-personal').filter({hasText:'Тебя упомянули'}).waitFor();
      assert.doesNotMatch(await reply.textContent(),/Ответ тебе/);
      await page.locator('#chatRooms button').nth(1).click();
      await page.locator('#chatMessages').filter({hasText:'secret'}).waitFor();
      assert.ok(await page.isHidden('#chatSend'));
      assert.equal(await page.locator('.chat-answer').count(),0);
      await page.evaluate(()=>window.sign('dave'));
      await reply.waitFor();
      assert.equal(await reply.locator('strong.chat-personal').count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.evaluate(()=>window.sign(null));
      await reply.waitFor();
      assert.equal(await page.locator('li.for-me,li.chat-mine').count(),0);
      assert.equal(await page.locator('#chatRooms button').count(),1);
      assert.deepEqual(errors,[]);
      console.log('PASS local chat UI → PostgreSQL: reply jump, cancel, literal text, personal markers, read-only legend, guest, 320px');
    });
  }
} catch (e) {
  console.error(e.message.slice(0,220),e.stack?.match(/chat-replies.mjs:\d+/)?.[0]);
  process.exitCode=1;
} finally { await db.close(); }
