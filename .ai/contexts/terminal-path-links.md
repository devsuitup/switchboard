---
verified: 9df983e1 2026-11-29
covers:
  - "public/terminal-path-links.js"
  - "src/main/terminals/terminal-path-target.js"
---

# Context: terminal-path-links

**Purpose**: a path or bare filename printed in the terminal — prose, `git
status`, a stack trace, `grep -n` — is a link that opens the side panel.

## Key files

- `public/terminal-path-links.js` — matcher, cache, xterm link provider; a
  classic `<script>` also `require()`-d by its test.
- `src/main/terminals/terminal-path-target.js` — openability and session cwd,
  behind the `resolve-terminal-paths` handler in `main.js`.
- `public/terminal-manager.js` — registers the provider; a left click calls
  `openFileInPanel(sessionId, path, { line })` (`public/file-panel.js`), which
  hands both to `openTouchedPath` (`public/touched-files-view.js`); a hover
  reports the resolved path's `file://` URI, so the context menu classifies it
  like any file link. It creates the one shared resolver lazily: the file is
  also `require()`-d bare by tests, without `createTerminalPathResolver` or
  `window.api`.

## Three decisions this rests on

### A candidate is checked, and the check is "may the panel open this"

**Only a path the panel has established it can open becomes a link.** The
underline is the open already decided, which is why the matcher may be widened
and the check may not move to the click. Linking on shape and refusing on click
reads as a simplification and is the defect this is built against: it teaches
that an underline means nothing.

xterm asks for the hovered line's links, so the cost follows the pointer, not
output volume. `resolveTerminalPathTarget` answers per candidate, in order:
empty text, over 4096 characters or with a NUL is refused (`~/…` expands to
home); `stat` (missing); `isSensitivePath` on the disk-resolved path, the
file-panel IPCs' guard; directory, then not a regular file; over
`PANEL_FILE_MAX_BYTES`; a NUL in the first 4 KB, or a file the sniff cannot
read.
Any failure, no link. Nothing else filters: shape only decides what to ask, so
this check is all between scrollback text and an opened file.

The stat runs **first**: most prose candidates are not files, and it is the
cheaper refusal (measured about three times cheaper than the denylist).
Everything that exists still passes `isSensitivePath` before anything else, so
a linked path survived the same checks; only the reason differs for a path
both missing and credential-shaped.

Regular-file-ness is load-bearing: a FIFO answers `stat`, then blocks an open
until a writer appears. The sniff opens only after this check, and through
`fs.promises.open`; the panel reader opens and reads synchronously
(`readFileSync`), so a FIFO reaching it freezes the main process — no IPC, no
PTY pumped, no window response until killed. `read-file-for-panel` therefore
makes the same check itself: the two are separate resolutions of one string —
the answer is cached 30 s and the user still has to click — so the name can
become a FIFO in between, and only the reader's check protects its read.

### Relative paths resolve main-side, against the session's own cwd

The renderer sends the session id and the texts; main resolves them against
the cwd `resolveGitChangesTarget` gives, as the Changes panel does. The answer
never carries that cwd: `{ ok: true, path }`, the absolute path
`readFileForPanel` needs, or `{ ok: false, reason }`.

A remote session is refused for every text: its paths name far-host files and
this stats the local disk. So is a session whose cwd cannot be resolved — that
is not "no cwd", which would still admit absolute and `~/…` paths on the local
disk. A panel shell resolves through its owner (`resolvePanelTerminalCwd`), as
its spawn does.

### `path:line` and `path:line:col` carry the line into the panel

Once the file opens, a positive-integer line is its `tab.pendingLine`, applied
by `consumeChangesPendingLine` when the editor exists; the column is dropped.
Unified, side-by-side and plain all show the working-tree document, so the line
means the same in each: `window.cmRevealLine` (`public/codemirror-setup.js`)
takes a view or a merge view, whose editable side is `.b`, and clamps past the
end. `ViewerPanel.revealLine(n)` does the same once the bundle loads, unless
`open()` (any file, the same one too) or `destroy()` ran meanwhile.

A markdown file opens in source at the line, whatever the formatted
preference, which is not written. A link with a line to the file already in the
editor reveals it without reading again. The editor read is stricter (Touched
path rules, a path git will not open), so a few underlined paths are refused on
click; the refusal shows above the Touched list.

## What becomes a candidate

**Existence and openability are the filter, not a guess about what the writer
meant.** A token with no separator is a candidate: `README.md` in prose links
when that file is in the cwd. Extensionless names too (`Makefile`, `LICENSE`):
a list of filename-shaped extensions would be exactly that guess. Most prose
candidates have no dot; admitting them costs main-side about 40 µs per dense
hovered line, once per text while it is memoised — what including them rests
on. Accepted consequence: "we should **plan** the work" links `plan` next to a
file of that name.

Two passes over the hovered logical line:

1. **Bare** — `(?:[A-Za-z]:)?(?:SEG(?:[/\]SEG)*|(?:[/\]SEG)+)(?::\d+(?::\d+)?)?`,
   with a lookbehind refusing a start after a path character, `:`, `/` or `\`.
   A candidate followed by `://` is dropped, and a URL's path parts follow `/`,
   so the URL is left to `WebLinksAddon` (`http`/`https`) and the `linkHandler`
   (`file://`). Not all of it: after a character outside that set, such as `?`
   or `&`, a candidate starts — `https://example.test/?README.md` yields
   `README.md`, which links if that file is openable.
2. **Quoted** — the inner text of a `` ` ``, `"` or `'` span on one line, only
   when it contains a space and has no surrounding whitespace: a quote is the
   only delimiter that makes a space in a name unambiguous. Unquoted, `my file.txt`
   gives two separate candidates, `my` and `file.txt`, and each links if a file
   of that name is openable.

No component over 255 characters, what a filename component can be. Trailing
`.,;:!?)]}>'"` `` ` `` is stripped before `:line:col` is parsed: `see
/etc/hosts.` links `/etc/hosts`. At most 64 candidates per line.

Overlaps (a quoted span and the bare match inside it) are resolved **after**
the answers: the wider wins only once accepted, so prose between two
apostrophes is refused and leaves the bare link inside standing.

## The cache

A line's unknown candidates go out in **one** call, however many words it has.
`createTerminalPathResolver` memoises answers per `sessionId` + text, refusals
included, and stores the in-flight promise: a second hover while the first is
out adds nothing while the entry lasts. An entry lives 30 s from its insertion,
pending or not, and the map holds 4096; an expired or evicted entry is asked
again on the next hover. A call that rejects or returns no array is a refusal
(`unresolved`), memoised too. `forget(sessionId)` runs when a terminal is
destroyed.

### The memo evicts least-recently-used

A `Map` sheds its oldest insertion, so a hit re-inserts its entry. Without
that, once a sweep's distinct candidates pass 4096 reuse falls to zero in one
step, and a log of near-unique tokens pays full price every pass. A 1000-line
prose sweep already carries about 3200 distinct candidates, near 80 % of the
cap: the cliff is within reach of ordinary input, and re-insertion keeps the
cap from being load-bearing.

## Bounds

- **The link provider must not touch the write path.** It runs on a pointer
  event: `handleTerminalData` and the flush path never call it, which keeps
  terminal throughput unchanged by construction.
- The logical line is read from its first row for at most 24 rows; text past
  the 24th is not read.
- `resolve-terminal-paths` reads bytes but returns none, at most 64 paths a call.
- `resolveTerminalPaths` runs `resolveTerminalPathTarget` per path, async
  through `fs.promises`, in the order asked; it never holds the main process.
  Its concurrency is clamped to at least 1, not capped; this IPC call passes
  none, so it takes the default of eight in flight per batch. On a network cwd
  (sshfs, NFS) a `stat` is 5-50 ms, so 64 paths cost about 8 round-trips, not a
  frozen process. No cwd is treated as slow or skipped: there is no reliable
  local test for it.
- `isSensitivePathAsync` walks the JS and the native realpath, as the sync guard
  does (`.ai/contexts/ipc-bridge.md`, "Sensitive-path candidates"), because they
  disagree on some paths; `fs.promises.realpath` is the native one alone.

## What this does not change

`http`/`https` and the `file://` route into `openFileInPanel` keep their own
handlers. A path inside the CLI's `Read(…)` / `Edit(…)` header is a candidate
like any other. An OSC 8 hyperlink from a tool call never reaches the terminal
(its stdout is a file under the session's `tasks/`, where `/dev/tty` cannot be
opened), which is why the path in the prose has to be the link.

## Tests

`test/terminal-path-links.test.js` (matcher, link matrix, cache),
`test/terminal-path-links-wiring.test.js` (registration, left click, `forget`),
`test/terminal-path-target.test.js` (checks, order, cwd, batch),
`test/read-file-for-panel-bounds.test.js` (the reader's regular-file check),
`test/dom-file-panel-goto-line.test.js` and `test/dom-file-panel-touched.test.js`
(the line in the panel).
