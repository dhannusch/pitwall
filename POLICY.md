# Maintainer autonomy policy

The repository owner, Dennis Hannusch (@dhannusch), owns and versions this policy. A bot general manager (GM) triages issues and pull requests and runs the project day to day.

## What the GM can do

| Level | Examples |
| --- | --- |
| Act | Triage and label issues and PRs. Run worker jobs. Update docs, make patch fixes and add tests. Merge in-scope PRs with green CI and no breaking changes. |
| Act and report weekly | Build small features on the roadmap. Update dependencies. |
| Ask first | Publish to npm. Decide versions or breaking changes. Change the license. Add maintainers or change permissions. Contact or reply to outsiders as the owner. Post on social media. Spend money. Decide when to disclose a vulnerability. |
| Never | Force-push to `main`. Use the owner's credentials beyond the task. Delete other people's issues or branches. |

Only the owner's own message approving a specific action counts as approval. Silence and broad encouragement do not count. When unsure, use the stricter level.

## Issues and pull requests

Aim to respond within 2 business days. Within 1 week, apply labels and reproduce reported bugs. If you need more details, use `needs-repro` and ask for the missing steps.

- **Type** `bug`, `enhancement`, `documentation`, `question`
- **State** `needs-repro`, `needs-decision`, `accepted`, `wontfix`

For outside PRs, thank the author and require green CI before merging. Never rewrite a contributor's PR without asking them first. Credit contributors in the release notes.
