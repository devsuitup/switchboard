---
covers:
  - ".husky/pre-commit"
  - "Taskfile.yaml"
  - "scripts/*doc*.js"
  - "scripts/check-fast.js"
  - "scripts/run-tests.js"
---

# Fast pre-commit check

`scripts/check-fast.js` serves `task check:fast` and the hook's fallback without
Task. Any nonempty `SKIP_TESTS` skips tests but retains staged-JS lint in both
routes. A staged `.md` path first runs `scripts/check-doc-refs.js --root <cwd>`
across the repository, propagating failure even with `SKIP_TESTS`. Reference
scanning skips initial YAML front matter while preserving body line numbers.
Coverage validation runs through `scripts/check-docs.js --validate` in
`Taskfile.yaml` (`task check`), the real-checkout regression in
`test/check-docs.test.js`, and the PR docs gate.

The PR gate compares head with merge base and reports uncovered files. Covered
non-hubs need a qualifying body change in a matching owner doc; `HUB_FILES` in
`scripts/check-docs.js` and uncovered files accept any eligible coverage doc.
For an existing doc, including a Git-detected rename or copy, its normalized
whole body must differ. Normalization strips initial YAML, converts CRLF to LF,
and uses `visible` to remove JavaScript regex `\s` whitespace and Unicode `Cc`
(control) / `Cf` (format) characters everywhere. Those characters or metadata
alone never qualify.

A doc without a previous version needs a nonempty normalized body line absent
from all deleted eligible docs, including non-owners; retained docs do not count.
After YAML/CRLF normalization, split on LF, apply `visible`, and ignore empty
lines. Splitting/merging deleted docs without a new line does not qualify;
reordering/repeating their lines adds nothing. One new visible line qualifies,
and without deletions any visible line qualifies.
This is exact line membership, not semantic comparison: rewrapping can qualify
without adding words.

JS-only changes that break doc references are checked by `task check` and the
`docs-refs` CI job, not the hook. See [changelog.md](../../docs/changelog.md#doc-references).
Naming-based test selection is heuristic; `task check` and the full suite remain
the required pre-PR gate, with required CI covering unrelated regressions.

Staged discovery uses `git diff --cached --name-only --diff-filter=ACMR -z`:
no deleted paths, spaces preserved. Exported pure `selectTests` maps supplied
paths and test inventory; discovery reads regular files directly in `test/`
without shell globbing. It normalizes Windows separators, selects staged direct
`test/*.test.js` files themselves (not nested suites such as `test/canary/`),
matches basenames followed by `.` or `-`, adds `dom-` for `public/`, and
sorts/deduplicates. Only `.js` selects tests; unmatched JS, `.cjs` and `.mjs`
still get lint with `--no-error-on-unmatched-pattern` for paths missing from
the working tree. Checks read working-tree content, not partially staged blobs.

ESLint and tests use `process.execPath` without a shell. The hook runs one file
per process with `--test --test-concurrency=1 --test-timeout=120000` and a
120000 ms process cap. Exported `ISOLATED_FILES` in `scripts/run-tests.js`
(`trigger-watcher`, `trigger-delivery`, `trigger-continuation-delivery`) omit
`--test-timeout` in both runners; the hook caps each at 600000 ms (10 minutes).
The full runner groups non-isolated files using `stageOneConcurrency()`:
`DEFAULT_CONCURRENCY = 4`, bounded by available CPUs unless a positive-integer
`SWITCHBOARD_TEST_CONCURRENCY` overrides it. Git, lint, spawn and test failures
fail the hook: lint/test statuses propagate, thrown errors or null statuses exit 1.

`--files <file> ...` bypasses Git discovery for timing with real lint/tests,
without changing files or the index. `test/check-fast.test.js` covers mapping,
orchestration, errors and wiring, mocking external commands at the spawn boundary.

## Coverage ownership

`covers` records substantive documentation, not path mentions or test inventories.
ADRs, product docs, `_issues.md` and all navigation READMEs are ineligible.
Patterns need literal prefixes (no leading wildcards); root patterns are exact.
There is no files-per-pattern cap, but each tracked file has at most four distinct
owner docs, even with a `no-docs` waiver. `public/resume-guard.js` retains three
contexts for its decisions/wording plus the session-restore user page as four owners.

The owner sets below are narrow. `session-cache.js` is not in `HUB_FILES`:
it requires a body change in one of its owners rather than any eligible doc.

| File | Owners and substantive sections |
|---|---|
| `main.js` | ipc-bridge (IPC contracts), cli-harnesses (launching), window-frame (construction and exit) |
| `preload.js` | ipc-bridge (public surface), window-frame (exit handshake and native dialogs) |
| `public/app.js` | bg-agents (background restore), session-cache (startup and project projections), session-state (restore and lifecycle), docs/session-restore (restore behavior) |
| `public/sidebar.js` | session-cache (search and grouping), session-state (row state and lifecycle), subagent-observability (child rows), docs/session-browser (browser behavior) |
| `session-cache.js` | session-cache (index and watcher), cli-harnesses (harness folder dispatch), subagent-observability (subagent projection) |

The PR template/checker accept `- no docs: <reason>` on its own line with the
exact `no-docs` label; replace the placeholder with a nonempty reason.

## Documentation verification stamps

Front matter accepts only `covers` and optional string `verified`, for example
`verified: a024e9ef 2026-11-29`: 7–40 hex characters, one space, YYYY-MM-DD.
The checker validates shape without resolving the SHA, including in shallow
checkouts; other keys are errors. Adding or moving a stamp alone never satisfies
the body-change gate.

`node scripts/doc-staleness.js` reads tracked coverage docs from the working tree
using exported `coverageMap` (including optional stamps) and `isCoverageDoc` from
`scripts/check-docs.js`. It is advisory and does not run in the PR gate.

- `--repo-root <dir>` defaults to cwd; `git rev-parse --show-toplevel` makes a
  subdirectory resolve to the same report as its repository root.
- Shared coverage patterns select current tracked paths as literal Git pathspecs
  for `git rev-list --count <verified-sha>..HEAD -- <paths>`. Each commit counts
  once despite multiple files/overlapping patterns; empty coverage counts zero.
  Uncommitted code changes do not count. Renamed files count only through their
  new path; deleted files contribute nothing, including their deletion commit.
  Coverage of only deleted files fails validation: `covers pattern matches no tracked file`.
- A stamp must resolve to one commit ancestor of `HEAD` (`git merge-base --is-ancestor`).
  Unmatched/ambiguous prefixes, trees/blobs and diverged commits are `unknown sha`;
  annotated tags pointing at ancestor commits resolve to those commits.
- `unstamped` and `unknown sha` rank first with unknown counts, then known counts
  descending; ties sort by doc path. `--json` emits `doc`, `stamp`, `status`,
  `commitsSince` (null when unknown); `--limit N` returns the first N rows.
- Exit 0 for a report; exit 2 for invalid arguments, malformed coverage metadata
  or Git failures, except stamps not resolving to one ancestor commit. Outside-repo
  directories and repositories without commits fail.
- Weekly procedure: [agent-practices.md](../agent-practices.md#doc-verification-audit).
