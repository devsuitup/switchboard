---
covers:
  - "public/index.html"
  - "public/session-selection.js"
  - "public/sidebar.js"
  - "public/style.css"
  - "test/dom-session-bulk-archive.test.js"
  - "test/dom-session-bulk-delete.test.js"
  - "test/dom-session-selection.test.js"
  - "test/dom-sidebar-selection.test.js"
---

# Sidebar multi-selection and group actions

Select conversations in the sidebar, then Archive or Delete them in one go.
Renderer only: Archive reuses `archiveSessionRows`, Delete loops the existing
`delete-session-preview` / `delete-session` IPC per row, so main's guards are
unchanged. Spec: `docs/superpowers/specs/2026-12-09-bulk-session-actions-design.md`.

## Selection state

`public/session-selection.js` (`window.sessionSelection`) keeps an in-memory
list of entries, each a Set of part ids. A row is selected when any of its
`rowSessionIds` is in an entry, so a row whose id changes (a continuation part
added or re-merged) stays selected. Entries resolve through `sessionMap`, not
the DOM: a conversation leaves the selection only when `sessionMap` no longer
has it. The sidebar re-renders through morphdom, so `paintSessionSelection`
reapplies the classes and checkboxes after each render. Nothing is persisted
across restarts.

Selectable: top-level conversation rows (`isSelectableItem`). Not selectable:
subagent rows, plain terminals, rows under a missing project. Hidden and
missing-project rows are kept out of the selection.

## Gestures

- Ctrl/Cmd+click toggles a row and sets the anchor; Shift+click selects the
  visible selectable rows between the anchor and the click
  (`visibleSelectableItems`, `handleSessionSelectClick`).
- Shift ranges skip rows hidden by any collapse mechanism: an ancestor
  `.collapsed`, a collapsed project or worktree header whose rows are hidden as
  siblings, or an inline `display:none`.
- With a non-empty selection every selectable row shows a `.session-select-box`
  checkbox and a plain click toggles instead of opening. Clicks on a row's own
  buttons keep their behaviour.
- Escape clears the selection only when no modal or context menu is open and
  focus is on the body (or null) or inside `#sidebar`. It never clears from a
  terminal or from an input outside the sidebar. The bar's x button also clears.

## Bar and tabs

`renderSelectionBar` fills `#session-selection-bar` from
`SESSION_GROUP_ACTIONS`. It shows `N selected`, plus `· M hidden` when selected
rows are not in the DOM (search, archive toggle, collapsed groups). Each action
button shows its own count when it differs from the selection and is disabled at
zero or while an action runs. The selection survives tab switches; the bar is
shown only while `#sidebar-content` is displayed (`app.js` calls
`renderSelectionBar` on a tab switch).

## Actions

`SESSION_GROUP_ACTIONS` is a list of `{ id, label, eligible(session), run(rows) }`;
`eligible` returns `true` or a reason string. To add an action, add an entry:
the bar, counts and busy state come from the list. `runSessionGroupAction`
passes the whole selection to `run`, so an action decides what to set aside and
reports why.

### Archive

`run` calls `archiveSessionRows(rows, ..., { listNames: true })` with the
eligible rows. The confirmation lists every targeted session by name, because
selected rows may be hidden. One live background-job row makes the archive plan
refuse the whole batch and the selection is kept, as for the group-header
archive. Otherwise the selection is cleared when the archive persist finishes,
including when a persist fails: failures are reported per row.

### Delete

`bulkDeleteSessions` receives the whole selection, so ineligible rows are listed
under "Set aside" with a reason (nothing is stopped). Eligibility mirrors the
per-row Delete button: `sessionDeleteRefusal` applies the button's condition
(not a terminal, not remote, `canLaunch !== false`) and then the live check of
the button's handler (a part running in this window or alive elsewhere). The
reasons are the same as the single-row ones. Then `deleteSessionPreview` per
remaining row; a refusal sets that row aside. One danger confirmation lists the
rows to delete and those set aside, with file and subagent totals. If nothing is
eligible, the set-aside list is shown as an error notice.

Execution is sequential. Each row's live check is redone just before its
`deleteSession`, since a session may have started during the confirmation. A
"changed while checking" refusal from main is reported as a failure.
`forgetDeletedParts` does the per-row cleanup shared with the single delete
(continuation choices, pending sessions, `sessionMap`, open terminals). One
`loadProjects()` runs at the end and one notice reports deleted, set aside and
failed rows.

## Tests

`test/dom-session-selection.test.js` (state), `test/dom-sidebar-selection.test.js`
(gestures, checkboxes, Escape, bar), `test/dom-session-bulk-archive.test.js`,
`test/dom-session-bulk-delete.test.js` (set-aside, failure and success paths with
a stubbed `window.api`).
