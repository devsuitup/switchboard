---
verified: a1d6d37a 2026-11-29
covers:
  - "public/style.css"
  - "public/tool-bar.js"
---

# Session tool bar

`public/tool-bar.js` declares the frozen `TOOL_BAR` (Changes, Diff, Touched,
Shell) and builds `#tool-bar` as the last child of `#terminal-split`, after the
file panel. Buttons come from `createHeaderToggle`, exported by this dual-mode
module as `createToolToggle`. Header controls are declared separately in
`HEADER_CONTROLS` (Refresh, Send to background, Stop, Detach, Sandbox, IDE
Emulation; [window-frame.md](window-frame.md), "The session header's
controls"); both declarations refuse undeclared ids.

The session header holds the status, name, PTY title, id and shell badge, then
`#terminal-header-session`; frameless, the rest is drag area. Status and both
titles share the shrinkable `#terminal-header-label`, which also clips their
gaps and the PTY separator. Both titles shrink to zero, the PTY title first;
with the header aligned left, the info group `flex: 0 1 auto` and the name
capped at `30vw`, Refresh stays beside the id. One shared label keeps the
fixed-width id inside the info group at 800 px with the 96 px Linux caption
overlay; separately shrinking titles left a floor wider than the group. Too
narrow, the header clips the status dot and keeps the id, on purpose (#515): a
22 px label floor (dot and halo) pushes the id out at 800 px with long titles,
which E4 refuses.

Stop in the header and on a grid card stops the whole conversation, like the
sidebar row's (#917): `confirmAndStopSession` resolves a tab id to its owning
merged row before the shared planner, job checks, confirmation and executor,
so the row's refusals (external processes, unknown job ownership) and remote
host routes hold. Detach stays scoped to the attached tab
(`test/conversation-controls-917.test.js`).

## Ownership and keyboard

`toolBarOwner()` requires a non-null panel owner, its open terminal, a shown
terminal area and, in grid mode, its card. Every button and shortcut goes
through it; with no owner every button is disabled and unpressed. The bar
re-syncs from `switchPanel`, session destruction, grid layout and card removal,
and a MutationObserver on the terminal area's style (Agents, Stats, Settings,
transcripts, file viewers). Detection and forking re-key the file panel state,
then activate the new id if the old session was active, then register the
terminal, then sync, so Changes stays open across a fork.

One visible enabled button is the Tab stop. Up/Down wrap; Home/End select the
edges. If the focused Diff disappears, focus goes to the first enabled button
(Changes); if every button disables, to the last owner's terminal if it still
exists, else to the visible terminal, if any.

Defaults Primary+Shift+E/D/T/S, rebindable. `setupTerminalKeyBindings` consumes
the chord before xterm writes it to the PTY and sets `_handled`, which
`handleGlobalShortcut` ignores. Keyup never acts. Agents, Grid and session
navigation bindings take precedence. An absent Diff or a missing or hidden
owner leaves the chord to the terminal. Saving shortcuts refreshes tooltips.

## Diff parking

While MCP is not off, an unanswered Diff switched away by Changes or Touched
moves to `state.parkedDiffs`, a Map keyed by `diffId`: editor DOM detached,
editor and edited text kept, no MCP response. The Diff button is hidden unless
the owner has a diff shown or parked; while one is parked it carries
`data-badge="pending"` and an accessible waiting description. Diff restores the
oldest parked proposal and its editor, stashing the current tool's edits by its
rules; each parked diff keeps its own editor and answer. Diff over a shown
unanswered diff does nothing; over an answered one it brings back the oldest
parked. Answered diffs disappear on a tool switch. Parked diffs keep arrival
order (`tab.arrival`): a diff parked by a tool switch goes back before later
arrivals.

A second MCP openDiff over a shown unanswered Diff is parked; the shown one
keeps the slot (#509). The bridge holds every pending diff in `pendingDiffs`,
answers each through its own `rpcId`, and the CLI can close any by `tab_name`,
so a queue loses nothing, whereas rejecting the replaced one would tell the CLI
the user refused an edit they never saw. Over an answered diff, openDiff
replaces it.

Ending:
- The panel close button over a tool leaves parked diffs alone; closing the
  shown Diff rejects it.
- CLI close_tab destroys that parked editor by id, closeAllDiffTabs all of
  them, without closing the shown tool or sending a second response.
- MCP off and process exit clear every parked editor and the badge without
  another answer; process exit only for an existing file panel state, never
  allocating one.
- MCP off over a shown unanswered diff marks it resolved (`tab.cliStopped`):
  Accept and Reject go and Save is off, since the bridge resolved it at
  shutdown. It stays readable, reattached when the session is shown again,
  until a tool switch (which destroys it rather than parking it, so an exited
  CLI gains no waiting badge) or close.
- A Save waiting on its Overwrite question writes nothing once the diff is
  answered, closed or ended by MCP off.

A deferred file open belongs to `tab.pendingTouchedOpen`, survives parking and
replays only when that tab ends in the slot; another diff ending neither
replays nor clears it, and closing its parked tab drops only that tab's.

The bridge sends each openDiff answer when its pending entry resolves, not in
a later continuation, so `shutdownMcpServer` resolves every pending diff before
it closes the WebSocket, while an answer can still go out. `sendResult` sends
only on an open WebSocket: a proposal still pending while the CLI is
disconnected at shutdown is resolved with nothing sent; a CLI that reconnected
gets its answer on the new connection.

Shell keeps its own lifecycle. Only Diff sets the generic
`#tool-bar [data-badge]` hook (a Shell badge is #505).

## Layout and overflow

All tool containers precede the shell handle; the shell region is last. With a
tool open, the shell keeps its clamped stored height and bottom edge.
Shell-only fills the content area, hides the handle and keeps that height for
the next tool.

The bar is 34 CSS px and never shrinks (26 px icons, 4 px padding each side)
or wraps; a short bar scrolls vertically and stays below the header. Overflow
gives up width in this order: terminal to 200, panel to 280, sidebar to 200,
then panel below 280. Only layout shrinks: inline and stored sidebar/panel
widths stay and return when the window widens. The main-area floors apply only
while the terminal area is shown; Agents and other viewers keep
`min-width: 0`. Sidebar tabs share the width with 4 px horizontal padding, so
the non-shrinking collapse button stays inside the sidebar at its 200 px floor.

`syncToolBar` mirrors terminal visibility and the panel's `open` state onto
`#main.terminal-area-shown` and `#main.file-panel-open`: at startup, through the
style observer, and synchronously from `showPanel` and `hidePanel`. Never use
`:has()` on `#main` or another terminal ancestor for these floors: every DOM
mutation then invalidates style over the terminals' subtree, a measured freeze
of about two seconds per tab switch (#541).

The six `--tool-*` variables at the start of `public/style.css` hold the bar
width, panel floor and derived offsets; `--tool-main-floor` (214) is the 200 px
terminal plus the bar less the 20 px terminal negative margin. For sidebar 340
and panel 450 the breakpoints are about 1012, 842 and 702 CSS px, within 2 px
box rounding.

## Verification

`test/tool-bar.test.js`: D0, Da1-Da3, session group and factory, owner
transitions, shortcut dispatch, roving focus. `test/tool-bar-layout.test.js`: no
`:has()` on terminal ancestors, both `#main` floors and classes, `syncToolBar`'s
class mirroring. Panel suites hold shell sizing and tool state.
`e2e/tool-bar.spec.js`: E1-E8, including the 32-case overflow matrix and width
restoration, CI only; jsdom proves neither rendered geometry nor native Tab
traversal.

E4 reapplies each short/long title pair and reads every header rectangle in one
synchronous renderer evaluation, inside a bounded `toPass` that retries the
whole check (gap at least 0 and below 24 CSS px, id and controls contained),
titles included. Separate `boundingBox()` calls (CDP `DOM.getBoxModel`) can come
from different layouts right after a resize (#1163); one `getBoundingClientRect`
pass forces a single layout. Other journeys still read boxes separately after a
resize (`geometry()` in E1/E5/E5b/E6).
