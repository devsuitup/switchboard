---
covers:
  - "conversation-meta.js"
  - "public/bridge-url.js"
  - "src/main/session-index/read-counters.js"
  - "src/main/app/main-loop-monitor.js"
  - "archived-projects.js"
  - "cache-effects.js"
  - "db.js"
  - "derive-project-path.js"
  - "encode-project-path.js"
  - "folder-index-state.js"
  - "fts-match.js"
  - "jsonl-scan.js"
  - "project-remap.js"
  - "projects-worker-client.js"
  - "public/app.js"
  - "public/sidebar.js"
  - "public/worktree-nesting.js"
  - "public/remote-enrol-panel.js"
  - "read-session-file.js"
  - "search-worker-client.js"
  - "session-cache.js"
  - "session-index-store.js"
  - "session-name.js"
  - "src/main/remote/remote-attach.js"
  - "src/main/remote/remote-enrol.js"
  - "src/main/remote/remote-host-profile.js"
  - "src/main/remote/remote-hosts.js"
  - "src/main/remote/remote-index.js"
  - "src/main/remote/remote-launch.js"
  - "src/main/remote/remote-mirror.js"
  - "src/main/remote/remote-send.js"
  - "src/main/remote/remote-ssh-binary.js"
  - "src/main/remote/remote-transport.js"
  - "src/main/remote/remote-watch.js"
  - "src/main/session-index/full-read-state.js"
  - "src/main/session-index/message-count.js"
  - "src/main/session-index/session-refs.js"
  - "src/main/shared/atomic-write.js"
  - "src/main/shared/long-path.js"
  - "workers/projects-query.js"
  - "workers/scan-projects.js"
  - "workers/scan-session-titles.js"
  - "workers/search-query.js"
  - "session-index-commands.js"
---

# Context: session-cache

**Purpose**: index Claude project JSONLs and Codex rollouts under `$CODEX_HOME/sessions` into SQLite for the
sidebar, full-text search and metrics. Codex folders use `codex/...` and rows use `runtime: 'codex'`;
filesystem watchers refresh incrementally. See [cli-harnesses](cli-harnesses.md).

## Column-reconcile CI coverage gap (#869)

- The Node CI lane installs native modules for Electron’s ABI. With that ABI mismatch, real-store cases in
  `test/hide-sdk-sessions.test.js` and `test/harness-schema.test.js` skip on Node 20 and use
  `test/fixtures/conversation-store.cjs`’s `node:sqlite` fallback on Node 22. This covers column-reconcile
  SQL, including `runtime` and `sessionFile`, without covering the `better-sqlite3` driver path. Real-store
  tests must guard with `skip: !openStore.supported`.

## Pin storage and diagnostics (#1207)

- Pins live in `session_meta.starred`, keyed by full session UUID independently of rebuildable
  `session_cache`; `session_meta_fields` stores latest revision/source per `(sessionId, field)`, not unpin
  history.
- Every writable open adds nullable epoch-millisecond `updatedAt` when absent, independently of `db_version`;
  migration version stays 9 and higher versions survive. Existing revisions retain null; new writes use
  wall-clock time.
- No-op `setStarred` still advances revision and timestamp: `updatedAt` is last write, not last value change.
  Only actual changes emit `[pin]`.
- Rekey preserves the winning revision’s timestamp, including legacy null; transcript-baseline repairs
  retaining a name revision retain its timestamp.
- The pin icon’s `set-star` IPC resolves conversation part UUIDs and calls writer `setStarred`;
  `conversationMeta` displays a pin if any part is pinned.
- A background job’s short attach ID is never a metadata key. Its full `sessionId` identifies the current
  transcript; continuation evidence links earlier parts. An empty-cache descriptor-only row reads its full
  UUID’s metadata and cannot infer an older UUID.
- Background identity transitions call writer `rekeySessionMeta(fromId, toId)`, copy metadata by revision
  precedence and retain the source row.
- Actual transitions from `setStarred`/`toggleStar`, rekey and project deletion’s `eraseMetadata` stage
  `recordPinChange` lines in a connection-local temporary table within the transaction. Rollback, BUSY retry
  and deferred savepoint units discard staged lines.
- `transact` drains lines with cached SELECT/DELETE statements, skips DELETE when empty and publishes only
  after commit. The worker sends `{pinChange}`; `session-index-writer-client` uses main’s injected
  `electron-log` logger for `main.log`, without a writable main connection.
- Pin diagnostics use `[pin] ids=11111111,22222222 0→1 source=icon`: only eight-character ID prefixes, never
  names/paths. Multi-part icon writes combine changed IDs; rekey names source/target and the target
  transition; deletion reports `1→0`; no-op values emit nothing.
- Pin logging is diagnostic, not a durable audit journal: a crash between commit and delivery can lose a line.
- Tests: `test/pin-metadata-1207.test.js`; `test/pin-display-1207.test.js` rebuilds the production sidebar
  projection and checks the jsdom pin icon for empty cache, job-session-only metadata and conversation-only
  metadata; it does not relaunch Electron.

## Full-content observations (#1144 A1)

- `fullReadStamp` is nullable JSON filesystem evidence, not `fileMtime`, `fileSize`, directory mtime or
  completion time. Format 1 contains runtime, relative transcript path, decimal BigInt
  dev/ino/birthtimeNs/mtimeNs/ctimeNs/size and dependencies.
- Claude subagents include sidecar observation or confirmed absence; Codex includes the effective external
  title. Certification requires stable before/after source and dependency observations around eager reads and
  bytes through observed EOF; a race yields null. Partial trailing JSON retains parser semantics.
- Claude certificates reuse incremental indexes’ initial/final BigInt stats. Validate subagent identity before
  reading metadata, and read metadata before the final observation.
- The shared Claude full reader serves new watcher rows, pinned-mtime size changes, message-count recovery,
  filtered bridge rereads, full/subset scans and deletion-driven promotion, including nested/legacy/workflow
  subagents. Codex’s full parser serves harness scans and refreshes; main’s unused folder reader is not a
  publication path.
- Header/count/size, touch, continuation and title/entrypoint backfills never advance the body stamp. Header
  merges clear it, including unchanged-source project-path correction and no-summary merges, because headers
  replace the full read’s display timestamp; message-count recovery’s display-mtime override also clears its
  candidate.
- The writer nulls affected certificates before replacement and certifies candidates only after cache, metrics
  and staged-search ACK. Folder token plus materialized `rowWitness` fence concurrent header overwrites;
  Projects effects use the same boundary. See [session-index-writer](session-index-writer.md).
- `SESSION_CONTENT_INDEX_VERSION` in `src/main/session-index/full-read-state.js` versions
  parser/merge/metrics/search independently of schema. Keep published `CONTENT_GOLDEN_DIGESTS` immutable;
  covered output changes require a new version/digest, and new semantics require extending the finite corpus, which cannot detect every possible semantic change.
- `test/read-session-file-golden.test.js` hashes Claude, bridge and Codex outputs after canonicalizing
  witnesses/paths, and pins every ledger entry independently of the current lookup. It parses a disposable
  LF-normalized Claude fixture with the same basename; `.gitattributes` cannot normalize an existing CRLF
  copy. Production certificates still observe actual bytes.
- `folder-indexed` records once per attempt: runtime/mode/reason, enumerated/read/skipped/deleted/failed
  counts, operations, actual body/auxiliary bytes, scan/write durations and `ok` after each publication
  attempt (after the writer response/seal when reached). Bridge rereads count again in operations and
  bytes but once in distinct files; cwd/sidecar/title bytes stay auxiliary. No transcript text or absolute source paths are
  logged.
- Warm completion says "Indexed session changes" for both CLIs; full population reports totals.

## Streaming full reads and stable failures (#1180, #1181)

- `readSessionFile` decodes each record once, feeds `accumulateDailyMetrics` and materializes buckets after
  scanning. Exported `extractDailyMetrics` keeps its raw-line contract with the shared accumulator; cutoff,
  UUID and signature filtering remain.
- `test/read-session-file-work-budget-1192.test.js` counts decodes/bucket visits on disposable transcripts,
  including incomplete tails; it does not assert wall-clock throughput.
- Claude startup, `refreshFolder` and bridge rereads share `jsonl-scan.scanLines` through observed EOF:
  `CHUNK_BYTES` (256 KiB), 64-byte head/tail witnesses and the unterminated tail seed both indexes. Lazy
  bridge signatures stream only the original read’s byte length; neither path builds a whole-file UTF-8 string
  or all-lines array.
- Unreadable/truncated bridge signature evidence is unknown (`null`), never an empty list. Preserve/defer the
  group instead of certifying an over-count or failing the folder; see "Bridge history divergence". Metric
  buckets and bridge identity evidence still scale with content.
- `MAX_LINE_BYTES` (64 MiB) caps records before UTF-8 conversion for Claude, Codex, bridge signatures and
  refresh recounts. Oversized records are discarded through newline; an oversized unterminated continuation is
  marked skipped.
- Current golden output uses `CONTENT_GOLDEN_DIGESTS[SESSION_CONTENT_INDEX_VERSION]`. A
  content-version mismatch forces full validation, including unchanged oversized transcripts; file changes and
  forced rebuilds also revalidate.
- Streaming regressions inject a smaller line cap. `test/read-session-file-streaming-1180.test.js` uses a
  local 2 MiB fixture with an injected `readFileSync` limit; CI or `SWITCHBOARD_TEST_LARGE_TRANSCRIPT` runs
  600 MiB and checks peak RSS, metrics, tentative final message and complete-read stamp. Temporary files
  follow TMP/TEMP.
- Stable `ERR_STRING_TOO_LONG`, RangeError, TypeError or SyntaxError read/derivation failures persist negative
  witnesses in `cache_meta.readFailures`, keyed by relative source path, with filesystem/dependency
  observation and error code/type only. They are not successful `session_cache.fullReadStamp` certificates.
- Failed existing rows survive with null content stamps; new failures create no display row. Matching
  witnesses suppress startup body retries across reopen; changed/removed sources, force, content-version and
  configuration changes invalidate them.
- For Claude and harness folders, `refreshFolder` retries a negative witness only when `opts.files` names it
  or `matchesFullRead` no longer matches (including Claude sidecar/Codex title dependencies); a successful
  read removes it.
- Untargeted watcher/reconcile/add/unarchive refreshes skip unchanged witnessed sources. Claude cached rows
  may take unchanged/header paths but skip both pinned-size full reads and filtered-recount full reads while
  the witness matches.
- Transient I/O (EBUSY, EACCES, EPERM, EMFILE, ENFILE, EIO, EAGAIN), short reads and raced failures have no
  durable negative witness; legacy transient witnesses are ignored. Directory/title-snapshot failures still
  fail or replan the scope.
- Only deferred read-error codes arm in-run retries. `changed-during-read`, `raced-before-publication` and
  `bridge-sibling` remain eligible for reconcile/next startup without a timer; `bridge-evidence-unknown` is a
  retryable read error.
- A folder with only deterministic witnesses keeps its actual index mtime; outstanding deferrals zero it.
  Publication withholds failed sources’ bridge siblings too.
- A withheld deterministic-failure sibling stays deferred only if gone, stat fails, or file mtime/size differs
  from inventory `fileMtime`/`fileSize`, using `continuationMtime` and nullable-size rules. Never compare
  derived fields/full-read stamps: headers change `modified`/stamps, and predecessors can change
  merge/count/index attribution without changing sibling bytes.
- Unchanged siblings leave `filesDeferred` zero, preserve real folder mtime and permit bridge repair
  completion. Null-stamped withheld siblings still reread each startup. The metadata check runs only for
  failed-source groups; stat errors defer without failing the folder.
- Changed/deleted siblings keep mtime zero until reconcile publishes/removes them; transient/raced groups
  retain sibling deferrals. Publication checks contain one stamp per source.
- The worker reports each failed/deferred source once per attempt, independently of durable witnesses; main
  adds publication races and warns after replan checks, even if the writer later fails: `[index] read failed
  folder=<key> file=<basename> size=<bytes> error=<code|type>`.
- Diagnostic causes distinguish missing stamp (`changed-during-read`), publication race
  (`raced-before-publication`), group expansion (`bridge-sibling`, not proof of changed bytes) and unknown
  signatures (`bridge-evidence-unknown`).
- Subagent diagnostics include `file=<parentSessionId>/agent-<id>.jsonl`. Size is pre-read evidence, or the
  checked publication stamp, zero if unavailable; never log absolute source paths, transcript text or
  exception messages.
- Intermediate stale attempts suppress duplicate read warnings; exhausted replans log errors before failure.
  Unchanged negative witnesses do not warn again. Read/failed counters remain truthful on successful
  publication; `filesDeferred` counts sources after main validation.
- Startup can seal version/configuration with deferred/failed existing rows still uncertified; failed writer
  ACKs retain conservative pending state.

## Deferred retries and durable partial progress (#1193)

- Successful partial publication completes initial population and permits Projects reconciliation while
  retaining retryable-read folders. The single-flight population timer retries their union with
  publication-failed folders.
- Both success and failure branches in `populateCacheViaWorker` use the duplicated `[30000, 120000, 600000]`
  backoff array: three retries measured after each completed attempt. Automatic callers respect backoff;
  successful exhaustion clears retry state, failed exhaustion retains its latch, force resets it, shutdown
  cancels the timer.
- Every retryable folder participates in each scheduled attempt; persistent inaccessibility has no same-run
  recovery guarantee. Live-write deferrals and deterministic witnesses/bridge siblings arm no timer.
- Only outstanding sibling deferrals keep folder mtime zero for reconciliation; unchanged siblings of
  deterministic failures retain the real watermark.
- A scoped retry sets `populatePromise`, so `isIndexingFinished()` is false. `get-projects` observes
  population asynchronously and suppresses reconcile without awaiting population before returning cached
  projects. Success clears `projectsReconcileAfterPopulate`, even after a partial retry; later reconciliation
  respects the inline `5000` ms admission gate in `getProjectsSnapshot` and `projectsReconcileWait` conflict
  backoff.
- Partial progress uses existing folder version/configuration seals, per-row certificates and negative
  witnesses, without another journal/schema. Effects/certificate ACKs precede sealing; deferred rows remain
  null-stamped and failed unindexed files are rediscovered. Reopen selects those sources while preserving
  certified neighbors.
- Uncertified Claude subagents resolve persisted IDs against enumerated/classified relative paths. Exactly one
  match permits subset retry without treating identity as a successful read; missing/duplicate identities
  force conservative full validation. Version/configuration, rebuild, bridge and unknown-writer-outcome gates
  still apply.
- Tests: `test/session-cache-deferred-1193.test.js` covers retry/backoff/reopen and partial progress;
  `test/session-cache-deferral-causes-1193.test.js` covers cause-specific timers, unchanged siblings and
  replan warnings.

## Codex exclusions across warm starts (#1195)

- Codex no-session parses (empty/malformed-only files, missing cwd/metadata/prompt, subagents) persist `{
  stamp, excluded: true }` in `cache_meta.readFailures`. Exclusions have no error code, create no
  display/search/metrics row and are neither failures nor content certificates; only Codex accepts them,
  without another schema/content version.
- Completed null parses reuse stable observations. Unindexed subagents stop when a parsed `session_meta`
  identifies them; `CHUNK_BYTES` (256 KiB) bounds each read, not total header I/O if metadata is delayed or
  spans chunks. The worker compares initial/final evidence for early exclusions; both exclusion paths use
  normal source checks and writer publication.
- Skipping an exclusion requires matching identity, size, nanosecond mtime/ctime and effective title.
  Pinned-mtime changes reclassify; removal prunes the marker; force/version/configuration changes invalidate
  it. An existing row still requires read/deletion, never silent retention behind an exclusion.
- An untargeted folder refresh skips unchanged excluded files. Naming the file in `opts.files` or changed
  source/title evidence retries it; refresh retains its marker until a session is produced, and startup
  validates remaining markers against current sources.
- `test/codex-warm-exclusions-1195.test.js` reopens SQLite and checks two unchanged warm starts for five
  exclusion shapes, conversion, invalidation/removal and prior-row deletion. Controls cover
  hidden-but-certified exec rows, deterministic error witnesses and append-race recovery. These synthetic
  fixtures do not characterize external real rollouts.

## Local warm startup (#1144 A2, #1152 Codex)

- `populateCacheViaWorker` coordinates startup, manual rebuild, repair and bounded retries with one in-flight
  promise. `startupSnapshot` read-checks writer revision around rows, folder baselines, metadata and per-file
  continuation generations; dispatch always supplies explicit `folders` and `workerData.startup`. The scan
  worker never opens SQLite; remote `fileSubsets` retain their API.
- Selection unions filesystem/cached Claude folders, derives paths afresh (including
  `resolveWorktreePath(meta.projectPath) !== meta.projectPath`) and compares complete source/sidecar
  observations. Cold/interrupted population, empty cache/search, version/configuration changes and rebuild
  force full validation. Missing baselines, pending seals, repair and changed paths force the affected folder.
- Configuration changes durably invalidate local baselines, including disabled providers, before work.
  Disabled providers retain rows without transcript I/O; disabled Codex performs neither enumeration nor title
  loading. A force during a warm scan queues one full follow-up; configuration drift rejects stale results and
  coalesces a full follow-up.
- Repair markers clear only after accepted publication without deferrals. Watcher/reconciliation still
  discover changes in repair-marked folders but neither clears the marker nor seals the repair.
- Eligible folders use the subset reader with complete existing rows; empty selection emits unchanged.
  Changed/deleted bridge members expand old/new dependency groups through `mergeBridgeGroups`; suppressed
  physical mirrors without rows may reread.
- Enabled Codex days use a separate strict reader even with Claude disabled; filesystem/cached union includes
  vanished days, years and sessions roots. `harnessReconciliationFolders` still reconciles missing days.
- Codex identity combines validated date key and rollout filename UUID under the current sessions root. Check
  cached absolute `sessionFile` against that root and stamped basename; never use it to authorize reads from a
  previous `CODEX_HOME`.
- Invalid/ambiguous Codex witnesses force conservative reads. Duplicate filename UUIDs within/across days
  force affected days through full validation, including scoped replans; null legacy `fileMtime` forces
  reclassification even with a stamp.
- Each worker run captures one coherent external-title snapshot. Missing index means empty titles; unreadable,
  short or raced snapshot reads fail the scope. Certificates explicitly include the current effective title;
  deltas fully read only affected rollouts, skipping unrelated bodies.
- Worker and main recheck titles even for empty subsets. Stale days accumulate until worker completion for a
  shared scoped replan; `maxStartupReplans` is 2. Changed coherent snapshots replan; unreadable/incomplete
  snapshots fail scope; Claude publication proceeds independently.
- Cached-name repair uses the same source/naming fences and never promotes AI titles into user names.
- Codex folder results have `projectPath: null` and the full reader’s index watermark, including title-index
  mtime. Startup fully reads excluded rollouts only when a prior row may need deletion; early subagent
  exclusion creates no content certificate/deferral, but stable exclusion evidence persists as above.
- Codex deferrals use filename UUIDs and zero the watermark. Accepted publication seals the folder with
  deferred rows uncertified; unknown/failed publication retains pending state. Exec rows remain
  indexed/certified, with hiding applied by projection.
- The full-population flag selects totals even for forced rebuild on a warm DB; warm status reports changes.
  Body/auxiliary counters measure actual reads; title-cache bytes belong only to the folder that read them.
  Shared per-folder publication counts replace previous counts on scoped retry instead of double-counting.
- Strict inventory distinguishes confirmed ENOENT/ENOTDIR from inaccessible/incomplete scopes. Harness
  enumeration failures preserve cached days and the harness prefix as retry scopes, authorize no deletion and
  do not prevent Claude publication.
- Transient body I/O and short reads defer the source, retain its existing row and can coexist with successful
  day publication; raced reads also defer. Stable complete null parses delete prior rows; failed/raced reads
  retain them.
- Recheck missing paths before publication. Live rows survive until release, which removes
  cache/metrics/search together. After sealing a gone folder, writer-queued `completeGoneFolder` removes
  metadata only if still absent with no retained rows.
- Null Claude subagent parses preserve the initial sidecar observation and compare after parsing, including
  zero bytes, missing sidechain flags and empty content: stable null skips/deletes, sidecar race defers.
- Unresolved/budget-exhausted cwd follows the full-scan folder drop, including `cache_meta` removal and
  once-per-folder rejected-cwd warning; live-row retention still applies.
- Recheck parsed files after sibling/bridge reads and before publication; races defer dependency groups. An
  ordinary raced row may publish read content/metrics without a certificate only if no newer row replaced
  inventory; existing bridge groups stay untouched and stable neighbors publish normally.
- Header-only watcher updates may advance counts but cannot add post-full-read bytes to search body/token
  metrics. The null body stamp forces a full read next startup.
- A full scan converted to subset still deletes vanished inventory rows unless deferred. Effects/certificates
  ACK before sealing version/configuration, even with deferred sources; only uncertified sources reread next
  startup. Newly changed uncertified header rows defer instead of repeatedly invalidating the folder.
- Deferred generations clear only after accepted ACK, never clearing newer observations. Accepted non-deferred
  paths clear and run name derivation while another source remains deferred; zero folder marker alone never
  forces full reading.
- Stale results get fresh scoped snapshots, never blind replay: at most `maxStartupReplans` (2) fresh retries
  within the population. Snapshot failures stay scoped so other folders can publish; unrelated folders are not
  rescanned.
- Shutdown prevents new retries and terminates admitted workers through the registered scan-worker set.
  Population has no wall-clock deadline; the writer commands `effects`, `certifyFullReads` and `deriveCachedNames` use `commandTimeoutMs` (others the plain timeout): base timeout × max(1,
  ceil(rows/32), ceil(estimated bytes/32768)), capped by `MAX_WORK_COMMAND_TIMEOUT_MS` (10 minutes). Explicit
  remote/subset scans retain `SUBSET_SCAN_TIMEOUT_MS` (10 minutes).
- An interrupted publication can reuse durably certified matching rows in the same writer lifetime; retry
  still enumerates/validates sources and does not promise to skip forced/cold parsing. See
  [session-index-writer](session-index-writer.md), #1135.
- Population returns `{ok,...}`; initial completion, Projects reconciliation time and continuation-choice
  sweeping require success. Manual `rebuild-cache` calls `populateCacheViaWorker({ force: true })`, resets
  failed-folder scope/backoff (including exhaustion) and scans all enabled projects; concurrent callers share
  the flight, automatic `get-projects` retains retry policy.
- Filesystem and name freshness are independent. `session_name_derivation` records metadata
  revision/value/provenance and collision state; stale witnesses repair names/titles without body reads,
  preserving user-name precedence; collisions stay pending.
- Startup batches name derivations per folder. Each bounded worker unit pairs effect/certification with
  body-stamp and metadata-witness checks. Matching name certificates skip main-thread transcript stats;
  session deletion triggers certificate deletion. Name repair never advances body certificates and does not
  rewrite unchanged titles.
- `test/session-cache-warm-start.test.js` compares two stores on the same filesystem tree: every persisted
  session column, metrics, logical FTS content/MATCH, user metadata/provenance and seals, including
  continuation/worktree/bridge/subagent/workflow/header/title changes. Read counters include repeated bridge
  reads and completed bytes before failure. Scan fixtures must isolate Codex history as described under
  "Harness folders".
- `session_requests` and `session_request_commands` are data-dir-lifetime journals, not rebuildable cache.
  Schema migrations, folder/session/search/metadata removal and project-deletion receipt trimming must
  preserve ownership tombstones, consumed result bytes and conflict receipts; no cache/meta foreign keys.
  Readonly pre-migration opens do not require these tables; authoritative outcome queries use the ordered
  writer, never readonly snapshots. See [session-index-writer](session-index-writer.md) for ports,
  receipt/revision transactions and NORMAL durability.

## Search

- Worker (`workers/search-query.js`) and synchronous main-thread fallback (`searchByType` in
  `session-index-store.js`) call `createSessionSearch(db)` from `fts-match.js` on their own connections.
- `searchTerms` caps text at `FTS_QUERY_MAX_CHARS` (48), splits whitespace, strips leading `#`/`!` markers, and
  drops terms below `FTS_MIN_TERM_CHARS` (3 Unicode characters). `buildFtsMatch` quotes surviving terms with
  escaped quotes and joins them with `AND`; `PR 1243` becomes `"1243"`. Short-only input yields no FTS
  expression; title-only search restricts the expression to `title`.
- Do not keep one- or two-character terms in a trigram MATCH conjunction: they cannot match and would suppress
  the longer terms.
- `idLookupTerm` accepts a single full UUID, a 6–36-character hex/hyphen prefix with at least six non-hyphen
  characters and a digit, the same IDs prefixed by `agent-`, or a nonempty `sub:` ID. Ordinary hex words such as
  `facade` and `decade` do not take the ID path.
- Session searches use range lookups on the `sessionId` primary key and `idx_session_cache_agent`; create the
  agent index after column repair. ID hits precede deduplicated FTS hits and carry `idMatch: true`,
  `snippet: null`.
- `snippet(search_fts, 1, …)` selects the body column, including the unmarked opening for title-only hits.
  `runSearchQuery` stores snippets in `searchSnippets`; `appendSearchSnippet` displays one line and escapes
  everything except `<mark>` pairs.
- Enter calls `runSearchQuery` immediately on the current index. Of these search controls, only the refresh
  button awaits `rebuildCache()` before searching again. Between full reads, header refresh updates appended
  refs, not body text.
- `holdsSearchHit` opens matching subagent groups without changing saved expansion. During search every group's caret
  and container carry `data-search-open`; `renderProjects` does not carry old collapse state when either node
  has that flag, restoring saved expansion when search ends.
- Caret clicks during search override hit-driven expansion through `searchGroupChoices`, keyed by group and
  reset when `searchMatchIds` changes; they never write saved expansion.
- Hits absent from listed rows, including `hideSdkSessions`, hidden projects and disabled CLIs, produce
  `N matches in hidden sessions` in `#search-status`; no session or project hit produces `No sessions match`.
- **Show them** sends IDs through `search-reveal-hidden`; main retains them in `searchRevealedIds` (a `sub:` ID
  becomes its parent), and `hiddenSdkSessionIds` treats them like open sessions. Reload then search again. Only
  SDK hiding is bypassed: hidden projects and disabled CLIs stay hidden, still counted without a second button.
  Query change, clear or tab change drops the reveal; no setting is written.
- Full reads collect refs throughout the transcript, beyond the retained search text: `#N`/`!N` (2–6 digits),
  GitHub/GitLab PR/MR/issue URLs normalized to a signed number plus `owner/repo#N` or `owner/repo!N`, and full
  UUIDs excluding the session's own. Claude includes message text, `tool_use` inputs and `tool_result` text;
  Codex includes messages, tool calls, `function_call_output` and `custom_tool_call_output`.
- `REFS_MAX_ENTRIES` (2048) bounds the read working set, evicting oldest refs. `newestFirst` deduplicates and
  bounds the newest-first list by `REFS_MAX_CHARS` (4096); `searchBody` appends `\n[refs] a b c`, cutting text
  first to respect `SEARCH_BODY_MAX_CHARS` (32768). A full read rebuilds refs; rationale: [ADR
  0006](../../docs/decisions/0006-search-refs.md).
- Header refresh passes `onEntry` to `readMessageCount`, publishes appended refs as `upsertSearchEntries` with
  `refsMerge: true`, and the writer applies each merge as one unit. `mergeSearchRefs` merges the existing body
  through `mergeSearchBodyRefs`; absent search rows wait for a full read, and body text stays stale.

Tests: `test/search-query-1255.test.js` (query/ID and shared worker/fallback SQL),
  `test/search-refs-1255.test.js` (full/incremental refs, including Codex tools),
  `test/search-results-1255.test.js` (Enter/rebuild, hidden hits, DOM snippets and expansion through morphdom).

## Key files

- `session-index-store.js`: better-sqlite3 schema and prepared statements for `session_cache`, `session_meta`,
  `cache_meta`, `settings` and FTS5/trigram `search_fts`; writable production connection belongs to the writer
  worker.
- `db.js`: readonly `openSessionIndexStore({ readonly: true })` connection and settings mirror; re-exports the
  store surface, but mutations fail on that connection.
- `session-index-writer.js`, `session-index-writer-client.js`, `workers/session-index-writer.js`: main/cache
  command facade, worker client and writable-store owner; see [session-index-writer](session-index-writer.md).
- `session-cache.js`: indexing, refresh, sidebar projection and notifications for Claude project
  JSONLs/subagents and adapter-backed Codex rollouts. `main.js` owns the native watchers.
- `read-session-file.js`: full streaming `readSessionFile()` and bounded `readSessionDisplayHeader()`
  (`MAX_BYTES`, 256 KiB; `MAX_LINES`, 500 head lines; title tail bounded by `MAX_BYTES`).
- `encode-project-path.js`: `encodeProjectPath()` maps `/path/to/project` to `-path-to-project`; compatibility
  with Claude CLI encoding is an external assumption.
- `derive-project-path.js`: derive project paths from transcript `cwd`, collapsing worktrees to their repository
  with `resolveWorktreePath()`.
- `workers/scan-projects.js`: folder-streaming scan worker, including `workerData.startup`; see
  "Local warm startup".
- `projects-worker-client.js`, `workers/projects-query.js`: off-main `get-projects`; see
  "Projects query worker".
- `workers/scan-session-titles.js`: bounded header reads for name backfill; see
  "Session names and transcript refreshes".
- `jsonl-scan.js`: chunked line scanner (full reads and `readMessageCount`) with `CHUNK_BYTES` (256 KiB) and `MAX_LINE_BYTES`.
- `src/main/session-index/full-read-state.js`: content-index version, read witnesses, deterministic failures and
  startup deferrals.
- `src/main/session-index/message-count.js`, `src/main/session-index/read-counters.js`: shared count predicate
  and per-folder byte/read diagnostics.
- `cache-effects.js`, `folder-index-state.js`: projection-effect recorder and folder/transcript index mtimes.
- `src/main/projects/last-known-projects.js`: persisted sidebar payload (`get-last-known-projects`); see
  [ipc-bridge](ipc-bridge.md).
- `fts-match.js`: shared `createSessionSearch`, `buildFtsMatch`, `idLookupTerm`; see "Search".
- `workers/search-query.js`: independent readonly search worker; searches do not queue behind a scan.
- `src/main/session-index/session-refs.js`: `collectRefs`, `mergeSearchBodyRefs`; see "Search" and ADR 0006.
- `session-continuations.js`: continuation IDs, stamps and index; see "Continuation rows (#564)" and
  "Continuation index (#518B)".
- `subagent-attribution.js`: root, subagent and workflow path classification; see
  [subagent-observability](subagent-observability.md).
- `src/main/harnesses/` (`index.js`, `claude.js`, `codex.js`, `contract.js`): per-CLI folder ownership,
  transcript paths and Codex reads; see [cli-harnesses](cli-harnesses.md).

## Public surface

- Main reads through `db.js`; all production mutators below run through `session-index-writer.js` in the writer
  worker. `writer.initializeCache` injects the `cache-effects.js` recording adapter as `session-cache.js`'s
  `ctx.db`.
- Sessions: `getAllCached`, `getCachedByFolder(folder)`, `getCachedByParent(parentSessionId)`,
  `getCachedSession(sessionId)`; writer-only `upsertCachedSessions(rows[])`, `deleteCachedSession`,
  `deleteCachedFolder`.
- Session metadata: `getMeta`, `getAllMeta`; writer-only `setName`, `toggleStar`, `setStarred`, `setArchived`.
- Folder freshness: `getFolderMeta`; writer-only `setFolderMeta(folder, projectPath, indexMtimeMs)`.
- Search: `searchByType(type, query, limit, titleOnly)`; writer-only `upsertSearchEntries`, `deleteSearchType`,
  `deleteSearchSession`, `deleteSearchFolder`.
- Stats: `getDailyMetrics()` groups `session_metrics` by message date as
  `[{date, messageCount, toolCallCount, tokens, sessionCount}]`; `buildStatsFromDb` supplies the heatmap/daily
  bars. Also `getDailyModelTokens`, `getModelUsage`, `getTotalCounts`.
- Settings: `getSetting` uses `db.js`'s mirror by default; writer-only `setSetting`, `deleteSetting`.
- `touchCachedModified(sessionId, modified, fileMtime = modified)` is a writer-only single UPDATE of `modified`
  and `fileMtime`.
- `init(ctx)` wires cache dependencies, including `getMainWindow` for IPC events.
- `refreshFolder(folder, opts)` accepts `{files: Set<string>}` for targeted refresh; absent/empty scope walks
  the folder. It returns `true` for structural change, `'activity'` for activity-only change, or `false`; the
  writer facade resolves after effects ACK.
- `populateCacheViaWorker({ force } = {})` resolves `{ok, error?}` and shares one in-flight promise. A forced
  call during a non-full run queues one forced follow-up; warm scans use startup selection
  ("Local warm startup").
- The scan worker streams `{type:'folder', result, current, total}` and final `{type:'done'}` messages rather
  than buffering the tree. Each folder is written as it arrives; renderer pushes are coalesced by the population
  notification rule below, not emitted immediately per folder.
- `buildProjectsFromCache(showArchived)` sorts/groups sidebar rows and computes missing state. Eligible live
  plain terminals from `activeSessions` are synthetic rows titled `Terminal` without JSONLs; the sidebar
  displays that payload rather than the renderer's terminal object. `isPanelShellSession` excludes panel shells;
  see [panel-terminal](panel-terminal.md).
- `notifyRendererProjectsChanged(cause)` uses structural, activity and population timing rules under
  "Watcher notification rules".
- `sendIndexingProgress()` emits `indexing-progress` only for `coldStart = !isInitialScanComplete()` captured at
  population entry. `populateCacheViaWorker`'s `progress` closure uses a 250 ms literal interval; first and
  `done:true` events bypass it. The first-run banner retains an error-bearing completion instead of hiding; see
  [ipc-bridge](ipc-bridge.md).
- Path helpers: `deriveProjectPath(folderPath, folderName, opts)`, `resolveWorktreePath(cwd)`.

## Watcher notification rules

- The local watcher awaits `writer.refreshFolder` for existing dirty folders and `writer.dropFolderRows` for
  vanished folders, processes later folders even after a change, and prioritizes structural over activity
  changes. Additions/deletions, changed folder project paths and removed cached empty projects are structural;
  live PTY rows survive disk-driven deletion.
- Pending bridge repairs invalidate the full-index seal without preventing incremental discovery.
- Compare the refresh's existing rows with final upserts; do not add a folder query or complete projects build
  per watcher event.
- `PROJECT_ROW_FIELDS`: `sessionId`, `folder`, `projectPath`, `summary`, `firstPrompt`, `created`, `slug`,
  `scheduleSlug`, `aiTitle`, `customTitle`, `parentSessionId`, `agentId`, `subagentType`, `description`,
  `workflowRunId`, `bridgeSessionId`, `mergedIntoSessionId`, and SDK membership derived from `entrypoint`.
  `PROJECT_META_FIELDS`: `name`, `starred`, `archived`, `nameSource`, `nameRevision`. Normalize empty optional
  values.
- Nullable `workflowRunId` is added via `cols.has` without reindexing. The classifier accepts five-part workflow
  transcript paths, excluding journals/unknown depths. Cold and targeted reads reject symlinks/junctions from
  parent through run directory. Full/header reads preserve the run ID so `resolveJsonlPath` reuses the cached
  child path without a full body read per flush.
- Workflow payloads include run ID and title from `<parent>/workflows/<run>.json`, cached across builds by path,
  `mtimeMs` and size; missing/unusable snapshots fall back to the run ID.
- Snapshot events use the watcher debounce and notify projects without refreshing transcripts or widening
  targeted scopes. Compare observed titles: status-only repeats stay quiet; an absent title baseline notifies.
- Deleted snapshots use the run ID as the watcher baseline, notifying on change or missing baseline, including
  same-flush folder pruning; repeated deletions stay quiet. Retain the baseline only while the project folder
  exists. Prune folder scope before snapshot reads; partial JSON preserves the watcher's last title baseline.
- Local startup/projects reconciliation (bounded by `RECONCILE_THROTTLE_MS`, 5000) stats each parentless local
  `agent-*` candidate once and requests a full refresh on a failed root-JSONL stat regardless of index
  freshness. Successful repair removes the ghost condition; real legacy root files remain.
- Remote subsets remove an old root `agent-<id>` row when upserting/deleting a workflow transcript only if its
  root file is absent from the mirror; existing roots survive even outside the subset. Deletion/regrouping uses
  writer effects; see [subagent-observability](subagent-observability.md#workflow-agent-transcripts-875).
- These inputs feed `buildProjectsFromCache` and `mergeLocalBackgroundSessions`: names, timestamps/counts,
  schedule/slug/parent grouping, archive/SDK visibility and bridge membership/heads. `buildSessionItem`,
  `buildSubagentItem` and schedule groups consume the results; folder `projectPath` also supplies empty
  projects.
- For local parent rows, `sidebarContinuation` compares absent/empty, unusable, or normalized successor IDs
  using `format`, `complete`, `unresolved`, `ids` and `mtime` validity against `fileMtime`. Ignore offsets,
  stamps, head/tail witnesses, `textContent`, metrics and folder freshness.
- `PROJECT_ACTIVITY_FIELDS` are `modified`, `fileMtime`, `messageCount`. Cache writes/freshness checks remain
  immediate, including mtime fallback after failed headers; activity-only flushes request cause `activity`.
- `ACTIVITY_NOTIFY_MIN_MS` (30000), beside `NOTIFY_THROTTLE_MS` (1500), delays the first activity push and
  coalesces later activity without restarting its timer. Ordinary structural pushes use leading/trailing
  `NOTIFY_THROTTLE_MS`; any emission satisfies pending activity. Timers are unref'd and cleared on shutdown,
  which refuses new notifications.
- `modified` drives recency sorting/day filters/group recency/subagent previews and resume confirmation dates.
  Sidebar/group/grid labels use `formatDate` (just now, minutes, hours, days, date); sidebar labels tick every
  30 seconds in `public/app.js`'s interval. Session/subagent `messageCount` remains an exact integer from the
  append cursor; the renderer has no session `fileMtime` consumer. Busy/attention and running-subagent counts
  use separate events.
- Merged heads use `lastConversationAt`, with `modified` fallback for missing conversation evidence
  ("Row head: last conversation time (#1282)"). Activity-only head changes share the activity notification
  window; a new mirror adds a row and is structural.
- `conversationParts` is assembled after background merging and contains root/merged IDs, metadata `name`,
  `aiTitle`, `summary`, and each original cached part's own `modified`/`messageCount`, including already-grouped
  background continuations and bridge members.
- An unindexed local background head uses its live descriptor's non-collision name and valid start time; indexed
  parts retain their cached data. Use loaded rows/descriptors/metadata, including remote mirrors, with no extra
  IPC/query. The renderer's merged-member index points to aggregates and cannot supply per-part names/dates.
- `buildSessionItem` shows the head's short ID and `N parts`. `appendSessionPartsMenu` sorts own-part timestamps
  newest-first and uses the existing transcript viewer and main clipboard bridge; absent names/dates display
  `Untitled conversation` / `last active unknown`.
- Parts is an inline session-context submenu: outside click, Escape and page scroll dismiss; internal scroll
  keeps it open. Arrow keys, Enter/Space, Right/Left and Home/End navigate.
- Keys from a control outside the menu dismiss without consuming its key/focus; modified navigation keys pass
  through. Actions restore a connected opener unless the action took focus elsewhere. Failed Copy id shows a
  persistent error with short ID, reason and retry instruction.
- Busy/attention bypass projects reload through `cli-busy-state` / `terminal-notification`, immediate
  `setActivity` / `setAttention`, and the active-session poll's `reconcileBusyState`. CLI/background status,
  remote and archive producers keep their own notification paths.
- Background job notifications compare additions/removals and `state`, `name`, `nameSource`, `sessionId`, **and
  `transcriptPath`**.
- Population requests a scan notification for every processed folder, even empty ones. While `populatePromise`
  exists, `scan`/`conflict` causes coalesce with `POPULATE_NOTIFY_MIN_MS` (10000); settlement flushes the
  pending causes, including on failure. Folder persistence remains progressive.
- Notifier callers supply a cause; `activity` selects the delayed path, `scan`/`conflict` select population
  coalescing during population, and other causes identify structural producers. See `docs/activity-trace.md` for
  `projects.changed` and the renderer frame probe.

Tests: `test/workflow-subagents-875.test.js`, `test/workflow-followup-886.test.js` (identity, symlink guards,
  repair and snapshot baselines), `test/dom-sidebar-parts.test.js` and `test/dom-sidebar-bg-parts.test.js`
  (own-part data, actions, keyboard/focus and error notices).

## Watchers during the cold scan

`publishScannedFolder` yields every 50 source or row checks, including post-ACK name preparation, and queues complete publications per folder across scan workers. Configuration/title and inventory checks still precede writer admission, the writer rechecks its witnesses, and names and continuation completion still follow the body ACK.

- `refreshFolder` computes on main inside the writer facade and fully reads an uncached Claude transcript. Never
  let cold-scan watcher refreshes repeatedly full-read live uncached histories on main: blocking main also
  blocks IPC/preload initialization and timers.
- `coldScanInFlight()` returns `populatePromise` only when the population began with `!isInitialScanComplete()`;
  otherwise null, including later forced rescans.
- Before cold-scan deferral, local `detectSessionTransitions` and harness `resolvePendingLaunches` still run in
  their flush. Existing local folders retain reported file scopes; harness watchers retain folders. On success
  or failure, merge them into pending work and flush; a full-folder scope dominates a targeted scope.
- Replay uses Claude's existing-row display header, incremental count and bounded continuation path **when the
  scan cached that row**; after an unsuccessful scan an uncached row can still require a full read.
  `needsFullRead` can also force a filtered/bridged recount. Changed Codex mtime/size requires a full
  `refreshHarnessFolder` read; it has no header-only path.
- Exit flushing also defers existing-folder changes during cold population; an interrupted initial scan leaves
  `initial_scan_complete` unset for the next launch.
- Harness `close()` cancels debounce and clears pending/set-aside folders. Flush checks membership in
  `harnessWatchers` at entry and before each folder, preventing replay after disable.
- `restartHarnessWatchers()` keeps enabled, healthy watchers at the same root; it closes disabled/moved ones.
  `startHarnessWatchers()` skips a live watcher already at that root: toggling Claude must not lose pending
  Codex work.
- Native `error`/`close` or explicit `close()` marks a harness watcher dead. Restart replaces enabled dead
  watchers at the same root and transfers queued/set-aside work via `takeQueued()`, flushing immediately. It
  also empties the old flush's registered remaining-folder array, excluding the folder already submitted to the
  writer.
- Deferred maps/sets deduplicate folders and local filenames without a cap; memory grows with distinct paths
  touched during the first scan.

Tests: `test/cold-scan-watchers.test.js` covers deferral/replay, unrelated CLI toggles, dead-watcher replacement
  and transfer of an unfinished flush.

## Incremental message counts

- `isCountedMessage` counts user/assistant records and legacy `message` records with those roles;
  summaries/bookkeeping do not count. Full reads, including worker scans and filtered bridge baselines, seed
  nullable JSON `session_cache.messageCountIndex` alongside the count. Writer upserts persist both; column
  reconciliation preserves existing rows.
- Changed legacy rows without a cursor scan once. Header recount resumes from the last sealed newline,
  preserving filtered baselines on valid growth; the cursor stores sealed/tentative counts, byte offset, exact
  stamp and 64-byte head/tail witnesses. A valid unterminated message counts immediately; completion/sealing
  replaces its tentative contribution.
- `readMessageCount` uses `jsonl-scan.scanLines`: `CHUNK_BYTES` (256 KiB), at most one unfinished record bounded
  by `MAX_LINE_BYTES` (64 MiB), with oversized records discarded through the next newline. The cursor stores
  witnesses/counts, not the transcript body.
- Local growth requires the same file identity and matching witnesses. Remote `alias::folder` growth allows
  identity replacement with matching witnesses because transport uses copy/append/rename; it preserves filtered
  baselines without a full reread/remerge. Shrink, witness mismatch or changed mtime at equal size recounts from
  zero. Bounded witnesses cannot prove an arbitrary rewrite preserved the whole prefix: keep the local identity
  check.
- Counts refresh for subagents and even when display-header parsing fails.

### Row head: last conversation time (#1282)

- `conversationAt` and `sealedConversationAt` track the newest counted-record `timestamp`, separating the
  tentative tail. Full `readSessionFile` applies bridge cutoff/exclusions; incremental `readMessageCount`
  advances over appended records. `summary`, `custom-title`, `ai-title`, `last-prompt`, `queue-operation`,
  `continued-in`, `file-history-snapshot`, `system`, `bridge-session`, `schedule-provenance` and all other
  non-counted records are not conversation.
- Only rolled-head selection uses `lastConversationAt(row)`: linear continuations/compaction mirrors in
  `buildProjectsFromCache`, and background `newestMember`. Header refresh still sets `modified` to file mtime
  for sidebar/grid sorting/dates, project/archive activity, Parts/chooser dates and resume text. Heatmap uses
  daily metrics; search policy is unchanged. Metadata-only append changes an old part's last-active/sort time,
  not its head; single-part rows are unaffected.
- These fields use the existing witnessed/upserted `messageCountIndex` JSON, without a schema change.
  Null/unparsable cursors or missing `conversationAt` (no timestamped counted record, Codex or legacy rows) fall
  back to `modified`. `SESSION_CONTENT_INDEX_VERSION` (3) forces version-mismatched folders through a full read
  and rewrites their cursors.
- Before that full read, a changed cursor without `sealedConversationAt` recounts from byte zero; a filtered
  cursor requests a full read, never extension without a base time. Count changes remain activity-only under
  `ACTIVITY_NOTIFY_MIN_MS`; FTS and metrics retain their full-read policy.
- Unreusable bridge cursors, including pending tails/legacy cursors, use full-read/bridge-union merge so recount
  cannot restore copied prefixes. `bridgeSessionId` also selects this path for divergent UUID-filtered rows
  lacking `mergedIntoSessionId`; sealed mirror appends retain the filtered count and read only added records.
- A failed required full read falls back to header/mtime update, preserving cached count and advancing freshness
  so unchanged watcher flushes do not retry. Full reads share the final stamp check for count and continuation
  indexes.
- Count reading has a separate budget from `CONTINUATION_BYTE_BUDGET` (1 MiB per refresh). Remote parents can
  spend that continuation budget rebuilding after rename **in addition to** bounded display head/tail reads and
  the count suffix; subagents skip continuation scanning.

Tests: `test/session-cache-message-count-1017.test.js`, `test/session-cache-message-count-1017b.test.js`,
  `test/row-head-metadata-1282.test.js` cover persisted counts, cursor invalidation and metadata/message head
  selection. Real-store tests use `test/fixtures/conversation-store.cjs` and skip when `!openStore.supported` on
  Node 20; scan fixtures must isolate Codex history as described under "Harness folders".

## Projects query worker

The Projects read path builds sidebar snapshots while the writer owns durable index changes; the contracts below cover publication, recovery and the identities exposed to the renderer.

- `get-projects` uses `projects-worker-client.js` → `workers/projects-query.js`: an independent readonly, `fileMustExist` connection to `DB_PATH`, with WAL enabled by the writer. A short transaction snapshots `session_cache`, `session_meta`, name provenance, `cache_meta`, settings and deletion fences before filesystem work.
- Reconciliation and both builds reuse `session-cache.js` through an in-memory adapter recording ordered effects; the Projects worker never writes SQLite. Synchronous helpers remain for explicit archive operations and tests.
- The IPC handler and dispatch-time `canReconcile` suppress reconciliation throughout population, including already-queued reconciles; the worker also requires `initial_scan_complete`. Warm writes outside population retain normal reconciliation and conflict checks.
- Main observes cold and warm population: an `ok` result with `initial_scan_complete` advances `projectsReconciledAt` and clears reconciliation debt, including successful publication with deferred sources. Failure retains debt for the next eligible attempt.
- `projectsReconciledAt` records accepted reconciliation or successful population; `projectsReconcileAttemptedAt` records admission even on failure. Overlapping loads coalesce; both ordinary admission and post-populate debt respect the attempt interval.
- Main owns worker reconcile throttling: its `5000` interval duplicates `RECONCILE_THROTTLE_MS` in `session-cache.js`; worker calls bypass the helper throttle. These values remain revisable together.
- Async reconciliation logs a missing projects directory and resolves; per-folder error boundaries let later folders proceed. Deleted deferred transcripts, vanished folders and unresolved folders clear deferred work only after publication ACK; final synchronous refresh validates stamps without an intervening await or cache-index write.
- The relay validates SQLite `total_changes`/`data_version`, `_writer_revision` and projected live state before submitting effects without an intervening await, then refreshes its DB token after its own ACK. Concurrent watcher, scan, settings or live changes stop further writes and require a new snapshot; already-committed batches remain.
- Progress is emitted after a folder only for effects or changed retained live rows. Main copies retained rows back for `releaseLiveSession`; unchanged folders produce no progress. Pending repair markers permit discovery but survive incremental reconciliation.
- The client has one active and one pending job; each owns its callers. Pending `reconcile`, `readOnly` and `measureBytes` options OR together. Caller deadlines include queue time (`timeoutMs`, default `30000`); reconciliation retains its original `RECONCILE_TIMEOUT_MS` hard ceiling.
- Generic `maxDiscards` defaults to 3; main selects 1. Deletion-epoch conflicts allow an additional read-only dispatch (`Math.max(2, maxDiscards)`) without replaying old effects. Exhausted effect-bearing conflicts reject; effect-free, non-reconciled replies without retained-row changes may be delivered stale.
- Caller expiry abandons a read-only build, but a reconcile keeps its bounded retries and original hard deadline. Late acceptance invokes `delivered: false` and notifies the sidebar. Only timeout resets detach receive queues; shutdown awaits every detached/unsettled receive chain and worker termination before closing the writer.
- Unrecovered conflicts return the exact `projectsError` envelope recognized by preload to paired and boolean callers; main keeps no fallback result cache or full-result clone and never reassembles or persists rejected lists.
- A rejected event reload keeps previous/provisional lists without committing a generation or announcing trigger readiness. Startup separately runs restore after its two immediate load attempts, even if both reject.
- Effect-free stale results carry current worker rows; paired replies expose `projectsStale: true`, while boolean replies remain arrays. Stale results never replace persisted last-known lists, and neither stale nor conflict immediately notifies the renderer.
- `queueProjectsRetry` coalesces failures into one unrefed timer, excludes concurrent retry runs and becomes inert on quit. Stale/unavailable retries wait the `5000` interval or reconcile backoff; other errors use `[5000, 30000, 120000]`, logging each tier once. A non-stale success resets failure/log state; a successful retry sends one reconcile notification. Retries run regardless of renderer visibility; persistent contention costs at most one background refresh per 5 s, with no renderer feedback loop.
- Expected conflicts log at info with dispatch count, reason and changed live components; real errors retain their error path.

### A reconcile that loses to writes

- A foreground lost reconcile gets a separate fresh `readOnly` build: no effects, retained rows or reconciliation, so conflicts cannot reject it; live changes may make it stale. `readOnly` cancels a reconcile when merged into pending work, whereas `reconcile: false` does not.
- Background retries use `requireReconcile: true` and retain the conflict envelope; a plain effect-bearing build still rejects. Trigger lookups accept the fresh fallback but refuse stale results.
- `projectsReconcileStreak` counts a shared rejected job once. Admission/retries wait `5000 * 2 ** (streak - 1)`, capped at `30000`, from the last admitted attempt. Only accepted reconciliation or successful population clears it; unadmitted/cancelled reconciles re-arm the timer. Continuous writes need not converge.
- Log one `reconcile conflict` when a streak opens and `reconcile accepted` on acceptance, including count/duration when closing it. Plain-build conflicts log separately; quit/populate have no closing line, and jobs whose callers all expired do not enter the streak. Tests: `test/projects-reconcile-conflicts-1272.test.js`.

### Lost watcher refreshes

- Failed watcher scopes return to `pendingChanges`: targeted filenames union, full-folder `true` dominates, other folders still run and successful changes notify. Retries re-read current files, never replay rejected effects; process exit relies on startup recovery.
- `WRITER_STALE` logs at info and waits `5000`; other per-folder failures use `[5000, 30000, 120000]` and log only the first/tier changes. Success resets that folder. One timer selects earliest due work; new events do not postpone failures, and healthy folders retain the `500` debounce.
- `test/projects-conflict-loop.test.js` runs the shipped handler/client/watcher with controlled writer races, timers and disposable files; it checks bounded contention, convergence, population debt, lost-event scope merging and error classification.
- `getProjects(false/true)` returns arrays; `loadProjects` invokes `getProjects('both')` once for `{defaultProjects, allProjects}`. Build false before true to preserve archive-reappearance effects; keep separate arrays until renderer dedup, and sample global settings after the reply to exclude newly archived pending sessions.
- Search, archived parents/subagents, SDK/hidden-repository filters, remote placeholders, pending sessions and plain/panel terminals retain their policies. Worker failure rejects IPC; event loads keep prior lists, with loading status for an empty-list error and no persistent S3 notice.
- Startup paints only the last accepted paired reply as inert provisional rows ([ipc-bridge.md](ipc-bridge.md), "Last known projects"), retries once immediately, then runs restore; after both failures it schedules three more reloads at `1000` intervals, stopping on success. Scheduled and exit persistence wait until `restoreWorkingSet` reads `global.openWorkingSet`.
- `main.loop` uses the existing `1000` interval while `TRACE.on`; `lagMs` is nonnegative lateness, not a percentile, and misses stalls ending before the tick. Rebase after every callback even with tracing off; stop on quit.
- External OS assumption (unverified): sleep/resume may produce one large `lagMs` sample.
- `SWITCHBOARD_MAIN_LOOP_HISTOGRAM=1` is read once at startup; only tracing enables `monitorEventLoopDelay({resolution: 20})`. `maxMs`/`p99Ms` convert nanoseconds to milliseconds, with a resolution floor even idle (a ~32 ms value at idle is not a stall); tracing off disables the histogram.
- `ipc.get-projects.totalMs` includes queue/retries; `rows` counts snapshot rows. Requested `replyBytes` is UTF-8 JSON size of the selected worker view before main placeholders/archive/attachability changes, not final IPC framing. Main consumes the number without serializing the result.
- Test pointers: `test/app-projects-single-invoke.test.js`, `test/get-projects-worker-wiring.test.js`, `test/projects-worker-client.test.js`, `test/projects-worker-equivalence.test.js`, `test/main-loop-monitor.test.js`, plus cold-start/pending/archive tests. `test/projects-conflict-loop.test.js` pins the conflict-loop pass counts (11 builds, 1 reconcile, 0 notifications; pass counts, not CPU measurements). Preserve the 51-caller arrival probe, retry deadlines, generic three-conflict stale/rejection cases, event recovery, startup retries and pre-read persistence coverage.
- Worker equivalence needs an isolated real WAL database and a second unreconciled copy: apply effects and compare `session_cache`/`cache_meta`; omitting an upsert must fail. `projects-worker-delayed.cjs` intercepts the shared helper with `Atomics.wait` after folder publication, never a production delay seam; cover hung sweeps and zero unchanged/one changed-folder progress. The remaining Electron equivalence/progress fixtures require their dedicated CI environment.
- Slow and hung real-worker scenarios live in `test/projects-worker-slow-reconcile.test.js` and run under plain Node. The writer and query-worker loader share `conversation-store.cjs`'s SQLite constructor (native binding when compatible, otherwise Node 22's SQLite adapter); Node 20 skips these scenarios when its native binding is unavailable. The loader evaluates the actual `workers/projects-query.js` with its filename and native relative imports.
- The parent waits for the child's `close` event (including drained output), and the fixture awaits `client.shutdown()` before closing the writer. It does not impose a second 10 s synchronous-spawn deadline. `RECONCILE_FIXTURE_TIMEOUT_MS = 120000` is the test's single safety ceiling, matching the bounded local test command; it includes startup, SQLite setup, work and cleanup, rather than asserting their total performance. The test signal terminates the child on cancellation; node:test reports a timeout, while other abnormal exits include code, signal and captured output.
- Issue #1432's parent-bound failure reproduces on Windows Node 22 by setting `PROJECTS_WORKER_FOLDER_DELAY_MS=5200`: two actual folder publications plus 10.4 s of injected delay exceed the former 10 s child bound (`null !== 0` at 10.03 s); the event-waiting version completes the same work in 10.92 s. Normal runs retain the 200 ms delay and the client's 100 ms caller deadline. The production reconciliation ceiling is unchanged. The reported CI success marker precedes fixture cleanup, so this reproduction establishes the parent's failure mechanism, not the precise source of CI's post-marker delay. Electron/Windows CI teardown still needs verification.

### Memory queries

- The lazy filesystem Memory worker has its own queue/deadlines/hard ceiling/bounded conflicts, sharing the Projects protocol pattern but no SQLite reader or reconciliation lane. FTS deltas are prepared off main, applied in guarded yielding batches, and unchanged files are not re-indexed. `getKnownProjectPaths` stays on main for explicit guarded reads/saves, never list loading; see [viewer-panel.md](viewer-panel.md#file-list-workers).

## Invariants

- Population shares one promise through scan-worker termination; per-folder read/write failures do not stop other folders. Failed/deferred scopes use `[30000, 120000, 600000]` in both success-with-deferrals and failure branches: keep the duplicated schedules aligned. Exhausted failures wait for startup/forced rebuild; successful deferral exhaustion clears retry state.
- Shutdown/new scans cancel the retry timer; `retryTimerFired` bypasses only the deadline check against early wakes/clock rollback. Log synchronous and rejected-promise timer errors. Failure status names first folder/reason and remaining count; success sends done and clears it after the `5000` timeout. `init({now})` injects the clock; startup resets retries.
- Unknown remaining scope after enumeration failure or worker crash retries all eligible local folders under the same backoff (`folders: null`), not necessarily the previous subset. Successful subset publication marks the initial scan complete because prior committed folders remain.
- `modified` is an ISO8601 string; canonical day derivation is `substr(modified, 1, 10)`. Never switch to epoch milliseconds without migration.
- For local Claude transcripts, `session_cache.folder` is `encodeProjectPath(absolutePath)`. Remote keys include `<alias>::`; harness folders such as `codex/<date>` use their adapter contract, not the Claude encoder.
- Writable SQLite open enables WAL; production writes use the single writer worker (ADR 0004, [session-index-writer.md](session-index-writer.md)). Main reads through a readonly connection; mutations there throw `SQLITE_READONLY`.
- `refreshFolder` is idempotent for repeated `opts.files`; `filePathToDbId` provides O(1) cached-id lookup.
- `readSessionDisplayHeader` refresh merges into cached rows, preserving `textContent`, `aiTitle` and other unavailable fields. A visible `scheduleSlug` replaces the cached marker; null clears it only with `scheduleSlugComplete` (whole file within `MAX_BYTES`/`MAX_LINES`, no parse failures). Incomplete negatives preserve it; failed headers retain the mtime-only fallback.
- FTS upserts accept mixed `{id, type, folder, title, body}` entries; types are `session`, `subagent`, `memory`, `work-file`.
- Never await cold population in `get-projects`: missing marker or unfinished indexing starts background work; empty cache/search also does so unless local repair markers already own recovery and returns cached results plus on-disk project names. Per-folder `notifyRendererProjectsChanged` supplies progressive results; entrypoint backfill, archive persistence, remote placeholders and attachability stay on main.
- Rows do not prove completion: `initial_scan_complete` is written after successful final scan/publication, backfilled by migration v8 for older completed caches, and cleared on schema-reconciliation wipes. Interrupted scans safely replace folders; never run synchronous main reconciliation to fill missing rows. Without the marker, empty-folder builds use nonpersisted `decodeProjectFolderBestEffort`, never `deriveProjectPath`.

## Transcript size freshness (#740)

- Both unchanged-row guards compare stat size with nullable `fileSize` and `fileMtime`. Full, scan-worker, subagent and header paths persist size. Legacy null size uses a one-column `setCachedFileSize` effect, without content invalidation, full read, `modified` change or structural notification, even for linked continuations; pre-observation growth cannot be inferred.
- A same-mtime size change on an unlinked/subagent row takes full-read/bridge publication only if the total file fits the remaining `CONTINUATION_BYTE_BUDGET` (1 MiB); it reserves the remaining budget and updates counts, title, top-level message timestamps, FTS and metrics together. Later known linked rows defer unless verified EOF fits; prepared continuations retain their separate budget and targeted retries.
- Larger files, shrinkage beyond that cap and ordinary advancing-mtime changes use bounded headers/counts: display and recorded size advance, but body/metrics and possibly counts stay cached until full scan. Subagents keep filesystem timestamps; linked continuations keep stamp validation/preparation/race deferral.
- A pinned full read returning null must not cause another full read in that walk: fall back to header/counts, record size, clear obsolete continuation index/full-content certificate and preserve display fields without a usable header. The next unchanged walk skips it; size-only adoption would leave a stale stamp forcing another scan.
- Version-independent reconciliation adds `fileSize INTEGER` without wiping rows; recorded size effects and full/header upserts all use the writer worker, including Projects effects. No additional writable connection.

## Transcript cwd trust (issue #385)

- **Transcript cwd trust**: `verifiedTranscriptCwd(cwd, folderName)` accepts an absolute cwd only when `encodeProjectPath(path.resolve(cwd)) === folderName`, or it equals the recorded remap. Reuse this helper for schedule-registry seeding; untrusted cwd must not select launch/sandbox/schedule filesystem paths.
- `remap-project` records `folder → newPath` in durable `projectRemaps` before rewriting every transcript in the existing encoded folder, without renaming that folder; main orchestrates the writer command rather than mutating its readonly DB. `setRemappedProjectReader` is installed by cache `init`, and scans receive `workerData.remaps`. Do not require directory existence to validate the remap.
- Local `deriveProjectPath` verifies head/tail cwd before worktree collapse; no verified cwd yields null. Sidebar paths, `session.projectPath`, `cache_meta`, `getKnownProjectPaths`, cold scans and schedule creation/registration inherit this trust; launch registration itself stays plain.
- `storedProjectPathMatchesFolder` accepts an exact encoded path, supported worktree repository suffix or remap. Invalid stored metadata is re-derived even with unchanged folder mtime; changed project paths rewrite unchanged rows. Unresolvable folders drop non-live rows through `dropFolderRows`, retaining live PTYs.
- `resolveSessionRealCwd` verifies each on-disk folder for the id, trying another on rejection, including worktrees; none means main falls back to requested project path. Consumers include resume/fork, Changes/panel terminal/path links, subagent worktree discovery and `SWITCHBOARD_SANDBOX_PROJECT_FOLDER` sandbox bind cwd; `create-schedule-session` uses `mkdir enc(projectPath)`. Remote paths use `{remote: true}` without local verification or local filesystem opening.
- Report rejected cwd once per folder with `[session-cache]`, folder and first rejected value; cold-scan messages relay that warning to main.
- `encodeProjectPath` hashes only names longer than `ENCODED_NAME_MAX` (200), using a 32-bit hash over raw path characters. Sanitizing/truncation/hash collisions remain possible; do not normalize before hashing. A mismatching symlink/realpath cwd is rejected; previously saved renderer restore paths are not re-verified here.
- External CLI assumption (unverified): its folder naming uses the same raw-character hash as `encodeProjectPath`; a CLI naming change can invalidate otherwise legitimate cwd values.
- The Linux sandbox exposes the project subtree and only its own encoded transcript folder read-write; other transcript folders stay readonly. Never trust a forged descendant cwd merely because the session can create files there: `verifiedTranscriptCwd` must protect schedule paths and launch/sandbox scope.

## Bounded cwd scan

- Read cwd only from bounded windows (`CWD_SCAN_BYTES`, 256 KiB), never the whole transcript on a watcher flush. A cwd present only between head and tail windows is invisible.

## A transcript moved into a worktree folder

- External CLI assumption (unverified): `EnterWorktree` may move a transcript from `enc(P)` to `enc(P/.claude/worktrees/x)` without rewriting earlier root cwd records; later records carry worktree cwd and the old folder may disappear.
- `extractVerifiedCwdFromJsonl` returns the first verified head cwd. First rejection stops scanning unless `mayBeWorktreeFolderOf` matches that cwd or an ancestor; then search the rest of the head and tail newest-line-first. Every accepted cwd still must verify against the containing folder.
- Long-path `encodedFolderMayExtend` applies sanitization and the encoder cut to the worktree prefix; it authorizes more bounded reading, never trust. `storedProjectPathMatchesFolder` retains its separate exact prefix check.
- Tail budget is `DERIVE_TAIL_BUDGET_BYTES = 4 * CWD_SCAN_BYTES` (1 MiB); each window uses one preceding alignment byte. Incomplete file reads are not memoized. If derivation remains unresolved, budget skips, stat/open/read failures and folder/session-subdirectory listing failures report `opts.onIncomplete` and store `indexMtimeMs: 0`; a later verified cwd can still resolve that pass.
- Per-folder `resumeAt` (`RESUME_MAX`, 1024) starts the next derivation at the first budget-skipped transcript, never a failed file. Complete unresolved scans enter `unresolvedMemo` (`UNRESOLVED_MEMO_MAX`, 4096), keyed by path/folder/size/mtime; subsequent passes skip memoized files without starving later candidates. Remap writes change mtime and invalidate evidence.
- External CLI assumption (unverified): append-only writes avoid stale unresolved memos. A same-size rewrite with restored mtime can retain stale memo evidence.
- Local `deriveProjectPath` and `resolveSessionRealCwd` use verified head/tail scanning. Remote cwd stays head-only; Touched keeps verified head-only `extractCwdFromJsonl`, because a later worktree cwd must not reinterpret earlier relative touches. A rejected moved head leaves those touches unresolved.
- A last line exceeding `CWD_SCAN_BYTES` leaves no complete tail record. Keep the row while its PTY runs; after exit, resolution requires a later visible verified cwd. Tests: `test/derive-project-path.test.js`, `test/worktree-moved-transcript.test.js`.
- A complete unresolved derivation stores the observed folder mtime; an incomplete one stores 0 and reconciliation retries. The per-call tail budget does not guarantee a fixed number of passes when reads keep failing or unresolved evidence exceeds `UNRESOLVED_MEMO_MAX`; `resumeAt` still advances to later direct transcripts.

## A running session keeps its row

- `dropFolderRows(folder, {search})` retains live non-plain `activeSessions` rows (`exited` false), deleting the whole folder only if none remain. Apply it to vanished/unresolved folders, cold unverified scans and missing files in full/targeted refreshes. Explicit destructive drops use `deleteCachedFolder`; hiding/archiving a project need not delete cache rows.
- Track kept rows by folder. After removing both PTY ids, main tries `writer.releaseLiveSession` for each, refreshing the folder to drop still-missing rows. `shutdownForExit` kills PTYs, awaits exit drains, releases rows, then closes DB; a reappearing same-id transcript upserts its new folder.

## Non-obvious behaviors

- `resolveWorktreePath` collapses `.worktrees`, `.claude-worktrees`, `.claude/worktrees` and `.work-files/worktrees` to existing repository ancestors, repeatedly for nesting even if intermediate/worktree directories disappeared. Layout, encoded-gate and stored-suffix matching is case-insensitive only on win32. Reuse final metadata on later refresh/reconcile without transcript reads; project callers must dedupe.
- Sidebar subagent identity is `parentSessionId`; `subagentType` is an optional display label and may be null for a subagent whose metadata is unavailable.
- The watcher uses `pendingChanges = Map<folder, Set<filename> | true>` and the `500` debounce in main; `true` requires a full walk. Raw top-level transcript events without a live PTY also feed `local-transcript-activity.js`, bypassing debounce with per-session `1000` coalescing for `session-transcript-activity` (see [session-state.md](session-state.md), "The local-transcript adapter").
- `classifyUserText` recognizes prompt/command/skip. Skip bookkeeping prefixes only at record start (`<bash-input>`, `<bash-stdout>`, `<local-command-caveat>`, `<local-command-stdout>`); quoted tags inside real prompts count. Slash commands need `<command-name>` with `<command-message>` or `<command-args>` in either order.
- Both readers title from the first real prompt, or a command fallback only if an assistant turn exists. Bookkeeping-only/new prompt-less transcripts return null and stay unindexed. Migration v9 transactionally purges summaries beginning `<command-name>`, `<command-message>` or `<local-command-stdout>` from cache, all three search tables, metrics and affected folder gates; do not make that non-resumable purge partial.
- External CLI assumption (unverified): `/clear` may create a new bookkeeping-only JSONL, whereas `/model` writes into the current transcript and is a summary candidate only before a real prompt.
- `buildStatsFromDb.firstSessionDate` is the earliest `getDailyMetrics()` message day in `session_metrics`, not `MIN(created)`; heatmap dates measure activity.
- Await `writer.ready` before `writer.initializeCache`; the facade injects the read-through `recorder.adapter` into cache algorithms and async commands into worker/backfill producers. Main keeps readonly access. `test/main-ctx-db-wiring.test.js` checks this actual boundary; command ownership, lifecycle and the direct background-continuation metadata writer are in [session-index-writer.md](session-index-writer.md).
- Search IPC uses `searchViaWorker` (`search-worker-client.js`, `workers/search-query.js`); `buildFtsMatch` in `fts-match.js` caps both worker and `searchByType` input at `FTS_QUERY_MAX_CHARS` (48). Main synchronous fallback exists only while the worker is unready/circuit breaker open. Keep `test/search-worker-protocol.test.js` and `test/db-search-query-bound.test.js` for protocol/restart/backoff and cap coverage.
- Bridge mirrors merge only with nonempty matching `bridgeSessionId`, never file order/size or `continued-in` alone. Keep each contributing physical part and refresh it independently; copied timestamps are not identity. See "Bridge history divergence" and its "Issue #534 follow-up triage" for union, recovery and remaining costs.
- External CLI assumption (unverified): manual `/compact` may create a mirror sharing its predecessor's bridge id and continue writing into that mirror. A `continued-in` marker can also point to an independent bridge group.
- "Open on claude.ai": payload `bridgeSessionId` is null when absent. `bridgeSessionUrl` in `public/bridge-url.js` accepts `cse_<suffix>` or `session_<suffix>` with alphanumeric suffix only, returning `https://claude.ai/code/session_<suffix>`; other shapes hide `.session-bridge-btn`. `window.api.openExternal` still enforces http(s).
- **Working-set restore: retry until indexing is done**. `createRestorePlanner` (`public/restore-plan.js`) ticks through `tickRestorePlanner` on every `projects-changed` and `updateIndexingBanner` with `payload.done`; recognize primary ids and `mergedMemberIds`, restore incrementally in auto mode, ask once with `askOnce: true`, and wait for unresolved ids until indexing ends or `maxTicks` (50). Report remaining `unavailable` entries in "Not restored".
- Every warm/cold population emits `indexing-finished`; only cold runs emit `indexing-progress`. Planner startup pulls `get-indexing-state` for missed events; `markRestoreIndexingDone` reloads projects before its final tick so last-folder rows are available. Tests: `test/session-restore-cold-cache.test.js`, `test/restore-unavailable.test.js`.
- `pendingRestoreEntries` preserves planner pending, `restoreAwaitingConsent` and `restoreInFlight` at saved positions during persistence, including overlapping restores and awaited live checks/opens. Tests: `test/restore-pending-persist.test.js`.
- A saved `fresh` entry without an indexed row counts as indexed only when `indexingDone`; `runRestore` starts a new session in that project. Keep `test/clear-pending-persist.test.js` and [session-restore.md](../../docs/session-restore.md).
- **Restore on click** (`restoreOnStartup: 'lazy'`) resumes nothing automatically: use the incremental planner, ignore `sessionOpenedOutsideRestore`, and put candidates into `dormantWorkingSet` at saved indexes. Mark rows `.dormant`; `persistWorkingSet` retains dormant/skipped entries even if their open entry is closed; remove only on successful opening or explicit dismissal.
- `dismissDormantSession` ("Don't restore", also Delete) removes a saved candidate without spawning. `revealDormantSessions` expands project/worktree/slug containers in the fresh tree before morphdom and again in the live sidebar after marking.
- `navigateSession` includes dormant rows outside grid mode; key auto-repeat (`e.repeat`) cycles only open sessions and never resumes a series of dormant rows. Log failed opens. `openingSessions` shares same-id concurrent opens; a manual click during automatic reattach waits then resumes if needed instead of joining it.
- `openSessionNow` waits for another row member's in-flight open before clearing/showing the row. Failure keeps dormant entries, except a manual click after an automatic failure may resume that member. Already-open early returns honor `activate`/`activeFrom`; lazy reattaches use `activate: false`.
- Continuation resolution remaps dormant, skipped and saved-index state to the new id; an already-open continuation clears the moved dormant entry. Lazy candidates move from `restoreInFlight` to `open.continuedInFlight`; marking skips them, persistence saves the new id, and `settleContinuedInFlight` in `finally` makes failed/refused continuations dormant unless now open.
- Lazy marking skips settled user opens, but marks in-flight ones so failures remain saved; successful opens call `clearDormantRow`. Remove candidates from `restoreInFlight` when marked to prevent duplicate persistence, while keeping unhandled candidates there throughout `getActiveSessions` and reattaches.
- Reattach-only uses `continuationResolved: true` for the exact saved id. Judge success by a non-closed entry in `openSessions`, not an undefined return from waiting on a sibling; if another member opened, clear the whole row without reattaching the candidate's own PTY, otherwise keep it dormant.
- Renderer reload never spawns: `reopenActiveSessionAfterReload` and lazy candidates use `reattachOnly`; main returns `{ok: false, notLive: true}` if the observed PTY exited. Renderer drops the terminal entry, returns false and keeps the saved candidate dormant.
- `indexedSessionById` supplies merged members under their own ids; `indexedRowOf` uses `localMergedMemberRows` rebuilt by dedup, scanning `sessionMap` only for remote fallback. A row is open only after a non-closed member's open settles; in-flight members do not clear saved siblings.
- `sessionItemEl` finds a member's row; `syncDormantRow` considers all ids and `clearDormantRow` clears every dormant member, including ones indexed after a sibling opened. Navigation shows an already-open sibling. A manual row click selects its first dormant part in head-first order; dismissal, Delete and slug folds cover `rowSessionIds`. `test/restore-lazy.test.js` loads shipped functions and `sidebar.js`.
- **Neither the working-set restore nor the reload path resumes a session that is live in another process.** `runRestore` and post-load active-session reopen use `automatic: true`; `guardResume` skips without a prompt or activation, preserves saved position and shows a one-line notice. See [cli-session-state.md](cli-session-state.md), "Live elsewhere".
- Nullable `session_cache.scheduleSlug` comes only from the runner's pre-seeded provenance marker, never prompt prefixes or matching CLI slug. Schema adoption does not wipe/reindex; older rows remain null until a marker is read. Only nonempty schedule provenance groups rows; group Archive stops/archives runs (see [schedule-runner.md](schedule-runner.md)).
- **SDK-launched sessions** stay in cache, metrics and FTS for heatmap/totals but may be hidden from projects. Ordinary top-level SDK transcripts have no reliable parent link; do not invent subagent nesting.
- `session_cache.entrypoint` is the first user record's string (`cli`, `sdk-cli`, `sdk-py`, `sdk-ts`), overridden by any user `cli`; missing/non-string means '', not SDK (including pre-seeded schedules), and NULL means unread. Readers diverge for a pre-seeded session later typed into: `readSessionEntrypoint` stores '' while `readSessionFile` reports `cli`. Codex stores '' or `sdk-codex-exec` for `originator: codex_exec`; see [cli-harnesses.md](cli-harnesses.md), "Codex adapter".
- Adding `entrypoint` never wipes cache; NULL stays visible. `backfillEntrypoints` starts from `get-projects` once per process, yielding every 200 rows with `setImmediate`.
- `readSessionEntrypoint` reads `SDK_TAIL_SCAN_BYTES` (256 KiB) chunks until the first user, retaining a possibly oversized partial JSONL record; non-SDK returns immediately. SDK scans are full up to `SDK_FULL_SCAN_MAX_BYTES` (2 MiB) or with full backfill, otherwise bounded head plus filtered tail via `transcript-tail.js`: `SDK_TAIL_READ_BYTES` allows 4 MiB of source to obtain the 256 KiB tail and witness within that read budget. Incomplete evidence returns null and preserves cached identity; header refresh rechecks cached `sdk-*` for a late `cli` turn.
- `hiddenSdkSessionIds` applies `hideSdkSessions` (default on) to entire roots, merged/rolled parts and subagents. Any non-SDK, open, saved or search-revealed part exempts the row; explicit hidden projects remain hidden. Drop local empty SDK-only headers unless the project is in the persisted `addedProjects` setting; retain remote launch headers. `revealIfSdkSession` notifies after search/trigger/attach opens; pending restore persistence preserves the saved exemption.
- `mergedMemberIds` stays newest-`modified` first with id tie-break, empty for an unmerged row. `headSessionId` instead compares each part's `lastConversationAt` (`messageCountIndex.conversationAt`, falling back to `modified`), id tie-break, with a member winning a representative tie; background hosting can override it. Renderer `rowHeadId` honors the emitted head and falls back to representative.
- Running filters, sort/highlight/activity, grid and navigation cover representative plus all parts. Row identity remains representative; click/Refresh screen prefers open head, then newest open members, then representative. Otherwise local continuation starts from head, excluding all existing row parts from continuation offers.
- Before resume, guard the head, representative and all members in one live-elsewhere batch even if caller supplied head liveness; reuse only the chooser's fresh selected-head answer. Every live part follows manual/automatic/scheduled/background rules. Fork, Resume with config, View messages and remote transcript clicks use head id with row metadata; the viewer reads only that physical part.
- `conversationMeta` reads all mirrors/live background parts: any pinned part pins, only all archived hides, newest user `nameRevision` wins else root name. Main resolves all parts and writes Archive/Unarchive/Pin/Unpin/Rename transactionally; Rename updates indexed search titles and `set-star` receives desired boolean, never per-part toggles.
- `conversationMemberIds`/`getConversationPartIds` use the display graph from any part, including unindexed background heads. `continuationRollup` merges proven linear parts before SDK/archive filtering; search, subagent ownership and Delete cover every rolled part.
- Stop targets one live part per click, representative then newest members. Archive plans every local part's background guard before dialogs/effects, stops/detaches on actual hosts, and accepts only success, local not-running or remote not-found; other errors/live jobs refuse hiding.
- `annotateRemoteAttachable` selects a live descriptor on the row's host, head then representative then members; sidebar sends that exact `remoteAttachSessionId`. Without descriptor use viewer; host blocking/adapter support apply. `remoteMemberDescriptorSeen` supplies per-member unknown-state fallback, representative uses `remoteDescriptorSeen`; confirmed state wins, older payloads retain legacy fallback.
- Row/slug Archive (`.session-archive-btn`/`.slug-group-archive-btn`) uses `planSessionArchive` and `planSessionStop`, one danger confirmation for targets, none without them; Cancel has no effects. Stop only planned targets, skip failed stop/persistence rows, and give `10000`-ms Undo only for successes; processes stay stopped. `archive-sessions:` survives project Undo reconciliation; re-archive removes only that row from older Undo. Attach-only wording describes detach without a zero-process count.
- `archiveProjectFolder` shares pre-dialog planning and `confirmSessionArchivePlan` recheck; list up to five target/location names then +N, danger only for process stops, a second dialog for new targets. No sessions/disableable schedules archives immediately; any refused stop blocks all session/folder archives, without restarting already-stopped processes.
- Delete never stops processes: refuse any live part or non-closed tab before preview/dialog. Both async preview and action run the full main guard, including jobs, unknown state and external processes; refused preview shows a notice, remote deletion stays refused.
- `resolveRowDeletionTargets` takes one explicit member snapshot, checked against preview/current membership, and unions every transcript/subagent directory. Missing/unreadable/out-of-containment parts fail before removal; a single transcript-less placeholder may be dismissed. Success clears all parts/subagents from cache/search/touched state and renderer pending/session/dormant/open state; preview `parts` drives multi-part confirmation.
- `test/conversation-metadata-564.test.js` exercises public builds/shipped IPC with disposable SQLite; use `test/fixtures/conversation-store.cjs` and `skip: !openStore.supported && 'reason'`. The fixture accepts `NODE_MODULE_VERSION`/`ERR_DLOPEN_FAILED`, uses compatible native SQLite or Node 22 `node:sqlite` with savepoints, never rebuilds shared modules/starts Electron; Node 20 has no fallback. `test/conversation-store-fixture-564.test.js` injects registration failure; `test/sidebar-bg-sessions-names-5645b.test.js` covers registry names without Electron.
- Main acquires `acquireInstanceLock` before starting `createSessionIndexWriter`; schema reconciliation must not run in a refused second instance.

## Local background sidebar rows (#620)

- **Local background sidebar rows** separate current identity from hosting. Cached jobs in working/blocked/done/stopped/failed can prove a complete unique local continuation to an exact unindexed target. A scoped cache row is canonical; a present row without `projectPath` is ineligible and omitted from the facade.
- Otherwise a confined absolute `PROJECTS_DIR/folder/target.jsonl` proves folder without filesystem lookup; folder metadata fixes project, or exact source-folder equality supplies missing mapping. Reject unknown/foreign/remote/contradictory scope; reject only a disagreeing descriptor contribution, retaining independent proof without duplicate foreign rows.
- Indexed, bridge, cached-job and descriptor paths share scope, graph-completeness, unique-root and 32-hop checks. Recompute current proof, never latch it. Cached `transcriptPath` crosses main/worker snapshots; structural changes use existing job notification, no extra scan.
- Both archive views and operations use that proof; merge metadata before filtering and count indexed contributions once. Unindexed own title/date remain unknown and messages zero unless an accepted descriptor supplies them. Pin/Rename/Archive/Delete cover every proven part; unindexed Delete passes null folder to all-folder resolution with fresh per-part/whole-set/missing-target guards.
- Archive retains the stop/detach planning prelude for every part; Delete refuses active parts and never stops/detaches them.
- An exact local non-exited attach selects the cached target as representative/head even without a descriptor in done/stopped/failed. Without attach/hosting, indexed root represents the row and `newestMember` prefers live indexed parts then `lastConversationAt`; an unindexed identity cannot displace the indexed head. Closing attach restores these choices.
- Unindexed targets carry `identityJobId`/`identitySessionId`. Working/blocked can host through exact attach fallback; done needs a matching live background descriptor; stopped/failed never host. Identity-only gaps omit `bgJobId`/`bgSessionId`; never invent finished standalone rows. Removing last proof drops an unindexed member, which attach alone cannot retain; operations include the same identities.
- A descriptor overlays `name` only with `nameSource: user` and absent DB name or a launch/custom-title match (including numeric dedup suffix). A distinct Switchboard rename wins. After merging, prefer a user-named background head, else newest modified named part, then start-time and UUID/name ties; descriptor order cannot decide.
- Only matched live descriptor status feeds activity, not cached CLI-list status. Closed PTY/transcript head turns veto descriptor busy; busy fills open/unknown turns only, while a closed working turn still shows background work. Waiting requests attention, including hosted done jobs.
- Descriptor-only rows explicitly carry `aiTitle: null` to clear copied generated titles in renderer dedup; fallback summary uses descriptor name unless collision. Without `nameSource: user`, never promote descriptor name into row `name`.

### Session names and transcript refreshes

- `session_cache.customTitle` is separate from editable `session_meta.name`; full reads retain the last custom-title and use '' for known absence. Header display uses `MAX_BYTES` (256 KiB)/`MAX_LINES` (500); title tail adds at most `MAX_BYTES` plus one preceding alignment byte. Keep complete first tail lines, drop partial ones; small files reuse head and scan all its lines for titles.
- Reader returns `headTitle`, `tailTitle` and compatible `customTitle`; refresh precedence is `tailTitle || cached.customTitle || headTitle`. Ignore malformed trailing records; omitted-middle titles and renames followed by more than a tail window of output remain undiscovered until rewritten/full scan.
- `session_meta_fields.transcriptTitle` is the user-rename baseline. Equal titles, including terminal numeric ` (n)` differences both ways, cannot override that user name; a distinct CLI title can. Never apply suffix stripping to the user-typed name itself.
- Pure precedence treats NULL baseline as matching nothing, but local top-level upserts first hydrate a missing baseline and preserve the user name, including delete-then-insert full scans. Remote/subagent NULL baselines do not absorb the next rename. Reuse `session-name.js` in SQLite, Projects worker and recorder; recorder `getMeta(id, true)` keeps search names consistent.
- Rekey carries baseline and revision unchanged; baseline-only writes preserve revision, or store 0 if absent. Revision index/MAX allocator accepts 0; real name/star/archive edits mint positive revisions. Missing-revision rekeys copy 0 without minting, so two-hop legacy rekeys cannot beat newer user names. Existing indistinguishable positive legacy-baseline revisions are not migrated.
- Field-less legacy metadata rekeys use revision 0; only actual metadata edits receive the next positive revision.
- Collision-named jobs/descriptors suppress transcript-name promotion. Writable schema title-backfill version 2 invalidates local top-level titles/baselines once while preserving remote/subagent titles, rows and user names; first subsequent title hydrates baseline, next distinct rename may replace name.
- `getCachedMissingCustomTitle` selects only id/folder/mtime for unknown top-level titles. `workers/scan-session-titles.js` reads bounded head/tail off main, choosing `tailTitle || headTitle || ''`; apply only if title remains unknown and file mtime matches. Hydrate missing baselines/repair transcript names unless collision; preserve concurrent refresh/user rename.
- NULL means unread title, '' known absence. Omitted upsert titles bind NULL and preserve an existing known title on conflict, including header-only reads without title.
- Projects snapshots include cached descriptors, job state/name/session/`transcriptPath`, attach UUID/job/cwd/host and other active-session/remote-root projections. Serialized `liveVersion` participates in validation; worker `init` applies overlay in both views. Main reloads do not scan registries/jobs, traverse continuation indexes or resolve worktrees.
- Effect-free read-only results can ignore DB-only population changes; live-version changes use bounded conflict retries and caller deadlines. Main allows one dispatch (generic client default three), then delivers eligible effect-free results stale; paired IPC flags them.
- `get-projects` starts title backfill without awaiting it before Projects dispatch. Retain the promise even for no eligible rows; failures permit retry. Main selects rows/builds filenames once; worker does bounded reads. Successful batches advance DB revision and notify sidebar.
- `test/sidebar-bg-sessions-620.test.js` uses disposable descriptor/job files, continuation indexes, public cache builds and shipped DOM rendering before/after indexing. `test/dom-sidebar-bg-badge.test.js` pins merged-member badge lookup.

## Sidebar group auto-collapse (#1249)

- Auto-collapse missing-path projects, search hits without sessions, or groups whose first row after running/starred sort exceeds `sessionMaxAgeDays`. `groupIsStale` calls `rowIsRunning` and excludes live PTYs, pending spawns, running schedules and live background jobs; a parent with a rendered running nested worktree stays open. Schedule re-enable offers also prevent auto-collapse.
- `data-auto-collapsed` is "1" from `autoCollapseHeader` or "filter" from `applyAgeCollapse` for age-rule expansion under search/Starred/Running. Header click removes it before toggling. `carryGroupCollapse` takes fresh state only when the old marker matches old collapsed/expanded state; otherwise preserve user/programmatic state and drop marker.
- Cleared reasons lift automatic collapse; filters temporarily expand and clearing them restores the age rule. Unmarked/manual states persist through morphdom. Programmatic reveal removes collapsed but leaves "1", making the mismatch preserve reveal. No header state is persisted across restart.
- A descriptor-only background row uses `modified = descriptor.startedAt`, which can be old while running. Age never overrides running state; nested worktrees inside `.project-sessions` must not be hidden by a stale parent.

## Bridge history divergence

- Matching `bridgeSessionId` is not proof of copied messages before another member's `modified`. Full reader takes the first bridge-session id wherever it occurs; the new-file branch of `refreshFolder` performs that full read and persists `session_cache.bridgeSessionId`; bounded display headers never discover it and preserve the cached value. No nonempty bridge id means no bridge grouping.
- Group top-level rows by bridge id and order by `created`, then `sessionId`; keep every contributing row, exclude pure duplicates. Complete UUID coverage subtracts the preceding UUID union even for older messages; predecessor is most shared UUIDs, then latest shared sequence position, then `modified`, resolved to visible root. Attach only when predecessor activity is strictly earlier; equal/later or no overlap stays independent.
- A fully copied history can tie `created`, leaving the id tie-break an arbitrary visible primary, without changing disjoint totals. `mergedIntoSessionId` rows disappear from sidebar and `getTotalCounts().totalSessions` but contribute activity/messages/tokens to their root; overlapping date ranges still permit plain metrics SUM.
- Transient UUIDs/coverage/signatures deduplicate title candidates, body, counts and daily metrics without altering original timestamps/mtime. An own assistant reply may display an inherited prompt while excluding it from body/counts. Strip evidence before database upsert or worker messages.
- Ordinary unchanged bridge groups remain stat-only; changed cached files use display headers and shared continuation/count evidence, without queuing a full unchanged-group scan. Cache labels alone never prove a group valid. New discovery/deletion promotion fully re-derives surviving contributions/search/metrics and ignores gone predecessors.
- `refreshFolder` computes on its caller: main watcher awaits writer facade/ACK, Projects reconciliation computes in its worker, startup/remote subsets in scan worker. New-member predecessor and deletion-driven sibling full reads can block main and grow memory. Subset enumeration bounds filenames, not total I/O: cached siblings/unsettled unrelated groups can be reread.
- Wholly UUID-less legacy histories use timestamp fallback if it contributes; empty fallback or mixed/incomplete UUID coverage compares known UUIDs and role/message signatures. Distinct known UUIDs stay distinct even for equal text; signatures equate payloads only when at least one lacks UUID. Exclude copied title/body/count/metrics contributions.
- UUID-less equal payloads cannot distinguish repetition from copies, and timestamp fallback may omit independent older turns. Unreadable predecessor evidence never proves overlap; readable independent contributions survive.
- Lazy signature read failure is `messageSignatures: null` (unknown, never empty). Unknown predecessor evidence, or unknown own evidence without deciding UUIDs, preserves fresh/cached rows and defers the whole group; `mergeBridgeGroups.deferred` names all members and clears upserted `fullReadStamp`.
- Startup marks `bridge-evidence-unknown` sources and `deferStartupSources` withholds existing group rows. New raw rows can publish with copied messages and null stamps, temporarily over-counting until evidence is readable; recovery is not a no-over-count guarantee.
- Remote mirrors are excluded from local startup. Non-startup scans emit `bridgeDeferred`; full/partial publication adds remote `<alias>::<folder>` to durable `bridge_uuid_reindex_folders`. `cache-effects.js` translates setting differences into `addRepairFolders`/`completeRepairFolders`; never replace it via ordinary main `setSetting`.
- `repairFoldersAfterScan` keeps remote markers when `bridgeDeferred` is nonempty; any marked non-startup folder clears only on a full result with no reported `counters.filesFailed`. Local non-startup deferral does not add a marker or use the remote deferral gate; local startup uses its own source/completion protocol.
- Remote `dueRepairFolders` reads `listRepairFolderKeys` and forces full scans of marked folders even without mirror changes/missing rows: first immediate, then `REPAIR_RETRY_BASE_MS` (5 minutes) exponentially, capped at `REPAIR_RETRY_MAX_MS` (6 hours). Attempts reset when marker clears or process restarts; durable marker survives restart. Local non-startup scans rely on startup selecting null stamps.
- `project-delete-writer.js:applyDeletionUnit` removes exclusive repair keys in the same `folderMeta` unit as folder metadata. Shared folders keep keys/ownership; ordinary `completeRepairFolders` remains owner-bound and may refuse `DELETION_OWNERSHIP`/`PROJECT_EPOCH_STALE`. Never bypass fences to erase a repair whose publication was refused.
- `getProjectsSnapshot` prunes undeclared/disabled aliases with `pruneUndeclaredRepairFolders`, not owner-bound completion. Writer rechecks its own `global.remoteHosts`/`enabledHosts`: local keys and currently enabled/redeclared hosts survive. No folder is certified/recreated; default-enabled aliases count as enabled.
- Prune failure never fails listing: warn `[projects] repair cleanup for undeclared hosts deferred`, keep keys for next snapshot. `projectsRepairCleanupDeferred` logs each code once, all uncoded errors as one; success clears suppression.
- Writable open applies `bridge_uuid_index_version = 1` once transactionally: delete only bridged top-level rows/metrics/FTS, clear affected folder gates, preserve subagents/unrelated rows/settings/user metadata, and record exactly affected repair keys. Failure rolls back, warns and still opens store with version unset for next-open retry.
- Local `reindexRepairedFolders` joins `populateCacheViaWorker`, forces repaired-folder full reads and shares `[30000, 120000, 600000]` retries, then startup/forced-populate recovery. Only sealed publication clears local startup repair; no independent initializer/failure-finally release. Watcher/reconcile may discover rows without sealing repair; watcher full reads can still run on main.
- Remote repair gates stay absent until full worker publication, including unchanged mirrors. Dropping remote cache clears its repair key; pending remote keys never block local cache/search population, and merely listing disk projects never stamps remote `cache_meta`. Full replacement/subset deletion honors `keepIfRunning` for rows, metrics and search until release.
- Missing `bridgeSessionId`/`mergedIntoSessionId` columns trigger version-independent schema reindex: wipe cache/folder gates/`initial_scan_complete`, even at foreign higher DB versions; keep this in schema reconciliation, not a numbered migration coupled to `migrations.length`. Keep `test/db-schema-reconcile.test.js` and `test/db-bridge-session-migration.test.js` for this path.
- Viewer `read-session-jsonl` and follow/next select one physical part, never a stitched conversation. Parts/search open others separately; FTS indexes each part's own `textContent`, so mirror matches may surface separately from the visible root.

### Issue #534 follow-up triage

- Remaining costs: watcher discovery/promotion reads full predecessors/siblings on main; remote subsets can repeatedly derive cached groups in their worker; viewer remains one-file. Failed local repairs use population retry and Projects-worker reconciliation; disabled-host repair keys use guarded prune.
- Moving bridge computation off main requires a folder-scoped queue, fresh row/file witnesses and writer publication fences. Preserve deletion promotion, live rows, notifications, continuation deferral and full-read certificates; a bare async call or posting the readonly adapter is insufficient.
- Caching UUID/signature evidence requires source stamps, dependency witnesses and group invalidation on source/member changes; retain legacy fallback and deletion promotion. Never skip solely because cached merge labels exist. A stitched reader needs ordered parts, message deduplication, provenance and checkpoints across all followed files.
- Payload signatures are lazy non-enumerable evidence: complete and incomplete UUID histories retain no transcript-line arrays. A getter created outside the reader scope rereads the original path up to its captured byte bound only when needed; complete-UUID comparisons build no signatures. Delete evidence before persistence/worker messages.

## Remote SSH hosts (issue #201)

- **Remote hosts**: Main-process SSH modules live in `src/main/remote/` (ADR 0005); bare remote filenames
  below resolve there. `remote-activity.js` remains at the root; Touched uses
  `src/main/changes/remote-touched-files.js`.
- A declared host’s `~/.claude/projects` is mirrored into `<dataDir>/remote/<alias>/projects/` and indexed as
  an additional projects root for reading, search and metrics.
- Remote browsing does not resume a mirrored transcript locally: `annotateRemoteAttachable` →
  `rebindSidebarEvents` routes supported live descriptors to `open-terminal` attach, otherwise to the
  transcript viewer. Launch and Send have separate IPC; `delete-session-preview` and `delete-session` still
  refuse remote folders.
- Without `enabledHosts()`, `start()` returns false: no timer, SSH call or mirror directory. It still starts
  detached pruning of undeclared/disabled aliases and notifies when indexed folders were dropped.
- With no remote roots, `resolveFolderDir()` remains `path.join(PROJECTS_DIR, folder)` for local keys;
  `buildProjectsFromCache`’s directory-root list contains only `PROJECTS_DIR`, with its existing
  `readdirSync`.
- Folder keys are `<alias>::<folder>`; `encodeProjectPath`/`sanitizeProjectPath` emit only `[a-zA-Z0-9-]`,
  excluding `::`. `parseFolderKey` rejects invalid alias prefixes as local; local keys remain unprefixed
  without migration.
- `session_meta.sessionId` and `session_cache.sessionId` are global primary keys, not host-qualified. A
  repeated ID across hosts shares star/title/archive metadata and lets one cached row shadow the other:
  investigate this when stars or titles fight. This is an accepted risk, not an oversight: host-qualifying the
  key would touch every table, IPC payload and renderer id, and is not worth it before a second host exists.
- External CLI assumption (unverified): generated session IDs are UUIDv4; the schema does not enforce
  cross-host uniqueness.
- Periodic pull remains reconciliation/ground truth even with the watch channel; hosts without push rely on
  it. `normalizeRefreshMs` uses `MIN_REFRESH_MS` (60,000 ms) and `DEFAULT_REFRESH_MS` (300,000 ms).
- `startProjectsWatcher()` watches local `PROJECTS_DIR`, never the mirror: mirror writes are our own copies,
  not remote activity.
- External OS assumption (unverified): `fs.watch` notifications are kernel-local and cannot observe writes
  across SSH.
- Tests: `test/remote-index.test.js` rejects unexpected transport/sync calls without hosts;
  `test/remote-indexing-e2e.test.js` covers folder prefixes through rows, search, metrics and sidebar.

### Head-turn refresh failures (issue #701)

- After mirror/index, head-turn refresh is best-effort: `refreshHost` warns once per distinct failure per host
  until success, then logs one recovery.
- Failure signatures combine `err.code || err.name` with the message normalized for digits, bare UUIDs and
  absolute paths anchored at text start, whitespace, quotes, `=`, `(` or `:`. Warnings retain the original
  diagnostic.
- Slash/backslash paths normalize at those anchors. A single-backslash root needs a nonempty component plus
  another backslash: lone `\n`, `\t`, `\u001b[0m` and one-component `\tmp` stay; adjacent `\r\n`/`\n\t` still
  normalize as paths.
- Forward-slash UNC paths normalize at ordinary anchors; `//` is excluded only immediately after `:`,
  preserving `http://`/`file:///` URL hosts. Relative paths and URL hosts remain distinct.
- The per-host signature Set has an inline limit of 20 and evicts oldest entries; alternating failures retain
  deduplication within that bound. `restart()` prunes removed hosts, including the last one; re-adding a host
  rearms warnings.
- Despite a head-turn failure, successful `refreshNow`/`refreshHostNow` cycles clear host errors/backoff and
  advance descriptor freshness.
- Main delegates to `refreshRemoteHeadTurns`: an explicit alias with no live descriptors returns before
  `getAllMeta`/`getAllCached`; live hosts scan individually, while unscoped refresh selects live heads across
  aliases.
- `get-task-snapshots` warns on remote refresh failure and continues local tasks from readable cache rows; a
  local cache read failure also warns and returns existing worker snapshots.
- A per-row child cache read failure skips only that row’s children, warns once per IPC call and continues
  later rows.
- These catches preserve initial task pills/head-turn spinner evidence for `public/task-registry.js`, whose
  snapshot rejection catch is silent. Remote evidence can stay stale until recovery; there is no dedicated
  error panel.
- Tests: `test/remote-index.test.js` exercises the shipped helper and both refresh APIs;
  `test/main-task-records-wiring.test.js` VM-loads the shipped handler and checks preserved snapshots, pills
  and head-turn evidence.

### Host display names (issue #677)

- `public/utils.js` owns `remoteHostLabel(alias, hosts)` and the display-only list set by
  `setRemoteHostLabels`.
- `loadProjects` seeds labels from its existing `getSetting('global')` result before rendering.
- Settings updates labels after `saveGlobalSettings` resolves, before sidebar refresh, including its
  `deferred` outcome during a deletion race; a thrown save never reaches the label update.
- Labels are trimmed and limited to 64 characters, including disabled hosts; blank labels and removed hosts
  fall back to the alias. Keep this inline limit aligned with `normalizeHosts`.
- Settings passes its working host list for Archived and pending Check host previews without changing the
  saved display list.
- Project headers, badges, reconnect/launch tooltips, launch/send/stop dialogs and action notices use the
  lookup; HTML templates escape it, other text surfaces use `textContent` or DOM text properties.
- The exported helper supplies main archive errors and `remote-launch.js`/`remote-enrol.js` display errors via
  current `getHosts` callbacks. Raw SSH diagnostics and example SSH commands retain aliases.
- Never add `remoteLabel` to cached payloads: `remoteAlias`, `alias::folder`, archived/hidden keys, notice
  IDs, IPC/SSH arguments, logs and traces remain alias-keyed.
- The Agents roster has no remote host-name field/display; the strip and terminal header show session
  names/paths without a host name, and context-menu action labels remain generic.
- Tests: `test/dom-remote-host-labels.test.js` loads shipped functions with jsdom/`loadAppFunctions`, checks
  DOM text and clicks through alias-bearing IPC. `test/remote-host-label-errors.test.js`
  covers the label in launch-refusal, attach-failure and concurrent-check errors; `test/remote-stop-cold-cache.test.js` covers main archive
  refusal and sidebar notices.

### Remote hosts — ssh and scp binaries (issue #359)

- `remote-ssh-binary.js` is the single resolver for every consumer; preserve the user-facing search order in
  `docs/remote-hosts.md` (“Which ssh and scp run”).
- Attach PTYs use home cwd (`main.js`’s `spawnPty` injection); child-process sites inherit app cwd. Resolve
  found binaries to absolute paths, skip relative PATH entries and ignore relative
  `SWITCHBOARD_SSH_PATH`/`SWITCHBOARD_SCP_PATH` with a warning; return the bare name only when none is found.
- `fetchOne` passes `-S <resolved ssh>` to scp so copies use the same SSH client.
- External scp assumption (unverified): its own default SSH path is compiled in, rather than read from
  `SWITCHBOARD_SSH_PATH`; keep the explicit `-S`.
- Search probes PATH entries before system candidates; scp first checks beside configured SSH. The process
  resolver memoizes searches and rechecks a found path with one file probe per call; disappearance triggers a
  new search. Configured values and bare-name fallbacks are not rechecked.
- External OS assumption (unverified): probing a Windows UNC PATH entry can stall main; never repeat the full
  search for every copied file.
- Use `resetResolvedBinaries()` in tests or isolated `createBinaryResolver({ env, platform, isExecutable, log
  })`; main supplies the app logger with `setResolverLog`.
- Remote spawns are shell-less. On Windows a configured `.cmd`/`.bat` is retained with a warning to name an
  `.exe`.
- External Node/Windows assumption (unverified): spawning `.cmd`/`.bat` without a shell fails with `EINVAL`.
- `test/remote-ssh-spawn-sites.test.js` parses root `*.js` plus recursive `workers/` and `src/` (excluding the
  resolver) with espree/eslint-scope; keep its nested enumeration and trigger-module guards.
- Its spawn analysis follows `child_process`/`node-pty` function values through destructuring renames, require
  members, module aliases and `opts.spawn || …`; purely injected `spawnPtyFn` sites are listed explicitly.
- Program analysis follows constants, destructuring, defaults, `path.join`’s last segment and local wrapper
  callers (`run`): resolver, other literal (`git`, `powershell.exe`, `process.execPath`), SSH/SCP bypass or
  unresolved; module names accept the `node:` prefix.
- Bypasses and unresolved sites outside `UNRESOLVED_ALLOWED` fail; exemptions name enclosing functions and
  non-SSH reasons. A separate program-name guard rejects SSH/SCP arguments to spawners and `SPAWN_WRAPPERS`
  such as `runToExit`, including exported-wrapper callers; failures explain the fix.
- Keep `EXPECTED_RESOLVER_SITES`, stale-exemption checks and scanner evasion fixtures: new/changed resolver
  sites must be noticed. Resolver behavior is covered by `test/remote-ssh-binary.test.js`.

### Remote hosts — legacy SCP fallback (issue #1108)

- `fetchOne` retries a timed-out default-protocol copy once with `scp -O`; both attempts use the resolved
  scp/ssh pair, BatchMode and `fetchTimeoutMs` (default `DEFAULT_FETCH_TIMEOUT_MS`).
- Timeout/cancellation kills the scp tree: a detached process group on POSIX, `stopProcessTree` with `taskkill
  /PID <pid> /T /F` on Windows.
- After stopping, child `exit` settles and destroys stdout/stderr without waiting for descendant pipes.
  Already-exited children still have their POSIX group signalled (missing groups are harmless) and settle
  directly; Windows retains the live-leader guard.
- Remove `.part` before retry; only exit zero without timeout reaches `renameWithRetry`. A failed retry leaves
  the existing mirror intact.
- Ordinary SFTP errors and cancellation never trigger legacy fallback.
- Legacy success records the alias in transport-local `legacyHosts`; main keeps one transport for its
  lifetime, so later files, queued work and pulls use the learned mode.
- A non-timeout failure in remembered legacy mode forgets the alias and tries SFTP once. A legacy timeout
  fails the copy without forgetting learned mode or retrying SFTP.
- `legacyTimedOut` records timeouts only without learned legacy mode; every legacy success clears it.
  Concurrent first copies work in either completion order: timeout cannot erase sibling success, and later
  success clears prior timeout.
- Without a legacy success, further SFTP-to-legacy retries remain suppressed for that alias until the
  transport restarts.
- `cancelInFlight()` increments the epoch checked before any retry and kills in-flight copy trees; it does not
  dispose the transport.
- Host normalization stores only alias, label and enabled: learned mode is not persisted. Incremental SSH
  range fetches retain their separate path.
- A non-timeout unknown/illegal/invalid-option diagnostic naming `O`, or a `usage:` line (including localized
  getopt), disables legacy retries for that resolved scp executable in `legacyUnsupported`. Failed legacy
  retries preserve the original timeout diagnostic; no retry loop, unsupported clients use their default
  protocol on later fetches.
- Tests: `test/remote-transport.test.js` covers fallback, learned mode, unsupported clients, cancellation,
  exit/pipe settlement and mirror preservation; `test/remote-transport-legacy-memory.test.js` and
  `test/remote-transport-process-tree.test.js` cover keeping the learned legacy mode across timeouts, and a timed-out scp tree starting legacy with no
  descendant left running.

### Remote hosts — watch channel (issue #240)

Maintain a bounded remote mirror, refresh its index and expose host activity without blocking main.

- `remote-watch.js` keeps one long-lived `ssh -tt … inotifywait` channel per enabled alias. `COALESCE_MS` (15000)
  coalesces project/session signals into `onRemoteWatchEvent` → `refreshHostNow(alias)`; periodic pull remains the
  reconciliation path.
- `LIST_COMMAND` inventories JSONLs and `.meta.json` sidecars in one SSH call; `syncMirror` compares `(size,
  mtimeMs)` with `<dataDir>/remote/<alias>/inventory.json`. New files use one scp each, with `DEFAULT_CONCURRENCY`
  (4), subject to mirror budgets; no rsync or ssh2.
- Transport `run()` tracks every child and retains its `SIGKILL` timeout: never `unref()` a one-shot child safety
  timer. `DEFAULT_LIST_TIMEOUT_MS` (60000) and `DEFAULT_FETCH_TIMEOUT_MS` (120000) bound inventory/copies; indexer
  polling intervals are unref'd. Shutdown `stopNonDatabaseResources` calls `remoteIndexer.dispose()` and
  `remoteWatcher.stopAll()`.
- External (unverified) OS assumption: a Windows child can outlive its launcher; explicit child cleanup is required
  rather than relying on launcher exit.
- `test/remote-transport-eventloop.test.js` runs the safety-timeout case in a child Node process with nothing else
  pending: node:test's own live handles can hide an incorrectly unref'd timer.
- Inventory failure makes `syncMirror` throw before changing mirror files/manifest. Partial fetches skip deletions
  and retain vanished existing files in the manifest so deletion remains owed. Per-host catches isolate peers and
  local indexing.
- **Remote hosts backoff** (issue #215): `onHostFailure` records consecutive failures, current error, attempts and deadline;
  `backoffDelayMs` is `min(normalizeRefreshMs(interval) * 2^(failures-1), MAX_BACKOFF_MS)` with `MAX_BACKOFF_MS`
  (30 minutes). Slow down, never disable the Settings-owned host.
- Automatic `refreshNow()`/`refreshHostNow(alias)` skip before `nextAttemptAt` without SSH or failure warnings;
  eligible peers proceed. Success logs recovery once and clears failures/error/deadline. `getRemoteHostState`
  exposes state; the sidebar error tooltip uses `nextAttemptAt`.
- Both refresh APIs log each backoff-tier change below the cap and every attempt at the cap, including the first:
  `[remote:<alias>] refresh failed (<count>x consecutive): <error>; retrying in <seconds>s` (cap `1800s`, current
  error). Forced calls can run sooner; a longer polling interval can run later.
- Manual refresh ignores the backoff (issue #252): `{ force: true }` resets failures/deadline before attempting, retaining `lastError` until success or fresh
  failure; a forced failure starts at 1. In-flight/stopped admission still applies. `refreshHostNow` skip reasons
  are `stopped`, `unknown-host`, `in-flight`, `backoff`; state includes `attempts` and transport-tag-only
  `lastErrorTransport` for Archive (#556, `session-state.md`).
- Periodic/watch callers omit force. IPC `remote-hosts-refresh` and `remote-host-refresh` force refresh and restart
  enabled watch channels through `restartWatcherForAlias` → stop then `startWatcherForHost`, sharing
  `syncRemoteWatchers` callback wiring. `start()` resets `unwatchable`, including `SWITCHBOARD-NO-INOTIFYWAIT`.
- Mirror parsing uses `scanFoldersViaWorker` and `workers/scan-projects.js` with `folderPrefix` and explicit
  folders/targets, never main-thread `refreshFolder`. Full results use `writeScannedFolder`; partial results use
  `writeScannedFolderPartial` through the writer.
- Watch child handlers close over that child and check `s.child === child`: late close/stdout/stderr from a
  replaced child cannot clear or mutate its replacement. `test/remote-watch.test.js` must model kill separately
  from an explicitly delayed close.
- `buildSshArgs` supplies `-tt`, BatchMode, `ConnectTimeout=10`, `ServerAliveInterval=30`, `ServerAliveCountMax=3`
  before the alias. Quick exits below `HEALTHY_MS` (30000) use `RESTART_BASE_MS` (5000) backoff and log only tier
  changes, with the last 200 JavaScript string characters of stderr; healthy exits do not produce that failure
  warning.
- `stop()` uses `killChild` for child/restart cleanup, then clears both `emitCoalesced` cooldown timers, flags and
  pending events; no queued trailing callback may reach `s.onEvent` after stop. `test/remote-index.test.js` uses
  injected clocks/logs for forced and automatic backoff.

### Remote hosts — busy spinner (issue #242, moved onto the remote-ssh adapter in #246 step 3)

- **Remote hosts — busy spinner (issue #242)**: `public/remote-activity-ui.js` owns persistent
  `createSessionState('remote-ssh')` adapters. `projectRemoteState` uses `applyStateClasses(sessionId, snapshot)`
  in `session-activity-dom.js` for the shared `.cli-busy` spinner; `setActivity` in `session-activity.js` still
  feeds the legacy Maps (`sessionBusyState`, read for subagent rows by `buildSubagentItem`) and the local-pty
  adapter; the grid dot reads snapshots (`updateGridCardActivity`). See [session-state](session-state.md), "The remote-ssh
  adapter".
- `onRemoteActivityEvent` marks unattached parent activity and resets one decay timer: `PIP_DECAY_MS` (20000),
  shortened to `SUBAGENT_PARENT_DECAY_MS` (3000) while `agentsBusy`. Subagent events use separate attribution.
  Attached rows belong to local PTY activity; remote mark/decay is inert, and `setActivity` is called only without
  an open tab.
- `renderProjects` calls `seedRemoteActivity(session, hostError)` before building rows. A fresh `remoteActiveAt`
  seeds busy and its remaining decay window; expired evidence or evidence at/below the attach-handoff seed floor
  cannot reseed.
- Transcript silence means stopped writing, never response-ready: `decayRemoteBusy` passes `armReady: false` to the
  adapter and legacy dispatcher, clears `.cli-busy`/`sessionBusyState` without arming `responseReadySessions`.
  `updateRunningIndicators` exempts remote rows from local PTY purge and feeds `setRemoteAttached` for each row
  member.

### Remote hosts file-level rescan (issue #216, first half)

- `syncMirror` returns `changedFilesByFolder: Map<folder, Set<relPathWithinFolder>>` using `topFolderOf` from
  fetched files and deletion reconciliation, alongside `changedFolders`. `refreshHost` builds `fileSubsets` only
  for indexed folders; a mirror folder absent from `listIndexedFolderKeys()` requires a full walk.
- A once-per-host-session ghost check forces a full walk for a cached parentless `agent-*` row lacking its
  mirror-root JSONL, including unchanged finished runs. Successful repair overrides subsets and is remembered in
  memory; failed scans can retry.
- Without `fileSubsets`, scanning remains full-folder by default. `scanFoldersViaWorker` splits `fullFolders` from
  `{folder, files, existingRows}` targets, snapshotting `getCachedByFolder` before worker spawn; the worker has no
  DB access. `readFolderFileSubsetFromFilesystem` returns `partial: true` and `toDelete`.
- Never call partial-path `mergeBridgeGroups` with `[]`: supply real `existingRows` (excluding gone IDs), or a
  changed compaction mirror loses its cached predecessor. Full `readFolderFromFilesystem` uses `[]` because fresh
  rows include the group. Local `refreshFolder` likewise passes `cachedSessions`. Bridge re-derivation can reread
  cached siblings beyond the named subset.
- `writeScannedFolderPartial`, never whole-folder replacement, upserts returned sessions and deletes only
  `toDelete` (vanished files or empty derived merge members), honoring `keepIfRunning`; untouched rows survive.
- Tests: `test/remote-scan-file-granularity.test.js` covers single-file reads, default full scans, vanished files
  and bridge-merge equivalence (including the `existingRows` guard); `test/scan-projects-worker.test.js` and
  `test/remote-indexing-e2e.test.js` cover the full path.
- A changed remote transcript is still read in full by `readSessionFile`, including after incremental fetch. Cached
  rows do not persist the complete resume accumulator (`commandSummary`, `assistantSeen`, `sidechainSeen`,
  first-timestamp fallback and mtime-based daily buckets).
- Byte-offset parsing would require a schema migration for per-file state (last complete newline, consumed-prefix
  hash, full accumulator) passed to the worker, full rereads for shrink/prefix mismatch and bridge-cutoff
  derivations, and local `readSessionFile` coverage first; cached post-cutoff counts alone cannot seed a resumed
  parse.

### Oversized remote transcripts (#699)

- `MAX_FILE_BYTES` in `remote-mirror.js` keeps the full-mirror ceiling at 64 MiB. `syncMirror` returns
  `oversizedFiles` from the same inventory; after folder indexing, `refreshHost` publishes descriptors/timestamp
  and notifies descriptor changes before `syncTurnTails` for live top-level heads.
- A thrown local scan fails before descriptor publication; a resolved `{ok: false}` scan still publishes.
  Stop/archive eligibility depends on descriptors, not tails. Head-turn refresh follows tail registration;
  successful completion advances freshness and clears error/backoff without extra discovery/listing.
- Settings `restart()` increments generation and admits a new pass immediately. A cancelled sync may already have
  written fetched files into its manifest; while still running and alias enabled, its pass scans only original
  `changedFolders`, whole-folder without a baseline/subsets. Real stop or removed/disabled alias skips that scan.
- Only the current generation repairs unindexed/ghost folders and deletes missing folders. `hostScans` queues
  per-alias scans across generations, waiting through prior rejection before reading indexed folders, repairs or
  subsets. Writer serialization orders individual writes, not whole workers; mirror fetches and other aliases
  remain independent.
- The scan queue survives restart and releases its last settled entry. Queued work rechecks stop, alias and
  generation; another cancellation reduces it to original changed folders, and an empty set spawns no worker.
  Cancelled scans cannot repopulate `checkedGhostFolders` cleared by restart.
- Removed-alias pruning chains behind its queued scan, catching rejection and rereading keys for late writes;
  without a scan it drops immediately. Chained drops skip stopped/re-enabled hosts and notify on deletion. Peers
  continue; removing the last host still prunes without SSH/timer.
- Waiting behind a scan of the same alias keeps `refreshHostNow` returning `in-flight`, potentially through
  `SUBSET_SCAN_TIMEOUT_MS` (10 minutes), beyond Archive's unchanged `REMOTE_STOP_SYNC_TIMEOUT_MS` (20000). No extra
  retry/timeout is supplied by the scan queue.
- Cancelled passes that already scanned report a change and notify. A cancelled `refreshHostNow` returns
  `in-flight` after restart so Archive retries, and `stopped` only while stopped. Generation guards protect
  in-flight flags and head-turn publication; see `test/remote-turn-tail-followups-972.test.js`.
- Turn-state tails stay outside `projects/`, in `remote/<alias>/turn-state/<rel>.tail`, with a separate manifest
  and `partial: true`. Only `turnOnly` task-worker reads receive them: ordinary inventory/subsets, indexing,
  search, viewer, counts, continuation and startup paths must never treat a tail as a complete transcript.
- `readTurnTail` uses the existing bounded/cancellable binary SSH runner and `tail -c (TURN_TAIL_BYTES + 1)`;
  `TURN_TAIL_BYTES` is 256 KiB plus one alignment byte on the wire. Discard through the first newline before atomic
  replacement; no newline gives an empty unknown tail, and trailing incomplete JSON goes to the existing turn
  reader.
- Records larger than the tail window may leave no usable evidence; never fall back to a full remote read. Tail
  mtime comes from remote inventory for host-clock ordering. Old complete mirrors remain historical snapshots;
  fresh unmirrored oversized live heads become placeholders without fabricated counts/continuations.
- Bootstrap/post-pull `refreshRemoteHeadTurns` prefers tails over cached full copies, honors archives and
  descriptor liveness, and accepts heads absent from cache. Placeholder ID additions/removals notify projects even
  on otherwise idle pulls; unchanged placeholders do not trigger that notification.
- `syncTurnTails` is serial, bounded by `MAX_SESSION_DESCRIPTORS` (200) for descriptors and files: `200 *
  (TURN_TAIL_BYTES + 1) = 52,429,000` payload bytes, additional to `MAX_CYCLE_BYTES` (256 MiB). Matching size/mtime
  plus an existing partial file transfers nothing, including after restart; changed tails replace rather than
  append.
- Failed tail reads retain old evidence and retry the unchanged remote version; retained evidence is consumed
  without a runtime stale marker. Deleted/inactive/under-cap tails are removed; failed removals stay in the
  manifest for retry. Removal/manifest-write errors warn without failing the host cycle.
- Per-head tail logs change on success/failure message (including recovery), and forget heads that leave the pass.
  Cleanup/manifest warnings instead deduplicate by error code/name until recovery. Full-mirror warning throttling
  remains independent.
- `stop()` invalidates generation/releases refresh guards before cancelling SSH; tail loops check cancellation
  before and after each read, preventing stale publication or further heads after restart.
  `test/remote-oversized-turn-699.test.js` uses injected SSH children, disposable files and the real task-record
  worker.

### Remote hosts — incremental fetch (issue #257)

- `syncMirror` uses a range only for a non-sidecar with a prior manifest entry, remote growth, nondecreasing mtime
  and local `stat.size === prev.size`; offset is that local size. New files, shrink, equal-size changed-mtime
  rewrites, backward mtimes, sidecars and local size mismatch require full fetch.
- Local size checks detect length mismatch, not prefix identity; nondecreasing remote mtime does not prove
  append-only content. A growing rewrite or same-size local edit can evade these checks. No prefix hash or remote
  clock/resolution verification protects this incremental fetch path.
- `fetchIncremental(alias, [{rel, offset}], destRoot)` runs one SSH `tail -c +<offset+1>` per file and captures raw
  Buffers, preserving split UTF-8 bytes. `MAX_RANGE_FETCH_BYTES` bounds output. Copy the old file to `.part`,
  append bytes, then `renameWithRetry`; failed SSH/timeout/cap never replaces dest, and failed local placement
  removes `.part`.
- Without `fetchIncremental`, transports fall back to `fetchFiles`. Cycle accounting uses transfer size (`meta.size
  - offset` for ranges), under `MAX_CYCLE_FILES` (500) and `MAX_CYCLE_BYTES` (256 MiB). Sort transcripts before
  sidecars, then ascending transfer size; test each candidate independently, never latch a sticky `cycleFull` after
  one deferral.
- `bumpStreak` tracks skips/deferrals only in memory by manifest path and rel; warn at 1, 2, 4, 8, … .
  `pruneStreaks` drops ceased streaks, and restart starts fresh. Oversized files additionally compare last-logged
  size/mtime: stable ones warn once per process; changed ones warn at the next doubling tier. Deferrals keep plain
  doubling.
- Both fetch modes feed the same `fetched` → `changedFolders`/`changedFilesByFolder` → `fileSubsets` path; parsing
  still reads the complete changed file. `test/remote-mirror.test.js` pins requested append bytes, smaller-file
  admission and oversized-warning suppression; `test/remote-transport-incremental.test.js` pins binary
  append/atomic failure behavior.

### Remote hosts — descriptor-only sessions (issue #278)

- External (unverified) CLI assumption: a live CLI may publish `~/.claude/sessions/<pid>.json` before its
  first-prompt transcript `~/.claude/projects/<encoded cwd>/<sessionId>.jsonl` exists; descriptor-only sessions
  must remain visible and stoppable. The descriptor directory may also hold `.key` secrets (reported mode 600);
  exclusion must not depend on mode.
- `listFiles()` marks `descriptorOnly` against its same-call inventory via `transcriptSessionIds(files)` (JSONL
  basename without extension), after `parseSessions` drops dead descriptors. No second round trip discovers missing
  transcripts.
- `getPlaceholderSessions(alias)` lazily builds nonpersisted, nonmirrored rows for descriptor-only sessions with a
  nonempty string cwd; `getAllPlaceholderSessions` aggregates known aliases. `buildPlaceholderSession` uses
  descriptor ID, `encodeProjectPath(cwd)`, descriptor status/timestamp, `remoteDescriptorSeen: true`, `placeholder:
  true`, cwd-basename summary and zero messages.
- The `pid:<n>` fallback in `buildPlaceholderSession` is unreachable from valid `parseSessions` output; it cannot
  smoothly replace itself with a real transcript UUID. Preserve the descriptor's session ID for row identity.
- `mergePlaceholderSessions` runs before `annotateRemoteAttachable`, groups by `remoteAlias` plus `projectPath`,
  and creates missing groups. It skips any same-ID real row already present; the sources can overlap. A later
  inventory clears `descriptorOnly`, and the sidebar keeps the same session-ID row identity.
- `open-terminal` uses the cached remote folder alias, or `findSessionAlias(sessionId)` only when no cached folder
  exists. A cached local folder never falls through to remote descriptor lookup.
- Stop paths use the renderer's alias/session ID and support placeholders without a DB row. With no cached folder,
  `read-session-jsonl` returns an error, `list-subagents` returns `[]`, and missing/unreadable subagent metadata
  readers return null. `buildSessionItem` hides `.session-jsonl-btn` for `session.placeholder`.
- Remote projects use `missing: false`: never test their cwd on the local filesystem or offer local missing-project
  remap. Group identity includes alias and project path, keeping identical paths on different hosts separate.
- Host settings store alias/label/enabled, never SSH credentials. SSH resolves user/port/key/agent/proxy through
  `~/.ssh/config`; `SENSITIVE_PATH_PATTERNS` in `src/main/shared/ipc-path-validator.js` blocks `.ssh/` paths
  through main's `isSensitivePath`. Alias is its own argv element, never shell-concatenated; validate relative
  paths with `isSafeRelPath` (`isSafeMirrorRelPath` on the mirror/fetch path) before local joins or scp.
- External (unverified) OpenSSH assumption: default scp uses SFTP, where extra shell quotes become filename bytes.
  Keep the validated scp remote operand unquoted; legacy SCP retry is described under "Remote hosts — legacy SCP
  fallback".
- **Remote SSH hosts (issue #211)**: session descriptors ride the same `LIST_COMMAND` SSH inventory call, never a
  second connection. The command finds projects, prints `SESSIONS_MARKER`, then pulls bounded descriptor files;
  `listFiles` returns `{ files, sessions }`, including in transport stubs.
- The halves fail independently: inventory `find … || exit $?` aborts with its own status, so a failed listing
  never authorizes mirror deletion. A missing `.claude/projects` (for example an unmounted home) stays an
  inventory failure, never an empty inventory; `test/remote-transport-shell.test.js` pins this. Descriptor `find` suppresses stderr and ends in a while-loop pipeline;
  missing/unreadable sessions degrade to zero descriptors. Keep the separating semicolon and no `set -e`/`pipefail`
  for that half.
- `SESSIONS_MARKER` is `\u0001SWITCHBOARD-SESSIONS\u0001` (SOH bytes, explicit source escapes, shell printf octal
  escapes); valid JSON cannot contain those unescaped controls. `splitListOutput` accepts only a standalone marker
  line (start or preceding newline, followed by newline), consuming its trailing newline. Missing/embedded marker
  treats all stdout as inventory and returns an empty sessions block without throwing.
- External (unverified) host requirement: `LIST_COMMAND` assumes a POSIX-sh-compatible login shell and GNU-style
  `find -printf`; fish/csh syntax and incompatible find implementations can fail the inventory. No login-shell
  portability is established by the JavaScript parser.
- Descriptor selection is `-maxdepth 1 -type f -name '[0-9]*.json'`: never broaden it to `cat *` or include `.key`
  secrets. `test/remote-transport.test.js` pins exact `LIST_COMMAND` and absence of `.key`, and that `listFiles` spawns exactly one ssh carrying both
  `find .claude/projects` and `find .claude/sessions`; shell tests exclude
  secret files, directories and symlinks.
- Shell caps are `MAX_SESSION_DESCRIPTORS` (200) and `MAX_SESSION_DESCRIPTOR_BYTES` (8192), sorted with `LC_ALL=C
  sort`. Descriptor output costs at most `200 * (8192 + 1 + 9) = 1,640,400` bytes (content, newline, STX
  `ALIVE:0|1` line), plus the sessions marker; inventory shares `MAX_LIST_BYTES` (8 * 1024 * 1024 decoded
  characters in the text runner), so combined output can exceed the cap.
- `parseSessions` preserves CLI fields, requiring only an object with positive integer pid and nonempty string
  sessionId. Invalid/truncated lines produce fixed generic warnings, never raw lines, objects or field values.
  Descriptor content must never enter diagnostic logs.
- `LIST_COMMAND` checks `/proc/$pid` using the descriptor filename and appends STX-prefixed `ALIVE:0|1` in the same
  call. `parseSessions` consumes only the immediately following exact marker even for malformed JSON, drops on 0,
  counts `dropped`, and `listFiles` logs the count. No marker keeps the descriptor for compatibility; no
  protocol-version field is required.
- **Remote hosts — freshness contract**: `getRemoteSessions(alias)` returns `{sessions, at, error}`, defaulting to
  `[]`, null, null. Descriptors publish after mirror/index and before tails, with their own timestamp; successful
  completion advances it again. Failure before publication retains sessions/at and exposes the fresh backoff error.
  Disabled/removed aliases are pruned; no stale-map growth across host edits.
- Main projects descriptor freshness/error/profile and the renderer shows host error from the first failure without
  erasing underlying descriptors. A stale-descriptor attach still attempts its own SSH and can fail honestly.
  `test/remote-index.test.js` pins retention after sync failure; capability gates are below.
- **Remote hosts — meta.json sidecars**: `readSubagentMeta` reads `agent-<id>.meta.json` beside the transcript.
  `LIST_COMMAND`, `parseInventory`, `syncMirror` and fetch queues use `isSafeMirrorRelPath` for JSONL or sidecar;
  watch activity retains JSONL-only `isSafeRelPath`, so sidecar-only writes wait for inventory refresh.
- Preserve sidecar relative layout and prioritize transcripts before sidecars under
  `MAX_CYCLE_FILES`/`MAX_CYCLE_BYTES`. A sidecar arriving or disappearing alone marks its transcript's relative
  path dirty, never the sidecar path, so the transcript row's type is re-derived.
- Tests: `test/merge-placeholder-sessions.test.js`, `test/dom-sidebar-remote-placeholder.test.js`
  (live/stop/status/age, no viewer control, attach click), `test/remote-hosts.test.js`,
  `test/remote-transport.test.js`, `test/remote-transport-shell.test.js`, `test/remote-mirror.test.js` and
  `test/dom-sidebar-remote-subagent-attribution.test.js`.

### Remote hosts — capability tiers (issue #218, first and second slice)

- `computeHostProfile({at, error, descriptors, tools})` is pure and returns `{tier, tiers, missing, blocked,
  tools}`. `getRemoteHostProfile` supplies the published descriptor snapshot and probe answer. Highest available
  tier follows `observe < liveness < inject < attach < launch`, not a requirement for contiguous lower tiers;
  `missing` lists tiers above it.
- `none` means no available tier: never synced, or failed refresh without confirmed launch capability. A refresh
  error blocks observation/liveness/inject/attach but can leave launch available through a positive tmux probe or
  valid pane descriptor unless tmux is known false. Unreadable inventory and unreachable host share the
  refresh-error reason.
- On a readable host, liveness needs a live descriptor; inject needs one with a POSIX absolute
  `messagingSocketPath`. Attach accepts `tmux === true` even when idle, or a pane recognized by `parseTmuxField`
  with valid pid, unless `tmux === false`. Session-level attach still needs its own supported descriptor; absent
  live-session evidence is not proof of unsupported capability.
- Launch uses the same tmux evidence, with a refusal reason beginning "needs tmux on the host".
  `annotateRemoteAttachable` exposes `remoteHostProfile`; `renderProjects` enables remote New session when its
  launch tier is available, otherwise disables it with that reason. `launchRemoteSession` reaches main's
  independently gated `remote-launch-session`; only tmux is recognized.
- `attachBlockReason` blocks after `ATTACH_BLOCK_AFTER_FAILURES` (3), using the observe error, or immediately for
  known missing tmux. Main sets `remoteAttachable: false`/`remoteAttachBlocked` for otherwise-supported sessions;
  one transient failure alone leaves attach possible and retains descriptors. The host tooltip shows the first
  error; row/badge titles explain transcript fallback. Stop runs its own SSH and has no tier gate.

#### The probe and the gates (second slice)

- `PROBE_COMMAND` is a separate SSH call, never a widened `LIST_COMMAND`, printing only `tmux=0|1` and
  `inotifywait=0|1`. `parseProbe` requires those two nonempty lines; `probeTools` rejects timeout, cap, nonzero
  exit or invalid output, using shared `run()`, resolver, BatchMode and ConnectTimeout. Limits:
  `DEFAULT_PROBE_TIMEOUT_MS` (15000), `MAX_PROBE_BYTES` (1024).
- `probeHostTools` uses `PROBE_INTERVAL_MS` (6 hours) only after a successful answer with both tools present;
  failures or a successful missing-tool answer use `PROBE_RETRY_MS` (30 minutes). Failed probes retain the last
  answer and do not fail the cycle; force re-arms without forgetting it, removed aliases drop it, and transports
  without `probeTools` skip it.
- Probe after successful mirror/index/tail work or a non-transport sync error; the latter rethrows the original
  inventory error and preserves mirror/index. Transport errors skip probes, including force/post-launch refresh.
  Changed tool/error state coalesces into one cycle notification; unchanged tool/error state does not notify
  (descriptor changes have their separate earlier notification).
- Normalized `tools.<name>` is true, false or null. Only known false is a negative tool veto: `tmux === false`
  blocks attach despite a named pane because both probe and adapter use non-interactive SSH. Positive tmux permits
  host-level attach on idle hosts; liveness still needs descriptors.
- `attachBlockReason(profile, failures)` gives the observe reason priority from the third failure, then
  known-missing tmux, else null; `remoteAttachBlocked` carries it to transcript routing and row/badge titles.
- `sendBlockReason` returns the inject reason only for a readable host (`blocked` null); host failure leaves Send
  available to attempt its own SSH. This is host-level evidence: another session's socket can leave Send offered
  for a socketless session, which then fails at click. `remoteSendBlocked` disables the button and supplies its
  title; Stop has no gate.
- Tests: `test/remote-transport-probe.test.js` pins the exact probe; `test/remote-index.test.js` covers
  scheduling/retention; `test/annotate-remote-tier-gates.test.js` and `test/dom-sidebar-remote-tier-gates.test.js`
  pin main annotations, rendered button gates/reasons and ungated Stop.

## Explicitly added SDK-only projects

- `revealAddedProject` records local paths in the `addedProjects` setting in the existing SQLite `settings` table.
  The writer merges and deduplicates paths with the local visibility normalizer, including Windows long-path lookup.
  Deletion epochs and visibility changes remain in the same writer transaction; no schema migration is required.
- `buildProjectsFromCache` uses that setting to retain an existing local folder header even when all its sessions
  are hidden SDK runs. It compares normalized paths using the query’s long-path resolver when supplied. The session
  filter is unchanged, and project archive/delete visibility still takes precedence. The marker survives hiding
  and cache rebuilds; it does not create a header without a transcript directory.
- The marker survives list reloads and reopening the database. Remapping a missing project replaces every normalized
  old-path marker with the new path in the writer transaction that records `projectRemaps`, before rewriting transcripts.
  A folder never explicitly added stays suppressed;
  `scheduleProjects` is not proof of an explicit add because it also bootstraps automatically from schedules.
- The resulting project is available to the trigger snapshot’s `allProjects` membership check without revealing
  its SDK sessions. `test/add-sdk-project-1436.test.js` runs the Add IPC body, writer and real disposable SQLite,
  recreates cache/writer state and database connections, and exercises the open trigger with a renderer stub.

## Remote hosts — launching a session (issues #218, #222)

Launch a new Claude session on a declared SSH host and attach to its created pane.

- Settings New session… (#1109) re-reads saved global settings, requires the current alias saved and enabled, and opens
  `showRemoteLaunchDialog` with an empty project path independently of indexed projects; it reuses project launch
  without another IPC.
- The Settings button locks during the read, suppresses concurrent clicks, retains that lock through host toggles and
  updates its title on alias/label edits.
- `remote-launch-session` connects `showRemoteLaunchDialog` → `launchRemoteSession` → `remote-launch.js` launch/attach.
  Main enforces the launch tier; absent confirmed tmux capability produces a terminal refusal.
- Missing transcript directories fail inventory without replacing mirror files/manifest; a subsequent
  non-transport-error probe can confirm tmux and notify the renderer.
- Local SDK-only project headers stay suppressed unless explicitly added with **Add project**; remote empty-folder
  headers retain launch without exposing hidden sessions.
- Custom arguments (#1202) come only from global Settings, never `project:<cwd>` or forwarded local custom options. The
  validated `claude --session-id <uuid> [flags]` stays space-joined without per-token quotes; nonempty custom text is
  appended as typed for the POSIX shell, inside whole-command SSH/tmux quoting.
- `buildLaunchCommand` wraps `sh -c` (a fish or csh login shell would never parse the script) with `shellSingleQuote`: check directory, tmux and claude, mapping
  `NO_DIR_EXIT_CODE` (9), `NO_TMUX_EXIT_CODE` (10), `NO_CLAUDE_EXIT_CODE` (11); launch uses `DEFAULT_LAUNCH_TIMEOUT_MS`
  (20000).
- Validate before quoting: `CWD_RE` requires absolute ASCII letters/digits/space and `. _ + @ : , = / -`, no `..`
  segment, at most `MAX_CWD_BYTES` (4096); `UUID_RE` checks the id and `PERMISSION_MODES` allowlists modes.
  `tmuxSessionName` derives `switchboard-<uuid8>`. Quotes, $, backticks, backslash, newline and leading - are excluded.
- The renderer checks cwd syntax/length and offers permission choices; `crypto.randomUUID` supplies the id.
  `handleLaunchRequest` and the launch adapter validate cwd, UUID and permission flags independently.
- `tmux new-session -d -P -F` uses `LIST_FORMAT` (`#{session_name}:#{window_id}.#{pane_id} #{pane_pid}`), `-s
  switchboard-<uuid8>` and `-c "$cwd"`. Its `{ pid, tmux, sessionId, cwd }` goes straight to
  `remoteAttachAdapter.attach`; the local UUID passed as `--session-id` also keys the pending row. Successful
  registration fires `refreshHostNow` without waiting for a descriptor. Attach uses the socket discovery and pid-reuse
  guards below.
- Stop of this pane-shaped target uses `buildStopCommand` → `kill-pane`, never `kill-session`; tmux may end the session
  when its last pane closes.
- Attach failure after launch leaves the remote tmux session running and names its target in the error; a later
  successful refresh can expose its descriptor. An immediately exiting CLI can close the pane before attach succeeds.
- External compatibility assumption (unverified): the host supports tmux `new-session -P -F` and keeps Claude alive long
  enough to attach. Fake-runner and stubbed-shell tests do not establish real-host or older-tmux compatibility.

Tests: `test/remote-launch.test.js` pins command text, validation, pane-only Stop and launch/attach failures with a fake
  runner and real sh plus stubbed tmux/claude; `test/dom-remote-launch.test.js` checks path choices, permission options,
  pending rows, IPC and terminal errors. `test/dom-settings-nav.test.js` checks saved/enabled gating, duplicate clicks,
  toggle locking and label/alias titles; `test/remote-sdk-header-1109.test.js` checks remote launch headers.

## Remote hosts — enrolment (issue #222)

Report host prerequisites without acquiring credentials or running the suggested setup commands.

- `remote-host-enrol-check` uses `remote-enrol.js` for request guards/checklist, `remote-transport.js` for
  `ENROL_COMMAND`/`parseEnrol`/`checkHost`, and `public/remote-enrol-panel.js` from Settings host rows.
- The check never opens, copies, hashes or tests `.claude/.credentials.json` (#208), reads `ANTHROPIC_*`, a keychain or
  a token; the sensitive-path denylist and negative `ENROL_COMMAND` test protect that boundary.
- `claude auth status` discards stdout/stderr and closes stdin (`>/dev/null 2>&1 </dev/null`); only `auth=1|0|unknown`
  crosses SSH. Exit 0 maps to logged in, 1 to logged out, others to unknown; missing CLI/directory or no status line in
  `claude auth --help` leaves unknown.
- Without `~/.claude`, auth help/status are skipped; `claude --version` still runs when the binary exists. Do not equate
  this guard with never invoking the CLI or proving it side-effect-free.
- `ENROL_COMMAND` concatenates the verbatim `PROBE_COMMAND`; preserve probe/parser and `LIST_COMMAND` pins. It is fixed
  text, with the validated `isValidAlias` alias as an SSH operand, admitted only from saved `remoteHosts`.
- `parseEnrol` accepts nonempty lines in order: tmux, inotifywait, claude, claude_version only if claude=1, claude_dir,
  auth; extra/wrong fields return null. `CLAUDE_VERSION_RE` alone admits version text; otherwise version is unreadable.
- Enrolment uses the shared SSH runner/options, `MAX_ENROL_BYTES` (2048) and `enrolTimeoutMs` defaulting to
  `DEFAULT_ENROL_TIMEOUT_MS` (30000). `oneLine` strips controls and caps stderr detail at `MAX_ENROL_DETAIL` (200).
- Timeout, SSH exit 255 or spawn failure means unreachable; other failures/invalid or capped output mean reachable with
  no facts. Unknown checklist items must not become missing.
- `INSTALL_CLAUDE_COMMAND`, `INSTALL_TMUX_COMMAND` (`sudo apt install tmux`) and login commands are copy-only text,
  never executed by Switchboard; `where` says host/workstation. tmux is optional: absence permits observation.
- Checklist content uses `textContent`, never host markup; Copy uses main-process `window.api.writeClipboard`. Unsaved
  aliases say save first; `running` admits one check per alias and clears on settlement.
- Enrolment is not wrapped in `sh -c`, preserving the probe prefix pin; no-facts detail names non-POSIX login shells
  (fish/csh) and non-Linux hosts.
- Measured locally on CLI 2.1.288 (read-only): `claude auth status` exits 0/1. External assumptions (unverified): CLI auth exit semantics beyond that, token refresh/writes/network effects, browserless login
  and visibility of interactive-profile credentials over non-interactive SSH. Copyable installer/apt commands assume a
  compatible host; fake spawn/stubbed CLI tests do not establish these properties.

Tests: `test/remote-enrol.test.js`, `test/remote-transport-enrol.test.js`, `test/dom-remote-enrol-panel.test.js`,
  `test/main-remote-enrol-wiring.test.js`: exact command/prefix and credential exclusion, shell stubs, outcomes,
  text-only rendering, clipboard and pending-check lock.

## Remote hosts — sending a prompt (issue #219)

Write a prompt to the CLI messaging socket; successful transport does not confirm CLI processing.

- `remote-send.js` sends one prompt to a live unattached session; it reads no reply and obtains state from refreshed
  descriptors. Send and enabled `remoteTriggers` share one `remoteSendAdapter`; `SETTING_DEFAULTS.remoteTriggers` and
  the context getter apply changes without restart.
- `findSessionAliases(id, isEnabled)` returns all enabled matching hosts, preserving the singular lookup. Trigger guards
  and the two-pull rule are in `trigger-watcher.md`, "Remote socket targets".
- `buildPromptLine` emits one NDJSON line
  `{"type":"user","message":{"role":"user","content":...},"msgV":1,"session_id":...}` plus `\n`; UTF-8 bytes of the
  entire line are bounded by `MAX_LINE_BYTES` (1 MiB). Windows named pipes are refused because Switchboard does not read
  their `.key`. Descriptor fetching and the denylist exclude `.key` files.
- Protocol measured in the issue on CLI 2.1.263; still unverified: first line within 30 s, no replies on the connection, POSIX
  `SO_PEERCRED` rather than an auth line, Windows `.key` authentication, session-id rejection of a reused pid, and a
  server bucket of 30 tokens refilling at 0.5/s. Local construction/tests do not prove server acceptance or delivery.
- `defaultRunRemoteCommand` carries prompt text only on stdin: `input` selects a pipe, drops SSH `-n`, writes the line
  then closes stdin. The command contains fixed text, validated integer pid and single-quoted socket; `sh -c` plus
  `shellSingleQuote` isolates POSIX control flow from the login shell. Preserve the shared spawn site
  (`test/remote-ssh-spawn-sites.test.js`).
- The tmux discovery probe also uses quoted `sh -c`; the ordinary `remote-stop.js` command remains raw POSIX shell text
  and can fail under fish/csh.
- `messagingSocketPath` stays main-side in the descriptor; `handleSendRequest` resolves renderer IPC carrying only
  `{alias, sessionId, text}`. `validateSocketPath` uses `SOCKET_PATH_RE` (`^/[A-Za-z0-9._/-]+\.sock$`), forbids `..` and
  caps `MAX_SOCKET_PATH_BYTES` (107), stricter than tmux `isSafeSocketPath`; `buildSendCommand` throws on invalid input.
- `buildDeliverSegment` probes `ncat --help` for `--send-only`, else `nc -h` for OpenBSD N/U usage; never run
  unsupported BusyBox/traditional flags. Exit 7 means not-Claude, 8 missing socket, 127 no compatible nc/ncat; other
  exits carry stderr. `DEFAULT_SEND_TIMEOUT_MS` (15000) timeout is unconfirmed failure, never success.
- Reserve dedupe (`DEDUPE_WINDOW_MS`, 30000; alias/session/text, injectable clock) and a per-alias/session token
  (`RATE_CAPACITY`, 30; `RATE_REFILL_PER_MS`, 0.5/1000) before SSH. Runner/no-answer and exits 7/8/127 refund tokens;
  timeout retains dedupe and token; other nonzero exits clear dedupe but retain the token and return `maybeWritten:
  true`. No automatic retry; success is exactly `{ ok: true }`.
- `session-send-btn` is CSS-visible on `.is-alive:not(.has-running-pty)` remote rows and opens `showSendPromptDialog`;
  main also refuses an attached session.
- Remote trigger-file targets are supported when `remoteTriggers` is enabled. This send channel supplies no replies,
  idle notification or attention state and does not support Windows hosts.

Tests: `test/remote-send.test.js` covers NDJSON/path/byte cap, real sh with fake nc, exit codes, dedupe/rate and IPC;
  `test/remote-run-input.test.js`, `test/dom-sidebar-remote-send.test.js`, `test/dom-send-prompt-dialog.test.js` cover
  stdin and rendered controls.

## Remote hosts — tmux attach (issue #221)

Attach a local terminal to an existing remote CLI while preserving other clients’ screen geometry.

- Screen refresh (#446) nudges fitted size only for solo attaches. Shared attaches skip automatic return refresh and
  explicitly repaint only the local buffer, without SSH PTY resize; geometry resizes retain the solo rule. See
  [terminal-refresh](terminal-refresh.md).
- `annotateRemoteAttachable` combines host gates with descriptor support; sidebar clicks use `remoteAttachSessionId` or
  the viewer. `open-terminal` resolves the cached remote alias (descriptor-only fallback when uncached), then reads
  `remoteIndexer.getRemoteSessions(alias)` and attaches the exact descriptor. Missing descriptor returns
  `REMOTE_READ_ONLY`; unsupported descriptors and failed probes return adapter errors.
- `createTmuxAttachAdapter().supports()` and `.attach()` require `parseTmuxField(descriptor.tmux)` and `isValidPid`;
  missing/invalid evidence refuses before SSH, independently of host detection. Main delegates these descriptor checks
  to the adapter; launch (#222) and socket injection (#219) remain separate flows.
- tmux descriptor parsing belongs to `remote-attach.js`, reused by launch, stop and host profiling; main routes through
  adapter methods rather than inspecting `descriptor.tmux` itself.
- Sizing rule: `cols = window_width`, `rows = window_height + statusLines`. `parseProbeOutput` maps status
  on/off/numeric to 1/0/n, falling back to `DEFAULT_STATUS_LINES` (1); inherited starred status affects size exactly
  like an override.
- Measured on tmux 3.6 (window-size latest, window never pinned): a client sized to the true height (200x51 on a 200x50
  usable pane) leaves 200x50 after detach; the bare 200x50 client leaves 200x49.
- External tmux pitfalls (unverified across versions): bare window height can leave the window a row short after detach;
  `attach -f ignore-size` does not reliably prevent resize; `resize-window` can pin another owner’s window to manual
  sizing. Never substitute either for the status-line/solo rules.
- Discovery and interactive attach are separate SSH calls, neither folded into mirror inventory. `buildProbeCommand`
  returns socket, window size, five `show-options -A` values, client count and cmdline evidence separated by
  `PROBE_SEP`; `parseDiscoveryProbeOutput` resolves size before `buildAttachCommand` spawns interactive `ssh -tt`.
- `descriptor.tmux` is a `session:window.pane` target, never a socket name; never derive `-L` from it. `TMUX_FIELD_RE`
  (`^([A-Za-z0-9._-]{1,64}):(@?\d{1,10}(?:\.%?\d{1,10})?)$`) rejects shell metacharacters before command construction;
  descriptor fields beyond pid/sessionId are otherwise untyped.
- Detach (#236) stops polling and kills the local SSH client, never sends `Ctrl-B d`/`DETACH_KEYS` or assumes a tmux
  prefix; the remote session remains running. `stop-session` → `killPty` → `session.pty.kill()` reaches this wrapper;
  restoration follows the kill, subject to #290.
- Local spawn and remote attach share `wireSessionPty` (OSC, busy, buffering, exit cleanup) and
  `src/main/terminals/pty-ops.js` helpers `writePty`/`resizePty`/`killPty`, including `terminal-resize` IPC. The #220
  handle sets `host: alias`, `kind: 'remote-attach'`, `handle === session.pty === attachResult.ptyProcess`; it exposes
  write/resize/kill/onData/onExit/pid/isAlive, consumed unchanged by `getPtyForSession` (see `trigger-watcher.md`, "Session handle").
- Solo vs shared (issue #221 follow-up): `normalizePtySize(initialSize)` supplies local size. Solo requires zero real
  clients after classification and positive-integer local cols/rows; it opens at local size and forwards resize.
  Shared/unknown-count/no-local-size opens at remote corrected size and suppresses resize while shared, logging the
  reason.
- Mode re-evaluation, issue #452: `loadAttachProfileId` persists `PROFILE_ID_BYTES` (24) random base64url bytes in
  userData/remote-attach-profile-id (`<SWITCHBOARD_DATA_DIR>/electron` when set, installed-app userData otherwise).
  Exclusive `wx` creation reuses a valid race winner; corrupt/unreadable/uncreatable files log and use run-only identity
  without overwriting the file. Why: a cut connection stays listed ~3 min (host sshd `ClientAliveInterval 60` x
  `ClientAliveCountMax 3`), so an attach-time shared decision alone would disable resize for the whole attach.
- Every attach uses `exec env SWITCHBOARD_ATTACH=<profile>:<instance>:<attach> tmux -S …`: instance identity is
  module-lifetime, attach id per attach. `IDENTITY_COMPONENT_RE` permits `[A-Za-z0-9_-]` of length 1–128; persisted
  `PROFILE_ID_RE` requires 22–128. Invalid identity returns `ok: false` before remote commands; use `env`, not
  shell-specific assignments or shell-pid assumptions.
- Nonzero/unknown discovery count triggers bounded client_pid/client_tty and `/proc/<client_pid>/environ` tag discovery
  in quoted `sh -c`. Bounds: `MAX_CLIENTS + 1` records (201), `MAX_CLIENT_ENV_BYTES + 1` bytes per environment (64 KiB +
  overflow byte), `SHARED_MODE_PROBE_TIMEOUT_MS` (5000), `MAX_CLIENT_LIST_BYTES` (128 KiB).
- More than `MAX_CLIENTS` (200), incomplete records, invalid pids or failed commands cannot establish solitude.
  Unreadable/oversized environments supply no trusted tag; failed `list-clients` exits before producing a usable empty
  list.
- Classification detaches only this profile’s other instance, by validated `CLIENT_TTY_RE` (`/dev/pts/N`), with valid
  local size. Untagged/malformed/unreadable tags, other profiles and same-instance other attaches are real clients and
  never detached; invalid tty or unsuccessful detach keeps shared mode. No idle/client_activity threshold or
  session-option marker authorizes ownership.
- Ownership assumption (external, unverified): the userData-keyed single-instance lock makes another instance of this
  profile obsolete. Different installed/dev/test-pr data directories may coexist; hostname or inactivity never proves
  ownership.
- Shared mode polls after each completed evaluation at `SHARED_MODE_POLL_INTERVAL_MS` (3000), only once valid local size
  is known. Recursive unref’d timeouts prevent overlap; detach/exit cancel them. Exposed `ptyProcess.reevaluateMode()`
  shares the in-flight request; polls never detach clients. This exposes no new UI control.
- Promotion requires exactly one listed client with this exact profile/instance/attach id. Apply session-scoped status
  off, mouse on, window-size latest; enroll base restoration before application, send latest valid local size once after
  success, then forward resizes. Solo never silently downgrades; failed polls/options retry conservatively and
  potentially partial application remains owed restoration.
- Mode re-evaluation uses polling, never session-wide hooks that could conflict with host hooks or survive a lost
  connection. Tests use production adapter with fake SSH/PTY ports and injected clocks.
- Promotion sizing notification, issue #452 after #453: `onResizeAllowed` fires once on live promotion.
  `registerRemoteAttachSession` updates current live `remoteResizeAllowed` and emits `remote-resize-allowed`;
  preload/app call `allowRemoteResize`, scheduling one current fitted size even unchanged.
  Unknown/closed/exited/replaced entries ignore it; no promotion emits no event. Later resize/return refresh/nudge
  become available (coalescing and hidden entries: `terminal-refresh.md`).
- solo attach parity, issue #253: only solo applies session-scoped `status off`, `mouse on`, `window-size latest`, never
  `-g`/`-w`. Probe records `pre.status`, `pre.mouse`, `pre.windowSize`; missing/inherited starred options are null and
  restore via `set -u`, actual overrides via `set -t`. Shared mode leaves these three untouched unless promoted.
- Base restoration uses `restoreBase`, set for initial solo or before an attempted promotion, even one that fails
  partway. Detach awaits a pending option application before its count probe/kill/restore; failures only log and never
  throw from `kill()`.
- Title forwarding, issue #290 (attached activity since #273): both solo and shared set session-wide `set-titles on` and
  `set-titles-string '#T'`. This changes other attached clients’ outer terminal titles; it is not a shared-mode no-op.
  Forwarded in shared mode on purpose: an attached row with no forwarded title is permanently mute (no busy signal);
  the title change is restored on detach when no other client remains (below).
  Unwrapped pane title preserves the first code point used by `classifyTitleActivity`.
- Always shell-quote `'#T'`: SSH passes its command to the remote login shell, where an unquoted leading # comments out
  the remaining attach command.
- Title probe fields use the same inherited-is-null rule: `pre.setTitles`/`pre.setTitlesString`; discovery passes
  `parts.slice(1, 7)`, client count at `parts[7]`, cmdline at `parts[8]`. This probe format is produced/consumed within
  one call, never persisted CLI data.
- `parseTitleStringToken` reads the whole option segment and unescapes tmux’s printed representation: strip one matching
  outer quote pair (length ≥2), then `\n`→LF, `\t`→TAB, `\<other>`→that character. Restore the real string with
  `shellSingleQuote`, escaping embedded single quotes, never the printed token.
- External tmux assumption (unverified across versions): command-line option argv is stored literally, not reparsed like
  config/prompt syntax. `SET_TITLES_STRING_CASES` retains 23 printed/input pairs, including empty and already-quoted
  values; test parser round-trip and exact restoration plus independent shell-quote structure, not only the production
  encoder.
- `buildRestoreCommand(socket, target, pre, { includeBase, includeTitles })` has independent flags defaulting true:
  full, titles-only, base-only, or both false → null, never an empty tmux command. Every live detach considers
  restoration; shared normally restores only titles.
- Before `raw.kill()`, `restoreOnDetach` runs `buildClientCountProbeCommand`/`parseClientCount` on the
  already-discovered socket/target. Count ≤1 permits title restore; ≥2 skips titles and logs debug (info fallback).
  Failure/unparseable count falls back to restoring titles. The probe-before-kill ordering includes our client while it
  remains connected.
- `kill()` starts asynchronous fire-and-forget detach: wait for any option application, count-probe, raw kill, then
  restore. The count probe has `DETACH_CLIENT_COUNT_TIMEOUT_MS` (5000); pending promotion can additionally consume
  `DEFAULT_PROBE_TIMEOUT_MS` (15000), and the post-kill restore uses that default too. These are command budgets, not a
  five-second total-detach guarantee.
- Title restoration has no cross-instance baseline ledger or lock: concurrent detaches can race and a later solo probe
  can inherit leftover on/'#T' as its baseline. This residual concerns title options; base-option restoration retains
  its separate eligibility rule. Keep count-0/1/2, probe-failure and pre-kill ordering tests (`killedCount()` 0 during
  probe, 1 after settlement).
- Socket discovery and the pane-pid guard (issues #221, #1111): discover on the host in the same size-probe SSH call,
  return the socket as first `PROBE_SEP` field and reuse it, quoted, for later queries/attach/restore; never guess from
  the target or re-derive it.
- External OpenSSH assumption (unverified): Windows clients lack `ControlMaster`, so an extra SSH call can require a
  full connection; preserve single-call socket/size discovery.
- Process environment has priority: NUL-separated `/proc/<pid>/environ` yields `TMUX=<socket>,<server-pid>,<index>`,
  taking the part before the first comma. Nonempty socket bypasses uid/pane fallback checks; query failure never retries
  the default. `isSafeSocketPath` requires nonempty ≤4096 characters with no quotes, backslash or whitespace.
- Missing/unreadable environ, no TMUX or empty socket tries exactly `${TMUX_TMPDIR:-/tmp}/tmux-<uid>/default`; remote
  `id -u` must succeed with nonempty digits. Keep a visible custom base and trailing slash; unset/empty means `/tmp`,
  never `TMPDIR`. No second candidate/custom-to-/tmp fallback; a server-only base invisible to SSH is unreachable. Every
  tmux query uses `-S`, not the SSH shell’s TMUX. Host /proc permissions (for example ptrace restrictions) may make
  environ unreadable.
- Before fallback tmux queries/stdout, reject `PROBE_SEP`, LF and every byte outside explicit ASCII letters/digits plus
  `/._:@%+=,-`, in an `LC_ALL=C` subshell. Reject non-ASCII/invalid UTF-8; keep allowed punctuation literal. This
  protects socket identity through per-chunk text decoding; the environ socket has no equivalent ASCII allowlist.
- Fallback requires `[ -S ]`/`[ -O ]` socket, user-owned parent and no parent group/other write bits. `find <dir>/.
  -prune` with `-perm -020`/`-perm -002` must succeed and print nothing; missing/failing find refuses. Prefix relative
  dirs with `./` so leading - is not an option; do not rely on tmux -S to validate directory ownership or replace POSIX
  find forms with `-maxdepth`/`-perm /022`.
- Fallback pane query must succeed and its shell-captured `#{pane_pid}` equal the descriptor pid exactly. `-t
  '=<session>:<rest>'` demands exact session match, preserving window/pane; empty, zero, padded, leading-zero, embedded
  multiline, different pid or nonzero status refuses.
- Pane pid is not a process-tree walk: a shell/wrapper parent, child or another pane is never accepted instead of the
  descriptor pid. Verification is point-in-time, not process-start identity or atomic discovery/interactive attach.
- Fallback refusal exits `NO_TMUX_ENV_EXIT_CODE` (3), emits no stdout and stderr `NO_TMUX_ENV <cause>`: uid, bytes,
  owner or pane. `describeNoTmuxEnv` names unreadable uid, forbidden bytes, missing/not-owned socket or unverifiable
  target/pid (also unknown/absent cause). No PTY or later command follows; parser still rejects socket paths over 4096
  characters.
- `parseSessions` requires a positive integer pid; adapter `isValidPid` additionally requires pid < 2 ** 31. Recheck at
  command construction/routing: even a parser-accepted descriptor can fail adapter support; malformed/manual descriptors
  must never reach shell commands.
- Pid-reuse guard (F6, #255): failed refreshes retain descriptors without a backoff-window expiry. Main annotates host
  blocking separately and sidebar may route to the viewer; an admitted attach still checks current process evidence.
- `buildProcCmdlineCheck` reports 1 for case-insensitive claude in `/proc/<pid>/cmdline`, 0 for readable non-Claude,
  empty for unreadable/grep error. `cmdlineHasClaude` accepts only 1/0 with one optional LF, else null; only false
  refuses attach before spawn, naming the reused pid. No `descriptor.procStart` gate; renamed binaries without claude
  are refused.
- Send and ordinary stop reuse the cmdline helper inside `alive=$(…)` and require 1. Keep parenthesized `(0)`/`(1)` case
  patterns for bash 3.2 command-substitution syntax.
- Attach compares no start time (strict Stop does: `session-state.md`, "Strict remote Stop"). Whether the remote CLI's
  `procStart` uses `/proc/<pid>/stat` field 22 units, rather than the Windows FILETIME scale in `cli-session-state.md`,
  is unverified. A Claude process reusing both pid and target is not detected by attach.
- ConnectTimeout on the probe/restore ssh (F10): exported `buildRemoteCommandArgs` uses BatchMode=yes, ConnectTimeout=5
  and -n without input; `DEFAULT_PROBE_TIMEOUT_MS` (15000) supplies the kill timer. A crash bypassing detach leaves
  applied tmux options behind; connection bounds cannot restore an unscheduled call.
- Probe-before-kill guarantees local call ordering, not that SSH stays connected throughout the probe: an independent
  remote exit/disconnect can remove our client before the count is observed.

Tests: `test/remote-attach.test.js` pins size/status correction, title parsing/quoting, restore eligibility and
  probe-before-kill ordering; the fake-PTY "pilots the fake remote pty through write() and kill()" case exercises the
  #220 handle without node-pty. `test/remote-attach-mode.test.js` covers bounded discovery, ownership,
  promotion/cancellation, partial option restoration and generated POSIX commands with fake tmux/id;
  `test/remote-attach-profile.test.js` covers profile persistence.

### `stop()` cancels, `dispose()` ends -- they are not the same thing

- Transport `dispose()` is terminal for shutdown: later `run()` returns exit -1 with transport disposed, yielding `ssh
  inventory failed (exit -1): transport disposed`. Indexer `stop()` must never dispose it: cancel via
  `cancelInFlight()`, clear timer and invalidate in-flight generation; only indexer `dispose()` calls transport
  disposal.
- `restart()` is `stop()` then `start()`, used by `remote-hosts-apply` when Settings saves hosts. Preserve
  `test/remote-index.test.js` cases "restart() after adding a host keeps the transport usable" and "dispose() is
  terminal".

## Project Archive and Delete

Project visibility separates persistent Project Archive, folder reappearance and selective deletion; the contracts below govern host/path matching and restoration.

- `global.hiddenProjectScopes[entry] = { alias }` restricts a stored hide entry to local (`null`) or one remote host;
  scope lookup uses the original key, before normalization.
- Project Archive writes no scope. Token-based Delete scopes a new hide entry to the deleted host, preserves an existing
  matching entry's scope and never narrows an existing unscoped entry. Legacy `remove-project` still writes no scope.
- Supplying `{ alias }` to `hideProject` must never narrow an existing unscoped hide.
- Reuse `isProjectHidden`/`projectHiddenMatcher` in Node and renderer: bare unscoped paths match every host, qualified
  entries only their alias, and scopes additionally require alias equality. Only valid remote-folder alias prefixes
  qualify; `/a::b` stays bare. No key migration.
- `projectHiddenMatcher` parses/normalizes entries once per policy call; empty lists bypass normalization. Pass existing
  normalizers and, for pre-normalized queries, the separate target normalizer.
- Descriptor filtering and local admission reuse the matcher for project/worktree parent. Admission normalizes its
  target once and compares the derived parent as-is, including missing worktrees with an existing repository.
- One project-cache pass shares its matcher across rows, empty groups, terminals and background merging; one Memory list
  call shares it across folders. Archive projection, pending groups, working-set reload, worktree nesting, descriptors,
  file lists and trigger resolution use the same policy; working-set fallback uses persisted local identity.
- Scopes participate in file-list policy/version, archive retirement snapshots and sidebar invalidation. Writer
  `hideProject(entry, kind, scope)` accepts third argument `{ alias }`; unhide/re-add remove the corresponding stored
  scope.
- Re-add removes every local hide entry with equal `visibilityPath` whose scope admits local, plus its kind, scope and
  archive time under the original key. Equality only: adding a descendant never reveals a hidden worktree group or its
  siblings.
- Deletion stores canonical paths, lowercase on Windows; re-add compares normalized equality, never only the original
  spelling (#1188).
- Worktree cleanup (#1304) retains path-wide cache/search deletion and removes every equal local hide entry regardless of scope,
  with its stored kind, scope and archive time.
- Windows hidden matching resolves `~`-bearing 8.3 spellings before comparing (decided 2026-11-28, #1304 item 2; pinned
  by `test/visibility-long-path.test.js`). Non-Windows resolvers return null without filesystem calls.
- `workers/projects-query.js` creates one `createLongPathResolver()` per request for both archive views; re-add, unhide
  and cleanup create fresh writer-worker resolvers using `fs.realpathSync.native`. `buildProjectsFromCache` without
  `longPath`, including main's `compute`, performs plain matching.
- Each main archive-assembly attempt awaits `settleLongPathForms` over local hide entries, project paths, worktree
  parents and session `cwd`/`recordedCwd`. Its defaults are `rounds = 3`, `concurrency = 4`; failed candidates get at
  most two resolution attempts.
- Each settling round rereads candidates, resolves new paths and retries failures once in a later round; stop when none
  remain. Keep only the latest read's forms, then prune against one final read immediately before synchronous filtering,
  with no intervening await.
- Paths still unresolved or first seen in that final read compare as typed until a later pass. `longPathLookup` performs
  no filesystem I/O; newly added entries/aliases are caught only within the bounded settling rounds.
- Before Git removes a worktree, `delete-worktree` awaits `longPathForms` for the target and all local `~` hide entries,
  including different parent spellings. Pass the map to `writer.cleanupWorktree(path, log, longForms)`; worker lookup
  precedes its resolver fallback, preserving short-leaf cleanup after removal.
- Visibility matching adds no synchronous realpath on main. Archive-workflow identity through
  `archiveProjectIdentity`/`normalizeProjectPath` retains its existing synchronous realpath per project.
- Resolvers/maps live for one request, command, assembly attempt or deletion, never across calls. Cache normalized
  separator/trailing-slash/case keys once per distinct path (twice after an assembly failure); distinct candidates and
  bounded rounds bound memory/work, even if settings keep gaining paths.
- Resolve only paths containing `~`, walking the deepest existing ancestor still containing `~` and retaining the
  missing tail. Failure keeps ordinary normalization without error; remote `alias::` paths are never resolved by
  visibility callers.
- `visibilityPath` accepts a third resolver argument; `longVisibilityPath(resolver)` passes it through the matcher to
  `sessionUnderPath`, retaining bare-entry remote matching. Claude rows pass `row.projectPath` as `cwd`; grouped
  worktree ownership may exist only in the encoded source folder.
- When a Claude source folder extends encoded `cwd`, `sessionUnderPath` substitutes encoded long `cwd` and compares with
  the encoded long hide entry under the same worktree-suffix rule; never guess a different prefix.
- External Windows assumption (UNVERIFIABLE): custom 8.3 aliases assigned by `SetFileShortNameW` may lack `~`; this
  matcher does not resolve them.
- Pitfall: realpath follows junctions/symlinks for `~` paths, potentially collapsing away a junction spelling used by a
  hide entry. Paths without `~` retain their links.
- A removed short leaf cannot expand without a form captured before removal. `delete-worktree` captures target and
  stored short hides; other removal paths do not.
- Plain matching remains in renderer checks/pending reinjection, Memory lists, triggers, post-assembly diagnostics, main
  cache builds, separately built background descriptors and encoded folders without the `cwd` prefix. Main's
  settings-archive/schedule checks already compare `normalizeProjectPath` results.
- Tests: `test/visibility-long-path.test.js` covers fake mappings on all OSes, stored Claude row shape, assembly without
  matching-module sync realpath, cleanup after removal and the delete handler; real Windows `os.tmpdir()` 8.3 cases skip
  if disabled. `test/long-path.test.js` injects realpath into both helpers.
- Global Settings Save uses serialized `saveGlobalSettings` and writer `mergeGlobal` to merge the latest global record,
  preserving scopes/archive state without a scope form field.
- Project Settings (#568) offers Archive Project and Delete Project. `archive-project-settings` writes `global.hiddenProjects`,
  `hiddenProjectKinds: 'archive'` and `hiddenProjectArchivedAt`; bare paths retain all-host matching, qualified entries
  match their host.
- Settings → Archived lists legacy Hide and project/folder archives, excluding `delete` entries, with separate badges. A
  combined entry restores Project first; that operation clears its folder archive and retains disabled schedules as an
  offer.
- Project Archive keeps `project:<path>`, cache/folder metadata, sessions, search and `scheduleProjects`; it stops no
  process. Hidden filtering runs in cache and after remote placeholders, before folder reappearance; pending reinjection
  also filters exact hides and hidden worktree parents.
- `unarchive-project(entry)` returns `DELETED` for marked-deleted entries or `NOT_ARCHIVED` if absent, before effects.
  Otherwise refresh its encoded local/mirror folder, clear the matching folder archive and remove the hide. No kind
  means legacy Hide; only an existing local legacy directory regains schedule registration.
- Local unarchive resets schedule catch-up; Archive keeps the registry and deleted entries never regain registration
  through Unarchive. Refresh repairs legacy caches/archived transcript changes; missing project settings fall through to
  global and `SETTING_DEFAULTS`. Folder schedules use their separate offer flow.
- `removeProjectLegacy` invokes legacy `remove-project`: hide, delete that folder's cache/search, `project:<path>` and
  schedule registration; retain directory, transcripts, schedule files and session metadata. Re-add rebuilds defaults.
  Current Delete surfaces use selective token-based deletion ([project-delete.md](project-delete.md)), separate from
  Delete worktree from disk.
- Project Archive runs without confirmation in Settings/worktree header and passes the exact returned `{ ok: true, entry
  }` to `showProjectArchiveUndo`, never reconstructing host keys. Undo uses `unarchiveProject(entry)` then reloads;
  `NOT_ARCHIVED` means already undone, other failures show a persistent error.
- Settings → Archived escapes displayed entries and invokes `unarchiveProject` directly; deleted entries carry
  `hiddenProjectKinds[entry] = 'delete'`.
- Undo uses `showAppNotice`'s inline `10_000` ms undo duration. Its returned element records
  `loadProjects.state.started`; only a newer accepted load may clear `archive-project:` notices for entries no longer
  hidden or now deleted. Old loads cannot clear fresh Undo.
- After the worktree Archive button disappears, restore body focus to its surviving project header or sidebar. The
  control passes the host-qualified folder key. Project Undo edits `hiddenProjects`; folder Undo uses
  `undo-archive-project`. Delete retains `showChoiceDialog`, destructive confirm and cancel focus. Test:
  `test/project-settings-archive.test.js`.

## Archived projects (issue #473)

Folder Archive snapshots known sessions and disabled schedules so reappearance and Undo preserve user state.

- Archive folder hides a group and nested worktree groups until a previously unknown eligible session appears.
  `archivedProjects[entry]` holds `{ archivedAt, knownSessionIds, disabledSchedules, disabledByArchive, priorOffer }`.
- Main filters `get-projects` using acknowledged settings; unchanged archive state never enters the writer queue.
  Retirement sends keys, a snapshot of archive/hide/scope/offer settings and workflow epoch proof. Project lists never
  cross that transport. The writer validates the snapshot and atomically retires entries into offers.
- `WRITER_STALE` recomputes against refreshed mirrored settings, with at most three attempts (inline `attempt === 2`
  limit). See [session-index-writer.md](session-index-writer.md) for ordering.
- `archivedEntry(alias, projectPath)` uses local `path.resolve` or `<alias>::<posix-normalised path without trailing
  slash>`. Bare folder-archive entries match local only; bare `hiddenProjects` entries match all hosts.
- Pure `applyArchivedProjects` follows `mergePlaceholderSessions(buildProjectsFromCache(showArchived))`: an unarchived
  top-level ID outside `knownSessionIds` clears its entry, subject to regrouped-worktree compatibility under "Repository
  grouping for harness worktrees (#1137)".
- A visible worktree group clears the same-alias parent's archive so its header can contain it; clearing a parent does
  not clear children. Remaining archived groups disappear unless `showArchived`; search uses `cachedAllProjects`. Write
  settings only when clearing entries.
- `archive-project`, `undo-archive-project`, `reenable-project-schedules` and `dismiss-schedule-reenable-offer` use the
  writer and main's `archiveDeps()`. Worker commands own SQLite settings; schedule-file effects stay on main outside
  transactions. Injectable `archived-projects.js` helpers also cover the reverse path.
- Archive returns `archivedAt`, stores the consumed offer as `priorOffer` (or null), and records only this Archive's
  successful disables in `disabledByArchive`; `disabledSchedules` also retains prior offered files still off.
- Folder Undo (#565 PR5a): `undoArchiveProjectFolders(groups, archivedAt)` validates all current timestamps before mutation: any missing/changed
  record refuses all Undo. Writer removes entries without making new offers, restores prior offers and ACKs exact file
  lists; main re-enables using each group's root and reports `enabled`/`failed`, skipping deleted/changed files.
- Backend Folder Undo neither changes session archive flags nor restarts processes; after success,
  `showFolderArchiveUndo` clears only rows archived by that click. A stale refusal leaves flags intact.
- Offer Folder Undo after an actual stop or an empty-options Archive, never for an idle configuration dialog; use the
  shared inline `10_000` ms undo duration. Name archived worktrees and disabled schedules. Its `archive-folder:`
  identity bypasses project-Undo reconciliation and needs no load-generation stamp.
- Before snapshotting, refresh every existing encoded folder and cached `row.folder` for the same project/alias.
  `knownSessionIds` unions top-level IDs from the all-archive view plus placeholders (including archived rows/plain
  terminals), matching `activeSessions` keys/`realSessionId`, and disk `*.jsonl` basenames. A running session belongs to the group when
  `archivedEntry(session.host, projectPath)` equals the group's entry (local = absolute path, remote starts `<alias>::`,
  an alias holds no `:`), which separates hosts.
- Persist the snapshot/entries before disabling schedules: snapshot failure disables nothing. Record successful disables
  afterward; if completion persistence fails, return `disabled` so the renderer names files already turned off.
- Both plan and Archive refuse while `!isInitialScanComplete()`; a partial known-ID snapshot must not make an archive
  reopen itself.
- `archivePlanForGroups` lists enabled schedules of registered local groups. Archive rescans and disables only
  renderer-confirmed, disableable files; see [schedule-runner.md](schedule-runner.md), "Disabling a schedule file".
- Settings → Archived merges exact Project/Folder entries into one row, excluding deleted projects.
  `unarchive-folder(entry)` checks the stored own key before writer normalization, returns `NOT_ARCHIVED` if absent,
  otherwise clears via `clearArchivedEntry` and sends one `projects-changed('archive')`; `vps::/srv/x/` cannot restore
  `vps::/srv/x`.
- Add Project/worktree deletion retain their clearing paths. Plain folder restore preserves session flags and schedule
  bytes, moving disabled files into an offer without disturbing unrelated offers. Folder Undo is the separate
  timestamp-checked reverse path.
- Failed Undo/partial Archive notices offer **Open Archived**. Partial Archive explains that retry needs restoration
  there first, with either Schedules-tab setting. Folder rows show only positive disabled counts, with `1 schedule off`
  for one.
- Retiring an archive with disabled files synchronously moves them to `scheduleReenableOffers[entry] = {
  disabledSchedules, archivedAt, failed? }`. Listed projects receive `reenableOffer: { names, failed? }` from files
  still present.
- `buildReenableNotice` offers **Turn back on** (`reenable-project-schedules`) for files still `enabled: false`,
  retaining/reporting only failures; **Dismiss** calls `dismiss-schedule-reenable-offer`. Re-archive consumes the offer
  and carries still-disabled files forward. Offers prevent auto-collapse.
- Folder Archive deletes no settings/cache/search/registration and reopens for a new session. Project Archive suspends
  schedules through `global.hiddenProjects` without editing files and needs explicit Unarchive/Add Project.
- `archiveProjectFolder` reads groups/sessions from `cachedAllProjects`, never the search-filtered DOM. If its cached
  group is absent, show the index-unavailable failure notice and reload without archiving.
- Attempt all planned stops before archiving; one stop refusal leaves all rows/folders unarchived and already-stopped
  sessions stopped. Each planning pass checks every local part's background job once; recheck after confirmation, reuse
  that fresh plan at execution, retaining local/remote stop-time liveness checks.
- `showChoiceDialog` updates the sessions checkbox's stop wording/danger from remembered and toggled values. Empty
  folders without disableable schedules skip it and retain stays-enabled reasons in Undo. Stale Undo says nothing was
  undone because the folder was archived/restored again, without retry advice.
- `renderProjects` nests worktrees only under a listed same-alias repository. Node `require()` and the renderer classic
  script share `public/worktree-nesting.js`/its regex; other worktrees stay top-level.
- A hidden repository's separate worktree groups get `hiddenRepository` and are not rendered; pending worktree groups
  use `isHiddenRepositoryWorktree` too. `isProjectHidden` matches exact paths plus worktree-entry descendants/source
  membership, so repository hiding still needs the parent check. Pending reinjection applies the repository rule only to
  worktree paths.
- During initial scan, an uncached folder may show empty under a decoded path that does not match its archive entry,
  then hide after indexing. Do not substitute folder-key matching: remote and merged-folder identities differ.

## If you change this, also check

- `archived-projects.test.js` — covers the archived-folder rule, the snapshot sources, the worktree step, the archive
  plan and the re-enable offers
- `dom-project-archive-folder.test.js` — covers the **Archive folder** flow and the alias-aware worktree nesting
- `dom-choice-dialog.test.js` — covers `showChoiceDialog`
- `archive-project-wiring.test.js` — covers the `main.js`, `preload.js` and `dialogs.js` wiring of archived folders
- `archive-project-assembly.test.js` — covers `archiveProjectFolders`, `reenableOfferedSchedules` and
  `dismissReenableOffer` with their effects injected
- `app-pending-hidden-repository.test.js` — covers the pending-session group of a hidden repository's worktree
- `remote-hosts.test.js` — covers folder-key parsing, alias validation and the `isSafeRelPath` guard
- `remote-mirror.test.js` — covers the inventory diff, the no-op second pull, deletions, and both failure modes, against
  a fake transport
- `remote-transport.test.js` — injected `spawn`: ssh/scp argv, inventory parsing, timeout kill, `dispose()`, exact
  `LIST_COMMAND` (`.key` exclusion, issue #211, single SSH call), `splitListOutput()`, `parseSessions()`, and `listFiles()` marking
  live `descriptorOnly` against the same inventory while dropping `ALIVE:0`.
- `remote-transport-shell.test.js` — real `sh -c`/`LIST_COMMAND`: missing `.claude/projects` or failed `find` exits
  nonzero; missing `.claude/sessions` exits 0 with marker. Exclude `.key`, directories and symlink descriptors; count
  ALIVE markers independently of PID liveness. (F9) Verify PID-directory existence using an injected `/proc/$pid` path on all
  hosts and the runner PID in real `/proc` on Linux.
- `remote-index.test.js` — no-host/no-timer/no-SSH, `MIN_REFRESH_MS` (60,000), per-host isolation/pruning and retained
  `getRemoteSessions()` after `sync()` throws (issue #278). `getPlaceholderSessions()`/`getAllPlaceholderSessions()` add placeholders
  until indexed; cover `findSessionAlias()`.
- `remote-indexing-e2e.test.js` — covers the `<alias>::` prefix reaching session rows, the search entries, the metrics
  and the sidebar
- `merge-placeholder-sessions.test.js` — covers `main.js`'s `mergePlaceholderSessions()`: appending to an existing
  project group, creating a new one, and never duplicating a session id a real row already won (issue #278)
- `dom-sidebar-remote-session.test.js` — covers the remote badge and the read-only click routing
- `dom-sidebar-remote-placeholder.test.js` — covers the placeholder row: renders `.is-alive`, a stop control and
  status/age, has no transcript affordance, and an attachable placeholder opens a terminal rather than the transcript (issue #278)
  viewer
- `derive-project-path.test.js` — covers the worktree-collapse + cwd extraction paths
- `read-session-file.test.js` — covers header parsing
- `read-session-file-slash-command.test.js` — covers the `/clear` bookkeeping transcript and slash-command titles
- `db-purge-command-summaries.test.js` — covers migration v9's surgical purge
- `main-ctx-db-wiring.test.js` — covers the `ctx.db` allow-list ⊇ session-cache.js usage invariant above
- `read-session-file-bridge-session.test.js` — covers `bridgeSessionId`/cutoff extraction and `mergeBridgeGroups()`'s
  grouping/re-derivation/re-parenting rules
- `bridge-divergent-history.test.js` — covers divergent UUID/legacy histories across full, incremental and worker
  indexing.
- `bridge-history-refresh.test.js` — covers three-member continuation ownership, header-only synchronous flushes,
  one-time repaired-folder worker indexing, incremental recovery after write failure, remote repair pruning, running-row
  retention, promotion/deletion, lazy mixed UUID payload exclusion, complete-UUID signature re-reads and the dormant
  remote repair race.
- `db-bridge-uuid-repair.test.js` — covers one-time UUID invalidation of cache/metrics/FTS/folder gates, preservation of
  user state and subagents, persisted repaired-folder keys, no-op reopen, rollback and retry in separate top-level tests
  with independent timeouts.
- `db-bridge-session-migration.test.js` — covers the schema-reconciliation path that adds
  `bridgeSessionId`/`mergedIntoSessionId`, forces a re-index, and `getTotalCounts()`'s exclusion
- `session-cache-bridge-dedup.test.js` — covers the compaction-mirror union merge through `refreshFolder()`,
  `readFolderFromFilesystem()` and `buildProjectsFromCache()`'s rollup, using the real fixture's shape
- `db-session-metrics.test.js` — covers the `getTotalCounts` pure-JS mirror's `mergedIntoSessionId` exclusion (kept in
  sync with the real SQL by the SQL-level test above)
- IPC consumers of cached payloads: `get-projects`, `get-active-sessions`, `search`, `get-stats-from-db`,
  `list-subagents`, `read-session-jsonl`
- Renderer: `public/sidebar.js` (consumes `buildProjectsFromCache` output), `public/stats-view.js` (consumes
  `get-stats-from-db`, built from `getDailyMetrics` and the other `session_metrics` queries)
- If you add a new `session_cache` column, add its `ALTER TABLE` repair and add it to `cacheUpsert`'s explicit column
  list (and its `ON CONFLICT` update) in `session-index-store.js`. Reads such as `getCachedByFolder` are `SELECT *`, so
  they return it without change, but the renderer needs to know about it.

## Schema reference

Only the writer creates and migrates this schema in `session-index-store.js`.

```
session_cache(sessionId PK, folder, projectPath, summary, firstPrompt,
              created, modified, messageCount, slug, aiTitle,
              parentSessionId, agentId, subagentType, description,
              fileMtime, bridgeSessionId, mergedIntoSessionId, entrypoint,
              scheduleSlug, continuationIndex, runtime DEFAULT 'claude',
              sessionFile, customTitle, workflowRunId, messageCountIndex,
              fileSize, fullReadStamp)
session_name_derivation(sessionId PK, witness)   -- deleted with its session_cache row
session_meta(sessionId PK, name, starred, archived)
session_meta_fields(sessionId, field, revision, source, transcriptTitle, updatedAt;
                    PK (sessionId, field))
session_metrics(sessionId, date, model, messageCount, toolCallCount,
                inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens;
                PK (sessionId, date, model))
cache_meta(folder PK, projectPath, indexMtimeMs, fullIndexVersion,
           fullIndexConfig, fullIndexPending, readFailures)
search_content(rowid PK, title, body)
search_fts USING fts5(title, body, content='search_content', tokenize='trigram case_sensitive 0')
search_map(rowid PK, id, type, folder)   -- backref for FTS delete
settings(key PK, value JSON)
session_requests(stemKey PK, suppliedHash, rawHash, family, actualStem,
                 resultBytes, createdAt, completedAt, revision)
session_request_commands(domainId, actionToken, command, argsHash, rawHash,
                         outcomeJson, revision, createdAt; PK (domainId, actionToken))
project_delete_fences(projectKey PK, epoch, operationId, blocked)
project_delete_operations(operationId PK, projectKey, expectedEpoch, ownedEpoch,
                          manifestHash, membershipDigest, writerMembershipDigest,
                          optionsJson, state, phase, startRevision, lastRevision,
                          nextUnit, totalUnits, sealed, errorJson, createdAt, finishedAt)
project_delete_units(operationId, ordinal, category, targetJson, status,
                     resultJson; PK (operationId, ordinal))   -- cascade on operation delete
```

## Continuation rows (#564)

Cached continuation proof groups linear parts for sidebar display and shared operations.

- `continuationRollup(rows)` reads cached local top-level rows and maps rolled representatives to chain roots. Build it
  once after bridge grouping, before SDK hiding; add representatives/mirrors as root children so counts, own-part dates,
  search, subagents and Parts share merged-row paths.
- Rolled heads use `lastConversationAt` (counted-message time, falling back to `modified`), not newest metadata
  modification; see "Row head: last conversation time (#1282)".
- `conversationGroups` uses the same rollup for metadata; its default serves main's `conversationMemberIds` for
  Delete/Archive/Pin/Rename. Indexed and cached-identity proofs extend the same current member set with canonical
  project/folder/host checks.
- Prefilter serialized indexes: no nonempty IDs means no ID map/graph; parse canonical `"ids":[]` only if an interior
  node needs its proof.
- Edges need `format: 3`, complete, resolved indexes matching row `fileMtime`.
- Ignore a target sharing the source's non-null `bridgeSessionId`, even for branch counting. Lift mirror edges to their
  representative and ignore intra-representative edges.
- A sole dangling target ends a chain. Dangling siblings remain branches unless `isInitialScanComplete()` is explicitly
  true; then ignore them only beside exactly one present successor after mirror lifting, with every interior part still
  proven. Two present successors or multiple dangling-only targets stay branches.
- `initial_scan_complete` is persisted, not per-launch absence proof. Present means local, non-subagent cache row with
  project path; a not-yet-indexed successor can temporarily group a branch. Click-time disk/descriptor resolution still
  offers a chooser rather than trusting that grouping.
- Walk roots without incoming edges, one successor/one predecessor per next node, same folder/project and at most 32
  hops (inline limit). Keep branches/convergence separate.
- Every interior part, mirrors included, needs a proven index. A final node may be null/stale or name one missing
  target, provided no unproven raw target points into the chain.
- Cycles have no root; rho shapes fail single-predecessor, without a redundant cycle guard. Unproven indexes block
  chains containing raw targets or their mirrors; recover IDs conservatively even from malformed JSON.
- Remote/cross-project rows stay separate; `/clear` alone creates no link. Changed proven multi-ID membership changes
  `sidebarContinuation` and requests structural `projects-changed`; sorting IDs makes reorder-only changes inert.
- Rollup adds no transcript read, stat or DB write. `scripts/bench-continuation-rows-564.cjs [baseline-ref]
  [output-file]` compares 20 warm medians over 5,000 rows, including no-edge, under Node 22; default baseline is printed
  `git merge-base HEAD origin/main`. Keep the 10 ms added-cost budget; both archive views can run it twice. This
  measures builds, not first paint or #674.
- Click checks every part's liveness and opens the head. Restore resolves the saved part with complete row members/head
  via `rowHeadSession(row, savedId)`; same-row/same-bridge candidates are not branches. Without external candidates,
  open the head and rewrite the saved working-set ID; otherwise retain continuation/indexing rules.
- Several saved parts reuse one tab; final opening checks every member. Open-time index rescans persist without Projects
  notification, so membership changes wait for reload. `mergedRowSnapshot` takes busy/turn state from the head, ORs
  attention/agentsBusy/backgroundWork and retains alive liveness from any member; an older busy part alone does not
  animate the row. General totals still count rolled parts; later branches can split rows again.
- Remembered choices (#567) use the representative, not latest head. Restore/reload load records first, revalidate candidate
  sets, and open the choice's current row head with all members. Proven linear continuation updates the record; new
  candidates/vanished choice need manual choice; no external candidate removes stale choice. See
  [cli-session-state.md](cli-session-state.md) for record/write-failure rules.
- The representative menu shows **Choose part to open…** while its choice is in the renderer map. Delete clears each
  confirmed top-level part's choice, not subagents; settings failure warns without interrupting cache/search cleanup.
- After population, sweep choices absent from cached top-level IDs only when `isInitialScanComplete()`; incomplete scans
  preserve all records. Restrict cleanup to `continuationChoice:` settings.
- Tests: `test/continuation-rows-564.test.js` (graph/bounds), `test/continuation-rows-build-564.test.js` (build,
  metadata, Delete membership, notification), `test/continuation-choice-menu.test.js`,
  `test/continuation-choice-sweep.test.js`, plus bg, search, subagent, resume, merged-row and Delete suites.

## Continuation index (#518B)

Continuation indexes provide bounded, race-checked discovery and conservative click/restore resolution.

- A chunk-scanned unparsable tail stays unresolved until ordinary-record evidence exists: a first key other than `type`,
  a `parentUuid`/`message` key, or a complete leading type other than `continued-in`. A cut before such evidence cannot
  prove absence. Completion recomputes transient uncertainty; sealed malformed continuation records stay invalid.
- `prepareContinuationRefresh` selects changed cached local parent rows with format/version 3 and known links before
  synchronous refresh; never remote rows, subagents or unknown links. Unchanged linked legacy rows without
  stamp/head/snapshot skip by `fileMtime`; missing stamp alone does not select them, the next mtime change upgrades the
  cursor.
- Preparation uses yielded chunks bounded by `CONTINUATION_BYTE_BUDGET` (1 MiB), exact BigInt stamps, persisted
  identity/head and parser tail witnesses, with no total file cap or graph traversal. Its budget is separate from the
  shared synchronous refresh budget.
- Consume prepared proof before unchanged/budget decisions only if prior serialized index and final stat match. A
  changed known linked row without verified EOF defers its entire row/effects; publish observed partial/malformed parser
  tails and new branches. Never attach old proof to fresh `fileMtime`.
- Successful and null-header paths register the original stamp in `linkedVersions` before collecting effects; no
  database write precedes the final stamp check. Exclude raced rows from upserts, names, metrics, search, deletions,
  touches and size adoption; retain retry scope and zero folder watermark. Check again after later-file/bridge reads,
  not just after the header.
- Issue #879: do not add a redundant stat immediately after the display-header read: `linkedVersions` and the final pre-write check
  cover header and later-file races.
- Keep header-race and later-file-race row assertions; the later-file race triggers on reading OTHER after OLD,
  independently of stat count.
- D2 tests in `test/continuation-refresh-writer-718.test.js` gate the first preparation yield: no progress/result may
  escape; release checks completed indexes and both views. Their `timeout: 120000` bounds CI without a runner deadline.
  Injected post-yield ENOENT warns, returns null preparation, completes reconciliation/reply and admits the next
  request.
- Keep the two-attempt refresh loop bounded; refresh accounts/deletes the missing file without an unresolved promise.
  D2's VM fixture uses unwrapped production modules with real filenames/isolated globals, no SQLite or Node-22-only API.
- Cache-owned `deferredContinuationFiles` unions into targeted preparation/raw refresh, even OTHER-only requests. Writer
  computations retain deferrals immediately but remove accounted paths only after effects ACK; stale/rejected attempts
  retain scope and recompute. Standalone raw calls apply the collector only on successful return.
- Allow one preparation retry per request; the second race logs `continuation-refresh-raced` and preserves the committed
  row. Outstanding deferrals set `setFolderMeta`'s watermark to 0 while retaining `projectPath`; restart then retries at
  the next admitted watcher/get-projects reconciliation, with no proactive continuation timer.
- Main's inline `5000` ms reconcile admission interval duplicates `RECONCILE_THROTTLE_MS`; keep both aligned and
  revisable.
- Projects awaits `reconcileCacheFromFilesystemAsync` preparation/retries before progress and both views in its readonly
  snapshot/overlay; synchronous reconciliation remains available. Async errors retain request ID. Client allows one
  active/coalesced pending request and terminates timed-out workers; effects still pass relay revision, `liveVersion`
  and writer admission checks.
- `session_cache.continuationIndex` is nullable JSON: `format:3`, `ids`, `bytes`, `complete`, `mtime`, `unresolved`,
  hexadecimal `head` (up to 64 bytes), and `stamp` with decimal-string BigInt `dev`, `ino`, `birthtimeNs`, `mtimeNs`,
  `size`. Column repair preserves old rows; missing/old formats rebuild lazily, including format-2 false unresolved
  mentions.
- Full transcript/worker scans collect continuation links during existing parsing, without a separate link scan.
- Header refresh skips subagent continuation indexes. Changed parents share `CONTINUATION_BYTE_BUDGET` (1 MiB); display
  reads separately use `MAX_BYTES` (256 KiB head + 256 KiB tail plus alignment byte) and `MAX_LINES` (500 head lines).
  Subagents also refresh incremental message counts/refs and may require full reads; they do not receive only display
  reads.
- Unchanged files retain indexes without upsert despite restart, worker population or snapshot eviction. After budget
  exhaustion, a changed index without known links may clear; known linked rows instead defer until coherent observation.
- Identity uses BigInt dev/ino/birthtime and nanosecond mtime (NTFS rationale: [session-state.md](session-state.md),
  #648). Module snapshots cap at the inline 128 entries; DB/IPC stamps use strings. Full reads attach indexes only after
  equal before/after stamps, otherwise null; refresh/resolve also certify stamps.
- Use `continuationMtime(stat)` for both cursor comparison and writing: `new Date(Number((stat.mtimeNs + 500000n) /
  1000000n)).toISOString()`. Never round nanoseconds through Number first or use Number-stat dates for cursor reuse;
  sub-half-ms values can disagree.
- Full-read index `mtime` and row `fileMtime` must agree before the first refresh and after `init()`, preserving
  complete multi-chunk indexes/merged rows. Canonically rounded legacy ISO cursors reuse; differently rounded ones
  restart once.
- Claude full/subagent and both display-header `fileMtime` paths use BigInt-derived `continuationMtime()`; Codex
  `readSessionFile` uses its own stat mtime. Subagent full reads retain the pre-read stat, so a same-size later rewrite
  stays stale (#913); subagent/header size and half-up display Dates reuse that stat without another Number stat.
- Subagent/header `modified` equals `fileMtime` when no message timestamp exists. Custom-title backfill compares
  header/cached `fileMtime`, never display `modified`; display-header and SDK-entrypoint reads retain their own budgets.
- Without an in-memory snapshot (restart, Projects worker, eviction), reuse exact persisted stamps; otherwise resume
  only same-identity growth (equal dev/ino/birthtime, smaller saved size), saved head prefix and valid cursor tail.
  Equal-size mtime changes or other changes restart; grown indexes without head rescan once.
- `resolveSessionContinuations` trusts a complete format-3 index only at observed EOF with matching persisted stamp or
  an exact-serialized-index in-memory identity/size/nanosecond-mtime snapshot. A cold exact stamp reads zero transcript
  bytes; legacy no-stamp indexes rescan/persist once because size/ISO time cannot rule out replacement.
- Stale/incomplete/legacy resolution scans use `CONTINUATION_BYTE_BUDGET` chunks, `setImmediate` yields and no total
  cap, checking identity/stamps before/after each scan and yield. Identity/non-growth changes yield no proof. A
  nonadvancing cursor needing another chunk drops the snapshot and returns null: preparation defers, resolution stays
  unresolved until another lookup.
- Same-identity growth continues even after a previously final chunk, reusing only matching head/tail; equal-size
  changes restart next lookup. Tests may inject smaller `chunkBytes`. Persist with `setCachedContinuationIndex`,
  updating only that column, never upserting a stale row over concurrent display changes.
- `test/session-continuations-mtime-891.test.js` injects Number/BigInt disagreement in disposable multi-chunk files,
  covers legacy ISO cursors, prepare/resolve, bounded stalled-read deferral/recovery and full-read→refresh on both sides
  of `init()`, preserving merged rows. Keep scanner iteration guards: the cause of the earlier D2 CI
  timeout is not established; a plausible one is the #891 scan loop, where `index.mtime` and `stat.mtime` rounding
  differently never reuse the cursor.
- Local-background sidebar proof compares persisted ISO mtime, ignoring additive stamps: DB rows have no current stat.
  Never add a synchronous stat per parent to graph builds; refresh/resolve validate stamps where stats already exist.
- For uncached targets, lazily share one asynchronous recursive filename inventory of the source's projects root/host
  mirror; read no bodies and never index on demand. A case-insensitive filename match waits for indexing; directory
  failures or symlinks keep absence unknown. Remote targets never query local CLI descriptors.
- Before disk inventory, a local active non-exited conversation terminal counts via `realSessionId` or temporary map
  key; plain/remote/exited terminals do not. IPC injects `liveElsewhereChecked`: a live descriptor is a terminal
  candidate before any transcript; only explicit `{ known:true, live:null }` permits absence checking, while
  unknown/unreadable/omitted `live` remains unresolved.
- Only absence from cache, liveness and inventory proves missing. Drop missing children beside existing successors; if
  all children are missing, retain a present non-root parent as candidate and unresolved, reporting `missingAt` only
  without other uncertainty. An all-missing root similarly reports `missing:true`; cached unreadable/missing files
  remain unresolved.
- Open the queried row's head with the proven-missing notice only if all `missingAt` parents belong to that row and no
  external candidate remains. Parents in another row still require a click chooser and hold restore.
- Full/chunk cursors carry `version:3`, `size`, `sealedIds`, bounded base64 `pending`, hexadecimal head (first ≤64
  bytes) and tail (last ≤64 indexed bytes). Verify tail before growth reuse; mismatch/shrink/same-size mtime change
  restarts. Witnesses cannot prove arbitrary prefix preservation. Full-read cursors let the next append read only added
  bytes plus bounded witnesses.
- Valid unterminated records remain tentative until newline; reprocess buffered partial tails on append and recompute
  tail errors. Both indexers ignore records over their inline 1 MiB continuation-line cap; chunk `skipLine` persists
  through newline, including across appends. Malformed sealed records hold resolution only on
  `"type"\s*:\s*"continued-in"`, not unrelated mentions; invalid continuation targets stay unresolved.
- External CLI assumption (UNVERIFIABLE): continuation records are small bookkeeping records fitting that 1 MiB cap.
- Enrich only nonempty candidate sets from cached conversation groups/metadata. On enrichment failure, warn once per
  lookup and retain candidates with null titles/no counts, preserving traversal uncertainty and `waitingForIndex`.
- IPC sends candidate IDs/activity times, bounded display titles/message counts and graph flags (`unresolved`,
  `continued`, `waitingForIndex`, `missing`, `missingAt`); no transcript body crosses this port.
- Disk-present uncached targets return unresolved `waitingForIndex`; automatic restore shows a waiting notice.
  `markRestoreIndexingDone` reloads Projects and retries held entries even after planner settlement; completion during
  an in-flight lookup triggers the same retry on return. Passes starting after completion do not schedule another retry.
- Invalidate startup lookup promises before retry, persist resolved ID/active state and consume each retry once. Failed
  reload leaves retries available for the next completion event. Manual opening sets `continuationRetryCancelled`;
  remembered automatic opening does not.
- `sessionOpenedOutsideRestore` remains separate: any opening outside working-set restore cancels its planner, including
  remembered automatic reload opening. Still-ambiguous entries keep the sidebar-choice notice; still-unindexed entries
  name that state and offer manual sidebar retry.

## Exact project metadata effects (#474 A4b3)

Delete only independently owned project data while preserving the selected metadata policy.

- The active `src/main/projects/project-delete-writer.js` backend validates exact host/path ownership before building
  effects.
- Retained verified parts/subagents are archived with app names, stars and name provenance intact; selected discard
  erases both `session_meta` and `session_meta_fields`.
- Historical metadata requires independent persisted links and never creates cache rows. Retained transcripts can
  reindex with metadata intact once the producer fence permits it.
- Both choices invalidate only selected cache/metrics/session-search rows, continuation choices and temporary search
  staging (so an older unfinished publication cannot recreate those IDs); other staged IDs and memory/work-file FTS survive.
- Remove folder markers only for exclusive ownership, never through a broad folder cascade. Request-journal tables
  remain outside this engine.
- Computed effects retain the writer-revision guard; raw cache/search/metadata producers also carry project-epoch
  fences. See [project-delete.md](project-delete.md) for settings refusal, finalization and evidence boundaries.

## Accepted projection provenance (#719)

Carry accepted sidebar membership evidence separately from session rows.

- `getProjectsProjection()` returns `{ facts, removedInputs }` for the latest direct cache build. The worker combines
  both builds into `projection: { buildId, facts, removedInputs }`; `facts` maps opaque `scope|root` keys to deciding
  inputs shared by `defaultProjects` and `allProjects`. Session rows carry no `projectionFacts` (#742); direct/worker
  session payloads are equivalent.
- Collect facts after background merging for every observed top-level conversation, including foreground rows (so later background transitions,
  splits and disappearances remain visible), resolving
  representatives to canonical roots by case-insensitive cache lookup. Subagents/plain terminals contribute neither
  facts nor exclusion inputs.
- Use `indexProjectionFacts` for each proof's complete member set by scope/member ID in main and renderer. Main derives
  exclusions without mutating the worker envelope; accepted renderer replies replace the index, roster-only events reuse
  it, and obsolete replies cannot replace it. Never reattach facts to rows.
- `replyBytes.both` includes the shared projection envelope; boolean replies retain their array contract and their byte
  counts cover that array. Diagnostic records are validated/compacted without truncating comparison facts.
- Cloneable provenance carries current archived/hidden-project/sdk-only exclusions through main. Renderer diagnostics
  compare complete `allProjects` membership and default visibility: an archived row still in `allProjects` loses
  visibility, not membership; proof reasons distinguish `identity-lost` and `proof-invalid`.
- Logging-only build/roster revisions and task timestamps stay out of `liveVersion`. Post-ACK checks use the committed
  writer revision; progress advances only the DB baseline, never changed live inputs.

## Atomic rename retries on Windows (#900)

Bound synchronous retry of transient Windows rename failures at publication sites.

- `src/main/shared/atomic-write.js` exports synchronous
  `renameWithRetry(src, dest, { attempts, delays, sleep, rename })`: retry only `EPERM`, `EACCES`, `EBUSY` on win32;
  other errors/platforms throw immediately.
- Default `attempts = 5` and `DEFAULT_DELAYS = [10, 30, 100, 300]` total 440 ms via `Atomics.wait`/`SharedArrayBuffer`.
  Accept 1–5 attempts and finite nonnegative delays totalling less than 500 ms; injected `sleep`/`rename` support
  deterministic tests. This bounds requested sleep, not filesystem/scheduling time.
- Callers include project-remap JSONLs, remote-mirror manifests, remote-transport scp/range/tail placement,
  schedule-runner enabled-state writes (including injected rename), schedule history/import commands, trigger action
  markers and request result/conflict publication.
- Manifest temps are unique PID/UUID siblings. Final failures stay caller-owned: remap/manifest remove temps and throw;
  scp/range remove `.part`, warn and report failure; schedule enabled-state writes remove temps and return
  `{ ok: false }`.
- Trigger result rename failure leaves its temp and retains the input, logging publication failure. Result bytes are
  journaled before publication; cleanup follows successful publication, so recovery can republish without replaying the
  action.
- The one-shot legacy DB relocation in `session-index-store.js` does not use this helper.
- `test/atomic-write-windows.test.js` holds a disposable destination in its own PowerShell child with `FileShare.None`;
  the first failed rename requests release after a 5 ms child delay, and retries must replace the file.
- Cleanup releases/terminates only that child by PID. Linux/macOS skip the lock test; `test/atomic-write.test.js` uses
  VM platform injection for immediate-rethrow policy. The lock test proves a scenario, not its frequency.

## Project deletion writer boundary (A4b4)

Fence producer effects and publish exact invalidations only after committed deletion.

- `completeProjectDeletion` invalidates only manifest-owned cache/metrics/session-search/staging/continuation choices.
  Retained metadata is archived with names/pins; discard erases metadata/provenance. This writer operation leaves
  physical files and memory/work-file search intact.
- Hide/offer/archive/registration/restore changes occur only with the last sealed committed receipt; interleaved writes
  seal a visible partial prefix.
- Worker-received project-epoch bindings follow raw cache/search/metadata messages through every chunk and staged-search
  finalization. Fresh reindexing is allowed after sealed partial or explicit re-add after commit; computed effects
  retain `WRITER_STALE` precedence.
- ACK or positively reconciled committed status gives exact invalidations to the facade observer, wired to background
  transcript invalidation in main. Renderer committed deletion clears affected Touched view data and pending saves use
  the boundary below. See [project-delete.md](project-delete.md) for ownership, recovery and budgets.

### Project-list reads after deletion (#1103C)

Keep cached lists readable across deletion while refusing stale producer effects.

- The reservation is temporary; the durable producer fence stays blocked after commit until explicit re-add. The query
  worker snapshots fences, rows and settings in one transaction.
- The canonical host-scoped write predicate skips fenced Claude project folders before preparation/refresh and
  suppresses their empty-folder metadata writes. Reuse verified folder metadata or bounded cwd derivation; while blocked
  fences exist, unresolved Claude folders also skip reconciliation. Unrelated resolved folders still reconcile.
- Accepted completed reconciliation advances `projectsReconciledAt`; ordinary admission uses main's inline 5000 ms
  interval (`projectsReconciledAt`); the worker reconciles with `throttle: false`, so `RECONCILE_THROTTLE_MS = 5000` in
  `session-cache.js` is a separate guard.
  Explicit re-add admits fresh producers.
- `PROJECT_EPOCH_STALE`/`DELETION_OWNERSHIP` discards the build for a fresh read-only snapshot. Progress failure latches
  staleness until final reply and stops speculative chunks. Fallback performs no reconciliation/effects, including
  folder markers created during view construction, preserving the retry budget, caller deadline and reconciliation hard
  deadline; already committed snapshots need one build.
- Pending reconcile requests keep their own writable dispatch instead of inheriting `readOnly`. Effect-free replies
  tolerate DB-only drift before/after apply; live-input changes still require retry.
- Later independent requests can bind reopened epochs. Never rebind/replay old effects or weaken per-unit fences; cached
  unrelated projects stay readable, but fallback does not finish interrupted reconciliation. Watchers/later requests
  keep their indexing paths.
- Deletion-hidden identities are canonical and host-scoped, filtered only while the same snapshot's durable fence is
  blocked. Re-add clears that fence despite stale hide spelling; preserve Windows case/separator/8.3 equivalence and
  legacy non-deletion hide semantics.
- `test/get-projects-after-delete.test.js` composes shipped handler, query/cache/client, deletion main/service and
  writer with real SQLite and unwrapped filename-bearing VMs: boolean/paired one-build reads, reconcile on both sides,
  acceptance timestamp, fresh client, both publication stages, interleaved deletion and original-path reopen. Exercise
  long/short Windows TMP; no Electron/live UI proof.

## Project deletion renderer boundary (#474 A4d)

Share deletion preview/commit handling between sidebar and Settings without resurrecting saved state.

- Sidebar and Settings share a full-preview token controller. Committed ACKs remove exact tabs and pending/dormant
  restore entries; tombstones filter saves/late restores by session ID and path using the deletion target's host,
  matching writer finalization.
- Saved restore entries have no host field, including remote entries. Tombstones are grouped by deleted project identity
  and clear only when it reappears in a newer accepted `cachedAllProjects` refresh.
- Working-set, sidebar-width and Settings saves share `_persistChain` and writer-side `mergeGlobal` of current keys.
  `saveGlobalSettings` checks `projectDeletionWriteEpoch` before submission; working-set construction checks the write
  block and filters tombstones. These are patch writes, not renderer read-modify-write snapshots.
- Busy controls are separate from writes: hold writes during execute/state requests through reply application, releasing
  on unknown/partial outcomes or refresh failure while retaining operation controls. Drain earlier submissions before
  planning and again before execution.
- Deferred settings merge latest patch values; working-set retry reads latest tabs/restore slots. Release submits each
  once through the serial chain. Final flush retains `final` and logs its deferral, including an unanswered request at
  exit.
- Unknown outcomes reconcile without replay. Historical committed receipts refresh without closing re-added sessions.
- Execute/state ports use backend-bounded replies; `EXECUTION_PENDING` additionally triggers renderer-bounded read-only
  state follow-up, retaining the operation ID on failed/incomplete reads. In `public/setting-defaults.js`,
  `PROJECT_DELETE_FOLLOWUP_TIMEOUT_MS` is 325000 = 3 × `PROJECT_DELETE_PREVIEW_TIMEOUT_MS` (20000) + 2 × 10000 + 60000 +
  60000 + 70000 + 10000 + 3 × 10000 + 15000. Selected worktrees add `PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS`
  (15000) + count × (2 × 15000 + `DIRECTORY_SCAN_MS` (5000) + `PROJECT_DELETE_WORKTREE_REMOVE_TIMEOUT_MS` (120000));
  none add zero. Preview uses `PROJECT_DELETE_DIALOG_TIMEOUT_MS = PROJECT_DELETE_PREVIEW_TIMEOUT_MS + 1000` (21000).
- A stateless ordinary reply clears that operation/busy state; `NOT_READY` retains announced operation recovery and
  globally marks deletion unavailable. In automatic follow-up, missing state/`NOT_READY` retains the accepted operation
  and offers Check deletion state. See [project-delete.md](project-delete.md).
- Settings fixtures must load shipped `saveGlobalSettings`/`_persistChain` from `app.js`, the deletion busy painter/key
  helpers/state from `sidebar.js`, and provide `cachedAllProjects`. Startup extraction fixtures provide preload
  `onProjectDeleteRecovery`; never duplicate these implementations.
- Global saves preserve unrelated current keys. Settings explicitly calls
  `saveGlobalSettings(settings, { remove: ['chrome'] })`; generic `browserMode` patches do not infer deletion of
  `chrome`. Preserve explicit removals through deferral/replay.

## Repository grouping for harness worktrees (#1137)

Group local harness worktrees under their repository while retaining source ownership and launch cwd.

- One `WORKTREE_DIRS` list supplies collapse, moved-transcript gating and stored-metadata suffixes: `.worktrees`,
  `.claude-worktrees`, `.claude/worktrees`, `.work-files/worktrees`.
- Collapse accepts both separators and one optional trailing separator, exactly one worktree name per layout, and
  retains the outermost existing ancestor even across missing intermediates. The worktree need not exist.
  Layout/gate/suffix matching is case-insensitive only on win32; this is a layout heuristic, not Git registration.
- Local reconciliation refreshes paths still collapsing to parents despite unchanged index mtime; `refreshFolder`
  re-derives from verified transcripts. A changed truthy prior project path widens targeted refresh to the whole folder;
  migrated metadata is reused. Remote reuse policy is unchanged.
- Grouping does not rewrite transcripts/recorded cwd. `resolveSessionRealCwd` supplies verified worktree cwd for Claude
  resume/fork and Changes; Touched keeps transcript-based cwd resolution.
- Project Delete already offers individually selected linked worktrees. Renderer worktree labels/icons retain the
  separate `.claude/worktrees` nesting rule; grouping does not generalize that UI rule.
- Codex caches raw cwd; `groupingPaths` separately collapses local grouping identity. Renderer `projectPath` is the
  group and `cwd` is raw cached cwd, so resume defaults use repository sandbox/approval settings. Main uses raw Codex or
  verified Claude cwd for resume/fork.
- Refuse a deleted launch cwd rather than launch in its group. Call it a worktree only for a supported worktree layout
  differing from the requested project; otherwise name the project directory.
- Archive/hide/delete keep original keys. W entries affect only W-sourced sessions, never R's own sessions or R as a
  whole (D1/D3). Legacy `.worktrees`, `.claude-worktrees`, `.claude/worktrees` entries apply only to Codex inside R;
  Claude already grouped in existing R (D4).
- If R is missing, Claude remains grouped at W and exact W hide/delete still matches, even with session evidence.
  `.work-files/worktrees` entries apply to both runtimes. Codex evidence is raw cwd; Claude uses `sourceFolder` or
  recorded cwd, never its already-collapsed cached `projectPath`/projected `cwd`.
- Folder evidence accepts exact encoded W or nested supported layouts, never a sibling merely starting with W. Encoding
  is lossy: arbitrary descendants require recorded cwd, never a guessed decode.
- Compatibility is evaluated at match time without migration markers, moved keys or expanded known-ID sets (D2). R
  considers regrouped sessions known when `modified` (fallback `created`) ≤ `archivedAt`, or undated on every listing.
  Newer unknown sessions retire the archive; archiving R covers worktrees and new worktree sessions reopen R (D5).
- W archives filter only W sessions in R. Hides/delete tombstones apply with Show archived, preserving hosts/remote
  identity. Main/renderer share exact matching without normalizing stored W to R; separate legacy worktree groups keep
  hidden-repository markers.
- Writer retirement keeps original R/W keys and leases both identities; either exact entry can unarchive. Offers retain
  original keys, collect on visible R, and re-enable/dismiss under each original lease/root. Skipped retirement filters
  only its source sessions. `test/archive-worktree-compat.test.js` exercises writer/production-worker operations.
- Schedule unarchive normalizes registry candidates/target once, then passes identity normalization to the hidden-parent
  check. Never case-fold them again using the host platform: injected Linux/macOS comparisons remain case-sensitive on
  Windows.
- Restore/persistence prefer indexed project identity over saved W. Unindexed continuations retain the saved path, not
  the previous row's identity. Failed background restores retain saved slot/position; persistence works without a
  session map.
- Hidden evidence reads only runtime/source folder/raw Codex cwd, constructing none for an empty hidden list;
  descriptor-only background rows supply raw cwd. Main diagnostics classify W removals as `hidden-project`; remote root
  archives retain raw `host::` matching/retirement keys.
- A null folder metadata path must not widen targeted refresh: retain the truthy-path guard.
- `test/harness-worktree-grouping.test.js` uses disposable transcripts/SQLite conversation-store, old exact metadata
  with current mtimes, full/targeted refresh and reconciliation through sidebar payload, and byte-identical transcripts.
  Mixed Claude/Codex existing/deleted worktrees and nested migration verify zero later transcript opens.
  Filename-bearing VMs load shipped resume/fork cwd selection; `test/open-terminal-attach.test.js` loads the IPC handler
  with stub PTY for cwd/refusal/pending-launch ownership, without Electron or PTY launch.

## Harness folders (#821)

Route prefixed CLI folders through their adapter and isolate scan fixtures from developer history.

- Scan tests must call `test/fixtures/isolated-codex-home.cjs` (#1150) before scanning, with `node:test` for file scope
  or the test context for fixture scope. It creates empty temporary `CODEX_HOME`, restores the exact prior value/absence
  and removes the directory at teardown.
- Populate returned `home` for Codex cases; synchronous callbacks may use returned `restore` in `finally`. Repeated
  calls per context work: a module stack defers released outer homes until inner release, preserving LIFO across
  FIFO/nested hooks; repeat restore is inert.
- `warm-start-1144` and `continuation-718` fixtures install isolation for callers. Synchronous `warm-start-1152.scan()`
  installs it with `finally` teardown, reusing an active disposable fixture home so prepared rollouts remain visible.
- The guard checks every scan-bearing script-fixture function, including assignment arrows/object methods, and rejects
  scan tokens outside functions unless isolation is installed at top level.
- Never reuse schedule-specific `isolated-home` for scans: it inspects Claude projects in the original home.
- `test/isolated-codex-home.test.js` guards direct scans, sync/async reconciliation and projects-query/worker callers.
  Its bounded AST call graph requires file isolation or isolation reached from each scan callback, including
  local/shared fixtures; unused imports/constants do not count. It is not control-flow/alias analysis;
  mock/source/pure/guarded-child exemptions require reasons.
- Real hooks in `test/isolated-codex-home.test.js` and `test/isolated-codex-home-hooks.test.js` cover repeated/nested
  lifetimes. New real scan callers must use isolation, never an exemption. Regression witnesses use disposable
  HOME/USERPROFILE and synthetic `.codex/sessions` with CODEX_HOME unset, never developer history; production defaults
  stay unchanged.
- A prefixed key such as `codex/2026/08/26` belongs to an adapter outside the Claude projects store. `harnessForFolder`
  (`src/main/harnesses/index.js`) selects it; raw `refreshFolder` dispatches to `refreshHarnessFolder(harness, folder)` before Claude continuation
  handling. Null malformed `harness.folderPath` is vanished and uses `dropFolderRows(folder, { search: true })`.
- Refresh lists `harness.listTranscripts` and compares mtime, size and external title from
  `harness.readSessionTitles()`. Unchanged failure/exclusion witnesses skip reads; naming the file in `opts.files` or
  changed full-read/title evidence retries a witness. Without one, missing rows or changed mtime/size/title cause a full
  read; null parses retain any existing row until startup validation.
- Vanished transcripts lose rows/search unless `keepIfRunning` retains them ("A running session keeps its row" applies as is). `setFolderMeta(folder, null, stamp)`
  records no project because a harness folder spans projects.
- `harnessFolderIndexMtimeMs` calls `getTranscriptsIndexMtimeMs(folderPath, files, extraMtimeMs)` in
  `folder-index-state.js`: maximum of directory
  mtime, newest already-listed transcript mtime and optional `titleIndexMtimeMs()` (Codex `session_index.jsonl`),
  without re-enumeration; missing folder returns 0.
- `reconciliationFolders` appends `harnessReconciliationFolders(metaMap)` for every enabled prefixed harness: refresh
  absent metadata, newer stamps than `cache_meta.indexMtimeMs`, and cached keys no longer listed. Enabled, not merely
  available: a vanished sessions root drops cached rows/search through refresh, also in the Projects worker.
- `workers/scan-projects.js` processes harness folders after Claude and emits `{type: 'folder', result}` for
  `writeScannedFolder`. Non-startup scans use `readHarnessFolder` and omit harnesses for explicit `folders` or remote
  mirrors; startup uses `readStartupCodexFolder` for Codex (other harnesses still use `readHarnessFolder`), including scoped retries despite explicit `folders`.
- `startHarnessWatchers()` owns one recursive `fs.watch` per enabled existing prefixed root, maps events via
  `harness.watchFolderKey(parts)`, uses inline 500 ms debounce and flushes through `writer.refreshFolder(key)`.
  `prepareContinuationRefresh` is inert for these rows; cold-scan deferral remains as described above.
- For #821, Claude cwd trust (#385) does not apply to date folders; transcript cwd remains cached `projectPath` for
  launch/ownership.
- Local non-project-folder harnesses collapse only `groupingPaths` via `resolveWorktreePath`: project
  keys/folders/missing/hidden/projection scopes and renderer `projectPath` use it; renderer `cwd` stays raw. Existing
  Codex rows group without schema migration/reindex. Never collapse remote paths against local filesystems.
- Continuation rollup requires `capabilities.continuations`; subagent grouping requires `parentSessionId`, absent from
  these rows. Claude project remap never rewrites rollouts, leaving Codex under old cwd. Individual Delete refuses Codex
  rows; see [cli-harnesses.md](cli-harnesses.md).
- Lazy `cacheUpsert` inserts `runtime` with `COALESCE(?, 'claude')`, preserves stored runtime/sessionFile when omitted,
  and prepares on first use so readonly pre-#820 schemas can open.
