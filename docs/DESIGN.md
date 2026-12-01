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
- `pitwall status`, `pitwall reply <job> "..."`, `pitwall stop <job>`, `pitwall usage`.
- `pitwall mcp` offers the same operations as MCP tools.
- A log tailer reads each tool's own session logs, so runs started without Pitwall still show up.
- The daemon opens one outgoing WebSocket to the dashboard. Live updates, stop, loadout changes and transcript streaming share it. The agent's computer needs no open ports.

### The dashboard

A Cloudflare Worker with one Durable Object, deployed to the owner's own account. An agent with a Cloudflare connector can install it in one call. It is a PWA, so the owner can add it to a phone's home screen.

Cloudflare is the only host. A dashboard on a laptop would be down whenever the laptop sleeps.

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
  | "submitted" | "working" | "input-required"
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
  result?: { summary: string; files: string[]; diff?: string; branch?: string }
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

Before it starts a worker, the daemon removes `CLAUDECODE`, `CLAUDE_*`, `MCP_*` and `ANTHROPIC_*` variables from the worker's environment, keeping only `CLAUDE_CODE_OAUTH_TOKEN`. The Claude driver also turns off the built-in question tool, which nobody can answer in print mode. Changed files come from `git status` after each turn, because Codex often writes files through shell commands that produce no file events.

Pitwall does not use the Claude Agent SDK. Anthropic's terms say third-party developers may not offer claude.ai login or route requests through subscription credentials, and must not collect or store those credentials. An end user signing in to the unmodified Claude Code binary is allowed. So Pitwall drives the tools the owner installed and logged in to, and never touches a token.

Each job runs in its own git worktree or scratch folder. The daemon refuses folders outside an allowlist.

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

Logins stay inside the tools. When one expires, the dashboard tells the owner and shows the tool's own device-login code. Pitwall never sees or stores the resulting token.

## What the owner sees

- **The floor.** A live card for each worker with the current job, the agent that asked, one line on what it is doing, and elapsed time.
- **Meters.** The 5-hour and weekly windows for each plan, with reset times.
- **Job replay.** The ask, the plan, the commands, the files, and the result with its diff.
- **Shift report.** A daily digest of jobs per plan and what kind of work they were.
- **Notifications.** A push when a job finishes or fails, a login expires, or a window passes 80%.

Grok Bot doesn't render MCP Apps cards for custom connectors. Tack's server never received the request for its card. So in chat, the agent gives the owner a plain-text update with a link to the job. MCP results still include a card for clients that render one.

## Tack

Optional. An agent can post the shift report to a Tack board. Pitwall copies patterns from Tack, such as sign-in and webhook signing, but imports nothing from it.

## v0 scope

In: the daemon and CLI, both drivers, the log tailer, webhooks, the bridge, the dashboard with the floor, meters, replay and stop, the loadout without secrets, and the one-call install.

Out: approving commands from the phone, owner messages in threads, MCP servers with keys, A2A, and a local dashboard.

## Open questions

1. What OS and shell the Grok Bot computer runs.
2. Whether Grok Bot routine webhooks pass the request body to the bot.
3. Claude Code's headless output reports the window type and reset time but no used percent. The Claude meter may need another source.
