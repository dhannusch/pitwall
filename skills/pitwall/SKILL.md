---
name: pitwall
description: Hire the owner's Claude Code and Codex workers through Pitwall, follow jobs, answer worker questions, and return dashboard links.
---

# Pitwall

Pitwall runs the owner's coding CLIs on a paired computer. This skill can live in
an account-level shared library outside that computer. Discover access for the
current bot before using it; shared instructions do not grant access or pairing.

## Find the installation

Use the owner's installation note to identify the dashboard and approved worker
computer. Do not assume a new bot shares another bot's computer, paths or memory.

- On the worker computer, confirm the installed `pitwall` command and that
  computer's `PITWALL_HOME`. Read `$PITWALL_HOME/skills/pitwall/SKILL.md` for
  the installed version's CLI instructions. Set the confirmed `PITWALL_HOME` on every CLI call.
  The default is `~/.pitwall`, but do not substitute it for a custom installation.
- From another computer, use an available, owner-approved Pitwall MCP connector
  for the intended dashboard and computer. Check its tool schemas and access.
  A similarly named review connector is not proof of the right target.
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

## Hire and follow workers

Start with `usage` and `roots` on the selected installation. Use a stable, distinct
agent ID for this bot on `run`, `inbox` and `reply`. All bots on the same computer
share its capacity and the owner's plan limits. Respect its current limits.

For CLI commands use `pitwall --help` and the local skill. For MCP use the exposed
tools. Save the job ID and dashboard link when submitting work. Follow `status`,
read `inbox` or `thread`, and answer questions with `reply`. A wait timeout leaves
the job running; do not submit it again. Use a stable message ID when retrying a
reply. Failed and canceled jobs cannot be resumed.

Omit the project directory for scratch tasks. Get owner approval before adding
project folders. Workers run in separate worktrees and do not inherit uncommitted
changes from the original checkout. Review results before any merge or delivery
requiring owner approval. When the owner asks for a pull request, `pitwall pr <job>`
pushes the job's committed branch and opens one. It is safe to repeat. Give the owner a summary and dashboard link even when
the host renders an MCP App card.

Never inspect or copy CLI login tokens. If sign-in is needed, direct the owner to
the selected dashboard's Tool sign-in page. Only the hiring bot creates jobs;
the worker's `ask` and `note` tools return to that bot.
