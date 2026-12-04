# P14 remote MCP

Landed on main on 2026-12-04 after all required checks passed. Nothing is pushed to GitHub. The owner-approved isolated review deployment is live.

## Connection design

The public endpoint is `/mcp`. It uses stateless Streamable HTTP with JSON responses and protocol versions 2025-11-25, 2025-06-18 and 2025-03-26. GET streams are not offered. Every request needs a Pitwall connector access token. Browser owner sessions and daemon pairing keys do not substitute for one.

The server advertises OAuth protected-resource and authorization-server metadata. Public clients register exact HTTPS or loopback redirect URIs, then use authorization codes with PKCE S256. The resource is the exact Pitwall `/mcp` URL. The owner signs in to Pitwall, chooses one paired computer and approves permissions on a consent page. Folder management starts unchecked and is separate from normal job access.

Permissions:

- Read job results, threads, usage and allowed folders.
- Start jobs, reply to workers and stop jobs.
- Change allowed folders, only when separately requested and checked by the owner.

The Connectors page shows existing grants and revokes them. Revocation blocks subsequent requests and refreshes. Already running jobs continue. Codes last two minutes, access tokens one hour and refresh tokens thirty days. Refresh tokens rotate. Reusing one revokes its grant. Only hashes of Pitwall-issued credentials are stored. These are Pitwall's own connector credentials, separate from Claude Code and Codex login credentials. No worker login token is read or copied.

Client registration is rate limited and bounded. Client ID metadata URLs are not fetched. This version advertises dynamic registration compatibility and does not claim metadata-document support. Grok interoperability still needs its live check.

## Command behavior

The tool set offers run, status, reply, stop, usage, inbox, thread, roots, allow and disallow. The daemon executes the same handlers as the CLI. Run and reply return immediately; the caller polls status. The internal per-job ask/note bridge and dashboard sign-in/loadout controls are not remote tools.

Every mutation requires a stable UUID `request_id`. A client reuses it only to retry the same intent. The dashboard binds it to one grant, computer and command. The daemon commits an execution intent before making any change, and commits a masked result with its outgoing event. A reconnect resends unresolved commands with the same id. Repeated requests return cached results. If a daemon restarted during execution, it reports an interrupted request and tells the caller to inspect status before making a new request. It never guesses that the interrupted command is safe to execute twice.

Tool results include structured data, plain text and a job link where available. Supporting hosts can render the declared MCP Apps resource. The card receives results through the host bridge; it has no direct data fetch or write capability. Grok can use the text/link fallback.

## Verification

Typecheck and the complete 436-test suite passed: protocol 55, daemon 314 and dashboard 67. This includes revoked-command redelivery protection. Logs are `/tmp/pitwall-p14-tests-final.log` and `/tmp/pitwall-p14-typecheck-final.log`.

The real local live check passed with the isolated `pitwall-p13-check` container. OAuth consent and PKCE issued a connector credential, MCP started one real Codex job, repeating its UUID returned the same job, the job completed with `MCP-LIVE-OK`, and it appeared on the floor. Log: `/tmp/pitwall-p14-live.log`. No worker credential file was read or copied.

Browser review covered connector management and consent at 1280px and 390px, light and dark. The phone document had no horizontal overflow. Screenshots are here. The Apps resource MIME/contract and its script syntax were checked; rendering in an actual MCP Apps host is not verified.

A Wrangler dry run built the review Worker successfully. Prepared deployment configuration is `/tmp/pitwall-p14-review-config.json`. The existing admin secret remains in `/tmp/pitwall-p11-secrets.json`, mode 0600. Never print or commit it. Build log: `/tmp/pitwall-p14-build.log`.

The local review is http://127.0.0.1:64421/connectors. Private one-time sign-in metadata is `/tmp/pitwall-p14-review.json`, mode 0600. The owner approved deployment on 2026-12-04. Source `1fc400f` is deployed to the isolated review Worker, version `65d26376-4ea7-4cea-af13-64e8ab9565aa`.

Public health and OAuth discovery returned 200. Unauthenticated MCP returned 401; the advertised resource and issuer match the review origin, with PKCE S256.

The owner specifically approved pairing `pitwall-p13-check` and its signed-in Codex worker to the public review dashboard for tiny Grok test jobs. Pairing succeeded and Codex reported ready. Grok's real custom connector registered an OAuth client and opened the correct Pitwall consent screen, with callback origin `https://grok.com` and read/job permissions. No folder-management permission was requested.

The owner approved the final Grok read/job grant. The first browser submission exposed a CSP issue: Chrome applied the consent page's same-origin form policy to the redirect back to Grok. The fix permits only the registered callback origin on that consent page; other forms retain their same-origin policy. Typecheck, all 436 tests and the callback regression passed. The fix was deployed to the approved review Worker. The incomplete grant was revoked, then a fresh OAuth flow completed. Grok now shows **Pitwall review** as **Connected**. Evidence is `grok-connected.jpg`.

The owner explicitly approved control of signed-in `grok.com` for a new test chat and one tiny Pitwall/Codex job. The required public Grok check passed on 2026-12-04:

- Grok used the connected Pitwall review connector and the stable mutation id `b67c8a25-7db8-4c3b-9209-13f96d7c2d84`.
- It started `job-28e797c1` on the approved container and polled it to completion.
- Codex returned exactly `GROK-PITWALL-OK` with no changed files.
- The public Pitwall floor showed the same completed job and summary, hired by the connector.
- A read-only check of Pitwall's own database found exactly one tracked connector job and a cached request result.

Evidence: `grok-job-success.jpg` and `grok-live.json`. The chat is [Pitwall Live Integration Check](https://grok.com/c/6e6ebdfa-aff8-472f-b590-3c6a4e73cd74). The [completed job](https://pitwall-review-5c5d05.dhannusch.workers.dev/job?daemon=a43a5085-60fd-476d-84de-ed40d1cba678&job=job-28e797c1) remains in the isolated review dashboard. P14's checks are complete. The text/link fallback was verified in Grok; rendering in a separate MCP Apps host remains unverified.

Current public source is `1fc400f`, version `65d26376-4ea7-4cea-af13-64e8ab9565aa`. Callback test logs: `/tmp/pitwall-p14-callback-typecheck.log`, `/tmp/pitwall-p14-callback-tests.log`, `/tmp/pitwall-p14-callback-full-tests.log`. Deployment log: `/tmp/pitwall-p14-callback-deploy.log`.

Sources used for interoperability:

- [MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
- [MCP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [MCP Apps](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
- [Grok connectors](https://docs.grok.com/grok/connectors)
