# Working practices for AI agents

Distilled, portable practices for any AI agent (Claude Code or otherwise) working in this
repo. Cross-references [shared-guidelines.md](shared-guidelines.md) rather than repeating
it — see that file for worktree isolation (§3), no `Co-Authored-By` (§5), and not touching the
live app while a session is mid-run (§1, §2, §6).

## 1. Never simulate behavior that did not happen

A functional framing implying a step occurred requires that step to have actually occurred.
Never describe a test run, a check, or a fix that wasn't executed. If a command fails, report
the failure verbatim — don't paraphrase it into something that reads as success.

## 2. HANDOFF — how agents report results

Any sub-agent or automated task ends its final message with a structured block:

```text
---HANDOFF---
skill: <name | none>
outcome: PASS | FAIL | PARTIAL | REWORK
- What was done/changed (cite files when relevant)
- Key decisions and why
- What remains / blockers / next steps
---
```

- `skill:` and `outcome:` are the first two lines, always present, machine-parseable.
- 3-5 bullets, ≤150 words total. Be specific — no "made progress on X".
- **Out-of-scope discoveries go in the HANDOFF as a note, not as a fix.** Don't scope-creep a
  task because you spotted something else wrong nearby.

### Final-message contract

Whoever dispatches an agent only sees that agent's **last message**. Earlier messages
(intermediate findings, a verification run, a report) are not reliably visible to the caller.
Consequences:

- The HANDOFF block must be in the FINAL message, after any verification step — not before it.
- A long-form deliverable (a review, a research writeup) gets **written to a file** under
  `.work-files/<topic>/` and the path is cited in the HANDOFF; the HANDOFF itself stays short.
- **If the task ends in a commit + push, the push is the terminal action** — run it, then
  confirm with `git log origin/<branch> --oneline -1` that the remote head advanced, and only
  then emit the HANDOFF. Never end on a sub-step (e.g. a formatting/lint pass) that leaves the
  push undone — that sub-step's own output would become the final message instead.

## 3. Review loop before shipping

A change ships once an implementer ↔ reviewer loop has converged: the reviewer has nothing
left to flag (no unresolved correctness findings), not just "looks fine on a skim". A reviewer
verifies claims with **executed evidence** — actually running the command, the test, the
`git log`/`git show`/`wc -l` check — rather than re-reading the diff and trusting the prose.
Findings get fixed, then re-reviewed, until the loop is clean.

Review checklist:

- the docs touched describe what this PR changes

## 4. Shell pitfalls in an agent harness

Commands that read fine to a human can silently misbehave or get blocked in an agent
execution environment. Rules of thumb:

- **No heredocs** (`<< EOF`) — treat multi-line content as data to write to a file, not to
  inline into a shell command.
- **No `cd <path> && git ...`** — a permission guard cannot resolve a relative operand after
  a `cd`, so the command waits on a human. Use `git -C <absolute path> ...` and absolute
  operands instead (the form this workstation's harness guard asks for). `git -C` on a
  directory that is not a registered worktree acts on the enclosing checkout: check
  `git worktree list` first.
- **Avoid shell loops** (`for`/`while`/`until`) in a single command — prefer separate
  commands, or `xargs` for a single-command iteration.
- **Parse JSON with the tool's own filter or with node**, not inline
  `python3 -c "import json; ..."` — `gh ... --jq '<expr>'` covers GitHub output. `jq` is not
  installed on every host (it is absent from the Windows workstation), and a pipe into a
  missing `jq` fails quietly.
- **Use `.work-files/`, not `/tmp/`, for scratch files** — it's gitignored, project-scoped scratch space. Open reports through Touched or terminal path links.
- **No `sleep N && command` to wait for background work** — if a task runs in the background,
  react to its completion signal; don't poll with a fixed sleep.
- **`test/trigger-watcher.test.js` flaking under load is a known, tolerated pattern, not a
  regression to chase** — it uses real timers and real `fs.watch`; `npm test` already runs it,
  with `test/trigger-delivery.test.js` and `test/trigger-continuation-delivery.test.js`,
  serially and after everything else (`ISOLATED_FILES` in `scripts/run-tests.js`; see
  `.ai/contexts/trigger-watcher.md`, "Timing tests and host load"). If it still fails under a genuinely loaded machine, rerun with
  `SWITCHBOARD_TEST_TIME_SCALE=<n> node --test test/trigger-watcher.test.js` (env, default 1)
  before assuming the code broke.

## 5. Test concurrency

`npm test` runs stage 1 at **4 parallel workers**, not at node's default of
`os.availableParallelism()`. On a 14-core workstation that default means a
dozen-plus test processes at once, which saturates the machine the developer is
using and starves `test/trigger-watcher.test.js`, whose wall-clock budgets are
the suite's most contention-sensitive assertions.

Override it when you want the machine's full width:

```bash
SWITCHBOARD_TEST_CONCURRENCY=12 npm test
```

A value that is not a positive integer is ignored with a message on stderr, and
the cap applies. The default cap is also bounded by what the machine actually
has, so a 2-core CI runner still gets 2; a valid explicit value is used as given,
unclamped (`stageOneConcurrency()` in `scripts/run-tests.js`).

When several agents run the suite at once, cap the whole process tree instead —
`taskset -c 0-3 npm test` on Linux, which node's `availableParallelism()`
honours, so it reduces the number of workers rather than crowding them onto
fewer cores. Windows has no `taskset`: set `SWITCHBOARD_TEST_CONCURRENCY`
explicitly there (for example `1`).

## 6. Memory / notes hygiene

Any saved note, memory, or prior observation is a **point-in-time snapshot**, not live state.
Before citing something more than about a week old as a current fact — a file's line count, a
commit range, a "this is safe" claim — re-verify it against the actual repo (read the file, run
the check). If it's stale, correct or delete it in the same pass rather than repeating it.

## 7. Scope discipline

Fix exactly what was asked. When a task names N specific findings, apply N fixes — no
unrelated cleanup, no rewriting adjacent prose "while you're in there". If you notice something
else that's wrong, say so in the HANDOFF; don't fix it silently.

## Doc verification audit

Every week, an agent runs `node scripts/doc-staleness.js --limit 3` from the
repository root and audits the listed docs against the current main commit.
For each doc, inventory every statement as TRUE, FALSE or UNVERIFIABLE.
Trace the whole flow, including callers and downstream effects, before calling
a statement false. Describe current behaviour only; do not add historical notes.

Search existing issues first with `gh issue list --repo devsuitup/switchboard --state all --search "<statement>"`.
Open one issue per wrong statement with `gh issue create --repo devsuitup/switchboard`,
or reuse the matching issue. Include the statement, the code evidence and the
correct current behaviour. An UNVERIFIABLE statement needs evidence or corrected
wording before the doc can be marked verified.

Once every statement is verified or corrected, open a PR limited to the necessary
doc fixes and advancing `verified: <sha> <YYYY-MM-DD>` in front matter. Use the
main commit actually checked and its commit date, not the future PR commit.
Keep unrelated docs unstamped. If the doc is already correct, change only its
stamp. Have the other engine cross-review the audit and corrections (Claude for
Codex work, Codex for Claude work). Repeat weekly, independently of releases.
