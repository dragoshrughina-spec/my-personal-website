-- Preview only. Requires the previously verified private HTTP wrapper and Vault.
-- This file does not create or activate a scheduled job.
begin;
create table pixel_preview_http.recovery_state (
  singleton boolean primary key default true check (singleton),
  failures integer not null default 0 check (failures between 0 and 5),
  retry_at timestamptz,
  last_failure timestamptz
);
alter table pixel_preview_http.recovery_state enable row level security;
revoke all on pixel_preview_http.recovery_state from public, anon, authenticated, service_role, authenticator;
insert into pixel_preview_http.recovery_state default values;

create function pixel_preview_http.recover_due() returns jsonb
language plpgsql security invoker set search_path='' as $tick$
declare
  state pixel_preview_http.recovery_state;
  receipt jsonb;
begin
  if current_user <> 'postgres' then raise insufficient_privilege; end if;
  if not pg_try_advisory_xact_lock(42879,105) then return '{"state":"busy"}'; end if;
  select * into strict state from pixel_preview_http.recovery_state where singleton;
  if state.failures=5 then
    -- Still retire exhausted leases locally; never trigger another HTTP call.
    perform private_community.pixel_delivery_due();
    return '{"state":"suspended"}';
  end if;
  if state.retry_at>clock_timestamp() then return '{"state":"backoff"}'; end if;
  if not private_community.pixel_delivery_due() then return '{"state":"idle"}'; end if;

  -- The worker uses another transaction. Do not hold any live envelope locks
  -- across HTTP. No access to pg_net or caller-defined request parameters.
  begin
    receipt:=pixel_preview_http.run_drain();
    if (receipt->>'status')::integer is distinct from 200 or
       not coalesce((receipt->>'claimed')::integer between 0 and 16 and
          (receipt->>'claimed')::integer=(receipt->>'acked')::integer,false)
    then raise exception 'Incomplete delivery'; end if;
  exception when others then
    -- A failure before the first lease (e.g. HTTP 401) also has a hard cap.
    -- Never store exception details, payloads, URLs or headers.
    update pixel_preview_http.recovery_state
       set failures=failures+1,last_failure=clock_timestamp(),
           retry_at=clock_timestamp()+make_interval(mins=>1<<failures)
     where singleton;
    return jsonb_build_object('state','failed','failures',state.failures+1);
  end;
  if state.failures>0 then
    update pixel_preview_http.recovery_state set failures=0,retry_at=null where singleton;
  end if;
  return jsonb_build_object('state','complete','claimed',(receipt->>'claimed')::int,
                            'acked',(receipt->>'acked')::int);
end $tick$;
revoke all on function pixel_preview_http.recover_due() from public,anon,authenticated,service_role,authenticator;
grant execute on function pixel_preview_http.recover_due() to postgres;
commit;
