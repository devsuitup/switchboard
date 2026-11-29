---
verified: 688565ff 2026-11-29
covers:
  - "src/main/terminals/plain-terminal-shell.js"
  - "src/main/terminals/shell-profiles.js"
---

# Context: plain-terminal

**Purpose**: a plain terminal (sidebar "+" → Terminal, and the panel shell of
[panel-terminal](panel-terminal.md)) is the user's own shell plus a `claude`
function that prints *"To start a Claude session, use the + button in the
sidebar."* and returns 1, so typing `claude` does not start a session
Switchboard does not track. Only `claude` is shimmed: `codex` (or another CLI)
runs the real program, which Switchboard does not track as a session it
launched.

The shim must be defined without being typed into the shell: a typed line is
echoed after the prompt until something clears it, and the interactive shell
records it in its history like any command the user typed.

## Key files

| File | Role |
|---|---|
| `src/main/terminals/plain-terminal-shell.js` | `plainTerminalLaunch()`: args, env and fallback line per shell. `ensureInitFiles()`: writes the generated startup files (content defined here). |
| `main.js` (`open-terminal`, `isPlainTerminal` branch) | Env = `cleanPtyEnv` plus the terminal variables and `CLAUDECODE=1`; spawns what `plainTerminalLaunch()` returns; when `launch.typed` is not null, schedules the typed fallback below. |
| `src/main/terminals/shell-profiles.js` | `shellArgs()`, the args every other spawn uses. No command: `-l -i` for bash, zsh, `sh`, fish, nushell; WSL `-- bash -l -i`. With a command (e.g. `headlessClaudeLaunch`): fish and nushell get `-l -c <cmd>`. |
| `src/main/shared/clean-env.js` | The base env: drops inherited Claude Code session markers and, when one was found, their `GIT_EDITOR=true` residue ([ipc-bridge](ipc-bridge.md), "Clean child environment"). |
| `test/plain-terminal-shell.test.js` | Args and env per shell, the generated files run by real bash and zsh, the `main.js` wiring. Real-shell tests skip on Windows, and elsewhere when the shell is not on `PATH`; `SWITCHBOARD_TEST_BASH` / `SWITCHBOARD_TEST_ZSH` name one off Windows. |

## Where the generated files live

```
<data dir>/shell-init/        next to switchboard.db
  bashrc
  zsh/.zshenv  zsh/.zprofile  zsh/.zshrc  zsh/.zlogin
```

`SWITCHBOARD_DATA_DIR` therefore isolates them. `ensureInitFiles()` writes them
on a process's first plain terminal, so a new version's content lands at the
next launch; later terminals only check that they exist and rewrite all if any
is missing — a deleted `--rcfile` would start bash silently with none of the
user's startup files and a bare `PATH`, and zsh with none of theirs. No user
startup file is written or changed; `shell-init/` itself is under the data
dir: `~/.switchboard` for a packaged launch, `~/.switchboard-dev` unpackaged,
or `SWITCHBOARD_DATA_DIR` when set. On a write failure a warning is logged,
bash and zsh get the typed fallback, and the next terminal retries.

zsh may add its own `zsh/.zcompdump` (Ubuntu's `/etc/zsh/zshrc` runs
`compinit` while `ZDOTDIR` points there, and `compinit` keeps its dump in
`$ZDOTDIR`); the next plain zsh reuses it, and `ensureInitFiles()` neither
writes nor removes it.

## Mechanism per shell

| Shell | How the shim gets in | Typed? |
|---|---|---|
| bash (Linux, macOS) | `bash --rcfile <shell-init>/bashrc -i` | no |
| zsh (Linux, macOS) | `ZDOTDIR=<shell-init>/zsh`, args unchanged (`-l -i`) | no |
| fish (any platform) | `--init-command 'function claude; …; end'` appended to its `shellArgs()` (`-l -i`; none for a Windows `fish.exe`, which `shellArgs()` does not recognise) | no |
| PowerShell, cmd, nushell | none: the shim is POSIX syntax | no |
| every other shell (sh, dash, ksh, tcsh, csh); WSL; on Windows every shell not above (Git Bash, MSYS2, zsh) | the line is typed, **led by a space** | yes |

The shim is never injected by setting `ENV` or `BASH_ENV` (values inherited
from Switchboard's environment pass through unchanged): both name a *file*, not
code, and every non-interactive bash reads `BASH_ENV`, so it would reach every
script run from the terminal.

### bash: `--rcfile`, and the login startup it replaces

bash ignores `--rcfile` in a login shell, so the terminal is a non-login
interactive shell whose rcfile does the login startup in bash's documented
order: `/etc/profile` if it exists; the first existing of `~/.bash_profile`,
`~/.bash_login`, `~/.profile`; then the shim and `export -f claude`, so child
bash processes inherit it. The user gets what a login shell reads, and only
that: `~/.bashrc` is read only if one of those sources it (Debian and Ubuntu's
default `~/.profile` does).

Consequences of not being a login shell:

- `shopt -q login_shell` is false and `logout` refuses (use `exit`); a user
  `~/.bashrc` branching on it takes the non-login branch (not verified).
- `~/.bash_logout` does not run.
- With `SYS_BASHRC` (Debian, Ubuntu), `/etc/bash.bashrc` runs twice: before
  the rcfile and from `/etc/profile`.
- On Fedora and RHEL, `/etc/bashrc` re-sources `/etc/profile.d/*.sh` when
  `! shopt -q login_shell`, so it probably runs twice (not verified).

### zsh: a generated `ZDOTDIR`

zsh reads `.zshenv`, then `.zprofile` (login), `.zshrc` (interactive),
`.zlogin` (login), each from `ZDOTDIR` *as it is at that moment*. Each
generated file:

1. gives `ZDOTDIR` back its user value, unset when there is none (so a
   `~/.zshenv` written as `ZDOTDIR=${ZDOTDIR:-$HOME/.config/zsh}` still takes
   its own default);
2. sources the user's file of the same name from `${ZDOTDIR:-$HOME}` at top
   level (inside a function the user's `typeset` would become local);
3. records the user value again (the user's `.zshenv` conventionally sets it);
4. except `.zlogin`, points `ZDOTDIR` back at the generated directory, so zsh
   reads the next generated file.

`.zshrc` defines the shim after the user's `.zshrc`. `.zlogin`, read last,
restores the user's `ZDOTDIR` for good and unsets its `_sb_*` variables, so
child shells, `.zlogout` and programs see the user's configuration. A
`ZDOTDIR` in Switchboard's environment is handed over as
`SWITCHBOARD_USER_ZDOTDIR` (an inherited one is dropped first) and unset by
`.zshenv`.

Limits:

- zsh is always started as a login shell (`-l -i`): a non-login zsh never
  reads `.zlogin`, and `ZDOTDIR` would stay on the generated directory.
- A `/etc/zshenv` (or `/etc/zsh/zshenv`) assigning `ZDOTDIR` unconditionally
  runs before the generated `.zshenv`, so zsh never reads the generated files:
  no shim, nothing typed either.
- A user `.zshenv` setting `NO_RCS` stops zsh before `.zshrc`: no shim, and
  `ZDOTDIR` stays on the generated directory.
- zsh has no `export -f`: a child bash runs the real `claude`.

### Everything else: the typed fallback

` claude() { … }; export -f claude 2>/dev/null; clear`, leading space
included, is sent in one write attempt scheduled 300 ms after the spawn:
skipped if the PTY is disposed by then, write errors ignored. bash with
`HISTCONTROL` containing `ignorespace` or `ignoreboth` (Ubuntu's default, WSL
Ubuntu included) and zsh with `HIST_IGNORE_SPACE` leave a space-led line out of the history; without
those settings it is recorded. The line is drawn until `clear` runs.

Windows bash is not given `--rcfile` because the generated file's path is a
Windows path, how Git Bash and MSYS2 resolve it there is unmeasured, and an
unopenable rcfile would leave the user with none of their startup files. WSL
is not, because the file lives on the Windows side of the `wsl.exe` boundary.
