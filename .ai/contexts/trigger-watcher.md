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

The public ports coordinate renderer lifecycle, pinned PTY delivery and socket delivery; all terminal outcomes use the shared result namespace.

### Renderer broker and open lifecycle (issue #1022, slice C)

- The Electron-free src/main/triggers/trigger-renderer-bridge.js broker owns open/new requests and stop readiness through injected IPC,
  window/session lookup, launch admission, clocks and timers. Main supplies lifecycle ports; legacy delivery and ordinary status readers
  keep their separate paths.
- liveElsewhereV1Checked reads raw descriptors before host filtering, proving namespace identity without a PTY; pinned sandbox v1 samples
  and writes use observeTabWriterV1.
- attach(win) binds one window. Only its current main frame can invoke trigger-actions-ready or send trigger-session-action-result; the
  broker emits trigger-session-action. Document load alone grants no readiness; no window is created or focused. The absolute deadline
  bounds readiness, awaited beforeDispatch marker persistence and ACK. Main must supply already resolved local metadata before dispatch.
- Startup owns the handshake through restoration and its announcement attempt or exhausted bounded project retries. reloadProjects stays
  silent meanwhile. Every successful startup path restores before announcing; after handover, accepted manual/watcher reloads may announce
  repeatedly, rejected loads never do. Announcement errors are logged without failing accepted reloads or skipping working-set recovery.
  Repeated handshakes preserve the epoch and cannot redispatch; navigation requires a new handshake.
- Main injects the logger: the first accepted readiness handshake logs at info. Each completed v1 renderer-not-ready refusal logs only JSON
  action, requestedName (null for existing/stop), and reason; never prompts, notes, paths or session IDs. Logger failures cannot change
  results. Removing input does not cancel an outstanding readiness wait.
- request(operation, beforeDispatch) keeps requested ID, exact map key and pinned generation distinct. Reattach pins the entry and PTY
  before dispatch and rechecks them at ACK. Fresh resume/new spawns require current-main-frame, single-use consumePermit and main-only
  markOpened; a verified join of an ordinary pending exact resume uses ensureJoined and resumed:false instead of new-spawn evidence.
- checkPermit is a synchronous deadline/closing/target check, not liveness, transcript, defaults, eligibility or readiness proof. Main adds
  trigger-launch.js validateTriggerOpen and acquireOpen serialization shared by ordinary and permit-bearing opens.
- Admission passes the matched local allProjects.projectPath spelling to permit, renderer and new cwd, preserving case, separators, .. and
  Windows 8.3 aliases. Resume keeps verified recorded cwd. hiddenProjects, hiddenProjectKinds and hiddenProjectScopes come from one cloned
  settings snapshot; a tuple change during query refuses admission. The matcher uses captured host scopes. Final resume validation scans
  liveness; new revalidates the project without unrelated descriptor scans, then needs startup readiness for a prompt.
- Trigger backend/not-live/deadline refusals destroy renderer placeholders without restore notices, new skipped entries or working-set
  saves. Preserve any held startup entry, including around destruction of an earlier closed error tab and a later guard/deadline refusal;
  successful open consumes it. Failed/expired new backend opens remove pending/sidebar rows and only newly created project rows still
  empty; existing or newly populated project rows survive.
- A pending exact-resume join revalidates launch mode/source, transcript identity/cwd, liveness and generation, including an ordinary entry
  created while the permit waited in main. Fresh/fork/attach/remote paths cannot satisfy it; normalized-key collisions refuse instead of
  spawning twice.
- Navigation, renderer exit, window destruction/closure, revoke and deadline settle once and abort the permit signal. Close commitment
  suspends through revoke(win, 'Switchboard is closing.'). Main entry evidence, never renderer flags, updates the marker immediately via
  onOpened. Interrupted consumed permits retain uncertainty; explicit backend failures keep known effects without inventing interruption.
  Late/duplicate/wrong-document/wrong-target replies cannot finish another request. dispose() removes IPC/window listeners.
- Preload exposes triggerActionsReady, triggerSessionActionResult and onTriggerSessionAction with per-subscription cleanup.
  handleTriggerSessionAction uses openSession/openSessionNow and launchNewSession with exact IDs, ordinary defaults and activation
  disabled; grid cards do not take focus. Main saves only the new ID's trimmed requested name through the writer before delivery. No prompt
  enters CLI argv; the name does.
- Legacy commands and v1 prompts share deliverSingle. V1 verification and every write use the absolute action deadline. New launches with
  prompts require fresh status at/after launchStartedAt, input attachment, continuous settled idle and a free quiet composer (see
  "Readiness of a freshly started CLI"); no-prompt opens need the verified terminal ACK.
- Existing-session actions acquire the session FIFO before resolution; new actions admit the project, reserve a token and allocate the UUID
  first. Reattach takes the tab mutex before renderer dispatch; fresh resume/new take it after the verified ACK. Main's separate
  acquireOpen serializes ensure-open. Once acquired, action locks cover delivery and result publication; timed-out FIFO waiters release
  eventual locks. Confirmed created/resumed and partial-write evidence survive refusals.
- Tests: `test/app-projects-failure.test.js` (startup/reload handover), `test/trigger-renderer-bridge.test.js` (epochs, permits, joins),
  `test/trigger-actions-logging.test.js` (redaction), `test/trigger-renderer-open-v1.test.js` (DOM cleanup, held entries and focus).

### Naming a session through a trigger (issue #1099)

- Canonical new.name.trim() flows through operation.name, broker record, frozen new-only permitView and consumed open-terminal permit into
  buildLaunchArgs({ name }); renderer options/defaults/placeholder labels cannot supply it. Resume reads session_meta.name for the UUID.
  Fresh names are validated by the action schema and surrogate guard; src/main/harnesses/claude.js resumeName validates stored canonical
  names. Fresh/resume argv use --name `<name>`; forks ignore it.
- Pass each name as one argv token through shell-profiles.js quoteArgForShell encoders and sandbox/prefix wrappers: POSIX single quotes,
  fish single quotes with doubled backslashes, nushell double quotes with backslash/double-quote escaping. Interactive cmd.exe uses
  shellArgs(..., { pty: true }) to give node-pty one /s /c command line, avoiding its extra quoting; /d is not passed, so cmd AutoRun still runs, and claude
  stays bare.
- cmdEscapePasses predicts from launch-directory-first, then PATH/PATHEXT resolution: one escape pass for an executable/no match, two for a
  .cmd/.bat %* reparse. A trimmed nonblank launch prefix uses one pass and starts bare claude itself; whitespace-only means none.
  UNVERIFIABLE (external shell configuration): AutoRun PATH changes, a shim appearing at startup or a prefix's own parser can invalidate
  that prediction.
- Windows PowerShell native argument reserialization can lose double quotes plus whitespace and empty tokens; 5.1 counts every quote,
  whereas 7 skips backslash-preceded quotes. Windows shellArgs prefixes helper-form -Command launches with __switchboard_launch.
  claudeCommand uses powershellLaunch to pass the program (claude or prefix's first word) and all remaining prefix/CLI/argv tokens once as
  single-quoted literals, doubling ASCII and typographic single quotes.
- The helper resolves Get-Command's first result using PowerShell alias/function/script/application precedence. Applications run with
  ProcessStartInfo: escapeForCmd rules with every token wrapped, embedded quotes escaped with preceding backslashes doubled, trailing
  backslashes doubled; resolved .cmd/.bat paths add two caret passes for %*. Arguments receives that line without reserialization.
  UseShellExecute=$false preserves console/input, and the helper waits and returns child status.
- For ExternalScript (`claude.ps1`, preferred over a neighboring .cmd), inspect same-directory, same-name .cmd/.bat applications (exclude
  the extensionless npm sh shim). claude-binary.js SHIM_INVOCATION is shared with the headless resolver and embedded literally in the
  helper: match a WHOLE invocation line. Allow the optional npm trailer endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% &,
  optionally followed by set PATHEXT=%PATHEXT:;.JS;=;% &; then a recognized option-free Node spelling plus a quoted %dp0% or %~dp0 .js
  target, or that quoted .exe target alone, followed only by %*.
- Recognized Node spellings include "%_prog%", "%dp0%\node.exe", "%~dp0\node.exe", node and node.exe. Ignore earlier bundled-Node existence
  probes. Never recognize only a target suffix: interpreter options (including --require), other interpreter paths, a bare .js, redirects
  after %*, or another trailer command must preserve the original invocation.
- Bypass .ps1 only for a recognized existing target: run .exe directly or .js via neighboring node.exe, else PATH node.exe, prepending the
  script to argv. ProcessStartInfo executes neither shim. Unrecognized/missing-target companions leave .ps1 running as & $c @args; never
  reroute its multiline/long payload through batch. A recognized standalone .cmd/.bat uses the same direct target and fails if target/Node
  is missing; opaque standalone batch retains caret transport and batch limitations.
- Functions, aliases and script-only resolutions run with & $c @args; downstream script/prefix handling is external. Valid prefixes
  (letters, digits, spaces and - _ . / \ : =) use the same token encoding. WINDOWS_COMMAND_LINE_LIMIT includes executable, serialized shell
  arguments, helper preamble and terminating NUL. --ide joins argv before serialization; keep this full cost in fitsCommandLine.
- If helper form exceeds WINDOWS_COMMAND_LINE_LIMIT while plain form fits, plain fallback requires every token nonempty, without double
  quotes or a whitespace-bearing trailing backslash. If batch reparses (resolved .cmd/.bat, no claude found, or any prefix), also exclude &
  | < > ^ % ! and line breaks. powershellReparsesClaude tries .PS1 before PATHEXT; .exe/.ps1 do not incur that extra exclusion. Unsafe
  fallback throws the open-terminal error beginning the launch is too long for PowerShell to pass its arguments exactly:, rather than
  altering argv.
- Off Windows, PowerShell uses plain single-quoted tokens and bare claude without the helper. The schedule launcher has a separate headless
  plan: Windows native-shell profiles use resolved claude without a shell; Unix-like profiles use their shell (see schedule-runner.md,
  "Windows launches").
- open-terminal owns its IDE MCP server from start until session registration. Its finally shuts it down on intervening refusal/error (last
  guard, revoked permit, command building, storage, PTY spawn); prefix/platform refusals before start create none.
- Tests: `test/trigger-name-transport.test.js` drives real encoders through extracted open-terminal and an injected PTY; bash/sh execute on
  Linux/macOS, other shells get literal assertions there. `test/trigger-name-transport-windows.test.js` uses node-pty argsToCommandLine and
  cmd.exe with disposable echo executable/.cmd/.bat probes, cwd/PATH shadowing in both directions, whitespace prefix and native wrapper
  with resume/fork options.
- `test/trigger-name-transport-powershell-windows.test.js` executes powershell.exe and optional pwsh.exe across
  native/batch/script/npm/function and native/batch/absolute-prefix cases, a 20,000-character prompt and
  quote/backslash/metacharacter/Unicode tokens. Its node-pty probe checks console, stdin, exit status and Ctrl+C. Windows files are
  selected by `scripts/platform-tests.js`; Linux helper-source tests do not execute the helper encoder. These fixtures do not qualify live
  Claude Code or the complete ConPTY path; nushell remains unexecuted.
- `test/trigger-name-transport-npm-windows.test.js` preserves real npm-shaped final %* lines, bundled-Node probes and extensionless sh
  shims: assert exact bundled/PATH Node and native-target argv, multiline/12,000-character prompts, neither shim executed, and correct
  headless target selection. `test/trigger-name-transport-pnpm-windows.test.js` covers %~dp0, opaque batch beside .ps1, and --require
  setup.cjs bootstrap retention in helper/headless plans. `test/claude-binary.test.js` pins full-line accepted/rejected forms.
- `test/stock-npm-shim-windows.test.js` must keep BOTH stock npm trailer lines (not a shortened 2>NUL & fixture), compare JS/.NET regex
  targets and exercise headless/helper argv with multiline text, quote and empty token. Windows temporary-PATH tests in `test/trigger-name-transport.test.js` pin fallback refusal
  for .cmd/prefix/no CLI, allowance for .exe/.ps1, and unconditional refusal for quote/trailing-backslash loss. Keep platform and
  unavailable-pwsh skip guards.
- An unpaired surrogate is schema-valid but executeOpen refuses session name cannot be transported immediately after cancellation/deadline
  checking, before project lookup, token reservation, UUID, renderer or marker. Use src/main/triggers/trigger-name.js helpers for naming
  provenance and recovery.
- Order: launch → ordered requested-name save (never observed-name save) → startup/prompt delivery → result. New results include
  requestedName and actualName. Call pinned.binding.observeName() once for actualName synchronously, without wait/retry, only for an
  admitted accepted launch with unchanged session/PTY/generation. Require a certain unique tab writer naming the new UUID, matching any
  pinned writer identity and a real PTY PID.
- Name evidence is null on unsupported macOS, Windows PID zero, uncertain/missing proof or absent/empty/non-string names. Ordinary reads
  use confirmDeliveryWriter to confirm descriptor session/name/process-start and live writer start; sandbox reads revalidate internally.
  Recheck pinned PTY start and admission, never start confirmation after deadline/cancellation, discard invalidated reads. Observation
  changes no binding or other result fields; final refusal/invalidated refusal drops actualName.
- Open-new markers carry nameVersion:1 and requestedName. Recovery accepts naming only for open/new, numeric nameVersion 1 and a nonempty
  trimmed name ≤256 code units without controls or lone surrogates; interrupted results add actualName:null. Old/malformed naming keeps
  recorded effects without either name field. Recovery never launches, saves names, delivers or reads descriptors; saved-result
  replay/publication retries reuse the immutable snapshot.

### Versioned stop (issue #1022, slice D)

- executeStop acquires the normalized session FIFO, resolves only an already-open local target, pins object/generation/PTY and holds the
  tab mutex through publication. Known closed: not-found / session not open here; unknown: not-found / session not found. Refuse remote,
  scheduled, background/attach and plain terminals regardless of remoteTriggers; never open, attach or select.
  broker.waitForReady(deadline) sends no renderer action; its validation detects reload/close throughout.
- Bare stop requires readable idle, no busy flag, observable empty composer and getQuietMs() silence since lastInputAt || 0. Check
  ownership → activity → composer on every sample; pending/unobservable input refuses immediately. Recent empty input waits only the
  remaining quiet interval within the original deadline; equality refuses session input not quiet. Repeat all guards after marker save and
  immediately before kill, including new quiet intervals after type/delete. No deferred stop follows refusal.
- before shares pinned deliverSingle/submitWithVerify with waitForFinalTurn:true and the actual Enter timestamp. waitForBusyFall in
  completed-turn mode accepts post-Enter settled idle, observed busy fall, or the note's own entry followed by a closed quiet transcript
  turn; no-rise never authorizes stop. Delivery/verification/final-wait failures yield note step not finished with delivery diagnostics and
  no kill; closing retains Switchboard is closing. Later busy/shell/waiting activity, pending input or writer/target changes refuse.
- Stale busy/shell transcript fallback remains valid only while descriptor timestamp, transcript identity/closure and busy observation stay
  valid. Serialize transcript device/inode as strings, never BigInt in markers/results. Sandbox status and stop share prompt-write v1
  namespace proof; missing proof cannot use ordinary direct-key fallback.
- Sidebar and trigger share src/main/terminals/stop-session.js stopLocalSession, setting stopRequested before killPty; attach detachment is
  separate. Kill request is not closure: await the pinned exited flag, otherwise session stop not confirmed with uncertain:true. Note
  timeout never starts termination. Natural exit during bare quiet wait or after confirmed note counts as closed only on the same
  generation/PTY.
- Sidebar preserves normal-session {ok:true} even for failed kill; trigger refuses session stop failed. Already killedPtys means
  termination pending, without duplicate kill. Genuine failure clears stopRequested and removes failed backend kills from killedPtys,
  permitting a later retry; retry failure refuses instead of awaiting the failed request.
- OSC completion records completion and Enter times. A busy/shell stamp ≤ completion is stale: wait within the original deadline for
  descriptor idle or the note's own closed quiet turn, never resend. Later busy stamp/rise refuses new activity; composer/ownership/target
  guards remain active. Readiness expiry with before yields note step not finished, except closing's dedicated reason. Tests keep
  frozen-busy success and open/changing/too-old/no-own-prompt transcript cases: no kill or second note before refusal.
- Stop markers preserve claimed, prompt-attempted, note-delivered, note-finished and stop-requested phases. Successful kill requests set
  stop_requested:true. Restart keeps note/stop evidence, refuses interrupted by restart with uncertainty and never resumes stop. Immutable
  terminal result wins; marker failure prevents the next effect, while failure after requesting termination stays uncertain.
  Result-publication failure retains recovery files.
- Tests: `test/trigger-actions-stop.test.js` (quiet, ownership, completion, kill and recovery); finalCheck uses the validator contract
  under "Key files" and docs/automation.md.

### Versioned requests (issue #1022, slice B)

- After typed-request handling, own version or action on an object selects src/main/triggers/trigger-actions.js before legacy
  validation/remote delivery. Neither means legacy command/chain/key, including arrays/null/numbers/strings under either-case UUID
  filenames; preserve legacy result shapes and null's logged internal error. Standalone validation rejects non-objects first. Regular-file,
  MAX_TRIGGER_SIZE, age and parse/retry guards remain; stable unparseable/oversized input uses the legacy transport envelope after
  namespace decision, while nonregular/unhashable input stays without a result.
- Publish UTF-8 JSON with same-directory atomic rename. V1 supports open with sessionId and optional prompt, open with new:{project,name}
  and required prompt, or stop with sessionId and optional before/finalCheck. FILENAME_UUID requires lowercase hexadecimal UUID shape
  without a version restriction; sessionId accepts either case and normalizes lowercase. Text is verbatim, not null/empty; storage trims
  validated names. new.project is an absolute native path. No launch flags or focus; expectedCwd only with an existing ID; timeout_ms is
  integer 1–600000 (the schema duplicates MAX_TRIGGER_TIMEOUT's limit).
- First failing schema check wins: object → numeric version 1 → open/stop → lowercase filename → exactly one open target / required stop ID
  → allowed fields → UUID → finalCheck if present → new object/project/name → required/present text → timeout_ms → expectedCwd. Keep this
  order; finalCheck precedes new/text validation.
- Stable schema reasons: trigger must be an object; unsupported version; unsupported action; trigger filename must be a lowercase UUID;
  open requires exactly one of sessionId or new; missing required field: sessionId; sessionId must be a UUID.
- unsupported field: `<path>` names the lexicographically first unsupported dotted path; enumerate nested new keys only for an object. Own
  null/false fields count as present. Stop allows finalCheck:{notePath} but rejects new/prompt; resume rejects before/finalCheck; new
  rejects expectedCwd/before/finalCheck. All reject command/key/chain/options/cli/wait/focus and arbitrary fields.
- finalCheck must contain only notePath; finalCheck.notePath must be an absolute path without controls (max 4096 characters). Require
  exactly that key, a nonempty native absolute path, ≤4096 code units and no U+0000–001F/U+007F–009F. executeStop runs the configured
  stopCheckCommand sample/check before stop; no renderer field supplies it.
- New-field reasons: new must be an object; new.project must be an absolute path; new.name must be a non-empty string; new.name too long
  (max 256 characters); new.name contains control characters. Length is JS code units before trimming; reject U+0000–001F/U+007F.
- Text reasons use `<field>`=prompt or before: `<field>` must be a non-empty string; `<field>` too long (max 4 KB); `<field>` contains
  forbidden control characters (\r \n \0 \x1b). Limit is 4096 JS code units; CR/LF/NUL/ESC forbidden. Later reasons: invalid timeout_ms;
  expectedCwd must be a non-empty string when present.
- Main supplies open/resume/new/stop lifecycle ports. Missing ports, including standalone helper use, refuse session action not implemented
  in this build before target resolution/writes/renderer. Classified results echo requested version/action (missing→null; unsupported
  unchanged), canonical valid sessionId or null, ok:false/outcome:refused/stable reason/submitted:no/wrote:false. steps_total is zero until
  text validates, then one, retained through later timeout/cwd failure; rejected/unreached text contributes zero.
- Open-resume initially has resumed:false, new created:false; allocate new ID only after project admission. Successful open: opened,
  ok:true, reason:null. Preserve confirmed spawn/partial-submission evidence on later refusals. Stop returns closed only on pinned exit.
  Put OS/parser detail in error, not stable reason codes.
- Both families share namespace ownership before dispatch, including legacy reuse of action UUIDs. Versioned results use
  processed/<uuid>.result.json, canonical lowercase even for stale/invalid uppercase input; legacy keeps its spelling. Ordered writer ACK →
  temporary write/file fsync/rename/parent flush → input/marker cleanup. Matching requests replay immutable bytes; conflicts preserve owner
  result and use sidecar/archive. Publication/cleanup retries never repeat effects.
- Unjournalled result/marker means occupied unknown identity, never permission to overwrite/deliver. Recovery lstat rejects
  nonregular/symlink/FIFO first; open uses O_RDONLY plus available O_NOFOLLOW/O_NONBLOCK on POSIX, only O_RDONLY on Windows. fstat must
  confirm regular ≤64 KiB; descriptor reads cap at 64 KiB+1, reject growth overflow and always close. Action results require numeric
  version 1, open/stop and no type; legacy still owns its namespace. Unreadable/uncertain state retains input without fallback; invalid
  orphan state logs without executing. Unoccupied stale v1 validates schema before age.
- Schema integration fixtures poll lowercase result paths AND compare exact directory-entry spelling; Windows existence alone masks case
  errors. Keep helper name runTrigger: await run(t, is reserved for opt-in CLI journeys by the default-runner canary. Real recovery FIFO
  tests use Linux mkfifo and explicitly skip Windows.
- Startup processed/<uuid>.action.json recovery uses the same filename queue and MAX_INFLIGHT lowercased-stem backpressure (case aliases
  share a slot). Root inputs own startup dispatch; marker scan skips duplicates, including Windows case aliases. Orphans recover before age
  as refused / interrupted by restart / uncertain:true, preserving normalized ID, boolean lifecycle/write evidence, submission rank and
  step count.
- execution.saveMarker persists markers carrying version/action/mode(new,resume,stop)/sessionId/deadline/evidence. Stop saves
  claimed/prompt-attempted before note, note-delivered after, note-finished (or bare claimed) before stop, stop-requested after deps.stop
  returns. Open saves claimed before spawn, spawned on open and again on acceptance, submission evidence after delivery (submitted once
  Enter written). Post-effect markers record evidence, not reservations; recovery alone promises neither exactly-once execution nor
  power-loss durability.
- resolveLocalTarget(id, deps) is a read-only closed-transcript resolver with injectable fs/clocks/deadline/cache/cwd/worktree/project
  dependencies. Return exact local top-level transcript, recorded cwd and project separately. Scan direct project folders for normalized
  UUID basename, detecting duplicate case/folders even cold; never subagents or remote alias:: folders. A cached placeholder is known, not
  transcript proof.
- Read/list errors fail closed. Require readable regular JSONL within a 256 KiB head, then bounded extractVerifiedCwdFromJsonl.
  Duplicate→ambiguous session transcript; known missing/empty/unreadable/unusable→no readable transcript; unknown→not-found/session not
  found; unverifiable cwd→session cwd unavailable; remote-only cache→remote sessions are not supported.
- resolveProject(project, deps) requires consistent local allProjects(projectPath, optional remoteAlias), hiddenProjects and
  hiddenProjectKinds. Main getTriggerProjectSnapshot uses the shared IPC getProjectsSnapshot and rejects projectsError conflicts,
  effect-free projectsStale rows and hidden-setting changes even after earlier success; never cached fallback. Preserve transient
  diagnostics (db/live/stale/settings etc.). Conflict IPC envelopes keep only enumerable code/message; non-enumerable reason stays
  main-side for trigger lookup and preload's strict shape check.
- resolveProject's inline backoff is [250,500,1000,2000] ms, last capped, under the original action deadline and request max age; never use
  rejected rows. Final partial wait consumes the remainder without a deadline lookup. Exhaustion→project lookup unavailable and one log
  with lookup count/last reason. First snapshot may log conflict; retries pass logConflict:false. Lost reconcile logs once per streak and
  uses a read-only build. Stalled read→session action timed out; consistent unknown project and non-transient/missing-provenance failures
  refuse immediately.
- Each waiting action consumes one MAX_INFLIGHT slot; remaining slots run independently, so enough waiting opens can queue other triggers. A waiting resume holds its session FIFO, queuing
  same-session stop. Backoff checks captured close authority and request identity/age at ≤50 ms inline polling intervals and between
  retries; checkProjectLookup is not consulted on a consistent first lookup. Close authority stays invalid after rollback. Main discards
  start's handle, so production never calls close to abort these waits.
- Replaced/removed input gives trigger changed or was cancelled only in project-lookup waits, separately from post-FIFO age checks.
  verifyJoined and final main launch validation set retryProjectLookup:false: one lookup, immediate project lookup unavailable on conflict,
  no backoff or lookup-wait callbacks; final launch conflict logs before an uncertain renderer timeout can obscure it.
- Check exact normalized local hidden membership before known membership/existence: archive/delete/legacy hidden→project is archived.
  Kind-only, remote-qualified and group archive entries do not deny known local projects. hiddenProjectScopes {alias:null|string} qualifies
  entries via shared projectHiddenMatcher with identity target normalizer; another host cannot deny local. Missing scopes retain legacy
  bare-path matching; supplied scopes must include the current global map. Ignore relative hidden paths before normalization; one matcher
  covers recorded-cwd selection and admission.
- Unknown membership→unknown project; missing project/recorded worktree cwd→project directory does not exist; deadline→session action timed
  out. Cache/snapshot promises share boundedRead's deadline and injectable timers. Never import projects or launch from a parent cwd
  fallback. Exact known worktree beats collapsed root, including a hidden ancestor; exact hidden recorded cwd refuses before root fallback.
  Closed resume revalidates exact transcript identity/cwd before spawn, without fresh-start fallback; new uses known project/ordinary
  defaults. Resolution alone authorizes neither launch nor writes.
- Each watcher owns createNewSessionLimiter: inline capacity 3, continuous one-token/20000 ms refill capped at 3, reset on restart.
  Synchronous reserve is atomic in one event loop, null on exhaustion; refund is idempotent for definite pre-spawn failure, retain makes
  possible-spawn effects nonrefundable. Reserve after schema/project admission, before UUID; exhaustion→new session rate limit exceeded. No
  timer/refill queue/setting/open-session cap; resume, stop and manual + consume no token. Tests use injected clocks for
  burst/refill/refund/parallel reservation.

### Sandbox writer identity

- Pinned v1 retains the first complete, unexpired, conversation-authorized writer identity: generation, host PTY, writer namespace, host
  writer PID/start and namespace-local PID. Missing/uncertain observations neither pin nor clear it; a different later usable identity
  revokes permanently. Status then returns undefined, writes/stop refuse session target changed; the original identity returning cannot
  restore authority. Conversation-ID continuity never authorizes a replacement process. Stop checks revocation after each status read,
  including the last before backend stop.
- Final revalidation at/after deadline returns no usable writer/identity. /proc scan ignores exited ENOENT/ESRCH entries; namespace-link
  EACCES/EPERM alone still allows status/start reads. Denied anchor or denied NSpid/start matching ANY live descriptor candidate makes
  observation uncertain, preserving competing-writer uniqueness. Recheck deadline between descriptor lstat/content and process
  status/stat/namespace reads; never begin another read/enumeration after expiry. `test/trigger-actions-readiness.test.js` exercises
  shipped `scripts/claude-sandbox.sh` and node-pty against real /proc.

### Open target after waits

- executeOpen retains accepted session/PTY/generation and rechecks map binding and eligibility after tab lock, name save and prompt
  delivery before success publication. Reattach snapshots before tab lock and compares that same snapshot before dispatch, at ACK and
  finalization. Another object under requested ID refuses; same-object re-key remains valid. Post-session-FIFO staleness check precedes
  target work; refusal refunds only unretained rate tokens.

### Action cancellation

- createExitAttempts supplies captureAuthority before asynchronous action work. Any later close commitment invalidates that capture
  permanently, even if rollback restores launchAllowed. Every check, including prompt/Enter guards, refuses Switchboard is closing. with
  confirmed created/resumed/stop_requested, partial delivery and uncertain evidence intact.
- Normalize cancellation for successful AND refused open/stop results before publisher handoff and again after awaiting the journal,
  immediately before sending its terminal command via namespace.publish(result, finalize). Open also rechecks accepted
  object/map/PTY/generation/eligibility after the journal wait: changed successful targets become session target changed with effects kept;
  cancellation wins. Return the finalized result. Once the journal command is sent, later cancellation cannot rewrite the committed result;
  published bytes are immutable.

### Sandbox control directory

- Exported getTriggersDir resolves a nonempty SWITCHBOARD_TRIGGERS_DIR override or DEFAULT_TRIGGERS_DIR (~/.switchboard/triggers) to an
  absolute main-process path. Manual sandbox new/resume/fork and schedule launch prepare processed/ and pass that exact
  SWITCHBOARD_SANDBOX_TRIGGERS_DIR; never reinterpret a relative override against a session cwd. Legacy dispatch/result paths stay
  unchanged.
- Protect the whole control tree and separately resolved processed target read-only through every visible writable alias, with ancestors
  pinned. Unsafe overlaps, mutable symlinks or missing visible paths fail with status 125 before CLI execution. Rebuild and recheck the
  full final mount plan; checking only control paths misses changed mount sources, ancestor pins and newly materialized state mounts. A
  control directory inside the project can run read-only; host watcher publication stays writable. Only fresh sandbox launches gain mounts;
  never terminate/remount existing sessions.
- Reject LF/CR in requested, lexical and readlink -m control forms even before directory creation; NUL-terminated resolution preserves
  trailing LF for validation. Unrelated newline-bearing writable paths remain allowed, unrepresentable overlapping mounts refuse.
- Launch fixtures evaluate complete shipped open-terminal and runScheduleCommand with injected spawn edges; assert CLI argv/cwd/control
  path at spawnPty for new/resume/fork and at cpSpawn for schedule. Wrapper cases, even fake-bwrap cases, keep Linux-only skips. Real-bwrap
  tests must read sentinels through every view and write beside pinned ancestors before asserting denied control writes, excluding
  absent/broadly-read-only false positives.
- UNVERIFIABLE (external Podman service authority): SWITCHBOARD_SANDBOX_PODMAN=1 exposes a service able to mount host paths writable in
  another container, defeating trigger/result/marker protection. Opt-in launch behavior remains: no refusal solely for the socket and no
  retry without Sandbox. See [sandbox.md](../../docs/sandbox.md#file-trigger-control-directory).
- Publication uses [Windows atomic rename retries](session-cache.md#atomic-rename-retries-on-windows-900). Exhausted rename retry
  propagates from writeResult; retain input and use start.dispatch's inline [250,1000,5000,30000] ms backoff (last capped), as in "Shared
  result namespace".

### Escape key trigger

- key:"escape" sends exactly one ESC byte to a live local tab waiting on a question/permission/other dialog: no text, Enter, retry or
  composer cleanup. Keep session FIFO, pinned delivery, tab mutex, liveness and optional expectedCwd; skip command-readiness/composer
  waits. prepareKey and writeKey each await fresh Windows process table within deadline; the pinned handle re-inspects synchronously inside
  write. Refresh failure/timeout→process table not fresh, zero bytes.
- Each queued Escape needs a fresh observed writer (not fs.watch getCliStatus cache), status waiting, ownership mine and matching effective
  session ID. Supported observation without readable descriptor is unknown and fails closed. macOS/plain/attach or unsupported observations
  get the distinct unsupported-platform-or-tab reason; remote, including attached remote, is refused. Final inspection and CLI process are
  not atomic; ordinary command ownership/availability remain unchanged.
- Uncertain ancestry may block acceptance but must never hide refusal: preserve a verified writer alongside uncertain. Verified foreign
  writer refuses commands/Escape. Target writer with uncertainty stays unknown: Escape→tab writer not proven, while direct-ID command
  retains availability fallback; historical/descriptor aliases require proof. Certain waiting target accepts Escape; missing-writer
  behavior stays unchanged.
- UNVERIFIABLE (external ConPTY/CLI): one written ESC byte is not live proof that Windows CLI received an Escape key.
- key and command are mutually exclusive; only escape is supported. Refuse chain and explicit wait (even none); never ignore a stray key on
  a command. Keep the command control-character ban, including ESC.
- Success: {ok:true,sessionId,key:"escape",submitted:"no",wrote:true,steps_total:0}; key write is not command submission or observed CLI
  reaction. Never emit left_waiting. Refusal: ok:false/submitted:no/wrote:false/steps_total:0/sessionId/error/reason. Keep existing
  admission/liveness/target/ownership errors.
- Principal reasons: session not waiting on a dialog (status: `<s>`); tab writer not proven; escape needs a session whose state can be
  observed here (unsupported on this platform or tab); session not found; escape is not supported on remote sessions; key and command are
  mutually exclusive; unsupported key: only "escape" is supported; key does not support chain; key does not support wait. Tests:
  `test/trigger-escape-key.test.js`.

### `start(ctx)` → `{ close() }`

- Call start(ctx) once at app.whenReady boot. Main wraps start(createTriggerContext(...)) in local try/catch inside the bounded
  deletion-holds continuation after startScheduler; failures log locally, and the continuation has its own catch. Updater initialization
  stays outside, so watcher failure cannot abort unrelated startup work. Main discards the returned close handle.
- trigger-context.js createTriggerContext ports: log; lowercase resolveSessionId;
  getPtyForSession→{session,generation,ptyProcess,cwd,keyKind,handle}|null (or ambiguous); isSessionBusy(sessionId,binding);
  getComposerState→{pending,lastInputAt}|null; lookupDeliveryFallback(id,deadline)→entry/background/ambiguous;
  pinDelivery(requestedId,entry,chain)→{binding,ctx,handle}. Optional isPtyAlive exists only when supplied; remote is a getter;
  getLiveDescriptor is optional; projectsDir enables getTranscriptTurn/forgetTranscriptTurn, and supplied getCliStatus enables its scoped
  accessor.
- Unknown/exited sessions return no PTY. After local/remote misses production uses lookupDeliveryFallback and findDeliveryTab's on-demand
  descriptor proof; optional getLiveDescriptor (main wires findLiveProcess, checking live PID/available start) is called only when
  lookupDeliveryFallback is absent. Neither needs seeded watcher/Agents UI. A background miss returns exact error background session, not
  attached here with ok:false/submitted:no/jobId/sessionId; the harness matches it. Dead/unknown/non-bg misses stay session not found;
  remote snapshot retains precedence.
- Attach tabs are activeSessions entries under bg session ID with isAttach:true/attachJobId. Legacy delivery uses ordinary local
  PTY/composer gates, bg getCliStatus and transcript compaction evidence; never attempt headless attach. `test/trigger-background.test.js`
  drives real watcher/context/descriptor reader with disposable files and in-memory attach PTY, including a compact chain held until
  descriptor idle.
- isSessionBusy reads session._cliBusy (OSC 0 spinner state). getComposerState reads session.composerState from
  src/main/terminals/composer-state.js, fed by src/main/terminals/terminal-input.js handleTerminalInput via main's terminal-input IPC.
  Unknown/exited/missing state returns null; null OR absent getComposerState means busy, never free.

### Re-keyed sessions

- Proven continued-in follows the tab's re-key, without continuation lookup fallback. Fork/clear re-key maps locate a tab but do not
  authorize a new conversation. Preserve verbatim requested ID in legacy results; effective ID begins lowercase. Old IDs require proven
  continued-in and the verified closest interactive writer. Observable unrelated /clear, /new, /reset or fork writers refuse before bytes,
  even before UI re-key. Direct unreadable writer retains ADR 0003 availability fallback; historical alias must prove ownership; reopened
  direct live ID wins lookup.
- Traverse continued-in with maxDepth=32/maxNodes=128 and retain intermediate reachable IDs. Missing/unresolved branches mark incomplete
  separately: verified reachable writer can remain mine beside a missing branch; unreachable stays unknown until complete. Cycles,
  malformed records and index waits stay unresolved; restore terminal-candidate/unresolved policy is unchanged.
- Skip background-job traversal only if the observed writer names the requested ID AND that descriptor snapshot has no kind:bg. Identity
  alone cannot hide a continuation into an unattached bg job. Other traversals use 1 MiB chunks, a total 512 MiB transcript-size cap and
  32-edge/128-node limits; cap/read failure leaves ownership unknown, chunk boundaries alone do not.
- Share the last serialized index (including unfinished line) per path across watcher bindings: ≤128 entries and ≤32 MiB serialized UTF-8
  bytes, evict oldest until both hold. Parsed indexes omit pending; append scanner derives it from serialization. Unchanged
  size/mtime/identity reuses without reads. Append checks identity plus first/last 64 indexed bytes, then reads validation bytes and
  appended data from indexed offset. Truncation/replacement/head-tail mismatch/same-size mtime change rescans from zero. Middle edits plus
  growth preserving samples can evade detection. Use BigInt dev/ino/birth-time and nanosecond mtime before/after scan.
- Descriptor-less CLI ancestors qualify by native Claude executable or Node's first non-option script: scoped
  @anthropic-ai/claude-code/cli.js directly or via readRealpath (default fs.realpathSync, including npm/nvm symlinks). Failed realpath and
  later launcher args are not CLI proof. Pin session/generation/PTY/available start; busy/composer stay on the object,
  descriptor/transcript follow effective ID. Re-key keeps the lock; new direct target/invalid generation refuses instead of redirects.
  Forget transcript cursors on effective-ID change or chain reset.
- Legacy delivery joins normalized-ID FIFO (including historical equivalence), then pinned-tab mutex. FIFO wait is outside timeout_ms;
  descriptor lookup/tab lock/pre-text ownership waits consume the remaining budget. Different tabs progress independently; hold mutex
  through verification/result production. Canceled waiters cannot erase a held queue. Share src/main/terminals/tab-input-lock.js with Send
  to background: it refuses an automation-owned tab; triggers wait behind pending handoff and revalidate after acquisition. Ordinary single
  verification keeps its windows; compact/chains keep deadlines.
- Lookup/pinning/admission/tab-lock waits consume deadlines but are excluded from waited_ms/total_waited_ms: these attribute
  idle/composer/readiness/verification/turn waits, not wall time. Chain total is initial idle + step waits, with partial wait before an
  unrecorded step excepted. Legacy deadline gates text only; initial/recovery Enter still checks binding/liveness/ownership after deadline,
  preventing text stranded solely by inter-key delay. V1 checks its deadline on every write.
- On local miss, remote snapshot (including failure/ambiguity) wins; otherwise unique identity-verified closest interactive descriptor may
  locate an eligible local Claude tab without UI re-key. Background jobs fail with job ID. Legacy macOS/namespace-only aliases fail
  immediately; absent/stale/external/ambiguous hints authorize nothing. Plausible cold/torn hint gets at most one shared process-table
  refresh/recheck within budget; historical aliases pin a tab and use separate ownership policy. V1 sandbox fallback uses its
  namespace-aware reader.
- Ownership applies exactly to !isPlainTerminal && host == null && !isAttach; others keep normal
  gates/serialization/target-generation/liveness checks. Every text/Enter/recovery Enter rereads ownership. Direct unknown does not wait
  for refresh; alias unknown may wait before text, but Enter checks are synchronous, refusing unknown without wait/text replay.
  Headless/bg/nested descendants cannot authorize over the closest writer; stale identities are discarded, torn/unresolved ancestry stays
  unknown.
- Descriptor-less ancestry uses Linux /proc/<pid>/cmdline or Windows shared-table CommandLine. Native claude or Node's CLI script blocks a
  nested writer regardless of descriptor kind; unreadable command stays unknown. Background misses also match bridgeSessionId, never as
  local-ownership proof.
- A chain's own guarded clear-family text+Enter authorizes only that chain on the same tab/generation without needing UI re-key or
  successor descriptor. Lagging pre-reset ID does not bind successor; first verified different ID from anchored writer generation binds it,
  later unrelated moves refuse. /resume X, quoted /clear and uppercase forms grant no reset authority; separately queued triggers inherit
  none. Completed resets suppress recovery Enter into observed successors; old compaction evidence cannot confirm a post-reset compact.
- Expected refusals are ordinary results: before bytes, not sent permits retry; after text, step not confirmed retains
  text_written/enter_written, with written meaning the complete pair. Never clean up text-only residue or treat submitted:no alone as
  resend permission. ADR 0003 states observation limits. `test/trigger-clear-chain.test.js` runs [/clear,reply] through the watcher and
  session-transitions.js re-key while verifying step 0; it must reach the successor rather than session exited during wait.

### Session handle (2026-09-08, issue #220)

- trigger-watcher.js delivery writes/probes through handle:{write,isAlive}, never session.pty/raw PID. Entries carry host:null and
  kind:local-pty locally; tmux attach sets nonnull host, kind:remote-attach and session.handle (main reads kind, watcher does not).
  createLocalSessionHandle wraps ptyProcess.write and signal-0 process.kill(pid,0), treating EPERM as alive. Local host==null uses that
  handle; remote attach uses its own; unattached remote sockets construct none.
- resolveHandle(entry) wraps entry.ptyProcess when entry.handle is absent, preserving hand-built {ptyProcess,cwd} contexts in
  `test/trigger-watcher.test.js`. Supplied ctx.isPtyAlive overrides handle.isAlive entirely, allowing death simulation without killing a
  process. See session-cache.md, "Remote hosts — tmux attach".

### Remote socket targets (issue #437)

- Live local/tmux-attached entries precede ctx.remote and preserve composer gates; exited panes may resolve to sockets. Optional remote
  getter reads global remoteTriggers at trigger time, default false in public/setting-defaults.js SETTING_DEFAULTS, from db.js cached
  settings (external edits require restart); no UI. This opt-in controls trigger-directory writers' reach to unattached sessions; sandbox
  bind policy remains separate.
- Each poll gets a fresh remote dependency and one settings-derived enabled-alias set; pass its predicate to findSessionAliases without
  per-alias/second settings reads. Disabled descriptors may remain cached: listing alone is not authorization. Zero aliases→not found;
  multiple→refusal naming all. Never accept alias/descriptor/PID/socket path from trigger fields. Shared adapter validates main-side socket
  path, refuses Windows pipes without key-file reads, probes PID and includes session ID in NDJSON; prompt uses stdin only, with no new
  spawn site in trigger modules.
- Socket targets support one command, wait:none/idle, timeout_ms and expectedCwd. Normalize remote cwd with path.posix.normalize,
  case-sensitive on every platform, stripping trailing slash except root; missing cwd refuses. Refuse chains because pulls cannot prove
  inter-step readiness. Keep session lock through idle wait and adapter send.
- Idle polling uses pollLoop/unref'd timers and never refreshes a host. Descriptor lists precede completed-pull at: remember first at≥wait
  start, accept only a later strictly larger at from the SAME host. That second fetch started after first completion, proving post-start
  fetch rather than idle-now. Freshness can lag one refresh cycle + latency + one IDLE_POLL_INTERVAL; obtaining two pulls costs roughly two
  refresh cycles plus latency and can exhaust MAX_TRIGGER_TIMEOUT. No host/local-clock settle comparison; host changes refuse.
- Fresh idle permits send; busy/waiting/shell wait with distinct deadline reasons. Unknown/absent fresh status refuses immediately; fewer
  than two post-start pulls→REASON_REMOTE_NO_FRESH_PULL, shell→REASON_REMOTE_SHELL. Missing/disabled target→session exited during wait.
  Recheck attachment on every poll and just before send. For none, age budget is 2 * normalizeRefreshMs(remoteRefreshMs); null/older at
  refuses with last refresh error. Newly started IDs remain absent until listed.
- Socket queues bypass composer politeness/dialog hold, Enter retry, busy-edge/transcript verification and post-send confirmation. Success
  carries channel:"socket", host, pre-write descriptor status/status_updated_at/pulled_at with absent status fields null,
  submitted:"assumed", submit_retries:0. Ordinary commands omit submit_confirmed; /compact explicitly adds submit_confirmed:false and
  compaction_observed:false. Definite failures→not sent, dead PID→target process not running, maybeWritten→send
  unconfirmed/written:"unknown"; ambiguous writes are never safe automatic retries.
- Send and triggers share one adapter: reserve dedupe key and alias/session token before runner invocation (DEDUPE_WINDOW_MS,
  RATE_CAPACITY, RATE_REFILL_PER_MS, DEFAULT_SEND_TIMEOUT_MS). Definite failures refund; timeout/unknown exits retain tokens. Timeout
  retains dedupe, other nonzero exits release it. Prune only fully refilled buckets without pending sends; depleted history and pending
  refund-callback buckets survive.
- REMOTE_FORMAT_RE refuses the WHOLE command before prefix/idle handling for Unicode Cf, Default_Ignorable_Code_Point, U+2800, U+034F,
  U+FE00–FE0F/U+E0100–E01EF or U+E0000–E007F anywhere, including Hangul fillers, U+17B4/B5, U+180B–180F/U+2065. REASON_REMOTE_FORMAT is
  "the command contains an invisible format character or blank that cannot be sent to a remote session; nothing was written", with
  error:not sent/submitted:no. Never strip these characters; ZWJ emoji, variation-selector hearts, soft hyphens and RTL marks refuse, plain
  emoji passes. Local/live-tmux delivery stays unchanged.
- UNVERIFIABLE (external CLI): whether socket parsing strips these characters; the format guard does not depend on it.
- Trim only for prefix checking, preserving plain prompt text. Case-sensitive REMOTE_SLASH_COMMANDS permits exact /compact and /clear only,
  no arguments, sent from constants. First non-whitespace !/# refuse before waiting with REASON_REMOTE_BASH/REASON_REMOTE_MEMORY; other
  slash commands use REASON_REMOTE_SLASH. Fullwidth U+FF01/FF03/FF0F get the corresponding refusal (NFKC-equivalent prefixes), without
  normalizing prompts; fullwidth compact/clear never matches exact allow-list. Keep all four reasons as documented in docs/automation.md,
  "Remote trigger targets". Mid-prompt !/# and fullwidth equivalents remain text.
- UNVERIFIABLE (external CLI): mid-prompt !/# socket effects and queuing during a permission dialog. L1–L7 require a real host and isolated
  running instance.
- Tests use the real file watcher with fake descriptors and the real context/indexer for host enablement. Polling fixtures must keep a
  ref'd interval in finally-protected scope on Node 20/22 while production timers remain unref'd; U4/U20 prove guards only. See
  `test/trigger-remote.test.js`.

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
