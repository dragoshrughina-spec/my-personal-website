import { client } from './community-session.js';

import { friendsRpc, observeFriendsAuth } from './friend-session.js';

if (client) observeFriendsAuth(client);

const errors = new Set(['PROFILE_REQUIRED','INVALID_USERNAME','SELF_REQUEST','PAIR_EXISTS',
  'NOT_FOUND','INVALID_DECISION','INVALID_GAME','INVITE_PENDING','EXPIRED','RATE_LIMITED']);
const fail = code => ({ ok:false, data:null, error:{ code } });
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

async function call(operation, args = {}) {
  if (Object.values(args).some(value => typeof value !== 'string') ||
      ('target' in args && !uuid.test(args.target))) return fail('INVALID_INPUT');
  try {
    const { data, error } = await friendsRpc(client, 'friends_mvp', { operation, ...args });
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

export const DragosFriendsAPI = Object.freeze({
  searchUsers: handle => call('search', { handle }),
  listFriends: () => call('friends'),
  listFriendRequests: () => call('requests'),
  sendFriendRequest: handle => call('send', { handle }),
  respondToFriendRequest: (target, decision) => call('respond', { target, decision }),
  removeFriend: target => call('remove', { target }),
  listGameInvites: () => call('invites'),
  createGameInvite: (target, game_id) => call('invite', { target, game_id }),
  respondToGameInvite: (target, decision) => call('answer', { target, decision })
});

window.DragosFriendsAPI = DragosFriendsAPI;
