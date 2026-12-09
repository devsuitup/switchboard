# Bulk Session Actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Select several conversations in the sidebar and Archive or Delete them all with one confirmation.

**Architecture:** Renderer only. A new `public/session-selection.js` holds the selection (one entry per conversation, keyed by its part ids) and resolves it against `sessionMap`. `public/sidebar.js` wires the gestures, paints checkboxes after each render, renders the action bar from a declarative action list, and runs the actions: Archive through the existing `archiveSessionRows`, Delete by looping the existing per-session preview/delete IPC.

**Tech Stack:** Electron renderer, plain browser JS (cross-file globals), morphdom, node:test + jsdom (`test/dom-setup.js`).

**Spec:** `docs/superpowers/specs/2026-12-09-bulk-session-actions-design.md`

## Global Constraints

- No main-process or `preload.js` change: Delete uses `window.api.deleteSessionPreview(id)` and `window.api.deleteSession(id, partIds)` per row.
- Bulk Delete never deletes a row the per-row Delete would not offer or would refuse; it never stops a session.
- Modifier for toggling: `metaKey` when `window.api.platform === 'darwin'`, else `ctrlKey`.
- Selectable rows: not a subagent row (`item.dataset.subagent` unset), `session.type !== 'terminal'`, not under `.project-group.missing`.
- Selection state never lives only in the DOM; it is reapplied after each `renderProjects`.
- Code comments: at most a one-line pointer to `.ai/contexts/session-selection.md`.
- User-visible strings in English, like the rest of the UI.
- `CHANGELOG.md` entry under `## Unreleased` (rules in `docs/changelog.md`).
- Run tests in the primary checkout if a worktree lacks native modules (`.ai/shared-guidelines.md`, Testing).

## Review Focus

1. A plain click with an empty selection must still open the session — test in Task 2.
2. A row whose id changes after a continuation part merges stays selected — test in Task 1.
3. Rows hidden by search are still acted on and listed by name in the confirmation — tests in Tasks 3 and 4.
4. A bulk delete where one row's `deleteSession` returns `{ ok: false }` still deletes the others and reports that row — test in Task 4.
5. Escape while a modal or the session context menu is open must not clear the selection — test in Task 2.

---

### Task 1: Selection state module

**Files:**
- Create: `public/session-selection.js`
- Modify: `public/index.html` (script tag before `sidebar.js`), `test/dom-setup.js` (evaluate it before `sidebar.js`)
- Test: `test/dom-session-selection.test.js`

**Interfaces:**
- Consumes: `rowSessionIds(session)` (`public/session-activity-dom.js`), global `sessionMap`.
- Produces (globals on `window`):
  - `sessionSelection.toggle(session): void`
  - `sessionSelection.add(sessions: Session[]): void`
  - `sessionSelection.has(session): boolean` — true when any of `rowSessionIds(session)` is in an entry
  - `sessionSelection.clear(): void`
  - `sessionSelection.size(): number` — entries still resolvable in `sessionMap`
  - `sessionSelection.sessions(): Session[]` — one session per entry, resolved via `sessionMap`, deduplicated; entries whose part ids are all absent from `sessionMap` are dropped
  - `sessionSelection.anchor: Session | null` — last toggled
  - `sessionSelection.onChange(cb: () => void): void`

- [ ] **Step 1: Write failing tests** in `test/dom-session-selection.test.js` using `setupSidebarDom()`:
  - `toggle adds then removes a conversation` — `toggle(A)` → `has(A)` true, `size()` 1; `toggle(A)` → false, 0.
  - `a row keeps its selection when a continuation part joins` — select `{sessionId:'A'}`; set `sessionMap` so the row is now `{sessionId:'B', mergedMemberIds:['A']}` under both ids → `has(rowB)` true, `sessions()` length 1.
  - `entries whose conversation vanished are dropped` — select A, `sessionMap.delete('A')` → `size()` 0.
  - `clear empties and notifies` — `onChange` callback called once on `clear()` after a selection.

- [ ] **Step 2: Run** `node --test test/dom-session-selection.test.js` — Expected: FAIL (`sessionSelection` undefined).
- [ ] **Step 3: Implement** the module: entries are `Set`s of part ids; `has`/`toggle` match by intersection with `rowSessionIds(session)`; `toggle` updates the entry's ids to the current `rowSessionIds` when present. Add the script tag and the `evalInWindow` line.
- [ ] **Step 4: Run** the test file — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidebar): add the session selection state`.

### Task 2: Gestures, checkboxes and repaint in the sidebar

**Files:**
- Modify: `public/sidebar.js` — `buildSessionItem` (≈2936), `rebindSidebarEvents` session-item loop (≈2494, `item.onclick`), end of `renderProjects` (after `paintProjectDeletionBusy`), a document `keydown` listener
- Modify: `public/style.css` — checkbox hidden unless `#sidebar-content.selecting`; `.session-item.selected` highlight
- Test: `test/dom-sidebar-selection.test.js`

**Interfaces:**
- Consumes: Task 1 `sessionSelection`.
- Produces: `paintSessionSelection(): void` (toggles `selecting` on `sidebarContent`, `.selected` + checkbox `checked` per row, then calls `renderSelectionBar()` if defined); `visibleSelectableItems(): HTMLElement[]` in DOM order — selectable `.session-item`s with no ancestor `.collapsed` and no ancestor whose `style.display === 'none'`.

- [ ] **Step 1: Write failing tests** (fixture: one project, rows A, B, C, D, plus a subagent of A):
  - `plain click opens when nothing is selected` — click `#si-A` → `openSession` called.
  - `ctrl-click selects without opening and shows checkboxes` — `click` with `ctrlKey:true` (non-darwin) → `has(A)`, `sidebarContent.classList.contains('selecting')`, no `openSession`.
  - `plain click toggles once a selection exists` — ctrl-click A, click B → both selected, no open.
  - `shift-click selects the visible range` — ctrl-click A, shift-click D with C's group collapsed → A, B, D selected, C not.
  - `subagent and terminal rows are not selectable` — ctrl-click on them → `size()` 0.
  - `selection survives a re-render` — select A, `renderProjects(...)` again → `#si-A` has `.selected` and a checked `.session-select-box`.
  - `Escape clears, except under a modal or the context menu` — with `.modal-overlay` present → still selected; without → cleared.
- [ ] **Step 2: Run** `node --test test/dom-sidebar-selection.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement.** `buildSessionItem` adds `<input type="checkbox" class="session-select-box" tabindex="-1" aria-label="Select session">` as the row's first child for selectable rows. In `item.onclick(e)`: modifier → `toggle`; `e.shiftKey` with an anchor → `add` the slice of `visibleSelectableItems()` between anchor and row; else if `size() > 0` → `toggle`; else existing behaviour. Call `paintSessionSelection()` at the end of `renderProjects` and from `sessionSelection.onChange`.
- [ ] **Step 4: Run** the test file and `node --test test/dom-sidebar*.test.js` — Expected: PASS, no regressions.
- [ ] **Step 5: Commit** `feat(sidebar): select sessions with ctrl/shift click`.

### Task 3: Action bar, action list, and bulk Archive

**Files:**
- Modify: `public/index.html` — `<div id="session-selection-bar" hidden></div>` right after `#sidebar-content`; same element in `INDEX_HTML` of `test/dom-setup.js`
- Modify: `public/sidebar.js` — `SESSION_GROUP_ACTIONS`, `renderSelectionBar()`, `archiveSessionRows(rows, olderRule, { listNames = false } = {})`
- Modify: `public/style.css` — bar styles
- Test: `test/dom-session-bulk-archive.test.js`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `SESSION_GROUP_ACTIONS: Array<{ id: string, label: string, eligible(session): true | string, run(rows: Session[]): Promise<void> }>` with ids `'archive'` and `'delete'` (delete's `run` is a stub calling `bulkDeleteSessions`, defined in Task 4); `renderSelectionBar(): void`.

- [ ] **Step 1: Write failing tests:**
  - `bar shows the count and hidden count` — select A, B; hide B's row via `searchMatchIds = new Set(['A'])` + re-render → bar text contains `2 selected · 1 hidden`.
  - `a button shows its own count when it differs` — A archived, B not → button text `Archive (1)`; with no eligible rows → `disabled`.
  - `bulk archive lists every row by name and archives them` — select idle A, B; click Archive → `.modal-overlay` text contains both summaries; confirm → `archiveSession` called for A and B; selection cleared; Undo notice present.
  - `cancel archives nothing and keeps the selection`.
  - `single-row archive of an idle row still has no dialog` — existing P1 behaviour unchanged (`listNames` defaults to false).
- [ ] **Step 2: Run** `node --test test/dom-session-bulk-archive.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement.** Bar: `N selected` (+ ` · H hidden` when `H = size() - visible selected > 0`), one button per action (`label` or `label (n)`), `×` button calling `clear()`; buttons disabled while an action runs. Archive `eligible`: `!session.archived && !archivingSessionIds.has(session.sessionId)` else a reason. With `listNames`, `archiveSessionRows` skips the no-dialog early return and adds one `[{ session, label }]` message part per row (label as in `showDeleteSessionDialog`). After `run`, `clear()`.
- [ ] **Step 4: Run** the test file plus `node --test test/dom-session-archive-undo.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidebar): archive the selected sessions at once`.

### Task 4: Bulk Delete

**Files:**
- Modify: `public/sidebar.js` — extract from the `.session-delete-btn` handler (≈2622): `sessionDeleteRefusal(session): string | null` and `forgetDeletedParts(partIds: string[]): void`; add `bulkDeleteSessions(rows: Session[]): Promise<void>`; the row handler uses the two extracted functions
- Test: `test/dom-session-bulk-delete.test.js`

**Interfaces:**
- Consumes: Tasks 1–3; `window.api.deleteSessionPreview`, `window.api.deleteSession`, `appConfirm`, `showAppNotice`, `loadProjects`.
- Produces: `bulkDeleteSessions(rows)`; Delete action `eligible` = button condition `session.type !== 'terminal' && !session.remoteAlias && session.canLaunch !== false`, reasons `remote sessions cannot be deleted from here` / `this session cannot be deleted from Switchboard`.

- [ ] **Step 1: Write failing tests** (stub `window.api` like `test/dom-delete-session-dialog.test.js`):
  - `running rows are set aside and listed with their reason` — A in `activePtyIds`, B idle → confirmation lists B to delete and A under "Set aside" with the existing "still running in this window" reason; confirm → `deleteSession` called for B only.
  - `a preview refusal sets the row aside` — preview for B returns `{ ok:false, error:'x' }` → B listed as set aside with `x`.
  - `confirmation totals files and subagents` — two previews `{transcripts:2, subagents:1}` → text contains `2 conversations`, `4 files on disk`, `2 subagent transcripts`, and the permanent-deletion warning.
  - `one failure does not stop the batch` — `deleteSession` returns `{ ok:false, error:'changed' }` for A, ok for B → both called, B forgotten from `sessionMap`, final notice lists A with `changed`; `loadProjects` called once.
  - `nothing eligible shows an error notice and no dialog`.
  - `cancel deletes nothing`.
  - `the single-row Delete button still works` — existing `test/dom-delete-session-dialog.test.js` passes.
- [ ] **Step 2: Run** `node --test test/dom-session-bulk-delete.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `bulkDeleteSessions`: eligibility → `sessionDeleteRefusal` → previews (sequential) → one `appConfirm({ danger: true, confirmLabel: 'Delete permanently', messageParts })` listing rows by name and set-aside rows with reasons → sequential `deleteSession(id, preview.partIds)` → `forgetDeletedParts` per success (`res.ok ? partIds : res.removedPartIds || []`) → one `loadProjects()` → one `showAppNotice({ id: 'bulk-delete', kind: setAside/failed ? 'error' : 'info', message })` with `N sessions deleted.` then the set-aside and failed lists → `clear()`.
- [ ] **Step 4: Run** the new file and `node --test test/dom-delete-session-dialog.test.js test/delete-session*.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(sidebar): delete the selected sessions at once`.

### Task 5: Docs, changelog, full gate

**Files:**
- Create: `.ai/contexts/session-selection.md` (selection identity and persistence, gestures, the action list and how to add an action, the delete eligibility rule and why it mirrors the button)
- Modify: `.ai/shared-guidelines.md` (orientation row: "Change multi-selection in the sidebar or its group actions"), `.ai/contexts/README.md` if it lists contexts, `CHANGELOG.md` (`## Unreleased` → `### New`)

- [ ] **Step 1:** Write the context doc and the orientation row; replace any explanatory code comment added in Tasks 1–4 by a one-line pointer to the context doc.
- [ ] **Step 2:** Add the changelog entry following `docs/changelog.md`.
- [ ] **Step 3: Run** `task check` — Expected: 0 lint errors, all tests pass, doc refs 0 failures.
- [ ] **Step 4: Commit** `docs(sidebar): document session multi-selection`.
