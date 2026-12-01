# Pitwall driver spike

Throwaway. It exists to decide one thing: which driver mode Pitwall uses for each tool. See `../docs/DESIGN.md`, "Running jobs".

It runs three drivers through the same five scenarios inside a Linux container that stands in for the agent's computer: headless, no TTY, a clean home, and logins done the headless way.

| Driver | How it talks to the tool | send() while running | interrupt() | Follow-up after exit |
| --- | --- | --- | --- | --- |
| `claude-cli` | `claude -p --input-format stream-json --output-format stream-json --verbose` | another `user` line on stdin | `control_request` `interrupt` on stdin | new process with `--resume <session>` |
| `codex-exec` | `codex exec --json` | SIGINT, then `codex exec resume <id> "<msg>"` (exec has no stdin channel) | SIGINT | `codex exec resume <id>` |
| `codex-app-server` | `codex app-server` JSON-RPC over stdio | `turn/steer` | `turn/interrupt` | new process, `thread/resume`, `turn/start` |

All three use the installed, unmodified CLI binaries. None uses the Claude Agent SDK.

## Files

- `drivers.mjs`: the three drivers. Each has `start(task, { sessionId })`, `send(message)`, `interrupt()`, `close()`, and emits `event` (`{ job, at, kind: "message"|"tool"|"file"|"usage", line }`), `raw`, and `turn-end`.
- `ask-mcp.mjs`: a stdio MCP server with `ask(question)` and `note(text)`. It POSTs to the fake bot. `ask` waits up to `ASK_TIMEOUT_MS` (default 120000), then returns "no answer yet, finish your turn".
- `fake-bot.mjs`: plays the agent. Receives webhooks, `ask` and `note` over HTTP, and holds the five scenario playbooks: start, answer, steer, interrupt, resume.
- `run.mjs`: the harness. It plays the daemon: makes a fresh git fixture, runs a driver, posts `completed`/`canceled`/`failed` webhooks to the bot, records everything, and runs the checks.
- `login.md`: how the owner logs both tools in inside the container.

## Scenarios

1. `simple`: create `hello.js` and `test.js`, run `node test.js`.
2. `ask`: the task says to call `ask` before picking `settings.json` or `settings.yaml`. The bot answers YAML after 2s.
3. `steer`: run `node wait.js 20`, then write `blue` to `color.txt`. While the wait runs, the bot sends "green instead".
4. `interrupt`: run `node wait.js 60`, then create `done.txt`. The bot interrupts 2s into the wait.
5. `resume`: write a random word to `a.txt`. The bot closes the worker, resumes the session in a new process, and asks for the same word in `b.txt` from memory.

The fixture includes `wait.js` because Claude Code 2.1.104 refuses a bare foreground `sleep` and pushes it into a background task.

## Build

From the repo root:

```sh
docker build -t pitwall-spike spike/
```

Build args `CLAUDE_VERSION` (default `2.1.104`) and `CODEX_VERSION` (default `0.172.0`) pin the CLIs to the versions on the owner's laptop.

## Log in

Follow `login.md`. In short: `spike/.env` holds `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, and the `pitwall-codex-home` volume holds the Codex device login.

## Run

No `-t`, so there is no TTY, as on the agent's computer.

```sh
# everything: 3 drivers x 5 scenarios
docker run --rm --env-file spike/.env \
  -v pitwall-codex-home:/home/node/.codex \
  -v "$PWD/spike/out:/spike/out" \
  pitwall-spike node run.mjs all all

# one driver, some scenarios
docker run --rm --env-file spike/.env \
  -v pitwall-codex-home:/home/node/.codex \
  -v "$PWD/spike/out:/spike/out" \
  pitwall-spike node run.mjs codex-app-server steer,interrupt
```

Drivers: `claude-cli`, `codex-exec`, `codex-app-server`, or a comma list, or `all`. Scenarios: `simple`, `ask`, `steer`, `interrupt`, `resume`, or a comma list, or `all`. The exit code is 0 only when every check passed.

Optional environment, passed with `-e`:

- `CLAUDE_MODEL`, such as `haiku`, to save usage. Default: the account default.
- `CODEX_MODEL`, `CODEX_EFFORT` (such as `low`).
- `SANDBOX=bypass` (default) or `workspace-write`. `bypass` runs Claude with `--permission-mode bypassPermissions` and Codex with `--dangerously-bypass-approvals-and-sandbox`, since the container is the sandbox. `workspace-write` tries Codex's own Linux sandbox, which may not work inside an unprivileged container; that is worth one run to learn.
- `CLAUDE_PERMISSION_MODE` overrides the Claude mode.
- `ASK_TIMEOUT_MS` for the `ask` wait.

On Linux hosts, make `spike/out` writable by uid 1000 first (`mkdir -p spike/out && sudo chown 1000 spike/out`). Docker Desktop on macOS needs nothing.

## Output

`spike/out/<driver>/<scenario>/`:

- `checks.txt`: one `PASS`/`FAIL` line per check, then `INFO` lines for file events, usage and rate-limit findings, and timings.
- `result.json`: the same, plus the rate-limit samples, the session id and the fixture path.
- `raw.jsonl`: every line the CLI printed, with a timestamp.
- `events.jsonl`: the normalized events, plus `git` file events the daemon adds at each turn end.
- `bot.jsonl`: what the bot saw: `input-required`, answers, notes, webhooks.
- `stderr.log`: the CLI's stderr and exit code.

The usage line records whether token usage, rate-limit windows, used percent, and reset time appear in the stream. For Codex it also checks the session's rollout log in `CODEX_HOME/sessions`, the way the design's log tailer would.

## Host smoke runs

The same harness runs on a laptop with logged-in CLIs. It needs Node 22+ and a free localhost port:

```sh
cd spike && OUT_DIR=$PWD/out/host-smoke CLAUDE_MODEL=haiku CODEX_EFFORT=low node run.mjs all simple
```

The drivers strip `CLAUDE_*`, `CLAUDECODE`, `MCP_*` and `ANTHROPIC_*` variables inherited from a parent Claude Code session, except `CLAUDE_CODE_OAUTH_TOKEN`. Without that, a run launched from inside Claude Code inherits `MCP_CONNECTION_NONBLOCKING`, and the first turn starts before the `ask` server connects.
