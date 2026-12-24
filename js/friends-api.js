import { client } from './community-session.js';

import { friendsRpc, observeFriendsAuth } from './friend-session.js';

if (client) observeFriendsAuth(client);

const errors = new Set(['POLICY_REQUIRED','TELEGRAM_REQUIRED','PROFILE_REQUIRED','INVALID_USERNAME','SELF_REQUEST','PAIR_EXISTS',
  'NOT_FOUND','INVALID_DECISION','INVALID_GAME','INVITE_PENDING','EXPIRED','RATE_LIMITED']);
const fail = code => ({ ok:false, data:null, error:{ code } });
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

async function call(operation, args = {}, rpc = 'friends_mvp') {
  if (Object.values(args).some(value => typeof value !== 'string') ||
      ('target' in args && !uuid.test(args.target))) return fail('INVALID_INPUT');
  try {
    const { data, error } = await friendsRpc(client, rpc, operation ? { operation, ...args } : args);
    if (error) {
      if (error.code === 'P0001' && errors.has(error.message)) return fail(error.message);
      if (['PGRST301','PGRST303','42501'].includes(error.code)) return fail('AUTH_REQUIRED');
      return fail('REQUEST_FAILED');
    }
    return { ok:true, data, error:null };
  } catch (error) {
    if (error?.code === 'AUTH_REQUIRED') return fail('AUTH_REQUIRED');
    return fail('REQUEST_FAILED');
  }
}

function privacy(action, value) {
  const args = { p_action:action };
  if (action !== 'list' || value !== undefined) {
    if (typeof value !== 'string' || !uuid.test(value)) return Promise.resolve(fail('INVALID_INPUT'));
    args[action === 'list' ? 'p_after' : 'p_peer'] = value.toLowerCase();
  }
  return call(null, args, 'friend_blocks');
}

export const DragosFriendsAPI = Object.freeze({
  listBlockedUsers: after => privacy('list', after),
  blockUser: peer => privacy('block', peer),
  unblockUser: peer => privacy('unblock', peer),
  getMatchRecord: peer => peer !== undefined && !uuid.test(String(peer)) ? Promise.resolve(fail('INVALID_INPUT'))
    : call(null, peer === undefined ? {} : {p_peer:peer}, 'friend_match_record'),
  searchUsers: handle => call('search', { handle }),
  listFriends: () => call('friends'),
  listFriendRequests: () => call('requests'),
  sendFriendRequest: handle => call('send', { handle }),
  respondToFriendRequest: (target, decision) => call('respond', { target, decision }),
  removeFriend: target => call('remove', { target }),
  listGameInvites: () => client?.roomAdmission==='game_room' ? call(null,{},'room_invites') : call('invites'),
  createGameInvite: (target, game_id) => call('invite', { target, game_id }),
  respondToGameInvite: (target, decision) => call('answer', { target, decision })
});

window.DragosFriendsAPI = DragosFriendsAPI;
