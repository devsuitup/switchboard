---
verified: 65989837 2026-11-29
covers:
  - "src/main/app/linux-startup.js"
  - "src/main/app/relaunch.js"
  - "src/main/shared/clean-env.js"
---

# Linux update relaunch (#590)

**Purpose**: after a Linux update installs, start the new version through the
user's service manager, not as a child of the old process (which would inherit
its NoNewPrivs), and fall back to a visible manual-restart notice when that
fails. Code: `src/main/app/relaunch.js` (the helper), `src/main/app/linux-startup.js`
(`acquireInstanceLock`, `readNoNewPrivs`), `main.js` (updater wiring, notice).

## The helper

`relaunch({ execPath, log, notify, quit, … })` is for any caller (the async
installer of #475 included), after a successful install; `notify(message)`
resolves once the user acknowledged the notice. It runs, without a shell,
`systemd-run --user --unit=switchboard-relaunch-<timestamp>-<pid> --collect
--service-type=exec --property=KillMode=process --working-directory=<cwd>
--setenv=NAME… -- <execPath> <argv> --switchboard-relaunch`.

- **A service, never `--scope`**: the user manager starts it, so it does not
  inherit NoNewPrivs. A restricted user manager cannot be repaired from here.
- **Environment**: on top of the manager's, the caller's whole environment, so
  HOME, CLAUDE_CONFIG_DIR, SWITCHBOARD_TRIGGERS_DIR, PATH, SSH_AUTH_SOCK, locale
  and XDG settings follow it, through `cleanEnv(env, { locale: false })`
  (session identities, `ELECTRON_*`, `NODE_OPTIONS`, the other child
  exclusions), plus `ELECTRON_OZONE_PLATFORM_HINT`, kept because it configures
  the app itself. Never forwarded: `CHROME_CRASHPAD_PIPE_NAME`, `CHROME_RESTART`
  (old Chromium), `INVOCATION_ID`, `JOURNAL_STREAM`, `SYSTEMD_EXEC_PID`,
  `NOTIFY_SOCKET`, `WATCHDOG_PID`, `WATCHDOG_USEC` (old service), `SWITCHBOARD_RELAUNCH`
  (reserved). The caller's object is not mutated.
- Names outside `[A-Za-z_][A-Za-z0-9_]*` (`BASH_FUNC_x%%`) are skipped and
  logged: one would fail systemd-run and send every update to the fallback.
- **Environment values never in argv**, keeping credentials off the command
  line: `--setenv=NAME` only, values in systemd-run's own environment. This
  needs systemd 250 ([v249](https://github.com/systemd/systemd/blob/v249/src/run/run.c)
  vs [v250](https://github.com/systemd/systemd/blob/v250/src/run/run.c) parser,
  [v250 manual](https://github.com/systemd/systemd/blob/v250/man/systemd-run.xml));
  older systemd takes the fallback, never a value-bearing argv or env file.
- Dollars in the forwarded arguments are doubled against systemd's expansion;
  an inherited `--switchboard-relaunch` is stripped before the marker is added.
- `--service-type=exec` sends an exec failure of the target to the fallback.
- `KillMode=process` keeps daemon jobs, tmux servers and detached apps alive
  when the main process exits: systemd terminates and finally kills only the
  main process, still escalating for a stuck one (`SendSIGKILL=no` would not). The child lifecycle tradeoff is
  deliberate ([systemd.kill](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html)).
- Submission times out at 5 s. On `ETIMEDOUT`, a 2 s `systemctl --user
  is-active --quiet <same unit>` skips the fallback if the unit is active;
  inactive, missing or unqueryable keeps it.
  Residual race: a unit active only after the check; reconciling the queued
  job would broaden the contract, so inspect its journal before starting a copy.
- **Fallback**: a spawn error (missing executable included; thrown or returned,
  bar that active unit), a signal or a nonzero exit awaits `notify`, then quits
  without relaunching.
  Systemd's acceptance does not prove the app started: read the unit's journal.
  See the [systemd-run manual](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html).

**The notice**: `relaunch-required` on `updater-event` becomes the error-kind
app notice `updater-relaunch` — no expiry, no dismiss button, a sole **Close
Switchboard** action (`dismissible: false`, `dismissOnAction: false`). Main
waits for that action from its own renderer or for the window to close; with no
live window it logs the message and goes on. No native dialog.

## electron-updater wiring

electron-updater is pinned to exactly 6.8.9 in `package.json` (the lock
resolves it), because Linux
relies on BaseUpdater's internal `install`:

- `quitAndInstall(false, false)` ignores its second argument and uses
  `autoRunAppAfterInstall`; and `DebUpdater.doInstall` runs its package manager
  synchronously, then `app.relaunch()` when `isForceRunAfter` (Pacman and RPM
  likewise). There is no public post-install success event.
- So Linux sets `autoRunAppAfterInstall = false`, calls `install(false, false)`,
  checks the boolean, then awaits the helper. False runs `resetUpdateAttempt`,
  which resets `quitAndInstallCalled` as `quitAndInstall` does; throws and
  updater `error` events reset the failure state too. The helper's `quit` sets
  `updateInstalling` and enters the shared shutdown drain.
- Other platforms keep the zero-argument `quitAndInstall()`. A native macOS
  install arriving after the 30-second release bound can show the ordinary
  close wording instead of Restart; cancelling that close clears the install
  bypass, so a later Cmd+Q checks edits and sessions again.
- Install-on-quit follows the autoUpdate setting: `addQuitHandler` calls
  `install(true, false)`, so no restart and no relaunch on a deliberate quit.
- AppImage: the helper executes the renamed file from
  `appimage-filename-updated`, not the old mounted executable; the install
  still runs its exit-after-install integration subprocess, with no
  interactive instance.

## The new instance

- Only on Linux with `--switchboard-relaunch` does `acquireInstanceLock` retry,
  every 200 ms for at most 10 s, while the old instance finishes its bounded
  shutdown; exhaustion logs a warning through the main logger, then quits.
  Ordinary second launches still quit and focus the existing window.
- Once `updateInstalling` is set, the old instance ignores `second-instance`
  instead of restoring and focusing its window again and again.
- `readNoNewPrivs` logs NoNewPrivs from `/proc/self/status` on Linux as 0, 1 or
  unknown. Only 1 produces an error-kind notice, sent on `did-finish-load` and
  again on renderer reload: the flag cannot be cleared in a running process.

## Tests

`test/relaunch.test.js` injects process, spawn, clock and procfs, and executes
the installed BaseUpdater and DebUpdater with the package manager stubbed,
proving false does not call `app.relaunch`. It runs on Windows and proves
neither a real Linux service's NoNewPrivs nor its desktop: run the #590
report's before/after commands on Linux.
