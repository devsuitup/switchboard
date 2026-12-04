---
verified: e52cc6ec 2026-11-29
covers:
  - "public/grid-view.js"
  - "public/jsonl-viewer.js"
  - "public/sidebar.js"
  - "public/subagent-timing.js"
  - "public/task-registry.js"
  - "session-cache.js"
  - "subagent-attribution.js"
  - "task-records-client.js"
  - "task-records.js"
  - "task-transcript-reader.js"
  - "workers/task-records.js"
  - "session-transitions.js"
---

# Context: subagent-observability

**Purpose**: surface Claude's subagent runs (children spawned by the `Agent`
tool) in the sidebar and grid — parent→child grouping, a running count on the
parent, a read-only transcript viewer. A subagent is never a resumable session:
resuming one would corrupt its context (a CLI assumption). Fork-only; spread
across many files.

## Key files (by layer)

### Indexing (main → DB)

| File | Role |
|---|---|
| `session-cache.js` | Calls `enumerateSessionFiles(folderPath)` (`read-session-file.js`), which walks root, ordinary/legacy subagent and workflow agent transcripts; sets `subagentType` from JSONL metadata. |
| `db.js` (read side of `session-index-store.js`) | Rows carry `parentSessionId`, `agentId`, `subagentType`, `workflowRunId`; `getCachedByParent(parentSessionId)` returns all children. Writes go through the writer worker ([session-index-writer.md](session-index-writer.md)), never the reader. |
| `read-session-file.js` | `readSessionDisplayHeader()` extracts `agentId` and `isSidechain` from the first 256 KB; `subagentSessionId(parent, agentId)` builds the row id `sub:<parent>:<agentId>`. |
| `subagent-attribution.js` | Pure, `require()`-able from main and `node:test`: `classifyTranscriptPath`, `agentIdFromBasename`, `subagentParentFromParts`, `isWorkflowRunId`. |
| `workers/task-records.js` | Worker owning the task registry (`createTaskRegistry`); reads task records and parent head turns from transcripts. |
| `task-records-client.js` | Main-side client: keeps the per-parent snapshots the worker posts (capped at `maxEntries`, 2048), answers `hasRecord`/`snapshots`, relays re-keys. Main holds no registry of its own. |

### Lifecycle (main)

| File | Role |
|---|---|
| `session-transitions.js` | Detects spawn/completion of local subagents (settle tick, stability ladder, late re-announce) and emits `subagent-spawned` / `subagent-completed`. See "Not resurrecting finished subagents" and "The liveness signal needs a clock of its own". |

### Fork tab identity

See [cli-session-state.md](cli-session-state.md#fork-tab-identity) for launch
identity, bounded transcript matching and re-key invariants.

### IPC bridge (main ↔ renderer)

| IPC | What it does |
|---|---|
| `read-subagent-jsonl(parentSessionId, agentId)` | Parsed JSONL entries for the transcript view |
| `list-subagents(parentSessionId)` | All subagent rows of a parent. Only consumer: the viewer's Agent-block expansion (`public/jsonl-viewer.js`); sidebar nesting comes from the projects payload (`buildSubagentIndex`), not this IPC |
| `start-subagent-watch(parentSessionId, agentId)` | Tail the subagent's JSONL; emits `subagent-watch-event`; returns a `watchId` unique per call |
| `stop-subagent-watch(watchId)` | Tear down the watch |
| Events: `subagent-watch-event` (`main.js` watch handler); `subagent-spawned`, `subagent-completed` (from `session-transitions.js`, not `main.js` handlers) | Live status changes |

`preload.js` passes each payload as the callback's only argument (pinned by
`test/dom-grid-subagent-pills.test.js`).

### UI

| File | Role |
|---|---|
| `public/sidebar.js` | Nests subagents under parents, renders "Orphan subagents", routes a subagent click to the transcript view, owns fallback TTL expiry. |
| `public/jsonl-viewer.js` | `showSubagentTranscript(session)`: read-only render via `mergeLocalCommandEntries` + `renderJsonlEntry`, with a "Resume in terminal anyway" banner. |
| `public/task-registry.js` | `createTaskRegistry`: the per-parent child registry sidebar and grid project. |
| `public/subagent-timing.js` | `SUBAGENT_LIVE_TTL_MS` (60000), shared by renderer and main. |

## Public surface (for code that wants to integrate)

- `window.api.readSubagentJsonl`, `listSubagents`, `startSubagentWatch`, `stopSubagentWatch`; listeners `window.api.onSubagentSpawned/Completed/WatchEvent`.
- `showSubagentTranscript(session)` — cross-file global in `eslint.config.js` `rendererCrossFileGlobals`.
- Rows from `buildSubagentItem` carry `dataset.subagent = '1'` and `dataset.sessionId`; there is no `dataset.parentId` — read the parent from `session.parentSessionId`.

## Invariants

- **A subagent click MUST NOT spawn `claude --resume`.** `item.onclick` in `rebindSidebarEvents` checks `item.dataset.subagent && session.parentSessionId` and calls `showSubagentTranscript` instead of `openSession`. **A new sidebar opener path must replicate this discriminator.** The handler then returns before wiring the context menu and pin/rename/stop/fork/archive: subagent rows are read-only.
- "Resume in terminal anyway" deliberately bypasses the routing (`openSession(session)`) for the rare debugging re-entry.
- **`subagentType` (non-empty string) is the canonical "is-subagent" signal**; its value is only a label.
- **Layouts**: `<parent>/subagents/agent-<id>.jsonl`, legacy `<parent>/agent-<id>.jsonl`, `<parent>/subagents/workflows/<run>/agent-<id>.jsonl`. Discover with `enumerateSessionFiles()`. `resolveJsonlPath()` derives the reopen path from the cached row — the workflow path for a valid `workflowRunId`, else `<parent>/subagents/agent-<id>.jsonl`; it never derives the legacy path, so `read-subagent-jsonl` on a legacy-layout row reads a missing file and the viewer shows its load error.
- **IPC handlers never build a path from their arguments.** `read-subagent-jsonl` and `start-subagent-watch` do not validate `agentId`/`parentSessionId` as filenames; they look up the row `sub:<parentSessionId>:<agentId>` and open only `resolveSessionJsonlPath(row)` (`main.js`), refusing when there is no row or its host is no longer declared. Keep new subagent file handlers on that lookup.
- **Watchers are per call**, scoped to `(parentSessionId, agentId)`; never shared.
- **Watch cleanup is mandatory** when the viewer closes: `drainViewerWatches()` (`jsonl-viewer.js`; also called through `window` by `grid-view.js` and `memory-workfiles-view.js`) runs every stop function in `activeViewerWatches`, each calling `stopSubagentWatch`. Forgetting it leaks `fs.watch` handles.
- **The parent JSONL holds only the `Agent` tool use and result**; the viewer reads the child JSONL itself. `mergeLocalCommandEntries` only folds local-command / bash-input entries inside that transcript.
- **Orphan subagents** (parent absent from the project's sessions) render in `.sidebar-orphan-subagents`, **collapsed by default**, persisted in `localStorage['orphanExpanded:' + projectStateKey(project)]` (path for a local project, `folderId(projectPath, remoteAlias)` for a remote one); forced open during a search.
- **A subagent never owns a PTY**: `activePtyIds.has(<subagent id>)` is structurally false, and `updateRunningIndicators` (`public/app.js`) skips `dataset.subagent` items.
- **Row DOM ids equal `subagentDomId(parent, agentId)` by construction** (`'si-' + 'sub:'+parent+':'+agentId`) for local, mirrored and legacy rows. `subagentDomId()` is a local copy of `subagentSessionId()` because `read-session-file.js` is main-only.

## Workflow agent transcripts (#875)

Workflow transcripts live at
`<parent>/subagents/workflows/<wf_runId>/agent-<agentId>.jsonl`, run ids matching
`WORKFLOW_RUN_RE` (`/^wf_[a-z0-9-]{6,}$/`). `classifyTranscriptPath` is shared
by the cold enumerator, local/remote targeted scans and live attribution; run
journals, sidecars and unrecognized nesting are ignored.

- **No links**: every segment from the parent directory through `subagents`,
  `workflows` and the run directory is lstat'd; a symlink or junction anywhere
  excludes the path. Cold discovery also lstats the parent and `subagents`
  before ordinary agents, so a junctioned `<fork>/subagents` does not duplicate
  them. Nothing deduplicates by realpath.
- **A workflow resumed in a fork** writes through a junction into the original
  parent's run directory: its agents list under the original parent, the fork
  gets no transition-based busy signal or attributed activity.
- **Identity** stays `sub:<parent>:<agentId>`. The nullable `workflowRunId`
  column is reconciled additively (no cache clear, initial-scan marker kept);
  full and header reads carry it; `resolveJsonlPath` uses it for refresh
  matching, viewing, Changes sidecars and task snapshot hydration.
- **Membership is compared, never inferred from mtimes**:
  `detectSubagentTransitions` lists canonical run directories on every call and
  compares the sorted relative paths (`_workflowStamp`) with the previous
  snapshot, so a new agent in an existing run is seen even when all mtimes are
  equal. The ordinary `subagents` listing keeps its mtime cache; settled files
  skip per-file stats. Only classified agent transcripts enter the cached list,
  so a leftover journal cannot block collecting a deleted agent. Missing run
  directories still take part in targeted deletion detection. The cost is one
  directory read per run per detection; no transcript content is read for it
  unless the transition logic needs it.
- **Local ghost repair**: reconciliation at startup and on projects requests,
  throttled by `RECONCILE_THROTTLE_MS` (5 s, `session-cache.js`), stats each
  root `agent-*` candidate once; only a missing root JSONL forces a full folder
  refresh despite fresh metadata. A real legacy root file is preserved and
  causes no repeated refresh; deleting the ghost row clears the condition.
- **Remote ghost repair** (`src/main/remote/remote-index.js`): a workflow
  transcript's upsert or deletion in a subset scan also removes an old root
  `agent-<id>` row whose root JSONL is absent from the mirror; real root files
  are kept, even outside the subset. Each mirrored folder is checked once per
  host session (`checkedGhostFolders`) for parentless `agent-*` rows without a
  root JSONL and then gets one full scan even with no changed files, overriding
  any pending subset. Successes are remembered in memory, failures stay
  retryable; removed folders/hosts and indexer stop clear the state.
- Deletions and canonical children apply through the writer worker's cache
  effects; the reader never writes SQLite.
- **Titles**: `buildProjectsFromCache` projects `workflowRunId` and
  `workflowName` from `<parent>/workflows/<run>.json`, cached in `workflowNames`
  by path, mtimeMs and size for the module's lifetime (both views, later
  queries, cache reinitialization). Missing, malformed or empty titles — and
  remote mirrors without snapshots — fall back to the run id.
- **Title notifications** (`main.js`): snapshot watcher events only queue
  paths; the serialized debounced flush reads them asynchronously and sends a
  projects notification without a transcript refresh or widening pending scans.
  Only a changed title from a successful read notifies (the first readable event
  always does: no baseline). Partial JSON and non-ENOENT errors keep the
  previous title, silently. ENOENT sets the run-id baseline and notifies if the
  title differs or no baseline existed (also after folder-scope pruning in the
  same flush); repeats stay quiet. That baseline is kept only while the project
  folder exists, so a simultaneous folder deletion cannot recreate a pruned
  entry. Full folder refreshes and dropped folders discard the folder's
  baselines before snapshot reads, keeping a title read in the same flush.
- **Sidebar**: one block per parent/run under the subagent container (orphan
  workflows in the orphan bucket), reusing caret, container, preview cap and
  `expandedSubagents`/`expandedSubagentRest` with the key
  `workflow:<parent>:<run>`; ordinary children keep their preview and each
  workflow has its own. Titles are
  escaped. The skip guard (`renderProjects.unchanged`) compares the projected
  payload, run id and title included.

Tests: `test/workflow-subagents-875.test.js` (on-disk layouts, full and targeted
local/remote scans, journal exclusion, linked runs, targeted deletion, cached
header reads, additive SQLite reconciliation, parent attribution, Changes
sidecars, shipped sidebar code under jsdom).

## Running subagent count (#627)

### Descriptor-backed local owners (#552)

`session-transitions.js` keeps one observation state per live descriptor
session id (`descriptorSessions`) when no owned Claude PTY supplies it; attach
clients are not owned workers.

- **Selection**: `getLiveDescriptors` (`main.js`) reads
  `cliSessionState.getSidebarDescriptors({ allWriters: true })` (the reader's
  liveness and process-identity checks). `refreshDescriptorSessions` picks the
  earliest `startedAt` (missing last, PID tie-break) regardless of directory
  order; its `encodeProjectPath(descriptor.cwd)` selects the transcript folder.
- **Triggers**: startup and descriptor status notifications reconcile the map;
  folder invalidations reuse `detectSubagentTransitions`; the settle tick (5 s)
  visits descriptor states but never reads descriptors or the process table. No
  watch or polling interval is added.
- **Failures are contained**: an unavailable reader leaves previous
  observations intact, for every caller; each scan and hydration has its own
  guard and warning, so one failure skips no later descriptor or pruning; owned
  PTY fork and /clear detection still runs. A descriptor whose scan throws is
  dropped and its identity backs off for `DESCRIPTOR_RETRY_MS` (30 s), warned
  once per identity; a replacement identity retries at once; disappearance
  clears the failure. No retry timer.
- **Release**: removed descriptors and sessions that acquire an owned PTY
  release their state. Idle descriptor callbacks skip attach clients, so no
  second observation forms. Missing descriptors release observation without
  claiming death or completing tasks.
- **Continuity**: identity holds while the folder stays the same and the
  previous and current PID/start sets overlap, so busy/idle flips, a new
  competitor or losing the oldest of several processes replay nothing, reset no
  child and emit no completion; chains of overlapping owners stay continuous. A
  folder change, a disjoint set, or disappearance then reappearance bootstraps
  anew. The CLI status cache and sidebar descriptors keep last-writer semantics
  (including "Resume anyway").
- **Re-keys**: folder invalidations reconcile again after the owned-session
  loop only when it published a re-key, before scanning descriptor states, so a
  fork or /clear taking a descriptor's id drops the duplicate in the same pass.
  A child announced earlier by the descriptor may be re-announced through
  `subagent-spawn-late` (idempotent in the renderer); if it stops growing after
  observation is dropped, no `subagent-completed` follows and the renderer's
  60 s TTL expires it.
- **Bootstrap window**: silent, but every child file gets a `STABLE_MS` (30 s)
  recheck window whatever its age (external workers can predate Switchboard and
  sit in silent tool calls); growth rehabilitates through the settle tick, an
  unchanged file settles at the end — bounded inference, not proof. Owned PTY
  bootstrap keeps its fresh-file-only window. A CLI task record sets `_cliTask`
  and removes the entry from the settle loop.
- **Hidden projects**: `getLiveDescriptors` drops descriptors whose cwd, or its
  `worktreeParentPath` (the sidebar rule, so `.claude/worktrees/<name>` of a
  hidden repository), matches local `global.hiddenProjects` through
  `projectHiddenMatcher` with `normalizeArchivedProjectPath` (separators, short
  paths), built once per refresh and applied before observation or replay. The
  parent path is normalized separately so missing child paths cannot change its
  Windows spelling. It does not use `isProjectSettingsArchived` (the schedule
  guard resolves a worktree parent after `realpath`; the sidebar rule takes it
  from the raw path). A remote hidden entry cannot hide a local
  project; other worktree layouts stay eligible. Hiding releases the state on
  the next refresh; unhiding allows fresh observation.
- **No archive-only filtering**: `get-projects` sends default and archived
  snapshots and the renderer's `showArchived`/search choose; main has no
  authoritative set of visible archived folders.
- **Replay**: first observation replays the parent transcript and discovered
  child metadata through the task worker (`onDescriptorSession`, `main.js`),
  unindexed children included; later writes use the project watcher/local
  transcript tracker. Counts still need recorded CLI agent tasks; file activity
  alone stays inferred. Projections
  are keyed by conversation session id, never the daemon job id or the attach
  client's PTY.

Tests: `test/descriptor-subagents-552.test.js`.

### The count

The parent row shows `1 subagent running` / `N subagents running` beneath its
title, same pluralized `aria-label` (`.session-subagent-count` in
`.session-info`), outside the child container so expanding, collapsing,
filtering or capping cannot hide or reduce it. Nothing renders for zero or
unknown. Inferred file/IPC activity can drive the status glyph, never the
number. Child rows and carets carry no liveness class or dot; host reachability
dots keep theirs.

- `taskRegistry.runningAgentCount(rowSessionIds(session))` counts distinct
  active `agent` ids with a `cli-task` contribution, resolving continuation
  redirects and deduplicating across merged members and adapters. Bash/shell,
  Monitor, cron, unresolved fan totals and child metadata never add to it. A
  launch can count before its transcript is indexed; primary tasks stay counted
  through silent tools; terminal records remove a task once, replays included.
- `buildSessionItem` paints it with `updateSessionSubagentCount`;
  `reflectSubagentRunningState` refreshes it, finding the merged row from any
  member id.
- Grid cards show it under the header (`.grid-subagent-count`).
  `updateGridSubagentPills(parentSessionId)` (`public/grid-view.js`) updates
  cards whose row holds the member or its continuation alias
  (`gridCardsByMember`); `gridCardRow` gathers merged members from
  `sessionItemEl(sessionId)`'s `data-merged-member-ids`, then
  `localMergedMemberRows`, before the card's own record (cards restored under the
  head member can have empty `mergedMemberIds`). Registry changes, TTL expiry
  included, refresh only the changed parent's cards via the registry `onChange`;
  `updateRunningIndicators` calls it without argument to refresh every card.
- Remote mirrors never supply a count: `refreshRemoteHeadTurns`
  (`src/main/remote/remote-index.js`, reached through `main.js`) and
  `remote-turn-tails.js` read them with `turnOnly: true`.

Tests: `test/dom-subagent-running-count-627.test.js` (real registry ingestion:
count before metadata, non-agent exclusion, completion/replay,
zero/unknown/fallback, adapter overlap, ten-minute silence,
collapsed/expanded/capped/filtered lists, merged members and redirects,
accessibility, no subagent dots while host dots stay).

## Registry-backed child state

- **Liveness comes from IPC and task records, never `activePtyIds`.** The local
  fallback signal is the `subagent-spawned`/`subagent-completed` pair from
  `detectSubagentTransitions()` (also consumed by `jsonl-viewer.js`).
- `activeSubagentsByParent` (`public/sidebar.js`) is
  `window.taskRegistry?.agentView` (plain `Map` only without a registry):
  `parentSessionId → Map<agentId, Map<source, lastSeenAt(ms)>>`, a derived view,
  not a store. It survives rebuilds and selects active children for the capped
  preview.
- `noteSubagentActivity(parentSessionId, agentId, source, extra)` is the single
  write path. The local IPC handler, `onRemoteActivityEvent`'s subagent branch
  (`remote-activity-ui.js`, source `remote-watch`) and
  `onLocalTranscriptSubagentActivity` (`local-transcript-adapter.js`, source
  `local-transcript`) all call it, so all sources share the one
  `SUBAGENT_LIVE_TTL_MS` decay of `isSubagentActive`/`pruneStaleSubagents`;
  there is no second decay.
- `reflectSubagentRunningState` updates the parent's count, `has-busy-agents`,
  icon (`paintSessionIcon`, which picks the owning local PTY, remote SSH or
  local transcript adapter and folds in the registry) and the local PTY
  agents-busy flag (`syncLocalPtyAgentsBusy`), for every parent. Attached remote
  rows keep local PTY ownership; external rows keep their adapter state.
- **Why a TTL**: `detectSubagentTransitions()` only scans `!exited` sessions, so
  a parent PTY dying first means no `subagent-completed`. `pruneStaleSubagents()`
  runs at the top of every `renderProjects()` and from the one-shot TTL timer —
  never a polling interval (ADR 0002,
  `docs/decisions/0002-discrete-steps-sidebar-animations.md`: no steady-state
  cost).
- **The grid shares the registry** (count and selected-head activity) and has no
  lifecycle listener, map or TTL timer; painting a card cannot change task
  state. Sidebar fallback expiry is the sole TTL owner; primary tasks survive
  silence. `test/dom-grid-sidebar-prune-collision.test.js` pins that ownership
  and that loading the grid does not shadow the sidebar prune function.
- `test/dom-sidebar-subagent-running.test.js` pins registry activity and the
  parent projection.

## CLI task lifecycle and shared registry (issue #624)

`public/task-registry.js` is the keyed task model of the task-record worker and
its renderer snapshot (`window.taskRegistry`); sidebar, adapter projection and
grid read it.

**Agents**
- An assistant `Agent` tool-use opens a provisional task; a correlated
  structured `async_launched` result swaps in `agentId` without ending it; a
  synchronous Agent ends on its matching result.
- Validated child `.meta.json` `toolUseId` links a synchronous call to its
  concrete agent before the result (no duplicate identities).
- Snapshots retain terminal ids: late transcript growth and IPC heartbeats
  cannot revive a completed task.
- A later `SendMessage` to a known agent reopens it until its next terminal
  notification. Overlapping sends share a reopen group until all results
  arrive; it rolls back only if every result has `is_error=true`. A terminal
  notification clears the group, so a failed older send cannot undo a newer
  reopen. Sends to running agents take no rollback ownership.
- Agent and SendMessage calls keep main's unbounded correlation; ending an
  agent scans no call correlations.

**Task notifications**
- A user `<task-notification>` envelope needs `origin.kind=task-notification`;
  the `attachment` copy (type `queued_command`, string `prompt`) needs an absent
  origin (older CLIs) or kind `task-notification`.
- One strict anchored parser for both: exactly one task-id, a terminal status
  (completed, failed, stopped, killed), a matching output filename when present
  (a stopped one may omit it). With a tool-use-id it must correlate with the
  launch; without, it must name a known agent or Bash task.
- Aggregate stopped envelopes without tool-use-id or output file end every
  listed known agent or Bash task; unknown ids and other kinds are ignored, as
  are Monitor envelopes without a terminal status.
- Assistant text, tool output, quoted XML, partial envelopes, unrelated ids and
  unknown statuses never complete a task. These records are an undocumented CLI
  interface, not authentication of user content.
- Notification tool ids are opaque strings (Monitor inner ids included), not
  restricted to an Agent `toolu` prefix.

**Background Bash (#791, #800)**
- A `bash` task opens only for a successful user result with exactly one
  tool-result block and a `backgroundTaskId` matching `/^[a-z][a-z0-9]+$/`,
  without `agentId`, paired with a `Bash` tool-use whose input has
  `run_in_background: true` or whose result has `backgroundedByUser === true`
  (Ctrl+B) or a finite `timedOutAfterMs`. `backgroundEndsWithFinalResponse ===
  true` is refused (no notification can follow). Monitor results use `taskId`
  and open no Bash task. Foreground Bash opens nothing, publishes no revision
  and uses no shared deduplication slot.
- Bash tool-use ids go to the call table without using the shared pending
  queue. Launch, shell and stop calls have their own table (`shellCalls`),
  bounded oldest first on insertion and rekey; ending a Bash scans only it.
  Processed launch records are removed or replaced by shell correlations; stop
  correlations are released on success and error.
- Results read before their tool-use wait in `shellResults` (cap
  `Math.min(256, maxEntries)`, evicted-call results included; merged and bounded
  on rekey, cleared on owner death, never using Agent pending capacity).
  Deferred replay picks the map by tool name; paired results failing admission
  are consumed.
- Bash-only entries and shell stops use their own deduplication set
  (`shellSeen`, bounded by `maxEntries`, merged/bounded on rekey, cleared on
  owner death). The agent set admits exactly what main admits, agent
  notifications included; a notification whose task, tool-use id or result
  belongs to a known shell uses the shell set. Deferred Bash results leave their
  set before replay; background Bash results replay-key on their tool-use id
  (Agent keys unchanged); a replayed Bash call is skipped while its result key
  is retained, unless a deferred shell result still needs it.
- A Bash task ends on a matching terminal notification (queued attachments and
  aggregate stops included), a successful TaskStop/KillShell on it, owner death
  or terminal job evidence. The descriptor's process start time travels main →
  client → worker; a newer owner ends older transcript Bash tasks and blocks
  their replay by tool-use time, even when the result is newer. Rekeying carries
  the latest owner start time.
- Early terminal notifications wait by tool-use id in the bounded pending queue
  or — for a known shell's tool-use id or a shell-shaped task id — in
  `taskNotifications` (cap `Math.min(256, maxEntries)`), which cannot evict
  deferred launch results or Agent completions; merged/bounded on rekey, cleared
  on owner death, consumed when the shell opens at its tool-use time. Known
  tasks consume task-id notifications directly. Completion correlations are
  released when the shell turns terminal (early completion and rekey merges
  included); late notifications for a terminal shell are consumed without a
  pending entry. A tool-id notification whose correlation was evicted can still
  end a known Bash task by task id; agents still need their correlation.
- Ctrl+B and timeout admission publish a newer revision, so a renderer that
  applied the previous snapshot still gets the background state.
- These tasks feed the snapshot's background-work boolean (with validated
  in-flight Bash, Monitor and cron evidence), never an agent count or the violet
  working spinner. With no end in the transcript, the static background glyph
  stays until the owner exits or is replaced; a same-owner rekey (e.g. /clear)
  is no end evidence; no TTL guesses completion.

**Reading transcripts**
- `task-records-client.js` sends coalesced invalidations to the worker;
  `task-transcript-reader.js` reads bounded async chunks, keeps incomplete JSONL
  and UTF-8, deduplicates replay, resets on replacement/truncation. A same-size
  mtime update keeps the cursor when its 128-byte boundary still matches (the
  validated mtime is saved). Replacement = BigInt device/inode/birth-time
  identity plus nanosecond mtime ([session-state.md](session-state.md) has the
  NTFS reasons). Parsing and replay stay off the Electron main thread; verified
  top-level watcher events enqueue reads even when a PTY owns the session.
- Renderer bootstrap seeds indexed parent transcripts and cached child metadata
  for positively live local owners, off main, recovering old open tasks without
  a fresh write; historical owners and remote mirrors are excluded. Remote
  activity is fallback evidence only; there is no remote primary feed.
- Continuation files get their own cursor; continued-in records rekey task/tool
  correlations and later old-id completions route to the current id. /clear and
  fork re-keys move tasks without redirecting future notes or owner death.
- Redirects, pending results/notifications and seen ids drop their oldest beyond
  2048 (`maxEntries`); pending and seen are cleared on owner death; the client
  caps its redirects at the same bound.

**Snapshots**
- Applying a snapshot emits one change after all tasks and owner fields;
  ending an already terminal task at the same or an earlier time is a no-op.
- Each change reflects the parent once (count, tint, icon, local PTY
  agents-busy); grid and Agents views refresh from it. Repeated notes refresh
  source timestamps without a revision unless a source or subagent type changes.
- Job polling keeps its freshness watermark but emits only on a projected
  change; the Agents sidebar skips identical evidence, while new metadata
  timestamps still refresh its tooltip. Terminal owner cutoffs stay
  authoritative and propagate when advanced.
- `test/task-registry-storm-667.test.js` covers these shapes and polling
  idempotence.

**Jobs and owners**
- `src/main/bg-agents/bg-agents-roster.js` normalizes task evidence through
  `task-records.js`, keeping its short-job-id → session-UUID map. Valid fan
  entries and in-flight evidence feed the worker; missing/invalid evidence keeps
  unresolved tasks. A validated terminal job state or an owned PTY exit ends
  tasks.
- Confirmed cached descriptor PID death feeds the worker, after the descriptor
  batch so a live replacement wins. `ownerAlive` is sent only when the
  PID/start identity changes or reappears; repeated live sightings leave
  revisions unchanged. Resumed-owner evidence re-enables new fallback ids while
  terminal tombstones stay.
- Attach transport loss, missing descriptors and unavailable files are not
  owner death.
- Worker failure keeps the last snapshots and settles later reads as
  unavailable — never an authoritative empty set; an app restart restores the
  feed.

**Primary vs fallback**: the stability ladder (`STABLE_LADDER_MS`
30 s/120 s/300 s) and the renderer's 60 s expiry apply only to fallback
evidence. `cli-task` has no silence deadline, and a primary record suppresses
the file-stability verdict (`hasTaskRecord` in `detectSubagentTransitions`).
Source releases stay independent ("PTY cleanup provenance"); an explicit primary
completion clears overlapping fallback contributions at once, on sidebar and
grid.

**Tests**: `test/fixtures/cli-tasks-2.1.296.json` sanitizes observed launch,
notification, job and child `toolUseId` formats (its synchronous result is a
contract fixture: no live sample exists); format tests cover the consumed
fields. Live canaries read CLI files read-only and never launch the CLI; the
notification canary scans the newest 200 transcripts across all folders (both
no-tool-id terminal variants; monitor events and ambiguous aggregate stops
ignored) and checks every aggregate id. A canary skip is not validation.
`test/task-lifecycle.test.js` covers replay, worker delivery, source overlap,
out-of-order records, jobs, rotation and owner death; renderer and settle-tick
regressions cover ten-minute silence and immediate completion. No suite
launches Electron or a CLI session.

## Attribution across sources (issue #247)

A subagent write reaches the renderer on its parent's existing channel,
discriminated by `kind`, never as a second IPC event.

Remote and local subagent rows share one type label:

- **The type label reads `session.subagentType` unconditionally** in `buildSubagentItem()` (no `remoteAlias` branch); `readSubagentMeta()` fills it identically for local and mirrored files and `buildProjectsFromCache()` projects `subagentType: row.subagentType || null`. A remote row showing `sub` means its `.meta.json` sidecar has not mirrored yet ([session-cache.md](session-cache.md), "Remote hosts — meta.json sidecars"); it fills in once the sidecar arrives and the transcript is re-reported dirty. Pinned by the first test of `test/dom-sidebar-remote-subagent-attribution.test.js`.

`subagentParentFromParts(parts)` takes a split path (`[folder, ...rest]`, the
shape of a `fs.watch` filename or a mirror's rel path) and returns
`{ parentSessionId, agentId }` for every subagent layout `classifyTranscriptPath`
accepts — `subagents/`, legacy and workflow — and `null` for a top-level
transcript or anything else. `test/subagent-attribution.test.js` pins both
ordinary layouts and the null cases (swapping the parent segment turns two
tests red).

Each main tracker uses it as a **fallback** after its top-level check:

- **`local-transcript-activity.js`** — `record(parts)`:
  `sessionIdFromWatchParts` first, then `subagentParentFromParts`. Dropped if
  `hasPty(parentSessionId)` (`detectSubagentTransitions()` owns that parent; no
  double feed). Otherwise coalesced by `(parentSessionId, agentId)` in its own
  namespace, same `ipcMinMs` throttle, sent as
  `{ parentSessionId, agentId, at, kind: 'subagent' }` on
  `session-transcript-activity`.
- **`remote-activity.js`** — `record(alias, rel)`: `sessionIdFromRel` first,
  then `subagentParentFromParts` on `rel.split('/')`; no `hasPty` gate. Coalesced
  by `(alias, parentSessionId, agentId)`, sent as
  `{ alias, parentSessionId, agentId, at, kind: 'subagent' }` on
  `remote-activity`. `onActivity` delivers leading and trailing payloads and
  `main.js` sends only through it (no duplicate leading IPC); a consumer of the
  synchronous return value alone gets leading events but must pass the callback
  for trailing ones.

**Local verification (#621, #622)**: a child transcript's identity, size and
write mtime are verified before it can emit. Initial old files and unchanged
notifications stay quiet. A nonempty first sighting with write mtime ≥ tracker
creation − `FIRST_WRITE_MTIME_ALLOWANCE_MS` (2 s) is activity, a new child's
first write included. Later growth or advancing mtime must pass async
handle/path metadata verification, with no content read. Monotonic writes racing
the check keep the baseline and pending delivery and request a dirty retry;
replacement, truncation and open/stat failures invalidate without spawn or
completion. `record()` makes at most two attempts; a still-dirty file gets one
deferred recheck through the injected scheduler after `DIRTY_RECHECK_DELAY_MS`
(25 ms), replaced by any earlier notification, so a settled burst is checked
without a later event. Trailing delivery waits for dirty verification, so the
recheck cannot duplicate it; the last validated update in a throttle window is
delivered after reverification; distinct children have distinct throttle keys.
Bounds and evidence limits: [session-state.md](session-state.md), "Verified
watch notifications".

**Renderer**: each adapter's `on*ActivityEvent` branches on
`payload.kind === 'subagent'`, calls `noteSubagentActivity`, applies
`subagentSpawned` to the **parent's own persistent state**
(`localTranscriptState` / `remoteState`), and arms a **separate** 20 s decay
timer (`localTranscriptAgentsDecayTimers` / `remoteAgentsDecayTimers`, distinct
from the busy-decay timers so neither clobbers the other) that applies
`subagentCompleted({stillActive:false})`. Silence means the subagent stopped
writing, not that it finished (same posture as `armReady:false`,
[session-state.md](session-state.md)). `localTranscriptPtyTakeover()` clears
both timers.

`applyStateClasses(sessionId, snapshot)` (`session-activity-dom.js`) writes
`has-busy-agents` from `snapshot.agentsBusy`, not from the winning icon rung
(`agentsBusy` never wins while `busy` is active — [session-state.md](session-state.md),
"The slot's CSS keys on its own rung class alone"); with no higher rung the
slot shows `session-icon--agents-busy` as for a local-pty parent.

**Surviving a re-render**: `buildSessionItem` calls
`setHasBusyAgents(item, parentHasActiveSubagent(session.sessionId))` on every
`renderProjects()`. `parentHasActiveSubagent()` reads the registry view; only
when `window.taskRegistry.known(parentSessionId)` is false does it consult
`remoteSessionStates.get(id).snapshot().agentsBusy` and
`localTranscriptStates.get(id).snapshot().agentsBusy` (each behind
`typeof … !== 'undefined'`), the source of truth rather than a duplicate map —
so a remote re-render inside the 20 s window keeps the tint. A known parent with
no active child returns false. Those identifiers and `parentHasActiveSubagent`
are in `rendererCrossFileGlobals`. Pinned by
`test/dom-sidebar-remote-subagent-attribution.test.js` and the acceptance test
in `test/remote-session-adapter.test.js` (live event → `has-busy-agents` +
`session-icon--agents-busy`; decay clears both).

### PTY cleanup provenance (issue #623)

`noteSubagentActivity` keeps one timestamp per source per agent (`local-ipc`,
`attached-ipc`, `local-transcript`, `remote-watch`, `cli-task`, future job
sources); an agent is tracked while any exists. The 60 s TTL expires each
fallback source separately; `cli-task` never expires. The shared timer targets
the earliest fallback deadline (`taskRegistry.oldestFallback()`).

- IPC for a daemon attach (`openSessions.get(id).attach`) is tagged
  `attached-ipc`, owned PTY IPC `local-ipc`. Both come from one main watcher: a
  heartbeat refreshes only the IPC sources already present, even if the entry
  became an attach or vanished; completion releases both. A released IPC source
  is never resurrected by a heartbeat while another source tracks the agent.
- `updateRunningIndicators` diffs previous and current PTY sets and cleans only
  local ids that were attached and disappeared, rendered or not; an unrelated
  tab change never cleans an external row or an unattached merged member.
  `localTranscriptPtyTakeover` runs only for newly attached members, outside the
  DOM scan. Ownership uses `rowSessionIds`/`sessionItemEl`, no head selector.
- `dropLocalPtySession` (`public/session-activity.js`) removes `local-ipc`
  evidence, then purges only that adapter's state, repainting from surviving
  transcript/remote state and task evidence. A daemon attach's transport ending
  does not clear `attached-ipc`: after the tab closes, those agents stay through
  correlated CLI task records, else for the 60 s TTL. SSH detach keeps the
  remote adapter's handoff; a confirmed remote stop uses the all-source
  `clearActiveSubagentsFor`.
- Rekey moves source contributions (matching sources merged by latest
  timestamp) with the PTY activity state.

`test/dom-pty-cleanup-provenance.test.js` runs the shipped app functions via
`test/app-source.js` with the real sidebar and adapters: unrelated tab changes,
overlap, completion, owned exit, daemon/SSH detach, merged members, hidden rows,
rekey and late heartbeats.

### Bounded activity retention (#622)

- **Local tracker**: ≤ `maxFiles` (4096) baselines, least recently observed
  first, expiring after `baselineTtlMs` (5 min idle); pruned on `record()` and
  `stats()`, stopping at the first unexpired one. A file failing verification is
  forgotten. Eviction and errors release its throttle entry, pending delivery
  and deferred check; `dispose()` clears everything. Eviction is global, not
  per parent.
- **Tombstones**: the first-write floor stays creation − 2 s, also for unseen
  files arriving after another baseline expired. Forgotten files keep a
  tombstone (last verified write mtime, floor = forgetting time − 2 s); a
  re-observation emits only if its mtime passes the tombstone and both floors,
  else it rebaselines quietly; later verified growth is activity. Tombstones are
  removed on save and capped at `maxFiles` in forgetting order — after eviction
  the ordinary first-sighting rule applies.
- One pending payload and timer per identity; alternate layouts of the same
  `(parent, agent)` share it.
- **Remote tracker**: ≤ `maxEntries` (4096) identities, least recently observed
  first, idle-pruned after `decayMs` (`DEFAULT_DECAY_MS`, 20 s). One trailing
  payload per identity, carrying the last `at`, survives to the throttle
  boundary without a new event, kept until delivery or eviction; top-level
  liveness still expires by observation time. Disposal cancels timers and runs
  at app shutdown.
- Capacity eviction can drop a trailing payload in either tracker; identities
  never overwrite each other's payload. No completion channel is throttled, and
  the trackers add no lifecycle detection or full-sidebar refresh.
- At `DEFAULT_IPC_MIN_MS` (1 s) delivery is ≤ 2 messages/s per identity;
  children have independent budgets (no cross-identity cap or per-parent
  batching).

Tests: `test/local-transcript-activity.test.js`, `test/remote-activity.test.js`,
`test/main-local-transcript-wiring.test.js` (shipped watcher callbacks through
IPC, controlled timers), `test/dom-sidebar-remote-subagent-attribution.test.js`
(real tracker output into `activeSubagentsByParent`, sources released
independently; IPC completion keeps tracker-only evidence).

## Not resurrecting finished subagents

`agent-<id>.jsonl` files are never deleted, so every rescan re-sees the whole
history. `detectSubagentTransitions()` rescans when the `subagents/` mtime
moves, the workflow stamp changes or the last listing was empty — which a new
subagent causes. The rules:

- **A CLI task record bypasses mtime inference** (`hasTaskRecord`), old open
  tasks included.
- **Fallback bootstrap never announces.** Every other file at a session's first
  scan is recorded `completed: true`, no IPC. Owned subagents died with the
  previous process (Switchboard owns their PTYs); a restored session's agents
  write after bootstrap. Descriptor-backed sessions keep a window for every
  file. No synthetic bootstrap spawn exists; the renderer tolerates a
  `_bootstrap` field.
- **After bootstrap a first sighting is a spawn only if fresh**: older than
  `FRESH_SIGHTING_MS` (60 s) → `completed: true`, no `readSubagentMeta()`, no IPC.
- **That verdict is reversible**: the entry keeps a `_recheckStart` window, is
  `statSync`'d each pass, and an advancing mtime rehabilitates it (`completed`
  false, withheld `subagent-spawned` sent, `[subagent-spawn-late]`). The window
  closes after a full motionless window (`_recheckMs`, else `STABLE_MS`); then
  the entry is skipped (`known.completed && !known._recheckStart`).
- **Owned bootstrap opens a window only for fresh files**; older ones freeze
  outright (a window over all history would cost a `statSync` per file per
  flush). Descriptor-backed sessions recheck full history once. A wrong
  PTY-ownership assumption then yields a late spawn, not a permanent blind spot.
- **`knownSubagents` forgets an agent only when its file leaves the disk** (GC
  only on a changed listing); dropping a completed entry while its file remains
  would re-announce a historical agent. The map is bounded by the directory.
- **A heartbeat refreshes an agent already tracked; it never creates an entry.**
  `subagent-spawned` with `payload._heartbeat` refreshes only IPC sources already
  present in `public/sidebar.js` (the shared IPC owner), so it cannot revive an
  agent that completed, was TTL-pruned or was cleared by
  `clearActiveSubagentsFor()` (traced `heartbeat-for-untracked-agent`).
- **A fork/resume re-key** (`detectSessionTransitions`) moves scanning to the
  new `realSessionId` directory and clears `knownSubagents`, `_prevDirMtime` and
  `_subFileList` so it bootstraps fresh.

The settle tick visits completed-but-falsifiable bootstrap entries without a
watcher event and cannot wake them: rehabilitation needs a moved mtime.
`test/subagent-settle-tick.test.js` asserts no IPC past the window for a
bootstrap file, and exactly one late spawn when it grows mid-window.

### Trace history and lifecycle (#630)

- One `subagent.history-summary` per bootstrap scan that reached the listing
  (zero history: `newestAgeMs:null`), counting files frozen without a window
  (owned session, ≥ 60 s) and their minimum age. Files keeping a window at
  bootstrap (fresh, or any descriptor-backed file) emit
  `subagent.bootstrap-candidate`.
- Later stale sightings emit `subagent.assumed-finished`, growth
  `subagent.rehabilitated`, spawn/heartbeat/reannounce `subagent.spawned` (with
  `kind`); all with `source:transcript-mtime`, `confidence:inferred`; the
  summary uses `confidence:historical`. Neither summary nor candidate sends IPC.
- `task-records-client.js` traces an agent's open → terminal change between
  consecutive snapshots as `subagent.completed`, `source:cli-task`, registry
  `at`: `reason`/`cause` `owner-death`, `confidence:inferred` when that snapshot
  advanced `ownerDiedAt`, else `cli-task-terminal`, `confidence:explicit`.
  Initial terminal replay and duplicate terminal snapshots are silent.
- All of it runs under `TRACE.on` with no extra scan, timer, lifecycle change or
  retained map; enabling diagnostics later replays nothing. Categories:
  `docs/activity-trace.md`.

### What is guaranteed, and what is not

- A static historical file never spawns; an agent still writing is picked up —
  late at worst, never lost.
- A restart is quiet: an agent that finished just before it does not return as
  running.
- Not guaranteed: an agent silent past its stability window mid-run (a long
  tool call) can be declared finished; the renderer's 60 s TTL has the same
  shape. True liveness comes from the parent process or CLI task records, not
  mtime.

## The liveness signal needs a clock of its own

The projects flush (`main.js:startProjectsWatcher`, a 500 ms debounce re-armed
per event, no `maxWait`, no fallback poll) only runs when files change, so it
cannot see a file **stop** changing. Hence:

- **Settle tick** (`armSubagentSettleTick`/`runSubagentSettleTick`,
  `SETTLE_TICK_MS` 5 s) rescans owned and descriptor sessions holding an
  unsettled entry (`hasUnsettledSubagents`: not completed, or an open window;
  `_cliTask` excluded), skipping exited, plain-terminal and attach sessions. It
  arms only when something is unsettled, re-arms from its sweep, stops when all
  have completed **and** closed their window; `unref()`'d. Open windows count
  as unsettled on purpose (else they close only on another file's write).
  Arming is guarded in `armSubagentSettleTick` and in the sweep;
  `test/subagent-settle-tick.test.js` asserts a settled session arms nothing.
- **Heartbeat**: while a file grows, `subagent-spawned` with `_heartbeat: true`
  at most every `HEARTBEAT_MS` (20 s).
- **Stability completion is falsifiable**: after a stable window (`_stableMs`,
  default `STABLE_MS` 30 s) the entry completes, `subagent-completed` is sent,
  and a `LIVE_RECHECK_MS` (5 min) window opens (`_recheckMs`); renewed growth
  rehabilitates and re-spawns. This reversibility is what makes the tick safe.
- **The window widens on each rehabilitation of a stability completion**:
  `STABLE_LADDER_MS` 30 s → 2 min → `MAX_STABLE_MS` 5 min (`nextStableMs`,
  carried as `_stableMs`), converging instead of blinking. Assumed-finished
  entries never widen; `_recheckMs` (set only by a stability completion) is the
  discriminator, guarded by the bootstrap reversibility tests in
  `test/session-transitions.test.js`.
- **Re-announce after the TTL**: when the growth branch finds the agent unseen
  for ≥ `SUBAGENT_LIVE_TTL_MS`, it sends a **real spawn, not a heartbeat**
  (`kind: 'reannounce'`), since the renderer ignores heartbeats for untracked
  agents. Safe: completed entries never reach that branch, TTL-pruned ones should
  revive, dead parents are never scanned.

### One TTL, one definition

A renderer TTL shorter than main's re-announce threshold makes a silent,
permanent blackout (the renderer has pruned while main sends refused
heartbeats); the other direction is harmless. `public/subagent-timing.js` is
the single definition, dual-mode like `public/shortcuts.js` and
`public/terminal-manager.js` (classic `<script>` plus a
`typeof module !== 'undefined'` export footer). All three contexts must keep
working:

- **main** — `require('./public/subagent-timing')` from `session-transitions.js`;
  `public/**/*` is in electron-builder's `files`.
- **renderer** — `<script src="subagent-timing.js">` in `index.html` before
  `grid-view.js` and `sidebar.js`. A top-level `const` is global-*lexical*, not on
  `window`: `window.SUBAGENT_LIVE_TTL_MS` is `undefined`, so never verify the
  wiring that way.
- **jsdom** — harnesses evaluating `sidebar.js` must evaluate
  `subagent-timing.js` first. The grid reads no timing constant; grid harnesses
  load the shipped session state and activity projection scripts first.

`eslint.config.js` lists the constant in `rendererCrossFileGlobals` and gives
the producing file its own block switching that global `off` (else
`no-redeclare`).

### The renderer safety nets had no clock either

`pruneStaleSubagents()` alone would run only on render, missing the idle case.
`scheduleSubagentTtlTick` arms one one-shot timer **at the oldest fallback
contribution's deadline**, never an interval: one wakeup per TTL period while
fallback agents exist, none otherwise. `runSubagentTtlTick` reflects only
entries tracked before the prune that are no longer active (ADR 0002).

Delay = `Math.max(1, oldest + SUBAGENT_LIVE_TTL_MS + 1 - Date.now())`. The prune
releases on a strict `at < cutoff` (`cutoff = Date.now() - TTL`), so survivors
already give `>= 1`; the `+1` keeps a boundary tick off `setTimeout(0)`, and
`Math.max` is a second guard. Both stay; the test pins `delay >= 1` and asserts
the armed `delay`, so an interval or inverted sign fails.

These nets are a backstop. `test/subagent-settle-tick.test.js` and
`test/dom-subagent-ttl-tick.test.js` pin both halves; the DOM test substitutes
`window.setTimeout` and fully replaces `Date.now()`, never waiting on the wall
clock (`docs/activity-trace.md`, "Testing the async prune path"). Renderer
integration tests confirm sidebar and grid share one agent set and that primary
completion clears fallback evidence on both.

## Subagent children inside a slug group (issue #128 ask 4)

- `appendSubagentChildren()` is module-scoped, shared by `buildSessionsList` and
  `buildSlugGroup(slug, sessions, subagentIndex, …)`, which calls it from all
  three loops (promoted, "+N more" rest, all-sessions branch), so schedule
  reruns sharing a slug (`src/main/schedules/schedule-runner.js:createScheduleSession()`)
  keep their children.
- **Slug-group orphan-detection fix**: a slug-group `<div>` has no
  `dataset.sessionId`, so orphan detection is never built from rendered
  elements; it reads parent ids from `project.sessions` ("A hidden parent is not
  a missing parent").
- **Queries scoped to a slug group must exclude subagents**: nested items carry
  `session-item`, so "Archive all sessions in group" (`.slug-group-archive-btn`
  in `rebindSidebarEvents`) uses `.session-item:not([data-subagent])`. Every new
  slug-group query needs that guard; it is not automatic.
- `test/dom-slug-group-subagent-nesting.test.js`.

## `project.sessions` carries subagents

`buildProjectsFromCache` groups **every** row by `projectPath`, subagents
included (same `folder`/`projectPath` as the parent, `parentSessionId` set):
`project.sessions` is a flat list of parents *and* children. Every consumer
drops `s.parentSessionId` rows itself:

- `processProjectSessions` gives the full list to `buildSubagentIndex`, then
  filters `allSessions.filter(s => !s.parentSessionId)`;
- `getTotalCounts` (`session-index-store.js` via `db.js`) counts
  `WHERE parentSessionId IS NULL AND mergedIntoSessionId IS NULL`;
- the header's "Archive folder" button (`.project-archive-btn`,
  `archiveProjectFolder`) takes `!s.parentSessionId && !s.archived` sessions of
  the folder and its worktrees, so its prompt counts top-level sessions only and
  never archives or stops a subagent;
- the status bar's `N sessions` (`renderDefaultStatus`, `public/app.js`).

`test/dom-project-archive-all.test.js`.

### A subagent follows its archived conversation

(Older pointers say "A subagent follows its archived parent".) Archive and
Unarchive write every conversation part together (compaction mirrors and the
live background head included); subagent metadata is untouched.
`buildProjectsFromCache(false)` hides a subagent only when all parts of the
conversation owning its `parentSessionId` are archived, using the same mirror
and live-background membership map for row metadata; `(true)` keeps them.
Unarchiving any part shows the conversation again. A missing parent with only
stale archived metadata leaves its subagent for Orphan subagents; a proven
background head without a cache row joins the same union. No archive flag is
copied to the subagent.

`test/dom-archived-parent-subagents.test.js`, `test/conversation-metadata-564.test.js`.

### Subagents of merged parts (#564)

Merged parts are proven linear continuation chains and compaction mirrors (ids
from the continuation rollup). `buildSubagentIndex` maps each top-level row's
own id, `mergedMemberIds` and `headSessionId` to the row's id before indexing,
so a child of any part renders in that row's container (schedule groups
included) and follows the conversation's archive state. The child keeps its
original `parentSessionId` for transcript access and activity. A parent absent
from every row's parts still yields an orphan; a filtered-out row keeps its
children hidden. Search keeps a merged row when any part matches (a later
part's subagent included), and `refreshSidebar` uses the same ids to keep the
project. `test/dom-sidebar-merged-search-subagents-5644.test.js` (`sub:b:1` in
row `a`'s container).

### A hidden parent is not a missing parent

The orphan pass of `buildSessionsList` takes parent ids from `project.sessions`
(`topLevelIds`, built in `processProjectSessions`), not rendered elements. The
starred, running and today filters hide top-level rows without removing them
from `project.sessions`, so a hidden parent's subagents hide with it; only a
parent absent from the payload makes an orphan.

Search: `refreshSidebar` (`public/app.js`) narrows `project.sessions` with
`narrowSessionsToSearch(sessions, matchIds)` (`public/sidebar.js`), which keeps
matches, their merged-part ids, and the parents of matching subagents, so a hit
renders under its non-matching parent. A subagent whose parent is not in the
project's sessions stays an orphan.

`test/dom-sidebar-filtered-parent-subagents.test.js`.

### The project-survival guard

After an archive, `project.sessions` can hold only orphan subagents: `filtered`
(top-level) is empty, the array is not, and without a guard
`processProjectSessions` returns `null` and the project — header and orphan
bucket (inside `buildSessionsList`) — vanishes. The guard is
`keepForOrphanSubagents = subagentIndex.size > 0 && !showStarredOnly &&
!showRunningOnly && !showTodayOnly`; with `filtered` empty every indexed
subagent is an orphan and renders under a surviving header.

- The three filters are load-bearing: otherwise each would resurrect every
  project owning a subagent (subagents never satisfy them).
- Search is deliberately **not** excluded: a hit inside a subagent transcript
  puts the subagent's row id in `searchMatchIds`; `refreshSidebar` has already
  dropped projects without a matching session (or kept them as
  `_projectMatchedOnly`) and narrowed the rest, so a non-empty `subagentIndex`
  means a subagent is the match. The orphan bucket is forced open
  (`expanded = searchMatchIds !== null || …`).
- An empty project directory still renders (`subagentIndex.size === 0`), a
  filtered-out project still hides, `_projectMatchedOnly` short-circuits first.

`test/dom-sidebar-search-subagent-hits.test.js` (one test per guard clause,
including `showStarredOnly`), `test/dom-project-archive-all.test.js`.

## Capped subagent lists

A parent's children and a project's orphan bucket render, by default, the
**union** of every subagent with `isSubagentActive(parentSessionId, agentId)`
and the `SUBAGENT_PREVIEW_COUNT` (10) most recent by `modified`
(`splitSubagentsForPreview`). The rest is **not built**: only a `+ N more`
toggle (`appendSubagentRestToggle`). The union is deliberate — a long-running
agent whose transcript went quiet keeps its row, which a recency cut would drop.
Order is unchanged; only membership is. `appendSubagentRows` splits workflow
children first; each workflow has its own preview.

The toggle builds the rest in place, removes itself, and records the list in the
`expandedSubagentRest` `localStorage` set (`p:<parentSessionId>`, `o:<projectStateKey>`); the
next render reads it *before* splitting, so the expansion survives morphdom —
like `expandedSubagents` and `orphanExpanded:<projectStateKey>`, including the
one-shot GC (`_gcExpandedSubagentsOnce`) dropping `p:` entries whose group left
`sessionMap`.

- **The toggle's payload cannot live in its closure**: morphdom keeps the old
  element on matching ids (`getNodeKey`), so the rest lives in the module-level
  `pendingSubagentRest` map keyed by toggle id, cleared at the top of
  `renderProjects` and refilled by each build.
- **An active search bypasses the cap** (`searchMatchIds !== null`): every row
  left after narrowing is a hit.
- A collapsed caret still builds its preview rows.
- "Active" is `isSubagentActive` alone. `attentionSessions`,
  `responseReadySessions` and `sessionBusyState` never hold a subagent id, so no
  other indicator can be capped out of view — a property of current wiring, not
  an enforced invariant.

`test/dom-subagent-list-cap.test.js`.

## Live tail of an expanded Agent block

Expanding a parent's `Agent` block in the viewer calls `list-subagents`, picks
the child with matching description and type (by position among equal matches),
reads it with `read-subagent-jsonl` and renders it nested. If the child is in
the viewer's `liveSubagents` set (fed by `subagent-spawned`, emptied by
`subagent-completed`), it calls `start-subagent-watch`: main seeks to EOF,
watches with `fs.watch` (10 s poll only if the watch cannot attach), coalesces
appends for 300 ms and sends only new lines as `subagent-watch-event`, routed by
`data-subagent-watch-key` with a "live" mark. Collapse, the child's completion
and `drainViewerWatches()` call `stop-subagent-watch`.

## Subagent groups during a search (#1255)

During a search a subagent group opens on its own when a child is a hit
(`holdsSearchHit`). A caret click is remembered per group for that search only
(`searchGroupChoices`), never in the persisted set; a new search clears it.
Search-open carets and containers carry `data-search-open`, so the morph does not
keep their previous open state.

## If you change this, also check

- `eslint.config.js` `rendererCrossFileGlobals` — every new renderer-global function (e.g. `showSubagentTranscript`, `drainViewerWatches`, `noteSubagentActivity`) or lint fails on `no-undef`
- `test/dom-subagent-transcript.test.js` — routing branch and transcript render
- `test/dom-sidebar.test.js` — orphan group rendering
- `test/session-transitions.test.js` — spawn/complete/heartbeat lifecycle and the resurrection guards
- `test/dom-grid-subagent-pills.test.js` — IPC handler arity
- the `item.onclick` routing branch in `rebindSidebarEvents` — the one-line decision the feature rests on
