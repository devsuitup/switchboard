---
verified: 944791ad 2026-11-29
covers:
  - "public/index.html"
  - "cli-session-state.js"
  - "local-transcript-activity.js"
  - "public/app.js"
  - "public/cli-liveness.js"
  - "public/jsonl-viewer.js"
  - "public/local-transcript-adapter.js"
  - "public/process-exit.js"
  - "public/remote-activity-ui.js"
  - "public/session-activity-dom.js"
  - "public/session-activity.js"
  - "public/session-state.js"
  - "public/session-status-projection.js"
  - "public/sidebar.js"
  - "public/stop-session-ui.js"
  - "public/style.css"
  - "remote-activity.js"
  - "session-continuations.js"
  - "session-transitions.js"
  - "src/main/remote/remote-stop.js"
  - "src/main/terminals/no-cli-restart.js"
  - "src/main/viewer/transcript-follower.js"
---

# Session state — one domain module, one icon slot

## Purpose

`public/session-state.js` owns activity and unread transitions for local PTY, local transcript and remote adapters.
Shared projections select one head activity icon across sidebar, grid and terminal, separately from process liveness.
This context records current contracts and the decisions that constrain them.
Existing [ADRs](../../docs/decisions/) supply additional rationale. A "Decided" line names its maintainer and date when one was recorded;
the others mark a deliberate design (no recorded maintainer decision): change them only on purpose, with the tests that pin them.

## Current behaviour and invariants

### Model and state machine

- `public/session-state.js` is a pure domain module, with persistent `local-pty`, `local-transcript` and
  `remote-ssh` adapters per session id. It owns no DOM, IPC or Electron dependency.

- Load `session-state.js` → `session-status-projection.js` → `session-activity-dom.js` →
  `session-activity.js`, including in whole-file VM fixtures. The projection has a CommonJS export consumed by
  `src/main/triggers/session-status.js`.
  Scripts loaded before `session-activity.js`/`app.js` may reference their later globals only inside function
  bodies called after initialization. Listener registration must not read uninitialized app state.

- `createSessionState(kind)` returns `{ apply(event), snapshot() }`; liveness is `alive`, `dead` or `unknown`.
  `attached` describes the view independently of liveness/focus, but its event is reserved and unused in
  local-pty/local-transcript adapters. Only the remote adapter feeds it via `setRemoteAttached`; do not read
  it as an open-tab flag for every adapter.

- Snapshots carry `busy`, `waitingForInput`, `attention`, `responseReady`, `manualUnread`, `agentsBusy`,
  `lastActivityAt`, `lastActivitySource`, `idleHintAt`, `promptHint`, `promptHintAt`, `writtenWatermark`,
  `seenWrittenWatermark` and `unseenWrittenActivity`. `label`, `labelConfidence`, `attachable`, `archived` and
  `stale` are reducer ports not fed by these three adapters.
  `lastActivityAt`/`lastActivitySource` record touches but are not read by `renderSessionIcon`.

- A busy event clears `waitingForInput`, `responseReady` and `manualUnread`; an idle event sets
  `waitingForInput` and assigns `responseReady = event.armReady !== false`: `armReady:false` actively clears
  any existing readiness. These event rules are not a global exclusivity guarantee: `markUnread` sets readiness without changing busy or waiting, and `turnEndForgotten` can clear
  waiting while preserving readiness.

- Attention is orthogonal to busy: setting explicit attention clears busy, waiting, readiness and manual
  unread; busy events never clear attention. Clearing attention restores nothing. Explicit attention replaces
  descriptor ownership; descriptor-owned attention can also be released by descriptor/liveness events.

Decided (PR #282 adversarial review, 2026-09-13): independent OSC busy and attention streams must not dismiss a pending prompt on a busy edge — do not revert; pinned by `test/session-state.test.js` and `test/local-pty-adapter.test.js` (busy after attention preserves attention).

- `turnEndForgotten` clears waiting and optionally busy only. `forgetObservedTurnEnd` touches an existing
  local adapter without creating one and clears the head's `ended` and `endArmed`.

- `renderSessionIcon` returns `{ classes, slotClasses, glyph, title }` for one winner: attention →
  responseReady → busy → agentsBusy/backgroundWork → waitingForInput → stale → archived, otherwise idle. Idle
  is a fallback, not an age-based predicate; response-ready wins a busy/readiness tie.

- Each winner supplies one `session-icon--<rung>` class, never a union. Row `needs-attention`,
  `response-ready` and `cli-busy` come directly from snapshot fields, not the winner's `classes`; attention
  and busy may coexist.

- Only `session-activity-dom.js` writes the four activity classes (`cli-busy`, `needs-attention`,
  `response-ready`, `has-busy-agents`). ESLint checks literal/template class mutations, HTML/class
  assignments, attributes and inserted HTML; computed `classList[method]` calls are forbidden.
  Variable/concatenated class names still require review. Tests are exempt.
  Use `setNeedsAttention`, `setResponseReady`, `setCliBusy` and `setHasBusyAgents` from that DOM module;
  liveness drives the separate `is-alive` row class through `setIsAlive` in `applyStateClasses`.

- Focus and `armReady` are caller decisions. An attached tab does not prove that the user has seen its output.

Decided (migration #246; author/date not recorded): keep seen/focus policy in the caller, passed as `armReady`; attachment is not seeing — do not revert; pinned by `test/local-pty-adapter.test.js` (focused idle versus unseen closure).

### Head-turn projection and observed ends

- The conversation head is `headSessionId || sessionId`. Its transcript state is `open`, `closed` or
  `unknown`; empty/unreadable tails, missing main-thread evidence and untimestamped deciding records are
  unknown.
  `transcript-turn.js` retains its `closed` API for trigger delivery alongside `state`.

- Timestamped main-thread prompts/assistant records open a turn. Closure needs an idle queue and
  `end_turn`/`stop_sequence` with a later `turn_duration`, an API error, an interrupted request, local-command
  output or manual-compaction closure. Task notifications without a reply do not reopen it; automatic
  summaries preserve the preceding turn and alone are unknown.

- `system/informational` records do not advance `lastEntryAt` or replace turn evidence, even during an open
  turn. Real prompts, assistant records, queue operations and closure ordering still apply. Synthetic
  regressions do not establish an exhaustive CLI informational-content catalogue or explain a live delayed
  spinner.

- The worker uses `transcript-turn.js:DEFAULT_TAIL_BYTES`, verified cache invalidation and independent head
  revisions. Apply head evidence before background snapshots, reject older/equal revisions and repaint
  changes. Only state/`lastEntryAt` changes replace renderer `observedAt` and touch adapters; mtime-only or
  untimestamped bookkeeping preserves the observation.

- Liveness (PTY here or live descriptor) gates animation. Ordinary animation requires an open head; background
  descriptor `busy` may project an open busy slot over open/unknown evidence without changing stored head
  state. Closed PTY/transcript evidence wins. Job working, OSC busy/progress and file touches alone do not
  open the stored head.

- Descriptor idle must be strictly newer than `lastEntryAt` on the CLI clock; OSC idle must be strictly newer
  than changed evidence's renderer `observedAt`. Equal/stale hints cannot close an open head. This separates
  host clock skew from local observation ordering.

- Background projection excludes frozen idle descriptors and untimestamped prompt hints. Untimestamped idle
  can resolve an otherwise unknown ordinary head. Busy/touch clears a prompt hint only when strictly newer
  than both hint timestamps; repeated identical idle cannot restore it, but a new transition to idle can.

- Merged rows retain the head's busy, prompt, readiness, turn and written state. Attention, agents/background
  work and liveness may aggregate across members; older open turns never animate the head. If only older
  members have PTYs here, their observed ends gate waiting, and an open head prevents the ring.

- `taskRegistry.background` includes non-agent work, including paired local background Bash launch/results;
  remote turn-only reads do not ingest tasks. Static full braille represents background work. Attention then
  Response ready outrank it; unseen closure keeps readiness until read or consumed by attention.

Decided (JB, 2026-10-14): keep **● Response ready** and its priority even while it masks background work until seen — do not revert; pinned by `test/head-turn-spinner.test.js` ("an unseen closure keeps response-ready priority, and OSC cannot create or consume unread turn evidence").

- A PTY-here head at rest needs an observed end since that PTY opened to show waiting; otherwise it shows
  Idle/green dot. Elsewhere, live non-open heads can wait; unknown waiting reads `Turn state unavailable`.
  Projection never mutates stored turn evidence.

- OSC waiting is adapter `waitingForInput`; transcript observed end is a renderer-observed open→closed
  transition retained in `headTurns.ended`. First closed snapshots, descriptor idle, prompt hints, silence and
  decay are not transcript observed ends. Focus and `clearUnread` do not clear `ended`.

- Opening a head clears its transcript end. Busy/progress/reconciled busy and attention clear the OSC end;
  known→unknown and `beginPtyOpen` clear both. PTY start also clears busy and `endArmed`, retaining
  revision/head/unread evidence; a fresh open snapshot must arm the next transcript end. Typing without
  submitting writes no activity state.

- Remote shadow writes skip any unclosed local tab even before the PTY poll. Attach edges repaint without
  forgetting ends. Ends survive sidebar rebuilds, not reload/restart; re-key always moves local state and only
  `preserveHead` moves transcript ends. Fork/clear preserve OSC ends but not transcript ends; background
  attach calls `beginPtyOpen`.

- Job fan kind `shell` is normalized to canonical `bash`. Agents rows share turn/registry facts and repaint on
  turn/task changes; job state alone establishes liveness. Legacy adapter hints are not authoritative row
  classification.

- Local bootstrap uses positively live owners; verified local writes reach the worker even with a PTY. Remote
  bootstrap/successful refresh reads live unarchived mirrored heads in one `turnOnly` batch, including
  unchanged-folder cycles, without task replay or additional SSH inside the batch/per-row polling. Host alias
  is exact, children use `parentSessionId`, archive metadata is refreshed per batch.

- Snapshots use `task-snapshot` even without projects changes. Missing descriptors on successful host
  snapshots make member liveness unknown without completing tasks; failed snapshots retain freshness policy.
  Remote precision follows host mirror refresh/configured pull interval, not a guaranteed latency. Worker turn
  retention evicts oldest entries at its 2048-entry bound.
  Remote reads run after folder scanning; the worker stat cache avoids rereading unchanged transcripts.

- Background continuations preserve the row, head revision/observation/unread and adapter prompt clocks; a
  newer destination revision wins. Ordinary continuations preserve head evidence without preserving the source
  DOM row. Fork/clear do not inherit the old transcript closure.

### The local-pty adapter

- `localPtyStates` holds persistent reducers. `setActivity`, `clearUnread`, `setAttention` and re-key/purge
  route projection through `projectLocalPtyState`/`applyStateClasses`; `syncLocalPtyAgentsBusy` updates
  existing state only, and purge deletes it. The Map/Set-like `sessionBusyState`, `responseReadySessions`,
  `attentionSessions` are views of these reducers.
  Writes through those compatibility views land in the persisted reducer too; `buildSubagentItem` still
  reads them directly. Initial parent rows use stored/merged snapshots, not those views. Row activity classes
  read snapshot fields independently of the single winning icon, so attention and busy may coexist.

- `setActivity` consumes OSC busy/idle/notifications and reconciled poll hints. Only a real busy→idle edge
  with `armReady` and an unfocused session arms adapter readiness. Focused/`armReady:false` idle sets the
  legacy waiting hint; the shared head/liveness/observed-end projection determines the displayed state.
  The reducer's `armReady:false` assignment clears readiness, but `setActivity` returns early for a
  duplicate/late idle when readiness is already set and busy is false; that is not a new idle transition.

Decided (local-pty migration #246; author/date not recorded): a local busy→idle transition while focused or with `armReady:false` keeps Waiting for input rather than reverting to Idle — do not revert; pinned by `test/local-pty-adapter.test.js` ("decided: a local row going idle while active shows ...") and `test/session-state.test.js` ("busy(false) with armReady:false arms waitingForInput but not responseReady"). This is the adapter/observed-end contract; the current shared head/liveness gate above still applies. The same local-pty suite pins the unseen closed turn retaining Response ready.

- Duplicate/late idle preserves existing readiness/manual reminders. Only genuine busy→idle notifies idle
  listeners. `reconcileBusyState` ignores poll facts when the per-session activity sequence advanced after the
  poll began.

- Local PTY subagents come from `detectSubagentTransitions`/`activeSubagentsByParent`, mirrored at the common
  repaint point; never add a second IPC feed. Spawn, completion, PTY-gone and TTL cleanup share that path. The
  row reader also consults transcript/remote attribution; child activity retains its separate TTL.

- Codex title/notification classifiers feed the same `setActivity`/`setAttention` local-PTY adapter;
  classifier contracts belong to `cli-harnesses.md`.

#### migration status

All three kinds use persistent reducers and the common DOM projection. The local-pty compatibility views
remain for legacy readers; remote busy/decay still calls `setActivity` in parallel. Parent subagent readers
combine local IPC and remote/transcript attribution rather than replacing them with one adapter field.

### The remote-ssh adapter

- `remoteSessionStates` holds `remote-ssh` reducers. Watch events apply `transcriptTouched` and busy; timers
  use `PIP_DECAY_MS`, shortened to `SUBAGENT_PARENT_DECAY_MS` with agent hints, including cold seeds. Agent
  touches can shorten a pending parent timer. Decay uses `armReady:false`: no closure or unread evidence from
  silence.

- `applyRemoteDescriptor` seeds status/time and ALIVE-filtered descriptor liveness. Explicit absent descriptor
  evidence on a successful snapshot becomes unknown, never dead; host errors retain prior liveness.
  `setRemoteAttached` follows per-row `activePtyIds`; there is no dedicated attach IPC event.

#### Row ownership: attached vs unattached

- Only the owning adapter paints a row: attached remote rows use local PTY, unattached rows use remote hints.
  Both busy/decay mutation guards and `projectRemoteState`'s paint guard are required. Legacy parallel
  `setActivity` feeds remain, but grid/rows select snapshots.

- True→false attach handoff cancels busy decay, clears busy and descriptor-owned attention, purges shadow PTY
  state, and sets `remoteSeedFloors`; only genuinely newer `remoteActiveAt` can rearm busy. Pruning drops
  absent-row states, timers and floors.
  `pruneRemoteActivityTimers` also discards the adapter's `attached` flag when it drops the state; it does
  not stop the PTY. A missing rendered row is not proof that an attached process ended.

- Successful remote Stop cancels both timers, clears source agents/busy/attention, sets dead/unattached and
  purges shadow activity before projects reload.

### Descriptor-owned attention

OSC 9 does not reach Switchboard from a tmux pane, so the descriptor is the only attention signal for an
unattached remote row. Local question attention also uses the descriptor: the local `AskUserQuestion`
path does not supply an OSC 9 attention notification.

- Local descriptor attention is suppressed for the active session and when descriptor time is not strictly
  newer than head `lastEntryAt`. No head timestamp permits waiting; a head timestamp with no descriptor
  timestamp does not. Leaving an unanswered dialog can raise attention on the next refresh.

- Local descriptor loss releases descriptor-owned attention while retaining explicit OSC attention. Background
  rows skip ordinary descriptorStatus; unsupported/stale waiting or a selected job that actually owns the
  projection releases descriptor attention. A merely selected unhosted stale job with a foreground PTY does
  not own it.

- `descriptorStatus` waiting with `attention:true` and non-dead liveness clears exclusive activity and raises
  descriptor-owned attention unless explicit attention already owns it. `attention:false`, non-waiting status
  with `attention:true`, dead liveness and explicit attention release/replace ownership. Busy/touches cannot
  dismiss it.

- Descriptor absence is a null status on the remote session object: `annotateRemoteAttachable` in main
  normalizes absence to `null`, including placeholders after `mergePlaceholderSessions`. Sidebar refresh
  calls `seedRemoteActivity` → `applyRemoteDescriptor`; `descriptorStatus` with null status releases
  descriptor-owned attention, so an unattached row loses that attention at the next refresh. Host errors
  pass `attention:false`, also releasing it; attach handoff and Stop release it too. The helper
  `applyRemoteDescriptor` alone would skip an undefined status, but the shipped main path supplies null.

- Host error/recovery must notify the renderer independently of file changes. Initial sidebar construction
  reads stored remote/transcript snapshots so morphdom cannot erase their activity. Attached remote painting
  remains owned by the PTY path.

### The local-transcript adapter (step 4)

- `storedActivitySnapshot` refreshes local descriptor state, then selects active PTY → unattached remote →
  local transcript → local fallback; merged members use the same selection. Transcript events apply touch/busy
  then `LOCAL_TRANSCRIPT_DECAY_MS` decay with `armReady:false`. Head snapshots independently supply
  closure/readiness.
  `LOCAL_TRANSCRIPT_DECAY_MS` in `public/local-transcript-adapter.js` and `PIP_DECAY_MS` in
  `public/remote-activity-ui.js` are both 20000 ms, duplicated constants rather than a shared definition.

Decided (local-transcript migration #246 after #245; author/date not recorded): feed descriptor status and liveness to local-transcript too, widening the original ports table because no PTY here does not mean no live CLI elsewhere — do not revert; pinned by `test/local-transcript-adapter.test.js` and `test/dom-sidebar-local-status.test.js`.

- Losing a previously live local descriptor without a PTY resets the local fallback to blank unknown, not
  dead. Transcript loss deletes its state and both timers; the loss marker bounds late parent/child hints
  until descriptor return, takeover or prune. Never-seen descriptors stay unknown; unknown liveness cannot
  prove an ordinary animated head.

- A transient descriptor read miss retains known evidence main-side while the PID remains live; descriptor
  loss is not a verified completion.

- Each local merged member has its own `mergedMemberStatuses`. Dedup refreshes/clears existing member statuses
  without adding never-standalone members to `sessionMap`; an O(1) accepted-row index precedes stale map data,
  then rendered owner and fallback row lookup. Never borrow representative status for a hidden member.
  Keeping never-standalone members outside `sessionMap` preserves restoration's project-path resolution
  through the representative; stop/delete use the member index too.

- Register `initLocalTranscriptAdapter` only after app state exists. Earlier messages are dropped; later
  verified/trailing writes recover activity: a session still writing is marked busy within about a second
  of app initialization (`DEFAULT_IPC_MIN_MS = 1000`, with trailing emission). This conditional bound
  does not promise recovery without further verified writes or establish real end-to-end latency.
  Main and renderer reject PTY-owned transcript hints; takeover cancels both timers/state/loss marker and repaints immediately. All
  adapter paints use `applyStateClasses`.
  `localTranscriptStates` holds one persistent reducer per id. Both `pruneLocalTranscriptTimers` and
  `pruneRemoteActivityTimers` run from `refreshSidebar`, even when unchanged rendering is skipped.

### Verified watch notifications

- `createLocalTranscriptTracker({ projectsDir, hasPty, onActivity })` verifies only named transcript paths
  asynchronously; top-level UUID transcripts use two path components and children use
  `subagentParentFromParts`. Watch invalidation alone cannot light a row; `record(parts)` returns a promise
  with immediate/trailing callback delivery.
  Main calls it directly from the raw named JSONL watcher, before the debounced cache refresh. Its
  `sessionHasPty` ownership guard skips exited sessions and matches `session.realSessionId || key`.

- Handle/path stats use BigInt device/inode/birth-time and nanosecond write timestamps. First nonempty writes
  at/after tracker creation minus `FIRST_WRITE_MTIME_ALLOWANCE_MS` count; older files establish quiet
  baselines. Growth or advancing write mtime counts, including same-size rewrites; access time does not. This
  is metadata evidence, not a byte comparison.
  Keep the first-write cutoff anchored to tracker creation, not each file's first observation. A metadata-only
  operation advancing write mtime can signal activity. BigInt identity is required because NTFS file IDs can
  exceed Number precision; NTFS tunnelling can preserve birth time across replacement, so birth time alone
  cannot establish identity (#648).

- Identity/size/mtime must agree across verification. Same-identity forward changes retry the dirty file
  without losing pending delivery; truncation, replacement, backwards mtime, deletion and I/O failure
  invalidate pending evidence without completing a turn. Checks serialize per file and reject stale results.

- Throttle uses `DEFAULT_IPC_MIN_MS`; parent key is the session id, child key is `JSON.stringify(['sub',
  parentSessionId, agentId])`. Remote keys also include alias. Child throttling is distinct per agent, not
  shared per parent.

- Keep the last verified update in a throttle window; reverify its file and PTY ownership before trailing
  delivery. `dispose()` cancels pending work. This tracker is not a historical scan worker; cache bounds use
  `DEFAULT_MAX_FILES` and `DEFAULT_BASELINE_TTL_MS`.

### Written output and unread reminders

- Mark as unread/read targets the head. `markUnread` changes only responseReady/manualUnread, preserving
  liveness/turn evidence. Projection includes the local manual flag even with another selected adapter; read,
  genuine busy edges, attention and newly open head consume it. Open/attention projection clears only the
  manual reminder, not unrelated PTY readiness.

- Manual reminders use the existing Response ready slot and survive sidebar rebuilds only, not renderer
  reload. The native unread button remains keyboard focusable with the action-strip focus styling.

Decided (written-output #626; author/date not recorded): blue title writing and Response ready glyph consumption remain separate — do not revert; pinned by `test/session-written-activity.test.js` and `test/local-pty-adapter.test.js` (attention preserves unseen title writing).

- Blue titles mean unseen written head output, independently of busy/closure/background/readiness. Attention
  visually wins without consuming the written watermark. Separate written state survives adapter takeover,
  descriptor loss, teardown and rebuild, moves on both re-key paths, and has no restart persistence.
  Child/older-member text is never aggregated into head unread.

- Only `writtenActivity` advances its monotonic safe-integer watermark. `writtenActivitySeen` advances seen at
  most to its captured watermark and never beyond written; delayed callbacks cannot consume newer output.

- A complete main-thread assistant/tool-result/task-notification/local-command output digest drives unread.
  First snapshot is a baseline; unchanged digests, watch/mtime/descriptor/scan/bookkeeping/sidechain activity
  and task existence do not advance it. Partial records wait for newline. PTY data only acknowledges
  rendering, never detects written output.

- `createTranscriptTailReader` reconstructs complete lines up to its tail target within `READ_BYTES` per read,
  continuing cached partial scans; it is not conditional on finding an output record. `MAX_PENDING_BYTES` caps
  retained records: oversized assistant/tool-result records use an offset/length surrogate, not a full content
  digest. Turn/time classification uses only the final bounded tail. Compaction-cursor reads use the smaller
  tailBytes budget; later cursorless reads refresh deferred writing even with unchanged metadata.

- Seen requires visible rendered output at the bottom, not keyboard focus. Terminal callbacks consume the
  batch capture; later digests may count only with no queued flush, hidden replay or pending write callback.
  Single view must be active; a grid card needs the output-visibility gate (99% intersection).
  Scroll/focus/visibility/reveal/intersection recheck it; the hot path skips style queries without unseen
  writing.

- Transcript reads capture before IPC and consume only that capture after visible bottom rendering; empty
  reads and child transcripts consume nothing. Explicit clear needs no visibility; single/grid selection
  passes watermark zero and lets reveal consume output. Grid rendering consumes writing only, leaving
  attention/readiness to their focus/clear policy.

### The icon slot (step 3b)

- One fixed `.session-icon` slot per session/subagent row; host reachability retains
  `.session-status-dot.remote-host-dot`. `.running` remains independent of icon priority and follows
  PTY/subagent attachment. Slot geometry stays fixed across rungs.
  Keep the 6px box; Waiting draws its glyph in `::before`, with transparent fill and no halo/animation.
  Active rung backgrounds use `!important` to beat `.running` without ancestor priority chains; waiting
  overrides its fill and shadow too, while idle/stale/archived keep their own base rules.

#### The slot's CSS keys on its own rung class alone

Decided (coordinator follow-up, 2026-09-11): CSS paints the chosen rung rather than resolving priority again — do not revert; pinned by `test/session-icon-slot-css-boundary.test.js`.

Decided (icon-slot migration #246; author/date not recorded): keep the `session-icon--*` namespace distinct from row activity classes — do not revert; pinned by `test/dom-sidebar-icon-slot.test.js` and `test/session-state-boundary.test.js`.

- CSS keys visuals on `session-icon--<rung>`, with no `:not()` priority arbitration. Busy is animated blue
  braille, agents/background work static violet braille, attention an orange blinking LED, readiness a cyan
  dot, waiting a static hollow orange ring, idle a filled dot, stale an opaque neutral dash, archived a dim
  dot. Waiting overrides running fill/halo; idle-running adds a satellite.

- `has-busy-agents` is a tint, not a second priority decision: it makes the busy spinner violet on rows/cards
  and the header icon itself. Dormant rings, pause and terminal/idle-running halos are valid ancestor
  selectors. `--state-waiting` has a light-theme override; terminal themes affect xterm only.

- `scheduledRunIcon` replaces the ordinary winner for local rows with `runningScheduleIds` only in
  `paintSessionIcon` and `paintSessionIconFromSnapshot`: scheduled class, ⏱, `Scheduled run in progress`,
  no lifecycle. It wraps `noCliIcon` and is not a reducer rung. Incremental `applyStateClasses` and
  `paintTerminalHeaderStatus` use `noCliIcon(renderSessionIcon(...))` without `scheduledRunIcon`; those
  paths do not guarantee the scheduled override.

- Busy braille pauses while hidden or unfocused via `busy-spinners-paused`, including newly rendered icons.
  Startup, focus/blur, visibility and captured passive pointer/key events update it synchronously. Both
  visible and focused resume animation; glyphs, labels and activity/attention state stay unchanged (ADR 0002).

- `writeIconSlot` replaces all old `session-icon--*` classes and writes title, `data-glyph`, `role="img"` and
  accessible name. Tooltip override does not replace the accessible activity title; optional distinct text is
  appended. Lifecycle segments deduplicate case-insensitively. A supplied descriptor appends one `CLI status:`
  suffix with waiting reason; grid/header omit it.

Decided (status presentation #286/#629; author/date not recorded): grid tooltips and accessible names keep shared activity/lifecycle without the sidebar CLI descriptor suffix — do not revert; pinned by `test/dom-grid-shared-activity-629.test.js` (shared activity parity and suffix counts).

- Sidebar background tooltips retain activity/job/update/in-flight detail. Working status text stays empty
  unless attention is needed; attention, idle, blocked, terminal and unavailable have concise labels.
  Attention/blocked remain visible with invalid activity evidence. Other surfaces keep the shared activity
  title.

- Header `#terminal-header-status.session-icon` uses the same slot and lifecycle. PTY presence forgets old
  exits; recorded Detached/Stopped/exit details otherwise survive. Member updates repaint the active
  conversation, including filtered rows; unrelated updates return early. Header-specific hot-path routing adds
  no poll/timer/layout measurement.

- Grid shares stored/merged snapshots and icon painter, authoritative task count and unseen-title rule.
  Running indicators refresh cards outside the PTY-signature gate. Member-to-card indexing is maintained by
  registration/re-key/removal/unwrap/rebuild; individual updates touch matching cards, periodic updates visit
  each once. Grid does no lifecycle ingestion or expiry.
  Grid head/member selection uses the union of rendered, indexed, mapped and opened conversation members.

- Lifecycle priority: PTY Open/Attached here → finished unhosted job → hosted job → live elsewhere/on host →
  dead without recorded exit → recorded exit → dormant → Liveness unknown. Death without an exit is Not
  running. The status bar/filter count PTYs as `N open here`; Stop keeps its existing PTY/live-row visibility.

#### Surfacing status on the session object (`.session-meta` layout, issue #286)

- The base metadata order is `session-time`, `session-short-id`, `session-status`, with status always present
  and empty when absent; merged-part badges can add a child before status. Gap and status-only auto margin
  keep the short id stable. Descriptor text is waiting reason plus `formatStatusAge`, joined by ` · `, from
  the head descriptor.

- A background label owns the status line. Without it, incremental `applyStateClasses` refreshes the
  descriptor line only for `backgroundActivityIsForeground`; other rows keep their rendered line.
  `paintSessionIcon` does not write status text; all painters choose the head descriptor, excluding child rows
  where appropriate.

- Remote descriptor-only `placeholder:true` rows keep the same remoteAlias/status/time/attachability/liveness
  contract. They simply omit `.session-jsonl-btn` because no transcript exists.

### Shared main-process status

- Both pure exports normalize `proof ?? {}` and use one head/snapshot/proof. Status returns only `{ state,
  detail }`: ambiguous → confirmed dead exit → no live proof → blocking dialog → open head → verified shell →
  closed/prompt → unknown. Unread/readiness/attention/waitingForInput alone never prove blocking.

- Only current generation tree-death proof with no live successor sets dead/confirmedExit/ptyHere=false
  together. PTY/attach exit, ownerDied and row removal alone do not. Callers verify
  ownership/freshness/pid/job identity and reject competing/stale generations; pure projection performs no
  such observation. The gather deadline is its `now() + 2000` code bound.

- Record repeated OSC observations against captured PTY/generation, ignore replaced-generation output/exits,
  and let newer busy defeat older idle. Worker observedAt stays tied to original changed-head event time;
  request/read timestamps remain separate from `evidence_at`. Re-key transfers generation to normalized new id
  and drops old proof; reopened ids use a globally increasing generation.

- Exit cleanup releases generations without proof; pending observations release at settlement unless proof was
  retained. The insertion-ordered status-exit map caps at 256 and evicts matching generations with proofs;
  eviction never implies death.

- Attributed current waiting reasons other than `input` beat open/shell. `proof.shell` requires a verified
  interactive shell; missing descriptors leave unknown while independently established head facts survive.
  Ambiguity or positive liveness prevents confirmed exit.

### Opening a session once

- Sidebar Open targets the head, not an older dormant member, and clears dormant markers while preserving
  existing open-tab reuse and explicit restore/attach targets. `openingSessions` joins equivalent in-flight
  opens and returns their outcome; automatic opens join any open, user opens wait out automatic attempts then
  apply user confirmation semantics. Resolved continuation ids also register/join the same open.
  `openingSessions` records the in-flight promise synchronously and removes every key owned by that open
  on settlement. User opens set `continuationRetryCancelled` (and, outside restore,
  `sessionOpenedOutsideRestore`) before awaiting an automatic attempt.

### Reopening a plain terminal

- Reopening keeps the clicked id and selects `customOptions` → `{type:'terminal'}` for a plain terminal →
  `resolveDefaultSessionOptions({ projectPath })`. A terminal skips CLI launch defaults; closed entries are
  destroyed before normal reopening. Main selects a shell for type terminal; other paths use the selected
  harness/attach route, not invariably `claude --resume`.

Decided (plain-terminal reopening; author/date not recorded): launch defaults deliberately do not supply the session type; carry `type: terminal` across IPC and keep the clicked id — do not revert; pinned by `test/open-session-terminal.test.js`. The resume-with-config action is absent on terminal rows; supplied custom options still take precedence.

### A session main drops

- Exit removes `activePtyIds`, drops local activity and updates indicators/status immediately. Signature-based
  cleanup only drops previous→current PTY removals, including hidden rows; unrelated transcript/merged members
  retain state. Drop clears local-ipc subagent provenance, then PTY state/sequence, and repaints surviving
  sources; attach transport exits preserve agent evidence.

- Every spawn has a monotonic generation carried in open replies and process exits. Older exits never
  drop/close/banner a newer PTY; pending opens buffer exits until their reply chooses the applicable
  generation. Fast-failing current launches still show exits. Remote rows retain remote ownership; late busy
  after an exit is not independently covered.
  Exit-generation filtering stays in the renderer: main cannot know which exit the renderer has already
  seen when an event is delivered.

### Restored sessions without a CLI

- Restored interactive resumes are watched through `expected` → `waiting` → `no-cli` → `restarting`. IDE
  bridge `listening` arms `CLI_LIVENESS_NO_CLI_MS`; other MCP states or exit drop tracking, except during
  restarting only connected cancels it. Codex, attaches and emulation-off paths never arm listening. Fresh
  launches/background restores are not watched.
  `runRestore` arms immediately before the interactive `openSession` and settles afterward. The signal is
  the IDE bridge WebSocket connection → `mcp-status` → `setSessionMcpState`; a living PTY alone does not
  prove that the CLI connected.

- `no-cli-restart-spent` must reply `{ok:true, spent:false}` to allow a renderer attempt. A renderer attempt
  consumes its per-id budget before running, regardless of outcome. Restart occurs after an offline→online
  opportunity, next online event, or `CLI_LIVENESS_RESTART_TIMEOUT_MS`; navigator online events avoid polling
  but link-up without internet can remain online.

- Renderer restart requires the same eligible open local non-attach PTY and a projected closed head,
  busy=false, no attention. It requests main Stop, waits for exit via `CLI_RESTART_EXIT_WAIT_MS`, then checks
  entry/id/head/member identity. Reopen uses ordinary `openSession` with automatic/fromRestore, no forced live
  or continuation fields; `guardResume` retains its existing failed-query-as-not-live behavior.

- Main rejects spent, pending composer input, busy/waiting descriptor, connected bridge, external/unknown
  liveness, changed session or concurrent input. It holds `tryAcquireTabInput` across the checked
  external-owner scan, rechecks every refusal after await, and consumes its own budget immediately before
  Stop. A missing descriptor alone is allowed; a process appearing after the scan relies on the reopen guard.
  The restart scan must call `liveElsewhereChecked(id, () => false, ptyPids)`: the normal
  `session-live-elsewhere` API and checked helper short-circuit to null / `{known:true, live:null}` when
  `hasPty(id)` is true. Passing `hasPty = () => false` forces the scan while excluding this PTY's own
  process tree through `ptyPids`; unknown external ownership refuses the restart.

- `trackPtyWrites` wraps each PTY object's write, advancing `inputSeq`/`lastPtyInputAt` for
  keyboard/paste/drop, triggers, background handoff, detach and typed fallback. Changed sequence rejects even
  submitted/cleared composer input; `NO_CLI_RESTART_QUIET_MS` checks the newer composer/PTY timestamp before
  and after the scan.

- `noCliIcon` replaces a local PTY row's winning slot with stale/dash and `No CLI connected`; `.running` keeps
  it green. Lifecycle explains one pending restart or manual stop/reopen once spent. Tracker changes repaint,
  and lifecycle participates in skip keys. Re-key before connection is not followed; quitting between
  stop/reopen can lose the saved entry.

- Keep `Restore:pending` until continuation retry settles. Manual cancellation, two failed final reloads or
  thrown retry produce persistent `Restore:batch` recovery for held unopened members, without losing saved
  entries. Indexing completing during restore still triggers final reconciliation; no held continuation clears
  pending, including after final reload.

### Live read-only message views

- One live controller follows the current top-level message view. Matching verified transcript events and
  projects-changed trigger refresh, ignoring child/unrelated writes. `requestLiveJsonlRefresh` uses its fixed
  1000 ms coalescer with no overlapping reads or periodic liveness/transcript polling; each refresh queries
  `getSessionLiveElsewhere` first.

- An ended run drains a bounded final snapshot then parks its cursor; later notification can rearm. Errors
  preserve rendering and await notification. View changes/grid dismissal drain nested watches and invalidate
  pending replies; window disposal releases the follower. Old-view stops cannot close new tokens.

- `read-session-jsonl` supports follow/next/stop while ordinary responses remain unchanged. One token/cursor
  has no dedicated watcher or retained handle. Open reads full history once; incremental `readRange` uses
  `READ_LIMIT`, `CHUNK_BYTES`, `REPLY_LIMIT` and `LINE_LIMIT`, including sample probes and event-loop yields.
  Partial UTF-8/JSON stays byte-buffered; API metadata payload is skipped.

- Oversized incremental visible records are omitted with a reopen notice. Identity, shrink and bounded
  head/middle/boundary samples detect rewrites and reset history; this is not exhaustive integrity
  verification. Final reads pin file size and accept valid JSON without newline; known backlog reuses the
  coalescer, quiet live files are not stat-polled. Cancellation stops at the next yield.

- Rearm uses the parked opaque `checkpoint`, validates identity/size/offset/samples before reading tail, and
  clears final-size boundary. Expired/changed checkpoints reopen full history, including over-LINE_LIMIT
  records; resets clear omission count/notice. Renderer clears consumed checkpoint, keeps no prefix-comparison
  history, and dismissal releases the sole parked cursor.

- Incremental rendering keeps old DOM/expanded blocks/watches; tool-id indexing appends results to existing
  rows. Only history reset/view change replaces/drains. Re-merge trailing provisional local commands across
  batches in both main/child containers; non-local entries break groups. Preserve above-bottom scroll and
  message-search DOM; capture written watermark before reads.

### Sidebar refresh and accepted projections

- After accepted payload/reconciliation/poll, `loadProjects` may skip unchanged build/morphdom/rebinding.
  Explicit refresh or resort renders. Cache/notices/diagnostics/timer pruning continue; counters record
  renders/skips, and `sidebar.refresh` emits only with tracing enabled. jsdom timing does not establish app
  performance.
  Counters last for the renderer lifetime; differences between samples give an interval skip rate even
  when tracing was enabled later.

- Resolve the observer target before app script loading. Compare detached input JSON before preserved-order
  sorting/overlays and all-project metadata separately; retain no mutable key references and detect
  in-place/new fields. Store a skip key only after complete successful rendering.

- Skip keys cover filters/search/archive/sort/limits, selection, active/pending/open ids and closed flags,
  host labels, archive/group locks, expansion/hidden settings, projected activity/readiness/written/liveness,
  task/agent counts, background/descriptor/lifecycle labels, detach and older-archive eligibility. Add every
  new row input or invalidate DOM; raw hint clocks/watermarks need not serialize unless their projection
  changes.

- Storage keys are limited to `expandedSubagents`, `expandedSubagentRest`, `orphanExpanded:*` plus
  `getExpandedSlugs`. DOM MutationObserver invalidates conservatively. The `Math.floor(now / 30000)` bucket,
  local day and per-row age membership prevent frozen time filters; render-time seeding/pruning and
  independent decay/TTL remain active.

- The label ticker updates descriptor ages and host confirmation/retry/capability titles without rebuilding or
  overwriting background labels; equality checks avoid dirtying DOM. It uses exact post-morphdom
  `renderProjects.lastProjects`, including narrowed/archived input, even after later rebinding/grid failure;
  skip key stays invalid then. Never recompute host counts from default cache.

- `folderId(projectPath, remoteAlias)` preserves local ids and encodes remote alias/path; headers use `ph-`.
  Group/list/morphdom, archive locks, event/ticker lookup, nested worktrees and ordering share it.
  `projectStateKey` keeps local paths but separates remote ordering/expansion. Local persisted state survives;
  remote state does not adopt old path-only values; schedule alias/path/slug identity remains.

- Grid `data-project-key` uses `projectStateKey` for full/incremental layout, while `data-project-path`
  remains original. Sidebar/headings/card labels share `projectDisplayLabel`: remote host label (alias
  fallback) plus short path, local short path only. Same-path hosts remain separate.

- One row/job selector serves sidebar/grid/Agents/transcript paths: marker → exact attach → current-head
  identity → unique head. Conflicts/ambiguity yield unavailable; keep evidence separate by job id until
  selection, with independent OSC/transcript/agents and PTY observed-end/blocked-waiting gates even when
  attached.

- Dedup preserves representative object/runtime-store identity, captures self-alias inputs before clearing,
  deletes omitted backend/known handoff fields, and preserves explicit null/false/empty arrays. Rebuild the
  member index from accepted lists; hidden members retain their own status-refresh rules.

- Request and committed generations differ: N may publish until a newer commit, regardless of newer
  starts/failures. Stage projects/settings/terminal/poll before synchronous commit; obsolete replies cannot
  dedup/mutate/paint/diagnose. Older admissible commits paint with empty status; only initially empty sidebars
  show Loading. Newest failure retains accepted lists.

- Callers transitively follow newest settlement while older operations remain independently admissible. Resort
  intent follows waiting callers; restore planner coalesces per accepted generation, never failed generation.
  Detected/forked selection checks current active intent and accepted owner row; consumers preserve successful
  writes if subsequent reload fails.

### The two lifecycle verbs: detach and stop

#### Lifecycle decisions (2026-09-11)

Decided (issue #246 lifecycle discussion, 2026-09-11; author not recorded here): a row is active because the process is alive, not because a tab is open — do not revert; pinned by `test/session-state.test.js` ("liveness/attached are tracked as two separate facts (2026-09-11 lifecycle decision)").

- Process liveness and attached view are independent. Plain local PTYs offer Stop, not Detach.
  Background/remote attach tabs offer neutral Detach; remote Stop uses
  `remote-stop-session({alias,sessionId})` on the host, while local attach cleanup uses the existing
  `stop-session`/killPty detach route. Ordinary close-terminal view detach marks rendererAttached=false
  without killing.

- Sidebar/card/header Stop resolves the owning conversation via member index, merged cached row, containing
  row, then standalone tab/session fallback. `planSessionStop` uses each open tab's own route defensively;
  merged rows do not cross host/folder/project. Confirmed-dead remote members are excluded unless view-active;
  null `remoteHostAt` stays possibly live. Labels use host display names, IPC keeps aliases.

- Stop alone sets `jobStop:true`, with validated 8-hex job ids and `checkBgAgentVerb('stop',jobId)` before
  confirmation. One danger question lists process count, parts/locations, exclusions and
  resumable-conversation consequence. External/unreadable/invalid job ownership is explained, never treated as
  nothing running; no targets yields a notice, Cancel sends no stops.

- Attached Stop sets `jobEnding=stop` before the daemon verb, then closes the client and refreshes roster.
  Pending exits retain original code/signal/intent; failed verb restores intent and writes a correction banner
  if needed, leaving the tab open. Job success plus client failure retains the mark for tab-only retry. Known
  job:null detaches only, with no job verb/ending mark and Detached wording.
  A corrected exit banner explicitly says "correction: previous exit status superseded" so the earlier
  provisional Stopped banner cannot be mistaken for the final result.

- Remote Stop clears `detachRequested` before host IPC so an arriving exit reads Stopped; host failure
  restores it, while accepted session-not-found keeps it cleared.

- Detach targets open background/remote attach tabs and ignores local PTY parts. It asks no question, sets
  detach intent, and uses stopSession. Any targeted `jobVerbPending` refuses before IPC; the verb guard
  releases in finally on success/failure. Separate row/card/header eject controls retain accessible names and
  introduce no shortcut.

- Successful Detach offers Undo through the notice kind's timeout, capturing session/job/actual `attachCwd`
  (project-path fallback). Local Undo reattaches with captured options; remote Undo uses ordinary open only
  while remoteAttachable, otherwise names the host. Failed detach offers Retry, not Undo; merged Undo covers
  successful attach tabs only.

- Set `detachComplete` before IPC; exit closes the entry and resolves `completeDetach`. Early Undo waits using
  `detachExitTimeoutMs`, then refuses if still detaching; it cannot reopen the exiting client.

- Execute all targets, collecting failures, and clear view/liveness only after success. Retry replans only
  failed targets against current state and reconfirms. Local not-running and remote session-not-found count as
  done. Cancel retains the existing error; Stop and Detach retain separate notice identities.

#### Folder Stop all

Decided (JB, 2026-10-30): refuse background-job conversations by default in Stop all, allowing explicit force — do not revert; pinned by `test/dom-project-stop-all-843.test.js` ("default stops non-job conversations ..." and "force explicitly stops the background job and every part of its conversation").

- Folder Stop all uses full cached host-scoped conversations including nested worktrees/archived rows,
  independently of filters; a worktree action scopes its own folder, excluding subagents. Share the row
  planner/validator/executor. Hosted planned jobs classify background before validation; default skips their
  entire conversation, with explicit include-background choice and Cancel initially focused. Force never
  bypasses ownership/preflight refusals.
  The question names candidate conversations/locations, marks mid-turn work, and lists refusal reasons.
  "Stop the others only" is selected initially; with no background jobs, use one `appConfirm` instead.

- Only folder Stop all omits idle parts with unknown daemon state and no observed live process, reports
  unchecked count/reasons when nothing remains, and retains unknown attached/external-process refusals. Ended
  attached jobs detach only; refusal wording is not background-job proof.

- Folder failures do not stop the batch; one persistent Stop all failure lists failed targets and offers fresh
  failed-only retry/confirmation. Keep job-stopped/tab-retry state; preselect include-background if a failed
  job still needs Stop. Share one unreachable-host map per batch, fresh on retry. Choosing others with
  all-background candidates reports kept count. Never archive or delete transcripts here.

### Archive, Delete and persistent failures

#### Archive/delete are stop-then-archive/delete

This legacy pointer names the Archive/Delete contract. Archive stops confirmed live targets before
persisting; **Delete never stops them** and refuses live parts before confirmation. The historical
pointer wording must not be read as authorization to add stop-then-delete.

- Stop/Detach/Delete/Archive failures use persistent keyed operation+host+session notices (folder uses project
  path), role=alert, Dismiss, affected location, backend reason and recovery. No expiry or focus steal;
  replacement/hover loss cannot remove them. Success clears only its own key;
  rejected/unavailable/unacknowledged IPC is failure. Archive mutates rows only after successful persistence.
  Call `showSessionActionFailure` in `public/app-notices.js` for these persistent operation failures.
  The same notice brick gives info notices 15 s and Undo notices 10 s; these are not error-expiry timers.

- External-process Delete refusal directs the own terminal/project; a local-window refusal names row Stop.
  Reuse an existing recovery without duplication. Live background refusals use cached job proof and name row
  Stop only if the job is actually targetable, otherwise Agents. Remote Delete has no button/menu/stop attempt
  and main retains REMOTE_READ_ONLY.

- Successful Delete removes confirmed pending/open entries before reload so deleted rows cannot reappear. Stop
  failure preserves local state. Archive failure after successful Stop explicitly says stopped but not
  archived. Folder persistence partial success keeps successful rows and the folder; partial folder/schedule
  notices name recovery and project path once.

- Archive all older sessions counts actual conversation rows in slug groups, not subagents, and captures
  unarchived rows. Keep active/head/member open tabs (even closed entries), PTYs, live-elsewhere/remote-alive,
  pinned, pending and dormant rows. Filters showing all items have no older action; synchronous absence of
  candidates disables it, without renderer liveness/job queries.

- Older confirmation counts eligible rows and lists eligible/kept/refused names/reasons with ten-item caps and
  +N more. Click preflight and post-confirmation/per-row rechecks prevent stopping newly open/running rows;
  newly eligible rows need confirmation. Preparation publishes no errors; no eligible rows yields one notice
  without a question. Confirmed batches report kept reasons and offer Undo for successes.

- Archive row/group/older actions capture ids before awaits and keep busy locks through confirmation, stopping
  and persistence/rebuilds. Older actions also lock their toggle and nested groups. Locks are action-owned
  captured ids, never transferred on re-key; acquire unheld ids and release only those still owned, once.

- Folder Stop refusal immediately releases and forgets that row id, enabling retry; successful Stop locks
  remain through all remaining stops and each persistence settlement, including failed writes. Any Stop
  refusal prevents all persistence; final cleanup releases only still-held ids, never another action's
  reacquired lock. Group lock spans persistence.
  Folder Archive refuses while any captured row in its folder/worktree scope is still archiving
  (`refuseWhileBusy`); check before planning and again after the dialog.

#### stopBeforeArchive

- Row/group/folder Archive plans every part before asking and re-plans after confirmation. New targets require
  another question; executor refuses unconfirmed newly-live parts. Live/unknown local background jobs refuse
  before effects and are rechecked per row. No targets permits immediate ordinary Archive; older preparation
  checks rows individually, while folder/ordinary-group preflight is all-or-nothing.

- `stopBeforeArchive` uses member-specific remote descriptor flags with adapter alive/dead precedence and
  legacy flag fallback. Stop active remote parts on host and local PTY/open tabs locally; absent parts need no
  stop. Remote session-not-found/local not-running are done. Row/group runtime failures skip that row and
  continue others; folder Stop refusal prevents all row archives.

- Unsynced remote hosts (`remoteHostAt:null`) require a fresh stop lookup unless adapter-confirmed dead. The
  handler uses `REMOTE_STOP_SYNC_TIMEOUT_MS`, waits for an in-flight attempt and forces a per-host attempt
  after global/backoff skips, comparing attempt counts rather than stale errors. A completed absent list means
  session-not-found; stopped/unknown configured hosts do too.

- Only transport unreachability (timeout, SSH 255, spawn/-1 transport failure, or no completed attempt in
  bound) permits reversible Archive without Stop. Truncated inventory, other exit codes,
  syncMirror/local/index errors and host Stop refusal block it. Unknown/stopped route absence permits silent
  archive.

- An unreachable host is asked once per row/action via the shared unreachable map. Archive succeeds with
  `notStopped` and persistent `Archive:<alias>:not-stopped` alert: Archived, but not stopped, member reasons
  and Unarchive recovery. Repeated batches merge members; successful retry/Unarchive removes only that member,
  and empty group disappears. Busy buttons say Checking the host before archiving and ignore a second click.

- Row/group Undo captures only successful newly archived rows, calls `persistSessionArchive(session,0)` and
  never reopens processes. A later archive removes that row from earlier Undo while retaining other members.
  `didStop` (including partial failures) alone adds stay-stopped wording; absence, unreachable host and detach
  are not Stop. `archive-sessions:` notices stay outside project reload reconciliation.

- Folder options list five stop targets then +N more and name host/location. Idle options are configuration
  without Undo; no options permits immediate Archive with Undo. After actual Stop, folder Undo names
  worktrees/disabled schedules, preserves stopped processes and runs the timestamped folder reverse before
  restoring exactly this action's session flags.

- Delete never calls stopBeforeArchive. Renderer refuses any live PTY/open tab/alive snapshot across
  representative/members before preview or confirmation, with per-part recovery. Preview and action apply full
  background/live-elsewhere/unknown guards; remote deletion remains read-only. Confirmation promises no Stop;
  Dismiss restores opener focus.

- Delete preview sends exact merged ids back through preload; action snapshots membership, checks preview and
  rechecks after async liveness, then resolves/removes without another await. Unresolved members refuse all.
  Remove member subagent directories/transcripts before representative, clear indexes for fully removed parts
  even on failure, and report removed/remaining with retry. Only success clears confirmed renderer state;
  dialog counts transcripts separately.

- Archive persistence follows the current shared conversation id after a proven continuation while Stop used
  the old id; archive/unarchive resolves all conversation parts, and Undo uses captured session objects.
  Older-row Archive rechecks and keeps a conversation opened/re-keyed during confirmation, sending neither old
  nor new id to Stop/Archive.

### Remote stop and intentional-stop evidence

- Legacy remote Stop reuses remote-attach pid/argv guard and SSH transport. Parse tmux target and discover
  socket from process environ; use kill-pane for pane suffix, kill-window otherwise, NEVER kill-session.
  Confirm tmux death with /proc poll; surviving/failed targets fall back to TERM, `TERM_WAIT_TICKS` ×
  `TERM_WAIT_STEP_S`, then KILL. Result method is tmux-pane/tmux-window/pid-term/pid-kill (or unknown marker
  fallback).

- Legacy pid-reuse protection is only the shared cmdline claude check, not identity-bound tree proof; argv can
  falsely match and KILL success is not independently observed. The post-tmux death poll can detect a
  surviving target, but cannot undo collateral effects of a misclassified tmux target.

- Successful remote Stop drops the cached descriptor, directly calls `notifyRendererProjectsChanged`, requests
  a forced asynchronous host refresh and closes a still-running local remote-attach PTY. Completed absence
  counts as done without closing that attach. An incomplete first poll is not invariably blocking:
  transport-unreachable results permit Archive without Stop and its persistent warning; non-transport failures
  refuse and retain the row/attach.

- `stopPtyWithEvidence(session,sessionId,{platform,generation,deadline})` returns/publishes the same
  `pty.stopEvidence` promise for a pending generation. Default deadline is the function's `Date.now()+5000`;
  pin PTY/PID/generation, reject attach/handoff/foreign host and prior legacy kill. Replacement prevents
  positive proof; callers must also verify active-map incarnation, even after row cleanup. Legacy synchronous
  kill/Stop/Detach and natural statusTreeExit contracts stay intact.

- Assignment timeout or identity change before close clears cached attempt and permits retry without early job
  release. Release begins after kill/helper ownership or suppressed natural exit; the latter restores assigned
  natural statusTreeExit observation and releases once. Unassigned exits release directly. Windows waits for
  assignment, closes ConPTY then observes retained-job empty membership; unknown is ended=false, never
  exitDrain/kill success. Linux/macOS reject UNSUPPORTED before mutation.

- Evidence expiry queues serialized release without disabling other jobs; request limits bound cleanup, and
  positive proof requires observation plus release ACK. Headless schedules expose named blockers, not safe
  stop handles. Native whole-tree death remains a Windows CI gate.

- Strict remote Stop is opt-in and requires matching alias/session UUID/PID/decimal procStart/boot UUID plus
  declared SSH route. Python3/Linux pidfd/procfs and exact --session-id/--resume argv evidence are mandatory;
  missing capabilities/auto-assigned ids without argv refuse. Never fall back to numeric PID or tmux
  signalling in strict mode.

- Strict reads subtract `SSH_CONNECT_ALLOWANCE_MS` from remaining local deadline and start remote monotonic
  budget; no host wall-clock alignment is needed. Refuse before SSH without remote budget and reject late
  replies. Each TERM/KILL opens pidfd before identity checks and signals that fd; independent same-boot
  observation plus exact identity marker proves process death, not signal ACK/exit zero/reused PID/unreachable
  host.

- Strict Stop caps at `DEFAULT_STOP_TIMEOUT_MS`, uses `TERM_WAIT_TICKS` observations and returns
  `scope:process` only. Its code reserves 7000 ms for KILL when more than 12000 ms remains; shorter budgets
  give no escalation guarantee. Injected now/schedule/cancel bound and cancel read/poll timers. Exhausted
  evidence stays unknown; whole-conversation/descendant proof is a separate obligation.

- Internal project deletion reads activeSessions without removing tabs/legacy Stop IPC, retains PTY/generation
  through exitDrain, and requires a fresh external-owner read before offering a local Stop. External/unknown
  ownership refuses. Reread stopEvidence then statusTreeExit after refused intentional proof. Background
  records, headless schedules, non-exhaustive remote ownership and unsupported runtimes remain explicit
  blockers; legacy renderer actions do not change.

### Proven continuation re-key

- All renderer identity changes (detected/fork/clear/continuation/background) enter `rekeySessionTab`. Before
  selection, move file panel, writing, metadata, PTY generation/open state, restore bookkeeping, panel shell,
  terminal buffers and grid card. Preserve hidden replay/LRU; reschedule writes under the new id and keep an
  open synchronized update on `SYNC_BUFFER_TIMEOUT`, not the next frame.

- Main has no session-detected sender; its handler is dormant coverage. Re-key tests inventory top-level
  Map/Set/WeakMap/WeakSet, array/object literals and Object.create across public scripts, requiring move chain
  or exemption. AST inventory misses later assignments/nested containers; syntactic call-chain checks do not
  prove reachability.

- `sessionExits` stays keyed to the exited process; new-id opens forget their own exit.
  `localTranscriptStates`/timers also stay source-keyed because PTY takeover already clears them. Archive
  locks stay under captured ids; activity/head carry policy remains event-specific.

- After each shell-profile await/error, compare active id with live `session.sessionId` so in-place re-key can
  finish and unrelated selection discards replies. This is an id guard, not call ordering: A→B→A can let an
  old A rejection hide the newer A label.

- Background move captures source key/object/effective id, target/job, folder and exitDrain before
  metadata/confirmation callbacks. Metadata ACK precedes publication; independent confirmation requests source
  persistence even for live target. Callback failures are contained/cleaned; sync background adapters use the
  same guards, ordinary sync transitions retain their behavior.

- After ACK refuse in order: source-replaced, source-id-changed, target-live, source-stopped,
  background-proof-changed, background-job-gone. Metadata remains committed; live target returns false so
  fork/clear/known-file detection proceeds without identity/alias/MCP/activity/PTY transfer. Reuse completed
  copies on genuine retry; deduplicate info reasons per tuple/metadataCopied, log write/callback failure as
  error without Diagnostics.

- Scan every valid continued-in target, including knownJsonlFiles. A record cannot move a tab without
  `clearOwner(target,pty.pid,{closestWriter:true}) === mine`. Only the closest descriptor writer may own it;
  nested writers cannot steal a tab, including when PTY is itself writer. A live target tab is never taken.

- Linux checks every encountered descriptor, including PTY pid, against live /proc stat field 22 procStart;
  missing/unreadable/mismatched start is pending. Older descriptors without it fail safe. Windows keeps
  win32:anchor creation-time checks. Other clearOwner callers retain policy; descriptorless ancestor CLIs
  cannot be identified.

- Continuation re-key supports native Windows and unsandboxed Linux. WSL descriptors on Windows and Linux
  sandbox namespace PIDs cannot be matched here. macOS returns cached unsupported without process-table scan
  or recheck timer; unsupported routes may leave triggers to the new id reporting session not found.

- Pending/absent ownership retries via `RECHECK_MS` while target age is below `CLEAR_OWNER_WAIT_MS`;
  unknown/other/errors never re-key. Incomplete source indexing also retries old sources, using
  scanContinuationIndex's default maxBytes budget and cached offset. Malformed EOF retries only while fresh;
  missing ancestry stays pending.

- Cache other/stale-absent/unsupported per tab+target until target mtime or descriptor (sessionId,pid)
  identity changes, not status/process-refresh notifications. One full descriptor snapshot serves
  identity/ownership, beyond roster cap. Only matching live descriptors start Windows refresh;
  older-than-descriptor table rejection becomes pending. No cache without descriptor identity.

- Proven continuation shares rekeySession with fork/clear: move activeSessions, currentSessionId resolution,
  MCP/activity and subagent scan state; send session-forked kind continuation and persist new working-set id.
  Keep conversation metadata; only clear creates a fresh-session placeholder.

### Pitfalls requiring external validation

- UNVERIFIABLE external assumption: the installed Claude CLI may make a one-shot IDE connection attempt, with
  no retry. Repository code cannot establish this external version-dependent behavior; do not infer a
  particular network failure or startup cause from a missing bridge connection.

- **UNVERIFIABLE external contract:** The descriptor producer's pane/window suffix convention is not verified
  against that external writer. Preserve the no-kill-session constraint and do not treat target death polling
  as a guarantee against collateral tmux effects.

## ports table

| Input | local-pty | local-transcript | remote-ssh |
|---|---|---|---|
| OSC busy/attention | `setActivity` / `setAttention` | none | attached OSC belongs to local-pty |
| Transcript touch | independent head-turn reads; no watch feed to this adapter | verified `onLocalTranscriptActivity` | `onRemoteActivityEvent` / `markRemoteBusy` |
| Descriptor/liveness | `snapshotForLocal` | `seedLocalTranscriptDescriptor` | `seedRemoteActivity` → `applyRemoteDescriptor` |
| Attached | reserved, unused | reserved, unused | `setRemoteAttached`, from `activePtyIds` |
| Subagent spawn/complete | mirror local IPC through `syncLocalPtyAgentsBusy` | parent without PTY, `onLocalTranscriptSubagentActivity` | attributed remote subagent watch events |

Historical pointer: "a remote row must never reach .response-ready, it has no PTY to confirm a turn actually ended".
This applies to watch/silence-decay inference, not independent verified head closure: decay never arms
readiness; a confirmed unseen head closure can still set Response ready for an unattached remote row.

## Test pointers

These are regression entry points, not a claim that they ran with this documentation edit.
Tests load shipped code through require or the renderer VM fixtures; app functions use the existing source loader.
Native Windows death, a real Electron IPC round trip, SSH and installed-CLI behavior require separate validation.

- `test/session-status-main.test.js`
- `test/dom-live-transcript-814.test.js`
- `test/dom-sidebar-unchanged-543.test.js`
- `test/dom-sidebar-host-state-915.test.js`
- `test/dom-grid-host-headings-921.test.js`
- `test/sidebar-features-819.test.js`
- `test/dom-row-action-errors.test.js`
- `test/confirm-and-stop-session.test.js`
- `test/dom-sidebar-stop-before-archive.test.js`
- `test/dom-project-archive-folder.test.js`
- `test/restore-pending-notice-666.test.js`
- `test/cli-liveness-776.test.js`
- `test/restore-no-cli-776.test.js`
- `test/restart-no-cli-776.test.js`
- `test/no-cli-restart-main-776.test.js`
- `test/dom-no-cli-776.test.js`
- `test/sidebar-informational-idle.test.js`
- `test/green-dot-pty-here-714.test.js`
- `test/dom-grid-shared-activity-629.test.js`
- `test/dom-project-stop-all-843.test.js`
- `test/conversation-controls-917.test.js`
- `test/remote-stop-cold-cache.test.js`
- `test/dom-remote-merged-archive.test.js`
- `test/remote-session-adapter.test.js`
- `test/remote-row-ownership.test.js`
- `test/local-pty-adapter.test.js`
- `test/session-written-activity.test.js`
- `test/written-output-validation.test.js`
- `test/dropped-session-state.test.js`
- `test/local-transcript-activity.test.js`
- `test/main-local-transcript-wiring.test.js`
- `test/local-transcript-adapter.test.js`
- `test/session-state.test.js`
- `test/dom-busy-spinner-pause.test.js`
- `test/dom-sidebar-icon-slot.test.js`
- `test/session-icon-slot-css-boundary.test.js`
- `test/sidebar-busy-agents-tint.test.js`
- `test/session-state-boundary.test.js`
- `test/main-ctx-db-wiring.test.js`
- `test/session-rekey-renderer.test.js`
- `test/dom-archive-busy-rekey.test.js`
- `test/scheduled-run-liveness-814.test.js`
- `test/dom-sidebar-local-status.test.js`
- `test/dom-sidebar-remote-session.test.js`
- `test/dom-sidebar-remote-freshness.test.js`
- `test/dom-sidebar-remote-activity-pip.test.js`
- `test/head-turn-spinner.test.js`
- `test/open-session-terminal.test.js`
- `test/open-session-once.test.js`
