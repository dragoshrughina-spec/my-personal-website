# 4.2.17 Telegram account-only Preview artifact (not deployed)

Separate optional test package from the reviewed **phone-free** 4.2.17 candidate, exact staged source `a74a188fec9321af3e3b737540b7437647cb501c` (tree `66118da99ced34f1c9085e87491cd586218ea4c8`). The bundle manifest records the current staged Telegram migration SHA-256: `07f73f7a96f362e827ba5cfba5f32c6d5db7fc7f6fc3699f9abb9e1922d7b5e7`. The initial artifact from 7a459faf is superseded. The normal hosted Preview builder,
the release candidate and published website are not modified. No provider,
database, account, deployment or DNS action is invoked by these scripts.

## Scope and safety

- Actual root account page, policy and Telegram card, callback scrubber,
  profile/auth UI and RU/EN/RO legal **draft** documents. Legal files are copied
  byte for byte, not represented as reviewed/approved merely by being here.
- Only the environment adapter and static account shell change in the artifact:
  remove the production Firebase site-settings module, external fonts, PWA
  manifest; change Auth return destination; add visible Preview warning.
  Supabase browser SDK 2.117.2 (same version as source) is bundled locally from
  a pinned lockfile; no CDN scripts, no production key/endpoint in the output.
  The SDK fetch wrapper denies every origin other than
  `https://udsvbdusippbtoppkteq.supabase.co`, disallows redirects and credentials
  cookies, and sets no-referrer. Telegram frontend uses the same client's
  Preview URL, a typed endpoint, no redirects/credentials and no-referrer.
  The Worker independently sets a strict CSP connect-src for that single
  Supabase project, script-src self, and blocks frames/workers. Explicit OAuth
  actions may navigate to the approved provider; these are not background
  connections. An explicit click on the legal regulator link may navigate to
  the CNPDCP website. Do not invoke either during a synthetic test.
- Separate auth storage key avoids reusing a session from the older account
  Preview. No fake demo opt-in: actual policy and Telegram paths are enabled or
  denied by their server responses; the builder activates neither.
- All routing is fixed and allowlisted. Strict host check for the historical
  nonproduction Worker origin:
  `https://dragosvsegda-account-preview.dragoshrughina.workers.dev`.
  Exact `/account.html?telegram=callback&code=...&state=...` returns account
  HTML with HTTP 200 at that path. Worker invokes static ASSETS with a fresh
  internal request (query, cookies, tokens and referer stripped), never proxies
  an external URL. No Location header, asset redirect or HTML alias redirect
  is accepted. The clean historical `/account` alias uses the account HTML;
  the alias with a query never accepts a callback. All responses are no-store,
  no-referrer and noindex. This is synthetically verified at the Worker
  function, not live in Cloudflare. The hosting ingress necessarily sees an
  incoming callback URL; review actual logging/retention and disable
  observability/tail/query logging before any real authorization. Do not
  assume the host never logs an incoming URL.
- The profile navigation remains the real UI; intentionally excluded HTML pages
  (including the existing game, chat, Friends, posts and support-link navigation)
  respond with a clearly marked 404 scope page. No production redirects,
  Firebase, site settings, games, public/Legends chat, admin or private admin
  data are included. This artifact tests registration/account-policy/Telegram
  only; **it cannot certify live game/chat access, old Firebase X/O, moderation
  or admin views**. The full website tests remain separate.

## Local synthetic reproduction (no hosted traffic)

Use Node 22+ and npm. Run in the reviewed isolated checkout:

```sh
npm ci --prefix preview/telegram-account --ignore-scripts --no-audit --no-fund
node preview/telegram-account/build.mjs --synthetic /path/to/empty/synthetic-artifact
PLAYWRIGHT_PATH=/path/to/playwright/index.js node preview/telegram-account/test.mjs /path/to/empty/synthetic-artifact /path/to/chromium
```

The only dependency fetch here is pinned public npm packages; the browser
test runs the genuine bundled SDK, an in-process Worker asset binding and
loopback HTTP. **Every** request other than loopback is fulfilled by a
synthetic response or aborted by Playwright. No requests reach the real
Preview, Telegram, Firebase or public site. A nonworking synthetic
publishable key is embedded; no Wrangler config is emitted in this mode.
The synthetic build and the test are not deploy commands.
The test verifies exact file digests, HTTP 200 callback route, stripped asset
request query, protected headers, denied aliases/origins/unknown assets,
malconfigured redirect and MIME fail-closed; then actual profile UI,
signup terms, test password login through the real SDK, one-time policy
acceptance in RU/EN/RO, no phone controls or scope, actual localized privacy
links, exact Telegram entry/replacement and return, no Supabase PKCE
exchange of Telegram code, unlink preserving normal
account, and failed history scrub. Checks width 320/390/1280. The test
does not construct real Telegram tokens or contact either provider.

## Operator plan — explicit owner approval required, not performed

1. Confirm with the owner the historical Worker is controlled by them and
   is genuinely nonproduction. Record the currently active Worker version,
   its routing/config and a tested rollback method before authorizing any
   update. The previously observed route redirects `/account.html` to
   `/account`; the new config **must** use `html_handling: "none"` and
   `run_worker_first: true` and return the exact callback path directly.
   If the old Worker or its rollback cannot be safely isolated, do not
   replace it: explicitly approve a separate new Worker/origin, update
   the fixed origin in this package, re-run all tests and register the new
   exact test callback independently.
2. Confirm the project is exclusively Preview
   `udsvbdusippbtoppkteq` and obtain its own **publishable** key through
   the authorized account UI. The builder requires the sb_publishable_
   format and fixes the destination itself; the opaque key format does
   not prove project ownership. Do not use a secret, service-role key,
   production key, account token or real user record.
3. Only with approval create a hosted candidate locally, from an empty
   directory. In a local owner-controlled shell, set
   `DSV_PREVIEW_PUBLISHABLE_KEY` to the confirmed Preview public key without
   exposing it in shell history, then run:

   ```sh
   node preview/telegram-account/build.mjs --hosted-preview /path/to/empty/hosted-artifact
   ```

   Unset the variable after building. The output includes
   `assets/`, `worker.mjs`, `asset-list.mjs`, an integrity manifest and
   **`wrangler.preview.example.json`**, not an automatically used Wrangler
   config. Verify the asset manifest, exact destination, no unexpected
   source URLs, actual project binding, isolated worker name and absence
   of routes/custom domains. An authorized operator must deliberately
   choose this reviewed configuration. This package never invokes Wrangler
   or changes Cloudflare. Worker static assets must use the configured
   asset binding. Official Cloudflare configuration references:
   https://developers.cloudflare.com/workers/static-assets/binding/
   and https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/.
4. After **separate explicit deployment approval**, install only this
   account test artifact to the checked Worker. Before introducing real
   OAuth, verify GET and HEAD on a dummy callback at the agreed HTTPS
   origin (HTTP 200, no redirect, expected security headers and
   cache settings), verify only minimized logs, inspect loaded assets and
   deny any production traffic in network inspection. Do not use true
   authorization code/state in shell or browser logs. Required Supabase
   Auth Redirect URLs are this exact HTTPS origin's `/account.html` and
   `/account.html?flow=recovery`. Only after approval add these to the
   confirmed Preview, preserving existing settings. Historical Preview
   Google provider was disabled; email fixture is enough for Telegram
   acceptance. Ordinary Google sign-in is separate and must stay untouched
   unless a test Google client and its own exact callbacks are authorized.
5. Follow `docs/TELEGRAM-LINK-PREVIEW-TEST-PLAN.md` with a separate authorized
   Preview-only backend install, migrations, secret/config setup and
   test OAuth client. The exact Telegram redirect is
   `https://dragosvsegda-account-preview.dragoshrughina.workers.dev/account.html?telegram=callback`.
   Do not replace the registered public callback. Never put Telegram secret
   in the Worker, bundle, browser, GitHub or this documentation.
   **The previous A/B server-only deployment manifests and prior phone-enabled
   staged migration are superseded.** This account-only package does not
   install server functions. Compare the manifest's current migration SHA-256
   to the exact final source; regenerate/review any server-only install
   artifacts against it, with hard-disabled first install and an explicitly
   authorized later activation path. If an earlier draft of the same
   migration was ever installed, stop for a separately authorized
   additive reconciliation; do not silently reuse/reapply an older manifest.
   Confirm approved test-only agreement version/digest before enabling the
   gate. Test normal email login using a controlled test mailbox only with
   approval; owner handles real Telegram sign-in personally. No number, mask,
   phone verification or phone scope is part of this candidate. No actual
   authorization has been initiated here.
6. Rollback if exact path returns a redirect, data/provider requests go
   anywhere unexpected, or login/linkage fails. Disable only the approved
   experimental Preview feature when authorized; restore the previously
   recorded Worker deployment/version and exact previous Preview
   allowlists/settings using the approved rollback method. Do not remove an
   existing unrelated callback or change production. Do not delete accounts,
   historical records or perform unreviewed schema reversals. Record only
   minimized non-secret evidence; no live auth codes, state values, tokens,
   user emails or phone numbers. Keep the public v2 site and DNS untouched.

This is preparation, not an activated Preview or a release. Actual
Cloudflare deployment and callback, hosted Supabase configuration/Edge,
Telegram OAuth and full live-site acceptance remain blocked on owner
approval and verification.
