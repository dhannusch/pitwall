# Handoff

Updated 2026-12-11. Whoever picks this up next, Claude Code or Codex, starts here. Keep this file to the current state. History lives in git and in `docs/reviews/`.

## Landed on main

| PR | Commit | What |
| --- | --- | --- |
| P1 | 651b9c4 | Workspaces, protocol types and wire parsers |
| P2 | 970faaf | Job store, transition table, driver interface |
| P3 | 873a109 | Claude driver (`claude -p` stream-json) |
| P4 | fd0d797 | Codex driver (`codex app-server`) |
| P5 | 1b13bea, 10799d1, 5ed06df | CLI, local daemon, allowed folders, wait timeouts |
| P6 | 731d7e8 | Bridge: ask, note, threads, inbox, signed webhooks, late answers |
| P7 | 3c990e2 | Log tailer for runs started without Pitwall |
| P8 | 38bdcd0 | Dashboard base: sign-in, pairing, daemon link, secret masking |
| Wiring | 9b315d3 | Tailer, pairing and dashboard streaming inside the daemon |
| P9 | 0ee477d | Floor: job rows, shared plan meters, computer switching, approved identity |
| P10 | 9e910a0 | Job page: replay, thread, streamed transcript, stop, charcoal dark mode |
| P11 | ddbbbb7 | Opt-in push notifications and Home Screen app, verified on iPhone |
| Material | fc57ae1 | Every page restyled in Frost and Night: one shell and stylesheet (`dashboard/src/ui/material/`), dark icon rail, bundled Geist fonts. Evidence in `docs/reviews/material/`. Safari and the iPhone app are not yet checked. |
| Polish | 716ca4f | Wordmark only on phones, times in the viewer's local time |
| P12 | 1354d8c | Loadout: shared instructions, pinned skills, MCP servers and defaults, kept in `~/.pitwall/loadout/` and passed to each job. Evidence in `docs/reviews/p12/`. |
| P13 | 261ea31 | Login health, Codex device sign-in and Claude terminal guidance. Owner approved after successful iPhone recovery and a real Codex job. Evidence in `docs/reviews/p13/`. |
| P14 | 0eab81e, 1fc400f | OAuth remote MCP, scoped computer access, safe retries and the passed public Grok-to-Codex check. Evidence in `docs/reviews/p14/`. |
| P15 | c3d782f | Guided setup and reviewed release workflow. Owner approved the final flow and wording. Version 0.1.0 is published on npm and GitHub; trusted publishing is configured. Evidence in `docs/reviews/p15/`. |

Typecheck, 472 standard tests (protocol 57, daemon 325, dashboard 90) and seven release checks pass on Node 22 and 24. The source is published at https://github.com/dhannusch/pitwall with owner approval.

## In flight

### Live status, Tool updates card and save bar

Loadout, Jobs, the job page and Tool sign-in now refresh through one shared loop in `dashboard/src/ui/material/live.ts`. It recovers on wake, focus and network changes, and the header shows Live or Reconnecting… with the age of the last update. Pages show a computer offline only after 15 seconds without its link. Job clocks tick in the browser. The Tool updates card has one row per tool with an Update button, and manual commands only when Pitwall cannot update the tool. The daemon reports npm commands pinned to the exact version. Evidence: docs/reviews/live-status/. Not deployed; the owner rolls it out after review.

### Job titles and the prompt on the job page

The owner asked for short, chat-style job titles and a calmer job page. Every job now has a title. The order is the hiring agent's `title` (`pitwall_run`, `run --title`), then one the daemon generated, then the task's first sentence. `jobTitle` in `protocol/src/title.ts` is the one rule. The daemon's `Titles` service in `daemon/src/titles.ts` asks the job's own tool for a title once per job, in the background, with no tools and no saved session. Set `generateTitles: false` in `config.json` to turn it off. List rows show one line. The job page and inspector lead with the title and status, then the outcome. The prompt sits in a collapsed Prompt section, rendered as escaped Markdown, followed by a Details list. Older daemons and dashboards ignore the new optional fields. The live tool calls were checked with Claude Code 2.1.332 and Codex 0.172.0. No real job has run through the updated daemon. Screenshots are on the pull request.

### Version 0.2.4 release

Version 0.2.4 was released on 2026-12-18. The [changelog](../CHANGELOG.md) covers the changes since 0.2.3.

### Version 0.2.3 release

Version 0.2.3 was released on 2026-12-13. The [changelog](../CHANGELOG.md) covers the changes since 0.2.2.

### Version 0.2.2 release

Version 0.2.2 was released on 2026-12-13. The [changelog](../CHANGELOG.md) covers the changes since 0.2.1. Update the dashboard and daemon together for **Open PR**, which requires the daemon to announce `job-publish`. Mixed versions still work.

### PR7a: `pitwall pr`

`pitwall pr <job>` has the daemon push a finished job's `pitwall/<job>` branch to `origin` and open a pull request with the owner's `gh` login. It never forces, never pushes another branch, refuses busy and scratch jobs, and returns the open pull request when repeated. The URL is saved as the job's optional `pr` field, which older dashboards ignore. `publishJob` in `daemon/src/publish.ts` is the one entry point. The dashboard "Open PR" button in PR7b calls it through `job.publish`. Tests use a local bare repo and a fake `gh`; no live check has run against GitHub.

### PR7b: "Open PR" on the job page

Builds on PR7a. The job page links a job's pull request, or offers an "Open PR" button for a finished job with a branch. `POST /api/job/publish` needs the owner's session and a same-origin request. The dashboard sends `job.publish` with a request id, keeps one pending request per job in `job_publishes`, and offers a retry after five minutes without an answer. `PublishCommands` in `daemon/src/publish-commands.ts` calls `publishJob` and returns `publish.result` with the pull request or a coded, fixed message.

Compatibility: the daemon lists `job-publish` in a new optional `hello.features` field. Older dashboards strip unknown `hello` fields, so they keep working. Older daemons send no features, so the dashboard never sends them `job.publish` and shows "Update Pitwall on this computer to open pull requests here." The first release after 0.2.1 is the first daemon to announce the feature. No live check has run against GitHub.

### Account-level shared skill discovery

The owner approved a portable skill stored in the bot platform's account-level library, outside the Grok computer. The repo supplies skills/pitwall/SKILL.md and an explicit shared-skill step in docs/INSTALLATION.md. It distinguishes local CLI setup from remote MCP access, keeps installation details separate, and uses distinct bot agent IDs. It does not register anything in Grok or assume all bots share a computer. Runtime code and package versions are unchanged. Actual library installation and discovery by a fresh Grok Bot remain unverified and require access to the owner's Grok library. Do not call this accepted from the installing bot's existing memory. No shared-library tool is available in this workspace.

### Version 0.2.1 published and deployed

The owner completed and approved the real Claude browser sign-in, then requested a visible dark input and a completion button disabled until text is entered. Both refinements passed browser checks. PR #16 landed on main at 013616169470254ced53e48514912c3705599695 after hosted Node 22, Node 24 and Secret scan checks passed. The real CLI ask/reply and restart checks passed with no file changes. Local typecheck, 490 standard tests, documentation checks and seven package checks pass.

Version 0.2.1 is published through the protected trusted-publishing workflow: https://github.com/dhannusch/pitwall/actions/runs/47568663789. PR #17 landed at b90b683f43c6c1964f1fd6c983f4cbdb93db5756, and immutable tag v0.2.1 points there. The public GitHub release and latest manifest match the verified artifacts. npm registry integrity matches the tested tarball and provenance is present. A fresh public npm install and its CLI help passed. It includes Claude browser completion and the accepted notification-tap correction. Production is deployed as 4b83eb85-3146-4103-97ef-2edacb93840c. Post-upgrade checks preserved the Owner namespace, secret binding, one computer, five jobs, three sessions and one phone notification subscription. Protected routes reject anonymous requests. Existing notification permissions do not need to be enabled again for this upgrade. Preserve the production Worker name, Owner namespace, secrets, sessions, subscriptions and real Bot pairing during the upgrade. Do not copy the review container's CLI login to the Bot. The actual Grok Bot must install the published 0.2.1 package in its existing location, restart only its idle Pitwall daemon with the same PITWALL_HOME, then the owner can use the production Tool sign-in page. Real Bot Claude ask/reply and the owner phone-stop part of P16 remain separate from the isolated review acceptance.

### Claude browser sign-in

The owner approved the browser-completion flow and requested implementation. The implementation landed through https://github.com/dhannusch/pitwall/pull/16. Source e176838 passed hosted Node 22, Node 24 and Secret scan. Tool sign-in now starts the official Claude CLI, opens its allowlisted browser approval URL, accepts a masked one-time completion code, encrypts it to the daemon's ephemeral key and reports Connected. There is no remote terminal or saved-token field. Older daemons show an update instruction. Claude Code 2.1.332's actual stdin prompt was verified in an isolated Linux home without signing in. The browser's full encrypted handoff reached Connected through the real local Worker and daemon link with a synthetic CLI. Evidence: docs/reviews/claude-browser-login/.

The flow has a ten-minute deadline, cancellation, restart invalidation, bounded fixed errors and idempotent in-memory envelope ids. Ciphertext goes directly over the live daemon link without entering durable queues or job history. After official CLI success, the installation records only a preference for the saved Claude login, preventing the bad environment override from taking priority in future worker processes and checks. Shared shell and CLI settings are not rewritten. The owner completed the real browser sign-in and approved the flow. Job job-14ccb105 asked through the bridge, received CLAUDE-READY and completed with no file changes. The same job resumed after an idle daemon restart with a deliberately invalid environment override, returned CLAUDE-RESTART-READY and changed no files. Do not claim real authentication from the synthetic CLI check. An isolated review is deployed at https://pitwall-claude-review.dhannusch.workers.dev. Fresh container pitwall-claude-browser-check has no host mounts, the exact checked package in /home/node/pitwall-review-final, Claude Code 2.1.332 in /home/node/claude-review-tools and private state /home/node/pitwall-review-home. Its paired daemon is ca4fda04-42bf-4d82-8eaa-d03d073b615e. The public real-CLI browser state, cancellation and owner sign-in pass. The owner requested a visible dark-mode input and a completion button disabled until text is entered. Both refinements are implemented and browser-verified, including whitespace and clearing. Private setup state is /tmp/pitwall-claude-review-deploy/private.json, mode 0600. Never print its session cookie. A five-minute owner review link was minted and delivered privately for the real sign-in check. If it expires, mint another through /api/access/link using the private review session; do not rotate secrets or ask for a token. The installed CLI hash matches the checked bundle. Production and npm now include this feature in 0.2.1. The real Bot still needs its package update and its own Claude sign-in.

### Notification tap correction

The owner reported that tapping a failed-job notification restored the iPhone app's previous screen instead of that job. The correction wakes an existing window before navigation, keeps the clicked route alive for ten seconds, and lets the shared page shell request it on startup and resume. The handoff is same-origin, bound to the selected window and never persisted. All pages also check for the updated service worker. A real desktop browser opened the exact job both normally and with browser navigation deliberately made to fail. Seven regression checks cover background navigation, rejected/null results, cold restore, window isolation, expiry and foreign URLs. The full suite now has 479 tests. PR #13 passed hosted checks and merged at ecbb95e. The dashboard hotfix is deployed to production as d5dbcee2-11ab-4cdb-97d2-502108b60b5f, marked 0.2.0+notification-navigation. The public service-worker bytes match the source. Existing namespace, secret binding, computer, five jobs, three sessions and the phone notification subscription survived. The owner loaded the update from Notifications, left the iPhone app on Settings in the background, then tapped job-link-check-20261205-1. They confirmed the correct failed job job-70a71037 opened. Apple accepted the push with HTTP 201, the queue is empty, and the real iPhone notification tap check passes. npm 0.2.0 and its immutable release assets were not overwritten.

The owner deferred Claude acceptance until sign-in works without opening the remote computer's terminal. Do not ask them to do the terminal workaround again. The Bot reports package 0.2.0 installed and two idle daemon restarts preserved pairing and jobs. Claude's malformed environment credential was omitted only from this daemon; without it, Claude reports no saved login. Failed test job: job-70a71037. The remote sign-in solution is now accepted in P15b; the real Bot Claude check awaits its package update and production sign-in. The Codex phone-stop check can proceed independently.

Remote Claude sign-in is resolved. Remaining UX findings to design with the owner before building: actionable malformed-credential errors; retry from a failed job; CLI version and safe daemon restart commands; and one setup view that shows passed checks, blockers and next actions. Routine-webhook request-body support and replacement-computer persistence remain unverified. The production iPhone app is signed in and has a session-owned notification subscription.

### Version 0.2.0 rollout and remaining P16

The owner authorized release publication, production deployment and the remaining Grok Bot checks on 2026-12-05. Continue those steps without asking for approval again. Stop only when actual owner account or phone input is required. CLI login credentials and approved project roots must remain untouched.

PR #9 landed owner access and the approved navigation. PR #10 prepared 0.2.0. Tag v0.2.0 remains immutable at fe01ec38c453bb597eda867d4aec5e93f5bfb37d. PR #11 fixed a relative tarball path that stopped the first release attempt before upload. The retry passed all verification and published through npm trusted publishing with GitHub provenance. Run: https://github.com/dhannusch/pitwall/actions/runs/47558565909. The public GitHub release is https://github.com/dhannusch/pitwall/releases/tag/v0.2.0. Public registry integrity matches the tested tarball and the npm provenance record is present. A fresh registry install and its CLI help passed.

The initial 0.2.0 rollout to https://pitwall.dhannusch.workers.dev used deployed version 049f853e-9fef-4c80-b634-c131fd7aa8b4. Its existing Owner namespace 819db7eabe79403480fa6e73d94740a7 and secret binding were preserved. Post-upgrade checks confirm one computer, four jobs and both existing browser sessions survived, with two distinct hard deadlines. The old installer key returns bootstrap-disabled. Protected routes return 401 without a session; recovery is available. No production secret was rotated. There were no production push subscriptions before or after migration. Enable notifications in the production iPhone app for the remaining phone test.

The real workerd upgrade check passed using the verified 0.1.0 release. It preserved a session, computer, job and VAPID identity, retired the old key and rebound the same browser notification subscription. Evidence: docs/reviews/owner-access/migration.json. Run dashboard/scripts/migration-live.ts with the verified old release directory.

The owner completed the isolated review's iPhone Home Screen sign-in, three security alerts, idle-alert opening, renewal with laptop approval and Cloudflare recovery. Recovery revoked both review sessions and removed push subscriptions. The clean mobile screenshot is docs/reviews/owner-access/settings-phone-clean.jpg. Do not treat these review tests as production phone acceptance. Review private state /tmp/pitwall-access-deploy/private.json contains only the consumed bootstrap key, not the owner's rotated recovery key.

Remaining P16: a real Claude job, ask/reply and owner phone stop. The real Grok Bot computer reports Debian 13, bash 5.2, Node 24, Claude Code 2.1.332 and Codex 0.172.0. Its state is /home/box/pitwall-homes/pitwall-dhannusch-workers-dev, daemon 1c97a9bb-99b3-49eb-8e5a-4485eb6590f5. Initial Codex job job-a55cce55 returned PITWALL-READY. Keep that state and pairing. After publication, have the Bot update its package to 0.2.1 in the same install location. Run only tiny sequential scratch jobs because memory is shared. Do not use a local Mac job or the Grok web connector as evidence for this computer. Direct access to the real Bot is unavailable from this chat; the owner must relay the test prompt. Also record routine-webhook request-body support and reconnect evidence where available. Replacement-disk persistence remains assumed, not tested.

Local typecheck, 472 standard tests, documentation links and seven release checks pass. Hosted Node 22, Node 24 and secret scanning passed for PR #11. The protected release verify and publish jobs both passed. Existing artifacts: /tmp/pitwall-v0.2.0-review and /tmp/pitwall-v0.2.0-retry. Private production install metadata: /Users/dennis/.pitwall/install/0d04a88575fb0c7279bf9564e2085dcf/pitwall.json. Never print its retired admin key.

### Prior release and acceptance evidence


P15 implementation landed on `main` as `c3d782f` through https://github.com/dhannusch/pitwall/pull/6 after the owner approved the final setup guide and install wording. Version 0.1.0 is published on npm and GitHub Releases. Trusted publishing was configured here and subsequently verified by the 0.2.0 release above. P16 is next. The owner approved the common first-time flow: dashboard deploy, CLI and login checks, owner pairing, saved Loadout, one tiny test job and the agent skill. The code now builds a standalone JavaScript npm package and Worker bundle, offers a connector installer and `pitwall init`, and includes a manual release workflow. The installer code is on main. The `v0.1.0` source tag points to `c3d782f`; its non-publishing Release verification passed at https://github.com/dhannusch/pitwall/actions/runs/47430536915. The publish job was skipped. The npm package is https://www.npmjs.com/package/@dhannusch/pitwall and the public release is https://github.com/dhannusch/pitwall/releases/tag/v0.1.0. Public registry installation and CLI help passed after npm propagation completed.

Local validation: typecheck, the standard suite, isolated package tests and a real Codex first-run check pass. The live local check used a built and installed npm tarball and a fresh local dashboard; repeating init reused the same completed test job. The local result alone is not the public acceptance check; the separately recorded fresh-container and connector checks now pass under the owner-approved account substitution. Evidence is in `docs/reviews/p15/`. Hosted Node 22/24 CI passed on `0c041f0`: 450 standard tests and seven release checks, plus typecheck, docs, build, audit and secret scan. See the review evidence for the run link.

The owner explicitly approved publishing both npm and GitHub releases. The first upload required npm browser login, enabling 2FA, and a per-publication browser confirmation. The official npm CLI uploaded the exact verified tarball. Its registry integrity matched, and a fresh public install ran successfully. No login token was read or logged. The owner also confirmed the separate trusted-publisher grant for `dhannusch/pitwall`, `release.yml`, environment `release`. Its first actual automated publication subsequently passed for 0.2.0, as recorded above. The release environment requires owner review and disallows administrator bypass. See `docs/RELEASING.md` and `docs/reviews/p15/release.json`.

A new Worker, `pitwall-install-ebc23b`, is deployed at https://pitwall-install-ebc23b.dhannusch.workers.dev using the built P15 bundle and a fresh SQLite Owner namespace. It is sign-in-protected. The initial deployment used authenticated Wrangler. The owner then provided the Cloudflare connector: a one-call installer update preserved the Owner namespace, admin secret and completed job. A separate one-call fresh install created `pitwall-connector-55f03b` at https://pitwall-connector-55f03b.dhannusch.workers.dev and its owner store passed the live check. Private state and the owner link are `/tmp/pitwall-p15-install-private.json`, mode 0600. Never print or commit its admin key or sign-in link. Config is `/tmp/pitwall-p15-wrangler.json` and deployment logs are `/tmp/pitwall-p15-deploy.log`.

Fresh container `pitwall-p15-check` uses image `pitwall-live`, has no mounted volumes, and has the tested tarball installed under `/home/node/pitwall-installed`. Its `PITWALL_HOME` is `/tmp/pitwall-p15-home`. Codex initially reported signed out. The owner paired it and completed Codex device sign-in. Init is ready. Its scratch job `job-0a8df4e8` completed with `PITWALL-READY` and no changed files; repeating init reused the same job. Its generated agent skill is `/tmp/pitwall-p15-home/skills/pitwall/SKILL.md`. Sanitized evidence is `docs/reviews/p15/onboarding-container.json`. Private connector-install metadata is `/tmp/pitwall-p15-connector-private.json`, mode 0600. Never print or commit its admin key or owner link. The live test Worker now has device-neutral sign-in copy requested by the owner. No CLI login credentials were copied into the fresh container.

The exact tested release artifacts remain in `/tmp/pitwall-v0.1.0-review`. Their manifest hashes, package identity and public registry integrity were verified. Tarball: `dhannusch-pitwall-0.1.0.tgz`. npm is now authenticated through the official CLI. Never read the npm credential file or print a login token. Source tag `v0.1.0` remains on `c3d782f`; do not move it. The initial manual bootstrap has no OIDC provenance claim. Follow the protected release workflow for the next approved version.

Grok Bot rendered the MCP App card for `pitwall_run` job-490e1ab3 through the live connector on 2026-12-11. The card now polls through the host's `tools/call` bridge. Local tests cover polling and the snapshot fallback. The new polling behavior still needs a live Grok Bot check after deployment.


Open-source preparation landed at `2bb7621`, based on `e606862`, with the owner's MIT license choice. It added contributor and security guidance, third-party notices, screenshots, CI and secret scanning. The public repository is https://github.com/dhannusch/pitwall. Private vulnerability reporting, dependency alerts, secret scanning, push protection and branch protections are enabled. Hosted Node 22/24 checks passed. The subsequent P15 release is recorded above; P16 remains next.

Validation on Node 24.4.1: typecheck and all 436 tests passed (protocol 55, daemon 314, dashboard 67). `npm run check:docs` passed for eight public documents and their local links. The local dashboard reconnect check passed with 435 events, none missing or duplicated, ordered delivery and secret masking intact. Full all-branch Gitleaks history scanning passed with five exact historical fixture exceptions. A source export scan including new files found only the same five reviewed fixtures. The README logo and theme-aware screenshots were inspected in a local rendered preview. The initial GitHub-hosted Node 22/24 CI run is in progress; local results do not substitute for its outcome. Evidence logs are `/tmp/pitwall-open-source-{typecheck,tests-final,live,audit-final,history-final}.log`.

The owner authorized source publication after the readiness review. Historical development metadata remains in the repository. See `docs/OPEN_SOURCE_READINESS.md`. This preparation does not implement or approve the P15 installer or publishing workflow.

P14 landed on main on 2026-12-04 after typecheck, all 436 tests, the local real-worker check and the required public Grok check passed. No Git push was performed.

Grok's **Pitwall review** connector is connected to the owner-approved isolated test container `pitwall-p13-check`, with read and job permissions only. It started `job-28e797c1`, which completed with `GROK-PITWALL-OK` and no changed files. The public floor showed the same job. Pitwall's database records exactly one tracked connector job and a cached mutation result. See `docs/reviews/p14/README.md`, `grok-live.json` and `grok-job-success.jpg`.

The isolated public review dashboard runs source `1fc400f`, version `65d26376-4ea7-4cea-af13-64e8ab9565aa`, at https://pitwall-review-5c5d05.dhannusch.workers.dev. The callback fix allows only the registered client origin on its OAuth consent page; other forms keep the same-origin policy. Public discovery and authentication checks pass. Grok's text and link fallback passed in that review. The later real Bot check confirmed card rendering.

Private public-review metadata is `/tmp/pitwall-p14-public.json`, mode 0600. Local P14 review is http://127.0.0.1:64421/connectors with metadata `/tmp/pitwall-p14-review.json`. Deployment config is `/tmp/pitwall-p14-review-config.json`. The admin secret remains `/tmp/pitwall-p11-secrets.json`, mode 0600. Never print or commit these sign-in links or the secret. Full-suite evidence is `/tmp/pitwall-p14-callback-full-tests.log`.

P13's iPhone recovery passed. Its local helper remains running, with metadata `/tmp/pitwall-p13-review.json` and log `/tmp/pitwall-p13-live.log`. The test container has no mounted login volumes. Its Codex login was created through the owner's device sign-in; the tools keep their own credentials.

**P12 notes for whoever builds on it.** Pitwall writes only `~/.pitwall/loadout/` and passes it to each job through the drivers (DESIGN.md, "Where the loadout lives"). Claude gets `--append-system-prompt-file`, `--plugin-dir`, `--model`, `--effort` and `--permission-mode`. Codex gets `skills/extraRoots/set` on its own app-server, then `developerInstructions`, `model`, reasoning effort and sandbox on `thread/start` and `thread/resume`. Codex jobs still inherit the owner's own `~/.codex/config.toml`; Claude jobs ignore the owner's settings. Live check: `node dashboard/scripts/loadout-live.ts --container <name>` or `--local`.

Open from P12:

- The Claude login in the `pitwall-live-claude` volume is revoked. The owner logs in again with `docker exec -it pitwall-live claude`, then rerun the check with `--workers claude`. The Claude half passed on the Mac with `--local`.
- A dashboard that loses its data restarts revisions at 1, and the daemon ignores revisions below the one it holds. Not built.
- A job pinning a package at the instant an apply removes it is untested.
- Safari and the iPhone app are not checked for Loadout or the material.
- `src/bridge/bridge.test.ts` "resumes after timeout once the old turn ends" failed once under the full suite and passed on four reruns. Watch it.

## Next, in order

1. P16 smoke test on the real Grok Bot computer. Confirm its OS, shell and deployment access; do not treat the test container or Grok web connector as the real computer.
2. Finish the production phone check and record the real Bot results. Future releases still require owner approval.

## Running things and where they are

- **Review deployment.** With owner approval, a sign-in-protected review dashboard runs at `https://pitwall-review-5c5d05.dhannusch.workers.dev`. Its admin secret is in `/tmp/pitwall-p11-secrets.json` (mode 0600) and its config in `/tmp/pitwall-p11-review-config.json`. Never print or commit them. On 2026-12-03 Claude redeployed it with `main` at 716ca4f (Frost and Night, local times), version `f65d4d77-154a-4bbe-85d3-a5890b6fba2c`. To redeploy from another checkout, copy that config and point its `main` at that checkout's `dashboard/src/index.ts`. `/tmp` can be cleared on reboot. Make a fresh sign-in link through the authenticated API when needed.
- **Linux container `pitwall-live`** from `scripts/container/Dockerfile`, with both CLIs logged in. Logins stay inside the CLIs, in the volumes `pitwall-live-claude` and `pitwall-live-codex`. Reuse it rather than logging in again. Live checks:
  - `docker exec pitwall-live npm run cli-live -w @pitwall/daemon` (add `-- --workers claude` or `codex` for one)
  - `docker exec pitwall-live node daemon/scripts/integration-live.ts`
  - `docker exec pitwall-live node daemon/scripts/bridge-live.ts`
- **Linux container `pitwall-p12`** (stopped), from image `pitwall-p12` built from `claude/p12`, with the same login volumes. `docker start pitwall-p12`, or remove it and run a fresh one as `dashboard/scripts/loadout-live.ts` shows.
- **Local preview server** on port 4173: `python3 scripts/preview-floor.py`.
- **Design history.** Rejected floor options are in `docs/mockups/floor/` (v2, v3, independent A to E). The approved direction is E. Brand files are in `docs/brand/pitwall/`. Review evidence for P9 to P11 is in `docs/reviews/`.

## Reference

- CLI: `daemon/CLI.md`. Allowed-folder changes are recorded under the reserved job id `daemon`.
- Bridge: each job gets its own MCP server with `ask` and `note`. `ask` waits 120 s by default (`askTimeoutSeconds` in `config.json`, up to 540). A late answer resumes the same session. `agents.json` maps hiring agents to webhook URLs and signing secrets.
- Old branches `p5-cli`, `p5-review`, `p5-review-roots`, `codex/bridge`, `codex/daemon-integration`, `codex/floor-mockups`, `codex/p9-floor`, `codex/p10-job` and `codex/p11-push` are all merged or superseded.

## Owed checks

- Verify hosted CI on Node 22 and 24 for each change.
- Keep the Mac awake during `npm test` (`caffeinate -i`). Sleep mid-run makes tests time out.

## Things learned the hard way

- Remove `CLAUDECODE`, `CLAUDE_*`, `MCP_*` and `ANTHROPIC_*` from a worker's environment (`daemon/src/drivers/env.ts`), or a Claude worker started from inside Claude Code misbehaves.
- The owner's default Claude model `opus[1m]` fails in `claude -p` without long-context credits. The Claude driver ignores user settings, so workers aren't affected.
- Codex with `approvalPolicy: never` blocks MCP tools unless each per-run server sets `default_tools_approval_mode: "approve"`.
- Codex's `workspace-write` sandbox blocks git commits in a worktree. The daemon adds narrow writable roots for that job's git folders.
- Claude reports one rate-limit window at a time (5h or week) with a status and reset time, but no used percent. Codex app-server reports both windows with a used percent.
- The Workers runtime rejects `Request.redirect = "error"`. Push delivery uses manual redirects.
- Docker's `--env-file` keeps quotes as part of the value.
- Claude 2.1.104 `auth login` omits the browser-code prompt in Docker. Use `docker exec -it pitwall-live claude` and its interactive login. The owner logs in so tokens stay inside the CLI.
- Running three Opus workers at once used up a 5-hour Claude window. Run one or two at a time.
