---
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

The process-table timeout is an `execFile` child-kill budget, not a hard
wall-clock bound on the returned promise (#1192 investigation). Its timer runs
on the calling event loop; synchronous work can delay that timer, the child's
close callback and the continuation recording elapsed time. Node also waits
for child close before invoking the `execFile` callback after its timeout kill.
The probe wrapper has no separate completion deadline. A controlled delayed
callback reproduces a 15,000 ms grant settling at virtual 211,701 ms, but does
not identify which mechanism caused the live incident. Increasing the timeout
would not solve event-loop starvation. Correlate the summary below with main
loop delay and child start/kill/exit/close timestamps before changing ownership
or failure-caching behavior.

`probeProcessTable` records those timestamps when its caller passes a `phases`
object (the refresh and fresh-snapshot paths do): milliseconds from the
`execFile` call to the child's `spawn`, to the first `child.kill` (the
`execFile` timeout or an abort calls it), to `exit`, to `close`, and to the
`execFile` callback. A probe whose duration exceeds its granted timeout is an
overrun; the window keeps its worst one, and a window with an overrun is
summarized even if every probe succeeded. The summary line then ends with:

`worstOverrun: totalMs=<duration> timeoutMs=<grant> spawnAtMs=<n> killAtMs=<n> exitAtMs=<n> closeAtMs=<n> callbackAtMs=<n>`

Reading it: `killAtMs` far past `timeoutMs` means the timeout timer itself ran
late (the main loop was blocked); `killAtMs` near the grant with `closeAtMs`
far later means the child took that long to die or release its pipes;
`callbackAtMs` near `closeAtMs` but `totalMs` far later means the continuation
waited on main. A stamp the probe never observed prints `n/a` (a custom
`readProcessTable`, or no child). Probes within budget add nothing to the
summary and keep a successful window silent. Capture it alongside `main.loop`
with the histogram armed, as described in session-index-writer.md
("Consumed-request journal"). `test/cli-session-probe-phases-1192.test.js`
drives a fake child with an injected clock.

`readProcessTableSnapshot(deadline, { fresh: true, signal })` isolates deletion
discovery from the global cached or in-flight process-table read. It starts a
new probe with the lesser of 15 seconds and the remaining request budget,
forwards the AbortSignal to execFile, and returns its own snapshot without
publishing into the shared cache. Aborted, expired and failed probes return an
unknown table. Calls without `fresh` keep the existing global cache behavior.

## Bounded status evidence (#380 S1b3)

`deliveryPtyStart` accepts only positive integer PIDs (#1083). A fresh WMI
table can include PID zero with System Idle Process's creation time; ConPTY's
pending PID zero must never inherit it. Both delivery and status capture a
missing start from the first published real PID and reject later changes.

`readStatusEvidence(id, deadline)` is a read-only adapter over the v1 reader,
not `findLiveProcess` or a PID-only handle. It first asks the v1 reader for
bounded descriptor evidence. A known absence returns directly, including an
ENOENT descriptor directory in a fresh HOME; no watcher or global process-table
warmup is required. Malformed/unreadable descriptors, unresolved live identities,
ambiguity and expired deadlines cannot take this path. Other Windows results
still require the shared process-table refresh against the remaining deadline,
then a new identity read with table age under 3000 ms before and after it.
The process-table probe timeout is 15000 ms, clipped to a supplied deadline;
individual Get-Process probes keep their 5000 ms cap. The table TTL stays 3000 ms. A late refresh can help a later request,
but cannot change a consumed result. V1 live observations retain parsed state,
host/raw PID, start and namespace. Linux namespace/ancestry validation remains
in the v1 reader. Schedules without that identity do not supply descriptor proof.
Status requests require a unique verified writer; competing identities project
ambiguous. Existing action readers keep their refusal on any verified live writer.

Deletion previews call `readProcessTableSnapshot(deadline, { fresh: true, signal })`
at startup (`src/main/projects/project-delete-main.js`): the fresh, abortable read
described at the top of this file, never the shared cache or in-flight read. The returned snapshot is passed explicitly to `readStatusEvidence`,
`liveElsewhereV1Checked` and `deliveryPtyStart`. Windows V1 reads starts and
ancestry from it rather than launching Get-Process twice per descriptor. Its
three-second age is checked when consumed; expired/failed/missing/mismatched
entries remain unknown. The snapshot exposes `expiresAt`; the deletion runtime
may share one further deadline-bounded snapshot read if the initial snapshot
expires before liveness starts. V1 itself never refreshes an explicitly supplied
snapshot. Cached mismatch cannot prove
absence because the descriptor may be newer than the table. Descriptor absence
and two failed PID-alive checks retain their independent evidence. Ordinary
status/action callers and post-stop reads omit the snapshot and retain fresh
identity probing.

Failed process-table reads log exit code, timeout flag and the first 300 characters
of stderr at debug level, at most once per minute. The native exec callback preserves stderr
separately from its generic command-failed message. This diagnostic does not
change failure caching or turn unavailable WMI data into absence evidence.

Probe metrics are recorded synchronously around each existing process-table
await. Adding an async measurement wrapper delays shared-table publication by
another microtask: a continuation detection immediately after the probe resolves
then still sees a pending table. Continuation re-keying keeps its existing
closest-writer, dead-descriptor and stale-table rules; it does not use the Agents
view's three-state ownership filter or retained classification cache. The
unchanged stale dead-writer regression in `test/session-continuation-rekey.test.js`
covers the transition from cached absence to a newly live owned writer.

Each actual shared or isolated process-table read records an outcome. Cache hits
and shared awaits are not additional probes. `PROCESS_TABLE_LOG_WINDOW_MS` is a
module constant (60000 ms), not a setting. A window starts at the first completed
probe and emits one info summary at its end only if it contains a timeout, error
or abort:
`[cli-state] process table probes: windowMs=60000 timeoutBudgetMs=15000 ok=19 timeout=1 error=1 maxMs=5000 p95Ms=200 callerOk=0 callerTimeout=1 callerError=0 aborted=1`.
`ok`, `timeout`, `error`, `maxMs` and nearest-rank `p95Ms` include only unaborted
reads granted the full `PROCESS_TABLE_TIMEOUT_MS` budget (15 s), whether shared
or isolated. Reads clipped to a shorter caller deadline have separate
`callerOk`, `callerTimeout` and `callerError` counts and contribute no durations.
Without full-budget samples, both duration fields are `n/a`. Aborted reads count
only in `aborted`, even if the callback also reports a timeout. Timeouts otherwise
use the native exec callback's killed/SIGTERM evidence; other failures, including
empty tables, count as errors in their budget group. `PROBE_TIMEOUT_MS` (5 s)
only bounds `probeProcStartWindows` (Get-Process); those probes are not measured
by this counter. The table read uses `PROCESS_TABLE_TIMEOUT_MS`.
The unref'ed timer reports even if no later probe occurs. `stop()`
cancels the partial window and ignores late metrics from pending reads; init
starts a new lifecycle. Tests inject `now`, `schedule` and `cancel` without waiting
on an unref'ed timer. There is no cli-state activity-trace hook in the module or
its init wiring, so this change adds no activity-trace event. Neither existing
probe timeout changes.

The status gatherer shares one absolute now+2000 deadline across head and
descriptor awaits, pins PTY/generation/start/namespace and rechecks after awaits.
Current owned PTYs need no fresh Windows probe for liveness. Missing or stalled
head evidence preserves that independent liveness. Descriptor timeout preserves
independent head facts but returns unknown liveness and null ownership metadata.
Hosted job identity is rechecked independently of an attached PTY after awaits;
an attach exit cannot invalidate a verified live job, and attach OSC is not job
evidence. A verified ambiguous descriptor set still identifies a known target.
An unverified possible hosted successor blocks an older exit proof; missing
descriptor evidence cannot turn a possible successor into confirmed death.

On Windows, the already-running job helper supports `observe`: a read-only
QueryInformationJobObject membership read, never helper startup. PTY exit
captures this observation before releasing the handle. Main retains only a
proved empty job for the current non-attached, non-backgrounded generation,
after handoff/continuation holds and before removal. Status rechecks successor
absence. Terminate success is not death proof. Missing jobs, Linux raw exits,
failed observations and restart without retained proof remain unknown. The
PowerShell script is LF-normalized before UTF-16 command encoding to preserve
the Windows command-line length bound across CRLF checkouts.

## V1 trigger reader (#1022)

`liveElsewhereV1Checked` and `observeTabWriterV1` use the separate
`src/main/cli/session-state-v1.js` reader. Init supplies the configured descriptor
directory, existing descriptor/state parsers, clock and injectable filesystem /
procfs edges (`v1DescriptorFs`, `v1ProcFs`). Existing public readers keep their
host-filtered behavior.

The raw scan retains matching descriptors before any PID/start liveness filter.
It caps descriptor count/size and process count and checks the action deadline.
Malformed/unreadable/truncated evidence cannot prove absence. Tracked schedules
are checked without requiring a descriptor. Linux maps raw PID + start through
host-visible NSpid/stat/ns evidence, independently of any local PTY, demands a
unique mapping and rereads file/process identity. Zero or multiple matches and
unsupported identity yield known:false. Zombie/exited host writers and ancestry
links cannot supply live proof. On Windows, two dead native PID reads establish
absence, including for an unanchored descriptor. This assumes descriptor PIDs
belong to this Windows host's PID namespace; a WSL CLI sharing the config
directory would break that assumption. Two native anchor start probes
that both mismatch establish a stale descriptor. Both paths reread the unchanged
descriptor before excluding it; mixed, unavailable or replaced evidence stays
unknown. Linux keeps zero mappings and start mismatches unknown because the raw
PID can belong to another namespace. Windows compares live native anchor start
identity twice; unsupported live identities remain unknown. Native probes receive
the remaining budget, have a reader-owned deadline race and cannot initiate a
second probe after expiry. A proven live refusal takes precedence over other
uncertain files. Conversation-specific exclusion
requires proof back to that conversation's PTY.

Sandbox delivery additionally binds the exact session/PTY/generation and host
PTY start, requires a different namespace and a proven descendant tree, excludes
nested/background writers and revalidates each observation. The normalized
writer retains host PID/start, raw PID and namespace separately, with its parsed
status/statusUpdatedAt/waitingFor. `createTriggerContext` uses this observation
for all v1 sandbox readiness and writes; loss of proof never enables direct-key
fallback. The on-disk descriptor is never rewritten. Main records the actual
sandbox flag and launch time immediately before spawn. Fresh startup accepts
statusUpdatedAt equal to launch time; the legacy strict boundary is unchanged.
Missing/stale startup proof uses `session readiness unavailable`; a fresh busy,
waiting, shell or briefly idle descriptor retains its existing delivery refusal.

A new trigger-opened session reports the descriptor's `name` once, through
`binding.observeName()` in `trigger-context.js` (issue #1099). It reuses the
observation above (`observeTabWriter` for an ordinary tab, `observeTabWriterV1`
for a sandbox) and takes the name only from a writer that is certain and unique,
is not nested or background, carries the new session's ID and matches any writer
identity already pinned for delivery. It never waits for the descriptor to appear,
for the process table or for a PID. The result is `null` for macOS, where
`observeTabWriter` is unsupported, for a Windows PTY whose PID is still 0, and for
an absent, empty or non-string `name`; a non-null value is the descriptor string
untouched. Descriptor `name` and `nameSource` are written by Claude Code, so the
value is a snapshot: Switchboard's saved name is separate display metadata and is
not rewritten from it.

The reader, startup and delivery portions belong to slice C. Stop's composer
sampling, final-turn completion, stop backend and exit confirmation belong to D
and remain disabled. Node fixtures qualify these boundaries; real Linux
namespaces and live application IPC require separate qualification.

**Purpose**: turn the Claude CLI's own "I just went idle" moment into an
immediate subagent rescan, so a subagent that finished right before its parent's
turn ended is marked complete in seconds instead of waiting for the next
stabilisation tick.

**Files**: `cli-session-state.js`, wired in `main.js` (several call sites,
including the `session-live-elsewhere` and `sessions-live-elsewhere` IPCs),
`public/resume-guard.js`, `test/cli-session-state.test.js`,
`test/canary-cli-session-state.test.js`,
`test/cli-session-live-elsewhere.test.js`, `test/cli-session-process-table.test.js`,
`test/resume-guard.test.js`,
`test/restore-live-elsewhere.test.js`, `test/cli-session-state-v1.test.js`,
`test/cli-session-state-delivery.test.js`, `test/cli-session-state-windows-tabs.test.js`.
Related code: `src/main/cli/session-state-v1.js` (V1 reader), `src/main/cli/proc-start.js`,
`src/main/projects/project-delete-main.js` (deletion snapshot),
`src/main/triggers/trigger-context.js` (trigger consumer; `src/main/triggers/session-status.js`
builds the 2 s status deadline), `src/main/terminals/windows-job-helper.js` (`observe`).
Only Claude descriptors are read (`~/.claude/sessions`, `DEFAULT_DIR`); nothing in
this module or `public/resume-guard.js` reads Codex state.

The module has a second, unrelated consumer: the resume guard described under
"Live elsewhere" below.

## Why it exists

`detectSubagentTransitions()` owns the stability clock that decides a subagent
is finished (see [subagent-observability](subagent-observability.md)). Before
PR #153 that function only ran from the debounced `fs.watch(PROJECTS_DIR)`
flush — and a function driven by file changes cannot notice that a file
*stopped* changing. Measured 2026-08-23: a completion emitted 10 min 37 s after
the last write, because the folder had gone silent.

PR #153 fixed the scheduling defect with a self-arming 5 s settle tick plus
renderer-side TTL nets. **That is the fix; this module is not.** What is added
here is a *sooner and more precise trigger* for the same scan: the residual
lateness after #153 is up to one tick (5 s) plus the remainder of the stability
window, and the CLI publishes an idle edge that lands well before the next tick
would. It is an optimisation on top of a working mechanism, and everything it
does is also done, later, by the tick.

## The external file we read

`~/.claude/sessions/<pid>.json`, written by the Claude CLI itself. Observed
shape (CLI 2.1.241, Windows, 2026-08-23):

```json
{"pid":18176,"sessionId":"6577a487-…","cwd":"C:\\Serveur\\switchboard",
 "startedAt":1787520942563,"procStart":"134319945380279381","version":"2.1.241",
 "kind":"interactive","entrypoint":"cli","name":"switchboard-main",
 "status":"busy","statusUpdatedAt":1787527436145,"updatedAt":1787527436145}
```

**This is not a documented interface.** Nothing obliges the CLI to keep it, keep
its field names, or keep its status vocabulary. Every use of it here is
therefore best-effort, and its absence or corruption must be a no-op — see
"Failure is silence" below. `test/canary-cli-session-state.test.js` exists
precisely so a CLI-side change reads as a CLI-side change.

Facts established by measurement, not by documentation:

- `status ∈ {busy, idle, waiting, shell}`.
- It is written **on change, not as a heartbeat** — hence `statusUpdatedAt`, and
  hence the liveness guards below. A killed CLI leaves its last status engraved
  in the file forever.
- Sampling 295 times at 2 s over 10 min with 2–3 subagents writing, `status`
  stayed `busy` throughout, with no false dip. The parent is `busy` while any
  delegated agent runs (`delegatedActive` in the CLI's own status computation).
- **`waiting` (read from the CLI bundle, 2.1.286; still not observed live)**:
  the status computation returns `waiting` whenever a blocking dialog is open,
  ahead of `busy`; the prompt at rest is `idle`, never `waiting`. A
  `waitingFor` string is written beside it (`permission prompt`,
  `input needed`, `dialog open`, `goal proposal`, `worker request`,
  `sandbox request`), and `statusUpdatedAt` is rewritten on each status write.
  No permission dialog occurred during the 295-sample measurement above, so no
  live descriptor was captured during a dialog. A remote row, and a local
  row that is not the active session (#1246), lights the attention state from it (see session-state.md, "Descriptor-owned attention");
  the remote index keeps `waitingFor` only as a trimmed string of at most 64
  characters without control characters, and drops anything else.
  The local `parseState` path accepts `waitingFor` only as a non-empty string
  and otherwise stores `null`.

The `busy` glyph in the terminal title was considered instead and rejected: it
conflates idle, waiting and shell. The state file distinguishes them, which is
why it is preferred here.

## The one invariant

**The idle signal is a trigger, never a verdict.** It calls
`detectSubagentTransitions()` earlier; it never marks anything complete and
never emits `subagent-completed`. The stability clock inside that function
remains the sole judge of what has finished. Grepping `cli-session-state.js`
for any `subagent-` channel must return nothing — if it ever does, the change
has crossed the line this module was built to respect.

The reason is the falsified converse: parent-idle does **not** imply
no-subagent-running in general (the title glyph proved that), and even a correct
idle would say nothing about *which* child finished. Only mtime stability
carries that.

## Guards

**Process liveness.** Because `status` is written on change, a stale file can
say `busy` — or `idle` — indefinitely. Before any rescan the pid is probed with
`process.kill(pid, 0)` (`EPERM` counts as alive).

**PID reuse.** The file is named by pid alone, so a second CLI can inherit the
name. `procStart` is recorded per file; when it changes, the entry is reset as a
new process and the status change that came with it is *not* read as a
transition. This is the guard that actually matters — the liveness probe is a
cheap sanity check for a file mutated by anything other than a live CLI.

**First sighting never triggers.** A status is only a transition against a
previously recorded one for the same `procStart`. At attach time the directory
is seeded once so the first real transition after startup still fires — but the
seed is skipped entirely when the directory holds more than `MAX_SEEDED_FILES`
(200) state files, to bound startup cost. Past that threshold every session
loses its first transition, not merely the ones over the cap, and the settle
tick is the only net left. Benign by construction: the cost is a late rescan,
never a wrong verdict.

**Per-session throttle.** At most one rescan per second per session.

## Matching a state file to a Switchboard session

For concurrent writers of one session id ("Resume anyway"), the status cache and
default sidebar descriptor keep last-writer semantics. A second writer's busy or
waiting update remains visible to trigger delivery, background handoff and row
status. A lazy death probe removes that status without promoting an older cached
status. Proven stale process identities are excluded; if a cached status becomes
stale, the earliest-started remaining live, known writer supplies its replacement.
Unknown process-start proof alone does not exclude an otherwise known, live
descriptor, as before.
`getSidebarDescriptors({ allWriters: true })` exposes all live, non-stale cached
writers, ordered by `startedAt` (missing times last, PID as tie-breaker), solely
for subagent observation. That observation preserves its own identity across
status updates and overlapping owners in the same folder; it never pins status.
See `subagent-observability.md`, "Descriptor-backed local owners".

Once a cached writer's PID is observed dead (during seeding, a descriptor write,
the shared probe, a lazy status read or all-writer observation), its `known` entry
is marked exited. Observation and stale-status fallback exclude it even if that
PID later becomes alive with unknown process identity. A valid descriptor write
replaces the entry and clears the mark. A filename rewritten with another PID
can replace its `known` writer while the previous PID's status remains cached.
The sidebar stale check treats that missing writer as stale rather than trusting
the cached status or throwing on an absent identity.
If observation marks the selected status writer exited, `getStatus` deletes that
status before considering stale-identity fallback, so death cannot promote another
writer even when the PID has already been reused.

The deferred owner-exit callback excludes the cached status writer when its
matching (PID, session) writer in `known` is marked exited, and also excludes
exited known writers when checking for a live replacement. A reused PID therefore
cannot suppress confirmed owner death, even when another writer's death reaches
the callback before the next `getStatus`. This gate does not promote another
writer or change last-writer status semantics for live writers. When the gate
confirms owner death with an exited cached status writer, it forgets that status
and notifies descriptor and status subscribers before firing the callback. A
later `getStatus` returns `undefined` without reporting the same death again.
This exited mark does not extend to `readAllDescriptors`, `findLiveProcess` /
`scanLiveProcessesChecked` or `readWriterDescriptors`. Those disk readers still
use `isProcessAlive` alone when process identity is unknown; their existing
identity checks can reject proven mismatches, but do not consult the cached exited
mark. PID reuse with unknown identity can therefore still revive a dead descriptor
there, including for live-elsewhere queries and `getLiveDescriptor`.

By `sessionId` only, against `session.realSessionId || <map key>` over
`activeSessions`, skipping `exited`, `isPlainTerminal`, and sessions with no
`projectFolder`. `realSessionId` is what makes forked and resumed sessions work:
after a fork the CLI writes the new id while `activeSessions` is still keyed by
the old one, and it is also the id the subagent directory is named after, so it
is the id the rescan must be given.

The file's `cwd` is deliberately **not** used as a fallback: several sessions
can share a working directory, so it cannot disambiguate.

**When matching fails, nothing happens** (one debug log line). That covers a CLI
the user started outside Switchboard, and the window between a fork being
written by the CLI and being detected by `detectSessionTransitions`. The settle
tick covers the session either way.

## Cost at idle

One `fs.watch` on a directory that holds a handful of tiny files, with a
150 ms debounce. While the watcher holds live status entries, one shared
5s timer probes their cached PIDs. It rereads only descriptors retained after
a failed read, so a valid descriptor can clear the miss budget. A killed CLI
can leave its descriptor untouched, so a file watcher alone cannot report that exit.
The timer drops dead or expired entries. Only actual status-map changes push
a renderer rebuild; unchanged alive probes do not. It stops rearming when the map
is empty, and `stop()` cancels it. There is no polling with no cached status. This is the constraint from
[ADR 0002](../../docs/decisions/0002-discrete-steps-sidebar-animations.md) —
steady-state cost is the thing the repo has repeatedly paid to remove.

If `~/.claude/sessions/` does not exist there is **no** retry timer and no
fallback poll: `ensureWatching()` is simply called again the next time a Claude
PTY is spawned, plus once 15 s after such a spawn while still unattached. That
covers the machine where the directory only appears with the first CLI run.

## Failure is silence

Missing directory, unreadable file, truncated JSON caught mid-write, missing
fields, unknown status: none of these throws. A failed read or invalid descriptor
retains a previous status only within the two-probe budget described below.
The CLI does not write this file atomically. Degrading to "the tick handles it" is always an acceptable outcome, which is what makes depending on an
undocumented file defensible at all.

## Surfacing status on the session object (issue #245)

`getStatus(sessionId)` reads the cached `{status, statusUpdatedAt, waitingFor}`
fields `seed()`/`handleFile()` already parse for every state
file they see — it adds no disk read, no watcher, and never calls `onIdle`, so
it does not touch the one invariant above. `main.js`'s `annotateRemoteAttachable`
calls it for every session without a `remoteAlias`, writing the result to the
same `session.status`, `session.statusUpdatedAt` and `session.waitingFor` fields
a remote session gets from its host's mirrored descriptor — one field set, one renderer code path
(`public/sidebar.js`), for both a local and a remote session. The renderer
(`public/sidebar.js`, the waiting-reason and age line built from those fields)
treats both sources identically and renders
regardless of `session.remoteAlias` — see also `.ai/contexts/session-cache.md`
("Remote hosts — freshness contract") for the remote half of that contract.

Merged rows carry the same fields in each `mergedMemberStatuses` entry, and
the renderer reads the head member's descriptor. A change to `waitingFor`
alone notifies status subscribers, so a new waiting reason repaints without
a status transition or an idle rescan.

The backing `statusBySession` map (kept alongside `known`, filename-keyed)
holds an entry **only while `isProcessAlive(state.pid)` is true** — a
descriptor a crashed or killed CLI left behind (the CLI only deletes its file
on a clean exit) must not surface as a permanently "live" status on a closed
session. Both `seed()` and `handleFile()` apply this gate before writing to
`statusBySession`; a dead writer deletes the entry only when it is that entry's
PID. Nothing is promoted on death or removal. A different writer's death or
session-id change leaves the last-writer status intact. Only a cached entry proven
stale allows fallback to the earliest-started remaining live known writer.

**That gate only runs on a file event — a CLI killed without a clean exit
writes no such event, so its last status stayed cached forever until this app
restarted (F2, audit-fable-2026-09-11).** `getStatus(sessionId)` now keeps the
`pid` alongside the cached `{status, statusUpdatedAt, waitingFor}` and re-probes
`isProcessAlive(pid)` itself, lazily, throttled to once per
`GET_STATUS_PROBE_THROTTLE_MS` (5 s) per sessionId (`now()` is injected so
tests use a fake clock instead of real delays) — a dead pid deletes its matching
entry and returns `undefined`, even when another cached writer remains alive. This
still never touches disk and never arms `onIdle` — "the one invariant" above
is unchanged. The shared 5s cached-PID probe also detects an exit without a
`getStatus` caller. A lazy `getStatus` read that removes a dead entry also
notifies, so it cannot consume the disappearance before the shared probe
and leave the renderer uninformed.

`main.js` subscribes `notifyRendererProjectsChanged` to
`onStatusesChanged`. Only session appearance/disappearance, PID changes or
status changes notify this subscriber; timestamp-only descriptor flushes
do not. A process-table refresh also notifies when its stale-identity exclusions
change the sidebar descriptor set; an unchanged refresh does not.
`onDescriptorsChanged` remains the
separate directory/ownership feed for background agents. Detected PID deaths
and watcher `stop()` clearing a populated status map enter the same leading/trailing
1.5s notification throttle as other project changes; the renderer retains
its 900ms debounce. No separate full-sidebar refresh loop is added. A stop
means the status source is unavailable, not proof that all processes died:
local renderer snapshots become unknown, with `is-alive` off and transcript
activity bounded as described in session-state.md. Merged members get their
own freshly queried `mergedMemberStatuses` on every project load.

A deleted descriptor (`ENOENT`) is an exit signal: a dead known PID is forgotten
at the flush or next probe. Other read errors and partial writes preserve the
previous status until a probe can decide. Every retained miss expires after at
most two shared 5s probes (up to 10s), even if the PID remains alive or repeated
file events report the same miss. The probes reread only missed descriptors; a
valid read resets the budget, while an absent or still unreadable descriptor
does not. This bounds PID reuse without an extra process-start query. Both the
150ms flush timer and the liveness probe call `unref()`.

## Live elsewhere (issue #331)

A resume spawns `claude --resume <id>`. When another process is already running
that session — a second Switchboard instance reading the same
`~/.claude/projects`, or a CLI in a terminal — that makes two CLIs on one
session, both writing its transcript, and input meant for this instance lands
in a session the user is driving elsewhere.

Session ids are matched lowercased, `getStatus` included, and `liveElsewhereMany` answers under the
ids it was asked. `liveElsewhereChecked` returns `{known, live}` or `{known:
false, reason}` when the directory or a descriptor cannot be read (a missing
directory is known-empty); `delete-session` uses it to fail closed.
The Agents verb IPC uses the same checked helper with
`{includeOwnProcesses: true}`: it skips neither an existing PTY nor a process
this instance started. These exclusions are appropriate for a resume, but a
job's conversation cannot be respawned/deleted while any process holds it.
The default checked-helper behavior for the sidebar remains unchanged.

**The check** is main-side, on demand, over IPC `session-live-elsewhere`:
`liveElsewhere(sessionId, sessionHasPty, ptyPids)` returns `{pid, cwd,
startedAt}` or `null`. A working-set restore asks for its whole batch at once
over `sessions-live-elsewhere`: `liveElsewhereMany(ids, sessionHasPty,
ptyPids)` reads the directory once and returns `{[id]: {pid, cwd, startedAt}}`
for the ids that are live, looking up at most `MAX_LIVE_QUERY_IDS` (200) ids;
ids past the cap are not looked up and resume as before the guard.

- A session this instance holds a PTY for (`sessionHasPty`, which matches
  `realSessionId` too) is never live elsewhere: opening it is a re-attach, the
  case a renderer reload relies on.
- A CLI under the PTY registered for **that conversation** is never live elsewhere
  either, even while `sessionHasPty` misses it: the checks call `ptyPids(id)` (main
  passes `makePtyPids(activeSessions)`, which returns only the PTYs whose
  `realSessionId || key` is that id) and exclude a descriptor that is one of those
  pids or whose parent chain reaches one. A CLI started by hand in a panel shell or
  a plain-terminal tab, a scheduled child, and any other descendant of this main
  process are **not** excluded: nothing can re-attach to them under that
  conversation id, so they stay live. The chain is read from `/proc/<pid>/stat` on
  Linux and from a process snapshot elsewhere (next section). A PTY still keyed by a
  pending id (a fork before `realSessionId` is known) is therefore reported live
  elsewhere for that short window, on every platform: the guard fails closed.
- `liveElsewhereChecked` answers a tracked scheduled run exactly like
  `liveElsewhere` (`kind: 'schedule'`, known), so the delete guard refuses it. Its
  4th argument `{ includeOwnProcesses }` bypasses the `hasPty` short-circuit and the
  exclusion.
- Otherwise `findLiveProcess(sessionId)` reads `~/.claude/sessions/*.json`
  afresh — it does not use the watcher's maps, so it answers before the watcher
  attaches and past the `MAX_SEEDED_FILES` seed cap — and returns the first file
  whose `sessionId` matches (or whose `bridgeSessionId` has the same bridge key,
  `bridgeSessionKey` in `bridge-session-id.js`), whose `pid` is alive (`process.kill(pid, 0)`), and
  whose `procStart` matches the process that owns that pid now.
- **`procStart` is the creation time of the process that wrote the file**, and
  a mismatch with the process that owns the pid now means the pid was reused and
  the file is stale. Both forms were checked against real descriptors (CLI
  2.1.278 on Windows, CLI 2.1.284 on Linux):
  - Linux: field 22 of `/proc/<pid>/stat` (clock ticks since boot), read
    synchronously as before.
  - Windows: a **FILETIME** (100 ns ticks since 1601-01-01 UTC) of the process
    creation. Measured 2026-09-29 on two live descriptors (`procStart`
    134350561856777853 and 134351483470939507): each equals, digit for digit,
    `(Get-Process -Id <pid>).StartTime.ToFileTimeUtc()`. It runs 2-5 s before
    the descriptor's `startedAt` (the CLI starts, then writes).
  - `pidDomain: "win32:anchor"`, present on those Windows descriptors, means
    `pid` is the pid of the process that owns the descriptor and the one
    `procStart` describes: on both, the process at that pid was `claude`, its
    creation time equalled `procStart`, and its parent was another process
    (the shell), so it is not a launcher pid. Any other `win32:*` domain, or a
    `procStart` that is not 17-19 digits there, is not compared.
- **Windows has no cheap way to read another process's creation time from
  Node**, so `scanLiveProcesses` is async and makes one probe per scan batch,
  never per descriptor: it collects the candidates first (session id asked for,
  pid alive, not this instance's own), then asks `readProcStartMany(pids)`
  once for all of them. The default probe on Windows is one
  `powershell.exe -NoProfile` running `Get-Process -Id <pids>`, bounded by
  `PROBE_TIMEOUT_MS` (5 s) and, on Windows only, `MAX_PROBE_PIDS` (64 pids per
  batch; candidates beyond that are not probed and stay live). Linux reads
  `/proc` per candidate, spawns nothing, and compares every candidate. About
  0.7 s measured on a cold call, paid only when at least one candidate carries
  a comparable `procStart`. The timeout is 5 s because the case that matters is
  the post-login restore, where a cold PowerShell runs under login load; a
  timeout fails closed (the sessions stay live, not resumed), so a longer bound
  costs only a later answer in that rare case. A cold PowerShell on a
  windows-2022 CI runner has run past 5 s, so the test that probes a real
  process passes its own 30 s bound instead. A cold PowerShell that takes more
  than 5 s after login silently skips the reused-pid check for that restore:
  `scanLiveProcesses` swallows the rejection without a log line, and a session
  whose descriptor pid was reused reads as live elsewhere and is not resumed.
  How often a workstation hits this has not been measured. Descriptors are read in name
  order, so when two files name one session the first wins, the same on every
  platform. The IPC
  handlers are `ipcMain.handle`, so they simply return the promise.
- **Undecidable stays live.** A probe that fails, times out, does not report a
  pid (process gone, access denied), a missing `procStart`, an unrecognised
  `pidDomain` or format, and every platform without a probe (macOS) all read as
  "live": the automatic resume is skipped, never made. Only a decided mismatch
  clears the file.
  On Windows only `pidDomain === "win32:anchor"` with a string `procStart` of
  17-19 digits is compared (a JSON number past 2^53 has already lost digits; a
  descriptor without `pidDomain` is not known to carry a FILETIME). The probe
  runs `Get-Process -ErrorAction SilentlyContinue … ; exit 0`, so a candidate that
  died after the liveness check prints no line instead of failing the batch; it
  rejects only on a killed child (timeout) or a spawn error (non-numeric exit code). **Not closed:** a pid reused by an elevated or system process
  yields no `StartTime` (measured: pid 4 prints no line), so it stays live.
- `status` is not required: any live process holding the session counts.

**The decision** is in `public/resume-guard.js` (`guardResume`), called by
`openSession` before `open-terminal`:

Scheduled children this instance starts are registered by `trackScheduleRun`
until `exit` or `error`. The single and batch resume queries return their
`kind: 'schedule'` entry even without a CLI descriptor, before excluding this
instance's child processes. The entry includes the schedule name. A manual
open asks with Resume anyway or Cancel; automatic opens are skipped.
See [schedule-runner.md](schedule-runner.md#opening-a-running-scheduled-session-484).

| Resume | Live elsewhere | Result |
|---|---|---|
| automatic — the reload path (`sessionStorage.activeSessionId`) and `runRestore` | yes | not opened, no prompt; a dismissible notice names each skipped session, shared between reload and restore to avoid duplicates |
| asked for by the user (sidebar click, resume dialog, transcript viewer) | yes, scheduled run or other live process | `liveElsewhereQuestion`: name, pid, cwd, local start time and schedule name when known; Resume anyway (danger, Cancel focused) starts a second CLI |
| asked for by the user | yes, background | attach with a job id; otherwise an error notice explains why it cannot attach |
| any | no | spawns as before |

Plain terminals are never checked.

**An IPC failure fails open.** A rejected `session-live-elsewhere` or
`sessions-live-elsewhere` call is read as "not live", so the automatic resume
proceeds exactly as it did before the guard existed, in line with "Failure is
silence" above.

**A skipped entry is kept, not forgotten.** `persistWorkingSet()` rebuilds the
saved set from `openSessions`, which a skipped session is not in. `runRestore`
therefore records each skipped entry in `skippedWorkingSetEntries` with its
index in the saved set, and `persistWorkingSet()` splices those back in at that
index (clamped, `active: false`), so the next restart tries it again. The entry
leaves that map once `openSession` opens the session — after that it is an open
session like any other, and closing it drops it from the set. The skip is
reported by `showLiveElsewhereNotice` in one persistent `Restore:batch` error
notice (`Restore failed for …`), one member per skipped session naming its
location, the pid it is live in and how to retry; it stays until dismissed or
cleared (`public/app-notices.js`). Entries held for indexing use the
`Restore:pending` info notice instead (see session-state.md).

For a merged row, `guardResume` also checks its head. Its optional `onBlocked`
callback reports the exact live part and descriptor through `openSessionNow`
to `runRestore`. The notice uses that part's id when it differs from the saved
session, while the saved entry remains keyed by the requested id. Reporting
the guard's result avoids an extra liveness query just to build the notice.
`test/restore-merged-member.test.js` covers saved A with head B live elsewhere.
During automatic restore, permission to attach a background job applies only
to the id being opened. A live background job on another part holds the row
without prompting; a job on the followed head can still attach. The same test
file covers both cases and one-tab restore with a production-shaped head id.

**The batch is read once, before the first spawn, on purpose.** A CLI started
elsewhere on one of the batch's sessions during the restore stagger (500 ms per
session) is not seen; that session is resumed as before the guard. A re-check
before each automatic open was weighed and not added: a fresh scan per open is
a PowerShell probe on Windows (about 0.7 s, more than the stagger it would sit
in), and skipping the probe would bring back the reused-pid false positive this
section closes; the window is the few seconds of a restore, the miss costs one
second CLI on a session another process started at that moment, exactly what a
manual open of a non-scheduled session does after its confirm.

The sidebar has no dedicated marker for such a session. Once the watcher has
seen its state file, `getStatus()` gives it the same state+age line as any live
session (see the section above).

## Own descendants outside Linux (issue #521)

Without `/proc`, only the PTY pids themselves used to be recognised, so on
Windows the CLI of a Switchboard tab (measured: `Switchboard.exe` -> `bash.exe`
(the PTY pid) -> `bash` -> `sh` -> `claude.exe`, three levels under the PTY
pid) read as another process: an External row in the Agents view and a
live-elsewhere verdict. The parent chain now comes from one process snapshot.

Two rules share that snapshot and must not be confused:

- **Roster visibility** (`ownProcessFilter`, the External label): broad. A pid is
  own when its chain reaches this main process or any PTY pid of this instance
  (conversation tabs, panel shells, plain terminals).
- **Safety guards** (`liveElsewhere*`, the delete guard, the continuation lookup):
  narrow, as described under "Live elsewhere". Only a descriptor under the PTY of
  the asked conversation is own, and on Windows that must be proven by identity
  (below).

- **Reader.** `probeProcessTable(platform)` runs one process, bounded by
  `PROCESS_TABLE_TIMEOUT_MS` (15 s, clipped to a supplied deadline): on Windows `powershell.exe -NoProfile` over
  `Get-CimInstance Win32_Process` printing `<pid> <ppid> <FILETIME>	<CommandLine>` lines (about 0.7-1.4 s
  cold, 340 processes, measured 2026-10-10) with the process's `CreationDate` as a
  FILETIME (within 5 ticks of `Get-Process`'s `StartTime.ToFileTimeUtc()`, the descriptor's
  value: CIM keeps microseconds; measured 2026-10-10); on macOS `/bin/ps -A -o pid=,ppid=,lstart=` (seconds
  resolution, same parser, not exercised on a Mac); nothing on Linux, which keeps reading
  `/proc`. `wmic` is not a fallback: recent Windows 11 no longer ships it (absent
  on the measured machine). Tests inject `readProcessTable`.
- **Never synchronous.** The snapshot is always asynchronous. A chain walk is
  synchronous and reads only the cached snapshot (`defaultReadParentPid`). Roster
  ownership requires a fresh usable table, except for a directly known PTY/main
  PID. An injected `readParentPid` disables the snapshot entirely.
- **Cache.** `PROCESS_TABLE_TTL_MS` (3 s). Concurrent callers share the one in-flight
  read; a failed or empty read is cached for the same window as "unknown", so a
  broken PowerShell is not respawned per check. `init()` drops the cache.
- **Async paths** (`liveElsewhere`, `liveElsewhereChecked`, `liveElsewhereMany`):
  `scanLiveProcessesChecked` awaits the snapshot once, and only when a live
  descriptor of an asked session belongs to a conversation that has a PTY
  (`exclude.needsProcessTable`), then applies the filter. Nothing is spawned
  otherwise.
- **Pure creation-time comparison.** `src/main/cli/proc-start.js` owns
  `toCreated`, `procStartMatches`, `WINDOWS_FILETIME_RE` and
  `PROC_START_TOLERANCE`, with no filesystem, process or platform dependencies.
  `cli-session-state.js` re-exports them; `bg-worker-liveness.js` imports the
  pure module directly so roster consumers do not load process probes.
- **Identity, for the guards.** Pid numbers are not identities. A guard treats a
  descriptor as own only when: the table holds its pid with a creation time within
  `PROC_START_TOLERANCE` (100 ticks, 10 us) of the descriptor's `procStart` (`pidDomain: "win32:anchor"` FILETIME); every link up
  to the conversation's PTY pid has known creation times; and no child is older than
  its parent (a reused pid number is always newer than the children it orphaned).
  An unknown time, a missing row, a descriptor without a comparable `procStart` or a
  failed snapshot all keep the writer **visible** (live). On macOS the descriptor's
  `procStart` is not comparable to `lstart`, so the guards never take the narrow own
  path there; on Linux `/proc` is read live and the existing `procStart` check applies.
  The roster applies only the child-not-older-than-parent test, and only when both
  times are known.
- **Sync path** (`ownProcessFilter`, used by the Agents view's `rebuild()`): building
  the filter starts a snapshot when the cache is stale, without waiting for it, and
  calls the descriptor listeners when it lands (the notification comes from the shared
  refresh itself, so a snapshot started by an async check notifies too); the view's
  `rebuild({onlyIfChanged})` then updates ownership. Missing, failed and expired
  tables mean unknown, never a new External classification (#536). At cold start
  the filter returns `null`; the roster requires explicit `false` before creating
  an interactive External row or converting a finished job to one. A previous
  display classification is retained for the same PID, descriptor session/start
  identity and PTY set until a successful read can classify it again. The cache
  holds at most one classification per PID and prunes PIDs absent from successful
  tables; init/stop clear it. This display fallback never enters action evidence.
  Successful reads retain the original ancestry rule: a CLI started inside the
  3 s window and missing from that otherwise successful snapshot can still be
  External until a later roster refresh. This issue does not alter that case.
- A chain stops as own at the first ancestor that is a PTY pid (and, for the roster,
  the main process). Windows reports a parent pid that can name a dead process whose
  pid was reused; the creation-order test above rejects that chain.

## Descriptor hooks for the agents view

`getSidebarDescriptors()` (#620) returns the watcher's cached live descriptor
display fields, with the existing throttled PID re-probe. `parseDescriptor`
retains `nameSource`; seed and file flush retain descriptor kind, job id,
session id, cwd, name/source and start time alongside status. A change to
name/source, kind, job id or cwd notifies `onStatusesChanged`, so projects reload
after a registry-only rename even when status is unchanged. Timestamp-only
updates still do not notify projects. `getStatus` keeps its three-field result (`{status, statusUpdatedAt, waitingFor}`)
and the idle/rescan callback still runs only on the original status transition.
The sidebar projection does not use a descriptor as proof of PTY ownership.

For process-table platforms, the sidebar retains the last successfully observed
stale `(sessionId, pid)` pairs while the 3 s table cache expires, a refresh is in
flight, or a table read fails (#687). An unreadable or empty table does not
replace that set or notify projects. This keeps a rejected reused PID from
reappearing during an ordinary refresh and prevents repeated read failures
from alternating the sidebar verdict. A successful fresh table recomputes
the set; an unchanged set is silent, while a newly valid writer can return and
notify projects. A writer the fresh table rejects after that read, such as one
reseeded by `ensureWatching()` after a watcher error, joins the set silently,
since the caller already excludes it (#695). Each retained entry also holds
the rejected descriptor's `procStart`. While reads fail, a writer whose
`procStart` differs from the retained one, or whose descriptor mtime is later
than the last successful read's `observedAt`, is not excluded: a restart under
the same session and PID is unknown, not stale. The mtime is only a secondary
signal, since a clock step back can leave a real restart's mtime at or before
that read. Releasing does not remove the entry, so the next successful read
still sees the set change and notifies projects once, even when the restart
kept every displayed field. The fallback is scoped to sidebar exclusion, leaving delivery
and ownership checks to report their existing unknown result without fresh proof.

The Agents view (`.ai/contexts/bg-agents.md`) reads the same
`~/.claude/sessions/<pid>.json` files through three additions:

- `onDescriptorsChanged(listener)` fires once per flushed batch of descriptor
  changes and returns an unsubscribe function. A throwing listener is logged
  and does not stop the others.
- `readAllDescriptors()` returns the parsed descriptors whose pid is alive,
  capped at `MAX_DESCRIPTOR_SCAN` files; `kind` (`'bg'` or `'interactive'`) and
  `jobId` are part of the parsed shape.
- The results of `liveElsewhere` / `liveElsewhereMany` carry `kind` and
  `jobId`, so `guardResume` can answer a `kind: 'bg'` session with an attach
  instead of a resume confirmation.

## Owner of a /clear transcript

`/clear` does not continue the open transcript: the CLI opens a **new jsonl
under a new session id** in the same project folder, and writes into it only
the bookkeeping of the command (a `<local-command-caveat>` record, then the
`<command-name>/clear</command-name>` record). Nothing in that file names the
session it replaced — no `forkedFrom`, and the `sessionId` on every record is
the new one. `detectSessionTransitions()` (`session-transitions.js`) used to
match new files by those two fields only, so after a `/clear` the open
terminal stayed on the old row and the new conversation, once its first prompt
made it indexable, showed up as a second, unattached row.

The state file is what links the two: the CLI rewrites
`~/.claude/sessions/<pid>.json` with the new `sessionId` on `/clear` (checked
2026-10-05 on CLI 2.1.28x: live state files whose `sessionId` names a
transcript that starts with the `/clear` record). `clearOwner(newId, ptyPid, {closestWriter, descriptorSnapshot})`
finds the live pid whose state file names `newId` and walks its parent chain
(`/proc/<pid>/stat`) up to the PTY's pid. Verdicts:

- `mine` — the CLI runs under this PTY: re-key, exactly like a fork
  (`session-forked` to the renderer).
- `other` — another process (a CLI started outside Switchboard, another tab in
  the same folder): not this session's file.
- `pending` — no live state file names `newId` yet (the jsonl can land before
  the state file is rewritten): the file stays out of `knownJsonlFiles`, and
  `scheduleRecheck` runs the folder's detection again a second later, while
  the file is less than 60 s old. Nothing else would: the state file is not in
  the watched folder, and the transcript gets no other write before the first
  prompt. A new file whose first records are not written yet is rechecked the
  same way.
- `unknown` — the pid is found but its parent cannot be read. Never matched,
  not even when this is the only Claude PTY in the folder: a `claude` run
  outside the app in the same folder would be taken over. The file is recorded
  and not rechecked.

With `closestWriter: true` (continuation re-keying in `session-transitions.js`)
it answers through `closestWriterOwner` over `descriptorSnapshot` (or a fresh
descriptor read) and can also return `absent` (no descriptor names the id) or
`unsupported` (macOS); see `.ai/contexts/session-state.md`, "Proven continuation re-key".

On Windows and macOS there is no `/proc`; `clearOwner` uses the process table
of "Own descendants outside Linux" instead and gives the same answer as
`conversationOwns`: `mine` only when the descriptor's pid is the writer the
table names (`pidDomain: 'win32:anchor'`, `procStart`) and its chain reaches
the PTY's pid with creation times that only go back in time. A pid the table
does not list yet is `pending` (the table refreshes in the background, and the
recheck asks again). The CLI on macOS writes no anchor, so there a `/clear` is
`other` and never followed: the new conversation is listed apart, as before;
the follow-up for #518 may re-key it from the descriptor's `sessionId`.

Re-keying keeps `oldId → newId` (`currentSessionId`), so a trigger chain that
sent `/clear` reaches the same terminal on its next step (see
trigger-watcher.md, "Re-keyed sessions"). On each re-key every older id that
pointed at `oldId` is moved to `newId`, so any id the session ever had resolves
in one lookup, however many times it was cleared. An id that a live session
holds itself is never redirected: reopening the cleared conversation starts a
terminal under the old id, and from then on that id is its own (the alias is
dropped). An alias whose target is gone or exited is dropped too.

**A file with no turn yet.** The CLI writes a `/clear` transcript in several
appends: a mode record and a `file-history-snapshot` can land, and be read,
before the `/clear` record. A new file whose first real turn
(`readNewSessionSignals().hasTurn`) is not written yet stays out of
`knownJsonlFiles`, whatever its other signals, until it shows one or is an
hour old (the same limit as a file with no parseable record). While it is
under 60 s old, `scheduleRecheck` runs the folder again a second later. The
session's own transcript is never held this way. A held file is read again
only when its size or mtime changes (the signals are cached by path), and the
"NO MATCH" line of a session awaiting a fork is logged once per file.

**Snapshot-only fork file.** A session started with `--fork-session` waits
for its fork's transcript, which holds only snapshots until the first prompt.
Such a file is taken as the fork only when `clearOwner` (it answers for any
session id, not only a `/clear`) says the CLI under this PTY writes it. A
`pending` owner is rechecked like a `/clear`; `other` or `unknown` leave the
file eligible, and its first turn decides through the lineage signals or
copied-turn matching described in [Fork tab identity](#fork-tab-identity).

`readNewSessionSignals()` recognises the file by its first user record that is
not local-command bookkeeping, through `classifyUserText()` — the caveat record
comes first and must be skipped, not taken as the file's first turn. The
command may be `/clear`, or its aliases `/reset` and `/new` (CLI 2.1.296:
`name:"clear"`, `aliases:["reset","new"]`), with or without a name argument.
The owner and match lines are logged when they change, not on every recheck.
`/clear` writes no `continued-in` record (checked on CLI 2.1.296: the only
writer is the background-session handoff; none of 41 local `/clear`
transcripts is the target of one), so #518's continuation restore does not
redirect a click on the cleared conversation to the new one.

`session-forked` carries the kind of re-key, `'clear'` or `'fork'`. The
renderer re-keys as for a fork, and for a `/clear` whose old id was not a
pending (transcript-less) row it replaces the open entry's session with a new
one for the new id, built as `launchNewSession` builds one (titled "New
session", not starred, no title, bridge or dates of the old conversation): the
`/clear` transcript is not indexed until its first prompt (see
session-cache.md), so without it the open terminal would have no row at all
until then. That row is marked `cleared`, and is not re-added to the default
list when the backend filtered its folder out as archived. Like any local
pending row, it is saved in the working set as a fresh entry
(docs/session-restore.md, "A session with no transcript yet"). The old
conversation stays in the list as an ordinary, resumable session — it is a
real transcript on disk.

## Delivery ancestry on Windows

`observeTabWriter` checks every interactive descriptor against the target PTY
using `deliveryAncestry`. Exactly one `mine` selects the verified writer, while
any `unknown` walk sets the observation's separate `uncertain` flag. An unrelated
tree can reach `outside` without setting that flag. In `trigger-context.js`,
uncertainty may block an acceptance; it must never hide a refusal. A verified
writer outside the effective target's conversation still refuses delivery. A
matching writer proves ownership `mine` only without uncertainty; otherwise
ownership stays `unknown`, and Escape refuses with `tab writer not proven`.
This gate also precedes accepting a continuation or reset successor. With no
verified writer, ownership retains its existing `unknown` behaviour.
In a fresh process table, a present row with a valid parent PID whose row is
absent has reached an exited parent: the walk returns `outside`. This includes
Switchboard or Explorer keeping the PID of a launcher that has already exited.
The live target PTY is present in the table, so its own chain reaches `mine`
before this root. A stale table, a missing or unparsable parent in a present row,
unknown creation times or an uncertain process tree still keeps the verdict
`unknown`. A parent PID reused by a newer process also proves an exited parent.
For an absent parent row, a parent PID at or below 1, or a reused parent PID,
the verdict is `outside` only with a valid leaf descriptor identity and a certain
process tree, and when that parent is not the target PTY. Empty intermediate
command lines or unknown ancestor kinds do not veto this verdict: every step
already checked for the target PTY. They still make a walk that reaches the PTY
`unknown`. An unproven leaf identity or a missing parent that names the target
PTY remains `unknown`. A nested CLI whose intermediate
parent exited while staying on the same console reads `outside`, the same as an
orphan reparented to pid 1 on Linux.

This distinction affects command triggers as well as Escape. Direct tab IDs
allow command delivery with `unknown` ownership; aliases and descriptor fallback
require proof. With several Windows sessions and an exited launcher, the root
verdict now lets fallback find the tab and aliases prove `mine`. Direct command
delivery still works. Escape requires a freshly observed `waiting` writer and
ownership `mine`; an idle writer reports `status: idle`. Escape waits for a fresh
process table before its initial check and again before writing, bounded by the
trigger's deadline. A failed refresh or one that exceeds that deadline refuses
with `process table not fresh` and writes nothing. An unsupported observation,
including macOS when `ps` fails, keeps the unsupported Escape reason without
waiting for a process-table refresh.

`test/cli-session-state-windows-tabs.test.js` covers two and three interactive
descriptors under separate Git Bash PTYs sharing an Electron or Explorer root
whose parent is absent. It exercises writer lookup, the filesystem trigger
watcher, pinned command delivery, stale tables and malformed parent rows using
disposable descriptors and an injected process table.

## Canary tests

Task lifecycle records are parsed off main by `workers/task-records.js` and
projected through the shared renderer registry. See
[subagent-observability.md](subagent-observability.md), "CLI task lifecycle and
shared registry". Descriptor presence is not task completion, and disappearance
alone is not confirmed owner death. Owned PTY exits, confirmed descriptor PID death and validated terminal job
evidence reconcile task completion; attach exits retain unresolved tasks.
Owner-death callbacks run in a microtask after the full descriptor batch and
check for a live replacement PID before terminating a conversation's tasks.
Versioned offline task fixtures always run. The live notification canary and
extended job-state canary alarm on changed consumed ids, kinds, timestamps,
wrappers and terminal status values; explicitly skipped live samples remain
unverified.

`test/canary-*.test.js` is a convention this module introduces. A canary
asserts nothing about our code: it pins an assumption we make about something we
do not own, and **skips itself wherever that thing is absent** so CI and
machines without the dependency stay green. Its failure message must name the
pinned assumption and the observed version of the external thing, so the next
reader knows immediately to look outward rather than hunt a bug in Switchboard.

Add one whenever you build on an undocumented external artefact; do not add one
for an assumption a normal unit test can pin.

## Conversation continuations

A proven typed `/bg` and confirmed button share captured-source index persistence
and one exit pass. A descriptor-only transition remains pending until its hosted
job enters the cache; subscriptions retry without a transcript write. A live
attach destination still receives metadata without taking over either PTY.
Command ownership, freshness and liveness checks retain their existing policy.

A proven local linear chain now shares one sidebar row under its original part (#564), including compaction mirrors. Branches, convergence, remote or cross-project links stay separate; `/clear` has no link. Clicking a closed row opens its head, the part with the newest conversation record (#1282), without a continuation prompt for ids already on that row, and checks every part for liveness elsewhere. Automatic restore resolves the saved part with the row's members and head, using `rowHeadSession(row, savedId)` for a saved member (#722). Candidates already on the row are excluded, including same-bridge-group alternatives; no remaining candidate opens the row's head, one external candidate is followed, and real branches remain held. A refused background head is the exception: it is neither followed nor dropped, see bg-agents.md, "Refused part of a merged row (#1276)". Following the head rewrites the saved working-set entry to that id. Several saved parts of one row reuse one tab, and the final open checks every row member for liveness elsewhere. See [Continuation rows](session-cache.md#continuation-rows-564) for index proof, dangling-target and 32-hop rules.

For an open interactive conversation moving to the daemon, #639 adds the
background proof path in `session-transitions.js`. A single complete fresh
`continued-in` target must have a live `kind: bg` descriptor or a working/blocked
job. Its id must be absent from the ids snapshotted before this tab's spawn,
and its record must follow the snapshotted byte offset. A typed `/bg` must
come from this tab's composer; a confirmed button handoff also authorizes it.
It does not have to descend from the interactive PTY or have its own indexed
turn. Descriptor and job changes reconsider only pending fresh continuations,
before the closest-writer rejection cache. A typed `/bg` exit with a fresh link
and an existing bg job can retain its source for a bounded 15-second window,
with one-second tail rechecks. Old links and absent jobs exit immediately.
No-link `/clear` and explicit fork still use their existing owner checks.
See bg-agents.md, "Background
continuations", for the transactional metadata migration and renderer state.

CLI continuation records appended to the old transcript are type-first; the
remaining key order varies by CLI version (2.1.302: `type`, `timestamp`, `sessionId`,
`continuedInSessionId`). The torn-tail rule depends only on `type` being first. These records
can be mid-file and repeated; the new transcript has no back-link. This is an
observed interface, pinned by an always-running synthetic fixture in
`test/session-continuation-index.test.js`. That fixture proves parser agreement,
not CLI drift; the test suite does not sample real conversation transcripts.

`session-continuations` IPC calls `sessionCache.resolveSessionContinuations`.
It traverses indexed links in record order, deduplicates terminal ids and bounds
traversal to 32 edges / 128 node visits. Cycles, missing continuation rows/files
and malformed continuation records return `unresolved`. Unrelated sealed JSON
parse failures do not block resume. An unparsable unterminated tail is unresolved
unless its first complete key (including the colon) is not `type`, it carries
a complete `parentUuid` or `message` key, or its leading complete type proves
it is not `continued-in`. A cut inside the first key stays uncertain; see
bg-agents.md, "Background continuations", for the record-order contract.
File scanning yields between
chunks and has no total byte cap; chunk size only controls pacing.

The traversal also returns `missing: true` when an all-missing branch was seen
and no other cause is unresolved. A cycle, traversal bound, unreadable node,
unresolved index, pending indexing or missing root makes `missing` false.
`unresolved` stays true for an all-missing branch for other traversal consumers.
With `missing` and no candidate outside the row, both manual open and restore
open the original part without a continuation question. The resolver's `notify`
adapter queues the notice in both app paths until opening succeeds, then
`showAppNotice` shows the default 15-second
notice: `"<name>" continued in a part that no longer exists on disk, so it was
opened as it was.` A present candidate beside a missing target still reaches
the manual chooser; automatic restore keeps its existing resolved/held rule.

`resolveResumeSession` is shared by restore and sidebar clicks. An automatic
restore selects exactly one terminal id outside the row, or opens the row's head when none remain, rewriting the saved entry to that id. Several external ids, unresolved graphs and
failed lookups hold the saved entry and join the non-blocking restore notice,
which names the original entry. A disk-present, unindexed continuation says
it is waiting for indexing; held entries retry once when indexing finishes,
even when the ordinary planner already settled. Ambiguous graphs ask for a
sidebar choice. Automatic restore and reload never open the chooser. Manual
opens with external candidates use one Open which part? chooser, including the
clicked part. Options show a name, local last-active time, known message count,
and location words from one map in resume-guard.js. Newest activity comes first,
unknown dates last; the newest enabled option is preselected. Names use the
indexed renderer row, then the main-side title (metadata name, custom title,
AI title or summary). Main also supplies each candidate's known message count.
Candidates on the same target row share one option. When that option opens a
newer head, its name, date and own count come from the head's conversationParts
entry, rather than the first candidate or the row's aggregate count. A target
with any part open here says running here and selecting it shows that tab,
using the sidebar's rowOpenId rule instead of spawning the head.
Missing names say Untitled conversation, invalid dates say last active unknown,
and unknown counts are omitted; session ids do not appear in the question text.
A single liveness batch covers all options. The selected result feeds guardResume
without a second probe; the guard still checks the selected row's other members,
using the target row rather than the source row when the choice moves outside it.
A failed or invalid batch is declared in the chooser and the selected part is
checked by the guard. Background parts without a usable job id are disabled;
scheduled parts stay enabled and lead to Resume anyway. An unresolved graph
with known candidates states that the list may be incomplete. With no known
candidate, unknown graphs and failed lookups offer Open as it was or Cancel,
with a named explanation (including waiting for indexing). A resolved choice is
remembered across restarts; unresolved graphs neither use nor store choices.
Cancellation keeps the held entry. Remote sessions retain their attach behavior.

Choices use one settings key per representative row, `continuationChoice:<id>`,
with `{ chosen: <candidate id> | null, candidates: <sorted candidate ids> }`.
Null means the clicked row, even when its head changes. Candidate ids retain
the graph's terminal parts; opening one still resolves its current row head and
checks every member. Malformed records are ignored. Every open revalidates the
resolved graph: a new candidate or a vanished choice asks again, preselecting
the choice if still listed. A vanished unchosen candidate merely narrows the
record. A vanished chosen part is followed only if its own fresh lookup is
resolved with exactly one current candidate and no other candidate is new.
The followed id and narrowed candidate set replace the record. A row without
external candidates deletes its record, including the proven-missing case.
The row menu shows **Choose part to open…** only when the renderer map holds
the representative row's record. It opens the current head with `chooseAgain`,
bypassing valid memory and the open-tab shortcut. The chooser preselects the
saved choice when listed; Cancel preserves the record, and Open replaces it.
If revalidation finds no external candidates, the menu action opens or focuses
the row and shows "This conversation no longer has parts to choose from."
Normal and automatic opens do not show this notice. Normal clicks retain the
open-tab shortcut.

Delete awaits removal of `continuationChoice:<id>` for every confirmed deleted
part, excluding subagents. A rejected settings deletion logs a warning and still
clears cache and search rows for every deleted part and subagent; it does not
turn a completed file deletion into an IPC failure.
The renderer drops choices alongside confirmed removed parts,
including partial deletion, retaining records for parts that could not be removed.
After startup cache population settles, `sweepContinuationChoices` checks
`isInitialScanComplete()` and removes keys whose ids are not cached top-level
rows. An incomplete initial scan leaves every record untouched. Both cleanup
paths address only `continuationChoice:` keys.

`restoreStartupSessions` loads `getSettingsByPrefix('continuationChoice:')` once
into `window._continuationChoices` before reload and working-set restore.
A failed settings read falls back to an empty map so both restores and the
Agents view still run. An unresolved lookup with zero candidates leaves saved
choices unread and unchanged while indexing completes.
Both automatic paths apply valid choices before holding ambiguous graphs.
The map updates immediately on choice; `setSetting` and `deleteSetting` are
not awaited by the opening path. Rejected writes remove that attempted value
from the map and show a persistent error notice without blocking the terminal.
A failed deletion instead says the earlier choice could not be forgotten.
They use separate keys, preserving `global.openWorkingSet` and other settings.
Evidence: `test/resume-guard-memory.test.js`, `test/continuation-memory.test.js`,
`test/settings-prefix.test.js`, `test/continuation-choice-menu.test.js`,
`test/continuation-choice-sweep.test.js`, `test/delete-session.test.js` and
`test/dom-delete-session-dialog.test.js`. The continuation harness stores keys separately.

`restoreStartupSessions` shares a map of lookup promises between the remembered
active-session open and working-set restore. Each original id is resolved once
during that startup pass; the map is discarded afterward so subsequent manual
opens and indexing retries re-check the transcript.

The remembered active-session `openSession` must be awaited before working-set
restore starts. Continuation and live-elsewhere checks are asynchronous: before
they finish, no terminal entry has been inserted into `openSessions`. Starting
`restoreWorkingSet` concurrently can see the same session as unopened and launch
a second PTY / duplicate `claude --resume`. Awaiting that first open also lets the
working-set pass reuse its completed continuation lookup. The remembered open
retains the existing renderer-reload behaviour: opening outside restore cancels
the working-set planner, so it neither prompts nor resumes the other saved entries.
The separate continuation-retry cancellation flag is set only by non-automatic
opens; the automatic remembered open does not cancel a held indexing retry.

`resolveResumeSession` reports a failed automatic lookup through `onHold` with
`lookupFailed: true`. Both `openSessionNow` and `runRestore` retain that reason;
`showLiveElsewhereNotice` says Switchboard could not check the conversation's
continuations. With `retryAfterIndexing`, it uses `Restore:pending` and says the
automatic retry will run when indexing finishes; otherwise it directs the user
to the sidebar to retry checking and restoring. Reload preserves a retry already
scheduled by restore. The same member id across reload and restore lists it once.
For an active id absent from the rows, `reopenActiveSessionAfterReload` checks
the saved working set and own PTYs first. A live PTY is reattached with
`reattachOnly` and a pending row; a fresh entry without a PTY follows startup
restore. Unsaved ids and hidden projects do not produce a missing-index notice.
Other saved entries are checked through `createRestorePlanner` only after the
index reports finished and `loadProjects` succeeds. `restoreSessionsAfterIndexing`
rechecks an absent active id after the ordinary restore pass, including with
restore off. `showNotRestoredNotice` merges the resulting `Restore:unavailable`
notice with startup restore. Failed startup project loads defer both restore
passes until a successful retry.

For uncached local targets, continuation IPC uses `liveElsewhereChecked` before
declaring the transcript missing. `known:false` keeps the graph unresolved when
descriptors cannot be read. A live target remains
a candidate before its first transcript record is written. An indexed sibling
therefore cannot silently win over a live new continuation.

After resolution, `runRestore` checks the final id's liveness; a background
continuation requests the guard's existing `{attach}` verdict. Other live kinds
retain their refusal/confirmation rules. Saved entries are rekeyed before
opening; background continuation attachments retain the resolved entry in the
working set. Ordinary attach tabs remain excluded. #639 adds the live
background continuation re-key described above; other live descriptor
identity changes still use their existing ownership checks.

## Identity-only attaches (#719)

Exact open attach facts may choose a proven conversation representative/head.
They do not grant daemon hosting, process ownership, resumability or authority to
stop/delete a conversation. Live-elsewhere/resume questions and fresh per-member
Delete checks retain their existing process evidence and refusal behavior.

## Read-only scheduled-run inventory (#474 A4c1)

`getScheduleRunSnapshot()` returns detached records containing normalized
sessionId, kind, PID, cwd, startedAt and scheduleName from `trackScheduleRun`.
Mutating a returned array/record cannot change the tracked Map. Existing child
exit/error release semantics remain unchanged, including replacement protection.
This snapshot grants no process-tree stop authority. Deletion discovery keeps
headless runs visible as uncontrolled external execution until a later guarded
stop adapter supplies matching ownership and death evidence. No scheduler claim,
launch or status-evidence behavior is changed.

## Fork tab identity

A Claude fork requests the tab's allocated UUID at launch:
`--resume <sourceId> --fork-session --session-id <tabId>`. The shared Claude
builder supplies these arguments to local PTYs, shell wrappers, WSL and the
Linux sandbox. The remote tmux launcher creates fresh conversations and has
no fork argument path. Codex uses its own adapter and fork arguments.

The launch snapshot contains every direct `*.jsonl` entry under
`PROJECTS_DIR / encodeProjectPath(spawnCwd)`, excluding nested subagents.
When the tab's own transcript appears, even before it contains a turn,
`detectSessionTransitions` records that id as resolved and ends that scan for
the tab without emitting a re-key event.

If the requested transcript is still absent, detection holds every alternative
candidate for 10 seconds from the PTY's existing `_openedAt` timestamp and schedules
a recheck. The requested file always wins if present when detection runs. Sessions
without a launch timestamp retain the legacy immediate fallback.

If Claude writes a different id, detection considers files absent from the
launch snapshot. Header reads use 64 KiB blocks and stop at the first substantive
user/assistant turn. The budget is 8 MiB only while this tab awaits its fork id;
ordinary detection retains 512 KiB. Snapshot records and `api-request*` records
do not supply identity signals. JSON is parsed per line; an incomplete trailing
line cannot erase earlier signals. Metadata-only files remain eligible under the
existing freshness rules. Header caches include file size, mtime and read budget,
so a pending fork can reread a header previously examined under the smaller budget.

The copied-turn fallback requires a nonempty UUID, the same type and the same
complete message. It first checks the source's first substantive turn within an
8 MiB header. Otherwise, one asynchronous source scan per pending tab reads
backward from a snapshot of EOF in 512 KiB chunks, reconstructing lines across
chunk boundaries. Only lines containing the target UUID or `compact_boundary`
reach JSON.parse; the full turn or boundary fields still decide the match.
It stops at the matching turn, the first `compact_boundary` encountered going
backward, EOF, 64 MiB or 250 ms of accumulated CPU work. Each chunk measures
`process.cpuUsage` around its synchronous processing, excluding asynchronous
reads and yields. Reads use `fs.promises`; the scan yields between chunks.
The smaller chunks aim to keep ordinary synchronous slices below 50 ms, but a
single reconstructed line or JSON parse is not preempted. Rejected completion
handlers release the pending tab's scan-busy flag.

Pending scans keep candidates out of `knownJsonlFiles`. A byte/time cap or short
read keeps the candidate eligible for one retry at least a second later, starting
again from the source's then-current EOF. A second capped attempt is terminal;
EOF/boundary misses and read failures are terminal immediately. Completion only
schedules detection if the same tab still awaits the same source. Detection then
rechecks the requested id and occupied targets before publishing a match.

A candidate's first turn beyond its 8 MiB header, or a source turn outside the
first-turn header and bounded backward search, can remain unmatched. Matching
text alone is insufficient. Source and tab ids are excluded from copied-turn candidates. Existing `forkedFrom`, original
session-id and snapshot-owner signals remain available after the grace period.

A candidate already keyed in `activeSessions`, including an exited entry, is
skipped without entering that tab's known-file set. Fork publication is synchronous
following that check; asynchronous metadata completion has its own target-live
check. Two fallback matches cannot overwrite an occupied tab. After the grace
period, identical copied history
still cannot identify which unclaimed fork belongs to which PTY, including a
foreign plain-terminal fork or `/branch`; fallback assigns files in directory order.

A fallback match uses `rekeySession` and emits
`session-forked(tempId, newId, 'fork')`. Resolution disables the copied-turn
and snapshot-owner launch fallback. It does not forbid every subsequent
re-key: the existing explicit lineage, /clear and continuation paths remain
available. Copied titles are not renamed by detection.
