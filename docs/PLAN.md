# Pitwall v0 build plan

This plan builds the v0 scope in [DESIGN.md](DESIGN.md). It is a checklist. Each PR is one change with its own evidence, and the next PR starts only when the current one is green.

## What changes

The repo goes from a design and a throwaway spike to a working v0. That means a daemon and CLI on the agent's computer, a dashboard on Cloudflare, and a one-call install.

## Layout

```
protocol/    shared types and wire messages, no runtime code beyond parsers
daemon/      the pitwall CLI and daemon (Node 22+, TypeScript)
dashboard/   Cloudflare Worker and Durable Object (TypeScript, no UI framework)
scripts/     install, smoke and release scripts
```

The daemon ships to npm under a scoped name, because `pitwall` is taken there. The command is still `pitwall`.

## Landing order and dependencies

| PR | Change | Waits for | Review by owner |
| --- | --- | --- | --- |
| P1 | Scaffold and protocol types | none | |
| P2 | Job store and state machine | P1 | |
| P3 | Claude driver | P2 | |
| P4 | Codex driver | P2 | |
| P5 | CLI and local daemon | P3, P4 | yes |
| P6 | Bridge: ask, note, threads, webhooks | P5 | |
| P7 | Log tailer | P2 | |
| P8 | Dashboard base: sign-in, pairing, daemon link | P1 | |
| P9 | Floor and meters | P8, P5, mockups | yes |
| P10 | Job page: replay, live transcript, stop | P9 | yes |
| P11 | Push notifications | P8 | yes |
| P12 | Loadout | P8, P5 | yes |
| P13 | Login health | P8, P3, P4 | yes |
| P14 | Remote MCP on the dashboard | P8, P6 | |
| P15 | Install and release | all above | yes |
| P16 | Smoke test on the real Grok Bot computer | P15 | yes |
| P17 | GitHub sign-in: protocol and daemon | P13, P15b | yes |
| P18 | GitHub sign-in: dashboard row | P17 | yes |

P3 and P4 can be built side by side. So can P7 and P8, and P11 can run next to P9 and P10. Two PRs never edit the same files. The "Files" line in each section is the boundary.

The floor mockups come before P9. They are a prototype, not a PR. They follow DESIGN.md's floor description, with two or three directions behind one switcher. The owner picks one before P9 starts.

Every PR has the same base checks, so each section lists only what it adds.

- [ ] `npm run typecheck` and `npm test` pass.
- [ ] CI is green.
- [ ] The PR body says what was verified live and how.

## P1. Scaffold and protocol types

- [ ] **Waits for:** nothing.
- [ ] **Files:** `package.json`, `tsconfig.json`, `.github/workflows/ci.yml`, `protocol/`.
- [ ] **Change:** npm workspaces for `protocol`, `daemon` and `dashboard`, with CI that typechecks and tests. `protocol/` holds the `Worker`, `Job`, `JobState`, `Message` and `Event` types from DESIGN.md. It also holds branded ids, the wire messages between daemon and dashboard, and a parser for each wire message.
- [ ] **Result:** an empty workspace that builds, with one source of truth for every shape.
- [ ] **Unit:** each parser accepts a valid message and rejects a wrong `kind`, a missing id and an unknown job state.
- [ ] **Live:** none. Nothing runs yet.

## P2. Job store and state machine

- [ ] **Waits for:** P1.
- [ ] **Files:** `daemon/src/store/`, `daemon/src/drivers/driver.ts`.
- [ ] **Change:** an SQLite store (`node:sqlite`) for workers, jobs, messages and events. Job states change only through one transition table, so an illegal move such as `completed` to `working` throws. Every write is keyed by id, so replaying a write changes nothing.
- [ ] **Result:** jobs survive a daemon restart.
- [ ] **Unit:** every legal transition passes, and every illegal one throws. Writing the same message twice leaves one row.
- [ ] **Live:** kill the process mid-write in a loop of 100 runs. The store opens cleanly every time, with no half-written job.

## P3. Claude driver

- [ ] **Waits for:** P2.
- [ ] **Files:** `daemon/src/drivers/claude.ts`, `daemon/src/drivers/env.ts`.
- [ ] **Change:** a Claude driver, built against the interface P2 added in `daemon/src/drivers/driver.ts`, ported from `spike/drivers.mjs`. It runs `claude -p` with streaming JSON in and out, the per-run MCP config, the environment scrub, and the question tool turned off.
- [ ] **Result:** a Claude job runs, takes a message mid-run, stops and resumes.
- [ ] **Unit:** recorded raw events from the spike parse into the right normalized events. The environment scrub keeps only `CLAUDE_CODE_OAUTH_TOKEN` from the Claude variables.
- [ ] **Live:** the five spike scenarios pass in the Linux container, on the default model, not Haiku.
- [ ] **Perf:** time from interrupt to stop. The spike measured 47 ms. The PR fails above 500 ms.

## P4. Codex driver

- [ ] **Waits for:** P2.
- [ ] **Files:** `daemon/src/drivers/codex.ts`, `daemon/src/drivers/codex-protocol.ts`.
- [ ] **Change:** a Codex driver over `codex app-server`. It covers thread start, turns, `turn/steer`, interrupt, resume, and the rate limit reads and updates. The protocol types come from the app-server's own schema output, not from guesses.
- [ ] **Result:** a Codex job runs, steers in the same turn, stops, resumes and reports both usage windows.
- [ ] **Unit:** recorded raw events from the spike parse into the right normalized events. Rate limit messages become `Worker.limits`.
- [ ] **Live:** the five spike scenarios pass in the Linux container, on the default model and effort.
- [ ] **Perf:** time from interrupt to stop. The spike measured 50 ms. The PR fails above 500 ms.
- [ ] Once P3 and P4 have both landed, delete `spike/` in its own small PR.

## P5. CLI and local daemon

- [ ] **Waits for:** P3 and P4.
- [ ] **Files:** `daemon/src/cli/`, `daemon/src/daemon.ts`, `daemon/src/jobs.ts`.
- [ ] **Change:** `pitwall run`, `status`, `reply`, `stop` and `usage`. The CLI talks to a background daemon over a local socket and starts the daemon if it isn't running. `run` supports `--detach` and `--wait`, and returns JSON. `--worker auto` picks the worker with the most room in its 5-hour window. Each job gets its own git worktree, or a scratch folder outside git. Folders outside the allowlist are refused.
- [ ] **Result:** an agent can hire a worker with one command and get structured JSON back.
- [ ] **Unit:** auto picks the right worker given usage readings. A folder outside the allowlist is refused.
- [ ] **Live:** in the container, a script that plays the agent runs `pitwall run --detach`, polls `status`, sends `reply`, and calls `stop`. It does this for both workers.
- [ ] **Owner review:** the CLI's commands, flags and JSON output, because agents will learn them.

## P6. Bridge

- [ ] **Waits for:** P5.
- [ ] **Files:** `daemon/src/bridge/`.
- [ ] **Change:** the `ask` and `note` MCP server for each worker run, one thread per job, signed webhooks to the agent, an inbox the agent can poll (`pitwall inbox`), and the resume fallback when an answer comes late. Each message is delivered at least once, and its id keeps a repeat harmless.
- [ ] **Result:** a worker can ask the agent a question and get an answer, even if the agent is slow.
- [ ] **Unit:** the webhook signature verifies, and a changed body fails. A repeated message is stored once.
- [ ] **Live:** the ask scenario passes on both workers twice. Once the agent answers within the timeout. Once it answers after the worker ended its turn, and the session resumes with the answer.

## P7. Log tailer

- [ ] **Waits for:** P2.
- [ ] **Files:** `daemon/src/tailer/`.
- [ ] **Change:** the daemon watches each tool's own session logs and records runs started without Pitwall as jobs marked "untracked".
- [ ] **Result:** the owner sees work even when an agent skips Pitwall.
- [ ] **Unit:** fixture logs from both tools become the right jobs and events. A log file that is still being written is read again without duplicates.
- [ ] **Live:** in the container, run `claude -p` and `codex exec` directly, without Pitwall. Both runs appear in `pitwall status`.

## P8. Dashboard base

- [ ] **Waits for:** P1.
- [ ] **Files:** `dashboard/`, except `dashboard/src/ui/`.
- [ ] **Change:** a Worker with one Durable Object, using its SQLite storage. Sign-in copies Tack's pattern, with no tokens in URLs. Pairing works like this: the daemon shows a code, the owner enters it, and the daemon gets a key. The daemon keeps one outgoing WebSocket open, with reconnect and replay from the last acknowledged event. Secret patterns are masked on the daemon before anything is sent.
- [ ] **Result:** a paired daemon streams job events to the dashboard.
- [ ] **Unit:** the masking catches known key formats in a fixture transcript. A replayed event after reconnect is stored once.
- [ ] **Live:** pair a container daemon with `wrangler dev`, run a job, cut the network for 30 seconds, and restore it. No event is lost or duplicated.
- [ ] **Perf:** event delay from daemon to dashboard. Measure it first with an empty Worker. The PR fails above 1 second at p95.

## P9. Floor and meters

- [ ] **Waits for:** P8, P5, and the owner's pick of a floor mockup.
- [ ] **Files:** `dashboard/src/ui/floor/`, `dashboard/src/ui/meters/`.
- [ ] **Change:** the floor from DESIGN.md in the chosen direction, with live meters for each plan. Codex shows used percent. Claude shows status and reset time.
- [ ] **Result:** the owner opens the dashboard and sees what every worker is doing right now.
- [ ] **Live:** run two jobs at once, one per worker. Both cards update as the work happens and settle when each job ends. Screenshot it at phone width and desktop width, in light and dark.
- [ ] **Owner review:** yes.

## P10. Job page

- [ ] **Waits for:** P9.
- [ ] **Files:** `dashboard/src/ui/job/`, `daemon/src/stream.ts`.
- [ ] **Change:** the replay from DESIGN.md, the thread, a live transcript streamed from the daemon and never stored, and a stop button.
- [ ] **Result:** the owner can follow or replay any job and stop it from a phone.
- [ ] **Live:** open a running job on a phone-width screen and press stop. The job ends as `canceled` within 2 seconds. Check the Durable Object's storage, and confirm the full transcript isn't in it.
- [ ] **Owner review:** yes.

## P11. Push notifications

- [ ] **Waits for:** P8.
- [ ] **Files:** `dashboard/src/push/`, `dashboard/src/ui/pwa/`.
- [ ] **Change:** the PWA manifest, Web Push sign-up, and pushes for a finished job, a failed job, an expired login, and a window above 80%.
- [ ] **Result:** the owner hears about important events without opening the dashboard.
- [ ] **Live:** install the PWA on a phone and trigger each of the four events. Each one arrives.
- [ ] **Owner review:** yes, for which events push and how they're worded.

## P12. Loadout

- [ ] **Waits for:** P8 and P5.
- [ ] **Files:** `daemon/src/loadout/`, `dashboard/src/ui/loadout/`.
- [ ] **Change:** the Loadout page and a daemon step that makes the computer match it. It covers skills for both tools, one instructions file written to `CLAUDE.md` and `AGENTS.md`, MCP servers without secrets, and defaults. Hand edits show as drifted, with keep or restore.
- [ ] **Result:** the owner sets up the agent's computer from the dashboard.
- [ ] **Unit:** applying the same loadout twice changes nothing the second time. A crash halfway through a run, followed by another run, ends in the same state.
- [ ] **Live:** in a fresh container, pick two skills and one MCP server, then save. A Claude job and a Codex job can both use them. Then edit `AGENTS.md` by hand, and the page shows it as drifted.
- [ ] **Owner review:** yes.

## P13. Login health

- [ ] **Waits for:** P8, P3 and P4.
- [ ] **Files:** `daemon/src/logins.ts`, `dashboard/src/ui/logins/`.
- [ ] **Change:** the daemon checks each login on start and after any authentication error. When one has expired, the dashboard says so and shows the tool's device-login code. Pitwall never reads or stores the token the login produces.
- [ ] **Result:** the owner fixes an expired login from a phone.
- [ ] **Live:** start a container with no Codex login. The dashboard shows the code, and signing in on a phone makes the next job work. Check that no token appears in any Pitwall log or storage.
- [ ] **Owner review:** yes.

## P14. Remote MCP on the dashboard

- [ ] **Waits for:** P8 and P6.
- [ ] **Files:** `dashboard/src/mcp/`.
- [ ] **Change:** an MCP endpoint on the dashboard with OAuth. It offers the same operations as the CLI and passes them to the daemon over its WebSocket. This lets an agent use Pitwall as a Grok custom connector, which must be on the public internet. Results include a card that polls for job updates when the host supports server tool calls. Results also include text and a job link.
- [ ] **Result:** an agent can hire workers through a connector, not only through a shell.
- [ ] **Live:** add the endpoint as a custom connector in Grok and have the agent start a job. It shows up on the floor.

## P15. Install and release

- [ ] **Waits for:** all PRs above.
- [ ] **Files:** `scripts/`, `AGENTS.md`, `README.md`, `.github/workflows/release.yml`.
- [ ] **Change:** a one-call dashboard install through a Cloudflare connector, following Tack's installer. `pitwall init` on the agent's computer finds the CLIs, checks their logins, pairs, applies the first loadout and runs a test job. It also writes the skill file that teaches the agent how to use Pitwall. The release workflow publishes the npm package and the dashboard bundle.
- [ ] **Result:** a new owner goes from nothing to a first job by asking their agent.
- [ ] **Live:** a clean Cloudflare account and a fresh container. The agent follows `AGENTS.md`, and the first job appears on the floor.
- [ ] **Owner review:** yes, for the onboarding checklist and the install wording.

## P15a. Owner device access correction

Approved design: 2026-12-05. Complete before the remaining P16 phone test.

- **Change:** retire bootstrap access, add approved app codes and renewal, Devices with revocation, browser-generated Cloudflare recovery keys, rolling idle sessions and staggered hard deadlines, scheduled expiry reminders and new-device alerts.
- **Checks:** protocol boundary and state-machine tests, real workerd HTTP checks, typecheck, full tests, release build and release checks. Exercise consumed keys, concurrent redemption, expired codes, self-renewal refusal, notification ownership and revocation.
- **Live:** isolated dashboard. On a real iPhone, approve the Home Screen app separately from Safari, enable notifications, verify new-device and expiry alerts, renew from another live device, revoke access and complete Cloudflare key rotation/recovery. Do not use the production account's owner sessions as disposable test data.
- **Owner review:** required before landing. Deployment, merge and publication still require owner authorization. The current public 0.1.0 release does not include this correction.

## P15b. Claude browser completion

Approved 2026-12-05. Complete before the remaining Claude part of P16.

- **Change:** start the unmodified CLI from Tool sign-in, show the official approval page and accept an encrypted one-time completion code without a remote terminal. Keep Codex device sign-in. Prefer the saved Claude login only for this Pitwall installation after success.
- **Checks:** protocol schemas, real child-process tests, browser-to-daemon encryption, wrong codes, cancellation, expiry, restart invalidation, no durable completion data, old-daemon guidance, typecheck, all tests and package checks.
- **Live:** prepare the official CLI flow in a fresh Linux home, exercise the whole local browser path with a synthetic CLI, then use an isolated public review and actual Claude Code. The owner completes browser approval and enters the code only in Pitwall. Verify one tiny Claude job before claiming authentication accepted. Never read login files or ask for a saved token.
- **Owner review:** required before merge and publication. The owner completed real sign-in and approved this flow. The isolated Claude ask/reply and restart checks passed. Real Bot P16 acceptance remains separate.

## P16. Smoke test on the real Grok Bot computer

Grok Bot rendered the card for `pitwall_run` job-490e1ab3 on 2026-12-11. A live host check of the new polling behavior remains open.

- [ ] **Waits for:** P15.
- [ ] **Change:** none in code, unless the smoke test fails.
- [ ] **Live:** your Grok Bot installs Pitwall, hires each worker once, answers one `ask`, and you stop one job from your phone. Record the OS, the shell, and whether routine webhooks carry the request body.
- [ ] **Owner review:** yes.

## P17. GitHub sign-in: protocol and daemon

- [ ] **Waits for:** P13 and P15b.
- [ ] **Files:** `protocol/src/login.ts`, `protocol/src/wire.ts`, `daemon/src/logins.ts`, `dashboard/src/owner.ts`.
- [ ] **Change:** the owner can sign the computer's GitHub CLI in to github.com from Tool sign-in, the same way Codex signs in. The daemon runs `gh auth login --web`, shows its code, then runs `gh auth setup-git` so git pushes through `gh`. It checks `gh auth status` at start and every 5 minutes and reports `ok`, `missing` or `not-installed`, never the account. GitHub is a login target, not a worker. The dashboard stores the status and flow. Its GitHub row comes in a later PR.
- [ ] **Unit:** the recorded `gh` output, start, cancel, success and failure with a fake runner, one `setup-git` per success, the status mapping, the wire schemas and the dashboard storing the status.
- [ ] **Live:** in a fresh container with `gh` and no GitHub login, start GitHub sign-in from the dashboard, enter the code on a phone, then push a branch from a tiny job. Check that no token or account name appears in any Pitwall log or storage.
- [ ] **Owner review:** yes.

## P18. GitHub sign-in: dashboard row

- [ ] **Waits for:** P17.
- [ ] **Files:** `dashboard/src/ui/logins/index.ts`, `dashboard/src/owner.ts`, `dashboard/src/ui/floor/logos.ts`.
- [ ] **Change:** Tool sign-in shows a third card, GitHub, after Claude Code and Codex. Its label comes from the reported GitHub status. It shows the device code and the GitHub sign-in link while waiting, offers Start, Cancel and Check sign-in, and asks for the GitHub CLI when it is not installed. "Connected" shows only when the flow succeeded and the status is still `ok`. A later status that is not `ok` clears a stored success.
- [ ] **Unit:** each card state, Connected only with an `ok` status, and Start sending `login.start` for `github`.
- [ ] **Live:** on a computer with `gh` and no GitHub login, sign in from the GitHub card on a phone and see it turn to Signed in.
- [ ] **Owner review:** yes.

## Still unproven

- What OS and shell the Grok Bot computer runs, and how Grok Bot's shell calls handle a detached command. P16 settles it. The container is a stand-in until then.
- Whether Grok Bot routine webhooks pass the request body. P6 sends a short wake-up that works either way.
- A used percent for Claude. P9 shows status and reset time unless another source turns up.
- Driver behavior on full-size models. P3 and P4 rerun the spike on default models.

## Owner decisions before P9

- The floor direction, picked from the mockups.
- The visual style. It could match Tack's black, white and grey look or have its own.
