---
verified: 32983283 2026-11-29
covers:
  - "public/file-panel.js"
  - "public/touched-files-view.js"
  - "src/main/changes/remote-touched-files.js"
  - "src/main/changes/session-touched-files.js"
  - "src/main/changes/touched-transcript-cache.js"
---

# Context: touched-files

**Purpose**: a per-session list, in the right-hand file panel, of the files the
session's *file tools* touched, local and remote. It answers "who touched what"
where Changes cannot: outside any repository, with no git, when sessions share a
tree, after a change was committed or reverted (issue #309). Files clicked
elsewhere (terminal links, `openFile`) open here too, except links in a remote
session. User doc: `docs/touched-files.md`. IPC and its guard row:
`.ai/contexts/ipc-bridge.md` ("Touched files").

## Key files

| File | Role |
|---|---|
| `src/main/changes/session-touched-files.js` | No electron. `extractTouches(line)`, `resolveTouchedPath(raw, {cwd})`, `collectSessionTouchedFiles(opts)` (the walk, dependencies injected), `listSessionTouchedFiles(sessionId, deps)` (the IPC's target resolution). |
| `src/main/changes/touched-transcript-cache.js` | The incremental time-window cache. |
| `src/main/changes/remote-touched-files.js` | Remote disk inspection and reads. |
| `public/touched-files-view.js` | The `'touched'` tab: rows, toggle, refresh, and `openTouchedPath`, the route every clicked file takes. |
| `read-session-file.js` | `enumerateSessionFiles(folderPath)`: parent and subagent transcripts, both layouts. |

- `touched-files-view.js` loads after `file-panel.js`, which reaches
  `initTouchedView`, `renderTouchedTab`, `hideTouchedView` and `openTouchedPath`
  behind `typeof`, except `endCurrentTab`, which calls `openTouchedPath` and
  `openTouchedTab` directly (declared in `eslint.config.js`). `tool-bar.js` calls
  `toggleTouchedTab`.
- Main modules live in `src/main/changes/` (ADR 0005, step 6). The
  `./session-touched-files` require in `git-changes-file.js` stays lazy (an eager
  one closes a cycle through `remote-touched-files.js`); the Windows path tests in
  `test/git-changes-file-paths.test.js` assert their eager VM stubs are consumed;
  the lazy one is exercised by the Touched calls.
- The editor's **Open in default app** and **Reveal in folder** come from
  `createViewerFileActions`, for local files, images included (remote files have
  neither):
  `.ai/contexts/viewer-panel.md`, "Local file actions".

## What "touched" means, and what it does not

- A row exists when an assistant `tool_use` block named `Edit`, `Write`,
  `MultiEdit` or `NotebookEdit` has a non-empty string `file_path`
  (`notebook_path` for `NotebookEdit`). Nothing else counts.
- It is a **lower bound**: most changes made through `Bash` are invisible here.
  Shell commands are not parsed: redirections, pipes, `find -exec` and computed
  names would make any coverage figure a guess.
- The info button opens `TOUCHED_COVERAGE_TEXT` in `#touched-coverage` in a
  modal, also while loading, on failure and on an empty list. Escape, close and
  an outside click dismiss it and refocus the button; its capturing Escape keeps
  list/editor navigation from firing; Tab stays on the close button.
- The empty state reads "No files touched by the file tools", never "nothing
  changed": Changes stays the authority on the working tree.
- The transcript records intent, not outcome: a refused `Write` is listed. A
  local row's `state` is checked when the list is built: `present`, `gone`
  (`ENOENT`/`ENOTDIR`), `not-file`, `unreadable` (other error, or no answer in
  3 s) or `refused` (see "Trust"). A remote row is `unknown` until its batch
  resolves. A path refused locally before transport is classified without the
  host but shown `refused` only with the batch's result; a batch made only of
  refused paths never contacts the host ("Remote sessions" below).
- The list is not live: built on open and on refresh, never on busy-to-idle.

## Trust: the paths are attacker-influenced

A sandboxed session writes its own transcripts, so every path may be an
attacker's choice. Listing one is harmless; the guards cover what the listing
*does* with it.

- **`resolveTouchedPath`** accepts a normalised absolute path and sends to
  `unresolved` (no `path` field): control characters (C0, DEL, C1, U+2028/2029,
  every `\p{Cf}`: a bidi override displays `report<U+202E>txt.exe` reversed while
  opening the real file), over 4096 characters, a leading `~`, and on Windows a
  leading double separator (UNC, `\\?\`, `\\.\`: a `stat` on UNC reaches the
  network), a rooted path with no drive, a drive-relative one.
- **A relative path** resolves only against `verifiedTranscriptCwd`
  (`encode-project-path.js`): the transcript's own `cwd` must encode back to its
  folder, or equal the folder's recorded remap (`.ai/contexts/session-cache.md`,
  "Transcript cwd trust"). Parent and each subagent are verified on their own
  transcript, so a subagent whose cwd encodes to another folder (a worktree, for
  instance) and matches no remap leaves its relative paths `relative-no-cwd`.
  The Changes target's cwd is never used.
- **Before any `stat`**, `isSensitivePathAsync` runs: the credential-directory
  denylist over the literal and realpath candidates, 8.3 and `\\?\` forms
  included, failing closed when a realpath or ancestor lookup fails other than
  as missing (`.ai/contexts/ipc-bridge.md`, "Sensitive-path candidates"). A hit or a throw
  gives `refused` and no `stat`. The row stays, so the user sees the
  session reached for it.
- **Listing is not opening.** Only a row with `openable === true` and
  `state === 'present'` is clickable, through the main read guards (sensitive
  path, regular file, size, binary). A refused read leaves the list with the
  refusal. The absolute path is the one main returned.
- **The folder** from `getCachedFolder` must be a plain name (no separator, not
  `.`/`..`) before joining; a `sub:` id is refused. A remote folder key splits
  into a validated alias and a plain folder name.
- **Rendering** is `textContent`; unresolved paths show unsafe code points as
  escapes (`\u202E`, `\u{E0041}`); `.touched-file-path` is
  `unicode-bidi: isolate`. Source labels (subagent type from `.meta.json`) lose
  control characters and are cut to 80.

## Bounds

- 500 resolved rows and 500 unresolved; overflow is the `omitted` counter (each
  duplicate of an overflowing path counts again), not a kept set.
- `extractTouches` takes only lines that pass its prefilter (`tool_use` plus a
  quoted tool name) and skips a passing line over 4 Mi characters: a tool call
  carries at most a model output. The prefilter does not keep `JSON.parse` off
  the cache scan: `backwards` parses every line under the 32 MiB limit once,
  tool line or not and whatever its length, to read its timestamp, then hands
  the object to `extractTouches`. A line over 32 MiB without a newline is
  skipped unparsed. Skipped lines of both kinds count in
  `coverage.skippedLines`, shown in the summary.
- 256 MiB of transcript per list build across the session's files, then
  `coverage.truncated`.
- **The disk check is bounded as a whole.** Sensitivity guard (realpath, lstat)
  and `stat` share one 3 s timeout per path, 8 in flight; a timeout means
  `unreadable`. A timed-out call still holds a libuv thread, so after 8 timeouts
  the remaining rows are `unreadable` unchecked: planted paths on an offline
  drive hold about 16 threads, not 500.

## Incremental time-window cache (#444)

- `mainTouchedCache` is an LRU of `TOUCHED_CACHE_SESSIONS` (32) sessions keyed by
  folder and session ID, each with at most 1024 transcript records, 1000
  path/tool summaries per transcript and 4000 in total. Raw paths are cut to
  4097 characters, one over the limit, so the invalid-path guard still fires.
- Requests are serialized, so concurrent opens cannot count an append or an
  extension twice. Local guards and stats run on every request: cached content
  never caches permission to open.
- A record is keyed by path, size and mtime and holds the verified cwd,
  per-path/tool counts and latest timestamps, the scanned range's start and the
  last complete newline. An unchanged file is neither read
  nor parsed unless the window grows. Growth validates a bounded prefix and an
  anchor before the old end, then parses only the added complete lines.
  Shrinking, a same-size mtime change or a changed prefix/anchor rebuilds the
  record. Deleted transcripts drop out at enumeration; delete-session calls
  `dropSession`. A failed or budget-exhausted read is discarded so a later
  request retries.
- At the per-transcript ceiling a newer touch evicts the oldest summary and an
  older one counts as omitted, so an append and a fresh backward scan agree.
- The window starts at `TOUCHED_WINDOW_DAYS` (1) and grows by
  `TOUCHED_WINDOW_STEP_DAYS` (10). Each transcript is scanned backwards in 64 KiB
  chunks, split on byte newlines before UTF-8 decoding, each line parsed once
  and its object shared by timestamp and touch extraction.
  The scan stops before the first entry older than the window and keeps that
  offset for the next extension. A never-loaded transcript whose mtime precedes
  the window is skipped. Timestamp-less entries are kept within the scanned
  range. The cwd header lookup runs once per new or rebuilt record, after the
  mtime skip.
- A final unterminated line counts when it is complete valid JSON, merged into a
  copy while the cached end stays at the last newline, so a later append
  rereads it without double counting.
- Pitfall: the backward stop assumes chronological top-level timestamps; an
  out-of-order recent entry is missed until the window grows. The scan does not
  search past that boundary.
- The response carries `files`, `cachedFiles`, the requested and loaded window
  starts, `hasOlder`, `olderFiles` and `nextOlderTimestamp` (newest skipped mtime
  or scan boundary). When a ten-day step would reach no known older touch or
  transcript, the renderer jumps to the newest one, rounded up to whole days. The
  button goes once nothing older is hidden or unread.
- With the new window inside its cached range the renderer extends with no IPC;
  otherwise it needs an incremental IPC and parse, since avoiding both would
  mean reading all history on open. A click during a refresh redraws at once and
  queues one follow-up only past `loadedWindowStart`; a refresh ending short of a
  window widened meanwhile starts one for it (#510).
- Hidden-file counts are exact for cached history; with history unread the list
  says "Older files not counted yet", because unread bytes give no distinct-file
  count and no size estimate is shown as one.
- Rows show their latest touch across parent and subagents; under
  `TOUCHED_RELATIVE_THRESHOLD_MS` (one day) in minutes or hours, else
  `toLocaleString`; the formatter takes an injected clock. Present rows' tooltips
  add `diskMtime`. Order: latest first, path tie-breaker, unknown times last; the
  toolbar can sort by path.
- Selection, scroll, sort and window survive closing the editor, tab and
  session switches; scroll is saved before a session hides the shared list. A
  refresh result lands on its own tab while something else is shown and renders
  on return with no IPC; list snapshots survive another session using the DOM.
  The panel shell is outside this navigation.

## Decisions that were open in the issue

- Decided (issue #309): Touched is its own tab and toggle (`Touched`, after the
  conditional `Diff`), not a Changes section, because the issue keeps the
  Changes panel out of scope.

## Not covered

- Files touched through `Bash`, MCP tools or any other tool.
- Attribution between sessions sharing a directory, beyond the `sources` labels.
- A tool result reporting failure (`is_error`) is not read.

## Remote sessions (#454)

- `listSessionTouchedFiles` reads `mirrorProjectsDirFor(dataDir, alias)/<folder>`
  with the local parser, cache, enumeration (subagents included), window and
  ordering, and POSIX rules even on Windows. A path must be absolute with no control character and no `..`
  segment, checked before normalisation, else `invalid-remote-path`: relative
  paths stay unresolved even with a recorded cwd. Local guards and stats never
  inspect a remote path.
- One batch per disk-info request, up to 500 accepted paths, through Changes'
  `defaultRunRemoteCommand`. Paths go as newline-delimited stdin (`input`, read
  with `IFS= read -r`) and the quoted command holds only the fixed script, so a
  long list cannot exceed the command-line limit; control characters, newlines
  included, are refused first. Results are positional, so a filename cannot
  inject a record.
- The renderer asks `diskInfo: false` to show mirror rows at once, then asks for
  disk info; inspection runs after the cache queue is released. Concurrent
  requests for one session and path set share one in-flight batch; finished
  batches are not cached. A Refresh during either phase queues one follow-up, an
  older-history click only when its window passes the loaded range. Each
  mirror/disk pair keeps one window snapshot, so an older answer cannot reset a
  widened window; the follow-up runs only if its list is still current or the
  return list. `unknown` rows read `checking` while `diskInfoPending` is set.
- The batch needs a POSIX shell and GNU coreutils (`realpath`, `stat`, `tr`);
  mtime arrives in epoch seconds (converted to ms); stdout cap 64 KiB, timeout
  20 s. Missing GNU flags, transport failures, timeouts and malformed or
  oversized answers leave every accepted row `unknown` (never `unreadable`), with
  no mtime and no click. Missing and unreadable stay distinct. No retry or
  polling; an empty or all-refused list makes no call.
- Literal credential and `.git` paths are refused before transport; on the host
  the canonical path is checked, then used for `stat` and read. The remote
  denylist adds `/etc/shadow`, `/etc/gshadow`, `/etc/ssh/ssh_host_*`, `*.pem`,
  `*.key` and SSH key basenames `id_(rsa|dsa|ecdsa|ed25519)([._-].*)?`, literally
  and after resolution, JS and shell from one list. `id_generator.py` and
  `id_utils/` pass; `id_rsa.py` is refused on purpose: the rule covers every name
  a key, its public half or a copy takes (`id_rsa.pub`, `id_rsa.bak`,
  `id_rsa-old`) and does not guess from the suffix whether a file is source.
- Limitation: a same-user process can swap a directory for a symlink between
  `realpath -e`, the guard and `head`. Reading the resolved path stops a change
  of spelling from redirecting the read, but nothing binds the checked components
  to the open; the protection assumes they are not replaced concurrently.
- Opening a remote row passes its session ID to `readFileForPanel`; main resolves
  it with `resolveGitChangesTarget`, and a non-remote or unknown target fails
  with no local IO. The host checks guard, regular file and readability, then
  reads at most `REMOTE_TOUCHED_READ_MAX_BYTES + 1` (2 MiB): oversize is refused,
  never shown incomplete. `rawStdout` keeps bytes across UTF-8 chunk
  boundaries; text and HEAD use the strict decoder and binary refusal. Overflow
  is explicit, so an oversized HEAD blob reads as too large, not a connection
  failure.
- The root comes from a quoted, literal-pathspec Git probe. Under it a file gets
  its HEAD pair (empty original when untracked). Outside it, or when the probe or
  the HEAD read fails for another reason than the transport (removed cwd, no
  Git, dubious ownership), it opens plain. Probe code -1, SSH 255 and timeouts
  report the connection failure.
- Remote files are read-only; the inline and side-by-side factories take
  `readOnly`, so the HEAD diff stays visible. Reload keeps the remote target; no
  watcher is armed. Main refuses saves addressed to a remote session from the
  resolved target, whatever the renderer's flags, with no set of remote path
  strings, so a local file with the same spelling stays savable.
- Remote Git keeps the host locale; HEAD-missing detection matches only English
  `path … does not exist in 'HEAD'` / `invalid object name 'HEAD'`, so a
  translated message opens the plain read-only pair. Fixing it needs a
  separate remote change; no locale prefix or remote shell dependency is added.
- Tests: disposable mirrors, injected transports, shipped IPC handlers, real
  CodeMirror factories; a local fake host (`test/remote-touched-shell.js`) runs
  the exact scripts on disposable files, hostile names and a credential symlink
  included. No real host, SSH or Electron.

## Shared editor (#450)

- `openTouchedEditor` builds the Changes tab state (`renderChangesDiff`,
  `ensureChangesEditor`, `#changes-diff-view`, `#changes-diff-host`), keeps the
  list as `returnList` and mounts the shared splitter and editor below it. The
  header stays Touched files; Touched has no Back control (Changes keeps its
  own). Escape and close go through the shared discard guard and restore the
  full-height list, rereading nothing. Escape bubbles after the editor's
  handlers and ignores prevented or composing events, search/panel/tooltip
  targets and inputs outside editor content. Row switching runs the guard before the read and rechecks for edits
  made during it. Selection, sort, window and list DOM identity survive.
- `renderPanelListLayout`, `currentPanelListLayout`, `applyChangesListHeight`
  and one `createSplitter` serve both lists. Changes keeps pixels; Touched stores
  `touchedListRatio` (default 0.4, guarded localStorage, same minimum list/editor
  heights), reapplied on resize; the editor takes the rest, and closing it
  restores the list's flex sizing. List controls stay usable with the editor
  open.
- `read-file-for-panel` with `{editor: true}` finds the repository from the
  file's own directory, even outside the session's repository.
  `readTouchedChangesFile` reuses `readChangesFile` with `staged: true`: the
  original is HEAD even when the index differs, empty when untracked. Containment and link checks stay.
- Only the Touched check resolves file and root with `fs.realpathSync.native`
  (8.3 names, junctions, temp aliases) before deriving the relative Git path;
  containment ignores case on Windows and refuses sibling prefixes. The native
  paths feed that comparison, the relative operand and a `.git`-segment check
  on the native file path (`hasGitSegment(canonicalPath)`); discovery and the
  shared guards keep the shared resolver's spelling. A missing repository file is
  refused before the operand, so mismatched temp spellings cannot turn a refusal
  into plain editing.
- Test guidance: Changes fixtures canonicalize temp roots, Touched ones keep
  their spelling so aliases stay exercised; the Windows short-path regression
  compares derived and native spellings before skipping; injected resolution
  tests cover the mismatch on every platform.
- A literal or native path with a `.git` segment is refused before probing, in
  the ordinary read and plain-save IPCs too (`fs.realpathSync.native`, so 8.3
  metadata aliases are caught).
- `noRepositoryAt` allows the non-repository marker only for exit 128, a cwd
  directory stat and exact `false` from the bounded `gitEntryAtOrAbove` walk,
  never from stderr. A `.git` with HEAD, a gitfile or a symlink (dangling too) is
  presence; HEAD-less directories are ignored and cannot hide a higher entry. Any
  uncertainty is refusal: HEAD errors other than ENOENT, inaccessible ancestors,
  missing filesystem operations, failed realpath/stat, unusable device data. The
  walk honours `GIT_CEILING_DIRECTORIES` (nearest strict ancestor) and stops at a
  device boundary unless `GIT_DISCOVERY_ACROSS_FILESYSTEM` allows it; the rules,
  shared with Changes, are in `.ai/contexts/changes-view.md`, "Not a
  repository". A thrown or code -1 discovery (spawn failure, timeout, output
  overflow) falls back to plain.
- Local Git runs with `LC_ALL=C`, `LC_MESSAGES=C`, `LANG=C`, `LANGUAGE` removed,
  the parent locale untouched. Coverage: the French-stderr/`localGitEnv` tests,
  empty-ancestor, ceiling and device-boolean cases, the real-Git Unicode case.
- Plain fallback: a `readChangesFile` refusal in `TOUCHED_PLAIN_REASONS`
  (`invalid-path`, `mixed-eol`, `too-large`, `git`, `repo`: a rev-unsafe name,
  mixed EOL, an oversized HEAD blob, a blob read other than success or exit 128,
  a failed reread) opens the guarded content as both sides, EOL folded. Refusals
  that stay refusals include: a binary file or HEAD blob, invalid UTF-8 (never
  lossy, never editable), size, non-file, unreadable.
- A hard link inside a repository is refused (`hardlink`) only when the read
  reaches the repository guard (`resolveTargetInsideRepo`): the relative
  operand must pass `isSafeRevPathOperand` and the reread must find the
  repository. Otherwise the plain fallback comes first and gives an editable
  plain pair whose `git: false` save writes the hard link in place: a rev-unsafe
  operand (`invalid-path`, for instance a root-level name starting with `-`), a
  failed reread (`repo`), or a discovery that fell back to plain.
- Panel reads and saves use the strict UTF-8 decoder, so a save after a refused
  open leaves the original bytes.
- A final symlink opens plain read-only (`createReadOnlyViewer`, no Save);
  every panel save and the repository write helper refuse it independently.
  Sensitive, metadata, size and binary checks run first.
- An identical pair or `git: false` opens with no gutter and the mode toggle
  hidden, the stored diff mode unchanged: `createEditableViewer`, or
  `createReadOnlyViewer` when read-only. Modified and untracked files use the
  Changes mode and merge factories.
- `save-file-for-panel` takes `{git, version}`. A Git file uses
  `writeTouchedChangesFile` (rediscovery, then `writeChangesFile`'s byte-version
  check). Other pairs carry `versionOf` of the opened bytes; the save checks it,
  keeps the sole EOL and the BOM, and returns the new version for later saves
  and watcher compares. A hard link on a plain pair (outside a repository, or a
  fallback above) is written in place; a
  mixed-EOL file (a plain pair, even inside a repository) saves as LF; a save
  without a version keeps the expected-content guard. Saving a deleted file
  answers "File does not exist" and recreates nothing.
- Refresh, Save and Reload reread the absolute file only; watching uses
  `watch-file`/`file-changed`, released on close. Idle refresh serves only a
  Changes list without a return list; Touched rereads on watcher, Reload, Save.
- Dirty buffers survive another tab taking the slot through the Touched stashes
  ("Stashed edits"); Changes has its own single stash, each list restores only
  its own, and restored Save controls update after the editor mounts. Switching
  to the other list stashes. Active Touched editors keep the unsaved-file close
  prompt. The Changes toggle is pressed only for a Changes tab with no return
  list and opens Changes over a Touched editor. The Touched toggle is pressed for
  its list or an editor whose `returnList` it is; clicking it closes through the
  discard confirmation, not a stash.
- Tests: jsdom over shipped renderer files; `test/touched-editor-ipc.test.js`
  runs the shipped IPC handlers on disposable files and a fixture repository.
  The Touched journey in `e2e/changes.spec.js` (merge editor, width, close with a
  visible list) needs a separate live run.

## One route into Touched (#472)

Every file opened by a click outside the Touched list goes through
`openTouchedPath(sessionId, filePath, {line, origin})`: terminal path and
`file://` links (`openFileInPanel`, `.ai/contexts/terminal-path-links.md`), the
terminal menu's "Open in panel", and IDE-emulation `openFile` (`mcp-open-file`).
The panel's tab types are `changes`, `touched` and `diff`; a `.work-files`
document opens through these routes like any file.

- **Origin.** `'link'` for terminal routes, `'mcp'` for `openFile`, `'row'` for a row. A link or a row is the user's click and may ask "This file has unsaved edits. Discard them?"; `'mcp'` and a replayed open never ask (`.ai/contexts/viewer-panel.md`, "Nothing a session triggers shows a modal").
- **Owner.** A link in a panel shell opens in the owning session's panel
  (`panelTerminalOwnerOf`), whose transcripts Touched reads.
- **Remote.** A `'link'` first calls `resolveTerminalPaths(sessionId,
  [filePath])`; `reason: 'remote'` ends the open with no read or panel change,
  any other answer goes on to the guarded read. Main decides:
  `resolveGitChangesTarget` answers `kind: 'remote'` for a remote folder, a live
  session whose `kind` is set and not `'local-pty'`, and an exited remote-attach
  terminal (kept in `exitedRemoteSessionIds` until the renderer closes it);
  `resolveTerminalPathsCwd` tests `kind === 'remote'` before `ok`. The sidebar
  DOM is never consulted. `'mcp'` skips the check: remote sessions never get the
  bridge.
- **An unanswered MCP diff in the slot** keeps it: the open is stored in `tab.pendingTouchedOpen` (a later one replaces it) and replayed only when that diff ends; another diff cannot consume it (`.ai/contexts/viewer-panel.md`, "An open that arrives over a diff").
- **Touched not in the slot**: a fresh list opens
  (`openTouchedTab(id, {restoreStash: false})`); a dirty Changes buffer goes to
  `changesStash`; Touched stashes stay put.
- **The file**: `openTouchedFile`. The file already open (by `filePathKey`) is
  not reread; a `line` sets `pendingLine` and switches formatted markdown to
  source. A stashed file is restored. Otherwise `readFileForPanel(path, {editor:
  true, image: true})` for a local list, `{editor: true, sessionId}` for a remote
  one; a `line` opens the source there.
- **`'mcp'` over a dirty editor**: the file is read and listed as opened, the
  editor untouched; a stashed file is listed without a read, both buffers kept.
- **A refused read**: on a local list `binary`, `encoding` and `too-large` show
  "This file can't be shown here." with an action ("Images"), any origin. Other
  refusals show "Could not open the file: <reason>" for a link or `openFile`,
  without the path (it never passed `resolveTouchedPath` and may hold format
  characters); a row click shows `<path>: <reason>`.
- **A git-changed file** opens with its diff against HEAD
  (`readTouchedChangesFile`). A click never opens the Changes list.
- **The editor read refuses what a link check does not**: failed discovery with
  repository evidence or an uncertain walk, and `resolveTouchedPath`'s rules.
- **`src/main/integrations/mcp/mcp-bridge.js`** sends `{filePath}` only and reads
  nothing, so a refused file's bytes never cross IPC on this route.

## Opened rows (#472)

A file opened by a link or `openFile` that the file tools did not touch is listed
above the touched rows under a `.changes-subagent-header` "Opened, not touched by
the file tools": one `.touched-file-row.touched-opened.touched-openable` per
path, labelled `opened`, no time or tools, path by `textContent` in a
`.touched-file-path`. Its click goes through `openTouchedFile` and the same read
guards as a touched row.

- **Model**: `state.touchedOpened`, newest first, on the session state: survives
  Refresh, reopening Touched, session switches and `rekeyFilePanelState`; not
  persisted.
- **Bound**: `TOUCHED_OPENED_MAX` (50); reopening a listed path moves it up.
- **Added** after a non-row read answers `ok`, or with no read for an `'mcp'`
  open of a stashed file over a dirty editor. A refused read or a row click adds
  nothing.
- **Deduplicated at render** against `data.cachedFiles || data.files` by
  `filePathKey`; selection compares `filePathKey` on both sides, so on Windows a
  link spelt `c:/w\a.js` selects the touched row `C:\w\a.js`.
- **Drawn in every list state** (loading, error, empty: a plain terminal has no
  transcript); `touchedOpenedRevision` is in the list signature.
- **Not counted** in "N files touched".
- **Trust**: never from a transcript, never sent to main as a list.

## Stashed edits (#472)

`state.touchedStashes` is a `Map` keyed by `filePathKey(absolutePath)` (on
Windows, backslashes become slashes and case is folded, so two spellings of one
file share an entry), oldest first. `stashChangesEdits` on a dirty Touched editor (a tab with a `returnList`)
stores the stash object plus `type: 'touched-stash'` and `filePath`. Remote and
read-only tabs are never stashed, even dirty, so a stash cannot turn them into
editable local files. A stashed file is never also in an editor: opening it
restores and removes the entry. Entries exist only because the user typed, so
the map has no bound.

- **Restored** (with the `restoredEdits` notice): when the file is opened again
  from a row or link, returning to the list now in the slot
  (`restoreChangesEdits(..., {key, returnList, line})`; a `line` opens the source
  there); by the Touched toggle,
  newest entry with its own list; when the CLI ends a diff
  (`endCurrentTab(..., {restoreStash: true})`) with no open waiting.
- **Kept**: closing the panel, turning Touched or Changes off, and the panel's
  close on a diff restore nothing; entries wait for the quit check, a later open
  or the toggle.
- **Quit check**: `collectUnsavedFileTabs` takes the current tab when it has an
  `absolutePath` plus every session's entries, keeping the dirty ones (`content
  !== savedContent`). Save calls `saveFileForPanel(filePath, content,
  savedContent, {git, version})` and removes the entry on success; a refusal
  keeps it and the dialog says why.

## Markdown, formatted (#472)

A Touched editor on markdown (`isMarkdownPath` in `public/viewer-toolbar.js`:
`md`, `mdx`, `markdown`, any case) opens formatted unless a `line` asks for
source. `#changes-diff-format-btn` toggles, with `aria-pressed`, and shows only
for a tab with `absolutePath`, which only Touched sets, so a Changes list editor
never has it.

- **Preference**: `localStorage.touchedMarkdownFormatted`; `'false'` is source,
  absent is `DEFAULT_TOUCHED_MARKDOWN_FORMATTED` (formatted), a throwing storage
  reads as the default and the toggle still switches the file. Only the toggle
  writes it.
- **Per open**: `tab.formatted` is computed in `openTouchedEditor` and
  `restoreChangesEdits`; the stash does not carry it, so a restored file follows
  the preference at restore time.
- **The buffer lives in source**: the editor stays in `#changes-diff-host`,
  hidden while formatted; `#changes-diff-preview` renders
  `readChangesEditorContent(tab) ?? tab.current`, so unsaved edits show and
  toggling never destroys the editor; Save and Reload stay. Each render of a
  formatted tab redraws the preview after `loadCodeMirrorBundle` (it provides `window.marked`), so a
  watcher reload shows. The preview element is shared by every tab and session:
  a render for another tab than the last (`changesPreviewTab`) resets
  `scrollTop` to 0; the same tab keeps it.
- **Formatted wins over the diff**: the diff-mode button hides; back in source
  the stored `changesDiffMode` view shows.
- **Escape**: the preview has `tabindex="0"` and takes focus on the toggle to
  formatted, so its keydown reaches the Escape handler via
  `closest('#changes-diff-view')`.
- **Layout**: `#changes-diff-preview` adds `min-height: 0` to
  `.markdown-preview`'s `flex: 1; overflow-y: auto`, so a long document scrolls
  inside the column-flex `#changes-diff-view`.
- **Sink**: `renderMarkdownPreview`, a sanitised sink listed in
  `.ai/contexts/viewer-panel.md`.
- Tests: the `markdown:` tests in `test/dom-file-panel-touched.test.js` use real
  `marked` and `DOMPurify`; `window.marked` is set only by the
  `loadCodeMirrorBundle` stub, as the bundle does in the app.

Tool entry point: the right-hand bar, for the shown terminal's owner. Changes
and Touched park an unanswered Diff; its button restores the same editor. See
[tool-bar.md](tool-bar.md).

## Images

- Only local reads request images ("One route into Touched"). Main runs the
  Git metadata, sensitive-path, regular-file and 2 MiB guards
  before sniffing. `src/main/files/panel-image.js` recognises PNG, JPEG, GIF,
  WebP and BMP by signature, not extension. SVG stays text; ICO and other binary
  formats are refused. GIF and WebP count only when the buffer holds a NUL byte,
  so NUL-free text starting with those signatures stays editable.
- `openTouchedImage` shares the tab layout and return list, sets `image`,
  `editable=false`, `noDiff=true`, watches the file and rereads with the image
  flag on `file-changed`. It renders an `img.panel-image` with a `data:` source,
  allowed by the CSP's `img-src 'self' data:`, without ViewerPanel. Images fit
  the pane; a click toggles intrinsic size. Format, Mode, Save and Reload hide. A decode
  failure shows the unsupported-format refusal; errors from detached images are
  ignored, so an old render cannot refuse the current image. Refresh clears open
  errors and refusals.
- The "This file can't be shown here." refusal ("One route into Touched") also
  follows a `binary`, `encoding` or `too-large` image reread. Its one action:
  an extension in the
  [viewer allowlist](viewer-panel.md#local-file-actions-1203) (case-insensitive)
  offers Open with system viewer (`openPath(path, { viewer: true })`, whose main
  guards are in that section); others offer Show in folder. Unflagged `openPath`
  keeps only its sensitive-path check.
  `SYSTEM_VIEWER_EXTENSIONS` lives in the pure main module with a classic-script
  copy in `public/touched-files-view.js`; `test/panel-image.test.js` compares
  them.
- `show-item-in-folder` checks a string absolute path, then refuses, in order,
  raw and native-realpath `.git` segments, sensitive paths, non-regular files,
  before `shell.showItemInFolder`; it returns `{ ok: true }` or
  `{ ok: false, reason }`, IO failures included. Either action shows an inline
  error when refused, rejected or unsuccessful; a successful retry clears it.
  Other read failures keep their message, no action.
- Tests: source-extracted IPC tests inject the sniff module and sensitivity
  guard; DOM fixtures forward read options and record both system actions; image
  DOM cases are in `test/dom-file-panel-images.test.js`, sharing
  `touched-panel-harness.js` with `test/dom-file-panel-touched.test.js`.

## If you change this, also check

- `test/session-touched-files.test.js` (extraction, resolution, walk, target
  resolution), `test/session-touched-cache.test.js` (real transcripts, read
  counters, partial UTF-8 appends, rewrites, deletion, LRU, repeated extensions;
  its one-day read counter includes chunk reads and validation probes),
  `test/dom-file-panel-touched.test.js` (route, opened rows, stashes, info
  modal), `test/touched-files-wiring.test.js`,
  `test/dom-file-panel-goto-line.test.js`,
  `test/dom-file-panel-unsaved-guard.test.js`
- `public/header-controls.js` (`HEADER_TOGGLE_ICONS`) and
  `test/header-controls.test.js`
- the guard row in `.ai/contexts/ipc-bridge.md`
