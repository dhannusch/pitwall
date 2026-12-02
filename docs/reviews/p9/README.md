# P9 review: floor and meters

The signed-in homepage implements the owner-selected E design, with the approved charcoal header, Sora wordmark and Twin Turn logo. It uses real workers and jobs.

Open [the local implementation](http://127.0.0.1:4174/). The latest two scratch jobs have finished. Their results and actual usage readings remain visible.

## Behavior

- One row per job, with an explicit active-job count and a separate shared plan-capacity strip. A computer picker switches paired machines. Tool and needs-input filters narrow the list. Each tracked job launches a separate installed CLI instance; the layout does not limit concurrency.
- Official tool logos from the vendors' published extensions. Source links and unmodified PNGs are in `dashboard/src/ui/floor/assets/`. Pitwall identity source and font license are bundled locally.
- Task, hiring agent, current activity, state and observed elapsed time.
- Offline computers show last known activity. Failed refreshes retain the page and show a connection notice.
- Codex shows reported percentages and reset times. Claude shows reported status and reset times. Missing readings stay unknown.
- Light and dark themes persist in the browser. Phone layouts show plan capacity above the queue, then open selected job details with an All jobs return control. Selection, filters, computer and focus survive live refreshes.
- Worker text is escaped. Owner data and refreshes require a session. Pages are not cached.

Elapsed time starts at the first recorded activity. The current job protocol has no start timestamp. Completed cards show their recorded activity span. Job replay, transcript streaming and stop belong to P10.

Small changes outside the UI connect the homepage and the activity projection. An optional protocol status carries Claude's existing rate-limit reading. The owner pages use a same-origin referrer policy so real browser forms supply the Origin that sign-in and sign-out require.

## Checks

- `npm run typecheck` passed on macOS, Node 24.4.1.
- `npm test` passed: 256 tests. These include concurrent jobs, duplicate ids across computers, offline elapsed time, unknown readings, Claude percentage suppression, escaped text, authentication and real daemon-link rendering.
- `dashboard/scripts/floor-live.ts` passed 5/5 in Linux, Node 24.23.0, using the installed unmodified Claude Code and Codex CLIs. The redesigned floor was checked again with both jobs working together. Both emitted three distinct tool actions and settled as completed. Codex reported percentages. Claude reported a weekly warning and reset time without a percentage. Claude did not report a 5-hour reading in this run, so that window remained unknown.
- Browser review: both jobs working and then completed, real sign-in, theme persistence, no horizontal overflow at 390 or 1440 pixels.

To repeat, start a local authenticated dashboard, then set `PITWALL_REVIEW_URL` and `PITWALL_REVIEW_ADMIN` and run `node dashboard/scripts/floor-live.ts` beside the logged-in CLIs. `--keep` leaves the link connected for browser review. Use an isolated dashboard because the completed test jobs stay in its history.

## Selected-design verification

All 256 tests pass: protocol 24, daemon 214 and dashboard 18. The full run exposed an old-layout expectation in the escaping test. It was updated to check active activity and completed-result escaping, and the dashboard suite was rerun successfully. Typecheck passed again.

The selected design passed the 5/5 live checks again. Browser review covered desktop and phone in both themes, computer switching, tool filtering and empty messages, recent-job inspection, phone return navigation, persisted view state through polling, loaded images and no horizontal page overflow at 1440 and 390 pixels. Current evidence: `/tmp/pitwall-p9-selected-live.log`; the isolated link remains connected from `/tmp/pw-floor-14dFPP`.

The working version omits the prototype stop and full replay controls. Those remain P10 work as planned. The inspector shows the latest stored activity or result.

## Screenshots

Selected E implementation: [desktop light](selected-desktop-light.jpg), [active desktop light](selected-active-desktop-light.jpg), [active desktop dark](selected-active-desktop-dark.jpg), [phone light](selected-phone-light.jpg), [phone dark](selected-phone-dark.jpg), [phone detail](selected-phone-detail.jpg).

The earlier captures below are historical.

These show the completed real jobs. Active work was also observed during the live check.

| Desktop | Phone |
| --- | --- |
| [Dark](desktop-dark.jpg) | [Dark](phone-dark.jpg) |
| [Light](desktop-light.jpg) | [Light](phone-light.jpg) |

P9 remains on `codex/p9-floor`, awaiting the owner review required by PLAN.md. There is no remote, so CI is still owed. Nothing is pushed or deployed.

## Inline command formatting

Paired backticks render as monospace code with a subtle background in task rows, job details, latest activity and results. Code and surrounding prose remain escaped. Truncating a row closes its code markup before the ellipsis. No raw HTML or general Markdown renderer was introduced.

Typecheck and all 20 dashboard tests pass, including escaped code, truncation and integration coverage. The unchanged protocol and daemon suites previously passed 24 and 214 tests. Browser checks covered desktop light and phone dark, with no horizontal overflow at actual CSS widths 1309 and 354 pixels. See [desktop](inline-code-desktop.jpg) and [phone](inline-code-phone.jpg). No worker rerun was needed for this text-formatting change.
