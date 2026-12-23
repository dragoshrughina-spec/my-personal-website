-- Read-only. Run as an operator on the selected Preview only; never via a player's browser.
-- Each boolean refers to installed catalog objects, not just migration history.
select gate,ready from (values
 ('01 confirmed-profile and friendship lookup', to_regprocedure('private_community.friend_card(uuid)') is not null),
 ('02 existing X/O board RPC', to_regprocedure('public.friend_room(uuid)') is not null),
 ('03 notification inbox', to_regprocedure('public.friend_notifications(text,uuid)') is not null),
 ('04 match-record prerequisite', to_regprocedure('private_community.record_friend_match()') is not null),
 ('05 block lock', to_regprocedure('private_community.friend_pair_lock(uuid,uuid)') is not null),
 ('06 Battleship engine', to_regprocedure('public.battleship(text,uuid,uuid,uuid,integer,jsonb,integer,integer)') is not null),
 ('07 unified authenticated entry', coalesce(has_function_privilege('authenticated',to_regprocedure('public.game_room(text,text,uuid,uuid,text,uuid)'),'execute'),false)),
 ('08 unified entry denies guests', coalesce(not has_function_privilege('anon',to_regprocedure('public.game_room(text,text,uuid,uuid,text,uuid)'),'execute'),false)),
 ('09 inbox authenticated', coalesce(has_function_privilege('authenticated',to_regprocedure('public.room_invites()'),'execute'),false)),
 ('10 notification mute support (recommended)', to_regprocedure('public.friend_notification_settings(boolean,boolean)') is not null)
) as checks(gate,ready) order by gate;
