# Mobile Preview QA · 2026-12-23

Baseline: 4.2.6 e5cd16a. Isolated loopback Preview, disposable PGlite and synthetic players.
Engines: Linux WPE WebKit 2.51.1 and Chromium 141 with mobile viewport/touch. No physical iOS Safari,
hosted Supabase session, external Ably or production Firebase was exercised.

| Scenario | WebKit | Chromium |
|---|---|---|
| Valid one-time login / session bootstrap / local RPC | PASS | PASS |
| Fresh X/O invite link → sign in → explicit tap → same game playing | PASS | PASS |
| Fresh Battleship invite link → sign in → explicit tap → same game placing | PASS | PASS |
| Fresh Chess invite link → sign in → explicit tap → same game playing | PASS | PASS |
| Seven rapid actual touch inputs → score 7; viewport remains 1× | PASS | PASS |
| Two-finger touch zoom outside the button | Not exercised | PASS (1× → 5×) |

On the 4.2.6 baseline, WebKit sent Origin:null with the document no-referrer policy;
the local simulated login correctly rejected it. The narrow fix preserves the server check and
no-referrer document policy; individual non-redirecting local requests send only the origin.

After that fix, concurrent WebKit page modules could still read the UI client before initialization.
The Battleship and Chess links returned to an authenticated page but their confirmation buttons stayed
hidden. Initializing a synchronously exported adapter behind one readiness promise fixes the ordering,
without an application timeout. The regression test deliberately holds the real bootstrap POST:
the adapter must be available before the response and no room can be joined until the player taps.

Chat on 320px WebKit, local SQL: computed own blue #DCECFF, ordinary grey #EDF0F2, addressed yellow
#FFF1AC. Guests had neither own nor addressed marks. Local Chromium additionally passed the eight
room-routing groups, including cancel/reload, three-game friend chooser and guest X/O vs an SDK double.
These findings do not establish live Firebase/Supabase/Ably readiness.

Reproduce from repository root with Playwright and PGlite installed; PW may be provided via PLAYWRIGHT_PATH:
```sh
node tests/preview-mobile-origin.mjs /absolute/pglite/index.js webkit /absolute/webkit-runner
node tests/preview-mobile-links.mjs /absolute/pglite/index.js webkit /absolute/webkit-runner
node tests/preview-mobile-origin.mjs /absolute/pglite/index.js chromium /absolute/chromium
node tests/preview-mobile-links.mjs /absolute/pglite/index.js chromium /absolute/chromium
```
