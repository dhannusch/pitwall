// Help text, written for an agent that reads it once and then calls the CLI. daemon/CLI.md has the full reference.

const overview = `pitwall hires the Claude Code and Codex CLIs on this computer as workers.

Usage:
  pitwall init <dashboard-url> [--worker auto|claude|codex]
  pitwall start
  pitwall hooks set <agent> --url <url> (--secret-file <path> | --secret-stdin)
  pitwall hooks remove <agent>
  pitwall hooks list
  pitwall autostart [status|install|remove] [--shell-hook]
  pitwall run <task> [--title <t>] [--worker auto|claude|codex] [--dir <path>] [--detach | --wait] [--timeout <seconds>] [--agent <id>]
  pitwall status [<job>]
  pitwall reply <job> <message> [--wait] [--timeout <seconds>] [--agent <id>]
  pitwall stop <job>
  pitwall pr <job> [--title <t>] [--body <b>] [--base <branch>] [--draft]
  pitwall prune [<job>...] [--older-than <days>] [--yes] [--force] [--agent <id>]
  pitwall usage
  pitwall allow <path> [--agent <id>]
  pitwall disallow <path> [--agent <id>]
  pitwall roots
  pitwall pair <dashboard-url>
  pitwall inbox [--agent <id>] [--after <cursor>]
  pitwall thread <job>

Output:
  Each command prints one JSON value on stdout and exits 0.
  On failure it prints {"error": {"code": "...", "message": "..."}} on stderr
  and exits 1, or 2 for bad arguments. The code is stable. Branch on it.

A job moves through these states:
  submitted -> working -> completed | failed | canceled
  A reply to a completed job moves it back to working.

Job commands start the background daemon on demand. Use "pitwall autostart"
to check how this computer starts it after a restart.
State lives in $PITWALL_HOME, which defaults to ~/.pitwall.
Run "pitwall <command> --help" for a command's flags and output.
`;

const jobShape = `The job is printed as:
  {
    "job_id": "job-3f9a01bc",
    "state": "completed",
    "worker": "codex",
    "title": "Add a test for parseDate",
    "task": "Add a test for parseDate",
    "dir": "<where the worker runs>",
    "branch": "pitwall/job-3f9a01bc",
    "session_id": "<the tool's session id>",
    "requested_by": "grok",
    "pr": { "url": "https://github.com/owner/repo/pull/42", "number": 42 },
    "activity": { "at": "...", "kind": "tool", "line": "$ npm test" },
    "result": { "summary": "<the worker's last message>", "files": ["src/date.test.ts"], "diff": "..." }
  }
Keys without a value are left out. "result" describes the last finished turn.
"title" is the title given with --title, else a generated or derived one.
"pr" is the pull request "pitwall pr" opened for the job's branch.`;

const commands: Record<string, string> = {
  init: `pitwall init <dashboard-url> [--worker auto|claude|codex]

Checks installed CLIs and their login health, asks the owner to approve pairing,
waits for the saved Loadout, runs one tiny test job, and writes the agent skill
under $PITWALL_HOME/skills/pitwall/SKILL.md. It does not change your CLI settings.
The default worker is auto. At least one CLI must be installed and logged in.

Setup state is durable. Rerunning reuses the same pairing and test job, including
when the previous command lost its response. A failed test is reported and is
not repeated automatically. Read the security model before running workers.`,
  start: `pitwall start

Ensures the local daemon is running. Safe to repeat.
Prints {"running":true,"pid":123,"started":true}. The pid can be null.
"started" is false when a daemon was already listening or another start won the race.`,
  hooks: `pitwall hooks set <agent> --url <url> (--secret-file <path> | --secret-stdin)
pitwall hooks remove <agent>
pitwall hooks list

Register a webhook that wakes the hiring agent for questions, notes, and results.
Set skips queued deliveries for that agent. List shows agent IDs and URLs.
`,
  autostart: `pitwall autostart [status|install|remove] [--shell-hook]

Manages startup for this $PITWALL_HOME. The default action, status, reads
the configuration and checks the daemon without starting it.

Install uses systemd user services on Linux or a LaunchAgent on macOS.
To start a Linux user service without a login, run loginctl enable-linger $USER.
Without a working service manager, install returns no_service_manager.
Pitwall commands still start the daemon on demand.

With --shell-hook, install adds shell startup hooks and remove limits cleanup
to those hooks. A shell hook needs pitwall on PATH and runs only when a login
or interactive shell starts. It does not run at boot. The dashboard shows this
computer offline while the daemon is down.

Prints method, installed, daemon_running, files and hints. Install and remove
also print changed, the paths whose files or registration changed.`,
  run: `pitwall run <task> [flags]

Starts a job: one task for one worker. Quote the task. Pass "-" to read it from stdin.

Flags:
  --title <t>
      A short title for the owner's job list, 3 to 8 words, at most 120 characters.
      Without it, Pitwall generates one in the background, using the task's first
      sentence until it arrives.
  --worker auto|claude|codex
      The worker to hire. The default, auto, picks the worker with the most room
      in its 5-hour usage window. "pitwall usage" shows the readings and the pick.
  --parent <job>
      Records a handoff from an existing job. Only the hiring agent starts jobs.
  --dir <path>
      A folder inside a git repo. The job gets its own git worktree on branch
      pitwall/<job>, made from the repo's current HEAD commit. Uncommitted changes
      in <path> are not copied. The path must be inside one of the "roots" in
      $PITWALL_HOME/config.json. Without --dir, the job runs in an empty scratch folder.
  --detach
      Print the job at once, in state "submitted". This is the default.
  --wait
      Print the job when it is completed, failed, canceled or input-required.
  --timeout <seconds>
      With --wait only. On expiry, exits 1 with wait_timeout and error.job.
      The job keeps running. Accepts seconds greater than 0, up to 2147483.
  --agent <id>
      Who is asking. Defaults to $PITWALL_AGENT, then "agent".

${jobShape}`,

  status: `pitwall status [<job>]

With a job id, prints that job, with its last activity and its result's diff.
Without one, prints {"jobs": [...]}, newest first, without activity or diffs.
Without a job ID, toolUpdates reports available coding tool updates and results.
Poll "pitwall status <job>" to follow a job started with --detach.

${jobShape}`,

  inbox: `pitwall inbox [--agent <id>] [--after <cursor>]

Prints up to 100 messages for this agent as {"messages": [...], "cursor": 12}.
Pass the returned cursor as --after to avoid repeats. Reading never deletes a message.`,
  thread: `pitwall thread <job>

Prints {"job_id": "...", "messages": [...]} in thread order.`,
  reply: `pitwall reply <job> <message> [flags]

Sends the worker a message. Quote the message. Pass "-" to read it from stdin.
  working or submitted: steers the current turn.
  input-required: answers the pending ask, or resumes the session when the answer is late.
  completed: starts a new turn in the same session, and the job moves back to working.
  canceled or failed: refused with code job_closed. Start a new job instead.

Flags:
  --wait
      Print the job when the worker's turn ends, instead of at once.
  --timeout <seconds>
      With --wait only. On expiry, exits 1 with wait_timeout and error.job.
      The job keeps running. Accepts seconds greater than 0, up to 2147483.
  --agent <id>
      Who is replying. Defaults to $PITWALL_AGENT, then "agent".

Use --message-id <id> for a reply that may be retried. The same id and body are applied once.
Prints the job.`,

  stop: `pitwall stop <job>

Interrupts the worker and ends the job as canceled. Files the worker already
wrote stay in its folder. A job that is not running is printed unchanged, so
running stop twice is safe. For a session started outside Pitwall, stop hides
it from job lists and leaves the external process and session files alone.

Prints the job.`,

  pr: `pitwall pr <job> [flags]

Pushes the job's branch, pitwall/<job>, to origin and opens a pull request with
the GitHub CLI, gh, signed in on this computer. The daemon does this itself, not
the worker. Only jobs started with --dir have a branch. The job must not be
submitted or working.

Only commits on the branch are pushed. Uncommitted changes in the job's folder
are left out, and the answer warns about them. The push is never forced and goes
only to the job's own branch on origin. Running pr again is safe: it pushes any
new commits and returns the open pull request instead of opening another.

Flags:
  --title <t>
      The title. Defaults to the task's first line, cut to 72 characters.
  --body <b>
      The body. Pass "-" to read it from stdin. Defaults to the job's result
      summary and a line naming the job.
  --base <branch>
      The branch to merge into. Defaults to origin's default branch.
  --draft
      Open the pull request as a draft.

Prints:
  { "job_id": "job-3f9a01bc", "branch": "pitwall/job-3f9a01bc", "base": "main",
    "pr_url": "https://github.com/owner/repo/pull/42", "pr_number": 42,
    "created": true, "pushed": true, "warnings": [] }
"created" is false when an open pull request already existed. Each warning has
a "code", such as "uncommitted", and a "message". "pitwall status <job>" then
shows the pull request as "pr".

Errors: no_branch, job_running, no_commits, no_remote, gh_missing,
gh_signed_out, push_failed, pr_failed.`,

  prune: `pitwall prune [<job>...] [--older-than <days>] [--yes] [--force] [--agent <id>]

Previews removal of finished jobs' working folders and local job branches.
Lists planned removals and skip reasons in JSON. Job history stays available.
Without job ids, scans all jobs. Live runs and unanswered questions are skipped.

Flags:
  --older-than <days>  Minimum age. Defaults to 1. Use 0 for any age.
  --yes                Apply the removals. The default is a dry run.
  --force              Allow dirty folders, unpushed commits, and scratch folders.
  --agent <id>         Who is asking. Defaults to $PITWALL_AGENT, then "agent".`,

  usage: `pitwall usage

Prints each worker's latest usage readings, and the worker --worker auto picks now:
  {
    "workers": [
      { "worker": "codex", "tool": "codex", "plan": "unknown", "login": "ok",
        "limits": [ { "window": "5h", "used_percent": 12, "resets_at": "2026-12-01T03:00:00.000Z" } ] },
      { "worker": "claude", "tool": "claude", "plan": "unknown", "login": "ok",
        "limits": [ { "window": "5h", "resets_at": "2026-12-01T02:00:00.000Z" } ] }
    ],
    "auto": "codex",
    "integrations": { "github": { "login": "ok" } }
  }
Once known, GitHub CLI login is "ok", "missing", or "not-installed".
Readings come from the jobs each worker ran, so a worker that has not run yet has none.
Claude reports no used percent.

Auto skips workers without a working login, then ranks the rest:
  1. Known 5-hour use under 80%, least used first.
  2. No used percent known.
  3. 80% or more, or a weekly window at 100%.
A reading whose reset time has passed counts as 0%. Ties go to codex.`,

  allow: `pitwall allow <path> [--agent <id>]

Adds an existing folder to the allowed roots. Resolves symlinks.
Refuses /, the home folder, login folders and Pitwall data.
Prints {"roots": [...]}. Changes are recorded as daemon events. Repeats are safe.`,
  disallow: `pitwall disallow <path> [--agent <id>]

Removes an exact root. Running jobs keep running. Repeats are safe.
Prints {"roots": [...]}. Changes are recorded as daemon events.`,
  roots: `pitwall roots

Prints {"roots": [...]} with the allowed folders, sorted and with symlinks resolved.`,
  pair: `pitwall pair <dashboard-url>

Shows a code on stderr for the owner to enter on the dashboard pairing page.
Waits for approval, prints {"daemon_id": "..."}, and starts the local daemon.
The paired daemon automatically streams jobs, usage, messages and events.`,
  daemon: `pitwall daemon

Runs the daemon in the foreground. Other commands start it in the background
when it is not running, so you rarely need this. A second daemon for the same
$PITWALL_HOME exits at once with code 0.`,
};

export function helpFor(command?: string): string {
  return `${(command && commands[command]) || overview}\n`;
}
