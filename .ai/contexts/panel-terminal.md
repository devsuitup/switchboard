---
covers:
  - "cli-session-state.js"
  - "main.js"
  - "public/app.js"
  - "public/file-panel.js"
  - "public/grid-view.js"
  - "public/panel-terminal.js"
  - "public/splitter.js"
  - "public/terminal-manager.js"
  - "session-cache.js"
  - "session-transitions.js"
  - "src/main/changes/git-changes-target.js"
  - "src/main/terminals/panel-terminal-target.js"
  - "src/main/terminals/terminal-path-target.js"
---

# Context: panel-terminal

**Purpose**: a shell inside the right-hand file panel, below whatever the panel
is showing (Changes, Touched, MCP diff), running in the **session's own
resolved working directory** — the worktree, not the collapsed project root.
User-facing behavior: `docs/terminal.md` ("Panel shell") and
`docs/changes-view.md`. The panel itself: `.ai/contexts/viewer-panel.md` and
`.ai/contexts/changes-view.md`.

It is a property of the panel, not a fourth tab type: the region sits under
every tab type and survives tab switches. Alternatives considered and rejected
by the user: a fourth tab, a split under the main terminal, one global shell.

## Key files

| File | Role |
|---|---|
| `public/panel-terminal.js` | The region, its lifecycle, and the per-session shell state. |
| `public/splitter.js` | `createSplitter()` — the drag-handle mechanics. |
| `public/file-panel.js` | Three hooks only: build the region, sync it on session switch, keep the panel open for it. |
| `public/terminal-manager.js` | The three lifted assumptions below. |
| `public/grid-view.js` | The second `.visible` sweep, and the WebGL suspend a panel shell must sit out. |
| `public/app.js` | The shell's own exit, and the two places a live PTY is counted as a session. |
| `src/main/terminals/panel-terminal-target.js` | Main-process cwd resolution and `isPanelShellSession`, dependency-injected (same pattern as `git-changes-target.js`). |

## Main process

`open-terminal` treats `sessionOptions = {type: 'terminal', panelFor: <owner
session id>}` as a panel shell. The renderer never *supplies* a path — it has
none to supply: `resolvePanelTerminalCwd(ownerId, resolveGitChangesTarget)`
resolves it in the main process, reusing the Changes panel's resolver, so the
shell and the Changes list can never disagree about which directory a session
is in. (A refusal's message can still name a path, e.g. `project directory no
longer exists: …`; the renderer displays it, which is not the same as holding
one.) Everything downstream (shell profile, spawn, `shellArgs(shell, undefined,
extra)`) is the pre-existing plain-terminal path, unchanged.

**Local sessions only.** `open-terminal`'s remote branch only ever *attaches* to
an existing tmux target; there is no path to spawn a new remote shell.
`resolvePanelTerminalCwd` refuses a `kind: 'remote'` target and the renderer
shows that refusal in the region, with no terminal mounted. The message text
comes from the main process, so there is one wording, not two. What the refusal
has to do to be *visible* is in "The refusal" below.

### A panel shell is not a session

The spawned session carries `panelFor`, which `isPanelShellSession(session)`
reads. It *is* listed by `get-active-sessions`, which is what puts it in the
renderer's `activePtyIds` — see "LRU" below — and it is deliberately excluded
everywhere a live PTY stands for a session the user can see or act on:

| Place | Why it must skip a panel shell |
|---|---|
| `get-active-terminals` (`main.js`) | It restores plain-terminal *rows*; a panel shell has none. |
| `buildProjectsFromCache` (`session-cache.js`, main process) | It injects every live plain-terminal PTY into the `get-projects` payload so a terminal sorts among the session rows. That payload *is* the sidebar, and the renderer's `dedup()` copies it into `sessionMap` — so an unfiltered shell becomes a session row of its own, labelled `Terminal` from the hard-coded `summary` here rather than the `Shell` the renderer sets on its own object. It also lands in `cachedAllProjects`, which is what `renderDefaultStatus` sums for "N sessions". |
| `layoutGridCards` (renderer) | Only *implicitly*, and the row above is what does it. Grid mode has no panel-shell predicate: it walks the sidebar's DOM rows and wraps every id that is also in `openGridSessionIds()`, which **does** contain `panel:<owner>`. Given a row, it would move the shell's container out of `#panel-terminal-region` into a grid card and cost it the WebGL context the mount/unmount pair manages. The absent row is therefore load-bearing for a second subsystem, and `test/panel-terminal.test.js` pins both halves. |
| the missing-project remap guard (`main.js`) | It refuses a remap while sessions append to the transcripts being rewritten, and tells the user to stop them first. A shell appends to nothing and offers nothing to stop. |
| `scheduleActiveSessionsPoll` (renderer) | A non-empty `activePtyIds` pins the poll at 3 s. One open shell would cancel the 30 s idle back-off of the v0.0.33–41 perf campaign for the whole window. |
| `renderDefaultStatus` (renderer) | "N open here" would count a session with a shell twice. |

**The two sides of the exclusion use different keys, because they hold
different things.** In the main process the value is the session object, so
`isPanelShellSession(session)` (`src/main/terminals/panel-terminal-target.js`) reads `panelFor` —
the field that actually defines a panel shell. `src/main/terminals/panel-terminal-target.js`
requires nothing, so any main-process module can import it without a cycle. The
renderer holds ids and nothing else (`activePtyIds`), so
`countSessionsWithoutPanelShells(ids)` keys on the `panel:` id prefix instead.

Every other `isPlainTerminal` reader either *skips* plain terminals already
(`cli-session-state.js`, `session-transitions.js`, and the `!isPlainTerminal`
branches in `main.js`) — which excludes a shell for free — or is per-PTY spawn
and wiring behaviour in `open-terminal` that a panel shell should get exactly
like any other shell. The readers that *select* plain terminals as user-facing
sessions, or count live PTYs as sessions, are the three main-process ones named
in the table (`get-active-terminals`, `buildProjectsFromCache`, the remap
guard), and only those three call `isPanelShellSession`.

## The three lifted assumptions in terminal-manager.js

1. **Mount point.** `createTerminalEntry(session, opts)` appends to
   `opts.mount || terminalsEl` and adds `.panel-terminal` when `opts.panel`.
   With no options the behaviour is byte-for-byte what it was.
2. **The `.visible` sweeps.** `showSession` used to clear `.visible` from
   *every* `.terminal-container` in the document, which would blank a panel
   container on an unrelated session switch. **That statement exists twice** —
   the other one is `layoutGridCards` in `grid-view.js`, and it is the one that
   bites hardest: leaving the grid with nothing to restore (`toggleGridView`
   only calls `showSession` when the focused id is still open) left the panel
   container stripped with `panelMounted` still true, i.e. exemption #3 applied
   to an invisible terminal — the exact failure it exists to prevent. Both are
   now `.terminal-container:not(.panel-terminal)`, and re-widening either turns
   a test red. `hideGridView`'s blanket `suspendTerminalWebgl` is the same root
   cause, and needs both halves: it **skips a mounted** panel shell, which
   nothing would ever remount and therefore nothing would restore; an
   **unmounted** one is suspended like any other invisible terminal and gets its
   context back in `mountPanelTerminal`. The mount/unmount pair is where a panel
   shell has its equivalent of `showSession`'s
   `restoreTerminalWebgl`/`suspendTerminalWebgl`, and it needs both: Chromium
   caps GL contexts at around 16 per process (`loadTerminalWebgl`), and a shell
   is unmounted for as long as the panel follows another session, so an
   unmounted one holding a context would halve the headroom for every session
   the user has ever opened a shell on.
3. **Hidden-write exemption.** `isHiddenSingleViewSession()` returns true for
   any id that is not `activeSessionId` outside grid mode, and such a session
   gets zero `terminal.write()` calls (output accumulates for replay). A
   *mounted* panel terminal is visible next to another session's terminal, so it
   is exempt — `entry.panelMounted`, maintained by the mount/unmount pair, not
   `entry.panel`. The exemption is only ever as true as `panelMounted` is, which
   is why point 2 matters as much as this one:
   - the grid branch is evaluated first and is untouched;
   - an **unmounted** panel terminal (its owner is not the session the panel is
     showing) is hidden like anything else: it accumulates and replays through
     the existing `replayHiddenBuffer` on remount, so the accounting keeps one
     queue per session;
   - anything that can hide a mounted container without going through
     `unmountPanelTerminal` turns the exemption into a bug, not a no-op.

## Layout

Shell opens from the right-hand tool bar. `initTouchedView` runs before
`initPanelTerminal`: every tool precedes the handle, and the shell region is
always the last child. The bar stays after the file panel, below the strip.
Narrow windows shrink the terminal, then the panel to 280, then the sidebar
to 200, then the panel below 280; widths restore without storage writes. See
[tool-bar.md](tool-bar.md) for the CSS thresholds and keyboard contract.

`.terminal-container` is `position: absolute; inset: 0 20px 0 0` inside
`#terminals` (`position: relative`); it does not flow. `#panel-terminal-region`
is therefore its own positioning context (`position: relative`, explicit pixel
height) and `.terminal-container.panel-terminal` overrides the inset to `0`.
The region and its handle live at the end of `#file-panel-content`, after the
diff/changes/touched children, and are `display: none` until `.open`.

`#panel-terminal-handle` carries `margin-top: auto`, which is what pins the
handle and the region to the bottom of the panel while a tab is shown: the tab
above is the flexible child and the region is a fixed pixel height below it.

**With no tab open, the region is the panel.** That is the state the `hidePanel`
guard exists to support — every flexible child above is `display: none` — and
`margin-top: auto` alone leaves the tab area as an empty dark block with the
shell squeezed into its stored height underneath. `renderTabContent()` therefore
calls `setPanelTerminalShellOnly(!tab)`, which puts `.shell-only` on
`#file-panel-content`, and two rules key off it: the handle is `display: none`,
and the region becomes `flex: 1 1 0; min-height: 0`. The handle is hidden rather
than left in place because with no tab above it there is nothing for a drag to
give space back to — it would shrink the shell and re-create the empty block the
class exists to remove.

A `flex-basis` of `0` is what overrides the region's own `height` for layout, so
nothing writes to that height to make this work: `panelTerminalDesiredHeight`,
`localStorage.panelTerminalHeight` and the inline `style.height` all still hold
what the last drag asked for, and opening a tab again restores exactly that. The
class toggle refits the shell whenever it actually changes, since the region's
geometry changes with it.

Height persists in `localStorage.panelTerminalHeight` (alongside
`filePanelWidth`), floor 80 px, ceiling `#file-panel-content`'s height minus
the 120 px the content above keeps and the handle's own 5 px (that height
includes both, so neither can be left out of the subtraction).

The ceiling applies at every point the height is *used* — the drag,
`showPanelTerminalRegion` (every mount) and a window `resize` — because a
height chosen on a maximised window would otherwise collapse the content above
it on a short one. It applies **to the display only**:
`panelTerminalDesiredHeight` holds what the user asked for and no clamp ever
writes to it, so a transient shrink (resize, a round trip while the panel
happens to be short, devtools opening) gives the height back when the space
returns. Clamping the value already on the element instead would ratchet the
region down to its 80 px floor, one shrink at a time, with no way back but
another drag.

The only writer of the desired height is a drag, and it records **what the drag
asked for** — the pointer's target, floored — not the clamped height it was
allowed to show. That is what makes the two ways of hitting the ceiling agree:
a drag that runs into it on a laptop screen springs back on a large monitor,
exactly as a height clamped by a window resize does. Recording the displayed
value instead would re-open the ratchet through the drag.

`refitOpenTerminals()` refits only the active session in single view, and the
per-entry `ResizeObserver` covers geometry changes at an 80 ms debounce. The
splitter's own commit calls `safeFit()` on the panel terminal directly, the way
`setupPanelResizeHandle()` already calls `refitActiveTerminal()`.

## Lifecycle — one shell per session

The panel session id is **`panel:<owner session id>`**, stable per session
rather than a fresh UUID. That is what makes `open-terminal`'s existing reattach
branch do the right thing: a shell whose renderer entry is gone (a reload) is
reattached, never respawned.

When the owner is re-keyed, the shell keeps its existing main-process PTY id.
The owner map, `ownerSessionId`, pending-spawn/reopen sets and current panel owner
move together through `rekeySessionTab` for every transition kind.
`panelTerminalSessionId(owner)` first resolves that stored PTY id, so input,
resize, close and a late spawn refusal still address the existing shell. Only a
new shell derives `panel:<current owner>`; renaming an existing renderer entry
alone would disconnect it from main-process output and stop routing.

Known limit: main's panel record keeps the spawn-time owner in `panelFor`;
`publishRekey` (`session-transitions.js`) moves `activeSessions` but not that
field. After the owner is re-keyed, clickable paths in the shell
(`resolveTerminalPathsCwd`, `src/main/terminals/terminal-path-target.js`)
resolve the old owner id, which is no longer in `activeSessions`, so the cwd
comes from the old transcript's recorded working directory, and the answer is
`no-cwd` when that cannot be resolved. Input, output, resize and close are not
affected. Rewriting `panelFor` in `publishRekey` would remove the limit.

| Event | The shell |
|---|---|
| Session switch | Kept running. The container is unmounted (`.visible` off, `panelMounted` false), output accumulates, and replays in one write on return. |
| Panel shell closed (the Shell button) | Stopped. `close-terminal` only *detaches* the renderer, so `stopSession` is called explicitly — otherwise the PTY would outlive its only UI. |
| Session's terminal destroyed (re-click of an ended session, LRU eviction of a closed entry, Delete, a plain terminal's shell exiting) | Stopped with it, from `destroySession` (for a plain terminal, `applyProcessExit` destroys the entry at once). |
| CLI session's process (Claude or Codex) stopped or exited | Kept running. Stop (`confirmAndStopSession`) and `applyProcessExit` leave a CLI session's entry mounted and `closed`, so `destroySession` does not run until one of the events above. |
| The shell exits on its own | The region keeps it, with a banner naming the exit code and the Shell toggle. Toggling Shell off and on spawns a new one. |
| App quit | Killed by the main process with every other PTY (`before-quit`, and the window's `closed` handler). |

`app.js`'s `applyProcessExit` (called by the `onProcessExited` listener) routes a
panel shell to `notePanelTerminalExit` (`isPanelTerminalSession`)
**before** its two existing branches: the plain-terminal branch keys on a
`sessionMap` row, which a panel shell deliberately never has, so it would
otherwise take the CLI-session path and print "re-click this session in the
sidebar" at a row that does not exist.

`destroyPanelTerminalFor` therefore accepts **either** id shape. Called with an
owner id it stops that session's shell; called with the shell's own id — which
is what `destroySession` passes when the LRU evicts the exited entry — it finds
the owner by scanning the (at most a handful of) states and clears it, so the
map, the Shell button and the region can never be left pointing at a terminal
that no longer exists.

**Spawn races.** `openPanelTerminal` awaits `open-terminal`, and everything that
can happen during that await is handled: a close is detected after the await
(`panelTerminals.get(owner) !== state`) and stops the PTY the awaited call has
by then created, rather than trusting the `stopSession` the close already fired
against an id the main process did not know yet; and a re-open is not started
while `panelSpawnsInFlight` holds the owner, because a second `open-terminal`
for the same stable id lands on main's *reattach* branch and would resurrect
the shell the close is killing.

A Shell click inside that window is not dropped either. `togglePanelTerminal`
flips `panelReopenAfterSpawn` instead of calling `openPanelTerminal`, so the
pending intent keeps toggling with the clicks: an odd number of them re-opens
once the close has settled, an even number leaves it closed. Recording each
click as "open" would hand the user a running shell they had just asked to
close.

Both branches that answer a settled spawn are guarded on
`panelTerminalOwnerId === owner`. A reply — success *or* refusal — that lands
after the user has switched session must not touch the panel: `switchPanel`
sets `currentPanelSessionId`, so an unguarded resync pulls the panel back to a
session the terminal area has left, and every panel-scoped call
(`refreshChanges`, the MCP indicator, `openFileInPanel`, the Shell button)
addresses the wrong one until the next switch.

**The ordering rule: a shell's teardown always clears its state.**
`destroySession` on a shell's id calls `destroyPanelTerminalFor`, which resolves
that id back to its owner and deletes the owner's state — unconditionally.
There is no way to destroy the terminal and keep the registration. Three sites
depend on knowing it: `openPanelTerminal` clears a leftover terminal *before*
`panelTerminals.set`, `showPanelTerminalRefusal` destroys the terminal *before*
registering the error state, and `stopPanelShell` destroys without registering
anything — safe only because both of its callers delete the state first, which
a third caller would have to do too. Registering before tearing down deletes
the state just written, and `resyncPanel` then closes the panel around it.

## The refusal

A refusal is a state in `panelTerminals` with `error` set and no terminal. It
is what makes the panel open (`panelTerminalIsOpen` is what `hidePanel`
consults), which is the only way the message is on screen at all: without it
the panel is `width: 0`, `overflow: hidden`, and a message painted into the
region is perfectly invisible. Tests for it assert the panel is `.open` and the
region too, and that the width is not `0px`, **before** they look at the
message's own `display` — so an assertion on the message alone can no longer
pass while the panel is shut.

It is deliberately **transient**: `unmountPanelTerminal` deletes an error state
instead of unmounting it, and a refusal that arrives once the panel has moved
on is not registered at all — there is nobody to read it. So the refusal
describes the click that produced it and not a standing condition. Leaving the
session clears it; one click on Shell dismisses it; it never pins the panel
open for a session the user has moved on from.

**LRU.** `lruEvictOne()` skips ids in `activePtyIds` and any entry that is not
`closed`, so a live panel shell is doubly protected: its PTY is listed by
`get-active-sessions` (which is where `activePtyIds` comes from) and its entry
is not closed. Verified by test, with the entry forced to `closed: true` so that
only the `activePtyIds` guard stands.

## The third splitter

There were two hand-rolled splitters with no shared component (the sidebar
handle in `app.js`, `setupPanelResizeHandle()` in `file-panel.js`). This is the
third, so the abstraction was extracted: `createSplitter(handle, {axis, getSize,
onDrag, onCommit})` in `public/splitter.js`. It owns the parts that were
duplicated verbatim — the `dragging` class, the body cursor/`user-select`
freeze, the document-level move/up listeners and their removal — and leaves the
sign convention, clamping and persistence to the caller, because that is where
the three genuinely differ (absolute `clientX` vs. a delta; `localStorage` vs.
an async settings IPC).

The two existing splitters are **not** migrated in this change. Extracting the
helper on the third occurrence is the point; rewriting two working, differently
persisted splitters is a separate, independently reviewable refactor with no
behaviour change to show for it — and `file-panel.js` is concurrently edited on
another branch, where a rewritten `setupPanelResizeHandle()` would be a rebase
conflict bought for nothing. They are the helper's next callers. A later
splitter uses it already: the Changes list/editor splitter,
`setupChangesListSplitter()` in `file-panel.js` (#302).

## Not in scope

Remote sessions; more than one shell per session; tabs or splits inside the
region; any change to the main terminal's scrollback budget or WebGL handling.

Grid mode is not a feature of the region either — the panel is a single-session
view and the region follows it — but "out of scope" does not mean "unaffected":
the grid's own `.visible` and WebGL sweeps run over `openSessions`, which
contains the panel shell, so both had to learn about it (see assumption 2).
