---
covers:
  - "file-lists-worker-client.js"
  - "file-lists.js"
  - "public/memory-workfiles-view.js"
  - "public/viewer-panel.js"
  - "scan-md-files.js"
  - "workers/file-lists-query.js"
---

# Agent Files and session files

The Agent Files sidebar tab lists instruction and memory files and opens them
in a CodeMirror editor in the main area. Its list is read when the tab is clicked.

## Agent Files

The **Agent Files** tab (brain icon) lists Markdown files, grouped by where
they live:

- **Global**: every `.md` file directly in `~/.claude/` — `CLAUDE.md` among
  them.
- **Per project**, for each project in `~/.claude/projects/`:
  - the `.md` files directly in `~/.claude/projects/<folder>/` and in its
    `memory/` directory (Claude Code's auto-memory, `MEMORY.md` and the files
    it indexes);
  - `CLAUDE.md`, `GEMINI.md` and `agents.md` at the project root;
  - the `.md` files directly in `<project>/.claude/` and
    `<project>/.claude/commands/`.

No directory is scanned recursively. Archived and deleted projects are left out.
This listing scans Claude instruction locations, not `$CODEX_HOME`. The
project-root file is looked up by the literal name `agents.md`. On a
case-sensitive filesystem (Linux by default), uppercase `AGENTS.md` is not
listed; on Windows and on default (case-insensitive) macOS volumes it is.

Project command files named `schedule-*.md` are managed in the
[Schedules tab](schedules.md), which is on by default, and are left out of
Agent Files and its search results. With **Schedules tab** turned off in Global
Settings (possible this release only), they stay here with **Run now** and the
editor. The filename match is case-sensitive; other Markdown files remain here.

The editor offers:

- Markdown highlighting, and a preview toggle that renders the document (the
  choice is remembered);
- **Copy path** and **Copy content**;
- **Open in default app** and **Reveal in folder**, for local files;
- a word-wrap toggle;
- `Ctrl+F` / `Cmd+F` to find, `Ctrl+G` / `Cmd+G` to go to a line;
- **Save**, or `Ctrl+S` / `Cmd+S`;
- a reload when the file changes on disk.

**Open in default app** opens the saved file without saving your current edits.
It is available for Markdown, plain text, logs, JSON/JSONL, CSV/TSV, PDF and
PNG/JPEG/GIF/WebP/BMP images. Other file types, including scripts and executables,
offer **Reveal in folder** only. Both actions also appear in local Touched file
viewers, including `.work-files` documents opened through terminal paths, and
in the Activity trace viewer. Remote files and virtual content have neither.
If the operating system cannot perform the action, a dialog reports the failure.

Markdown previews render fenced `mermaid` blocks as diagrams, including in the
Touched/Changes editor. Invalid diagrams keep their source visible with an inline
error. Mermaid renders in a separate off-screen document. During each serialized
render, a DOM guard resolves `document.getElementById` only inside that render's
scratch container and SVG; page elements are inaccessible
even if Mermaid preprocesses the source differently. The original DOM methods are
restored in `finally`, including after a thrown or rejected render. Mermaid's
temporary body selections stay inside the scratch, including layout containers.
The main interface's DOM lookups and notifications continue normally.
The source filter refuses HTML-style tag openers, numeric/angle entities
(`&#…` or `&lt;`), `img:`/`icon:` properties, and any case-insensitive
`\bdetails[ \t]+[^\n:;]+[:;]` match in any checked source form when any checked
form also matches `/sequenceDiagram/i` (including participant names with
spaces). The forms are the raw source, the raw source with Mermaid 12.1.0's
directive pattern removed, and the source with leading frontmatter stripped
by `/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/` before removing directives.
An additional form normalizes CR/CRLF to LF and strips frontmatter with
`/^([^\S\n]*)---[^\S\n]*\n[\s\S]*?\n\1---[^\S\n]*(?:\n|$)/` before removing
directives, covering indented fences, trailing whitespace and BOM indentation.
This `details` regex is a cheap pre-check; the DOM guard provides the protection.
The two matches may come from different forms; no statement boundaries are modelled.
This deliberately also refuses sequence labels such as “See details X:” and
non-sequence diagrams mentioning “sequenceDiagram” and containing “details X:”.
The filter also refuses `@import`,
`url(…)` and `image-set(…)`. Paired `<<…>>` annotations containing no angle
brackets, newline or `=` are exempt from the tag-opener check; spaces and hyphens
are allowed, but `<<img src=x>>` is refused. Entity and resource checks still
inspect the original source, including annotation contents. Ordinary “See details
below” text, Windows paths and `x<y` labels are allowed. Sequence `link`/`links`
statements do not read page elements and remain allowed. SVG output also drops
scripts, event handlers, embedded HTML, images, animations, non-fragment links,
resource attributes and CSS containing external resources or escapes.

## Session files

The per-project Work Files tab has been removed. `.work-files/` remains a
scratch directory for session notes, plans and agent reports; its files stay
on disk. Open files a session touched from **Touched**, or click a path in
terminal output. These paths open the file panel with its usual read/write
and path checks. Agent Files retains its own instruction and memory listing;
it does not recursively list `.work-files/`.

## Search

Agent Files searches the listed agent files — see
[Session browser](session-browser.md#search).
