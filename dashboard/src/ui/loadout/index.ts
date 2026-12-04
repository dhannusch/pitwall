import { page } from "../material/shell.ts";

/** The Loadout page. P12 replaces this body with the setup grid from docs/mockups/floor/loadout. */
export function loadoutPage(): Response {
  return page({ title: "Loadout", current: "loadout",
    body: `<h1>Loadout</h1><p class="muted">What Claude Code and Codex get on each computer: shared instructions, skills, MCP servers and defaults. Setting it up from here arrives in the next release.</p>` });
}
