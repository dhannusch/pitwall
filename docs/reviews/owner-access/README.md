# Owner access review

Local implementation on `codex/owner-device-access`, based on main `e7e9655`. Design approved on 2026-12-05, including renewal and expiry reminders. The owner approved the isolated review deployment at https://pitwall-access-review.dhannusch.workers.dev. Production was not changed. Source delivery is tracked in [PR #9](https://github.com/dhannusch/pitwall/pull/9). The owner explicitly approved its push and merge after protected checks pass. A new publication is not authorized.

## Implemented

- Bootstrap key retirement, including existing-install migration.
- Five-minute owner links, QR access and code approval for Home Screen apps.
- Thirty-day idle sessions, hard deadlines within 180 days, distinct dates for same-day devices, and renewal approved by another live device.
- Durable warnings fourteen days before hard expiry and three days before idle expiry. Foreground use refreshes idle time. Push delivery and polling do not.
- Devices in the Frost/Night shell, neutral notices, individual revocation and sign out everywhere.
- Browser-generated recovery keys. Each freshly deployed Cloudflare key issues one link and revokes owner sessions and pending sign-ins. Bound retries return the same unspent link.
- New-device alerts and session-owned push subscriptions. Migrated devices must re-enable notifications because old subscriptions had no session association.
- Last-device-only recovery warning at sign-out. Expired pages show a device-code action only in the Home Screen app.

## Validation

Node 24.4.1: typecheck, 472 standard tests (protocol 57, daemon 325, dashboard 90), documentation links, release build and seven release checks pass. New state-machine coverage includes concurrent redemption, claim proof, denial, consumed keys, migration, rolling idle deadlines, hard renewal, warning deduplication and expiry cleanup. Runtime HTTP checks use real workerd. Release checks use a temporary npm cache and local networking.

The local browser check exercised a real one-use sign-in, Devices navigation, QR/link creation and renewal-code creation. Frost and Night desktop views and the phone layout were inspected. The button correction was verified using computed styles: flex centering with matching 10px top and bottom padding on links and buttons. Screenshots use isolated fictional device data and show no live sign-in link or recovery key.

The live Cloudflare dashboard was inspected read-only. Settings labels are Runtime variables and secrets, Edit, Rotate and Deploy. No production secret was changed. The browser's referrer policy is strict-origin: it strips credential paths while preserving same-origin form POST verification.

## Real iPhone acceptance

The owner confirmed all three security notifications arrived and tapped the idle-expiry alert. Server data showed the idle deadline refreshed while the hard deadline stayed unchanged. Renewal from the iPhone, approved on the laptop, completed with a new staggered 179-day hard period. Recovery was performed by the owner using a browser-generated key and Cloudflare Rotate/Deploy. Server data showed one newly created laptop session, two consumed key fingerprints, a redeemed recovery link and zero retained push subscriptions. No worker login token or new owner recovery key was read.

The owner found the return-from-Cloudflare and completion steps confusing. The follow-up uses a direct Finish recovery and sign in form and an explicit Recovery complete message on Devices. The owner also selected Jobs, Loadout and Settings as the primary navigation. Phone tap targets measured about 105 × 56 CSS pixels in the responsive browser check. The owner approved the final layout, with icon-only Theme and Sign out utilities on desktop. Tooltips and accessible names remain.

## Still required before landing

The real iPhone checks above passed. The owner still needs to review the final three-item navigation and recovery copy. Verify the migration’s re-enable-notifications prompt before a production upgrade. Public protection and final review deployment checks are recorded in public-deployment.json and nav-update.json. Production remains on 0.1.0. The local build still uses the current version identifier for verification only; do not publish it over 0.1.0. Choose the next version through the reviewed release process.

Run `node dashboard/scripts/access-review.ts` for another isolated local review. It writes its short-lived sign-in URL to `/tmp/pitwall-access-review-private.json`, mode 0600. Never commit that file. Source edits refresh the local Worker.

The desktop sidebar retains appearance and sign-out at the owner’s request. Mobile hides those utilities and keeps three labeled tabs. The gear uses Heroicons cog-6-tooth with its MIT license bundled. settings-phone-clean.jpg is a verified 390×844 capture from the actual rendered page, with no clipped navigation.
