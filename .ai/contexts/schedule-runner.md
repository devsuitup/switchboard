---
verified: 2217ee18 2026-11-29
covers:
  - "src/main/shared/normalize-project-path.js"
  - "public/schedules-view.js"
  - "src/main/schedules/run-schedule-now-target.js"
  - "src/main/schedules/schedule-background.js"
  - "src/main/schedules/schedule-delete-file.js"
  - "src/main/schedules/schedule-history-import.js"
  - "src/main/schedules/schedule-ipc.js"
  - "src/main/schedules/schedule-list.js"
  - "src/main/schedules/schedule-run-results.js"
  - "src/main/schedules/schedule-runner.js"
  - "src/main/schedules/schedules-tab-migration.js"
---

# Context: schedule-runner


## Purpose

- In-process, local-time cron consumes project `.claude/commands/schedule-*.md` files and starts headless Claude tasks, or opt-in local
  background jobs. The app must be running to check cron; `catch-up` can recover missed minutes. Files stay local; there is no cross-machine
  sync.

## Key files

- Main modules are siblings under `src/main/schedules/` (ADR 0005): `schedule-runner.js` owns cron, parsing, registry, seeding and file
  writes; `schedule-ipc.js` owns Run now/creator IPC; `schedule-background.js` owns job supervision; `schedule-run-results.js` owns results;
  `schedule-list.js` owns listing; `schedule-delete-file.js` owns deletion; `run-schedule-now-target.js` owns target resolution;
  `schedule-history-import.js` owns legacy import; `schedules-tab-migration.js` owns the default migration. Project/home schedule paths are
  unchanged.

## Public surface

- `startScheduler(log, runCommand, { resumeSource, stateDir, projects, resumeBackgroundRuns, onHealthChange })` returns `stop` with
  `getLastTickMinute()` and `getHealth()`. Main initializes `scheduleIpc.init` first, then supplies `powerMonitor`, the registry,
  `<dirname(DB_PATH)>/schedule-state`, background recovery and `notifyScheduleHealth`; callback throws are logged. `scanSchedules(log,
  projectPaths)` scans nothing without paths.
- Reuse `claimScheduleMinute`, `parseFrontmatter`, `cronMatches`, `createScheduleSession`, `buildScheduleCommand`, `resolveScheduleSandbox`,
  `skipMissedRuns`, `scheduleFileUnlinked` and `setScheduleEnabled`; their contracts are below. `schedule-ipc.init(log, runScheduleCommand,
  isPathAllowed, isProjectArchived)` registers creator/Run now handlers; `ensureScheduleCreatorCommand()` maintains the installed creator
  template. Also keep the exported `refusedScheduleBinds(addDirs, projects, home, baseDir)`/`scheduleBindRefusals`,
  `setListedScheduleEnabled`, `createScheduleFile`, `listScheduleFiles`, and the internal `cronFieldMatches` matcher when extending parsing.
  Creator IPC names are `get-schedule-creator-command` and `create-schedule-session`; installed path is
  `~/.claude/commands/create-switchboard-schedule.md`. Signatures: `claimScheduleMinute(stateDir, key, minuteMs, info)`,
  `buildScheduleCommand(sessionId, schedule)`, `resolveScheduleSandbox(cwd, getSetting, defaultValue)`, `skipMissedRuns(log, projects,
  stateDir, lastTickMinute = null)`, `parseFrontmatter(content)`, `cronMatches(cronExpr, now)`, `setScheduleEnabled(filePath, enabled, {
  projectRoot, rewrite })`.
- Headless `runScheduleCommand` returns `{ ok: true }` only on the child’s `spawn` event; archive/platform/bind refusals, synchronous spawn
  throws and pre-spawn errors return `{ ok: false, error }` with recovery text. Run now awaits that acknowledgement and treats a missing
  result as failure. Cron shares the launcher, logs and completion callback. This confirms process creation, not task completion.
- `reportRunExit` sends `schedule-run-exit` only to a live window/webContents: nonzero or signal exits, and exit 0 with `backgroundFallback`
  or `persistenceError`; other exit 0 is silent. Payload: `name`, `projectPath`, `sessionId`, `manual`, `code`, `signal`, `failure`, optional
  fallback/persistence text, and `outcome`/`error` for non-`exited` outcomes. Stderr stays in the log. No window means no queued restart
  notice; results still persist.
- `classifyRunExit` gives sandbox diagnostics precedence: a sandboxed run with a line beginning `bwrap:` at any nonzero exit, or
  `claude-sandbox:` at 125, is `sandbox`, except the wrapper’s exact `claude not found in PATH` diagnostic. That diagnostic, code 127, or an
  exact Claude command-lookup diagnostic is `claude-path`; other failures are `exit`. Warnings, skipped binds, debug lines, `.claude` paths,
  missing sandbox dependencies, API overloads and application errors naming a Claude model/agent do not prove a missing executable.
- Lookup patterns cover bash/sh shell-path forms, zsh/fish command-last forms including `zsh:1:`, quoted/unquoted env missing-executable,
  Windows spawn ENOENT, English cmd “not recognized”, and PowerShell command lookup diagnostics. Localized cmd exit 1 receives the generic log
  hint.
- Run now uses `Manual run <name>` in logs, ActivityWatch and live tracking/resume questions; exit IPC keeps the plain name plus `manual`.
  `memory-workfiles-view.js` subscribes once at script load, independently of the tab. Persistent B8 notices use `ScheduleRun:<sessionId>` for
  manual runs and `ScheduleRun:<projectPath>:<name>` for cron; cron failures replace the prior notice and accumulate a failure count since
  renderer load, unaffected by dismissal or success.
- Exit-notice IDs differ from launch refusals’ `RunSchedule:<filePath>`: a fast exit or retry cannot clear them. No modal or exit-success
  toast. Fallback uses `ScheduleBackground:<projectPath>:<name>`; persistence failure uses `ScheduleResult:<projectPath>:<name>`. Tests:
  `test/run-schedule-now-result.test.js` (real extracted launcher/IPC, disposable files, fake child events; module-specific loader checks
  eager/lazy stub consumption), `test/dom-schedule-run-exit.test.js` (preload → jsdom, persistent text and fast-exit ordering). Preload
  exposes `onScheduleRunExit`; the independent subscriber remains active while Schedules is hidden.

## Schedule project registry

- `scheduleRegistry(getSetting, setSetting, seed)` rereads `scheduleProjects` for `list`, `add` and `remove`; main’s writer-backed methods are
  asynchronous. Only absent/non-array data seeds; an empty array stays empty. Main awaits seeding before scheduler/trigger startup, including
  deletion-hold wait failure/timeout. Seeding before any session can run prevents a sandboxed session from planting a project into that seed.
  Claude launch and `add-project` register projects; `remove-project` removes them. Transcript cwd never
  continually enrolls projects. Main uses `scheduleProjects()` → `writer.scheduleRegistry(seed)` in `session-index-writer.js`; seed calls
  `listSettingKeys('project:')`.
- `initialScheduleProjects(listProjectSettingKeys)` seeds existing absolute local directories from `project:<path>` keys, plus transcript
  folders whose `verifiedTranscriptCwd` resolves/encodes back to the folder and whose project has a schedule and a `.git` file/directory.
  Setting keys have no host alias: a remote setting whose path also exists locally can seed that local directory. Other projects register on
  their first app launch. Keep the transcript-folder seed source: v0.0.85 ran schedules from every transcript folder, so dropping it would
  silently stop upgrading users’ schedules.
- The seed runs synchronously on the main thread, so `readProjectPathFromJsonl` reads each transcript through
  `extractCwdFromJsonl` (first 256 KiB), never whole: a large history otherwise stalls first launch (#1412). A cached folder path is verified as is;
  otherwise each transcript’s cwd is verified in turn, so a rejected one does not end the search.
- Accepted residual (maintainer decision 2026-10-02): a pre-upgrade planted folder with both `.git` and a schedule can enter the one-time seed
  and inherits its enclosing project’s sandbox setting. The `.git` check only excludes non-repositories; it does not establish trusted origin.
  See [session-cache.md](session-cache.md), “Transcript cwd trust”, and [sandbox.md](../../docs/sandbox.md), “Schedules”, for sandbox write
  boundaries. Sandboxed sessions can write only their own transcript folder under otherwise read-only `~/.claude/projects`.
- Registry, Archive checks and unarchive reset share `normalizeProjectPath`: `fs.realpathSync.native`, then slash normalization; only
  unresolved Windows paths are lowercased. Resolved Windows paths keep disk spelling, preserving case-sensitive directories; Linux/macOS keep
  case. Realpath aliases collapse on every platform. `add` keeps the existing spelling; `remove` removes all equivalents; reads collapse
  persisted/seed duplicates and invalid entries, keeping the first spelling. Writes occur on seed or cleanup. Read-time de-duplication repairs
  registries created before #607; preventing new duplicates alone would still allow those registries to launch two runs per tick.
- Preserve the surviving spelling: transcript folders and catch-up keys depend on it. Removed aliases’ records stay unused; no
  transcript/state migration occurs. Tests: `test/schedule-registry-paths.test.js` (disposable settings, platform seams, missing paths,
  aliases and resolved Windows case), `test/project-settings-archive.test.js` (legacy Hide with differing case yields one run).

## Schedule file format

- Use LF-delimited YAML-like front matter, not general YAML: `name`, `cron`, `enabled`, `slug`, `catch-up`, `run-as-background`, optional
  nested `cli`, then a self-contained prompt body. `name` defaults to filename; `slug` defaults to filename minus `schedule-`/`.md`. Only
  parsed unquoted lowercase `false` disables; quoted `"false"` remains enabled. `frontmatterFlag` accepts quoted/unquoted `true` in any case
  for exactly spelled `catch-up` and `run-as-background`.
- Cron has five fields (minute/hour/day/month/weekday), local `Date` semantics, day-of-month AND weekday, `*`, comma lists, ranges and steps;
  no `@daily`/`@hourly`, DST compensation or sub-minute precision. `buildScheduleCommand` returns `{ claudeArgs }`: `--resume <sid> -p "Run
  the scheduled task"`, then `--permission-mode`, optional `--model`, optional `--max-budget-usd`, `--allowedTools`, optional
  `--tools`, `--disallowedTools`, `--setting-sources`, `--append-system-prompt`, and one `--add-dir` per directory, in that order; callers quote for their shell.
- Absent/blank permission mode uses `DEFAULT_SCHEDULE_PERMISSION_MODE` (`auto`, duplicated with `SETTING_DEFAULTS.permissionMode`); an
  explicit mode is passed after trimming. Default tool grants are `Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch`. CLI keys are
  `permission-mode`, `allowed-tools`, `tools`, `disallowed-tools`, `setting-sources`, `model`, `max-budget-usd`, `append-system-prompt`, `add-dirs`. Budget must be a non-negative decimal;
  unsafe control characters are rejected, with tab/CR/LF allowed in appended prompt. Comma-separated add-dirs yield one `--add-dir` each.
  `model` maps to `--model`, `append-system-prompt` to `--append-system-prompt`, and `allowed-tools` to `--allowedTools`; e.g. explicit
  `acceptEdits` stays explicit.
- `allowed-tools` adds permission grants; it does not restrict the tool set or remove inherited settings grants. `tools` maps to `--tools`
  and selects the available tool set; `disallowed-tools` maps to `--disallowedTools` and supplies deny rules (for example
  `Bash(gh pr merge:*)`); `setting-sources` maps to `--setting-sources` and selects settings layers (`user,project,local`;
  `project,local` excludes user settings). The three optional values pass through `assertSafe`, just like `allowed-tools`.
  Omitted or blank restriction fields emit no flag; schedules without these keys retain identical argv.
- The Schedules creation form offers these three fields beside Allowed tools, omits blank inputs and passes supplied values to
  `createScheduleFile`, which validates and persists them using the same scalar rules as `allowed-tools`. The creator template describes
  grants versus restrictions; its previous shipped hash remains recognized so unmodified installed templates can be updated.
- External CLI assumptions: headless `--resume` needs an existing transcript; modes that request tool permission can block an unattended `-p`
  run. Keep pre-seeding and an unattended-compatible permission mode; code constructs that launch but cannot prove every installed CLI
  version’s behavior.

Minimal LF front matter with an indented `cli:` block:

```markdown
---
name: Morning audit
cron: 0 9 * * 1-5
cli:
  permission-mode: auto
  allowed-tools: Read,Glob,Grep
---
Review the project and summarize outstanding work.
```

## Disabling a schedule file

- `setScheduleEnabled` serves folder Archive’s freshly confirmed scan and `reenableScheduleFiles`’ offered files still reading `enabled:
  false`. Archive reversal is limited to `disabledByArchive`; schedules already off stay off. Undo restores the consumed prior offer
  separately. Deleted or changed-enabled files are skipped, not failures. Tracked files show a repository diff after Archive.
- `scheduleFileUnlinked(projectRoot, filePath, realpath)` requires real file path = real root + `.claude/commands/<basename>`; links at
  file/commands/.claude level fail, links above the root pass, any realpath error returns false. Archive planning shares this guard: never
  write through a link shared with another project/dotfiles repository.
- `rewriteEnabled` follows `parseFrontmatter`’s state machine: rewrite all parsed top-level enabled keys (indented with no block counts, last
  duplicate wins); insert first if absent, including ignored CR-ended lines. Reparse before writing: requested enabled value, unchanged cron
  and body, or leave original untouched. Write same-directory temp with original mode, then `renameWithRetry`; clean temp on failure.

## Schedule listing backend (#792, slice A1)

- **Schedule listing backend**: `api.listSchedules()` calls Electron-free `buildScheduleList(deps)` with the complete local registry,
  including archived projects. Main injects cache/liveness/archive/known-project/settings/directories and catch-up policy; listing never
  derives policy from env. `listScheduleFiles` shares scanner parser, `scheduleFields` and case-sensitive `isRunnerScheduleFileName`, but
  retains disabled/malformed files and marks links.
- Shared `scheduleLaunchRefusal` uses the [Launch invariants](#launch-invariants): off-Linux sandbox refused, Linux sandbox add-dirs judged by
  `scheduleBindRefusals`, unsandboxed add-dirs not judged, launcher error/recovery text unchanged. `test/schedule-list.test.js` covers real
  main IPC registration and preload exposure with disposable files and plain Node boundaries.
- Problems include unread front matter (CRLF → save LF), missing cron/prompt, impossible cron/calendar, sandbox refusal and every other
  same-project effective slug. `cronCanMatch` enumerates matcher values and month lengths including leap February, not a one-year search.
  `nextCronMatch(expr, afterMs, horizonMs)` searches strictly later epoch minutes, default `366 * 24 * 60 * MINUTE_MS`; failing days jump to
  local midnight, hours to `t + (60 - new Date(t).getMinutes()) * MINUTE_MS`, preserving repeated Paris hours and Kolkata offsets.
- `describeCron` recognizes every-minute, divisor-of-sixty minute steps, daily and weekday presets; other expressions stay raw (`*/45` is
  :00/:45, not a fixed interval). Numeric fields format by value (`007 09 * * *` → `daily at 9:07`). Tests: `test/schedule-next-run.test.js`,
  `test/schedule-file-name.test.js`.
- `readScheduleStateOnly` never mkdirs or claims. Listing uses one `now`; absent/future state starts at the prior minute, errors leave pending
  time null, and injected catch-up-off returns none. Its `MINUTE_MS` and `7 * 24 * 60 * MINUTE_MS` duplicate the runner’s minute/window
  budgets; keep them consistent.
- Runs are marked rows in `projectFolders` plus imported attributions in their recorded project/folder, deduplicated by session ID, newest
  first, capped at 20. Only selected transcripts stream to the first `type: assistant` or `type: message, role: assistant`; another user
  message proves nothing. Unreadable → `replied: null`; readable without assistant → false. No cache writes. `running` uses
  `cliSessionState.isScheduleRunLive` without process probes; `result` is per-instance persistence or null.

## Opt-in background runs (#611)

- **Opt-in background runs**: `run-as-background: true` is local-only and shared by cron/Run now through `scheduleFields`; no front-matter
  timeout key. Both pass `background: { seedPath }` from `createScheduleSession`, never re-derive it. Launch creates `claude --bg --name
  <name> <options> -- <full seed message>`, including regular/catch-up heading. Keep `--` before the prompt so variadic add-dir/allowedTools
  cannot absorb it; `runClaudeCommand` supplies sanitized env and shell quoting. Launcher helper: `launchBackgroundSchedule`.
- `backgroundRefusal` shares bg-agents’ `dispatchRefusal`: sandbox, resolved-cwd project `preLaunchCmd`, WSL shell or max-budget cap falls
  back to headless with a notice. Global `preLaunchCmd` does not refuse; headless schedules do not apply it either. Do not reuse dispatch-form
  `dispatchArgs` (different agent/add-dir/leading-dash rules). The create form disables background opt-in for remote/sandbox projects; backend
  rejects sandbox opt-in creation; existing files still fall back. Project wrapper lookup follows `dispatchSettings`’ resolved-cwd rule.
- External CLI assumption: `--max-budget-usd` is print-only; the application therefore refuses background mode when the cap is present.
- CLI 2.1.302 measurements in #611 establish that flagless resume continues an existing job (options fork it), not that it resumes a newly
  pre-seeded transcript without a job directory. Keep the provisional seed and provenance transfer: `--bg --resume <seed>` is not a validated
  simplification.
- Keep the provisional seed until job state supplies the full UUID with the launcher stdout’s eight-hex prefix. Append `schedule-provenance`
  to that UUID’s `linkScanPath` transcript when its basename matches, otherwise beside the seed, then remove the provisional file. Provenance
  has schedule metadata/prompt but no user message, `parentUuid` or `uuid`, so it adds no conversation root. Full/header readers accept
  `scheduleSlug` from it and legacy user seeds. Transfer errors log, keep monitoring and persist a history `warning`.
- Launch call and identity wait each use `LAUNCH_TIMEOUT_MS` (30 s); the identity wait is also capped by the run deadline. Run budget is
  `BACKGROUND_RUN_LIMIT_MS` (one hour); polling is `withDefaults().pollMs` (500 ms). Parse job ID through `parseDispatchOutput`, diagnostics
  through `stripShellNoise`. Destructive cleanup requires an ID printed by the launcher: never infer ownership from name, cwd or creation
  time: another schedule or the user can start a same-name job there during launch, and a bounded scan can hide a second match. No printed ID
  produces `unresolved launch: no job id in the output of claude --bg; no job was stopped or removed`.
- Launcher acknowledgement does not complete a background run. Synthetic lifetime exits after supervision/cleanup settles; `trackScheduleRun`
  stores `kind: bg` and `jobId`, allowing attach before descriptor publication, with no PID for the delete guard. The cron key remains held
  until `onDone`; Agents discovers ordinary daemon job files. Project admission precedes claims/seeding; Run now holds admission until launch
  acknowledgement. Admission uses `projectOperationGate`, shared with terminal, background and remote launches; see
  [project-operation-gate.md](project-operation-gate.md).
- `watchJob` accepts done/failed only when `lastTerminalAt` (fallback `updatedAt`) is strictly later than `startedAtMs`, yielding exited 0/1;
  stale terminal state and `firstTerminalAt` alone do not count. Stopped with fresh or absent timestamp yields `stopped` and rm without
  another stop. Two consecutive missing state files yield `job-missing` with no cleanup; deadline yields `timed-out`. Every settled outcome,
  including launch failure, reaches `reportRunExit` with outcome wording. State is parsed by `parseJobState`.
- Cleanup uses `VERB_TIMEOUT_MS` (15 s) for stop/rm; stop uses cwd if present, otherwise home; rm always uses home. Failed stop prevents rm.
  Active own attach PTYs or other live non-bg descriptors yield `left running, joined`. Recheck attachments and saved `actualId` before stop
  AND after stop before rm: missing state means done; changed identity means unresolved with nothing further removed; unreadable identity
  defers. Re-reading after stop prevents removing a short-ID slot reassigned to another session during the stop; only a conditional daemon
  operation could close the remaining race, since these reads are not atomic with daemon verbs.
- Once identity is known, monitor record `<data>/schedule-state/background/<jobId>.json` contains job/session identity, cwd/name,
  filePath/slug, manual/dueMs, startedAtMs/deadline and phase; catch-up filename parsing ignores this subdirectory. `running` watches and
  saves outcome/cleanup mode; `cleanup` never recomputes the outcome; `result` only publishes. Persistence failure is logged, so recovery
  requires a successfully written record. A launch interrupted before identity has no recoverable record.
- Failed/deferred cleanup keeps `cleanupAttempts`: `CLEANUP_ATTEMPTS_PER_START` (3) attempts per process, separated by `retryMs` (default
  `RETRY_MS`, 30 s), resumed next start, with `MAX_CLEANUP_ATTEMPTS` (9) overall before abandonment text is recorded. Successful stop changes
  mode to `rm`, preventing a repeated stop. Joined users end cleanup. Cleanup still pending means no history result yet. Without confirmed
  session identity, launch failure gets only bounded in-process cleanup retries: a saved monitor without full identity could not be confirmed
  on the next start.
- Main’s `writeResult` returns the durable publisher acknowledgement. Only success deletes the monitor record; otherwise phase `result`
  persists for next startup without cleaning again. Settled details carry `resultPending`/`persistenceError`, exit reports include the latter
  even for code zero, and warnings are deduplicated per job/error. Headless `recordResult` likewise returns the persistence error for the exit
  report.
- `discoverBackgroundRuns` reads at most `MAX_RECORD_READS` (256) sorted matching names and reserves at most `MAX_RESUMED_RUNS` (64) accepted
  runs. `resumeBackgroundRuns` returns all lifetimes with a separate `discovered` promise. `startScheduler` returns immediately but holds all
  automatic startup/resume/tick checks until a discovery resolves, never until lifetimes finish. Coalesce held checks; any tick makes the
  drained check a tick. Expired tick-only minutes are skipped; catch-up can recover them.
- A stalled discovery keeps the hold, warns and retries after `DISCOVERY_WAIT_MS` (10 s), doubling up to `DISCOVERY_RETRY_MAX_MS` (5 min).
  Attempts share the job-ID claim set: duplicate claim returns false even when an old stalled scan completes. Any completed bounded scan
  releases the hold. ENOENT directory is empty; ENOENT record race is skipped. Other read errors retain the hold while readable runs are still
  claimed/supervised; retries use the same backoff. Rejection logging deduplicates messages; stall logs once until rejection/resolution. Run
  now is not held. Releasing the hold on the wait bound, or treating a read error as an empty store, previously launched a second run beside
  a still-working run whose record had not yet been claimed.
- Resume stubs without a `discovered` promise do not gate. Claims count per encoded-folder/slug key, so multiple recovered runs hold that key
  until the last release. Manual runs are outside this cron overlap guard.
- Visible suspension: `stop.getHealth()` returns `{ suspended: false }` or `{ suspended: true, reason, path, code, message, since, retryMs }`.
  Reason is `unreadable` for rejection (discoverer supplies missing error path), `slow` for an expired wait; `onHealthChange` fires on changes
  and each rejection. Only resolved discovery clears suspension. Main’s `scheduleHealth()` adds `latestResultFailure()` and incrementing
  `revision`, via listing `health`, `get-schedule-health` and `schedule-health` pushes. `buildScheduleList` receives `schedulerHealth`;
  snapshot field is `resultFailure`.
- Renderer rejects older health revisions; list/startup replies cannot erase a newer push. Applied health drives banners and paused rows, not
  stale reply data. `ScheduleSuspended` and `ScheduleResultFailure` error notices exist even with the tab disabled and replace only changed
  text. Tab banners repeat them; runnable next-run rows say `Paused: automatic launches are suspended (next run due …)`. See
  [ipc-bridge.md](ipc-bridge.md), “Schedules”. These notices remain independent of the tab because an unreadable store otherwise stops all
  automatic schedules with only log lines to explain it.
- Before claim, validate `v: 1`, eight-hex job ID matching filename, UUID `actualId` with that prefix, nonempty cwd/name/filePath/slug, start
  at/after `EARLIEST_RUN_MS` and no more than `MAX_RUN_SPAN_MS` ahead, deadline strictly after start and within `MAX_RUN_SPAN_MS`, recognized
  phase/optional cleanup mode, nonnegative integer optional attempts, and saved result outside running. Missing phase defaults to running.
  Malformed records are renamed `.corrupt-<ms>` so they leave the bounded batch permanently; read errors remain in place and hold scheduling.
- Recovered identity mismatch yields `job-missing` with no stop/rm; deadlines never authorize cleaning a different session. An overdue active
  run reaches timeout on its next watch without waiting. Recovered runs emit no ActivityWatch span. Tests: `test/schedule-background.test.js`
  (extracted main + real module, disposable jobs, injected CLI), `test/schedule-background-recovery.test.js` (missing launch ID, discovery
  holds, cleanup/result phases, ownership/validation), `test/schedule-catch-up.test.js`, `test/run-schedule-now-result.test.js`,
  `test/schedule-run-results.test.js`, `test/dom-schedule-run-exit.test.js`, `test/dom-schedule-create.test.js`,
  `test/schedule-create-file.test.js`.

## Invariants


### Running schedules in the sidebar (#814)

- Cron-local `runningTasks` guards overlap; shared `trackScheduleRun` supplies cron AND manual liveness. Start/exit/error notify status
  listeners; an old child cannot clear a replacement or emit duplicate end. `get-projects` annotates after Archive handling, in default/all
  replies: local representative/head/merged IDs become `runningScheduleIds`, absent liveness removes it; remote rows never inherit it.
  Existing `projects-changed` refreshes annotations after renderer reload; no extra IPC, worker persistence or polling. The annotation helper
  is `annotateScheduleRuns`.
- Sidebar liveness affects filtering, sorting, truncation, header dot and promotion from collapsed groups. Only changed scoped rows/groups
  reposition on ordinary reload; saved project order/unrelated order remain. Explicit actions can fully re-sort. Initial/repaint icons use
  clock + `Scheduled run in progress` accessible text; end restores ordinary presentation. See [session-state.md](session-state.md), “Live
  read-only message views”, for bounded following/shutdown. Tests: `test/scheduled-run-liveness-814.test.js`,
  `test/dom-scheduled-running-814.test.js`, `test/dom-live-transcript-814.test.js` (plain Node/jsdom, no live app/CLI).

### Launch invariants

- Project Archive suspends launches without editing files: main filters the preserved registry at every startup/tick/resume check, shared
  launcher checks again, Run now refuses before seed. Bare hidden entries cover local roots/nested worktrees; host-qualified remote entries do
  not. Existing commands continue. Use shared `normalizeProjectPath` for junctions/separators: resolved Windows paths retain disk case; only
  unresolved Windows paths compare lowercased. Use `isProjectSettingsArchived` at both admission paths.
- Unarchive skips missed catch-up minutes via `skipMissedRuns` using registry spellings for the root and nested worktrees (keys hash listed
  file paths). Only a legacy Hide without `hiddenProjectKinds`, still an existing folder, re-registers; Archive preserves registry and Delete
  never re-registers. Folder Archive is separate and may disable files/offer re-enable. See [Schedules tab](#schedules-tab-792-slice-a2) for
  the shared claim rule: prior-minute baseline, or current due minute only if already evaluated, so unarchive cannot replay an archived run.
- `scanSchedules` runs fresh on each evaluated startup/resume/tick check; no definition cache. Edits take effect at the next check, subject to
  event-loop/project selection delays and the background discovery hold.
- One automatic run per encoded-folder/slug key: `runningTasks` and recovered reservations skip overlap with an info log, no queue/retry.
  Catch-up claims before this guard, consuming the skipped minute. Long runs can starve later cycles; the skip is logged.
- Trigger timing: initial delay is `(60 - new Date().getSeconds()) * 1000`, then `setInterval(tick, 60 * 1000)`. This retains the starting
  millisecond offset rather than aligning exactly to :00.000; event-loop delays can add latency.
- `createScheduleSession(schedule, dueMs)` writes one minimal user JSONL to `~/.claude/projects/<encoded>/<uuid>.jsonl`, with `slug`,
  `scheduleSlug`, and `Scheduled Task: ` or `Scheduled Task (catch-up: due …, started …): `; returns `{ sessionId, jsonlPath }`. Headless
  children use configured shell/direct Windows resolver, `stdio: ['ignore', 'ignore', 'pipe']`, no PTY, no detached option; stdout drops,
  stderr logs, transcript watcher feeds read-only views.
- Sandbox comes from nearest ancestor `project:` setting defining it, then global/default; never silently downgrade a requested sandbox.
  Shared `scheduleLaunchRefusal` refuses off-Linux; Linux add-dirs also become sandbox binds and reject spelled/real paths at or inside
  `.claude`/`.git`, or real paths under home outside registered projects. Resolve relative binds from cwd and missing paths through existing
  ancestors. Unsandboxed add-dirs are not judged.

## Non-obvious behaviors

- Unmarked legacy runs stay separate in the Sessions sidebar, but validated legacy seeds can be attributed in the Schedules tab by the history
  importer below. The importer does not backfill transcript or SQLite `scheduleSlug`; a prompt prefix or matching CLI slug alone proves no
  provenance.
- Sidebar grouping uses only nonempty `scheduleSlug`, carried by full/header readers, SQLite and renderer; CLI slug changes/absence do not
  change schedule identity. Show the named schedule header even for one visible run; ordinary conversations remain separate. IDs encode host
  alias/project/raw slug without losing punctuation. Archive filtering stays upstream; grid remains individual sessions.
- Nullable `scheduleSlug` schema reconciliation preserves cached rows; existing null markers update only when a full/changed-file read finds
  transcript provenance. Deleting a schedule preserves historical groups. Renaming without a stable front-matter slug gives future runs a new
  identity.
- Legacy `slug-<sanitized slug>` expansion migrates only if all known projects, even filtered-out ones, resolve it to one
  host/project/raw-slug scope. Ambiguity stays collapsed. `migratedScheduleSlugs` records visited scoped IDs and consumed legacy keys:
  explicit collapse survives, later scopes cannot reuse the key, persisted scoped expansions stay independent.
- Symlinked schedules can run. New readers must resolve links, not rely on `dirent.isFile()`. `resolveRunNowTarget` validates the listed
  `.claude/commands` shape and resolves/allowlists file and cwd independently: projA’s link to projB’s schedule runs B’s bytes in A’s cwd.
  Both filenames must match the resolver’s schedule regex; sensitive targets are refused. Run now bypasses cron and does not touch catch-up
  state. Reading B’s bytes in A’s cwd is the intended semantic, not an oversight; `test/run-schedule-now-target.test.js` pins it so it is not
  “corrected” in either direction.
- The project clock’s `launchScheduleCreator` opens interactive Claude with the installed `SCHEDULE_CREATOR_TEMPLATE` as appended system
  prompt and a seeded welcome; Claude writes the schedule with Write. The runner consumes the resulting file.

## Opening a running scheduled session (#484)

- Headless cron/Run now track the resume session ID, `kind: schedule`, child PID, cwd, start time and run name. Exit/error release only that
  binding; refused launch leaves no live entry. No CLI descriptor or new polling is written. Live-elsewhere queries consult it independently
  of CLI files/own-process ancestry filtering, which would otherwise exclude a scheduled child on Linux.
- Manual open asks Resume anyway/Cancel, naming the schedule and warning of concurrent transcript writers; automatic reload and working-set
  restore skip without prompting. After exit, ordinary resume reads the full transcript. Headless runs have neither daemon job ID nor attach
  PTY. After app restart only CLI descriptors can detect survivors, within their existing limits. `test/schedule-live-resume.test.js` uses
  shipped launcher/IPC/guard/open/restore with fake children. Use `guardResume`; do not bypass it on a manual open.

## Windows launches (#1107)

- **Windows launches**: nonempty custom arguments keep the direct resolver. `splitHeadlessCustomArgs` splits whitespace outside quotes,
  preserves empty quoted args/backslashes, decodes doubled matching quotes and rejects unclosed quotes. Variables/operators/backticks stay
  literal. Parsed tokens follow generated argv; other profiles append validated text as typed. Main imports `customArgsForLaunch` at module
  scope; extraction fixtures must provide the real helper. See [bg-agents.md](bg-agents.md), “Running the CLI”, for the shared resolver.
- `headlessClaudeLaunch(shell, argv, { env, profileArgs })` returns `{ program, args, verbatim }` or `{ error }`. Unix-like/WSL and
  non-Windows launches use `shellArgs` + `quoteArgvForShell` with the login profile. Windows cmd/PowerShell/PowerShell 7 use
  `resolveWindowsClaude`: native exe directly, recognized npm cmd shim as Node + cli.js or native target, opaque shim via escaped `cmd.exe /d
  /s /c`. Linux sandbox replaces the plan with its shell wrapper only after platform validation.
- `SHIM_INVOCATION` accepts one complete invocation line, not a node.exe existence probe: optional stock npm `endLocal & goto #_undefined_#
  2>NUL || title %COMSPEC% &` trailer (including stock `set PATHEXT=... &` addition), stock option-free Node or no interpreter for exe, quoted
  `%dp0%`/`%~dp0` target, `%*`, nothing else. Extra interpreter options/commands make it opaque. Recognized/native targets avoid shell
  serialization, preserving multiline/long prompts, quotes, trailing backslashes, `&`, `%PATH%` and empty args. PowerShell re-serialization
  previously lost quote/argument boundaries (a trailing backslash could absorb the next option); cmd does not parse libuv’s `/C` quoting.
- A missing Claude in `cleanPtyEnv` PATH or multiline opaque-shim argument yields an error plan, spawn-error result, failure reply and
  completion callback without starting the shell. Resolver honors PATHEXT; `claude.ps1` alone is insufficient and PowerShell profiles adding
  PATH are not consulted. `Running:` logs the planned executable/argv. Tests: `test/headless-claude-launch.test.js` (injected probes),
  `test/schedule-launch-windows.test.js` (Windows argv-recording exe/opaque cmd/npm layouts under cmd/PowerShell/pwsh when present, exact
  quotes/backslashes/empty args). The latter is Windows-only (`windows-2022` CI leg) and uses the real `child_process.spawn` with the extracted
  launcher, not a mocked spawn.

## Catch-up

- Catch-up is opt-in because some tasks are useless late. `catch-up: true` runs once for the latest missed match.
  `<stateDir>/<key>-<minuteMs>.json` uses first 16 SHA-256 hex chars of the LISTED `filePath`, never symlink target. Only filename is read;
  `{ file, name }` content is human-readable. Latest handled minute includes run, overlap skip or baseline; prune older claims after a run.
  Non-catch-up schedules write no claims.
- Startup/resume/tick searches `(max(handled, nowMinute - CATCH_UP_WINDOW_MS), nowMinute]` backwards, at most `CATCH_UP_WINDOW_MS / MINUTE_MS`
  matcher calls; `CATCH_UP_WINDOW_MS = 7 * 24 * 60 * MINUTE_MS`. Claim latest due before launch; only earlier-than-current due is labelled
  catch-up. Plain schedules run only on matching ticks. Exclusive `wx` makes one claimant win; EEXIST logs already-triggered and skips,
  preventing same-minute startup/resume/tick duplicates.
- **Isolated instances**: truthy `SWITCHBOARD_DATA_DIR` disables catch-up in scheduler and listing, logs once, reads/writes no automatic
  claims and runs opted-in files on ordinary ticks. Absent/empty keeps catch-up active. Main sets a dev default for unpackaged launches. Main
  always injects `<dirname(DB_PATH)>/schedule-state`; installed default is `~/.switchboard/schedule-state`.
  A shared record lets a test instance win a claim and run with the wrong sandbox/shell profile while the installed app skips it. A per-instance
  record lets each test-instance relaunch replay runs the installed app already made, potentially from days of missed minutes.
- First sight seeds the prior-minute baseline: no old catch-up, but a file seen in its due minute can run. Rename/move creates a new key,
  leaving the old unused record. A future handled minute is dropped with an ahead-of-clock warning and reseeded. Claim precedes spawn:
  asynchronous failure or app exit does not replay that minute. Without resetting a future record after a clock correction, the catch-up window
  stays empty until the clock passes it; an opted-in schedule on this path never falls back to ordinary `cronMatches` ticks.
- Catch-up read/write failure warns and falls back to matching ticks; missing stateDir follows this rule. Disabled files are omitted from
  scan. Tab/Archive/Undo re-enable skips missed minutes first (see “Schedules tab”); manual Run now never updates claims.
  `test/schedule-catch-up.test.js` uses fake Date/timers and an isolated home.

## Read-only schedule listing (#792, slice A1)

- Non-string cron becomes empty string with `cron must be a string`; dry-run `buildScheduleCommand` uses a fixed validation ID, never a
  seed/spawn. File/launch problems suppress next/catch-up timestamps, except shared slug (runner may still launch). Archive/disabled/no prompt
  suppress catch-up. State/transcript errors remain unknown. Main snapshots known paths once per request for exact-root checks, never per-row
  transcript rescans; next request refreshes it. Snapshot helper: `getKnownProjectPaths()`.

### Unreadable definitions (#1237)

- Read failure other than ENOENT retains file/path, filename as name, `readError: { code, message }`, problem text, null
  slug/enabled/cron/cronText/prompt/cli/catchUp/nextRunMs/catchUpDueMs and empty runs; no shared-slug participation. ENOENT file race omits
  it. Non-ENOENT directory failure becomes project `scanError`; missing directory is empty. Listing writes nothing. Toggle refuses unreadable
  rows; Delete still applies exact-listed-path/link guards. Tests: `test/schedule-list.test.js` (disposable files, filename-tagged main VM,
  PROJECTS_DIR scan counts and injected read/readdir EACCES/ENOENT), `test/schedule-next-run.test.js`.

## Schedule creation (#792, slice C)

- New schedule works even with no definitions; project + preselects its root. `registerModal`, labelled native controls and `PERMISSION_MODES`
  supply Default (auto), omitting its CLI key. Project gets focus; Tab traps, Escape cancels, textarea Enter stays native, only focused Create
  submits. Pending disables controls/cancel; named-field errors set `aria-invalid` and focus, other errors focus Create. Success closes,
  refreshes and restores current opener or New schedule.
- `create-schedule-file` awaits registry, canonicalizes through `normalizeProjectPath`, rejects archived projects and shares
  `scheduleLaunchRefusal`. Sandbox platform errors target Project, bind errors add-dirs; unsandboxed dirs are not judged. Scalars are
  single-line, slug ≤64 lowercase kebab-case, cron matchable, budget nonnegative decimal, prompt nonempty. Optional CLI fields and no-comma
  path arrays serialize to LF/comma list; enabled defaults on, catch-up/background off. Parser AND argv round-trip must succeed before mkdir.
  Backend entry is `createScheduleFile`.
- Reject shared effective slug; after mkdir verify commands realpath equals real root + `.claude/commands`. Publish same-directory exclusive
  temp via hard link, never rename over a concurrent winner. EEXIST targets slug; link EPERM/ENOTSUP/ENOSYS targets Project with code. Finally
  remove temp. Prune only the new key’s stale claims/results, preserve transcripts and other keys; post-publication cleanup error logs but
  creation succeeds. Main injects instance paths; tests preserve another schedule’s correctly shaped records.
- `ensureScheduleCreatorCommand` hashes Buffer bytes; exclusively creates missing command, leaves symlinks (also
  dangling)/nonregular/unreadable/custom/BOM/CRLF files untouched. Current bytes need no write; only known `SHIPPED_CREATOR_TEMPLATE_SHA256`
  bytes replace via same-directory temp + `renameWithRetry`. Decisions to keep/update/fail are logged. Four historical fixtures in
  `test/fixtures/schedule-creator` pin hashes; current SHA is pinned by `test/schedule-creator-template.test.js`. Future edits must add
  replaced hash and update current pin. Current template pin: `eb28b0b4d916fb22e7b1f3a84d2aa2852436c311ebbc873587a332d3da5950d7`.
- Template/welcome mentions must name Global Settings → Schedules tab because it can be disabled. Tests: `test/schedule-create-file.test.js`,
  `test/schedule-creator-template.test.js`, `test/dom-schedule-create.test.js` load shipped code via require or filename-tagged VM; creator
  fixtures use disposable homes and stub Electron.

## Schedules tab (#792, slice A2)

- **Schedules tab** uses `global.schedulesTab` default `SETTING_DEFAULTS.schedulesTab` (true). Gate renderer surfaces only, never
  scheduler/IPC/results/re-enable skips. `_applySchedulesTab` always writes hidden/disabled/tabindex because HTML ships hidden; off blocks
  programmatic routes and returns an active tab to Sessions. Only effective change refreshes open Agent Files/sidebar and cancels schedule
  refreshes. Startup applies after sidebar width/shortcuts restore. `window.schedulesTabEnabled` starts at the default even though the HTML
  tab starts hidden. Apply after width/shortcuts restoration so a Schedules-tab failure cannot interrupt those restores.
- A stored false from before #1239 is not an opt-out: every global Save since #792 wrote the checkbox state.
- Main starts `migrateSchedulesTabDefault` in the writer after `INSTALL_PREDATES_LAUNCH`, before windows. `migrateSchedulesTabWithinBound`
  waits at most `STARTUP_WAIT_MS`; writer command execution timeout is separate and begins only after started acknowledgement, with no queue
  admission deadline. On timeout startup warns/continues; late `turned-on` sends `schedules-tab-migrated`. Renderer subscribes before its
  first get-setting, rereads global and applies it; `marked`/`none` send nothing. The listener is preload `onSchedulesTabMigrated`.
  `STARTUP_WAIT_MS` is 2000 ms. The independent writer execution budget is `createWriterWorkerClient`’s `timeoutMs` default (30000 ms), armed
  on the started message; it is not the startup bound and does not bound queue admission. Keep the separate startup bound: otherwise a
  stalled writer could hold the first window for 30 seconds or longer.
- `_syncUntouchedGlobalToggle` updates checkbox and baseline only if untouched since open/save; any change event, even back to original, marks
  edited. Global Save sends `schedulesTab` only if edited, rereads global when omitted, and reconciles only controls not edited during the
  request. Per-control generations prevent an acknowledgement clearing a newer edit; other global fields remain always sent. Ordered replies
  apply the earlier read first; an event lost before page load is covered by the first committed-settings read. Sending only an edited
  Schedules checkbox prevents an untouched Save queued before migration from writing the stale off value back.
- Without `schedulesTabDefaultMigrated`, migration removes stored false and writes marker in the same global write; missing global receives
  marker, non-object global stays untouched. Marker present → no-op. Renderer Save and working-set-only `openWorkingSet` writes use
  `merge-global-settings`/writer `mergeGlobal`, preserving marker and post-update opt-out. Failed write leaves global unchanged, logs and
  retries next start. Only main writes the marker; Settings Save never does. Keep setting and Agent Files fallback until their deferred
  removal. A missing global gets the marker so a later opt-out survives the next launch; main alone writes it so a failed migration followed
  by a stale Save is still migrated on retry.
- Global Save’s separate sidebar refresh is for visible-count, age or remote-host changes (SDK visibility still reloads projects).
  `file-lists.js` always marks runner names in project commands with `schedule`; Agent Files hides only these when tab on, restores icon/Run
  now/editor when off. Matching names elsewhere stay ordinary files. Search index retains schedules, so toggling needs no reindex.
  Archive/Undo/re-enable retain prior Agent Files wording off and counts/Schedules links on.
- Visible tab loads on open and after Open/Run now/toggle/Delete, plus minute boundaries (`60000 - Date.now() % 60000`; hidden document skips
  load). `queueSchedulesReload` uses 900 ms debounce/3000 ms maximum wait. Event allowlist: archive, project-added, project-deleted,
  project-remap, worktree-deleted, watcher, session-exit, session-attach; any allowed cause suffices. CLI status,
  scan/activity/metadata/remote/background-job updates do not reload; minute refresh catches indexed/liveness changes.
- Preload forwards `{ cause }`. Hiding cancels minute/debounce/max timers, invalidates pending replies and clears project/focus targets;
  hidden toggle completion waits for reopen. Every received `schedule-run-exit` queues visible reload before notice; silent ordinary exit 0
  relies on other triggers. Clock tab follows Agent Files; search stays hidden.
- Projects with definitions or scan errors use collapsible `.project-group`/`.project-header` and `.schedule-project`; `schedulesCollapsed` is
  in memory. `.schedule-row` grid shows dot/name/icon actions with meta/problems below; name/full path tooltip, cadence/raw cron tooltip,
  linked/catch-up/bg explanation badges. Fatal Never runs reason is not duplicated below. `.schedule-next` has short text/full-state title;
  `.schedule-last` uses `aria-expanded` for history and newest finished run (fallback newest). History ends with project-relative
  path/full-path tooltip or absolute external path and Show in Sessions, capped at 20.
- A live run spins Run now without disabling it; pending launch is different. `busy-spinners-paused` follows [ADR
  0002](../../docs/decisions/0002-discrete-steps-sidebar-animations.md). Only Retry uses `.settings-action-btn`; `#schedules-content` wraps
  anywhere and keeps global `button:focus-visible`. Next-run wording: minutes below an hour, today/tomorrow time, weekday within next week,
  later date. `e2e/schedules.spec.js` covers stubbed-list widths 200/340/600, both themes, 800×500/1400×900, 100%/150% zoom, focus and
  small-window form reach; see [e2e.md](../../docs/e2e.md).
- Before first success show Loading schedules; failed load keeps persistent `listSchedules` notice with Retry and `.schedule-load-error`
  alert, alone initially or above retained rows with last load time. Retry is single-flight and disables all Retry buttons. Request counter
  discards older/hidden replies; success clears both errors. Empty registry/only archived projects explain disabled Create; “No schedules
  found” requires a creatable project and no scanError. Directory errors retain group/hint/Retry; unreadable file shows unknown/hint/Retry,
  disables Run now/toggle/Open/Show history but not unlinked Delete. Use `retrySchedules`; unreadable rows say `Schedule unknown` and
  `Unknown: the file could not be read`.
- Toggle requires boolean and exact current listed path, refuses links/unread front matter. Enabling a disabled catch-up file first calls
  `skipMissedRunsOf`, then atomic rewrite; failure blocks enable, missing stateDir gives `MissingScheduleStateDir`. Scheduler’s last evaluated
  minute is monotonic, recorded after project selection and before scanning on startup/resume/tick, even for disabled files. Claim current due
  minute only if equal to last evaluated minute; before a delayed/fractional tick it remains due, after it is consumed, including at :00.000.
  Prior-minute checks cannot consume a new minute. Keep `Math.max`: an older asynchronous project selection resolving after a newer check
  must not move the evaluated minute backward and make re-enable replay a minute.
- Tab, unarchive, Archive offers and Undo share that getter/stateDir/rule, also in isolated instances; already enabled startup catch-up stays
  normal. Archive parsing uses `scheduleFields`; writer keeps file effects outside SQL. With tab on, Archive retains defaults/file lists but
  uses counts/Schedules reference, Undo a count, offers Show in Schedules; failures name affected schedules.

## Delete a schedule (#792, slice B)

- Delete awaits danger `appConfirm` naming file and preserving past Sessions runs; disabled throughout question/IPC and refreshes. Failures
  persist as `DeleteSchedule:<filePath>` with reason/retry. Linked files refuse; disabled/malformed/unknown-project/unreadable unlinked files
  can be deleted. Native actions stay visible, never hover-hidden: Tab reaches Delete, Enter/Space activates; shared confirmation focuses
  Cancel and owns Escape/Tab loop. `opacity: 0` would leave a blank band under every row; `display: none` would remove actions from the Tab
  order. Removed focused row hands same control to next row, else previous, else tabindex -1 list.
- Main injects instance state/runs directories. `deleteListedScheduleFile` rereads registry and exact-listed-path match; reusable
  `deleteScheduleFile(filePath, { projectRoot, stateDir, runsDir })` has no IPC/window/registry. Recheck unlinked, read-only claims lookup,
  unlink own claims, unlink schedule, prune own results with keep=0. Non-ENOENT claim unlink failure leaves definition/results for retry;
  definition unlink failure keeps results, removed claims can cost one catch-up. Ignore result-prune errors; never create missing directories,
  touch other keys/transcripts/groups or stop a running child. Recreated path inherits no retained records; publication debris still follows
  `STALE_PUBLICATION_MS`. Tests: `test/schedule-delete-file.test.js`, `test/dom-schedules-tab.test.js`.

## Run results

- Start time is captured before refusal/spawn. Fifth launcher argument `{ manual, filePath, slug, dueMs }`: cron uses listed file/due minute
  (null on-time); Run now resolved file/manual true. Post-seed refusals, sync spawn errors, pre-spawn child error and exit share identity.
  Preparation throw/rejection (shell/projects/triggers/tracking) records spawn-error with original message and rethrows. After spawn, child
  error only logs; actual exit owns result/onDone. Write failure warns without changing launch/onDone.
- `scheduleRunsDir(dataDir)` supplies per-instance `<dirname(DB_PATH)>/schedule-runs`. `<scheduleStateKey>-<startedAtMs>-<sessionId>.json`
  holds JSON + LF: `{ v: 1, sessionId, file, name, slug, manual, dueMs, startedAt, endedAt, outcome, exitCode, signal, failure, error }`,
  optional string jobId/cleanup/warning. ISO times; exit code integer/null; outcomes
  exited/signal/spawn-error/refused/timed-out/stopped/job-missing; failure exit/claude-path/sandbox/null. Stderr remains log-only;
  refusal/spawn recovery text persists. Invalid identity/field/outcome combinations are unreadable (signal needs nonempty signal, exited
  integer code, refused/spawn-error string error).
- `publishScheduleRunResult` returns `{ ok: true }` only for own completed publication or valid existing destination (first wins), otherwise
  `{ ok: false, error: { path, code, message, at, detail? } }`; `writeScheduleRunResult` is boolean. Write/fsync unique same-directory `wx`
  temp, `fs.linkSync` without overwrite, finally unlink temp. EEXIST acknowledges only valid destination; invalid destination is never
  moved/renamed/deleted and returns `EBADRESULT` with remove-or-fix hint. Never add publication locks, automatic repair or exclusive-create
  fallback. A stealable lock or repair that moves an invalid destination can delete or replace a result another writer already acknowledged;
  exclusive-create fallback likewise let a second writer acknowledge bytes that the first later removed after its fsync failed.
- `LINK_UNSUPPORTED` = ENOTSUP/EISDIR/EXDEV/EINVAL/ENOSYS: no destination, original code/detail, move-data-to-NTFS/ext4 hint. `LINK_DENIED` =
  EPERM/EACCES/EBUSY: permissions/other-program/retry hint, not drive limitation; original text stays in `error.detail`. Other failures
  propagate as publication errors. Background `result` records remain pending for recovery.
- External filesystem assumption: supported NTFS/POSIX hard-link publication is atomic/no-overwrite; Windows FAT/exFAT can surface unsupported
  hard links as EISDIR (libuv mapping). Error handling is defined above; do not substitute a partial-file publication fallback. The Windows
  mapping is `ERROR_INVALID_FUNCTION` → EISDIR.
- Failures remain keyed by destination once known, else rejected run identity (jobId/sessionId/filePath/startedAtMs as given), or directory
  only when mkdir fails. Success clears own destination/identity; only successful link clears directory failure. `latestResultFailure()`
  returns latest unresolved + count or null; `onResultFailureChange` fires on changes. Log once per key/message, never erase another pending
  run’s failure on unrelated success.
- Readers ignore temp/old lock files. Per-key pruning deletes debris older than `STALE_PUBLICATION_MS`, preserves recent/unrelated files,
  keeps 20 newest starts, ignores unlink errors; renamed keys can retain bounded history. `readScheduleRunResults(dir, sessionIds)` does one
  readdir, parses/validates requested IDs only, never mkdirs; missing dir gives none, broken/unreadable gives `{ unreadable: true }`,
  directory errors are mapped likewise by listing. Session-ID lookup survives path aliases. `STALE_PUBLICATION_MS` is ten minutes.
- History first uses live map, else displays exact persisted outcome (Exit 0, Failed exit + hint, signal stop, refused, spawn-error, timeout,
  stopped, disappeared, unreadable). Cleanup/warning text follows exited/background outcomes and adds glyph warning; imported no-result says
  Result unknown (imported) plus known reply status. Other no-result retains transcript hint, never infers success. Headless surviving app
  quit/older/other-instance runs have no result here; background recovery requires saved identity/monitor. `scheduleRunFailureHint` is a
  classic-script global in `memory-workfiles-view.js`, loaded BEFORE `schedules-view.js`; share recovery wording. Glyph warnings use
  `scheduleOutcomeLook`.
- Action state is keyed by filePath across renders. Pending launch/toggle stays disabled; launch success check/Launched! lasts the
  `runScheduleFromTab` 2000 ms timeout, invalidated by newer launch token. Refusal restores Run now with notice. Restore open history and
  focus by path/control ID; disabled focused control parks on tabindex -1 row with pending target, restored only if focus remains there.
  Toggle hands off immediately. New focus wins; unmatched project target is consumed once; refusals stay visible row text.
- Top controls carry `data-schedule-control`: Create, fold, + and Retry scoped by project or load-error root. Render/load-error replacement
  restores identity; vanished Retry falls back to Create then list. Pending Retry parks at list (top) or row; failure reenables/reclaims only
  while focus is still parked there. A row losing its control falls back to first enabled action, Create, list. Hide clears targets. Never
  move focus outside `#schedules-content`: open form retains fields/focus across refresh and close uses current Create/opener. Use
  `scheduleTopFocus`, `restoreScheduleTopFocus`, `schedulesPendingTopFocus`, `focusScheduleControl`, `restorePendingScheduleFocus` and
  `renderSchedulesLoadError`; selectors are `.schedule-create-btn`, `.schedule-collapse-btn`, `.schedule-new-btn` and `.schedule-retry-btn`
  (the + uses `data-schedule-control`, not a class).
- History resolves physical IDs through local indexed `rowSessionIds`, including merged rows/aliases, and passes the full row to
  `openSession`, retaining continuation/live-elsewhere guards. Remote ID copies do not participate. Open requires nonempty read-memory before
  changing viewers, then `hideAllViewers` before memoryPanel; preserve ordinary save/watch contract.

## Imported history (#1252)

- **Imported history** starts lazily once from `list-schedules` via `scheduleHistory().ensureStarted()`, never blocks listing or starts at app
  startup. Wait for `isInitialScanComplete()` before judging projects so a half-built index cannot make a project final; a pass with no pending
  projects does nothing/notifies nothing. List schedules first with `onScanError`; unreadable commands folder/file fails the project, never an
  empty inventory. Importer factory is
  `createScheduleHistoryImport`; seed validator is `seedAttribution`.

### What each version left on disk

- v0.0.25 (`546586b3`): line 1 is exactly `{ type: "user", parentUuid: null, uuid, sessionId, cwd, slug, timestamp,
  message: { role: "user", content: "Scheduled Task: " + prompt } }`; this eight-key seed is importable.
- v0.0.87 (`14957f88`): the same shape adds the catch-up heading `Scheduled Task (catch-up: due <ISO>, started <timestamp>): `; import
  retains `dueMs`.
- v0.0.90 (`d8ee5d1a`): seeds add `scheduleSlug`, so they are already listed by provenance; earlier runs remain separate Sessions rows.
- v0.0.104 (`a65ad493`): marked runs also have per-instance result records; 0.1.0 (`c0a424ab`) background runs transfer the seed metadata
  into `schedule-provenance`. The earlier `f1332a9c` bare-prompt/file-history-snapshot shape was replaced before v0.0.25 and never shipped.

- Supported legacy seeds are exactly eight keys: cwd/message/parentUuid/sessionId/slug/timestamp/type/uuid; user type, null parent, UUID
  uuid/sessionId matching filename, nonempty slug, round-tripping ISO timestamp, message exactly role user + string content. Content starts
  `Scheduled Task: ` or catch-up heading whose started equals timestamp and due is not later. Bare-prompt/file-history-snapshot shapes are not
  imported. Rows already carrying `scheduleSlug` are skipped.
- Absolute seed cwd must encode to folder (case-insensitive Windows) and equal registry path literally or via realpath/realpath.native on
  either side; worktree cwd must instead be strictly inside project, never at/inside a nested registry project. Encoding is lossy: never infer
  ownership from folder alone. A stored run claimed by another project is skipped; one seed has one owner. Valid proof with current slug
  imports; missing slug counts unattributed, other shapes do not import.
- External attribution assumption: manually started Claude sessions carry CLI metadata rather than Switchboard’s exact eight-key legacy seed
  on line 1. The importer verifies the full seed shape/cwd/identity; a typed Scheduled Task prefix or matching title alone is insufficient.

### What hid runs before the import

- Current history remains limited to 20 newest listed runs, current schedule slugs and registered projects; Show in Sessions reaches wider
  history. Catch-up state records only handled minute, not per-run exit. Transcript content cannot recover exit code: import preserves
  unknown/no-result outcomes and does not manufacture results for legacy runs. `[schedule] Triggering:` log lines are unstructured and
  rotated, so they are not a per-run history source.

### Design

- `projectFolders` uses encoded registry path, `realpathSync` and `realpathSync.native` (disk case/long form for 8.3); Windows includes
  matching on-disk folder spellings ignoring case because cache folder queries are exact and encoder preserves case. `encodedFolderMayExtend`
  finds potential worktrees excluding own folders. Never exclude an entire folder shared with a nested project by lossy encoding: validate
  each seed’s cwd; prefix neighbours are not worktrees. Cache uses `WHERE folder = ?` without `COLLATE`; `encodeProjectPath` retains case.
- Query `getCachedByFolder` per candidate folder; open only non-parent, unmarked UUID rows whose slug is current or firstPrompt/summary
  matches Scheduled Task lookalike. `readSeedLine` reads `SEED_FIRST_BYTES` (8 KiB), then `SEED_MAX_BYTES - SEED_FIRST_BYTES`, total at most
  `SEED_MAX_BYTES` (64 KiB), line 1 only or null. One read at a time; `pause()`/setImmediate each `BATCH` (32) candidate reads and after each
  project. Candidate rejection explicitly checks `parentSessionId`; opening only candidates keeps read cost proportional to likely schedule
  runs rather than the whole transcript history.
- Store `<dataDir>/schedule-history/imported.json`: `{ v: 2, projects: { <registry path>: { runs: { <sessionId>: { slug, folder, created,
  dueMs } }, unattributed, final } }, seeds: { <sessionId>: <proof> | 0 } }`. Publish changed project/proofs by temp + `renameWithRetry`;
  update in-memory store only after write succeeds. Changed entry calls `onProgress` → `schedule-history-imported`/preload
  `onScheduleHistoryImported` → debounced tab reload.
- `final` requires readable directory, at least one owned stored run and no attributed missing-slug seed; nonowned lookalikes do not make it
  final. Missing project entries read next pass, nonfinal once per launch, final never reread. Unreachable root keeps prior runs/count without
  listing schedules. Rereads preserve/add stored runs without duplicates.
- `seeds` caches line-1 proof only (`{ cwd, slug, folder, created, dueMs }` or 0), not ownership. Re-evaluate ownership/current slug for
  unimported candidates on each eligible pass, allowing orphan/rejected candidates to follow registry changes. Already imported runs stay with
  their saved owner; final projects are not reread. This distinction is pinned by the orphan/nested-project cases in
  `test/schedule-history-import.test.js`; already imported records are additive.
- Reuse cached candidate heads across eligible rereads; only new candidates require bytes, no global cap. First successful project-reading
  pass per launch prunes proofs not seen by its scan; stored runs remain. Ignore obsolete orphans/rejected fields and read those heads again
  once.
- Never read/write global `scheduleHistoryImported`. Read v1 stores without final, reread eligible entries and rewrite v2. Missing/unreadable
  store reruns idempotently. Per-project non-ENOENT transcript error, unreadable schedules or failed publication does not stop other projects:
  keep successes, finish failed with first error, call `onSettled`, retry no sooner than importer `RETRY_MS`. Own reload cannot loop; visible
  minute refresh or next launch listing retries. Importer `RETRY_MS` is five minutes, distinct from background cleanup’s constant of the same
  name. The old global marker made unreachable or late projects empty forever; keep progress and finality per project instead.
- With a store present, state stays done during wait/reread (quiet note); pending/waiting/running is first-import progress. Listing combines
  marked own folders plus imported worktree folders, matching ID + folder + registry owner, adds imported/dueMs and `history: { state,
  unattributed, error? }` summed only over currently listed projects. Results still lookup by session ID. `scheduleHistoryNote` appears for
  import progress/failure, unattributed candidates or listed nonrunning no-result runs; no gap means no note.
- Tests: `test/schedule-history-import.test.js` uses historical seed-shape fixtures indexed through `readSessionDisplayHeader`; covers
  lookalikes/forgeries, idempotence, partial failures/index wait/nonblocking listing, candidate-only bounded reads, failed store/schedule
  reads, encoded collisions, retry loops, unreachable/no-candidate/renamed/late/nested/prefix projects, v1 upgrade/quiet note, proof
  reuse/pruning and Windows case. `test/dom-schedules-tab.test.js` checks outcome text/gap-only note/progress reload;
  `test/schedule-list.test.js` checks main wiring.

## Test home isolation

- Runner captures `os.homedir()` at load. Tests capable of seeding must construct `isolatedHome(t)` and `install()` BEFORE requiring runner,
  including indirect archived-projects imports: sets HOME/USERPROFILE and evicts require cache. After hook checks disposable project folders
  and rejects only real-home folders for fired projects or fixture temporary prefixes, including resolved/legacy unbounded encodings;
  unrelated CLI folder changes are allowed. Original directory is listed only, never its files read/changed. Restore env/cache and remove
  disposable home even on failure. Use `test/fixtures/isolated-home.cjs`.
- `SWITCHBOARD_TEST_REAL_HOME` supplies a fake real home for leak/concurrent-writer tests; normal runs do not set it. Strict prefix guard
  names old leaked folders and keeps failing until manually moved out. Catch-up callbacks only record fired projects; assertions belong in
  file-level after hook outside launcher catch. Re-enable/catch-up exercise shipped scheduler; Archive VM shares disposable home; Run now
  stubs seed and expects no folders. Provenance’s separate Electron process is excluded from Node-only checks; slug-group DOM and
  `test/fixtures/browser-mode.cjs` simulate data without writer.

## If you change this, also check

- Check `public/dialogs.js` creator, `public/schedules-view.js`, independent exit subscription in `public/memory-workfiles-view.js`,
  `file-lists.js`/Agent Files marker, `public/sidebar.js` project clock, `archived-projects.js`/`test/schedule-disable.test.js` parser-coupled
  rewrite, and `SCHEDULE_CREATOR_TEMPLATE` on format changes. Keep main’s extraction anchors/fixture dependencies, `scheduleIpc.init` before
  scheduler, shared `cleanPtyEnv`/global shell profile; schedules have no separate shell selector. Keep `.project-schedule-btn` wiring and
  `archivePlanForGroups` on the same scanner/rewrite semantics.

## Limitations worth knowing

- No queue, sub-minute precision or cross-machine sync. Without catch-up, closed/sleeping app loses due minutes; with it, only
  `CATCH_UP_WINDOW_MS` is recovered (monthly runs older than that are missed). Local Date supplies no DST compensation: nonexistent
  spring-forward times do not fire.
