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

ConPTY returns the same PTY object with PID zero before its output worker
connects; node-pty publishes the shell PID on `ready_datapipe`. A v1 delivery
pins the session object, PTY object and generation immediately, but treats this
zero as an unpublished PID. Admission waits within the action's existing
deadline and captures the first positive PID exactly once. A later positive
PID change, PTY replacement, generation change or exit still invalidates the
binding. No prompt is admitted while the PID remains unpublished.

With a fresh Windows process table, PID zero can have a start identity: WMI's
System Idle Process creation time. `deliveryPtyStart` ignores every PID that is
not a positive integer, so this unrelated identity cannot become the spawn pin.
Delivery captures the first available start of the published shell PID and
refuses a later different start; absence alone is not exit evidence.
First-writer revocation remains unchanged. Status independently accepts the
first positive PID and fills `statusPtyStart` from that PID, checking both pins
before and after its asynchronous head read. Later PID/start changes, replaced
PTYs and generations remain ambiguous. Tests exercise the real file watcher,
action/broker, renderer and extracted main open handler with delayed shell PID
publication, both a fresh table containing PID zero and a failed table read,
and a later descendant CLI descriptor. No live ConPTY or Electron is launched.

## Typed read-only requests (#380 S1b3)

An own `type` property selects the strict typed contract before action dispatch.
`session-request-contract.js` checks the opened bytes with fatal UTF-8 decoding,
bounded JSON nesting, duplicate decoded keys, prototype keys, exact fields and
case-insensitive UUID filename matching. Invalid typed identities use a tagged
raw hash; valid identities use sorted supplied JSON and normalized UUIDs.
Unknown/null types and mixed type/action requests cannot enter either old family.
Existing legacy/action schemas and action lowercase publication remain separate.
The stable read retains a bounded prefix while streaming oversized hashes. A
root-key prefix classifier can recognize typed intent in truncated/oversized
inputs; it grants no validation or canonical identity. Such requests receive
the complete undetermined refusal envelope and tagged raw identity. Canonical
typed hashing still follows fatal UTF-8 and full strict parsing only.

Typed requests do not claim an observation reservation. The namespace queries
the ordered writer first, replays completed bytes before age/author checks, and
only absent requests gather evidence. `recordConsumedSessionStatusRequest`
commits the first candidate and receipt atomically before publication. Lost ACK
or publication failure retains the input and retries the ordered outcome query.
New typed owners use the exact physical input stem, including uppercase UUIDs.
Completed raw/supplied identity replay precedes family mismatch handling too:
an earlier build's saved result and original publication spelling remain
authoritative when the same bytes are now recognized as typed.
Typed `open-session` is durably refused as invalid request / unsupported trigger
type with the complete open envelope and no lifecycle effects. A future launch
implementation must replay this refusal for the same supplied request.

`createTriggerContext` builds a separate status service. Caller authority uses
the direct current local session/PTY/generation and is rechecked after gathering.
Status follows no in-memory continuation alias and invokes no delivery/input,
renderer, lifecycle, capability, profile or admission operation. A new UUID is
required for a new observation. See [automation](../../docs/automation.md).

The owned status pin uses the actual PTY object, its generation, PID and a
separate `statusPtyStart` captured at spawn or, when missing, from the first
available start of the published positive PID. The v1 delivery `hostPtyStart`
remains captured only for trigger launches. A missing or uncertain second
descriptor observation drops descriptor evidence while preserving the current
owned PTY; two present writers with different identities are ambiguous.

`statusHead` computes the transcript head without storing it in the task head
map or advancing its revision. Status reads cannot affect later snapshots or
continued-rekey head selection. Evidence time comes from the transcript entry.

Main's hosted roster adapter does not yet produce verified hosted jobs. Job
evidence in production currently requires a live `kind: 'bg'` descriptor with a
matching roster job ID; synthetic verified hosted rows only exercise the port.

Exit cleanup never waits for Windows job assignment or observation. An
unsettled assignment is released immediately, cancelling a queued assignment;
no exit proof is manufactured. An already assigned job may be observed in the
background. Its result is recorded only for the same session identity, PTY and
generation. A rekey or replacement skips that proof, while normal owner death,
renderer notification, session removal and live-row release run independently.

The real-store namespace and typed replay tests use `session-request-store.cjs`
to allocate one disposable database per test, reused only for that test's reopen.
They must not use the ambient data directory: both tests use the same UUID, with
a mixed-case legacy owner and a lowercase typed request. Sharing the database
makes the typed input a conflict; preserving the original result spelling then
fails a lowercase lookup on Linux, while Windows can accept the wrong legacy
bytes. The typed regression seeds that ambient owner, checks the exact directory
entry and status envelope, and leaves the ambient owner unchanged. The fixture
restores the data-directory environment synchronously after each open.
Runner-level per-process data directories can mask the original cross-file
coupling; seeding the ambient owner inside the regression keeps it observable.

The replay fixture waits for result publication and input cleanup within the
existing bound. Its delayed ordered query only tests asynchronous completion;
it does not reproduce the shared-database defect. Publication retry timers in
`session-request-watcher.cjs` remain manual so error tests can inspect retained
input before explicitly advancing a retry. Production uses real backoff timers.

## Shared result namespace (#380 S1b2)

`session-request-namespace.js` holds the ownership decision for every legacy
and #1022 action entry, including malformed, oversized and stale input and
orphan-marker recovery. `start` serializes lowercase filename stems separately
from the existing session and tab locks. Main injects the ordered writer facade
through `createTriggerContext({sessionRequests: writer})`; absent or rejected
journal access retains input and publishes no generic error result.

The guard hashes a stable regular-file descriptor, checks lstat/fstat identity
before and after the read, and streams oversized requests in bounded chunks
with a two-second hash deadline. It keeps the existing partial-JSON retry
before claiming identity. Supplied object keys are sorted, UUID identifiers
normalized, and exact prompt/array order retained; invalid inputs use raw
identity. A pending claim never authorizes repeating uncertain legacy effects.
Existing action markers reconcile interrupted effects without executing them.

Unjournalled results are adopted byte-for-byte with unknown request identity.
An unjournalled marker can be reconciled into an interrupted result, but cannot
prove that a currently present input matches. Unreadable or ambiguous artifacts
retain the input. An incoming different request is journalled as a conflict,
published at `processed/<actualStem>.conflict-<rawSHA256>.result.json`, then
archived at the adjacent `.request` path. Existing archive bytes are checked
before cleanup; a different archive is never replaced. Owner bytes and spelling
survive case aliases, cache rebuild and processed-file removal. Legacy uses its
original spelling; action ordinary results keep canonical lowercase spelling.
Action recovery requires action open/stop, not merely a version property.

Completed action owners keep leftover markers when an input has already been
archived as a conflict. A subsequent archive rename notification republishes
the saved result without deleting that marker; genuine pending/orphan recovery
still removes its marker after publication. Equal raw bytes replay the owner
across filename case aliases, even when one spelling fails action validation.
Pending legacy claims publish `submitted: 'no'`, `wrote: true` and a
non-retryable interruption error, because earlier delivery cannot be excluded.
Only absent owners require a pre-upgrade processed-directory scan; journalled
owners use direct artifact checks.

`session-request-publication.js` publishes acknowledged saved bytes: temp write,
file fsync, atomic rename, supported parent fsync, then input/marker cleanup.
Unexpected errors retain input; a failed post-rename flush cannot retract visible
bytes, so retry publishes identical bytes. Windows directory open/flush errors
EISDIR/EPERM/EACCES/EINVAL/ENOTSUP/EBADF are treated as unsupported and logged
once per publisher; other errors fail. This policy does not claim power-loss
durability with WAL/NORMAL. Action `publish` requires the namespace publication
port; it has no independent filesystem cleanup path.

Retained entries retry after 250 ms, 1 s, 5 s, then 30 s capped, and at startup.
Retries query the writer before effects, so publication loss cannot repeat
delivery, launch or stop. Watcher close cancels all retry timers. There is no
input unlink in the watcher's finally branch. Tests inject the writer commands
through `test/fixtures/session-request-journal.cjs`; real-store tests retain the
Node20 unsupported-SQLite skip guard. S1b3 adds the typed endpoint described above.

Versioned trigger new/open and closed-session resume reserve the shared
[project operation gate](project-operation-gate.md) in `open-terminal`, before
asynchronous spawn preparation and through PTY registration. Held projects
produce `outcome: 'refused'` with `PROJECT_OPERATION_ERROR` as the reason,
`created:false`/`resumed:false`, and no session registration, name save or
working-set write. The renderer cleans failed placeholders and replies so the
broker retires the consumed permit; the action refunds its new-session rate
reservation. Existing-session reattachment and legacy delivery start no process
and remain exempt. Stop is implemented without spawning and remains exempt.

Main-process modules `trigger-watcher.js` and `trigger-context.js` live in
`src/main/triggers/` (ADR 0005, step 8). The watcher's lazy tab mutex import is
`../terminals/tab-input-lock`; its home based trigger directory is unchanged.

## Key files

| File | Role |
|---|---|
| `src/main/triggers/trigger-watcher.js` | The watcher core: directory setup, `fs.watch` listener, idle-wait logic, single + chained trigger processing, submit-with-verify busy-rise/fall polling, input validation, PTY write, result file. |
| `src/main/triggers/trigger-name.js` | The new-session name rules: unpaired-surrogate test, `requestedName`/`actualName` result fields, marker naming provenance and its recovery validation (see "Naming a session through a trigger"). |
| `src/main/triggers/trigger-context.js` | `createTriggerContext({ activeSessions, log, getCliStatus, projectsDir, lifecycle, sessionRequests, statusSources, getLiveDescriptor, resolveSessionId, remote })` — builds the whole `ctx` object out of `main.js`'s session map, including the pinned per-tab delivery binding (`pinDelivery`) and the descriptor fallback lookup (`lookupDeliveryFallback`). |
| `src/main/triggers/trigger-actions.js` | Versioned (`version`/`action`) requests: `validateTrigger`, `resolveProject` (with its transient-conflict retry), the new-session limiter, open/new/stop execution (`createTriggerActions`), and the stop final check: `finalCheck.notePath` on stop, `runStopCheck` running the global `stopCheckCommand` argv in `--sample-final` then `--check-final` mode (contract in `docs/automation.md`). Both commands receive the tab's effective session id (`binding.readId()`), re-read before the check and before the stop (changed: `session target changed`); on timeout or overflow the validator is killed as a process group (POSIX) or process tree via `stopProcessTree` (Windows); both kills run only while the child has not exited (`isCurrent`, checked right before the kill, not atomic with it), so a surviving descendant of an exited check is not killed. The result is published at most 500 ms after the abort, without awaiting the kill. |
| `src/main/triggers/trigger-launch.js` | `acquireOpen` (per-id open FIFO) and `validateTriggerOpen`, the main-process launch checks. |
| `src/main/triggers/trigger-renderer-bridge.js` | `createTriggerRendererBridge`: the renderer broker for open/new and stop (see "Renderer broker and open lifecycle"). |
| `src/main/triggers/session-request-contract.js` | The typed request parser (`parseSessionRequest`, `statusEnvelope`, `openRefusal`). |
| `src/main/triggers/session-request-namespace.js` | `createSessionRequestNamespace`: ownership of the shared result namespace. |
| `src/main/triggers/session-request-publication.js` | `createSessionRequestPublication`: durable result publication (temp write, fsync, rename). |
| `src/main/triggers/session-status.js` | `createSessionStatus`: the `session-status` answer, fed by main's `statusSources`. |
| `transcript-turn.js` | Whether a session transcript's main turn is closed, read from its tail; backs `ctx.getTranscriptTurn` (see "Transcript fallback while the descriptor stays busy"). |
| `src/main/terminals/terminal-input.js` | `handleTerminalInput(activeSessions, sessionId, data, now)` — the body of the `terminal-input` IPC handler; feeds `session.composerState`. |
| `src/main/terminals/input-attach.js` | `createInputAttach`/`noteInputAttach`: whether the CLI in a PTY has attached its input, read from bracketed paste in its output; backs `ctx.getInputAttachedAt` (see "Readiness of a freshly started CLI"). |
| `src/main/terminals/tab-input-lock.js` | The per-tab mutex (`acquireTabInput`), shared with the Send to background action (`tryAcquireTabInput`; see "Re-keyed sessions"). |
| `src/main/terminals/composer-state.js` | `createComposerState`/`noteUserInput`/`isComposerEmpty`: the model of typed, unsubmitted input kept on `session.composerState`; read by the trigger context's composer checks and by `composerEmptyAfterWrite`. |
| `src/main/terminals/stop-session.js` | `stopLocalSession(session, sessionId, kill)`: the PTY stop that the versioned stop action reaches through main's `stop` lifecycle dependency. |
| `src/main/cli/session-state-v1.js` | `createV1Reader`: the bounded CLI descriptor reader behind `cliSessionState.liveElsewhereV1Checked`, the "live elsewhere" check of v1 open, stop and launch validation. |
| `main.js` (wiring) | `require('./src/main/triggers/trigger-watcher').start(createTriggerContext({ … }))` in the `app.whenReady` block, right after `startScheduler`, plus the one-line `terminal-input` registration. |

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

The transport honours `conventions/session-trigger-transport.md` in the harness
repository.  Three obligations show up in this file:

**Politeness.** Nothing is written into a session that has input typed and not
submitted.  `waitForComposerFree(sessionId, ctx, deadlineMs)` polls every
`IDLE_POLL_INTERVAL` and calls the composer free only when `pending === 0` **and**
`now - lastInputAt >= quietMs` (`SWITCHBOARD_TRIGGER_QUIET_MS`, default 3000 ms).
It gates every PTY write: the single-`command` path, every `chain` step, and the
bare recovery `\r` inside `submitWithVerify` — that last one is the sharp edge,
since a lone `\r` on somebody's half-typed sentence submits the sentence.  Every
wait is bounded by the deadline already in force; the recovery `\r` is bounded by
the shorter of that deadline and one verify window.

Two consequences beyond hygiene, both measured on Claude Code v2.1.258: a
`/compact` injected while the user was typing concatenated itself onto their
sentence, and a slash command injected into a **non-empty** composer never
submits at all — the CLI only submits `/compact` through the completion menu,
which opens only when the `/` is the first character of an empty box.  A VPS
session slept nine hours with an inert `/compact` sitting in its composer.

**Politeness bounds the wait, and `wait:"none"` is not exempt.** The composer
wait runs to the trigger's deadline — `timeout_ms`, or the idle default, 300 000
ms — and holds one of the `MAX_INFLIGHT` (8) slots for its whole duration. So
`wait:"none"` no longer means "write now": on a non-empty composer it blocks
like any other, and a few such triggers stall the queue. `timeout_ms` is the
only lever.

### Startup scan

**The defect this closes**: `start()` used to do nothing but install
`fs.watch`. A trigger file already sitting in the directory when `start()`
runs — written while the app was closed, or between one launch and the next —
never produces a `rename` event (there was nothing watching yet), so it was
never processed: not on that launch, not on any later one either, since
nothing ever revisits the directory's existing contents. Measured incident: a
trigger written at 00:44, the app restarted for an update at 00:45:28 — no
`.result.json` was ever produced, and the file stayed on disk, inert. The
attempt and the loss look identical on disk (both are "a `.json` file sitting
in the triggers directory"), which is what made this hard to diagnose from the
outside: nothing distinguishes "still waiting" from "will never run."

**The fix**: `start()` now also does one `fs.readdirSync(triggersDir)` and
feeds every `*.json` name it finds through `handleFile()` — the exact same
function the live `fs.watch` callback calls for a `rename` event. Scan-origin
and watch-origin names are indistinguishable once inside `handleFile()`: same
dedup (`inFlight`/`retained`), same `MAX_INFLIGHT` backpressure (`waitQueue`),
same eventual call into `dispatch()` → `processTriggerFile()`. This is
deliberate — a second, parallel dispatch path for "the ones the scan found"
would double the surface for the two invariants "always a result" / "never
processed twice" (see "Removing the entry" below) to disagree with each other.

**Ordering: watcher installed BEFORE the scan runs.** The alternative order
(scan first, install the watcher after) leaves a window — however
narrow — where a trigger written between the scan's `readdirSync` and the
watcher's installation is seen by neither: exactly the bug this section fixes,
just narrowed rather than closed. Installing the watcher first, then scanning,
means the only way to miss a file is for it to be written and fully
disappear again before the scan's `readdirSync` call — not a real case for a
trigger transport, since nothing but this module's own processing ever
deletes a trigger file. `fs.watch` registration and the scan's `readdirSync`
both run synchronously with no `await` between them, so there is no event-loop
turn in which a file created in that gap could be missed by both: any
`fs.watch` callback for a file that arrives in the gap cannot fire until the
current synchronous call stack (which includes the scan) returns control to
the event loop.

**The staleness guard.** A trigger older than `SWITCHBOARD_TRIGGER_MAX_AGE_MS`
(default 300 000 ms / 5 minutes) is refused rather than run — JB's framing:
a `/compact` written six hours ago no longer targets the same session state,
and running it anyway does more damage than dropping it. "Age" is the
trigger file's own `mtimeMs` versus `Date.now()` at the moment
`processTriggerFile` inspects it (the existing `lstatSync` call from the C1/C2
size and symlink guards — the age check reads `stat.mtimeMs` off that same
`stat`, no extra syscall). The check lives inside `processTriggerFile` itself,
not in the scan, so it applies uniformly regardless of whether a name arrived
via the scan or a live `rename` event — a file that ages out while queued
behind `MAX_INFLIGHT` gets the same treatment as one that was already stale
when the scan found it.

Default of 5 minutes: the only two "legitimate wait" durations ever measured
on this transport are 66 s and 102 s (chain step 0, five real `/compact`
incidents — see "An unmeasured hypothesis" above for the full five-value set).
300 000 ms clears the larger of those by roughly 3x, so a trigger that is
merely slow through no fault of its own is never misread as stale, while
staying far short of "hours" — the case JB's own example already treats as
unambiguous. It also reuses `DEFAULT_IDLE_TIMEOUT`'s existing number and
rationale ("the practical upper bound for a genuine wait", see its comment
above) instead of inventing a second, unrelated constant. Configurable via
`SWITCHBOARD_TRIGGER_MAX_AGE_MS`, read live per file (`getTriggerMaxAgeMs()`,
mirrors `getIdleTimeout()`) — not cached at module load, the exact trap this
file's own test suite documents at its top (`SWITCHBOARD_SUBMIT_ENTER_DELAY_MS`
forced to `1` for the whole run) for module-load-time env reads.

A refused-for-staleness trigger is written up like any other refusal:
`{ok: false, submitted: "no", error: "not sent", reason: "..."}`, through the
regular `writeResult()` path — result file in `processed/`, trigger deleted
from the root. It is never left on disk: doing so would trade one silent loss
(never processed) for another (processed-looking result never written, file
still there). `error: "not sent"` specifically, not a new value: item 3 of the
brief that produced this fix flags a real downstream constraint — the harness
(`harness/cmd/harness/compact.go`) buckets anything other than exactly
`"confirmed"` as pessimistic already, but distinguishes within that bucket by
retrying on `"not sent"` while stalling on `"chain timeout"`. A stale refusal
sent nothing to any PTY, so `"not sent"` is the semantically correct value —
and the one that lets the harness re-evaluate the (probably-gone) session
cleanly instead of treating the refusal as a hung chain.

**`processed/` is read for action markers only.** `readdirSync(triggersDir)`
only returns direct children; it does not recurse, and the `.json`-suffix
filter in `handleFile()` excludes the `processed` directory entry itself. A
second `fs.readdirSync(processedDir)` then looks only for
`<uuid>.action.json` markers: a marker whose `<uuid>.json` input is absent from
the first listing (compared lowercased on Windows) is an orphan, and its input
name goes through `handleFile()` for marker recovery (see "Versioned
requests"). Any other file in `processed/`, such as a result, is never treated
as a trigger.

Tests: `test/trigger-watcher.test.js`, the "Startup scan" section — a
pre-existing trigger being picked up, the age guard's refusal shape, the age
threshold being re-read live across two triggers processed by the same
running watcher (not fixed at the point `trigger-watcher.js` was first
required), scan/watcher dedup (a name torn down and recreated — a plain
overwrite reports as a `change` event on this platform and would prove
nothing — while the scan's own dispatch is still in-flight), a stray
non-marker `.json` in `processed/` never being treated as a trigger, and `MAX_INFLIGHT` being respected for scan-origin names
(exactly 8 of 12 pre-existing triggers start immediately; releasing 3 lets 3
queued ones take their place).

### Session serialization

`MAX_INFLIGHT` bounds how many lowercased trigger stems run concurrently (a case alias of an active stem takes no slot and waits on its namespace lock); it is silent
on which `sessionId` they target — nothing before this fix stopped two
trigger files naming the same session from running their `waitForComposerFree`
/ `submitWithVerify` sequences interleaved, each unaware of the other's
in-flight write. Two commands landing in one composer half-typed into each
other is a worse failure than anything `submitted` reports: corrupted input,
not just a wrong report field.

`start()` keeps `sessionLocks`, a `Map<sessionId, Promise>` used as a FIFO
mutex queue (`acquireSessionLock`). A fork or `/clear` gives one terminal a new
id, so a trigger waits for every queued id that resolves (`ctx.resolveSessionId`,
see "Re-keyed sessions") to the same session as its own: the old and the new id
share one queue, and a PTY replaced under the same id keeps it. `processTriggerFile` awaits it right after
`sessionId` is known to be a non-empty string — before any wait, any PTY
lookup, any write — and releases it in the function's own `finally`, so every
exit path (success, validation refusal, thrown exception) releases exactly
once. A second trigger for the same session blocks on `await
acquireSessionLock(...)` until the first's entire `processTriggerFile` run —
including its own idle-wait, politeness wait, and submit-verify — has
produced a result. Two triggers naming *different* sessions each get their own
map entry and never wait on each other, still bounded only by `MAX_INFLIGHT`.

This does not create a new way to hang: whichever trigger holds the lock is
still bounded by its own `timeout_ms` / idle-wait deadline exactly as before,
so the queued trigger's worst case is "the first trigger's own bound, then
mine" — not unbounded. See `test/trigger-watcher.test.js`, the "session
serialization" tests, for same-session ordering and cross-session
independence, both proved by write-order assertions rather than by inspecting
the lock directly.

**Interaction with the target guard.** The lock is acquired before the target
guard ever runs (both sit inside the same outer `try`), so a guard refusal —
single command or a chain refused at step 0 — is itself a lock holder for the
brief moment it takes to write its result and `return`. That `return` runs the
same `finally` as every other exit path, so the lock is released exactly like
a success would release it; the only visible cost is a rejected trigger
briefly occupying the front of the queue. Proved by two tests under "Target
guard" that queue a legitimate trigger for the same session right behind a
refused one and require it to still produce a result — and by mutating the
release call itself to confirm those tests go red when it stops firing.

**Liveness is probed after the waits, never before them.** `isPtyAlive` runs
once as a pre-flight, then again *after* `waitForComposerFree` on the
single-`command` path and on every chain step. A probe taken before a wait that
can last minutes proves nothing about the process at the moment of the write.
The residual probe→write window is bounded by the try/catch on the write.

**How the model is built, and where it is blind.** `src/main/terminals/composer-state.js` keeps a
copy of the composer's text and a cursor into it, and applies the editing keys
it recognises (backspace, Delete, Ctrl+W, Ctrl+K, Alt+Backspace, Ctrl+A/Ctrl+E,
Home/End, arrows). `pending` is that text's length in code points. A scalar
counter could not model those keys — the number of characters a Ctrl+W removes
is unknowable without the text — and left `pending` positive for good after any
of them, which mutes every later trigger for that session. See the "Politeness"
section of `docs/automation.md` for the full table and the blind spots; they are
part of the contract, not an implementation detail.

**Terminal reports are not user input — fixed 2026-09-02 after a real-world
measurement.** Mouse tracking reports arrive on the same IPC channel as
keystrokes, one per pointer motion, so `noteUserInput` — which stamped
`lastInputAt` at its head for any non-empty chunk — read a resting pointer as
continuous typing. On the real CLI, composer emptied with Ctrl+U and no key
touched: with the pointer over the terminal a trigger waited its whole 30 s and
was **refused** (`"the last keystroke landed 47 ms ago, inside the 3000 ms quiet
window"`, `waited_ms: 30046`); with the pointer off the terminal the same
trigger needed `waited_ms: 15504` to find 3 s of silence. `docs/automation.md`
had promised the opposite ("at most ~3 s each time, never a refusal on its
own"), so the feature was in practice unusable whenever the user sat in front of
the machine. The parser now has a third category — recognised, but touching
neither the text nor the clock — holding exactly two forms: SGR mouse reports
and focus reports. `lastInputAt` is stamped after parsing, only if at least one
element of the chunk counted. Reports still reach the PTY untouched: the TUI
needs them. Two things to keep in mind before widening this. The exemption is
strict by design — a near-miss (wrong parameter count, non-numeric parameter,
another final byte, a report truncated at a chunk boundary) still counts as
input, because a wrong exemption produces a false "free", and a false "free" is
the catastrophic direction. And the renderer independently drops `ESC [ I` /
`ESC [ O` before the IPC send (`public/terminal-manager.js`, in `onData`), so
the focus branch is defence in depth rather than the live path — do not delete
either half on the grounds that the other exists.

**X10 mouse reports were tried here and removed — do not add them back without
first wiring `terminal.onBinary`.** xterm.js sends the DEFAULT (X10) encoding
through `triggerBinaryEvent`, and nothing in this repo subscribes to that
channel, so `ESC [ M` + 3 payload bytes can never arrive on the input path. The
only producer of `ESC [ M` on `onData` is therefore a person: Escape emits
`ESC` alone, then `[`, then `M`. Exempting it meant that typing Escape, `[M`
and up to three more characters left `pending` at 0 on a composer holding real
text — a false "free", the one the guard exists to prevent — and that half an
X10 report held in `state.partial` swallowed the next SGR report and inserted
its remainder as text, freezing the composer until an Enter. Both paths were
safe before the exemption was added. The branch protected an unreachable case
at the cost of a reachable regression.

**Two blind spots the exemption does not close**, both written up in the
"Politeness" section of `docs/automation.md`. xterm.js puts more than reports on
that channel — the OSC colour reply, the XTWINOPS size replies and DA1 —
and those still push the quiet clock (CPR in its DECXCPR form no longer does;
see "Found it — CPR" below); their periodicity is unverified, so
"solicited, therefore one-off" is a reserve rather than a fact. Worse: in the
alternate buffer with mouse tracking off, the wheel becomes arrow keys, and a
bare `ESC [ A` reads as a history recall here, so three notches put `pending` at
3 and mute every trigger for that session until an Enter or a Ctrl+U. That one
predates the report work and is deliberately left alone.

One of them is worth repeating here because it is a **dated measurement, not a
property**: on Claude Code v2.1.258, measured on an isolated PTY with a screen
dump, plain `ESC [ A` and `ESC O A` recall history and fill the composer (the
screen shows `─── History 2/2 ───`), so the model inserts one placeholder for
them; `ESC [ 1;2 A` (Shift+Up), `ESC [ 1;3 A` (Alt+Up) and `ESC [ 1;5 A`
(Ctrl+Up) leave the box empty, so ignoring them is not an undercount *on that
version*. A CLI release giving those chords a meaning would reopen an
undercount — the dangerous direction, since it reads a full composer as free.

**Measuring what actually writes to the input channel.** On JB's machine the
guard still refuses triggers on a composer the user can see is empty, with
`lastInputAt` pushed every ~50–200 ms. A code investigation ruled out every
periodic producer (no `setInterval` in the repo, none in xterm.js, no ConPTY
poll beyond the ~80 ms startup handshake) and the mouse (Claude Code never sends
`ESC [ ?1002h` / `ESC [ ?1003h`, and xterm.js de-duplicates identical motions, so
a resting pointer emits nothing). What remains, unproven, is xterm.js *answering*
queries the CLI emits while redrawing — CPR, DA, DECRQM, OSC replies — or a
sequence whose final byte `applyCsi` does not handle. The activity trace's
`pty.input` probe (`main.js`, in `ipcMain.on('terminal-input')`) settles it by
recording every chunk the renderer sends to the PTY — its length always, its
code points only from the first control character onwards, so a typed chunk
leaves a length and nothing readable:

```bash
SWITCHBOARD_ACTIVITY_TRACE=1 task dev
TRACE=~/.switchboard-dev/activity-trace-*.jsonl

# What arrives, in order. A line with no `cp` was a chunk of printable text —
# the probe records its length only, never its content (docs/activity-trace.md).
jq -r 'select(.cat=="pty.input") | "\(.wall)\t\(.len)\t\(.at // "-")\t\(.cp // "-")"' $TRACE

# Which control sequences dominate — the suspects are all in here
jq -r 'select(.cat=="pty.input" and .cp) | .cp' $TRACE | sort | uniq -c | sort -rn
```

**Corrected — the pointer was never the axis to vary.** The paragraph above
already rules it out on its own terms: Claude Code never turns on motion
tracking and xterm.js de-duplicates identical motion, so a resting pointer
cannot put anything on `pty.input` to begin with. A grid that varies pointer
position measures nothing the CLI's own querying doesn't already explain — the
2026-09-02 measurement that seemed to implicate the pointer (§ above, PR #160)
most likely compared two runs where the CLI's own background querying happened
to differ, not two pointer positions; that confound is exactly why n=1 per
condition couldn't tell the two apart.

**What actually resolved it: arm the trace on a session with nobody at the
keyboard.** The absence of a human, not the pointer, is the control — everything
`pty.input` records in that window is machine-originated by construction. A
340 s trace of two idle sessions this way (2026-09-04) put a number on the
suspects this section used to call unproven: of 2,422 chunks, 1,427 (59%) were
CPR / DECXCPR (`CSI [?] row;col[;page] R`) — the terminal answering a
cursor-position query the CLI issues on its own roughly every 240 ms — against
495 (20%) SGR mouse reports, which PR #160 already excluded correctly and which
were not the cause. `reportLength()` did not recognise CPR, so every one of
those chunks kept resetting the quiet clock, and any session left open on
screen could keep the 3000 ms window from ever opening. See PR #170 (merged
2026-09-04) for the fix and the full breakdown.

One reading pitfall worth flagging for whoever re-runs this: `pty.input`'s `cp`
field is capped at 10 code points (see `docs/activity-trace.md`), so a longer
escape sequence can show up in the trace without its final byte. Classify a
shape from the full chunk or its length, not from a truncated `cp` alone.

The SGR-and-focus exemption above (PR #160) is correct and worth keeping, but it
**cannot** be the cause of this symptom: exempting mouse reports cannot quiet a
channel that carries none, since Claude Code never turns motion tracking on.

**Found it — CPR, fixed 2026-09-04.** A 340 s trace of two idle sessions
(`SWITCHBOARD_ACTIVITY_TRACE`, real machine, nobody at the keyboard) put a
number on the suspects above:

| Shape | Count | out of 2,422 `pty.input` chunks |
|---|---|---|
| CPR / DECXCPR (`CSI [?] row ; col [; page] R`) | 1,427 | 59% |
| SGR mouse (`CSI < b ; x ; y M`/`m`) | 495 | 20% — already excluded, working |
| plain text, no control byte (real typing) | 473 | 20% — real keystrokes, correctly counted |
| DEL / CR | 27 | 1% — real keystrokes |
| OSC, DCS | 0 | not observed on this machine, ever |

CPR alone, arriving roughly every 240 ms, kept `lastInputAt` reassigned
continuously: the 3000 ms quiet window (`DEFAULT_QUIET_MS`) could not open
between two sessions still on screen, whatever the pointer or the CLI's own
busy state were doing. The 2026-09-02 fix above was correct but aimed at 20%
of the traffic; the dominant 59% was untouched, which is why the symptom
outlived it.

`src/main/terminals/composer-state.js`'s `reportLength()` now recognises CPR/DECXCPR the same
way it recognises SGR mouse and focus reports: a dedicated regex bounding
every numeric field (`CPR_PARAMS_RE`), not a bare check on the final byte.
`applyCsi` has no case for final `R` — falls through its default — so before
this fix a CPR chunk pushed the clock but never touched `text`/`cursor`/
`pending`; the defect was confined to the quiet window, not to composer
content. Verified by reading the switch, not by a runtime test: once
`reportLength` claims `R`, `applyCsi` never sees it, so nothing post-fix can
exercise that unreachable case (see `test/composer-state.test.js`).

**"The same way" is an analogy, not the safety argument — the two exemptions
rest on different properties.** What makes `SGR_MOUSE_PARAMS_RE` safe is that
its final bytes (`M`/`m`) only reach `reportLength` on a chunk starting with
`CSI <`, and no keyboard on this machine's key-event handler
(`public/terminal-manager.js`, `attachCustomKeyEventHandler`) or xterm.js's own
`onData` emits `<` as the third byte of a CSI sequence — the prefix is
terminal-report-only by construction, so bounding the numeric fields is
enough. Final `R` has no such prefix to lean on: xterm.js emits bare
`CSI n ; m R` for a *modified F3 keypress* (`xterm.js`, `case 114`:
`ESC+"[1;"+(mod+1)+"R"`, `1;2` through `1;8` for Shift/Alt/Ctrl combinations).
An earlier version of `CPR_PARAMS_RE` made the `?` optional (`\??`), so it
matched that shape too — a real keystroke silently exempted from the quiet
clock, the direction this whole guard exists to prevent, and strictly worse
than the CPR flood it was fixing. Caught before merge by checking a keyboard
source (xterm.js) rather than reasoning by analogy from the mouse case.

The actual safety argument for `CPR_PARAMS_RE`, mandatory `?` included: DECXCPR
(`CSI ? row ; col [; page] R`) is what this terminal answers with, and it is
the *only* shape observed — 24,795 CPR chunks in the 2026-09-04 trace, `?`
present in all 24,795, present in zero of the responses this codebase has ever
seen without it. Requiring the `?` excludes exactly the modified-F3 shape
above and nothing measured. **Residual**: this is a measurement on one
CLI/terminal pairing, not a proof that no terminal ever answers CPR without
`?` (plain DSR-6, `CSI row ; col R`, is a legal *bare* CPR in the DEC standard
— just not one this xterm.js/ConPTY combination has been observed to send).
If a future terminal or `xterm.js` config starts answering bare CPR, this
regex will — correctly, per the "doubt resolves to busy" principle — count
that as a keystroke rather than false-exempt it; the failure mode of being
wrong here is a spurious wait, not a swallowed keypress.

The end-to-end proof — a CPR flood no longer blocking `waitForComposerFree`'s
free condition — lives in `test/composer-state-quiet-window.test.js`, which
reimplements the one-line predicate against fake time rather than importing
`waitForComposerFree`: that function is not exported, and PR #168 edits it
directly, so adding an export here would create an avoidable conflict for a
one-line predicate that composer-state.js's own clock behaviour already
proves.

**DSR, DA1/DA2, DECRPM, window-ops (`t`) — not added, zero occurrences
measured.** The brief that produced this fix asked for all of these as a
matter of course; the trace has none of them, on either the 103 s or the
340 s window, so they are deliberately left out rather than excluded on
reasoning alone — the same conservatism the SGR-params regex already applies
to mouse reports. DECRPM (`CSI ? Pd $ y`) additionally can't be told apart
from a bare final `y` with the current `matchEscape`: the intermediate `$`
byte is consumed but not returned in the match, so distinguishing it would
mean changing `matchEscape`'s return shape, not just adding a param regex —
out of scope for a fix this size. If a future CLI release starts querying any
of these (plausible — Claude Code already probes DECRPM-style modes for
things like synchronized-output support), re-run the trace and treat it the
same way CPR was: measure first, then add the exact shape, never the final
byte alone.

**OSC and DCS replies — parsed differently, and both unmeasured.** OSC
replies (colour query, `10`/`11`) are matched whole by `matchEscape` (kind
`osc`) and, since nothing in `noteUserInput` applies to that kind, push
`lastInputAt` without touching `text`/`pending` — a defect of the same shape
as CPR's, just with zero observed occurrences here. DCS is worse and
structural, not a report-recognition gap: `matchEscape` has no DCS
introducer case, so `ESC P` falls into the generic 2-byte `esc` catch-all,
and everything up to the terminator (`ESC \` or the DECRQSS/XTGETTCAP
payload) is then walked byte-by-byte as literal text — a DCS reply, if one
ever arrived, would be typed into the composer. Not fixed here: zero measured
occurrences, and the fix is a `matchEscape` change (recognising and
discarding a whole DCS sequence), not a `reportLength` addition — a
different, larger piece of work than this PR's scope. **Since #172:**
`matchEscape` returns kind `dcs` for `ESC P` followed by a DCS introducer and
holds an unterminated one back like OSC, so a DCS reply no longer reaches the
composer text; like OSC it still pushes `lastInputAt`. A bare `ESC P` with no
introducer stays a keystroke (Alt+Shift+P).

**`submitted`.** Every result carries it, compared by strict equality, in this
total order — `SUBMITTED_RANK` in `trigger-watcher.js`, exported for any
caller that needs to fold or compare values itself rather than duplicate the
ranking:

| Rank | Value | `SUBMITTED_RANK` |
|---|---|---|
| weakest | `no` | 0 |
| | `assumed` | 1 |
| | `activity` | 2 |
| strongest | `confirmed` | 3 |

- `no` — nothing was written, or it was written and never submitted.
- `assumed` — written, no activity observed afterward; for `/compact`, its effect may also remain unconfirmed at the deadline.
- `activity` — the session was seen busy after our write, but the readback
  below could not rule out interference, or the session was already mid-turn
  the instant we wrote.
- `confirmed` — for `/compact`, a new manual boundary observed after its Enter (see "Compaction evidence"); for other commands, the composer was read back empty right after our own Enter,
  the session was **not** already busy when we wrote, and a turn was
  independently observed in the same verify window. All three, checked on the
  first attempt only — a retry never yields `confirmed`.

`weakestSubmitted(a, b)` returns whichever of `a`/`b` has the lower
`SUBMITTED_RANK` (`<=`, so it is stable when both sides tie). Anyone adding a
fifth value must give it a rank in this same table before touching the
constant — every fold in this file (`chainSubmitted`, the per-step
classification below) goes through `SUBMITTED_RANK`, not through hand-written
`if`/`else` on the string values, specifically so this table is the one place
that has to change.

A chain reports the **weakest** of its steps (`weakestSubmitted`), because the
field exists to stop a transport overstating what it saw. This is the
top-level field's whole job, unchanged by the per-step field below: it existed
first, a production consumer (the harness) already reads it. The fold is
unchanged; `/compact` now requires effect evidence to contribute `confirmed`.

### Per-step `submitted` (2026-09-05)

Every entry in a chain result's `steps[]` now carries its own `submitted`,
classified by `classifySubmitted(composerConfirmed, sawBusy)` — the same
function `chainSubmitted`'s fold uses, so a step's own field and its
contribution to the chain-level fold can never read the classification
differently. **The motivating gap**: a chain whose last step is the one that
matters (a `/compact` → resume chain, where the resume prompt is the payload
a caller actually needs delivered) reports only the chain's weakest value at
the top level. A caller asking "was the *last* step confirmed?" could not
previously distinguish "the last step was weak" from "an earlier step was
weak and the last one was fine" — both fold to the same top-level value. See
`test/trigger-watcher.test.js`, "chain per-step submitted: a confirmed step
and a non-confirmed step in the same chain each keep their own value", for
the case this closes: step 0 genuinely `confirmed`, step 1 only `assumed`,
top level (correctly, unchanged) `assumed` — invisible at the top level, and
now explicit in `steps[1].submitted`.

**A step refused before it ever reached `submitToPty`** — today, that means a
composer that never frees within the step's own deadline — still gets a
`steps[]` entry, with `submitted: "no"` and `submit_retries: 0`: nothing was
written, so no other value would be honest. This is a **narrowing**, not a new
category: before this, such a step had no `steps[]` entry at all (see
`docs/automation.md`, "`waited_ms` / `total_waited_ms`" for the exception list
this moves one item out of). Two related refusal shapes inside the same loop
— the session having exited, and the global deadline firing — are deliberately
**not** given a `steps[]` entry: both are checked before `stepSentAt` is even
assigned for that step (`trigger-watcher.js`, top of the chain loop body), so
there is no per-step wait or per-step anything yet to attribute; adding an
entry there would mean inventing a `sent_at`/`waited_ms` for a step the code
never actually started working on, which is a different, larger claim than
"this step was refused a write." Not extended to the single-`command` path's
own analogous refusals (target guard, composer never free, session not found)
either — that path has no `steps[]` to begin with; its own `submitted: "no"`
at the top level already says exactly this.

### Why the top value used to be `activity`, and no longer is

Between the incident below and this section, `confirmed` was emitted whenever
busy was observed after a write (see history), then removed entirely once that
was shown to lie (`pollForBusyObserved` is a level probe: a session already
mid-turn when the trigger fires satisfies it in milliseconds, with a turn the
write did not cause — see `test/trigger-watcher.test.js`, "a session already
busy before our write never reports confirmed"). Removing it outright broke a
downstream contract: `harness/cmd/harness/compact.go`'s guard releases on
`DeliveryConfirmed` in seconds and otherwise falls back to a 2-hour ceiling, so
with `confirmed` gone every chain fell back to that ceiling. `confirmed` is
therefore back, on a stricter footing.

### What `confirmed` checks, and why composer-emptiness alone is not enough

`submitWithVerify` (`trigger-watcher.js`) reads the composer back
unconditionally after every write — never skipped because activity was seen,
which is exactly the inversion this module used to make. But an empty reading
by itself proves less than it looks like it does: `src/main/terminals/composer-state.js` is fed
**only** from bytes the renderer sends (see "Politeness" above) — this
module's own writes go straight to the PTY and are invisible to that model. So
"the composer reads empty after our write" only rules out a *human's*
unsubmitted sentence being visible at that instant; it says nothing about
whether the CLI actually consumed what we ourselves just wrote, since the
model never knew that text existed in the first place. Proven by
`test/trigger-watcher.test.js`, the "chain confirmed fold" pair: a step whose
composer is genuinely undisturbed reads exactly the same as a step nobody
observes at all — the reading is vacuous unless something independent anchors
it.

`confirmed` therefore requires **two more things**, both cheap to state and
each closing a concrete gap:

1. **The session must not already have been busy when we wrote.** A session
   mid-turn can swallow or queue injected text with the composer model none
   the wiser — it never saw the text land, so it cannot show it stuck. This is
   the exact shape of the field incident: a chain step written 9.2 s into a
   still-running prior turn read back "confirmed" and the CLI never actually
   submitted it; a human had to press Enter four minutes later. Sampling
   `ctx.isSessionBusy` **before** the write and disqualifying `confirmed`
   outright when it is `true` closes this — not by claiming proof, but by
   refusing to claim one where none exists. (This is a *gate*, not the
   discredited pattern above: it can only prevent a false `confirmed`, never
   produce one.) It closes the incident's own shape — a write landing mid-turn
   — not the broader causality gap; see "What `confirmed` still does not
   claim" below for what is left open.
2. **A turn must still be independently observed** (the existing busy-rise
   poll). Composer-emptiness on its own cannot distinguish "genuinely
   unwritten" from "written, but nothing downstream ever reacts to it" — a
   turn starting is what anchors the reading to something the CLI actually
   did. See `test/trigger-watcher.test.js`, "chain 'confirmed' fold: one
   step composer readback is inconclusive" for the case where a fully-observed
   chain step still cannot reach `confirmed` because the composer reading
   was not clean.
3. **Busy must not have been observed anywhere between the text write and the
   Enter write either** (`midBusy`, `delayWithBusyPoll`/`submitToPty`/
   `submitWithVerify`, added 2026-09-04, corrected same day). Gate 1 samples
   once, before `submitToPty` is even called; there is a second gap it does
   not cover — between the text landing and the discrete Enter that follows
   it `DEFAULT_SUBMIT_ENTER_DELAY_MS` (50ms production default) later. Busy
   observed anywhere in that gap cannot be caused by an Enter that has not
   been written yet.

   **First version of this gate sampled once, at the start of that gap** (t=0,
   right after the text write) instead of across it — found the same day, by
   review, to miss a busy that rises and falls entirely inside the window: 25ms
   after the text, 25ms before the Enter, satisfies the exact causal violation
   this gate exists to catch and still read `confirmed`. Invisible to every
   test in the suite for a structural reason, not bad luck: `SWITCHBOARD_SUBMIT_
   ENTER_DELAY_MS` is forced to 1ms at the top of `test/trigger-watcher.test.js`
   for speed, so the window this gate polls is ~1ms wide in every test that
   predates the fix — no room for "start" and "middle" to differ. Fixed by
   polling continuously (`delayWithBusyPoll`, `MID_BUSY_POLL_INTERVAL_MS` =
   5ms) for the whole delay rather than sampling once, true if busy was seen at
   ANY point in the window — chosen over sampling once at the *end* of the
   delay instead, because a busy that rises and falls before the Enter is
   still a real, causally-disqualifying case, and sampling only the end would
   miss exactly that one. Cost: negligible — the total wait is still bounded to
   exactly the configured delay, polling only changes what happens during it,
   not how long it lasts. Proven in `test/trigger-watcher.test.js`, "submitted:
   busy asserted mid-window (not at the text write itself) between text and
   Enter must still gate confirmed" — deliberately run at a realistic delay
   (50ms, overridden per-test), not the suite's 1ms default, since 1ms cannot
   exhibit the gap either version of this gate closes or misses.

   Same shape as gate 1 either way: a gate, not a proof: it can only withhold a
   `confirmed` it cannot back up, never manufacture one. **This gate is not
   shown to be the mechanism behind any real incident** — it is a distinct,
   mutation-proven gap, constructed independently of the settle-window finding
   below, and kept because it closes a real hole, not because it explains the
   field data. **Scope: both the single-`command` path and the chain path**,
   not chain-only — `submitToPty`/`submitWithVerify` are the same function
   called from both (the single-`command` path and the chain loop of
`processTriggerFile`); a bare, non-chain
   trigger runs the identical race. Proven in `test/trigger-watcher.test.js`,
   "submitted: busy observed between a step's text write and its own Enter
   must not confirm it, on a bare command (no chain)". This is unlike the
   settle-window gate below, which is chain-only by construction
   (single-command triggers never call `waitForBusyFall`).

**`waitForBusyFall`'s settle window** (`SWITCHBOARD_BUSY_FALL_SETTLE_MS`,
300 ms default, added 2026-09-04) closes a related but distinct gap, one step
earlier in a chain, and **is the one tied to real incidents by measurement**.
Before this, a single `busy=false` sample was enough for `waitForBusyFall` to
declare the previous step's turn over and write the next step. A command's own
tail activity — `/compact` still rendering its summary after the turn
nominally ends — can produce a brief `busy` `false`-then-`true` flicker;
exiting on the first `false` let the next step get written inside that
flicker, and the re-assertion of `busy` then landed inside *that* step's own
verify window, read as its own confirmation.

A competing hypothesis was raised alongside this one: that `isSessionBusy`
never reads true during compaction at all, and the write goes through because
the (unrelated) composer-emptiness check sees a box that looks the same
whether idle or compacting. Measurement rules this out: across the 5 real
`/compact`→resume results on disk that carry this shape
(`triggers/processed/{a9a051cd,9151d9f2,45666e69,88f23bd1,b82f5f80}*.result.json`),
every one of them shows `submit_retries: 0` on the resume step. Had busy never
been observed at all in that step's own verify window, `submitWithVerify`
would have taken the retry branch (`submit_retries: 1`) — see `pollForBusyObserved`'s
"nothing observed" path above. It did not, on any of the five: busy was seen,
with a `waited_ms` of 0 (4 of 5, busy already true at the first poll tick) or 109 ms
(1 of 5, `b82f5f80`, caught one poll tick later) after that step's own Enter.
Busy is not absent during compaction; it reasserts fast enough after the
previous step's fall that every measured occurrence lands inside a single
`IDLE_POLL_INTERVAL` (100 ms) of the next step's own write — well inside the
300 ms settle window. Requiring `busy` to read `false` continuously for that
window before `waitForBusyFall` resolves closes every measured occurrence.
Cost: every non-final chain step now waits at least the settle window before
the next step is written, including the previously-instant "busy never rose"
case — single-command triggers never call `waitForBusyFall` and are
unaffected. Proven in `test/trigger-watcher.test.js`, `chain "confirmed" false
positive: a busy blip right after step 0's turn must not be attributed to step 1`.
Its own invariant — idle must be *continuous* for the settle window, not just
"some false sample happened a while ago, regardless of what busy did since" —
is a separate line (`idleSince = null` on every re-assertion) with its own
test, `waitForBusyFall settle window: busy that keeps reasserting must never
let a step be written mid-activity`; deleting that one line leaves 98/98 other
tests green, so it needed a schedule built specifically to exercise it
(continuous 200ms-on/200ms-off oscillation, never a 300ms-continuous idle
window).

**A second cost, not just latency: the settle window can turn an existing
success into a `chain timeout`.** `waitForBusyFall`'s deadline check runs
before its settle check (`waitForBusyFall` in `trigger-watcher.js`), so a settle window that
starts but has not finished continuously when a step's own `timeout_ms`
arrives resolves as `timedOut`, never as the success it would have been
pre-settle-window. A turn ending with less than `settleMs` (300ms default) of
margin before its own deadline now fails where it used to succeed. Chosen
trade-off: **document this, do not make the settle window additive to the
deadline.** The one real caller measured — the harness's auto-compaction guard
— chains steps in the hundreds of *seconds*; a few hundred ms of margin is not
its regime, and making the window additive would silently change what
`timeout_ms` means for every caller, including ones already calibrated against
the old, single-sample behavior. Revisit if a caller with a genuinely tight
per-step margin turns up. Proven in `test/trigger-watcher.test.js`,
`waitForBusyFall settle window: a turn finishing with too little margin before
its own deadline now times out (documented trade-off, not a bug)`.

**Scope, corrected**: the settle window applies to `waitForBusyFall` alone,
reached only from the chain path's non-final-step branch — single-`command`
triggers are unaffected. This does **not** hold for the `midBusy` gate above
(point 3): `submitToPty`/`submitWithVerify` are shared by both the
single-command call site and the chain call site, so `midBusy` narrows
`confirmed` on both, not chain-only.

Not established at the byte level, and not to be read as more certain than it
is: that the busy reassertion in the real incidents specifically *is*
`/compact`'s own tail activity rather than some other cause with the same
timing signature. Debug/activity-trace was off for all five captures; nothing
recorded what the CLI actually wrote to the terminal in that window. The
`submit_retries: 0` argument above rules out "busy absent throughout", not
"busy present but for an entirely different, coincidentally-timed reason".

**Direct on-screen confirmation, from one of the field incidents**: the target
session's own composer held the unsubmitted resume text, visibly, for
35 minutes, until a human pressed Enter. This confirms the text *was* written
— `submitToPty` never fails silently to write — and settles nothing about
`isSessionBusy`'s behavior; it is independent evidence, not a replacement for
the `submit_retries: 0` argument above. It does retire a DIFFERENT, weaker
argument that was floated and should not be reused: "the resume text never
appears in the target's transcript, therefore it was never written." An
unsubmitted composer is invisible to a transcript by construction — "never
typed" and "typed, not submitted" produce the identical transcript (nothing),
so transcript absence cannot distinguish them and was never a valid basis for
either hypothesis.

### `waitForBusyFall` waits for the rise too (2026-09-05)

The settle window above (`SWITCHBOARD_BUSY_FALL_SETTLE_MS`) closed the gap
where a `false` sample right after a real fall could be a tail-activity
flicker rather than the genuine end of a turn. It did not close a distinct,
earlier gap: `waitForBusyFall` started with `idleSince = null` and no memory
of ever having seen `busy = true` at all. If `ctx.isSessionBusy()` was still
`false` at the moment `waitForBusyFall` began polling — because
`submitWithVerify`'s own busy-observe window (and its one Enter retry, up to
`2 x SWITCHBOARD_SUBMIT_VERIFY_MS` together) had already elapsed without the
CLI's busy flag flipping — a single settle window of continuous `false` was
enough to declare "the previous turn is over", when it had never started.
The next chain step then got written into a session that was mid-turn or
about to become one.

**Field incident**: a `/compact` chain step whose `compactMetadata` recorded
137s of real compaction work had its next chain step written ~260ms after
compaction started — nowhere near enough time for that work to have finished,
because it never had to: the busy flag simply hadn't flipped true yet when
`waitForBusyFall`'s settle window elapsed. A second, independently-observed
instance (0.0.64) showed the same shape from the other side: `/compact`'s own
step recorded `waited_ms: 91450` (a genuine 91s turn, correctly awaited), but
the very next step recorded `submit_retries: 1` and its Enter — including the
retry's own bare `\r` — was absorbed as a newline rather than a submit; a
human found the composer holding the text plus two newlines, unsubmitted,
~3h40 later. Both incidents are consistent with the same root cause:
`waitForBusyFall` treating "busy has not yet been observed for this turn" as
indistinguishable from "the turn already ended".

**Fix**: `waitForBusyFall` now tracks `hasRisen`, set the first time
`ctx.isSessionBusy()` reads `true` since the call began. The settle-based
fall detection (unchanged) only runs once `hasRisen` is true. Before that, a
new bound — `getBusyRiseWaitMs()`, `SWITCHBOARD_BUSY_RISE_WAIT_MS`, defaulting
to `getSubmitVerifyMs()` (itself `SWITCHBOARD_SUBMIT_VERIFY_MS` /
`BUSY_OBSERVE_TIMEOUT_MS`, 2000ms) — governs how long to wait for a rise
before giving up. A session already busy when `waitForBusyFall` is called
satisfies the rise on the very first tick, so that path (the overwhelming
majority of chain steps, whose auto-turn rises within tens of ms) is
unchanged.

**Why the bound reuses `getSubmitVerifyMs()` rather than a new number**:
`submitWithVerify` already spends up to two of these windows (initial attempt
+ one Enter retry) looking for the exact same signal — busy flipping true
after a write — before giving up and letting the chain proceed regardless.
Extending the same, already-calibrated tolerance by one more window-length,
once, before `waitForBusyFall` gives up in turn, is the smallest change
consistent with what the code already asserts about how long this signal can
legitimately take to appear. No field measurement pins down exactly how long
a `/compact`'s busy flag can lag its own start, so this is a reasoned choice,
not a measured one — kept independently configurable
(`SWITCHBOARD_BUSY_RISE_WAIT_MS`) for a caller that needs the two windows to
diverge, read live at call time like every other threshold in this file, not
captured at import.

**Not an error**: a rise that never arrives within the bound resolves exactly
as `waitForBusyFall` always has when a turn is never observed — success, "turn
never observed", not `timedOut` and not `chain timeout`. A step's command can
legitimately produce nothing this transport can see (see the existing
"instant-reply" path in `submitWithVerify`); the bound exists so a genuinely
silent step does not hang the chain until its own `timeout_ms`, not to turn
silence into a failure.

**Interaction with `deadlineMs`, unchanged**: the deadline check still runs
first in `waitForBusyFall`'s poll loop, strictly before both the rise-wait
bound and the settle check — the same priority order documented above for the
settle window alone. The rise-wait bound therefore cannot itself convert a
step that previously succeeded into a `chain timeout` by outliving the
deadline check; a step whose deadline arrives while still waiting for a rise
times out exactly as it would have waiting for a fall. It *can*, in principle,
make a step that used to resolve near-instantly (the old "never rose, settle
straight away" path) now cost up to the rise-wait bound before resolving —
a real, if small (default: at most one `SWITCHBOARD_SUBMIT_VERIFY_MS` window),
cost increase for that specific case, worth knowing if a caller's per-step
`timeout_ms` was calibrated tightly against the old, faster "never observed"
latency.

Proven in `test/trigger-watcher.test.js`: `waitForBusyFall waits for the
rise: a busy flag that lags a genuine multi-second turn must not be read as
"already over"` (the field incident's shape, confirmed red against the
pre-fix code before the fix landed); `waitForBusyFall rise-wait bound: a
command with no observable turn is not an error, just "never observed"`
(the bound is not a failure mode); `waitForBusyFall regression: a session
already busy when the call begins must still wait for the eventual fall`
(the already-busy fast path is unchanged); and `waitForBusyFall settle window
still applies once a rise is observed (unchanged by the rise-wait bound)`
(the pre-existing settle/`idleSince` invariant still holds once `hasRisen`
is true). The two pre-existing settle-window spec tests above — including
the documented deadline-vs-settle trade-off — remain green unmodified.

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

For `/compact`, result confirmation now requires effect evidence rather than
generic activity. `written`, `turn_observed`, `compaction_observed`,
`steps_written` and `steps_with_turn_observed` are additive fields documented
under "Compaction evidence". A failed compact is recorded as written, excluded
from `steps_completed`, and stops the chain; `submitted` retains its existing
four-value scale.

Drop a file at `SWITCHBOARD_TRIGGERS_DIR/<uuid>.json` (default `~/.switchboard/triggers/`):

```json
{
  "sessionId": "abc-123-def",
  "command": "/compact",
  "wait": "idle",
  "timeout_ms": 120000
}
```

Fields:
- `sessionId` — must match a key in `activeSessions` (`main.js`), or reach a tab or remote target through the paths in "Re-keyed sessions" and "Remote socket targets"
- `key` — `"escape"` only; see "Escape key trigger". Mutually exclusive with `command`, `chain` and `wait`.
- `command` — written to the PTY, then Enter is sent as a SEPARATE write (discrete submit; a `\r` concatenated onto the text can be absorbed by the composer). Mutually exclusive with `chain`.
- `chain` — array of up to 20 `{command, ...}` steps (`MAX_CHAIN_LENGTH`), injected sequentially; each step's submission is verified (busy-rise) with one bare-Enter retry before the next step is sent. Mutually exclusive with `command`; exactly one of the two is required.
- `wait` — `"none"` (default) | `"idle"`.  `"idle"` polls `isSessionBusy` every 100 ms until the session goes idle or the timeout fires.
- `timeout_ms` — optional positive integer, ≤ 600 000 ms.  Overrides both the env var and the default for this trigger only.  On invalid value → `{ok:false, error:"invalid timeout_ms"}`, semaphore released, no PTY write.
- `expectedCwd` — optional. See "Target guard" below.

**Timeout precedence**: per-trigger `timeout_ms` > `SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS` env var > compiled default (300 000 ms).

Result written to `SWITCHBOARD_TRIGGERS_DIR/processed/<uuid>.result.json`:

```json
{ "ok": true,  "wrote": true, "submitted": "activity", "sessionId": "...", "command": "...", "sent_at": "...", "waited_ms": 320, "steps_total": 1 }
{ "ok": false, "wrote": false, "submitted": "no", "error": "not sent", "reason": "timeout waiting for idle; nothing was written", "sessionId": "...", "steps_total": 1 }
```

A `chain` result also carries `steps` and `total_waited_ms` — see
`docs/automation.md` ("Triggers") for both `waited_ms` (the single-`command`
path) and `total_waited_ms`'s exact definitions, and the two evident gaps
found and fixed while writing them down (2026-09-04): each chain step's own
politeness wait now counts toward that step's own `waited_ms`, not only
toward the chain total; and the single-`command` path's `waited_ms` now
includes the submit-verification poll (and its retry, if one fired), which it
previously left out entirely.

### `steps_total`

Every result carries `steps_total`: the number of steps of the chain **as
written in the trigger file**, not the number that ran. A single-`command`
trigger is a chain of one and reports `1`. It is injected in `writeResult()`
itself, next to the `submitted` default, so every path through
`processTriggerFile()` — success, validation refusal, timeout, internal error —
emits it and no consumer has to special-case its absence. A trigger rejected
before its shape is readable (unparseable JSON, oversized file, `command` and
`chain` both present) reports `0`: no chain could be read from it.

**Added 2026-09-06 (issue #193), strictly additive.** No existing field changed
name, type or meaning, and no `error` value was added, removed or repurposed —
in particular `"not sent"` still means nothing left the watcher, and
`"chain timeout"` still means at least one step did. The result file is a
published interface: the trigger watcher ships in released builds and we are
not its only users, so a consumer that ignores unknown JSON fields sees no
change at all.

Why it exists: to redeliver the steps of a chain that never went out, a
consumer has to know how long the chain was. Without this field it had to
retain the chain it authored across the whole wait — up to five minutes, and
across its own restarts. When it could not, the result was undecidable:
`steps: [{idx: 0}]` reads identically whether the chain had one step or four.
Measured case, trigger `c3f7a91e-5b4d-4e28-9a16-7d0e2f8b4a63` (2026-09-05):
chain `/compact` then a resume prompt, `waitForBusyFall` consumed the full
300 s because a subagent held the CLI busy, step 1 was never written, and the
session was left compacted with no resume instruction.

**Reading it: the asymmetry that costs time to work out.** On a wait timeout,
the step that *was* written but whose wait never completed is pushed into
`steps[]` and is *not* counted in `steps_completed`. So for a truncated chain:

- `steps_completed` counts steps whose wait completed — it is **not** the
  index the tail resumes from;
- an entry is a step the loop **reached**, not necessarily one it wrote: the
  politeness refusal at the top of the loop body pushes an entry with
  `submitted: "no"` and nothing written. That value is set nowhere else on a
  step — every other push takes it from `classifySubmitted()`, which returns
  `assumed` at weakest — so **`submitted: "no"` on a step entry is exactly "not
  written"**;
- `max(steps[].idx)` is the last step the loop reached, and is the last step
  *sent* only when that entry's `submitted` is not `"no"`;
- **the unsent tail is `max(steps[].idx) + 1 .. steps_total - 1`, or
  `max(steps[].idx) .. steps_total - 1` when the last entry reads
  `submitted: "no"`.** Reading it the first way in every case drops a step that
  was never written — a resume prompt held back by politeness is precisely the
  loss this field exists to prevent.

In the measured case above, `steps_completed: 0` with one entry in `steps[]`:
step 0 had gone out. Deriving the tail from `steps_completed` would have
re-sent `/compact` a second time.

When there is no step to take a `max` over, the whole chain —
`0 .. steps_total - 1` — is the tail. Two shapes reach that state and they do
not look alike: a chain refused during its initial idle wait carries
`steps: []` with `steps_completed: 0`, whereas a refusal that never got as far
as the chain loop (`session not found`, `target process not running`, a shape
validation error) carries **no `steps` key at all**. Read it as
`(result.steps || []).length === 0`, not as `result.steps.length === 0`.

Trigger file is **deleted** after processing (success or failure).

### `wrote`

Added 2026-10-25 (#787). Every result carries a boolean `wrote`: false only
when no byte reached the local PTY or remote socket, true when any byte may
have reached it. It is independent of `submitted`; `written` still means a
complete text-plus-Enter pair.

`processTriggerFile()` initializes `writeAttempted = false`, and `writeResult()`
uses it when `wrote` is absent, next to the `submitted` default. Set it to true
before each of the four write-capable calls: `processRemoteTrigger`,
`delivery.writeKey`, and the single-command and chain `submitWithVerify`.
Setting it before the call preserves uncertainty when a write throws; setting
it after a call returns would incorrectly permit a retry after possible bytes.

`deliveryFailure` overrides the flag using `anyBytes`: the current step's
`text_written` or an earlier step's `text_written` / `written`. This proves
zero bytes for a refusal before the first write, while retaining earlier
chain writes. `enter_written` implies `text_written`, so no extra Enter term
is needed. Remote lookup, cwd and other pre-send refusals explicitly set
`wrote: false`; send failures use `!!result.maybeWritten`. Remote success
and exceptions retain the conservative true default.

### Removing the entry

Every ordinary result passes the namespace publication decision. The guard
runs before all old validation/effect paths and owns direct marker recovery;
see "Shared result namespace" above. Journal/guard/publication failures retain
the input and schedule an ordered-query retry, without a generic result.

After admission, ordinary processing exceptions still produce
`{ok:false,error:'internal error: …',internal:true}` through `writeResult`.
Publication failures propagate to the guarded catch and cannot be translated
into a second candidate result. Broken backstop loggers are swallowed by
`safeLogError`. Poll loops reject deferred callback exceptions to that catch.

Input cleanup follows successful publication, never a finally branch. A
matching replay uses immutable journal bytes. A different request is archived
as a conflict. An interrupted pending effect is reconciled or refused; retry
does not run it again. Benign cleanup ENOENT is accepted. Other cleanup errors
are logged and retried using the saved outcome. Unsafe/unreadable input has no
consumed claim, so replacing it with a stable regular file may later admit it.

`processed/` has no automatic pruning policy. Manually removing a result
does not remove its data-directory-lifetime ownership tombstone.

## Invariants

- **Never throws out of the watcher callback** — ordinary processing errors produce guarded terminal results; guard/publication errors retain input without a fallback. Dispatch logs through a safe backstop.
- **Poll loops must reject, not throw** — `waitForComposerFree`, `pollForBusyObserved`, `waitForBusyFall` and `waitForIdle` all share `pollLoop()`, which converts a throw from *any* tick (including the ones run from inside `setTimeout`, not just the first synchronous one) into that promise's rejection. Without this, a throw on a deferred tick has no `try`/`catch` above it — see "Removing the entry".
- **Publication failures stop cleanup** — `writeResult()` propagates journal/filesystem errors to the retained-input catch. No generic fallback can overwrite an acknowledged outcome.
- **A broken `ctx.log` cannot crash the process from either backstop** — the generic catch's own log line and `dispatch()`'s own `.catch()` log line are both `safeLogError()`-guarded. An unguarded log call throwing there would otherwise become an `unhandledRejection`, which terminates the process by default under Node — see "Removing the entry".
- **Deduplication via `inFlight` Set** — noisy `rename` events for the same file (common on Linux inotify) are coalesced; a file is processed at most once per appearance.
- **A consumed effect never runs twice** — pending and completed writer ownership survives process restart and processed-file removal. Timers retry publication or reconciliation, not input effects.
- **`accessSync` guard** — the `rename` event fires both on file creation and deletion; the existence check prevents processing a deletion event.
- **Directories ignored** — non-`*.json` filenames and any name containing `/` or `path.sep` are skipped.
- **Invalid `timeout_ms` releases the semaphore** — validation happens before the session look-up and before any wait (only the same-session FIFO precedes it); a bad value produces a result file and returns at once, so its `MAX_INFLIGHT` slot is freed immediately.

## Non-obvious behaviors

- **OSC-title-based busy detection**: `session._cliBusy` is set to `true` by the OSC 0 handler in `main.js` when `classifyTitleActivity()` reads the title as a spinner frame, and back to `false` when the ✳ idle char (U+2733) appears.  The glyph set is not fixed — see `.ai/contexts/ipc-bridge.md`, "The OSC 0 title is the primary busy channel".  The trigger watcher reuses this flag directly via `isSessionBusy`.
- **Politeness is not `wait`** — `wait` is about the CLI being busy; the politeness guard is about the human's composer.  `wait:"none"` still cannot write over typed input.
- **`wait:"none"` sends even if busy** — it is the caller's responsibility to choose the right wait strategy. The harness should use `"idle"` for `/compact` to avoid injecting into a mid-response stream.
- **Timeout env var for tests** — `SWITCHBOARD_TRIGGER_IDLE_TIMEOUT_MS` lets tests use a 200 ms timeout instead of the 300 s default, making the idle-timeout test fast.
- **`persistent: true` on `fs.watch`** — the watcher keeps the Node event loop alive, matching the pattern of all other persistent watchers in `main.js` (projects watcher, subagent watcher).

## Target guard (`expectedCwd`)

**The incident this closes.** An auto-compaction trigger named the session of
a *different* agent — the writer chose its target by taking the session whose
transcript had the most recent `ModTime`, across every project, which is a
race: another session writing at the same instant is addressed instead. That
correction belongs in the writer (in progress, tracked as harness card #85);
what belongs here is a check the transport itself can make before it types
anything, because a valid `sessionId` naming an open session is otherwise
indistinguishable from a stale or racy one.

**The field.** `expectedCwd` (optional, string) is what the writer believes
the target session's cwd to be. It is compared against `sessionEntry.cwd` —
`session.cwd` in `main.js` (the PTY's actual spawn cwd, set at session
creation; see the comment above `spawnCwd`'s declaration in `open-terminal`),
surfaced through `getPtyForSession` in `trigger-context.js`. This is an
extension of `ctx`: before this field, `getPtyForSession` returned only
`{ ptyProcess }`.

**Why cwd, and why the PTY's spawn cwd rather than `projectPath`.** The field
exists to catch exactly the shape of the incident: two agents, two sessions,
open in two different folders (typically two worktrees of the same repo).
`session.projectPath` is the *collapsed* project root — the same for every
worktree of one repo — so it cannot tell two such sessions apart; it is
literally useless for the case that motivated this guard. `session.cwd`
(`spawnCwd`) is the directory the CLI process actually runs in, which does
differ between worktrees. Two sessions open in the *same* folder remain
indistinguishable by this field — stated in `docs/automation.md` so a reader
does not credit it with more than it does.

**Comparison: `normalizeCwd()` in `trigger-watcher.js`.** Both sides go
through it before `!==`. It folds: separator style (`path.normalize`,
platform-aware), a trailing separator (except a bare root), the `\\?\` and
`\\?\UNC\` long-path prefixes, and — on Windows only — case (NTFS/ReFS are
case-insensitive; POSIX is left case-sensitive, matching ext4). The bare-root
exemption checks `n !== path.sep` rather than a length threshold: a length
guard degrades silently the moment `path.sep` is a single character, which it
always is on every platform this runs on, so a POSIX/UNC-style root would
otherwise be one edit away from being stripped down to `""`. It does
**not** fold: 8.3 short names (`JEAN-B~1`) against their long form, a
substituted drive (`subst`) against its real target, or a junction/symlink
against the real folder it points at — two spellings of the same real
directory in any of those three shapes read as a mismatch. Returns `null` for
anything that is not a usable non-empty string, which is also the "nothing to
compare" signal the guard's indeterminate branch reads.

**Three outcomes, and how a reader tells them apart without parsing text.**
The result of a refusal carries a boolean set only on its own path — the same
pattern `internal: true` uses elsewhere in this file — so a reader checks a
key, never a substring of `reason`:

| Outcome | `ok` | `targetMismatch` | `targetCwdUnknown` |
|---|---|---|---|
| absent, or present and concordant | (trigger proceeds normally) | — | — |
| present, discordant | `false` | `true` | — |
| present, target cwd indeterminate | `false` | — | `true` |

Both refusal shapes also carry `expectedCwd` (the raw declared value) and
`observedCwd` (the raw session cwd, or `null` when unknown) — the field
neither side could otherwise read back, since the trigger file that carried
`expectedCwd` is deleted like every other trigger (see "Removing the entry").
Without echoing it in the result, only the transport's own log line records
what was declared. Both refusals write `error: "not sent"` (the whole
contract's "nothing was written" value) with the detail in `reason`.

**Fails closed.** An `expectedCwd` the guard cannot check is refused exactly
like one that disagrees — never waved through. This is the failure mode the
guard exists to close: a session whose registry entry is not yet populated,
or a `ctx` that predates the `cwd` field, must not silently degrade back to
"any valid sessionId is trusted", which is the exact hole this guard closes.

**Where it runs.** Right after the session lookup and liveness pre-flight
(step 4), before either the single-`command` or the `chain` path — one check
per trigger file, not per chain step, so a chain refused here reports no
`steps` and no `partial` at all, the same shape as "session not found".
Malformed `expectedCwd` (present, not a non-empty string) is refused earlier
still, in shape validation (3c), before the session lookup — the same
ordering `wait` and `timeout_ms` already use.

**Unconditionally backward-compatible.** No `expectedCwd` in the trigger means the
guard block is never entered; behaviour is byte-for-byte what it was before
this field existed. A `ctx.getPtyForSession` that still returns bare
`{ ptyProcess }` (an older or a test-only `ctx`) reads as `cwd: undefined`,
which is the indeterminate case — refused only when `expectedCwd` is present,
otherwise never consulted.

Tests: `test/trigger-watcher.test.js` ("Target guard" section) and
`test/trigger-context.test.js` (the `cwd` passthrough);
`test/main-wiring-source-check.test.js` checks `main.js` still builds the
session literal with `cwd: spawnCwd` (source-only, proves nothing at
runtime).

### midBusy gate test precondition

**Symptom (issue #195)**: `test/trigger-watcher.test.js` — "submitted: busy
observed between a step's text write and its own Enter must not confirm it
(midBusy gate)" — failed intermittently on a loaded machine, always on its own
precondition assertion (`steps[1].waited_ms === 0`), never on the gate
behaviour it exists to test. Green on CI and on an idle machine every time.

**Root cause**: `pollForBusyObserved()` samples `Date.now()` twice —
`start` before the poll loop begins, `now` on the loop's first tick — with no
`await` between them (the whole span is a handful of synchronous statements).
The old test asserted `now - start === 0` as proof that step 1's busy state
was already true on its very first poll. That arithmetic is not guaranteed:
under real thread preemption or a GC pause landing between those two
statements, the delta can read `1` (or more) even though zero meaningful
"waiting" occurred — a measurement artefact of wall-clock precision, not a
logic race in `trigger-watcher.js`. Confirmed by directly injecting a 2-3ms
spin between the two `Date.now()` calls in a scratch copy of
`pollForBusyObserved`: reproduces the exact reported assertion, same message,
same line, only the numeric delta differs (`2 !== 0` / `3 !== 0` vs the
reported `1 !== 0`). Reverted after confirming; not part of the shipped fix.
Deliberate CPU oversubscription on sibling processes (up to 52 busy-loops on
an 8-core machine, 100 runs total) did **not** reproduce it — this class of
jitter needs a pause landing in a specific few-statement window, which
external CPU contention alone does not reliably produce.

**Fix**: stopped inferring the precondition from a clock delta. The test's
`isSessionBusy` fake now records the boolean it returns on the first call
made after step 1's text is written (`firstBusyReadAfterStep1Text`), and the
precondition assertion checks that value directly. This relies only on JS's
single-threaded, synchronous call ordering — write-then-poll is guaranteed to
happen in that order by the language, never by timing — so no amount of
scheduler jitter can change what gets recorded, only how long it takes to get
there. `steps[1].waited_ms` was dropped from the precondition assertions,
`steps[1].submit_retries === 0` was kept (it depends only on the `sawBusy`
boolean, never flaky).

**Gate coverage gap found and closed in the same pass**: the existing
`assert.notEqual(result.submitted, 'confirmed', ...)` checks the whole
chain's folded value (`weakestSubmitted` takes the minimum rank across
steps). Mutating `submitWithVerify`'s `midBusy === false` to `midBusy ===
true` flips step 1's `composerConfirmed` to `true` as expected, but it also
flips step 0's (whose own `midBusy` is legitimately `false`) to `false` — and
the fold's minimum reports `'activity'` for the whole chain regardless,
silently passing. Added `assert.notEqual(result.steps[1].submitted,
'confirmed', ...)` on the step's own field, which the fold cannot mask.
Verified both mutations turn the test red: negating the comparison
(`midBusy === true`) and deleting the clause entirely — both fail on the new
step-level assertion with `actual: 'confirmed'`.

## Timing tests and host load

The i488 compaction fixture, the single-trigger recent-idle capped-settle
case, and remote U7/U8 status-deadline cases use Node's mock Date and setTimeout.
They await the real watcher reaching the composer or remote descriptor lookup
before advancing time, yield between clock ticks for promise
continuations, and keep result-file deadlines on performance.now() with real,
ref'd timers. The watcher, transcript files, context and result path stay real;
the 650 ms step budget and busy-fall settle assertions are not widened.
The transcript files' mtimes stay on the real clock, so the transcript quiet
window (`transcriptShowsTurnOver`) is not under the mock clock in this fixture.

`test/trigger-watcher.test.js` uses real timers and real `fs.watch` against
fixed wall-clock budgets outside that fixture. It measures the host,
not only the code under test, so it is far more sensitive to CPU contention
than the rest of the suite. `npm test` / `npm run coverage` (`scripts/run-tests.js`)
run it alone, serially, after every other test file, specifically to remove
the self-inflicted contention of ~150 sibling test-file processes running
concurrently — that alone fixed most of what issue #260 measured. The ADR 0003
delivery tests (`test/trigger-delivery.test.js`,
`test/trigger-continuation-delivery.test.js`) also run against real delivery
budgets and are in the same serial stage. What's left
after serializing is contention from outside the suite (other agents,
antivirus, a second `node --test` run): under a synthetic load of that kind
(measured 2026-09-11 with 8 CPU-saturating processes on an 8-core machine),
several timing-sensitive tests still failed:

- `waitForFile`'s ceiling (`maxMs`) is a ceiling, not a measurement — it is
  scaled by `SWITCHBOARD_TEST_TIME_SCALE` (env, default 1) inside the helper
  itself, so every call site benefits without being touched individually.
- A handful of assertions put a tight UPPER bound on elapsed time or
  `waited_ms` (e.g. the chain instant-reply test's verify-window checks).
  Those upper bounds are wrapped in the same `scaleUp()` helper. Lower bounds
  that prove an ordering or a minimum wait happened are never scaled by this
  factor — a mutation that breaks that ordering must still turn the test red
  regardless of `SWITCHBOARD_TEST_TIME_SCALE`.
- Two tests (`W7 dies during wait`, `waitForBusyFall settle window still
  applies once a rise is observed`) and the shared `makeChainCtx` auto-turn
  schedule had margins so tight that ordinary scheduling jitter under load
  could produce a *smaller* measured value than the nominal minimum (e.g.
  `waited_ms=128` against a `>=200` floor) — not because the code was slower,
  but because the test's own local `setTimeout` schedule and the poll
  detecting it are two independent clocks that can drift apart under
  contention. These were widened **unconditionally** (not via
  `SWITCHBOARD_TEST_TIME_SCALE`, since the pre-commit hook runs at the
  default scale of 1) by multiplying every constant in the affected
  schedule by the same factor — which is time-linear and so preserves the
  exact margin between "the code is right" and "the code is wrong",
  preserving mutation power.
- `SWITCHBOARD_TEST_TIME_SCALE` is opt-in, for exceptionally loaded machines:
  `SWITCHBOARD_TEST_TIME_SCALE=3 node --test test/trigger-watcher.test.js`.

**What a real clock injection would take** (out of scope for issue #260;
`trigger-watcher.js` had 29 `setTimeout`/`Date.now()` call sites across
~1384 lines at the time): thread a clock object (`{ now(), setTimeout(), clearTimeout() }`,
the pattern already used in `remote-watch.js`, `remote-index.js`, and
`remote-activity.js`) through `pollLoop`, `waitForIdle`, `waitForComposerFree`,
`submitWithVerify`, and `waitForBusyFall` — the five functions that own a
wall-clock wait — plus the `fs.watch` debounce in `start()`. Every test that
asserts a specific `waited_ms`/`elapsed` value (roughly 20 of the ~130 tests
in the file, concentrated in the "submit-verify", "chain", and "waitForBusyFall
settle window" sections) would then drive a fake clock instead of real
`setTimeout`, making the pass/fail boundary exact instead of a tolerance
band, and removing sensitivity to host load entirely. The tests that exercise
real `fs.watch` (the startup-scan and live-watcher dispatch tests) would stay
on real timers as smoke tests, per the issue's own suggested direction, since
`fs.watch` itself cannot be faked without swapping the whole file-system
observation layer.

## Change-also checklist

- A new write-capable call must set `writeAttempted = true` before it. A later `wrote: false` requires byte-level proof that nothing was written.

- If you rename `_cliBusy` on `session` in `main.js`, update `isSessionBusy` in `trigger-context.js`.
- If you rename `session.composerState` or stop feeding it from `src/main/terminals/terminal-input.js`, `getComposerState` returns `null` and **every trigger renounces with `not sent`** — the safe direction, but the channel goes silent.  Tests for the model live in `test/composer-state.test.js`; the handler and the ctx are exercised in `test/terminal-input-handler.test.js` and `test/trigger-context.test.js`, and `test/main-wiring-source-check.test.js` reads `main.js` as text to check the remaining glue is still written down (source only — it proves nothing at runtime).
- If you rename `session.inputAttach` or stop feeding it from `wireSessionPty` in `main.js`, `getInputAttachedAt` returns `undefined` and the startup path silently drops back to the descriptor-only readiness that #1261 showed is not enough.
- If you rename `activeSessions` or change the structure (`session.pty` → `session.ptyProcess`), update `getPtyForSession` and `isSessionBusy` in `trigger-context.js`, and `handleTerminalInput` in `src/main/terminals/terminal-input.js`.
- If you rename `session.cwd` in `main.js`, update `getPtyForSession` in `trigger-context.js` — the target guard silently falls back to "indeterminate" (refuses every guarded trigger) rather than throwing, so this one fails quiet, not loud.
- If you rename `session.projectFolder` or `session.realSessionId` in `main.js`, update `transcriptPath` and the scoped `getTranscriptTurn` (built on `createTranscriptTurnReader`) in `trigger-context.js` — it returns `null` and the transcript fallback silently never fires (chains wait for the descriptor as before).
- Tests live in `test/trigger-watcher.test.js`.  They use `SWITCHBOARD_TRIGGERS_DIR` env override — do not hardcode paths there.
