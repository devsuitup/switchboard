---
covers:
  - "public/panel-terminal.js"
  - "public/file-panel.js"
  - "public/splitter.js"
  - "public/terminal-manager.js"
  - "src/main/terminals/panel-terminal-target.js"
---

# Context: panel-terminal

**Purpose**: a shell inside the right-hand file panel, below whatever the panel
shows (Changes, Touched, MCP diff), running in the **session's own resolved
working directory** — the worktree, not the collapsed project root. User docs:
`docs/terminal.md` ("Panel shell"), `docs/changes-view.md`. The panel:
`.ai/contexts/viewer-panel.md`, `.ai/contexts/changes-view.md`.

The region sits under every tab type and survives tab switches. Decided (the
user, 2026-09-18, #300): a property of the panel — not a fourth tab, not a split
under the main terminal, not one global shell.

## Key files

| File | Role |
|---|---|
| `public/panel-terminal.js` | Region, lifecycle, per-session shell state. |
| `public/splitter.js` | `createSplitter()`. |
| `public/file-panel.js` | Four hooks: `initPanelTerminal`, `syncPanelTerminal` (from `switchPanel`), the `hidePanel` guard, `setPanelTerminalShellOnly` (from `renderTabContent`). |
| `public/tool-bar.js` | The Shell toggle (`togglePanelTerminal`). |
| `public/terminal-manager.js`, `public/grid-view.js` | The three lifted assumptions below. |
| `public/app.js` | The shell's exit; `runningSessionCount()`. |
| `src/main/terminals/panel-terminal-target.js` | cwd resolution and `isPanelShellSession`, dependency-injected like `git-changes-target.js`. |

## Main process

`open-terminal` treats `sessionOptions = {type: 'terminal', panelFor: <owner
id>}` as a panel shell. The renderer passes the owner's `projectPath` (it picks
the per-project shell profile) but never the working directory:
`resolvePanelTerminalCwd(ownerId, resolveGitChangesTarget)` resolves it in main
and overrides the spawn cwd, reusing the Changes resolver so the shell and the
Changes list can never disagree about a session's directory. The rest (profile,
spawn, `shellArgs(shell, undefined, shellExtraArgs)`) is the plain-terminal path.

**Local sessions only.** `open-terminal`'s remote branch only *attaches* to an
existing tmux target; nothing spawns a remote shell. `resolvePanelTerminalCwd`
refuses a remote target (`REMOTE_REFUSAL`, or the resolver's own error), and the
renderer shows the refusal in the region with no terminal. The wording comes
from main, so there is one; the renderer's `could not start a shell for this
session` is only the fallback for a reply without `error`. A message may name a
path (`project directory no longer exists: …`). Visibility: "The refusal".

### A panel shell is not a session

The record carries `panelFor`, read by `isPanelShellSession(session)`. It *is*
listed by `get-active-sessions`, hence in the renderer's `activePtyIds` (see
"LRU"), and is excluded wherever a live PTY stands for a session the user sees
or acts on:

| Place | Why it must skip a panel shell |
|---|---|
| `get-active-terminals` (`main.js`) | Restores plain-terminal *rows*; a shell has none. |
| `buildProjectsFromCache` (`session-cache.js`) | Injects live plain-terminal PTYs into the `get-projects` payload, which *is* the sidebar (`dedup()` copies it into `sessionMap`). An unfiltered shell becomes its own row, labelled `Terminal` (the hard-coded `summary`, not the renderer's `Shell`), and lands in `cachedAllProjects`, which `renderDefaultStatus` sums for "N sessions". |
| `layoutGridCards` (renderer) | Only *implicitly*, through the row above: it wraps every sidebar row id also in `openGridSessionIds()`, which **does** contain `panel:<owner>`. Given a row, it would move the shell into a grid card and cost it its WebGL context. `test/panel-terminal.test.js` pins both halves. |
| the missing-project remap guard (`main.js`) | Refuses a remap while sessions append to the transcripts being rewritten; a shell appends to nothing and offers nothing to stop. |
| `scheduleActiveSessionsPoll` (renderer) | A non-empty `activePtyIds` pins the poll at 3 s; one shell would cancel the 30 s idle back-off for the whole window. |
| `renderDefaultStatus` (renderer) | "N open here" would count a session with a shell twice. |

The projects worker builds that payload from `projectsSnapshot()` (`main.js`),
which copies `panelFor`; without it the worker-built payload regains the row.

**The two sides use different keys because they hold different things.** Main
holds the session object, so `isPanelShellSession` reads `panelFor`, the field
that defines a shell; its module requires nothing, so any main module imports it
without a cycle. The renderer holds only ids, so
`countSessionsWithoutPanelShells(ids)` keys on the `panel:` prefix.

Other `isPlainTerminal` readers already skip plain terminals
(`cli-session-state.js`, `session-transitions.js`, trigger and background
modules, the `!isPlainTerminal` branches of `main.js`) or are per-PTY spawn and
wiring a shell should get like any shell. The quit inventory
(`src/main/app/session-exit.js`) reads `panelFor` and counts a shell under
`panels`. The table's three main-process places are the only callers of
`isPanelShellSession`.

## The three lifted assumptions in terminal-manager.js

1. **Mount point.** `createTerminalEntry(session, opts)` appends to
   `opts.mount || terminalsEl` and adds `.panel-terminal` when `opts.panel`.
2. **The `.visible` sweeps.** Clearing `.visible` from every
   `.terminal-container` blanks a panel container on an unrelated switch. The
   sweep exists **twice** — `showSession` and `layoutGridCards`; since
   `toggleGridView` calls `showSession` only when the focused id is still open,
   leaving the grid could leave the container stripped with `panelMounted` still
   true (exemption 3 on an invisible terminal). Both are
   `.terminal-container:not(.panel-terminal)`; re-widening either turns a test
   red. `hideGridView`'s `suspendTerminalWebgl` loop **skips a mounted** shell,
   which nothing would remount to restore; an **unmounted** one is suspended
   and gets its context back in `mountPanelTerminal`. A shell's context is
   managed by the mount/unmount pair (`restoreTerminalWebgl`,
   `suspendTerminalWebgl`), not by `showSession`'s warm set (`webglWarmTouch`,
   `terminal-refresh.md`). Both halves matter: Chromium caps GL contexts at about
   16 per process (`loadTerminalWebgl`), and unmounted shells holding contexts
   would eat that headroom.
3. **Hidden-write exemption.** `isHiddenSingleViewSession()` is true for any id
   other than `activeSessionId` outside grid mode; for such a session the PTY
   data path (`handleTerminalData`) makes no `terminal.write()` call and
   accumulates the output for replay. Writes outside that path are not gated:
   `notePanelTerminalExit` writes a hidden shell's exit banner directly. A *mounted* shell is
   visible beside another session, so it is exempt — on `entry.panelMounted`,
   set by the mount/unmount pair, not `entry.panel`. The exemption is only as
   true as `panelMounted`, hence point 2. The grid branch is evaluated first. An
   **unmounted** shell accumulates and replays through `replayHiddenBuffer` on
   remount (one queue per session). Anything hiding a mounted container without
   `unmountPanelTerminal` turns the exemption into a bug, not a no-op.

## Layout

Shell opens from the right-hand tool bar. `initTouchedView` runs before
`initPanelTerminal`, so every tool precedes the handle and the region is the
last child of `#file-panel-content`. Bar placement and overflow:
[tool-bar.md](tool-bar.md).

`.terminal-container` is `position: absolute; inset: 0 20px 0 0` in `#terminals`
and does not flow, so `#panel-terminal-region` is its own positioning context
(`position: relative`, pixel height) and `.terminal-container.panel-terminal`
resets the inset to `0`. Handle and region are `display: none` until `.open`.
`syncPanelTerminal` opens the region before the new terminal is measured: under
`display: none` it measures 0×0 and the PTY is born at the 120×30 fallback.

`#panel-terminal-handle` has `margin-top: auto`: with a tab shown, the tab is the
flexible child and handle and region sit at the bottom.

**With no tab open, the region is the panel** — the state the `hidePanel` guard
exists for, where `margin-top: auto` alone leaves an empty dark block above the
shell. `renderTabContent()` calls `setPanelTerminalShellOnly(!tab)`, putting
`.shell-only` on `#file-panel-content`: the handle is `display: none` (with no
tab above, a drag could only shrink the shell back to that block) and the region
`flex: 1 1 0; min-height: 0`. The `0` basis overrides `height`, so nothing
writes a height to make this work: the desired and stored heights survive, and
opening a tab restores them. The toggle refits the shell when the class changes.

Height: `localStorage.panelTerminalHeight` (next to `filePanelWidth`), 220 px
unset; floor 80 px (`MIN_PANEL_TERMINAL_HEIGHT`); ceiling `#file-panel-content`'s
height minus the 120 px kept above (`MIN_PANEL_CONTENT_HEIGHT`) and the handle's
5 px (`PANEL_TERMINAL_HANDLE_HEIGHT`) — that height includes both. The floor
beats a lower ceiling; a content height of 0 applies none.

The ceiling applies wherever the height is *used* — drag,
`showPanelTerminalRegion` (every mount), window `resize` — since a height chosen
maximised would crush the content above on a short window. It applies **to the
display only**: no clamp writes `panelTerminalDesiredHeight`, so a transient
shrink (resize, a round trip on a short panel, devtools) gives the height back.
Besides `initPanelTerminal` reading storage, only a drag writes the desired
height, recording **what the drag asked for** (pointer target, floored), not
what was shown — so a drag stopped by the ceiling on a laptop springs back on a
large monitor, like a resize. Clamping the element's own value on resize, or
recording the shown value on a drag, would ratchet the region down to its floor
one shrink at a time.

`refitOpenTerminals()` refits only the active session in single view; the
per-entry `ResizeObserver` covers geometry at 80 ms
(`CONTAINER_RESIZE_DEBOUNCE_MS`). The splitter's commit refits the shell itself
(`refitPanelTerminal` → `safeFit`).

## Lifecycle — one shell per session

The id is **`panel:<owner session id>`**, stable rather than a fresh UUID, so
`open-terminal`'s reattach branch reattaches a shell whose renderer entry is
gone (a reload) instead of respawning it.

On an owner re-key the shell keeps its PTY id. `rekeyPanelTerminalState` moves
the owner map, `ownerSessionId`, the pending-spawn and reopen sets and the
current owner together, from `rekeySessionEnvironment` (called by
`rekeySessionTab` for every transition kind, and directly on background attach).
`panelTerminalSessionId(owner)` resolves the stored id first, so input, resize,
close and a late refusal reach the existing shell; only a new shell derives
`panel:<current owner>`. Renaming the renderer entry alone would cut it off
from main's output.

Known limit: `publishRekey` (`session-transitions.js`) moves `activeSessions`
but not `panelFor`, so after a re-key the shell's clickable paths
(`resolveTerminalPathsCwd`) resolve the old owner: cwd from its transcript, or
`no-cwd`. Input, output, resize and close are unaffected. Rewriting `panelFor`
in `publishRekey` would remove the limit.

| Event | The shell |
|---|---|
| Session switch | Kept: unmounted (`.visible` off, `panelMounted` false), output accumulates, replays in one write on return. |
| Shell button closes it | Stopped. `close-terminal` only *detaches*, so `stopSession` is explicit, or the PTY would outlive its only UI. |
| Owner's terminal destroyed (re-click of an ended session, LRU eviction, Delete, a plain terminal's shell exiting) | Stopped from `destroySession` (`applyProcessExit` destroys a plain terminal's entry at once). |
| CLI process (Claude or Codex) stopped or exited | Kept: `confirmAndStopSession` and `applyProcessExit` leave a CLI entry mounted and `closed`, so `destroySession` waits for an event above. |
| The shell exits on its own | Kept, with the banner `── shell <exit> — toggle Shell off and on for a new one ──`; off and on spawns a new one. |
| App quit | Killed by main with every PTY (`before-quit`, window `closed`). |

`applyProcessExit` (`app.js`) routes a panel shell (`isPanelTerminalSession`) to
`notePanelTerminalExit` **before** its two branches: the plain-terminal branch
keys on a `sessionMap` row, which a shell never has, so it would take the CLI
path and print "re-click this session in the sidebar" at a row that does not
exist.

`destroyPanelTerminalFor` accepts **either** id: an owner id stops its shell;
the shell's own id (what `destroySession` passes when the LRU evicts the exited
entry) is resolved to its owner by scanning the states, so the map, the Shell
button and the region never point at a dead terminal.

**Spawn races.** `openPanelTerminal` awaits `open-terminal`. A close during the
await is detected after it (`panelTerminals.get(owner) !== state`) and stops the
PTY the call created; the close's own `stopSession` hit an id main did not know
yet. A re-open waits while `panelSpawnsInFlight` holds the owner: a second
`open-terminal` for the same id lands on main's *reattach* branch and would
resurrect the shell being killed. Shell clicks in that window flip
`panelReopenAfterSpawn`. When the request fulfils and the shell was closed
meanwhile, a successful answer (`ok`) stops the PTY it created
(`stopPanelShell`, whose `stopSession` is neither returned nor awaited; main's
`stop-session` does not wait for the exit), while a refusal (`ok: false`, a
target-resolution refusal for instance) only destroys the renderer entry if one
exists. Either way, with an odd count and the panel still showing that owner,
it re-opens at once; an even count leaves it closed. Recording each click as
"open" would hand back a shell the user just closed. Nothing orders the re-open
after the old PTY's exit. If `openTerminal` rejects, only the `finally` runs:
no stop, no re-open whatever the parity, no refusal.

The `finally` clears the in-flight flag under `state.ownerSessionId`.
`rekeyPanelTerminalState` moves the flag to the new id unconditionally but
updates `state.ownerSessionId` only while the state is still registered. So
after close, then re-key, then settle (fulfilled or rejected), the new id stays
in `panelSpawnsInFlight`: later shell clicks for that session only flip
`panelReopenAfterSpawn` and never open a shell (known limitation, #1384).

Both settled-spawn branches are guarded on `panelTerminalOwnerId === owner`: a
success *or* refusal landing after a switch must not resync the panel to its
owner, or `currentPanelSessionId` would follow a session the terminal area has
left and every panel-scoped call (`refreshChanges`, the MCP indicator,
`openFileInPanel`, the Shell button) would hit the wrong one.

**The ordering rule: a shell's teardown always clears its state.**
`destroySession` on a shell's id runs `destroyPanelTerminalFor`, which deletes
the owner's state unconditionally. So `openPanelTerminal` clears a leftover
terminal *before* `panelTerminals.set`, `showPanelTerminalRefusal` destroys
*before* registering the error, and `stopPanelShell` destroys without
registering — safe because each caller has already removed the state
(`closePanelTerminal` and `destroyPanelTerminalFor` delete it;
`openPanelTerminal` calls it only once its state is no longer registered), as a
new caller must. Registering first deletes the state just written, and
`resyncPanel` closes the panel around it.

**LRU.** `lruEvictOne()` skips the active id, ids in `activePtyIds` and entries
not `closed`, so a live shell is doubly protected. The test forces the entry
`closed: true` so only the `activePtyIds` guard stands.

## The refusal

A refusal is a `panelTerminals` state with `error` and no terminal. It keeps the
panel open (`hidePanel` consults `panelTerminalIsOpen`), the only way the message
is seen: otherwise the panel is `width: 0`, `overflow: hidden`. Its tests assert
the panel and region are `.open` and the width is not `0px` **before** the
message's `display`, so a message-only assertion cannot pass on a shut panel.

It is **transient**: `unmountPanelTerminal` deletes an error state, and a
refusal arriving after the panel moved on is never registered: it describes the
click that produced it, not a standing condition. Leaving the session clears it,
one Shell click dismisses it, and it never pins the panel open for a session the
user has left.

## The third splitter

`createSplitter(handle, {axis, getSize, onDrag, onCommit})` owns what splitters
duplicate: the `dragging` class, the body cursor/`user-select` freeze, the
document listeners and their removal. Sign, clamping and persistence stay with
the caller, where splitters differ (absolute `clientX` vs. a delta;
`localStorage` vs. an async settings IPC). Callers: the shell handle and
`setupChangesListSplitter()`. The sidebar handle (`app.js`) and
`setupPanelResizeHandle()` are still hand-rolled; migrating them is a separate
refactor with no behaviour change.

## Not in scope

Remote sessions; more than one shell per session; tabs or splits in the region;
any change to the main terminal's scrollback or WebGL handling. Grid mode is not
a region feature, but its sweeps reach the shell (assumption 2).
