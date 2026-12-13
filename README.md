<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pitwall-dark.svg">
  <img src="docs/images/pitwall-light.svg" alt="Pitwall" width="300">
</picture>

Pitwall lets your personal agent run **Claude Code** and **Codex** on your computer while you follow the work from your phone or laptop.

<p align="center">
  <img src="docs/images/jobs-phone.png" width="310" alt="Pitwall on a phone showing shared plan capacity and three active jobs, one waiting for input">
</p>

## What it does

- Run several jobs at once. Each repository job gets its own Git branch.
- Get a push alert when a worker needs help. Answer questions, change direction or stop a job.
- Replay a job and review its summary, changed files and diff.
- Check shared account limits and manage instructions, skills and defaults for both tools.

## Quick start

Pitwall is an early release available on [npm](https://www.npmjs.com/package/@dhannusch/pitwall).

**Try the dashboard** with [sample jobs](docs/GETTING_STARTED.md#preview-without-accounts). You can explore it locally without a Cloudflare account or a coding tool login.

**Run real jobs** on a trusted Mac or Linux computer with Node.js 22.18 or later, npm, Git and a signed-in Claude Code or Codex CLI.

```sh
npm install --global @dhannusch/pitwall
```

Follow the [installation guide](docs/INSTALLATION.md) to deploy the matching dashboard from [GitHub Releases](https://github.com/dhannusch/pitwall/releases/latest) and pair your computer. [Put Pitwall on your phone](docs/GETTING_STARTED.md#put-pitwall-on-your-phone) for push alerts.

**Workers can run commands without asking for approval.** Read the [security model](SECURITY.md#security-model) before granting access to projects.

## How it works

- **Your computer** runs the installed CLIs with their own logins. Full transcripts stay on the computer and stream on demand.
- **Your Cloudflare account** hosts the dashboard. Each paired computer connects outbound, so you can switch between computers without opening inbound ports.
- **Your agent** starts jobs through the [local CLI](daemon/CLI.md) or an [MCP connector](docs/INSTALLATION.md#connect-the-hiring-agent-recommended-default) you approve. Supported chat apps show a live job card.

## Screenshots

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

## Non-goals

- Pitwall offers no hosted service. You run the dashboard in your Cloudflare account.
- Pitwall runs your installed copies of Claude Code and Codex without replacing either tool.
- Pitwall uses the CLIs to run jobs. It never scrapes provider sites or calls undocumented provider endpoints.
- Pitwall keeps its settings separate and leaves `~/.claude` and `~/.codex` to the tools themselves.

## Links

[Changelog](CHANGELOG.md) · [Known limitations](docs/GETTING_STARTED.md#current-limitations) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Pitwall is an independent project. Claude Code and Codex names and logos identify their respective products. Pitwall is not affiliated with or endorsed by Anthropic or OpenAI.
