---
covers:
  - "src/main/browser/discovery.js"
  - "src/main/browser/linux-process.js"
  - "src/main/browser/managed-browser.js"
  - "src/main/browser/owner-lock.js"
  - "src/main/browser/storage.js"
  - "src/main/browser/transport.js"
---

# Managed browser lifecycle (#812)

A Linux-only library that starts, reuses and stops one private Chromium with a loopback CDP
port. `managed-browser.js` exports `createManager` and `cleanupDataDir`; it is CommonJS and
Electron-free. Requiring it or constructing a manager does no filesystem, socket, HTTP or
process work. No renderer, IPC, settings or session launch calls `open` or `ensureStarted`:
`main.js` only constructs the manager (data directory = directory of `DB_PATH`) and calls
`stopForQuit`. There is no MCP dependency or configuration writer.

| File | Role |
|---|---|
| `src/main/browser/managed-browser.js` | `createManager`, `cleanupDataDir`: queued operations, roles, quit. |
| `src/main/browser/discovery.js` | `discoverBrowser`: the Chromium ELF / cache-revision lookup. |
| `src/main/browser/linux-process.js` | `parseStat`, `matchesArgv`, `createProc`: procfs identity of the browser. |
| `src/main/browser/owner-lock.js` | `createLock`: the owner lock. |
| `src/main/browser/storage.js` | `createStorage`: the private data directory and its state files. |
| `src/main/browser/transport.js` | `request`, `portFree`, `allocatePort`, `closeBrowser`: loopback CDP. |

## Browser setting

- `browserMode` (default `off`, `public/setting-defaults.js`) is what users see of #812.
  `BROWSER_MODES` lists `off`, `claude-in-chrome`, `managed`. `normalizeBrowserSettings` maps a
  legacy `chrome: true` (only while `browserMode` is undefined) to `claude-in-chrome`,
  `chrome: false` and an invalid value to `off`, and drops `chrome`; main logs the warning once
  per scope and value (`normalizeStoredBrowserSettings`). The Claude adapter adds `--chrome`
  only for `claude-in-chrome` (`src/main/harnesses/claude.js`).
- `managed` is filtered out of the Settings, New Session and Resume pickers, so a stored
  `managed` shows as Off and a save writes the picker's value. A launch that skips the dialog
  passes it through unchanged (`resolveDefaultSessionOptions`) and nothing consumes it.

## Operations

- One queue (`enqueue`) serializes operations. Off Linux each returns `supported: false`
  without touching storage or spawning; once disposing or quitting each returns an error
  status. Errors stay recoverable values. Results carry status (`stopped`, `starting`,
  `running`, `foreign`, `error`), role, port, binary, mode, survival, notice and error.
- `open` starts, then activates the first page (`/json/activate/<id>`) or
  `PUT /json/new?about:blank`. It is best-effort: an activation failure returns `running` with a
  notice; compositor focus is unverified. A follower's `open` does not activate; `stop` acts
  only for the owner. `dispose` waits for the queue and releases the lock.
- `cleanupDataDir(dataDir)` returns true when no `managed-browser` directory exists (it never
  creates a manager then), otherwise only when the manager was supported, owner and stopped.
- `stopForQuit` is synchronous: it sets `quitting` (cancelling a start in flight, which TERMs
  its verified launch) and sends SIGTERM only when this process owns a verified `child`-mode
  browser whose `spawnedBy` identity is its own and whose listener is `owned`. Scope/detached
  browsers and followers get no quit signal. `shutdownForExit` in `main.js` calls it right after
  its repeat guard, before the bounded drain, in a try/catch that logs, so a manager exception
  cannot skip the drain. Fixtures that evaluate `shutdownForExit` from source must supply
  `managedBrowser: { stopForQuit() {} }` (see `test/fixtures/shutdown-exit.cjs`).

## Start

- Order: `initialize` (private directories, owner lock, state; the owner prunes output),
  `recoverPending`, reuse of a live verified browser, otherwise port, discovery, spawn.
  Readiness polls inside a 20 s budget. Chromium's sandbox stays enabled. The child
  environment is `browserEnv` (`cleanEnv` minus `ELECTRON_*`, `APPIMAGE*`, `SWITCHBOARD_*`,
  systemd variables, `NODE_PATH`, `LD_LIBRARY_PATH` and `LD_PRELOAD`; other `LD_*` variables pass).
- The port is reserved before discovery and reused across Stop/Open. A port taken by a foreign
  process is replaced and the result carries "Browser port changed; restart existing
  sessions". A bind/spawn race is checked against the actual listener: a `foreign` listener
  terminates only that verified launch and retries on a new port, at most three allocations.
- Failure memo: a failed automatic start (`ensureStarted`) repeats its error for 60 s unless
  the key changes (`binaryPath`, `PLAYWRIGHT_BROWSERS_PATH`, home, `discoveryInputs`:
  cache-root/revision candidates and binary metadata), so installing a browser or changing the
  binary retries at once. An explicit `open` ignores the memo; success clears it.
- A synchronous spawn refusal resets the pending reservation to port-only. A state publication
  failure after spawn terminates only the verified launch before returning an error. Ambiguous
  outcomes keep their state.
- An existing browser that does not verify returns `foreign`; a second start never duplicates
  it. A `child` browser of another spawner is adopted only when that spawner is dead
  (start-verified), and `spawnedBy` is rewritten to this process before quit can signal it.

## Launch modes

- Unpackaged: `child` mode, binary spawned directly. Packaged: `scope` mode,
  `systemd-run --user --scope`, detached/unref, file-backed stdio; every command argument
  doubles its dollar signs.
- Only a definite missing-user-bus failure before a browser exists permits one `detached`
  fallback, marked as not surviving restart. FATAL/sandbox errors and ambiguous timeouts never
  cause a detached or no-sandbox retry.
- Not verified against real systemd: `--scope` may not perform the environment expansion that
  doubling dollars assumes. The escaping is kept pending a real systemd check, including for
  literal-dollar paths.

## Discovery

- `discoverBrowser` takes a configured absolute path, or else Playwright cache revisions
  `chromium-<n>` under `PLAYWRIGHT_BROWSERS_PATH` (an explicit root is authoritative) or
  `~/.cache/ms-playwright`, highest numeric revision first.
- A candidate must be an executable ELF; only the four magic bytes are checked, not
  architecture or provenance. Launcher scripts are refused with a request to configure the real
  binary (for example `/usr/lib/chromium/chromium`, not `/usr/bin/chromium`).
- Symlink hops, directory links and final targets are checked for Snap. No installed-browser
  fallback, download, headless shell or personal profile is used.

## Private data directory

- The canonical `<dataDir>/managed-browser/` holds the profile, `output/`, the state file and
  a per-start truncated log. Directories are 0700, files 0600; foreign owners and symlinks are
  refused. State is read without following links and refused above 64 KiB; writes use a
  unique exclusive temporary file, fsync and rename.
- The owner prunes, after acquiring the lock, only ordinary files directly under `output/`
  older than seven days. No profile file is pruned.

## State and pending launches

- State schema version 1 records a persistent port, canonical profile/binary, PID/startTime/
  boot identity, spawner identity, mode (`child`, `scope`, `detached`), unit and start time. A
  port reservation may have no PID. An invalid state throws and retains all data.
- Start time and boot ID, not PID existence, decide whether a recorded browser still exists. A
  reused PID or another boot resets to a port-only reservation without signalling the
  replacement.
- A pending launch also records the launcher's PID/startTime/boot right after spawn, before
  readiness polling. An owner reconciles it (`recoverPending`) before Start or Stop. Same boot:
  a live launcher, or an unavailable launcher identity (a legacy state without one included),
  blocks with an error and retains the pending state and profile. Once the launcher identity
  is gone (PID reuse included), scan for the exact binary/profile/port and adopt a verified
  match; no match clears to a port-only reservation. A different boot clears without scanning.
  Missing boot identity or an adoption verification failure retains data.
- Followers cannot reconcile or write pending state. So Stop and cleanup cannot authorize
  deleting the profile while a slow launcher could still exec the browser, and another Open
  cannot spawn a duplicate.
- A failed or timed-out launch that never verified gets a best-effort positive-PID TERM only
  while the recorded launcher identity still matches, rechecked immediately before signalling.
  Its pending state stays for owner recovery even if the launcher ignores TERM; a reused
  launcher PID is never signalled.

## Owner lock

- A Unix socket: `sb-browser-<hash>.sock` in `XDG_RUNTIME_DIR` when that is an absolute,
  non-symlink directory owned by the user without group/other access, otherwise `owner.sock`
  under the managed directory. A path over 100 bytes refuses management.
- A live socket means `follower`. `ECONNREFUSED` permits one stale unlink and retry, checked on
  inode and device. A path that is not a socket, a symlink or foreign-owned, any other connect
  result, and any listen error other than `EADDRINUSE` refuse management.
- Operations retry acquisition while the role is not owner. Followers do not write state,
  prune, start or stop. `release` keeps the lock when the socket identity changed. A
  permission failure during socket setup closes the new listener before rejecting.
- Known races, neither a cross-user security boundary: a competing socket can replace the
  checked inode before the stale unlink, and socket close has a similar pathname race. The
  browser profile singleton is the last backstop, not the locking protocol.

## Linux process identity

- Identity = `/proc/<pid>/stat` field 22 (index 19 after the final `)`), boot ID, executable,
  exact profile and port argv, and the listening socket inode in that PID's fds. A version
  HTTP response alone never establishes ownership.
- `matchesArgv` accepts joined and NUL argv: the text is at most 65536 UTF-16 code units, it
  contains exactly one profile and one debugging-port argument, and NUL-separated argv has at most
  256 entries (a joined command line is one entry, whatever its word count).
- `listener` returns `missing`, `owned` or `foreign`; TCP6 and wildcard listeners are
  `foreign`. A listener held by a browser child rather than the verified PID is deliberately
  unsupported pending real headful evidence.
- Without pidfd the identity-check-to-signal race remains. No process-group, name or
  scope-wide kill is used.

## Stop

- Re-verify the endpoint, send `Browser.close`, wait 5 s, then re-verify immediately before
  each signal: TERM (3 s), then KILL (1 s). When the identity still verifies but the listener is
  already gone, or disappears during endpoint verification, skip CDP and wait up to 5 s before
  the same escalation. A foreign listener or an identity change refuses to signal and retains
  data.
- Descendant ancestry is captured before close, but ancestry alone never authorizes a signal: a
  descendant needs the browser executable, an exact profile argument, or a `--type=` argument
  on a `crashpad_handler`/`chrome_crashpad_handler` beside the browser binary. An arbitrary
  executable's `--type=` is insufficient. Only verified descendants become parents, so the walk
  stops at a native-messaging host even if its children carry the browser executable or
  Electron type markers. Start time, boot ID and these markers are checked again immediately
  before each positive-PID signal. Unrelated native-messaging hosts and download handlers,
  including descendants that exec into them during close, stay alive.

## Transport

- `request` has a 500 ms total deadline plus an inactivity timeout and a 64 KiB response limit.
  `closeBrowser` uses the runtime `ws` dependency, so it works without a Node global
  WebSocket, and accepts only a credential-free `ws:` URL on `127.0.0.1` at the owned port.

## test-pr cleanup

- `scripts/test-pr.js` captures `SWITCHBOARD_DATA_DIR` before fixture preparation, awaits
  cleanup on launch success, rejection and fixture error, and removes `launchCwd` only after
  confirmed browser exit. A cleanup error retains both paths with a warning.
- `cleanWorktree` is async and stops the browser before unlinking the dependency junction or
  removing the worktree and data. Windows refuses cleanup of an existing browser directory
  rather than guessing at Linux PIDs.

## Limits and tests

- Loopback CDP has no user or session authentication: other local processes can control the
  signed-in browser. This library is not a filesystem or network isolation boundary. The 20 s
  start budget and bounded HTTP responses do not prove Linux sandbox, cgroup or signed-in
  survival.
- `test/managed-browser.test.js` and `test/managed-browser-boundaries.test.js` use real
  disposable files, fake process/clock/lock boundaries, injected procfs/net fixtures and a Node
  HTTP/WebSocket fake browser; no real browser, Electron or Playwright. Windows runs prove the
  unsupported policy; Linux mode, permission and procfs behaviour needs Linux execution.
  Settings tests: `test/browser-mode-settings.test.js`, `test/dom-browser-mode.test.js`;
  cleanup: `test/test-pr.test.js`.
