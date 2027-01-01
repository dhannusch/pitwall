# The pitwall CLI

`pitwall` lets an agent hire the Claude Code and Codex CLIs that are installed and logged in on this computer. This page is the reference for its commands, flags, JSON output and error codes.

## Conventions

- Each command prints one JSON value on stdout and exits 0.
- A wait timeout prints the error on stderr with the current job in `error.job`. The job keeps running.
- A failed command prints `{"error": {"code": "...", "message": "..."}}` on stderr. It exits 2 for `bad_args` and 1 for every other code. The `code` values in [Error codes](#error-codes) are stable. The `message` is for people and can change.
- `--help` after any command prints plain text, not JSON.
- Commands that use the daemon start it in the background when needed. The CLI and the daemon talk over the Unix socket `$PITWALL_HOME/pitwall.sock`.
- `$PITWALL_HOME` defaults to `~/.pitwall`.
- `--agent <id>` names who is asking. It defaults to `$PITWALL_AGENT`, then to `agent`. The job keeps it as `requested_by`.
- A task or message can be `-`, which reads it from stdin. Words after the task are joined with spaces, but quote the task anyway.

## Commands

### `pitwall init <dashboard-url>`

Runs the first-time checklist: check installed CLIs and login health, pair with owner approval, fetch and apply the saved Loadout, run one tiny scratch test, and write the hiring agent's skill under `$PITWALL_HOME/skills/pitwall/SKILL.md`. Use `--worker auto|claude|codex` to choose the test worker. The default is `auto`.

Use an HTTPS dashboard origin without credentials, extra paths or query parameters. HTTP is allowed only for localhost testing. Existing CLI settings and edited skill files are not overwritten.

The result is JSON with `status` and a `next` instruction. `ready` includes the dashboard URL, daemon id, existing test job id, job URL and skill path. Other statuses identify a missing login, Loadout edit, running or failed test, disconnected dashboard, or edited skill. Rerunning setup resumes its state and reuses the test job, including after a lost submission response. A failed or missing recorded test is not repeated automatically.

See [the setup guide](../docs/INSTALLATION.md) for the complete flow and [release status](../docs/RELEASING.md). This command is available in the published `@dhannusch/pitwall` package.

### `pitwall run <task>`

Hiring agents should start jobs with the Pitwall MCP connector's `pitwall_run` tool when available. Use the CLI for source development and for `pr`, `prune`, `start` and `autostart`. See [Connect the hiring agent](../docs/INSTALLATION.md#connect-the-hiring-agent-recommended-default).

Starts a job: one task for one worker.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--title <t>` | generated | A short title for the owner's job list, 3 to 8 words, at most 120 characters. See [Job titles](#job-titles). |
| `--worker auto\|claude\|codex` | `auto` | The worker to hire. `auto` follows [How auto picks a worker](#how-auto-picks-a-worker). |
| `--parent <job>` | none | Records a handoff from an existing job. Only the hiring agent starts jobs. |
| `--dir <path>` | none | A folder inside a git repo. See [Job folders](#job-folders). Without it, the job runs in an empty scratch folder. |
| `--detach` | on | Print the job at once, in state `submitted`. |
| `--wait` | off | Print the job when its state is `completed`, `failed`, `canceled` or `input-required`. |
| `--timeout <seconds>` | none | With `--wait` only. Stop waiting after this many seconds. Accepts positive numbers up to 2147483, including fractions. |
| `--agent <id>` | `$PITWALL_AGENT` | Who is asking. |

`--detach` and `--wait` together fail with `bad_args`. `--timeout` without `--wait` also fails with `bad_args`.

```sh
pitwall run "Add a test for parseDate" --worker codex --dir ~/code/app
```

```json
{
  "job_id": "job-3f9a01bc",
  "state": "submitted",
  "worker": "codex",
  "title": "Add a test for parseDate",
  "task": "Add a test for parseDate",
  "dir": "/Users/me/.pitwall/jobs/job-3f9a01bc/work",
  "branch": "pitwall/job-3f9a01bc",
  "requested_by": "grok"
}
```

With `--wait`, the same command prints the finished job, as in [The job object](#the-job-object).

### `pitwall status [<job>]`

With a job id, prints that [job](#the-job-object), with `activity` and the result's `diff`.

Without one, prints every job, newest first, without `activity` or `diff`:

```json
{
  "jobs": [
    { "job_id": "job-3f9a01bc", "state": "working", "worker": "codex", "title": "Add a test for parseDate", "task": "Add a test for parseDate", "dir": "...", "branch": "pitwall/job-3f9a01bc", "session_id": "...", "requested_by": "grok" }
  ]
}
```

Poll `pitwall status <job>` to follow a job started with `--detach`.

### `pitwall reply <job> <message>`

Sends the worker a message. What happens depends on the job's state.

| State | Effect |
| --- | --- |
| `submitted`, `working` | The message steers the current turn. Claude applies it after its current step. Codex applies it within the same turn. |
| `completed` | The job moves back to `working`, and the message starts a new turn in the same session. If the worker's process has closed, Pitwall starts a new one that resumes the session. |
| `input-required` | The message answers the worker's question, and the job moves back to `working`. |
| `canceled`, `failed` | Refused with `job_closed`. Start a new job instead. |

| Flag | Default | Meaning |
| --- | --- | --- |
| `--wait` | off | Print the job when the worker's turn ends, instead of at once. |
| `--message-id <id>` | generated | A stable id for retries. The same id and body are applied once. Reusing it for another job, sender or body fails with `message_conflict`. |
| `--timeout <seconds>` | none | With `--wait` only. Stop waiting after this many seconds. Accepts positive numbers up to 2147483, including fractions. |
| `--agent <id>` | `$PITWALL_AGENT` | Who is replying. |

Prints the job.

### `pitwall stop <job>`

Interrupts the worker, then ends the job as `canceled`, and closes the worker's process. Files the worker already wrote stay in its folder, and the result lists them.

A job that is not running is printed unchanged. Running `stop` twice is safe. A job that completed before the interrupt landed stays `completed`.

For a session started outside Pitwall, `stop` dismisses the session from the dashboard and status lists. The dashboard's **Dismiss** button does the same. Dismissal changes only the Pitwall record and preserves direct lookup by job ID. The external process and session files stay as they are.

Prints the job.

### `pitwall pr <job>`

Publishes a finished job's branch. The daemon pushes `pitwall/<job>` to `origin` and opens a pull request with the GitHub CLI, `gh`, signed in on this computer. The worker takes no part, and its sandbox is unchanged.

| Flag | Default | Meaning |
| --- | --- | --- |
| `--title <t>` | the task's first line | The title, at most 256 characters. The default is cut to 72. |
| `--body <b>` | the result summary | The body. `-` reads it from stdin. The default ends with `Opened by Pitwall from job <job>.` |
| `--base <branch>` | origin's default branch | The branch to merge into. Pitwall reads `refs/remotes/origin/HEAD`, then asks `gh repo view`. |
| `--draft` | off | Open the pull request as a draft. |

```sh
pitwall pr job-3f9a01bc --draft
```

```json
{
  "job_id": "job-3f9a01bc",
  "branch": "pitwall/job-3f9a01bc",
  "base": "main",
  "pr_url": "https://github.com/me/app/pull/42",
  "pr_number": 42,
  "created": true,
  "pushed": true,
  "warnings": []
}
```

The rules:

- Only a job started with `--dir` has a branch. A scratch or untracked job fails with `no_branch`. A `submitted` or `working` job fails with `job_running`. A branch with no commits beyond the commit it started from fails with `no_commits`.
- Only commits are published. Uncommitted changes in the job's folder are left out, and `warnings` holds `{"code": "uncommitted", "message": "..."}`. Pitwall never commits for the worker.
- The push runs in the main repo, not the job's folder: `git push origin refs/heads/pitwall/<job>:refs/heads/pitwall/<job>`. It is never forced and never targets another branch. When `origin` has other commits on that branch, it fails with `push_failed`.
- `origin` must be a GitHub-style remote URL. `gh` gets it as `--repo`, so other remotes are never used.
- `gh` must be installed and signed in to origin's host. These checks run before the push, so a refusal pushes nothing.
- Running `pr` again is safe. It pushes new commits and returns the open pull request for the branch, with `created: false`.
- The pull request is saved on the job as `pr`, which `status` shows and the dashboard receives.
- git and gh run with the daemon's environment, without the agent variables workers also lose, and never prompt. Their output can hold credentials, so error messages are fixed and never quote it.

### `pitwall prune [<job>...] [--older-than <days>] [--yes] [--force] [--agent <id>]`

Removes working folders for finished jobs. The job record, thread, messages, events, result, and diff stay available in Pitwall and on the dashboard.

Prune defaults to a dry run. Pass `--yes` to apply the listed removals. Pass job ids to limit the scan. Unknown ids get the skip reason `not_found`. Without ids, prune scans all jobs. `--agent` identifies the caller and uses the usual agent default.

Only `completed`, `failed`, and `canceled` jobs with a managed work folder qualify. Prune skips any live run, including an idle worker process, and jobs waiting for an answer. By default the job must be more than one day old. `--older-than` accepts a nonnegative number of days. Use `0` for any age. Prune uses the newest saved event time, or the work folder's modification time if there are no events.

Prune skips uncommitted or untracked changes, excluding ignored files. It also skips commits beyond the saved base unless a local remote-tracking ref contains them. It uses the refs already on disk and does not fetch. Scratch folders always require `--force`. Use `--force` to allow these three cases. The live-run and age checks still apply.

For a Git worktree, the daemon removes the worktree from its main repository and runs `git worktree prune`. It deletes only the exact local branch `pitwall/<job>`. Git runs with a timeout and a filtered environment. Skip reasons omit Git output.

Prune records each removal in `pruned.json` next to the work folder. Repeating prune reports `already pruned`. Replies to pruned jobs fail with `folder_pruned`. Start a new job to continue work.

The single JSON result lists planned removals in dry-run mode and performed removals with `--yes`. `deleted_branch` reports branch deletion for that mode. Scratch jobs have `branch: null`.

```json
{
  "dry_run": true,
  "removed": [{ "job_id": "job-3f9a01bc", "branch": "pitwall/job-3f9a01bc", "deleted_branch": true }],
  "skipped": [{ "job_id": "job-08a102ad", "reason": "unpushed commits" }]
}
```

### `pitwall usage`

Prints each worker's latest usage readings, and the worker that `--worker auto` picks now.

```json
{
  "workers": [
    {
      "worker": "claude",
      "tool": "claude",
      "plan": "unknown",
      "login": "ok",
      "limits": [{ "window": "5h", "resets_at": "2026-12-01T12:00:00.000Z" }]
    },
    {
      "worker": "codex",
      "tool": "codex",
      "plan": "unknown",
      "login": "ok",
      "limits": [
        { "window": "5h", "used_percent": 12, "resets_at": "2026-12-01T11:24:00.000Z" },
        { "window": "week", "used_percent": 31, "resets_at": "2026-12-04T08:10:00.000Z" }
      ]
    }
  ],
  "auto": "codex",
  "integrations": { "github": { "login": "ok" } }
}
```

Once known, `integrations.github.login` reports the GitHub CLI login as `ok`, `missing`, or `not-installed`.

Readings come from the jobs each worker ran, so a worker that has not run yet has no limits. Claude reports one window at a time, whichever it chooses, with a reset time but no used percent. `auto` is `null` when no worker has a working login.

### `pitwall allow <path>`, `pitwall disallow <path>`, `pitwall roots`

`allow` adds an existing folder to the allowed roots. `disallow` removes an exact root, including one whose folder was deleted. `roots` lists them. All three print `{"roots": ["/absolute/path", "..."]}`, sorted with symlinks resolved. Adding or removing the same root twice is safe.

`allow` and `disallow` accept `--agent <id>`. Each change records the action, path, agent and resulting roots as a durable daemon event. These use the reserved event job id `daemon` and kind `message`. A pending event in `config.json` is replayed once after a crash. Dashboard delivery comes with the daemon link wiring described in [HANDOFF.md](../docs/HANDOFF.md).

`allow` refuses `/`, the home folder itself, and these folders and their contents: `~/.ssh`, `~/.claude`, `~/.codex`, `~/.pitwall`, `~/.config`, `~/.aws`, `~/.gnupg`, and `$PITWALL_HOME`. The same guard applies to `run --dir`, even with a broader root set by hand. Symlinks cannot bypass it.

Removing a root prevents new jobs from using it. Jobs already running keep running. A broader root still allows its subfolders.

```sh
pitwall allow ~/code
pitwall roots
pitwall disallow ~/code
```

### Wait timeouts

Both `run --wait` and `reply --wait` accept `--timeout <seconds>`. The clock starts after the job is submitted or the reply is delivered. No timeout is set by default. On expiry the CLI exits 1 and prints this on stderr:

```json
{
  "error": {
    "code": "wait_timeout",
    "message": "wait exceeded 30 seconds; the job keeps running",
    "job": { "job_id": "job-3f9a01bc", "state": "working", "worker": "codex", "task": "...", "dir": "...", "requested_by": "grok" }
  }
}
```

`error.job` has the same shape as `status <job>`. Poll it with `status`. A timeout never stops the job.

### `pitwall pair <dashboard-url>`

Pairs this computer with a dashboard. Prints a code and the dashboard pairing page on stderr. The owner signs in there and enters the code. After approval, prints `{"daemon_id": "..."}` on stdout and starts the local daemon if needed.

The daemon picks up pairing without a restart. It streams saved jobs, workers, messages and events, including root-change events under the reserved job id `daemon`. Changes made while offline remain durable and are replayed after reconnect. Pairing data and the outgoing queue live in `$PITWALL_HOME/link.db`.

The daemon also watches the CLIs' session log folders and records runs started without Pitwall as untracked jobs. It skips sessions it started itself. `CODEX_HOME` and `CLAUDE_CONFIG_DIR` select alternate CLI data folders.

### `pitwall start`

Ensures the daemon is running and prints `{"running":true,"pid":123,"started":true}`.
The pid can be null. Repeated calls reuse the daemon and return `started: false`.
When two calls race, only the call that started the listening process reports `started: true`.

### `pitwall autostart [status|install|remove] [--shell-hook]`

Manages startup for the current `PITWALL_HOME`. The default action, `status`,
checks the daemon without starting it. It returns `method`, `installed`,
`daemon_running`, `files`, and `hints`. Install and remove also return
`changed`, the paths whose files or registration changed.

Methods are `systemd-user`, `launchd`, `shell-hook`, and `none`.
Use `--shell-hook` to install or remove shell hooks alone. A shell hook runs
only when a login or interactive shell starts. See the [autostart setup](../docs/INSTALLATION.md#keep-the-daemon-running-after-a-restart).

### `pitwall daemon`

Runs the daemon in the foreground and logs to stdout. Other commands start it in the background, logging to `$PITWALL_HOME/daemon.log`. A second daemon for the same `$PITWALL_HOME` exits at once with code 0, so starting it twice leaves one daemon. Stop it with `kill $(cat ~/.pitwall/daemon.pid)`.

### `pitwall inbox [--agent <id>] [--after <cursor>]`

Polls the messages for jobs hired by this agent. The agent defaults to `$PITWALL_AGENT`, then `agent`. Prints up to 100 messages in insertion order, plus a numeric `cursor`. Start with `--after 0` or leave it out. Pass the returned cursor as `--after` on the next poll. Reading does not delete messages. Webhook notices use these same message ids.

```json
{
  "messages": [{ "message_id": "job-1234:question-1", "job_id": "job-1234", "from": { "worker": "job-1234" }, "kind": "question", "body": "JSON or YAML?", "at": "2026-12-01T12:00:00.000Z" }],
  "cursor": 12
}
```

### `pitwall thread <job>`

Prints `{"job_id": "...", "messages": [...]}` with every message in the job's thread. Messages have the same shape as inbox messages. They include questions, answers, progress notes, steering and results.

### Worker questions and late answers

Each worker gets a per-job MCP server with two tools: `ask({question})` and `note({body})`. It cannot hire workers or access another job's bridge. An ask records a question and sets the job to `input-required`. A timely `reply` returns through the open tool call.

The tool waits 120 seconds by default. Set `askTimeoutSeconds` in `$PITWALL_HOME/config.json` to a positive number up to 540. On expiry, it tells the worker to end its turn. The job stays `input-required`. A later `reply` waits for that turn to end, then resumes the same session with the answer. A daemon restart preserves the pending question. `stop` closes the job and prevents a late resume.

### Stalled workers

Every 15 seconds the daemon checks its own working jobs. Set `stallTimeoutSeconds` in `$PITWALL_HOME/config.json` to a positive whole number of seconds. The default is 600. Worker messages, partial output and tool progress reset the timer. Usage reports alone do not. Only the parent worker’s own commands and tools normally get an hour of silence. Waiting for a subagent uses the regular timeout. A subagent’s progress counts only while the parent explicitly waits for that subagent. Jobs waiting for input are exempt.

After two minutes of unexplained silence, both forms of `pitwall status` show `silent_seconds`. The dashboard shows the same silence as a ticking duration. The daemon updates this indicator on its 15-second checks.

A running tool or a foreground subagent wait can keep the worker from acting on a queued message. During either one, Pitwall hides the silence indicator and skips steer probes. The usual tool and subagent timeouts still apply.

With the default timeout, a steer or reply sent after two minutes of unexplained silence starts a 90-second probe. If the worker makes no progress, the next check resumes the session. More messages do not extend the deadline. A local acknowledgement or an echo of the message does not count as progress. Answering a job that was waiting for input starts a fresh activity window.

Setting `stallTimeoutSeconds` above 600 disables early recovery after a steer. This preserves the longer wait you chose. The two-minute indicator still appears. At 600 or below, the earlier of the normal timeout and the probe deadline wins.

When wall time gains at least a minute on the monotonic clock, the daemon counts the gap toward the configured timeout, even during a tool call. Once the timeout is reached, the worker gets another 30 seconds to show progress.

Pitwall records a note, closes the worker and resumes its session in the same job and folder. The resume prompt includes steers from the unfinished turn. A worker may have seen them before it stalled. Check for partial work before repeating any external action. After two automatic resumes in one turn, another stall fails the job and sends the usual result. A missing session ID or an unconfirmed process exit also fails the job. Manual `stop` remains final.

## Webhooks

Register a webhook on the worker computer under the installation's `PITWALL_HOME`.

```sh
pitwall hooks set <agent> --url <https-url> --secret-file <private-file>
pitwall hooks remove <agent>
pitwall hooks list
```

Use `--secret-stdin` in place of `--secret-file` to read from standard input. Pitwall strips one trailing newline. The secret must be at least 16 characters. Use HTTPS, or HTTP on `localhost`, `127.0.0.1`, or `[::1]` for testing. Pitwall stores hooks in a private `agents.json` file and lists only `agent` and `url`. Removing a missing hook succeeds.

Give each bot its own stable agent ID. Register that ID with `pitwall hooks set <agent>`. Pass it as `agent` on every connector job tool, including status and request polling. Use the same ID with CLI `--agent` or `PITWALL_AGENT`. Without `agent`, connector jobs are attributed to the shared `connector:<grantId>` ID.

When you set or replace a hook, Pitwall skips its pending deliveries and returns their count as `skipped`. A request already underway can still arrive.

Pitwall POSTs a short JSON notice for each worker question, note, and terminal result. It includes `event: "pitwall.message"`, `id`, `job`, `agent`, `kind`, and `at`. Read the full message in the job's thread or inbox. If the bot cannot receive webhooks, poll `pitwall inbox`.

Pitwall sends both signature formats. For either format, compute the HMAC with the configured secret and compare signatures in constant time. Use the original body bytes before parsing JSON.

- `X-Hub-Signature-256` is `sha256=` followed by the hex HMAC-SHA256 of the raw body.
- `X-Pitwall-Signature` is `sha256=` followed by the hex HMAC-SHA256 of `<timestamp>.<raw body>`. Use `X-Pitwall-Timestamp` as the Unix timestamp in seconds. Reject timestamps more than five minutes from the current time. The exported `verifyWebhook` helper checks the signature and timestamp.

Return a 2xx response after accepting a notice. Other responses and connection failures retry with increasing delays, capped at 60 seconds. Delivery is at least once and pending deliveries survive restarts. Deduplicate by notice `id`, also sent as `X-Pitwall-Id`.

## The job object

```json
{
  "job_id": "job-3f9a01bc",
  "state": "completed",
  "worker": "codex",
  "title": "Add a test for parseDate",
  "task": "Add a test for parseDate",
  "dir": "/Users/me/.pitwall/jobs/job-3f9a01bc/work",
  "branch": "pitwall/job-3f9a01bc",
  "session_id": "019acf3e-5be1-7d02-9d6c-2a4c0b5f6e11",
  "requested_by": "grok",
  "pr": { "url": "https://github.com/me/app/pull/42", "number": 42 },
  "activity": { "at": "2026-12-01T09:14:03.120Z", "kind": "message", "line": "Added src/date.test.ts and ran npm test." },
  "result": {
    "summary": "Added src/date.test.ts. npm test passes.",
    "files": ["src/date.test.ts"],
    "diff": "diff --git a/src/date.test.ts b/src/date.test.ts\n..."
  }
}
```

A key without a value is left out.

| Key | Meaning |
| --- | --- |
| `job_id` | The job's id, `job-` and 8 hex digits. |
| `state` | See [Job states](#job-states). |
| `worker` | `claude` or `codex`. |
| `title` | A short title. The `--title` given, else a generated one, else the task's first sentence. See [Job titles](#job-titles). |
| `task` | The task as given. |
| `dir` | The folder the worker runs in. |
| `branch` | The job's branch, for a job in a git repo. |
| `session_id` | The tool's own session id, once the tool reports it. |
| `requested_by` | The `--agent` that started the job. |
| `parent` | The job this one was handed off from. Set by `run --parent <job>`. |
| `pr` | The pull request `pitwall pr` opened for the job's branch: `url` and `number`. |
| `untracked` | `true` for a run Pitwall found in the tools' own logs but did not start. Such a job takes no `reply`. |
| `dismissed` | `true` when an external session has been hidden from the dashboard and status lists. |
| `silent_seconds` | Seconds since worker progress for a managed working job with at least two minutes of unexplained silence. |
| `activity` | The worker's latest step: `at`, `kind` (`message`, `tool`, `file` or `usage`) and a one-line `line`. Only in `status <job>` and single-job answers. |
| `result` | The last finished turn. `summary` is the worker's final message, or the error when the turn failed. `files` lists every path that differs from where the job started, committed or not, relative to the repo root. `diff` is the matching `git diff`, cut at 64,000 characters. `diff` is left out of `status` lists. |

## Job titles

Each job has a short title for the dashboard's job list, the job page and the chat card. Pitwall picks it in this order:

1. The title the hiring agent passed: `--title`, or `title` on the connector's `pitwall_run`.
2. A generated title, like a chat session title.
3. The task's first sentence or line, without Markdown markers, cut at a word to about 80 characters. Jobs show this until a generated title arrives, and older jobs keep it.

Neither tool writes a title into the session logs of a non-interactive run, so the daemon generates one. In the background, after a job starts, it asks the job's own tool once for a title of 3 to 8 words. Claude uses `claude -p --model haiku` and Codex uses `codex exec --ephemeral`. Neither call has tools, MCP servers or user settings, and neither saves a session. Each call gets the first 2,000 characters of the task on stdin. It runs in `$PITWALL_HOME/titles`, with the scrubbed environment workers get, and uses the CLI's own saved login. A job never waits for its title. Each job gets one attempt, one at a time, with a 45-second limit. After three failures in a row, that tool rests for 30 minutes. A failure leaves the derived title in place. Tasks of eight words or fewer already serve as titles, so they are not sent. External sessions get titles the same way.

To turn generation off, set `"generateTitles": false` in `$PITWALL_HOME/config.json`. The change applies within seconds, without a restart.

## Job states

| State | Meaning |
| --- | --- |
| `submitted` | Accepted. The worker's process is starting. |
| `working` | The worker is on a turn. For external sessions, the log was active within the last 15 minutes and the latest turn is open. |
| `idle` | An external session has no recent log activity or recorded turn end. |
| `input-required` | The worker asked a question and waits for a `reply`. A timed-out ask remains here until answered. |
| `completed` | The last turn finished. For jobs Pitwall started, a `reply` starts another. |
| `canceled` | Stopped. Final. |
| `failed` | The turn failed, the worker could not start, or the daemon stopped while the job ran. Final. |

## How auto picks a worker

Workers whose login is not `ok` are skipped. The rest are ranked by their 5-hour window:

1. A known used percent under 80%, least used first.
2. No used percent known. Claude is always here, because it reports none.
3. 80% or more, or a weekly window at 100%, least used first.

A reading whose reset time has passed counts as 0% used. Ties go to Codex, because each Codex run refreshes its used percent. In practice, auto hires Codex until its 5-hour window reaches 80%, then Claude.

## Job folders

Each job gets its own folder under `$PITWALL_HOME/jobs/<job>/work`.

- With `--dir` inside a git repo, the folder is a git worktree of that repo on a new branch, `pitwall/<job>`, made from the repo's current `HEAD` commit. Uncommitted changes in `--dir` are not copied. The worker runs in the matching subfolder, and can commit on its branch. You review or merge the branch in your repo.
- Without `--dir`, the folder is an empty scratch git repo.

`--dir` must be one of the `roots` in `$PITWALL_HOME/config.json`, or inside one. Paths are compared after symlinks are resolved. With no config file, no roots are set, so every `--dir` is refused.

```json
{ "roots": ["~/code", "/srv/repos"] }
```

Use `pitwall allow <path>` to add roots and `pitwall disallow <path>` to remove them. The daemon reads the file on each `run`, so changes take effect without a restart.

Codex runs in its `workspace-write` sandbox, which keeps every `.git` folder read-only. A worktree's git data lives in the main repo, so Pitwall also makes the paths a commit on `pitwall/<job>` writes writable for that run: the worktree's own git folder, `objects`, `refs/heads/pitwall` and `logs/refs/heads/pitwall`. Hooks and config stay read-only. Claude runs without a sandbox.

## Error codes

| Code | Exit | Meaning |
| --- | --- | --- |
| `bad_args` | 2 | An unknown command or flag, a missing argument, or flags that conflict. |
| `wait_timeout` | 1 | Waiting expired. `error.job` holds the current job. The job keeps running. |
| `bad_hooks_config` | 1 | `agents.json` is invalid. Pitwall leaves the file untouched. |
| `hooks_failed` | 1 | Pitwall could not read or save the hook configuration, read the secret, or update the delivery queue. |
| `bad_config` | 1 | `config.json` is not valid JSON, or its `roots` is not a list of strings. |
| `daemon_unavailable` | 1 | The daemon did not start or did not answer. The message names the log. |
| `dir_not_found` | 1 | `--dir` does not exist. |
| `dir_not_allowed` | 1 | A folder is protected, or `--dir` is outside every root in `config.json`. |
| `not_a_repo` | 1 | `--dir` is not inside a git repo. Run `git init`, or leave out `--dir`. |
| `folder_failed` | 1 | Git could not make the job's worktree, for example in a repo with no commits. |
| `folder_pruned` | 1 | Prune removed the job's working folder or has started removing it. Start a new job. |
| `job_not_found` | 1 | No job has that id. |
| `job_closed` | 1 | The job is `canceled` or `failed`, or Pitwall did not start it, so it takes no `reply`. |
| `no_worker` | 1 | `--worker auto` found no worker with a working login. |
| `bridge_denied` | 1 | A worker bridge key does not belong to the requested job. |
| `message_conflict` | 1 | A message id was already used for a different job, sender or body. |
| `no_branch` | 1 | `pr` on a job without its own `pitwall/<job>` branch, such as a scratch job, or one whose folder or branch is gone. |
| `job_running` | 1 | `pr` on a job that is `submitted` or `working`. |
| `no_commits` | 1 | `pr` on a branch with no commits beyond the commit it started from. |
| `no_remote` | 1 | The repo has no `origin`, or `origin` is not a GitHub-style URL. |
| `gh_missing` | 1 | The GitHub CLI, `gh`, is not installed. |
| `gh_signed_out` | 1 | `gh` is not signed in to origin's host. The owner runs `gh auth login`. |
| `push_failed` | 1 | `git push` failed or was refused. Nothing was forced. |
| `pr_failed` | 1 | The branch is pushed, but `gh` could not open or find the pull request. Running `pr` again is safe. |
| `no_service_manager` | 1 | Autostart install needs a working user service manager or `--shell-hook`. |
| `autostart_failed` | 1 | The startup configuration could not be changed. |
| `internal` | 1 | A bug. The daemon log has the stack. |

## Files under `$PITWALL_HOME`

| Path | Contents |
| --- | --- |
| `config.json` | The `roots` allowlist, managed by `allow` and `disallow`. Optional `askTimeoutSeconds`, `stallTimeoutSeconds` and `generateTitles`. |
| `titles/` | The empty folder title generation runs in. |
| `store.db` | Jobs, workers, messages, events, pending questions, webhook delivery state and title attempts, in SQLite. |
| `agents.json` | Optional webhook endpoints and signing secrets per hiring agent. |
| `pitwall.sock` | The daemon's socket. |
| `daemon.pid` | The running daemon's process id. |
| `daemon.lock` | Held by the running daemon. The OS releases it when the daemon dies, so a stale socket or pid file is replaced on the next start. |
| `daemon.log` | The background daemon's log. Known secret patterns are masked before each record is written. |
| `jobs/<job>/work` | The job's folder. |
| `jobs/<job>/folder.json` | The job's branch and the commit its changes are measured from. |

## Limits in this version

- Codex app-server requests have a 30-second response deadline. This bounds RPC startup and acknowledgement, not the worker's model turn. Shutdown escalates signals only to the worker's own process group if it does not close gracefully.

- If the daemon stops while a job runs, the next start marks that job `failed`. A completed job survives a restart, and a `reply` resumes its session.
- `login` is always `ok`, and `plan` is `unknown`, until login checks land.
- Claude's rate limit events carry `status: "rejected"` when a window is spent, but the Claude driver drops that field, so auto cannot see it.
- `usage` shows the readings from the last runs. It does not ask the tools.
