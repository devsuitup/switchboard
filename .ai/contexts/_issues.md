# Observations from writing the context docs

None are blockers; they're follow-ups worth picking up when adjacent work happens.

## Architecture

- **`main.js` remains large**. Handlers move out by context under `src/main/` (`app`, `bg-agents`, `browser`, `changes`, `cli`, `files`, `harnesses`, `integrations`, `projects`, `remote`, `schedules`, `session-index`, `shared`, `terminals`, `triggers`, `usage`, `viewer`) following [ADR 0005](../../docs/decisions/0005-main-process-context-layout.md); the MCP bridge is `src/main/integrations/mcp/mcp-bridge.js`.

- **No subagent-observability module** — the feature is implemented across `session-cache.js` (indexing), `main.js` (IPC handlers), `public/sidebar.js` (rendering), `public/jsonl-viewer.js` (transcript). The context doc cross-references the pieces.

## IPC surface

- **Inconsistent return shapes**: some IPCs return `{ok: true}`, others return raw values, others return `{error: '...'}` on failure with no `ok` field. No canonical contract. Example: `remap-project` returns `{ok: true}` or `{code, error}` (for example `code: 'target-missing'`) — no `ok: false` discriminator. The preload bridge forwards the result; the sidebar reads `error` and uses `code` for the notice and Refresh action. (`read-file-for-panel` returns `{ ok: false, error: 'binary file', reason: 'binary' }` for binary files.)

- **`updater-event` polymorphism** (`onUpdaterEvent` in `preload.js`): one event channel covers eight subtypes. Different from the per-event `onSubagentSpawned/Completed` pattern. Consider a consistent event shape when next touching the updater.

## session-cache

- **`cacheGetByFolder` (`session-index-store.js`) is `SELECT *`** — convenient for additions but means any new column lands in every consumer's payload silently. Probably fine; just be aware.

- **`refreshFolder(folder, opts)` has no force-header-only or force-full-read option**. Claude folders normally use display-header reads for cached files and full reads for new files, with full-read exceptions for retries, pinned-mtime size changes and message recounts. Prefixed harness folders use `refreshHarnessFolder` and the adapter reader. A manual cache-bust still has no caller-controlled read-mode knob.

## schedule-runner

- **No explicit DST policy**. Local-time cron skips a nonexistent 02:30 at spring-forward and can match both occurrences at fall-back; the running-task guard can suppress the second launch. Watching `new Date().getTimezoneOffset()` would detect an offset change, but a scheduling policy is still needed.

- **Hand-rolled cron parser** has no `@daily`/`@hourly` aliases. Most users won't notice but it's surprising vs other cron implementations.

- **`runningTasks` is an in-memory Set keyed by `<folder>:<slug>`** (`startScheduler`, `src/main/schedules/schedule-runner.js`) — each scheduler instance guards its own running tasks.

- **No `kill timeout`** on ordinary scheduled child processes. A schedule that runs forever (or hangs on a permission prompt with an explicitly configured `acceptEdits`) keeps its running-task slot until completion. `runScheduleCommand` does not spawn these children with `detached: true`.

## viewer-panel

- **`viewer-panel.js` constructor takes 9+ opts**. Could benefit from a builder or named-option grouping (clipboard, save, delete) but the current shape is workable.

- **No way to switch language mode after `open()`** — `language: 'auto'` infers from the file extension when `_createEditor` first builds the editor. Later `open()` calls reuse it and `_setDocument` replaces the text without reconfiguring the language; opening a `.md` file after another language can leave the old mode.

- **`format` JSON-line joiner uses `\n---\n` as separator** — not valid JSON, intentional. Documented in the context doc, but a reader unfamiliar with the choice may file a bug. Formatting participates in undo: `_format` dispatches a whole-document change through CodeMirror's history. Reformatting identical text is a no-op; invalid JSON/JSONL is left unchanged. Opening another file or reloading a clean buffer resets history through `_setDocument` in `public/viewer-panel.js`; see `test/viewer-panel-undo.test.js`.

## subagent-observability

- **The "Resume in terminal anyway" escape hatch is a footgun by design** — re-resuming a completed subagent can corrupt context. There is no confirmation specific to this action: `openSession` reaches `resolveResumeSession` and `guardResume`, whose dialogs cover continuation choices and sessions live elsewhere. A subagent-specific confirmation would prevent accidental clicks.

- **No persistence of which subagent transcripts the user has "seen"** — every reload shows them as fresh. Could be tracked via `localStorage` for a "new" badge.

- **Watch leak risk on rapid open/close** — `drainViewerWatches` runs on viewer replacement and close, but asynchronous Agent-block expansion and watch registration can still be in flight. Whether rapid switching leaves watches tailing hidden transcripts is worth profiling.

## Tests

- **No test joins `startScheduler` to a real spawn** — `test/schedule-catch-up.test.js` drives `startScheduler` (`src/main/schedules/schedule-runner.js`) with a stub `runCommand`; `main.js`'s `runScheduleCommand` is exercised with stubbed spawns (e.g. `test/run-schedule-now-result.test.js`, `test/schedule-live-resume.test.js`) and, on Windows, with a real shell (`test/schedule-launch-windows.test.js`).
- **Worktree dependencies can be incomplete** — the shared rules prescribe a `node_modules` junction to the primary checkout and testing in that checkout ([shared-guidelines.md](../shared-guidelines.md), invariant #3 and "Testing").

## Build pitfalls

- Building or replacing the installed app while it runs: see [shared-guidelines.md](../shared-guidelines.md) invariants #2 and #6, which hold the current rule.

## Security

- **`clipboard-write-text` accepts any string from any renderer** — fine given the single-renderer, single-user threat model, but worth a sentence in the security model doc if one exists.
- **`remap-project` validates `newPath` via `lstatSync` (no symlink follow)** and requires a directory.
