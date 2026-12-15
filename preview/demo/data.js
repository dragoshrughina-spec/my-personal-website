import { demoProfile } from './community-session.js';

const date = new Date().toISOString();
const comments = [{profile_username:'luna',profile_avatar:'🦊',body:'Я за крестики!'}];
const chats = {
  public:[{author_name:'Луна',author_username:'luna',author_avatar:'🦊',created_at:date,body:'Кто сыграет партию?'}],
  legend:[{author_name:'Орион',author_username:'orion',author_avatar:'🐻',created_at:date,body:'Тестовая комната легенд'}]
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
  if(body && p) chats[room].unshift({author_name:p.display_name,author_username:p.username,
    author_avatar:p.avatar,created_at:new Date().toISOString(),body:body.text});
  return body ? {sent:!!p} : {messages:chats[room]};
}
