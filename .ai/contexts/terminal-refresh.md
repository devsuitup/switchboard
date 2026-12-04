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

Issue #446 adds **Refresh screen** as the first control of `#terminal-header-session`, before Send to background and Stop, and in
the sidebar session context menu. Both apply to open local and remote
terminals. The header disables the button when the selected process is not
running, with `aria-disabled` and a tooltip explaining why. The sidebar menu
disables its entry when no terminal is open or its entry is closed. Neither
control starts a process. A hidden open terminal is revealed for refresh.

## Key files

| File | Role |
|---|---|
| `public/terminal-manager.js` | Flush cadence and fallback, visible/hidden buffers and their trims, `requestTerminalRefresh` / `scheduleTerminalFit`, grid refits, the WebGL warm list, the live late-reply filter. |
| `public/terminal-replay-queries.js` | The shared query matcher (`removeCursorPositionQueries`) for hidden replay and main's reattach buffer. |
| `src/main/terminals/terminal-resize.js` | `createTerminalResizeHandler`: the `terminal-resize` IPC, the refresh nudge and its restoration (`PTY_REFRESH_DELAY_MS`, `PTY_FIRST_RESIZE_DELAY_MS`). |
| `src/main/terminals/pty-size.js` | The PTY size upper bounds (`MAX_COLS` 1000, `MAX_ROWS` 500). |
| `src/main/terminals/output-buffer.js` | Main's reattach buffer, filtered with the same matcher. |
| `src/main/app/power-log.js` | `createPowerLog`: the `[power]` log lines, the `terminal-backlog-request` on resume/unlock, validation of the renderer's `terminal-backlog` summary. |
| `src/main/app/main-hang-watchdog.js` | The heartbeat buffer, the activity recorder, the stall detector, the bounded `main-hang.log` writer and `startMainHangWatchdog` (#1351). |
| `src/main/app/workers/main-hang-watchdog-worker.js` | The watchdog thread: one detector check every 500 ms. |
| `src/main/app/ipc-activity.js` | `instrumentIpcMain`: records the IPC channel as main's activity around every `ipcMain` invoke handler and every `ipcMain.emit` dispatch. |
| `src/main/app/clipboard-ipc.js` | The clipboard IPC handlers, their activity names and their `clipboard.*` trace events. |
| `public/header-controls.js` | The Refresh button's place in `#terminal-header-session`. |

Tests are listed under "Verification" at the end.

## Pending output and standby (#1037)

`terminal-manager.js` keeps the usual 33 ms flush cadence. Each requested
animation frame also has a 1000 ms timer fallback; the first callback to run
flushes and cancels the other. Incoming ordinary chunks keep that deadline.
A cadence delay can add at most 33 ms before the frame and fallback are armed.
The fallback helps only while rAF is paused and timers still run, such as an
occluded or minimized window. It does nothing during a true Windows S0 freeze.
Rekey, hidden-buffer migration and destruction cancel both callbacks. Entering
a sync block also cancels any pending cadence or fallback timer and animation
frame; sync updates retain their separate 500 ms safety timer.

Visible single-view, grid and panel-terminal queues have a 4 MiB UTF-16 payload
budget (two bytes per JS code unit), beside the existing hidden 2 Mi-code-unit
limit. A running character count avoids repeatedly walking the chunk array;
more than 4096 chunks coalesce even below the payload cap. Both visible and
hidden buffers trim to about half their cap on overflow. This hysteresis leaves
about 1 Mi code units before another payload trim, rather than rejoining and
rescanning the whole retained buffer on every incoming chunk at the cap.
A redraw marker arriving in a later chunk below the cap stays appended to the
retained tail, without another trim, and any pending reset still applies.
`trimHiddenBuffer` chooses the last safe full-redraw marker that fits the target,
or an ANSI/surrogate-safe tail with a terminal reset when no marker fits. Reset
and trim state survive migration into the hidden accumulator. Each entry tracks
both live-stream DEC modes and the modes in data actually handed to xterm.
On either replay path, any cut (including a redraw-marker cut without reset)
prepends the difference from written modes to live modes: `h` for enabled modes
and `l` for disabled modes, before the retained tail. A terminal reset empties
the written state first. Written state is updated by scanning each actual write,
independently of received chunks. The exact allowlist is
2004 (bracketed paste), 1004 (focus reporting), 1000/1002/1003/1006 (mouse),
1 (application cursor keys), and 1049/47 (alternate screen). Multi-parameter
set/reset sequences are tracked per entry, with up to 128 code units of pending
sequence carried across chunks; application RIS (`ESC c`) and DECSTR (`ESC[!p`)
clear tracked modes in the same ordered scan, including split sequences.
Rekeying keeps the entry and its mode state.
This is a narrow mode matcher, not a VT parser; sequences embedded inside OSC/DCS
payloads are not distinguished. Trimming can discard unseen scrollback and,
without a self-contained redraw, cannot reconstruct arbitrary lost cursor or
attribute state. Single incoming IPC chunks and transient joins are outside
the retained-payload budget. The cap bounds retained work to parse at wake;
it does not prove that the standby incident is fixed.

Trimmed output terminates any stale synchronized update, then starts a fresh
one around the retained tail. A completed update carries its end marker;
an open update retains the original sync depth and safety timeout, so further
chunks and the eventual end still use the existing sync scheduling path.

There is no polling timer. Main requests a `terminal-backlog-request` summary
on powerMonitor `resume` and `unlock-screen`. The renderer also reports once
when `visibilitychange` returns to visible after more than 60 seconds hidden.
The `terminal-backlog` response includes pending chunk/character counts for at
most 20 sessions (eight-character ids), combining live and hidden queues, and
the omitted-session count. It sends no terminal text. `gapMs` is the observed
hidden duration for a visibility return, and zero for a main request; it is not
a measured S0 freeze duration. Main retains sender/main-frame checks and payload
validation, and logs each summary as one `[power]` line with an ISO timestamp,
alongside suspend/resume, lock/unlock, AC/battery and window
responsive/unresponsive events. Logging is intended to attribute the next
occurrence; no live standby reproduction has established the incident's cause
or resolution. No background throttling or power policy is changed. The
existing unsaved quit guard keeps its listener.

`backgroundThrottling` stays at its default (`true`). Electron 41's
`electron.d.ts` says that disabling it keeps animations and timers running in
the background, also affects the Page Visibility API, and makes the whole
window draw and swap frames. It cannot help during a true S0 freeze, when the
process does not run at all; the 1000 ms timer fallback already covers a
paused rAF while timers run; and several renderer paths depend on
`document.hidden` (the hidden-duration backlog report, the refit on return,
the busy-spinner pause, marking visible output as seen). Revisit only if a
wake measurement shows a throttled backlog that the fallback does not drain.

The session-index writer's heartbeat no longer counts a paused event loop as a
stalled worker; see [session-index-writer.md](session-index-writer.md).

Tests: `test/terminal-standby.test.js`, `test/power-log.test.js` and the existing
terminal lifecycle, hidden replay, rekey and render-stat suites. Live S0 standby,
GPU behavior and the size of the main-to-renderer IPC queue require a separately
authorized live reproduction.

## Main-process stall watchdog (#1351)

The activity trace and `[power]` lines need main to run, so a frozen main
leaves no trace of why. `main-hang-watchdog.js` adds a watcher on another
thread. User-facing format: `docs/activity-trace.md`, "Main-process stalls".

- **Shared state.** One `SharedArrayBuffer` (432 bytes): a heartbeat counter
  and main's wall time at the last beat; the current activity path and the
  last finished one, as UTF-8 truncated to 200 bytes, guarded by a seqlock
  (odd sequence while main writes; the reader retries 4 times, then reports
  `(changing)`); the wall time the last activity ended.
- **Main side.** A 250 ms unref'd interval bumps the counter. The recorder
  keeps an activity stack: `enter`/`exit`/`run` write the joined path
  (`ipc clipboard-write-text > clipboard.writeText`). When the stack empties,
  the most recent path entered becomes `last`.
- **IPC.** `instrumentIpcMain` runs at the top of `main.js`, before
  electron-log is required, so its `__ELECTRON_LOG__` handler and listener
  are covered too. It replaces two things on the `ipcMain` instance:
  - `handle` and `handleOnce` wrap the handler. Electron calls invoke
    handlers from its private `_invokeHandlers` map, which exposes no
    function identity; `handleOnce` calling `handle` passes through
    unwrapped, so an activity is never nested in itself.
  - `emit` runs the dispatch inside `ipc <channel>`. Electron 41 delivers
    every `send`/`sendSync` message by calling `emit(channel, event, ...args)`
    on the frame, the webContents and `ipcMain` (read in `electron.exe`'s
    bundled `-ipc-message` handler). Listeners are never wrapped, so
    `listeners`, `rawListeners`, `listenerCount(channel, fn)`,
    `removeListener` and the `newListener`/`removeListener` events see the
    original functions. `newListener`, `removeListener`, `error` and
    non-string events are emitted without an activity. Listeners on
    `webContents.ipc` or a frame's `ipc` are not covered; the app registers
    none.
  The activity covers only the synchronous part: an async handler's
  continuation after its first `await` runs with no activity, and `last` is
  then the only hint.
- **Worker.** Every 500 ms it compares the counter. Unchanged for more than
  2 s: one `stall-start` line, `stall-ongoing` at 10, 20, 40 s… of stall,
  `stall-end` with the duration when the counter moves. If its own check
  came more than 2.5 s late, the whole process was frozen: it writes
  `watchdog-paused`, resets its baseline and reports no main stall for that
  gap, so sleep and resume never read as a main stall. The pause check runs
  before the counter comparison: a stall open when the pause begins ends at
  the last check before it (`stall-end … endedBy=watchdog-paused`), and a
  stall that resumes after it is dated from the pause, so the sleep is never
  counted. Only the worker writes stall lines: `appendFileSync` to
  `main-hang.log`, rotated to `main-hang.old.log` past 1 MiB; a failed write
  is dropped. Main never copies them into `main.log`, since electron-log
  writes synchronously there by default.
- **Path.** `main-hang.log` sits in the directory of the file electron-log
  actually writes. Right after electron-log is configured, `trackLogFile`
  wraps `log.transports.file.resolvePathFn`, the function electron-log calls
  on every write with its own memoised path variables. It records the
  returned path, at the cost of one comparison per log line, and reports a
  change. `app.getPath('logs')` is not used: Electron creates that directory
  synchronously and can throw, and on a macOS dev run electron-log memoises
  `~/Library/Logs/switchboard` before `app.setName('Switchboard (dev)')`, so
  the two can differ. `getFile()` is not called either: for an uncached path
  it runs a write test. If nothing has been logged by `app.whenReady`, the
  worker starts without a path, keeps its last 32 lines, and main posts the
  path (`{ logFile }`) when the first write resolves it. Lines are written
  once it arrives.
- **Lifecycle.** Started first thing in `app.whenReady`. The starter
  checks the opt-out and `SharedArrayBuffer` first, then resolves the path
  inside its own guard: a resolver that throws leaves the watchdog off, and
  `whenReady` continues. Worker listener setup is guarded the same way.
  Stopped with the
  non-database resources at quit (`stop()` clears the heartbeat and
  terminates the worker without awaiting it). The worker is unref'd, so it
  never holds the process open: main attaches only `error` and `exit`
  listeners, then calls `unref()`. A `message` listener would re-ref the
  worker's port, so there is none. `SWITCHBOARD_MAIN_HANG_WATCHDOG=0`, a
  missing `SharedArrayBuffer` or a `Worker` constructor that throws leaves a
  stopped no-op. A worker `error`, or an `exit` not caused by `stop()`,
  stops the heartbeat. These failures append one `watchdog-unavailable`,
  `watchdog-error` or `watchdog-exited` line to `main-hang.log` with
  `fs.promises.appendFile`, so main never blocks on that write.
- **Idle cost.** Four timer wakeups per second on main, two on the worker;
  two short buffer writes per IPC call. Nothing is written while main runs.
- **No stack capture.** `inspector.Session.connectToMainThread()` from the
  worker was left out. Inspector messages are dispatched to main through a
  V8 interrupt, which only runs while main executes JavaScript: during a
  synchronous native call (the clipboard, the leading suspect) it yields
  nothing, and a `Debugger.pause` left unanswered by a dying worker would
  itself freeze main.
- **No renderer stack on `unresponsive`.** Electron's
  `webContents.mainFrame.collectJavaScriptCallStack()` returns nothing unless
  the `DocumentPolicyIncludeJSCallStacksInCrashReports` feature is on and the
  page is served with `Document-Policy: include-js-call-stacks-in-crash-reports`,
  which a `loadFile` page cannot receive; and it never settles when no
  JavaScript runs. `power-log.js` is unchanged.

Tests: `test/main-hang-watchdog.test.js` (recorder; a read taken inside the
write's sequence window, through the `wallNow` hook, must report
`(changing)`; detector with an injected clock, including a pause during a
stall; rotation; start/stop and failure notices with a fake `Worker`; the
real worker entry with a 150 ms threshold; and the production starter with a
real worker in a child Node process, `test/fixtures/main-hang-watchdog-lifecycle.cjs`,
which must exit on its own, idle or after `stop()`), `test/ipc-activity.test.js`
(listener identity and the emitter events included), `test/clipboard-ipc.test.js`. No live Electron run: the asar worker path and
the real Win32 clipboard are not exercised.

## Solo and shared tmux attachments

The attach probe determines initial sizing at attach time. A solo attachment
has no other client and a valid local size. `remoteResizeAllowed` carries
that decision through the main session registry and the open, reattach and
remote-launch IPC results. `syncPtySizeAfterOpen` stores it on the entry
before selection. Missing capability information fails closed.

When a shared attachment becomes solo (#452), the adapter calls its handle's
`onResizeAllowed` subscriber after applying the solo options. Main updates the
current live session's `remoteResizeAllowed` and sends `remote-resize-allowed`
with its session id; preload exposes `onRemoteResizeAllowed`. The renderer's
`allowRemoteResize` enables the entry and schedules the existing debounced fit,
sending one fitted size even if dimensions have not changed. Its pending size
sync suppresses xterm's resize callback until that fit, avoiding duplicate IPC;
an already pending refresh sends the size through its usual refresh path.
Subsequent resizes and automatic refresh on return use solo behavior. Unknown,
closed, local or already solo entries ignore the event. A hidden entry keeps
its selection and synchronizes when revealed. Initial solo attachments and
unsuccessful or interrupted promotions emit no event; no downgrade is added.

Returning to a solo remote terminal requests one refresh. `showSession`
owns single-view selection, including sidebar opens and working-set restore;
`focusGridCard` owns grid selection. They compare the previous selection and
track first reveal, so restoring an entry refreshes even when its saved id
is already selected. Re-selecting the current entry adds no refresh.
Local terminals and shared attachments never request automatic refresh.

Explicit Refresh on a shared attachment performs only a local repaint of
the current xterm buffer: clear the WebGL texture atlas when available and
refresh rows `0` through `rows - 1`. It does not fit or resize the terminal,
send resize IPC, resize the ssh PTY or execute an ssh command. Ordinary
local geometry fitting also suppresses resize IPC for shared entries.
The attach adapter independently refuses **all** shared-client resizes,
regardless of refresh options. Shared ssh PTYs keep their attach-time size.
No tmux sizing option is changed by refresh.

## Fitting and coalescing

In grid mode, window resize events use `scheduleOpenTerminalsRefit` with the same
`CONTAINER_RESIZE_DEBOUNCE_MS` as container observers (80 ms). Single view refits
its active terminal on each resize event. Focus and a visibility return refit
immediately and cancel a pending window refit.
In grid view, `refitVisibleGridTerminal` checks connected, nonzero terminal
geometry and the card's intersection with the grid scroll viewport, clipped
to the window, before calling `fitAndScroll` (fit, atlas clear and repaint).
Partially visible cards count. On focus and visibility return, connected,
nonzero offscreen entries receive a `safeFit` pass without atlas clearing or
explicit repaint, so changed cell metrics after a DPI/monitor change update
their columns and rows too. `ptySizeChanged` suppresses unchanged PTY sizes.
Window resize and grid-return paths leave offscreen entries to the observer;
hidden, detached and closed entries are skipped. Bounds are read when the
refit runs rather than relying on potentially stale observer state, and checked
again before the deferred fit so a card that has since left view is skipped.

The existing grid IntersectionObserver calls this guarded fit only on the first
positive-area intersection after a nonintersection or zero-area edge. Crossing
the 99% output-seen threshold in either direction adds no fit or repaint.
A card skipped during a resize gets its current size and a repaint when
scrolled into view. A near-zero positive threshold also detects
the transition from an intersecting zero-area edge to a partial reveal,
without waiting for the existing 99% output-seen threshold.
The observer owns offscreen WebGL suspension; grid refit frames restore the
context after fitting on the entry held by the frame, without another session-id
lookup that could select a different entry during re-keying (#864).
A newly created context skips texture-atlas clearing;
a retained context clears its atlas before repainting. Grid entry, the Sessions
tab return, the Agents return and the Group by project toggle share
`refitOpenTerminals`; toggling leaves offscreen cards unfitted until revealed.
A per-card reveal
flag prevents a subsequent positive observer callback from duplicating that
return fit, and an entry pending-frame flag coalesces requests before the frame.
This reuses the existing observe/unobserve lifecycle without an extra observer
or scroll listener. These guarantees are exercised with shipped
renderer code in `test/terminal-grid-refit.test.js`; real browser layout and
GPU cost require a separate live measurement. The WebGL identity regression
injects a split re-key at the fit boundary (the entry id changes before the
registry mapping), then verifies which terminal receives the addon; it does not
establish that an asynchronous re-key can interrupt a synchronous frame.

`requestTerminalRefresh` marks the entry and calls `scheduleTerminalFit` in
`public/terminal-manager.js`. Container ResizeObserver callbacks share this
entry timer at `CONTAINER_RESIZE_DEBOUNCE_MS` (80 ms). Quick returns and size
changes coalesce. Shared explicit refresh uses the timer for local repaint
only; local and solo refresh fit with `safeFit`, repaint and send the fitted
size even when it equals `lastPtySize`. Refresh never temporarily shrinks
xterm or adds a WebGL context (#353).

The fit corrects stale xterm columns before requesting the PTY nudge (#603).
While Refresh is pending, xterm's resize callback still synchronizes changed
sizes with an ordinary resize IPC. A changed fit can therefore send an ordinary
resize followed by the refresh; if the refresh timer bails on a hidden, closed
or disconnected tab, the PTY size and `lastPtySize` remain synchronized.
A pending promotion size sync still suppresses the callback; shared attachments
still refuse resize IPC. `safeFit` returns the content-box-clamped
proposal for tracing, or `null` if it used FitAddon's fallback. The trace takes
`prevPty` before fitting, since ordinary xterm resize callbacks can otherwise
overwrite it. Shared explicit Refresh still performs only a local repaint.

Destruction cancels the timer. When the timer finds a closed, disconnected
or hidden entry, it clears the refresh request before returning, so a later
unrelated geometry fit cannot revive a stale refresh.

## PTY protocol and restoration

For local and solo remote terminals, `preload.resizeTerminal` sends one
`terminal-resize` message with the fitted size and `{refresh: true}`.
`createTerminalResizeHandler` in `src/main/terminals/terminal-resize.js` accepts only integer,
positive sizes within the existing `src/main/terminals/pty-size.js` upper bounds (1000 columns,
500 rows). Oversized requests are rejected before any PTY call or timer.
One column remains valid for the existing refresh boundary case.
Only boolean `true` requests refresh; truthy strings, numbers and objects
behave as ordinary resizes.

A refresh sends the fitted size, nudges to one column less (one more at a
single column), and restores the fitted size after `PTY_REFRESH_DELAY_MS`
(300 ms). This is a conservative initial hold, six times the unsuccessful
50 ms round trip, allowing several CLI/libuv size-check opportunities while
keeping the temporary width change below half a second. It is not a measured
minimum or proof of ConPTY delivery. The pre-existing first-open nudge uses
its own `PTY_FIRST_RESIZE_DELAY_MS` (50 ms before the nudge and 50 ms before
restoration); its startup timing is unchanged because #603 concerns explicit
Refresh. The first-open nudge also stays within the upper bound.
Both phases run in main; losing a second renderer message cannot leave the
nudge in place. Restoration retries once on a thrown PTY operation. A newer
fit cancels pending restoration and becomes the final size, retrying once
when it supersedes a refresh. Timers check the session object and exit state
so an old callback cannot resize an exited or replacement PTY.

`resizePty` forwards the refresh option to the attach adapter, which still
enforces solo sizing. Solo refresh errors reach the guarded operation for
restoration retry; ordinary resize errors remain absorbed by the adapter.
An exited or permanently failing PTY cannot be restored, and no continuing
retry or idle timer is installed.

The handler's optional third argument, `onResize(sessionId, phase, cols, rows,
ok)`, observes every PTY operation attempt, including failed attempts and
retries, with phases `fit`, `nudge` and `restore`. Main forwards it as
`pty.resize` only under `if (TRACE.on)`. Renderer probes are similarly guarded
by `window.ATRACE`; disabled probes construct no trace payload and send no IPC.

## WebGL contexts across tab switches

Issue #526: every reveal of a hidden tab blocked the renderer for 8-10 s,
whatever the replay volume. The old `showSession` disposed the previous
tab's WebGL addon and created the revealed tab's addon on its still
`display:none` container, so each switch paid for a context disposal and a
creation.

Each addon holds a GL context and Chromium allows about 16 per process, so
the addon is kept only for the `WEBGL_WARM_CAP` (3) most recently shown
terminals (`webglWarmOrder` in `terminal-manager.js`). The list holds entry
objects, not session ids, so `onSessionDetected` and `onSessionForked`
re-keying cannot detach a terminal from it. `showSession` touches the revealed
entry and disposes the addon of whichever falls off the end; a switch among the
warm terminals creates and disposes nothing. `suspendTerminalWebgl` (grid
off-screen cards, leaving the grid) and `destroySession` remove the entry. The
other per-session maps that are not re-keyed (issue #529) are not touched here. The LRU of live xterms
(`TERMINAL_LRU_CAP`) is unchanged and still destroys the terminal, addon
included.

A terminal is created without an addon. One that has none when revealed (never
shown, evicted from the warm list, suspended by the grid, or after a context
loss) gets a reveal generation in `webglWanted`. The addon is loaded in the
reveal's animation frame, after `.visible` is added and `safeFit` has run,
never on a `display:none` element. The load is skipped when a newer reveal,
`suspendTerminalWebgl`, grid mode or destruction has superseded that generation,
or when the entry is no longer the one registered in `openSessions` or is
detached. `destroySession` also cancels the entry's pending frames. A terminal
whose process exited is not special-cased: it is a retained terminal like any
other. Grid cards keep their addon through the intersection observer, which
loads it immediately. `onContextLoss` is unchanged: it
disposes the addon and leaves the DOM renderer, and the next reveal recreates it.

`forceRepaint` still clears the texture atlas on every reveal of a kept-alive
addon: an atlas survives `display:none` and reparenting and shows ghosted glyphs
(#103). It skips the clear only for an addon created in that same frame, after
the fit: its renderer and render model are new, and addon-webgl's
`CharAtlasCache` only shares an atlas whose font size, dpr and theme match.
That the painted result is correct was not inspected. A hidden terminal with a live addon is not written to (output is
accumulated, see the hidden-buffer replay) and its fit timer returns on a zero
height, so keeping the context costs memory only.

Budget: the warm cap is not a global context cap. Live contexts are the warm
terminals (at most 3), plus a mounted panel shell (it owns an addon, see
`panel-terminal.md`), plus the visible grid cards; hiding a grid disposes every
non-panel addon first. A terminal that is created but never shown holds no
context, so a restore of many sessions no longer takes one each. The soft
`TERMINAL_LRU_CAP` bounds the number of terminals but not contexts. The measurement behind disposing
on hide (#115: four streaming sessions with one visible cost the renderer about
44 % of a core and the GPU about 50 %) concerned terminals that were being
written to; a hidden terminal is not written to, so a warm hidden addon
adds memory, not draw work. That reasoning is not re-measured live.

The reveal is timed by the `reveal.timing` trace event
(`docs/activity-trace.md`). Whether context creation was the stall, and the
effect of the fix on a live app, are not measured by the jsdom tests: the next
live reveal trace is the evidence.

## Measurement and limits

The chosen remote mechanism is the solo resize nudge; shared Refresh is a
local repaint. The shipped renderer, handler and attach adapter are composed
with fake external discovery and PTY ports in a scratch script
(`.work-files/r2-measure.cjs`, gitignored and not in the repository).
Five quick requests yield one refresh IPC and the trace
`120x40 -> 119x40 -> 120x40` for solo. A shared fixture yields one local repaint,
zero refresh IPC and zero raw resize calls. A dropped solo restoration is
retried. Its log, `.work-files/r2-measure.log` (also not committed), recorded
the timings and traces of that run.
The earlier shared-resize measurements describe the superseded behavior.

A local ConPTY/plain-shell Refresh requests two size changes 300 ms apart;
duplicate prompts and TUI reflow have not been measured. The
fake-port protocol trace does not establish signal delivery on Windows.
Live painting, actual SIGWINCH delivery through ssh/tmux and peer effects
remain unverified. `tmux refresh-client` was not benchmarked; its client TTY
would need resolution beyond the descriptor's pane/window target.

## Issue #603: live confirmation

The maintainer's 14 October diagnosis recorded no write over 316 characters
after Refresh, while real file-panel geometry changes caused 8.8–13 KB
repaints and dragging the splitter repaired the screen. The 50 ms hold being
missed by ConPTY/libuv remains plausible; the earlier trace did not record
requests or resize operations and could not exclude missing IPC.

With Debug mode armed in a build containing this change, press Refresh once
on a garbled visible tab and note the session and time. Look for:

1. `refresh.request` with `hidden:false`.
2. `refresh.fit` with actual `cols`/`rows`, the pre-fit `prevPty`, the
   `proposed` fit and `clientW`; mismatched old columns must be corrected.
3. `pty.resize` phases `fit` at W, `nudge` at W−1 and `restore` at W, with
   `ok:true` and about 300 ms between nudge and restore (at least the hold;
   event-loop load may delay it). A one-column terminal nudges to two.
4. `render.stats` showing a full repaint burst, comparable to the measured
   8.8–13 KB (`maxBatchChars`/`writeChars`), and an actually repaired screen.

No request points to the control path; a request without a fit points to the
renderer fit/visibility path; a fit without PTY records points to IPC/main.
Successful resize records without repaint mean the CLI still did not observe
the nudge. `ok:true` records a guarded operation's success, not signal delivery.
These observations require a live Windows app; the tests do not establish them.

## Stale queries in hidden replay

The shared `public/terminal-replay-queries.js` matcher serves hidden renderer
accumulation/reveal and main's reattach buffer (`src/main/terminals/output-buffer.js`).
`removeCursorPositionQueries` removes these complete requests in one pass:

- CPR (`ESC[6n`), DECXCPR (`ESC[?6n`) and DSR status (`ESC[5n`).
- DA1 (`ESC[c` / `ESC[0c`), DA2 (`ESC[>c` / `ESC[>0c`) and XTVERSION
  (`ESC[>q` / `ESC[>0q`).
- ANSI/DEC mode requests (`ESC[...$p` / `ESC[?...$p`), with numeric parameters.
- OSC 4 indexed-colour queries (`ESC]4;1;?`, including repeated index/query
  pairs) and OSC 10/11/12 colour queries (`ESC]10;?`, etc.), including stacked
  query-only slots (`ESC]10;?;?`). Both accept BEL or `ESC` + backslash
  terminators. Colour setters and their replies remain untouched. A sequence
  that mixes set and query slots (`ESC]4;1;?;2;#112233`, `ESC]10;#112233;?`)
  is kept whole to preserve the set, so xterm still answers its query slots
  on replay; so do trailing-parameter forms (`ESC]4;1;?;2`, `ESC]10;?;`).
- Only 7-bit introducers and terminators are matched. C1 forms (`0x9b`,
  `0x90`, `0x9c`), which xterm also answers, are not filtered.
- DECRQSS (`ESC P $ q` + selector + `ESC` + backslash), including unknown
  selectors, because xterm answers those with a negative status reply.

The CLI was observed polling DECXCPR and DA1; replaying them made xterm send
`ESC[?73;3R` and `ESC[?1;2c` roughly 60 seconds late. Issue #668 also observed
the DA2 answer `ESC[>0;276;0c` in the prompt. The other additions above are
verified xterm.js 6.0.0 capabilities, not a capture of every query emitted by
Claude Code. XTVERSION is included as requested by #668 although this xterm
version does not answer it. Kitty keyboard detection (`ESC[?u`) is unhandled
by this version and is preserved.

Hidden and reattach accumulation also remove each query completed across
chunk boundaries, including one-byte chunks and splits inside string
terminators. The reveal filter covers pending live-buffer drains. The shared
split matcher accepts either the renderer string or main's buffer entries;
it searches at most 256 UTF-16 code units back to the last escape (and the
preceding escape when a string terminator is pending). Each buffer entry is
sliced to the remaining search budget before searching, so an old escape
followed by escape-free logs cannot make every append scan the retained
256 KB main buffer or 2 MB hidden accumulator. A split query whose prefix
exceeds 256 code units (for example a long run of OSC 4 `;N;?` pairs) is
deliberately left unfiltered; complete queries in
one chunk still use the full matcher. It returns the exact suffix/prefix
lengths to remove, preserving main's size accounting.

Live output keeps queries so the current requester can receive a timely reply.
For live late replies (#1011), each terminal entry records the monotonic arrival
time of its last complete query through the same matcher, with at most 256
UTF-16 code units carried between output chunks. Replay writes do not arm this
window. Complete-query detection tests the shared matcher without replacing
output. Split-query detection combines the retained tail with only the first
256 code units of the incoming chunk, bounding the boundary-search allocation.
Its `onData` handler drops only chunks consisting entirely of DA1/DA2,
CPR, DECXCPR, DSR status, OSC 4/10/11/12 RGB or DECRQM replies when no live query
was seen or its age exceeds `LIVE_QUERY_REPLY_WINDOW_MS` (4000 ms). Timely replies and any
chunk containing other bytes, including keys and pastes, pass unchanged; the
existing exact focus-report filter is retained. Enabled activity tracing emits
`terminal.query-reply.drop` with the first reply's kind and age in milliseconds
(`null` when no query was seen). The window belongs to the entry, survives
session rekeying, and disappears with terminal destruction.

Non-private CPR-shaped input at row 1 (`ESC[1;<n>R`) always passes because xterm
uses that shape for modified F3 keys, including Shift+F3 and Ctrl+F3. A genuine
late CPR at row 1 therefore also passes. Private DECXCPR (`ESC[?<r>;<c>R`)
cannot encode a key and has no row-1 exemption.

The timestamp is taken when output reaches the renderer. This guard catches
replies Switchboard itself sends late, such as when a minimised window's
animation-frame flush is throttled. Delays after a reply leaves Switchboard,
including ssh, ConPTY or remote-host delays, are outside its reach.

Responses, cursor movement, mode changes, colour setters, incomplete requests
and unrelated escape sequences remain unchanged. The filter targets the forms
listed above; mixed colour setter/query lists and other query families are
outside this list.
Removal is non-recursive: bytes that form a new query only after another query
is removed are left alone in that pass, preserving the existing replay rule.

## Verification

- `test/terminal-webgl-warm.test.js`: warm cap, no recreate across switches,
  load after `.visible`, context loss, atlas clear rule, `reveal.timing`.
- `test/terminal-refresh.test.js`: shipped selection, solo/shared return,
  shared local redraw without IPC/ssh/raw resize, sizing capability,
  coalescing, stale hidden/disconnected requests, button and sidebar action.
- `test/header-controls.test.js`: header disabled, accessible and tooltip
  state through stopped/running/stopped transitions.
- `test/terminal-refresh-pty.test.js`: restoration, retries, newer fits,
  allocation bounds, strict refresh flag, exit/replacement and attach policy;
  injected-clock 300 ms hold, unchanged first-open timing and resize hooks.
- `test/terminal-refresh-ipc.test.js`: shipped main open/reattach/launch
  capability results and preload/main resize round trip.
- `test/terminal-hidden-suspend.test.js`: shipped query filter, split DECXCPR
  and DA1 queries, live-buffer drain and preservation of live queries.
- `test/terminal-replay-queries.test.js`: real installed xterm parser and colour
  service, raw capability controls, no `onData` event on hidden/reattach replay
  at every split and one byte at a time; pending live-buffer drain, live replies,
  indexed/stacked colour queries with BEL/ST, XTVERSION removal, kitty non-support
  and exact preservation of non-queries; deterministic scanned-length bound
  for large escape-free accumulators and the 256-code-unit split boundary.
- `test/output-buffer.test.js`: reattach DSR, DECXCPR and DA1 filtering at every
  split and one byte at a time, preserved queries/responses, size accounting,
  coalescing and non-recursive removal.
- `test/activity-trace-probe-guards.test.js`: permanent guarded `pty.resize`.
- `test/main-wiring-source-check.test.js`: guarded handler registry wiring,
  allowing the optional resize trace hook.
- `e2e/terminal-refresh.spec.js`: existing isolated plain-shell button journey;
  written and syntax checked, not run because Electron is prohibited here.
