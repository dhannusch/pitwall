# Handoff

Updated 2026-12-05. Whoever picks this up next, Claude Code or Codex, starts here. Keep this file to the current state. History lives in git and in `docs/reviews/`.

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

Typecheck, 450 standard tests (protocol 57, daemon 325, dashboard 68) and seven release checks pass on Node 22 and 24. The source is published at https://github.com/dhannusch/pitwall with owner approval.

## In flight

### Version 0.2.0 release

The owner authorized continuing through upgrade verification, release publication, production deployment and the remaining Grok Bot checks on 2026-12-05. Do not ask again for those already-authorized steps unless an external approval gate requires it. This release does not change worker login credentials or approved project roots.

The real workerd 0.1.0-to-current upgrade check passed. It preserved the owner session, computer, job and VAPID identity, retired the bootstrap key, displayed the notification re-enable prompt, and rebound the exact same browser subscription to the surviving session. Run dashboard/scripts/migration-live.ts with a directory containing the verified 0.1.0 Worker and manifest. Evidence is docs/reviews/owner-access/migration.json. There were no Cloudflare writes or worker model turns in this check.

Release preparation landed through PR #10. Tag v0.2.0 points to fe01ec38c453bb597eda867d4aec5e93f5bfb37d and must not move. The first protected release run 47557440695 passed verification, but publishing failed before upload because npm treated a relative tarball path as a GitHub shorthand. A focused publisher/workflow fix will pass absolute paths and retry the same immutable tag. No 0.2.0 npm upload occurred in that failed attempt. The version tag must be created only on main and never moved. Both npm and GitHub publication are authorized. The production upgrade must preserve the Owner namespace and currently deployed secrets. Existing production notifications must be re-enabled after migration. Remaining P16 work is a real Claude job, ask/reply and phone stop, plus routine-webhook/body and reconnect evidence where available.


### Owner access release follow-up

Current branch: codex/owner-device-access, based on main e7e9655. The owner approved the design and requested implementation with renewal, expiry reminders, the Frost/Night shell, browser-generated recovery keys and corrected context-sensitive sign-out/expired screens. See DESIGN.md and PLAN.md P15a. The implementation is tracked in https://github.com/dhannusch/pitwall/pull/9. Check that PR for its current merge state. The owner subsequently approved deployment of an isolated pitwall-access-review dashboard. The owner explicitly approved pushing the branch, opening PR #9 and merging after checks pass. Production deployment and a new publication still require approval.

The implementation is in dashboard/src/access/, dashboard/src/ui/access/ and protocol/src/access.ts. It retires bootstrap keys, adds approved app codes and renewal, rolling 30-day idle sessions, staggered hard deadlines within 180 days, revocation, durable alerts and single-use Cloudflare recovery. Live Cloudflare Settings was inspected read-only: Runtime variables and secrets → Edit PITWALL_ADMIN_KEY → Rotate → Deploy. No production secret was changed. The local review runner is dashboard/scripts/access-review.ts. Its temporary owner link is in /tmp/pitwall-access-review-private.json, private to this user. Never commit it.

Local validation passes on Node 24.4.1: typecheck, 472 standard tests, documentation links, release build and seven release checks. The implemented sign-in, Devices shell, QR generation, renewal-code creation and centered button styles were checked in the local browser. Evidence is in docs/reviews/owner-access/. The isolated review is now deployed at https://pitwall-access-review.dhannusch.workers.dev with a fresh Owner namespace. Public unauthenticated-route, recovery-page, cross-origin rejection and initial-link checks pass. The initial owner link has not been redeemed by this agent. Its private key/link state is /tmp/pitwall-access-deploy/private.json, mode 0600. The owner completed the iPhone sign-in, alerts, renewal and Cloudflare recovery checks described below. Production was not changed. Real iPhone and public recovery acceptance must not be claimed from local browser or workerd tests. Existing production subscriptions will require re-enabling after migration, since old records lack a session owner. The owner approved the visual refinements. A separately approved release remains required.

The clean owner dashboard is https://pitwall.dhannusch.workers.dev. The real Grok Bot reports ready on Debian 13 with Node 24 and Codex 0.172.0. Its initial job job-a55cce55 returned PITWALL-READY. Its private state folder is /home/box/pitwall-homes/pitwall-dhannusch-workers-dev. Replacement persistence is assumed, not tested. The Claude, ask/reply and phone-stop parts of P16 remain. This report has not been independently reverified in this change.

The owner completed the real iPhone Home Screen sign-in. All three security alerts arrived: new device, hard-expiry renewal, and idle expiry. The reminder check temporarily moved only the review phone session into the warning windows, then restored its deadlines and advanced the test generation so future alerts are not suppressed by test tags. Tapping the idle alert refreshed the idle deadline without changing the hard deadline. The owner then renewed from the phone with laptop approval; the server verified a new 179-day staggered period. Finally, the owner rotated the review secret in Cloudflare and completed recovery. The database confirms the recovery link was redeemed, old laptop/phone sessions were revoked, and old push subscriptions were removed. The review phone is now signed out and must be approved again to receive alerts.

Follow-up UX work: one shared pairing empty state, automatic dash formatting on both code forms, clear distinction between computer pairing and phone sign-in, explicit Safari installation guidance, and clearer recovery completion. The owner approved primary navigation Jobs, Loadout and Settings, with setup/account controls grouped under Settings. New recovery completion coverage brings dashboard tests to 90, for 472 standard tests in total. The final UI updates are deployed only to the isolated review as version e0899bbd-a436-4fe1-96c8-784f5bf57402. Public checks verify the protected Settings route and direct recovery-finish form. Automatic dashes were verified in the browser, and owner-device approval without a dash passes the HTTP test. The owner subsequently requested a proper gear and restored appearance/sign-out on the desktop sidebar. The gear now uses the MIT-licensed Heroicons cog-6-tooth; desktop retains those two utilities, while mobile keeps only three tabs. The earlier clipped screenshot was replaced by a clean 390×844 capture in docs/reviews/owner-access/settings-phone-clean.jpg. All 472 tests and typecheck pass. Hosted Node 22, Node 24 and Secret scan checks passed on source 2035b6c in https://github.com/dhannusch/pitwall/actions/runs/47554849557. The final documentation revision must also pass the protected checks. Production remains unchanged. Push and merge of PR #9 are approved. A new release is not yet authorized. Private state /tmp/pitwall-access-deploy/private.json contains only the old consumed bootstrap key, not the owner’s new recovery key.

### Prior release and acceptance evidence


P15 implementation landed on `main` as `c3d782f` through https://github.com/dhannusch/pitwall/pull/6 after the owner approved the final setup guide and install wording. Version 0.1.0 is published on npm and GitHub Releases. Trusted publishing is configured; its first actual automated publish is still unverified. P16 is next. The owner approved the common first-time flow: dashboard deploy, CLI and login checks, owner pairing, saved Loadout, one tiny test job and the agent skill. The code now builds a standalone JavaScript npm package and Worker bundle, offers a connector installer and `pitwall init`, and includes a manual release workflow. The installer code is on main. The `v0.1.0` source tag points to `c3d782f`; its non-publishing Release verification passed at https://github.com/dhannusch/pitwall/actions/runs/47430536915. The publish job was skipped. The npm package is https://www.npmjs.com/package/@dhannusch/pitwall and the public release is https://github.com/dhannusch/pitwall/releases/tag/v0.1.0. Public registry installation and CLI help passed after npm propagation completed.

Local validation: typecheck, the standard suite, isolated package tests and a real Codex first-run check pass. The live local check used a built and installed npm tarball and a fresh local dashboard; repeating init reused the same completed test job. The local result alone is not the public acceptance check; the separately recorded fresh-container and connector checks now pass under the owner-approved account substitution. Evidence is in `docs/reviews/p15/`. Hosted Node 22/24 CI passed on `0c041f0`: 450 standard tests and seven release checks, plus typecheck, docs, build, audit and secret scan. See the review evidence for the run link.

The owner explicitly approved publishing both npm and GitHub releases. The first upload required npm browser login, enabling 2FA, and a per-publication browser confirmation. The official npm CLI uploaded the exact verified tarball. Its registry integrity matched, and a fresh public install ran successfully. No login token was read or logged. The owner also confirmed the separate trusted-publisher grant for `dhannusch/pitwall`, `release.yml`, environment `release`. Its first actual automated publish remains unverified; npm requires successful first use within two days, or the trust configuration must be recreated. The release environment requires owner review and disallows administrator bypass. See `docs/RELEASING.md` and `docs/reviews/p15/release.json`.

A new Worker, `pitwall-install-ebc23b`, is deployed at https://pitwall-install-ebc23b.dhannusch.workers.dev using the built P15 bundle and a fresh SQLite Owner namespace. It is sign-in-protected. The initial deployment used authenticated Wrangler. The owner then provided the Cloudflare connector: a one-call installer update preserved the Owner namespace, admin secret and completed job. A separate one-call fresh install created `pitwall-connector-55f03b` at https://pitwall-connector-55f03b.dhannusch.workers.dev and its owner store passed the live check. Private state and the owner link are `/tmp/pitwall-p15-install-private.json`, mode 0600. Never print or commit its admin key or sign-in link. Config is `/tmp/pitwall-p15-wrangler.json` and deployment logs are `/tmp/pitwall-p15-deploy.log`.

Fresh container `pitwall-p15-check` uses image `pitwall-live`, has no mounted volumes, and has the tested tarball installed under `/home/node/pitwall-installed`. Its `PITWALL_HOME` is `/tmp/pitwall-p15-home`. Codex initially reported signed out. The owner paired it and completed Codex device sign-in. Init is ready. Its scratch job `job-0a8df4e8` completed with `PITWALL-READY` and no changed files; repeating init reused the same job. Its generated agent skill is `/tmp/pitwall-p15-home/skills/pitwall/SKILL.md`. Sanitized evidence is `docs/reviews/p15/onboarding-container.json`. Private connector-install metadata is `/tmp/pitwall-p15-connector-private.json`, mode 0600. Never print or commit its admin key or owner link. The live test Worker now has device-neutral sign-in copy requested by the owner. No CLI login credentials were copied into the fresh container.

The exact tested release artifacts remain in `/tmp/pitwall-v0.1.0-review`. Their manifest hashes, package identity and public registry integrity were verified. Tarball: `dhannusch-pitwall-0.1.0.tgz`. npm is now authenticated through the official CLI. Never read the npm credential file or print a login token. Source tag `v0.1.0` remains on `c3d782f`; do not move it. The initial manual bootstrap has no OIDC provenance claim. Follow the protected release workflow for the next approved version.

The owner reports that Grok Bot now supports MCP App UI cards. Pitwall already supplies a card. Verify its rendering during P16, while retaining the text and link fallback. Do not mark that rendering check passed based on the report alone.


Open-source preparation landed at `2bb7621`, based on `e606862`, with the owner's MIT license choice. It added contributor and security guidance, third-party notices, screenshots, CI and secret scanning. The public repository is https://github.com/dhannusch/pitwall. Private vulnerability reporting, dependency alerts, secret scanning, push protection and branch protections are enabled. Hosted Node 22/24 checks passed. The subsequent P15 release is recorded above; P16 remains next.

Validation on Node 24.4.1: typecheck and all 436 tests passed (protocol 55, daemon 314, dashboard 67). `npm run check:docs` passed for eight public documents and their local links. The local dashboard reconnect check passed with 435 events, none missing or duplicated, ordered delivery and secret masking intact. Full all-branch Gitleaks history scanning passed with five exact historical fixture exceptions. A source export scan including new files found only the same five reviewed fixtures. The README logo and theme-aware screenshots were inspected in a local rendered preview. The initial GitHub-hosted Node 22/24 CI run is in progress; local results do not substitute for its outcome. Evidence logs are `/tmp/pitwall-open-source-{typecheck,tests-final,live,audit-final,history-final}.log`.

The owner authorized source publication after the readiness review. Historical development metadata remains in the repository. See `docs/OPEN_SOURCE_READINESS.md`. This preparation does not implement or approve the P15 installer or publishing workflow.

P14 landed on main on 2026-12-04 after typecheck, all 436 tests, the local real-worker check and the required public Grok check passed. No Git push was performed.

Grok's **Pitwall review** connector is connected to the owner-approved isolated test container `pitwall-p13-check`, with read and job permissions only. It started `job-28e797c1`, which completed with `GROK-PITWALL-OK` and no changed files. The public floor showed the same job. Pitwall's database records exactly one tracked connector job and a cached mutation result. See `docs/reviews/p14/README.md`, `grok-live.json` and `grok-job-success.jpg`.

The isolated public review dashboard runs source `1fc400f`, version `65d26376-4ea7-4cea-af13-64e8ab9565aa`, at https://pitwall-review-5c5d05.dhannusch.workers.dev. The callback fix allows only the registered client origin on its OAuth consent page; other forms keep the same-origin policy. Public discovery and authentication checks pass. The optional card's contract and script syntax are checked, but rendering in a separate MCP Apps host is not verified. Grok's text/link fallback passed.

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
2. Verify the first actual automated npm publication before the new trusted-publisher configuration expires, or recreate that configuration before the next approved release. Do not publish a new version without owner approval.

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
