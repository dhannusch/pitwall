# Material review: Frost and Night

The whole dashboard now uses the material the owner approved on 2026-12-03. Frost is the light theme and Night is the dark theme. Layouts and behavior are unchanged, except that a dark icon rail replaces the top header.

## What changed

- One stylesheet, `dashboard/src/ui/material/style.ts`, holds the tokens and shared components. Every page uses it: the floor, the job page, notification settings, pairing, sign-in and message pages.
- One page shell, `dashboard/src/ui/material/shell.ts`, builds every HTML document, its security headers and the theme switch.
- Frost and Night come from the same tokens. With no saved choice, the page follows `prefers-color-scheme`. The rail's theme button saves a choice, which applies before first paint on every page.
- Desktop shows the rail at the left. Under 641 pixels it becomes a bottom bar with five 44-pixel targets.
- Job states map to status lights through one table in `dashboard/src/ui/floor/model.ts`. The floor and the job page share one badge.
- Plan meters show light numerals and a 24-cell meter in a well. Pending jobs use diagonal hatching.
- Geist, Geist Mono and Sora are served from `/fonts/` with a one-year cache. No page calls a font service. Sources and licenses are in `dashboard/src/ui/floor/assets/README.md`.

One token differs from the approved palette. Frost's muted grey is `#505C6D` instead of `#5B6778`, because `#5B6778` measured 3.96:1 on a chip in a well and 4.19:1 on the ground. Links use the palette's accent ink, `#2441B8` in Frost and `#C4D2FF` in Night, because the pending blue is 4.06:1 on the Frost frame. Status colors appear only as lights, never as text.

## Contrast

`node docs/reviews/material/contrast.mjs` prints every text color on every surface. Lowest values:

| Text | Frost | Night |
| --- | --- | --- |
| Body | 11.76 | 11.10 |
| Muted | 4.68 (chip on well) | 4.99 (chip on raised tile) |
| Link | 5.73 | 8.72 |

## Checks

Run locally with sample data and nothing deployed: `node dashboard/scripts/sample-review.ts`. It starts the real Worker in `wrangler dev`, pairs one live computer that streams jobs, a thread and a transcript, and pairs a second computer that stays offline. It prints a one-time sign-in link.

Checked in Chromium at 1440 and 390 pixels, in Frost and Night:

- Sign-in link page, sign-in through the real form, and the signed-out page.
- Floor: connected and offline computers, filters, a needs-input job, a hatched starting job, recent results, the phone detail view.
- Job page: activity replay, thread, the stop button, and a transcript opened and streamed to the end.
- Notification settings and pairing.
- No horizontal overflow on any of the 30 page captures (scroll width minus client width was 0).
- Every link, button and select on the phone layouts is at least 44 by 44 pixels. Each toggle sits inside a full-width label row.
- Keyboard focus shows a 2-pixel ring, distinct from the selected row (see `focus-row-desktop-frost.jpg`).
- With reduced motion, the working light stops pulsing and transitions are off.
- The theme switch saves and carries across pages. All three fonts load. No console errors or CSP violations.

## Screenshots

| Page | Desktop | Phone |
| --- | --- | --- |
| Floor | [Frost](floor-desktop-frost.jpg), [Night](floor-desktop-night.jpg) | [Frost](floor-phone-frost.jpg), [Night](floor-phone-night.jpg) |
| Floor jobs and detail | [Offline, Frost](floor-offline-desktop-frost.jpg), [Offline, Night](floor-offline-desktop-night.jpg) | [Jobs, Frost](floor-jobs-phone-frost.jpg), [Jobs, Night](floor-jobs-phone-night.jpg), [Detail, Frost](floor-detail-phone-frost.jpg), [Detail, Night](floor-detail-phone-night.jpg) |
| Job | [Frost](job-desktop-frost.jpg), [Night](job-desktop-night.jpg) | [Frost](job-phone-frost.jpg), [Night](job-phone-night.jpg), [Transcript, Frost](job-transcript-phone-frost.jpg), [Transcript, Night](job-transcript-phone-night.jpg) |
| Notifications | [Frost](notifications-desktop-frost.jpg), [Night](notifications-desktop-night.jpg) | [Frost](notifications-phone-frost.jpg), [Night](notifications-phone-night.jpg) |
| Pairing | [Frost](pair-desktop-frost.jpg), [Night](pair-desktop-night.jpg) | [Frost](pair-phone-frost.jpg), [Night](pair-phone-night.jpg) |
| Sign-in | [Link, Frost](sign-in-link-desktop-frost.jpg), [Frost](sign-in-desktop-frost.jpg), [Night](sign-in-desktop-night.jpg) | [Frost](sign-in-phone-frost.jpg), [Night](sign-in-phone-night.jpg) |

Desktop job, notification and floor-offline captures are full pages. Phone captures show the viewport, so the bottom bar sits where it does on a phone.

## Not checked

- Safari and a real iPhone Home Screen app. The bottom bar uses `env(safe-area-inset-bottom)`, which only matters if the page ever sets `viewport-fit=cover`.
- Windows high-contrast mode.
