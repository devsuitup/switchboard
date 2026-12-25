---
covers:
  - "cache-effects.js"
  - "db.js"
  - "folder-index-state.js"
  - "session-index-commands.js"
  - "session-index-store.js"
  - "session-index-writer-client.js"
  - "session-index-writer.js"
  - "workers/session-index-writer.js"
  - "src/main/projects/project-delete-writer.js"
---

# Session index writer — ADR 0004 slice 1b, step 1

Purpose: keep session-index mutations in one worker while readonly consumers remain responsive.
Architecture: [ADR 0004](../../docs/decisions/0004-session-index-single-writer.md).

- One writable WAL connection belongs to the Node writer worker; main retains a readonly connection for synchronous
  reads. Projects, search and file-list reads also use `workers/projects-query.js`, `workers/search-query.js` and
  `workers/file-lists-query.js`. General recovery of unknown writes is not provided.
- Deletion completion/readback notifications carry `{operationId, expectedProjectEpoch, committedRevision}` as their
  second argument. Restart readback permits consumer deduplication and rejection of older epochs; delivery identity is
  not a durable ACK or a once-across-restarts guarantee. See [project-delete.md](project-delete.md).

## Consumed-request journal (#380 S1b1/S1b2)

- Journal priority applies only between units. `replaceSessionMetrics` atomically replaces a session’s metric rows;
  never split it without a publication protocol. An oversized unit can exceed `chunkWallTimeMs` and the SQL target
  because synchronous SQL cannot be interrupted.
- The client measures enqueue → ACK/settlement, not just writer queue time. Journal-only `timing` contains worker
  receipt, first-start and finish stamps; main stamps enqueue, post and ACK. `journalWaitWarnMs` is 200 ms: at/above it,
  one warning reports total plus main queue, to worker, worker queue, worker run and ACK spans; missing phases print
  `n/a`. Below it, nothing logs; no submitted trigger means no measurement. The warning format is
  `[session-index-writer] journal command <name> waited <total> ms (main queue <a> ms, to worker <b> ms, worker queue
  <c> ms, worker run <d> ms, ack <e> ms)`.
- `writerClock` uses `performance.timeOrigin + performance.now()` on both threads. Normal journal completion costs four
  client and three worker timestamp reads; other commands do not collect journal timestamps. Correlate ACK delay with
  `main.loop` (`maxMs`/`p99Ms`): enable Debug Mode in Settings → Advanced → Diagnostics with
  `SWITCHBOARD_MAIN_LOOP_HISTOGRAM=1`; see `docs/activity-trace.md`. Main queue is enqueue→post (not ready or 32 in
  flight); transit is post→worker receive (transport/worker loop); worker queue is receive→picked; run is picked→answer;
  ACK is answer→main handling (main-loop delay, not writer work).
- Cross-thread phase attribution assumes sub-millisecond skew between the threads’ performance origins; this external
  timing assumption is UNVERIFIABLE as a universal OS/runtime guarantee.
- `beginFullIndex` guards must remain: non-startup producers use the global revision, startup uses an affected-folder
  witness. A received `WRITER_STALE` proves the begin was refused before any mutation and logs `full index begin
  refused (stale): <message>`; timeout/exit and other failures log `full
  index begin outcome unknown: <message>`. Neither publishes a seal. Retries must preserve effects revision and
  certificate/publication fences.
- Main passes the admitted facade as `sessionRequests` through `createTriggerContext` to the watcher’s
  namespace/publisher. Legacy/action requests claim lowercase namespaces before effects; typed session-status and
  permanent typed open-session refusals consume directly, without a pending reservation before read-only observation.
  Terminal bytes are journaled before publication. No FULL authority is granted.
- Consumers query exact replay before age/caller/current-state checks or gathering current state, and require a consume
  ACK before publication/input cleanup. Reuse stored bytes, timestamps and revision. Lost/rejected/late ACKs do not
  prove rollback: recover with an explicit ordered query, never revive an abandoned publication on a late ACK or
  re-execute an uncertain pending legacy/action effect; action recovery remains responsible.
- Use `task-records-client.readHeadForStatus(file,id,deadline)` on the separate transcript worker, not SQLite or
  get-task-snapshots IPC. It returns only the head, expires/removes its waiter and ignores late replies. Status reads
  neither ingest tasks, rekey, update owners, broadcast snapshots, mutate the shared head cache nor advance turn
  revision; ordinary reader notifications remain unchanged.
- `session_requests` owns one lowercase safe filename stem per data directory; `session_request_commands` owns
  stem/actionToken receipts. They have no cache/session foreign keys. Never expire them through deletion receipt
  maintenance, transcript/result removal or cache clear/rebuild. Journal result plus receipt is one indivisible
  `commitTransaction` unit and one `_writer_revision` increment, shared with deletion progress. No extra writer or FULL
  scope.
- WAL/NORMAL provides the process-crash boundary, not power-loss durability. Native crash ordering and WAL recovery are
  external SQLite/OS assumptions (UNVERIFIABLE on every host); Node 22 fixture transactions alone do not qualify them.
  Already committed chunks remain recoverable from WAL without a TRUNCATE checkpoint under that process-crash boundary.
- `querySessionRequestOutcome({stemKey, suppliedHash?, rawHash?})` is an ordered worker read without mutation, revision
  advance or successful settings ACK; it returns absent/owned/pending/completed/conflict. Read errors reject; cached
  readonly absence is never an outcome fence.
- `recordConsumedSessionStatusRequest` requires supplied hash and stores first-wins typed status or typed open-session
  refusal bytes. Later candidates cannot replace owner bytes, timestamps, publication spelling or owner revision.
- `claimSessionResultNamespace` creates a minimal legacy/action tombstone, optionally adopting known pre-upgrade bytes.
  Unknown supplied/raw identity stays owned without exact replay; a claim grants neither launch nor retry authority.
- `recordSessionResultPublication` completes a matching existing legacy/action claim once. Mismatched identity/family
  cannot overwrite pending/final state; a new token cannot complete an uncertain effect with unknown identity.
- `recordSessionRequestConflict` requires an owner and stores immutable conflict bytes by owning stem/raw SHA256;
  repeats return first bytes/timestamps. Owner raw hash or matching supplied identity rejects with
  `SESSION_REQUEST_INPUT`, preventing owner replay from poisoning ordered queries.
- For consumed typed requests, only an omitted family defaults to `session-status`; explicitly invalid families,
  including null/falsy values, are refused.
- Outcomes separate `owner` and `conflict`; `conflict:null` means no recorded conflict envelope. An occupied stem with
  no identity is `owned`; matching supplied OR non-null raw hash is pending/completed, differing identity is conflict.
  Equal raw bytes replay across case spellings without creating conflict receipts; original family, spelling and bytes
  win.
- Case aliases share a lowercase key without changing `actualStem`. Action stems must be lowercase; legacy/typed retain
  spelling. Validate the complete host-platform `<stem>.json` basename: safe non-UUID legacy names, empty stems and
  spaces/dots before the suffix remain valid; NUL/path components are refused.
- Mutating inputs carry `actionToken` and `argsHash`; use exported `hashSessionRequestCommand(command, input)` over
  sorted exact arguments (bytes, family, supplied/raw identity, spelling, token), excluding argsHash. Buffer/Uint8Array
  hash identically across structured clone. Verify digest before receipt lookup: mismatch rejects
  `SESSION_REQUEST_ARGS_HASH`.
- Same command/token/args returns the original receipt without writes; changed command/args for that token rejects
  `SESSION_REQUEST_TOKEN_CONFLICT`. Distinct candidates use distinct tokens. A loser receives the first owner and its
  own committed receipt; historical owner revision differs from the new receipt’s revision.
- Result bytes are SQL BLOBs; receipt JSON base64-encodes them without parsing/rebuilding envelopes. Statements are lazy
  and writes prepared only writable-side. Unmigrated readonly opens create no journal tables:
  `sessionRequests.available()` is false; get/receipt/conflict and authoritative query reject `SESSION_REQUEST_SCHEMA`,
  never absence.
- All five ports use ordinary admission, shutdown tracking and drain; generic transport never replays unknown writes.
  `test/session-request-writer.test.js` loads the worker with fake parentPort and checks all five commands plus rollback
  on receipt-insertion failure, including claim and consumed-result insertion.

<a id="dormant-project-deletion-substrate-474-a4b1"></a>

## Project deletion substrate (#474 A4b1)

- Writable reconciliation additively creates `project_delete_fences`, `project_delete_operations`,
  `project_delete_units`, project/state and terminal-retention indexes, and a unit cascade trigger even with foreign
  keys disabled. Unmigrated readonly opens do not create them; migrated readers can read them. Lazy writes/maintenance
  statements are writable-only.
- `src/main/projects/project-delete-progress.js` owns admission, staging, status, fences and recovery. The shared
  `commitTransaction` hook writes progress with the exact next revision before revision/COMMIT; effect and progress roll
  back together. Results are ordinal unit rows, never a growing completed array in the header.
- Admission compares integer `_writer_revision`, canonical host/path epoch and durable snapshot digest before claiming
  an epoch/header. Manifest hash binds manifest and ordered targets. Admission/effect hooks are internal to
  `completeProjectDeletion`, never separate worker commands. A synchronous first effect requires a completely staged
  bounded manifest; larger manifests stage first.
- Staging admits at most 16 units per transaction using `chunkUnit` with `{rows:2, bytes:2048}` reserved for
  progress/revision. Effects run one unit per transaction (`{rows:3, bytes:2048}` reserve), checking ownership, seal,
  hash, staging and revision inside it. The first oversized unit is accepted. Exceptions roll back only their chunk;
  fence/reconcile earlier progress. A failed unit seals partial.
- Before ready, recovery seals each unfinished header partial in its own transaction and includes identities in
  `ready.recoveredProjectDeletions`; it advances only the matching owned epoch and never replays effects. Admission caps
  active headers at 32. Snapshot reads have no hard wall-time bound.
- `WEEK = 7 * 86400000` expires terminal readback. `purge` selects purging/expired/over-128 receipts and removes at most
  16 unit rows per transaction; epoch high-water rows survive. Each admit/apply/fence/recover call can run one purge,
  but `trimReceipts` calls it only above 128 terminal headers: expired physical details may remain below that threshold.
  Large receipts need later calls.
- Typed ports include `getProjectDeletionState`, `readProjectDeletionScope`, `fenceProjectDeletion`,
  `completeProjectDeletion`, `reserveProjectDeletion` and bounded snapshot reads. Status/scope use consistent worker
  reads without revision/settings publication. Fence uses BUSY retries, ACKs settings only if revision changed, then
  rereads durable state. Epoch checks reject old buffered/unsent effects.
- `absent`/`inProgress` are not terminal proof. Only a matching absent fence records `notStarted`; its tombstone rejects
  admission. Expired/missing receipt plus advanced epoch yields `unknown` with `noLateCommit:true`, never invented
  completed lists. Fresh observations use `readRevision`, distinct from receipt `lastRevision`. Terminal receipts are
  immutable; old fences cannot clear newer owners; same-hash duplicates observe without replay.
- Scope readback returns raw rows, metadata/provenance, folder mappings, settings-key presence and conservative
  cross-project ownership. It does not prove runtime inventory, metadata-only orphan ownership or safe settings erasure:
  `validateDeletionManifest` and shared identity/hash helpers must validate these. Main/IPC/UI integration is in
  `src/main/projects/project-delete-main.js` and [project-delete.md](project-delete.md).
- Writable-only reconciliation adds `runtime TEXT DEFAULT 'claude'` and `sessionFile TEXT` without `mustReindex`, row
  deletion or changing named-column upsert semantics; see [cli-harnesses.md](cli-harnesses.md).
- `hideProject(entry, kind, scope, proof)` atomically updates optional `{alias}` in `global.hiddenProjectScopes` and,
  for archive, `Date.now()` in `global.hiddenProjectArchivedAt[entry]`. Unhide/re-add/worktree
  cleanup/Delete/finalization remove matching timestamps; empty timestamp maps are omitted, unrelated entries survive.
  Legacy entries stay undated; re-archive/Undo of Unarchive gets a new date. Never regroup stored entry/worktree keys.
- Archive retirement compares scopes in both facade snapshot and writer stale check. Unhide/re-add clear matching
  entries/scopes; local worktree cleanup deletes matching cached paths on every host and stored marks/scopes. Unscoped
  legacy callers keep their global-record shape; matching is shared with the renderer through
  `public/worktree-nesting.js` (session-cache.md, Project Archive and Delete).
- Before adding any scoped `hideProject` caller, resolve replacement of an existing scope: a later scoped call can
  overwrite it. Existing unscoped marks must retain every-host meaning; `hideProject` records a supplied scope only for
  a new/already-scoped entry. Current main callers omit scope. Deletion finalization preserves unscoped marks and
  refuses a visibility-key collision with another host; renderer matching honors stored scopes.

## Ownership and startup

- Acquire the single-instance lock before starting the writer. Await `writer.ready` before requiring `db.js`, settings
  consumers or window creation; early quit is held through bootstrap with `boundedBootstrapQuit`’s 1500 ms bound.
  `db.js` opens `openSessionIndexStore({readonly:true})`; attempted mutations throw `SQLITE_READONLY`.
- Only the writer performs schema creation, legacy relocation, numbered migrations, reconciliation, bridge repair,
  maintenance and writable pragmas. Store constructor timeout and `busy_timeout` are both 100 ms; writable mode sets
  WAL/NORMAL. Facade owns transport/filesystem orchestration; client uses Worker events; worker opens SQLite on its
  thread via `path.join(__dirname, 'workers', ...)`.
- Packaging includes root JS, `src/**/*` (project writer modules and harness adapters), `workers/**/*`, and normal
  better-sqlite3/node-pty native dependency unpacking. No native rebuild belongs to this writer path.
- `onSessionsChanged(ids, change)` runs after write ACK and the successful continuation apply for that computation.
  Observer exceptions, including null/undefined, are warned with their string representation without rejecting committed
  writes or triggering stale retries. Upserts capture `getCachedFolder` before submission, once per occurrence, with no
  plan overlay; null means absent. Any changed-folder occurrence keeps its invalidation even if a later occurrence
  restores the folder.
- Previous-folder capture is not writer-ordered against queued commands. Current upserts use serialized cache
  computation and direct moves use deletes. A future direct upsert overlapping a queued folder change needs
  writer-ordered previous folders (for example in its ACK), or notification classification can be stale.
- Changed-folder upserts and session deletes emit deduplicated IDs without `upsertOnly`, invalidating available
  transcript memos. Other upserts emit `{upsertOnly:true}`. Mixed batches emit invalidations first, upserts separately,
  excluding moved IDs from upserts. Publish plans only after ACK/continuation apply; failed attempts discard them, even
  though earlier chunks may have committed. Main forwards both arguments to Agents after the indexed path is readable.
- `deleteCachedFolder`, `cleanupWorktree`, `dropRemoteFolder` and recorded folder drops emit one `null` full
  invalidation. `touchCachedModified`, `setCachedFileSize` and unrelated commands do not notify. Cache computations
  (`refreshFolder`, `releaseLiveSession`, `dropFolderRows`, `buildProjectsFromCache`, scanned-folder writes, Projects
  effects) notify only for recorded effects. See [bg-agents.md](bg-agents.md) and `test/session-index-writer-882.test.js`.
- Nullable `session_cache.fileSize INTEGER` reconciliation preserves rows/metadata; refresh fills missing sizes. Cache
  effects and positional SQL carry scan-worker/subagent sizes. Idle legacy rows use one-column `setCachedFileSize`,
  preserving content/display recency. Cache-effects and Projects adapters record and locally apply it before admission;
  main/Projects connections remain readonly.

## Wire contract and failure

- `transaction` makes four attempts in total on codes beginning `SQLITE_BUSY` (three retries, async
  `backoff = [20, 50, 100]`); the final failed attempt counts as `exhaustions`, not `retries`. Retry/exhaustion
  counts aggregate by submitted command, including across effects chunks. Unref’d `busyTimer` flushes nonempty
  `{busyCounts:{command:{retries,exhaustions}}}` every 60000 ms and resets; close stops/flushes it before
  `closeDb`/checkpoint. Forced termination cannot flush undelivered counts.
- Client logs one BUSY `info` line via facade logger (main uses electron-log; default console). Facade passes
  `onBusyCounts(counts)` to client; main emits `session-index-writer.busy`, null session ID and `{counts}` only with
  `TRACE.on`. Empty intervals/closes stay silent.
- Main readonly read wrappers warn once on `SQLITE_BUSY*`, naming the called store function and first caller frame
  outside db.js, then rethrow the same error without retry. `db.js` defaults to console, never imports electron-log;
  facade injects `setReadLogger(log)` after backend readiness. Mirror settings reads stay in memory; fresh reads use the
  wrapper. Other readers/bootstrap are unchanged.
- Requests are `{id,command,args}` (plus optional `workflowId`); replies are `{id,result,settings}` or
  `{id,error:{message,code},settings}`. Bootstrap sends ready/settings/searchFtsRecreated and recovered deletion
  identities. ACK follows the last transaction; changed commands replace the entire settings mirror, including deleted
  keys. Successful readonly replies omit settings and preserve the mirror; refusal paths may attach current settings. `_writer_revision`
  increments only when a transaction changes data; unchanged registry ticks do not increment it.
- Client admits 32 in-flight commands. At transaction boundaries, control commands precede journal commands, then
  interactive/background work; at most four interactive service turns precede pending background work. Journal
  selections neither increment nor reset the interactive burst. The worker keeps background work at the front. Watcher
  `MAX_INFLIGHT = 8` bounds trigger concurrency, with journal calls separated by delivery work; priority does not
  preempt a running unit.
- No filesystem I/O/await belongs inside an ordinary transaction or synchronous recorder. Cache algorithms use lazy
  affected-row reads and a read-your-writes overlay, then an ACKed effects command. Admission checks snapshot revision
  (startup uses folder witnesses). Main cache stale retries allow three attempts; stale Projects effects return
  `WRITER_STALE` for a fresh readonly rebuild. Replies with neither effects nor retained-live rows bypass cache queue
  waits.
- Projects checks conflicts before queued execution and at writer admission. Progress conflicts invalidate the job;
  final conflicts use `maxDiscards` (main 1, client default 3, plus one readonly build for deletion epoch conflict),
  then `PROJECTS_SNAPSHOT_CONFLICT`. Never replay stale effects or publish their stale view: admitted chunks remain
  committed, fresh snapshots repair them, repeatable refreshes preserve writer-owned user-name precedence.
- Main coalesces retry without an immediate renderer notification. `projectsReconcileInterval()` backs repeated
  reconciliation conflicts off from 5000 to 30000 ms; `queueProjectsRetry()` uses at least 5000 ms, with exception
  delays `[5000,30000,120000]`. A failed reconciliation may fall back to a readonly snapshot; unresolved final conflict
  crosses IPC as `projectsError`. See session-cache.md; do not describe retries as a fixed five-second interval.
- Search publication resolves current writer-side name/summary. `test/session-index-effects-retry-719b.test.js` drives
  the real drain with disposable SQLite: partial commit, interleaved rename, stale remainder refusal and fresh-revision
  admission without undoing that rename.
- `BEGIN IMMEDIATE` targets 32 SQLite changes and 65536 bound-input bytes (`chunkUnit`), reserving `{rows:1, bytes:536}`
  for revision overhead. Per-unit savepoints defer excess to the next transaction; a first indivisible oversized unit
  occupies its own transaction. Targets never reject a command.
- Store’s injected-clock SQL target is 10 ms summed statement execution, excluding queueing, BEGIN lock wait, JS
  preparation and commit. Above target shrinks next chunk; below 5 ms within row/byte bounds grows it by one to 32.
  Separately, worker `chunkWallTimeMs = 10` sums `chunkUnit` wall time and admits no more units after the cap. First
  unit always runs; synchronous SQLite is not preemptible, so these are targets, not hard latency guarantees.
- BUSY rollback replays buffered units before advancing the iterator. Uncommitted units deferred by a savepoint or a
  shorter retry remain in `pending` for the next chunk: commit each once, in order.
  `test/session-index-writer-chunk-wall-time.test.js` uses `test/fixtures/writer-slow-units.cjs` to assert one slow unit
  per transaction and journal-before-settings priority; `test/session-index-writer-busy-short-retry.test.js` uses
  `test/fixtures/writer-busy-short-retry.cjs` to inject BUSY after unit three and a replay time jump, asserting all five
  rows in order. Fixture checks are 32 rows at 15 ms per unit → 32 transactions and journal reply under 200 ms; these
  are synthetic test assertions, not a production latency guarantee.
- Keep `session_metrics`, its index and legacy SQL contract; per-session delete/insert replacement is atomic and
  indivisible, without generation/view/staging schema. FTS uses temporary `search_staging`, 8192-character fragments and
  `FTS_BODY_MAX_CHARS = 32768` (also literal in worker `targetUnits`). Publication replaces map/content/FTS in one
  transaction; rename selects stored content rather than rebinding the body twice. Startup discards orphan temporary
  staging.
- Folder commands publish per row/table, not a whole-folder snapshot. A failed initial folder ACK leaves initial scan
  completeness unset so the next scan can rebuild idempotently.
- Client `timeoutMs = 30000` bounds bootstrap and small started commands; queued time does not start execution deadline.
  Timeout identifies request/unknown outcome, keeps a responsive worker alive, and late ACK still updates settings.
  Crashes reject active requests as unknown, never auto-replay them; unsent requests remain queued. Replacement starts
  only after awaiting termination; restart backoff `[100,500,1000]`, `maxRestarts = 3` in a sliding 60000 ms window; a
  quiet window restores an open circuit on later request.
- Worker heartbeats every 1000 ms; client `heartbeatMs = 30000`, `heartbeatLateMs = 1000`. A deadline late by wall OR
  monotonic clock logs `heartbeat deadline reached N ms late` and grants one interval of grace. Only a worker message
  clears grace; another silent deadline (late or on-time) fails the worker. Bootstrap/command deadlines are not
  suspend-aware. See `test/writer-heartbeat-suspend.test.js`.

## Read-then-write commands

- `setSetting` replaces a key; `patchGlobal` merges supplied fields into current global; renderer `mergeGlobal` merges
  fields/removes keys and runs the harness guard in one write. Settings Save, sidebar global writes and
  `{openWorkingSet}` persistence use `merge-global-settings`, never renderer read + whole-global replacement. Main
  bounds/diagnostics use patches.
- `toggleStar` / `setStarred` / `setArchived` / `setName` update current metadata and per-field provenance atomically.
  `renameSession` updates name, current cached summary and FTS title together; `rekeySessionMeta` uses current
  predecessor/head values and per-field revision precedence.
  `copySessionMeta` (#1460) copies name, pin and archive from a session to the copy the daemon made of it on resume,
  in one transaction, and leaves the source row in place. A field is copied only when the source set it (a user name, or
  any pin or archive) and the target holds no user edit of its own; copied fields keep the source's provenance, and the
  pin change is recorded for both ids. Project deletion treats it like `rekeySessionMeta`: the target id joins the
  sessions the deletion must observe.
- `hideProject` deduplicates current visibility/kinds; `unhideProject` / `revealAddedProject` / `clearArchivedEntry`
  merge current visibility/archive/offer state. `revealAddedProject` also unions the local path into the durable
  `addedProjects` setting in the same transaction, deduplicating by local visibility identity. This records explicit
  Add intent independently of SDK session visibility and automatically seeded schedule registration. `undoArchiveProjectFolders` validates all timestamps and restores prior
  offers atomically, ACKing exact `disabledByArchive` lists for main-side re-enable. `beginOffer` / `completeOffer`
  compare selected current offers; conflicts are explicit; `dismissReenableOffer` uses current state.
- `beginArchive` / `completeArchive` merge current archive/offers around external schedule effects; completion conflicts
  report partial effects. `recordRemap` merges folder remaps and replaces every `addedProjects`
  entry equal to the old path under the local visibility normalizer (including Windows long-path lookup) in the same
  SQL transaction before external atomic JSONL rewrite, then `completeRemap`
  explicitly ACKs completion. Filesystem work stays on main outside SQL.
- `cleanupWorktree` selects current matching rows, deletes in bounded units, then merges visibility/archive cleanup.
  Remove every local hidden entry equal under `visibilityPath`, resolving Windows 8.3 forms from long forms captured
  before removal, under its original stored key. `dropRemoteFolder` / `completeRepairFolders` bound cache/metrics/FTS
  deletion and subtract current repair entries. `addRepairFolders` unions keys emitted by cache-effects for
  `bridge_uuid_reindex_folders`.
- `pruneUndeclaredRepairFolders` subtracts only keys whose alias is absent from writer-owned enabled
  `global.remoteHosts`; it is not a folder producer and binds no deletion ownership. `scheduleRegistry(list/add/remove)`
  bootstraps/normalizes/merges current registry atomically. `whatsNewStartup` / `patchGlobal(lastSeenVersion)` decide
  from current last-seen state; changelog is read outside SQL. `effects` persists revision-checked recorded mutations;
  publication resolves current metric/name/summary state.
- Readonly Projects can compute overlay effects but only named writer commands persist them; main search fallback is
  readonly too. Use `writer.initializeCache`; `test/main-ctx-db-wiring.test.js` checks real backend injection.
  `get-projects` archive filtering uses acknowledged settings and a local overlay, shallow-copying projects/sessions
  before annotation. No retirement means no writer command (including both builds of `get-projects('both')`); project
  rows never cross writer transport and effect-free reads do not await pending writes. Never open a writable store from
  guarded readonly paths; `test/session-index-writer-guard.test.js` checks that boundary.
- Retirement sends exact keys and snapshots of `archivedProjects`, `global.hiddenProjects`,
  `global.hiddenProjectScopes`, `scheduleReenableOffers`. Queued writer compares current values, atomically retires
  exact keys and creates offers, preserving unrelated entries without parsing/re-encoding keys. Unrelated
  cache/search/global writes do not conflict. `WRITER_STALE` returns current settings for at most three admission
  attempts; third conflict returns the computed list without persisting retirement. Schedule names are read on main
  after ACK; later refresh can retry.
- Without epoch proof, retirement keeps its two-argument transport shape. `host::` decodes to `/` only for
  workflow/writer identity guards, never storage; remote POSIX and host-qualified Windows retain the archive identity
  adapter. Dismissal validates empty/non-string paths before identity guards, returning the legacy error without
  changing offers or notifying renderer.

## Continuations and shutdown

- Refresh/retained-live release await linked-source preparation before opening the synchronous cache-effects recorder.
  Stale ACK recomputes from current rows. Collectors add deferrals even on failures and remove accounted paths only
  after ACK; one race retry per request runs outside recorder scopes. All row/name/search/zero-folder-marker effects use
  admitted writes. Confirmed button/typed handoff share one source persistence sequence and captured exit pass; forced
  shutdown can interrupt it.
- Background re-key awaits metadata persistence before publishing PTY/map/MCP/activity identity; pending writes suppress
  duplicate persistence. After ACK, recheck old map entry, source identity, target liveness, stop request and
  background-job proof. Rejection/changed proof keeps old identity; synchronous non-background detection retains its
  behavior.
- After the unsaved guard, idempotent `shutdownForExit` uses `boundedShutdown`’s 1500 ms drain. `beginShutdown` closes
  external admission immediately; AsyncLocalStorage preserves accepted workflows/nested completions and final cleanup.
  Stop scheduler/watchers, kill app PTYs, await exit cleanup, serialize final watcher flush, save bounds, stop/drain
  parser producers/metadata, flush activity, await reader termination, drain accepted facade workflows, close main
  reader, then ACK writer TRUNCATE checkpoint/close.
- Closed windows retain session IDs/exit-drain promises until shutdown releases them. PTY exit callbacks may release
  retained-live rows from spawn-time scope after external admission closes, only until `closeDb` starts or termination.
  Other external writes stay refused. Drain completion/timeout always requests writer/reader/parser termination, rejects
  unfinished writes as unknown, disables restarts and retains task-records disposal in the barrier. Repeated reader
  shutdown retains pending termination; writer/Projects/file-list termination failures remain failures.
- Exit budget is the sum of `boundedShutdown`’s 1500 ms drain and `stopWorkersForExit`’s 250 ms worker grace. Only
  confirmed exit of every worker permits idempotent `exitOnce` → `app.exit`; otherwise log once and
  `process.kill(process.pid, 'SIGKILL')`. Never enter app.exit while a worker join can block main’s timer. No watchdog
  process or RunAsNode fuse is required. Normal exit checkpoints first; drain timeout logs explicitly; forced exit can
  lose uncommitted/unknown-ACK work, not prove rollback.
- The exit budget is subject to OS scheduling. Self-SIGKILL termination on Windows, OS forced exits and
  unresponsive-renderer exit flush bounds are external runtime/OS behavior (UNVERIFIABLE as universal guarantees);
  native regression coverage is separate from plain-Node fixtures.
- Update installation drains watcher/bounds/metadata/activity and accepted writer commands without closing DB, stopping
  producers or killing PTYs; invoke installer at the same `boundedShutdown` deadline even on drain failure/stall.
  Install flag bypasses another unsaved hold and resets on thrown/emitted updater errors or false return. Actual
  before-quit then enters the shared drain/worker-stop/grace/single-exit barrier, with no second install.
- Non-Linux BaseUpdater installs before its setImmediate emits before-quit-for-update and calls app.quit. Linux
  successful `install(false, false)` uses the relaunch helper whose quit sets the same flag; see
  [updater-relaunch.md](updater-relaunch.md). Cleanup is idempotent and isolates disposer errors across
  schedulers/observers/MCP/SSH/trace; unrelated asynchronous disposers add no hold, but task-records must confirm exit.
  `test/relaunch.test.js` and `test/session-index-review-regressions.test.js` substitute the installed BaseUpdater
  installation boundary without a real installer/window.
- Bootstrap failure logs and displays a native error before exit; second-instance handling ignores a destroyed window.

## Qualification

- Archive admission/cancellation shares one client-scoped gate across `withCache` facades; see project-delete.md,
  “Archive workflow exclusion (A4b2)”. Ordinary workflows share keys; deletion reservations exclude new work and await
  all admitted leases. List reads tolerate blocked identities and skip epoch IPC when `projectDeletion.hasFences()` is
  false; actual retirement still checks writer admission/epoch zero.
- Failed workflow cancellation reconciles only after confirmed old-worker termination; failure/circuit-stop removes
  requests before retiring workflow seals. `readProjectArchiveEpochs`, workflow fence/retirement are read/control turns
  without revision/settings publication. Archive mutations retain one `commitTransaction` increment; deletion receipt
  purge uses a bounded transaction outside that revision, avoiding self-staling deletion chunks. Journal receipt
  revisions remain independent of purge.
- Qualification pointers: `test/session-index-writer.test.js` and `test/session-index-writer-worker.test.js` cover
  transport/real-SQLite readonly failure, before/after-commit crashes, lost ACK, locks, close/remap drain, atomic
  metrics, old-build reopening, oversized values and complete FTS. Injected clocks cover adaptation, deadlines,
  heartbeat/restart windows and bounded exit. Use isolated temporary data directories; native integration uses
  Electron-as-Node fixtures, not a live/packaged app.
- Plain-Node SQLite tests use `test/fixtures/conversation-store.cjs` and guard unsupported runtimes with `skip:
  !openStore.supported` (Node 20 has no node:sqlite). Journal phase tests inject clocks and inspect stamps on a real
  writer thread. `test/project-delete-writer.test.js` exercises worker/client/facade with guarded real SQLite;
  `test/session-index-writer-recovery.test.js` replaces generations with a fake worker. See
  `test/session-index-writer-journal-phases-1192.test.js` for exact phase splitting and journal-only stamps.

## Project deletion completion (A4b4)

- `completeProjectDeletion` has dedicated dispatch beside scope/status/fence controls; each iterator turn owns a
  progress transaction, not generic effects. Tiny completions can commit once; staged/effect prefixes remain observable
  and revision/epoch/ownership fenced. Final logical removal plus receipt seal is atomic, subject to the indivisible
  oversized-setting exception. See project-delete.md, “Complete command and recovery integration (A4b4)”.
- Capture producer epoch bindings at message receipt and recheck all selected cache/FTS/metadata units, including staged
  search publication. Completion/fence registers in `pendingDeletionHistory` synchronously before binding/first
  transaction; while any remains, force bindings even without durable history, including first-transaction BUSY
  backoff/tiny completions. Remove only that message after visible history or completion/error/cancellation; queued
  deletions cannot clear one another’s guard.
- Deletion start also forces binding of already-queued producers. With no pending deletion/history, producers keep
  constant-time early exit without ownership queries/path resolution. Facade retains archive exclusion across unknown
  outcomes until terminal/no-late-commit proof; caller is `src/main/projects/project-delete-main.js`.
- After three retirement snapshot conflicts, return computed projects without persisting stale retirement. Workflow
  leases still exclude reserved identities; current durable fences also keep blocked entries archived, conservatively
  retaining them if fence read fails. This read only affects rendering, never write authorization. Successful rendering
  filters by writer-returned retired keys; later refresh can retry.

## Projects ACK baseline (#719)

- Effects replies retain `committedRevision` from the last owned transaction for Projects apply; other computation
  returns stay unchanged. Discontinuity between effects chunks rejects remainder `WRITER_STALE` without undoing admitted
  batches. Main compares ACK against `db.getSetting('_writer_revision', {fresh:true})` from persisted readonly store,
  not mirror; ordinary settings stay mirrored. No-op applies retain pre-await baseline.
- `projectsReconciledAt` advances on accepted reconciliation (including callerless accepted callback and successful
  getProjectsSnapshot reconciliation) and population `ok` with initial scan complete. `projectsReconcileAttemptedAt`
  records every admitted attempt, including failures, and gates `projectsReconcileInterval()` (see Wire contract and
  failure). `canReconcile: isIndexingFinished` skips reconciliation while indexing. Archive retirement/shutdown retain
  their own budgets/admission.

## Bounded deletion reads and generation observation (#474 A4c1)

- `readProjectDeletionSnapshot({section,cursor,limit,maxBytes,expectedRevision})` and `listProjectDeletionOperations`
  are worker-ordered keyset reads. Sections: sessions/folders/metadata/fields/settings/fences/operations; output
  `{revision,rows,bytes,nextCursor}`. Snapshot `read` defaults limit 256 (max 1000), maxBytes 1048576 (max 8388608).
  Invalid input/single oversized row rejects `DISCOVERY_LIMIT`; changed expected revision rejects `SNAPSHOT_STALE`.
- Pages stop before exceeding conservative JSON-escaping byte bound and return last included key as nextCursor; check
  sizes before fetching/constructing payload JSON. Provenance seeks rowid under unchanged revision, no full-table sort.
  SQL stays in session-index-store; snapshot module validates contract/revision. `readProjectDeletionRevision()` returns
  numeric fence without writes. Read routes bypass mutation/revision; successful reads omit settings ACK, refused reads
  attach current settings. No journal-table access or new schema.
- `onBootstrap` runs once per ready generation, after settings delivery before dispatch. Observer errors cannot break
  transport: log first exception once per client lifetime (including facade observers), tolerating throwing logger.
  Replacement updates detached `getRecoveryBootstrap()`/observer while `ready` stays one-shot; ignore old-worker
  messages. Recovery lists interrupted operations sealed at startup; bounded enumeration finds retained committed lost
  replies. Observation neither replays work nor releases unresolved archive reservations.
- Post-commit history probe is auxiliary: failure retains the pending-history guard and committed ACK/settings
  bookkeeping. Original transaction errors still follow their error path. Real worker/client/facade tests cover both,
  with fake-worker generation replacement in `test/session-index-writer-recovery.test.js`.

## Full-content publication (#1144 A1)

- Writable reconciliation idempotently adds nullable `session_cache.fullReadStamp` and
  `cache_meta.fullIndexVersion/fullIndexConfig/fullIndexPending`; never set `mustReindex`, erase cache/metadata or clear
  initial completeness for these additions. Readonly snapshots/overlays retain fields. FTS absence/recreation durably
  clears version/config before ready, so reopening cannot resurrect an obsolete seal from a bootstrap flag.
- Compute effects before `beginFullIndex`: affected folders/full-read candidates and no-op/repair exits come from those
  effects. Begin brackets full replacements (including empty scans) and startup deletion/deferred/failure publications.
  No-op watcher keeps one folder-meta effects request; pending-repair exit sends nothing. Begin receipt advances body
  revision; never move begin optimistically before computation or remove its expected-revision/folder fence and bounded
  stale retry.
- First replacement effect invalidates the old folder seal even if begin failed/unknown. Scan `deleteCachedFolder`
  retains metadata/pending token through `preserveFullIndex`, including chunked execution and broad `null` notification;
  project deletion removes the whole metadata row. Ordinary `setFolderMeta` preserves full-index fields. Ordinary
  overlay drops read no full-index metadata; only `preserveFullIndex` reads pending state.
- Deleted-file counters include dropped rows absent from replacement, even on begin failure or deletion-only subsets.
  Certificate SQL statements are prepared once per store.
- Invalidate affected row certificates before replacement; withhold candidate stamps from upserts. After
  body/metrics/staged FTS ACK, send separate `certifyFullReads(folder, token, rows)` per nonempty certificate set. Each
  row is one background unit under existing adaptive budgets and deletion fence; compare folder token/materialized row
  witness. One final settings snapshot covers the command.
- Certificate rejection accumulates across committed chunks; later success cannot erase it, and rollback retries
  recompute only uncommitted results. `sealFullIndex` checks token and captured canonical configuration: sorted remaps,
  deduplicated/sorted disabled harness IDs, resolved source roots. Full scan records content version; non-startup
  partial work restores only an existing full baseline.
- Begin/effect failures remain conservative: legacy producers submit existing writes on begin failure; startup rejects
  and replans fresh. Certificate rejection/failure skips seal; unknown transport outcome logs without rejecting
  committed body. Unknown seal logs without retry/compensation: either pending or valid sealed state remains. New tokens
  supersede old work. Certificate freshness uses token/witness, not global revision.
- Projects returns final owned ACK only across continuous revisions, otherwise body ACK for reader conflict detection;
  certification itself remains valid across unrelated writes. Batch receipts retain first before-revision, final
  committed revision and cross-chunk continuity. Only batched `certifyFullReads` is dispatched; its units call store
  `certifyFullRead` directly. `test/session-index-writer-producers.test.js`’s real-worker facade regression uses 80
  certificates/intervening setting write to assert `continuous:false` returns body ACK.
- Publication commands bracket facade operations without altering chunk packing, scheduling, admission or budgets.
  Payload deadlines apply to every effects producer, including refresh/Projects/remote. Repair invalidates seal before
  scanning and joins startup; clear its marker only after successful sealed publication. Parser/merge/metric/search
  output changes must bump `SESSION_CONTENT_INDEX_VERSION` and append an immutable golden digest; see session-cache.md,
  “Full-content observations”.
- Startup checks captured row/folder/configuration inventory and source observations before queueing and again at
  computation. Subset witnesses cover upserted/deleted rows plus metadata and folder project path/version/config/pending
  token/readFailures; watcher mtime watermark is not a content fence. Full replacement witnesses the whole folder; both
  connections sort rows by session ID. Begin/every effects chunk recheck the same scope and retain next-chunk witness;
  unrelated row headers/commits do not invalidate startup. Other producers retain global revision guard.
- `WRITER_STALE` returns to population for up to two fresh folder selections, never replaying stale parsed rows.
  Deletion-only subsets use pending/seal protocol. Deferred ordinary rows may publish read bytes without certificate
  only if new or still equal to selected inventory; never overwrite newer watcher replacements or existing deferred
  bridge groups. Full-to-subset conversion retains deletion of absent inventory rows except deferred IDs.
- Codex startup uses the same fences/ACK stages; main resolves basenames within configured date directory and validates
  external-title snapshot before admission. Deferred paths map to filename UUIDs. Gone-folder completion resolves
  current adapter root, rechecks absence and keeps metadata while live rows remain. Nullable `cache_meta.readFailures`
  stores negative source observations: setFolderMeta atomically replaces them, three-argument calls preserve them;
  folder witness prevents stale overwrite. No extra writer/token/certificate format.
- Acknowledged startup seals current content version/config even for full-to-deferred-partial results; failed-read
  counters alone do not veto. Stable failures preserve old uncertified rows; only changed sources are reselected.
  Watcher publication of a marked repair stays unsealed. Clear deferred generations after ACK only for accepted paths,
  and derive names for non-deferred rows after ACK; neither certifies deferred sources. Invalidate all deferred row IDs
  (even retained/no-upsert rows) before certification; seal only after effects/certificate ACKs.
- `deriveCachedName` checks body stamp/metadata witness, applies transcript-name rules and repairs only changed search
  title. After ACK, `certifyNameDerivation` rechecks post-effect witness; concurrent user rename rejects it. Collision
  suppression leaves no completed witness, so removing collision retries unchanged body. Both retain session deletion
  fences. Startup `deriveCachedNames` batches folder candidates: derive+certify per worker unit under adaptive budgets,
  bind all owners on admission and check each unit. Single-row facade keeps separate ACK protocol.

## Large-folder deadlines and interrupted publication (#1135)

- For `effects`, `certifyFullReads`, `deriveCachedNames`, `commandTimeoutMs` multiplies `timeoutMs` (default 30000) by
  `max(1, ceil(workRows/32), ceil(estimatedBytes/32768))`, capped by `MAX_WORK_COMMAND_TIMEOUT_MS = 10 * 60 * 1000`
  (matching `SUBSET_SCAN_TIMEOUT_MS` in `session-cache.js`). Bulk session/search/entrypoint/title effects count
  immediate rows, others once; certificates/names count candidates. Nested metrics count through bytes, not again as
  rows.
- One iterative byte estimate counts two bytes per UTF-16 string/key unit plus delimiters/scalar allowances, without
  serializing a copy. WeakSet visits shared/cyclic objects once; BigInt uses scalar allowance. Unreadable payload or
  missing/nonfinite/negative row length falls back to maximum, never NaN. Small/control commands, bootstrap, heartbeat,
  admission and worker packing/yields/fences/scheduling keep existing budgets. This is finite work allowance, not a
  CPU-starvation guarantee.
- After startup body ACK, facade retains pending token/config/proposed certificates in `scanResumes` for this writer
  lifetime only. Memory is not committed progress: retry rereads durable pending token and row certificate/witness,
  comparing new source candidate/config. Only matching durably certified rows bypass replacement. Full retry uses
  partial writer to preserve them, deletes vanished inventory rows and seals full only after remaining
  writes/certificates; repeated failures retain candidates.
- Superseded token, changed config/source/row or absent certificate requires republication. Unknown body outcome grants
  no new certified progress or skip authority. No parallel durable progress/receipt table exists; process restart loses
  provenance hint and performs conservative startup validation again.
- `populateCacheViaWorker` uses retry `backoff = [30000,120000,600000]` in both success-with-deferrals and failure
  branches; keep them consistent. After three delayed failed retries retain error with retry time Infinity until forced
  scan/later startup. Unknown certificate outcomes leave pending/unsealed state and cold initial completeness false.
  Seal stays last; unknown seal is logged without compensation. Successfully published deferred sources count complete
  for population with null row stamps and folder seal after ACK.
- `test/session-index-large-folder-1135.test.js` uses disposable SQLite, production scan worker/facade/writer and
  virtual slow transport. Interrupted-certification test commits a single-row-chunk prefix then loses an outcome; retry
  preserves certified rows. Other retries delete a transcript, edit durable title without clearing certificate, or
  change only source ctime with identical parsed witness; each compares with a separate full rebuild, isolating
  source-stamp reuse.
