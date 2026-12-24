# PREVIEW ONLY — Telegram one-account acceptance adapter

**Not deployed. Never copy this adapter into the release branch or deploy it
to a different project.** Source base: reviewed integrated RC
`7a459faf5be266de9083b64298139d9c841669d2`. No credentials, provider login,
real-user information, hosted database changes or account changes are included.

Two reviewed entrypoints exist, with **exactly four files per deployment**. The
initial hard-disabled install substitutes `install-disabled.ts` for `index.ts`
(deployed filename remains `index.ts`). It reads no environment, creates no
client and refuses all calls, independent of pre-existing flags or settings.
The activation-capable deployment uses the normal `index.ts` only after
separate approval. Shared files:

- `index.ts`: fixed test project and actual Supabase Auth `getUser(token)`
  verification before any service RPC.
- `preview-guard.ts`: exactly one operator-confirmed synthetic UID,
  independently bound to the trusted identity. Denies all admin actions,
  limits backend calls to exactly the six self-link RPCs and fixed actor,
  hard-binds trusted SDK traffic to the test project, never redirects.
- `handler.ts`: identical reviewed release handler apart from the single
  fixture-only `PREVIEW_PHONE_DISABLED` HTTP 400 error. It preserves the
  release API and request limits. No change to the real release's phone
  consent behavior.
- `oidc.ts`: exact byte-for-byte reviewed release source, pinned jose.
  The fixture never requests phone scope. Asking for it returns
  PREVIEW_PHONE_DISABLED, not silent downgrading; an unexpected pre-existing
  consented attempt cannot be exchanged and no phone mask can be completed.

No UI/worker changes, no new role privileges, no full access gate, no
production-source changes. In the separate account-only Worker artifact,
show a visible test-only note in RU/EN/RO that the first test does not request
phone information and leave phone consent unchecked/disabled for that test.
The production UI remains unchanged. The existing client may display a
generic error for the fixture-only code unless its *test artifact* maps it;
the response itself is explicit. This is a functional OIDC test rather than
a test of the contact phone or admin features.

## Operator scope (requires explicit approvals)

1. The target must be **dragosvsegda-preview / udsvbdusippbtoppkteq** only.
   Confirm exact project from official management API. The adapter also checks
   the platform-injected `SUPABASE_URL` against that project's exact HTTPS
   URL, and otherwise never creates a privileged Supabase client.
2. Only if specifically authorized, apply the reviewed Telegram schema
   migration `20261224133649_telegram_link_mvp.sql` from the reviewed RC, with
   migration history tracking. Do **not** apply policy/gate migration
   `20261224135200` nor any unrelated chat/site migration. Read-only catalog
   preflight passed for Telegram-only; the two older chat prerequisites are
   absent in this project, blocking the complete policy gate. Re-verify both
   new tables RLS, absence of anonymous/authenticated/direct service-role
   grants on private tables, private-helper grants, service-only public RPCs,
   and unchanged site-posts v18. Do not grant accounts.telegram.read.
3. Initial approval is for a hard-disabled **new** function slug
   `telegram-link` only: use `install-disabled.ts` as the deployed
   `index.ts`, plus `preview-guard.ts`, `handler.ts` and `oidc.ts`. This
   entrypoint always denies, reads no settings and instantiates no service.
   It guarantees installation is disabled without changing or inspecting
   project settings. The subsequent activation-capable adapter has
   `verify_jwt:false` because the handler independently verifies the actual
   caller with Supabase Auth and rejects admin. Use the same flag for the
   disabled install so it can be inspected without requiring real tokens.
   Pin imports as supplied. For the later reviewed activation-capable
   deployment's disabled state: leave
   `TELEGRAM_PREVIEW_QA_USER_ID` absent and `TELEGRAM_LINK_ENABLED=0`.
   Missing/malformed selected UID, bad project or origin returns DISABLED
   even if an enabled flag accidentally exists. Do not change secrets in
   order to deploy unless that exact setting is separately authorized.
   If disabled deployment only is approved, no live login/start/finish
   request, QA account creation, config mutation, activation-capable
   redeployment or Worker deployment follows.
4. Exact non-secret runtime configuration when later authorized:

   - TELEGRAM_WEB_ORIGIN=`https://dragosvsegda-account-preview.dragoshrughina.workers.dev`
     (no ending slash).
   - TELEGRAM_REDIRECT_URI=`https://dragosvsegda-account-preview.dragoshrughina.workers.dev/account.html?telegram=callback`.
   - TELEGRAM_PREVIEW_QA_USER_ID: exactly one separately approved synthetic
     account UUID, verified by the owner/operator; never read a real account
     or infer the UID from frontend input.
   - TELEGRAM_LINK_ENABLED: 0 for disabled install; 1 only for the separately
     approved test window.
   - TELEGRAM_CLIENT_ID / TELEGRAM_CLIENT_SECRET: appropriate test OAuth
     client, managed by the owner in the exact Preview secret store.
     Do not inspect/output their values. SUPABASE_URL and
     SUPABASE_SERVICE_ROLE_KEY are supplied by the platform; no manual secret
     or owner Firebase config is needed. No phone claim, messaging scope,
     SMS, external paid service, production data, or admin read is needed.

   Telegram requires exact registered test redirect, no alteration of the
   public callback. Before any real linking, separately approve and verify
   the account-only Worker with direct HTTP 200 at the exact callback URL
   (not a redirect), and keep observability/query capture disabled. Confirm
   Worker rollback and previous allowed URL settings first. Browser's normal
   email/password session is separate from Telegram linking.
5. After separate user approval to activate and select the test account:
   use only the selected confirmed synthetic account, owner personally
   handles actual Telegram approval. No phone checkbox, real emails or admin
   reads. Other valid Preview accounts must be denied regardless of Origin.
   Do not claim live acceptance until the owner-authorized redirect/token
   exchange actually succeeds. Record only minimal non-secret result.

## Rollback

If the owner separately authorizes this: set TELEGRAM_LINK_ENABLED=0 first;
this denies start/finish, but the same selected QA UID can still verify
status and explicitly unlink the exact test link/attempt. Verify cleanup
for only that synthetic account. Then remove the QA UID setting (or use a
disabled fixture configuration); every request fails closed again. A
consented pre-existing attempt is never exchanged; it is unusable after
claim and expires within five minutes, and exact unlink removes it.
No broad SQL deletes, no schema reversal, no removing old callbacks or
unrelated secrets. Leave migration tables disabled rather than dropping
potential data. Any actual rollback/Edge deletion/configuration/Worker
version restoration must be separately authorized. No test provider
interaction if the project, actor, callback, or credentials are uncertain.

## Offline verification

Deno 2.9.9 with project's unchanged frozen `deno.lock`; use local installed
pinned dependencies and a clean environment. Run the test file
`preview-guard.test.ts` with `--cached-only --frozen --deny-net`
and allow only the fixture environment names. The mounted entrypoint test
replaces Deno.serve and fetch; synthetic HTTP doubles emulate the official
getUser result and RPC. No network escapes the test. The test code uses
dummy IDs and nonworking synthetic tokens only, not real Preview account
IDs. See source hashes in the reviewed source manifest before deployment.
