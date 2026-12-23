# Native chess: draw by agreement

This change adds **server-authorized agreement** between two seat holders; it does not change automatic chess draws. In offline hotseat there is no authenticated opponent. Do not display online controls based on a guessed version: older servers omit the capability field.

## Match protocol

Use the same authenticated chess endpoint and exact game id as a move. New bodies have exactly three keys: `{action,room,revision}`. Allowed actions: `offer_draw`, `accept_draw`, `decline_draw`. No actor/side/result/rating from a browser is accepted. The snapshot includes `drawOffer: null | 'w' | 'b'` (offering seat) and per-recipient `canOfferDraw: boolean`. The recipient may respond when status is playing and the offering color differs from their seat. A stale revision requires a current authorized snapshot; do not automatically repeat an accept. A duplicate or unauthorized negotiation is refused.

Either player may offer during a live match; only one offer can be pending, and each player can offer at most once per position/ply. Declining does not reset that limit. The offerer may make their legal move and leave the offer open; a legal reply by the opponent implicitly declines. An invalid move has no effect. Offers do not pause, reset or increment the clock; flag fall precedes a late acceptance. Resignation remains valid with an offer outstanding. An agreement freezes elapsed clock time, sets status `done`, result `1/2-1/2`, reason `agreement` and clears the offer. The standard PGN/result/Elo transaction settles once, even if two clients race.

## Persistence and rollout

The existing private JSON match state persists the offering color and a bounded last-offered ply per seat. No account ID, chat message, token or external channel is added. Older states need no migration. Shared room admission, database functions, RLS, CORS, auth, Realtime/Ably, npm pins and cron are unchanged. No hosted migrations or additional flags are needed.

`scripts/prepare-chess-draw-overlay.mjs` takes the verified local v14 Preview payload and a **new** absolute directory. It prepares a candidate and an exact copy of the v14 rollback manifest, changing only two portable chess modules. Preparation never deploys anything. Use a controlled rollout of the matching UI/server; if rollback is needed, stop new actions and note any active negotiations (older UI/backend cannot respond). Existing PGNs and settled ratings are ordinary game data, not rolled back by changing code.

## Offline checks

```sh
node tests/chess-draw-offer-v428.mjs "$PG_BIN" "$PG_DRIVER"
node tests/native-chess-restart.mjs "$PGLITE"
# To repeat the PG tests on a packaged candidate, set CHESS_CANDIDATE_MODULE to its absolute chess-match.mjs.
deno test --lock=deno.lock --frozen --deny-net --allow-env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY,CHESS_HOSTED_PREVIEW tests/chess-draw-edge.test.ts
```

Acceptance covers real PostgreSQL CAS with independent workers, clocks, duplicate acceptance, one PGN and unequal Elo, resignation races, the post-block permission recheck, a real local process restart, and a full HTTP handler with mock Auth/PostgREST in network-denied Deno. No real Preview accounts or remote service are required.

## Combined preview checkpoint · 4.2.8

The interface uses self-contained vector pieces, fixed square geometry and coordinates for either orientation. Online participants can offer, decline or accept through the existing match transport. The offline hotseat and servers that omit the capability flag do not offer these controls. The reviewed frontend snapshot is `3e4026d`; the earlier three hosted game results apply to the 4.2.7 build, not to a new draw negotiation.

In isolated QA, two separate mobile browser sessions use the actual match handler: offer → opponent declines → reverse offer → opponent accepts. Both see the agreement result and PGN. Further tests cover PostgreSQL settlement, simultaneous updates, running clocks, block/participant checks and restart durability. Board layout and input are checked separately at 320, 390 and 1280 CSS px. Simulated mobile Chromium is not physical iPhone testing.

The test project moved to Edge v15 and the owner-only mobile board was updated. No changes to production, public Pages, Firebase, SQL migrations or CORS were needed for this feature. **A real two-account draw against v15 remains unverified at this checkpoint**; the local tests are not hosted evidence. To accept it, both authorized seats in an authorized Preview room should independently see the offer; decline once, offer back, accept, reload both clients, and verify a single settlement and PGN `1/2-1/2`. Do not play moves in an owner's private match or reuse it for this test.
