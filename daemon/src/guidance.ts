/**
 * What the daemon tells every worker that runs on a job branch, after the owner's loadout instructions.
 * Scratch jobs have no branch and get nothing.
 */
export function publishGuidance(branch: string | undefined, repo: string): string | undefined {
  if (branch === undefined) return undefined;
  return [
    "## Publishing your work",
    "",
    `You are on branch \`${branch}\` in a separate worktree of the repo at \`${repo}\`. Commit your work on this branch.`,
    "",
    "Only publish when the task asks for a push or a pull request.",
    "- Push with `git push -u origin HEAD`. The worktree may not be able to record the upstream. That is fine. Push later commits with `git push origin HEAD`.",
    `- Open a pull request with \`gh pr create --base <default branch> --head ${branch}\` and a clear title and body.`,
    "- Find the default branch with `gh repo view --json defaultBranchRef -q .defaultBranchRef.name` or `git symbolic-ref refs/remotes/origin/HEAD`.",
    "- Put the pull request URL in your final summary.",
    "",
    "Never merge a pull request, never push to the default branch, and never force-push unless the task says so.",
    "",
    "If `gh auth status` fails or the push is refused, do not try to sign in. Say so in your summary and leave the commits on the branch.",
  ].join("\n");
}

/** The loadout's instructions and then the daemon's guidance, as one text. Undefined when both are empty. */
export function joinInstructions(loadout: string | undefined, guidance: string | undefined): string | undefined {
  const parts = [loadout, guidance].filter((part): part is string => Boolean(part?.trim()));
  return parts.length ? parts.join("\n\n") : undefined;
}
