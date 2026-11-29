---
covers:
  - "bridge-session-id.js"
  - "claude-binary.js"
  - "cli-session-state.js"
  - "delete-session-guard.js"
  - "derive-project-path.js"
  - "main.js"
  - "preload.js"
  - "project-root.js"
  - "public/agents-view.js"
  - "public/app-notices.js"
  - "public/app.js"
  - "public/dialogs.js"
  - "public/index.html"
  - "public/resume-guard.js"
  - "public/session-activity-dom.js"
  - "public/shortcuts.js"
  - "public/sidebar.js"
  - "public/stop-session-ui.js"
  - "public/style.css"
  - "session-continuations.js"
  - "session-transitions.js"
  - "sidebar-bg-sessions.js"
  - "src/main/app/session-exit.js"
  - "src/main/bg-agents/bg-agents-ipc.js"
  - "src/main/bg-agents/bg-agents-roster.js"
  - "src/main/bg-agents/bg-agents.js"
  - "src/main/bg-agents/bg-handoff.js"
  - "src/main/bg-agents/bg-worker-liveness.js"
  - "src/main/projects/project-delete-main.js"
  - "src/main/projects/project-delete-stop.js"
  - "src/main/terminals/pty-ops.js"
  - "src/main/terminals/shell-profiles.js"
  - "src/main/terminals/tab-input-lock.js"
  - "src/main/terminals/terminal-input.js"
  - "task-records.js"
  - "workers/task-records.js"
---

# Context: bg-agents

## Scheduled background jobs (#611, CLI 2.1.302 Windows measurements)

Schedules optionally create regular daemon jobs; Agents uses the existing roster
and attach path. The scheduler links history to the UUID reported in state.json,
whose first eight hex characters are the job id. Its synthetic schedule lifetime
is kind bg, so opening its sidebar row attaches rather than launching a second
writer. See [schedule-runner.md](schedule-runner.md) for identity transfer and
the monitoring/cleanup boundary.

The 2026-11-23 measurements supersede these older lifecycle assumptions:
`working` can mean blocked awaiting an initial prompt, and does not prove an
active turn. A done worker stays alive. Stopping a done job leaves state.json as
done with unchanged terminal timestamps; stopping an unfinished job can produce
stopped. State writes use a temporary file followed by rename. On Windows,
redirected dispatch output had no ANSI codes (the parser still tolerates them).
Flagless bg resume reuses a stopped job's saved options and UUID; supplying
options creates a copy. Stale done can persist through the new turn, so completion
must use a terminal timestamp newer than launch. No behavior after rm was measured.

Dispatch and saved background restore use the shared project operation gate;
see [project-operation-gate.md](project-operation-gate.md). Restore uses the saved
working-set project identity and exempts `attachOnly`.

**Purpose**: The Agents view — a graphical replacement for the `claude agents`
TUI. Lists the daemon's `--bg` sessions and the external interactive ones,
attaches/stops/respawns/deletes/dispatches through the CLI. User doc:
`docs/background-agents.md`.

Roster ownership may be `null` when the process table is unavailable (#536).
`mergeRoster` treats only `true` as own, only `false` as external, and normalises
every other filter result (including `undefined`) to unknown (`null`).
Only explicit `false` creates an External interactive row or converts a finished
job to one. `mergeRoster` passes the descriptor to the ownership filter so a
previous display classification is retained only for the same session/start
identity. See `cli-session-state.md`, "Own descendants outside Linux".

## Guarded stop ports (#474 A4c2a)

Project deletion's job-file inventory reads `state` through `parseJobState`.
Even `done`, `stopped` and `failed` records cannot prove worker death from the
record alone. The current inventory therefore retains unknown worker liveness
and the #1090 refusal. Its renderer explains that liveness cannot be verified
and that stopping a job may not unblock deletion; it does not promise that Stop
followed by reopening Delete is sufficient. Terminal-state inventory tests
retain this distinction until worker-incarnation control is available.

A4c2a adds `checkStop(id, options)` and `runStop(id, options)` properties to the
callable unsubscribe returned by IPC `init`; `respawnForHandoff` is preserved.
The existing stop handler delegates to `runStop(id)` and keeps its historical
return values and permissive unknown/hosted policy. No handler calls another
handler. The one strict-mode consumer is project deletion's stop step,
`src/main/projects/project-delete-stop.js` (`jobOptions` passes
`{ strict: true, … }` to `checkStop`/`runStop`), wired through
`project-delete-main.js` with `bg: unsubscribeBgAgents` in `main.js`, and only
when the request carries `stopBackgroundJobs: true`
(see [project-delete.md](project-delete.md)).

Strict options are `{ strict: true, jobId, sessionIds, deadline }`, where jobId
must equal id, sessionIds are the complete expected conversation parts, and
deadline is an absolute `Date.now()` millisecond deadline. Reads and the verb
are bounded (maximum 15 seconds per await). `checkStop` requires a readable
matching conversation with `workerLiveness: 'all'`, known live/dead worker
evidence, no conflicting continuation job, no ordinary local PTY and no foreign
live process. The job's own attach PTY is exempted; its own live process is
exempted only during preflight, never during post-stop verification. `runStop`
rechecks immediately before issuing the verb, then polls the strict checks
every 25 ms after its ACK until death or the caller's deadline. A live worker
or own live process is retried; changed/unknown ownership refuses immediately.
Strict checks do not pin a worker incarnation atomically with the stop verb.
conversationCheck returns liveness and conversation IDs, not worker PID/start;
runVerb('stop', id) ultimately sends only the job ID to the daemon CLI. A respawn
after a successful check can therefore replace the worker before that command.
The project deletion adapter's pinned readTarget and post-checks detect changes
around the call but cannot prevent or undo that race inside the seam. Passing
a stamp only through checkStop would leave the check-to-command gap intact;
closing it requires daemon-side expected-incarnation validation at stop time.
This remains an explicit limitation for the future deletion service/composition.

Strict timers use the injectable `now`, `schedule`, and `cancel` init ports.
Only `workerLiveness: 'dead'` with no remaining live process
produces `{ ok: true, ended: true }`; state `done`, a successful CLI stop and a
detached tab are not death. Unknown/changed ownership, live worker, timeout or
failure returns `ok: false, ended: false`. An uncertain verb result is never
automatically retried. A4c2b must retain admission and incarnation ownership
through this composition and detach the pinned attachment only after death.

## Ended-job double click (#1023 item 5)

The Agents row double-click handler keeps the existing attach path for hosted
jobs. An unhosted background job in stopped, done or failed state instead shows
`This job has ended.` through `showAppNotice`, with Respawn and Open transcript
actions only when available. While a verb is pending or in flight for the job,
neither action is offered and the notice says an action is already in progress.
Respawn follows `agentVerbAvailability`. Open transcript requires a sessionId and
`transcriptAvailable !== false`, like the detail pane. With neither action and no
verb running, the notice says the job has ended and its transcript is not available yet.
`runEndedAgentVerb` resolves the current roster entry by key on each action,
rechecks availability and pending/in-flight state, then calls `runAgentVerb`.
Local and backend refusals appear in the same notice, including after selection
changes. Main-process respawn guards and transcript resolution stay authoritative.
Respawn still does not require a sessionId. Unknown unhosted working/blocked/running
rows do nothing on double click. Single clicks still only select.

`showAppNotice` accepts multiple action buttons; its legacy single-action API
is unchanged. It fits this short actionable notice without the radio choices
and extra confirmation step of `appChoose`. `test/dom-agents-view.test.js` loads
the real notice helper and Agents source, stubbing IPC, terminal opening and the
read-only viewer boundary. It covers stopped/done-dead/failed, both action routes,
selection changes, unavailable actions, stale roster/pending state, backend refusals,
notice replacement and hosted done attaching normally. Multi-action notice rebuilds
restore focus by button class and label, keeping Open transcript focused instead
of selecting the first action, and fall back to the first button of the same class
when the label changed (a single-action notice re-shown as Respawn then Attach);
its paused expiry is preserved.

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

## Restore of background sessions

`persistWorkingSet` saves every open attach tab with `bg: true` and
`attachJobId` when the job id is a non-empty string. This includes tabs opened
from the Agents view. The main `restore-background-job(sessionId, { attachOnly })`
handler first requires that exact session in `global.openWorkingSet` with
`bg: true`; this scopes the restore IPC to saved entries. It is not a capability
boundary: the renderer already exposes the ordinary checked respawn verb.
`findRestoreJob`
reads the saved job record afresh, or searches legacy records by `sessionId`
or `resumeSessionId` when the saved job id is absent, null or invalid. Unreadable
unrelated records, including unidentifiable missing or unparsable state files,
do not block a unique readable match; an unreadable record whose raw session or
resume id matches, or an explicitly saved unreadable record, refuses. Default
S1b matching does not add S2's raw link-scan or listed-id checks. A legacy scan without a readable match
stays unknown if any record is unreadable or lacks state.json; only a fully
readable scan can prove absence. An explicit saved id uses stat checks; only
ENOENT proves absence. Other stat errors or a jobs path that is not a directory
remain unknown and held. Mismatched or ambiguous identity refuses; ambiguity names
every matching id. A missing record releases the held entry, with a notice;
a later sidebar click follows the ordinary guarded resume path.

Restore checks conversation and worker liveness before deciding retirement.
A saved `done` job with unknown worker liveness retires only when its normalized
task evidence is valid, has no in-flight or queued tasks, and has no unfinished
fan task. `failed` and `stopped` retain their previous recovery rules.
Explicit saved ids also request `findNewer`: another readable, known-state job
must have its own parsed `sessionId` (from linkScanPath/sessionId) equal to the
saved conversation and have a strictly later `updatedAt`. A `resumeSessionId`
alone is a fork/resume origin and never proves supersession. Project
or cwd equality alone never supersedes a job. Unreadable, unrelated and
undated candidates cannot establish supersession. Superseded entries retire
with dead or unknown worker liveness, even with pending task evidence. Live
workers always follow the attach path, including idle `done` workers. Without
supersession, dead `done` jobs retain automatic recovery, including when valid
task evidence has queued tasks (#796). A queued job retires with an informational
reason only after an acknowledged respawn fails to attach and a fresh conversation
check proves its worker is still dead (#1191). A refused, timed-out or unknown
respawn result, including daemon startup errors, preserves the refusal reason
and saved entry for recovery at the next launch. Attach-only checks never respawn
or retire on queued evidence alone. Unknown worker liveness
still requires the empty, terminal task evidence introduced by #1065; live
workers still attach. The exception does not infer worker death from `done`,
and does not change recovery for other states. Legacy lookups retain
their unique-match requirement. Explicit-id restore lookups share directory names
and parsed state records for a fixed one-second window, including calls separated
by asynchronous settings reads. Only a usable record is shared: a state file that is
missing, unreadable, unparsable or without a known `state` is read again by the
next lookup, so a retry inside the window sees a rewritten file (#1277). The snapshot is keyed by jobs directory; a directory
change or an expired window reads fresh evidence. It holds at most one record per
job encountered in that window. Supersession reads the candidate's own identity
directly from `linkScanPath` or a valid `sessionId`; `parseJobState` retains its
`resumeSessionId` fallback for other callers.

The `retire` result makes `prepareBackgroundRestore` release the skipped,
dormant and in-flight slots, clear its Restore notice and schedule persistence
without opening a terminal or displaying a failure during startup. On a user
click, retirement instead continues the ordinary guarded open in the same click.
The transcript and Agents record remain available for an explicit user open or
Respawn. Queued-job retirement follows an acknowledged respawn with no surviving
worker; the other retirement rules never call Respawn. Attach-only retries never
call Respawn.

Background restore outcomes share one persistent `Restore:background` notice
with one Dismiss (#1191). Its members retain session name/id, cwd, job id and
final reason, shown under Details. A later successful open removes its member through the existing
`clearAppNotice` member handling; an empty group disappears. A refusal whose
worker is dead (`workerGone: true`, set by main on both dead-worker refusals)
is an informational, expiring member unless this preparation respawned. Main
also sets `ended: true` there when the job state is `stopped` or `done`; an
automatic restore (not interactive, not attach-only, no respawn, usable first
state) then releases the entry like `retire` and reports it in the separate
`Restore:ended` info notice, with an ended queued job (`retire` with a reason)
and a missing job record (#1023). Dead `done` jobs still go through automatic
respawn first (#796). Other retirement remains silent. With one failed member, Attach remains available
after descriptor loss or a respawn whose worker still cannot be attached, and
Respawn remains available for an explicit stopped/blocked recovery. The strongest
action and the fact that Respawn occurred survive transient attach-only failures.
Informational members do not hide the sole failed member's action. Removing a
member recomputes severity, announcement role and action; with several failed
members the notice directs
the user to the Agents view or the sidebar rather than choosing a job for them.

`prepareBackgroundRestore` retries worker-liveness-unknown and unavailable
background-descriptor outcomes twice, with a one-second backoff before each
retry. Both retries pass `attachOnly: true`; they cannot invoke Respawn (#785).
A refusal whose job state file could not be used is retried attach-only too
(#1277, "Unusable job state after a respawn" below), so a job respawned by the
first attempt is never respawned again.
Each attempt, including the descriptor recheck, has a 120-second renderer bound,
named `RESTORE_BACKGROUND_VERB_RECONCILE_DESCRIPTOR_CHECK_TIMEOUT_MS` in
`prepareBackgroundRestore`:
60 seconds for the CLI verb, 20 for its subsequent roster reconciliation,
15 for descriptor publication, and 25 for conversation checks and IPC overhead.
These allowances track `VERB_TIMEOUT_MS`, `LIST_TIMEOUT_MS` in `bg-agents.js`
and `DESCRIPTOR_WAIT_MS` in `bg-agents-ipc.js`; changes to those bounds must
update the renderer budget. There are at most 362 seconds per preparation,
excluding time waiting for a background
slot and the subsequent terminal open. The existing two-slot queue and active
tab's 20-second gate remain unchanged. A timeout is final and does not cancel
an outstanding main-process operation; a late result cannot open a terminal
through the expired preparation. Only the final outcome is reported.

Each failed preparation or subsequent terminal attach emits one `console.warn`
line with `[restore-bg]`,
session id, job id, outcome, attempt count and, when the refusal names one, the
kind of state file fault (`stateFile=`, #1277). The existing `main.js`
`console-message` bridge writes warning/error levels to `main.log`. The line
omits names, cwd, reason text and prompts; identifiers are character-filtered
and length-bounded. Successful retries and informational retirement do not log
a failure. The returned `onOpenError` callback moves a terminal-attach failure
into the same notice group and records `attach-failed`. Tests capture that warning
and execute the extracted console-message bridge without executing
Electron; the physical log transport is not exercised by these Node tests.

### Unusable job state after a respawn (#1277)

Measured in the issue on v0.1.0-beta.1 (main.log, daemon.log, 2026-11-25): the daemon
spawned both jobs `(fleet)` and 6 to 10 s later both restores refused with
`cannot identify background job for <session>: job <id> has an unknown or
unreadable state`, `attempts=2` (and once `attempts=1`); both jobs were live
later. That reason was not in the transient list, so the loop stopped.

Read from the code: `findRestoreJob` parses the file with `JSON.parse` before
that check, so this exact message means the file parsed as JSON; a torn or
missing file gives the parser's or the file system's own message instead. The
record therefore had no `state` that `JOB_STATES` knows (or a different `id`).
Read statically from the installed CLI 2.1.302 (the version in daemon.log;
not run): its job records also take `starting`, `resuming`, `adopted` and
`crashed`, the states it shows as "Session is starting"; its write helper
takes a rename step, and one seed path creates the file with `wx`. Inferred, not
observed: the record was in one of those start-up states, not in a rename
window. Switchboard does not add them to `JOB_STATES`; it only retries.

`findRestoreJob` and `conversationCheck` now return `stateFile` with the kind
of fault, never content: `missing`, `unreadable` (another read error),
`unparsable` (invalid JSON or not an object), `id-mismatch` (checked before
the state), `no-state`,
`transitional-state` (one of the four CLI start-up states) or
`unknown-state`. `restore-background-job` passes it through on a refusal.

`crashed` is polled with the start-up states: in the CLI it is an
intermediate state (the daemon rewrites it as `failed`, stripping a
"; respawning" detail). A `crashed` that persists 30 s is refused with no
Respawn action, and the manual `bg-agent-verb` 'respawn' also refuses it,
because its checks go through `conversationCheck`, which only accepts
`JOB_STATES`. Treating `crashed` as dead would mean adding it to the states
the verb accepts; that was not done here.

Every kind but `id-mismatch` is transient for `prepareBackgroundRestore`.
`transitional-state` is polled: attach-only, about once a second, rereading
the record each time (the snapshot never keeps it), until the job leaves that
state or an absolute deadline 30 s after the first attempt
(`RESTORE_BACKGROUND_TRANSITIONAL_STATE_MS`); the field refusals came 6 to
10 s after the spawn, beyond two one-second retries. Once a poll has started,
the deadline is checked before each new request, also when the pause, the wait
for a slot or an ordinary retry wait (a later reply of another transient kind)
ran past it, and the three-attempt minimum does not extend it.

The other kinds keep the three-attempt rule. Still unusable at the bound, the
entry is refused as before. The `[restore-bg]` line adds `stateFile=<kind>` and `elapsedMs=` (from
the first attempt) when the final refusal has a kind.

While polling, the wait goes through the caller's `pause(ms, deadline)`:
`runRestore` releases its background slot for the wait and queues for one
again until the deadline (`acquireBackgroundSlotBefore`); a waiter still queued
at the deadline leaves the queue and the task, holding no slot, releases none.
So a polling entry does not hold back the other saved entries. After the pause
and after every request of a started poll (its reply and descriptor check), the
loop stops, with no notice and one `outcome=cancelled` line, before using the
reply, when the app is quitting (`exitingApp`), another
`prepareBackgroundRestore` call for the same id has started (a user open; the
latest call's token is kept in `prepareBackgroundRestore.polls`), the session
is open, its held entry was released, or its project is being deleted.

When the first attempt saw an unusable state and the attach-only retry finds
the worker dead (`worker is not live — not attached`), nothing was respawned.
The refusal is then given `recovery: 'respawn'`, so the notice (or the
refused-part question) offers Respawn, which goes through the checked
`bg-agent-verb` 'respawn' and its project gate (#1276). Before this the notice
showed the same reason with no action.

Tests: `test/bg-agents-restore.test.js` and `test/restore-live-elsewhere.test.js`
(`1277 …`).

`conversationCheck(id, { workerLiveness: 'all' })` requests S1a's classifier
for terminal states too. Live attaches; dead `working`, `done`, `running` and `failed` jobs go through
the existing `checkVerb('respawn')` and `runVerb` guards, preserving #796 recovery
after a reboot or daemon death. A live continuation prevents a duplicate respawn.
Dead `blocked` and `stopped` jobs require explicit Respawn through the
existing button. Unknown states or worker liveness refuse. Restore and manual
Respawn pass their classified worker evidence to `liveJobCheck`, keyed by job id;
Delete retains its conservative default. Unknown never respawns. A per-session promise
coalesces overlapping restore requests. A per-job promise covers the check and CLI
respawn shared by manual Respawn, restore and handoff. After the verb returns,
a per-job marker holds its result until this job's background descriptor is
published with a pid absent from all live background descriptors captured immediately
before the CLI respawn call, or the shared 15-second descriptor wait expires.
A worker published during the CLI call releases the marker immediately, including
when state.json still says stopped or failed. A worker present before that call
cannot release it. Capturing all background pids also keeps an existing descriptor
old when a joiner updates the held job's session id. A successful Stop or Delete (`rm`)
also clears the marker. After the verb returns, observation subscribes before checking
for a different pid. An unreadable
initial snapshot holds the marker until expiry.
Publication and expiry release the marker's listener and timer. Missing descriptor
observation keeps the marker until expiry. Other jobs retain independent flights.
All joiners share a successful respawn, even with different restore modes or extra
session ids and before the daemon publishes its new worker. Restore then waits
for its descriptor; manual Respawn returns success. The unknown-verb, invalid-id,
service-generation, unknown-worker and hosted-job guards in `runVerb` mark their
refusal with `refused: true`, keeping their existing error text.
A returned failure without `refused: true` (including a timeout), or an exception
from `runVerb` (including post-CLI reconciliation), is uncertain: it holds the same marker and returns
an unknown-result failure asking the caller to check the Agents view. Joiners
share that failure without another CLI call. Same-mode callers with a subset of
the flight's lowercased extra session ids also share refusals. Other callers retry
their checked respawn only if the flight refused or its pre-CLI check rejected.
Check failures never hold a marker; caught conversation-check errors return the
existing refusal, while a rejection escaping `checkVerb` remains a rejection.
This does not coalesce distinct dead jobs in one continuation chain: selecting its
newest saved member requires a proven chain lookup before choosing the job.
Descriptor observation subscribes before its
initial read, matches this job through `liveWorkerDescriptor`, waits at most
15 seconds and always releases the listener. A successful respawn without a
descriptor returns `respawned-not-attached`. Attach retries set `attachOnly`
and cannot respawn. Explicit stopped recovery uses the checked existing verb.

`runRestore` prepares background entries concurrently without blocking
interactive tabs. Each pending item remains held during saves; save suspension
ends after the interactive loop, before waiting for background preparations.
Each background task reports its own rejection immediately, and the batch
waits for all tasks even when the interactive loop throws. Successful batches
still show notices and activate the selected tab after a task fails. Continuation
indexing retries run before the background drain when indexing is already done,
or after it if indexing finishes during the drain. Planner ticks are serialized;
overlapping ticks coalesce into a deferred tick after the active tick finishes,
so its caller cannot resume saves inside the next interactive batch.
Completed tabs retain order across planner batches using the saved
indices, while unsaved tabs keep their positions. A successfully restored
background tab persists in that open-tab order rather than as a held slot.
Restore callers explicitly pass fromRestore so their opens never cancel the
planner. A separate restoreRunDepth counter covers each runRestore call through
its background drain, independently of save suspension. Every open during a run,
including a user click, remains exempt, matching ordinary Automatic restore.
A user click outside any run still cancels planning. Reopening the active tab
after renderer reload outside a run remains an outside open that cancels planning.
Lazy/manual held-entry opens share
`prepareBackgroundRestore`.

### Refused part of a merged row (#1276)

Measured 2026-11-25 (v0.1.0-beta.1 main.log, index rows): P had two
`continued-in` records (X and A), and A had one, to B. `continuationRollup`
cannot root a chain at A (P points to it) nor at P (two successors), so it
merges nothing. `conversationGroups` does merge A and B through B's job
(`backgroundPath`; P's index is null there because it has two ids).
`mergeLocalBackgroundSessions` then set a head only for a live descriptor or a
selected attach, so B `blocked` with no worker left A as head regardless of
recency. A linear A-B pair rolls up and already chose B. While B's worker was
live, the log shows the pair merged for one projection, then A
`proof-invalid` until the next index of the folder.

The head of such a row is now the newest member by last conversation time
(`lastConversationAt`, see session-cache.md, "Row head: last conversation
time (#1282)"); live
members (non-bg descriptor, accepted bg descriptor, open local PTY) are
considered first, so a live conversation keeps the head over an older or newer
dead copy its record points to. Descriptor/attach hosting is unchanged. The
identity fields describe the head's job when it has one, and
`refusedJobState` (`blocked`/`stopped`, no accepted descriptor or attach) marks
it. No `continued-in` chain is followed beyond the existing proof.

Renderer rules, all in `resume-guard.js` / `app.js`:

- `runRestore` defers an interactive entry whose row (or resolved continuation)
  holds a saved bg entry to the end of the run, waits for that entry's task and
  holds the interactive one unless the bg one opened: a bg entry released as
  missing or retired is not a choice either. Both entries persist
  under their own ids; the bg mark and job id are not overwritten.
- `resolveResumeSession` keeps a row member as a candidate when it is the row's
  refused head and has no live process. Automatic callers hold; a manual open
  of a non-head part gets the existing chooser. Candidates that are not the
  refused head are still dropped.
- A user open of any part of a row with a held bg entry calls
  `prepareBackgroundRestore` for that entry with `onRefused`; a refusal goes to
  `chooseRefusedBackground` (`appChoose`) instead of the notice. Rows with one
  part keep the notice. A click on a refused head that was never saved (no bg
  entry) gets the same question; its Respawn calls the checked verb and attaches
  once the job's descriptor appears (15 s), and reports otherwise. Retired and missing jobs keep their own paths.
- Choosing another part sets `chosenPart` (the background id it was chosen over)
  on its terminal entry and saved item;
  the bg entry is released only after the terminal opened. Such items ignore
  that id as a continuation and as a head; other continuations and a newer head
  (a compaction mirror) are still followed, and the mark is dropped once that id
  leaves the row.
- `reopenActiveSessionAfterReload` only reattaches an active part whose row has
  a refused head or a saved bg entry, unless it is a `chosenPart`.

Manual Respawn (`bg-agent-verb` 'respawn': the Agents view, the restore notice and
this chooser) admits every project it can tie to the job through
`projectOperationGate.tryAdmitAll` and holds that admission until the respawn
returns: the saved entry's project, the `cwd` of the job's `state.json`
(`jobCwd`) and the Agents roster `cwd`, each also mapped through
`resolveWorktreePath`. With none of them known it refuses (fail closed), so a
project deletion can never be raced by a Respawn of a job that was never saved.

A metadata-only append to A (header refresh sets `modified` to the file mtime)
no longer flips the head to A since #1282: the head compares last conversation
times, not `modified`.

Tests: `test/row-head-1276.test.js`, `test/restore-row-head-1276.test.js`.

### Active tab first, the rest behind it (#546, #785)

Decided by Jean-Baptiste on 2026-11-19: on a restart every saved session comes
back without opening the tabs one by one, the first one is usable at once and
the others start behind it. `runRestore` therefore opens the saved `active`
entry first (`activeItem`; a fresh, transcript-less entry is excluded because
`launchNewSession` owns its activation) and only then the rest in saved order,
interactive tabs still one at a time with `RESTORE_STAGGER_MS` between them.
Every open during the run, fresh entries through `launchNewSession`'s flags
included, passes `activate: nothingShown(), activeFrom: activeSessionId`, both
read when the open starts: `mayShow` (in `openSessionNow` and in
`launchNewSession`, success and failure paths alike) then shows the tab only if
nothing is shown when its terminal comes up, so no open or attach, however
delayed, takes a tab the user selected meanwhile, and the active entry (opened
first) is the one that fills the empty screen. `nothingShown` is a selection
test, not a liveness test: the screen is empty when no session is active or the
active id is not in `openSessions` (a stale id from the saved state). An exited
Claude terminal stays mounted with its exit banner (`entry.closed`), and the
user may have selected it to read its output, so a closed active entry is not
an empty screen and the restore never replaces it. A saved active background
entry is queued first and gates the interactive and fresh entries
(`activeGate`): they wait until its attach has opened or
`RESTORE_ACTIVE_WAIT_MS` (20 s) has passed; other background entries do not
wait and keep the two slots, so a rejected peer still reports at once, but while
the gate is pending a peer's `activate` is false, so it cannot take the
foreground before the saved active entry. `fillEmptyScreen` runs when nothing is
shown at all and shows `restoredFallbackId()`: the saved active entry (fresh
ones included, under their started id) if it is open, else the first open,
not-closed restored tab. "Open" is `openSessions.has(id) &&
!openingSessions.has(id)`, the same test the sidebar uses: `openSessionNow`
creates the terminal entry before awaiting `openTerminal`, so an entry whose
`openSession` is still in flight is allocated, not ready, and the expired gate
shows a ready peer rather than that pending terminal. It runs twice: when the gate settles (the active
attach opened, was refused, failed or ran past the bound — so a peer that
opened while the gate was pending is shown at once, without waiting for the
pending active task or for an unrelated peer still holding a slot; a saved set
of background entries only has no later open to make that decision) and at the
end of the run, so a refused or slow active entry still leaves a tab on screen.
The settle-time call is skipped when the selection changed since the gate was
armed (`activeFrom`, the same guard as `mayShow`), so a tab the user picked
meanwhile, open or not yet, is kept. Fallback when the
active entry is slow: after the bound the rest opens, the first tab to open
fills the empty screen, and the late active attach opens behind it without
taking the focus. Background entries run
as concurrent tasks, but at most `RESTORE_BACKGROUND_CONCURRENCY` (2, local to
`runRestore`) hold a slot from `prepareBackgroundRestore` through their
`openSession`; the others wait for a release. After each interactive open and
each background attach, `reorderRestoredTabs` (a closure over `startedAs`)
re-sorts `openSessions` by saved index, so opening out of saved order does not
reorder the tab strip; unsaved tabs keep their positions. The helpers are local
to `runRestore`, and the wait bound is read through `typeof`, so the harnesses
that cut it out of `app.js` need no further declarations and can shorten the
bound. Tests: `test/restore-progressive-661.test.js` (active first, two slots,
active background first, delayed attach, expired bound, expired bound with the
active terminal still opening, refused active entry
with a peer still pending, user selection kept);
`test/restore-live-elsewhere.test.js` expects the active entry to open first.
The remembered active background entry defers to startup policy. Renderer
rechecks descriptor identity and requires an attach verdict; no interactive
fallback is allowed after a refusal during background preparation. An interactive
retirement continues the ordinary open path. Except for missing and retired jobs,
refusals stay in `skippedWorkingSetEntries`, survive saves
with their job identity, and use persistent Restore notices. Tests:
`restore-live-elsewhere`, `restore-lazy`, `restore-pending-persist`,
`bg-agents-ipc`, `bg-agents-restore`.

M1 evidence (2026-10-25, CLI 2.1.302; untracked scratch notes in the
primary checkout's `.work-files/m1-785-report.md`, not in the repository) measured dead `working` surviving daemon death,
respawn cold-starting the daemon, retaining job/session/name, then producing
a usable background descriptor. This implementation uses those recorded facts;
it does not repeat the live acceptance run. The #1065 policy retires `done`
entries with unknown worker liveness and no pending work, and superseded entries
with dead or unknown worker liveness, as described above before
#1020's recovery rules apply. Remaining dead `working`, `done`, `running` and
`failed` jobs retain #796's recovery; dead `blocked` and `stopped` retain manual
recovery.

## Invariants

Disabled Respawn/Delete titles for an External conversation name its pid and
a real recovery action: Stop on its sidebar row when `conversationOwn` is
true, or end the other process otherwise. The External detail has no working
Stop or Close action. See `test/dom-agents-view.test.js` (#566/S5).

1. Never `--resume` or `--fork-session` a hosted job. Hosting follows
   `isHostedJob` (see "Job states"). `claude attach` is the
   only path to a live job (`guardResume` turns a `bg` verdict into attach
   options; `open-terminal` builds `claude attach`). Nothing ever resumes one.
2. Every call to the CLI goes through the login shell with an argv quoted by
   `quoteArgvForShell` (`runClaudeCommand`, the scheduler's path). Never a
   command string built by hand. The daemon's control socket and
   `control.key` are never touched.
3. Closing an attach tab detaches (`\x1a`, 2 s grace, then kill —
   `detachPty`). `claude stop` is the only stop.
   Row, grid and header expose separate Stop session and neutral Detach controls.
   Stop confirms once and runs the job verb before closing its attach client;
   Detach asks nothing and retains its 10 s Undo.
4. Job watchers start with the app to keep the sidebar cache current. They
   notify projects only when the job id to state/name/name-source/conversation projection changes;
   token/detail/tempo/fan updates do not notify projects. Automatic roster
   rebuilds require an `onChange` subscriber, first installed by
   `get-bg-agents`, and stop when the last subscriber leaves. Explicit CLI
   reconciles still return a fresh roster. Closing the view retains its push
   subscription; closing the window releases it. Jobs and the projects listener
   survive macOS window close/activate and are released on app quit.
5. `jobs/` and the `kind: "bg"` descriptor are undocumented. An unreadable
   `state.json` keeps previous lifecycle metadata; a CLI that
   fails leaves a file-only roster with `daemonReachable: false`. Unreadable
   rewrites retain lifecycle metadata but mark task evidence invalid. Canaries:
   `test/canary-bg-agents-files.test.js`, `test/canary-cli-session-state.test.js`.
6. A verb's id is validated against `JOB_ID_RE` before any spawn; a prompt
   starting with `-` is refused by `dispatchArgs`.
7. The attach options are exactly `{ type: 'attach', jobId, cwd }`. Never
   `sandbox`, `preLaunchCmd` or MCP emulation: the attach branch of
   `open-terminal` skips them, and the client only talks to the daemon.
   In Agents, Attach reads Go to tab when `attachedHere` is true. The button
   keeps its node and `data-verb="attach"` through roster renders. The click
   searches non-closed attach entries by `attachJobId`, hides Agents without
   restoring another tab and shows the matching map key. A roster session id
   can differ after handoff; it must not cause a second attach.
8. Dispatch is refused in a project whose effective settings ask for a
   sandbox or a pre-launch command (`dispatchRefusal`, fed by main's
   `dispatchSettings(cwd)`): the daemon starts the worker, so neither could
   apply, and running it unconfined without a word is the outcome to avoid.
   The dialog re-reads the effective settings on every project change and
   shows the same refusal; remote projects are not offered.
9. `delete-session` asks `deleteSessionRefusal` (`delete-session-guard.js`)
   first, and it fails closed. It refuses a session held by an open
   terminal (by id or `realSessionId`), by a live job (`liveJobCheck`: the
   job files, read directly so it works before the view was ever opened, a
   job's session id taken from `linkScanPath`, else from its `sessionId` or
   `resumeSessionId` field, which a job with no transcript yet carries; the
   roster only supplies a session id a file lacks, or answers when `jobs/`
   does not exist or a listed job's `state.json` is missing), or by another
   process
   (`cliSessionState.liveElsewhereChecked`). It also refuses when it cannot
   tell: an unreadable jobs or descriptor directory, an unreadable state, a
   state outside `JOB_STATES`, or a live job whose state names no session.
   The dispatch dialog likewise keeps Start disabled when the project's
   settings cannot be read. A missing directory means nothing
   is live. Ids are compared lowercased everywhere, since Windows resolves a
   transcript path case-insensitively.
10. `check-bg-agent-verb` and `bg-agent-verb` share the conversation check before `rm` or `respawn`, and
    before `stop` on a finished job. It reads the job file afresh through
    `conversationCheck`; `rm`/`respawn` refuse an unreadable/unknown state or
    an absent conversation identity. Stop goes to the daemon unless the fresh
    check identifies a finished job and its conversation. It checks both the transcript session id and any
    job `bridgeSessionId`, plus the roster's session id, through
    `deleteSessionRefusal` and `liveElsewhereChecked`. The latter includes
    this instance's processes for these verbs: being owned here makes a resume
    a re-attach but does not make a destructive operation safe. Open terminals,
    live jobs, live descriptor pids and unknown liveness all refuse. For Stop
    only, the active-session map excludes `isAttach` clients whose
    `attachJobId` matches the job (case-insensitively). This guards a race
    between the renderer's hosted-job lookup and the fresh conversation check.
    Other clients still refuse with wording ending in `not stopped`, without
    Delete instructions. `rm` and `respawn` retain the full map and all refusals. The
    refusal for a descriptor names its pid. `stop` on a hosted job
    remains the daemon's stop operation, including missing or unknown job files.
    The check and CLI invocation are separate: a process can start after the
    check but before the CLI runs. This reduces stale-roster mistakes; it is
    not an atomic lock on the conversation. Respawn additionally scans fresh
    transcript continuations transitively, checking every reachable id through
    `liveJobCheck`, using the same worker classifier as restore for each reachable job
    and excluding the job being respawned. Dead working/blocked forks do not count
    as running. A live continuation refuses both preview and execution,
    including automatic restore and the handoff helper. Missing transcripts with
    known unowned continuations permit recovery. Unreadable existing transcripts
    or unknown continuation liveness refuse with recovery guidance; a 64-member bound
    fails closed. This scan uses `resolveTranscriptPath`, independently of the
    cached continuation index. Fresh identity includes a validated raw
    `resumeSessionId` even when the job's transcript id differs. Bridge aliases
    still take the ordinary process guards with their case-sensitive suffixes
    but do not identify transcripts to scan; `continuationSessionIds` contains
    only transcript UUIDs.

### Agents confirmations and detail buttons (#565)

`runAgentVerb` awaits `checkBgAgentVerb` before either Stop or Delete opens
`appConfirm`. A refusal or rejected check is displayed through
`agentsVerbErrors` in the selected detail; it opens no dialog and sends no
verb. The check-only IPC accepts only `stop`, `rm` and `respawn` with a
`JOB_ID_RE` id, and never calls the CLI or reconciles the roster. Unknown or
hosted Stop still passes the shared check. Execution repeats the check after
confirmation, so a state change while the question is open can still refuse.

Stop's danger confirmation names the job's display name and id and says its
process ends while the conversation is kept. Cancel sends no verb and leaves
an attached tab open. Delete retains its conversation/worktree loss wording.

Agents Delete delegates to `claude rm <job>` with no force flag; it has no
direct Git worktree-removal code or forced retry. The sidebar uses the separate
preview-bound worktree removal described in `ipc-bridge.md` (#841). Both paths
recheck before effects and never turn a refusal into a silent forced deletion.

The detail uses morphdom, retaining verb button nodes across roster polls and
state changes while updating their disabled state. Equal-roster polls also
retain focus. A pending job
disables its action buttons before the check and stays held through confirmation
and execution. Repeated Stop/Delete requests for that job are ignored until
refusal, cancellation, error or completion releases it. Evidence:
`test/dom-agents-view.test.js`, `test/bg-agents-ipc.test.js`.

## Sidebar membership (#620)

The sidebar's `bg` membership also arrives through the local descriptor-backed
projects payload (`bgJobId`/`bgSessionId`, #620), independently of opening this
view. The existing roster set remains a fallback and checks every
`mergedMemberIds` entry as well as the representative. A proven background
continuation can therefore badge its conversation row before a new turn is
indexed. See `session-cache.md`, "Local background sidebar rows", for identity
and registry-name precedence. This changes the membership marker, not the
status glyph policy from the indicators audit.

A row whose conversation is hosted by a live background job counts as running
(#1146): `rowIsRunning` in `public/sidebar.js` adds `rowHasLiveBackgroundJob`
(`public/session-activity-dom.js`: `backgroundActivityEntry` for the row's head
id, then `agentJobIsLive`) to the running-schedule and PTY checks. Such a row
stays out of the project's collapsed "Older" rows (and is promoted in its slug
group), sorts with the running sessions and passes the Running filter, whatever its last indexed
message's date. Evidence: `test/dom-older-hosted-bg-1146.test.js`.

### Job activity (#628)

`initAgentsView` installs the existing `bg-agents-changed` listener and fetches
the roster at renderer bootstrap, even when Agents stays closed. This shares
the jobs/descriptor service already used by #620; it adds no watcher or IPC
channel. Every window load runs `claude agents --json --all` once through
`get-bg-agents` → `reconcile`, including when Agents stays closed. A newer
push or request invalidates an older pending response.
Membership still comes from #620's projects payload, with the roster set as
fallback. Lifecycle/header predicates and all verb guards are unchanged;
activity-based grouping follows the projection rules below.

Background roster entries retain descriptor identity, pid, cwd and agent. Only
a matched live background descriptor supplies activity `status` and `waitingFor`;
the cached CLI list status does not feed the background projection. Descriptor
`waiting` requests attention, including for a hosted done job, which groups under
Active. Descriptor `busy` supplies the busy slot and Active grouping when the
head turn is open or unknown, including for blocked and done jobs. A closed turn
from PTY or transcript evidence wins over descriptor busy; a closed working turn
keeps its static background-work display. The fallback leaves projected
`headTurn` undefined rather than inventing an open turn, so repeated projection
stays stable. Terminal and blocked jobs retain their lifecycle gates for lower
activity slots. For a lifecycle-gated waiting ring, an unknown projected turn is
reported as closed for the title, preserving "Waiting for input"; this does not
write turn state. Normalized `taskEvidence` feeds the existing task registry.

Accepted residual risk: without turn evidence (an unattached background job), or
with a turn left open by an API error, a frozen busy descriptor still shows
Working. The descriptor is then the only signal, so this fallback is accepted.

`task-records.js` keeps `IN_FLIGHT_KINDS` for the CLI format canary, including
`artifact_watch`. Runtime validation accepts future nonempty string kinds:
`inFlightKinds` retains every kind with its label and `known` flag; unknown
kinds use `Unknown activity (<kind>)`, keeping at most 40 characters of the
kind followed by an ellipsis when truncated. The sidebar icon tooltip lists
these labels, including `Artifact watch`, while activity still uses the task
registry and the static background glyph. The canary separately rejects an
unknown kind so CLI drift remains visible without making runtime evidence
unavailable (#684).

`inFlight.tasks` remains the registry's numeric `inFlight` count. Optional
`inFlight.queued` and `inFlight.drainableMonitors` become `queued` and
`drainableMonitors`, defaulting to zero when absent or not nonnegative safe
integers. The canary separately flags malformed optional counts. Drainable monitors are
metadata within the reported activity, not an additional count or a reason to
subtract from `tasks`; neither optional count changes registry activity.
`inFlight.tasks` must be a nonnegative safe integer. Wrong required-field
types, empty kind strings and malformed fan evidence still invalidate the snapshot;
terminal jobs alone may omit `inFlight` entirely.

The shared background projection reads #638's head-turn and #626's unseen-output state:
an open working head turn animates; a live background descriptor `busy` supplies
this slot when the turn is open or unknown; a closed turn wins. Agents, shells, monitors and cron at the prompt
share the static background glyph. Only agent tasks contribute to #627's count.
A live background descriptor wins over inferred job activity (#785, reversing #728):
`busy` displays Working even for blocked or done jobs unless the head turn is
known closed. A known closed turn retains response-ready and background work subject
to the job's lifecycle gates; `waiting` displays the
blinking attention `!` without requiring a separate attention input. A blocked idle
job keeps the waiting ring, including with a PTY attached here, and suppresses head
busy, background work and response-ready while retaining unseen written output.
OSC 9 attention still takes priority. Unhosted done/stopped/failed suppress activity.
Sessions with a live non-attach PTY here keep the conversation's own activity
only when their matching entry is not a live job. Attaching to a working or
blocked job keeps the job projection, including blocked waiting and labels
without descriptor status or age. Finished entries with `conversationOwn`
also keep the conversation's own activity unless their open tab is an attach
client (`openSessions.get(sessionId).attach`, the renderer marker). When that
foreground projection is used, the sidebar status line takes its text from the current activity icon
(for example, `Working`), without descriptor status or age (#654). A row with
`bgJobId` but no matching roster entry says `Activity unavailable`, including
when its PTY is still open. This applies to initial rendering, incremental head
updates and sidebar rebuilds. Both sidebar paths pass the representative row
to the label function so a merged member cannot lose its row's `bgJobId` when
the roster is absent. A retained attach tab keeps the job projection after
done/stopped/failed: the sidebar says `Idle` for hosted done, otherwise `Job done`, `Job stopped` or `Job failed`.
An unhosted done, stopped or failed row shows the finished/stale glyph
(`Not running`), even if `conversationOwn` is true; an unhosted row of any
other state keeps the idle slot titled `Liveness unknown`, never declared dead; a done row with a live idle bg descriptor shows the idle dot. A resumed
non-attach conversation retains its own activity and glyph. The done/idle
descriptor with a living CLI pid was measured on JB's machine on 2026-10-16
(#682); the regression tests use disposable fixtures.
Sidebar rebuilds compare session membership, state, descriptor status and waiting reason, normalized task evidence
and conversation ownership; tokens, tempo, detail and display-only fan changes
do not rebuild it.

Both local adapters pass background descriptor status and waiting reason to the
projection without applying descriptorStatus to their state machines. Even a newer
idle timestamp cannot close a validated head turn (#702); `busy` may project an
open turn without writing head-turn evidence. The roster copies the matching bg
descriptor status and waitingFor, with precedence over CLI list status. While a valid job is
`working`, the sidebar status text is empty, including the Working,
Background work running and Waiting for input activity rungs (#702).
`backgroundActivityLabel` is sidebar-only: a working job whose head reports
attention keeps `Needs attention` even with invalid activity evidence, while
Waiting for input alone stays empty when activity evidence is valid.
It retains `Blocked` for a blocked idle job even when activity evidence is invalid,
`Needs attention` for a live dialog, `Idle` for hosted done at rest, `Job done`, `Job stopped`,
`Job failed` for finished jobs, and `Activity unavailable` for missing or
invalid activity evidence. A resumed foreground conversation keeps its
existing activity text.
The row's single `.session-icon` owns the full diagnostic tooltip:
activity label, separate job state, valid `updatedAt` in local time as
**job metadata**, and all in-flight kind labels, or the unavailable diagnostic.
Its accessible label is the icon's own short title plus any distinct short status text;
job state, timestamps and in-flight diagnostics stay in `title` only. When
remote attention overrides the icon, its own attention title labels the slot.
The `.session-status` has no separate tooltip. Initial sidebar builds and
`applyStateClasses` refresh the same projection on head pushes and roster
changes. The Agents table keeps its existing state labels, icon tooltip and
`startedAt` age column. No descriptor status age is shown for background activity.

Unknown job formats, invalid normalized evidence, backwards job timestamps,
missing files and corrupt rewrites expose unavailable/degraded job activity.
The last validated registry/head evidence remains usable as fallback. An
unreadable rewrite retains cached identity/lifecycle metadata for the existing
guards but invalidates task evidence until a valid read. A silent job is not
expired by elapsed time: `updatedAt` orders job evidence and has no head-output
freshness meaning. Degradation grants no additional destructive verbs.

Coverage: `test/dom-sidebar-bg-activity-628.test.js`, the #628 roster and real
job-file tests in `test/bg-agents-roster.test.js` and `test/bg-agents.test.js`,
plus the existing Agents DOM and #522 guard/attach suites.

### Background continuations (#639)

Complete typed proof also requests source persistence when a distinct live tab
holds the destination. Metadata is copied after the hosted job enters the cache;
the existing tab and both PTYs stay in place. This metadata-only attempt returns
false so fork and `/clear` detection and known-file bookkeeping can proceed.
Copies and confirmation callbacks are deduplicated per source/target/job tuple.
Ordinary info logs record each pending/refusal reason once per tuple, including
whether metadata was already copied. A real later detection can publish after
the destination exits, reusing its completed copy and rechecking proof.

A complete, unambiguous new `continued-in` record in the interactive conversation
plus a hosted cached job identifies a background continuation; any
descriptor for the target must agree on a single `kind: bg` job. Before
spawning, the tab snapshots continuation ids
and the transcript byte offset. Snapshots before spawn yield between
one-megabyte chunks to keep the event loop available for large resumed
conversations. Only a target absent from that snapshot, in the appended tail,
can authorize the re-key. A partial record already present
at spawn and a rewritten prefix cannot become fresh evidence. The tab must
also have submitted `/bg` itself (`src/main/terminals/terminal-input.js` tracks the composer),
or have a confirmed button handoff. Ctrl+C and the CLI's cancellation message
revoke the typed command, while an empty confirmation Enter preserves it.
Another process backgrounding the same conversation cannot take over its PTY.
Its worker belongs to the daemon, so the interactive PTY ancestry check cannot
authorize it. `session-transitions.js` checks this
proof before the closest-writer cache and before requiring a target transcript.
The job and descriptor subscriptions in `main.js` reconsider only unresolved
fresh background continuations, without scanning folders or subagents. This
works even when no transcript has changed and Agents has never opened.
Ambiguous links and interactive strangers do not authorize a background re-key.

The original row becomes the background UUID. `sidebar-bg-sessions.js` retains
the original conversation fields, keeps predecessors as merged members, and
suppresses the target's separate row. The existing `bg` marker remains the
membership signal. `parseJobState` reads `name`/`nameSource`; collision names
cannot win through CLI, descriptor or job fallback. The Agents row and detail
prefer the conversation's Switchboard name or original title for a collision
or a proven continuation; independently named jobs retain their name. The
handoff still submits `/bg` only, without `--name` or a suffix.

Before publishing the re-key, `db.rekeySessionMeta` copies name, star and archive
in one transaction, retaining the original metadata for when the job finishes.
Only Switchboard renames are copied as names; transcript titles remain titles.
`session_meta_fields` records a monotonic revision and source per field, so an
existing target retains whichever value was updated later, including explicit
false star/archive values. For names, only user rename revisions participate;
a newer transcript title cannot defeat a genuine rename. Legacy fields have
no revision: a target field wins a tie, and an original name equal to its
cached title is treated as a title. A copied legacy rename gains user source
with revision zero so its provenance survives subsequent continuations.
The projects cache and query worker carry name source and revision into the
sidebar merger. It selects the newest genuine rename from the two ids,
including a cleared name, before falling back to the original transcript
title. Retaining the old metadata cannot mask a newer background-head rename.
The renderer keeps the existing xterm and open-set position, migrates activity,
panel state and toolbar owner, panel-shell ownership and in-flight flags,
last activity, sandbox flag, PTY generations, pending opens and restore entries.
Terminal output buffers and grid handlers follow the new UUID. The stored
head-turn snapshot keeps its revision, observation time and unread marker at
the new UUID; newer destination evidence wins. Ordered prompt hints retain
their original adapter state, and both the session map and preserved row
select the new head before the next sidebar/grid/Agents projection. An in-flight
panel-shell completion reads the migrated owner from its original state object;
its physical `panel:<old>` PTY id stays unchanged until that shell closes.

The background payload crosses `preload.js` and attaches in the preserved
terminal. `open-terminal` replaces only the proven handoff's interactive PTY,
validates the matching job id before doing so, and spawns `claude attach`.
The button confirms/re-keys before releasing a held physical exit. A submitted
`/bg` (with optional arguments) and one fresh continuation retain a just-exited
source for at most 15 seconds, even before the jobs watcher sees the daemon.
The re-key requires both a background target and a hosted cached job.
Job and descriptor notifications reconsider the held source. Partial tails
retry once a second; expiry releases the ordinary exit. An old link without
this tab's command never delays `process-exited`, task owner death or activity end.
`session.forked` activity traces include `kind: background` and `jobId`, including
when Diagnostics is enabled after startup.

Regression evidence: `test/bg-continuation-641b.test.js`, `test/bg-continuation-639.test.js`,
`test/bg-rekey-renderer-639.test.js`, and the handoff, panel, activity,
sidebar and Agents suites. `/clear` and fork keep their existing ownership and
fresh-conversation rules; metadata migration applies only to background.

## Header counters

`#agents-viewer-count` reads `N running · M finished`, plus ` · K external` when
K > 0. `running` and `finished` count background jobs only (`agentJobIsLive`);
`external` counts every interactive row that is not a finished job held by an
interactive session (`jobState` set; that row counts as finished), which is live by definition
(`agentIsLive`) and always listed, whatever the Finished filter says. The segment is
absent at zero, so a roster without external sessions reads as before.

## Job states

`JOB_STATES` is `running`, `working`, `blocked`, `done`, `stopped`, `failed`. These are
turn states: `done` means the turn ended, while the daemon may still host the
session between messages. `working` alone does not prove an active turn; `blocked` means the
job parked itself (for example, a quota pause or awaiting a go-ahead). Its live
descriptor supplies Working for an open or unknown turn when busy, and joins Active;
waiting is Needs attention. A done job with waiting joins Active.
A known closed turn wins over
busy; idle retains the waiting ring and Blocked label (#785).
Leaving `blocked` removes that waiting evidence; the normal head-turn and PTY
rules apply again. `stopped` and `failed` are finished even with a leftover descriptor.

The M1 measurement (2026-10-25, untracked `.work-files/m1-785-report.md` in the
primary checkout) found that Respawn writes `running`; that file stays `running` if
the daemon dies, while the CLI list reports `failed`. A hosted `running` job
groups as Idle, using the same busy/waiting overrides as a hosted done job.
Without hosting evidence it groups as Unknown; when the CLI list is available,
its state wins over a non-hosted `running` record.
The merge checks hosting against all input descriptors, independently of the
descriptor retained for activity. A matching job id can prove hosting across
a session-id change; a descriptor without a job id can use the session fallback.

`isHostedJob(job, descriptors, evidence)` in `bg-agents-roster.js` is the single hosting
rule: a background job is hosted if a live `kind: bg` descriptor matches its
job id. Only a descriptor without a job id may match
its case-insensitive session id; two jobs can share a resumed conversation.
Without that bg evidence, a live interactive descriptor for the same
case-insensitive session id overrides a stale working/blocked job file (#764).
Otherwise working/blocked remains hosted: the original #374 file-only roster
and CLI fallback need no descriptor, and #682 retained that rule when adding
hosting between turns. `running` requires positive evidence: a matching live
background descriptor or the worker classifier's `live` result. An explicit
`dead` result removes working/blocked file-only hosting; a live background
descriptor still wins. Unknown evidence preserves the #374 fallback.

`bg-worker-liveness.js` is pure. Its caller supplies sanitized roster fields
(no authentication fields), descriptors, an immutable process-table view,
observation time and boot time. Workers are keyed by `daemonShort ?? id`.
A matching Windows FILETIME creation stamp proves a worker live, using the
shared 100-tick tolerance for CIM rounding. This live match takes precedence
over a roster or worker stamp before the computed boot time; only without a
live match can either pre-boot stamp prove death. A missing supervisor only proves
death when the roster is at least as new as the job and a second observation at least
one second later agrees. Stale/unreadable/unsupported observations, malformed
stamps and pid reuse without another proof remain unknown. Process-table
availability requires a successful snapshot, including when probing is disabled.
The confirming read requests a forced process probe despite the shared three-second
cache. Worker evidence exposes the probe's start time as `observedAt`; `sampledAt`
records when the caller took its first sample. The second probe must start
strictly after that sample and at least one second after the first probe.
`workerEvidence` measures that second on `Date.now()` against the first probe's
`observedAt`, not on the timer alone: the timer runs on libuv's cached loop time and
can fire with a 999 ms `Date.now()` difference, so a short remainder (at most one
more wait, capped at one second) is waited before the confirming probe (#837).
An older in-flight probe therefore cannot confirm death. A changed job record
or service generation invalidates pending death evidence instead of authorizing
a verb against its replacement.
This worker classification supports Windows FILETIME only. Linux and macOS
retain unknown worker evidence and refuse Respawn/Delete for an unverified
`running` job, with a notice; live descriptors still prove hosting everywhere.

`conversationCheck` is asynchronous so the IPC preview and final action await
that confirmation for Respawn/Delete. Stop calls `conversationCheck` with
`workerLiveness: false`, preserving its working/blocked shortcut without a scan
or the one-second confirmation. Conversation checks and `runVerb` obtain evidence
independently; a running worker with unknown evidence refuses Delete/Respawn. `liveJobCheck`,
the roster, sidebar, cache and existing main-process callers retain their
descriptor-based hosting rules. Restore is unchanged.
The same override applies to conversation checks, `liveJobCheck` and `runVerb`.
Delete/Respawn and Stop then refuse through the existing interactive-process
guard (including processes owned here), naming the live pid rather than saying
to stop the stale daemon job first. Attach and daemon Stop are disabled in Agents.
Stopped/failed override that evidence. Descriptors come from `cli-session-state.readAllDescriptors`:
it parses the descriptor and checks `isProcessAlive(pid)`. Dead pids are excluded.
It also reuses `deliveryProcessIdentity` to exclude confirmed stale process
identities, comparing `procStart` and `pidDomain` with the process start evidence.
Windows uses the existing asynchronously refreshed process table and descriptor
mtime ordering. Unknown identity, including missing `procStart`, retains the
pid-only behaviour; old status timestamps do not expire a living pid.
The cached sidebar descriptor projection applies the same identity check.
Turn activity and attention read their specific turn states; hosting consumers
use `isHostedJob`.

Main annotates every roster entry with `hosted`; renderer `agentJobIsLive`
consumes that field for badges, row liveness, ordering, counts, the Finished
filter and verbs. A hosted idle row retains the `done` turn state and shows `Idle`
in the sidebar status and Agents row label (a finished Agents row shows `done`).
It shows the waiting glyph and counts as running. Done without a live descriptor
is finished. Busy/head-turn and blocked waiting still follow turn evidence.
`runVerb`, the fresh conversation check and `liveJobCheck` use the same hosting
rule, including descriptors that changed after the last snapshot.

A non-hosted working/blocked job is grouped and labelled `Unknown` in Agents,
including the detail pane's job state, matching its finished count and Finished
filter (#767). Its labels and tooltip do not claim an active or blocked job.
Without a PTY here, activity selection ignores these stale jobs through marker,
identity and unique-head routes. The activity label and initial sidebar paint
respect that empty selection, so the interactive conversation keeps its normal
descriptor and transcript activity. A missing marked job still reads
`Activity unavailable`.
Owned PTYs retain their existing foreground projection; hosted jobs and
finished done/stopped/failed activity keep their existing selection rules.

| Display / verb | Hosted (including idle done) | Finished |
|---|---|---|
| State label after turn ends | Idle | done |
| Attach | allowed | disabled (a finished session resumes like any other) |
| Stop | allowed | disabled |
| Respawn | refused | allowed |
| Delete (`rm`) | refused | allowed |

The UI disables the buttons (`agentVerbAvailability`); `runVerb` refuses
`respawn`/`rm` on a live roster entry with the same rule, so a stale renderer
cannot bypass it. A blocked idle row draws the static orange waiting ring;
a busy descriptor supplies Working for an open or unknown turn, while a waiting descriptor or genuine
attention input displays the blinking attention `!` (#785, reversing #728).
The shipped IPC adds invariant 10's fresh conversation check; the roster
state alone cannot authorize a destructive verb. A finished job that matches
a live interactive descriptor by case-insensitive `sessionId` or by the same
case-sensitive bridge suffix (`cse_` on jobs, `session_` on descriptors) becomes one
interactive row (`state: null`, descriptor status/pid/cwd/start time, job
tokens/model/detail/fan/result retained; the live UUID becomes its `sessionId`). Its `conversationPid` disables
Respawn and Delete and supplies the tooltip's pid. Other interactive sessions
owned by this instance remain excluded as before. The promoted row remains
visible with Finished unchecked, groups as External, and offers Resume and
Transcript, with no Attach or daemon Stop. Detail shows the job id and
`jobState`; the job still counts as finished. When the matching descriptor belongs to this instance, it keeps its
background job row instead of becoming External. `conversationOwn` supplies
the "open in Switchboard" reason; `conversationPid` still disables destructive verbs.
Any descriptor holding a row's session id supplies `conversationPid`, even
when its kind is `bg` and the job file already says finished. Such a row keeps
its job state but cannot offer destructive verbs while that pid is live.

Roster keys follow job identity: every row with a job id uses `bg:<job-id>`,
including a promoted interactive row. An external row without a job keeps
`int:<session-id>`. Multiple finished jobs may share the live UUID or bridge
suffix; each retains its metadata, selection, pending action and errors under
its own key. This avoids choosing an arbitrary winning job and keeps a job's
selection stable when its conversation changes between background and interactive.
When a selected external conversation becomes a unique job row, selection follows
its session UUID (case-insensitively) to that job. Multiple matching jobs remain
ambiguous, so no arbitrary job receives the external selection.
When promotion changes a previously present UUID, detail says "Transcript opens the live session,
not the job's pre-compaction file." The old transcript path is cleared so it
cannot accidentally establish availability for the live UUID.

The job watcher starts with the app so the sidebar can read `getCachedJobs`
without opening Agents or scanning job files on project loads. A done job with
a live bg descriptor retains the roster's sidebar bg marker. The local projects
projection also uses `isHostedJob`, preserving descriptor-only rows and proven
continuation heads, merged members and registry renames across working/done
turn transitions. A live bg descriptor also supplies a descriptor-only row when
its job metadata is absent, before the job watcher fills or beyond `MAX_JOBS`.
Hosting and conversation identity use separate facts. The attach fallback
supplies a synthetic descriptor only for working/blocked. Cached jobs in all
six `JOB_STATES` can retain an indexed continuation's exact target, scoped by
its cached row or lexical transcript folder and current folder metadata. An
unscoped cached row cannot establish a merge. Every descriptor, cached, indexed
and bridge path keeps the same project, folder and host boundary. A conflicting
descriptor contributes nothing and cannot veto independent proof. An exact local
open attach selects the target as representative/head; attach alone proves
neither scope nor hosting. Delete, Archive, Pin and Rename use this same current
part set, including proved unindexed members. Their filesystem target resolution
and fresh liveness guards remain authoritative.
Sidebar registry names replace launch titles only; a Switchboard rename wins.

`parseDescriptor` retains `bridgeSessionId`. `bridge-session-id.js` strips only
the `cse_` / `session_` prefixes and preserves the opaque suffix's case. The
shared lineage is measured in `.ai/contexts/session-cache.md`, "Open on
claude.ai". Roster merging and the checked process scan both use it; a bridge id
is not a descriptor's UUID. `liveElsewhereChecked(..., { includeOwnProcesses:
true })` explicitly bypasses both the has-PTY shortcut and own-process filtering
for destructive-verb checks. Ordinary resume checks keep excluding own processes.

Roster rebuilds memoize `transcriptAvailable` by session UUID and the job's
transcript-path input. Main's `resolveTranscriptPath` resolves the cached folder
only on a memo miss; the service stats that resolved JSONL path with
`throwIfNoEntry: false`. Without that resolver, the service stats the job's known
path. Missing paths,
directories and lookup/stat errors return false. Unchanged descriptor/job rebuilds
repeat neither the SQLite lookup nor the stat, including while Agents is closed.
Changed UUID/path inputs get new entries; disappeared rows are evicted, and
`reconcile()` and `stop()` clear the memo.

The index writer calls `onSessionsChanged` after successful cache effects or
direct cache writes are acknowledged, and after final continuation apply for
computed effects. Same-folder upserts invalidate matching unavailable entries only,
using `{ upsertOnly: true }`. An upsert moving an existing id to another indexed
folder invalidates it regardless of availability, like a session deletion.
Matching is case-insensitive; non-string ids in an invalidation batch are ignored
without discarding its valid ids. Folder deletion, worktree cleanup
and remote-folder removal invalidate all entries with `null`. Size and modified-time
effects send no notification or roster rebuild. Mixed batches keep upsert and
deletion notifications separate. Observer exceptions are logged without rejecting
committed writes. This covers watcher refresh, scan and Projects worker
effects, including reindex. A memo invalidation schedules the ordinary 250 ms
roster push, enabling a disabled Transcript button without the 30 s CLI poll.
The existing projects watcher feeds `writer.refreshFolder` after its 500 ms
debounce; scan results also pass through the writer. A filesystem event alone is
too early because SQLite may not contain the path yet. Commit notifications are
cheaper than new hover/click IPC and reliable for disabled buttons, which do not
dispatch clicks. Failed index commits leave the memo untouched.

A running session whose JSONL disappears can retain its indexed row through
`keepIfRunning`. Without a row-deletion notification, its Transcript button can
stay enabled until the next explicit/periodic reconcile clears the memo. Clicking
Transcript rechecks the file without the memo and reports its absence. This gap
also applies when the surviving row is upserted in the same folder, since already
available entries are intentionally retained on same-folder upserts.

The renderer disables Transcript with its missing-file tooltip. For a job row,
Transcript calls `runVerb('transcript', id)` through the shipped IPC; main repeats
an uncached check and returns the UUID or a clear missing/unindexed-file error
without spawning. External rows with no job id
use the ordinary read-only viewer directly, with the same availability flag. The ordinary
`read-session-jsonl` handler catches file-read errors if a file disappears
after the roster snapshot. `test/bg-agents-522.test.js` exercises the shipped
IPC and renderer functions against disposable job/descriptor/transcript files.
`test/bg-agents-882.test.js` counts lookups/stats across repeated rebuilds and
checks invalidation and missing files. `test/session-index-writer-882.test.js`
checks the post-commit notification boundary. `test/dom-agents-view.test.js`
covers both selection transitions, no-previous-session wording, and a writer
commit enabling the same selected Transcript button through a real roster push.

## Data flow

`jobs/<id>/state.json` (fs.watch, per directory) and `sessions/<pid>.json`
(through `cli-session-state`'s flush) both call `scheduleRebuild()`,
coalesced at `FLUSH_MS` (250 ms). `rebuild()` = `mergeRoster(cli, jobs,
readAllDescriptors())`. Candidates are the union of parsed CLI background jobs, cached jobs and live bg
descriptors with explicit valid job IDs. A readable cached lifecycle wins over
the CLI fallback. Successful `[]` is omission rather than removal. `listed`
records exact CLI inclusion; snapshots also carry `cliAvailable` and
`cliEntryCount`, independently of daemon reachability.
The file supplies normalized task evidence, `detail`, `tokens`, `fan`, `children`,
`result`, `--agent`/`--model`/`--name`; the descriptor supplies identity,
`pid`, `agent` and interactive-only status. `reconcile()` runs on every
`get-bg-agents` (the renderer calls it at bootstrap, on open and every 30 s
while visible) and after every verb and
dispatch. The push `bg-agents-changed` carries `{roster, daemonReachable, cliAvailable, cliEntryCount}`.
Descriptor appearance/disappearance schedules a rebuild through the existing
subscription. Bootstrap installs the IPC push subscriber with Agents closed;
main also subscribes for task records and starts the service at app startup.
The changed `hosted` field makes the snapshot differ and updates badge membership.

### Lifecycle

- `reconcile()` is a no-op until `start()`: it returns the current (empty)
  snapshot without spawning the CLI.
- `main.js` calls `start()` at app startup (after `createWindow()`), which
  arms the jobs-directory watcher, one watcher per job directory, and the
  descriptor subscription. `get-bg-agents` calls `start()` too; it finds
  `started` already true and only reconciles.
- Every `get-bg-agents` also re-subscribes the `bg-agents-changed` push
  (`subscribe()` in `bg-agents-ipc.js`). On macOS the app outlives its
  window: the window's `closed` handler only releases that push subscription
  (`unsubscribeBgAgents`, the function `bg-agents-ipc.init` returns), so the
  watchers keep running and the window created next re-subscribes on its
  first `get-bg-agents`. `stop()`, which clears every listener, runs on app
  quit.
- A `reconcile()` in flight when `stop()` runs is dropped: `stop()` bumps
  `generation`, and the reconcile compares the value it captured before
  awaiting the CLI and returns without touching the (now reset) state.
- `bgAgents.init()` calls `stop()` first, so a re-init starts clean.

## Non-obvious behaviors

- The view is a sibling of `#jsonl-viewer`, shown by hiding
  `#terminal-area` (as the Stats tab does), so the grid's state survives.
  `hideAllViewers()` calls `hideAgentsView({ restore: false })`, as do the
  Agent Files tab, Settings and the grid; only the toggle
  restores the terminal area.
- The view persists `localStorage.agentsViewActive` (`'1'`/`'0'`).
  `initAgentsView()` reads it into `agentsOpenAtStartup`; `app.js` calls
  `restoreAgentsViewAtStartup()` after the working set is restored, so the
  view is shown once the restored sessions are open.
  `agentsShowFinished` persists under `localStorage.agentsShowFinished`
  (`'0'` hides finished sessions); the grouping under
  `localStorage.agentsGroupBy` (see "Group by").
- `claude --bg` prints its id wrapped in ANSI colour codes (see "Measured
  facts"); `parseDispatchOutput` takes the first standalone eight-hex token,
  which the colour codes do not hide, and `dispatch` reports
  `ok: true, id: null` when there is none — the row then arrives through the
  files.
- `claude agents --json --all` runs through an interactive login shell
  (`runClaudeCommand`), so rc files may print to stdout around the JSON.
  `parseCliList` first tries a strict parse, then the candidate arrays that
  start with `[` at the start of a line and end with `]` at the end of a line
  (at most 32 of each), and returns `null` when none parses. A verb's error
  text goes through `stripShellNoise`, which drops only the leading
  `bash: no job control in this shell` / `cannot set terminal process group`
  lines; the CLI's own stderr is kept verbatim.
- `claude rm` runs from the home directory, never from the job's cwd: that
  directory may be the worktree `rm` deletes, and Windows refuses to remove a
  live process's cwd. `stop` and `respawn` run in the job cwd (respawn's brief
  needs it), falling back to home when it no longer exists.
- An attach tab's `cli-session-state` status comes from the daemon worker's
  descriptor (same `sessionId`), so busy/idle needs no special path.
- When a row is attached here and the user runs Stop or Delete on it, the
  renderer calls the main-side verb first and stops the local attach pty
  (`stopSession`) only after success, marking the open entry with `jobEnding`
  before stopping it. The header and exit banner read Stopped without claiming
  the job keeps running. Detached is reserved for a user Detach of the attach
  client. A refused verb keeps the tab open.
- Row, grid and header Stop use `planSessionStop(..., {jobStop:true})` and
  preflight `checkBgAgentVerb('stop', jobId)` before the one danger confirmation.
  An invalid 8-hex job id or an unknown job check is excluded with its reason.
  When `bgAgentLiveJob` reports `known:true, job:null` for an attached tab,
  Stop only detaches it and never sets `jobEnding`; the dialog says the daemon
  does not report the job running and the exit reads Detached. This includes
  the early handoff window and is not proof that every process has ended.
  Whether `liveElsewhereChecked` counts the attach client's own descriptor
  remains a live qualification item; stub tests cannot establish it.
- Narrow widths: a row's grid columns add up to ~670 px of minimum width.
  Without `min-width: 0` on `#main` that minimum became `#main`'s own, so
  with a narrow window or a wide sidebar `#main` ran past the window edge
  and the header's right end (New agent) was clipped by `body`'s
  `overflow: hidden`. `#main` now shrinks to the space left, the list
  scrolls sideways, and the header wraps its controls (`flex-wrap`, New
  agent `flex-shrink: 0`) onto extra rows.
- Dispatch dialog layout: `.dispatch-agent-dialog` scrolls inside the
  window (`max-height: calc(100vh - 32px)`, `overflow-y: auto`). Its direct
  children do not shrink in the flex column: a short window scrolls instead
  of compressing rows until textareas and the mode grid cross separators.
  Rows use a grid with labels aligned at the top; Project, Name, Agent and
  the permission grid fill the same right column. Prompt and Additional
  Directories span the row. Project reuses `.settings-select`, the shared
  Settings select style (#467/#468). All overrides are scoped to this dialog.
- Window controls: the frameless window draws the system buttons over the
  top-right corner, and `#agents-viewer-header` is the top row of `#main`.
  It is in the `window-frameless` header lists of `style.css` (right inset
  `--strip-inset-right`, left inset for a collapsed sidebar), and its labels
  are `no-drag`, so New agent stays clear of the controls and a click on
  "Finished" or "Group" does not start a window drag. A new view that
  reaches the top of `#main` must join those lists; see
  [window-frame.md](window-frame.md).

## Dispatch

`showDispatchAgentDialog` offers Accept Edits, Auto, Plan and Bypass from
`BACKGROUND_PERMISSION_MODES` in `public/dialogs.js`. On opening and on each
project change the project's own permission mode is preselected when it is one
of the four; otherwise Accept Edits is. Bypass carries the `dangerous` style. This four-mode set follows the maintainer's proposed
background choices for #501; it is kept in one constant so it can be revised.
Accept Edits and Auto can still stop for actions requiring approval; offering
them does not guarantee an unattended run finishes. The dialog sends the
selected `permissionMode` and `dangerouslySkipPermissions: false`.

Agent remains an optional text field: no agent-definition catalogue is
exposed by `preload.js`. `getBgAgents` returns daemon jobs and interactive
sessions, while `listSubagents` returns recorded transcripts; neither lists
available definitions. Their names/types cannot safely populate an agent
select. An empty Agent field omits the agent option. A catalogue IPC would
be separate work; the text fallback is allowed by #501.

Additional Directories is a textarea with one path per line. The IPC payload
retains its existing fields and types (`addDirs` is a string).
`splitAddDirs` in `bg-agents-roster.js` trims each line, drops empty lines and
preserves commas inside paths, yielding one directory argument per path.
Existing session settings still use commas; the dialog converts those
inherited settings to lines when a project is selected. Sandbox and pre-launch
refusals, lookup error handling and stale-project lookup guards still apply.

`test/dom-dispatch-dialog.test.js` evaluates the shipped dialog and exercises
its payload through `dispatchArgs`; `test/bg-agents-roster.test.js` checks the
directory argv. `e2e/dispatch-dialog.spec.js` opens the dialog through the
Agents view at 1400×900 and 900×700, checking row containment, separators,
top alignment and matching Project/Name/Agent edges. Its isolated Electron
instance replaces the roster IPC with an empty snapshot before opening the
view, so the journey never invokes the real Claude CLI.

## Group by

The header's `#agents-group-by` select sets `agentsGroupBy` (`none`, `state`,
`project`), persisted under `localStorage.agentsGroupBy`. `readAgentsGroupBy`
wraps the read in try/catch and `normalizeAgentsGroupBy` maps anything else
(unset included) to `state`, the default; an explicitly stored `none` or
`project` is kept. The default is not written back, so it only lands in
storage once the user picks something. The write is wrapped too, so a storage
that throws still lets the choice apply for the session. The `<select>` in
`index.html` marks `state` as `selected` to match before `initAgentsView` runs.

- `groupAgentEntries(entries, mode)` is pure and returns
  `[{ key, label, title, entries }]`, empty groups dropped. It keeps the input
  order inside each group: the renderer passes it the already filtered
  (Finished) and sorted (`sortAgentEntries`) list, so grouping never re-sorts
  rows. `none` returns one unlabelled group; the renderer then skips headers
  entirely, so the flat list is byte-identical to before.
- `AGENT_STATE_META` (key → `{ emoji, label }`) is the single source for the
  state groups' order, their header label and emoji, and the emoji at the
  start of each row's `.agents-row-state` (in every mode). `agentStateMeta`
  (entry → `{ key, emoji, label }`) is the only lookup: interactive entries
  are `external` whatever their state; a background entry whose state is
  `null` or not a key is `unknown`. Hosted `done` uses the `idle` key and
  `💤 Idle` header and row label; so does the `running` key (a hosted
  `running` job, see "Job states"). Keys in order: `working` (Active),
  `blocked`, `idle`, `running` (both Idle), `done`, `stopped`, `failed`,
  `external`, `unknown`. "Blocked" matches the row's own state word.
  Emojis are literals from the map, never data, and sit in their own
  `aria-hidden` span (`.agents-group-emoji`, `.agents-state-emoji`) so the
  label and the state text stay plain text. Project headers carry no emoji.
  A new job state needs an entry here, or its rows fall into Unknown.
- Project groups are keyed by `entry.projectRoot || entry.cwd` (see
  "Project and worktree roots"); the string is used as is (a trailing slash
  or a different case makes a different group); neither is the "No project"
  group. The label is the last path segment (`/` and `\` both split, so
  Windows paths work). Labels shared by several roots become
  `last (parent)`; if still shared, the full path. Order: a group holding any
  `agentIsLive` entry first — interactive sessions count as live, the same
  rank `sortAgentEntries` uses — then by label, case-insensitive
  (`localeCompare`, `sensitivity: 'base'`), with "No project" last in its
  rank.
- Header rows are `.agents-group-header` / `.agents-subgroup-header`, not
  `.agents-row`. The viewer's click handler checks `[data-collapse]` before
  `.agents-row`, so a header click toggles the group and never selects a row;
  the selection (`agentsSelectedKey`) is untouched by a regroup or a
  collapse. The header's `title` (full path) and `data-collapse` go through
  `agentsEscapeAttr` and are read back with `dataset`; the label through
  `escapeHtml`.
- Headers are `position: sticky` in the scrolling `#agents-list`, sized
  `1.2em` of the list's 12px (rows are 12px), weight 600, with more padding
  above than below; the count is weight 400, smaller and `--text-muted`.
- Collapsing: every header (State, Project, worktree sub-group) is
  `role="button"`, `tabindex="0"`, `aria-expanded`, with a `▾`/`▸` chevron in
  an `aria-hidden` span; click, Enter or Space (a `keydown` on the viewer)
  calls `toggleAgentsGroup`. A collapsed header keeps its label and total
  count and renders none of its rows; a collapsed project also hides its
  sub-groups; a collapsed sub-group hides only its rows. Keys
  (`agentsCollapseKey`) are scoped by mode and level — `state:<state>`,
  `project:<projectRoot or cwd>` (`project:` for No project),
  `worktree:<projectRoot>|<worktreeRoot>` — so folding Done in State mode
  folds nothing in Project mode. The set (`agentsCollapsedGroups`, a `Set`
  whose insertion order is the age) is kept in memory across roster pushes,
  regroups, mode switches and the Finished filter, and persisted as a JSON
  array under `localStorage.agentsCollapsedGroups` (read and write in
  try/catch). `parseCollapsedGroups` drops invalid JSON, non-arrays and
  non-strings, de-duplicates, and keeps the newest `AGENTS_COLLAPSE_MAX`
  (200); a toggle that adds past the cap evicts the oldest key. Keys of
  groups that no longer exist stay until evicted. The selected row may sit in
  a collapsed group: the selection and the detail pane stay (and its verbs
  keep working); the row is just not drawn. Nothing collapses in None mode.
- Worktree sub-groups: `#agents-group-worktrees` sets `agentsGroupWorktrees`,
  persisted under `localStorage.agentsGroupWorktrees` (`'0'` off; unset or
  anything else on; read and write in try/catch). It is disabled (kept
  visible, greyed through `:has(input:disabled)`) outside Project mode;
  `renderAgentsView` refreshes `disabled` on every render.
  `groupAgentEntries(entries, 'project', { worktrees: true })` adds
  `children` (`[{ key, label, title, entries }]`) to a project group only
  when its entries span more than one worktree (`worktreeRoot || cwd`): a
  project living in one worktree, even a linked one, stays flat — sub-headers
  there would only repeat the project header. "No project" never gets
  children. Sub-group label: `main` when `key === projectRoot`, else the
  worktree directory's last segment, disambiguated like the project labels
  (`main` excluded). Order: live first, then main, then label. The project
  header's count is the project total; each `.agents-subgroup-header` (1em,
  weight 600, muted, indented, not sticky) shows its own count, title via
  `agentsEscapeAttr`; the rows under it get `.agents-row--nested` (indent
  only). The option is ignored in the other modes.

## Project and worktree roots

`project-root.js` (main process) resolves, for one cwd,
`{ projectRoot, worktreeRoot }`: the git project's main working tree and the
top of the worktree the cwd lives in (the cwd may be a subdirectory).
`derive-project-path.js`'s `resolveWorktreePath` was not reused: it is
synchronous, keeps only ancestors that exist on disk, takes a cwd that is
exactly `<root>/<layout>/<name>` (layouts `.worktrees`, `.claude-worktrees`,
`.claude/worktrees`, `.work-files/worktrees`, `WORKTREE_DIRS`), and knows
nothing about `git worktree add` directories elsewhere.

1. Pattern (pure, no fs): `<root>/.claude/worktrees/<name>[/…]`, either
   separator → `projectRoot = <root>`, `worktreeRoot =
   <root>/.claude/worktrees/<name>`; the lazy match takes the outermost
   `.claude/worktrees`. Works for a directory that no longer exists (a
   finished job whose worktree was removed). Only `.claude/worktrees` is a
   pattern (`CLAUDE_WORKTREE_RE`); `.worktrees`, `.claude-worktrees` and
   `.work-files/worktrees` go through git when they exist.
2. Otherwise, if the cwd is an existing directory: one
   `git -C <cwd> rev-parse --git-common-dir --show-toplevel` through
   `execFile` (argv array, no shell, `cwd` option, `GIT_TIMEOUT_MS` = 2 s).
   `gitEnv` strips **all** `GIT_*` from the supplied environment, including
   discovery-limit variables, then applies the common `localGitEnv` policy:
   `LC_ALL=C`, `LC_MESSAGES=C`, `LANG=C`, and `LANGUAGE` removed. Other injected
   values are preserved without merging ambient variables or mutating input.
   `worktreeRoot` = the top-level; `projectRoot` = the parent of the common dir
   when it is named
   `.git`, else (bare repo, submodule whose common dir is
   `.git/modules/<sub>`) the top-level.
3. Anything else — missing directory, not a repository, git missing, timeout,
   a throw — gives `{ cwd, cwd }`. It never throws.

`bg-agents.js` attaches both fields to every roster entry (background and
interactive) in `rebuild()`: a cached value, else the pattern result or the
cwd itself, so the roster renders at once. Then `resolveMissingRoots` queues
every cwd not cached nor pending (at most `ROOT_CONCURRENCY` = 4 resolutions
at a time, never awaited by `reconcile`/`get-bg-agents`). A finished
resolution is cached (`rootCache`, a Map per cwd, `ROOT_CACHE_MAX` = 500,
oldest evicted first) and calls `scheduleRebuild()` only when it differs from
the provisional value, so a cwd that resolves to itself costs no change
event. A failure is cached as the cwd, so git is never re-run for a known
cwd until `stop()` (which clears the cache, the queue, and — through
`generation` — drops resolutions still in flight). The resolver is
injectable (`init({ resolveProjectRoots })`) for tests.

Known limits: the cache is never invalidated while the watchers run — a repo
moved or deleted, a directory that becomes a git repo later, or a git call
that timed out once keeps its first answer until `bgAgents.stop()` runs on app
quit (or a re-init calls `stop()`); the window's `closed` handler only
unsubscribes the renderer. A submodule is grouped as its own
project, not under its superproject. Two different spellings of one path
(symlink, case on Windows) can still make two groups, since the pattern
branch and the fallback keep the cwd's spelling.

## The sidebar

`bgAgentSessionIds` (a `Set` of the `sessionId` of every live background job,
`agentJobIsLive`: the shared `hosted` verdict, including the interactive override above) is rebuilt by `applyAgentsSnapshot`,
which refreshes the sidebar when membership or job activity changes.
`sidebar.js` prefixes a `bg` badge ("click to attach") to a session row with
#620's project membership or a matching roster id. Two
consequences:

- The roster set is fetched at renderer bootstrap, then refreshed on open
  and retained through the existing push while Agents is closed. #620's
  projects membership can badge a row before this first fetch completes.
- An unhosted finished job loses its badge at the next snapshot. Clicking its row
  resumes normally: the attach decision is made by `guardResume` from a live
  descriptor, not from the badge.

### Job name and direct attach (#546)

Observed 2026-11-19 after a Switchboard restart (main.log 19:15-19:23, v0.0.106):
the four background jobs were reattached one by one from the Agents view, and
the attached job 22d3a9d7 (`switchboard-dev (3)`) sat under its original
conversation row `a9f4e948` (`headSessionId: 5190855a`), titled after that
conversation. A sidebar click on such a row went through the saved-entry path:
`openSessionNow` found the `bg` hold in `skippedWorkingSetEntries` and called
`prepareBackgroundRestore`, whose `restore-background-job` IPC rechecks the job
record, worker liveness and continuations before attaching, and whose refusals
read "Check the background session in the Agents view". Without a hold it ran
the continuation lookup and a live-elsewhere probe (a PowerShell process-table
read on Windows) before `guardResume` turned the `bg` descriptor into an attach.
The Agents view's Attach does none of that: it opens `{ type: 'attach', jobId,
cwd }` directly.

Two changes:

- `mergeLocalBackgroundSessions` adds `bgJobName` next to `bgJobId`/`bgSessionId`
  (the descriptor's `name`, else the cached job's `--name`). `dedup` lists it
  among the projection keys. The `bg` badge's title names the job and its id, and
  its text reads `bg · <job name>` when the job name differs from the row's
  display name once ` (N)` collision suffixes are stripped from both; otherwise
  it stays `bg`.
- A user click (not automatic, no trigger, no explicit options, not a
  choose-again) on a row whose `bgSessionId` is the row's own session id and
  whose `bgJobId` is a valid job id asks main for the conversation's current
  live descriptor (`getSessionLiveElsewhere`). Only a `kind: bg` answer whose
  `jobId` equals the row's `bgJobId` (case-insensitive) authorizes the direct
  attach, with that descriptor's `cwd`, before the saved-entry hold, the
  continuation lookup and `guardResume` are consulted. Any other answer (another
  job, an interactive process, nothing live, a failed IPC) falls back to the
  ordinary guarded path with that answer as `live`: a row still binding
  conversation A to job J after J moved to conversation B re-resolves instead of
  attaching J under A's identity. Main's `open-terminal` attach branch still
  validates only the job id format; the binding check is this renderer-to-main
  descriptor read. Automatic restore keeps the guarded path.

Tests: `test/sidebar-bg-attach-661.test.js`.

## External Resume

An interactive row with a session id offers Resume even when the daemon is
unreachable. `runAgentVerb('resume')` opens the indexed row's head with its
parts through `rowHeadSession(row)`, as a sidebar click does, or passes the
roster's id/cwd/name fallback to `openSession` without options. This
keeps continuation resolution and the shared `guardResume` /
`liveElsewhereQuestion` adapter on the normal manual-open path. Cancel opens
nothing; acceptance resumes the head here, even when an older part is live.
An already-open row is shown by `rowOpenId`.
Background jobs keep Attach, and Resume never calls the daemon verb IPC.

## Attach

`guardResume(session, { automatic, allowBgAttach, api, confirm, live })`:

- `automatic` (restore, reload): a session live elsewhere returns `false`,
  except a background job when `allowBgAttach` is true. Working-set restore
  allows this for a resolved continuation or a saved entry with `bg: true`.
- `live.kind === 'bg'` with a `jobId`: `{ attach: jobId, cwd }`. `app.js`
  turns that into `{ type: 'attach', jobId, cwd }` and marks the entry
  `attach`. Without a `jobId` it refuses (`false`) rather than offering to
  resume.
- Any other live-elsewhere session keeps the confirm dialog.

The Agents view's Attach button builds the same options itself
(`attachBgAgent`, skipping the guard; it is only enabled for a live job).
In `open-terminal`, `type: 'attach'` validates `jobId` against `JOB_ID_RE`,
takes `cwd` from the options, runs `claude attach <jobId>` and skips sandbox,
pre-launch command and MCP emulation. The session is flagged `isAttach` with
`attachJobId`, which `isAttachedHere` (passed to `bgAgents.init`) reads to set
`attachedHere` on the roster entry. Every open attach tab, including one opened
from the Agents view, is saved with `bg: true` and a job id when known; closing or
destroying it drops the mark; the mark survives later saves,
so restore reattaches the live job at every restart. After a renderer reload
the tab is reopened through the
reattach branch of `open-terminal`, which returns `attach: !!session.isAttach`;
`openSession` sets `entry.attach` from it, so the flag survives the reload.

The view's HTML puts CLI- and file-sourced values (name, cwd, href, session
id) in attributes through `agentsEscapeAttr`, which also escapes `"` and `'`:
`escapeHtml` does not, and a quote would otherwise let a value add a
`data-verb` that a click runs.

## Send to background

Item 4 of #1023 keeps the handoff decisions unchanged and shortens the copy.
The busy question leads with “Sending now stops the running command.”;
its body says Claude ends the turn in the background, and that Cancel only
closes the question (the user sends again when Claude is idle; nothing is queued). Unsent-text and awaited-answer refusals give one direct instruction.
The renderer puts refusal reasons in the notice body and session identity/path
in collapsed Details. The #1295 question puts the session and old-job labels
after its plain opening sentence; option labels and the Stop default stay unchanged.

A tab whose harness has `capabilities.bgJobs === false` (Codex) gets the
action disabled with a reason naming the CLI; see cli-harnesses.md
("Capabilities in the renderer"). Main still refuses it if it arrives.

### The button types `/bg` (#661)

The tab's Send to background submits the CLI's own `/bg` command into the
PTY and nothing else, then follows the session into the Agents model once the
CLI has handed off: a new `continued-in` record on the source transcript plus
a live `kind: "bg"` descriptor with a `jobId` for that target (`findHandoff`).
Decided by Jean-Baptiste on 2026-11-19: the typed command works where the
Switchboard sequence did not, so the button exploits it instead of reproducing
it. The #785 S2 route (`/exit` then a checked `claude respawn` of the
conversation's former job, with its ten pre-write guards) is retired:
`sendToBackground` has no `decideRoute`/`respawnJob` port, main passes none,
and the `bg-handoff-respawn` and `bg-recovery-1020fix` suites went with it.
A conversation that once ran as a job therefore gets a new job from `/bg`, like
a typed `/bg` would; the CLI may suffix its name on a collision (M1 Q7), which
is the name rule's business (#785 Q-F), not the handoff's. The Agents-view
Respawn verb and S1b restore keep `respawnForHandoff` unchanged.

**Busy sessions.** Measured 2026-11-19 (CLI 2.1.302, Windows 11, real
`claude.exe` in a node-pty ConPTY, throwaway cwd, `--model haiku`, `/bg` then
Enter (`\r`) 300 ms later, during a running 40 s Bash tool; probe copied from the M4
probe of 2026-10-15): the CLI did not defer. Timeline from Enter: job listed by
`claude agents` +758 ms; tab descriptor removed +813 ms and `Backgrounding…`
printed; `kind: "bg"` descriptor with `jobId` +2314 ms, without `status` for
about 1.1 s; PTY exit 0 +3434 ms; job `busy` +3948 ms, `idle` +12129 ms. The
in-flight Bash tool was **killed, not re-run**: the job's transcript holds one
`tool_use` whose result reads exit code 137, the assistant reported "The
command didn't finish", the output file never appeared, and the job ended
`blocked` at its prompt. This differs from 2.1.300 (M4, 2026-10-15), where the
job re-ran the tool. The hazard is now an interrupted tool and a turn that ends
early in the job, not a duplicated side effect.

Rule derived from that measurement: `backgroundRefusal(session, status,
{ force })` keeps refusing `waiting` (the Enter would answer the open dialog;
M4 case 2, not re-measured) and an unknown status, with or without `force`. `busy` without `force` returns `{ ok: false, code: 'busy' }`
and writes nothing; the renderer then asks once ("Sending now stops the running command.",
Send now / Cancel) and retries with
`{ force: true }` through the same IPC (`send-session-to-background`,
`sendSessionToBackground(id, { force })`). With `force`, `/bg` is submitted
during the turn and the 300 ms post-write check no longer withholds Enter on
`busy`; the proof and the 2-minute deadline are those of the idle case. The
exit batch (`runExitHandoffs`) never passes `force`: it keeps waiting for the
turn to end, as decided on 2026-10-21. Tests: `test/bg-handoff.test.js`
T20–T20d.

**Shell state (#1278, decided by Jean-Baptiste on 2026-11-25).** `shell` is
treated like `idle`: no refusal, no `force`, no withheld Enter, inventory class
`ready`. The CLI reports it for a background Bash that outlives the turn (#791),
and a typed `/bg` works there. The descriptor does not say whether the shell
command is a background Bash or a `!` command, nor whether the prompt is in bash
mode, where `/bg` would run as a shell command. `composerState` covers the
latter only as far as it tracks text: an unsent `!` or `!ls` is pending text and
refuses. Known blind spots, shared with `idle`: input that clears the model but
may leave the CLI in bash mode (Ctrl+U, or Ctrl+W on a single word), and input
Switchboard did not observe. Not measured with a real CLI: `/bg` submitted while
a `!` command runs in the foreground. Tests: T31–T31e.

**Continuations already hosted.** Before writing, main asks
`bgAgents.continuationJobCheck(oldId)` through the `checkContinuations` port.
A known live continuation refuses before any PTY write: otherwise /bg forks a
second job from the older transcript (#1020), which the CLI does not prevent.
Known-dead continuations still permit the ordinary handoff. Historically,
unknown liveness went ahead with an info log because typed /bg did, and the
unknown-liveness refusal was the main reason the button failed where typing
worked. #1295 narrows that policy when an uncertain job can be identified.

Every proven live owner is retained immediately, including when a later
transcript is torn or unreadable. All jobs for each continuation are sampled
to the end, in either directory order, before unknown liveness is reported.
An uncertain job cannot hide a live sibling. Traversal also reads that
continuation's own transcript and continues through deeper continuations:
S -> C1 unknown -> C2 live must retain C2. The synchronous liveJobCheck fallback
still runs at each level, excluding the sampled uncertain job ids as well as
excludeJobId. This preserves their classification without hiding a live owner
known only from the roster, including after Keep approves an uncertain sibling.
The result carries `jobs` for established owners and
`unknownJobs` for uncertain jobs (id, name, conversation id, state). Main checks
owners before uncertainty; respawn and strict stop still refuse known:false.

#1295 asks **Stop the old job**, **Keep it and continue**, or **Cancel** while
holding the tab input lock. Stop rechecks foreground eligibility and the exact
tab/conversation binding before each stop, including after fresh ownership
reads. Fresh dead liveness skips the stop and proceeds to the continuation
recheck. Fresh live liveness, including a done job's idle worker, and unknown
liveness use the existing checked ordinary stop port. Its checks cover only
the job's sessionIds, not the resume parent in this foreground tab. Strict stop
is not used here because its delete guard includes that parent's live PTY. A
failed stop cancels with its reason, never as a user decline. Success is only
a CLI acknowledgement. After the stop sequence, continuationJobCheck runs
again: no /bg unless the graph is known and contains neither owners nor unknown
jobs. #1340 additionally requires positive end evidence for every stopped job
id. A known stopped/failed state after an acknowledged Stop is accepted only
when that sample's workerLiveness is not live. This is an action-scoped handoff
policy: stopped/failed acknowledges a terminated turn after the requested stop,
and /bg only moves the foreground session. It is not proof of process death for
project deletion (Guarded stop ports above), nor permission to ignore a worker
already respawned while state.json still says stopped/failed (the descriptor
publication race above). Done is never terminal evidence here: an idle worker
can survive it unchanged.

Before Stop, conversationCheck returns workerIdentity only when the real
classifier's roster/process-table comparison proves that worker live: job id,
pid and procStart. Main retains it only for this handoff. Subsequent checks force
a process-table refresh only for ids with a stored worker identity. Other ids
use the ordinary cached process-table refresh; forcing it cannot prove the end
of an unidentified incarnation. A fresh table (processTableFresh true) with no process
for that pid, or a different creation time under the classifier's existing
FILETIME tolerance, proves the observed incarnation ended. A current live
worker or descriptor wins over this absence proof. A failed/stale table or a
pid with unreadable creation time cannot prove absence. Descriptor-only liveness
without a known roster/process identity supplies no such proof. The job file
must still match the sampled state/session before dead evidence is returned.
The remembered identities also accompany the ownership rechecks, which reread
the graph and process evidence rather than treating the earlier proof as a
permanent exclusion. The final recheck also receives the stopped ids and refuses
any of them whose worker is live again, including done jobs without a descriptor
or hosted owner. For these ids, stopped/failed jobs are also sampled before the
terminal-state skip (#1345): a worker published after the accepted non-live poll
must cancel even while state.json still says stopped/failed. A non-live terminal
sample keeps the skip, and callers without stopped ids keep the existing skip
without sampling. Main returns cancelled with that reason and sends no /bg.
No new process-death rule is enabled for deletion or
other callers without that handoff history.

A done job whose worker is live only in the roster/process table can have no
descriptor and therefore no hosted owner; an empty ownership recheck is not
proof that this worker ended. Main samples immediately, then every 250 ms for
up to five seconds while any stopped id lacks proof. The deadline is checked
before each individual sample, including the next id in the same pass and the
first sample after a wait. Proven ids need no further polling. The five seconds
bound sample starts, not an in-flight read: one already-started sample can
overshoot by the process-table probe timeout (currently 15 seconds). The fresh
post-stop check with a stored identity uses a single sample; it does not add
the classifier's delayed supervisor confirmation. Ownership graph rechecks and Stop itself are outside
this polling budget. Main revalidates the foreground tab and batch cancellation
after each sample, and checks ownership again after all stopped ids are proved
ended. The separate handoff confirmation deadline starts only after the question,
stop and this verification complete.

If the bound expires, the move returns cancelled, not declined. Main tracks
pending ids whose latest sample was live, clearing an id when a later sample
is not live. If any remain, it says "The old job did not stop in time; this
session stays in the foreground." Otherwise it says "Switchboard could not confirm
that the old job ended; this session stays in the foreground." The failure
notice includes the acknowledged ids. Otherwise unresolved ownership cancels
with its reason. Partial failure lists every prior stop acknowledgement without
claiming unverified worker death. The stop port does not atomically pin the
worker incarnation; see Guarded stop ports above.

Keep approves only the displayed job ids, then traverses again. Newly found
unknown ids require another question; known live owners still refuse. Each job
can appear in at most two questions per handoff. If its liveness keeps changing
and it would need a third question, the move cancels with an explicit reason. A failed
recheck without identifiable jobs cancels after consent. Unknown traversal
without any identified job at the initial check retains the historical info
log and proceed policy. User Cancel or an unanswered/cancelled question returns
declined, so a busy sibling row in an exit batch can still move later. Only
declined is quiet in the single action. Claude's cancellation, post-choice
eligibility refusals and failed ownership rechecks retain their failure notices.
Stop errors and prior stop acknowledgements remain visible, even if a later
question is cancelled. Exit batches report failures through exitBackgroundFailure
and describe declined as Cancel. Both action paths use the same main handler.

Only force is accepted from IPC options. The batch signal is a separate
internal argument, excluded by the IPC wrapper. Questions authenticate the
request token, sending window and main frame for answers and shown events.
The renderer acknowledges only when the queued dialog is mounted; its own
120-second timeout starts then. Main sends bg-continuation-choice-cancel with
the token on timeout, batch abort, external exit or renderer loss. closeWith
settles a queued question or closes its mounted dialog; renderer sends no stale
answer. Abort is immediate even for queued questions. The handoff's separate
two-minute confirmation deadline starts after all questions and stops finish.

Pre-write boundary guards retained from the retired bg-recovery-1020fix suite:
`bg-handoff` T29/T30; `bg-handoff-main` tests for live owners, unknown liveness,
multiple owners and a proven owner before a later uncertain tail;
`bg-duplicate-1020` tests for torn tails and uncertain sibling jobs in both
directory orders. New #1295 r2 tests cover deeper live/unknown continuations,
post-stop rechecks, consent scoped to job ids, eligibility before stopping,
fresh live/dead rechecks with the real checkStop parent-PTY refusal, the ordinary
stop of a live done worker (ACK before /bg, failure and exception), the per-job
re-ask limit, partial stop
errors, IPC option filtering, late answers,
timeout after display and batch abort/external exit. The batch Cancel test has
a second row initially busy. A single renderer Send also reaches the shipped
main and handoff functions. `send-to-background-renderer` exercises the actual
queued dialogs, their open/queued cancellation, shown acknowledgements,
concise copy and quiet Cancel. Round-3 tests also cover visible CLI cancellation,
post-choice refusals, failed Keep rechecks, and a roster-only live sibling found
after Keep through the real job service and exit batch. All use plain Node/VM
and external PTY/CLI ports;
no running Electron or daemon is covered.

### Exit handoff batch (#546, H1)

`runExitHandoffs(ids, deps)` in `session-exit.js` is the main-owned batch
primitive. It takes `send`, `status`, `waitForChange(ms, signal)`, `now`, `busyBoundMs`,
`signal` and `progress`. Results preserve input order as `{ id, ...result }`.
Rows start concurrently. A busy row emits `{ id, phase: 'waiting' }` and polls
descriptor changes in steps of at most 1000 ms. `EXIT_BUSY_WAIT_MS` is ten
minutes and can be overridden for tests. Deadline expiry returns
`busy-timeout`; a transition to `waiting` or an unreadable status returns
`needs-answer` or `refused` immediately, without a send. A `shell` row is sent
like an idle one (#1278).

A ready row emits `moving` before calling `send`; a settled row emits `done`
with its result. The first failure before a send cancels other unwritten rows
immediately. Already started sends finish and their results are collected.
A `refused` result from the single-tab primitive also counts as pre-write:
its eligibility recheck guarantees that it wrote nothing.
A failure after a send does not cancel the other rows. User cancellation
follows the same rule. External cancellation (`signal.reason.external === true`)
resolves immediately with confirmed results, started unresolved rows as
`pending`, and unwritten rows as `cancelled`. Late results and progress cannot
change that snapshot. An unconfirmed late job is not marked for bg restore;
the renderer retains the old id and relies on `continued-in`.

`runExitBackgroundBatch` in `main.js` sits immediately after the single-tab
handoff registration and before `stop-session`. It delegates sends to
`handleSendToBackground(null, id, { signal })`, reads status using
`record.realSessionId || id`, and waits through `cliSessionState` descriptor
subscriptions. A module-scope `runExitBackground` binding is read lazily by
the unsaved guard. Each busy waiter clears its timer and descriptor subscription
when its signal aborts, including cancellation from another row's pre-write failure.
The binding is assigned inside `startApplication`; its initial value
resolves an empty array. Preload exposes `exitBackground`,
`exitBackgroundCancel` and `onExitBackgroundProgress` to the renderer.
The batch shares the single-tab routing and pre-write refusals described above.

The exit renderer enrolls old ids in `exitHandoffs`, retaining the entry object
and attempt id. Both `session-forked` and the IPC result call `rekeySessionTab`
with `spawnAttach: false`, then `markExitBackground` records a closed attach
with `bgRestore` and a held `bg: true` working-set entry at its original
position. The callback retains its literal activity re-key calls. An IPC result
also handles the source-exit-before-metadata-ACK case where no event arrives.
`exitBackgroundAttempts` retains successful marks through renewed consent;
recovery uses `attachBackgroundContinuation` once per confirmed entry.
Every recovery releases the exit hold, including checked-save rejection.
Progress, terminal confirmation and cancellation share the persistent
`exit-background` notice. External exits suppress late result and event attach.
See [window-frame.md](window-frame.md#exit-handoff-backend-546-h1) for IPC
ownership, cancellation and exit-attempt rules.

Issue #656 guards the handoff continuation reader with BigInt dev/ino/birthtime and nanosecond mtime before/after each scan, restarts equal-size changes from zero, and resumes only verified growth with a matching head, following the NTFS identity/tunnelling rationale in [session-state.md (#648)](session-state.md), while keeping BigInt entirely inside the reader. If the same file grows during a synchronous chunk, that poll returns no result but retains its scanned cursor and pre-scan snapshot so the next poll can continue incrementally; an identity or non-growth change discards both.

The session header and sidebar context menu call `send-session-to-background`
for one running local Claude tab. Main refuses plain terminals, attach tabs,
remote tabs, sandboxed and pre-launch-command sessions, duplicate handoffs,
unsubmitted composer text, unknown CLI state and open dialogs (`waiting`)
before writing. Busy without `force` returns `code: 'busy'`
("Claude is working. Send to background once it is idle."); the renderer then
asks "Sending now stops the running command." and retries with `force` (see "Busy
sessions"). Running subagents require an `appConfirm` warning first;
cancel writes nothing. Composer input, busy (without `force`) or a dialog appearing during the
300 ms text-to-Enter gap withholds Enter and names the residue to check. No
recovery Enter is sent.

On the no-job route, the written `/bg` is recorded in `session.composerState` through
`noteUserInput` before the write, and the Enter after it, as
`src/main/terminals/terminal-input.js` does for typed keys. A dangling lone-Esc partial is discarded
before noting the plain `/bg` write, so a previous Esc (including Esc Esc)
cannot consume its slash as Alt+/. Other partial sequences keep their ordinary
parser handling. If that text write throws or returns false, the previous
composer fields are restored on the same object. A withheld Enter leaves the
model non-empty: a trigger queued behind the handoff refuses through its
politeness check, and a retry is refused as unsent text instead of typing
`/bg/bg`. The gap check compares the model's text to `/bg` and its
`lastInputAt` to the value our own write set, so any keystroke in the gap
withholds Enter even when it nets out.

Measured on Windows, CLI 2.1.296, 2026-10-13 (untracked scratch notes, `.work-files/live-m1m2/`): `/bg`,
300 ms, then CR runs `/background` through its completion menu. The original
descriptor becomes `waiting` / `waitingFor: "dialog open"` at +65 ms and is
deleted at +252 ms. A `continued-in` record names a new conversation at about
+0.2 s. Its live `kind: "bg"` descriptor appears at +1.6 s, with `jobId` equal
to the new UUID's first eight hex digits; it has no status for about 0.7 s.
The original PTY exits 0 at about +2 s; no `parkedJobId` or agents list appears.
The daemon job survives that exit.

Proof is a new `continued-in` target in the original transcript plus a live
bg descriptor naming exactly that target and carrying a valid job id.
`scanContinuationIndex` from `session-continuations.js` supplies the parser;
`cliSessionState.readAllDescriptors` supplies live descriptors, including
descriptors without status. A continuation alone, an unrelated job, malformed
job id or ambiguous matching jobs cannot confirm the handoff. Existing
continuations are snapshotted before writing and do not prove this request.
A snapshot that cannot be read whole is retried once, then the action is
refused with zero writes: an empty snapshot would let the live job of an
earlier hand-typed `/bg` prove this one.

The `waiting` / `dialog open` transient measured at +65 ms is part of the
success path. The confirm notice ("Claude asks you to confirm in the
terminal") is shown only when the original descriptor still exists with
`status: "waiting"` for 1 s (`BG_CONFIRM_NOTICE_MS`) without proof. The fresh
descriptor scan used for handoff proof also supplies this signal. The cached
status can retain `waiting` after deletion while the original pid is alive
(`retainAfterMiss`, with liveness probes every 5 s); deletion resets the notice
window even if that cached status remains `waiting` until after proof.

The wait lasts at most two minutes while the original PTY runs, shortened to
15 seconds after an exit is observed. `wireSessionPty` marks the physical exit
and shuts down MCP immediately, but holds ordinary exit notification and map
cleanup until the handoff settles. Success suppresses that notification; failure
releases it and displays an actionable notice. The exiting CLI is not killed
while the handoff is pending. After a proven handoff, if the original PTY has
not exited within the 15 s hold window (`BG_HANDOFF_EXIT_TIMEOUT_MS`), it is
stopped with `killPty`: the conversation already runs in the daemon, and a
lingering CLI would keep the old tab's process alive.
Output subscriptions and descriptor-change waits exist only during handoff;
100 ms bounded waits also cover transcript-only changes, with no new idle poll.

`src/main/terminals/tab-input-lock.js` shares the existing trigger FIFO by session object. The
action refuses while a trigger holds or queues that tab; triggers admitted
during handoff wait under their existing deadline. This prevents automation
text or Enter from interleaving with `/bg`. Typed terminal answers retain their
ordinary input path. A physically exited handoff record cannot be reattached
as a live PTY; reopening it asks the user to wait and use the sidebar.

The renderer destroys the original entry, replaces any non-attach target,
opens `{ type: 'attach', jobId, cwd }` under the new id, and follows the active
tab without stealing focus from another tab. It drops the old id's local PTY
state (`dropLocalPtySession(oldId, 'backgrounded')`, as `applyProcessExit`
would), so busy and running marks do not stick on a row that is not rendered.
The attach entry is moved back to the original tab's position in
`openSessions`. Known limit: a grid already on screen appends the new card at
the end of its project group; the next grid layout orders it by the sidebar
again. It sets `bgRestore` and uses
the existing `skippedWorkingSetEntries` / `keepAttached` contract to save
`bg: true`; closing the tab drops that entry. Restore intent is established
before awaiting the attach spawn. A failed attach retains that intent alongside
its error tab for the next restart. Merged-row member metadata is not copied
onto the new conversation; a source closed or replaced during IPC reports the
completed move without reopening a tab or changing replacement liveness.
The success notice says the session now runs in the background and closing the tab detaches it. Attach
failure says where to retry from the sidebar. A `/bg` typed by hand is not
followed by this action. Quit, Restart and window close reuse it through the
exit batch ("Exit handoff batch" above); the grid has no Send to background
action.

The IPC handler is the named `handleSendToBackground` in `main.js`, so
`test/bg-handoff-main.test.js` loads it through `loadAppFunctions`.

After a confirmed Send to background handoff, the handler saves the source's
continuations with `sessionCache.resolveSessionContinuations`, using the
`session-continuations` IPC's liveness lookup. It then refreshes the source row
through `writer.refreshFolder` so its `fileMtime` matches the saved index,
then notifies projects with `background-handoff`: one row is shown without
waiting for the watcher's flush. It repeats this sequence once the source PTY's
exit has been handled (`exitDrain`), so a write by the exiting CLI cannot leave
the rows split. A failure logs `[bg-handoff]` and notifies nothing. The IPC
result waits for none of this. A confirmed button handoff and a proven typed `/bg`
share source continuation persistence; later source writes are refreshed
independently of the source's exit. `persistBackgroundHandoff` captures the old
source id, folder and drain, coalesces equal BigInt stamps, reruns changed-stamp
requests, and forces exactly one exit pass. Stat, resolve, refresh and drain
failures produce one warning per failed pass; indexing never authorizes a re-key.

Tests: `test/bg-handoff.test.js`, `test/bg-handoff-main.test.js`,
`test/send-to-background-renderer.test.js`, `test/bg-handoff-trigger.test.js`,
header/control and restore neighbours.

## Detach

`stop-session` on an `isAttach` session calls `detachPty` and returns
`{ ok: true, detached: true }`: write `\x1a` (Ctrl+Z, which makes `claude attach` leave and
leaves the session running), wait `graceMs` (2000), then
`killPty` if the client is still there. If the write fails it kills at once.
A detach already pending (`session.detaching`, `session.stopRequested`) makes
every further Stop a no-op: a second kill of a ConPTY on Windows is a heap
double free (#405). The write goes through `writePty`.
For such a tab the header shows a separate **Detach (the session keeps
running)** button (`#terminal-detach-btn`) next to **Stop session**
(`terminalStopBtn.title`); row and grid card carry the same pair (#777).
Stop session runs the job's `claude stop` first, as described in invariant 3
and "Non-obvious behaviors"; only Detach reaches `detachPty` without stopping
the job.

An attach-only Stop plan detaches without confirmation and shows a 10 s Undo
notice. The renderer captures the session, `attachJobId` and `attachCwd`
before detaching. Undo waits for the local client's exit if necessary, then
checks `bgAgentLiveJob(sessionId)` before calling
`openSession(session, { type: 'attach', jobId, cwd })` with that snapshot.
A known-ended job shows an error without opening a tab; unknown liveness
still allows attachment. A `not running` detach result skips the exit wait.
Only a valid captured job id offers Undo; other detached tabs show an
informational notice. After Undo, that tab's notice starts "Reattaching to the
session…" while waiting and becomes "Reattached to the session." on success.
Progress and success put the session description on line 2. Failures put the
outcome alone on line 1 and the next step, or why there is none, on line 2, with the session
description or host below. Diagnostic text stays in the body or Details and
in the notice log.
Initial attach and background handoff both retain the actual attach cwd on
the entry. Failed detaches keep their Retry notice and offer no Undo; a mixed
Stop plan still confirms before ending its local or remote processes.

## Running the CLI

`runClaudeCommand` (`main.js`) runs `claude <argv>` through the login shell
profile so `PATH` matches a terminal; the login shell makes a call slow (a
`claude agents --json --all` took 12 s under bash on Windows), hence
`LIST_TIMEOUT_MS` 20 s and `VERB_TIMEOUT_MS` 60 s. Under cmd.exe or PowerShell
the shell would mangle quotes, `&` and newlines of a prompt, so
`claude-binary.js` finds `claude` on `PATH` and spawns it without a shell: the
`.exe` itself, or, for an npm `claude.cmd` shim (libuv does not resolve
`.cmd`), the `node` + `cli.js` the shim points to, or `cmd.exe /d /s /c` with
escaped arguments as a last resort (a multi-line argument is refused there).
On that line the shim's path is caret-escaped once, since cmd parses the
command name once, and each argument twice, since the shim's `%*` parses
them again (two passes on the path made cmd reject the name, so no opaque
shim ran headless before round 3 of #1107).
A shim whose target is a `.exe` (the current `bin\claude.exe` shape) runs
that `.exe` directly. The shim is unwrapped only when one whole invocation
line is understood (`SHIM_INVOCATION`, shared with the PowerShell helper of
`shell-profiles.js`): optionally npm's trailer `endLocal & goto #_undefined_#
2>NUL || title %COMSPEC% &` (cmd-shim 4.1.0, bundled from npm 7.24, through
9.0.0, npm 11), with `set PATHEXT=%PATHEXT:;.JS;=;% &` after it (cmd-shim
9.0.2), then `"%_prog%"` (that same cmd-shim), `"%~dp0\node.exe"` or `node`
(pnpm, yarn classic, npm 6) with no option before the quoted `%dp0%` or
`%~dp0` path of a `.js` target, or that quoted path of a `.exe` target alone,
then `%*` and nothing else. cmd-shim 4.0.x ends the file with a separate
`ENDLOCAL` line and has no trailer; a trailer that runs any other command
before `"%_prog%"` is not a trailer the regex knows. The earlier bundled
`node.exe` existence probe is not an invocation. A line that says more —
`node --require "%~dp0\setup.cjs" "%~dp0\cli.js" %*`, a bare `.js` target, a
redirect — is not reproduced in part: the shim is opaque and runs as written
through `cmd.exe`, so what it adds (the bootstrap, here) still happens (round 3
of #1107). Round 4 found the stock trailer missing from the regex: the fixture
had a shortened `2>NUL &` no generator writes, so every real npm 7+ shim was
opaque and a multi-line headless launch was refused;
`test/stock-npm-shim-windows.test.js` now runs both real trailer lines.
Only `PATHEXT` names are tried, since npm also leaves an
extensionless sh shim. `resolveWindowsClaude` returns
`{ program, args, verbatim }` or `{ error }`. The schedule runner reaches the
same resolver through `headlessClaudeLaunch` (`shell-profiles.js`; see
`schedule-runner.md`, "Windows launches").
A timeout kills the whole process tree (`taskkill /T` on Windows, the process
group elsewhere), except for `--bg`: it may have started the daemon, so only
the client is killed. The call resolves on `close` so stdout is drained, or
1 s after `exit` when a daemon holding the pipes keeps `close` from firing. `dispatchArgs` puts `--` before the prompt:
`--add-dir` is variadic and would otherwise swallow it. A job's own
`state.json` state wins over the cached CLI list's, except a non-hosted
`running` record, where the listed state wins (see "Job states").

## Known limits

- ADR 0004 slice 2 follow-ups: the pre-spawn continuation snapshot still reads
  the transcript before opening the PTY. It yields between one-megabyte chunks
  but makes large resumes wait for that read. Re-keying still snapshots the
  target synchronously on the main process, and exit-time freshness checking
  drains the source tail synchronously. Move these scans off the main process
  while preserving the pre-spawn freshness boundary and unambiguous identity.
- A `/bg` the tab never saw as text (recalled with the up arrow, or completed
  by the CLI's slash menu from a prefix) does not arm the exit hold: the
  composer only sees keystrokes. If the daemon's job is not cached when the
  CLI exits, the conversation falls back to a separate attach row.
- Archiving or deleting a session that a live daemon job runs is refused by
  `stopBeforeArchive` (IPC `bg-agent-live-job`, the same `liveJobCheck`,
  failing closed) before anything is detached; a folder archive (#482) that
  holds one archives nothing. Use **Stop session** on its sidebar row first
  when `planSessionStop` with `jobStop: true` can target the daemon job. An
  invalid job id, an unidentified or mismatched attachment, or an interactive
  tab that Stop would target instead retains the Agents view recovery. Remote
  rows bypass the local daemon refusal and retain their host stop path.
  Folder Archive checks every local part before its options dialog, even when
  the remembered "Archive the sessions" option is unchecked; a live job or an
  unknown answer refuses the action before configuration. Once allowed, with
  "Archive the sessions" unchecked a folder archive never calls
  `stopBeforeArchive`: it only hides the folder, archives and detaches
  nothing, and the job stays in the Agents view.
  Row and slug-group Archive also run this fail-closed check for every local
  part during `planSessionArchive`, before any confirmation or stop in the
  action. A refused row blocks the whole slug-group action at that stage.
- A live job keeps the sidebar's Fork button: a fork reads the transcript and
  starts a new session, it never resumes the job.
- A global WSL shell profile runs `claude` inside WSL, whose daemon and
  `~/.claude/jobs` can differ from the ones the Windows roster reads.
- `runVerb` re-reads job state and live descriptors, falling back to roster
  identity/state when the file is missing. Without any of that evidence its
  direct guard can still pass `rm`/`respawn` through to the CLI. The shipped
  IPC's fresh conversation check refuses unknown liveness before calling it.
- `MAX_JOBS` (200) limits watched directories by sorted id, not the full
  CLI/cache/descriptor candidate union.
- The jobs-directory watcher's `error` handler only logs; it does not re-arm
  the watcher, so new job directories are noticed by the next reconcile
  instead.
- Window close and app quit kill attach ptys without `\x1a` first (the
  `closed` handler calls `killPty`). The session survives; the client just
  does not leave politely.
- `parseDispatchOutput` was checked against one measured output (see
  "Measured facts"); a CLI that changes that line may make `dispatch` return
  `id: null`, which only costs the row selection.
- Descriptor liveness retains pid-only behaviour when process identity is
  unknown; a reused pid can still show an external session until the existing
  identity check has enough evidence to reject it.
- An interactive descriptor is External only when `ownProcessFilter` returns
  `false`. It is own for a PTY pid of this instance, or a descendant of one or of the main process (the
  roster's broad visibility rule; the resume and delete guards use a narrower one,
  see cli-session-state.md). On
  Windows and macOS the parent chain comes from a cached, asynchronous process
  snapshot (`.ai/contexts/cli-session-state.md`, "Own descendants outside
  Linux"). While the process list cannot be read (at startup, or when Windows
  is slow or unable to list processes), sessions with unknown ownership are
  left out of the Agents view. They appear after a successful read if they are
  external; own tabs stay out of the list. Previously known classifications
  are retained while a later read is unavailable.
- A login shell whose rc files print to stdout is tolerated by the tolerant
  list parse, as long as the JSON array stays on its own lines; other noise
  (text on the same line as the JSON, a stray line that happens to parse as
  a JSON array before it) is not, and the view then reports the daemon
  unreachable.
- Whether the CLI itself refuses `claude rm` or `claude respawn` on a live job
  is NOT verified. The UI disables both on a live row and `runVerb` refuses
  them when the roster knows the job is live; outside that (see the first
  item) nothing guards it.

## Measured facts (CLI 2.1.285, Linux, 2026-09-30)

- `claude agents --json --all`: ~0.15 s CPU; array of `{id, sessionId, name,
  cwd, kind, startedAt, pid?, state?, status?}`.
- The daemon reports a fourth job state, `blocked`, for a live job waiting on
  input, and (2026-10-01) a fifth, `failed`, for a job that ended in error.
- `claude attach <id>` in a pty: Ctrl+Z detaches, client exits 0, session
  stays `working`.
- `claude logs <id>` prints screen ANSI, unusable without xterm — not used.
- `claude --bg --name plan-check "say hello and stop"` prints
  `backgrounded · <id> · <name>`, then dim hint lines
  `claude agents`, `claude attach <id>`, `claude logs <id>`,
  `claude stop <id>`. The id is 8 hex chars wrapped in ANSI colour codes
  (`ESC[36m` … `ESC[39m`) even when stdout is piped. `parseDispatchOutput`
  returns the id for that text and `null` for a line without an id
  (`test/bg-agents-roster.test.js`).
- In a cwd that is not a trusted workspace the CLI refuses: `Workspace not
  trusted. Run \`claude\` in <dir> once and accept the trust prompt, then
  retry.` A dispatch from a never-trusted project therefore shows that
  message as its error.

## If you change this, also check

- `.ai/contexts/ipc-bridge.md` (the bg-agents handlers, the event)
- `.ai/contexts/cli-session-state.md` (the descriptor hooks)
- `.ai/contexts/project-delete.md` (the strict stop consumer)
- `.ai/contexts/window-frame.md` (the exit handoff backend)
- `.ai/contexts/session-cache.md` (local background sidebar rows)
- `.ai/contexts/schedule-runner.md` (Windows launches, `SHIM_INVOCATION`)
- `docs/background-agents.md`, `docs/keyboard-shortcuts.md`

## Persistent handoff and restore errors (#566)

The session header's background handoff, continuation attachment and startup
restore failures use `public/app-notices.js`, keyed separately as
`Send to background`, `Attach background` and `Restore`. Restore refusals and
missing transcripts use restore groups, with each affected session listed. Later
batches merge by member operation id and update repeated members' text; they retain
earlier failures until those members succeed or the group is dismissed.
Both refused results and rejected IPC promises produce a persistent alert with
Dismiss, session id/name/location, reason and recovery through the sidebar,
Agents view (for a background job) or the session's own terminal. Plain resume
failures point to reopening from the sidebar, without suggesting attachment.
External-process restore refusals
name their pid and actual descriptor cwd, including merged members; they do not promise unavailable Stop/Close
controls. Missing-index notices explain how to check/restore the transcript
and name Reindex all sessions. Display names pass through cleanDisplayName.

An automatic restore or background attachment whose open-terminal IPC rejects
or returns a failure removes the failed terminal entry and returns false. The
restore batch continues. Automatic restore failures and retries of an already
held entry retain that saved slot in skippedWorkingSetEntries for later
persistence and manual retry. A failed manual attachment without a held entry
does not add a session to the saved working set. A successful open consumes the held entry;
closing it afterwards removes it from the next saved working set. A plain manual
resume keeps its existing rejection behaviour.
The handoff caller receives the original attachment error through onOpenError
before cleanup, so its final notice retains the backend reason after the failed
tab is removed.

A confirmed handoff clears the source handoff error while a failed destination
attachment retains its own error. Successful attachments and restores clear
only their matching notices (a member's success retains other members in a
group). Waiting-for-indexing uses a transient status only for entries that will
retry automatically, cleared explicitly when indexing finishes. An indexing hold
requiring the user to choose from the sidebar remains in the persistent failure
group; a mixed batch keeps automatic progress separate. Group updates retain
their stack position and original return focus. A handoff already in progress is also informational. Remote,
sandboxed and plain-terminal refusals explain why background handoff is not
available and offer continued use of the terminal. Informational handoff success
and restore consent keep their existing transient/question behaviour. The
Agents view's own errors do not go through these notices.

Evidence: `test/dom-row-action-errors.test.js`,
`test/send-to-background-renderer.test.js`,
`test/restore-live-elsewhere.test.js`, `test/restore-unavailable.test.js`.

## Exact activity selection and diagnostics (#719)

The shared selector returns entry/source/selection/unavailable. It checks the
row's explicit bg job/session pair first, then an exact validated open attach,
then a unique identity job targeting the current head, then that head's unique
roster entry. A missing/conflicting explicit identity never falls through; an
ambiguous head never picks by roster order. Non-head identity is retained for
membership without applying its activity to the head. Genuine resumed foreground
PTYs keep their foreground rule; an attach never takes that branch.

Task evidence stays keyed by job ID through main, task worker, snapshots and
registry queries, with per-job monotonic evidence times across rekeys. Sidebar,
grid, Agents and transcript adapters pass the same accepted row and selection.
Invalid reads retain lifecycle/identity with invalid current evidence; removal
evicts the contribution. No quiet-job TTL exists. Hosting and selected-source
changes repaint while Agents is closed; token/detail/tempo updates do not reload
projects. Omitted jobs retain normal verbs when reachable: hosted jobs offer
Attach/Stop, unhosted terminal jobs offer Respawn/rm subject to conversation PID
and fresh process guards. Unreachable disables daemon verbs, independently of
Transcript availability.

Accepted projects commits and roster changes feed the pure projection observer.
Ordinary main.log receives one `[session-projection] ` JSON record per changed
logical scope/root, with current build/generation/roster provenance and deciding
inputs. CLI omission alone is silent and updates provenance. See
[activity-trace.md](../../docs/activity-trace.md) for bounds and privacy.

## Descriptor scope, terminal job evidence and orphaned members

Descriptor project grouping resolves the repository root, while descriptor
transcript scope encodes its actual cwd, including worktree components. An
orphaned bridge member retains its previous representative membership; a
present representative in another project or folder still cannot absorb it.

The task registry retains terminal timestamps per job, transports them in
snapshots, and carries them across session rekeys. Terminal evidence ends known
tasks at or before its timestamp, including after the roster entry disappears.
The selected job's watermark also excludes older replayed CLI tasks without
ending another job's own contribution.
Known evidence and unenumerated in-flight work remain visible through the
unique-job fallback. Corrupt reads can be repaired at the last valid timestamp;
older valid evidence remains rejected.
