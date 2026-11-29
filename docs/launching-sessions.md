# Launching Sessions

A Claude Code or Codex session started, resumed or forked from this machine's sidebar is a
`claude` or `codex` process in a terminal (a PTY) owned by the app. This page covers how
one is started, resumed or forked, and with which options.

Not every session Switchboard lists is one of these. A
[scheduled task](automation.md#schedules) runs headless, with no terminal, by
default; one with `run-as-background: true` runs as a background session you
can join (see [Join a scheduled run](automation.md#join-a-scheduled-run)). A
[background agent](background-agents.md) runs under the Claude CLI's daemon;
clicking its row attaches (`claude attach`), and detaching leaves the session
running. A session on a [remote host](remote-hosts.md)
runs on that host. A `claude` started in an outside terminal belongs to that
terminal ([Sessions live in another process](#sessions-live-in-another-process)).

## The "+" menu

The `+` on a project header offers entries for each enabled CLI, plus Terminal:

| Entry | What it does |
|---|---|
| **Claude** | Starts a new session at once, with the project's effective settings |
| **Claude (Configure...)** | Opens the New Session dialog, pre-filled with those settings |
| **Codex** | Starts a Codex session with the configured Codex defaults — see [Codex sessions](#codex-sessions) |
| **Terminal** | Opens a plain shell in the project directory — see [Plain terminals](#plain-terminals) |

"Effective settings" are the project's own values where it overrides them, the
global values otherwise, and the built-in defaults where neither was ever saved
— see [Settings reference](settings.md).

A new session's row appears before its CLI has written its transcript.
Switching a CLI off removes its launch entries; open tabs keep running.

## Codex sessions

Choose **+ → Codex** to start in the project directory. In
[Settings → Sessions → Codex](settings.md#cli-agents-and-codex), set
Codex sandbox, approval, model and reasoning effort; **Codex default** leaves
the corresponding option to Codex's own configuration. These are separate from
Claude's permission modes and Linux bubblewrap sandbox.

Click a Codex row to run `codex resume <id>`; **Fork session** runs
`codex fork <id>`. Both use the directory recorded for the session and refuse
if that directory no longer exists. A missing resume transcript starts a fresh
Codex session. A new or forked tab adopts its real id after Codex writes its
rollout. A fork must carry this tab's launch marker: without it, the tab stays
open but is not linked to a guessed sidebar row.

Codex sessions support search, the message viewer, Changes, the panel shell,
activity states and statistics. Switchboard does not provide Codex background
jobs, schedules, SSH sessions, IDE emulation or detection of a Codex process
already running elsewhere. Codex subagent rollouts are not listed at all. Deleting a Codex transcript
from Switchboard is refused. The Claude options below apply to Claude launches.

## New Session dialog

| Field | Passed to `claude` as |
|---|---|
| Permission Mode | `--permission-mode <mode>`, or nothing for **Default** |
| Dangerous Skip | `--dangerously-skip-permissions`, instead of a permission mode |
| Worktree, with an optional name | `--worktree [name]` — see [Worktree sessions](worktrees.md) |
| Browser: Off / Claude in Chrome | Off passes no browser flag; Claude in Chrome passes `--chrome` |
| Sandbox (Linux only) | the session runs under bubblewrap — see [Sandbox](sandbox.md) |
| Pre-launch Command | written in front of the `claude` command |
| Additional Directories | one `--add-dir <dir>` per comma-separated entry |

The Browser default uses the `browserMode` setting (`off` or `claude-in-chrome`).
A saved `chrome` setting is read as the matching choice: `true` selects
**Claude in Chrome**, and `false` selects **Off**.

**Start** (or Enter outside a text field or a list) launches; **Cancel** or Esc closes the
dialog. The values apply to this launch only; they are not saved.

### Permission modes

| Button | Value | Description shown |
|---|---|---|
| Default | none (no flag) | Prompt for all actions |
| Auto | `auto` | Classifier allows routine work, stops for risky actions |
| Accept Edits | `acceptEdits` | Auto-accept file edits, prompt for others |
| Plan Mode | `plan` | Read-only exploration, no writes |
| Don't Ask | `dontAsk` | Auto-deny tools not explicitly allowed |
| Bypass | `bypassPermissions` | Auto-accept all tool calls |
| Dangerous Skip | `--dangerously-skip-permissions` | Skip all safety prompts |

A Switchboard on which Permission Mode was never saved launches with `auto`.
Saving **Default** stores an explicit "no mode", and sessions then launch with
no `--permission-mode` flag.

### Pre-launch Command

The command is prepended to the `claude` invocation, as in
`aws-vault exec profile -- claude …`. It may only contain letters, digits,
spaces and `- _ . / \ : =`; anything else refuses the launch with that message.
That covers a wrapper (`aws-vault exec profile --`), an environment assignment
(`env VAR=value`, or `VAR=value` alone) and an absolute binary path.

## How the command is built

### Custom arguments

In **Settings → Sessions → Claude**, **Custom Arguments** adds text after the
generated Claude arguments. **Project Settings → Launch → Claude** can override
it for local launches; an empty override removes the global arguments. It applies
when starting, resuming or forking, including the Configure dialogs and scheduled
runs. Remote launches use only global arguments, never a matching local project's
override. Sandbox launches pass the same arguments through the wrapper.

**Settings → Sessions → Codex → Custom arguments** is a separate global field
for Codex starts, resumes and forks. Both fields default to empty. They do not
change running sessions, plain terminals, or attachment to an existing process.

Write one line using the selected shell's argument quoting, for example
`--settings '{"outputStyle":"Learning"}'` in bash or PowerShell. On cmd, use cmd's
quoting rules instead. Remote text is passed to the remote POSIX shell as typed,
including its expansions and operators. Interactive launches likewise interpret
the text in the selected shell; it is not escaped as one argument.

Windows schedules under cmd or PowerShell keep the direct executable/npm target
route. Their custom text is split into literal arguments: whitespace separates
tokens, single or double quotes group text, an empty quoted string is an empty
argument, and doubling a matching quote inside quoted text inserts that quote.
Backslashes are literal, including a trailing backslash in a quoted path.
Unclosed quotes are refused. Variables, operators and backticks are literal;
there is no shell expansion. These tokens are appended to the generated argv
and passed through the same exact Windows resolver as a schedule without custom
text. Other schedule profiles retain their shell's quoting and expansion.

Newlines, tabs and other control characters are rejected by Settings and again
before launch. Generated arguments keep their existing shell escaping, and the
whole remote command stays quoted while it passes through SSH and tmux. The
validated remote base command keeps its original space-joined form; custom text
is appended only when nonempty.

### Generated arguments

- A new Claude session gets `--session-id <uuid>`, so its row and its transcript share
  an id from the start.
- Opening an existing session runs `claude --resume <id>` in the directory
  recorded in its transcript. For a session started in a worktree, that is the
  worktree, not the repository. Resume and fork refuse if that directory no
  longer exists.
- A session whose row exists but whose transcript was never written (a launch
  that failed at once) is started with `--session-id` and the same id, rather
  than resumed — and, like any start, gets `--worktree` when the effective
  settings have Worktree on.
- On bash, zsh, sh, dash and ksh the command starts with `cd <directory> &&`,
  so a shell profile that changes directory cannot move `claude` elsewhere.
- The command runs in the shell chosen by **Shell Profile**. **Auto** takes
  `$SHELL`; without it, `/bin/zsh`, `/bin/bash` or `/bin/sh` on macOS and
  Linux, and Git Bash, MSYS2 bash or `%COMSPEC%` on Windows. Bash and zsh are
  started with `-l -i -c`, fish and nushell with `-l -c`, so the profile's
  `PATH` and version managers apply.
- With [IDE emulation](ide-emulation.md) on, `--ide` is added.

## Resume dialog

**Resume with config** opens the launch form for the session's own CLI. A
Claude session offers Permission Mode, Browser (Off / Claude in Chrome) and
Sandbox (Linux). A Codex session offers Sandbox, Approval, Model and Reasoning
effort. Both offer Pre-launch Command and Additional Directories. The fields
are shared with New Session, and apply to this launch only.

The dialog displays the recorded working directory, falling back to the
project directory when unavailable. It has no Worktree option: a resumed
session keeps its original directory. The form shows the project's effective
settings for the session's runtime. Codex default leaves a setting to the CLI's
own configuration.
The model list comes from Codex's local model cache; a configured model absent
from that list remains selectable.

Resume runs `claude --resume <id>` or `codex resume <id>` according to the
session. Codex controls never add Claude permission, browser or bubblewrap
flags; Claude controls never add Codex sandbox or approval flags. For Codex,
Additional Directories is passed only with Workspace write or Full access.

## Fork

**Fork session** on a Claude row starts a new session with
`claude --resume <id> --fork-session --session-id <new-id>`, using the project's effective settings —
including Worktree, which adds `--worktree [name]`: the fork then runs in a new
worktree (see [Worktree sessions](worktrees.md)). The CLI copies the conversation into the new session; the original is left
as it was. The new row appears at once with its allocated id. If the CLI
writes a different id, Switchboard waits 10 seconds from launch for the requested
transcript before considering another file. Its fallback compares the first copied
turn (UUID, type and complete message) with the source, including compact summaries
more than 8 MiB behind the source’s end. Candidate headers are limited to 8 MiB.
After checking the source’s first turn, the fallback searches backward asynchronously
in 4 MiB chunks, stopping at the latest compaction boundary, 64 MiB, or a cooperative
250 ms deadline per attempt. Hitting a limit allows one later retry, then stops.
History outside those bounds may remain unlinked. After the grace period, identical
copied history cannot distinguish this fork from a foreign fork of the same source;
unclaimed matches are assigned in directory order.

For Codex, see [Codex sessions](#codex-sessions). For a first session on an SSH
host, use **New session…** on a saved, enabled host in
[Settings → Remote hosts](remote-hosts.md); no indexed project is required.
[File triggers](automation.md) can also create named Claude sessions.

## Plain terminals

**Terminal** in the `+` menu opens your shell in the project directory, as a row
with a terminal badge. Inside it, `claude` is a shell function that prints
*To start a Claude session, use the + button in the sidebar.* and returns 1:
Claude sessions are started from the sidebar, where Switchboard can track them.
The panel shell gets the same function.

For bash, zsh and fish on Linux and macOS, the function is defined without
being typed into the shell, so it appears neither after the prompt nor in the
shell's history:

| Shell | How |
|---|---|
| bash (Linux, macOS) | `bash --rcfile <data dir>/shell-init/bashrc -i`: a non-login shell whose rcfile reads what a login shell would (`/etc/profile`, then the first of `~/.bash_profile`, `~/.bash_login`, `~/.profile`), then defines the function. Being non-login, `logout` refuses (use `exit`) and `~/.bash_logout` does not run |
| zsh (Linux, macOS) | `ZDOTDIR=<data dir>/shell-init/zsh`; the generated files source yours, then define the function |
| fish | `--init-command` |
| sh, dash, ksh and other POSIX shells, WSL, bash on Windows (Git Bash, MSYS2) | the definition is typed into the shell 300 ms after it starts, led by a space and followed by `clear`. It stays out of the history only where the shell ignores space-led lines (bash's `HISTCONTROL=ignorespace`/`ignoreboth`, Ubuntu's default; zsh's `HIST_IGNORE_SPACE`) |
| PowerShell, cmd, nushell | no function |

The generated files live in `shell-init/` in the data directory, next to
`switchboard.db`; nothing under `$HOME` is written.

When a terminal's shell exits, its view closes and its row leaves the sidebar;
**+** → **Terminal** starts a new one.

## Sessions live in another process

For Claude sessions, resuming a session that another process is already running — another
Switchboard instance, or `claude` in an outside terminal — would start a second
CLI on the same session, and both would write its transcript. Switchboard reads
the CLI's own `~/.claude/sessions/<pid>.json` descriptors to detect this,
ignoring the processes it runs itself:

- A click asks with **Resume anyway** or **Cancel**, naming the conversation,
  pid, folder and start time when known. A running scheduled task gets the same
  question, with its schedule name. The warning says both processes write the transcript.
- A background session attaches by its job id; without one, a notice explains
  why it cannot attach and points to the Agents view.
- An automatic resume skips such a session without asking: the
  [session restore](session-restore.md) at startup and the reopening of the
  active session after a renderer reload both name the skipped session in a
  dismissible notice. When both run, the same session is listed only once.

The descriptor file is the CLI's, and undocumented. When it is missing or
unreadable, the check finds nothing and the resume goes ahead.

## Shell and environment

When launched from a Claude Code shell, terminals drop its inherited
`GIT_EDITOR=true`; a value set independently is kept. On Windows, Claude
launches through PowerShell preserve quoted and multiline arguments; a launch
that exceeds the supported command length is refused with an error.

Sessions run with `TERM=xterm-256color`, `COLORTERM=truecolor` and
`TERM_PROGRAM=iTerm.app`; the last one makes Claude Code emit the OSC 9
notifications that drive the [attention indicator](notifications.md).
