# P9 review: floor and meters

The signed-in homepage now shows the Control room floor with real workers and jobs. The plain Pitwall wordmark keeps logo design open.

Open [the local implementation](http://127.0.0.1:4174/). The two scratch jobs have finished. Their results and actual usage readings remain visible.

## Behavior

- One card per tool on each computer, with an explicit active-job count. Concurrent jobs on the same tool remain visible inside its card. Each tracked job launches a separate installed CLI instance; this grouping does not limit concurrency.
- Official tool logos from the vendors' published extensions. Source links and unmodified PNGs are in `dashboard/src/ui/floor/assets/`. Pitwall logo design remains deferred.
- Task, hiring agent, current activity, state and observed elapsed time.
- Offline computers show last known activity. Failed refreshes retain the page and show a connection notice.
- Codex shows reported percentages and reset times. Claude shows reported status and reset times. Missing readings stay unknown.
- Light and dark themes persist in the browser. Phone layouts stack workers, meters, activity and recent jobs.
- Worker text is escaped. Owner data and refreshes require a session. Pages are not cached.

Elapsed time starts at the first recorded activity. The current job protocol has no start timestamp. Completed cards show their recorded activity span. Job replay, transcript streaming and stop belong to P10.

Small changes outside the UI connect the homepage and the activity projection. An optional protocol status carries Claude's existing rate-limit reading. The owner pages use a same-origin referrer policy so real browser forms supply the Origin that sign-in and sign-out require.

## Checks

- `npm run typecheck` passed on macOS, Node 24.4.1.
- `npm test` passed: 256 tests. These include concurrent jobs, duplicate ids across computers, offline elapsed time, unknown readings, Claude percentage suppression, escaped text, authentication and real daemon-link rendering.
- `dashboard/scripts/floor-live.ts` passed 5/5 in Linux, Node 24.23.0, using the installed unmodified Claude Code and Codex CLIs. Both jobs were working together, emitted three distinct tool actions each and settled as completed. Codex reported percentages. Claude reported a weekly warning and reset time without a percentage. Claude did not report a 5-hour reading in this run, so that window remained unknown.
- Browser review: both jobs working and then completed, real sign-in, theme persistence, no console errors, no horizontal overflow at 390 or 1440 pixels.

To repeat, start a local authenticated dashboard, then set `PITWALL_REVIEW_URL` and `PITWALL_REVIEW_ADMIN` and run `node dashboard/scripts/floor-live.ts` beside the logged-in CLIs. `--keep` leaves the link connected for browser review. Use an isolated dashboard because the completed test jobs stay in its history.

## Screenshots

These show the completed real jobs. Active work was also observed during the live check.

| Desktop | Phone |
| --- | --- |
| [Dark](desktop-dark.jpg) | [Dark](phone-dark.jpg) |
| [Light](desktop-light.jpg) | [Light](phone-light.jpg) |

P9 remains on `codex/p9-floor`, awaiting the owner review required by PLAN.md. There is no remote, so CI is still owed. Nothing is pushed or deployed.
