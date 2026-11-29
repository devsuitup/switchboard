---
covers:
  - "public/style.css"
  - "public/tool-bar.js"
---

# Session tool bar

Issue #506, including the shell order fix from #503.

The session header contains the status, name, PTY title, id and shell badge,
then `#terminal-header-session`: Refresh, Send to background, Stop, Detach, Sandbox and IDE Emulation.
Its remaining right side is the window drag area. Caption overlay padding is
unchanged. The info group uses `flex: 0 1 auto`, the header aligns from the
left, and the name limit is `30vw`, keeping Refresh beside the id. Both titles
can shrink to zero, and the PTY title yields first. The status and titles share
the shrinkable `#terminal-header-label` container, which clips the titles'
internal gaps and PTY separator too. The status dot shrinks with that label,
so a header too narrow for both keeps the id and clips the dot: the id wins,
on purpose (#515). A 22 px floor on the label, enough for the dot and its
halo, pushes the id out of the info group at 800 px with long titles, which
E4 refuses. This leaves the fixed-width id inside
the info group at 800 px with the 96 px Linux caption overlay; separate
shrinking titles left a fixed floor wider than the group's available space.

Stop in the terminal header and grid card stops the whole conversation, as
Stop on its sidebar row does (#917). `confirmAndStopSession` resolves a tab id
to its owning merged row before the shared planner, job checks, confirmation
and executor. External processes and unknown job ownership retain the row's
refusals; remote parts keep their host route. Detach remains scoped to the
header/card's attached tab. Coverage: `test/conversation-controls-917.test.js`.

`public/tool-bar.js` declares the frozen `TOOL_BAR` and builds
`#tool-bar` as the last child of `#terminal-split`, after the file panel.
Changes, Diff, Touched and Shell share `createHeaderToggle`; the dual-mode
module exports that same function as `createToolToggle`. Header controls are
declared separately and refuse undeclared ids.

## Ownership and keyboard

`toolBarOwner()` requires a non-null panel owner, its open terminal, a shown
terminal area, and its card in grid mode. Every button and shortcut uses that
predicate. Missing owners disable every button and clear pressed states.
`switchPanel`, session destruction and grid layout/card removal synchronize
the bar. Forking re-keys the file panel state before activating the new id,
so Changes remains open. Detection and forking activate before registering
the terminal, then synchronize the tools after registration. A MutationObserver on the terminal area's style covers hiding and
returning from Agents, Stats, Settings, transcripts and file viewers.

One visible enabled button is a Tab stop. Up/Down wrap; Home/End select the
edges. When the focused Diff disappears, focus goes to Changes; when all
buttons disable, focus returns to the last owner's terminal if it still exists.

Rebindable defaults: Primary+Shift+E/D/T/S for Changes/Diff/Touched/Shell.
`setupTerminalKeyBindings` consumes these before xterm writes to the PTY and
sets `_handled`; `handleGlobalShortcut` ignores that same event. Keyup never
acts. Existing Agents, Grid and session navigation bindings take precedence.
An absent Diff or missing/hidden owner leaves the chord to the terminal.
Saving shortcuts refreshes tooltips.

## Diff parking

An unanswered Diff switched away by Changes or Touched becomes
`state.parkedDiffs`, a Map keyed by `diffId`. Its editor DOM is detached, its editor object and edited
text retained, and no MCP response sent. The conditional Diff icon carries
`data-badge="pending"` and an accessible waiting description.

Diff restores the oldest parked tab and editor, stashing the current tool's
edits by its existing rules. A second parked diff retains its own editor and
answer. Clicking Diff over an unanswered shown diff does nothing; over an
answered diff it returns the oldest parked proposal.
Answered diffs keep their existing lifecycle and disappear on a tool switch.
The panel close button over a tool leaves a parked diff alone; closing the
shown Diff rejects it. CLI close_tab/closeAllDiffTabs clear and destroy the
parked editor by id (all parked editors for closeAllDiffTabs), without closing
the shown tool or sending a second response. MCP off and process exit clear
all parked editors and their waiting badge without sending another answer.
Switching away from a shown unanswered diff after MCP off destroys it instead
of parking it, so an exited CLI cannot acquire another waiting badge. Process
exit updates MCP only for an existing file panel state; it allocates no state.
A deferred file open belongs to `tab.pendingTouchedOpen`, survives parking,
and replays only when that tab ends in the slot. Ending another diff cannot
replay or clear it; closing its parked tab drops only that tab's deferred open.
A second MCP openDiff over a shown unanswered Diff is parked the same way and
the shown one keeps the slot (#509): the bridge holds every pending diff in
`pendingDiffs` and answers each through its own `rpcId`, and the CLI can
close any of them by `tab_name`, so a queue loses nothing, whereas rejecting
the replaced one would tell the CLI the user refused an edit they never saw.
An openDiff over an answered diff still replaces it. MCP off over a shown
unanswered diff marks it resolved (`tab.cliStopped`): Accept and Reject are
removed and Save is off, since the bridge has already answered it when it shut
down; the proposal stays readable, its editor reattached when the session is
shown again, until a tool switch or close. A diff Save waiting on its
Overwrite question writes nothing once the diff is answered, closed or ended
by MCP off. Parked diffs keep their arrival order (`tab.arrival`): a shown
diff parked by a tool switch goes back before proposals that arrived after
it. The bridge sends each openDiff answer when its pending entry is resolved,
not in a later continuation, so `shutdownMcpServer` answers every pending
diff before it closes the WebSocket.

Shell keeps its existing independent lifecycle. Its `data-badge` CSS hook
is reserved for #505; #506 never sets a shell badge.

## Layout and overflow

All tool containers precede the shell handle; the shell region is last.
With a tool open, the shell keeps its clamped stored height and bottom edge.
Shell-only fills the content area, hides the handle, and retains that height
for reopening a tool.

The non-shrinking bar is 34 CSS px: 26 px icons and 4 px padding each side.
It never wraps; a short bar scrolls vertically and stays below the header.
Overflow gives up width in this order: terminal to 200, panel to 280,
sidebar to 200, then panel below 280. Only layout shrinks: inline and stored
sidebar/panel widths stay intact and return when the window widens.
The main-area floors apply only while the terminal area is shown; Agents and
other viewers retain `min-width: 0`. Sidebar tabs share the available width
with 4 px horizontal padding, keeping the non-shrinking collapse button inside
the sidebar even at its 200 px floor.

`syncToolBar` mirrors terminal visibility and the panel's `open` state onto
`#main.terminal-area-shown` and `#main.file-panel-open`, at startup, through
the terminal area's style observer, and synchronously from `showPanel` and
`hidePanel`. Do not use `:has()` on `#main` or another terminal ancestor for
these floors: each DOM mutation invalidates style over the terminals' subtree,
which caused measured freezes of about two seconds per tab switch (#541).

The six `--tool-*` variables at the start of `public/style.css` centralize
the bar width, panel floor and derived offsets. For sidebar 340 and panel 450,
the breakpoints are approximately 1012, 842 and 702 CSS px, with 2 px box
rounding allowance. The 20 px terminal negative margin is included.

## Verification

`test/tool-bar.test.js`: D0, Da1-Da3, session group and factory, owner
transitions, shortcut dispatch and roving focus. `test/tool-bar-layout.test.js`:
no `:has()` selector on terminal ancestors, both `#main` min-width floors and
their classes, and `syncToolBar`'s class mirroring from the style observer and
the panel's open/close. Existing panel suites retain the shell sizing and tool
state regressions.
`e2e/tool-bar.spec.js`: E1-E8, including the 32-case overflow matrix and
width restoration. These Electron journeys run only in CI; local jsdom tests
do not prove rendered geometry or native Tab traversal.

E4 reapplies each short/long title pair and reads all header rectangles in one
synchronous renderer evaluation. Separate `boundingBox()` calls (CDP
`DOM.getBoxModel`) do not come from one layout: in #1163, right after the
800→1400 resize, the id came from a layout without E4's labels and Refresh from
one with them (~95 px apart), while `getBoundingClientRect` in one synchronous
pass forces a single coherent layout. A bounded `toPass` retries the complete
geometry assertions, retaining the nonnegative gap strictly below 24 CSS px
and the id/control containment checks; each retry reapplies the requested
titles. Other journeys still read boxes in separate calls after a resize
(`geometry()` in E1/E5/E5b/E6).
