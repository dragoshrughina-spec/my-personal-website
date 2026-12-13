begin;
create table private_community.admin_commands(
 request_id uuid primary key, actor text not null, kind text not null, operation text not null,
 fingerprint text not null, result jsonb
);
create table private_community.admin_outbox(
 request_id uuid primary key references private_community.admin_commands,
 payload jsonb not null, status text not null default 'pending' check(status in ('pending','sending','done')),
 claimed_at timestamptz, finished_at timestamptz
);
alter table private_community.admin_commands enable row level security;
alter table private_community.admin_outbox enable row level security;
create unique index admin_pending_invite_email on private_community.admin_outbox(lower(payload->>'email'))
where status<>'done' and payload ? 'email';
revoke all on private_community.admin_commands, private_community.admin_outbox from public,anon,authenticated,service_role;

create function public.admin_command(k uuid,actor text,kind text,op text,args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare prior private_community.admin_commands; v_result jsonb:='true'; ok boolean:=true;
 target text:=args->>'id'; typ text:='user'; details jsonb:='{}'; reason text:=args->>'reason';
 uid uuid; perms text[]; sig text:=encode(sha256(convert_to(args::text,'UTF8')),'hex');
begin
 if kind='supabase_user' then
   if op not in ('comment.hidden','comment.approved','comment.rejected') or not private_community.has_permission(actor::uuid,
     case when op='comment.hidden' then 'comments.delete_any' else 'comments.moderate' end) then raise insufficient_privilege; end if;
 elsif kind is distinct from 'firebase_owner' or actor is distinct from 'j8tdNlMHZjPpkNWJLch9F2l5TCw1' then raise insufficient_privilege; end if;
 insert into private_community.admin_commands values(k,actor,kind,op,sig,null) on conflict do nothing;
 if not found then
   select * into strict prior from private_community.admin_commands where request_id=k;
   if (prior.actor,prior.kind,prior.operation,prior.fingerprint) is distinct from (actor,kind,op,sig) then raise exception 'Command key conflict'; end if;
   return prior.result;
 end if;
 case op
 when 'role.saved','role.archived' then
   typ:='role'; target:=coalesce(target,'custom.'||k);
   ok:=public.admin_save_role(target,args->>'label',args->>'color',coalesce(args->>'description',''),(args->>'position')::int,op='role.archived');
   if ok and args ? 'permissions' then
     select array(select jsonb_array_elements_text(args->'permissions')) into perms;
     ok:=public.admin_set_role_permissions(target,perms);
     if ok and not public.admin_append_audit(actor,kind,'role.permissions.changed','role',target,null,
       jsonb_build_object('permissions',perms)) then raise exception 'Invalid audit event'; end if;
   end if;
   v_result:=to_jsonb(target);
 when 'role.permissions.changed' then
   typ:='role'; select array(select jsonb_array_elements_text(args->'permissions')) into perms;
   ok:=public.admin_set_role_permissions(target,perms); details:=jsonb_build_object('permissions',perms);
 when 'role.assigned','role.revoked' then
   details:=jsonb_build_object('role_id',args->>'role_id');
   if op='role.assigned' then ok:=public.admin_assign_role(target::uuid,args->>'role_id',actor);
   else ok:=public.admin_revoke_role(target::uuid,args->>'role_id'); end if;
 when 'account.blocked','account.restored' then
   ok:=public.admin_block_community_user(target::uuid,actor,reason,op='account.blocked');
   update auth.users set banned_until=case when op='account.blocked' then now()+interval '100 years' else null end where id=target::uuid;
 when 'account.manually_approved','account.manual_approval_revoked' then
   perform public.set_community_manual_approval(target::uuid,op='account.manually_approved');
 when 'chat.access.changed' then
   ok:=public.manage_community_chat_access(target::uuid,args->>'change'); details:=jsonb_build_object('change',args->>'change');
 when 'support.requested' then
   select array(select jsonb_array_elements_text(args->'scopes')) into perms;
   uid:=public.admin_create_support_request(target::uuid,actor,perms); ok:=uid is not null;
   v_result:=to_jsonb(uid); details:=jsonb_build_object('scopes',perms,'support_request_id',uid);
 when 'support.completed' then typ:='support_request'; ok:=public.admin_end_support_request(target::uuid,actor,'completed');
 when 'support.profile.updated' then
   v_result:=public.admin_update_supported_profile(target::uuid,actor,args->'values'); ok:=v_result is not null;
 when 'comment.approved','comment.rejected' then typ:='comment'; ok:=public.review_post_comment(target::uuid,op='comment.approved');
 when 'comment.hidden' then typ:='comment'; update public.post_comments set status='rejected' where id=target::uuid and status='approved'; ok:=found;
 when 'post.saved','post.published' then
   typ:='post';
   if target is null then
     insert into public.posts(title,body,published_at) values(args->>'title',args->>'body',case when op='post.published' then now() end) returning id into uid;
     target:=uid::text;
   else
     update public.posts set title=args->>'title',body=args->>'body',published_at=case when op='post.published' then coalesce(published_at,now()) else published_at end where id=target::uuid; ok:=found;
   end if;
   v_result:=to_jsonb(target);
 when 'post.archived','post.restored' then
   typ:='post'; update public.posts set archived_at=case when op='post.archived' then now() end where id=target::uuid and published_at is not null; ok:=found; v_result:=to_jsonb(target);
 when 'account.invite_requested','post.photo.requested' then
   if op='post.photo.requested' then
     perform 1 from public.posts where id=target::uuid for update;
     if not found then raise exception 'Post unavailable'; end if;
     if (select count(*) from public.post_photos where post_id=target::uuid)
        +(select count(*) from private_community.admin_outbox where status<>'done'
          and payload ? 'photo_bytes' and payload->>'id'=target)>=8 then raise exception 'Photo limit reached'; end if;
   end if;
   if op='account.invite_requested' and exists(select from auth.users where lower(email)=lower(args->>'email')) then
     raise exception 'Account already exists';
   end if;
   insert into private_community.admin_outbox(request_id,payload) values(k,args);
   typ:=case when op='post.photo.requested' then 'post' else 'user' end;
 else raise exception 'Unknown administrative operation';
 end case;
 if not coalesce(ok,false) then raise exception 'Operation unavailable'; end if;
 if op<>'support.profile.updated' and not public.admin_append_audit(actor,kind,op,typ,target,reason,details) then raise exception 'Invalid audit event'; end if;
 update private_community.admin_commands c set result=v_result where c.request_id=k;
 return v_result;
end;
$$;
revoke all on function public.admin_command(uuid,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.admin_command(uuid,text,text,text,jsonb) to service_role;

-- Only the successful claimant may dispatch. Uncertain mail deliveries stay claimed.
create function public.admin_claim_delivery(k uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin
 update private_community.admin_outbox set status='sending',claimed_at=now() where request_id=k
   and (status='pending' or (payload ? 'photo_bytes' and status='sending' and claimed_at<now()-interval '2 minutes'));
 return found;
end;
$$;
create function public.admin_finish_delivery(k uuid,account_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare job private_community.admin_outbox; cmd private_community.admin_commands; pos integer; target text;
begin
 select * into strict job from private_community.admin_outbox where request_id=k for update;
 select * into strict cmd from private_community.admin_commands where request_id=k;
 if job.status='done' then return cmd.result; end if;
 if job.status<>'sending' then raise exception 'Unclaimed delivery'; end if;
 if cmd.operation='account.invite_requested' then
   select id::text into strict target from auth.users where (account_id is null or id=account_id)
     and lower(email)=lower(job.payload->>'email') and invited_at>=job.claimed_at;
   perform public.set_community_manual_approval(target::uuid,true);
   if not public.admin_append_audit(cmd.actor,cmd.kind,'account.invited','user',target,null,'{"manual_approval":true}') then raise exception 'Invalid audit'; end if;
 elsif cmd.operation='post.photo.requested' then
   target:=job.payload->>'id';
   perform 1 from public.posts where id=target::uuid for update;
   select min(n) into pos from generate_series(0,7) n where not exists(select from public.post_photos p where p.post_id=target::uuid and p.position=n);
   if pos is null then raise exception 'Photo limit reached'; end if;
   insert into public.post_photos(post_id,position,cloudinary_public_id,alt_text) values(target::uuid,pos,'site-posts/'||k,job.payload->>'alt');
   if not public.admin_append_audit(cmd.actor,cmd.kind,'post.photo.attached','post',target,null,jsonb_build_object('position',pos)) then raise exception 'Invalid audit'; end if;
 else raise exception 'Unsupported delivery'; end if;
 update private_community.admin_outbox set status='done',payload='{}',finished_at=now() where request_id=k;
 update private_community.admin_commands set result='{"done":true}' where request_id=k;
 return '{"done":true}';
end;
$$;
revoke all on function public.admin_claim_delivery(uuid),public.admin_finish_delivery(uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_claim_delivery(uuid),public.admin_finish_delivery(uuid,uuid) to service_role;
create function public.admin_pending_delivery() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('key',o.request_id,'status',o.status,'payload',o.payload,'op',c.operation)
 from private_community.admin_outbox o join private_community.admin_commands c using(request_id)
 where status='pending' or (status='sending' and claimed_at<now()-interval '2 minutes' and
   (payload ? 'photo_bytes' or exists(select from auth.users u where lower(u.email)=lower(payload->>'email') and u.invited_at>=claimed_at)))
 order by claimed_at nulls first,request_id limit 1;
$$;
revoke all on function public.admin_pending_delivery() from public,anon,authenticated;
grant execute on function public.admin_pending_delivery() to service_role;
commit;
