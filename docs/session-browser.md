---
covers:
  - "project-remap.js"
  - "public/archived-manager.js"
  - "public/sidebar.js"
  - "public/worktree-nesting.js"
  - "search-worker-client.js"
  - "src/main/projects/project-delete*.js"
  - "workers/search-query.js"
---

# Session Browser

The left sidebar lists indexed Claude Code sessions from `~/.claude/projects`
and Codex sessions from `~/.codex/sessions` (or `$CODEX_HOME/sessions`), grouped
by project. Disabled CLIs are hidden.

![Switchboard](../build/screenshot.png)

## Tabs and buttons

The sidebar's top row is also the window's title strip (see [Window](window.md)).
From left to right:

- **☰** — the application menu (Windows and Linux; on macOS the menu is in the
  system menu bar).
- **Sessions** — the session list described on this page.
- **Agent Files** — see [Agent Files and session files](memory-workfiles.md).
- **Schedules** — optional, enabled in Settings → Automation; see
  [Automation](automation.md#schedules).

- **Stats** — see [Stats](activity-stats.md).
- **Global settings** (gear) — see [Settings reference](settings.md).
- **Hide sidebar** — collapses the sidebar to a narrow column; the same button
  there brings it back.

Drag the sidebar's right edge to resize it. The width is remembered.

Below the tabs, on the Sessions tab, a row of buttons:

| Button (tooltip) | Effect |
|---|---|
| Show running sessions only | Running sessions, including scheduled runs |
| Show pinned only | Only pinned sessions |
| Show today's sessions only | Only sessions modified today |
| Show archived sessions | Includes archived sessions in the list |
| Session overview | Toggles the [grid](grid-overview.md) |
| Re-sort sessions | Sorts the list again; between re-sorts, rows keep their place as they update |
| Add project | Opens the Add Project dialog |

"Running" and "pinned" exclude each other: turning one on turns the other off.
"Today" combines with either.

## Projects

Each project is a collapsible group headed by its last two path segments. A
project whose most recent session is older than **Session Max Age** starts
collapsed.

Buttons on a project header:

| Button (tooltip) | Effect |
|---|---|
| Create scheduled task | Opens a Claude session that writes a schedule file — see [Automation](automation.md#creating-a-schedule) |
| Project settings | Per-project overrides — see [Settings reference](settings.md#project-settings) |
| Stop all (Stop all sessions in this folder and its worktrees) | Stops every running conversation of the folder and its nested worktrees after one confirmation — see [Stop all](#stop-all). A worktree header has its own **Stop all** for that worktree |
| Archive folder | Opens a dialog that archives the folder's sessions and disables its schedules, each optional, and hides the folder — see [Archive a folder](#archive-a-folder) |
| Delete | Previews removal from Switchboard with separate session metadata, project settings and individual linked worktree folder choices. Worktree removal starts unchecked; the main checkout stays — see [Worktree cleanup](worktrees.md#cleaning-up). |
| New session (`+`) | The launch menu — see [Launching sessions](launching-sessions.md) |

A project on a [remote host](remote-hosts.md) carries a host status dot and a
**Reconnect** button. Its `+` starts a remote session when the host supports
launching; otherwise it is disabled with the reason in its tooltip.

**Add Project** takes a folder path (typed or picked with **Browse**). It creates
`~/.claude/projects/<encoded path>/` and, if that folder holds no transcript, a
one-line placeholder transcript whose `cwd` is the folder, so the project is
listed before any session has run in it.

**Archive Project**, in Project Settings or on a worktree header, removes a
project from the sidebar without asking. A notice offers **Undo** for about
10 seconds. Its settings and cache are kept. Schedules are suspended without changing
their files. **Unarchive** in Settings → **Archived**, or **Add Project**
on the same local folder, restores it and resumes scheduling. Unlike **Archive
folder**, a new session does not restore it automatically. **Delete Project**
offers separate choices for app metadata and project settings, and optionally
removes individually selected linked worktree folders from disk. Each folder's
path, branch, changed files and live sessions are previewed; its checkbox is
never remembered. The project directory, main checkout, unselected worktrees
and external transcripts are kept. Contents inside a selected worktree, including
ignored files, are removed. Busy, uncertain, locked or remote worktrees cannot
be selected here. A partial deletion lists disk outcomes and requires a fresh
preview before retrying; see [Worktree cleanup](worktrees.md#cleaning-up).

Sessions run in a git worktree are listed in their repository's project — see
[Worktree sessions](worktrees.md). A worktree folder is nested under its
repository only when that repository is listed for the same host; a worktree of
another host, or one whose repository is not listed, is shown as a project of
its own. The worktrees of a repository archived with **Archive Project** stay hidden
with it.

### Missing projects

A project whose directory no longer exists is shown with a warning icon and
starts collapsed. Its sessions cannot be opened (tooltip: *Project path no
longer exists — use "Change path" to fix*). **Change project path** on its
header picks the directory's new location and rewrites the `cwd` recorded in
the project's Claude transcripts, subagent transcripts included, so the
sessions resume there — from Switchboard and from the `claude` CLI. Each file
is rewritten through a temporary copy and a rename. The rewrite is refused
while a non-panel terminal of that project is running. A notice explains this
before the folder picker or confirmation opens; stop those sessions first.
The panel shell does not block a path change.

Codex rows carry a **Codex** badge and use the Codex thread name when
available. Click to resume, or use **Fork session** to fork with Codex. The
project **+** menu also offers Codex when enabled. Codex deletion is refused;
see [Codex sessions](launching-sessions.md#codex-sessions).

## Session rows

A row shows, from left to right:

- the **pin**;
- the status icon — see [Status indicators](notifications.md);
- the session's name, then its age, message count, the first segment of its
  latest-modified part's id, and, while the `claude` CLI reports a status, what
  the session waits for when that status is `waiting` and how long ago the
  status changed (a background job shows its activity instead). The CLI's own
  status word (`busy`, `idle`, `waiting`, `shell`) is in the status icon's
  tooltip;
- a host badge for a remote session, a terminal badge for a plain terminal.

Hovering a row shows its buttons:

| Button (tooltip) | Effect |
|---|---|
| Stop session | Ends the session's process, after a confirmation |
| Detach (the session keeps running) | Detaches an open background tab without asking; offers Undo for about 10 seconds |
| Mark as unread / Mark as read | Sets or clears the Response ready reminder on the conversation, without a confirmation. It is kept in memory only: a reload or restart clears it, and so does opening the session — see [Mark as unread](product/GLOSSARY.md#mark-as-unread--mark-as-read) |
| Archive / Unarchive | Hides the session from the normal list (stopping it first if it runs), or brings it back |
| Fork session | Starts a new session branched from this one — see [Launching sessions](launching-sessions.md#fork) |
| View messages | Opens the transcript in the read-only viewer |
| Delete session | Removes the transcript from disk, after a confirmation |
| Resume with config | Opens the Resume dialog — see [Launching sessions](launching-sessions.md#resume-dialog) |

Clicking a row opens the session in the terminal: it attaches to the running
process, or resumes the session with `claude --resume`. A subagent row opens its
transcript instead — see [Subagents](subagents.md).

A compacted conversation or a proven linear continuation can have several transcripts on one row. A continuation stays together only when its cached links prove a single local path; branching, remote and cross-project conversations remain separate. Once the initial scan has finished, a link to a missing part beside a single existing successor does not split the chain. `/clear` starts a new row. Clicking it
first shows the open tab of its part with the latest message, then another open part
from newest to oldest, then the original transcript's tab. If no part is open,
it resumes the part with the latest message, including the original transcript if it
was used again after compaction or continuation. Bookkeeping written to an older
part, such as a new title or a summary, does not make it the latest. Automatic restore instead follows a saved part to the terminal id.

On a merged conversation, **Fork session**, **Resume with config** and
**View messages** use that part too. View messages shows
that part's transcript. The original part keeps the row identity; name, pin and archive follow the whole-conversation rule below.

Such a row also shows **N parts** next to the short id. Its tooltip explains:
"This conversation has N parts: compaction mirrors and continuations of one exchange".
Right-click the row and choose **Parts** to list every transcript, newest first,
by its own name and last-active date. Each part offers **View messages** and
**Copy id** (the full id). This also works for mirrored remote conversations.

A missing name appears as **Untitled conversation**; a missing date as
**last active unknown**. In the menu, arrow keys move between actions,
Right opens Parts, Left returns, and Escape dismisses the menu.
The session menu takes keyboard focus and returns it to the row after an action or Escape.

When Switchboard remembers a choice for a branched conversation, the row's
right-click menu also offers **Choose part to open…**. It opens the chooser
with your saved choice selected when it is still listed. **Open** changes the
choice; **Cancel** keeps it and opens nothing. The menu works while a part is
already open, too. Deleting the conversation removes its saved choice.

### Names

The name shown is, in order of preference: a name given in Switchboard, the
title Claude Code generated for the session, or the session's summary.
Double-click a name to rename the session; the name is stored in Switchboard's
database, not in the transcript. A name set with Claude's `/rename` command is
picked up the next time the session is indexed.

### Order and limits

Within a project, running pinned sessions come first, then running sessions,
then pinned ones, then the rest by modification time.

Each project shows at most **Max Visible Sessions** (default 10) sessions
modified within **Session Max Age** (default 3 days); the others sit behind a
`+ N older` link. Running and pinned sessions, and sessions waiting to be
restored, are always shown. Both limits are
in [Global Settings → Sessions → Sidebar list](settings.md#sidebar-list).

**Archive all older sessions**, the archive button beside `+ N older`, archives
the older rows in one go, after one confirmation that lists the rows to
archive, the rows kept and the rows refused, with reasons. It never stops a
process: the session on screen, rows with a tab open here, running here or
waiting to restore, pinned rows, sessions live elsewhere, remote sessions alive
on their host, and any row that would need a process stopped are kept. The
button is disabled when every older row is already kept for one of the
reasons Switchboard can see at once (on screen, tab open, running here,
waiting to restore, pinned, remote and alive). If it is enabled but the checks
made on click (live elsewhere, a process to stop) leave no eligible row, it
asks nothing and a notice says **Nothing eligible to archive.** Undo restores
the archived rows.

### Sessions started by a program

A session that a program started — a headless `claude -p` run through the
Claude Agent SDK, a non-interactive `codex exec` run, a review tool spawning
one session per batch of files — is left out of the list: its transcript
carries no link to the session that launched it, so it cannot be nested under
it like a subagent. Turn off **Hide SDK-launched Sessions** in
[Global Settings → Sessions → Sidebar list](settings.md#sidebar-list) to list
them. Their subagents are hidden with them, and a project holding only such
sessions is not listed. A session you have open, or left open when Switchboard
last closed, stays listed, and so does a Claude session you resumed and typed into.
A `codex exec` session stays hidden after an interactive resume unless it is open
or in that saved working set: its classification reads only the rollout header,
which keeps the original program originator.
Scheduled tasks are always listed. Hidden sessions still count in the activity
heatmap.

### Groups inside a project

- Runs of the same [schedule](automation.md#schedules) are grouped under its
  name, with a count and an **Archive all sessions in group** button. Grouping
  uses the recorded schedule identity (`scheduleSlug`). Other conversations
  each have their own row, even when their CLI slugs match.
- Subagents sit under their parent session — see [Subagents](subagents.md).
  Subagents whose parent cannot be found are listed in an **Orphan subagents**
  group at the bottom of the project, collapsed by default; those of an
  archived parent are hidden and shown with it instead.

## Search

The search field filters the current tab by content, through an FTS5 full-text
index held in Switchboard's database:

- on **Sessions**, session and subagent transcripts;
- on **Agent Files**, the listed memory and command files.

A compacted or continued conversation matches when any of its parts matches, including its
latest part. A matching subagent stays nested under that conversation even
when it belongs to a later part.

Search starts at 3 characters, 350 ms after the last keystroke; Enter searches
at once. Only the first 48 characters of a query are used. Each word of 3
characters or more must match, anywhere in the session; shorter words are
ignored, and a leading `#` or `!` is dropped, so `PR 1243`, `#1243` and
`!1243` all find a session that mentions "PR #1243". **Tt** restricts the
search to titles. The reindex button rereads every session for the index
before searching again, which takes a while on a large history; Enter does not
reread anything. The search runs in a worker thread, so a long query does not
freeze the window.

- **A session id** finds its session directly: a full id, or the first 6
  characters or more of it (as shown on the row), an agent id or a `sub:` id.
- **Issue, pull request and merge request numbers** are found anywhere in a
  session, not only in its opening: every `#123` or `!123`, every GitHub or
  GitLab pull request, merge request or issue link (also searchable as
  `owner/repo#123`), and every full session id mentioned in a session's
  messages, tool calls or tool output are kept with the session, the most
  recent first. The first launch of this version rereads every session once in
  the background to collect them; the sidebar stays usable meanwhile.
- **Each hit shows the matched text** under its row, and a subagent group that
  holds a hit opens.
- **Hits in hidden sessions** (sessions a program started, while **Hide SDK-launched Sessions** is on, or sessions of a hidden project)
  are counted under the search field as "N matches in hidden sessions".
  **Show them** lists the program-started ones for this search only; the
  setting is unchanged, and they hide again when the search changes or is
  cleared. Hits in a hidden project stay hidden. When nothing matches,
  the field says so.

When indexing a project folder fails, the status bar reads
`Scan failed for <folder> (+N): <error>`, naming the first failed folder and
counting the others. The scan retries on its own after 30 seconds, 2 minutes
and 10 minutes, then waits for a reindex; the error clears when a retry
succeeds. Since #815, a scan worker that fails to start shows `Scan failed: <error>` with no folder name and retries on the same 30 seconds / 2 minutes / 10 minutes backoff.

## Pin and archive

**Settings → Archived** lists archived top-level sessions by project and host.
Rows show their name, modified date, message count and size when available;
each group shows twelve rows followed by **Show N more**. **Transcript** opens
the read-only transcript. **Show in sidebar** clears conflicting filters,
enables the archive filter and reveals the row.

Select sessions and project or folder archives together, then **Unarchive selected (N)**.
Project and folder entries restore first, then sessions. One notice offers
**Undo** for restored sessions and project archives; folder archives must be
archived again with **Archive folder**. Failed items stay selected for retry.
Sessions belonging to an archived project appear after that project is restored.
The filter and checked items survive project updates. While the sidebar archive
filter is on, its footer counts archived top-level sessions and archived project
entries and links to this page with **Manage**. Deleted projects are excluded.

Name, pin and archive apply to the whole conversation, including compaction
mirrors, rolled continuation parts and a live background row. It stays listed while any part is
unarchived and is pinned when any part is pinned. Its name is the newest user
rename on any part, otherwise the original part's name. Rename, Pin, Unpin,
Archive and Unarchive update every part at once. Its subagents are hidden only
when the whole conversation is archived.

- **Pin**: click the pin at the left of a row. Pinned sessions sort before
  unpinned ones and are never hidden behind `+ N older`.
- **Archive**: the archive button on a row, or **Archive all sessions in
  group** on a slug group. When a running part would be stopped, one
  confirmation names what stops and where, including remote hosts. Cancel
  stops and archives nothing. With nothing running, Archive happens at once.
  A live background job, or a job state that cannot be checked, refuses the
  whole action before a dialog. For an identified local job, use **Stop session**
  on its sidebar row first; if the row cannot stop that job, find and
  stop it in the Agents view. An unavailable job check still refuses with its reason.
  A group skips and reports a session whose stop or archive then fails.
  Either way a notice offers **Undo** for about ten seconds, restoring only
  the rows this click archived. Stopped processes stay stopped. Archived
  sessions are also listed with the **Show archived sessions** filter.

### Select several sessions

Hold **Ctrl** (**Cmd** on macOS) and click a session row to select it, or hold
**Shift** and click to select every visible row between the last one you
clicked and this one. Rows hidden in a collapsed group or behind **+ N older**
are skipped. Subagent rows, plain terminals and rows of a missing project
cannot be selected. A row selected before its project folder went missing stays
selected, but neither Archive nor Delete applies to it: use **Change path**
first.

While something is selected, every selectable row shows a checkbox and a plain
click toggles the row instead of opening it. A bar at the bottom of the sidebar
shows the count, for example `5 selected · 2 hidden` when a search or filter
hides some of them, with **Archive**, **Delete** and **×**. Selected rows stay
selected when search, filters or tabs hide them, and the action applies to all
of them. Each button shows how many rows it applies to when that differs, for
example `Delete (3)` when two selected sessions are running. **×**, or **Esc**
with focus in the sidebar and no dialog open, clears the selection; **Esc**
typed in the search box or another text field does not. The selection is also
cleared after an action.

- **Archive** asks once, listing every session by name, then archives them as
  Archive does for a group. A live background job refuses the whole batch and
  keeps the selection.
- **Delete** asks once, listing the sessions to delete and those set aside with
  the reason. A running session, a remote one, one whose project folder is
  missing or one Delete would refuse is set aside, never stopped. Deletion is permanent, as for a single row.

### Archive a folder

**Archive folder** first checks for background jobs; a running job or an
unavailable job check refuses the action before any dialog. It then offers
these boxes when there are sessions or enabled schedules to configure, both
ticked by default and remembered from one use to the next:

- **Archive the N sessions**: archives every top-level session of the folder and
  of its nested worktrees, whatever the search or filters show. Subagents are
  left alone. Running sessions are stopped first, on their host for a remote
  session. If any session fails to stop, the failure is shown on its row and
  nothing is archived, neither the sessions nor the folder; the sessions that
  did stop stay stopped.
- **Disable the M enabled schedules**: writes `enabled: false` into the
  folder's schedule files — see [Automation](automation.md#schedules).
  A schedule file reached through a symbolic link is left as it is, and the
  dialog names it.

The session option names the running sessions and where they run, showing up
to five names followed by +N more. The dialog uses a danger button only when
processes could be stopped. A session that starts while you configure the
Archive requires another confirmation before it can be stopped. With no
sessions or schedules to configure, the folder archives immediately.

When Archive stopped processes, a notice offers **Undo** for about 10 seconds.
It names the worktrees archived with the folder and schedules turned off. Undo
brings back the folder and exactly the sessions this click archived, and turns
back on exactly the schedules it disabled; stopped processes stay stopped.
An empty folder archived without a dialog also offers Undo. An options dialog
with nothing running is configuration and has no Undo notice.

After Undo has expired, open Settings → **Archived**. Folder archives have a
**Folder** badge, their archive date and the number of schedules turned off.
**Unarchive** restores the group while keeping its sessions archived and schedules
off. The offer at the top of the restored group lets you **Turn back on** those
schedules. This restore has no folder Undo; use **Archive folder** to archive it
again. A row with both Project and Folder badges restores both archives.
Recovery notices for partial Archive or failed Undo have an **Open Archived** action.

Accepting the options hides the folder and its nested worktrees from the sidebar, even
with both boxes unticked. **Show archived sessions** shows it again, and search
still finds its sessions. The folder comes back, with its settings, when it is
added again with **Add Project**, or when a session it did not hold at archive
time appears in it: a new session, a fork, a new plain terminal, a run of a
schedule left enabled, or a new session in one of its worktrees. Resuming or
unarchiving one of its sessions does not bring it back. While Switchboard is
still indexing sessions, the folder cannot be archived.

When a folder whose schedules the archive disabled comes back, a notice at the
top of its group names them: **Turn back on** writes `enabled: true` into each
file that still reads `enabled: false`, and leaves a file you have re-enabled or
edited since as it is; a file it cannot change is named in the notice, which
stays until you dismiss it. **Dismiss** leaves the schedules disabled. Archiving
the folder again replaces the notice; the schedules it named that are still
disabled are offered again the next time the folder comes back. A folder with a
notice is not collapsed automatically.

## Stop

The stop button (on a row, in the terminal header, or on a grid card) ends the
session's process after a confirmation. For a session on a remote host the
dialog names the host, and the process on that host is ended — see
[Remote hosts](remote-hosts.md#stop-archive-delete).

For a [background agent](background-agents.md#attaching), **Stop session** ends
the agent after one confirmation, whether or not it is attached here. A row
with several parts stops each eligible process, including its background jobs.
An unknown job or a refused check is explained before the confirmation.

An open background tab also has a separate **Detach (the session keeps
running)** button on its row, grid card and terminal header. It detaches without
asking and leaves the agent running under the Claude CLI's daemon. A notice
offers **Undo** for about 10 seconds to attach it again in the same working
folder. If Stop finds that the daemon no longer reports the attached job as
hosted, its confirmation explains that only the tab detaches; the exit reads
**Detached**.

### Stop all

**Stop all** on a project header stops the conversations of that folder and of
its nested worktrees; on a worktree header, those of that worktree. One
confirmation lists each conversation to stop, where its processes run, and
marks those **(mid-turn)**; parts that cannot be stopped are listed with the
reason. The conversations are kept and can be resumed.

Conversations running a background job are kept by default. When there are
any, the dialog offers **Stop the others only** (the default) or **Stop all
including background jobs**. With nothing running, a notice says so. If some
stops fail, the notice names them and **Retry** retries only the failed ones;
an unreachable remote host is tried once per Stop all, not once per session.

## Delete

The delete button **permanently removes every part of the conversation from disk**,
including the transcripts merged into a compacted conversation, their subagent
directories and index entries. There is no trash or Undo, and no per-part delete.
An allowed Delete always confirms. The dialog names the project, the number of parts for a
merged conversation, the number of files on disk and the number of subagent transcripts.
Subagent directories are excluded from the file count. A refused preview shows
its reason before any confirmation opens.
If any part's targets cannot be resolved, the whole delete is refused with a
reason, before any files or index entries are removed.

- Any live part, including the row's representative, refuses deletion before
  the preview or dialog. Stop parts running in this window first. For parts
  running outside this window, return to their own terminal and end them there.
  If both kinds are running, the notice names each part and its recovery.
  Delete never stops a process for you.
  The preview also checks background jobs, processes outside this window and
  unreadable session state, reporting a refusal in a notice before asking.
- The backend checks
  the exact parts confirmed in the preview and refuses if the conversation
  changed while checking; use Delete again to review the updated conversation.
- Remote rows and their context menu offer no Delete action: their transcript
  is a mirrored copy that the next refresh would fetch again. A direct deletion
  request is still refused by the backend.
- A transcript that resolves outside `~/.claude/projects` (through a symbolic
  link, for instance) is refused and logged.
- A session that never started has no transcript; deleting it removes the row.

Members are deleted before the representative. If a file cannot be removed,
the conversation stays listed for retry, fully removed parts leave the indexes,
and the notice names the deleted and remaining parts. Use Delete again to finish.

Archive a session instead to keep its file.
