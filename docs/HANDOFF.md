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

**P5, the CLI and local daemon.** The approved CLI additions are built on `p5-review`. The owner approved the CLI and landing P5 on 2026-12-01, after the Linux checks pass. Do not fast-forward `main` before those checks pass.

Built on `p5-review`:

- `pitwall allow <path>`, `pitwall disallow <path>` and `pitwall roots`. Paths are canonicalized. Protected folders and their descendants are refused, including a custom `$PITWALL_HOME`. The guard also applies to `run --dir` under broader roots.
- Each root change records the action, path, agent and resulting roots as an event. Events use the reserved job id `daemon`, kind `message`, and a JSON line. A pending event travels with the atomic config update and is recovered idempotently after a crash. Dashboard delivery still awaits the P7/P8 wiring below.
- `run --wait --timeout <seconds>` and `reply --wait --timeout <seconds>`. Expiry exits 1 with `wait_timeout` and the current job in `error.job`. The job keeps running. Timeout without `--wait` is refused. Fractions are accepted.
- `--worker auto` still prefers Codex on ties.
- A malformed config does not prevent `status` or `stop`, including after a daemon restart.

Checks on macOS with Node 24.4.1:

- `npm run typecheck` passed.
- `npm test` passed all 231 tests: 22 protocol, 197 daemon and 12 dashboard. Coverage includes protected paths, audit recovery, timeouts and daemon socket checks. Local sockets need execution outside the agent sandbox. Keep the machine awake with `caffeinate -i`.
- The expanded CLI live check passed 45/45 with installed Claude and Codex. Both workers kept running after a timeout, committed their results, stopped on request, and resumed after a daemon restart. Folder management passed too.
- Linux `npm run typecheck` and all 231 tests passed. Codex Linux live checks passed 28/28, including commits, stop, timeouts and restart/resume. Claude Linux live checks remain owed below. The `pitwall-live` container is built and running from `scripts/container/Dockerfile`, with Claude 2.1.104, Codex 0.172.0 and Node 24.23.0. CLI logins use the named volumes `pitwall-live-claude` and `pitwall-live-codex`. Nothing was pushed or deployed.

The earlier flaky teardown was fixed at `10799d1`. Most earlier failures were the Mac sleeping with the lid closed. The fixed suite passed ten consecutive runs before these CLI additions.

Branches:

- `p5-cli` at 4e684ff is P5 as originally built, based on 16586eb. Worktree: `.claude/worktrees/agent-a7c6d887ccf86bdb3`.
- `p5-review` contains main, P5, the teardown fix and the CLI additions. Main's later documentation commits were merged into it so it can eventually land by fast-forward. Worktree: `/private/var/folders/d1/9r8sfj9j7v1_npf5hhbrfbq80000gn/T/p5-review`. Check its status before continuing.

To land P5: finish the owed Linux check, then fast-forward `main` to `p5-review`. Do not start P6 before P5's checks pass.

## Next, in order

1. Land P5 as above.
2. Wire P7 and P8 into the daemon. Start the tailer with the store's database path and `isTracked = sessionId => store.listJobs().some(j => !j.untracked && j.sessionId === sessionId)`. Start the link once the computer is paired. This is small. It can go with P6 or on its own.
3. P6, the bridge (`ask`, `note`, threads, webhooks, inbox).
4. Floor mockups (two or three directions, owner picks), then P9.
5. P10 to P16 per PLAN.md.

## Owed checks

- Codex login is complete in the Linux container. For Claude, use `docker exec -it pitwall-live claude` and complete the interactive login with its new browser link and code prompt, then `/exit`. `claude auth login` on 2.1.104 omitted the code prompt after browser approval. The owner completes these in their terminal so tokens stay inside the CLIs. Then run `docker exec pitwall-live npm run cli-live -w @pitwall/daemon -- --workers claude`. Codex already passed 28/28 separately. Codex's Linux sandbox may treat `.git` differently from macOS.
- Run CI on Node 22.18 or later once there is a remote.

## Things learned the hard way

- Remove `CLAUDECODE`, `CLAUDE_*`, `MCP_*` and `ANTHROPIC_*` from a worker's environment (`daemon/src/drivers/env.ts`), or a Claude worker started from inside Claude Code misbehaves.
- The owner's default Claude model `opus[1m]` fails in `claude -p` without long-context credits. The Claude driver ignores user settings, so workers aren't affected.
- Codex with `approvalPolicy: never` blocks MCP tools unless each per-run server sets `default_tools_approval_mode: "approve"`.
- Codex's `workspace-write` sandbox blocks git commits in a worktree. The daemon adds narrow writable roots for that job's git folders.
- Claude reports one rate-limit window at a time (5h or week) with a status and reset time, but no used percent. Codex app-server reports both windows with a used percent.
- Docker's `--env-file` keeps quotes as part of the value.
- Running three Opus workers at once used up a 5-hour Claude window. Run one or two at a time.
