# Contributing to Pitwall

Thanks for helping improve Pitwall. It is a pre-release project. Discuss substantial product or architecture changes before implementing them, and follow the milestone order in [docs/PLAN.md](docs/PLAN.md).

See the [maintainer autonomy policy](POLICY.md) for review targets and who can approve changes.

## Inside the repository

| Path | Purpose |
| --- | --- |
| [daemon/](daemon/) | Local CLI, worker drivers, job state, replay and dashboard link |
| [dashboard/](dashboard/) | Cloudflare Worker, Durable Object, owner UI and remote MCP |
| [protocol/](protocol/) | Boundary schemas shared by daemon and dashboard |
| [docs/DESIGN.md](docs/DESIGN.md) | Product and architecture specification |
| [docs/PLAN.md](docs/PLAN.md) | Build milestones and live acceptance checks |

## Local development

Use Node 22.18 or later. CI checks Node 22 and 24. `.nvmrc` selects Node 24 for nvm users.

```sh
npm ci
npm run typecheck
npm test
npm run check:docs
```

Read [AGENTS.md](AGENTS.md), [docs/DESIGN.md](docs/DESIGN.md) and [docs/HANDOFF.md](docs/HANDOFF.md) before changing code. The handoff records development history and current gaps; it is not installation documentation.

Standard tests use fake workers and local fixtures. They do not require Claude Code, Codex, a paid account or production credentials. Live checks in `daemon/scripts/` and `dashboard/scripts/` can run real CLIs or create Cloudflare resources. Run them only in an environment you control, keep tasks tiny, and follow the check named in the plan. Never publish or deploy someone else's environment without permission.

For a UI preview with sample data:

```sh
node dashboard/scripts/sample-review.ts
```

## Changes that are easy to review

- Keep one pull request to one change. Explain the problem and resulting behavior.
- Parse external data with the schemas in `protocol/`. Use explicit state transitions and idempotent writes.
- Test failures, retries, reconnects and restarts where they affect the change.
- Drive the installed, unmodified CLIs. Do not replace them with an agent SDK or inspect their login tokens.
- Keep secrets and personal data out of fixtures, logs and screenshots. Use fictional examples. Never ignore an entire file to silence a secret scan.
- Add screenshots for visible UI changes and name the checks you ran.
- Write short, plain prose. Use conventional commits such as `fix(daemon): preserve a pending answer`, with a body explaining why.

The maintainer may request product review or live checks before merging. New features should match the agreed design. Installer and release work still requires owner review.

## Community expectations

Be respectful and specific. Critique the work, welcome newcomers, and do not harass people or disclose their private information. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

By submitting a contribution, you agree to license your original contribution under the project's [MIT license](LICENSE). Identify any third-party material and include its required notices.
