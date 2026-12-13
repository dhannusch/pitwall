# Review: live status, Tool updates and the save bar

The owner saw Loadout stay "offline" after the computer had reconnected, a Tool updates card that led with a raw command, and a save bar that covered the page. On the Jobs list, the times did not move and nothing showed whether the page was live.

These captures come from the real Worker in `wrangler dev` with the sample data from `node dashboard/scripts/sample-review.ts`. Nothing was deployed and no coding tool was updated. Headless Chrome took them at 375 px, 430 px and 1440 px in Frost and Night.

## Why Loadout stayed offline

The page fetched fresh state every 2.5 seconds, but it threw the result away while the computer menu had focus. iOS keeps a menu focused after its picker closes, and each re-render focused the menu again. Once the owner opened the menu, which showed "Offline", the page never showed another update. The Jobs list had the same guard. Separately, a page that slept could keep a request open that never settled, and a frozen page can lose its timers. The page also called the computer offline the moment its link dropped, so a two-second daemon restart could be caught as "offline".

## What changed

- One live loop for every page that refreshes (`dashboard/src/ui/material/live.ts`). It refreshes at once on wake, focus, `pageshow`, `resume` and `online`, aborts a request left hanging, and restarts a refresh whose timer was lost. A focused menu holds updates for at most 10 seconds after the owner touched it.
- The Owner object shows a computer as offline only after 15 seconds without its link. Commands still need an open link.
- A header indicator says **Live** and how long ago the page updated, or **Reconnecting…**. Tapping it refreshes. In the Home Screen app, a pull at the top refreshes.
- Job clocks tick every second from the first activity, counted on the server's clock. Active jobs say "active 10s ago". A Working light pulses only while the last activity is under a minute old.
- Tool updates show one row per tool with a primary **Update** button, inline progress, "Waiting for N jobs to finish", and the result. Offline, the button stays and is disabled with the reason. The manual command sits behind **Update manually** with a copy button, only when Pitwall cannot update the tool or the update failed. It names the exact version the daemon would install.
- The save bar appears only when there is something to save or apply.

## Live checks

Run against the sample, with its link dropped by `SIGUSR1`:

| Check | Result |
| --- | --- |
| Link dropped for 4 s | No banner, menu not marked Offline |
| Link dropped for 9 s | No banner |
| Link dropped for 19 s | Banner and "Offline" in the menu |
| 5 s after reconnect | Banner gone, same page without a reload |
| Page frozen for 20 s, then woken | Refreshed at once |
| Browser network off for 7 s | Header says Reconnecting…, then Live when back |
| Update clicked | Waiting for 1 job to finish, Updating…, Updated from 2.1.332 to 2.1.346 |
| Jobs list and job page | Clocks advanced by 2 s over 2 s |

## Captures

| Before | After |
| --- | --- |
| ![](before-updates-375-light.jpg) | ![](after-updates-375-light.jpg) |
| ![](before-updates-375-dark.jpg) | ![](after-updates-375-dark.jpg) |
| ![](before-bottom-375-light.jpg) | ![](after-bottom-375-light.jpg) |
| ![](before-updates-1440-light.jpg) | ![](after-updates-1440-light.jpg) |

Other states: [manual](after-manual-375-light.jpg), [waiting](after-waiting-375-light.jpg), [updating](after-updating-375-light.jpg), [updated](after-updated-375-light.jpg), [offline](after-offline-375-light.jpg), [reconnecting](after-reconnecting-375-light.jpg), [430 Frost](after-updates-430-light.jpg), [430 Night](after-updates-430-dark.jpg), [1440 Night](after-updates-1440-dark.jpg), [bottom at 430 Night](after-bottom-430-dark.jpg), [Jobs 375 Frost](after-jobs-375-light.jpg), [Jobs 375 Night](after-jobs-375-dark.jpg), [Jobs 1440 Night](after-jobs-1440-dark.jpg), [Job page](after-job-375-light.jpg).

The sample still has one item to install, so the save bar shows in these captures. It hides when nothing needs saving.
