# Handoff

Updated 2026-12-04. Whoever picks this up next, Claude Code or Codex, starts here. Keep this file to the current state. History lives in git and in `docs/reviews/`.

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

Typecheck and all 274 tests pass on `main` (protocol 25, daemon 216, dashboard 33). Nothing is pushed to GitHub.

## In flight

P13 login health is in flight on `claude/p13`, in `.claude/worktrees/agent-aaa212f727152f33e`. Codex continued Claude Code's unfinished work there. Main is unchanged. P12 landed on main on 2026-12-04 after owner review.

P13 has login evidence checks, refused-turn handling, Codex device sign-in, the `/logins` dashboard page, floor and Loadout links, and owner-session/origin validation. Claude Code requires its own terminal login. Read the Logins section of DESIGN.md and `docs/reviews/p13/README.md`.

Typecheck and the complete 422-test suite pass: protocol 53, daemon 309, dashboard 60. The full suite passed after the existing multi-turn bridge test received enough time for its filesystem subprocesses. Final evidence is `/tmp/pitwall-p13-tests-verified.log`. The fresh `pitwall-p13-check` container has no existing login volumes. Startup detection, real code delivery and cancellation passed. The owner completed device sign-in. The tool confirmed it, the dashboard showed Signed in, and a real Codex job returned SIGNIN-OK. The storage/log scan found no known token patterns in Pitwall-owned data. Evidence is in `docs/reviews/p13/`, including `sign-in-success.jpg`. The owner confirmed the successful sign-in happened on their iPhone. The required P13 phone recovery check passed. An OpenAI session-ended redirect loop was reported before that successful attempt; its cause was not established. Review metadata is `/tmp/pitwall-p13-review.json`, mode 0600; never print its sign-in link. The review remains running and logs to `/tmp/pitwall-p13-live.log`.

P13 is ready for owner review. Do not merge before owner approval. No deployment or push was performed.

**P12 notes for whoever builds on it.** Pitwall writes only `~/.pitwall/loadout/` and passes it to each job through the drivers (DESIGN.md, "Where the loadout lives"). Claude gets `--append-system-prompt-file`, `--plugin-dir`, `--model`, `--effort` and `--permission-mode`. Codex gets `skills/extraRoots/set` on its own app-server, then `developerInstructions`, `model`, reasoning effort and sandbox on `thread/start` and `thread/resume`. Codex jobs still inherit the owner's own `~/.codex/config.toml`; Claude jobs ignore the owner's settings. Live check: `node dashboard/scripts/loadout-live.ts --container <name>` or `--local`.

Open from P12:

- The Claude login in the `pitwall-live-claude` volume is revoked. The owner logs in again with `docker exec -it pitwall-live claude`, then rerun the check with `--workers claude`. The Claude half passed on the Mac with `--local`.
- A dashboard that loses its data restarts revisions at 1, and the daemon ignores revisions below the one it holds. Not built.
- A job pinning a package at the instant an apply removes it is untested.
- Safari and the iPhone app are not checked for Loadout or the material.
- `src/bridge/bridge.test.ts` "resumes after timeout once the old turn ends" failed once under the full suite and passed on four reruns. Watch it.

## Next, in order

1. P13 login health: detect expired Claude or Codex logins and show the tool's own device-login code on the dashboard. Pitwall never reads or stores the token.
2. P14 remote MCP, P15 install and release, P16 smoke test on the real Grok Bot computer, per PLAN.md.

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

- Run CI on Node 22.18 or later once there is a remote.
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
