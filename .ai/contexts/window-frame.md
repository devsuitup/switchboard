---
verified: 62134edb 2026-11-29
covers:
  - "main.js"
  - "preload.js"
  - "public/window-strip.js"
  - "src/main/app/session-exit.js"
  - "src/main/app/unsaved-guard.js"
  - "src/main/app/window-frame.js"
---

# Context: window-frame

**Purpose**: no system title bar, no Electron menu bar. The first row is a
strip the app draws: `#sidebar-tabs` (menu button, tabs, drag region), the
main area's top header, and on Windows and Linux the window controls over the
top-right corner.

## Key files

| File | Role |
|---|---|
| `src/main/app/window-frame.js` | `windowFrameOptions(platform)`, `applicationMenuTemplate(appName, { onWhatsNew, onQuit, platform })` (What's new: `docs/changelog.md`; Quit/Exit: "Closing the window"), `KEYBOARD_ROLES`, `STRIP_HEIGHT`, `zoomKey()`, `nextZoomLevel()`, `menuPopupPoint()`. |
| `src/main/app/window-theme.js` | `installWindowTheme()`: overlay and background palette, refreshed on a saved theme or an OS change ([theme.md](theme.md)). |
| `main.js`, `preload.js` | Window options, `buildMenu()`, `popup-app-menu`, zoom keys, `before-quit`, shutdown; the preload's exit handshake. |
| `public/window-strip.js` | Body classes `window-frameless`, `platform-<os>`, `window-full-screen`; wires `#app-menu-btn`. Dual-mode. |
| `public/style.css` | Strip variables in `:root`; the "WINDOW STRIP" section. |
| `public/header-controls.js` | `HEADER_CONTROLS`, `placeHeaderControl()`, `createHeaderToggle()`, `setHeaderToggle()`. Dual-mode. |
| `src/main/app/unsaved-guard.js`, `session-exit.js` | Exit attempt, check, hung-page bounds; inventory, handoff batch. |
| `public/file-panel.js`, `public/app.js` | Renderer side: `confirmSessionExit`, `reportNativeDialogs`; `moveSessionsForExit`, `flushStateForExit`. |

## The frame options, per platform

| Platform | Options | Controls |
|---|---|---|
| Windows | `titleBarStyle: 'hidden'`, `titleBarOverlay` | Native caption buttons, Snap Layouts on maximise. |
| Linux | same | Electron's `OpaqueFrameView`, fixed order (ignores GNOME `button-layout`). |
| macOS | `titleBarStyle: 'hidden'`, `trafficLightPosition` | Traffic lights centred in the strip. |

- The overlay is `STRIP_HEIGHT` (32 DIP), coloured like `--surface-chrome` and
  `--text-muted` (test-held) so it reads as strip. The theme palette is spread
  into the `BrowserWindow` options after them, before the window is built, and
  later repaints it via `setTitleBarOverlay` (not on macOS). `--strip-height` equals `STRIP_HEIGHT`
  (test-held).
- Under zoom the overlay stays 32 DIP while 32 CSS px shrink, so the strip and
  main headers take `--strip-min-height: max(var(--strip-height),
  env(titlebar-area-height, 0px))` (the overlay's height in CSS px) and are
  never shorter than the controls; above 100 % they keep 32 CSS px. On macOS
  and in full screen the variable is undefined.

## Preventing focus from scrolling the app container

`#app-container` shares the body's height with the fixed-height status bar;
its descendants use container-relative heights, never `100vh`, which would
reach below the available space. It is `overflow: clip`: unlike `hidden`, it
cannot become a scroll container when `focus()` or `scrollIntoView()` targets
content below the fold, so the interface cannot slide up under the title bar.
`test/app-container-viewport-height-css.test.js` guards the CSS contract
(heights, status bar boundary, computed overflow); jsdom models no scrolling
and no e2e journey covers it.

## Keeping content out from under the controls

```css
--strip-inset-right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw));
```

- CSS px, so it follows the zoom; 0 on macOS and in full screen, where the
  overlay shows no buttons.
- Every header that can be the main area's top row (the `:is(…)` list in
  WINDOW STRIP: terminal, grid, agents, stats, settings, transcript, Memory and
  Activity trace toolbars) gets `padding-right: calc(16px +
  var(--strip-inset-right))`, `min-height: var(--strip-min-height)` and
  `drag`; the test requires the three lists to match. A new view whose first
  row reaches the top of `#main` must join it, or its right-hand buttons sit
  under the controls.
- macOS: the traffic lights cover the top-left. `--strip-inset-left` is 72px
  and pads `#sidebar-tabs`; with the sidebar collapsed to 42px the main headers
  take the remainder and the expand button moves below the strip.
  `window-full-screen` resets both insets: the lights leave with the title bar.
- A `.terminal-container` never starts above `#terminals` (`inset: 0 20px 0
  0`, top padding 3px): a negative top would put it under the controls below 100 % zoom, where
  the header is only as tall as the overlay (test-held). The grid card's
  `top: -5px` sits under no control.

## Drag regions

`drag` is on `#sidebar-tabs`, `#sidebar.collapsed` (the strip's only piece
with the sidebar hidden) and the main headers. Chromium subtracts `no-drag`
boxes from `drag` boxes whatever their stacking order, so an element in a drag
region that is not `no-drag` never gets the mouse. The `no-drag` rule has
three test-held lists:

- interactive elements (`button`, `input`, `select`, `textarea`, `a`,
  `[role="button"]`, `[contenteditable]`);
- header text a user copies or whose `title` must show, since a drag region
  gets no hover (`#terminal-header-status`, `#terminal-header-id`,
  `#terminal-header-session [data-header-kind]`, `#jsonl-viewer-session-id`,
  `.viewer-toolbar-path`, `#agents-viewer-header label`);
- overlays that can open over the strip (`.new-session-popover`,
  `.terminal-context-menu`, `.new-session-overlay`, `.add-project-overlay`,
  `.whats-new-overlay`, `.modal-overlay`, `.jsonl-screenshot-fullscreen`,
  `#update-toast`, `.restore-toast`). A new popover, menu or dialog that can
  reach the top 32 pixels belongs there.

A clickable `div` or `span` in a drag region needs its own `no-drag`.

## The session header's controls

- `#terminal-header-session`, after `#terminal-header-info`, holds Refresh,
  Send to background, Stop, Detach, Sandbox, IDE Emulation, in the order
  `HEADER_CONTROLS` declares. `placeHeaderControl` inserts a declared control
  before the next one present and throws on an unknown id. Stop is red with a
  divider before it; Sandbox and IDE Emulation are state only (dot, word,
  tooltip, no click).
- No tool toggle lives in the header: Changes, the conditional Diff, Touched
  and Shell are in `#tool-bar`, outside the strip ([tool-bar.md](tool-bar.md)),
  built by `createHeaderToggle`, which `tool-bar.js` exports as
  `createToolToggle`.
- Left-aligned, the info group shrinking, the name capped at `30vw`: Refresh
  stays beside the id and the right part stays a drag area.
- The state is the 6px `#terminal-header-status.session-icon` slot before the
  name, without text; its 8px top, bottom and left margins cover the largest
  shared blur or spread inside the clipping name containers. `no-drag` lets
  its tooltip show. `updateTerminalHeader` calls `paintTerminalHeaderStatus`
  (`session-activity-dom.js`) for its `title` and `aria-label` (`role="img"`),
  with `lifecycleLabel` (`process-exit.js`: Open here, attachment and location,
  job outcomes, recorded exits, unknown liveness); see
  [session-state.md](session-state.md).
- `process-exited` carries code, signal name (`ptyExitSignalName()`) and
  whether a Stop was asked: `stop-session` and `remote-stop-session` set
  `stopRequested` before signalling.
- The renderer keeps the last exit per session (`noteSessionExit`) and
  forgets it when `updateTerminalHeader` sees the active PTY running, in
  `openSession` and in `destroySession`, so a relaunch never shows the old
  process's exit. `openSession` forgets before awaiting `openTerminal`, so an
  exit during the relaunch (a pre-launch command failing at once) is kept.
- Session and panel-shell banners share `exitBannerPhrase` (`session stopped`,
  `session killed (SIGKILL)`, `shell exited (code 1)`): dim for a Stop or an
  exit with code 0 and no signal, yellow otherwise.
- 2px vertical padding around 26px buttons gives 31px with the border, under
  `--strip-min-height`, so the header is exactly the strip's height
  (`test/header-controls.test.js` pins it).
- The header's height decides how many rows fit. On file-panel open or close,
  `refitActiveTerminal` uses `safeFit`, the ResizeObserver's clamped fit
  (`clampRowsToContentBox`). Never a raw `FitAddon.fit()` there: it counts the
  vertical padding as drawable, flipping to N+1 rows and back, and a resize
  while the panel shell's WebGL context starts leaves the terminal blank until
  its next refresh.

## What the platform does with the drag region

A drag region is a caption area (`HTCAPTION`), so the window manager, not
app code, handles it: double-click maximises and restores (Linux:
`action-double-click-titlebar`; Windows and macOS: the system's caption
behaviour; the renderer gets no mouse events there); right-click opens the
system window menu on Windows and Linux (`Alt`+`Space`: Windows itself,
GNOME's `activate-window-menu`); Linux keeps a resize border, Windows its
native resize frame, macOS is unchanged.

## The menu and its accelerators

- The menu stays installed with `Menu.setApplicationMenu` though only macOS
  draws it: Electron registers its accelerators with the focus manager
  (`RootView::SetMenu`) before checking for a frame, and a frameless window
  just shows no menu bar. `setApplicationMenu(null)`, `setMenu(null)` or
  `removeMenu()` would unregister every accelerator (Undo, Redo, Select All,
  zoom, DevTools, Full Screen); the test forbids them. Cut, Copy and Paste do
  not depend on the menu (`registerAccelerator: false`) and stay for the button.
- `#app-menu-btn` pops the menu up under itself at `menuPopupPoint()` (scaled
  by the zoom factor, non-finite → 0). macOS hides it: its menu bar shows the
  menu.
- On Windows and Linux neither `Alt` nor `F10` opens the menu, only the
  focused ☰ button: `F10` is a terminal key (htop and mc quit on it), and a
  bare `Alt` tap needs press/release tracking that `Alt`+`Tab`, `Alt`+drag and
  focus loss mistrigger.
- Quit item: Quit Switchboard (Cmd+Q) on macOS, Quit (Ctrl+Q) on Linux, Exit
  (no accelerator) on Windows; it calls `onQuit`, ☰ included.
- A key from `webContents.sendInputEvent` or CDP does not reach the focus
  manager, so a menu accelerator cannot be exercised that way; the test pins
  the menu instead.

## Zoom keys

- The zoom roles' accelerators sit on US key positions: on AZERTY `-` and `0`
  are elsewhere and the keypad is never bound. So main reads them in
  `before-input-event` via `zoomKey()`: key-down, Ctrl (Cmd on macOS), no Alt,
  and the character `+`, `=`, `-`, `0`, the `Digit0` key, or `NumpadAdd`,
  `NumpadSubtract`, `Numpad0`. `Digit0` counts only without Shift: AZERTY
  `Ctrl`+`Shift`+`à` gives `0` and matches by character, US
  `Ctrl`+`Shift`+`0` gives `)` and reaches the terminal.
- A match steps 0.5 like the roles and is prevented, so neither the menu nor
  the terminal also gets it.
- `nextZoomLevel()` clamps to [−7.5, 8.5] (`ZOOM_MIN_LEVEL`,
  `ZOOM_MAX_LEVEL`), the half levels inside Blink's factor range [0.25, 5]
  (factors 0.25 and 4.71). Neither the roles nor `setZoomLevel` clamp the
  stored level and Blink clamps only the factor, so a level past the range
  would make the next presses back do nothing visible. The roles stay in the
  menu for the button.

## States the window can be in

The options never set `resizable`, `movable`, `maximizable`, `minimizable` or
`fullscreenable` to `false` (test-held); leaving full screen restores the
previous state with the controls back, and restored bounds are kept. If the
drag region were unreachable, the window manager still moves and resizes (`Super`+drag on GNOME, `Alt`+`F7`/`F8`, `Alt`+`Space` on
Windows).

## Closing the window

**Attempt.** Quit/Exit (`requestQuit`), Restart to update (`confirmQuit`) and
the window's `close` enter one attempt (`createExitAttempts`) through
`unsaved-guard.js`; an untagged `before-quit` enters as external. It binds
window, id, action (close < quit < update), version and the displayed process
generations: a same- or lower-rank gesture joins, a higher one upgrades and
re-asks consent, another window's invalidates. A bare close is always user
intent, even in the 60 s cancelled-logoff window.

**Order.** Unsaved edits (Save/Discard/Cancel), session question, renderer flush
(`EXIT_FLUSH_BOUND_MS`, 2 s), commit. A generation new, replaced or re-keyed
before commit re-asks (`{ reask: true }`), except for external attempts and
bound-ended checks. Launches stay allowed while the attempt is uncommitted
(`launchAllowed()`); a committed attempt refuses interactive launches
(`spawnPty`, `open-terminal`, remote attach, triggers), pending completions
included; schedules bypass the gate. Non-macOS close carries its token
through `window-all-closed`; Quit keeps the 1500 ms drain and 250 ms worker
bounds. macOS close stops the window's PTYs but keeps the Dock app's writer
and services and releases the gate. Cancel returns focus (`returnFocus`).

**No session question** (`confirmSessionExit`) for an external attempt or a
known inventory without local rows (only attach or remote clients), whatever
the action. For user Quit/Exit and close, never Restart to update, it is also
skipped when every row can move and is a ready Claude session with no
refusal, running subagent or `taskRegistry.background(row.id)` work (Bash
tasks, `backgroundUnknown`), and `restoreOnStartup`, read at quit time, is not
`off`; that mode restores them. No CLI probe is made, so work Switchboard
cannot see in an idle session (a Monitor, a session-only cron) ends with the
quit. A skip returns `stop`, keeping flush and restore list, and logs
`session-exit-skip` (`logUiNotice`). Only `test/dom-file-panel-unsaved-guard.test.js`
covers it; e2e would need a real idle CLI descriptor.

**The question** replaces the generic close question: `showChoiceDialog` with
`replace: true` and `closeWith` (closed by an upgrade or invalidation), danger
styling, text-only names; Stop, Cancel and Move when rows can move. Cancel
has the initial focus; Enter activates the focused button (on Cancel it
cancels, on Stop it stops, on Move it moves); Escape, the backdrop and ×
cancel. The title is `Stop <total> and <verb>?`
(`local work` without counts). A conversation row reads `"<name>"` ·
project · 8-character id (`Untitled conversation` without a name), a plain
terminal `Plain terminal` · project · id, a panel shell `Panel shell of
"<owner name, or owner id>"` · id, with no project; moves (`Move to background: …`) are
listed apart from stops (`Stops after moving: …`) with refusal reasons, busy
wait and subagents that may stop, and an unknown inventory's line comes
first; `messageParts` indices follow from offset 0 (1 with unknown inventory),
plus one per heading. Move reads `Move to background and <action>`, or `…,
stop the rest and <action>` when rows stop. The Stop line says `idle or
working` and that conversations are kept only with a positive session count,
and names running commands (`them` for several items, `it` for one or `local
work`). With moves, the body says moved sessions keep running and reopen at
the next start by the startup restore setting. The exact wording is pinned in
`test/dom-file-panel-unsaved-guard.test.js` and `test/dom-ui-notice-log.test.js`.

**Inventory** (`inventory()` over `activeSessions`): one row per PTY, aliases
deduplicated, for idle and busy local sessions, plain terminals and hidden
panel shells; exited, dormant, `backgrounded`, attach, remote and daemon
records are not rows, attach and remote ones only add counts that say what
keeps running. An unreadable snapshot is `unknown`: it says so, never claims
none, offers no Move. Move needs main's `ready`/`busy` and the renderer's
eligibility; plain terminals and panel shells always stay on the Stop side.

**Move to background** starts the main-owned batch under a persistent notice
with Cancel, asking the user to check the rows below, which can ask for
confirmation in their terminal. Busy rows wait at most ten minutes. A row
cancels the rows whose `send` has not started only when it fails before its
own `send` starts (busy timeout, `needs-answer` for a permission prompt,
`refused` for an unreadable status, or a user cancel) or when its `send`
returns `refused`; a `send` that fails otherwise (`declined`, `cancelled`,
`write-failed`, `failed`), even before `/bg` was typed, leaves the other rows
running. Started sends finish before a user cancel settles
([bg-agents.md](bg-agents.md#exit-handoff-batch-546-h1)). A success first
re-keys its tab to the new session id (`rekeySessionTab`), then marks it a
closed background attach in place (`markExitBackground`), with no PTY. The final save is
checked and bounded to 2 s, saving only confirmed jobs with `bg: true`; Stop
keeps the unchecked save. Any failed row, Cancel, failed checked save or
updater error abandons the whole exit: nothing stops, the exit hold is
released, each confirmed job is recovered as one attach tab, and the notice
says `Switchboard stayed open.` (with all moves confirmed, `<Action> again
when you are ready` and the moved count; reasons under Details, short ids in
the log). It promises no attachment: recovery skips entries no longer open,
and a failed attach keeps the restore entry and sidebar retry notice. A re-ask after success keeps marked tabs unattached; a
later Cancel recovers them, a later Stop keeps the checked save. Non-external
upgrades wait for the batch; a partial result wins over an upgrade.

**External exits.** Untagged `before-quit` skips only the session question
(edits, flush, the no-ACK and hung escapes and bounded shutdown remain) and
supersedes a pending user choice without granting installer consent. Force
termination bypasses questions and flushing; `WM_CLOSE` is a close like the
X button; bootstrap and windowless exits are non-interactive. Scheduled children are
not inventoried, and their survival across an OS exit is not guaranteed.

- Decided (JB, 2026-10-21): on macOS, Dock Quit and logout arrive untagged
  and can stop local sessions without the Stop question when no edits are
  dirty; app-menu Cmd+Q is tagged and asks.
- Windows `query-session-end`/`session-end` invalidate pending choices
  (`{ external: true }`), send `exit-flush` and start one coalesced, bounded,
  non-destructive drain; they never veto the OS, stop services or close the
  database, and await no ACK or choice. Then an untagged `before-quit` is
  approved unchecked: for 60 s after `query-session-end`, for good after
  `session-end`.
- A batch marked external (logoff, an external upgrade, `exit-flush`) keeps
  confirmed marks, drops late results, suppresses late attach and flushes
  unchecked; its pending jobs rely on `continued-in` at the next start, and
  its late results never start recovery. The next renderer
  check clears external enrollments, keeping confirmed restore marks, so a
  cancelled logoff cannot suppress a later `/bg` re-key, attach or
  Background/Stay notice.

**Updates.** Installer failure, cancellation and invalidation revoke unload
approval, release the gate and resume working-set persistence at once.
Windows checks the updater latch after `quitAndInstall()`; a false Linux
`install()` resets; macOS releases after 30 s or an error; Linux relaunch
acknowledgement keeps the gate until exit. The release callback clears
`updateInstalling` only for an uncommitted attempt, so macOS window cleanup of
a committed attempt keeps it; an installer failure still resets it.

### Exit handoff backend (#546, H1)

- Session rows add `background: ready | busy | refused` and `reason` (main's
  refusal or null); `canBackground` still means eligible now; plain and panel
  rows have neither. `inventory` takes `refusal(record, id, statusOverride)`
  and `status(record, id)`
  (default `record.status`); a busy row qualifies only if the refusal with
  status `idle` passes. Status is read by the real CLI id after a re-key.
- `exit-background(event, checkId, detail, ids)` accepts only the pending
  check's webContents, the current attempt and version, a non-external
  uncommitted attempt, and unique non-empty ids classified ready or busy;
  otherwise null. The attempt enters the `backgrounding` phase with one
  active batch: repeated calls join it, a settled one frees the slot for
  renewed consent. Progress goes only to that
  sender (`exit-background-progress`).
- `exit-background-cancel` makes the same checks but accepts an earlier
  version of the current attempt, so an upgrade keeps Cancel working.
- Invalidation, another window or an updater error on an update attempt
  abort the batch as user
  cancellation; upgrades keep it. Logoff, session end and untagged
  `before-quit` abort every outstanding batch as external, sends still
  settling after an earlier cancel included (the reason is upgraded and the
  abort dispatched again); so does an affirmative check completion, before
  consent resolves, renderer gone included. Rows still waiting therefore
  never send after commit; rows whose `send` started and has not resolved
  return `pending` at once.
- The backend never stops processes, drains an update, grants consent or
  commits.

### A window that stops answering

A hung page would hold a close for good: nothing bounds a `'close'` check
before the acknowledgement, and after it the guard waits without a limit,
since a person may take their time. So the guard ends the check as a yes and
destroys the window (`win.destroy()`; `close()` would wait for the hung
page's `beforeunload`) in two cases only:

- **Electron reports `unresponsive`** while the check is unacknowledged or a
  ping waits. An acknowledged check with no ping out ignores it: the user may
  be reading the question. Electron does not report a page that hung before
  the close, since nothing waits on it (`e2e/hung-window.spec.js`), so in
  practice the next case ends it.
- **The user closes again.** Unacknowledged, a close 2.5 s or more after the
  check (`DEFAULT_TIMEOUT_MS`, `entry.overdue`) ends it; a sooner one (a double
  click) does nothing. Acknowledged, a close sends `unsaved-ping`, which the
  preload answers with `unsaved-pong` on the renderer's main thread (listener
  added by `onUnsavedCheck`), so a hung page cannot. Only the probed window's
  own `webContents` counts, and its pong marks the page responsive. A ping
  unanswered for 1.5 s (`DEFAULT_PROBE_MS`) is overdue and the next close ends
  the check. Neither delay destroys by itself: a page busy for 10 s survives
  unless closed again. A ping that cannot be sent ends the check at once.

Only the window's own `close` counts as a repeated close: a quit
(`before-quit`, `SIGTERM`) or update install joining the check never pings, so
it cannot pass for the user insisting.

A quit or update check unacknowledged after 2.5 s ends as a yes; the window is
closed the usual way and destroyed only once Electron reports it unresponsive
(about 5 s after an uncompleted close, busy and hung alike, so a page still
busy about 7.5 s after the quit loses its debounced working-set save) or it
is closed again ([viewer-panel](viewer-panel.md), "Bounded"). The force waits
for the quit to close the window, so a quit held by another `before-quit`
handler (the ActivityWatch flush) is not cut short. `taskkill` without `/F` is
a close and asks; `/F` (or an installer escalating to it) skips quit
cleanup.

### A native dialog pauses the bounds

A native `alert()`, `confirm()` or `prompt()` blocks the page's main thread,
where the preload's listeners run, so the page can neither acknowledge nor
answer a ping. No renderer code shows one: the check's own dialogs are
in-page (their saves report failures there), questions go through `public/app-dialogs.js` ([app-dialogs.md](app-dialogs.md)),
and `eslint.config.js` refuses the three as globals or on `window`,
`globalThis`, `self`. The reporting stays for one that still reaches the page.

- `reportNativeDialogs` (`file-panel.js`, from `initFilePanel`) wraps the
  three and sends `unsaved-dialog` `true` before the call, `false` after; a
  bare `confirm(…)` hits the wrapper too. The `true` leaves before the thread
  blocks, so main has it before the dialog shows.
- Main keeps reporting `webContents` in a set. While a pending check's page is
  in it, a repeated close neither pings nor ends, `unresponsive` ends nothing,
  a close check gets no overdue mark, and a quit, update or reload check's
  2.5 s bound becomes a 5-minute ceiling (`DEFAULT_DIALOG_CEILING_MS`): the
  user can still answer, and a quit (`SIGTERM`, a Linux or macOS logout)
  cannot wait for ever. The set does not shield a window whose quit check
  already ended unanswered.
- Each report re-arms the check (`entry.arm()`), so the bound restarts from
  zero when the dialog closes. A crash or navigation clears the page's entry,
  so a dialog that never reported its end cannot pause the bounds for good.
- A Windows logoff is unaffected: it approves the quit first.

## Tests

`test/window-frame.test.js` (menu, options, CSS contract, zoom, popup point),
`test/process-exit-status.test.js`,
`test/unsaved-guard.test.js`, `test/session-exit*.test.js`, the two DOM tests
above; in a running app, `e2e/close-window.spec.js`, `e2e/hung-window.spec.js`.
