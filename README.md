<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pitwall-dark.svg">
  <img src="docs/images/pitwall-light.svg" alt="Pitwall" width="300">
</picture>

### Your coding workers. One control plane.

Let your personal agent hire your logged-in **Claude Code** and **Codex** CLIs. Follow their work, answer questions and inspect results from your phone or laptop.

Pitwall is open source and self-hosted. The workers run on your computer. The dashboard runs in your Cloudflare account.

[Get started](docs/GETTING_STARTED.md) · [Setup flow](docs/INSTALLATION.md) · [CLI reference](daemon/CLI.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/job-monitor-night.jpg">
  <img src="docs/images/job-monitor-frost.jpg" alt="Pitwall job monitor showing three concurrent jobs across Claude Code and Codex, shared plan capacity, and a worker waiting for input">
</picture>

*The running app with fictional sample data. Each row is a separate job. Multiple jobs can use the same tool at once.*

## See the work, not just the final answer

- **Run jobs in parallel.** Hire either tool explicitly or let Pitwall pick from the available workers. Follow each job separately, even when several use the same CLI.
- **Keep the conversation moving.** Workers can ask their hiring agent questions and send progress notes. Reply, steer, resume or stop a job without losing its thread.
- **Review the result.** Open the activity replay, summary, changed files and diff. Full transcripts stay on the worker computer and stream on demand.
- **Watch shared capacity.** See the limits the CLIs report. Codex exposes percentages; Claude exposes status and reset times. Concurrent jobs share the underlying account's limits.
- **Manage the setup.** Loadout shares instructions, skills, MCP servers and defaults across both tools. It shows local edits and what needs applying.
- **Use your phone.** The responsive dashboard supports Home Screen installation and push alerts. Pair more than one computer and switch between them.
- **Connect an agent.** Use the local JSON CLI or the OAuth remote MCP connector. Computer access and connector permissions require the owner's approval.

<details>
<summary>See Loadout in the Night theme</summary>

![Loadout showing shared instructions, local drift and per-tool setup](docs/images/loadout-night.jpg)

*Fictional sample setup. Changes apply to new jobs; running jobs keep their setup.*

</details>

## Try it from source

**Pre-release:** the worker, dashboard and remote MCP flows are implemented and have live review evidence. The guided installer is a P15 release candidate. Clean-account verification, owner sign-off, package publication and the final smoke test on the real agent computer are still pending. There is no published installation command yet. See the [build plan](docs/PLAN.md) and [known limitations](docs/GETTING_STARTED.md#current-limitations).

Use **Node.js 22.18 or later**, npm and Git. Development targets macOS and Linux. Native Windows is not verified.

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
