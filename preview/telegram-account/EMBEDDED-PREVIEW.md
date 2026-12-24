# Account-only Preview: embedded asset fallback

The first verified static-asset Worker deployment failed closed (HTTP 502 on account) and was rolled back to version 6edb1caf-7425-4014-a7ce-be09b0f54155. The alternative Worker uses the same 33 verified asset bytes without the platform ASSETS binding; no upstream requests and no secret material are embedded. The same origin, strict route allowlist, callback scrubber, no phone scope, CSP, no-store/no-referrer/noindex protection, and fail-closed rules are retained.

Build the account-only artifact as documented in README.md, then:

```sh
node preview/telegram-account/pack-embedded.mjs <verified-built-directory> <empty-output-directory>
node preview/telegram-account/test-embedded.mjs <output-directory>
```

The tests assert all 33 exact asset hashes, GET/HEAD, callback query handling and rejection of invalid paths/hosts, with no network/service binding. PASS 77 checks. Reproduction yielded byte-identical outputs. Hosted on December 24, 2026, only existing test Worker dragosvsegda-account-preview version 6a45c49c-f46d-4b10-aaa2-ca8fc1de46ce after owner approval. GET/HEAD callback HTTP 200, no Location; 33/33 live asset digests exact; excluded chat/game/admin HTML paths 404. Temporary Worker-only deployment token revoked and verified HTTP 401. Public v2 and DNS untouched. Telegram Edge remains disabled until guarded one-account test is separately configured.

No built bundle, publishable key, API token, account credential, OAuth code/state or private record is committed here. This doc is a reproducibility record, not a release approval.
