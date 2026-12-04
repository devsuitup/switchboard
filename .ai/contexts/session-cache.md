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
- Worker equivalence needs an isolated real WAL database and a second unreconciled copy: apply effects and compare `session_cache`/`cache_meta`; omitting an upsert must fail. `projects-worker-delayed.cjs` intercepts the shared helper with `Atomics.wait` after folder publication, never a production delay seam; cover hung sweeps and zero unchanged/one changed-folder progress. The Electron worker fixture requires its dedicated CI environment.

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
- `hiddenSdkSessionIds` applies `hideSdkSessions` (default on) to entire roots, merged/rolled parts and subagents. Any non-SDK, open, saved or search-revealed part exempts the row; explicit hidden projects remain hidden. Drop local empty SDK-only headers, retain remote launch headers. `revealIfSdkSession` notifies after search/trigger/attach opens; pending restore persistence preserves the saved exemption.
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
- Local SDK-only project headers stay suppressed; remote empty-folder headers retain launch without exposing hidden
  sessions.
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

Optional `global.hiddenProjectScopes[entry] = { alias }` restricts a hidden
entry to the local host (`null`) or a named remote host. Existing Delete Project
and Archive operations write no scope and retain their existing matching.
Supplying a scope must never narrow an existing unscoped entry. No settings
migration or new deletion flow is introduced. `isProjectHidden` in
`public/worktree-nesting.js` is shared by Node
and the renderer: bare unscoped paths match every host, qualified entries match
their alias, and scoped entries additionally require the same alias. Callers
that already normalize local paths pass their existing normalizer; scope lookup
uses the original stored entry so Windows path normalization cannot lose it.
Only prefixes satisfying the remote folder-key alias syntax are qualified;
paths such as `/a::b` stay bare. `projectHiddenMatcher` parses and normalizes
stored entries once per policy call. Descriptor filtering and local admission
reuse that matcher for the project and its worktree parent, and empty hidden
lists bypass path normalization.

Local admission normalizes its target once and compares the derived worktree
parent as-is, preserving the existing comparison when the worktree is missing
but its repository exists. The matcher accepts a separate target normalizer for
callers that already normalized their query. A project-cache pass shares one
matcher across cached rows, empty groups, terminals and the background merge;
each Memory list call builds one matcher for all its folders.

The cache, archive projection, pending groups, working-set reload, worktree
nesting, background descriptors, file lists and trigger resolver all use this
matcher. Working-set fallback uses the persisted local project identity.
File-list worker policy/version, archive retirement snapshots and sidebar
invalidation include scopes. Writer hide accepts an optional third `{ alias }`
argument; unhide/re-add remove the matching entry's scope. Re-add removes every
local entry whose `visibilityPath` equals the added path's and whose scope
admits the local host, with its kind, scope and archive time under the stored
key, not only an entry spelled exactly like it: deletion stores the canonical
spelling (lowercase on Windows), and an exact-string removal left a re-added
Windows project hidden (#1188). Only equality counts: a hidden worktree group
that hides the added path as a descendant stays, so adding one child does not
reveal its siblings or the group. Worktree cleanup
keeps its existing path-wide cache deletion and, with the same helper, removes
every local hide entry whose `visibilityPath` equals the removed path's,
whatever its scope, with its kind, scope and archive time under the stored key
(#1304); a hide entry spelled differently from the path no longer outlives the
worktree.

On Windows, hidden matching also resolves 8.3 short spellings (`JEAN-B~1`,
`RUNNER~1`) to their long form before comparing (#1304 item 2, decided
2026-11-28). Linux and macOS make no new filesystem call: both helpers in
`src/main/shared/long-path.js` return `null` there.

Where realpath runs, and never on main's event loop:

- **Projects query worker** (`workers/projects-query.js`, a worker thread):
  one `createLongPathResolver()` per request, shared by its two
  `buildProjectsFromCache(showArchived, { longPath })` builds, calling
  `fs.realpathSync.native`. `buildProjectsFromCache` without `longPath` (the
  writer's `compute` on main, for example Archive folder) keeps the plain
  comparison and resolves nothing.
- **Writer worker** (`session-index-commands.js`, run by
  `workers/session-index-writer.js`): re-add, unhide and worktree cleanup each
  build a fresh synchronous resolver.
- **Main, asynchronously**: `writer.applyAndPersistArchived`
  (`session-index-writer.js`), at the start of each of its retry attempts,
  awaits `settleLongPathForms` (`fs.promises.realpath`, libuv threadpool) over
  the local hide entries, each local project path, its worktree parent and its
  sessions' `cwd`/`recordedCwd`. Settling works in at most three rounds per
  attempt: each round rereads the current settings and resolves every
  candidate not yet resolved with at most four `realpath` calls in flight, and retries once,
  in the next round, a candidate whose resolution failed. It stops early at a
  round with nothing left to resolve, and returns only the forms of paths in
  its last read. After the await, the writer reads the
  candidates once more, keeps only the forms of paths in that read, and runs
  the synchronous filter; there is no await between that final read and the
  filter, which reads the settings itself in the same turn. So a hide entry
  added while an earlier round was pending is resolved in a later round, and an
  alias that appears while another resolution is pending is caught by its
  retry, within the three rounds. A path still unresolved after the last round,
  or first seen in the final read, compares as typed, so a short spelling may stay visible until the next
  pass. The synchronous pass `archive.applyAndPersistArchived` gets a lookup
  over the kept forms (`longPathLookup`), which never touches the filesystem; a
  path missing from them keeps the plain comparison.
  `delete-worktree` (`main.js`) awaits `longPathForms` before Git removes the
  directory, over the path being deleted and every local hide entry containing
  `~` (not only those under the deleted path's parent, whose spelling may
  itself differ), and passes the map to `writer.cleanupWorktree(path, log,
  longForms)`; the worker looks it up first and falls back to its own resolver.
  A hide entry stored under the worktree's short leaf therefore clears when the
  deletion uses the long spelling.
  Main's archive-workflow identity (`archiveProjectIdentity` through
  `normalizeProjectPath`) already called `fs.realpathSync.native` per project
  before this change and still does; this matching adds no synchronous call
  there.

Each resolver or precomputed map lives for one call (one projects request, one
writer command, one assembly attempt, one deletion) and is never reused by a
later call, so a folder created or removed between calls is seen by the next
one. Within a call it resolves each distinct path once, or twice for a failed
resolution during an assembly attempt. Its size is bounded by the distinct
paths of that call; an assembly attempt also caps its rounds at three and
retains only forms of paths in its latest candidate read, so settings that keep
gaining new short paths cannot extend it. Keys are the spelling with
separators, trailing slash and case normalized. Only a path containing `~` is
resolved. A missing path is resolved through its deepest existing ancestor
that still contains `~`, keeping the missing tail as spelled, so a removed
worktree under a short-spelled home still expands; a path that cannot be
resolved keeps its current normalization and is never an error. Remote
(`alias::`) paths are never resolved.

`visibilityPath` takes the resolver as an optional third argument;
`longVisibilityPath(resolver)` wraps it for `projectHiddenMatcher`, which hands
it to `sessionUnderPath` for hidden worktree groups and keeps bare entries
matching remote hosts. A Claude worktree folder grouped under its repository
carries the repository as `cwd` (the cache pass now passes `row.projectPath`
for Claude rows as the assembled sessions already did) and the worktree only in
its encoded folder name. When the folder name extends the encoded `cwd`,
`sessionUnderPath` swaps that encoded prefix for the encoded long form of the
`cwd` and compares the result with the encoded long form of the hide entry,
under the same worktree-suffix rule as the plain comparison.

What is not covered:

- **Short names without `~`.** Windows generates `NAME~N` aliases, but
  `SetFileShortNameW` can assign any 8.3 name; such a name is not resolved.
- **Links.** `realpath` also follows junctions and symbolic links. A path that
  contains `~` and crosses a junction collapses to the junction's target, so
  it no longer matches a hide entry spelled through the junction; a path
  without `~` is never resolved, so its links are untouched.
- **A removed short segment with nothing carried.** When a worktree whose own
  directory name is the short segment is gone and no long form was captured
  before removal, the ancestor walk keeps that segment short. `delete-worktree`
  captures the deleted path and every stored `~` hide entry; other removals do
  not.
- **Plain comparisons kept:** the renderer's pending-session reinjection
  (`public/app.js` `isProjectHidden` while reinserting pending sessions) and
  its other checks, which cannot touch the filesystem; `file-lists.js`
  (Memory lists); `trigger-actions.js`; the projection diagnostics after
  assembly (`main.js` get-projects); `buildProjectsFromCache` run on main;
  background descriptors built outside the project-cache pass, which hands
  them its own matcher; and encoded transcript folder names whose prefix is
  not the session's `cwd`. `main.js`'s settings-archive and schedule checks
  compare `normalizeProjectPath` (realpath) results already.

`test/visibility-long-path.test.js` feeds a fake short-to-long map on every OS
and, on Windows, real 8.3 spellings of directories under `os.tmpdir()`
(skipped when the volume has 8.3 names disabled): the cache pass with the row
shape the cache stores, main's assembly with no synchronous realpath from the
matching modules, cleanup after removal, and the `delete-worktree` handler.
`test/long-path.test.js` covers both helpers with injected realpath functions.

Global Settings already rereads and spreads the latest global
record on Save, preserving scopes alongside archive state without a new form
field.

Project Settings offers **Archive Project** and **Delete Project** (#568).
Archive writes only the existing `global.hiddenProjects` array through
`archive-project-settings`. Bare paths keep their historical all-host matching;
`alias::path` entries match only that host. There is no key migration. Old Hide
entries remain listed in Global Settings → **Archived**; entries marked
as deleted are excluded. Folder archives share this manager, with separate badges
and restore semantics described below. A combined row clears the project archive
first; that existing writer operation also clears its folder archive and preserves
the disabled schedules as an offer.

Archive keeps `project:<path>`, cache metadata, session rows, search rows and
`scheduleProjects`. `buildProjectsFromCache` already filters hidden entries;
`applyAndPersistArchived` also filters them after merging remote placeholders,
before any folder-archive reappearance logic. `loadProjects` excludes exact
hidden projects when reinserting pending sessions, and retains the existing
worktree-parent filtering. Archive does not stop running processes.

`unarchive-project(entry)` refuses entries marked `delete` before any effects
with `{ error, code: 'DELETED' }`; a missing hidden entry returns
`{ error, code: 'NOT_ARCHIVED' }`.
For an archived or legacy entry, it refreshes its encoded local
or mirrored folder, clears any folder-archive entry for the same group and
removes its hidden entry. `global.hiddenProjectKinds` records how each entry
got there (`archive` or `delete`); an entry without a mark is a legacy Hide.
A local restore adds the schedule registration only for a legacy entry whose
folder exists, and resets the project's catch-up record; Archive never touches
the registry, and a deleted entry is never registered again. Refresh is
needed to rebuild legacy caches and pick up transcript changes made
while archived; an ordinary Archive requires no cache deletion. Missing
project settings fall through to global settings and `SETTING_DEFAULTS`.
Folder-archive schedule files remain under their separate re-enable-offer flow.

The legacy `remove-project` implementation writes the hidden
entry, deletes that folder's cache and search rows, deletes `project:<path>` and
removes its schedule registration. `removeProjectLegacy` names this bridge; neither
current Delete entry point calls it. Both use selective token-based deletion as
documented in [project-delete.md](project-delete.md). The legacy implementation's directory, transcripts, schedule files
and session metadata are not deleted. This is separate from Delete worktree
from disk (#474). Adding the project again later rebuilds defaults.

Delete also marks the entry `delete`, and the Settings list leaves marked-deleted
entries out, since a deleted project is gone rather than archived. The list
escapes entries and invokes Unarchive directly; Save rereads
global settings to retain current archive state. Archive Project in Settings
and the worktree header runs without asking and shows a 10-second Undo notice.
`archive-project-settings` returns `{ ok: true, entry }`; both surfaces pass
that exact stored entry to `showProjectArchiveUndo` in `public/sidebar.js`.
Undo calls `unarchiveProject(entry)` and reloads projects; it never reconstructs
the host-qualified key in the renderer. Failed Undo shows a persistent error
notice, except that `code: 'NOT_ARCHIVED'` means Undo is already done,
independently of the error text. `showAppNotice` returns the notice element so
the project helper can stamp it with the current `loadProjects.state.started`
generation. Accepted `loadProjects` snapshots clear project Undo notices whose
entries are no longer hidden or are marked `delete`, including changes from
other paths, only if their job started after the notice's generation stamp.
An older job that read settings before Archive cannot clear the fresh Undo.
After worktree Archive removes its button, focus returns to the surviving
project header, or the sidebar when that header is gone, if focus is on the body.
This edits `hiddenProjects`, separate from folder Archive and its
`undo-archive-project` reverse path. Delete keeps `showChoiceDialog`, with a
destructive confirm and cancel focus. The former worktree Hide control passes
its host-qualified folder key. Tests: `project-settings-archive.test.js`.

## Archived projects (issue #473)

**Archive folder** on a project header hides the folder, and its nested
worktree folders, until a session it did not hold at archive time appears in
it. The state is the `archivedProjects` settings row:
`{ [entry]: { archivedAt, knownSessionIds, disabledSchedules, disabledByArchive, priorOffer } }`.

`get-projects` filters these groups on main using the acknowledged settings
mirror. Unchanged archive state does not enter the writer queue. Reappearance
sends only archive keys and a revision to the writer, which atomically validates
the snapshot, removes those entries and merges schedule re-enable offers.
Conflicts refresh the mirror and recompute, with three attempts maximum; project
lists never cross the writer transport. See `session-index-writer.md` for ordering.

- **Entry.** `archivedEntry(alias, projectPath)` in `archived-projects.js`:
  `path.resolve(projectPath)` for a local group,
  `<alias>::<posix-normalised path without trailing slash>` for a remote one.
  A bare entry matches the local group only, unlike a bare `hiddenProjects`
  entry, which matches every host.
- **Rule.** `applyArchivedProjects(projects, archived, showArchived)` is pure
  and runs in `get-projects` (through `applyAndPersistArchived`) on the output
  of `mergePlaceholderSessions(buildProjectsFromCache(showArchived))`:
  1. a group whose entry is stored comes back when it holds a session with no
     `parentSessionId`, not archived, and not in `knownSessionIds`; its entry
     is cleared;
  2. a visible worktree group (`worktreeParentPath`, same alias) clears its
     parent's entry, so the parent header comes back to hold it. A cleared
     parent does not clear its children;
  3. a group whose entry remains is dropped unless `showArchived`, so Show
     archived and search (which renders from `cachedAllProjects`) still see it.
  The setting is written back only when an entry was cleared.
- **Main-process side.** `archive-project`, `undo-archive-project`,
  `reenable-project-schedules` and `dismiss-schedule-reenable-offer` use the
  session-index writer with effects supplied by `archiveDeps()` in `main.js`.
  Synchronous setting changes run in `session-index-commands.js` on the worker;
  schedule file effects stay on main, outside SQLite transactions. The injectable
  helpers in `archived-projects.js` also exercise the reverse path directly.
- **Folder Undo (#565 PR5a).** Archive returns its `archivedAt`. Each record
  preserves the consumed `scheduleReenableOffers[entry]` as `priorOffer` (or null),
  and records only this Archive's successful disables as `disabledByArchive`.
  `disabledSchedules` still includes earlier offered files that remain off.
  `undoArchiveProjectFolders(groups, archivedAt)` checks every group's current
  timestamp before any mutation; a missing or changed record refuses the whole
  Undo. The writer removes the entries without retiring them into new offers,
  restores each prior offer, then acknowledges the exact file lists to main.
  Main calls `reenableScheduleFiles` with each group's own root and reports
  `enabled`/`failed`; files already changed or deleted are skipped. Undo does not
  alter session archive flags or restart processes. `showFolderArchiveUndo` calls it with the returned timestamp, then clears archive flags only for rows successfully archived by that click. It offers ten-second Undo after an actual stop or an empty-options Archive; an idle configuration dialog has no Undo. The notice names archived worktree paths and successfully disabled schedules. Its `archive-folder:` identity is outside `loadProjects` project-Undo reconciliation, so pre-Archive loads cannot clear it and no load-generation stamp is needed. A stale reverse-path refusal leaves session flags untouched.
- **Snapshot.** `archiveProjectFolders` computes `knownSessionIds` per group,
  after `refreshFolder` of every folder of the group (the `row.folder` of its
  cached rows with the same alias and entry, plus its encoded folder, kept when
  the directory exists): the top-level ids of the group in
  `mergePlaceholderSessions(buildProjectsFromCache(true))` (archived rows, plain
  terminals, remote placeholders), the `activeSessions` keys of the group and
  their `realSessionId`, and the `*.jsonl` basenames on disk. A running
  session belongs to the group when `archivedEntry(session.host, projectPath)`
  equals the group's entry: a local entry is an absolute path and a remote one
  starts with `<alias>::`, and an alias holds no `:`, so the entry comparison
  already separates hosts.
- **Order.** The snapshot is taken and the entries written before any schedule
  is disabled, so a failure while taking it disables nothing; each disabled
  file is then added to its entry and the entries written again. If that second
  write fails, the error response carries `disabled` and the renderer's alert
  names the schedules that were turned off.
- **Refusal while indexing.** `get-project-archive-plan` and `archive-project`
  refuse while `!isInitialScanComplete()`: a snapshot taken from a partial cache
  would miss sessions and the folder would reappear on its own.
- **Schedules.** `archivePlanForGroups` lists the enabled schedules of the
  local groups in the schedule registry; `archive-project` re-scans and disables
  only the ones the renderer confirmed — see
  [schedule-runner.md](schedule-runner.md) ("Disabling a schedule file").
- **Clearing by hand.** Settings → Archived lists the keys of `archivedProjects`
  alongside non-deleted `hiddenProjects`, merging an exact entry into one row with
  Project and Folder badges. `unarchive-folder(entry)` calls the writer's
  `clearArchivedEntry` and sends one `projects-changed('archive')` notification on
  success; missing entries return `NOT_ARCHIVED`. The own-key check precedes
  writer normalization: `vps::/srv/x/` cannot restore stored `vps::/srv/x`.
  `add-project` and
  `delete-worktree` retain their existing clearing paths. A plain folder restore
  keeps session archive flags and schedule file bytes unchanged. The existing
  clearing helper moves disabled schedules into a re-enable offer, preserving
  unrelated offers. Folder Undo remains the separate timestamp-checked path.
  Recovery notices for a failed Undo or partial Archive expose **Open Archived**.
  Partial Archive notices also explain that retrying Archive folder requires
  restoring the folder in Archived first, with either Schedules tab setting.
  Folder rows show disabled schedule counts only above zero, using singular
  "1 schedule off" for one file.
- **Re-enable offers.** An entry records `disabledSchedules`, the files the
  archive actually disabled. When an entry leaves `archivedProjects` (a
  reappearance in `get-projects`, or `clearArchivedEntry`), a non-empty list
  moves to the `scheduleReenableOffers` setting, `{ [entry]: { disabledSchedules,
  archivedAt, failed? } }`, in the same synchronous step. `get-projects` marks
  each listed project holding an offer with `reenableOffer: { names, failed? }`,
  names read from the files still present. The sidebar shows it as an inline
  notice in the group (`buildReenableNotice`); **Turn back on** calls
  `reenable-project-schedules`, which turns back on the files still reading
  `enabled: false` and keeps only the failures in the offer, so the notice
  stays and reports them; **Dismiss** calls `dismiss-schedule-reenable-offer`.
  Archiving the folder again deletes its offer and carries the offered files
  that still read `enabled: false` into the new entry's `disabledSchedules`,
  so they are offered again on the next reappearance. A group holding an offer
  is never auto-collapsed, so the notice stays in view.
- **Differences from project Archive.** `archive-project` deletes no setting,
  cache row, search row or schedule registration, and a new session brings the
  folder back. Project Archive uses `global.hiddenProjects`, suspends schedules
  without editing their files, and needs explicit Unarchive or Add Project.
- **Renderer.** `archiveProjectFolder` (`public/sidebar.js`) reads the groups
  and sessions from `cachedAllProjects`, never from the rendered list, which is
  a search projection during a search; with no matching cached group it only
  reloads. Every stop is attempted first; one refusal leaves
  everything unarchived, and the sessions already stopped stay stopped. The dialog is `showChoiceDialog`
  (`public/choice-dialog.js`). Each Archive planning pass checks every local
  part's background job once and reuses that result for its stop plan. After
  confirmation a new pass refreshes those checks; execution with that fresh
  plan skips its own background refusal scan, retaining local and remote
  stop-time liveness checks. The sessions checkbox updates its stop wording
  and danger state from its remembered value and whenever it is toggled.
  Empty folders with no disableable schedules skip the dialog and keep the
  schedule stays-enabled reasons in their Undo notice. A stale folder Undo
  says nothing was undone because the folder was archived or restored again,
  without retry advice.
- **Worktree nesting.** `renderProjects` nests a worktree group only under a
  listed group of the same alias and repository path
  (`public/worktree-nesting.js`, a classic `<script>` in the renderer that
  `archived-projects.js` also `require()`s, so both sides follow the same
  regex). A worktree whose repository is hidden on its host (`hiddenProjects`,
  bare or `<alias>::` entry, matched exactly as `isProjectHidden` does) carries
  `hiddenRepository`, set in `applyAndPersistArchived`, and is drawn nowhere:
  `isProjectHidden` hides exact paths only, so hiding a repository has to hide
  its worktree groups this way. The rule is `isHiddenRepositoryWorktree`
  (`public/worktree-nesting.js`); `loadProjects` (`public/app.js`) applies it
  too to the group it builds for a pending session, reading
  `global.hiddenProjects` only when that session is in a worktree. Any other
  worktree whose repository is not listed is drawn at top level.
- **Cold scan.** A folder not yet in `cache_meta` during the initial scan shows
  empty under its decoded path, which does not match its entry; it hides again
  once indexed. Matching on the folder key instead would break the remote and
  merged-folder cases.

## If you change this, also check

- `archived-projects.test.js` — covers the archived-folder rule, the snapshot sources, the worktree step, the archive plan and the re-enable offers
- `dom-project-archive-folder.test.js` — covers the **Archive folder** flow and the alias-aware worktree nesting
- `dom-choice-dialog.test.js` — covers `showChoiceDialog`
- `archive-project-wiring.test.js` — covers the `main.js`, `preload.js` and `dialogs.js` wiring of archived folders
- `archive-project-assembly.test.js` — covers `archiveProjectFolders`, `reenableOfferedSchedules` and `dismissReenableOffer` with their effects injected
- `app-pending-hidden-repository.test.js` — covers the pending-session group of a hidden repository's worktree
- `remote-hosts.test.js` — covers folder-key parsing, alias validation and the `isSafeRelPath` guard
- `remote-mirror.test.js` — covers the inventory diff, the no-op second pull, deletions, and both failure modes, against a fake transport
- `remote-transport.test.js` — covers the ssh/scp argv, inventory parsing, the timeout kill and `dispose()`, with `spawn` injected; also covers `LIST_COMMAND`'s exact text (issue #211's `.key`-exclusion and single-ssh-call pins), `splitListOutput()` and `parseSessions()`; and (issue #278) `listFiles()` marking a live descriptor `descriptorOnly` against the same call's own inventory, keeping a descriptor-only entry while still dropping a dead (`ALIVE:0`) one
- `remote-transport-shell.test.js` — runs `LIST_COMMAND` through a real `sh -c`, not a fake stdout fixture: a missing `.claude/projects` must yield a non-zero exit status, a failing `find` in an existing directory must retain its non-zero status, a missing `.claude/sessions` must still exit 0 with the marker present, a `.key` file, a directory and a symlink named like a descriptor must all be excluded from what reaches stdout (counted by ALIVE markers, so the check does not depend on whether the valid descriptor's pid is alive), and (F9) the ALIVE marker follows the presence of the pid's directory — decided on every host by pointing the command's `/proc/$pid` check at a directory the test creates, and against the real `/proc` on Linux only, with the test runner's own pid as the live one
- `remote-index.test.js` — covers "no host declared: no timer, no ssh call", the 60 s floor, per-host failure isolation and alias pruning, and that `getRemoteSessions()` is cleared (not left stale) after a cycle whose `sync()` throws; and (issue #278) `getPlaceholderSessions()`/`getAllPlaceholderSessions()` synthesizing and then dropping a placeholder once its transcript is indexed, and `findSessionAlias()`
- `remote-indexing-e2e.test.js` — covers the `<alias>::` prefix reaching session rows, the search entries, the metrics and the sidebar
- `merge-placeholder-sessions.test.js` — covers `main.js`'s `mergePlaceholderSessions()` (issue #278): appending to an existing project group, creating a new one, and never duplicating a session id a real row already won
- `dom-sidebar-remote-session.test.js` — covers the remote badge and the read-only click routing
- `dom-sidebar-remote-placeholder.test.js` — covers the placeholder row (issue #278): renders `.is-alive`, a stop control and status/age, has no transcript affordance, and an attachable placeholder opens a terminal rather than the transcript viewer
- `derive-project-path.test.js` — covers the worktree-collapse + cwd extraction paths
- `read-session-file.test.js` — covers header parsing
- `read-session-file-slash-command.test.js` — covers the `/clear` bookkeeping transcript and slash-command titles
- `db-purge-command-summaries.test.js` — covers migration v9's surgical purge
- `main-ctx-db-wiring.test.js` — covers the `ctx.db` allow-list ⊇ session-cache.js usage invariant above
- `read-session-file-bridge-session.test.js` — covers `bridgeSessionId`/cutoff extraction and `mergeBridgeGroups()`'s grouping/re-derivation/re-parenting rules
- `bridge-divergent-history.test.js` — covers divergent UUID/legacy histories across full, incremental and worker indexing.
- `bridge-history-refresh.test.js` — covers three-member continuation ownership, header-only synchronous flushes, one-time repaired-folder worker indexing, incremental recovery after write failure, remote repair pruning, running-row retention, promotion/deletion, lazy mixed UUID payload exclusion, complete-UUID signature re-reads and the dormant remote repair race.
- `db-bridge-uuid-repair.test.js` — covers one-time UUID invalidation of cache/metrics/FTS/folder gates, preservation of user state and subagents, persisted repaired-folder keys, no-op reopen, rollback and retry in separate top-level tests with independent timeouts.
- `db-bridge-session-migration.test.js` — covers the schema-reconciliation path that adds `bridgeSessionId`/`mergedIntoSessionId`, forces a re-index, and `getTotalCounts()`'s exclusion
- `session-cache-bridge-dedup.test.js` — covers the compaction-mirror union merge through `refreshFolder()`, `readFolderFromFilesystem()` and `buildProjectsFromCache()`'s rollup, using the real fixture's shape
- `db-session-metrics.test.js` — covers the `getTotalCounts` pure-JS mirror's `mergedIntoSessionId` exclusion (kept in sync with the real SQL by the SQL-level test above)
- IPC consumers of cached payloads: `get-projects`, `get-active-sessions`, `search`, `get-stats-from-db`, `list-subagents`, `read-session-jsonl`
- Renderer: `public/sidebar.js` (consumes `buildProjectsFromCache` output), `public/stats-view.js` (consumes `get-stats-from-db`, built from `getDailyMetrics` and the other `session_metrics` queries)
- If you add a new `session_cache` column, add its `ALTER TABLE` repair and add it to `cacheUpsert`'s explicit column list (and its `ON CONFLICT` update) in `session-index-store.js`. Reads such as `getCachedByFolder` are `SELECT *`, so they return it without change, but the renderer needs to know about it.

## Schema reference

Created and migrated in `session-index-store.js` (by the writer only).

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

`continuationRollup(rows)` in `session-continuations.js` reads cached local top-level rows only. It returns a map from rolled representatives to the chain root. `buildProjectsFromCache` computes it once after bridge grouping and before SDK hiding; it adds each rolled representative and its mirrors to the root's children. Counts, newest-modified head, own-part dates, search, subagents and the Parts menu then use the existing merged-row paths. `conversationGroups` receives the same map for metadata; its default computes it for the shared main-side `conversationMemberIds` resolver used by Delete, Archive, Pin and Rename. Indexed and cached-identity proof extend the same current operation member set, with canonical project/folder/host checks on every path.

The graph rules are:

1. Prefilter serialized indexes: no non-empty ids means no id map or graph work. Empty canonical `"ids":[]` indexes are parsed only if an interior node needs their proof.
2. Edges require format 3, complete, resolved indexes matching the row's `fileMtime`.
3. A target sharing the source's non-null `bridgeSessionId` is ignored, including for branch counting.
4. A mirror's edges lift to its representative; edges within that representative are ignored.
5. A sole dangling target ends a chain; dangling siblings remain branches until `isInitialScanComplete()` is explicitly true. After that bound, dangling siblings are ignored only beside exactly one present successor, after mirror edges lift to their representative; every interior part still needs its proven index (#789). Two present successors, or multiple dangling targets without a present successor, remain branches. `initial_scan_complete` is a persisted marker, not a per-launch absence proof, and "present" means a local, non-subagent cache row with a project path: a successor not indexed yet (created while the app was closed, or a respawned job before its first record) can briefly let a branch group until its row is written; click-time resolution still inventories the disk and live descriptors, so it shows the chooser rather than opening the wrong head.
6. Walk from a root without incoming edges, with one successor and one predecessor per next node, in the same folder and project, at most 32 hops. Branches and convergence stay separate.
7. Every part of an interior node, mirrors included, needs a proven index. A final node may have a null or stale index, including one naming a sole missing target; rule 9 still blocks any raw target present in the chain.
8. Cycles have no root; rho shapes fail the single-predecessor rule. There is no redundant cycle-membership guard.
9. An unproven index blocks any chain containing one of its raw target ids, including a target's mirror. Malformed JSON retains recoverable ids for this conservative check.

Remote and cross-project rows remain separate. `/clear` creates no link and remains a new row. A change between proven multi-id indexes now changes `sidebarContinuation`, making `refreshFolder` request `projects-changed` rather than an activity-only update. The notification projection sorts ids, so reordering the same ids does not rebuild the sidebar.

No transcript reads, stats or DB writes are added. `scripts/bench-continuation-rows-564.cjs [baseline-ref] [output-file]` compares 20 warm build medians on 5,000 rows under Node 22, including a no-edge fixture; the baseline defaults to `git merge-base HEAD origin/main` and is printed in the result. The added-cost budget is 10 ms. Each projects reload builds both archived views, so the work can run twice. This measures build cost, not first paint or resolution of #674.

Click checks liveness across every part and opens the row's head, chosen by last conversation time (see "Row head: last conversation time (#1282)"). Automatic restore resolves the saved part with the row's complete member list and head (#722), reusing `rowHeadSession(row, savedId)` for saved members. Same-row candidates, including same-bridge-group targets, do not count as branches. With no external candidate restore opens the row's head and rewrites the saved working-set entry to that id; otherwise its existing continuation and indexing rules apply. Several saved parts of one row reuse one tab, and the final open checks liveness across every member. Open-time index rescans persist without notifying projects; membership changes appear on the next reload. `mergedRowSnapshot` still ORs activity across all members (#563), so an older busy part makes the row busy. General session totals still count rolled parts. A later branch can split a row again; #567 owns its chooser.

Remembered branching choices (#567) are settings records keyed by this row's representative, not its latest head. Restore and reload load those records before opening; each resolved graph revalidates the candidate set and opens the chosen candidate's current row head with its complete member list. A proven linear continuation of the choice updates the record; new candidates or a vanished choice require a fresh manual choice. No external candidate deletes the stale record. See `.ai/contexts/cli-session-state.md` for the record and write-failure contract.

The representative row's menu offers **Choose part to open…** while its choice is in the renderer map. Delete removes each confirmed deleted part's choice, excluding subagents; settings failures log a warning without interrupting cache and search cleanup. Startup population is followed by a sweep of choices whose ids are no longer cached top-level rows. The sweep requires `isInitialScanComplete()`; an incomplete initial scan preserves all records. Cleanup is restricted to `continuationChoice:` settings. Coverage: `test/continuation-choice-menu.test.js`, `test/continuation-choice-sweep.test.js` and the Delete suites.

Coverage: `test/continuation-rows-564.test.js` (graph and bounds), `test/continuation-rows-build-564.test.js` (build, metadata, shared Delete members and notification), plus the existing bg, search, subagent, resume and merged-row suites.

## Continuation index (#518B)

An unparsable unterminated tail remains unresolved until its leading complete
`type` value proves it is an ordinary record. A cut before the type is known
cannot establish that no continuation exists. Completing the same tail clears
this transient uncertainty; sealed malformed continuation records remain invalid.

Changed cached local parent rows with format/version 3 and known links receive
`prepareContinuationRefresh` before synchronous refresh. The shared yielded
scanner uses at most 1 MiB per chunk, exact BigInt stamps, persisted identity/head
resume guards and the parser's tail witness, without a total file-size cap or
graph traversal. This work has a separate budget from the ordinary shared 1 MiB.
An unchanged linked legacy row without stamp/head/snapshot is skipped using its
stored fileMtime; missing stamp alone never selects it. Its next mtime change
upgrades the cursor. Remote rows, subagents and unknown links are not selected.

Prepared proof is consumed before the unchanged/budget branches only if both the
previous serialized index and final stat still match. Header work records that
version for the final pre-write stamp check. A changed known linked row which
cannot reach verified EOF defers its entire row and related effects;
parser-level partial/malformed tails and new
branches are published as observed. No old proof is attached to fresh fileMtime.

Issue #879 removes the redundant stat immediately after the display-header read.
Both successful headers and the null-header fallback register the original stamp
in `linkedVersions` before collecting effects. No database write occurs between
that registration and the final stamp check. That check removes raced rows from
upserts, names, metrics, search and deletions; touches and file-size adoption also
exclude them, and the collector retains their retry scope with folder mtime zero.
It also catches changes while later files and bridge merges are read. Removing
only the intermediate check passes the continuation refresh suite; removing both
checks fails the header-race and later-file-race row assertions. The later-file
test triggers on reading OTHER after OLD, independently of the number of stats.

The readonly-worker D2 tests gate the first preparation yield and assert that no
progress or result escapes it, then release the gate and check the completed
index and both views. Their deadline matches the 120-second test process cap,
also bounding the cases when CI invokes its runner without a process timeout,
rather than imposing a separate 9-second scheduling assumption. A real-file
ENOENT injected after the yield logs a warning, returns a null preparation, completes reconciliation
and the reply, and admits the next request. The two-attempt refresh loop is
bounded; the missing file is accounted/deleted by refresh rather than leaving an
unresolved promise. This path uses no SQLite or Node-22-only API. Node 22 load
loops with both Windows TEMP spellings did not reproduce the reported CI timeout,
and its cause is not established. A plausible cause is the continuation-scan
loop of #891: when the stored `index.mtime` and `stat.mtime` round to different
milliseconds, the cursor is never reused and the scan never ends. The CI stack
stopped inside that scan. The ENOENT warning itself does not hang.
The VM fixture evaluates unwrapped production modules with their real filenames
and isolated module globals so coverage keeps the shipped source locations.

The cache owns `deferredContinuationFiles`; targeted preparation and raw refresh
union it into their scope, including an OTHER-only request. Writer computations
retain deferrals immediately and remove accounted paths only after effects ACK;
stale/rejected attempts retain scope and recompute preparation. Standalone raw
callers apply their collector only at successful return. One preparation retry
per request is allowed; a second race logs `continuation-refresh-raced` and
leaves the committed row intact. Outstanding deferrals write exactly
`setFolderMeta(folder, projectPath, 0)`, retaining the project path. That marker
survives restart and forces the next admitted filesystem reconciliation; without
another watcher/get-projects request there is no proactive retry. Main retains
its five-second reconciliation admission interval.

Projects uses `reconcileCacheFromFilesystemAsync`: prepare/retry each eligible
folder before progress and both views, inside the readonly snapshot/overlay.
The synchronous reconciliation API remains available. Worker build and its
message handler await completion and return asynchronous errors with request id.
The existing client admits one active request and coalesces pending requests;
timeouts terminate the old worker. Overlay effects still pass relay revision,
liveVersion and writer admission checks before persistence.

`session_cache.continuationIndex` is nullable JSON with `format:3`, `ids`,
`bytes`, `complete`, `mtime` and `unresolved`, plus `head` (the hexadecimal
first at most 64 bytes, recorded with the stamp) and an additive `stamp` object
whose `dev`, `ino`, `birthtimeNs`, `mtimeNs` and `size` are decimal strings from
the BigInt stat around the scan (#656). Schema reconciliation adds the
column without wiping old rows. Full transcript scans collect links while
already parsing the file, including worker scans. Missing or older-format
indexes are rebuilt lazily, including format-2 indexes that marked a mere
`continued-in` mention in an unrelated malformed or oversized record unresolved.

Header-only refresh skips subagent continuation indexes and shares a 1 MiB
synchronous continuation budget across all changed parent files in that refresh.
Each changed file also has the separate bounded 256 KiB head and 256 KiB tail
display read; subagents receive only these display reads.
An unchanged file keeps its persisted index without an upsert even when its
caller-local snapshot is absent after restart, worker population or eviction.
After the scan budget is spent, a changed index without a known link may be
cleared. Known linked sources instead defer their whole row until a coherent
current observation is available. Issue #656 compares BigInt dev/ino/birthtime and
nanosecond mtime, following the NTFS identity/tunnelling rationale in
[session-state.md (#648)](session-state.md). These snapshots cap at 128 entries
and retain BigInts only inside the module; persisted stamps contain strings,
so DB rows and IPC remain JSON-safe. Full scans in `readSessionFile`, including
`workers/scan-projects.js` through `populateCacheViaWorker`, compare the exact
stamp before and after reading and attach it to the index only when unchanged;
otherwise the index is null. Incremental refresh and resolve scans also attach
the verified stamp. Refresh derives its ISO mtime from the same BigInt stat as
`continuationMtime(stat)`, using
`new Date(Number((stat.mtimeNs + 500000n) / 1000000n))`. The chunk parser uses
the same BigInt-derived ISO value for both writing and comparing its cursor.
Node's Number-stat date can round up when the nanosecond remainder is just
below half a millisecond, so it must not decide cursor reuse (#891).
Full transcript reads also derive the index mtime and the row's `fileMtime`
from the saved BigInt stamp through `continuationMtime()`. Both values must
agree before the first refresh as well as afterward: sidebar grouping validates
their equality. A complete multi-chunk index then stays reusable through an
ordinary refresh and `init()`, rather than being replaced with a partial scan.
Every transcript `fileMtime` writer uses `continuationMtime()`: full subagent
reads and both display-header variants derive it from a BigInt stat too (#907).
Subagent full reads retain the BigInt stat taken before reading, so a same-size
rewrite after the read remains stale for the next refresh (#913). Those reads
and both display-header variants also reuse that stat's size and Date fields,
without a second Number stat. Their display Dates are rounded half up to the
millisecond like `continuationMtime()`, as the Number stat did, so `modified`
equals `fileMtime` when no message timestamp exists.
The legacy custom-title backfill compares the header's `fileMtime` with the
cached row's `fileMtime`, keeping the same rounding as refresh. The header's
`modified` remains a display timestamp and is not a freshness key.
Legacy ISO cursors written with BigInt rounding remain reusable; a cursor
written with a different rounding restarts once, then uses the canonical value.
Converting nanoseconds to Number before rounding also loses precision (#656).
Existing display-header and SDK-entrypoint reads keep their own budgets.

When a scan has no matching in-memory snapshot after restart, a projects-query
worker build or eviction, it reuses an exact persisted stamp match, as resolve
does. Otherwise it resumes the persisted cursor only on same-identity growth
(equal dev, ino and birthtimeNs, smaller saved size) when the saved hexadecimal
head is a prefix of the current head; the tail at the cursor is then checked
as for any reuse. Any other change, including equal size with another mtime,
rescans from zero. A grown index persisted without head is rescanned once.

`resolveSessionContinuations` trusts a complete format-3 index after stat only
when its persisted stamp matches one BigInt stat, or when the exact serialized
index has a matching in-memory identity, size and nanosecond mtime snapshot.
A cold caller with a matching persisted stamp reads zero transcript bytes.
An index without a stamp remains readable, but cold resolution rescans it once
and persists a stamp: matching size and ISO mtime alone cannot rule out a
replacement under #656. A legacy, incomplete or stale index is read in 1 MiB chunks, yielding
with `setImmediate` between chunks, with no total scan cap. Identity and stamps
are checked before/after each synchronous scan and after every yield.
Identity changes and non-growth changes during a yield remain unresolved.
If a pass still needs another chunk but its byte cursor does not advance,
the scanner discards its in-memory snapshot and returns no proof. Preparation
then defers the whole row through the existing folder marker and targeted
retry scope; resolution remains unresolved until another lookup. This bounds
stalled reads or repeated cursor resets without limiting progressing scans.
Same-identity growth continues scanning, including after a previously final
chunk, and reuses the cursor only with a matching head and tail. Equal-size
changes restart from zero on the next lookup. Tests can inject smaller
`chunkBytes`. Persistence uses
`setCachedContinuationIndex`, which updates only that column, preserving display
fields written by a concurrent refresh; it does not upsert an old row snapshot.

Coverage for #891: `test/session-continuations-mtime-891.test.js` injects the
Number/BigInt stat disagreement on disposable multi-chunk transcripts, checks
legacy ISO cursors, preparation and resolution, and verifies bounded stalled
read deferral and recovery. It also checks full reads followed by refresh on
both sides of `init()`, retaining complete indexes and merged sidebar rows.
Scanner-loop scenarios have iteration guards.

The local-background sidebar still validates persisted indexes by ISO mtime.
Its DB rows have no current filesystem stamp to compare, and acquiring one
would add a synchronous stat per local parent row on every graph build. It
therefore ignores the additive stamp; refresh and resolve validate it where a
current stat is already available (#656).

When a target has no cache row, resolution lazily inventories transcript filenames
recursively under the source session's projects root (or that host's mirror root).
This asynchronous directory inventory is shared within one resolution and reads
no transcript contents. A file found anywhere in that root remains unresolved
until indexed; resolution does not index it on demand. Directory read failures
or symbolic links that may hide files also keep absence unconfirmed.
For a local target without a cache row, an active local conversation terminal
keeps it present before any disk inventory, matching its real session id when
the terminal still has a temporary key. Exited, plain and remote terminals do
not count. The IPC also supplies the existing
CLI `liveElsewhereChecked` lookup. A live descriptor keeps the target as a terminal
candidate even before its first transcript record exists; `known:false`, including
an unreadable descriptor directory, keeps resolution unresolved. A confirmed
`known:true, live:null` result permits the disk inventory to check absence.
A known result without an explicit live descriptor or `live:null` is unresolved;
it cannot prove a handoff target absent. Inventory filenames are compared
case-insensitively, as continuation row membership is.
Remote mirror targets never query local CLI descriptors.
Only a target absent from the cache, liveness lookup and inventory is marked missing.
The graph drops that target if its parent has another existing continuation.
If every child is confirmed missing, a present non-root parent remains a candidate
and resolution stays unresolved. The traversal also returns those parents in
`missingAt`, or an empty list when any other uncertainty remains. The resume
guard opens the row head with the short proven-missing notice only when every
such parent belongs to the queried row and no candidate is outside it. A parent
in another row still brings up the chooser on click and holds restore. A root
whose targets are all proven missing, with no other uncertainty, continues to
report `missing:true`. Cached rows with
missing or unreadable transcripts retain the existing unresolved behaviour.

Full-scan and persisted chunk indexes both carry `version:3`, `size`, `sealedIds`, a bounded base64
`pending` line, the first at most 64 bytes as hexadecimal `head`, and the last
64 indexed bytes as hexadecimal `tail`. The tail is
verified before reusing a cursor after growth; mismatch, shrink or a same-size
mtime change starts at byte zero. This is a local tail check, not a proof that
an arbitrary rewrite preserved the entire prefix. Full reads retain the same
cursor witness and tail state, so the first scan after an append reads only
the appended bytes and the bounded witness. Unterminated valid records remain
tentative until sealed by a newline; partial tails are reprocessed on append.

Lines are retained up to 1 MiB. Oversized records are ignored by both continuation
indexers; chunk scans carry `skipLine` until the newline, including across appends.
Actual CLI continuation records are small bookkeeping records. Malformed lines
only hold resolution when they match `"type"\s*:\s*"continued-in"`; an unrelated
mention of the word does not. Valid continuation records with invalid targets
also remain unresolved. Partial tails remain buffered for a
later append; tail errors are recomputed rather than carried forward forever.
Candidate title/count enrichment runs only when traversal found candidates.
It uses the cached conversation groups and metadata; a failure logs one warning
for that lookup and returns the original candidates with null titles and no
counts, leaving traversal's unresolved and waiting-for-index evidence intact.

No transcript content is sent through the IPC, only candidate ids and activity
times.

A disk-present target without a cache row returns `waitingForIndex` with the
unresolved graph. Automatic restore uses this to show a waiting notice instead
of a continuation-choice notice. `markRestoreIndexingDone` reloads projects and
retries held continuation entries, including after the ordinary restore planner
has settled. If completion arrived during an in-flight resolution before it could
be held, that restore pass notices completion and performs the same retry when
it returns. Passes starting after completion do not schedule another retry.
It invalidates their startup lookup promises before resolving again,
persists the resolved id and active state, and consumes each retry once. A failed
project reload leaves retries available for the next completion event. A manual
open cancels automatic retry through `continuationRetryCancelled`; a remembered
automatic open does not. The separate `sessionOpenedOutsideRestore` guard keeps
its original behaviour: any open outside working-set restore cancels the planner,
including the automatic remembered open on a renderer reload. Entries still
ambiguous after indexing retain the sidebar-choice notice. Entries still unindexed
after the retry name that state and offer a manual sidebar retry.

## Exact project metadata effects (#474 A4b3)

The dormant backend in `src/main/projects/project-delete-writer.js` validates
exact host/path ownership before building effects. It archives all verified
retained parts/subagents while preserving app names, stars and name provenance,
or erases both `session_meta` and `session_meta_fields` for the selected IDs.
Historical metadata requires independent persisted linking evidence and never
creates cache rows. Retained transcripts can later reindex through the normal
cache/effects path with their archive/name/star metadata intact.

Both choices invalidate only selected cache/metrics/session-search rows and
continuation choices. Selected temporary search staging is cleared so an older
unfinished publication cannot recreate those IDs; other staged IDs and memory/
work-file FTS remain. Folder markers are removed only with exclusive ownership,
never by a broad folder cascade. Request-journal tables are outside this engine.
Computed effects retain the existing writer-revision guard; fencing new raw
producers belongs to A4b4. See [project-delete.md](project-delete.md) for the
settings refusal, separately prepared finalization and evidence boundaries.

## Accepted projection provenance (#719)

Build IDs and facts belong to the worker reply envelope, rather than its
session rows (#742). `getProjectsProjection()` returns `{ facts, removedInputs }`
for the latest direct cache build. The worker combines both builds into
`projection: { buildId, facts, removedInputs }`; `facts` maps opaque `scope|root`
keys to deciding inputs, shared by defaultProjects and allProjects. Session
rows carry no `projectionFacts`. Direct cache builds and worker builds return
equivalent session payloads.

Facts cover every observed top-level conversation, including plain foreground
rows, so later background transitions, splits and disappearances remain visible.
Subagent and plain-terminal rows contribute neither facts nor exclusion inputs.
The producer collects facts after background merging, resolving representatives
to canonical roots with a case-insensitive cache lookup. The shared
`indexProjectionFacts` helper indexes each proof's complete member set by opaque
scope and member ID; main and renderer use it when a representative differs from
the root. Main's archive/hidden-project assembly derives current exclusions from
this index without changing the accepted worker envelope. Renderer acceptance
replaces its index with the accepted envelope, retained for roster-only events;
obsolete replies cannot replace it. No facts are reattached to session rows.

Activity trace's paired `replyBytes.both` includes the shared projection envelope;
boolean replies keep their array contract and their byte counts cover that array.
The diagnostics logger still validates and compacts individual transition records
as before; transport compaction does not truncate the facts used for comparison.

The worker returns cloneable build provenance and current exclusion inputs for
archived, hidden-project and sdk-only rows. Main carries it through assembly;
renderer diagnostics compare complete allProjects membership and default-view
visibility. An archived row still in allProjects records visibility loss rather
than removal. Current proof reasons distinguish identity-lost and proof-invalid.
Logging-only build/roster revisions and task timestamps do not enter liveVersion.
Post-ACK freshness uses the actual committed writer revision; progress advances
only the DB baseline and never refreshes away changed live inputs.

## Atomic rename retries on Windows (#900)

`src/main/shared/atomic-write.js` exports synchronous
`renameWithRetry(src, dest, { attempts, delays, sleep, rename })`. It retries
only `EPERM`, `EACCES` and `EBUSY` on win32; other errors and platforms throw
immediately. The default five attempts sleep 10/30/100/300 ms (440 ms total)
using `Atomics.wait` on a `SharedArrayBuffer`. Options allow 1-5 attempts and
nonnegative finite delays with a total below 500 ms. Injected `sleep` and
`rename` support deterministic tests. The bound covers requested sleep time;
filesystem calls and OS scheduling can add wall-clock time.

Six publication sites use it: project-remap JSONL rewrites, remote-mirror
manifests, remote-transport full scp placement and range append,
schedule-runner enabled-state writes (including its injected rename), and
trigger-watcher result publication. Manifest temps are unique sibling files
using PID and UUID, replacing the shared `.tmp` name. All final-failure
handling remains with the caller: remap removes its temp and throws; manifest
removes its unique temp and throws; both transport paths remove `.part`, warn and
report failure; schedule returns `{ ok: false }` and removes its temp;
trigger logs, leaves its temp, deletes the trigger and still loses the result.
The one-shot legacy DB relocation in session-index-store is excluded.

The Windows integration test uses its own spawned PowerShell child holding
the destination through `FileShare.None`. The first rename starts the child's
50 ms release delay; retries must replace the file after a real sharing
failure. Cleanup releases the child, terminates only that child by PID if
necessary, and uses disposable files. Linux/macOS skip the Windows test;
platform/error-policy tests cover their immediate-rethrow behaviour with VM
platform injection. This validates a lock scenario, not its frequency in use.

## Project deletion writer boundary (A4b4)

### Project-list reads after deletion (#1103C)

The deletion reservation is temporary; the durable producer fence remains blocked
after commit until an explicit re-add. The query worker reads those fences in the
same transaction as rows and settings. Its cache context supplies a canonical,
host-scoped write predicate: reconciliation skips fenced folders before preparing
or refreshing them, and the empty-folder fallback does not emit their folder
metadata. Known, verified folder metadata avoids another transcript read; otherwise
the normal bounded cwd derivation resolves ownership. While blocked fences exist,
unresolved folders also skip reconciliation: the writer cannot admit their unowned
effects. Unrelated resolved folders before and after a deletion still reconcile.
An accepted completed reconciliation advances main's projectsReconciledAt, so the
next request respects the ordinary five-second interval. Explicit re-add enables
fresh producers again.

On PROJECT_EPOCH_STALE or DELETION_OWNERSHIP from effect publication, the client
discards that build and requests a fresh read-only snapshot. Progress failures
mark the build stale until its final reply; further speculative chunks are not
applied. The fallback skips reconciliation and records no effects, including
folder markers created during view construction. It preserves the retry budget,
caller deadline and reconciliation hard deadline. This fallback handles deletion
concurrent with a build; an already committed snapshot needs only one build.
Reconcile-bearing pending requests stay queued for their own writable dispatch
instead of inheriting readOnly. Effect-free replies use the ordinary read rule:
database-only drift is acceptable before and after apply, but live-input changes
still require a retry.
An independent later request starts normally and can bind a reopened epoch.
No old effect is rebound or replayed, and the writer's per-unit fence is unchanged.
Unrelated cached projects stay readable; this fallback does not promise to finish
their interrupted reconciliation. Filesystem watchers and later normal requests
retain their own indexing paths.

The query worker also excludes deletion-marked hidden identities canonically,
within their host scope and only while the snapshot's durable fence is blocked.
An explicit re-add clears that fence even if a differently spelled hide marker
remains; an obsolete marker must not hide the reopened epoch. Deletion stores a
canonical path while transcript paths
may retain Windows case, separators or an 8.3 spelling. Legacy non-deletion hide
semantics are unchanged. This filter uses the same settings snapshot as the rows.

test/get-projects-after-delete.test.js composes the shipped get-projects handler,
query worker/cache, client, deletion main/service, writer worker and real SQLite
fixture through plain Node and unwrapped filename-bearing VMs. It covers repeated
boolean/paired reads with one build each, reconciliation on both sides of a deleted
folder, the shipped acceptance timestamp callback, a fresh client, both effect
publication stages, an interleaved deletion and explicit reopen using the original
transcript path. Long and short TMP
spellings are exercised on Windows; no Electron or live UI behavior is claimed.

The internal completeProjectDeletion backend invalidates only manifest-owned
session rows, metrics, session search/staging and continuation choices. Retained
conversation metadata is archived with names/pins preserved; selected discard
erases both metadata and provenance. Memory/work-file search and physical files
remain. Final hide/offer/archive/registration/restore changes occur only with the
last sealed committed receipt. Interleaved writes seal a visible partial prefix.
Raw cache/search/metadata producer messages now carry worker-received project
epoch bindings through every chunk and the final staged-search publication.
Fresh reindexing is allowed after sealed partial, or after explicit re-add for a
committed deletion. Existing computed effects retain WRITER_STALE precedence.
ACK or positively reconciled committed status supplies exact invalidations to
the facade observer; main touched state and renderer pending saves remain A4c/d.
See [project-delete.md](project-delete.md) for ownership, recovery and budget limits.

## Project deletion renderer boundary (#474 A4d)

The sidebar and Settings share a full-preview token controller. Committed ACKs
remove exact tabs and pending/dormant restore entries; a renderer tombstone
filters saved sets and late restore continuations by session ID and path using
the deletion target's host for path normalization, as writer finalization does.
Saved restore entries have no host field, including for remote projects. The
tombstones are grouped by deleted project identity and cleared when that project
reappears in an accepted `cachedAllProjects` refresh.
Whole-global working-set, sidebar-width and Settings writes share a serial
chain, with a deletion generation checked after reads so stale snapshots cannot
resurrect hidden state. Busy controls are independent of the write block: writes
are held only during execute/state requests through application of the reply.
Unknown/partial outcomes and refresh failures release writes while retaining
their operation controls. Deletion drains prior submissions before planning and
again before execution. Dropped settings patches merge their latest values;
working-set retries read the latest tabs and restore slots. Release flushes each
once through the serial chain. A final flush retains its final flag and logs why
it was deferred, including when no reply arrives before exit.
Unknown outcomes reconcile without replay; historical committed receipts refresh
without closing re-added sessions. Execute/state rely on the backend's bounded
reply, preserving its operation ID instead of racing it with a renderer timer.
A state response without a state or NOT_READY releases busy controls and offers
an explicit check. See [project-delete.md](project-delete.md).

Settings fixtures that evaluate `settings-panel.js` load `saveGlobalSettings`
and `_persistChain` from `app.js`, and the deletion busy painter, its key helpers
and state from `sidebar.js`; they provide `cachedAllProjects`. Startup extraction
fixtures also provide the preload `onProjectDeleteRecovery` registration port.
These are shipped-source dependencies, not duplicate test implementations.
The shared global save merges unrelated current keys but removes legacy `chrome`
when the patch supplies `browserMode`, so merging cannot undo the Settings
panel's migration. Patches unrelated to Browser leave that migration untouched.

## Repository grouping for harness worktrees (#1137)

`derive-project-path.js` uses one layout list for `.worktrees`,
`.claude-worktrees`, `.claude/worktrees` and `.work-files/worktrees`.
It supplies the cwd collapse pattern, the moved-transcript scan gate and the
encoded-folder suffixes accepted for stored repository metadata. Collapse
accepts both separators and one optional trailing separator, requires exactly
one worktree name after the layout, and examines every matching ancestor,
retaining the outermost existing one even when an intermediate worktree is gone.
The worktree itself need not exist. Layout matching is case-insensitive only
on win32, including the moved-transcript gate and metadata suffix check.
This remains a path-layout heuristic, not a Git-registration check.

Local folder reconciliation refreshes metadata whose project path still
collapses to a parent, even if the index mtime has not changed. `refreshFolder`
then re-derives that metadata from verified transcripts. When the project path
changes, a targeted refresh expands to the whole folder so unchanged sessions
move together. Once migrated, matching parent metadata is reused normally.
Remote folder metadata retains its existing reuse policy.

Only the grouping identity changes. Transcripts and their recorded cwd are
untouched; `resolveSessionRealCwd` returns the verified worktree cwd for resume,
fork and Changes, and Touched retains its transcript-based cwd resolution.
The dedicated delete dialog and renderer worktree labels/icons are separate
follow-ups. Codex keeps its raw cwd in the cached row; the renderer receives
the collapsed identity as `projectPath` and the cached path as `cwd`.
Resume defaults therefore use the repository's sandbox and approval settings.
The projects builder uses a separate collapsed grouping path. Main uses the
source row's raw cwd on Codex resume/fork and the verified transcript cwd on
Claude resume/fork, refusing a deleted cwd instead of launching in the group.
The refusal calls it a worktree only when the missing cwd has a supported
worktree layout and differs from the requested project; otherwise it names
the project directory.

Archive, hide and delete entries retain their original keys. An entry for W
affects only sessions sourced in W, never the repository R's own sessions or R
as a whole (D1/D3). The pre-upgrade membership also restricts the runtime (D4):
entries for `.worktrees`, `.claude-worktrees` and `.claude/worktrees` apply only
to Codex within R's group; Claude already belonged to R when R existed.
When R is missing, path resolution leaves Claude grouped at W itself, so an
exact W hide/delete entry still hides that group, even with session evidence.
Entries for `.work-files/worktrees`
apply to both runtimes. Codex uses its raw cwd; Claude uses the source transcript
folder, carried as `sourceFolder` in the projects payload, or recorded cwd when
available. Claude's cached `projectPath`/projected `cwd` can already be R and
does not establish a worktree source. Folder matching accepts the exact encoded
W and nested supported worktree layouts; it does not accept a sibling whose
name merely starts with W. Encoding is lossy; arbitrary descendant paths need
recorded cwd evidence instead of a guessed decode.

Compatibility is computed at match time without writing a migration marker,
moving keys, or expanding the stored known-ID set (D2). R's archive counts a
regrouped session as known when its last activity (`modified`, falling back to
`created`) is at or before `archivedAt`; an undated regrouped session is known
on every listing. A genuinely newer unknown session still retires the archive.
Archiving R covers its worktrees, and a new session in a worktree reopens R (D5).
W archives filter only W sessions inside R. Hidden entries and delete tombstones
apply even with Show archived; host scopes and remote identity stay intact.
The common hidden matcher also supplies the exact main/renderer checks, without
normalizing a stored W entry into R. Legacy separate worktree groups retain
their existing hidden-repository marker behavior.

The writer retires the original R or W entry and leases both relevant identities.
Unarchiving either exact entry works. Schedule offers keep their original keys
and are collected onto the visible repository; re-enable/dismiss operate on each
original offer under its own lease and schedule root. Skipped retirement filters
only the corresponding source sessions. `test/archive-worktree-compat.test.js`
exercises these operations through the writer and production worker fixture.
Schedule unarchive normalizes registry candidates and the target once with the
schedule path normalizer, then passes identity normalization to the hidden-parent
check. The matcher must not case-fold those paths again using the host platform;
injected Linux/macOS comparisons remain case-sensitive on a Windows test host.
Restore and working-set persistence prefer indexed project identity to a saved
pre-upgrade W path. An unindexed continuation keeps the saved path rather than
inheriting the previous row's identity. Failed background restores retain their
saved slot and position; persistence also works when the session map is absent.
Hidden matching reads only runtime, source folder and raw Codex cwd, and does
not construct session evidence when the hidden list is empty. Descriptor-only
background sessions supply their raw cwd. Main projection diagnostics classify
rows removed through W as `hidden-project`. Remote root archives retain the raw
`host::` key for matching and retirement.
A null folder metadata path does not widen targeted refresh;
the existing truthy-path guard is covered by the grouping regression.

`test/harness-worktree-grouping.test.js` exercises the production modules with
disposable transcripts and the SQLite conversation-store fixture. It seeds
old exact worktree metadata with current mtimes, checks full/targeted refresh
and reconciliation through the sidebar payload, and checks byte-for-byte
transcript preservation. A filename-bearing VM executes only the shipped
launch cwd-selection block for resume/fork. `open-terminal-attach.test.js`
also executes the shipped IPC handler with a stub PTY boundary, checking cwd,
missing-worktree refusals and Codex pending-launch ownership. Neither loads
Electron nor launches a PTY. Mixed Claude/Codex fixtures cover existing and
deleted worktrees; nested migration checks zero transcript opens on the next
refresh and reconcile.

## Harness folders (#821)

Scan tests isolate Codex history with `test/fixtures/isolated-codex-home.cjs`
(#1150). Call it with the `node:test` module for file scope, or a test context
for fixture scope, before starting a scan. It creates an empty temporary
`CODEX_HOME`, restores the exact prior environment value (including absence),
and removes its directory in the registered teardown. Codex-specific fixtures
can populate the returned `home`; synchronous callback fixtures can call the
returned `restore` in `finally` instead of registering a test hook. Repeated
calls per context are supported. A module-level stack defers released outer homes until
inner homes have been released, so FIFO hooks on one context and nested
file/test hooks both restore in LIFO order; repeated restore calls are inert.
The `warm-start-1144` and `continuation-718` fixtures install it for callers.
The synchronous `warm-start-1152.scan()` also installs isolation with a finally
teardown, reusing a currently active disposable fixture home so prepared rollouts
remain visible. The guard checks every scan-bearing function in script fixtures,
including assignment arrows and object methods, and rejects scan tokens outside
functions unless the file installs isolation at top level.
The existing `isolated-home` fixture is schedule-specific and inspects Claude
projects in the original home, so scan tests do not reuse it.

`test/isolated-codex-home.test.js` guards direct scan entry points, synchronous
and asynchronous reconciliation, and projects-query/worker callers. Its AST
check requires file-scope isolation or isolation reached from every scan test
callback, including calls to local setup functions and shared fixture functions.
Importing a helper or only constants from a shared fixture does not count.
This is a bounded call-graph check, not control-flow or alias analysis. Explicit
exemptions carry reasons for mocks, source checks, pure transformations, and
child adapters whose guarded parents provide the inherited environment.
Real node:test hooks cover repeated calls and nested file/test lifetimes in
`isolated-codex-home.test.js` and `isolated-codex-home-hooks.test.js`.
When adding a scan caller, use the helper or a shared fixture that installs it;
do not add a guard exemption for a real scan. The regression witness uses a
disposable HOME/USERPROFILE with synthetic `.codex/sessions` rollouts and an
unset CODEX_HOME, never the developer's history. No production default changes.

A folder key with a harness prefix (`codex/2026/08/26`) belongs to a CLI whose
store is not `~/.claude/projects`; `harnessForFolder` (`src/main/harnesses/index.js`)
picks the adapter. `refreshFolder` dispatches such a key to
`refreshHarnessFolder(harness, folder)` before any continuation preparation:
it resolves the directory with `harness.folderPath` (null for a malformed key,
treated as vanished → `dropFolderRows(folder, { search: true })`), lists
transcripts with `harness.listTranscripts`, and re-reads a transcript only when
its mtime, size or external title (`harness.readSessionTitles()`) differs from
the cached row. Rows of vanished transcripts are deleted unless
`keepIfRunning` retains them ("A running session keeps its row" applies as
is); `setFolderMeta(folder, null, stamp)` records a null project, because the
folder spans projects. The stamp is `harnessFolderIndexMtimeMs` (directory
mtime, newest transcript mtime, and the harness's `titleIndexMtimeMs()` when
it has one), from `getTranscriptsIndexMtimeMs(folderPath, files, extraMtimeMs)`
in `folder-index-state.js`: it takes the transcripts the caller already listed
instead of enumerating them again, folds in the extra stamp of an index kept
outside the transcripts (Codex's `session_index.jsonl`), and returns 0 when
the folder is gone.

`reconciliationFolders` appends `harnessReconciliationFolders(metaMap)`: every
listed folder of every enabled prefixed harness, refreshed when its stamp
beats `cache_meta.indexMtimeMs`, plus every `cache_meta` key under the prefix
that is no longer listed, refreshed so its rows drop. Enabled, not available:
a harness whose whole sessions root vanished lists no folders, so every cached
folder under its prefix is refreshed and `refreshHarnessFolder` drops its rows
and search entries. The projects query worker runs this too, through the same
`session-cache.js`.

The cold scan (`workers/scan-projects.js`) walks the harness folders after the
Claude folders (not for a `folders`-restricted retry nor a remote mirror) and
posts the same `{type:'folder', result}` message, built by `readHarnessFolder`;
`writeScannedFolder` needs no change. A first scan of 707 MB / 234 rollouts
took 11.8 s in the worker on this machine; the per-folder stamp then costs
24 ms for 13 folders. Watching is `startHarnessWatchers()` in `main.js`: one
recursive `fs.watch` per prefixed harness root, events mapped to a key by
`harness.watchFolderKey(parts)`, debounced 500 ms, flushed through
`writer.refreshFolder(key)`. The writer's `prepareContinuationRefresh` finds no
linked continuation on these rows and is inert.

Kept as #821 required: the Claude cwd trust (#385) is not applied — a date
folder cannot encode a cwd — and the transcript's own cwd remains the cached
session's `projectPath`, for launch and ownership matching.
`buildProjectsFromCache` computes a separate `groupingPaths` map for local
non-project-folder harnesses, collapsing that cwd with `resolveWorktreePath`.
Project keys, folders, missing/hidden state and projection scopes use this
grouping path; the renderer session uses it as `projectPath` and exposes the
raw cached cwd separately as `cwd`. Existing Codex rows therefore
group immediately without a schema migration or transcript reindex. Remote
paths are not collapsed against the local filesystem. The
continuation rollup only sees rows whose harness has
`capabilities.continuations`; subagent rollups key on `parentSessionId`, which
these rows never have; project remap rewrites files under a Claude folder and
never touches a rollout, so a remapped project keeps its Codex rows under the
old cwd; delete refuses the row (see `cli-harnesses.md`). `cacheUpsert` now
writes `runtime` (`COALESCE(?, 'claude')` on insert, the stored value kept when
an upsert omits it) and `sessionFile` (kept when omitted); the statement is
prepared on first use so a readonly open of a pre-#820 schema still works.
