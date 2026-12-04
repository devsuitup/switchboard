---
covers:
  - "public/header-controls.js"
  - "public/terminal-manager.js"
  - "public/terminal-replay-queries.js"
  - "src/main/app/clipboard-ipc.js"
  - "src/main/app/ipc-activity.js"
  - "src/main/app/main-hang-watchdog.js"
  - "src/main/app/workers/main-hang-watchdog-worker.js"
  - "src/main/app/power-log.js"
  - "src/main/terminals/output-buffer.js"
  - "src/main/terminals/pty-size.js"
  - "src/main/terminals/terminal-resize.js"
---

# Terminal screen refresh

What keeps a terminal's screen and PTY size correct: the **Refresh screen**
control, refits on return, the PTY resize nudge, hidden-replay filtering, the
WebGL warm list, pending-output budgets, and the main-process stall watchdog.

**Refresh screen** is the first control of `#terminal-header-session` (before
Send to background and Stop; `HEADER_CONTROLS` in `public/header-controls.js`)
and an entry in the sidebar session context menu. Both apply to open local and
remote terminals and never start a process. The header button is disabled with
`aria-disabled` and an explanatory tooltip when the selected process is not
running. The sidebar entry is disabled when no terminal is open or its entry is
closed (`rowOpenId`). A hidden open terminal is revealed for refresh
(`requestTerminalRefresh` calls `showSession`).

## Key files

- `public/terminal-manager.js`: flush cadence and fallback, visible/hidden buffers and trims, `requestTerminalRefresh` / `scheduleTerminalFit`, grid refits, the WebGL warm list, the live late-reply filter.
- `public/terminal-replay-queries.js`: the shared query matcher (`removeCursorPositionQueries`) for hidden replay and main's reattach buffer (`src/main/terminals/output-buffer.js`).
- `src/main/terminals/terminal-resize.js`: `createTerminalResizeHandler`, the `terminal-resize` IPC, the refresh nudge and its restoration; `pty-size.js`: the size upper bounds.
- `src/main/app/power-log.js`: `createPowerLog`, the `[power]` lines, the `terminal-backlog-request` on resume/unlock, validation of the renderer's `terminal-backlog`.
- `src/main/app/main-hang-watchdog.js` (+ `workers/main-hang-watchdog-worker.js`, `ipc-activity.js`, `clipboard-ipc.js`): the stall watchdog and its activity recording.
- `public/header-controls.js`: the Refresh button's place in `#terminal-header-session`.

Tests are listed under "Verification" at the end.

## Pending output and standby (#1037)

- Flush: `MIN_FLUSH_INTERVAL_MS` (33 ms) cadence. Each requested animation
  frame also arms a `FLUSH_FALLBACK_MS` (1000 ms) timer; the first callback to
  run flushes and cancels the other. Further ordinary chunks keep that
  deadline. A cadence delay adds at most 33 ms before the frame and fallback
  are armed. The fallback helps only while rAF is paused and timers still run
  (occluded or minimized window); it does nothing during a true Windows S0
  freeze. Rekey reschedules, and hidden-buffer migration and destruction
  cancel, both callbacks. Entering a sync block cancels any pending cadence or
  fallback timer and frame; sync updates keep their own 500 ms
  `SYNC_BUFFER_TIMEOUT`.
- Budgets: visible single-view, grid and panel-terminal queues have a 4 MiB
  UTF-16 payload budget (`VISIBLE_BUFFER_MAX_BYTES`, two bytes per code unit),
  beside the hidden accumulator's `HIDDEN_BUFFER_MAX_LEN` (2 Mi code units).
  A running character count avoids re-walking the chunk array; more than
  `VISIBLE_BUFFER_MAX_CHUNKS` (4096) chunks coalesce even below the payload
  cap. Both visible and hidden buffers trim to about half their cap on
  overflow, so about 1 Mi code units remain before another payload trim and
  the retained buffer is not re-joined and rescanned on every chunk at the cap.
  A redraw marker arriving in a later chunk below the cap stays appended to
  the retained tail without another trim, and any pending reset still applies.
  Single incoming IPC chunks and transient joins are outside the budget.
- `trimHiddenBuffer` picks the last safe full-redraw marker that fits the
  target, or an ANSI/surrogate-safe tail plus a terminal reset when none fits.
  Reset and trim state survive migration into the hidden accumulator.
- Trimmed output ends any stale synchronized update, then starts a fresh one
  around the retained tail. A completed update carries its end marker; an open
  update retains the original sync depth and safety timeout, so further chunks
  and the eventual end use the existing sync scheduling path.
- DEC mode state: each entry tracks the modes of the live stream and the modes
  in data actually handed to xterm (`recordTerminalPrivateModes`). On either
  replay path, any cut (a redraw-marker cut without reset included) prepends
  `terminalModeDifference`: `h` for modes enabled live but not written, `l` for
  the reverse, before the retained tail. A terminal reset empties the written
  state first. Written state is updated by scanning each actual write,
  independently of received chunks. Allowlist: 2004 (bracketed paste), 1004
  (focus reporting), 1000/1002/1003/1006 (mouse), 1 (application cursor keys),
  1049/47 (alternate screen). Multi-parameter set/reset is tracked per entry,
  with up to 128 code units of pending sequence carried across chunks;
  application RIS (`ESC c`) and DECSTR (`ESC[!p`) clear tracked modes in the
  same ordered scan, split sequences included. Rekeying keeps the entry and its
  mode state. This is a narrow matcher, not a VT parser: sequences inside
  OSC/DCS payloads are not distinguished. Trimming can discard unseen
  scrollback and, without a self-contained redraw, cannot reconstruct
  arbitrary lost cursor or attribute state.
- Backlog report: there is no polling timer. Main sends
  `terminal-backlog-request` on powerMonitor `resume` and `unlock-screen`; the
  renderer also reports once when `visibilitychange` returns to visible after
  more than 60 s hidden. The `terminal-backlog` summary (`reportTerminalBacklog`)
  carries pending chunk/character counts for at most 20 sessions (eight-character
  ids; live and hidden queues combined) and the omitted count, and no terminal
  text. `gapMs` is the observed hidden duration for a visibility return and zero
  for a main request; it is not a measured S0 freeze. Main keeps the
  sender/main-frame checks and payload validation, and logs each summary as one
  `[power]` line with an ISO timestamp, beside suspend/resume, lock/unlock,
  AC/battery and window responsive/unresponsive events. No background
  throttling or power policy is changed; the unsaved quit guard keeps its
  listener.
- `backgroundThrottling` stays at its default (`true`). Disabling it (per
  Electron's `electron.d.ts`) keeps animations and timers running in the
  background, also affects the Page Visibility API, and makes the whole window
  draw and swap frames. It cannot help during a true S0 freeze, the 1000 ms
  fallback already covers a paused rAF, and several renderer paths depend on
  `document.hidden` (the hidden-duration report, the refit on return, the
  busy-spinner pause, marking visible output as seen). Revisit only if a wake
  measurement shows a throttled backlog the fallback does not drain.
- The session-index writer's heartbeat does not count a paused event loop as a
  stalled worker; see [session-index-writer.md](session-index-writer.md).
- Live S0 standby, GPU behaviour and the size of the main-to-renderer IPC queue
  need a separately authorized live reproduction; the budgets bound retained
  work at wake, they do not prove the standby cause.

## Main-process stall watchdog (#1351)

The activity trace and `[power]` lines need main to run, so a frozen main
leaves no trace of why. `main-hang-watchdog.js` adds a watcher on another
thread. User-facing format: `docs/activity-trace.md`, "Main-process stalls".

- **Shared state.** One `SharedArrayBuffer` (432 bytes = 32 header bytes + two
  200-byte name slots, `BUFFER_BYTES`): a heartbeat counter and main's wall
  time at the last beat; the current activity path and the last finished one,
  as UTF-8 truncated to `NAME_BYTES` (200), guarded by a seqlock (odd sequence
  while main writes; `readHeartbeat` retries 4 times, then reports
  `(changing)`); the wall time the last activity ended.
- **Main side.** A 250 ms unref'd interval (`DEFAULT_BEAT_MS`) bumps the
  counter. The recorder keeps an activity stack: `enter`/`exit`/`run` write the
  joined path (`ipc clipboard-write-text > clipboard.writeText`). When the stack
  empties, the most recent path entered becomes `last`.
- **IPC.** `instrumentIpcMain` runs at the top of `main.js`, before electron-log
  is required, so its `__ELECTRON_LOG__` handler and listener are covered. It
  replaces two things on the `ipcMain` instance:
  - `handle` and `handleOnce` wrap the handler. Electron calls invoke handlers
    from its private `_invokeHandlers` map, which exposes no function identity;
    `handleOnce` calling `handle` passes through unwrapped (the `registering`
    guard), so an activity is never nested in itself.
  - `emit` runs the dispatch inside `ipc <channel>`. Electron 41 delivers every
    `send`/`sendSync` message by calling `emit(channel, event, ...args)` on the
    frame, the webContents and `ipcMain`. Listeners are never wrapped, so
    `listeners`, `rawListeners`, `listenerCount(channel, fn)`, `removeListener`
    and the `newListener`/`removeListener` events see the original functions.
    `newListener`, `removeListener`, `error` and non-string events are emitted
    without an activity. Listeners on `webContents.ipc` or a frame's `ipc` are
    not covered; the app registers none.
  The activity covers only the synchronous part: an async handler's continuation
  after its first `await` runs with no activity, and `last` is then the only
  hint.
- **Worker.** Every 500 ms (`DEFAULT_CHECK_MS`) it compares the counter.
  Unchanged for more than 2 s (`DEFAULT_THRESHOLD_MS`): one `stall-start` line,
  `stall-ongoing` at 10, 20, 40 s… of stall (`FIRST_ONGOING_MS`, doubling),
  `stall-end` with the duration when the counter moves. If its own check came
  more than 2.5 s late (`checkMs + thresholdMs`), the whole process was frozen:
  it writes `watchdog-paused`, resets its baseline and reports no main stall for
  that gap, so sleep and resume never read as a main stall. The pause check runs
  before the counter comparison: a stall open when the pause begins ends at the
  last check before it (`stall-end … endedBy=watchdog-paused`), and a stall that
  resumes after it is dated from the pause. Only the worker writes stall lines:
  `appendFileSync` to `main-hang.log`, rotated to `main-hang.old.log` past
  1 MiB (`DEFAULT_LOG_MAX_BYTES`); a failed write is dropped. Main never copies
  them into `main.log`, since electron-log writes synchronously there by
  default.
- **Path.** `main-hang.log` sits in the directory of the file electron-log
  actually writes. Right after electron-log is configured, `trackLogFile` wraps
  `log.transports.file.resolvePathFn`, the function electron-log calls on every
  write, records the returned path (one comparison per log line) and reports a
  change. Do not use `app.getPath('logs')` (Electron creates that directory
  synchronously and can throw, and electron-log's own path can differ from it)
  or `getFile()` (for an uncached path it runs a write test). If nothing has been
  logged by `app.whenReady`, the worker starts without a path, keeps its last 32
  lines (`pendingMax`), and main posts the path (`{ logFile }`, `setLogFile`)
  when the first write resolves it; the lines are then written.
- **Lifecycle.** Started first thing in `app.whenReady`. `startMainHangWatchdog`
  checks the opt-out and `SharedArrayBuffer` first, then resolves the path
  inside its own guard: a resolver that throws leaves the watchdog off and
  `whenReady` continues. Worker listener setup is guarded the same way. Stopped
  with the non-database resources at quit (`stop()` clears the heartbeat and
  terminates the worker without awaiting it). The worker is unref'd so it never
  holds the process open: main attaches only `error` and `exit` listeners, then
  calls `unref()`; a `message` listener would re-ref the worker's port, so there
  is none. `SWITCHBOARD_MAIN_HANG_WATCHDOG=0`, a missing `SharedArrayBuffer` or a
  `Worker` constructor that throws leaves a stopped no-op. A worker `error`, or
  an `exit` not caused by `stop()`, stops the heartbeat. These failures append
  one `watchdog-unavailable`, `watchdog-error` or `watchdog-exited` line to
  `main-hang.log` with `fs.promises.appendFile`, so main never blocks on that
  write.
- **Idle cost.** Four timer wakeups per second on main, two on the worker; two
  short buffer writes per IPC call. Nothing is written while main runs.
- **No stack capture.** Do not add `inspector.Session.connectToMainThread()`
  from the worker: inspector messages reach main through a V8 interrupt, which
  only runs while main executes JavaScript, so a synchronous native call (the
  clipboard, the leading suspect) yields nothing, and a `Debugger.pause` left
  unanswered by a dying worker would itself freeze main.
- **No renderer stack on `unresponsive`.** Electron's
  `webContents.mainFrame.collectJavaScriptCallStack()` returns nothing unless the
  `DocumentPolicyIncludeJSCallStacksInCrashReports` feature is on and the page is
  served with `Document-Policy: include-js-call-stacks-in-crash-reports`, which a
  `loadFile` page cannot receive; it never settles when no JavaScript runs.
  `power-log.js` does not use it.

Tests: `test/main-hang-watchdog.test.js` (recorder; a read taken inside the
write's sequence window, through the `wallNow` hook, must report `(changing)`;
detector with an injected clock, including a pause during a stall; rotation;
start/stop and failure notices with a fake `Worker`; the real worker entry with
a 150 ms threshold; and the production starter with a real worker in a child
Node process, `test/fixtures/main-hang-watchdog-lifecycle.cjs`, which must exit
on its own, idle or after `stop()`), `test/ipc-activity.test.js` (listener
identity and the emitter events included), `test/clipboard-ipc.test.js`. The
asar worker path and the real Win32 clipboard are not exercised by tests.

## Solo and shared tmux attachments

- The attach probe decides initial sizing. A solo attachment has no other
  client and a valid local size. `remoteResizeAllowed` carries that decision
  through the main session registry and the open, reattach and remote-launch IPC
  results; `syncPtySizeAfterOpen` stores it on the entry before selection.
  Missing capability information fails closed (only `=== true` allows).
- Shared becoming solo (#452): the adapter calls its handle's `onResizeAllowed`
  subscriber after applying the solo options. Main updates the live session's
  `remoteResizeAllowed` and sends `remote-resize-allowed` with the session id;
  preload exposes `onRemoteResizeAllowed`. The renderer's `allowRemoteResize`
  enables the entry and schedules the debounced fit, sending one fitted size
  even if dimensions have not changed. Its pending size sync suppresses xterm's
  resize callback until that fit (no duplicate IPC); an already pending refresh
  sends the size through its usual refresh path. Later resizes and automatic
  refresh on return use solo behaviour. Unknown, closed, local or already solo
  entries ignore the event. A hidden entry keeps its selection and synchronizes
  when revealed. Initial solo attachments and unsuccessful or interrupted
  promotions emit no event; there is no downgrade.
- Returning to a solo remote terminal requests one refresh
  (`refreshRemoteTerminalOnReturn`). `showSession` owns single-view selection,
  including sidebar opens and working-set restore; `focusGridCard` owns grid
  selection. They compare the previous selection and track first reveal
  (`hasBeenShown`), so restoring an entry refreshes even when its saved id is
  already selected. Re-selecting the current entry adds no refresh. Local
  terminals and shared attachments never request automatic refresh.
- Explicit Refresh on a shared attachment is a local repaint only: clear the
  WebGL texture atlas when available and refresh rows `0` through `rows - 1`
  (`forceRepaint`). It does not fit or resize the terminal, send resize IPC,
  resize the ssh PTY or run an ssh command. Ordinary local geometry fitting also
  suppresses resize IPC for shared entries. The attach adapter independently
  refuses **all** shared-client resizes, whatever the refresh options; shared
  ssh PTYs keep their attach-time size. No tmux sizing option is changed by
  refresh.

## Fitting and coalescing

- Window resize in grid mode goes through `scheduleOpenTerminalsRefit` with the
  same `CONTAINER_RESIZE_DEBOUNCE_MS` (80 ms) as the container observers.
  Single view refits its active terminal on each resize event. Focus and a
  visibility return call `refitOpenTerminals({ fitOffscreen: true })`
  immediately and cancel a pending window refit.
- Grid: `refitVisibleGridTerminal` checks connected, nonzero terminal geometry
  and the card's intersection with the grid scroll viewport, clipped to the
  window (partially visible cards count), before calling `fitAndScroll` (fit,
  atlas clear, repaint). Bounds are read when the refit runs, not from stale
  observer state, and checked again before the deferred fit so a card that has
  left view is skipped. On focus and visibility return, connected, nonzero
  offscreen entries get a `safeFit` pass without atlas clearing or repaint, so
  changed cell metrics after a DPI/monitor change update their columns and rows;
  `ptySizeChanged` suppresses unchanged PTY sizes. Window resize and grid-return
  paths leave offscreen entries to the observer; hidden, detached and closed
  entries are skipped.
- The grid `IntersectionObserver` (`gridCardObserver`, thresholds
  `[0, Number.EPSILON, 0.99]`) calls the guarded fit only on the first
  positive-area intersection after a nonintersection or zero-area edge. The
  near-zero threshold detects the zero-area-edge to partial-reveal transition
  without waiting for 0.99; crossing 0.99 in either direction (the output-seen
  threshold) adds no fit or repaint. A card skipped during a resize gets its
  current size and a repaint when scrolled into view. A per-card reveal flag
  (`refitVisible`) keeps a later positive observer callback from duplicating that
  return fit, and an entry pending-frame flag (`gridRefitPending`) coalesces
  requests before the frame. No extra observer or scroll listener.
- The observer owns offscreen WebGL suspension (`suspendTerminalWebgl`). In
  grid mode the refit frame (`fitAndScroll(..., restoreGridWebgl)`) loads the
  context after fitting, on the entry held by the frame, with no second
  session-id lookup that could select a different entry during re-keying (#864);
  outside grid mode the observer calls `restoreTerminalWebgl`. A newly created
  context skips texture-atlas clearing; a retained one clears its atlas before
  repainting.
- Grid entry, the Sessions tab return, the Agents return and the Group by
  project toggle share `refitOpenTerminals`; toggling leaves offscreen cards
  unfitted until revealed.
- `requestTerminalRefresh` marks the entry (`refreshRequested`) and calls
  `scheduleTerminalFit`. Container ResizeObserver callbacks share this
  per-entry timer (`CONTAINER_RESIZE_DEBOUNCE_MS`), so quick returns and size
  changes coalesce. Shared explicit refresh uses the timer for local repaint
  only; local and solo refresh fit with `safeFit`, repaint and send the fitted
  size even when it equals `lastPtySize`. Refresh never temporarily shrinks xterm
  or adds a WebGL context (#353).
- The fit corrects stale xterm columns before requesting the PTY nudge (#603).
  While Refresh is pending, xterm's resize callback still synchronizes changed
  sizes with an ordinary resize IPC, so a changed fit can send an ordinary resize
  followed by the refresh; if the refresh timer bails on a hidden, closed or
  disconnected tab, the PTY size and `lastPtySize` stay synchronized. A pending
  promotion size sync still suppresses the callback; shared attachments still
  refuse resize IPC. `safeFit` returns the content-box-clamped proposal for
  tracing, or `null` if it used FitAddon's fallback. The trace takes `prevPty`
  before fitting, since ordinary xterm resize callbacks can overwrite it.
- Destruction cancels the timer. When the timer finds a closed, disconnected or
  hidden entry it clears the refresh request before returning, so a later
  unrelated geometry fit cannot revive a stale refresh.
- Tests: `test/terminal-grid-refit.test.js` runs the shipped renderer code. Its
  WebGL identity regression injects a split re-key at the fit boundary (the entry
  id changes before the registry mapping) and checks which terminal receives the
  addon; it does not show that an asynchronous re-key can interrupt a synchronous
  frame. Real browser layout and GPU cost need a live measurement.

## PTY protocol and restoration

- For local and solo remote terminals, `preload.resizeTerminal` sends one
  `terminal-resize` message with the fitted size and `options?.refresh === true`.
  `createTerminalResizeHandler` accepts only integer, positive sizes within
  `pty-size.js` `MAX_COLS` (1000) and `MAX_ROWS` (500); oversized requests are
  rejected before any PTY call or timer. One column stays valid. Only boolean
  `true` requests refresh; truthy strings, numbers and objects behave as
  ordinary resizes.
- A refresh sends the fitted size, nudges to one column less (one more at a
  single column), and restores the fitted size after `PTY_REFRESH_DELAY_MS`
  (300 ms), a conservative scheduled hold (a `setTimeout`: event-loop load can
  delay the restore beyond it); it is not a measured minimum and not proof of
  ConPTY delivery. The first-open nudge (a non-plain session's first
  resize) uses `PTY_FIRST_RESIZE_DELAY_MS` (50 ms before the nudge and 50 ms
  before restoration), nudges one column more (one less at `MAX_COLS`, so it
  stays within the upper bound), and its startup timing is not part of Refresh.
- Both phases run in main; losing a second renderer message cannot leave the
  nudge in place. Restoration is attempted `PTY_REFRESH_RESTORE_ATTEMPTS` (2)
  times on a failed PTY operation. A newer fit cancels pending restoration and
  becomes the final size, retrying once when it supersedes a refresh. Timers
  check the session object and exit state so an old callback cannot resize an
  exited or replacement PTY. An exited or permanently failing PTY cannot be
  restored, and no continuing retry or idle timer is installed.
- `resizePty` forwards the refresh option to the attach adapter, which still
  enforces solo sizing. Solo refresh errors reach the guarded operation for
  restoration retry; ordinary resize errors remain absorbed by the adapter.
- The handler's optional third argument `onResize(sessionId, phase, cols, rows,
  ok)` observes every PTY operation attempt, failures and retries included, with
  phases `fit`, `nudge` and `restore`. Main forwards it as `pty.resize` only
  under `if (TRACE.on)`. Renderer probes are guarded by `window.ATRACE`; disabled
  probes build no trace payload and send no IPC.

## WebGL contexts across tab switches

- Each addon holds a GL context and Chromium allows about 16 per process, so the
  addon is kept only for the `WEBGL_WARM_CAP` (3) most recently shown terminals
  (`webglWarmOrder`). The list holds entry objects, not session ids, so
  `onSessionDetected` / `onSessionForked` re-keying cannot detach a terminal from
  it. `showSession` touches the revealed entry (`webglWarmTouch`) and disposes the
  addon of whichever falls off the end; a switch among warm terminals creates and
  disposes nothing. `suspendTerminalWebgl` (grid off-screen cards, leaving the
  grid) and `destroySession` remove the entry. The LRU of live xterms
  (`TERMINAL_LRU_CAP`) is separate and still destroys the terminal, addon
  included.
- A terminal is created without an addon. One without it when revealed (never
  shown, evicted from the warm list, suspended by the grid, or after a context
  loss) gets a reveal generation in `webglWanted`. The addon is loaded in the
  reveal's animation frame (`loadWantedWebgl`), after `.visible` is added and
  `safeFit` has run, never on a `display:none` element. The load is skipped when a
  newer reveal, `suspendTerminalWebgl`, grid mode or destruction has superseded
  that generation, or when the entry is no longer the one registered in
  `openSessions` or is detached. `destroySession` also cancels the entry's pending
  frames. A terminal whose process exited is not special-cased. `onContextLoss`
  disposes the addon and leaves the DOM renderer; the next reveal recreates it.
- `forceRepaint` clears the texture atlas on every reveal of a kept-alive addon:
  an atlas survives `display:none` and reparenting and shows ghosted glyphs
  (#103). It skips the clear only for an addon created in that same frame, after
  the fit: its renderer and render model are new, and addon-webgl's
  `CharAtlasCache` only shares an atlas whose font size, dpr and theme match. A
  hidden terminal with a live addon is not written to (output goes to the hidden
  accumulator) and its fit timer returns on a zero height, so keeping the context
  costs memory only.
- Budget: the warm cap is not a global context cap. Live contexts are the warm
  terminals (at most 3), plus a mounted panel shell (it owns an addon, see
  `panel-terminal.md`), plus the visible grid cards; `hideGridView` disposes every
  non-panel addon first. A terminal that is created but never shown holds no
  context, so restoring many sessions takes none. The soft `TERMINAL_LRU_CAP`
  bounds the number of terminals, not contexts: eviction skips active, running
  and unclosed entries, so the count can exceed it.
- The reveal is timed by the `reveal.timing` trace event
  (`docs/activity-trace.md`); jsdom tests do not show live reveal cost.

## Limits and live diagnosis

- A local ConPTY/plain-shell Refresh requests two size changes 300 ms apart.
  Signal delivery on Windows, live painting and SIGWINCH delivery through
  ssh/tmux are not shown by the fake-port tests. `tmux refresh-client` is not
  used (its client TTY would need resolution beyond the pane/window target).
- Diagnosing a Refresh that does not repair a garbled visible tab (Debug mode
  armed, a live Windows app): look for `refresh.request` (`hidden:false`);
  `refresh.fit` with actual `cols`/`rows`, the pre-fit `prevPty`, the `proposed`
  fit and `clientW` (mismatched old columns must be corrected); `pty.resize`
  phases `fit` at W, `nudge` at W-1 and `restore` at W with `ok:true` and about
  300 ms between nudge and restore (at least the hold; event-loop load may delay
  it; a one-column terminal nudges to two);
  `render.stats` showing a full repaint burst (`maxBatchChars`/`writeChars`),
  and an actually repaired screen: those counters measure submitted output,
  not what was painted.
  No request points to the control path; a request without a fit points to the
  renderer fit/visibility path; a fit without PTY records points to IPC/main.
  Successful resize records without repaint mean the CLI did not observe the
  nudge: `ok:true` records a guarded operation's success, not signal delivery.

## Stale queries in hidden replay

The shared `public/terminal-replay-queries.js` matcher serves hidden renderer
accumulation/reveal and main's reattach buffer
(`src/main/terminals/output-buffer.js`). `removeCursorPositionQueries` removes
these complete requests in one pass:

- CPR (`ESC[6n`), DECXCPR (`ESC[?6n`) and DSR status (`ESC[5n`).
- DA1 (`ESC[c` / `ESC[0c`), DA2 (`ESC[>c` / `ESC[>0c`) and XTVERSION
  (`ESC[>q` / `ESC[>0q`).
- ANSI/DEC mode requests (`ESC[...$p` / `ESC[?...$p`), with numeric parameters.
- OSC 4 indexed-colour queries (`ESC]4;1;?`, repeated index/query pairs
  included) and OSC 10/11/12 colour queries (`ESC]10;?`, stacked query-only
  slots like `ESC]10;?;?` included). Both accept BEL or `ESC` + backslash
  terminators. Colour setters and their replies stay untouched. A sequence that
  mixes set and query slots (`ESC]4;1;?;2;#112233`, `ESC]10;#112233;?`) is kept
  whole to preserve the set, so xterm still answers its query slots on replay;
  so are trailing-parameter forms (`ESC]4;1;?;2`, `ESC]10;?;`).
- Only 7-bit introducers and terminators are matched; C1 forms (`0x9b`, `0x90`,
  `0x9c`), which xterm also answers, are not filtered.
- DECRQSS (`ESC P $ q` + selector + `ESC` + backslash), unknown selectors
  included, because xterm answers those with a negative status reply.

The CLI polls DECXCPR and DA1; replaying them made xterm answer `ESC[?73;3R`
and `ESC[?1;2c` about 60 s late, into the prompt. The DA2 answer
`ESC[>0;276;0c` was also seen in the prompt. The other forms above are verified xterm.js 6.0.0 capabilities,
not a capture of every query Claude Code emits. This xterm version does not
answer XTVERSION; it is filtered anyway. Kitty keyboard detection (`ESC[?u`) is
unhandled by this version and is preserved.

- Hidden and reattach accumulation also remove each query completed across chunk
  boundaries, one-byte chunks and splits inside string terminators included. The
  reveal filter covers pending live-buffer drains. The split matcher accepts
  either the renderer string or main's buffer entries and searches at most 256
  UTF-16 code units back to the last escape (`MAX_QUERY_TAIL`; and the preceding
  escape when a string terminator is pending). Each buffer entry is sliced to the
  remaining search budget first, so an old escape followed by escape-free logs
  cannot make every append scan the 256 KB main buffer (`MAX_BUFFER_SIZE`) or the
  2 MB hidden accumulator. A split query whose prefix exceeds 256 code units (a
  long run of OSC 4 `;N;?` pairs) is deliberately left unfiltered; complete
  queries in one chunk use the full matcher. It returns the exact suffix/prefix
  lengths to remove, preserving main's size accounting.
- Removal is non-recursive: bytes that form a new query only after another query
  is removed are left alone in that pass. Responses, cursor movement, mode
  changes, colour setters, incomplete requests and unrelated escape sequences are
  unchanged. Mixed colour setter/query lists and other query families are outside
  the filter.
- Live output keeps queries so the current requester gets a timely reply.
  Live late replies (#1011): each terminal entry records the monotonic arrival
  time of its last complete query (`recordLiveTerminalQuery`) through the same
  matcher, with at most `LIVE_QUERY_TAIL_LIMIT` (256) UTF-16 code units carried
  between output chunks. Replay writes do not arm this window. Complete-query
  detection tests the shared matcher without replacing output; split-query
  detection combines the retained tail with only the first 256 code units of the
  incoming chunk. The `onData` handler drops only chunks consisting entirely of
  DA1/DA2, CPR, DECXCPR, DSR status, OSC 4/10/11/12 RGB or DECRQM replies
  (`TERMINAL_QUERY_REPLIES`) when no live query was seen or its age exceeds
  `LIVE_QUERY_REPLY_WINDOW_MS` (4000 ms). Timely replies and any chunk containing
  other bytes, keys and pastes included, pass unchanged; the exact focus-report
  filter is kept. With tracing on, `terminal.query-reply.drop` carries the first
  reply's kind and age in ms (`null` when no query was seen). The window belongs
  to the entry, survives session rekeying and disappears with terminal
  destruction.
- Non-private CPR-shaped input at row 1 (`ESC[1;<n>R`) always passes: xterm uses
  that shape for modified F3 keys (Shift+F3, Ctrl+F3), so a genuine late CPR at
  row 1 also passes. Private DECXCPR (`ESC[?<r>;<c>R`) cannot encode a key and has
  no row-1 exemption.
- The timestamp is taken when output reaches the renderer. The guard catches
  replies Switchboard itself sends late, such as when a minimised window's
  animation-frame flush is throttled. Delays after a reply leaves Switchboard
  (ssh, ConPTY, remote host) are outside its reach.

## Verification

- `test/terminal-webgl-warm.test.js`: warm cap, no recreate across switches,
  load after `.visible`, context loss, atlas clear rule, `reveal.timing`.
- `test/terminal-webgl-lifecycle.test.js`, `test/terminal-webgl-repaint.test.js`:
  addon lifecycle and repaint.
- `test/terminal-standby.test.js`, `test/power-log.test.js` and the terminal
  lifecycle, hidden replay, rekey and render-stat suites: pending output, budgets,
  backlog report, `[power]` lines.
- `test/terminal-refresh.test.js`: shipped selection, solo/shared return, shared
  local redraw without IPC/ssh/raw resize, sizing capability, coalescing, stale
  hidden/disconnected requests, button and sidebar action.
- `test/header-controls.test.js`: header disabled, accessible and tooltip state
  through stopped/running/stopped transitions.
- `test/terminal-refresh-pty.test.js`: restoration, retries, newer fits,
  allocation bounds, strict refresh flag, exit/replacement and attach policy;
  injected-clock 300 ms hold, unchanged first-open timing and resize hooks.
- `test/terminal-refresh-ipc.test.js`: shipped main open/reattach/launch
  capability results and preload/main resize round trip.
- `test/terminal-hidden-suspend.test.js`: shipped query filter, split DECXCPR and
  DA1 queries, live-buffer drain and preservation of live queries.
- `test/terminal-replay-queries.test.js`: real installed xterm parser and colour
  service, raw capability controls, no `onData` event on hidden/reattach replay at
  every split and one byte at a time; pending live-buffer drain, live replies,
  indexed/stacked colour queries with BEL/ST, XTVERSION removal, kitty
  non-support and exact preservation of non-queries; deterministic scanned-length
  bound for large escape-free accumulators and the 256-code-unit split boundary.
- `test/output-buffer.test.js`: reattach DSR, DECXCPR and DA1 filtering at every
  split and one byte at a time, preserved queries/responses, size accounting,
  coalescing and non-recursive removal.
- `test/activity-trace-probe-guards.test.js`: permanent guarded `pty.resize`.
- `test/main-wiring-source-check.test.js`: guarded handler registry wiring,
  allowing the optional resize trace hook.
- `e2e/terminal-refresh.spec.js`: isolated plain-shell button journey (CI only).
