# P15 review evidence

Status: implementation merged with owner approval in [PR #6](https://github.com/dhannusch/pitwall/pull/6). The owner agreed to the shared first-time onboarding flow. Fresh-container acceptance and final owner review of the install wording passed. The owner approved a new isolated Worker in the existing Cloudflare account instead of a clean account. Hosted Node 22 and 24 checks must pass on the final PR revision before merge. The code is merged and version 0.1.0 is published on npm and GitHub Releases. Public installation passed.

## Implemented

- A standalone JavaScript npm package with independently working CLI and bridge entry points.
- A self-contained Worker bundle, license notices and SHA-256 manifest.
- A portable Cloudflare connector installer that checks bundle integrity, refuses unrelated Workers, preserves namespace and secret bindings on update, and supports retry after partial installation.
- A local deployment adapter that saves the admin key privately before making changes and keeps credentials out of printed results.
- Durable `pitwall init` setup with a single initializer lease, login checks through the unmodified CLIs, pairing, an authenticated Loadout snapshot, a scratch test and an agent skill.
- Recovery that finds a submitted test after its response was lost and refuses to repeat failed, running or missing recorded tests automatically.
- A manual release workflow that checks a main-branch tag, tests exact artifacts, requires the protected release environment, uses npm trusted publishing, and creates a draft dashboard release. Matching npm retries verify integrity; published GitHub releases are not overwritten.

## Local evidence

Typecheck, documentation checks, seven release checks and the standard tests pass locally. Hosted CI passed on Node 22 and Node 24 for `0c041f0`, including 450 standard tests (protocol 57, daemon 325, dashboard 68), seven release checks, typecheck, docs checks, the build and npm audit. The history secret scan also passed. Run: https://github.com/dhannusch/pitwall/actions/runs/47424145954. The release suite has seven checks, including an isolated npm installation that starts the daemon through both bundled entry points.

`onboarding-local.json` records the real Codex test. The built tarball was installed outside the source checkout. Its init command paired with a fresh local Worker, fetched Loadout, completed one no-tools scratch turn, synchronized its result to the dashboard and wrote the skill. Repeating init returned the same job. No files were changed by the job.

Private temporary logs: `/tmp/pitwall-p15-typecheck.log`, `/tmp/pitwall-p15-tests-final.log`, `/tmp/pitwall-p15-release-tests-final.log`, `/tmp/pitwall-p15-onboarding-live.log`. Do not publish raw login output or private account configuration. A source export secret scan found only the same five reviewed deterministic fixtures documented in `docs/OPEN_SOURCE_READINESS.md`.

## Public acceptance

The owner approved a new isolated Worker in the existing Cloudflare account instead of a clean account. `pitwall-p15-check` was created without mounted volumes. Codex initially reported signed out. The owner paired the computer and signed Codex in through its device flow. The installed package then completed init, including Loadout synchronization, one Codex scratch turn, result delivery and the agent skill. Repeating init returned the same completed job, `job-0a8df4e8`, with `PITWALL-READY` and no changed files. Sanitized evidence is `onboarding-container.json`.

The Cloudflare connector became available during review. The bundled installer ran through its authenticated API adapter in one execute call and updated `pitwall-install-ebc23b`. The Owner namespace remained `954bcfcd26f34863b8c99f268a228ab8`. The original admin secret still authenticated, and the completed job remained in the dashboard after the update. A second execute call exercised the fresh-install branch, creating `pitwall-connector-55f03b`, its SQLite Owner namespace and secret. Its owner-link endpoint answered successfully.

The first Worker was initially created with Wrangler; the independent fresh connector call verifies the portable installer path too. Both use the same built dashboard artifact. No CLI login token was copied, read or logged by Pitwall. Private deployment metadata remains in protected temporary files, not in this review directory.

The owner caught phone-specific Codex sign-in wording while testing on a computer. The live page now says to open the sign-in page on any computer or phone. The start button is “Sign in to Codex”. Typecheck, all 450 standard tests, the seven release checks and documentation checks passed. The live page was fetched after deployment to verify the new copy and the preserved setup result.

## Still required

- Verify a successful automated publication through the configured trusted publisher before its first-use window expires. The initial manual bootstrap is not an OIDC provenance check.
- Verify remote MCP card rendering in Grok Bot during P16. The owner's report of support is recorded, not treated as completed integration evidence.

## Release verification

The owner approved PR #6, which merged as `c3d782f`. Source tag `v0.1.0` points to that commit. The [Release verification run](https://github.com/dhannusch/pitwall/actions/runs/47430536915) passed with publishing disabled. The produced manifest hashes and tarball package identity were checked locally. This does not mean an npm package or dashboard release has been published.

## Publication

With explicit owner approval, `@dhannusch/pitwall@0.1.0` was uploaded through the official npm CLI using browser 2FA, then the matching GitHub release was made public. The registry integrity matched the reviewed artifact. npm initially served metadata before the tarball; after propagation, a fresh install from the public registry and the installed CLI help both passed. The owner completed the separate 2FA confirmation for GitHub trusted publishing. `release.json` records the public links and exact configuration.
