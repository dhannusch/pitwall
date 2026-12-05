# Security

## Reporting a vulnerability

Only the current development branch is supported during the pre-release period. There is no security response SLA yet.

Use the repository's **Security → Report a vulnerability** option when private vulnerability reporting is available. If that option is absent, open an issue asking for a private reporting channel without describing the vulnerability. Wait for a private channel before sharing exploit details. Never post credentials, private prompts, session logs or customer code publicly.

Include the affected revision, a minimal reproduction with fictional data, the impact and any suggested fix. Remove tokens, owner sign-in links, pairing codes, webhook secrets, push subscriptions and account details. Keep disclosure private until the maintainer has assessed the report and coordinated a fix.

Private vulnerability reporting must be enabled by the repository owner before public launch. The local source tree cannot enable this hosting setting.

## Security model

Pitwall is personal infrastructure for an owner and their trusted hiring agents. It is not a multi-tenant service for hostile users or a safe execution environment for arbitrary code.

- **Workers use your account and computer.** CLIs run as the daemon's operating-system user. Their commands can affect files, network services and accounts available to that user.
- **Defaults favor unattended work.** Claude Code uses bypass-permissions mode without a sandbox. Codex uses workspace-write with interactive approval disabled. Review Loadout permissions before use. Tool sandbox behavior belongs to the installed CLI.
- **Allowed roots select job locations.** They restrict which repositories Pitwall accepts for jobs. They do not sandbox every command or prevent access to every file outside those roots. Separate worktrees isolate Git changes, not the operating system.
- **Use a dedicated environment for sensitive work.** Give the worker only the files and services its tasks need. Do not make privileged credentials available to untrusted jobs.
- **Login tokens belong to the tools.** Pitwall never reads, stores or logs CLI login tokens. Use the vendors' login flows. Do not send tokens to a hiring agent or paste them into Pitwall issues.
- **Owner access is privileged.** Dashboard sessions, pairing approvals, connector grants and the admin secret control access to the paired computer. Keep sign-in links private and grant only the required computer and scopes.
- **Transcripts are sensitive.** Full transcripts stay on the daemon computer and stream on demand. Job metadata, summaries, messages and diffs can reach the dashboard. Known secret patterns are masked before delivery, but masking cannot recognize every secret. Review output before sharing it.
- **Local data needs protection.** Keep `~/.pitwall`, alternate `PITWALL_HOME` directories, local environment files and backups private. They contain job history and connection credentials, even though they do not contain CLI login tokens.

## Repository checks

CI runs type checks, tests, documentation checks, a dependency audit and a redacted history secret scan. These are safeguards, not a guarantee that a change is secure. Exact historical test-fixture exceptions are documented in [docs/OPEN_SOURCE_READINESS.md](docs/OPEN_SOURCE_READINESS.md). New secrets must be removed and rotated, not allowlisted.

## Owner session changes in development

The next dashboard release retires installation access after first sign-in. Recovery requires a newly deployed Cloudflare secret and revokes all owner sessions. Device codes require explicit approval and a separate claim secret. Sessions use a rolling 30-day idle limit and a staggered hard deadline within 180 days. Another live device must approve renewal. Paired computers and OAuth connector grants do not confer owner access. See the [approved owner-access design](docs/DESIGN.md#owner-access). These changes are not present in the published 0.1.0 dashboard.
