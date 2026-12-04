---
covers:
  - "scripts/module-paths.js"
  - "scripts/move-modules.js"
  - "scripts/source-map.json"
  - "src/main/viewer/file-lists-path.js"
---

# Moving main-process modules

Follow [ADR 0005](decisions/0005-main-process-context-layout.md) and check open work before moving a context.
The source map (`scripts/source-map.json`) is empty between migrations. For a
new move, map the module's existing root-relative path to its chosen destination
under `src/main/`. The former viewer pilot,
`src/main/viewer/file-lists-path.js`, has already moved; do not replay it as a
move from the repository root.

Create the destination directory and make a pure `git mv` commit first. Keep that commit's full SHA
for `.git-blame-ignore-revs`, then run:

```sh
node scripts/move-modules.js --check
node scripts/move-modules.js
node scripts/move-modules.js --check
```

Refresh the blame-ignore entry after every rebase; prefer merging main into the branch over
rebasing, since the session tooling refuses force-pushes. Keep entries in move order, newest last.
Check mode verifies that every listed full SHA is a commit reachable from HEAD (or any MERGE_HEAD
parent while a merge is in progress) and that the last entry is a pure rename (all R100, zero
insertions/deletions). It exits 1 for stale or impure entries;
abbreviated or malformed entries must be replaced with a full 40-hex SHA. Git command failures
are reported separately and exit 2. In particular, reachability checks accept only Git statuses
0 (ancestor) and 1 (not an ancestor); spawn errors, timeouts, missing Git during the check and
other statuses are history-validation failures, not stale entries. Aborting the merge removes
MERGE_HEAD reachability; the next check again requires the entries to be reachable from HEAD.
Shallow repositories and archives without Git history print an explicit `SKIP` for this validation;
use a full-history checkout to verify the entries. `test/move-modules.test.js` calls the exported
`checkBlameIgnore` on the repository root in CI, whose test matrix uses `fetch-depth: 0`.
Git subprocesses discard inherited `GIT_*` and `HUSKY*` variables so hook state cannot redirect
the history lookup to another repository or index.

The first check reports each pending reference and exits 1 until the references are rewritten.
Check mode never writes. Apply mode updates references only; it never moves files or runs git.
It plans all edits before writing and rejects invalid maps, renames and ambiguous VM stub mappings.
Apply exits 2 without writing anything while any source in the map still awaits `git mv`.
Check may run before the moves and lists those pending moves with exit 1.
All ambiguous stub keys across all scanned files are reported before exit 2; no edits are applied.
Keep the map for the move until verification finishes; a second apply must produce no changes.
Use `--root <repository>` to exercise a disposable copy without modifying the working checkout.

The scanner reads `.js`, `.cjs` and `.mjs` sources at root and in workers, src, scripts, public, test (including fixtures), e2e,
and Markdown/JSON context documents under .ai and docs. It updates literal relative requires
(including `require.resolve`),
static `path.join(__dirname, ...)` and `path.join(ROOT, ...)` expressions, literal file paths and
VM stub keys/comparisons inferred from the source files the test loads. Only stub literals
actually present in the test participate in ambiguity checks. Loaded source requires are resolved
from their current location once rewritten, so repeated apply/check runs preserve the stubs.
Shared stub keys must agree across loaded sources, including sources that keep their original location.
Source reads associated with static joins are followed through local variable declarations.
Text consumed only by `indexOf` or partial slicing is an excerpt: it does not contribute its
whole module's requires to stub ambiguity checks, and it produces a `WARNING` only when that
source requires a moved module or a key stubbed by the test, resolving rewritten requires from
the source's current location. The excerpt and its stubs then need manual review. A sole
literal-zero argument to `slice` or `substring` preserves a full load, and so does an `extract*`
helper whose result reaches `vm` or any other use: it is an excerpt only when its result is
itself demonstrably excerpted at the call site. A full source evaluation keeps participating
even when the same text is also sliced. Unknown source uses remain conservative; this is
syntactic inference, not lexical scope or interprocedural analysis, and separate VM contexts can
still require manual ambiguity resolution.
Non-first path segments in `path.join` are never rewritten as standalone module filenames.
A skipped segment that names a moved key or basename produces a `WARNING` with its file and line.
Directory constants such as `PUBLIC_DIR`, and root/dirname joins resolving to an unmapped
subdirectory module with a moved basename (for example `public/activity-trace.js`), remain
unchanged and produce a `WARNING` when the consuming module stays in place. In a moved module,
static dirname joins to unmapped files are rewritten relative to the new location, including
same-basename worker and renderer files; `ROOT` joins keep their root-relative target.
Bare moved basenames in literals such as renderer filename arrays remain unchanged and warn
when an unmapped file elsewhere in the scanned tree has that basename. Exact mapped
subdirectory paths and already-relocated destinations keep their normal rewrite/loader handling.
Qualified documentation paths
change; bare filenames remain valid. It does not evaluate code or computed path expressions.
Review dynamic paths manually, especially interpolated worker paths and source strings inside tests.
Source-text assertions such as `"} = require('./db');"` are not parsed as executable requires and
remain unchanged; string literals, regex patterns and cooked template elements containing quoted
relative paths to moved modules produce a `WARNING` with the file, line and reference. A regex
pattern is tokenised before matching. Every quote form — `'`, `"`, `\'`, `\"`, `\x27`, `\x22`,
and a character class whose members are all such forms (`['"]`, `["']`, `[']`, `[\x22]`) —
becomes one canonical quote, so mixed delimiters such as `/require\(['"]\.\/a\x22\)/` warn.
Escaped non-word characters (`\.`, `\/`, `\-`) read as themselves. Any other character class
(a range, a negation, or any member that is not a quote) and any other escape (`\s`, `\d`,
`\\`, `'`) are opaque: they never contribute literal text, so `/^[\x27.\/a\x27]$/` does
not warn. A reference is resolved
from the test and from the root, never from the module whose text it inspects: a test asserting
that a moved module requires a module that stays put gets no warning, though the relative path
in that assertion changes with the move. Review and update them manually after a move. Helper loaders such as
`loadShipped(filename)` with `path.join(__dirname, '..', filename)` do not associate a loaded source
with its VM stubs. If no static loaded application source is detected and a stub-shaped literal matches a moved
module or one of its relative dependencies, both apply and check print an explicit `WARNING` listing
the file and key. These warnings require manual review and do not change the exit status; a clean
check proves only that no supported rewrites or moves remain. This heuristic cannot identify every
computed loader or stub and may also flag ordinary comparisons.
A final `--check` exit 0 is not evidence that the moved test suite is green: run the full suite.
The layout guard rejects non-literal requires unless explicitly allowed with a reason and checks
every static `path.join(__dirname, <string literals>)` target on disk. Optional dependency paths
are listed with reasons in `test/module-layout.test.js`.

Review `.ai/project.json` scopes manually: bare paths such as `db.js`, `session-cache.js` and the
glob `schedule-*.js` are not qualified documentation references and are not rewritten by this
codemod. Replace or remove stale scope entries after moves; `src/main/**/*.js` already covers the
destination contexts. This manual check is part of each move PR's configuration review.

The scanner does not read `.d.ts` files: check `import('./x')` type references in root `*.d.ts`
files (such as `session-index-writer.d.ts`) and coverage or diff-cover exclude lists by hand.

Shrink `test/fixtures/root-app-modules.json` manually after a move. Root inventory equality rejects
both new root modules and stale allow-list entries. Run the resolver and affected tests, lint, the
full suite and CI checks prescribed by the ADR. No installation or native rebuild is needed to run
the codemod. Never copy writable node_modules into a disposable test checkout.
