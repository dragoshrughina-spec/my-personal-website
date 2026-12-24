# 4.2.17 — staged terms + Telegram: scope, provisioning and acceptance

**Do not enable or deploy yet.** The migration is additive to the Telegram identity-link
foundation. It installs the singleton with enabled=false and an unapproved draft
version. The existing live site, database, and older auth mechanisms are not changed
by this local development work.

## Decisions / boundaries

- An account may sign in, recover its password, view/edit its profile,
  manage Telegram, decline/remove social connections, block/unblock other users,
  manage notification preferences and support access without the game gate.
  No user or permission records are deleted.
- E-mail registration already asks the user to accept the agreement. Google
  sign-in is not held hostage to a repeated pre-auth checkbox. After a verified
  account signs in, a single screen acknowledges the approved current version
  and separately links to the privacy information (RU/EN/RO). Revalidation is
  required for a new policy version, not each sign-in. If confirmation comes
  after email registration, server acknowledgement is performed after the
  confirmed sign-in: no client-side pre-auth flag proves acceptance.
- An active Telegram link plus the current accepted agreement is necessary for
  online/game mutations, game entry, the clicker and Pixel activity, and public
  chat writing. Phone verification is separate, optional, and never used by this
  requirement. Ordinary linking or ordinary replacement requests only
  `openid profile`, without phone scope. A linked user may voluntarily
  initiate a separate verification action later, with separate informed
  permission in Telegram. The legal text informs about that choice; accepting
  terms does not grant phone permission. A successful replacement without
  phone or unlink removes the previous mask/verification from the active
  link. Refusal does not deny game or public chat access merely for lack of a
  phone number. General Friends (non-game), ordinary profile comments and owner
  post authoring need current terms but not Telegram.
- Public chat no longer requires an application when enabled: verified Telegram
  plus accepted terms is the condition; an old manual/SMS approval is not used
  as an exemption. Previous applications/roles/history are retained. The
  Legends chat retains legacy account verification, membership/permission,
  and distinct read/write authorization. Writing also requires accepted terms,
  not a Telegram link. Moderation and support rights remain separately checked.
- Guest browsing (catalog, open posts/chats, documents) is retained. Posting a
  guest comment is denied server-side when enabled. The game's direct page
  is blocked at its HTML entry point for a guest, unsigned/unchecked user,
  and an account without active Telegram.
- Legacy anonymous Firebase X/O is **not modified**. Its old backend, public
  JavaScript assets, and purely client-side bot/hotseat logic cannot be protected
  by a Supabase RPC. The entry UI is a normal-user barrier, not a security
  boundary. Without a separately authorized retirement or database-side access
  change, direct access to the legacy backend remains an activation blocker
  if strict enforcement of every game is required.
- Public spectator/read projections (Pixel board/leaderboard, public posts,
  public chat, own game stats) remain readable at their existing scope. A player
  who loses game access after unbinding cannot continue authenticated game
  mutations; the old room may expire normally. Existing committed transactions
  are not rolled back retroactively; disabling or unbinding affects subsequent
  operations. Old isolated demo/QA/hosted compatibility harnesses deliberately
  retain sample gameplay independent of this feature. New policy test uses the
  real source entry and synthetic policy state, separate from those demos.

## Server contract

Private schema:
- policy_versions(version, approved_at, document_sha256), policy_settings(singleton,
  version, enabled), policy_acceptances(user_id,version,accepted_at). No client
  table access, not even service_role direct. Owner-approved versions are immutable.
  Acceptance belongs to the confirmed UUID from auth.uid(); timestamp is server
  generated, retry is idempotent, foreign-key cascade handles account removal.
- policy_terms_allowed(actor) is true while explicitly disabled, otherwise
  requires active eligible account plus exact approved accepted version.
- policy_full_access(actor) is true while explicitly disabled, otherwise requires
  terms above plus private_community.telegram_link_active(actor).
- Null/missing/unapproved configuration fails closed when enabled. Explicit disabled
  singleton preserves previous behavior. Do not infer consent from Telegram,
  browser storage, phone, or account metadata.

Public PostgREST functions:
- community_policy_status() (anon or authenticated) returns userId (self or null),
  enabled, version, acceptanceAvailable, accepted, acceptedAt, telegramLinked,
  fullAccess. No other account or Telegram identifiers.
- community_policy_accept(p_version text) (authenticated only) is idempotent,
  verifies eligible account and current approved enabled version, writes
  (actor,version,server timestamp), returns fresh status.
- community_policy_owner_chat_access() service-only, called only after existing
  Edge verified-owner check; uses linked owner profile. No arbitrary user input.
- Wrapped RPC signatures retain existing arguments/role grants and invoke
  restricted private implementations only after required terms/full access:
  friends_mvp, friend_room, play_friend_move, game_room, battleship, chess_room,
  chess_server_read/commit (verified service actor), save_button_batch, pixel_place,
  submit_profile_comment, submit_post_comment, submit_community_chat_application,
  admin_command (only content-creation operations). Existing send_community_chat
  delegates guarded send_community_chat_entry; service actor supplied only by Edge.
  Guest/read-only projections and moderation are not made privileged.
- Future functions that add a mutation MUST apply the appropriate guard. No
  reliance on CSS or JavaScript gate for database authorization.

## Activation checklist

1. Owner finalizes RU/EN/RO texts and all open decisions in RELEASE-PRIVACY-42.md,
   including operation of requests, disclosures, Telegram processor/data transfer,
   age, retention and backup handling. Resolve every draft marker. No activation
   while legal text is draft or Telegram is unconfigured. Make the account-UI
   DOCUMENT_VERSION match the version under review. Every materially different
   agreement gets a new ID and fresh approval. Document a SHA-256 of the approved
   version's immutable document set. For example: hash the UTF-8 manifest of
   sorted paths and SHA-256 of their exact published bytes. Record only that
   digest in the row; store archive in controlled release records.
2. Deploy migrations/Edge only after authorization and synthetic acceptance
   on a test-only database. Verify actual provider authentication/link/unlink,
   browser entry, role/grant inventory and remaining legacy Firebase route.
3. Verify account access recovery, email confirmation, guest browsing, account
   settings and unlink remain available. Confirm the owner has a valid linked
   account and approved terms before allowing owner public chat activity.
4. Only the database migration owner may provision the approved version, hash,
   and enabled state. There is intentionally no public/admin service RPC to
   enable or change policy settings. Prepare the version while disabled, then
   enable only as a separate owner-approved release operation. Missing or
   unapproved configuration is never treated as accepted.
5. Keep current accepted versions according to the actual lawful retention
   rules. Do not manually alter past acceptance or a user's Telegram data,
   or send real acceptance records to Github. Retain legacy applications as
   necessary according to the approved retention schedule, not as permanent
   exceptions. Unlinking changes subsequent game/chat authorization without
   deleting the whole account or erasing its accepted terms.

## What the tests establish

community-policy-db.mjs uses a disposable PGlite fixture with the actual Telegram
foundation and the site migrations. It checks staged disabled behavior, flag
activation without an approved version, version mismatch/rotation, self-only
acknowledgement, direct old and new RPC permissions, real game creation, direct
chat/comment gates, legacy Legends and non-game Friends behavior, no mandatory
phone, and revocation after unlink. It never uses the hosted database.

community-policy-browser.mjs serves exact local account and game-page entry DOM,
using a synthetic account/response fixture and denying remote requests. It
checks consent actor/version, no repeated acceptance on refresh, unobstructed
account settings, guest catalog, all five game entries, Telegram link/unlink,
unknown version and failed backend status at 320/390/1280; plus the actual public chat UI with synthetic access responses, no manual application, separate Legends and unlink.
These do not substitute for a hosted test or a live Telegram OIDC validation.
