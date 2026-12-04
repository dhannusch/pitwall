# Loadout proposal

Review at http://127.0.0.1:4173/loadout/.

This is a local interactive prototype with fictional data. It writes no configuration, installs nothing and contacts no computer. Reloading resets the demo.

## Design

Visual thesis: keep the approved Pitwall identity, calm settings rows and neutral charcoal dark surfaces.

Content plan: computer selection, four setup sections, a save action and a status column. Instructions come first. The status explains the scope of a save.

Interaction thesis: immediate tab switching, clear hover and focus feedback, and a visible hand-edit review. Avoid ornamental movement in a settings surface.

## Proposed behavior

- Each computer has its own saved loadout and revision. An offline computer cannot apply changes. Its saved setup stays visible in the eventual implementation.
- Instructions are shared between Claude Code and Codex. The preview names the native instruction files. Implementation must settle their supported scope and discovery with the installed CLIs before choosing destinations. Never overwrite a project's existing instructions silently.
- Skills come from public GitHub folders. Resolve a folder URL to an immutable commit, inspect the package, and show its revision before applying. Store one package and expose it to both tools. Do not execute installation hooks. Reject path traversal, escaping symlinks and oversized packages. The preview only adds a pending sample row; it does not resolve or approve a package.
- Local MCP servers have a name, executable and argument list. No shell string or secret fields. Both tools retain Pitwall's per-job ask and note bridge. Native command execution happens only when a job connects to the configured server.
- Model and effort defaults apply to future Pitwall jobs. Empty fields preserve the current Pitwall behavior. Validate supported values with the installed CLIs. The preview only shows the current permission profile. P12 still needs explicit, accurately named permission choices before completion; do not imply a shared read-only guarantee that both tools cannot enforce.
- Running jobs keep the configuration they started with. Do not modify shared assets in place while a job uses them. Use immutable revisions and hold references for active jobs.
- Detect drift at daemon start and on save. A stale dashboard revision must fail safely and refresh the review. Show changed files and a diff before overwriting them.
- Keeping an instruction edit adopts the selected text as shared instructions for both tools. Restoring replaces the edited managed copy with the saved text. If both native files differ, require a choice of source. Preserve a recoverable backup before replacement.
- Existing unmanaged files require a specific adopt or replace decision. Removing a managed skill removes only Pitwall's owned reference. Leave unrelated files and login storage alone.

## Convergence contract

Record the desired revision, per-file previous hash, desired hash and apply progress durably. Use temporary files and atomic replacement. Recheck ownership and hash before each write. A repeated save or a restart after interruption converges to the same desired revision without repeated writes. Conflicting hand edits pause that item for review rather than getting overwritten during recovery. Report applied, drifted or failed status per computer back to the dashboard.

Protocol schemas, file convergence and driver configuration are implementation work after design agreement. Required P12 checks remain the repeated-apply and interrupted-apply tests plus a fresh-container run with two skills and one MCP server used by both tools.

## Verification

JavaScript syntax passes. Browser review covered all four sections, simulated drift, keeping the edit, saving, and loaded images. At 390px, light instructions and dark tool defaults have no horizontal page overflow. Desktop light was checked at 1280px. Captures are in `screenshots/`. Additional controls simulate setup only. No actual package fetch or daemon write has been tested.
