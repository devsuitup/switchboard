---
covers:
  - ".husky/pre-commit"
  - "Taskfile.yaml"
  - "scripts/check-doc-refs.js"
  - "scripts/check-docs.js"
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
line numbers. Coverage declarations are validated by the separate PR docs gate
(`scripts/check-docs.js`), which requires a changed matching doc for covered app
files and prints uncovered files. A rename in JavaScript that breaks a doc is caught by `task check` and
the `docs-refs` CI job, not here. Rules are in
[changelog.md](../../docs/changelog.md#doc-references). `task check` and the full
suite runner remain unchanged and are the required gate before a PR.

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
