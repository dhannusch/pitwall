# P15 review evidence

Status: release candidate in [draft PR #6](https://github.com/dhannusch/pitwall/pull/6). The owner agreed to the shared first-time onboarding flow. Final install wording review and clean-account acceptance remain open. Hosted Node 22 and 24 checks must pass on the final PR revision before merge. Nothing in P15 has been merged or published.

## Implemented

- A standalone JavaScript npm package with independently working CLI and bridge entry points.
- A self-contained Worker bundle, license notices and SHA-256 manifest.
- A portable Cloudflare connector installer that checks bundle integrity, refuses unrelated Workers, preserves namespace and secret bindings on update, and supports retry after partial installation.
- A local deployment adapter that saves the admin key privately before making changes and keeps credentials out of printed results.
- Durable `pitwall init` setup with a single initializer lease, login checks through the unmodified CLIs, pairing, an authenticated Loadout snapshot, a scratch test and an agent skill.
- Recovery that finds a submitted test after its response was lost and refuses to repeat failed, running or missing recorded tests automatically.
- A manual release workflow that checks a main-branch tag, tests exact artifacts, requires the protected release environment, uses npm trusted publishing, and creates a draft dashboard release. Matching npm retries verify integrity; published GitHub releases are not overwritten.

## Local evidence

Typecheck, documentation checks, seven release checks and the standard tests pass locally. The full suite before the final two concurrency and Loadout gate tests had 448 passing tests: protocol 57, daemon 323 and dashboard 68. The two final tests are verified separately before commit; the final suite contains 450 standard tests. The release suite has seven checks, including an isolated npm installation that starts the daemon through both bundled entry points.

`onboarding-local.json` records the real Codex test. The built tarball was installed outside the source checkout. Its init command paired with a fresh local Worker, fetched Loadout, completed one no-tools scratch turn, synchronized its result to the dashboard and wrote the skill. Repeating init returned the same job. No files were changed by the job.

Private temporary logs: `/tmp/pitwall-p15-typecheck.log`, `/tmp/pitwall-p15-tests-final.log`, `/tmp/pitwall-p15-release-tests-final.log`, `/tmp/pitwall-p15-onboarding-live.log`. Do not publish raw login output or private account configuration. A source export secret scan found only the same five reviewed deterministic fixtures documented in `docs/OPEN_SOURCE_READINESS.md`.

## Still required

- Confirm the npm account and package scope. The current name is provisional and no npm login is configured here.
- Configure npm trusted publishing for the reviewed package and release workflow.
- Install against a clean Cloudflare account and a fresh container, then complete its first real job. Local workerd and existing host logins do not substitute for this.
- Obtain owner approval of `docs/INSTALLATION.md` and the install checklist before merging P15.
- Verify remote MCP card rendering in Grok Bot during P16. The owner's report of support is recorded, not treated as completed integration evidence.
