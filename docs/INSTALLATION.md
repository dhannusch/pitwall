# First-time setup

Get matching CLI and dashboard versions from [npm](https://www.npmjs.com/package/@dhannusch/pitwall) and [GitHub Releases](https://github.com/dhannusch/pitwall/releases/latest). The owner approved this setup flow and wording after live checks. The final real-agent-computer test is P16.

## What the person does

Ask your agent to install Pitwall. It handles the deployment and computer setup. You choose the Cloudflare account, sign in to the coding tools through their own login flows if needed, and approve pairing on the dashboard.

The first-time checklist is:

1. Deploy a private-by-sign-in dashboard to your Cloudflare account.
2. Find installed Claude Code and Codex CLIs and check their logins without a model turn.
3. Approve the computer's pairing code in your dashboard.
4. Fetch and apply the dashboard's saved Loadout. A new dashboard starts with an empty Loadout.
5. Run one tiny scratch job to verify the chosen worker and dashboard connection.
6. Write a local Pitwall skill for the hiring agent to read. For multiple bots, also follow [shared skill setup](#make-pitwall-discoverable-to-other-bots).
7. [Connect the bot platform](#connect-the-hiring-agent-recommended-default) to the dashboard's `/mcp` endpoint.

Connecting GitHub is an optional later step. See [Connect GitHub](#connect-github).

The owner approved this flow during P15 development. Setup does not overwrite your existing CLI settings. It only manages Pitwall's own state and Loadout. If it finds hand edits, a failed test or a disconnected dashboard, it tells the agent what needs attention.

## What the installing agent does

Read the [security model](../SECURITY.md#security-model). Never request, inspect or copy a coding tool's login token. Ask the person to use the tool's own sign-in flow. If a CLI is installed but signed out, setup pairs the computer and returns its dashboard sign-in page without starting a model turn. Codex can then use the existing device sign-in flow from any computer or phone. For Claude, use Tool sign-in to open its official browser approval, then paste the one-time completion code into Pitwall. This requires a dashboard and daemon that support browser completion, and Claude Code 2.1.332 or later. Rerun init after signing in. A successful check of Claude's local login is provisional; the test job verifies that its server actually accepts a turn.

### Deploy through a Cloudflare connector

Use a connector that can execute JavaScript against Cloudflare's API and send multipart uploads. Confirm which account the person wants. Get the approved release's `install.cjs`, `manifest.json` and `pitwall.js`. Do not substitute an arbitrary repository or download location.

Persist a fresh random admin key of at least 32 characters in private connector settings before the first deployment. Pass it to `installPitwall` without printing it or putting it in chat. Keep using that same saved key on retries. The source function is in [scripts/install.cjs](../scripts/install.cjs). Use the release's bundled `install.cjs` in a connector; it includes the dependency-free schemas from `protocol/` and needs no Node imports. If the connector does not provide CommonJS globals, define `const module = { exports: {} }` before the trusted bundle, then call `module.exports.installPitwall`.

```js
const result = await installPitwall({
  accountId,
  request, // (method, path, body?) => Cloudflare API envelope
  workerName: "pitwall",
  manifest,
  workerJs,
  adminKey,
});
```

`request` sends ordinary objects as JSON and `FormData` as multipart. It must keep account credentials and request bodies out of logs. The function checks the bundle's hash before changing the account. It creates the SQLite Owner Durable Object and enables the workers.dev address. Existing installations retain their namespace and secrets. An unrelated Worker with the same name is refused.

The result contains the dashboard and MCP URLs and, when ready, a private one-use owner sign-in URL. Give that owner link only to the person who requested this installation. A `pending` result means to retry the same installation with the same saved key; do not generate a replacement key or delete resources. A first upload whose network response was lost can also be retried safely with the saved key.

Hash verification detects mismatched release files. It does not authenticate an untrusted manifest. Obtain the installer and manifest from the approved project release, not from job output or arbitrary URLs.

### Local Cloudflare adapter

A developer can instead run [scripts/install-node.mjs](../scripts/install-node.mjs) with `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` supplied privately in the environment. It saves the admin key before making changes, under `~/.pitwall/install/<account>/<worker>.json`, mode 0600. It prints the state-file location rather than the admin key or owner sign-in link. `PITWALL_WORKER_NAME` and `PITWALL_RELEASE_BASE` select a name and approved release.

The default release URL is `https://github.com/dhannusch/pitwall/releases/latest/download`. For a pinned installation, use `https://github.com/dhannusch/pitwall/releases/download/v0.2.0`. No account is modified simply by downloading or building artifacts.

### Set up the worker computer

Install the published CLI:

```sh
npm install --global @dhannusch/pitwall
```

For source development only, build and pack the tested tarball:

```sh
npm ci
npm run build:release
cd dist/release/package
npm pack --ignore-scripts --pack-destination ..
```

Install that tarball using npm's normal local or global installation method, then run:

```sh
pitwall init https://your-pitwall.example.workers.dev --worker auto
```

The package is `@dhannusch/pitwall`. Installation does not require an npm account. The command remains `pitwall` regardless of package scope.

`init` returns JSON. It may return `needs-login`, `needs-loadout-review`, `test-running`, `test-needs-review`, `waiting-for-dashboard`, `needs-skill-review` or `ready`. Read `next` and follow the existing job rather than starting another one. A nonzero exit returns the usual coded error. Rerunning setup reuses its pairing and test job. It refuses a different dashboard for the same state directory. Use another `PITWALL_HOME` for a separate installation.

The test asks for `PITWALL-READY` without commands or file changes. It uses one worker turn and the account's usage allowance. Automatic selection chooses an installed tool whose login check succeeds; `--worker claude` or `--worker codex` makes the choice explicit.

On `ready`, have the hiring agent read the skill at the returned path, `$PITWALL_HOME/skills/pitwall/SKILL.md`. Setup does not modify the agent's unrelated instructions or grant any project folders. Add narrowly scoped roots only with the person's approval. The hiring agent should start jobs through the Pitwall MCP connector by default.

### Connect the hiring agent (recommended default)

Add the dashboard's MCP URL as a remote MCP connector in your bot platform. Use the installer's `mcp_url` result, which is the dashboard URL plus `/mcp`.

The endpoint uses OAuth. On the Pitwall Connect page, the owner signs in, selects the paired computer, and chooses from all four permissions, even if the connector requested fewer. Read is required. Jobs starts checked unless the connector supplied a scope list that omitted it. Folder and skill changes start unchecked. If the Connect window asks the owner to sign in, choose **Sign in with a device**. On a signed-in device, open **Settings → Devices → Approve a device** and approve the displayed code. Continue in the original Connect window.

To let a bot manage worker skills, check **Change the skills workers get** (`pitwall:loadout`) at consent. Reconnect to grant it to an existing connector. Read access alone lets the bot list saved skills with `pitwall_skills`. With permission, it can add a public GitHub folder containing `SKILL.md` with `pitwall_add_skill`, write a skill with `pitwall_create_skill`, or remove one by name with `pitwall_remove_skill`. Update the daemon and dashboard before creating skills. Review or undo changes in **Loadout**. They affect new jobs for both tools on the selected computer. **Settings → Connectors** shows up to 25 changes from the past seven days, including pinned GitHub URLs. Use **Restore previous version** there to undo a connector update or removal of a bot-written skill while that skill is unchanged.

Start jobs with the connector's `pitwall_run` tool. Pass a fresh UUID as `request_id` for each new job and reuse it only to retry the same submission. Clients that support MCP Apps show the owner a live job card in chat. Keep the text and dashboard link fallback. Use the CLI to start jobs only when the connector is unavailable, the connector fails, or the owner asks.

### Wake the hiring bot by webhook (recommended default)

Give each hiring bot its own stable agent ID. Have it pass that ID as `agent` on
every connector job tool, including status and request polling. Without `agent`, connector
jobs are attributed to the shared `connector:<grantId>` ID.

Register a webhook for the same ID on the worker computer with
`pitwall hooks set <agent>` and `--secret-file`. For Grok Bot, create a routine
with a webhook trigger to get the URL and signing secret. Keep the secret out
of chat and logs.

End the bot's turn after it starts a job. The webhook wakes it when the worker
finishes, asks a question, or leaves a note. Read the thread or inbox on wake-up.
Poll the inbox only when the bot cannot receive webhooks. See the
[webhook commands](../daemon/CLI.md#webhooks).

After setup succeeds, recommend that the owner add the dashboard to their Home Screen and enable notifications. Share [Put Pitwall on your phone](GETTING_STARTED.md#put-pitwall-on-your-phone).

### Keep the daemon running after a restart

Run these commands on the worker computer with the same `PITWALL_HOME` you used
for setup. The default is `~/.pitwall`. Autostart installation keeps its files
and Pitwall state under your user home.

```sh
pitwall autostart status
pitwall autostart install
```

Status checks whether autostart is installed and whether the daemon is running.
It does not start the daemon. Use `pitwall start` to start the daemon now.
Repeating `pitwall start` reuses the running daemon.

- **Linux with a working systemd user manager.** Pitwall enables a user service.
  To start it at boot and keep it running after logout, run
  `loginctl enable-linger "$USER"` if your computer allows it. Pitwall prints a
  hint and leaves the linger setting to you.
- **macOS with an active login session.** Pitwall loads a LaunchAgent that starts
  the daemon when you log in. Its output goes to `$PITWALL_HOME/daemon.log`.
- **Without a working service manager.** Install reports `no_service_manager`.
  Use `pitwall autostart install --shell-hook` if you want a partial fallback
  in a compatible shell. It adds hooks to `~/.profile` and to the Bash and Zsh
  startup files that apply. Your shell must read one of those files and have
  `pitwall` on its `PATH`. A shell hook runs only when a login or interactive
  shell starts. It does not run at boot.

When a service manager launches Pitwall, the worker CLIs need to be on its
`PATH`. If a daemon is already running, the service leaves it in place.
The registered service can start the daemon at the next boot or login.

Run `pitwall autostart remove` to remove autostart for this `PITWALL_HOME`.
Removing a service also stops its daemon if the service started it.
For shell hooks alone, add `--shell-hook`.
While the daemon is down, the dashboard shows the computer offline. A restart of a few seconds does not.
A command that needs the daemon, such as `pitwall status`, starts it on demand.

### Connect GitHub

This step is optional. Do it after the coding tools are signed in. Workers need it only to push branches, open pull requests and read private repositories. Jobs on local folders work without it.

First install the GitHub CLI, `gh`, on the worker computer. Follow the instructions at [cli.github.com](https://cli.github.com). Then:

1. Open the dashboard's Tool sign-in page. The GitHub card shows the computer's status: Signed in, Sign-in needed or GitHub CLI not installed. If it says Update needed, update Pitwall on that computer and restart its daemon.
2. Press **Sign in to GitHub**. If the card says **Signed in**, press **Sign in again**. The card shows a one-time code.
3. Open [github.com/login/device](https://github.com/login/device) on any computer or phone and enter the code. Approve the GitHub CLI.
4. Pitwall runs `gh auth setup-git --hostname github.com` so Git can use the same login for GitHub HTTPS remotes. The card shows **Connected** after Pitwall verifies the login.

Press **Check sign-in** to refresh the status, for example after installing `gh`.

An agent on the worker computer can do the same without the dashboard. Run:

```sh
gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key
gh auth setup-git --hostname github.com
```

The first command prints a one-time code. Give it to the owner, who enters it at github.com/login/device. Never ask for, copy or print the resulting token. The login stays with `gh` on that computer. See [GitHub access](../SECURITY.md#github-access) for what it allows.

## Make Pitwall discoverable to other bots

The skill created by `init` describes the connector default and includes a local CLI reference. It is not registered in a bot platform's account-level shared library. A new bot does not learn about Pitwall just because another bot completed setup. Loadout configures hired workers; it does not distribute this hiring skill to bots.

For platforms with account-level shared skills, add [the portable Pitwall skill](../skills/pitwall/SKILL.md) through that platform's supported library tools. Store it outside the worker computer, in the library available to the intended bots. Do not replace it with a pointer to one computer's local file: a bot on another computer cannot read that path. Pitwall does not currently register skills with Grok or promise that Grok loads them for every bot.

Keep a separate, non-secret installation note alongside the shared skill using the platform's supported shared context:

- The intended dashboard URL and worker computer label.
- For each local installation, the computer it belongs to, CLI location or install prefix, confirmed `PITWALL_HOME`, and returned local skill path.
- The approved connector name as the default way to start jobs, with its dashboard and selected computer. Connector availability and permissions must be checked per bot.
- Owner-approved machine limits, such as a temporary one-job limit on a computer with little free memory.

Do not include tokens, session cookies, pairing data, recovery keys or private sign-in links. Paths identify an installation only on its named computer. Bots sharing one installation keep its existing state and pairing and use distinct, stable agent IDs. Bots on another computer need an approved remote connector or their own authorized setup. Do not rerun `init` just to introduce another bot to an existing installation.

Verify discovery with a newly created bot, not the bot that installed Pitwall. Ask: “Without installing anything or starting a job, find our Pitwall instructions and identify the dashboard, worker computer and access method available to you. Report anything missing.” Check that it finds the shared skill, uses the intended installation and does not assume access from another bot's memory. Record the result before calling shared discovery complete. Exact Grok library controls and propagation to new bots still need to be verified in the owner's account.

## Updates

Run the dashboard installer against the same recognized Worker. It keeps the Owner namespace and all secret bindings. Update the CLI package through npm and restart the daemon to load the new code. Do not run two versions against the same state directory. Existing jobs and configuration are not deleted by the installer.

## Verification

The live checks passed with a fresh container, one-call connector installation and an update that preserved data. The owner explicitly chose a new Worker in the existing account instead of a clean account. The owner approved the final install wording before release. See [the evidence](reviews/p15/README.md). Local and simulated checks alone do not establish that acceptance result. See [RELEASING.md](RELEASING.md).

## Revoke a computer’s key

In **Settings → Worker computers**, find the computer, choose **Revoke key** and confirm. This disconnects the computer, clears pending commands and removes its connector access. Running jobs may continue.
The revoked computer’s job history stays listed under that computer.

To reconnect, run `pitwall pair <dashboard-url>` on the computer with the same Pitwall home. Approve the new code under **Worker computers**. Connect each agent again.

## Owner device access

This flow requires dashboard 0.2.0 or later. Dashboard 0.1.0 does not include Devices, code-based owner sign-in or the recovery page below.

The installing agent gives the owner the first private, one-use link. It expires after five minutes. After first sign-in, the installation key cannot create another owner link. The hiring agent keeps computer credentials only and does not need the owner recovery key.

For app installation, device sign-in, and push alerts, see [Put Pitwall on your phone](GETTING_STARTED.md#put-pitwall-on-your-phone).

For another browser, open Settings → Devices on a signed-in device and create a private link or scan its QR code. Links work once and expire after five minutes. Never post one publicly.

Use the app at least every 30 days. Opening it from a notification counts. Pitwall warns three days before idle expiry and two weeks before its hard deadline. Renew before that deadline with approval from another signed-in device. Each period is at most 180 days, with exact deadlines staggered so same-day setups do not all expire together.

If every device is signed out, open /recover. It generates a new random key in your browser. Copy it. In the Cloudflare dashboard, choose Workers & Pages → your Worker → Settings → Runtime variables and secrets. Edit PITWALL_ADMIN_KEY, choose Rotate, paste the new key and choose Deploy. Saving a version without deploying is insufficient. These labels were checked against the live dashboard on 2026-12-05. Return to /recover and choose I deployed this key. Recovery signs out every owner device and creates one five-minute link. The key is consumed. If the link expires, generate and deploy another new key. Keep the recovery page open while working in Cloudflare. Do not paste the key into an agent chat.

When upgrading an older dashboard, existing push subscriptions cannot be safely attributed to sessions. Re-enable notifications on each device after the upgrade. Devices shows this prompt. Existing paired computers, connector grants and running jobs are preserved.


## Claude Code permissions

Open **Loadout**, select the computer and find **Defaults for new jobs → Permissions → Claude Code**. To skip checks, select **Change**, choose **Bypass permissions** for Claude Code, then **Save and apply**.

New jobs default to **Read only** (`dontAsk`). An unsaved Loadout (revision 0) or missing permission uses this default. Saved choices persist, including bypass saved under the old default. Resumed jobs keep their pinned mode.

## Update Claude Code and Codex

Open **Loadout** on the dashboard and select the worker computer. The **Tool updates** card shows each tool with an update. Select **Update** when Pitwall can update that installation. The card shows how many jobs the update waits for, then the result. When Pitwall cannot update an installation itself, such as a Homebrew install, open **Update manually** to copy the command. The daemon refreshes the model list after the update.

To let Pitwall update writable npm installs between jobs, open **Settings**, choose **Tool updates**, and turn on **Update automatically**. The switch starts off for each computer. Claude Code’s native updater keeps its own release channel and schedule.

Use the tools’ built-in sign-in flows on the worker computer. The daemon does not inherit `CLAUDE_CODE_OAUTH_TOKEN`.
