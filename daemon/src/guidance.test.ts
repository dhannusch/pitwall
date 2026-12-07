import { describe, expect, it } from "vitest";
import { joinInstructions, publishGuidance } from "./guidance.ts";

describe("publishGuidance", () => {
  it("names the job's branch and repo, and how to push and open a pull request", () => {
    const text = publishGuidance("pitwall/job-1", "/repos/app")!;
    expect(text).toContain("branch `pitwall/job-1` in a separate worktree of the repo at `/repos/app`");
    expect(text).toContain("`git push -u origin HEAD`");
    expect(text).toContain("`gh pr create --base <default branch> --head pitwall/job-1`");
    expect(text).toContain("Never merge a pull request");
    expect(text).toContain("do not try to sign in");
    expect(text).not.toContain("—");
  });

  it("gives a scratch job without a branch nothing", () => {
    expect(publishGuidance(undefined, "/scratch")).toBeUndefined();
  });
});

describe("joinInstructions", () => {
  it("puts the loadout's instructions first and keeps either one alone", () => {
    expect(joinInstructions("Run the checks.", "Publish.")).toBe("Run the checks.\n\nPublish.");
    expect(joinInstructions("Run the checks.", undefined)).toBe("Run the checks.");
    expect(joinInstructions(" ", "Publish.")).toBe("Publish.");
    expect(joinInstructions(undefined, undefined)).toBeUndefined();
  });
});
