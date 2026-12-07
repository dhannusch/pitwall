import { z } from "zod";
import { JobPr } from "./model.ts";

/**
 * The `hello` feature a daemon lists when it can open pull requests for the dashboard.
 * Features are a separate field from `capabilities` because older dashboards reject unknown
 * capability values but drop unknown `hello` fields.
 */
export const PUBLISH_FEATURE = "job-publish";

/** Feature names stay open strings so a newer daemon never gets its `hello` rejected. */
export const Features = z.array(z.string().min(1).max(64)).max(32);

/** A fixed daemon message for a failed publication. It never quotes git or gh output. */
export const PublishError = z.object({
  code: z.string().regex(/^[a-z_]{1,64}$/),
  message: z.string().trim().min(1).max(1000),
});
export type PublishError = z.infer<typeof PublishError>;

export const PublishOutcome = z.union([
  z.object({ ok: z.literal(true), pr: JobPr }),
  z.object({ ok: z.literal(false), error: PublishError }),
]);
export type PublishOutcome = z.infer<typeof PublishOutcome>;

const GITHUB_PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+\/?$/;

/** True for a pull request URL the dashboard will link to: https on github.com, with no credentials or port. */
export function isGithubPrUrl(raw: string): boolean {
  return GITHUB_PR_URL.test(raw);
}

/** A job's pull request as the dashboard may show it, or nothing when the URL is not a GitHub pull request. */
export const GithubPr = JobPr.refine((pr) => isGithubPrUrl(pr.url), "not an https://github.com pull request URL");
export type GithubPr = z.infer<typeof GithubPr>;
