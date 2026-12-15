// Ordered release chain used by both in-memory and multi-connection tests.
export const migrations = [
  '20261204000000_stage3_admin_roles_support.sql',
  '20261204010000_atomic_admin.sql',
  '20261206000000_expand_profile_avatars.sql',
  '20261206010000_owner_profile_comments.sql',
  '20261207000000_game_statistics.sql',
  '20261207010000_username_availability.sql',
  '20261213000000_friends_mvp.sql',
  '20261214000000_friend_rooms.sql',
  '20261214010000_friend_notifications.sql',
  '20261214020000_friends_abuse_and_room_lifecycle.sql',
  '20261215000000_friends_sender_quota.sql',
  '20261215010000_friend_match_records.sql',
  '20261215020000_admin_match_summaries.sql',
  '20261215030000_friend_notification_settings.sql',
  '20261215040000_chat_replies_and_mentions.sql',
  '20261215050000_friend_blocks.sql',
];
