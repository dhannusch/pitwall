# Releasing Pitwall

P15 requires owner approval before landing or publishing. No release is published by installing dependencies, building artifacts, opening a PR or pushing an ordinary branch.

## Before the first release

1. The owner confirmed `@dhannusch/pitwall`. Authenticate the matching npm account and verify scope ownership before publication.
2. Complete the dashboard install and fresh-container first-job check. The owner approved a new isolated Worker in the existing Cloudflare account instead of the clean account named in the original plan.
3. Obtain the owner's approval of the onboarding checklist and install wording.
4. The GitHub `release` environment is configured with required review by `dhannusch`, protected-branch access and no administrator bypass. Verify those settings before publishing; the workflow's environment name alone does not create protection.
5. Configure an npm trusted publisher for `dhannusch/pitwall`, workflow `release.yml`, environment `release`. Follow npm's current first-publish and two-factor steps. Do not create a long-lived npm token for the workflow.

The workflow uses GitHub OIDC and npm provenance. See [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/). A missing or mismatched trusted publisher must fail closed; it must not fall back to a checked-in credential.

## Build and verify

```sh
npm ci
npm run typecheck
npm test
npm run check:docs
npm run build:release
npm run test:release
```

The build produces a dependency-free JavaScript CLI package and a single Worker ES module in `dist/release`. Both CLI entry points must work outside the source checkout. Runtime TypeScript inside `node_modules` is not used. The Worker bundle includes font and dependency license text. A manifest records sizes and SHA-256 digests. The npm package carries the upstream protocol notices and bundled Zod license.

The release tests install a packed tarball into a temporary directory and start the daemon through both CLI and bridge paths. They also check fresh deployment metadata, preservation of secret bindings and the Owner namespace, corrupt downloads, name collisions and partial-install recovery. They do not modify a Cloudflare account or run a model turn.

The local real-worker check is:

```sh
node dashboard/scripts/onboarding-live.ts
```

It runs one tiny Codex scratch turn through the installed package and a fresh local dashboard, repeats setup, and checks that the same completed job reaches the dashboard. It is useful evidence, but does not substitute for the clean-account and fresh-container checks.

## Publish an approved version

Update `scripts/release-config.json` through a reviewed PR. Create the matching `v<version>` tag on a commit that is already on `main`. Do not move an existing release tag.

Run the **Release** workflow manually from `main`, supplying the tag. The read-only build checks the tag and its ancestry on `main`. It records the commit and the CLI tarball’s SHA-256 digest as job outputs. Leave `publish` false to stop after verification.

With `publish` true, the npm job waits for approval in the protected `release` environment. It checks out the verified commit and runs its `scripts/publish-npm.mjs` with the absolute artifact path. Only this job gets OIDC access for npm provenance. After it succeeds, a separate job with repository write access creates the **draft** GitHub release. Both jobs verify the downloaded tarball against the build digest before proceeding.

An already published npm version is accepted only if its integrity matches the tested tarball. Different bytes require a new version. A rerun may update the same draft's artifacts, but refuses to overwrite a published GitHub release. Review the draft and publish it with `make_latest` set to `true` when ready. The `latest/download` installation URL is unavailable until then.

Keep npm and GitHub release visibility in mind: a successfully published npm package is public even while the GitHub release is still a draft. Owner approval must cover both before the publishing job runs.

## Initial release record

Version 0.1.0 was published on 2026-12-05 with explicit owner approval. npm required the first package to exist before trusted publishing could be configured. The maintainer authenticated with the official npm CLI and browser 2FA, then uploaded the exact tarball produced by the verified GitHub release run. Its registry SHA-512 integrity matched the reviewed artifact. The GitHub dashboard release was then made public.

Trusted publishing is configured for package `@dhannusch/pitwall`, repository `dhannusch/pitwall`, workflow `release.yml`, environment `release`, with publish and stage-publish permissions. The GitHub environment requires owner review and disallows administrator bypass. No npm credential was placed in GitHub Actions secrets.

The first release was a manual authenticated bootstrap, so do not claim it has an OIDC provenance attestation. The first automated publication succeeded for 0.2.0 on 2026-12-05 through the protected release environment, with npm provenance. See [the successful run](https://github.com/dhannusch/pitwall/actions/runs/47558565909). Keep normal publication approval and the GitHub environment gate in place.
