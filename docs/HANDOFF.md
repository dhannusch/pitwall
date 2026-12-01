# Handoff

Updated 2026-12-01. Whoever picks this up next, Claude Code or Codex, starts here.

## Landed on main

| PR | Commit | What |
| --- | --- | --- |
| P1 | 651b9c4 | Workspaces, protocol types and wire parsers |
| P2 | 970faaf | Job store, transition table, driver interface |
| P3 | 873a109 | Claude driver (`claude -p` stream-json) |
| P4 | fd0d797 | Codex driver (`codex app-server`) |
| | 99fa3c1, 16586eb | Shared env scrub, spike removed |
| P7 | 3c990e2 | Log tailer for runs started without Pitwall |
| P8 | 38bdcd0 | Dashboard base: sign-in, pairing, daemon link, secret masking |

`main` passes typecheck and all tests. Nothing is pushed.

## In flight

**P5, the CLI and local daemon.** Built and passing its live check (37 of 37 on macOS). Two things block it from landing.

1. **Owner review of `daemon/CLI.md`.** Decided 2026-12-01, to build before P5 lands:
   - The agent manages the allowed folders itself: `pitwall allow <path>`, `pitwall disallow <path>`, and `pitwall roots` to list them. Refuse `/`, the home folder itself, and the folders that hold logins and Pitwall's own data (`~/.ssh`, `~/.claude`, `~/.codex`, `~/.pitwall`, `~/.config`, `~/.aws`, `~/.gnupg`). Record every change as an event so the owner sees it on the dashboard.
   - Add `--timeout <seconds>` to `run --wait` and `reply --wait`. On timeout, print the job as it stands with a stable error code. The job keeps running.
   - `--worker auto` stays as built, preferring Codex on ties.
   After these are built and CLI.md is updated, the owner gets one last look.
2. **Flaky daemon tests.** Three back-to-back runs: 173/173 passed, then 4 failed in 4 files (daemon, jobs, Codex driver, tailer) in a run that took over 10 minutes, then 1 failed. A fix is in progress on branch `p5-review`. The suspected shared cause is timing, shared state between parallel test files, or leaked daemon processes. The bar is 10 green runs of `npm test` in a row with no test processes left running.

Branches:

- `p5-cli` at 4e684ff is P5 as built, based on 16586eb. Worktree: `.claude/worktrees/agent-a7c6d887ccf86bdb3`.
- `p5-review` is main plus P5 (1b13bea), where the flake fix goes. Worktree: `/private/var/folders/d1/9r8sfj9j7v1_npf5hhbrfbq80000gn/T/p5-review`. It may hold uncommitted work if a session stopped mid-fix. Check `git -C <worktree> status` first.

To land P5: finish the flake fix on `p5-review`, get the owner's yes on CLI.md, then fast-forward `main` to `p5-review`.

## Next, in order

1. Land P5 as above.
2. Wire P7 and P8 into the daemon. Start the tailer with the store's database path and `isTracked = sessionId => store.listJobs().some(j => !j.untracked && j.sessionId === sessionId)`. Start the link once the computer is paired. This is small. It can go with P6 or on its own.
3. P6, the bridge (`ask`, `note`, threads, webhooks, inbox).
4. Floor mockups (two or three directions, owner picks), then P9.
5. P10 to P16 per PLAN.md.

## Owed checks

- Rerun the live checks in the Linux container (`scripts/container/Dockerfile` on `p5-cli`). The owner must log in again: `claude setup-token` into an env file with no quotes around the value, and `codex login --device-auth` into a named volume. Codex's Linux sandbox may treat `.git` differently from macOS.
- Run CI on Node 22.18 or later once there is a remote.

## Things learned the hard way

- Remove `CLAUDECODE`, `CLAUDE_*`, `MCP_*` and `ANTHROPIC_*` from a worker's environment (`daemon/src/drivers/env.ts`), or a Claude worker started from inside Claude Code misbehaves.
- The owner's default Claude model `opus[1m]` fails in `claude -p` without long-context credits. The Claude driver ignores user settings, so workers aren't affected.
- Codex with `approvalPolicy: never` blocks MCP tools unless each per-run server sets `default_tools_approval_mode: "approve"`.
- Codex's `workspace-write` sandbox blocks git commits in a worktree. The daemon adds narrow writable roots for that job's git folders.
- Claude reports one rate-limit window at a time (5h or week) with a status and reset time, but no used percent. Codex app-server reports both windows with a used percent.
- Docker's `--env-file` keeps quotes as part of the value.
- Running three Opus workers at once used up a 5-hour Claude window. Run one or two at a time.
