# README artwork

Run these commands from the repository root after `npm ci`.

```sh
npx playwright install chromium
npm run screenshots
```

The script starts a temporary dashboard on 127.0.0.1 with a simulated daemon, fictional jobs and a fixed clock. It writes the following PNGs here.

- `jobs-phone.png` shows the job monitor on a phone.
- `job-phone.png` shows a running job.
- `loadout-phone.png` shows Tool updates.
- `jobs-desktop-light.png` and `jobs-desktop-dark.png` show the monitor in Frost and Night.
- `social/pitwall-x.png` frames the phone monitor for a 1600 × 900 social post.

Run `npm run screenshots -- --social` to rebuild just the social image. Use `npm run screenshots -- --out DIR` to preview the full set in another directory.

`pitwall-light.svg` and `pitwall-dark.svg` combine the approved original Twin Turn symbol with the Sora 600 wordmark. Text is outlined, so GitHub does not need to load a font. The source symbol and font, with its OFL license, are in `dashboard/src/ui/floor/assets/`. These are portable exports of the existing identity, not a new logo direction.

Vendor logos visible inside screenshots remain the respective vendors' artwork. See [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md).
