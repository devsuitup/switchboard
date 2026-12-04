---
verified: 7156c294 2026-11-29
covers:
  - "public/file-panel.js"
  - "src/main/changes/git-changes-file.js"
  - "src/main/changes/git-changes-runner.js"
  - "src/main/changes/git-changes-target.js"
  - "src/main/changes/git-changes-watch.js"
  - "src/main/changes/git-changes.js"
  - "src/main/remote/remote-attach.js"
  - "src/main/shared/run-to-exit.js"
---

# Context: changes-view

**Purpose**: a git-status view of a session's working tree in the right-hand
file panel, for local and remote sessions, editable in place on a local one
(issue #251). User-facing behaviour: `docs/changes-view.md`. IPC names and the
path-guard entries: `.ai/contexts/ipc-bridge.md` ("Changes panel"). The tab-type
integration: `.ai/contexts/viewer-panel.md` ("Changes mode"). Main-process
modules live in `src/main/changes/` (ADR 0005, step 6).

## Local file toolbar actions (#1203)

A successful `readChangesFile` pair includes `path`, the guarded disk path the
read used. The renderer keeps it as `tab.localFilePath` for Open in default app
and Reveal in folder; save and watch still send the relative path. Touched uses
its own absolute path. Remote and virtual diff content, pending reads and file
errors hide both actions. The shared toolbar and its extension policy:
`.ai/contexts/viewer-panel.md`, "Local file actions".

## Key files

| File | Role |
|---|---|
| `src/main/changes/git-changes.js` | Pure parser — no electron, no DOM, no fs. Required by `git-changes-runner.js` and by tests, not by `main.js`. |
| `src/main/changes/git-changes-runner.js` | Runs the git commands, local or remote, behind one interface. |
| `src/main/shared/run-to-exit.js` | The local spawn both runners share: settles on `close`, drains past the stdout cap instead of killing ("A capped read waits for git to exit"). An `input` option is written to stdin and closed (the `check-attr --stdin` call). |
| `src/main/changes/git-changes-target.js` | cwd resolution for the panel's IPCs, out of `main.js` so it can be tested (same rationale as `delete-session-target.js`). |
| `src/main/changes/git-changes-file.js` | The content pair and write target behind the editable diff: the `<rev>:<path>` guard, repository containment, the read and the write. |
| `src/main/changes/git-changes-watch.js` | The registry behind `git-changes-watch`: arms `fs.watch`, debounces (300 ms), re-arms after a rename, reports the repo-relative path. |
| `public/file-panel.js` | Renderer: the `'changes'` tab type, its rows, the editor, the read-only diff-line renderer. |
| `public/session-activity.js` | `onSessionIdle()` — the no-polling refresh hook. |

## Parser (`git-changes.js`)

- `parseStatusPorcelainV2(text)` → `{branch:{head,upstream,ahead,behind}, files:[{path,origPath,staged,unstaged,untracked,renamed,state}]}`. Records `1` (ordinary), `2` (rename/copy: `origPath`, `renamed:true`), `u` (unmerged, `state:'U'`), `?` (untracked, `state:'?'`). `!` and any unrecognised record type are dropped, never thrown on.
- `parseNumstat(text)` → `{[path]: {added, deleted}}`. git's binary `-` becomes `null`, not `0`, so "no lines changed" stays distinct from "count unknown".
- `mergeChanges(status, numstatStaged, numstatUnstaged, untrackedCounts, uncountedStatus)` → the panel's model. A tracked file sums both numstat maps: a file staged and then edited again has two independent diffs, and that is a common case. An untracked file takes its entry in `untrackedCounts` (a `Map` the local runner builds; numstat never reports untracked files), or `null` counts with `countStatus = uncountedStatus`. Every record carries `countStatus` ("Untracked line counts"). `totals` sums only known counts and reports `uncounted`.
- `countBufferLines(buf)` → `{lines, hasNul}` (git's line count and binary sniff over bytes); `parseCheckAttr(text)` → `Map` path → value from `git check-attr -z`. Both serve the local untracked count.
- `diffHeaderNamesPath(content, path)` → whether the `diff --git a/<p> b/<p>` first line names exactly `path`, verbatim or C-quoted (`gitQuotePath`) — the containment layer that needs no filesystem ("Untracked files").
- `countNewFileDiffAdditions(text)` → added lines of a new-file diff, `null` for `Binary files … differ`. It counts only after the first `@@`, because a file whose content starts with `+++ ` or `@@ ` is miscounted by a plain "starts with `+` but not `+++`" test.
- **Both parsers consume `-z` output** ("Quoting rule") and walk an explicit index into `split('\0')`, because a rename spans two tokens:
  - status `2 … <path>\0<origPath>\0` — origPath is the next token;
  - numstat `<added>\t<deleted>\t\0<old>\0<new>\0` — an empty path field signals a rename, the next two tokens are old then new; the `old => new` arrow spellings only exist without `-z`.
  - The record regexes carry dotAll (`s`): `-z` never quotes, so a raw newline in a path must still match `.`.

## Runner interface (`git-changes-runner.js`)

`createGitChangesRunner({kind, cwd, alias, exec, timeoutMs, fsOps, countLimits, hardened})` → `{status(), diff(path, {staged, untracked}), isWorkTree(), kind, cwd, alias}`. `status()` runs `git status --porcelain=v2 --branch -uall -z`, `git diff --numstat -z` and `git diff --cached --numstat -z` — one after the other locally, in parallel remotely ("Local reads run one at a time") — counts untracked files on a local session, merges, and reports `untrackedCollapsed`. `diff()` runs `git diff [--cached] -- <path>`, or `git diff --no-index -- /dev/null <path>` with `untracked: true`, capped at 512 KB (`MAX_DIFF_BYTES`) in UTF-8 bytes, cut on a line boundary, with `truncated`.

- **Local**: `runToExit('git', args, {cwd, env, timeoutMs, maxBuffer: LOCAL_MAX_BUFFER})` — no shell, so no argument can be read as a command; cwd is the spawn option, never `-C`; timeout 10 s.
- **Remote**: the ssh transport of `src/main/remote/remote-attach.js` (`buildRemoteCommandArgs`, `defaultRunRemoteCommand`): `ssh -o BatchMode=yes -o ConnectTimeout=5 -n <alias> "git -C '<cwd>' '--literal-pathspecs' 'diff' '--' '<path>'"`, timeout 20 s. This string **does** run through the far shell.
- **`invoke(args, opts)`** is the single choke point: it prepends `--literal-pathspecs` (`buildGitArgs`, plus `-c core.fsmonitor=false` for a hardened local runner, "Subagent worktrees"), runs at `opts.at` instead of the cwd when given, and passes `maxStdoutBytes` to the remote transport only (locally `LOCAL_MAX_BUFFER`, 20 MiB, bounds it).

### Paths are relative to the repository root

`git status --porcelain=v2` and `git diff --numstat` print paths relative to the
repository root; `git diff -- <path>`, `git ls-files`, `git check-attr` and a
`--no-index` operand take theirs relative to the cwd. With the cwd in `repo/sub`,
`git diff -- sub/in.txt` prints nothing. A session's cwd is often a
subdirectory, so every path-taking command — tracked and untracked diffs, the
remote `ls-files` check, `check-attr`, the local count pass and untracked
containment — runs at the root `git rev-parse --show-toplevel` names (looked up
once per runner; main builds one runner per IPC call, so nothing is cached
across calls). The three status commands stay at the cwd.

- The root is used only if absolute and `isSafeCwd`.
- A lookup that fails at the transport — ssh's 255, or a spawn that failed or timed out (-1), `isTransportFailure` — is the diff's answer as it stands: retrying at the cwd would pay a second full timeout on an unreachable host and bring back the empty diff a subdirectory cwd gives. A lookup git itself refuses leaves the diff at the cwd.
- A transport failure often leaves stderr empty, so `firstError` names it: "git timed out or could not be run" (-1), "the ssh connection failed" (255), never "git exited with code -1".
- Without a root the count pass marks every untracked row `unavailable`.
- Cost: one git call before each diff, and one per local `status()` that has untracked files.

### Quoting rule: literal pathspecs, `-z`, a stdout cap, and single-quote escaping — not an allowlist

Five independent defences:

1. **`--literal-pathspecs` on every invocation** (`buildGitArgs`, local argv and remote string). Without it a path starting with `:` (`:(exclude)x`, `:/`, `:(top)`) is pathspec magic even after `--`. Belt and braces with the next point, not a replacement: a refactor that stops calling `buildGitArgs` must not silently reopen the hole.
2. **`isSafeGitPath` rejects a leading `:`** on its own.
3. **`-z` instead of `core.quotepath`.** Default porcelain v2 / numstat output C-quotes and octal-escapes a path (`café.txt` → `"caf\303\251.txt"`) whenever the user's `core.quotepath` is on; that spelling does not round-trip into a `git diff -- <path>` pathspec, and status and numstat could escape one path two ways. `-z` never quotes, so status and numstat correlate on the same bytes and the path handed back to `diff()` is the one git accepts.
4. **A capped stdout on the remote transport** ("Remote transport stdout cap"): bounds memory and time on a huge or runaway response; stderr's 4096-byte cap never applied to stdout.
5. **`shQuote()`** — POSIX single-quote escaping (`'\''`) around `cwd` and every arg of the remote string. This is what makes the remote command injection-safe: a single-quoted string can be broken only by a NUL, which cannot appear in a shell token.

Given (5), `isSafeShellArg`/`isSafeCwd`/`isSafeGitPath` stay a **denylist** — NUL,
CR, LF, empty or over 4096 characters; for paths also a `..` segment and a
leading `:` — not an allowlist. The `..` test is on segments split on both
separators: `has..dots.txt`, `v1..v2.diff` are real filenames git lists, and a
substring test would refuse them. Paths legitimately contain almost any byte (a
backtick or `$` included); an allowlist narrow enough to stop every shell
metacharacter would reject real filenames for no gain, since quoting already
neutralises them. This mirrors the `preLaunchCmd` lesson
(`.ai/contexts/ipc-bridge.md`, "IPC path-guard inventory"): a denylist failed
there because that string is deliberately raw shell; here it never is, so
closing by quoting is available and preferred.

- `buildRemoteGitCommand`/`shQuote` never emit a backtick outside a quoted token, for any input — `test/git-changes-runner.test.js`, with adversarial cwd/path values (backtick, `$(...)`, an embedded quote).
- An absolute pathspec outside the repository is refused by git itself (`fatal: … is outside repository`, exit 128), with or without `--literal-pathspecs`, so no own absolute-path check is needed; one inside still works. A `~` pathspec is never expanded (no local shell; single quotes remotely). Pinned against real git in `test/git-changes-runner-real-git.test.js`.
- One operand does not get this treatment: the `git diff --no-index` path of an untracked file, which git does not bound to the repository. It has its own guard ("Untracked files").

### Untracked files

An untracked file is a first-class row: one row per file, a real diff on
click, and counts that reach the header total. Its added-line count
(`countNewFileDiffAdditions`) counts only after the first `@@`, because a file
whose content starts with `+++ ` or `@@ ` is miscounted by a plain "starts with
`+` but not `+++`" test. Pinned against real git in
`test/git-changes-runner-real-git.test.js`.

**1. `status` runs with `-uall`, with a floor under it.** Git's default mode
reports a wholly untracked directory as one entry (`? newdir/`) — a row whose
path is a directory, unopenable and uncountable. `-uall` lists every file, which
makes "no row's path is a directory" an invariant.

- The cost is volume, not time (listing is fast even on every idle edge). Tens of thousands of untracked files overrun the remote `STATUS_MAX_STDOUT_BYTES` (2 MiB), and that cap is a hard error with empty stdout: taken at face value it would blank the whole panel, tracked changes included. So a `-uall` status failing **that way** (`isStdoutCapFailure`: the remote `stdout exceeded <n> bytes` or the local `stdout maxBuffer length exceeded`, both non-localised) is retried once in git's default mode; on success the result is `untrackedCollapsed: true` and the panel shows the tracked rows, the collapsed `? dir/` rows and a note.
- Any other failure keeps its own error: retrying on every non-zero exit would tell a user whose repository is unreadable that they have too many untracked files, and drop the real message. A failed retry returns the original error.
- The renderer caps the rows it builds at `MAX_CHANGES_ROWS` (500), with `+N more files not shown`; a subagent group at `MAX_SUBAGENT_GROUP_ROWS` (100). Every row is a DOM node with a listener, rebuilt on every busy→idle edge — an unbounded list puts tens of thousands of constructions on the UI thread exactly when a turn ends. 500 is a reading limit: a longer list is searched, not read, and this panel offers no search. Porcelain v2 emits tracked records before untracked ones, so the cap drops untracked rows first; the header total counts every file.

**2. The empty side is the literal string `/dev/null`.** `git diff --no-index --
/dev/null <path>` is exactly the new-file diff, with no index mutation. git
compares that operand as a string and never stats it (`diff-no-index.c`
special-cases it unconditionally, while `nul`, the Windows spelling, is honoured
only under `GIT_WINDOWS_NATIVE` and refused on Linux), so `/dev/null` is the
portable spelling — the real-git test runs it on the `windows-2022` CI leg. The
alternatives are worse: an empty temp file writes into a repository under test
(and must be cleaned on every error path, remote included); `git add -N`
mutates the index of a repository the user is working in, which a read-only
viewer must never do.

**3. Exit code 1 is success here.** `--no-index` exits 1 whenever the inputs
differ, i.e. on every successful untracked diff, so the shared `code !== 0`
rule would make every untracked row an error. This call's rule: **0 and 1 are
success, anything else is an error**, and empty stdout with a message on stderr
is an error (exit 1 is also how it reports `Could not access 'x'`). A successful
diff against `/dev/null` always has at least a `diff --git` header.

**4. A `--no-index` operand is a filesystem path: containment is resolved,
never inferred from the string.** `isSafeGitPath` can be a denylist because git
bounds a pathspec to the repository. **`--no-index` has no containment check at
all**: from inside the repo it prints `/tmp/…/outside-secret.txt`. So the runner
enforces it:

- **Syntactic** (`isSafeNoIndexPath`): `isSafeGitPath` plus no absolute path (leading `/`, `\`, `X:`) and no leading `-` (the operand sits where git parses options; `--` is not the only defence). A root-level file named `-…` is not diffable from the panel — an accepted, narrow loss.
- **Local, resolved** (`resolveLocalNoIndexOperand`, async; `resolveLocalNoIndexTarget` behind it): a symlink inside the repo to a directory outside yields an operand with no `..` that reads anything there, which no string check sees. `realpath` of the root and of the operand's **parent directory**; the parent must be the root or below (`path.relative`, not a string prefix — `/repo-evil` is not inside `/repo`). The parent rather than the leaf, because git treats the leaf by type (next bullet). `lstat` of the leaf must be a regular file or a symlink, which also keeps a FIFO (where `--no-index` blocks until the timeout) away from git. What git receives is the **guard's** operand, relative to the resolved root, never the caller's string — the TOCTOU rule of `ipc-path-validator.js`.
- **A leaf symlink is diffable only when it points at a file.** git `lstat`s a link to a file and prints `new file mode 120000` plus the target string, never the content. git **follows** a link to a directory, and `--no-index` then pairs operands by basename, `/dev/null` ↔ `<dirlink>/null`: a link to any directory holding a file named `null` reads it. `-uall` lists such a link as its own row, so only a click is needed. The leaf therefore gets a `stat()` too, and a link whose target is not a regular file is refused (`leafSymlinkIsDiffable`). A dangling link is allowed: nothing to follow.
- **The diff must name the file asked for** (`diffHeaderNamesPath`) — the layer without a filesystem, so it covers the remote transport. Every `--no-index` diff opens with `diff --git a/<path> b/<path>`, binary and empty files included; the pairing case says `a/dirlink/null`. The call runs under `-c core.quotepath=false`, so the line is compared with the verbatim and the C-quoted spelling (`gitQuotePath`: quote, backslash, control characters). Neither matching is a refusal, not an empty diff.
- **Remote**: no filesystem to resolve against, so git's own view comes first — `git ls-files --others --exclude-standard -z -- <path>` must return exactly that path before any diff is sent. It does not list a path behind a symlinked directory, a tracked file or a FIFO; it does list a symlink itself, so the header check closes the directory-link case here. One extra round trip per click, sequential: in parallel, the far host would already have read the file.
- `fsOps` (`{realpath, lstat, stat, readUpTo}`, sync or promise-returning) and `countLimits` are test-only injection, like `remote-attach.js`'s `spawnFn`; production takes `ASYNC_FS_OPS`. `resolveLocalNoIndexOperand` takes a fourth `pathOps` argument for the same reason ("Path arithmetic across platforms").

#### Path arithmetic across platforms

The local containment is `path` arithmetic, and `path` follows win32 rules on
the Windows checkout. Three points hold it together:

- **The operand handed to git is git-spelled.** `path.relative` returns `newdir\a.txt` on Windows; git writes `newdir/a.txt` in every header. `toGitPath` converts on the way out, so operand, requested path and header agree.
- **An empty `path.relative` means "the same directory", not "outside".** Two spellings of one directory (`/repo` vs `\repo`, a trailing separator, a different case) differ as strings while `path.relative` returns `''`; reading that as an escape refuses every untracked file in the root.
- **Test fixtures are platform-specific.** `/repo` is drive-relative on Windows, so a fake `realpath` returning it describes a directory the operand never resolves into, and tests pass or fail for unrelated reasons. Fixtures build roots with `path.resolve('/repo')`.

`path.win32` and `path.posix` exist everywhere, so both are injected through
`pathOps` and asserted on any machine (`test/git-changes-runner.test.js`,
`PATH_FLAVOURS`): a legitimate path resolves forward-slashed; traversal, an
out-of-tree symlink (another drive on Windows) and a sibling sharing the root's
prefix are refused; the leaf rules hold under either separator.

A symlink row is diffed, not shown as a `symbolic link → target` widget:
`new file mode 120000` plus the target line is git's own rendering, this panel
is a git viewer, and the guards above mean only links for which that rendering
is the whole truth reach git. The untracked calls go through the same
`invoke()` → `shQuote` path, so `/dev/null` and the path are each one quoted
token (asserted with a path containing a backtick and `$(…)`).

#### Untracked line counts

`git diff --numstat` never reports an untracked file, and no single git call
counts them all: `--no-index` takes exactly two operands, and a directory
operand is paired by basename (`Could not access '<dir>/null'`). One
`--no-index` per file in `status()` is ruled out by volume. So each transport
has its own answer, and every row without a count says why.

**The model.** Every record carries `countStatus`: `null` when counts are
numbers, otherwise one of `COUNT_STATUS`:

| `countStatus` | Set by | Meaning |
|---|---|---|
| `binary` | numstat `-` (tracked); NUL sniff, `diff` attribute or a `diff.<driver>.binary` driver (untracked, local); `Binary files … differ` (on open) | git gives no line count |
| `too-large` | local pass (over 1 MiB); on open (diff truncated at 512 KB) | too large to count |
| `over-cap` | local pass: past 500 files, past the 8 MiB byte budget, or not reached within the time budget | not counted up front |
| `on-open` | every untracked row of a remote session | counted when opened |
| `collapsed` | every untracked row of a collapsed listing (`? dir/`) | a directory: nothing to open or count |
| `unavailable` | local pass: containment refused, the read failed, or the root is unknown | no count |

`totals.uncounted` counts files whose `added` is not a number; the header
appends `(N files not counted)` whenever it is non-zero, so the total never
silently excludes a file. `null` is never folded in as `0`.

**Local: counted from disk during `status()`** (`measureUntrackedLocal`, then
`settleUntrackedCounts`), against the root. Every filesystem call is async
(`ASYNC_FS_OPS`): the pass never blocks the main process, only threadpool
threads, so it adds wall time to `status()` but no event-loop gap (the
synchronous work stays the porcelain parse and merge). In status order, which
is display order:

1. The first 500 untracked paths go through the untracked-diff containment (`resolveLocalNoIndexTarget`); the root's realpath and each parent's verdict are computed once per pass (`cache`), because per-file containment is what made the pass expensive. The rest are `over-cap`: reading every file of a large repository takes most of a second. 500 matches `MAX_CHANGES_ROWS`: the rows on screen are exactly the ones counted.
2. A symlink that passes containment counts 1 (git renders its target string) and is never opened.
3. A regular file over 1 MiB (`lstat` size) is `too-large`, unread. One larger than what is left of the 8 MiB per-pass budget is `over-cap`; a smaller later file may still fit. The size is reserved before the read, so concurrent workers cannot overrun the budget.
4. The read (`readRegularFileUpTo`) opens with `O_NONBLOCK | O_NOFOLLOW` (POSIX; 0 on Windows), then checks the handle is the file containment resolved (`openedFileIs`): a regular file with the `lstat`'s `dev`/`ino`, and on Linux a `/proc/self/fd/<n>` path equal to the resolved path — which catches a parent swapped for a symlink after containment, since the cache holds that parent's verdict for the whole pass. Without `/proc/self/fd` (macOS, Windows) the parent's realpath is re-read after `open` and must be unchanged; a swap undone between `open` and that re-read is the residual race there. It reads at most cap + 1 bytes; a file grown past the cap is `too-large`.
5. `countBufferLines` counts as git counts additions: one per `\n`, plus one for a last line without newline; a NUL in bytes 0–7999 (git's `buffer_is_binary` window: NUL at 7999 binary, at 8000 text, pinned against real git) means binary.
6. One `git check-attr -z --stdin diff` over the counted operands, at the root, paths on stdin (`runToExit`'s `input`) because Windows caps a command line at 32 767 characters. `unset` (`binary`, `-diff`) makes a file binary whatever its content, `set` makes it text despite a NUL — `--no-index` honours `*.dat binary`, so without this the list and the opened file disagree. When an attribute names a driver, one `git config -z --get-regexp '^diff\..*\.binary$'` says which drivers are binary; with none named the call is not made. A failed `check-attr` falls back to the sniff. A driver's `textconv` is not applied: the file is counted from raw bytes.

**Bounded, whatever the filesystem does.** At most
`UNTRACKED_COUNT_LIMITS.concurrency` (2) workers — 2 is where more workers stop
helping — and the slots are process-wide: `countSlotsInUse` counts workers of
every pass, a worker takes a slot per file (`acquireCountSlot`) and returns it
once that file's calls return. A worker with no free slot queues first come
first served, so passes queued together (two sessions idle at once, an idle
refresh over a Refresh click) interleave file by file. A call that never returns
— a dead NFS/SMB mount behind a symlink — holds its slot, so later passes wait
instead of starting new calls: at most two of libuv's four threads can be stuck,
never one more per refresh. The pass returns after `timeBudgetMs` (1 000 ms)
whatever is in flight or queued: unfinished files are `over-cap`, queued requests
are withdrawn, and a straggler that settles later writes nothing. A granted
worker checks for work again (`hasWork`) because another may have taken the last
file; the `open` flag and the deadline describe the same end, so either stops
new files.

Tests: `test/git-changes-runner-real-git.test.js` checks each status count
against the count `runner.diff(path, {untracked: true})` reports (LF, CRLF, no
final newline, empty, nested, binary, attribute-binary, attribute-text, leaf
symlink, both sides of the 8000-byte window, a subdirectory cwd) and pins the
per-file cap, count cap and byte budget — with `countLimits` carrying a long
time budget, because the time budget depends on machine load and the caps do
not. `test/git-changes-runner.test.js` pins the time budget, slot accounting
under a call that never returns, the grown-file check and both `openedFileIs`
identity checks.

**Remote: `count on open`.** A batched count cannot share status's round trip:
the list is known only once status returns, so it would take a far-side
pipeline that depends on the host's tools (`head -z`, `xargs -r` are GNU-only),
`wc -l` counts newlines not lines and has no binary sniff, and the far-side reads
would need their own containment — the reason the remote untracked diff goes
through `ls-files` and the header check. A second sequential round trip on every
refresh is the other option; neither is implemented.

**On open, any transport.** The runner counts the diff it just read
(`countNewFileDiffAdditions`) and returns `{added, deleted: 0}`, or `added: null`
with `binary` or `too-large` (truncated). The local editor counts the pair it
just read (`countAddedLines`). `applyUntrackedCounts` writes either onto the
untracked record with that path — a staged deletion and an untracked file can
share one (`git rm --cached`) — and re-derives the totals; a marker never
replaces a count already there. A `too-large` file stays uncounted unless the
local editor opens it (up to 2 MiB); a `collapsed` row cannot be opened. A
refresh recomputes everything. A subagent row's count is not written back
(`openChangesDiff` skips it when `file.subSessionId` is set), so it can never
land on a parent row with the same path.

- A count is written only onto the status result it was computed against: `applyUntrackedCounts` takes that result and returns unless `tab.data` is still the same object. `refreshChanges` replaces `tab.data` but keeps `tab.selectedFile`, so the diff response's own guard misses a refresh that landed mid-flight — and the row re-found by path may by then be a *tracked* file with git's authoritative numstat counts.
- A `--no-index` diff's headers are `--- /dev/null` and `+++ b/<path>`. `classifyDiffLine()` keys on the `---`/`+++`/`@@`/`+`/`-` prefixes only, so both are `changes-diff-file-header`; `test/dom-file-panel-changes.test.js` pins it, so a "classify by the `a/`…`b/` pair" refactor cannot render `--- /dev/null` as a deleted line.

### Remote transport stdout cap (`remote-attach.js` `defaultRunRemoteCommand`)

`defaultRunRemoteCommand(alias, command, {timeoutMs, maxStdoutBytes, rawStdout, spawnFn, input, resolveSshPath})`
counts stdout in UTF-8 bytes per chunk (`Buffer.byteLength`, for a Buffer or a
test's string). Crossing `maxStdoutBytes` (default `DEFAULT_MAX_STDOUT_BYTES`,
8 MB) SIGKILLs the child and resolves `{code: -1, stdout: '', stderr: 'stdout
exceeded <n> bytes', overflow: true}` — the usual `{code, stdout, stderr}`
shape, so `firstError()` surfaces it with no special case.

- `git-changes-runner.js` passes a cap on every call: `STATUS_MAX_STDOUT_BYTES` (2 MB) for each status command and the `ls-files` check, `DIFF_MAX_STDOUT_BYTES` (`MAX_DIFF_BYTES` + 64 KB) for a diff, so a diff just over the display cap still arrives whole and is truncated locally instead of killed by the transport.
- Other callers: the tmux client-list probes pass `MAX_CLIENT_LIST_BYTES` (128 KiB), Remote Touched passes its own caps (`remote-touched-files.js`), and the remaining probe/restore and `remote-stop.js` calls take the 8 MB default — their output is a few bytes.
- `overflow: true` lets Remote Touched report an oversized HEAD version as too large rather than as an unreachable host.
- `opts.spawnFn` is test-only injection (`test/remote-run-command-stdout-cap.test.js`, a fake `child_process`-shaped `EventEmitter`); production never passes it.

## Not a repository

A session's working directory need not be in a git work tree. The Changes
control is offered for every session, and the panel reports whichever of four
answers is true: the file list; `No changes` for a clean tree; `This directory
is not a git repository.` when there is no work tree; and git's own bounded
message when there **is** a repository and git refuses to open it.

**A control that vanishes explains nothing**: its absence looks like a bug and
offers no way to ask why, so the affordance is unconditional and every answer is
text in the panel. That puts the weight on telling the last two apart: "no
repository here" and "git will not open this repository" look the same from
git's exit status, and must not read alike — the second is a repository the
user has, usually with a one-line fix in git's message.

Repository detection never matches Git diagnostic text. Main-process local Git runs with `LC_ALL=C`, `LC_MESSAGES=C`, and `LANG=C`, with `LANGUAGE` removed. Remote Git keeps the host's locale, so its translated diagnostics cannot be used for detection. The worktree probe reads only `git rev-parse --is-inside-work-tree`'s exit code and the literal `true`/`false` tokens; local exit 128 additionally requires the bounded filesystem corroboration below.

| probe result | meaning | outcome |
|---|---|---|
| exit 0, stdout `true` | inside a work tree | `{ok: true, isRepo: true}` |
| exit 0, stdout `false` | no work tree here: a bare repository, or a cwd inside an ordinary repository's `.git/` | `{ok: true, isRepo: false}` |
| exit 0, anything else | git answered something this code does not understand | `{ok: false, error}` |
| exit 128, corroborated | see below | `{ok: true, isRepo: false}` |
| exit 128, not corroborated | a repository git refuses to open | `{ok: false, error}` |
| exit 128, cwd gone | the directory, not the repository, is what is missing | `{ok: false, error}` naming the directory |
| a spawn that never ran (`-1`) or a thrown exec | a local cwd that was deleted, is a file, or is a dangling symlink | `{ok: false, error}` naming the directory |
| any other non-zero | ssh's own `255`, a timeout | `{ok: false, error}` |

**128 is git's generic fatal code, not a "no repository" code**, hence the
corroboration. git exits 128 for a plain directory *and* for a repository it
will not open: dubious ownership, an unreadable `.git`, an unsupported
`core.repositoryformatversion`, a `.git` file whose gitdir is gone, a worktree
whose main repository was deleted — each one a repository the user has, exactly
where the plain "not a repository" line must never show.
`test/git-changes-runner-real-git.test.js` builds those fixtures, asserts each
exits 128, and pins that none yields `reason: 'not-a-repo'`.

The shared `gitEntryAtOrAbove(cwd, fsOps, pathOps, childEnv)` canonicalizes the
starting cwd to its physical absolute directory and requires directory metadata.
Changes keeps its cwd-specific missing/non-directory errors (`missingCwdError`,
which requires `fsOps.stat`); the walk needs synchronous `stat`, `lstat` and
`realpath`. Missing operations, failed path or metadata operations, unsupported
entry types and unusable device values are uncertainty (`null`).

- `.git` is checked with `lstat`: a regular gitfile or a symlink (even dangling) is presence (`true`); a directory counts only when `lstat(.git/HEAD)` succeeds (a HEAD symlink included). An empty directory without HEAD is ignored and cannot hide a higher qualifying entry. Only HEAD's `ENOENT` continues; `ENOTDIR`, permission errors and codeless errors are `null`. An absent `.git` (`ENOENT`/`ENOTDIR`) ascends after the directory check. This is conservative corroboration, not validation: HEAD-only directories count; bare repositories and pre-discovery global-config diagnosis are outside it.
- One child environment snapshot serves the local probe and the corroboration, injected transports included. `GIT_CEILING_DIRECTORIES` uses the platform list separator; relative or unresolvable entries before the empty-field marker are ignored, absolute ones realpathed; after the marker entries are literal (trailing separators removed, dot components kept). The nearest strict ancestor bounds the ascent; a cwd-equal or sibling-prefix entry does not. Windows comparisons ignore case, treat `\` and `/` alike and respect drive/UNC roots; local Git matches more strictly, so an oddly cased or backslashed ceiling can stop the walk where Git does not. The ceiling's own `.git` and excluded parents are never consulted.
- `GIT_DISCOVERY_ACROSS_FILESYSTEM` takes Git booleans: unset/empty/false/no/off/zero stop before a parent on another device; true/yes/on or a non-zero signed or scaled Git integer allow ascent; anything else is `null`. Required `stat.dev` values must be usable. The current entry is checked before ascent; ceilings apply before an excluded parent is touched. Definite absence at a ceiling, device boundary or root is `false`; only exact `false` corroborates exit 128.
- The walk is shared by Changes and Touched and spawns no extra Git process.

**Local and remote diverge here, deliberately.** The probe uses the same
`invoke()` and quoting on both, but the corroboration is a local filesystem walk
with no remote equivalent that neither re-reads git's translated message nor
adds round trips. A remote 128 is never corroborated and always reports: a
remote directory that is genuinely not a repository shows git's bounded message
instead of the plain line — the safe side, since that message is always true.

**Who asks.** `status()` is the only production caller: it returns
`{ok: false, reason: 'not-a-repo'}` only when a command failed **and**
`isWorkTree()` then establishes there is no work tree; every other failure
carries its bounded message and no reason. The renderer turns that one reason
into the plain line and everything else into git's words. `tab.notARepo` carries
it to both surfaces: the list shows a neutral note rather than an error, and the
notice above an open editor states it in the same neutral colour — a directory
with no repository did not fail at anything. `isWorkTree()` stays on the
interface for the tests that pin the table.

**The probe is a diagnosis, not a precondition.** A session in a repository
pays three commands per refresh, pinned by `calls.length === 3`; the fourth runs
only on a status that already failed, and not for a `-uall` cap overrun — a
volume problem with its own fallback, in the large repositories where an extra
spawn costs most. A repository that disappears or appears under a tab shows on
the next refresh; nothing polls or memoises, since the answer arrives with the
status the tab fetches anyway.

## Bounded error messages

`firstError()` passes every unexpected git failure through
`boundErrorMessage()`: at most `MAX_ERROR_LINES` (5) lines and `MAX_ERROR_CHARS`
(500) characters, with a trailing `…` when anything was dropped. git prints its
150-line `diff --no-index` usage page on a plain exit-129 misuse; unbounded,
that page is what the panel would show. The first lines rather than a flat cut,
because git's diagnosis is on the first line and the noise below it.
Permission, repository and transport failures keep bounded messages (local in
C/English, remote in the host locale); a failure the probe cannot corroborate
keeps its error rather than claiming a repository is absent.

## cwd resolution (`git-changes-target.js`)

`resolveGitChangesTarget(sessionId, deps, opts)`, in order:

0. **`isValidChangesSessionId(sessionId)`**, before any dependency runs (`getCachedFolder` included). Accepts a CLI-issued id (`/^[A-Za-z0-9._-]+$/`, not `.`/`..` — the shape of `isValidSessionId` in `delete-session-target.js`, because a local id reaches `path.join(projectsDir, folder, sessionId + '.jsonl')`) or a remote placeholder `pid:<positive integer>` (`remote-index.js` `buildPlaceholderSession`: a live descriptor with no session id yet). Anything with `/`, `\` or a `..` segment is refused. `sub:<parent>:<agent>` is refused unless the caller passes `{allowSubagent: true}`, and only `git-changes-status` and `git-changes-diff` do; `git-changes-file`, `git-changes-save` and `git-changes-watch` keep refusing it (`test/git-changes-file.test.js` pins that wiring), as do the panel shell, terminal path links and the session lookups of `read-file-for-panel`/`save-file-for-panel`. With the opt-in, both parts must match `[A-Za-z0-9._-]+` and not be `.`/`..`.
1. **Remote folder** → the host's live descriptor (`getRemoteSessions(alias)`), matched by `sessionId`. No attach needed — #251's criterion is "works without attaching".
2. A live session whose kind is not `local-pty`, or one that was remote, is refused as remote.
3. **Local, live in this app** → its recorded `.cwd` (may be a worktree), skipping the disk scan.
4. **Local, not live** → `resolveSessionRealCwd()`, the disk scan `open-terminal` uses for a resume of a harness that groups by project (`main.js`; `.ai/contexts/cli-harnesses.md`, "Launching through the harness"), so Changes and `claude --resume` never disagree about a session's real cwd. Refused if the path no longer exists.

The module is dependency-injected so this order is tested without Electron
(`test/git-changes-target.test.js`), like `delete-session-target.js` and
`run-schedule-now-target.js`. Step 0 must be reachable before the disk scan: the
test asserts `resolveSessionRealCwd` is never called for `"../../x"`.

`filePath` on `git-changes-diff` is a git pathspec relative to the cwd, not an
absolute path, so `ipc-path-validator.js`'s helpers (absolute path under a known
root) do not fit; `isSafeGitPath` validates it ("Quoting rule").

### Subagent worktrees

**A `sub:<parent>:<agent>` target** (issue #303) is read from the sidecar
`<folder>/<parent>/subagents/agent-<agent>.meta.json` (`readSubagentMeta`,
injected by `main.js`), not the transcript: the sidecar exists when transcript
saving is off, and a worktree-isolated agent records `worktreePath` there while
an agent sharing the parent's directory records none.

- The folder comes from the `sub:` id's cache row; a remote folder is refused.
- No `worktreePath` → the parent's own target, so a subagent sharing the parent's directory costs one sidecar read and shows the parent's rows.
- A recorded path must be absolute, free of control characters and `..` segments, and exist; a vanished path is `{ok: false, reason: 'worktree-removed'}`, never a fallback to the parent's directory. An extended-length drive path (`\\?\C:\...`) is normalised to the drive path; any other path starting with two separators (UNC) is refused. The runner's `isSafeCwd` and the other guards apply unchanged. The result carries `subagent: true`.
- A missing or unparsable sidecar is `{ok: false, reason: 'no-worktree-recorded'}`: nothing says where the agent works, so the parent's rows are never presented as its own.

**Subagent groups in the parent's panel.** `git-changes-status` of a local
session also returns `subagents: [{sessionId, agentId, label, branch, files,
totals}]` and `subagentsOmitted`.

- `listSubagentWorktrees` (async, resolves `{worktrees, notScanned}`) reads sidecars with `readSubagentMetaAsync`, 8 at a time. Answers are cached with a lifetime so a recreated worktree or a late sidecar is seen: a named worktree 5 min, none recorded or removed 30 s, unreadable 10 s, the parent's `git rev-parse --git-common-dir` 30 s; the cache is cleared past 4000 entries.
- A worktree is kept when it exists, differs from the parent's cwd (`path.relative`, so case-insensitive on Windows) and is a linked worktree of the parent's repository: its `.git` is a file (read on every pass, no git spawn) whose `gitdir:` lies under `<parent common dir>/worktrees/` — so git never runs in a repository the user did not already trust.
- Candidates go newest first (parsed `modified`, missing last); at most 24 are scanned, accepted or not; the rest are `notScanned`.
- `collectSubagentChanges` runs `status()` 3 at a time and keeps groups with files; the cap of 8 applies to those, so clean worktrees take no slot. The rest plus `notScanned` are `subagentsOmitted` (`+N more subagent worktrees not shown`). Same refresh as the parent's status, no watcher of its own.
- `git-changes-status` and `git-changes-diff` run `checkSubagentRepo` on a `sub:` target (same repository test, `reason: 'other-repo'`).
- Every git run in a subagent worktree is a hardened runner (`hardened: true`): `-c core.fsmonitor=false` on every command, because the worktree's own `config.worktree` could name an fsmonitor program.
- The renderer lists each group under a `label · branch` header, at most `MAX_SUBAGENT_GROUP_ROWS` (100) rows. A row carries `subSessionId`: its click goes straight to `git-changes-diff` with the `sub:` id (read-only fallback, never the editable pair), and selection is matched on `(subSessionId, path)`, since a path can repeat across the parent and a worktree.

## Editing a changed file (`git-changes-file.js`)

A changed file of a **local** session is edited in place, with the diff
recomputed as the user types. `git-changes-file` (the content pair) and
`git-changes-save` (the write) both take the repo-relative path the rows carry.
The renderer never learns where the repository is: the cwd is re-resolved
through `resolveGitChangesTarget` on **every** call, and the absolute path is
built, used and discarded main-side (the pair's `path` serves only the local
file actions).

`git-changes-file` returns `{ok, original, current, path, version, binary,
truncated}`. `original` is the side `git diff` compares against, so the panel's
diff and `git diff` cannot disagree: the index (`:<path>`) for the unstaged
view, `HEAD:<path>` for the staged one. A path absent from that tree exits
**128** — the new-file case, and the only one that yields `original: ''`. Every
other exit is `reason: 'git'`: a timeout, a killed child, a missing binary or an
unreadable object is not "this file is new", and an all-additions diff would
break the contract that what the panel marks changed is what git reports.

### `git cat-file blob`, not `git show`

Both print the blob for a well-formed `<rev>:<path>`; they differ on everything
else, and the difference is the guard:

| Operand | `git show` | `git cat-file blob` |
|---|---|---|
| `:/<text>` | exit 0, prints a **commit** (commit-message search) | exit 128 |
| `HEAD:` or a directory path | exit 0, prints a **tree listing** | exit 128 |
| `HEAD` | exit 0, prints a commit with its diff | exit 128 |
| a path not in that tree | exit 128 | exit 128 |

Pinned in `test/git-changes-file-real-git.test.js`. `git show` handed a
non-blob prints *something else* with exit 0, which would land in the editor as
"the original side"; `cat-file blob` makes a non-blob an error, so a guard bug
downstream degrades into a refusal instead of wrong content.

### `<rev>:<path>` is not a pathspec, and does not reuse the pathspec guard

`--literal-pathspecs` does not reach a revision operand, `--` cannot separate
it, and `isSafeGitPath`'s leading-`:` rule targets pathspec magic, a different
syntax from revision magic. So the operand carries its own pair of guards:

- `isSafeRepoRelativePath` — non-empty, ≤ 4096 characters, no control characters, not absolute (`/`, `\`, `X:`), no leading `-` or `:`, no `..` or `.git` **segment** (split on `/` and `\`; `.git` compared case-insensitively). `a..b.txt` and `dotgit.md` are ordinary names; `a/../b` and `.git/config` are not paths this panel touches. `git-changes-save` uses this one, since its operand is only a filesystem path.
  - It reads the string the renderer sent, so it is a pre-filter, **not** the guarantee: `gitlink/config`, with `gitlink` a symlink to `.git`, has no `.git` segment. The guarantee is `resolveTargetInsideRepo`, which applies the segment rule to the **resolved** path and refuses anything inside the directories `git rev-parse --absolute-git-dir --git-common-dir` reports (`reason: 'git-dir'`) — which covers a linked worktree, whose git directory is outside its root. `.git/config` carries `core.pager`, `core.fsmonitor` and `[alias]`: writing it is command execution at the next git command.
- `isSafeRevPathOperand` — the above plus no `^[0-9]+:` prefix, which would turn `:<path>` into the conflict-stage syntax `:<n>:<path>`. A file named `1:f.txt` is not editable — an accepted, narrow loss.

Rejecting a leading `/` closes `:/<text>`, reachable only through an operand
that starts with a slash after the colon.

### Containment, and which path the write runs on

A write is refused inside the resolved git directories (`reason: 'git-dir'`,
see the path guards below): `.git/config` carries `core.pager`,
`core.fsmonitor` and `[alias]`, so writing it is command execution at the next
git command, and a symlink such as `gitlink/config` → `.git` passes the
string pre-filter.

The boundary is the repository root (`git rev-parse --show-toplevel`), not the
cwd: row paths come from `git status`, relative to the root, and a session in a
subdirectory must still open its repository's files. git computes the root from
the already-resolved cwd; it is never a renderer string.

`resolveTargetInsideRepo` returns the single resolved path every later read and write uses:

- It `lstat`s `path.join(root, relPath)` first and refuses a **symbolic link** (`reason: 'symlink'`): in a working tree a link's content is its target string, so the pair would compare link text with the target's content, and a save would land on a file the row does not name.
- It resolves root and path **on disk** (`resolveOnDisk`) and runs **every remaining check on the resolved path**: containment in the root (catches a symlinked *directory* component), the `.git` segment rule, the git-directory check, `isSensitivePath`, regular file. A guard that tests the literal string is defeated by a symlinked directory; resolve first, check the resolved path, use the value the guard returns. The read and the write run on that value — the TOCTOU rule `ipc-path-validator.js` documents for `resolveAllowedMemoryPath`: two independent resolutions of the same string are two chances for a symlink swap; one reused cannot diverge. A symlink in the repository pointing outside is refused by that check, for read and write.
- A **hard link** is the escape realpath cannot see: a second name for the same inode whose real path *is* the in-repo name. Any target with `stat.nlink !== 1` is refused (`reason: 'hardlink'`), on read as well as write, so the panel says so when the file opens. Cheap: tracked files with a link count above one are practically absent (none in 38 561 files across 12 repositories), and package managers' hard links live in ignored `node_modules`. The rule is on the link, not where the other name is: a link between two in-repo files is refused too, since "which name did the user mean" has no defensible answer.

`save-file-for-panel`, the neighbouring write handler, takes an absolute path
the Touched editor opened and checks `.git` segments (literal and resolved),
symbolic links, `isSensitivePath` and UTF-8 validity (`main.js`). Its git save
(`opts.git`) goes through `writeTouchedChangesFile`, which reuses
`resolveTargetInsideRepo`; its plain save has no repository containment. A
handler whose whole input is a *relative* path from the renderer cannot take
that plain shape.

### Saving over a file that moved

The panel sits beside a session writing the same files, so "changed since it
was read" is the normal case. Two layers:

1. **A version token.** `git-changes-file` returns `version` — SHA-1 of the bytes read plus their length — as opaque data. `git-changes-save` requires it, re-reads the file, and refuses with `reason: 'stale'` when it no longer matches; the write never happens. A save without a token is refused (`reason: 'invalid-version'`), so a caller that forgets it cannot clobber anything. A successful save returns the token of the bytes it wrote. A hash rather than an mtime, so two writes in one clock tick differ.
2. **A watcher.** `git-changes-watch` resolves the same `resolveTargetInsideRepo` guard and hands the resolved path to `git-changes-watch.js`, which `fs.watch`es it and sends `git-changes-file-changed(sessionId, relPath)` — never an absolute path. The renderer re-reads, so the user is told (or a clean buffer refreshed) as it happens, not at the next idle edge. Keyed by session + repo-relative path; dropped when the file closes, the tab closes or another file opens. The registry is a module, not a closure in `main.js`, because `main.js` cannot be required from a test and the change-detecting half is the one worth pinning. **A `rename` event re-arms the watch** — the entry closes its watcher and re-arms on the same path *before* reporting the change (`disarm`, `arm`, then `send` in `git-changes-watch.js`): `fs.watch` follows the inode, and an atomic replacement (`git checkout`, `git stash pop`, `sed -i`, an editor saving by rename) delivers one event then silence. Because of the token, a missed event costs a missing warning, never a lost file.

### Caps, line endings and encoding

Same limits as the other panel reads (`PANEL_FILE_MAX_BYTES`, 2 MB; a NUL byte
anywhere is binary), on both sides of the pair, with the refusal naming which
(`reason: 'binary'` / `'too-large'`) so the panel can explain itself and fall
back to the read-only diff. Neither side is truncated: a truncated buffer in an
editor that can save is a data-loss device.

- **Line endings.** CodeMirror normalises `\r\n` *and a lone `\r`* to `\n` and joins with `\n`, so any non-LF file would come back rewritten. The read returns LF-only text (`toLf` folds both, or the buffer never equals what was read and stays dirty forever); the write re-applies the file's own ending, measured from the bytes the token was computed from. A file that **mixes** endings is refused (`reason: 'mixed-eol'`): no single-separator document can keep per-line endings, and rewriting the minority is the manufactured diff this rule prevents. Uniform CRLF, LF, lone CR and no ending at all round-trip byte-identically.
- **Encoding.** The binary gate is NUL, which Latin-1 lacks: decoded as UTF-8 it becomes U+FFFD and would be written back irreversibly. Both sides decode strictly (`TextDecoder`, `fatal: true`); invalid UTF-8 is refused (`reason: 'encoding'`), never repaired. The write refuses an **unpaired surrogate** with the same reason (`hasLoneSurrogate`), because `Buffer.from(…, 'utf8')` would silently write U+FFFD. The decoder takes `ignoreBOM: true` (its default consumes a leading U+FEFF): the BOM is stripped from the editor, so it cannot be typed over or counted as a diff, and re-applied on write when the disk bytes carried one.

### Remote sessions are refused

`git-changes-file`, `git-changes-save` and `git-changes-watch` refuse a remote
target (`requireLocalTarget`, `reason: 'remote'`). There is no file-write path to a remote host
anywhere in this app, and the working-tree side is read with `fs.readFileSync`
from a path that means something only on this machine. The renderer never calls
them for a remote session either — it keeps the read-only diff — so the refusal
is the second line, not the only one.

## Refresh triggers (no polling)

`refreshChanges(sessionId)` runs from four places only: opening the tab, the
Refresh button, the end of a successful save, and an `onSessionIdle()`
subscriber registered in `initFilePanel()` (skipped for a tab with a
`returnList`, the Touched editor).

- `onSessionIdle(cb)` (`public/session-activity.js`) is a plain callback registry returning an unsubscribe — not a DOM class writer, so outside the rule that only `session-activity-dom.js` writes the activity classes (`.ai/contexts/session-state.md`).
- `setActivity()` fires it only on a genuine busy→idle **edge**, `wasBusy && !active`, with `wasBusy = before.busy` from the local PTY state snapshot taken before this call — never on every falsy `active`. Why: a remote row's decay and attach-handoff paths call `setActivity(id, false, via, {armReady: false})` (`.ai/contexts/session-cache.md`, "Remote hosts — busy spinner") so idle does not arm response-ready, which also means the response-ready dedup (`response-ready-holds-idle`, an idle call dropped while the session is response-ready and not busy) never engages for them; two such calls in a row would otherwise each refresh the panel. The edge check covers both cases.
- A session with no Changes tab is a missed `filePanelState` lookup; another tab type is skipped (`currentTab.type === 'changes'`).
- `test/dom-file-panel-changes.test.js` proves zero `gitChangesStatus` calls while busy, one refresh per edge (the `armReady: false` path included), none for another session's idle.
- `file-panel.js` names `onSessionIdle` although `session-activity.js` loads after it in `index.html`: the reference is inside `initFilePanel()`, which runs only when `app.js` (last script) calls it. Same reasoning as `session-activity-dom.js`'s cross-file references.

## Renderer: two ways to show a file

Changes mode is a tab type (`'changes'`) beside `'touched'` and the MCP
`'diff'` type on the per-session `filePanelState`; opening one replaces the
other. Nothing routes through `ViewerPanel` — why not ViewerPanel for the diff:
it owns one file and one path, while a Changes tab owns a list, a selection and
a session.

- A **local** file is a live editor over the `git-changes-file` pair: `createMergeViewer` (side by side, original read-only left, working tree editable right), `createUnifiedMergeViewer` (inline) or `createEditableViewer` (plain), cycled by one button ("The list and the editor"). CodeMirror recomputes the diff on every keystroke, so "live update" comes with the merge view.
- A **remote** session, a subagent row and any file main refuses to open for editing (binary, over the cap, outside the repository, …) fall back to the unified diff from `git-changes-diff`: one `<div class="changes-diff-line">` per line, classed by prefix (`classifyDiffLine()`), set via `textContent` because diff content is arbitrary user code. The bundled CodeMirror has no diff language mode, which is why the fallback is deliberately plain. The notice line says which mode it is in and reports the refusal's `reason` (`describeFallback`).

### The list and the editor

The list is never hidden. A selected file opens *below* it — summary, list, a
drag handle, the editor — and its row carries `.selected`. Reviewing files is
click, read, click; there is no navigation step to undo, so the editor's first
button is **Close** (close the file, keep the list).

- The editor's mode is cycled by one button and persisted under `localStorage.changesDiffMode`; the default is **inline** ("A dirty buffer…").
- The split uses `createSplitter` (`public/splitter.js`, shared with the panel shell) and the same height model: `changesListDesiredHeight` is what the drag asked for, `clampChangesListHeight` narrows it only for display, and only the desired value is persisted (`localStorage.changesListHeight`), so a transient shrink — a short panel, the shell open — never ratchets the stored height down. Floors: `MIN_CHANGES_LIST_HEIGHT` (96px, about four rows) and `MIN_CHANGES_EDITOR_HEIGHT` (120px, the shell region's floor). Below that the list scrolls; nothing overlaps or is clipped out of reach.
- Touched shares this splitter and sizing code; its ratio is `localStorage.touchedListRatio`, while Changes keeps its desired pixel height. The `ResizeObserver` watches both list containers and the panel content, so opening the shell or dragging its splitter re-applies the split and keeps the editor's 120px.
- One **Back to list** button (#444), for a Changes file only; a Touched editor has none, and its Close and Escape return to the list. Escape inside either viewer goes through `returnToPanelList`; it bubbles after editor handlers and ignores prevented or composing events, search panels, autocomplete tooltips and non-editor inputs. For Changes it closes the diff through the dirty-buffer guard and the unwatch/editor cleanup, with no git request.
- The list DOM is reused while its data, loading/error state, count revision and view are unchanged; an explicit refresh rebuilds it. Selection and scroll are captured before the diff opens, so a hidden or resized list reporting zero cannot overwrite the return position. Per-tab DOM snapshots (`tab.listView`) survive session switches.
- Switching rows is an exit like Back, the tab toggle and the panel's X: it asks `confirmDiscardChangesEdits` when dirty and does nothing on no. Clicking the open row asks nothing. A refresh rebuilds the list while the editor keeps its instance and DOM node (the editor-host `MutationObserver` test).

### List or tree

Two views, switched by `#changes-list-view-btn` and persisted under
`localStorage.changesListView` (`CHANGES_LIST_VIEW_KEY`), the same shape as the
mode toggle: the icon shows the current view, `data-view` carries it, the
tooltip names the other. `list` is the default, because it is what earlier
releases rendered (upstream later defaulted to tree); a stored `tree` is
honoured, anything else is `list`. Ported from upstream `c380d187` (doctly/switchboard#98,
Vincenzo Favara); the fork has no Git tab, so the builder lives in
`public/file-panel.js` instead of upstream's `project-git-view.js`.

- `appendChangesRows(sessionId, tab, files, subSessionId)` is the single path for the session's rows and each subagent group's, so both render alike in either view. In `tree`, `buildChangesTree` splits paths on `/` (git's separator on every platform), `sortChangesTreeLevel` puts folders first, sorts with a numeric case-insensitive `localeCompare` and compacts a folder whose only child is a folder into one `a/b` row, and `changesTreeRows` flattens, skipping collapsed children.
- A leaf is one status record, not one path: after `git rm --cached f` git reports two records at one path, and the tree keeps both, in git's order, each with its own click target (the leaf key carries the record index).
- A tree file row shows its own name, carries `.tree` and `--depth`, keeps `data-path` as the full repo path (selection, click, count writeback and `[data-path=…]` selectors unchanged), and takes the full path (with the rename arrow) as `title`. The row cap applies before the tree is built.
- A folder row is a `<button class="changes-folder-row">` with `data-folder` (repo path, compact name included), `data-subagent` for a group, `aria-expanded`, a chevron, the name and a file count. Collapsed state is per tab in `tab.collapsedFolders`, keyed by `changesFolderKey(subSessionId, folderPath)` (joined by `\0`, which no git path contains), so the parent's `src` and a group's `src` fold independently; a fold survives a refresh but not a reopened tab.
- Keys are real folder paths, never the compacted name: a compacted row stands for its whole chain (`changesFolderChain`: `src` and `src/nested` for `src/nested`) and is collapsed when any of them is in the set, so a fold on `src` holds when a refresh compacts it with `nested`, and the reverse. Folding adds the deepest folder; unfolding removes the whole chain, so no stale fold reappears when the chain splits.
- A folder click bumps `tab.listRevision` and goes through `renderPanel` (like the count writeback): list rebuilt, editor reused, focus put back on the new folder row. `updateChangesListSelection` highlights a collapsed folder containing the selected file, on the `(subSessionId, path)` identity, so the open file is never invisible.
- `changesListView` is in the list's reuse signature: switching views rebuilds without a status request, and a snapshot taken in the other view is rebuilt rather than restored. `test/dom-file-panel-changes.test.js` ("List/tree toggle") pins default, toggle, persistence, compaction, sort, fold, focus, highlight, refresh and per-group keys.

### Look and feel

The panel uses only the app's tokens: every colour in its CSS is a `:root`
token, redefined under `:root[data-theme="light"]`, so it follows
Dark/Light/System with no rule of its own (`.ai/contexts/theme.md`). Values
below are the dark theme's.

- **Buttons.** Every action in the list toolbar, editor toolbar, MCP diff toolbar and `ViewerPanel`'s toolbar is `.icon-btn`: the sidebar filter row's 26px outlined square with a 14px icon, named by `title` (and `aria-label` here, with no visible word), `.active` when on. `.icon-btn` sits in the filter row's selector lists in `public/style.css` (`#star-toggle, …, .icon-btn`) so the two cannot drift; the session tool bar's toggles use it too. `.fp-save-btn`, `.fp-close-btn` and `.fp-delete-btn` remain as hover-colour modifiers, and `handleDiffSave` finds the MCP diff's Save by `.fp-save-btn`. `flashButtonText` recognises `.icon-btn` and flashes its colour instead of replacing its content. Icons: `FP_ICONS`.
- **The mode button** shows the mode the editor is in, not the next one; its tooltip names both (`CHANGES_DIFF_MODE_LABELS`), `data-mode` carries the current one. The MCP diff tab's toggle follows the same rule (`setModeButton`).
- **Save** is `disabled` and dimmed while the buffer is clean, read-only or a write is in flight, and carries `.active` once there is something to save (`updateChangesSaveButton`).
- **Surfaces.** The editor sits on `--surface-sunken` under toolbars on `--surface-chrome`, overriding the CodeMirror theme's background, gutter and active-line gutter for every host: `.viewer-panel-editor` (Memory), `#file-panel-body` (MCP diff), `#changes-diff-host`. The host id, or `.viewer-panel-editor .cm-editor`, outranks the theme's single generated class. A `--hairline` rule separates gutter and text.
- **The list** is one card with a header, built like the sidebar's `.project-group` (`--neutral-alpha-003` on `--hairline`, 10px radius): `#changes-summary` is the header in the `.stat-card-label` style (11px, uppercase, `--text-muted`), `#changes-list` the body. Rows follow `.session-row`: 8px radius, `--hairline` on hover, `--accent-primary-alpha-014` when selected. The scrollbar is the sidebar's.
- **A row's state** is a badge: the porcelain letter on `--control-surface` inside `--control-border`, coloured by state, its name as tooltip (`CHANGES_STATE_NAMES`). The letter stays because colour alone does not tell `M` from `R`. Every unmerged entry is `U` whatever its shape (`AA`, `DU`, `UD`, `UU`, …): `parseStatusPorcelainV2` sets it, because the first letter would otherwise read as Added or Deleted for a file in conflict.
- **Counts** are secondary metadata: 10px monospace, tabular figures, the cell in `--text-muted`; `+added`/`−deleted` keep green and red (`.changes-added`, `.changes-deleted`); a count marker (`.changes-count-note`, user doc "Counts for new files") stays `--text-muted`.
- **Diff decorations** are a tint and a gutter mark. A changed line is tinted at 0.06 of `--ok`/`--danger` (`--success-alpha-006`, `--danger-alpha-006`), changed words at 0.3 (`--success-alpha-03`) and 0.35 (`--danger-alpha-035`), the gutter mark solid; the inline view's changed-line mark is `--accent`, and a deleted chunk carries a 2px inset red mark. The word tint is what marks a word, since the rule's `background` replaces the merge view's underline: over the 0.06 line on `--surface-sunken` it stands out at 1.90:1 (added) and 1.61:1 (deleted), while 0.12 would give 1.25:1 and 1.14:1, which does not read. The read-only renderer's lines take the same tint and mark. The merge view's class is `.cm-mergeView`, which the height and scroll rule must name.

### File links

A file clicked in the terminal (`openFileInPanel`: a path link, OSC 8
`file://`, the context menu) opens in the Touched editor, never on a Changes row
(`.ai/contexts/touched-files.md`, "One route into Touched"). There a changed file
is diffed against HEAD, found from the file's own directory; Changes compares an
unstaged file with the index (`repointSelectedFile`), so for a partially staged
file the two diffs differ. Where Changes falls back to a read-only `git diff`,
Touched shows the refusal or plain content.

### The render path is not a teardown

The tab re-renders on every busy→idle edge ("Refresh triggers"); a render that
rebuilt its own DOM would destroy the editor under the cursor and drop unsaved
edits once per turn. Two rules:

- The diff view's chrome — title, Back, mode, Save, notice line, editor host — is **built once** in `initFilePanel()`. A render updates text and visibility; it never clears `#changes-diff-view`.
- The editor lives on the tab (`tab.editorView`, keyed by `tab.editorKey` = path + staged, and `tab.editorMode`) and is **reused** while those match. It is destroyed on Back, on closing the tab, on a mode change and when a clean buffer is reloaded — nowhere else. `destroyCurrentTab()` has a `'changes'` branch for the reason the `'diff'` branch exists.

Tests go red if a render clears the host (a `MutationObserver` records zero
child mutations across an idle refresh) or rebuilds the instance.

### A dirty buffer is never overwritten, and never lied to

A refresh — idle edge, Refresh button or watcher — always re-reads the file
(`syncOpenChangesFile`); what it does depends on the buffer:

- **Clean**: the selection is first re-pointed at its row in the new status (`repointSelectedFile`), so a file the session just staged is compared against `HEAD` from then on, not against an index that now equals the working tree. The pair is replaced, and the editor rebuilt, only when the content differs.
- **Dirty: nothing in the buffer is touched.** The notice says the file changed on disk *only when the version token says so* — a warning that fires on every refresh is one the user learns to ignore.
- A file that stops being readable and a status refresh that fails are both reported in the notice line while a file is open; the list's error branch is not reachable from the diff view.

Saving:

- Save follows the buffer, not the render: the three editor factories take an `onChange` and install a CodeMirror `updateListener`, so typing, paste, undo and programmatic edits all reach `updateChangesSaveButton`, which a DOM `input` listener would miss. The keyboard path ignores `disabled`, so `handleChangesSave` keeps the guards itself.
- The default mode is **inline**: at the panel's 450px default a side-by-side view gives each side about 225px, clipping code mid-token. The MCP diff tab keeps `side-by-side` under its own key (`filePanelDiffMode`), because it is not confined to this panel.
- `gitChangesSave(sessionId, path, content, version)` runs from Save or the bundle's `cm-save` event (`Cmd/Ctrl+S`), then refreshes the status so counts follow. The original side stays the index (or `HEAD`): the write touched only the working tree.
- That refresh drops an untracked row's click-derived counts, so the save re-applies them from the bytes it wrote, against the status current at that moment — otherwise the user's own save makes a number they obtained disappear while git still reports the file changed.
- One save in flight (`tab.saving`, which also disables the button), so a double press cannot put two writes in the air with the filesystem choosing the order. A `reason: 'stale'` refusal keeps the buffer and turns the notice into "reload before saving"; **Reload** re-reads, after a confirm when there are unsaved edits, and re-arms the watch, because "replaced on disk" is both the usual reason to press it and how a watch goes deaf. A save whose IPC rejects outright is caught and reported like any failure, instead of escaping and leaving Save disabled until the next render.
- The buffer is read from `view.b.state.doc` for side by side and `view.state.doc` for inline and plain — the same asymmetry as the MCP diff tab.

Exits and the stash:

- Back, closing the tab and the panel's X (`handleClose`) each ask before discarding unsaved edits (`appConfirm`, as `ViewerPanel` does). Each exit is guarded on its own; they do not funnel into one, so a new exit needs its own guard. `confirmDiscardChangesEdits` only asks; the exit decides what happens to the buffer. The exit that tears down through `destroyCurrentTab` (the tab toggle) passes `{stash: false}`, so a confirmed discard cannot come back from the stash on the next open; the other two tear down inline and never stash.
- Nothing else clears the stash, deliberately. A stash exists only while a non-Changes tab shows — created when a Changes tab is replaced, consumed when one opens — so an exit reached from the Changes tab always sees none, and an exit from another tab has asked nothing and has no instruction to act on. Clearing there turns "your edits are kept" into silent loss. Both failures — keeping work against an explicit discard, discarding work nobody was asked about — come from deciding the stash's lifetime anywhere but at the user's answer.
- A tab replaced by an MCP-driven open (`openDiffTab`) or a Touched open (`openTouchedPath`) does not ask — the session is acting, and the diff it opens is waiting for an answer. It **stashes** the buffer (`stashChangesEdits` → `state.changesStash`: file, edited content, base pair, version token), and reopening Changes restores it with a notice naming that cause (`restoreChangesEdits`); the notice never claims a takeover for a buffer kept another way. Per session, dirty buffers only (never remote or read-only), consumed on restore. The token travels with it, so a restored buffer gone stale is still refused at save rather than overwriting what arrived — the version token's failure pointed the other way: the session's activity destroying the user's work.
- One host holds one editor: another session's tab keeps its instance detached, and `mountChangesEditor` removes any foreign child before attaching. Without it, switching between two sessions with files open stacks both editors, and typing into the visible-but-not-current one saves the other buffer.
- Inline mode passes `mergeControls: false`: the default `unifiedMergeView` renders Accept/**Reject** per chunk, and Reject restores the original side — reverting a working-tree change, which this panel does not do.
- An untracked file's added count comes from the pair (`countAddedLines`: its original side is empty), not a second git call; the read-only fallback takes it from the diff (`countNewFileDiffAdditions`).

## What's untested for remote

The real ssh child (`defaultRunRemoteCommand` calling `spawn('ssh', …)`) is
exercised only by construction in `git-changes-runner.test.js` (`kind: 'remote'`
without `exec`: asserts `runner.kind`/`runner.alias`, no network), by the rule
against ssh-ing to a real host from tests. Its own logic — byte counting, the
overflow kill, the resolved shape — is unit-tested through `opts.spawnFn`
(`test/remote-run-command-stdout-cap.test.js`). Everything downstream — command
shape, quoting, parsing, the IPC handlers, cwd resolution — is tested with
injected fakes.

## Local exec and inherited git environment

The session's cwd is authoritative: an inherited repository-location variable
must not redirect git. `localGitEnv(baseEnv = process.env)` returns a fresh
environment that keeps unrelated values, removes `GIT_DIR`, `GIT_WORK_TREE`,
`GIT_INDEX_FILE`, `GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_PREFIX` and
`GIT_NAMESPACE`, forces `LC_ALL=C`, `LC_MESSAGES=C`, `LANG=C` and deletes
`LANGUAGE`. Neither the given object nor the process environment is mutated.
Discovery limits are kept and shared with the corroboration walk.

- Launch sites: `defaultLocalExec`, `defaultRunGit`, `gitCommonDirOf`, the worktree IPC adapter (`worktreeGit`, shared by `delete-worktree` and `worktree-status`), and `project-root.gitEnv`, which first strips **all** `GIT_*` (discovery limits included) and then normalises the filtered environment without ambient merging.
- UTF-8 decoding, `-z` output, path guards and quoting are unchanged. Byte equality under French and C locales was measured on Linux Git 2.53.0 for valid UTF-8 paths and content only; other platforms, non-UTF-8 filenames, filters, textconv and external diff tools were not measured.
- Remote Git keeps its host locale: `buildRemoteGitCommand` adds no prefix. Remote Touched still matches English HEAD-missing text, a remaining locale limit.
- The sandbox bootstrap's Git calls discard diagnostics and stay outside this policy, as do tooling, test fixtures and user or session commands.
- Worktree removal reads lock state and reason from `git worktree list --porcelain`, falling back to the `locked` file (`rev-parse --git-path locked`); a locked worktree's double force (`-f -f`) needs explicit lock confirmation in the preview, with no automatic retry (`worktree-delete.js`).

## A capped read waits for git to exit

Both local runners (`defaultRunGit` in `git-changes-file.js`,
`defaultLocalExec` in `git-changes-runner.js`) use `runToExit`, which settles on
the child's `close` and never kills a child for overrunning its stdout cap: past
the cap it keeps reading and drops bytes, so git runs to its end; the result has
code -1, `overflow: true` and `execFile`'s `stdout maxBuffer length exceeded`
message.

- Why: on Windows a killed git leaves its working directory busy for a moment after its exit is reported — the repository cannot be removed (`EBUSY` on `rmdir`) although no `git.exe` is still alive; a git that runs to its end does not. The over-the-cap subtest of `test/git-changes-file-real-git.test.js` hit `EBUSY` in cleanup on `windows-2022` while the cap killed git (24 of 8400 runs), and never once git was drained.
- A timeout still kills: a hung git cannot be waited for. The pipes are closed on this side first, as `execFile` does, so a grandchild holding them cannot delay `close`; on Windows a timed-out git therefore leaves its directory busy briefly after the call returns.
- Test cleanup: `fs.rmSync`'s `maxRetries` does not cover this on Node 20 and 22 — their recursive removal retries only after emptying a directory (`ENOTEMPTY`, `EPERM`); an `EBUSY` on the first `rmdir` is thrown at once.

## Local reads run one at a time

A local `status()` runs `git status` and the two `git diff` calls one after the
other. Run together, each may refresh the index and rename a new `.git/index`
over the old one while another git has it open; on Windows the loser fails with
`fatal: .git/index: index file open failed: Permission denied`, which the panel
showed as an error (the flake behind `test/git-changes-runner-real-git.test.js`,
issue #421). `GIT_OPTIONAL_LOCKS=0` does not help: `git diff` still rewrites a
stale index with it set. The remote transport stays parallel: the host is not
Windows, and a round trip per call is the cost there.

## Opening the shared editor from Touched (#450)

Touched uses the same `createChangesTab`, diff chrome, editor factories,
dirty-buffer checks and save/reload flow. Its editor tab carries `absolutePath`
and `returnList`, renders only the shared editor, routes Back, Escape and Close
to the saved Touched list, and requests no Changes list. Details and the
absolute-path IPC contract: `.ai/contexts/touched-files.md`, "Shared editor".

- Changes rows keep their index/HEAD comparison and session-relative read, save and watch IPCs. Touched compares to HEAD from the file's own repository through `readTouchedChangesFile` / `writeTouchedChangesFile`, which reuse the repository file guards and the byte-version save contract. An identical pair or no repository uses the plain factory without changing the stored diff mode.
- Changes and Touched keep separate unsaved-edit stashes. Opening Changes never restores a Touched target; opening Touched restores its own buffer and return list. Save state is recalculated once a restored editor mounts. The Changes tool-bar toggle and the idle refresh apply only to a Changes tab without a return list; Touched rereads on watcher events, Reload and Save.
- The Touched repository check canonicalizes file and root with `fs.realpathSync.native` (expanding Windows 8.3 names) before deriving the git operand; that containment ignores case on Windows and protects read and save. Discovery and the shared Changes guards keep the shared resolver's spelling; the native paths serve only comparison and the relative operand. A missing repository file is refused before the operand is derived.
- `invalid-path`, `mixed-eol`, `too-large`, `git` and `repo` refusals (`TOUCHED_PLAIN_REASONS`) and transport failures open in guarded plain mode; invalid UTF-8 in the working text or HEAD stays refused, and non-repository reads and all panel saves decode strictly, so bytes survive an invalid-encoding refusal. Binary files and binary HEAD blobs stay refusals. A final file symlink opens read-only; both the plain and the git save refuse the link. Watcher rereads also update read-only state when identical text changes between a link and a file.
- Repository-boundary refusals fail closed. Literal and resolved `.git` segments (`fs.realpathSync.native`, 8.3 aliases included) are blocked on `read-file-for-panel` and `save-file-for-panel` for every caller, terminal links included. A save after deletion returns "File does not exist".
- `noRepositoryAt(cwd, probe, deps, childEnv)` is the exported failed-discovery decision: only exit 128, an existing directory and exact `false` from the shared bounded walk permit the non-repository marker, independently of stderr. Thrown invocations and code -1 keep the explicit transport fallback outside it. Discovery refusals precede the later blob/reread fallbacks. Changes read/save still refuse a failed root lookup.
- The tool entry point is the right-hand bar, using the shown terminal owner; the Touched toggle keys on `returnList` and uses the Changes discard guard when closing its editor. Changes and Touched park an unanswered Diff; its conditional button restores the same editor. See [tool-bar.md](tool-bar.md).
