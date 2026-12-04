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

Typecheck and all 274 tests pass on `main` (protocol 25, daemon 216, dashboard 33). Nothing is pushed to GitHub.

## In flight: P12 Loadout

Branch `claude/p12`, built by Claude Code on 2026-12-04 from `codex/p12-loadout`. It is complete and waits for owner review. Nothing is pushed or merged.

**Where the loadout lives.** Settled by tiny runs and recorded in DESIGN.md's Loadout section. Pitwall writes only `~/.pitwall/loadout/` and passes it to each job through the drivers. It never writes the owner's `~/.claude` or `~/.codex`, which a Claude worker ignores anyway under `--setting-sources project,local`. Claude gets `--append-system-prompt-file`, `--plugin-dir`, `--model`, `--effort` and `--permission-mode`. Codex gets `skills/extraRoots/set` on its own app-server, then `developerInstructions`, `model`, the reasoning effort and the sandbox on `thread/start` and `thread/resume`.

**What is built.**

- `protocol/src/loadout.ts`: the Loadout, its status per item and tool, and the four link messages (`loadout.apply`, `loadout.resolve`, `loadout.status`, `loadout.resolved`).
- `daemon/src/loadout/`: GitHub folder URLs resolved to a commit and read from that commit's tarball, with package checks (`github.ts`, `tar.ts`, `package.ts`); convergence with recorded hashes, temp files, staging folders, renames, backups and paused hand edits (`apply.ts`); each job's pinned setup in `jobs/<id>/loadout/` (`setup.ts`); CLI probes without a turn (`probe.ts`); and the service that applies saves, re-checks every 15 s and reports status through the store's change feed (`service.ts`).
- `dashboard/`: saved loadouts, statuses and skill lookups in the Durable Object, the `/api/loadout/*` routes, and the Loadout page in `dashboard/src/ui/loadout/`. Review evidence is in `docs/reviews/p12/`.

**Checks.** Typecheck and all tests pass: protocol 33, daemon 247, dashboard 56. The unit tests cover a repeated apply writing nothing, a crash at every step of an install and an update, drift with keep and restore, and package checks. The live check is `node dashboard/scripts/loadout-live.ts --container pitwall-p12` (or `--local`). See `docs/reviews/p12/README.md` for its results.

**Open.**

- The Claude login in the `pitwall-live-claude` volume is revoked ("OAuth access token has been revoked"), in `pitwall-live` too. Codex passed every check in a fresh container. The Claude half ran on this Mac instead, with a real daemon and `--local`, and passed every check. The owner needs to log in again with `docker exec -it pitwall-live claude`, then run the check with `--workers claude`.
- A dashboard that loses its data restarts revisions at 1, and the daemon ignores revisions below the one it holds. Pairing again would need to reset the daemon's loadout revision. Not built.
- Safari and the iPhone app are not checked for this page.

## Next, in order

1. P12 Loadout, as above.
2. P13 login health, P14 remote MCP, P15 install and release, P16 smoke test on the real Grok Bot computer, per PLAN.md.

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
