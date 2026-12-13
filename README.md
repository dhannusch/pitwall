<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pitwall-dark.svg">
  <img src="docs/images/pitwall-light.svg" alt="Pitwall" width="300">
</picture>

### Your coding workers. One control plane.

Let your personal agent hire your logged-in **Claude Code** and **Codex** CLIs. Follow their work, answer questions and inspect results from your phone or laptop.

Pitwall is open source and self-hosted. The workers run on your computer. The dashboard runs in your Cloudflare account.

[Get started](docs/GETTING_STARTED.md) · [Setup flow](docs/INSTALLATION.md) · [CLI reference](daemon/CLI.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

<p align="center">
  <img src="docs/images/jobs-phone.png" width="310" alt="Pitwall on a phone showing shared plan capacity and three active jobs, one waiting for input">
</p>

## See the work, not just the final answer

- **Run jobs in parallel.** Hire either tool explicitly or let Pitwall pick from the available workers. Follow each job separately, even when several use the same CLI.
- **Keep the conversation moving.** Workers can ask their hiring agent questions and send progress notes. Reply, steer, resume or stop a job without losing its thread.
- **Review the result.** Open the activity replay, summary, changed files and diff. Full transcripts stay on the worker computer and stream on demand.
- **Watch shared capacity.** See the limits the CLIs report. Codex exposes percentages; Claude exposes status and reset times. Concurrent jobs share the underlying account's limits.
- **Manage the setup.** Loadout shares instructions, skills, MCP servers and defaults across both tools. It shows local edits and what needs applying.
- **Publish to GitHub.** Sign the computer's GitHub CLI in from the dashboard. Each project job works on its own branch. Open a pull request with `pitwall pr`, the job page's Open PR button or the worker itself. Pitwall never merges. See [Connect GitHub](docs/INSTALLATION.md#connect-github).
- [Put Pitwall on your phone](docs/GETTING_STARTED.md#put-pitwall-on-your-phone) to use the dashboard as an app and get push alerts. Pair more than one computer and switch between them.
- **Connect an agent.** Set up the dashboard's OAuth MCP connector and start jobs with `pitwall_run` by default. Clients that support MCP Apps show the owner a live job card in chat. Computer access and connector permissions require the owner's approval.

<details>
<summary>See a job, tool updates and the desktop dashboard</summary>

<p align="center">
  <img src="docs/images/job-phone.png" width="42%" alt="A running Claude Code job showing the latest command and a collapsed prompt">
  <img src="docs/images/loadout-phone.png" width="42%" alt="Loadout showing available Claude Code and Codex updates">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/jobs-desktop-dark.png">
  <img src="docs/images/jobs-desktop-light.png" alt="Desktop job monitor with recent results and a Codex job asking whether to export CSV or JSON">
</picture>

*All screenshots use fictional data from the [local sample dashboard](docs/images/README.md).*

</details>

## Get started

Get the latest published version from [npm](https://www.npmjs.com/package/@dhannusch/pitwall) and its matching dashboard from [GitHub Releases](https://github.com/dhannusch/pitwall/releases/latest).

```sh
npm install --global @dhannusch/pitwall
```

Ask your agent to follow the [setup guide](docs/INSTALLATION.md). It deploys the dashboard to your Cloudflare account, checks the installed coding tools, and walks you through pairing and sign-in. The worker computer then runs:

```sh
pitwall init https://your-pitwall.example.workers.dev
```

Run `pitwall start` to start the daemon on demand. Use `pitwall autostart install` to set up [automatic startup](docs/INSTALLATION.md#keep-the-daemon-running-after-a-restart).

For multiple bots, add the [portable Pitwall skill](skills/pitwall/SKILL.md) to your agent platform's account-level shared library. This lives outside the worker computer. In a separate installation note, record the machine details and the approved connector to use by default. Its `pitwall_run` tool gives the owner a live job card in supported chats. Then [verify discovery with a new bot](docs/INSTALLATION.md#make-pitwall-discoverable-to-other-bots). `init` writes a local skill; it does not register shared skills for you.

Use **Node.js 22.18 or later**, npm and Git on macOS or Linux. Native Windows is not verified. Real jobs use your installed Claude Code or Codex and your own login.

**Early preview:** installation passed live checks with a fresh container and the owner's Cloudflare account. The final smoke test on the real Grok Bot computer is still pending P16. See the [build plan](docs/PLAN.md) and [known limitations](docs/GETTING_STARTED.md#current-limitations).

Version 0.2.2 is prepared and has not yet been published to npm or GitHub Releases. It includes these changes since 0.2.1.

- Codex workers in the workspace-write sandbox get network access and the Git write paths that branch pushes need.
- Pitwall filters inherited worker environment variables by name and checks values for embedded secrets. Use `PITWALL_WORKER_ENV_ALLOW` to allow specific variables through the filters.
- Tool sign-in shows **Connected** only while the login check reports a valid login. The daemon supports GitHub CLI sign-in, and Tool sign-in has a GitHub card to start it.
- Jobs on branches get publishing guidance. Run `pitwall pr` or use **Open PR** on the job page to push a finished job's branch and open a pull request.
- `pitwall usage` reports GitHub CLI sign-in status. `pitwall prune` previews finished job worktree cleanup and removes eligible worktrees with `--yes` while keeping job history.
- The docs cover GitHub setup and publishing jobs. The setup guide also includes a portable hiring skill for shared agent libraries.

Update the dashboard and daemon together to use **Open PR**. The dashboard enables it when the daemon announces `job-publish`. Older daemons and dashboards still work with the new counterparts. See the [compatibility notes](docs/DESIGN.md#what-the-owner-sees).

Version 0.2.1 added browser-based Claude Code sign-in. Open Tool sign-in, approve on Claude’s website and paste its one-time code back into Pitwall. Requires Claude Code 2.1.332 or later and the matching dashboard and daemon.

Dashboard 0.2.0 added approved device sign-in, session renewal and Cloudflare recovery. See [owner device access](docs/INSTALLATION.md#owner-device-access). When upgrading from 0.1.0, re-enable notifications on each device.

## Develop from source

Clone the source and check it locally:

```sh
git clone https://github.com/dhannusch/pitwall.git
cd pitwall
npm ci
npm run typecheck
npm test
npm run check:docs
```

Preview the dashboard with sample jobs, without a Cloudflare account or CLI login:

```sh
node dashboard/scripts/sample-review.ts
```

Open the local sign-in link it prints. Keep that link private. This preview uses simulated workers and does not run a coding task. Stop it with Ctrl+C.

To run a real, tiny job, first install and sign in to Codex using its own CLI, then run:

```sh
node daemon/src/cli/main.ts run \
  "Reply with exactly READY. Do not use tools or write files." \
  --worker codex --wait --timeout 60
```

This starts the local daemon and uses your Codex account. A wait timeout leaves the job running. The [source setup guide](docs/GETTING_STARTED.md) covers project folders, pairing and dashboard hosting.

## How it fits together

```text
Personal agent ── local CLI or remote MCP ── Pitwall daemon
                                                 │
                                      Claude Code / Codex
                                                 │
                                      separate job worktrees

Phone or laptop ── Cloudflare dashboard ══ outbound daemon link
```

Each tracked job gets its own worker session. Repository jobs run in separate Git worktrees, so concurrent changes can be reviewed independently. The daemon makes an outbound connection to the dashboard; you do not open an inbound port on the worker computer.

Pitwall drives the installed, unmodified CLIs. The tools manage their own login credentials. Pitwall does not read, store or log CLI login tokens.

**Choose a trusted worker environment.** By default, Claude runs with permission checks bypassed, and Codex runs with workspace-write permissions and no interactive approvals. Allowed folders control where Pitwall starts repository jobs; they are not an operating-system security boundary. Read the [security model](SECURITY.md#security-model) before running untrusted tasks.

## Inside the repository

| Path | Purpose |
| --- | --- |
| [daemon/](daemon/) | Local CLI, worker drivers, job state, replay and dashboard link |
| [dashboard/](dashboard/) | Cloudflare Worker, Durable Object, owner UI and remote MCP |
| [protocol/](protocol/) | Boundary schemas shared by daemon and dashboard |
| [docs/DESIGN.md](docs/DESIGN.md) | Product and architecture specification |
| [docs/PLAN.md](docs/PLAN.md) | Build milestones and live acceptance checks |

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md). Keep changes focused, test state transitions and retries, and include screenshots for UI changes. Standard tests use fixtures; they do not need your CLI logins.

Report vulnerabilities through the process in [SECURITY.md](SECURITY.md). Do not put credentials, private prompts or session logs in issues.

## License

Pitwall's original code is available under the [MIT license](LICENSE). Fonts, vendor artwork and upstream-derived material retain their own terms, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Pitwall is an independent project. Claude Code and Codex names and logos identify their respective products. Pitwall is not affiliated with or endorsed by Anthropic or OpenAI.
