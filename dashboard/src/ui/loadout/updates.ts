import type { Tool, ToolUpdate, ToolUpdateAction, ToolUpdates } from "@pitwall/protocol";
import { toolNames, tools, type Tone } from "./model.ts";

type Method = Exclude<ToolUpdate, { state: "updated" }>["method"];

/** One tool's line in the Tool updates card. Every string here is escaped by the renderer. */
export type UpdateRow = {
  tool: Tool;
  name: string;
  /** "2.1.332 → 2.1.346", or the installed version after an update. */
  versions: string;
  /** `moving` while the computer is working on it, so its light pulses. */
  status: { tone: Tone; text: string; moving: boolean } | null;
  /** The Update button. Disabled while the computer is offline, with the hint saying why. */
  button: { label: string; action: ToolUpdateAction; disabled: boolean; hint: string | null } | null;
  /** Shown behind "Update manually" only when Pitwall cannot update the tool itself. */
  manual: { why: string; command: string | null; docs: string } | null;
};

export type UpdatesView = { rows: UpdateRow[]; automatic: { on: boolean; disabled: boolean; hint: string | null } };

const docs: Record<Tool, string> = {
  claude: "https://code.claude.com/docs/en/setup",
  codex: "https://github.com/openai/codex#quickstart",
};
const OFFLINE_HINT = "Available when your computer is online.";

/** Why Pitwall leaves an update to the owner, by how the tool was installed. */
const manualWhy: Record<Method, string> = {
  npm: "Its npm folder needs administrator rights, so Pitwall will not change it.",
  native: "Pitwall cannot write to its install folder. Its own updater can.",
  homebrew: "It was installed with Homebrew, which updates it.",
  unknown: "Pitwall cannot tell how it was installed.",
};

/**
 * The command a person would run. The daemon installs an exact npm version, never `@latest`, so the
 * page shows that same version. Older daemons still report `@latest`, so pin it here as well.
 */
export function manualCommand(update: { method: Method; command?: string; latest: string }): string | null {
  if (!update.command) return null;
  return update.method === "npm" ? update.command.replace(/@latest$/, `@${update.latest}`) : update.command;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function row(tool: Tool, update: ToolUpdate, connected: boolean, busy: number): UpdateRow {
  const name = toolNames[tool];
  if (update.state === "updated") {
    return { tool, name, versions: update.current, status: { tone: "ok", text: update.summary, moving: false }, button: null, manual: null };
  }
  const versions = `${update.current} → ${update.latest}`;
  const manual = { why: manualWhy[update.method], command: manualCommand(update), docs: docs[tool] };
  const button = (label: string): UpdateRow["button"] => ({
    label, action: { action: "update", tool, current: update.current, latest: update.latest },
    disabled: !connected, hint: connected ? null : OFFLINE_HINT,
  });
  switch (update.state) {
    case "available":
      return update.canUpdate
        ? { tool, name, versions, status: null, button: button("Update"), manual: null }
        : { tool, name, versions, status: { tone: "pend", text: "Update available", moving: false }, button: null, manual };
    case "queued":
      return { tool, name, versions, button: null, manual: null, status: { tone: "pend", moving: true,
        text: busy > 0 ? `Waiting for ${plural(busy, "job", "jobs")} to finish` : "Starting the update" } };
    case "updating":
      return { tool, name, versions, button: null, manual: null, status: { tone: "busy", text: "Updating…", moving: true } };
    case "failed":
      // A failed run is the case where the owner may need the manual way, so offer it too.
      return { tool, name, versions, status: { tone: "miss", text: update.summary, moving: false },
        button: update.canUpdate ? button("Try again") : null,
        manual: { ...manual, why: update.canUpdate ? "If it fails again, run it on the computer." : manual.why } };
  }
}

export function viewUpdates(updates: ToolUpdates, connected: boolean, busy: Partial<Record<Tool, number>>): UpdatesView {
  return {
    rows: tools.flatMap((tool) => {
      const update = updates.tools[tool];
      return update ? [row(tool, update, connected, busy[tool] ?? 0)] : [];
    }),
    automatic: { on: updates.automatic, disabled: !connected, hint: connected ? null : OFFLINE_HINT },
  };
}
