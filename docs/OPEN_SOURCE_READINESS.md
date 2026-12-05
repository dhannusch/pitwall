# Open-source readiness

Prepared on 2026-12-04. This is source-release preparation, not completion of the P15 installer or P16 deployment smoke test.

## Included

- MIT license for original code, with explicit third-party notices and bundled upstream licenses.
- README with the approved logo, current app screenshots using fictional data, source quick start and honest pre-release status.
- Contributor guide, code of conduct, security reporting process, issue forms and pull request template.
- Read-only CI permissions, pinned action revisions, Node 22 and 24 checks, dependency audit, documentation checks and a redacted full-history secret scan.
- Weekly dependency and GitHub Action update proposals through Dependabot. No automatic merging or release publishing.
- Ignored environment files, Wrangler state, runtime databases and common local output.
- Wrangler upgraded to 4.171.0 to remove the ws automatic-pong memory-exhaustion advisory, GHSA-37g9-w4hg-h9qr. The resolved ws version is 8.23.1.

## Secret scan exceptions

The all-branch history scan initially found five deterministic fixtures. `.gitleaksignore` lists only their exact historical fingerprints. It does not exempt a path or a class of future findings.

| Historical fixture | Reason |
| --- | --- |
| `dashboard/test/fixtures/push-crypto-worker.ts:6` | Public RFC 8291 example auth value, not a device subscription secret |
| `dashboard/test/push.test.ts:11` | The same public test vector with a fictional push endpoint |
| `daemon/src/link/mask.test.ts:28` | A synthetic Slack token assembled from generated filler to test masking |
| `daemon/src/link/mask.test.ts:10` | A private-key header followed by generated filler, not a real key |
| `dashboard/test/harness.ts:61` | The public RFC 6455 WebSocket handshake example nonce |

Run locally with Gitleaks 8.30.0:

```sh
gitleaks git --redact --no-banner --log-opts="--all" .
npm audit --audit-level=high
```

A separate directory scan of the intended source export, including new files, found only the same five reviewed fixtures. Directory mode does not use the commit-bound exceptions, so these remain visible for manual review. The Git history scan passes with those exact exceptions. Never publish an unredacted scan report.

A clean scan is evidence from a detector, not a guarantee that every form of sensitive information is absent. Historical development records include local user paths, review deployment addresses and test container names. These are context, not login credentials. No history rewrite has been performed. Review this metadata before choosing a public destination.

## Publication and release checklist

The owner approved source publication at https://github.com/dhannusch/pitwall on 2026-12-04. Private vulnerability reporting, dependency alerts, secret scanning and push protection are enabled. Hosted CI and branch protection are being verified. Version 0.1.0 was subsequently published on npm and GitHub Releases on 2026-12-05 with owner approval.

- Source publication is authorized. Historical development metadata remains in the repository.
- Private vulnerability reporting is enabled. The security policy points to GitHub's private reporting UI and provides a fallback request for a private channel.
- Dependency alerts, secret scanning and push protection are enabled. CodeQL remains optional future work.
- Protect `main` with review and required checks: Node 22, Node 24 and Secret scan. Limit bypass and force-push access.
- Run the hosted CI on the first pull request. Local checks do not establish that a GitHub runner has passed.
- Complete P15's onboarding design, installer, publishing configuration and clean-account live check before advertising an installable release. Publishing requires owner approval.
- Complete P16's real-computer smoke test before declaring that deployment path verified.

## Local verification

The final verification results for this change are recorded in [HANDOFF.md](HANDOFF.md). Existing product live evidence is under `docs/reviews/`; the README does not represent that evidence as fresh checks of the pending installer.
