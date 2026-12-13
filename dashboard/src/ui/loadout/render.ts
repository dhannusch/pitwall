import { noComputers } from '../material/empty.ts';
import type { Tool } from "@pitwall/protocol";
import { esc } from "../floor/html.ts";
import type { DiffLine } from "./diff.ts";
import type { UpdateRow, UpdatesView } from "./updates.ts";
import { chips, toolNames, tools, type Action, type Cell, type Drift, type EditorKey, type Group, type LoadoutView, type Picker, type Row } from "./model.ts";

const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const plus = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const enter = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 5v6a4 4 0 0 1-4 4H5m4-4-4 4 4 4"/></svg>';
const json = (value: unknown) => esc(JSON.stringify(value));
const chip = (tool: Tool) => `<span class="chip ${tool}" aria-hidden="true">${chips[tool]}</span>`;
const changeText = { add: "Unsaved addition.", update: "Unsaved change.", remove: "Unsaved removal." } as const;

function action(a: Action, focus: string, adds = false): string {
  const target = "edit" in a
    ? `data-edit="${json(a.edit)}"`
    : `data-open="${a.open}" aria-controls="editor-${a.open}" aria-expanded="false"`;
  return `<button type="button" class="small${adds ? " add" : ""}" ${target} data-focus="${esc(focus)}" aria-label="${esc(a.name)}">${adds ? plus : ""}${esc(a.label)}</button>`;
}

function cell(c: Cell): string {
  return `<div class="cell tone-${c.tone}"><span class="cell-tool">${chip(c.tool)}<span class="sr-only">${toolNames[c.tool]}: </span></span><span class="led"></span>
    <span class="cell-text"><span class="cell-label">${esc(c.label)}</span><span class="cell-detail${c.mono ? " mono" : ""}" title="${esc(c.detail)}">${esc(c.detail)}</span></span></div>`;
}

const marks = { same: "", add: "+", del: "-" } as const;
const spoken = { same: "", add: '<span class="sr-only">Added: </span>', del: '<span class="sr-only">Removed: </span>' } as const;
const diffLine = (line: DiffLine) => line.kind === "gap"
  ? `<div class="diff-gap">${line.hidden} unchanged ${line.hidden === 1 ? "line" : "lines"}</div>`
  : `<div class="diff-line ${line.kind}"><span class="n">${line.line ?? ""}</span><span class="m" aria-hidden="true">${marks[line.kind]}</span><span class="t">${spoken[line.kind]}${esc(line.text)}</span></div>`;

function drift(d: Drift, row: string): string {
  const keep = d.keep ? `<button type="button" class="small primary" data-edit="${json(d.keep)}" data-focus="${esc(`${row}|keep|${d.tool}`)}" aria-label="Keep the ${toolNames[d.tool]} text for both tools">Keep for both tools</button>` : "";
  return `<div class="drift"><div class="drift-head"><p class="drift-note"><span class="led tone-warn"></span><span><span class="mono">${esc(d.file)}</span> ${esc(d.note)}</span></p>
    <div class="drift-actions"><button type="button" class="small" data-edit="${json(d.restore.edit)}" data-focus="${esc(`${row}|restore|${d.tool}`)}">${esc(d.restore.label)}</button>${keep}</div></div>
    ${d.diff ? `<div class="diff" role="group" aria-label="${esc(`Changes in ${d.file}`)}">${d.diff.map(diffLine).join("")}</div>` : ""}</div>`;
}

const editorActions = (key: EditorKey, submit: string | null, hint = "") =>
  `<div class="editor-actions">${hint ? `<p class="hint">${hint}</p>` : ""}<button type="button" class="small" data-close="${key}" data-focus="close|${key}">${submit ? "Cancel" : "Done"}</button>${submit ? `<button type="button" class="small primary" data-submit="${key}" data-focus="submit|${key}">${submit}</button>` : ""}</div>`;
const messages = (key: EditorKey) => `<p class="editor-error" data-error="${key}" role="alert"></p><p class="editor-status" data-status="${key}" role="status"></p>`;

function picker(p: Picker): string {
  const options = p.choices.map((c) => `<option value="${esc(c.value)}"${c.value === p.value ? " selected" : ""}>${esc(c.label)}</option>`).join("");
  return `<label class="field picker"><span class="picker-tool">${chip(p.tool)}${toolNames[p.tool]}</span><span class="select"><select id="default-${p.tool}-${p.field}" data-default data-tool="${p.tool}" data-field="${p.field}" data-focus="default|${p.tool}|${p.field}">${options}</select>${chevron}</span></label>`;
}

function rowEditor(row: Row, view: LoadoutView): string {
  if (row.editor === "instructions") {
    // The parser drops one newline right after <textarea>, so text that starts with a blank line survives.
    return `<div class="editor" id="editor-instructions" data-editor="instructions" hidden><label class="field">Shared instructions<textarea id="instructions-text" rows="9" spellcheck="true">\n${esc(view.instructions)}</textarea></label>
      ${messages("instructions")}${editorActions("instructions", "Done", "New jobs get this text in CLAUDE.md and AGENTS.md.")}</div>`;
  }
  if (row.editor === null || row.pickers.length === 0) return "";
  return `<div class="editor" id="editor-${row.editor}" data-editor="${row.editor}" hidden><div class="pickers">${row.pickers.map(picker).join("")}</div>${messages(row.editor)}${editorActions(row.editor, null)}</div>`;
}

function rowHtml(row: Row, index: number, view: LoadoutView): string {
  const id = `row-${index}`;
  return `<article class="item${row.change ? " pending" : ""}" data-row="${esc(row.key)}" aria-labelledby="${id}">
    <div class="item-grid"><div class="item-name"><div class="item-title"><div class="name-line"><h4 id="${id}"${row.mono ? ' class="mono"' : ""}>${esc(row.name)}</h4>${row.meta ? `<span class="key">${esc(row.meta)}</span>` : ""}${row.change ? `<span class="sr-only">${changeText[row.change]}</span>` : ""}</div>
    <p class="about">${esc(row.about)}</p></div><div class="item-actions">${row.actions.map((a) => action(a, `${row.key}|${a.label}`)).join("")}</div></div>
    ${tools.map((tool) => cell(row.cells[tool])).join("")}</div>
    ${row.drift.map((d) => drift(d, row.key)).join("")}${rowEditor(row, view)}</article>`;
}

function groupEditor(group: Group, computer: string): string {
  if (group.id === "skills") {
    return `<div class="item editor-tile" id="editor-skill" data-editor="skill" hidden><div class="editor">
      <label class="field">GitHub folder URL<input id="skill-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://github.com/owner/repo/tree/main/skills/name"></label>
      ${messages("skill")}${editorActions("skill", "Pin skill", `${esc(computer)} pins the folder to one commit. Pitwall never runs its install scripts.`)}</div></div>`;
  }
  if (group.id === "servers") {
    return `<div class="item editor-tile" id="editor-server" data-editor="server" hidden><div class="editor"><div class="field-grid">
      <label class="field">Name<input id="server-name" type="text" autocomplete="off" spellcheck="false" placeholder="playwright"></label>
      <label class="field">Executable<input id="server-command" type="text" autocomplete="off" spellcheck="false" placeholder="npx"></label>
      <label class="field wide">Arguments, one per line<textarea id="server-args" rows="3" spellcheck="false" placeholder="@playwright/mcp@0.0.41"></textarea></label></div>
      ${messages("server")}${editorActions("server", "Add server", "An executable and its arguments, with no shell line and no secrets. Each new job starts its own copy.")}</div></div>`;
  }
  return "";
}

function groupHtml(group: Group, view: LoadoutView, start: number): string {
  const empty = group.id === "skills" && group.rows.length === 0 ? '<p class="empty-state">No skills yet. Add one from a public GitHub folder.</p>' : "";
  return `<section class="group" aria-labelledby="group-${group.id}"><div class="group-head"><h3 id="group-${group.id}">${group.title} <span class="section-count">${group.count}</span></h3>${group.add ? action(group.add, `add|${group.id}`, true) : ""}</div>
    ${groupEditor(group, view.computer.name)}${group.rows.map((row, i) => rowHtml(row, start + i, view)).join("")}${empty}</section>`;
}

const tiles = [
  { key: "synced", label: "In sync", tone: "ok" },
  { key: "edited", label: "Edited on this computer", tone: "warn" },
  { key: "install", label: "Install on save", tone: "pend" },
] as const;

const copyIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>';

function updateRow(row: UpdateRow): string {
  const status = row.status ? `<p class="update-status tone-${row.status.tone}${row.status.moving ? " moving" : ""}"><span class="led" aria-hidden="true"></span>${esc(row.status.text)}</p>` : "";
  const button = row.button
    ? `<button type="button" class="small primary" data-focus="update-${row.tool}" data-tool-update="${json(row.button.action)}"${row.button.disabled ? ` disabled aria-describedby="update-hint-${row.tool}"` : ""}>${esc(row.button.label)}</button>`
    : "";
  const hint = row.button?.hint ? `<p class="update-hint" id="update-hint-${row.tool}">${esc(row.button.hint)}</p>` : "";
  const manual = row.manual
    ? `<details class="update-manual" data-preserve="manual-${row.tool}"><summary>Update manually</summary><div class="update-manual-body"><p>${esc(row.manual.why)}</p>
      ${row.manual.command
        ? `<div class="command"><code>${esc(row.manual.command)}</code><button type="button" class="small" data-copy="${esc(row.manual.command)}" data-focus="copy-${row.tool}" aria-label="Copy the ${esc(row.name)} update command">${copyIcon}<span data-copy-label>Copy</span></button></div>`
        : `<p><a href="${row.manual.docs}" target="_blank" rel="noopener noreferrer">See how to update ${esc(row.name)} ↗</a></p>`}</div></details>`
    : "";
  return `<li class="update-row" data-update-tool="${row.tool}" aria-labelledby="update-name-${row.tool}">
    <div class="update-line"><div class="update-what">${chip(row.tool)}<div><h3 id="update-name-${row.tool}">${esc(row.name)}</h3><p class="update-versions mono">${esc(row.versions)}</p></div></div>
    <div class="update-action">${status}${button}</div></div>${hint}${manual}</li>`;
}

/** The Tool updates card: one row per tool with an update, then the automatic-update switch. */
function updatesCard(view: UpdatesView): string {
  const rows = view.rows.length ? `<ul class="update-list">${view.rows.map(updateRow).join("")}</ul>` : '<p class="update-none">Claude Code and Codex are up to date.</p>';
  const auto = view.automatic;
  return `<section class="well tool-updates" id="tool-updates" aria-labelledby="tool-updates-title">
    <h2 id="tool-updates-title">Tool updates</h2>${rows}
    <label class="update-auto"><span class="update-auto-text"><strong id="automatic-label">Update automatically</strong>
      <small>Keep Claude Code and Codex current when Pitwall can update them itself. Updates wait until no job is using the tool.${auto.hint ? ` ${esc(auto.hint)}` : ""}</small></span>
      <input class="toggle" type="checkbox" role="switch" data-automatic data-focus="automatic-updates"${auto.on ? " checked" : ""}${auto.disabled ? " disabled" : ""}></label>
  </section>`;
}

/** The page body for one computer. Every owner and daemon string is escaped here. */
export function renderLoadout(view: LoadoutView, updates?: UpdatesView): string {
  const checked = view.checkedAt
    ? `Checked <time datetime="${view.checkedAt.toISOString()}" data-local>${esc(view.checkedAt.toUTCString())}</time>.`
    : "Not checked yet.";
  const options = view.daemons.map((d) => `<option value="${esc(d.id)}"${d.id === view.computer.id ? " selected" : ""}>${esc(d.name)}${d.connected ? "" : " · Offline"}</option>`).join("");
  let index = 0;
  const groups = view.groups.map((group) => {
    const html = groupHtml(group, view, index);
    index += group.rows.length;
    return html;
  }).join("");
  return `<div class="loadout" data-daemon="${esc(view.computer.id)}" data-name="${esc(view.computer.name)}" data-changed="${view.changed}" data-draft="${json(view.draft)}">
  ${view.notices.map((n) => `<p class="notice tone-${n.tone}">${esc(n.text)}</p>`).join("")}
  <header class="overview"><div><h1 id="page-title">Loadout</h1><p class="lede">What Claude Code and Codex get on this computer. ${checked}</p></div>
    <label class="computer"><span>Computer</span><span class="select"><span class="led tone-${view.computer.connected ? "ok" : "warn"}"></span><select id="computer" data-focus="computer">${options}</select>${chevron}</span></label></header>
  <p class="lede"><a href="/logins?daemon=${encodeURIComponent(view.computer.id)}">Check tool sign-ins →</a></p>
  ${updates ? updatesCard(updates) : ""}
  <section class="tiles" aria-label="Summary">${tiles.map((t) => `<div class="tile count tone-${t.tone}"><span class="count-label"><span class="led"></span>${t.label}</span><span class="figure">${view.counts[t.key]}</span></div>`).join("")}</section>
  <section class="well items" aria-labelledby="items-title"><h2 id="items-title" class="sr-only">Items by tool</h2>
    <div class="items-head" aria-hidden="true"><span>Item</span>${tools.map((tool) => `<span class="tool-head">${chip(tool)}<b>${view.tools[tool].name}</b>${view.tools[tool].version ? `<span class="mono">${esc(view.tools[tool].version!)}</span>` : ""}</span>`).join("")}</div>
    ${groups}</section>
  ${view.bar.shown ? `<div class="bar" role="region" aria-label="Save and apply"><p class="scope" id="scope">${esc(view.bar.scope)}</p>
    <button type="button" id="save" class="primary save${view.bar.busy ? " busy" : ""}" data-focus="save" aria-describedby="scope"${view.bar.disabled ? " disabled" : ""}>${esc(view.bar.label)}<kbd aria-hidden="true">${enter}</kbd></button></div>` : ""}
</div>`;
}

export const renderNoComputers = () => noComputers("Loadout", "Choose what Claude Code and Codex get on each computer.");
