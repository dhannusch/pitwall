---
name: pitwall
description: Hire the owner's Claude Code and Codex workers through Pitwall (start jobs with the Pitwall connector's run tool by default so the owner sees a live job card), manage worker skills, follow jobs, answer worker questions, and return dashboard links.
---
# Pitwall

Pitwall runs the owner's coding CLIs on a paired computer. This skill can live in
an account-level shared library outside that computer. Discover access for the
current bot before using it; shared instructions do not grant access or pairing.

## Find the installation

Use the owner's installation note to identify the dashboard and approved worker
computer. Do not assume a new bot shares another bot's computer, paths or memory.

- Check whether the bot has an owner-approved Pitwall MCP connector for the
  intended dashboard and computer. Check its tool schemas and access. A similarly
  named review connector is not proof of the right target.
- On the worker computer, also confirm the installed `pitwall` command and that
  computer's `PITWALL_HOME`. Read `$PITWALL_HOME/skills/pitwall/SKILL.md` for
  the installed version's CLI instructions. Set the confirmed `PITWALL_HOME` on every CLI call.
  The default is `~/.pitwall`, but do not substitute it for a custom installation.
- If access or the installation mapping is missing, report what is needed.
  Follow the [setup guide](https://github.com/dhannusch/pitwall/blob/main/docs/INSTALLATION.md)
  when installation is requested. Do not create a duplicate installation, pair
  a new computer or copy another computer's state just to resolve discovery.

Keep dashboard URLs, computer labels and local paths in a separate installation
note. Never put credentials, pairing codes or private sign-in links in this skill.
Computer-specific capacity limits belong in that note, not in the shared skill.

Use `pitwall start` on the worker computer to bring its daemon online. Check
automatic startup with `pitwall autostart status`. Get the owner's approval
before changing startup settings. See the [autostart setup](https://github.com/dhannusch/pitwall/blob/main/docs/INSTALLATION.md#keep-the-daemon-running-after-a-restart).

## Start jobs with the connector by default

When a Pitwall MCP connector for the installation is available, start every job
with its run tool (`pitwall_run`), even when the bot's shell is on the worker
computer. The host then shows the owner a live job card in chat that updates
until the job finishes. Pass a new request ID (a fresh UUID) on each run call;
reuse one only to retry the same submission. Pass a short `title` of 3 to 8
words, such as "Fix flaky login test", so the owner can scan their job list.
Without one, Pitwall generates a title.

Use the CLI to start a job only when no connector is available, the connector
fails, or the owner asks for it. Keep using the CLI for actions the connector
does not offer, such as `pr`, `prune`, `start` and `autostart`. If the dashboard
reports the computer offline, run a CLI command such as `pitwall status` on the
worker computer to bring the daemon up, then retry the connector.

## Manage worker skills

When the owner asks to create, update, add or remove a skill for Pitwall, check the computer's
saved skills with `pitwall_skills` (`pitwall:read`). Changes require the owner
to grant **Change the skills workers get** (`pitwall:loadout`).

- To turn work into a reusable skill, call `pitwall_create_skill`. Pass a
  lowercase, hyphen-separated `name` and the full `SKILL.md` as `content`.
  Start with `---`, matching `name:`, a one-line `description:` and `---` on
  separate lines. Write general steps and checks. Leave out secrets.
  Optional `files` takes up to eight `{path, content}` entries with relative
  paths. Use text only, up to 16 KiB per file and 32 KiB total.
  To update your own skill, send the full package with `replace: true`
  from the same connection and agent.
- Call `pitwall_add_skill` with the public GitHub folder `url` containing
  `SKILL.md`. Ask for the URL if the intended source is unclear.
- Call `pitwall_remove_skill` with the listed `name`. Keep the pinned GitHub
  URL or point the owner to **Settings → Connectors** to restore a skill.

Pass your stable `agent` and a fresh UUID `request_id` for each change. Reuse
both for retries and poll `pitwall_request_status` if pending. Share the
Loadout link and digest or pinned commit. Changes apply to new Claude and Codex jobs
on that computer. Running and resumed jobs keep their setup.

## Hire and follow workers

Start with `usage` and `roots` on the selected installation. Use a stable, distinct
agent ID for this bot on all connector job tools. All bots on the same computer
share its capacity and the owner's plan limits. Respect its current limits.

When a reply or wake-up carries `usage_warning`, prefer another worker or
`worker: "auto"`. At 100%, do not start new jobs on that worker until reset,
even if `auto` would pick it.

Use the exposed MCP tools when connected. For CLI commands, use `pitwall --help`
and the local skill. Save the job ID and dashboard link when submitting work.
Answer questions with `reply`. If a wait times out, the job keeps running. Use a
stable message ID when retrying a reply. Failed and canceled jobs cannot be resumed.

Omit the project directory for scratch tasks. Get owner approval before adding
project folders. Workers run in separate worktrees and do not inherit uncommitted
changes from the original checkout. Review results before any merge or delivery
requiring owner approval. When the owner asks for a pull request, `pitwall pr <job>`
pushes the job's committed branch and opens one. It is safe to repeat. Give the
owner a short summary and dashboard link when the job finishes, even though the
card shows its progress.

Never inspect or copy CLI login tokens. If sign-in is needed, direct the owner to
the selected dashboard's Tool sign-in page. Only the hiring bot creates jobs;
the worker's `ask` and `note` tools return to that bot.

## Wake-up by webhook (default)

Pass your own stable agent ID as `agent` on all job tools,
including status and request polling. Without `agent`, connector jobs are attributed to the shared
`connector:<grantId>` ID. Use the same ID with CLI `--agent`.

If you can receive webhooks, register a hook on the worker computer with
`pitwall hooks set <agent>` and `--secret-file`. For Grok Bot, create a routine
with a webhook trigger to get the URL and signing secret. Keep the secret out
of chat and logs. Save the job ID and end your turn after starting the job. The
webhook wakes you when the worker finishes, asks a question, or leaves a note.
Read the thread or inbox, then reply or summarize for the owner. Poll the inbox
only if you cannot receive webhooks. Avoid keeping a helper waiting on the job.
