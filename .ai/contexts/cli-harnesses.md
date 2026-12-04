---
covers:
  - "main.js"
  - "src/main/harnesses/claude.js"
  - "src/main/harnesses/codex.js"
  - "src/main/harnesses/contract.js"
  - "src/main/harnesses/index.js"
  - "jsonl-scan.js"
  - "read-session-file.js"
  - "scripts/launcher-env.js"
  - "session-cache.js"
  - "src/main/usage/codex-usage.js"
---

# CLI harness port

A harness is one CLI's adapter: where its transcripts live, how a transcript becomes an index row, how a launch
is built, and how its terminal title and notifications map to busy/attention. `src/main/harnesses/` registers
Claude and Codex. The design follows Ali Basiri's upstream commits `ac72985f` and `f5e38a75`; the fork's
transcript and lifecycle implementations stay in place. Callers read the adapter (`getHarness(runtime)`), never
a runtime name.

## Isolated developer launchers (#1314)

`scripts/launcher-env.js` owns `buildLaunch` (`scripts/test-pr.js`), `isolatedEnv` (`e2e/fixtures.js`) and
`writeRefusingStubs` (test-pr). It has no Electron or Playwright dependency, so the environment boundary is
tested with plain `require`.

- Both isolated modes set `CODEX_HOME` to `<temporary HOME>/.codex` and drop inherited spellings
  case-insensitively. The default test-pr mode keeps the user's Codex home.
- `src/` has no other harness-state override: `CODEX_HOME` also controls Codex usage credentials and full-read
  roots; `SWITCHBOARD_DATA_DIR` and `SWITCHBOARD_TRIGGERS_DIR` already point inside the disposable home; Claude
  paths derive from that home and `CLAUDE*` overrides are dropped. `XDG_RUNTIME_DIR` selects a managed-browser
  socket location, not a harness history root, and stays available to desktop runtime services.
- Both isolated modes also drop inherited `ZDOTDIR`, `BASH_ENV`, `ENV`, `PROMPT_COMMAND` (an exported
  `. ~/.bashrc` reloads it before each prompt) and `INPUTRC`, which would make a plain terminal's zsh or bash
  read the user's real shell config (`plain-terminal-shell.js` falls back to the disposable `HOME` when `ZDOTDIR`
  is absent), and point `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_STATE_HOME` inside the
  disposable home. The default test-pr mode keeps all of them.
- `writeRefusingStubs` installs refusing Codex stubs (shell, cmd, PowerShell) in the first PATH entry.
  `ALLOW_CLAUDE=1` omits only the Claude stub, keeping Codex refused and the home isolation intact.
  `buildLaunch` does not take `allowClaude`; only stub installation varies with it. E2E fixtures install no stubs.
- The e2e drop rule (`DROPPED_ENV`) matches the `CLAUDE` and `GIT_` prefixes and the exact names `CODEX_HOME`,
  `HISTFILE`, `ELECTRON_RUN_AS_NODE`, `ZDOTDIR`, `BASH_ENV`, `ENV`, `PROMPT_COMMAND`, `INPUTRC` and the four
  `XDG_*_HOME` roots, case-insensitively.

Tests: `test/launcher-env.test.js` (both builders, inherited/unset and mixed-case Codex homes, default-mode
preservation, stub lookup with both Claude modes); `test/test-pr.test.js` (the `main()` launch environment and
stub files in both isolated Claude modes, including an inherited `CODEX_HOME` sentinel outside the disposable
home). This is a unit boundary: live launchers, Electron and Playwright stay CI validation (`docs/testing-a-pr.md`,
`docs/e2e.md`).

## Custom launch arguments (#1202)

- `SETTING_DEFAULTS` owns empty `customArgs` and `codexCustomArgs`. `validateCustomArgs`
  (`public/setting-defaults.js`, used by the Settings renderer and every main-process command builder) rejects
  non-strings, C0/C1 controls, DEL and Unicode line/paragraph separators. The fields are textareas so pasted
  newlines stay visible to validation instead of being stripped by a single-line input. Save validates before
  writing either scope; dirty tracking includes textareas.
- `customArgsForLaunch` (`src/main/terminals/shell-profiles.js`) resolves launch options first, then the stored
  scopes, using the resolved cwd. Claude inherits project then global, and an explicit empty project value
  disables inheritance; Codex is global-only. Dialogs forward the effective Claude options; main also resolves
  settings for schedules. Remote launches read only global arguments, ignoring local project settings and
  forwarded overrides; the remote adapter launches Claude, so Codex's field stays global-only.
- `codexCommand` fixes its binary to Codex and delegates the shell encoding to `claudeCommand`; each receives
  only its own selected field.
- No surface previews the assembled command before launch; main builds it.
- Custom text is raw shell syntax appended after the generated argv, before prefix/cwd and SSH/tmux transport
  wrapping. It is not one argv token, and command-length checks include the suffix. Windows cmd/PowerShell
  schedules split literal quoted custom tokens, append them to the generated argv and keep the direct
  executable/npm target resolution (`schedule-runner.md`, "Windows launches"). Sandbox replacement commands append
  the same validated text. Remote scripts keep the validated base command's space join, append nonempty custom
  text as typed for the remote POSIX shell, then apply the `shellSingleQuote` layers.
- PowerShell: the helper receives the shell-parsed custom tokens and keeps its native argv encoding, behind a
  bare `--`: `__switchboard_launch '<program>' '<token>'... -- <custom text>`. The helper declares no `param()`
  block and takes the program from `$args[0]`, shifting the rest (`$__sbCmd=$args[0];$args=@($args|Select-Object
  -Skip 1)`): a named parameter could be bound by an abbreviated flag in custom text (`-__s x` replaced the
  launched program). PowerShell consumes the first bare `--` of any function call as its end-of-parameters
  marker, even without `param()`, so the generated `--` is the one consumed and a `--` typed in custom text
  reaches the program, as when PowerShell runs a native command directly (Windows PowerShell 5.1 behaviour,
  external to the repo). A `-name:value` token is still split in two by PowerShell's parser before the helper
  runs. The helper resolves whatever `Get-Command` finds (for an npm install on Windows, the `codex.ps1` shim), and
  `powershellLaunch` takes the binary.
- No custom arguments reach: attach to an already running daemon/remote process, internal Claude management
  commands, and background `--bg` dispatch through `runClaudeCommand`. No CLI or shell is executed to validate
  the text.

Tests: `custom-session-args`, `dom-settings-nav` and the launch/extraction suites; live transports remain a
separate qualification boundary.

## Codex startup observations (#1152)

- `listFolders({ strict: true })` and `listTranscripts(dir, { strict: true })` retain ENOENT/ENOTDIR as absence
  and propagate other enumeration failures; ordinary callers stay permissive.
- `readTitleSnapshot()` returns the effective title Map with its source observation only after a complete, stable
  read; an unknown observation returns null. `matchesTitleSnapshot()` checks the current home and the full source
  observation. Last valid title entries and blank-to-null semantics are unchanged.
- `readSessionFile(file, folder, { startup: true, outcome, titleSnapshot })` finishes the selected rollout and
  sets an outcome of row, excluded, deferred, absent or failed (`excluded-early` is internal: the worker turns it
  into excluded or deferred). Stable exclusions are persisted as Codex-only negative observations in folder
  metadata (#1195), without a session row; the worker validates the source observation before recording one.
  Unindexed subagents keep their bounded header read (`allowSubagentEarlyStop`). Non-startup parser output is
  unchanged.
- Startup body selection does not restrict watcher/adoption candidates or change launch tags, fork ownership or
  resume UUIDs. `session-cache.md` owns the day selector, metadata-only name repair and root relocation contracts.

## The adapter contract

`src/main/harnesses/contract.js` defines TranscriptStore, TranscriptParser, Launcher and ActivityClassifier on one
flat adapter, with an optional UsageProvider. Provenance: the upstream paths `harnesses/index.js`,
`harnesses/claude.js`, `harnesses/contract.js` (here under `src/main/harnesses/`).

- Store arguments follow upstream: `listFolders()` returns folder keys, `folderPath(key)` resolves a key to an
  absolute directory, and `listTranscripts(dir)` takes that directory and returns absolute transcript paths.
  `folderForProject(projectPath)` may return null when a store does not group by project. Claude enumerates
  parent, preferred subagent and legacy subagent transcripts through the fork helper (`enumerateSessionFiles`).
- Required members: boolean `groupsByProject` (Claude `true`, Codex `false`), `sessionIdFromPath(filePath)` (cache identity) and
  `needsIdDetection({isNew, options})` (launch predicate). Claude's identity is the basename without `.jsonl` for
  parents and `sub:<parent>:<agent>` (`subagentSessionId`) for subagent transcripts under its projects root,
  matched through `classifyTranscriptPath` to the parser's preferred and legacy subagent identities. Claude's
  `needsIdDetection` is true only for `options.forkFrom`: a fresh launch accepts `--session-id`, a fork mints its
  own id. The fourth `readSessionFile` argument is adapter-specific options (Claude: `parentSessionId` and
  deduplication options), not a previous row.
- `assertHarness()` validates `id`/`label`/`binary`, `folderPrefix`, the boolean `groupsByProject`, every required
  method, the boolean `capabilities` and the optional `usageProvider`. Passing it does not make a CLI launchable:
  the detection predicate, transcript matching and identity reconciliation are routed into the lifecycle by
  "Launching through the harness". Semantic conformance is exercised against isolated storage in the contract
  tests.
- Features use `capabilities` (`subagents`, `continuations`, `liveElsewhere`, `bgJobs`, `ideBridge`, `sandbox`,
  `schedule`, `remote`, `deleteTranscript`; `CAPABILITIES` in `src/main/harnesses/contract.js`), never
  runtime-name comparisons. The flags describe the CLI integration; platform, host and settings checks still
  decide whether a feature is usable for a launch.
- Registry (`src/main/harnesses/index.js`): holds Claude and Codex under their upstream names, Claude being the
  fallback for an absent or unknown runtime. `harnessForFolder()` calls `parseFolderKey()` first so a remote alias
  is removed before matching a runtime folder prefix; it selects an adapter only and does not resolve a remote
  mirror or change remote policy. `transcriptPath()` respects an explicit `sessionFile`; the Claude fallback
  delegates subagent-aware resolution to `read-session-file.js`. The directory ships through `build.files`
  `src/**/*`, receives the Node ESLint rules and is included in the module-layout resolver.
- Claude delegates to the fork's transcript parser/enumerator, project-path derivation, encoder, continuation
  resolver, CLI live-state reader, cached background-job reader, Windows binary resolver and title activity
  classifier. Requiring an adapter starts no watchers, processes or database connections; filesystem methods read
  only when called, and the job and live-state readers keep their own module initialization requirements.
  `createClaudeHarness({projectsDir})` supports isolated transcript roots without changing global state.
- Argv: main calls the pure `buildLaunchArgs({sessionId, isNew, options, name})` after resolving whether a
  transcript exists and filtering worktree requests for a non-git spawn directory; `isNew` is the resolved
  `startsFresh` decision, including the existing fork precedence. On resume, `name` comes from `session_meta.name`
  and only for Claude, which emits `--name` only when `validCanonicalName` accepts it; a fresh launch passes any
  nonempty string name. Codex never emits `--name`. Git detection, actual cwd selection, attach, sandbox
  wrapping, the pre-launch shell prefix, shell quoting and MCP/IDE startup stay in main. Characterization tests
  run the shipped argv block against golden arrays (`harness-launch.test.js`).
- Claude forks include `--session-id <tabId>` alongside `--resume <sourceId>` and `--fork-session`; identity and
  fallback invariants live in [cli-session-state.md](cli-session-state.md#fork-tab-identity). The sandbox bind
  list delegates to the adapter's shared `parseAddDirs()` so both consumers split commas and trim whitespace
  identically.
- Browser flag: Claude's pure builder emits `--chrome` only for `claude-in-chrome`, including an old exact
  `chrome: true` option when no explicit mode exists (`normalizeBrowserSettings`, shared and non-mutating, in
  `public/setting-defaults.js`). Off, invalid and Managed modes emit no browser flag, and an explicit mode always
  wins over legacy Chrome. The managed value is parsed but not offered in Settings (`managed-browser.md`). Main
  calls the builder synchronously at the existing launch extraction anchors.

### The writer's `runtime` and `sessionFile` columns

The writer's writable column reconcile adds `runtime TEXT DEFAULT 'claude'` and `sessionFile TEXT`. It does not
set `mustReindex`, clear rows or change numbered migrations. Readonly opens perform no schema changes, so
`session-index-store.js` prepares its `cacheUpsert` statement on first use: preparing it eagerly would fail a
readonly open of a store that has no `runtime` column yet. Existing named-column upserts keep their arguments and
preserve the new columns on update. Codex rows fill both (`runtime: 'codex'`, `sessionFile`).

Tests: `harness-contract.test.js`, `harness-launch.test.js`, `harness-schema.test.js`, `module-layout.test.js`,
`session-launch-guards.test.js`. The schema test uses `test/fixtures/conversation-store.cjs`, which loads
unwrapped production source with a filename and tries native SQLite before falling back to `node:sqlite` (the
local better-sqlite3 binary may target Electron); it accepts readonly opens so the regression can verify they
never migrate. Tests skip when neither backend is supported, including Node 20 with an incompatible native ABI.
They exercise real SQLite and the writable-store reconciliation, not the worker transport or Electron's binding;
the SDK-entrypoint migration uses the same fixture instead of launching Electron.

## Codex adapter (#821)

`src/main/harnesses/codex.js` is a port of Ali Basiri's upstream adapter (doctly/switchboard `896783ba`,
`e71e6f0c`, the title index of `fe7fba01`, the viewer half of `966715db`, the argv builder of the final
`upstream/main:harnesses/codex.js`), re-shaped for the fork's contract.

- Store: `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl` (`CODEX_HOME` defaults to `~/.codex`). Folder
  key `codex/YYYY/MM/DD` (`folderPrefix`); `groupsByProject` is false; the project is `session_meta.payload.cwd`,
  read per transcript and trusted as is (the #385 cwd check is Claude's folder-name check and cannot apply to a
  date folder). `folderPath(key)` accepts the key with or without the prefix and returns null for anything that is
  not exactly `YYYY/MM/DD`, so a stored key can never resolve outside the sessions root. `watchFolderKey(parts)`
  maps a watcher's relative path to its folder key, null for anything shallower than `Y/M/D/rollout-*.jsonl`.
- Identity: the file name's uuid (`sessionIdFromPath`); `session_meta.session_id` is the lineage root repeated by
  every resume. `transcriptPath(row)` is `row.sessionFile` or null: a Codex path cannot be rebuilt from an id.
- Parser: only `response_item` messages count (older versions duplicate them as `event_msg`); developer-role
  messages and injected user turns are skipped. Injected means the text starts with a lowercase tag
  (`INJECTED_RE`, e.g. `<environment_context>`, `<turn_aborted>`) or with `# AGENTS.md instructions`: rollouts commonly open with that record, which would otherwise become the
  summary. The parser does not require it. Subagent rollouts
  (`thread_source==='subagent'`, `parent_thread_id`, `agent_path`, `agent_nickname`; `isSubagentMeta`) return
  null: Codex refuses to resume them. A rollout with no cwd, no summary or no counted message also returns null.
  `created` is the earliest timestamp of any parsed record (usage records included), falling back to the file's
  birth time; `modified` is the latest counted message's timestamp, falling back to `created`. The file is scanned one line at a time through `scanLines` (`jsonl-scan.js`), never read whole.
- Row fields: `runtime: 'codex'`, `sessionFile`, `fileSize`, `customTitle: ''` and `entrypoint: ''` (known-empty,
  so the Claude title and SDK backfills never open a rollout through a Claude path), except that a rollout whose
  `session_meta.payload.originator` is in `HEADLESS_ORIGINATORS` (`codex_exec`, a non-interactive `codex exec`
  run, i.e. automation) carries `entrypoint: 'sdk-codex-exec'` (`HEADLESS_ENTRYPOINT`). `hiddenSdkSessionIds` then
  hides it under the same `hideSdkSessions` setting as a Claude Agent SDK session, with the same open-tab and
  working-set exemptions (#1145). `codex_cli_rs`, `switchboard_*` and any other originator stay `''`. The mark
  comes from the `session_meta` originator only: a `codex exec` thread later resumed interactively keeps its
  originator and stays hidden.
- Re-read after #1145: on first open the store (`codex_exec_entrypoint_version`, `session-index-store.js`) nulls
  `fileMtime` on `runtime = 'codex'` rows and `indexMtimeMs` on the `codex/` folder meta, keeping the folder
  inventory discoverable. The next reconciliation re-reads existing rollouts once and stamps the mark; if a date
  directory or the sessions root disappeared while the app was closed, the normal missing-folder path removes the
  stale rows and search entries.
- Metrics: `dailyMetrics` per date x model from `turn_context.payload.model` and `token_usage_record.payload.usage`
  (`cached_input_tokens` -> cacheRead, `cache_write_input_tokens` -> cacheCreation; tool calls counted from
  `custom_tool_call`/`function_call`); buckets with no counts are dropped. Decided (JB, 2026-10-28): Codex sessions
  count in the heatmap and stats; do not revert. Pinned by `harness-codex.test.js` ("daily metrics come from
  turn_context models and token_usage_record usage").
- Titles: `$CODEX_HOME/session_index.jsonl` (`{id, thread_name, updated_at}`, newest record wins, an empty newest
  clears). The adapter writes the name into `aiTitle` at read time so a Switchboard rename still wins.
  `titleIndexMtimeMs()` joins the folder freshness stamp (`harnessFolderIndexMtimeMs`) so a `/rename` with no
  transcript change is picked up by the next reconcile pass, not by the watcher (the index sits outside the
  sessions root).
- Contract fit: `groupsByProject` false, `folderForProject` and `deriveProjectPath` return null, `listTranscripts`
  takes the directory, `sessionFile` is authoritative, and `needsIdDetection({isNew})` is true for every fresh
  launch, forks included. The launcher ignores a temporary or pre-assigned id for a fresh launch and uses the real
  id for resume.
- Capabilities: all false, including `deleteTranscript` (Claude true). Its activity methods are routed into main
  as described in "Busy and attention per harness".
- Models: `readModelCatalog()` reads `$CODEX_HOME/models_cache.json` (`slug`, `label`, `efforts`, `defaultEffort`,
  `visible`) for `get-harness-models`; Claude has no catalog.
- Argv (`buildLaunchArgs`): always the four `-c tui.*` overrides (notifications on, method `osc9`, condition
  `always`, `terminal_title=["activity","project-name"]`), prefixed by `fork <id>` or `resume <id>`. Options are
  validated against `SANDBOX_MODES`, `APPROVAL_POLICIES` and `REASONING_EFFORTS`; `dangerouslySkipPermissions`
  maps to `--dangerously-bypass-approvals-and-sandbox` and replaces sandbox/approval; `--add-dir` is emitted only
  for `workspace-write` or `danger-full-access` without the bypass; `initialPrompt` is appended only to a fresh,
  non-fork launch. Claude-only options are ignored.

## Launching through the harness (#822)

Port of Ali Basiri's `7fe005eb`, `89440a33`, the fork part of `966715db`, the Codex part of `632dc9d5` and the
argv rules of `809b7546`, on the fork's launch site.

`open-terminal` resolves `launchHarness` once, from `sessionOptions.runtime` (a fork or a picker choice) or the
cached row of the session being resumed or forked (`getCachedSession(resumeSourceId).runtime`), Claude when
neither says. Everything downstream reads the adapter:

- `resolveSessionRealCwd` and the pre-spawn snapshot of `.jsonl` files (`projectFolder`, `knownJsonlFiles`,
  `continuationSnapshot`) run only for a `groupsByProject` store; a Codex session has `projectFolder: null`, which
  keeps it out of `detectSessionTransitions`' fork and continuation detection. On resume or fork, a
  non-project-folder harness uses the source cached row's raw `projectPath` as `spawnCwd`; its sidebar project
  group may be the parent repository. A missing recorded directory is refused for both harnesses ("Cannot open
  session: its worktree|project directory <path> no longer exists") instead of falling back to the group.
  `pendingLaunch.projectPath` remains `spawnCwd`, so grouping never changes Codex's cwd-based launch ownership
  evidence.
- "Start instead of resume" checks the transcript through the adapter: Claude's `sessionTranscriptExists`,
  otherwise `fs.existsSync(transcriptPath(row))` on the row's `sessionFile`. A Codex row whose rollout vanished
  launches fresh.
- `launchHarness.buildLaunchArgs(...)` builds the argv and `claudeCommand(shell, argv, { binary:
  launchHarness.binary })` names the binary (`codexCommand` for Codex; `powershellLaunch` takes it too).
- `launchSandbox` is `sessionOptions.sandbox && capabilities.sandbox`; MCP/IDE emulation needs
  `capabilities.ideBridge`; both are off for Codex and the sandbox badge follows `session.sandbox`. The bg
  `attach` path is reached only from Claude job rows. The trigger watcher's idle wait reads the busy state
  `wireSessionPty` derives from the terminal title, so Codex busy/idle reaches it without more work.
- `launchHarness.launchEnv(sessionId)` is merged into the PTY environment for every non-resume launch (Codex:
  `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` set to `originatorTag(id)`, `switchboard_` plus the alphanumeric
  characters of the id; Claude has none).
- The session record carries `runtime` and, when `needsIdDetection` says so and the adapter has `matchesLaunch`, a
  `pendingLaunch` `{ tag, forkFrom, projectPath: spawnCwd, spawnedAt }`. A resume never has one
  (`launchMode !== 'resume'`).

### Launching: a session that learns its id afterwards

Codex refuses a pre-assigned id and writes nothing until the first turn, so a new or forked Codex session runs
under the renderer's temporary uuid until its rollout appears. `session-transitions.js` owns the adoption:

- `resolvePendingLaunches(harness, candidatePaths)` reads each candidate's head once (`readLaunchSignals`, 64 KiB;
  nothing for a half-written first line, and a subagent rollout never matches), skips a transcript already live in
  another tab, and grades every (pending session, candidate) pair with
  `matchesLaunch(signals, pendingLaunch)`: `'tag'` when the originator is the launch's own tag, `'cwd'` for the
  cwd plus start-time fallback of a fresh launch (start no earlier than `spawnedAt - SPAWN_SKEW_MS`, 5 s), `false`
  otherwise.
- A fork launch (`forkFrom` set) is graded by its own tag only: `forked_from_id`, the start time, the parent's
  inherited tag or a sibling's tag are never fork evidence. Decided (2026-11-20): no guessing for a fork; do not
  revert. Pinned by `codex-launch-ownership.test.js` ("a fork is graded by its own tag only"). Whether `codex fork`
  honours `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` is not measured; if it copies the parent's originator instead, a
  fork stays under its temporary id for the tab's lifetime, which is the accepted outcome.
- The cwd fallback refuses a rollout whose originator is any `switchboard_` tag and a rollout whose header
  declares `forked_from_id`: such a rollout belongs to some fork, so a fresh launch open beside an untagged fork
  in the same cwd cannot take its rollout, and the fork stays pending.
- Adoption is exact first: a candidate graded `'tag'` by a pending session goes to that session, and nothing else
  may take it. `session-transitions.js` keeps, per candidate id, every pending launch the candidate ever matched
  (`launchMatches`, reset by `init`). A remaining candidate is adopted by the cwd fallback only when it has only
  ever matched one launch, that launch is open, and that launch matches exactly one such candidate. A rollout once
  ambiguous between two fresh launches is latched for its lifetime: a sibling exiting, its tab being closed or the
  other rollout vanishing never makes it adoptable, because uniqueness among the sessions still open is not
  ownership evidence. The latch starts at the first observation: a fresh launch in the same cwd that exits before
  the first detector run is not in it, so the cwd fallback can still hand its rollout to the sibling (known, not
  closed; the fork case is closed by the tag-only rule). Untagged forks stay under their temporary ids for the
  tabs' lifetime (the sweep keeps running while they are open); a tagged rollout settles its own side.
- A match goes through `rekeySession(tempId, realId, session, [], kind)` with `kind` `'new'` or `'fork'`, the same
  path as a Claude fork. Main's metadata callback calls the writer only for `kind === 'background'`: Codex
  adoptions persist no metadata rekey. `publishRekey` moves `activeSessions`, status generations, the MCP server
  and activity, records the re-key (`currentSessionId`, which trigger targets resolve through) and sends
  `session-forked`, which the renderer handles by re-keying the tab, pending row, restore set and task records; it
  skips the continuation snapshot when the session has no `projectFolder`.
- The harness watcher (`startHarnessWatchers` in `main.js`, 500 ms debounce) resolves pending launches against the
  folder's transcripts before indexing it, so the row and the re-key land in the same beat. `armLaunchSweep()` runs
  `sweepPendingLaunches()` every 3 s while something is pending (rollouts with an mtime within 60 s of the earliest
  spawn), as a backstop for a dropped watch event, and stops itself.

`liveElsewhere`: Codex has no `~/.claude/sessions/<pid>.json` equivalent. The process scan finds nothing for a
Codex id, so the IPCs answer "no live process known" and the sidebar shows the row's liveness as unknown, the
wording a Claude row without a descriptor gets. `capabilities.liveElsewhere` is false and the delete guard refuses
the row before that check.

Renderer: `forkSession` passes `runtime` and `runtimeLabel` of the forked row in the options; `launchNewSession`
copies them onto the pending row so the badge shows at once. A fresh entry of the saved working set carries the
pending row's `runtime` (`persistWorkingSet`, including held entries), and `runRestore` passes it back with the
label from `get-harnesses` when it starts such an entry anew: a fresh Codex tab quit before its first prompt
restarts on Codex, not on the default CLI (`restore-fresh-runtime.test.js`). The `canLaunch` projection is `true`
for every row.

Tests: `harness-codex-launch.test.js` (argv goldens, tag and env, matching grades, head reading, the shell binary,
the extracted launch block against a Codex row with and without its rollout, the re-key through
`session-transitions`, two forks of one parent with and without tags); `codex-launch-ownership.test.js` (a tagged
rollout stays with its exited, removed or already adopted owner; an untagged fork rollout stays pending before and
after the first observation, with one or two forks open, and is not donated to a fresh launch open in the same
cwd).

## Busy and attention per harness (#823)

Port of Ali Basiri's `eddc0d60` and the activity half of `e0cd4dde`. The contract requires
`classifyNotification(message)` -> `'attention' | 'idle' | null` next to `classifyTitleActivity`, whose result may
carry `attention: true`.

- `wireSessionPty` (`main.js`) resolves `const sessionHarness = getHarness(session.runtime)` once per data chunk
  that contains an OSC and classifies the OSC 0 title through it. Claude's classifier is the fork's
  `classify-title-activity.js` unchanged (idle glyph, spinner ranges, the fallback a plain terminal does not get).
  Codex's reads the `activity` item the launch pins into the title: a braille frame (U+2800 to U+28FF) is busy,
  "Action Required" is attention, any other nonempty title is idle, an empty title says nothing; there is no idle
  glyph.
- Attention from a title is forwarded on its rising edge only (`session._titleAttention`) as
  `terminal-notification(id, title, 'attention')`, so a title that repeats every frame raises one notification. An
  attention title is neither busy nor idle, so the busy state it interrupts stays as it was until the next spinner
  or plain title.
- OSC 9: the `9;4` progress branch is harness-agnostic and `4;0` stays ignored. Decided (JB, 2026-10-28): `4;0`
  stays ignored; do not revert. Pinned by `harness-activity.test.js`. Codex emits no `9;4` (assumed from upstream,
  not measured). Any other OSC 9 is sent as `terminal-notification(id, message, kind)` with `kind =
  sessionHarness.classifyNotification(message)`. Claude's rule is the renderer's historical regex
  (`attention|approval|permission|needs your|wants to enter` -> attention, `waiting for your input` -> idle, else
  null); Codex's is `Approval requested...` -> attention, any other nonempty message -> idle (Codex sends exactly
  those two kinds, the second being its final message when a turn completes).
- `preload.js` forwards the third argument. The renderer's `terminalNotificationState(message, kind)`
  (`public/app.js`) takes an explicit kind first and falls back to the regex when main sent none, so an older main
  or a Claude message without a kind behaves as before; `attention` sets `setAttention` when the session is not the
  active one, `idle` marks it response-ready through `setActivity(false)`. The activity trace records `kind` on
  `osc.notify` and `attention` on `osc.title`.
- The trigger watcher's idle wait reads the same `_cliBusy` state.

Tests: `harness-activity.test.js` (title and notification tables for both adapters, the renderer function through
`loadAppFunctions`, the extracted `wireSessionPty` fed Codex titles and OSC 9 messages).

## Picker, toggles and settings (#824)

Port of the picker and toggles of Ali Basiri's `ecd687f0`, `62e10fb9` and `e0cd4dde`. The Codex usage gauge is a
separate, opt-in feature (#1139, off by default, `showCodexUsage`): `src/main/usage/codex-usage.js` reads
`$CODEX_HOME/auth.json` (default `~/.codex`) and calls a chatgpt.com endpoint only when the setting is on, behind
the `get-codex-usage` IPC. It does not go through the contract's optional `usageProvider`. See `ipc-bridge.md`,
"Opt-in Codex usage (#1139)", for the fetch, backoff and footer grouping (#1209).

- Settings (`public/setting-defaults.js`): `disabledHarnesses: []` (the disabled list, so a CLI added later
  defaults to on), `codexSandbox`, `codexApproval`, `codexModel`, `codexEffort` (all `''`, meaning "leave it to
  codex's own config"), `codexCustomArgs` and `showCodexUsage: false`. `resolveDefaultSessionOptions` copies the
  non-empty Codex keys into the launch options; the Codex builder validates them and the Claude builder ignores
  them.
- Guard: `assertHarnessSettings(fields)` (`src/main/harnesses/index.js`) refuses a `disabledHarnesses` that is not
  a string list or that leaves no registered CLI on (`code: 'HARNESS_GUARD'`). It runs inside the writer, on
  `patchGlobal` (`session-index-commands.js`) and on a raw `setSetting('global', ...)`
  (`workers/session-index-writer.js`), so no forwarded read-modify-write can switch everything off (ADR 0004). The
  panel also locks the last checked toggle.
- Effects of a switched-off CLI: `prefixedHarnesses(disabledIds)` drops a non-default CLI from reconciliation, cold
  scan and harness watchers. Claude has explicit enabled-state checks before listing its projects in the cold
  worker and in reconciliation; `scanFoldersViaWorker` passes `disabledHarnesses` too, so the subset scans (bridge
  repair, remote hosts) walk nothing while Claude is off. A remote host's sessions are Claude sessions and follow
  the Claude switch: their rows are hidden with it and not rescanned until it is back on.
- The projects watcher keeps running while Claude is off, because it is the only detector of /clear, continuation
  and fork re-keys and of local transcript activity for the Claude tabs still open: its flush still calls
  `detectSessionTransitions` for each changed folder, but skips the workflow snapshot reads, `writer.refreshFolder`
  and `dropFolderRows`, re-checking the enabled state between awaited folder writes. Work already submitted to
  the writer can finish.
- `set-setting('global')` and `merge-global-settings` (both through main's `writeGlobalSettings`) call
  `restartHarnessWatchers` when the list changes: it restarts the harness watchers and opens the projects watcher
  only if none is running, so toggling Codex never drops the Claude watcher's queued batch.
  `buildProjectsFromCache` hides a disabled CLI's rows (`exclude(row, 'harness-off')`) and the picker skips it. Its
  cached rows are kept, so switching it back on costs one incremental reconcile. `prefixedHarnesses` filters on the
  setting only, not on `available()`: an enabled CLI whose sessions root is gone lists no folders, so its cached
  folders are reconciled and their rows dropped (the watcher checks the root itself; the cold scan walks nothing).
- IPC: `get-harnesses` and `get-harness-models(runtime)` (generic names rather than upstream's
  `get-codex-models`; see `ipc-bridge.md`). No `harnesses-changed` event: the toggle goes through
  `merge-global-settings` (global Settings Save), which already triggers `projects-changed`, and the picker asks on
  every open.
- Picker: `showNewSessionPopover` renders the Claude entries at once and, when `getHarnesses` answers, inserts one
  `popover-option[data-runtime]` per enabled non-default CLI before Terminal (keyboard order follows), then removes
  both Claude entries when the default CLI is switched off, moving focus to the first remaining entry first so the
  focus-out close does not fire. The entry launches with `runtime` and `runtimeLabel` in the options, which
  `open-terminal` resolves ("Launching through the harness") and the pending row badges.
- Settings panel: a global "CLI Agents" section on the Sessions page (Settings -> Sessions) with one toggle per
  registered CLI (lock on the last one, "Not installed here" for an unavailable one) and, when Codex is registered,
  the **Show Codex usage** toggle and a "Codex" group (sandbox, approval, model from `get-harness-models`, effort,
  custom arguments). The section is global only; project scope keeps its Claude overrides.

Tests: `harness-settings.test.js` (defaults, guard and writer refusal, disabled CLI hidden and skipped with rows
kept, the picker's async entry and its launch options, the picker without Claude, the IPC and preload wiring). The
settings panel's toggle rendering and save are not covered by a dom test.

### Streaming transcript scan

`jsonl-scan.js` (root, listed in `test/fixtures/root-app-modules.json`) is upstream's
`scanLines(filePath, startByte, onLine, endByte)` / `readHead`, plus an optional witness. It holds one 256 KiB
chunk (`CHUNK_BYTES`) plus at most 64 MiB for the current line; `onLine` may return false to stop. Above the
exported `MAX_LINE_BYTES` cap it discards the record through the next newline without converting it to a string;
an oversized unterminated tail is omitted and marked in the witness. The cap is shared by full readers, bridge
signature scans and incremental message counts, and tests lower the exported cap. A zero-byte read before the
observed EOF throws `ERR_JSONL_SHORT_READ`, a retryable startup deferral. Never read a rollout whole: tool output
makes rollouts reach hundreds of MB, and a JS string costs twice the file size.

### Harness folders in the index

`session-cache.js` keeps Claude's `refreshFolder` untouched and dispatches on
`harnessForFolder(folder).folderPrefix`: a prefixed key goes to `refreshHarnessFolder(harness, folder)`. See
`session-cache.md` ("Harness folders") for the scan, watcher and reconcile paths.

### The message viewer

`read-session-jsonl` resolves the row with `getCachedSession`, takes `harness.transcriptPath(row)` when the row has
a `sessionFile` and the Claude path otherwise, and maps records through the harness: `toViewerEntries(entries)` for
the whole-file read, `toViewerEntry` handed to `createTranscriptFollower().open(id, file, checkpoint, transform)`
for the follow/next modes, where it runs before the visibility filter and survives a park/resume. Claude's mapping
is identity. Codex's rewrites a message into a `text` block, a `reasoning` summary into `thinking`,
`custom_tool_call` / `function_call` into `tool_use` keyed by `call_id`, and their outputs into `tool_result` with
the same id; developer messages and injected user turns are dropped. The renderer never learns which CLI wrote the
file.

### Deleting a transcript

`delete-session-guard.js` takes a `transcriptRefusal(id)` hook, built by `harnessTranscriptRefusal(getCachedSession,
getHarness)`: a row whose harness has `deleteTranscript: false` is refused before any live check, naming the
sessions root to clean by hand. `delete-session-target.js` is Claude-layout code and never sees a Codex row.

### Capabilities in the renderer

`get-harnesses` returns each adapter's `capabilities` as a plain copy beside `id` and `label`.
`initTerminalBackgroundControl` (`public/app.js`) reads that list once at startup into `window._harnesses` (a `Map`
keyed by id) and repaints the header. `harnessBackgroundReason` looks up the open tab's `session.runtime` there,
and `backgroundActionReason` returns its answer: a harness with `bgJobs: false` makes Send to background disabled,
in the header, the sidebar menu and the exit dialog, with "<label> sessions cannot be sent to the background"
(#1234). In the exit dialog that reason comes before the row's `reason` from main's inventory, which for a Codex
tab is the unreadable-state refusal ("wait for its state to appear") because Codex writes no Claude state; main's
reason stays the fallback for every other row. A session with no `runtime`, an unknown runtime, or a listing that
failed or has not answered yet keeps the action enabled; main's `sendToBackground` stays the second line and
refuses a session whose state it cannot read. Tests: `send-to-background-renderer.test.js` R16 (Codex disabled,
Claude unchanged), R17 (a capability, not a runtime name, decides) and R18 (the exit dialog, over a refused row
from the real `inventory` and `backgroundRefusal`).

### The sidebar badge

`buildProjectsFromCache` projects `runtime` (defaulting to `DEFAULT_HARNESS`) and `runtimeLabel`, null for the
default harness and the adapter's `label` otherwise. `buildSessionItem` (`public/sidebar.js`) and the grid card
(`public/grid-view.js`) prepend a `.runtime-badge` when `runtimeLabel` is set; the renderer compares nothing to a
runtime name.

### Tests

`harness-codex.test.js` (parser, fixtures from upstream plus the AGENTS.md rule, the `codex_exec` mark against
other originators, titles, metrics, folder keys, viewer mapping), `codex-index.test.js` (`refreshFolder` over a
fake `CODEX_HOME`, reconcile listing, projection, the exec rollout hidden / listed / open-tab exemption, the
one-shot re-read of a pre-#1145 store, rollup exclusion, scan worker, store columns),
`codex-viewer-and-guard.test.js` (follower transform, delete refusal, badge, main wiring). A test that reads or
indexes the Codex store isolates `CODEX_HOME` through `test/fixtures/isolated-codex-home.cjs`
(`isolateCodexHome(t)`; covered by `isolated-codex-home.test.js` and `isolated-codex-home-hooks.test.js`): on a
machine with a real `~/.codex`, a test that does not will index it.
