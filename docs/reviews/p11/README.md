# P11 review: notifications and Home Screen app

Status: implemented locally on `codex/p11-push`. The real iPhone delivery check and owner review are still required. Do not merge P11 or start P12 yet.

Open [notification settings](http://127.0.0.1:4174/notifications). The floor and job-page headers have a notification bell. Phone navigation keeps pairing and sign-out accessible with labeled icons. The neutral charcoal theme requested by the owner is shared across every page.

## What sends

Each device opts in through its own permission prompt. A switch controls each category:

| Event | Title | Body |
| --- | --- | --- |
| A job transitions to completed | Job completed | A job finished on the named computer. |
| A job transitions to failed | Job failed | A job needs attention on the named computer. |
| A worker login changes to expired | Worker sign-in expired | The named tool needs sign-in on its computer. |
| Known fresh usage crosses above 80% | Plan usage above 80% | The named tool and usage window passed 80% on its computer. |

The payload excludes task text, filesystem paths, results and transcripts. Job notifications link to the specific computer and job. Login and usage notifications open the floor. Canceled jobs do not notify. Unknown usage stays unknown, and Claude percentages are not invented. Exactly 80% does not trigger the threshold alert. A reset window or a later crossing may trigger a new alert.

State lives in tables for subscriptions, signal baselines, pending deliveries and the signing key. Signal updates and queue inserts share the incoming event transaction. A reconnect or repeated reading does not repeat an alert. Enabling a device does not backfill history. Turning a category off removes its queued deliveries. A stop-and-resume cycle may produce a new completion alert when work completes again.

## Delivery and privacy

The Worker uses native Web Crypto for RFC 8291 encryption and RFC 8292 VAPID authentication. Browser push services receive encrypted payloads. The application signing key is stored in the owner's Durable Object; the API returns only its public key. Browser subscription points are checked on the curve, and endpoints are limited to the supported HTTPS browser push services. Registration and preferences require an owner session and same-origin POST.

Pending sends use Durable Object alarms and bounded retry with backoff. Expired subscriptions are removed on 404 or 410. Temporary errors retry up to eight attempts within the one-hour delivery lifetime. The client uses a stable notification tag to collapse repeat deliveries while a notification is present. The browser/provider can delay or suppress delivery; the UI does not claim receipt merely because a test was queued.

The manifest includes the approved original mark and Home Screen icons. The service worker has no fetch handler or application cache. It never caches authenticated pages, job data or transcripts. Clicking a notification can open only the same origin.

## Checks completed

- Typecheck passed.
- The complete test suite passed, 273 tests: protocol 25, daemon 216, dashboard 32.
- The RFC 8291 published example produced the exact expected encrypted body. VAPID signatures verified and were bound to the target service origin.
- State tests covered all four events, persistence across restart, duplicate readings, fresh/reset windows, unknown Claude percentages, no history backfill, preference changes, retry, success and subscription expiry.
- API tests ran the actual Worker and Durable Object: private settings and keys require sign-in, registration requires same origin, the public key is the only returned key, and subscription add/remove works.
- The Home Screen assets and client/service-worker scripts passed syntax and asset checks.
- Browser review covered 1440-pixel desktop and 390-pixel phone settings in both themes, checkbox interaction, the disabled save state before opt-in, compact header navigation, and no horizontal overflow.
- A deployment dry run passed without publishing. Bundle size: 996.66 KiB, 220.57 KiB gzip.

Screenshots: [desktop dark](desktop-dark.jpg), [desktop light](desktop-light.jpg), [phone dark](phone-dark.jpg), [phone light](phone-light.jpg), [phone header](phone-navigation.jpg), [charcoal floor](floor-dark.jpg).

## Required phone check

The owner chose iPhone with Safari. Add a real HTTPS installation to the Home Screen, open it from there, then enable notifications through the button. Send a test notification, then run `dashboard/scripts/push-live.ts` against the review installation. It publishes synthetic completion, failure, expired-login and high-usage states through the real authenticated daemon link. It does not change a real worker login or run a CLI job. Confirm all four arrive on the iPhone and each click opens the expected page. This helper reports triggered events, not claimed receipt.

Cloudflare sign-in is expired. No public address or deployment is authorized yet. An isolated review deployment named `pitwall-review-5c5d05` is prepared in `/tmp/pitwall-p11-review-config.json`; its dry-run bundle is in `/tmp/pitwall-p11-bundle`. Once the owner approves publication, refresh Cloudflare login, confirm the account, deploy that isolated review Worker, and set a fresh admin secret without logging it. Do not reuse or overwrite an existing installation. The phone review needs a fresh sign-in link for that installation. No local review database or transcript history should be imported.

P11 remains unmerged until the required phone check and owner review pass. Nothing was pushed, deployed or published. CI is still owed once there is a remote.

## Primary references

- [WebKit: Home Screen Web Push on iPhone](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
- [RFC 8291: message encryption and published test vector](https://www.rfc-editor.org/rfc/rfc8291.html)
- [RFC 8292: application server authentication](https://www.rfc-editor.org/rfc/rfc8292.html)
- [Cloudflare Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)
- [Durable Object alarms](https://developers.cloudflare.com/durable-objects/api/alarms/)
