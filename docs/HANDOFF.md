# Handoff

Updated 2026-12-03. Whoever picks this up next, Claude Code or Codex, starts here. Keep this file to the current state. History lives in git and in `docs/reviews/`.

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

Branch `codex/p12-loadout`. Only a design exists so far: an interactive preview at `http://127.0.0.1:4173/loadout/` (source `docs/mockups/floor/loadout/`) and a behavior proposal in its README. Nothing that writes files is built.

Status: Claude Code took over from Codex on 2026-12-03 at the owner's request. The owner found the first preview generic. Claude proposed a redesign that shows Loadout as a mirror of the computer: one grid of items by tool, each cell showing in sync, edited here, missing or will install, with drift shown as a real diff. The owner approved that layout.

**New material, approved 2026-12-03.** The owner found the existing colors and components too basic and picked a new material from Claude's design canvas (https://claude.ai/artifact/Vf9qhYgYusw4fJguLcZiLa, artboards "Loadout · new material" and "Component kit"). Light theme is **Frost**, dark theme is **Night**. It replaces the lavender light theme and the flat charcoal dark theme across the whole app, not only Loadout. Key traits: light from above, raised tiles in recessed wells, a dark icon rail, light 300-weight numerals, pill buttons with inner highlights, status lights with soft halos, small keycap chips, fine diagonal hatching for pending items, Geist and Geist Mono text, the approved Sora wordmark and mark.

- Frost: ground #D5DDE5, frame #E6EBF0, well #DCE3EA, raised #F5F7F9, text #141C2B, muted #5B6778, ink #141B2D, ok #22A565, warn #D8891F, miss #D6454A, pending #3E63F5.
- Night, Frost after dark with the same cool accent (owner's choice): ground #0B0E12, frame #141921, well #0F1318, raised #1C222B, text #E8EDF3, muted #95A1B2, ink #E8EDF3, ok #5FD39A, warn #F0B14E, miss #F27A7A, accent and pending #8FA8FF, active rail tile #A9BEFF. The behavior proposal (convergence contract, skill revisions, drift handling) is sound and should carry over.

To finish P12 after the design is agreed: build per PLAN.md, pass the repeated-apply and interrupted-apply tests, and the fresh-container check with two skills and one MCP server used by both tools. Then ask for owner review.

## Next, in order

1. P12 Loadout, as above.
2. P13 login health, P14 remote MCP, P15 install and release, P16 smoke test on the real Grok Bot computer, per PLAN.md.

## Running things and where they are

- **Review deployment.** With owner approval, a sign-in-protected review dashboard runs at `https://pitwall-review-5c5d05.dhannusch.workers.dev`. Its admin secret is in `/tmp/pitwall-p11-secrets.json` (mode 0600) and its config in `/tmp/pitwall-p11-review-config.json`. Never print or commit them. On 2026-12-03 Claude redeployed it with `main` at 716ca4f (Frost and Night, local times), version `f65d4d77-154a-4bbe-85d3-a5890b6fba2c`. To redeploy from another checkout, copy that config and point its `main` at that checkout's `dashboard/src/index.ts`. `/tmp` can be cleared on reboot. Make a fresh sign-in link through the authenticated API when needed.
- **Linux container `pitwall-live`** from `scripts/container/Dockerfile`, with both CLIs logged in. Logins stay inside the CLIs, in the volumes `pitwall-live-claude` and `pitwall-live-codex`. Reuse it rather than logging in again. Live checks:
  - `docker exec pitwall-live npm run cli-live -w @pitwall/daemon` (add `-- --workers claude` or `codex` for one)
  - `docker exec pitwall-live node daemon/scripts/integration-live.ts`
  - `docker exec pitwall-live node daemon/scripts/bridge-live.ts`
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
