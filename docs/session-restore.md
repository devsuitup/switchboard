---
covers:
  - "public/app.js"
  - "public/restore-plan.js"
  - "public/resume-guard.js"
---

# Session Restore

Switchboard can reopen, at launch, the sessions that were open when it last
closed.

During startup, the previous run's sidebar appears greyed out and cannot be
clicked until the first current project list arrives. This snapshot does not
start any session.

## The setting

**Global Settings → General → Startup → Restore Sessions on Startup**:

| Option | Behaviour |
|---|---|
| **Don't restore** | Nothing is reopened |
| **Ask on startup** (default) | A bar asks *Restore N session(s) from last time?*, with **Restore** and **Dismiss** |
| **Restore on click** | Nothing is started; the sessions are marked in the sidebar, and each is resumed when you click it — see [Restore on click](#restore-on-click) |
| **Restore automatically** | The sessions are reopened without asking |

The setting is read at launch for restoration. Quit/Exit and window close also
read its current value: changing it to **Don't restore** keeps the exit question
even when restoration was enabled at startup.

## What is saved

Each time a session is opened or closed, Switchboard saves the open set — each
session's id and project, and which one was active — in its global settings
(`openWorkingSet`).

Attached background tabs also save their background job id. Detaching or closing
an attached tab removes it from the next saved set; other background jobs are
never added just because they exist in the Agents view.

### Background sessions

**Restore automatically** restores each saved background tab without a click.
**Ask on startup** does so only after Restore is accepted; Dismiss starts
nothing. **Restore on click** waits until the saved row is opened. **Don't
restore** starts nothing, including for the remembered active background tab.

A live worker is attached. A working, done, running or failed job proven dead is respawned as the same job,
with the same conversation and name, then attached, unless a live continuation holds it. Background restore never
opens an interactive `--resume` tab or sends `/bg`. A stopped job is not
respawned automatically: at startup it is removed from your open sessions, and one notice says how many
ended jobs were removed, with their names under **Details**. For a single job whose transcript is available
and no process holds it, that informational notice offers **Resume in background**;
the chooser also keeps **Respawn**, and cancelling it keeps the notice available.
While it carries that action, the notice stays until dismissed instead of expiring after 15 seconds.
When the notice groups two or more jobs, it has no Resume button and says
**Resume them from the Agents view** only when at least one job has a resume offer. The entry stays removed, so the notice does not
return on the next launch. Its conversation stays in the sidebar. A dead
blocked job is not respawned either: a notice that goes away by itself offers **Respawn**, which checks
worker liveness and continuations again before restarting it; a deleted, unowned continuation does not prevent
recovery.

At startup, a failed or done job (even with tasks still scheduled or queued)
that a running daemon no longer lists is also removed from your open sessions.
It is not respawned; it is reported in the same ended-jobs notice, with **Resume
in background** when available. In **Restore on click** mode, opening the row
asks what to do instead.

Otherwise, unknown worker liveness, conflicting records and a refused
respawn leave the entry saved and display the reason. Entries saved by older
versions, or with a null or invalid saved job id, are matched by their conversation id; multiple matches list the job
ids instead of choosing one. After respawn, Switchboard waits up to 15 seconds
for the job's live background descriptor. If none appears, **Respawned, not
attached** offers **Attach**, which retries attachment without respawning again.
A timed-out Respawn also blocks another Retry or Resume for up to 15 seconds while its
worker may still appear, even when transcript recovery is offered.
An attachment error displays the backend message and leaves the worker running.
If the job record no longer exists, its background entry is released and
counted in the same ended-jobs notice; a later sidebar click follows the normal resume checks, including
protection for a conversation running elsewhere. Background preparations run
two at a time, keep their saved slots while pending, and do not delay interactive
tabs or working-set saves.

The session that was active when Switchboard closed opens first and is shown as
soon as its terminal is up; the other tabs open behind it, interactive sessions
one at a time and background sessions two at a time, without taking the focus.
If that session is slow to come back (its wait is bounded to 20 seconds) or
cannot be reopened, the first tab that is ready is shown meanwhile, and the slow
one opens behind it without taking the focus. The tab order still follows the
saved order once every tab is open.

Temporary background attachment failures are retried at startup and collected
in one notice with recovery actions; it stays until dismissed when one of them
failed, and goes away by itself when every job only lost its worker. Only the first attempt may
respawn a job; every retry only attaches, so a job is never restarted twice.
While the job's state file says it is still starting, Switchboard keeps
retrying the attachment about once a second for up to 30 seconds from the first
attempt, without holding up the other tabs; if the job turns out to have
stopped, the notice offers **Respawn**. A finished job with queued
tasks first attempts recovery; after a successful respawn whose worker is
confirmed dead, its saved tab is released. Timeouts and daemon errors retain
the entry for the next launch.

#### A background session that was not restored

When a saved background session is refused (a blocked or stopped job whose
worker is gone, or one that cannot be checked), its sidebar row keeps showing
it as the newest part. If another part of the same conversation is saved too,
launch starts neither: both stay saved, and the notices name them. A part that
continued in a blocked or stopped job is also held when only that part was
saved, and when the background session disappeared or ended before it could
be restored: only your choice opens the other part. Nothing is asked at launch.

Opening the row asks **Background session not restored**, once, with:

- **Resume in background**, when the job has a usable transcript and no observed
  live process: continues from that transcript in a new background session.
- **Respawn the background session**: restarts that job and attaches to it.
  A stopped job with a dead worker keeps this choice alongside **Resume in background**.
  When it cannot be respawned, the choice reads **Try the background session
  again**. A done job with unknown worker liveness and no usable transcript offer
  keeps this retry choice; it is not offered Respawn.
- **Open "name" instead**, for each other part, with its last activity and
  whether it is older than the background session. The part is resumed as it
  is, without the background session's work. The background tab leaves the
  saved set; its job and transcript are untouched and stay in the Agents view.
- **Cancel**, which opens nothing.

If Respawn fails and opens a second recovery chooser, **Open "name" instead** still
opens the selected part once, including the row you originally clicked. Successful opens
remove the background tab from the saved set and clear its restore notice, including
choices reached through the notice's Respawn or Resume in background button. Cancelling
or failing to open the selected part retains the background entry and notice.
From a restore notice, if both parts were saved as background tabs, the selected part
attaches to its worker; if it cannot attach and you cancel its recovery chooser, both tabs
stay saved. Chosen from the row's own chooser, the part opens like any other.
A background Resume dialog refuses a job whose conversation changed after the offer;
reopen the dialog to see its current conversation.

The opened part is remembered (`chosenPart` in its saved entry, the id it was chosen over) and restored
directly at later launches. The same question appears when the background session was not in the saved
set. Clicking Resume on an ordinary finished row instead asks **Continue background
session**, without reporting a restore failure. A part chosen this way still follows its own later continuations. A row with a single part keeps the notice and its
**Respawn** button. A reload reattaches a part that is still running here, and
otherwise leaves these rows to the saved set.

### A session with no transcript yet

A session started with **+**, or one just cleared with `/clear`, has no
conversation until its first prompt: the CLI has nothing to resume, and the
index does not list it. It is saved as a *fresh* entry (`fresh: true`, with
its project and, for a CLI other than the default one, its `runtime`, so that
a Codex tab comes back as Codex). Restore waits for indexing to finish before
it treats a fresh entry as having no transcript: one whose first prompt landed
before the quit
is indexed by then and is resumed like any other session. A fresh entry that
is still not in the index then is started anew: a new session in that project,
with the project's current defaults for a new session, except that it never
creates a worktree, since the saved project path already is the folder to
start in. Once its first prompt makes it a real session, the set is saved
again with it as an ordinary entry. A session without a transcript is still
left out when it runs on a remote host, or was started as a fork or in a new
worktree: starting it anew would not give back the same thing. In **Restore on
click** mode a fresh entry not in the index is dropped instead, since that
mode starts nothing by itself and the entry has no row to click.

## Closing the app

The exit question names what will stop, such as **Stop 2 sessions and exit?**
or **Stop 1 session and close Switchboard?**.
Choose **Stop and exit** to end all listed local processes, whether idle or
working, including commands running in them. Conversations are kept for resume.
**Cancel** keeps Switchboard open. The labels follow the action you requested:
exit, quit, close or update.

Quit, Restart to update and window close can move eligible conversations to
the background before stopping the remaining local work. The dialog lists
eligible sessions under **Move to background** and the rest under **Stops after
moving**, including plain terminals and panel shells. The button reads **Move
to background and exit**, or **Move to background, stop the rest and exit**
when other local work will stop.
Switchboard waits
up to ten minutes for a working conversation to finish its turn, with Cancel
available throughout. Confirmed moves keep their tab positions and are saved
for the next start, following the startup restore setting; no attach starts
during a successful exit.

This choice checks that the saved set was read and that the final write
succeeded, with a two-second bound. A failed move or save keeps Switchboard
open, stops nothing and reattaches the confirmed moves. **Switchboard stayed
open.** gives the next step, keeps session names visible and puts failure
reasons under **Details**. A failed recovery attach remains saved for retry from the sidebar. A new process appearing
before commit renews consent without attaching the already moved sessions.
External OS exits flush unchecked and do not recover tabs. Confirmed jobs are
marked; an unresolved handoff is not saved as confirmed and is found through
the old conversation's continuation on the next start. Untagged macOS Dock
Quit and logout can bypass the session choice; force termination can bypass
the save entirely.

The open set is normally saved after a half-second delay. A confirmed exit
flushes it immediately and suppresses shutdown-driven saves, so stopping the
terminals during quit does not overwrite the saved set with an empty one.

Once a close or quit is confirmed (the window's close, ☰ → Quit, an update
install; see the unsaved-edits guard in `.ai/contexts/viewer-panel.md`), the
renderer writes the set at once, before it answers main (`flushStateForExit`
in `public/app.js`, called by the `unsaved-check` handler in
`public/file-panel.js`, bounded to 2 s; Move stays open on a failed write,
while Stop keeps its best-effort save), and stops saving it for the next 10 s. Main stops sending
`process-exited` once `before-quit` starts killing the sessions
(`appQuitting`), so the shutdown cannot record them as closed. A reload is
not an exit and does neither. A quit or close that arrives while a reload's
question is still open joins it, and main tells the renderer the question is
now an exit (`unsaved-check-reason`), so the answer still waits for the write,
and the page is not reloaded before the quit. If the page had already answered
the reload when the upgrade reaches it, it writes the set then, and main waits
for it to report the write done (`unsaved-check-reason-done`, bounded to
2.5 s, and not at all once the page has crashed) before quitting; the page
sends that report at once when it has nothing to write then. A close or quit
that arrives during that wait joins it rather than asking again.

The write keeps the saved sessions that are not open yet: those the index has
not reached, those offered by the Restore prompt and not answered, and those
the restore is still starting (`pendingRestoreEntries`). So quitting during a
cold index, before answering the prompt, or in the middle of a restore keeps
them for the next start, while a session you stopped during the restore is
left out. The saved active marker stays on its session until the restore has
opened it, and passes to the replacement of a fresh entry while that one opens. An entry still awaiting consent that you attach by hand is saved during the ask window. An exit before the saved set has even been read writes nothing.

If the exit is cancelled, invalidated or the installer fails to start, saving
resumes immediately and writes any work skipped during the exit. The 10 s
grace remains a fallback for exits that disappear without explicit invalidation.

A Windows logoff or shutdown (`query-session-end`, `session-end`) does not
ask about unsaved edits; main sends `exit-flush` instead, and the renderer
writes the set without waiting for an answer. That write is best effort:
Windows may end the app before it lands. Main also starts a coalesced, bounded,
non-destructive drain without closing the database or stopping PTYs/services.
A query expires after 60 s; user Quit, X and Restart always run their own exit
checks independently of this external approval, including within that window.

User Quit (Exit on Windows), Restart to update and window close ask about
unsaved edits first. Quit/Exit and window close then proceed without another
question when only idle Claude sessions are open, no tracked subagent or
background task is running, and the current startup restore setting is not
**Don't restore**. Switchboard saves the same restore list as ordinary Quit;
the selected mode controls whether those sessions resume automatically, after
accepting the startup question, or on click. It records why it skipped the
exit question in the log. Plain terminals, panel shells, busy turns, running
subagents, background Bash tasks and uncertain background work keep the
Stop/Cancel question. This decision relies on what Switchboard tracks. Work
it cannot see in an idle session, such as a Monitor or a session-only cron,
ends when you quit. Restart to update keeps its Stop/Move/Cancel question, including the
option to move sessions to the background. The final renderer write follows
the required approvals.
A late reload-to-exit upgrade also runs these checks before writing. On macOS, Dock Quit
and logout arrive as untagged external before-quit events: with no unsaved
edits they can stop local sessions without the Stop question. JB accepted
this residual on 2026-10-21; app-menu Cmd+Q uses the normal exit checks. Force termination bypasses
questions and flushing. Scheduled children are outside this inventory, with
no guarantee of survival across every OS exit.

## What restore does

If both initial attempts to load the project list fail, all startup restore is
deferred. Switchboard makes up to three delayed retries; a successful retry runs
startup restore, including reopening the active session and restoring the Agents
view.

When several conversations share one web-session row in the sidebar, restore
also finds saved members of that row. It reopens and saves each member under
its own id, checks that member for continuations and processes live elsewhere,
and shows its running and active state on the shared sidebar row. This applies
to both automatic restore and the startup Restore prompt.

An interactive session's process is a child of the app and ends when the app
quits. Each restored interactive Claude session is started again
with `claude --resume <id>` and the project's **current** effective settings —
permission mode, sandbox, pre-launch command and the rest — not the options of
its previous launch. Sessions reopen one after another, half a second apart.

- A session that is no longer in the index (transcript deleted, worktree
  removed) is skipped.
  Once indexing is over, a saved session that is still missing is dropped from
  the restore, the bar goes away, and a notice names it: *Restore failed for
  &lt;name&gt;: The transcript is not in the index*, with the steps to check the
  transcript, reindex and retry. It stays until dismissed.
- A session live in another process — another Switchboard, or `claude` in a
  terminal — is skipped, and a notice names it until dismissed: *Restore failed
  for &lt;name&gt;: The session is live outside this window in pid N*, with how
  to retry. It stays in the saved set, so a later start can reopen it. See
  [Launching sessions](launching-sessions.md#sessions-live-in-another-process).
- On a first launch, while the index is still being built, restore waits for
  indexing to finish; in **Ask** mode the bar says *Finishing indexing before
  restoring N session(s) from last time…*.
- Opening a session yourself while restore is running cancels the rest of it.

Reloading the renderer with a remembered active session reopens that session and
cancels the working-set planner, so it does not ask to restore or reopen the
other saved entries. A manual open also cancels held continuation retries;
an automatic remembered open does not cancel those retries.
If the saved session that was active is still missing after indexing finishes
and the projects load succeeds, reload shows the same dismissible notice as
startup restore, including when restore is off, with steps to check the
transcript, reindex and retry from the sidebar; both passes list it only once.
A new session with no transcript is not reported missing: its running terminal
is reattached, or its saved fresh entry follows the startup restore setting.
Other live terminals are reattached too. An exited terminal outside the saved
working set or a session in a hidden project is not reported missing. If the
startup projects load fails, restore waits for a successful load.

If a conversation continued under another id, restore follows its continuation
chain and saves the final id with the saved entry's project and active state.
One final id is selected automatically. A target absent from the index, the
transcripts on disk and live CLI processes is ignored when its parent has another existing
continuation. A transcript present on disk but not yet indexed still holds
restore with a waiting-for-indexing notice; held entries retry once when indexing
finishes. Its pending notice clears after the retry has run. If you opened a
session manually during indexing, the automatic retry is cancelled; if the
final reload fails twice, it cannot start. In either case, a persistent notice
names the held sessions and says **Open it from the sidebar to retry restoring**.
Their saved working-set entries are kept.
If process status cannot be checked, a missing target remains unresolved
instead of being discarded. When every continuation target is proven absent
and nothing else is unresolved, restore opens the saved part directly. A
15-second notice says that its continuation no longer exists on disk, so it
was opened as it was. Manual opening follows the same rule.
Several final ids without a valid remembered choice, a cycle or a malformed continuation record hold the saved entry
without launching it. A non-blocking notice names the held conversation and
asks you to open it from the sidebar to choose; other saved sessions continue
restoring. Automatic restore never displays a continuation confirmation dialog.

Opening a row with continuations outside that row shows one **Open which part?**
dialog. It lists the candidates and the part you clicked by name, last activity,
message count when known, and where each is running. The newest available part
is preselected; **Open** has focus and Enter opens it. **Cancel** opens nothing.
A background part without an identifiable job is disabled with its reason.
A scheduled part remains selectable and then asks **Resume anyway**.
An incomplete list says so, as does a failure to check which parts are running.
With no known candidate, a failed lookup or unresolved continuation offers
**Open as it was** or **Cancel**, with the reason. Switchboard remembers choices
across restarts when the continuation graph can be checked. It opens the chosen
part directly while it remains available and no new part appears. An unchosen
part disappearing does not ask again. If the chosen part continues linearly,
Switchboard follows it; a new branch or a vanished choice asks again. Choosing
the clicked part remembers that conversation, including its latest part.
Incomplete or failed checks never use or store a choice. If saving fails, an
error notice says so while the part still opens.

To change a remembered choice, right-click its row and select **Choose part to
open…**. The saved choice is preselected when still listed; **Cancel** keeps it.
Deleting a part removes its saved choice. After startup indexing, Switchboard
also removes choices for rows that are no longer in its cache; it keeps them
while the initial scan is incomplete.

Automatic restore holds ambiguous entries without a valid choice and never shows the chooser. Reload also
holds an ambiguous entry and shows the same dismissible notice naming it and
asking you to open it from the sidebar to choose. If restore and reload both
hold it, the notice lists it only once.
If the continuation lookup fails, reload and restore instead say that Switchboard
could not check the conversation's continuations. While an automatic retry is
scheduled, the notice says restore will retry when indexing finishes; otherwise
it asks you to open the session from the sidebar to retry checking and restoring,
without asking for a continuation choice.
A proven linear chain or same-row bridge alternative needs no choice.
Ordinary malformed lines that mention continuations, unrelated incomplete tails
and oversized records do not block opening the original session. Large transcripts
are indexed in yielded chunks without a total byte limit.

A live continuation remains a candidate even before its first transcript record
exists. A live background continuation uses the existing attach path and its final id
is saved with `bg: true`, so every later restore reattaches it while the job is
live. A saved entry without that mark still skips a session live elsewhere.

## A restored session whose CLI never connects

A restored Claude session normally connects to Switchboard's IDE bridge a few
seconds after its terminal starts (`[mcp] session=… CLI connected` in the
log). One that has not connected **60 seconds** after its terminal started is
shown as having no CLI: its sidebar icon and the terminal header icon become the
Not running dash (green while its terminal is still open here), and their
tooltip reads *No CLI connected · Open here · restarts once, when the network
is back or within 5 minutes*.

Switchboard then restarts that session once by itself: it stops its terminal
and resumes it again through the same path as a restore. The restart happens
when the window reports the network back (the `online` event), at once if the
network was reported down at any time since the terminal started and is up
again, and otherwise **5 minutes** after the session was shown as having no
CLI. The restarted session is watched again; if its CLI still does not connect,
it is shown as having no CLI once more, its tooltip now reads *stop it, then
click it to start it again*, and nothing restarts it a second time during the
same run of the app, a reload of the window included.

The restart is skipped, and Switchboard does not try it again by itself, when
the conversation's turn is running or its state is unknown, when the prompt
holds text you have not sent, when anything was sent to that terminal (your
typing or paste, a trigger, a move to the background) in the last 10 seconds
or while the restart was being decided, when a trigger or a move to the
background is writing to it, when Claude reports itself working or waiting
for an answer, when another process runs the same conversation, or when any of
these cannot be checked. Switchboard checks the prompt, Claude's state and the
connection and stops the terminal in one step, so text typed or a prompt sent
just before is never lost. A CLI that connects late, even while the restart is
being decided, clears the state and cancels the restart. A terminal that exits
on its own clears it too. If the conversation moved to a new id while the
terminal was stopping (a `/clear` or a fork), nothing is reopened; open it
from the sidebar. The reopen runs the usual check for a session live in
another process, so a conversation you resumed elsewhere meanwhile is not
reopened here.

Only sessions reopened by a restore are watched, and only those with an IDE
bridge: Codex sessions, background attaches, remote sessions, sessions started
with IDE emulation turned off and sessions you open yourself are not.

The `online` event follows the operating system's network state. On Linux a
local connection without internet access (NetworkManager's
`CONNECTED_LOCAL`) already counts as online, so the 5-minute timeout, not the
event, is what restarts the session in that case. If the network is still down
then, the restart does not help and the session stays shown as having no CLI.

## Restore on click

No Claude or Codex process is started at launch. Each saved session that is in the
index gets an outlined dot in the sidebar and stays visible there whatever the
visible-session count and age limit say. The grid starts empty, and no session
is selected, the last active one included.

- Clicking a marked session resumes it, like any other click. It stays marked
  until it is open: if it is live in another process and you decline to resume
  it, or its terminal fails to start, it is still marked and still saved. One
  whose conversation continued under another id is resumed there, and the new
  id takes its place in the saved set; if that continuation is already open,
  it is shown and the marked session is simply dropped from the saved set. A
  continuation declined or failing to start stays marked and saved under the
  new id, also when you open it before the marking has reached it. A saved
  session you click while the marking is still running is marked too until it
  is open, so it stays saved if it fails to start.
- **Don't restore**, in a marked session's right-click menu, removes it from
  the saved set without starting it. So does deleting the session.
- A marked session never clicked stays in the saved set, so the next start
  marks it again. A saved session not yet marked, because indexing has not
  reached it, is kept too when the set is saved before then.
- Opening another session does not stop the marking, which goes on until
  indexing is over.
- A project folded because its sessions are old opens when it holds a marked
  session.
- The previous/next session keys stop on marked sessions too, and resume the
  one they land on. Holding a key down skips them: the repeats cycle through
  the open sessions only, so they never resume a row of marked sessions one
  after another. The grid has no card for a marked session, so in the grid
  they skip it.
- A saved session that is a member of a merged web-session row marks that
  row. Clicking the row resumes its newest marked member, or shows the member
  already open; either way the row is open, so every member of it is dropped
  from the marked and saved sessions. A second click, or the session keys,
  while a member is still starting wait for that start: if it fails, the row's
  marked members stay marked and saved. **Don't restore** and deleting the row drop every
  marked member of it, and the session keys resume a marked member under its
  own id, or show the member already open. After a reload, a member whose row
  already has a running member is not marked, whatever its place in the saved
  set: the row is open.
- Reloading the window starts nothing. A saved session whose process is still
  running is reattached, the selected one included; the others are marked. A
  process that ends during the reload is not started again. Reattaching never
  changes the selected session, so a session you open meanwhile stays shown.
  A running member of a merged row whose reattach waited for another member you
  opened meanwhile is marked if that open fails.

Within one run of the app, going back to a session whose process still runs is
a reattach: the terminal replays its buffered output onto the same process.
