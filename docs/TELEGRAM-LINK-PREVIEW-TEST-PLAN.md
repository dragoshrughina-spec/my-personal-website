# Telegram OIDC — authorized hosted-Preview acceptance plan (4.2.17)

**Status: plan only. No deployment, DNS edit, OAuth registration, database
migration, credentials or real account activity was performed.** The currently
registered public callback must stay unchanged; public v2 lacks the new callback
scrubber/link UI and must not receive a test authorization.

## Candidate non-production origin
PROJECT_STATUS.md (earlier Preview work) records this HTTPS Worker:
`https://dragosvsegda-account-preview.dragoshrughina.workers.dev/`.

That is a previously documented test origin, not a newly verified live
deployment. Current ownership, contents, callback route and availability have
not been rechecked. The existing hosted account Preview builder uses a separate
older account adapter, so the existence of the Worker does not mean the
Telegram UI or Edge function is installed there. Before authorizing a test,
verify the owner controls this Worker and that the chosen test host is not
production. If it no longer exists or is not available, choose an owner-approved
separate HTTPS test origin and register its exact callback; do not test on
public v2.

**For this documented Worker only, if explicitly approved and provisioned:**

- exact `TELEGRAM_WEB_ORIGIN`:
  `https://dragosvsegda-account-preview.dragoshrughina.workers.dev` (no slash)
- exact Telegram OAuth redirect / `TELEGRAM_REDIRECT_URI`:
  `https://dragosvsegda-account-preview.dragoshrughina.workers.dev/account.html?telegram=callback`
- use the existing isolated Preview Supabase project
  `udsvbdusippbtoppkteq`; confirm project identity in the approved environment
  and do not point the browser at the production project.
- prefer a separate test OAuth client. Register exactly the HTTPS test callback
  for that client (including the query string); never replace/remove the
  currently registered public callback. If the provider supports adding a
  separate redirect instead of a separate client, the owner must authorize that
  specific addition first. Never send a Telegram client secret to GitHub,
  browser local storage, chat, or the static site. Only Preview Edge environment
  receives `TELEGRAM_CLIENT_ID` and `TELEGRAM_CLIENT_SECRET`, through an
  authorized secret-management flow.

## Prepare before invoking the provider
1. Independently build/source-review a Preview-only artifact from the approved
   candidate. Serve the actual new `account.html`/account UI and its required
   Telegram/policy/callback modules, while using the Preview-only community
   client and appropriate isolated adapters. Do not merely copy production
   source with its hardcoded production endpoints, and do not infer readiness
   from the older hosted account Preview adapter. Inspect network destinations,
   confirm no live Firebase/production Supabase requests, and ensure complete
   assets with correct content types. The callback must resolve to
   `account.html` at the registered host, without cross-origin redirects.
2. Review the final callback fail-closed security patches and run all synthetic
   suites. Ensure HTTP referrer policy and early URL scrub prevent query secrets
   from being sent to resources; a browser refusing scrub must not proceed to
   provider completion or Supabase exchange. Test by deliberately blocking
   external traffic and using only synthetic callback values.
3. Only under separate, explicit owner approval install the staged Telegram and
   policy migrations and Telegram Edge revision into the confirmed Preview
   project. No production migrations or secrets. Configure the exact above
   Preview origin and callback for CORS/OAuth; authorization remains disabled
   until test activation is approved. Test login/registration on a synthetic
   confirmed test account; keep normal Supabase login and Telegram linking as
   separate flows. The phone-free staged migration supersedes the earlier
   draft: verify the exact final migration SHA-256 and inspect migration
   history before any approved install. If the older same-version migration
   was ever applied, do not silently overwrite/reapply it; stop and obtain
   approval for an additive, tested reconciliation based on actual Preview
   state. No test accounts or real credentials are created in this plan.
4. Authorize and enable Telegram only in Preview. If testing the full access
   gate, separately approve a test agreement version and digest for the fixture
   accounts; never enable an unapproved draft or carry test acceptances into
   production. The owner supplies/manages any actual Telegram sign-in personally.
   No phone UI, phone scope, request, verification or storage is included.
   Reject direct requests for phone consent and confirm that unexpected phone
   claims do not appear in records, API responses, browser or admin card.

## Acceptance sequence after separate authorization
- Confirm account settings are reachable before accepting the new version.
- Verify one explicit version acceptance for the verified account; sign-in,
  recovery, profile, guest browsing and privacy controls remain accessible.
- Link Telegram requesting **only openid profile**. Confirm exact redirect back to the
  test account, scrub, server status (no secrets or phone information), and games
  and public chat become enabled only with current agreement and active link.
- Check two controlled test accounts: ordinary Friends/comments need no Telegram,
  Legends uses separate role rules, guest only reads; no phone is needed or
  requested. Explicit replace/cancel/error/expiry must preserve
  prior link, explicit unlink immediately denies new online/game/public-chat
  writes and preserves account, profile and accepted version.
- Verify admin status (restricted Telegram ID, @username and link date only;
  no phone or private OIDC subject) with the appropriate authorized Preview role,
  not a production Firebase owner. Verify account switching and duplicate
  auth-session events cannot mix identities or freeze busy phases.
- Confirm actual native multiplayer endpoints deny direct RPC writes without
  the required policy/link. Legacy anonymous Firebase X/O backend is unchanged:
  the game UI gate does not itself enforce that backend's direct writes. Treat
  that known boundary as unresolved if strict enforcement is required.
- On completion disable the Preview feature/test policy if authorized as part of
  the test, and retain only approved minimized evidence. Do not release or
  register production until the owner separately approves the complete current
  legal text, configuration and test results.

## Current evidence level
The code-level origin appears in repository records. The shipped candidate
browser flows and local SQL contracts were tested with strictly offline,
synthetic responses. No live callback, provider consent, current Worker
availability, hosted Preview Edge revision, Telegram redirect allowlist, or
network/API secret configuration has been verified in this task. These remain
explicit provisioning/acceptance blockers; do not silently use `dragosvsegda.online`
as a fallback.
