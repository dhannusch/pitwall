# P10 review: replay, transcript and stop

P9 landed on main after owner approval. The owner approved P10 on 2026-12-01, with a correction to use neutral charcoal dark-mode surfaces. The correction passed typecheck, all 266 tests, and desktop/phone browser review. P10 is landing locally on main.

Open the [checked job page](http://127.0.0.1:4174/job?daemon=12e9c5c4-f373-455c-ae94-976f49ed77bf&job=job-f51c9df7). It shows the canceled real test job. From the floor, select a job and choose Open full job.

## Behavior

The page keeps the approved identity and colors. It shows the original task, state, hiring agent, recorded activity in time order, thread, changed files and result diff. Code spans are formatted and all model content stays escaped. The owner can stop a tracked active job after confirming. Jobs started outside Pitwall remain viewable but cannot be stopped here.

The transcript opens only on request. A reader finds that job's installed CLI session log and streams conversation text and tool input/output. Metadata and non-text content are excluded. Known secrets are masked across each complete log entry before frames are split. A reader ends when its viewer closes or its connection drops. Reopening starts from the beginning. Session validation and routing bind each viewer to one computer and job. A slow connection drops rather than accumulating unlimited output. Displayed transcript text is capped at 2,097,152 characters and individual log lines at 4 MiB, with a visible limit message.

Transcript frames use a separate transient schema. They bypass both the durable daemon outbox and dashboard receive sequence. The dashboard stores routing attachments for open viewers, not transcript text. Stop commands are durable, keyed by computer and job until acknowledged. Repeated delivery is safe because the existing Jobs stop operation leaves terminal jobs unchanged. Offline computers reject new stop requests clearly.

The planned UI and stream files required small integration changes in the router, Durable Object, daemon startup, link and protocol. Those connect the feature to the existing authenticated transport. No new worker driver or SDK was added.

## Verification

Typecheck and all 266 tests passed: protocol 25, daemon 216 and dashboard 25. Tests cover transient-frame bounds, log text projection, secret masking, incomplete lines, closing readers, authentication, same-origin stop, duplicate job ids across computers, stop retry after reconnect, acknowledgment, escaped activity/thread/diff, viewer isolation, session revocation and transcript absence from storage.

A separate compatibility check read the earlier isolated real Codex session and streamed all three command results. This verified the installed version's custom tool-call format and text-block outputs, excluding developer setup messages. The stream tests and typecheck passed again after that compatibility fix. No new Codex job was needed.

The real Linux check used the existing installed Claude Code CLI and an isolated scratch store. The owner Stop button was confirmed through the phone layout. The job became canceled 174 ms after the browser action began, including transport, and 119 ms after daemon receipt. Its complete tool output streamed into the page. A generated UUID appeared only in the streamed output. Queries against the actual Durable Object SQLite database found zero occurrences in jobs, events or messages, and no transcript table. The exact result is in [live-result.json](live-result.json).

The first attempted task was declined because of its encoded synthetic-key test. Two attempts using long sleeps ended early under the worker environment's hooks. The successful check used the same short steps as P9. Synthetic-secret masking is covered by the automated fixture test. No login data was read.

Browser checks covered 1440-pixel desktop and 390-pixel phone layouts, both themes, no horizontal overflow, confirmation, canceled state, transcript persistence through job refreshes, close and reopen. These screenshots contain the real CLI's interruption result and its raw text output.

- [Phone while working](phone-running.jpg)
- [Phone dark](phone-dark.jpg), [phone light](phone-light.jpg)
- [Desktop dark](desktop-dark.jpg), [desktop light](desktop-light.jpg)

## Repeat

Run `node dashboard/scripts/job-live.ts --keep` in the existing logged-in container with PITWALL_REVIEW_URL and PITWALL_REVIEW_ADMIN set to a local dashboard. The helper prints its job URL and evidence directory, then waits for the browser Stop action. It uses only short scratch work. The transcript-only UUID must be absent from dashboard storage. The current retained worker evidence is `/tmp/pw-job-review-LJZDMl/result.json` inside `pitwall-live`. Its host log is `/tmp/pitwall-p10-live.log`.

The owner approved P10 landing. Nothing is pushed, deployed or published. CI is still owed once a remote exists.

## Neutral dark mode

The owner requested replacing the blue dark background. Page, surface, borders and selection now use neutral charcoal shades, with the existing semantic status colors. The same shared style covers the floor and job page. See [floor](charcoal-floor.jpg) and [phone](charcoal-phone.jpg). The selected-direction preview was updated too.
