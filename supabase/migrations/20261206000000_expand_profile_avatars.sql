-- Expand the profile avatar allowlist without rewriting any profiles.
begin;

alter table public.community_profiles
  drop constraint community_profiles_avatar_check,
  add constraint community_profiles_avatar_check check (avatar in (
    '🐾', '😺', '🐶', '🦊', '🐺', '🐻', '🐼', '🐸', '🦉', '🐧', '🐰', '🐯', '🦁', '🐨', '🐹', '🦝', '🐙', '🦋',
    '👻', '💀', '👽', '🤖', '👾', '😈', '🎃', '🐉', '🦄', '🧙', '🧛', '🧟',
    '🌙', '⭐', '☀️', '🌍', '🪐', '☄️', '🔥', '⚡', '❄️', '🌈', '🍀', '🌸',
    '🎮', '🎸', '🎵', '🎧', '🎲', '🎯', '♟️', '🏆', '🚀', '💎', '🍕', '🍓',
    '😎', '😇', '😂', '🥶', '🥸', '🤡', '🗿', '😴', '🤔', '🥰', '🤠', '😏'
  ));

commit;
