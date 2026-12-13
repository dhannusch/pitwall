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

## Worker environment

Workers start from the daemon's environment. Before a worker starts, Pitwall removes variables that look like secrets:

- names ending in `_TOKEN`, `_SECRET`, `_SECRETS`, `_PASSWORD`, `_API_KEY`, `_PRIVATE_KEY`, `_ACCESS_KEY` or `_CREDENTIALS`, and names containing `SECRET`;
- well-known names such as `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN`, `CLOUDFLARE_API_TOKEN`, `OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`;
- every name listed in `CLOUD_AGENT_INJECTED_SECRET_NAMES`, and that variable itself.

Pitwall checks values up to 64 KiB for shell assignments to secret names, PEM private key headers, and known token formats.

Pitwall also removes `__CURSOR_SANDBOX*`, `CLAUDECODE`, `CLAUDE_*`, `MCP_*` and `ANTHROPIC_*`. The daemon drops `CLAUDE_CODE_OAUTH_TOKEN`. Sign in through Claude Code so the daemon can use the CLI’s own login.

To give workers a variable that matches the scrub, list its name in the daemon's `PITWALL_WORKER_ENV_ALLOW`, separated by commas or spaces. For example, `PITWALL_WORKER_ENV_ALLOW="NPM_TOKEN"`. The allowlist bypasses the secret name and value checks. Pitwall still removes inherited agent variables and the scrub's control variables. If you sign in to Codex with an API key in the environment, add `OPENAI_API_KEY` here or use the Codex login flow instead.

Logins stored on disk are unaffected. `gh`, Git credential helpers, SSH keys and the CLIs' own logins keep working. The scrub catches only the names and value patterns it checks. Keep secrets you do not want workers to use out of the daemon's environment.

## GitHub access

Connecting GitHub is optional. It signs the GitHub CLI, `gh`, in on one worker computer. See [Connect GitHub](docs/INSTALLATION.md#connect-github).

- **The login is broad.** It is an OAuth token with `gh`'s default scopes: `repo`, `read:org` and `gist`. It can reach every repository the GitHub account can reach. It works only on that computer.
- **`gh` stores it, not Pitwall.** The token stays in `gh`'s own storage on the computer. Without a system keyring, `gh` keeps it in a plain text file. The dashboard never receives or stores it, and the daemon never reads it.
- **Workers can use it.** Any worker in any job can push to any repository the account can reach. Only grant project folders and hire agents you trust.
- **Pitwall does not merge.** The `pitwall pr` command and the Open PR button push only the job's `pitwall/<job id>` branch. They never push to the default branch and never force-push. A worker with shell access can still run any git command. Review every pull request before you merge it.
- **Environment tokens are removed.** See [Worker environment](#worker-environment) for which variables Pitwall removes and how to allow them.
- **Revoke it at any time.** Run `gh auth logout` on the computer. Or open GitHub Settings, then Applications, and revoke GitHub CLI.
- **Limit it if needed.** For stricter scope, use a separate GitHub account with access to only the repositories Pitwall should touch, or use GitHub's fine-grained access controls.

## Repository checks

CI runs type checks, tests, documentation checks, a dependency audit and a redacted history secret scan. These are safeguards, not a guarantee that a change is secure. Exact historical test-fixture exceptions are documented in [docs/OPEN_SOURCE_READINESS.md](docs/OPEN_SOURCE_READINESS.md). New secrets must be removed and rotated, not allowlisted.

## Owner sessions in dashboard 0.2.0 and later

Dashboard 0.2.0 retires installation access after first sign-in. Recovery requires a newly deployed Cloudflare secret and revokes all owner sessions. Device codes require explicit approval and a separate claim secret. Sessions use a rolling 30-day idle limit and a staggered hard deadline within 180 days. Another live device must approve renewal. Paired computers and OAuth connector grants do not confer owner access. See the [approved owner-access design](docs/DESIGN.md#owner-access). These changes are not present in the published 0.1.0 dashboard.
