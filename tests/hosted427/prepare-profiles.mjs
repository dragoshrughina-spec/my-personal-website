// Opt-in: create only this run's two missing profiles via each user's own real Auth JWT.
import assert from 'node:assert/strict';
import {api,ref,ticketFromPipe} from './scope.mjs';
let who='preflight',step='ticket';
try{
 assert.ok(process.env.DSV427_PREVIEW_GO===ref+':4bcbf6c:qa-pair-only');
 const t=await ticketFromPipe();
 for(const [i,u] of t.players.entries()){
  who='AB'[i];let token;
  const call=async(method,path,body,prefer)=>{
    const url=new URL(path,api);assert.equal(url.origin,api);
    const r=await fetch(url,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{apikey:t.key,...token&&{Authorization:'Bearer '+token},...body&&{'Content-Type':'application/json'},...prefer&&{Prefer:prefer}},body:body?JSON.stringify(body):undefined});
    if(!r.ok){console.log('HTTP '+r.status+' ('+step+')');throw Error('request');}
    return r.status===204?null:r.json();
  };
  step='password-sign-in';const auth=await call('POST','/auth/v1/token?grant_type=password',{email:u.email,password:u.password});
  token=auth.access_token;
  step='confirmed-identity';const user=await call('GET','/auth/v1/user');assert.ok(user.id===u.id&&user.email===u.email&&user.email_confirmed_at);
  const select='/rest/v1/community_profiles?user_id=eq.'+u.id+'&select=user_id,display_name,username,avatar';
  const record={user_id:u.id,username:u.username,display_name:'QA '+t.run+' '+who,avatar:['🦊','🤖'][i]};
  try{
    step='assert-no-other-profile';let rows=await call('GET',select);
    if(rows.length===0){assert.ok(!process.argv[2],'Read-only checks cannot create a missing profile');step='insert-self-only';await call('POST','/rest/v1/community_profiles',record,'return=representation');}
    else{assert.equal(rows.length,1);assert.deepEqual(rows[0],record);}
    step='read-back-identity';rows=await call('GET',select);assert.deepEqual(rows,[record]);
    console.log('PASS '+who+': confirmed real Auth; own profile verified');
    if(process.argv[2]==='--handoff-check'){
      for(const [n,args] of [['battleship',{p_action:'list'}],['chess_home',{}],['room_invites',{}]]){
        step=n;const v=await call('POST','/rest/v1/rpc/'+n,args);
        if(n==='chess_home'){console.log(who,n,'current status='+(v.room?.status??'none')+' rating='+v.rating);}
        else if(n==='battleship'){
          const hist={};for(const row of v)hist[row.status]=(hist[row.status]||0)+1;
          console.log(who,n,'visible QA status counts='+JSON.stringify(hist));
        }else console.log(who,n,'items='+v.length);
      }
    }
    if(process.argv[2]==='--check'){
      for(const [n,args] of [['community_account_can_participate',{}],['friends_mvp',{operation:'friends'}],['room_invites',{}],['game_room',{p_action:'get',p_game:'xo',p_room:'00000000-0000-4000-8000-000000000001'}],['pixel_board',{p_event:null,p_since:2147483647}]]){
        step=n;try{const result=await call('POST','/rest/v1/rpc/'+n,args);const value=typeof result==='boolean'?result:Array.isArray(result)?'items='+result.length:n==='pixel_board'?(result?'status='+result.status+' cooldown='+result.cooldown:'no-event'):String(result?.error||result?.status||'object').slice(0,40);console.log(who,n,value);}catch{console.log(who,n,'unavailable');}
      }
    }
  } finally {step='signout';await fetch(api+'/auth/v1/logout?scope=local',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{apikey:t.key,Authorization:'Bearer '+token}}).catch(()=>{});token=null;}
 }
}catch{console.error('BLOCKED '+who+' '+step);process.exitCode=1;}
