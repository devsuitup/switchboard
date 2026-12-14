---
covers:
  - "claude-auth.js"
  - "delete-session-target.js"
  - "public/utils.js"
  - "src/main/terminals/stop-process-tree.js"
  - "public/session-projection-diagnostics.js"
  - "src/main/projects/last-known-projects.js"
  - "main.js"
  - "preload.js"
  - "public/archived-manager.js"
  - "public/activity-trace.js"
  - "src/main/app/main-error-handlers.js"
  - "src/main/shared/diagnostic-files.js"
  - "src/main/shared/activity-trace.js"
  - "src/main/shared/ipc-path-validator.js"
  - "src/main/shared/resolve-path-on-disk.js"
  - "src/main/terminals/pre-launch-cmd-guard.js"
  - "src/main/terminals/pty-ops.js"
  - "src/main/triggers/trigger-renderer-bridge.js"
  - "src/main/terminals/windows-job-helper.js"
  - "src/main/shared/clean-env.js"
  - "worktree-delete.js"
---

# Context: ipc-bridge


**Purpose**: The trust boundary between the Electron main process (Node, full filesystem) and the
renderer (Chromium, sandboxed). The renderer can only call what `preload.js` exposes via
`contextBridge`; everything else is denied.

This file is the **canonical inventory** of the IPC surface. When you add a new IPC, you change
three places — main handler, preload bridge, renderer caller — and every IPC name should appear
here.

## UI notice log (#1196)

`logUiNotice(event)` sends `ui-notice-log` to the module-owned listener in
`src/main/app/ui-notice-log.js`. It accepts only the current window's main frame, bounds and redacts
the allowed fields, and writes rate-limited `[ui-notice]` lines through electron-log. The
`HOUR_BYTE_LIMIT` (256 KiB) hourly payload budget also covers summaries; an exhausted hour emits one
drop announcement and reports the count on resumption. Action dismissal reasons use bounded,
redacted `action:<label>`. It returns no value or private emitter. See
[app-dialogs.md](app-dialogs.md#ui-notice-history-1196) for payloads and limits.

## Diagnostic log pruning (#1197)

The existing Diagnostics section and `activity-trace-panel.js` own the grouped inventory and manual
age cleanup, alongside the existing trace list/viewer. `get-diagnostic-files(days)` and
`prune-diagnostic-files(days, files)` delegate to `src/main/shared/diagnostic-files.js`. Main
supplies the active electron-log transport's `getFile().path`, `TRACE_DIR` and
`activityTrace.currentFile()`; the renderer cannot select a directory. The allowlist is the
transport's base filename and its `.old` rotation, plus `activityTrace.TRACE_FILE_RE`.

The module canonicalizes paths (including Windows short TEMP spellings), rejects linked files and
diagnostic roots that are themselves links, permits linked ancestors, and rechecks age, active paths
and the preview's size/mtime/device/inode before each synchronous unlink. It does not recurse.
Missing files are skipped; filesystem failures are returned per file. Inventory errors are displayed
without hiding readable groups. `appConfirm` receives the eligible count and bytes; only its
accepted snapshot is submitted. `logRetentionDays` defaults to 14 in `SETTING_DEFAULTS`, is saved
with global Settings, and accepts whole days from 1 to 36500. Save resets an invalid retention input
to its last saved value without blocking other settings, including when Diagnostics is hidden.
Deletion paths are re-derived from the canonical root plus the allowlisted basename. No startup job.

Age eligibility is strictly older than the retention cutoff (`mtimeMs < cutoff`); an exact-boundary
file is kept. The diagnostic tests use a whole-second clock for both `utimesSync` and the injected
current time so fractional-second storage rounding cannot move the boundary fixture across the
cutoff. Real-file tests also pin eligibility and pruning one second on either side of the cutoff.

For the synchronous appearance bootstrap (`get-initial-theme`), shared default, and live
window/renderer updates, see [theme.md](theme.md).

## Archived projects manager (#863 slices 2–4, #1167, #1171)

Load shared renderer helpers, dialogs, notices and sidebar controller before `settings-panel.js`
mounts `renderArchivedProjects` from `archived-manager.js`. Pass copies of `archivedProjects` folder
records (`getSetting`), hidden entries/kinds/timestamps, cached projects and working remote hosts.
Unsaved host edits update labels. Order groups Local → configured hosts → unknown aliases; never
collapse a worktree into its repository. Filter, selection and folds belong to the mounted list.
Filtering/accepted snapshots preserve selections, removing only no-longer-archived entries. Exclude
deleted entries; omit unknown dates/counts; use `shortProjectPath` (last two segments).

Unarchive exact stored entries with `unarchiveProject` / `unarchiveFolder`, sequentially in bulk.
Success removes rows/reloads projects. One B8 ten-second Undo covers successful projects/sessions;
folder-only success is informational, and mixed success explains folders require Archive folder.
Undo uses `archiveProjectSettings(path, folderKey)` and its fresh writer timestamp; reopening
Settings targets the current manager. Pending actions do not consume Undo. Store entry array/load
generation: later accepted reloads invalidate Undo if any restored entry is hidden/deleted again,
never from an older in-flight reload. Failures stay with one `appAlert`; partial success retains
Undo; lock row actions during requests.

- Delete builds `{projectPath, remoteAlias, folder, sessions}` from the exact entry; `folder` is
  host-qualified encoded path. Overflow opening performs no discovery/preview. Delete uses
  `confirmAndDeleteProjectFolder`: flush writes, shared deadline/recovery, tokens/options/refusals
  and committed-result semantics. Never Unarchive before Delete; overflow Copy uses
  `writeClipboard`. Folder restore does not change launch code.
- Archived opts into one-use preview reuse: remembered session/settings choices must match actual
  dialog answers; changed answers require a fresh preview. Unavailable shared-settings choices are
  unchecked and replanned; refused initial plans carry no token. Other callers retain their flow.
  `onDialogOpen` clears the checking message.
- Refusals disable Delete and show a row reason; entry-derived stable `aria-describedby` links both
  Delete and summary. Except grouped-worktree hints, every refusal/throw explains reopening the menu
  and clicking Delete again unless it already says reopen Delete. Stop/Check/Reload alone is
  insufficient. Strip dialog retry wording before detecting reopen advice so `SNAPSHOT_STALE`,
  `TOKEN_LIMIT`, `UNAUTHORIZED` without `error` retain menu retry. Reopening only re-enables action,
  with no preview. Ignore detached-row refusal updates.
- Group local worktrees only when the repository exists: orphaned entries remain deletable. Only
  local worktree hints-conflict advice suggests deleting the repository; ambiguous mappings do not.
  Use `public/utils.js:parseFolderKey` / `isValidAlias`, re-exported by main `remote-hosts.js`;
  empty remote paths mean `/`, matching the writer.
- After cancellation/refusal unlock before focus: enabled Delete, or refused summary/reason. After
  rerender focus replacement summary, or Archived filter if gone, after pending refresh finishes.
  `onUnavailable` delegates fallback focus; sidebar/project Settings keep project-header/sidebar
  fallback. Unlock does not re-enable refused actions until menu reopen.
- Shared dialog budgets in `public/setting-defaults.js`: `PROJECT_DELETE_PREVIEW_TIMEOUT_MS =
  20000`; `PROJECT_DELETE_DIALOG_TIMEOUT_MS = PROJECT_DELETE_PREVIEW_TIMEOUT_MS + 1000`;
  `PROJECT_DELETE_FOLLOWUP_TIMEOUT_MS = 3 * PROJECT_DELETE_PREVIEW_TIMEOUT_MS + 2 * 10000 + 60000 +
  60000 + 70000 + 10000 + 3 * 10000 + 15000`. Preserve the component budgets when revising the
  aggregate.

Native controls provide Tab navigation; Enter/Space folds host groups and Escape clears the filter.
ResizeObserver alone controls the 720px stacked layout and 480px search disclosure. New surfaces use
existing dark chrome tokens.

Top-level archived sessions from `cachedAllProjects` form host-qualified project groups, initially
twelve rows each. Select-all includes the filtered collapsed tail; session/project keys are
separate. Use `cleanDisplayName`, quote-escape session and project attributes, and `showJsonlViewer`
without a terminal. Show in sidebar enables archives, clears competing filters/search and deferred
redraw, expands ancestors, focuses the row. Footer `archivedCounts` uses all projects plus the union
of hidden entries/folder keys, excludes deleted entries and counts combined archives once; singular
labels apply at one. `loadProjects` passes folders as fourth `hiddenSettings` value to invalidate
sidebar rendering. Settings owns the description; no duplicate title. Entirely empty archives show
only “Nothing is archived”; missing-group explanations appear when another group has items.

The shared bulk action runs project/folder entries first, then `persistSessionArchive(session, 0)`.
Its optional error callback collects failures for one `appAlert` rather than producing separate
sidebar error notices. One success notice reverses successful projects and sessions only; session
Undo uses `persistSessionArchive(session, 1)`. Folder-only restore still has no Undo.

Accepted `loadProjects` calls `window.refreshArchivedManager`. Closed Settings/hidden Archived skip
manager reads and mark dirty; selecting Archived refreshes the mounted rows/nav count from
`cachedAllProjects` once. Sidebar still reads folder archives for counts. Start global/folder
settings reads together; check load generation before terminal snapshot. Refresh preserves filter,
selection, folds, working host labels and control focus; version counters reject stale reads. Defer
refresh until action/error alert ends. `projects-changed` reloads while Archived covers another
sidebar tab; closed Settings retain deferred reload. Tests: `dom-archived-sessions.test.js`,
archived manager, session/folder Undo, archive-all and row-action error suites.

Folder and project archives with the same exact entry share one row with both badges. Folder dates
accept the stored ISO timestamp; metadata includes disabled-schedule counts; deleted entries stay
excluded. Combined restoration clears the project archive first; its writer also clears the folder
record. A subsequent `unarchiveFolder` returning `NOT_ARCHIVED` is success only after successful
project restore. A genuine folder failure leaves a Folder-only retry row; a project failure prevents
the folder call. Refresh reads both stores and preserves filter and folds. Top-level archived
sessions appear in separate host-qualified project groups.

## Project deletion callbacks (#474 A4c4/A4d)

`registerProjectDeleteIpc({ipcMain, service, getMainWindow, announce})` is an internal factory
called by project-delete-main after background IPC setup. Preload exposes previewProjectDelete,
deleteProject and projectDeleteState. It registers:

- `preview-project-delete({projectPath, folderKey?, options})`: five explicit boolean options,
  inspectable plan and token, or token:null on refusal.
- `delete-project({token, fingerprint})`: accepted main-owned operation ID and truthful
  completed/kept/failed/skipped/stopped lists; no extra options.
- `project-delete-state({operationId})`: only registry-authorized operation IDs, with
  committed/partial/unknown/notStarted state and receipt invalidation. Known views also include
  `{host, projectPath}` from their registry project; host is null for local or the remote alias, and
  projectPath is canonical.

`attach(win)` requires the current trusted main window with its app URL already loaded, captures the
actual webContents/mainFrame and URL, and revokes authority on committed cross-document main-frame
navigation (`did-navigate`), renderer exit, destruction or window replacement. Results recheck
authority after awaits. Cancelled `did-start-navigation` events leave the current document
authorized. `did-finish-load` binds a replacement only at the captured trusted URL, then calls
`announce` with existing main-owned operations. Internal `rebind()` returns
`[{operationId,host,projectPath}]` for main to announce after recovery. Old documents cannot read
those results and tokens cannot cross document/boot boundaries. Dispose removes the exact callbacks
and listeners without releasing main-owned operations. `announce` is an injected main lifecycle
callback, not renderer-supplied input.

Main's composition accepts an early `attach(win)` and defers the registration's attach until the
first did-finish-load. This avoids pinning the empty initial URL. It starts recovery without
awaiting before creating the window, gates all three callbacks with retryable NOT_READY, and awaits
a separate bounded recovery barrier before scheduler/trigger startup. Writer bootstrap retries
recovery; shutdown unregisters listeners without dropping unresolved service ownership.

The `project-delete-recovery` notification carries `{operations:[{operationId,host,projectPath}]}`
and is exposed as `onProjectDeleteRecovery(callback)`; `project-delete-schedules-changed` carries
`{invalidation, operationId, expectedProjectEpoch, committedRevision}` through
`onProjectDeleteSchedulesChanged(callback)`. `memory-workfiles-view.js` queues
`queueSchedulesReload` and reloads Agent Files when active; the Schedules queue does nothing while
hidden. A deletion settled normally already refreshes both lists (`applyProjectDeletion`,
`project-deleted` cause); the listener is what refreshes Agent Files when the commit is observed
outside that settle. Project changes use the existing throttled project notification. Both sinks are
behind a fresh committed-receipt/current-epoch check and main-owned per-sink
operation/epoch/revision deduplication. See project-delete.md for restart and startup deadline
limits. Legacy remove-project remains a separate contract.

Legacy `remove-project(projectPath, folderKey)` remains available as `removeProjectLegacy`; both
current UI Delete entries use `deleteProject({token,fingerprint})`. See
[project-delete.md](project-delete.md) for sequencing/recovery. Main gates callbacks on recovery
readiness, awaits the bounded holds barrier before scheduler/trigger startup, and retains the
background worker-incarnation gate.

## `get-projects` source-extraction fixtures

Source-extraction fixtures for `get-projects` load both the IPC registration and
`getProjectsSnapshot`, with the main-relative require, structured cloning and conflict notification
dependencies. This applies to the shared `test/get-projects-handler.cjs`, the archive-writer child
script and the during-scan fixture. Each evaluates one contiguous slice from the snapshot helper
through the registration, with `lineOffset` measured at the helper start so coverage retains the
original `main.js` lines. `test/get-projects-archive-extraction.test.js` verifies that source
mapping for all three fixtures and exercises the archive and scan extraction blocks under plain
Node, without starting their Electron/SQLite processes. It also executes the remote-resize test's
open/reattach/launch block with a main-relative require, and statically checks the excluded
background-continuation exit contexts for `writer.releaseLiveSession`. The complete Electron
integration tests remain separate qualification; these probes do not replace their assertions.

## Trigger renderer broker (#1022, slice C)

Main instantiates `createTriggerRendererBridge`, binds it to each window and supplies it to the
watcher. The renderer registers `handleTriggerSessionAction` before startup and announces readiness
only after project load and restore succeed. v1 open/new and stop are active; stop waits only for
renderer readiness, then uses the shared main-side stop backend and pinned PTY exit confirmation.

| Direction | Channel | Preload API / payload |
| --- | --- | --- |
| Renderer → main, invoke | `trigger-actions-ready` | `api.triggerActionsReady()`; returns `{documentEpoch}` for the current window/main frame, otherwise null |
| Main → renderer | `trigger-session-action` | `api.onTriggerSessionAction(cb)`; `{requestId, documentEpoch, mode, requestedSessionId, tabKey, generation, session, project, name, deadline}`; returns a function that removes only this callback |
| Renderer → main, send | `trigger-session-action-result` | `api.triggerSessionActionResult(ack)`; `{requestId, documentEpoch, mode, ok, requestedSessionId, tabKey, generation, reason?, error?}` |

The broker correlates the current main frame and document epoch as well as the request/target tuple.
Historical requested ID A may address a pinned tab B; an ACK must retain both identities. Main-owned
entry, PTY and generation checks prevent a renderer ACK from authorizing a replacement. Resume/new
ACKs require main-recorded spawn evidence. Permits are private to main, single-use, bounded by the
action deadline and revoked on document/window loss. No external protocol or injected JavaScript is
used.

`openTerminal(id, projectPath, isNew, options, initialSize, triggerRequestId)` accepts an optional
private permit in its sixth argument. Five-argument callers retain their argument shape. Main
consumes it once, checks v1 raw liveness and the exact transcript/cwd, then rechecks after awaited
preparation and immediately before spawn. Main serializes all opens by normalized ID, including
ordinary clicks. Close commitment revokes pending permits and every readiness object through the
existing exit guard and suspends the document: the bridge keeps the main frame that completed its
handshake. Rolling a committed update back (`onRolledBack`) restores readiness for that same window,
WebContents and main frame only, with a new epoch, so readiness objects and permits issued before
the commitment stay invalid; navigation, renderer death, frame replacement and destruction require
the normal handshake. In-flight actions are cancelled by their own capture of the exit guard (see
trigger-watcher.md, "Action cancellation"), not by the broker request, whose permit ends at the ACK.
A successful ACK is sent only after the entry is registered and working-set persistence is
scheduled. The renderer uses the ordinary new/resume/reattach lifecycle with activation disabled and
returns a structured correlated ACK after registration/persistence. See
[trigger-watcher.md](trigger-watcher.md), “Renderer broker and open lifecycle”.

## Terminal backlog (#1037)

`terminal-backlog` is a one-way renderer-to-main diagnostic sent by `api.reportTerminalBacklog({
gapMs, sessions, omitted })`. Each session has `{ id, chunks, chars }`; the renderer includes at
most 20 eight-character ids. Counts combine visible queues and hidden accumulators. Main sends the
no-payload `terminal-backlog-request` event on powerMonitor `resume` and `unlock-screen`;
`api.onTerminalBacklogRequest(callback)` delivers it to the renderer, which responds with `gapMs:
0`. The renderer also reports after returning from more than 60 seconds hidden, using that hidden
duration as `gapMs`. This is not a measurement of a system freeze, and there is no polling interval.
Only the active window's main frame is accepted. `src/main/app/power-log.js` validates nonnegative
safe-integer counters and gap, truncates/sanitizes ids, and emits one bounded `[power]` line with an
ISO timestamp. There is no terminal content, invoke return payload, file access or application
action.

## Schedules (#792, slices A1, A2, B, C and D)

| IPC | Args | Returns | Preload |
| --- | --- | --- | --- |
| `create-schedule-file` | `projectPath, fields` | `{ ok: true, filePath }` or `{ ok: false, field, error }`; registered, unarchived project; runner validation and sandbox refusals; guarded commands directory and exclusive hard-link publication | `api.createScheduleFile(projectPath, fields)` |
| `set-schedule-enabled` | `filePath, enabled` (boolean) | `{ ok }` or `{ ok: false, error }`; exact current listing path, linked-file and front-matter guards; re-enable skips missed catch-up before writing | `api.setScheduleEnabled(filePath, enabled)` |
| `delete-schedule-file` | `filePath` | `{ ok }` or `{ ok: false, error }`; exact current listing path and disk-resolved link guard; removes the file and its catch-up/run-result records, preserving transcripts | `api.deleteScheduleFile(filePath)` |
| `list-schedules` | none | `{ now, catchUpActive, health, history, projects: [{ projectPath, shortName, archived, sandboxed, known, scanError, schedules: [{ filePath, file, name, slug, cron, cronText, enabled, catchUp, runAsBackground, cli, prompt, linked, readError, problems, nextRunMs, catchUpDueMs, runs: [{ sessionId, created, messageCount, replied, running, result, imported?, dueMs? }] }] }] }`. `history` is the history importer's status for the listed projects, or `null` without an importer; a run found by that import (no `scheduleSlug` on its row) carries `imported: true` and its `dueMs` (see schedule-runner.md, "Imported history (#1252)") | `api.listSchedules()` |
| `get-schedule-health` | none | the scheduler health snapshot below | `api.getScheduleHealth()` |

Scheduler health (`scheduleHealth()` in `main.js`) is `{ suspended, reason, path, code, message,
since, retryMs, resultFailure, revision }`. `suspended: false` carries only `resultFailure` and
`revision`. When automatic launches are held because the background-run records could not be read,
`reason` is `unreadable` (with the failing `path` and `code`) or `slow`, `since` is epoch
milliseconds and `retryMs` the current retry wait. `resultFailure` is `null` or the most recent
unresolved result persistence failure `{ path, code, message, at, count }`, `count` being how many
remain unresolved. `revision` is a main-process counter incremented for every snapshot, whether
served by `get-schedule-health`, attached to a `list-schedules` reply as `health`, or pushed on the
`schedule-health` event (`api.onScheduleHealth(callback)`). Main pushes when the scheduler's
suspension changes (set, each failed retry, cleared after a successful discovery) and when the
unresolved result failures change. The renderer fetches once at startup, applies every push and
every listing's `health`, and drops any snapshot whose revision is older than the newest it applied.
See [schedule-runner.md](schedule-runner.md), "Opt-in background runs (#611)", the paragraph on
visible suspension.

Main registers the handler and calls the Electron-free `src/main/schedules/schedule-list.js` export
`buildScheduleList(deps)`. The renderer supplies no paths: projects come from the awaited local
schedule registry, cache folders from its listed and real paths. Archived and unknown projects
remain listed with explicit flags. This read creates no catch-up state and changes no schedule or
transcript. `now` is epoch milliseconds; next/pending times are epoch milliseconds or `null`. Runs
are deduplicated, newest first, capped at 20 per schedule. `replied` is an assistant-record check
(`null` on an unreadable transcript); `running` reads this instance's scheduled child map. `result`
is the persisted v1 run record, `null` when none is recorded, or `{ unreadable: true }` when the
record cannot be read or validated. Records contain `v, sessionId, file, name, slug, manual, dueMs,
startedAt, endedAt, outcome, exitCode, signal, failure, error`; timestamps are ISO strings, `dueMs`
is epoch milliseconds or null, and exit codes are integers or null. Outcomes are `exited`, `signal`,
`spawn-error` and `refused`. Listing reads only the requested session IDs in this instance's
`schedule-runs` directory and creates nothing. A directory read error marks the requested results
unreadable.

Schedules reuse `run-schedule-now`, `read-memory`, `save-memory` and `schedule-run-exit`. Enable,
delete and creation are active: `public/schedules-view.js` calls `api.createScheduleFile`, main
delegates to `src/main/schedules/schedule-runner.js:createScheduleFile`; deletion uses
`src/main/schedules/schedule-delete-file.js`. See [schedule-runner.md](schedule-runner.md),
“Schedule listing backend”, for parsing, refusals, time zones and tests.

## Main-process error backstop (#896)

`src/main/app/main-error-handlers.js` installs `uncaughtException` and `unhandledRejection`
listeners in `main.js` before `app.whenReady()`. Both write `[main:<origin>]` and a bounded stack to
`electron-log`; non-Error rejection reasons use a safe text representation. A throwing logger is
contained, independently of notices.

Policy: keep running after logging, with no automatic quit. The exception listener suppresses
Electron's default exception dialog; a B8 error notice replaces it. This is a reporting backstop,
not recovery of the operation that threw. Individual throw sites and worker-thread error handling
are unchanged.

| Event | Payload | Bridge / consumer |
|---|---|---|
| `main-process-error` | `{id, kind: 'error', message, count}` | `api.onMainProcessError(callback)` in preload; `public/app-notices.js` groups errors into one persistent, dismissible B8 notice with an **Open log** action. |
| `open-main-log` | No arguments | `api.openMainLog()` returns `{ok, error?}`. Main chooses `log.transports.file.getFile().path`, requires an absolute, non-sensitive path (including the existing on-disk path guard), and opens it via `shell.openPath`. Renderer arguments cannot choose another file. OS opener errors are shown in one replaceable error notice; opening the log leaves the error group visible. |
| `main-error-notices-ready` | No arguments; one-way | `api.mainErrorNoticesReady()` is sent after `app-notices.js` installs its error listener. Only the active window's webContents may arm delivery and flush queued notices. |
| `main-error-notices-dismissed` | `ids: string[]`, at most five ids; one-way | `api.mainErrorNoticesDismissed(ids)` sends the member ids removed by the user. Only the active window's webContents may dismiss them; main rejects the entire payload unless it is an array of at most five strings. Known delivered ids are removed and unknown or evicted ids are ignored, so a concurrent delivery evicting one member cannot prevent dismissal of the others. Pending errors and occurrence counts are retained. |

Queue unavailable/failed-send notices by normalized-message ID, max 100; overflow drops least
recently encountered pending notice, never its log. Ready handshake flushes on reload/recreation;
failed sends remain queued. Separately retain five delivered IDs in renderer recency order. First
ready after reset replays delivered notices then flushes pending; repeated ready only flushes.
Replay changes no counts/logs/trailing throttle. Dismiss only reported members, preserving
concurrent other errors; new occurrences/trailing updates may show again. Disposal clears the
snapshot. Only committed main-frame `did-navigate` or `render-process-gone` resets readiness;
started/cancelled navigation, subframes, same-document navigation and `did-finish-load` do not.
`did-navigate` needs no argument inspection; `will-navigate` uses the details object, never
deprecated positional arguments.

- `installMainErrorHandlers` normalizes whitespace across both origins and hashes SHA-256 before
  display truncation. Log/count every occurrence immediately; send the first immediately, then at
  most once per 1000 ms per ID with a trailing latest-count update. Clock/timers are injectable.
  Keep 100 recent count IDs and 100 pending IDs separately: eviction can restart counts only without
  queued state, and cannot lose a queued trailing count/throttle.
- Summaries cap at 500 characters plus origin; inspected output, prefixes and stacks cap at 16000.
  `inspectOptions` disables custom inspectors/getters, with depth 3, maxArrayLength 20,
  maxStringLength 2000. Proxies become `[Proxy; inspection omitted]` without reading
  message/name/stack or invoking traps.
- `largeIndexedPreview` bypasses enumeration above 1000 array elements, typed-array elements,
  DataView bytes or boxed-string characters. Lengths use own array data descriptors, intrinsic
  TypedArray/DataView getters or `String.prototype.valueOf.call(value)`; brands work across realms
  and never read constructors. Buffer labeling requires Uint8Array brand plus direct
  `Buffer.prototype` identity, never a Proxy prototype walk.
- Large indexed previews sample at most 20 elements/bytes or 2000 string characters, reporting real
  length/type and omitted named properties. Arrays/typed arrays use own index descriptors, never
  slice/subarray/species; accessors become literal `[Getter]`, `[Setter]`, `[Getter/Setter]`, never
  copied accessor functions. DataView uses intrinsic buffer/offset; strings slice the unboxed
  primitive.
- Small arrays/views/boxed strings inspect normally only with at most 1000 own enumerable non-index
  keys; otherwise use `[Object with more than 1000 named keys; inspection omitted]`. Other
  non-Errors above 1000 enumerable keys become `[Object with N keys; inspection omitted]` without
  reading values. `util.types.isStringObject` recognizes cross-realm boxes. Enumeration/inspection
  are caught, but key enumeration has no hard time/allocation bound; small indexed values enumerate
  numeric keys first. Large indexed values skip that precheck. Small array index getters can run in
  Node 22 inspect despite `getters: false`.
- Nested wide plain objects and ordinary message/name/stack getters have no hard work budget:
  inspect depth/array/string caps and output truncation do not bound object width. These are
  external runtime limitations, not a guarantee of bounded CPU or allocation.
- IDs use the full normalized message through 16000 UTF-16 characters; above that they hash the
  normalized first 16000 plus `\0length=<original UTF-16 length>`. Equal prefixes/lengths may
  deduplicate different unseen suffixes; different lengths remain distinct. Identical capped
  inspected outputs may share IDs. Empty/whitespace messages fall back to name/type before hashing;
  whitespace-only messages read `error.name` at every length.
- Above 15000 message characters, log the first 11000, `[truncated; length=N]`, then at most 4000
  stack characters, total below 16000. Above 16000, temporarily install `Error.prepareStackTrace`
  before reading the own stack descriptor; format at most 20 frames and 4000 characters, append the
  bounded message once, and restore the prior descriptor in `finally`.
- Runtime-specific stack contract: Node 20 descriptor access formats a lazy native stack; Node 22
  calls an own native getter only if it matches `nativeStackGetter` captured at module load.
  Cross-realm native getters do not match. Above 16000, a frozen Error/non-configurable formatter
  means no stack, even explicit/cached stacks. The 15001–16000 interval still uses `error.stack`;
  custom stack/name getters are avoided above 16000 except the whitespace-only name fallback. Absent
  stacks add no frames.
- Formatting an unread native stack caches frames on that Error; restoring the descriptor cannot
  reset the internal V8 cache, and reconstruction would lose original sites. A previously read stack
  remains unchanged; there is no later application reader of a reported Error stack. Own
  explicit/cached stack values retain their contents.
- Long-message stack trimming probes the first 200 message characters at stack offsets 0–1000,
  confirms the whole message, and accepts a following frame only across at most 1000 whitespace
  characters (including a shared ending newline). Keep the first 4000 frame characters only if the
  probe does not begin in the first frame; a short/blank first message line matching a suffix is not
  repetition. A stack already starting with a frame keeps its head; other stacks, including long
  error-name text, use their last 4000 characters.
- If the 200-character probe repeats on a later frame line, keep the prefix before that line plus
  the tail after the repeated message within the same 4000-character budget/whitespace rule,
  dropping partial first tail lines. Without a valid following frame keep only the prefix. This can
  drop intervening frames but retains both throw sites when they fit; head caps can retain fewer
  frames than tail caps. Capping only slices a stack already read.
- Keep regression thresholds distinct: 15990 characters tests ordinary stack reading/truncation,
  16001 tests the formatter swap. Smaller messages keep stack-prefix capping. These limits bound
  normalization/hashing/log text, not V8 substring backing storage, large-prefix materialization, or
  the cost of cached/cross-realm/custom stack strings.

Renderer B8 `members` keeps five summaries in one persistent `main-process-errors` notice;
repetitions move newest and display max(previous,incoming) count. Count-cache eviction makes totals
lower bounds; dismissal/renderer eviction clears that history. Update visible text in place,
preserving focus/buttons. Empty persistent `#app-notices` keeps `aria-live="polite"`; other B8
notices retain alert/status roles. The error group uses `role="group"`, name “Application errors”,
`aria-live="off"`; an offscreen span clipped by `public/style.css` before buttons has
`role="alert"`, `aria-atomic="true"`, changing only for a new ID, never counts/reordering. Recreate
it after generic rerender. Group queued flushes; never create 100 alerts. Say the log may contain
details because rotation can remove them. Trailing timers are unref'd, bounded by 100 pending IDs
and cancelled on eviction/dispose; plain Node can dispose listeners independently.

Errors caught by the process backstop before any window loads remain queued; that backstop creates
no window or native notification. The separate `startApplication()` rejection handler shows
`dialog.showErrorBox` and exits. Diagnostics lists grouped logs and activity traces; **Open log** on
the error notice opens the main log.

## Key files

| File | Role |
|---|---|
| `preload.js` | The `contextBridge.exposeInMainWorld('api', {...})` block. Every renderer-facing function. |
| `main.js` | The `ipcMain.handle('<name>', ...)` and `ipcMain.on('<name>', ...)` handlers, scattered throughout. |
| `src/main/schedules/schedule-ipc.js` | **Also registers IPC handlers** (`get-schedule-creator-command`, `create-schedule-session`, `run-schedule-now`) — `init()` is called from `main.js`, but a `main.js`-only search for `ipcMain.handle` misses these three. Audit both files. |
| `src/main/bg-agents/bg-agents-ipc.js` | **Also registers IPC handlers** (`get-bg-agents`, `check-bg-agent-verb`, `bg-agent-verb`, `dispatch-bg-agent`, `bg-agent-live-job`, `restore-background-job`) and sends `bg-agents-changed` — `init()` is called from `main.js`, so a `main.js`-only search for `ipcMain.handle` misses these six. Audit both files. |
| `src/main/app/unsaved-guard.js` | **Also registers IPC handlers** for the exit flow (`exit-attempt-snapshot`, `exit-background`, `exit-background-cancel`, `unsaved-check-phase`, `unsaved-pong`, `unsaved-dialog`, `unsaved-ready`, `unsaved-check-ack`, `unsaved-check-result`, `unsaved-check-reason-done`) through the `ipcMain` it is handed by `createUnsavedGuard`. See window-frame.md. |
| `src/main/projects/project-delete-ipc.js` | **Also registers IPC handlers** (`preview-project-delete`, `delete-project`, `project-delete-state`) from a `channels` array in `registerProjectDeleteIpc`, so even a grep for the literal `ipcMain.handle('<name>'` misses them. |
| `src/main/triggers/trigger-renderer-bridge.js` | **Also registers IPC handlers** (`trigger-actions-ready`, `trigger-session-action-result`) and sends `trigger-session-action` — `createTriggerRendererBridge`. |
| `src/main/app/window-theme.js` | **Also registers** the synchronous `get-initial-theme` (`installWindowTheme`). See theme.md. |
| `src/main/app/ui-notice-log.js` | **Also registers** `ui-notice-log` (`installUiNoticeLog`). |

Modules that **send events** to the renderer without registering a handler for them, so a
`main.js`-only search for `webContents.send` misses them too: `session-cache.js`
(`projects-changed`, `indexing-progress`, `indexing-finished`, `status-update`),
`session-transitions.js` (`subagent-spawned`, `subagent-completed`, `session-forked`),
`src/main/app/power-log.js` (`terminal-backlog-request`), `src/main/integrations/mcp/mcp-bridge.js`
(`mcp-open-diff`, `mcp-open-file`, `mcp-close-all-diffs`, `mcp-close-tab`, `mcp-status`),
`src/main/schedules/schedule-ipc.js` (`schedule-run-exit`) and `src/main/app/unsaved-guard.js`
(`unsaved-check`, `unsaved-check-reason`, `unsaved-ping`, `exit-flush`, `exit-background-progress`,
`exit-attempt-invalidated`).

## Public surface (IPC inventory)

### Sessions (request/response)

The exit flow exposes `exit-background(checkId, detail, ids)` as `exitBackground`,
`exit-background-cancel(checkId, detail)` as `exitBackgroundCancel`, and
`exit-background-progress(attempt, event)` as `onExitBackgroundProgress`. Main validates sender,
check, attempt/version and session eligibility. Cancel retains sender, check and current uncommitted
user attempt ownership checks but accepts earlier versions after an upgrade. The batch never grants
consent or stops processes. `onExitAttemptInvalidated(attempt, outcome)` forwards optional `{ reask:
true }` or `{ external: true }` so the renderer can preserve marks during renewed consent and avoid
recovery during a system exit. See window-frame.md.

| IPC | Args | Returns | Notes |
|---|---|---|---|
| `get-projects` | `(showArchived)` | Boolean: `Project[]`; `'both'`: `{defaultProjects, allProjects, projection?, projectsStale?}`; terminal conflict: `{projectsError}` | `getProjectsSnapshot`; preload turns the exact conflict envelope into a coded Error. See “Projects conflicts and projection diagnostics (#719)”. |
| `get-active-sessions` | — | `{sessionId, busy}[]` | Currently open PTY sessions plus each one's live `_cliBusy` flag — see "Busy-state reconciliation" below. |
| `get-active-terminals` | — | `Terminal[]` | Active PTY identifiers |
| `open-terminal` | `(id, projectPath, isNew, sessionOptions, initialSize, triggerRequestId?)` | `{ok, error?, mcpState, mcpError?}` | Spawn or attach a PTY. |
| `send-session-to-background` | `(id, {force?}?)` | `{ok:true, oldSessionId, jobId, sessionId, cwd} \| {ok:false, code, error}` | One local handoff, fresh continuation plus live bg descriptor proof; holds the original PTY exit. `code` is `busy` \| `refused` \| `write-failed` \| `timeout` \| `cancelled` \| `failed` (`bg-handoff.js`); `force: true` sends a busy session anyway. A conversation already held by a background job is refused ("already runs in background job …", `handleSendToBackground` in `main.js`); there is no respawn route any more (#1134). `bg-handoff-notice(id, message)` pushes the terminal confirmation notice. See bg-agents.md. |
| `session-live-elsewhere` | `(id)` | `{pid, cwd, startedAt} \| null` | Whether another process (another Switchboard, a CLI in a terminal) is running session `id`: a live pid in `~/.claude/sessions/` and no PTY for it in this instance. Called by `openSession` before a resume; see `.ai/contexts/cli-session-state.md` ("Live elsewhere"). |
| `restart-no-cli-session` | `(id)` | `{ok: true} \| {ok: false, reason}` | The automatic restart of a restored session without a CLI. Refuses (`not-running`, `not-eligible`, `spent`, `input-pending`, `recent-input`, `input-locked`, `input-during-attempt`, `turn-open`, `connected`, `live-elsewhere`, `live-unknown`, `changed`) or stops the PTY; the last checks and the stop run in one main-process tick after the process scan. `reason` values are internal. Handler in `main.js`, logic in `src/main/terminals/no-cli-restart.js`; see `.ai/contexts/session-state.md`, "Restored sessions without a CLI". |
| `no-cli-restart-spent` | `(id)` | `{ok: true, spent}` | Whether that restart was already used for `id` in this app run; the set lives in main, so a window reload does not reset it. |
| `sessions-live-elsewhere` | `(ids)` | `{[id]: {pid, cwd, startedAt}}` | The same check for a working-set restore batch, answered from one scan of `~/.claude/sessions/`; ids that are not live are absent, and at most 200 ids are looked up. Called once by `runRestore`; see `.ai/contexts/cli-session-state.md` ("Live elsewhere"). |
| `stop-session` | `(id)` | `{ok}` | Kill the PTY for `id`. Local only — a remote-attach session's PTY is the local ssh attach client, so this only detaches it; see `remote-stop-session` for the real remote "stop". |
| `remote-stop-session` | `({alias, sessionId})` | `{ok, method?, error?}` | The "stop" verb for a remote-ssh session (`.ai/contexts/session-state.md`, "Lifecycle decisions") — kills the process on the host at the narrowest matching tmux scope when the descriptor names a target (`kill-pane` when it names a pane, `kill-window` when it names only a window — never `kill-session`, siblings share the tmux session), confirms death with a `/proc` poll, and falls back to `kill -TERM` then `kill -KILL` if the tmux kill didn't stick or no tmux target was named; refuses with the pid-reuse message when the pid now belongs to a non-claude process. `method` is `'tmux-pane' \| 'tmux-window' \| 'pid-term' \| 'pid-kill'`. On success also drops the host's in-memory descriptor, forces a host refresh, and detaches the local attach PTY if one was open. Handler in `main.js`, adapter in `remote-stop.js` (reuses `remote-attach.js`'s pid-reuse probe, not a fork). |
| `set-star` | `(id, starred)` | `{ok}` | Set the desired pin state on every conversation part. |
| `rename-session` | `(id, name)` | `{ok}` | Set customTitle. |
| `archive-session` | `(id, archived)` | `{ok}` | Move to archive. |
| `delete-session-preview` | `(id)` | `{ok, error?, partIds?, parts?, transcripts?, subagents?}` | Awaits the full `deleteSessionGuard(id, partIds)` before resolving files. Refusals reach the renderer notice before any confirmation. |
| `delete-session` | `(id, partIds)` | `{ok, error?, removedPartIds?}` | Rechecks membership and the full guard against the confirmed parts before removal. Never stops a process. |
| `read-session-jsonl` | `(sessionId)` | `Entry[]` | Full transcript. |
| `read-subagent-jsonl` | `(parentSessionId, agentId)` | `Entry[]` | Subagent transcript. |
| `list-subagents` | `(parentSessionId)` | `Subagent[]` | All children of a parent. |
| `start-subagent-watch` | `(parentSessionId, agentId)` | `watchId` | Begin tailing. |
| `stop-subagent-watch` | `(watchId)` | `{ok}` | Tear down watch. |

### Projects + worktrees

| IPC | Args | Notes |
|---|---|---|
| `browse-folder` | — | Native folder picker |
| `add-project` | `(projectPath)` | Register a project (creates folder index) |
| `archive-project-settings` | `(projectPath, folderKey)` | Archive the project reversibly; preserve settings/cache/registration, suspend schedules through hidden-state filtering. Returns `{ ok: true, entry }`, where `entry` is the exact stored bare path or `alias::path` for `unarchiveProject(entry)`. Bridge: `archiveProjectSettings`. |
| `unarchive-project` | `(entry)` | Refuse entries marked `delete` before effects with `{ error, code: 'DELETED' }`; missing entries return `{ error, code: 'NOT_ARCHIVED' }`. Remove an archived or legacy hidden entry, refresh its folder and restore legacy local schedule registration. Bridge: `unarchiveProject`. |
| `unarchive-folder` | `(entry)` | Restore an exact folder archive through `writer.clearArchivedEntry`; missing entries return `{ error, code: NOT_ARCHIVED }`. Keep session archive flags and schedule files unchanged; preserve disabled schedules as a re-enable offer and notify once with `archive`. Bridge: `unarchiveFolder`. |
| `archive-project` | `(groups, opts)` | Archive folder groups and confirmed schedules; success includes `archivedAt` for the reverse path. Bridge: `archiveProject`. |
| `undo-archive-project` | `(groups, archivedAt)` | Refuse invalid groups or a stale timestamp before any effects; remove those folder archives, restore consumed offers and re-enable exactly their `disabledByArchive` files. Bridge: `undoArchiveProject`; folder Archive Undo passes the original groups and returned timestamp before restoring session archive flags. |
| `remove-project` | `(projectPath, folderKey)` | Legacy removal: drop settings, cache/search and schedule registration; no disk deletion. Bridge: `removeProjectLegacy`; neither current Delete entry point uses it. |
| `remap-project` | `(oldPath, newPath)` | **Atomic JSONL `cwd` rewrite**, refuses if active sessions exist. |
| `check-remap-project` | `(oldPath)` | Read-only `{ ok, error? }`; bridge `checkRemapProject`. Runs `remapProjectRefusal`, also used by the action: any non-exited, non-panel PTY with the same encoded folder refuses. The renderer checks before the folder picker and confirmation, and shows a notice on refusal or check failure. |
| `delete-worktree` | `(worktreePath, shown)` | `shown: { fingerprint, confirmLocked, confirmSubmodules }` from the successful preview. Rechecks path guards and Git state through `worktree-delete.js`; no force for clean status without submodules or a lock, one force for matching dirty status or explicitly confirmed submodules, two only for an explicitly confirmed matching lock. Submodule consent is required even with lock consent. Changed state / Git refusal returns `{ ok: false, refresh: true, status, error }`; renderer shows a persistent notice and asks again. Cleanup happens only after successful removal. Timeouts use `PROJECT_DELETE_WORKTREE_REMOVE_TIMEOUT_MS` (120000) and `PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS` (15000). |
| `check-delete-worktree` | `(worktreePath)` | Read-only `{ ok, error? }`; bridge `checkDeleteWorktree`. Shares `checkDeleteWorktree` with Delete and status: string input, recognized layout and disk-resolved known parent. The renderer awaits it before the dialog or status request; refusal or failure shows a notice. No git command or cleanup runs in the check. Segments are split on both slash and backslash on Windows, and slash alone on POSIX so literal backslashes in filenames remain valid. A path with a whole `.` or `..` segment anywhere is refused as an unrecognized layout before the parent lookup: the registration match normalises `..` on the text while Git and `lstat` resolve it on disk, so the two could name different folders. |
| `worktree-status` | `(worktreePath)` | `{ ok, path, homeDir, branch, dirty, total, ignoredCount, submodules, locked, lockReason, fingerprint, sessions }`. Line-delimited `worktree list --porcelain` works on Git 2.24 and recent Git; C-quoted paths decode octal UTF-8 and escaped characters. NUL-delimited status explicitly uses `--untracked-files=all --ignore-submodules=none`; a separate `--ignored --untracked-files=normal` status counts collapsed ignored directories. Sessions include non-exited local PTYs and live sidebar descriptors whose cwd is in the worktree; remote records are excluded. Registration match (`registeredPath` in `worktree-delete.js`): when `lstat` shows the requested or registered path is not a link, the whole path is compared by `realpath`, so a Windows 8.3 short basename (`WORKTR~1`) matches its long registration; a link or a missing path falls back to the resolved parent plus the literal basename, so a link to a registered worktree is never taken for it. The status carries `registeredPath`, Git's own spelling, and `removeWorktree` passes that spelling to `git worktree remove` because Git 2.24 does not recognise an 8.3 spelling of its registration ("is not a working tree"). Session cwds: only cwds on the same drive as the worktree (literal or resolved; UNC counts as another drive) are resolved on disk, all in parallel, each bounded by `CWD_RESOLVE_MS` (1 s) with both literal and resolved cwd spellings compared against both literal and resolved worktree spellings; a timeout on either lookup retains literal membership. Known blind spot, accepted for the bound: a cwd on another drive is compared literally only, so a junction on drive D: pointing into a worktree on C: is not listed. `runningSessions` takes an optional `{ realpath, timeoutMs }` for tests. |

The sidebar deletion dialog displays the full path (`~` for home, absolute on hover), branch,
running session ids/cwds and ignored-entry warning. Confirmation stays disabled until a successful
preview; locks and submodules each require a separate checkbox. Preview and removal failures use the
persistent session-action notice. Remote nested headers share the renderer path, so Delete refuses
before any local IPC and directs the user to git on the host. Project-folder Delete (#474) still
never offers deletion of the project's own directory. Agents Delete uses `claude rm` without force;
it does not call the worktree IPC or escalate refusals.

The SHA-256 fingerprint includes worktree metadata, a streamed hash of full index stage records,
dirty/untracked paths, both rename paths, file modes and streamed SHA-256 file contents. Streaming
bounds memory and detects same-size edits with restored timestamps; symlinks hash their link targets
and absent files have a missing marker. Initialised dirty submodules recurse through the same
status/index/content snapshot, up to 16 levels. Index gitlinks identify submodules, including clean
ones, so the user can explicitly consent to the force Git requires. Gitlinks without a `.git` entry
are marked uninitialised and never run Git in the child directory, where it would otherwise discover
the parent repository. Untracked embedded repositories or other unexpected dirty directories refuse
with instructions to review or move them, rather than recursively reading arbitrary directory trees.
Ignored paths/counts are compared, but ignored contents are intentionally not hashed or expanded
into status rows. Index stage output streams directly into SHA-256 with bounded record parsing,
bypassing the 16 MiB buffer used for other Git calls. The whole snapshot, including nested
submodules and index data, has `HASH_LIMIT` (512 MiB); an over-budget refusal names the biggest
files encountered. Preview refuses above 100,000 dirty records and translates maxBuffer/timeout
errors into actionable refusals. An interrupted removal preserves killed/signal metadata and warns
that the folder may be partly deleted, without rereading a potentially missing folder or claiming
Git refused it. If an ordinary Git removal failure is followed by a failed fresh preview, the
response preserves Git's original error and warns that registration may already be gone and the
folder partly deleted.

Directory scans use a root lstat and Dirents without traversing directory links, once before the
snapshot and exactly once again immediately before removal. Nested submodule snapshots do not repeat
the tree scan. Up to 32 directory reads run in each batch, with `DIRECTORY_LIMIT` (200000) and
`DIRECTORY_SCAN_MS` (5000 ms) per scan; exceeding either refuses with an actionable message. The
root and link targets use the same native resolver (`fs.promises.realpath`). Windows refuses every
directory link, including inside-pointing junctions and directory symlinks; POSIX permits
inside-pointing links and refuses outside or unresolved targets. These rules include ignored
directories. A directory whose realpath is its own absolute path is walked as an ordinary directory,
including reparse placeholders; the message names up to ten plus the total and instructs removal of
the link first (`rmdir <path>` for Windows junctions, never recursive deletion; POSIX `rm <link>`
without `-r`). File hashing resolves on disk with `resolveOnDisk`, checks realpath containment and
reads that returned path; file symlinks hash only their link text after checking the resolved
parent. This is a fresh comparison before removal, not an atomic filesystem lock: edits after the
final scan remain possible, including newly created or retargeted directory links. Every index
gitlink is checked even when absent from dirty status: a nonempty uninitialised submodule refuses
preview/deletion before force can hide its files.

### Tabs (Memory / Stats)

| IPC | Returns |
|---|---|
| `get-memories` | `{global, projects}` |
| `read-memory` / `save-memory` | content / `{ok}` |
| `get-stats-from-db` | `buildStatsFromDb()`: `{dailyActivity, dailyModelTokens, modelUsage, totalMessages, totalSessions, totalToolCalls, totalTokens, firstSessionDate, lastComputedDate}` from `session_metrics` — heatmap source |
| `refresh-stats` | `{stats, usage}` — combined; calls `buildStatsFromDb` (using `getDailyMetrics`) + `fetchAndTransformUsage` |
| `get-usage` | rate-limits payload from Claude `/usage` |
| `get-codex-usage` | `{limits: [...]}` containing renderable Codex rows only, or `{}` when disabled or unavailable |

#### Opt-in Codex usage (#1139)

Settings → Sessions → CLI Agents has **Show Codex usage**, defaulting to false in
`SETTING_DEFAULTS`. Saving applies it immediately. Only the global setting with the boolean value
`true` authorizes a read or request; project settings and renderer IPC arguments cannot enable it.

`src/main/usage/codex-usage.js` reads `CODEX_HOME/auth.json`, falling back to `~/.codex/auth.json`,
only after that check. It sends the OAuth access token and optional account id only to
`https://chatgpt.com/backend-api/wham/usage`. Redirects are refused. No credentials, raw response,
account metadata or error messages cross IPC; failures return `{}` and are never logged. This
endpoint is undocumented and can change; unavailable usage simply disappears.

A shared in-flight request covers status bar and Stats callers. An AbortController bounds the
request and body read to ten seconds. Missing credentials, malformed responses, HTTP failures and
timeouts back off for 30, 60, 120, 240 then 300 seconds; HTTP 429 also honors Retry-After (seconds
or HTTP date), capped at one hour. Success resets backoff. A saved setting change cancels the
request and invalidates its generation; changing the toggle does not bypass backoff. The Settings
panel applies usage only when the toggle changes, including saves deferred by project deletion.
Disabling removes Codex rows without fetching either provider; enabling refreshes only Codex. The
status bar tracks Claude and Codex requests separately so neither provider replaces the other's
rows. Disabling invalidates pending Codex renders and keeps status-bar polling from fetching Codex
while the saved main-process setting may still be on. Opening Stats also honors that renderer state.
A missing Codex toggle does not apply an undefined value to the renderer. After a deferred enabling
write succeeds, `flushDeferredProjectDeletionWrites` calls `refreshCodexUsage` for both surfaces
using the current renderer state, so a newer turn-off cannot be undone. Another deferral or a failed
write does not trigger that refresh. The shipped gauge starts empty. `replaceQuotaRows` owns one
`.quota-group` per CLI, ordered Claude then Codex, and retains that group's node across refreshes. A
group contains one CLI heading and its quota bars; no empty placeholder can keep the gauge visible.
`data-runtime` belongs to the group. `applyUsageHarnesses` hides whole groups using
`disabledHarnesses`, loaded on the first quota refresh and applied immediately by Settings on Save.
A live setting change wins over an in-flight initial settings read. Row replacement uses default
visibility without committing it while that read is pending; a rejected read remains uninitialized
so the next refresh retries. Settings only applies CLI visibility when the saved patch contains an
array, preserving hidden groups if harness discovery failed. This changes only footer visibility,
not usage fetching or Stats. `showCodexUsage` keeps its existing behavior on both surfaces,
including deferred saves. Status bar polling remains every five minutes; Stats has its own refresh
button.

Codex rows reuse `buildQuotaBar` and `buildUsageSection`; Claude keeps its own rows and error
handling. Reset text shares `formatResetTime` from `claude-auth.js`. Model-specific status-bar
labels include the limit name. Over-limit percentages remain visible; bar widths clamp to 100%. For
the footer, Codex rows also carry `windowMinutes` (the API's `limit_window_seconds` divided by 60
and rounded to the nearest minute) and `model`. Existing API labels remain available for tooltips
and Stats. Tooltips add the CLI prefix only when the label does not already start with that name.
The shared renderer `quotaWindowLabel` also rounds incoming minutes, then maps 10080 minutes to
`Week`, 300 to `5h`, whole days longer than 24 hours to `Nd`, whole hours to `Nh`, and other
positive durations to `Nm`; absent or invalid durations read `Usage`. Claude's legacy `session` and
`weekly*` kinds provide durations when no explicit duration is supplied. Primary/secondary position
never supplies a duration or creates a missing window. Claude model gauges keep the model name;
Codex model gauges show name and window. The footer stays 22px tall with non-wrapping groups and
tabular percentages reserved to at least four characters. Its group headings use `--text-label`;
tracks and fill colors retain the existing shared palette tokens. jsdom checks both resolved
palettes, not browser layout or pixel output. Endpoint adaptation attribution: Ali Basiri,
`doctly/switchboard`, commits `ee656523` and `3ca3d19d`. Preserve explicit consent, quiet failure,
timeout, backoff, redirect refusal and stale-result protection; never send raw endpoint errors.

Tests use disposable auth files and stubbed fetch; they never contact the endpoint. The IPC test
evaluates only the relevant extracted registration and save handler, without importing Electron.
Live endpoint compatibility and the Electron bridge remain integration/CI verification boundaries.

### Search

| IPC | Args | Returns |
|---|---|---|
| `search` | `(type, query, titleOnly)` | FTS5 result rows. The index holds two types, `session` (subagent rows included) and `memory`, and the renderer queries only those; `plan` and `work-file` rows are legacy and deleted at startup |
| `search-reveal-hidden` | `(ids)` | `{ ok: true, count }`. Replaces main's `searchRevealedIds` with at most 200 non-empty string ids (a `sub:` id kept as its parent's id); the projects build lists them like open sessions. See session-cache.md, "Search" |
| `rebuild-cache` | — | Force a full re-index (heavy) |

### Settings

`openSettingsViewer(scope, projectPath, folderKey, { section })` reads the optional fourth argument
via `arguments[3]`, preserving the three-parameter declaration required by the folder-key source
test; no new IPC. Valid explicit section wins over `settingsSection:global` /
`settingsSection:project` in localStorage. Unknown explicit IDs fall back to remembered page then
`general` / `launch`; ignore storage failures. Global pages: `general`, `sessions`, `keyboard`,
`automation`, `remote`, `integrations`, `archived`, `advanced`; project pages: `launch`, `project`.

- Reparent existing rows before wiring handlers; hidden pages stay in DOM with field IDs and one
  Save path. `#sv-filter` matches trimmed case-insensitive substrings of `.settings-label` /
  `.settings-description` on input. `data-settings-filter-exclude` removes marked
  elements/descendants (clone nested descriptions, never mutate live DOM): CLI availability/locks,
  version/update, ActivityWatch destination/URL/status, hosts/status and trace paths/entries.
  Controls, Use global default, options, shortcuts and host buttons supply no text.
- Filter hides unmatched rows, empty groups and disclosure prose, stacking matches in one scroller;
  it builds no index, reads no IDs/values, rerenders no controls and never enters dirty state. Dim
  no-match nav items but keep operable; selecting remembers page without leaving filter. Tab enters
  a visible match or Save. Escape consumes the key, clears and retains focus; clearing restores
  selected page/groups. Reopen with empty filter. Exclude Archived and its DOM, project identity and
  Danger zone (no settings rows). ResizeObserver alone drives narrow layout; filter remains above
  horizontal nav. `test/dom-settings-nav.test.js` pins DOM/CSS.
- Project identity uses deletion's path/folder-key lookup after shell profiles load: name, full
  path, host label, folder key, cached top-level non-terminal session counts including archives.
  Both counts use `!s.parentSessionId && s.type !== 'terminal'`; there is no shared predicate.
  Parent filtering matches `renderDefaultStatus`/sidebar; terminal filtering matches app background
  projection. Sidebar active count additionally excludes archived rows. Host labels fall back to
  alias without `remoteHostLabel`; absent cache keeps supplied identity and counts Unavailable. Use
  textContent.
- Move Archive/Delete Project into Danger zone before wiring; preserve IDs, deletion busy keys and
  handlers. Archive errors use OK-only `appAlert` from `public/app-dialogs.js`. Footer contains only
  Cancel/Save Settings, outside `.settings-form`, as last `#settings-viewer` child
  `.settings-footer`; locate buttons through `footer`/`saveButton`, never form/body. `updateDirty()`
  toggles Save's `dirty`. Identity wraps via existing ResizeObserver; add no layout mode, triggers
  or archive API. Host-list/refresh defaults belong in `SETTING_DEFAULTS`.

Each page scrolls independently; navigation and the footer stay outside that scroll. A viewer
ResizeObserver selects the horizontal navigation below 720 px; there is no layout preference. It
disconnects on close or reopen. Navigation uses roving tabindex, arrow keys in both layouts,
Home/End and Tab into the selected page. The active item scrolls into view when the narrow strip
opens or changes selection.

- Dirty compares rendered `data-initial`, host and shortcut snapshots; exclude live reporting/debug
  switches. Capture submitted values before IPC. Disable Save during request (fields editable);
  later edits/rejected hosts stay dirty. SDK filter/IDE notice use last-applied values on repeated
  Save, separate from immutable `fieldValue` bindings required by defaults tests.
- Write normalized numbers/trimmed text back only if controls still equal submission; baseline uses
  normalized values even when later edits remain. Use global default resolves explicitly defined
  global values (including null), else `SETTING_DEFAULTS[field]`, preserving later edits.
  Rendering/baseline map null text to empty string, checkboxes to booleans and legacy browser
  `managed` to `off`.
- With no rejected host, unchanged pre-await editor snapshot and normalized submission, replace
  editor/baseline with copies of stored hosts (trim aliases/labels, drop empty aliases). Never share
  mutable host objects with deferred persistence/app labels. Unchanged hosts retain DOM and
  pending/completed Check host results across unrelated Save; rejected/edited rows remain
  visible/dirty.
- Refresh snapshots, show `saved` for the code's 1500 ms timer, keep open; Cancel discards without
  prompt. Reporting/diagnostics prose uses native details/summary. Unlisted rows retain their group
  in Advanced(global)/Launch(project); reporting keeps bottom corners/spacing. Tests:
  `test/dom-settings-nav.test.js`.

| IPC | Notes |
|---|---|
| `get-setting` / `set-setting` / `delete-setting` | Generic key/value over `settings` table. `set-setting('global', value)` replaces the whole object; no renderer path sends one any more (global writes go through `merge-global-settings`). |
| `merge-global-settings` | `(patch, remove?)` — bridge `mergeGlobalSettings`. The writer command `mergeGlobal` reads the stored `global`, applies `patch`, deletes each `remove` key, runs the harness guard and writes, in one writer turn. `saveGlobalSettings` (renderer: global Settings Save, sidebar width, sidebar removals) and `persistWorkingSet` (patch `{ openWorkingSet }` only) use it instead of a renderer read followed by `set-setting`, so a write landing between the two (the startup migration, a main-side `patchGlobal`) is never overwritten by a stale snapshot. Same main-side reactions as `set-setting('global')` (theme, Codex usage, update channel, harness watchers). A non-object patch throws; non-string `remove` entries are dropped. See session-index-writer.md. |
| `get-settings-by-prefix` | `(prefix)` accepts only the non-empty string `continuationChoice:` and returns an object of matching keys and values; other prefixes throw before reading settings. Bridge: `getSettingsByPrefix`. Used to load continuation choices before restore and reload. |
| `get-effective-settings` | `(projectPath)` — resolves global + project overrides |
| `get-harnesses` | `()` → `[{ id, label, available, enabled, isDefault, capabilities }]` for every registered CLI adapter (`capabilities` is a plain copy of the adapter's flags); `enabled` reflects `global.disabledHarnesses`. Bridge: `getHarnesses`. See cli-harnesses.md ("Picker, toggles and settings"). |
| `get-harness-models` | `(runtime)` → the adapter's model catalog (`[{ slug, label, efforts, defaultEffort, visible }]`, Codex reads `$CODEX_HOME/models_cache.json`), `[]` when it has none. Bridge: `getHarnessModels`. |
| `get-shell-profiles` | Configured shell list |
| `get-schedule-creator-command` / `create-schedule-session` / `run-schedule-now` | Schedule integration |

**One table of defaults.** `SETTING_DEFAULTS` lives in `public/setting-defaults.js`, a dual-mode
file: `main.js` requires it, `index.html` loads it as a classic script, so both processes resolve a
missing key to the same value. `get-effective-settings` returns project value → global value → that
table, and `settings-panel.js`'s `fieldValue()` resolves in the same order — the panel therefore
displays what a session will get. No renderer file carries a default of its own;
`test/setting-defaults.test.js` fails if one appears.

An explicitly saved `null` (permission mode "Default", which omits `--permission-mode`) is a value,
not an absence: the merge overrides on `!== undefined` only, so it is never promoted to the table's
`'auto'`.

Browser compatibility: `browserMode` defaults to `off`. The shared `normalizeBrowserSettings`
returns a copy and normalizes each stored scope before main or the panel merges it. An explicit
valid mode wins over legacy `chrome`; exact legacy true maps to `claude-in-chrome`, false to `off`,
and an absent browser choice stays absent so it inherits. Invalid modes, including null, report a
diagnostic and become explicit Off. Main warns once per stored scope and invalid JSON value for the
lifetime of the process, including across changes back to a previously diagnosed value. Other
settings retain their existing null semantics. Saving either scope removes `chrome`; global save
retains unrelated keys, while project save keeps only overridden fields. Use global removes the
project browser override. Reads never write settings.

Global/project settings and New/Resume dialogs offer Browser: Off / Claude in Chrome on every
platform. Managed is recognized for forward compatibility but is not offered or activated. A stored
Managed choice displays Off in these controls without rewriting storage on open; an explicit
save/launch uses the displayed choice. Settings affect subsequent launches. Fork, restore, ordinary
open and the interactive schedule creator use the shared default resolver. There is no managed
browser lifecycle, browser IPC or MCP handoff.

`receiveBetaVersions` is global-only in the panel and defaults to false in the shared table.
`set-setting('global', ...)` re-reads the saved row and applies its channel to
`autoUpdater.allowPrerelease` immediately. Startup applies it before scheduling update checks and
logs `stable` or `beta`. Automatic downloads remain controlled separately by `autoUpdate`; manual
checks use the same channel. No downgrade is enabled because the SQLite cache only migrates forward.
Beta versions use `X.Y.Z-beta.N`; finals are rebuilt as `X.Y.Z`, so the installed version identifies
a beta; releases before 0.1.0 were promoted by flag and do not. Channel mechanics are in
[releasing.md](../../docs/releasing.md#update-channels).

### File panel (IDE mode)

| IPC | Args |
|---|---|
| `read-file-for-panel` / `save-file-for-panel` | Absolute local file paths, guarded by sensitive/Git-metadata checks and read/save validation; no project-containment allowlist. Remote reads are read-only and use session-target guards |
| `resolve-terminal-paths` | `(sessionId, texts[])` — may the panel open these paths? One call carries every unknown candidate on a hovered line, at most 64. Relative text resolves against the session's own cwd, main-side. Returns one `{ok: true, path}` or `{ok: false, reason}` per input; reads bytes, returns none. Backs the terminal link provider — see `.ai/contexts/terminal-path-links.md` |
| `watch-file` / `unwatch-file` | fs.watch wrapper, emits `file-changed` event. The registry is keyed by resolved path and is released either one path at a time by `unwatch-file`, or wholesale by `closeAllFileWatchers()` in the window-`closed` handler, alongside `changesWatchers.closeAll()` and the subagent watches. A closing window sends no `unwatch-file`, so that teardown is what bounds these descriptors to the window's lifetime; it swallows a `close()` that throws, since a handle whose file is already gone must not strand the rest of the teardown. |

### Changes panel (issue #251)

A git-status view in the same right-hand file panel, for local and remote sessions alike; a local
session's changed file is editable in place. Full design (parser, runner, quoting, cwd resolution,
refresh triggers, editing): `.ai/contexts/changes-view.md`. User-facing: `docs/changes-view.md`.

| IPC | Args | Returns | Notes |
|---|---|---|---|
| `git-changes-status` | `(sessionId)` | `{ok, kind, branch, files, totals, untrackedCollapsed} \| {ok:false, reason?, error}` | `git status --porcelain=v2 --branch -uall` + `git diff --numstat` + `git diff --cached --numstat`, merged by `git-changes.js`'s `mergeChanges()`. A `-uall` run too large for the transport falls back to git's default untracked mode and reports `untrackedCollapsed: true`. `kind` is `'local'` or `'remote'` — the renderer decides from it whether the panel is editable. A cwd with no work tree comes back `reason: 'not-a-repo'` — the panel's plain-language "not a git repository" line; every other failure carries a bounded message and no reason, including a repository git refuses to open. Telling the two apart is `git rev-parse --is-inside-work-tree` plus a filesystem walk, never a message match — see `.ai/contexts/changes-view.md` ("Not a repository"). |
| `git-changes-diff` | `(sessionId, filePath, staged, untracked)` | `{ok, content, truncated, added, deleted} \| {ok:false, error}` | `git diff [--cached] -- <filePath>`, or `git diff --no-index -- /dev/null <filePath>` when `untracked`; capped at 512 KB. `added`/`deleted` are filled for an untracked file only — see `.ai/contexts/changes-view.md` ("Untracked files"). |
| `git-changes-file` | `(sessionId, filePath, {staged})` | `{ok, original, current, version, binary, truncated} \| {ok:false, error, reason}` | The content pair behind the editable diff: `git cat-file blob :<path>` (or `HEAD:<path>` when `staged`) and the working-tree file, both LF-normalised and strictly UTF-8. `version` is an opaque token the renderer hands back on save. Local sessions only. `reason` is one of `invalid-path`, `repo`, `missing`, `outside`, `symlink`, `hardlink`, `git-dir`, `sensitive`, `not-a-file`, `binary`, `too-large`, `encoding`, `mixed-eol`, `git`, `remote`. |
| `git-changes-save` | `(sessionId, filePath, content, version)` | `{ok:true, version} \| {ok:false, error, reason}` | Writes the working-tree file the guard resolved, re-applying its line endings, and returns the token for the next save. Refused with `reason:'stale'` when the file changed since `version` was issued, and with `invalid-version` when no token is passed. Local sessions only; never creates a file. |
| `git-changes-watch` / `git-changes-unwatch` | `(sessionId, filePath)` | `{ok:true} \| {ok:false, error, reason}` | `fs.watch` on the path the same guard resolves, through `git-changes-watch.js`'s registry, keyed by session + repo-relative path. Emits `git-changes-file-changed(sessionId, filePath)` (debounced 300 ms) — the repo-relative path, never the resolved one. A `rename` event re-arms the watch, since an atomic replacement otherwise silences it. |

`filePath` is repo-relative in all four. No absolute path crosses this boundary in either direction:
the session's cwd is re-resolved main-side on every call, and the absolute path built from it is
used and discarded there.

### Background agents (see `.ai/contexts/bg-agents.md`)

| IPC | Args | Returns | Notes |
|---|---|---|---|
| `get-bg-agents` | — | `{roster, daemonReachable}` | Arms the watchers on first call, re-subscribes the `bg-agents-changed` push on every call, then reconciles through `claude agents --json --all`. Handler in `bg-agents-ipc.js`. |
| `check-bg-agent-verb` | `(verb, id)` | `{ok, error?}` | Check only: `stop` \| `respawn` \| `rm`, id validated against `JOB_ID_RE`. Shares the execution guard; no CLI call or roster reconcile. Stop passes through unknown or hosted state. Bridge: `checkBgAgentVerb`; renderer Stop/Delete await it before confirmation and display refusals in the detail. Execution checks afresh after confirmation. |
| `bg-agent-verb` | `(verb, id)` | `{ok, error?, code?, resume?, id?, sessionId?}` | `stop` \| `respawn` \| `resume-background` \| `rm` \| `dismiss`; lost-job Respawn returns `code: 'job-not-found'` and, only with a valid job cwd/UUID and existing transcript, `resume: {sessionId, cwd}`. Explicit `resume-background` consumes that offer, rereads its target, shares Respawn admission/liveness checks and returns the new job ID when parsed; only the job ID crosses into the action, never renderer launch flags. Bridge remains `bgAgentVerb`; id validated against `JOB_ID_RE`; `respawn`/`rm` refused on a live (`working`/`blocked`) job. `dismiss` is hide-only, requires a prior failed Stop for the same job revision and no live carrier or local attach, and persists the revision under `dismissedBgJob:<id>` through the settings writer; it neither stops nor deletes the job. |
| `dispatch-bg-agent` | `(fields)` | `{ok, id?, error?}` | `claude --bg …` in `fields.cwd`. |
| `bg-agent-live-job` | `(sessionId)` | `{known, job} \| {known:false, reason}` | `liveJobCheck`; `stopBeforeArchive` refuses on a live job or an unknown answer. |
| `restore-background-job` | `(sessionId, {attachOnly?}?)` | `{action:'attach', sessionId, jobId} \| {action:'respawned-not-attached', jobId} \| {action:'refuse', reason, jobId?, recovery?, missing?, code?, resume?}` | Scoped to saved `bg: true` working-set members; S1a classification, checked respawn for proven-dead workers, then a live bg descriptor within 15 s. Unknown refuses; stopped offers explicit Respawn. `missing: true` releases the saved background entry for a later ordinary guarded resume. `attachOnly` never respawns. Bridge: `restoreBackgroundJob`. |

`open-terminal` accepts `sessionOptions = {type: 'attach', jobId, cwd}` and runs `claude attach
<jobId>`; `stop-session` on such a session detaches (`{ok, detached: true}`).

### Touched files (issue #309)

| IPC | Args | Returns | Notes |
|---|---|---|---|
| `session-touched-files` | `(sessionId, {diskInfo?, windowDays?}?)` | `{ok, files, unresolved, omitted, coverage} \| {ok:false, reason?, error}` | The files the session's file tools touched, from its transcript and its subagents'. `files` rows are `{path, state, openable, tools, count, sources}` with `state` one of `present`, `gone`, `unreadable`, `refused`, `not-file`, `unknown` (remote rows until the host answers); `unresolved` rows carry the raw text and a reason, never a `path`. `reason` may be `no-transcript`; local and mirrored remote sessions are accepted and a `sub:` id is refused. Remote disk failures keep rows `unknown`, not `gone`. Full design: `.ai/contexts/touched-files.md`. |

This is the one handler whose *output* is a list of absolute paths taken from attacker-influenced
data. Listing is not opening: the renderer opens a row through `read-file-for-panel` and its guards,
never through this IPC. A remote row supplies `{editor: true, sessionId}`; main resolves the remote
Changes target and uses `readRemoteTouchedFile`, with a 2 MiB byte cap, binary and strict UTF-8
guards, canonical credential/metadata checks and read-only output. An unknown remote target never
falls back to local disk IO.

### Misc

| IPC | Notes |
|---|---|
| `open-external` | Opens HTTP and HTTPS URLs (`/^https?:\/\//i`) in the OS browser |
| `open-main-log` | No arguments; opens the main-selected, validated application log path and returns `{ok, error?}`. |
| `open-path` | Resolves a non-empty string path, applies the extension allowlist when `viewer` is set, then `isSensitivePath`, before `shell.openPath`. Returns the OS error string (empty on success), or `undefined` on refusal. |
| `show-item-in-folder` | Requires a string absolute path, resolves it, checks raw Git segments, native-realpath Git segments, `isSensitivePath`, then regular-file status, in that order, before `shell.showItemInFolder`. Returns `{ok:true}` or `{ok:false, reason}` including IO failures. |
| `clipboard-write-text` | Main-process clipboard write; registered by `src/main/app/clipboard-ipc.js`, traced as `clipboard.write-text` |
| `get-app-version` | From package.json |
| `whats-new-startup` / `whats-new-dismissed` | The What's new dialog: the `CHANGELOG.md` sections to show on startup (or `null`), and recording the running version as `lastSeenVersion` when it closes. Help → What's new sends `show-whats-new` with the running version's section. See `docs/changelog.md` |
| `updater-check` / `updater-download` / `updater-install` | electron-updater |
| `read-clipboard` / `clipboard-has-image` | Main-process clipboard reads (text; whether an image is on it); `src/main/app/clipboard-ipc.js`, traced as `clipboard.read-text` / `clipboard.has-image` |
| `toggle-full-screen` / `popup-app-menu` | The frameless window's strip and ☰ menu — see window-frame.md |
| `get-indexing-state` | `{finished}` — whether the first index pass is done; `indexing-finished` pushes the same news. See session-cache.md |
| `get-last-known-projects` | `{defaultProjects, allProjects, savedAt}` or `null` — the last accepted paired `get-projects` reply persisted by main, for the provisional sidebar at startup. See "Last known projects (#1125)" |
| `get-task-snapshots` | The task registry's snapshots for live sessions; pushes follow on `task-snapshot` / `task-rekey`. See session-state.md |
| `get-activity-trace-state` | Debug-mode state for Settings → Diagnostics; `activity-trace-state` pushes changes. See `docs/activity-trace.md` |
| `get-activity-reporting-state` / `set-activity-reporting-enabled` | ActivityWatch reporting — see activitywatch.md |
| `get-project-archive-plan` / `reenable-project-schedules` / `dismiss-schedule-reenable-offer` | Archive project planning and the schedule re-enable offer — see session-cache.md |
| `remote-hosts-apply` / `remote-hosts-refresh` / `remote-host-refresh` / `remote-host-enrol-check` / `remote-launch-session` / `remote-send-prompt` | Remote hosts — see session-cache.md and `docs/remote-hosts.md` |

### Send (fire-and-forget, renderer → main)

| IPC | Notes |
|---|---|
| `terminal-input` | Forward keypress to PTY |
| `terminal-resize` | Resize PTY columns/rows |
| `close-terminal` | Renderer signals tab closed |
| `mcp-diff-response` | Diff accept/reject from MCP IDE mode |
| `activity-trace` | Renderer probe → the trace file. Registered unconditionally; the trace writer drops the record while tracing is off (see below) |
| `session-projection-changed` | Projection diagnostic record; main-frame sender only, validated by `validateSessionProjectionRecord` — see "Projects conflicts and projection diagnostics" below |
| `terminal-backlog` | Renderer backlog record for the power log; main-frame sender only — see "Terminal backlog" above |
| `ui-notice-log` | One notice/dialog record for `main.log` — see "UI notice log" above |
| `trigger-session-action-result` | The renderer's answer to `trigger-session-action` — see "Trigger renderer broker" above |
| `activity-focus` / `activity-titles` | Focused session and running-session titles for ActivityWatch — see activitywatch.md |
| `updater-close` | The updater window closed |
| `main-error-notices-ready` | No arguments; active renderer has installed the main-error listener. Arms delivery and flushes pending errors. |
| `main-error-notices-dismissed` | `ids: string[]` (at most five strings); only the active renderer may send it, after the user dismisses the group. A payload of the wrong type or length is rejected whole; otherwise main forgets the ids it still knows and ignores unknown or evicted ones, so concurrent deliveries of other ids survive. |
| `exit-background-cancel` / `unsaved-check-phase` / `unsaved-pong` / `unsaved-dialog` / `unsaved-ready` / `unsaved-check-ack` / `unsaved-check-result` / `unsaved-check-reason-done` | The exit flow's unsaved-edits handshake, handled in `unsaved-guard.js` — see window-frame.md |

### Events (main → renderer)

`terminal-data`, `session-detected` (preload listener only: main never emits it, see "Busy-state
reconciliation"), `process-exited`, `remote-resize-allowed`, `terminal-notification` (`sessionId,
message, kind` — `kind` is the session harness's `classifyNotification` verdict, see
cli-harnesses.md), `cli-busy-state`, `session-forked`, `subagent-spawned`, `subagent-completed`,
`subagent-watch-event`, `projects-changed`, `status-update`, `indexing-progress`, `file-changed`,
`mcp-open-diff`, `mcp-open-file`, `mcp-close-all-diffs`, `mcp-close-tab`, `updater-event`,
`main-process-error`, `show-whats-new`, `session-transcript-activity`, `bg-agents-changed`,
`bg-handoff-notice`, `git-changes-file-changed`, `remote-activity`, `activity-trace-state`,
`indexing-finished`, `task-snapshot`, `task-rekey`, `mcp-status`, `full-screen-changed`,
`exit-background-progress`, `exit-attempt-invalidated`, `exit-flush`, `unsaved-check`,
`unsaved-check-reason`, `unsaved-ping`, `terminal-backlog-request`, `trigger-session-action`,
`schedule-run-exit` (now also carrying `persistenceError` when a result was not recorded, sent even
for exit code 0), `schedule-health` (scheduler health snapshot with `revision`, see "Schedules"),
`project-delete-recovery`, `schedules-tab-migrated`, `schedule-history-imported` (no payload; sent
on each progress and settle of the schedule history import; preload
`onScheduleHistoryImported(callback)` calls `callback()`), `project-delete-schedules-changed` (see
"Project deletion callbacks")

`schedules-tab-migrated` carries no payload; preload `onSchedulesTabMigrated(callback)` calls
`callback()` with no argument. Main sends it at most once per launch, only when the one-time
Schedules tab migration finished after the startup wait and returned `turned-on`; an in-time result,
`marked`, `none` or a failure sends nothing. The renderer re-reads `global`, applies the tab and
updates an open Settings form's untouched Schedules toggle. See
[schedule-runner.md](schedule-runner.md), "Schedules tab".

`onProjectsChanged(callback)` forwards the main-side `{ cause: string[] }` payload. Schedules
filters these causes before queuing a bounded debounce; see
[schedule-runner.md](schedule-runner.md), "Schedules tab". Other subscribers may ignore the payload.

`remote-resize-allowed(sessionId)` is emitted once when a live remote attach promotes from shared to
solo. `preload.onRemoteResizeAllowed` forwards the id to the renderer, which enables solo sizing and
schedules a fitted resize. Initial solo attaches and failed promotions emit no event; there is no
reverse notification. See `.ai/contexts/terminal-refresh.md`.

`session-transcript-activity` and `remote-activity` (see `.ai/contexts/session-cache.md`, "Remote
hosts — busy spinner") each carry one of two payload shapes on the same channel — a subagent write
is never a second event (issue #247): `{ sessionId, at }` for a top-level transcript, or `{
parentSessionId, agentId, at, kind: 'subagent' }` (plus `alias` for `remote-activity`) when the
write is a subagent leg attributed to its parent. See `.ai/contexts/subagent-observability.md`
("Attribution across sources") for the attribution and `.ai/contexts/session-state.md` for how each
adapter applies it.

- **`indexing-progress`**: `{coldStart, current, total, sessionsSoFar, done, error?}`. Fired only
  from `populateCacheViaWorker()` when the `initial_scan_complete` marker was absent at call time (a
  genuine first launch, a post-migration reset, or the resume of an interrupted first scan) — never
  on a routine warm-start rebuild. Throttled to ~4 events/s; the first event and the final
  `done:true` always pass. `done:true` with `error` means the scan failed and the renderer shows the
  failure in the banner instead of hiding it. Drives the renderer's dismissible first-run banner
  (`public/app.js`'s `updateIndexingBanner`); see `.ai/contexts/session-cache.md`.
- **`session-transcript-activity`**: `{sessionId, at}` for a top-level transcript, or
  `{parentSessionId, agentId, at, kind: 'subagent'}` for a subagent leg (issue #247) whose parent
  has no live PTY. Fired from inside the raw `fs.watch(PROJECTS_DIR, ...)` callback in
  `startProjectsWatcher()` — deliberately **not** routed through the debounced `flushChanges()` /
  `notifyRendererProjectsChanged()` path that also lives there, so it reaches the renderer well
  before the 500ms debounce plus the cache refresh it triggers. The top-level shape fires for a
  session transcript (`<folder>/<sessionId>.jsonl`, two path segments) whose sessionId has no live
  PTY in `activeSessions` (`sessionHasPty()`, main.js — the OSC busy/attention path already owns a
  PTY-backed row). Coalesced to at most one emission per second per session (per parent and agent
  for the subagent shape) by `local-transcript-activity.js`'s `createLocalTranscriptTracker()`; the
  renderer adapters branch on `kind === 'subagent'`. Feeds `public/local-transcript-adapter.js`
  (`window.api.onSessionTranscriptActivity`) — the `local-transcript` adapter in
  `.ai/contexts/session-state.md`.

## Invariants

- **No `nodeIntegration` in renderer**. The renderer can only call what's in `window.api`.
  `contextIsolation: true` is mandatory in BrowserWindow options.
- **Every IPC must validate its arguments** at the main-side handler. The renderer is trusted-ish
  (single user, single window) but a compromised renderer should not be able to escape the user's
  working directories.
- **Path-touching IPCs (`read-file-for-panel`, `read-memory`, `run-schedule-now`, `delete-worktree`,
  etc.) MUST guard their paths, and the guard must resolve on disk, not just `path.resolve()`**.
  `path.resolve()` normalises `..` but does not follow symlinks — a path can look contained by every
  string check and still open a file somewhere else through a symlinked directory. The shared
  primitive is `resolveOnDisk()` in `resolve-path-on-disk.js` (realpath, or `null` when nothing
  exists there yet); it is called *inside* the guards, not duplicated at each call site:
- `isSensitivePath` / `resolveAllowedMemoryPath` (+ its boolean form `isAllowedMemoryPath`) /
  `isKnownProjectRoot` (`ipc-path-validator.js`) — denylist, allowlist, and
  exact-match-against-known-projects, used by the memory, file-panel and worktree handlers.
  `resolveAllowedMemoryPath` returns the resolved path, not a boolean, and callers that go on to
  read/write MUST use that returned value for the operation — a caller that re-resolves its own
  literal path afterwards reopens a TOCTOU (checked path and used path can diverge if a symlinked
  ancestor is swapped in between). See `resolve-path-on-disk.js` for the documented gap when the
  target does not exist yet.
- `resolveDeletionTargets` (`delete-session-target.js`) — session deletion, the first handler to
  need this and the source the primitive was extracted from.
- `resolveRunNowTarget` (`run-schedule-now-target.js`) — `run-schedule-now`'s shape + allowlist
  check, run before any read or spawn. Four duties, and which path each one answers for matters: the
  **directory shape** (`.claude/commands` parents) is checked on the *requested* path, because what
  makes a file a schedule is the directory that lists it, and a versioned configuration is linked in
  there from a repo elsewhere on disk; the **filename** is checked on the requested path *and again
  on the disk-resolved target*, so the listing directory decides where a schedule may be linked from
  but never what it may point at; `isSensitivePath` refuses a resolved target in a credential
  location; and `isAllowedMemoryPath` runs on the disk-resolved file **and** on the disk-resolved
  project root the run is spawned in, which with a linked-in schedule is not derivable from the
  file. Dropping any one of the four is caught by `test/run-schedule-now-target.test.js`. A handler
  that reads *content* back to the renderer (file panel, memory) and a handler that only decides
  *whether to run a command* (`run-schedule-now`) both need a guard, and neither one is safe with
  `path.resolve()` alone.
- **Trust boundary is the contextBridge call**. Anything passed across must survive structured-clone
  serialization. No functions, no DOM nodes, no class instances — only plain JSON.
- **Async handlers return promises**. Renderer uses `await window.api.foo(...)`. Throws cross the
  boundary as rejected promises; return `{ok, error}` if you want graceful failure handling on the
  renderer side.
- **Never call a method on `session.pty` directly.** Go through `src/main/terminals/pty-ops.js`
  (`resizePty` / `killPty` / `writePty`, or the generic `withPty`). See "PTY operations race the
  exit" below.

### IPC path-guard inventory

Main applies the `open-path` extension allowlist only when the caller sends `viewer`. It guards
against a renderer bug, not a hostile renderer, which can omit the flag. The terminal menu's
unflagged call retains its existing behavior (#1025 spec section 3).

| IPC | Guard | Kind |
|---|---|---|
| `set-schedule-enabled` | `listScheduleFiles(await scheduleProjects().list())` exact path equality, boolean argument, unlinked file and readable front matter; skip missed catch-up before enabling | current registry listing + disk-resolved link guard |
| `delete-schedule-file` | `listScheduleFiles(await scheduleProjects().list())` exact path equality, then `scheduleFileUnlinked(projectRoot, filePath)` immediately before file operations; linked files return `linked file: edit it at its source` | current registry listing + disk-resolved link guard |
| `create-schedule-file` | `projectPath` must match the awaited schedule registry by `normalizeProjectPath`; reject archived projects; require `realpath(commandsDir) === join(realpath(projectPath), '.claude', 'commands')`; target filename comes only from a validated slug; publish by `linkSync` without overwriting | current registry + realpath directory guard + exclusive publication |
| `read-memory` / `save-memory` | `resolveAllowedMemoryPath` (read/write the returned path, not the caller's own re-resolved one) | disk-resolved allowlist |
| `get-memories` (the list, and the FTS bodies it indexes) | `acceptMdFile` (`scan-md-files.js`) applies `isSensitivePath` itself and the `isAllowedMemoryPath` predicate `get-memories` passes in; `scanMdFiles` is the directory-wide form of it, and the project-root `CLAUDE.md`/`GEMINI.md`/`agents.md` go through it by name | disk-resolved denylist + allowlist — `file-lists.js:listMemories` captures accepted content in `bodies`; `workers/file-lists-query.js` indexes those bodies without rereading. A later `read-memory` independently uses `resolveAllowedMemoryPath`. Keep the scanner-owned denylist: allowed project containment does not exclude its `.ssh`/`.env` |
| `prune-diagnostic-files` | `days` must be a valid retention and `files` an array; each candidate's `filePath` must sit directly in one of the diagnostic source directories (real-path comparison, basename matching that source), and its `size`, `mtimeMs`, `ino` and `dev` must still match an eligible file (a regular file, not a symlink, not the active main log or trace, older than `days`) before `unlinkSync` (`src/main/shared/diagnostic-files.js`) | directory allowlist + identity recheck; anything else is skipped |
| `open-main-log` | Main chooses electron-log's path; requires a string absolute path and `!isSensitivePath` before `shell.openPath`. | no renderer-supplied path; disk-resolved denylist |
| `open-path` | Non-empty string and `path.resolve`. With `opts.viewer`, refuse Windows colons after the drive prefix (ADS); require both the requested and native-realpath target extensions in the [viewer allowlist](viewer-panel.md#local-file-actions-1203), case insensitive; apply `isSensitivePath` to both paths and require `fs.statSync(real).isFile()`. Open the canonical target; any validation error refuses. Unflagged calls retain the sensitive-path guard and resolved-path opener. | caller-selected allowlist + disk-resolved denylist + regular-file and ADS checks |
| `show-item-in-folder` | String and `path.isAbsolute`, `path.resolve`, raw `hasGitSegment`, `hasGitSegment(fs.realpathSync.native(resolved))`, `isSensitivePath`, then `fs.statSync(resolved).isFile()`, before `shell.showItemInFolder`. IO failures return `{ok:false, reason}`. | shape + raw/canonical Git metadata refusal + disk-resolved denylist + regular-file check |
| `read-file-for-panel` / `save-file-for-panel` / `watch-file` | Local: `isSensitivePath`. Remote panel reads resolve the session target and guard the literal and canonical host path. Main refuses saves whose `opts.sessionId` resolves remotely; remote reads return `readOnly:true`, which the renderer enforces before save. Main does not remember remote-opened paths: an omitted session option follows the guarded local route. | disk-resolved denylist + session-qualified remote write refusal |
| `resolve-terminal-paths` | `resolveTerminalPaths` / `resolveTerminalPathTarget` (`src/main/terminals/terminal-path-target.js`, async, 8 checks in flight): the session cwd for a relative path, existence, then `isSensitivePath` on the resolved path, then regular-file-ness, `PANEL_FILE_MAX_BYTES` and a NUL-byte sniff | disk-resolved denylist, strictly narrower than `read-file-for-panel` — its whole input is untrusted terminal output, and its answer decides whether a path is even offered as a link. Existence is tested before the denylist because most candidates on a line of prose are not files; a path that exists still passes the denylist before anything else is decided. A remote session is refused outright, and so is one whose working directory cannot be resolved — otherwise an unresolvable remote would fall back to stat-ing the local disk. A panel shell (`panelFor`) resolves through its owning session |
| `check-delete-worktree` / `delete-worktree` / `worktree-status` | Shared `checkDeleteWorktree`: `WORKTREE_PATH_RE` (shape) + `isKnownProjectRoot` (disk-resolved exact match) | shape + disk-resolved allowlist |
| `delete-session-preview` / `delete-session` | `deleteSessionGuard` then `resolveRowDeletionTargets` (`delete-session-target.js`) | full live/background/unknown-state guard + disk-resolved containment |
| `run-schedule-now` | `resolveRunNowTarget` (`run-schedule-now-target.js`), which composes directory shape (requested path) + filename shape (requested **and** resolved) + `isSensitivePath` + `isAllowedMemoryPath` on both the resolved file and the resolved project root | disk-resolved allowlist + denylist — **the only handler in the app that both reads a file and spawns a process from a renderer-supplied path; the file's content becomes a prompt sent to the model, so the resolved target is constrained, not just its location** |
| `read-activity-trace-file` / `delete-activity-trace-file` | `resolveTraceFilePath` (`activity-trace.js`) | ad hoc string (directory + basename pattern), **not disk-resolved** — narrower surface (one generated file family) lowers the stakes, not migrated |
| `add-project` / `remap-project` | none on the probe (`fs.statSync`/`fs.existsSync`/`fs.lstatSync`); the actual write is confined through `encodeProjectPath` | existence/type oracle only — inherent to the feature (both accept an arbitrary disk location by design), not cheaply fixable without breaking it |
| `open-terminal` (`preLaunchCmd`) | `validatePreLaunchCmd` (`src/main/terminals/pre-launch-cmd-guard.js`) | not a path guard — a character allowlist on a raw-shell-by-design string (the documented prefix's character set plus its analogues: `env VAR=val`, `doas`, an absolute binary path); refuse process substitution `<(...)`/`>(...)`, bare `$VAR` expansion and quoted arguments. The real-bash test of the documented shape spawns `bash -l -c` without `-i`: it asserts that the validated prefix runs as an ordinary command line, which does not depend on interactive mode, and `-i` with no TTY is what prints "cannot set terminal process group" (job control) next to the intermittent status 2147483652; the intermittent status is handled in `test/spawn-retry.js` |
| `read-session-jsonl` / `read-subagent-jsonl` / `start-subagent-watch` / `create-schedule-session` | none directly — path is derived from a SQLite key or built via `encodeProjectPath`, not taken verbatim from the renderer | out of scope for a path guard; flag if a renderer-controlled string is ever found reaching the derivation unencoded |
| `git-changes-file` / `git-changes-watch` / `git-changes-unwatch` | `isSafeRevPathOperand` + `resolveTargetInsideRepo` (`git-changes-file.js`): the repo root and git directories come from `git rev-parse --show-toplevel --absolute-git-dir --git-common-dir`, a symlink at the target is refused before anything follows it, and **every remaining check runs on the disk-resolved path** — containment in the root, no `.git` segment, nothing inside a git directory, `isSensitivePath`, regular file | shape + disk-resolved containment + denylist — the operand is `<rev>:<path>`, a *revision*, not a pathspec: `--literal-pathspecs` does not reach it and `--` cannot separate it, so it carries its own guard. See `.ai/contexts/changes-view.md` ("Editing a changed file") |
| `git-changes-save` | `isSafeRepoRelativePath` + the same `resolveTargetInsideRepo`, plus a version token that must still match the bytes on disk; the write runs on the path the guard returned, never on a re-derived one | shape + disk-resolved containment + denylist — **the only write handler in the app whose entire input is a relative path from the renderer**, so containment is the guard, not an afterthought; `save-file-for-panel` next to it has none (it takes an absolute path and checks only `isSensitivePath`, Git segments, symlinks and UTF-8) and is not the precedent to copy here |
| `session-touched-files` | Remote: validated alias and mirror folder, POSIX absolute paths without control characters or `..`, canonical credential/metadata guards on the host, one 64 KiB/20 s disk batch. Local: `isValidChangesSessionId` (no subagent shape), a plain-folder-name check on the cached folder, `resolveTouchedPath` (absolute, no UNC / `\?\` / device form, no control character; relative only against a `verifiedTranscriptCwd`), `isSensitivePathAsync` on every resolved path before its `stat` | shape + disk-resolved denylist — **stat-only**: a path that fails the denylist is listed `refused` and never stat-ed; nothing is read. The click goes to `read-file-for-panel` |
| `git-changes-diff` | `isSafeGitPath`, or `isSafeNoIndexPath` + containment when `untracked` (`git-changes-runner.js`) | a git pathspec relative to an arbitrary (possibly remote) cwd; see `.ai/contexts/changes-view.md` ("Quoting rule") for why this is a denylist, not an allowlist. The untracked variant is a real filesystem operand of `git diff --no-index`, which has no repository-boundary check of its own: on top of the syntactic guard it is resolved with `realpath`/`stat` against the resolved cwd (local) or checked against `git ls-files --others` (remote), git receives the guard's operand rather than the caller's, and the returned diff must name that same path in its `diff --git` line — see "Untracked files" in the same doc |

### Sensitive-path candidates

`isSensitivePath` and `isSensitivePathAsync` (`ipc-path-validator.js`) share one candidate builder,
`sensitiveCandidates` / `sensitiveCandidatesAsync` (`resolve-path-on-disk.js`), and test the
denylist against every spelling it returns:

- the literal path, and the same path with a Windows `\\?\` / `\\.\` prefix removed
  (`\\?\UNC\host\share` becomes `\\host\share`);
- the JS realpath **and** the native realpath. They diverge on Windows: the JS walker keeps 8.3
  short names (`SSH~1` for `.ssh`) and throws `EISDIR` on a `\\?\` path through a junction, while
  `fs.realpath.native` expands the short name and resolves the junction. Either one alone misses a
  spelling the other catches, so both are tried and every result is matched;
- on win32, the same path with trailing dots and spaces removed from each segment (`.ssh.\id_rsa`,
  `.netrc `): Win32 normalisation drops them, so `shell.openPath` reaches the real file while the
  literal string matches nothing. Not applied to `\\?\` paths, which Win32 does not normalise (the
  `\\.\` device prefix is normalised, so those are trimmed);
- when nothing exists at the path yet (a file about to be saved), the first existing ancestor —
  found with one `lstat` per level going up, then resolved the two ways — with the missing tail
  re-attached, otherwise `SSH~1\new-key` would pass because there is nothing to resolve.

Fail closed: if **either** realpath fails for a reason other than `ENOENT`/`ENOTDIR` (`EACCES`,
`EPERM`, `ELOOP`, ...), or an ancestor cannot be `lstat`ed, the path is treated as sensitive even
when the other realpath succeeded: the one that failed may have been the one that sees the
credential location. `resolveOnDisk` / `resolveOnDiskAsync` are unchanged and stay on the JS
realpath (the allowlist and containment checks compare against it). The tests are in
`test/sensitive-path-windows.test.js`; the 8.3 cases skip, with a stated reason, on a volume that
generates no short names.

### Non-obvious behaviors

- **`preload.js` is the *single* surface the renderer sees**. If you add `ipcMain.handle('xyz',
  ...)` but forget to add `xyz: () => ipcRenderer.invoke('xyz')` in preload, the renderer can't call
  it. Symptom: `window.api.xyz is not a function`.
- **Webcontents `send` events vs `invoke`**: `invoke`/`handle` is request-response (returns a
  promise). `send`/`on` is fire-and-forget (no return). Pick based on whether the caller needs the
  result.
- **`webUtils.getPathForFile(file)`** is the only way to get the absolute path of a drag-and-dropped
  file in Electron 28+. Exposed at `window.api.getPathForFile`.
- **Updater events use a single `onUpdaterEvent(type, data)` callback** for all 5+ event types —
  different from the per-event onSubagentSpawned/Completed pattern. Inconsistency tax.

### PTY operations race the exit

`terminal-resize` accepts `(sessionId, cols, rows, refresh)`. The preload `resizeTerminal` takes
`{refresh: true}` as its optional fourth argument and sends the boolean in a single message. The
main resize handler owns the nudge and final-size restoration; see
[terminal-refresh](terminal-refresh.md).

`session.exited` updates on the later `ptyProcess.onExit` tick: a successful liveness check does not
prevent node-pty throwing during resize/write/kill. A throw escaping `ipcMain.on` has no awaiting
caller and reaches the main-process error backstop.

Use `src/main/terminals/pty-ops.js` for session PTYs. Callers perform liveness checks; `withPty`
checks PTY presence and catches synchronous failure. `resizePty` / `writePty` additionally refuse
issued-kill PTYs. The boolean result lets the first-resize nudge skip its follow-up when the PTY is
gone.

`spawnPty` registers `guardPtyInputErrors` immediately on both spawn paths for every PTY (sessions,
shells, SSH attach clients). Asynchronous Windows `_agent.inSocket` errors are logged at warn,
falling back to debug, and absorbed; absent internals and failing access or logging never throw
(#517). `test/pty-input-errors-conpty.test.js` checks the real node-pty input socket in a Windows
child process, including immediate listener registration and EPIPE.

`killPty` is once-only per PTY (`WeakSet`); `resizePty` / `writePty` return false after an issued
kill. External node-pty/ConPTY constraint: a second close before native exit drops the handle can
corrupt the process; a handle-table mutex is not a once-only close guard.
`test/pty-ops-conpty-kill.test.js` probes the real node-pty in a Windows child.

A synchronous `pty.kill()` failure removes that PTY from the issued-kill set. This applies to plain
close and the tracked Windows close callback. A later `stopLocalSession` retries rather than
treating the failed request as pending; successful requests retain the once-only guard. The sidebar
IPC still replies `{ok:true}` for a normal open session even when the backend reports failure.

Both ConPTY suites use `test/pty-ops-conpty-stage.js` to copy node-pty into TEMP. A reusable stage
requires `.complete`, `node-pty/package.json` and every file the source has under `lib/` and
`prebuilds/<platform>-<arch>/` (the ConPTY suites load `conpty.node`, `conpty_console_list.node` and
`conpty/conpty.dll` + `OpenConsole.exe` from there). Check every staged file, not a subset. An
incomplete stage is renamed aside before best-effort removal and atomic publication of a fresh
temporary copy. After relocation, the same completeness check runs on the displaced directory: a
complete stage published in the gap before the rename is restored, or a complete winner already at
the final path is reused and the displaced copy removed. Restore and publication conflicts reuse
only a complete winner; other failures propagate; a displaced copy that vanished before its restore
(ENOENT) leads to a fresh publication. The sweep spares `.tmp-` and `.stale-` siblings younger than
five minutes, so it cannot delete another process's displaced stage mid-restore. This narrows the
race to the two renames, it does not close it: a child resolving node-pty between them still fails,
and a loaded `.node` does not stop a directory from being moved aside on Windows.
`test/pty-ops-conpty-stage.test.js` covers missing components, untouched reuse, relocation and
publication races, including publication just before relocation and a competing winner during
restoration.

The node-pty handle-table mutex does not replace `killPty`'s once-only guard. Native close/resize
races remain a dependency boundary; keep the child-process regression and do not infer safety from a
passing stress run. With `useConptyDll`, `WindowsTerminal.kill` reaches
`ConptyClosePseudoConsole(hpc)`; `PtyKill` leaves the handle registered until native exit.
`g_ptyHandlesMutex` protects table access by `PtyKill`, `PtyResize` and native exit, not a second
close. Treat this native dependency behavior as an external constraint.

### Closing a local PTY on Windows (#897)

Windows tab cleanup uses a resident hidden PowerShell helper and one unnamed native job per
foreground local PTY (`src/main/terminals/`, ADR 0005). At app ready, main configures the singleton
once and starts it without awaiting startup. `windowsJobHelper()` only retrieves it; configuring it
again with different function bindings throws instead of silently keeping the first ones. Requests
for the same job ID run through a per-ID FIFO. An observation retains its pending reply while
release, termination or reassignment waits behind it; different IDs remain independent. Replies
advance that ID's queue, and helper failure settles both in-flight and waiting requests. The
PowerShell wire format and job IDs remain unchanged. First and restored tabs never wait for
compilation. Queued assignments wait for `ready` (15 s startup deadline). Node reads the packaged
`.ps1` with asar-aware fs.readFileSync; build.files includes src/**/*, and no archive path goes to
PowerShell. The absolute System32 executable runs with -NoProfile, -NonInteractive, -EncodedCommand,
windowsHide and SilentlyContinue; Add-Type compiles the P/Invoke C# once. No compilation occurs on
the close path. Closing a tab while its assignment is still queued cancels that assignment and uses
plain ConPTY close; hidden processes may remain. The helper warns once per app session for this
early-close case and remains available for later tabs. This warning also covers a close before
node-pty has submitted the root PID. Release before readiness cancels the assignment silently.

- Every local Windows PTY uses a job with no limit flags: no `JOB_OBJECT_LIMIT_BREAKAWAY_OK`
  (0x800), `JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK` (0x1000), or `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
  Handle close, helper death, transport/protocol failure and timeout kill no members. This applies
  to Git bash, PowerShell, Claude and plain tabs.
- External Windows constraint: an explicit `CREATE_BREAKAWAY_FROM_JOB` can fail with
  `ERROR_ACCESS_DENIED` (5) under zero flags. Processes launched outside the job (including an
  existing daemon or OS-mediated applications) are outside cleanup. Claude srt-win sandbox
  compatibility is unestablished for every Windows tab; Codex sandbox compatibility cannot establish
  it. `windows-job-bash` tests the shipped helper spawn port with real Git bash, skips without Git
  for Windows, and covers neither Electron nor all MSYS tools.
- Before first ready, failed requests settle false and `MAX_START_ATTEMPTS` permits three startup
  attempts, each bounded by `startupMs` (15000). Later assign/explicit start uses monotonic
  exponential backoff (1000 then 2000 ms); an unreferenced timer retries while live tracked tabs
  wait. Concurrent tabs share one attempt/readiness promise. Close/release/observe cannot restart
  it. Warn about fallback once per app session; log retries/failures/exhaustion separately. Ignore
  delayed ready/exit/stream-error events from failed attempts.

Tracked tabs whose initial assignment fails during startup/backoff retain their original PID and
spawn timestamp. Registration and retry retention check the same live, unchanged, unreleased PTY
even while an evidence stop is waiting for its initial assignment. If that stop returns `IDENTITY`
without killing the PTY, the tab remains eligible for recovery and a later evidence stop can use its
job. The temporary `closing` guard is checked when readiness dispatches the late assignment, not
when registering or retaining the waiting tab. On readiness, each receives at most one late
assignment, only while its PTY is still live, unchanged, open and unreleased. The helper removes the
pending recovery before sending it; a failed late assignment is never retried. Closing or releasing
cancels pending recovery. The late assignment promise updates the same PTY record as the initial
one, including evidence close and natural-exit observation. Plain ConPTY close stays available while
recovery is pending or has failed. Children spawned before late assignment are not captured; only
children spawned after the root joins the job inherit membership and are ended on tab close. Once a
helper has been ready, its failure remains terminal for this session: a new process cannot inherit
its existing job handles. This change only recovers startup failures, not lost jobs. Tests stub the
spawn port and clock, including timeout-then-success through trackWindowsPty, permanent
timeout/spawn failure, the retry cap and stale-attempt events. `windows-job-recovery` combines the
real PTY tracking and helper state machines with a stubbed child process, independent monotonic/wall
clocks and controlled timers. It covers automatic and explicit recovery, lifetime guards, one late
attempt, job close, evidence close racing a startup failure, and backwards wall-clock steps. The
helper tests also check cleanup after backoff expiry with no waiting tabs; removing the
non-assignment failure guard fails those checks. EOF/finally only closes handles, with no membership
scan or termination. Release also just closes the handle; there is no limit flag to clear and no
release-time flag API failure. Explicit protected-aware terminate is the only job cleanup operation.

The protocol is assign <ptyId> <rootPid> <spawnTimeMs>, terminate <ptyId> [pid:procStart,...],
release <ptyId>. Replies are assigned, terminated, released plus id, or error <id> <Win32 code>. The
client buffers split lines, rejects invalid identities, and drops exited/released queued roots.
Request replies have a 3 s deadline. Assignment opens the process, checks its GetProcessTimes
creation time against spawn time plus 100 ms, checks liveness with WaitForSingleObject, and assigns
through that same identity-pinning handle. Descendants born after assignment join automatically;
children already born can escape. Removing that gap would require suspended native
creation/assignment.

node-pty 1.2.0-beta.15 initially returns PID zero. trackWindowsPty subscribes to ready_datapipe,
records the connection time and assigns the real PID, with a 5.5 s unref'd bound. Exited, released
and closing roots are not assigned. Main does not register attach or remote PTYs. Normal root exit
releases the job, including when native exit is known before JS exit delivery. The exit listener
keeps a job whose explicit close has already started.

The legacy Tab close/Stop path marks the PTY killed, suppresses duplicate closes/writes/resizes,
calls pty.kill synchronously, then polls native _agent.exitCode every 25 ms until exit (including
zero) or 2000 ms. This cap is below Windows' five-second CTRL_CLOSE allowance. No claim is made that
non-root Claude/MCP processes receive CTRL_CLOSE. The helper enumerates job members with
QueryInformationJobObject, growing the buffer on ERROR_MORE_DATA, then explicitly terminates
unprotected members. Opened GUI windows lose unsaved work. Enumeration/termination is a snapshot: a
later child can escape. API errors are returned per job and the handle is closed without blindly
killing unidentified members. An exception inspecting or terminating one member skips that member
and lets the other members finish cleanup. Inspection failures seed protection before the descendant
walk, so children with a validated same-snapshot ancestry also survive. The helper reports one
member-failure warning per lifetime and returns `ERROR_MEMBER_SKIPPED` (299, the Win32 partial-copy
value) for caught member cleanup exceptions. Protocol errors remain 87 (`ERROR_INVALID_PARAMETER`);
an already-recorded native error retains precedence. Strict retained termination does not overwrite
an existing error merely because protection is nonempty. Legacy termination always removes/closes
its job handle.

The JS consumer names the same 299 constant and labels its per-request warning `(member skipped)`
while preserving the false result. Stderr is split into lines across chunks, retaining at most 1024
characters of an unfinished line and discarding the remainder through its newline. Command-line and
member-cleanup warnings are each forwarded once per helper lifetime, even in the same chunk; PID
changes do not create a new warning kind. Other stderr diagnostics retain one bounded warning per
lifetime. An unfinished final line is flushed at EOF.

`windows-job-member-errors` keeps its three Node children and a child of the first faulted member
alive on redirected stdin until the probe's cleanup. A finite child timer can expire before the
survivor observations on a delayed runner, independently of the helper. The probe retains the stdin
writers through `Finish` and the survivor checks; normal cleanup kills only its owned PIDs, and
probe death closes the pipes so the children can exit on EOF. The assertions still require both
failed members alive with the descendant, the ordinary sibling dead, and exactly one warning. Both
legacy and retained termination are tested: the legacy job is released, the retained job remains
owned until explicit cleanup. A malformed protocol request still returns 87; member inspection
exceptions return 299.

`terminateWithEvidence(id, { deadline })`, used by `stopPtyWithEvidence`, sends
`terminate-retained`. The native helper retains the job handle, skips unreadable members in strict
mode, and fails if any member is protected, unreadable or cannot be terminated. JS awaits
termination then polls serialized `observe` every 25 ms; only verified zero membership returns
`ended: true`. Nonempty membership or missing assignment/termination/observation replies remain
unknown. `finally` requests release; the overall deadline (default 5000 ms, maximum 15000 ms in
`terminateWithEvidence`) includes roster input and cleanup. Expiry queues release without disabling
other PTYs; an in-flight request retains its own timeout, and genuine request
timeout/protocol/process failure disables the helper. Late replies remain serialized before release.
No kill fallback. Legacy `terminate` (`record.jobs.terminate` → `TerminateMembers(...,
strict=false)`) releases immediately; unreadable command lines only warn there and do not seed
`ProtectDescendants` protection without roster evidence. Zero job flags do not guarantee every
member ends. Preserve per-ID serialization; strip script indentation to fit Windows command-line
limits.

`closeWindowsPty(..., { evidence: true, deadline })` returns evidence after the native-exit grace;
default invocation returns undefined. `stopPtyWithEvidence` suppresses natural-exit release through
evidence/cleanup. An identity/assignment refusal before any kill retains the job and clears the
cached attempt, allowing legacy close or evidence retry. The grace timer is unreferenced. Plain-Node
fake-helper tests detect release-before-observe; `windows-job-native` supplies native `evidence` and
`evidence-protected` qualification.

Native member inspection uses NtQueryInformationProcess class 60 (Windows 8.1+) for argv,
ProcessBasicInformation for parent PID and GetProcessTimes for creation FILETIME.
`IsBackgroundAgent` parses with CommandLineToArgvW and frees with LocalFree: accept
claude/claude.exe, or node/node.exe running @anthropic-ai/claude-code/cli.js after Node options
(including `--max-old-space-size=…` and `-r`/`--require` pairs). First arguments must be `daemon
run` or `--bg-pty-host`; prompt/commit substrings do not qualify. Basename parsing uses separator
lookup, not filesystem validation, so malformed argv[0] such as `bad<name.exe` cannot throw. Native
policy tests cover Node CLI-entry and daemon/worker argv forms.

Main obtains the roster path from bg-agents.getDaemonRosterPath(), honoring its configured path. Its
asynchronous best-effort read supplies worker pid/procStart pairs. The roster shape consumed by
`bg-agents.workerSample` carries `proto`, `updatedAt`, `supervisorPid` and worker `pid`/`procStart`
pairs; neither that code nor `cli-session-state` defines a supervisor creation timestamp. The
supervisor therefore relies on argv protection. `readWindowsDaemonPids` can also forward
`supervisorProcStart` if a future roster provides one; PID alone is never evidence. The optional
read is bounded at 50 ms; missing, malformed and slow reads supply no seeds. procStart is a 17-19
digit decimal Windows FILETIME string (100 ns since 1601), compared to native creation time with the
same <=100 tick tolerance as cli-session-state.procStartMatches and bg-worker-liveness. Stale/reused
PIDs do not protect a member. Matched members and validated roster members seed transitive
protection only through parents in the same snapshot whose creation time is no later than the
child's. Unreadable command lines warn once per helper lifetime and need validated roster evidence.
Other members are opened with terminate/query access and checked with IsProcessInJob on that handle
immediately before TerminateProcess. No TerminateJobObject is used.

External ancestry limitation: a background agent whose launcher has exited and which has neither its
own marker nor roster identity has no recoverable daemon ancestry. A daemon cold-started from a tab
can therefore leave workers eligible for termination when that tab closes.

Attach, detaching, backgrounding, backgrounded, hosted and non-local sessions use plain close.
Detach releases before Ctrl-Z/write or fallback kill. Confirmed background handoff awaits release
before scheduling its kill; continuation rekeying also requests release.

Natural PTY exit never waits for job assignment or observation. An unsettled assignment is released
immediately; only an already assigned job is observed in the background. Main records an ended-tree
proof only while session identity, PTY and generation still match, independently of its normal exit
cleanup. Each wire also records the latest generation under the tab and known real ID in
`activeSessions.statusGenerations`, surviving removal from `activeSessions`. Status accepts a
retained exit proof only when its generation matches that latest wire, rechecked after asynchronous
reads. A delayed observation from an older session object cannot confirm death of a reopened ID,
even after the new PTY has exited and its active entry has been removed. Missing generation
ownership leaves liveness unknown.

Quit uses the existing 1500 ms bounded shutdown drain and adds no await for job cleanup. Synchronous
`pty.kill` plus the unreferenced 25 ms exit poll can attempt protected cleanup during the drain;
`CLOSE_GRACE_MS` is 2000 ms and exceeds that budget. There is no guarantee of descendant cleanup on
app exit: the outer runtime can end the helper first, and helper/parent death closes unarmed job
handles without killing members. Pure-Node parent-exit tests qualify helper behavior, not Electron
exit.

External assumption: resident PowerShell/P/Invoke may be blocked or terminated by EDR/AV or a user;
compatibility with EDR products is not established. After first readiness the helper has no restart
policy.

Tests load shipped production code: pty-ops-jobs covers close ordering, grace deadline, exclusions,
detach and deferred assignment; windows-job-helper covers protocol, roster identity transport,
singleton configuration and failure paths; windows-job-policy compiles the real PowerShell/C# for
argv, FILETIME and ancestry policy. pty-job-shutdown uses the real shutdown functions with
controlled external ports. windows-job-native uses real ConPTY/jobs, simultaneous tabs, explicit
hidden child cleanup, valid/stale roster identities, protected daemons, release, helper
death/EOF/timeout and parent exit. windows-job-latency runs the ten cold helper
startup/assignment/termination samples separately so profiling does not consume the functional
file's 120 s process budget. `windows-job-malformed` likewise isolates the extra malformed-argv
cleanup regression from that budget. Surviving fake processes expire through their own fixture
timers after the observation window. Processes have absolute safety lifetimes and fixture cleanup
only targets owned PIDs. The native test runner owns each fixture's temporary directory and
registers cleanup in its after hook, including when the fixture exits before its finally block. Both
cleanup paths retry transient Windows removal failures. `stop-process-tree.js` is used by
runClaudeCommand for command-timeout cleanup.

### Cursor-position queries

A visible session answers at once: xterm.js replies with a plain CPR (`CSI row;col R`), which
`src/main/terminals/composer-state.js` does not treat as a report (see
`.ai/contexts/trigger-watcher.md`, CPR), so the answer pushes the quiet clock once.

A hidden single-view session cannot answer: its output goes to the hidden accumulator, not to xterm.
A session with no renderer attached cannot either. Both replay paths drop DSR `CSI 6n`, private
DECXCPR `CSI ?6n` and primary device-attributes queries `CSI c` / `CSI 0c` instead of keeping them.
They share the matcher in `public/terminal-replay-queries.js`; see
[terminal-refresh.md](terminal-refresh.md), "Stale queries in hidden replay":

- `appendToHiddenAccumulator` / `replayHiddenBuffer` (`public/terminal-manager.js`) remove these
  queries from what they keep, including a query split across chunks and one left in the live write
  buffer when the session was hidden.
- `appendToOutputBuffer` (`src/main/terminals/output-buffer.js`), main's reattach buffer, removes
  them on the way in, a query split across several chunks included (the last four code units of the
  buffer are checked, across entries). That buffer also holds the queries a visible renderer already
  answered.

Replay filtering applies on every platform and to application-generated queries too. Visible
applications get live answers; hidden/detached queries go unanswered rather than receiving stale
replay positions.

Replay-query removal is one pass: `ESC [ ESC [6n 6n` becomes `ESC [6n`, which is retained. Never
iterate to a fixed point: that deletes non-query text and can make processing quadratic or recursive
on crafted chunks.

Never synthesize a CPR at reveal/reattach: the replay cursor is stale and the renderer cannot know
whether OpenConsole is still awaiting a reply. External terminal assumption: an unexpected CPR can
reach the application as typed input. Visible queries are answered live; hidden/detached ones go
unanswered. Other replay queries (`CSI > c`, `CSI 10c`, `CSI > q`, OSC colours) and responses (`CSI
?1;2c`, `CSI ?73;3R`) remain unfiltered. OpenConsole can issue plain DSR `CSI 6n` and continue
waiting after its retries; a first late CPR can be consumed while subsequent unsolicited replies
pass through as input (for example `ESC [ 24 ; 1 R`). This is an external terminal assumption, not a
replay timing guarantee.

Swallowed errors are not silent: `setPtyOpLogger(log)` in `main.js` routes them to `log.debug` as
`[pty] <op> skipped session=<id> reason=<message>`. Debug level is deliberate — the file transport
is at `info` in packaged builds, so a resize storm against a dying PTY costs nothing in production,
and the line is there in dev when someone next has to diagnose this.

Not covered by `src/main/terminals/pty-ops.js`, on purpose: `trigger-watcher.js` writes (already
bounded by their callers' try/catch, plus a `process.kill(pid, 0)` liveness probe) and the `clear`
shim write in `open-terminal`, which happens before a session object exists.

### Busy-state reconciliation

`cli-busy-state` is emitted **strictly on transitions** (`main.js` OSC 0 / OSC 9;4 handlers only
send when `session._cliBusy` flips). A renderer that misses one — reload, mis-keyed id, a
`session-forked` re-key — stays wrong forever, because no further event is coming. That is why
`get-active-sessions` carries `busy`: `pollActiveSessions()` (3s while any PTY runs, 30s otherwise)
hands the snapshot to `reconcileBusyState()` in `public/session-activity.js`, which realigns
`sessionBusyState` and the sidebar classes.

> `session-detected` (tempId → realId) has a preload bridge and an `app.js` listener but **no
emitter in main today** — `session-transitions.js` only sends `session-forked`. The
`rekeyActivityState` call in `onSessionDetected` is therefore unreachable; it is kept so the handler
stays correct if the channel comes back, not because it runs.

- **The response-ready lock only blocks idle.** `setActivity(id, true)` always writes, and drops the
  session from `responseReadySessions` — a session that resumed generating has no unread answer left
  to announce. `setActivity(id, false)` on a response-ready session is still ignored, so an unread
  marker survives duplicate idle signals.
- **`cli-busy` and `response-ready` are mutually exclusive.** `applyStateClasses()`
  (`public/session-activity-dom.js`) is the only writer of either class, and the exclusivity itself
  is the domain's own invariant (`public/session-state.js`'s `apply()`) — see
  `.ai/contexts/session-state.md` ("The local-pty adapter"). The state, not the cascade, is what
  decides.
- **A poll reply cannot overwrite a fresher event.** `setActivity` bumps a monotonic counter per
  session; the poll snapshots it via `currentActivitySeq()` *before* the IPC round-trip and
  `reconcileBusyState` skips any session that moved in between.

### The OSC 0 title is the primary busy channel

- **The OSC 0 title.** External CLI assumption: the CLI sets it; this primary channel must work.
  Classification lives in `classify-title-activity.js`.
- **OSC 9;4 progress.** External CLI assumption: emitted only when the CLI's
  `terminalProgressBarEnabled` setting is on. It stays wired as a second opinion; it must never be
  the only one, because a user preference can switch it off and nothing would report it.

`classifyTitleActivity(title, { allowFallback })` tests the first code point using `IDLE_CP` and
`SPINNER_RANGES`:

| First code point | Verdict | Rule name |
|---|---|---|
| `✳` U+2733 | idle | `idle-glyph` |
| U+2800–U+28FF (braille frames) | busy | `glyph` |
| U+25D0–U+25D3 (`◐◑◒◓`) | busy | `glyph` |
| any other non-ASCII, followed by a space and a non-empty title | busy | `fallback` |
| ASCII, or a bare non-ASCII word | no decision | `null` |

Fallback requires one non-ASCII code point, a space and a nonempty title; accented/CJK words such as
`Éditeur de texte` do not qualify. Emoji-prefixed tool titles can be false positives: only `✳`
clears title busy. Main passes `allowFallback: !session.isPlainTerminal`.

`allowFallback` gates only the fallback rule. The explicit braille/half-circle glyph ranges apply to
plain terminals too; a matching title can remain busy until PTY exit, when
`updateRunningIndicators()` drops `cli-busy` and `has-running-pty`. Stdout spinners are not titles.
`test/classify-title-activity.test.js` pins this behavior; changing the ranges changes that
exposure. U+25D0–U+25D3 also forms `circleHalves` in `cli-spinners`; other tools can use the same
title glyphs.

After a CLI upgrade, use `SWITCHBOARD_ACTIVITY_TRACE=1` and the procedure in
`docs/activity-trace.md`: inspect leading `cp`/`rule` on `osc.title` and `via` on `busy.emit` with
`busy:true`. Expect `osc0` emissions and `glyph`; persistent `fallback` means the range table needs
review, while `ignored:no-match` on prefixed titles indicates a classifier regression.

External CLI contract: OSC title busy does not distinguish generation from waiting for background
agents; no usable waiting signal is assumed. The sidebar's violet busy spinner asserts only
simultaneous busy state and live subagents. See `docs/subagents.md`, “Live status”. The external OSC
21337 idle/busy/waiting channel is assumed unavailable; do not infer waiting from the title alone.

### Activity trace: render-path counters

`render.stats` (renderer, `public/terminal-manager.js`) answers "is this terminal's CPU legitimate":
writes, batch size and glyph-atlas rebuilds per session per second. It aggregates rather than
tracing each write. The counters sit in `renderStats`, created on the first event while
`window.ATRACE` is true; one `setTimeout` per window, armed by that first event, emits and clears
them, and drops them if the trace was switched off meanwhile. Nothing is armed while the trace is
off or the session is silent. `maxBatch*` is per write, not per second; `atlasChanges` /
`atlasCanvases` are the events that make `loadTerminalWebgl` repaint every visible row. Test:
`test/terminal-render-stats.test.js`. It reports; it does not change the flush cap or the WebGL
policy.

### Activity trace: why the main process is the only writer

`activity-trace.js` + `public/activity-trace.js` + `public/activity-trace-panel.js`, off by default.
`SWITCHBOARD_ACTIVITY_TRACE` sets the state at startup; Settings → Diagnostics switches it at
runtime and stores the choice. User-facing docs:
[docs/activity-trace.md](../../docs/activity-trace.md).

Main is the only trace writer. Renderer probes use fire-and-forget `activity-trace`; main assigns
`seq` and both timestamps on arrival. Use `seq` for order, `t` for gaps: renderer timestamps
describe arrival in main, not original renderer execution.

The trace owns its file/level and records renderer probes in packaged builds; packaged electron-log
file transport is `info`, so `log.debug` is not a substitute.

- Off-path probes allocate no payload: `if (TRACE.on) trace(...)` / `if (window.ATRACE)
  window.atrace(...)`. Read the mutable state object `{ on }`; never destructure a startup boolean
  (`const { enabled: TRACE }`). Use `window.*` so jsdom can load activity/sidebar scripts without
  the trace script. Keep the per-render discipline in [ADR
  0002](../../docs/decisions/0002-discrete-steps-sidebar-animations.md).
- `set-activity-trace-enabled` changes state without restart, opens or flushes/closes the stream,
  persists the global preference and pushes `activity-trace-state`. Register `activity-trace`
  unconditionally; `trace()` itself drops off-state lines. Main bounds its close wait with 8000 ms
  before persisting/pushing; that wait is not proof the old stream closed.
- `activity-trace.js` alone resolves the startup flag. Explicit `SWITCHBOARD_ACTIVITY_TRACE` wins
  over storage in either direction. Main passes `--switchboard-activity-trace` in
  `additionalArguments`; sandboxed preload checks `process.argv` only, never re-parses the
  environment. The state reply may report whether the environment supplied the preference. Derive
  the directory from `db.js`'s `DB_PATH` via `path.dirname(DB_PATH)`, never independently from the
  data-directory environment.
- `list-activity-trace-files`, `read-activity-trace-file` and `delete-activity-trace-file` use
  `resolveTraceFilePath`, which admits only the trace directory and segment basename pattern; this
  is a string allowlist, not a realpath guard. Keep it and `readTraceTail` in the testable module.
  Non-string input returns null; shrinking files must not produce NUL padding. Reads cap at main's
  `TRACE_READ_CAP` (4 MiB). Refuse deletion while `currentFile()` names the stream: disabling
  tracing retains that path until the stream close event (the module's `DEFAULT_CLOSE_TIMEOUT_MS`
  only bounds callback waiting), so an outstanding close can remain protected after the toggle
  reply.
- Probes stay one statement each. Formatting, code-point rendering and decision helpers live in the
  trace module and are unit-tested; shared probe sites include `session-transitions.js` and
  `public/sidebar.js`.

Subagent probes follow the detector's own vocabulary rather than the IPC's: a transcript first seen
already stale produces `subagent.assumed-finished` and no event at all, and if that assumption is
later retracted inside the recheck window the withheld spawn shows up as `subagent.rehabilitated`.
Both are silent in every other channel — see `.ai/contexts/subagent-observability.md` for the
mechanism they instrument. On the renderer side `recv.subagent-spawned` carries `applied`, because a
heartbeat for an agent the sidebar is not tracking is dropped on purpose and that non-effect is the
diagnostic.

`busyDecision` / `progressDecision` duplicate the conditions in `main.js` on purpose: the trace also
records the emissions themselves, so a divergence between the predicted verdict and the `busy.emit`
that follows shows up in the file instead of being invisible.

`setActivity(sessionId, active, via)` — the third argument is trace-only attribution (which caller
asked for the write) and is inert when the trace is off.

## Clean child environment

`scrubSessionEnv()` (`clean-env.js`) removes inherited Claude session markers from `process.env` in
`main.js` before the reloader, updater and services start. This also covers children with no
explicit `env`: SSH/scp and any ProxyCommand they launch, Git hooks, shell discovery and
electron-updater's installer/elevation/relaunch paths. It changes only session markers; Electron's
own process still needs its runtime variables. The standalone `scripts/postinstall.js` applies the
same scrub before its build-tool shells, and `scripts/test-pr.js` scrubs a copy of its launch
environment.

`cleanEnv()` calls the same helper on a copy to build `cleanPtyEnv`, the base for local Claude PTYs
(new, resume, fork, sandbox, background attach), plain terminals, panel shells, scheduled runs and
background CLI commands (dispatch, respawn and management). It additionally drops Electron internals
(`ELECTRON_*`, `NODE_OPTIONS`, `GOOGLE_API_KEY*`, `ORIGINAL_XDG_CURRENT_DESKTOP`, `WT_SESSION`).
When none of `LC_ALL`, `LC_CTYPE` or `LANG` is nonempty, it sets `LC_CTYPE=UTF-8` on macOS or
`C.UTF-8` on Linux; Windows receives no default. An explicit locale, including `C`, wins.

The remote attach PTY and the systemd relaunch use `cleanEnv(env, { locale: false })`: SSH must not
forward a synthesized macOS locale to Linux through `SendEnv LC_*`, and relaunch must not persist
that default in the next application's environment. SSH/scp transports inherit `process.env`, which
receives no synthesized locale. Git changes builds its own environment with `LC_ALL=C`, unchanged.
Shell startup for plain terminals remains owned by `plainTerminalLaunch()`; the default locale is
already present in its input environment.

The deny rule is exact membership in `SESSION_MARKERS`, compared case-insensitively to cover Windows
environment aliases. There is no `CLAUDE_*` or `CLAUDE_CODE_*` prefix deny rule and no configuration
allowlist: every name outside that set survives the session scrub. `cleanEnv()` does not mutate its
input; the startup scrub deliberately removes only the inherited markers from the app's own
environment. The table's stripped names are an in-repo contract; its CLI-specific meanings are
external assumptions.

| Stripped | Why |
|---|---|
| `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT` | say "running inside a Claude Code session" and how it was started |
| `CLAUDE_CODE_SSE_PORT` | the parent's IDE link; Switchboard sets its own after cleaning when IDE Emulation is on |
| `CLAUDE_CODE_CHILD_SESSION` | makes the CLI save no transcript |
| `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PID` | identify the parent session |
| `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN` | the parent's messaging channel |
| `CLAUDE_CODE_BRIDGE_SESSION_ID`, `CLAUDE_CODE_SESSION_ATTENDED` | the parent's bridge session and attended state |
| `CLAUDE_CODE_EXECPATH` | the parent CLI's own executable path |
| `CLAUDE_JOB_DIR`, `AI_AGENT`, `CLAUDE_EFFORT` | the CLI derives the session's short id from `CLAUDE_JOB_DIR`; `AI_AGENT` marks a process as run by an agent; the CLI writes `CLAUDE_EFFORT` for hooks/Bash and never reads it |
| `CLAUDE_CODE_REMOTE`, `CLAUDE_CODE_REMOTE_SESSION_ID` | the launching cloud session's runtime context and transcript identity |
| `CLAUDE_ENV_FILE`, `CLAUDE_PROJECT_DIR` | the launching session's persisted shell environment and hook project context |
| `TRACEPARENT`, `TRACESTATE` | the launching session's trace context; with tracing enabled, the CLI sets `TRACEPARENT` on Bash children and a child Claude session would attach its telemetry spans to that trace |

The session scrub keeps `CLAUDE_CONFIG_DIR`, `ANTHROPIC_*`, `CLAUDE_CODE_USE_*`, `DISABLE_*`,
proxies, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `CLAUDE_CODE_EFFORT_LEVEL`, `CLAUDE_CODE_TASK_LIST_ID` and
every non-denied configuration variable. CLI meanings are external assumptions; marker membership is
explicit and tested in `test/clean-pty-env.test.js`.

`GIT_EDITOR=true`, set by the CLI on its Bash children, is a session residue rather than a marker: a
Switchboard launched from such a shell would hand it to every terminal, where `git commit` without
`-m` then aborts on an empty message and `git rebase -i` skips the editor (#673).
`scrubSessionEnv()` removes it only when the same environment carried at least one `SESSION_MARKERS`
entry and the value is exactly `true` (`SESSION_RESIDUE`, key compared case-insensitively).
`GIT_EDITOR=true` with no marker, or any other value beside a marker, is the user's own setting and
survives. The gate is evaluated on the environment being scrubbed: at startup that is the launch
environment, so by the time `cleanEnv(process.env)` runs the residue is already gone.
`CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP` is not a marker and is kept: the user sets it on
purpose.

What Switchboard sets *after* cleaning stays: the plain terminal's `CLAUDECODE=1` (`open-terminal`,
`isPlainTerminal` branch, not tied to the `claude` shim) and `CLAUDE_CODE_SSE_PORT` of a session
with IDE Emulation. A new marker the CLI starts setting is added to `SESSION_MARKERS`;
`test/clean-pty-env.test.js` lists them one by one.

`test/child-session-env.test.js` sets markers in real `process.env`, evaluates the shipped
main-process startup and launch handlers with the process/PTY boundary intercepted, and inspects
each resulting child environment. A real Node child verifies implicit inheritance without launching
Electron, Claude or an installer. The script launchers are exercised without starting their external
tools. This tests the spawn boundary; it does not qualify CLI metadata writes or remote host startup
files. A user shell profile that explicitly exports session markers again after startup is outside
this inherited-environment fix.

## If you change this, also check

- **Three places per new IPC**: handler in `main.js` or the context module that owns it (see Key
  files), bridge entry in `preload.js`, caller in `public/*.js` (and maybe `eslint.config.js` if you
  expose a new global).
- `eslint.config.js` `rendererCrossFileGlobals` — renderer functions exposed across `<script>` tags
  must be declared
- Any new event needs both an `ipcRenderer.on` in preload and an `mainWindow.webContents.send` in
  main
- If you change argument shapes, the renderer callers break silently (no type check) — search for
  callers before changing signatures

## How to add a new IPC

1. Main: `ipcMain.handle('my-thing', (_event, arg1, arg2) => { /* validate, do, return */ })` — near
related handlers in `main.js`, or in the `src/main/<context>/` module that owns the area (ADR 0005;
see Key files), not at random.
2. `preload.js`: `myThing: (arg1, arg2) => ipcRenderer.invoke('my-thing', arg1, arg2)` — add to the
alphabetical-ish block.
3. Renderer: `const result = await window.api.myThing(...)`
4. Test: prefer a unit test for the main-side logic (extract to a pure function the handler calls);
jsdom integration tests for renderer side.
5. Document here.

### Conversation continuations (#518B)

| IPC | Args | Returns | Notes |
|---|---|---|---|
| `session-continuations` | `(sessionId)` | `{candidates:[{sessionId,modified}],unresolved,continued}` | Bounded traversal of the transcript continuation index; exposed as `api.getSessionContinuations`. Restore and manual resume share the renderer resolver. See cli-session-state.md, Conversation continuations. |

## Projects conflicts and projection diagnostics (#719)

During a populate (#1182), `isIndexingFinished()` stays false until the populate promise settles,
including warm starts with an inherited completeness marker, and get-projects serves read-only
builds. Which load reconciles after the populate settles is described in session-cache.md, Projects
query worker.

`session-cache` collects `scan` and `conflict` causes separately during a populate and emits them at
most once per ten seconds. On settlement it cancels the pending timer and emits one final
notification, including a failed scan with no folder publications. Follow-up populates keep the
notifications coalesced until the shared work settles. Other structural causes retain the existing
1.5-second throttle and activity retains its 30-second delay. Producer shutdown clears the
additional timer. The renderer's existing 900 ms debounce is unchanged.

Caller deadlines, abandoned reconciles and shutdown: see session-cache.md, Projects query worker.
Tests cover request-time and dispatch-time gating, twenty publications with conflicts, failed
settlement, and deadlines in `get-projects-worker-wiring`, `projects-worker-client` and
`projects-changed`.

- A terminal `PROJECTS_SNAPSHOT_CONFLICT` returns only
  `{projectsError:{code:'PROJECTS_SNAPSHOT_CONFLICT',message:'Projects changed while loading; reload
  to retry.'}}`; preload recognizes the exact envelope and reconstructs a coded Error. Renderer
  retains previous/provisional lists without committing a generation, trigger readiness or restore.
  Ordinary errors reject.
- Main keeps no worker-result fallback cache and does not clone full successes for one; disk
  snapshots/empty lists never substitute for unavailable worker results. An effect-free conflicted
  build can return its own rows with `projectsStale: true` on paired replies; boolean replies remain
  arrays. After a lost reconcile, a fresh read-only build may supply those rows. Rejected worker
  payloads never enter assembly and prior lists are never reassembled/persisted for a rejected
  conflict.
- Neither stale nor unavailable replies immediately notify. Main coalesces retries:
  `projectsReconcileInterval()` returns `min(5000 * 2 ** max(0, projectsReconcileStreak.conflicts - 1), 30000)`;
  conflict retry delay is at least 5000 ms and respects `projectsReconcileWait()`. Non-conflict
  retry delays use `[5000, 30000, 120000]`, capped at the last entry with one log per step. Success
  resets backoff; successful retry emits reconcile. Main selects one dispatch for snapshot races;
  the generic client defaults to three. Log the changed live component for conflicts and job options
  for caller timeouts; see session-cache.md, “Projects query worker”.
- Successful boolean arrays and paired `defaultProjects`/`allProjects` retain their shapes. Paired
  `projection.facts` shares deciding inputs by opaque `scope|root`; rows have no `projectionFacts`.
  Main assembly and renderer observation resolve representatives through proof member sets;
  terminals/subagents have no facts. Paired trace byte counts include the envelope.

session-projection-changed is a narrow preload send. Main requires its own window's webContents and
main frame, validates allowlisted typed fields and logs newline-free JSON as data at info level. It
carries opaque scope/root identity, accepted build/generation/roster revisions and deciding inputs.
It accepts no raw prompts, names, CLI strings, paths, sockets, keys or liveVersion. Lists are capped
at 128 with complete counts/truncation flags; oversized legitimate records compact before transport
and remain below 64 KiB after main's timestamp. Invalid records or transport failures cannot break
publication.

## Last known projects (#1125)

Startup paints a provisional sidebar from the previous accepted payload while the real load runs
concurrently. Painting never delays the real load; its first accepted result replaces the
provisional view.

Main side, `src/main/projects/last-known-projects.js` owns the file `last-known-projects.json` under
`app.getPath('userData')` — the same place as `remote-attach-profile-id`, under
`SWITCHBOARD_DATA_DIR` in dev and test, never the user DB schema. `getProjectsSnapshot('both')`
calls `remember` with the assembled `defaultProjects` and `allProjects` of every accepted reply (not
a stale delivery, not a boolean reply, never the `projection`); the store coalesces writes
`WRITE_DELAY_MS` (2000 ms) apart, serializes off the IPC path, refuses a payload above `MAX_BYTES`
(8 MiB) while keeping the previous file and logging that limit only once per store lifetime, and
writes `tmp` then `rename` so a crash leaves either the old file or the new one. The record carries
a format version and the app version; `load` returns `null` and removes the file on a parse error, a
foreign format, another app version (row shapes change between releases), or a row without
`projectPath`/`sessionId` — a missing file is `null` without a warning. At quit, `shutdownForExit`
starts `flush()` alongside the PTY exit drains within the existing shared 1500 ms shutdown budget.
It awaits the snapshot writes only after metadata drains and `closeDb`, so a slow snapshot cannot
consume the database writes' budget. A second `flush()` starts just before `closeDb` to capture a
`remember()` received during the drain. On Windows shutdown, restart or logoff, Electron does not
emit `before-quit`: `query-session-end` / `session-end` use the unsaved guard's `externalFlush`,
bound through `flushForLogoff` to `drainForUpdate`. That non-destructive path also flushes last
known projects alongside the other writes within its 1500 ms budget. This cancels the pending
debounce and awaits the atomic write of the latest remembered reply, including any already-running
write. With no pending work it does not touch the file. Write failures are logged by the store; an
unexpected flush rejection or throw is logged by shutdown without skipping the remaining cleanup. A
stalled write cannot extend the drain budget, so a forced timeout can still lose the latest
snapshot. `get-last-known-projects` returns `load()`.

Format 2 stores one `projects` list. Each project's `defaultOrder` and optional `defaultRows`
indices reconstruct the default view with its original order, archives and hidden-project filtering,
scoped by host and project path. The common session fields (`projectPath`, `cwd`, `sourceFolder`,
`runtime`, `canLaunch`) are stored once per project when identical. Each session is a tuple of ID,
summary, modified time, message count and optional display fields. `PROJECT_FIELDS` and
`SESSION_FIELDS` explicitly retain the sidebar's headers, titles, archive/pin state,
CLI/remote/background badges, schedule/subagent/workflow grouping, conversation IDs, status and
visibility paths. Full prompts, created timestamps, transcript conversation-part details and
projection diagnostics are not needed for this inert paint and are omitted. Names and AI titles stay
separate because subagent labels use a different fallback order from root rows. The sources are
`paintLastKnownProjects`/`dedup`/`refreshSidebar` in `public/app.js`,
`renderProjects`/`buildSessionItem`/`buildSubagentItem` in `public/sidebar.js`, and visibility
checks in `public/worktree-nesting.js`. On load the store rebuilds the existing paired IPC shape;
the renderer does not know about the disk format. Older disk formats are discarded by the existing
version guard.

Project fields include `reenableOffer`, preserving the schedule notice, failed re-enables and the
header's no-auto-collapse behavior in the provisional paint. If a default project (including its
remote-host scope) or row has no match in `allProjects`, compaction rejects the payload and the
store keeps the previous file, as it does for serialization failures.

`test/app-last-known-projects.test.js` compares actual sidebar HTML before/after a real disk round
trip for local, archived, scheduled, remote and subagent rows, including re-enable notices; it also
checks provisional paint and handover.

Renderer side, `paintLastKnownProjects` (app.js) runs from `loadStartupProjects` without being
awaited. It gives up when the reply is not two arrays, when a real load has already committed, or
when either cache is already filled; otherwise it fills `cachedProjects`/`cachedAllProjects`, runs
`dedup`, hides the `Loading…` status while the latest load is pending (no `Refreshing…` text
exists), and calls `refreshSidebar`. A late snapshot preserves the load failure status between
retries and after the retry budget is exhausted; starting a retry sets the progress status through
`loadProjects`. The provisional state is the class `projects-provisional` on `#sidebar-content`,
nowhere else: `loadProjects` removes it when a load commits, and its failure branch shows "Could not
load projects" while it is present even though the caches are not empty.

Provisional rows are inert. A capture listener on `#sidebar-content` swallows `click`, `auxclick`,
`dblclick`, `contextmenu` and Enter/Space `keydown`; rows/headers use 0.7 opacity and a progress
cursor. Do not route stale rows through `openSessionNow`: its guards assume an accepted snapshot.
Restore, trigger readiness and background-agent paths run only after an accepted startup load.

Tests: `test/last-known-projects.test.js` (store), `test/last-known-projects-quit.test.js` (quit
before debounce, no-op, failure and shared deadline, database ordering and a reply during the
drain), `test/session-exit-main.test.js` (Windows logoff persistence and flush failures),
`test/app-last-known-projects.test.js` (paint, inertness, replacement, the race where the real load
lands first, the all-failed startup, including a disk snapshot arriving after all five attempts have
failed) and the remembered-reply case in `test/get-projects-worker-wiring.test.js`.

## Background continuation choices (#1295)

The main-to-renderer `bg-continuation-choice` request has a unique token.
`bg-continuation-choice-shown` starts the question timer only once mounted;
`bg-continuation-choice-answer` settles it. Both validate the originating window and its main frame.
Main sends `bg-continuation-choice-cancel` with the token on timeout or abort to remove either the
queued or open dialog. `send-session-to-background` accepts only `force` from renderer options;
batch AbortSignal stays a separate internal argument. See bg-agents.md.
