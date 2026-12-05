# Working on Pitwall

Pitwall lets a personal agent, such as a Grok Bot, hire its owner's logged-in Claude Code and Codex CLIs as workers, and shows the owner what they do on a Cloudflare dashboard.

Read these before changing anything:

1. [docs/DESIGN.md](docs/DESIGN.md) is the spec.
2. [docs/PLAN.md](docs/PLAN.md) is the v0 build plan, PRs P1 to P16 in landing order.
3. [docs/HANDOFF.md](docs/HANDOFF.md) is the current state: what has landed, what is in flight, and what to do next.

## Rules

- Agree on design with the owner before building something new. Build PRs in the order PLAN.md gives.
- One PR is one change with its own checks. Do not start the next until the current one passes `npm run typecheck`, `npm test`, and the live check PLAN.md names for it.
- PRs marked "Review by owner" in PLAN.md wait for the owner's yes before they land on `main`.
- Workers drive the installed, unmodified `claude` and `codex` binaries. Never use the Claude Agent SDK, and never read, store or log a login token.
- Parse external data at the boundary with the `protocol/` schemas. Model state as tables and state machines, not scattered conditionals. Keep every write idempotent.
- Commit messages are `type(scope): subject` with a body that says why. The commit author is the GitHub no-reply address already in the repo's git config. Never mention tools that inspired the look of the UI in the repo or in commits.
- Do not push, deploy or publish without the owner's yes. The public remote is `https://github.com/dhannusch/pitwall`.
- Write prose in short, plain sentences. No em dashes.

## Commands

```bash
npm ci
npm run typecheck
npm test
```

Node 22.18 or later. The daemon runs TypeScript directly through Node's type stripping. Live check scripts are in `daemon/scripts/` and `dashboard/scripts/`. They use the CLIs logged in on this machine, so keep their tasks tiny.

## Installing Pitwall for an owner

Follow [docs/INSTALLATION.md](docs/INSTALLATION.md). Install the latest published `@dhannusch/pitwall`; its matching dashboard assets are in GitHub Releases. Confirm the Cloudflare account, keep the admin key in private settings, and use the unmodified tools' own login flows. The owner approves pairing. Have the hiring agent read the skill path returned by `pitwall init`. Do not grant project folders without approval. See [docs/RELEASING.md](docs/RELEASING.md) before publishing anything.
