---
covers:
  - ".husky/pre-commit"
  - "Taskfile.yaml"
  - "scripts/*doc*.js"
  - "scripts/check-fast.js"
  - "scripts/run-tests.js"
---

# Fast pre-commit check

`scripts/check-fast.js` is the common entry point for `task check:fast` and
the hook's fallback when Task is absent. `SKIP_TESTS` with any nonempty value
skips tests, retaining staged-JS lint in both routes. When any staged path ends
in `.md`, it first spawns `scripts/check-doc-refs.js --root <cwd>` (the whole
tree, about a second) and returns its status if nonzero; `SKIP_TESTS` does not
skip it. Reference scanning skips initial YAML front matter, retaining body
line numbers. Coverage declarations are validated by `scripts/check-docs.js --validate` in
`Taskfile.yaml` (`task check`), by the real-checkout regression in
`test/check-docs.test.js`, and by the PR docs gate. The PR gate requires a body
change in a matching owner doc for covered non-hubs, comparing the PR head with the
merge base, and prints uncovered files. The explicit `HUB_FILES` set in
`scripts/check-docs.js` and the uncovered-file fallback accept a qualifying body
change in any eligible coverage doc; ADRs, product pages, `_issues.md` and
READMEs are ineligible. A doc with a previous version, including a Git-detected
rename or copy, qualifies when its normalized whole body differs from that
version. Initial YAML front matter is stripped, CRLF is normalized to LF, and
`visible` removes JavaScript regex `\s` whitespace plus Unicode `Cc` (control)
and `Cf` (format) characters, wherever they occur. Metadata, whitespace, control
and format characters alone never count as a body change.

A doc without a previous version qualifies only if at least one nonempty
normalized body line is absent from every deleted eligible doc's body lines.
The deleted-doc set includes non-owners of the changed app file. Lines are split
on LF after stripping front matter and normalizing CRLF, then normalized with
`visible`; empty results are ignored. Splitting or merging deleted docs without
such a line does not qualify. One new visible line does, and with no deleted
docs any visible body line still qualifies. Retained docs do not participate in
this comparison. This is exact normalized-line membership, not semantic prose
comparison: reordering or repeating existing lines adds nothing, but rewrapping
text across lines can produce a qualifying line even without new words.
Root patterns must be exact paths; each file still has at most four owners.
`public/resume-guard.js` keeps the three contexts describing its decisions and
wording plus the session-restore user page as its four owners. A rename in JavaScript that breaks a doc is caught by `task check` and
the `docs-refs` CI job, not here. Rules are in
[changelog.md](../../docs/changelog.md#doc-references). `task check` and the full suite remain the required gate before a PR.

The script reads `git diff --cached --name-only --diff-filter=ACMR -z`, so
deleted paths are excluded and spaces survive. The exported pure `selectTests`
maps a supplied staged list and test-directory inventory; filesystem discovery
uses regular files in `test/`, without shell globbing. It normalizes Windows
separators, selects staged test files directly under `test/` themselves (not
nested suites such as `test/canary/`), matches a basename followed by `.` or
`-`, adds `dom-` prefixes for `public/`, and sorts/deduplicates results.
Non-JS changes select nothing; unmatched JS, `.cjs` and `.mjs` still receive
lint, with `--no-error-on-unmatched-pattern` so a staged path deleted from the
working tree does not fail the check.

ESLint and tests run using `process.execPath`, without a shell. Selected tests
run one file per process using `--test --test-concurrency=1` and a 120-second
timeout. The full runner runs most files together at up to 4 workers
(`stageOneConcurrency()` in `scripts/run-tests.js`, overridable with
`SWITCHBOARD_TEST_CONCURRENCY`); this is one file at a time. The trigger files
it isolates (`ISOLATED_FILES`, exported by `scripts/run-tests.js`:
`trigger-watcher`, `trigger-delivery` and `trigger-continuation-delivery`) run
without `--test-timeout`, as the full runner does, under a 10-minute process
cap, because they legitimately run for minutes. Git, lint, spawn and test failures fail the check. The script
checks working-tree content for the staged paths, as conventional hooks do;
it does not reconstruct partially staged blobs. Naming matches are heuristic;
required CI and `task check` cover unrelated regressions.

`--files <file> ...` bypasses Git discovery for an honest timing run, retaining
real lint and test execution and leaving files and the index untouched.
`test/check-fast.test.js` exercises mapping, orchestration, errors and wiring;
external command spawning is replaced only at its process boundary.

## Coverage ownership

`covers` records substantive documentation, not path mentions or test inventories.
ADRs, product docs, `_issues.md` and all navigation READMEs are excluded.
Patterns require a literal prefix; leading wildcards are rejected. There is no
files-per-pattern cap: validation instead limits each tracked file to four
distinct owner documents, even when a no-docs waiver is present.

The hub owner sets are deliberately narrow:

| File | Owners and substantive sections |
|---|---|
| `main.js` | ipc-bridge (IPC contracts), cli-harnesses (launching), window-frame (construction and exit) |
| `preload.js` | ipc-bridge (public surface), window-frame (exit handshake and native dialogs) |
| `public/app.js` | bg-agents (background restore), session-cache (startup and project projections), session-state (restore and lifecycle), docs/session-restore (restore behavior) |
| `public/sidebar.js` | session-cache (search and grouping), session-state (row state and lifecycle), subagent-observability (child rows), docs/session-browser (browser behavior) |
| `session-cache.js` | session-cache (index and watcher), cli-harnesses (harness folder dispatch), subagent-observability (subagent projection) |

The PR template and checker accept `- no docs: <reason>` on its own line with
the exact `no-docs` label. Replace the placeholder with a nonempty reason.

## Documentation verification stamps

Coverage front matter accepts `covers` and an optional `verified` string:
`verified: a024e9ef 2026-11-29`. The SHA is 7–40 hexadecimal characters, followed
by one space and a date in YYYY-MM-DD form. The checker validates the shape,
without resolving the SHA, so shallow CI checkouts can validate docs. Other keys
remain errors. Adding or moving a stamp never satisfies the PR gate's body-change
requirement.

`node scripts/doc-staleness.js` reports tracked coverage docs from the working
tree, using the exported `coverageMap` and `isCoverageDoc` from
`scripts/check-docs.js`. The coverage map also returns each doc's optional stamp.
The report works from the top level of the repository that contains the start
directory (`git rev-parse --show-toplevel`), so a `--repo-root` inside a
subdirectory gives the same report as the top level.
It matches the same coverage patterns against the current tracked-file
list, then passes the matching paths as literal Git pathspecs to
`git rev-list --count <verified-sha>..HEAD -- <paths>`. Each commit counts once
even if it changes several covered files or patterns overlap. Empty coverage
counts zero. Only paths in the current tracked list are counted: a commit that
touched a file since renamed counts only through the new path, and a deleted
file counts nothing, including the commit that deleted it. A doc whose only
covered files are deleted fails the shared coverage validation (`covers pattern
matches no tracked file`). Uncommitted code changes are outside the commit count.

A stamp is `unknown sha` unless it resolves to exactly one commit that is an
ancestor of `HEAD` (`git merge-base --is-ancestor`). An unmatched or ambiguous
prefix, a SHA naming an object that does not peel to a commit (a tree or a blob),
and a commit on a diverged branch all rank as `unknown sha`; an annotated tag
that points at an ancestor commit resolves to that commit.

Unstamped docs and `unknown sha` docs rank first, labelled `unstamped` and
`unknown sha`, with an unknown count rather than zero. Remaining docs sort by
descending count; ties sort by doc path. `--json` emits rows with `doc`, `stamp`,
`status` and `commitsSince` (null for unknown counts); `--limit N` selects the
first N rows, and `--repo-root <dir>` selects a checkout (default: current
directory). The exit code is zero for a report. It is nonzero (2) for invalid
arguments, malformed coverage metadata, and any Git failure other than a stamp
that does not resolve to one ancestor commit, such as a directory outside a
repository or a repository without commits. The report is advisory and does not
run in the PR gate.
The weekly procedure is in [agent-practices.md](../agent-practices.md#doc-verification-audit).
