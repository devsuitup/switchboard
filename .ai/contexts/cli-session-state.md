---
verified: d6587dae 2026-11-29
covers:
  - "bridge-session-id.js"
  - "cli-session-state.js"
  - "public/resume-guard.js"
  - "src/main/cli/proc-start.js"
  - "src/main/cli/session-state-v1.js"
  - "src/main/terminals/windows-job-helper.js"
  - "src/main/triggers/session-status.js"
---

# Context: cli-session-state

## Purpose

`cli-session-state.js` reads the Claude CLI's per-process state files
(`~/.claude/sessions/<pid>.json`, `DEFAULT_DIR`) for: an early subagent rescan
when a CLI goes idle; the status fields of local sidebar rows; the resume guard
("Live elsewhere"), the delete guard and the Agents view's ownership filter;
`/clear`, fork and continuation re-keying (`session-transitions.js`); trigger
delivery and status evidence (`src/main/triggers/trigger-context.js`,
`src/main/triggers/session-status.js`); deletion previews
(`src/main/projects/project-delete-main.js`). Only Claude descriptors are read;
nothing here or in `public/resume-guard.js` reads Codex state. `main.js` wires it
(`init`, `onStatusesChanged`, the `session-live-elsewhere`,
`sessions-live-elsewhere` and `session-continuations` IPCs). Related:
`src/main/cli/session-state-v1.js` (V1 reader), `src/main/cli/proc-start.js`,
`src/main/terminals/windows-job-helper.js` (`observe`).

The early rescan is an optimisation. The 5 s settle tick (`SETTLE_TICK_MS` in
`session-transitions.js`) is what guarantees a finished subagent is noticed (see
[subagent-observability](subagent-observability.md)); the idle edge only runs the
same scan sooner, and everything it does the tick also does later.

## The external file we read

Written by the Claude CLI. Observed shape (CLI 2.1.241, Windows):

```json
{"pid":18176,"sessionId":"6577a487-…","cwd":"C:\\Serveur\\switchboard",
 "startedAt":1787520942563,"procStart":"134319945380279381","version":"2.1.241",
 "kind":"interactive","entrypoint":"cli","name":"switchboard-main",
 "status":"busy","statusUpdatedAt":1787527436145,"updatedAt":1787527436145}
```

**This is not a documented interface.** The CLI may drop the file, its fields or
its status vocabulary. Every use is best-effort, and absence or corruption is a
no-op ("Failure is silence"). `test/canary-cli-session-state.test.js` makes a
CLI-side change read as one.

Observed CLI behaviour (external, not verifiable from this repository):

- `status ∈ {busy, idle, waiting, shell}` (`KNOWN_STATUSES`). It is written **on
  change, not as a heartbeat** (hence `statusUpdatedAt` and the liveness guards):
  a killed CLI leaves its last status in the file. The CLI deletes the file only
  on a clean exit and does not write it atomically.
- The parent is `busy` while any delegated agent runs (`delegatedActive` in the
  CLI's status computation); no false idle dip was seen with subagents writing.
- **`waiting`** (read from the CLI bundle, not observed live): returned whenever a
  blocking dialog is open, ahead of `busy`; the prompt at rest is `idle`, never
  `waiting`. A `waitingFor` string is written beside it (`permission prompt`,
  `input needed`, `dialog open`, `goal proposal`, `worker request`,
  `sandbox request`); `statusUpdatedAt` is rewritten on each status write.
- On `/clear` the CLI rewrites the file with the new `sessionId`.
- `procStart`: on Windows a FILETIME (100 ns ticks since 1601-01-01 UTC) of the
  writer's creation, equal to `(Get-Process -Id <pid>).StartTime.ToFileTimeUtc()`
  and 2-5 s before `startedAt`; `pidDomain: "win32:anchor"` means `pid` is the
  process that owns the descriptor and that `procStart` describes, not a
  launcher. On Linux, field 22 of `/proc/<pid>/stat` (clock ticks since boot).

`waitingFor` lights the attention state of a remote row and of a local row that is
not the active session (#1246; session-state.md, "Descriptor-owned attention").
The remote index (`sanitizeWaitingFor`, `src/main/remote/remote-index.js`) keeps
it only as a trimmed string of at most 64 characters with no control, zero-width
or bidi format character, and drops anything else. Local `parseState` accepts it
only as a non-empty string, otherwise `null`. The terminal title's `busy` glyph is
no substitute: it conflates idle, waiting and shell.

## The one invariant

**The idle signal is a trigger, never a verdict.** It calls
`detectSubagentTransitions()` earlier; it never marks anything complete and never
emits `subagent-completed`. The stability clock inside that function remains the
sole judge of what has finished. Grepping `cli-session-state.js` for any
`subagent-` channel must return nothing. Parent-idle does not imply no subagent
is running, and says nothing about which child finished; only mtime stability
does.

## Guards

- **Process liveness.** Before any rescan the pid is probed with
  `process.kill(pid, 0)` (`EPERM` counts as alive).
- **PID reuse.** Files are named by pid alone. `procStart` is recorded per file;
  when it changes the entry is reset as a new process and its status change is
  *not* a transition. This is the guard that matters.
- **First sighting never triggers.** A transition needs a previous status for the
  same `procStart`. `ensureWatching()` seeds the directory once so the first real
  transition after startup fires; above `MAX_SEEDED_FILES` (200) state files the
  seed is skipped entirely, every session loses its first transition and the
  settle tick is the only net (a late rescan, never a wrong verdict).
- **Per-session throttle.** One rescan per `MIN_RESCAN_INTERVAL_MS` (1 s).

## Matching a state file to a Switchboard session

The rescan matches by lowercased `sessionId` only, against
`session.realSessionId || <map key>` over `activeSessions`, skipping `exited`,
`isPlainTerminal`, `isAttach` and sessions without `projectFolder`
(`findSession`). `realSessionId` makes forks and resumes work: the CLI writes the
new id while `activeSessions` is still keyed by the old one, and the subagent
directory is named after it. The file's `cwd` is deliberately **not** a fallback:
several sessions can share a working directory. **When matching fails, nothing
happens** (one debug line): a CLI started outside Switchboard, or a fork not yet
detected by `detectSessionTransitions`. The settle tick covers it.

Concurrent writers of one session id ("Resume anyway"): the status cache and the
default sidebar descriptor keep last-writer semantics, so a second writer's busy
or waiting update stays visible to trigger delivery, background handoff and row
status. A lazy death probe removes that status without promoting an older cached
one. Proven stale identities are excluded; a cached status that becomes stale is
replaced by the earliest-started remaining live known writer. Unknown
process-start proof alone does not exclude a known live descriptor.
`getSidebarDescriptors({ allWriters: true })` exposes all live non-stale cached
writers ordered by `startedAt` (missing last, PID tie-break), solely for subagent
observation, which keeps its own identity across status updates and overlapping
owners and never pins status (subagent-observability.md, "Descriptor-backed local
owners").

The exited mark:

- A cached writer whose PID is observed dead (seeding, a descriptor write, the
  shared probe, a lazy status read, all-writer observation) is marked `exited` in
  `known`. Observation and stale-status fallback exclude it even if the PID comes
  back alive with unknown identity; a valid descriptor write replaces the entry
  and clears the mark.
- A filename rewritten with another PID can replace its `known` writer while the
  old PID's status stays cached; the sidebar stale check treats the missing writer
  as stale instead of trusting the status or throwing.
- If observation marks the selected status writer exited, `getStatus` deletes that
  status before any fallback, so death never promotes another writer, even after
  PID reuse.
- The deferred owner-exit callback (`notifyOwnerExit`, one microtask per session)
  ignores an exited cached writer and exited writers when looking for a live
  replacement, so a reused PID cannot suppress confirmed owner death. It promotes
  no writer. When it confirms the death of an exited cached writer it forgets that
  status and notifies descriptor and status subscribers before the callback; a
  later `getStatus` returns `undefined` without reporting it again.
- The disk readers `readAllDescriptors`, `findLiveProcess` /
  `scanLiveProcessesChecked` and `readWriterDescriptors` do not consult the mark:
  with unknown identity they use `isProcessAlive` alone, so PID reuse can still
  revive a dead descriptor there (live-elsewhere and `getLiveDescriptor` included).

## Cost at idle

One `fs.watch` on the directory, flushed after `FLUSH_MS` (150 ms). While the
watcher holds live statuses, one shared 5 s timer (`GET_STATUS_PROBE_THROTTLE_MS`)
probes their cached PIDs, since a killed CLI can leave its file untouched; it
rereads only descriptors retained after a failed read, drops dead or expired
entries, notifies only on an actual status-map change, stops rearming when the map
is empty or the watcher is gone, and is cancelled by `stop()`. No cached status, no
polling: the steady-state constraint of
[ADR 0002](../../docs/decisions/0002-discrete-steps-sidebar-animations.md). A
missing `~/.claude/sessions/` gets **no** retry timer or poll: `ensureWatching()`
runs at startup, on each non-plain-terminal spawn, and once 15 s after such a
spawn while still unattached. Flush and liveness timers are `unref()`'d.

## Failure is silence

Missing directory, unreadable file, truncated JSON caught mid-write, missing
fields, unknown status: none throws. A failed read or invalid descriptor keeps a
previous status only within the two-probe budget below. Degrading to "the tick
handles it" is always acceptable; that is what makes depending on an undocumented
file defensible.

## Surfacing status on the session object (issue #245)

`getStatus(sessionId)` returns the cached `{status, statusUpdatedAt, waitingFor}`
that `seed()` / `handleFile()` parsed: no disk read, no watcher, never `onIdle`
("the one invariant" holds). `annotateRemoteAttachable` (`main.js`) writes it to
`session.status`, `session.statusUpdatedAt` and `session.waitingFor` of every
session without `remoteAlias`, the fields a remote session gets from its host's
mirrored descriptor (session-cache.md, "Remote hosts — descriptor-only
sessions"): one field set, one renderer path (`public/sidebar.js`,
`public/session-activity-dom.js`). Merged rows carry them per member in
`mergedMemberStatuses`, freshly queried on every project load; the renderer reads
the head member's. A `waitingFor`
change alone notifies, so a new reason repaints without a transition or rescan.

`statusBySession` (session id → descriptor fields plus `pid`, beside the
filename-keyed `known`) holds an entry **only while `isProcessAlive(pid)`** and the
identity is not proven stale; `seed()` and `handleFile()` both gate on it, so a
crashed CLI's file never shows as live. A dead writer deletes the entry only if it
is that entry's PID (`forgetSession`); another writer's death or id change leaves
the last-writer status. `getStatus` re-probes the PID lazily, once per 5 s per id
(`now()` injected for tests): a dead pid deletes its entry, returns `undefined`
even if another writer lives, and notifies, so it cannot consume a disappearance
before the shared probe.

Notifications: `main.js` subscribes `onStatusesChanged` (descriptor-session
refresh, pending background continuations, `notifyRendererProjectsChanged('cli-status')`,
task-owner liveness). A flush notifies only when an entry appears or disappears
or one of `status`, `waitingFor`, `pid`, `kind`, `jobId`, `name`, `nameSource`,
`cwd` changes (`sidebarStateChanged`); timestamp-only writes do not. A
process-table refresh notifies when its stale-identity exclusions change the
sidebar set. `onDescriptorsChanged` is the separate feed for the Agents view.
Detected deaths and `stop()` clearing a populated map go through the 1.5 s
leading/trailing throttle (`NOTIFY_THROTTLE_MS`, `session-cache.js`); the renderer
keeps its 900 ms debounce; there is no separate refresh loop. A stop means the
source is unavailable, not that processes died: local snapshots become unknown,
`is-alive` off, transcript activity bounded (session-state.md).

Misses: `ENOENT` is an exit signal (a dead known PID is forgotten at the flush or
next probe). Other read errors and partial writes keep the status until a probe
decides; every retained miss expires after at most two shared probes (≤ 10 s),
even if the PID stays alive or events repeat. A valid reread resets the budget; an
absent or still unreadable file does not. This bounds PID reuse without a
process-start query.

## Live elsewhere (issue #331)

A resume spawns `claude --resume <id>`. If another process runs that session
(another Switchboard on the same `~/.claude/projects`, a CLI in a terminal), two
CLIs would write one transcript and input meant here would land elsewhere.

**The check** (main, on demand, `ipcMain.handle`):

- `session-live-elsewhere` → `liveElsewhere(id, sessionHasPty, ptyPids)`:
  `{pid, cwd, startedAt, kind, jobId}` or `null`.
- `sessions-live-elsewhere` → `liveElsewhereMany(ids, …)`: one directory read for
  a restore batch, `{[id]: live}` under the ids asked; at most
  `MAX_LIVE_QUERY_IDS` (200) ids are looked up, later ids resume unguarded.
- `liveElsewhereChecked(id, hasPty, ptyPids, { includeOwnProcesses })`:
  `{known, live}`, or `{known: false, reason}` when the directory or a descriptor
  cannot be read (a missing directory is known-empty). The delete guard
  (`delete-session-guard.js`) and continuation lookups use it to fail closed. The
  Agents verb IPC (`src/main/bg-agents/bg-agents-ipc.js`) passes
  `includeOwnProcesses: true`, bypassing the `hasPty` short-circuit and the own-PTY
  exclusion: a job's conversation must not be respawned or deleted while any
  process holds it. The sidebar default is unchanged.
- Ids match lowercased (`getStatus` too), or through `bridgeSessionId` with the
  same bridge key (`bridgeSessionKey`, `bridge-session-id.js`).

What counts as live:

- A session this instance has a PTY for (`sessionHasPty`, matching
  `realSessionId` too) never is: opening it is a re-attach, which reload relies on.
- Nor is a CLI under the PTY of **that conversation**: `ptyPids(id)`
  (`makePtyPids(activeSessions)`) returns only PTYs whose `realSessionId || key` is
  that id, and a descriptor that is one of them or whose parent chain reaches one is
  excluded. A CLI started by hand in a panel shell or plain terminal, a scheduled
  child or any other descendant of main is **not** excluded: nothing can re-attach
  to it under that id. Chains come from `/proc/<pid>/stat` on Linux, the process
  table elsewhere ("Own descendants outside Linux"). A PTY still keyed by a pending
  fork id therefore reads live elsewhere for that window: fail closed.
- Scheduled children are registered by `trackScheduleRun` until `exit`/`error`
  (`kind: 'schedule'` with the schedule name, or `kind: 'bg'` with a job id). All
  three queries return that entry without any descriptor, before own-process
  exclusion; `liveElsewhereChecked` answers it as known, so Delete refuses it. See
  [schedule-runner.md](schedule-runner.md#opening-a-running-scheduled-session-484).
- Otherwise `findLiveProcess` / `scanLiveProcessesChecked` reads the directory
  afresh (not the watcher's maps: it works before attach and past the seed cap), in
  sorted name order, first match wins on every platform. A match needs a live
  `pid` and, where comparable, a `procStart` matching the pid's current owner.
  `status` is not required.

Creation-time comparison: a mismatch means the pid was reused and the file is
stale. On Windows only `pidDomain === "win32:anchor"` with a string `procStart` of
17-19 digits (`WINDOWS_FILETIME_RE`) is compared (a JSON number past 2^53 has lost
digits; no `pidDomain` is not known to be a FILETIME; other `win32:*` domains are
skipped). Windows reads creation times in one batch per scan, never per
descriptor: `readProcStartMany(pids)` → one `powershell.exe -NoProfile` running
`Get-Process -Id <pids> -ErrorAction SilentlyContinue … ; exit 0`
(`probeProcStartWindows`), bounded by `PROBE_TIMEOUT_MS` (5 s) and `MAX_PROBE_PIDS`
(64; extra candidates stay live). It runs only when at least one candidate carries
a comparable `procStart`. A pid gone since the liveness check prints no
line; only a killed child (timeout) or spawn error (non-numeric exit code) rejects.
Linux reads `/proc` per candidate, spawns nothing, compares all.

**Undecidable stays live.** A failed, timed-out or silent probe (process gone,
access denied, a pid reused by an elevated or system process), a missing
`procStart`, an unknown `pidDomain` or format, and platforms without a probe
(macOS) all read live: the automatic resume is skipped, never made. Only a decided
mismatch clears the file. `scanLiveProcessesChecked` swallows a probe rejection
without logging, so a cold post-login PowerShell over 5 s leaves a reused-pid
descriptor live and that session is not resumed.

**The decision** is `guardResume` (`public/resume-guard.js`), called by
`openSession` before `open-terminal`:

| Resume | Live elsewhere | Result |
|---|---|---|
| automatic — the reload path (`sessionStorage.activeSessionId`) and `runRestore` | yes | not opened, no prompt; a dismissible notice names each skipped session, shared between reload and restore to avoid duplicates |
| asked for by the user (sidebar click, resume dialog, transcript viewer) | yes, scheduled run or other live process | `liveElsewhereQuestion`: name, pid, cwd, local start time and schedule name when known; Resume anyway (danger, Cancel focused) starts a second CLI |
| asked for by the user | yes, background | attach with a job id; otherwise an error notice explains why it cannot attach |
| any | no | spawns as before |

Plain terminals are never checked. **An IPC failure fails open**: a rejected
`session-live-elsewhere` or `sessions-live-elsewhere` reads as not live, so the
automatic resume proceeds ("Failure is silence"). A row with several ids
(session, head, merged members) is checked in one batch; the first blocked part
stops the open and `onBlocked` reports that part and descriptor through
`openSessionNow` to `runRestore`, so the notice names it without another query
while the saved entry keeps the requested id. In automatic restore, permission to
attach a background job covers only the id being opened: a live job on another
part holds the row without a prompt; a job on the followed head can attach.

**A skipped entry is kept, not forgotten.** `persistWorkingSet()` rebuilds the set
from `openSessions`, which lacks it, so `runRestore` records it in
`skippedWorkingSetEntries` with its saved index and `persistWorkingSet()` splices it
back there (clamped, `active: false`) for the next restart. It leaves that map once
`openSession` opens it; from then on it is an ordinary open session, and closing it
drops it from the set. `showLiveElsewhereNotice` reports skips in one persistent
`Restore:batch` error notice (`Restore failed for …`), one member per session with
its location, its pid and how to retry, until dismissed or cleared
(`public/app-notices.js`). Entries held for indexing use `Restore:pending` (info).

**The batch is read once, before the first spawn, on purpose.** A CLI started on
one of its sessions during the stagger (`RESTORE_STAGGER_MS`, 500 ms per session)
is not seen. No re-check per automatic open: on Windows each is a PowerShell probe
longer than the stagger, and skipping the probe would bring back reused-pid false
positives. The sidebar has no marker for such a session; once the watcher has seen
its file, `getStatus()` gives it the usual state and age line.

## Own descendants outside Linux (issue #521)

Without `/proc` the parent chain comes from one process-table snapshot (a
Windows tab's CLI sits several levels under its PTY pid: `bash.exe` → `bash` →
`sh` → `claude.exe`). Two rules share it and must not be confused:

- **Roster visibility** (`ownProcessFilter`, the External label): broad. A pid is
  own when its chain reaches main or any PTY pid of this instance (conversation
  tabs, panel shells, plain terminals).
- **Safety guards** (`liveElsewhere*`, the delete guard, the continuation lookup):
  narrow, as in "Live elsewhere": only a descriptor under the asked conversation's
  PTY is own, proven by identity on Windows.

- **Reader.** `probeProcessTable(platform)` runs one process within
  `PROCESS_TABLE_TIMEOUT_MS` (15 s, clipped to a supplied deadline). Windows:
  `powershell.exe -NoProfile` over `Get-CimInstance Win32_Process`, printing
  `<pid> <ppid> <FILETIME>	<CommandLine>` with `CreationDate` as a FILETIME
  (within a few ticks of `Get-Process`'s, the descriptor's value); `wmic` is not a
  fallback (absent from recent Windows 11). macOS: `/bin/ps -A -o pid=,ppid=,lstart=`
  (seconds; not exercised on a Mac). Linux: nothing, `/proc` is read live. Tests
  inject `readProcessTable`; an injected `readParentPid` disables the snapshot.
- **Never synchronous.** The snapshot is async; a chain walk is sync over the
  cached snapshot only (`defaultReadParentPid`), at most 64 levels.
- **Cache.** `PROCESS_TABLE_TTL_MS` (3 s), one shared in-flight read. A failed or
  empty read is cached as unknown for the same window, so a broken PowerShell is
  not respawned per check. `init()` drops the cache.
- **Async paths** (`liveElsewhere*`): `scanLiveProcessesChecked` awaits the snapshot
  once, only when a live descriptor of an asked session belongs to a conversation
  with a PTY (`exclude.needsProcessTable`); nothing is spawned otherwise.
- **Pure comparison.** `src/main/cli/proc-start.js` owns `toCreated`,
  `procStartMatches`, `WINDOWS_FILETIME_RE`, `PROC_START_TOLERANCE`, with no
  filesystem, process or platform dependency. `cli-session-state.js` re-exports
  them; `src/main/bg-agents/bg-worker-liveness.js` imports the pure module so roster
  consumers load no probes.
- **Identity, for the guards.** Pid numbers are not identities. Own needs: the
  table holds the descriptor's pid with a creation time within
  `PROC_START_TOLERANCE` (100 ticks, 10 µs) of its `win32:anchor` `procStart`; every
  link up to the conversation's PTY has known creation times; no child is older
  than its parent (a reused pid is newer than the children it orphaned). Unknown
  time, missing row, incomparable `procStart` or failed snapshot keep the writer
  **visible** (live). macOS `procStart` is not comparable to `lstart`, so the guards
  never take the own path there. The roster applies only child-not-older-than-parent,
  and only when both times are known.
- **Sync path** (`ownProcessFilter`, the Agents view's `rebuild()`): building the
  filter starts a snapshot when stale, without waiting; any refresh that yields a
  usable table calls the descriptor listeners, and `rebuild({onlyIfChanged})`
  updates ownership (a failed or empty read notifies nobody). Roster ownership
  needs a fresh usable table, except for a directly known PTY or main PID.
  Missing, failed and expired tables mean unknown (`null`), never a new External
  (#536); at cold start the filter returns `null`, and the roster needs an explicit
  `false` before creating an interactive External row or converting a finished job
  to one. A previous display classification is kept for the same PID, descriptor
  session/`procStart`/`startedAt` and PTY set until a successful read reclassifies
  it; one entry per PID, pruned when absent from a successful table, cleared by
  `init`/`stop`, never used as action evidence. A CLI started inside the 3 s window
  and missing from an otherwise successful snapshot can still read External until a
  later refresh.
- A chain stops as own at the first PTY-pid ancestor (and, for the roster, main).
  Windows can report a parent pid now reused by another process; the creation-order
  test rejects that chain.

## Process-table reads and diagnostics

- `readProcessTableSnapshot(deadline, { fresh: true, signal })` isolates deletion
  discovery from the shared cached or in-flight read: a new probe with
  min(15 s, remaining budget), the `AbortSignal` forwarded to `execFile`, its own
  snapshot (with `expiresAt`) never published to the cache. Aborted, expired and
  failed probes return an unknown table. Without `fresh` it uses the shared cache.
- Failed reads log exit code, timeout flag and the first 300 stderr characters at
  debug level, at most once per minute (the exec callback keeps stderr apart). This
  never changes failure caching or turns unavailable data into absence evidence.
- Every actual shared or isolated read records an outcome (cache hits and shared
  awaits are not probes). A window of `PROCESS_TABLE_LOG_WINDOW_MS` (60000 ms, a
  module constant, not a setting) starts at the first completed probe and logs one
  info summary at its end only if it holds a timeout, error, abort or overrun:
  `[cli-state] process table probes: windowMs=60000 timeoutBudgetMs=15000 ok=19 timeout=1 error=1 maxMs=5000 p95Ms=200 callerOk=0 callerTimeout=1 callerError=0 aborted=1`.
  `ok`/`timeout`/`error`/`maxMs`/nearest-rank `p95Ms` count only unaborted reads
  granted the full `PROCESS_TABLE_TIMEOUT_MS`; reads clipped to a shorter caller
  deadline count in `callerOk`/`callerTimeout`/`callerError` with no duration;
  without full-budget samples both durations are `n/a`. Aborted reads count only in
  `aborted`. Timeouts use the exec callback's killed/SIGTERM evidence; other
  failures, empty tables included, are errors in their group. `PROBE_TIMEOUT_MS`
  probes are not counted. The unref'ed window timer reports even without a later
  probe; `stop()` cancels the window and ignores late metrics, `init` starts a new
  lifecycle; tests inject `now`, `schedule`, `cancel`. The module has no
  activity-trace hook: the summary is a log line.
- Probe phases: given a `phases` object (refresh and fresh-snapshot paths pass
  one), `probeProcessTable` records ms from the `execFile` call to `spawn`, the
  first `child.kill` (timeout or abort), `exit`, `close` and the callback. A probe
  longer than its grant is an overrun; the window keeps the worst and appends
  `worstOverrun: totalMs=<duration> timeoutMs=<grant> spawnAtMs=<n> killAtMs=<n> exitAtMs=<n> closeAtMs=<n> callbackAtMs=<n>`
  (`n/a` for an unobserved stamp: a custom `readProcessTable`, or no child).
  `killAtMs` far past `timeoutMs`: the timer ran late (main blocked). `killAtMs`
  near the grant, `closeAtMs` far later: the child was slow to die or release its
  pipes. `callbackAtMs` near `closeAtMs`, `totalMs` far later: the continuation
  waited on main. Capture it beside `main.loop` with the histogram armed
  (session-index-writer.md, "Consumed-request journal").
- Metrics are recorded synchronously around each existing await: an async wrapper
  would delay shared-table publication by a microtask, and a continuation detection
  right after the probe would still see a pending table.

## Bounded status evidence (#380 S1b3)

- `deliveryPtyStart` accepts only positive integer PIDs (#1083): a fresh WMI table
  lists PID 0 with System Idle Process's creation time, which ConPTY's pending PID 0
  must never inherit. Delivery and status capture a missing start from the first
  published real PID and reject later changes (`hostPtyStart`, `statusPtyStart`,
  pinned in `session-status.js`).
- `readStatusEvidence(id, deadline)` is a read-only adapter over the V1 reader (not
  `findLiveProcess`, not a PID-only handle). It asks V1 with `requireUnique`; a
  known absence returns at once, `ENOENT` directory in a fresh HOME included, with
  no watcher or table warm-up. Malformed or unreadable descriptors, unresolved
  identities, ambiguity and expired deadlines cannot take that path. Other Windows
  results start the shared table refresh (its own full 15 s probe budget), wait for
  it at most until the deadline, then need a table younger than 3000 ms before and
  after a second identity read. A late refresh can help a later request, never a
  consumed result. `Get-Process` probes keep their 5 s cap; the TTL stays 3000 ms.
  Status needs a unique verified writer with `procStart` (and a namespace on
  Linux); competing identities project `ambiguous`; schedules without that identity
  supply no descriptor proof. V1 live observations keep parsed state, host/raw PID,
  start and namespace; Linux namespace and ancestry validation stay in the V1 reader. Action readers keep refusing on any verified live
  writer.
- Deletion previews take `readProcessTableSnapshot(deadline, { fresh: true, signal })`
  at startup (`project-delete-main.js`) and pass it to `readStatusEvidence`,
  `liveElsewhereV1Checked` and `deliveryPtyStart`. Windows V1 reads starts and
  ancestry from it, never `Get-Process` per descriptor. Its 3 s age is checked when
  consumed; expired, failed, missing or mismatched entries stay unknown. The runtime
  may share one more deadline-bounded snapshot if the first expires before liveness
  starts; V1 never refreshes a supplied snapshot. A cached mismatch cannot prove
  absence (the descriptor may be newer than the table); descriptor absence and two
  failed PID-alive checks keep their independent evidence. Ordinary status/action
  callers and post-stop reads omit the snapshot and probe fresh.
- Continuation re-keying keeps its closest-writer, dead-descriptor and stale-table
  rules; it never uses the Agents view's three-state filter or its retained cache.
- The status gatherer (`session-status.js`) shares one absolute now+2000 ms
  deadline across head and descriptor awaits, pins PTY, generation, start and
  namespace, and rechecks after awaits. Current owned PTYs need no fresh Windows
  probe for liveness; missing or stalled head evidence keeps that liveness; a
  descriptor timeout keeps head facts but returns unknown liveness and null
  ownership metadata. Hosted job identity is rechecked after awaits, independently
  of an attached PTY: an attach exit cannot invalidate a verified live job, attach
  OSC is not job evidence. A verified ambiguous set still identifies a known
  target. An unverified possible hosted successor blocks an older exit proof;
  missing descriptor evidence never turns it into confirmed death.
- Windows job helper `observe` is a read-only `QueryInformationJobObject`
  membership read on the running helper; it never starts it. PTY exit captures it
  before releasing the handle. Main keeps only a proved empty job for the current
  non-attached, non-backgrounded generation, after handoff/continuation holds and
  before removal; status rechecks successor absence. Terminate success is not death
  proof. Missing jobs, Linux raw exits, failed observations and a restart without
  retained proof stay unknown. The PowerShell script is LF-normalized before UTF-16
  encoding, keeping the command-line length bound on CRLF checkouts.

## V1 trigger reader (#1022)

`liveElsewhereV1Checked` and `observeTabWriterV1` use the separate reader in
`src/main/cli/session-state-v1.js`; `init` supplies the directory, the
descriptor/state parsers, the clock and injectable edges (`v1DescriptorFs`,
`v1ProcFs`). Other public readers keep their host-filtered behaviour.

- The raw scan keeps matching descriptors before any liveness filter, caps
  descriptor count (1000), size (64 KiB) and `/proc` process count, and checks the
  action deadline. Malformed, unreadable or truncated evidence cannot prove
  absence. Tracked schedules answer without a descriptor.
- Linux maps raw PID + start through host-visible NSpid/stat/ns evidence,
  independently of any local PTY, demands a unique mapping and rereads file and
  process identity. Zero or several matches and unsupported identity give
  `known: false`; zero mappings and start mismatches stay unknown (the raw PID may
  belong to another namespace). Zombie or exited writers and ancestry links supply
  no live proof.
- Windows: two dead native PID reads establish absence, even unanchored (this
  assumes descriptor PIDs are in this host's namespace; a WSL CLI sharing the
  config directory would break it). Two anchor start probes that both mismatch
  establish a stale descriptor. Both reread the unchanged descriptor before
  excluding it; mixed, unavailable or replaced evidence stays unknown. A live
  anchor's start is compared twice; unsupported live identities stay unknown.
- Native probes get the remaining budget inside a reader-owned deadline race and
  cannot start a second probe after expiry. A proven live refusal wins over other
  uncertain files. Conversation-specific exclusion needs proof back to that
  conversation's PTY; a `bg` descriptor is never excluded.
- Sandbox delivery (`observeTabWriterV1`, Linux) binds the exact session, PTY,
  generation and host PTY start, requires a different namespace and a proven
  descendant tree, excludes nested and background writers and revalidates each
  observation. The normalized writer keeps host PID/start, raw PID and namespace
  separately, with parsed `status`/`statusUpdatedAt`/`waitingFor`.
  `createTriggerContext` uses it for all V1 sandbox readiness and writes; lost
  proof never enables a direct-key fallback; the descriptor is never rewritten.
  Main records the actual sandbox flag and launch time just before spawn. Fresh
  startup accepts `statusUpdatedAt` equal to launch time (the legacy strict boundary
  is unchanged); missing or stale startup proof reports
  `session readiness unavailable`; a fresh busy, waiting, shell or briefly idle
  descriptor keeps its delivery refusal.

A new trigger-opened session reports the descriptor's `name` once, through
`binding.observeName()` in `src/main/triggers/trigger-context.js` (#1099), reusing
the observation (`observeTabWriter`, or `observeTabWriterV1` in a sandbox). The
writer must be certain and unique, neither nested nor background, carry the new
session's id and match any identity already pinned for delivery; an ordinary tab
also rereads it (`confirmDeliveryWriter`) and the PTY start. It never waits for the
descriptor, the table or a PID. `null` on macOS (`observeTabWriter` unsupported),
for a Windows PTY whose PID is still 0, and for an absent, empty or non-string
`name`; otherwise the descriptor string untouched. `name`/`nameSource` are written
by Claude Code: a snapshot, never written back to Switchboard's saved name.

The versioned stop built on this reader is in trigger-watcher.md, "Versioned stop
(issue #1022, slice D)". Node fixtures qualify these boundaries; real Linux
namespaces and live application IPC are not qualified by the suite.

## Descriptor hooks for the agents view

`getSidebarDescriptors()` (#620) returns the cached live descriptor display fields,
with the throttled PID re-probe. `parseDescriptor` keeps `nameSource`; seed and
flush keep kind, job id, session id, cwd, name/source and start time beside status.
A name/source, kind, job id or cwd change notifies `onStatusesChanged`, so projects
reload after a registry-only rename. `getStatus` keeps its three fields and the
rescan still fires only on a status transition. The sidebar never takes a
descriptor as proof of PTY ownership.

On process-table platforms the sidebar keeps the last successfully observed stale
`(sessionId, pid, procStart)` set while the 3 s cache expires, a refresh runs or a
read fails (#687); an unreadable or empty table neither replaces it nor notifies,
so a rejected reused PID cannot flicker back. A fresh table recomputes it (silent if
unchanged; a newly valid writer returns and notifies). A writer rejected after that
read (one reseeded by `ensureWatching()` after a watcher error) joins silently
(#695). While reads fail, a writer whose `procStart` differs from the retained one,
or whose file mtime is later than the last successful read's `observedAt`, is not
excluded: a restart under the same session and PID is unknown, not stale (mtime is
secondary: a clock step back can hide a restart). Releasing keeps the entry, so the
next successful read notifies once. The fallback is scoped to sidebar exclusion;
delivery and ownership report unknown without fresh proof.

The Agents view (`.ai/contexts/bg-agents.md`) also uses:

- `onDescriptorsChanged(listener)`: once per flushed batch (and after a usable
  table refresh); returns an unsubscribe; a throwing listener is logged and does
  not stop the others.
- `readAllDescriptors()`: parsed descriptors with a live pid and an identity not
  proven stale, capped at `MAX_DESCRIPTOR_SCAN` (1000) files, with `kind` (`'bg'` or
  `'interactive'`) and `jobId`; it starts a table refresh without waiting.
- `liveElsewhere` / `liveElsewhereMany` results carry `kind` and `jobId`, so
  `guardResume` answers `kind: 'bg'` with an attach, not a resume confirmation.

## Owner of a /clear transcript

`/clear` opens a **new jsonl under a new session id** in the same folder holding
only the command's bookkeeping (a `<local-command-caveat>` record, then the
`<command-name>/clear</command-name>` record); nothing in it names the replaced
session (no `forkedFrom`; every `sessionId` is the new one). The state file links
the two.

`clearOwner(newId, ptyPid, {closestWriter, descriptorSnapshot})` finds the live pid
whose state file names `newId` and walks its parent chain to the PTY pid
(`/proc/<pid>/stat` on Linux):

- `mine` — the CLI runs under this PTY: re-key like a fork (`session-forked`).
- `other` — another process (a CLI outside Switchboard, another tab in the folder),
  or a chain that ends without reaching the PTY.
- `pending` — no live state file names `newId` yet (the jsonl can land first), or
  the directory is unreadable: the file stays out of `knownJsonlFiles` and
  `scheduleRecheck` reruns the folder a second later (`RECHECK_MS`) while the file is
  under 60 s old (`CLEAR_OWNER_WAIT_MS`). Nothing else would: the state file is not
  in the watched folder and the transcript gets no write before the first prompt. A
  new file whose first records are not written yet is rechecked the same way.
- `unknown` — the writer's own parent cannot be read (Linux, depth 0; an unreadable
  parent higher up gives `other`). Never matched, even as the folder's only Claude
  PTY: a `claude` run outside the app there would be taken over. The file is
  recorded and not rechecked.

With `closestWriter: true` (continuation re-keying) it answers through
`closestWriterOwner` over `descriptorSnapshot` or a fresh read, and can also return
`absent` (no descriptor names the id) or `unsupported` (macOS); see
`.ai/contexts/session-state.md`, "Proven continuation re-key". On Windows and macOS
it uses the process table ("Own descendants outside Linux") and answers like
`conversationOwns`: `mine` only when the descriptor's pid is the writer the table
names (`pidDomain: 'win32:anchor'`, `procStart`) and the chain reaches the PTY with
creation times only going back. A pid the table does not list yet is `pending` (the
table refreshes in the background; the recheck asks again). macOS writes no
anchor, so a `/clear` there is `other` and the new conversation is listed apart.

Re-keying keeps `oldId → newId` (`currentSessionId`), so a trigger chain that sent
`/clear` reaches the same terminal next step (trigger-watcher.md, "Re-keyed
sessions"). Each re-key moves every older alias of `oldId` to `newId`, so any past
id resolves in one lookup. An id a live session holds itself is never redirected
(reopening the cleared conversation starts a terminal under the old id and drops
the alias); an alias whose target is gone or exited is dropped.

- **A file with no turn yet.** A `/clear` transcript arrives in several appends; a
  mode record and a `file-history-snapshot` can be read before the `/clear`
  record. A new file without a first real turn (`readNewSessionSignals().hasTurn`)
  stays out of `knownJsonlFiles`, whatever its other signals, until it shows one or
  is an hour old (`STALE_EMPTY_MS`, the limit for a file with no parseable record);
  under 60 s old it is rechecked a second later. The session's own transcript is
  never held. A held file is reread only when its size or mtime changes (signals
  cached by path); a fork-awaiting session logs "NO MATCH" once per file.
- **Snapshot-only fork file.** A `--fork-session` launch waits for a transcript that
  holds only snapshots until the first prompt. Such a file is the fork only when
  `clearOwner` (valid for any session id) says the CLI under this PTY writes it;
  `pending` is rechecked like a `/clear`; `other` or `unknown` leave it eligible for
  lineage signals or copied-turn matching ([Fork tab identity](#fork-tab-identity)).
- The command is the first user record that is not local-command bookkeeping
  (`classifyUserText()`; the caveat record comes first and is skipped): `/clear`,
  `/reset` or `/new` (`CLEAR_COMMANDS`), with or without an argument. Owner and
  match lines are logged on change only.
- `/clear` writes no `continued-in` record (only the background handoff does), so
  continuation restore never redirects a click on the cleared conversation.

`session-forked` carries `'clear'` or `'fork'`. The renderer re-keys as for a fork;
for a `/clear` whose old id was not a pending (transcript-less) row it replaces the
open entry's session with a new one built as `launchNewSession` builds one ("New
session", not starred, no title, bridge or dates of the old conversation), because
the `/clear` transcript is not indexed before its first prompt (session-cache.md).
That row is marked `cleared`, is not re-added to the default list when its folder
is filtered out as archived, and is saved as a fresh working-set entry
(docs/session-restore.md, "A session with no transcript yet"). The old
conversation stays an ordinary, resumable session.

## Delivery ancestry on Windows

`observeTabWriter` walks every interactive descriptor to the target PTY with
`deliveryAncestry`. Exactly one `mine` selects the verified writer; any `unknown`
walk sets the separate `uncertain` flag (an unrelated tree can reach `outside`
without it). In `trigger-context.js` uncertainty may block an acceptance, never
hide a refusal: a verified writer outside the effective target's conversation still
refuses. A matching writer proves `mine` only without uncertainty; otherwise
ownership stays `unknown` and Escape refuses `tab writer not proven`. The same gate
precedes accepting a continuation or reset successor; with no verified writer,
ownership keeps its `unknown` behaviour.

- Fresh table, present row whose valid parent PID has no row: an exited parent, the
  walk returns `outside` (Switchboard or Explorer keeping an exited launcher's PID
  included); the live target PTY is in the table, so its own chain reaches `mine`
  first. A parent PID reused by a newer process also proves an exited parent.
- An absent parent row, a parent PID ≤ 1 or a reused parent PID gives `outside` only
  with a valid leaf identity, a certain tree and a parent that is not the target
  PTY. Empty intermediate command lines or unknown ancestor kinds do not veto it,
  but still make a walk that reaches the PTY `unknown`.
- A stale table, a missing or unparsable parent in a present row, unknown creation
  times, an uncertain tree, an unproven leaf or a missing parent naming the target
  PTY keep `unknown`. A nested CLI whose intermediate parent exited on the same
  console reads `outside`, like an orphan reparented to pid 1 on Linux. An ancestor
  that is a Claude CLI, or a verified interactive/bg/headless descriptor, makes the
  writer `nested`.

Direct tab ids allow command delivery with `unknown` ownership; aliases and
descriptor fallback need proof (with several Windows sessions and an exited
launcher, the root verdict lets fallback find the tab and aliases prove `mine`).
Escape needs a freshly observed `waiting` writer and ownership `mine` (an idle
writer reports `status: idle`), and waits for a fresh process table before its
first check and again before writing, within the trigger's deadline; a failed or
late refresh refuses `process table not fresh` and writes nothing. An unsupported
observation (macOS included, when `ps` fails) keeps its reason without waiting.

## Canary tests

`test/canary-*.test.js` is a convention this module introduced. A canary asserts
nothing about our code: it pins an assumption about something we do not own and
**skips itself wherever that thing is absent**, so CI and machines without it stay
green. Its failure message names the pinned assumption and the observed version of
the external thing, so the reader looks outward. Add one whenever you build on an
undocumented external artefact, never for what a unit test can pin.

Task lifecycle records are parsed off main by `workers/task-records.js` and
projected through the shared renderer registry (subagent-observability.md, "CLI
task lifecycle and shared registry"). Descriptor presence is not task completion;
disappearance alone is not confirmed owner death. Owned PTY exits, confirmed
descriptor PID death and validated terminal job evidence reconcile completion;
attach exits keep unresolved tasks. Owner-death callbacks run in a microtask after
the full descriptor batch and check for a live replacement PID first. Versioned
offline task fixtures always run; the live notification canary and the extended
job-state canary alarm on changed consumed ids, kinds, timestamps, wrappers and
terminal status values; explicitly skipped live samples stay unverified.

## Conversation continuations

Observed CLI interface (external): continuation records appended to the old
transcript are type-first; the other keys' order varies by version (`type`,
`timestamp`, `sessionId`, `continuedInSessionId` on 2.1.302), and the torn-tail rule
depends only on `type` being first. Records can be mid-file and repeated; the new
transcript has no back-link. An always-running synthetic fixture
(`test/session-continuation-index.test.js`) pins parser agreement, not CLI drift; no
real transcript is sampled.

Rows: a proven local linear chain shares one sidebar row under its original part
(#564), compaction mirrors included; branches, convergence, remote or
cross-project links stay separate; `/clear` has no link ([Continuation
rows](session-cache.md#continuation-rows-564): index proof, dangling targets,
32 hops). A click on a closed row opens its head, the part with the newest
conversation record (#1282), with no continuation prompt for ids already on the
row, and checks every part for liveness elsewhere. Automatic restore resolves the
saved part with the row's members and head (`rowHeadSession(row, savedId)` for a
saved member, #722): candidates already on the row, same-bridge-group alternatives
included, are excluded; none left opens the head, one external candidate is
followed, real branches stay held; following rewrites the saved entry. Several
saved parts of one row reuse one tab; the final open checks every member. A refused
background head is neither followed nor dropped (bg-agents.md, "Refused part of a
merged row (#1276)").

Background continuation (#639, `session-transitions.js`): a proven typed `/bg` and a
confirmed button share captured-source index persistence and one exit pass. One
complete fresh `continued-in` target must have a live `kind: bg` descriptor or a
working/blocked job, an id absent from the ids snapshotted before this tab's spawn,
and a record after the snapshotted byte offset. A typed `/bg` must come from this
tab's composer (a confirmed button handoff also authorizes it); the target need not
descend from the PTY or have an indexed turn. Descriptor and job changes reconsider
only pending fresh continuations, before the closest-writer rejection cache. A
descriptor-only transition stays pending until its hosted job is cached;
subscriptions retry without a transcript write. A typed `/bg` exit with a fresh link
and an existing job may keep its source for a bounded 15 s window with one-second
tail rechecks; old links and absent jobs exit at once. A live attach destination
still gets metadata without taking over either PTY. No-link `/clear` and explicit
fork keep their owner checks; command ownership, freshness and liveness keep their
policy. Metadata migration and renderer state: bg-agents.md, "Background
continuations".

Traversal (`session-continuations` → `sessionCache.resolveSessionContinuations`):
indexed links in record order, terminal ids deduplicated, at most 32 edges / 128
node visits. Cycles, missing continuation rows or files and malformed records give
`unresolved`; unrelated sealed JSON parse failures do not block resume. An
unparsable unterminated tail is unresolved unless its first complete key (colon
included) is not `type`, it has a complete `parentUuid` or `message` key, or its
leading complete type proves it is not `continued-in`; a cut inside the first key
stays uncertain. Scanning yields between chunks, with no total byte cap (chunk size
only paces). Uncached local targets go through `liveElsewhereChecked` before being
declared missing: `known: false` keeps the graph unresolved, and a live target
stays a candidate before its first record, so an indexed sibling cannot silently
win over a live new continuation. `missing: true` means an all-missing branch with
nothing else unresolved (a cycle, bound, unreadable node, unresolved index, pending
indexing or missing root makes it false); `unresolved` stays true for other
consumers. With `missing` and no candidate outside the row, manual open and restore
open the original part without a question, and the `notify` adapter queues
`showAppNotice`'s default 15 s notice until the open succeeds: `"<name>" continued
in a part that no longer exists on disk, so it was opened as it was.` A present
candidate beside a missing target still reaches the manual chooser; restore keeps
its resolved/held rule.

`resolveResumeSession` (restore and sidebar clicks):

- Automatic restore takes exactly one terminal id outside the row, or the row's
  head when none remain, rewriting the saved entry. Several external ids,
  unresolved graphs and failed lookups hold the entry and join the non-blocking
  restore notice, naming the original entry; a disk-present unindexed continuation
  says it waits for indexing. Held entries retry once when indexing finishes, even
  if the planner already settled. Ambiguous graphs ask for a sidebar choice;
  restore and reload never open the chooser.
- Manual opens with external candidates get one Open which part? chooser including
  the clicked part: name, local last-active time, known message count, location
  words from one map (`continuationLocations`, `resume-guard.js`); newest first,
  unknown dates last, newest enabled option preselected. Names come from the
  indexed renderer row, then main's title (metadata name, custom title, AI title or
  summary); main also supplies message counts. Candidates on one target row share
  an option, whose name, date and count come from that head's `conversationParts`
  entry when it opens a newer head. A target with a part open here says running
  here and shows that tab (`rowOpenId`) instead of spawning. Missing names say
  Untitled conversation, bad dates last active unknown, unknown counts are omitted;
  session ids never appear. One liveness batch covers all options and feeds
  `guardResume` without a second probe; the guard still checks the selected row's
  other members (the target row when the choice leaves the source row). A failed or
  invalid batch is declared and the selected part is checked by the guard.
  Background parts without a usable job id are disabled; scheduled parts stay
  enabled and lead to Resume anyway. An unresolved graph with known candidates says
  the list may be incomplete; with none, unknown graphs and failed lookups offer
  Open as it was or Cancel with a named reason (waiting for indexing included).
  Cancel keeps the held entry. Remote sessions keep their attach behaviour.
- A failed automatic lookup reports `lookupFailed: true` through `onHold`;
  `openSessionNow` and `runRestore` keep it and `showLiveElsewhereNotice` says the
  continuations could not be checked: under `Restore:pending` with the retry after
  indexing when `retryAfterIndexing`, otherwise pointing to the sidebar. Reload
  keeps a retry restore already scheduled; a member id seen by both is listed once.

Remembered choices, one `continuationChoice:<id>` setting per representative row:
`{ chosen: <candidate id> | null, candidates: <sorted candidate ids> }`. Null means
the clicked row, even when its head changes; candidate ids keep the graph's terminal
parts, and opening one still resolves its current head and checks every member.
Malformed records are ignored; unresolved graphs neither use nor store choices.
Every open revalidates: a new candidate or vanished choice asks again (preselecting
the choice if listed); a vanished unchosen candidate narrows the record; a vanished
chosen part is followed only if its own fresh lookup resolves to exactly one current
candidate and nothing else is new (the followed id and narrowed set replace the
record); a row without external candidates deletes its record (proven-missing
included). The row menu shows **Choose part to open…** only when the renderer map
holds the representative row's record; it opens the current head with
`chooseAgain`, bypassing memory and the open-tab shortcut (Cancel keeps the record,
Open replaces it), and with no external candidate left opens or focuses the row
with "This conversation no longer has parts to choose from." Normal and automatic
opens never show that notice; normal clicks keep the open-tab shortcut.

- Loading: `restoreStartupSessions` reads `getSettingsByPrefix('continuationChoice:')`
  once into `window._continuationChoices` before reload and working-set restore; a
  failed read gives an empty map, so both restores and the Agents view still run. An
  unresolved lookup with zero candidates leaves choices unread and unchanged while
  indexing completes. Both automatic paths apply valid choices before holding
  ambiguous graphs.
- Write-failure contract: the map updates at once; `setSetting` / `deleteSetting` are
  not awaited by the opening path. A rejected write removes the attempted value from
  the map and shows a persistent error notice without blocking the terminal; a failed
  deletion says the earlier choice could not be forgotten. Separate keys leave
  `global.openWorkingSet` and other settings intact.
- Cleanup: Delete awaits removal of `continuationChoice:<id>` for every confirmed
  deleted part (not subagents); a rejected deletion logs a warning, still clears
  cache and search rows for every deleted part and subagent, and never turns a
  completed file deletion into an IPC failure. The renderer drops choices with
  confirmed removed parts (partial deletion included), keeping the others. After
  startup cache population settles, `sweepContinuationChoices` (`main.js`) checks
  `isInitialScanComplete()` and removes keys whose ids are not cached top-level rows;
  an incomplete initial scan touches nothing. Both cleanups touch only
  `continuationChoice:` keys.

Startup ordering:

- `restoreStartupSessions` shares a map of lookup promises between the remembered
  active-session open and working-set restore: one resolution per original id per
  startup pass, discarded afterwards so manual opens and indexing retries re-check.
- The remembered active-session `openSession` must be awaited before working-set
  restore starts: its continuation and live-elsewhere checks are async, nothing is
  in `openSessions` until they finish, and a concurrent `restoreWorkingSet` would
  launch a second PTY / duplicate `claude --resume`. Awaiting also lets restore reuse
  the lookup. That open keeps reload behaviour: opening outside restore cancels the
  working-set planner (no prompt, no other resume). The continuation-retry
  cancellation flag is set only by non-automatic opens, so the remembered open does
  not cancel a held indexing retry.
- An active id absent from the rows: `reopenActiveSessionAfterReload` checks the
  saved working set and own PTYs first. A live PTY is reattached (`reattachOnly`,
  pending row); a fresh entry without a PTY follows startup restore; unsaved ids and
  hidden projects give no missing-index notice. Other saved entries go through
  `createRestorePlanner` only after the index reports finished and `loadProjects`
  succeeds. `restoreSessionsAfterIndexing` rechecks an absent active id after the
  ordinary pass, restore off included; `showNotRestoredNotice` merges its
  `Restore:unavailable` notice with startup restore. Failed startup project loads
  defer both passes until a successful retry.
- After resolution `runRestore` checks the final id's liveness: a background
  continuation gets the guard's `{attach}` verdict, other live kinds keep their
  refusal or confirmation. Saved entries are re-keyed before opening; background
  continuation attachments keep the resolved entry in the working set, ordinary
  attach tabs stay excluded; other live identity changes use their ownership checks.

## Identity-only attaches (#719)

Exact open attach facts may choose a proven conversation representative or head.
They grant no daemon hosting, process ownership, resumability or authority to stop
or delete. Live-elsewhere and resume questions and fresh per-member Delete checks
keep their process evidence and refusals.

## Read-only scheduled-run inventory (#474 A4c1)

`getScheduleRunSnapshot()` returns detached records (normalized sessionId, kind,
PID, cwd, startedAt, scheduleName) from `trackScheduleRun`; mutating them cannot
change the tracked Map. Child exit/error release is unchanged, replacement
protection included (a release removes only its own entry). The snapshot grants no
process-tree stop authority: deletion discovery keeps headless runs visible as
uncontrolled external execution until a guarded stop adapter supplies matching
ownership and death evidence.

## Fork tab identity

A Claude fork asks for the tab's UUID at launch:
`--resume <sourceId> --fork-session --session-id <tabId>` (`src/main/harnesses/claude.js`),
supplied by the shared Claude builder to local PTYs, shell wrappers, WSL and the
Linux sandbox. The remote tmux launcher creates fresh conversations and has no fork
path; Codex has its own adapter and fork arguments.

- The launch snapshot holds every direct `*.jsonl` under
  `PROJECTS_DIR / encodeProjectPath(spawnCwd)`, nested subagents excluded. When the
  tab's own transcript appears, even without a turn, `detectSessionTransitions`
  records it as resolved and ends that scan without a re-key event.
- While the requested transcript is absent, every alternative is held for
  `FORK_ID_GRACE_MS` (10 s) from the PTY's `_openedAt`, with a recheck; the requested
  file always wins if present when detection runs. Sessions without a launch
  timestamp keep the immediate fallback.
- If Claude writes another id, detection considers files absent from the snapshot.
  Header reads use 64 KiB blocks and stop at the first substantive user/assistant
  turn, within 8 MiB (`FORK_SIGNAL_READ_BYTES`) only while this tab awaits its fork
  id, 512 KiB (`SIGNAL_READ_BYTES`) otherwise. Snapshot and `api-request*` records
  give no identity signal. JSON is parsed per line; an incomplete trailing line
  cannot erase earlier signals. Metadata-only files stay eligible under the
  freshness rules. Header caches key on size, mtime and budget, so a pending fork
  rereads a header seen under the smaller budget.
- Copied-turn fallback: a nonempty UUID, the same type and the same complete
  message. It checks the source's first substantive turn within an 8 MiB header,
  else runs one async backward scan per pending tab from a snapshot of EOF in
  512 KiB chunks (`FORK_SOURCE_CHUNK_BYTES`), rebuilding lines across chunks; only
  lines with the target UUID or `compact_boundary` reach `JSON.parse`, and full
  fields decide. It stops at the match, the first `compact_boundary` going back,
  EOF, 64 MiB (`FORK_SOURCE_MAX_BYTES`) or 250 ms of accumulated CPU
  (`FORK_SOURCE_MAX_CPU_US`, `process.cpuUsage` around each chunk's synchronous work,
  excluding reads and yields). Reads use `fs.promises` with a yield per chunk. The
  chunk size aims to keep ordinary synchronous slices under 50 ms, but one long
  line or parse is not preempted. Rejected completions release the tab's
  scan-busy flag.
- Pending scans keep candidates out of `knownJsonlFiles`. A byte/time cap or short
  read allows one retry at least a second later from the then-current EOF; a second
  capped attempt, an EOF/boundary miss or a read failure is terminal. Completion
  schedules detection only if the same tab still awaits the same source, and
  detection rechecks the requested id and occupied targets before publishing.
- A candidate's first turn beyond 8 MiB, or a source turn outside the header and the
  bounded search, can stay unmatched. Matching text alone is insufficient. Source
  and tab ids are excluded from copied-turn candidates. `forkedFrom`, original
  session-id and snapshot-owner signals stay available after the grace period.
- A candidate already keyed in `activeSessions`, exited included, is skipped without
  entering the tab's known-file set. Fork publication is synchronous after that
  check; async metadata completion has its own target-live check. Two fallback
  matches cannot overwrite an occupied tab. Identical copied history cannot tell
  which unclaimed fork belongs to which PTY (a foreign plain-terminal fork or
  `/branch` included): fallback assigns files in directory order.
- A fallback match uses `rekeySession` and emits
  `session-forked(tempId, newId, 'fork')`. Resolution disables the copied-turn and
  snapshot-owner launch fallback, not later re-keys: explicit lineage, `/clear` and
  continuation paths stay available. Detection never renames copied titles.

## Pitfalls

- The process-table timeout is an `execFile` child-kill budget, not a wall-clock
  bound on the promise. Its timer runs on the calling event loop, so synchronous
  work delays it, the child's close callback and the continuation; Node also waits
  for child close before the callback after a timeout kill. The wrapper has no
  separate completion deadline, and a longer timeout does not cure event-loop
  starvation. Read the `worstOverrun` phases with main-loop delay before changing
  ownership or failure caching.
- A cold PowerShell can exceed `PROBE_TIMEOUT_MS` (it has on a windows-2022 CI
  runner); the real-process test uses its own bound (`COLD_POWERSHELL_TIMEOUT_MS`,
  30 s, `test/cli-session-procstart-batch.test.js`).
- A failed or empty table, a missing row or an incomparable `procStart` is never
  absence or ownership: every guard keeps the writer live.

## Test pointers

- `test/cli-session-state.test.js`: watcher, guards, status cache, `clearOwner`.
- `test/canary-cli-session-state.test.js`: descriptor shape, `KNOWN_STATUSES`.
- `test/cli-session-live-elsewhere.test.js`, `test/cli-session-procstart-batch.test.js`,
  `test/resume-guard.test.js`, `test/restore-live-elsewhere.test.js`;
  `test/restore-merged-member.test.js` (saved A with head B live elsewhere,
  background attach per part, one-tab restore with a production-shaped head id).
- `test/cli-session-process-table.test.js`: table, roster and guard ownership,
  `clearOwner` outside Linux; `test/cli-session-probe-536.test.js`: roster unknowns;
  `test/cli-session-probe-phases-1192.test.js`: phases with a fake child and an
  injected clock.
- `test/cli-session-state-v1.test.js`, `test/cli-session-state-delivery.test.js`,
  `test/trigger-name-reader.test.js`: V1 reader, delivery, `observeName`.
- `test/cli-session-state-windows-tabs.test.js`: two and three interactive
  descriptors under separate Git Bash PTYs sharing an Electron or Explorer root
  whose parent is absent (writer lookup, the filesystem trigger watcher, pinned
  command delivery, stale tables, malformed parent rows), with disposable
  descriptors and an injected process table.
- `test/session-continuation-rekey.test.js`: the stale dead-writer regression (cached
  absence to a newly live owned writer). `test/session-continuation-index.test.js`:
  the continuation record fixture.
- Choices: `test/resume-guard-memory.test.js`, `test/continuation-memory.test.js`,
  `test/settings-prefix.test.js`, `test/continuation-choice-menu.test.js`,
  `test/continuation-choice-sweep.test.js`, `test/delete-session.test.js`,
  `test/dom-delete-session-dialog.test.js`; the continuation harness stores keys
  separately.
