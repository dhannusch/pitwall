import { describe, expect, it } from "vitest";
import { Job, RemoteRequest, TITLE_CHARS, deriveTitle, jobTitle } from "./index.ts";

describe("deriveTitle", () => {
  it.each([
    ["Add a test for parseDate", "Add a test for parseDate"],
    ["Fix the flaky login test. Then run the suite and report back.", "Fix the flaky login test"],
    ["Why does `npm test` hang? Look at the CI logs.", "Why does `npm test` hang?"],
    ["Use the helper, e.g. `foo()`, to parse dates. Keep it small.", "Use the helper, e.g. `foo()`, to parse dates"],
    ["Bump to v1.2.3 and publish", "Bump to v1.2.3 and publish"],
    ["# Redesign the job page\n\nLong body here.", "Redesign the job page"],
    ["\n\n- First bullet item\n- Second", "First bullet item"],
    ["```sh\nnpm test\n```\nExplain the output", "Explain the output"],
    ["Please do the following:\n1. a\n2. b", "Please do the following"],
    ["Line one\nline two", "Line one"],
    ["   ", "Untitled job"],
    ["```\nonly code\n```", "only code"],
  ])("%j → %j", (task, title) => {
    expect(deriveTitle(task)).toBe(title);
  });

  it("cuts long first sentences at a word, with an ellipsis, within the limit", () => {
    const task = "Redesign how a job's prompt is presented in the Pitwall dashboard including the job detail page and the list rows and the card";
    const title = deriveTitle(task);
    expect(title.length).toBeLessThanOrEqual(TITLE_CHARS);
    expect(title.endsWith("…")).toBe(true);
    expect(task.startsWith(title.slice(0, -1))).toBe(true);
    expect(title).not.toMatch(/\s…$/);
  });

  it("drops a backtick left unpaired by the cut", () => {
    const title = deriveTitle(`Run ${"word ".repeat(12)}\`a-very-long-command-name --with flags\``);
    expect(title.match(/`/g)?.length ?? 0).toBe(0);
  });

  it("keeps one line and never adds markup", () => {
    expect(deriveTitle("<b>Bold</b> request\nsecond")).toBe("<b>Bold</b> request");
  });
});

describe("jobTitle", () => {
  const task = "Fix the flaky login test. More detail follows.";
  it("prefers the explicit title, then the generated title, then the derived one", () => {
    expect(jobTitle({ title: "Fix login flake", generatedTitle: "Generated", task })).toBe("Fix login flake");
    expect(jobTitle({ generatedTitle: "Stabilize login test", task })).toBe("Stabilize login test");
    expect(jobTitle({ task })).toBe("Fix the flaky login test");
  });
  it("ignores blank titles and collapses line breaks", () => {
    expect(jobTitle({ title: "  ", generatedTitle: "", task })).toBe("Fix the flaky login test");
    expect(jobTitle({ title: "Two\nlines", task })).toBe("Two lines");
  });
});

describe("title on the wire", () => {
  it("accepts an optional, trimmed title for run and rejects empty or long ones", () => {
    expect(RemoteRequest.parse({ op: "run", task: "t", title: "  Fix login  " })).toMatchObject({ title: "Fix login" });
    expect(RemoteRequest.parse({ op: "run", task: "t" })).not.toHaveProperty("title");
    expect(RemoteRequest.safeParse({ op: "run", task: "t", title: " " }).success).toBe(false);
    expect(RemoteRequest.safeParse({ op: "run", task: "t", title: "x".repeat(121) }).success).toBe(false);
  });
  it("keeps title and generatedTitle on jobs, and older jobs parse without them", () => {
    const base = { id: "job-1", requestedBy: "grok", worker: "claude", task: "t", dir: "/d", state: "working" };
    expect(Job.parse({ ...base, title: "A", generatedTitle: "B" })).toMatchObject({ title: "A", generatedTitle: "B" });
    expect(Job.parse(base)).not.toHaveProperty("title");
  });
});
