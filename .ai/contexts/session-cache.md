---
covers:
  - "archived-projects.js"
  - "cache-effects.js"
  - "db.js"
  - "derive-project-path.js"
  - "encode-project-path.js"
  - "file-lists.js"
  - "folder-index-state.js"
  - "fts-match.js"
  - "harnesses/claude.js"
  - "harnesses/codex.js"
  - "harnesses/contract.js"
  - "harnesses/index.js"
  - "jsonl-scan.js"
  - "local-transcript-activity.js"
  - "main.js"
  - "preload.js"
  - "project-remap.js"
  - "projects-worker-client.js"
  - "public/app.js"
  - "public/bridge-url.js"
  - "public/choice-dialog.js"
  - "public/dialogs.js"
  - "public/remote-activity-ui.js"
  - "public/remote-enrol-panel.js"
  - "public/restore-plan.js"
  - "public/session-activity-dom.js"
  - "public/session-activity.js"
  - "public/settings-panel.js"
  - "public/sidebar.js"
  - "public/stats-view.js"
  - "public/task-registry.js"
  - "public/utils.js"
  - "public/worktree-nesting.js"
  - "read-session-file.js"
  - "remote-activity.js"
  - "search-worker-client.js"
  - "session-cache.js"
  - "session-continuations.js"
  - "session-index-commands.js"
  - "session-index-store.js"
  - "session-index-writer-client.js"
  - "session-index-writer.js"
  - "session-name.js"
  - "src/main/changes/remote-touched-files.js"
  - "src/main/projects/last-known-projects.js"
  - "src/main/projects/project-delete-writer.js"
  - "src/main/remote/remote-attach.js"
  - "src/main/remote/remote-enrol.js"
  - "src/main/remote/remote-host-profile.js"
  - "src/main/remote/remote-hosts.js"
  - "src/main/remote/remote-index.js"
  - "src/main/remote/remote-launch.js"
  - "src/main/remote/remote-mirror.js"
  - "src/main/remote/remote-send.js"
  - "src/main/remote/remote-ssh-binary.js"
  - "src/main/remote/remote-stop.js"
  - "src/main/remote/remote-transport.js"
  - "src/main/remote/remote-watch.js"
  - "src/main/session-index/full-read-state.js"
  - "src/main/session-index/message-count.js"
  - "src/main/session-index/read-counters.js"
  - "src/main/session-index/session-refs.js"
  - "src/main/shared/atomic-write.js"
  - "src/main/shared/ipc-path-validator.js"
  - "src/main/shared/long-path.js"
  - "src/main/terminals/panel-terminal-target.js"
  - "src/main/terminals/pty-ops.js"
  - "src/main/triggers/trigger-actions.js"
  - "subagent-attribution.js"
  - "workers/projects-query.js"
  - "workers/scan-projects.js"
  - "workers/scan-session-titles.js"
  - "workers/search-query.js"
  - "workers/session-index-writer.js"
---

# Context: session-cache

**Purpose**: index every Claude session JSONL on disk, and every Codex rollout under `$CODEX_HOME/sessions` (folders `codex/...`, rows with `runtime: 'codex'`; see [cli-harnesses](cli-harnesses.md)), into a queryable SQLite cache so the sidebar renders without re-scanning `~/.claude/projects/` and so search is full-text. Watches the projects directory for changes and refreshes incrementally.

## Column-reconcile CI coverage gap (#869)

CI does not exercise the column reconcile (including `runtime` and
`sessionFile`) against `better-sqlite3`: dependency installation builds the
native module for Electron's ABI, so the real-store cases in
`hide-sdk-sessions.test.js` and `harness-schema.test.js` skip on Node 20 and
use the `conversation-store.cjs` fixture's `node:sqlite` fallback on Node 22.
Those runs cover the reconcile SQL through the fallback, but do not verify the
`better-sqlite3` driver path. CI workflows are unchanged.

## Pin storage and diagnostics (#1207)

Pins live in `session_meta.starred`, keyed by the full session UUID, independently
of the rebuildable `session_cache`. `session_meta_fields` keeps the latest
revision and source for each `(sessionId, field)`, including `starred`. Every
writable open checks for nullable `updatedAt` (Unix epoch milliseconds) and adds
it if absent, independently of `db_version`. The migration version remains 9;
databases already at a higher version keep that version.
Existing field rows retain null; new field revisions record wall-clock time.
No-op `setStarred` writes also refresh the revision and timestamp: `updatedAt`
means last write, not last value change. The `[pin]` log line records real changes.
Rekey copies the winning revision and its timestamp, including a legacy null.
Transcript-baseline repairs that retain a name revision retain its timestamp.
This table is latest-state provenance, not a history of earlier unpins.

The pin icon's `set-star` IPC resolves conversation part UUIDs and sends them to
the writer's `setStarred`. A background job has a short job ID used for attach
and a full `sessionId` identifying its current transcript. Continuation groups
connect that current UUID to the original conversation and earlier parts;
`conversationMeta` displays a pin if any part is pinned. The job ID itself is
not a metadata key. With an empty cache, a descriptor-only row reads metadata
at the descriptor's full session UUID. Without cached continuation evidence it
cannot infer an older conversation UUID. Background identity transitions call
`rekeySessionMeta(fromId, toId)` through the writer, copying metadata according
to revision precedence while retaining the source row.

Every actual star transition from `setStarred`/`toggleStar`, metadata rekey, or
project deletion's `eraseMetadata` goes through `recordPinChange` in the store.
It stages one line in a connection-local temporary table within the same
transaction. Rollback, BUSY retry and deferred savepoint units discard their
staged lines. `transact` uses cached SELECT and DELETE statements, skips the
DELETE when no lines were selected, drains them within the transaction and publishes them
only after commit. The worker sends `{pinChange}`; `session-index-writer-client`
writes it with the main process's injected `electron-log` logger to `main.log`:
`[pin] ids=11111111,22222222 0→1 source=icon`.
Only eight-character prefixes appear, never names or paths. Multi-part icon
writes list only changed IDs in one line; rekey lists source and target IDs and
the target's old/new value. Delete reports `1→0`. No-op values produce no line.
The log is diagnostic, not a durable audit journal: a process crash between
commit and log delivery can lose a line. No writable main connection is added.

`pin-display-1207.test.js` exercises the real sidebar projection and jsdom pin
icon for an empty cache, job-session-only metadata and conversation-only
metadata. All three pass without a renderer change. It rebuilds the projection;
it does not launch or relaunch Electron.

## Full-content observations (#1144 A1)

`fullReadStamp` is a nullable
JSON filesystem observation, not `fileMtime`, `fileSize`, directory mtime or a
completion timestamp. Format 1 records runtime, the relative transcript path,
decimal BigInt dev/ino/birthtimeNs/mtimeNs/ctimeNs/size, and dependencies. Claude
subagents include the sidecar observation or confirmed absence; Codex includes
the effective external title. Readers check the source before and after all
eager content/auxiliary reads and require bytes through the observed EOF. A
raced read proposes null; partial trailing JSON keeps existing parser semantics.
Claude certificates reuse the initial and final BigInt stats used by the
incremental indexes. Subagent metadata is read only after validating the agent
identity and before the final observation.

The shared Claude full reader covers new watcher rows, pinned-mtime size changes,
message-count recovery, filtered bridge rereads, scan-worker full/subset reads
and deletion-driven bridge promotion, including nested, legacy and workflow
subagents. Codex's full parser covers both harness scans and refreshes. The
unused main-side folder reader is not a publication path. Header/count/size,
touch, continuation and title/entrypoint backfills never advance the stamp.
Header refreshes clear it, including a project-path correction at an unchanged
source stamp and the no-summary merge, because the header replaces the full
read's display timestamp.
Message-count recovery's display-mtime override explicitly clears its candidate.

The writer facade separates candidates from durable certificates. It nulls
affected certificates before replacement and finalizes them only after cache,
metrics and staged search publication ACK. Finalization compares the folder
token and materialized row witness, protecting concurrent header overwrites.
Projects reconciliation effects use the same boundary. See
[session-index-writer.md](session-index-writer.md) for pending/seal semantics.

`SESSION_CONTENT_INDEX_VERSION` in `src/main/session-index/full-read-state.js`
versions parser, merge, metrics and search semantics independently of schema
migrations. The golden test parses the checked-in Claude golden fixture plus
bridge and Codex fixtures, canonicalizes filesystem witnesses and paths, and
compares SHA-256 with `CONTENT_GOLDEN_DIGESTS[version]`. Keep published ledger
entries immutable: covered output changes need a new version and digest. Extend
the corpus when parser changes introduce new semantics; a finite corpus cannot
detect every possible semantic change.
The golden digest parses a disposable LF-normalized copy of the Claude fixture,
preserving the basename. This makes its byte-sensitive output independent of an
existing CRLF working copy; `.gitattributes` alone does not rewrite that copy.
The golden test also pins every recorded ledger entry independently of the
current version lookup. Normalization is confined to the test fixture; production
certificates continue to observe actual source bytes.

`folder-indexed` diagnostics are emitted once after the folder writer response,
including its seal when applicable, with runtime/mode/reason, enumerated/read/
skipped/deleted/failed counts, read operations, actual body and auxiliary bytes,
scan/write durations and `ok`. Bridge rereads count again in operations/bytes,
but once in distinct files. Auxiliary cwd, sidecar and title bytes are separate.
No transcript text or absolute source paths are logged. Warm startup completion
says "Indexed session changes" for both CLIs; full population reports totals.

## Streaming full reads and stable failures (#1180, #1181)

The full Claude reader decodes each record once and passes the parsed entry to
`accumulateDailyMetrics` (#1192). It materializes metric buckets only after the
scan. Previously each line was parsed again by `extractDailyMetrics`, which
also copied all accumulated buckets for every line: O(lines × buckets), reaching
quadratic work when each line introduced a bucket. The exported raw-line metrics
helper retains its contract and shares the same accumulator. Cutoff, UUID and
signature filtering and the content-version golden output are unchanged.
`test/read-session-file-work-budget-1192.test.js` counts decodes and bucket
visits over disposable transcripts, including an incomplete tail, rather than
asserting wall-clock throughput. The large-history startup incident is not
fully attributed by this bounded parser correction.

Claude full reads use `jsonl-scan.scanLines` with 256 KiB chunks through the
observed EOF. Daily metrics accumulate as lines arrive. The reader captures
64-byte head/tail witnesses and the unterminated tail for both existing indexes.
Startup, refreshFolder and bridge rereads use the same parser. Lazy bridge
signature evidence also streams, bounded to the original read's byte length.
An unreadable or truncated source yields unknown (`null`) signature evidence,
never an empty list, so deleting or locking a bridge source between reading and
merging cannot fail its folder and cannot certify an over-count (#1189, see
"Bridge history divergence"). Neither
path materializes a whole-file UTF-8 string or an array of every line. For
ordinary-sized records, output semantics and the version-1 golden ledger stay
unchanged. The shared scanner caps each line at 64 MiB before
UTF-8 conversion, discards oversized records through the next newline, and
marks an oversized unterminated continuation as skipped. Claude, Codex, bridge
signatures and refresh message recounts share this rule. The cap shipped without
a content-version bump: a transcript with a line over 64 MiB that was indexed
before #1184 keeps its old count until its file changes or a forced rebuild
(accepted, negligible exposure, #1189). Metric buckets and
bridge identity evidence still depend on transcript content. The regression
injects a lower line cap. The whole-string regression uses 2 MiB locally with
an injected readFileSync limit; CI or SWITCHBOARD_TEST_LARGE_TRANSCRIPT runs
the real 600 MiB fixture and measures peak RSS, metrics, the tentative final
message and the complete-read stamp. Temporary files follow TMP/TEMP.

A deterministic transcript read/derivation exception (ERR_STRING_TOO_LONG,
RangeError, TypeError or SyntaxError) produces a separate negative
witness in `cache_meta.readFailures`, keyed by relative source path. It contains
the filesystem/dependency observation and an error code/type, never transcript
text. It is not a successful `session_cache.fullReadStamp`. Prior rows survive
with null content stamps; new failed transcripts do not create display rows.
Matching witnesses suppress startup retries across reopen; changed or removed
sources, forced rebuilds, content-version changes and configuration changes
invalidate them. `refreshFolder` (Claude and harness folders) retries a
witnessed source only when the refresh is targeted at it (`opts.files` names
it) or when the witness stamp no longer matches the file (`matchesFullRead`,
with the Codex title snapshot as dependency); it removes the witness after a
successful read. An untargeted refresh (folder-level watcher event, reconcile,
project add/unarchive) leaves an unchanged witnessed source unread: without a
cached row it is skipped, with one it takes the ordinary unchanged/header path.
That path never does a full read of it either: the size-pinned full read
(a growth under a preserved mtime) and the full read requested by a filtered
message recount are both skipped while the witness matches.
(#1189; before, every untargeted refresh fully reread every witnessed file).
Claude sidecars and Codex
effective titles remain dependencies. Transient I/O errors (including EBUSY,
EACCES, EPERM, EMFILE, ENFILE, EIO, EAGAIN), short reads and raced failures have
no durable negative witness. Only deferrals with read error codes enter the
in-run retry queue; changed-during-read, publication races and bridge-sibling
deferrals do not arm that queue. They remain eligible for filesystem reconcile
and the next startup. Legacy transient witnesses are ignored. A folder with only deterministic witnesses
retains its actual index mtime; only outstanding deferrals zero it. Publication
excludes a deterministic failure's bridge siblings too. A withheld sibling stays
deferred only when its source is gone or its file mtime/size differs from the
inventory row's `fileMtime`/`fileSize`, using the same `continuationMtime` conversion
and nullable-size rule as `refreshFolder`. Do not compare derived row fields or
full-read stamps: header refreshes set `modified` to the file mtime and clear the
stamp, while an unreadable predecessor can change merge attribution, message
counts and continuation indexes without changing the sibling file. Unchanged
siblings leave `filesDeferred` at zero, preserve the real folder mtime, and let
bridge repair complete so the next startup does not invalidate the full index.
A sibling withheld by a persistent failure witness is still fully reread at
every startup while its full-read stamp stays null, at the same cost as before
this change. The unchanged-sibling metadata check runs only for groups containing
a failed source; any stat error keeps the sibling deferred without failing the folder.
Changed or deleted siblings keep the mtime at zero until reconcile publishes or
removes them; later startups then converge on the updated file metadata. Groups
with transient failures or read races remain deferred, including their siblings.
Publication checks contain one stamp per source.
Directory and title-snapshot failures
still fail or replan the scope.

The scan worker sends one diagnostic per failed or deferred source in a folder
attempt, including transient I/O, short reads and missing full-read stamps,
separately from durable negative witnesses. Main adds publication races and logs
each source once after replan checks, even if the writer subsequently fails, at warn as
`[index] read failed folder=<key> file=<basename> size=<bytes> error=<code|type>`.
Missing stamps use `changed-during-read`; main-side races use
`raced-before-publication`. Sources withheld only by bridge-group expansion use
`bridge-sibling`, at either stage, without claiming that their files changed.
Members of a group whose bridge signature evidence could not be re-read use
`bridge-evidence-unknown`; it is a read error, so it arms the in-run retry queue.
Subagent names include their parent session ID:
`file=<parentSessionId>/agent-<id>.jsonl`. The size is the pre-read observation
(or the checked stamp for a publication race, zero if unavailable); no absolute source
path, transcript content or exception message is included. Diagnostics are
emitted even when subsequent publication fails. Intermediate stale attempts do
not duplicate warnings; if the second replan is also stale, its read errors are
logged before the folder fails at the replan limit. Unchanged negative witnesses
do not log again because their bodies are not retried. Read/failed counters remain
truthful even when the folder publishes successfully; `filesDeferred` separately
counts deferred sources after main-side validation. All startup publications
can seal their folder version/configuration; deferred or failed existing rows
remain uncertified. A failed writer ACK still leaves conservative pending state.

## Deferred retries and durable partial progress (#1193)

A successfully published startup folder may still contain deferred sources.
The coordinator collects folders with retryable read errors separately from
publication failures and retries the union through the
existing single-flight population timer. Successful publication still completes
initial population and permits Projects reconciliation (#1185). It no longer
discards the deferred retry scope. Delays are 30 seconds, 120 seconds and 600
seconds after each completed attempt; retries stop after those three attempts.
Automatic callers respect backoff. Exhaustion after a successful population
clears retry state and admits later non-forced populations; failed populations
retain their exhausted latch. Force resets both, and shutdown
cancels the timer. A source that remains inaccessible cannot be guaranteed to
recover during the run, but each folder with a retryable error participates in
each scheduled attempt. Live-write deferrals remain uncertified for reconcile
or the next startup and do not arm a timer. Stable deterministic negative
witnesses and their bridge siblings do not arm a timer either; withheld siblings
remain deferred so that reconcile does not skip their folder.

Each scoped retry sets `populatePromise`, so `isIndexingFinished()` is false
during it. A Projects reconcile requested then is dropped by the current
`main.js` get-projects handler: it waits on population and clears
`projectsReconcileAfterPopulate` on success. This limitation also affects a
successful partial retry. A subsequent Projects request becomes eligible for
reconcile after the five-second throttle; withheld sources must therefore keep
their folder's mtime at zero until they are accounted for.

Partial progress already persists through the existing folder version/configuration
seal, per-row full-read certificates and negative witnesses; no new journal or
schema is needed. Effects and certificate ACKs still precede sealing. A deferred
row has a null certificate, and an unindexed failed file is rediscovered through
enumeration. Reopening selects these sources while keeping certified neighbors.
For an uncertified Claude subagent, selection resolves its persisted session ID
against the enumerated, classified relative paths. Exactly one matching path
allows a subset retry without treating that identity as a successful read.
Missing or duplicate identities still force conservative full validation;
configuration/version changes, explicit rebuilds, bridge dependencies and unknown
writer outcomes retain their existing broader-validation rules. A true ambiguous
layout therefore cannot promise a single-file reread without weakening safety.

## Codex exclusions across warm starts (#1195)

A rollout yielding no session used to have no persisted freshness evidence:
empty files, malformed-only JSONL, missing cwd/metadata or user prompt, and
subagents were selected as changed again on every startup. The Codex worker
now stores a tagged negative observation `{ stamp, excluded: true }` in the
existing `cache_meta.readFailures` envelope. The exclusion has no error code,
is not a failed read or a session content certificate, and creates no display,
search or metrics row. Only Codex callers accept these tagged observations;
Claude's failure selection is unchanged. No schema/content version changes.

Completed null parses reuse their stable observation. Header-only subagent
exclusions compare the worker's initial observation with the source after the
header read, retaining the 256 KiB read bound. Both enter the ordinary source
checks and writer publication boundary. Filesystem identity, size, nanosecond
mtime/ctime and effective title must match before an exclusion can skip a
subsequent read. A changed file is reclassified, even with a pinned mtime; a
removed file loses its marker. Force, content-version and configuration changes
invalidate these observations along with other negative observations. A retained
existing session row still requires reading/deletion rather than being silently
kept behind an exclusion marker. Explicit folder refresh retries excluded files
and preserves their markers until a session is produced; startup validates any
remaining markers against the current source.

The SQLite reopen regression `test/codex-warm-exclusions-1195.test.js` reproduces
two consecutive unchanged warm starts for five exclusion shapes, subsequent
conversion to a real session, invalidation, removal and prior-row deletion.
Controls establish that exec rollouts already persist hidden-but-certified rows,
deterministic parser exceptions already persist error witnesses, and an append
during a read defers once then settles after a stable retry. These synthetic
fixtures do not identify the maintainer's unavailable real rollouts.

## Local warm startup (#1144 A2, #1152 Codex)

`populateCacheViaWorker` remains the single-flight coordinator for startup,
manual rebuild, repair and bounded retries. It captures rows, folder baselines,
metadata and per-file continuation generations under a read-checked writer
revision. The scan dispatcher always supplies an explicit `folders` array and
passes the snapshot through `workerData.startup`; the scan worker never opens
SQLite. Existing remote `fileSubsets` callers keep their explicit subset API.

Inside the worker, selection enumerates filesystem and cached Claude folders,
derives project paths afresh (including `resolveWorktreePath(meta.projectPath)
!== meta.projectPath`), and compares complete observations and sidecars. Cold or
interrupted population, empty cache/search, content version/configuration
changes and rebuild force full validation. Missing baselines, pending seals,
repair and changed paths force the affected folder. Configuration changes
durably invalidate local baselines, including disabled providers, before work;
disabled providers retain rows and perform no transcript I/O. A force admitted
during a warm scan queues one full follow-up. Repair markers clear only after
accepted publication. Configuration changes during work discard stale results
and coalesce a full follow-up.

Eligible folders use the existing subset reader with complete existing rows.
An empty selection emits an unchanged result. Changed/deleted bridge members
expand their old and new dependency groups through the existing merge helper;
suppressed physical mirrors without rows may be reread. Enabled Codex days use
a separate strict startup reader, including Claude-disabled startup. Its union
includes cached-only days after a day, year or entire sessions root disappears.
Disabled Codex never enters enumeration or title loading. Missing Codex folder
reconciliation also remains in `harnessReconciliationFolders`.

Codex source identity combines the validated date key and rollout filename UUID
under the current configuration's sessions root. A cached absolute sessionFile
is checked against that root and the stamped basename, never used as permission
to read a previous CODEX_HOME. Invalid or ambiguous source witnesses force
conservative reading; duplicate filename UUIDs within or across days force all
affected days through the full day route, including during scoped replans.
A null legacy fileMtime forces reclassification even with an existing stamp.

The strict reader captures one coherent external-title snapshot per worker run. Missing title
indexes mean empty titles; unreadable, short or raced reads fail the scope.
Certificates must explicitly contain the current effective title. A title delta
reads only affected rollouts in full; unrelated title changes leave bodies
skipped. Worker and main recheck the title observation, including empty subsets,
and stale worker or main-side results are collected until worker completion for
one scoped replan of all stale days (at most two retries). A changed coherent
snapshot requests a replan, while an unreadable or incomplete snapshot fails
the scope. Claude results publish normally during either case. Cached-name repair
uses the same source and naming fences without promoting AI titles to user names.

Every Codex result has projectPath null and the full reader's index watermark,
including the title index mtime. Startup reads finish intentionally excluded
rollouts only when a prior row might need deletion. Unindexed subagents stop
after the metadata header (at most one 256 KiB chunk per scan), without creating
a content certificate or a deferral. Stable exclusions now persist the source
observation as described above (#1195). Deferrals use filename UUIDs, leave the watermark zero and retain pending
state. Exec sessions remain indexed and certified; hiding remains a projection.
Warm completion says "Indexed session changes" rather than reporting replaced
rows as the total history size. The full-population flag, including a forced
rebuild on a warm DB, selects totals. Body and auxiliary counters remain actual reads;
the title cache attributes bytes only to the folder that performed the read.
Session totals share a per-folder publication count across scoped replans:
a successful retry replaces that folder's previous count instead of adding it again.

Strict inventory distinguishes confirmed ENOENT/ENOTDIR from incomplete or
inaccessible scopes. Harness enumeration failures retain cached days and the
harness prefix as failed scopes for retry and never
prevent Claude publication. Failed scopes authorize no deletions. I/O and short
body reads fail the day; a raced body read publishes a deferral.
A stable complete parse yielding no row deletes the old
row; a failed or raced read retains it. Missing paths are checked again before
publication. Live rows remain until release, which removes cache, metrics and
search together. After a gone folder's publication is sealed, a writer-queued
cleanup removes its folder metadata only if the folder is still absent and no
retained rows remain.

Null subagent parses retain the reader's initial sidecar observation and compare
it after parsing, including zero-byte files, missing sidechain flags and empty
content. A stable null parse is skipped/deleted; a sidecar race stays deferred.
An unresolved or budget-exhausted cwd uses the full-scan folder drop, including
removal of `cache_meta` and the once-per-folder rejected-cwd warning. Live-row
retention still applies to that drop.

Every parsed file is checked again after sibling/bridge reads and before
publication. Raced files defer their dependency group. An ordinary parsed row
publishes its read content and metrics without a certificate if no newer row
has replaced the inventory row; existing bridge groups remain untouched.
The header-only watcher can update subsequent counts but does not include bytes
appended after that full read in search or token metrics. Its null row stamp
forces that source's full read on the next startup. When deferral converts a full
scan to a subset, vanished inventory rows are still deleted unless deferred.
Stable neighbors publish normally. After acknowledged effects and certificates,
startup seals the folder version/configuration even with deferred sources (#1181).
Only those sources keep null row stamps, so the next startup selects them rather
than rereading their stable neighbors. A newly uncertified header row changed since selection is also
deferred instead of repeatedly invalidating the folder. Deferred generations
clear only after an accepted writer ACK and cannot clear newer observations.
Accepted non-deferred paths clear and their name derivation runs even while
another source remains deferred.
A zero folder marker alone never forces full reading. Watcher and reconciliation
still discover new and changed sessions in a repair-marked folder; neither
clears its repair marker nor seals it. Parsed results rejected as stale are resnapshotted on bounded
retry, never blindly replayed. A stale folder is selected again within the same
population, with at most two fresh folder attempts; unrelated folders are not
rescanned. Retry snapshot failures remain scoped to their folder so later
folders can publish. Shutdown prevents new retry workers and terminates admitted
retry workers through the same registered scan-worker set. Population has no
wall-clock deadline. Folder writer commands use payload-scaled deadlines;
a retry preserves durably certified matching rows from an interrupted
publication in the same writer lifetime (see session-index-writer.md, #1135).
The retry still re-enumerates and validates sources; it does not claim to skip
transcript parsing on a forced/cold retry. Explicit remote/subset scans
retain the ten-minute ceiling. Population returns `{ok,...}`; initial completion,
Projects reconciliation time and continuation-choice sweeping require success.

Filesystem freshness and name freshness are independent. The additive
`session_name_derivation` table records metadata revision/value/provenance and
collision state. Unchanged bodies with a stale witness get title/name repair
using existing user-name precedence; collision suppression stays pending.
Startup submits name derivations in one folder batch. Each row's effect and
witness certification share a bounded worker unit, checking the body stamp and
metadata witness. Matching name certificates skip main-thread transcript stats.
Deleting a session removes its name certificate through a database trigger.
Neither name repair nor certification advances the body certificate. Unchanged
titles are not rewritten. See the writer context for fencing.

Tests use a same-filesystem-tree, two-store oracle over all persisted session
columns, metrics, logical FTS content/MATCH, user metadata/provenance and folder
seals. It includes continuation, worktree, bridge, subagent/workflow, header-only
refresh and Codex title changes. Read counters measure actual returned bytes,
including repeated bridge reads; failures retain completed byte accounting.

Manual `rebuild-cache` calls `populateCacheViaWorker({ force: true })`. A forced
scan clears failed-folder retry scope and backoff, including an exhausted retry
budget, and scans all projects. Concurrent callers still share the in-flight
scan; automatic `get-projects` calls retain the failed-folder retry policy.

The #380 S1b1 `session_requests` and `session_request_commands` tables are
data-dir-lifetime journals, not rebuildable cache. Cache schema migrations,
folder/session/search deletion, metadata removal and #474 project-deletion
receipt trimming must leave ownership tombstones, consumed result bytes and
conflict receipts intact. They have no cache/meta foreign keys. Readonly
pre-migration connections do not require these tables; authoritative outcome
queries use the ordered writer, never the readonly cache snapshot. See
[session-index-writer.md](session-index-writer.md) for the journal ports,
receipt/revision transaction and NORMAL durability boundary.

## Search

Issue #1255.


`fts-match.js` holds the whole session query, so the search worker
(`workers/search-query.js`) and the main-thread fallback (`searchByType` in
`session-index-store.js`) run the same code: both call
`createSessionSearch(db)` on their own connection.

- **Terms.** The query is capped at `FTS_QUERY_MAX_CHARS` (48), split on
  whitespace, and each term loses a leading `#` or `!`. Terms of fewer than 3
  characters are dropped, and the rest are quoted and joined with `AND`:
  `PR 1243` becomes `"1243"`, which matches "PR #1243". With the trigram
  tokenizer a quoted term of 1 or 2 characters matches no row at all
  (measured on SQLite 3.54: `"PR"` → 0 rows, `"PR" AND "1243"` → 0 rows), so
  keeping it would empty every query that contains one. A query made only of
  short terms has no FTS expression. Titles only wraps the terms as
  `title:("a" AND "b")`.
- **Id fast path.** `idLookupTerm` accepts one token: a full UUID, a hex prefix
  of 6 to 36 characters holding at least one digit (so `facade` or `decade`
  never take it), an `agent-` id, or a `sub:` id. It runs two range lookups,
  `sessionId` on its primary key and `agentId` on `idx_session_cache_agent` (created after the column repairs, so
  a pre-subagent database migrates first),
  and its rows come first; FTS hits follow without duplicates. Id rows carry
  `idMatch: true` and no snippet.
- **Snippets.** The query keeps `snippet(search_fts, 1, …)`, the body column
  (a title-only hit shows the body's opening, unmarked). The renderer keeps them in `searchSnippets` and
  `appendSearchSnippet` (`public/sidebar.js`) shows one line under the row,
  escaping everything except the `<mark>` pairs.
- **Enter and the refresh button.** Enter runs `runSearchQuery` at once over
  the current index. Only the refresh button calls `rebuildCache()` (a forced
  re-read of every transcript, several minutes on a large
  `~/.claude/projects`) before searching again. Nothing else relied on Enter
  rebuilding. Between full reads, the watcher's header refresh brings the refs
  of appended lines into the index (below), not their text.
- **Where hits are.** A subagent group holding a hit opens for the search
  (`holdsSearchHit`), without touching the stored expanded set. While a search
  is active every group's caret and container carry `data-search-open`, and
  the morphdom callback in `renderProjects` does not carry the previous state
  onto a node that has (or had) the flag: an already-rendered collapsed group
  opens, and its saved state returns when the search ends. A caret click
  during a search is recorded in `searchGroupChoices`, keyed by group and
  reset when `searchMatchIds` changes, and wins over the hit on every
  re-render; it never writes the saved expanded set. Hits whose ids
  are in no listed row (SDK sessions hidden by `hideSdkSessions`, hidden
  projects, a disabled CLI) are counted in `#search-status` as "N matches in
  hidden sessions". **Show them** sends those ids to `search-reveal-hidden`;
  `main.js` keeps them (a `sub:` id as its parent) in `searchRevealedIds`, the
  projects build treats them like open sessions in `hiddenSdkSessionIds`, and
  the renderer reloads projects and searches again. The reveal is dropped
  when the query changes, the search is cleared or the tab changes; the
  setting is never written. Only SDK-hidden sessions can be revealed: hits in a
  hidden project stay counted, without a second button. No hit at all shows
  "No sessions match".
- **Refs.** Every session's search body ends with a bounded list of
  identifiers taken from the whole transcript — see
  [ADR 0006](../../docs/decisions/0006-search-refs.md).
  `src/main/session-index/session-refs.js` extracts `#N` and `!N` (2 to 6
  digits), GitHub and GitLab PR/MR/issue URLs (normalised to `#N` or `!N` plus
  `owner/repo#N`), and full UUIDs other than the session's own, from user and
  assistant text, `tool_use` inputs and `tool_result` text; Codex rollouts
  contribute message text, tool calls and tool outputs (`function_call_output`,
  `custom_tool_call_output`). The working set keeps at most `REFS_MAX_ENTRIES`
  (2048) refs during a read, dropping the oldest. The list is newest first,
  deduplicated, at most `REFS_MAX_CHARS` (4096), appended after the text as
  `\n[refs] a b c`, and the text is cut first so the body stays within
  `SEARCH_BODY_MAX_CHARS` (32768). A full read rebuilds it. The header-only
  refresh of an existing file passes an `onEntry` callback to
  `readMessageCount`, which already scans the appended lines; the refs found
  there go out as an `upsertSearchEntries` entry with `refsMerge: true`, which
  the store merges into the existing body (`mergeSearchRefs`) and the writer
  worker applies as one unit. A session with no search row yet is skipped
  until its full read. The body text itself stays as stale as before between
  full reads.

## Key files

| File | LOC | Role |
|---|---|---|
| `session-index-store.js` | ~1270 | SQLite (better-sqlite3) schema + prepared statements, opened writable only by the writer worker ([session-index-writer](session-index-writer.md)). Owns `session_cache`, `session_meta`, `cache_meta`, `settings`, `search_fts` (FTS5 + trigram tokenizer). |
| `db.js` | 30 | Main's readonly connection: `openSessionIndexStore({ readonly: true })` plus a settings mirror. It re-exports the store's whole object, but only its readers are usable: a mutator called through it fails on the readonly connection. |
| `session-index-writer.js` / `session-index-writer-client.js` / `workers/session-index-writer.js` | ~600 / ~275 / ~290 | The only writer: the command facade main and `session-cache.js` call, its worker client, and the worker that owns the writable store (see [session-index-writer](session-index-writer.md)). |
| `session-cache.js` | ~2070 | Indexer + watcher. Reads `~/.claude/projects/<folder>/*.jsonl` (+ subagents subdir) and, through the harness adapters, Codex rollouts; populates rows, emits projects-changed events. |
| `read-session-file.js` | ~840 | Streaming JSONL reader. `readSessionFile()` (full) + `readSessionDisplayHeader()` (256 KB / 500 lines of head plus a 256 KB tail for titles). |
| `encode-project-path.js` | ~60 | `/path/to/project` → `-path-to-project` folder name. Mirrors Claude CLI's encoding. |
| `derive-project-path.js` | ~310 | Inverse: read `cwd` field from JSONL, derive original projectPath. **Collapses worktrees back to parent repo** via `resolveWorktreePath`. |
| `workers/scan-projects.js` | ~510 | Scan worker behind `populateCacheViaWorker`: one message per folder, plus the warm-startup mode (`workerData.startup`, see "Local warm startup"). |
| `projects-worker-client.js` / `workers/projects-query.js` | ~215 / ~130 | `get-projects` off the main thread (see "Projects query worker"). |
| `workers/scan-session-titles.js` | ~15 | Bounded header reads that backfill session names (see "Session names and transcript refreshes"). |
| `jsonl-scan.js` | ~80 | Chunked line scanner (256 KiB chunks, line cap) used by full reads. |
| `src/main/session-index/full-read-state.js` | ~175 | Content index version, read witnesses, deterministic read failures and startup deferral helpers. |
| `src/main/session-index/message-count.js` / `read-counters.js` | ~60 / ~65 | Shared message-count predicate; byte and read counters for the per-folder diagnostics. |
| `cache-effects.js`, `folder-index-state.js` | ~80 / ~50 | Projection-effect recorder; folder and transcript index mtimes. |
| `src/main/projects/last-known-projects.js` | ~145 | Persisted last sidebar payload (`get-last-known-projects`); documented in [ipc-bridge](ipc-bridge.md). |
| `fts-match.js` | ~85 | The whole session search query (`createSessionSearch`, `buildFtsMatch`, `idLookupTerm`), shared by the search worker and the store's fallback (see "Search"). |
| `workers/search-query.js` | ~70 | Read-only search worker, so a query never queues behind a scan. |
| `src/main/session-index/session-refs.js` | ~95 | Search body refs (`collectRefs`, `mergeSearchBodyRefs`; see "Search" and ADR 0006). |
| `session-continuations.js` | ~260 | Continuation ids, stamps and the continuation index (see "Continuation rows (#564)" and "Continuation index (#518B)"). |
| `subagent-attribution.js` | ~45 | Which transcript path is a root, subagent or workflow agent (see [subagent-observability](subagent-observability.md)). |
| `harnesses/` (`index.js`, `claude.js`, `codex.js`, `contract.js`) | | Per-CLI adapters: folder ownership, transcript paths and Codex rollout reading (see [cli-harnesses](cli-harnesses.md)). |

## Public surface

The store's API (`session-index-store.js`). `db.js` opens it readonly, so main
reads through `db.js` and every mutator below runs only in the writer worker,
reached through the writer facade (`session-index-writer.js`). `session-cache.js`
receives as `ctx.db` the recording adapter of `cache-effects.js`, which
`writer.initializeCache` passes; its writes reach the writer, not `db.js`.

- **Sessions**: `getAllCached`, `getCachedByFolder(folder)`, `getCachedByParent(parentSessionId)`, `getCachedSession(sessionId)`; writer only: `upsertCachedSessions(rows[])`, `deleteCachedSession`, `deleteCachedFolder`
- **Meta**: `getMeta`, `getAllMeta`; writer only: `setName`, `toggleStar`, `setStarred`, `setArchived` (session-level user state)
- **Folder meta**: `getFolderMeta`; writer only: `setFolderMeta(folder, projectPath, indexMtimeMs)` — tracks index freshness
- **Search**: `searchByType(type, query, limit, titleOnly)`; writer only: `upsertSearchEntries`, `deleteSearchType/Session/Folder`
- **Stats**: `getDailyMetrics()` — `session_metrics` grouped by message date, returns `[{date, messageCount, toolCallCount, tokens, sessionCount}]` (the Stats tab's heatmap and daily bars, through `buildStatsFromDb` in `main.js`); also `getDailyModelTokens`, `getModelUsage`, `getTotalCounts`.
- **Settings**: `getSetting` (from `db.js`'s mirror); writer only: `setSetting`, `deleteSetting`
- **Misc** (writer only): `touchCachedModified(sessionId, modified, fileMtime = modified)` — one UPDATE of the two columns `modified` and `fileMtime`, cheap

From `session-cache.js`:

- `init(ctx)` — wire main process → cache (mainWindow ref for IPC events)
- `refreshFolder(folder, opts)` — opts `{files: Set<string>}` for targeted refresh (watcher payload). Defaults to full folder walk. Returns a boolean indicating a sidebar-relevant change, after computing the cache writes; the writer facade resolves it after those writes are acknowledged.
- `populateCacheViaWorker({ force } = {})` — initial scan / re-scan; resolves `{ ok, error? }` and shares one in-flight promise (a forced call during a non-full run queues one forced follow-up). On a warm start the worker runs in startup mode instead (see "Local warm startup"). The worker (`workers/scan-projects.js`) streams one `{type:'folder', result, current, total}` message per on-disk folder (plus a final `{type:'done'}`) instead of buffering the whole tree, so each folder is written to the DB and pushed to the renderer as soon as it's read — a large history no longer leaves the sidebar empty for the entire scan.
- `buildProjectsFromCache(showArchived)` — produces the sidebar payload (sorted, grouped by project, missing flag computed here). It also injects every live plain-terminal PTY from `activeSessions` as a synthetic row, so a terminal sorts among the cached sessions even though it has no JSONL; the row's `summary` is the hard-coded string `Terminal`, which is what the sidebar displays — the renderer's own session object is never the one shown. A panel shell is a plain terminal too and is excluded here by `isPanelShellSession` (`src/main/terminals/panel-terminal-target.js`); see `.ai/contexts/panel-terminal.md` for the full list of places that have to skip one.
- `notifyRendererProjectsChanged(cause)` — structural pushes use a 1.5s leading-edge/trailing throttle; activity-only pushes coalesce for at least 30s.
- `sendIndexingProgress()` (internal) — emits the `indexing-progress` IPC event, gated on `coldStart` (captured once at the top of `populateCacheViaWorker()` via `!isInitialScanComplete()`) and throttled to ~4 events/s (the first event and every `done:true` always pass). Feeds the renderer's first-run banner; see `.ai/contexts/ipc-bridge.md`. A `done:true` payload carrying `error` keeps the banner visible with the failure message instead of hiding it.

From `derive-project-path.js`: `deriveProjectPath(folderPath, folderName, opts)`, `resolveWorktreePath(cwd)`.

## Watcher notification rules

The local projects watcher awaits `writer.refreshFolder` for existing dirty
folders and `writer.dropFolderRows` for vanished folders. `refreshFolder`
returns true for structural changes, `'activity'` for activity-only changes,
and false for unchanged rows. Pending bridge repairs invalidate the full-index
seal but still allow incremental discovery. Every folder is
processed even after an earlier one changed. Structural changes take priority
over activity when a flush includes both classes. Added/deleted rows,
changed folder project paths and removal of cached empty projects return true;
rows retained for a running PTY are still preserved. The comparison reuses the
refresh's existing folder rows and compares only the final upserts, avoiding
an extra folder query or a complete projects build on each event.

Compared cache fields: `sessionId`, `folder`, `projectPath`, `summary`,
`firstPrompt`, `created`, `slug`, `scheduleSlug`,
`aiTitle`, `customTitle`, `parentSessionId`, `agentId`, `subagentType`,
`description`, `bridgeSessionId`, `mergedIntoSessionId`, and SDK membership
derived from `entrypoint`. Compared metadata: `name`, `starred`, `archived`,
`nameSource`, `nameRevision`. Empty optional values are normalized.

Workflow agents (#875) also carry nullable `workflowRunId`, reconciled with
`cols.has` without reindexing and included in the structural field comparison.
The shared `subagent-attribution.js` classifier admits their five-part
relative paths while excluding journals and unknown depths. The cold walker
and targeted readers skip symlinks/junctions at every workflow path segment
from the parent to the run directory. Full and header
reads preserve the run id, so `resolveJsonlPath` maps each synthetic child id
back to the same cached file without rereading its body every watcher flush.
The projects payload includes the run id and a run title cached across builds
by snapshot path, mtimeMs and size from `<parent>/workflows/<run>.json`, falling
back to the id. Snapshot changes route through the debounced watcher to a
projects notification without refreshing transcripts or widening pending targeted
scans. The watcher compares titles observed in snapshot events and suppresses
repeat notifications when only status changes; the first event has no known
title baseline and notifies. Deleted snapshots retain the run id as the baseline
and notify when the title changes or no baseline exists, including after
folder-scope pruning in the same flush; repeated deletions remain quiet.
The run-id baseline is retained only while the project folder exists, so an
ENOENT in a folder-removal flush cannot repopulate that folder's title map.
Partial JSON preserves the last title.
Folder-scope pruning precedes snapshot reads, keeping titles read in the same
flush as the baseline for later status-only events.
Local reconciliation runs at startup and on
projects requests (throttled to five seconds). It stats each root `agent-*`
candidate once and forces a full folder refresh only if its root JSONL is
missing, regardless of index freshness. Repair clears the condition; legitimate
legacy root files never trigger it. Remote subset scans remove an old root
`agent-<id>` row when processing a workflow transcript's upsert or deletion,
provided the root file is absent from the mirror. Existing root files are
preserved even outside the subset. Deletion and regrouping use existing writer effects. See
[subagent-observability](subagent-observability.md#workflow-agent-transcripts-875).

These are the inputs to `buildProjectsFromCache` and
`mergeLocalBackgroundSessions`: they determine names, timestamps, message
counts, schedule/slug and parent grouping, archive/SDK visibility, bridge heads
and merged members. The sidebar displays those results in `buildSessionItem`,
`buildSubagentItem` and the schedule groups. Folder `projectPath` also determines
empty project entries. For local top-level rows, continuation comparison keeps
only the graph's effective state (absent or empty, unusable, or normalized successor IDs):
`format`, `complete`, `unresolved`, `ids`, and validity of `mtime` against
`fileMtime`. Index byte offsets, stamps, heads and tails are ignored, as are
`textContent`, daily metrics and folder index freshness.

Activity fields are `modified`, `fileMtime`, and `messageCount`. Cache writes
and freshness checks remain immediate, including the mtime-only fallback after
a failed header read. A flush changing only these fields requests cause
`activity`. `ACTIVITY_NOTIFY_MIN_MS = 30000`, next to
`NOTIFY_THROTTLE_MS = 1500`, delays the first activity-only emission by 30s
and coalesces subsequent activity without restarting the timer. Structural
notifications retain the 1.5s leading/trailing throttle; any emission satisfies
pending activity and clears its timer. The timers are unref'd and cleared on
producer shutdown, which also prevents new notifications.

`modified` drives sidebar recency ordering, day filters, group recency and
subagent preview selection; sidebar/group/grid-card labels use `formatDate`
(just now, whole minutes, hours, days, then a date). Sidebar time labels already
tick every 30s. The resume guard also includes the cached ISO timestamp in its
confirmation text. `messageCount` appears as an exact integer on session and
subagent rows; header refreshes update counts using a persisted append cursor.
No session `fileMtime` renderer consumer exists. These uses tolerate the 30s
activity window; busy/attention and running-subagent counts use separate events.
Merged compaction mirrors choose `headSessionId` from the latest `modified`;
a head change caused only by `modified` is accepted within the same 30s activity
window. A new mirror adds a row and remains structural.

Merged rows carry `conversationParts` in the existing projects payload: the
root and each merged member's `sessionId`, metadata `name`, `aiTitle`, `summary`
and own `modified` and `messageCount` from the original cache row rather than the aggregate.
It is assembled after the existing background merge so that already-grouped
background continuations and their bridge members retain every part's data.
An unindexed local background head uses its live descriptor's name (excluding
collision names) and valid start time; indexed parts keep their own cached data.
This uses the already-loaded cache rows, descriptors and metadata map, including remote mirrors;
it adds no IPC or database query. The renderer's merged-member index maps IDs
back to the aggregate row, so it cannot supply per-part names or dates.
`buildSessionItem` displays the head's short id and an `N parts` badge;
`appendSessionPartsMenu` sorts those per-part timestamps newest first and uses
the existing transcript viewer and main-process clipboard bridge. A missing
name/date reads `Untitled conversation` / `last active unknown`. Parts extends
the session context popover with an inline submenu, using its outside-click,
Escape and page-scroll dismissal. Arrow keys, Enter/Space, Right/Left and
Home/End navigate it; internal scrolling keeps it open.
Keyboard events from a control outside the menu dismiss it without consuming
that control's key or changing its focus.
Modified navigation keys pass through. Actions return focus to a connected
opener unless they focus another control; Copy id failures use a persistent
error notice with the short id, reason and retry instruction.

Busy and attention updates do not depend on this reload: main's OSC parser
sends `cli-busy-state` and `terminal-notification`, the renderer calls
`setActivity`/`setAttention` immediately, and its existing active-session poll
calls `reconcileBusyState`. CLI/background status, remote, archive and scan
notification conditions are unchanged. Background job notifications still
depend on job additions/removals or changes to a job's `state`, `name`,
`nameSource` or `sessionId`. Cold population still notifies for each processed
folder, even with no rows.

Every notifier caller supplies a cause; see `docs/activity-trace.md` for
`projects.changed` and the renderer frame probe. The `activity` cause selects
the deferred path; the other labels identify structural notification producers.

## Watchers during the cold scan

`refreshFolder` runs on the main thread, inside the writer's compute step, and
reads a transcript that has no cache row in full (the "NEW file" branch). On an
empty index every transcript is uncached, so before this rule each event of a
live session (its transcript is appended to every few seconds) made main read
that whole transcript synchronously: a probe under `ELECTRON_RUN_AS_NODE`
measured 3.1 s of blocked event loop for one 136 MB file, and with several live
sessions of hundreds of MB the first launch kept main blocked for 25 to 95 s.
A blocked main answers no IPC, so the sandboxed preload and its synchronous
`get-initial-theme` call never return and the window stays blank; every timer
fires late, which is why the project-delete recovery log reported
`elapsed=30650ms` and the Windows job helper and process-table probes timed
out at the same instant. The recovery itself only waits for one writer read.

`coldScanInFlight()` (session-cache) returns the population promise while the
first population of an index runs (`!isInitialScanComplete()` when it
started), and `null` otherwise, including for a later forced rescan. While it
is set, the projects watcher and the harness watchers still run
`detectSessionTransitions` and `resolvePendingLaunches` at once, but put the
folder and its reported files aside instead of calling `writer.refreshFolder`.
When the population settles, success or failure, the set-aside changes are
merged back into the pending queue (a full-folder scope still dominates a
targeted one) and flushed. The replay is not free: by then the scan has cached
those transcripts, so a Claude transcript takes the existing-row branch (the
display header, the message counter's incremental read from its recorded
offset, a bounded continuation scan), but the counter can still ask for a full
read (`needsFullRead`, e.g. a merged or bridged row without a count index),
and a Codex rollout whose mtime or size changed since the scan is re-read in
full by `refreshHarnessFolder`, which has no header-only path. What the rule
removes is the full read of every live transcript while none of them is
cached. The flush before exit sets changes aside too: an interrupted first
scan leaves `initial_scan_complete` unset, and the next launch scans again.

A harness watcher's `close()` cancels its debounce timer and clears both its
pending and set-aside folders, and its flush returns as soon as the watcher is
no longer in `harnessWatchers` (checked at the start and before each folder),
so a CLI switched off after the scan settled never runs the replay. Because
`close()` drops those queues, `restartHarnessWatchers()` closes only the
watchers whose CLI is now disabled or whose sessions root moved; a watcher
whose CLI stays enabled at the same root is kept as is (toggling Claude must
not drop a pending Codex refresh), and `startHarnessWatchers()` skips a harness
that already has a live watcher for that root. A watcher is dead once its
native watcher emitted `error` or `close` (or `close()` was called): the
restart replaces a dead watcher whose CLI is still enabled at that root, hands
its pending and set-aside folders to the replacement (`takeQueued()`), and the
replacement flushes them at once. A flush in progress keeps the folders it has
not reached in an array registered with its watcher, so `takeQueued()` also
takes those (and empties the array, which ends the old flush) but never the
folder already submitted to `writer.refreshFolder`. The
set-aside maps are deduplicated per folder and file, not capped: they grow
with the distinct paths touched during the first scan.

## Incremental message counts

`src/main/session-index/message-count.js` shares the full reader's counting predicate: user and
assistant records, including legacy `message` records with those roles, count;
summary and other bookkeeping records do not. Full reads seed a nullable JSON
`session_cache.messageCountIndex` alongside the count, including filtered bridge
mirror baselines. The writer persists both through the existing row upsert;
the scan worker uses the same reader. Adding the column preserves existing rows.
On a changed legacy row without a cursor, the counter scans once to establish it.

Header refreshes count appended bytes from the last sealed newline, preserving
the filtered baseline on growth. The cursor stores the sealed and tentative
counts, byte offset, exact filesystem stamp, and 64-byte head/tail witnesses.
An unterminated valid message counts immediately, as in a full read; completing
or sealing its line replaces that tentative contribution. Reads use 64 KiB
chunks and retain at most one unfinished record in memory, including large
records. No transcript body is stored in the cursor. Local growth requires the
same file identity and matching witnesses. Remote folder keys (`alias::folder`)
also permit identity changes on growth with matching witnesses: incremental
transport copies the mirror, appends the fetched bytes and renames it into place.
This retains the filtered baseline without a full read or bridge remerge on
each fetch. Shrink, changed witnesses, or another mtime at the same size recount
from zero. The bounded witnesses cannot prove that an arbitrary rewrite preserved
the entire prefix, so local atomic replacements retain the identity check.
Counts also refresh for subagents
and when display-header parsing fails.

### Row head: last conversation time (#1282)

The cursor also carries `conversationAt` and `sealedConversationAt`: the newest
`timestamp` among counted records (the same `isCountedMessage` predicate, so
`user`, `assistant` and legacy `message` records with those roles), with the
tentative tail kept apart as for the count. Everything else is not
conversation: `summary`, `custom-title`, `ai-title`, `last-prompt`,
`queue-operation`, `continued-in`, `file-history-snapshot`, `system`,
`bridge-session`, `schedule-provenance` and any other record type. The full
reader (`readSessionFile`) sets both from records that survive the bridge cutoff
and exclusions; `readMessageCount` advances them over appended records only.

Only the choice of a rolled row's head reads it, through `lastConversationAt(row)`
(`message-count.js`): the linear roll-up and compaction mirrors in
`buildProjectsFromCache`, and `newestMember` in `mergeLocalBackgroundSessions`.
`modified` keeps its meaning for every other consumer: the header refresh still
sets it to the file mtime, so sidebar and grid sorting and dates, project
activity, archived-project dates, the part list and chooser dates ("last
active"), the heatmap (daily metrics, not `modified`) and search are unchanged.
A metadata-only append to an older part therefore still moves that part's
"last active" date and the row's sort time, but not the head. Single-part rows
are unaffected.

No schema change: the fields live in the existing `messageCountIndex` JSON,
already upserted and witnessed. `lastConversationAt` falls back to `modified`
when the cursor is null, unparsable or lacks `conversationAt` (no timestamped
counted record, Codex rows, rows indexed before #1282). The parser output
changed, so `SESSION_CONTENT_INDEX_VERSION` is 3: the first startup after the
upgrade re-reads every folder once (reason `version`) and rewrites every cursor.
A header refresh that meets a cursor without `sealedConversationAt` before that
recounts from byte 0 instead of extending it (a filtered bridge cursor takes the
full read), so no legacy cursor is extended without a base time. Count changes remain activity-only and
retain the existing 30-second notification window. FTS and daily metrics retain
their existing refresh policy.

Bridge rows whose cursor cannot be reused (including a pending tail or a legacy
cursor) go through the existing full-read/bridge-union merge so a recount does
not restore their duplicated prefix. `bridgeSessionId` marks this requirement
even for UUID-filtered divergent rows with no `mergedIntoSessionId`. Normal
sealed mirror appends retain the filtered count and read only the added records.
A failed full read falls through to the header/mtime update, preserving the
cached count while advancing freshness so unchanged watcher flushes do not retry
it. Full reads share one final stamp check between their count and continuation
indexes.

The count reader remains separate from the shared continuation-byte budget.
Remote parent refreshes may still spend that bounded 1 MiB budget rebuilding the
continuation cursor after a rename, in addition to the bounded display reads and
count suffix. Subagents skip continuation scanning.

## Projects query worker

During population, both the IPC handler and the client's dispatch-time
`canReconcile` guard suppress reconciliation; dispatch produces a read-only
build even for a reconcile queued before population began. A warm scan write
outside a populate still allows reconciliation and retains the effect-conflict
checks. The handler observes the shared populate promise on cold and warm
loads. Success with the completeness marker advances the five-second throttle
and clears deferred reconciliation, so the first post-scan load is a plain
build. A failed or partial populate leaves the deferred request armed, even
inside that throttle window. Module-level state coalesces overlapping loads
into one reconcile.

Caller deadlines cancel an abandoned read-only build, but leave a reconcile
running and retrying within its existing conflict budget and original hard
ceiling. Late accepted reconciles still reach the `delivered: false` callback
and notify the sidebar. Only timeout resets detach the receive queue so a
replacement worker can proceed past a stalled writer acknowledgment. All
unsettled receive chains, including detached ones, remain tracked until they
settle; shutdown awaits them as well as worker termination before the writer
can close.

Issue #616 slice 1 routes get-projects through projects-worker-client.js to workers/projects-query.js. The worker opens its own readonly, fileMustExist better-sqlite3 connection to DB_PATH; the writer worker enables WAL. It materialises session_cache, session_meta, cache_meta and settings in one short read transaction, releasing the snapshot before filesystem work. Reconciliation's stat sweep, incremental header reads, bridge computation and both project builds reuse session-cache.js with an in-memory DB adapter. The adapter collects ordered effects instead of writing SQLite. The original synchronous helpers remain for explicit archive operations and tests.

Async reconciliation logs a missing projects directory and resolves, matching the synchronous entry point. Each folder has its own error boundary so a failed refresh does not prevent later folders from reconciling. Deleted deferred transcripts are accounted for even in full refreshes; vanished folders and folders without a project path clear deferred work after the writer acknowledges the effects. The final synchronous refresh checks filesystem stamps before applying its batch; no intervening await or cache-index write can change the cached continuation index there.

The projects worker never writes: main relays its effects to the writer worker ([session-index-writer.md](session-index-writer.md)). Before applying effects without an intervening await, the relay checks the request token against SQLite total_changes/data_version, the writer's `_writer_revision` and the current projected activeSessions/remoteRoots. The worker sends ordered effects after each completed folder only when effects exist or retained live rows changed; unchanged folders send no progress message. Main validates the version before each batch and refreshes the token after its own writes; a watcher/scan/settings/live-session change stops further writes from that snapshot and retries with a fresh snapshot. Worker reconciles bypass the synchronous helper's throttle because main owns their five-second throttle. A read-only reply with no retained-row changes and no reconciliation may publish its partial snapshot during cold-scan writes, so first paint never waits for the background scan to settle. Retained live rows are copied back for releaseLiveSession on exit. The worker skips reconciliation while the completeness marker is absent. Pending repair markers survive incremental reconciliation; they do not exclude folders from discovery. An accepted reconciliation advances main's five-second throttle, and so does a completed cold scan whose completeness marker is set (#1125): the scan just read every file, so the first post-scan load is a plain build rather than a full stat sweep that could outlive the caller's deadline. Cold-start population stays fire-and-forget; the existing entrypoint backfill, archive state persistence, remote placeholders and attachability annotation stay on main.

There is one in-flight job and at most one pending job. Each dispatch owns its
callers; pending options retain reconcile and byte-measurement requests with
logical OR. Caller deadlines remain 30 seconds including queue time. The generic
client retains its three-dispatch default, but main selects one dispatch for
snapshot races (#1194). A deletion epoch conflict still gets one additional
read-only build, preserving the deletion fence without replaying old effects.
Effect-free conflicted replies can be delivered stale; effect-bearing replies
still reject internally without publishing their remaining effects.

For every conflict main does not recover from (see "A reconcile that loses to
writes"), paired and boolean callers receive the exact
`projectsError` conflict envelope recognized by preload. Main retains no fallback
worker-result cache, makes no full-result clone for it, and never reassembles or
persists old lists after a rejection. The renderer keeps its previous lists and
provisional paint without committing a generation, announcing trigger readiness
or advancing restore. Persisted last-known lists remain provisional paint only.
Effect-free stale worker replies pass through with their current DB rows and
only `projectsStale: true`, as in #1125; they never overwrite the persisted
last-known lists. No conflict or stale result immediately notifies the renderer.
One unrefed five-second timer retries the snapshot in
main, independently of renderer visibility. Concurrent failures share it; while
it runs they cannot arm another timer. A stale or unavailable reply arms one
further interval: five seconds, or the reconcile backoff while a streak is
open. Non-conflict retry errors back off through 5 seconds,
30 seconds and a two-minute cap. The snapshot boundary logs each backoff step
once, suppressing repeated capped errors. Any successful non-stale snapshot,
including a foreground load, resets the failure count and log suppression.
A successful retry emits one reconcile notification. Persistent contention
therefore costs at most one background refresh per five seconds, without a
renderer feedback loop. Quitting prevents new retries and makes the timer inert.
Real errors still follow the error path. Expected conflicts log at info with
dispatch count, reason and changed live components.

projectsReconciledAt continues to mean accepted reconciliation or successful
population, preserving #1185's startup rule. A separate
projectsReconcileAttemptedAt records admission, including failed attempts.
Both the usual five-second interval and post-populate reconciliation debt
respect that attempt interval, which the backoff below extends. A failed/partial populate still forces the first
eligible reconciliation; a failed attempt does not clear that debt.

### A reconcile that loses to writes

A lost reconcile does not fail the load it was attached to (#1272). The handler
issues a separate `readOnly` request, whose reply has no effects, no retained
rows and no reconciliation, so the client never rejects it for a conflict. It
is a fresh build, never the rejected lists. A live change during it still
delivers `projectsStale: true`. `readOnly` rather than `reconcile: false`
matters when the request merges into a pending reconcile: it cancels that
reconcile instead of being failed by it. The main-side retry passes
`requireReconcile: true` and keeps the conflict envelope: falling back there
would notify the renderer without a reconcile. Losing plain builds that carry
effects still reject as before. Trigger lookups take the fallback and still
refuse a stale reply.

`projectsReconcileStreak` counts consecutive lost reconciles; callers sharing
one rejected job count it once. Admission and the retry timer wait 5, 10, 20
then 30 seconds after the first, second, third and later lost attempts. The
streak closes only when a reconcile is accepted or a populate completes the
index; a retry whose reconcile was not admitted, or was cancelled by a merge,
re-arms the timer. The cap bounds the delay after writes pause. It does not
make a reconcile win against writes that never pause: the epoch checks that
stop effects computed from an old snapshot (#719) are unchanged, and batches
committed before the loss stay committed.

The log carries one `reconcile conflict` line when a streak opens and one
`reconcile accepted` line per accepted reconcile, with the conflict count and
duration when it ends a streak. Plain-build conflicts keep their own line. A
streak interrupted by quit or ended by a populate has no closing line. A job
whose callers have all timed out has nobody to report its conflict, so it does
not count in the streak.

Tests: `test/projects-reconcile-conflicts-1272.test.js`.

### Lost watcher refreshes

The filesystem watcher drains events into a batch but returns failed folder
scopes to pendingChanges. Targeted scopes union with new files; a full-folder
event dominates. Later folders in the batch still run and successful changes
still notify. WRITER_STALE logs at info and retries after five seconds. Other
failures back off per folder at 5 seconds, 30 seconds, then a capped 2 minutes;
only the first failure and each backoff step log at error. Success clears that
folder's backoff. One timer selects the earliest due folder; not-yet-due scopes
stay pending. Incoming events do not postpone a failed folder's retry, and
healthy folders retain their ordinary 500 ms debounce while others back off.
Retry work always re-reads current files rather than
replaying rejected effects. This is an in-process retry guarantee; process
exit still relies on the next startup scan.

test/projects-conflict-loop.test.js executes the shipped handler, client and
watcher with a synthetic writer admission race, controlled timers and disposable
files. Across ten immediate requests it measures 30 builds / 30 reconciliations /
10 notifications before #1194, and 10 / 1 / 0 after, with one pending retry
(11 / 1 / 0 since #1272, the extra being the read-only build).
It covers continued contention, eventual convergence, deferred population,
lost watcher events, scope merging and error classification. These are pass
counts, not live CPU measurements.

getProjects(false/true) still returns its existing array. loadProjects calls getProjects('both') once per reload and receives {defaultProjects, allProjects}; the false view is assembled before the true view, preserving archive reappearance writes. The renderer samples global settings after the worker reply, preventing a pending session from reappearing when its project was archived during that fetch. Each view retains its own project/session arrays until the renderer's existing dedup joins session identities. Search, archived parents/subagents, SDK filtering, hidden repositories, remote placeholders, pending sessions and plain/panel terminals keep their policies. Worker failure rejects IPC. Event reloads catch rejection and retain the previous sidebar lists; there is no S3 persistent-notice surface in this slice, and an empty list uses the loading status for an error. Startup first paints the previous run's last accepted paired reply as inert provisional rows while the real load runs ([ipc-bridge.md](ipc-bridge.md), "Last known projects"), then retries the load once and runs working-set restore even when both attempts fail. After both immediate attempts fail, three additional reloads run one second apart, stopping at the first success without waiting for a filesystem event. Scheduled persistence is guarded until restoreWorkingSet has read global.openWorkingSet, matching the exit-flush guard.

Diagnostics emits main.loop once per second while TRACE.on, with lagMs (the existing one-second interval’s lateness, clamped to zero). The expected tick is rebased after every callback, even while tracing is off; enabling tracing preserves that baseline. This signal adds no timer and does not measure a latency percentile: a stall that ends before the next tick is not seen. Measured idle lagMs on Windows was 0–20 ms, with rare outliers (one at 73 ms). Sleep/resume probably appears as one large lagMs sample; this has not been verified. Sampling stops on quit. For an explicit fine measurement, start with SWITCHBOARD_MAIN_LOOP_HISTOGRAM=1 (read once at monitor startup) and enable tracing. Only then is monitorEventLoopDelay enabled at 20 ms, adding maxMs and p99Ms (nanoseconds converted to milliseconds) to each event. Histogram values have a floor at least equal to the 20 ms resolution, including when idle; armed at 20 ms, the histogram measured about 32 ms at idle in Electron, so a 32 ms histogram value alone is not a stall. Disabling tracing disables the histogram even when armed. ipc.get-projects carries totalMs (including queue/retries), rows (cache rows in the built snapshot) and replyBytes (UTF-8 JSON size of the worker-built view selected for the reply, before main adds placeholders or applies archive and attachability filters; not the final IPC payload or Electron wire framing). The worker measures boolean and paired views only when requested by tracing; main reads the numeric measurement without serializing the full reply.

Tests: app-projects-single-invoke, get-projects-worker-wiring, projects-worker-client, projects-worker-equivalence (real isolated WAL DB with an Electron Node-mode worker), main-loop-monitor, plus the existing cold-start and pending/archive tests. Regression coverage includes the reviewer's 51-caller arrival probe, caller deadlines across retries, three-conflict stale delivery for effect-free replies and rejection otherwise, event-driven recovery, startup failure/retry and pre-read persistence. Real worker equivalence applies effects to a second unreconciled WAL DB copy and compares session_cache/cache_meta; dropping the worker upsert must fail that comparison. The test-only projects-worker-delayed.cjs wrapper intercepts the shared reconcile helper and uses Atomics.wait after folder publication, keeping the delay seam out of the shipped worker. Real-worker regressions cover recovery from a hung sweep and zero progress for unchanged folders versus one for a changed folder. No stress runs or live typing measurements.


### Memory queries

The Memory list uses a lazy filesystem worker. Its client reuses the Projects client's queue, caller-deadline,
hard-ceiling and bounded-conflict pattern without sharing its SQLite reader
or reconciliation lane. FTS deltas are prepared off main and applied by main
in guarded, yielding batches; unchanged files are not re-indexed. See
[viewer-panel.md](viewer-panel.md#file-list-workers) for the path-policy,
incremental indexing and test contracts. `getKnownProjectPaths` remains on
main for explicit guarded panel reads/saves; the list handler does not call it.

## Invariants

Cold population shares one in-flight promise through scan-worker termination.
Folder read errors are reported individually and do not stop other folders.
If scanning or writing a folder fails, population schedules its own failed-folder
retries after 30 seconds, 2 minutes and 10 minutes, even for a startup scan with
the completeness marker already set. Exhausted retries wait for startup or a
forced rebuild; shutdown or a new scan cancels the pending timer. The timer
bypasses only the deadline check so an early wake or clock rollback cannot
drop a retry; its synchronous and rejected-promise errors use the existing logger.
Failure status names the first failed folder with that folder's reason plus
the count of others, and a successful retry uses the existing done status and
five-second clear.
An enumeration failure or worker crash with unknown remaining folders retries
the previous scope under the same backoff. A successful subset retry marks the
whole initial scan complete because earlier successful folders remain committed.
The retry clock is injectable through `init({now})`; retry state resets at startup.

- **`modified` is always ISO8601 string** (`2026-05-22T20:59:33.000Z`). `substr(modified, 1, 10)` is the canonical "day" derivation. Don't switch to epoch ms without migrating.
- **`session_cache.folder` is the encoded form** (`-home-jean-baptiste-workspace`). Use `encodeProjectPath()` to derive it from an absolute path.
- **WAL mode is enabled on SQLite open** — multiple readers OK; writes go through the one writer worker (ADR 0004, [session-index-writer](session-index-writer.md)). Main's `db.js` connection is readonly: a mutation there throws `SQLITE_READONLY`.
- **`refreshFolder` is idempotent** — calling it twice with the same `opts.files` is safe; the `filePathToDbId` inverted index makes lookups O(1).
- **Header-only refresh** (via `readSessionDisplayHeader`) merges with the cached row to preserve `textContent`, `aiTitle`, etc. Don't overwrite cached fields with `null` from a partial read. For `scheduleSlug`, a visible marker replaces the cached one; a null clears it only when `scheduleSlugComplete` confirms the entire transcript was read within the 256 KB / 500-line bounds with no JSON parse failure. An incomplete negative read preserves the cached marker, including when a later user record may carry it. A failed header read keeps the existing mtime-only fallback.
- **FTS entries follow `{id, type, folder, title, body}`** shape. `type` is one of `'session'`, `'subagent'`, `'memory'`, `'work-file'`. Mixing types within one upsert is fine.
- **`get-projects` never awaits the cold-start scan.** `main.js`'s handler fires `populateCacheViaWorker()` without `await` when a populate is needed (marker absent, cache or search index empty) or indexing has not finished, returning whatever's cached right now (still non-empty for project *names* — the projects query worker lists on-disk directories even with zero indexed sessions). Progressive fill-in relies entirely on `notifyRendererProjectsChanged()` firing per folder. Don't reintroduce the `await` — it's what caused the multi-minute blocking "Loading…" on a large `~/.claude/projects/`.
- **"Cache has rows" does not mean "initial scan finished".** The worker streams one DB write per folder, so killing the app mid-first-scan leaves `session_cache` partially populated. The authoritative signal is the `initial_scan_complete` settings key: written by `session-cache.js` only on the worker's final successful `done` message, backfilled once by migration v8 for pre-marker installs (their populated caches could only come from completed batch-write scans), cleared whenever the schema-reconciliation pass wipes the cache. `get-projects` treats "rows present but marker absent" as an interrupted scan: it resumes the background worker (safe — each folder message is delete-then-insert, so re-scanned folders never duplicate) and must NOT run the synchronous `reconcileCacheFromFilesystem()` sweep, which would re-parse every missing folder on the main thread. While the marker is absent, `buildProjectsFromCache`'s empty-dir fallback also skips `deriveProjectPath()` (per-folder readdir + 256 KB read) in favor of a zero-I/O best-effort decode of the folder name (`decodeProjectFolderBestEffort`), never persisted to `cache_meta`.

## Transcript size freshness (#740)

Refresh compares the already-statted byte size with persisted `fileSize` in both
unchanged-row guards, alongside `fileMtime`. Full reads (including scan-worker
and subagent reads) and header refreshes carry that size. An absent legacy size
is adopted through a size-only writer effect; it does not invalidate the content,
trigger a full read, or change `modified` on an otherwise idle row, including a
linked continuation. An unchanged size and mtime skip again after the write is
acknowledged. Size alone is not a sidebar notification field. Growth that happened
before the first size observation cannot be inferred from an unknown size.

For an unlinked or subagent row whose size changes while its mtime stays equal,
refresh uses the full-read/bridge-merge publication path only when the total file
size fits the remaining shared per-refresh synchronous continuation byte budget
(`CONTINUATION_BYTE_BUDGET`, initially 1 MiB), updating counts, titles, message
timestamps for top-level rows, FTS and metrics together. This full read consumes
the remaining budget, matching the existing continuation scan reservation. Later
changed known linked rows defer in full if they cannot reach verified EOF;
prepared continuations retain their separate budget and targeted retry scope.
If the file exceeds the remaining budget, refresh uses the bounded header path and records the size:
counts, FTS body and metrics may remain stale until the next cold full scan,
while display fields refresh. Subagents retain their existing filesystem
timestamp semantics. The same cap applies to a size change downward; ordinary
advancing-mtime writes keep the bounded header path and its existing count/body
trade-off. Linked continuations retain
their stamp validation, preparation budget and race deferral. A pinned full read
returning null falls back to the existing header/count path without attempting
another full read in that walk (#868). The fallback records the observed size,
clears the obsolete continuation index and full-content certificate, and retains
cached display fields when the header has no usable signal. An unchanged next
walk skips that row, leaving its continuation budget available to other files.
Size-only adoption is insufficient here: the old continuation stamp could still
force a scan on the next walk. Content unavailable to the bounded fallback
remains cached until a later source change or full scan.

The writer store adds nullable `fileSize INTEGER` through its existing
version-independent schema reconciliation, without wiping cached rows. Existing
rows acquire the size on refresh. Size adoption uses the recorded
`setCachedFileSize` effect (a one-column UPDATE); full/header reads use recorded
upserts. Both run through the writer worker, including Projects query effects;
no additional writable connection exists.

## Transcript cwd trust (issue #385)

A transcript's `cwd` is trusted for a filesystem decision only if it encodes back to the name of the folder holding the transcript: `verifiedTranscriptCwd(cwd, folderName)` in `encode-project-path.js` returns the resolved absolute cwd when `encodeProjectPath(path.resolve(cwd)) === folderName`, else `null`. The seed of the schedule registry uses the same function.

The one exception is a recorded remap: `remap-project` (main process, `project-remap.js`) rewrites every transcript's cwd of the folder `enc(oldPath)` to `newPath` but cannot rename the folder, so it first records `folder -> newPath` in the `projectRemaps` setting, which only main writes and which survives a cache rebuild. `verifiedTranscriptCwd` also accepts a cwd equal to the value recorded for that folder, read through `setRemappedProjectReader` (set by `session-cache.js` `init`; the scan worker gets the map in `workerData.remaps`). No check on whether the directory exists: it would be circular.

Why: a sandboxed session can write its own transcript folder `~/.claude/projects/<enc(P)>/` and the subtree of P, so it can forge a JSONL there whose `cwd` is `P/evil` and plant `P/evil/.claude/commands/schedule-x.md`. An unverified cwd became the sidebar project path, the resume/fork spawn directory, the sandbox's `SWITCHBOARD_SANDBOX_PROJECT_FOLDER`, the target of the schedule creator's `mkdir`, and a schedule-registry entry at the next launch, where a per-launch unsandboxed choice runs the planted schedule outside the sandbox. The sandbox cannot write any other encoded folder, so a cwd that encodes to the folder it sits in is one the session could not have chosen freely.

Where it applies:

| Consumer of a transcript cwd | Status |
|---|---|
| `deriveProjectPath` (sidebar project path, `session.projectPath`, `cache_meta`, `getKnownProjectPaths`, and the cold-start scan in `workers/scan-projects.js`) | Verified: a JSONL with no cwd that verifies, in its head or tail window (see "A transcript moved into a worktree folder"), is skipped, then the worktree collapse applies to the verified cwd; no verified JSONL gives `null` |
| `refreshFolder` reuse of a stored `cache_meta.projectPath`; `buildProjectsFromCache` (empty-folder section); `reconcileCacheFromFilesystem` | Verified by `storedProjectPathMatchesFolder` (the verified path, the repository of a worktree folder, or the remap record). A value stored before the upgrade is re-derived: `reconcileCacheFromFilesystem` refreshes a folder whose stored path fails the check even when its mtime is current, and `refreshFolder` rewrites a cached row whose `projectPath` differs from the folder's even when its file is unchanged. A folder with no verifiable transcript has its cached rows deleted |
| `resolveSessionRealCwd` (resume and fork spawn cwd in `open-terminal`, Changes panel, panel terminal, terminal path links, subagent worktree discovery, the sandbox bind folder, which follows the spawn cwd) | Verified against the folder holding the session's JSONL, which main finds on disk; a transcript that does not verify is skipped for the next folder holding the same id; none left means resume starts in the requested project path as for a session without a recorded cwd |
| `create-schedule-session` `mkdir enc(projectPath)` and `open-terminal` registration of `projectPath` | The path comes from the sidebar, so from `deriveProjectPath`; the registration stays a plain launch registration |
| Remote hosts | Not verified: a remote cwd is a path on the host, `deriveProjectPath` takes `{ remote: true }` there, and nothing local is opened from it |
| `resolveSessionRealCwd` for a worktree session | Kept: its JSONL lives in `enc(P/.claude/worktrees/x)` and its cwd encodes to that folder |

A folder that holds transcripts with a cwd but none that verifies is logged once per folder, `[session-cache]` prefix with the folder name and the first rejected cwd (main log; the cold-start worker reports it through its folder message), so a change of the CLI's naming shows up in the log instead of as projects silently missing.

Residuals: `encodeProjectPath` truncates at 200 characters and appends a 32-bit hash, so a path of 200 characters or more can collide (`enc(P/long) === enc(P)`), seed included. The hash is taken over the raw characters of the path, as the CLI does; normalising before hashing would stop matching the CLI's folder names, so it was left alone (the verified cwd is already `path.resolve`d before it is encoded). A transcript written by the CLI whose cwd does not encode to its folder (a symlinked cwd named by its real path, say) no longer gives a project path or a resume directory. A `projectPath` persisted by session restore before the upgrade is not re-verified; the renderer's own strings are out of scope.

## Bounded cwd scan

A transcript's cwd is read from bounded windows of the file (`CWD_SCAN_BYTES`, 256 KB, in `derive-project-path.js`), never from the whole of it. Reading the whole file froze the main process: `refreshFolder()` derives the project path on every watcher flush, so a 338 MB host-session JSONL meant a multi-second `readFileSync` per flush, back to back (witnessed 2026-06-11: main thread pegged ~65% CPU re-reading the same file in a loop, UI freezes). A cwd that appears only between the head and tail windows is not seen.

## A transcript moved into a worktree folder

When a session started at a repository's root enters a worktree (`EnterWorktree`), the CLI moves its transcript from `enc(P)` to `enc(P/.claude/worktrees/x)`; the old folder can disappear with it. The lines written before the move keep `cwd = P`, which does not encode to the new folder; only the lines written after carry the worktree's cwd. Witnessed 2026-10-07 with a 600 KB transcript: the first worktree cwd sat at byte 483 010, past the 256 KB head window, so `deriveProjectPath` returned `null` for the folder, `refreshFolder` dropped it, and the session, whose transcript had also left `enc(P)`, vanished from the sidebar while its PTY kept running.

`extractVerifiedCwdFromJsonl(filePath, folderName, tailBudget)` returns the first cwd of the head window that verifies against the folder. The first rejected cwd ends the scan, as the head-only scan did, unless the folder may be a worktree folder of that cwd or of one of its ancestors (`mayBeWorktreeFolderOf`; a session started in `P/sub` moves the same way); then the rest of the head and, failing that, the file's last 256 KB are searched, last line first. The trust rule is unchanged: whichever line it comes from, a cwd is used only if it encodes to the folder holding the transcript.

- **Long paths.** `encodeProjectPath` truncates a name over 200 characters and appends a hash of the whole path, so the folder of `P/.claude/worktrees/x` does not start with `enc(P)` when either is long. `mayBeWorktreeFolderOf` compares through `encodedFolderMayExtend` (`encode-project-path.js`), which applies the encoder's sanitising and its 200-character cut to `P/<worktree dir>/` and compares that prefix only. It is a gate for reading more of the file, not a trust decision, so a false positive costs one bounded read and nothing else. `storedProjectPathMatchesFolder` keeps its own exact prefix check.
- **Cost.** One derivation (`deriveProjectPath`) gives the tail reads a budget of four windows (1 MiB). A transcript whose tail was skipped for lack of budget, or whose stat, open or read threw (`EBUSY` while the CLI holds it, say), is not memoised, and the derivation reports itself incomplete (`opts.onIncomplete`); so does a failed listing of the folder or of a session subdirectory. The next derivation of the folder starts its walk of the folder's transcripts at the first one skipped for budget (`resumeAt`, per folder, at most 1 024 folders; a transcript that failed is retried but never becomes the starting point, so one that keeps failing cannot hold the walk back), so a valid transcript listed after more unresolved ones than one budget covers is reached even when the memo cannot hold them all. `refreshFolder` then stores the folder's `indexMtimeMs` as 0 instead of its mtime, so `reconcileCacheFromFilesystem` derives it again on its next pass; each pass reads only the transcripts not yet memoised, so the folder resolves, or is marked indexed as unresolved, after a bounded number of passes. Every transcript found unresolved after a complete scan is memoised by path, size and mtime (`unresolvedMemo`, at most 4 096 entries), and is not read again until it changes. A remap rewrites the transcripts it remaps, so it changes their mtime and clears their memo. A file rewritten to the same size with its mtime restored keeps a stale memo; the CLI only appends, so this is not a case it produces. Measured on a folder of 50 rejected 660 KB transcripts: 7.9 ms per flush with the former head-only scan, which read every head on every flush; 0.64 ms per flush averaged over repeated flushes with the memo, the first pass reading the heads as before.
- **Callers.** `deriveProjectPath` (local) and `resolveSessionRealCwd` go through it; the remote path keeps the plain head scan. The Touched panel does not: it resolves a relative touched path against one cwd per transcript, and the worktree cwd of a moved transcript is wrong for the touches made before the move. It keeps the head-only `extractCwdFromJsonl`, so the moved transcript's head cwd, which does not verify, leaves those touches unresolved.
- **Residual.** A transcript whose last line alone exceeds 256 KB (a large tool result) has no complete line in the tail window. While its session runs, the row is kept (next section); after exit, the folder resolves again only once a later line carries the worktree's cwd.

## A running session keeps its row

`dropFolderRows(folder, { search })` (`session-cache.js`) deletes a folder's `session_cache` rows except those of a session with a live, non-plain PTY in `activeSessions` (`exited` false), and deletes the whole folder only when no row is kept. It is the path for every deletion that follows from the disk: a folder that has vanished (`refreshFolder`'s first branch and the watcher's `flushChanges` in `main.js`), a folder that stops resolving to a project, and a cold-scan folder with no verifiable transcript. `refreshFolder` applies the same rule to a single transcript missing from its folder (full walk and targeted). Deliberate deletions (hide or remove a project, drop a remote host) still use `deleteCachedFolder`.

A kept row is recorded with its folder. On PTY exit, `main.js` calls `releaseLiveSession` for both ids after removing them from `activeSessions`; it refreshes that folder again, which drops the row if its transcript is still gone. That call goes through the writer (`writer.releaseLiveSession`) and is wrapped in a `try`. At quit, `shutdownForExit` kills the PTYs, awaits their exit drains, releases every session through the writer, and only then closes the database. A transcript that leaves a folder while its session runs therefore leaves the session in the sidebar until it reappears elsewhere, where the upsert on the same `sessionId` replaces the row's folder.

## Non-obvious behaviors

- **`resolveWorktreePath` collapses `<repo>/.worktrees/<name>`, `<repo>/.claude-worktrees/<name>`, `<repo>/.claude/worktrees/<name>` and `<repo>/.work-files/worktrees/<name>` → `<repo>`** while the parent dir exists, repeating to a fixed point for nested layouts. The worktree itself may be deleted. Layout matching (including encoded-layout gates and stored metadata suffixes) is case-insensitive on win32 only. A second refresh/reconcile reuses the final metadata without opening transcripts again. Callers that list unique projects must dedupe.
- **Two-table sidebar payload**: projects are aggregated, but each session row has its own `subagentType` field. A `null`/empty `subagentType` means it's a parent session; anything else (e.g. `'general-purpose'`, `'researcher'`) marks a subagent.
- **`fs.watch` debouncing**: the watcher batches per-folder events in a `pendingChanges = Map<folder, Set<filename> | true>` for 500 ms (debounced, in `main.js`) before flushing to `refreshFolder`. A `true` value means "full walk needed" (rare path).
- **The same raw watcher callback also feeds a second, lighter-weight signal that bypasses this debounce entirely** (issue #246 step 4): for a top-level session transcript with no live PTY in `activeSessions`, it sends `session-transcript-activity` straight to the renderer, coalesced to ≤1/s per session by `local-transcript-activity.js`. This exists so a session launched outside Switchboard gets a busy indicator without waiting on the cache refresh — see `.ai/contexts/session-state.md` ("The local-transcript adapter") and `.ai/contexts/ipc-bridge.md`.
- **A session's title comes from its first *real* user turn, and a transcript without one is not indexed.** `classifyUserText()` in `read-session-file.js` sorts each user record into `prompt` / `command` / `skip`. `skip` is local-command bookkeeping (`<bash-input>`, `<bash-stdout>`, `<local-command-caveat>`, `<local-command-stdout>` — the CLI writes a command's own output back as a `user` record too); `command` is a bare slash-command record, recognised by a `<command-name>` tag next to a `<command-message>` or `<command-args>` one — the CLI writes both orders (`<command-name>` first for `/clear`, `<command-message>` first for `/auto-compact` and `/pre-compact`), so neither tag can be required to come first. The `skip` test is anchored to the start of the record: a real prompt that *quotes* `<local-command-stdout>` (a pasted transcript excerpt) is a turn, and skipping it can leave a session with no indexable prompt at all. This matters because **`/clear` opens a NEW jsonl and writes only that bookkeeping into it**; `/model`, by contrast, is written into the transcript that is already open, so it is a summary candidate only when it lands before any real prompt. Taking a `command` record as the summary therefore (a) titled every session started by `/clear` "`/clear clear </com…`" (the raw tags survive `cleanDisplayName`'s tag strip as a truncated fragment) and (b) indexed the bookkeeping-only transcript as a phantom sidebar session that the user never started. A `command` record is now a *fallback* title, used only when the transcript also holds an assistant turn (`/code-review high` → a real headless-command session); with no assistant turn both readers return `null` and nothing is indexed, matching how a brand-new session stays out of the sidebar until its first prompt. Rows written by the pre-fix parser cannot self-heal — the phantom ones sit on a file that never changes again, and the real ones keep the bad title because the header-only refresh path only overwrites a summary it can re-derive — so `db.js` migration **v9** purges rows whose summary starts with `<command-name>`, `<command-message>` or `<local-command-stdout>` — from `session_cache`, the three search tables and `session_metrics` (a phantom's file is never re-read, so its metrics would inflate the heatmap and the totals forever) — plus the `cache_meta` gate of their folders, which makes the next reconcile re-read exactly those files. The whole purge runs in one transaction: it cannot be resumed, since the relaunch that follows an interrupted run is already at db_version 9 and no longer matches the rows it dropped.
- **Stats `firstSessionDate`** is the first date of `getDailyMetrics()` (`buildStatsFromDb` in `main.js`), i.e. the earliest message timestamp in `session_metrics`, not `MIN(created)` — by design (the heatmap measures activity, not creation).

- **The async write facade owns production cache injection (ADR 0004 slice 1a).** `main.js` calls `writer.initializeCache`; the facade injects the existing synchronous `db.js` backend into cache algorithms, and its asynchronous commands into worker/backfill producers. `test/main-ctx-db-wiring.test.js` checks the exported backend dependencies through this actual initialization boundary. Main retains its connection for reads. Writer inventory, aggregate command boundaries, ordering, lifecycle and the deliberately direct background-continuation metadata writer are documented in [session-index-writer.md](session-index-writer.md).

- **`search` IPC is routed through a dedicated worker thread, with a bounded query.** Historically `ipcMain.handle('search', ...)` ran the `better-sqlite3` FTS5 `MATCH` query synchronously on the Electron main process — a long pasted string (e.g. a GitLab MR URL) became a ~58-trigram phrase intersect that pinned the main thread for up to ~60 s and froze the whole app (witnessed 2026-06-22). Two guards now exist: (1) `buildFtsMatch()` in `fts-match.js`, shared by `searchByType()` and the worker, truncates the query to `FTS_QUERY_MAX_CHARS` (48) before building the MATCH expression (terms and the id path: "Search" above); (2) the `search` IPC goes through `searchViaWorker` (`search-worker-client.js` + `workers/search-query.js`) so even a slow query can't block IPC dispatch. The client falls back to the synchronous main-thread `searchByType` only when the worker isn't ready (first-launch race, or circuit-breaker open after repeated worker failures) — the length cap makes that fallback safe. Protocol logic (correlation IDs, drain, backoff, restart storm guard) is unit-tested in `test/search-worker-protocol.test.js`; the cap in `test/db-search-query-bound.test.js`.

- **A manual `/compact` leaves a second transcript ("mirror") for the same session; it is merged on `bridgeSessionId`, not on file order, and NEITHER file is discarded (issue #197).** The CLI writes a `{"type":"bridge-session","bridgeSessionId":"cse_..."}` bookkeeping record into a transcript once bridging is established; both the pre-compaction file and the mirror it continues into carry the SAME `bridgeSessionId`. Measured on a real pair (16 MB parent + 3.1 MB mirror, same folder): **neither size nor first-event date tells them apart** — the mirror is *smaller* (it starts fresh at the compaction point) and *looks newer* (its first event is the compaction timestamp, later than the parent's). The parent's very last line is a `{"type":"continued-in","continuedInSessionId":"<mirror>"}` marker, after which the parent file goes quiet; the mirror keeps receiving new lines afterward — **the CLI keeps writing to the mirror, not the parent, once compaction happens.** `continued-in` is NOT a safe merge signal by itself: the same parent file carried a *second* `continued-in` record earlier, pointing at a transcript with a completely different `bridgeSessionId` (a genuinely independent session) — only a `bridgeSessionId` match is trustworthy.
  - **First cut of this fix kept the earliest file and dropped the mirror outright — wrong, caught in review before merge.** Given the CLI keeps writing to the mirror, discarding it forever would make every post-compaction message invisible to the cache: a session that compacts and keeps working loses all *later* activity, which is a worse failure mode than the double-count it replaces (double-count is a visible cost anomaly; silent loss of live activity is not visible at all, and this machine compacts routinely — nominal case, not an edge case). The design below is a real union instead.
  - **Copied tails often retain timestamps, but time order does not establish identity.** An independent member can have thousands of its own messages before another member's `modified`. Complete conversation UUID coverage permits an exact union: exclude the UUIDs already present in preceding members. Timestamp cutoffs remain a compatibility fallback for legacy transcripts, with the limitations below.
  - **Detection is full-read-only.** `readSessionFile()` extracts `bridgeSessionId` from the first `bridge-session` record it sees; `readSessionDisplayHeader()` (the incremental/header-only refresh path, capped at 256 KB / 500 lines) never attempts it, because the record is not reliably near the head of the file — on the real mirror fixture it sat at byte ~3.08 MB of a 3.08 MB file, past the cap. A `readSessionFile()` full read still happens once per file, the first time it's seen (the "NEW file" branch of `refreshFolder`), so the value is captured and then persisted in `session_cache.bridgeSessionId`, carried forward unchanged by every later header-only merge.
  - **Members with a contribution keep their own `session_cache` rows.** `mergeBridgeGroups` groups top-level rows by `bridgeSessionId` and orders them by `created`, then `sessionId`. With complete UUID coverage, each contribution excludes preceding UUIDs, even when its own messages have older timestamps. A continuation attaches to the predecessor with the most shared UUIDs, breaking ties by the latest shared position in its message sequence and then predecessor `modified`; a merged predecessor resolves to its visible root. If that predecessor has later activity, or there is no shared UUID, the contribution remains independent. Pure duplicates contribute no row.
  - **Cached merge labels do not prove that a group is still correctly derived.** Ordinary cached-file refreshes retain their merge labels. New-member discovery and deletion-driven promotion re-read histories in `refreshFolder`, on the calling thread: main for watcher refreshes, the Projects query worker for reconciliation. Startup and remote subsets use the scan worker. Each merge excludes gone predecessors and derives contributions, metrics and search entries from the surviving histories. An unchanged watcher group stays stat-only. See "Issue #534 follow-up triage" below.
  - **`mergedIntoSessionId` rows are excluded from sidebar/session-count listings, but their contributions count in message/token aggregates.** `buildProjectsFromCache` rolls the contributions and activity onto their visible root; `getTotalCounts().totalSessions` excludes merged rows. Complete UUID coverage makes the contributions disjoint by message identity, not by timestamp: their date ranges can overlap. A plain `SUM` of `session_metrics` therefore remains correct.
  - **Residual gaps, named rather than hidden**: (1) the transcript viewer (`read-session-jsonl`) still resolves a sessionId to exactly one physical file, so opening a grouped session shows the selected physical part only. The Parts menu and search can open other parts separately; there is no stitched view. (2) FTS search body for the winner is built from its own `textContent` only (pre-compaction text); the mirror keeps its own, separate search entry (its post-compaction `textContent`), so post-compaction text is findable but surfaces as a second, unlabelled-in-the-sidebar search hit rather than under the visible session's own entry. Both are scoped follow-ups, not silently-accepted data loss — nothing here drops tokens, messages, or the ability to eventually find the content, only the "one unified view" polish.
  - **Winner tie-break is `created`, then `sessionId` string order, and can be picked "wrong" in a narrow case**: if a session is short enough that the mirror's recopied context window covers its *entire* history, the mirror's own unfiltered `created` can tie the true parent's. The sessionId string tie-break is then arbitrary. This does not affect correctness of totals (the group still partitions all activity with no double-count either way) — only which of the two sessionIds ends up as the visible "primary" one. Not fixed here; flagged for whoever hits it.
  - **Open question #1 (absence)**: a transcript with no `bridgeSessionId` is never grouped with anything — `mergeBridgeGroups` only builds a group when the field is a non-empty string, so old-format transcripts and any layout that never emits the field simply keep their own row, exactly like today.
  - **Open question #2 (which file keeps being written)**: established by measurement above — the mirror, not the parent. That is exactly why the mirror is never discarded: dropping it would silently erase every message written after the compaction, for as long as the session keeps being used. The union design keeps both files' rows, forever, each independently refreshed.
  - **Open question #3 (existing databases)**: repaired on the next index pass, not left alone. `bridgeSessionId` and `mergedIntoSessionId` are added purely via the schema-reconciliation block (not a numbered migration — deliberately, to avoid coupling `migrations.length` to unrelated migration-ordering tests; see `db-schema-reconcile.test.js`'s "foreign higher-version" precedent for why reconciliation is the version-independent mechanism). Their absence sets `mustReindex = true`, which wipes `session_cache` + `cache_meta` + the `initial_scan_complete` marker, forcing every folder through the now-merging indexer on the next scan — the same repair path already used when `fileMtime` (v7) or the fork subagent columns (v4) were introduced.
  - **"Open on claude.ai" (issue #213).** `buildProjectsFromCache` passes `bridgeSessionId` to the renderer (`null` when absent). `bridgeSessionUrl()` in `public/bridge-url.js` turns it into `https://claude.ai/code/session_<suffix>`: the transcript record carries `cse_<suffix>`, the CLI descriptor and the web URL carry `session_<suffix>`, and the suffix is the same (measured on local transcripts that mention both forms). Any other shape, or an id with a character outside `[A-Za-z0-9]`, gives no URL and the row shows no button. The button (`.session-bridge-btn` in `buildSessionItem`) opens the URL through `window.api.openExternal`, whose main-side handler already refuses anything but `http(s)`.

- **Working-set restore retries until indexing is done, not once.** `populateCacheViaWorker` streams `sessionMap` one folder at a time on a cold start, so a saved working-set id can be missing for many ticks before it's genuinely indexed. `createRestorePlanner()` (`public/restore-plan.js`) is ticked from every `projects-changed` handler and from `updateIndexingBanner` on `payload.done`; it keeps returning `'wait'` until every saved id is indexed (as a row primary or via a row's `mergedMemberIds`) or indexing is over (then the rest is presumed deleted), restoring incrementally in `auto` mode and asking once (`askOnce: true`) in `ask` mode instead of re-prompting per tick. The end of indexing reaches the renderer on its own `indexing-finished` channel, sent at the end of **every** `populateCacheViaWorker` run, warm start included: `indexing-progress` is first-run only, so a warm start never told the planner that indexing was over and a saved session missing from the index left the "Finishing indexing" toast up for good. When the planner gives up (indexing over, or the tick cap) it returns the saved entries it never found as `unavailable`, and `tickRestorePlanner` names them in a "Not restored" notice. The end is also pullable (`get-indexing-state`, read once when the planner starts) because the startup scan can finish before the renderer listens, and `markRestoreIndexingDone` reloads the projects before the final tick because the last folders may not have reached `sessionMap` yet. See `test/session-restore-cold-cache.test.js`, `test/restore-unavailable.test.js`. A persist during that window keeps the entries not resolved yet (`pendingRestoreEntries`: the planner's pending ones, the ones awaiting the restore toast, and `restoreInFlight`, those handed to `runRestore` while their live-elsewhere check and open are awaited, even across two overlapping restores), otherwise any click or close would erase them from `openWorkingSet` before they are reached; see `test/restore-pending-persist.test.js`. A saved entry marked `fresh` (a local session with no transcript yet, see docs/session-restore.md) counts as indexed for the planner, and `runRestore` starts a new session in its project for it; see `test/clear-pending-persist.test.js`.

- **`restoreOnStartup: 'lazy'` (Restore on click) resumes nothing.** It ticks the same planner as `auto` (incremental, not `askOnce`), but `tickRestorePlanner` puts each candidate in `dormantWorkingSet` at its saved index instead of calling `runRestore`, and the sidebar marks those rows `.dormant` and keeps them visible. `persistWorkingSet` splices dormant entries back at their saved place, like skipped live-elsewhere ones, so a session never clicked survives further restarts. A session the user opens does not end the planner in this mode (`sessionOpenedOutsideRestore` is ignored): nothing is resumed behind the user's back, so there is no reason to stop marking the rest of a cold index. `openSession` drops the entry from `dormantWorkingSet` only after `openTerminal` succeeds, next to `skippedWorkingSetEntries.delete`: a resume refused by `guardResume` or a failed open leaves it dormant, and `persistWorkingSet` keeps a dormant or skipped entry whose open entry is `closed`, so neither drops it from the saved set. **Don't restore** in the session context menu (`dismissDormantSession`) is the way out of the set without spawning `claude`; the delete button calls it too. Entries the planner has not reached yet are kept by `pendingRestoreEntries`, so a persist during a cold index (a click, a close) does not drop them. `revealDormantSessions` (sidebar.js) un-collapses the project, worktree and slug groups holding a `.dormant` row, twice: on the tree `renderProjects` builds, before morphdom, so a group created after the marking is open, and on the live sidebar after marking, because the age-based collapse already applied on the first render and morphdom keeps an existing header's collapsed state. `navigateSession` (grid-view.js) includes dormant rows outside the grid and opens the one it lands on, except on a key auto-repeat (`e.repeat`), which cycles the open sessions only, so holding the key never resumes one dormant session after another; a failed open there is logged. `openSession` returns the open already in flight for a session (`openingSessions`, see `.ai/contexts/session-state.md`), so a double press or a double click starts one `openTerminal`; a click on a session whose reattach-only open is in flight is not joined to it but runs after it, so it resumes the session when no PTY was left. `openSessionNow`'s early return on an open member of the row waits first when that member's open is in flight (in `openingSessions`, and not this open), so a second click on the row or the session keys landing on a dormant sibling never clear the row before that open settles: if the member is open then, the row is cleared and the member shown; if not, the call returns and leaves the dormant members, unless the open it waited for was automatic and this one is not (a click during a member's reattach-only open that found no PTY), which then resumes that member. When a click resolves a dormant session to a continuation, `openSession` moves the `dormantWorkingSet` entry to the new id with the other saved-entry maps, so the old id is neither marked nor saved again; when that continuation is already open, the already-open branch of `openSessionNow` drops the moved entry before showing it. In lazy mode the remap also moves a candidate the marking has not reached from `restoreInFlight` to the continuation id (`open.continuedInFlight`), so the marking skips it and a persist meanwhile saves it under the new id; when that open settles (`settleContinuedInFlight`, from `openSession`'s `finally`) the entry leaves `restoreInFlight`, and becomes dormant under the new id unless the continuation is open, so a refused or failed continuation stays marked and saved. The marking also skips a candidate the user opened while it awaited once that open has settled (its entry in `openSessions` is not `closed` and it is not in `openingSessions`); one whose open is still in flight is marked, so a failed open leaves it marked and saved, and the open's own `clearDormantRow` drops it on success. It takes a candidate out of `restoreInFlight` once it marks it, so a persist during a later reattach does not write it twice. Reattach-only opens pass `continuationResolved: true`: they reattach the PTY saved under that id, never a continuation's. The marking's reattaches also pass `activate: false`, and `openSessionNow` honours `activate` (with `activeFrom`) on its early returns too, so they never change the active session: a session the user opens while the marking runs stays shown. The marking counts a candidate as reattached only when that id is then open and not `closed` in `openSessions`; any other outcome, including the `undefined` return when its reattach waited on another member's open (production rows carry `headSessionId`, so `rowOpenId` on a member looks at the head first) and that open failed, falls through to the clear-or-mark branches, so the candidate is cleared when its row is open and marked otherwise. When the awaited open succeeds the candidate's row is open and it is cleared; its own PTY, still running, is not reattached. While the lazy branch awaits `getActiveSessions` and the reattaches, its candidates sit in `restoreInFlight`, so a persist in that window (a dismiss, a delete, an exit) keeps the ones not handled yet. A renderer reload never spawns: `reopenActiveSessionAfterReload` and, for the other candidates, `tickRestorePlanner` open a session whose PTY `getActiveSessions` lists with `reattachOnly`, and `open-terminal` in main answers `{ ok: false, notLive: true }` instead of spawning when that PTY has exited since the snapshot; `openSession` then drops the terminal entry and returns `false`, and the session is marked dormant. A saved member of a merged web-session row (#551) has no `sessionMap` entry of its own: the planner offers it through `mergedMemberIds` (#558), and `indexedSessionById` gives the lazy marking, the reattach and `navigateSession` a session object under the member's own id. `indexedRowOf` maps a member to its whole row through `localMergedMemberRows` (rebuilt by `dedup`), falling back to a scan of `sessionMap` only for a remote row's member: the marking clears, instead of marking, a candidate whose row already has an open member whose open has settled (open and not `closed` in `openSessions`, and not in `openingSessions`), so after a reload a member reattached earlier or later in the saved order leaves no other member of its row dormant; a member whose open is still in flight (a click during the `getActiveSessions` await) does not count, so the candidate is marked, stays marked and saved if that open fails, and is dropped by the open's own `clearDormantRow` if it succeeds. That clear also drops the members of the row an earlier tick marked, which happens when they were indexed into the row after its open member opened; and `navigateSession` opens the whole row when it lands on a dormant member of a row with an open member, so `openSessionNow` shows that member and clears the row rather than resuming a second one. Row marks go through `sessionItemEl`, which finds a member's row: `syncDormantRow` sets `.dormant` from every id of the row, and `clearDormantRow`, run when a session opens or is shown already open (including `openSessionNow`'s early return on another open member), drops every dormant id of that row, since the row is then open. A row click (`openSession`, not automatic, no member open) is retargeted to the row's first dormant id in `rowSessionIds` order, which for a click is the head first (#564), so the newest marked part; **Don't restore**, Delete and the slug-group fold check use `rowSessionIds`. See `test/restore-lazy.test.js`, which loads the shipped functions and `sidebar.js`.

- **Neither the working-set restore nor the reload path resumes a session that is live in another process.** `runRestore` and the post-`loadProjects` re-open of `sessionStorage.activeSessionId` call `openSession(..., { automatic: true })`, which skips the session without a prompt when `guardResume` reports it live elsewhere; the skipped entry is not activated, stays in the persisted working set at its saved position, and is reported by a one-line notice. See `.ai/contexts/cli-session-state.md` ("Live elsewhere").

- **`session_cache.scheduleSlug` holds nullable schedule provenance.** The runner writes the schedule identity on its pre-seeded user record. Schema reconciliation adds this column without a reindex or cache wipe; runs indexed before the marker stay null unless their transcript supplies it on a later read. A prompt prefix or matching CLI slug does not establish provenance. Only a non-empty `scheduleSlug` creates a sidebar group; interactive conversations keep separate rows even when their CLI slugs match. Group Archive continues to stop and archive scheduled runs. See `.ai/contexts/schedule-runner.md` for grouping and historical-run limits.
- **SDK-launched sessions are hidden from the project list, not from the index.** Programs driving Claude through the Agent SDK (the brain-runner's `claude -p` episodes, a Python review tool spawning one session per file batch, strap's developers) write ordinary top-level transcripts in the project's folder: `isSidechain: false`, no `subagents/` directory, and no record pointing back at the session that started them. They cannot be nested under a parent the way Task subagents are; the only reliable marker is the `entrypoint` field the CLI stamps on every record (`cli` when typed in a terminal, `sdk-cli` / `sdk-py` / `sdk-ts` for the SDK; measured 2026-10-07: ~4 500 SDK transcripts against ~540 interactive ones on one machine). Rows stay in `session_cache`, `session_metrics` and FTS, so the heatmap and token totals still count that activity.
  - **What `session_cache.entrypoint` holds.** The first `type: 'user'` record's `entrypoint`, or `cli` as soon as any user record says `cli` (an SDK session someone resumed and typed into is theirs again — 5 strap developer transcripts measured). `''` when the first user record carries none: a scheduled run is pre-seeded by `createScheduleSession` without one, then resumed by `claude --resume -p` whose records say `sdk-cli`, and must stay visible. A non-string value counts as none. `NULL` means not read yet. A Codex rollout holds `''`, or `sdk-codex-exec` when its header's `originator` is `codex_exec` (a non-interactive `codex exec` run), so the same filter hides it (#1145; see [cli-harnesses.md](cli-harnesses.md), "Codex adapter").
  - **The column is added without a cache wipe.** Unlike the other reconciliation columns it does not set `mustReindex`: when it was added, `db.js` ran before `requestSingleInstanceLock` in `main.js`, so a refused second launch would have emptied the running instance's cache, and a scan failing after the wipe would leave the app empty. (`main.js` now acquires the lock through `acquireInstanceLock` before it starts the writer; see [session-index-writer.md](session-index-writer.md).) Existing rows keep `NULL`, which `buildProjectsFromCache` treats as visible, and `backfillEntrypoints()` (started from `get-projects`, once per process, 200 rows per `setImmediate` tick) fills them with `readSessionEntrypoint`.
  - **`readSessionEntrypoint` avoids reading interactive transcripts.** It reads 256 KB chunks until the first user turn (an SDK prompt is first written as a `queue-operation` line that can exceed 256 KB on its own: 190 of ~4 500 SDK transcripts measured); a non-SDK one is returned as is (so a session pre-seeded without an entrypoint and later typed into stores `''` here but `cli` from `readSessionFile`; both are visible, only `sdk-*` matters), and only an `sdk-*` one is scanned further for a `cli` user turn, in full up to 2 MB, and beyond that only its first and last 256 KB on the live path (`refreshFolder` runs it at every watcher flush, and the turn just typed is at the end; a full read of a 14 MB transcript costs ~250 ms of main thread), but in full from `backfillEntrypoints`, which runs once per row (sizes measured over 4 495 SDK transcripts: p50 44 KB, p99 711 KB, max 13 MB). `refreshFolder` calls it on the header-only branch for a cached `sdk-*` row, because a turn typed in a terminal lands at the end of the file, beyond the header.
  - **What stays listed.** `hiddenSdkSessionIds` hides `sdk-*` rows while the global `hideSdkSessions` setting (default on) is set, except a session open in a terminal (`activeSessions`, not exited) or in the saved working set (`global.openWorkingSet`), so neither disappears from under the user nor fails to restore, and except a parent whose compaction mirror (`mergedIntoSessionId`) or rolled continuation part is not SDK or is itself open or saved. Visibility is decided at the row's root and applied to every part and its subagents. Subagent rows of a hidden session are dropped too (they would otherwise land in "Orphan subagents"), and a local project left with only hidden rows gets no empty header from the on-disk folder pass. Remote projects retain that header and its launch button even when all SDK rows and their children are hidden (#1109). Explicitly hidden projects still stay hidden. Because `activeSessions` is read when the list is built, opening an SDK session afterwards (a resume from search, a trigger, a remote attach) calls `revealIfSdkSession`, which sends `projects-changed` so the renderer reloads the list with it. The saved-working-set exemption only holds while the entry stays in `openWorkingSet`: `persistWorkingSet` (`public/app.js`) re-adds the entries the restore has not resolved yet (`restorePlanner.pending()`, and `restoreAwaitingConsent` while the restore toast is unanswered), so a persist in the middle of a cold restore does not drop a saved SDK session that is not indexed yet.

Merged sidebar entries include `mergedMemberIds`, the ids rolled into their visible representative (#547), ordered newest-first by `modified`, then by session id for ties; rows with no members carry an empty array. `headSessionId` identifies the newest-modified part, comparing each cached part's own `modified`, not the row's aggregated value. Ties follow `mergedMemberIds` order, with the representative last; an unmerged row uses its own id. The projects IPC payload preserves this order. Running filters, ordering, active highlights, activity indicators, grid cards and keyboard navigation consider the representative and its members. `rowHeadId` reads `headSessionId`, falling back to the representative for older payloads. Clicking the row or choosing Refresh screen prefers the head's non-closed open tab, then the other members newest first, then the representative. When none is open, a local row passes the head's id and the other part ids to the continuation flow. Continuation candidates already belonging to the row (the representative or a merged member) are excluded, so a representative that is the head is resumed without an offer to reopen its own mirror. Before resuming, the live-elsewhere guard checks the head, representative and all merged members in one batch, even when a caller already supplied the head's liveness. Only the chooser's own fresh batch answer for the selected head is reused; each live part must pass the existing manual, automatic, scheduled-run and background-attach rules. The sidebar's stored row identity stays the representative. Fork, Resume with config and View messages pass the head id while preserving the row metadata. A remote transcript-only row click does the same. View messages reads that part only. Name, pin and archived belong to the conversation: `conversationMeta` reads all parts, including compaction mirrors and live background parts. Any pinned part pins the row; only every part archived hides it. The newest user `nameRevision` wins, otherwise the root name is used. Archive, Unarchive, Pin, Unpin and Rename resolve parts main-side and write all of them in one SQLite transaction; Rename updates every indexed search title in that transaction. `set-star` takes the desired boolean instead of toggling each part. `conversationMemberIds` resolves from any part, including an unindexed live background head, using the same cached background graph and mirror membership as display. The same groups now include proven linear continuation parts, through `continuationRollup`, before SDK and archive filtering. Search, subagent ownership and Delete use every rolled part.

Stop still targets one live member per click, representative first, then members newest first. Archive attempts to stop each open or running part on its actual host before hiding the representative; a local "not running" or remote "session not found on that host" reply also permits archiving, while other stop failures or a live background job refuse it. `annotateRemoteAttachable` chooses `remoteAttachSessionId` from parts with a live descriptor on the row's host: the head first, then the representative, then the other members. It evaluates attachability on that descriptor, and the sidebar sends that same id to `open-terminal`; a row with no descriptor remains a transcript-viewer click. Host blocking and adapter support still apply. It also sends `remoteMemberDescriptorSeen`, a map of each merged member id to whether its own live descriptor was seen on that row's host (#556). Archive uses that member's flag when its remote state is unseeded or unknown; the representative keeps its own `remoteDescriptorSeen`. A confirmed alive or dead state takes precedence. Payloads without the member map retain the previous descriptor fallback. Single-row Archive (`.session-archive-btn`) and slug-group Archive (`.slug-group-archive-btn`, `public/sidebar.js`) first call `planSessionArchive`: every local part is checked for background jobs before any dialog or effect; a refusal blocks the whole action. PR1's `planSessionStop` supplies targets and their locations. One danger confirmation covers the whole action when it has targets; Cancel stops and archives nothing. With no targets it archives immediately. Execution stops only planned targets, skips rows whose stop or persistence fails, and offers a ten-second Undo for exactly the successful rows, including after confirmation. Stopped processes stay stopped. The `archive-sessions:` notice id is outside project Undo reconciliation, so project reloads cannot clear it. Re-archiving a row rebuilds any older Undo without that row, preserving Undo for its remaining rows. Attach-only confirmation text describes detach and omits a zero-process stop count. Folder Archive (`archiveProjectFolder`) uses the same pre-dialog planning and `confirmSessionArchivePlan` recheck as row and slug-group Archive. Its options dialog names up to five running local/remote targets and their places, followed by +N more, and is danger only with process-stop targets. New targets require a second dialog. With no sessions or disableable schedules it archives immediately. A refused stop prevents every session and folder archive (processes already stopped stay stopped). Delete refuses while any part, including the representative, is live or has a non-closed tab, before requesting a preview or opening a dialog. It never stops a process. The asynchronous preview and the action both run the full main-process guard over all parts, including background jobs, unknown state and processes outside this window; a refused preview shows a notice before confirmation. Remote deletion remains refused. Delete uses the same main-side `getConversationPartIds` resolver as Archive, Pin and Rename. It resolves the union of every part's transcript and subagent-directory targets through `resolveRowDeletionTargets`, using one member snapshot passed explicitly to the guard and checked against the preview and current membership before removal. If any part is missing, unreadable or refused by containment, the whole delete fails before removal; a single transcript-less placeholder remains dismissable. A successful delete clears every part and its subagents from cache, search and touched-file state, and clears every part from renderer pending/session maps, dormant restore state and open tabs. Preview returns `parts`, and the confirmation counts parts when there is more than one. The merge ownership rules remain unchanged.

`test/conversation-metadata-564.test.js` exercises public builds and shipped IPC handlers with a disposable SQLite store. Its fixture uses native better-sqlite3 when compatible, otherwise Node 22 `node:sqlite` with savepoints, accepting both `NODE_MODULE_VERSION` and `ERR_DLOPEN_FAILED` native-load failures. It never rebuilds shared native modules or starts Electron. The Ubuntu and Windows CI matrix invokes this file on Node 20 and 22: store scenarios run with a compatible native module, skip on Node 20 when its native ABI differs, and use the SQLite fallback on Node 22 when needed. `test/conversation-store-fixture-564.test.js` injects the self-registration failure on Node 22; `test/sidebar-bg-sessions-names-5645b.test.js` reproduces the registry-name regressions without Electron.

## Local background sidebar rows (#620)

The shared conversation resolver separates current identity from hosting. Cached
jobs in working/blocked/done/stopped/failed can extend a complete unique local
continuation to an exact unindexed target. Canonical scope comes from a scoped
cache row first; a present row without projectPath is ineligible and is omitted
from the facade. Otherwise a confined absolute PROJECTS_DIR/folder/target.jsonl
path fixes the target folder without filesystem lookup. Existing folder metadata
fixes its project; only exact source-folder equality may supply a missing mapping.
Unknown, foreign, remote or contradictory scope cannot authorize a merge. A
descriptor must agree with this canonical scope; disagreement discards its
contribution, preserving independent proof and preventing duplicate foreign rows.
Indexed, bridge, cached-job and descriptor paths all enforce the same boundary,
graph completeness, unique root and 32-hop limit. Current proof is recomputed,
never latched. Cached transcriptPath crosses main and worker snapshots and its
structural change requests the existing job notification; no extra scan occurs.

Both archive views and operation membership share this proof. Merge metadata
before filtering; aggregate indexed counts once. Unindexed parts have unknown
own title/date and zero messages unless a current accepted descriptor supplies
them. A genuinely descriptor-only row preserves explicit aiTitle:null (#715).
Pin/Rename/Archive/Delete use all proved parts. Unindexed Delete still passes a
null cached folder to the existing all-folder on-demand filesystem resolver;
fresh per-part guards and whole-set/missing-target checks remain mandatory.
Sidebar Archive/Delete retain the existing stop/detach prelude for every part.

An exact local, non-exited attach chooses its cached target as representative and
head, even for descriptor-free done/stopped/failed. Without attach or hosting,
the indexed root is representative and the newest indexed part remains head.
An unindexed target remains a member with identityJobId/identitySessionId; without
attach/hosting it does not displace the indexed head. Closing an attach restores
those choices. Working/blocked may host through the exact attach fallback;
done requires a matching live bg descriptor; stopped/failed never host. Both
bgJobId/bgSessionId are absent during identity-only gaps. No synthetic standalone
finished-job row is invented. Removing the last current identity proof drops an
unindexed member. An attach by itself cannot retain it. Shared operation parts
include these identities, with no parallel display-only member class.

A live registry `name` overlays a row's display name only when `nameSource`
is `user` and the database name is absent or still matches the launch/custom-title
name (including its `name (N)` form). A Switchboard rename always wins, for
interactive and background rows alike. Names are selected after display merges:
a user-named bg head comes first, otherwise the most recently modified user-named
part supplies the name, with start time and UUID/name breaking ties. Descriptor
order cannot change the selected name. A matched live background descriptor's
status reaches the activity projection; the cached CLI list status does not.
A closed PTY or transcript head turn wins: descriptor `busy` supplies the busy
slot only for an open or unknown turn, so a frozen bg descriptor (seen in a
field audit) cannot reopen a closed turn. A closed working turn retains
its background-work display. Descriptor `waiting` requests attention, including
for a hosted done job.

A descriptor-only row carries `aiTitle: null`, so the renderer's `dedup`
merge cannot keep the generated title copied from the original conversation
during handoff. Its fallback title is the descriptor `name` through `summary`,
unless `nameSource` is `collision`. A descriptor name without
`nameSource: user` never becomes the row's `name`.

### Session names and transcript refreshes

`session_cache.customTitle` retains the parsed title separately from the editable
`session_meta.name`. The full reader retains the last `custom-title` and records
an empty string for a known absence. The refresh reader scans at most 256 KB /
500 lines of the head for display fields, then at most 256 KB of the tail for
titles, plus one preceding byte to check the line boundary. A complete first
line is retained; a partial one is dropped. It returns `headTitle` and `tailTitle`
separately (and `customTitle` as a compatibility fallback). Refreshes choose
`tailTitle || cached.customTitle || headTitle`: an old head-only title cannot
replace a known cached title after a long title-free gap.
Malformed trailing records are ignored. Small files reuse the head buffer,
scanning all its lines for titles. The hot path never scans the omitted middle,
so a title appearing only there cannot be discovered without a full scan.
A CLI `/rename` followed by more than 256 KB of output before the next refresh
is missed until the CLI writes the title again.

`session_meta_fields.transcriptTitle` stores the transcript title observed when
Switchboard saves a user rename. Transcript writes cannot replace that name
while their title still matches this baseline. Titles differing only by a terminal
numeric deduplication suffix (`X (3)` and `X`, in either direction) also match:
a CLI `/rename` differing from the baseline only by a ` (n)` suffix cannot
override a Switchboard rename. A name typed in Switchboard is never affected
by this suffix rule. A different title, such as `/rename Z`, can replace it.
In the pure precedence function, a NULL baseline matches no title. Local cache
upserts first establish a missing baseline from the first transcript title
observed, preserving the user name. `session-name.js`
provides the pure precedence function shared by the SQLite writer, Projects
worker and cache-effects recorder, including full scans, direct writes and
restart recovery. The recorder reads name provenance and the baseline with
`getMeta(id, true)` so search-index titles agree with the stored user name.
Re-keying user metadata carries the baseline with it. Updating only a baseline
preserves the name field's existing revision, so it cannot outrank a newer user
rename during a re-key. A baseline-only write for a field without a revision
stores 0, older than any minted revision. The revision index and MAX(revision)
allocator accept 0; actual name, star and archive edits still mint positive
revisions. Rekey comparisons and background sidebar name selection treat a
missing revision as 0 and prefer any positive revision; rekeying preserves an
existing revision and copies a field without one as 0, without minting an edit.
Thus a two-hop legacy rekey cannot displace a newer user rename, whether or not
the legacy name's baseline was hydrated first. Positive revisions minted for
legacy baselines under v0.0.96 are not migrated: they cannot be distinguished
from real user edits.
Collision-named jobs and descriptors still suppress transcript name promotion.

The version-2 title backfill invalidates old cached titles once on writable
schema reconciliation for local top-level rows only, preserving remote/subagent
titles and baselines, session rows and user names. It resets local user title
baselines to unknown so the repair backfill can hydrate them without treating
an old first-title correction as a new CLI rename. A local cache upsert
establishes a missing baseline from the incoming transcript title, including
full scans that delete the previous cached row before inserting it again.
While the baseline is NULL (after an upgrade, before the backfill has run, or
when it skipped a live file), the first transcript title observed becomes the
baseline and preserves the Switchboard user name. The next distinct `/rename`
can replace it. The upsert hydration is shared in
`session-name.js`. Remote/subagent NULL baselines left by earlier
migrations do not absorb their next `/rename`. Actual metadata edits and
re-keying field-less legacy metadata receive the next revision; baseline-only
hydration is the exception above.
Existing local rows with an unknown title
are selected through `getCachedMissingCustomTitle`: only session id, folder and
file mtime for rows with `customTitle IS NULL AND parentSessionId IS NULL`.
They are backfilled once by `workers/scan-session-titles.js`, using the existing
bounded head/tail reader off the main thread. It handles unknown titles only
and chooses `tailTitle || headTitle` (or an empty string if neither exists);
its input rows have no cached title. The backfill writes the title
when the row's file mtime still matches and its title remains unknown. It also
establishes missing user baselines and repairs transcript-owned names when no
collision job/descriptor suppresses promotion. A concurrent refresh or
Switchboard rename is preserved. An empty string means a
known absence of a title; `NULL` means it has not been backfilled yet. Cache
upserts bind omitted titles as `NULL` and preserve a known title on conflict
when the incoming title is unknown, including header-only refreshes with no visible title.

The projects request snapshots cached sidebar descriptors and job state/name/session/transcriptPath,
plus the attach PTY's UUID, job id, cwd and host. These projections participate
in the request version alongside the DB, active sessions and remote roots.
`workers/projects-query.js` supplies them to `session-cache.init`, so both
archive views apply the background overlay within their worker build. Main
does not scan descriptors or jobs, traverse continuation indexes or resolve
worktree paths during a reload. The existing version checks detect changes
to registry names and job liveness while a build is pending.
The request also carries `liveVersion`, the serialized non-DB projection.
A read-only reply may ignore DB-only changes during cold population, but a
live-version change uses the relay's bounded retry path. The existing caller
deadlines still apply; after the third live conflict an effect-free reply is
delivered flagged stale instead of rejected (#1125, "Projects query worker").

`get-projects` starts the custom-title backfill without awaiting it, before
requesting the projects worker. The backfill promise is retained even when
there are no eligible rows, avoiding a full cache query on every reload.
Successful batches notify the sidebar and update the DB revision; a failed
worker can be retried. Eligibility and filename construction occur once on
main; bounded transcript reads remain in `workers/scan-session-titles.js`.

`test/sidebar-bg-sessions-620.test.js` exercises disposable descriptor and job files,
continuation indexes, the cache's public sidebar operation and shipped DOM
rendering before/after indexing. `test/dom-sidebar-bg-badge.test.js` also pins
merged-member badge lookup.

## Sidebar group auto-collapse (#1249)

`renderProjects` collapses a project or worktree header on its own when the
project path is missing, the project matched a search with no session, or the
group is stale: its first row (after the running/starred sort) is older than
`sessionMaxAgeDays`. A group holding a running row is never stale
(`groupIsStale` checks `rowIsRunning`, which covers live PTYs, pending spawns,
running schedules and live background jobs). A project is also not stale while
one of its rendered nested worktrees holds a running row, because the worktree
groups live inside the project's `.project-sessions` and a collapsed parent
hides them. This matters on a cold start: a background job shown from its
descriptor alone carries `modified = descriptor.startedAt`, which is days old
for a long-running job. A group holding a schedule re-enable offer is never
auto-collapsed.

Automatic state is carried by `data-auto-collapsed` on the header:
`"1"` for an automatic collapse (`autoCollapseHeader`), `"filter"` for a header
the age rule left open only because a search or the Starred/Running filter is
on (`applyAgeCollapse`). A header click removes the marker before toggling, so
the state becomes the user's. The morphdom hook (`carryGroupCollapse`) takes
the freshly computed state when the previous header still carries the marker
matching its state (`"1"` and collapsed, `"filter"` and expanded); otherwise it
keeps the previous state and drops the marker. So an automatic collapse lifts
once its reason is gone, a filter opens an automatically collapsed group and
clearing the filter collapses it again, and a header that was open without a
marker, or that the user toggled, keeps its state. A programmatic reveal
(`revealDormantSessions`, jump to a session) removes `collapsed` and leaves
`"1"`, which no longer matches, so the reveal is kept. Nothing is persisted: a
restart recomputes every header.

## Bridge history divergence

Issue #524: a shared `bridgeSessionId` is not proof that all messages before a
previous member's `modified` are copies. An older member can keep receiving
messages after a newer member stops; the timestamp cutoff then discarded every
message of the newer member, omitting its row on full scans and deleting an
already-cached row on incremental scans.

`readSessionFile` returns transient conversation UUIDs, coverage and message
payload signatures. Complete UUID coverage deduplicates title selection, search
body, counts and daily metrics against the preceding UUID union without changing
original timestamps or file mtime. An own assistant reply retains an inherited
prompt as its display title while excluding that prompt from counts and search.
The arrays are removed before worker `postMessage` and database upserts.

Ordinary watcher flushes retain the incremental strategy: unchanged files are
skipped, changed cached files use the bounded display header and the existing
shared continuation-index budget. Neither refresh nor warm reconciliation queues
a full scan of unchanged bridge members. `refreshFolder` computes synchronously
on its caller's thread. The watcher awaits the main-side writer facade and its
write ACK; Projects reconciliation calls the same core inside its query worker. Counts, FTS bodies and bridge
labels stay cached until members are fully read anyway, just as other live
transcripts do. Full scans and new-member merges attach continuations to the
UUID-sharing predecessor's visible root rather than the earliest unrelated member.

New-member discovery retains the round-one main-thread merge. A new bridged file
can cause its predecessors to be read in full to compare UUIDs; this is a rare
compaction/discovery event, but a 200+ MB predecessor can still block the interface
and increase main-thread memory. Moving this one-off discovery merge to a worker
is follow-up work, not part of ordinary flushes. Deleting a predecessor similarly
re-reads surviving members once, restoring UUIDs and metrics removed by the old
winner, including an independent promoted member. Remote deletion-only subsets
perform this restoration in their existing worker. Subset enumeration is limited
to the requested files, but `mergeBridgeGroups` can still read cached siblings
and unrelated unsettled groups; it is not a bound on total transcript I/O.

Legacy transcripts with no known UUID evidence retain the timestamp fallback
when it contributes messages. When the fallback is empty, or any UUID evidence is
available but a predecessor lacks complete coverage, full histories are compared
using known UUIDs and role/message payload signatures. Distinct known UUIDs
always remain distinct even when their text is identical. Signatures compare
payloads only when at least one side lacks a UUID. Copied payloads are
excluded from a recovered row's title candidates, body, counts and metrics, while
its distinct messages survive. Equal UUID-less payloads cannot distinguish an
independent repeated turn from a copy; timestamp fallback on wholly UUID-less
histories can also omit distinct older turns. This is a disclosed legacy
limitation, not an exact identity guarantee. An unreadable predecessor does not
establish overlap; a readable member with its own contribution stays independent.

Signature evidence is read lazily, after the row read. When that bounded re-read
fails (the file was locked or deleted in between), `messageSignatures` is
`null`, meaning unknown, not empty (#1189). If a predecessor's evidence is
unknown, or the member's own evidence is unknown and no own UUID decides, the
member is not re-derived: it keeps its fresh or cached row and the whole group
is deferred. `mergeBridgeGroups` returns the group's session IDs in `deferred`
and clears `fullReadStamp` on every group row it upserts, so the next startup
selects them again instead of trusting a recovery computed without exclusions.
The startup worker also records each member as a deferred source
(`bridge-evidence-unknown`), and `deferStartupSources` then withholds the existing
rows of the group as for any other deferred bridge source.
This guarantees recovery, not the absence of a temporary over-count: a deferred
member that is new to the index is still published from its raw read, copied
messages included, with a null stamp, until the next merge with readable evidence.

Remote mirrors are never part of local startup selection, and the remote indexer
only rescans folders its sync reports as changed or that are missing from the
cache, so a null stamp alone would never bring them back. A non-startup scan
therefore returns the group's IDs as `bridgeDeferred`. `writeScannedFolder` and
`writeScannedFolderPartial` add a remote folder key (`<alias>::<folder>`) with
such a result to `bridge_uuid_reindex_folders` (`repairFoldersAfterScan`). The
add travels as its own writer effect: `cache-effects.js` turns a write of that
setting into `completeRepairFolders` for removed keys and `addRepairFolders` for
added ones, and the writer worker runs `commands.addRepairFolders`. A plain
`setSetting` would persist nothing, because the setting is never copied
wholesale from main. A non-startup full scan clears a folder's marker only
when it read every file (`counters.filesFailed` is 0) and produced no
`bridgeDeferred`: a member unreadable at its first read is left out before the
merge, so the absence of a deferral alone does not prove convergence. This rule
applies to every marked folder, local repairs included. Startup publication
keeps its own completion rule.

The remote indexer reads that setting (`listRepairFolderKeys`) and gives a
marked folder of its host a full rescan even when the mirror did not change,
with an exponential backoff per folder key: the first rescan is due at once,
the next 5 minutes after it, then 10, 20, … capped at 6 hours
(`REPAIR_RETRY_BASE_MS`, `REPAIR_RETRY_MAX_MS` in `remote-index.js`). A permanent
failure therefore costs at most one full-folder rescan every 6 hours, not one per
cycle. The attempt count is in memory: it resets when the marker is cleared and
when the app restarts, so the first cycle after a launch retries at once. The
marker itself is durable, so a restart in between does not lose the rescan.
Local non-startup scans do not set the marker; local startup already selects
their null-stamped rows.

Project deletion removes each exclusive folder's key from the list in the same
`folderMeta` unit that deletes its `cache_meta` row
(`project-delete-writer.js`, `applyDeletionUnit`). A leftover key would make any
later `completeRepairFolders` naming it (repair convergence, `main.js` pruning
of undeclared hosts) bind to the deleted project and fail with
`PROJECT_EPOCH_STALE`. This applied on main to the #534 migration keys as well.
A folder shared with another project keeps its key: the deletion keeps its
metadata, and the writer's ownership rules for such a folder are unchanged.
Ordinary completion of such a key (`completeRepairFolders`) stays bound to the
folder owners and is refused (`DELETION_OWNERSHIP` or `PROJECT_EPOCH_STALE`)
while the deletion fences them. That binding is kept on purpose: a remove-only
command could still erase a repair that is needed, for example when the scan
that would clear it had its other effects refused by the same fence.

The undeclared-host prune in `getProjectsSnapshot` (#1308) therefore uses its
own writer command, `pruneUndeclaredRepairFolders`. It is not a folder producer,
so deletion ownership does not bind it. Instead, the worker validates each key
against its own settings: it removes only keys with a non-null alias that is
not an enabled host in `global.remoteHosts` (`enabledHosts`). A local key, or a
key of a host that is declared again by the time the command runs, is never
removed. Main also wraps the call: a failure is logged at warn
(`[projects] repair cleanup for undeclared hosts deferred`) and never fails the
project listing. The keys stay in the setting, so the next snapshot retries.
Each distinct failure code is logged once (`projectsRepairCleanupDeferred` in
`main.js`); failures without a code count as one, because their messages embed
request ids and would otherwise each look new. A successful cleanup clears that
set, so a later failure is logged again (#1311).
Before this change, origin/main awaited `completeRepairFolders` there, and a
refusal failed the whole `get-projects` reply.

At database open, `bridge_uuid_index_version = 1` records a one-time transaction
that removes only bridged top-level cache rows, their metrics and their FTS
entries, and clears the affected folder gates. Subagents, unrelated rows,
settings and user names/stars/archive state remain. Errors roll back the entire
transaction, emit a warning and let the writer's store open; the version stays unset
and the next database open retries. Successful subsequent opens are no-ops.

The repair transaction also saves exactly the affected folder keys in
`bridge_uuid_reindex_folders`. Population adopts those local folders and forces
their full read, sharing the startup/rebuild retry coordinator. A failed repair
retains its marker and follows population retries after 30 seconds, 2 minutes
and 10 minutes, then waits for an explicit forced population or restart.
Successful sealed publication clears the marker. There is no independent
initialization repair worker or failure-finally release of local repair gates.
Watcher refresh and reconciliation can discover sessions while a repair remains
pending, but cannot seal that repair. The watcher can still fully read missing
rows on main; `get-projects` reconciliation now runs in the Projects query worker.

Repaired remote folder gates remain absent until the remote indexer's existing
full-folder worker scans the mirror, even if SSH reports no changed files. That
write clears the remote pending key. Dropping a cached remote folder clears its
key, and `get-projects` removes pending keys of removed or disabled aliases, even
without folder metadata. Enabled aliases (including the default enabled state)
and local repair keys remain pending. Pruning uses the writer's existing
`completeRepairFolders` command; it neither certifies nor recreates folder rows. Remote pending keys never block local cache/search
population. Merely listing on-disk projects never stamps
remote `cache_meta`. Worker full-folder replacement and subset deletions honour
`keepIfRunning`, preserving active PTY rows, metrics and search until release.

### Issue #534 follow-up triage

Checked against origin/main bcf32919145c77bd34ee22a4af061c878601fe7c.
The historical multi-second timings in #534 were not remeasured.

| Item | Status | Current execution path |
|---|---|---|
| 1. New-member predecessor reads | STILL APPLIES on the watcher path | Main's watcher awaits `writer.refreshFolder`; the writer facade calls `cache.refreshFolder` on main. Its `mergeBridgeGroups` callback reads predecessors in full. Projects reconciliation performs that same computation in `workers/projects-query.js`. |
| 2. Deletion-driven sibling reads | STILL APPLIES on the watcher path | `refreshFolder`'s `deletedBridges` loop reads surviving members on its caller's thread. Remote deletion subsets perform their equivalent loop in `workers/scan-projects.js`. |
| 3. Repeated remote subset derivation | STILL APPLIES | `readFolderFileSubsetFromFilesystem` passes all cached rows to `mergeBridgeGroups`. Fresh members trigger predecessor reads and filtered rereads; an unrelated cached group with unsettled labels can also be rederived. All of this runs in the scan worker, including on later changed-file cycles. |
| 4. Failed repair followed by synchronous main reconciliation | NO LONGER APPLIES as reported | `reindexRepairedFolders` joins `populateCacheViaWorker`. Failure retains the marker and schedules bounded retries. `getProjectsSnapshot` relays reconciliation to the Projects query worker and suppresses it while indexing is unfinished. Watcher discovery still has the main-thread costs described above. |
| 5. Disabled host repair entries | STILL APPLIES at the base; fixed here | `getProjectsSnapshot` now filters normalized hosts by `enabled` before subtracting abandoned repair keys through the writer. |
| 6. Stitched transcript view | STILL APPLIES | `read-session-jsonl` chooses one cached row and one physical transcript path; follow/next use that same path. Parts can be opened separately. |

For items 1 and 2, move full bridge computation off main with a folder-scoped
queue, fresh row/file witnesses and the existing writer publication fences.
Preserve deletion promotion, live-row retention, watcher notification results,
continuation deferral and full-read certificates. A bare asynchronous call or
posting the existing readonly SQLite adapter to the writer is insufficient.

For item 3, cache source-stamped UUID/signature evidence and derived dependency
witnesses, invalidate the affected group on source/member changes, and preserve
the legacy fallback and deletion promotion. Skipping a cached label alone is
not sound. These changes exceed the small safe production patch allowed here.

Item 6 needs a conversation-level reader with ordered parts, message identity
deduplication, provenance and a checkpoint spanning all followed files. It is
outside this patch. No renderer change is made.

Payload signatures are lazy, non-enumerable transient evidence: fully identified
UUID histories retain no transcript lines and build no signatures. Their getter
is created outside the reader's scope and re-reads the file only if a mixed-coverage
comparison needs signatures. Incomplete UUID histories keep the already-read lines
for that lazy fallback. Evidence is deleted before persistence or worker messages.

## Remote SSH hosts (issue #201)

The main-process SSH modules live in `src/main/remote/` (ADR 0005, step 5).
The activity context keeps `remote-activity.js` at the repository root;
Touched uses `src/main/changes/remote-touched-files.js`. Bare remote module filenames
in this document refer to `src/main/remote/` unless another path is given.

### Head-turn refresh failures (issue #701)

Remote head-turn refresh is best-effort after a successful mirror/index cycle.
`remote-index.js` logs each distinct failure once per host until the next
successful head-turn refresh, which logs one recovery message (#873, #885).
Failure identity combines `err.code || err.name` with the message after
normalising digits, bare UUIDs and absolute paths anchored at the start of text,
whitespace, a quote, `=`, `(` or `:`. Slash and backslash paths are accepted after
those separators; a single backslash root requires a nonempty path component
and another backslash, preserving a lone `\n`, `\t` or `\u001b[0m` token.
Two adjacent escape tokens (`\r\n`, `\n\t`) still normalise as a path, and a
one-component backslash root (`\tmp`) does not.
Forward-slash UNC paths normalize at ordinary anchors; `//` is excluded only
immediately after `:`, preserving `http://` and `file:///` URL hosts (#914).
Relative paths and URL hosts remain distinct. Each host
retains at most 20 signatures, evicting the oldest on overflow; alternating
failures retain their dedup entries within that bound. Warnings keep the
original diagnostic text. Removing a host and calling
`restart()` prunes its entries, including when the last host is removed; a
re-added host warns again. Both `refreshNow` and
`refreshHostNow` still clear host errors/backoff and advance descriptor freshness.
`main.js` delegates head-turn selection to `refreshRemoteHeadTurns` in
`remote-index.js`. For a specific alias with no live descriptors, it returns
before `getAllMeta` or `getAllCached`; live hosts still scan individually.
The unscoped snapshot refresh continues to select live heads across aliases.
`get-task-snapshots` warns if that refresh fails and continues refreshing local
tasks from readable cache rows. If the local row read also fails, it warns and
returns the worker's existing snapshots. A per-row child cache read failure skips
only that row's children, warns once per IPC call and continues with later rows.
The initial task state (pills and head-turn spinner) therefore loads despite a
failing refresh, instead of being lost to the renderer's silent snapshot IPC
rejection catch (`public/task-registry.js`). Remote turn evidence can remain stale
until a successful refresh; there is no new error panel UI.
The VM-loaded handler regressions are in `test/main-task-records-wiring.test.js`.
`test/remote-index.test.js` exercises the shipped helper and both refresh APIs.

### Host display names (issue #677)

`public/utils.js` owns `remoteHostLabel(alias, hosts)` and the renderer's
display-only host list, updated by `setRemoteHostLabels`. `app.js` seeds it
from the existing `getSetting('global')` call in `loadProjects` before rendering;
Settings updates it after a successful global save, before refreshing the sidebar.
The lookup trims labels, keeps the normalizer's 64-character limit, includes
disabled hosts and falls back to the alias for blank labels or removed hosts.
Settings passes its working host list when showing archived rows and a pending
Check host, so an edited label can be previewed without changing the saved list.

Project headers, session badges, reconnect/launch tooltips, launch/send/stop
dialogs and action notices use this lookup. HTML templates escape the result;
other surfaces use `textContent`. The helper is also exported for main-process
archive errors and `remote-launch.js` / `remote-enrol.js` errors. Those adapters
receive a `getHosts` callback from main and resolve the current label only for
display text. Raw SSH diagnostics and example SSH commands retain their alias.

No `remoteLabel` is added to cached project or session payloads. `remoteAlias`,
`alias::folder`, archived/hidden keys, notice IDs, IPC arguments, SSH arguments,
logs and traces remain keyed by alias. The Agents roster currently has no remote
host name field or host-name display. The strip and terminal header show session
names and paths, without a host name; context-menu action labels are generic.

`test/dom-remote-host-labels.test.js` loads shipped renderer functions with the
jsdom harness and `loadAppFunctions`, checks real DOM text and clicks through
the alias-bearing IPC boundary. Backend error tests cover launch refusals,
attach failures and concurrent checks; `remote-stop-cold-cache.test.js` covers
the archive refusal through the main handler and sidebar notice.

A declared SSH host's `~/.claude/projects` is mirrored into
`<dataDir>/remote/<alias>/projects/` and indexed as a **second projects root**.
Observation only: a remote session is read, searched and counted, never resumed
or deleted from here.

- **The local path is unchanged when no host is declared.** `remote-index.js`
  `start()` returns false without arming anything if `enabledHosts()` is empty:
  no `setInterval`, no ssh, no mirror directory. It still starts a detached
  prune that reads the indexed folder keys and drops those of an undeclared
  alias, notifying if it dropped any. `session-cache.js`'s
  `remoteRoots` map stays empty, so `resolveFolderDir()` is `path.join(PROJECTS_DIR, folder)`
  and `buildProjectsFromCache`'s root list has exactly one entry — the same
  `readdirSync` it always did. Proven by `test/remote-index.test.js` (a transport
  and a `sync` that throw on any call) and `test/remote-indexing-e2e.test.js`.

- **Folder keys are `<alias>::<folder>`.** `encodeProjectPath` emits only
  `[a-zA-Z0-9-]` (`sanitizeProjectPath` in `encode-project-path.js`), so `::` cannot occur in a local
  key and a remote key can never collide with one. `parseFolderKey`
  (`remote-hosts.js`) refuses a prefix that is not a valid alias, so a local
  folder whose name happens to contain `::` still reads as local. Local rows keep
  their current unprefixed form — nothing migrates.

- **The primary key is NOT namespaced, and that risk is accepted here in
  writing.** `session_meta.sessionId` and `session_cache.sessionId` stay global
  PKs (their `CREATE TABLE` statements, now in `session-index-store.js`). Two hosts whose CLIs generate the same session id
  would overwrite each other's star, title and archive state, and one host's row
  would shadow the other's in the sidebar. The ids are CLI-generated UUIDv4 and no
  collision exists in the measured data (255 transcripts on the probed host, 2026-09-07).
  Migrating the PK to `(host, sessionId)` touches every table, every IPC payload
  and every renderer id — it is not worth doing before a second host exists.
  **If you ever see two sessions fighting over a star or a title, this is why.**

- **The mirror is pulled on a timer, floored at 60 s, as the reconciliation
  path — it never goes away.** `fs.watch` cannot cross SSH
  (inotify/FSEvents/ReadDirectoryChangesW are kernel-local), and the local
  watcher at `main.js` `startProjectsWatcher()` is deliberately not pointed at the
  mirror — it would fire on our own `scp` writes, not on remote activity.
  Issue #240 adds a push channel alongside it (below) so a live host is not
  stale for up to 5 minutes; the pull remains the ground truth and the only
  path for a host with no push channel (see below).

### Remote hosts — ssh and scp binaries (issue #359)

`remote-ssh-binary.js` is the one place that decides which `ssh` and `scp` run;
the order is user-facing and stated in `docs/remote-hosts.md` ("Which ssh and
scp run"). What the code relies on:

- **One value for every consumer.** The attach PTY is spawned with the home
  directory as cwd (`main.js` `spawnPty`), the `child_process` sites with the
  app's cwd. A relative value, or a bare name looked up late, could name two
  binaries; the resolver therefore returns an absolute path whenever it finds
  one (the PATH is searched by the resolver itself, relative PATH entries
  skipped) and ignores a relative `SWITCHBOARD_SSH_PATH`/`SWITCHBOARD_SCP_PATH`
  with a warning. The bare name is returned only when nothing was found.
- **scp is given its ssh.** `scp` starts its own ssh from a path compiled into
  it, not from `SWITCHBOARD_SSH_PATH`; `fetchOne` passes `-S <resolved ssh>` so
  the copy uses the same client as everything else.
- **Searched once per process, re-checked with one probe.** A search probes
  the disk (PATH entries, then the system candidates); on Windows a UNC entry
  can stall the main thread, and `fetchFiles` copies files in the hundreds. The
  result is memoised in the module. A path the search found is probed again on
  each call, one `stat` of a known file, so an `ssh` removed or upgraded away
  is searched for again instead of failing with `ENOENT` until a restart. A
  configured value and the bare-name fallback are not re-checked: the first
  would re-resolve to itself, and the second would redo the whole search on
  every spawn. `resetResolvedBinaries()` exists for tests, and
  `createBinaryResolver({ env, platform, isExecutable, log })` gives a
  resolver with no process state. `main.js` hands it the app log with
  `setResolverLog`.
- **No shell.** Every spawn is shell-less. On Windows Node refuses a `.cmd` or
  `.bat` without a shell (`EINVAL`), so such a value is kept, and a warning
  says to name an `.exe` instead.

`test/remote-ssh-spawn-sites.test.js` holds the guarantee that nothing bypasses
the resolver. It parses every main-process module (root `*.js` and `workers/`)
with espree and eslint-scope and follows the values that reach a spawn:

- **Spawners.** A call is a spawn site when its callee evaluates to a
  `child_process` or `node-pty` function, however it was reached: a
  destructuring rename, a member of the `require` result, an alias of the
  module, an `opts.spawn || …` default. Spawners injected purely through
  options (`spawnPtyFn`) are listed by hand.
- **Programs.** Each site's program argument is followed through constants,
  destructuring, defaults, `path.join`'s last segment, and a local wrapper's
  callers (`run` in `remote-transport.js`). The verdicts are: a resolver call,
  another literal (`git`, `powershell.exe`, `process.execPath`), an ssh/scp
  literal (a bypass), or unresolved. Module names are matched with or without
  the `node:` prefix.
- **Failures.** A bypass fails the test, and so does an unresolved site outside
  `UNRESOLVED_ALLOWED`, where each entry names its enclosing function and why its
  program is not ssh. A second test fails on a spawning call — a
  `child_process`/`node-pty` function, or a wrapper in `SPAWN_WRAPPERS` such as
  `runToExit` — that passes an ssh/scp name as its first argument, in any
  module; it covers the callers of exported wrappers. Each failure message says
  what to change.
- **Enumeration.** The resolver-backed sites are compared to an explicit table,
  so a new one is noticed. The scanner is itself tested on fixtures that
  reproduce each known evasion.

### Remote hosts — legacy SCP fallback (issue #1108)

`fetchOne` retries a timed-out default-protocol copy once with `scp -O`.
Both attempts use the resolved scp/ssh pair, BatchMode and `fetchTimeoutMs`.
Timeout and cancellation kill the scp process tree: a detached process group
on POSIX, `stopProcessTree` (`taskkill /T /F`) on Windows. A stopped child's
`exit` settles the attempt and destroys its stdout/stderr pipes without waiting
for descendants to release them. If it already exited, stopping still signals
its POSIX process group (a missing group is harmless) and settles it directly.
Windows retains the live-leader guard for PID-based tree termination.
Its `.part` must be removed before retrying; only exit zero without
timeout can reach the atomic rename.
Ordinary SFTP errors and cancellation do not trigger fallback. A failed retry
leaves any existing mirror intact.

A successful legacy transfer records the SSH alias in `legacyHosts` within
the transport. Main creates one transport for its lifetime, so later files,
queued work and later pulls use legacy mode. Only a non-timeout failure in
remembered legacy mode forgets the alias and tries SFTP once. A legacy timeout
fails that copy without removing the learned mode or retrying SFTP. Timeouts
are recorded in `legacyTimedOut` only while the alias has no learned legacy mode;
every legacy success clears that suppression. This also handles concurrent first
copies in either completion order: a timeout cannot erase a sibling's success,
and a later sibling success clears an earlier timeout. Without such a success,
further SFTP-to-legacy retries stay suppressed until the transport restarts.
Cancellation increments an epoch checked before
any retry and kills the trees of copies already in flight. The host profile only
normalizes alias, label and enabled, so this learned capability is not
persisted. Incremental SSH range fetches are unchanged.

An unknown/illegal/invalid-option diagnostic naming `O`, or a non-timeout
failure with a `usage:` line (including localized getopt diagnostics), disables
legacy retries for that resolved scp executable within the transport. Any
failed legacy retry preserves the original timeout failure. There is no retry loop;
an unsupported client continues using its default protocol on later fetches.

### Remote hosts — watch channel (issue #240)

`remote-watch.js` keeps one long-lived `ssh -tt … inotifywait` child per
declared alias and calls `remoteIndexer.refreshHostNow(alias)` (the periodic
cycle's per-host entry point) on a coalesced "this host changed" signal —
never on every line, and never in place of the periodic pull. Full rationale,
the exact remote command, and the mutation proofs are in
a local, untracked session note (`.work-files/` is gitignored).

- **One `ssh` inventory, then only the deltas.** `remote-transport.js` runs
  `find .claude/projects -type f -name '*.jsonl' -printf '%T@	%s	%P
'` over
  a single ssh call and compares `(size, mtimeMs)` against
  `<dataDir>/remote/<alias>/inventory.json`. `rsync` is not used because it is
  absent on this Windows machine (measured); `ssh2` is not used because it would
  drag an optional native addon into the `electron-builder` pipeline. First pull
  moves the whole tree (249 MB on the probed host) as one `scp` per file at
  concurrency 4 — slow once, near-free afterwards.

- **Every child process is bounded and reaped.** Each `ssh`/`scp` gets a timeout
  that `SIGKILL`s it, every child is registered in a live set, and
  `remoteIndexer.dispose()` (called by `stopNonDatabaseResources` at shutdown)
  kills whatever is left. On
  Windows a child outlives the death of its launcher — on 2026-09-06 an unbounded
  load left 24 orphans at 100% CPU on this machine.
  **That kill timer must never be `unref()`'d.** It was, in the first cut: a
  process whose only pending handle is an unref'd timer exits before it fires,
  so the child is never killed and the promise never settles. This is invisible
  from inside `node:test` (the runner holds the loop open) and surfaced only on
  CI, as five `cancelledByParent` tests alongside `# fail 0`. Pinned from
  outside by `test/remote-transport-eventloop.test.js`, which runs the case in a
  child node process with nothing else pending. The repeating *interval* in
  `remote-index.js` is unref'd on purpose — a poll must not hold the app open —
  but a one-shot safety timeout never is.

- **A failing host degrades quietly and leaves the mirror alone.**
  `syncMirror` throws before mutating anything if the inventory call fails; a
  partial fetch skips the deletion pass *and* keeps the vanished files in the
  manifest, so the deletion is still owed on the next healthy run rather than
  silently forgotten. `remote-index.js` catches per host, so one dead host does
  not stop its peers or the local scan.

- **Remote refresh failures back off per host, with a 30-minute cap; a host
  is never disabled (issue #215).** `onHostFailure` in `remote-index.js` tracks
  consecutive failures, the latest error, total attempts, and the next eligible
  attempt time per alias. The delay is `min(intervalMs * 2^(failures-1), 30 min)`,
  using the normalized refresh interval. The base equals the host's own cadence,
  so an isolated blip costs nothing extra; the 30-minute ceiling bounds a dead
  host to one attempt per 30 min while a recovered host is picked back up without
  restarting the app. A plain fixed cadence is what #215 was filed against: a
  permanently broken host (`transport disposed`) was retried every 300 s for
  about 19 h and logged 226 identical `refresh failed` warnings.
  **Slow down, never disable.** Disabling would flip the `enabled` flag the
  Settings UI owns and turn a transient outage into a silent, permanent loss of
  mirroring that nothing in the sidebar surfaces; the capped delay already makes
  a dead host cheap to keep trying.
  A non-forced refresh before `nextAttemptAt` skips that host without an SSH
  attempt or a refresh-failure warning; eligible peers still run. An ordinary
  success logs recovery once and clears the failure count, error, and deadline.
  Forced refreshes reset the failure count and deadline before attempting, so a
  forced failure starts a new streak at 1.
  Logging is throttled to each change of tier below the cap, and one line per
  attempt at the cap (#1110), including the failure that first reaches it. Both
  use `[remote:<alias>] refresh failed (<count>x consecutive): <error>; retrying in <seconds>s`;
  the capped delay is logged as `1800s` and the error is the current attempt's
  message. This rule applies to both `refreshNow` and `refreshHostNow`, including
  forced calls after their reset. Automatic attempts respect the deadline; forced
  refreshes can run sooner, and a longer polling interval can run later.
  `getRemoteHostState(alias)` exposes the state; the sidebar uses `nextAttemptAt`
  in its error tooltip. `test/remote-index.test.js` covers the contract with
  injected clocks and logs.

- **A manual refresh means "I know the host is back": it ignores the backoff
  instead of waiting it out (issue #252).** Field incident 2026-09-10 17:41: a
  single transient ssh timeout put a host in backoff, and because
  `refreshHostNow`/`refreshNow` honoured `nextAttemptAt` unconditionally, the
  sidebar refresh button and a per-host reconnect action were both powerless
  for the whole ≥300 s window even though the tmux sessions were alive.
  `refreshHostNow(alias, { force: true })` and `refreshNow({ force: true })`
  now reset `failures`/`nextAttemptAt` to nominal (`lastError` is left alone —
  it only clears on an actual success, or gets overwritten by a fresh failure)
  and run the transport immediately regardless of `nextAttemptAt`. A
  skipped `refreshHostNow` carries a `reason` (`stopped`, `unknown-host`,
  `in-flight`, `backoff`), and `getRemoteHostState` carries `attempts` and
  `lastErrorTransport` (true only for a failure tagged by the ssh transport); Archive reads them (#556, `session-state.md`). The
  automatic callers — the periodic timer's `refreshNow()` and the watch
  channel's `onRemoteWatchEvent` → `refreshHostNow(alias)` in `main.js` — call
  both functions with no options, so `force` defaults to `false` and the
  backoff keeps applying exactly as before. IPC `remote-hosts-refresh` (all
  enabled hosts) and `remote-host-refresh` (one alias, `main.js`) both force;
  after the refresh, both also restart that alias's watch channel
  (`remoteWatcher.stop` then the same `start(alias, onRemoteWatchEvent,
  onRemoteWatchActivity)` `syncRemoteWatchers()` uses, factored into
  `startWatcherForHost`/`restartWatcherForAlias` so the callback wiring is
  never duplicated) — this also clears a channel stuck on the
  `SWITCHBOARD-NO-INOTIFYWAIT` marker, since `remoteWatcher.start()` resets
  `unwatchable`. Proven in `test/remote-index.test.js`: `force` bypassing the
  backoff and clearing it on success, and the automatic (non-forced) path
  still honouring it, both on an injected clock.

- **The mirror is indexed off the main thread.** `workers/scan-projects.js` takes
  `folderPrefix` and a `folders` subset in `workerData`, and
  `sessionCache.scanFoldersViaWorker` writes each folder result through the same
  delete-then-insert path as the cold-start scan. Parsing 249 MB on the main
  thread would freeze the UI; `refreshFolder` is deliberately not the remote path.

- **Every child's handlers are bound to that child, not to the alias state**
  (audit finding F1, 2026-09-11). `restartWatcherForAlias`'s synchronous
  `stop()` then `start()` — and `syncRemoteWatchers` doing the same on a host
  toggle — kills child A and immediately spawns child B into the same state;
  A's `'close'` (and any late stdout `'data'`) arrives afterwards, on ssh's own
  schedule, not kill()'s. `close`/`data` handlers close over the specific
  `child` they were attached to and check `s.child === child` before touching
  state, so a superseded child's late events are dropped instead of nulling
  B out from under `stop()`/`stopAll()` and spawning an unkillable third
  child. Proven in `test/remote-watch.test.js` with a fake child whose `kill()`
  does not itself emit `'close'` (a real ssh process doesn't either) — a test
  drives the late close explicitly via `child.emitClose()`, after the
  replacement child already exists.

- **The ssh child gets a connect timeout and keepalive, and a quick failure is
  logged with its stderr tail** (audit finding F4). `buildSshArgs` adds `-o
  ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=3` (before
  the alias, after `-tt`/`BatchMode`) so a half-open TCP session (laptop sleep,
  NAT) is detected and reaped instead of leaving `isRunning()` reporting a
  channel that receives nothing, forever. The last ≤200 bytes of stderr are
  kept per child and logged once per backoff-tier change on a quick failure
  (`< HEALTHY_MS`) — never on every attempt, never for a healthy long run that
  just happened to exit.

- **A pending coalesce cooldown cannot fire after `stop()`** (audit finding
  F11, minor). `killChild` only ever cleared `restartTimer`; a coalesce
  cooldown timer (and its `pending` flag) from `emitCoalesced` is now also
  cleared and reset inside `stop()`, so a queued trailing event from before
  the stop can never reach `s.onEvent` afterwards.

### Remote hosts — busy spinner (issue #242, moved onto the remote-ssh adapter in #246 step 3)

**Moved.** The mechanics below (decay timer, `armReady: false`, the F7 purge skip) are
unchanged, but the entry point is now `public/remote-activity-ui.js`'s persistent
`remote-ssh` `createSessionState()` adapter, not a bare `setActivity()` call — see
`.ai/contexts/session-state.md` ("The remote-ssh adapter") for the full wiring
(watch channel, descriptor, attach/detach) and why `setActivity()`/the Maps are
still fed in parallel.

Remote transcript-write activity feeds the adapter, which in turn still feeds the same
`setActivity(sessionId, active, via)` dispatcher in `session-activity.js` that local PTY
output uses (kept for two readers not yet migrated — the subagent rows built by `buildSubagentItem` and the
grid busy dot) — `remote-activity-ui.js` calls `setActivity(sessionId, true, 'remote-watch')` on
each `remote-activity` IPC event and arms a 20 s decay timer (one per session, reset on each
event) that calls `setActivity(sessionId, false, 'remote-decay', { armReady: false })` when
it fires, and `seedRemoteActivity(session)` (called from `renderProjects`, before any row is
built) applies the same call from `session.remoteActiveAt` on first paint so a row rendered
inside the decay window starts busy without waiting for the next event; the visual is the
shared `.cli-busy` braille spinner, not a separate indicator — the DOM write itself now goes
through `session-activity-dom.js`'s `applyStateClasses(sessionId, snapshot)`, projecting the
adapter's own snapshot rather than being computed inline.

The decay call passes `armReady: false`,
not the bare two-argument form local PTY callers use. 20 s of transcript silence means
"stopped writing", not "the response is ready" — a remote adapter has no PTY to ask
whether a turn actually ended, so a long tool call or a parent delegating to subagents
(its own transcript silent while children write theirs) would otherwise light every
unviewed remote row as `.response-ready` on a plain inference. `armReady: false` clears
`.cli-busy` and `sessionBusyState` through the normal path but skips adding the session to
`responseReadySessions`, so a remote row falls idle without ever claiming "Claude finished,
you haven't looked." Separately, `app.js`'s `updateRunningIndicators` PTY-set purge skips
rows carrying `dataset.remoteAlias` (F7) — a remote row's busy state is owned by this decay
timer, not by local PTY presence, so it must not be cleared just because some unrelated
local PTY started or stopped. That same per-row loop is also where `updateRunningIndicators`
feeds the adapter's `attached` port (`setRemoteAttached(id, running)`).

### Remote hosts file-level rescan (issue #216, first half)

**The unit of rescan used to be the folder, not the file.** `syncMirror`
already tracks per-file size/mtime to decide what to `scp` (`remote-mirror.js`),
but `remote-index.js`'s `refreshHost()` reduced that down to a `Set` of folder
names via `topFolderOf()` before handing it to `scanFoldersViaWorker`, and
`workers/scan-projects.js`'s `readFolderFromFilesystem` then re-read and
re-parsed EVERY `.jsonl` in that folder — measured 08/09/2026: a folder with
108 MB across 144 files got fully re-read because one line was appended to
one of them. This is fixed additively; the local path (cold-start scan,
`populateCacheViaWorker`, and the fs.watch-driven `refreshFolder`) is
untouched.

- **`syncMirror` now also returns `changedFilesByFolder`** (`Map<folder,
  Set<relPathWithinFolder>>`), built from the exact same `fetched` list and
  deletion-reconciliation loop that already built `changedFolders` — same
  data, not collapsed.
- **`refreshHost()` builds `fileSubsets`** (`Map<folder, Set<relFile>>`) from
  it, but ONLY for a folder already present in `listIndexedFolderKeys()`. A
  folder scanned for the first time (present on the mirror but not yet
  indexed — the "mirror on disk but absent from the cache" case just above)
  always gets the full walk: there is no baseline to restrict against.
  A once-per-host-session ghost check also requests a full walk when a cached
  parentless `agent-*` row has no matching mirror-root JSONL, including for
  finished runs with no changed files. A successful repair overrides that
  folder's subset and is remembered in memory; failed scans can retry.
- **`scanFoldersViaWorker({..., fileSubsets})` is purely additive.** Omitting
  `fileSubsets` reproduces the prior behavior byte-for-byte (proven by
  `test/scan-projects-worker.test.js`, unmodified, and by
  `test/remote-indexing-e2e.test.js`, unmodified). When given, it splits
  `folders` into `fullFolders` (scanned exactly as before) and `targets`
  (`{folder, files, existingRows}`, `existingRows` pulled from
  `getCachedByFolder` before the worker is spawned — the worker itself has no
  DB access). `workers/scan-projects.js`'s new
  `readFolderFileSubsetFromFilesystem` reads only the named files and returns
  `{ ..., partial: true, toDelete }`.
- **The `mergeBridgeGroups` pitfall — this is the one that would regress
  silently (PR #198 duplicate-sidebar-entry class of bug).** A file-subset
  scan's `freshRows` contains only the changed file(s), so without more,
  `mergeBridgeGroups([], freshRows, reread)` would see a bridge group of one
  and never mark a changed compaction mirror as merged into its still-cached
  parent. Fixed by threading real `existingRows` (the folder's cached rows,
  fetched by `scanFoldersViaWorker` before spawning the worker) into
  `mergeBridgeGroups` on the partial path instead of `[]` — exactly the
  parameter the function already exists to take (`refreshFolder`'s local
  targeted-refresh path does the same with `cachedSessions`). The full-folder
  path (`readFolderFromFilesystem`) still calls `mergeBridgeGroups([], ...)`
  unchanged, because a full read already has every group member in
  `freshRows`.
- **`writeScannedFolderPartial` (session-cache.js), not `writeScannedFolder`,
  handles a `partial: true` result.** `writeScannedFolder`'s
  delete-then-insert-the-whole-folder would wipe every other cached session
  in that folder that the restricted scan never touched. The partial path
  upserts only the returned `sessions` and deletes only the returned
  `toDelete` ids (files gone from the mirror, or a merge member whose
  re-derivation found nothing surviving the cutoff).
- Proven by `test/remote-scan-file-granularity.test.js`, each property pinned
  by an injected-then-reverted mutation: forcing `fullFolders` to ignore
  `fileSubsets` reddens the single-file property; defaulting `subsets` when
  `fileSubsets` is absent reddens the full-folder-by-default property;
  dropping `existingRows` back to `[]` on the partial path reddens only the
  merge-equivalence property.
- **Out of scope, deliberately**: incremental parsing by byte offset within a
  changed file (issue #216's second half) — a changed file discovered this
  way is still read in full by `readSessionFile`.
- **What the second half needs (measured at v0.0.86, not built).** A resume
  has to restore the whole per-file accumulator, and the cached row holds only
  part of it: `commandSummary`, `assistantSeen`, `sidechainSeen`, the first
  timestamp's fallback and the per-day metric buckets built with the file-mtime
  fallback date are not persisted. It therefore needs (1) a per-file state
  record in the cache (byte offset of the last complete newline, a hash of the
  first KB(s) of the consumed prefix, the accumulator above), with a schema
  migration; (2) that state handed to the worker next to `existingRows`; (3) a
  full re-read when the prefix hash differs or the size shrank (the
  missing-project remap rewrites `.jsonl` atomically) and for any row touched by
  `mergeBridgeGroups` (its counts are post-cutoff, so they cannot be resumed);
  (4) pinning `readSessionFile` for local indexing first, since the same
  function backs it. `test/remote-scan-file-granularity.test.js` pins the file
  granularity, including a file that vanished from the mirror.

### Oversized remote transcripts (#699)

The 64 MiB full-mirror ceiling remains. `syncMirror` returns `oversizedFiles`
from its existing inventory; after ordinary folder indexing, `remote-index`
publishes fresh descriptors and their timestamp, notifying on descriptor changes,
before running `syncTurnTails` for live top-level heads only. A thrown local
indexing error fails the cycle before publication, so a failed scan cannot make
a session eligible for stop/archive. A scan that reports `ok: false` (the
worker relay resolves it and never throws) still publishes descriptors, and
stop eligibility depends on the descriptors. Descriptor publication needs no
tail evidence; the head-turn refresh still runs after the tails have been
registered. No extra listing or real-host discovery is needed. Successful cycle
completion still advances the existing freshness stamp and clears the host's
prior error/backoff.

A restart (every settings save) bumps the generation and lets the new pass
start at once; the old pass is only told to stop at its next check. Its
`syncMirror` can overlap the new pass and still write its manifest after the
SSH fetch was killed. Files that sync fetched are recorded in the manifest,
so the next pass sees them unchanged and never re-indexes them. A pass
cancelled by a restart therefore scans only `result.changedFolders`, provided
its alias is still enabled in `hosts()`. A removed or disabled alias and a
real stop (dispose, when the database may be closed) skip that scan. The new
pass owns unindexed-folder repair, ghost-folder checks and missing-folder
deletion; a cancelled pass does none of those repairs.
It scans changed folders whole, without file-level subsets: the cancelled
generation does not collect the indexed-folder baseline needed to restrict a
scan safely. This can cost more than the current pass's incremental scan.

Each `scanFoldersViaWorker` starts a separate worker: the writer serializes
individual writes, not whole scans. A per-alias promise in `remote-index`
therefore queues scans across generations. A new pass waits for the previous
scan to settle, including rejection, before computing its indexed folders,
repair set and file subsets or deleting missing folders. It therefore avoids
rescanning unchanged folders that the preceding scan just indexed, and the
older worker cannot overwrite the newer scan's rows afterwards. Other aliases
can scan independently. The queue survives restart and releases its entry
after the last queued scan settles. A queued scan rechecks stop, alias removal
and generation before starting its worker. If another restart cancelled it
while it waited, it skips repairs and scans only its original
`changedFolders`; an empty set starts no worker. Mirror fetches are still
concurrent; this orders scans, not the entire mirror-and-index cycle.
Only the current generation remembers ghost checks or successful ghost repairs;
a cancelled scan cannot refill the set cleared by restart. Removed-alias pruning
never holds the pass: an alias with a queued scan has its drop chained onto that
scan (rejection caught), and an alias without one is dropped at once. The
chained drop reads the folder keys again to include late writes, and is skipped
if the indexer stopped or the alias is declared and enabled again by then; it
notifies when it dropped rows. Remaining hosts therefore sync, and
`refreshHostNow` answers, while a removed host's scan is still running. A pass
that waits behind an earlier scan of its own alias still keeps `refreshHostNow`
returning `in-flight` for as long as that scan runs (up to
`SUBSET_SCAN_TIMEOUT_MS`, 10 minutes, far beyond the Archive handler's existing
20-second budget, which is unchanged); no timeout or retry was added. Removing
the last host still prunes, without arming a timer or contacting SSH.

A cancelled pass that already indexed rows reports a change, so the sidebar is
notified even though the new pass finds an up-to-date mirror. A cancelled
`refreshHostNow` returns `reason: 'in-flight'` when the indexer is running
again, so the Archive handler retries, and `reason: 'stopped'` only when the
indexer is really stopped. The stale-pass guards on the in-flight flags and the
head-turn publication are pinned by `test/remote-turn-tail-followups-972.test.js`.
Tail removal and inventory-write warnings are logged on change of error code,
like the per-head tail logs, so a persistent failure warns once.

Decision: use a remote tail read feeding only head-turn state (option b).
Option a, placing aligned tails in the ordinary mirror, would reuse the fetch
loop but would require persistent partial-file guards in indexing, search,
viewer resolution, counts, continuation detection and startup scans. Missing
one guard would present a tail as a complete transcript. Both options transfer
the same bounded tail bytes; b needs fewer consumer changes and reads only live
heads, so it is the smaller boundary with the same remote I/O cost.

`readTurnTail` uses the existing SSH runner, timeout, cancellation, binary capture
and output cap. `tail -c 262145` returns at most 256 KiB plus one alignment byte.
The first cut JSONL line is discarded before an atomic replacement. No newline
means an empty, unknown tail. Incomplete trailing JSON is left to the existing
turn reader. This bounded raw tail can lack usable evidence when individual
records (including API blobs) exceed the window; it never falls back to reading
the full remote transcript. The cache mtime is the inventory's remote mtime so
descriptor ordering uses the host clock.

Tails live outside `projects/`, at `remote/<alias>/turn-state/<rel>.tail`, with
their own inventory entries marked `partial: true`. Only `turnOnly` task-worker
reads receive these paths. The normal mirror inventory and scan subsets never
contain partial data; viewer paths still resolve only complete mirror files.
A prior complete mirror remains a historical snapshot. Fresh oversized live
sessions become descriptor-only placeholders, with no fabricated counts or
continuation data. Bootstrap and post-pull head refresh select tails ahead of
cached full copies, respect archives and liveness, and also accept heads absent
from the session cache.
Adding or removing descriptor-only placeholder IDs triggers a projects refresh;
an unchanged placeholder does not. This also publishes a new oversized head
that appears after an idle pull with no other indexing or capability change.

The tail pass is serial and capped at 200 live descriptors and 200 files:
at most 52,429,000 payload bytes in addition to the ordinary 256 MiB mirror
budget. Unchanged size/mtime plus a present partial cache transfers nothing,
including after restart. Changed tails replace bytes rather than append;
failed reads preserve prior evidence and retry the unchanged remote version.
That retained evidence can be stale after a failed refresh; it is still consumed
without a runtime stale marker. Deleted, inactive or newly under-cap tails are
removed. Removal and manifest-write errors warn without failing the host cycle;
failed removals remain in the inventory for a later cleanup attempt. Per-head
success/failure logs emit on state changes (including recovery), with state
discarded when a head leaves the tail pass. Full-mirror warning throttling stays.
Stopping invalidates the current indexer generation and releases its refresh
guards before cancelling SSH. The tail loop checks that generation before each
read and after it settles, so restart can refresh immediately without the old
loop spawning more heads or publishing late results.

Coverage: `test/remote-oversized-turn-699.test.js` uses injected SSH children,
real disposable files and the real task-record worker; no SSH or Electron.

### Remote hosts — incremental fetch (issue #257)

**The fetch itself is now incremental for a growing transcript; the parse
downstream of it is not (still issue #216's second half, unchanged).**
Measured 2026-09-11 (v0.0.76, main.log): 65 poll cycles in 19 min, one live
session's transcript re-`scp`'d whole in 52 of them — the dominant ssh
traffic of the app, since a session that keeps writing never stops being "the
one changed file" for `syncMirror`.

- **Decision, per file, in `remote-mirror.js`'s `syncMirror`.** For a `rel`
  already in the manifest (`previous[rel]` exists) whose remote `size` grew
  and whose remote `mtimeMs` did not go backward (`meta.mtimeMs >=
  prev.mtimeMs`), and whose **on-disk mirrored file still has exactly
  `prev.size` bytes** (`fs.statSync(localPath).size === prev.size` — the
  cheap proxy for "the manifest's record of this file is still true"),
  `syncMirror` fetches only `[prev.size, meta.size)` and appends it, instead
  of re-pulling the whole file. `.meta.json` sidecars are excluded outright
  (small, never worth the extra round-trip logic).
- **Invalidation rule — full fetch, never a range, when any of these hold:**
  remote size shrank (`meta.size < prev.size` — rotation or truncation);
  remote size is unchanged but `mtimeMs` differs (a same-size rewrite, not an
  append — nothing to safely append to); `prev` doesn't exist yet (first
  pull for this file); the rel is a `.meta.json` sidecar; or the local
  mirrored file's on-disk size doesn't match `prev.size` (someone or
  something touched the mirror out of band since the manifest was written —
  a crash mid-write, a manual edit). **Mtime alone is not trusted as proof of
  an untouched prefix** — a rewrite that happens to grow the file could carry
  any mtime, and `find -printf %T@`'s resolution/clock skew across hosts is
  not something this code verifies further; the *size* check against the
  actual on-disk file is what protects the prefix, mtime only screens out the
  going-backward case cheaply before bothering to `stat()`.
- **The range fetch itself lives in `remote-transport.js`.**
  `createSshTransport().fetchIncremental(alias, requests, destRoot)` takes
  `requests: [{ rel, offset }]` and, per file, runs a single `ssh` command —
  `` tail -c +${offset + 1} '.claude/projects/<rel>' `` (1-indexed: byte
  `offset+1` is the first new byte) — capturing stdout as a raw `Buffer`
  (`run(..., { binary: true })`), never through the utf8 string path the
  inventory/list command uses, so a byte range that happens to split
  multi-byte content is preserved exactly. The result is written
  copy-then-append-then-rename: `fs.copyFileSync(dest, dest+'.part')`,
  `fs.appendFileSync` the new bytes, `fs.renameSync` over `dest` — the
  previous mirror is only ever replaced by that final atomic rename, so any
  failure before it (ssh exit code, timeout, a size cap on the range output,
  a disk error mid-append) leaves `dest` byte-identical to before the call
  and removes the `.part`. A transport with no `fetchIncremental` (an older
  fake in a test) gets the same files routed through `fetchFiles` instead —
  additive, matching the `fileSubsets` precedent above.
- **Cycle bytes are now the transfer size, not the remote file size** — an
  incremental candidate counts against `MAX_CYCLE_BYTES` as `meta.size -
  offset`, not `meta.size`. Counting the full remote size would silently
  undo the point of this feature: a 60 MB transcript that only grew by 4 KB
  would otherwise still eat 60 MB of a cycle's 256 MB budget.
- **`cycleFull` is no longer a single sticky flag (issue #257).** The old
  loop set one `cycleFull` boolean the first time a file didn't fit either
  the file-count or the byte ceiling, and every file listed after it in host
  `find` order was deferred too — even a much smaller file that would still
  fit the remaining budget. `syncMirror` now (a) sorts every candidate
  ascending by transfer size, transcripts before `.meta.json` sidecars (same
  priority the sidecar fix already established), and (b) checks each file
  independently against the remaining count/byte budget with no flag
  latching a permanent "no more this cycle" state — a file that doesn't fit
  is deferred on its own, the next (larger-or-equal, after sorting) file is
  still evaluated on its own merits. Proven by
  `test/remote-mirror.test.js`'s "a single large straggler never defers a
  smaller file that still fits the cycle budget" (five 60 MB files plus one
  10 MB file, budget 256 MB — the 10 MB file is always fetched, regardless of
  where it sits in host order).
- **A skip/defer that recurs every cycle logs once per doubling of its streak,
  not once per cycle.** Same motivation as `onHostFailure`'s throttling in
  `remote-index.js` (issue #215) — a transcript permanently over
  `MAX_FILE_BYTES`, or a file that keeps losing the cycle-budget race, would
  otherwise produce one warning per poll forever. `bumpStreak(manifestPath,
  rel)` in `remote-mirror.js` keeps an **in-memory-only** `Map<manifestPath,
  Map<rel, count>>` (module-level; same durability tradeoff as
  `remote-index.js`'s `hostBackoff` — lost on restart, which just logs once
  again, cheap) and logs on count 1, 2, 4, 8, 16, ... A file that stops being
  skipped/deferred has its streak dropped (`pruneStreaks`), so a later
  recurrence logs fresh rather than resuming at its old tier. An oversized
  file's streak also remembers the size and mtime it was last logged with: a
  cycle that finds the same values never logs, so a stable oversized
  transcript warns once per process; after either changes, the next cycle
  whose count is a tier logs it, even if the change happened between tiers
  (#1037,
  `test/remote-mirror.test.js` "an oversized file warns again only after its
  size or mtime changes"). Deferrals keep the plain doubling.
- **Mutation-proven**: setting the incremental branch's `offset` to `0`
  instead of `localSize` (i.e. breaking the range start so it always starts
  from byte 0) reddens `test/remote-mirror.test.js`'s "a transcript that only
  grew is fetched incrementally: only the new bytes are requested" — the
  fake transport's recorded `bytesRequested` no longer matches the actual
  growth (measured 4168 vs the expected 4096 for a 4 KB append with the
  mutation live).
- **Still out of scope**: parsing only the appended bytes. The mirrored file
  on disk is now correct (fetched incrementally, but byte-identical to a
  full fetch), and an incrementally-updated file still reaches
  `scanFoldersViaWorker`/`readSessionFile` through the exact same
  `fetched` → `changedFolders`/`changedFilesByFolder` → `fileSubsets` path a
  fully-fetched file does (`syncMirror`'s return shape is unchanged by fetch
  mode) — so the file-level rescan from issue #216 already re-reads only
  this file, but still reads *all* of it, not just the new lines. Parse cost
  is therefore unchanged by this issue; issue #216's second half remains the
  place to fix that.
- **Gap closed by issue #278 (below)**: a remote session with a live
  descriptor (`~/.claude/sessions/<pid>.json`) but no `.jsonl` written yet (a
  session that was launched but has not been prompted) used to be invisible —
  `LIST_COMMAND`'s `find .claude/projects` only ever sees files that exist.
  Observed 2026-09-11; not addressed by issue #257 itself, since fixed by a
  placeholder session synthesized from the descriptor alone.

### Remote hosts — descriptor-only sessions (issue #278)

A CLI launched in tmux on the host writes its descriptor
(`~/.claude/sessions/<pid>.json`) immediately; the transcript
(`~/.claude/projects/<encoded cwd>/<sessionId>.jsonl`) only appears after the
first prompt. Measured 2026-09-12 on host `planificator`: launched 00:47,
invisible in the sidebar (and unstoppable) until a first prompt at 00:50
created the `.jsonl`; a manual host refresh did not help.

- **`descriptorOnly` is computed in `remote-transport.js`'s `listFiles()`**,
  against the SAME ssh call's own inventory — no second round trip.
  `transcriptSessionIds(files)` collects every inventory rel's basename (minus
  `.jsonl`); a session whose `sessionId` is not among them gets
  `descriptorOnly: true` on the object `parseSessions()` already produced.
  Dead descriptors (`ALIVE:0`) are dropped exactly as before — that filter
  runs first, inside `parseSessions()`, unchanged.
- **The placeholder itself is synthesized in `remote-index.js`**, lazily, from
  the latest published descriptor inventory — never persisted, never mirrored.
  `getPlaceholderSessions(alias)` filters `descriptorOnly` sessions that also
  carry a `cwd` (nothing to group under, otherwise) and builds a session-shaped
  object via `buildPlaceholderSession()`: `sessionId` is the descriptor's own
  id (parseSessions already requires one; a `pid:<n>` fallback exists only for
  a descriptor shape this build has never produced — that path cannot
  smoothly replace itself once a transcript appears, since the real row's id
  would then differ from the placeholder's `pid:<n>`),
  `folder` is `encodeProjectPath(cwd)` (the same derivation a real session's
  folder gets), `remoteDescriptorSeen: true`, `status`/`statusUpdatedAt` from
  the descriptor, `placeholder: true`, and `summary` set to the cwd's
  basename. `getAllPlaceholderSessions()` aggregates across every alias
  `remoteSessions` currently knows about.
- **`main.js`'s `mergePlaceholderSessions(projects)` folds these into the
  `get-projects` payload**, BEFORE `annotateRemoteAttachable()` runs — so a
  placeholder gets the exact same `status`/`remoteAttachable`/`remoteActiveAt`
  annotation a real remote session does, off the same descriptor. For each
  placeholder it finds the project group matching `remoteAlias` +
  `projectPath` and appends the session (skipping it if a real session with
  the same id already won the race), or creates a new project group when the
  host has no other indexed session under that cwd yet.
- **Replacement is "same id, same row", not a swap main.js orchestrates.**
  Once the transcript is scanned, the very next `listFiles()` cycle sees the
  matching inventory entry and reports `descriptorOnly: false`, so
  `getPlaceholderSessions()` simply stops offering that session — and the real
  row (now present via `buildProjectsFromCache()`, same `sessionId`) is what
  the sidebar's key-by-`sessionId` render already treats as the same row. No
  code anywhere diffs "was this a placeholder a moment ago" — there is nothing
  to reconcile because only one of the two sources is ever offering that id at
  a time.
- **`open-terminal`'s remote-attach lookup had to change to reach this row at
  all.** It used to derive the alias solely from `getCachedFolder(sessionId)`
  (a `session_cache` row) — a placeholder has none, by design (nothing is
  mirrored or indexed for it), so that lookup silently found nothing and fell
  through to the local-spawn path instead of attaching. It now falls back to
  `remoteIndexer.findSessionAlias(sessionId)` — a plain in-memory scan of the
  last known descriptors — whenever `getCachedFolder` returns nothing at all
  (a folder that IS cached but local is left alone: `alias` stays `null`,
  exactly as before).
- **Stop, delete-guard and the DOM row needed no such fix.** `remote-stop-session`
  and the sidebar's `resolveSessionStop`/`stopBeforeArchive` already take
  `alias`/`sessionId` straight from the session object the renderer holds, never
  from a DB lookup — a placeholder's `remoteAlias` is set directly by
  `mergePlaceholderSessions`, so stop works unmodified. `read-session-jsonl`
  (transcript viewer), `list-subagents` and the subagent-meta paths all key off
  `getCachedFolder`/`getCachedSession`/`getCachedByParent`, which return
  nothing for an unindexed id and already degrade to an error object rather
  than throwing — a placeholder is skipped there, not crashed, with no code
  change needed. The one renderer-side change is `sidebar.js`'s
  `buildSessionItem`: the `.session-jsonl-btn` ("View messages") is not
  rendered for a `session.placeholder` row, since there is nothing to view yet.

- **A remote project is never "missing".** `buildProjectsFromCache` sets
  `missing: false` for any aliased row. Probing the local filesystem for
  `/srv/supervision` would flag every remote project missing and offer it to the
  missing-project remap UI, which rewrites transcripts for a path this machine
  never owned. Sidebar grouping is keyed on `alias + projectPath`, not
  `projectPath` alone, so two hosts holding the same absolute path stay two groups.

- **Switchboard never stores, reads or displays an SSH credential.** A host row
  is an alias and a label. Resolution (user, port, key, agent, proxy) stays in the
  user's `~/.ssh/config`, which is already on the sensitive-path denylist
  (`SENSITIVE_PATH_PATTERNS` in `ipc-path-validator.js`, checked through `isSensitivePath` in `main.js`) and stays there. The alias is passed
  as its own argv element, never concatenated into a shell string; a remote
  relative path is validated by `isSafeRelPath` before it is joined onto a local
  directory or handed to `scp` (OpenSSH 9 runs scp over SFTP, where quoting would
  become part of the name — the validation is the guard, not quoting).

- **Session descriptors ride the SAME ssh call as the inventory (issue #211)
  — never a second connection.** The CLI writes one descriptor file per live
  session to `~/.claude/sessions/<pid>.json` on the remote host, alongside
  unrelated `*.key` secret files (mode 600) in the same directory.
  `remote-transport.js`'s `LIST_COMMAND` is a
  single shell command: the existing `find .claude/projects`
  inventory, then a `printf` of a marker line, then a bounded pull of
  `.claude/sessions`. `listFiles(alias)` still spawns exactly one `ssh` — the
  test "listFiles spawns one bounded ssh…" in `test/remote-transport.test.js`
  asserts both `find .claude/projects` and `find .claude/sessions` appear
  inside that single command string.
  - **The two halves fail independently, in opposite directions — neither
    direction should be mistaken for the other.** The inventory `find` is
    followed by `|| exit $?`: if it fails (missing `.claude/projects`, an
    unmounted home, a permission change or a BusyBox `find` with no `-printf`),
    the whole command aborts immediately with that `find`'s own exit status —
    `listFiles` still throws and `syncMirror` still refuses to touch the local
    mirror, exactly as before issue #211 introduced the sessions pull. The
    sessions half's own failure (a missing or unreadable `.claude/sessions`)
    is independently swallowed (`2>/dev/null`, and the final pipeline's exit
    status is the trailing `while` loop's, not `find`'s) and degrades to zero
    descriptors without affecting the inventory half. Before this fix, the `;`
    between the two stages let the sessions half's `while` loop mask a failed
    inventory `find` — an unreachable/misconfigured host's inventory failure
    was silently read as "nothing remote exists", which `syncMirror` then
    read as license to delete every locally mirrored file for that host.
  - **The marker (`SESSIONS_MARKER = '\u0001SWITCHBOARD-SESSIONS\u0001'`)
    cannot collide with real descriptor content, by construction.** It is
    wrapped in a raw SOH control byte (0x01) on each side — written in source
    with an explicit `\u0001` escape, not a raw byte, so the constant stays
    legible in a diff — sent to the shell as `\001` inside a `printf` format
    string. Valid JSON text can never contain a raw, unescaped control byte —
    the JSON spec requires control characters inside a string to be escaped
    (per RFC 8259 section 7) rather than appear as a raw byte — so no
    legitimate descriptor line can ever contain the two raw 0x01 bytes that
    frame the marker. `splitListOutput(stdout)` (`remote-transport.js`) only
    accepts a marker occurrence preceded by a newline (or at byte offset 0 —
    the legitimate case when the inventory `find` found zero files) and
    followed by a newline, consuming that trailing newline into the boundary;
    a marker substring that doesn't sit on its own line, or an absent marker
    (an unexpected truncation), both degrade to treating the whole stdout as
    the inventory block and return `sessionsBlock: ''` rather than throwing —
    `parseInventory` keeps working exactly as before on the degraded input.
  - **The command assumes a POSIX-sh-compatible remote login shell.** `;`,
    `||`, pipes, `2>/dev/null` and `while … do … done` are `sh`/`bash`/`dash`/
    `ksh` syntax, not portable to `fish` (different loop syntax, no `do`/`done`)
    or `csh`/`tcsh` (different control-flow syntax entirely) — a host whose
    login shell is one of those would get a syntax error from `ssh`, whereas
    the pre-#211 command (a single `find` invocation with no shell operators
    at all) was portable to any shell. No such host is declared today; this is
    a known, undemonstrated limitation, not something this change attempts to
    fix.
  - **`-name '[0-9]*.json'` is the only thing standing between this feature and
    reading a `.key` secret file** — it structurally cannot match any `*.key`
    filename regardless of the digit-prefix part, because the extension itself
    is wrong. This is a property of the glob, not an added exclude-filter.
    Pinned by two tests in `test/remote-transport.test.js`: an exact-string pin
    of `LIST_COMMAND` (so widening the glob, or swapping the `find`+`head -c`
    pipeline for a bare `cat *`, changes the string and fails immediately), and
    a belt-and-suspenders `!LIST_COMMAND.includes('.key')` check that survives
    unrelated wording changes.
  - **Byte and count caps are enforced remotely, in the shell command itself**
    (defense in depth, not just in JS): `head -c 8192 "$f"` bounds each
    descriptor, `head -n 200` bounds the count. Worst case the sessions payload
    adds ≈ 200 × 8193 ≈ 1.64 MiB to a cycle, comfortably under the existing
    8 MiB `MAX_LIST_BYTES` combined-output cap on its own — so this addition
    cannot by itself push a cycle over that cap. A projects inventory already
    near 8 MiB could still combine with this to overflow, but that is the
    pre-existing risk of an oversized inventory, not a new failure mode.
    `LC_ALL=C sort` orders the descriptor files deterministically (byte order,
    not locale-dependent) — cosmetic, but keeps test/log output stable.
  - **A missing or unreadable `~/.claude/sessions` degrades to zero
    descriptors instead of failing the whole cycle.** The sessions half is a
    pipeline ending in `while IFS= read -r f; do …; done`, whose exit status is
    the *loop's* status (0, even on empty input) — not the `find`'s. `find`'s
    own stderr is swallowed by `2>/dev/null`, so a missing directory produces
    empty stdout and exit 0. The two `find` stages are joined by `;`, not
    `&&`, and deliberately carry no `set -e`/`pipefail` — a failure in the
    sessions half must never fail the inventory half it rides alongside.
  - **`parseSessions(block)` preserves every field verbatim** — the schema
    belongs to the CLI, not to Switchboard — validating only `pid` (positive
    integer) and `sessionId` (non-empty string) before accepting a line.
    Malformed lines (a `head -c`-truncated descriptor produces incomplete
    JSON) are dropped with a **fixed, generic warning string only** — never the
    raw line, the parsed object, or any field value — because descriptor
    content must never be logged. `listFiles`'s return contract changed from a
    plain array to `{ files, sessions }`; every stub of `transport.listFiles`
    across `remote-mirror.test.js`, `remote-index.test.js` and
    `remote-indexing-e2e.test.js` was updated to match in the same change.
  - **A descriptor's pid is checked for liveness on the host itself (F9,
    audit-fable-2026-09-11)** — until this fix `parseSessions` kept every
    descriptor unconditionally, so a killed remote CLI's file (deleted only on
    a clean exit, same as the local one — see `.ai/contexts/cli-session-state.md`)
    surfaced as permanently live, and `sidebar.js`'s host-dot `liveCount`
    counted it. `LIST_COMMAND`'s per-file loop now emits one more line after
    each descriptor: `printf '\002ALIVE:%s\n' "$( [ -d "/proc/$pid" ] && echo
    1 || echo 0 )"`, `$pid` taken from the filename via `basename "$f" .json`
    — no second ssh round trip. `parseSessions` matches that exact
    `ALIVE:0`/`ALIVE:1` line immediately following a descriptor,
    consumes it either way (so it can never itself be mis-parsed as a bogus
    descriptor), drops the descriptor on `ALIVE:0`, and counts the drops in
    its returned `dropped` field; `listFiles` logs `dropped N dead session
    descriptor(s)` when non-zero. **Backward compatible by construction, not
    by a version check**: a descriptor with no marker line following it (an
    older host script, or simply the last line of the block) is kept exactly
    as before — the absence of the marker is the compatibility signal, there
    is no protocol version field.
  - **`remote-index.js` keeps the latest descriptors per alias, keyed and
    pruned exactly like folder keys.** `createRemoteIndexer()`'s private
    `remoteSessions` map is set from `result.sessions` inside `refreshHost()`
    and read back through `getRemoteSessions(alias)` (defaults to `[]` for an
    alias never refreshed). `pruneUnknownAliases()` deletes its entries for any
    alias no longer declared, the same pass that prunes folder keys, so the map
    cannot grow unboundedly across host-list edits. Attach now exists off this
    data (issue #221, below); capacity tiers and a liveness badge in the UI
    (#218, #212) still don't.
    **Corrected 2026-09-10 (issue #252): failed pulls never clear this map.**
    Since #972, a successful mirror/index pass publishes descriptors before tail
    reads, with its own publication timestamp. A local scan exception still fails
    before publication. `refreshHost()`'s failure path used to also do `remoteSessions.set(alias,
    [])`, so one transient ssh timeout wiped every live descriptor and
    `annotateRemoteAttachable` (`main.js`) then found none — every remote
    session read as non-attachable for the whole backoff window even though
    the tmux sessions were alive (field incident 2026-09-10 17:41). The wipe is
    removed from both `refreshNow()`'s and `refreshHostNow()`'s catch blocks;
    `getRemoteSessions(alias)` on a pull failing before publication returns the previous
    `sessions` list unchanged, the previous `at`, and the fresh `error` from
    `hostBackoff` — the host dot already renders `error` as "unreachable", so
    the UI signal is unchanged, only the underlying data survives. Attach
    itself is the honest failure mode for a genuinely dead host: it tries the
    stale descriptor and the ssh call inside it fails. A host that is
    disabled or removed is still pruned by `pruneUnknownAliases()`, unaffected
    by this change. Proven by `test/remote-index.test.js` ("getRemoteSessions
    keeps the last known descriptors, not wiped, after a cycle where sync()
    throws").
  - **Remote hosts — meta.json sidecars (issue #244).** A subagent's agent
    type lives in a sidecar `agent-<id>.meta.json` next to its transcript,
    read by `readSubagentMeta()` (`read-session-file.js`). `LIST_COMMAND`'s
    projects `find` matches `*.jsonl` **or** `*.meta.json`, and
    `isSafeMirrorRelPath` (`remote-hosts.js`) — not `isSafeRelPath` — gates
    both in `parseInventory` and in `remote-mirror.js`'s inventory filter and
    fetch queue, so the sidecar rides the same `scp` path as its transcript
    and lands in the same mirrored directory (no path-layout code needed:
    `fetchOne` already preserves the full relative path). `isSafeRelPath`
    itself is untouched on purpose — `remote-watch.js` still imports it
    directly, so a `.meta.json` write on the host is never classified as
    project activity; the sidecar only ever arrives on the next inventory
    refresh. Inside `syncMirror`, transcripts are sorted ahead of sidecars
    before the per-cycle budget (`MAX_CYCLE_FILES`/`MAX_CYCLE_BYTES`, #238) is
    applied, so a flood of tiny sidecars can never push a transcript out of a
    full cycle. A sidecar that arrives (or leaves) on its own — the transcript
    itself unchanged — is reported to the indexer under its **transcript's**
    rel path, not its own, because `readSubagentMeta()` in the transcript's
    row is what actually needs re-deriving.

### Remote hosts — capability tiers (issue #218, first and second slice)

`remote-host-profile.js` is a pure function: `computeHostProfile({ at, error, descriptors })` returns
`{ tier, tiers, missing }`, the highest of `observe < liveness < inject < attach < launch` that is
available plus, for every tier above it, the reason it is not. The indexer's `getRemoteHostProfile(alias)`
feeds it the last cycle's own data (`at`, `error`, live descriptors) and the probe result (`tools`), and the profile
also returns `blocked` (why nothing could be read, or null) and the normalised `tools`.

- `none`: never synced, or the last cycle failed. A failed `find ~/.claude/projects` fails the whole
  cycle, so an unreadable projects directory and an unreachable host are not told apart; the ssh error is the reason.
- `liveness`: at least one live descriptor. `inject`: a live descriptor with a `messagingSocketPath` that is a POSIX
  absolute path. `attach`: a live descriptor naming a tmux pane with a valid pid (the adapter's own test).
  The tiers are independent requirements: the reported tier is the highest available one, not the highest contiguous one.
- `launch`: available under the same rule as attach (probe `tmux: true`, or a live descriptor naming a tmux pane, and not `tmux: false`), and unlike the other tiers it is not withdrawn by a failed last refresh (launch runs its own ssh, as Send does); its reason otherwise starts with "needs tmux on the host". See "Remote hosts — launching a session".
- A tier that needs a live session reads as missing on an idle host; that is "nothing to read it from", not "unsupported".
- `annotateRemoteAttachable` (main.js) puts the profile on the project (`remoteHostProfile`). After 3 consecutive failed
  cycles (`attachBlockReason`), it sets `remoteAttachable: false` plus `remoteAttachBlocked` (the last error) on the
  session: a single transient poll failure blocks nothing, and the descriptors of the last good cycle are kept.
  Stop is never blocked, it runs its own ssh. The renderer only shows the strings: the host dot's tooltip (which states
  the last error from the first failure), the row and badge titles.
- The new-session button was already disabled for every remote host; it is unchanged.
- The new-session button was already disabled for every remote host; its title now carries the launch tier's reason.
- Not done: the launch tier itself (issue #222), multiplexers other than tmux (`parseTmuxField` is the only recogniser).

#### The probe and the gates (second slice)

- `PROBE_COMMAND` (remote-transport.js) is its own ssh command, pinned exactly in `test/remote-transport-probe.test.js`;
  `LIST_COMMAND` is not widened. It prints `tmux=0|1` and `inotifywait=0|1`; `parseProbe` accepts exactly those two
  lines and `probeTools` throws on a timeout (15 s), a cap overrun (1 KiB), a non-zero exit or any other output. It goes
  through the same `run()`, so the same ssh binary, `BatchMode` and `ConnectTimeout` apply and no new spawn site exists.
- The indexer probes after successful mirroring in `refreshHost`, at most every `PROBE_INTERVAL_MS` (6 h). It also probes after a non-transport sync error, then rethrows the original error without changing the mirror or indexed folders. A missing `.claude/projects` directory remains an inventory failure, preserving an existing mirror if the home is unmounted. Changed tools and errors share one renderer notification per cycle; unchanged tools and errors do not notify. Transport errors skip the probe, including forced reconnects and post-launch refreshes;
  a failed probe is retried after `PROBE_RETRY_MS` (30 min), keeps the previous answer, and never fails the cycle. A
  forced reconnect re-arms it without forgetting the answer. A removed alias drops its answer. A transport without
  `probeTools` is skipped.
- `tools.<name>` is `true`, `false` or `null` (unknown). Only `false` withholds anything. `tmux === false` makes the attach tier
  unavailable even when a descriptor names a pane, because the attach adapter runs a bare `tmux` over the same
  non-interactive ssh, so a failing `command -v tmux` there is a failing attach. `tmux === true` makes attach available on
  an idle host. Liveness is unchanged: it needs a descriptor, which the probe cannot tell.
- `attachBlockReason(profile, failures)` returns the observe reason from the third failure on (the fallback for a host
  whose ssh keeps failing, which wins), else the tmux reason when tmux is known missing, else null. The session carries it in
  `remoteAttachBlocked`; the renderer already opens the transcript and puts it in the row and badge titles.
- `sendBlockReason(profile)` is the inject tier's reason on a host that was read (`blocked` null), else null: a failing host
  does not disable Send, which runs its own ssh. The tier is host-level, "some live session reports a socket", so a
  session without its own socket on a host where another one has one is still offered Send and fails at the click.
  `session.remoteSendBlocked` disables the button with the reason in its title.
- Stop has no gate (`test/annotate-remote-tier-gates.test.js` and `test/dom-sidebar-remote-tier-gates.test.js` pin it).

## Remote hosts — launching a session (issues #218, #222)

The host row in global Settings offers **New session…** independently of indexed projects (#1109). It re-reads saved settings and requires the current alias to be saved and enabled, then opens `showRemoteLaunchDialog` with an empty project path. The button stays disabled while that read is pending, and repeated clicks cannot open additional dialogs; host toggles preserve that pending lock. Its title follows label and alias edits. This reuses the project launch flow without a synthetic project or new IPC. The main-side launch tier remains authoritative; no confirmed tmux means a refusal in the terminal. An absent transcript directory fails the mirror without changing its files or manifest; the probe after this non-transport error can still confirm tmux and notify the renderer of the newly available tier. Local SDK-only projects remain suppressed; the remote empty-folder pass keeps their launch header without exposing hidden sessions.

`remote-launch.js` builds the one ssh command and orchestrates launch then attach; the renderer side is `showRemoteLaunchDialog` (dialogs.js) and `launchRemoteSession` (app.js), the IPC is `remote-launch-session`.

Custom arguments (#1202) come only from global Settings, never from a local
`project:<cwd>` override or forwarded local custom options. The validated base
`claude --session-id <uuid> [flags]` keeps its original space-joined form (no
per-token quotes); only nonempty custom text adds a space and the text as typed
for the remote POSIX shell. The existing SSH/tmux quoting wraps the whole command.

- **The command is `sh -c '<script>'`** (`shellSingleQuote`, as `remote-send.js`), so a fish or csh login shell never parses it. The script checks `[ -d "$cwd" ]`, `command -v tmux`, `command -v claude` with exit codes 9, 10, 11 (each mapped to its own message), then `exec tmux new-session -d -P -F '#{session_name}:#{window_id}.#{pane_id} #{pane_pid}' -s switchboard-<uuid8> -c "$cwd" 'claude --session-id <uuid> [flags]'`. The exact string is pinned in `test/remote-launch.test.js`.
- **Validation, not escaping, is the guard.** The cwd must match `CWD_RE` (absolute; letters, digits, space, `. _ + @ : , = / -`; no `..` segment; at most 4096 bytes). That set has no quote, `$`, backtick, backslash, newline or leading `-`, so the single-quoting is a second layer, not the only one. The uuid is matched by regex, the tmux name derives from it, the permission mode is checked against an allow-list. The same checks run in the renderer (UX), in `handleLaunchRequest` and in the adapter.
- **Why attach straight to the created pane.** `-P -F` prints the pane's `session:@window.%pane` and `pane_pid`. `handleLaunchRequest` hands `{ pid, tmux, sessionId, cwd }` to the existing `remoteAttachAdapter.attach`, which discovers the socket from `/proc/<pid>/environ` and runs the same pid-reuse guard (the pane's command line contains `claude`). No wait for the descriptor to show up in the next refresh; `refreshHostNow` is fired afterwards so the row's real descriptor replaces the pending one.
- **The id is generated locally** (`crypto.randomUUID` in the renderer, validated again in main) and passed as `--session-id`, so the pending sidebar row and the later descriptor share one id.
- **Stop is unchanged.** The pane target we created has a pane component, so `buildStopCommand` emits `kill-pane` (pinned for this exact target shape in `remote-launch.test.js`); never `kill-session`. Killing the only pane of the only window ends the tmux session as a side effect of tmux itself.
- **A failed attach after a successful launch** leaves the tmux session running on the host; the error names it, and it appears in the sidebar at the next refresh.
- Not verified here: a real host (the tests use a fake runner, plus a real `sh` with stubbed `tmux`/`claude`), tmux older than the `-P -F` form, and a `claude` that exits at once (the pane then closes and attach fails with the probe error).

## Remote hosts — enrolment (issue #222)

`remote-enrol.js` builds the checklist and guards the request; the command and its parser are in `remote-transport.js` (`ENROL_COMMAND`, `parseEnrol`, `checkHost`); the IPC is `remote-host-enrol-check`, the UI is `public/remote-enrol-panel.js` driven from the host rows of `settings-panel.js`.

- **It reports state, it acquires nothing.** The sensitive-path denylist refuses `.claude/.credentials.json` on purpose (#208), so no check opens, copies, hashes or tests that file, and none reads `ANTHROPIC_*`, a keychain or a token. Pinned by a negative match on `ENROL_COMMAND` in `test/remote-transport-enrol.test.js`.
- **The logged-in signal is the CLI's own exit status.** `claude auth status` (verified locally, CLI 2.1.288, read-only) exits 0 when logged in and 1 when not, and prints JSON or text that includes the email and organisation. The command runs it with stdout and stderr thrown away (`>/dev/null 2>&1 </dev/null`), so the account details never cross ssh; only `auth=1|0|unknown` comes back. Any other exit status, a host whose `claude auth --help` has no `status` line (an older CLI, where `auth` would be read as a prompt), a missing `claude` or a missing `~/.claude` give `auth=unknown`, never "logged out". With no `~/.claude` the command is not run at all, because on a fresh account the CLI creates its config files on first use and the check must not change the host.
- **`ENROL_COMMAND` extends `PROBE_COMMAND` by concatenation**; the probe's own string and parser stay pinned and unchanged, as does `LIST_COMMAND`. Fixed string, no interpolation: the alias is the ssh operand, validated by `isValidAlias` and required to be in the saved `remoteHosts` before any ssh runs.
- **Strict parse.** `parseEnrol` takes the lines `tmux`, `inotifywait`, `claude`, `claude_version` (only when `claude=1`), `claude_dir`, `auth` in that order and nothing else, or returns null. The version is the one free-text field: it is kept only when it matches `CLAUDE_VERSION_RE`, else shown as unreadable. Output cap 2 KiB, timeout 30 s (`enrolTimeoutMs`), the same `run()` and ssh options.
- **Outcomes of `checkHost`**: ssh exit 255, a spawn failure or a timeout is `reachable: false`; any other failure is `reachable: true` with no facts (a Windows host lands here), and every other item is then `unknown`, not `missing`. Detail text from stderr is one line, control characters stripped, 200 characters.
- **The hand-off commands** are constants in `remote-enrol.js`: the install one-liner and `sudo apt install tmux` are assumptions about the host, offered as text to copy and never run by Switchboard. Each carries `where` (`host` or `workstation`) so the UI says where to run it. tmux is `optional`: its absence is observe-only, not an error.
- **The UI builds its DOM with `textContent` only**; the copy button goes through `window.api.writeClipboard` (main process, as the Wayland fix). The check applies to hosts in the saved settings; an unsaved row answers "save the settings first". One check per alias at a time (`running` set in `remote-enrol.js`).
- **A non-POSIX login shell** (fish, csh) fails the command like a Windows host does, so the "no facts" detail names both causes. The command is not wrapped in `sh -c`: the `PROBE_COMMAND` prefix pin must hold.
- Not verified: whether `claude auth status` refreshes or rewrites an expired token, or makes network calls, on the host (Switchboard only sees the exit status, but the command is not known to be free of side effects on the host); a real host (tests use a fake spawn and a real `sh` with a stubbed `claude`), `claude auth login` on a machine with no browser, and whether `claude auth status` in a non-interactive ssh sees a login provided only by an environment variable set in an interactive profile (it would read "not logged in").

## Remote hosts — sending a prompt (issue #219)

The trigger entry point also uses the one `remoteSendAdapter` instance when
`remoteTriggers` is enabled. Its global default is in `SETTING_DEFAULTS`; the
context getter checks it without requiring a restart. Send and triggers share
the 30-second dedupe and a bucket per alias/session id: 30 tokens, refill 0.5/s,
reserved before running the command, refunded on definite failures, retained
on ambiguous writes. Failure codes distinguish pre-write refusals from
`timeout`/`exit` with `maybeWritten: true`; success remains exactly `{ ok: true }`.
`findSessionAliases(id, isEnabled)` returns all enabled matching hosts without
changing the older singular lookup. See `trigger-watcher.md`, "Remote socket
targets", for trigger guards and the two-pull rule.

`remote-send.js` writes one prompt to a live, unattached remote session through
the CLI's own messaging socket. Send only: nothing is read back, the state comes
from the descriptor the refresh cycle already pulls.

- **Protocol** (measured in the issue, CLI 2.1.263): NDJSON over a unix socket,
  one line `{"type":"user","message":{"role":"user","content":...},"msgV":1,"session_id":...}`
  terminated by `
`, capped at 1 MiB, first line within 30 s. The connection is
  one-way; the server never answers on it. No auth line on POSIX (the peer is
  identified by `SO_PEERCRED`); on Windows the token lives in a `.key` file that
  the descriptor fetch and the denylist exclude on purpose, so a `\.\pipe\`
  path is refused, not worked around.
- **`session_id` is in the line** so a descriptor that outlived its process, whose
  pid was reused, never has its prompt accepted by another session.
- **The text is stdin only.** `defaultRunRemoteCommand` takes an `input` option:
  stdin becomes a pipe, `-n` (which points ssh's stdin at the null device) is
  dropped, the line is written and stdin closed. Same spawn site as every other
  remote ssh, so `remote-ssh-spawn-sites.test.js` is unchanged. The remote
  command holds fixed text, the integer pid and the single-quoted path.
  The script is passed as `sh -c '<script>'` (one single-quoted word), so the
  login shell of the host never parses it; `$(...)` and `if ...; then` fail under
  fish. The tmux probe and stop commands in `remote-attach.js` / `remote-stop.js`
  are still raw strings and share that problem; not changed here.
- **The path is main-side only.** `messagingSocketPath` stays in the descriptor
  `parseSessions` keeps; the renderer sends `{alias, sessionId, text}` and
  `handleSendRequest` looks the descriptor up. `validateSocketPath` is stricter
  than `isSafeSocketPath` (which also guards tmux sockets): `^/[A-Za-z0-9._/-]+\.sock$`,
  no `..`, at most 107 bytes (`sockaddr_un`). `buildSendCommand` throws on a path
  it would refuse.
- **nc variants**: the command probes `ncat --help` for `--send-only` and
  `nc -h` for an OpenBSD usage line carrying `N` and `U`; a BusyBox or
  netcat-traditional `nc` is never run with flags it would reject, the command
  exits 127 instead. **Exit codes** of the remote command: 7 the pid is no longer a `claude`
  process, 8 the socket is gone, 127 no `ncat`/`nc`. Anything else is a failure
  carrying ssh's stderr. A timeout (nc did not exit after the line was written)
  is a failure saying nothing confirms the write, never a success.
- **30 s dedupe** is client-side and per host, session and text, on an injectable
  clock. The key is reserved before the ssh spawns, so two concurrent sends of the
  same text go once; a definite failure releases it, a timeout keeps it (the line
  may already be on the socket). The server also has a
  30-token bucket refilling at 0.5/s; nothing here retries.
- **Entry point**: the `session-send-btn` on remote rows (CSS-gated like Stop:
  shown for `.is-alive` and not `.has-running-pty`), and `showSendPromptDialog`
  in `public/dialogs.js`. An attached session is refused main-side as well.
- Not done, on purpose: replies and idle notification (they need an inbox of our
  own and a published key), Windows hosts, trigger files targeting remote ids,
  and the attention state.
- Tests: `remote-send.test.js` (the line, the path, the command run through a real
  `sh` with a fake `nc`, exit codes, byte cap, dedupe, IPC contract),
  `remote-run-input.test.js`, `dom-sidebar-remote-send.test.js`,
  `dom-send-prompt-dialog.test.js`.

## Remote hosts — tmux attach (issue #221)

Screen refresh (#446) uses a fitted-size nudge only for solo attachments.
Shared attachments skip automatic return refresh and explicitly repaint the
local buffer without resizing their ssh PTY. All geometry resizes retain
the solo-client rule below; see
[terminal-refresh](terminal-refresh.md) for restoration and measurement limits.

`open-terminal` no longer refuses every remote session outright. When
`isRemoteFolder(cachedFolder)` is true, it now looks up that session's own
descriptor via `remoteIndexer.getRemoteSessions(alias)` and asks
`remote-attach.js`'s adapter whether it can attach. Only if the descriptor
carries no usable multiplexer field does it still return `REMOTE_READ_ONLY`.
Launching a new remote session (#222) and injection over the messaging socket
(#219) are untouched — this is attach-to-an-already-running-CLI only.

- **The adapter is indexed on the descriptor's own field, never on host
  detection.** `remote-attach.js`'s `createTmuxAttachAdapter().supports(descriptor)`
  and `.attach(alias, descriptor)` both key off `descriptor.tmux` — a host
  whose CLI never writes that field (no multiplexer, or a different one) is
  refused before any ssh call, not probed. **The word "tmux" is confined to
  this one file by construction** — `main.js` never inspects `descriptor.tmux`
  itself, it only calls `supports()`/`attach()`. A second adapter for a
  different multiplexer would slot in beside this one without `main.js`
  changing at all.

- **Sizing rule, measured on tmux 3.6 against a window never pinned to a
  size (`window-size latest`):** `cols = window_width`, `rows = window_height
  + status_lines`, where `status_lines` is 1 when the `status` option is
  `on`, 0 when `off`, and the rendered count otherwise (tmux allows a
  multi-line status bar). Attaching at the bare height instead measurably
  leaves the window one row short **after the client detaches**, not just
  while attached — a client that sized itself to the true height (200x51 on
  a 200x50 usable pane) left the window at 200x50 once it left; the naive
  200x50 client left it at 200x49. `parseProbeOutput()` in `remote-attach.js`
  applies the correction; `test/remote-attach.test.js` proves it by mutation
  (dropping `+ statusLines` reddens 3 of 11 tests).
  - `attach -f ignore-size` was tried and rejected: measured to resize the
    window anyway.
  - `resize-window` was tried and rejected: it sets `window-size manual` on
    the window, silently, on a session this app does not own.

- **The probe and the attach are two separate ssh calls, deliberately not
  combined with the mirror's own inventory ssh.** The probe
  (`buildProbeCommand`) is one `sh -c` script. It takes the socket from the
  process's `TMUX` variable when `/proc/<pid>/environ` yields one; otherwise
  it verifies the remote default socket (see "Socket discovery and the pane-pid
  guard" below). It then runs `tmux -S "$sock" display-message -p -t <target>
  '#{window_width}x#{window_height}'` and, each after a `PROBE_SEP`
  control-byte separator, `show-options -A -t <target>` for `status` and the
  other options it restores, the client count and a `/proc/<pid>/cmdline`
  check — one non-interactive ssh round trip, fallback verification included,
  parsed by `parseDiscoveryProbeOutput`. The attach itself
  (`buildAttachCommand`) is `tmux -S <socket> attach -t <target>`, run over a
  **second**, interactive `ssh -tt <alias> …` that becomes the actual PTY —
  it cannot be the same call as the probe because the probe must complete and
  return a size before the interactive PTY is even spawned.

- **The descriptor's `tmux` field is a target, never a socket name.** The CLI
  writes e.g. `"main:@0.%0"` — a `session:window.pane` target string that
  supplies every `-t`. The socket comes from the discovery described in
  "Socket discovery and the pane-pid guard" below; the adapter never passes
  `-L` and never derives a socket from the session name.

- **`TMUX_FIELD_RE` is the injection guard, not shell quoting.** Same posture
  as `remote-hosts.js`'s `isSafeRelPath`: the descriptor field is matched
  against `^([A-Za-z0-9._-]{1,64}):(@?\d{1,10}(?:\.%?\d{1,10})?)$` before it
  ever reaches a command string, so a field forged to include a semicolon or
  backtick is refused outright (`parseTmuxField` returns `null`) rather than
  escaped. Descriptor content besides `pid`/`sessionId` is otherwise
  untyped — see "Session descriptors ride the same ssh call…" above.

- **Detach ends the local ssh client — it sends no tmux prefix keystroke.**
  `ptyProcess.kill()` on the returned wrapper (`detach()` in
  `remote-attach.js`) stops the size polling, then `restoreOnDetach()` kills the
  local `ssh -tt` client: the remote tmux client loses its pty and tmux drops
  it, leaving the session running. A `Ctrl-B d` keystroke (the original
  `DETACH_KEYS` design, removed in #236) assumed this host's prefix and landed
  as literal text in the session on any host that remapped it. After the kill,
  the window options the attach changed are restored by a separate ssh call
  (titles only when no other client is still attached, issue #290). No new IPC
  or `main.js` call site was added for this — `stop-session` already calls
  `killPty(session, sessionId)` → `session.pty.kill()` through the existing
  `src/main/terminals/pty-ops.js` seam, so the clean detach is just what that seam now reaches.

- **`main.js`'s onData/onExit wiring (OSC parsing, busy detection, output
  buffering, `activeSessions` cleanup) is shared between local spawn and
  remote attach.** Extracted into `wireSessionPty(session, sessionId,
  ptyProcess)`, called once from the local-spawn tail and once from the new
  remote-attach branch — the same code path, not a parallel copy that can
  drift. A remote session's `ptyProcess` (from `remote-attach.js`) exposes
  the same `write/resize/kill/onData/onExit/pid` shape node-pty does, so
  `src/main/terminals/pty-ops.js` (`writePty`/`resizePty`/`killPty`) and this wiring need no
  remote-awareness of their own — the existing `terminal-resize` IPC reaches
  a remote session's PTY through the exact same `resizePty(session, cols,
  rows, sessionId)` call as a local one.

- **Solo vs shared (issue #221 follow-up): resize follows the local window
  only when no other tmux client is already attached.** The probe
  (`buildProbeCommand`) now appends a third `PROBE_SEP`-delimited segment,
  `tmux -S "$sock" list-clients -t <target> | wc -l` — still the one
  non-interactive ssh round trip, no second connection. `attach(alias,
  descriptor, localSize)` takes the caller's locally-measured `{cols, rows}`
  (`main.js`'s `open-terminal` handler passes the same `normalizePtySize
  (initialSize)` result a local spawn uses) and treats the session as
  **solo** when there are no real clients after classification *and* a valid
  `localSize` was supplied. Solo: the PTY opens at `localSize`, and the
  returned `ptyProcess.resize(cols, rows)` forwards to the underlying ssh
  PTY — a live terminal like any local one. Not solo (one or more other
  clients attached, or the client count could not be parsed — fail closed
  the same as "attached"): the PTY opens at the sizing-rule's remote
  `cols/rows` as before, and `resize()` stays a no-op while shared, logging which of the
  two reasons applied. Rewrapping a screen someone else is actively looking
  at is the failure this refuses; an unparseable count is treated the same
  as "someone's there" rather than guessed.

- **Mode re-evaluation and stale clients, issue #452.** On v0.0.88, the
  maintainer measured three restart-time attaches at 316x94 with one other
  client each (2026-10-03, 22:06:38–22:06:41). Each socket later had only the
  current instance's client, but the attach-time shared decision kept resize
  disabled permanently. The host's measured sshd settings are
  ClientAliveInterval 60 and ClientAliveCountMax 3: an abruptly cut connection
  can remain listed for approximately three minutes.
  - Every solo and shared attach uses exec env
    SWITCHBOARD_ATTACH=<profile>:<instance>:<attach> tmux -S ... with the
    existing option segments. The profile id is 24 random bytes encoded as
    base64url, persisted in app.getPath('userData')/remote-attach-profile-id.
    With SWITCHBOARD_DATA_DIR, this is <data-dir>/electron/remote-attach-profile-id;
    otherwise it is under Electron's installed-app userData directory. The
    file is created exclusively with wx on first use; an existing valid file
    is read without rewriting it, including when another creator wins the race.
    A corrupt or unreadable file, or failed creation, is logged and produces a
    random in-memory identity for this run only. The untrusted file is never
    overwritten. The instance id is generated once when the main process loads
    the adapter module, and the attach id is generated for each attach. All
    tag components must match [A-Za-z0-9_-] and have 1–128 characters; persisted
    profile ids have 22–128 characters. Invalid identities return ok:false from
    attach before any remote command. Using the env executable avoids
    login-shell-specific variable assignments and shell-pid assumptions.
  - When the discovery count is nonzero or unknown, one additional bounded
    command lists client_pid and client_tty and reads each client's tag from
    /proc/<client_pid>/environ. A quoted sh -c isolates its POSIX control flow
    from the login shell. The command emits at most 201 records, reads at most
    64 KiB plus one overflow byte per environment, and has a 5 s timeout and
    128 KiB output cap. More than 200 clients, incomplete records, invalid pids,
    failed commands and unreadable environments fail closed. Oversized
    environments supply no trusted tag.
  - **Classification:**

    | Client evidence | Action |
    | --- | --- |
    | No tag, malformed tag or unreadable environment | Real client; shared |
    | Tag from another profile, including a live dev/test-pr instance on this machine | Real client; shared; never detach |
    | This profile and another instance, with validated /dev/pts/N tty | Detach that client by tty; solo immediately if no real clients remain and a valid local size is known |
    | This profile and this instance, another attach id | Real client; shared; never detach |
    | Invalid tty or unsuccessful detach | Remain shared |

    The single-instance lock is keyed on userData, not the machine. It proves
    that another instance of this profile is dead; idle time is not the proof.
    Installed, dev and test-pr instances can run beside each other with distinct
    data directories. Hostnames neither establish ownership nor distinguish
    computers. Untagged clients, other profiles and unreadable environments
    are never detached. No client_activity threshold
    is used. The three-second attach-time retry and session-option markers
    are removed; no marker cleanup is needed.
  - A shared attach polls list-clients every SHARED_MODE_POLL_INTERVAL_MS
    (3 s after the preceding evaluation finishes), using the same bounded
    environment discovery. It promotes only when the single listed client has
    this exact profile, instance and attach id. The poll never detaches clients.
    Recursive timeouts avoid overlapping requests; timers are unref'd and
    cancelled on detach/exit, and start only once a valid local size is known.
    ptyProcess.reevaluateMode() shares the in-flight operation and remains
    exposed for a future control, without adding a control here.
  - Promotion applies session-scoped status off, mouse on and window-size
    latest, enrolls the existing full restore once, and sends the latest valid
    local size once. Subsequent resizes are forwarded. A confirmed solo attach
    never silently downgrades. Titles keep the #290 rule. Failed polls and
    option applications retry conservatively. Detach remembers a potentially
    partial option application and waits for it before restoring.
  - Polling avoids session-wide hooks that could conflict with host hooks or
    survive connection loss. A failed list-clients exits before producing a
    usable empty list. Tests exercise the production adapter with fake SSH/PTY
    ports and injected clocks; a real host and the SSH/tmux chain have not been
    exercised here.

- **Promotion sizing notification, issue #452 after #453.** The attach handle's
  onResizeAllowed subscriber runs once after a live shared-to-solo promotion,
  retaining the promotion log. registerRemoteAttachSession updates the current
  session's remoteResizeAllowed flag and sends remote-resize-allowed(sessionId)
  through preload.onRemoteResizeAllowed; exited or replaced sessions are
  ignored. The renderer enables solo sizing and schedules its existing
  debounced fit to send one current fitted size, even if unchanged. Later
  resizes, return refresh and the solo PTY nudge are enabled. Unknown or closed
  entries ignore the notification. No promotion means no event, and solo never
  silently downgrades. See .ai/contexts/terminal-refresh.md for coalescing and
  hidden-entry behavior.

- **Solo attach parity, issue #253.** A solo attach now makes the remote
  tmux session look and behave like a local terminal instead of a plain
  multiplexer view: `buildAttachCommand(socket, target, { solo, pre })`
  prefixes the attach with three session-scoped (never `-g`, never `-w`)
  `tmux ... \; ...` sets — `status off`, `mouse on`, `window-size latest` —
  when `solo` is true, and emits the unchanged pre-#253 command when it
  isn't (shared attach never touches another client's view — qualified by
  issue #290 below: title forwarding is the one exception). The probe
  (`buildProbeCommand`) now also reads `mouse` and `window-size` alongside
  `status`, and `parseProbeOutput` returns their raw pre-attach values as
  `pre: { status, mouse, windowSize }` (`null` when an option is absent
  from the probe output) in addition to the existing `cols`/`rows`.
  `tmux show-options -A` marks an option inherited from a higher scope
  with a trailing `*` on the option name (e.g. `status* on`, measured on
  tmux 3.6) — `pre.<opt>` is `null` for both "absent" and "inherited
  (starred)", since both mean no session override exists and restore
  must `set -u`; it is non-null only for an actual session-scoped
  override (unstarred), restored via `set -t`. The star never affects
  the sizing rule — a starred `status* off`/`on`/`<n>` sizes
  `statusLines` exactly like its unstarred form. On
  detach, when the attach was solo, the adapter fires a best-effort,
  fire-and-forget `buildRestoreCommand(socket, target, pre)` ssh call that
  sets each option back to its probed value (`set -t <target> <name>
  <value>`) or, when the probed value was `null`, unsets the session
  override (`set -u -t <target> <name>`) so the host's own global option
  applies again. The restore call's failure is only logged — it never
  throws out of `detach()` and never blocks the local ssh client from being
  killed. No shared-attach restore is ever sent for these three options,
  because a shared attach never applied them in the first place — issue
  #290 below adds a restore that shared detach DOES send, but only for the
  two title options a shared attach does touch.

- **Title forwarding, issue #290.** An attached remote row went mute
  overnight (v0.0.79 field trace, `.work-files/switchboard/trace-2026-09-13-
  nuit.md`): two VPS sessions attached 9+ hours, transcripts still being
  written, zero busy signal on either row. Cause: since #273, an attached
  row is driven only by the OSC title sequences the CLI writes to its own
  terminal — and inside tmux those sequences update the *pane* title, which
  tmux forwards to the outer terminal (what an ssh client actually sees)
  only when the session option `set-titles` is on, formatted by
  `set-titles-string`. Measured on the target host: tmux 3.6, `set-titles`
  off, `set-titles-string` at its built-in default,
  `` #S:#I:#W - "#T" #{session_alerts} `` — which additionally wraps the pane
  title in surrounding text, defeating `classifyTitleActivity`'s reliance on
  the *first code point* of the title even if forwarding were on. Fix:
  `buildAttachCommand` now always prefixes the attach with `set -t <target>
  set-titles on \; set -t <target> set-titles-string '#T'` — `#T` alone,
  no wrapper — **in both solo and shared mode**, unlike `status`/`mouse`/
  `window-size`.
  - **This is a deliberate, session-wide side effect on another human's
    terminal — not a no-op for a shared attach.** `set-titles` and
    `set-titles-string` are *session* options: turning them on changes what
    every client currently attached to that session sees as its own outer
    terminal's title (each ssh/tmux client renders the forwarded pane title
    into its own window/tab title — session-wide because the option lives on
    the session, client-local only in *where* each client happens to render
    it), unlike a purely local rendering choice. This is unlike `status`/
    `mouse`/`window-size`, which change the shared *screen or input* another
    human is looking at or typing into — the harm case #253 refuses. A title
    change is comparatively minor (a tab/window title, not the pane content
    or input behavior) and is reverted on detach (below), so the decision
    made here is: **forward titles in shared mode anyway** — a permanently
    mute attached row is the worse defect (the #290 field trace may well have
    been a shared attach), and the side effect is both small and temporary.
    State this plainly rather than claiming no visible effect.
  - **`#T` must be quoted.** The attach command executes over `ssh -tt
    <alias> <command>` with the whole `buildAttachCommand(...)` return value
    passed as a single argv element — ssh joins it back into one string and
    hands it to the remote's login shell (`$SHELL -c command`), it is never
    exec'd directly. In POSIX shell, an unquoted `#` at the start of a word
    starts a comment that swallows the rest of the line — `set-titles-string
    #T` would silently delete `\; attach -t <target>` and every attach would
    hang with no pty ever spawned. Wrapping it as `'#T'` keeps the `#`
    inside a quoted context, where the comment rule never applies, and tmux
    still receives the literal two-character format string `#T` (single
    quotes are removed by the shell before tmux ever sees the argument).
  - **The probe reads back both options the same way as `status`/`mouse`/
    `window-size`.** `buildProbeCommand` appends two more `show-options -A`
    segments (`set-titles`, `set-titles-string`) ahead of the existing
    `list-clients`/cmdline-check tail, and `parseProbeOutput` adds
    `pre.setTitles`/`pre.setTitlesString` to its return value, following the
    same starred/inherited-is-null rule as the other three options.
    `parseDiscoveryProbeOutput`'s slice widened from `parts.slice(1, 5)` to
    `parts.slice(1, 7)` to carry the two extra fields through to
    `parseProbeOutput`; `clientCount`/`cmdlineHasClaude` shifted two
    positions later (now `parts[7]`/`parts[8]`) — this is regenerated and
    consumed by the same call, never persisted, so there is no wire-format
    compatibility concern across a version boundary the way there would be
    for a value the CLI itself writes to disk.
  - **`set-titles-string` is a string option, not a bare word like the
    other three — a dedicated parser and a dedicated restore quoting path
    exist because of it.** `tmux show-options -A` prints a string-valued
    option in tmux's own escaped form whenever it contains characters that
    need it — quoting with `'` or `"` and backslash-escaping — which `bare
    \S+` parsing (used for `status`/`mouse`/`window-size`) cannot capture at
    all once the value contains a space. `parseTitleStringToken` matches to
    the end of the segment, then **unescapes it into the real value** (the
    quote marks and backslashes are tmux's printing artifact, not part of
    the option's actual content); starred (inherited) still reads as `null`,
    same rule as the other three.
    - **Corrected 2026-09-14 — the first version of this fix was wrong,
      caught by live measurement on tmux 3.6 (a throwaway server).** It kept
      the raw printed token untouched and restored it as `set -t <target>
      set-titles-string '<raw token with tmux's own quoting still in it>'`,
      reasoning that tmux's own command-line parser would undo tmux's own
      quoting the way it does for a `.tmux.conf` line. Measured instead:
      `tmux set -t t set-titles-string '"#S:#I:#W - \"#T\" #{session_alerts}"'`
      stores the value **literally**, quote marks, backslashes and all —
      `show-options` then prints it back double-escaped
      (`` "\"#S:#I:#W - \\"#T\\" #{session_alerts}\"" ``). **An argv value
      tmux receives on its own command line is never re-parsed through
      tmux's config-file/command-prompt quoting** — only the text `tmux
      show-options` *prints* goes through that quoting, to make it
      re-typeable at the `:` prompt or in a `.tmux.conf` line, not to be
      re-quoted proof against a shell-passed argv. The fix is to do the
      unescaping ourselves: `parseTitleStringToken` reverses tmux's printed
      form back to the real value, and `buildRestoreCommand` sends that real
      value back with **shell single-quoting only** (`'<value>'`, any
      embedded `'` escaped as `'\''`), which tmux then stores literally —
      confirmed on the host (`set -t t set-titles-string '#T'` then
      `show-options` prints `"#T"`; `set -u` brings back the inherited
      default).
    - **The unescaping rule, reverse-engineered from a 23-case table
      measured live on tmux 3.6, 2026-09-14** (`SET_TITLES_STRING_CASES` in
      `test/remote-attach.test.js`, one input value per row, mapped to
      exactly what `show-options` printed for it — 20 rows from the first
      measurement pass, 3 more added later: empty string, and a value that
      is itself entirely wrapped in `'...'` or `"..."`): if the token starts
      and ends with the same quote character (`'` or `"`, length ≥ 2), strip
      that outer pair; then scan left to right unescaping `\n`→LF, `\t`→TAB,
      and `\<any other char>`→that char (drop the backslash). This one rule
      reproduces every measured case without needing to model *why* tmux
      picked a given wrapper quote or which characters it decided to escape
      (space/`;`/`$`-before-a-name-char/quotes/non-ASCII trigger quoting;
      `~`/bare backslash/bare LF/TAB do not; the wrapper quote is whichever
      of `'`/`"` avoids escaping an embedded quote of that kind, defaulting
      to `"` when both or neither are present) — the strip-then-unescape
      algorithm is symmetric to whichever choice tmux made, which is also
      why the 3 later rows needed no rule change: a value that already
      looks quoted on the outside is still just one more case of "matching
      outer pair, strip it." Proven in `test/remote-attach.test.js`,
      table-driven over the 23 measured pairs: `parseProbeOutput` on tmux's
      printed form recovers the original input; `buildRestoreCommand`'s
      `set-titles-string` segment is exactly `set -t <target>
      set-titles-string ` + `shellSingleQuote(input)`; and, independent of
      the production encoder, the segment is structurally checked to start
      and end with `'` and to carry no bare (unescaped) `'` once every
      `'\''` escape is removed.
  - **Restore now runs on every detach, shared included — solo restores all
    five options, shared restores only the two title options, subject to the
    live-client-count gate below.** Earlier this fix gated the whole restore
    on `solo`, matching `status`/`mouse`/`window-size` — but since the `set`
    for titles now also fires in shared mode, that left a **baseline
    ratchet**: after one shared attach the session stayed at `set-titles on`
    / `set-titles-string '#T'` forever, and every later probe would read
    that back as the pre-existing baseline to restore *to*, permanently
    losing whatever the session had before its first shared attach.
    `buildRestoreCommand(socket, target, pre, { includeBase, includeTitles })`
    takes two independent flags (each defaults `true`) instead of one
    `titlesOnly` switch — three of the four combinations are real:
    both true (today's solo full restore), titles-only (today's shared
    restore), and base-only (new, see below); all-false returns `null`
    (nothing to send) rather than an empty `tmux -S '<socket>' ` command.
    `detach()` always calls it, computing `includeBase: solo` (unchanged --
    still exactly the pre-#290 solo rule) and `includeTitles` from the
    live-client-count probe immediately below.
  - **Multi-client race, follow-up fix.** Two Switchboard clients attached to
    the same remote tmux session (two machines, or two windows) raced each
    other's title restore: client A detaching restored `set-titles`/
    `set-titles-string` to A's own probed pre-attach baseline, turning
    forwarding off (or back to A's idea of "before") **while client B was
    still attached and relying on it** — B's row would go mute mid-session
    with no detach of its own. Symmetrically, if B detached afterwards, B's
    own restore (based on B's probed baseline, captured while A's forwarding
    was already on) could re-apply `on`/`'#T'` *after* A had genuinely
    restored the pristine original, leaving the session's title-forwarding
    state permanently wrong relative to what it was before either client
    ever attached. Fix, bounded to the title options only: `detach()` runs
    one more small, non-interactive probe — `buildClientCountProbeCommand
    (socket, target)` (`tmux -S '<socket>' list-clients -t <target>
    2>/dev/null | wc -l`, the same `list-clients` query and
    `parseClientCount()` the attach-time probe already uses, just against
    the socket/target this call already has rather than rediscovering
    them) — and sets `includeTitles: count <= 1`.
    - **Ordering, corrected 2026-09-14 — the probe must run BEFORE
      `raw.kill()`, not after.** The first cut killed the local ssh client
      first and only then ran the client-count probe, reasoning that "our
      own about-to-close client may still show up in the count" as a
      possibility to tolerate with `<=` instead of `<`. That reasoning was
      backwards: on a fast network the local ssh process is very likely
      already gone (or its tmux client already dropped) by the time the
      probe's own ssh round trip lands, so with exactly one real peer still
      attached the probe would read back `1`, `1 <= 1` would restore, and
      forwarding would be switched off under that peer — **the exact
      failure this fix exists to prevent, masked in easy conditions and
      live in exactly the conditions (slower networks, slower tmux) where
      it would matter most.** `restoreOnDetach()` now runs the client-count
      probe **first**, while our own client is unconditionally still
      attached, and only calls `raw.kill()` afterward (still guarded by its
      own try/catch, same as before). With that ordering, "our own client
      counts as one of the attached clients" is not a possibility to
      tolerate — it is guaranteed, every time, by construction: `count <=
      1` now means "nobody but us," not "maybe just us, maybe we already
      left." `count >= 2` means at least one other real client was attached
      at the moment we checked; the title restore is skipped and logged at
      debug (`log.debug`, falling back to `log.info` if the injected `log`
      carries no `debug()`), never at warn — this is an expected, routine
      outcome, not a failure.
    - **Accepted trade-off: detach now waits for this probe, bounded by
      `DETACH_CLIENT_COUNT_TIMEOUT_MS` (5 s, shorter than the 15 s attach
      probe because the user is watching the tab close), before the local
      ssh client is killed.** `ptyProcess.kill()` no longer ends the local client
      synchronously; it starts `restoreOnDetach()`, which is awaited by
      nothing (still fire-and-forget from the caller's perspective) but now
      performs the probe, then the kill, then the restore call, in that
      order. The alternative — kill first, then require the live count to
      read exactly `0` (proof our own client is provably gone) before
      trusting a "last one out" restore — was rejected: it does not avoid a
      wait, it relocates and lengthens it (now needing the *post-kill*
      count to visibly drop, which depends on tmux noticing the disconnect
      *after* the ssh teardown completes, on top of the same probe round
      trip), and it adds a genuinely new failure mode (poll until `0`, or
      guess a single retry, either more code or a coin flip) for no
      correctness gain over probing first. Probing first costs one ssh
      round trip of added latency before the local terminal visibly closes
      — the same order of magnitude as the attach-time probe already
      accepted, and worst-case bounded by a 5 s kill timer; a probe that
      times out falls back to restoring.
    - **`status`/`mouse`/`window-size` are untouched by this fix** —
      `includeBase` stays exactly `solo`, per the instruction that started
      this fix: those three already had their own correct-by-construction
      rule (a shared attach never sets them, so a shared detach has nothing
      to put back), and reopening that rule was out of scope. **If the
      client-count probe itself fails or returns something
      `parseClientCount` can't parse, `includeTitles` falls back to
      `true`** — restoring is the pre-existing (safe-by-comparison)
      behavior, and a probe failure is not treated as evidence that someone
      else is still attached.
    - **What this coordinates, and what it deliberately does not.** This
      makes "the last client out restores the title options" hold in the
      common case (a probe running right before the restore catches almost
      every real multi-client overlap). It does **not** make the two
      options fully consistent across an overlapping multi-client episode
      in every case — **no cross-instance state exists**: two Switchboard
      processes (or two hand-run `ssh`/`tmux attach` sessions) never
      coordinate with each other directly, only through what the live
      `list-clients` count happens to read at the moment of each one's own
      detach, which is inherently racy between concurrent detaches. The
      accepted residual gap: a **solo** attach that happens *after* a
      multi-client episode probes whatever `set-titles`/`set-titles-string`
      were left at (typically `on`/`'#T'`, since some client's shared
      attach turned them on and no detach happened to be the qualifying
      "last one out") as *its own* pre-attach baseline, and will faithfully
      restore back to that value on its own later detach — carrying forward
      a value that was arguably never the session's true original. This
      residual is bounded to the two title options (never `status`/`mouse`/
      `window-size`) and is accepted rather than solved here: solving it
      fully would need either a shared external ledger of "what was here
      before anyone touched it" or a lock across attach attempts, both out
      of scope for a fix whose brief was "bounded and simple." Proven in
      `test/remote-attach.test.js`: detach-time count 0 or 1 still restores
      the titles (solo case, all five options); count 2 restores only
      `status`/`mouse`/`window-size` (solo) and skips the title segment,
      logging why; the same count-2 case on a **shared** attach sends no
      restore call at all (`buildRestoreCommand` returns `null` — nothing
      was ever eligible); a failing client-count probe falls back to
      restoring the titles. Every one of those cases also asserts the
      ordering directly — a fake `runRemoteCommand` snapshots the local
      pty's `killedCount()` at the moment the client-count probe runs and
      the test checks it is still `0` there, then `1` once the whole detach
      has settled.

- **This is the first thing to populate the session-handle seam from issue
  #220** (see `.ai/contexts/trigger-watcher.md`, "Session handle"): a
  remote-attach entry sets `host: alias`, `kind: 'remote-attach'`, and
  `handle: attachResult.ptyProcess` — the same wrapper object also stored as
  `session.pty`. That works without a second object because the wrapper
  already exposes `write`/`isAlive` alongside the pty-duck-type methods
  (`resize`/`kill`/`onData`/`onExit`/`pid`) `src/main/terminals/pty-ops.js` and `wireSessionPty`
  need; `getPtyForSession` takes it as `session.handle` given, unmodified,
  exactly the branch #220 left unexercised. Proven in
  `test/remote-attach.test.js` ("pilots the fake remote pty through write()
  and kill()") with a bare fake pty, no real node-pty involved.

- **Socket discovery and the pane-pid guard (issues #221, #1111).** The
  socket is discovered on the remote host, inside the **same** non-interactive
  ssh call as the size probe (the OpenSSH client on Windows has no
  `ControlMaster`, so a second call is a second full connection). The
  discovered socket rides back as the first `PROBE_SEP` field
  (`parseDiscoveryProbeOutput`), and every later query, the interactive
  `attach -S <socket>`, and the restore on detach reuse that value, quoted,
  never re-derived. The descriptor's `tmux` field (`session:window.pane`) is a
  target, never a socket name: real sockets such as `/tmp/tmux-0/orchestration`
  do not match the session name, and deriving `-L <session>` from it failed with
  `error connecting to /tmp/tmux-0/main` (#221). The socket is therefore read
  from the process, or verified on the server, never guessed from the target.
  - **The process environment has priority.** `buildProbeCommand(pid, target)`
    reads `/proc/<pid>/environ` (`tr '\0' '\n'`, since the file is
    NUL-separated), extracts `TMUX=<socket>,<server-pid>,<index>` and takes the
    part before the first comma. A nonempty socket is used as is: `id -u` and
    the pane query are skipped, and a failed query on it never switches to the
    default socket. Its path keeps only the `isSafeSocketPath` restrictions
    (nonempty, at most 4096 characters, no quote, backslash or whitespace),
    applied by `parseDiscoveryProbeOutput`.
  - **A missing socket tries exactly one default candidate.** An unreadable or
    missing environ (hosts with `kernel.yama.ptrace_scope` set deny a same-uid
    read of another process tree), an environ without `TMUX`, and an empty
    `TMUX` socket component all lead to
    `${TMUX_TMPDIR:-/tmp}/tmux-<uid>/default`, computed on the remote: `<uid>`
    is the remote `id -u` (a failed, empty or non-digit result refuses), and a
    nonempty `TMUX_TMPDIR` visible to the ssh exec is the base — an unset or
    empty one means `/tmp`, never `TMPDIR`. A trailing slash on the base is
    kept. No other candidate is tried: a failing custom base is not retried on
    `/tmp`, and a base the server was started with but the ssh exec cannot see
    is out of reach. Every tmux query names its socket with `-S`; the ssh
    shell's own `TMUX` never selects the server.
  - **The candidate is accepted only after three checks.** First, before any tmux
    query or any stdout, a candidate containing `PROBE_SEP` or LF is refused,
    and so is any byte outside `ABCDEFGHIJKLMNOPQRSTUVWXYZ`,
    `abcdefghijklmnopqrstuvwxyz`, `0123456789` and `/._:@%+=,-`, tested in a
    subshell with `LC_ALL=C` against those explicit lists. Non-ASCII and
    invalid UTF-8 bases are refused; allowed punctuation stays literal. Because
    the accepted bytes are ASCII, the socket keeps its identity through
    `defaultRunRemoteCommand`'s per-chunk text decoding, which is unchanged.
    The environment path has no such restriction. Second, still before any tmux
    query, the candidate must be a socket owned by the remote user
    (`[ -S ]`, `[ -O ]`), its parent directory must be owned by that user, and
    that directory must be neither group- nor other-writable (a `find <dir>/.
    -prune` over `-perm -020` and `-perm -002`, which is POSIX where
    `-maxdepth` and `-perm /022` are not). `find` must exit 0 and print
    nothing, so a missing or failing `find` refuses, and a relative directory is
    passed as `./<dir>` so a base starting with `-` is never read as an option. `tmux -S` skips tmux's own check of
    the `tmux-<uid>` directory, so on a shared `/tmp` another user could
    pre-create that directory; the check refuses it before anything is sent to
    the socket. Third,
    `tmux -S <candidate> display-message -p -t '=<session>:<rest>'
    '#{pane_pid}'` must exit 0 and print exactly the descriptor pid. The `=`
    makes the session name an exact match instead of a prefix, and the window
    and pane parts keep their descriptor values. The comparison is exact string
    equality: an empty, zero, padded, leading-zero, multi-line or different
    pid fails, and so does a nonzero tmux status that printed the right one.
  - **A pane pid is not a process-tree walk.** When the tmux server launches
    Claude directly, `#{pane_pid}` is the descriptor pid. When the pane runs a
    shell that launches Claude, `#{pane_pid}` is the shell's pid and the
    fallback refuses; parents, children, wrappers and other panes are never
    accepted. The check is a point-in-time identity: it does not establish the
    process start time and does not make discovery and the later interactive
    attach atomic.
  - **Refusal.** Any failure above exits 3 with nothing on stdout and
    `NO_TMUX_ENV <cause>` on stderr, the cause being `uid` (`id -u` failed or
    printed a non-number), `bytes` (separator, LF or a byte outside the
    allowlist), `owner` (missing, not a socket, not owned, or an unsafe
    directory) or `pane` (the tmux query failed or named another pid).
    `attach()` returns `process <pid> carries no readable TMUX environment
    variable and <reason> — cannot discover its tmux socket`, with `<reason>`
    `the remote uid could not be read`, `the default tmux socket path holds
    characters outside the allowed set`, `the default tmux socket is missing or
    not owned by the remote user`, or, for `pane`, an unknown cause or an
    absent one, `the default tmux socket could not be verified for target
    <target> with pane pid <pid>`. It spawns no PTY and runs no later remote
    command. A socket longer than 4096 characters is refused by the same parser
    as before.
  `descriptor.pid` is validated as a positive integer upstream
  (`parseSessions`, above); `isValidPid`/`isSafeSocketPath` in
  `remote-attach.js` re-check it because this file builds shell command strings
  from it. Proven in `test/remote-attach-mode.test.js`, which runs the
  generated command under a POSIX shell with fake `tmux` and `id` binaries.
- **`supports()` grew a `pid` requirement in the same change** — a
  descriptor with a `tmux` field but no usable `pid` can never discover a
  socket, so routing it to an attach attempt (`main.js`'s
  `annotateRemoteAttachable`) would only ever produce an error terminal. Every
  descriptor `parseSessions` accepts already carries a valid `pid`, so this is
  a no-op on real data; it only changes routing for a hand-built or malformed
  descriptor.

- **Pid-reuse guard (F6, audit-fable-2026-09-11).** Descriptors survive a
  failed refresh cycle for up to the backoff window (#255, above) — long
  enough for the CLI to die and the OS to hand its pid to an unrelated
  process on the same host. Two checks guard against attaching to that
  process:
  - On the default-socket fallback, the pane pid must equal the descriptor pid
    exactly, unconditionally (see "Socket discovery and the pane-pid guard").
    Parent processes are never accepted.
  - `buildProbeCommand` ends with one more `PROBE_SEP`-delimited segment
    (`buildProcCmdlineCheck`): `1` when `/proc/<pid>/cmdline` contains
    `claude` (case-insensitive), `0` when it is readable and does not, and
    nothing when it cannot be read or `grep` fails (any status other than 0
    or 1). `parseDiscoveryProbeOutput` reads it as
    `cmdlineHasClaude`: `1` or `0`, each optionally followed by the one
    newline `echo` prints, give `true` or `false`; anything else, an empty
    field and a probe without the segment give `null`. An unreadable command
    line (`/proc` mounted with `hidepid`, a process already gone) or a failed
    `grep` is unknown, not proof of reuse, so it does not refuse. Only
    `false` refuses, with `pid <n> now belongs to a process that is not a
    claude CLI — the session is gone`, before any `spawnPty` call. A CLI
    started through a renamed binary or a symlink whose command line carries
    no `claude` is refused the same way, as send and stop already treat it.
    There is no `descriptor.procStart` gate.
  - Send and stop embed the same check inside `alive=$( ... )`. Its `case`
    patterns open with a parenthesis (`(0)`, `(1)`): bash before 4.0 (the
    `/bin/sh` of macOS) reads the `)` of a bare pattern as the end of the
    command substitution and fails with a syntax error.
  Neither check compares a process start time. The one measured `procStart`
  sample (`.ai/contexts/cli-session-state.md`) is on a Windows `FILETIME`
  scale, and whether the remote/Linux CLI writes the same units as
  `/proc/<pid>/stat` field 22 (clock ticks since boot) is unverified.
  Comparing unverified units would either always refuse or give false identity
  assurance. A later Claude process that reuses both the pid and the target is
  therefore not detected.

- **`ConnectTimeout=5` on the probe and restore-on-detach ssh calls (F10,
  audit-fable-2026-09-11).** `defaultRunRemoteCommand`'s ssh spawn had a kill
  timer (`DEFAULT_PROBE_TIMEOUT_MS`, 15 s) but no `ConnectTimeout` — a
  half-open connection (portable asleep, NAT gone stale) took the full 15 s
  to fail instead of failing fast at the TCP handshake. `buildRemoteCommandArgs
  (alias, command)` now builds the argv (`-o BatchMode=yes -o
  ConnectTimeout=5 -n <alias> <command>`), exported so the argv shape is
  tested directly without spawning ssh. **Known, accepted gap: if the app
  crashes mid-session, `before-quit`'s `detach()` never runs, so a solo
  attach's restore-on-detach ssh call (`status off`/`mouse on`/…) never
  fires** — the remote tmux session is left with the solo-attach options set
  until something else attaches and detaches cleanly. `ConnectTimeout` bounds
  how long a *reachable-but-slow* restore takes; it does nothing for a
  restore that never gets scheduled at all.

### `stop()` cancels, `dispose()` ends -- they are not the same thing

`createSshTransport().dispose()` is **terminal**: it sets a flag every later
`run()` checks, so once disposed the transport answers
`ssh inventory failed (exit -1): transport disposed` forever. It exists for
application shutdown.

The indexer's `stop()` must therefore **not** call it. `stop()` cancels what is
in flight (`cancelInFlight()`) and clears the timer; `dispose()` on the indexer
is the shutdown path and is the only caller of the transport's `dispose()`.

Why this is not a detail: `restart()` is `stop()` then `start()`, and
`restart()` is exactly what the `remote-hosts-apply` IPC calls when a host is
saved in Settings. With `stop()` disposing, declaring a host at runtime killed
the transport in the same breath, and the feature could only ever have worked
for a host already declared at launch -- that is, never on first use. Measured
in the field on 2026-09-07 (v0.0.68): the mirror directory was created and
stayed empty, one warn line in `main.log` and no user-visible error.

The tests that hold this: "restart() after adding a host keeps the transport
usable" and "dispose() is terminal", in `test/remote-index.test.js`.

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
store is not `~/.claude/projects`; `harnessForFolder` (`harnesses/index.js`)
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
