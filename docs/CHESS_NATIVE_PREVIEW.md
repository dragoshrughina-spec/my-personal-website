# Native chess · 4.2.5 preview
Open **Games → Chess**. The static site and offline demo offer unrated, two-person practice on one device without any external account. The isolated Multiplayer Preview additionally uses its existing signed-in site identities for a private, code-based match. It never sends moves to an external platform. The previous optional, read-only Lichess and Chess.com public rating lookup is separate; external usernames do not prove ownership.

In Multiplayer Preview: sign in in two isolated browsers, open Chess, choose 3+2, 5+0 or 10+0, create a room, share the six-digit code, and explicitly join. Waiting codes expire in ten minutes. Select a piece and destination; promotion selection is below the board. Both browsers receive moves without refreshing. The clock, turns, legality, game termination, rating and PGN are produced by the server. Reopening the page restores the current game from the server. Save PGN downloads a standard game with ordered SAN moves. It can be imported independently into either analysis site; no account identifiers or PGN are uploaded by the app.

## Deliberately separate integrations
- [Lichess Board API](https://lichess.org/api#tag/Board) controls games on Lichess for an authorized Lichess player. It is not a backend for rating matches played solely with our own accounts.
- [Chessground](https://github.com/lichess-org/chessground#license) is a board UI, not a rules engine or a hosted clock. Its GPL combination/redistribution terms would require a project-level license decision. This implementation uses original interface code, Unicode glyphs and no Chessground or Chess.com assets.
- Rules: [chess.js 1.4.0](https://github.com/jhlywa/chess.js/tree/v1.4.0), distributed ESM and BSD-2-Clause license in js/vendor. Npm tarball shasum edc1439492d1a0d7f530ba72b2b5398baece28a1. No install step, CDN or live keys.

## Test scope and release gates
- Node: `node --test tests/quality/native-chess.test.mjs`
- Real synthetic, two-session browser match: `PLAYWRIGHT_PATH=/path/to/playwright node tests/native-chess-browser.mjs /path/to/pglite/dist/index.js /path/to/chromium`; all external requests blocked. Training also works in the offline demo.
- Preview rooms, game history and Elo (start 1200, K=24) are process-local. Result finalized once; wait arrival and clock checks are server-side. Room code rate and concurrency limits, per-seat membership, revision-checked moves. Casual rules: automatic threefold/50-move draws, and no time win for a bare king. Not FIDE tournament adjudication.
- Neither mock rating nor external rating is persisted into the real profile. Production online is intentionally disabled. Next: durable room/clock/result and rating transactions, registered site Auth/blocked-user policy, the shared Friends invite flow, authenticated realtime, safe deployment/acceptance and multi-session tests of the real Preview service. No infrastructure, cloud schema, public endpoint or domain changes.
