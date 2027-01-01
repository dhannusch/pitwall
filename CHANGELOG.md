# Changelog

## Unreleased

### Changed

- Drop remote MCP command text from the dashboard once the computer returns a result. Retries still return the saved result.
- Publish from checked-in release scripts and verify package digests.
- Update `ws` in the dashboard development tools to 8.23.4.
- Apply log masking in one place for everything the daemon logs, and mask credentials inside URLs.
- Extend masking to basic authorization headers and to assignments such as `DB_PASSWORD=` and `access_token:`.

## [0.2.4](https://github.com/dhannusch/pitwall/releases/tag/v0.2.4) - 2026-12-18

### Added

- Let owners revoke a computer’s key in Settings and pair it again with a new key.
- Let owners create single-use invites and cancel pending requests on the Pair page.
- Detect stalled workers and try to resume the same job with pending messages. Show how long a worker has been silent in job status.

### Changed

- Keep sign-in link secrets out of URL paths. Request a new link if you have an older one.
- Rate-limit public pairing requests and reserve slots for invites.
- Update dependencies, including a security fix in `ws`.

### Fixed

- Check for progress when you steer a silent worker so a new message doesn’t hide a stall.
- Reconnect the dashboard link faster after the computer wakes from sleep.
- Offer the MCP job card only for job tools so other results no longer open empty cards.

## [0.2.3](https://github.com/dhannusch/pitwall/releases/tag/v0.2.3) - 2026-12-13

### Changed

- Behavior change. Claude Code now checks permissions by default (**Read only**). Choose **Bypass permissions** in Loadout to skip checks for new jobs on that computer. Saved choices and pinned jobs keep their modes.
- Limit connector job access to the hiring agent and connection. Stored requests and cached results expire after seven days.
- Update dependencies and CI workflows.

### Fixed

- Harden pairing transport and improve secret masking.
- Keep completed Codex jobs idle when a command exits after its turn ends.
- Match the MCP job card to the host theme so it stays readable in dark mode.

## [0.2.2](https://github.com/dhannusch/pitwall/releases/tag/v0.2.2) - 2026-12-13

### Added

- Sign in to the GitHub CLI on the worker computer from the GitHub card in **Tool sign-in**. Check the connection with `pitwall usage`.
- Jobs on branches now include publishing instructions. Run `pitwall pr` or select **Open PR** on a finished job to push its branch and open a pull request. Workers can also open pull requests. Pitwall never merges them.
- Preview cleanup of finished jobs with `pitwall prune`. Add `--yes` to remove eligible Git worktrees and keep the job history.
- The setup guide covers [GitHub sign-in and publishing](docs/INSTALLATION.md#connect-github) and includes a [portable hiring skill](skills/pitwall/SKILL.md) for [shared agent libraries](docs/INSTALLATION.md#make-pitwall-discoverable-to-other-bots).
- **Plan capacity** shows the percentage of your five-hour or weekly limit used when Claude Code reports it.
- Give a job a title with `title` on `pitwall_run` or `pitwall run --title`. Pitwall can generate missing titles in the background. Set `generateTitles: false` in `config.json` to turn this off.
- The [phone setup guide](docs/GETTING_STARTED.md#put-pitwall-on-your-phone) shows how to add Pitwall to your Home Screen and enable notifications.
- The README includes new phone and desktop screenshots. Run `npm run screenshots` to recreate them locally with sample jobs.

### Changed

- Codex workers in the `workspace-write` sandbox can access the network and write to the Git paths needed to push branches.
- The dashboard shows live connection status, keeps timers ticking and refreshes when your device wakes up.
- The redesigned **Tool updates** card shows available versions and includes an **Update** button.
- Job lists show one-line titles. The job page keeps the full prompt collapsed until you select **Show full prompt**.

### Fixed

- **Tool sign-in** shows **Connected** only while the login check reports a valid login.
- Sessions started outside Pitwall go **Idle** after 15 minutes without activity. Select **Dismiss** or run `pitwall stop` to hide a session without stopping it.
- Claude Code and Codex updates work with npm 11. If an update fails, **Loadout** shows a short explanation.

### Security

- Pitwall filters inherited environment variables by name and checks their values for embedded secrets. Use `PITWALL_WORKER_ENV_ALLOW` to [allow specific variables through both checks](SECURITY.md).

### Upgrade notes

Update the dashboard and daemon together to use **Open PR**. The dashboard enables the button when the daemon announces `job-publish`. Older versions of either component still work with the newer counterpart. See [compatibility notes](docs/DESIGN.md#what-the-owner-sees).

Update both components to dismiss external sessions and see Claude Code usage percentages. Older daemons and dashboards ignore custom and generated job titles.

## [0.2.1](https://github.com/dhannusch/pitwall/releases/tag/v0.2.1) - 2026-12-05

### Added

- Sign in to Claude Code from **Tool sign-in**. Approve on Claude’s website and paste the one-time code back into Pitwall. This requires Claude Code 2.1.332 or later and a matching dashboard and daemon.

### Fixed

- Tapping a job notification wakes the app and opens the corresponding job.

## [0.2.0](https://github.com/dhannusch/pitwall/releases/tag/v0.2.0) - 2026-12-05

### Added

- The dashboard supports [approved device sign-in](docs/INSTALLATION.md#owner-device-access), session renewal and account recovery through Cloudflare.

### Upgrade notes

When upgrading from 0.1.0, re-enable notifications on each device.

## [0.1.0](https://github.com/dhannusch/pitwall/releases/tag/v0.1.0) - 2026-12-05

### Added

- Run Claude Code and Codex jobs in parallel, answer questions and review results in the self-hosted dashboard.
- Share instructions, skills, MCP servers and defaults through Loadout.
- Pair a computer with `pitwall init` and connect an agent through the local CLI or remote MCP.
