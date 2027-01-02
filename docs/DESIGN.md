# Pitwall design

Status: v0 implementation in progress. See [HANDOFF.md](HANDOFF.md) for landed work and current checks.

## What Pitwall is

Pitwall lets a personal agent, such as a Grok Bot, use the Claude Code and Codex subscriptions its owner already pays for. The agent runs on its own computer, where both command line tools are installed and logged in. Pitwall turns those tools into workers the agent can hire, and it shows the owner what the workers are doing.

Pitwall is open source and self-hosted. It works on its own. It also works with Tack, but never depends on it.

## Problems it solves

1. **The owner can't see the work.** It lives in log files on the agent's computer. Nobody can tell which agent asked for what, what the worker did, or how much of the plan it used.
2. **Long jobs block the agent.** A 20-minute coding task ties up the agent's shell call or times out.
3. **Each tool has its own flags.** Headless mode, permissions, output format and resume all differ. A wrong flag leaves a run waiting on a prompt nobody will answer.
4. **Usage limits are a surprise.** A job dies when the 5-hour window runs out.
5. **Logins expire without warning.** The owner finds out only after the work failed.
6. **Results are a wall of text.** The agent needs a summary, the changed files, the diff, and a session id for follow-ups.
7. **Setup is manual.** Skills, instructions, MCP servers and defaults have to be set up by hand on a computer the owner rarely touches.
8. **Agents can't talk to each other.** A worker with a question has no way to ask the agent that hired it.

## Words

- **Agent.** The personal agent that hires workers, such as a Grok Bot. It is the manager.
- **Worker.** One logged-in tool on the agent's computer, such as Claude Code on a Max plan.
- **Job.** One task given to one worker. The dashboard may call a job a *stint*.
- **Thread.** The messages that belong to one job.
- **Loadout.** The setup the owner wants on the agent's computer, declared in the dashboard.
- **Daemon.** The Pitwall process on the agent's computer.
- **Dashboard.** The Pitwall web app the owner opens on a phone or laptop.

## Parts

```
 owner's phone ── dashboard (Cloudflare Worker + Durable Object)
                        ▲ one outgoing WebSocket
 agent's computer ── pitwall daemon ── claude, codex
        ▲                  │
   Grok Bot  ◀── webhook ──┘
```

### The daemon and CLI

One install on the agent's computer.

- `pitwall run "task" --worker claude|codex|auto --dir ~/repo` starts a job. `--detach` returns `{ job_id }` at once. `--wait` blocks and returns the result.
- `pitwall start` ensures the daemon is running. `pitwall autostart` checks, installs, or removes startup configuration for the selected Pitwall home.
- `pitwall status`, `pitwall reply <job> "..."`, `pitwall stop <job>`, `pitwall usage`.
- `pitwall pr <job>` has the daemon, not the worker, push the job's branch to `origin` and open a pull request with the owner's `gh` login. It never forces a push, never pushes another branch, and returns the open pull request when run again. The dashboard's "Open PR" button calls the same daemon function.
- `pitwall mcp` offers the same operations as MCP tools.
- A log tailer reads each tool's own session logs, so runs started without Pitwall still show up.
- The daemon opens one outgoing WebSocket to the dashboard. Live updates, stop, loadout changes and transcript streaming share it. The agent's computer needs no open ports.

### The dashboard

A Cloudflare Worker with one Durable Object, deployed to the owner's own account. An agent with a Cloudflare connector can install it in one call. It is a PWA, so the owner can add it to a phone's home screen.

Cloudflare is the only host. A dashboard on a laptop would be down whenever the laptop sleeps.

Pages that show changing state refresh themselves through one shared loop in `dashboard/src/ui/material/live.ts`. It refreshes on an interval while the page is visible, and at once when the phone wakes, the tab regains focus or the network returns. It aborts a request that a sleeping phone left hanging. The header shows **Live** with the age of the last update, or **Reconnecting…** when the dashboard does not answer. Tapping it refreshes. Job clocks tick in the browser from the job's first activity, counted on the server's clock. A Working light pulses only while the job's last activity is under a minute old.

A daemon restart drops its link for a few seconds. Pages show a computer as offline only after 15 seconds without its link. Commands still need an open link.

## Data model

```ts
type Worker = {
  id: WorkerId
  tool: "claude" | "codex"
  plan: string
  login: "ok" | "expired" | "missing"
  limits: { window: "5h" | "week"; usedPercent?: number; resetsAt: Date }[]
}

type JobState =
  | "submitted" | "working" | "input-required" | "idle"
  | "completed" | "canceled" | "failed"

type Job = {
  id: JobId
  parent?: JobId
  requestedBy: AgentId
  worker: WorkerId
  task: string
  dir: string
  sessionId?: string
  state: JobState
  untracked?: boolean
  dismissed?: true
  result?: { summary: string; files: string[]; diff?: string; branch?: string }
  pr?: { url: string; number?: number }
}

type Message = {
  id: MessageId
  job: JobId
  from: { owner: true } | { agent: AgentId } | { worker: JobId }
  kind: "question" | "answer" | "steer" | "note" | "result"
  body: string
  at: Date
}

type Event = {
  id: EventId
  job: JobId
  at: Date
  kind: "message" | "tool" | "file" | "usage"
  line: string
}
```

Job states use the task state names from A2A (Agent2Agent), so an A2A adapter can be added later as a translation layer.

## Running jobs

The daemon runs each job through a driver with four methods: start, send, interrupt and events. The spike in `spike/` settled how each driver talks to its tool.

- **Claude Code.** The driver runs the installed `claude` binary in print mode with streaming JSON in and out. A message sent mid-run is applied after the current step, with no restart.
- **Codex.** The driver runs `codex app-server` over stdio. It steers within the same turn, stops in about 50 ms and keeps the process alive, and reports used percent and reset time for each usage window. `codex exec --json` passed too, but it can only steer by killing and resuming the run, and it reports no usage windows.

Before it starts a worker, the daemon removes `CLAUDECODE`, `CLAUDE_*`, `MCP_*`, `ANTHROPIC_*` and `__CURSOR_SANDBOX*` variables from the worker's environment. The daemon drops `CLAUDE_CODE_OAUTH_TOKEN` and uses the CLI’s own login. It also removes secret-looking variables by default: names ending in `_TOKEN`, `_SECRET`, `_PASSWORD`, `_API_KEY` and similar, names containing `SECRET`, well-known names such as `GH_TOKEN` and `CLOUDFLARE_API_TOKEN`, and every name in `CLOUD_AGENT_INJECTED_SECRET_NAMES`. It checks values up to 64 KiB for shell assignments to secret names, private key headers, and known token formats. Names in the daemon's `PITWALL_WORKER_ENV_ALLOW` bypass the secret name and value checks. See [SECURITY.md](../SECURITY.md#worker-environment). The Claude driver also turns off the built-in question tool, which nobody can answer in print mode. Changed files come from `git status` after each turn, because Codex often writes files through shell commands that produce no file events.

Pitwall does not use the Claude Agent SDK. Anthropic's terms say third-party developers may not offer claude.ai login or route requests through subscription credentials, and must not collect or store those credentials. An end user signing in to the unmodified Claude Code binary is allowed. So Pitwall drives the tools the owner installed and logged in to, and never touches a token.

Each job runs in its own git worktree or scratch folder. The daemon refuses folders outside an allowlist.

A job in a repo gets a worktree on branch `pitwall/<job id>`. The daemon adds short guidance to that worker's instructions, after the loadout's own. It names the branch and the repo, and says how to publish: commit on the branch, `git push -u origin HEAD`, and `gh pr create --base <default branch> --head pitwall/<job id>`. It says to publish only when the task asks, never merge, never push to the default branch, never force-push, put the pull request URL in the summary, and not try to sign in when `gh` or the push is refused. On every start and resume the daemon writes `<jobs>/<id>/instructions.md`, outside the worktree: the job's pinned instructions, then the guidance. Claude gets that file with `--append-system-prompt-file`, and Codex gets its text as `developerInstructions`. The pin itself never changes. A scratch job has no branch and gets no guidance.

### Coding tool updates

The daemon checks installed versions at startup and caches public release metadata for 12 hours. A failed lookup retries after an hour. Detection runs without a model turn. The daemon uses npm release tags for npm installs, the matching cask feed for Homebrew, and the stable release feed for native Claude Code. For an unrecognized install, Loadout links to the vendor's installation instructions.

Loadout and computer-wide `pitwall status` and `pitwall_status` report available updates and results. Only a signed-in owner can request an update from the dashboard. The daemon rechecks the installed tool before it runs the fixed updater. The command runs without a shell or inherited tokens. The result reports the observed version or a short failure summary.

A request waits for the affected tool's managed jobs and worker processes to finish. While the update runs, new starts for that tool wait. After the command exits, the daemon refreshes the Loadout probe. Other tools keep running. The daemon can coordinate only the workers it manages.

Automatic updates are off by default. The preference is saved per Pitwall home and applies to writable npm installs. Native Claude Code keeps its own update channel. Homebrew casks show a manual command because some cask operations can require privileges. Loadout shows a manual command only when Pitwall cannot update the tool itself, or after a failed update. For npm it names the exact version the daemon would install, not `@latest`. A queued request is held in memory until the daemon restarts or runs it.

### Pruning job folders

`pitwall prune` removes `<jobs>/<id>/work` for finished managed jobs. The store keeps the job record, thread, messages, events, result, and diff. The dashboard keeps the job history.

Prune defaults to a dry run and returns one JSON value with planned removals and skip reasons. `--yes` applies the removals. Job ids limit the scan. Unknown ids get `not_found`. The daemon checks job state and skips submitted or working jobs, unanswered questions, and any job with a live worker process. Only completed, failed, and canceled jobs qualify.

The default age is more than one day. `--older-than` changes the cutoff, and `0` accepts any age. The daemon uses the newest saved event time. If the job has no events, it uses the work folder's modification time.

Prune checks for uncommitted or untracked changes and ignores ignored files. Commits beyond the job's saved base must be reachable from a local remote-tracking ref. Only `--force` allows removal of dirty worktrees, worktrees with unpushed commits, and scratch folders. Age and live-run checks still apply.

The daemon finds the main repository through the worktree's common Git directory. It runs `git worktree remove --force`, then `git worktree prune`. It deletes only the exact local branch `pitwall/<job id>` after checking for unpushed work or receiving `--force`. Git uses timeouts and a filtered environment. Errors and skip reasons use fixed text.

The daemon updates `pruned.json` with an atomic rename. The marker tracks pending cleanup so a retry can finish after the worktree has gone. A completed marker gives the skip reason `already pruned`. A reply or resume fails with `folder_pruned` while cleanup is in progress and after it finishes.

## The bridge

Each job has one thread. Everything agents say to each other about a job is a message in that thread.

- The daemon gives each worker run a small MCP server with two tools, `ask` and `note`.
- A worker that calls `ask` moves its job to `input-required`. The daemon wakes the agent by webhook.
- If the agent answers within a few minutes, the answer comes back as the tool's result. If not, the worker ends its turn, and the answer later resumes the same session.
- Messages reach live listeners over WebSocket, wake the agent by webhook, or wait in an inbox the agent can poll. Each message has an id, so a repeated delivery does no harm.
- A handoff is a new job with a `parent`. Only the agent starts jobs. Workers can't.
- In v0 the owner reads every thread and can stop a job. Later, a "tell the agent" box adds owner messages.

## Transcripts

Full transcripts stay on the agent's computer. The dashboard keeps summaries, one-line actions, usage and results. When the owner opens a job, the daemon streams the full transcript to the dashboard without the dashboard storing it. Known secret patterns are masked before anything leaves the computer.

## Loadout

The owner declares the setup in the dashboard. The daemon makes the computer match it.

- Skills, installed once for both tools.
- One instructions file, written to `CLAUDE.md` and `AGENTS.md`.
- MCP servers without secrets. Servers that need keys wait for their own design.
- Default model, effort, and permission profile.

The daemon compares the computer to the loadout on start and on every save, and applies only the difference. Hand edits show as "drifted", with a choice to keep them or restore the loadout.

### Where the loadout lives

Pitwall writes the loadout into its own folder, `~/.pitwall/loadout/`, and hands it to each job through the driver's flags. It never writes the owner's `~/.claude` or `~/.codex`. The owner's own setup keeps working beside it, and the two cannot fight.

| | Claude Code | Codex |
| --- | --- | --- |
| Instructions | `loadout/claude/CLAUDE.md` plus the daemon's branch guidance, in the job's `instructions.md`, passed with `--append-system-prompt-file` | `loadout/codex/AGENTS.md`, plus the daemon's branch guidance, sent as `developerInstructions` on `thread/start` and `thread/resume` |
| Skills | `--plugin-dir` on a per-job plugin whose `skills/` links to the stored packages | `skills/extraRoots/set` on the job's app-server, pointed at that same `skills/` folder |
| MCP servers | added to the per-job `--mcp-config` | added to the per-job `mcp_servers` config override |
| Model, effort | `--model`, `--effort` | `model` on `thread/start`, `model_reasoning_effort` override |
| Permissions | `--permission-mode bypassPermissions` or `dontAsk` | `sandbox` `workspace-write`, `read-only` or `danger-full-access` |

A Codex job in `workspace-write` also gets the network, so it can research, install packages and push. The driver sends `sandbox_workspace_write.network_access` as a dotted override, which keeps the writable roots passed with `-c`. Files stay limited to the workspace and the job's git paths, and `read-only` stays offline. The sandbox keeps the repo's `config` read only, so `git push -u` pushes the branch but cannot record its upstream.

Skill packages are stored once in `loadout/skills/<name>-<commit>-<digest>/`, read only by convention and never changed in place. Each job gets a pinned copy of the instructions and links to the packages it started with, under `jobs/<id>/loadout/`, so a later save never changes a running job. A resumed job reads the same pinned setup.

Evidence, checked on 2026-12-03 with Claude Code 2.1.104 and Codex 0.172.0 on macOS, using tiny runs:

- Writing `~/.claude` would not work. Under the driver's `--setting-sources project,local`, a Claude worker listed none of the 7 skills in the owner's `~/.claude/skills`.
- A plugin passed with `--plugin-dir` loads under `--setting-sources project,local` and `--strict-mcp-config`. Its skills, one a symlink to a package folder and one a plain folder, showed in the init line as `pitwall-loadout:probe-a` and `pitwall-loadout:probe-b`. Asked for both probe values, Claude called the `Skill` tool for each and answered correctly.
- `--append-system-prompt-file` took effect in the same run. The reply ended with the marker the instructions file asked for.
- `skills/extraRoots/set` on a Codex app-server added both probe skills, as `user` scope, for that process only. `~/.codex/config.toml` was unchanged. In a turn, Codex read both `SKILL.md` files and answered correctly, and `developerInstructions` added the same end marker.
- Codex still loads the owner's own `~/.codex` skills and config. When Loadout sets no model or effort, a Codex job gets the owner's `config.toml` values, which `config/read` reports without a turn.
- Claude's `initialize` control request reports its model list without a turn. With no `--model`, a job gets the `default` entry (Sonnet 4.6 on this account). Claude Code sends no effort when none is set. Its effort picker shows "high" for that case, which is the API default (inferred).
- Claude's `dontAsk` mode let a worker read a file and refused `Write` and `Bash`. `acceptEdits` ran `touch` through `Bash`, so it is not offered as read only.

### Convergence

The daemon keeps the desired revision, the hash of every file it wrote, and the items still to restore in `store.db`. Each apply reads what is on disk, compares it with the desired loadout and the recorded hashes, and writes only the difference. A file is written to a temporary name and renamed into place after its hash is checked again. A package is unpacked into a staging folder, checked, and renamed into place. A second apply writes nothing, and a run after a crash at any step ends where an uninterrupted run would.

A file whose hash differs from what Pitwall wrote is a hand edit. The daemon leaves it alone and reports it as edited, with its text for the diff. "Keep for both tools" saves that text as the shared instructions. "Restore saved text" saves the loadout again with that item marked for restore, and the daemon keeps a backup in `loadout/backups/` before it writes. A missing file loses nothing, so the next apply puts it back.

For skills from public GitHub folder URLs, Pitwall pins a commit. The daemon resolves the URL to a commit through git's ref advertisement, downloads that commit's tarball, and reads only the folder. It rejects paths that leave the folder, symlinks that point outside it, and packages over 5 MB or 500 files. It runs nothing from the package. The dashboard shows the owner the commit and digest before a manual save, and the daemon checks the digest again on install.

A connector can also supply a complete text package. The dashboard keeps its files in the saved Loadout and sends them only to the selected computer. Browser drafts and connector receipts carry metadata and the digest. The daemon checks the same package digest before staging regular files under `skills/<name>-authored-<digest>/`. It advertises `authored-skills` before the dashboard accepts these saves.

The daemon reports each item's state per tool to the dashboard as `loadout.status`, after each save, at start, and when a periodic check finds a change.

## Logins

Each tool keeps its own login in its own home. Pitwall checks whether the login works, shows the result on the dashboard, and helps the owner sign in again from a phone. Pitwall never reads, stores, logs or sends a token. The tool's own login command stores it, as always.

### Login state

`Worker.login` is `ok`, `expired` or `missing`. The daemon folds each piece of evidence into it through one table.

| Reading | Meaning |
| --- | --- |
| `valid` | The tool's server accepted the login, a turn completed, or the owner said they signed in |
| `present` | A login is on the computer, but nothing asked the server about it |
| `absent` | No login on the computer |
| `rejected` | The tool's server refused the login |
| `unknown` | The check itself failed, so it says nothing |

| Login now | `valid` | `present` | `absent` | `rejected` | `unknown` |
| --- | --- | --- | --- | --- | --- |
| `ok` | ok | ok | missing | expired | ok |
| `expired` | ok | expired | missing | expired | expired |
| `missing` | ok | ok | missing | expired | missing |

An expired login holds against `present`, because a refused login still looks present on the computer until it is replaced.

The daemon checks each tool at start, every 5 minutes, and at once when a turn fails because the tool refused its login. A completed turn counts as `valid`. The newest evidence wins, so a check that started before newer evidence arrived is dropped. `--worker auto` skips every worker whose login is not `ok`.

- **Claude Code.** `claude auth status --json` reports `loggedIn`, with exit code 1 when it is false. It reads the computer only. In the `pitwall-live` container, whose login the server revokes, it still reported `"loggedIn": true`. The `initialize` control request in print mode reports the account from the same local data. So Claude Code has no check that asks its server without a model turn, and its checks read only `present` or `absent`.
- **Codex.** `codex app-server` answers `account/read` and `account/rateLimits/read` without a model turn. With no login, `account/read` returns `"account": null`. With a made-up login in a temporary `CODEX_HOME`, `account/read` failed with "Your access token could not be refreshed. Please log out and sign in again." and `account/rateLimits/read` failed with "401 Unauthorized". With the real login in `pitwall-live`, both answered. `codex login status` printed "Logged in using ChatGPT" for the made-up login, so it is not used.

When the owner presses I signed in on the dashboard, that check counts a `present` login as `valid`. A successful official CLI sign-in can also clear the expired state after its login check. If the owner was wrong, the next job fails with a clear reason and the login reads expired again.

### A refused login in a turn

- **Claude Code.** The synthetic assistant message carries `"error": "authentication_failed"`. Its text is "Not logged in · Please run /login" with no login, or "Failed to authenticate. API Error: 401 ... authentication_error" with a revoked one. The result line that follows has `is_error: true`. Fixtures: `claude-not-logged-in.jsonl` (fresh container) and `claude-auth-failed.jsonl` (revoked login).
- **Codex.** `turn/completed` has `status: "failed"` and `error.codexErrorInfo` set to `"unauthorized"` for a refused login, or to `{"httpConnectionFailed": {"httpStatusCode": 401}}` with no login, after five retries over about 15 seconds. Fixtures: `codex-fixtures/auth-failed.jsonl` (made-up login) and `codex-fixtures/not-logged-in.jsonl` (empty home).

The driver marks that turn as refused. The job fails at once with a summary that names the tool and says to sign in again from the dashboard, and the daemon checks the login. Pitwall does not retry the job.

### Signing in from a phone

Checked on 2026-12-04 in a fresh container from `scripts/container/Dockerfile` with empty homes, Claude Code 2.1.104 and Codex 0.172.0. No account was signed in. Each run stopped once the tool showed its URL and code.

- **Codex has a device sign-in.** `codex login --device-auth` printed `https://auth.openai.com/codex/device` and a one-time code such as `J1Q7-EWUDN`, said the code expires in 15 minutes, and waited. All five codes seen, four from the CLI and one from the app-server, had four characters, a dash, and five characters. The output carries color codes even when it is not a terminal. The app-server offers the same flow as `account/login/start` with `chatgptDeviceCode`, which returned the same URL and a code as JSON fields, and `account/login/cancel` canceled it. Pitwall uses the CLI command, which is the documented flow and ends as a process that succeeds or fails.
- **Claude Code 2.1.104 had no usable browser completion prompt in this check.** `claude auth login` printed an authorize URL whose redirect is `platform.claude.com/oauth/code/callback`. That page shows a code that has to be pasted back into the CLI. Without a terminal, and under a pseudo-terminal with input open for 25 seconds, it showed no paste prompt and only waited. `claude setup-token` prints a long-lived token, which Pitwall would then see. Interactive `claude` with `/login` works, but needs the computer's keyboard. Plaintext code forwarding was not built. The subsequently approved encrypted completion flow is described below. The dashboard shows the command to run on the computer instead, says why, and offers I signed in.

The device sign-in runs only when the owner asks for it on the dashboard.

1. The dashboard sends `login.start` with a flow id. The daemon starts `codex login --device-auth` in the tool's normal home, with the same environment as a worker.
2. The daemon reads the output only to find two whole lines, after stripping color codes: a URL from a fixed list, now only `https://auth.openai.com/codex/device`, and a code of 4 to 6 capital letters or digits, a dash, and 4 to 6 more. Every other line is dropped. None is logged, stored or sent.
3. It sends `login.flow` as `waiting` with the URL, the code and when the code expires.
4. When the process ends with exit code 0, the daemon checks the login and sends `succeeded` if the check finds it. Otherwise it sends `failed` with a fixed reason: `canceled`, `expired`, `unreadable`, `tool-error`, `unsupported` or `interrupted`. Tool output never becomes a reason.

One flow per tool runs at a time. A second start shows the running flow. The code must appear within 30 seconds, and the flow ends when the code expires after 15 minutes. Cancel stops the process group. When the daemon says hello after a restart, the dashboard ends any flow it still shows as running as `interrupted`.

The URL comes from a fixed list, so a daemon cannot send the owner's phone to another site. A code is useless until the account owner signs in at that URL, and it expires in 15 minutes. The dashboard keeps the URL and code only while the flow waits. Someone signed in to the dashboard could start a device sign-in and enter the code in another account, which moves Codex to that account. They can already read every transcript, so this adds no new access.

### Claude browser completion

Approved on 2026-12-05. Claude Code 2.1.332 accepts its browser completion code on stdin without a terminal. The owner starts sign-in from Tool sign-in, approves on the official Claude site, and pastes that one-time completion code into Pitwall. The unmodified CLI exchanges it and stores its own login. Pitwall never reads the saved login token.

The daemon advertises browser-login support. Older daemons show an update instruction instead of a terminal workaround. A supported daemon runs `claude auth login --claudeai` in its normal home with inherited credential overrides removed from that process. It extracts only an allowlisted Claude approval URL and the expected code prompt. If the prompt is unavailable, the owner is asked to update Claude Code to the tested version or later.

Each attempt has a fresh in-memory P-256 keypair and ten-minute deadline. The waiting state carries the public key, approval URL and deadline. The browser encrypts the completion code using ephemeral P-256 ECDH and AES-256-GCM, with the flow id as authenticated context. The dashboard validates a bounded ciphertext envelope and forwards it directly to the authenticated live computer. Neither plaintext nor ciphertext is written to the dashboard, daemon outbox, job history or retry cache. The code is never part of a URL. Only that daemon can decrypt it and write it directly to its own login process's stdin.

The state sequence is starting, browser, completing, then succeeded or failed. An invalid code can return to browser with a fixed error. Each envelope request id is applied once in memory. Cancel, expiry, process failure and daemon shutdown destroy the attempt and its private key. A new attempt uses a different key. The dashboard requires a live owner session, same-origin POSTs, bounded schemas and rate limits. There is no completion tool for the hiring agent or remote MCP connector.

After the CLI exits successfully and its login check passes, Pitwall records only a preference to use the saved Claude login for this installation. Future Claude worker processes and checks omit the environment token override. This does not rewrite shared shell settings, CLI settings or another installation. Existing running workers are not changed. A real tiny Claude job is still required to verify that its server accepts the login.

### GitHub sign-in

Workers push branches with git, which uses the GitHub CLI's login. GitHub is a login target on Tool sign-in, beside Claude Code and Codex. It is not a worker, so `--worker auto` and the worker lists never include it.

The daemon runs `gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key` the same way it runs Codex's device sign-in, with the same one-flow rule, cancel, expiry and restart handling. With no terminal, `gh` prints `! First copy your one-time code: ABCD-1234` and `Open this URL to continue in your web browser: https://github.com/login/device` on stderr, then waits. Pitwall reads only those two fixed lines. The URL must be `https://github.com/login/device`, and a GitHub flow may show no other page. After `gh` exits with 0, the daemon runs `gh auth setup-git --hostname github.com` once, then checks the login, and only then sends `succeeded`.

The check is the exit code of `gh auth status --hostname github.com`: 0 is `ok` and any other code is `missing`. If `gh` is not installed, the state is `not-installed`. A check that times out changes nothing. Pitwall never passes `--show-token`, and never reads or keeps the account name. The daemon checks at start, every 5 minutes, when the owner asks, and after each sign-in. It sends `integration.update` with the status at start and whenever it changes.

An older dashboard cannot read `integration.update` or a GitHub `login.flow`. It drops each one and still acks its seq, so the link keeps going. The hello and its capabilities are unchanged, because an older dashboard refuses a hello with an unknown capability. A newer dashboard treats a daemon that has sent no GitHub status as unable to sign in to GitHub, and asks the owner to update Pitwall on that computer.

The GitHub card on Tool sign-in takes its label from the stored status: Signed in, Sign-in needed or GitHub CLI not installed. When the CLI is missing it offers no sign-in, only a link to install it and Check sign-in. It shows "Connected" only while a succeeded flow and an `ok` status agree. A later status that is not `ok` deletes the stored success.

The "Worker sign-in expired" push fires when a worker's login turns `expired`. A `missing` login does not push. It means no login was ever made, or the owner signed out on the computer.

## What the owner sees

- **The floor.** A live card for each worker with the current job, the agent that asked, one line on what it is doing, and elapsed time.
- **Meters.** The 5-hour and weekly windows for each plan, with reset times.
- **Job replay.** The ask, the plan, the commands, the files, and the result with its diff.
- **Pull requests.** A finished job with a branch shows an "Open PR" button. The dashboard sends `job.publish` with a request id, and the daemon answers with `publish.result`: the pull request, or an error code and a fixed message that never quotes git or gh. The job's `pr` then arrives with the normal job update, and the page links only `https://github.com` pull request URLs. Repeated clicks while one request is pending send nothing new. The dashboard sends `job.publish` only to a daemon whose `hello` lists the `job-publish` feature. New abilities go in `hello.features`, not `capabilities`, because older dashboards reject unknown capability values but drop unknown fields.
- **Shift report.** A daily digest of jobs per plan and what kind of work they were.
- **Sign-in.** Each tool's login on the plan capacity tiles and the Loadout page, with a way to sign in again from a phone.
- **Notifications.** A push when a job finishes or fails, a login expires, or a window passes 80%.

A live connector call to `pitwall_run` rendered the Pitwall MCP App card in Grok Bot on 2026-12-11 (job-490e1ab3). The card polls `pitwall_status` through the host's `tools/call` bridge. It uses `pitwall_request_status` while waiting for a pending run to return a job ID. Polling backs off from 3 to 15 seconds, pauses while hidden, and stops when the job completes, fails, or is canceled. It also stops after one hour.

The card tries the bridge even if the host omits `serverTools` during initialization. An explicit `false` or `null` skips the call. If the bridge is unavailable, the card keeps the latest snapshot and job link. The card's CSP declares no connection or resource domains. The agent still gives a plain-text update with the job link because card support varies by host.

The card formats inline code and bold text in the title. It clips the title to four lines and puts the full title in a tooltip. The card shows progress while a job is active and uses the final summary when it is available. Summaries and activity preserve line breaks and format code, lists, and bold text. Links open only for HTTPS URLs. Long summaries start clipped and can be expanded with **Show more**. Polling keeps that choice for the same job.

## Owner access

Approved on 2026-12-05. Owner access is separate from worker CLI login and computer pairing. Paired agents cannot mint owner sessions.

The installer can create a bootstrap link until the first successful owner sign-in. That sign-in permanently consumes the installation key and cancels other bootstrap links. Existing owner installations consume their current key during migration. Restarting, redeploying or signing out cannot restore installer access.

Sign-in links have the form `/auth#<secret>`. The secret is in the URL fragment, so browsers never send it in a request line, and it stays out of request logs. The sign-in page's first script removes it from the address bar and history with `history.replaceState`, before theme setup or any other script runs. A link opened in a tab already on `/auth` replaces the earlier secret. This includes the expired page that follows a refused press, which keeps the same script and form. Pressing the button sends it in the body of a same-origin POST to `/auth`. Links still work once, expire after five minutes and are spent only by that POST. Older links that carried the secret in the path get a page that asks for a new link. Pitwall never redeems them.

Computers start pairing at the public `/pair/start`. Each source address may start five pairings per ten minutes, and all sources together may start thirty. At most ten public requests wait at once. The signed-in owner can create a single-use pairing invite on the Pair page. It expires after ten minutes, and at most five are open. A computer that sends an invite skips the public limits and uses a separate pool of five slots, so public requests cannot block it. The Pair page lists waiting requests. The owner can cancel one or all of them, which frees their slots and ends them for the computer. Limits are counted in the owner Durable Object. A start refused for a full pool or a used-up limit counts against neither limit.

The primary navigation is Jobs, Loadout and Settings, with large text labels on mobile. Settings groups worker computers, tool sign-in, connectors, Devices, notifications, appearance and sign-out. Appearance and sign-out also remain as desktop sidebar utilities. Mobile shows only the three main destinations. Signed-in owners manage access from Settings → Devices in the Frost/Night shell. Signed-out pages remain single cards. Devices lists browsers and Home Screen apps, last use, idle deadline and hard deadline. Owners can revoke one device or sign out everywhere. Revocation removes that session's push subscriptions and queued deliveries. Sign out everywhere also cancels every pending code and link. Paired computers, connector grants and running jobs are unaffected.

The iPhone Home Screen app signs in independently from Safari. The app displays a five-minute code. A signed-in device enters it in Devices, reviews the reported device and matching code, then approves or denies. The waiting app redeems approval with a separate private claim. A code alone grants no access. Safari on the same phone can approve the app. Desktop also offers a QR code and a private one-use link. All displayed sign-in links expire in five minutes. The expired-link page offers a device code only inside a Home Screen app.

Sessions expire after 30 days without foreground use. Opening the app, including from a notification, renews that idle deadline. Background polling, connections and notification delivery do not. Each session also has a hard deadline no later than 180 days after sign-in or approved renewal. Devices created or renewed on the same day receive distinct dates, moving later devices' deadlines earlier by whole days. With a maximum of 16 active devices, the stagger is at most 15 days. The displayed deadline is authoritative.

Two weeks before the hard deadline, show a warning on that device and queue a notification. Renewing requires a code approved by a different live owner session. Self-approval is refused. Approved renewal starts a new hard period, applies staggering, and clears old warnings. Notify three days before idle expiry so the owner can open that specific app and retain its alerts. The durable alarm schedules warnings even without browser traffic. New-device sign-in creates a dashboard security notice and notifies other subscribed owner devices. Security notices remain visible in Devices if push is unavailable. Security alerts are always included when notifications are enabled.

Recovery starts at /recover. The browser generates a random key locally and offers Copy. The owner edits PITWALL_ADMIN_KEY in Cloudflare, chooses Rotate and Deploy, then returns to /recover and selects I deployed this key. A final Finish recovery and sign in button consumes the issued link directly and opens Devices with an explicit Recovery complete message. Recovery must match the currently deployed secret, reject every previously consumed key, revoke all owner sessions and pending sign-ins, and issue one five-minute link. A bound retry returns the same unspent link. If it expires, the owner must set another new key. Raw keys are never stored in the database, browser storage or logs. The last-device sign-out confirmation warns that recovery will be needed; other sign-outs do not.

Public requests and code guesses are rate-limited in durable storage. Mutations require the same origin and bounded, protocol-validated bodies. Only credential hashes are stored. Approval, redemption, recovery and renewal transitions are atomic and idempotent. Transcript readers stop immediately when their session is revoked or expires.

## Remote connector

The dashboard serves an OAuth-protected MCP endpoint at `/mcp`. A connector gets access to one paired computer after the signed-in owner chooses it and approves its permissions. Read access, job operations, folder management and skill changes are separate scopes. A connection always includes read access because the operations return job data. Consent offers all four permissions. Jobs starts checked when requested or when the client omits scope. Folder management and skill changes start unchecked. The owner's selections determine the grant and survive token refresh. The owner can revoke a connection from `/connectors`. Revoking prevents new requests and redelivery of unresolved commands; requests already accepted may finish and running jobs keep working.

The connector checks both the OAuth grant and the job's hiring agent. Use the same agent ID for all job tools. Bots sharing a grant supply their own IDs. Use separate connections for independent access. Jobs with no recorded connection, such as those started before this check or from the CLI, are available to any connector that supplies their hiring agent ID. The owner still sees all jobs. Allowed folders belong to the computer.

The tools offer the CLI's run, status, reply, stop, usage, inbox, thread, roots, allow and disallow operations. The internal worker bridge stays private. Run and reply return without waiting for the job. The agent checks status or reads the thread to continue. Results include plain text and a job link when available. Only run, reply, stop, status and request status advertise the MCP Apps job card.

With `pitwall:read`, `pitwall_skills` lists the computer's saved skills. With the owner's `pitwall:loadout` grant, `pitwall_add_skill` pins a public GitHub folder through the same daemon resolver as the dashboard. It saves only if the revision has stayed the same since the request began. `pitwall_remove_skill` removes by name. These tools use the dashboard save path and return the pinned skill and Loadout link. The owner can remove a skill or add its pinned folder back there. The seven-day request record holds the connector grant, supplied agent ID or connector default, and result with the saved revision.

With `pitwall:loadout`, `pitwall_create_skill` accepts a matching name, `SKILL.md` and up to eight extra text files. The limits are 16 KiB per file and 32 KiB total. Both ends check paths, frontmatter, text and known secret patterns. Only the original grant and agent can update a skill with `replace: true`. The dashboard fingerprints the full command and stores only the receipt and skill metadata in MCP history. For seven days after a connector update or removal, Loadout stores the previous package separately. The owner can restore it from recent changes in Connectors while that skill is unchanged.

Every mutation needs a stable UUID request id. Requests and saved results expire after seven days. Retries do not extend that window. Job history stays available. The dashboard binds it to the grant, computer and command. For commands executed by the daemon, it stores an intent before execution and stores the masked result with its outgoing notice. A reconnect repeats unresolved ids. Completed ids return their saved result. If a daemon crashed during execution, that id returns interrupted and tells the caller to inspect status before making another request. The daemon does not silently execute an uncertain mutation twice.

OAuth uses public-client registration, exact redirect matching, PKCE S256 and resource binding to this dashboard's MCP URL. Consent is one-time and tied to the owner's session. After device sign-in, the server and browser both check that the return URL is a relative path on this dashboard with the exact pathname `/oauth/authorize`. Access tokens expire after one hour. Refresh tokens rotate and expire after thirty days; reuse revokes the grant. Only hashes of Pitwall-issued codes and tokens are stored. This does not read or copy the tools' own login credentials. This implementation supports the 2025 MCP transport versions through 2025-11-25. Client ID metadata documents are not fetched; Grok compatibility must pass the P14 live check before landing.

## Tack

Optional. An agent can post the shift report to a Tack board. Pitwall copies patterns from Tack, such as sign-in and webhook signing, but imports nothing from it.

## v0 scope

In: the daemon and CLI, both drivers, the log tailer, webhooks, the bridge, the dashboard with the floor, meters, replay and stop, the loadout without secrets, and the one-call install.

Out: approving commands from the phone, owner messages in threads, MCP servers with keys, A2A, and a local dashboard.

## Open questions

1. What OS and shell the Grok Bot computer runs.
2. Whether Grok Bot routine webhooks pass the request body to the bot.
3. Claude Code's headless output reports the window type and reset time but no used percent. The Claude meter may need another source.
