# Floor redesign options

The owner requested a modern SaaS design and clearer concurrency before approving P9. These prototypes replace the old visual direction for review. The real P9 branch remains unmerged.

Open [the option switcher](http://127.0.0.1:4173/v2/). All data is fictional. Six jobs are active at once: three on Claude Code and three on Codex. One Claude Code job needs input. Two more jobs are completed.

Every active job gets its own visible row or card, with its tool, hiring agent, task, latest action and elapsed time. Plan usage appears once per tool, separate from individual jobs. The same official tool icons are used in all directions. Their sources are recorded in `dashboard/src/ui/floor/assets/README.md`.

## Design plan

The primary task is to find active jobs, spot questions and inspect a job without losing the rest of the floor. The visual thesis is a precise, calm workspace with clear job identity and restrained color. One system sans family keeps the working surface familiar. Tabular numerals support comparing elapsed time. Tool names and job ids remain explicit.

### Workspace

White `#ffffff`, canvas `#f7f8fa`, ink `#202632`, muted `#606b7a`, line `#e6e9ee`, blue `#315cda`.

Persistent navigation, compact plan strip, searchable job table and a selected-job inspector. Left alignment and stable columns support scanning six concurrent jobs. This is the default recommendation for frequent use.

```text
navigation | heading and plan windows
           | filters and search          | selected job
           | one row per active job      | activity and details
```

### Board

White `#ffffff`, canvas `#f6f8f7`, ink `#20342f`, muted `#60736d`, line `#dfe7e3`, teal `#16705b`.

A compact navigation rail, full-width plan strip and columns for running, needs input and completed. One card is one job. Selecting a job opens a detail dialog. Columns stack on phones.

```text
rail | heading and plan windows
     | running jobs | needs input | completed jobs
```

### Monitor

Canvas `#101722`, panel `#172130`, ink `#edf2f8`, muted `#a6b4c8`, line `#2b384b`, blue `#7cb3ff`.

A horizontal app shell, plan readings across the top, separate tool lanes with three active jobs each, and a persistent selected-job inspector. Designed for watching parallel work. The count belongs to each lane; the card belongs to a single job.

```text
navigation and workspace
plan windows
Claude Code: 3 jobs | Codex: 3 jobs | selected job
```

## Interaction plan

Search and tool filters reduce the visible jobs. State tabs switch active, attention and completed jobs. Selection reveals job details; Board uses a keyboard-accessible dialog. The sample stop action asks for confirmation and only changes that sample job. Advance demo completes one job while the other jobs continue. Theme and width controls live in the review toolbar.

Motion communicates selection, dialog entry and meter changes. There are no perpetual decorative loops. Reduced motion is supported. Text, counts and status remain readable without color. Empty filters offer a clear reset action.

The plan was checked against the rejected implementation: the tool card no longer contains the jobs. Job identity is the primary visual unit, so increasing concurrency adds distinct rows or cards rather than a longer tool card.

## Review evidence

Twelve browser screenshots cover all three options in light and dark at desktop and phone widths. The browser viewport override produced actual iframe CSS widths of 1309 and 354 pixels; no horizontal overflow was found. Search, tool filtering, empty-state reset, job selection, phone job details, stop confirmation/cancellation and independent demo completion were checked. The server is the existing detached preview helper.

[Compare the three layouts](screenshots/comparison.jpg). The options remain prototypes with fictional data. Pick or revise a direction before the real dashboard changes.
