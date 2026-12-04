---
covers:
  - "src/main/terminals/terminal-input.js"
  - "src/main/terminals/stop-session.js"
  - "src/main/terminals/input-attach.js"
  - "src/main/terminals/composer-state.js"
  - "src/main/triggers/session-status.js"
  - "src/main/triggers/trigger-actions.js"
  - "src/main/triggers/trigger-context.js"
  - "src/main/triggers/trigger-launch.js"
  - "src/main/triggers/trigger-name.js"
  - "src/main/triggers/trigger-renderer-bridge.js"
  - "src/main/triggers/trigger-watcher.js"
  - "transcript-tail.js"
  - "transcript-turn.js"
---

# Context: trigger-watcher

**Purpose**: lets external harness scripts inject keyboard input into open PTY sessions without any Electron IPC.  The primary use case is the token-usage harness calling `/compact` on a session when it detects a high context-window fill. It also carries typed read-only requests (`session-status`), versioned open/new/stop actions, and the shared result namespace described below.

The trigger file contract (fields, result JSON, `expectedCwd`, `wrote`, `steps_total`, `waited_ms`) is specified for users in [automation](../../docs/automation.md); this context covers the implementation. Per-tab delivery is decided in [ADR 0003](../../docs/decisions/0003-trigger-delivery-per-tab.md).

## Windows startup PID publication (#1083)

- UNVERIFIABLE (external ConPTY): the same PTY can initially expose PID zero and publish its shell PID on
  `ready_datapipe`; live OS/CLI timing is not guaranteed here.
- `pinDelivery` immediately pins session, PTY and generation; v1 treats PID zero as unpublished, waits within the action
  deadline, and captures the first positive PID once. No prompt is admitted before publication; exit, PTY/generation
  replacement or a later PID change invalidates the binding.
- UNVERIFIABLE (external Windows): a fresh WMI table can contain a System Idle Process start identity for PID zero.
  Never use that identity as the shell spawn pin.
- `deliveryPtyStart` ignores non-positive/non-integer PIDs. Delivery captures the first available published-PID start
  and rejects a different later start; missing start evidence alone is not exit evidence. First-writer revocation still
  applies.
- Status independently captures the first positive PID and `statusPtyStart`, checking both around its asynchronous head
  read; later PID/start changes or replaced PTYs/generations are ambiguous.

Tests: `test/trigger-lifecycle-v1.test.js` runs the real watcher/actions/broker/renderer and extracted main open handler
with delayed PID, fresh PID-zero and failed process tables, then a descendant CLI descriptor.
`test/trigger-v1-context.test.js`, `test/cli-session-state-v1.test.js` and `test/session-status.test.js` pin identity
changes. These fixtures launch no live ConPTY or Electron.

## Typed read-only requests (#380 S1b3)

- An own `type` selects the typed contract before action dispatch. `session-request-contract.js` uses fatal UTF-8
  decoding, bounded nesting, duplicate decoded-key/prototype-key rejection, exact fields and case-insensitive UUID
  filename matching; unknown/null types and mixed type/action requests cannot enter legacy/action dispatch.
- Valid typed identity hashes sorted supplied JSON with normalized UUIDs; invalid typed identity uses a tagged raw hash.
  The stable reader retains a bounded prefix while streaming oversized hashes. `hasTypedPrefix` detects root `type` in
  truncated/oversized input but grants neither validation nor canonical identity: refusal keeps the complete
  undetermined envelope and tagged raw identity. Canonical hashing requires fatal UTF-8 and full strict parsing.
- Legacy/action schemas remain separate, including lowercase action publication. New typed owners keep the exact
  physical stem, including uppercase UUIDs. The ordered writer is queried first: completed raw/supplied-identity bytes
  and original spelling replay before age, author or family-mismatch checks, including results saved by an earlier
  family classification.
- Typed requests claim no observation reservation; only absent requests gather evidence.
  `recordConsumedSessionStatusRequest` atomically commits the first candidate and receipt before publication. Lost
  ACK/publication failure retains input and retries the ordered outcome query. A new observation needs a new UUID.
- Typed `open-session` is durably refused with `error: "invalid request"`, `reason: "unsupported trigger type"`, the
  complete open envelope and no lifecycle effects. Any future launch implementation must replay that refusal for the
  same supplied request.
- `createTriggerContext` builds a separate status service. Caller authority pins the direct current local
  session/PTY/generation and is rechecked after gathering; status follows no in-memory continuation alias and invokes no
  delivery/input, renderer, lifecycle, capability, profile or admission operation.
- The owned status pin uses the actual PTY, generation, PID and separate `statusPtyStart`, captured at spawn or from the
  first available start of the published positive PID. `hostPtyStart` is captured at spawn only for trigger launches.
  Missing/uncertain second descriptor evidence is dropped without discarding the owned PTY; two present differing writer
  identities are ambiguous.
- `statusHead` reads the transcript head without storing it in the task head map or advancing its revision, so status
  cannot affect later snapshots or continued-rekey head selection. Evidence time comes from the transcript entry.
- Main supplies no verified hosted jobs: production background-job evidence needs a live `kind: "bg"` descriptor
  matching the roster job ID. Synthetic verified hosted rows exercise the status port only.
- Exit cleanup does not await Windows job assignment/observation. An unsettled assignment is released immediately,
  cancelling a queued assignment without inventing exit proof. Already assigned jobs may be observed in the background;
  proof is recorded only for the same session identity, PTY and generation, skipping rekeys/replacements. Owner death,
  renderer notification, session removal and live-row release proceed independently.
- Real-store namespace/typed replay tests must use `test/fixtures/session-request-store.cjs`: one disposable database
  per test, reused only for that test's reopen, never the ambient data directory; the fixture restores
  `SWITCHBOARD_DATA_DIR` synchronously after each open. The shared UUID with mixed-case legacy/lowercase typed owners
  otherwise conflicts: Linux misses the lowercase lookup, Windows can read wrong legacy bytes.
- The typed regression seeds an ambient owner, checks exact directory-entry spelling and the status envelope, and leaves
  that owner unchanged; per-process isolation alone can mask the coupling. Wait for publication AND input cleanup within
  the existing fixture bound. A delayed ordered query tests asynchronous completion, not shared-database isolation.
  `test/fixtures/session-request-watcher.cjs` keeps publication retry timers manual so error tests inspect retained
  input before `retry()`; production uses real backoff timers.

Tests: `test/session-request-contract.test.js`, `test/session-status.test.js`, `test/session-status-main.test.js`;
public envelopes: [automation](../../docs/automation.md).

## Shared result namespace (#380 S1b2)

- `session-request-namespace.js` owns all legacy/action entries, including malformed, oversized, stale input and
  orphan-marker recovery. `start` serializes lowercase stems separately from session/tab locks. Main supplies
  `createTriggerContext({ sessionRequests: writer })`; missing/rejected journal access retains input with no generic
  result.
- `readRequestFile` hashes a stable regular-file descriptor, checking lstat/fstat identity before/after reading;
  oversized input is streamed in bounded chunks under its `deadline` default (`Date.now() + 2000`). The partial-JSON
  retry precedes identity claim. Supplied keys are sorted, UUIDs normalized, exact prompts/array order preserved;
  invalid legacy/action inputs use raw identity.
- Pending claims never authorize repeating uncertain effects. Action markers reconcile interrupted effects without
  executing them. Unjournalled results are adopted byte-for-byte with unknown request identity; an unjournalled marker
  may yield an interrupted result but cannot prove a present input matches. Unreadable/ambiguous artifacts retain input.
- Different requests are journalled as conflicts, published to
  `processed/<actualStem>.conflict-<rawSHA256>.result.json`, then archived beside it as `.request`. Check existing
  archive bytes before cleanup; never replace a different archive.
- `readState` accepts a saved action result only with version 1, action `open`/`stop` and no own `type`. Marker recovery
  instead requires an object with numeric version 1, preserves recorded evidence, and never executes the action; it does
  not apply the result envelope's action/type check to the marker.
- Owner bytes/spelling survive case aliases, cache rebuild and processed-file removal: legacy retains original spelling,
  ordinary action results use canonical lowercase.
- A completed action with input already archived as conflict keeps its leftover marker: archive rename notifications
  republish saved bytes without deleting that marker. Genuine pending/orphan recovery removes its marker after
  publication. Equal raw bytes replay the owner across filename case aliases even if one spelling fails action
  validation.
- Pending legacy ownership publishes `submitted: "no"`, `wrote: true` and non-retryable `interrupted by restart`:
  earlier delivery cannot be excluded. Only absent owners scan the pre-upgrade processed directory; journalled owners
  use direct artifact checks.
- Publication uses acknowledged saved bytes: temp write → file fsync → atomic rename → supported parent fsync →
  input/marker cleanup. Unexpected errors retain input; failed post-rename flush cannot retract visible bytes, so
  retries publish identical bytes. Windows directory open/flush `EISDIR`/`EPERM`/`EACCES`/`EINVAL`/`ENOTSUP`/`EBADF` are
  unsupported and logged once per publisher; other errors fail. This is no power-loss durability guarantee with
  WAL/NORMAL.
- Action `publish` requires the namespace publication port and has no independent cleanup path. Retained entries retry
  on startup and with `start.dispatch`'s `[250, 1000, 5000, 30000]` ms backoff (last entry capped). Every retry queries
  the writer before effects; publication loss cannot repeat delivery/launch/stop. `close()` cancels retry timers; no
  finally branch unlinks input.
- Tests inject writer commands through `test/fixtures/session-request-journal.cjs`; real-store tests retain the
  `openStore.supported` unsupported-SQLite skip guard for Node 20. Typed requests share this namespace under the
  separate contract above.
- Versioned new/open and closed-session resume reserve the [project operation gate](project-operation-gate.md) in
  `open-terminal` before asynchronous spawn preparation, holding it through PTY registration. A held project returns
  `outcome:"refused"` with `PROJECT_OPERATION_ERROR` as its reason, `created:false`/`resumed:false`, and no
  registration, name save or working-set write. Renderer failure cleanup removes placeholders and replies; the broker
  retires its consumed permit and the action refunds the new-session reservation. Reattachment, legacy delivery and stop
  spawn no process and remain exempt.
- The watcher/context live in `src/main/triggers/`
  ([ADR 0005](../../docs/decisions/0005-main-process-context-layout.md)); the lazy tab-mutex import is
  `../terminals/tab-input-lock`. `getTriggersDir()` keeps the home-based default and environment override.

Tests: `test/session-request-namespace.test.js`, `test/session-request-publication.test.js`,
`test/session-request-writer.test.js`, `test/trigger-project-operation-gate.test.js`.

## Key files

| File | Role |
|---|---|
| `src/main/triggers/trigger-watcher.js` | `start`: directory/watch setup, input validation, idle/composer waits, single/chain PTY writes, busy-rise/fall verification and guarded results. |
| `src/main/triggers/trigger-name.js` | `hasLoneSurrogate`, `requestedName`/`actualName`, marker naming provenance/recovery validation; see "Naming a session through a trigger". |
| `src/main/triggers/trigger-context.js` | `createTriggerContext` builds ctx from main's session map and injected `activeSessions`, `log`, `getCliStatus`, `projectsDir`, `lifecycle`, `sessionRequests`, `statusSources`, `getLiveDescriptor`, `resolveSessionId`, `remote`; `pinDelivery` pins a tab, `lookupDeliveryFallback` locates descriptor-backed targets. |
| `src/main/triggers/trigger-actions.js` | `validateTrigger`, `resolveProject` (transient-conflict retry), `createNewSessionLimiter`, `createTriggerActions` (versioned open/new/stop); `finalCheck.notePath`/`runStopCheck` use global `stopCheckCommand` argv. |
| `src/main/triggers/trigger-launch.js` | `acquireOpen`: per-ID open FIFO; `validateTriggerOpen`: main launch checks. |
| `src/main/triggers/trigger-renderer-bridge.js` | `createTriggerRendererBridge`: open/new and stop-readiness broker; see "Renderer broker and open lifecycle". |
| `src/main/triggers/session-request-contract.js` | `parseSessionRequest`, `statusEnvelope`, `openRefusal`: typed contract. |
| `src/main/triggers/session-request-namespace.js` | `createSessionRequestNamespace`: result ownership. |
| `src/main/triggers/session-request-publication.js` | `createSessionRequestPublication`: temp write, fsync, rename and cleanup. |
| `src/main/triggers/session-status.js` | `createSessionStatus`: observations from main's `statusSources`. |
| `transcript-turn.js` | Main-turn closure from the filtered `transcript-tail.js` reader, backing `ctx.getTranscriptTurn`; see "Transcript fallback while the descriptor stays busy". |
| `src/main/terminals/terminal-input.js` | `handleTerminalInput(activeSessions, sessionId, data, now)`: IPC handler body feeding `session.composerState`. |
| `src/main/terminals/input-attach.js` | `createInputAttach`/`noteInputAttach`: bracketed-paste output tracks input attachment for `ctx.getInputAttachedAt`; see "Readiness of a freshly started CLI". |
| `src/main/terminals/tab-input-lock.js` | `acquireTabInput`: tab mutex shared with Send to background's `tryAcquireTabInput`; see "Re-keyed sessions". |
| `src/main/terminals/composer-state.js` | `createComposerState`/`noteUserInput`/`isComposerEmpty`: typed unsubmitted input model, read by ctx and `composerEmptyAfterWrite`. |
| `src/main/terminals/stop-session.js` | `stopLocalSession(session, sessionId, kill)`: PTY stop reached through main's `stop` lifecycle dependency. |
| `src/main/cli/session-state-v1.js` | `createV1Reader`: bounded descriptor reader behind `cliSessionState.liveElsewhereV1Checked`, used by v1 open, stop and launch validation. |
| `main.js` | Starts watcher with `createTriggerContext` after `startScheduler` in the `app.whenReady` deletion-holds continuation; registers `terminal-input`. |

- `runStopCheck` runs `--sample-final` then `--check-final` (contract: `docs/automation.md`). Both receive
  `binding.readId()`'s effective session ID, reread before check and stop; a change refuses `session target changed`.
  Timeout/overflow kills the process group on POSIX or tree via `stopProcessTree` on Windows. `isCurrent` checks that
  the child has not exited immediately before the kill (not atomic); surviving descendants of an exited check are not
  killed.
- `STOP_CHECK_REAP_GRACE_MS` bounds validator completion after abort without awaiting the kill. Result publication then
  awaits the namespace journal/publisher; it has no corresponding publication-time guarantee.

## Public surface

### Renderer broker and open lifecycle (issue #1022, slice C)

`src/main/triggers/trigger-renderer-bridge.js` is an Electron-free request
owner with injected IPC, window/session lookup, launch admission, clock and
timers. Main instantiates it and supplies the watcher with lifecycle ports.
Open/new and stop are enabled. Legacy delivery is unchanged.

`cli-session-state.liveElsewhereV1Checked` reads raw descriptors before host
filtering and proves namespace identity even without a PTY. Pinned sandbox
delivery uses `observeTabWriterV1` for ownership and status on every sample and
write. Ordinary status readers and legacy triggers retain their existing paths.

The broker registers `trigger-actions-ready` (invoke) and
`trigger-session-action-result` (send), and emits `trigger-session-action`.
`attach(win)` binds a window once. Readiness comes only from that window's
current main frame, not loading the document. An absolute deadline bounds the
ready wait, marker callback and action ACK. No window is created or focused.
The main caller must supply already resolved local metadata and persist its
action marker before dispatch, using the awaited `beforeDispatch` callback.

Startup owns the readiness handshake until its session restoration and handshake
attempt finish, or its bounded project retries are exhausted (#1123). During
initial loads, delayed retries and pending restoration, `reloadProjects` does not
announce readiness. Every successful startup path, including a delayed retry,
awaits restoration before announcing. After startup hands over, the first accepted
`reloadProjects` announces readiness, including manual and watcher reloads;
subsequent accepted reloads may repeat it. Rejected loads do not announce it.
Announcement failures are logged without failing an accepted reload or skipping
its working-set recovery. The bounded retry policy is unchanged.
Repeated handshakes keep the document epoch and do not dispatch pending work
twice. Navigation still revokes readiness and requires a new document handshake.
Main injects its logger into the broker, which logs the first accepted readiness
handshake at info level. Each completed v1 action refused with `renderer not ready`
also logs one info line from `trigger-actions`: JSON-encoded action, requestedName
(null for existing sessions or stop), and reason only. Prompts, notes, paths and
session IDs are excluded. Logger failures cannot change the action result.
Tests: `app-projects-failure.test.js`, `trigger-renderer-bridge.test.js` and
`trigger-actions-logging.test.js`. Removing an input file still does not cancel
an outstanding ready wait; cancellation is a separate follow-up.

`request(operation, beforeDispatch)` keeps the requested ID, exact map key and
pinned generation separate. Reattach pins the actual entry and PTY before
dispatch; ACK acceptance rechecks them. Resume/new require a single-use
`consumePermit` call from the current main frame and main-only `markOpened`
evidence before a successful ACK. `checkPermit` is the final synchronous
deadline/closing/target check for the launch integration; it does not
itself prove liveness, transcript validity, defaults, eligibility or readiness.
Main supplies these checks through `trigger-launch.js` and pending-open
serialization shared by all ordinary and permit-bearing opens.
Project admission returns the matched local `allProjects.projectPath` spelling
for the permit, renderer and new-session cwd, including case, separators, `..`
and Windows 8.3 aliases. Resume keeps its separately verified recorded cwd.
The trigger snapshot carries `hiddenProjects`, `hiddenProjectKinds` and
`hiddenProjectScopes` from one cloned settings snapshot. Any change to that
tuple during the projects query refuses admission. The shared hidden-project
matcher uses the captured host scopes when validating local projects.
The final descriptor liveness scan applies to resume; new has a freshly reserved
UUID and revalidates project admission without scanning unrelated descriptors.
Prompt delivery still requires the new launch's descriptor readiness proof.
Renderer trigger refusals destroy the terminal without restore notices, new skipped
restore entries or working-set writes. Cleanup preserves any existing held startup
entry across deadline, not-live and backend refusals so a later working-set save
retains that conversation. When a prior manual failure left a closed error tab,
trigger resume also preserves that entry around the closed-tab destruction before
the resume guard runs. Guard refusal and deadline expiry after the guard retain
it; a successful open consumes it. Failed or expired new opens also remove their
pending/sidebar rows and any empty project rows created by that launch. Existing
project rows and created rows that gained another session survive cleanup so a
later save cannot retain a fresh placeholder.
If the renderer joins an ordinary pending exact resume, main revalidates its
recorded launch mode/source, transcript/cwd, liveness and generation before the
ACK. `ensureJoined` also covers an ordinary entry created while the permit was
waiting in main. Such a join has `resumed:false`; fresh/fork/attach/remote paths
cannot satisfy it. Normalized-key collisions refuse rather than spawn again.

Navigation, renderer exit, window destruction/closure, explicit `revoke` and
deadline settle once and abort the permit signal. The exit guard calls
`revoke(win, 'Switchboard is closing.')` at close commitment.
Opened evidence comes from main's entry, never renderer flags, and immediately
updates the marker through the broker's main-only `onOpened` hook. Interruption
after permit consumption conservatively carries uncertainty. Explicit backend
failure preserves its known effects without that interruption flag. Late/duplicate/wrong-document or
wrong-target replies cannot complete another request. `dispose()` removes the
registered IPC and window listeners.

Preload exposes the three named APIs and a per-subscription cleanup function.
`handleTriggerSessionAction` uses `openSession`/`openSessionNow` and
`launchNewSession` with activation disabled, exact IDs and current ordinary
defaults. It adds grid cards without focusing them. Main persists only the new
ID's trimmed name through the writer before delivery. No prompt enters CLI argv.
The trimmed name does: see "Naming a session through a trigger" below.
`deliverSingle` is shared by legacy commands and v1 prompts. v1 supplies the
absolute action deadline to verification and every write. A new launch requires
fresh status at or after `launchStartedAt`, the CLI's input attached (see
"Readiness of a freshly started CLI"), continuous settled idle and a free,
quiet composer; no-prompt opens need only the verified terminal ACK.
The FIFO starts before resolution and the tab mutex covers ensure-open,
delivery and result publication. A timed-out FIFO waiter releases its eventual
lock. True created/resumed and partial submission evidence survive refusals.

### Naming a session through a trigger (issue #1099)

The canonical name (`new.name.trim()`) travels `operation.name` → the broker's
record → `permitView` (new mode only, frozen) → `open-terminal`, which reads it
from the consumed permit alone and hands it to `buildLaunchArgs({ name })`.
Renderer options, defaults and placeholder labels cannot supply it. On resume,
`open-terminal` reads `session_meta.name` for the session UUID.
`src/main/harnesses/claude.js` validates it and turns a valid canonical name into
`--name <name>` for fresh launches and resumes; forks ignore it. The argv
element is passed whole through the shell encoders
(`quoteArgForShell`: POSIX single quotes, fish single quotes with doubled
backslashes, nushell double-quoted strings with `\\` and `\"` escapes, PowerShell
and cmd.exe as described below) and the
sandbox/prefix wrappers. For cmd.exe the interactive launch gives node-pty one
command line, `/s /c "<command>"` (`shellArgs(..., { pty: true })`), so node-pty
adds no quoting of its own; `/d` is not passed, so Command Processor AutoRun
still runs. The command keeps the bare `claude`. Arguments are escaped once when
the `claude` that Switchboard's own environment resolves (launch directory first, then
PATH, in PATHEXT order) is an executable or nothing is found, and twice when it is a
`.cmd`/`.bat` shim, whose `%*` re-parses them (`cmdEscapePasses`). A launch prefix
(trimmed; whitespace-only means none) runs the bare `claude` itself and is escaped
once. The depth is a prediction made before cmd starts: it can be wrong when AutoRun
changes PATH, when nothing is found and a shim appears at startup, and for a prefix
whose own program parses the arguments differently. Starting `claude` on Windows
without the cmd layer is tracked in devsuitup/switchboard#1101.

PowerShell (Windows PowerShell 5.1 and PowerShell 7) cannot pass a native argument
that holds a double quote and whitespace intact. It re-joins arguments into one
command line without escaping `"`, drops empty arguments, and wraps an argument
in quotes when it has whitespace outside a counted quote pair: Windows PowerShell
5.1 counts every `"`, so `a" b` is wrapped and splits; PowerShell 7 skips a `"`
preceded by a backslash. On Windows, `shellArgs` therefore prefixes every
PowerShell `-Command` with a helper, `__switchboard_launch`, and `claudeCommand`
(`shell-profiles.js`) builds `__switchboard_launch '<program>' '<token>'...`: the
program (`claude`, or the first word of a launch prefix) and every following token
(the other prefix words, `claude` behind a prefix, then the argv) are passed once,
as plain single-quoted PowerShell literals (`'` and the typographic single quotes
doubled). The helper resolves the program with `Get-Command` (first result,
PowerShell's own precedence: alias, function, script, application) and branches on
what it is. An `Application` is started with `ProcessStartInfo`: the helper builds
the CommandLineToArgvW argument line itself (the rules of `escapeForCmd`: `"`
escaped with the preceding backslashes doubled, trailing backslashes doubled,
every token wrapped), and when the resolved `Source` ends in `.cmd` or `.bat`
(its `%*` re-parses the line) applies the cmd caret escaping a second time, so
the depth follows the file that will run, not a prediction from PATH. That line
is the process's `Arguments`, so nothing re-serializes it; `UseShellExecute=$false`
keeps the console, input is not redirected, and the helper waits and exits with
the child's status. When PowerShell resolves an `ExternalScript` (a `claude.ps1`,
which it prefers over a neighbouring `.cmd`), the helper looks for a `.cmd` or
`.bat` of the same name in the same directory (`Get-Command -CommandType
Application`, filtered by extension: it also lists the extensionless sh shim npm
leaves there) and looks in that shim for one whole invocation line it
understands (`SHIM_INVOCATION` in `claude-binary.js`, the same regex the headless
resolver uses, inserted in the helper as a literal): optionally npm's
`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% &` trailer (cmd-shim
4.1.0 to 9.0.0, npm 7.24 to 11), with `set PATHEXT=%PATHEXT:;.JS;=;% &` after
it for cmd-shim 9.0.2, then either a stock Node spelling — `"%_prog%"` (that
cmd-shim), `"%~dp0\node.exe"` or `node` (the cmd-shim template: pnpm, yarn
classic, npm 6) — with no option, followed by the
quoted `%dp0%` or `%~dp0` path of a `.js` target, or that quoted path of a
`.exe` target alone, then `%*` and nothing else on the line. The bundled Node
existence probe on the earlier lines is not an invocation and is ignored. A line
the regex does not cover in full — an interpreter option such as `--require`
before the script (round 3 of #1107: it was dropped when only the target suffix
was matched), an interpreter spelled another way, a `.js` target with no
interpreter on its line, a redirect after `%*` — is not recognised, since
reproducing part of it would change what runs. The `.ps1` is bypassed only when
that target is recognised and exists: a native target runs directly; a
JavaScript target runs with the neighbouring `node.exe`, or `node.exe` resolved
from the profile's PATH, with the script prepended to argv. `ProcessStartInfo`
starts this target without executing either shim. When the `.cmd` is not
recognised, or its declared target is missing, the `.ps1` runs as PowerShell
runs it (`& $c @args`, the behaviour before #1107): the payload never goes
through the batch file, whose `%*` would truncate it at a newline or hit cmd's
shorter command-line limit (round 2 of #1107: pnpm's shim used to be mistaken
for an opaque one and preferred over its `.ps1`).
This preserves multiline and 12,000-character prompts as well as quotes and
empty tokens, even when the PowerShell launch itself fit (#1107).
A `.cmd` or `.bat` alone on PATH (no `.ps1`) that is recognised runs its target
the same way; one that is not recognised retains the caret transport and its
batch limitations, and a recognised one whose target or Node is missing fails
the launch.
Anything else (a profile function or alias named `claude`, a script alone on
PATH) is run as PowerShell would run it, `& $c @tokens`; what a script then does
with `$args` is its own. A launch prefix (letters, digits, spaces and
`- _ . / \ : =`) is encoded like any other argument for an executable or a batch
prefix; what the prefix program does when it starts `claude` is its own. The
payload crosses the process command line once (a 20,000 character system prompt
stays under the 32,767 limit). The helper's fixed cost is included in the size check: when the
helper form serialized by node-pty would exceed 32,767 (NUL counted) while the plain form
(`claude '<token>'...`, no preamble, as before the helper) fits, `claudeCommand` uses the
plain form for that launch only when every argv token survives PowerShell's own
re-serialization — non-empty, no `"`, and no trailing `\` on a token with
whitespace (the quote PowerShell adds would be escaped by it); and, only when
the plain form would end in a batch file, none of `& | < > ^ % !` and no line
break (cmd's `%*` re-parses the line, truncating at a newline). That last
condition follows `powershellReparsesClaude` (`claude-binary.js`): the `claude`
PowerShell itself would resolve from the session's `PATH`, trying `.PS1` before
`PATHEXT` as PowerShell does, is a `.cmd`/`.bat`, or nothing is found, or a
launch prefix is set (what the prefix does with its arguments is unknown). A
`claude.exe`, or a `claude.ps1` (npm's and pnpm's start node or the native
target without a batch file), receives those characters exactly through
PowerShell's native passing, so refusing them there would reject launches main
delivered intact (round 2 of #1107). Otherwise `claudeCommand` throws
`the launch is too long for PowerShell to pass its arguments exactly: ...`, which
`open-terminal` returns as its error, since the plain form would hand claude a
changed argument (#1107, point 3) and nothing shorter carries the preamble. `--ide` joins the argv before this serialization.
Off Windows, PowerShell keeps one plain single-quoted literal per token, the bare
`claude` and no helper. The schedule runner does not use the helper: on Windows it
starts the resolved `claude` without a shell (`schedule-runner.md`, "Windows
launches"); elsewhere its PowerShell tokens stay single-quoted literals.

The MCP server that IDE emulation starts belongs to the `open-terminal` call from
the moment it starts until the session is registered: a `finally` shuts it down on
every refusal or error in between (last-guard deadline, revoked permit, command
construction, project storage, PTY spawn). Refusals decided before the start
(launch prefix validation, sandbox platform) start none.

Qualification: `test/trigger-name-transport.test.js` runs the real encoders
through the extracted `open-terminal` handler and an injected PTY edge. On Linux
and macOS it decodes the command with real `bash` and `sh` and compares argv; fish,
nushell, PowerShell and cmd.exe are pinned by literal expected strings only (no
such shell runs there). `test/trigger-name-transport-windows.test.js` runs only
on Windows (the `windows-2022` leg of the test workflow, selected by
`scripts/platform-tests.js`): it serializes the real launch arguments with
node-pty's `argsToCommandLine`, starts `cmd.exe` with that exact command line and
compares the argv a disposable echo executable and `claude.cmd` / `claude.bat` shims received, including a launch-directory executable shadowing a PATH shim and the reverse, a whitespace-only prefix, and a native wrapper prefix over resume and fork options,
with the input. `test/trigger-name-transport-powershell-windows.test.js` does the
same through `powershell.exe` and, when installed, `pwsh.exe`, into an echo
`claude.exe`, a custom `claude.cmd` shim, a `claude.ps1` alone (run as a script) and beside a custom, unrecognised `claude.cmd` (the script runs, as before #1107), an npm layout (the target runs directly), a profile function named `claude`, a native and a batch (`wrap`, `wrap.cmd`, absolute) launch prefix, a 20,000 character argument, with quotes, backslashes, an empty-looking
quote pair, `$env:PATH`, backticks, `;`, `&`, `%PATH%`, typographic quotes and
unicode. It also runs the launch plan under node-pty against a probe `claude.exe` that checks it has a console, reads a line from standard input and exits with a chosen status. It also writes Ctrl+C to the pseudo console and asserts that the probe reports it. On Linux, string tests pin the helper source and the launch literals; the encoder inside the helper is exercised only by the Windows file. Neither file is a live Claude Code or ConPTY qualification;
nushell remains unexecuted. `test/trigger-name-transport-npm-windows.test.js`
uses real npm-shaped shims with the bundled Node probe and the final `%*`
invocation, plus an extensionless POSIX shim. It compares received argv for
bundled Node, PATH Node, multiline and 12,000-character prompts and a native
target, and asserts that neither npm shim executed. The same fixture checks
that the headless resolver selects the CLI invocation rather than the Node probe.
`test/trigger-name-transport-pnpm-windows.test.js` does the same with the
fixture's pnpm-shaped shim (`%~dp0`) for the multiline and 12,000-character
prompts, and with an unrecognised `claude.cmd` beside the `claude.ps1`, where
the argv must arrive intact through the script and the batch shim must not run;
the headless resolver is checked on the pnpm shim too. The same file runs a
`claude.cmd` whose Node line carries `--require setup.cjs` beside a `claude.ps1`
that does the same: the script must run and the bootstrap must leave its mark,
through the helper and through the headless plan (round 3 of #1107).
`test/claude-binary.test.js` pins which invocation lines are recognised (npm
with either real trailer, npm's native target, pnpm) and which are not (an
interpreter option in either spelling, a bare `.js` target, a redirect after
`%*`, an interpreter spelled as a path, another command in the trailer).
`test/stock-npm-shim-windows.test.js` (Windows only) runs the two real npm
trailer lines through the headless plan and through the helper under Windows
PowerShell, with a multi-line prompt, a quote and an empty token, and checks
that .NET reads the same target from those lines as the JS regex (round 4 of
#1107: the fixture's shortened `2>NUL &` trailer had hidden that every stock
npm 7+ shim was opaque). The refusal predicate's
three outcomes (refused for a `claude.cmd`, a prefix or no `claude`; kept for a
`claude.exe` or a `claude.ps1`; always refused for a quote or a trailing
backslash) are pinned in `test/trigger-name-transport.test.js` with real files
on a temporary `PATH`, on Windows only since the lookup uses Windows paths.

A name with an unpaired surrogate is schema-valid but cannot survive UTF-8, so
`executeOpen` refuses it right after the first cancellation/deadline check, before
project lookup, rate reservation, UUID allocation, renderer dispatch or marker.
`src/main/triggers/trigger-name.js` holds that test and the marker rules.

Order is unchanged: launch, ordered name save (the requested name, never the
observed one), startup and prompt delivery, then result construction. The result
carries `requestedName` and `actualName`. `actualName` comes from one call to
`pinned.binding.observeName()` (synchronous, no waiting, no retry), made only
when the accepted launch is still admitted (no cancellation, deadline not
reached, session/PTY/generation unchanged) and skipped otherwise. The binding
observes through the same tab-writer observation as delivery (ordinary or Linux
sandbox) and returns the descriptor `name` only for a certain, unique writer whose
session ID is the new UUID, whose identity matches any identity delivery already
pinned, and whose PTY has a real PID. It reports `null` for macOS (unsupported),
Windows PID 0, uncertain or missing proof, and an absent, empty or non-string
name. The ordinary reader is followed by one confirmation (`confirmDeliveryWriter`: descriptor
reread for the same session, name and process start, and the writer's live process
start; the sandbox reader revalidates internally) and a recheck of the pinned PTY
start; a change yields `null`, and no confirmation starts once the action is no
longer admitted. The name is also discarded when the
deadline passes or the launch is cancelled during the read. It mutates no delivery binding. A different or `null` name changes nothing
else. Finalization that turns the launch into a refusal, or finds an already refused launch invalidated, drops the name.

Every open-new marker carries `nameVersion: 1` and `requestedName`. Recovery
accepts them only for an `open`/`new` marker whose version is numeric 1 and whose
name is nonempty, trimmed, at most 256 code units, free of controls and unpaired
surrogates, and then adds `requestedName` and `actualName:null` to the interrupted
result. Older or malformed markers recover without either field and keep their
recorded effects. Recovery never launches, saves, delivers or reads a descriptor.
A saved result is immutable: replay and publication retries reuse its snapshot.

### Versioned stop (issue #1022, slice D)

`executeStop` in `trigger-actions.js` acquires the normalized session FIFO,
resolves only an already-open local target, pins its session object, generation
and PTY, and holds the tab input mutex through result publication. Known closed
targets return `not-found` / `session not open here`; unknown IDs return
`not-found` / `session not found`. Remote, scheduled, background/attach and plain
terminal targets are refused, regardless of remoteTriggers. Stop never opens,
attaches or selects a session. `broker.waitForReady(deadline)` observes the
existing main-frame handshake without sending a renderer action; its returned
readiness validation detects reload or orderly close throughout the operation.

Bare stop requires readable idle, no busy flag, an observable empty composer
and `getQuietMs()` silence since `lastInputAt || 0`. Each sample validates the
pinned ownership first, then activity, then composer. Pending/unobservable input
refuses immediately. Empty recent input waits only for the remaining quiet
interval under the original deadline; deadline equality refuses
`session input not quiet`. Every guard is repeated after saving the marker and
immediately before termination, including new quiet intervals after type/delete.
There is no deferred stop after a terminal refusal.

`before` uses the same pinned `deliverSingle` and `submitWithVerify` path with
`waitForFinalTurn:true`. The actual Enter timestamp is passed to
`waitForBusyFall` in completed-turn mode: no-rise never grants permission to
stop. Completion needs post-Enter idle, observed busy fall, or the note's own
transcript entry followed by a closed quiet turn. Delivery/verification/final
wait failures map to `note step not finished`, retain diagnostics in `delivery`
and request no kill. Closing retains `Switchboard is closing.`. After completion,
new busy/shell/waiting activity, pending input, writer or target changes refuse.
Transcript fallback may account for a stale busy/shell descriptor only while
its timestamp, transcript identity/closure and busy observation remain valid.
Published transcript identity uses string device/inode values so the reader's
BigInt stat fields never reach JSON markers or results.
Sandbox status and stop checks use the same v1 namespace proof as prompt writes;
missing proof cannot use the ordinary direct-key fallback.

Both the sidebar IPC and the trigger call `stopLocalSession` in
`src/main/terminals/stop-session.js`, which records `stopRequested` before
`killPty`. Attach detachment remains separate. A kill request is not closure:
the trigger waits for the pinned object's `exited` flag. Timeout returns
`session stop not confirmed`, `uncertain:true`; a note timeout never initiates
termination. A natural exit during a bare quiet wait or after confirmed note
completion counts as closed, provided the pinned generation and PTY still match.

The sidebar retains its historical `{ok:true}` reply for a normal open session,
including a failed kill request. The trigger treats a genuine first-request
failure as `session stop failed`. Both callers accept a PTY already in
`killedPtys` as termination pending without invoking kill again. A genuine
failure clears `stopRequested` so a later natural exit is not labelled Stopped.
Failed backend kills are removed from `killedPtys`; a later trigger retries the
kill, refusing `session stop failed` if that retry fails instead of waiting on
the earlier failed request.

A completed OSC busy fall records its completion and Enter timestamps. A
busy/shell descriptor stamped at or before that completion is stale: stop waits
within the original deadline for descriptor idle or the note's own closed,
quiet transcript turn. It never sends the note again. A later busy stamp or
busy rise refuses new activity. Composer, ownership and target checks remain
active during this wait. Expiration while waiting for renderer readiness with
`before` returns `note step not finished`; closing keeps its dedicated reason.
The stale-descriptor transcript gate is exercised after OSC completion with a
frozen busy timestamp: the note's quiet closed turn permits one kill, while an
open or still-changing transcript, a closure older than its prompt, or a missing
own prompt waits until the original deadline without a kill or a second note.

Markers record the claimed/prompt-attempted/note-delivered/note-finished and
stop-requested phases. Confirmed kill requests set `stop_requested:true`;
restart recovery retains this and note evidence, emits `interrupted by restart`
with uncertainty, and never resumes the pending stop. The immutable terminal
result wins over leftover input/marker files. Marker publication errors prevent
the next side effect; a marker failure after termination was requested remains
uncertain. Result failure retains recovery files. No UI or sandbox launch gate
changes belong to this slice.

### Versioned requests (issue #1022, slice B)

The watcher dispatches parsed objects with an own `version` or `action` property
to `src/main/triggers/trigger-actions.js`, before legacy command validation or
remote delivery. Objects with neither property still use the existing legacy
command/chain/key path, including its delivery, locking and publication rules.
Neither
`version` nor `action` means legacy dispatch, including arrays, null, numbers
and strings under UUID-shaped filenames of either case. They retain their
exact legacy result shapes, including null's generic internal-error result
and logging. The standalone v1 validator still rejects non-objects first.
Regular-file, 64 KiB, age and parse/retry guards remain transport guards before
dispatch. Unparseable or oversized stable regular input keeps the legacy
transport envelope after the namespace decision. Non-regular or unhashable
input is retained without a result.

Supported schemas (publish UTF-8 JSON by same-directory atomic rename):

```json
{"version":1,"action":"open","sessionId":"01234567-89ab-cdef-0123-456789abcdef","prompt":"Continue","timeout_ms":300000,"expectedCwd":"/work/project"}
{"version":1,"action":"open","new":{"project":"/work/project","name":"Follow-up"},"prompt":"Investigate"}
{"version":1,"action":"stop","sessionId":"01234567-89ab-cdef-0123-456789abcdef","before":"Save a note"}
```

The filename stem must be a lowercase UUID of shape
`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` (hexadecimal, no UUID version restriction).
Session IDs accept either case and normalize to lowercase. Prompt is optional
for resume, required for new; `before` is optional for stop. Explicit null/empty
text is invalid. Prompts remain verbatim; validated names are trimmed by the
lifecycle storage path. New projects must be absolute native paths.
There are no launch flags or focus field. `expectedCwd` is allowed only with an
existing ID. Explicit `timeout_ms` must be an integer in 1–600000.

The first failing schema check wins in this exact order:

| Check | Stable reason |
|---|---|
| Non-null, non-array object | `trigger must be an object` |
| Strict numeric version 1 | `unsupported version` |
| Action `open` or `stop` | `unsupported action` |
| Lowercase UUID filename | `trigger filename must be a lowercase UUID` |
| Open has exactly one own target property | `open requires exactly one of sessionId or new` |
| Stop has own ID property | `missing required field: sessionId` |
| Allowed properties for the mode, including `new` keys | `unsupported field: <path>` |
| ID shape | `sessionId must be a UUID` |
| New is an object | `new must be an object` |
| Absolute project | `new.project must be an absolute path` |
| Nonblank name | `new.name must be a non-empty string` |
| Name length at most 256 JS characters | `new.name too long (max 256 characters)` |
| Name excludes U+0000–001F and U+007F | `new.name contains control characters` |
| Required/present text nonblank | `<field> must be a non-empty string` |
| Text length at most 4096 JS characters | `<field> too long (max 4 KB)` |
| Text excludes CR/LF/NUL/ESC | `<field> contains forbidden control characters (\r \n \0 \x1b)` |
| Explicit timeout | `invalid timeout_ms` |
| Present expected cwd nonblank string | `expectedCwd must be a non-empty string when present` |

`<path>` is the lexicographically first unsupported dotted path. Enumerate
nested keys only for a valid object. `<field>` is `prompt` or `before`. Own
null/false properties still count as present. Stop rejects `new` and `prompt`;
resume rejects `before`; new rejects `expectedCwd`. All modes reject arbitrary
properties, including legacy command/key/chain, options, cli, wait and focus.

Main supplies lifecycle ports for open/resume/new and stop. Without those ports,
actions retain `outcome:"refused"`, `reason:"session action not implemented in this build"`,
before target resolution, writes or renderer work. Calling the standalone
actions helper without lifecycle ports keeps the same safe build refusal.

Every classified result echoes the requested `version` and `action` (null when
missing, unsupported values unchanged). Validation failures have `ok:false`,
`outcome:"refused"`, stable `reason`, canonical valid requested `sessionId` or
null, `submitted:"no"`, `wrote:false`, and `steps_total` zero until prompt/before has
passed text validation, then one. Rejected fields, blank/oversized/control
text, and text not reached in validation order contribute zero. Later timeout
or cwd failures preserve one already validated text step.
Open-resume starts with `resumed:false`; open-new starts with `created:false`.
New allocates its ID only after project admission. Successful opens return
`opened`, `ok:true`, `reason:null`; confirmed spawn flags and partial submission
evidence survive later refusals. Stop returns `closed` only on pinned exit.
OS/parser details belong in `error`, not stable codes.

Versioned terminal results retain `processed/<uuid>.result.json` and the
existing public envelope. The shared publisher now serves both families:
writer ACK, temporary write/file flush/rename/parent flush, then input and marker
cleanup. Matching requests replay stored bytes; different supplied requests
preserve the owner's result and use conflict sidecar/archive publication.
Publication and cleanup failures schedule retry without repeating effects.

Namespace ownership precedes family dispatch, including legacy input that
reuses an action UUID. Unjournalled results/markers are occupied with unknown
identity, not permission to overwrite or deliver. Marker recovery is guarded
and can reconcile an interrupted action without executing it.
Recovery reads lstat each result/marker before opening it, then open with
`O_RDONLY | O_NOFOLLOW | O_NONBLOCK` where available on POSIX, or `O_RDONLY`
alone on Windows. Descriptor fstat must still identify a regular file of at
most 64 KiB. Reads use that descriptor with a 64 KiB + 1 byte ceiling, reject
overflow even after file growth, and always close the descriptor. The initial
lstat rejects symlinks, FIFOs and other types before opening them; POSIX open
flags also protect against path replacement. Action result recovery requires
version 1, action open/stop and no `type` field. A legacy result still occupies
its namespace even though it is not an action recovery envelope. Unreadable
or uncertain ownership retains input with no fallback result. Invalid orphan
state is logged without replaying an action.
For an unoccupied namespace, stale v1 requests validate schema before age, including
strict version and lowercase filename checks. V1 publication always uses the
canonical lowercase spelling: a stale or invalid v1 file named in uppercase
gets its result only at the lowercase path. Legacy publication keeps its
original filename behavior.

The schema integration tests poll the canonical lowercase result path and
compare its exact directory-entry spelling. Checking existence alone hides an
uppercase expectation on Windows and then times out on a case-sensitive host.
Their helper is named `runTrigger`: the default-runner canary reserves the
`await run(t,` source pattern for opt-in CLI journeys. The actual recovery FIFO
test runs on Linux (`mkfifo`) and skips Windows with an explicit reason.

Startup recovery scans `processed/<uuid>.action.json` through the same filename
queue and eight-stem backpressure (case aliases share their lowercased stem's slot), including orphan markers. An input present
in the startup scan owns its dispatch; the marker scan does not dispatch it
again, including a case alias on Windows. Orphan recovery is unchanged. Recovery precedes
age checks and produces `refused`, `interrupted by restart`, `uncertain:true`;
it preserves the normalized ID and recorded boolean lifecycle/write evidence,
submission rank and step count. The recovery record uses `version`, `action`,
`mode` (`new`/`resume`/`stop`), `sessionId`, `deadline` and confirmed evidence
fields. The open/new and stop executions in `trigger-actions.js` save markers
through `execution.saveMarker`; only some precede the effect they name. Stop
saves `claimed` and `prompt-attempted` before the final note is delivered,
`note-delivered` after that delivery returns, `note-finished` (or `claimed`
without a note) before the stop request, and `stop-requested` after `deps.stop`
returned. Open/new saves `claimed` before the spawn, `spawned` once the tab has
opened, the same phase again once the opened session is accepted, and the
submission evidence (`submitted` once Enter was written) after prompt delivery.
A marker that follows its effect records evidence of it; it does not reserve
it. The recovery reader alone does not provide exactly-once execution or a
power-loss guarantee.

`resolveLocalTarget(id, deps)` is a read-only closed-transcript resolver. It
accepts injected filesystem, clocks/deadline, cache readers, verified-cwd parser,
worktree resolver and project snapshot. It returns the exact local top-level
transcript, recorded cwd and project separately. It scans only direct project
folders for the normalized UUID basename, including cold cache and duplicate
case/folder detection, and never descends into subagents or remote `alias::`
folders. A cached local placeholder is known but is not transcript proof.
Read/list errors fail closed; regular readable JSONL is checked within a bounded
256 KiB head, then the existing bounded `extractVerifiedCwdFromJsonl` verifies
cwd. Duplicate transcripts refuse `ambiguous session transcript`; known
missing/empty/unreadable/unusable transcripts refuse `no readable transcript`;
unknown IDs return `not-found`, `session not found`; unverifiable cwd refuses
`session cwd unavailable`. Remote-only cache evidence refuses
`remote sessions are not supported`.

`resolveProject(project, deps)` requires a consistent snapshot with local
`allProjects` entries (`projectPath`, optional `remoteAlias`), `hiddenProjects`
and `hiddenProjectKinds`. Main's `getTriggerProjectSnapshot` refuses both
`projectsError` conflict envelopes and effect-free `projectsStale` rows, as well
as hidden-setting provenance changes. Rejected conflicts always return an error
envelope, even after a successful snapshot; there is no cached fallback. These
are marked transient, with the conflict reason (`db`, `live`, etc.), `stale`, or
`settings` retained for diagnostics. The conflict envelope keeps its two enumerable
fields (`code`, `message`) for preload's strict shape check; its non-enumerable
`reason` is available only to the main-process trigger lookup and is not sent over IPC.
`resolveProject` retries conflicts, stale
snapshots and errors explicitly marked `transient: true` with backoffs of 250 ms,
500 ms, 1 s, then 2 s capped, until the earlier of the action's original
`timeout_ms` deadline and the trigger max age. It never
resolves against those rows. A final partial wait consumes the remaining budget
without starting another lookup at the deadline. Exhaustion refuses with
`project lookup unavailable` and logs one `[trigger] project lookup unavailable
after N lookups (last: reason)` line. The first snapshot read may log a
`[projects] snapshot conflict`; retries suppress that line via `logConflict`. A lost
reconcile logs once per streak and the lookup gets a read-only build instead.
A stalled read still means
`session action timed out`; a consistent `unknown project` refuses immediately.
Non-transient snapshot errors/missing provenance still refuse immediately with
`project lookup unavailable` and a diagnostic.

Each waiting action holds one of the watcher's 8 in-flight slots. Other free
slots can run independently, but enough waiting opens can queue other triggers.
A waiting resume also holds its session lock, so a stop for that session queues
behind it.
During backoff, the captured exit authority and request staleness/identity are
checked at intervals of at most 50 ms, and again between retries. The
`checkProjectLookup` callback is never consulted for a consistent first lookup.
A shutdown capture stays invalid after rollback. Production discards `start()`'s
return value, so it does not call watcher `close()` to abort these waits.
A replaced or removed input refuses with `trigger changed or was cancelled` only
during project-lookup waits; its callback is separate from the shared age check
used after session-lock acquisition. Post-join verification (`verifyJoined`)
sets `retryProjectLookup: false`: one lookup, with a transient conflict refused
immediately as `project lookup unavailable`, without lookup-wait callbacks or
backoff. Final main-process launch validation sets `retryProjectLookup: false`:
one lookup, with any transient
conflict immediately refused as `project lookup unavailable` and logged, before
the broker's deadline can turn a backoff into an uncertain renderer timeout.

Exact normalized local hidden membership is checked
before known membership and directory existence, with `project is archived`
for archive/delete/legacy hidden entries. Kind-only and remote-qualified entries
do not deny a local path; group archive records do not deny known projects.
The optional `hiddenProjectScopes` snapshot field qualifies each hidden
entry by `{ alias: null|string }` through the shared `projectHiddenMatcher`,
with an identity target normaliser.
A mark scoped to another host does not refuse a local trigger. Missing scopes
retain legacy bare-path matching; callers supplying scopes must carry the
current global map alongside the hidden entries. Only absolute hidden paths
participate in local trigger resolution; relative entries are ignored before
normalization. One matcher serves both recorded-cwd selection and admission.
Unknown membership refuses `unknown project`; missing project/recorded worktree
cwd refuses `project directory does not exist`. Deadline checks refuse
`session action timed out`. Cache and project-snapshot promises share the supplied
deadline, with injectable timer functions; a stalled async port cannot hang
resolution. This helper does not import projects or fall back
to a parent cwd for launch.
An exact known worktree project takes precedence over its collapsed repository
root, so a settings-hidden ancestor does not deny that distinct visible project.
An exact settings-hidden recorded cwd still refuses before root fallback.

`getProjectsSnapshot` is shared by the ordinary IPC and v1 admission.
`getTriggerProjectSnapshot` retains settings-hidden provenance and refuses a
concurrent provenance change. Closed resume revalidates exact transcript
identity and recorded cwd before spawn, with no fresh-start fallback. New uses
the known project and ordinary defaults. Stop and its final note are
implemented by `executeStop` (see "Versioned stop"). A successful resolution
alone never authorizes launch or writing.

Each watcher owns one `createNewSessionLimiter` bucket: capacity three,
continuous refill of one token per 20000 ms, capped at three, reset on restart.
Its synchronous `reserve()` is atomic in one JS event loop and returns null on
exhaustion. A reservation's `refund()` is idempotent for definite pre-spawn
failure; `retain()` makes it nonrefundable once spawn may have happened. There
is no timer, refill queue, setting or open-session cap. The new-session path
reserves after schema/project validation and before allocating the ID, returns
`new session rate limit exceeded` on exhaustion, and retains uncertain effects.
Resume, stop and manual + never consume a token. Tests use injected clocks for burst/refill/refund and parallel reservation.

### Sandbox writer identity

A pinned v1 binding keeps the first complete, unexpired, conversation-authorized
writer identity (generation, host PTY, writer namespace, host writer PID/start,
namespace-local PID). A missing or uncertain observation neither pins nor
clears it. Any later usable observation with another identity revokes the
binding for good: status reads return `undefined`, writes and stop refuse with
`session target changed`, and the original identity returning does not restore
authority. Conversation-ID continuity alone never authorizes another process.
Stop reads the revocation after each of its status observations, including the
last one before the backend call. The reader returns no usable writer or
identity when its final revalidation ends at or after the absolute deadline.
The `/proc` scan tolerates entries it cannot use: a process that exited during
the scan (`ENOENT`/`ESRCH`) and a process whose PID namespace link is denied
(`EACCES`/`EPERM`) do not make it incomplete, because the former no longer
exists and the latter is read for its status and start only. A denied entry
whose NSpid and start match a live descriptor candidate (checked for every
candidate, so a competing writer cannot disappear from the uniqueness check), or
a denied anchor, still makes the observation uncertain. The absolute deadline is
rechecked between the descriptor `lstat` and content reads, and between the
`status`, `stat` and namespace reads of each process; an expired scan starts no
further read or `/proc` enumeration. `test/trigger-actions-readiness.test.js` drives the
shipped `scripts/claude-sandbox.sh` and node-pty against the real `/proc`.

### Open target after waits

`executeOpen` retains the session object, PTY and generation once the target is
accepted and checks them again, with the map binding and eligibility, after the
tab lock, the name save and the prompt delivery, immediately before a success is
published. For an existing tab (reattach) the object, PTY and generation are
snapshotted when the entry is pinned, before the tab lock; a change by the time
the lock is held is refused before any renderer dispatch, and the ACK-time and
final checks compare against the same snapshot. Any other object bound under
the requested ID refuses the action; a same-object re-key keeps it valid. The watcher-supplied
staleness check runs right after the session FIFO is acquired, before any target
work; a refusal refunds an unretained rate token.

### Action cancellation

`createExitAttempts` hands each action a capture (`captureAuthority`) taken
before its asynchronous work; the capture is invalid for good once any close
commitment happened after it, even after a rolled-back update makes
`launchAllowed()` true again. An invalid capture refuses with
`Switchboard is closing.` at every check, including the guarded prompt/Enter
writes, keeping the confirmed `created`/`resumed` and partial-delivery evidence.
Right before publication, open and stop normalize the result against the same
capture: a result of an action that was cancelled, successful or not, becomes
the `Switchboard is closing.` refusal, so a late name-save, liveness or lookup
failure, or a close committed after a successful stop, cannot publish another
outcome. Established effects (`created`, `resumed`, `stop_requested`, delivery
evidence) and `uncertain` stay on the result. The normalization runs twice:
before the result is handed to the publisher, and again by the request
namespace right after it has awaited the journal and immediately before it sends
the terminal journal command (`namespace.publish(result, finalize)`), so a
cancellation that lands while the journal is slow is stored as the refusal. An
open also rechecks its accepted target (object, map binding, PTY, generation,
eligibility) at that point: a successful result whose target changed during the
journal wait is stored as `session target changed`, with the launch and delivery
evidence kept; cancellation keeps precedence. The action returns the finalized
result. Once the journal command has been sent the
result is committed: a later cancellation does not rewrite it, and a result
already published is never rewritten.

### Sandbox control directory

`getTriggersDir()` is exported and resolves the nonempty
`SWITCHBOARD_TRIGGERS_DIR` override or `~/.switchboard/triggers` to an absolute
main-process path. The manual sandbox launch path (new/resume/fork) and the
schedule launcher prepare its `processed/` directory and pass that same path
as `SWITCHBOARD_SANDBOX_TRIGGERS_DIR`; a relative app override is never resolved
against a different session cwd. Legacy dispatch and result paths are unchanged.

The wrapper protects the whole control tree and separately resolved `processed`
target read-only through every visible writable mount alias, pins ancestors,
and refuses unsafe overlaps, mutable symlinks and missing visible paths with
status 125 before CLI execution. Final mount-plan rebuilding rechecks protection.
Requested, lexical and `readlink -m` control-path forms containing LF or CR refuse even when the control directory does not exist yet; NUL-terminated resolution preserves trailing LF for this check.
A control directory inside the project can launch protected read-only. Unrelated
newline-containing writable paths remain allowed; unrepresentable overlapping
mounts refuse. The full final rebuild is retained: rechecking only control
paths would need to validate cached mount sources and ancestor pins after
symlink changes as well as newly materialised state mounts.
Host watcher publication stays writable. Only fresh sandbox launches acquire
these mounts; existing sessions are not terminated or remounted.

Launch coverage evaluates the shipped complete `open-terminal` registration and
`runScheduleCommand` with injected spawn ports. Each new/resume/fork case asserts
its CLI arguments, spawn cwd and control path at `spawnPty`; the schedule case
checks `cpSpawn`. Wrapper cases use Linux-only skips, including fake-bwrap cases,
so Windows CI does not pay Git Bash startup and mount-plan costs. Real-bwrap
coverage reads a sentinel through every view and writes beside pinned ancestors
before checking denied control writes, ruling out absent or broadly read-only views.

Protection of triggers, results and markers **does not hold when the Podman
socket is exposed** by `SWITCHBOARD_SANDBOX_PODMAN=1`: that service can mount host
paths writable in another container. The Podman opt-in and successful launch
behavior remain unchanged, with no refusal solely for exposing the socket and
no retry without Sandbox. See [sandbox.md](../../docs/sandbox.md#file-trigger-control-directory).

Result publication uses the synchronous Windows rename retry policy documented
in [session-cache.md](session-cache.md#atomic-rename-retries-on-windows-900).
When that rename retry is exhausted, `writeResult` rethrows; the input is
retained, not deleted, and retried after 250 ms, 1 s, 5 s, then 30 s capped
(see "Shared result namespace" above).

### Escape key trigger

`{ "sessionId": "<id>", "key": "escape" }` sends exactly one `\x1b` byte to
a live local PTY tab waiting on a dialog: a question, a permission prompt or
another CLI dialog. It sends no Enter, text, retry or composer cleanup. It
uses the same session FIFO, pinned delivery, tab mutex, liveness and optional
`expectedCwd` guard as command delivery; it skips command readiness and composer
waits. `binding.prepareKey()` awaits the Windows process table refresh within
the trigger's deadline before checking the fresh writer observation.
`binding.writeKey()` awaits the same freshness again, then the pinned handle's
synchronous `check()` re-inspects the writer inside the write, before calling
the underlying PTY handle. A failed or timed-out refresh refuses with
`process table not fresh` and writes nothing. Both checks require
`writer.status === 'waiting'`, ownership `mine` and a writer session id matching
the pinned effective target id. They use the observed writer rather than
`getCliStatus`'s fs.watch-fed cache. Each queued trigger obtains its own fresh
observation. Supported observations without a readable descriptor fail closed
as `unknown`. Escape triggers are unavailable on macOS, for plain terminals
and for remote sessions. Unsupported observation and ineligible tabs, including
attach tabs, return the distinct unsupported-platform-or-tab reason below.
Neither refusal writes any bytes. The
descriptor can still change after the final inspection; the check and the CLI
process are not an atomic operation. Command delivery retains its existing
ownership and availability behaviour.

Writer observations preserve a single verified writer alongside an `uncertain`
flag when another descriptor's ancestry is unknown. The pinned binding in
`trigger-context.js` applies one rule: uncertainty may block an acceptance;
it must never hide a refusal. A verified foreign writer still refuses commands
and Escape. A verified target writer with uncertainty keeps ownership `unknown`:
Escape refuses with `tab writer not proven`, while a command addressed by a direct
tab ID retains its existing permission to proceed. Historical IDs and descriptor
fallback still require ownership proof. Without uncertainty, a verified waiting
target writer receives Escape. Missing writers retain their existing behaviour.

Whether a single ESC written through ConPTY reaches the CLI as an Escape key
on Windows has not been verified live.

`key` and `command` are mutually exclusive. The only supported key value is
`"escape"`; `chain` and an explicit `wait` (even `"none"`) are refused with a
reason. Remote sessions are refused, including those attached in a tab. The
existing ban on control characters, including `\x1b`, in `command` is unchanged.
A stray `key` field on a command trigger is deliberately refused instead of
being ignored, a compatibility change from before key triggers were supported.

Success is `{ ok: true, sessionId, key: "escape", submitted: "no", wrote: true, steps_total: 0 }`:
`ok` and `wrote` mean the key was written, while `submitted` and `steps_total` describe
command submission (no command was submitted). No reaction is observed or
claimed, and no `left_waiting` field is emitted. Refusals have `ok: false`,
`submitted: "no"`, `wrote: false`, `steps_total: 0`, `sessionId`, `error` and an explicit `reason`.
The principal reasons are:

- `session not waiting on a dialog (status: <s>)`
- `tab writer not proven`
- `escape needs a session whose state can be observed here (unsupported on this platform or tab)`
- `session not found`
- `escape is not supported on remote sessions`
- `key and command are mutually exclusive`
- `unsupported key: only "escape" is supported`
- `key does not support chain`
- `key does not support wait`

Other admission, liveness, target and ownership failures retain the existing
delivery errors. Tests: `test/trigger-escape-key.test.js`.

### `start(ctx)` → `{ close() }`

Starts the watcher.  Call once at app boot.

I3: main wraps watcher startup in try/catch so a boot failure cannot abort
`app.whenReady` and silently lose the auto-updater or other startup work.
The watcher failure is logged locally; the bounded deletion-holds continuation
also catches startup errors. Updater initialization stays outside that continuation.

```js
// main.js
require('./src/main/triggers/trigger-watcher').start(createTriggerContext({
  activeSessions, log, getCliStatus, projectsDir: PROJECTS_DIR,
  getLiveDescriptor, resolveSessionId, get remote() { /* remoteTriggers gate */ },
}));

// trigger-context.js builds the ctx:
{
  log,                                   // electron-log compatible
  resolveSessionId(id),                  // re-key resolution, lowercased
  getPtyForSession(sessionId),           // → { session, generation, ptyProcess, cwd, keyKind, handle } | null
  isSessionBusy(sessionId, binding),     // → boolean
  getComposerState(sessionId),           // → { pending, lastInputAt } | null
  lookupDeliveryFallback(id, deadline),  // descriptor → local tab, or { background } / { ambiguous }
  pinDelivery(requestedId, entry, chain),// → { binding, ctx, handle } — see "Re-keyed sessions"
  isPtyAlive(ptyProcess),                // optional; only present when supplied
  getLiveDescriptor(sessionId),          // optional
  remote,                                // optional getter; see "Remote socket targets"
  getTranscriptTurn, forgetTranscriptTurn, // when projectsDir is given
  getCliStatus(sessionId, binding),      // when getCliStatus is given
}
```

`getPtyForSession` returns `null` when the session is unknown or has already exited.
When no PTY or remote socket target is found, optional `ctx.getLiveDescriptor`
calls `cliSessionState.findLiveProcess` through `trigger-context.js` and main's
wiring. This on-demand descriptor reader checks the live pid and, when
available, its process start time without requiring a seeded watcher or an
open Agents view. A descriptor with `kind: "bg"` produces
`{ ok: false, submitted: "no", error: "background session, not attached here", jobId, sessionId }`.
The exact error string is matched by the harness. Unknown, dead and non-bg
targets retain `session not found`; the existing remote path keeps precedence.

An attach tab is an `activeSessions` entry keyed by the bg session id with
`isAttach: true` and `attachJobId`. It follows the ordinary local PTY path:
composer checks, the bg descriptor through `getCliStatus`, and the bg transcript
through `getTranscriptTurn` for compaction evidence. No headless attach is
attempted. `test/trigger-background.test.js` exercises the real watcher,
context and descriptor reader with disposable files and an in-memory attach
PTY, including a compact chain that holds its next step for descriptor idle.

`isSessionBusy` reads `session._cliBusy` — the same flag that tracks OSC 0 title-change spinner chars.
`getComposerState` reads `session.composerState`, the running model of what the
user typed and has not submitted (`src/main/terminals/composer-state.js`, fed from
`src/main/terminals/terminal-input.js`, called from `ipcMain.on('terminal-input')`).  It returns
`null` for an unknown or exited session, and **a `null` — or an absent `getComposerState` — means busy, never
free**.

### Re-keyed sessions

A proven `continued-in` conversation is reached through the tab's re-key to its new id, with no continuation lookup fallback.

A fork or clear-family command can re-key the same active session object. That
mapping locates a tab; it is not permission to write to its new conversation.
The requested id remains verbatim in results, and the effective id starts as
its lowercase form. An old id reaches the tab only along proven `continued-in`
records and its verified closest interactive writer. After a user's `/clear`,
`/new`, `/reset` or fork, an observable unrelated writer refuses the trigger
with zero bytes, including before UI re-keying. An unreadable writer keeps the
ADR's availability fallback for direct keys; a historical alias must prove
ownership before text. A reopened live direct id takes lookup precedence.

Delivery traverses `continued-in` with the existing depth/node limits, retaining
intermediate reachable ids. The optional reachability output separately marks
`incomplete` when a branch is missing or unresolved. A verified reachable writer
remains `mine` beside a missing branch; an unreachable writer stays `unknown`
until the traversal is complete. Cycles, malformed records and index waits
remain unresolved. Restore's terminal-candidate and `unresolved` policy is unchanged.

Admission skips the background-job traversal when the observed tab writer already
names the requested id and the same descriptor snapshot has no `kind: "bg"`
descriptor. Process identity does not prove descriptor content is current: a
writer still naming R must not hide R's continuation into an unattached bg job.
Other delivery traversals scan transcript nodes in 1 MiB
chunks, under a total 512 MiB transcript-size cap and the existing 32-edge/128-node
limits. A cap overflow or read failure leaves ownership unknown; chunk boundaries
alone do not. The last serialized index, including an unfinished line, is shared
by all bindings of a watcher per path, with at most 128 entries and 32 MiB of
serialized strings (UTF-8 byte lengths). Oldest retained entries are evicted
until both limits hold. The parsed index omits `pending`; the scanner derives
that partial line from the serialized index on append. Unchanged size,
mtime and file identity reuse the index without reading. Append resumes from the
indexed byte offset after checking file identity and matching the first and last
64 indexed bytes; only appended data and these validation bytes are read. A
truncate, replacement, different head/tail or same-size mtime change rescans from
byte zero. These boundary checks cannot detect arbitrary edits in the middle
of a file that also grows while retaining its indexed head and tail.
The continuation cache uses BigInt device/inode/birth-time identity and nanosecond
mtime before and after scanning (#652), for the NTFS rationale in
[session-state.md](session-state.md) (#648).

Descriptor-less CLI ancestors are recognized by the native Claude executable
name or Node's first non-option script argument. The script may name the scoped
`@anthropic-ai/claude-code/cli.js` directly or resolve to it through `readRealpath`
(default `fs.realpathSync`), including Linux npm/nvm bin symlinks. A failed
realpath is not evidence of a CLI; later launcher arguments do not qualify.

Delivery pins the session object, `session.generation`, PTY object and available
process-start identity. Busy/composer reads stay on that object; descriptor and
transcript reads follow its effective identity. Re-keying does not change its
lock. A new direct-key target or invalid generation refuses the pinned delivery
instead of redirecting it. Transcript readers forget old cursors when the
effective identity changes or the chain resets.

Every delivery first joins the mandatory normalized-id FIFO, including the
existing historical-id equivalence group, then a mutex keyed by the pinned tab.
The FIFO wait remains outside `timeout_ms`; descriptor lookup, tab mutex and
pre-text ownership waits consume the remaining command/chain budget. Different
tabs progress independently. The mutex remains held through verification and
result production, and canceled waiters cannot erase a still-held queue.
The tab mutex is shared through `src/main/terminals/tab-input-lock.js` with the Send
to background action. That action refuses while automation owns the tab;
new triggers wait behind a pending handoff and revalidate their pinned binding
after acquiring it. See bg-agents.md, "Send to background".
Ordinary single-command verification retains its existing verification windows;
compact and chained steps retain their existing deadlines.

Lookup, pinning, admission and tab-lock waits consume that deadline budget but
are excluded from published `waited_ms` and `total_waited_ms`. These fields
retain the documented idle, composer, readiness, verification and turn waits:
the chain total equals its initial idle wait plus its step waits, with the
existing exception for a partial wait before an unrecorded step. They are not
wall-clock delivery durations.

The deadline is checked only before text. Once text is written, the initial
and recovery Enter still check binding, liveness and ownership, even after the
step deadline passes. This prevents leaving valid text stranded solely because
the inter-keystroke delay crossed the deadline.

On a local miss, the existing remote snapshot (including its failure or
ambiguity) wins. Only then can a unique, identity-verified closest interactive
descriptor locate an eligible local Claude tab without re-keying the UI.
Background jobs still fail immediately with their job id. macOS and namespace-only
sandbox aliases fail lookup immediately; no-hint, stale, external and ambiguous
candidates do not authorize writes. A plausible cold/torn hint gets at most one
shared process-table refresh/recheck within the remaining budget. Historical
aliases already pin a tab and follow the separate alias ownership policy.

Ownership checking applies exactly to `!isPlainTerminal && host == null &&
!isAttach`. Other tabs retain normal gates, serialization and T/G/liveness
checks. Each trigger text, Enter and recovery Enter rereads ownership. Direct
unknown never awaits a process refresh. Alias unknown may wait before text;
both Enter guards are synchronous and refuse unknown without waiting or
replaying text. Nested headless/background writers cannot authorize a tab;
interactive descendants cannot override the closest writer. Stale identities
are discarded, and torn or unresolved ancestor roles remain unknown.

Descriptor-less ancestors are also checked for a CLI process: Linux reads
`/proc/<pid>/cmdline`; Windows retains `CommandLine` in its shared process
table. A native `claude` executable or Node's Claude CLI script marks an
intervening writer regardless of descriptor `kind`. An unreadable process
command keeps the verdict unknown. Thus a nested interactive descriptor cannot
become the tab writer when its parent CLI descriptor is absent. Background-job
misses also match `bridgeSessionId`, without treating it as local ownership.

A chain's own guarded clear-family text plus Enter authorizes only that chain
on the same T/G, even without a re-key or readable successor descriptor. A lagging
pre-reset id does not bind a successor. The first verified different id from
the anchored writer generation binds the new effective id; subsequent unrelated
moves refuse. `/resume X`, quoted `/clear` and uppercase variants do not grant
reset authorization. A separately queued trigger receives none of it. Completed
reset steps never send recovery Enter into an observed successor, and old
compaction evidence never confirms a compact after reset.

Expected refusals are ordinary results. Before any bytes, `not sent` is safe to
retry. After text, refusal reports `step not confirmed`, `text_written` and
`enter_written`; `written` still means a complete text-plus-Enter pair. Text-only
residue is left in the composer without cleanup, so `submitted: "no"` alone is
not permission to resend. See ADR 0003 for the process-observation limits.
`test/trigger-clear-chain.test.js` runs `[/clear, reply]` through the shipped
watcher, with the re-key done by `session-transitions.js` while step 0 is
verified; without the resolution that chain ends with "session exited during
wait" at step 0.

### Session handle (2026-09-08, issue #220)

`trigger-watcher.js` never touches `session.pty` or a raw pid.  It writes and
probes liveness through a `handle` — `{ write(data), isAlive() }` — that
`getPtyForSession` attaches to the returned entry:

- `activeSessions` entries now carry `host` (`null` for a local `node-pty`
  session; a non-null hostname would mark a session whose process lives
  elsewhere) and `kind` (`'local-pty'` for a local session, `'remote-attach'`
  for a tmux attach, which `main.js` reads; the trigger watcher does not).
- `trigger-context.js`'s `createLocalSessionHandle(ptyProcess)` builds the
  local handle: `write` calls `ptyProcess.write`, `isAlive` is the same
  signal-0 probe (`process.kill(pid, 0)`, `EPERM` counts as alive) that used
  to live inline in `trigger-watcher.js` as `defaultIsPtyAlive`. `getPtyForSession`
  uses it whenever `session.host == null`; a non-null host takes
  `session.handle` from the tmux-attach entry. Unattached remote targets use
  the separate socket branch described below and do not construct a handle.
- `trigger-watcher.js` deduces the same local handle itself
  (`resolveHandle(entry)`, wrapping `entry.ptyProcess`) whenever a ctx doesn't
  supply `entry.handle` — this keeps every ctx implementation that predates
  this change (all of `test/trigger-watcher.test.js`'s hand-built ctx objects)
  working unmodified, since they still only shape `{ ptyProcess, cwd }`.
- `ctx.isPtyAlive`, when supplied, still overrides the handle's own
  `isAlive()` entirely (same as it overrode `defaultIsPtyAlive` before) —
  tests use this to simulate death without a real dying process.

Was a seam only: as of issue #221, `main.js`'s tmux-attach branch is the
first production caller to set a non-null `host` and a real `session.handle`
— see `.ai/contexts/session-cache.md`, "Remote hosts — tmux attach".

### Remote socket targets (issue #437)

Live local and tmux-attached entries retain precedence over `ctx.remote`, so
terminal input still respects the composer. An exited pane returns no entry
and may resolve to a remote socket. The optional context dependency is a
getter: the global `remoteTriggers` setting defaults to false in
`SETTING_DEFAULTS` (`public/setting-defaults.js`), and is read at trigger time rather than startup, from
`db.js`'s cached settings (an edit made outside the app is not seen until restart). There is
no UI. Remote reach is opt-in because a writer with access to the triggers
directory may otherwise gain access to unattached sessions; the sandbox bind
policy is owned separately.

`findSessionAliases` filters the cached descriptors using the enabled-host
predicate on every lookup. Each poll obtains a fresh remote dependency from
the getter, reads the global settings once and builds one enabled-alias set.
The context passes the predicate over that set to the indexer without reading
the settings a second time or once per alias. Disabled hosts can remain in
the cache, so a pull's
listing alone is insufficient authorization. No aliases means not found;
multiple aliases means a refusal naming them all. Neither alias nor descriptor,
pid or socket path comes from a trigger field. The shared adapter validates
the main-side path, refuses Windows pipes without reading key files, probes
the pid and puts the session id in the NDJSON line. Prompt text is stdin only;
these modules add no process-spawn site.

Remote targets support a single command, `none`/`idle`, `timeout_ms` and
`expectedCwd`. The cwd guard uses `path.posix.normalize`, is case-sensitive
on all platforms, strips a trailing slash except at root, and refuses a missing
cwd. Chains are refused because a complete turn can occur between pulls and
no inter-step readiness proof is available. The session lock already acquired
by the watcher is held for the entire idle wait and adapter call.

Idle polling uses `pollLoop` and its unref'd timers. It never refreshes a host.
The indexer stores its descriptor list before recording completed-pull `at`;
therefore `at >= start` alone can describe a pre-start fetch. Remember the first
post-start `at`, and accept status only from a later, strictly larger one.
The second pull started after the first completed. It proves a fetch after
the wait began, with a read up to a refresh cycle plus latency and one poll
old; it does not prove idle now. It costs about two cycles, up to ten minutes
at the default interval before latency; the 600000 ms cap can still expire.
No settle window compares the host clock with local time. A change of resolved
host during the wait is refused; pulls from different hosts cannot establish
freshness for one target.

Fresh idle permits the send; busy, waiting and shell keep waiting with distinct
deadline reasons. Unknown or absent fresh status refuses immediately. Fewer
than two post-start pulls gives `REASON_REMOTE_NO_FRESH_PULL`; shell uses
`REASON_REMOTE_SHELL`. Missing descriptors or a disabled host end the wait as
`session exited during wait`. Attachment is checked on each poll and immediately
before writing, so a user who attaches during the wait prevents a socket send.
`none` bounds descriptor age to twice `normalizeRefreshMs(remoteRefreshMs)`;
null `at` or an older pull refuses with the last backoff error. A newly started
id is not found until a pull lists it.

The queue channel does not type into a composer: no politeness wait, dialog
hold, Enter retry, busy edge, transcript fallback or post-send confirmation.
Success records `channel: socket`, host and the pre-write descriptor's status,
host `statusUpdatedAt` and local pull time, with absent status fields explicitly
null. Submission is assumed only, with zero retries and no confirmed field.
The adapter's definite failures map to not sent, a dead target maps to target
process not running, and `maybeWritten` maps to send unconfirmed with written
unknown. Callers must not treat an ambiguous write as a safe retry.

One adapter is shared by Send and triggers. It reserves the existing dedupe key
and a token from an alias/session bucket of 30 at 0.5 tokens/s before spawning.
Definite failures refund tokens; timeouts and unknown exits retain them. A
timeout retains dedupe; other non-zero exits preserve the earlier release
behavior. Pruning also removes buckets whose elapsed refill makes them full
and which have no pending send. Depleted buckets retain their rate history;
pending sends retain the bucket referenced by their refund callback.
The remote command check first refuses any command containing a Unicode
format character (\p{Cf}), a default-ignorable code point
(\p{Default_Ignorable_Code_Point}), U+2800 (braille blank), a variation selector
(U+FE00–U+FE0F or U+E0100–U+E01EF), U+034F (combining grapheme joiner), or a
tag-block character (U+E0000–U+E007F), anywhere in the string. This covers Hangul
fillers, U+17B4/U+17B5, U+180B–U+180F and U+2065 too. `REASON_REMOTE_FORMAT` is
`the command contains an invisible format character or blank that cannot be sent to a remote session; nothing was written`,
with `error: not sent` and `submitted: no`, before prefix
handling or idle waiting. The whole command is refused rather than stripped.
This includes ZWJ (U+200D), so remote prompts containing joined emoji such as
👩‍💻 are refused, as are emoji with variation selectors such as hearts,
soft hyphens and right-to-left marks; plain emoji without these characters still
pass. Local PTY and live tmux-attached delivery are unchanged. Whether the CLI strips
these characters before parsing socket input remains UNVERIFIED; this guard
does not depend on that behavior.

For remaining commands, leading and trailing whitespace is trimmed for the
prefix check without changing plain prompt text. A case-sensitive fixed
allow-list accepts only `/compact` and `/clear`, sent from the constants,
without arguments. First-non-whitespace `!` and `#` are refused before waiting,
with `REASON_REMOTE_BASH` and `REASON_REMOTE_MEMORY`; unsupported `/` retains
`REASON_REMOTE_SLASH`. Their fullwidth counterparts U+FF01, U+FF03 and U+FF0F
use the same respective refusal reasons because NFKC folds them to the ASCII
prefixes. The prompt itself is not normalized. `／compact` and `／clear` are
refused because they are not exact allow-list constants.
All four refusal strings are documented in
`docs/automation.md`, "Remote trigger targets". Mid-prompt `!`/`#` remain
text, as do their fullwidth counterparts. Their effect over the socket is
UNVERIFIED, as is queuing during a permission dialog. L1-L7 require a real host
and isolated running instance.

Tests exercise the real file watcher with a fake descriptor source and the
real context/indexer for host enablement. Polling tests keep a ref'd interval
in `finally`-protected test scope for Node 20/22; production timers stay unref'd.
U4 and U20 are guard-only tests.

## The submission contract

Purpose: serialize trigger submissions, protect modeled human input, and report only the submission evidence observed.
The delivery sequence is admission/locks → idle and composer/readiness gates → text plus Enter → verification →
non-final turn wait → result publication; failures retain their byte evidence.

- UNVERIFIABLE (external harness): compatibility with the harness repository's
  `conventions/session-trigger-transport.md` is an external contract; the local submission rules follow.
- **Politeness.** `waitForComposerFree(sessionId, ctx, deadlineMs)` polls at `IDLE_POLL_INTERVAL`; free requires
  observable state, `pending === 0` and `now - (lastInputAt || 0) >= getQuietMs()` (`SWITCHBOARD_TRIGGER_QUIET_MS` /
  `DEFAULT_QUIET_MS`). Missing state or accessor resolves towards busy.
- The composer wait gates single-command text, every chain step and an ordinary recovery `\r`, including
  `wait:"none"`. It is not an atomic exclusion of human input: initial Enter has no second composer wait; Escape and
  renderer input bypass it. A recovery Enter can submit a human's sentence, so never remove its composer gate.
- Pre-text waits consume `timeout_ms` or `getIdleTimeout()` (`SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS` /
  `DEFAULT_IDLE_TIMEOUT`). Recovery politeness uses the earlier of the supplied verification deadline and one
  `getSubmitVerifyMs()` window. Ordinary legacy non-compact singles supply no verification deadline; chains, v1 and
  compacts do. Legacy Enter guards may run after the text deadline; v1 guards enforce it on every write.
- A waiting trigger holds a `MAX_INFLIGHT` stem slot, so enough occupied composers can queue other targets.
  `wait:"none"` does not mean immediate delivery; use `timeout_ms` to bound its pre-text wait.
- UNVERIFIABLE (external CLI): slash-command submission can depend on the completion menu opening in an empty
  composer. Injected text can concatenate with real unsubmitted text; the model cannot observe residue from earlier
  trigger writes.

### Startup scan

- `start()` installs `fs.watch` before the synchronous `fs.readdirSync(triggersDir)`, with no intervening await. Scan
  names and live `rename` events enter the same `handleFile` → `dispatch` → `processTriggerFile` path, sharing
  `inFlight`, `retained`, `waitQueue` and `MAX_INFLIGHT`. Never add a separate scan dispatch path. `fs.watch`
  callbacks cannot run until the synchronous install-and-scan stack returns.
- UNVERIFIABLE (external filesystem): watcher-first ordering closes the application's scan/install gap, but delivery
  still depends on filesystem events and on the producer leaving the input present until consumption. It cannot
  guarantee observation of a file removed externally before scanning.
- Age is `Date.now() - guarded.opened.stat.mtimeMs > getTriggerMaxAgeMs()`, using the namespace reader's validated
  descriptor stat. `readRequestFile` checks lstat/fstat identity around reading; this is not a single-lstat transport.
  The age check applies to scan and live arrivals, including names delayed by `MAX_INFLIGHT`.
- `getTriggerMaxAgeMs()` reads `SWITCHBOARD_TRIGGER_MAX_AGE_MS` per file, never at import.
  `DEFAULT_TRIGGER_MAX_AGE_MS` and `DEFAULT_IDLE_TIMEOUT` independently contain the same default value; neither
  constant references the other. Keep that duplication visible when revising either budget.
- A newly admitted stale legacy request writes no bytes and publishes `ok:false`, `submitted:"no"`,
  `error:"not sent"`, with detail in `reason`. Input cleanup follows acknowledged publication; journal, publication or
  cleanup failure retains input for retry. Namespace replay/recovery precedes age admission; typed and versioned
  refusals use their own envelopes/schema order. The result path is `processed/<uuid>.result.json`; successful cleanup
  removes the input from the root.
- UNVERIFIABLE (external harness): `harness/cmd/harness/compact.go` relies on exact `not sent`, `chain timeout` and
  `DeliveryConfirmed` meanings for retry/guard release. Preserve reserved strings; put detail in `reason`, never
  append it to `error`. `not sent` means nothing was sent (safe to retry), `chain timeout` means a chain stalled
  after writing; a refusal that wrote nothing (a stale trigger, a step-0 refusal) reports `not sent`.
- The root scan is non-recursive and ignores non-JSON names and path separators. The separate `processed/` scan
  dispatches only lowercase UUID `.action.json` orphan markers, using their input names; input-list comparisons fold
  case on Windows. Results and other processed JSON files are never trigger inputs.
- Tests: `test/trigger-watcher.test.js`, `startup scan` cases cover pre-existing input, stale refusal, live max-age
  rereads, orphan-independent non-marker exclusion and `MAX_INFLIGHT` (8 of 12 start; releasing 3 admits 3). For
  scan/watch dedup, remove and recreate the name while dispatch is in flight: an overwrite can emit only `change`,
  which the watcher ignores.

### Session serialization

- `MAX_INFLIGHT` limits lowercased trigger stems, not session IDs. Case aliases share a slot and wait on the namespace
  lock; the separate session FIFO prevents interleaved command/Enter pairs.
- `sessionLocks` is a `Map<sessionId, Promise>` FIFO. `acquireSessionLock` lowercases IDs and waits for every queued
  ID resolving through `ctx.resolveSessionId` to the same target. Re-keyed old/new IDs share the queue; PTY
  replacement under the same ID does not reset it. Legacy processing acquires it after nonempty-ID validation, before
  target lookup, delivery waits or writes, and releases it in `finally` on every exit.
- The FIFO covers idle/composer waits, verification and result publication. Distinct targets progress independently
  within the stem cap; the pinned tab mutex additionally protects aliases. Same-session and cross-session tests assert
  actual write order, not lock internals.
- The legacy FIFO wait is outside `timeout_ms`; it has no independent timeout, and publication has no delivery-time
  bound. Do not promise a wall-clock bound of the first trigger's budget plus the next one's. Versioned actions bound
  their lock wait by the action deadline.
- **Interaction with the target guard.** `expectedCwd` refusal holds the session lock until its result handling ends,
  then the same `finally` releases it. Keep the single-command and chain-at-step-0 tests requiring a legitimate
  successor to produce its result.
- Liveness is checked at preflight and again after the single/step composer wait. Pinned writes also check binding,
  ownership and liveness at each text/Enter write. A prior probe cannot prove liveness after a long wait; write
  failures still need the guarded error path.
- `src/main/terminals/composer-state.js` models text and a cursor, not a scalar counter: backspace, Delete, Ctrl+W,
  Ctrl+K, Alt+Backspace, Ctrl+A/Ctrl+E, Home/End and arrows update that model. `pending` counts code points. Preserve
  the editing rules and blind spots documented in `docs/automation.md` ("Politeness").
- `reportLength` exempts three strict CSI forms from text and `lastInputAt`: SGR mouse `M`/`m` with
  `SGR_MOUSE_PARAMS_RE` (three numeric fields, each 1–10 digits); empty-parameter focus `I`/`O`; and DECXCPR `R` with
  `CPR_PARAMS_RE`. `noteUserInput` stamps the clock only when a chunk has counted input.
- Wrong field counts, nonnumeric parameters, wrong final bytes and truncated report chunks count as input: doubt
  resolves towards busy. A later complete report can be discarded without turning its buffered bytes into text. Keep
  both main-side focus recognition and the renderer's exact `ESC [ I` / `ESC [ O` filter.
- Accepted renderer chunks flow through `sendInput` → IPC `terminal-input` → `handleTerminalInput` → `writePty`
  unchanged while updating the composer. Not every report reaches that path: the renderer drops focus reports, and recognized
  query replies unless a live query was sent within `LIVE_QUERY_REPLY_WINDOW_MS`.
- Never exempt X10 `ESC [ M` plus three bytes without first wiring `terminal.onBinary`. The input subscription is
  `onData`; a typed Escape, `[M` and following characters must remain input. Do not let an imagined X10 partial
  swallow the next SGR report or leave real text falsely free. `xterm.js` sends DEFAULT/X10 through
  `triggerBinaryEvent`, not `onData`.
- DSR, DA1/DA2, DECRPM and window-ops (`t`) are not composer report exemptions; OSC replies also advance the quiet
  clock when delivered. `matchEscape` consumes but does not return CSI intermediate bytes such as DECRPM's `$`. Never
  exempt a final byte alone: collect the exact shape and extend the parser if that distinction is needed.
- UNVERIFIABLE (external CLI/terminal): the frequency and shapes of other replies depend on the CLI and terminal.
  Measure a no-human-input trace before widening exemptions; varying pointer position alone does not isolate
  machine-generated traffic.
- Bare `ESC [ A` / `ESC O A` history recall inserts one opaque placeholder; modified Up is ignored by the model. Arrow
  sequences generated by a wheel can therefore leave `pending` positive until Enter or Ctrl+U clears it. This wheel
  translation occurs in the alternate buffer with mouse tracking off.
- UNVERIFIABLE (external CLI): Shift+Up, Alt+Up and Ctrl+Up leaving the real composer empty is not a stable
  key-binding guarantee. A CLI assigning them editing/history behavior can make the model undercount input. The
  modeled spellings are `ESC [ 1;2 A`, `ESC [ 1;3 A` and `ESC [ 1;5 A` respectively.
- For input diagnosis use `SWITCHBOARD_ACTIVITY_TRACE` and `pty.input`: printable-only chunks expose length, while
  `cp` starts at the first control character and is capped at 10 code points. Classify reports from full chunks or
  length, never from a truncated `cp` lacking its final byte.
- **Found it — CPR.** `CPR_PARAMS_RE` requires `?`, two numeric fields of 1–4 digits and an optional third of 1–4
  digits: `CSI ? row ; col [; page] R`. Bare CPR-shaped sequences, including modified-F3-shaped `CSI 1;2 R` through
  `CSI 1;8 R`, must count as keystrokes. Bare CPR support must not swallow modified F3. `applyCsi` has no final-`R`
  action; recognized DECXCPR bypasses it.
- SGR's `CSI <` prefix and bounded fields are not a safety argument for exempting bare `R`: keyboard-shaped `R` lacks
  that report-only prefix. Keep the mandatory `?`; an unrecognized bare CPR causes a spurious wait rather than a
  false-free composer.
- `test/composer-state-quiet-window.test.js` loads the real composer but copies the free predicate with fake time; it
  does not execute `waitForComposerFree` end to end. Its `QUIET_MS` duplicates `DEFAULT_QUIET_MS`; keep them aligned.
  The real watcher politeness tests cover the production wait.
- `matchEscape` consumes OSC and recognized DCS as whole sequences; neither changes text/pending, but both advance
  `lastInputAt`. Unterminated strings are buffered under `MAX_PARTIAL`; oversized unknown input resolves towards busy.
  Bare `ESC P` without an introducer stays a keystroke (Alt+Shift+P), not a DCS reply.
- Tests: `test/composer-state.test.js` covers report-only/mixed/truncated/near-miss chunks, mandatory-`?` CPR,
  ordinary typing through a flood, X10-shaped typing, DCS buffering/cancellation and bare `ESC P`. Keep these negative
  cases as well as successful report recognition.
- **`submitted`.** Newly generated legacy/action results, typed refusals/status and conflict sidecars carry this
  field; typed/conflict results use `no`. Namespace adoption/replay preserves saved bytes and does not synthesize
  missing fields. Compare values by strict equality and use exported `SUBMITTED_RANK`: `no` = 0, `assumed` = 1,
  `activity` = 2, `confirmed` = 3.
- `no` means no submission claim, including text-only partial delivery; it does not prove zero bytes. `assumed` is a
  written command without observed reaction/effect; `activity` records generic busy without confirmation (possibly
  already mid-turn). `/compact` may remain `assumed` or `activity` at its deadline.
- `confirmed` is mode-specific: a new manual boundary for `/compact`; descriptor/transcript reaction in edge mode,
  including after a retry; otherwise first-attempt busy observation plus `preBusy === false`, `midBusy === false` and
  empty composer readback. Only the busy-level fallback forbids confirmation after retry.
- `weakestSubmitted(a, b)` compares `SUBMITTED_RANK` with `<=`, retaining `a` on ties. Use the shared rank/comparator,
  never duplicate the ordering; add any new value to the documented rank table and constant together.
- The chain's top-level `submitted` is its weakest recorded step, using the same classification as the step field. A
  compact contributes `confirmed` only with its effect evidence; inspect the specific step when the last prompt
  matters.

### Per-step `submitted` (2026-09-05)

- Written `steps[]` entries use `classifySubmitted(composerConfirmed, sawBusy)` both for their own value and the chain
  fold. Preserve the mixed-step regression: step 0 `confirmed`, step 1 `assumed`, top level `assumed`.
- A reached step refused by composer, readiness or the final pre-write deadline has `submitted:"no"`,
  `submit_retries:0`, its own `sent_at`/`waited_ms`, and no written-byte claim. `classifySubmitted` itself bottoms out
  at `assumed`; zero-byte refusals explicitly use `no`.
- The loop's initial global-deadline, missing-session, `isEntryAlive` and readiness `sessionExited` checks add no
  entry for that step.
  Do not invent per-step timestamps or waits there. Single-command refusals have no `steps[]`; their top-level
  `submitted:"no"` carries the refusal.

Named cases in `test/trigger-watcher.test.js`:

- `chain per-step submitted: a confirmed step and a non-confirmed step in the same chain each keep their own value`
- `chain per-step submitted: a step refused before writing (composer never free) is recorded as "no", not omitted`

### Why the top value used to be `activity`, and no longer is

- `pollForBusyObserved` is a level probe: pre-existing busy can satisfy its first tick without any reaction to the
  write. Keep `confirmed` only on the mode-specific proof above; neither a busy level alone nor removing the strongest
  value preserves the submission contract. Test: `test/trigger-watcher.test.js`, "a session already busy before our
  write never reports confirmed" (busy-level fallback).

Named cases in `test/trigger-watcher.test.js`:

- `submitted: a session already busy before our write never reports "confirmed"`

### What `confirmed` checks, and why composer-emptiness alone is not enough

- For ordinary commands, `submitWithVerify` reads the composer immediately after the initial text/Enter pair, before
  polling and regardless of activity. `/compact` branches to effect verification first; the recovery Enter has a
  pre-write composer wait, not another post-write readback.
- Trigger writes go directly through the pinned handle to the PTY and never feed `noteUserInput`; renderer IPC feeds
  the model. `composerEmptyAfterWrite` only rules out modeled human unsubmitted input. An empty model cannot prove the
  CLI consumed injected text; keep the `chain confirmed fold` tests for undisturbed versus inconclusive readback.
- In busy-level fallback, sample `preBusy` before writing, never afterwards, and require a separately observed
  post-Enter busy sample as well as empty readback. These gates withhold false confirmation; they cannot establish
  causality against an external actor.
- `submitToPty` writes text then a separate Enter after `SWITCHBOARD_SUBMIT_ENTER_DELAY_MS` /
  `DEFAULT_SUBMIT_ENTER_DELAY_MS`. `delayWithBusyPoll` samples throughout that gap at `MID_BUSY_POLL_INTERVAL_MS`,
  capping each timer by the remaining delay; any observed busy sets `midBusy`. Never replace it with a single
  start/end sample: a rise and fall wholly inside the gap still disqualifies fallback confirmation.
- The configured delay is the polling deadline, not a hard wall-clock maximum: timer scheduling can overshoot it.
  Polling changes observation during the delay rather than adding a second configured wait.
- The `midBusy` gate applies to ordinary singles and chains through the shared helper (in busy-level fallback). Its
  mid-window regression must override the suite's `SWITCHBOARD_SUBMIT_ENTER_DELAY_MS=1` with a realistic delay; the
  suite default cannot distinguish start from middle. Keep both chain and bare-command cases and the explicit
  busy-read precondition in "midBusy gate test precondition".
- **`waitForBusyFall`'s settle window.** `getBusyFallSettleMs()` reads `SWITCHBOARD_BUSY_FALL_SETTLE_MS` /
  `DEFAULT_BUSY_FALL_SETTLE_MS`. After an observed rise, busy must remain false continuously for that window; every
  reassertion resets `idleSince = null`. Preserve both the next-step busy-blip test and the repeated-oscillation test:
  an old idle timestamp must never release a step mid-activity.
- The step deadline is checked before settle success; insufficient remaining settle time yields `chain timeout` after
  a written chain step. Keep settle inside the existing deadline, never additive. The tight-margin regression pins
  this behavior; the settle budget remains configurable.
- `waitForBusyFall` follows non-final chain steps and the final note of versioned stop via
  `deliverSingle({waitForFinalTurn:true})`. Ordinary single commands do not call it. Readiness separately reuses the
  settle constant; keep that separate from the shared single/chain `midBusy` gate.
- Busy observations and `submit_retries` do not identify what caused the activity. They cannot establish that a
  particular busy reassertion was `/compact` tail activity.
- Never infer "not written" from a missing transcript prompt: text left unsubmitted in the composer and text never
  written can leave the same transcript. Use byte evidence separately from submission/effect evidence.
- UNVERIFIABLE (external PTY/CLI): a successful `handle.write` return does not prove that the CLI read or submitted
  those bytes. Preserve submission/effect verification even when both write calls returned normally.

Named cases in `test/trigger-watcher.test.js`:

- `chain "confirmed" fold: every step idle beforehand, observed, and read back clean -> the whole chain is "confirmed"`
- `chain "confirmed" fold: one step composer readback is inconclusive -> pulls a fully-observed chain down to "activity"`
- `submitted: busy observed between a step's text write and its own Enter must not confirm it (midBusy gate)`
- `submitted: busy observed between a step's text write and its own Enter must not confirm it, on a bare command (no chain)`
- `submitted: busy asserted mid-window (not at the text write itself) between text and Enter must still gate confirmed`
- `chain "confirmed" false positive: a busy blip right after step 0's turn must not be attributed to step 1`
- `waitForBusyFall settle window: busy that keeps reasserting must never let a step be written mid-activity`
- `waitForBusyFall settle window: a turn finishing with too little margin before its own deadline now times out (documented trade-off, not a bug)`

### `waitForBusyFall` waits for the rise too (2026-09-05)

- `waitForBusyFall` initializes `hasRisen` from `turnObserved`, then sets it on any busy sample (including the first).
  The chain supplies observed compaction as prior rise evidence, so it need not wait for another rise. The stop-note
  caller also supplies qualifying observed-turn evidence.
- Without prior/observed rise, false busy samples alone do not start settle. `getBusyRiseWaitMs()` reads
  `SWITCHBOARD_BUSY_RISE_WAIT_MS`, falling back to `getSubmitVerifyMs()` (`SWITCHBOARD_SUBMIT_VERIFY_MS` /
  `BUSY_OBSERVE_TIMEOUT_MS`). Read it at call time, independently configurable from verification.
- The ordinary silent path can spend two verification windows (initial attempt plus one Enter retry), a separately
  bounded recovery-composer wait, then one rise-wait allowance before busy-fall gives up. Text/Enter delay and later
  settle are additional components within applicable deadlines; this is not a single two-window total.
- For ordinary chains, no rise by the rise bound returns `source:"no_rise"`, not `timedOut`; a silent command need not
  fail solely for silence. With `requireCompleted:true` (stop note), no-rise never releases the wait: completed-turn
  evidence or the original deadline must decide.
- The deadline check precedes descriptor/transcript completion, rise-bound success and busy-flag settle. A missing
  session ends with `sessionExited`; timeout carries `waitingSeen` from the dialog probe.
- The extra rise wait can exhaust a tightly calibrated step budget and produce `chain timeout`. Never add rise/settle
  time beyond `deadlineMs` or describe their added latency as unable to change success into timeout.
- Tests: `test/trigger-watcher.test.js` covers delayed rise, bounded silent success, already-busy entry, continuous
  settle after rise, repeated reassertion and deadline-versus-settle priority. Preserve all cases; each protects a
  different exit from the wait.
- `no_rise` does not pay a busy-fall settle window. Descriptor idle at/after `enterAtMs`, held with an unchanged stamp
  for settle, or a qualifying closed quiet transcript can also finish the wait; see "Readiness before every step" and
  "Transcript fallback while the descriptor stays busy". A fresh descriptor idle can finish even with `_cliBusy` stuck
  true.

Named cases in `test/trigger-watcher.test.js`:

- `waitForBusyFall waits for the rise: a busy flag that lags a genuine multi-second turn must not be read as "already over"`
- `waitForBusyFall rise-wait bound: a command with no observable turn is not an error, just "never observed"`
- `waitForBusyFall regression: a session already busy when the call begins must still wait for the eventual fall`
- `waitForBusyFall settle window still applies once a rise is observed (unchanged by the rise-wait bound)`

### Readiness and edge proof from the CLI descriptor (issue #407)

Field case (2026-10-01): after a `/compact` chain step, the next step's text
landed in the composer but its Enter became a line break, while the log said
`Chain step 1 sent`. Two defects stacked. The level probe
(`pollForBusyObserved`) accepts any `_cliBusy = true` within the window, and
`_cliBusy` comes from OSC titles / OSC 9;4, so the spinner that ends a
compaction satisfied it and the recovery Enter was never armed. And nothing
waited for the CLI to be back at its prompt: #185 (settle), #190 (rise wait)
and the `midBusy` gate all read the same terminal-derived signal, which is
not the CLI's own account of its state (the 0.0.64 incident above: even a
lone retry `\r` seconds later was absorbed).

The CLI's own descriptor (`~/.claude/sessions/<pid>.json`, read by
`cli-session-state.js`, see `cli-session-state.md`) is the better source:
`status` is `idle` at the prompt, `waiting` when a dialog is open, `busy`
while working, and `statusUpdatedAt` is written on change. The watcher reaches
it through the optional `ctx.getCliStatus(sessionId)` (`trigger-context.js`,
wired to `cliSessionState.getStatus` in `main.js`; `undefined` for a remote
session, which has no local descriptor). No new watcher: it reuses the cache
`cli-session-state.js` already keeps.

- **Readiness.** (Extended to every step, see the next section.) A chain step that follows a `/compact` step first waits
  (`waitForCliIdleAfter`) for `status: "idle"` with a `statusUpdatedAt` later
  than the compact step's Enter. Bounded by the step's own deadline; on
  expiry the step is not written (see the next section). Its time is counted
  in the step's and the chain's `waited_ms`.
- **Proof of submission by edge.** When a descriptor with an integer
  `statusUpdatedAt` is available, a submission counts when the descriptor
  shows a `busy` or `waiting` write with a `statusUpdatedAt` at or after the
  moment of our Enter and the transcript holds the command's own entry
  stamped at or after the Enter, matched strictly as below
  (`cliReactionTiedToEnter`, `confirm_source` `descriptor`): a turn started
  on our prompt, or our prompt opened a dialog. A `busy` or `waiting` alone
  proves nothing when the transcript is readable (#1284, see "A turn the CLI
  starts on its own"); it still counts alone when the transcript reader
  returns nothing or no prompt list (no `ctx.getTranscriptTurn`, no file yet
  for a new session). An `idle`
  write at or after the Enter counts only when the transcript holds the
  command's own entry stamped at or after the Enter, matched as below but
  strictly (`promptMatches(…, { strict: true })`: a structured slash entry
  must also carry the command's arguments in `<command-args>`, so a later
  `/rename other` does not prove `/rename intended`; read without the
  own-entry latch, which keeps the looser match) (`confirm_source` `transcript`): that is how a
  turn too fast for a poll to see `busy` still confirms. An `idle` write alone
  proves nothing (#1261): a CLI still starting rewrites its descriptor as part
  of its own startup, and in the 2026-11-25 field case such a write, about a
  second after an Enter the CLI never acted on, was read as the reaction and
  the result said `submit_confirmed: true`, `turn_observed: true`. A spinner
  on the level probe, or a status that began earlier, proves nothing either.
  Otherwise the existing recovery applies (one bare `\r`, only into a free
  composer, same window), and the reaction is looked for again. Still
  nothing: `confirmed: false`, and `turn_observed: false`. The same rule
  applies to a chain step pending while the CLI stays busy
  (`waitForPendingConfirmation`).
- **The recovery Enter is never written while the descriptor reads `waiting`
  or `busy`** (`cliForbidsRecoveryEnter`, in edge and fallback modes, whenever
  the descriptor has a status, even without a usable timestamp): a bare Enter
  would answer the dialog with its default, or land in a running turn. The
  step reports `recoverySkipped` and `confirmed: false`.
- **A descriptor whose `statusUpdatedAt` is not an integer** is treated as no
  descriptor for readiness and proof (old behaviour), not as one that never
  matches.
- **Result and log.** `submitWithVerify` returns `confirmed`: `true` (edge
  seen), `false` (descriptor available, no edge even after the recovery Enter)
  or `null` (no descriptor: the level probe decides, as before). `true` logs
  `Chain step N submitted to ...` (single command: `Submitted command`);
  `false` logs the warning `Chain step N not confirmed submitted to ...`
  (`Command not confirmed submitted`) and never `sent`; `null` keeps `sent`.
  A confirmed step reads `submitted: "confirmed"`; an unconfirmed one reads
  `"assumed"`, so the chain fold drops to `assumed` too. The step carries
  `submit_confirmed` and the chain result lists `unconfirmed_steps` (indexes)
  when there are any. Both fields are absent without a descriptor.
- **What it does not cover.** A command that never makes the CLI busy (a
  local slash command that answers at once) and leaves no own entry in the
  transcript cannot show a busy edge: it takes the recovery `\r` (a no-op on
  an empty composer) and is reported unconfirmed. No transcript (a remote
  session, `projectsDir` absent) means an `idle` never confirms. The descriptor is written by the CLI process; the edge is as
  fresh as `cli-session-state.js`'s watch of that file.

Unverified against a real CLI: whether waiting for the descriptor's idle
actually makes the Enter after `/compact` submit. The deciding measurement
(isolated instance, real CLI) is `/compact` then text with
`SWITCHBOARD_SUBMIT_ENTER_DELAY_MS` 50 / 500 / 3000, with and without the
readiness wait. Until then the fix guarantees the failure is recovered once or
named, not that the first Enter always lands.

Tests: `test/trigger-descriptor-proof.test.js` (fake timers and a fake
descriptor for the helpers; the real watcher for the chain wiring).

### Readiness before every step, and the descriptor as busy-fall authority (issues #407, #360)

Second field case (2026-10-02): step 0 of a `compact-now.sh` chain, with no
`/compact` before it, landed in the composer and its Enter became a line
break, while four background subagents had just been spawned (three still
running). The #407 readiness wait only covered the step after a `/compact`;
nothing waited before step 0.

**The mechanism is NOT established.** The working hypothesis is that text
written while the CLI is mid-turn has its Enter absorbed as a newline, but #360
shows the opposite: a step written mid-turn was enqueued and submitted
normally. What is known is only that the step was typed while the descriptor
read `busy`. The rule below stops typing in that state; it does not prove that
state was the cause.

- **The wait runs before EVERY chain step**, step 0 included
  (`waitForCliIdleAfter`, after the composer-free and liveness checks, so the
  descriptor is read as close to the write as possible). Before a step that
  follows `/compact` the idle must also be newer than the compact's Enter
  (`enterAt` from `submitWithVerify`); before any other step any `idle` counts.
  The idle must hold for the busy-fall settle window
  (`SWITCHBOARD_BUSY_FALL_SETTLE_MS`, 300 ms) with an unchanged
  `statusUpdatedAt`, so a `busy` that follows an `idle` within the window is
  not mistaken for readiness.
- **The wait is bounded by the step's own deadline only** (the per-step
  `timeout_ms`, capped by the chain's). `SWITCHBOARD_CLI_READY_WAIT_MS` is gone.
  A parent session keeps its descriptor `busy` for as long as a delegated
  agent runs (`cli-session-state.md`), so a shorter bound would write into the
  very state this rule exists for.
- **Not idle at the deadline means not written, whatever the status**:
  `busy`, `waiting` (a dialog is open) and any status this code does not know
  (e.g. `shell`) are all not-idle and not-writable. The step fails: result
  `ok: false`, `error` `not sent` (step 0) or `chain timeout` (later steps),
  `submitted` the weakest of the chain so far, the step recorded with
  `submitted: "no"`, and a `reason` naming the cause (dialog open, turn still
  running, never idle). A dialog is reported when `waiting` was sampled
  anywhere in the final settle window, not only on the last sample.
- **A step typed but not confirmed, with the recovery Enter withheld** (the
  descriptor reads `busy` or `waiting` and showed no reaction to our Enter)
  stops the chain: `ok: false`, `error` `step not confirmed`, nothing more is
  typed into that composer. The step's text may be sitting there. The
  recovery Enter is also withheld when input of the user's own is pending in
  the composer (`waitForComposerFree`), which stops the chain the same way.
- **Unconfirmed steps never report ok.** A step whose recovery Enter WAS sent
  but still showed no turn (`submitted: "assumed"`, `submit_confirmed: false`,
  `turn_observed: false`) does not stop the chain, but the chain's final
  result is `ok: false`, `error` `step not confirmed`, a `reason` naming the
  steps, and `unconfirmed_steps` (indexes) kept. This is the same verdict as
  the withheld case, so a caller reading `ok` re-triggers either way (#980).
  A single-step trigger is not changed: it keeps `ok: true` with
  `submit_confirmed: false` unless it is a `/compact` without observed effect.
- **No usable descriptor at the FIRST read of the wait** (the wait owns this decision: there is no separate precheck, so a descriptor read once and lost at the next sample is "not idle", never the legacy path) (`getCliStatus` absent,
  `undefined`, or a `statusUpdatedAt` that is not an integer): no wait, today's
  behaviour (`available: false`). A descriptor lost AFTER it was read (the CLI
  rewriting its file, a failed pid probe, a momentary bad timestamp) is not the
  same: it may reappear, so the wait goes on, counted as not idle, until the
  deadline, then fails like any not-idle case. Nothing is typed on the strength
  of a descriptor that merely vanished.
- **Never ready past the deadline, never written past it.** A settle that
  completes at or after the deadline is a timeout, not readiness, and the
  deadline is checked again immediately before the write (a step timeout of 0
  or a settle of 0 included): the step fails with `not sent`/`chain timeout`
  and the reason "the step deadline passed before it could be written".
- **`waitForCliIdleAfter` return shape**: `{ ready, available, timedOut,
  sessionExited, waited_ms, lastStatus, waitingSeen }`. `lastStatus` is the
  status at the last sample; `waitingSeen` is true when `waiting` was sampled
  within the last settle window before the end.
- **Single triggers: see "Readiness before a single trigger" below.**
- **Busy-fall authority (#360).** `waitForBusyFall` receives the Enter's
  timestamp. A descriptor `idle` with `statusUpdatedAt >= enterAt`, held for the
  settle window, ends the wait even when `_cliBusy` is stuck true. An idle
  older than the Enter proves nothing (the Enter may have been absorbed) and
  leaves the `_cliBusy` logic in charge, as it does when no usable descriptor
  exists. For sessions with background agents the descriptor stays `busy`
  until the last agent ends; the transcript fallback below covers that case.

Tests: `test/trigger-every-step-readiness.test.js` (the real watcher with a
fake descriptor, plus the wait helpers under mocked timers).

### Transcript fallback while the descriptor stays busy (issue #360)

Measured: the descriptor keeps `status: "busy"` while background agents
(`run_in_background`) run, even when the prompt is free and the user can type,
and `shell` while background shell jobs run. A chain then waited out its
whole deadline after step 0 (issue comment of 2026-10-02: `steps_completed`
0, `waited_ms` 599959). Maintainer decision (2026-10-03): when the descriptor
says `busy` or `shell` but the transcript shows the turn is over, the prompt
is treated as free.

**Where it applies.** Chains only: the readiness wait before every step
(`waitForCliIdleAfter`, 7th argument `{ transcriptAfterMs }`) and the
busy-fall wait after a non-final step (`waitForBusyFall`). Single triggers do
not pass the option and are unchanged. An `idle` descriptor never reaches the
fallback: its own path decides, including an idle older than the `/compact`
anchor, and the transcript is not even read. `waiting` (a dialog) never
reaches it either.

**All of these must hold** (`transcriptShowsTurnOver`):

- The descriptor reads `busy` or `shell`.
- No dialog: `waiting` was not sampled within the settle window
  (`createDialogProbe`, the same detection as everywhere else).
- The last main-thread message entry of the transcript closes a turn and
  has a parseable `timestamp` (`transcript-turn.js`, `classifyTranscriptTail`).
  Closure evidence is an `assistant` entry with `stop_reason` `end_turn`
  or `stop_sequence`, followed by a main-thread `system` `turn_duration`
  entry; a record flagged `isApiErrorMessage: true`, without requiring
  `turn_duration`; a user interruption; a `user` entry whose string content is one `<local-command-stdout>`
  block, start to end (the output of `/compact`, `/clear`, `/model`, …); a
  `user` entry with `isCompactSummary: true` whose previous main-thread entry
  is a `compact_boundary` with `compactMetadata.trigger` `manual` (an
  automatic compaction happens inside a turn that goes on). Any other `user`
  entry (a prompt, a meta prompt
  such as a scheduled task or the `<local-command-caveat>`, a
  `<command-name>` entry, a `tool_result`) means a turn is in progress, and so
  does a `tool_use` stop. A slash command that expands into a prompt writes
  its `<command-name>` entry and then a model turn, so it is closed only by
  that turn's `end_turn`.
  A plain `stop_sequence` without a later `turn_duration` stays open, including
  the interval before a subsequent `tool_result` arrives. The API-error shortcut
  applies only to flagged records; a later `tool_result` reopens that turn too.
  This rule is shared with the sidebar head-turn classification (#625).
  Entries with `isSidechain` are skipped. Bookkeeping entries (`system`,
  `attachment`, `last-prompt`, `file-history-*`, …) are skipped. A
  `queue-operation` after the closed turn counts: any `dequeue`, or more
  `enqueue` than `remove`, means a queued prompt is about to run.
- The closed turn is stamped at or after the anchor: the Enter of the step
  just written (busy-fall), or the Enter of the previous step (readiness; no
  anchor before step 0). A turn that closed before our Enter says nothing
  about our step.
- The transcript file has not changed for `SWITCHBOARD_TRANSCRIPT_QUIET_MS`
  (default 3000 ms, `DEFAULT_TRANSCRIPT_QUIET_MS`). For ordinary assistant stops,
  `turn_duration` decides when a turn ends; the quiet window lets the
  entries written in the same burst (a queued prompt's `enqueue`/`dequeue`)
  land before the tail is trusted.

**Why `turn_duration`, measured.** An `end_turn` alone is not the end of a
turn. Measured on the 19 real transcripts of this machine (2026-10-03, read
only), over 4344 main-thread `end_turn` messages:

- 4120 (94.8 %) are followed by a `turn_duration` before the next message
  entry. The gap is p50 0.27 s, p90 2.9 s, p99 42.8 s, max 124 s; 404 gaps
  (9.8 %) are 3 s or more, so a quiet window alone would have read those
  turns as over while their Stop hook still ran.
- The 224 others are all continued, never ended: 173 by a meta `user` entry,
  24 by a `user` prompt, 17 by a `<task-notification>`, 5 by a synthetic
  `stop_sequence` message 9 to 76 s later, 2 by a local command, and 3 end
  the file (a session still running, or killed).
- Where both are present (3695 times), `stop_hook_summary` always comes
  before `turn_duration` (0 exceptions; `turn_duration` lands p50 16 ms, max
  5.5 s after it): `turn_duration` is written after the Stop hook. 39
  `end_turn` have a `stop_hook_summary` and no `turn_duration`; all 39 were
  continued, so `stop_hook_summary` alone does not close.
- `stop_sequence` is only the synthetic message (`model` `<synthetic>`, 39
  entries): 19 are followed by a `turn_duration`, 20 are not. It closes on the
  same condition as `end_turn`.
- No `turn_duration` follows a `<local-command-stdout>` entry (0 of 95) or a
  compaction summary (0 of 82), so those two keep the rule above, without
  `turn_duration`. All 82 compactions of the corpus are `manual`.

**What `/compact` leaves.** Measured on a real transcript (CLI of
2026-10-03, two compactions), in file order once compaction ends: a `system`
`compact_boundary`; the summary, a `user` entry with `isCompactSummary` and
`isVisibleInTranscriptOnly`, stamped about 0.8 s before the boundary; the
`<local-command-caveat>` (`isMeta`) and the `<command-name>/compact` entries,
both stamped at the command's Enter; the `<local-command-stdout>` entry,
stamped last; then `attachment` entries and bookkeeping. The stdout entry is
the last message entry, so a `compact-now.sh` chain's step after `/compact`
is released from the transcript while background agents hold the descriptor
busy. The summary alone (read before the stdout lands) also closes, and the
quiet window covers the gap. The test fixture copies this shape with
synthetic text.

**Proof of submission for ordinary commands.** `/compact` uses only the
boundary contract in [Compaction evidence](#compaction-evidence). The following
prompt/descriptor verification applies to other commands. In edge mode a busy
descriptor that does not change
status writes no new `statusUpdatedAt`, so our Enter would never count as
seen and the chain would stop on `step not confirmed`. For a chain step only
(`submitWithVerify(…, { transcriptReaction: true })`; single triggers do not
pass it), while the descriptor reads `busy` or `shell`, the step's own entry
stamped at or after the Enter also counts as the CLI's reaction
(`transcriptReactedSince`): a non-meta main-thread `user` entry with string
content, or an `enqueue` `queue-operation`, whose text equals the step's
command once trimmed (`promptMatches`). Two shapes are matched besides:

- a slash command: content made only of `<command-message>`,
  `<command-name>`, `<command-args>` and `<command-contents>` elements, whose
  `<command-name>` element, wherever it sits, equals the command's first word.
  Measured (2026-10-03, read only): of 116 main-thread entries holding a
  `<command-name>`, the 111 command entries are made only of those elements,
  99 with `<command-name>` first and 12 with `<command-message>` first (skills
  and custom commands); the 5 others are compaction summaries quoting them;
- a `!cmd` step: content that is one `<bash-input>` element whose text,
  trimmed, equals the command without its `!` (23 of 23 such entries are one
  whole element).

Attachments, `system` entries, meta entries and other texts (another agent's
notice) never confirm. The reader keeps the last 50 such entries of the tail
(`prompts`). Each step records `confirm_source` (`descriptor` or
`transcript`) when its submission was confirmed in edge mode.

**A chain step written while the CLI stays busy.** For `/compact`, historical
prompt timing explains why confirmation now bypasses this path; see
[Compaction evidence](#compaction-evidence). The CLI writes the
`<command-name>/compact` entry only when compaction ends, one to three
minutes after the Enter although it is stamped at the Enter, and a descriptor
held `busy` writes no new stamp. In 79 of 82 measured compactions a plain
`user` entry `/compact` was also written at the Enter, which the old 2 s verify
window confirmed; in the other 3 it saw nothing. Compact confirmation now
requires the boundary instead of these prompt/descriptor signals.
For ordinary commands, an unconfirmed chain step whose recovery Enter was withheld is not a failure
when the descriptor reads `busy` or `shell` and the session's transcript is
readable: it is pending (`waitForPendingConfirmation`), up to the step's own
deadline, and no Enter is written meanwhile. The step is confirmed when the
descriptor reacts after the Enter under the edge rule above (`busy` or
`waiting`, or `idle` with the step's own entry), or when
the step's own entry, stamped at or after the Enter, appears and the turn is
closed after that entry under the rules above, quiet window included
(`confirm_source` `transcript`). A turn closed before the step's own entry,
or another turn with no own entry, does not count. The dialog check is not
applied here: a `waiting` written after the Enter carries a new stamp, so the
descriptor branch, checked first, confirms the step on it.

Two limits, `error` `step not confirmed` and nothing more typed at either:

- No own entry within `SWITCHBOARD_PENDING_OWN_ENTRY_MS` of the Enter
  (default 30 s, `DEFAULT_PENDING_OWN_ENTRY_MS`): `reasonNoOwnEntry`. A
  prompt or slash command shows at once, as a `user` entry or an `enqueue`,
  so a swallowed Enter fails then instead of spending the chain's budget.
- Once an ordinary step's own entry appears, it waits until the step deadline
  for its turn to close: `REASON_UNCONFIRMED_BEFORE_DEADLINE`.

For ordinary commands, a dialog, a remote session or a missing transcript keep
the immediate `step not confirmed`. Once confirmed, a non-final step uses the
existing busy-fall gate. Compacts use the separate evidence and readiness
contract below; their boundary poll runs to the step deadline even without a
descriptor or readable transcript. The historical boundary delays were 0.5 s
to 332 s (median 129 s), so a long compaction may need `timeout_ms: 600000`.

**The result records the signal.** Each chain step carries `ready_source`
(`descriptor` or `transcript`: what released the readiness wait before it;
absent when no descriptor was available) and, for a non-final step,
`idle_source` (`descriptor`, `transcript`, `busy_flag` for the `_cliBusy`
level probe, `no_rise` when no turn was ever observed). A step ended from the
transcript also logs one info line.

**Reading the transcript.** `trigger-context.js` builds
`ctx.getTranscriptTurn(sessionId)` when `main.js` passes `projectsDir`
(`PROJECTS_DIR`): `<projectsDir>/<session.projectFolder>/<realSessionId or
key>.jsonl`, local sessions only (a remote session returns `null`). The reader
stats the file and refreshes its filtered tail when its mtime, size or identity
(device and inode, compared as BigInt; see Compaction evidence) changes. A completed unchanged tail costs only a `stat`. Compaction evidence additionally
uses the bounded cursor described below. The cache holds one entry per path, so
two chains on two sessions do not re-read each other's files. A chain
evicts its session's entry when it ends, whatever the outcome
(`ctx.forgetTranscriptTurn`, which remembers the path read for the session,
so it works after the session left `activeSessions`). A missing file, a read error, or a tail
with no message entry is never "closed".

### Transcript tail reads

`transcript-tail.js` scans backward in 256 KiB blocks, skipping lines whose
prefix identifies a top-level `api-request`, `api-request-shape` or `api-request-blob` before JSON
parsing. The retained tail covers 256 KiB of other records, so API payloads cannot displace a user
prompt or the closing assistant and its `turn_duration`. Both
`transcriptOwnEntryAt` and `transcriptReactedSince` use this filtered prompt list.
Each chain step also latches its own observed prompt timestamp through submit
verification and pending confirmation while the transcript path, device and
inode stay the same. Losing the prompt from a later filtered tail does not
restart the own-entry timeout; replacing the transcript discards that proof.

An ordinary call reads at most 1 MiB. If a line extends beyond that budget,
the next call resumes from its saved byte offset, including when the file grows.
Strict growth on the same device/inode with a nondecreasing mtime checks the
first, old middle and previous last 64 bytes, then preserves the backward scan
and consumes appended records forward. Edits outside those samples can still
escape detection; a changed sample or decreasing mtime restarts the scan.
Until scanning catches up, classification uses the latest physical tail.
Pending fragments retain at most 4 MiB; beyond that only a prefix sample and
offset remain. At the line boundary, an API prefix discards the record; another
prefix counts as unknown and consumes the logical tail budget. The first 256
bytes are retained on both backward and appended scans. Heads starting with
`type` identify assistant records or user records with a visible `tool_result`
type or `tool_use_id`. Real Claude heads starting with `parentUuid` identify
assistant output through `message.model` (the outer `type` can follow the whole
message), or user tool results through the same visible tool markers. The
synthetic fixtures place `message.model` at byte 84 and `tool_use_id` at byte
174; both fit within 256 bytes, while 128 misses the tool marker. Explicit
non-output types before `message`, including `system` and `attachment`, remain
spaces. Recognized output gets a synthetic assistant output with a SHA-256
fingerprint of the record's byte offset and length, padded to the logical tail
budget. Other dropped records
keep a spaces-only placeholder and do not advance written activity. Completed
dropped outputs advance the task-records worker's written-activity signal;
unchanged reads and backward rescans retain the same fingerprint. The placeholder
has no timestamp, so it supplies no turn or prompt evidence. Non-API records
within that bound remain whole for the written-output fingerprint.
Classification still receives only the final 256 KiB of filtered bytes, so an
oversized non-API user record keeps its existing unknown-head behavior.
An unchanged completed
snapshot reads no bytes. Truncation, replacement, changed boundary samples or
same-size mtime changes restart the scan; `forgetTranscriptTurn` also clears it.
Each filtered-tail reader retains at most 128 paths, evicting the least recently
used path. Growth does not throw away progress, but scanning remains subject to
the chain's overall deadline.

The live SDK entrypoint reader uses a fresh filtered-tail reader with a 4 MiB
one-shot budget and retains no scan cache, preserving its head sample and
full-scan mode. An unfinished scan with no terminal
proof returns `null` rather than declaring the session SDK-only. Fixtures for
#730 measured both previously unmeasured cases: a closing assistant before a
300,000-byte API line lost `closedAt`, and a terminal user in a transcript over
2 MiB was misclassified `sdk-cli`. Both now retain their evidence. The 50 MiB
fixture verifies the per-call byte ceiling and zero-byte completed cache hits.

**Known limits.**

- An `end_turn` with no `turn_duration` never reads closed: in the corpus,
  3 of 4344 ended the file that way; a chain there waits for the descriptor.
- An interrupted turn ends on a `user` entry and never reads closed.
- A step whose text is pasted and stored differently by the CLI (a
  `[Pasted text]` placeholder, for example) is not matched: its Enter is
  confirmed by the descriptor or not at all. Not measured.
- `popAll` queue operations (26 in the corpus) are not counted.
- The anchors compare the CLI's transcript timestamps with this process's
  clock; both are the same machine's clock.

Tests: `test/trigger-transcript-fallback.test.js` (the classification on
JSONL text, the reader on real files, the wait helpers under mocked timers,
and the chain through the real watcher and the real trigger context over a
real transcript file).

### A blocked session tells its driver (issue #379)

Every wait that can end a trigger on its deadline reports a dialog, not only
the chain's readiness wait. `createDialogProbe(ctx, sessionId, windowMs)` is
the one mechanism: `sample(now)` reads the descriptor through `readCliStatus`
and remembers when `waiting` last read, `seen(now)` is true when that was
within `windowMs` (the busy-fall settle window, as in `waitForCliIdleAfter`).

- `waitForIdle` (single trigger wait, chain initial wait) and `waitForBusyFall`
  (chain, after a step was written) return `waitingSeen` on a timeout.
  `waitForIdle` reads the descriptor only while the session still reads busy,
  so a session that is already idle costs no descriptor read (a test counts
  the reads of the readiness wait).
- Before a write, `reason` is `REASON_DIALOG_OPEN` ("nothing was written into
  it"). After a write, `REASON_DIALOG_OPEN_AFTER_WRITE` says the step had been
  written; `error` stays `chain timeout`. Without a dialog the reasons are
  unchanged, and none is added to the busy-fall timeout.
- What is written into the PTY, and when, is unchanged. The submit-verify
  timeout (`submitWithVerify`) is not covered: it still reports a bare
  `chain timeout`.

Tests: `test/trigger-blocked-session.test.js`.

### Readiness before a single trigger (issue #379)

The two `wait` values keep their documented meaning; only the dialog is new
for `none`.

- **`wait: "idle"`**: the same `waitForCliIdleAfter` as a chain step (afterMs
  `-Infinity`, the trigger's own deadline `timeout_ms`), after `waitForIdle`,
  `waitForComposerFree` and the liveness re-check, right before
  `submitWithVerify`. No parallel mechanism: the not-ready results map to the
  chain reasons (`REASON_DIALOG_OPEN`, `REASON_CLI_BUSY`, `REASON_CLI_NOT_IDLE`)
  plus `REASON_IDLE_UNSETTLED` when the last read was `idle` but it never held
  long enough to settle (a fresh idle at the deadline, or one that kept
  restarting), never "never reported idle" for an idle descriptor. `error` is
  `not sent`, `submitted` `no`. A session whose descriptor is held `busy` by
  background agents (#360, a CLI limit) fails at the deadline; `none` is the
  value for it.
- **Settle.** `waitForCliIdleAfter(…, trustIdleStamp)` is off by default, so
  chains behave exactly as before: a stale idle read after a step whose Enter
  drew no reaction must still pay the settle (the #407 family). The single path
  passes `true`: an `idle` first read counts from its `statusUpdatedAt`, so one
  older than the settle window is ready on that read (no flat +300 ms on every
  trigger; a later new stamp still counts from when it was seen). The single path caps the settle at the time left to the
  deadline, so a `timeout_ms` under the settle on an idle session writes.
  Poll granularity is 100 ms, so a fresh idle with a very short deadline can
  still end `REASON_IDLE_UNSETTLED`.
- **`wait: "none"`** writes now, the CLI queues a prompt written while busy.
  `waitForNoDialog(sessionId, ctx, deadline)` holds only while the descriptor
  reads `waiting` (a descriptor lost after it read `waiting` keeps the hold),
  with no settle once it stops, and fails `not sent` + `REASON_DIALOG_OPEN` at
  the deadline. `busy`, `idle` or no descriptor write at once. This closes the
  hole `waitForIdle` leaves: it samples the descriptor only while `_cliBusy` is
  true, so a dialog shown while `_cliBusy` reads false was written into.
- **Deadline.** Both paths refuse to write once `Date.now() >= commandDeadline`
  (`REASON_DEADLINE_BEFORE_WRITE`), descriptor or not, as chains do.

Typed input (`sendInput`, IPC `terminal-input`) is deliberately NOT held back.
The channel is fire-and-forget (`ipcMain.on`, no reply to carry an error), is
fed only by the renderer, and carries keystrokes, pastes, drops and the
context-menu paste on the same call with no marker telling a person from a
driver. A driver acting through the renderer (devtools, CDP) is the same call.
Holding it on `waiting` would also block the keystrokes that answer the
dialog. The only programmatic path that can be told apart is the trigger
watcher, which is held above. `handleTerminalInput` has no descriptor access
either (the descriptor is read through the trigger context).

Tests: `test/trigger-single-readiness.test.js`.

### Readiness of a freshly started CLI (issue #1261)

Field case (2026-11-25, CLI 2.1.332): an `open` trigger resumed a session and
wrote its prompt 1.4 s after the CLI process started. The text appeared in
the composer, the Enter did nothing, and the result said `submitted:
"confirmed"`. The descriptor's first `idle`, written at boot, had held for the
settle window while the CLI was still starting.

**What the CLI does with keys typed during its startup** (read from the
bundle of CLI 2.1.302, `claude.exe`; the 2.1.332 of the incident was not
read). Before the REPL takes stdin, the CLI runs an early-input capture
(`startCapturingEarlyInput`): it puts stdin in raw mode and buffers what is
typed, and it turns a carriage return into a newline in that buffer
(`if(o===13){n.buffer+="\n"…}`). The REPL's prompt seeds its value from that
buffer, trimmed (`consumeEarlyInput`). An Enter typed during the capture is
therefore never a submission: the text lands in the composer, unsubmitted,
exactly as observed. The capture ends when Ink enables raw mode for the first
time: `setRawMode(true)` with `rawModeEnabledCount === 0` calls
`stopCapturingEarlyInput`, attaches Ink's own `readable` listener and, in the
same step, writes `CSI ?2004h` (bracketed paste), `CSI ?2031h` (theme
reports) and `CSI ?1004h` (focus events) to the terminal. The last raw-mode
release writes the matching `l` sequences.

**Why not the descriptor or the other candidates.** The descriptor's status
is written from an effect of the REPL component (`vWe({status, waitingFor})`,
re-run whenever its dependencies change), so its first `idle` is a fact about
the REPL having rendered, not about stdin. In the field case it read `idle`,
fresh and settled, while keys still went to the capture; that a later rewrite
of the same `idle` confirmed the lost Enter is inferred from the timeline.
No startup phase is guaranteed to write a non-idle status first. The
transcript gets nothing from a startup (a new session has no file yet). The
MCP `initialized` notification only exists when IDE emulation is on. The
alternate screen comes earlier than the input attach (07:42:28.086 against an
Enter still lost at 28.797) and is absent outside fullscreen mode.

**The rule.** `main.js` (`wireSessionPty`) feeds every PTY output chunk to
`noteInputAttach` (`src/main/terminals/input-attach.js`): every
`CSI ?2004h` / `CSI ?2004l` of the chunk is applied in order, an `l` clearing
`attachedAt` and an `h` after a clear stamping a new attach interval now (a
reassert while attached keeps the first stamp, so a detach and re-attach in
one chunk still restarts the settle; a 7-byte carry covers a sequence split
across chunks). The state is created fresh for each PTY. The trigger context
exposes it as `getInputAttachedAt(sessionId)`: `undefined` when the PTY is not
tracked (fixtures, a ctx without the function), `null` while not attached.
On the startup path only (`waitForCliIdleAfter(…, { startup: true })`, used by
`open` and `create` with a prompt), readiness then needs, besides the fresh
settled `idle`, an `attachedAt` at or after `launchStartedAt`; the settle is
measured from the later of the idle and the attach, so the CLI has had the
settle window with its input live before the text is written. The shell that
launches the CLI (`bash -l -i -c`, PowerShell `-NoLogo -Command`, `cmd /c`)
reads no command line of its own, so a `?2004h` from it is not expected (not
measured); a later raw-mode release
clears the state anyway.

**Bound and fallback.** The attach is awaited for
`SWITCHBOARD_STARTUP_INPUT_WAIT_MS` (default 15000 ms,
`DEFAULT_STARTUP_INPUT_WAIT_MS`) from the start of the readiness wait, never
past the trigger deadline. Not seen by then: the previous rule decides (fresh
settled idle), the readiness result carries `input: "unobserved"` and the
watcher logs a warning; the edge proof above and the recovery Enter then
cover a lost Enter. The trigger deadline reached first, with the descriptor
idle and the input not attached: not written, `reason` "the CLI had not
finished starting (its input was not attached yet) at the deadline; nothing
was written". An untracked PTY keeps the previous rule without waiting.

**Not covered.** The attach proves the early capture ended, not that the
prompt component is mounted: a key Ink receives before the prompt listens is
lost (text included), which the edge proof reports as unconfirmed. A remote
session's PTY is tmux's output, which was not measured to carry the CLI's
`?2004h`; it falls back after the bound. A CLI version that stops writing
bracketed paste on input attach falls back the same way. Not measured on a
real CLI: how long after the descriptor's first idle the attach comes.

Tests: `test/trigger-startup-v1.test.js` (readiness, fallback, deadline,
edge proof on the startup path), `test/trigger-lifecycle-v1.test.js` (`open`
resume and new through the real watcher, actions and context),
`test/input-attach.test.js` (the output scan and the context accessor).

### A turn the CLI starts on its own (issue #1284)

Field case (2026-11-26, 0.1.0-beta.2, reported by jbr-sekoia): of about thirty
morning `open` triggers, four reported `submitted: "confirmed"`,
`submit_confirmed: true` and `turn_observed: true` while their prompt stayed
in the input box, its Enter shown as a newline. In each, the first user entry
after the Enter was not the prompt: a `<task-notification>` (a background
task of the previous run, or `__orphan_summary__` after the resume) or a
message from another session. In the transcript of the detailed case, a
`queue-operation` `enqueue` of the notification came 0.9 s before our Enter,
its `dequeue` 0.2 s after, then the notification's `user` entry. The CLI went
`busy` for that turn, and the edge proof read that `busy` as our reaction.
Why the CLI turned our Enter into a newline rather than queueing the prompt
is not established.

**How the transcript encodes it** (measured on the local transcripts of
2026-11, 12 files): every prompt, including one typed at an idle CLI, is
written as an `enqueue` carrying its text in `content`, then a `dequeue`
(about 80 ms later when idle), then the `user` entry. Each `enqueue` is
consumed by exactly one `dequeue`, `remove` or `popAll` (11775 against
8249 + 3519 + 4). Task notifications go through the same queue and their
`user` entry starts with `<task-notification>`; a message from another
session is a `user` entry with `isMeta`, which `collectPrompts` skips. A
slash command's `user` entry is the structured `<command-name>` form. So
`turn.prompts` lists a queued notification too, and only a strict text match
tells our prompt from it.

**Proof.** `busy` and `waiting` now need the command's own entry, as `idle`
already did (#1261): a `user` entry or an `enqueue` whose text matches the
command under `promptMatches(…, { strict: true })`, stamped at or after the
Enter. Without it the probe keeps polling within the verify window; still
nothing, `confirmed: false`, `turn_observed: false`, and the recovery rules
are unchanged: no recovery Enter while the descriptor reads `busy` or
`waiting`, at most one otherwise. A chain step pending while the CLI stays
busy goes through the same function in `waitForPendingConfirmation`.

**Readiness.** `classifyTranscriptTail` returns `queueActivity`, true in
two cases. (1) An `enqueue` not yet consumed: the queue is balanced over the
whole tail, each `dequeue`, `remove` or `popAll` consuming one item, never
below zero (a consumption whose `enqueue` lies before the tail is ignored).
A turn's close never consumes anything: a notification queued while the
previous turn ran and still pending when it closes keeps the hold (review r1
of #1285). (2) A `dequeue` after the last entry that closes a turn: a queued
item started a turn that has not closed (`endsTurn`, with an `end_turn`
closing even without a `turn_duration` after it: requiring one held 279 of
the 6916 prompts the measured files show typed at an idle CLI, an `enqueue`
followed by its `dequeue` within 300 ms; without it, 63, counting only from
the last close). Notification and
automatic-summary `user` entries do not close, as in the closed rule. The
tail is bounded (256 KiB, `transcript-tail`): an `enqueue` older than the
tail is invisible and does not hold; the descriptor alone decides then. `waitForCliIdleAfter` treats a descriptor `idle` as not ready while
`queueActivity` holds and the transcript was written less than
`SWITCHBOARD_TRANSCRIPT_QUIET_MS` (default 3000 ms) ago, and restarts the
settle when it stops holding. The quiet window is the bound for what the
balance cannot settle: an `enqueue` left by a process that died (seen in the
measured files, never consumed after the resume), or a dequeued notification
that produced no reply. Balanced over whole files, 1309 of the 6926 idle
prompts measured see such a leftover count; the hold then costs at most the
quiet window after the last transcript write, and nothing once the
transcript is quiet. A turn that keeps writing keeps the hold; a turn the
descriptor reads as `busy` is held by the descriptor anyway. It applies to
every `wait: "idle"` readiness: single triggers, `open`/`create` prompts
(startup path) and chain steps; `wait: "none"` does not wait for it. The read
is the cached tail reader (`createTranscriptTurnReader`, a stat per poll, a
re-read only when the file changed), never the whole file.

**Bound and result.** The hold never extends the trigger or step deadline.
Still held at the deadline: nothing written, `readiness.ownTurnHeld`, and
`reason` "the transcript showed a queued item or a turn the CLI started on
its own still running at the deadline; nothing was written" (after the
dialog, busy and starting reasons, which take precedence).

**Not covered.** An Enter that reaches the CLI between our readiness and its
own `dequeue` with no `enqueue` in the transcript yet is still lost, and is
now reported unconfirmed rather than confirmed. A prompt whose own entry the
CLI writes later than the verify window after its `busy` is reported
unconfirmed. A slash command that opens a dialog without writing a
transcript entry first now reports unconfirmed (no recovery Enter, the
descriptor reads `waiting`). Not measured against a real CLI: the order in
which the descriptor and the transcript are written for one prompt.

Tests: `test/trigger-own-turn-proof-1284.test.js` (proof for `busy` and
`waiting`, own `user` entry and own `enqueue`, strict slash match;
readiness for a single trigger, `open`, the quiet bound and the deadline
reason; the classifier; a chain step through the real watcher).

### The written byte sequence and the composer's input (issue #980)

Field signature (2026-10-29 onwards, workstation, 100 % CPU): the resume step
after `/compact` written, recovery Enter sent, `submitted: "assumed"`,
`turn_observed: false`, the text left in the composer with a line break.

**Mechanism, read from the bundle of CLI 2.1.302 (`claude.exe`, read only, never
run).** The input tokenizer (`oe` behind `J0e`, created with `x10Mouse: true`)
splits a control character below 32 out of a run of text as its own token
only when the buffer it is fed is shorter than 64 characters
(`r&&c<32&&(a.length<64||c===BS)`). In a longer read, `text\r` stays one text
token; the key parser gives it `name: ""` and `sequence: "text\r"`, and the
text input's default branch inserts it (`w.insert(k)`), carriage return
included. Only a lone `\r` gets `name: "return"`, which submits (`nr(c)`).
An escape sequence always ends a text run, so in `ESC[200~ text ESC[201~ \r`
the CR after the paste end is a token of its own: the paste is dispatched
(`dispatchPasteEvent`), React work is flushed between the two events of the
batch (`Ot.flushSyncWork()`), then the `return` key submits. Short commands
(`/compact`) never reached 64 characters, which is why only the long resume
step failed.

**Transport, measured on this machine (2026-11-26)** with a node child under
node-pty ConPTY, bundled `conpty.dll` and inbox alike, the child blocking its
event loop for 1.5 s before reading: our two writes (70 characters, 50 ms,
`\r`) arrived as one 71-character read; with no block they arrived as two.
The bracketed-paste markers passed through ConPTY unchanged, and under the
same block arrived as one read ending `ESC[201~\r`. Combined with the
tokenizer rule this reproduces the field symptom without the CLI; the CLI
itself was not run.

**The rule.** `submitToPty` writes the text as `ESC[200~ text ESC[201~` when
the PTY's tracked input attach (`getInputAttachedAt`, see "Readiness of a
freshly started CLI") is a number, that is when the CLI has bracketed paste
on and would read the markers. The Enter stays a separate bare `\r`, 50 ms
later; the recovery Enter stays a bare `\r`. Plain text as before when the
attach is not tracked (`undefined`: fixtures, remote) or not attached
(`null`), and for a command whose first non-blank character is `/`: the CLI
submits a slash command through its completion menu, which a paste may not
open (not measured). Leading blanks do not make it prose: at submit the CLI
tests `h.trim().startsWith("/")` and `trimStart().startsWith("/")` (bundle),
and the watcher trims too (`isCompactCommand`).
Commands never contain ESC (refused at parse), so a marker cannot end the
paste early.

**What the paste changes in the composer.** A paste longer than 800
characters (`VY`) or of more than two lines is shown as `[Pasted text #N …]`.
Submission expands it, and the transcript records the expanded text: of 92
placeholder prompts in `~/.claude/history.jsonl`, none left a placeholder in a
transcript, and the one checked has a 1429-character `user` entry against a
26-character display. The strict own-entry match (#1284) therefore still
sees the text. Not checked: the text of the `queue-operation` `enqueue` for a
paste queued while busy.

**Readiness before every chain step.** Compaction does not release raw mode:
in the bundle, `handleSetRawMode(false)` reaches zero only on unmount, exit,
suspend or a terminal handoff (external editor, `!` shell), so no
`?2004l`/`?2004h` pair marks the end of a compaction, and requiring an attach
newer than the compact's Enter would always wait out the bound. Chain steps
(every step, not only the one after `/compact`) instead require the input to
be attached now: `waitForCliIdleAfter(…, { input: true })` runs the same probe
as the startup path with no lower bound on the stamp. Not attached: wait,
bounded by `SWITCHBOARD_STARTUP_INPUT_WAIT_MS` from the start of the wait and
by the step deadline. Past the bound the descriptor rule decides
(`input: "unobserved"`, warning logged, text written plain since nothing is
attached). At the deadline first: not written, `reason` "the CLI input was not
attached (bracketed paste off) at the deadline; nothing was written". An
untracked PTY does not wait. The hold applies to every exit of the wait, not
only the idle-descriptor one (review r1 of #1291): a descriptor absent at the
first read no longer releases the legacy write while a tracked input is
detached, and the transcript fallback (descriptor `busy` or `shell` with a
closed turn) does not count as ready either. At the deadline the input
reason takes precedence over `busy`, since it is what holds the write.

**Not covered.** A recovery Enter written while the CLI still has not read the
first one lands in the same read as `\r\r`, one text token: two line breaks,
no submit, as before. The early-input capture before the first attach turns
any CR into a newline (#1261); the startup readiness still guards it. Not
measured against a real CLI: the paste path end to end, and the slash
command exclusion.

Tests: `test/trigger-chain-input-attach-980.test.js` (the byte sequence with
and without tracking, the slash exclusion, a detached input after `/compact`,
the deadline reason, the bound fallback).

### Why `composerEmptyAfterWrite` cannot be made to prove submission, even by feeding it our own writes

A proposal, considered and rejected 2026-09-04: since `submitToPty` writes
straight to the PTY, invisible to `src/main/terminals/composer-state.js`'s model (see above),
route the module's own writes through `noteUserInput` too, the way
`handleTerminalInput` does for the renderer's keystrokes — then, the
reasoning goes, `composerEmptyAfterWrite` would finally mean something: empty
after our own Enter proves the CLI consumed it.

It would not. `noteUserInput` treats **any** `\r` or `\n` byte as an
unconditional `clearAll` (`src/main/terminals/composer-state.js`, the `c === '\r' || c === '\n'`
branch) — proven by execution, not read off the source: `node -e` against
`createComposerState`/`noteUserInput` directly, and the pre-existing test
`test/composer-state.test.js:26` ("Enter clears the counter"), both show
`pending` drop to 0 on `\r` alone, with no signal anywhere in the model for
whether a real terminal application actually acted on it. The model has no
feedback channel from the PTY's output back into itself; it encodes an
assumption about what pressing Enter in a composer normally does, not an
observation of what this specific CLI, this specific time, actually did.
Feeding `submitToPty`'s own `command + '\r'` into it would make
`composerEmptyAfterWrite` read `true` after **every** write, unconditionally
and by construction — exactly as vacuous a signal as it is today, just
vacuous for a different reason (today: our writes are invisible to the model;
under the proposal: the model would see them, but its own `\r` handling
already assumes success regardless of outcome).

It would also reintroduce a fixed defect from the other end. `noteUserInput`
stamps `lastInputAt`, and `waitForComposerFree` requires `pending === 0 AND
(now - lastInputAt) >= quietMs` (3000ms default, `DEFAULT_QUIET_MS` in `trigger-watcher.js`) —
so routing our own writes through the same clock would make every trigger
self-block the *next* trigger on that session for a full `quietMs` after
itself, the identical "a non-human signal holds the quiet clock open" shape
already fixed twice for terminal reports (mouse: PR #160; cursor-position:
PR #170). **Conclusion: not pursued.** `composerEmptyAfterWrite` stays a
human-unsubmitted-input check, useful for what `waitForComposerFree`
actually needs (never write over a person's half-typed sentence), and not
repurposed into a self-submission proof it structurally cannot provide. This
is a written limit, not a gap awaiting a fix.

### An unmeasured hypothesis: does a failed step poison the next chain's own wait?

Raised 2026-09-04, explicitly as unmeasured: the transport never writes into a
composer holding unsubmitted input (politeness), but that check is the same
blind `composerEmptyAfterWrite`/`waitForComposerFree` model above — blind to
the module's OWN prior writes. If an earlier chain's last step left text
sitting unsubmitted in the real composer (as the 35-minute observation above
shows happens), a later chain's step 0 write lands on top of that residue,
producing something Claude Code may not parse as the intended slash command --
processed as an ordinary message instead, which can genuinely run long. Under
this hypothesis, the multi-second-to-two-minute waits recorded on step 0
across the five incidents (32s, 44s, 66s, 102s, 120s) would not be measuring
`/compact`'s own duration at all, but an artifact of a *previous*, unwitnessed
failure. **The result schema cannot currently tell these two apart**: both
produce `{command:"/compact", submit_retries:0, waited_ms:N}` for a large `N`,
whether `N` is genuine compaction time or the CLI answering a
residue-contaminated prompt. Distinguishing them needs the target's own
transcript (`compact_boundary` / `isCompactSummary`, see "Why no discriminator"
below) — a caller's job today, as already documented, not something
`trigger-watcher.js` observes. No fix attempted here: the previous section
already establishes that making the module's own writes visible to the
composer model is not clean. Flagged as an open question for whoever picks
this up next, not resolved.

Neither of the two 2026-09-04 gates closes the other's gap — each is proven by
a test that goes red when the *other* fix is reverted but its own is intact.
Neither closes the general causality gap below: an external actor's busy,
landing anywhere in the verify window, still reads identically to our own.

A retry is never eligible for `confirmed` either: needing one already means
the first Enter did not visibly register, so the strongest claim left is
whatever the retry's own busy observation supports (`activity` or `assumed`).

### What `confirmed` still does not claim

The following transport-only limits apply to commands other than `/compact`.
For `/compact`, `confirmed` additionally requires the effect described in
"Compaction evidence" below. A generic busy level or descriptor update can
never confirm compaction.

**It does not claim the turn it observed is the one our write started.**
Stated exactly, `confirmed` means: the session was idle the instant before we
wrote, a turn was observed within the verify window after that write, and it
was the first attempt. That is all three checks — no more. `pollForBusyObserved`
is a level probe over the whole window (`SWITCHBOARD_SUBMIT_VERIFY_MS`,
2 s default), not an edge wired to our own write: any `busy` transition
inside that window satisfies it, whatever caused it. Reproduced directly — a
session at rest, a write that never touches `busy`, and an unrelated timer
flipping `busy` at t=120 ms independently of that write — still reads
`confirmed`. Calling the not-already-busy gate above "the exact shape of the
field incident" describes what it closes for the *same-session* case
(serialization above closes the rest of that case at the source, since a
second same-session trigger can no longer even attempt a write while one is
in flight) — it does not mean the causality gap itself is closed. An actor
outside this transport's own admission queue — a human at the keyboard, a
process this watcher does not serialize against — produces the identical
`confirmed` for a turn our write did not start, and no PTY byte stream can
tell the difference. Narrowed, not eliminated.

Composer-emptiness plus a not-already-busy write plus an observed turn is the
strongest signal this module can produce without reading the CLI's own effect
— it is **not** proof that the CLI ran the text as a *command* rather than an
ordinary message beginning with the same characters (see "Compaction evidence"
below for `/compact`). A caller that must not act twice on the same
intent still has to read the effect itself; `confirmed` only says the
transport-level handoff went through cleanly.

### Compaction evidence

Issue #488 changes `/compact` from transport verification to effect verification.
`submitWithVerify` snapshots the transcript's manual boundaries before the text
write, sends text and a discrete Enter, then polls for a new main-thread
`system` / `compact_boundary` record with `compactMetadata.trigger: "manual"`.
Its timestamp must be at or after that Enter and its `(uuid, timestamp)` pair
must be absent from the snapshot. Old boundaries, automatic compaction and
sidechain records are excluded. The pre-write snapshot also creates a cursor
at EOF, tied to the transcript path, device and inode. Device and inode are
read as BigInt from both `statSync` and `fstatSync`: NTFS identifiers can
exceed the exact integer range of a JavaScript Number, and a real
rename-and-replace can give two distinct inodes that round to the same Number.
Sizes stay numeric for buffer offsets and timestamps stay in milliseconds. The
rounded-inode tests in `test/trigger-transcript-fallback.test.js` cover a
replacement before the stat and between the stat and the opened-file check. Each evidence poll reads
up to 256 KiB from that offset and advances it, even when the file's mtime and
size have stopped changing. Retained records after the boundary can exceed
the normal 256 KiB tail without hiding the evidence. The turn classification
still uses that tail; the total read budget is at most 512 KiB per evidence
poll. Partial records are buffered up to 256 KiB and completed on a later poll;
an oversized unfinished record is discarded through its next newline, then
scanning resumes. A pre-existing incomplete line is similarly skipped.
The cursor has no unbounded whole-file scan or fallback to old tail evidence.
Rotation, observed truncation below the cursor, or a read failure fail closed;
an unreadable pre-write snapshot cannot later confirm compaction. An in-place
rewrite that regrows beyond the offset between polls cannot reliably be detected.
The reader returns only boundary metadata alongside its turn classification; conversation
text is not copied into results. The context selects the current session's
transcript, including `realSessionId`, and clears its cache after the trigger.

Local structural inspection on 2026-10-08 found 77 manual boundaries and 77
`isCompactSummary` records in 12 local transcripts. Earlier measurements found
the effect flushed only at compaction completion (96–271 seconds), in the
same `.jsonl`. CLI descriptor statuses (`busy`, `idle`, `waiting`, `shell`)
have no compaction-specific transition, so they cannot substitute for the
boundary. A quoted `/compact`, a summary alone or an unrelated closed turn is
also insufficient. The VPS incident transcripts were unavailable; no specific
cause of their failure has been established.

Compaction uses the existing command/step deadline, capped by the chain's
global deadline; there is no new timeout or shorter own-entry bound. Each
100 ms poll advances through at most one cursor chunk; a large backlog can
require several polls within that same deadline. Reading a qualifying boundary
ends the evidence wait immediately. A non-final
compact still uses the existing busy-fall/readiness gates before the next step.
The boundary satisfies the turn observation, so this wait starts with its
rise already observed, without requiring another busy rise. Busy must still
fall and remain idle for the settle window, and descriptor, dialog and composer
readiness gates continue to apply before the next write.
No recovery Enter is sent for `/compact`: while awaiting its effect, an Enter
could answer a dialog or interfere with a running compaction. Other commands
keep their existing verification window and Enter recovery.

If the deadline arrives without evidence, `ok: false`, `error: "step not
confirmed"` and a compaction-specific `reason` are returned. `submitted` is
`activity` when generic activity was seen, otherwise `assumed`; it is never
`confirmed` or `no` for a fully written compact lacking evidence.
`submit_confirmed: false` is explicit even without a CLI descriptor. A chain
stops at that compact, including when it is the last step, and does not send
its resume step. `steps_completed` excludes the failed compact;
`steps_written` includes it. This preserves consumers' distinction between
unwritten and written-but-uncertain commands; absence of evidence is not a
safe retry signal.

On an observed compact, `submitted: "confirmed"`, `submit_confirmed: true`,
`compaction_observed: true` and `confirm_source: "compact_boundary"` are
returned even if a busy transition was too short to sample, with
`turn_observed: true`. Ordinary pending confirmations also refresh this field
after their late descriptor/transcript proof so the aggregate counter agrees.
The boundary proves a manual compaction occurred after submission, not exclusive causality
against a human simultaneously requesting compaction. An inaccessible or
truncated transcript can cause an unconfirmed result despite successful
compaction. Attached remote sessions have no local transcript proof and fail
closed. Socket delivery remains assumed, with `compaction_observed: false`;
socket chains are already refused.

The additive result fields are:

| Field | Scope | Meaning |
|---|---|---|
| `written` | Single PTY command / written chain step | Text and its Enter were written; not proof of receipt |
| `turn_observed` | Single PTY command / written chain step | Busy/descriptor/transcript reaction observed, including late confirmation; an observed compact boundary also implies a turn |
| `compaction_observed` | Compact step / compact single / result containing compacts | Step effect observed; at chain level every requested compact has evidence, including any unsent tail |
| `steps_written` | Chain result | Fully written entries in `steps[]` |
| `steps_with_turn_observed` | Chain result | Written entries with `turn_observed: true`, including observed compaction |

Non-compact commands omit `compaction_observed`. Unwritten chain entries omit
`written` and `turn_observed`; absence is not a positive observation. Partial
PTY write failures retain their existing ambiguous error contract. The
generic busy and descriptor paths remain transport-only proofs.

### Compatibility

`confirmed` is emitted again, on the stricter footing above, and remains
strictly above `activity` in `SUBMITTED_RANK`. A reader that debounces on
`submitted === 'confirmed'` alone for a non-compact command is trusting the transport-level handoff, not
the CLI's interpretation of the text — see "What `confirmed` still does not
claim". Readers testing `submitted === 'no'` or `submitted !== 'no'` are
unaffected by any of this. The wire format is shared with other
implementations of this contract, so the same reasoning applies to any
transport that writes a `result.json` with this field.

**`not sent` vs `chain timeout`.** `error` is compared by strict equality, so the
detail goes in `reason` and never into `error` — `not sent: input pending` is not
`not sent`.  `reason` is the only field that carries detail; nothing downstream
may parse `error` for a substring.

| `error` | Promise to the reader | Consequence in the harness |
|---|---|---|
| `not sent` | not one byte was written into the target | the pending guard is **voided**; the emitter retries from scratch |
| `chain timeout` | at least one step was written, the effect was not observed | the guard **keeps blocking** the next compaction |
| free text (`session not found`, `pty write failed: …`, validation refusals) | no reserved meaning | read `submitted` |

The invariant, in one line: **no result says `not sent` if a byte reached the
target, and no result says `chain timeout` if none did.**  Concretely, the four
paths that return without touching the PTY all renounce: `submitted: "no"`, the
detail in `reason`, and — on the chain path, which is the only one that carries
the field — `partial: false`.

- `wait:"idle"` expiring on a `command`, and on a `chain`'s initial wait
  (`error: "not sent"`).  This is the path that fires most often: a session
  reports itself busy for as long as a delegated agent runs, so `idle` is
  regularly unsatisfiable; the old `chain timeout` there froze compaction on a
  payload that never left.
- the session exiting during either of those waits (`error` stays the free-text
  `session exited during wait`, since the reserved values do not cover it).

Symmetrically, a chain that wrote step 0 and then stalled — on a turn that never
ends, or on a later step held back by politeness — reports `chain timeout` with
`partial: true`, never `not sent`.  Both directions are covered by the
`renouncing:` tests in `test/trigger-watcher.test.js`.

**An unknown `wait` is refused, loudly.** Only `idle` and `none` are accepted.
An **absent** field still defaults to `none` (existing triggers rely on it), but
any other value — empty string, `null`, a typo — is refused before any write
with `error: "not sent"` and a `reason` naming the value received.  The previous
behaviour, silently falling back to `none`, chose the more dangerous of the two.

The returned `{ close() }` handle is not held by `main.js` (no graceful-close needed — Electron kills the process, and `persistent: false` is not set so the watcher keeps the event loop alive naturally).

## Trigger file contract

The public schemas/envelopes are in [automation](../../docs/automation.md). Publish UTF-8 JSON by same-directory atomic
rename to `SWITCHBOARD_TRIGGERS_DIR/<uuid>.json`; `getTriggersDir()` defaults to `~/.switchboard/triggers/`. Results use
`processed/<uuid>.result.json`, with ownership/spelling/conflicts governed by "Shared result namespace".

- `/compact` confirmation requires effect evidence, never generic activity. A fully written failed compact is included
  in `steps_written`, excluded from `steps_completed`, and stops the chain. `written`, `turn_observed`,
  `compaction_observed`, `steps_written` and `steps_with_turn_observed` retain their "Compaction evidence" meanings;
  `submitted` keeps its four-value scale.
- `sessionId` must match an active tab or resolve through "Re-keyed sessions" / "Remote socket targets". Optional
  `expectedCwd` uses the fail-closed "Target guard".
- Legacy input selects one of `key`, `command` or `chain`. `key` accepts only `"escape"`, excludes
  command/chain/explicit wait, and sends no Enter; see "Escape key trigger".
- `command` writes text then a SEPARATE Enter write (`DEFAULT_SUBMIT_ENTER_DELAY_MS`, overridden by
  `SWITCHBOARD_SUBMIT_ENTER_DELAY_MS`); concatenating CR can leave an unsubmitted newline. Bracketed-paste framing
  follows "The written byte sequence and the composer's input".
- `chain` is a nonempty array of at most `MAX_CHAIN_LENGTH` (20) `{command, timeout_ms?}` steps, executed sequentially.
  Ordinary submission uses descriptor/transcript proof or the busy-level fallback, with at most one guarded bare-Enter
  retry; `/compact` uses boundary evidence and never retries Enter. Non-final steps also wait for turn completion before
  the next readiness check.
- `wait` accepts `"none"` (absent-field default) or `"idle"`. `waitForIdle` polls `isSessionBusy` at
  `IDLE_POLL_INTERVAL`; descriptor readiness/dialog and composer gates also apply as described under
  "Readiness before a single trigger" and "Readiness before every step".
- Explicit `timeout_ms` is a positive integer no greater than `MAX_TRIGGER_TIMEOUT` (600000 ms). Precedence: per-trigger value →
  `SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS` via `getIdleTimeout()` → `DEFAULT_IDLE_TIMEOUT` (300000 ms). An invalid top-level value
  yields `ok:false`, `error:"invalid timeout_ms"` before target lookup/write.
- Single results carry `waited_ms`; chains carry `steps` and `total_waited_ms`. Each step includes its own politeness
  wait; single `waited_ms` includes submit-verification and any retry. These are attributed waits, not wall-clock
  duration; use `docs/automation.md` ("Triggers") for their exact definitions and omissions.

### `steps_total`

- For ordinary legacy results, `writeResult()` defaults `steps_total` to the input step count, not the executed count: a
  nonempty command contributes one and a nonempty chain its supplied length before detailed command/step validation.
  Before that count is reached (including stale, unparseable, oversized or mutually exclusive input), it is zero; Escape
  is zero. Versioned actions compute their validated-text count separately; typed envelopes and namespace conflict
  sidecars do not promise this field.
- For ordinary legacy results, `writeResult()` defaults an absent `submitted` to `"no"` alongside the `steps_total` and
  `wrote` defaults. A successful single-command envelope includes `sessionId`, `command`, `sent_at`, `waited_ms` and
  submission/write evidence; a zero-byte refusal carries `ok:false`, `submitted:"no"`, `wrote:false` and an
  error/reason.
- Result fields are a published interface: preserve existing names, types, meanings and reserved errors when adding
  fields. `not sent` denotes zero bytes; `chain timeout` denotes an already written chain step. Consumers may ignore
  unknown fields.
- `steps_completed` is not the resume-tail index: a written step whose wait times out is present in `steps[]` but
  excluded from `steps_completed`. Entries identify steps reached, not necessarily written; `max(steps[].idx)` is the
  last recorded step.
- A chain politeness refusal records the reached step with `submitted:"no"`, `submit_retries:0` and no bytes;
  readiness/deadline refusals can do the same. `classifySubmitted()` itself bottoms out at `"assumed"`; partial-delivery
  refusal uses its separate byte evidence.
- Never infer zero bytes from `submitted: "no"`: a delivery refusal after text but before Enter keeps that value with
  `text_written:true`, `enter_written:false`, `written:false`, `wrote:true`. For a known zero-byte last entry, the
  unsent tail starts at its index; after a fully written last entry it starts at the next index. Partial/uncertain
  writes are not safe to resend automatically; inspect byte evidence and the target before choosing a tail.
- With no reached step, the tail is `0 .. steps_total - 1`. Initial idle refusals have `steps:[]`, `steps_completed:0`;
  pre-loop target/shape refusals may omit `steps`. Read `(result.steps || []).length === 0`, never assume the key
  exists.
- Input is deleted only after successful result publication/cleanup, or archived as a conflict; retained failures remain
  for retry.

### `wrote`

- Ordinary legacy/action delivery results use boolean `wrote`: false requires proof that no byte reached the PTY/socket;
  true includes possible bytes. It is independent of `submitted`; `written` means a complete text-plus-Enter pair. Typed
  read-only/open-refusal envelopes and conflict sidecars have their own fields, not a universal `wrote` default.
- Initialize `writeAttempted = false` and set it BEFORE `processRemoteTrigger`, `delivery.writeKey`, and both
  single/chain `submitWithVerify` calls. `writeResult` uses it when `wrote` is absent; setting it only after return
  loses uncertainty when a write throws.
- `deliveryFailure` overrides with `anyBytes`: current `text_written` or earlier `text_written`/`written`;
  `enter_written` implies `text_written`. This preserves earlier chain writes while proving zero-byte refusals. Remote
  pre-send refusals explicitly set false; send failures use `!!result.maybeWritten`; success and exceptions retain
  conservative true.

### Removing the entry

- The namespace guard precedes ordinary validation/effects and owns direct marker recovery. Journal/guard/publication
  failures retain input and schedule ordered-query retry without a generic result.
- After admission, ordinary exceptions produce `{ok:false,error:"internal error: …",internal:true}` through
  `writeResult`. Publication failures propagate without a second candidate; `safeLogError` swallows broken backstop
  loggers, and `pollLoop` rejects deferred tick errors to the guarded catch.
- Cleanup follows successful publication, never finally. Replays use immutable journal bytes; conflicts archive the
  input; interrupted pending effects reconcile/refuse without re-execution. Cleanup `ENOENT` is benign; other cleanup
  errors are logged/retried using the saved outcome. Unsafe/unreadable input has no consumed claim and may be admitted
  after replacement by a stable regular file.
- `processed/` has no automatic pruning; deleting a result does not delete its data-directory-lifetime ownership
  tombstone.

Tests: `test/trigger-watcher.test.js` (`steps_total`, renouncing, deferred-throw/backstop cases),
`test/trigger-wrote.test.js`, `test/trigger-delivery.test.js`, and the namespace/publication tests above.

## Invariants

- **Never throws out of the watcher callback**: ordinary processing failures become guarded terminal results;
  guard/publication failures retain input with no fallback. Dispatch uses the safe logging backstop.
- **Poll loops must reject, not throw**: `waitForComposerFree`, `pollForBusyObserved`, `waitForBusyFall` and
  `waitForIdle` use `pollLoop()`, which rejects throws from every tick, including deferred `setTimeout` ticks; see
  "Removing the entry".
- **Publication failures stop cleanup**: `writeResult()` propagates journal/filesystem failures to the retained-input
  catch. No generic fallback may overwrite an acknowledged outcome.
- **A broken `ctx.log` cannot crash the process from either backstop**: the generic processing catch and
  `dispatch().catch()` both use `safeLogError()`, avoiding an unhandled rejection from the backstop itself, which would terminate the process under Node.
- **Deduplication via `inFlight` Set** coalesces noisy same-filename events during processing; retained entries wait for
  retry. A physical appearance may be processed again for publication/reconciliation, but its consumed effect cannot run
  again.
- **A consumed effect never runs twice**: pending/completed writer ownership survives restart and processed-file
  removal; timers retry publication/reconciliation, never input effects.
- **`accessSync` guard** skips unreadable/missing input unless its action marker is readable; deletion/rename events can
  therefore trigger marker recovery.
- **Directories ignored**: `handleFile` skips non-`*.json` names and names containing `/` or `path.sep`. Non-regular
  inputs that pass that name filter fail the namespace regular-file guard and are retained without execution.
- **Invalid `timeout_ms` releases the semaphore** after result handling: legacy validation precedes target lookup and
  delivery waits, but namespace/journal work and the same-session FIFO precede it. It writes no PTY bytes; publication
  may await the writer, and dispatch finally releases the `MAX_INFLIGHT` stem slot even when publication fails.

## Non-obvious behaviors

- **OSC-title-based busy detection**: main's OSC 0 handler sets `session._cliBusy` for spinner activity from
  `classifyTitleActivity()` and clears it for the ✳ idle character (U+2733); `isSessionBusy` reads that flag. The glyph
  set is not fixed; see `ipc-bridge.md`, "The OSC 0 title is the primary busy channel".
- **Politeness is not `wait`**: command/chain delivery requires an observable empty and quiet human composer even with
  `wait:"none"`; see `waitForComposerFree`.
- **`wait:"none"` sends even if busy** on the single-command path, subject to composer, dialog, ownership and deadline
  gates. Callers choose the wait strategy; use `"idle"` for `/compact` to avoid mid-response injection.
- **Timeout env var for tests**: override `SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS` to shorten idle-timeout fixtures;
  production fallback is `DEFAULT_IDLE_TIMEOUT`, read through `getIdleTimeout()`.
- **`persistent: true` on `fs.watch`** keeps the watcher's Node event loop alive.

## Target guard (`expectedCwd`)

See [automation](../../docs/automation.md) for the public contract. The local legacy guard catches a
wrong-folder target before writing; the emitter still owns session selection. Two sessions in the
same folder remain indistinguishable by this field. Versioned admission and remote socket
normalization follow their respective sections above.

- `expectedCwd` is an optional non-empty string, compared with `sessionEntry.cwd` from
  `getPtyForSession`. Main records `session.cwd = spawnCwd`, rather than the collapsed
  `projectPath`, so different worktrees can be distinguished. WSL sessions (plain terminals and Claude
  sessions) launch the host PTY in `os.homedir()` and pass the converted `spawnCwd` through `--cd`; the guard compares the
  recorded directory, not the host PTY's cwd.
- Both sides use `normalizeCwd()` in `trigger-watcher.js`: platform-aware `path.normalize`, then
  trailing-separator removal. Windows alone folds case and the `\\?\` / `\\?\UNC\` prefixes; POSIX
  case is preserved. Keep the explicit `n !== path.sep` check and Windows drive-root exception:
  never collapse a bare root to an empty string.
- Normalization does not resolve 8.3 short names, `subst` drives, or symlink/junction aliases. Two
  spellings of the same directory can therefore mismatch. Non-string or empty input, or a
  normalization error, returns `null`.
- Absent or matching `expectedCwd` proceeds without either refusal marker. A mismatch sets only
  `targetMismatch: true`; an indeterminate target cwd sets only `targetCwdUnknown: true`.
  Consumers check these booleans, never substrings of `reason`.
- Mismatch and unknown-cwd refusals carry `ok: false`, `submitted: "no"`, `error: "not sent"` and
  the detail in `reason`. They echo raw `expectedCwd` and raw `observedCwd` (or `null` when
  unknown), and write no bytes. Missing cwd evidence must never waive the guard. Cleanup follows
  successful publication; failures retain input for retry (see "Removing the entry").
- `processTriggerFile` checks malformed `expectedCwd` during shape validation, before session
  lookup, after the earlier `wait` and `timeout_ms` checks. The comparison runs once per trigger
  after lookup, admission and liveness preflight, before single-command or chain delivery, not once
  per step. A chain refused here has neither `steps` nor `partial`, like `session not found`.
- Without `expectedCwd` the guard is not entered. A context returning bare `{ ptyProcess }` still
  works without it; with it, the missing `cwd` is indeterminate and refused.

Tests: `test/trigger-watcher.test.js` (Target guard: normalization, refusal shapes, backwards
compatibility and lock release), `test/trigger-context.test.js` (cwd passthrough), and
`test/main-wiring-source-check.test.js` (`cwd: spawnCwd` in main's session literal). The last test
reads source only; it proves no runtime wiring.

### midBusy gate test precondition

In `test/trigger-watcher.test.js`, the test "submitted: busy observed between a step's text write
and its own Enter must not confirm it (midBusy gate)" uses these constraints:

- Record `firstBusyReadAfterStep1Text` in the `isSessionBusy` fake and assert it is true. Never
  infer that first-poll precondition from `steps[1].waited_ms === 0`: the two synchronous
  `Date.now()` reads in `pollForBusyObserved` can differ under preemption or GC.
- Keep `steps[1].submit_retries === 0`; it depends on the busy observation, not an elapsed-time
  equality.
- Assert both the chain's `submitted` and `steps[1].submitted` are not `confirmed`.
  `weakestSubmitted` can hide a falsely confirmed step behind another weaker step. The step-level
  assertion must catch deleting or inverting `midBusy === false` in `submitWithVerify`.

## Timing tests and host load

For timing tests and host load, distinguish mocked wait clocks from real filesystem observation:

- The i488 compaction fixture (`runCompactEvidenceCase` in `test/trigger-watcher.test.js`), the
  recent-idle capped-settle case in `test/trigger-single-readiness.test.js`, and the U7/U8
  status-deadline cases in `test/trigger-remote.test.js` mock `Date` and `setTimeout`. Await the
  real watcher reaching the composer or remote descriptor lookup before advancing time; yield
  between ticks for promise continuations.
- Result-file deadlines use `performance.now()` and real, ref'd timers. The watcher and result path
  stay real; i488 also uses the real context and transcript files. Keep its 650 ms step budget and
  busy-fall settle assertions. File mtimes remain on the real clock, so the transcript quiet window
  in `transcriptShowsTurnOver` is not controlled by the mock clock.
- Outside that fixture, `test/trigger-watcher.test.js` uses real timers and real `fs.watch`.
  `scripts/run-tests.js` lists `trigger-watcher.test.js`, `trigger-delivery.test.js` and
  `trigger-continuation-delivery.test.js` in `ISOLATED_FILES` and runs them serially after the other
  files for both test and coverage runs. External CPU contention can still break wall-clock
  assertions.
- `TIME_SCALE` reads opt-in `SWITCHBOARD_TEST_TIME_SCALE` (default 1). `waitForFile` scales its
  `maxMs` ceiling internally; tight upper elapsed-time or `waited_ms` assertions use `scaleUp()`.
  Never scale lower bounds that prove ordering or a minimum wait: a broken ordering must remain
  detectable at every scale.
- Fixed fixture margins are independent of `SWITCHBOARD_TEST_TIME_SCALE`: `W7 dies during wait`
  schedules death at 1000 ms but asserts a 300 ms minimum; `makeChainCtx` schedules rise/fall at
  50/600 ms. The `waitForBusyFall settle window still applies once a rise is observed` test uses a
  final fall at 1200 ms plus 600 ms settle, with a 1700 ms assertion floor between the incorrect
  accumulated-idle result and the correct 1800 ms result. Preserve these margins, including at the
  default scale.
- There is no general clock injection: `pollLoop`, `waitForIdle`, `waitForComposerFree`,
  `submitWithVerify`, `waitForBusyFall` and the `fs.watch` debounce in `start()` use wall-clock
  timers. A fixture's own `setTimeout` schedule and the poll that observes it are independent clocks,
  so assertion floors keep a margin below the scheduled time.
- Keep startup-scan and live-watcher dispatch tests on real filesystem observation and real timers
  when converting other wait assertions to fake clocks.

## Change-also checklist

- Set `writeAttempted = true` before a new write-capable call. A later `wrote: false` requires
  byte-level proof that nothing was written.
- Renaming `_cliBusy` on main's session requires updating `isSessionBusy` in `trigger-context.js`.
- Keep `session.composerState`, its `src/main/terminals/terminal-input.js` feed and
  `getComposerState` together. Missing state returns `null` and blocks composer-gated writes; a
  single command that reaches that wait refuses with `not sent` at its deadline. Stopping its feed
  while retaining the object instead leaves stale state, potentially empty: it does not fail closed.
  Escape skips composer waits, and a chain that already wrote can report `chain timeout`. Preserve
  `test/composer-state.test.js`, `test/terminal-input-handler.test.js`,
  `test/trigger-context.test.js` and the source-only `test/main-wiring-source-check.test.js` glue
  checks.
- Keep `session.inputAttach` and its per-PTY initialization/output feed in `wireSessionPty` aligned
  with `getInputAttachedAt`. Absent tracking yields `undefined` and skips the attach wait. Stopping
  the feed of an existing object leaves `null` or an old stamp; `null` waits until
  `getStartupInputWaitMs()` (`SWITCHBOARD_STARTUP_INPUT_WAIT_MS` / `DEFAULT_STARTUP_INPUT_WAIT_MS`)
  permits the unobserved-input fallback, or the action deadline refuses first. Descriptor-only
  startup readiness does not prove input attachment.
- Renaming `activeSessions` or changing the PTY field (for example `session.pty` to
  `session.ptyProcess`) requires updating `getPtyForSession` and `isSessionBusy` in
  `trigger-context.js` and `handleTerminalInput` in `src/main/terminals/terminal-input.js`.
- Renaming `session.cwd` requires updating `getPtyForSession`, the pinned guard in
  `trigger-context.js` and the versioned checks in `trigger-actions.js`, which read it directly:
  missing cwd makes the legacy target guard refuse as indeterminate, without throwing. Those paths
  share the exported `normalizeCwd`; changing it changes all of them.
- Keep `session.projectFolder` and `session.realSessionId` aligned with `transcriptPath` and scoped
  `getTranscriptTurn` (`createTranscriptTurnReader`) in `trigger-context.js`. A missing
  `projectFolder` returns `null` and disables transcript fallback; absent `realSessionId` alone does
  not: unpinned reads use `resolve(sessionId)`, while pinned reads use `binding.readId()`. Losing
  or misrouting transcript evidence prevents its readiness/confirmation contribution.
- `test/trigger-watcher.test.js` uses `SWITCHBOARD_TRIGGERS_DIR`; never hardcode trigger paths in
  tests.
