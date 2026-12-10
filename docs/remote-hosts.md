---
covers:
  - "public/remote-activity-ui.js"
  - "public/remote-enrol-panel.js"
  - "remote-activity.js"
  - "src/main/remote/*.js"
---

# Remote Hosts

Switchboard can observe the Claude sessions of other machines you reach over
SSH. Their transcripts are copied into a local mirror, and their sessions
appear in the sidebar, the search and the stats beside your own. A live remote
session running in tmux can be attached to in a terminal, and any live remote
session can be stopped.

## Declaring a host

**Global Settings → Remote Hosts → SSH hosts to observe → Add host**. Each row
has:

| Field | Meaning |
|---|---|
| Toggle | Whether the host is observed |
| ssh alias | A host name or `Host` alias that `ssh` resolves — typically from `~/.ssh/config` |
| label (optional) | The name shown for the host throughout the interface, defaulting to the alias |
| New session… | Opens the remote session dialog, even before this host has any transcripts; save and enable the host first |
| Remove | Deletes the row |

An alias may only contain letters, digits, dot, dash and underscore (1 to 63
characters, starting with a letter or digit); a row that does not match is not
saved, and the page lists it. A duplicate alias keeps its first row.

**Refresh every** sets the minutes between full pulls: default 5, minimum 1.

Switchboard never stores or reads a key, a password or a port: it runs the
system `ssh` and `scp` with `BatchMode=yes`, so the host must be reachable
without a prompt (a key or an agent), and everything else — user, port, jump
hosts, `ControlMaster` — comes from your SSH configuration.

The settings are stored as `remoteHosts` and `remoteRefreshMs` in the global
settings. With no host declared, nothing runs: no timer, no ssh, no mirror.

### Which ssh and scp run

Every remote operation — the pulls, the watch connection, the probe before an
attach, the attached terminal, stop, and the Changes view — runs the same
`ssh`, the first of:

1. `SWITCHBOARD_SSH_PATH`, when it is set;
2. `ssh` from the `PATH` Switchboard was started with (`ssh.exe` on Windows),
   so a Homebrew OpenSSH on macOS or Git's ssh on Windows is found first;
3. `/usr/bin/ssh` on macOS and Linux, and on Windows `System32\OpenSSH\ssh.exe`
   or Git's `usr\bin\ssh.exe`, whichever exists first.

The pulls copy transcripts with `scp`, the first of:

1. `SWITCHBOARD_SCP_PATH`, when it is set;
2. the `scp` in the directory of `SWITCHBOARD_SSH_PATH` (`scp.exe` when that
   path ends in `.exe`), when that file exists;
3. `scp` from the `PATH`;
4. `/usr/bin/scp` on macOS and Linux, and on Windows
   `System32\OpenSSH\scp.exe` or Git's `usr\bin\scp.exe`, whichever exists
   first.

`scp` is always told to connect with the `ssh` chosen above (`scp -S`), so a
wrapper named by `SWITCHBOARD_SSH_PATH` also carries the copies. A wrapper with
no `scp` beside it leaves `scp` itself to steps 3 and 4; set
`SWITCHBOARD_SCP_PATH` when that is not the `scp` to run.

If a full-file copy times out (after 120 seconds by default), Switchboard
kills the copy's process tree (including SSH and its proxy), discards its
temporary file and retries once with `scp -O`, the legacy SCP
protocol. This handles hosts whose SFTP server never closes the session,
including OpenShell sandboxes. After a successful retry, later full-file
copies from that host use legacy SCP directly. If a remembered legacy copy
fails without timing out, Switchboard forgets that preference and tries SFTP once.
If it times out, the copy fails but later copies still use legacy SCP directly.
The choice is kept in memory, not saved in the host settings. Each attempt
has the same timeout; a timed-out copy is never accepted as complete, and an
existing mirrored transcript is kept until a copy succeeds. If legacy SCP
times out before it has succeeded for that alias, later copies skip the legacy
retry until a legacy copy already in flight succeeds or Switchboard restarts.
Every legacy success clears this timeout memory. Stopping a pull kills its
in-flight copy trees and prevents a pending protocol retry.

If the selected `scp` rejects `-O` as an unknown option or prints a usage line,
Switchboard keeps the original timeout failure and stops trying that option
with that executable for the rest of the run. Every failed legacy retry retains
the original timeout reason. Ordinary failures in default SFTP mode do not trigger
a protocol retry.

Both variables:

- must be absolute paths; a relative value is ignored, with a warning in the
  log, and the next step applies;
- must name an executable, not a script run through a shell: on Windows a
  `.cmd` or `.bat` file cannot be started (the log says so), so point at an
  `.exe`;
- are trimmed, and a blank value counts as unset;
- are read once per run of Switchboard: after changing them, restart it.

The search through the `PATH` and the system locations also runs once. An
`ssh` or `scp` it found that is later removed is searched for again at its
next use; one installed after nothing was found is seen after a restart.

### Check host

Each host row in Settings has a **Check host** button. It runs one read-only
`ssh` to the host and shows a checklist, one line per item with its status (ok,
missing or unknown), and for a missing or unknown item the command to run, with
a **Copy** button and where to run it:

| Item | What is read |
|---|---|
| ssh reachable | whether the connection (same `ssh`, `BatchMode=yes`) succeeded |
| claude CLI | whether `claude` is on the `PATH` of an ssh command, and its `--version` |
| tmux | whether `tmux` is installed; without it the host is observed but cannot launch or attach (optional) |
| `~/.claude` | whether the directory exists |
| account logged in | the exit status of `claude auth status` (0 logged in, 1 not) |

The check does not install, log in or write anything itself: the
commands it hands you are for you to run on the host (`ssh -t <alias>`).
Switchboard never copies or reads credentials. The login check does not open the
credentials file or test that it exists: it asks the CLI, throws away what the
CLI prints (which includes your email), and keeps only the exit status. When the
state cannot be told (an older CLI without `claude auth status`, no `~/.claude`
yet, `claude` missing, an unusual exit status) the line says *unknown — run
`claude` on the host once to log in*, never "not logged in".

Not verified: whether `claude auth status` itself refreshes or rewrites an
expired token, or makes network calls, when the CLI runs it on the host. The
check neither asks for nor sees any of that; it only receives the exit status.

Limits: the host must be saved first (the button checks the hosts in the saved
settings); a Linux host whose login shell is POSIX is required (the command is
not wrapped in `sh -c`), so a Windows host, or a host whose login shell is fish
or csh, is reported as not checked; only `tmux` is looked for. If the CLI is logged in only
through an environment variable set by an interactive profile, the check, which
runs in a non-interactive shell, reads "not logged in".

## Requirements on the host

- A Linux host (`/proc` is read for liveness, attach and stop), a POSIX shell
  and GNU `find`.
- The `claude` CLI writing its usual `~/.claude/projects/` transcripts and
  `~/.claude/sessions/<pid>.json` descriptors.
- For live updates: `inotifywait` (inotify-tools). Without it, only the periodic
  pull runs, and a warning is logged.
- For attach: `tmux` installed, and sessions started inside it.
- For the [Changes view](changes-view.md): `git`.

## What is copied

Each pull makes one ssh call that lists `~/.claude/projects` (transcripts and
subagent `.meta.json` files) and reads up to 200 session descriptors, each with
a liveness check of its pid. Only what changed is then fetched: a new file with
`scp`, a grown one by its new bytes only.

The mirror lives in the data directory, under `remote/<alias>/projects/`
(`~/.switchboard/remote/<alias>/` for an installed app). Limits per pull: 500
files and 256 MB — the rest waits for the next pull — and files over 64 MB are
not copied in full. Live sessions with larger transcripts get a separate,
bounded tail read for their turn state (at most 256 KiB plus one alignment
byte per changed live transcript, up to 200 per pull). These tails are not
available as transcripts, search results or message counts. A previously copied
complete transcript remains a historical snapshot until full mirroring can
resume. After ordinary mirror indexing, live session descriptors are published
before these tail reads; head-turn state is refreshed after them. Stop/restart
cancels the old tail pass and lets a new refresh start immediately. Tail cache
cleanup or inventory-write errors warn without failing the host refresh. A
listing of more than 20,000 entries is refused. A file deleted on the host is
deleted from the mirror only after a pull with no failure.

Besides the periodic pull, one long-lived ssh connection per host runs
`inotifywait` on `~/.claude/projects` and `~/.claude/sessions`, and triggers a
pull at most every 15 seconds when something changes. It is restarted with a
growing delay when it fails.

## In the sidebar

A remote host's project headers show its label before the project path, and
each session carries the label as a badge. The same name appears in action
tooltips, dialogs, notices and the archived-project list in Settings. Saving a
new label updates the sidebar immediately. An empty label, or a host removed
from Settings, falls back to its SSH alias; a disabled host retains its label.
The SSH alias still identifies the host in commands and saved project keys.
Their `+` starts a new session on the host when it has
`tmux` (see [Launch a session](#launch-a-session)); without it the button is
disabled and its tooltip says the host needs tmux.

A remote project whose only sessions are hidden SDK/headless runs still keeps
its header and `+`. Those sessions and their subagents remain hidden. Local
projects with only hidden SDK sessions have no header unless you explicitly add
the directory with **Add project**; their SDK sessions remain hidden.

### Status

The project header carries a dot for the host's state, with a tooltip:

| Dot | Tooltip |
|---|---|
| green | *N live session(s)* |
| grey | *no live session* |
| amber | *not yet synced with this host* |
| red | *host unreachable: &lt;error&gt;*, when it was last confirmed, and when the next attempt is |
| amber, pulsing | a reconnect in progress |

Hovering the dot also lists the host's capability: the highest of observe,
liveness, inject, attach and launch that its last refresh could confirm, and for
each one above it why it is missing (for example no live session reports a
messaging socket). Liveness and inject need a live session to read, so they read
as missing on an idle host.

Once per host, at its first refresh attempt and then every six hours (and on
**Reconnect**), one extra ssh asks whether `tmux` and `inotifywait` are
installed and nothing else; while one of them is missing it asks again every 30 minutes, so an install is noticed. A host with `tmux` and no session offers attach; a
host without it does not, even when a descriptor names a pane, and the dot says
so. A host without `inotifywait` says that only the periodic pull runs. When the
probe fails (timeout after 15 seconds, refused, unreadable answer), the host
stays as it was and the probe is tried again 30 minutes later: an unknown answer
is never shown as missing.
The probe runs after mirroring succeeds or reports a non-transport error. A new
host without a transcript directory can therefore confirm tmux and launch while
its mirror reports an error. An unavailable transcript directory leaves any
existing local mirror intact. An offline host skips the probe.

What the tier gates:

- **Attach.** A row attaches only when the host has `tmux` (as far as the probe
  knows) and the descriptor names a pane. Otherwise it opens its transcript, with
  the reason in its tooltip. After three failed refreshes in a row it also opens
  its transcript, whatever the probe said.
- **New session** is enabled when the host has `tmux` (probe answer, or a live
  session naming a tmux pane). Otherwise it is disabled and its tooltip gives the
  launch tier's reason: the host needs tmux.
- **Send a prompt…** is disabled, with the inject reason in its tooltip, while no
  live session on the host reports a messaging socket. A host whose refresh
  failed does not disable it: it runs its own ssh.
- **Stop** is never disabled, it runs its own ssh.

A failing host is retried with a doubling delay, up to 30 minutes, and never
dropped; one success resets it. **Reconnect** on the header retries at once and
restarts the watch connection. The sidebar's global refresh retries every host.

A live remote session shows the working spinner while its conversation head
has an open turn. A newer idle descriptor or terminal idle signal stops it;
silence alone does not. At the prompt, known background work uses a static
spinner. Attention and unseen responses keep priority in the same slot.
A live session without turn evidence says **Turn state unavailable**, unless
its descriptor already confirms the prompt. A session without a transcript
yet (before its first prompt) is listed under its directory's name.

Turn changes are read from local mirrored transcripts after each successful
host refresh, even when no files changed, so they can lag by about 15 seconds
with the host watch, or by the configured full-pull
interval without it (default 5 minutes). Refresh pulls the mirror sooner.
This adds no SSH polling per session.

A session that is not open in a tab and is waiting on a dialog on the host
(a permission prompt or a question) shows the orange attention state, and its
status line says what it waits for. The state comes from the session's
descriptor, so it appears with the next refresh (about 15 seconds with the host
watch, the pull interval without it) and clears the same way once the dialog is
answered. A session open in a tab keeps the terminal's own signals.

### Opening a session

- A **live session in tmux** — its descriptor names a tmux pane and its pid is a
  running `claude` — opens in a terminal attached to that tmux pane over
  `ssh -tt` (badge tooltip: *Live session on &lt;label&gt; — click to attach*).
  Switchboard finds the tmux socket from the process's own `TMUX` variable.
  When no other client is attached, it hides tmux's status bar, turns the mouse
  on and follows the window's size. Every attach carries a tag identifying its
  data-directory profile, this app instance and this attach. The profile is a
  random id created once in `app.getPath('userData')/remote-attach-profile-id`
  and reused after a restart. With `SWITCHBOARD_DATA_DIR`, the file lives in
  `<data-dir>/electron/remote-attach-profile-id`. Creation is exclusive; a
  corrupt or unreadable file remains intact and is logged, with a fresh
  in-memory id used for this run only.
  Switchboard detaches a listed client only when its readable tag identifies
  this profile and a different app instance, and its tty is a validated
  /dev/pts/N. The single-instance lock is per userData directory, so it proves
  that older instance of this profile is no longer running. Dev and test-pr
  instances with separate data directories can run beside the installed app;
  their live clients must remain attached. Hostnames are not used; idle time
  is not evidence.
  Once those clients are detached, the terminal opens solo immediately if no
  real clients remain. There is no three-second attach-time delay. The measured
  host sshd timeout is 60 seconds × 3: a cut connection can linger for about
  three minutes without this classification.
  Untagged clients, clients from another profile, unreadable environments,
  invalid ttys and another attach of this running instance are never detached.
  They keep shared mode and its fixed size. Shared terminals check every three
  seconds and follow the current local size once this exact attach is the only
  client left. Leaving a solo terminal restores the prior tmux options.
  Leaving the session ends the local ssh client only: the remote session keeps
  running, and opening it again reattaches. **Detach** on its sidebar row, grid
  card or terminal header does this without asking. Its label names the host,
  and the terminal reads **Detached**, with a banner saying where it keeps running.
- **Any other session** opens its transcript in the read-only viewer.

| Listed client's identity | Action |
| --- | --- |
| Same profile, different instance, validated /dev/pts/N tty | Detach; open solo if no real client remains and local size is valid |
| Different profile, including dev/test-pr on the same computer | Never detach; remain shared |
| Same instance, another attach | Never detach; remain shared |
| Missing, malformed or unreadable tag; invalid tty; failed detach | Remain shared |

Remote sessions get no [IDE emulation](ide-emulation.md), no
[panel shell](terminal.md#panel-shell) and no
[path links](terminal.md#clickable-paths). The [Changes view](changes-view.md)
works, read-only, by running git over ssh in the session's directory.

The [Touched list](touched-files.md) also works for remote sessions. It reads
the mirrored transcripts first, then checks the listed paths in one remote
batch on open or Refresh. Slow remote checks do not delay local lists, and
simultaneous refreshes share the pending check. If the host is unreachable, the list stays visible and the
disk state says **unknown**. Clicking a present file opens it read-only in
the shared editor, with its HEAD diff when it belongs to the session's
repository; other files open as plain text. A readable file also opens as
plain text when Git is absent or refuses the session directory. Files and
HEAD versions over 2 MiB are refused as too large. Password databases and
private key filenames are protected, and the panel cannot save remote files.
Disk checks and reads require the host's POSIX shell and GNU coreutils;
unsupported disk-check flags leave the rows unknown.

Returning to an attached terminal refreshes its screen automatically only
when it is solo, including after the other clients leave during an attach.
**Refresh screen**, beside Stop in the terminal header and in the sidebar
session context menu, also refreshes on demand. The control works for open
local terminals too. Refreshing a hidden terminal reveals it to fit its size;
the sidebar control is disabled when no terminal is open. The header control
is disabled when the session is not running. For shared attachments, explicit
Refresh only redraws the local buffer; it never resizes the ssh PTY.

## Stop, archive, delete

- **Detach** disconnects an attached terminal without stopping the remote
  session or asking for confirmation. On a merged row it detaches every open
  remote part; the grid card and header detach only their own tab. A notice
  offers **Undo** for 10 seconds when the session is attachable; Undo opens
  the row's attachable part again. Otherwise the notice is information only.
- **Stop** confirms once, naming the session and host for a single tab, or the
  count and locations of every running part for a merged row. It says the
  processes end and the conversation is kept and can be resumed. A host that
  has not synced yet has its parts listed as possibly running. Stop then ends
  each target's process on the host: after checking that the pid is still a `claude` process, it kills
  the session's tmux pane (or window), or sends `SIGTERM` and, 3 seconds later,
  `SIGKILL`. An absent session counts as stopped. An unreachable host is asked
  only once per action; the failure notice names every target left unstopped.
  Retry confirms and retries only the targets that failed.
- **Archive** stops a live session first, the same way. On a merged row, it
  checks each member's own live state before hiding the row. For an attached
  session, or a row listed from the saved copy after a restart, whose host has
  not synced yet in this run, it first tries a refresh, waiting at most 20
  seconds (also for a refresh already in flight) with the button busy. If the
  host does not answer, Archive still hides the row (it can be unarchived), skips
  the stop, and shows a notice naming the host: the session may still be
  running there. The same holds for folder and group Archive. A host that is
  disabled or removed is not asked, so its rows archive without a notice. A host
  that answers but refuses the stop still blocks the archive. A successful stop
  also closes the local attached terminal.
- **Delete** is absent from remote rows and their context menu: the mirrored
  transcript is a copy that the next pull would fetch again. The backend still
  refuses remote deletion if it is requested directly.

## Send a prompt

[Remote triggers](automation.md#remote-trigger-targets) can use the same socket
adapter when the global `remoteTriggers` setting is enabled (default off, no
Settings control yet). They share the Send dialog's 30-second dedupe and the
per-host-session bucket of 30 prompts, refilling one every two seconds. Only
single commands to unattached sessions use the socket; attached terminals keep
their existing trigger behavior. Results say `assumed` on success and
`send unconfirmed` when a write may have happened. Remote idle waits read two
completed pulls passively; they never request a refresh.

A live session that is not attached in a terminal has a **Send a prompt…**
button next to Stop. It opens a small dialog; Send (or Ctrl+Enter) writes the
text to the running session as a new prompt. The dialog says *Sent*, never
*delivered*: nothing comes back on that channel, so Switchboard cannot know the
session read it. Read the result in the row's status, which the next refresh
picks up from the session's descriptor.

How it works: the session's descriptor names a messaging socket
(`messagingSocketPath`). Switchboard runs one `ssh` to the host, checks that the
pid is still a `claude` process and that the socket exists, then pipes a single
line of JSON into the socket with `ncat --send-only -U` or `nc -N -U`. The text
travels on ssh's standard input only, never on a command line.

- The host needs `ncat` or an OpenBSD `nc` that supports `-U` and closes on end
  of input. A BusyBox `nc` has no `-U`; the dialog then says nc was not found.
- The socket path is read from the descriptor on the host, never typed or sent
  by the interface, and must be an absolute `.sock` path of plain characters.
- A prompt is limited to 1 MiB once encoded. The same text sent to the same
  session twice within 30 seconds is refused here, because the session would
  drop it.
- A host running Windows is refused: its channel needs the session's key file,
  which Switchboard does not read.
- A session attached in a terminal is refused: type in the terminal.

## Launch a session

Before the first transcript exists, use **Global Settings → Remote Hosts →
New session…** on the host's row. Save the host with its toggle enabled first.
The dialog asks for an absolute POSIX directory on that host; it starts empty
and suggests any known project paths. This entry uses the same launch checks,
permission options and tmux attachment as the project `+`. The main process
refuses the launch if tmux has not yet been confirmed or is missing; the
terminal displays the reason. Use Check host to diagnose missing tools.

The `+` of a remote project opens a dialog: the directory (a list of the host's
known project paths, or any absolute path typed) and the permission mode, with
Dangerous Skip as locally. Start runs one `ssh` that checks the directory
exists (`test -d`), that `tmux` and `claude` are found, then starts
`claude --session-id <uuid>` in a new detached tmux session named
`switchboard-<first 8 of the uuid>`, in that directory. The uuid is generated
by Switchboard. Switchboard then attaches to the new pane the way it attaches to
any running session, so you land in it.

- Only tmux hosts can launch. There is no launch without a multiplexer. A failed
  last refresh does not disable it: it runs its own ssh.
- A directory that does not exist on the host refuses the launch, and the
  terminal tab says so.
- Authentication is done on the host, by you. Switchboard copies no credential;
  a CLI that is not logged in shows its own login prompt in the pane.
- `claude` must be on the `PATH` of a non-interactive ssh command. When it is
  only added by an interactive shell profile, the launch says it was not found.
- The directory may only contain letters, digits, space and `. _ + @ : , = / -`,
  must be absolute and must not contain a `..` segment. Anything else is refused
  before ssh runs.
- Only the permission mode maps to a CLI flag. The local dialog's worktree, Browser,
  sandbox, pre-launch command and additional directories do not apply to a remote
  launch.
- Stop works as for any remote session: it kills the pane, never the tmux
  session. Closing the only pane of a session ends that session.
- Linux hosts only, as for attach.

## Known limits

Session ids are not namespaced per host. Two hosts with a session of the same
id would share its pin, name and archive state.
