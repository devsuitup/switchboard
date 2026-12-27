# Changelog

What changes for you in each release of Switchboard. How to write an entry: [docs/changelog.md](docs/changelog.md).

## Unreleased

## v0.1.1-beta.3 — 2026-12-27

### Fixed
- Background-move failure messages name the action to retry, including Exit on Windows. (#1023)
- On first launch with a large history, finding the projects that have schedules no longer freezes the window for several seconds. (#1412)
- The window freezes less during the first indexing of a large session history. (#1412)

## v0.1.1-beta.2 — 2026-12-27

### Fixed
- A failed or done background job that the daemon no longer lists now leaves your open sessions at startup, even with scheduled tasks left, so its restore notice does not return at every launch; one notice reports it, with **Resume in background** when available. (#1466)
- Background recovery uses the conversation shown and the latest job state, reports uncertainty once, keeps startup notices actionable with accurate guidance, and opens the selected part after a failed Respawn, removing the abandoned tab and notice. A timed-out Respawn blocks duplicate retries while its worker may still appear; one that never started reports its error and allows an immediate retry, including Respawn again. (#1456)

## v0.1.1-beta.1 — 2026-12-26

### Fixed
- A background session resumed with `claude --bg --resume`, outside Switchboard or from Resume in background, takes its pin, name and archive state to the new session once, without overriding what you set on the new session; the old row shows **Resumed as** with an **Attach** button that reaches the new job before its first prompt, and startup attaches the new job in place of the old one when its worker is running, without taking focus from a tab you selected meanwhile. (#1460)
- Lost background jobs marked Done now offer Resume in background from their transcript in Agents, the sidebar and refused startup restore, except when completed work lets startup silently remove the saved tab; choosing Respawn or another part from a clicked row opens its tab. Stopped jobs with dead workers leave the open sessions with one informational notice: a single actionable job gets a Resume button with Resume and Respawn choices that remain available after cancellation, while two or more jobs say "Resume them from the Agents view" without a button. (#1459)
- Failed or stopped background jobs with no live carrier offer Resume in background from Agents, the sidebar and refused startup restore, regardless of Respawn's error text. This continues from the job's transcript in a new background session, retaining its base name, permission mode and model. The old row records the new job and warns before another Respawn; startup removes its obsolete open entry so the old restore error does not return. (#1454)
- Background jobs with no observed process and no state change for 24 hours show Stale in Agents and the sidebar. After a failed Stop, Dismiss hides the row across restarts without stopping or deleting the job; new activity makes it reappear, and localized shell startup noise no longer obscures Stop errors. (#1447)

## v0.1.0 — 2026-12-16

### New
- Schedules can now choose their available tools, deny specific tool actions and select which settings sources load, from the creation form or schedule file. Allowed tools adds permission grants; use the new controls to restrict a run. (#1440)
- When Switchboard stops responding for more than 2 seconds, it now writes what it was doing and how long the freeze lasted to `main-hang.log`, next to `main.log`; with the activity trace on, clipboard copies and pastes also record how long they took. This helps find the cause of freezes. (#1351)
- A trigger stop can ask for a final check before the session ends: with `"finalCheck":{"notePath":…}` and the new **stopCheckCommand** setting, Switchboard runs that command to confirm the note and the last turn just before stopping, and refuses the stop with `stop check refused`, `failed`, `timed out` or `unavailable` otherwise. Stops without `finalCheck` are unchanged. (#1405)
- Moving a session to the background now asks whether to stop or keep an older job for the same conversation when Switchboard cannot tell if it is still running; Stop checks again before moving, and Cancel quietly keeps that session in the foreground while the rest of the batch continues. Cancellations from Claude and refusals after a choice still show their reason; Keep also checks for live jobs known only from the Agents list. Cancelled questions close, and waiting for a choice does not shorten the move’s confirmation time. After **Stop the old job**, the move waits for evidence that the old job ended: if its worker is still running at the deadline, the session stays in the foreground; if its end cannot be confirmed, Switchboard explains that uncertainty. (#1295, #1340)
- Local schedules can opt into background sessions that you can join while they run, with a one-hour limit and automatic cleanup when nobody has joined; a run in progress when Switchboard closes is picked up again at the next launch. If the saved runs cannot be read, automatic schedules pause and a notice names the folder to fix; a result that cannot be recorded is reported instead of silently missing. (#611)
- Local file viewers now offer **Open in default app** for supported documents and **Reveal in folder**, including Memory, Activity traces and files opened from Touched or terminal paths. Unsaved edits stay in the editor; scripts and executables can only be revealed. (#1203)
- Sessions can append custom command-line arguments, with separate Claude and Codex settings and project overrides for Claude. (#1202)
- Notices and question dialogs now leave a bounded history in the application log, including dismissals and answers, with Restore and Restart clicks identified and credentials masked; session titles and prompts are not recorded, and project paths remain intact. Notice loops have an hourly limit, so they cannot quickly rotate away log history. (#1196, #1214)
- Settings → Advanced → Diagnostics shows the size of Switchboard's logs and activity traces and lets you delete files older than a chosen number of days, keeping current files. (#1197)
- The Schedules tab now lists the runs your schedules made before v0.0.90: the first time it opens, it imports them in the background, project by project, marked **Result unknown (imported)**. Only sessions that still start with the exact record Switchboard wrote for a run are imported, never a session you started yourself; the note about older runs appears only when the history has gaps. A project whose folder could not be reached at the first import, or in which no run was found, is read again at the next launch; a project added after the import is imported the next time the tab lists it; runs started from a worktree of the project are imported; a project registered with a path whose letter case differs from its folder on Windows finds its runs; and runs of a renamed or deleted schedule are counted in the note at the top of the tab. (#1252, #1262)

### Changed
- Exit dialogs name what stops or moves to the background, explain how startup restore applies, and put the next step before failure details. (#1023)
- Attach and resume messages put the outcome and next step first, with session identifiers, paths and failure details below. (#1023)
- Send to background uses shorter confirmations and refusals, with session details kept out of the first line. (#1023)
- Notices are easier to read: each one shows its outcome on the first line, colors and an icon tell errors from information, technical details sit behind a collapsed **Details**, a line along the bottom shows when it will go away, and at most three show at once, with older ones behind **+N more**. (#1023)
- At startup, background jobs that had stopped are removed from your open sessions and counted in one notice that goes away by itself, instead of a lasting error. A job whose worker is gone gets a notice that goes away by itself and still offers **Respawn**. (#1023)
- Quit and window close no longer ask for confirmation when only idle Claude sessions are open, startup restore is enabled and Switchboard tracks no running background work; unsaved file edits still ask, and Restart to update keeps its background option. (#1023)
- A failed **Save** in the Diff tool, a trace that cannot be opened or deleted in **Settings → Diagnostics**, a failed **Delete** in the Memory viewer and a failed **Change path** on a missing project no longer stop you with a dialog. The failure now shows next to the button you used, or as a notice for **Change path**, and says what to do next; the reason is in its tooltip, or on the notice's second line. Your unsaved edits in the Diff tool are kept, and the message goes away once the action succeeds. Deleting the trace debug mode is still writing tells you to turn debug mode off first, and a **Change path** that is no longer needed because the project's folder is back offers **Refresh** instead of another remap. (#709)
- The sidebar no longer flashes "Refreshing…" each time it reloads in the background; only the first load, while the sidebar is still empty, shows "Loading…".
- The Schedules tab has a new layout. Projects are collapsible cards like those of Sessions, with a **+** to add a schedule, and each schedule takes two lines: a status dot, the name, an on/off switch, Run now, Open and Delete, then the next run, the cadence and the last result, which opens the run history. The exact times, cron expression and full result are in the tooltips. (#1275)
- The Cancel and Save buttons of Settings now sit on the right of a full-width bar at the bottom of the window. The unsaved-changes count shows as a pill only when there is something to save, and Save is highlighted until you save. In a narrow window, Cancel and Save share the width. (#1273)
- The Schedules tab is now on by default, so schedule files leave Agent Files for it on first launch, without a restart. For this release it can still be turned off in Global Settings → Automation → Schedules, which keeps schedule files and Run now in Agent Files. The first launch of this version turns the tab on once even if you saved Global Settings before, since earlier versions saved it as off with every Save; if you turn it off afterwards, it stays off. Scheduled tasks run as before. (#1239)
- Footer usage gauges are grouped under Claude and Codex, share Week and 5h window labels, and hide with their CLI setting. (#1208)
- Beta releases now carry their own version, such as `0.1.0-beta.1`, and their notes appear in What's new. With **Receive beta versions** on, you get each beta and then the final version, which stable installs receive too. (#1199)

### Fixed
- **Add project** now keeps a directory visible when its only sessions were started by the Agent SDK, including after reloads and restarts. Those sessions stay hidden when **Hide SDK-launched Sessions** is on. (#1436)
- The project deletion dialog now explains that worktree session metadata grouped under the project is discarded or archived with it, while independently owned worktree history is kept. (#1374)
- The **Shell** button opens a shell again for a session whose shell you closed while it was still starting and whose session id then changed, as when a fork is re-keyed; it used to stay unable to open one until the window was reloaded. (#1384)
- Forking a Claude session requests the tab’s allocated id and gives its transcript 10 seconds to appear before considering another file. The fallback also handles copied compacted history beyond 8 MiB, within a bounded search; identical foreign forks remain ambiguous after the grace period. (#1350)
- Double-clicking an ended job in Agents now offers **Respawn** when available and **Open transcript** when a transcript exists, instead of silently doing nothing. If an action becomes unavailable before you click, the notice explains why. (#1023)
- Settings → Activity Reporting's **What is sent** now says that Codex sessions are counted in what ran and that remote sessions, and background jobs neither started by a schedule nor open in a terminal, are not, and names Agent Files, Stats and the Agents view among the views that stop your attention time; it used to name a Memory tab and only Claude sessions. (#1387)
- Turning ActivityWatch reporting on or off in Settings no longer leaves Switchboard reporting in a state the setting did not save: when the choice cannot be saved, the switch goes back and reporting stays as it was. (#1386)
- On Windows, a project you deleted and then added back with **Add project** shows in the sidebar again instead of staying hidden, including when you add it back under a short spelling such as `C:\Users\JEAN-B~1\...`; and a project you deleted no longer reappears in the sidebar when its sessions recorded its folder under such a short spelling. (#1188, #1304)
- Resuming a named Claude session from a trigger or the sidebar keeps its saved name in Claude Code. (#1099)
- When **Archive folder** could not stop a session and you archived that session again from its own row while the folder was still stopping another one, the row's **Archive** button no longer becomes clickable again before its archive has finished. The original transcript of a session forked or cleared while an **Archive** of older sessions was waiting for you can now be archived without reloading. (#1301)
- Removing a worktree no longer leaves its project hidden when the hide mark was stored under a different spelling of the path, such as another letter case on Windows, so a worktree created again at that path shows in the sidebar. (#1304)
- Deleting a project no longer reports an exhausted time budget or a stop timeout while time remains. (#1328)
- A Claude session restored at launch whose CLI never connects to Switchboard, as happened when the network was still down, is no longer shown as if it were running normally: after a minute its sidebar dot turns into a dash and its tooltip says **No CLI connected**. Switchboard restarts it once by itself, as soon as the network is back or five minutes later at the latest, unless the prompt holds text you have not sent, a turn is running or the session is open in another process; if it still has no CLI, its tooltip asks you to stop it and click it to start it again. Codex sessions are not concerned. (#776)
- In a sandboxed session (Linux), a protected path reached through the target of another linked `~/.claude` entry, such as `hooks` linked inside the directory `todos` links to, is now read-only, and a linked entry whose target is, or lies inside, a protected path or a read-only entry, or overlaps `shell-snapshots`, `session-env`, `backups` or `state`, is refused at launch. A last check over the finished mount list also refuses a read-write mount that would reach a read-only path under another spelling, the file a linked `~/.claude.json` points to, a private entry's target, or a `.claude` left to the read-only `$NVM_DIR` or tool directory it sits in. A linked `~/.config/claude`, `~/.cache/claude` or `~/.local/share/claude` is followed only to a directory named `claude`, never to `/` or a parent of your home directory. A protected path inside `shell-snapshots`, `session-env`, `backups` or `state` of `~/.claude` is no longer mounted from the host over the session's private copy, which could show it other sessions' shell snapshots. (#513)
- Toggling **Group by project** in the terminal grid no longer redraws visible terminals twice. (#864)
- The shell shown in a session's header no longer stays on the previous session's shell when you fork or `/clear` the session you are viewing just as it opens. (#858)
- When a session is forked or cleared while it is being archived, from its own row or with its folder, the **Archive** button of the original conversation no longer stays disabled in the sidebar. (#858)
- A transcript that grows without its modification time changing and cannot be fully read no longer triggers repeated full reads on every session refresh, avoiding needless disk and CPU work. (#868)
- A transcript that cannot be read is no longer read again in full at every folder refresh while it has not changed. A conversation continued across several transcripts no longer keeps counting its copied messages twice when one of its transcripts was locked or deleted while it was being indexed: it is read again at the next launch, or at the next refresh of a remote host. (#1189)
- On Windows and macOS, a session whose Claude process ended no longer reappears in the Agents view or the sidebar after its process number is reused, while Switchboard cannot read the process list; a session started again under the same process number is no longer hidden until the list can be read. (#695)
- On Windows, **Respawn** and **Delete** of a background session whose daemon has stopped are no longer refused with "cannot tell" now and then when the computer is under load: Switchboard waits the full second it needs before looking at the processes again. (#837)
- A second change Claude proposes while one is still waiting in the Diff tool no longer replaces it unanswered: it waits behind it, and the Diff icon shows that Claude is waiting. When the CLI stops, a proposal still on screen loses its Accept and Reject buttons, which could no longer reach it, and stays readable. Each proposal still waiting when a session's IDE connection shuts down now gets its answer before the connection closes. (#509)
- In Touched, **Show 10 more days** redraws at once while a refresh is running, and reads the transcripts again only when the new window goes past what is already loaded. (#510)
- After the computer wakes from sleep or Modern Standby, Switchboard no longer restarts its session index in the background as if it had stopped responding, which could fail a schedule listing or another request in progress at that moment. A transcript on a remote host too large to mirror is reported once in the log instead of again and again while it does not change. (#1037)
- At launch, a background session whose job had just been restarted is no longer left unattached because its job record could not be read yet. Switchboard tries again without restarting the job a second time, for up to 30 seconds while the job is still starting, without holding up your other sessions. If the job turns out to have stopped, the notice now offers **Respawn**. (#1277)
- The prompt a trigger chain types after `/compact` is no longer left in the input box with a line break when the computer is under load. Switchboard now types a trigger's prompt, other than a slash command, as a bracketed paste once Claude Code accepts keystrokes, so Claude Code takes its Enter as a submit even when it reads the text and the Enter together. Each step of a chain also waits until Claude Code accepts keystrokes again. (#980)
- **Send to background** and **Move to background** at Quit no longer refuse a session because a shell command, such as a background Bash, is running. (#1278)
- In a conversation that continues in another session, a renamed title, a summary or other bookkeeping written to the older part no longer makes the row open that older part. The row keeps opening the part with the newest message; a new message in the older part still makes it the one that opens. After updating, Switchboard re-reads your transcripts once at launch. (#1282)
- A conversation whose newest part is a background session that could not be restarted no longer opens an older part by itself, at launch or on click. Its row stays on the newest part, launch starts neither, and opening the row asks whether to respawn the background session, open another part, or do nothing; the answer is kept at the next launch. (#1276)
- The first launch with an empty index no longer leaves the window blank for half a minute or more while your open sessions keep writing: the window and the indexing banner appear at once, and changes those sessions make during that first indexing show once it finishes. (#1266)
- Sidebar search now finds a session by its id or the first characters of it, and finds issue, pull request and merge request numbers such as `#1233`, `PR 1233` or `!12` anywhere in a session, including links and tool output. Every word must match, Enter searches at once instead of rereading every session first, each hit shows the matched text, subagent groups holding a hit open, and hits in hidden SDK sessions are counted with a way to show them for that search. The first launch rereads every session once in the background to collect the numbers. (#1255)
- A trigger that opens or creates a session with a prompt now waits until Claude Code has finished starting and accepts keystrokes before typing it, so the prompt is submitted instead of sitting in the composer. A prompt is reported submitted only when Claude Code starts a turn or opens a dialog after the Enter, or when the session transcript records the prompt; otherwise the Enter is retried once and the result says the prompt was not confirmed. When Claude Code starts a turn of its own at the same moment, for a background task notification or a message from another session, Switchboard requires the prompt's own entry in the transcript, and a trigger waits until such a turn has ended before it types. (#1261, #1284)
- The sidebar keeps refreshing while many sessions are writing: a background index check that loses to those writes no longer makes the reload fail and leave the previous lists in place. (#1272)
- In the Schedules tab, the minute and after-change refreshes no longer drop keyboard focus from Create schedule or Retry, and a Retry that stays pending keeps focus in the tab. At narrow sidebar widths, schedule actions wrap onto the next line and long paths, names and refusals wrap instead of running out of the sidebar. (#1238)
- The Schedules tab no longer hides a schedule file or `.claude/commands` folder it cannot read behind "No schedules found": it lists the error with a permissions hint and **Retry**, and only Delete stays available for an unreadable file. The tab also shows a loading state, keeps the last list labelled as stale after a failed refresh, offers Retry when loading fails, and explains what to do when there is no project or every project is archived. (#1237)
- When a project deletion that was still unresolved completes later, the open Agent Files list refreshes (#1241).
- Resume with config now shows the launch settings of the session's own CLI (Claude or Codex) and its working directory. Enter on a list in New Session or Resume with config no longer launches the session. (#1201)
- Focusing content below the window no longer shifts the whole interface up under the title bar. (#1204)
- On a Codex tab, Send to background is now disabled and says that Codex sessions cannot be sent to the background, instead of failing with a message about unreadable session state. (#1234)
- Re-reading conversation history does less repeated work, especially for sessions with usage history spanning many days or models. (#1192)
- A conversation changed before startup no longer keeps a stale sidebar row for the whole run when another part of the conversation cannot be read. Unchanged parts no longer keep index repairs pending or trigger repeated reads at every launch. (#1213)
- Session triggers now retry temporary project lookup conflicts within their timeout instead of refusing immediately during startup. (#1215)
- Background sessions retry temporary attachment failures at startup and share one dismissible notice with recovery actions. Finished jobs with queued tasks first try to recover; if respawn completes but their worker is confirmed dead, they no longer return at every launch. Timeouts and daemon errors keep them saved for another attempt at the next launch. (#1191)
- With sessions active, Switchboard no longer reloads the project list in a loop, which kept the main process busy and logged spurious refresh errors; a project change that loses a race with indexing is now retried instead of dropped. (#1194)
- A temporarily unreadable session is retried during the run, and a single failed read no longer makes the next start re-read its whole project folder, including subagent sessions. (#1193)
- A local session waiting on a question from Claude now shows the orange attention mark in the sidebar instead of the working spinner, as it already did for permission prompts and remote sessions. The mark clears once the question is answered, and is not shown on the session you are looking at. (#1246)
- A project or worktree holding a running session or a live background job is no longer collapsed in the sidebar because its last activity looks old, which hid a long-running background session after a fresh start. A group collapsed automatically opens again once it has recent activity; a group you collapse yourself stays collapsed. (#1249)

## v0.0.109 — 2026-11-22

### New
- Remote Hosts in Settings offers New session on each saved, enabled host, so you can choose a directory and start its first interactive session before any project appears. (#1109)
- Settings → General → Appearance offers Dark, Light and System themes, with live updates for the app, file editors and open terminals. (#1176)

### Changed
- After a restart, Switchboard re-reads only the Codex sessions changed since the previous run, as it already does for Claude Code transcripts. Warm startup now finishes with "Indexed session changes" for both CLIs; a full rebuild still reports the indexing totals. (#1152)

### Fixed
- While the session index is being built at startup, the sidebar no longer reloads over and over with "Projects changed while loading" and timeouts. (#1182)
- The sidebar from your previous run is shown at startup on large histories too, instead of being dropped when it grew past 8 MiB. (#1183)
- Startup no longer re-reads whole project folders at every launch when one transcript cannot be read or is being written during the scan, and transcripts larger than about 500 MB are indexed again. (#1180, #1181)
- Remote hosts whose SFTP server never closes the session (OpenShell sandboxes) mirror their transcripts: Switchboard falls back to the legacy SCP protocol for that host. (#1108)
- Closing an archived project's Delete dialog returns keyboard focus to its row after the list refreshes, or to the filter if the row is gone. (#1162)

## v0.0.108 — 2026-11-21

### New
- Settings has a filter field: type part of a setting's name or description to see matching settings from every page, then press Escape to go back to the page you were on. (#1173)
- Settings → Sessions → CLI Agents offers **Show Codex usage**, off by default. Turn it on to show your Codex limits in the status bar and Stats; usage hides quietly when unavailable. (#1139)
- Codex CLI sessions found under `~/.codex/sessions` (or `$CODEX_HOME`) now appear in the sidebar under their project, with a "Codex" badge, and can be searched and read in the message viewer; they count in the heatmap and stats. Codex thread names are shown as titles. Deleting a Codex session from Switchboard is refused; new rollouts are picked up as Codex writes them, and sessions whose transcripts are gone leave the sidebar, even when the whole Codex sessions folder was removed. (#821)
- A Codex session can be resumed and forked from its sidebar row: the tab runs `codex resume` or `codex fork` and adopts the real session id as soon as Codex writes its transcript. A forked tab adopts only a transcript Codex marked as its own: when that mark is missing, the tab keeps running without being linked to a sidebar row, rather than being guessed from the parent and the start time. A Codex row whose transcript is gone starts a fresh Codex session instead of failing. (#822)
- A Codex tab shows the same states as a Claude one: working while a turn runs, needs-you when Codex asks for an approval or an action, response-ready when its turn ends. (#823)
- The project "+" menu offers a new Codex session next to Claude. Settings gains a "CLI Agents" section to switch each CLI on or off (a switched-off CLI is not scanned or offered and its sessions are hidden until it is switched back on, while its open tabs keep working; at least one stays on) and the Codex sandbox, approval, model and reasoning effort used for new Codex sessions. (#824)
- The Changes list can be viewed as a tree: a toolbar button switches between the flat list (the default) and files grouped under collapsible folders. The choice is remembered. (#828)

### Changed
- Project Settings → This project shows the project's path, host and number of sessions, including archived ones, with Archive Project and Delete Project in a separate Danger zone. (#863)
- After a restart, Switchboard re-reads only Claude Code transcripts changed since the previous run. Codex history is still re-read in full. (#1144)
- Settings → Archived groups project and folder archives by host, shows their paths and archive dates, and filters by name, path or host. Archived sessions are listed by project: open a transcript, or restore sessions and projects together with one Undo. With the archive filter on, the sidebar links to the page. Folder archives show their disabled schedule count and can be restored after Undo expires, keeping schedules off until you choose Turn back on. Restore one or several projects with Undo, or delete an archived project through the existing preview without restoring it first. Worktree entries whose repository is gone can be deleted; entries still grouped under a repository explain that you can delete their repository instead. (#863, #1167, #1171)
- Codex sessions run non-interactively by a program (`codex exec`: scripted reviews and fixes) are now left out of the sidebar and grid like Claude Agent SDK sessions, under the same **Hide SDK-launched Sessions** setting. They still count in the heatmap and are found by search; the ones you have open stay listed. Codex sessions already indexed are re-checked once at the next start. (#1145)
- Settings now has pages with keyboard navigation and remembers the last page you opened. Edits stay across pages, an unsaved-changes count appears at the start of the footer, and saving keeps Settings open with the saved host rows and inherited project values displayed. (#863)
- After a restart, the session you were working in opens first and is usable at once; the other sessions open behind it without stealing the focus, background sessions two at a time, and the tab order is restored once they are all open. If that session is slow to come back or cannot be reopened, a session that is ready is shown meanwhile, and the slow one opens behind it without taking the focus. (#546, #785)
- The Send to background button now types the CLI's own `/bg` into the session, the same command that works when typed by hand, instead of exiting the terminal and relaunching the conversation's former job; it still refuses when the conversation already runs in a background job and points you to the sidebar. While Claude is working, it first asks whether to send now, since `/bg` interrupts the running tool and finishes the turn in the background. (#661)
- Removed the per-project Work Files sidebar tab. Open session files from Touched or terminal path links; files in `.work-files/` stay on disk. (#1018)
- At startup the sidebar shows the projects and sessions from your previous run right away, greyed out and not yet clickable, instead of an empty list while the index loads; it is replaced by the current list as soon as the first load finishes, within seconds on a warm start. (#1125)

### Fixed
- Indexing a very large project now finishes on a busy machine. (#1135)
- After restarting the app or Windows, the sidebar shows the projects as they were at exit, even if the last project load finished just before you closed the app or signed out. (#1136)
- On Windows, a slow start no longer leaves tabs without process cleanup: tabs already open, restored ones included, are covered once cleanup starts, and programs they launch afterwards end when the tab closes. Programs launched before that can keep running. (#1140, #1156)
- Claude and Codex sessions in `.work-files/worktrees/<name>`, and Codex sessions in `.worktrees`, `.claude-worktrees` and `.claude/worktrees`, appear under their existing repository, including nested worktrees and sessions already indexed. Repository settings, archive and hidden state follow the group, and project deletion removes the session metadata it previews for both runtimes. Archiving a repository covers its worktrees' sessions; a new session in a worktree reopens the repository. Resume and fork use the recorded worktree directory and refuse to launch if it no longer exists; Claude sessions in a deleted `.claude/worktrees` directory are refused instead of starting in the repository. (#1137)
- A conversation running as a background job (`claude --bg`) no longer slips into a project's collapsed "Older" rows: while its job is alive it stays visible and sorts with the running sessions, and the Running filter lists it, whatever the date of its last indexed message. (#1146)
- Clicking a background session in the sidebar attaches it directly, as the Agents view does, instead of going through the saved-entry checks that could refuse and send you to the Agents view. The `bg` badge now names the job (`bg · name`) when the row is titled after its original conversation. (#546)
- On Windows, PowerShell sessions and scheduled runs using Claude installed with npm, pnpm or yarn now preserve names, additional directories and system prompts, including quotes, trailing backslashes, multiple lines and 12,000-character prompts. A launch too long for PowerShell to pass exactly to the installed Claude is refused with a message instead of starting with changed arguments. (#1107)
- Processes started fully detached from a Windows tab (for example with `start`) now end when the tab closes. (#1015)
- While the index is being built at startup, the sidebar no longer fails reload after reload with "Projects changed while loading" as sessions start and stop: it shows the latest snapshot and refreshes at the next change. The first load after indexing no longer runs a full sweep that could time out, and a sweep that outlives its wait now refreshes the sidebar when it finishes. (#1125)
- The Delete worktree dialog accepts Windows short (8.3) folder names, and no longer waits on unreachable drives or shares to list running sessions. Paths containing a `.` or `..` segment, including Windows backslash separators, are refused before the dialog. (#855)
- A trigger dropped while Switchboard indexes transcripts is delivered without waiting for a whole indexing batch to finish; waits of 200 ms or more on the index writer are logged. (#1073)
- Terminals opened by a Switchboard that was itself started from a Claude Code shell no longer inherit that shell's `GIT_EDITOR=true`, so `git commit` without `-m` opens your editor instead of aborting on an empty message. A `GIT_EDITOR` you set yourself is kept. (#673)
- File triggers recover after a successful project reload even if every startup load failed, instead of remaining stuck with "renderer not ready" until the window restarts. (#1123)
- Opening a remote session whose process has ended and whose pid now belongs to another program is refused with an error saying the session is gone, instead of attaching to that program's tmux pane. (#1114)

## v0.0.107 — 2026-11-17

### New
- Choose individual linked worktree folders to remove from disk in the project deletion dialog. Choices start unchecked, the main checkout is always kept, and partial outcomes show what was removed or remains. (#474)

### Fixed
- A Claude session started in Switchboard no longer briefly shows as External when Windows cannot finish listing processes. Sessions the app cannot yet identify stay out of the Agents view until a read succeeds, so external sessions can appear a moment later. (#536)
- On Windows, closing a tab preserves a background agent's child processes when the agent itself could not be inspected. (#961)
- Changing an option or retrying in the project deletion dialog no longer leaves the previous check running in the background. The Retry preview button now matches the other dialog buttons. (#1106)
- Workflow agents are now detected even when their folder timestamp does not change, so newly started agents no longer go missing from the sidebar. (#1080)
- Remote hosts waiting at the 30-minute retry limit now log each failed refresh attempt, with the consecutive failure count, current error and next retry delay, so the log shows they are still being tried. (#1110)
- Opening a running remote session now works when the host blocks access to its process environment, provided its default tmux server runs that session directly in its pane. (#1111)

## v0.0.106 — 2026-11-13

### New
- Delete a project from its sidebar header or Project Settings with a full preview and separate choices for session metadata and project settings. Files stay on disk; interrupted deletions show their outcome before you try again. (#474)

### Fixed
- A session created by a file trigger now starts in Claude Code under the requested name, and its result reports both the requested name and the name Claude Code shows (`requestedName`, `actualName`). A different name never blocks the prompt. (#1099)
- Arch/Manjaro downloads now include a separate package for each architecture, so x64 users no longer sometimes receive an ARM package. (#1089)

## v0.0.105 — 2026-11-11

### New
- Local callers can request a session's current state through a read-only typed trigger; opening a session through a typed request is still refused. (#380)
- A schedule can now be created from the optional Schedules tab (Global Settings → Schedules tab). (#792)
- File triggers can open an exact local conversation, create a named session in a known project and deliver a prompt, or stop an idle local session with an optional final note, without changing your selection or keyboard focus. (#1022)

### Changed
- A trigger reusing a finished trigger's file name is no longer run again: it receives the earlier result or a conflict file. (#380)
- The Browser choice replaces Chrome in settings and session dialogs, keeping your saved choices as Off or Claude in Chrome. (#812)

### Fixed
- Triggers wait while the session index is unavailable, and a trigger whose result could not be published is kept and retried. (#380)
- Restarting no longer reopens a finished background tab or shows a false "Restore failed" notice when its worker cannot be found. You can still open the conversation from the sidebar. (#1065)

## v0.0.104 — 2026-11-09

### New
- New optional Schedules tab (Global Settings → **Schedules tab**, off by default): lists scheduled tasks by project with their next run, enabled state and how recent runs ended, and lets you run, turn on or off, open or delete a schedule there, with confirmation before deletion and past runs kept in Sessions. While it is off, schedule files and Run now stay in Agent Files. (#792)
- Images opened from a link or from the Touched list now show in the panel. Other files the panel can't show offer **Open with system viewer** for pictures and PDFs, and **Show in folder** for the rest. (#1025)

### Changed
- New sandboxed sessions protect the triggers directory even when it sits inside a project or another writable directory, and refuse layouts that cannot protect it safely. This protection does not apply when Podman access is enabled. (#1022)

### Fixed
- An automation that resumes a session after compaction now learns when the resume prompt was not confirmed, instead of being told it succeeded: a chain whose step was typed but never confirmed ends with `ok: false` and `step not confirmed`. (#980)
- Terminals limit accumulated output to keep catch-up work bounded while preserving paste, mouse and alternate-screen modes; after a long sleep, a terminal may show only its recent output. Catch-up can also continue in minimized windows when timers still run, but the standby freeze is not proven fixed. (#1037)
- Repeated Respawn clicks while a background conversation is starting no longer start another copy, including when the first request times out. (#1033)
- Sending a resumed background conversation to the background no longer starts a second copy. When it already runs in the background, the tab is left untouched with a pointer to the sidebar; after a reboot or daemon death, working, done, running and failed jobs recover automatically when no live continuation holds them, while blocked jobs wait for the notice's Respawn button. (#1020)
- A conversation's message count in the sidebar now grows as the conversation does, including remote conversations without recounting their entire transcript on each fetch. Conversations sharing copied history keep duplicate messages out of their counts. (#1017)

## v0.0.103 — 2026-11-03

### New
- Stop all conversations in a project folder, including its worktrees, with one confirmation that marks mid-turn work. Conversations running background jobs are kept unless you explicitly choose to stop those too; failed stops offer Retry, and an unreachable host is tried once. (#843)
- Mark a conversation as unread from its sidebar row, archive eligible sessions under **older** with one confirmation, and find text in **View messages** with Ctrl+F. Open, active, live-elsewhere and remote sessions alive on their host are kept; message search keeps your place during live updates and supports Enter, Shift+Enter and Escape. (#819)

### Changed
- Large session lists refresh with less overhead. (#742)
- Switchboard uses less CPU in the background: busy spinners pause while the window is hidden or unfocused and resume when it is visible and focused. (#544)
- **Stop session** in a terminal header or grid card now stops every running part of the conversation, with the same confirmation and refusals as its sidebar row. (#917)
- Opening a conversation from the sidebar now resumes its newest part instead of an older part waiting to restore. (#918)
- Unexpected application errors now share one notice with repeat counts and an **Open log** button; the app keeps running and the log may hold details. Notices survive a window reload, dismissed errors stay dismissed, and screen readers announce new errors without repeating count updates. (#896, #932)

### Fixed
- Right-clicking a session row opens its menu again, and archiving a folder while sessions are still indexing shows its notice instead of failing. (#1014)
- Terminal replies that Switchboard sends late no longer reach tmux panes as stray `;276;0c` text. (#1011)
- Local commands in a live **View messages**, including expanded subagent transcripts, keep their output together when it arrives in a later update. (#986, #990)
- Sessions Switchboard did not start — background conversations, attached in a tab or not, and sessions started in another terminal — now show their running subagent count and activity indicator. (#552)
- Removing or disabling your last remote host now removes its sessions from the list, as it already did when other hosts remained. (#983)
- A scheduled task that is running now counts as a running session: the running-sessions filter keeps it, it moves up with the other running sessions of its project and schedule group, and hovering its icon shows **Scheduled run in progress**. An open **View messages** of a running scheduled task, or of a session running elsewhere, updates as the transcript grows. (#814)
- Live remote sessions with very large transcripts now appear in the session list and show their turn state. (#699)
- Closing or stopping a local terminal tab on Windows ends its processes and opened windows (force-closed windows lose unsaved work), closing the shell or Claude normally first; recognized background agents keep running. If terminal cleanup becomes unavailable, closing a tab uses the normal terminal close; hidden processes may remain when quitting the app. (#897)
- The session list no longer stops updating, or shows a continued conversation as two separate entries, when that conversation's transcript is large. (#891)
- In Agents, finished jobs sharing a live conversation keep separate selections and action errors. Selection follows a conversation into its job, and Transcript becomes available as soon as indexing finishes and is rechecked after worktree or remote-folder removal; when it opens the live session instead of a job's earlier transcript, the detail explains this. (#530, #882)
- Workflow agents appear under the session that started them, grouped by run, instead of as separate sessions; entries an older build listed separately locally or on a remote host are regrouped. (#875, #886)
- The sessions list no longer redraws when nothing in it changed; exit labels stay current and waiting ages update every 30 seconds. Remote host confirmation ages and retry countdowns also update every 30 seconds, including search results and archived projects; projects at the same path on different hosts keep their own status, controls, order, orphan expansion and grouped grid headings. (#543, #871, #915, #921)
- Grid headings and card labels name the remote host, like the sidebar. (#925)
- Remote hosts stay connected and keep refreshing when a local session-state read fails. (#701)
- Failed scheduled runs now leave a persistent notice with the schedule name, exit code and what to check, even after Run now has shown its launch check mark. While the app window exists, repeated cron failures share one notice with a count and the latest error. (#707)
- A legacy session name carried across successive session id changes no longer overwrites a newer name you chose. (#696)
- Sessions keep their buffered terminal output, file-panel shell and grid controls when their session id changes. Switching sessions quickly also keeps the active session's shell label in the header. (#529)
- Resizing the window in grid view waits for the resize to settle and refreshes only visible cards; single view keeps resizing live. Cards refresh once as they scroll into view, and returning to the window updates offscreen terminal sizes too. (#545)
- Session and subagent rows refresh after a transcript grows even when its file modification time stays unchanged, without rereading idle transcripts after an upgrade or moving their displayed time. For unchanged modification times, transcripts exceeding the remaining shared 1 MiB refresh budget update their titles while keeping cached message counts until the next full scan. (#740)
- Deleting a worktree now shows its full path, branch, running sessions and ignored entries; changed non-ignored files require another review, and locks and submodules need explicit consent to force removal. Unsafe directory links and nonempty uninitialised submodules refuse deletion; ignored contents are deleted without comparison, and on Windows every directory link or junction inside the worktree (including node_modules) must be removed first. (#841)
- Clearing or changing a search, switching its title filter, or leaving its tab no longer lets an older reply replace the current results. (#840)
- Archive and Delete refusals for a running background job now point to **Stop session** on its sidebar row when the job can be stopped there. (#835)
- Copying and pasting accented characters works in sessions and terminals launched without a locale on macOS and Linux. Quota tooltips now say "tomorrow" when a reset falls on the next day. (#818)
- A project scan that fails to start now shows its error and retries automatically instead of staying on "Scanning projects…" until restart. (#809)

## v0.0.102 — 2026-10-27

### Fixed
- Files opened from Touched or a terminal link outside a Git repository keep their line endings and UTF-8 BOM when saved, and detect external changes that only affect line endings. (#803)
- A failed project scan now retries automatically, including after startup, and clears its error when the retry succeeds. The error names the first failed project folder and counts any others. (#790)
- A conversation chain now stays grouped in the sidebar when an old continuation points to a missing part alongside its single existing successor. Grouping waits for the initial scan to finish; conversations with two existing successors remain separate. (#789)

## v0.0.101 — 2026-10-27

### New
- Automation trigger results now say whether anything was typed into the session: `wrote` is false only when Switchboard can prove nothing reached it, so a script knows when a retry is safe. (#787)

### Changed
- Background sessions that are working now show as working, a finished one as idle, and a dialog waiting for you blinks; the orange waiting ring no longer stands for all three. Reverses the rendering of #728. (#785)

### Fixed
- Send to background on a session that already has a background job relaunches that job instead of starting a new one, so the session keeps its name and never gains a (2) suffix. When Switchboard cannot tell whether that job's worker is still running, it refuses before typing anything; a job record with no identifiable conversation refuses a new background job, while a directory without a state file no longer blocks relaunching an identified job. (#785)
- After a reboot or restart, any tab attached to a background job, including one opened from the Agents view, comes back as the same job, with the same name, and is re-attached; other saved tabs keep restoring as indexing finishes, in their saved order. An unreadable job record or a worker that cannot be classified leaves the tab held with a reason, and a failed attachment lets the other tabs finish restoring. (#785)
- On Windows, a respawned background job can be respawned again or deleted once Switchboard verifies that it has stopped; on Linux and macOS, an unverified job still refuses these actions with a notice. A refused Respawn no longer tells you to retry Delete. (#785)
- A local session with a command still running in the background now shows the background-work icon instead of the orange waiting ring, including commands sent there with Ctrl+B or after a timeout, and returns to its usual icon when the command ends. Remote sessions are not covered. (#791)

## v0.0.100 — 2026-10-25

### New
- An automation trigger can send one Escape to a local session tab waiting on a dialog: a question, a permission prompt or another CLI dialog. The observed writer must belong to the target session and still be waiting when the key is sent; this is unavailable on macOS, for plain terminals or for remote sessions. (#780)

### Changed
- In the Agents view, Attach reads Go to tab when the agent is already open in a tab, and goes to that tab. (#546)
- A remote session open in a terminal can now be detached: Detach closes the terminal and leaves the session running on its host, and it reads Detached instead of Stopped. (#546)
- Background agents now have separate Detach and Stop buttons on their sidebar row, grid card and terminal header. Detach leaves the agent running without asking, as before; Stop ends the agent after a confirmation, as in the Agents view, whether or not it is open here. The stop button is called Stop session everywhere. (#546)
- Quit (Exit on Windows), Restart to update and window close offer to move eligible sessions to the background and stop the rest, waiting up to 10 minutes for working sessions to finish their turn. Moved sessions reattach at the next start; if one cannot move or the moved sessions cannot be saved, Switchboard stays open and stops nothing. (#546)
- Quit (Exit on Windows), Restart to update and window close now name the local sessions, plain terminals and panel shells that will stop, with Stop and Cancel choices. Unsaved edits are handled first; attached background jobs and remote sessions are identified as continuing. (#546, #562)

### Fixed
- On Windows, automation commands addressed by an earlier session ID or found through the session's state file reach their tab again when several sessions are open. (#780)
- Files outside a Git repository open from Touched when the system language is not English. Local Git errors are shown in English, and locked worktrees can be removed in any system language. (#754)
- Sessions resumed interactively no longer keep a background badge or appear as running background jobs because of an old daemon job file. (#764)

## v0.0.99 — 2026-10-21

### Changed
- The session header shows the same status icon as the sidebar row; hover it for what the session is doing and where it runs. (#563)
- Session tooltips say Open here, Attached here, Running in background, Running on a host or Running elsewhere; sessions awaiting restore say Not reopened · restores on click. The status bar and filter say open here, and Idle, Idle open here and Not running now differ by shape. (#563)
- A session's line in the sidebar no longer repeats the CLI's own status word (busy, idle, waiting, shell); hover the status icon to see it. Local and remote sessions show the waiting reason and status age on the line; for both, conversations with several parts use the latest part's status on the line and in the tooltip. (#563)
- The Agents view shows job states as Active, Blocked, Idle, Done, Stopped, Failed, External or Unknown, and screen readers announce each row's activity. Finished background rows in Agents, the sidebar and the grid now have tooltips that say Not running instead of Stale; jobs say Liveness unknown when neither a finished job state nor a live descriptor is available. (#563)
- Delete on a conversation that is running in Switchboard is now refused before its confirmation; stop it first. Delete, Delete worktree and Change path say why they cannot proceed before their confirmation, not after you confirm. (#565)

### Fixed
- Detaching from a background session now reads Detached, in its terminal and on its grid card, instead of Stopped: the session keeps running. A session whose process is gone without an exit Switchboard saw reads Not running, not Stopped. (#563)
## v0.0.98 — 2026-10-20

### New
- The Agents view can resume a conversation running outside Switchboard (External). It opens the conversation's latest part and asks first, as the sidebar does. (#567)
- A conversation made of several transcripts now shows N parts, and its menu lists the parts with View messages and Copy id for each. (#564)

### Changed
- Stop in the Agents view now asks first and says which job ends. Delete in the Agents view says why it cannot proceed before asking, not after. (#565)
- Archive folder names the sessions it would stop, local and remote, and says before its dialog when a background job keeps it from archiving. When it stopped running sessions, a notice offers Undo for about 10 seconds: it brings back the folder and its sessions and turns back on the schedules the Archive turned off; stopped processes stay stopped. An empty folder archives without a dialog and offers Undo. (#565)
- Archive on a session or a group of sessions now asks first when it would stop something running, and says what. Archiving sessions that are not running happens at once. Either way a notice offers Undo for about 10 seconds; processes it stopped stay stopped. (#565, #564)
- Detaching from a background session no longer asks first. A notice offers Undo for about 10 seconds, which attaches it again. (#565)
- Archive Project, in Project Settings and on a worktree, no longer asks first. A notice offers Undo for about 10 seconds. (#565)
- Stop on a conversation made of several parts now stops every running part after one confirmation that says how many run and where. Every Stop confirmation says what ends and that the conversation is kept; a part running as a background job keeps running and is stopped from the Agents view. (#565, #564)
- Switchboard remembers which part of a branched conversation you open, across restarts. It follows that part when it continues, and asks again only when a new part appears or your choice is gone. Choose part to open in the row's menu changes it; if there are no longer any parts to choose from, a notice says so. (#567)
- When a conversation continued in more than one place, one dialog lists each conversation once by the name, last activity and message count of the latest part it opens, the newest preselected, instead of asking once per session id. Choosing a conversation already open here shows its tab; otherwise, opening it checks whether any part is running elsewhere. (#567)
- Opening a session that is already running elsewhere, including one its scheduled task is running right now, says where it runs (pid, folder, start time, schedule name) and offers Resume anyway or Cancel. A background session Switchboard cannot attach to is refused with a notice that says why. (#567)
- A conversation the CLI continued under a new id now stays on one row when there is only one way it went. (#564)
- A conversation made of several parts now stays listed while any part is unarchived and is pinned when any part is pinned. Archive, Pin and Rename apply to every part at once, and its subagents are hidden only when the whole conversation is archived. (#564)
- Sessions are grouped by name only for scheduled tasks; other sessions are listed one per row. Scheduled runs from before v0.0.90 are listed one per row. (#564)
- Remote session rows no longer offer Delete, which could only be refused after opening its confirmation. (#566, #565)
- Disabled Respawn and Delete buttons in Agents now tell you to use the conversation's sidebar Stop or end its other process, according to where it is running. (#566)

### Fixed
- Background conversations keep their available activity and their parts together through temporary gaps in the daemon listing or session descriptors. Refreshes no longer replace a newer conversation list with an older result. (#719)
- Background conversations in worktrees keep their parts together, finished jobs clear older task activity, and blocked jobs keep their label in Agents and the grid. (#719)
- Automated command chains now recognize a recorded step and continue even when Claude keeps writing large API requests after it during a long turn. (#730)
- The sidebar keeps updating other projects when one project cannot be read. (#718)
- A session moved to the background with a typed `/bg` keeps one sidebar row and its name after a restart, including when its original transcript is written again. An already-open background tab keeps the conversation's name, pin and archive settings. (#718)
- A conversation whose only continuation no longer exists on disk opens directly, with a short notice, instead of asking or waiting. (#567)
- Reloading the window now names the session that was active when it cannot reopen because it is running elsewhere, needs a continuation choice, has continuations that could not be checked or is still missing after indexing finishes. New sessions and running terminals are no longer reported missing; a continuation check awaiting an automatic retry says so. (#729)
- If the project list cannot be loaded at startup, session restore waits and runs when a delayed retry succeeds. (#729)
- A restored conversation now reopens at its latest part and is no longer held with a notice when its apparent alternatives are its own parts. Real branches still wait for a choice from the sidebar. (#722)
- A conversation stays held during startup restore when an older part is running in the background, instead of attaching to that older part's job. A background job on its latest part still attaches. (#722)
- A blocked background job now shows the static orange waiting ring in the sidebar, grid and Agents view, including while attached, and keeps its Blocked label and tooltip. It still blinks when Claude separately asks for your attention. (#726)
- On Linux, Switchboard restarted by an update could no longer install the next update or open links in snap applications such as Firefox; it now restarts through your desktop session's service manager, so it keeps the rights the application menu gives it. (#590)
- A session open in Switchboard shows its green dot again, in the sidebar and the grid, while it is at rest; the orange waiting ring appears once Switchboard has seen Claude finish a turn in it. A plain terminal keeps its green glow. (#714)
- Search now finds a compacted conversation by text from any of its parts, and the subagents of its later parts are listed under it instead of under Orphan subagents. (#564)
- On a compacted conversation, Fork, Resume with config and View messages now use its latest part. (#564)
- Deleting a compacted conversation now deletes all of its parts, so newer parts cannot reappear as sessions; Delete asks you to retry if its parts changed after the preview. If a file cannot be removed, the conversation stays listed with its remaining parts and a message reports what was deleted. (#564)
- Run now on a schedule shows Launched! only after its shell starts. A refused launch or shell spawn failure leaves a dismissible notice saying why and how to retry; later command failures remain in the main log. (#566)
- A restore retry cancelled during indexing, even when indexing finishes during the restore, or blocked by a failed reload, now leaves a persistent notice telling you to open the session from the sidebar to retry restoring. A failed retry lists only the sessions that are still not open, and the "waiting for indexing" notice goes away once nothing is left to retry. (#666, #566)
- A session you send to the background after Switchboard restarts keeps its single sidebar row and its name, instead of showing a second row titled with the conversation's generated title. (#715)

## v0.0.97 — 2026-10-17

### Changed
- A background session's sidebar row no longer repeats its working status under its title; activity details are in the icon's tooltip. Only Needs attention (also when its activity details are unavailable), idle, blocked, finished, stopped, failed or unavailable states are written out. (#702)

### Fixed
- Sessions on a remote host show again whether they are working or waiting for you, instead of "Turn state unavailable". (#698)
- Typing in a terminal no longer stalls while other sessions or subagents are working: their last-activity times in the sidebar now update at most every 30 seconds, while new sessions and renames still appear right away. (#694)
- A session sent to the background no longer takes back an old name over one you gave it more recently. (#685)
- A session whose Claude process crashed no longer reappears in the sidebar as running after Windows reuses its process number. (#687)

## v0.0.96 — 2026-10-17

### New
- Markdown previews now render Mermaid diagrams in Agent Files, Work Files and the file editor. Invalid diagrams keep their source visible with an inline error; unchanged diagrams stay visible while the document refreshes. Newly rendered Gantt diagrams fit the current panel width. (#663)
- **Send to background**, in a running session's header and right-click menu, moves it to the Claude daemon and keeps it open as an attached tab, reattached after each restart. Remote, sandboxed and pre-launch-command sessions cannot move, and a busy session must be idle first; running subagents require confirmation because Claude may stop them. (#546)
- **Restore Sessions on Startup** has a new **Restore on click** option: the sessions open when Switchboard last closed are marked in the sidebar with an outlined dot, and each one is resumed only when you open it, by a click or with the previous/next session keys, instead of starting a `claude` process for every one at launch. **Don't restore** in a marked session's right-click menu removes it without starting it. (#441)

### Changed
- Remote hosts now use the label you choose in Settings in project headers, session badges, dialogs and messages. Hosts without a label show their SSH alias. (#677)
- Quitting Switchboard or installing an update gives pending settings and index changes up to 1.5 seconds to finish saving. A failed save cannot block quitting, and a failed update install keeps the app usable. (#616)
- Conversations now show the number of running subagents below their title, even when their child list is collapsed or filtered, replacing the green dots on child rows and collapsed carets. The grid shows the same count in place of coloured pills; no count appears when none are running or activity is unknown. (#627)
- The notice saying an archived remote session could not be stopped now stays until you dismiss it. Notices that close on their own wait while you point at or tab into them. (#566)
- Confirmations and error messages now use Switchboard’s own dialog, matching the rest of the app. Only the top dialog receives keys and keeps focus, with terminal typing, paste and app shortcuts paused while it is open; closing it gives focus back to the control that opened it when that control is still there. The unsaved-edits guard waits for pending questions, opens over other dialogs, and keeps its Save/Discard/Cancel layout: Enter saves, Escape cancels, and Tab or Shift+Tab moves between its buttons. (#585)
- **Archive Project** now keeps your settings and suspends schedules until you restore it from Settings → **Archived projects**. A separate **Delete Project** confirms the removal of settings, cache and schedule registration, while keeping your folders and files. (#568)
- Triggers reaching the same terminal run one at a time: a different id waits its turn and can expire as `not sent`, with ids matched case-insensitively. A cleared conversation is refused when its replacement is identifiable; a conversation continued into an unattached background job reports that it is not attached here, replaced terminals cause chains to be refused, and chains containing `/resume X` stop after the resume. (#592)
- Markdown previews now show a file's frontmatter as a readable header above its content, including its name, description and metadata. (#593)
- Closing the window (the close button, `Alt`+`F4`) asks for confirmation first, with Cancel selected; a window that is busy at that moment asks once it is free. Quitting from the ☰ menu (Quit, or Exit on Windows) does not ask again, and a quit from outside (a logout, an update install) is not stopped by the question. On macOS it asks "Close the window?": Switchboard stays in the Dock, but its sessions stop. If the window has stopped responding, a single close waits, and closing it again a few seconds later ends it; never while one of its own confirmation boxes waits for an answer. A window closed while it is still starting asks once it has loaded. (#478)

### Fixed
- A background session that watches an artifact shows its activity instead of "Activity unavailable"; an activity Switchboard does not know yet is named as unknown in the activity tooltip. (#684)
- A background session waiting for your next message keeps its bg badge and can still be attached or stopped from the Agents view. (#682)
- Renaming a session no longer reverts to an earlier name such as "name (3)" when its transcript refreshes. A later rename in the session itself can still update the displayed name. (#680)
- Starting Switchboard from a terminal inside Claude Code no longer makes its tabs take that session's name or write metadata into its transcript. Scheduled runs and background launches also start with their own session identity. (#670)
- In builds from main, completed subagents no longer remain in the running count, and subagent activity no longer causes continuous high CPU use and delayed terminal updates. (#667)
- Reopening or revealing a terminal no longer sends delayed terminal identification, status or colour replies into the conversation prompt. (#668)
- Failed Stop, Detach, Delete, Archive, Unarchive, Archive folder, background handoff and session restore actions now leave a dismissible message naming what happened, the reason and what to do next. Partial results say what succeeded, automatic indexing retries stay informational, and holds needing your choice stay visible. Later failures join their existing group; retrying one action keeps other errors visible. Failed manual background attachments keep your saved tabs unchanged. (#566)
- An attached tab left open when its background job finishes shows **Job done**, **Job stopped** or **Job failed** with the finished indicator. A resumed background conversation's status line shows its current activity instead of an old status and its age. (#654)
- On Windows, replacing a conversation transcript no longer leaves reopening or restoring it following an outdated continuation, or prevents Send to background from confirming its new destination. (#656)
- On Windows, automation triggers stop following an outdated conversation continuation when its transcript is replaced. (#652)
- Background conversations show their current turn and tasks in the sidebar and Agents view even before Agents is opened; outdated statuses no longer leave them marked as working, and resumed tabs keep their own activity. Blocked jobs show **! Needs your attention**, including while attached; background Agents rows no longer add `· busy` or `· idle`, and the sidebar shows activity alongside the job state, or simply **Job done**, **Job stopped** or **Job failed**, with the local job update time on hover. (#628)
- On Windows, replacing a local transcript no longer reports new activity for the conversation or its subagents. (#648)
- On Windows, running subagent counts update correctly when a conversation transcript is replaced, so finished tasks no longer remain shown as running. (#650)
- Grid cards now show the same activity glyph, attention, response-ready state and blue unread title as the sidebar, alongside the shared running-subagent count and violet tint while a busy head has running agents. A session running elsewhere is no longer labelled stopped just because this window has no terminal attached, and a terminal that exits keeps its exit reason in the footer. (#629)
- Conversation titles stay blue until you see their newly written output. Spinners, timer updates, redraws and restored history no longer make a title blue, and terminal output already visible stays seen when its transcript update arrives later. Visible output counts even without keyboard focus; selecting a conversation with hidden output, a scrolled-up terminal or a clipped grid card preserves unseen activity. A transcript viewer preserves unseen output written after it opened. Large tool results count too. (#626)
- Diagnostics traces summarize historical subagents separately from recent activity and distinguish inferred completion from recorded task completion, including when the parent session exits with agents still open. (#630)
- A conversation's spinner now animates while its current agent is in a turn. At the prompt, running background agents, shells, monitors or scheduled work use a static spinner; interruptions, errors and task notifications at rest no longer leave it spinning. The grid follows the same turn state, and older parts of a compacted conversation cannot animate its current part. (#625)
- The sidebar and Agents view keep attention and unseen responses ahead of the spinner. Waiting dialogs in Agents show **!**, and a live session whose turn cannot be determined says **Turn state unavailable**. Remote turn changes appear after the mirror refresh (about 15 seconds with the host watch, otherwise the configured pull interval). (#625)
- Waiting indicators clear when newer activity or transcript evidence arrives, including attached remote sessions whose clock differs from this computer's. Older activity and end-of-turn metadata writes keep the waiting indicator. Chained triggers wait for an ordinary stopped response to finish before sending the next step. (#625)
- Sending a conversation to the background keeps its existing row, original name, response-ready indicator, turn spinner, file panel and shell, including when the terminal exits before the background job appears. Its background badge appears on that same row, without a second conversation or a numbered collision name; reopening the original conversation keeps its own terminal, and its name, star and archive survive when the job finishes. (#639)
- Running subagents stay visible during long, silent tool calls when Claude records their launch, and disappear as soon as it records their completion. The sidebar and grid share the same running tasks; file activity remains the fallback for older records. Failed attempts to message a finished subagent no longer leave it shown as running, including overlapping attempts. (#624)
- When several subagents work under one conversation, each now shows its own activity, including the final update during a burst, for both local and remote sessions. (#622)
- Memory and Work Files lists open without blocking the window while sessions stream, and show their files before search indexing finishes, including when you reopen a list while its previous indexing is still running. Search indexing errors retry in the background without interrupting a list that is still loading. If loading fails, the previous list stays visible and a notice explains how to retry by reopening the tab. (#616)
- Reading old transcripts no longer marks sessions as Working or makes historical subagents appear active. Transcript writes still update activity, including a newly created transcript's first write and a final write during a burst. (#621)
- Background sessions appear in the sidebar before their first new turn, show a **bg** marker without opening Agents, and use the name you gave them in Claude Code unless you renamed them in Switchboard. A proven continuation stays on its conversation's row while the background job is live; finished jobs lose their marker even if their process remains open. Job progress avoids unnecessary sidebar reloads, and background updates continue after closing and reopening the macOS window. (#620)
- Opening or closing a session tab no longer clears running subagents reported by another session. After closing an attached background tab, its running subagents stay visible for up to a minute; closing a remote tab keeps its subagents visible while remote activity continues. (#623)
- Refresh screen holds the temporary resize longer so the running CLI redraws a garbled screen, and the replay of a hidden or reattached tab no longer answers stale terminal queries. (#603)
- Opening a compacted conversation that is not open now resumes its latest part, not the transcript from before the compaction. When both parts have open tabs, clicking the conversation shows the latest part's tab. (#564)
- The sidebar project list reloads without blocking the window. (#616)
- On Windows, opening a project with different letter case no longer makes its scheduled tasks run twice. Existing duplicate registrations are cleaned up automatically. (#607)
- Quitting while startup is restoring sessions no longer opens an extra new session on the next start or forgets a conversation being reattached in the background. (#550)
- On Windows, a `/compact` sent by an automation trigger is no longer reported as done because of a transcript file that was replaced while it waited. (#601)
- A session sent to the background is reattached at every restart, not only the first. (#546)
- Archiving a merged remote conversation now stops its live members even when the visible session is no longer running. Archiving a remote session whose host has not synced yet in this run (attached, or listed from the saved copy after a restart) now asks the host first, with the button busy, for up to 20 seconds. If the host does not answer, the session is still archived and a notice says it was not stopped and may still be running; archiving a folder or a group works the same way. A row whose host is disabled or removed archives as before. (#556)
- On Windows and Linux, automation triggers follow a running conversation when its id changes, except in WSL or the Linux sandbox. (#579)
- The New Session dialog now opens with focus on the selected permission mode, and Enter starts the session with that mode. Cancelling returns focus to the + button that opened the dialog; starting moves it to the new terminal. (#583)
- Tab and Shift+Tab now close the New session (+) menu and move on from its + button, instead of leaving the menu open with no way to close it from the keyboard. (#582)
- A quit that arrives just as a reload of the window is confirmed now waits for the open sessions to be saved before Switchboard closes, so the next start restores them. (#479)

## v0.0.95 — 2026-10-12

### New
- Global Settings now lets you receive beta versions before they reach the stable channel. Turn on **Receive beta versions** and save; turning it off keeps your installed version until a newer stable release is available, except a beta already downloaded, which still installs at the next quit. (#549)

### Fixed
- F6 moves focus out of the terminal to the sidebar, and Shift+F6 returns to the active terminal. The New session (+) menu now works from the keyboard, with arrow navigation and Escape to close. (#574)
- A session whose process has ended now stops showing as running without a manual refresh, including when it shares a merged row. A late transcript write from an ended session no longer leaves it showing Waiting for input. (#576)
- Buttons that appear only on hover now also appear with a focus ring when you reach them with the keyboard, in the sidebar, the grid and the file panel. (#574)
- Sessions running outside Switchboard, including remote sessions, keep their activity indicators when the sidebar refreshes or you toggle Show archived sessions. (#573)
- A session waiting for your input now shows an orange ring instead of the same grey dot as an idle one. In the Agents view, live jobs show green and finished ones dim. (#563)

## v0.0.94 — 2026-10-11

### Fixed
- Restoring sessions at startup reopens saved conversations that share a web-session row in the sidebar, keeping the saved conversation and its active tab. (#558)

## v0.0.93 — 2026-10-11

### New
- With Sandbox on, `SWITCHBOARD_SANDBOX_RW_SKILLS=1` or `SWITCHBOARD_SANDBOX_RW_AGENTS=1` in the Pre-launch Command lets the session create and edit skills or agents, in `~/.claude` and the project's `.claude`. Both are off by default: what the session writes there is loaded, and run, by later sessions outside the sandbox. (#483)

### Fixed
- Merged web conversations show their continuations' activity and focus the open tab on click, Refresh and Stop target the open or live continuation, Archive handles running parts and ended tabs, Delete stops a running representative but refuses open or live merged members, and remote sessions confirmed stopped no longer appear alive because of a stale descriptor. (#547)
- Switching terminal tabs no longer freezes the window for about two seconds, a regression introduced in v0.0.91. (#541)
- Switching to a hidden terminal tab no longer disposes and recreates its graphics context every time, which blocked the window for several seconds. The three most recently shown terminals keep theirs, and a context that has to be recreated is made once the tab is shown. (#526)
- In a sandboxed session, a repository or a `.claude` folder below an Additional Directory that is a symbolic link now has its Git config, hooks and Claude settings read-only, like one below a plain directory. Before, they were writable from inside the sandbox. Such a directory holding a `.claude` that is itself a symbolic link, or a repository Git cannot read, now refuses to start the session (status 125), as a plain directory already did, instead of starting it unprotected. (#538)
- A double click on a session in the sidebar opens it once, instead of sometimes starting two terminals that resume the same conversation. (#539)
- Closing the window or quitting no longer leaves Switchboard running when its window has stopped responding: the window closes as before, and once the system reports it not responding, about 5 seconds after the close, or once you close it again, it is closed anyway. A window still busy at that point is closed too, and its last unsaved changes to the list of open sessions are lost; one that recovers sooner closes normally. (#540)
- Archiving or deleting a session no longer fails with "cannot tell whether a background job is running this session" while a background job that has not received its first prompt yet is live. (#553)
- On Linux and Windows, `/clear` (or `/reset`, `/new`) in a session keeps the open terminal on its sidebar row, which now follows the new conversation, instead of listing that conversation as a separate session. The cleared conversation stays in the list as a past session, and a session quit after `/clear` before its first prompt comes back on restore as a new session in the same project. On macOS the new conversation is still listed apart. (#477)
- Quitting or closing the window saves the open sessions right away, so the next start restores the sessions that were open, not an empty or out-of-date list. (#479)

## v0.0.92 — 2026-10-10

### Fixed
- The Agents view shows a finished job whose conversation is still running as one live session, keeps its job id and state, and keeps jobs open here out of External. Respawn and Delete check whether the conversation is still held; Stop checks this only for a known finished job and keeps an attached tab open if refused. Transcript checks its file when clicked and explains when it is missing or not indexed yet. (#522)
- Conversations sharing a web session now keep their own older messages when another conversation continues later. Continuations stay with the conversation they continue, and previously missing local and remote conversations return after upgrading without blocking the interface while their history is indexed. (#524)
- On Windows, writing to a terminal that is closing no longer raises an uncaught main-process exception, including when closing an attached agent tab. (#517)
- Restoring a conversation that continued under another id now opens its continuation and saves the new id, waits and retries when indexing finishes, and keeps live continuations available before their first transcript is saved. Unrelated damaged or oversized records no longer block restore; multiple or unresolved continuations, including when process status cannot be read, stay saved with a notice to open the old session and choose a continuation or explicitly reopen the original. (#518)
- On Windows, a session running in one of Switchboard's own tabs no longer shows as an External session in the Agents view, and opening it no longer reports it as running in another process. The Agents header now also counts the External sessions it lists. (#521)

## v0.0.91 — 2026-10-09

### New
- Remote sessions now have a Touched list and can open its files read-only, with their HEAD diff inside the session's repository. The list stays visible with unknown disk states when the host cannot be reached. Password databases and private keys on the host are refused. (#454)

### Changed
- Changes, a pending Diff, Touched and Shell move to a vertical bar on the right, with rebindable Ctrl/Cmd+Shift+E/D/T/S shortcuts; Refresh and Stop sit beside the session id. Switching tools keeps your edits and an unanswered Diff until the CLI stops, forking keeps Changes open, the shell stays below every tool, and narrow windows keep the bar and session id visible while restoring your chosen widths when there is room. (#506)

## v0.0.90 — 2026-10-09

### New
- An Agents view lists the sessions the Claude daemon runs in the background (`claude --bg`) and the interactive sessions running outside Switchboard, grouped by state or by project and worktree. Open it from the people icon in the sidebar or with Ctrl+Shift+A (Cmd+Shift+A on macOS); attach to a live one by double click, stop, respawn or delete one, and start a new one with New agent. A background session that is running shows a `bg` badge in the sidebar and is attached instead of resumed. (#374)
- **Archive folder** on a project header opens a dialog that archives the folder's sessions and disables its enabled schedules, each optional, and hides the folder with its worktrees. The folder comes back, with its settings, when you add it again or a new session starts in it, and then offers to turn back on the schedules the archive disabled. (#473)
### Changed
- New scheduled task runs appear under a header named after their schedule, even with only one visible run. Schedules that use the same prompt stay separate; older runs keep their existing grouping. An old expansion choice is inherited only when it identifies one schedule across projects and hosts. (#489)
- Markdown files open formatted in Touched, with a toggle back to the source that is remembered. (#472)
- Clicking a file in the terminal, or a file Claude opens, shows it in Touched, at the top of the list as opened when the file tools did not touch it, with its diff against HEAD when it changed. A `path:line` link opens the source at that line, symbolic links open read-only, and files Claude opens get the panel's checks, which refuse credential paths, binary files and files over 2 MB. (#472)
- Sessions a program started through the Claude Agent SDK, such as headless runs or review agents, no longer fill the sidebar and grid. Turn off **Hide SDK-launched Sessions** in Global Settings to list them again. Sessions you have open, scheduled tasks and sessions you continued by typing in them stay listed, and the activity heatmap still counts the hidden ones. (#486)
### Fixed
- The New background agent dialog keeps fields inside their rows and aligns Project, Name and Agent. Permissions offer Accept Edits, Auto, Plan and Bypass, preselecting the project's mode when it is one of them and Accept Edits otherwise; additional directories use one path per line, preserving commas in paths. (#501)
- Automation triggers to a running background session now report `background session, not attached here` with its job id when no attach tab is open. Attach it from the Agents view to deliver the trigger through that tab. (#495)
- Opening a session while its scheduled task is running asks you to wait instead of starting a second process on the same transcript. Automatic restores skip it until the run finishes. (#484)
- A `/compact` trigger waits for compaction evidence before reporting confirmation, including when retained records follow it; a chain resumes once the session is ready, or stops without resuming if evidence misses its deadline. (#488)
- When the Claude CLI reports a session's id in a different letter case, the subagents that session started or finished during a turn now show up when the turn ends. (#487)
- A session that moves into a worktree while it runs stays in the sidebar, under its project, instead of disappearing while its terminal keeps running. A running session also stays listed when its transcript leaves its folder for any other reason. (#485)
- Worktree folders from another host, or whose repository is not listed, show in the sidebar instead of being nested under the wrong folder or not shown at all. The worktrees of a repository hidden with Hide Project stay hidden. (#473)
- Remote triggers refuse commands containing invisible format characters, default-ignorable characters or braille blanks, including joined emoji, emoji with variation selectors (such as hearts), soft hyphens and right-to-left marks. Fullwidth slash, exclamation and number-sign prefixes are refused too. (#440)

## v0.0.89 — 2026-10-04

### New
- Refresh a session's screen from the terminal header or its sidebar context menu. Returning to a solo tmux attachment refreshes it automatically; shared attachments redraw locally on demand without changing another client's window size. (#446)
- Back to list and Escape from a diff restore the Changes list with its scroll position and selection. (#444)
### Changed
- Touched keeps its file list above the editor with a resizable split, moves its explanation into an info dialog, and shares the Settings sort-control style. Settings selects gain the same hover and focus styles, and file and diff headers keep filenames visible when paths are shortened. (#467)
- File panels refuse to open or save paths inside `.git` (Windows short names included) and files that are not valid UTF-8, instead of rewriting their bytes, and no longer save through a symlink. This applies to files opened from terminal links too. (#450)
- Touched files open in the same editor as Changes, with a diff against HEAD when available and the same layout without a diff otherwise. Switching between Touched and Changes keeps each file's unsaved edits. (#450)
- Buttons and scrollbars throughout the app now match the dark theme, including file panel lists, file contents, and the Touched history controls. (#448)
- Touched opens on the last day's files, shows when each was last touched, and sorts by time or path. Show 10 more days extends the history, and reopening the tab reuses unchanged transcripts. (#444)
### Fixed
- Remote terminals recover normal resizing and refresh on return after other clients leave, and clear lingering connections after a restart within the same app profile. Separate dev and test instances keep each other's live terminals attached. (#452)

## v0.0.88 — 2026-10-03

### New
- Single triggers can send prompts to unattached remote sessions when the global `remoteTriggers` setting is enabled; it defaults to off and has no Settings control yet. (#437)
- A session's **Touched** tab, next to Changes in the terminal header, lists the files its file tools (Edit, Write, MultiEdit, NotebookEdit) touched, its subagents' included, with what is on disk now (present, gone, unreadable) and the tools and agents behind each. It works outside any git repository. It is not the complete set of files the session changed: files changed through Bash commands or scripts are not listed, and the tab says so. Local sessions only. (#309)
- With Debug mode on, the activity trace now records how hard each terminal is being drawn: once a second per session, how many writes reached it, how large they were and how often its glyph atlas was rebuilt, to tell a legitimately busy terminal from a runaway one. (#175)
- On a remote host with `tmux`, the project's `+` now starts a new Claude session there: pick or type a directory on the host, choose a permission mode, and Switchboard starts it in a tmux session and attaches to it. The directory must already exist on the host, `claude` must be on the PATH of an ssh command, and signing in is done on the host. (#218, #222)
- Each remote host in Settings has a **Check host** button: it reports whether the host is reachable, has `claude` (with its version), `tmux` and a `~/.claude`, and whether the account is logged in. For anything missing it shows the command to run on the host, with a copy button. It does not install, log in or write anything itself, and never copies or reads credentials. A login it cannot tell is shown as unknown, not as logged out. Linux hosts only. (#222)
### Changed
- A single trigger is no longer typed into a dialog such as a permission prompt or a question: with `wait: "none"` (write now, the default) it holds while the CLI shows a dialog, and with `wait: "idle"` until the CLI is at its prompt, up to its `timeout_ms`; then it fails `not sent` with a `reason` that says a dialog is open instead of being written into it. `wait: "none"` still writes at once while the CLI is busy. Without a readable CLI descriptor it is written as before. Input you type yourself in the terminal is never held back. (#379)
- Switchboard now checks once per host, at the first successful refresh and then every six hours (every 30 minutes while one is missing), whether `tmux` and `inotifywait` are installed. A host with `tmux` and no session running no longer shows attach as missing; a host without `tmux` no longer offers to attach to a session and opens its transcript, saying why in the tooltip; and the host's tooltip says when live updates are off because `inotifywait` is missing. On a remote host, the new-session button's tooltip now gives the reason, and Send a prompt… is disabled, with the reason, while no live session on the host reports a messaging socket. Stop is never disabled. (#218)
- A trigger that gave up waiting for a session now says, in its result file's `reason`, when the session was blocked on a dialog such as a permission prompt or a question: for a single trigger, a chain's first wait, and a chain step whose turn never finished. Without a dialog the result is as before. (#379)
### Fixed
- A trigger chain no longer stops after its first step while background agents are running: when the CLI keeps reporting itself busy but the session transcript shows the turn finished, with no new write for 3 seconds and no dialog open, the next step is sent, and the step's `ready_source` / `idle_source` in the result file says `transcript`. A step typed while the CLI reports busy, such as `/compact`, is confirmed once the transcript shows it and its turn finished (`confirm_source` says `transcript`), up to the step's deadline; past it, or after 30 seconds for a step other than `/compact` that never shows, the chain stops with `step not confirmed` and nothing more is typed. Give a chain that starts with `/compact` a `timeout_ms` of 600000. (#360)
- The Changes panel no longer shows `fatal: .git/index: index file open failed: Permission denied` now and then on Windows: a session's local changes are read one git call at a time instead of three at once. (#421)
- On Windows, closing or resizing a terminal at the moment its shell exits should no longer crash the whole app: a known cause is fixed in the terminal library. (#409)

## v0.0.87 — 2026-10-02

### New
- A remote host's project header now shows what the host supports: hover its status dot to see the highest capability reached (observe, liveness, inject, attach) and, for each one above it, why it is missing. (#218)
- A session's Changes panel also lists the changes in the worktrees its subagents are working in, under a header naming the agent and its branch. Those rows open as read-only diffs; a subagent that works in the session's own directory adds nothing. (#303)
- A live session on a remote host that is not open in a terminal has a Send a prompt… button on its row: type a text and it is written to the running session as a new prompt, without attaching. It needs `ncat` or an OpenBSD `nc` on the host, and is refused for a Windows host. The dialog says "Sent": the session's own status shows whether it picked the prompt up. (#219)
- A remote session that is not open in a tab and waits on a dialog on its host, such as a permission prompt or a question, shows the orange attention state, and its status line says what it waits for. It appears and clears with the next refresh of the host. (#394)
### Changed
- After three failed refreshes of a remote host in a row, a row that would have attached opens its transcript and says why in its tooltip, instead of failing when clicked. Stop is never disabled: it runs its own ssh. (#218)
### Fixed
- A step of a trigger chain, the first one included, is no longer typed while the CLI reads busy or waiting on a dialog: it waits for the CLI to be at its prompt, up to the step's deadline, then fails cleanly with a reason instead of being written; a step whose Enter did not start a turn is retried once, or stops the chain when that retry is withheld because the CLI is busy (for a local session, after waiting for the step to show in the transcript) or waiting on a dialog, or you have typed input pending, and is reported as "not confirmed submitted" instead of "sent". Without a readable CLI descriptor a step is still written as before, but no longer once its own deadline has passed. Single triggers are not covered. (#407, #360)
- After an upgrade, schedules keep running in a project that has settings of its own and in a git checkout that already holds a schedule; any other project, opened before the upgrade or not, runs no schedule until you open a session in it or add it. (#385)
- Stopping a terminal twice in quick succession, or resizing it while it is being stopped, no longer closes the Windows pseudo console twice, which could kill the whole app with no error. (#405)
- A sandboxed session, or a sandboxed schedule, whose Additional Directories include a `.claude` or `.git` directory, or a path inside one, is now refused instead of binding it read-write over its read-only protection; add the project directory instead. A session started in a `.claude` or `.git` directory is refused too, except below `.claude/worktrees`, and Additional Directories naming your home directory or a parent of it are refused however the path is written. A relative `add-dirs` entry in a schedule is taken from the schedule's directory. (#385)
- A session that has exited no longer keeps a busy dot in the sidebar, and the status bar's running count drops as soon as the session ends instead of waiting for the next refresh. (#375)
- Quitting, closing the window or reloading while a file in the file panel has unsaved edits now asks first, in any session, kept-aside tabs included: Save writes them (a file that changed on disk is not overwritten), Discard drops them, Cancel stays. If Switchboard does not answer within a few seconds, it closes anyway. (#373)
- The IDE Emulation label in a session's terminal header now says whether the CLI is connected: it reads "IDE Emulation" only while it is, "IDE Emulation: waiting for CLI" when Switchboard is listening but the CLI has not connected, and "IDE Emulation: failed" when it could not start for that session, with the reason in its tooltip. A session whose IDE Emulation port was already taken no longer shows the label as if it worked. (#320)
- On Windows, the file panel no longer opens or saves a credential file (such as one under `.ssh`) through its 8.3 short name or a `\\?\` path. (#390)

## v0.0.86 — 2026-10-01

### New
- A session that has a claude.ai bridge shows an Open on claude.ai button in its sidebar row, which opens that session on claude.ai; a session without one shows nothing. (#213)
- A schedule with `catch-up: true` in its front matter runs once, as soon as Switchboard starts or the machine wakes up, when it fell due while Switchboard was closed or the machine asleep, however many runs were missed in the last seven days. Without it, a missed run is still skipped. (#334)

### Changed
- Without `SWITCHBOARD_SSH_PATH`, the terminal attached to a remote session now runs the `ssh` found on your `PATH` before `/usr/bin/ssh` or the Windows system client, like every other remote operation. `SWITCHBOARD_SSH_PATH` must be an absolute path: a relative one is ignored, with a warning in the log. (#359)

### Fixed
- Hovering terminal output no longer freezes Switchboard when the session's working directory is on a slow network drive: the paths on the line are checked a few at a time without blocking the app. (#322)
- A sandboxed session can no longer leave behind something that runs outside the sandbox later: in `~/.claude` and in every `.claude` of the project, worktrees included, only the session's own state (its transcripts, todos, credentials) stays writable, each repository's config and hooks are read-only, other sessions' shell snapshots and session hooks are out of its reach, and its changes to `~/.claude.json`, where the MCP servers are, are dropped when it ends. A new `.git/commondir`, or a repository or worktree the session creates, still carries config and hooks git will follow. Change settings, permissions, plugins and MCP servers outside the sandbox; the Sandbox indicator's tooltip lists what stays writable. (#358)
- A schedule runs only in a project where Switchboard launched a session, or that you added with Add project; open a session once in a project whose schedules it never ran. Schedules you already have keep running if they are in a git checkout (or a project with settings of its own). A sandboxed schedule is sandboxed by the nearest project setting above it, and one whose `add-dirs` include a directory under your home that is not such a project is skipped, with the reason in the main log. (#358)
- A project that gets its first schedule after this change does not run it until you have opened a session in that project or added it with Add project; a schedule is no longer picked up just because its file appears in a project Switchboard has never recorded. (#372)
- The podman socket is no longer bound into the sandbox by default: through it a session can mount any host path into a container. Put `SWITCHBOARD_SANDBOX_PODMAN=1` in the Pre-launch Command to bind it. (#358)
- A sandboxed session reaches the API when `/etc/resolv.conf` links into `/run`, as with systemd-resolved on Ubuntu. (#367)
- The "Finishing indexing before restoring N sessions" bar no longer stays up when a saved session is not in the index: once indexing is over the session is dropped from the restore and a notice names it. (#376)
- A filter or a search no longer files the subagents of a hidden session under "Orphan subagents". With the starred, running or today filter on, they are hidden with their session; a search hit inside a subagent shows it under its session. The group keeps only subagents whose session is gone. (#356)
- A session started from a Switchboard that was itself launched inside a Claude Code session is now a top-level session: it saves its transcript and no longer inherits the parent session's id, socket or IDE link. `CLAUDE_CONFIG_DIR`, `ANTHROPIC_*` and provider switches are kept. (#378)
- A file with unsaved edits in the panel is no longer discarded when the session opens another file, proposes an edit, or a link opens Changes. It is kept aside, named above the file shown, and comes back when the diff or Changes closes, with a notice if the file changed on disk. (#364)
- Saving a file in the panel before its editor has finished loading no longer empties the file on disk; Save stays disabled until the file is shown. (#369)
- `SWITCHBOARD_SSH_PATH` now applies to every connection to a remote host, not only the attached terminal: the pulls, the copy of transcripts, the watch connection, stop and the Changes view use it too. Transcripts are copied with the `scp` beside it, or with `SWITCHBOARD_SCP_PATH` when set. (#359)
- The New Session and Resume Session dialogs no longer grow taller than a short window: they stay below the title strip, the title and the Start or Resume and Cancel buttons stay visible, and the options in between scroll. (#377)

## v0.0.85 — 2026-09-30

### New
- After an update, a "What's new" dialog lists the changes of every version since the one you last ran. Help → What's new opens it again for the current version. (#363)
- An untracked file's line counts show in the Changes list without opening it, and count in the header total. A row that cannot be counted says why: binary, too large, not counted, or count on open for a remote session. (#350)

### Changed
- The session header's controls sit in one row with one look: Sandbox and IDE Emulation are plain indicators, Shell and Changes are icon buttons that show when they are on, and Stop comes last. (#348)
- Whether the session runs is a dot before its name, and its tooltip says how the process ended: stopped, killed, or exited with a code. (#348)
- The Changes panel and its editor use the app's own look: icon buttons, the dark surfaces of the sidebar, a badge for each file's state, and softer diff colours. (#351)

### Fixed
- Saving from the file panel, the Memory panel or the MCP diff tab no longer overwrites a file that changed on disk since you opened it. You are told, and asked before your edits replace it. (#355)
- When an open file changes on disk, the panel reloads it if you have no unsaved edits, and otherwise keeps them and offers Reload or Keep my edits. It keeps noticing changes after the file is replaced, deleted or recreated. (#355)
- Switching tabs or sessions no longer drops a file tab's unsaved edits. (#355)
- A save that fails says "Save failed" instead of failing silently, including one that finishes after you switched to another tab. (#355)
- Once an MCP diff has been accepted or rejected, its tab's Save button is disabled, and its tooltip says why. (#355)
- Undo no longer brings back an edit made in another file, or before the file was reloaded. (#355)
- The Changes panel works when a session's directory is below the repository root; tracked files' diffs came back empty there. (#350)
- A file with a merge conflict is badged `U` (Unmerged) in the Changes list, instead of Added or Deleted. (#351)
- A plain terminal no longer types its `claude` shim into the shell, so the line stays out of your shell history and off the screen. (#352)
- Archiving a session no longer moves its subagents into "Orphan subagents". (#354)

## v0.0.84 — 2026-09-29

### New
- The window draws its own title bar: the sidebar's top row holds a ☰ menu button, and the window controls sit in the top-right corner. The window gains the height the frame took, and every menu shortcut still works. (#338, #341)
- Ctrl+- and Ctrl+0 zoom on any keyboard layout, AZERTY included, and so do the numeric keypad's +, - and 0. (#338)

### Fixed
- A session running in another process, another Switchboard or a CLI in a terminal, is no longer resumed automatically on a reload or a restore. A notice names the process, and opening the session by hand asks first. (#337, #343)

## v0.0.83 — 2026-09-29

### New
- Switchboard can report to a local ActivityWatch server the session you are looking at and every session that runs, without any prompt or transcript content. It is off by default: turn it on in Settings → Activity Reporting. (#326)

### Fixed
- A right-click in a session's terminal no longer pastes the clipboard into Claude Code's prompt outside Native mode, and the terminal keeps its focus. (#330)
- On Windows, the activity trace no longer leaves a rotated file behind. (#328)

## v0.0.82 — 2026-09-22

### New
- A path or a filename in terminal output is a link that opens the file in the side panel, at the line for `path:line`. Only a file the panel can open is underlined. (#319)

### Fixed
- The settings panel shows the value a new session gets. IDE Emulation showed as on while sessions started with it off. (#317)

## v0.0.81 — 2026-09-18

### New
- Click a file in the Changes list to edit it in place, under the list, with the diff updated as you type: inline, side by side, or plain. A save onto a file that changed underneath you is refused, not merged. (#302)
- A shell under the Changes list runs in the session's own directory, worktree included. It is not a session: it never shows in the sidebar. (#300, #305)
- Untracked files are listed in Changes with a real diff and line counts. (#298)

### Changed
- The Changes panel always opens, and says "No changes" or that the directory is not a git repository, instead of showing git's own error. (#305, #310)

### Fixed
- An exited plain terminal reopens as a terminal, not as a Claude session with no transcript. (#305)
- The sidebar no longer overflows the window by the status bar's height, which could clip the top row of icons until a reload. (#306)

## v0.0.80 — 2026-09-17

### Changed
- A `schedule-*.md`, a `CLAUDE.md` or a memory note reached through a symlink is listed in the brain tab, and a linked schedule can be run from it. (#294)
- A project-root `CLAUDE.md`, `GEMINI.md` or `agents.md` that links to a file outside every open project and outside `~/.claude` is no longer listed. To list it again, move the link's target into a directory you have opened as a project. (#296)

### Fixed
- A FIFO, a socket or a device named `CLAUDE.md` in a project no longer freezes the app. (#296)
- A file reached through a symlink is checked against the credential denylist before it is read, so a linked key or `.env` no longer reaches the search index. (#294, #296)
- An unreadable file in a scanned directory no longer hides the files listed after it. (#296)
- An attached remote session's row shows the session's title. (#293)

---

Older versions: see [GitHub Releases](https://github.com/devsuitup/switchboard/releases).
