# Handoff

Updated 2026-12-03. Whoever picks this up next, Claude Code or Codex, starts here.

## Landed on main

| PR | Commit | What |
| --- | --- | --- |
| P1 | 651b9c4 | Workspaces, protocol types and wire parsers |
| P2 | 970faaf | Job store, transition table, driver interface |
| P3 | 873a109 | Claude driver (`claude -p` stream-json) |
| P4 | fd0d797 | Codex driver (`codex app-server`) |
| P5 | 1b13bea, 10799d1, 5ed06df | CLI, local daemon, folder management and wait timeouts |
| P6 | 731d7e8 | Ask, note, threads, inbox, signed webhooks and late answers |
| Integration | 9b315d3 | Tailer, pairing and durable dashboard streaming in the daemon |
| | 99fa3c1, 16586eb | Shared env scrub, spike removed |
| P7 | 3c990e2 | Log tailer for runs started without Pitwall |
| P8 | 38bdcd0 | Dashboard base: sign-in, pairing, daemon link, secret masking |
| P9 | 5238df0 | Job monitor, shared plan meters and approved Pitwall identity |
| P10 | e155060, 9e910a0 | Replay, thread, transient transcript, stop and neutral dark mode |

`main` passes typecheck and all tests. Nothing is pushed.

## In flight

P9 landed on main at `0ee477d` after owner approval. Typecheck, the complete 258-test run, the two-worker live check and browser checks passed. Nothing is pushed or deployed.

P10 landed on main at `9e910a0` after owner approval and the neutral-charcoal dark-mode correction. Typecheck and the complete 266-test suite passed again. The real phone stop check was 174 ms. The original blue dark surfaces are replaced in both real pages and the selected preview.

P11 is implemented locally on `codex/p11-push`. Open [notification settings](http://127.0.0.1:4174/notifications) or use the bell in the floor/job header. It has per-device opt-in, four preference switches, encrypted Web Push, durable delivery retries, a manifest and Home Screen icons. [Review notes](reviews/p11/README.md) record exact behavior and checks.

Typecheck and all 273 tests pass: protocol 25, daemon 216 and dashboard 32. The published encryption vector matches exactly. Browser review covered desktop/phone and both themes, with no horizontal overflow. The deployment dry run passed without publishing.

The owner approved refreshing Cloudflare sign-in and publishing an isolated review installation on 2026-12-03. Login was refreshed with account/user read and Worker write permissions. `pitwall-review-5c5d05` is deployed at [the HTTPS review address](https://pitwall-review-5c5d05.dhannusch.workers.dev), version `1729b22b-5782-4769-98ea-50f98d3aa5be`. It has a fresh admin secret and an empty separate Durable Object. No local history was imported and no other Worker was overwritten.

Public health, manifest and icon requests pass. Signed-out owner pages and private state/key endpoints return 401. Browser sign-in and notification settings work on the public installation. Deployment evidence is in `docs/reviews/p11/deployment.json` and `published-settings.jpg`.

The owner chose iPhone with Safari. Phone installation and permission are now pending owner action: open the separate one-time phone sign-in link, sign in through Safari, add to Home Screen, then open the app and enable notifications. A pending question asks the owner to confirm readiness. Do not trigger the four test events before that reply. Do not consume the phone sign-in link in the agent browser.

Private local deployment metadata is in `/tmp/pitwall-p11-public-review.json`, including the unused phone link and creation time. Links expire after 30 minutes. The admin secret is in `/tmp/pitwall-p11-secrets.json` with mode 0600; never print or commit it. Deployment config is `/tmp/pitwall-p11-review-config.json`. After the owner confirms installation and permission, run `dashboard/scripts/push-live.ts` against the HTTPS review URL with the admin secret passed privately. It triggers four synthetic events without touching real worker logins. Confirm all four arrived and obtain owner review before landing P11.

P11 remains unmerged. Do not start P12 until the phone check and owner review pass.

Open the local [floor preview](http://127.0.0.1:4173/) or see [the source and review notes](mockups/floor/README.md). The choices are **Control room** (worker cards), **Ledger** (task rows), and **Focus** (worker rail and selected job). Each has light and dark modes, phone and desktop layouts, job/thread inspection, and sample state changes. All data is fictional. Nothing is published.

A local server is running on port 4173. If it is no longer running, use `python3 scripts/preview-floor.py` (the detached server survives chat command sessions). Browser checks covered 1440x960 and 390x844, both themes for every direction, horizontal overflow, worker selection, job/thread dialogs, sample stop, recent-job navigation and demo state changes. Script syntax and whitespace checks passed. Twelve browser JPEGs and desktop/phone comparison images are saved under `docs/mockups/floor/screenshots/`.

Control room was the initial choice and has since been rejected. Its placeholder logo was not approved. The selected E preview now carries the approved branding.

P5 includes `allow`, `disallow`, `roots`, protected-folder checks, durable root-change audit events, and `--timeout` for `run --wait` and `reply --wait`. A timeout exits 1 with `wait_timeout` and the current job in `error.job`; the job keeps running. See [daemon/CLI.md](../daemon/CLI.md).

Root-change events use the reserved job id `daemon`, kind `message`, and a JSON line containing the action, path, agent and resulting roots. A pending event travels with the atomic config update and is recovered idempotently after a crash. The dashboard link now follows the durable store change feed, including these events.

## Selected direction and identity

The owner approved the existing project brief as the identity foundation: clear, precise oversight of parallel AI work, with no mascot. The proposed vector marks and decision record are in `docs/brand/pitwall/brand-pack/`. The selected preview includes licensed, locally bundled Sora and a review-only logo selector. The original E remains untouched.

Browser checks covered desktop and phone in both themes, loaded assets, and no horizontal page overflow. The identity board shows marks at 16, 24, 32, 64 and 128 pixels, with separate 256-pixel previews. Screenshots are under `docs/mockups/floor/selected/screenshots/` and the brand pack previews directory. Script syntax and whitespace checks passed. No live CLI jobs were needed for this prototype-only change.

The owner approved the header, wordmark and mark 1. The working dashboard now implements E with computer switching, tool and attention filters, a latest-activity inspector, recent results and a phone detail view. View state and focus survive polling. Full replay and stop remain P10.

Typecheck and all 258 tests pass. The redesigned floor passed the two-worker live check, 5/5, again. Browser review covered 1440-pixel desktop and 390-pixel phone widths in both themes, no horizontal overflow, loaded images, computer switching, tool filters, empty states, recent-job details and return navigation. Evidence and screenshots are in `docs/reviews/p9/README.md`. The current two-worker check log is `/tmp/pitwall-p9-selected-live.log`.

Inline backtick spans now render as escaped code in job rows, details, activity and results. Truncation preserves complete code tags. Typecheck and all 20 dashboard tests pass; unchanged protocol and daemon suites previously passed 24 and 214 tests. Desktop light and phone dark browser checks found no overflow. Evidence: `docs/reviews/p9/inline-code-desktop.jpg` and `inline-code-phone.jpg`.

The owner approved landing P9. Continue with P10.

## Archived independent options

The latest comparison is [port 4173, /independent/](http://127.0.0.1:4173/independent/), with a [five-option overview](http://127.0.0.1:4173/independent/overview.html). Each proposal is in its own A–E directory. All five were created by separate agents in fresh contexts using the same requested model. They received one shared [neutral project brief](mockups/floor/independent/BRIEF.md) and one assigned design reference each. No prior visual preferences, rejected mockups, past review feedback or other agents' work were supplied. The parent checked function and captured the proposals without restyling them. The owner subsequently selected E, followed by B.

All five have six active fictional jobs, shared plan readings, recent results, inspection, light/dark presentation and phone layouts. Parent syntax and asset checks passed. Browser checks covered desktop and phone, both themes, queue filtering and job inspection; no horizontal page overflow was found at phone width. Twenty captures and two overview images are in `docs/mockups/floor/independent/screenshots/`. The README records exact check coverage. No installed CLI jobs were run, and the real dashboard is unchanged.

These independent options remain archived. Continue with the selected direction above.

## Previous third-pass options

The latest review is [port 4173, /v3/](http://127.0.0.1:4173/v3/). Source: `docs/mockups/floor/v3/`. Studio has a warm canvas, saturated navigation and six individual job cards. Tempo has a cobalt application bar and six labeled activity lanes sharing a Now line. Plan usage stays separate from jobs. The lane shows elapsed activity rather than percentage complete.

The five requested design references were read from their authors' sources. Applicable product, accessibility, typography and interaction guidance was used. The preview remains code-native, with the existing product spec and prototype constraints taking precedence over marketing-page templates. Only the prototype and handoff changed. No global skills or hooks were installed, and the actual dashboard has not changed.

Browser verification covered both themes on desktop, intermediate and phone widths, no horizontal overflow, tool filtering, search and empty reset, threads, phone details, independent stop, question-panel updates and sample completion. Syntax, whitespace and selected text-contrast checks passed. See [the review notes](mockups/floor/v3/README.md) and the sixteen saved captures for exact coverage. The owner still needs to choose or revise a direction.

## Previous floor options

The new prototype switcher is [port 4173, /v2/](http://127.0.0.1:4173/v2/). Source and review brief: `docs/mockups/floor/v2/`. Workspace is a searchable job table with an inspector. Board groups individual jobs by state. Monitor has tool lanes with individual job cards and an inspector. Every option shows six active sample jobs, three for each tool, plus two completed jobs. One active Claude Code job needs input. Usage belongs to the tool plan and appears separately.

The owner asked to research design and UX skills before this pass. Relevant visual and interaction guidance was read from primary author repositories and applied. The prototype uses the existing official tool assets. No new global skills, dependencies, accounts or deployments were added.

Browser checks covered all three options in both themes on desktop and phone. Actual iframe CSS widths were 1309 and 354 pixels, without horizontal overflow. Search narrowed Claude jobs from three to one, empty search reset worked, job selection and the phone dialog worked, stop confirmation could be canceled, confirmed stop changed only one sample job, and Advance demo completed one job while the others remained active. Twelve screenshots and a comparison image are in `docs/mockups/floor/v2/screenshots/`. Script syntax and whitespace checks passed. The browser also logged an injected MutationObserver error during iframe navigation; these source files do not use MutationObserver, and the checked interactions worked.

Next: the owner chooses or revises the new direction. Then replace the P9 UI and rerun its required checks before asking for landing approval. The old implementation below is historical review evidence, not an approved design.

## P9 first implementation

Open the [live local floor](http://127.0.0.1:4174/). It uses the real Worker, Durable Object, daemon store and installed worker drivers. The browser is signed in. The detached local dashboard and the container link remain running for review. The older port 4173 page is the fictional mockup switcher.

The floor groups jobs by tool on each computer, showing all concurrent jobs inside the tool card. Each heading now includes its active-job count. It shows hiring agents, last activity, observed elapsed time, results and recent jobs. The owner requested actual tool logos; both icons now use unmodified artwork from the official vendor extensions, with source notes in `dashboard/src/ui/floor/assets/README.md`. It polls every two seconds and keeps last known activity visible during connection loss. Codex shows used percentages. Claude shows its reported status and reset time. Unknown windows stay unknown. Elapsed time starts at the first recorded activity, since the job protocol has no start timestamp.

Checks on macOS Node 24.4.1: typecheck and all 256 tests passed. The Linux live check passed 5/5 with both workers running together, three tool actions each, both cards settling, Codex percentages and Claude status/reset readings. Browser checks covered 1440x960 and 390x844 in light and dark, no horizontal overflow, persisted theme and real sign-in. No browser console errors were observed. See [review notes and screenshots](reviews/p9/README.md).

Small supporting changes carry Claude's status through the protocol and route the signed-in homepage to the floor. Real browser testing also found that `no-referrer` suppressed the sign-in form's Origin. Owner pages now use `same-origin`, retaining the same-origin form check without sharing referrers with other sites. Job replay and stop remain P10 work.

The local dashboard state is `/tmp/pitwall-p9-floor-state-final`. Its launcher metadata is `/tmp/pitwall-p9-review.json`. The container check log is `/tmp/pitwall-floor-live.log`; its source is `dashboard/scripts/floor-live.ts`. The check uses an isolated store, without importing old session logs. No login data was read. Nothing was pushed or deployed.

## Verified for P5

- macOS, Node 24.4.1: typecheck, all 231 tests, and 45/45 CLI live checks with both workers passed.
- Linux, Node 24.23.0: typecheck and all 231 tests passed. Codex and Claude each passed 28/28 CLI live checks separately. These include timeouts, continued execution, git commits, stop, daemon restart and session resume.
- The test teardown fix at `10799d1` passed ten consecutive suites before the CLI additions. Keep the Mac awake during tests with `caffeinate -i`.
- Nothing was pushed or deployed. CI is still owed once there is a remote.

The Linux `pitwall-live` container is running from `scripts/container/Dockerfile`, with Claude 2.1.104 and Codex 0.172.0. Both CLIs are logged in. Their login data stays with the CLIs in the named volumes `pitwall-live-claude` and `pitwall-live-codex`. Reuse this container rather than logging in again. It also has the dashboard sources, scripts and test configuration copied in for the full suite.

For another Linux CLI check: `docker exec pitwall-live npm run cli-live -w @pitwall/daemon`. Add `-- --workers claude` or `-- --workers codex` to run only one worker.

Branches and worktrees:

- `main` includes P6 and the integration. `p5-review` is the historical P5 review branch. Review worktree: `/private/var/folders/d1/9r8sfj9j7v1_npf5hhbrfbq80000gn/T/p5-review`.
- `p5-cli` at 4e684ff is the original P5 build. Worktree: `.claude/worktrees/agent-a7c6d887ccf86bdb3`.
- `p5-review-roots` at eedb8d4 is a separate implementation in `/private/var/folders/d1/9r8sfj9j7v1_npf5hhbrfbq80000gn/T/p5-roots`. It was clean when checked and was left untouched. It is not part of this landing.

## Daemon integration

The daemon starts the session tailer with the store database path and skips its own tracked sessions. `pitwall pair <dashboard-url>` exposes the existing pairing flow. The daemon discovers pairing without a restart and streams committed store changes. SQLite triggers record the change feed in the same transaction as each write. The link commits its source cursor and masked outbox writes together, so crashes cannot skip a change. Shutdown closes workers, the link and the tailer before closing the store.

Verified on macOS and Linux: typecheck and all 235 tests. The Linux real-daemon live check passed 6/6: CLI pairing, both direct workers appearing in status, tracked completion, tracked-session deduplication, audit replay after a 30-second network outage and offline daemon restart, and dashboard job delivery. Run it with `docker exec pitwall-live node daemon/scripts/integration-live.ts`.

One Codex scratch request timed out at 90 seconds without model output. A separate tiny scratch retry completed normally. The live integration's tracked worker was Claude; both tools were checked as direct runs. No authentication data was inspected.

## P6 bridge

Each job gets its own stdio MCP server with only `ask` and `note`. A job capability binds calls to that job. Questions, answers, notes, results and handoff parents are durable. The CLI adds `inbox`, `thread`, `run --parent`, and `reply --message-id` for idempotent retries. See [daemon/CLI.md](../daemon/CLI.md) for formats and webhook configuration.

An ask waits 120 seconds by default (`config.json` can set `askTimeoutSeconds`, up to 540). A timely answer returns through the tool. On timeout, the worker is told to end its turn, and the job stays `input-required`. A late answer waits for that turn to end, then resumes the same session. Pending questions survive daemon restarts. Stop prevents a late resume.

Optional `agents.json` maps hiring agents to webhook URLs and signing secrets. Short notices are signed with timestamped HMAC-SHA256 and retried from a durable queue until a 2xx response. Receivers deduplicate by message id; full text stays in the thread and inbox. Dashboard streaming picks up these messages through the existing store feed.

Checks: typecheck and all 250 tests passed on macOS and Linux. Linux bridge live checks passed 25/25: timely and late answers on both workers, same-session continuation, exact YAML output, notes, repeated answers, inbox cursors and signed webhook retries. Run `docker exec pitwall-live node daemon/scripts/bridge-live.ts`.

The normal CLI regression passed Claude's cases before a Codex resume stalled. The clean Codex rerun passed 28/28, including restart/resume. That failure exposed unbounded app-server startup and shutdown: RPC responses now have a 30-second deadline; Codex close escalates signals to its own process group after grace periods. Stop can close a worker whose start promise is unresolved. Regression tests cover silent startup and a process that ignores graceful close. No installed CLI was modified.

## Next, in order

1. Wait for the owner to install the HTTPS P11 review app and allow notifications. Send the four synthetic test alerts, confirm iPhone receipt, then obtain owner review before landing.
2. P10 to P16 per PLAN.md.

## Owed checks

- Run CI on Node 22.18 or later once there is a remote.

## Things learned the hard way

- Remove `CLAUDECODE`, `CLAUDE_*`, `MCP_*` and `ANTHROPIC_*` from a worker's environment (`daemon/src/drivers/env.ts`), or a Claude worker started from inside Claude Code misbehaves.
- The owner's default Claude model `opus[1m]` fails in `claude -p` without long-context credits. The Claude driver ignores user settings, so workers aren't affected.
- Codex with `approvalPolicy: never` blocks MCP tools unless each per-run server sets `default_tools_approval_mode: "approve"`.
- Codex's `workspace-write` sandbox blocks git commits in a worktree. The daemon adds narrow writable roots for that job's git folders.
- Claude reports one rate-limit window at a time (5h or week) with a status and reset time, but no used percent. Codex app-server reports both windows with a used percent.
- Docker's `--env-file` keeps quotes as part of the value.
- Running three Opus workers at once used up a 5-hour Claude window. Run one or two at a time.

- Claude 2.1.104 `auth login` omitted the browser-code prompt in Docker. Running `docker exec -it pitwall-live claude` and using its interactive login worked. The owner completes login in their terminal so tokens stay inside the CLI.
