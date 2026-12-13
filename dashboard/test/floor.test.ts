import { describe, expect, it } from "vitest";
import { FloorState } from "../src/ui/floor/model.ts";
import { inlineCode } from "../src/ui/floor/html.ts";
import { renderFloor } from "../src/ui/floor/render.ts";

const now = Date.parse("2026-12-01T12:01:00.000Z");
function fixture() {
  return {
    daemons: [{ id: "one", name: "Computer one", connected: true, lastSeenAt: now },
      { id: "two", name: "Computer two", connected: false, lastSeenAt: now - 1000 }],
    workers: [{ daemon: "one", id: "claude", tool: "claude", plan: "Max", login: "ok", limits: [
      { window: "5h", status: "allowed", resetsAt: "2026-12-01T13:00:00Z" },
      { window: "week", usedPercent: 29.000000000000004, resetsAt: "2026-12-03T13:00:00Z" }] },
    { daemon: "two", id: "claude", tool: "claude", plan: "Max", login: "expired", limits: [] },
    { daemon: "one", id: "codex", tool: "codex", plan: "Pro", login: "ok", limits: [
      { window: "5h", usedPercent: 125, resetsAt: "2026-12-01T11:00:00Z" }] }],
    jobs: [{ daemon: "one", id: "same", worker: "claude", requestedBy: "grok", task: "First task", dir: "/repo", state: "working" },
      { daemon: "two", id: "same", worker: "claude", requestedBy: "grok", task: "Other computer", dir: "/repo", state: "working" },
      { daemon: "one", id: "second", worker: "claude", requestedBy: "grok", task: "Concurrent task", dir: "/repo", state: "input-required" }],
    activity: [{ daemon: "one", job: "same", firstAt: "2026-12-01T12:00:00Z", lastAt: "2026-12-01T12:00:15Z", line: "Editing first", kind: "tool" },
      { daemon: "two", job: "same", firstAt: "2026-12-01T12:00:00Z", lastAt: "2026-12-01T12:00:05Z", line: "Editing other", kind: "tool" }],
  };
}

describe("live floor", () => {
  it("keeps concurrent jobs and computer identities distinct, and freezes offline elapsed time", () => {
    const html = renderFloor(FloorState.parse(fixture()), now);
    expect(html).toContain('Active jobs <span class="section-count">2</span>');
    expect(html).toContain("1 needs input");
    expect(html).toContain("Concurrent task");
    expect(html).toContain('data-computer="two"');
    expect(html).toContain('data-key="[&quot;one&quot;,&quot;same&quot;]"');
    expect(html).toContain('data-key="[&quot;two&quot;,&quot;same&quot;]"');
    expect(html).toContain("1m 0s");
    expect(html).toContain("0m 5s");
    expect(html).toContain("Computer offline");
    expect(html).toContain("Login expired");
  });

  it("shows Claude percentages when supplied and falls back to status", () => {
    const html = renderFloor(FloorState.parse(fixture()), now);
    expect(html).toContain("Available");
    expect(html).toContain("Resets in 59m");
    expect(html).toContain('aria-label="Claude Code Weekly"');
    expect(html).toContain('aria-valuetext="29% used"');
    expect(html).not.toContain('aria-label="Claude Code 5-hour"');
    expect(html).toContain("125% used");
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain("Reset due. Awaiting a new reading.");
    expect(html).toContain("No reading");
  });

  it("settles jobs and escapes worker-controlled task, path, activity and result text", () => {
    const data = fixture();
    const task = data.jobs[0]!;
    task.state = "completed";
    task.task = '<img src=x onerror="alert(1)">';
    task.dir = '/repo/" onmouseover="alert(1)';
    data.activity[0]!.job = "second";
    data.activity[0]!.line = "<script>alert(1)</script>";
    const parsed = FloorState.parse(data);
    parsed.jobs[0]!.result = { summary: "<svg onload=alert(1)>", files: [] };
    const html = renderFloor(parsed, now);
    expect(html).toContain("Completed");
    expect(html).toContain("&lt;img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;svg onload=alert(1)&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('<img src=x onerror="alert(1)">');
  });

  it("does not invent workers or readings before pairing", () => {
    const html = renderFloor(FloorState.parse({ daemons: [], workers: [], jobs: [], activity: [] }), now);
    expect(html).toContain("Pair a computer");
    expect(html).not.toContain('<article class="worker"');
  });
});


describe("inline job code", () => {
  it("formats commands while escaping markup in code and surrounding prose", () => {
    expect(inlineCode('Run `<script>alert(1)</script>` & check <img src=x>.'))
      .toBe('Run <code>&lt;script&gt;alert(1)&lt;/script&gt;</code> &amp; check &lt;img src=x&gt;.');
    expect(inlineCode('Run `printf hello` next.', 10)).toBe('Run <code>printf</code>…');
    expect(inlineCode('A lone ` stays literal.')).toBe('A lone ` stays literal.');
  });

  it("uses code formatting in the queue, details, activity and completed result", () => {
    const state = FloorState.parse(fixture());
    state.jobs[0]!.task = 'Run `printf hello`';
    state.activity[0]!.line = 'Checked `config.ts`';
    state.jobs[1]!.state = 'completed';
    state.jobs[1]!.result = { summary: 'Updated `README.md`', files: [] };
    const html = renderFloor(state, now);
    expect(html).toContain('Run <code>printf hello</code>');
    expect(html).toContain('Checked <code>config.ts</code>');
    expect(html).toContain('Updated <code>README.md</code>');
    // The copy button's hidden source keeps the exact prompt. Nothing rendered shows raw backticks.
    expect(html.replace(/<textarea[^>]*>[^<]*<\/textarea>/g, "")).not.toContain('`printf hello`');
  });
});
