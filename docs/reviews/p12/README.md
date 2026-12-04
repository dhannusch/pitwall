# P12 review: the Loadout page

The Loadout page shows what Claude Code and Codex get on one computer, lets the owner change it, and shows the computer converging. These captures come from the real Worker with sample data. Nothing was deployed and no CLI ran.

## How to run it

Run `node dashboard/scripts/sample-review.ts`. It starts the Worker in `wrangler dev`, pairs Studio Mac and Build box, and prints a one-time sign-in link and the Loadout link. Build box stays offline.

Studio Mac has a saved loadout: six lines of instructions, the `pdf` and `webapp-testing` skills, the `playwright` MCP server, and Opus 4.6 set for Claude Code. A fake daemon in the script answers like the real one. It reports Codex's `AGENTS.md` as edited by hand with one added line, and `webapp-testing` as not installed on Codex. On a save it reports each item as installing, then in sync, about 0.7 s apart. It pins a skill URL after about a second, and refuses a URL that contains `bad`.

## Screenshots

| File | What it shows |
| --- | --- |
| [loadout-desktop-frost.jpg](loadout-desktop-frost.jpg) | The whole page at 1440 px in Frost. The edited `AGENTS.md` shows its diff, and `webapp-testing` is not installed on Codex. |
| [loadout-desktop-night.jpg](loadout-desktop-night.jpg) | The same page in Night. |
| [loadout-phone-frost.jpg](loadout-phone-frost.jpg) | The top of the page at 390 px in Frost. Each row is a card, and each tool cell carries its CC or CX chip. |
| [loadout-phone-night.jpg](loadout-phone-night.jpg) | The same view in Night. |
| [loadout-phone-full-frost.jpg](loadout-phone-full-frost.jpg) | The whole page at 390 px in Frost. |
| [save-pending-desktop-frost.jpg](save-pending-desktop-frost.jpg) | A pinned `release-checks` skill as a hatched row that will install on both tools. Install on save reads 2. |
| [save-installing-desktop-frost.jpg](save-installing-desktop-frost.jpg) | Right after Save and apply. The bar reads Applying 0 of 2, and the new skill shows Installing on both tools. |
| [save-synced-desktop-frost.jpg](save-synced-desktop-frost.jpg) | The same rows once the computer finished. Every cell is In sync, and the bar reads Up to date. |
| [restore-pending-phone-frost.jpg](restore-pending-phone-frost.jpg) | Restore saved text at 390 px. Only the Codex cell will update. |
| [restore-synced-phone-frost.jpg](restore-synced-phone-frost.jpg) | After saving the restore. Both instruction files are in sync and the diff is gone. |
| [keep-pending-desktop-night.jpg](keep-pending-desktop-night.jpg) | Keep for both tools in Night. The instructions grow to 7 lines and both files will update. |
| [keep-synced-desktop-night.jpg](keep-synced-desktop-night.jpg) | After saving the kept text. Both files are in sync. |

Desktop captures of the whole page set the window to the page's height, so the floating bar rests below the grid. Phone captures show the viewport, so the bottom rail and the bar sit where they do on a phone.

## What was checked

All checks ran in Chromium through Playwright against the sample dashboard.

- Horizontal overflow at 1440 px and 390 px in both themes. `document.documentElement.scrollWidth` minus `innerWidth` was 0 in every capture.
- At 390 px, no visible button or menu on the page is smaller than 44 by 44 px.
- The save flow. Add skill opened a URL field. Enter in that field pinned the skill and did not save. The new row read Will install, pinned `32216a1`, and was hatched. After Save and apply, the bar read Applying 0 of 2 and the cells read Installing, then every cell read In sync and the bar read Up to date.
- Keep for both tools. The draft took the edited Codex text, both cells read Will update, and the diff closed. After the save the bar read Applying 0 of 3, then Up to date, and both cells read In sync.
- Restore saved text. Only the Codex cell read Will update. After the save it read Installing, then In sync, and the Edited count dropped to 0.
- A URL with `bad` in it showed the computer's error under the field. The error and the typed URL stayed through the next poll.
- Text typed in the instructions editor, its caret and its focus stayed through a poll. Cmd and Enter finished the editor.
- Enter in the server name field moved focus to the executable field, and Enter there moved it to the arguments. Neither added the server or saved.
- When Keep, Restore or Undo removes the focused button, focus moves to the row's remaining action.
- The offline Build box shows a notice, a disabled Save and apply, and the reason in the bar.
- With reduced motion, the Installing light does not pulse.
- No console errors on the Loadout page.

An MCP server row reads In sync as soon as the computer holds the saved revision, since a server has no files and new jobs get it from then on. A Claude model without effort levels, such as Haiku 4.5, shows an effort of None.

## Live check with the real daemon

`dashboard/scripts/loadout-live.ts` runs the local dashboard and pairs a real daemon to it. With `--container pitwall-p12`, the daemon runs in a fresh container from `scripts/container/Dockerfile` with the login volumes `pitwall-live-claude` and `pitwall-live-codex`. With `--local`, it runs on this Mac with its own `PITWALL_HOME` in a temporary folder. The script then:

1. resolves `brand-guidelines` and `internal-comms` from `anthropics/skills` through the daemon,
2. saves them with the `everything` MCP server (`npx -y @modelcontextprotocol/server-everything@2.4.0`), two lines of instructions that ask every reply to end with `LOADOUT-LIVE-OK`, Haiku for Claude Code and low effort for Codex,
3. waits for every item to read in sync, saves the same loadout again, and compares every path and modification time under the loadout folder,
4. runs one tiny job per tool that names both skills and calls the server's `echo` tool, and checks the job's events and reply,
5. appends a line to the managed `AGENTS.md` and waits for the dashboard page to show it as edited, with the line in the diff.

| Run | Log | Result |
| --- | --- | --- |
| Fresh Linux container, Codex | [live-container-codex.txt](live-container-codex.txt) | All checks pass. Codex read both `SKILL.md` files from the job's pinned skills folder, called `everything.echo`, ran at effort low, and ended with the marker. |
| This Mac, Claude Code | [live-local-claude.txt](live-local-claude.txt) | All checks pass. Claude called `Skill` for `pitwall:brand-guidelines` and `pitwall:internal-comms`, called `mcp__everything__echo`, ran on `claude-haiku-4-5`, and ended with the marker. |

| File | What it shows |
| --- | --- |
| [live-container-drift-frost.jpg](live-container-drift-frost.jpg) | The real page for the container's computer after the hand edit, at 1440 px in Frost. The full-page capture leaves the floating bar mid-page. |
| [live-container-drift-phone-night.jpg](live-container-drift-phone-night.jpg) | The same edit at 390 px in Night. No horizontal overflow. |

Claude Code did not run in the container. Its login in the `pitwall-live-claude` volume answers "OAuth access token has been revoked", in the old `pitwall-live` container too. The owner logs in again with `docker exec -it pitwall-live claude`, then reruns the script with `--workers claude`.

The first container run found two faults, both fixed before the runs above. A second save removed an empty `.staging` folder the first save left, so it changed the loadout folder. And the check missed Codex reading both skills with one shell brace, `{brand-guidelines,internal-comms}/SKILL.md`.

## Not checked

- Safari and the iPhone Home Screen app.
- Claude Code in the container, as above.
