---
covers:
  - "eslint.config.js"
  - "main.js"
  - "preload.js"
  - "public/app-dialogs.js"
  - "public/app.js"
  - "public/file-panel.js"
  - "public/header-controls.js"
  - "public/process-exit.js"
  - "public/session-activity-dom.js"
  - "public/style.css"
  - "public/terminal-manager.js"
  - "public/window-strip.js"
  - "src/main/app/session-exit.js"
  - "src/main/app/unsaved-guard.js"
  - "src/main/app/window-frame.js"
  - "src/main/app/window-theme.js"
  - "src/main/terminals/pty-ops.js"
---

# Context: window-frame

**Purpose**: the window has no system title bar and no Electron menu bar. Its
first row is a strip the app draws: the sidebar's row of tabs, which carries the
menu button, the tabs, the drag region, and, on Windows and Linux, the window
controls drawn over the top-right corner. The top header of whatever the main
area shows (terminal, grid, settings, stats, transcript, file viewers) extends
the same strip across the rest of the window.

## Key files

| File | Role |
|---|---|
| `src/main/app/window-frame.js` | `windowFrameOptions(platform)` (the `BrowserWindow` options), `applicationMenuTemplate(appName, { onWhatsNew, onQuit, platform })` (the menu; Help → What's new calls `onWhatsNew`, see `docs/changelog.md`; Quit/Exit calls `onQuit`, see "Closing the window"), `KEYBOARD_ROLES`, `STRIP_HEIGHT`, `zoomKey()` and `nextZoomLevel()` (the zoom keys), `menuPopupPoint()` (where the menu button pops the menu up). |
| `src/main/app/window-theme.js` | `installWindowTheme()`: the theme palette for the overlay and the window background, refreshed on a saved theme or an OS change. See [theme.md](theme.md). |
| `main.js` | Spreads `windowFrameOptions(process.platform)` into the `BrowserWindow`; `buildMenu()` installs the template; the `popup-app-menu` IPC opens it under the menu button. |
| `preload.js` | `window.api.popupAppMenu(x, y)`. |
| `public/window-strip.js` | Marks `<body>` with `window-frameless`, `platform-<os>` and, while full screen, `window-full-screen`; wires `#app-menu-btn`. Dual-mode: a classic `<script>`, `require()`-d by the test. |
| `public/style.css` | The "WINDOW STRIP" section: drag regions, the insets that keep content out from under the controls, the `no-drag` exemptions. |
| `test/window-frame.test.js` | Pins the menu roles, the menu installation, the frame options and the CSS contract. |
| `public/header-controls.js` | `HEADER_CONTROLS` (the session header's row, in order), `placeHeaderControl()`, `createHeaderToggle()`, `setHeaderToggle()`. Dual-mode, `require()`-d by `test/header-controls.test.js`. |

## The frame options, per platform

Appearance adds a palette override before BrowserWindow construction and refreshes
the background/caption overlay on saved theme or OS changes. The geometry stays
in `src/main/app/window-frame.js`; the palette controller is `src/main/app/window-theme.js`. See [theme.md](theme.md).

| Platform | Options | Controls |
|---|---|---|
| Windows | `titleBarStyle: 'hidden'`, `titleBarOverlay` | Native caption buttons drawn by Electron over the top-right corner, in the system order (minimise, maximise, close), with Snap Layouts on the maximise button. |
| Linux | `titleBarStyle: 'hidden'`, `titleBarOverlay` | Electron's `OpaqueFrameView` draws minimise, maximise, close at the top-right. The order is fixed in Electron and does not follow `org.gnome.desktop.wm.preferences button-layout`. |
| macOS | `titleBarStyle: 'hidden'`, `trafficLightPosition` | The system traffic lights, moved to sit vertically centred in the strip. |

The overlay's height is `STRIP_HEIGHT` (32 DIP) and its colour matches
`--surface-chrome` (`STRIP_COLOR` in the frame options, then the theme
palette's `color` through `setTitleBarOverlay`), so it reads as part of the strip. `--strip-height` in
`style.css` equals `STRIP_HEIGHT`, and the test holds that. The two units
differ under zoom: the overlay stays 32 DIP, while 32 CSS px shrink below
100 %. The strip and the headers therefore take
`--strip-min-height: max(var(--strip-height), env(titlebar-area-height, 0px))`.
`env(titlebar-area-height)` is the overlay's height in CSS px, so it grows as
the zoom shrinks (measured on Linux, Electron 41: 46.98 CSS px at factor 0.69,
39 at 0.83, 32 at 1, 23 at 1.44), and the strip is never shorter than the
controls. Above 100 % the strip keeps its 32 CSS px and is taller than the
controls. On macOS and in full screen the variable is undefined and the strip is
`--strip-height`.

## Preventing focus from scrolling the app container

`#app-container` shares the body's height with the fixed-height status bar.
Its descendants use container-relative heights rather than `100vh`, which
would extend below the available space. The container uses `overflow: clip`:
unlike `hidden`, it cannot become a scroll container when `focus()` or
`scrollIntoView()` targets content below the fold. This keeps the whole
interface from sliding up under the title bar (#1204).

`test/app-container-viewport-height-css.test.js` checks descendant heights,
the status bar boundary, and the computed overflow parsed from the shipped
CSS. jsdom does not model layout scrolling (zero geometry and no
`scrollIntoView` in the local probe), so the overflow assertion protects the
CSS contract; it does not verify browser focus scrolling. No existing e2e
journey directly exercises this container scrolling boundary.

## Keeping content out from under the controls

The controls cover the window's top-right corner. The renderer learns their
size through the Window Controls Overlay CSS environment variables:

```css
--strip-inset-right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw));
```

The variables are in CSS pixels, so the inset follows the zoom level. They
are undefined on macOS and when the window is full screen (the overlay hides
its buttons then), and the fallback makes the inset 0. Every header that can be
the top row of the main area gets `padding-right: calc(16px + var(--strip-inset-right))`.
A new view whose first row reaches the top of `#main` must be added to that
selector list, or its right-hand buttons will sit under the controls.

On macOS the traffic lights cover the top-left corner instead:
`--strip-inset-left` is 72px there, the sidebar strip is padded by it, and, when
the sidebar is collapsed to its 42px column, the main headers take the
remainder and the expand button moves below the strip. `window-full-screen`
resets both insets, because the traffic lights leave with the title bar.

A `.terminal-container` starts at the top of `#terminals`, never above it (its top padding is 3px, the gap the old `-5px` inset left): a negative top inset would put the container under the controls below 100 % zoom, where the header is only as tall as the overlay. The grid card keeps its own `top: -5px`, which sits under no window control.

## Drag regions

`-webkit-app-region: drag` is on `#sidebar-tabs`, on the collapsed sidebar
column (the only piece of the strip left when the sidebar is hidden), and on
the main-area headers listed above. Chromium subtracts `no-drag` boxes from
`drag` boxes whatever their stacking order, so an element that is not `no-drag`
inside a drag region never receives the mouse. `no-drag` is therefore set on:

- every interactive element: `button, input, select, textarea, a, [role="button"], [contenteditable]`;
- the text a user copies from a header, or whose `title` tooltip must show (the
  renderer gets no hover inside a drag region): `#terminal-header-status`,
  `#terminal-header-id`,
  every session-header control (`#terminal-header-session [data-header-kind]`),
  `#jsonl-viewer-session-id`, `.viewer-toolbar-path`, `#agents-viewer-header label`;
- every overlay that can open over the strip: `.new-session-popover`,
  `.terminal-context-menu`, `.new-session-overlay`, `.add-project-overlay`, `.whats-new-overlay`, `.modal-overlay`,
  `.jsonl-screenshot-fullscreen`, `#update-toast`, `.restore-toast`. A new
  popover, menu or dialog that can reach the top 32 pixels belongs in this list.

A clickable element that is none of these (a `div` or `span` with a click
listener) placed in a drag region needs `no-drag` of its own.

## The session header's controls

Immediately after `#terminal-header-info`, `#terminal-header-session` holds
Refresh, Send to background, Stop, Detach, Sandbox and IDE Emulation, in that order. The action ids,
disabled logic, red Stop styling and divider are retained. The indicators are
state only: coloured dots and words, with tooltips and no click action.
`HEADER_CONTROLS` declares this order; `placeHeaderControl` inserts a declared
control and refuses unknown ids. No tool toggle lives in the header.

Changes, the conditional Diff, Touched and Shell are in `#tool-bar`, outside
the strip, below the header and after the file panel. Their shared creation
primitive is `createHeaderToggle`, exported by the bar as the same function
object `createToolToggle`. See [tool-bar.md](tool-bar.md) for ownership,
shortcuts, focus, Diff parking and overflow.

The header aligns from the left, the info group shrinks without taking spare
space, and the name has a `30vw` maximum. Refresh remains beside the session
id while the header's right part stays a drag area with the overlay inset.

The session state sits before `#terminal-header-name` in the shared 6 px
`#terminal-header-status.session-icon` slot, with no visible text. Its 8 px
top, bottom and left margins cover the largest shared blur or spread inside
the clipping name containers. It is in the no-drag list so its tooltip shows.

`updateTerminalHeader` (`app.js`) calls `paintTerminalHeaderStatus` (`public/session-activity-dom.js`) to put the
shared activity and ranked lifecycle in the slot's `title` and `aria-label`
(`role="img"`). `lifecycleLabel` in `public/process-exit.js` includes Open here,
attachment and location, known job outcomes, recorded exits and unknown
liveness. See [session-state.md](session-state.md) for the projection rules.

`process-exited` carries the exit code, the signal's name and whether a Stop
was asked for: main turns node-pty's signal number into a name with
`ptyExitSignalName()` (`src/main/terminals/pty-ops.js`), and the `stop-session` and
`remote-stop-session` handlers set `session.stopRequested` before they signal
the process. `openSession` forgets the previous exit before it awaits
`openTerminal`'s answer, so an exit that arrives while the relaunch is still
opening (a pre-launch command that fails at once) is kept.
The renderer records the last exit per session (`noteSessionExit`) and forgets
it when the poll sees the process running again, before `openSession`
relaunches the session, and in `destroySession`, so a relaunch never shows the
exit of the process before it. The session's and the panel shell's exit banners
use the same wording (`exitBannerPhrase`): `session stopped`,
`session killed (SIGKILL)`, `shell exited (code 1)`, dim for a Stop or an exit
with 0 and yellow otherwise.

The header's vertical padding is 2 px around the 26 px buttons, so its content
(31 px with the border) stays under `--strip-min-height` and the header is
exactly as tall as the sidebar's strip. `test/header-controls.test.js` pins
that arithmetic.

The terminal container starts at the header's bottom, so the header's height
decides how many rows fit. When the file panel opens or closes,
`refitActiveTerminal` (`file-panel.js`) refits the session terminal with
`safeFit`, the same clamped fit the container's ResizeObserver applies (see
`clampRowsToContentBox` in `terminal-manager.js`). A raw `FitAddon.fit()` there
counts the container's vertical padding as drawable space: whenever the
container's height modulo the cell height is under that padding, the terminal
is resized to N+1 rows, then back to N by the observer, and a resize while the
panel shell's WebGL context comes up leaves the session terminal painted blank
until its next refresh.

## What the platform does with the drag region

A drag region is a caption area (`HTCAPTION`) to the window manager, so the
behaviours a title bar gives come with it:

- **Double-click** maximises and restores. On Linux, Chromium applies the
  desktop's own setting (`action-double-click-titlebar`); on Windows and
  macOS it is the system's caption behaviour. There is no renderer handler: the
  renderer does not receive mouse events inside a drag region.
- **Right-click** opens the system window menu on Windows and on Linux
  (Chromium asks the compositor for it). `Alt`+`Space` is handled by Windows
  itself and, on GNOME, by the shell's `activate-window-menu` binding.
- **Resizing** from the edges: on Linux the frame view keeps a resize border
  around the window (Wayland reports it in `outerWidth`/`outerHeight`: a
  restored window measures 44 pixels larger than its content, 22 per side);
  Windows keeps its native resize frame; macOS is unchanged.

## The menu and its accelerators

The menu stays installed as the application menu (`Menu.setApplicationMenu`)
even though no platform but macOS draws it. Electron registers a menu's
accelerators with the window's focus manager in `RootView::SetMenu` before it
checks whether the window has a frame, and a frameless window simply gets no
menu bar. `setApplicationMenu(null)`, `win.setMenu(null)` or `win.removeMenu()`
would unregister every accelerator: Undo, Redo, Select All, the three zoom
levels, DevTools and Full Screen. Cut, Copy and Paste are registered with
`registerAccelerator: false` by Electron and handled by the web contents
itself, so they do not depend on the menu, but they stay in it for the menu
button.

`#app-menu-btn` opens the same menu as a popup under itself
(`Menu.popup`, coordinates scaled by the zoom factor; `menuPopupPoint()`
replaces a non-finite coordinate with 0). macOS hides the button:
the system menu bar shows the menu there.

On Windows and Linux the menu has no keyboard route: `Alt` and `F10` do not
open it, and the ☰ button opens it only when it is focused and activated. `F10`
is a terminal key (htop and mc quit on it), and a bare `Alt` tap would need
press/release tracking that `Alt`+`Tab`, `Alt`+drag and focus loss can
mistrigger, so neither is bound.

A synthetic key from `webContents.sendInputEvent` or CDP does not reach the
focus manager, so a menu accelerator cannot be exercised that way; the test
pins the menu instead.

## Zoom keys

The zoom roles' accelerators (`CommandOrControl+Plus`, `CommandOrControl+-`,
`CommandOrControl+0`) are bound to the US key positions: on an AZERTY layout
`-` and `0` are on other keys (`0` needs Shift), and the numeric keypad is never
bound. So main also reads the zoom keys itself, in the `before-input-event`
handler, through `zoomKey()` in `window-frame.js`: the character the key
produced (`+`, `=`, `-`, `0`), the physical `Digit0` key, or the keypad's
`NumpadAdd`, `NumpadSubtract` and `Numpad0`, with Ctrl (Cmd on macOS) held and
Alt not. A match is applied in steps of 0.5, as the roles do, and the event is
prevented, so neither the menu accelerator nor the terminal also receives it.
`Digit0` counts only without Shift: on AZERTY `Ctrl`+`Shift`+`à` produces `0`
and matches by its character, while on a US layout `Ctrl`+`Shift`+`0` produces
`)` and reaches the terminal as before.

The zoom roles themselves do not clamp (`webContents.zoomLevel += 0.5` in
Electron 41), and `setZoomLevel` stores any level. Blink clamps only the
applied factor, to [0.25, 5] (measured: level 10 stores 10 and renders at
factor 5; level −10 renders at 0.25), so a stored level past that range makes
the next presses in the other direction do nothing visible. `nextZoomLevel()`
clamps the level to [−7.5, 8.5], the half-level steps inside Blink's range
(factors 0.25 and 4.71).
The roles stay in the menu for the menu button.

## States the window can be in

`isMovable()`, `isResizable()`, `isMaximizable()`, `isMinimizable()` and
`isFullScreenable()` are all true: nothing in the options turns them off, and
the test forbids setting any of them to `false` in the window options. Leaving
full screen returns to the previous state (maximised or restored) with the
controls back, and the restored window keeps its saved bounds.

If the drag region were unreachable, the window manager's own bindings still
move and resize the window: `Super`+drag on GNOME, `Alt`+`F7`/`Alt`+`F8`, or
`Alt`+`Space` then Move/Size on Windows.

## Closing the window

User menu Quit (Exit on Windows), Restart to update and window close enter
one attempt in `src/main/app/session-exit.js` through `src/main/app/unsaved-guard.js`. Unsaved edits
first ask Save/Discard/Cancel. For user Quit/Exit and window close, the session
question is skipped when every inventoried row is a ready Claude session,
with no refusal, running subagent or background work reported by
`taskRegistry.background(row.id)` (including Bash tasks and `backgroundUnknown`).
The current global `restoreOnStartup` setting is read at quit time; `off`
keeps the question even if restoration was enabled at startup. The selected
mode controls restoration: automatically, after startup consent, or on click.
The decision uses the existing inventory and renderer tracking, without an
extra CLI probe. Work Switchboard cannot see in an idle session, such as a
Monitor or a session-only cron, ends with the quit. Unknown inventory, plain
terminals, panel shells, busy turns, other runtimes and any existing refusal
keep the question. A skipped question returns the same
`stop` choice as ordinary Quit, preserving the flush and restore list, and logs
the reason through `logUiNotice` as a `session-exit` action.
The skip path is unit-tested only in `test/dom-file-panel-unsaved-guard.test.js`;
there is no e2e coverage because it needs a real idle CLI descriptor.
Restart to update retains its question, including Move to background and update.
Otherwise local work asks Stop/Move/Cancel when sessions can move, or Stop/Cancel. Cancel stays
focused; Enter on Cancel, Escape, the backdrop and × cancel.
The named question replaces the generic close question and uses the existing
queued `showChoiceDialog` with danger styling and text-only names.
The title names all local work that Stop would end: "Stop <total> and <verb>?",
with "local work" when the inventory has no counts. There is no introductory
body line: unknown inventory precedes the rows, otherwise the first row or
"Move to background: …" starts the body. "Stops after moving: …" separates
remaining rows when present. Row markers use offset 0 (1 for unknown inventory),
plus one for each heading. Both DOM tests pin the exact paragraphs; the notice
log test also pins the redacted text and title.
The Move button reads "Move to background and exit/quit/close/update", or
"Move to background, stop the rest and exit/quit/close/update" when any rows stop.
The Stop description says "idle or working" and that conversations are kept for
resume only when the session count is positive. Running commands are covered in
both branches, with "it" for one item or "local work" and "them" for several items.
Moved sessions keep running; their next-start reopening follows the startup
restore setting (automatic, after Restore, on click, or none for Don't restore).
Progress asks the user to check the rows below, which can request confirmation
in a terminal. Recovery with all moves confirmed says "Switchboard stayed open."
and "Exit/Quit/Close/Update again when you are ready", with the moved count and
continued background execution. It does not promise attachment: recovery skips
entries no longer open here, and the attach operation can fail.

The inventory walks `activeSessions`, deduplicates process aliases, includes
idle and busy local sessions, plain terminals and hidden panel shells, and
excludes exited, dormant, attach, remote and daemon jobs. Attach counts and
remote aliases explain what keeps running. Missing names fall back to the
conversation label or id. Unknown inventory explicitly says it could not list
the work; it never claims an empty inventory. The Move action requires both
the main background classification (ready or busy) and renderer eligibility
checks to pass. It lists moves and stops separately, with refusal reasons,
the busy wait and running subagents that may stop. Plain terminals and panel
shells always remain on the Stop side. Unknown inventory offers no Move.

Move starts the main-owned batch with a persistent Cancel notice. Busy rows
wait at most ten minutes; reaching a permission prompt fails
immediately and cancels other unwritten rows. Written handoffs finish before
user cancellation settles. A successful row re-keys and marks its tab as a
closed background attach, preserving its position without spawning a PTY.
The final save is checked and bounded to two seconds; only confirmed jobs
are saved with `bg: true`. Stop keeps the unchecked save.

Any failed row, Cancel, failed checked save or updater error abandons the
whole exit, stops nothing, releases the renderer exit hold and recovers each
confirmed job as one attach tab. Progress says "Moving sessions to the
background." and recovery says "Switchboard stayed open." The next step
and counts follow in the body, along with visible session names. Recovery
reasons stay under Details; logs retain the short session IDs. A failed attach
keeps the background restore entry and sidebar
retry notice. A re-ask after success keeps marked tabs without attaching;
`exit-attempt-invalidated` carries `{ reask: true }` for that case. A later
Cancel recovers those tabs. Non-external upgrades wait for the batch before
renewing consent; a partial result wins over an upgrade.
Cancel accepts the original batch version after an upgrade, while checking
the current uncommitted attempt, check id, window and sender. Starting a batch
still requires the current version. A re-ask followed by Stop retains the
checked save requirement for sessions already moved.

Logoff invalidation carries `{ external: true }`; an external upgrade and
`exit-flush` also mark the batch external. They retain already confirmed marks,
drop late results, suppress late-event attach and flush unchecked. Pending
jobs remain under the old id and rely on `continued-in` on the next start.
The next renderer check clears external batch enrollments, preserving confirmed
background restore marks, so a cancelled logoff cannot suppress a later typed
`/bg` re-key, attach or Background/Stay notice. Late results of the old batch
remain external and cannot start recovery.

Menu items call an explicit `onQuit`: Quit Switchboard with Cmd+Q on macOS,
Quit with Ctrl+Q on Linux, Exit without an accelerator on Windows. The ☰ menu
uses the same item. Bare close always counts as user intent, even during the
60-second cancelled-logoff window. Closing on macOS stops the window's PTYs
but keeps the Dock app's writer/services and releases the launch gate.

An attempt binds its window, id, action, version and displayed process
generations. Repeated gestures join; close → Quit → Restart upgrades require
renewed session consent. A new, replaced or re-keyed generation before commit
asks again. Only then does the renderer flush (2-second bound) and main commit.
Committed attempts refuse interactive launches, including pending spawn
completions; scheduled admissions stay outside this path. Approved non-macOS
close carries its token through window-all-closed, and normal Quit keeps the
1500 ms drain and 250 ms worker termination bounds.

Installer failure, cancellation and invalidation revoke guard and renderer
unload approval, release the launch gate and immediately resume working-set
persistence. Windows verifies the native updater latch after invocation;
Linux false install resets it; macOS deferred fetching releases after 30 s
or error. Linux relaunch acknowledgement keeps the committed gate until exit.
The release callback clears the install bypass only for an uncommitted attempt.
Invalidating a committed attempt during macOS native window cleanup preserves
`updateInstalling`; explicit installer failure still resets it.

Untagged before-quit is external and skips only the session question; edits,
flush, no-ACK/hung escapes and bounded shutdown remain. It supersedes a pending
user choice without granting installer consent. On macOS, Dock Quit and logout
arrive untagged and can stop local sessions without the Stop question when
there are no dirty edits. JB accepted this residual on 2026-10-21; app-menu
Cmd+Q is tagged and asks. Force termination bypasses questions and flushing.
WM_CLOSE has no origin and is handled like the X button. Bootstrap and
windowless exits remain non-interactive. Scheduled children are not inventoried;
their survival across every OS exit is not guaranteed.

Windows query-session-end and session-end invalidate pending user choices,
send exit-flush and start one coalesced, bounded, non-destructive main drain.
They never veto the OS, stop services or close the database. Completion is
best effort; no renderer ACK or human choice is awaited.

### Exit handoff backend (#546, H1)

The renderer's Move action calls this main-side contract through preload.
Session inventory rows add `background: ready | busy | refused` and `reason`
(the main refusal text or null); `canBackground` still means eligible now.
Plain-terminal and panel-shell rows have neither new field. `inventory` accepts
a refusal callback `(record, id, statusOverride)` and a status reader
`(record, id)`, defaulting to `record.status`. A busy row qualifies only if the
same refusal check with idle status succeeds. Main reads the real CLI id after
a tab re-key. Confirmed background sources remain excluded by #769.

`exit-background(event, checkId, detail, ids)` accepts only the pending check's
webContents, current attempt/version, a user attempt that is not committed, and
unique session ids classified ready or busy in its current snapshot. Invalid
requests return null. The attempt enters the diagnostic `backgrounding` phase
and owns one active batch; repeated valid calls join its promise. A settled
batch releases that slot so renewed consent can move newly admitted sessions. Progress goes only
to that webContents as `exit-background-progress(attemptId, event)`.
`exit-background-cancel(event, checkId, detail)` keeps those ownership checks
but accepts an earlier version of the current attempt so upgrades preserve Cancel.

Invalidation, another window and an updater error on an update attempt abort
the current batch as user cancellation. Close → quit → update upgrades preserve
it. Logoff/session end and untagged before-quit abort all outstanding batches
as external exits, including written handoffs still settling after a previous
user cancellation or invalidation. An already aborted controller's reason is
upgraded to external and its abort event is dispatched again for that case.
An affirmative check completion also aborts outstanding batches as external
before resolving consent, including when the renderer disappears. Busy rows
cannot write after commit; written unresolved rows return `pending` immediately.
Uncommitted attempts keep the launch gate open. Neither this backend nor its
IPC stops processes, drains an update, grants consent or commits an attempt.
See [bg-agents.md](bg-agents.md#exit-handoff-batch-546-h1) for row results and
the bounded wait.

### A window that stops answering

A hung page would hold a close for good: nothing bounds a `'close'` check
before the acknowledgement, and after it the guard waits for the answer
without a limit, since a person may take their time. So the guard ends the
check as a yes and destroys the window (`win.destroy()`; a `close()` would wait
for the hung page's `beforeunload`) in two cases only:

- **Electron reports the page `unresponsive`** while the check is not
  acknowledged, or while a ping (below) waits for its answer. An acknowledged
  check with no ping out ignores it: the user may be reading the question.
  Electron does not report a page that hung before the close, since the guard
  holds the close and nothing else is waiting on the page: in CI
  (`e2e/hung-window.spec.js` with a single close, run 38070586412) the window
  was still there 60 s later. So in practice a hung page is ended by the next
  case.
- **The user closes the window again.** A close that arrives while the check
  is still not acknowledged 2.5 s after it was sent (`DEFAULT_TIMEOUT_MS`;
  `entry.overdue`) ends it; one that comes sooner, a double click on the close
  button, does nothing. Once the page has acknowledged, a close that arrives
  while the check is pending sends `unsaved-ping`; the preload answers it with
  `unsaved-pong` on the renderer's main thread (the listener is added with
  `onUnsavedCheck`), so a page that hangs cannot. Only a pong from the probed
  window's own `webContents` counts, and it marks the page responsive again.
  A ping that has gone unanswered for 1.5 s (`DEFAULT_PROBE_MS`) is overdue,
  and the next close ends the check. Neither delay destroys anything by
  itself: a page busy for 10 s survives unless the user closes it again. A
  ping that cannot be sent ends the check at once.

Only the window's own `close` event counts as a repeated close: a quit
(`before-quit`, `SIGTERM`) or an update install joining the check never pings,
so neither can be taken for the user insisting.

A check the page never acknowledged for a quit ends at the 2.5 s bound; the
window is then closed the usual way and destroyed only once Electron reports
it unresponsive or it is closed again ([viewer-panel](viewer-panel.md),
"Bounded"). Electron reports a page about 5 s after a close it has not
completed and cannot tell a busy page from a hung one, so a page still busy
about 7.5 s after the quit (the 2.5 s bound, then those 5 s) is destroyed, and
its debounced working-set save is lost. The force waits for the quit to close
the window: a quit still held by another `before-quit` handler (the
ActivityWatch flush) is not cut short. `taskkill` without `/F` sends a close and gets the question like
any close; `taskkill /F` (and an installer that escalates to it) ends the
process without the quit cleanup, as it did before.

Cancel on the close question or on the unsaved-edits dialog gives the focus
back to the element that had it (`returnFocus`), usually the terminal.

### A native dialog pauses the bounds

A native `alert()`, `confirm()` or `prompt()` blocks the page's main thread
until it is answered, and the preload's listeners run on that thread, so a page
showing one can neither acknowledge a check nor answer a ping. The check's own
path shows none (the close question and the unsaved-edits dialog are in-page,
and their saves report failures in the dialog), and since #589 no renderer code
does either: every question goes through `public/app-dialogs.js`
(`appConfirm`, `appAlert`; see [app-dialogs.md](app-dialogs.md)), and
`eslint.config.js` refuses a bare `confirm`, `alert` or `prompt`. The reporting
below stays in place for a native dialog that still reaches the page.

So the page reports them. `reportNativeDialogs` (`file-panel.js`, run by
`initFilePanel`) wraps `window.alert`, `window.confirm` and `window.prompt`
and sends `unsaved-dialog` `true` before the call and `false` after it
(`window.api.unsavedDialog`); a bare `confirm(…)` resolves to the wrapper too.
The `true` is sent before the thread blocks, so main has it before the dialog
shows. Main keeps the reporting `webContents` in a set. While it is there, a
repeated close sends no ping and ends nothing, `unresponsive` ends nothing,
and a quit check's 2.5 s bound is replaced by a 5-minute ceiling
(`DEFAULT_DIALOG_CEILING_MS`): the user can still answer the dialog, and a
quit (`SIGTERM`, a Linux or macOS logout) cannot wait for ever. When the
dialog closes, the bound that applies starts again from zero
(`entry.arm()`), and the page handles the queued check within milliseconds. A
crash or a navigation of that page clears its entry, so a dialog that never
reported its end cannot pause the bounds for good. A Windows logoff is not
affected, it approves the quit first.
