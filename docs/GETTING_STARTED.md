# Running Pitwall from source

Pitwall is pre-release. These are developer instructions. The guided installer is a P15 release candidate; the public package and owner sign-off are still pending. The final test on the real agent computer is P16. The source includes `init`; no released npm installation command is available yet. See [the setup flow](INSTALLATION.md) for testing the built package.

## Requirements

Use Node.js 22.18 or later, npm and Git on macOS or Linux. Native Windows is not verified. Standard tests and the sample dashboard do not need paid CLI accounts.

Real jobs require an installed, logged-in Claude Code or Codex CLI. Install and authenticate each through its vendor's instructions. Pitwall drives the binaries directly and leaves login credentials with them. The live driver reviews used Claude Code 2.1.104 and Codex 0.172.0; newer CLI protocols may need compatibility checks.

Read the [security model](../SECURITY.md#security-model) before starting workers. Jobs can run commands as your operating-system user and consume your account's usage allowance.

## Check the checkout

```sh
npm ci
npm run typecheck
npm test
npm run check:docs
```

If you use nvm, run `nvm use` first. The repository selects Node 24.

## Preview without accounts

```sh
node dashboard/scripts/sample-review.ts
```

Open the local owner sign-in link printed by the script. It is private and works once. The preview seeds fictional jobs, capacity readings and Loadout state. No coding CLI is launched. Stop the preview with Ctrl+C.

## Start a real worker

After signing in through Codex's own CLI:

```sh
node daemon/src/cli/main.ts run \
  "Reply with exactly READY. Do not use tools or write files." \
  --worker codex --wait --timeout 60
```

Use `--worker claude` to select Claude Code instead. Without `--dir`, the job uses a scratch workspace. Each command prints JSON. The first command starts a background daemon. If waiting times out, the job continues; use `status` to follow it or `stop` to cancel it.

For a repository job, allow a narrow project folder first:

```sh
node daemon/src/cli/main.ts allow ~/code/my-app
node daemon/src/cli/main.ts run \
  "Inspect the test setup and summarize it. Do not change files." \
  --worker codex --dir ~/code/my-app --wait --timeout 60
node daemon/src/cli/main.ts status
```

Replace `~/code/my-app` with an existing Git repository. Pitwall creates a separate worktree for the job. Allowed folders select job locations; they do not sandbox the worker's commands.

See the [CLI reference](../daemon/CLI.md) for replies, stopping, inbox messages, webhooks, allowed roots and daemon lifecycle. In that reference, substitute `node daemon/src/cli/main.ts` for the future installed `pitwall` command when running from this checkout.

## Host your own dashboard

This step creates resources in your Cloudflare account. Review the [Worker configuration](../dashboard/wrangler.jsonc) and choose a unique Worker name before deploying. Follow Cloudflare's current account and billing requirements for Workers and SQLite Durable Objects.

From the `dashboard` directory:

```sh
npx wrangler login
npx wrangler deploy
npx wrangler secret put PITWALL_ADMIN_KEY
```

Enter a fresh random secret of at least 24 characters at the secret prompt. Keep it in a private password manager. Never commit it to configuration or put it in an issue. The secret protects the owner sign-in-link API. Do not use development test keys on an Internet-facing deployment.

Create an owner link by sending an authenticated `POST /api/sign-in-link` request to your Worker with `Authorization: Bearer <your admin secret>`. The response contains a private one-use `url`. Use a client that reads the secret privately; avoid literal secrets in shell history or logs. Open the returned URL and press **Sign in**. The API and a complete deployment exercise are covered in [dashboard/scripts/live.ts](../dashboard/scripts/live.ts).

From the repository root, pair the worker computer:

```sh
node daemon/src/cli/main.ts pair https://your-worker.example.workers.dev
```

Replace the example URL with your actual deployment. The command prints a pairing code and owner page. Sign in, approve that computer, and keep the daemon running. It connects outbound; no inbound daemon port is needed.

Use Loadout to review instructions and permissions. Use Connectors to approve an agent's access to a specific computer and its required scopes. For phone notifications, install the dashboard to the Home Screen on a supported device and allow notifications. Do not share the owner link as a public demo.

## Where data lives

The daemon uses `~/.pitwall` by default. `PITWALL_HOME` selects another private state directory. It stores local job history, connection state and logs. Full transcripts stay on the worker computer and stream on request; metadata and results are sent to the dashboard. The dashboard stores its state in the configured Durable Object.

Back up state privately and protect the computer's user account. Do not commit runtime databases, `.env` files, `.dev.vars`, pairing data or session links. See [SECURITY.md](../SECURITY.md).

## Current limitations

- The guided installer is a P15 release candidate. Live checks passed with a fresh container and an owner-approved isolated Worker. Owner sign-off and published artifacts are pending.
- The final smoke test on the real Grok Bot computer is pending P16.
- A dashboard data reset restarts Loadout revisions; recovery when the daemon holds a higher revision is not implemented.
- A job pinning a skill package at the exact moment an apply removes it is not verified.
- Loadout and the current material have not completed Safari and iPhone review.
- Worker protocol compatibility can change with CLI updates. No native Windows support has been verified.
- The owner reports that Grok Bot now supports MCP App cards. Pitwall already offers a card; its rendering in Grok Bot is queued for P16 verification. The text and link fallback passed.

See [HANDOFF.md](HANDOFF.md) for detailed development evidence. Historical review deployments and temporary paths there are development context, not services or credentials for new installations.
