import { demoProfile } from './community-session.js';

const date = new Date().toISOString();
const comments = [{profile_username:'luna',profile_avatar:'🦊',body:'Я за крестики!'}];
const chats = {
  public:[{id:crypto.randomUUID(),author_name:'Луна',author_username:'luna',author_avatar:'🦊',created_at:date,body:'Кто сыграет партию?'}],
  legend:[{id:crypto.randomUUID(),author_name:'Орион',author_username:'orion',author_avatar:'🐻',created_at:date,body:'Тестовая комната легенд'}]
};
export async function requestPosts(){
  return {posts:[{id:'demo',title:'Партия на перемене 🎮',body:'Пока я пытался выиграть у бота, кнопка бессмысленности собрала ещё десять нажатий. А как у вас дела?',published_at:date}]};
}
export function photoUrl(){return '';}
export async function communityRequest(mode,{action}){
  if(mode!=='comments') throw Error('Доступны только тестовые комментарии');
  if(!action) return {comments};
  const p=demoProfile();
  comments.unshift({profile_username:p?.username,profile_avatar:p?.avatar,display_name:action.name||'Гость',body:action.text});
  return {status:'approved'};
}
export async function chatRequest(room,body){
  const p=demoProfile();
  if(room==='access') return {legend:!!p,verified:!!p,application:'approved'};
  const replyId=body?.reply_to ?? null;
  const parent=replyId ? chats[room].find(item=>item.id===replyId) : null;
  if (replyId && !parent) throw Object.assign(Error('Reply unavailable'),{status:409});
  if(body && p) chats[room].unshift({id:crypto.randomUUID(),author_name:p.display_name,author_username:p.username,
    author_avatar:p.avatar,created_at:new Date().toISOString(),body:body.text,reply_to:replyId,
    reply_name:parent?.author_name,reply_for_me:parent?.author_username===p.username,
    mentions_me:body.text.toLowerCase().split(/[^a-z0-9_@]+/).includes('@'+p.username)});
  return body ? {sent:!!p} : {messages:chats[room]};
}
