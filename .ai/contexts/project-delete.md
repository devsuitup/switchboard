---
verified: 93b54955 2026-11-29
covers:
  - "derive-project-path.js"
  - "public/archived-manager.js"
  - "src/main/projects/project-archive-workflow.js"
  - "src/main/projects/project-delete*.js"
---

# Project deletion (#474 A4a–A4d, E)

## Purpose

Delete a known project from Switchboard through a read-only preview, explicit consent, controlled
stops and receipt-backed metadata removal. Linked worktree folders require separate physical
selection.

Flow: initialize/recover → preview → single-use token → synchronous launch/archive holds → fresh
revalidation → stop/verify → optional worktree removal → final scope/membership/death checks →
completeProjectDeletion once → committed or partial receipt. Unavailable outcomes retain ownership
and read/fence; they never replay effects.

Shared timing constants live in public/setting-defaults.js: PROJECT_DELETE_PREVIEW_TIMEOUT_MS,
PROJECT_DELETE_DIALOG_TIMEOUT_MS, PROJECT_DELETE_FOLLOWUP_TIMEOUT_MS,
PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS, PROJECT_DELETE_WORKTREE_REMOVE_TIMEOUT_MS and
DIRECTORY_SCAN_MS. Numeric limits below are code bounds, not measured latency.

## Repository session grouping (#1137)

- Inventory projects, folders, cached local ownership and transcript cwd use
  worktreeAncestorPaths/resolveWorktreePath grouping, including nested layouts and missing
  intermediate worktrees. Inventory existence/realpath reads are asynchronous, bounded and memoized;
  snapshots do not rewrite durable rows.
- Durable scope, validation, per-chunk checks and producer bindings use groupedOwner. Raw
  cache/folder paths remain in the scope digest; every selected durable member is required, and
  foreign repository members refuse. Remote ownership keeps exact host/POSIX path without local
  grouping.
- Cached rows/links, supplied paths and folder fallbacks bind the repository epoch. Pre-admission
  producers retain captured key/epoch; new producers cannot publish into a blocked repository.
  Operation IDs, receipts and stored deletion history keep their original canonical identities.
- A blocked legacy worktree fence competes with repository ownership. Session/folder history becomes
  history-only only with live repository evidence plus an explicitly reopened, unblocked, unowned
  fence covering every historical owned epoch and no unsealed operation. Historical-only targets
  retain their exact owner; reopening never renews old bindings.
- Grouping depends on ancestor existence. Memoize within a bind/validation call; recompute manifest
  and per-chunk ownership so filesystem changes can refuse deletion. Never reuse a long-lived
  ownership cache to authorize destruction.
- R denotes the repository and W a worktree. Finalization and renderer ACK pruning use grouped
  ownership for exact acknowledged IDs; remote targets retain exact host/path. Stored
  archive/hide/delete keys are not regrouped: W affects W source sessions, never R sessions (D1/D3),
  with pre-upgrade runtime membership (D4).
- Visibility compatibility covers both runtimes for .work-files/worktrees; .worktrees,
  .claude-worktrees and `.claude/worktrees` cover Codex only within R. If R is absent, Claude stays
  at W and exact W hide/delete marks still apply with session evidence. Archive matching is
  read-only (D2); retirement alone mutates state and preserves W schedule offers. See
  [session-cache.md](session-cache.md#repository-grouping-for-harness-worktrees-1137), "Repository
  grouping for harness worktrees (#1137)".
- Tests: test/project-delete-grouped-ownership.test.js composes inventory, planner and writer for
  grouped scope, foreign rejection, metadata/search deletion, changing ownership, producer fences,
  legacy receipts and remote identity. Physical folder/transcript removal is separate.

## Deletion dialog and worktree history

- `main.js` wires `createProjectDeleteMain`; `preload.js` sends `preview-project-delete`.
  The IPC registration delegates to the guarded service, which returns the planner result and
  a document-bound token after checking the writer scope. The renderer uses that plan for
  capabilities, choices and expandable details; changing a checkbox requests a fresh plan.
- `confirmAndDeleteProjectFolder` shows the same explanatory message whenever a capabilities
  plan opens the dialog, including refused plans shown with Confirm disabled. There is no
  message branch for discard/archive, Git worktree inventory, or physical folder selection.
  A failure without a plan never opens this choice dialog.
- The message says: "Worktree session metadata grouped under this project is discarded or
  archived with it. Independently owned worktree history is kept in Switchboard." This is
  conditional on ownership, so it also applies to empty projects and missing Git inventory.
  Checking Discard erases selected session metadata; leaving it unchecked archives that
  metadata. Both paths remove selected cache/search rows. Physical folder selection does
  not change which metadata is selected.
- Local inventory groups the recognised `.worktrees`, `.claude-worktrees`, `.claude/worktrees`
  and `.work-files/worktrees` layouts when an ancestor repository exists, including nested
  layouts with missing intermediate worktrees. Such groups enter the planner as selected,
  even without Git worktree rows. Outside these layouts, independently owned histories stay
  outside the project manifest; a verified group with a distinct owner and matching
  `parentProjectPath` is labelled kept. Remote ownership remains exact host/path.
- The other message sentences retain their scope: project/main folders and remote server
  files stay; selected linked folders lose all contents; "Other transcripts, schedules,
  memory and .work-files" excludes those contents. Kept schedules may reactivate and retained
  transcripts may restore titles on re-add.
- `test/dom-project-delete-history.test.js` checks visible prose outside JSON details against real
  planner previews for both metadata choices and selected/unselected folders, with grouped,
  independently owned and absent histories. Discovery ports and the IPC transport are fixtures;
  this is not an Electron or filesystem-removal test.

## Superseded previews (#1106)

- One pending preview per webContents/canonical host-project pair: replacement aborts
  service/planner budgets and captured CLI/PowerShell readers. No process-name kill or extra spawn
  path; aborted/stalled ports and late replies cannot mint tokens.
- Navigation, renderer exit, destruction, replacement and disposal revoke previews. Settlement
  deletes only its matching controller and empty sender map; other senders/projects/hosts and
  execution revalidations remain independent.
- Keep choice-dialog sequence and answer-match guards before accepting details or enabling Confirm.
  Execute only the accepted token; follow-up retains the operation-ID guard. Retry preview uses the
  existing secondary button class.

## Linked worktree folders (E)

- Optional worktrees: string[] contains exact absolute paths from main-owned Git inventory; absent
  means empty, duplicates and more than 128 selections refuse. Rows expose path, branch,
  main/project-directory identity and availability reason.
- Main checkout, selected project directory and ancestors are never removable and read no status,
  activity or hashes. Eligible rows report dirty/untracked status and sessions/jobs; failures stay
  explicit. Remote removal refuses. Use newline worktree list --porcelain and the shared
  Git-quoted-path parser. Inventory failures have a visible dialog reason.
- External assumption (UNVERIFIABLE): newline porcelain compatibility with Git 2.24; parser fixtures
  do not establish every installed Git/OS combination.
- Removable labels show ignored-entry count and at most five dirty entries plus remainder. Kept rows
  have no ignored-removal warning. Keep the explicit "Kept on disk:" project-folder notice beside
  selected-folder warnings.
- Discovery shares PROJECT_DELETE_PREVIEW_TIMEOUT_MS with metadata and writer scope. Selected
  inspections run first, reserving METADATA_FINISH_MARGIN_MS (500 ms); unselected reads get min(2000
  ms, half remaining budget). Selection never starts or extends a preview deadline.
- Git listing, activity, status traversal and hashing check deadline/signal. armDeadlineTimer
  re-arms early timers against now() without moving the absolute deadline (including shorter port
  caps); settlement clears timer/listener. Discovery/worktree abort expires even with a frozen clock
  as DISCOVERY_TIMEOUT; stop waits have no signal and retain STOP_TIMEOUT. An early timer re-arms
  instead of rejecting because timers run on libuv's monotonic millisecond clock, not `Date.now()`
  (each clock is floored separately and the wall clock can be slewed or stepped); the shared
  `project-delete-timer.js` rule covers discovery bounds, stop evidence waits and worktree reads.
- Discovery retains elapsed/bound attribution and disposes late handles. Exhausted rows say "not
  inspected", are not removable and start no later status reads; unchecked failures add no refusal.
  Selected inspection/overall preview failure points to the sidebar "Delete worktree" action.
- Missing cwd becomes a folder candidate only through absolute projectPath or local folder mapping.
  Otherwise report its reason once at dialog level: unlocated active tabs/PTYs, scheduled runs
  (inherently live), live/uncertain descriptors and running/unknown evidence block every selected
  folder; dormant history alone does not.
- Unattributed live/uncertain sessions and global background candidates block selected folders when
  unresolved or within their subtree; resolved outside cwd does not. Apply this at preview,
  preflight and final guard; parent metadata keeps its own background ownership checks.
- Use worktree-delete readStatus/removeWorktree: clean removal without force, dirty bytes
  hashed/rechecked. Locked/submodule rows require the dedicated dialog. Refuse directory links;
  remove a node_modules junction with nonrecursive rmdir before reopening. Never auto-unlink,
  traverse junctions, delete branches or call cleanupWorktree.
- Physical worktree selection does not itself select metadata. Members grouped under the repository
  enter its metadata manifest (Claude and Codex); independently owned linked histories remain
  outside it. Transcript files remain unless inside an explicitly removed directory.
- Each inspection group reads all CLI writers, indexed evidence, active tabs and schedules. Preview
  caches job files/list and path resolution, shared with parent runtime and partitioned by folder.
  Descriptor reads share that signal's process table and at most one bounded refresh;
  missing/stale/mismatched evidence stays unknown.
- Removal preflight and each final guard use independent process reads/signals, never preview/global
  Windows cache. Descendant cwd counts as activity; live/uncertain sessions and all background
  records, even done (#1090), refuse. No stop authority extends to linked-project sessions.
- Subtree launch holds drain admitted descendants and block new local launches; archive reservations
  cover parent and selected linked identities. External processes/filesystem writers are not locked.
- Only selected removable rows bind the token fingerprint. Worktree checkboxes start unchecked with
  no rememberKey. Changed selected fingerprints require reopening; hidden updated details cannot
  authorize new dirty bytes. Unselected dirty content does not invalidate consent.
- Unselected content stays. Selected directories lose all contents, including ignored files,
  schedules, memory and work-files inside them; category kept describes parent data, not contents of
  selected linked directories.
- Execution drains holds, revalidates and stops/verifies parent targets, preflights all selections,
  then removes sequentially with fresh status/activity. Confirm inspects only selected rows; process
  reads start after Git identifies eligible rows. Preflight/final/post-failure controllers abort in
  finally. First failure stops removal.
- After physical removal, reread writer scope and revalidate parent membership/death without
  consumed physical selections. Writer options/manifest remain metadata-only. Holds survive early
  IPC unknown replies until Git settles.
- Automatic following uses PROJECT_DELETE_FOLLOWUP_TIMEOUT_MS; selections add
  PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS + count * (2 *
  PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS + DIRECTORY_SCAN_MS +
  PROJECT_DELETE_WORKTREE_REMOVE_TIMEOUT_MS). Main/renderer share public/setting-defaults.js
  constants; this bounds following, not filesystem completion.
- Operation worktrees lists removed/failed/refused/remaining paths. Pre-Git refusal is nonpartial;
  inventory-wide refusal invents no path. Attempted disk effects followed by failure stay partial
  even with metadata notStarted. Notices offer fresh review, never replay; metadata ACK invalidates
  only metadata targets.
- Filesystem and SQLite are not atomic. Disk progress is process-local; recovered receipts set
  worktreeHistoryUnknown and a pre-writer crash leaves no disk receipt. Never replay removal or
  treat metadata receipts as disk success: require fresh Git/disk inspection and consent.
- Tests: test/project-delete-worktrees.test.js (controlled Git, activity, subtree gate, shared
  removal), test/project-delete-worktrees-real-git.test.js (installed Git),
  test/project-delete-main.test.js (writer composition). External writers can race the last scan.

## Slow execution and diagnostics (#1103G, #1103H)

- The service reply cap (replyTimeoutMs, default 15000 ms) can precede execution completion.
  EXECUTION_PENDING returns the same operation ID/effect lists; readState waits on existing work
  with the same cap and never resubmits deletion.
- Follow EXECUTION_PENDING from the first execute reply until PROJECT_DELETE_FOLLOWUP_TIMEOUT_MS
  plus selected-worktree allowance. The constant (325 s, `public/setting-defaults.js`) sums the
  service's execution budgets: three 20 s revalidations, two 10 s scope reads, the 60 s stop/verify
  batch, 60 s for completion, the receipt-recovery observation window (60 s without progress, each
  read capped at 10 s) and its 10 s fence, two 10 s notifications and one 10 s retained-file read,
  plus 15 s of margin; change it when any of those budgets changes. This conservative sum includes overlapping budgets and margin,
  not an ownership deadline. Any other code stops following; changed IDs refuse. Expiry/unavailable
  reads retain ID and Check deletion state with STATE_READ_UNAVAILABLE; terminal refusal unlocks,
  commit follows ACK handling.
- Receipt recovery explicitly reports RECEIPT_UNRESOLVED or READBACK_UNAVAILABLE, never inherited
  EXECUTION_PENDING; specific terminal/fence failures keep their codes. Log replies, eventual
  completion and recovery by operation/state/reason/elapsed time without paths. Failed
  fences/readbacks retain holds. Cancel creates no operation/receipt; tokens expire normally.
- Planner abort stops the captured CLI child PID/tree; pre-abort spawns nothing and settlement
  removes listeners. Expired process snapshots allow one shared bounded refresh per preview;
  missing/expired replacement evidence stays unknown. Resample schedules after job discovery so
  newly started runs are included.

## Renderer boundary (A4d)

- Sidebar Delete, Project Settings and public/archived-manager.js remove call
  confirmAndDeleteProjectFolder; Review deletion/Review remaining deletion re-enter it. Preload
  exposes previewProjectDelete/deleteProject/projectDeleteState/onProjectDeleteRecovery over
  preview-project-delete/delete-project/project-delete-state/project-delete-recovery.
  removeProjectLegacy (remove-project) has no UI caller.
- onProjectDeleteSchedulesChanged handles project-delete-schedules-changed: debounce Schedules
  reload, reload active Agent Files, leave hidden lists to read fresh on opening. Registry/settings
  deletion changes lists even with schedule files kept. The listener also covers commits outside
  ordinary applyProjectDeletion, including unavailable follow-up and historical recovery.
- Archived deletion never restores first. reuseInitialPreview reuses a matching first preview from
  remembered choices. onUnavailable displays the reason and disables Delete before opening a dialog;
  success focuses the filter, otherwise the enabled Delete, row summary or filter.
- The non-retryable grouped-worktree reason requires local worktreeGroupingPath inequality AND
  IDENTITY_UNAVAILABLE with error "Folder and path hints conflict." Other unavailable previews
  remain retryable by reopening the menu.
- Always send stopBackgroundJobs: false; offer/remember no job-stop consent. Live background plans
  disable Confirm and direct to Agents; unknown evidence must not promise stopping will unblock
  deletion. Off win32, local PTY stops disable Confirm even with a main token; backend
  STOP_UNSUPPORTED remains.
- A bounded capabilities preview precedes the dialog. Remember only accepted sessions (initial
  false) and available settings (initial true); disabled remembered choices uncheck without writing.
  Latest-response/answer matching gates full expandable details and Confirm; changed membership
  needs fresh consent.
- Host/canonical-path busy state survives skipped/partial/full renders, repaints immediately and
  enters sidebarRenderInputs. Sidebar/Settings share it; Archive/new/stop check synchronously.
  Project Settings Save checks matched folder host/path, including remote.
- Working-set/sidebar-width/Global Settings writes share _persistChain. Drain earlier writes, reject
  stale generations and defer submitted global patches while blocked; Cancel writes nothing.
  saveGlobalSettings returns true or 'deferred', rejects persistence errors. Deferred settings apply
  in-window with notice; a newly blocked Save refuses.
- Global Settings removes ['chrome'] explicitly; deferred removals replay against fresh global
  state, and later patches can set removed keys. Replay failure replaces the notice with Open
  Settings/review-and-save; successful replay adds no notice.
- NOT_READY globally disables deletion with the retryable recovery reason
  (`PROJECT_DELETION_RECOVERY_REASON`, `public/sidebar.js`). Only a successful
  next-open capability probe clears it; older previews cannot override newer NOT_READY. Only
  announced IDs create project unresolved state. Unknown offers Check deletion state; sealed partial
  offers fresh Review remaining deletion, never replay.
- Recovery payload is {operations:[{operationId,host,projectPath}]}; known views use registry-owned
  canonical identity, host null or remote alias. Only the current trusted document has authority;
  never fabricate identities for operations recovery did not admit.
- Accepted committed ACK prunes exact restore IDs, destroys tabs via destroySession, filters pending
  restores/saves, detaches stale Touched references and refreshes search/Agent Files/Work
  Files/schedules. Historical commits refresh projects without tearing down re-added sessions.
- Restore tombstones capture latest started loadProjects generation at ACK; only an accepted
  later-started load with the project present clears them. Main notifications check current epoch.
  Refresh failure after ACK offers reload and blocks Delete on stale views; transport errors never
  establish completion.
- Tests: test/dom-project-delete.test.js and test/dom-project-delete-schedules.test.js load shipped
  scripts/extracted app functions; native layout/focus, Electron IPC and process death require
  integration evidence. Two-row DOM tests check row identity, not button order, and verify both rows
  after failure or Cancel.

## Current state: internal main composition (A4c4)

- Compose inventory/planner/stop/service/IPC after background IPC initialization, supplying writer,
  active map, CLI/bg/remote ports, launch gate and synchronous notification sinks. Legacy
  remove-project, Archive and Stop retain their contracts.
- Runtime reads bounded job files plus the authoritative read-only CLI agents list, including
  uncached records. Unreadable/unowned/unlisted/linked or malformed entries refuse; never seed
  schedules, refresh index, reconcile roster or call getProjectsSnapshot. Resolve project root once
  per scan; missing job cwd (ENOENT) excludes it, other errors create candidates.
- runClaudeCommand receives maxOutputBytes = 8 MiB across stdout/stderr, counts each chunk once and
  kills only its reader on overflow; other callers default unlimited. Use supplied homeDir as cwd
  and close late file handles.
- PROJECT_DELETE_PREVIEW_TIMEOUT_MS supplies service/planner/inventory deadline, clipped by shorter
  timeout/port caps. Start claude agents --json --all, fresh process-table and scheduler reads after
  request validation, before indexing/snapshot; share CLI/table promises by AbortSignal. Preserve
  ownership→schedule→runtime ordering for registration/pinning. readConversation has a separate
  10000 ms post-stop budget, not a new preview budget.
- Each preview/revalidation has its own signal/table, bypassing global cache and other probes.
  Metadata discovery uses no Git; linked-worktree Git reads share the deadline. Cache
  roster/resolved paths per preview for folder checks; use named bounds for diagnostics. Production
  remote discovery remains non-exhaustive and refuses. Early CLI rejection is handled until the
  combined roster is consumed/validated.
- Outside deletion, reuse successful/failed tables for PROCESS_TABLE_TTL_MS or join in-flight reads.
  Deletion uses fresh isolated snapshots, never publishes globally, passes AbortSignal to execFile
  and clips PROCESS_TABLE_TIMEOUT_MS to remaining time. Reuse captured Windows start/ancestry
  evidence, not per-descriptor Get-Process.
- Missing/expired/mismatched captured identities stay unknown; a table predating descriptor creation
  cannot prove a mismatch dead. One expired-table refresh is shared; failed/expired replacement
  never proves absence. Descriptor absence proves no writer independently of table availability.
  Post-stop reads remain fresh.
- Service preview starts its budget before planner and spends only the remainder on writer scope.
  DISCOVERY_TIMEOUT carries port/elapsedMs/boundMs. Log total and at most three slowest named ports
  (max per port, outstanding included, planner wrappers excluded), without paths; overlapping
  durations are not additive. File/cwd timeout errors propagate; closes are bounded and late handles
  disposed.
- PROJECT_DELETE_DIALOG_TIMEOUT_MS = preview deadline + 1000 ms bounds click-time write-chain flush
  plus capabilities; later option previews get the same watchdog instead of the dialog's generic
  timer. Timeout names its port; Retry preview preserves choices. Pre-dialog failure unlocks;
  open-dialog failure retains the project lock until Cancel. Late replies cannot open stale dialogs.
- Capabilities, option changes and later dialogs each create a fresh service deadline. Busy is
  host/path-local; NOT_READY is global. Event-loop deadlines cannot guarantee responsiveness while
  main/renderer is blocked; aggregate readJobs duration alone cannot identify which preceding port
  consumed time.
- All background records remain blocked by #1090, even done; headless schedules block. Remote
  discovery lacks exhaustive production authority; a strict remote stop adapter supplies neither
  discovery nor whole-tree proof. Codex/unsupported terminal evidence refuses. Non-Windows PTY
  previews may mint tokens, but strict preflight returns STOP_UNSUPPORTED without effects.
- Pin PTY object/start/generation through exitDrain; check external CLI owners and reread
  stopEvidence/statusTreeExit before CLI liveness. Map removal never proves death. Async-local
  scopes isolate preview/operation pins; clear preview pins at completion, retain accepted pins
  through early replies and unresolved holds, clear on release. Unscoped liveness/conversation reads
  reject DISCOVERY_UNAVAILABLE.
- Start recovery before buildMenu/createWindow without awaiting. Scheduler/triggers wait for
  recovered-holds installation, bounded by HOLDS_TIMEOUT_MS; failure/timeout logs once and still
  starts automation once. Existing holds remain; retries install missed holds without restarting
  automation. Cache rebuild/updater/activate proceed; appQuitting/shutdownPromise checks, including
  after schedule seeding, prevent shutdown-time startup.
- Schedule IPC registration is recovery-independent but shutdown-guarded: run-schedule-now uses
  admission; create-schedule-session writes without it. Deletion's three callbacks wait for full
  recovery bounded by RECOVERY_TIMEOUT_MS (4096 * 30000 + 65 * 10000 + 32 * 80000); rejection/expiry
  leaves retryable NOT_READY while the window stays usable.
- Writer bootstrap retries recovery even during an older read. Outer timeout/disposal never releases
  unresolved service holds; recovery does not depend on later watchers. Attach authority at each new
  window's first did-finish-load, then registration owns same-URL rebinding/revocation. Shutdown
  removes listeners/registration and tokens, retaining unresolved ownership.
- Publish only committed receipt targets after fresh revision/current-epoch proof (expectedEpoch +
  2). Synchronous sinks deduplicate operation/epoch/revision in main-owned notificationState across
  service recreation and drop reopened epochs. App restart may repeat current-epoch receipts younger
  than 24 hours; consumers must refresh idempotently, with no durable exactly-once claim.
- Tests: test/project-delete-main.test.js uses real writer/SQLite fixtures, injected process/IPC
  ports and disposable paths; it does not prove native Windows death or Electron lifecycle behavior.

## Service contract (A4c3)

- createProjectDeleteService composes planner/inventory/stop/gate/writer; initialize before
  previews. Enumerate receipts including committed lost replies and read/fence, never replay
  completion. Failure leaves not ready; recover reconciles retained ownership, retries
  initialization and requires document rebind on bootstrap/replacement.
- Limits: 4096 receipt headers, 32 unresolved operations, 128 terminal views for 24 hours. Hold
  failure/live cap refuses before unowned registration. Unresolved identities/holds never expire,
  even on dispose; receipt timestamps stay authoritative. Historical stops/files are unknown. Sealed
  receipts need no holds/live slots; failed detail reads retry without fencing history. Multiple
  sealed epochs of one project cannot block one another, regardless of operation-ID ordering.
- Inject common now/schedule/cancel clocks. Tokens are randomBytes(32), single-use,
  boot/document-bound, expire at 300000 ms, max 32 globally. Recheck document after discovery/scope.
  Accept only five booleans plus preview-only worktrees; extra fields refuse. Register operation ID
  before first await; readState cannot fence admission/stopping, and foreign/reused tokens cannot
  duplicate effects.
- Synchronously reserve launch/archive exclusion, await readiness, revalidate fingerprint/epoch,
  then preflight/stop. Retain every non-none stop effect, including failed attempts. Post-stop
  compare membershipDigest; only proven-dead targets preserve disappeared tabs/jobs. Reread writer
  scope, inventory and independent death before completing once. Missing post-stop plan reports
  REVALIDATION_UNAVAILABLE.
- Unknown outcomes only read/fence and inspect retained files, never call completion twice. After
  the 60000 ms completion wait, observe absent/inProgress with 100→2000 ms scheduler backoff;
  nextUnit/lastRevision progress resets 60000 ms stall time, readRevision does not. Each transport
  read has 10000 ms. Transport loss/stall allows fencing; elapsed execution alone does not.
- Reads share reconciliation; holds survive unavailable reads/fences until known non-submission or
  terminal/noLateCommit proof and reservation readiness. Partial/unknown publishes no final refresh.
  whenIdle drains tasks, never discards unresolved ownership.
- Committed receipt invalidation goes once per service operation/revision to
  notifyProjects/notifySchedules (10000 ms bounds), arguments (invalidation, operationId, change);
  change contains operationId/expectedProjectEpoch/committedRevision and is session invalidation's
  second argument. Consumers, including late async callbacks, deduplicate and reject stale epochs;
  restarts may repeat.
- Notification/file failure adds warnings without erasing commit proof. Metadata outcomes derive
  from receipts; disk results are separate and purged receipts stay unknown. After terminal proof
  and bounded observations settle, return cloned cached views at recorded readRevision, not rescans;
  later eviction/file changes cannot erase an observed commit. Unavailable recovered details retry;
  ID-construction failure after consuming a token acquires no holds. Retained-file observation uses
  the service's 10000 ms bound.
- Liveness includes stable targetId, identity (PID/start/generation or remote boot/session) and
  distinct sessionKey. Jobs name exact sessionIds/conversation; aliases deduplicate by explicit
  job/target ID. Target sessionIds include only rows naming that live target; conversations include
  stopped continuations. Schedules require claim correlation. #1090 keeps user-facing background
  deletion disabled pending atomic incarnation control or explicit JB acceptance.
- readTarget must retain activeSessions entries and captured PTY through actual exit/exitDrain.
  Windows stopPtyWithEvidence pins object/PID/generation and retains its job through
  termination/empty-membership observation; unsupported platforms refuse before closing. Background
  init exposes checkStop/runStop beside unsubscribe/handoff, with exact conversation parts, all
  worker liveness, continuations and post-read.
- Strict remote stop pins Linux pidfd plus boot/start/session identity before each signal and
  independently reads death over SSH. scope:'process' proves neither descendants nor successors.
  createProjectDeleteStop exposes preflight/stop/verify; getScheduleRunSnapshot names blocking
  headless runs, with no scheduler stop enabled. See [session-state.md](session-state.md),
  [bg-agents.md](bg-agents.md) and the Windows helper in [ipc-bridge.md](ipc-bridge.md) for seam
  contracts.
- Tests: test/project-delete-ipc.test.js invokes registered callbacks with real
  planner/inventory/stop/service/facade/worker/SQLite and injected process/transport edges; its
  Node 20 real-store cases keep the supported fixture guard.
  keepArchived excludes skipped retirements from rendered unarchived results; do not duplicate that
  correction.

### A4c2b stop adapter contract

- preflight({project,targets,conversations,stopBackgroundJobs}) copies consent/bindings and returns
  a private instance-bound one-use handle. Blank/non-string projectPath rejects STOP_INPUT before
  reads/effects. Conversations name every continuation sessionId; target fields are
  id/kind/conversationId/sessionIds/identity and optional sessionKey/jobId/scheduleId/claimId.
  Kinds: pty/job/remote; positive PID/procStart, PTY generation, remote alias/sessionId/bootId are
  required.
- readTarget authoritatively supplies identity/ownership, supported capability, session/descriptor
  and attachments. Cached descriptors alone never establish support. Detect replacement
  workers/generations/incarnations even without tabs. Post-proof surviving attachments must be
  pinned; detached ones may disappear, but replacement object/PTY/PID/start/generation refuses.
  Absent job/remote bindings may coexist with pinned attachments. supported:true requires tracked
  Windows-job or strict remote-host evidence; absent-binding activeSessions checks apply only to
  non-attachment keys.
- readConversation returns {known:true,complete:true,owners:[{id,identity,treeState:'live'|'dead'}]}
  with exhaustive independent process/tree evidence, including bg/schedule/non-PTY continuations.
  Dead owners stay represented; absence is not death. Successors/new owners/unknown
  trees/incarnation changes refuse. activeSessions is authoritative; detach closes precisely the
  captured attachment only after independent death. Ports are getScheduleRunSnapshot,
  bg.checkStop/runStop, remote and optional stopPtyWithEvidence (defaulting to the shipped PTY
  function); owner IDs correlate to target IDs.
- Inject the same now/schedule/cancel into stop/bg/remote compositions; native helpers keep real
  deadlines. preflight starts the absolute 60000 ms batch; each target gets at most 15000 ms
  including reads, stop, death checks and drains. Clear timers in finally; expired effects remain
  unknown, never retroactively cancelled/replayed. Remote TERM/KILL split needs more than 12000 ms
  at seam entry; preceding reads may make KILL unreachable. Never grant a fresh transport window
  beyond the target cap.
- #1090 pitfall: strict conversationCheck returns no observed worker PID/start, and runVerb('stop',
  id) is job-ID-only. Respawn between last read and verb may signal a replacement; post-check cannot
  undo it. Adapter-only identity fields cannot close this race; the daemon needs atomic
  expected-incarnation control.
- Preflight all bindings/capabilities/consent/job ownership/conversations/schedules before any stop;
  unsupported local platforms refuse. Headless runs are named blockers. Future job-backed schedules
  must match scheduleName/claimId/jobId/sessionId and fresh consent; never invent daemon IDs.
  Recheck schedules before each effect and final verification.
- Stop sequentially; first failure skips all later targets. Every target appears once in
  stopped/failed/skipped with scope:'target', id, kind and effect: none = port not called; attempted
  = called without accepted matching death proof; proven-dead = matching ended:true. Batch refusals
  have scope:'batch', no kind and separate accounting; their none does not erase earlier effects.
  Batch IDs use the named headless session where available, otherwise 'batch'.
- proven-dead survives later STOP_IDENTITY/CONVERSATION_CHANGED/DETACH_FAILED/EXIT_DRAIN_UNKNOWN;
  failed attempted/proven targets have unknown:true. Consumers filter by scope. Recheck
  pins/membership/death around awaits; missing rows require positive proof, retained bindings and
  full independent conversation evidence. Stop jobs before detach, prove remote tree/conversation
  death before closing SSH, await exitDrain.
- Kill ACK, exited, job done, detach, descriptor absence and gate readiness never suffice.
  verify(handle) repeats identity/schedule/conversation proof within the original deadline after
  success; it does not replace service membership re-inventory/writer fencing and has no writer
  port. A refused PTY stop can accept late statusTreeExit only with matching
  object/PID/start/generation, independent conversation proof and exitDrain; replacement generations
  refuse.
- Tests: test/project-delete-stop.test.js composes shipped modules with fake process/bg/SSH ports;
  test/project-delete-ipc.test.js covers service integration. Inaccessible unknown transcript cwd
  refuses only its selected subtree: on EACCES/EPERM, resolve nearest readable ancestor past
  denied/missing parents (8.3/junction/symlink aliases), retain foreign exclusion, continue later
  files, propagate budget errors.
- createProjectDeleteInventory supplies six read-only planner ports from explicit
  writer/projectsDir/dataDir/active map/scheduler/job/liveness authorities. Never populate caches,
  seed registration, claim minutes or refresh projects. Missing authority refuses. Union
  saved/active tabs using durable remote ownership; uncertain fresh restores refuse. Ordered
  snapshot pages cover sessions (archived/links), folders, metadata/provenance, settings and fences
  with consistent final revision; recovery separately includes committed receipt headers. Reads do
  not mutate revision. SQL pages bound row count/projected bytes before fetching payloads.
- Inventory caps: maxItems 20000/50000 hard; maxBytes 32/64 MiB; transcript heads 16 KiB;
  maxFileBytes 8/16 MiB; port/whole deadline PROJECT_DELETE_PREVIEW_TIMEOUT_MS. Use async
  directory/file IO and observation-local realpaths. Attributable
  missing/unindexed/unmapped/linked/mixed/unreadable evidence refuses; unrelated orphan metadata
  does not. Empty registered settings need durable ownership only when erasing settings.
- Remote ownership/schedules require exhaustive bounded ports preserving host/POSIX identity; cached
  absence never proves completeness. Keep disabled/malformed schedules and matching schedule-state
  claims/schedule-runs results without pruning/claiming. inspectRetainedFiles returns bounded
  path/size/mtime evidence, no unlink authority. Preserve source/transcript/schedule files; project
  PTYs to cloneable identities and dispose late open/opendir handles. Transcript IDs must match the
  indexed identity or its parent/bridge binding.
- After committed completion/fence, auxiliary hasHistory failure conservatively retains the
  pending-history guard without losing result/settings ACK/producer fencing; transaction failures
  still reject.

### Review corrections (A4c1fix)

- Read only the 16 KiB transcript prefix and parse complete records. Claude main UUID filename plus
  noncontradicting prefix or raw sessionId UUID proves identity; subagents use matching parent/agent
  layout plus bounded raw agentId. Contradictions refuse. Charge actual bytes, retain full stat
  size/mtime.
- When complete records lack cwd, raw cwd takes precedence; only no cwd key permits indexed
  projectPath fallback with exact resolved encodeProjectPath. Incomplete/non-string cwd forbids
  fallback; noninjective encoding cannot override recorded cwd. Main ownership stays strict;
  indexed-parent-folder subagents follow parent ownership or matching descendant cwd. Worktree
  attribution uses bounded realpath registration plus lexical grouping, never synchronous filesystem
  resolver; grouped cache members are selected as above.
- Schedules/retained evidence require complete bounded reads. Match orphan
  session_meta/session_meta_fields IDs to owned transcript paths (including subagents); attributable
  orphans refuse without durable authority, unrelated ones stay out. Missing durable-linked indexed
  parts refuse. Unmapped rows need selected-folder evidence; foreign heads inside selected folders
  refuse, known foreign folders/outside heads are skipped. Per-file cwd failures remain candidates
  and scanning continues; budget/deadline errors propagate. Unindexed attribution uses bounded first
  cwd or selected folder mapping/exact encodeProjectPath.
- On SNAPSHOT_STALE restart every section/page, snapshotAttempts default 3/hard 5, retaining
  original clock/deadline and charged discarded pages. Oversized first settings row retries the same
  cursor at limit=1, doubling 1 MiB page bound up to min(remaining bytes, 8 MiB store cap).
  Conservative JSON sizing is six times raw strings plus overhead; failed sizing fetches no payload.
  Other errors do not retry. Settings parse JSON or retain raw string like getSetting.

## Persisted progress substrate (#474 A4b1)

- project-delete-progress.js exposes admit/stage/apply/readScope/read/fence/recover/purge.
  operationId binds canonical [alias,path] hash, epoch and UUID; eviction cannot renew it. Manifest
  binds ID/project/epoch/integer revision/membership digests/five booleans/ordered {category,target}
  units and freezes its hash. Full ownership validation belongs to metadata engine; effects must be
  synchronous database work, never arbitrary async callbacks. Schema/hooks/budgets/routing:
  [session-index-writer.md](session-index-writer.md#dormant-project-deletion-substrate-474-a4b1).
- readProjectDeletionScope returns {writerRevision,projectEpoch,writerMembershipDigest,scope};
  digest includes all raw ownership/folder mappings plus selected metadata/provenance/settings-key
  names. Malformed paths cannot match but remain digested. Unrelated durable changes may refuse;
  this proves neither complete runtime membership nor settings ownership. getProjectDeletionState
  reports completed/kept/failed/pending and total/staged/unstaged counts; unstaged targets remain
  unknown. Fresh observations/readRevision differ from recorded effects/lastRevision. Observations
  expose projectHidden/settingsPresent/metadata with readRevision.
- Committed prefixes remain inProgress until sealed; fence/restart seals partial without rollback.
  fenceProjectDeletion closes only its owner, or creates sealed notStarted at the unchanged encoded
  epoch; absence alone is not proof. Advanced/expired receipts stay unknown with noLateCommit.
  Unsealed owners reject second admission as DELETION_BUSY without writes; foreign absent fences
  return project-owned-by-another-operation/ownerOperationId, preserving epoch/revision/owner.
- Persist epoch high-water marks through purge/re-add; old IDs/units cannot commit and blocked gates
  archive workflows. Retention does at most one maintenance transaction/call and 16 unit deletions;
  first turn marks purging unavailable, retaining seal/noLateCommit throughout. Drain an existing
  purge before another receipt; large receipts may temporarily exceed 128 terminal headers.
- Unrelated commits make apply throw WRITER_STALE; completeProjectDeletion calls failOperation to
  seal the prefix partial and clear its owner. A fresh validated cleanup may then proceed; only an
  unsealed owner (including failed sealing) remains DELETION_BUSY until fence/recover. Renderer
  offers fresh Review remaining deletion.

## Read-only planner

- createProjectDeletePlanner(deps) in src/main/projects/project-delete-plan.js performs no
  writes/stops/admission. preview({projectPath,folderKey?,options,worktrees?}) returns
  {ok:true,plan} or {ok:false,code,error}. Require
  sessions/settings/schedules/transcripts/stopBackgroundJobs booleans, reject unknown fields and
  schedules/transcripts:true. ok means inventory assembled, never permission: any refusal makes the
  plan unconfirmable.
- revalidate(plan) returns {same,plan}, or {same:false,plan:null} when unavailable. Resolve bound
  host/path against a fresh known snapshot, including remote projects without groups; never fall
  back to local. Revision alone cannot change fingerprint; refusals force same:false.

## Injected read ports

- All ports are asynchronous/read-only: never call getProjectsSnapshot, groupDiskIds, writer
  refresh/backfill/reconciliation or retirement/apply-and-persist during preview. Existing schedule
  listing silently skips unreadable matches and is insufficient. Planner imports neither Electron
  nor SQLite and has no write/stop/token/hold/persistence dependencies.
- Pass {signal,limit,deadline} to every port and snapshot to ownership. Bound IO/record bytes before
  allocation; use workers or bounded async IO/hashing, never synchronous recursive scans on main.
  maxItems defaults 20000, hard cap 50000; timeoutMs is capped at PROJECT_DELETE_PREVIEW_TIMEOUT_MS.
  Timed-out ports cannot advance; abort cannot make side effects safe.
- waitForIndex waits for normal indexing already underway, never starts refresh/persistence;
  unavailable/unfinished scans fail closed within the deadline.
- readSnapshot returns {revision,complete,initialScanComplete,declaredHosts,projects}: nonempty
  opaque revision, alias strings, projects {alias,projectPath,folderKeys,cacheFolderKeys?}. Include
  hidden/archived/registered and known runtime identities, not just visible rows; verified
  folderKeys are lookup mappings, cacheFolderKeys require rediscovery, empty registrations may have
  none.
- discoverOwnership returns {complete,groups,members,candidates}, including archived/backing groups,
  continuations/subagents, unindexed filesystem candidates and independently known children.
  complete:true means exhaustive. discoverSchedules returns {complete,schedules,candidates},
  retaining exact disabled/invalid/unreadable/disappeared/linked matches; failed directory reads
  cannot silently disappear.
- readRuntimeState returns {complete,tabs,jobs,candidates}: active/dormant/saved/pending restores,
  transcriptless terminals, no-tab daemon jobs, scheduler claims/runs, remote/external evidence.
  Correlate identity; no tab never means dead. readRevision is writer-ordered and must equal
  snapshot revision. All arrays (even empty/candidates) are explicit; rejected ports use
  DISCOVERY_UNAVAILABLE unless coded. Incomplete/stale/over-budget/timeout cannot yield a plan.
- Clone inputs before validation and results before sorting/augmentation. Uncloneable
  functions/Symbol options return INVALID_REQUEST, never native DOMException codes. Memoize each
  resolved local path per call. Yield with setImmediate after 32 rows or 8 ms, checking deadlines
  before each row/after yield; a synchronous filesystem call cannot be interrupted. Precompute sort
  keys and compare code units.

## Ownership and evidence records

- Every scoped row explicitly carries alias:null|string and absolute projectPath. Local identity
  uses normalize-project-path and Windows case folding; remote uses case-preserving POSIX without
  local realpath. folderKey is a hint: known mapping, parsed alias and requested path must agree.
  Without it select only known local identity; undeclared/conflicting/missing remote mappings
  refuse.
- Groups require folderKey, runtime:'claude'|'codex', verified:true, optional independently verified
  parentProjectPath. Recognize
  .worktrees/.claude-worktrees/`.claude/worktrees`/.work-files/worktrees and nested layouts. Grouped
  repository members are selected; independently owned verified children are kept; prefix
  siblings/other hosts are excluded. Duplicate/unverified/host-conflicting groups refuse.
- Members carry
  id/conversationId/partId/subagentId:null|string/folderKey/cwd/runtime/verified/indexed/present/liveness,
  retaining exact transcript/session/parent IDs, archive state, sessionFile and file/ownership
  evidence. Match backing runtime, grouped cwd/project and host.
  Missing/unindexed/linked/unsupported members refuse. Raw members/tabs/jobs claiming selected
  folders but wrong host/path yield MEMBER_OWNERSHIP, never silent omission.
- Tabs/jobs have unique id, runtime (terminal allowed for tabs), verified/liveness and
  name/conversationId/jobId/scheduleId/background/restore details. Evidence is
  {state:'stopped'|'running'|'unknown',source,targetId?,...identityEvidence}; source
  pty/descriptor/remote/job/external. Include PID/start/generation/remote proof so replacement
  changes fingerprint. Bare kill requests are not stopped evidence; unsupported Codex evidence stays
  unknown. Running external processes refuse.
- List controlled live targets with exact evidence but do not stop them. Background jobs and running
  members/tabs with background:true/jobId/scheduleId need fresh stopBackgroundJobs consent or are
  named/excluded/refused. Duplicate member/tab/job IDs yield MEMBER_OWNERSHIP.
- Schedules have unique id/path, verified/readable/enabled, optional linked/problems, run identities
  and file/ownership evidence. Unreadable/unverified schedules refuse even when kept; invalid ones
  remain inspectable with warnings. Every candidate carries path/id/reason and explicit refusal;
  unknown ownership must not become silent omission.

## Plan and downstream obligations

- DeletePlan returns
  project/groups/members/tabs/jobs/stops/schedules/worktrees/categories/counts/warnings/refusals/membershipDigest/fingerprint/revision,
  with full detail beyond ten entries. ProjectIdentity is {key,entry,alias,projectPath}; key is
  canonical host/path, entry is existing local/alias-qualified display spelling.
- membershipDigest binds canonical project alias/path and group/member/tab/job/schedule identities:
  alias/projectPath; optional
  id/folderKey/runtime/conversationId/partId/subagentId/parentSessionId/sessionId/jobId/scheduleId/sessionFile/path/effect/kind;
  canonical cwd/parentProjectPath. Preserve null paths. Exclude display entry, revision, names,
  flags, liveness/stops and nested volatile size/mtime evidence.
- Malformed row paths produce GROUP_OWNERSHIP or MEMBER_OWNERSHIP while retaining an inspectable
  plan, not project-wide IDENTITY_UNAVAILABLE. Conversation members still require matching cwd;
  nullable dormant-tab cwd is not conversation ownership evidence.
- Fingerprint includes membershipDigest, full raw scoped records/liveness/file evidence, selected
  worktrees, five options, exact stops, categories and warning/refusal state (excluding
  WORKTREE_UNAVAILABLE warnings). Canonicalize inventory/object-key order; sort identity projections
  independently of volatile fields. Revision fences writes but belongs to neither hash; stopping
  changes fingerprint, not membership.
- Shared path-only settings across known hosts (separator/trailing normalization) are unavailable
  and erasure refuses. Deterministic canonical-row ordering selects display entry, and every
  selected spelling participates. sessions means discard versus archive; settings means delete
  versus keep. Preserve physical files, memory, .work-files, project folder and branches except
  selected linked directories; remote server files stay. Retained transcripts can restore titles;
  schedules can reactivate on re-add.
- Service revalidates under project admission after acceptance, rejects changed/refused plans,
  verifies exits/writer outcomes and never widens consent. Planner does not lock external writers or
  prevent filesystem/process races; service owns final correlation, admission snapshots and
  recovery.

## Archive workflow exclusion (A4b2)

- One WeakMap gate per writer client is shared across withCache facades.
  Archive/Undo/offer/retirement/clear/dismiss/hide/reopen atomically register complete sorted
  host/path keys; ordinary workflows share keys, deletion reservations reject new ones with
  WORKFLOW_BUSY and wait for every admitted lease. Completion still checks begin record; leases
  cover refresh/effects/requests/async callbacks/claims/schedule rewrites/ACKs.
- Retirement includes a worktree parent only if its archive record can retire; retained children
  without that record do not inherit parent reservations. Archive-only identity accepts legacy
  host-qualified Windows drives/separators as rooted host paths; deletion remains strict. List reads
  skip invalid archive identities (including relative remote cwd) but preserve projects in computed
  lists; mutations stay strict.
- reserveProjectDeletion(projects) returns {ready,release} synchronously, including parent/selected
  linked paths. Wait for admitted workflows; retain reservation until ACK or terminal/noLateCommit
  readback. release is idempotent after readiness and refuses early. Mutation workflows read fresh
  archive epoch proofs; list reads tolerate blocked identities, and only retirements undergo
  mutation guards.
- When hasFences is false, lists skip epoch IPC but epoch-zero retirement guards still reject
  subsequently created fences; with fences, fetch fresh proofs including blocked identities.
  Begin/completion/retirement/Undo/clear/dismiss/hide reject pending/deleted identities and proofs
  omitting affected identities, even epoch zero. Only fresh explicit add/unhide advances epoch and
  clears blocked, never receipts/scope; unfinished owners refuse. Old proofs cannot survive re-add.
  Legacy unfenced epoch-zero calls keep their results.
- Private workflow IDs tag requests including cache effects. Unknown/timeout seals lease, suppresses
  unstarted callbacks and removes unsent client requests before worker cancellation barrier. Worker
  seals at service boundary, drops queued/deferred commands and guards dispatch/transaction
  admission; ACK follows last transaction. Keep committed prefixes and publish current settings on
  their error ACKs.
- Failed/unreachable barriers retain leases until confirmed termination of the worker owning
  requests; termination failure never releases. Never replay posted commands after restart;
  replacement ACK requires awaited old termination. Retire client seals only after facade/all
  requests retire, then ordered worker retirement; failed active requests/circuit-stop queues clean
  seals and termination bookkeeping.
- Receipt maintenance uses a separate bounded transaction without advancing _writer_revision,
  preserving next chunk revision and durable epochs. Tests: test/project-delete-offer-race.test.js
  loads facade and unwrapped worker with real conversation-store fixture/Node 20 guard for
  schedule/claim bytes, shared gates, callbacks, epoch ABA and cancellation.

## A4b3 metadata engine

- Use project-delete-identity.js canonical paths/stable serialization/membership helpers.
  project-delete-writer.js exports
  readDurableScope/validateDeletionManifest/buildDeletionUnits/applyDeletionUnit/buildFinalizationUnits,
  driven by completeProjectDeletion. Validate bound ID, integer revision, epoch, durable digest,
  five booleans, identical inventory/group/member copies and recomputed membership; reject
  foreign/duplicate/missing/unproven targets. Session IDs lack host columns; conflicting durable
  links deny ID-wide authority.
- Index durable owners once by session/folder and groups/folder metadata before validating members;
  cache row owner keys and one normalization memo for binding/scope/hash. Scope memoizes raw
  host/path including failed nonmatches; no memo spans calls/transactions. Avoid
  per-member/full-inventory scans. Metadata-only history needs owned
  parent/merged/continuation/bridge links without foreign references; unowned orphans stay outside.
  Linked metadata/provenance enters scope digest.
- Settings erasure independently requires durable row/folder evidence; path keys alone cannot
  authorize it. Shared hosts, missing ownership or ambiguous spellings refuse before effects. Remote
  POSIX keys preserve case on Windows; local folding cannot erase another spelling. Runtime-only
  ownership still needs service validation under admission.
- Session units archive exact IDs retaining name/star provenance or erase both metadata tables, then
  remove only their cache/metrics/session FTS-map-content/staging/continuationChoice. Delete only
  exclusively owned folder markers, never folder-wide cache/search; memory/work-file search and #380
  request journal remain. Effect, ledger and one writer revision commit/rollback synchronously
  together.
- Finalization is a separate atomic logical group: merge fresh global visibility/working set,
  preserve unscoped legacy marks, subtract selected canonical archive/offer keys and selected local
  stored schedule registration. Remote never removes local registration; absent registries are not
  seeded. Prune only manifest-proven member/tab IDs with string projectPath matching grouped
  admitted ownership, including transcriptless dormant tabs; admitted restore targets supply owner,
  not saved host hints.
- External identity assumption (UNVERIFIABLE): session IDs are globally unique across local/remote
  hosts. openWorkingSet persists no remoteAlias; restore pruning relies on admitted IDs/path and
  owner.
- Backend invalidation does not clear mainTouchedCache/renderer maps/pending saves; renderer
  _persistChain owns global-save serialization. Finalization supplies neither cancellation nor
  admission; completion rechecks revision/epoch/ownership each chunk/final group and fences new
  producers. Lists exclude reserved identities from leases/proofs/retirement; unrelated projects
  continue. Retirement drops currently blocked entries, but stale supplied epochs refuse; readonly
  hasFences failure falls back to writer proofs. New archive/Undo/offer still refuse reservations.
- Tests: test/project-delete-writer.test.js covers settings/session matrix, exact parts/subagents,
  linked history/orphans, shared keys, rollback, staging and reindexing retained disposable
  transcripts via production cache/effects after reopen. Real-store tests use
  test/fixtures/conversation-store.cjs and skip unsupported Node 20 stores.

## Complete command and recovery integration (A4b4)

- writer.completeProjectDeletion(manifest) is service-only, backend/internal and filesystem-free.
  Facade reserves synchronously across withCache, waits for workflows and forwards once; fencing
  waits reservation readiness. Unresolved operations pin even externally owned holds; competing
  operation IDs refuse before sharing. Timeout/unavailable/failed sealing or absent/inProgress reads
  never release. Fresh committed readback supplies exact invalidations; exceptions/late ACK alone do
  not.
- Worker validates/admit epoch/header, stages frozen units in batches up to 16, applies
  session/folder/optional settings, then atomically commits hide/archive-offer subtraction/local
  registration/working-set pruning/sealed receipt. Tiny manifests (at most 2 units and 16000 bytes)
  may commit admission/effects together; larger operations expose prefixes, not cross-chunk
  atomicity.
- Each chunk rechecks exact previous revision, unsealed owned epoch and current row/link/folder
  ownership transactionally. Conflict/effect failure seals partial; failed sealing stays unresolved.
  Distinguish failed/pending units. Bootstrap seals unfinished operations before ready and never
  resumes. manifestHash binds request and ordered units; identical duplicates read recorded state
  even mid-staging, changed inputs refuse. Evicted receipts remain unknown; old epoch IDs cannot
  re-enter. Readback separates committed/observation revision and finds metadata by receipt IDs
  after cache deletion. Bootstrap returns sealed operation identities to recovery.
- Without operations/blocked fences, producer fencing is one indexed existence check and empty
  binding: unblocked reopen alone does not enable scans, realpaths or ownership-index maintenance.
  Before completion/fence admission, bind queued messages so staged search cannot cross epochs. With
  history, bind cache/FTS/metadata targets on receipt; lazily build a connection-local indexed
  reverse-link table and maintain exact row/link changes with temporary triggers.
- Rebuild ownership index after revision changes if forced binding never starts deletion, or history
  disappears and protection returns. Nested folder session units retain folder and session bindings.
  Query only target IDs/folders/units, never materialize all ownership/headers; lazily prepare/cache
  ownerRows after its temp table exists. Proven session owners/supplied paths skip sibling rows;
  folder commands/unproven sessions retain full folder fallback and ambiguity checks, plus
  metadata/history.
- Bindings survive requeue and are checked before every effect, including staged FTS. Ownership
  derives from supplied paths, durable rows/links/folders and unit history; multiple owners bind
  together unless a candidate has deletion history/blocked fence. Ambiguity refuses only its target;
  malformed supplied path proves none, unrelated batch targets continue and final error ACK
  publishes committed settings. Initially unowned targets cannot adopt later evidence.
- Old producers cannot publish after admission; new selected producers stay blocked after commit
  until fresh re-add. Sealed partial allows newly bound reindexing/new validated cleanup; old
  deletion IDs stay sealed. After detailed purge, unowned producers conservatively refuse while
  history/blocked fence remains, proven unrelated owners work. Renderer serializes whole-global
  saves.
- SQLITE_BUSY-prefixed stage/apply errors use the worker transaction retry delays (20/50/100 ms),
  never seal partial solely for retryable locks. Other errors retain sealing. Progress reserves
  ledger/revision overhead, but indivisible oversized global/archive/registry settings and final
  atomic group may exceed row/byte/time targets; do not claim strictly bounded transactions or use
  execution wall-clock assertions.
- Held/blocked retirements remain absent from persistence and rendered unarchived output even when
  unrelated retirement exhausts stale retries; unrelated successes continue. #380 journal/revision
  contracts remain unchanged. Real-store witnesses load the full unwrapped worker with VM
  filename/SQLite fixture and inspect intermediate commits via another readonly connection; native
  worker suites belong in CI.

## Evidence boundary

Tests establish their stated adapter boundaries; native OS, CLI and UI behavior needs separate integration evidence.

### Bounded member liveness (#1103E)

- Verify transcript identity before present-member liveness. Resolve/deduplicate saved/active tabs
  first, retaining active duplicates; each stage reads at most four records concurrently. Runtime
  pins identity before awaits with distinct per-ID scope entries; all reads share deadline/signal.
  Fatal failure stops queued admission, late native replies cannot publish success. Member failures
  become candidates; deadline/limit/stale propagate; tab failures fail runtime.
  test/project-delete-inventory.test.js checks batching and never-settling reads with controlled
  clocks, not host latency. Never-settling batches expire with readLiveness attribution without
  starting queued batches.

### Dormant Windows sessions (#1103B)

- Transcript-only liveness uses cli-session-state.readStatusEvidence. Known descriptor absence
  (including missing sessions directory) does not depend on Windows global table health/age; dormant
  evidence stays stopped. New unverified live descriptors change fingerprint and cause
  PREVIEW_CHANGED before effects; canonical/post-stop checks remain.
  test/project-delete-main.test.js preserves TMP spelling and covers cold/expired cache plus Windows
  long/8.3 paths.
- test/project-delete-plan.test.js uses plain require and in-memory read ports for
  preview/revalidation, host isolation, fences, candidates, full details, schedules/jobs, limits and
  zero effects. It proves no SQLite/native PTY/remote/IPC/UI/filesystem adapter behavior. Real-store
  suites must use the Node-20-compatible conversation-store fixture; native integration remains
  separate.
