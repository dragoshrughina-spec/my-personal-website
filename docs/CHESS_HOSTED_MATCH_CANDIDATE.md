# Native chess: isolated hosted-Preview candidate (not deployed)

This is one working module for **already admitted pairs**, not a new public chess
service. Local Friends, code admission, hotseat and the Pages transport remain unchanged.

- The proposed SQL migration stores only private matches, aggregate Elo and one result
  per match. A trusted future room-admission transaction calls
  `private_community.chess_start(existing_room_uuid, white_uuid, black_uuid, control)`
  once when both seats have consented. The helper is not exposed to browsers or the
  service role; application POST requests cannot choose a rival or start a rated game.
- `POST site-posts?mode=chess-match` is **off** unless the Preview-only environment
  flag `CHESS_HOSTED_PREVIEW=1` is explicitly configured. The handler requires an
  allowed Origin, a valid Supabase bearer session and a current, confirmed profile.
  No new provider key, Lichess account or third-party call is required for chess rules.
- Bodies: `{action:"snapshot",room}`, `{action:"move",room,revision,from,to,promotion?}`
  or `{action:"resign",room,revision}`. Replies: `{data: <native snapshot>}`, 400
  for invalid body, 401 for bad session, 404 when unavailable, 409 for illegal/stale
  commands; on conflict refetch a snapshot, do not replay a move automatically.
- Read by server-verified actor, use PostgreSQL time, replay canonical PGN with the
  same chess.js engine as local, then commit under a revision check and player-pair lock.
  A blocked pair cannot resume an old match after unblocking. Two workers can read the
  same position, but only one can commit. Legal moves, SAN/PGN and flag fall are not
  supplied by the client. Ratings are updated in the same transaction as the terminal
  state and settlement row. Retried writes cannot credit the players again. The
  database role permitted to write computed state is server-only and trusted.
- The synthetic PostgreSQL acceptance checks real independent connections, full mate,
  stale/replayed moves, Elo, PGN, timeout and membership/block isolation. The
  network-disabled Deno test separately exercises the real HTTP handler and verifies
  the Supabase identity/role boundary with a mock Auth/PostgREST transport.

## Reproduce without touching shared infrastructure

```sh
node tests/chess-hosted-match-v425.mjs /absolute/postgresql/bin /absolute/node_modules/pg
deno check --lock=deno.lock --frozen supabase/functions/site-posts/index.ts
deno test --lock=deno.lock --frozen --deny-net --allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY,CHESS_HOSTED_PREVIEW tests/chess-hosted-edge.test.ts
```

## Remaining before any hosted acceptance

1. Implement/migrate the **shared admission** contract (code + Friends/via link,
   receipts, explicit accept, rate limits, stable room id). Call the private start
   helper from the accepting transaction. Never expose it as a client create RPC.
2. Add a safe opt-in frontend transport for this mode and participant-only notifications
   for new revisions; on reconnect read a fresh authorized snapshot. No hosted UI,
   `me` discovery, ratings profile RPC, waits or realtime delivery is wired here.
   A timeout currently settles on the next request, not via a background timer.
3. Verify bundled Edge packaging includes the canonical preview engine and vendored
   rules file (relative imports), check the actual deployed Preview function's diff
   and allowlist its intended origin without relaxing production CORS. Do not replace
   the existing online function wholesale. Load-test PGN replay and long matches.
4. Only with separate permission: use a disposable Preview project, apply its reviewed
   dependency chain, deploy the approved artifact, enable the flag, and run two real
   test accounts through the whole UI. Then explicitly decide whether to release.
   A passing mock or isolated PostgreSQL run is not a hosted PASS.

Update: see [4.2.7 admission and isolated acceptance](CHESS_HOSTED_427.md) for work after the original match-only candidate.
