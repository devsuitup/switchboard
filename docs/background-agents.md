---
covers:
  - "public/agents-view.js"
  - "sidebar-bg-sessions.js"
  - "src/main/app/session-exit.js"
  - "src/main/bg-agents/*.js"
---

# Background agents

![The Agents view grouped by state](../build/screenshot-agents.png)

The Agents view is Switchboard's replacement for the `claude agents` TUI: it
lists the sessions the Claude CLI daemon runs in the background
(`claude --bg`) and the interactive `claude` sessions running outside this
Switchboard, and acts on them without a terminal.

## Restoring saved background tabs

After a restart or reboot, startup restore reopens only background jobs whose
attach tabs were saved, including tabs opened from the Agents view: a live
worker is attached, a dead working, done, running or failed job is respawned as
the same job and then attached, and a dead blocked or stopped job is never
restarted automatically: a blocked job's notice offers **Respawn**, and a
stopped job is removed from your open sessions and counted in one informational notice.
That notice offers **Resume in background** when its transcript is available and no
process holds it; the recovery chooser also keeps **Respawn**. A notice with this action stays
after cancelling the chooser. A successful resume or a refusal because the conversation
changed removes that job from the notice; reopen recovery from the sidebar or Agents
for a fresh offer. Other jobs in the notice remain. The notice does not return
on the next launch. The restore modes,
notices, retries and recovery actions are described in
[Session Restore — Background sessions](session-restore.md#background-sessions).

## Resume from a failed, stopped or done job

A failed, stopped or done job with no observed live process and an existing transcript
has a **Resume in background** action in Agents and on its sidebar row. It is also
offered when startup restore refuses with "worker liveness unknown — not respawned",
and after Respawn fails, regardless of the CLI error text. A stopped job whose worker
is confirmed dead also offers recovery at startup. Done jobs with a dead worker keep
their automatic Respawn behavior; if that fails, the transcript recovery is offered.
There is one startup exception: a Done job with unknown worker liveness and valid
terminal task evidence (all tasks finished, none in flight or queued) is silently
removed from the open sessions before recovery is considered, even if it has a
transcript or a recorded replacement. A Failed job, or any other Done job (session
crons included), is also removed at startup when a running daemon no longer lists
its worker; the ended-jobs notice keeps the recovery offer and nothing is respawned.

This **continues from this job's transcript in a new background session**. It creates
new job and session IDs. The chooser puts this transcript before older conversation
parts. For a stopped job with a dead worker, **Respawn the background session** is
also offered. Without a usable transcript, startup keeps the ordinary refusal and
recovery choices. A missing transcript or project directory prevents transcript recovery.
The saved permission mode, model and base name are retained; a generated " (n)"
collision suffix is removed from the name. `--dangerously-skip-permissions`, `--agent`
and `--add-dir` are not carried into the resumed job.

After success, the old row shows **Resumed as <name/id>**, clears its old error detail
and stops offering another resume. This link survives a Switchboard restart. Respawn
warns before creating another copy. At startup, the old entry with no live worker is removed
from your open sessions, with a notice naming the new job, so its old restore refusal does
not come back. The link is removed when either job disappears.
Use Attach on the new job in Agents. Startup never launches this fallback automatically.
A failed background resume reports its own error and does not delay a subsequent Respawn.
A timed-out Respawn keeps its duplicate protection for 15 seconds, even if it offers
transcript recovery: immediate Retry or Resume cannot start another copy while its
worker may still be appearing. Check the Agents view before trying again. A Respawn that
never started (missing CLI, spawn failure or unconfigured runner) reports its error
without that delay, including Respawn again on an already-resumed job.
If the job record changes outside Switchboard, its resume offer follows the refreshed record.
A dialog already open remains tied to the conversation it showed: if that conversation
changes, Switchboard refuses the action and asks you to reopen the dialog. If its
transcript or project directory has disappeared, the refusal names that missing resource.
Choosing another conversation part after a failed Respawn, including from the notice's
Respawn button, opens that part without restarting the held background job. After the
part opens successfully, the background tab leaves the saved set and its restore
notice disappears; the background job and transcript stay in Agents.

### A session resumed outside Switchboard

`claude --bg --resume <session> --name <name>` also starts a new job and session; the
daemon records the session it copied. Switchboard treats that new job like one it
resumed itself:

- the old job's row shows **Resumed as <name/id>**, stops offering another resume and
  warns before Respawn;
- the old session's pin, name and archive state are copied to the new session once,
  except a pin, name or archive state you already set on the new session. Later changes on
  either session stay on that session, across restarts;
- when the same session was resumed more than once, the most recently created copy is the one
  shown;
- while the new job has a live worker, the old row has an **Attach** button that opens
  it, even before its first prompt, when it has no row of its own yet;
- at startup, an open tab of the old job is replaced by an attach to the new job when that
  job's worker is live.

## Opening it

The people icon in the sidebar's filter row, or `Ctrl+Shift+A` (`Cmd+Shift+A`
on macOS; [rebindable](keyboard-shortcuts.md)). The same toggle closes it and
brings back whatever was there: the grid, the active session, or the
placeholder. Opening any other view (Agent Files, Settings, the
grid, Stats) closes it. Whether the view is open is remembered across
restarts.

## The list

One row per background job or external interactive session: an activity glyph shared with the sidebar — an animated
spinner during a turn, a static spinner for background tasks at the prompt,
an orange hollow ring while waiting (including blocked idle jobs), a blinking orange
LED with a halo for Needs your attention, a blue dot for a response ready, a green dot for a session open
in one of Switchboard's own tabs (an attach tab included) at rest, or a dim grey
dot when finished — its name, its `--agent`, its state emoji and job state (see the
table below), its directory, and its age. Every state column uses Title Case,
without the raw descriptor status: Active, Blocked, Idle, Done, Stopped, Failed,
External, Unknown or Stale. Screen readers announce the activity glyph's status.
Active and blocked jobs and external interactive sessions come first, newest
first. **Finished** shows or hides `done`, `stopped` and `failed` sessions;
the choice is remembered. The header counts `running` and `finished` background
sessions, then `N external` when the list holds external sessions (these are
always shown once identified). While the app cannot read the process list, at
start-up or when Windows is slow or unable to list processes, sessions it cannot
yet identify as its own or external are left out of the Agents view. External
sessions appear once a read succeeds, so they can appear a moment later; sessions
in Switchboard's own tabs stay out of the list. The list refreshes when the daemon's files change,
and is re-read from the CLI every 30 seconds while the view is open.

**Group**, next to Finished, splits the list into sections with a header
each (its name and how many rows it holds):

- **State** (the default): Active, Blocked, Idle, Done, Stopped, Failed, then
  External for the interactive sessions running outside Switchboard, then
  Unknown and Stale. Each header starts with the state's emoji.
- **None**: one flat list.
- **Project**: one section per project, named after its folder (hover the
  header for the full path; two projects with the same folder name show
  their parent folder too). All the worktrees of one git project — the
  `.claude/worktrees/<name>` ones as well as any `git worktree add`
  directory, and any subdirectory of them — fall under the project's main
  checkout. A directory that is not in a git repository is its own project.
  Projects with something running come first, then the rest alphabetically;
  sessions without a directory go under No project.

**Worktrees**, next to Group (checked by default, remembered), adds a second
level in Project mode: inside a project, one smaller sub-header per worktree
with its own count — **main** for the main checkout, the worktree's folder
name for the others (hover for the full path). Sub-headers only appear for a
project whose sessions run in more than one worktree; a project that lives in
a single worktree stays a flat list under its header. Worktrees with
something running come first, then main, then the others alphabetically. The
box is greyed out in the other modes.

Click a header (or focus it and press Enter or Space) to fold its section:
the header keeps its name and count, its rows are hidden; folding a project
hides its worktree sub-sections too. The arrow at the start of the header
shows which sections are folded. It works in every grouping, each grouping
remembers its own folded sections, and they stay folded across refreshes and
restarts. A selected session in a folded section stays selected.

Rows keep their usual order inside a section, the Finished filter applies
first (a section left empty is not shown), and the choice is remembered.

A job is in one of six states: `working`, `blocked` (live, waiting for
input), `running` (written by Respawn), `done`, `stopped` or `failed` (ended
in error). `working` and `blocked` count as hosted. A `running` job counts as
hosted only with a live background descriptor or a worker proven live, and
then reads Idle; without that evidence it reads Unknown, or the state the
CLI list reports. A done job with a matching live background descriptor
also stays hosted: an idle descriptor displays Idle, busy groups under Active
unless the turn is known closed, and a waiting dialog blinks for attention under Active.
Descriptor-free done is finished; stopped
and failed are always unhosted. A finished job without a live descriptor has
the activity tooltip Not running, in Agents, the sidebar and the grid. Without
a terminal job state or a live descriptor, it reads Liveness unknown: missing
files alone do not establish that a process has ended.

A blocked job has parked itself, for example during a quota pause or while
awaiting your go-ahead. Its live session descriptor determines what the sidebar,
grid and Agents view show: busy supplies Working unless the turn is known closed
and groups under Active; a waiting dialog blinks for attention, and idle keeps the orange waiting ring
and Blocked label. A separate attention notification also makes it blink.
These display rules reverse #728; hosting and the available actions still
follow the job's lifecycle.

The same emoji marks a state in the State headers and at the start of every
row's state column, whatever the grouping:

| Emoji | State |
|---|---|
| ⚙️ | Active (job `working`, a live background session reporting `busy` with no known closed turn, or hosted `done` with a waiting dialog) |
| ✋ | Blocked (waiting for input) |
| 💤 | Idle (done or respawned `running` job with a live background session at rest) |
| ✅ | Done |
| ⏹️ | Stopped |
| ❌ | Failed |
| 🖥️ | External (an interactive session outside Switchboard) |
| ❓ | Unknown |
| ⌛ | Stale (no observed process and no state change for at least 24 hours) |

Selecting a row opens its detail: the daemon's one-line status, tokens,
model, start time, pid, the subagents it ran, the links it produced (merge
requests open in the browser), its last result, and the verbs:

| Verb | Runs | Available |
|---|---|---|
| Resume | opens the conversation here after the shared live-elsewhere question | an External interactive session with a session id |
| Attach / Go to tab | `claude attach <id>` in a terminal tab; reads **Go to tab** when already open here and shows that job's existing tab, even when its session id changed | while hosted (working, blocked, or done with a matching live background descriptor) and the daemon answers |
| Transcript | the read-only transcript viewer | whenever the transcript exists |
| Stop | `claude stop <id>`, after confirmation naming the job and id; requests that its process ends and the conversation is kept | while live or stale |
| Respawn | `claude respawn <id>` | a background session that is not live or stale |
| Delete | `claude rm <id>`, after confirmation; the worktree goes too when that is safe | a background session that is not live or stale |
| Dismiss | hides the row in Switchboard; does not stop or delete the job | after a failed Stop, with no observed process or attach client |

**Stop session** on a sidebar row, grid card or terminal header also stops the
background agent after one confirmation. The row can stop a live job without
attaching first; a merged row names every eligible part in one question.
An attached tab has a separate neutral **Detach (the session keeps running)**
button on all three surfaces. Detach asks nothing and offers Undo for about
10 seconds, reattaching in the same working folder.

A finished job whose conversation is still running interactively appears as
one live External row, keeping its job details, id and finished state. It remains
visible when Finished is unchecked and still counts as finished. A conversation
open in this Switchboard keeps its job row. Respawn and Delete are disabled in
both cases; hover them to see the pid and where the conversation is open.
For a conversation open here, the message directs you to Stop on its sidebar
row. For one running in another process, it asks you to end that process first.

An external interactive session offers **Resume** and **Transcript**. Resume
uses the same question as a sidebar click: **Resume anyway** starts a second
Claude on the conversation, with both writing to its transcript; **Cancel**
opens nothing. A conversation already open in this window is shown directly.
Live background jobs still use Attach. To respawn or delete a conversation,
stop it from its sidebar row if it is open here, or end its other process first.
Switchboard checks again before Respawn or Delete, and before Stop on a
finished job. Stop ignores this window's attach client of that same job; a
different open terminal or another live process still refuses it. Respawn and
Delete refuse every open terminal, including the job's own attach client.

If the process or job files cannot be read, the action is refused with a reason.
Stop remains available for a working or blocked daemon job, including when its
job file is missing or its fresh state is unknown. A refused Stop keeps an
attached tab open.

On Windows, Switchboard can verify whether a respawned job is still running,
even if the job has stopped reporting its activity. If it has stopped, Respawn
and Delete become available. On Linux and macOS, these actions remain refused
with a notice when Switchboard cannot verify that the job has stopped.
A refused Respawn tells you to retry Respawn after resolving the refusal.

Stop and Delete check whether they can proceed before asking for confirmation.
A refusal appears in the detail pane without a dialog. Cancel stops or deletes
nothing. After confirmation, Switchboard checks again before running the command;
a conversation that started running while the dialog was open can still refuse.

On a row, card or header, Stop excludes unknown job identities and checks with
their reason before asking. A job reported as no longer hosted only detaches
its attached tab after the confirmation explains this; the exit reads
Detached. A failed job Stop leaves the tab open and offers Retry.

Transcript checks the session index when clicked and shows a reason if the file
is missing or not indexed yet. Click again after indexing to open it. A file
removed after this check produces an error in the read-only viewer.

## Stale jobs and failed Stop

A working, blocked or running job with no observed live process and no state-file
change for at least 24 hours reads **Stale** in Agents and the sidebar. A live
worker confirmed from the daemon roster also prevents Stale when its session
descriptor is missing, so Attach remains available. It does
not count as live. This indicates missing activity evidence; it does not prove
that the daemon stopped the job or authorize Respawn or Delete.

If Stop fails and no process carries the job, **Dismiss** appears in its Agents
detail and sidebar row. It hides the row in Switchboard and survives a restart;
it **does not stop or delete the job**, its conversation or its files. The row
reappears when the state file changes again or a process returns. Removed jobs
have their saved dismissal cleared during reconciliation. UUID letter case does
not affect eligibility after a failed Stop. A local live
tab or another visible job on the same conversation keeps the sidebar row visible.
Dismiss remains available if the daemon stops answering. An unreadable job state
or process-descriptor read refuses dismissal.

Stop errors omit only recognized leading shell job-control diagnostics (English
under the forced C locale, with the two reported French lines as a fallback), showing
the CLI's own error. Real shell errors such as command not found remain visible
even when followed by more output.

## Send to background

A conversation moved with a typed `/bg` keeps its name and one sidebar row across
restarts, including when the original transcript receives later bookkeeping.
This requires a command observed by this tab's composer and a proven single
continuation; unobserved slash-menu/history input and genuinely ambiguous
branches retain their existing limits. The button's automatic conversion to an
attach tab remains a separate attachment behavior.

Use **Send to background** in a running Claude session's header or sidebar
menu. Switchboard types the CLI's own `/bg`, waits for a confirmed background
continuation, and attaches it in the same tab. Closing that attached tab
detaches it; the job keeps running. While the tab stays open, it is saved for
restore at the next start.

Send or clear an unsubmitted prompt and answer any terminal dialog first.
Plain terminals, Codex, remote sessions, sandboxed sessions and sessions
started through a pre-launch command cannot use this action. An unreadable
state also refuses the move. A running shell command, including a background
Bash, does not: `/bg` is submitted as if you had typed it.
While Claude is working, Switchboard asks first (**Sending now stops the running command.**) and offers **Send now**:
`/bg` interrupts the running tool and finishes the turn in the background.
Switchboard also asks when subagents are running, since Claude may stop them.
If Claude asks **Background** or **Stay** in the terminal, answer there.

If a live continuation already runs in the background, the move is refused
with a pointer to the sidebar, leaving this tab untouched. The button does
not exit and respawn an old job.

If an older background job belongs to the same conversation and Switchboard
cannot tell whether it is running, a question names the session and
old job. **Stop the old job** requests its stop, then checks again before moving
the session; if stopping fails or another job remains unresolved, the session
stays in the foreground and the reason is shown. A completed job may still have
a running worker; Switchboard waits for evidence that it ended. If that cannot
be confirmed, the message says so rather than claiming the worker is still
running. Partial failures list the
stops already acknowledged. If a fresh check proves the old job dead, it needs
no stop; if it proves a live owner, the move is refused. **Keep it
and continue** leaves the old job alone and moves the session anyway, which
may create another job and split message delivery. **Cancel** keeps this
session in the foreground while the other sessions in a move batch continue.
This question also applies when moving sessions before an update or exit.
A newly discovered old job requires another choice before continuing.
Each question allows two minutes once displayed; waiting in the dialog queue
does not use that time. Cancelling the batch closes its open or queued questions.
After the choice and any stops, Claude gets its full two minutes to confirm
the move. Your Cancel does not show a failure notice; a cancellation from Claude
or a refusal after your choice still explains why the session could not move.
Without a renderer able to answer, the affected session is not moved.

An unconfirmed move displays a notice with what to check. If the terminal
has exited, open the conversation from the sidebar to check where it runs.
If attaching fails after the move, the session still runs in the background;
open it from the sidebar to attach again. A confirmed typed `/bg` move uses the
same continuation and metadata persistence as the toolbar action.

### Closing Switchboard

Quit (Exit on Windows), Restart to update and window close offer **Move to
background and quit/exit/update/close** for eligible sessions, alongside Stop
and Cancel. If other sessions or shells will stop, the button reads **Move to
background, stop the rest and quit/exit/update/close**. The question names what
will stop, such as **Stop 2 sessions and exit?** or **Stop 1 session and restart
to update?**. The body lists **Move to background** and **Stops after moving**,
with counts and session names. Everything else stops after the moves, including
plain terminals and panel shells.
**Stop and exit** ends all listed local processes, idle or working, and their
running commands. Conversations remain available to resume. **Cancel** keeps
Switchboard open.
Quit/Exit and window close skip this dialog when only idle, resumable Claude
sessions remain, with no running subagent or other work at risk. Those sessions
are saved for normal restore, without moving them to the background. Unsaved
file edits still ask separately. Restart to update keeps the dialog and its
Move to background and update action even for idle sessions.
A working session waits up to ten minutes for its turn to end; Cancel remains
available. A session with only a shell command running moves without waiting.
A session that needs an answer during that wait fails immediately. The progress notice also points to a terminal
when Claude asks you to confirm Background or Stay after a move starts.

Progress starts with **Moving sessions to the background.**, then a prompt
to check the sessions below and the confirmation count. On success, Switchboard saves the moved
sessions for the next start, following the startup restore setting. If any
move or the save fails, **Switchboard stayed open.** gives the next step and
keeps session names visible, with failure reasons under **Details**.
Switchboard stops nothing and reattaches the confirmed moves. An attach
failure leaves the job running and offers retry from the sidebar.

## Attaching

Double-click a row you can attach to (a hosted working/blocked or hosted done session,
with the daemon answering) to attach, the same as the **Attach** button in the
detail pane. Double-clicking an ended job (stopped, failed, or done without a
live worker) shows “This job has ended.” with the available actions.
**Respawn** is offered only when the existing Respawn control is available and
no action is in progress. **Open transcript** is offered only when a transcript
exists and uses the same read-only view as **Transcript**. If neither action is
available, the notice says “This job has ended. Its transcript is not available
yet.” without an action. Actions check availability again when clicked and show
a short reason if they cannot proceed.
A single click still only selects the row. A double click on an **Unknown** row
(an unhosted working/blocked/running job), an external session, a group header
or a button does nothing extra.

An attach tab is an ordinary terminal tab running `claude attach`. Its row shows
the green dot until Switchboard sees a turn end in that tab, then the orange
ring. Its
**Detach** button sends Ctrl+Z without asking, the attach client
leaves, and the session keeps running under the daemon. A notice offers
**Undo** for about 10 seconds to attach it again in the same working folder.
If the client is still closing, Undo waits for it to leave before reattaching.
**Stop session** on the same tab stops the agent itself, as described
above. Every attached tab, including one opened
from the Agents view, is reopened by [session restore](session-restore.md).
Quitting Switchboard or closing its
window ends the attach client without the Ctrl+Z; the session still keeps
running.

A click in the sidebar on a session the daemon is running attaches to it
instead of asking to resume it. Once the Agents view has been opened, such a
row carries a `bg` badge while the job is live; the badge goes when the job
finishes, and a finished background session resumes like any other.

## New agent

**New agent** opens a dialog: prompt, project, name (`--name`), agent
(`--agent`), permission mode or Dangerous Skip, additional directories. It
runs `claude --bg …` in the project directory and selects the new row. A
prompt starting with `-` is refused, since the CLI would read it as a flag.

The permission mode, Dangerous Skip and additional directories are filled from
the chosen project's settings, and filled again when you pick another project.
Remote projects are not offered: the agent runs on this machine.

A project that runs its sessions sandboxed, or that has a pre-launch command,
cannot start a background agent: the daemon starts the agent itself, outside
the sandbox and without the pre-launch command. The dialog says so and Start
stays disabled; start a session in that project instead.

A session that a background job is still running cannot be archived or
deleted from the sidebar: use **Stop session** on its sidebar row first when
that row can stop the job. Otherwise, find and stop it in the Agents view.
**Archive folder** on a folder that holds one is refused before its dialog
opens, whatever you would choose in it: stop the job first. A session live in another
process cannot be deleted either. When Switchboard cannot tell, for example because `~/.claude/jobs`
cannot be read, it refuses and says why.

## When the daemon does not answer

The view reads two files the CLI writes for itself, `~/.claude/jobs/<id>/state.json`
and `~/.claude/sessions/<pid>.json`, alongside `claude agents --json --all`.
The list combines CLI entries, cached jobs and live background descriptors. A
successful listing that omits a cached job does not erase its available activity
or disable its usual verbs while the daemon answers. When the command fails,
a banner says so and the file-backed candidates remain. Daemon commands are disabled; eligible Dismiss, Transcript
and Resume on an External row remain available.
Neither file is a documented interface; a CLI upgrade may change them, and
`test/canary-bg-agents-files.test.js` says so when it happens.

At most 200 job directories are watched. This cap does not limit CLI or live
descriptor candidates in the combined list.

A proven conversation keeps its parts through temporary descriptor gaps,
including a finished background continuation. Hosting controls the bg marker and
Attach/Stop; attachment and current identity proof control which part represents
the conversation. Sidebar conversation Delete includes every proved part and
checks each for running/unknown processes and actual transcript targets. It is
distinct from the Agents daemon Delete (`rm`) operation.
