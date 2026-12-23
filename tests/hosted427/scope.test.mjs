import test from 'node:test';
import assert from 'node:assert/strict';
import {allowedHTTP,websocketOK,bodyOK,validateTicket,ui,ref,api} from './scope.mjs';
const run='1a2b3c4d5e6f', players=['a','b'].map((s,i)=>({id:'00000000-0000-4000-8000-00000000000'+i,email:'dsvqa-'+run+'-'+s+'@example.invalid',username:'qa'+run+s,password:'0123456789012345678'+i}));
const ticket={project:ref,run,key:'sb_publishable_TEST',players},job={self:players[0],peer:players[1],rooms:new Set(['room']),invites:new Set(['invite']),codes:new Set(['000045']),requests:new Set(['pair'])};
test('offline makes no remote HTTP or WS calls; local GET only',()=>{
  assert.ok(allowedHTTP(ui+'/chess.html','GET',false));assert.ok(!allowedHTTP(ui+'/x','POST',false));
  assert.ok(!allowedHTTP(api+'/auth/v1/user','GET',false));assert.ok(!websocketOK('wss://'+ref+'.supabase.co/realtime/v1/websocket',false));});
test('project and methods are fixed, no production/keys/admin/SQL/Pixel write',()=>{
  for(const url of ['https://evil.invalid/x',api+'.evil.invalid/auth/v1/user','https://user@'+ref+'.supabase.co/auth/v1/user',api+'/auth/v1/admin/users',api+'/rest/v1/rpc/pixel_place',api+'/functions/v1/site-posts?mode=pixel-place','https://ndnmdnm.firebaseio.com/x'])assert.ok(!allowedHTTP(url,'POST',true));
  assert.ok(allowedHTTP(api+'/rest/v1/rpc/pixel_board','POST',true));assert.ok(!allowedHTTP(api+'/rest/v1/community_profiles','PATCH',true));});
test('live switches cannot admit real accounts, duplicate users or service keys',()=>{
  assert.ok(validateTicket(ticket));for(const wrong of [{...ticket,key:'sb_secret_dummy'},{...ticket,players:[players[0],players[0]]},{...ticket,project:'elsewhere'},{...ticket,players:[{...players[0],email:'user@example.com'},players[1]]}])assert.throws(()=>validateTicket(wrong));});
test('writes only the two QA people and observed game/request identifiers',()=>{
  const auth=api+'/auth/v1/token?grant_type=password',friends=api+'/rest/v1/rpc/friends_mvp',room=api+'/rest/v1/rpc/game_room',edge=api+'/functions/v1/site-posts?mode=chess-match';
  assert.ok(!bodyOK(auth,{email:players[1].email},job));assert.ok(bodyOK(auth,{email:players[0].email},job));
  assert.ok(!bodyOK(friends,{operation:'send',handle:'not-qa'},job));assert.ok(bodyOK(friends,{operation:'send',handle:players[1].username},job));
  assert.ok(!bodyOK(friends,{operation:'respond',target:'other',decision:'accept'},job));assert.ok(!bodyOK(room,{p_game:'xo',p_action:'join',p_code:'999999'},job));
  assert.ok(bodyOK(room,{p_game:'xo',p_action:'join',p_code:'000045'},job));assert.ok(!bodyOK(edge,{action:'move',room:'other'},job));
  assert.ok(bodyOK(edge,{action:'move',room:'room'},job));assert.ok(!bodyOK(api+'/rest/v1/rpc/play_friend_move',{p_invite_id:'other'},job));});
test('WS accepts only exact project Realtime socket',()=>{
  assert.ok(websocketOK('wss://'+ref+'.supabase.co/realtime/v1/websocket?vsn=1.0.0',true));for(const u of ['ws://'+ref+'.supabase.co/realtime/v1/websocket','wss://other.supabase.co/realtime/v1/websocket','wss://'+ref+'.supabase.co/x'])assert.ok(!websocketOK(u,true));});
