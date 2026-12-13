import { emptyLoadout, type LoadoutSkill } from "@pitwall/protocol";
import { pwaHead } from "../pwa/index.ts";
import { page } from "../material/shell.ts";
import { json } from "../../util.ts";
import { client } from "./client.ts";
import { LoadoutState, applyEdit, bodyOf, viewLoadout, type Draft, type Edit } from "./model.ts";
import { renderLoadout, renderNoComputers } from "./render.ts";
import { style } from "./style.ts";
import { viewUpdates } from "./updates.ts";

type Rendered = { ok: true; html: string } | { ok: false; status: 409 | 422; error: string };

/** Applies the page's edit to its draft and renders the result for the computer in `raw`. */
function render(raw: unknown, draft?: Draft, edit?: Edit, resolved?: LoadoutSkill): Rendered {
  const state = LoadoutState.parse(raw);
  if (state.daemon === null) return { ok: true, html: renderNoComputers() };
  const saved = state.saved?.loadout ?? emptyLoadout;
  if (draft && draft.base !== saved.revision) {
    return { ok: false, status: 409, error: "This loadout was saved from another page. Showing the latest. Your unsaved changes here were cleared." };
  }
  let current: Draft = draft ?? { base: saved.revision, loadout: bodyOf(saved), restore: [] };
  if (edit) {
    const edited = applyEdit(current, edit, { saved, status: state.status, resolved });
    if (!edited.ok) return { ok: false, status: 422, error: edited.error };
    current = edited.draft;
  }
  const view = viewLoadout({
    daemons: state.daemons, daemon: state.daemon, saved, restore: state.saved?.restore ?? [], savedAt: state.saved?.savedAt ?? null,
    status: state.status, draft: current, running: state.running, now: Date.now(),
  });
  const updates = state.status?.toolUpdates;
  return { ok: true, html: renderLoadout(view, updates && viewUpdates(updates, view.computer.connected, state.busy)) };
}

export function loadoutPage(raw: unknown): Response {
  const rendered = render(raw);
  return page({ title: "Loadout", current: "loadout", live: true, head: pwaHead, style, script: client,
    body: `<p id="loadout-notice" class="notice" role="status" aria-live="polite"></p><div id="loadout">${rendered.ok ? rendered.html : ""}</div>` });
}

export function loadoutFragment(raw: unknown, draft?: Draft, edit?: Edit, resolved?: LoadoutSkill): Response {
  const rendered = render(raw, draft, edit, resolved);
  if (!rendered.ok) return json({ error: rendered.error }, rendered.status);
  return new Response(rendered.html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
