# P13 review

Continued from the unfinished `claude/p13` worktree on 2026-12-04. Owner approved and merged on 2026-12-04. Not deployed.

## Behavior

- Login evidence is folded through the table in DESIGN.md. Startup and periodic checks run without model turns. A refused turn fails clearly and triggers a new check. A check overtaken by newer evidence is discarded.
- The owner can start or cancel Codex device sign-in from `/logins`. Its URL is fixed to OpenAI's device page. Only a complete, bounded user-code line is forwarded. Terminal output and runner exception text are not logged or sent.
- Claude Code has no supported device flow in the installed version. The page tells the owner to run `claude` and `/login` on that computer, then press I signed in. A failed check cannot clear an expired login.
- The dashboard keeps only the current sign-in state. Success, failure, cancellation, expiry and daemon restart remove the code. Durable alarms expire abandoned flows without needing an open page. Delayed frames from canceled or terminal flows cannot restore their codes.
- Sign-in commands require an owner session and same-origin POST. Unknown and offline computers fail explicitly. The floor's login warning and Loadout both link to the selected computer's sign-in page.

## Checks

Typecheck and the complete 422-test suite pass: protocol 53, daemon 309, dashboard 60. The daemon sign-in suite passes 52 tests, including arbitrary pipe chunk boundaries and raw exception masking. The real workerd dashboard sign-in suite passes four integration tests for routing, authorization, cancellation, expiration, restart, stale output and terminal code removal.

The existing bridge multi-turn test timed out twice at its five-second deadline in a full run, then passed alone. Its two turns collect real filesystem changes through child processes. That one test now has a fifteen-second deadline, and the full suite passes. No bridge production behavior changed.

Browser checks: desktop dark at 1280px; phone light and dark at 390px. Phone width equals document scroll width. Official tool images load, theme switching works, and the real start button requests a code. Captures here show no active codes or sign-in URLs with session secrets.

## Live test

`dashboard/scripts/login-live.ts` pairs a real daemon in a fresh container with a local dashboard. `pitwall-p13-check` has no mounted login volumes. The live check confirmed:

- Codex starts missing on the dashboard.
- Starting sign-in shows a real device code.
- Canceling clears that code.

- The owner completed device sign-in. The tool confirmed it, and the dashboard showed Signed in and Sign-in confirmed.
- The next real Codex job returned the requested `SIGNIN-OK` marker.
- The scan found no known token patterns in Pitwall-owned database records or daemon logs. It never read a tool's credential files.

The owner confirmed the successful sign-in happened on their iPhone. The required P13 phone recovery check passed. The owner had reported an OpenAI session-ended redirect loop before the successful attempt; its cause was not established. The successful dashboard state is captured in `sign-in-success.jpg`.

Local helper metadata is `/tmp/pitwall-p13-review.json`, mode 0600. It includes a one-time dashboard link, so do not commit or print it. The helper log is `/tmp/pitwall-p13-live.log`. No public deployment was changed. The owner approved P13, and it landed on main.
