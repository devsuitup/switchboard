# Bulk session actions — design

Date: 2026-12-09 · Status: draft, awaiting approval

## Intent

Sessions pile up in the sidebar. The user cleans them up **by eye**: they scroll the
sidebar, recognise the rows they no longer want from their titles, and want to act on all
of them at once instead of one row at a time. The first two group actions are **Archive**
and **Delete**; more may come later, so adding one must be cheap.

Success: selecting a dozen rows across a couple of projects and archiving or deleting
them takes a few seconds and one confirmation.

## Goals

- Select several conversations directly in the sidebar, where the user already reads them.
- Run Archive or Delete on the whole selection with one confirmation.
- Report clearly what was done, what was set aside and why, and what failed.
- Leave room for further group actions without reworking the selection.

## Non-goals

- Filters or criteria-based selection (age, project, empty sessions). The existing
  "archive older" button stays as the criteria-based tool.
- Bulk actions on subagent rows (they are read-only today).
- Bulk actions in the grid view or the Archived settings page.
- Undo for Delete (deletion stays permanent, as today).

## Anti-goals (failure even if it "works")

- A plain click that no longer opens a session when nothing is selected.
- Losing the selection on every sidebar re-render (morphdom re-renders often).
- Bulk Delete removing a session that the single-row Delete would have refused.
- Bulk Delete stopping running sessions to delete them.

## Decisions taken with the user

1. **Selection gesture (option A):** Ctrl/Cmd+click toggles a row; Shift+click selects the
   range between the last clicked row (the anchor) and this one. As soon as one row is
   selected, every selectable row shows a checkbox.
2. **Delete with running sessions:** running sessions are **set aside**, not stopped. The
   result lists what was set aside and why.
3. **Implementation approach (option 1):** renderer only, reusing the existing archive
   batch and the existing per-session delete IPC.
4. **Selected rows hidden by a view change (option a):** when search or the archived
   toggle hides selected rows, they **stay selected and the action applies to the whole
   selection**. The bar says so (`5 selected · 2 hidden`), and **both confirmations
   (Archive and Delete) list every targeted session by name** before acting. This lets the
   user combine several searches into one clean-up.

## Approaches considered

| # | Approach | Trade-off | Outcome |
|---|---|---|---|
| 1 | Renderer-only: new selection module; Archive calls `archiveSessionRows`; Delete loops the existing `delete-session-preview` + `delete-session` IPC per row; actions declared in a small list | N IPC round trips for N rows (fine for dozens); every delete keeps today's guards unchanged | **Chosen** |
| 2 | New batch IPC `delete-sessions` in main | One round trip, but re-implements the delete guards (changed-while-checking race, merged parts, remote refusal) that have been fixed several times | Rejected: risk of regressions in irreversible code |
| 3 | Generic, configurable bulk-action framework | Overbuilt for two actions | Rejected: the declarative list in 1 covers extensibility |

## Behaviour

### Selection

- **Ctrl+click** (Cmd+click on macOS, where Ctrl+click is a right-click) on a session row toggles it and sets the anchor.
- **Shift+click** selects every *visible* selectable row between the anchor and the
  clicked row, in sidebar order, across project and slug groups. Rows hidden in collapsed
  groups or in a closed "+ N older" list are not included.
- **Once the selection is non-empty**, every selectable row shows a checkbox, and a plain
  click on a row toggles it instead of opening the session (so a stray click does not
  drop the selection). Clicks on the row's own buttons (pin, stop, archive…) keep their
  current behaviour.
- **Clearing:** the bar's × button, or Escape while focus is in the sidebar and no modal
  or context menu is open. The selection is also cleared after an action completes.
- **Selectable rows:** top-level conversation rows that have at least one group action
  today, i.e. the per-row Archive or Delete button is offered. Not selectable: subagent rows,
  plain-terminal rows (`session.type === 'terminal'`), rows under a missing project
  (`.project-group.missing`). *(Builder-check call.)*
- **Identity:** a selected conversation is remembered by the set of its part ids
  (`rowSessionIds`), and a rendered row is selected when any of its part ids is in the
  selection. A row whose id changes because a continuation part was added or re-merged
  therefore stays selected. *(Builder-check call.)*
- **Persistence:** the selection lives in memory and is checked against the session data
  (`sessionMap`), not the DOM. Rows hidden by search, a collapsed group or the archived
  toggle stay selected (decision 4). A conversation is dropped from the selection only when
  it no longer exists in the session data (deleted, moved out by a reload). The selection
  is not kept across restarts.

### Action bar

Shown at the bottom of the sidebar while the selection is non-empty. When some selected
rows are not visible, the count says so (`5 selected · 2 hidden`).

```
┌──────────────────────────────────────────────┐
│ 3 selected     [Archive] [Delete]        [×] │
└──────────────────────────────────────────────┘
```

Each button shows how many selected rows it applies to when that differs from the
selection (e.g. `Archive (2)`), and is disabled when it applies to none. Buttons are
disabled while an action runs.

### Archive

Calls the existing `archiveSessionRows(rows)` with the eligible rows (selected, not
already archived, not currently being archived). It already provides: a single
confirmation, stopping running processes first, refusals reporting, and the
"N sessions archived — Undo" notice. The one addition: for a bulk archive, its
confirmation lists every targeted session by name (decision 4); the single-row and
group-header archive confirmations stay as they are.

### Delete

1. **Eligibility (renderer pre-check),** exactly the conditions under which the per-row
   Delete button is offered (`session.type !== 'terminal' && !session.remoteAlias &&
   session.canLaunch !== false`, the Delete button's condition in `public/sidebar.js`); other
   rows are set aside with a reason. Then the same checks the button's handler does
   today: a row with a part running in this window or alive outside it is set aside with
   the existing reasons. Remote rows are set aside ("remote sessions cannot be deleted
   from here").
2. **Preview:** call `deleteSessionPreview` for each remaining row. A refusal (guard,
   unresolvable files) sets that row aside with the returned reason.
3. **One confirmation** (modal, danger style) summarising: number of conversations,
   total files on disk, total subagent transcripts, the list of rows to delete, and the
   list of rows set aside with their reason. The permanent-deletion warning and the
   "use Archive instead" hint from the single dialog are kept. If nothing is eligible,
   show the set-aside list as an error notice instead of a confirmation.
4. **Execution:** sequentially, `deleteSession(id, partIds)` per row, with the part ids from
   its preview. Per-row cleanup is the same as today's single delete (continuation choices,
   pending/dormant sessions, `sessionMap`, open terminals). One `loadProjects()` at the end.
5. **Report:** a single notice: "N sessions deleted", plus, when non-empty, the set-aside
   and failed rows with their reasons (failures include "changed while checking").

### Extensibility

Group actions are declared in one list, each entry:
`{ id, label, eligible(session) → true | reason string, run(rows) }`.
The action bar renders from this list. Adding an action = adding one entry.

## Constraints

- Delete keeps per-session guards in main (`delete-session-guard`, part-id equality check,
  remote refusal) — no new main-process code for this feature.
- The sidebar is re-rendered through morphdom; selection state must not live only in DOM
  classes.
- `public/app.js` cannot be evaluated whole in tests; the new module must be testable in
  isolation with jsdom (`test/dom-setup.js`).
- Code comments: at most a one-line pointer to a context doc (repo rule).
- Behaviour change → `CHANGELOG.md` entry under `## Unreleased`.

## Left to the builder

- Exact markup and styling of the checkbox and the action bar (follow existing sidebar
  styles; keyboard focusable, labelled for screen readers).
- Extracting today's inline per-row delete handler into a shared function used by both
  the row button and the bulk action, so the cleanup code exists once.
- Extracting the row-delete eligibility check (running here / alive elsewhere) the same way.
- File layout: a new session-selection module under public/ for selection state + action bar,
  loaded like the other `public/*.js` files; action definitions next to it or in
  `sidebar.js`.
- A context doc entry (`.ai/contexts/`) describing the selection and the action list, and
  its line in the orientation table of `.ai/shared-guidelines.md`.
- Tests: selection toggling, Shift ranges over visible rows only, reapply after re-render,
  Escape/× clearing, eligibility filtering, the delete batch (set-aside, failure, success
  paths) with stubbed `window.api`.
