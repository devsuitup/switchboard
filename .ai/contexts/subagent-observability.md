# Context: subagent-observability

**Purpose**: Surface Claude's subagent runs (child tasks spawned via the `Agent` tool) in the Switchboard sidebar with parent→child grouping, live status badges, and a read-only transcript viewer. Avoid the original mistake of treating subagents as resumable sessions — they're ephemeral and re-resuming corrupts their context.

This is the **#1 fork-specific feature** (upstream PR #47 still pending). It pervades many files rather than living in a single module.

## Key files (by layer)

### Indexing (main → DB)

| File | Role |
|---|---|
| `session-cache.js` | Calls `enumerateSessionFiles(folderPath)` (`read-session-file.js`), which walks root, ordinary/legacy subagent and workflow agent transcripts. Sets `subagentType` from JSONL metadata. |
| `db.js` (read side of `session-index-store.js`) | `session_cache` row has `parentSessionId`, `agentId`, `subagentType`, `workflowRunId` columns. `getCachedByParent(parentSessionId)` (`session-index-store.js`) returns all children. Writes go through the writer worker (`session-index-writer.js`, `workers/session-index-writer.js`; see [session-index-writer.md](session-index-writer.md)), not the reader. |
| `read-session-file.js` | `readSessionDisplayHeader()` extracts `agentId` + `isSidechain` flags from the first 256 KB. |
| `subagent-attribution.js` | `classifyTranscriptPath`, `agentIdFromBasename`, `subagentParentFromParts`, `isWorkflowRunId`: which project-relative path is a root, ordinary/legacy subagent or workflow agent transcript (see "Workflow agent transcripts (#875)"). |
| `workers/task-records.js` | Worker that owns the task registry (`createTaskRegistry`, created inside the worker) and reads task records and parent head turns from transcripts into it (see "CLI task lifecycle and shared registry (issue #624)"). |
| `task-records-client.js` | Main-side client of that worker: keeps the per-parent snapshots the worker posts (capped), answers `hasRecord`/`snapshots`, and relays re-keys. Main holds no registry of its own. |

### Lifecycle (main)

| File | Role |
|---|---|
| `session-transitions.js` | Detects spawn/completion of local subagents (settle tick, stability ladder, late re-announce) and emits `subagent-spawned` / `subagent-completed` to the renderer. See "Not resurrecting finished subagents" and "The liveness signal needs a clock of its own". |

### Fork tab identity (CLI 2.1.302, #1350)

A row's Fork action starts a temporary PTY with `forkFrom` set to the
source id. CLI 2.1.302 copies the conversation into a new transcript, rewrites
its `sessionId` fields to the new id, and need not write `forkedFrom`.
A `custom-title` entry may precede the first turn.

`readNewSessionSignals` retains the first substantive user/assistant turn.
While the PTY still awaits its fork id, `detectSessionTransitions` compares
that turn with the source transcript in the same project folder: a nonempty
UUID, the turn type, and the complete message must agree. Identical prompt text
with a different UUID is insufficient. The candidate must also be absent from
the pre-spawn file snapshot and differ from the source and temporary ids. The
existing 512 KiB header limit and size/mtime cache still apply; metadata-only
writes remain eligible for a later watcher event. Existing `forkedFrom`,
original-session-id and snapshot-owner signals retain their behavior.

Creation time alone cannot distinguish a concurrent unrelated session, and
copied message timestamps predate the spawn. Searching for the source's last
UUID would require reading beyond the bounded header and can race a source
that keeps growing. The leading UUID and message establish copied history
without either dependency. They do not distinguish two simultaneous forks
with the same copied history; process ownership for that ambiguity is a
separate concern.

A match uses the existing `rekeySession` path and sends
`session-forked(tempId, newId, 'fork')` to the renderer. Once resolved,
this new copied-turn signal is disabled for that PTY. This change does not
rename or mark the copied title.

The launch snapshot in `main.js` enumerates all direct `*.jsonl` entries
under `PROJECTS_DIR / encodeProjectPath(spawnCwd)`; nested subagents are
intentionally excluded. The populated-folder regression executes the shipped
launch handler and verifies all 25 root transcripts before detecting the new
fork. No one-file truncation was reproduced. A reported `knownFiles=1`
must be compared with that exact root and cwd-derived folder, not a grouped
sidebar project or another configuration root.

Absence of a `[detect]` line is not proof the detector was not called:
directory-read failure returns before logging, and zero new files skips the
candidate loop. Folder mismatch uses `[fork-detect]` instead. Before this
fix a complete 2.1.302 candidate was rejected and then added to known files,
so subsequent calls with no other new files were silent. Whether the
installed report also involved a different root/folder or missing watcher
events has not been established; no live user session files were inspected.

### IPC bridge (main ↔ renderer)

| IPC | What it does |
|---|---|
| `read-subagent-jsonl(parentSessionId, agentId)` | Returns parsed JSONL entries for the transcript view |
| `list-subagents(parentSessionId)` | Returns all subagent rows for a parent. Its only consumer is the transcript viewer's Agent-block expansion (`public/jsonl-viewer.js`); sidebar nesting is built from the projects payload (`buildSubagentIndex` in `public/sidebar.js`), not from this IPC |
| `start-subagent-watch(parentSessionId, agentId)` | Begin tailing the subagent's JSONL; emits `subagent-watch-event` per change |
| `stop-subagent-watch(watchId)` | Tear down the watch |
| Events (main → renderer): `subagent-watch-event` (from the `start-subagent-watch` handler in `main.js`); `subagent-spawned`, `subagent-completed` (from `session-transitions.js`, not `main.js` handlers) | Live status changes |

### UI

| File | Role |
|---|---|
| `public/sidebar.js` | Renders the "Orphan subagents" collapsible group; nests subagents under their parent in worktree/session groups; click handler routes subagent items to the transcript view. |
| `public/jsonl-viewer.js` | `showSubagentTranscript(session)` — read-only render of the subagent's JSONL with `mergeLocalCommandEntries` + `renderJsonlEntry` + a "Resume in terminal anyway" escape banner. |
| `public/task-registry.js` | `createTaskRegistry`: the shared per-parent child registry that sidebar and grid project (#624/#627). |
| `public/subagent-timing.js` | `SUBAGENT_LIVE_TTL_MS`, the one TTL shared by renderer and main (see "One TTL, one definition"). |

## Public surface (for code that wants to integrate)

- From renderer code: `window.api.readSubagentJsonl`, `window.api.listSubagents`, `window.api.startSubagentWatch`, `window.api.stopSubagentWatch`, listeners `window.api.onSubagentSpawned/Completed/WatchEvent`
- From renderer JS: `showSubagentTranscript(session)` (cross-file global, declared in `eslint.config.js` rendererCrossFileGlobals)
- From sidebar UI: subagent rows built by `buildSubagentItem` (`public/sidebar.js`) carry `dataset.subagent = '1'` and `dataset.sessionId`; there is no `dataset.parentId` — the parent is read from the cached row's `session.parentSessionId`

## Invariants

- **A subagent click MUST NOT spawn `claude --resume`.** The opener routing in `sidebar.js` checks `item.dataset.subagent && session.parentSessionId` and dispatches to `showSubagentTranscript` instead of `openSession`. **If you add a new sidebar opener path, replicate this discriminator.**
- **`subagentType` is the canonical "is-subagent" signal**: non-null/non-empty string. The agent type itself (e.g. `'frontend-implementer'`, `'researcher'`) is human-meaningful but the *presence* of the value is what matters for routing.
- **Subagent JSONLs belong beneath their parent**, including `<parent>/subagents/agent-<id>.jsonl`, legacy `<parent>/agent-<id>.jsonl`, and `<parent>/subagents/workflows/<run>/agent-<id>.jsonl`. Use `enumerateSessionFiles()` to discover them and `resolveJsonlPath()` with the cached row to reopen them.
- **Watchers are scoped per `(parentSessionId, agentId)`**: don't share a watcher across subagents — `start-subagent-watch` returns a `watchId` that's unique per call.
- **Watch cleanup is mandatory** when the transcript view is closed. `drainViewerWatches()` (in `jsonl-viewer.js`) walks `activeViewerWatches` and calls `stopSubagentWatch` for each. Forgetting this leaks `fs.watch` handles.

## Non-obvious behaviors

- **The parent JSONL doesn't contain the subagent's text** — it records the `Agent` tool use and its result. The actual conversation lives in the child JSONL, which the viewer reads on its own through `read-subagent-jsonl`; `mergeLocalCommandEntries` only folds local-command / bash-input entries inside that transcript.
- **Orphan subagents** (no findable parent in cache) are surfaced in a dedicated `.sidebar-orphan-subagents` group in the sidebar, **collapsed by default**. State is persisted per-project in `localStorage['orphanExpanded:' + projectStateKey(project)]` — the path for a local project, `folderId(projectPath, remoteAlias)` for a remote one.
- **Subagent status badges**: originally (PR #48) derived from the most recent JSONL line — `isSidechain: true` meant active, completion was inferred from mtime stability. Since #624/#627 the shared task registry decides, and the parent row shows a running count instead of per-child badges (see below).
- **The "Resume in terminal anyway" button** in the transcript view bypasses the routing and calls the original `openSession` opener. This is intentional — for the rare debugging case where a user genuinely wants to re-enter the subagent's session.

## Workflow agent transcripts (#875)

`classifyTranscriptPath` in `subagent-attribution.js` classifies project-relative root, ordinary/legacy
subagent and workflow agent paths. Workflow transcripts live at
`<parent>/subagents/workflows/<wf_runId>/agent-<agentId>.jsonl`; run ids must
match `/^wf_[a-z0-9-]{6,}$/`. Run journals, sidecars and unrecognized nesting
are ignored. The cold enumerator and local/remote targeted scans share this
classification, as does live attribution through `subagent-attribution.js`.
The enumerator and targeted readers lstat every segment from the parent
directory through `subagents`, `workflows` and the run directory. A symlink
or Windows junction at any segment excludes the workflow path. Cold discovery
also lstats the parent and `subagents` directory before enumerating ordinary
agents, so a junctioned `<fork>/subagents` does not duplicate those agents
under the fork. They do not
deduplicate by realpath.

A workflow resumed in a fork writes through a junction into the original
parent's run directory. Its agents are therefore listed under the original
parent; the fork gets no transition-based busy signal. This change covers
canonical workflow discovery, grouping and original-parent transitions; it
does not attribute a resumed workflow's activity to the fork.

The cache identity remains `sub:<parent>:<agentId>`. The nullable
`workflowRunId` column is reconciled additively without clearing the cache or
its initial-scan marker. Full and header reads carry it; `resolveJsonlPath`
uses it for cached refresh matching, transcript viewing, Changes sidecars and
task snapshot hydration. Transition discovery lists canonical workflow run
directories on every call and compares the sorted relative transcript paths
with its previous snapshot. Directory mtimes alone cannot prove that a run's
membership is unchanged: rapid writes can share a timestamp, and restoring a
timestamp can hide arrivals or deletions (#1080). A new agent inside an
existing run is therefore visible even when all directory mtimes stay equal.
The ordinary `subagents` listing retains its mtime cache; settled transcript
files still skip per-file stats. This trades one directory read per workflow
run per detection for reliable membership discovery, without reading transcript
contents unless the existing transition logic needs them.
Only classified agent transcripts enter that cached list, so a remaining
journal cannot prevent collection of a deleted agent. Missing run directories
still participate in targeted deletion detection.

Local reconciliation runs at startup and on projects requests, throttled to
five seconds. It stats each root `agent-*` candidate once; only a missing
root JSONL forces a full folder refresh despite fresh index metadata. A real
legacy root file is preserved and does not cause repeated refreshes; deleting
the ghost row clears the repair condition. Remote indexed folders receive
subset scans: processing a workflow transcript's upsert or deletion also
removes an old root `agent-<id>` row if its root JSONL is absent from the mirror,
while preserving real root files even outside the subset. The existing cache
effects apply deletions and canonical workflow children through the writer
worker; the reader does not write SQLite directly.

Remote indexing also checks each mirrored folder once per host session for
parentless `agent-*` rows whose root JSONL is absent. Such a folder gets one
full scan even when no files changed, overriding any pending subset. Successful
repairs are remembered in memory; failed scans remain eligible for retry.
Removed folders/hosts and indexer stop clear the corresponding check state.
Real root agent files do not trigger a repair.

`buildProjectsFromCache` projects `workflowRunId` and `workflowName`, reading
`<parent>/workflows/<run>.json` with a worker-lifetime cache keyed by file path,
mtimeMs and size, reused across both views and subsequent queries (including
cache reinitialization). Missing, malformed or
empty titles fall back to the run id. Remote mirrors without run snapshots
use that same fallback. Snapshot JSON watcher events queue a debounced projects
notification without a transcript refresh or widening pending targeted scans.
The watch callback only queues snapshot paths; the serialized debounced flush
reads and parses each snapshot asynchronously. Partial JSON and read errors
other than ENOENT preserve the previous observed title and do not notify.
ENOENT retains the run-id fallback as the baseline and notifies if the previous
title differs or no baseline exists, including after folder-scope pruning in the
same flush; repeated deletion events remain quiet. The run-id baseline is only
retained while the project folder exists; a simultaneous folder deletion and
snapshot ENOENT cannot recreate a pruned entry (#914). The watcher compares
titles observed in successful snapshot reads, so later status-only
changes with the same title do not notify. The first event notifies because
the watcher has no title baseline yet, provided the snapshot is readable JSON.
Full folder refreshes and dropped folders discard that folder's title baselines
before snapshot reads, preserving a title read in the same flush for later
status-only events.
The title is read when building projects.
The sidebar nests one block per parent/run under the
existing subagent container (and groups orphan workflows in the orphan bucket).
It reuses the existing caret, child container, preview cap and
`expandedSubagents`/`expandedSubagentRest` persistence with a workflow-scoped
key. Ordinary children retain their own preview; each workflow has its own.
Titles are escaped. The #543 skip guard already compares the projected
payload, including the new run id and title; its logic is unchanged.

`test/workflow-subagents-875.test.js` exercises disposable on-disk layouts,
full and targeted local/remote scans, journal exclusion, linked runs,
targeted deletion, cached header reads, additive SQLite reconciliation,
parent attribution, Changes sidecars and shipped sidebar code under jsdom.

## Running subagent count (#627)

### Descriptor-backed local owners (#552)

`session-transitions.js` keeps one observation state per live descriptor session
id when no owned Claude PTY already supplies it. Attach clients do not count as
owned workers. The descriptor reader's existing liveness and process-identity
checks select these owners; `encodeProjectPath(descriptor.cwd)` selects their
transcript folder. Startup and descriptor status notifications reconcile this
map. Project-folder invalidations reuse `detectSubagentTransitions`, and its
existing five-second settle timer also visits descriptor-backed states. There
is no descriptor read or process-table refresh from that timer: it only visits
the observation states already reconciled by startup, status notifications and
project-folder invalidations. Refresh contains descriptor-reader failures for all
callers, including startup and status notifications; an unavailable reader leaves
the previous observations intact. Each descriptor scan and hydration has its own
error guard and warning, so a failed scan cannot skip later descriptors or pruning.
Owned PTY fork and /clear detection still runs after a reader failure.
Idle descriptor callbacks skip attach clients, so they cannot build a second
subagent observation state alongside the descriptor owner. There
are no additional filesystem watches or polling intervals. Removed descriptors
and sessions that acquire an owned PTY release their observation state. The CLI
status cache and default sidebar descriptors retain last-writer semantics,
including for "Resume anyway". Observation alone requests all live, known,
non-stale writers and chooses the earliest `startedAt` (missing times last, PID
as tie-breaker), independently of directory order. The chosen writer determines
the transcript folder. Observation retains its identity while that folder stays
the same and the previous and current sets of PID/start identities overlap. Thus
busy/idle flips, adding a competitor, or losing the oldest process while another
remains do not replay tasks, reset child state or emit a completion. Each refresh
updates that set, so a chain of overlapping owners also remains continuous.
A folder change, a completely disjoint owner set, or disappearance followed by
reappearance bootstraps a new observation. Missing descriptors release observation
without claiming process death or completing recorded tasks.
Folder invalidations reconcile again after the owned-session loop only when that
pass published a re-key, before scanning descriptor states,
so a fork or /clear that acquires a descriptor's session id drops the duplicate
observation in the pass that performs the re-key. A descriptor observed in earlier
passes, before the fork or /clear could be parsed, may already have announced a
child. Owned bootstrap is silent; subsequent growth during its fresh-file recheck
can re-announce the child through `subagent-spawn-late`, which the renderer treats
as idempotent. If the child stops growing after descriptor observation is dropped,
that observation emits no `subagent-completed`; its last announcement expires
through the renderer's 60 s TTL. A descriptor whose scan throws is dropped from
observation. Its identity and failure time impose a 30 s backoff before another
refresh may retry; warnings occur once per identity while it remains observed,
even if several retries fail. A replacement identity retries immediately, and
disappearance releases the failure state. This adds no retry timer.

Descriptor bootstrap stays silent but gives every child file a `STABLE_MS` (30 s)
recheck window, even when its mtime is older than 60 s. These workers can predate
Switchboard and remain alive during silent tool calls. Growth within that window
rehabilitates the child through the existing settle tick without a folder event.
An unchanged file settles at the end of the window; this is bounded inference,
not proof that an arbitrarily long silent external worker has finished. Owned
PTY bootstrap retains its existing fresh-file-only recheck policy. Once a CLI task
record is available, the entry's `_cliTask` flag excludes it from the settle loop;
the task registry supplies its status without further inferred file activity.

Main-side descriptor reconciliation excludes projects explicitly listed in local
`global.hiddenProjects` (#987 item 3), before observation or task replay. It reuses
the existing project-path normalizer, including Windows separator and short-path
handling, and builds the hidden set once per refresh. It does not call
`isProjectSettingsArchived`: the schedule guard resolves a worktree's parent after
`realpath`, the sidebar rule takes it from the raw path. A remote hidden entry cannot
hide a local project. A hidden repository's `.claude/worktrees/<name>` groups are
excluded too, using the sidebar's worktree parent rule; `hiddenRepository` removes
those rows. Other independently visible worktree layouts remain eligible. The parent
path is normalized separately so missing child paths cannot change the parent's
Windows spelling. Hiding an observed project releases its state on the next
descriptor refresh, and unhiding allows fresh observation.

Archive-only filtering is deferred. `get-projects` supplies both default and
archived snapshots, and renderer `showArchived` and search state choose which one
is displayed. Main has no cheap, authoritative set of currently visible archived
folders. Filtering on archive settings alone would suppress owners whose rows are
currently shown by the archive toggle or search.

First observation replays the parent transcript and the discovered child metadata
through the existing task worker, including children not indexed yet. Subsequent
transcript writes use the existing project watcher/local-transcript tracker. This
closes the gap where initial task snapshots ran before a background descriptor
appeared, or before its children entered the cache. Numeric counts still require
recorded CLI agent tasks; file activity alone remains inferred activity. Sidebar
and grid projections remain unchanged and keyed by conversation session id, never
the daemon job id or attach client's PTY. Tests: `descriptor-subagents-552.test.js`.

The parent row shows plain secondary text beneath its title: `1 subagent
running` or `N subagents running`, with the same pluralized `aria-label`.
The count is outside the child container, so expanding, collapsing, filtering,
or capping that list cannot hide or reduce it. No text is created for zero or
unknown activity. Inferred file/IPC activity can still drive the conversation's
single status glyph, but does not supply a numeric count.

`taskRegistry.runningAgentCount(rowSessionIds(session))` counts distinct active
`agent` identities with a `cli-task` contribution. It resolves continuation
redirects and deduplicates task ids across merged members and source adapters.
Bash/shell, Monitor, cron, unresolved fan totals and rendered child metadata
never increase it. A launch can therefore appear before any child transcript
is indexed, and primary tasks remain counted through silent tools. Terminal
records remove the task once, including replayed completions.

`buildSessionItem` uses `updateSessionSubagentCount` on initial paint;
`reflectSubagentRunningState` refreshes the same element on snapshots and
source changes, locating the merged row from any member id. Child `.running`
and caret `has-running-child` were removed with their green liveness dots;
activity remains in the registry. Host reachability dots retain their styling.
Grid cards use the same count under their header, replacing the coloured
subagent pills. `updateGridSubagentPills` retains its callback name and updates
cards whose row contains the changed member or its continuation alias. It
resolves merged members from `sessionItemEl(cardKey)` and its
`data-merged-member-ids`, then `localMergedMemberRows`, before the card's own
session record. This covers cards opened under the head member by startup
restore, whose stored `mergedMemberIds` can be empty. The TTL tick refreshes
all cards in one pass.

Remote mirrors never supply a numeric count: `refreshRemoteHeadTurns` in
`main.js` reads them with `turnOnly: true`, so only head-turn state reaches the
renderer from those transcripts.

`test/dom-subagent-running-count-627.test.js` exercises shipped sidebar and
grid functions with snapshots and actual registry ingestion: count before
metadata, non-agent exclusion, completion/replay, zero/unknown/fallback,
adapter overlap, ten-minute silence, collapsed/expanded/capped/filtered lists,
merged members and redirects, accessibility, and removal of green subagent
dots while retaining host reachability. Existing lifecycle, TTL and IPC tests
retain their state checks and assert the new presentation.

## Registry-backed child state (originally PR #130, fixes #129)

- **Why `activePtyIds` can't work for subagents**: a subagent runs inside its
  parent's process and never owns a PTY, so `activePtyIds.has(sessionId)` is
  structurally always false for it. The real liveness signal is the
  `subagent-spawned` / `subagent-completed` IPC pair emitted by
  `session-transitions.js:detectSubagentTransitions()` (also consumed by
  `jsonl-viewer.js`). The grid only projects the canonical registry.
- **State**: `activeSubagentsByParent` in `public/sidebar.js`, which is
  `window.taskRegistry?.agentView` (the shared registry's agent view; a plain
  `Map` only when no registry is loaded) —
  `parentSessionId → Map<agentId, Map<source, lastSeenAt(ms)>>` of live source contributions
  subagents. Registry activity survives a full sidebar rebuild and selects
  active children for the capped preview. `reflectSubagentRunningState`
  refreshes the parent's count and status glyph; child rows and carets carry
  no liveness class.
- **Why a TTL** (`SUBAGENT_LIVE_TTL_MS` = 60s, owned by the sidebar — see
  "One TTL, one definition" below):
  `detectSubagentTransitions()` only polls subagents of `!exited` sessions —
  if the parent's PTY dies before a subagent goes 30s quiet, the matching
  `subagent-completed` never fires and the entry would be stuck forever.
  `pruneStaleSubagents()` runs at the top of every `renderProjects()`, and
  since #624 also from a one-shot timer armed at the oldest fallback deadline
  (see "The renderer safety nets had no clock either") — never a polling
  interval (ADR 0002: no added steady-state cost).
- **Collapsed parents**: the numeric count lives in the parent's `.session-info`,
  outside `childrenContainer`. The former child and caret green dots were
  removed in #627.
- **The `updateRunningIndicators` guard** (`public/app.js`): the periodic PTY
  poll skips `dataset.subagent` items because they never own a PTY and must
  not acquire a top-level session's liveness projection.
- **`subagentDomId()`** mirrors `subagentSessionId()` in
  `read-session-file.js` — that file is main-process and not `require()`-able
  from the renderer (sidebar.js loads as a plain script), hence the local copy.
- **Grid view shares the registry** and reads its authoritative count and
  selected-head activity snapshot. Its IPC lifecycle listeners,
  `pruneStaleGridSubagents`, `scheduleGridSubagentTtlTick` and
  `runGridSubagentTtlTick` were removed in #629. Creating or repainting a card
  cannot change task state. Sidebar fallback expiration remains the sole TTL
  owner; recorded primary tasks survive silence.
  `test/dom-grid-sidebar-prune-collision.test.js` pins that ownership and checks
  that loading the grid does not shadow the sidebar prune function.

## Child registry activity, for every source (issue #285)

`activeSubagentsByParent` (above) used to be fed only by the local
`subagent-spawned`/`subagent-completed` IPC pair, so a remote or
local-transcript subagent activity was missing from it, even though both
sources' `kind:'subagent'` payload already
carries `agentId` (`remote-activity.js`, `local-transcript-activity.js`).
`noteSubagentActivity(parentSessionId, agentId)` (`public/sidebar.js`) is now
the single write path into that map: the local IPC handler, `onRemoteActivityEvent`'s
subagent branch (`remote-activity-ui.js`) and `onLocalTranscriptSubagentActivity`
(`local-transcript-adapter.js`) all call it, so all three share the same 60s
TTL/decay convention `isSubagentActive`/`pruneStaleSubagents` already
implement — no second, independently-tuned decay was added.

A suspected second cause (`reflectSubagentRunningState`'s DOM lookup,
`subagentDomId(parent, agentId)` vs. the row's own id) turned out not to
reproduce: every subagent row's `sessionId` is built by
`subagentSessionId(parent, agentId)` = `'sub:'+parent+':'+agentId`
(`read-session-file.js`), for local, remote-mirrored and legacy-layout rows
alike, so `'si-' + session.sessionId` and `subagentDomId(parent, agentId)`
are byte-identical by construction. `test/dom-sidebar-subagent-running.test.js`
already pinned this for the local IPC path with no rebuild; the actual gap
was purely the missing feed, not the lookup. Since #627 the child liveness
classes are gone; these tests verify registry activity and the parent's
projection instead.

Parent icon repaint now uses the shared `paintSessionIcon` projection. That
projection chooses the owning local PTY, remote SSH or local transcript adapter
and incorporates the shared task registry. `reflectSubagentRunningState` calls
it for every parent; the former local-PTY guard is no longer used. Attached
remote rows keep their local PTY ownership and external rows keep their own
adapter state through the projection.

## CLI task lifecycle and shared registry (issue #624)

`public/task-registry.js` supplies the keyed task model used by the task-record
worker and its renderer snapshot. Sidebar child rows, adapter projection and
grid count read that renderer registry; the grid no longer owns another map or
TTL timer. Its agent view is a derived compatibility view, not another store.
Validated child `.meta.json` toolUseId links a synchronous call to its concrete
agent before the result; this avoids duplicate provisional/concrete identities.
Snapshots retain terminal ids so delayed transcript growth and IPC heartbeats
cannot revive completed tasks. A later assistant SendMessage tool-use addressed
to a known agent explicitly reopens it until its next terminal notification.
Overlapping SendMessages share a reopen group until all their results arrive.
The agent rolls back only if every result has is_error=true; any successful
send keeps it running. A terminal notification clears that group, so a failed
older send cannot undo a newer reopen. Sends to already running agents do not
acquire rollback ownership.
The snapshot carries separate agent entries and
a background-work boolean, including validated in-flight Bash, Monitor and
cron evidence; those tasks do not increase the subagent count.

A local transcript opens a `bash` task only for a successful user result with
exactly one tool-result block and a `backgroundTaskId` matching
`/^[a-z][a-z0-9]+$/`, without `agentId`, paired with any `Bash` tool-use when
its input has `run_in_background: true`, its result has
`backgroundedByUser === true` (Ctrl+B), or its result has a finite numeric
`timedOutAfterMs` (automatic backgrounding after timeout) (#791).
A result with `backgroundEndsWithFinalResponse === true` is refused because
no completion notification can follow. Bash tool-use ids are remembered in
the call table without consuming the shared pending queue. Results read before
their tool-use are held in a separate shell-result map capped at the smaller of
256 and maxEntries, including results whose calls were evicted. This map is
merged and bounded on rekey, cleared on owner death, and never consumes Agent
pending capacity. Deferred replay chooses the map by tool name; paired results that fail
admission are consumed rather than left pending. Processed Bash launch records
are removed or replaced by shell correlations. Plain foreground Bash traffic
opens nothing, publishes no revision and consumes no shared deduplication slot.
Entries admitted only for Bash and shell stops use a separate deduplication set,
bounded by maxEntries, merged and bounded on rekey, and cleared on owner death.
The agent deduplication set admits exactly the entries admitted on main, including
agent task notifications; a notification whose task, tool-use id or result
belongs to a known Bash shell uses the shell deduplication set instead (#800). Deferred Bash results leave their deduplication set before replay.
Background Bash results use their tool-use id as the shell replay key, leaving
Agent entry keys unchanged. A replayed Bash call is skipped while its result
key is retained, unless a deferred shell result still needs that call.
Monitor results use `taskId`, not `backgroundTaskId`, and do
not open a Bash task.
A matching terminal notification (including queued attachments and aggregate
stops), a successful TaskStop/KillShell result targeting it, owner death or
terminal job evidence ends it. The descriptor's process start time travels
through main, client and worker; a newer owner ends older transcript Bash tasks
and prevents their replay using the tool-use time, even when the result is newer.
Early terminal notifications are retained by tool-use id in the bounded pending
queue, or, for a known Bash shell's tool-use id or a shell-shaped task id, in a
separate queue capped at the smaller of 256 and maxEntries (#800). Known tasks consume their task-id notifications directly.
The separate queue cannot evict deferred launch results or Agent tool-use-id completions;
it is merged and bounded on rekey, cleared on owner death, and consumed when the
shell opens at its tool-use time. Completion
correlations are released when their shell becomes terminal, including early
completion and rekey merges; late notifications for a known terminal shell
are consumed without creating a pending entry. Bash launch, shell and stop calls
have their own table, bounded oldest first on insertion and rekey. Stop
correlations are released on success and error. A tool-id notification
whose correlation was evicted can still end a known Bash task by task id; agents
continue to require their tool correlation. Agent and
SendMessage calls retain main's unbounded correlation semantics. Ending an
agent does not scan call correlations; ending a Bash scans only the bounded
shell-call table. Terminal task records retain their existing replay semantics.
Rekeying carries the latest owner start time to preserve that replay guard.
Ctrl+B and timeout admission publish a newer revision so a renderer that has
already applied the previous snapshot receives the background state.
These tasks supply background work, never an agent
count or the violet working spinner. If no end reaches the transcript while
the owner remains alive, the static background glyph persists until the owner
exits or is replaced. Rekeying with the same owner (for example /clear) does
not supply end evidence; no TTL guesses that the command finished.

An assistant `Agent` tool-use opens a provisional task. A correlated structured
`async_launched` result replaces its provisional id with `agentId` and does not
end it. A synchronous Agent ends on its matching result. An anchored user
`<task-notification>` envelope requires origin.kind=task-notification. The CLI
also records the envelope as an `attachment` with type `queued_command` and
string `prompt`; its attachment origin must be absent (older CLIs) or have
kind `task-notification`. Both forms use the same strict anchored parser, exactly
one task-id, a recognized terminal status (completed, failed, stopped or killed)
and a matching task output filename when present. A stopped notification may
omit the output filename. With a tool-use-id it must correlate with the launch;
without one it must identify a known agent or Bash task. Aggregate stopped
envelopes without tool-use-id or output-file end every listed known agent or
Bash task; unknown ids and other task kinds are ignored. The canary verifies extraction of every aggregate id.
Monitor event envelopes without a terminal status are ignored.
Assistant text, tool output, quoted XML, partial envelopes, unrelated
ids and unknown terminal statuses do not complete tasks. The records are an
undocumented CLI interface, not cryptographic authentication of user content.

`task-records-client.js` sends coalesced transcript invalidations to
`workers/task-records.js`. `task-transcript-reader.js` reads bounded asynchronous
chunks, retains incomplete JSONL and UTF-8, deduplicates replay and resets the
cursor on replacement/truncation. A same-size mtime update retains the cursor
when its 128-byte boundary still matches; the validated mtime is saved.
Replacement is recognised by BigInt device/inode/birth-time identity and a
nanosecond mtime, for the NTFS reasons given in session-state.md (#648, #650).
Parsing and historical replay stay off the
Electron main thread. Verified top-level watcher events enqueue these reads
even when a PTY owns the session. Renderer bootstrap seeds indexed parent
transcripts and cached child metadata for positively live local owners off main,
recovering old explicitly open tasks without a fresh write. Historical owners
and remote mirrors are excluded from that bootstrap. Remote activity continues
as fallback evidence in the same renderer registry; there is no remote primary
lifecycle feed in this change. Continuation files receive their own cursor;
explicit continued-in records rekey the task/tool correlation and subsequent
old-id completions route to the current identity. Ordinary /clear and fork
re-keys move tasks without redirecting future notes or owner death from the old
id. Redirects, pending results/notifications and seen record ids drop their
oldest entries beyond 2048; pending and seen are also cleared on owner death.
The client caps its continuation redirects at the same bound.

Snapshot application emits one change after all tasks and owner fields have
been applied, including snapshots containing many terminal tasks. Ending an
already terminal task at the same or an earlier timestamp is a no-op. Each
renderer change reflects the parent once, updating its count, busy-agents
tint, status icon and local PTY agents-busy flag together; grid and Agents
projections still refresh from that change. Child rows have no liveness
classes to update individually. Repeated activity notes refresh source TTLs
without a revision unless a source or subagent type changes. Job polling
retains its freshness watermark but emits only when the projected registry
changes. The Agents sidebar comparison already skips identical evidence;
new metadata timestamps still refresh its job-update tooltip. Terminal owner
cutoffs remain authoritative and are still propagated when advanced.
`test/task-registry-storm-667.test.js` covers these notification shapes,
worker-to-renderer completion, parent projection and polling idempotence.

`src/main/bg-agents/bg-agents-roster.js` normalizes task evidence through `task-records.js`, retaining
the roster's existing short-job-id to session-UUID mapping. Valid job fan entries
and in-flight evidence feed the same worker; missing/invalid evidence preserves
unresolved tasks. A validated terminal job state or owned PTY exit ends its
tasks. Confirmed cached descriptor PID death also feeds the worker; death
callbacks run after the descriptor batch so a live replacement owner wins.
Status updates send ownerAlive only when the observed PID/descriptor-start-time
identity changes or reappears. Repeated live observations leave registry
revisions unchanged. Positive resumed-owner evidence re-enables new fallback
ids while retaining
terminal tombstones. Attach transport loss is not owner death. Missing
descriptors and unavailable files do not prove death. Worker failure preserves
the last snapshots and settles subsequent reads as unavailable, rather than
publishing an authoritative empty task set; restarting the app restores the
worker feed.

The 30s/120s/300s main-process stability ladder and 60s renderer expiry apply
only to fallback evidence. `cli-task` contributions have no silence deadline,
and a primary record suppresses the file-stability verdict. Source releases
remain independent, preserving #623 detach/cleanup behavior. An explicit
primary completion clears overlapping fallback contributions immediately.

`test/fixtures/cli-tasks-2.1.296.json` sanitizes observed launch, notification and
job and child toolUseId formats. Its synchronous result is explicitly a contract fixture, because
no live synchronous sample was found. Mandatory format tests exercise changed
consumed fields; live job and notification canaries sample read-only CLI files.
The notification
canary selects the newest 200 transcripts across all project folders and scans
the entire selected sample, including both no-tool-id terminal variants and
ignoring monitor events and ambiguous aggregate stops; it never launches the
CLI. Notification tool ids are opaque correlation strings, including Monitor
inner ids, rather than restricted to an Agent toolu prefix. Canaries
explicitly skip when no suitable sample exists. A skip is not validation.
`test/task-lifecycle.test.js` tests replay, worker delivery, source overlap,
out-of-order records, jobs, rotation and owner death; renderer and settle-tick
regressions cover ten-minute silence and immediate completion. No Electron
instance or CLI session is launched by these suites.

## Attribution across sources (issue #247)

Since #621, the local tracker verifies each child transcript's identity,
size and write mtime before attribution can emit activity. Initial old files
and unchanged read notifications stay quiet. A nonempty first sighting whose
write mtime is at or after tracker creation minus the 2 s clock/filesystem
resolution allowance supplies activity, including a new child's first write.
Later growth or advancing write mtime must pass asynchronous handle/path
metadata verification, without a content read. Monotonic writes racing the
check retain the baseline and pending delivery and request a dirty retry.
Replacement, truncation and open/stat failures invalidate activity without
a spawn or completion. Since #622, each `record()` performs at most two
verification attempts. If the file is still dirty, one deferred recheck per
file runs through the injected scheduler after `DIRTY_RECHECK_DELAY_MS`
(25 ms). A notification arriving first replaces that scheduled check.
Continuous appends yield between calls; a settled burst is checked even
without a later notification. Trailing delivery waits for dirty verification
to settle, so its deferred recheck cannot duplicate that delivery.
The final validated child update within its own throttle window is delivered
after reverification. Distinct children have distinct throttle keys. See
`.ai/contexts/session-state.md`, "Verified watch notifications", for the
verification bounds and write-metadata evidence limits.
### PTY cleanup provenance (issue #623)

`noteSubagentActivity` records independent timestamps for `local-ipc`,
`attached-ipc`, `local-transcript`, `remote-watch`, and any future job source for each agent.
An agent remains tracked while at least one contribution exists. The existing
60s TTL expires each fallback source separately; `cli-task` has no silence
deadline. The shared timer targets the earliest fallback source deadline. IPC from a daemon attach is tagged `attached-ipc` at ingestion;
ordinary owned PTY IPC is `local-ipc`. Both IPC sources belong to the same
main-process watcher: heartbeats refresh whichever IPC contributions already
exist, even if the open entry has changed to an attach or disappeared, and
completion releases both `local-ipc` and `attached-ipc`. A released IPC source
cannot be resurrected by a heartbeat while another source still tracks the agent.

`updateRunningIndicators` compares the previous and current PTY sets, cleaning
only ids that were attached and have disappeared, independently of whether
their row is rendered. An unrelated tab change does not call the cleanup path
for an external row or an unattached member of a merged row. Transcript takeover
also runs only for newly attached members, outside the DOM scan so filtered
or not-yet-rendered rows receive it. Row ownership uses the existing
`rowSessionIds` and `sessionItemEl` helpers; it adds no conversation-head selector.

`dropLocalPtySession` removes `local-ipc` evidence for an ordinary owned PTY,
then purges only its adapter state. For a daemon attach (`openSessions.attach`),
the transport ending does not clear `attached-ipc` agents, even after terminal
teardown has removed the open entry. After the attach tab closes, these agents
stay visible through their explicit CLI task lifecycle when correlated records
exist. Without those records, the last IPC sighting is bounded by the 60s
fallback TTL. SSH detach retains the remote
adapter's existing handoff. A confirmed remote stop still uses the explicit
all-source `clearActiveSubagentsFor` path. Purge repaints from surviving
transcript/remote state and task evidence, without deleting another adapter's
state. Rekey moves source contributions, merging matching sources by their
latest timestamp, along with the PTY activity state.

`test/dom-pty-cleanup-provenance.test.js` invokes the shipped app functions
through `test/app-source.js` with the real sidebar and adapters. It covers
unrelated tab changes, overlap, completion, owned exit, daemon/SSH detach,
merged members, hidden rows, rekey and late heartbeats. This is a renderer
contract regression; it does not launch Electron or stop external processes.

`.has-busy-agents` used to light only for a parent reachable from
`activeSessions` — the IPC pair `subagent-spawned`/`subagent-completed`
emitted by `detectSubagentTransitions()` (see above), which only scans
sessions with a PTY in this app. Two parents never lit: a **remote** parent
(the watch channel hears every `agent-<id>.jsonl` write, but
`remote-activity.js`'s `sessionIdFromRel` required a UUID basename and
dropped the subagent leg) and a **local** parent launched outside Switchboard
(no PTY, so `detectSubagentTransitions()` never scans it).

**`subagent-attribution.js`** (repo root, pure, `require()`-able from both
main-process trackers and `node:test`) is the single function this now goes
through: `subagentParentFromParts(parts)` takes a path already split into
segments (`[folder, ...rest]` — the same shape a `fs.watch` filename or a
remote mirror's rel path is split into) and returns
`{ parentSessionId, agentId }` for either real subagent layout
(`enumerateSessionFiles()`'s preferred `<parent>/subagents/agent-<id>.jsonl`
or the legacy `<parent>/agent-<id>.jsonl`), `null` for a top-level transcript
or anything else. Tested in `test/subagent-attribution.test.js` against both
layouts and the top-level/garbage-input null cases, with a mutation proof
(swapping which path segment is reported as the parent turns two tests red).

Each source's own main-process tracker calls it as a **fallback**, after its
existing top-level check fails:

- **`local-transcript-activity.js`**: `record(parts)` tries
  `sessionIdFromWatchParts(parts)` first (top-level, unchanged); on `null`,
  tries `subagentParentFromParts(parts)`. A resolved attribution is dropped
  if `hasPty(parentSessionId)` — the parent already has a PTY in this app, so
  `detectSubagentTransitions()` owns it and must not be double-fed. Otherwise
  it's coalesced by `(parentSessionId, agentId)` in a separate subagent
  namespace, with the same `ipcMinMs` throttle, and returned as
  `{ parentSessionId, agentId, at, kind: 'subagent' }` on the same
  `session-transcript-activity` channel the top-level signal already uses —
  one channel, discriminated by `kind`, not a second IPC event.
- **`remote-activity.js`**: `record(alias, rel)` tries `sessionIdFromRel(rel)`
  first (unchanged); on `null`, splits `rel` on `/` and tries
  `subagentParentFromParts`. No `hasPty` gate here — a remote session has no
  local PTY concept the same way. Coalesced independently of the top-level
  signal by `(alias, parentSessionId, agentId)` and returned as
  `{ alias, parentSessionId, agentId, at, kind: 'subagent' }` on the existing
  `remote-activity` channel. `onActivity` delivers both leading and trailing
  payloads; `main.js` sends through that callback only, avoiding duplicate
  leading IPC. A consumer using only the synchronous return value still
  receives leading events, but must supply the callback for trailing delivery.

### Bounded activity retention (#622)

The local tracker retains at most 4096 per-file baselines (`maxFiles`), in
least-recently-observed order, and expires observations after five idle
minutes (`baselineTtlMs`). Pruning runs on `record()` and `stats()`; a missing
or unreadable transcript is forgotten when verification fails. Eviction and
errors release the file's throttle entry and cancel its pending delivery and
deferred check. Pruning stops at the first unexpired observation;
`dispose()` clears all retained state and timers. Capacity eviction is global,
not a per-parent limit on the number of children.

The first-write mtime floor stays at tracker creation minus the 2 s resolution
allowance, including for an unseen file whose notification arrives after
another baseline expires or fails verification. Forgotten files have separate
tombstones containing their last verified write mtime and a floor at forgetting
time minus that allowance. Their first re-observation emits only if its mtime
advances past the tombstone and meets both floors; otherwise it rebaselines
quietly. Subsequent verified growth remains activity. Tombstones are removed
when a baseline is saved and capped at `maxFiles` in forgetting order. After
that cap evicts a tombstone, the file follows the ordinary first-sighting
rule again; this bounded history cannot suppress every old write forever.
Each identity has at most one pending payload and delivery timer; alternate
transcript layouts for the same `(parent, agent)` share the identity.

The remote tracker retains at most 4096 identities (`maxEntries`), also in
least-recently-observed order, and prunes idle state after `decayMs` (20 s by
default). One trailing payload per identity survives to the throttle boundary,
carrying the last observation's `at`, without a new watch event. Pending
deliveries are kept until delivery or capacity eviction; top-level liveness
still expires based on observation time. Disposal cancels pending timers and
is wired into app shutdown. Capacity eviction can discard a trailing payload
in either tracker; retained identities never overwrite another child's
payload. No completion channel is throttled here, and no lifecycle detection
or full-sidebar refresh was added.

With the production 1 s `ipcMinMs`, activity delivery is bounded by two
messages/s per identity (including both endpoints of a one-second interval).
Different children retain independent delivery budgets, so aggregate traffic
can grow with the number of identities. A cross-identity cap or per-parent
batching is a follow-up beyond #622's scope.

Coverage: `test/local-transcript-activity.test.js` and
`test/remote-activity.test.js` pin A/B/C delivery, identity independence,
trailing updates, cache bounds, idle expiry, deletion and bounded dirty retry.
`test/main-local-transcript-wiring.test.js` exercises the shipped local and
remote watcher callbacks through IPC with controlled timers, including a
local burst that settles after exhausting both immediate attempts.
`test/dom-sidebar-remote-subagent-attribution.test.js` routes each real
tracker's output into the renderer's shared `activeSubagentsByParent` registry
and releases all three agents independently by their activity source. IPC
completion preserves tracker-only evidence and removes only overlapping IPC
contributions. Shared lifecycle normalization remains the subsequent #624 work.

On the renderer side, each adapter's `on*ActivityEvent` branches on
`payload.kind === 'subagent'` and applies `subagentSpawned` to the **parent's
own persistent state** (`localTranscriptState(parentSessionId)` /
`remoteState(parentSessionId)` — the same map the parent's own transcript
signal would use if it had one), then arms a **separate** 20 s decay timer
(`localTranscriptAgentsDecayTimers` / `remoteAgentsDecayTimers` — distinct
maps from the busy-decay timers, so one signal's timer never clobbers the
other's window) that applies `subagentCompleted({stillActive:false})`. Silence
means the subagent stopped writing, not that it finished — same posture as
the busy decay's `armReady:false` (`.ai/contexts/session-state.md`).
`localTranscriptPtyTakeover()` clears both timers, not just the busy one.

`session-activity-dom.js`'s `applyStateClasses(sessionId, snapshot)` — the
shared DOM projection for both adapters — now also writes the `has-busy-agents`
row class, read straight off `snapshot.agentsBusy` rather than off the
winning icon rung (`renderSessionIcon` only reports one rung, and `agentsBusy`
never wins the priority race while `busy` is active — see
`.ai/contexts/session-state.md`, "The slot's CSS keys on its own rung class
alone"). The icon slot itself follows `renderSessionIcon`'s normal priority
resolution, so a parent with no higher-priority rung active shows
`session-icon--agents-busy` exactly like a local-pty parent does.

**Surviving a full re-render.** `buildSessionItem`'s `setHasBusyAgents(item,
parentHasActiveSubagent(session.sessionId))` call fires on every
`renderProjects()`, local and remote rows alike. For local-pty,
`parentHasActiveSubagent()` reads the persistent `activeSubagentsByParent`
map, so the tint survives. For remote/local-transcript there was no such
persistent map to read — a periodic re-render (remote hosts refresh on a
15 s-coalesced watch channel or a ≥60 s poll, well inside the 20 s decay
window) would otherwise wipe `has-busy-agents` moments after the live event
set it. Fixed by having `parentHasActiveSubagent()` (`public/sidebar.js`)
also consult the adapters' own snapshots directly
(`remoteSessionStates.get(id).snapshot().agentsBusy` /
`localTranscriptStates.get(id).snapshot().agentsBusy`, guarded by
`typeof ... !== 'undefined'` for harnesses that don't load those adapter
files) — reading the source of truth instead of adding a third duplicate
map. The adapters are consulted only when the registry does not know the
parent: once `window.taskRegistry.known(parentSessionId)` is true and its agent
view holds no active child, `parentHasActiveSubagent()` returns false without
reading `agentsBusy`. Both new identifiers are declared in `eslint.config.js`'s
`rendererCrossFileGlobals`. Pinned by
`test/dom-sidebar-remote-subagent-attribution.test.js` (re-render survival for
both kinds) and the acceptance test in `test/remote-session-adapter.test.js`
(live event → `has-busy-agents` + `session-icon--agents-busy` within the
coalescing window, decay clears both).

**Remote subagent label — verified, not forked.** JB's complaint (issue #246
thread) was that a remote subagent row shows the generic "SUB" fallback
instead of its real agent type. `buildSubagentItem()` (`public/sidebar.js`)
reads `session.subagentType` unconditionally — it never branches on
`session.remoteAlias` — and `subagentType` is populated identically for local
and mirrored rows by the same reader (`readSubagentMeta()` in
`read-session-file.js`, called from both `readSessionFile()` and
`readSessionDisplayHeader()`, local file or mirror path alike) and carried
through `session_cache.subagentType` into `buildProjectsFromCache()`'s
`subagentType: row.subagentType || null` (`session-cache.js`). No fork exists
to add or remove. Pinned by
`test/dom-sidebar-remote-subagent-attribution.test.js`'s first test (a
`remoteAlias`-carrying subagent session renders its real type through the
same `buildSubagentItem()` a local one uses). The residual "SUB" a user can
still see transiently is a **mirror-sync latency**, not a rendering gap: a
subagent's `.meta.json` sidecar can mirror on a later cycle than its
transcript (transcripts are sorted ahead of sidecars under the per-cycle
budget — `.ai/contexts/session-cache.md`, "Remote hosts — meta.json
sidecars"), and the type backfills once the sidecar arrives and the
transcript is re-reported dirty. Not fixed here — it is a remote-mirror
scheduling question, out of scope for this issue.

## Not resurrecting finished subagents

A subagent's `agent-<id>.jsonl` is never deleted, so **every directory rescan
re-sees the entire history of the session**. `detectSubagentTransitions()` only
rescans when the `subagents/` dir mtime moves — which is exactly what happens
when a *new* subagent starts. Two rules keep that rescan quiet:

- **Fallback bootstrap never announces anything.** Files with a CLI task record
  bypass mtime inference, including explicitly open tasks with old timestamps.
  Every remaining file present at a session's
  first scan is recorded silently as `completed: true`, whatever its mtime.
  For owned sessions, Switchboard owns the PTYs its subagents run in — one set per Electron
  process — so they all died with the previous process, and a restored session
  gets a brand-new PTY whose agents write *after* bootstrap and are picked up
  by the normal path. Descriptor-backed sessions can already be running when
  Switchboard starts and therefore keep a recheck window for every file. The silence
  is unconditional; the *verdict* is not (next bullet).
- **After bootstrap, a first sighting is only a spawn if the file is fresh.**
  An unknown file whose mtime is already older than `FRESH_SIGHTING_MS` (60 s)
  is recorded silently as `completed: true`, with no `readSubagentMeta()` and
  no IPC.
- **That verdict is an assumption, and it is reversible.** A stale first
  sighting is *not* proof the agent finished. `detectSubagentTransitions()`
  runs only from `flushChanges()`, whose debounce (`main.js`) is shared across
  the whole of `PROJECTS_DIR`, has no `maxWait` and no fallback poll — a burst
  of parallel subagents can push the first flush past 60 s, and a live agent is
  then seen late. So post-bootstrap such an entry keeps a `_recheckStart`
  window: it is still `statSync`'d on each flush, and **if its mtime advances
  it is rehabilitated** — `completed` returns to false and the withheld
  `subagent-spawned` is emitted (logged `[subagent-spawn-late]`). The window
  closes once the file has been seen motionless for a full `STABLE_MS`, after
  which the entry is frozen and costs nothing. **At bootstrap the window is
  opened only for files whose mtime is fresh in owned PTY sessions** — the handful that could
  conceivably still be running. Everything older is frozen outright: a window
  over the whole history would cost one `statSync` per historical file per
  flush, exactly what the dir-mtime cache exists to avoid, and a file minutes
  old cannot belong to the newly started owned PTY. Descriptor-backed sessions
  instead recheck their full history for one bounded window, since age cannot
  exclude an external worker in a silent tool call. The narrow window is what keeps
  the startup rule falsifiable: if the PTY-ownership argument above is ever
  wrong (an orphaned process surviving a hard kill and still writing), the
  agent is announced late instead of staying invisible for the whole session.
  Silence at startup must not become a permanent blind spot — a visible late
  spawn beats a silent disappearance.
- **`knownSubagents` forgets an agent only when its file leaves the disk.** The
  earlier GC dropped completed entries after 5 minutes; because the file stayed,
  the next rescan rediscovered it as unknown and announced a spawn. That was the
  observed bug: starting one subagent lit the running dot on *every* historical
  subagent except the one that had just finished (still in the map, still
  flagged completed). Dropping the entry was never a saving either — the rescan
  re-added it, at the cost of a `statSync` and a `readSubagentMeta()` each.
  The map is now bounded by the directory's own file count.

### Trace history and lifecycle (#630)

`detectSubagentTransitions()` emits one `subagent.history-summary` per successful
parent/bootstrap directory scan, including zero history (`newestAgeMs:null`). It
counts fallback files at least 60 seconds old and reports the minimum age among
them. Recent fallback files emit `subagent.bootstrap-candidate` instead, retaining
their reversible recheck. Post-bootstrap stale sightings retain
`subagent.assumed-finished`; growth retains `subagent.rehabilitated` and ordinary
spawn/heartbeat/reannounce paths retain `subagent.spawned`. All fallback lifecycle
events identify `source:transcript-mtime`, `confidence:inferred`; the summary uses
`confidence:historical`. Neither the summary nor a candidate sends lifecycle IPC.

`task-records-client.js` observes consecutive worker snapshots and traces an agent
open-to-terminal change as `subagent.completed`, `reason:cli-task-terminal`,
`source:cli-task`, `confidence:explicit`, with the registry timestamp `at`.
This includes registry closure from results/notifications, job state or owner
death, without claiming which cause supplied the snapshot. Initial terminal
replay and duplicate terminal snapshots are silent. The existing `hasTaskRecord`
guard keeps explicitly open tasks out of the mtime stability ladder.

Trace-only aggregation and snapshot comparison are under `TRACE.on`; there are
no added scans, lifecycle changes, timers or retained trace maps. Diagnostics
enabled after bootstrap does not replay earlier history. See
`docs/activity-trace.md` for the categories and filters.

The settle tick reopens this question, because the predicate that arms it counts
completed-but-still-falsifiable entries — which is exactly what bootstrap leaves
behind for a *recent* file. So the periodic sweep now rescans the very entries
PR #147 was about, with no watcher event involved. It does not wake the ghost:
those entries are recorded `completed: true`, and the rehabilitation branch fires
only on an mtime that actually moved. That is pinned by execution, not by
reading — `test/subagent-settle-tick.test.js` drives the tick past the close of
the window on a bootstrap file and asserts no IPC is ever emitted, and a sibling
test grows the file mid-window to check the late spawn is still emitted, once.
Neutralising the mtime-growth condition makes the first test report
`the tick must never announce a bootstrap file, got
["subagent-spawned","subagent-completed","subagent-spawned"]` — the ghost, now
oscillating on a clock.

Renderer side, `subagent-spawned` doubles as the still-alive heartbeat
(`payload._heartbeat`). **A heartbeat refreshes an agent already tracked; it
never creates an entry** — in `public/sidebar.js`, the shared IPC owner.
Without that, a stray heartbeat could revive an agent that had completed,
been TTL-pruned, or been dropped by `clearActiveSubagentsFor()`.

A fork/resume re-key (`detectSessionTransitions`) switches `realSessionId`, and
subagent scanning follows it into a *different* directory — so the re-key also
clears `knownSubagents`, `_prevDirMtime` and `_subFileList`, letting the new
directory bootstrap instead of being read through the old one's cache.

### What is guaranteed, and what is not

Guaranteed: a static historical file never produces a spawn (it does not move,
so it never enters the rehabilitation branch), and an agent still writing is
always picked up — late at worst, never lost.

Also guaranteed since 2026-08-22: **a restart is quiet**. Bootstrap used to
treat any file younger than 60 s as a live agent and emit a synthetic
`subagent-spawned` (`payload._bootstrap`). An agent that finished less than a
minute before the app was restarted therefore came back as a ghost — purple
activity glyph on the parent, green dot on the subagent group header — until
the 30 s stability window declared it complete. Observed 2026-08-22; the
synthetic bootstrap spawn is gone and `_bootstrap` is no longer emitted (the
renderer still tolerates the field). What replaced it is silence plus a
recheck window on recent files, not an irreversible verdict.

Not guaranteed: an agent that goes quiet for longer than `STABLE_MS` mid-run —
a long tool call, say — can be declared finished while it is still alive. That
is not new and not specific to the age filter: the 30 s stability window has
always been the module's only completion signal, and it applies identically to
an agent tracked from its first line. The renderer's 60 s TTL has the same
shape. Anything that needs true liveness would have to come from the parent
process, not from mtime.

## The liveness signal needs a clock of its own (measured 2026-08-23/24)

`detectSubagentTransitions()` owns three signals — spawn, heartbeat, completion —
and until now it ran from exactly one place: the projects watcher's debounced
flush (`main.js:startProjectsWatcher`, `setTimeout(flushChanges, 500)` re-armed
on every `fs.watch` event over `PROJECTS_DIR`). A function that only runs when a
file changes cannot detect that a file **stopped** changing. Three symptoms,
all measured in `~/AppData/Roaming/switchboard/logs/main.log`:

- **Completion arrives minutes late.** Agent `a9be19fb0a7e0e504`: last transcript
  write 23:42:18, `[subagent-complete]` logged **23:52:55** — 10 min 37 s for a
  30 s stability window. The parent was `waiting for your input` (OSC 9 at
  23:43:35), so nothing wrote in the folder and no flush ran. The event fired at
  the moment activity resumed, which is what the user saw as "the indicators
  went dark when the parent came back".
- **Completion also arrives *wrongly*.** Agents `a8e8c25f42a65b026` and
  `a19dcbbb23270de85` were declared complete at 23:56:53 and 00:00:27 while
  still writing at 00:02:00 and 00:01:45. A tool call longer than `STABLE_MS`
  is indistinguishable from a finished agent — a documented limitation, but the
  verdict was **irreversible**: the completion branch set `completed = true`
  without a `_recheckStart`, so the entry hit the
  `if (known.completed && !known._recheckStart) continue` fast path forever and
  the agent could never light up again. `LIVE_RECHECK_MS` (5 min) now keeps a
  stability completion falsifiable exactly like an assumed-finished one; renewed
  growth rehabilitates it and re-emits the spawn (`[subagent-spawn-late]`).
  This is load-bearing for the tick below: giving the stability clock a clock
  makes false completions *more* frequent, not less, so reversibility is the
  half that makes the pair safe.

  **The window widens on each rehabilitation** — `STABLE_LADDER_MS`
  (30 s -> 2 min -> `MAX_STABLE_MS` = 5 min, capped by name, carried on the
  entry as `_stableMs`). An agent that has already gone quiet for longer than
  its window is an agent whose silences are long; widening converges instead of
  letting it oscillate complete -> rehabilitated -> complete, one visible blink
  per cycle. The widening is deliberately **not** applied to the other
  rehabilitation case: an *assumed*-finished entry (bootstrap, or a stale first
  sighting) was never declared finished by the stability timer and carries no
  evidence of long silences, so widening it would slow the normal case for
  nothing. `_recheckMs` is the discriminator — it is set only on a stability
  completion. Getting that wrong is caught by the two pre-existing bootstrap
  reversibility tests.

  **Widening required one companion change.** A wider window means an agent can
  stay silent past the renderer's 60 s TTL without being completed — and the
  renderer refuses a heartbeat for an agent it no longer tracks, by design. On
  its own the widening would therefore have traded a blink for a permanent
  blackout: exactly the bug being fixed, since before this branch the
  completion/rehabilitation pair was the *only* path that re-lit a TTL-pruned
  entry. So when the growth branch finds the agent unseen for at least
  `SUBAGENT_LIVE_TTL_MS` it emits a **real spawn instead of a heartbeat**. That is
  safe in all three cases the no-resurrect guard defends against: a completed
  entry never reaches the growth branch, a TTL-pruned one is precisely what we
  want to revive on fresh evidence of growth, and a dead parent never gets
  scanned at all (`detectSubagentTransitions` runs only for `!exited`
  sessions).
- **Heartbeats stop too**, and the renderer's 60 s TTL then evicts a live agent.
  Combined with "a heartbeat never resurrects an untracked agent", that eviction
  is permanent as well.

The settle tick (`SETTLE_TICK_MS`, `armSubagentSettleTick`) re-runs the scan for
sessions that still hold a non-completed entry, independent of the watcher. It
arms only when something is unsettled, re-arms from its own sweep, and stops on
its own once every tracked agent has both completed **and** closed its recheck
window — no idle cost when no subagent is running. `unref()` keeps it out of the
way of process shutdown and of tests.

A completed-but-still-falsifiable entry counts as unsettled on purpose: without
that, in a silent folder its window could only ever close on a write to some
*other* file in the same folder, so the "generous but bounded" promise above
would not hold. Note that arming is guarded in two places — in
`armSubagentSettleTick` and again in the sweep — so a test that only drains
timers cannot tell the two apart; `test/subagent-settle-tick.test.js` scans a
settled session directly and asserts nothing gets armed.

**Refuted, so it does not get fixed here**: the debounce being *starved* by a
flood of writes (re-armed faster than 500 ms while several transcripts append).
The log disproves it — completions were emitted at 23:56:53 and 00:00:27 while
three transcripts were being written, so the flush was running normally under
load. No `maxWait` was added.

### One TTL, one definition

The main process and both renderer views must agree on the liveness TTL, and
the failure is silent and one-directional: shorten the renderer's TTL alone and
there is a band of durations in which the renderer has already pruned the entry
while the main process is still sending heartbeats the renderer refuses — the
permanent blackout this branch exists to fix, reintroduced with nothing to
catch it. (Diverging the other way is harmless.)

It used to be three independent `60000` literals held together by a comment.
`public/subagent-timing.js` is now the single definition, following the
dual-mode pattern already used by `public/shortcuts.js` and
`public/terminal-manager.js`: a classic `<script>` for the renderer plus a
`typeof module !== 'undefined'` export footer for `require()`. Three consumption
contexts, all of which have to keep working:

- **main process** — `require('./public/subagent-timing')` from
  `session-transitions.js`. Root-to-`public/` is a new direction for this repo
  but the directory is already in electron-builder's `files`, so it ships.
- **renderer** — `<script src="subagent-timing.js">` in `index.html`, placed
  before `grid-view.js` and `sidebar.js`. A top-level `const` lands in the
  global *lexical* scope, not on `window`: sibling scripts resolve the bare
  identifier, but `window.SUBAGENT_LIVE_TTL_MS` is `undefined`. Don't "verify"
  the wiring by reading it off `window`.
- **jsdom harness** — a harness evaluating `sidebar.js` must evaluate
  `subagent-timing.js` first. The grid projects shared state and no longer
  reads those timing constants directly (#629). Grid harnesses load the
  shipped session state and activity projection scripts before painting cards.

`eslint.config.js` carries the constant in `rendererCrossFileGlobals` for the
consumers, and gives the *producing* file its own block that switches that
global `off` — otherwise `no-redeclare` flags the single definition.

### The renderer safety nets had no clock either

`pruneStaleGridSubagents()` was called only from `wrapInGridCard()` and
`pruneStaleSubagents()` only from `renderProjects()` — both render-driven, so a
stale entry survived exactly in the idle case the TTL exists to cover. Since
#624, `scheduleSubagentTtlTick` arms one shared one-shot timer for fallback
contributions; the grid's `scheduleGridSubagentTtlTick` delegated to it until
#629 removed it. It is scheduled
**at the oldest fallback contribution's deadline** rather than on a polling interval:
one wakeup per TTL period while agents are tracked, none at all when the map is
empty, and a targeted refresh (`reflectSubagentRunningState`) only for the
entries tracked before the prune that are no longer active.
That satisfies ADR 0002 — no steady-state cost, no render on an empty tick.

The deadline arithmetic is `Math.max(1, oldest + TTL + 1 - now)`, and the tests
assert on the armed `delay`, not just on the eviction — a constant interval or
an inverted sign is otherwise invisible, which is precisely the property ADR
0002 exists to protect. Note that the `Math.max` is unreachable: the prune
deletes on a strict `spawnedAt < now - TTL`, so any entry that survives it
satisfies `oldest + TTL >= now` and the expression is already `>= 1`. The `+1`
is the part that keeps a boundary tick off `setTimeout(0)`. Both are kept, and
the test pins the invariant (`delay >= 1`) rather than either guard, so it still
holds if the prune's comparison is ever loosened to `<=`.

These nets are a **backstop, not the fix**: with the main-process signal
repaired they should almost never fire. `test/subagent-settle-tick.test.js` and
`test/dom-subagent-ttl-tick.test.js` pin both halves; the DOM one substitutes
`window.setTimeout` so the tick is driven by its own condition, never by a wall
clock wait (see `docs/activity-trace.md`, "Testing the async prune path").

### Shared model after #624

The historical report of two grid pills beside one sidebar agent was not
reproduced against a live Electron instance. The former independent grid map
and expiry clock have now been removed. Renderer integration tests confirm
that both views derive their agent set from the same registry and that primary
completion removes overlapping fallback evidence on both surfaces.

## Subagent children inside a slug group (issue #128 ask 4)

- **The bug**: `buildSlugGroup()` used to append its sessions via the raw
  `buildSessionItem(session)`, never through `appendSubagentChildren()` — only
  the ungrouped/top-level render path (`buildSessionsList`) called that
  helper. Any session rendered inside a slug group (i.e. any second-or-later
  rerun of a schedule sharing a slug — the only real producer, see
  `src/main/schedules/schedule-runner.js:createScheduleSession()`) silently lost its subagent
  caret/children.
- **The fix**: `appendSubagentChildren()` was hoisted from a closure inside
  `renderProjects()` to module scope (it never captured any of that
  function's locals) so `buildSlugGroup(slug, sessions, subagentIndex)` can
  call it directly for each session it renders, exactly like
  `buildSessionsList` does for ungrouped sessions.
- **The knock-on bug this caused**: a slug-group `<div>` carries no
  `dataset.sessionId` of its own, so the "orphan subagents" pass in
  `buildSessionsList` — which built `allTopLevelIds` from
  `item.element.dataset.sessionId` — never counted the sessions grouped
  inside it as accounted-for. Their subagents were treated as parentless and
  duplicated into the project's "Orphan subagents" bucket even after the fix
  above attached them correctly inside the group. the orphan pass now reads the parents from `project.sessions`, not from the
  rendered elements (see "A hidden parent is not a missing parent").
- **Coverage**: `test/dom-slug-group-subagent-nesting.test.js` seeds two
  schedule-rerun-shaped sessions sharing a slug plus a subagent parented to
  one of them, and pins both the caret-attachment fix and the
  no-duplicate-orphan fix (failed on both before the fix, confirmed by
  reverting it locally during development).
- **A second knock-on bug (PR #134 review F1)**: nesting the subagent's
  caret/children as DOM siblings inside the group means every DOM query
  scoped to `.slug-group` that matches on `.session-item` alone now also
  matches the nested subagent item (`buildSubagentItem` includes
  `session-item` in its className for shared styling). The "Archive all
  sessions in group" handler (`rebindSidebarEvents`, `.slug-group-archive-btn`)
  had exactly this query and, unguarded, called `archiveSession`/`stopSession`
  on the subagent's id. Fixed with the same `:not([data-subagent])` guard
  already used elsewhere in this file (e.g. the per-item click wiring). Any
  *new* query scoped to a slug-group's subtree must apply this guard too —
  it's not automatic.

## `project.sessions` carries subagents

`buildProjectsFromCache` (`session-cache.js`) groups **every** `session_cache`
row by `projectPath`, subagent rows included — they are indexed from
`<folder>/<parent>/subagents/agent-*.jsonl` with the same `folder` and
`projectPath` as their parent, and the row keeps `parentSessionId` set. So the
`project.sessions` array the renderer receives is a flat list of parents *and*
children.

Every consumer must therefore drop `s.parentSessionId` rows itself before
treating the array as "the project's sessions". `processProjectSessions`
(`public/sidebar.js`) does exactly that (`allSessions.filter(s => !s.parentSessionId)`)
after handing the full list to `buildSubagentIndex`; the DB side does the same
in `getTotalCounts` (`session-index-store.js`, exposed through `db.js`), which counts `WHERE parentSessionId IS NULL`.

Two consumers had missed it and were fixed together:

- the project-level **Archive all sessions** button — it counted subagents in
  its confirmation prompt ("Archive all 87 sessions…" on a project with a
  handful of real ones), archived each subagent transcript so it vanished from
  under its parent, and called `stopSession` on any subagent id that happened
  to be in `activePtyIds`;
- the status bar's `N sessions` total (`renderDefaultStatus`, `public/app.js`),
  which disagreed with the stats panel's own total for the same reason.

Covered by `test/dom-project-archive-all.test.js`.

### A subagent follows its archived conversation

Archive and Unarchive write every conversation part together, including
compaction mirrors and the live background head. Subagent metadata is left
alone. In `buildProjectsFromCache(false)`, a subagent is hidden only when
all parts of the conversation owning its `parentSessionId` are archived.
The same mirror and live-background membership map supplies the row metadata
before filtering. `buildProjectsFromCache(true)` keeps archived conversations
and their subagents. Unarchiving any part makes the conversation visible again.

A missing parent with only stale archived metadata still leaves its subagent
in the payload for Orphan subagents. A proven background head without a cache
row can belong to a conversation; its metadata participates in the same union.
No archive flag is copied to the subagent itself.

Covered by `test/dom-archived-parent-subagents.test.js` and
`test/conversation-metadata-564.test.js`.

### Subagents of merged parts (#564)

Merged parts include proven linear continuation chains as well as compaction mirrors. The continuation rollup supplies their member ids before this renderer indexing; a child of a later continuation stays under the root row, following the whole conversation's archive state.

Within each project, `buildSubagentIndex` maps every top-level row's own id,
`mergedMemberIds` and `headSessionId` to that row's representative id before
indexing its children. A subagent of any part therefore renders in that row's
child container, including inside schedule groups, instead of in Orphan
subagents. The child's original `parentSessionId` is preserved for transcript
access and activity tracking. A parent absent from every row's parts still
produces an orphan; a row hidden by a sidebar filter keeps its children hidden.

Search keeps a merged row when any part matches, including when a matching
subagent belongs to a later part. `refreshSidebar` uses the same part ids when
deciding whether to keep the project. Covered by
`test/dom-sidebar-merged-search-subagents-5644.test.js`, including a check that
`sub:b:1` is present in row `a`'s child container.

### A hidden parent is not a missing parent

The orphan pass of `buildSessionsList` takes its parent ids from
`project.sessions` (`topLevelIds`, built in `processProjectSessions`), not from
the elements rendered. The starred, running and today filters drop top-level
sessions from what is rendered but not from `project.sessions`, so the
subagents of a parent they hide are hidden with it, and only a subagent whose
parent is absent from the payload lands in "Orphan subagents".

Search cannot rely on that alone: `refreshSidebar` reduces `project.sessions`
to the matches, so a matching subagent arrives without its parent.
`narrowSessionsToSearch(sessions, matchIds)` keeps the matches plus the parents
of matching subagents, so the hit renders nested under its parent, which is
shown although it does not match itself. A subagent whose parent is not in the
project's sessions at all stays an orphan.

Covered by `test/dom-sidebar-filtered-parent-subagents.test.js`.

### The project-survival guard

After an archive-all, `project.sessions` can hold true orphan subagents and no
top-level session: `filtered` (top-level only) is empty while the array is not.
`processProjectSessions`'s skip guard would then return `null`, the render loop
would `continue`, and the project would vanish from the default view — header
and orphan bucket alike, since that bucket lives inside `buildSessionsList`,
past the `continue`.

The guard therefore carries `keepForOrphanSubagents = subagentIndex.size > 0 &&
!showStarredOnly && !showRunningOnly && !showTodayOnly`. When `filtered` is
empty, every indexed subagent is by definition an orphan (`topLevelIds` comes
from `project.sessions`, which holds no top-level session), so the existing orphan bucket
renders them under a surviving header. The three named filters are
load-bearing: without excluding them, `showStarredOnly` / `showRunningOnly` /
`showTodayOnly` would resurrect every project that merely owns a subagent,
since subagents never satisfy those filters. Search is deliberately **not** in
that exclusion list: `refreshSidebar` (`public/app.js`) has already dropped any
project with zero matching sessions before `processProjectSessions` ever runs,
so by the time this guard is reached under an active search, `subagentIndex`
being non-empty means a subagent transcript is the match — keeping the project
alive surfaces it instead of losing it. The orphan bucket's default-collapsed
state is overridden the same way (`expanded = searchMatchIds !== null || ...`)
so the matching subagent doesn't require an extra click to see. The other
cases the guard protects are untouched — an empty project directory still
renders (`subagentIndex.size === 0`), a filtered-out project still hides, and
`_projectMatchedOnly` still short-circuits ahead of it.

## Capped subagent lists

Both subagent lists used to build every row on every render, and both then
hid most of what they had just built:

- `appendSubagentChildren` filled `.sidebar-subagents-container` with all of a
  parent's children and set `display:none` on the container unless the caret
  was expanded;
- the project-level orphan bucket in `buildSessionsList` appended every orphan
  and let `.sidebar-orphan-subagents.collapsed > :not(.sidebar-orphan-label)`
  hide them in CSS.

`buildSubagentItem` produces 7 elements per row, so a project with 1300
children and 1300 orphans built 18 200 elements per render — measured on the
jsdom harness (`test/dom-setup.js`), 18 275 elements total in the sidebar,
of which 18 200 were subagent rows nobody was looking at. Neither `+ N older`
nor the collapsed-group CSS helps here: they save screen space, not
construction.

Each list now renders, by default, the **union** of

- every subagent for which `isSubagentActive(parentSessionId, agentId)` holds, and
- the `SUBAGENT_PREVIEW_COUNT` (10) most recent by `modified`

(`splitSubagentsForPreview`), and the remainder is **not built at all** — only
a `+ N more` toggle is emitted (`appendSubagentRestToggle`). Same fixture after
the change: 217 elements in the sidebar, 20 subagent rows. The union is
deliberate, not a truncated sort: a long-running subagent whose transcript
stopped growing hours ago must keep its registry activity and preview row, which a
recency-only cut would silently extinguish — the exact class of bug PR #130
was about. Row order inside each list is unchanged; only membership is.

Clicking the toggle builds the remainder there and then, removes the toggle,
and records the list in the `expandedSubagentRest` localStorage set
(`p:<parentSessionId>` for a parent's children, `o:<projectStateKey>` for a
project's orphan bucket). The next render reads that set *before* splitting
and builds the whole list, so what the user expanded survives morphdom —
same mechanism as `expandedSubagents` and `orphanExpanded:<projectStateKey>`,
including the one-shot GC that drops `p:` entries whose session is gone from
`sessionMap`.

Two details that are easy to get wrong:

- **The toggle's payload cannot live in its closure.** morphdom keeps the
  *old* element whenever ids match (`getNodeKey`), so a listener bound at
  build time keeps forever the data of the render that created it. The
  remainder is therefore held in the module-level `pendingSubagentRest` map,
  keyed by the toggle's id, cleared at the top of `renderProjects` and
  repopulated by each build — the kept listener always reads current data.
- **An active search bypasses the cap** (`searchMatchIds !== null`), for the
  same reason the orphan bucket auto-expands during a search: `refreshSidebar`
  has already narrowed `project.sessions` to the matches, so every remaining
  row is a hit and hiding one behind a click would lose it.

Not addressed, and worth knowing: a *collapsed* caret still builds its 10
preview rows, and the "active" criterion is `isSubagentActive` alone.
`attentionSessions` / `responseReadySessions` / `sessionBusyState` are keyed
by PTY-owning sessions and never hold a subagent id on this fork (subagent
click opens a read-only transcript, fork PR #9), so no other indicator can be
capped out of view — but that is a property of the current wiring, not an
invariant enforced anywhere.

## Live tail of an expanded Agent block

The transcript viewer renders a parent's `Agent` tool use as a collapsible
block. Expanding it calls `list-subagents` for the parent, picks the child whose
description and type match the block (by position among equal matches), reads
it with `read-subagent-jsonl` and renders it nested. If the child is live in
the viewer's own `liveSubagents` set (fed by `subagent-spawned`, emptied by
`subagent-completed`), the block also calls `start-subagent-watch`: main seeks
to the end of the file, watches it with `fs.watch` (a 10 s poll only if the
watch cannot attach), coalesces appends for 300 ms, and sends only the new lines
as `subagent-watch-event`. The viewer routes them by `data-subagent-watch-key`
and shows a "live" mark. Collapsing the block, the child's completion and
`drainViewerWatches()` call `stop-subagent-watch`.

## Subagent groups during a search (#1255)

While a search is active, a subagent group opens on its own when one of its
children is a hit. A caret click during that search is remembered per group
for that search only, and is not written to the persisted expanded set; a new
search clears those choices. Search-open carets and containers carry
`data-search-open`, which makes the sidebar's morph skip keeping their previous
open state.

## If you change this, also check

- `eslint.config.js` `rendererCrossFileGlobals` — must list any new renderer-global functions (e.g. `showSubagentTranscript`, `drainViewerWatches`) or lint fails on `no-undef`
- `test/dom-subagent-list-cap.test.js` — pins the union criterion, the "+ N more" lazy build, and the survival of an expanded remainder across a re-render
- `test/dom-subagent-transcript.test.js` — 4 tests covering the routing branch + transcript render
- `test/dom-sidebar.test.js` — covers orphan group rendering
- `test/dom-project-archive-all.test.js` — pins the project archive-all filter
- `test/dom-archived-parent-subagents.test.js` — pins archived-parent vs missing-parent, from the cache payload to the orphan group
- `test/dom-sidebar-filtered-parent-subagents.test.js` — pins filter and search: a hidden parent is not a missing one
- `test/dom-sidebar-search-subagent-hits.test.js` — pins the search-only-hits-a-subagent case and the showStarredOnly regression, one test per guard clause
- `test/session-transitions.test.js` — spawn/complete/heartbeat lifecycle plus
  the resurrection guards above
- `test/dom-grid-subagent-pills.test.js` — pins the canonical IPC handler arity
  (`preload.js` passes the payload as the callback's only argument)
- `public/sidebar.js`, the routing branch in `rebindSidebarEvents`'s `item.onclick` (`item.dataset.subagent && session.parentSessionId`) — the one-line decision that makes the whole feature work
- IPC handler security: `read-subagent-jsonl` and `start-subagent-watch` do not validate `agentId` or `parentSessionId` as filenames. The guarantee is that neither argument ever becomes a path: the handler looks up the cached row `sub:<parentSessionId>:<agentId>` and opens only the path `resolveSessionJsonlPath(row)` derives from that row, refusing when there is no row or its host is no longer declared. Keep any new subagent file handler on that lookup; building a path from the IPC arguments would need its own validation

## History

- Upstream PR #47: original subagent indexing + search (still open upstream, merged on fork)
- Upstream PR #48: live transitions, status badges
- Fork PR #9: subagent click → transcript view (replaces resume-in-terminal default)
- Fork PR #8: security hardening on subagent IPCs + watch drain on viewer close
