import { describe, expect, it } from "vitest";
import { LoadoutStatus, emptyLoadout, type Loadout, type LoadoutSkill } from "@pitwall/protocol";
import { diffSummary, lineDiff } from "../src/ui/loadout/diff.ts";
import { applyEdit, bodyOf, scopeLine, viewLoadout, type Draft, type Edit, type LoadoutInput, type LoadoutView } from "../src/ui/loadout/model.ts";
import { renderLoadout } from "../src/ui/loadout/render.ts";

const skill = (name: string, hex: string, description = `${name} skill`): LoadoutSkill => ({
  name, description, digest: hex.repeat(64), files: 3, bytes: 2048,
  source: { repo: "acme/skills", path: `skills/${name}`, commit: hex.repeat(40) },
});
const instructions = "One\nTwo\nThree\nFour\nFive\nSix";
const saved: Loadout = {
  ...emptyLoadout, revision: 3, instructions,
  skills: [skill("pdf", "a"), skill("docs", "b")],
  mcpServers: [{ name: "playwright", command: "npx", args: ["@playwright/mcp@0.0.41"] }],
  defaults: { claude: { model: "opus", permissions: "bypass" }, codex: { permissions: "workspace-write" } },
};
const path = { claude: "~/.pitwall/loadout/claude/CLAUDE.md", codex: "~/.pitwall/loadout/codex/AGENTS.md" };
const skillPath = (name: string, hex: string) => `~/.pitwall/loadout/skills/${name}-${hex.repeat(7)}-${hex.repeat(8)}`;
const statusOf = (change: Record<string, unknown> = {}) => LoadoutStatus.parse({
  revision: 3, applied: 3, checkedAt: "2026-12-03T12:00:00.000Z",
  tools: {
    claude: { version: "2.1.104", model: { value: "Sonnet 4.6", from: "Claude Code default" }, effort: { value: "High", from: "Claude Code default" },
      models: [{ id: "default", label: "Sonnet 4.6", efforts: ["low", "medium", "high", "max"] }, { id: "opus", label: "Opus 4.6", efforts: ["low", "medium", "high", "max"] }] },
    codex: { version: "0.172.0", model: { value: "gpt-6.1-sol", from: "~/.codex/config.toml" }, effort: { value: "Medium", from: "~/.codex/config.toml" },
      models: [{ id: "gpt-6.2-sol", label: "gpt-6.2-sol", efforts: ["low", "medium", "high", "xhigh"] }, { id: "gpt-6.1-sol", label: "gpt-6.1-sol", efforts: ["low", "medium", "high", "xhigh"] }] },
  },
  items: [
    { item: "instructions", tool: "claude", state: "synced", path: path.claude },
    { item: "instructions", tool: "codex", state: "edited", path: path.codex, text: "One\nTwo\nThree\nKeep replies short.\nFour\nFive\nSix" },
    { item: "skill:pdf", tool: "claude", state: "synced", path: skillPath("pdf", "a") },
    { item: "skill:pdf", tool: "codex", state: "synced", path: skillPath("pdf", "a") },
    { item: "skill:docs", tool: "claude", state: "synced", path: skillPath("docs", "b") },
    { item: "skill:docs", tool: "codex", state: "missing", path: skillPath("docs", "b") },
  ],
  ...change,
});

const start = (loadout = saved): Draft => ({ base: loadout.revision, loadout: bodyOf(loadout), restore: [] });
function input(change: Partial<LoadoutInput> = {}): LoadoutInput {
  return {
    daemons: [{ id: "studio", name: "Studio Mac", connected: true }, { id: "build", name: "Build box", connected: false }],
    daemon: "studio", saved, restore: [], savedAt: Date.parse("2026-12-03T11:00:00.000Z"), status: statusOf(), draft: start(),
    running: 3, now: Date.parse("2026-12-03T12:01:00.000Z"), ...change,
  };
}
const edited = (draft: Draft, edit: Edit, resolved?: LoadoutSkill) => {
  const result = applyEdit(draft, edit, { saved, status: statusOf(), resolved });
  if (!result.ok) throw new Error(result.error);
  return result.draft;
};
const row = (view: LoadoutView, key: string) => view.groups.flatMap((g) => g.rows).find((r) => r.key === key)!;
const cells = (view: LoadoutView, key: string) => {
  const { claude, codex } = row(view, key).cells;
  return [`${claude.label} · ${claude.detail}`, `${codex.label} · ${codex.detail}`];
};

describe("loadout view", () => {
  it("shows each item per tool as the computer reported it, with real paths", () => {
    const view = viewLoadout(input());
    expect(cells(view, "instructions")).toEqual([`In sync · ${path.claude}`, `Edited here · ${path.codex}`]);
    expect(cells(view, "skill:pdf")).toEqual([`In sync · ${skillPath("pdf", "a")}`, `In sync · ${skillPath("pdf", "a")}`]);
    expect(cells(view, "skill:docs")).toEqual([`In sync · ${skillPath("docs", "b")}`, `Not installed · ${skillPath("docs", "b")}`]);
    expect(cells(view, "server:playwright")).toEqual(["In sync · --mcp-config, per job", "In sync · mcp_servers, per job"]);
    expect(cells(view, "server:pitwall-bridge")).toEqual(["Every job · per-job server", "Every job · per-job server"]);
    expect(row(view, "instructions").meta).toBe("6 lines");
    expect(row(view, "skill:pdf").meta).toBe("acme/skills@aaaaaaa");
    expect(view.counts).toEqual({ synced: 6, edited: 1, install: 1 });
    expect(view.tools.claude.version).toBe("2.1.104");
  });

  it("shows the value every default gives a job, and where it comes from", () => {
    const view = viewLoadout(input());
    expect(cells(view, "default:model")).toEqual(["Opus 4.6 · Set in Loadout", "gpt-6.1-sol · ~/.codex/config.toml"]);
    expect(cells(view, "default:effort")).toEqual(["High · Claude Code default", "Medium · ~/.codex/config.toml"]);
    expect(cells(view, "default:permissions")).toEqual([
      "Bypass permissions · Any tool runs without asking. No sandbox.",
      "Workspace write · Edits and commands in the job folder and its git folders.",
    ]);
    const pickers = row(view, "default:effort").pickers;
    expect(pickers[0]!.choices.map((c) => c.label)).toEqual(["Tool default (High)", "Low", "Medium", "High", "Max"]);
    expect(pickers[1]!.choices.map((c) => c.label)).toEqual(["Tool default (Medium)", "Low", "Medium", "High", "Extra high"]);
    expect(row(view, "default:permissions").pickers[1]!.choices.map((c) => c.label)).toEqual(["Workspace write", "Read only", "Full access"]);
    expect(renderLoadout(view)).not.toContain("Current default");
  });

  it("shows no effort for a model that takes none", () => {
    const haiku = statusOf();
    haiku.tools.claude.models.push({ id: "haiku", label: "Haiku 4.5", efforts: [] });
    const withHaiku: Loadout = { ...saved, defaults: { ...saved.defaults, claude: { model: "haiku", permissions: "bypass" } } };
    const view = viewLoadout(input({ status: haiku, saved: withHaiku, draft: start(withHaiku) }));
    expect(cells(view, "default:effort")).toEqual(["None · Haiku 4.5 takes no effort", "Medium · ~/.codex/config.toml"]);
  });

  it("names a failure and marks reported installs as installing", () => {
    const status = statusOf({ revision: 4, applied: 3, progress: { done: 1, total: 2 }, items: [
      { item: "skill:pdf", tool: "claude", state: "applying", path: skillPath("pdf", "a") },
      { item: "skill:pdf", tool: "codex", state: "failed", path: skillPath("pdf", "a"), detail: "Digest did not match." },
    ] });
    const view = viewLoadout(input({ status, saved: { ...saved, revision: 4 }, draft: start({ ...saved, revision: 4 }) }));
    expect(cells(view, "skill:pdf")).toEqual([`Installing · ${skillPath("pdf", "a")}`, `Installing · ${skillPath("pdf", "a")}`]);
    expect(row(view, "skill:pdf").cells.claude.tone).toBe("busy");
    expect(view.bar).toMatchObject({ label: "Applying 1 of 2", disabled: true, busy: true });
    // A server has no files, so it is in sync once the computer holds the revision.
    expect(cells(view, "server:playwright")).toEqual(["In sync · --mcp-config, per job", "In sync · mcp_servers, per job"]);
    const unseen = viewLoadout(input({ status: statusOf({ revision: 3, applied: 3 }), saved: { ...saved, revision: 4 }, draft: start({ ...saved, revision: 4 }), savedAt: Date.parse("2026-12-03T12:00:50.000Z") }));
    expect(cells(unseen, "server:playwright")[0]).toBe("Installing · --mcp-config, per job");

    const settled = viewLoadout(input({ status: statusOf({ items: status.items }) }));
    expect(cells(settled, "skill:pdf")[1]).toBe("Failed · Digest did not match.");
    expect(settled.counts.install).toBe(1);
  });

  it("hatches unsaved rows, counts what a save installs, and undoes each change", () => {
    const added = edited(start(), { op: "add-skill", request: crypto.randomUUID() }, skill("release-checks", "c"));
    const removed = edited(added, { op: "remove-skill", name: "pdf" });
    const view = viewLoadout(input({ draft: removed }));
    expect(cells(view, "skill:release-checks")).toEqual(["Will install · pinned ccccccc", "Will install · pinned ccccccc"]);
    expect(cells(view, "skill:pdf")).toEqual([`Will remove · ${skillPath("pdf", "a")}`, `Will remove · ${skillPath("pdf", "a")}`]);
    expect(view.counts).toEqual({ synced: 4, edited: 1, install: 3 });
    expect(row(view, "skill:pdf").actions.map((a) => a.label)).toEqual(["Undo"]);
    const html = renderLoadout(view);
    expect(html).toMatch(/<article class="item pending" data-row="skill:release-checks"/);
    expect(html).toMatch(/<article class="item pending" data-row="skill:pdf"/);
    expect(html).toMatch(/<article class="item" data-row="skill:docs"/);

    const undone = edited(edited(removed, { op: "undo", row: "skill:pdf" }), { op: "undo", row: "skill:release-checks" });
    const back = viewLoadout(input({ draft: undone }));
    expect(back.changed).toBe(false);
    expect(back.groups[1]!.rows.map((r) => r.key)).toEqual(["skill:pdf", "skill:docs"]);
  });

  it("adds a server from an executable and argument lines, and refuses bad ones", () => {
    const draft = edited(start(), { op: "add-server", name: " files ", command: "npx", args: "-y\n@modelcontextprotocol/server-filesystem\n\n/Users/me/work dir\n" });
    expect(draft.loadout.mcpServers.at(-1)).toEqual({ name: "files", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/work dir"] });
    const view = viewLoadout(input({ draft }));
    expect(cells(view, "server:files")).toEqual(["Will install · --mcp-config, per job", "Will install · mcp_servers, per job"]);
    expect(row(view, "server:files").about).toBe('-y @modelcontextprotocol/server-filesystem "/Users/me/work dir"');

    const refused = (edit: Edit) => applyEdit(start(), edit, { saved, status: null });
    expect(refused({ op: "add-server", name: "", command: "npx", args: "" })).toEqual({ ok: false, error: "Name the server." });
    expect(refused({ op: "add-server", name: "x", command: " ", args: "" })).toEqual({ ok: false, error: "Name the executable to run." });
    expect(refused({ op: "add-server", name: "my server", command: "npx", args: "" })).toEqual({ ok: false, error: "Use letters, digits, dashes and underscores." });
    expect(refused({ op: "add-server", name: "Playwright", command: "npx", args: "" })).toEqual({ ok: false, error: "A server named Playwright is already in the loadout." });
    expect(refused({ op: "add-server", name: "pitwall", command: "npx", args: "" })).toEqual({ ok: false, error: "pitwall is the built-in bridge." });
    expect(refused({ op: "instructions", text: "x".repeat(32_001) })).toEqual({ ok: false, error: "Instructions can be up to 32,000 characters." });
  });

  it("marks a changed default as pending and resets it with undo", () => {
    const draft = edited(edited(start(), { op: "default", tool: "claude", field: "model", value: "" }), { op: "default", tool: "codex", field: "permissions", value: "read-only" });
    const view = viewLoadout(input({ draft }));
    expect(cells(view, "default:model")[0]).toBe("Sonnet 4.6 · Claude Code default");
    expect(cells(view, "default:permissions")[1]).toBe("Read only · The Codex sandbox blocks writes.");
    expect(row(view, "default:model").change).toBe("update");
    expect(row(view, "default:model").cells.claude.tone).toBe("pend");
    expect(row(view, "default:model").cells.codex.tone).toBe("ok");
    expect(applyEdit(start(), { op: "default", tool: "claude", field: "permissions", value: "workspace-write" }, { saved, status: null }).ok).toBe(false);
    const reset = edited(edited(draft, { op: "undo", row: "default:model" }), { op: "undo", row: "default:permissions" });
    expect(viewLoadout(input({ draft: reset })).changed).toBe(false);
  });
});

describe("drift", () => {
  it("diffs an edited instructions file against the saved text", () => {
    const view = viewLoadout(input());
    const [drift] = row(view, "instructions").drift;
    expect(drift).toMatchObject({ tool: "codex", file: "AGENTS.md", note: "was edited on this computer. 1 line added. Claude Code still has the saved text." });
    expect(drift!.diff).toEqual([
      { kind: "same", text: "One", line: 1 }, { kind: "same", text: "Two", line: 2 }, { kind: "same", text: "Three", line: 3 },
      { kind: "add", text: "Keep replies short.", line: 4 },
      { kind: "same", text: "Four", line: 5 }, { kind: "same", text: "Five", line: 6 }, { kind: "same", text: "Six", line: 7 },
    ]);
    const html = renderLoadout(view);
    expect(html).toContain('<div class="diff-line add"><span class="n">4</span><span class="m" aria-hidden="true">+</span>');
    expect(html).toContain("Restore saved text");
    expect(html).toContain("Keep for both tools");
  });

  it("folds long unchanged runs and numbers lines as in the edited file", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
    const after = before.replace("line 10", "line ten").replace("line 20", "line twenty");
    const diff = lineDiff(before, after);
    expect(diff[0]).toEqual({ kind: "gap", hidden: 6 });
    expect(diff.filter((d) => d.kind !== "same" && d.kind !== "gap")).toEqual([
      { kind: "del", text: "line 10", line: null }, { kind: "add", text: "line ten", line: 10 },
      { kind: "del", text: "line 20", line: null }, { kind: "add", text: "line twenty", line: 20 },
    ]);
    expect(diffSummary(diff)).toBe("2 lines added and 2 removed");
    expect(diffSummary(lineDiff("a\nb", "a"))).toBe("1 line removed");
  });

  it("keeps the edited text for both tools as a pending change", () => {
    const draft = edited(start(), { op: "keep", tool: "codex" });
    expect(draft.loadout.instructions).toBe("One\nTwo\nThree\nKeep replies short.\nFour\nFive\nSix");
    const view = viewLoadout(input({ draft }));
    expect(cells(view, "instructions")).toEqual([`Will update · ${path.claude}`, `Will update · ${path.codex}`]);
    expect(row(view, "instructions").drift).toEqual([]);
    expect(row(view, "instructions").meta).toBe("7 lines");
    expect(view.counts.edited).toBe(0);
    expect(renderLoadout(view)).toMatch(/<article class="item pending" data-row="instructions"/);
  });

  it("restores the saved text on the edited tool only, and shows the restore installing after the save", () => {
    const draft = edited(start(), { op: "restore", item: "instructions" });
    expect(draft.restore).toEqual(["instructions"]);
    const view = viewLoadout(input({ draft }));
    expect(cells(view, "instructions")).toEqual([`In sync · ${path.claude}`, `Will update · ${path.codex}`]);
    expect(row(view, "instructions").change).toBe("update");
    expect(viewLoadout(input({ draft: edited(draft, { op: "undo", row: "instructions" }) })).changed).toBe(false);

    const next = { ...saved, revision: 4 };
    const applying = viewLoadout(input({ saved: next, restore: ["instructions"], savedAt: Date.parse("2026-12-03T12:00:50.000Z"), draft: start(next) }));
    expect(cells(applying, "instructions")[1]).toBe(`Installing · ${path.codex}`);
    expect(applying.bar).toMatchObject({ label: "Applying", disabled: true });
  });

  it("offers to restore an edited skill package, which has no text to keep", () => {
    const status = statusOf({ items: [{ item: "skill:pdf", tool: "codex", state: "edited", path: skillPath("pdf", "a") }] });
    const [drift] = row(viewLoadout(input({ status })), "skill:pdf").drift;
    expect(drift).toMatchObject({ keep: null, diff: null, restore: { label: "Restore pinned package", edit: { op: "restore", item: "skill:pdf" } } });
  });
});

describe("save bar", () => {
  it("states the scope for zero, one and many running jobs", () => {
    expect(scopeLine(0)).toBe("Applies to new jobs. No jobs are running.");
    expect(scopeLine(1)).toBe("Applies to new jobs. 1 running job keeps its setup.");
    expect(scopeLine(3)).toBe("Applies to new jobs. 3 running jobs keep their setup.");
    expect(viewLoadout(input()).bar).toEqual({ scope: "Applies to new jobs. 3 running jobs keep their setup.", label: "Save and apply", disabled: false, busy: false, shown: true });
  });

  it("hides the bar when nothing would change, and says why it is disabled offline", () => {
    const quiet = statusOf({ items: statusOf().items.map((i) => ({ ...i, state: "synced", text: undefined })) });
    const upToDate = viewLoadout(input({ status: quiet }));
    expect(upToDate.bar).toMatchObject({ label: "Up to date", disabled: true, shown: false });
    expect(renderLoadout(upToDate)).not.toContain('id="save"');
    const offline = viewLoadout(input({ daemon: "build" }));
    expect(offline.bar).toMatchObject({ label: "Save and apply", disabled: true, scope: "Build box is offline. You can save when it reconnects.", shown: false });
    expect(offline.notices).toEqual([{ tone: "warn", text: "Build box is offline. Showing what it last reported." }]);
    expect(renderLoadout(offline)).not.toContain('id="save"');
    const edited = viewLoadout(input({ daemon: "build", draft: { ...start(saved), loadout: { ...bodyOf(saved), instructions: "Be brief." } } }));
    expect(edited.bar).toMatchObject({ disabled: true, shown: true });
    expect(renderLoadout(edited)).toMatch(/<button type="button" id="save" class="primary save"[^>]* disabled>/);
  });

  it("waits for a first report instead of claiming a state", () => {
    const view = viewLoadout(input({ status: null, savedAt: null }));
    expect(cells(view, "skill:pdf")).toEqual(["Not reported · Waiting for this computer", "Not reported · Waiting for this computer"]);
    expect(cells(view, "default:model")[1]).toBe("Tool default · Not reported yet");
    expect(view.checkedAt).toBeNull();
    expect(renderLoadout(view)).toContain("Not checked yet.");
  });

  it("shows empty instructions as not set and new text as an install", () => {
    const blank = { ...saved, instructions: "" };
    const view = viewLoadout(input({ saved: blank, draft: start(blank), status: statusOf({ items: [] }) }));
    expect(cells(view, "instructions")).toEqual(["Not set · No file written", "Not set · No file written"]);
    expect(row(view, "instructions").meta).toBe("Empty");
    const typed = viewLoadout(input({ saved: blank, draft: { ...start(blank), loadout: { ...bodyOf(blank), instructions: "Be brief." } }, status: statusOf({ items: [] }) }));
    expect(cells(typed, "instructions")).toEqual(["Will install · CLAUDE.md", "Will install · AGENTS.md"]);
  });
});

describe("escaping", () => {
  it("escapes every owner and daemon string on the page", () => {
    const evil = (tag: string) => `<${tag} onerror="x">'&`;
    const loadout: Loadout = {
      ...saved, instructions: evil("script"),
      skills: [skill("pdf", "a", evil("img"))],
      mcpServers: [{ name: "evil", command: evil("svg"), args: [evil("iframe")] }],
      defaults: { claude: { permissions: "bypass" }, codex: { permissions: "workspace-write" } },
    };
    const status = statusOf({
      error: evil("object"),
      tools: {
        claude: { version: evil("embed"), model: { value: evil("video"), from: evil("audio") }, effort: null, models: [{ id: "opus", label: evil("math"), efforts: [] }] },
        codex: { version: null, model: null, effort: { value: evil("form"), from: evil("input") }, models: [] },
      },
      items: [
        { item: "instructions", tool: "codex", state: "edited", path: evil("base"), text: evil("style") },
        { item: "skill:pdf", tool: "claude", state: "failed", path: skillPath("pdf", "a"), detail: evil("meta") },
        { item: "skill:pdf", tool: "codex", state: "synced", path: evil("link") },
      ],
    });
    const html = renderLoadout(viewLoadout(input({
      daemons: [{ id: '"><script>', name: evil("marquee"), connected: true }], daemon: '"><script>',
      saved: loadout, draft: start(loadout), status,
    })));
    for (const tag of ["script", "img", "svg", "iframe", "object", "embed", "video", "audio", "math", "form", "input", "base", "link", "meta", "style", "marquee"]) {
      expect(html, tag).not.toContain(`<${tag} onerror`);
      expect(html, tag).toContain(`&lt;${tag} onerror=`);
    }
    expect(html).not.toContain('"><script>');
  });
});
