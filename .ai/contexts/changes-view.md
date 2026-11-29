---
covers:
  - "delete-session-target.js"
  - "derive-project-path.js"
  - "main.js"
  - "public/app.js"
  - "public/file-panel.js"
  - "public/index.html"
  - "public/session-activity-dom.js"
  - "public/session-activity.js"
  - "public/splitter.js"
  - "public/style.css"
  - "read-session-file.js"
  - "src/main/changes/git-changes-file.js"
  - "src/main/changes/git-changes-runner.js"
  - "src/main/changes/git-changes-target.js"
  - "src/main/changes/git-changes-watch.js"
  - "src/main/changes/git-changes.js"
  - "src/main/remote/remote-attach.js"
  - "src/main/remote/remote-hosts.js"
  - "src/main/remote/remote-index.js"
  - "src/main/remote/remote-stop.js"
  - "src/main/schedules/run-schedule-now-target.js"
  - "src/main/shared/ipc-path-validator.js"
  - "src/main/shared/run-to-exit.js"
---

# Context: changes-view

## Local file toolbar actions (#1203)

Successful `readChangesFile` content pairs include `path`, the same guarded
disk path used for the read. The renderer retains it as `localFilePath` for
Open in default app and Reveal in folder; relative-path save and watch calls
are unchanged. Touched uses its existing absolute path. Remote and virtual
diff content, pending reads and file errors hide both actions. The common
toolbar implementation and extension policy are described in
`.ai/contexts/viewer-panel.md`, "Local file actions".

Main-process modules for this context live in `src/main/changes/` (ADR 0005, step 6).

**Purpose**: A git-status-sourced view of a session's working tree, in the
same right-hand file panel IDE Emulation already uses — for local and remote
sessions alike, and editable in place on a local one. Issue #251.
User-facing behavior:
`docs/changes-view.md`. IPC names and the path-guard table entry:
`.ai/contexts/ipc-bridge.md` ("Changes panel"). The panel's tab-type
integration: `.ai/contexts/viewer-panel.md` ("Changes mode").

## Key files

| File | Role |
|---|---|
| `src/main/changes/git-changes.js` | Pure parser — no electron, no DOM, no fs. `require()`-d by `git-changes-runner.js` and by tests (not by `main.js` directly), same pattern as `src/main/remote/remote-hosts.js` / `derive-project-path.js`. |
| `src/main/changes/git-changes-runner.js` | Runs the git commands, local or remote, behind one interface. |
| `src/main/shared/run-to-exit.js` | The local spawn both runners share: settles on `close`, drains past the stdout cap instead of killing — see "A capped read waits for git to exit". An `input` option is written to the child's stdin and closed (the `check-attr --stdin` call). |
| `src/main/changes/git-changes-target.js` | cwd resolution for the panel's IPCs, extracted out of `main.js` for testability (same rationale as `delete-session-target.js`). |
| `src/main/changes/git-changes-file.js` | The content pair and the write target behind the editable diff: the `<rev>:<path>` guard, the repository-containment check, the read and the write. |
| `src/main/changes/git-changes-watch.js` | The registry behind `git-changes-watch`: arms `fs.watch`, debounces, re-arms after a rename, and reports the repo-relative path. |
| `public/file-panel.js` | Renderer: the `'changes'` tab type, its rows, the editor, and the read-only diff-line renderer. |
| `public/session-activity.js` | `onSessionIdle()` — the no-polling refresh hook. |

## Parser (`git-changes.js`)

- `parseStatusPorcelainV2(text)` → `{branch:{head,upstream,ahead,behind}, files:[{path,origPath,staged,unstaged,untracked,renamed,state}]}`. Record types `1` (ordinary), `2` (rename/copy — `origPath` and `renamed:true`), `u` (unmerged), `?` (untracked, `state:'?'`). Type `!` (ignored) and any future/unrecognized record type are dropped rather than thrown on.
- `parseNumstat(text)` → `{[path]: {added, deleted}}`. Binary files report `-` in git's own output; that becomes `null` here, not `0`, so a caller can tell "no lines changed" apart from "line count unknown".
- `mergeChanges(status, numstatStaged, numstatUnstaged, untrackedCounts, uncountedStatus)` → the panel's model: each tracked file gets `added`/`deleted` summed across whichever of the two numstat maps have an entry for it (a file modified in both the index and the worktree has two independent diffs; a file already staged and now edited again is a real, common case, not an edge case). An untracked file takes its entry in `untrackedCounts` (a `Map` the local runner builds; `git diff --numstat` never reports untracked files), or `null` counts with `countStatus` set to `uncountedStatus`. Every record carries `countStatus` — see "Untracked line counts" below. `totals` (`computeTotals`) sums only the known (non-null) counts and reports `uncounted`, the number of files it left out.
- `countBufferLines(buf)` → `{lines, hasNul}`, git's line count and binary sniff over raw bytes; `parseCheckAttr(text)` → `Map` path → attribute value from `git check-attr -z`. Both serve the local untracked count.
- `diffHeaderNamesPath(content, path)` → whether a diff's `diff --git a/<p> b/<p>` first line names exactly `path`, in either the verbatim or the C-quoted spelling. The containment layer that needs no filesystem — see "Untracked files".
- `countNewFileDiffAdditions(text)` → the added-line count of a new-file unified diff, or `null` when the diff is binary (`Binary files … differ`). It counts only lines *after* the first `@@` hunk header, so a file whose own content starts with `+++ ` or `@@ ` is counted like any other line — a plain "starts with `+` but not `+++`" test miscounts exactly there.
- **Both parsers consume `-z` (NUL-separated) output — see "Quoting rule" below.** They walk an explicit index into `String(text).split('\0')` rather than a plain `for...of` over lines, because a rename/copy record spans TWO tokens instead of one:
  - **Status** (`2 <xy> ... <score> <path>\0<origPath>\0`): the origPath is the very next token — no tab embedded in the first one the way non-`-z` porcelain v2 does it.
  - **Numstat** (`<added>\t<deleted>\t\0<oldpath>\0<newpath>\0`): an EMPTY path field (immediately followed by NUL) signals a rename; the actual paths are the next two tokens, old then new — never the `old => new` / `dir/{old => new}/suffix` arrow spellings numstat emits without `-z`.
  - Both record regexes carry the `s` (dotAll) flag so a raw, unquoted embedded newline in a path — `-z` never quotes anything, unlike the default porcelain/numstat output — still falls inside `.` instead of truncating the match.

## Runner interface (`git-changes-runner.js`)

`createGitChangesRunner({kind, cwd, alias, exec, timeoutMs, fsOps, countLimits, hardened})` → `{status(), diff(path, {staged, untracked}), isWorkTree()}`. `status()` runs three commands (`git status --porcelain=v2 --branch -uall -z`, `git diff --numstat -z`, `git diff --cached --numstat -z`) — one after the other on a local session, in parallel on a remote one (see "Local reads run one at a time") — counts the untracked files on a local session (see "Untracked line counts"), merges them, and reports `untrackedCollapsed` (see "Untracked files"). `diff()` runs `git diff [--cached] -- <path>` — or, with `untracked: true`, `git diff --no-index -- /dev/null <path>` (see "Untracked files") — capped at 512 KB (`MAX_DIFF_BYTES`) measured in UTF-8 bytes and cut on a line boundary, with a `truncated` flag.

- **Local** (`kind: 'local'`): `runToExit('git', args, {cwd, timeoutMs, maxBuffer})` (`src/main/shared/run-to-exit.js`, a `child_process.spawn` with no shell) — cwd is the spawn's own option, never a `-C` argument. No shell is invoked, so argument content cannot be interpreted as a command regardless of what it contains; timeout 10s. See "A capped read waits for git to exit".
- **Remote** (`kind: 'remote'`): the same ssh transport `src/main/remote/remote-attach.js` already uses for the tmux probe/restore calls (`buildRemoteCommandArgs`, `defaultRunRemoteCommand`) — `ssh -o BatchMode=yes -o ConnectTimeout=5 -n <alias> "git -C '<cwd>' '--literal-pathspecs' 'diff' '--' '<path>' ..."`. Timeout 20s. This command string DOES run through a shell on the far end.
- **`invoke(args, remoteOpts)`** is the single choke point both `status()` and `diff()` go through: it prepends `--literal-pathspecs` (`buildGitArgs`, see "Quoting rule") to every argv/command, and threads `remoteOpts.maxStdoutBytes` to the remote transport only (the local path's `runToExit` `maxBuffer`, `LOCAL_MAX_BUFFER`, already bounds it).

### Paths are relative to the repository root

`git status --porcelain=v2` and `git diff --numstat` print paths relative to
the repository root, whatever the cwd; `git diff -- <path>`, `git ls-files`,
`git check-attr` and a `--no-index` operand take theirs relative to the cwd.
Measured with the cwd in `repo/sub`: status lists `top.txt` and `sub/in.txt`,
and `git diff -- top.txt` and `git diff -- sub/in.txt` both print nothing. A
session's cwd is often a subdirectory, so the runner runs every path-taking
command at the root that `git rev-parse --show-toplevel` names (`repoRoot()`,
looked up once per runner — main builds one runner per IPC call): diffs,
tracked or not, the remote `ls-files` check, `check-attr`, and the local
count pass and untracked-diff containment, which resolve against that root.
The three status commands stay at the cwd, whose output does not depend on it.

The lookup's answer is used only if it is an absolute path with no control
character (`isSafeCwd`); anything else is ignored. A lookup that fails at the
transport — ssh's own exit code 255, or a spawn that failed or timed out (code
-1) — is the diff's answer as it stands (`isTransportFailure`): retrying at the
cwd would pay a second full timeout on an unreachable host (20 s becoming
40 s), and would bring back the empty diff a subdirectory cwd gives. A lookup
that git itself refuses (any other non-zero exit) leaves the diff at the cwd.
A transport failure often leaves stderr empty (a killed ssh, a timeout), so
`firstError` names it — "git timed out or could not be run" for -1, "the ssh
connection failed" for 255 — instead of "git exited with code -1".
Without a root, the count pass marks every untracked row `unavailable`. Cost:
one more git call before each diff (a local spawn, or one sequential ssh round
trip on a remote session), and one per local `status()` that has untracked
files; the root is not cached across IPC calls, since main builds one runner
per call.

### Quoting rule: literal pathspecs, `-z`, a stdout cap, and single-quote escaping — not an allowlist

Five independent defenses, added after an adversarial review of the first cut of this panel (issue #251):

1. **`--literal-pathspecs` on every invocation** (`buildGitArgs`, prepended before the subcommand for both the local argv and the remote command string). Without it, a path starting with `:` (`:(exclude)x`, `:/`, `:(top)`) is interpreted by git as pathspec magic even after `--`. This flag disables all such magic globally, so a path is always taken literally as a path — belt-and-suspenders with the next point, not a replacement for it (a refactor that stops calling `buildGitArgs` should not silently reopen the hole).
2. **`isSafeGitPath` also rejects a leading `:`** directly, independent of the flag above.
3. **`-z` instead of relying on `core.quotepath`** — see "Parser" above. Git's *default* porcelain v2 / numstat output C-quotes a path with embedded quotes and octal-escapes non-ASCII bytes (`café.txt` → `"caf\303\251.txt"`) whenever `core.quotepath` is on (the git default) — a user's own git config, not something this app controls. That escaped spelling does not round-trip back into a working `git diff -- <path>` pathspec, and status/numstat could in principle escape the same path two different ways. `-z` never quotes anything — NUL-separated records instead of LF-terminated, quoted lines — so status and numstat always correlate on the exact same path bytes, and the path handed back to `diff()` is exactly the path git will accept.
4. **A capped stdout on the remote transport** (`defaultRunRemoteCommand`'s `maxStdoutBytes`, default 8 MB) — see "Remote transport stdout cap" below. Independent of the pathspec-safety points above; this one bounds memory/time on a huge or runaway response instead of trusting stderr's existing 4096-byte cap to also apply to stdout (it never did).
5. **`shQuote()`** (unchanged from the original design) — standard POSIX single-quote escaping (close the quote, insert a literal quote via `'\''`, reopen) around `cwd` and every arg before they're interpolated into the remote command string. This is what actually makes the remote command injection-safe: a correctly single-quoted string cannot be broken out of by any byte sequence except an embedded NUL, and NUL can't appear in a shell token or a JS string used as one to begin with.

One operand does not get this treatment: the filesystem path handed to
`git diff --no-index` for an untracked file. `--no-index` drops git's own
repository-boundary check, so that operand is guarded by `isSafeNoIndexPath`
*and* resolved on disk (local) or checked against git's own untracked listing
(remote) before it is used. See "Untracked files" below.

Given (5), `isSafeShellArg`/`isSafeCwd`/`isSafeGitPath` stay a **denylist** (NUL, CR and LF, an empty or over-4096-character string; plus, for paths, a `..` path segment and a leading `:`) rather than a positive character allowlist. The `..` test is on segments, split on both separators, not on the raw string: `..` is a traversal only as a whole segment, and a substring test refuses ordinary filenames — `has..dots.txt`, `v1..v2.diff`, `archive..2024.tar` — that git lists and the panel must therefore be able to open. Git paths and cwds legitimately contain almost any byte — spaces, unicode, punctuation, even a literal backtick or `$` in a filename — and an allowlist narrow enough to catch every shell metacharacter would also reject a lot of real filenames for no safety gain, since the metacharacters are already neutralized by the quoting, not by the character check. This mirrors the `open-terminal` `preLaunchCmd` guard's own documented lesson (`.ai/contexts/ipc-bridge.md`, "IPC path-guard inventory"): a denylist proved incomplete there because that string is deliberately raw shell; here the string is never raw shell in the first place, so closing by quoting is available and preferred over closing by enumeration.

`buildRemoteGitCommand`/`shQuote` never emit a backtick for any input, proven in `test/git-changes-runner.test.js` including adversarial cwd/path values containing backtick, `$(...)`, and an embedded single quote.

**Measured, not assumed** (`test/git-changes-runner-real-git.test.js`, a real `git init`-ed temp repo, no injected `exec`): an absolute pathspec that resolves outside the repository is refused by git itself (`fatal: ... is outside repository`, exit 128, empty stdout) — with or without `--literal-pathspecs` — so no code here needs its own absolute-path rejection on top of that. An absolute pathspec *inside* the repo still works normally. A `~`-prefixed pathspec is never shell-expanded (no shell in the local path; a shell exists on the remote path but the value sits inside single quotes, and tilde expansion does not apply inside single quotes either way) — it just resolves to a literal, almost-certainly-nonexistent relative path.

### Untracked files

An untracked file is a first-class row: one row per file, a real diff on click,
and line counts that reach the header total. Four decisions hold that up, each
measured against real git (git 2.53, `test/git-changes-runner-real-git.test.js`).

**1. `status` runs with `-uall`, with a floor under it.** Git's default
`--untracked-files=normal` reports a wholly-untracked directory as a single
entry (`? newdir/`) and never descends, so a brand-new directory is one row
whose `path` is a directory — unopenable, uncountable. `-uall` lists every file
individually (`? newdir/a.txt`, `? newdir/sub/b.txt`), which is what makes "no
row's `path` is ever a directory" an invariant rather than a hope.

The cost is volume, and it is bounded at both ends. Measured on a synthetic
repo, 20 000 untracked files: ~570 KB of porcelain and ~70 ms (against ~8 ms
and 81 bytes for the same repo without `-uall`) — time is a non-issue even on
every busy→idle edge, volume is not. At ~28 bytes per row for short paths, and
2–3× that for realistic ones, the remote transport's
`STATUS_MAX_STDOUT_BYTES` (2 MiB) cap is reached somewhere around 25 000–35 000
untracked files. That cap is a **hard error** (`stdout exceeded …`, empty
stdout), so taking it at face value would blank the whole panel — including the
tracked changes, which cost nothing and are usually the reason the panel is
open. So a `-uall` status that fails **that specific way** is retried once with
git's default untracked mode; if the retry succeeds the result comes back
`untrackedCollapsed: true` and the panel renders the tracked rows, the collapsed
`? dir/` rows, and a note saying the untracked listing is coarse.

The retry is gated on the failure signature (`isStdoutCapFailure`: the remote
transport's own `stdout exceeded <n> bytes`, or the local runner's
`stdout maxBuffer length exceeded`, worded as Node's `execFile` words it — both
non-localized). Any other failure returns its own error untouched: retrying on every
non-zero exit would tell a user whose repository is unreadable
(`could not read directory: Permission denied`) that they have too many
untracked files, and discard the real message on the way. If the retry itself
fails, the original error is returned unchanged — a broken repository is still
an error, not a degraded listing.

The renderer holds the other end: `MAX_CHANGES_ROWS` (500) in
`public/file-panel.js` caps how many rows are built, with a `+N more files not
shown` note for the remainder. Every row is a DOM node plus its own click
listener, rebuilt from scratch on every refresh, and `refreshChanges` runs on
every busy→idle edge — an unbounded list would put tens of thousands of node
constructions on the Electron UI thread at exactly the moment a turn ends. 500
is a reading limit, not a memory one: the panel is a viewer, and a list longer
than that is not scanned, it is searched — which this panel does not offer.
Porcelain v2 emits the ordinary/rename/unmerged records before the untracked
ones (measured), so the rows dropped by the cap are untracked ones first; the
header total keeps counting every file, capped or not.

**2. The empty side of the diff is the literal string `/dev/null`.**
`git diff --no-index -- /dev/null <path>` produces exactly the new-file diff
the panel wants, with no index mutation. The portability question — this repo is
also checked out on Windows, where `/dev/null` does not exist — resolves in
git's favour: git does not `stat()` that operand, it compares the string.
Measured: `git diff --no-index -- /dev/null /dev/zero` fails with
`unsupported file type` (git *did* stat `/dev/zero`, an existing character
device), while `/dev/null` on the same side succeeds; and `nul`, git's Windows
spelling for the same thing, is refused on Linux. Both observations match git's
own `diff-no-index.c`, where the `/dev/null` string is special-cased
unconditionally and `nul` only under `GIT_WINDOWS_NATIVE`. **Git for Windows
accepts it**: `test/git-changes-runner-real-git.test.js` drives real
`git diff --no-index -- /dev/null <path>` invocations, it runs on the
`windows-2022` CI leg alongside Linux, and its untracked cases pass
there — so this is executed evidence on the platform in question, not an
argument from git's source. So `/dev/null` is the portable spelling, and the two
alternatives are worse: creating an empty
temp file means writing into a repository under test (and cleaning it up on
every error path, remote included), and `git add -N` mutates the index of a
repository the user is actively working in, which a read-only viewer must never
do.

**3. Exit code 1 is success here.** `git diff --no-index` exits 1 whenever the
two inputs differ — i.e. on every successful untracked diff. The shared
`result.code !== 0` check that every other command in this file uses would turn
every untracked row into a red error row, so this call has its own rule:
**0 and 1 are both success, anything else is an error**. Exit 1 is also how
`--no-index` reports an inaccessible operand (`error: Could not access 'x'`,
exit 1, empty stdout) — distinguished by the second half of the rule: empty
stdout plus a message on stderr is an error. A successful `--no-index` against
`/dev/null` always writes at least a `diff --git`/`new file mode` header, even
for an empty file.

**4. A `--no-index` operand is a filesystem path, so containment is resolved,
never inferred from the string.** The pathspec guard (`isSafeGitPath`) can
afford to be a denylist because git itself enforces the repository boundary: an
absolute pathspec outside the repo is refused with `fatal: … is outside
repository` (measured; see below). **`--no-index` has no containment check at
all** — measured: raw `git diff --no-index -- /dev/null /tmp/…/outside-secret.txt`
from inside the repo prints the file. Nothing downstream stops it, so the runner
does, in two layers:

- **Syntactic** (`isSafeNoIndexPath`): `isSafeGitPath` (NUL/CR/LF, a
  `..` path segment, a leading `:`) **plus** no absolute path (leading `/`,
  leading `\`, `X:` drive prefix) and no leading `-` (the operand sits where git
  parses options; `--` separation is belt-and-braces, not the only defense). A
  repo-root-level file whose name starts with `-` is therefore not diffable from
  the panel — an accepted, narrow loss.
- **Resolved** — the layer that actually enforces containment, because a
  syntactic check cannot: a symlink *inside* the repo pointing at a directory
  *outside* it yields an operand with no `..`, not absolute, that reads anything
  under that directory (measured: raw git prints the out-of-repo file for
  `link-to-dir/outside-secret.txt`). What each transport can do about it differs:
  - **Local** (`resolveLocalNoIndexOperand`, async): `fs.promises.realpath` on
    the repository root and on the operand's **parent directory**, and the parent must be the
    resolved root or below it (`path.relative`, not a string prefix — a sibling
    named `/repo-evil` shares the prefix but is not inside `/repo`). The parent
    rather than the leaf, because git treats the leaf differently depending on
    what it is (see the next bullet). An `lstat` on the leaf then requires a
    regular file or a symlink, which also keeps a FIFO — where
    `git diff --no-index` blocks until the timeout — away from git. This is the
    `resolveOnDisk` + realpath-containment shape `ipc-path-validator.js`
    documents, including its TOCTOU rule: what git receives is the **guard's**
    operand (relative to the resolved root), never the caller's string.
  - **A leaf symlink is only safe when it points at a file.** Measured: git
    `lstat`s a symlink to a *file*, so the diff is `new file mode 120000` plus
    the link target *string* — the target's content never appears, and the row
    stays openable. Git **follows** a symlink to a *directory*, and
    `--no-index` then pairs the two operands by basename, so `/dev/null` ↔
    `<dirlink>/null`: a symlink pointing anywhere with a file called `null` in
    it reads that file. `git status -uall` lists such a symlink as a row of its
    own, so this needs no crafted path — only a click. The leaf therefore gets a
    `stat()` as well as an `lstat()`, and a symlink whose target is not a
    regular file is refused. A dangling symlink is allowed: there is nothing for
    git to follow, and it renders as its target string like any other link.
  - **The diff must name the file that was asked for** (`diffHeaderNamesPath` in
    `git-changes.js`) — the layer that does not need a filesystem, and therefore
    the one that covers the remote transport. Every `--no-index` diff opens with
    `diff --git a/<path> b/<path>`, including a binary one (which has no `+++`
    line at all) and an empty new file (which has neither `+++` nor a hunk). The
    operand-pairing case says `a/dirlink/null b/dirlink/null` for a requested
    `dirlink`, so comparing that line against the requested path catches it
    wherever it happens. The call runs under `-c core.quotepath=false`, which
    leaves non-ASCII verbatim, so the comparison is against two candidate
    spellings — the verbatim one and git's C-quoted one (`gitQuotePath`, for a
    name containing a quote, a backslash or a control character). A line
    matching neither is a refusal, not an empty diff.
  - **Remote**: with no local filesystem to resolve against, git's own view of
    the repository is the first oracle —
    `git ls-files --others --exclude-standard -z -- <path>` must return exactly
    that path before any diff is sent. Measured: it lists a genuine untracked
    file, and returns nothing for a path *behind* a symlinked directory (git's
    traversal does not descend symlinks), for a tracked file, or for a FIFO. It
    does list a symlink *itself*, so on this transport the header check above is
    what closes the directory-symlink case. Cost: one extra ssh round-trip per
    untracked row click, sequential (running it alongside the diff would mean
    the far host had already read the file).
  - `fsOps` (`{realpath, lstat, stat, readUpTo}`, each sync or
    promise-returning, since the containment awaits them) is dependency
    injection for tests only, the same seam `remote-attach.js` uses for
    `spawnFn`; production always takes the real fs (`ASYNC_FS_OPS`), and
    `countLimits` likewise only ever comes from a test. `resolveLocalNoIndexOperand` takes a fourth `pathOps` argument
    for the same reason — see "Path arithmetic across platforms" below.

#### Path arithmetic across platforms

The local containment check is `path` arithmetic, and `path` means win32 rules
on the machine whose primary checkout is Windows. Three points decide whether
it works there:

- **The operand handed to git is git-spelled.** `path.relative` returns
  `newdir\a.txt` on Windows; git writes `newdir/a.txt` in every diff header it
  emits, and the header check compares against it. The guard converts on the way
  out (`toGitPath`), so the operand, the requested path and the header all agree
  on one spelling whatever the platform.
- **An empty `path.relative` means "the same directory", not "outside".** Two
  spellings of one directory — a drive-less root like `/repo` against the
  `\repo` that `path.resolve` produces from it, a trailing separator, a
  different case — compare unequal as strings while `path.relative` correctly
  returns `''`. Reading that as an escape refuses every untracked diff whose
  file sits directly in the repository root.
- **A test fixture path is platform-specific.** `/repo` is drive-relative on
  Windows, so a fake `realpath` returning it verbatim describes a directory the
  operand never resolves into, and the guard refuses — the tests then pass or
  fail for reasons that have nothing to do with what they assert. The fixtures
  build their roots with `path.resolve('/repo')`, which is `/repo` on POSIX and
  `<drive>:\repo` on Windows.

`path.win32` and `path.posix` exist on every platform, so both flavours are
injected through `pathOps` and asserted from whichever machine runs the suite
(`test/git-changes-runner.test.js`, the `PATH_FLAVOURS` loop): a legitimate
path resolves and comes back forward-slashed, traversal and an out-of-tree
symlink (another drive, on Windows) are refused, a sibling sharing the root's
string prefix is refused, and the leaf type rules hold under either separator.

A symlink row is diffed, not rendered as a `symbolic link → target` widget of
its own: `new file mode 120000` plus the target as the single added line is
git's own rendering of a symlink, this panel is a git viewer, and the two
guards above mean the only symlinks that reach git are the ones for which that
rendering is the whole truth.

The untracked calls go through the same `invoke()` →
`buildRemoteGitCommand`/`shQuote` path as every other command, so `/dev/null`
and the path are each their own single-quoted token and the "never emits a
backtick outside a quoted token" property holds for both of them (asserted in
`test/git-changes-runner.test.js` with a path containing a backtick and `$(…)`).

#### Untracked line counts

`git diff --numstat` never reports an untracked file, and no single git
invocation yields line counts for *all* untracked files: `--no-index` takes
exactly two operands, and pointing it at a directory does not help (measured:
`git diff --no-index -- /dev/null <dir>` errors with `Could not access
'<dir>/null'` — git pairs the operands by basename rather than walking the
tree). One `--no-index` per untracked file during `status()` is ruled out by
volume. So each transport gets its own answer, and every row without a count
says why.

**The model.** Every file record carries `countStatus`: `null` when
`added`/`deleted` are numbers, otherwise one of `COUNT_STATUS`
(`git-changes.js`):

| `countStatus` | Set by | Meaning |
|---|---|---|
| `binary` | numstat `-` (tracked); NUL sniff, `diff` attribute or a `diff.<driver>.binary` driver (untracked, local); `Binary files … differ` (on open) | git gives no line count |
| `too-large` | local pass (file over 1 MiB); on open (diff truncated at 512 KB) | too large to count |
| `over-cap` | local pass: past 500 files, past the 8 MiB byte budget, or not reached within the time budget | not counted up front |
| `on-open` | every untracked row of a remote session | counted when opened |
| `collapsed` | every untracked row of a collapsed listing (`? dir/`) | a directory entry: nothing to open, nothing counted |
| `unavailable` | local pass: containment refused (a link to a directory, a path escaping the root), the read failed, or the repository root is unknown | no count |

`totals.uncounted` is the number of files whose `added` is not a number; the
renderer appends `(N files not counted)` to the header whenever it is non-zero,
so the header total never silently excludes a file. `totals.added/deleted`
still sum only known counts — `null` is never folded in as `0`.

**Local: counted from disk during `status()`** (`measureUntrackedLocal`, then
`settleUntrackedCounts`, in `git-changes-runner.js`), against the repository
root (see "Paths are relative to the repository root" below). Every filesystem
call is asynchronous (`ASYNC_FS_OPS`, `fs.promises`): the pass never blocks the
main process on a filesystem call, only libuv threadpool threads. In status
order, which is the order rows are shown:

1. The first 500 untracked paths go through the same containment as the
   untracked diff (`resolveLocalNoIndexTarget`, the function behind
   `resolveLocalNoIndexOperand`). Within one pass the root's realpath and each
   parent directory's realpath-and-containment verdict are computed once and
   shared (`cache`). The rest are not looked at; the merge marks them
   `over-cap`.
2. A symlink that passes containment counts as 1 — git renders it as its
   target string, one line — and is never opened.
3. A regular file over 1 MiB (`lstat` size) is `too-large` without being read.
   One whose size exceeds what is left of the 8 MiB per-pass budget is
   `over-cap`; a smaller file later in the list may still fit. The size is
   reserved before the read, so concurrent workers cannot overrun the budget.
4. The read (`readRegularFileUpTo`) opens with `O_NONBLOCK | O_NOFOLLOW`
   (POSIX; both are 0 on Windows), then checks that the handle is the file
   containment resolved (`openedFileIs`): a regular file whose `dev`/`ino`
   equal the `lstat`'s, and, on Linux, whose `/proc/self/fd/<n>` path is
   exactly the resolved path — which catches a parent directory swapped for a
   symlink between containment and `open`, since the cache holds that
   parent's verdict for the whole pass. Where `/proc/self/fd` is absent (macOS,
   Windows) the parent's realpath is re-read after `open` and must be
   unchanged; a swap that is undone between `open` and that re-read is the
   residual race there. It reads at most cap + 1 bytes, and a file that grew
   past the cap after the `lstat` is `too-large`.
5. `countBufferLines` counts the way git counts a new file's additions: one per
   `\n`, plus one for a final line without a newline; a NUL in bytes 0–7999
   (git's `buffer_is_binary` window, pinned against real git: a NUL at 7999 is
   binary, at 8000 text) means binary.
6. One `git check-attr -z --stdin diff` over the counted operands, run at the
   root (paths on stdin via `runToExit`'s `input`, never on the command line —
   Windows caps a command line at 32 767 characters). `unset` (`binary`,
   `-diff`) makes the file binary whatever its content; `set` makes it text
   even with a NUL. Measured: `git diff --no-index` honours `*.dat binary` for
   an untracked text file, so without this step the list and the opened file
   would disagree. When an attribute names a driver, one
   `git config -z --get-regexp '^diff\..*\.binary$'` says which drivers are
   binary; with no driver named, that call is not made. A failed `check-attr`
   falls back to the content sniff alone. A driver's `textconv` is not applied:
   such a file is counted from its raw bytes.

**Bounded, whatever the filesystem does.** A pass runs at most
`UNTRACKED_COUNT_LIMITS.concurrency` (2) workers, and the slots are
process-wide: `countSlotsInUse` counts workers of every pass, a worker takes a
slot for each file (`acquireCountSlot`), and gives it back once that file's
calls have returned. A worker with no free slot queues for one, first come
first served: two sessions going idle together, or an idle refresh overlapping
a Refresh click, interleave file by file, so a one-file pass queued behind a
long one waits one file, not the whole pass. A call that never returns —
an offline NFS or SMB mount behind a symlink, where `stat` hangs — holds its
slot, so later passes wait in that queue instead of starting new calls: at
most two threadpool threads (of libuv's default four) can ever be stuck on
this pass, never one more per refresh. The pass itself returns after
`timeBudgetMs` (1 000 ms) whatever is still in flight or still queued; what it
has not finished is `over-cap`, its queued requests are withdrawn, and a
straggler that settles later writes nothing. A worker checks for work again
once granted, since another worker may have taken the last file while it
queued (`hasWork`); the `open` flag and the deadline in that check describe the
same end of the pass, so either one alone stops new files.

`test/git-changes-runner-real-git.test.js` checks each status count against
the count `runner.diff(path, {untracked: true})` reports for the same file
(LF, CRLF, no final newline, empty, nested, binary, attribute-binary,
attribute-text, leaf symlink, both sides of the 8000-byte sniff window, and a
session cwd in a subdirectory), and pins the per-file cap, the count cap and
the byte budget. Those tests pass `countLimits` with a long time budget: the
budget depends on the machine's load, the caps do not.
`test/git-changes-runner.test.js` pins the time budget, the slot accounting
under a call that never returns, the grown-file check, and both identity
checks of `openedFileIs` (a different inode; a parent swapped for a symlink).

**Measured cost** (git 2.53, Linux, 14 cores; a shared workstation, load
average given per run; everything under `nice -n 19`; synthetic repo with
20 000 untracked files of 3 lines each, ~40-character names, 809 KB of `-uall`
porcelain; medians, ranges in brackets):

| Repository (load average) | `status()` without the pass | `status()` with the pass | Longest event-loop gap, without / with |
|---|---|---|---|
| 20 000 untracked files, 500 counted (4.0–4.6) | 27 (19–44) | 87–93 (59–109) | 11 / 11 |
| 500 untracked files of 16 KiB, all counted (4.5) | 8 (6–18) | 67 (43–80) | 7 / 7 |
| 12 untracked files of 1 000 000 bytes: 8 read, 4 `over-cap` (4.0) | 10 (7–14) | 24 (19–35) | 8 / 7 |

All figures in ms, 11 runs each, alternating the two versions. The longest
event-loop gap is sampled by a 1 ms timer during the call; it is the same with
and without the pass, because the synchronous work in `status()` is the
porcelain parse and merge, which the pass does not add to. The pass itself adds
wall time only. The pass alone, 500 files of the 20 000-file repo, at load
average ≈ 20: 85 ms median (59–105) with 2 workers, 224 ms (144–360) with 1,
87 ms (61–93) with 4 — 2 is where more workers stop helping.

Without the per-directory cache, containment costs ~27 µs per file (two
`realpath` and two `path.relative` each), and reading and counting all 20 000
files synchronously takes ~750 ms — hence the cache and the file-count cap.
500 matches `MAX_CHANGES_ROWS`: the list shows at most 500 rows, so at most 500
untracked rows are ever on screen, and they are the first 500 untracked paths
in status order — the ones the pass counts.

**Remote: `count on open`.** A batched count cannot share status's round trip:
the untracked list is only known once status has returned, so counting in the
same ssh call means a far-side shell pipeline from the listing to a counter.
That depends on the far host's tools (`head -z` and `xargs -r` are GNU-only;
BSD `head` has no `-z`), `wc -l` counts newline characters, not lines, and has
no binary sniff, and the far-side reads would need their own containment — the
reason the remote untracked diff goes through `ls-files` and the header check
instead of reading paths. A second, sequential round trip on every busy→idle
refresh is the other option. Neither is implemented: a remote untracked row
says `count on open`, and its count arrives with its diff, as below.

**On open, for any transport.** The runner counts additions from the diff
stdout it has just read (`countNewFileDiffAdditions`) and returns
`{added, deleted: 0}` — or `added: null` with `countStatus` `binary` or
`too-large` (truncated at 512 KB) — alongside the content. The local editor
path counts from the file it has just read (`countAddedLines`).
`applyUntrackedCounts` in `public/file-panel.js` writes either onto the
untracked record with that path — a staged deletion and an untracked file can
share one (`git rm --cached`) — and re-derives the totals, `uncounted`
included; a marker never replaces a count already there. A `too-large` file
stays uncounted on open unless the local editor opens it (up to 2 MiB), so its
tooltip promises no count; a `collapsed` row is a directory and cannot be
opened at all. A refresh recomputes everything, since the file may have
changed.

A `--no-index` diff's file-header lines are `--- /dev/null` and `+++ b/<path>`
(not the `a/<path> b/<path>` pair a tracked diff carries). `classifyDiffLine()`
keys on the `---`/`+++`/`@@`/`+`/`-` prefixes only, so both land on
`changes-diff-file-header` exactly as a tracked diff's do.
`test/dom-file-panel-changes.test.js` pins that, so a "classify by the
`a/`…`b/` pair" refactor cannot silently render `--- /dev/null` as a deleted
line.

A count is only ever written back onto the status result it was computed
against, and only onto an untracked record: `applyUntrackedCounts` takes that
result and returns early unless `tab.data` is still the same object. `refreshChanges` replaces `tab.data` but
leaves `tab.selectedFile` alone, so the in-flight guard on the diff response
(`currentTab`/`selectedFile` identity) does not catch a refresh that landed
mid-flight — and the row a stale count would be stamped on is re-found by path,
which may by then be a *tracked* file carrying git's own authoritative numstat
counts.

### Remote transport stdout cap (`remote-attach.js` `defaultRunRemoteCommand`)

`defaultRunRemoteCommand(alias, command, {timeoutMs, maxStdoutBytes, spawnFn})` counts accumulated stdout in UTF-8 bytes as each chunk arrives (`Buffer.byteLength`, works for both a real Buffer chunk and a test's plain-string chunk). Crossing `maxStdoutBytes` (default `DEFAULT_MAX_STDOUT_BYTES` = 8 MB when the caller doesn't pass one) SIGKILLs the child and resolves `{code: -1, stdout: '', stderr: 'stdout exceeded <n> bytes'}` — the same `{code, stdout, stderr}` shape every other path already returns, so `git-changes-runner.js`'s existing `firstError()`/`ok:false` handling surfaces it as `{ok: false, error: 'stdout exceeded <n> bytes'}` with no special-casing. `git-changes-runner.js` passes an explicit cap on every call — `STATUS_MAX_STDOUT_BYTES` (2 MB) for each of the three `status()` commands, `DIFF_MAX_STDOUT_BYTES` (`MAX_DIFF_BYTES` + 64 KB slack) for `diff()`, so a diff just over the panel's own display cap still arrives whole and gets truncated locally instead of being killed by the transport first. The tmux probe/restore calls in `remote-attach.js` and `remote-stop.js`'s kill command never pass `maxStdoutBytes` and fall back to the 8 MB default — their own output is a handful of bytes, nowhere near either cap (verified: `test/remote-attach.test.js` and `test/remote-stop.test.js` pass unmodified).

`opts.spawnFn` is dependency injection for tests only (`test/remote-run-command-stdout-cap.test.js`, a fake `child_process`-shaped `EventEmitter` with `stdout`/`stderr`/`kill`) — production code never passes it, and the lazy `require('child_process')` stays the real default.

The transport marks capped stdout with `overflow: true` alongside code -1.
Remote Touched uses this signal to report an oversized HEAD version as too
large rather than treating it as an unreachable host.

## Not a repository

A session's working directory need not be inside a git work tree. The Changes
control is offered for every session regardless, and the panel reports whichever
of four answers is true: the file list when there is a work tree with changes,
`No changes` when that tree is clean, `This directory is not a git repository.`
when there is no work tree, and git's own bounded message when there **is** a
repository and git refuses to open it.

**A control that vanishes explains nothing.** Its absence is indistinguishable
from a bug and offers no way to ask why, so the affordance is unconditional and
every answer is text in the panel it opens. That puts the whole weight on
telling the last two answers apart: "there is no repository here" and "git will
not open this repository" are indistinguishable from git's exit status, and they
must not read alike in the panel — the second is a repository the user has,
usually with a one-line fix in git's own message.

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

**128 is git's generic fatal code, not a "no repository" code**, which is why it
needs corroborating. Real git exits 128 for a plain directory *and* for a
repository it will not open: dubious ownership (a repo owned by root, cloned by
another user, on a mounted or NFS filesystem), a `.git` whose permissions it
cannot read, an unsupported `core.repositoryformatversion`, a `.git` file whose
gitdir is gone, and a worktree whose main repository was deleted. Every one of
those is a repository the user has, usually with a one-line fix in git's own
message — exactly the case the plain "this is not a repository" line must never
be shown for. `test/git-changes-runner-real-git.test.js` builds those
fixtures against real git, asserts each really does exit 128, and pins that none
of them produces `reason: 'not-a-repo'`.

The shared `gitEntryAtOrAbove(cwd, fsOps, pathOps, childEnv)` canonicalizes the
starting cwd to its physical absolute directory and requires successful directory
metadata. Changes retains its cwd-specific missing/non-directory errors.
`missingCwdError` requires `fsOps.stat`; the walk needs synchronous `stat`,
`lstat` and `realpath`. Missing operations, failed path/metadata operations,
unsupported entry types and unusable required device values are uncertainty.

The walk checks `.git` with `lstat`: a regular gitfile or a symlink (even dangling)
is presence (`true`); a directory counts only when `lstat(.git/HEAD)` succeeds,
including a HEAD symlink. An empty directory without HEAD is ignored and cannot
hide a higher qualifying entry. Only HEAD's `ENOENT` permits continuation;
`ENOTDIR`, permission errors and errors without a code yield `null`.
An absent `.git` (`ENOENT`/`ENOTDIR`) permits ascent after the directory check.
This is conservative corroboration, not repository validation: HEAD-only
directories count, while bare repositories and pre-discovery global-config
diagnosis remain outside this contract.

One effective child environment snapshot is used by the local Git probe and
corroboration, including injected transports. `GIT_CEILING_DIRECTORIES` uses the
platform list separator. Relative or unresolvable pre-marker entries are ignored;
absolute entries before the first empty field are realpathed. After that marker
entries are literal (trailing separators removed, dot components preserved).
The nearest strict ancestor bounds ascent: cwd-equal and sibling prefixes do not
stop it. Windows comparisons ignore case, treat `\` and `/` alike and respect drive/UNC roots; local Git matches `GIT_CEILING_DIRECTORIES` more strictly, so an oddly cased or backslashed ceiling can stop the walk where Git does not.
The ceiling's own `.git` and excluded parent metadata are never consulted.

`GIT_DISCOVERY_ACROSS_FILESYSTEM` uses Git booleans: unset/empty/false/no/off/zero
stop before inspecting a parent on another device; true/yes/on/nonzero signed or
scaled Git integers allow ascent. Invalid booleans are `null`. Required `stat.dev`
values must be usable. The current entry is checked before ascent; ceilings
apply before accessing an excluded parent. Definite absence at a ceiling,
device boundary or root is `false`; only exact `false` corroborates exit 128.
The shared walk affects both Changes and Touched, without extra Git processes.

**Local and remote diverge here, deliberately.** The probe itself goes through
the same `invoke()` and the same quoting on both transports, but the
corroboration is a local filesystem walk and there is no remote equivalent that
does not either re-read git's translated message or add ssh round-trips. So a
remote session that exits 128 is never corroborated and always reports. The
practical consequence: a remote working directory that is genuinely not a
repository shows git's own bounded message rather than the plain-language line,
which is the safe side of the trade — the reported message is always true, and
only its wording is coarser than a local session's.

**Who asks.** `status()` is the only production caller: it returns
`{ok: false, reason: 'not-a-repo'}` when a command failed **and**
`isWorkTree()` then establishes there is no work tree, and every other failure
carries its bounded message and no reason. The renderer turns that one reason
into the plain-language line and everything else into git's own words, so the
distinction the probe establishes is the distinction the user reads. `tab.notARepo`
carries it to both surfaces that can show it: the list renders a neutral note
rather than an error, and the notice line above an open editor states the same
fact in the same neutral colour instead of reporting a refresh that failed —
a directory with no repository did not fail at anything. `isWorkTree()` stays on the
runner's interface for the tests that pin the table above.

**The probe is a diagnosis, not a precondition.** A session in a repository pays
three commands per refresh, pinned by `calls.length === 3`; the fourth runs only on a status that already failed. A
`-uall` run that overruns the stdout cap does not ask either — that is a volume
problem with its own fallback, and the large repositories that hit it are the
ones an extra spawn costs most.

A repository that disappears under an open tab is reported into that tab on the
next refresh, and one that appears under a session that had none is listed on
the next refresh too. Nothing polls and nothing is memoised, because the answer
arrives with the status the tab was going to fetch anyway.

## Bounded error messages

`firstError()` puts every unexpected git failure through `boundErrorMessage()`:
at most `MAX_ERROR_LINES` (5) lines and `MAX_ERROR_CHARS` (500) characters, with
a trailing `…` when anything was dropped. Git's `diff --no-index` usage page is
over 150 lines and git prints it on a plain exit-129 misuse; unbounded, that
page is what the panel would display. The bound is the first lines rather than a
flat character cut because git's own diagnosis is on the first line and the
noise is below it.

Genuine permission, repository and transport failures retain bounded messages.
Local Git diagnostics use C/English; remote Git retains the host locale. Every
failure the probe cannot corroborate preserves its error rather than claiming
that a repository is absent.

## cwd resolution (`git-changes-target.js`)

`resolveGitChangesTarget(sessionId, deps)`, in order:

0. **`isValidChangesSessionId(sessionId)`** — refused before any dependency runs, including `getCachedFolder`. Accepts a plain CLI-issued id (`/^[A-Za-z0-9._-]+$/`, excluding the bare `.`/`..` — same shape and rationale as `isValidSessionId` in `delete-session-target.js`, since a local id ultimately reaches `resolveSessionRealCwd` → `path.join(projectsDir, folder, sessionId + '.jsonl')`) or a remote descriptor-only placeholder id, `pid:<positive integer>` (`remote-index.js` `buildPlaceholderSession` — a live descriptor with no CLI-issued session id yet is keyed on its pid instead). Everything else — a `/` or `\`, a `..` segment — is refused. The composite `sub:<parent>:<agent>` shape is refused too unless the caller passes `{allowSubagent: true}`; only `git-changes-status` and `git-changes-diff` do, so the editor, save, locate, watch, the panel shell and the terminal path links keep refusing it (`test/git-changes-file.test.js` pins the wiring). With the opt-in, both parts must match `[A-Za-z0-9._-]+` and not be `.`/`..`, and that check runs before any dependency.
1. **Remote folder** → the host's live descriptor list (`remoteIndexer.getRemoteSessions(alias)`), matched by `sessionId`. No PTY/attach required — issue #251's acceptance criteria is "works without attaching".
2. **Local, live in this app** → the session's own recorded `.cwd` (may be a worktree) — short-circuits the disk scan below.
3. **Local, not live here** → `resolveSessionRealCwd()`, the same disk scan `open-terminal`'s resume path uses ("For a Claude resume, spawn in the session's real recorded cwd…", `main.js`), so Changes and `claude --resume` never disagree about which directory a session's cwd really is. Refused if the resolved path no longer exists on disk.

**Subagent id (`sub:<parent>:<agent>`, issue #303).** The target is read from the sidecar `<folder>/<parent>/subagents/agent-<agent>.meta.json` (`readSubagentMeta` from `read-session-file.js`, injected by `main.js`), not from the transcript: the sidecar exists when transcript saving is off, and a worktree-isolated agent records `worktreePath` there while an agent sharing the parent's directory records none. The folder comes from the session cache row of the `sub:` id; a remote folder is refused. No `worktreePath` resolves to the parent's own target, so a subagent sharing the parent's directory costs one sidecar read and shows the parent's rows. A recorded path must be absolute, free of control characters and `..` segments, and exist; a path that no longer exists is `{ok: false, reason: 'worktree-removed'}`, never a fall back to the parent's directory. The runner's `isSafeCwd` and the rest of the guards apply to it unchanged, the same trust the session's own recorded cwd gets. The result carries `subagent: true`. A sidecar that is missing or unparsable is `{ok: false, reason: 'no-worktree-recorded'}`: nothing says where the agent works, so the parent's rows are never presented as its own. A recorded path that starts with two separators (UNC) is refused; the parent's own cwd is left as it was.

**Subagent groups in the parent's panel.** `git-changes-status` of a local session also returns `subagents: [{sessionId, agentId, label, branch, files, totals}]` and `subagentsOmitted`. `listSubagentWorktrees` (async, resolves `{worktrees, notScanned}`) reads each sidecar with `readSubagentMetaAsync`, at most 8 at a time. Answers are cached with a lifetime: a sidecar that names a worktree 5 minutes, one that records none or a removed worktree 30 seconds, an unreadable sidecar 10 seconds, the parent's `git rev-parse --git-common-dir` 30 seconds (the cache is cleared past 4000 entries), so a recreated worktree or a late sidecar is seen. It keeps the worktrees that exist, differ from the parent's cwd (`path.relative`, so case-insensitive on Windows) and are linked worktrees of the parent's repository: the worktree's `.git` must be a file (read on every pass, no git spawn) whose `gitdir:` target lies under `<parent common dir>/worktrees/`, so git never runs in a repository the user did not already trust. Candidates are taken newest first (parsed `modified`, a missing time last) and at most 24 are scanned, accepted or not; the others are `notScanned` and counted in the omitted note. `collectSubagentChanges` runs `status()` for them 3 at a time and keeps the groups that have files: the cap of 8 applies to those, so clean worktrees take no slot, and the rest, plus `notScanned`, are counted in `subagentsOmitted` (the panel says `+N more subagent worktrees not shown`). The same refresh as the parent's own status, no watcher of its own. `git-changes-status` and `git-changes-diff` run `checkSubagentRepo` on a `sub:` target, which applies the same repository test. Every git run in a subagent worktree is a hardened runner (`hardened: true`): `-c core.fsmonitor=false` on every command, since a worktree's own config (`config.worktree`) could otherwise name an fsmonitor program. A recorded path may be an extended-length drive path (`\\?\C:\...`), normalised to the drive path; any other path starting with two separators is refused. The renderer lists each group under a header (`label · branch`) and a row carries `subSessionId`: its click goes straight to `git-changes-diff` with the `sub:` id, never to the editable content pair, and a subagent row's selection and untracked counts are matched on `(subSessionId, path)`, since a path can repeat across the parent and a worktree. Edit, save, locate and watch still refuse a `sub:` id.

Extracted out of the two IPC handlers into its own module, fully dependency-injected, so this order is unit-tested without booting Electron (`test/git-changes-target.test.js`) — same rationale `delete-session-target.js` and `run-schedule-now-target.js` already document for their own handlers. Step 0's whole point is to be provably reachable *before* the disk-scanning fallback (step 3): `test/git-changes-target.test.js` asserts `resolveSessionRealCwd` is never called for `"../../x"`.

`filePath` on `git-changes-diff` is a git pathspec relative to that cwd, not an absolute filesystem path, so `ipc-path-validator.js`'s allowlist/denylist helpers (which assume an absolute path under a known root) don't fit — it's validated by the runner's own `isSafeGitPath` instead (see "Quoting rule" above).

## Editing a changed file (`git-changes-file.js`)

A changed file of a **local** session is edited in place in the panel, with the
diff recomputed as the user types. Two IPCs carry that — `git-changes-file`
(the content pair) and `git-changes-save` (the write); both take the same
repo-relative path the rows already carry, and neither returns an absolute
path. The renderer never learns where the repository is: the session's cwd is
re-resolved through `resolveGitChangesTarget` on **every** call, the absolute
path is built from it, used, and discarded main-side.

`git-changes-file` returns `{ok, original, current, version, binary, truncated}`.
`original` is the side `git diff` itself compares against, so the diff the
panel draws and the diff `git diff` would print cannot disagree: the index
(`:<path>`) for the unstaged view, `HEAD:<path>` for the staged one. A path
absent from that tree exits **128** — that is the untracked/new-file case, and
it alone yields `original: ''`. Every other exit code is an error
(`reason: 'git'`): a timeout, a killed child, a missing binary and an unreadable
object are not "this file is new", and rendering them as an all-additions diff
would contradict the panel's own contract that what it marks as changed is what
git would report.

### `git cat-file blob`, not `git show`

Both print the blob for a well-formed `<rev>:<path>`. They differ on
everything else, and the difference is the whole guard:

| Operand | `git show` | `git cat-file blob` |
|---|---|---|
| `:/<text>` | exit 0, prints a **commit** (`:/text` is commit-message search magic) | exit 128, `Not a valid object name` |
| `HEAD:` or a directory path | exit 0, prints a **tree listing** | exit 128, `bad file` |
| `HEAD` | exit 0, prints a commit with its diff | exit 128 |
| a path not in that tree | exit 128 | exit 128 |

Measured against git 2.53 and pinned in `test/git-changes-file-real-git.test.js`.
`git show` is content-type-polymorphic: hand it something that is not a blob
and it prints *something else* with exit 0, which would land in the editor as
"the original side of this file". `cat-file blob` is type-constrained — a
non-blob is an error, never output — so a guard bug downstream degrades into a
refusal instead of into the wrong content.

### `<rev>:<path>` is not a pathspec, and does not reuse the pathspec guard

`--literal-pathspecs` does not apply to a revision operand, `--` cannot
separate it from options, and `isSafeGitPath`'s leading-`:` rejection was
written for pathspec magic (`:(exclude)`, `:/`, `:(top)`), which is a different
syntax from revision magic. So the operand carries its own pair of guards
(`git-changes-file.js`):

- `isSafeRepoRelativePath` — non-empty, ≤ 4096 chars, no control characters
  (NUL, newline, carriage return included), not absolute (`/`, `\`, `X:`), no
  leading `-`, no leading `:`, and no `..` or `.git` **segment**. This is what
  `git-changes-save` uses, because its operand is a filesystem path and nothing
  else. Both segment rules are split on `/` and `\` rather than matched as
  substrings: `a..b.txt` and `dotgit.md` are ordinary filenames, while `a/../b`
  and `.git/config` are not paths this panel will touch.

  This check reads the string the renderer sent, so it is a cheap pre-filter and
  **not** the guarantee: `gitlink/config`, where `gitlink` is a symlink to
  `.git`, carries no `.git` segment at all. The guarantee is in
  `resolveTargetInsideRepo`, which applies the same segment rule to the
  **resolved** path and additionally refuses anything inside the directories
  `git rev-parse --absolute-git-dir --git-common-dir` reports (`reason:
  'git-dir'`). That covers a linked worktree, whose git directory is not under
  the worktree root at all. `.git/config` carries `core.pager`,
  `core.fsmonitor` and `[alias]`, so writing it is command execution the next
  time any git command runs there.
- `isSafeRevPathOperand` — the above **plus** no `^[0-9]+:` prefix, which would
  turn `:<path>` into `:<n>:<path>`, git's conflict-stage syntax. A file
  literally named `1:f.txt` is therefore not editable from the panel: an
  accepted, narrow loss against a second layer of revision syntax hiding inside
  what the renderer called a file path.

Rejecting a leading `/` is what closes `:/<text>`, since the search magic is
reachable only through an operand that starts with a slash after the colon.

### Containment, and which path the write runs on

The boundary is the repository root (`git rev-parse --show-toplevel`), not the
session cwd: the paths in a row come from `git status`, which reports them
relative to the root, and a session whose cwd is a subdirectory of the repo
must still open its own repository's files. The root is computed by git from
the already-resolved cwd — it is never a renderer-supplied string.

`resolveTargetInsideRepo` `lstat`s `path.join(root, relPath)` first and refuses
a **symbolic link** outright (`reason: 'symlink'`): a symlink's content in a git
working tree is its target string, so the pair would be the link text against
the target's content, and a save would land on a file the row does not name.
A **hard link** is the one escape realpath cannot see: a second name for the
same inode, whose real path *is* the in-repo name, so containment has nothing
to object to and a write through it changes the file outside as well. The
shared guard therefore refuses any target with `stat.nlink !== 1`
(`reason: 'hardlink'`), on the read as well as the write, so the panel says so
when the file is opened rather than when the save fails. Measured cost before
choosing: **0 of 38 561 git-tracked files across 12 real repositories** have a
link count above one, and the hard links package managers create live in
`node_modules`, which is ignored and so never a row. The rule is on the link,
not on where the other name is: a link between two files inside the repository
is refused too, because "which of the two names did the user mean" has no
answer the panel can defend.

It then resolves both the root and the joined path **on disk**
(`resolveOnDisk`) and runs **every remaining check against the resolved path**:
containment in the repository root (which catches an escape through a symlinked
*directory*, whose last component is an ordinary file), the `.git` segment rule
and the git-directory containment above, `isSensitivePath`, and a regular-file
check. The ordering is the rule this codebase keeps relearning: a guard that
tests the literal string the renderer sent is defeated by a symlinked directory
component; resolve first, check the resolved path, and use the value the guard
returns. It returns
that single resolved path, and the read and the write run on **that** value —
the TOCTOU rule `ipc-path-validator.js` documents for
`resolveAllowedMemoryPath`: two independent resolutions of the same string are
two chances for a symlink swap in between, one resolution reused cannot
diverge from itself. A symlink inside the repository pointing outside it is
refused by exactly that check (measured, both for the read and for the write).

`save-file-for-panel`, the neighbouring write handler, has no repository
containment check — it takes an absolute path the Touched editor opened and
checks `.git` segments, symbolic links, `isSensitivePath` and UTF-8 validity
(`main.js`). A handler whose entire input is a *relative* path from
the renderer has no such excuse, so it does not inherit that shape.

### Saving over a file that moved

The premise of this panel is that it sits beside a session writing the same
files, so "the file changed since it was read" is the normal case, not an edge
case. Two independent layers:

1. **A version token.** `git-changes-file` returns `version` — the SHA-1 of the
   bytes it read, plus their length — as opaque data. `git-changes-save`
   requires it back, re-reads the file, and refuses with `reason: 'stale'` when
   it no longer matches; the write never happens. A save with no token at all is
   refused the same way (`reason: 'invalid-version'`), so a caller that forgets
   it cannot clobber anything. Every successful save returns the token of the
   bytes it just wrote, which is what the next save must carry. The hash, rather
   than an mtime, is what makes two writes inside the same clock tick
   distinguishable.
2. **A watcher.** `git-changes-watch` resolves the same guard and hands the
   resolved path to `git-changes-watch.js`'s registry, which `fs.watch`es it and
   sends `git-changes-file-changed(sessionId, relPath)` — never an absolute
   path. The renderer re-reads on it, so the user is told (or the clean buffer
   is refreshed) as it happens, rather than at the next busy→idle edge. The
   watch is keyed by session + repo-relative path and is dropped when the file
   is closed, the tab is closed, or another file is opened.

   The registry is a module rather than a closure in `main.js` for the same
   reason `git-changes-target.js` is: `main.js` cannot be required from a test,
   and the half of the watcher that detects the change is the half worth
   pinning. Its own rule: **a `rename` event re-arms the watch.** `fs.watch`
   follows the inode, and an atomic replacement (`git checkout`, `git stash
   pop`, `sed -i`, an editor saving via rename) delivers one event and then
   silence, so the entry closes its watcher and re-arms on the same path before
   reporting. The version token means the consequence of a missed event is a
   missing warning, never a lost file, which is why this is a quality-of-signal
   fix rather than a safety one.

### Caps, line endings and encoding

Same two limits the other panel reads use (`PANEL_FILE_MAX_BYTES`, 2 MB, and a
NUL byte anywhere means binary), applied to both sides of the pair, and the
refusal says **which** limit it was (`reason: 'binary'` vs `'too-large'`) so
the panel can explain itself and fall back to the read-only unified diff.
Neither side is ever truncated: a truncated buffer in an editor that can save is
a data-loss device, not a preview.

Two more properties of the round trip, both belonging main-side because the
editor cannot preserve them:

- **Line endings.** CodeMirror normalises `\r\n` *and a lone `\r`* to `\n`
  when it builds a document, and joins with `\n` on the way out, so any file not
  already LF-only would come back rewritten. The read returns LF-only text —
  `toLf` folds both forms, or the buffer never compares equal to what was read
  and is treated as dirty forever — and the write re-applies the file's own
  ending, measured from the very bytes the version token was computed from.
  A file that **mixes** endings is refused (`reason: 'mixed-eol'`) rather than
  normalised to the majority: no editor whose document type carries one
  separator can preserve per-line endings, and silently rewriting the minority
  lines is the manufactured diff this rule exists to prevent. Uniform CRLF,
  uniform LF, uniform lone-CR and a file with no line ending at all all
  round-trip byte-identically.
- **Encoding.** The binary gate is NUL bytes, which Latin-1 text does not
  contain: decoded as UTF-8 it becomes U+FFFD and would be written back as
  those replacement bytes, irreversibly. Both sides are therefore decoded
  strictly (`TextDecoder` with `fatal: true`) and a file that is not valid UTF-8
  is refused with `reason: 'encoding'`, not repaired. The write refuses the same
  thing from the other direction: a JavaScript string may hold an **unpaired
  surrogate**, which `Buffer.from(…, 'utf8')` would silently write as U+FFFD —
  the very substitution the read exists to prevent — so `hasLoneSurrogate`
  rejects it with the same reason before any bytes are produced. The same decoder is given
  `ignoreBOM: true`, because its default is to **consume** a leading U+FEFF: the
  BOM is stripped from what the editor sees, so it cannot be typed over or
  counted as a diff, and re-applied on write when the bytes on disk carried
  one.

### Remote sessions are refused

Both IPCs refuse a session whose target is remote. There is no file-write path
to a remote host anywhere in this app, and the working-tree side of the pair is
read with `fs.readFileSync` from a path that only means anything on this
machine. The renderer never calls them for a remote session either — it keeps
the read-only unified-diff renderer — so the refusal is the second line, not
the only one.

## Refresh triggers (no polling)

`refreshChanges(sessionId)` in `public/file-panel.js` runs only from four places: opening the tab, the panel's own Refresh button, the end of a successful save, and a subscriber registered with `onSessionIdle()` (`public/session-activity.js`) inside `initFilePanel()`.

`onSessionIdle(cb)` is a plain callback registry — not a DOM class writer, so it's outside the four-class enforcement `.ai/contexts/session-state.md` documents. `setActivity()` fires it only on a genuine busy→idle **edge** — `wasBusy && !active`, where `wasBusy` is `sessionBusyState`'s value from before this call overwrote it — never on every call where `active` is merely falsy. That distinction matters for a caller that legitimately re-asserts idle more than once with nothing busy in between: a remote row's decay/detach path calls `setActivity(id, false, via, {armReady: false})` (`.ai/contexts/session-cache.md`, "Remote hosts — busy spinner") specifically so idle does *not* arm response-ready — but that opt-out also means the pre-existing response-ready-lock dedup (an idle call is dropped early when `responseReadySessions.has(sessionId)`) never engages for it either, since that lock is only armed when `armReady` is true. Before this fix, two such `armReady:false` idle calls in a row (no intervening busy) each independently called `notifySessionIdle`, double-firing the panel's refresh. The edge check subsumes both cases: an ordinary duplicate idle already covered by the response-ready lock still reads `wasBusy:false` on the second call (harmless overlap, not a conflict), and the `armReady:false` case that the lock never covered is now caught by the same line. A session with no Changes tab open is a no-op lookup (`filePanelState.get(sessionId)` misses); a session whose tab is a different type is skipped by the `currentTab.type === 'changes'` check. Proven in `test/dom-file-panel-changes.test.js`: zero `gitChangesStatus` calls while busy, one refresh per busy→idle edge (including the `armReady:false` path), and none for an unrelated session's idle transition.

`file-panel.js` references `onSessionIdle` even though `session-activity.js` loads *after* it in `index.html` — safe because the reference lives inside `initFilePanel()`'s body, which only runs once `app.js` (the last script) calls it, by which point every script has already evaluated. Same reasoning `.ai/contexts/session-state.md` documents for `session-activity-dom.js`'s own out-of-order cross-file references.

## Renderer: two ways to show a file

`public/file-panel.js`'s Changes mode is a tab type (`'changes'`), alongside `'touched'` and the MCP `'diff'` type (the former `'file'` tab was folded into Touched by #472), on the same per-session `filePanelState`. Opening one replaces whatever the other was showing. It does not route anything through `ViewerPanel`, which owns one file and one path; a Changes tab owns a list, a selection, and a session.

A **local** session's selected file is a live editor over the content pair from `git-changes-file` — `createMergeViewer` (side-by-side, original read-only on the left, working tree editable on the right), `createUnifiedMergeViewer` (inline) or `createEditableViewer` (plain, no diff decoration), cycled by one button and persisted under `localStorage.changesDiffMode`. CodeMirror recomputes the diff on every keystroke by construction, so "live update" is a property of using the merge view at all, not a feature built on top of it.

A **remote** session, and any file the main process refuses to open for editing (binary, over the cap, outside the repository), fall back to the unified-diff text from `git-changes-diff`: one `<div class="changes-diff-line">` per line, classed by its `+`/`-`/`@@` prefix (`classifyDiffLine()`), set via `textContent` (no HTML injection risk from diff content, which can contain arbitrary user code). The bundled CodeMirror has no diff/patch language mode to colour that blob with, which is why the fallback is deliberately plain. The panel says which of the two it is in, in its notice line, and the refusal's `reason` is what that line reports.

### The list and the editor

Touched now shares the Changes list/editor splitter and sizing code. Its ratio is stored in `localStorage.touchedListRatio`; Changes retains its desired pixel height. The resize observer watches both list containers as well as the panel content, so opening the shell or dragging its splitter reapplies the split against the available height and preserves the editor's 120px minimum.

The panel has one **Back to list** button (#444), shown for a Changes file
only: a Touched editor has none since #450, and its Close and Escape return to
the list. Escape with focus inside either viewer goes through the same
`returnToPanelList`. For
Changes it closes the selected diff through the existing dirty-buffer guard
and unwatch/editor cleanup; it makes no git status or content request. The
list DOM is reused while its data, loading/error state and count revision are
unchanged. Selection and scroll are captured before the diff opens, so a
hidden or resized list reporting zero cannot overwrite the return position.
Escape bubbles after editor handlers and ignores prevented/composing events,
search panels, autocomplete tooltips and non-editor input fields.
An explicit refresh still rebuilds the list. Per-tab DOM snapshots survive session switches. The existing editor
Close button remains available.

The list is never hidden. A selected file opens *below* it — summary, list, a drag handle, then the editor region — and the current row carries `.selected`. Reviewing a set of files is then click, read, click, which is the whole point of the layout; there is no navigation step to undo, so the editor's first button is **Close** (close the file, keep the list) rather than Back.

The split uses `createSplitter` (`public/splitter.js`, shared with the panel's shell region) and the height model that region settled on: `changesListDesiredHeight` stores what the drag asked for, `clampChangesListHeight` narrows it only for display against the space actually available, and only the desired value is persisted (`localStorage.changesListHeight`). A transient shrink — a short panel, the shell open — therefore never ratchets the stored height down. The list has a floor of its own (`MIN_CHANGES_LIST_HEIGHT`, 96px, about four rows) so it cannot collapse to nothing, and the editor keeps `MIN_CHANGES_EDITOR_HEIGHT` (120px, the same floor the shell region uses for the content above it). Below that the list scrolls; nothing overlaps and nothing is clipped out of reach.

Switching rows is an exit like Back, the tab toggle and the panel's close button: it asks `confirmDiscardChangesEdits` when the buffer is dirty and returns without touching anything if the answer is no. Clicking the row that is already open is not a switch and asks nothing. The row cap (`MAX_CHANGES_ROWS`) and the idle refresh are unchanged by the layout — a refresh rebuilds the list while the editor keeps its instance and its DOM node, which the editor-host MutationObserver test pins with the list now rebuilding alongside it.

### List or tree

The list has two views, switched by one `.icon-btn` in the list toolbar
(`#changes-list-view-btn`) and persisted under `localStorage.changesListView`
(`CHANGES_LIST_VIEW_KEY`), the same shape as the editor's
`changesDiffMode` toggle: the icon shows the current view, `data-view` carries
it, the tooltip names the other. `list` is the default and is what every
earlier release rendered; a stored `tree` is honoured at load, anything else
falls back to `list`. Ported from upstream `c380d187` (doctly/switchboard#98,
Vincenzo Favara), whose tree builder lived in `project-git-view.js`; the fork
has no Git tab, so the builder moved into `public/file-panel.js` next to the
rows it feeds, and the default stayed `list` (upstream later flipped to tree).

`appendChangesRows(sessionId, tab, files, subSessionId)` is the single place
both the session's own rows and each subagent group's rows go through, so the
two render alike in either view. In `list` it is the flat loop it replaced. In
`tree`, `buildChangesTree` splits each path on `/` (git's separator on every
platform; the fork's rows carry repo-relative git paths) into folder nodes,
`sortChangesTreeLevel` puts folders before files, sorts each level with a
numeric, case-insensitive `localeCompare`, and compacts a folder whose only
child is a folder into one row named `a/b` (VS Code's compact folders), and
`changesTreeRows` flattens that into display rows, skipping the children of a
collapsed folder. A leaf is one status record, not one path: git reports two
records at one path after `git rm --cached f` (a staged deletion and an
untracked file), the flat list shows both, and the tree keeps both under the
folder, in git's order, each with its own click target (the leaf key carries
the record's index). A file row in tree mode shows the node's own name, carries
`.tree` and `--depth` for its indent, keeps `data-path` as the full repo path
(so the selection, the click handler, the untracked-count writeback and every
`[data-path=…]` selector are unchanged), and takes the full path — with the
rename arrow — as its `title`. The row cap applies before the tree is built:
the tree is made from the first `MAX_CHANGES_ROWS` files, and the
`+N more files not shown` note follows as before.

A folder row is a `<button class="changes-folder-row">` with `data-folder`
(the folder's repo path, compact name included), `data-subagent` for a group's
folder, `aria-expanded`, a chevron, the name and a count of the changed files
under it. Collapsed state is per tab, in `tab.collapsedFolders`, a `Set` keyed
by `changesFolderKey(subSessionId, folderPath)` — the group id and the path
joined by `\0`, which no git path can contain — so the parent's `src` and a
group's `src` fold independently, and a fold survives a refresh (the tab is
the same) but not a reopened tab. The keys are real folder paths, never the
compacted display name: a compacted row stands for every folder in its chain
(`changesFolderChain`, `src` and `src/nested` for a row named `src/nested`) and
is collapsed when any of them is in the set, so a fold made on `src` holds when
a refresh leaves `src/nested` as its only child and the row compacts, and a
fold made on `nested` holds when `src` compacts onto it. Folding adds the
deepest folder of the row; unfolding removes the whole chain, so no stale fold
reappears once the chain splits again. Clicking a folder bumps `tab.listRevision`
and goes through `renderPanel`, the same path as the untracked-count
writeback: the list is rebuilt, the editor is reused (the reuse test's
`editors.length` pins that), and focus is put back on the new copy of the
folder row. `updateChangesListSelection` highlights a collapsed folder whose
path is a prefix of the selected file's, on the same `(subSessionId, path)`
identity the file rows use, so the open file is never invisible in the list.

`changesListView` is part of the list's reuse signature, next to
`tab.listRevision`: switching views rebuilds the current tab's list without a
status request, and a tab snapshotted in the other view (`tab.listView`, see
"The list and the editor") is rebuilt rather than restored when it is shown
again. `test/dom-file-panel-changes.test.js` ("List/tree toggle") pins the
default, the toggle, the persistence, the compaction, the sort, the fold, the
focus, the stand-in highlight, the refresh and the per-group keys.

### Look and feel

The panel draws only from the app's existing tokens and palette. Every colour in its CSS is a `:root` token; none is a literal of its own. The tokens are redefined under `:root[data-theme="light"]` in `public/style.css`, so the panel follows the Dark/Light/System choice with no rule of its own (`.ai/contexts/theme.md`). Colour values below are the dark theme's.

- **Buttons.** Every action in the list toolbar, the editor toolbar, the MCP diff toolbar and `ViewerPanel`'s toolbar is `.icon-btn`: the sidebar filter row's 26px outlined square, carrying a 14px icon, named by its `title` (and by `aria-label` in this panel, since it has no visible word), `.active` when it is on. `.icon-btn` sits in the filter row's own selector lists in `public/style.css` (`#star-toggle, …, .icon-btn`), so the two cannot drift apart; the session tool bar's toggles use it too. `.fp-save-btn`, `.fp-close-btn` and `.fp-delete-btn` stay on as modifiers for their hover colour, and `.fp-save-btn` is also what `handleDiffSave` finds the MCP diff's Save by. `flashButtonText` recognises `.icon-btn` as an icon and flashes its colour instead of replacing its content. The icons live in `FP_ICONS` in `public/file-panel.js`.
- **The mode button** shows the mode the editor is in, not the one a click moves to. Its tooltip names both (`CHANGES_DIFF_MODE_LABELS`), and `data-mode` carries the current one. The MCP diff tab's two-way toggle follows the same rule (`setModeButton`).
- **Save** is `disabled` and dimmed while the buffer is clean or a write is in flight, and carries `.active` — the accent treatment a toggle uses for "on" — once there is something to save. Both are set in `updateChangesSaveButton`, from the same `onChange` path as before.
- **Surfaces.** The editor sits on `--surface-sunken`, as the Memory and Stats viewers' content does, under toolbars on `--surface-chrome`. That overrides the CodeMirror theme's own background, gutter and active-line gutter, for every host at once: `.viewer-panel-editor` (Memory), `#file-panel-body` (MCP diff) and `#changes-diff-host`. The host's id, or `.viewer-panel-editor .cm-editor`, outranks the single generated class the theme scopes its rules with. The gutter is separated from the text by a `--hairline` rule.
- **The list** is one card with a header, built the way the sidebar's `.project-group` is (`--neutral-alpha-003` on `--hairline`, 10px radius): `#changes-summary` is the header, in the section-label style `.stat-card-label` uses (11px, uppercase, `--text-muted`), and `#changes-list` the body. Rows follow `.session-row`: 8px radius, `--hairline` on hover, `--accent-primary-alpha-014` when selected (`.session-item.active`). The list's scrollbar is the sidebar's.
- **A row's state** is a badge: the porcelain letter on `--control-surface` inside `--control-border`, coloured by state, with the state's name as its tooltip (`CHANGES_STATE_NAMES`). The letter stays, because colour alone does not tell `M` from `R`. Every unmerged entry is `U`, whatever its two-letter shape (`AA`, `DU`, `UD`, `UU`, …): `parseStatusPorcelainV2` sets it, because the shape's first letter would otherwise read as Added or Deleted for a file in conflict.
- **Counts** are secondary metadata: 10px monospace, tabular figures, the cell in `--text-muted`. The `+added` and `−deleted` figures keep the palette's green and red (`.changes-added`, `.changes-deleted`), and a count marker (`.changes-count-note`, "Counts for new files") stays `--text-muted`. What the cell contains is decided elsewhere; this is only its style.
- **Diff decorations** are a tint and a gutter mark. A changed line is tinted at 0.06 of `--ok` or `--danger` (`--success-alpha-006`, `--danger-alpha-006`), the changed words inside it at 0.3 (`--success-alpha-03`) and 0.35 (`--danger-alpha-035`), and the gutter mark is the solid colour; the inline view's own changed-line mark is `--accent`, and a deleted chunk carries a 2px inset mark in red. The word tint is what marks a changed word, since the rule's `background` replaces the merge view's own underline: over the 0.06 line on the dark `--surface-sunken`, a word stands out from its line at a luminance contrast of 1.90:1 (added) and 1.61:1 (deleted); at 0.12 it would be 1.25:1 and 1.14:1, which does not read. The read-only diff renderer's lines take the same tint and mark. The merge view's class is `.cm-mergeView`, which is what the height and scroll rule must name.

### File links

A file clicked in the terminal (`openFileInPanel`: a path link, OSC 8 `file://`, the context menu) opens in the Touched editor, never on a Changes row: see `.ai/contexts/touched-files.md` ("One route into Touched"). A changed file shows its diff there against HEAD, found from the file's own directory; Changes compares an unstaged file with the index (`repointSelectedFile`), so for a partially staged file the two diffs differ. Where Changes falls back to a read-only `git diff` text for a file it cannot edit, Touched shows the refusal or plain content.

### The render path is not a teardown

The Changes tab re-renders on every busy→idle edge (see "Refresh triggers"), so a render that rebuilt its own DOM would destroy the editor under the user's cursor and discard unsaved edits once per turn the session finishes. Two rules prevent that:

- The diff view's chrome — title, Back, mode button, Save, notice line, editor host — is **built once**, in `initFilePanel()`. A render updates text and visibility; it never clears `#changes-diff-view`.
- The editor instance lives on the tab (`tab.editorView`, keyed by `tab.editorKey` = path + staged, and `tab.editorMode`) and is **reused** whenever those still match. It is destroyed on Back, on closing the tab, on a mode change, and when a clean buffer is reloaded — nowhere else. `destroyCurrentTab()` carries a `'changes'` branch for the same reason the `'diff'` branch exists.

Both are pinned by tests that go red if a render clears the host (a `MutationObserver` on the host records zero child mutations across an idle refresh) or rebuilds the instance.

### A dirty buffer is never overwritten, and never lied to

A refresh — from a busy→idle edge, the Refresh button, or the watcher — always re-reads the file, and what it does with the answer depends on the buffer:

- **Clean**: the selection is first re-pointed at its own row in the new status payload, so a file the session has just staged is compared against `HEAD` from then on rather than against an index that now equals the working tree. The pair is then replaced, and the editor rebuilt, only when the content actually differs.
- **Dirty**: nothing in the buffer is touched. The notice line says the file changed on disk *only when the version token says it did* — a warning that fires on every refresh, whether or not anything happened, is one the user learns to ignore.

A file that stops being readable (deleted, or refused) and a status refresh that fails are both reported in that same notice line while a file is open; the file list's own error branch is not reachable from the diff view.

The Save button is disabled while the buffer is clean and while a write is in flight. It follows the buffer rather than the render: the three editor factories take an `onChange` and install a CodeMirror `updateListener`, so typing, pasting, undo and a programmatic edit all reach it, which a DOM `input` listener would not. The keyboard path does not consult the `disabled` attribute, so `handleChangesSave` keeps the same two guards itself.

The default mode is **inline**. The panel is a narrow column — at its 450px default a side-by-side merge view gives each side about 225px, which clips code mid-token; inline gives the full width to one column. The MCP diff tab keeps `side-by-side` under its own key, because it is not confined to this panel.

Saving is `gitChangesSave(sessionId, path, content, version)` from the Save button or from the `cm-save` event the bundle dispatches for `Cmd/Ctrl+S`; on success it refreshes the status so the row's counts follow the write. A save does not change what the diff is against: the original side stays the index (or `HEAD`), because the write touched the working tree and neither of those. The status refresh that follows drops an untracked row's counts — they are click-derived, and a fresh status has none — so the save re-applies them from the bytes it just wrote, against the status payload current at that moment. Otherwise the user watches a number they obtained by opening the file disappear as a result of their own save, while git still reports the file as changed. A save is refused while another is in flight (`tab.saving`, which also disables the button), so a double press cannot put two writes in the air with the filesystem deciding the order. A refusal for `reason: 'stale'` keeps the buffer and turns the notice into "reload before saving"; **Reload** re-reads the file, after a confirm when there are unsaved edits.

The buffer is read back from `view.b.state.doc` for side-by-side and from `view.state.doc` for inline and plain — the same asymmetry the MCP diff tab navigates.

Back, closing the tab and closing the panel all ask before discarding unsaved edits (`appConfirm`, as `ViewerPanel` does for its own destructive action). `confirmDiscardChangesEdits` asks and does nothing else; what happens to the buffer is decided by the exit. The exit that tears down through `destroyCurrentTab` passes `{stash: false}`, so a confirmed discard cannot hand the buffer to the stash below and get it back on the next open; the other two tear down inline and never stash.

Nothing else clears the stash, deliberately. A stash exists only while a non-Changes tab is showing — it is created when a Changes tab is replaced and consumed the moment one is opened — so an exit reached *from* the Changes tab always sees a null stash, and an exit reached from the session's own tab (the panel's close button) has asked the user nothing and has no instruction to act on. Clearing there is what turns "your edits are kept" into silent loss. The two failures are mirror images and both come from deciding the stash's lifetime somewhere other than at the user's answer: keeping work against an explicit discard, and discarding work nobody was asked about.

A tab replaced by an MCP-driven open (`openDiffTab`), or by a file opening in Touched (`openTouchedPath`), does not ask — the session is acting, not the user, and the diff it is opening is waiting for an answer. It **stashes** the buffer instead (`stashChangesEdits` → `state.changesStash`: the selected file, the edited content, the pair it was based on and its version token), and reopening the Changes tab restores it with a notice naming that cause (`restoreChangesEdits`); the notice never claims a takeover for a buffer the user kept some other way. The stash is per session, holds only a dirty buffer, and is consumed on restore. The version token travels with it, so a restored buffer that has gone stale meanwhile is still refused at save time rather than overwriting whatever arrived in between. This is the same failure the version token addresses, pointing the other way: the session's activity destroying the user's work instead of the user's save destroying the session's.

**Reload** re-arms the watch as well as re-reading, because "this file was replaced on disk" is both the usual reason to press it and the way a watch goes deaf. A save whose IPC rejects outright (the channel is gone, the handler threw outside its own try/catch) is caught and reported in the notice line like any other failure, rather than escaping as an unhandled rejection and leaving the Save button disabled until the next render.

One host element holds one editor: another session's tab keeps its instance, detached, and `mountChangesEditor` removes any foreign child before attaching. Without that, switching between two sessions with files open stacks both editors in the same column, and a user typing into the visible-but-not-current one has the keystrokes read from the other buffer on save.

Inline mode asks for `mergeControls: false`. The default `unifiedMergeView` renders Accept/**Reject** buttons per chunk, and Reject restores the original side into the document — reverting a working-tree change, which this panel does not do.

An untracked file's added-line count comes from the pair rather than a second git call: its original side is empty, so its additions are its own lines (`countAddedLines`). The read-only fallback still takes the count from the diff (`countNewFileDiffAdditions`).

## What's untested for remote

The real ssh child process (`remote-attach.js`'s `defaultRunRemoteCommand` actually calling `spawn('ssh', ...)`) is exercised only by construction in `git-changes-runner.test.js` (`kind: 'remote'` with no `exec` override — asserts `runner.kind`/`runner.alias`, makes no network call), consistent with the hard rule against ssh-ing to a real host from tests. `defaultRunRemoteCommand`'s own internal logic (byte counting, the overflow kill, the resolved shape) IS unit-tested, via `opts.spawnFn` injecting a fake `child_process`-shaped `EventEmitter` (`test/remote-run-command-stdout-cap.test.js`) rather than a real `ssh` process — still no network, no real host. Everything downstream of the transport — command shape, quoting, parsing, the IPC handlers, cwd resolution — is fully tested with injected fakes.

## Local exec and inherited git environment

`localGitEnv(baseEnv = process.env)` returns a fresh child environment, preserving
unrelated values, removing `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`,
`GIT_COMMON_DIR`, `GIT_OBJECT_DIRECTORY`, `GIT_PREFIX` and `GIT_NAMESPACE`, and
forcing `LC_ALL=C`, `LC_MESSAGES=C`, `LANG=C`, with `LANGUAGE` deleted. Neither
the supplied object nor the Electron process environment is mutated. Discovery
limits are preserved and shared with the bounded filesystem corroboration.

The main-process launch sites are `defaultLocalExec`, `defaultRunGit`,
`gitCommonDirOf`, the worktree IPC Git adapter (`worktreeGit`, shared by
`delete-worktree` and `worktree-status`), and `project-root.gitEnv`.
Project-root first strips **all** `GIT_*`, including discovery limits, then
normalizes the filtered injected environment without ambient merging.

UTF-8 decoding, NUL-delimited (`-z`) machine output, path guards and quoting
remain unchanged. M1 measured byte equality on Linux Git 2.53.0 for valid UTF-8
paths/content under French and C locales; it did not measure every platform,
non-UTF-8 filenames, filters, textconv or external diff tools.
Remote Git keeps its host locale: `buildRemoteGitCommand` has no locale prefix.
The sandbox shell-bootstrap Git calls discard diagnostics and remain outside
this main-process policy, as do tooling, test fixtures and user/session commands.
Worktree lock state and its reason come from `worktree list --porcelain -z`;
double force requires explicit preview consent, without an automatic retry.
Remote Touched still matches English HEAD-missing text, a remaining locale limitation.

## A capped read waits for git to exit

Both local runners (`defaultRunGit` in `git-changes-file.js`, `defaultLocalExec`
in `git-changes-runner.js`) go through `runToExit` (`run-to-exit.js`), which
settles on the child's `close` and never kills a child for overrunning its
stdout cap. Past the cap it keeps reading and drops the bytes, so git runs to
its own end; the result carries `overflow: true` and the same
`stdout maxBuffer length exceeded` message `execFile` would give.

The reason is Windows. There, a git that was killed leaves its working
directory busy for a moment after `execFile` has reported its exit: the
repository cannot be removed (`EBUSY` on `rmdir`) although neither the `git.exe`
on `PATH` nor the `mingw64\bin\git.exe` it starts as its own child is still
reported alive. A git that runs to its own end does not. On `windows-2022` the
over-the-cap subtest of `test/git-changes-file-real-git.test.js` hit `EBUSY` in
its cleanup in 24 of 8400 runs while the cap killed git, and in none of 8400
once git was drained instead.

A timeout still kills: a git that hangs cannot be waited for. The pipes are
closed on this side first, as `execFile` does, so a grandchild that still holds
them cannot delay `close`. On Windows a timed-out git therefore leaves its
working directory busy for a moment after the call has returned, as above.

`fs.rmSync`'s `maxRetries` does not cover this failure on Node 20 and 22: their
recursive removal retries only after emptying a directory (`ENOTEMPTY`,
`EPERM`); an `EBUSY` on the first `rmdir` of a directory is thrown at once.

## Local reads run one at a time

A local `status()` runs its `git status` and two `git diff` calls one after the
other. Run together, each may refresh the index and rename a new `.git/index`
over the old one while another git has it open; on Windows the loser fails
with `fatal: .git/index: index file open failed: Permission denied`, and the
panel showed that as an error (the flake behind `test/git-changes-runner-real-git.test.js`,
issue #421). `GIT_OPTIONAL_LOCKS=0` does not help: measured, `git diff` still
rewrites a stale index with it set. The remote transport keeps its parallel
calls: the host is not Windows, and a round trip per call is the cost there.
Measured 2026-10-03 on a scratch repo, four processes at once, a commit and an
edit before every round: 4 failing rounds in 400 with the three calls
parallel.

## Opening the shared editor from Touched (#450)

Touched uses the same `createChangesTab`, diff chrome, editor factories,
dirty-buffer checks and save/reload flow as Changes. Its editor tab carries
`absolutePath` and `returnList`; it renders only the shared editor and routes
Back, Escape and the editor close button to the saved Touched list. It does
not request a Changes list. Details and the absolute-path IPC contract:
`.ai/contexts/touched-files.md`, "Shared editor".

Changes rows retain their existing index/HEAD comparison and session-relative
read, save and watch IPCs. Touched explicitly compares to HEAD from the file's
own repository through `readTouchedChangesFile` / `writeTouchedChangesFile`.
Both helpers reuse the existing repository file guards and byte-version save
contract. When the pair is identical or there is no repository, the same
editor host uses its plain factory without changing the stored diff mode.

Changes and Touched keep separate unsaved-edit stashes. Opening Changes never
restores a Touched target; opening Touched restores its own buffer and original
return list. Save state is recalculated once a restored editor mounts. The
Changes tool-bar toggle and busy-to-idle refresh apply only to a Changes tab
without a return list. Touched continues to reread on watcher events, Reload
and Save, rather than on each session idle.

The Touched repository check canonicalizes the file and repository root with
fs.realpathSync.native before deriving the Git operand, expanding Windows 8.3
names. That local containment check ignores case on Windows and protects both
read and save. Discovery and the shared Changes guards retain the shared
resolver's original spelling; the native paths are used only for comparison
and deriving the relative operand. The shared resolver is unchanged. A missing
repository file is refused before deriving that operand. Filename and line-ending
refusals or transport failures use guarded plain mode; invalid UTF-8 in working
text or HEAD remains refused. Non-repository panel reads and all panel saves
also decode strictly, preserving bytes after an invalid-encoding refusal.
Binary files and binary
HEAD blobs remain refusals. A final file symlink opens through the shared host's
read-only factory; both plain and Git save paths refuse the link. Watcher rereads
also update read-only state when identical text changes between a link and a file.
Repository-boundary refusals still fail closed. Literal and resolved .git
segments are blocked with fs.realpathSync.native on read-file-for-panel and
save-file-for-panel, including Windows 8.3 aliases, for every
caller, including terminal links. This is an intended change from the earlier
ordinary viewer policy. A save after deletion returns "File does not exist".
`noRepositoryAt(cwd, probe, deps, childEnv)` is the exported failed-discovery
decision: only exit 128, an existing directory and exact `false` from the shared
bounded walk permit the non-repository marker, independently of stderr.
Thrown invocations and code -1 retain the explicit transport fallback outside
that decision. Discovery refusals precede later blob/reread fallback behavior.
Changes read/save still refuse a failed root lookup. The Touched tool-bar toggle keys on returnList
and uses the Changes discard guard when closing its editor.

The tool entry point is the right-hand bar, using the shown terminal owner.
Changes and Touched park an unanswered Diff; its conditional button restores
the same editor. See [tool-bar.md](tool-bar.md).
