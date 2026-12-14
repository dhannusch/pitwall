# Running Pitwall from source

The CLI and dashboard are distributed through npm and GitHub Releases. These are developer instructions for running from a checkout. For normal installation, use [the setup flow](INSTALLATION.md).

## Requirements

Use Node.js 22.18 or later, npm and Git on macOS or Linux. Native Windows is not verified. Standard tests and the sample dashboard do not need paid CLI accounts.

Real jobs require an installed, logged-in Claude Code or Codex CLI. Install and authenticate each through its vendor's instructions. Pitwall drives the binaries directly and leaves login credentials with them. The live driver reviews used Claude Code 2.1.104 and Codex 0.172.0; newer CLI protocols may need compatibility checks.

Read the [security model](../SECURITY.md#security-model) before starting workers. Jobs can run commands as your operating-system user and consume your account's usage allowance.

## Check the checkout

```sh
git clone https://github.com/dhannusch/pitwall.git
cd pitwall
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

The script prints the path of a private file that holds a local owner sign-in link. Open the link in that file. It is private and works once. The preview seeds fictional jobs, capacity readings and Loadout state. No coding CLI is launched. Stop the preview with Ctrl+C.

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

## Wake the hiring bot by webhook (recommended default)

Register a webhook for the hiring bot's agent ID on the worker computer. Use
the ID passed to `--agent` for CLI jobs or read `requested_by` in the first job's status for a
connector job. For Grok Bot, create a routine with a webhook trigger. Register
its URL and signing secret with `pitwall hooks set` and `--secret-file`. Keep the
secret out of chat and logs.

End the bot's turn after it starts a job. The webhook wakes it when the worker
finishes, asks a question, or leaves a note. Read the thread or inbox on wake-up.
Poll the inbox only when the bot cannot receive webhooks. See the
[webhook commands](../daemon/CLI.md#webhooks).

## Working with GitHub and several projects

Connect GitHub first if workers should push or open pull requests. See [Connect GitHub](INSTALLATION.md#connect-github). The commands below use the installed `pitwall` command. From this checkout, use `node daemon/src/cli/main.ts` instead.

Grant each project folder once, with the owner's approval:

```sh
pitwall allow ~/code/my-app
pitwall allow ~/code/my-api
```

Hiring agents should use the Pitwall MCP connector's `pitwall_run` tool when available. See [Connect the hiring agent](INSTALLATION.md#connect-the-hiring-agent-recommended-default).

For source development or when using the CLI, pick the project with `--dir`:

```sh
pitwall run "Fix the flaky date test" --worker codex --dir ~/code/my-app
pitwall run "Add a health check route" --worker claude --dir ~/code/my-api
```

Each job gets its own branch, `pitwall/<job id>`, in its own worktree. Jobs on the same project do not touch each other's files or your checkout.

To publish a finished job, use one of these:

- Run `pitwall pr <job id>`. The daemon pushes the job's branch to `origin` and opens a pull request with `gh`. Add `--draft`, `--title`, `--body` or `--base` as needed. Running it again is safe.
- Press **Open PR** on the job page in the dashboard to publish with the default options. Once the pull request is open, the job page links to it.
- Ask the worker in the task to push and open the pull request itself. Workers in a project job are told how: `git push -u origin HEAD`, then `gh pr create`.

Pitwall never merges. Review each pull request and merge it yourself. See [GitHub access](../SECURITY.md#github-access) and the [`pr` reference](../daemon/CLI.md#pitwall-pr-job).

## Host your own dashboard

This step creates resources in your Cloudflare account. Review the [Worker configuration](../dashboard/wrangler.jsonc) and choose a unique Worker name before deploying. Follow Cloudflare's current account and billing requirements for Workers and SQLite Durable Objects.

From the `dashboard` directory:

```sh
npx wrangler login
npx wrangler deploy
npx wrangler secret put PITWALL_ADMIN_KEY
```

Enter a fresh random secret of at least 24 characters at the secret prompt. Keep it in a private password manager. Never commit it to configuration or put it in an issue. The secret protects the owner sign-in-link API. Do not use development test keys on an Internet-facing deployment.

Create an owner link by sending an authenticated `POST /api/sign-in-link` request to your Worker with `Authorization: Bearer <your admin secret>`. The response contains a private one-use `url`. Its secret is after the `#`, so keep the whole URL. Use a client that reads the secret privately; avoid literal secrets in shell history or logs. Open the returned URL and press **Sign in**. The API and a complete deployment exercise are covered in [dashboard/scripts/live.ts](../dashboard/scripts/live.ts).

From the repository root, pair the worker computer:

```sh
node daemon/src/cli/main.ts pair https://your-worker.example.workers.dev
```

Replace the example URL with your actual deployment. The command prints a pairing code and owner page. Sign in, approve that computer, and keep the daemon running. It connects outbound; no inbound daemon port is needed.

Public pairing requests are rate limited. If pairing reports too many requests, open **Pair a computer** on the dashboard. Cancel stale requests, or choose **Create a pairing invite** and run the command it shows. The invite is set as `PITWALL_PAIR_INVITE`, works once and expires after ten minutes. `pitwall init` uses it too.

Claude Code defaults to **Read only** and denies tools that need approval. Review [Claude Code permissions](INSTALLATION.md#claude-code-permissions) in each computer's Loadout before upgrading. Saved bypass settings persist. Use Connectors to approve an agent's access to a specific computer and its required scopes. Do not share the owner link as a public demo.

## Put Pitwall on your phone

Open Pitwall as a full-screen app on your phone and get push alerts when jobs finish or fail or a worker's sign-in expires.

1. Open your dashboard's HTTPS address and install the app for your device.
   - **iPhone or iPad.** In Safari, tap **Share** (under the page menu on some layouts), then **Add to Home Screen**. Turn on **Open as Web App** if shown, then tap **Add**. Web push requires iOS or iPadOS 16.4 or later.
   - **Android.** In Chrome, open the three-dot menu and choose **Install app** or **Add to Home screen**, then confirm installation. Some versions show **Install and create shortcut** followed by **Install**.
   - **Desktop.** In Chrome or Edge, click the install icon in the address bar. In Safari on macOS 14 or later, choose **File → Add to Dock**, then click **Add**.
2. Open the installed app. On iPhone and iPad, the app signs in separately from Safari. If the app asks you to sign in, choose **Sign in with a device**, then **Get sign-in code**.
3. If you requested a code, use a signed-in device to open **Settings → Devices and sign-in → Approve a device**. Enter the code, choose **Review device**, and check that the code matches before choosing **Approve**. You can also approve from signed-in Safari on the same iPhone or iPad.
4. In the installed app, open **Settings → Notifications** if the page did not open after sign-in. Choose **Enable notifications** and allow notifications when prompted. Use **Send test notification** to check delivery.

## Start after a restart

Use `node daemon/src/cli/main.ts start` to start the daemon now. For automatic
startup on the worker computer, follow the [autostart setup](INSTALLATION.md#keep-the-daemon-running-after-a-restart).
If you run from source, use `node daemon/src/cli/main.ts` in place of `pitwall`
for service setup. Shell hooks need `pitwall` on the shell's `PATH`.

## Where data lives

The daemon uses `~/.pitwall` by default. `PITWALL_HOME` selects another private state directory. It stores local job history, connection state and logs. Full transcripts stay on the worker computer and stream on request; metadata and results are sent to the dashboard. The dashboard stores its state in the configured Durable Object.

Back up state privately and protect the computer's user account. Do not commit runtime databases, `.env` files, `.dev.vars`, pairing data or session links. See [SECURITY.md](../SECURITY.md).

## Current limitations

- Installation passed live checks with a fresh container and an owner-approved isolated Worker. The real Grok Bot computer completed its first Codex job. The Claude job, ask and reply, and phone stop checks remain open in P16.
- A dashboard data reset restarts Loadout revisions; recovery when the daemon holds a higher revision is not implemented.
- A job pinning a skill package at the exact moment an apply removes it is not verified.
- Loadout and the current material have not completed Safari and iPhone review.
- Worker protocol compatibility can change with CLI updates. No native Windows support has been verified.
- Grok Bot rendered the Pitwall job card from a live connector call on December 11, 2026. The card tries to follow the job through the host. If live updates are unavailable, the card keeps its last snapshot and job link. The text and job link fallback passed.

See [HANDOFF.md](HANDOFF.md) for detailed development evidence. Historical review deployments and temporary paths there are development context, not services or credentials for new installations.
