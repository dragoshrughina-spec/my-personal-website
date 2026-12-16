# Friends MVP · Sprint 04A

Frontend imports the module once with `import { DragosFriendsAPI as friends } from './friends-api.js'`
(from js/). After import the same frozen facade is available as `window.DragosFriendsAPI`.
It reuses community-session.js. Do not pass credentials, actor IDs, sender names or room codes.
friends.html loads the facade before the UI via dynamic import. If the facade fails to load the UI still renders an unavailable state.

## Types

```ts
type UUID = string
type Time = string // ISO 8601 timestamp with offset
type User = {userId: UUID, username: string, displayName: string, avatar: string}
type Decision = 'accept' | 'decline'
type Direction = 'incoming' | 'outgoing'
type Game = 'games/tic-tac-toe-online.js'
type RequestRow = {id: UUID, user: User, direction: Direction, createdAt: Time}
type Invite = RequestRow & {
  gameId: Game, expiresAt: Time, status: 'pending'|'accepted'|'declined'|'expired'
}
type Result<T> = Promise<
  {ok:true, data:T, error:null} | {ok:false, data:null, error:{code:string}}
>
type ResponseRow = {id:UUID, status:'accepted'|'declined'}
type Block = {userId:UUID, username:string|null, blockedAt:Time}
interface Friends {
  listBlockedUsers(after?:UUID): Result<{items:Block[],next:UUID|null}>
  blockUser(peer:UUID): Result<{userId:UUID,status:'blocked'}>
  unblockUser(peer:UUID): Result<{userId:UUID,status:'unblocked'}>
  searchUsers(query:string): Result<User[]>
  getMatchRecord(peerId?:UUID): Result<{wins:number,losses:number,draws:number}>
  listFriends(): Result<User[]>
  listFriendRequests(): Result<RequestRow[]>
  sendFriendRequest(username:string): Result<{id:UUID,status:'pending'}>
  respondToFriendRequest(requestId:UUID,decision:Decision): Result<ResponseRow>
  removeFriend(friendUserId:UUID): Result<{id:UUID,status:'removed'}>
  listGameInvites(): Result<Invite[]>
  createGameInvite(friendUserId:UUID,gameId:Game): Result<{id:UUID,status:'pending',expiresAt:Time}>
  respondToGameInvite(inviteId:UUID,decision:Decision): Result<ResponseRow>
}
```

- Authenticated, email-confirmed, complete, unblocked profiles only. Chat approvals are independent.
- Search is exact, trimmed, case-insensitive with optional leading @, 3–24 ASCII letters/digits/underscores. Returns zero or one public card, excludes self. Render fields as text. Never infer privileges from profile strings.
- Lists return up to 200 current visible rows newest creation first. user is the other party. Requests are pending only. One pair in either direction. Decline removes the pending link and applies a sender→recipient cooldown (15 minutes, escalating to 1 hour and 24 hours on repeated declines within 24 hours; cleared when friendship is accepted). Outgoing pending requests are capped at 20 per sender. Accept promotes the link atomically. Refresh lists after writes. Removal returns the friend's userId and invalidates related invites.
- Invite list includes the latest invitation per friendship in either direction. Show actions only for incoming pending rows. Use server time for enforcement (15 minutes for pending invitations; 30 minutes for accepted private rooms — once the room expires or is unbacked, listGameInvites reports status `'expired'` so no dead room button is rendered). A new invitation replaces a terminal or expired record with a new ID. A repeated response fails.
- Game is the literal existing multiplayer module path in games.html, used as an opaque key. Never execute or import a server-provided path. With 20261214000000_friend_rooms.sql, new acceptances create a private Supabase board atomically. Existing consents are not backfilled. No Firebase room is created, joined or authorized.

On a supported incoming acceptance the client opens the private board after a successful response in the same authentication generation. The accepted card also reopens the room. A rematch opens the standard confirmation dialog and requires a new invitation. A pending invitation in either direction or unfinished active room returns INVITE_PENDING. Only the offline demo answers for a simulated opponent. The [shared preview](docs/ultra-sprint/MULTIPLAYER_PREVIEW.md) requires an independent recipient. Pixel Battle is a separate public board with [its own contract](PIXEL_API_CONTRACT.md), not a Friends game ID.
- Client errors: AUTH_REQUIRED (sign in again), INVALID_INPUT (non-string or malformed UUID), REQUEST_FAILED (generic transport/server error, refresh before retry). RPC errors: PROFILE_REQUIRED, INVALID_USERNAME, SELF_REQUEST, PAIR_EXISTS, INVALID_DECISION, INVALID_GAME, INVITE_PENDING, EXPIRED, RATE_LIMITED (decline cooldown or 20-request outgoing cap), NOT_FOUND (missing, stale or forbidden target). No raw database messages are returned by the facade.
- SQL entry point public.friends_mvp(operation, handle, target, decision, game_id). Only operation is mandatory. The facade maps arguments by name. No service credentials. No private messaging. Personal blocks and notification preferences are separate authenticated RPCs described below.

- Friends operations capture the current auth generation before awaiting getSession. A different user, sign-out or a round trip through another account cancels that generation (AUTH_REQUIRED). Ignore late responses. Cancellation does not undo an already committed write. Refresh before retrying.
- Apply `20261215000000_friends_sender_quota.sql` after `20261214020000_friends_abuse_and_room_lifecycle.sql`. The limit of 20 pending requests is serialized per authenticated sender at READ COMMITTED. Check it with `tests/friends-concurrency.mjs` as documented in TESTING.md.

`friend_match_record(p_peer uuid default null)` returns the caller’s record against a current, visible friend. Omitting the peer returns personal totals including past friendships. Each newly completed Supabase board counts once. No results are submitted by the browser or imported from Firebase. Removal ends access to head-to-head data.

## Verification and rollback

Run `node --test tests/friends-api.test.mjs`, `node tests/friends-db.mjs <absolute-path-to-pglite-dist/index.js>`, and `node tests/friends-remediation-sql.mjs <absolute-path-to-pglite-dist/index.js>`.
The SQL checks load the migrations into an in-memory PostgreSQL fixture with simulated auth.uid() and synthetic tables (including the 6 migrations of version 4.1).
The local Preview includes friends.html and the shared Preview client. It does not ship SQL or connect to Firebase game rooms. No hosted integration has been performed. Verify the migrations and PostgREST named arguments in isolated Preview before release.
Requires the existing 4.1 schema including private_community.account_admin_state.
Before deployment close/revert this PR. After deployment disable client calls, revoke authenticated EXECUTE on public.friends_mvp(text,text,uuid,text,text) under separate authorization, preserve tables and data.

### Private game (4.2)

Authenticated shared-client RPCs: friend_room(p_invite_id uuid) and play_friend_move(p_invite_id uuid, p_cell int, p_revision int). Cell indices 0–8, row-major. Both return {roomId, board: nine strings (empty, X or O), mark, turn, result: null|X|O|draw, revision, expiresAt}. No actor ID or code is accepted. Sender X opens. Room expires after 30 minutes (and its parent invitation transitions to `'expired'` in `friends_mvp('invites')` with `20261214020000_friends_abuse_and_room_lifecycle.sql`). Removing a friendship invalidates the room. New invitations for that pair are refused during play. Reopen from the same invitation to resume. On uncertain write, reload the board without replaying the move. Regular Firebase rooms use a different identity and remain independent.

### Personal blocks (4.2)

`20261215050000_friend_blocks.sql` supplies `friend_blocks(p_action text, p_peer uuid default null, p_after uuid default null)`. The shared facade passes `list` with optional cursor, or `block` / `unblock` with a peer UUID. Never supply an actor. Only the authenticated user can manage their own decisions. List pages contain up to 30 entries ordered by peer UUID. Pass the returned `next` until it is null. The optional historical handle is not a live profile lookup and must never identify the target of an action.

A block in either direction hides search, lists, head-to-head scores, rooms and alerts for the pair. No link, invitation, game or previous notification is deleted. Expiry continues and hidden pending rows still count toward the anti-abuse limit. Removing one's own block restores only eligible data and cannot override a reciprocal block. Personal totals, site permissions and public chats are independent. A repeated block is idempotent. Removing a missing block yields `NOT_FOUND`. Self-block returns `SELF_REQUEST`. An inactive caller receives `PROFILE_REQUIRED`. A hidden peer looks unavailable. A failed or ambiguous write must not show success. Verify the returned peer and status, then invalidate old reads and refresh.

### Personal notification center (4.2)

Apply 20261214010000_friend_notifications.sql after the private game migration and before 20261214020000_friends_abuse_and_room_lifecycle.sql in authorized environments only. Shared client RPC friend_notifications(p_action text, p_id uuid default null) supports list, read (requires p_id) and read_all. It returns {unread,items:[{id,kind,username,createdAt,read}]}. The last 50 events of the authenticated recipient survive. A hidden account has null username. Events originate only in server triggers. Kind maps locally to a fixed section (friend_request → requests, friend_accepted → friends, game_invite/game_accepted/game_declined → games). Refresh on Friends load, explicit update and opening the inbox. No global polling, push or private messaging. Future event families require server validation and a safe client mapping.

After `20261215030000_friend_notification_settings.sql`, the same authenticated client calls `friend_notification_settings()` on demand. Supply both booleans `p_friends`, `p_games` to save. The response is `{friends:boolean,games:boolean}` (both true by default). A single flag is invalid. Identity is derived only from auth.uid(). The trigger skips future alerts for disabled categories while preserving existing inbox entries, requests, invitations and the other party's settings. No push or background polling. An unavailable settings RPC leaves the inbox usable.
