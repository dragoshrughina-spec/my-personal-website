import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedBrowser } from './browser.mjs';

// Use an already built, isolated Preview. Only the SDK transport and identities
// are simulated. The page, shared session, facade and PostgreSQL RPC are real.
const [preview, engine, browser] = process.argv.slice(2);
const { PGlite } = await import(pathToFileURL(engine));
const db = new PGlite();
const ids = ['alice','bobby','carol'].map((_,i) => '00000000-0000-4000-8000-00000000000'+(i+1));
const allowed = new Set(['operation','handle','target','decision','game_id']);
const sdk = `
export function createClient(url) {
  if (url !== 'https://udsvbdusippbtoppkteq.supabase.co' || window.switchUser) throw Error('Unexpected client');
  let session = null, notify;
  window.switchUser = id => {
    session = id ? {user:{id}} : null;
    notify(id ? 'SIGNED_IN' : 'SIGNED_OUT',session);
  };
  return {
    auth:{
      getSession:async()=>{
        if(window.holdNextSession){
          window.holdNextSession=false;
          await new Promise(resolve=>{window.resumeSession=resolve});
        }
        return {data:{session}};
      },
      onAuthStateChange(fn){ notify=fn; fn('INITIAL_SESSION',session); return {data:{subscription:{unsubscribe(){}}}}; }
    },
    rpc:async(name,args)=>{
      const response=await window.localRpc(session.user.id,name,args);
      if(name==='friend_blocks' && window.pauseBlockRead && args.p_action==='list'){
        window.pauseBlockRead=false;
        await new Promise(resolve=>{window.returnBlocks=resolve});
      }
      return response;
    }
  };
}`;

try {
  await db.exec(`
    create role service_role; create role authenticated; create role anon;
    create schema auth; create schema private_community;
    create function auth.uid() returns uuid language sql as $$
      select current_setting('test.uid',true)::uuid
    $$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz,banned_until timestamptz);
    create table private_community.account_admin_state(user_id uuid primary key,blocked_at timestamptz);
    create table public.community_profiles(user_id uuid primary key,username text unique,display_name text,avatar text);
    alter table public.community_profiles enable row level security;
  `);
  for (const [i,id] of ids.entries()) {
    await db.query('insert into auth.users values ($1,now(),null)',[id]);
    await db.query("insert into public.community_profiles values($1,$2,$2,'🐾')",[id,['alice','bobby','carol'][i]]);
  }
  await db.exec(await readFile(new URL('../supabase/migrations/20261213000000_friends_mvp.sql',import.meta.url),'utf8'));
  await db.exec(await readFile('supabase/migrations/20261214000000_friend_rooms.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/20261214010000_friend_notifications.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/20261214020000_friends_abuse_and_room_lifecycle.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/20261215000000_friends_sender_quota.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/20261215010000_friend_match_records.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/20261215030000_friend_notification_settings.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/20261215050000_friend_blocks.sql','utf8'));
  await isolatedBrowser(browser, async page => {
    page.setDefaultTimeout(5000);
    const errors=[], methods=new Set();
    page.on('pageerror',e=>errors.push(e.message));
    await page.exposeFunction('localRpc',async(id,name,args)=>{
      assert.ok(ids.includes(id) && ['friends_mvp','friend_room','play_friend_move','friend_notifications','friend_notification_settings','friend_match_record','friend_blocks'].includes(name));
      const keys=Object.keys(args);
      if(name==='friends_mvp'){
        assert.ok(keys.every(k=>allowed.has(k)));
        methods.add(args.operation);
      } else if(name==='friend_blocks') {
        assert.ok(['block','list','unblock'].includes(args.p_action));
        assert.deepEqual(keys.sort(),args.p_action==='list'?['p_action']:['p_action','p_peer']);
      } else if(name==='friend_match_record') {
        assert.deepEqual(keys,['p_peer']);
      } else if(name==='friend_notification_settings') {
        assert.deepEqual(keys.sort(),keys.length ? ['p_friends','p_games'] : []);
      } else if(name==='friend_notifications') {
        assert.deepEqual([...keys].sort(),args.p_action==='read'?['p_action','p_id']:['p_action']);
      } else assert.deepEqual([...keys].sort(),name==='friend_room'?['p_invite_id']:['p_cell','p_invite_id','p_revision']);
      try {
        const data=await db.transaction(async tx=>{
          await tx.exec('set local role authenticated');
          await tx.query("select set_config('test.uid',$1,true)",[id]);
          const params=keys.map((key,i)=>key+' => $'+(i+1)).join(',');
          return (await tx.query('select public.'+name+'('+params+') as value',Object.values(args))).rows[0].value;
        });
        return {data,error:null};
      } catch(e) {
        if(e.code!=='P0001') throw e;
        return {data:null,error:{code:e.code,message:e.message}};
      }
    });
    const origin='http://127.0.0.1:8989';
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.href==='https://esm.sh/@supabase/supabase-js@2.117.2')
        return route.fulfill({body:sdk,contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'}});
      if(url.origin!==origin || !/^\/(friends\.html|(?:css|js)\/[\w-]+\.(?:css|js))$/.test(url.pathname)) return route.abort();
      return route.fulfill({path:join(preview,url.pathname.slice(1))});
    });
    await page.addInitScript(()=>localStorage.setItem('dragosvsegda-preview-config',
      JSON.stringify({ref:'udsvbdusippbtoppkteq',key:'sb_publishable_fixture'})));
    const see=(selector,text)=>page.locator(selector).filter({hasText:text}).first().waitFor();
    const click=(selector,text)=>page.locator(selector+' button').filter({hasText:text}).first().click();
    async function login(i) {
      await page.evaluate(id=>window.switchUser(id),ids[i]);
      await see('#friendsGlobalBanner','Раздел друзей готов');
    }
    await page.addInitScript(()=>Object.defineProperty(navigator,'language',{value:'ru-RU'}));
    await page.goto(origin+'/friends.html');
    await see('#friendsGlobalBanner','Требуется вход');
    assert.equal(methods.size,0);
    await login(0);
    // Switch while the original click is waiting for the shared client's getSession.
    await page.locator('#friendAlerts:not([hidden])').waitFor();
    await page.fill('#userSearchInput','@BOBBY');
    await page.click('#userSearchSubmit');
    await see('#userSearchResults','@bobby');
    await click('#userSearchResults','Профиль');
    assert.ok(await page.isVisible('#profileBlockButton'));
    await page.click('#profileDialogCloseBtn');
    await page.evaluate(()=>{window.holdNextSession=true});
    await click('#userSearchResults','Добавить');
    await page.waitForFunction(()=>typeof window.resumeSession==='function');
    await login(2);
    await page.evaluate(()=>{window.resumeSession();delete window.resumeSession;});
    await page.locator('#friendAlerts:not([hidden])').waitFor();
    assert.equal(methods.has('send'),false,'old click must never dispatch for the new user');
    assert.equal((await db.query('select count(*)::int n from private_community.friend_links')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int n from private_community.friend_notifications')).rows[0].n,0);
    assert.equal(await page.locator('#userSearchResults .friends-card').count(),0);
    await login(0);
    async function send() {
      await page.fill('#userSearchInput','@BOBBY');
      await page.click('#userSearchSubmit');
      await click('#userSearchResults','Добавить');
      await see('#outgoingRequestsList','@bobby');
    }
    await send();
    const duplicate=await page.evaluate(()=>window.DragosFriendsAPI.sendFriendRequest('bobby'));
    assert.equal(duplicate.error.code,'PAIR_EXISTS');
    await login(1);
    await see('#incomingRequestsList','@alice');
    await click('#incomingRequestsList','Профиль');
    await page.click('#profileBlockButton');
    await see('#profileBlockButton','Подтвердить блокировку');
    await page.click('#profileDialogCloseBtn');
    assert.equal((await db.query('select count(*)::int n from private_community.friend_blocks')).rows[0].n,0);
    await see('#friendAlertCount','1');
    await page.click('#friendAlerts');
    await see('#friendInboxList','@alice');
    await click('#friendInboxList','Заявка в друзья');
    await page.locator('#friendInbox').waitFor({state:'hidden'});
    assert.equal(await page.locator('#friendAlertCount').textContent(),'');
    await page.click('[data-friends-filter="all"]');
    await see('#friendsGlobalBanner','Раздел друзей готов');
    await click('#incomingRequestsList','Отклонить');
    await see('#countIncoming','0');
    await login(0);
    const cooled=await page.evaluate(()=>window.DragosFriendsAPI.sendFriendRequest('bobby'));
    assert.equal(cooled.error.code,'RATE_LIMITED');
    await db.exec("update private_community.friend_request_cooldowns set cooldown_until=clock_timestamp()-interval '1 second'");
    await send();
    await login(1);
    await click('#incomingRequestsList','Принять');
    await see('#friendsList','@alice');
    await login(0);
    await see('#friendsList','@bobby');
    await see('#friendAlertCount','1');
    await page.click('#friendAlerts');
    await see('#friendInboxList','Теперь вы друзья');
    await page.click('#friendReadAll');
    await see('#friendInboxStatus','Всё прочитано');
    await page.click('#friendPreferenceTitle');
    await page.locator('#notifyGames:enabled').waitFor();
    assert.equal(await page.isChecked('#notifyGames'),true);
    await page.uncheck('#notifyGames');
    await page.click('#friendPreferenceSave');
    await see('#friendPreferenceStatus','Настройки сохранены');
    await page.click('#friendInboxClose');
    await page.click('#friendAlerts');
    await page.click('#friendPreferenceTitle');
    await page.locator('#notifyGames:enabled').waitFor();
    assert.equal(await page.isChecked('#notifyGames'),false);
    assert.equal(await page.isChecked('#notifyFriends'),true);
    await page.click('#friendInboxClose');
    await page.selectOption('#inviteFriendSelect',ids[1]);
    await page.click('#quickGameInviteSubmit');
    await see('#outgoingGameInvites','@bobby');
    await login(1);
    await click('#incomingGameInvites','Принять');
    await see('#friendRoomStatus','ход соперника');
    await page.click('#friendRoomClose');
    await see('#incomingGameInvites','Согласие подтверждено');
    assert.equal((await db.query("select count(*)::int n from private_community.friend_notifications where kind='game_accepted'")).rows[0].n,0);
    await click('#incomingGameInvites','Открыть партию');
    await see('#friendRoomStatus','ход соперника');
    await login(0);
    assert.equal(await page.locator('#friendRoom').isVisible(),false);
    await click('#outgoingGameInvites','Открыть партию');
    const cell=n=>'#friendRoomBoard [data-cell="'+n+'"]';
    await see('#friendRoomStatus','Твой ход');
    await page.click(cell(4));
    await see(cell(4),'X');
    await login(1);
    assert.equal(await page.locator(cell(4)).textContent(),'');
    await click('#incomingGameInvites','Открыть партию');
    await see(cell(4),'X');
    await page.click(cell(0));
    await see(cell(0),'O');
    // Finish the match via the actual board, changing identities between moves.
    await page.setViewportSize({width:360,height:800});
    for (const [actor,position] of [[0,2],[1,1],[0,6]]) {
      await login(actor);
      await click(actor ? '#incomingGameInvites' : '#outgoingGameInvites','Открыть партию');
      await see('#friendRoomStatus','Твой ход');
      await page.click(cell(position));
      await see(cell(position),actor ? 'O' : 'X');
    }
    await see('#friendRoomRecord',/Wins 1|Победы 1/);
    assert.ok(await page.locator('#friendRoom').evaluate(d=>d.scrollWidth<=d.clientWidth));
    await page.click('#friendRoomClose');
    await login(1);
    await click('#friendsList','Профиль');
    await see('#profileMatches',/losses 1|поражения 1/);
    assert.ok(await page.locator('#friendProfileDialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
    await login(0);
    assert.equal(await page.locator('#profileMatches').textContent(),'');
    // First click only arms the action. A delayed getSession cannot write as the next user.
    await click('#friendsList','Профиль');
    await see('#profileMatches',/Wins 1|Победы 1/);
    await page.click('#profileBlockButton');
    await page.evaluate(()=>{window.holdNextSession=true});
    await page.click('#profileBlockButton');
    await page.waitForFunction(()=>typeof window.resumeSession==='function');
    await login(1);
    await page.evaluate(()=>{window.resumeSession();delete window.resumeSession;});
    assert.equal((await db.query('select count(*)::int n from private_community.friend_blocks')).rows[0].n,0);
    await page.setViewportSize({width:320,height:710});
    await click('#friendsList','Профиль');
    await see('#profileMatches',/losses 1|поражения 1/);
    await page.click('#profileBlockButton');
    await see('#profileDialogStatus','приостановит');
    assert.ok(await page.locator('#friendProfileDialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
    await page.click('#profileBlockButton');
    await see('#friendBlocksResult','Контакт заблокирован');
    await see('#friendsGlobalBanner','Раздел друзей готов');
    assert.equal(await page.locator('#countFriends').textContent(),'0');
    assert.equal(await page.locator('#countInvites').textContent(),'0');
    assert.equal(await page.locator('#profileDialogStatus').textContent(),'');
    assert.equal(await page.locator('#friendInboxList').textContent(),'');
    assert.equal(await page.locator('#friendsList').getByText('@alice').count(),0);
    assert.equal(await page.evaluate(async()=> (await window.DragosFriendsAPI.searchUsers('alice')).data.length),0);
    await page.click('#friendBlocksOpen');
    await see('#friendBlocksList','@alice');
    assert.ok(await page.locator('#friendBlocksDialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
    await login(0);
    assert.ok(await page.locator('#friendBlocksDialog').isHidden());
    assert.equal(await page.locator('#friendBlocksList').textContent(),'');
    assert.equal(await page.locator('#friendBlocksResult').textContent(),'');
    assert.equal(await page.locator('#countFriends').textContent(),'0');
    await page.click('#friendBlocksOpen');
    await see('#friendBlocksStatus','Блокировок нет');
    await login(1);
    await page.evaluate(()=>window.pauseBlockRead=true);
    await page.click('#friendBlocksOpen');
    await page.waitForFunction(()=>typeof window.returnBlocks==='function');
    await login(2);
    await page.evaluate(()=>window.returnBlocks());
    await page.click('#friendBlocksOpen');
    await see('#friendBlocksStatus','Блокировок нет');
    assert.equal(await page.locator('#friendBlocksList').textContent(),'');
    await login(1);
    await page.click('#friendBlocksOpen');
    await see('#friendBlocksList','@alice');
    await page.click('#friendBlocksList button');
    await see('#friendBlocksList button','Подтвердить снятие');
    await page.click('#friendBlocksList button');
    await see('#friendBlocksResult','Твоя блокировка снята');
    await see('#friendsList','@alice');
    assert.equal(await page.locator('#countInvites').textContent(),'1');
    await click('#friendsList','Профиль');
    await see('#profileMatches',/losses 1|поражения 1/);
    await page.click('#profileDialogCloseBtn');
    console.log('PASS block UI → SQL: confirmation, interrupted write, unblock, hidden lists, stale response, restored score, 320 px');
    await click('#friendsList','Удалить');
    await click('#friendsList','Подтвердить');
    await see('#countFriends','0');
    await see('#countInvites','0');
    await page.click('#friendAlerts');
    await see('#friendInboxList','@alice');
    await page.click('#friendPreferenceTitle');
    await page.locator('#notifyGames:enabled').waitFor();
    assert.equal(await page.isChecked('#notifyGames'),true,'second account has separate choices');
    await page.uncheck('#notifyFriends');
    await page.evaluate(()=>{window.holdNextSession=true});
    await page.click('#friendPreferenceSave');
    await page.waitForFunction(()=>typeof window.resumeSession==='function');
    await page.evaluate(()=>{window.switchUser(null);window.resumeSession();});
    assert.ok(await page.locator('#friendPreferenceOptions').isHidden());
    assert.equal(await page.locator('#friendPreferenceStatus').textContent(),'');
    assert.equal((await db.query('select count(*)::int n from private_community.friend_notification_preferences')).rows[0].n,1);
    assert.equal(await page.locator('#friendInbox').isVisible(),false);
    assert.equal(await page.locator('#friendInboxList').textContent(),'');
    assert.equal(await page.locator('#friendAlerts').isVisible(),false);
    await see('#friendsGlobalBanner','Требуется вход');
    assert.equal(methods.size,9);
    assert.deepEqual(errors,[]);
    console.log('PASS Preview UI → Friends API → local SQL, all nine methods, room creation, X/O moves, scores, notification settings, delivery/read and sign-out, three simulated identities including a switch before sending');
  });
} finally { await db.close(); }
