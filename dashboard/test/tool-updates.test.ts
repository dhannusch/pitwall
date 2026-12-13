import { describe, expect, it } from "vitest";
import type { ToolUpdate, ToolUpdates } from "@pitwall/protocol";
import { manualCommand, viewUpdates, type UpdateRow } from "../src/ui/loadout/updates.ts";
import { renderLoadout } from "../src/ui/loadout/render.ts";
import { bodyOf, viewLoadout } from "../src/ui/loadout/model.ts";
import { emptyLoadout } from "@pitwall/protocol";

const npm = { current: "2.1.332", latest: "2.1.346", method: "npm", command: "npm install -g @anthropic-ai/claude-code@2.1.346", canUpdate: true } as const;
const one = (update: ToolUpdate, connected = true, busy = 0): UpdateRow =>
  viewUpdates({ automatic: false, tools: { claude: update } }, connected, { claude: busy }).rows[0]!;

/** The card as the page renders it, for markup checks. */
function card(updates: ToolUpdates, connected = true, busy = {}): string {
  const view = viewLoadout({
    daemons: [{ id: "mac", name: "Studio Mac", connected }], daemon: "mac", saved: emptyLoadout, restore: [], savedAt: null,
    status: null, draft: { base: 0, loadout: bodyOf(emptyLoadout), restore: [] }, running: 0, now: 0,
  });
  const html = renderLoadout(view, viewUpdates(updates, connected, busy));
  return html.slice(html.indexOf('<section class="well tool-updates"'), html.indexOf("</section>", html.indexOf("tool-updates")));
}

describe("the Tool updates card", () => {
  it("offers one Update button when Pitwall can update the tool, and no command", () => {
    const row = one({ state: "available", ...npm });
    expect(row).toMatchObject({ name: "Claude Code", versions: "2.1.332 → 2.1.346", status: null, manual: null,
      button: { label: "Update", disabled: false, hint: null, action: { action: "update", tool: "claude", current: "2.1.332", latest: "2.1.346" } } });
    const html = card({ automatic: false, tools: { claude: { state: "available", ...npm } } });
    expect(html).toContain('class="small primary" data-focus="update-claude"');
    expect(html).not.toContain("npm install");
    expect(html).not.toContain("Update manually");
  });

  it("keeps the button while offline, disabled, with the reason", () => {
    const row = one({ state: "available", ...npm }, false);
    expect(row.button).toMatchObject({ disabled: true, hint: "Available when your computer is online." });
    const html = card({ automatic: true, tools: { claude: { state: "available", ...npm } } }, false);
    expect(html).toMatch(/data-tool-update="[^"]*" disabled aria-describedby="update-hint-claude">Update<\/button>/);
    expect(html).toContain('<p class="update-hint" id="update-hint-claude">Available when your computer is online.</p>');
    expect(html).toMatch(/<input class="toggle" type="checkbox" role="switch" data-automatic data-focus="automatic-updates" checked disabled>/);
  });

  it("says how many jobs a queued update waits for", () => {
    expect(one({ state: "queued", ...npm }, true, 2)).toMatchObject({ button: null, status: { tone: "pend", text: "Waiting for 2 jobs to finish", moving: true } });
    expect(one({ state: "queued", ...npm }, true, 1).status?.text).toBe("Waiting for 1 job to finish");
    expect(one({ state: "queued", ...npm }, true, 0).status?.text).toBe("Starting the update");
  });

  it("shows an update in progress and its result inline", () => {
    expect(one({ state: "updating", ...npm })).toMatchObject({ button: null, manual: null, status: { tone: "busy", text: "Updating…", moving: true } });
    expect(one({ state: "updated", current: "2.1.346", summary: "Updated from 2.1.332 to 2.1.346." }))
      .toMatchObject({ versions: "2.1.346", button: null, manual: null, status: { tone: "ok", text: "Updated from 2.1.332 to 2.1.346." } });
  });

  it("offers a retry and the manual way after a failure", () => {
    const row = one({ state: "failed", ...npm, summary: "The updater exited with code 1." });
    expect(row).toMatchObject({ status: { tone: "miss", text: "The updater exited with code 1." }, button: { label: "Try again" },
      manual: { command: "npm install -g @anthropic-ai/claude-code@2.1.346" } });
    const stuck = one({ state: "failed", ...npm, canUpdate: false, summary: "The installation changed. Pitwall will check it again." });
    expect(stuck.button).toBeNull();
    expect(stuck.manual?.why).toContain("administrator");
  });

  it("puts the command behind Update manually only when Pitwall cannot update the tool", () => {
    const brew = viewUpdates({ automatic: false, tools: { codex: { state: "available", current: "0.172.0", latest: "0.174.0", method: "homebrew", command: "brew upgrade --cask codex", canUpdate: false } } }, true, {}).rows[0]!;
    expect(brew).toMatchObject({ button: null, status: { text: "Update available" }, manual: { command: "brew upgrade --cask codex", why: "It was installed with Homebrew, which updates it." } });
    const native = one({ state: "available", current: "2.1.332", latest: "2.1.346", method: "native", command: "claude update", canUpdate: false });
    expect(native.manual).toMatchObject({ command: "claude update", why: expect.stringContaining("own updater") });
    const unknown = one({ state: "available", current: "2.1.332", latest: "2.1.346", method: "unknown", canUpdate: false });
    expect(unknown.manual).toMatchObject({ command: null, docs: "https://code.claude.com/docs/en/setup" });

    const html = card({ automatic: false, tools: { codex: { state: "available", current: "0.172.0", latest: "0.174.0", method: "homebrew", command: "brew upgrade --cask codex", canUpdate: false } } });
    expect(html).toMatch(/<details class="update-manual" data-preserve="manual-codex"><summary>Update manually<\/summary>/);
    expect(html).toContain('data-copy="brew upgrade --cask codex"');
  });

  it("never shows @latest for an npm install, because Pitwall installs the exact version", () => {
    expect(manualCommand({ method: "npm", command: "npm install -g @anthropic-ai/claude-code@latest", latest: "2.1.346" }))
      .toBe("npm install -g @anthropic-ai/claude-code@2.1.346");
    expect(manualCommand({ method: "homebrew", command: "brew upgrade --cask codex", latest: "0.174.0" })).toBe("brew upgrade --cask codex");
    const old = one({ state: "available", ...npm, canUpdate: false, command: "npm install -g @anthropic-ai/claude-code@latest" });
    expect(old.manual?.command).toBe("npm install -g @anthropic-ai/claude-code@2.1.346");
  });

  it("escapes daemon text", () => {
    const html = card({ automatic: false, tools: { claude: { state: "failed", ...npm, canUpdate: false, command: "<b>x</b>", method: "homebrew", summary: "<img src=x>" } } });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>x");
  });
});
