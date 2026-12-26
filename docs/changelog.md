---
covers:
  - ".github/workflows/test.yml"
  - "public/whats-new.js"
  - "scripts/check-changelog.js"
  - "scripts/check-doc-refs.js"
  - "scripts/check-docs.js"
  - "scripts/doc-refs-allow.json"
  - "src/main/app/changelog.js"
---

# Changelog

[`CHANGELOG.md`](../CHANGELOG.md) at the repository root says what changes for
a user in each release. It is the body of each GitHub release
([Releasing](releasing.md)), followed by the compare link and, when macOS was
not built, a sentence saying so, and the content of the What's new dialog
the app shows after an update.

## The file

```markdown
# Changelog

One line of introduction.

## Unreleased

### New
- …

## v0.0.85 — 2026-10-01

### New
- …
### Changed
- …
### Fixed
- …

---

Older versions: see [GitHub Releases](…).
```

- One `## Unreleased` section, then one `## vX.Y.Z — YYYY-MM-DD` section per
  version, newest first. The separator is an em dash (`—`), and the heading
  has nothing after the date.
- A beta has its own `## vX.Y.Z-beta.N — YYYY-MM-DD` section, holding what
  changed since the previous beta. When the final `vX.Y.Z` is cut, its betas'
  sections are folded into one `## vX.Y.Z — YYYY-MM-DD` section and their
  headings deleted, so the file never holds a beta beside its final
  ([Releasing](releasing.md)). `test/changelog.test.js` and the release tag
  check enforce it.
- Versions are tagged on `release/X.Y`, each branch with its own
  `## Unreleased`. After each release the release branch is merged back into
  `main` ([Branches](branching.md#port-back)), bringing its dated section;
  an entry that section contains leaves `main`'s `## Unreleased`: an entry
  that shipped from a release branch never stays there, or the next beta would
  announce it again. Before each cut, the older dated sections of the bump
  branch and the release branch must be identical, except the beta sections
  a final folds: an entry merged on `main` after a cut can land under that
  cut's heading ([Branches](branching.md#pitfalls)). A port-back adds the
  release's section to `main` and keeps `main`'s own, newer ones.
- Up to three groups per version, in this order: `### New`, `### Changed`,
  `### Fixed`. A group with no entry is left out.
- The `---` line closes the last section: the pointer to GitHub Releases below
  it belongs to no version.
- A second-level heading of any other shape makes the file unreadable to the
  app, which then shows no dialog. `test/changelog.test.js` parses the
  repository's file and fails first.
- Under `## Unreleased`, only `### New`, `### Changed` and `### Fixed` are
  allowed. `test/changelog.test.js` enforces this on the repository file in
  CI's test job using `parseChangelog(text, { strict: true })`, rejecting
  headings such as `### Added`. The app and release-note extraction use the
  default lenient parser: unknown third-level Unreleased headings do not hide
  released sections or prevent the What's new dialog from opening.
  Historical version bodies and text after the closing rule retain their
  existing interpretation.

## Writing an entry

Every PR that changes what a user sees or can do adds its entry under
`## Unreleased`, in the group it belongs to.

- One or two plain sentences, on what the user sees or can now do, not on the
  code that does it.
- A backport to a release branch carries the same entry, under that branch's
  `## Unreleased`; `main` keeps its own until the release is ported back.
- Two open PRs that both add an entry conflict on `CHANGELOG.md`: merge
  `origin/main` into the later one and keep both entries.
- The PR or issue ref at the end: `(#338)`, or `(#337, #343)`.
- If the change needs a caveat or an action from the user, say it in one
  sentence.
- Leave out tests, CI, refactors, docs-only changes and internals.
- The renderer reads bold (`**…**`), inline code (`` `…` ``) and `https`
  links (`[text](https://…)`). Anything else, HTML included, shows as the
  text it is.

## The CI check

The `changelog` job of `.github/workflows/test.yml` runs on every pull request.
It is a required check of the `main-protection` and `release-protection`
rulesets, so a PR to `main` or `release/*` that it fails cannot be merged. It fails when the PR changes app code and not
`CHANGELOG.md`. App code is what electron-builder ships: the `*.js` files at
the root (`eslint.config.js` excepted), `public/`, `workers/`, `src/` and
`scripts/claude-sandbox.sh`.

The PR is judged on its whole diff: `git diff <base>...<head>`, from the PR's
base SHA to its head SHA through their merge base, so every commit of the PR
counts and changes merged in from its base branch (`main` or `release/X.Y`) do not.

A PR whose app change users do not see (a refactor, a log line) takes the
`no-changelog` label instead. The script reads the labels through `gh api`
when it runs, not from the event that started the job: after adding the label,
re-run the failed job (`gh run rerun <run-id> --repo devsuitup/switchboard --failed`, or **Re-run failed
jobs** on the checks page).

The YAML only invokes `scripts/check-changelog.js`:

```bash
node scripts/check-changelog.js --base <sha> --head <sha> --repo <owner/name> --pr <number>
node scripts/check-changelog.js --base <sha> --head <sha> --labels '["no-changelog"]'
```

It exits 0 when the check passes, 1 when it fails, and 2 on missing arguments
or when git or gh cannot answer. `test/check-changelog.test.js` runs it end to
end on a temporary repository.

## Documentation in the same PR

Every PR that changes behaviour updates the affected user documentation in
`docs/` (or `README.md`) and agent documentation in `.ai/contexts/` in that
same PR. Name the files in the PR body's Docs section. If either category
needs no update, explain why. If neither needs an update, write
`- no docs: <reason>` on its own line and apply the `no-docs` label. The PR template also asks
for the summary, changelog entry or `no-changelog` waiver, and test results.

The PR-only `docs` job in `.github/workflows/test.yml` invokes
`scripts/check-docs.js`. It shares the changelog check's app path classification:
root JavaScript except `eslint.config.js`, `src/`, `public/`, `workers/`,
and `scripts/claude-sandbox.sh`.

Each eligible agent context and user page documenting code declares YAML front
matter at the start of the file. For example:

```yaml
---
covers:
  - "src/main/changes/git-changes*.js"
  - "public/file-panel.js"
---
```

Paths are relative to the repository root and use forward slashes. A single
star matches within one path segment; a double-star segment matches zero or
more directories (or any remaining path when last). Quote globs. Exact paths
are preferred where the whole directory is not documented. The only metadata
key is `covers`, an array of strings; unknown keys, malformed YAML, absolute
paths, parent traversal and patterns matching no tracked file fail the check.
Every eligible `.ai/contexts/*.md` must declare it. `covers` means the page
documents the file: retain files with a substantive section explaining their
behavior, contracts or invariants. A path mention, test list or cross-reference
is insufficient. ADRs (`docs/decisions/`), product vocabulary (`docs/product/`),
`.ai/contexts/_issues.md` and navigation READMEs carry no `covers`; the map
ignores those pages, including every `README.md`.

A pattern needs a literal directory or filename prefix: a leading `**`,
`*.js` or `*/app.js` is invalid; `src/main/projects/project-delete*.js` is
valid. Root-level patterns without `/` must be exact paths: `s*` and
`main*.js` are invalid. There is no files-per-pattern limit. Instead, each tracked file may have
at most four covering documents, counting a document once even if its patterns
overlap. A fifth owner is a validation error, including for non-app files.
Choose a small owner set for hub files; do not add every context that cites them.

The checker explicitly declares seven hubs: `main.js`, `preload.js`,
`public/app.js`, `public/file-panel.js`, `public/style.css`, `public/sidebar.js`
and `public/index.html`. A changed hub accepts a body change in any eligible
coverage doc, even one that does not declare that hub in `covers`. Its own
owners are needed only if no other eligible coverage body changed; an owner
still needs a body change. This exception does not extend to other files in
the same PR.

For each changed non-hub app file covered by a doc, at least one changed doc
must cover that file and change its body outside the initial YAML front matter.
The PR head document is compared with its merge-base version, using Git objects
for both snapshots; prose present only in the merge checkout cannot count.
Whitespace-only edits (including blank lines and CRLF/LF changes) do not count.
A new doc needs non-whitespace body content. Changing only metadata does not
satisfy the rule. If several docs cover a file, one is sufficient mechanically.
A deleted doc cannot count.
Non-hub app files with no covering doc retain a fallback: any changed eligible
coverage Markdown doc under `docs/` or `.ai/contexts/`. ADRs, product pages,
`_issues.md` and every `README.md` are excluded here too. The check prints all
uncovered app files and their count, including on success; this inventory is
advisory.
`CHANGELOG.md` and `.ai/shared-guidelines.md` alone do not satisfy the gate.
Non-app changes need no doc update, but their coverage metadata is validated.

The exact `no-docs` label waives the update requirement only with a nonempty
`no docs: <reason>` line in the PR body, optionally preceded by a Markdown
list marker (`-`, `*` or `+`), replacing the placeholder with the reason. It does not waive invalid coverage metadata. The checker reads the
whole merge-base PR diff with renames disabled, current labels and current
body through `gh api`. Re-run the job after adding the label or editing the
reason. This waiver is independent of `no-changelog`.

```bash
node scripts/check-docs.js --base <sha> --head <sha> --repo <owner/name> --pr <number>
node scripts/check-docs.js --validate
node scripts/check-docs.js --base <sha> --head <sha> --labels '["no-docs"]' --body '- no docs: internal refactor'
```

Validation runs in the docs gate and locally through `task check`
(`node scripts/check-docs.js --validate`, without PR metadata).
`test/check-docs.test.js` also validates the real checkout declarations. It uses the existing js-yaml development
dependency; the CI job installs locked dependencies with lifecycle scripts
disabled. It reads tracked, existing Markdown files from the checkout.
Exit codes are 0 for a pass, 1 for missing docs or invalid coverage metadata,
and 2 for invalid arguments, labels or a git/gh/read failure.
`test/check-docs.test.js` covers the rule and CLI wiring using the shipped
module and injected command/filesystem boundaries. Reviewers still check that
the docs touched describe what this PR changes: file coverage cannot prove
prose quality, and does not require both doc categories mechanically.
Repository label creation and required-check settings are separate.

## Doc references

`scripts/check-doc-refs.js` checks that what the documentation cites still
exists. It reads `docs/**/*.md`, `.ai/**/*.md` and `README.md` from the working
tree (tracked plus untracked, not ignored, files), skipping fenced code blocks and initial YAML front matter while preserving body line numbers.
It runs as the blocking `docs-refs` job in `.github/workflows/test.yml` on every
PR and push, at the end of `task check`, and in the pre-commit fast check when a
Markdown file is staged.

```bash
node scripts/check-doc-refs.js [--root <dir>] [--allow <file>]
```

It exits 0 when every reference holds, 1 when one fails or the allow-list has an
error, and 2 on invalid arguments or an unreadable allow-list. Each failure is
printed as `doc:line: category: ref — reason`, then a count per category.

| Category | What is checked |
|---|---|
| `path` | A relative Markdown link or reference definition (`[x](../public/app.js)`, `[x]: path`) resolves from the doc's directory to a file or a directory, the repository root included (`[repository](../)`); a leading `/` means the repository root; URLs and `mailto:` are skipped. A backticked path that contains a `/` resolves from the repository root, from the doc's directory, or as the tail of a repository path; it is only treated as a repository path when its first segment exists there, so a branch name such as `test/<topic>` fails and goes to the allow-list. A backticked bare filename with a known extension (`.js`, `.cjs`, `.mjs`, `.ts`, `.json`, `.md`, `.yml`, `.yaml`, `.sh`, `.ps1`, `.css`, `.html`) must be the name of a repository file, at the root, in the doc's directory or anywhere in the tree; a file outside the repository (a file in the CLI's home directory, a library) goes to the allow-list. `./` and `../` paths resolve from the doc's directory or as a tail; without a known extension such a path is taken for a require specifier and skipped when it resolves nowhere |
| `line` | `` `path:N` ``, `` `path:A-B` `` and links ending in `#LN` or `#LA-LB`: the file exists and has at least that many lines |
| `anchor` | `[x](file.md#slug)` and `[x](#slug)`: the target Markdown file has a heading with that slug, or an `<a id>`/`<a name>` anchor. Slugs follow GitHub: the heading's rendered text (code spans kept literally, link text kept, emphasis markers, HTML tags and images dropped, HTML entities decoded), lower-cased, punctuation dropped except `-` and `_`, spaces to hyphens; a slug already taken gets `-1`, `-2`…, so headings `Twice`, `Twice`, `Twice-1` give `twice`, `twice-1`, `twice-1-1` |
| `symbol` | A backticked identifier (`name`, `a.b`, `name()`) written directly before ``in `file` `` or ``(`file` ``, directly after `` `file` `` with only a space between, or in a comma list right after a parenthesised path (`` (`public/app.js`, `a`, `b`) ``, the path containing a `/`): the last segment of the identifier occurs as a whole word in that file |
| `setting` | `` `settings.<key>` ``, and every backticked identifier in a table column headed `Key` in a doc that cites `setting-defaults.js`, with or without outer pipes: the key exists in `SETTING_DEFAULTS` (`public/setting-defaults.js`) |

It does not check: bare names without a known extension, paths starting with
`~`, `/` or `$`, paths with spaces, placeholders or globs (`<id>`, `*`),
anything inside fenced code, links inside inline code, anchors into
non-Markdown files other than `#L`, an identifier and file split across two
sentences, and a comma list after a bare filename. A bare filename passes when
any repository file has that name, so a deleted file whose name survives
elsewhere in the tree (a homonym in another directory) is not caught; cite the
path with its directory to have it checked exactly. Where a rule would fail on a
correct reference, it is narrowed; a reference that is correct but points
outside the repository is allow-listed instead.

**Prefer symbol references to line numbers.** Write `` `fooBar()` in
`public/app.js` `` rather than `` `public/app.js:120` ``: the symbol check
follows the code through edits, while a line number only fails once the file
gets shorter than it, and points at the wrong place long before that.

### Exceptions

`scripts/doc-refs-allow.json` lists the true exceptions: paths created at run
time (the CLI's agent worktrees), generated bundles, examples, paths inside an
installed build, and the target layout an ADR plans. Each entry is
`{ "doc": "<path>", "ref": "<ref as printed>", "reason": "<why>" }`, all three
non-empty, and suppresses that ref on every line of that doc. A ref of
`<category>:*` covers every failure of one category in that doc; use it only for
a record pinned to a past commit, such as an ADR's measured line numbers. An
entry that suppresses nothing is itself an error, so the list shrinks when the
doc is fixed. Fix the doc to match the code; never change the code to match the
doc, and never add an entry for a reference that is simply wrong.
`test/check-doc-refs.test.js` covers each rule, the allow-list and the wiring.

## What's new in the app

On startup the renderer asks the main process (`whats-new-startup`), which
compares `app.getVersion()` with the `lastSeenVersion` stored in the global
settings (default `null`, in `public/setting-defaults.js`):

| Stored `lastSeenVersion` | What happens |
|---|---|
| none, or not an `X.Y.Z` or `X.Y.Z-beta.N` version, on a fresh install | No dialog; the running version is recorded |
| none, or not an `X.Y.Z` or `X.Y.Z-beta.N` version, on an existing install | As if the stored version were `0.0.84` (`VERSION_BEFORE_WHATS_NEW` in `changelog.js`), the last release without the dialog, which never recorded one |
| the running version or a later one | No dialog |
| an earlier version | The dialog lists every section after the stored version, up to the running one, newest first, skipped versions included. The running version is recorded when the dialog closes |
| an earlier version, but no section in that range | No dialog; the running version is recorded |

Versions compare numerically, part by part: `0.0.100` is after `0.0.99`. A
beta comes after the previous final and before its own: `0.0.109` <
`0.1.0-beta.1` < `0.1.0-beta.10` < `0.1.0`. A beta install updated to the
final is therefore shown the final section, which repeats what its betas
said. No other pre-release form (`-rc.1`, `-beta`) is a version here.

An install is existing when, as `main.js` loads and before this run writes
anything, the database already holds a `global` settings row or the
initial-scan marker (`INSTALL_PREDATES_LAUNCH`). A previous run leaves at least
one of them: `global` is written whenever the window is moved, resized or
closed, and the marker once the first index of `~/.claude/projects` completes.
A fresh install has a database created by this launch, which holds neither.

`CHANGELOG.md` is read main-side from the app's own directory, inside
`app.asar` in a packaged build (it is in `build.files` in `package.json`), so
the dialog needs no network. If the file is missing or cannot be parsed, the
app shows nothing, logs a `[whats-new]` warning to the main log, and records
nothing, so the next start tries again.

**Help → What's new** shows the running version's section. With no section
for that version (a build from an unreleased branch), it logs the same warning
and shows nothing.

The dialog (`public/whats-new.js`) closes on its × button, on Escape and on a
click outside it. A link opens in the system browser. The markdown is rendered
by a parser of the subset above that escapes every piece of text with
`escapeHtml`, and makes a link only of an `http` or `https` URL with no quote
or angle bracket in it.
