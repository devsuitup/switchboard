---
verified: d56a4ae3 2026-11-29
covers:
  - "claude-binary.js"
  - "delete-session-guard.js"
  - "public/resume-guard.js"
  - "bridge-session-id.js"
  - "project-root.js"
  - "public/agents-view.js"
  - "public/app.js"
  - "sidebar-bg-sessions.js"
  - "src/main/bg-agents/bg-agents-ipc.js"
  - "src/main/bg-agents/bg-agents-roster.js"
  - "src/main/bg-agents/bg-agents.js"
  - "src/main/bg-agents/bg-handoff.js"
  - "src/main/bg-agents/bg-worker-liveness.js"
  - "src/main/app/session-exit.js"
  - "src/main/terminals/tab-input-lock.js"
---

# Context: bg-agents

Current behavior and invariants. UNVERIFIABLE marks an external CLI assumption requiring live qualification.

## Purpose

- The Agents view lists daemon --bg jobs and external interactive sessions, with Attach, Stop, Respawn, Delete,
  Transcript and dispatch through the CLI. User guide: docs/background-agents.md.
- Ownership is tri-state: mergeRoster treats only true as own and false as external; all other filter results,
  including undefined, become null. Only false creates or promotes an External interactive row.
- The ownership filter retains a previous classification only for the same session/start identity; unknown ownership
  omits new interactive rows. Roster visibility includes PTY/main-process descendants; resume/delete use narrower
  ownership. See cli-session-state.md, "Own descendants outside Linux". Use ownProcessFilter for the roster
  visibility boundary.

## Scheduled background jobs

- Scheduled background jobs use the ordinary roster/attach path; history follows the `state.json` UUID, whose first
  eight hex digits identify the job. The synthetic schedule lifetime is kind bg, so its row attaches instead of
  starting a second writer.
- **UNVERIFIABLE:** CLI assumptions requiring live qualification: working need not mean an active turn; a done
  worker can remain alive; stopping done can leave terminal timestamps unchanged, while unfinished work can become
  stopped. State writes can use rename; redirected dispatch output may or may not contain ANSI.
- **UNVERIFIABLE:** Flagless background resume can reuse a stopped job's UUID/options; options can create a copy.
  Completion must use terminal evidence newer than launch because stale done can persist. Behavior after rm is
  unverified. See schedule-runner.md for identity transfer and cleanup.
- Dispatch and saved restore use projectOperationGate; restore uses the saved projectPath and exempts attachOnly.
  See project-operation-gate.md.

## Data flow

- Inputs are jobs/<id>/state.json directory watches, cli-session-state descriptor notifications and claude agents
  --json --all. scheduleRebuild coalesces at FLUSH_MS; rebuild calls mergeRoster.
- Candidates are the union of valid CLI background IDs, cached jobs and live bg descriptors with valid explicit job
  IDs. Successful [] means omission, not deletion. listed records exact inclusion; pushes carry {roster,
  daemonReachable, cliAvailable, cliEntryCount}.
- Readable cached lifecycle wins, except non-hosted running uses the CLI state. Identity conflicts discard
  mismatched cached/descriptor contributions; hosting considers all descriptors independently of the descriptor
  retained for activity.
- The file supplies normalized taskEvidence, detail, tokens, fan, children, result and launch flags; matching live
  bg descriptors also supply background status/waitingFor, never cached CLI background status.
  The descriptor supplies pid with precedence over the CLI list and fills missing sessionId, name, cwd, agent and startedAt.
- Unreadable rewrites retain cached lifecycle/identity but invalidate taskEvidence. CLI failure gives a
  file/descriptor roster with daemonReachable false. jobs/ and kind bg are undocumented external formats; canary
  pointers remain in Tests.
- Watchers start at application startup; get-bg-agents idempotently starts and reconciles too. Projects
  notifications compare job state/name/nameSource/sessionId/transcriptPath, not token/detail/tempo/fan changes.
- Automatic rebuilds require an onChange subscriber; main installs its task-record subscriber before start, and
  get-bg-agents adds/replaces the renderer push subscription. Explicit reconcile rebuilds independently.
- Closing Agents stops its visible poll but retains the push; closing the window unsubscribes that renderer only.
  Watchers/projects listeners survive macOS close/activate; app quit stops the service and clears listeners.
- reconcile invokes the CLI runner before checking started/generation; if stopped or replaced it returns the current
  snapshot without applying the result. Shipped get-bg-agents calls start first; never rely on reconcile as a
  pre-start no-spawn guard.
- stop increments generation, clears watchers, timers, listeners, caches and queues; in-flight reconciliation/root
  resolution cannot repopulate stopped state. init calls stop before replacing dependencies.
- initAgentsView subscribes and fetches at bootstrap even with Agents closed. A newer push/request invalidates older
  pending responses. Visible refreshes use AGENTS_RECONCILE_MS; opens and completed verbs/dispatch also reconcile.
- MAX_JOBS caps watched directories in sorted ID order, not the CLI/cache/descriptor union. A jobs-directory watcher
  error only logs; new directories then wait for reconcile.
- startApplication calls bgAgents.start after createWindow; IPC get-bg-agents also calls start before reconcile.
  Keep that ordering and the separate app/window lifetimes.
- parseCliList accepts kind background/interactive entries with sessionId and normalizes
  id/name/cwd/kind/startedAt/pid/state/status; parseJobState's sessionId precedence stays linkScanPath, sessionId,
  resumeSessionId.

## Job states

- JOB_STATES contains running, working, blocked, done, stopped and failed. These are turn states, not process-death
  proof. done may host an idle worker; working alone proves no active turn.
- isHostedJob is the shared hosting rule. stopped/failed are never hosted. A live bg descriptor matches by job ID;
  only a descriptor lacking jobId may fall back to a case-insensitive session UUID.
- Without matching bg evidence, explicit dead worker evidence removes hosting; live evidence hosts running. A live
  interactive descriptor of the same session overrides stale working/blocked. Otherwise working/blocked retain
  file-only hosting with unknown evidence; running needs positive evidence.
- Main sends hosted; agentJobIsLive consumes it for badges, row liveness, ordering, counters, Finished and verbs.
  Turn/attention consumers use their own evidence, never lifecycle alone.
- Hosted done/running groups as Idle unless busy with an open/unknown head turn, or waiting, promotes it to Active.
  A known closed turn wins over busy; blocked idle retains its waiting ring. Leaving blocked removes that waiting
  evidence.
- Unhosted working/blocked/running labels and groups as Unknown, including detail; without a local PTY, activity
  ignores that stale job through marker/identity/unique-head selection. Missing marked jobs still say Activity
  unavailable.
- Hosted rows allow Attach/Stop and refuse Respawn/rm; unhosted rows disable Attach/Stop and offer Respawn/rm only
  when reachable and without conversationPid. Fresh main guards remain authoritative; UI availability never proves
  permission.
- Finished jobs matching an external interactive session by UUID or bridge suffix become interactive rows with state
  null and jobState retained, live UUID/pid/cwd/status/start, and job metadata retained. They remain visible with
  Finished off, group External and offer Resume/Transcript, not Attach/daemon Stop.
- A matching descriptor owned here retains the background row with conversationOwn. Any live descriptor holding the
  conversation, including bg on a finished job, supplies conversationPid and disables destructive verbs.
- Every row with a job ID uses bg:<job-id>, including promotions; independent external rows use int:<session-id>.
  Shared UUIDs/bridge suffixes never merge distinct jobs' selection, pending actions or errors.
- External selection follows a unique new job by case-insensitive UUID; ambiguous matches never choose by roster
  order. Promotion to a different UUID clears the old transcript path and explains that Transcript opens the live
  session.
- bridgeSessionKey strips only cse_ / session_ and preserves the opaque suffix's case; bridge IDs are not transcript
  UUIDs. parseDescriptor retains bridgeSessionId.
- readAllDescriptors excludes dead pids and confirmed stale procStart/pidDomain identities using
  deliveryProcessIdentity; the cached sidebar projection does likewise. Unknown identity retains pid-only behavior;
  old status timestamps never expire a live pid, so PID reuse remains a limitation.
- A done job with a live idle bg descriptor remains hosted and shows the idle dot. This was measured on JB's
  machine on 2026-10-16 (#682); test/bg-agents-roster.test.js uses disposable fixtures.
- **UNVERIFIABLE:** blocked is a parked turn (for example quota/input), while stopped/failed are finished even with
  a leftover descriptor. An attach client's busy/idle status follows the same-session daemon worker descriptor, not
  a separate attach-status source.
- A hosted done/running job with status idle counts as running but uses the idle dot, not the waiting glyph;
  projectBackgroundActivity sets doneIdle and suppresses waitingForInput. Waiting/busy/attention overrides remain
  separate.

## Stale jobs and dismissal

- ORPHANED_JOB_MS is 24 * 60 * 60 * 1000 (24 hours), inclusive. A running/working/blocked
  job with a readable state mtime older than that threshold and no observed carrier is stale.
  The roster reuses liveWorkerDescriptor, conversationPid, the CLI PID and daemon roster.json worker evidence.
  A fresh process-table PID/creation-time match keyed by daemonShort (or job ID) prevents stale classification
  and keeps Attach available even without a descriptor; a reused PID does not count.
  Reconciliation and Dismiss refresh the process table; watcher rebuilds read its cached evidence.
  Failed descriptor reads leave this classification unknown. Stale describes observation, not proven worker death.
- readJob retains stateMtimeMs from the state file; unreadable state clears that freshness evidence.
  Reconciliation rereads cached jobs, including mtime-only changes. Ordinary polling/watcher rebuilds update the label.
- Agents and the sidebar show Stale without a live activity glyph. Stale jobs retain Stop and Transcript;
  the label grants no permission to Respawn or Delete and changes no main-side hosting guard.
- A failed CLI Stop records the current job revision. With no carrier or attach client, canDismiss offers Dismiss
  in both views, including while the daemon is unreachable. The confirmation says it hides the row and does not
  stop or delete the job. Dismiss rereads state, descriptors and daemon worker evidence before saving through the settings writer.
- main passes getSetting, listSettingKeys, setSetting and deleteSetting from the existing settings/read and writer paths.
  Each dismissedBgJob:<id> setting stores the lowercased session UUID and state mtime revision;
  failed Stop uses the same normalization. No job file is edited. Reconciliation sweeps orphan dismissal
  keys through the writer, retaining jobs present in the full directory listing or roster. An unreadable
  jobs directory defers the sweep; the watcher limit does not remove existing jobs from this check.
  Writes and invalidations serialize. A new state mtime or observed carrier invalidates the setting, so the row
  reappears and stays visible after the carrier exits. Failed writes surface an error.
- Snapshots retain dismissed entries for identity matching; Agents filters its visible roster and sidebar filters
  matching local rows. Local PTYs and another visible job on the conversation prevent sidebar hiding.
  backgroundRowEntry uses a session index rebuilt once per snapshot; ambiguous session matches remain null.
  The sidebar Dismiss button shares the session-button geometry and Archive color tokens.
- Verb child environments overlay LC_ALL=C while retaining the other environment fields. The shell's login and
  interactive flags still initialize PATH. stripShellNoise removes only recognized leading English job-control
  diagnostics, plus the two French job-control lines from #1447 as a fallback. Unknown diagnostics and real
  shell errors such as command not found remain visible even when followed by more output. The shared filter
  also preserves launch errors in schedule-background.js.
- test/bg-agents-1447.test.js covers disposable job files, settings reopen, French diagnostics, the extracted
  command launcher and both rendered surfaces through jsdom. Live Claude/shell and Electron behavior remain external.

## Transcript availability

- Roster transcriptAvailable memo keys are session UUID plus transcript-path input. On misses main resolves the
  cached folder via resolveTranscriptPath and stats that JSONL with throwIfNoEntry false; without resolver, use the
  known job path. Missing paths/directories/lookup/stat errors mean false.
- Unchanged rebuilds, including Agents closed, repeat neither SQLite lookup nor stat; changed UUID/path inputs
  create new entries, disappeared rows evict them, reconcile/stop clear the memo.
- Index-writer onSessionsChanged fires only after successful cache effects/direct-write ACK and final continuation
  apply. Same-folder upsertOnly invalidates unavailable matches; moves and deletion invalidate regardless of
  availability. Match IDs case-insensitively, ignore malformed members without discarding valid IDs.
- Folder deletion/worktree cleanup/remote-folder removal invalidate all with null; size/modified-only effects do not
  notify/rebuild. Mixed batches separate upsert/deletion notifications; observer errors log without rejecting
  committed writes, and failed commits leave memo untouched.
- Invalidation schedules ordinary FLUSH_MS push, enabling disabled Transcript without waiting for
  AGENTS_RECONCILE_MS. Never replace post-commit notification with early filesystem events or hover/click IPC:
  disabled buttons cannot dispatch clicks.
- Projects watcher refreshFolder runs after its debounce and scans use the writer too; cache
  availability must follow the commit. A keepIfRunning row whose JSONL disappears, including same-folder upsert, can
  leave Transcript enabled until reconcile; click still rechecks uncached.
- Job Transcript goes through runVerb('transcript', id) with uncached availability, returns UUID or
  missing/unindexed error, never spawns. External no-job rows use the read-only viewer with the same flag;
  read-session-jsonl catches later disappearance.
- Test pointers: test/bg-agents-522.test.js exercises disposable files plus shipped IPC/renderer;
  test/bg-agents-882.test.js checks lookup/stat memo; test/session-index-writer-882.test.js pins post-commit
  notification; test/dom-agents-view.test.js pins same-button re-enablement and selection changes.

## Worker liveness

- The pure classifier receives sanitized roster fields, descriptors, an immutable process-table view, observedAt,
  sampledAt and boot time; workers use daemonShort ?? id. Authentication fields are never passed.
- A matching Windows FILETIME creation stamp proves live using procStartMatches and the shared PROC_START_TOLERANCE
  in src/main/cli/proc-start.js. Live identity wins over pre-boot stamps; only without live evidence can a pre-boot
  worker/roster stamp prove dead.
- Missing-supervisor death requires a fresh successful process table, roster at least as new as the job, and
  matching observations separated by the classifier's one-second minimum. Stale/unreadable/unsupported evidence,
  malformed stamps and unproved PID reuse remain unknown.
- Confirmation forces a probe despite the shared process cache; its observedAt must be after sampledAt and at least
  one second after the initial observedAt. workerEvidence checks Date.now and allows one capped remainder wait, not
  just a libuv timer tick, whose cached loop time can fire before a full Date.now second has elapsed.
- A changed job record or service generation invalidates pending death evidence. Windows FILETIME is the supported
  worker identity format; Linux/macOS retain unknown worker evidence, while live descriptors prove hosting on all
  platforms.
- conversationCheck and runVerb obtain evidence independently. Unknown running worker evidence refuses rm/respawn.
  Ordinary Stop uses workerLiveness false, avoiding the confirmation wait; restore/strict Stop request all states.
- The same hosting override reaches conversationCheck, liveJobCheck and runVerb. Interactive ownership still refuses
  destructive verbs even for own processes, naming the PID; ownership never licenses deletion.

## Invariants

- Never resume a hosted conversation in place: guardResume turns live bg into attach and open-terminal builds claude
  attach, not --resume or --fork-session. The independent sidebar Fork action reads the transcript to start a new
  conversation.
- Use runClaudeCommand with an argv array: shell launches use quoteArgvForShell; Windows native-shell profiles use
  resolveWindowsClaude. Never build command strings by hand. Never touch the daemon control socket or control.key.
- JOB_ID_RE validates a verb ID before spawning; dispatchArgs refuses an empty prompt, a prompt starting with -, or
  missing cwd. dispatch validates cwd existence and admits its project through the operation gate.
- Attach options are exactly { type: 'attach', jobId, cwd }; the attach branch skips sandbox, preLaunchCmd and MCP
  emulation. The daemon, not the client, owns the worker.
- Dispatch refuses effective sandbox or preLaunchCmd because the daemon cannot apply them. The dialog rereads
  settings per project, guards stale lookups, disables Start on lookup errors and excludes remote projects.
- delete-session runs deleteSessionRefusal first and fails closed for open terminals by map ID/realSessionId, live
  jobs, other live processes and unknown jobs/descriptor evidence. Session UUID comparisons are case-insensitive;
  bridge suffixes are not.
- liveJobCheck reads job files even before Agents opens: linkScanPath UUID wins, then sessionId/resumeSessionId.
  Roster identity only fills a missing file identity or missing job record/directory; ENOENT permits fallback, other
  unreadable/unknown states or unidentified live jobs refuse.
- check-bg-agent-verb and bg-agent-verb share fresh conversation guards for rm/respawn and finished Stop. rm/respawn
  refuse unreadable/unknown state or missing identity; ordinary Stop proceeds when fresh ownership is unknown or
  hosted.
- The guard checks transcript ID, bridgeSessionId and roster ID through deleteSessionRefusal and
  liveElsewhereChecked(includeOwnProcesses: true), bypassing own-process/has-PTY shortcuts. Live jobs, open
  terminals, live pids and unknown evidence refuse.
- Only Stop excludes this job's own isAttach client (case-insensitive attachJobId); other clients still refuse with
  not stopped, not Delete instructions. rm/respawn keep the full map. Checks and invocation are separate, not an
  atomic conversation lock.
- Respawn scans fresh transcript continuations transitively through resolveTranscriptPath, independently of the
  index; validates raw resumeSessionId too, scans only transcript UUIDs, and retains bridge aliases for ordinary
  process guards. continuationSessionIds contains only transcript UUIDs.
- Continuation checks exclude the selected job and classify each reachable worker: dead working/blocked forks permit
  recovery, live continuations refuse preview/execution/restore, unreadable existing transcripts or unknown liveness
  refuse, and the 64-member bound fails closed. Missing transcripts with known unowned continuations permit
  recovery.
- runVerb rereads job/descriptors, falling back to roster when a file is missing. With no evidence its direct
  rm/respawn guard can pass; shipped IPC refuses unknown conversation liveness first. Never bypass that IPC guard.
- Archiving checks every local part before dialogs/effects and fails closed on live/unknown jobs. A refused row
  blocks a slug-group action. Folder Archive checks even when remembered Archive the sessions is off; once allowed,
  unchecked means hide only, no archive/detach, and the job remains in Agents. Use planSessionArchive before
  confirmation and stopBeforeArchive before detaching; unchecked folder Archive bypasses stopBeforeArchive after
  preflight.
- Use Stop session first only when planSessionStop(jobStop: true) identifies the job; invalid/mismatched attachments
  or foreground targets retain Agents recovery. Remote Archive keeps its host path and bypasses local-daemon
  refusal.

## Guarded stop ports (#474 A4c2a)

- IPC init returns callable unsubscribe with checkStop, runStop and respawnForHandoff properties. Ordinary Stop
  delegates to runStop; handlers never call other handlers. Project deletion is the strict consumer via
  project-delete-main and bg: unsubscribeBgAgents, only for stopBackgroundJobs true.
  project-delete-stop.js:jobOptions supplies the strict options.
- Strict options are { strict: true, jobId, sessionIds, deadline }: exact job ID, complete expected conversation
  parts, absolute Date.now deadline. stopRead caps each read/verb await at its literal 15000 ms; timers use injected
  now/schedule/cancel.
- Strict preflight requires readable matching identity, workerLiveness all with live/dead evidence, no conflicting
  continuation, ordinary local PTY or foreign process. Own attach PTY is exempt; own live bg process is exempt only
  before the verb.
- runStop rechecks, issues one stop, then polls with its literal 25 ms bound until death/deadline. Live own
  worker/process is retryable; unknown/changed ownership refuses immediately. Uncertain verb results are never
  automatically retried.
- Only dead worker evidence plus no remaining live process yields {ok:true, ended:true}; done, CLI ACK and detach do
  not prove death. Failure/timeout/live/unknown returns ok false, ended false.
- Strict checks do not atomically pin an incarnation: conversationCheck now exposes workerIdentity when classifier
  evidence proves live, but checkStop does not bind it to runVerb, which sends only the job ID. Project-deletion
  pinned reads/post-checks cannot prevent replacement inside that seam; daemon expected-incarnation validation is
  needed.
- Project-deletion inventory parses state with parseJobState but retains unknown liveness and the
  #1090 refusal even for done/stopped/failed. Its UI must not promise Stop then Delete suffices.
  Admission/incarnation ownership must survive composition, and a pinned attachment must detach only after death.

## Resume from an unhosted job's transcript (#1454, #1459)

- Failed, stopped and done background jobs offer Resume in background when the roster has known
  descriptor reads, no observed live carrier, no hosting and no local attachment. This reuses
  #1447's processesKnown/hasLiveProcess signals (descriptor, conversation PID, CLI PID and
  daemon/process-table worker evidence). Unknown worker liveness alone does not exclude an
  otherwise eligible failed/stopped/done row. Running/working/blocked jobs do not qualify.
- Eligibility also requires a readable job record, valid transcript UUID, absolute existing
  cwd and existing transcript file. backgroundResumePlan checks linkScanPath, the indexed
  resolver and the cwd's encoded projects folder. The offered UUID/cwd are checked again
  before submission, alongside fresh carrier evidence and Respawn's existing conversation,
  continuation and open-terminal guards. Missing transcripts explain the refusal.
  Each rebuild replaces the roster offer and drops offers for vanished or ineligible jobs.
  The renderer sends the chooser's sessionId in bgAgentVerb options; IPC forwards that pin,
  and runVerb compares it case-insensitively with the uncached plan before launching.
  A changed conversation refuses with a request to reopen the dialog, even after a rebuild.
  A plan error takes precedence over that pin comparison so missing transcripts/cwd and
  unreadable job records retain their actual refusal.
  Roster plans (including failures) are memoized by job ID and state mtime; state revisions,
  transcript notifications, reconciliation and stop invalidate them, and vanished/ineligible
  rows evict them. Submission always reads an uncached plan and refreshes carrier evidence.
  Startup restore reuses the bounded jobs snapshot (state bytes and mtime) for its offer,
  then reuses that plan during the roster rebuild and refusal result. readJob rejects a
  snapshot older than the cached stateMtimeMs, and that rejected snapshot cannot seed the
  resume memo. Snapshot expiry or a different jobs directory prevents reuse; process
  evidence is still refreshed. If a synchronous rebuild listener invalidates the memo,
  the offer recomputes its plan instead of dereferencing a missing entry.
- The action appears in Agents details and the sidebar row, on startup restore's
  "worker liveness unknown — not respawned" refusal, and after an unsuccessful Respawn.
  A dead stopped worker also returns the offer or retires with its replacement name/ID.
  The offer is merged only with resume or resumedAs; an unusable plan cannot intercept onRefused.
  Stopped/dead retains recovery: respawn, ended and workerGone. Startup removes the saved entry
  and groups ended jobs in one informational Restore:ended notice. Only a single actionable
  job gets a Resume button; two or more members say "Resume them from the Agents view" without
  a button only when at least one member has an action. A group of missing or retired jobs
  has no resume guidance. The single actionable notice is persistent; dismissOnAction: false
  also keeps it available after chooser cancellation. Resume success or a changed-conversation
  refusal consumes only that member through offerBackgroundResume's onConsumed callback,
  for both Restore:ended and Restore:background. Other members remain; fresh offers come
  from the sidebar or Agents. Without an action it expires normally. The chooser
  keeps both Resume in background and Respawn, plus other parts; Respawn uses the existing
  checked retry/attachment path. After a successful explicit Respawn, recovery re-saves a
  removed entry before asking the saved-entry-only restore backend to attach it. Failed
  Respawn does not re-save it. Without a successful user retry, the notice does not recur.
  Stopped with unknown liveness and no usable offer retains explicit Respawn recovery;
  done/unknown keeps the base refusal and "Try the background session again" in the multi-part
  chooser. Every actual Respawn still rechecks worker liveness. After failed automatic Respawn,
  only resume or resumedAs can replace the refusal; a code without either must reach onRefused.
  During a clicked openSession, the chooser returns recovery attachment or alternativeSessionId
  to the outer openSessionNow, including the second chooser after recover's failed Respawn.
  recover supplies onPart during interactive preparation and returns alternativeSessionId.
  Its callbacks must not re-enter openSession for an in-flight row.
  Notice actions use retry/openSession after the original preparation has settled. retry
  opens alternativeSessionId through rowHeadSession with chosenPart set to the held UUID;
  openSessionNow excludes that chosenPart when searching for a held background sibling,
  and records the abandoned held entry separately as abandonedHeld for manual opens.
  chosenOver only records a different part selected during the current preparation, where
  choice exists. From a restore notice, when both parts are saved background tabs, the selected part still runs its
  own preparation: attachment opens it, while refusal followed by Cancel returns false and
  keeps both saved entries. After a successful open, cleanup removes abandonedHeld and
  chosenOver from the saved set and clears their restore notices.
  This covers the first chooser, notice Respawn retry and startup Resume notice. Cancellation
  or a failed terminal open retains the held entry and notice.
  Done/dead jobs retain automatic Respawn, including pending-work recovery (#1065); a failed
  Respawn can offer transcript recovery. Completed/superseded retirement stays before the offer:
  done/unknown with valid terminal evidence, zero in-flight/queued tasks and all fan tasks
  finished retires silently, even with a transcript or resumedAs. The #1459 offer fixtures
  use daemon-shaped updatedAt and inFlight { tasks: 2, queued: 0, kinds: ['session_cron'] }.
  The internal code is background-resume-available; stderr is preserved for the error display
  but never determines eligibility. No particular claude respawn diagnostic is assumed.
  Startup never submits this fallback automatically. The pure verb availability map always
  includes resume-background: false without a valid offer, true with an offer on an unhosted
  background row without a conversation PID or a replacement job. Daemon reachability is
  not required for this transcript-based action.
- Resume in background **continues from this job's transcript in a new background session**.
  It creates a new job ID and session ID; the old session is not reused. The chooser puts
  this transcript first, before older conversation parts. Without a refusal reason, the
  chooser uses neutral continuation wording rather than claiming restore failed. Successful recovery clears the
  renderer's previous action error and the old row's projected detail; job files are not edited.
- Successful CLI acknowledgement with a parsed new job ID writes resumedBgJob:<old-id> =
  {id: <new-id>} through the existing setSetting writer path and awaits it before success.
  The old row shows Resumed as <name/id> and no longer offers resume, including after restart.
  Startup restore of the old entry with an unknown or dead worker returns retire with the
  replacement job name/ID; the renderer removes it from the saved working set and reports
  the replacement, so the old refusal and older-parts chooser do not recur.
  Respawn returns already-resumed until the renderer confirms with confirmResumed:true.
  The confirmation does not bypass conversation or project admission guards. Plain Respawn
  keeps the two-argument service call; confirmResumed:true and a resume sessionId pin add options. Every background
  resume result bypasses the short Respawn result cache: success keeps the durable warning,
  and a failure uses resume wording without holding a later Respawn on a stale result.
  IPC wraps the uncertainty message only when it does not already contain
  "Background resume result is unknown".
  Concurrent submissions still share the per-job in-flight guard. A writer failure reports
  the started job ID and keeps an in-memory guard, but persistence across restart is unverified
  in that failure case. An acknowledgement without a job ID is reported as uncertain.
- Reconciliation sweeps the durable link when either endpoint is absent from both jobs/ and
  the roster, using the existing serialized settings deletion path. A CLI omission alone does
  not mean deletion. Target names are read from the current roster/job cache; IDs are retained.
- The argv is --bg --resume <sessionId>, followed only by valid --name, --permission-mode
  and --model values from respawnFlags (separate or equals form). For nameSource:collision,
  the trailing " (n)" is stripped from --name: the base label remains useful without making
  a generated collision suffix the next explicit name. No name flag is invented when absent.
  --dangerously-skip-permissions, --agent and --add-dir are not carried into the resumed job.
  Reply, fork, session-ID, worktree and other flags are dropped. The existing dispatch
  launcher and locale/environment overlay remain unchanged.
- bg-agent-verb reserves the job's known project identities through launch, durable recording
  and reconciliation. Dispatch-incompatible sandbox/preLaunchCmd settings are refused.
  The renderer UUID is only an equality pin: the fresh job record supplies the launch UUID,
  cwd and argv. See project-operation-gate.md.
- Tests: test/bg-agents-1454.test.js loads the shipped service/IPC and renderer with real
  disposable job, transcript and settings files and a fake CLI port. Persistence is tested
  across service reinitialization. Electron, real Claude and live-session continuity are NOT
  verified by these tests; the launcher test extracts runClaudeCommand without executing main.js.

## Sessions copied by the daemon (#1460)

- Any `--bg --resume` (CLI or #1454's offer) creates a new job and session whose state.json carries
  `copiedFromSessionId` = the copied session. parseJobState exposes it as `copiedFromSessionId`
  (UUID-validated, lowercased). The new session has no transcript until its first prompt
  (`detail: "(idle — send a prompt to start)"`, no linkScanPath), measured 2026-12-25.
- Supersession reuses #1455's link: resumedJob(id) falls back to copiedSuccessor(id) — among other
  cached jobs whose copiedFromSessionId equals this job's sessionId (and whose own sessionId differs),
  the one with the newest `createdAt`. updatedAt is not used: stopping an older copy bumps it and
  would retarget the link. Several copies where any lacks a parsable createdAt are ambiguous and
  derive no link. The saved resumedBgJob:<id> record still wins. Consequences are #1455's: Resumed
  as, no resume offer, cleared detail, already-resumed before Respawn, restore retire with resumedAs.
  It is derived from the job cache, so it holds only while the job directories exist.
- Metadata carry-over happens once per copy, durably: readJob calls ctx.carrySessionMeta(from, to)
  unless settings hold carriedBgCopy:<new job id> = {from, to}; on success that record is written
  through the serialized settings writer (swept like resumedBgJob when the job directory and roster
  entry are gone). An in-memory map of from>to runs prevents repeats within a generation; a failure
  is retried on the next read. Chains (C copied from B, B copied from A) carry from the root: before
  copying from>to, the run awaits the carry of the cached job whose sessionId is `from` and that is
  itself a copy, so C is never recorded done before B holds A's metadata, whatever the read order
  (syncJobWatchers reads job directories sorted by ID). The parent lookup runs after the synchronous
  directory sweep; a parent job directory that appears only later is not waited for.
- Before awaiting its parent, a run walks the ancestors synchronously (copyCycle, visited session
  set). Malformed state where copies form a cycle (A from B, B from A, or longer) fails the run
  instead of awaiting: two in-flight runs would otherwise wait on each other forever. A failed
  run leaves the map, so a later read (a state change or reconcile) retries and carries once the
  cycle is repaired, without a restart. Without the record a restart would re-copy later edits of the old
  session over the new one.
- main wires it to writer.copySessionMeta (session-index-store copySessionMeta), not #639's
  rekeySessionMeta. Per field (name, starred, archived): copied when the source holds a value
  (a user rename, or a star/archive value or field row) and the target has no user edit (no
  session_meta_fields row with source user and revision > 0). Row existence alone is not intent:
  indexing can create the target's row with default starred=0 and a transcript name. Copied fields
  keep the source revision/source; the pin log records source=copy. A successful carry calls the
  jobs listeners directly (the jobs projection did not change) so main sends projects-changed.
- Sidebar: the old row keeps its own row and pin; with a live (hosted, not stale) replacement in the
  roster, the row gets a session-resumed-attach-btn that calls attachResumedJob(resumedAs)
  (agents-view.js), i.e. attachBgAgent on the new entry. This is the route to the new job before
  its first prompt. The old row is not merged into the new conversation: no continued-in record
  links them, and #639's graph is not extended.
- Restore: a retire result attaches the replacement through attachResumedJob with
  {automatic, fromRestore, activate: item.active, activeFrom: <active tab when
  prepareBackgroundRestore started>}, so openSessionNow's mayShow keeps a tab the user selected
  meanwhile. The replacement comes from result.resumedAs or the roster entry of result.jobId.
  attachBgAgent(entry, flags) skips view switching when flags are given. Not attached when the
  roster is not loaded yet or the worker is not live; the old entry is still removed.
- Not covered: an interactive (non-job) source session gets the metadata carry-over but no
  Resumed as row, since there is no old job row.
- Tests: test/bg-agents-1460.test.js (service with real job files, main wiring source check,
  sidebar and restore renderer, SQLite copy contract, restart with the real store).

## Agents confirmations and detail buttons (#565)

- Stop/Delete await checkBgAgentVerb before appConfirm; refused/rejected checks set agentsVerbErrors without a
  dialog or verb. Check-only IPC accepts stop/rm/respawn with JOB_ID_RE, never runs CLI/reconcile; execution checks
  again after confirmation.
- Stop's danger confirmation names display name and ID and says the process ends while the conversation is kept.
  Cancel writes no verb and leaves attachments open. Delete retains conversation/worktree-loss wording.
- Delete delegates to claude rm without force, direct Git removal or forced retry. Sidebar worktree deletion is a
  separate preview-bound path; neither converts refusal into silent forced deletion.
- agentsInFlightVerbs suppresses repeated Stop/Delete from precheck through confirmation/execution;
  agentsPendingVerbs disables detail buttons only once confirmation succeeds and execution begins. Both sets release
  in finally.
- morphdom retains detail verb nodes and focus across equal polls and state changes, updating disabled state.
  External disabled Respawn/Delete titles name the PID and Stop on this sidebar for conversationOwn, otherwise
  ending the other process; External has no working Stop/Close.

## Ended-job double click (#1023 item 5)

- Hosted rows follow Attach; unhosted stopped/done/failed double-click opens This job has ended. with Respawn and
  Open transcript only when agentVerbAvailability permits. Respawn needs no sessionId; Transcript needs sessionId
  and transcriptAvailable !== false.
- Pending/in-flight verbs remove both notice actions and explain progress; with neither action, explain transcript
  unavailability. Unknown unhosted working/blocked/running does nothing; single-click only selects.
- runEndedAgentVerb resolves the current roster key on every action, rechecks availability/pending/in-flight, and
  routes local/backend refusals into the same notice even after selection changes. Main guards/transcript resolution
  stay authoritative.
- showAppNotice keeps its single-action API alongside multiple actions. Rebuilds restore focus by button class and
  label, then first same-class button if the label changed, preserving paused expiry. Tests load real notice/Agents
  sources with IPC/open/viewer stubs.

## Restore of background sessions

- persistWorkingSet saves all attach tabs, including Agents opens, with bg true and nonempty attachJobId.
  restore-background-job requires the exact saved session in global.openWorkingSet with bg true; this scopes
  restore, not a capability boundary over ordinary checked Respawn.
- findRestoreJob uses a valid saved job ID, else a legacy unique match by sessionId/resumeSessionId/parsed
  transcript ID. Unrelated unreadable records do not block a unique readable match; unreadable raw matching IDs or
  the explicit saved unreadable record refuse.
- Legacy absence is known only after a fully readable scan; missing/unreadable unidentified records otherwise leave
  it unknown. Explicit-ID stat checks treat only ENOENT as absence; other errors/non-directory jobs paths hold.
  Mismatch/ambiguity refuses and ambiguity lists every matching ID.
- Default matching does not add ignoreUnrelatedInvalid's raw link/listed-ID identity policy. Missing records release
  held entries with a notice; a later sidebar click uses ordinary guarded resume.
- Retirement follows conversation/worker checks: unknown-liveness done retires only with valid terminal evidence, no
  in-flight/queued work and no unfinished fan task. It never infers worker death from done.
- One exception to keep-on-unknown (#1466): a restore request with neither attachOnly nor interactive retires a
  failed or done job, pending tasks or not, when conversationCheck reports workerUnlisted: proto 1 roster whose
  workers is an object map without the worker, updatedAt at least the job record's updatedAt (an undated or newer
  record holds: the roster may predate a relaunch), its supervisor alive in a fresh process table, no descriptor of
  any kind for the job's session, and an unchanged job record. After the awaited resume offer it decides again:
  liveElsewhereChecked must know that no process holds the conversation (an unreadable descriptor holds) and a second
  conversationCheck must still report workerUnlisted in the same state. Restore requests coalesce per session and per
  whether they may retire, so a click never receives the automatic decision. It carries a reason and the resume offer,
  and never respawns. It does not turn the
  liveness into dead: a dead done job is respawned. The renderer marks clicked restores interactive, which keeps the
  chooser; working jobs and every unreadable or stale case stay held.
- findNewer requires another readable known-state job's own linkScanPath/sessionId to match and updatedAt to be
  strictly later. resumeSessionId alone, equal cwd/project, unreadable/unrelated/undated candidates never prove
  supersession.
- Superseded jobs retire with dead/unknown liveness even with pending tasks; live workers always attach, including
  idle done. Without supersession, dead working/done/running/failed recover through checked Respawn; dead
  blocked/stopped require explicit Respawn; unknown never respawns (retiring an unlisted job does not respawn it).
- Dead done with queued work still attempts recovery. Only acknowledged Respawn followed by failed attachment and a
  fresh dead-worker check can retire that queued job with an informational reason. Refused/timeout/unknown Respawn
  preserves the reason and saved entry.
- attachOnly never respawns or retires solely for queued evidence. Automatic retirement never calls Respawn except
  the acknowledged queued-recovery case; it clears held/dormant/in-flight slots and Restore notice, schedules
  persistence and opens no terminal. Interactive retirement continues ordinary guarded open in the same click;
  transcript/Agents remain available.
- Explicit-ID lookups share usable parsed records and directory names in restoreScan's literal 1000 ms window, keyed
  by jobs directory. Missing/unreadable/unparsable/unknown-state records are reread; directory change/expiry
  refreshes evidence. At most one usable record per encountered job is retained.
- Restore and manual Respawn pass per-job classified evidence to liveJobCheck; Delete keeps its conservative
  default. Live continuations prevent duplicate respawn. A per-session promise coalesces restore, a per-job promise
  covers the checked respawn across manual/restore/helper callers.
- After a non-refused Respawn CLI outcome, justRespawned holds success or uncertain failure until a matching background
  descriptor has a PID absent from all live bg descriptors captured immediately before the CLI call, or
  DESCRIPTOR_WAIT_MS expires. A failed Respawn with background-resume-available retains the
  hold when outcomeUncertain is true (no CLI exit code, including timeout). Its offer survives
  the uncertainty wrapper, but Retry and Resume share the held result without another launch.
  runClaudeCommand marks pre-aborted commands, missing Windows CLI resolution and spawn
  failures without a child PID as notStarted; the unconfigured service runner does likewise.
  runVerb passes notStarted through failed Respawn results; IPC returns them without the
  uncertainty wrapper or duplicate hold, including confirmed Respawn of an already-resumed
  job with no offer code. These failures do not set outcomeUncertain or hold Resume.
  Timeouts remain uncertain.
  A definitive CLI failure with an offer remains immediately recoverable.
  A preexisting PID cannot release it, even after a joiner changes session ID.
- Descriptor publication during the CLI call can release the marker immediately, even with stopped/failed
  state.json. Subscribe before the initial check; unreadable initial snapshots or missing observation hold until
  expiry. Publication, expiry, successful Stop and rm clear listener/timer; other jobs have independent flights.
- All joiners share successful/uncertain results without another CLI call, including differing modes or extra IDs.
  Same-mode subset callers share refusals; other callers retry only refused/precheck-rejected flights. Check
  failures never create the marker; caught conversation errors refuse, an escaping checkVerb rejection stays
  rejected.
- runVerb marks unknown verb, invalid ID, changed generation, unknown worker and hosted refusals with refused true.
  Failure without that flag, timeout, exception or post-CLI reconciliation exception is uncertain and asks the user
  to check Agents. Distinct dead jobs in one continuation chain are not coalesced.
- waitForDescriptor subscribes before reading, uses liveWorkerDescriptor, releases listeners and is bounded by
  DESCRIPTOR_WAIT_MS. Successful Respawn without publication returns respawned-not-attached; restore waits for
  publication while manual Respawn returns its shared result.
- prepareBackgroundRestore rechecks descriptor/session/job identity and requires attach, with no interactive
  fallback after a background refusal. Except missing/retired entries, refusals keep saved job identity in
  skippedWorkingSetEntries across saves; lazy/manual holds share this preparation.
- Ordinary transient liveness/descriptor/state-file refusals get at most three attempts, with literal 1000 ms
  backoff; retries always attachOnly. Each request plus descriptor recheck is bounded by
  RESTORE_BACKGROUND_VERB_RECONCILE_DESCRIPTOR_CHECK_TIMEOUT_MS.
- Keep that renderer budget aligned with VERB_TIMEOUT_MS, LIST_TIMEOUT_MS and DESCRIPTOR_WAIT_MS plus
  conversation/IPC allowance. Timeout is final but does not cancel main work; late replies cannot open a terminal
  through the expired preparation. Only the final retry outcome is reported. Queue waits and terminal open are
  outside this per-attempt bound; transitional polling has its own bound below.
- Restore outcomes share Restore:background with one Dismiss and per-member session name/ID, cwd, job ID and final
  reason in Details. Success removes only that member; an empty group disappears. workerGone is
  informational/expiring unless this preparation respawned.
- Main marks dead stopped/done refusals ended, including stopped jobs with transcript recovery.
  Automatic preparation releases ended entries only without
  interactive/onRefused/attachOnly/respawn/unusable-first-state conditions; reports Restore:ended alongside missing
  jobs and reasoned queued retirement. The ended notice carries an available resume action;
  recovery callbacks are initialized before that early return. Dead done still tries automatic
  recovery first; other retirement is silent.
- A sole failed member retains Attach after descriptor loss/failed attach, or explicit Respawn recovery; strongest
  action and respawn history survive transient attach-only failures. Informational members do not hide that action;
  removal recomputes severity/role/action, multiple failures direct to Agents/sidebar. clearAppNotice removes only
  the successful member.
- Failed preparation or subsequent attach logs one bounded, character-filtered [restore-bg] warning with session/job
  IDs, outcome, attempts and optional stateFile/elapsedMs, never names/cwd/reason/prompts. onOpenError groups attach
  failures and logs attach-failed; successful retries and retirement do not log failure.
- The main console-message bridge forwards warning/error levels to main.log; Node tests cover the extracted bridge,
  not physical log transport.
- runRestore prepares backgrounds without blocking the interactive loop, holding pending saves until each completes.
  Save suspension ends before the background drain; each rejected task reports immediately, and all tasks drain even
  if the interactive loop throws. A background-task rejection does not suppress the batch
  notices or selected-tab activation: Promise.allSettled completes before fillEmptyScreen.
- Continuation-index retries precede the drain if indexing already finished, otherwise follow it. Planner ticks
  serialize/coalesce; restoreRunDepth covers the whole drain independently of save suspension. fromRestore and every
  open during a run avoid planner cancellation; outside user/reload opens still cancel planning.
- Completed restored tabs keep saved indices across batches; unsaved tabs retain positions. Successful background
  tabs persist in open-tab order, not as held slots.
- Ordinary three-attempt preparation bounds are 3 × RESTORE_BACKGROUND_VERB_RECONCILE_DESCRIPTOR_CHECK_TIMEOUT_MS
  plus two literal backoffs, excluding queue/open time; transitional polling changes attempt count but never extends
  its absolute deadline. Keep the renderer's conversation/IPC allowance when changing main constants.

### Unusable job state after a respawn (#1277)

- stateFile reports fault kinds, never contents: missing, unreadable, unparsable (invalid JSON/non-object),
  id-mismatch, no-state, transitional-state and unknown-state. findRestoreJob checks ID mismatch before state;
  restore IPC passes refusal fault kinds through.
- TRANSITIONAL_JOB_STATES contains starting, resuming, adopted and crashed; these are not added to JOB_STATES and
  never authorize Respawn or worker-death inference. Persistent crashed refuses without Respawn; manual Respawn uses
  conversationCheck too.
- Every stateFile kind except id-mismatch is transient. Transitional reads poll attach-only with literal 1000 ms
  pauses until the absolute RESTORE_BACKGROUND_TRANSITIONAL_STATE_MS deadline from the first attempt; other kinds
  retain three attempts.
- Once a transitional poll starts, check its deadline before each new request even after pause, slot queue or
  ordinary retry wait; the three-attempt minimum does not extend it. A still-unusable final outcome logs stateFile
  and elapsedMs.
- runRestore's pause releases its background slot and acquireBackgroundSlotBefore queues until the deadline; expired
  waiters leave the queue without releasing a slot they never held. Polling cannot occupy both slots while waiting.
- After pause and every started-poll reply/descriptor check, abandon before consuming the reply on exit, replacement
  preparation token, session open, held-entry release or project deletion. Cancellation emits one outcome=cancelled
  line and no notice. The quitting guard is exitingApp.
- Only the latest prepareBackgroundRestore.polls token for a session remains current; a replacement cancels the old poll.
- If unusable first state becomes a dead-worker attach-only refusal without any respawn, expose recovery respawn
  through the checked verb/project gate, including the refused-part chooser.

### Refused part of a merged row (#1276)

- Merged heads use lastConversationAt, prioritizing live non-bg descriptors, accepted bg descriptors and open local
  PTYs over dead copies. Metadata-only mtime updates cannot flip the head. Hosting rules stay separate; no chain is
  followed beyond existing proof. conversationGroups/backgroundPath supply background row proof; continuationRollup
  supplies the separate indexed-chain proof.
- identityJobId/identitySessionId describe the selected head job; refusedJobState marks blocked/stopped without an
  accepted descriptor/attach.
- Interactive restore entries sharing a row/resolved continuation with a saved bg entry defer and await it; they
  remain held unless that bg entry opened. Missing/retired is not a choice. Both saved IDs retain their own bg/job
  marks.
- resolveResumeSession keeps a refused row head candidate only without a live process; automatic callers hold and
  manual non-head opens choose. Other candidates already on the row are dropped.
- Manual opens of multipart rows with held bg entries use prepareBackgroundRestore(onRefused) and
  chooseRefusedBackground/appChoose, not the notice; single-part rows retain notices. Never-saved refused heads use
  the same chooser and checked Respawn/publication wait. Missing/retired retain their own routes.
- Choosing another part sets chosenPart to the background ID on terminal/saved entry and releases that bg hold only
  after successful open. Ignore that chosen-over ID as continuation/head, still follow other continuations/newer
  compaction heads, and drop the mark when it leaves the row.
- reopenActiveSessionAfterReload only reattaches an active part with refused head/saved bg member unless chosenPart
  says otherwise.
- Manual Respawn admits all tied projects with projectOperationGate.tryAdmitAll: saved project, jobCwd and roster
  cwd, plus resolveWorktreePath mappings; holds admission until completion and refuses with none known.

### Active tab first, the rest behind it (#546, #785)

- Decided (Jean-Baptiste, 2026-11-19): restore every saved session with the active one usable first and the rest starting behind it — do not revert; pinned by test/restore-progressive-661.test.js and test/restore-live-elsewhere.test.js.
- runRestore opens saved activeItem first, excluding fresh transcript-less entries whose activation belongs to
  launchNewSession; the rest follows saved order, interactive opens serially with RESTORE_STAGGER_MS.
- Every restore open, including fresh success/failure, captures activate: nothingShown() and activeFrom. mayShow
  never steals a later user selection. nothingShown tests selection/map membership, not liveness: a selected closed
  terminal's exit banner is not an empty screen. mayShow is enforced in openSessionNow and launchNewSession.
- Following Jean-Baptiste's 2026-11-19 active-first restore decision above, a user's intervening selection,
  including a closed tab, is retained.
- Saved active bg is queued first and gates interactive/fresh opens until attach settles or RESTORE_ACTIVE_WAIT_MS;
  peer backgrounds use RESTORE_BACKGROUND_CONCURRENCY slots but cannot activate while that gate is pending.
  activeGate owns this gate.
- fillEmptyScreen runs on gate settlement and batch end, preferring an open saved active tab (including a fresh
  started ID), else the first open non-closed restored tab. Readiness requires openSessions membership and absence
  from openingSessions, not allocation alone. restoredFallbackId chooses the ready tab; openSessionNow allocates
  before awaiting openTerminal.
- Gate settlement fills only if activeFrom is unchanged; after the bound a ready peer fills empty space and late
  active attach stays behind it. At most RESTORE_BACKGROUND_CONCURRENCY preparations/attaches hold slots; reordering
  preserves saved/unsaved positions. reorderRestoredTabs closes over startedAs to retain saved order.
- Keep runRestore's helper closures self-contained and RESTORE_ACTIVE_WAIT_MS access via typeof for
  source-extraction harnesses. The remembered active background entry still defers to startup policy.

## Attach

- guardResume automatic opens refuse live-elsewhere except bg with allowBgAttach; working-set restore enables it for
  a resolved continuation or saved bg entry. bg with jobId returns {attach, cwd}; without jobId it refuses, never
  offers resume. Other live sessions keep confirmation.
- Agents attachBgAgent builds attach options directly, only for a hosted job with sessionId. attachedHere changes
  Attach to Go to tab while retaining data-verb attach and its node; find an existing non-closed attach by
  attachJobId, then show its map key rather than opening a duplicate under a changed roster UUID.
- open-terminal validates job ID, uses attach cwd, marks isAttach/attachJobId; isAttachedHere projects that state.
  Reattach after renderer reload returns attach: !!session.isAttach, preserving entry.attach.
- Every open attach saves bg true/job ID when known; closing/destroying drops the mark. Initial attach and handoff
  preserve the actual attachCwd.
- HTML attribute values from CLI/files must use agentsEscapeAttr, which escapes both quotes as well as escapeHtml;
  bare escapeHtml could inject data-verb.

## Detach

- stop-session on isAttach calls detachPty and returns {ok:true, detached:true}. detachPty uses writePty for Ctrl+Z
  (\x1a), waits its graceMs default then killPty if needed; a failed write kills immediately. Repeated
  detaching/stopRequested operations are no-ops because a second Windows ConPTY kill can cause a heap double free.
- Row, grid and header expose separate Stop session and neutral Detach controls (#terminal-detach-btn). Stop
  confirms once and issues the job verb before closing the client; Detach asks nothing. Only the daemon Stop ends
  the job.
- Attached Stop/Delete invokes the main job verb before local stopSession. runAttachedJobVerb marks jobEnding during
  the verb and restores it on failure; successful closure shows Stopped, user Detach shows Detached, and refusals
  retain the attachment.
- planSessionStop(jobStop:true) preflights the valid job ID before danger confirmation. Invalid/unknown checks are
  excluded with their reason. known:true, job:null on an attachment means detach only, no jobEnding; its copy says
  the daemon does not report a running job, not that every process ended.
- **UNVERIFIABLE:** Whether liveElsewhereChecked counts an attach client's own descriptor still needs live
  qualification; stub tests do not establish it.
- Detach-only plans offer a literal 10-second Undo with a captured session/attachJobId/attachCwd. Undo awaits local
  exit unless not running, checks bgAgentLiveJob, rejects known ended but allows unknown, and attaches with the
  captured options. Only valid captured job IDs get Undo.
- Failed detaches retain Retry without Undo; mixed local/remote Stop plans still confirm. Undo progress/success use
  Reattaching/Reattached and session on line 2; failures separate outcome, next step and session/host, keeping
  diagnostics in body/Details/log.
- Window close/app quit kill attach clients without Ctrl+Z; this does not intentionally stop daemon jobs.

## Sidebar membership (#620)

- Local descriptor-backed projects carry bgJobId/bgSessionId independently of Agents. The roster fallback checks
  representative and every mergedMemberIds member; a proven unindexed continuation can badge its row without
  changing status-glyph policy.
- Hosted rows count as running through rowHasLiveBackgroundJob/agentJobIsLive: remain outside Older, promote in slug
  groups, sort with running sessions and pass Running regardless of last indexed-message date. rowIsRunning calls
  rowHasLiveBackgroundJob, which resolves backgroundActivityEntry for the row head.
- The watcher cache serves project loads without scanning jobs. A live descriptor can supply a descriptor-only row
  before metadata or beyond MAX_JOBS; working/done transitions preserve proven continuation membership and registry
  renames. Use getCachedJobs for that cache.
- Hosting and conversation identity are separate: synthetic attach fallback only supports working/blocked; all
  JOB_STATES can retain an indexed exact continuation target with cached-row or lexical
  transcript-folder/current-folder scope.
- Never merge an unscoped cached row or cross project/folder/host boundaries through descriptor, job, index or
  bridge proof. A conflicting descriptor contributes nothing and cannot veto independent proof. An exact local
  attach selects head/representative but alone proves neither scope nor hosting.
- Delete/Archive/Pin/Rename use the same current part set, including proved unindexed members; filesystem target
  resolution and fresh liveness guards remain authoritative. Registry names replace launch titles only; Switchboard
  renames win.
- Descriptor project grouping resolves repo root; transcript scope encodes actual cwd including worktrees. An
  orphaned bridge member retains its representative membership; a present representative in another project/folder
  cannot absorb it.

## The sidebar

- applyAgentsSnapshot rebuilds bgAgentSessionIds from hosted jobs and refreshes on membership/activity changes.
  Projects membership can badge before the bootstrap fetch; roster pushes continue while Agents is closed. An
  unhosted finished job loses its badge; guardResume, not the badge, decides attach versus ordinary resume.
- bgJobName is descriptor name then cached job name; the badge title names job/ID and shows bg · <job name> only
  when names differ after stripping (N) collision suffixes. dedup retains the projection field.
- Direct sidebar attach is only for a user click with no automatic/trigger/explicit/reattach-only/choose-again
  route, valid bgJobId and bgSessionId matching the row ID. A fresh getSessionLiveElsewhere must return bg with the
  same job ID case-insensitively; use its cwd.
- Any other descriptor/null/error falls back to ordinary guarded resolution with that answer, so a stale A-to-job-J
  binding cannot attach J's new B under A. The main attach branch validates format only; the binding proof belongs
  to this fresh renderer-to-main read. Automatic restore keeps its guarded path.

## External Resume

- Interactive rows with sessionId offer Resume even when the daemon is unreachable. runAgentVerb opens
  rowHeadSession with indexed parts, or the roster ID/cwd/name fallback through openSession without custom options.
- Resume keeps continuation resolution and liveElsewhereQuestion on the normal manual path: Cancel opens nothing;
  acceptance resumes the head even if an older part is live; rowOpenId shows an already-open row. It never calls the
  daemon verb IPC; background jobs retain Attach.

## Job activity (#628)

- Only matched live bg descriptors supply status/waitingFor. waiting requests attention, including hosted done; busy
  supplies Working/Active when head turn is open or unknown even for blocked/done. Known closed PTY/transcript
  evidence wins; closed working retains static background work.
- Projection never writes head-turn evidence from descriptorStatus: even newer idle cannot close a validated turn.
  Busy fallback leaves projected headTurn undefined, not an invented open turn; lifecycle waiting reports unknown as
  closed only for the title.
- Blocked idle keeps waiting ring/Blocked even attached, suppressing head busy, background work and response-ready
  but retaining unseen output. OSC 9 attention still takes precedence. Unhosted done/stopped/failed suppress
  activity.
- Open working head turns animate; agents/shells/monitors/cron at the prompt share the static background glyph. Only
  agent tasks contribute to the agent count.
- A genuine non-attach PTY keeps foreground conversation activity only without a live selected job; finished
  conversationOwn can do so too. Attach clients always retain job projection, including missing status/age and after
  terminal states.
- Missing/mismatched bgJobId selection reads Activity unavailable, even with a PTY. Initial and incremental sidebar
  paths must pass the representative row so merged members retain the marker. Unhosted nonterminal activity says
  Liveness unknown, never dead; terminal jobs show Not running, hosted idle done an idle dot.
- backgroundActivityLabel is sidebar-only: valid working usually has empty status text, but attention says Needs
  attention even with invalid evidence. Blocked idle stays Blocked; hosted idle done says Idle; terminal labels are
  Job done/stopped/failed; missing/invalid evidence says Activity unavailable. Foreground resumes use current icon
  text.
- The single .session-icon owns the diagnostic tooltip: activity, separate job state, valid updatedAt as local-time
  job metadata, and in-flight labels or unavailable diagnostic. Accessible text is the short icon title plus
  distinct status; detailed metadata stays in title. Remote attention uses its own title; .session-status has no
  tooltip.
- Initial builds and applyStateClasses refresh the same projection. Agents retains state labels, icon tooltip and
  startedAt age; background activity has no descriptor-status age.
- Sidebar activity comparisons include identity/membership, state, hosted, attachment, descriptor status/waiting,
  normalized tasks and ownership; tokens/tempo/detail/display-only fan do not rebuild projects. Unknown formats,
  backwards timestamps, missing/corrupt evidence degrade activity but grant no verbs.
- Last validated registry/head evidence remains a fallback; silent jobs never expire by quiet time, and updatedAt
  orders evidence rather than proving head-output freshness.
- **UNVERIFIABLE:** Accepted descriptor-only limitation: with no head-turn evidence or an API-error-open turn, a
  frozen busy descriptor can still display Working. This fallback is intentionally retained; real CLI behavior is
  not qualified here.
- IN_FLIGHT_KINDS includes artifact_watch for the format canary; runtime accepts future nonempty string kinds with
  label/known, formatting Unknown activity (<kind>) and truncating kind at 40 characters plus ellipsis. Tooltip
  lists labels; canary separately rejects unknown kinds. inFlightKinds retains each label and known flag.
- inFlight.tasks is a nonnegative safe integer and remains numeric inFlight. queued/drainableMonitors default to
  zero if absent or invalid; drainable monitors are metadata, never additive/subtractive activity. Wrong required
  types, blank kinds or malformed fan invalidate evidence; only terminal jobs may omit inFlight. Canary separately
  flags malformed optional counts.

## Exact activity selection and diagnostics (#719)

- selectBackgroundActivity returns entry/source/selection/unavailable in order: explicit row job/session pair, exact
  validated open attach, unique identity job targeting head, unique head roster entry. Conflicting/missing explicit
  identity never falls through; ambiguous head never picks by order.
- Non-head job identity remains membership only. All sidebar/grid/Agents/transcript adapters must pass the same
  accepted row/selection; real resumed foreground PTYs retain foreground rules and attach never takes that branch.
- Evidence stays keyed by job ID across main, task worker, snapshots, registry queries and rekeys, with per-job
  monotonic times. Invalid reads retain lifecycle with invalid evidence; removal evicts the contribution; equal
  last-valid timestamps can repair corruption, older valid evidence is rejected.
- Hosting/selected-source changes repaint with Agents closed. CLI omission retains normal reachable verbs;
  unreachable disables daemon verbs independently of Transcript.
- Accepted project commits and roster changes feed the pure projection observer; main.log gets one
  [session-projection] JSON record per changed logical scope/root with build/generation/roster provenance and
  deciding inputs. Omission alone is silent while provenance updates. Bounds/privacy: docs/activity-trace.md.

## Descriptor scope, terminal job evidence and orphaned members

- Descriptor scope and orphaned-member boundaries are stated under Sidebar membership. Task terminal timestamps
  travel in snapshots and survive rekeys; terminal evidence ends known tasks at/before its time, including after a
  roster contribution disappears.
- The selected job watermark excludes older replayed CLI tasks without ending another job's own contribution.
  Unique-job fallback preserves known tasks and unenumerated in-flight work; corrupt reads can be repaired at the
  last valid timestamp, never with older evidence.

## Header counters

- #agents-viewer-count shows N running · M finished and K external only when nonzero. Running counts hosted bg jobs;
  finished counts unhosted jobs and promoted interactive jobState rows. Independent interactive rows count external
  and remain visible regardless of Finished. agentIsLive treats interactive entries as live.

## Group by

- #agents-group-by persists agentsGroupBy under localStorage.agentsGroupBy: none/state/project, default state for
  unset/invalid, with index.html selected state. Reads/writes catch storage errors; default is not written until
  user choice and failed writes still apply for the session. Explicit none/project preferences are retained.
  Use readAgentsGroupBy and normalizeAgentsGroupBy.
- groupAgentEntries is pure, drops empty groups and preserves already-filtered/sorted row order. none produces one
  unlabelled flat group with no headers or collapse. sortAgentEntries runs before grouping.
- AGENT_STATE_META is the single state-group order/label/emoji map; agentStateMeta is its lookup. Order is working,
  blocked, idle, running, done, stopped, failed, external, unknown. Hosted running/done use idle, interactive always
  external, unfamiliar states unknown.
- State emojis are map literals in aria-hidden spans at the start of .agents-row-state in every grouping mode;
  labels remain plain text, project group headers have no emoji. Add
  new states to the map or they fall into Unknown.
- Project key is projectRoot || cwd verbatim, including case/trailing separators; absent means No project. Labels
  use the final segment with either separator, then parent/full-path disambiguation. Live groups first (interactive
  counts live), then localeCompare sensitivity base, No project last within rank. agentIsLive supplies the live
  rank.
- Group/subgroup headers are not .agents-row; data-collapse is handled before row clicks. Regroup/collapse preserves
  agentsSelectedKey and detail/verbs even for hidden selected rows. Titles/data-collapse use agentsEscapeAttr,
  labels escapeHtml.
- Headers are keyboard buttons with role, tabindex, aria-expanded and aria-hidden chevrons; click/Enter/Space
  toggle. Collapsed headers retain label/count, hide rows and, for projects, children; subgroup collapse hides only
  its own rows. Use toggleAgentsGroup.
- agentsCollapseKey scopes state:<state>, project:<root-or-cwd>, worktree:<project>|<worktree>; No project uses project:.
  agentsCollapsedGroups preserves insertion age through pushes/modes/Finished; JSON persistence catches errors,
  filters invalid JSON/nonarrays/nonstrings, deduplicates and caps at AGENTS_COLLAPSE_MAX by evicting oldest. Absent
  groups keep keys until eviction. Use parseCollapsedGroups for persisted data.
- #agents-group-worktrees uses localStorage.agentsGroupWorktrees ('0' off, anything else on); read/write catches.
  Outside Project it stays visible but disabled, refreshed every render, and grouping ignores the option.
  renderAgentsView refreshes disabled each render; #agents-worktrees-toggle:has(input:disabled) greys the label.
- Project worktree children appear only for multiple worktreeRoot || cwd keys, never No project; single-worktree
  projects stay flat because a subgroup would repeat the project header. Labels use main for projectRoot, otherwise
  disambiguated directory names excluding main. Order is live, main, label; project count stays total and subgroup counts local.
- CSS contract: sticky group headers use 1.2em over 12px rows, weight 600, more top padding; counts are
  smaller/muted/400. Subgroups use 1em/600/muted/indented/nonsticky and nested rows indent only.

## Project and worktree roots

- resolveProjectRoots returns {projectRoot, worktreeRoot} for a cwd, including subdirectories. CLAUDE_WORKTREE_RE
  matches only the outermost .claude/worktrees/<name>, either separator, without filesystem access so deleted
  worktrees still resolve.
- Other layouts (.worktrees, .claude-worktrees, .work-files/worktrees) use Git when present. Do not substitute
  synchronous resolveWorktreePath: its existing-ancestor/exact-layout contract cannot resolve arbitrary git worktree
  add paths. Its layout source is WORKTREE_DIRS in derive-project-path.js.
- For an existing directory, run one execFile argv: git -C <cwd> rev-parse --git-common-dir --show-toplevel, with
  cwd and GIT_TIMEOUT_MS. Worktree root is toplevel; project root is parent of common .git, otherwise toplevel (bare
  repo/submodule).
- gitEnv strips **all** `GIT_*` from supplied env, including discovery limits, then localGitEnv sets `LC_ALL=C`,
  `LC_MESSAGES=C`, `LANG=C` and removes `LANGUAGE`. Preserve other injected values; never merge ambient env or
  mutate input.
- Missing/nonrepository paths, Git failure/timeout/throw fall back to cwd/cwd; resolver does not throw. Submodules
  group as independent projects; symlink/case spelling can produce separate groups.
- Every roster row gets cached roots or immediate pattern/cwd provisional roots. resolveMissingRoots queues
  uncached/nonpending cwd at ROOT_CONCURRENCY without delaying reconcile/get-bg-agents; changed results
  scheduleRebuild, unchanged provisional results do not.
- rootCache caps at ROOT_CACHE_MAX, evicts oldest and caches failures. No invalidation while running:
  move/delete/new repo/timeout retains first answer until eviction or stop/reinit. stop clears queue/cache and
  generation drops in-flight results; resolver remains injectable.

## Dispatch

- BACKGROUND_PERMISSION_MODES offers Accept Edits, Auto, Plan, Bypass; project changes preselect effective supported
  permissionMode, otherwise Accept Edits. Bypass is dangerous styled; payload sends selected permissionMode and
  dangerouslySkipPermissions false. Accept Edits/Auto may still stop for approvals.
- The set follows the maintainer's proposed background choices for #501; it is kept in one constant,
  BACKGROUND_PERMISSION_MODES, so it can be revised.
- Agent is optional free text: getBgAgents is jobs/sessions and listSubagents recorded transcripts, neither a
  definition catalogue; do not populate an Agent select from them. Empty text omits --agent; a catalogue requires
  separate IPC.
- Additional Directories is one path per line; addDirs remains a string. splitAddDirs trims lines/drops
  blanks/preserves commas and emits one --add-dir per path. Inherited comma-separated session settings convert to
  lines; retain sandbox/prelaunch/error/stale-project guards.
- dispatchArgs inserts -- before prompt because --add-dir is variadic. Optional name/agent flags are exact argv
  entries. parseDispatchOutput returns the first standalone eight-hex token, tolerating ANSI; absent ID still
  returns ok true/id null and the job arrives via files.
- **UNVERIFIABLE:** External CLI trust refusal remains a pitfall: a never-trusted cwd can require opening Claude
  once to accept trust; dispatch exposes the CLI error. claude logs screen ANSI is not used.
- Layout contract: .dispatch-agent-dialog scrolls at max-height calc(100vh - 32px), overflow-y auto, direct flex
  children do not shrink. Top-aligned labels and Project/Name/Agent/mode share right-column edges; Prompt/Additional
  Directories span rows; Project reuses .settings-select and overrides stay dialog-scoped.
  e2e/dispatch-dialog.spec.js stops the background service and replaces get-bg-agents with an empty roster,
  so the dispatch layout journey never invokes the real CLI through that roster path.

## Background continuations (#639)

- A complete unambiguous fresh continued-in record plus a hosted cached job proves background identity; any target
  descriptors must agree on one bg job. Snapshot IDs/byte offset before spawning; only a target absent from that
  snapshot in appended tail can re-key.
- scanContinuationIndex's torn-tail rule assumes continued-in records put type first; the remaining key order
  is irrelevant. A cut first key stays unresolved; a complete non-type first key, parentUuid/message key,
  or leading type other than continued-in identifies an ordinary tail. Records can recur mid-file; the parser
  retains their order. See cli-session-state.md, "Conversation continuations", for the observed CLI interface.
- Partial records already present at spawn and rewritten prefixes never become fresh. Require this tab's submitted
  /bg (optional args) or confirmed button handoff; Ctrl+C/CLI cancellation revokes typed authority, empty
  confirmation Enter preserves it. Another process or daemon-worker ancestry cannot authorize taking this PTY.
- Check background proof before closest-writer cache and before requiring a target transcript. Job/descriptor
  notifications reconsider only unresolved fresh continuations, without scanning folders/subagents, even with Agents
  closed. Ambiguous links/interactive strangers never re-key.
- Pre-spawn snapshots yield between scanContinuationIndex chunks; large resumes still wait for the full scan. Re-key
  target snapshots and exit-tail freshness drains remain synchronous. Any off-main move must preserve freshness and
  unambiguous identity (ADR 0004).
- Complete typed proof requests source persistence even when a distinct live tab holds destination; copy metadata
  after job caching, keep both PTYs/tabs, return false so fork/clear/bookkeeping continue. Copies/callbacks
  deduplicate source/target/job tuples; pending/refusal logs occur once per tuple and report copy state. Later
  detection can publish after destination exit with proof rechecked.
- sidebar-bg-sessions retains original conversation fields/predecessors, suppresses a separate target row and keeps
  bg membership. Collision nameSource cannot win through file/CLI/descriptor fallback; Agents prefers Switchboard
  rename/original title for collisions/proven continuations, but independent job names remain. Handoff sends /bg
  only, no --name/suffix.
- Before publishing re-key, db.rekeySessionMeta copies name/star/archive atomically while retaining source metadata.
  session_meta_fields has per-field monotonic revision/source; newer target wins, including false values. Only user
  rename revisions count as names; newer transcript titles cannot defeat them.
- Legacy fields have no revision: target wins ties; original name equal to cached title is a
  title. Copied legacy rename gets user source/revision zero. Cache/query worker carry revisions; sidebar selects
  newest genuine rename, including cleared name, before original title; old metadata cannot mask a new head rename.
- Renderer re-key preserves xterm/open-set position and migrates activity, panels/toolbar owner,
  panel-shell ownership/in-flight flags, last activity, sandbox, PTY generations, pending opens/restore entries,
  output buffers and grid handlers. Head-turn revision/time/unread migrate, with newer destination evidence winning;
  ordered prompt hints retain adapter state and maps/row select the new head before projection.
- In-flight panel-shell completion reads migrated owner from its original state object; physical panel:<old> PTY ID
  stays until close.
- Background payload crosses preload and attaches in the preserved terminal. open-terminal replaces only the proven
  handoff's interactive PTY after job-ID validation; button confirms/re-keys before releasing physical exit.
- Typed /bg plus one fresh continuation holds an exited source for holdContinuationExit's literal 15000 ms even
  before the job watcher catches up; re-key still requires background target and hosted cache. Job/descriptor
  notifications retry, partial tails retry at its literal 1000 ms, expiry releases ordinary exit. Old links without
  this tab's command never delay process-exited/task-owner death/activity end.
- session.forked traces include kind background/jobId even when Diagnostics starts later. /clear and fork retain
  their existing ownership/freshness rules; background-only metadata migration must not leak into them.
- Typed commands not observed as text (up-arrow recall/slash-menu completion) cannot arm the exit hold; without a
  cached job at exit, they may fall back to a separate attach row.
- Each pre-spawn scanContinuationIndex chunk uses its maxBytes parameter (default 1024 * 1024); retain yielding
  between chunks, with no total byte cap. Descriptor retainAfterMiss uses GET_STATUS_PROBE_THROTTLE_MS and
  PROBE_TIMEOUT_MS; cached waiting cannot establish terminal confirmation.

## Send to background

- The session header/sidebar action uses send-session-to-background for one local tab; there is no grid Send action.
  Busy copy leads Sending now stops the running command.; Cancel closes the question, queues nothing, and the user
  retries when idle. Refusals put direct instruction in body and session/path in collapsed Details.
- harnessBackgroundReason disables the renderer action when capabilities.bgJobs is false, naming the CLI. The
  shipped IPC filters force but has no bgJobs capability check; handleSendToBackground relies on ordinary
  eligibility, composer, status and transcript/continuation checks, not a guaranteed provider-capability refusal.
- Before writing, backgroundRefusal rejects absent/exited/plain/attach/remote/sandbox/prelaunch sessions, duplicate
  handoff, pending composer text, unavailable status and waiting dialogs. Running subagents require appConfirm;
  cancel writes nothing.
- A busy session without force returns code busy and writes nothing; renderer asks once then retries force true.
  force still cannot bypass waiting/unknown status. It permits busy at submission and the text-to-Enter recheck;
  proof/deadline are unchanged.
- The composer tracks /bg before PTY write and Enter after submission using noteUserInput. Clear only a dangling
  lone-Esc partial first; other partial sequences retain parser rules. Failed/throwing text write restores prior
  fields on the same object.
- The literal 300 ms text-to-Enter gap checks binding/exit/status/text/inPaste/lastInputAt; any keystroke, even
  net-zero, withholds Enter. Busy without force, waiting, unknown or composer change leaves residue and a useful
  failure. Never send a recovery Enter or append /bg/bg; pending composer text blocks later triggers/retries.
- findHandoff requires a new source continued-in target and one unique live bg descriptor naming it with valid
  JOB_ID_RE, even without status. Snapshot existing links before writing; unreadable full snapshot gets one retry
  then zero-write refusal because an empty snapshot could let an earlier handoff prove this request.
  Link alone, unrelated job, malformed ID or ambiguous matches never confirm.
- createContinuationReader uses scanContinuationIndex with BigInt dev/ino/birthtimeNs and mtimeNs before/after
  scans; equal-size changes restart, only verified matching-head growth resumes. Growth during a chunk returns no
  result but retains cursor/pre-scan identity; replacement/non-growth discards both. BigInt stays internal.
- Fresh descriptor scans, not cached waiting status, drive confirmation notices. Show terminal-confirmation notice
  only after BG_CONFIRM_NOTICE_MS continuously waiting without proof; descriptor deletion resets that window even if
  retainAfterMiss keeps cached waiting.
- BG_HANDOFF_TIMEOUT_MS bounds confirmation while PTY runs; BG_HANDOFF_EXIT_TIMEOUT_MS bounds after exit.
  wireSessionPty marks physical exit and shuts MCP immediately but holds ordinary notification/map cleanup; success
  suppresses, failure releases with notice. Never kill the exiting CLI while proof is pending; after proof, kill a
  lingering source after BG_HANDOFF_EXIT_TIMEOUT_MS.
- Output/descriptor subscriptions live only during handoff; waitForChange's literal 100 ms maximum also covers
  transcript-only changes without idle polling.
- The tab-input-lock FIFO is keyed by session object and shared with triggers. Handoff refuses a held/queued
  trigger; admitted triggers wait under their own deadline. This prevents text/Enter interleaving while typed
  terminal answers keep their normal route. Physically exited held records cannot reattach as live PTYs; reopening
  asks the user to wait for the handoff result, then open the conversation from the sidebar.
- Button completion destroys the original entry and replaces any non-attach or closed target before opening
  { type: 'attach', jobId, cwd } under the new ID, unless the continuation event already re-keyed that entry.
  It follows the active tab without stealing another selection, drops old local PTY activity with
  dropLocalPtySession(oldId, backgrounded), and restores original openSessions position. An already-rendered grid
  may append the card until next sidebar-based layout. This drops the same local state as applyProcessExit.
- Set bgRestore/held bg intent before awaiting attach; failed attach retains intent/error for restart, close drops
  it. Never copy merged-member metadata onto the new conversation. If source closed/replaced during IPC, report the
  completed move without reopening or changing replacement liveness. Restore intent uses keepAttached.
- Success says closing detaches; attach failure directs retry through sidebar. A hand-typed /bg is followed by
  continuation detection, not this button action. Quit/Restart/window close reuse the exit batch.
- persistBackgroundHandoff asynchronously calls sessionCache.resolveSessionContinuations with the same
  cliSessionState.liveElsewhereChecked(id, sessionHasPty, ptyPids) lookup as the session-continuations IPC.
  writer.refreshFolder updates the matching fileMtime, then notifies background-handoff. Failure logs [bg-handoff] and emits no notification; IPC result does
  not await indexing.
- Confirmed button and proven typed handoff share persistence; later source writes refresh independently. Capture
  original source ID/folder/exitDrain, coalesce equal BigInt stamps, rerun changed stamps and force one exit-drain
  pass. Stat/resolve/refresh/drain failures warn per failed pass; indexing never authorizes re-key.

### The button types `/bg` (#661)

- Decided (Jean-Baptiste, 2026-11-19): submit the CLI's /bg rather than reproduce handoff with /exit plus respawn — do not revert; pinned by test/bg-handoff.test.js and test/bg-handoff-main.test.js.
- sendToBackground has no decideRoute/respawnJob port. A formerly backgrounded conversation gets a new CLI job;
  collision naming belongs to name policy. Agents Respawn and saved restore retain respawnForHandoff.
- Measured 2026-11-19 with CLI 2.1.302 on Windows 11, using a real claude.exe in node-pty ConPTY,
  a throwaway cwd and --model haiku: /bg then Enter 300 ms later during a 40-second Bash tool did not defer.
  From Enter, the job appeared at +758 ms, the tab descriptor disappeared at +813 ms, the bg descriptor
  appeared at +2314 ms (without status for about 1.1 s), and the PTY exited 0 at +3434 ms. The job was busy
  at +3948 ms and idle at +12129 ms. The tool was killed with exit code 137, never rerun; its output file
  never appeared and the job ended blocked at its prompt. Unlike CLI 2.1.300 (2026-10-15), which reran the
  tool, this measured hazard is interrupted work and an early-ended turn. Do not promise deferral or rerun.
  waiting remains forbidden because Enter could answer a dialog; that waiting case was not remeasured.
- Decided (author not recorded, 2026-10-21): exit handoff waits for busy turns and never passes force — do not revert; pinned by test/bg-handoff.test.js (T20–T20d) and test/session-exit-background.test.js.
- Decided (Jean-Baptiste, 2026-11-25): shell is eligible like idle, without force or withheld Enter, inventory ready — do not revert; pinned by test/bg-handoff.test.js (T31–T31e).
- **UNVERIFIABLE:** shell does not distinguish background Bash from foreground ! commands/bash mode. composerState
  catches unsent !/!ls, but Ctrl+U/Ctrl+W or unobserved input can leave CLI bash mode invisible to the model. /bg
  during a foreground ! command remains unverified.

## Continuations already hosted

- Before PTY write, checkContinuations calls continuationJobCheck(oldId). Known live ownership refuses duplicate
  /bg; known-dead continuations allow ordinary handoff. Retain established owners even when later transcripts are
  unreadable/torn.
- Sample all sibling jobs before reporting uncertainty, independent of directory order; traverse deeper transcripts
  even through unknown jobs. The synchronous liveJobCheck fallback excludes sampled uncertain IDs and excludeJobId
  so they retain classification without hiding roster-only live owners.
- Return jobs for established owners and unknownJobs with ID/name/conversation/state. Main checks owners first;
  respawn and strict Stop still refuse known false.
- For identifiable uncertain jobs, ask Stop the old job (default), Keep it and continue, or Cancel while holding tab
  input. The question keeps plain opening then session/job labels. Stop revalidates foreground eligibility and exact
  binding after fresh ownership reads before every stop.
- Fresh dead liveness skips Stop; fresh live (including idle done) or unknown uses ordinary checked runStop, not
  strict Stop whose parent-PTY guard would refuse. Failure cancels with its reason, never user decline. ACK alone is
  not death; recheck graph after stopping and require known/no owners/no unknown jobs.
- Every acknowledged stopped ID also needs positive end evidence. After that action, known stopped/failed with
  non-live worker evidence is accepted for moving foreground only; never treat done alone as end, process-death
  proof for deletion, or permission to ignore a respawned live worker.
- Capture workerIdentity only when the real roster/process-table classifier proved live: jobId/pid/procStart. For
  those IDs force fresh process probes; others use normal refresh. Fresh absence or differing readable creation
  stamp proves the observed incarnation ended; current live worker/descriptor wins. Stale/failed/unreadable identity
  cannot prove absence; job state/session must still match.
- Carry identities into graph rechecks rather than permanently excluding jobs. Final checks also receive stopped IDs
  and refuse workers live again, including done without hosted owner and stopped/failed with late publication;
  non-live terminal samples retain the skip. Callers without stopped history retain ordinary terminal skips.
- Main polls unproved stopped IDs immediately then with literal 250 ms waits, bounded by its 5000 ms sample-start
  deadline checked before every ID and after waits. Proven IDs stop polling; an in-flight sample may exceed that
  deadline by the process probe timeout. Stored-identity probes use one sample, not delayed supervisor confirmation.
- Revalidate tab/cancellation after every sample; recheck graph after all proofs. Stops/graph work are outside the
  polling budget and handoff confirmation deadline starts afterward. Latest-live pending IDs choose did not stop in
  time; otherwise could not confirm ended. Partial failure lists acknowledged IDs without claiming death.
- Keep approves only displayed job IDs then retraverses; new unknown IDs ask again and live owners always refuse. A
  job may appear in at most two questions; a third cancels. Unknown recheck without identifiable jobs after consent
  cancels; initial unknown traversal with no identified job logs and proceeds.
- User/unanswered Cancel is declined and quiet only without stop errors/acknowledged stops; it does not block a busy
  sibling exit row. CLI cancellation, eligibility/refusal/recheck failures keep notices; stop errors and prior ACKs
  remain visible even after later Cancel. Both actions use the same main handler.
- IPC accepts only force; AbortSignal is a separate internal parameter. askContinuationChoice authenticates token,
  sender webContents and mainFrame for shown/answer. Renderer acknowledges only mounted dialogs; the question
  timeout starts then, not while queued.
- Timeout/abort/external exit/renderer loss sends bg-continuation-choice-cancel with token. closeWith settles queued
  or mounted dialogs without stale answers; abort is immediate even queued. The separate BG_HANDOFF_TIMEOUT_MS
  confirmation starts after questions/stops.
- Strict stop still has a check-to-command incarnation race; handoff history does not enable new
  deletion/process-death policy for other callers. Test boundaries here are Node/VM ports, not a live
  Electron/daemon.
- Test pointers for handoff edges: test/bg-handoff.test.js T29/T30 (prewrite), test/bg-handoff-main.test.js
  (known/unknown owners, ordinary Stop, post-stop proof and IPC filtering), test/bg-duplicate-1020.test.js
  (torn/deeper tails and sibling order), test/send-to-background-renderer.test.js (mounted/queued choice
  cancellation and quiet decline). The main harness loads handleSendToBackground with loadAppFunctions.

## Exit handoff batch (#546, H1)

- runExitHandoffs(ids, deps) is main-owned, takes send/status/waitForChange/now/busyBoundMs/signal/progress and
  preserves input order. Rows start concurrently; busy emits waiting and polls changes with literal 1000 ms maximum
  until EXIT_BUSY_WAIT_MS. Deadline returns busy-timeout; waiting/unreadable returns needs-answer/refused before
  send; shell sends like idle.
- Ready emits moving before send, settled emits done/result. First pre-write failure cancels other unwritten rows
  immediately; already-started sends finish. A refused single-tab result counts pre-write; failures after send do
  not cancel peers. User cancellation follows that rule.
- External signal.reason.external resolves immediately with confirmed results, unresolved started rows pending and
  unwritten rows cancelled. Late results/progress cannot change that snapshot or mark unconfirmed jobs for bg
  restore; old IDs rely on continued-in.
- runExitBackgroundBatch follows single-tab registration before stop-session, reads realSessionId || id, and
  delegates to handleSendToBackground with internal signal and no force. Busy waits release timer/subscription on
  abort. Module-scope runExitBackground is read lazily, starts as empty-array resolver, assigned during
  startApplication; preload exposes exitBackground/exitBackgroundCancel/onExitBackgroundProgress. Busy waits
  subscribe through cliSessionState.
- Renderer exitHandoffs retains old IDs, entry object and attempt. Both session-forked and IPC result rekey with
  spawnAttach false; markExitBackground saves a closed attach/bgRestore/held bg entry at original position. Keep
  literal activity re-key calls; result covers source-exit-before-metadata-ACK without event. Use rekeySessionTab
  for both paths.
- exitBackgroundAttempts keeps successful marks through renewed consent. Recovery calls attachBackgroundContinuation
  once per confirmed entry and always releases hold, including save rejection. Progress/confirmation/cancel share
  persistent exit-background notice; external exits suppress late attaches. See
  window-frame.md#exit-handoff-backend-546-h1.
- Exit-batch failure rows use exitBackgroundFailure; its callers pass the lower-case action verb for both
  visible text and logs. Busy-timeout and needs-answer retries say Exit on Windows, Quit on macOS/Linux,
  close for a window close, and restart to update for an update, matching the exit dialog wording.
  A declined/cancelled row without a specific error reads "Moving was cancelled."

## Running the CLI

- runClaudeCommand uses the selected login-shell profile with quoteArgvForShell, except native Windows profiles use
  resolveWindowsClaude for direct argv safety. LIST_TIMEOUT_MS and VERB_TIMEOUT_MS bound list/verb operations; never
  substitute historical measured durations.
- resolveWindowsClaude tries PATHEXT names only, not extensionless sh shims; native .exe/.com runs directly,
  recognized .cmd/.bat targets use their executable or Node + `cli.js`, otherwise escaped cmd.exe /d /s /c with
  multiline arguments refused. It returns {program,args,verbatim} or {error}.
- How PowerShell resolves a .ps1 script before PATHEXT names, and the shim pattern trigger launches share with
  resolveWindowsClaude: trigger-watcher.md, "Naming a session through a trigger".
- Opaque cmd shim command path is escaped once, arguments twice because %* reparses them. Never double-escape the
  path or partially reproduce an invocation that adds behavior.
- SHIM_INVOCATION recognizes an entire line only: optional npm endLocal & goto #_undefined_# 2>NUL || title
  %COMSPEC% & trailer and optional PATHEXT .JS removal, then %_prog%, %~dp0\node.exe or node with a quoted
  %dp0%/%~dp0 .js path and no intervening options, or a quoted .exe target alone, followed only by %*.
- The bundled-node existence probe is not an invocation. A --require bootstrap, bare .js target, redirect or unknown
  trailer makes the shim opaque so its whole behavior runs. cmd-shim 4.0.x separate ENDLOCAL needs no trailer; both
  real npm trailer forms are pinned by test/stock-npm-shim-windows.test.js.
- SHIM_INVOCATION is shared with the PowerShell helper in src/main/terminals/shell-profiles.js; headlessClaudeLaunch
  uses the same resolver for schedules. Keep these paths aligned, not duplicated approximations; see
  schedule-runner.md, "Windows launches".
- Timeout kills the client process tree through stopProcessTree, except --bg kills only the client because it may
  have started the daemon. Resolve on close to drain stdout, or runClaudeCommand's literal 1000 ms exit grace if
  inherited daemon pipes never close.
- parseCliList tries strict JSON then arrays beginning/ending on their own lines, bounded by MAX_NOISY_CANDIDATES
  (32 each). Same-line noise or an earlier unrelated valid array can defeat intended parsing; failed parsing reports
  daemon unreachable.
- stripShellNoise drops only leading recognized shell job-control diagnostics; the CLI's own stderr stays verbatim.
- rm runs from home because Windows refuses to remove a live process's cwd; stop/respawn use roster cwd if it exists,
  else home, since Respawn's brief needs the job cwd. A global
  WSL profile can address a different daemon/job directory from the Windows roster; attach launch profile handling
  is separate.

## Persistent handoff and restore errors (#566)

- Failures are keyed separately Send to background, Attach background and Restore. Restore/missing-transcript groups
  merge by member operation ID, update repeated members, retain earlier failures until their success or Dismiss, and
  clear only matching members.
- Refused/rejected IPC produces persistent Dismiss alerts with session ID/name/location, reason and usable
  sidebar/Agents/terminal recovery. Plain resume points to sidebar, not Attach; external refusals name PID/actual
  descriptor cwd, never nonexistent Stop/Close. Missing index names Reindex all sessions; cleanDisplayName sanitizes
  names.
- Automatic restore/background-open failure removes the failed terminal entry, returns false and lets the batch
  continue. Automatic or already-held retries preserve skippedWorkingSetEntries for later persistence/retry; manual
  attach without a hold adds no saved slot. Successful open consumes the hold; later close removes it from saves;
  ordinary manual resume keeps rejection behavior.
- Call onOpenError with the original attach error before cleanup. Confirmed source handoff clears its error while
  failed destination attach retains its own. Successful group members never clear peers.
- Only automatically retryable indexing uses transient progress cleared on completion; user-choice
  indexing holds remain persistent and mixed batches separate progress/failure. Group updates preserve stack
  position/return focus. Already-in-progress handoff is informational; remote/sandbox/plain refusals explain
  continued terminal use. Success/consent retain transient/question behavior; Agents errors stay in its detail.

## Non-obvious behaviors

- Agents is a sibling of #jsonl-viewer; hiding #terminal-area preserves grid state. hideAllViewers, Agent Files,
  Settings and grid call hideAgentsView({restore:false}); only the toggle restores terminal area.
- localStorage.agentsViewActive uses 1/0; init saves agentsOpenAtStartup and app calls restoreAgentsViewAtStartup
  after working-set restore. agentsShowFinished uses 0 to hide; grouping keys are specified under Group by.
- Keep min-width:0 on #main, horizontal list scrolling, wrapping header controls and nonshrinking New agent so
  narrow windows/wide sidebars do not clip controls.
- #agents-viewer-header participates in window-frameless header insets (--strip-inset-right and collapsed-sidebar
  left inset); labels are no-drag. New top-of-main views must join those CSS lists. See window-frame.md.
- **UNVERIFIABLE:** The CLI itself refusing rm/respawn on live jobs is NOT verified. Never rely on it instead of
  shipped UI/IPC/main guards. Dispatch output format drift may lose automatic row selection (id null), not
  successful job creation.

## Key files

| File | Role |
|---|---|
| `src/main/bg-agents/bg-agents-roster.js` | Pure: `parseJobState`, `parseCliList`, `mergeRoster`, `dispatchArgs`, `dispatchRefusal`, `isHostedJob`, `parseDispatchOutput`, `JOB_STATES`, `JOB_ID_RE` |
| `src/main/bg-agents/bg-agents.js` | Watchers over `~/.claude/jobs/*/state.json`, descriptor subscription, `reconcile()` through `claude agents --json --all`, `runVerb`, `dispatch`, `liveJobCheck`, `onChange`; `projectRoot`/`worktreeRoot` on every entry, cached |
| `project-root.js` | `resolveProjectRoots(cwd)`: the `.claude/worktrees` pattern, else one `git rev-parse`; never throws |
| `delete-session-guard.js` | `deleteSessionRefusal`: the fail-closed liveness check `delete-session` runs first |
| `src/main/bg-agents/bg-agents-ipc.js` | `get-bg-agents`, `check-bg-agent-verb`, `bg-agent-verb`, `dispatch-bg-agent`, `bg-agent-live-job`, `restore-background-job`, the `bg-agents-changed` push; `respawnForHandoff` on the returned unsubscribe function |
| `src/main/bg-agents/bg-worker-liveness.js` | Pure: `classifyWorkerLiveness`, `liveWorkerDescriptor` (see "Job states") |
| `sidebar-bg-sessions.js` | `mergeLocalBackgroundSessions`: local background rows and continuation merging for the sidebar |
| `src/main/app/session-exit.js` | `runExitHandoffs`, `EXIT_BUSY_WAIT_MS` (see "Exit handoff batch") |
| `cli-session-state.js` | `onDescriptorsChanged`, `readAllDescriptors`, `kind`/`jobId` on live-elsewhere |
| `bridge-session-id.js` | Shared case-sensitive suffix for job `cse_` and descriptor `session_` bridge ids |
| `src/main/terminals/pty-ops.js` | `detachPty` |
| `src/main/bg-agents/bg-handoff.js` | Eligibility, `/bg` submission, continuation/descriptor proof, bounded exit hold |
| `main.js` | `runClaudeCommand`; the `type: 'attach'` branch of `open-terminal`; detach in `stop-session`; `bgAgents.init` and `bg-agents-ipc` wiring; renderer unsubscribe on window close, `bgAgents.stop()` on app quit |
| `public/agents-view.js` | The view; `agentJobIsLive`; `groupAgentEntries` (Group by); `bgAgentSessionIds` for the sidebar badge |
| `public/resume-guard.js` | A live `kind: 'bg'` descriptor answers `{ attach, cwd }` |
| `public/dialogs.js` | `showDispatchAgentDialog` |
| `public/app.js` | `persistWorkingSet`, `runRestore`, `prepareBackgroundRestore` (see "Restore of background sessions"); the Send-to-background confirmation |
| `public/stop-session-ui.js` | `planSessionStop` (Stop on an attach tab) |
| `src/main/projects/project-delete-stop.js` | The strict `checkStop`/`runStop` consumer (see "Guarded stop ports") |
| `public/shortcuts.js` | The rebindable `agentsToggle` (default Primary+Shift+`A`) |

## Tests

Pointers for changes in this area; these are not a request to run live tests. Keep source-extraction harness dependencies and launch anchors intact.

`test/bg-agents-restore.test.js` pins `unlistedFixture` uptime to 3600 seconds by default. A roster dated
60 seconds ago otherwise predates boot on a freshly started CI host and incorrectly sends F4 down the respawn path.
The fixture accepts an `uptime` override; the regression checks the same roster with 30 seconds (`dead`) and
3600 seconds (`unknown`) through the real `conversationCheck`, and F4 asserts that no verb was called.

- `e2e/dispatch-dialog.spec.js`
- `test/agents-view-pure.test.js`
- `test/bg-agents-522.test.js`
- `test/bg-agents-882.test.js`
- `test/bg-agents-ipc.test.js`
- `test/bg-agents-restore.test.js`
- `test/bg-agents-roster.test.js`
- `test/bg-agents.test.js`
- `test/bg-continuation-639.test.js`
- `test/bg-continuation-641b.test.js`
- `test/bg-duplicate-1020.test.js`
- `test/bg-handoff-main.test.js`
- `test/bg-handoff-trigger.test.js`
- `test/bg-handoff.test.js`
- `test/bg-rekey-renderer-639.test.js`
- `test/bg-worker-liveness.test.js`
- `test/canary-bg-agents-files.test.js`
- `test/canary-cli-session-state.test.js`
- `test/check-docs.test.js`
- `test/delete-session-guard.test.js`
- `test/dom-agents-view.test.js`
- `test/dom-dispatch-dialog.test.js`
- `test/dom-older-hosted-bg-1146.test.js`
- `test/dom-row-action-errors.test.js`
- `test/dom-sidebar-bg-activity-628.test.js`
- `test/git-locale-docs.test.js`
- `test/open-terminal-attach.test.js`
- `test/project-root.test.js`
- `test/pty-ops-detach.test.js`
- `test/restore-lazy.test.js`
- `test/restore-live-elsewhere.test.js`
- `test/restore-pending-persist.test.js`
- `test/restore-progressive-661.test.js`
- `test/restore-row-head-1276.test.js`
- `test/restore-unavailable.test.js`
- `test/resume-guard.test.js`
- `test/row-head-1276.test.js`
- `test/send-to-background-renderer.test.js`
- `test/session-exit-background.test.js`
- `test/session-exit.test.js`
- `test/session-index-writer-882.test.js`
- `test/sidebar-bg-attach-661.test.js`
- `test/stock-npm-shim-windows.test.js`

## If you change this, also check

- `.ai/contexts/ipc-bridge.md` (handlers/events), `.ai/contexts/cli-session-state.md` (descriptors).
- `.ai/contexts/project-delete.md` (strict stop), `.ai/contexts/window-frame.md` (exit ownership).
- `.ai/contexts/session-cache.md` (membership), `.ai/contexts/session-state.md` (activity/reader identity).
- `.ai/contexts/schedule-runner.md` (Windows launches and `SHIM_INVOCATION`).
- `docs/background-agents.md`, `docs/keyboard-shortcuts.md`, `docs/activity-trace.md`.
