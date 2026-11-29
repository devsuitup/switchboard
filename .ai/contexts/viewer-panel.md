---
verified: 8d7792bc 2026-11-29
covers:
  - "file-lists-worker-client.js"
  - "file-lists.js"
  - "public/codemirror-setup.js"
  - "public/file-panel.js"
  - "public/mermaid-setup.js"
  - "public/message-search.js"
  - "public/viewer-panel.js"
  - "public/viewer-toolbar.js"
  - "src/main/app/unsaved-guard.js"
  - "src/main/files/panel-image.js"
  - "viewer-file-watch.js"
  - "viewer-save-guard.js"
  - "workers/file-lists-query.js"
---

# Context: viewer-panel

**Purpose**: `ViewerPanel` is the reusable CodeMirror file viewer with a configurable toolbar. It has **2 call sites**: `memoryPanel` (Agent Files tab) in `public/app.js` and the Activity trace viewer in `public/activity-trace-panel.js`. The file panel does not use it: a file opened there goes to the Touched editor (`.ai/contexts/touched-files.md`). It is read-only or savable, and it watches its file on disk: a clean buffer reloads on an external change, a dirty one is never replaced without asking. This context also covers the file panel's shared save, unsaved-edits and diff-open rules, the Markdown preview (frontmatter, Mermaid), the Memory list worker and the transcript viewer's search.

## Key files

| File | Role |
|---|---|
| `public/viewer-panel.js` | The `ViewerPanel` class: CodeMirror state, toolbar wiring, file watch lifecycle, save/format/delete. |
| `public/viewer-toolbar.js` | Pure factory `createViewerToolbar(opts)`: builds the toolbar DOM and returns its API, no state of its own. Also `createViewerFileActions` ("Local file actions"), `renderMarkdownPreview` (frontmatter, Mermaid) and `setViewerPath`. |
| `viewer-file-watch.js` | Main-side `createViewerWatchRegistry` / `watchFileForViewer` behind the `watch-file` IPC — "Watching the file". |
| `viewer-save-guard.js` | Main-side `createMainPanelSaves` (the `save-memory` and `save-file-for-panel` handlers, with the path checks from `src/main/shared/ipc-path-validator.js`), the `createPanelSaveHandlers` it builds on, and `refuseIfMoved` — "Saving over a file that moved". |

## Public surface

```js
const panel = new ViewerPanel(container, {
  copyPath: bool,         // copy-path button
  copyContent: bool,      // copy-content button
  openExternal: bool,     // open allowlisted local documents in the default app
  revealInFolder: bool,   // reveal a local file in its folder
  language: 'markdown' | 'auto',  // 'auto' = createEditableViewer, else createPlanEditor
  storageKey: string,     // localStorage key for preview-mode persistence
  format: bool,           // JSON/JSONL prettify button (hidden for other files)
  onSave: async (filePath, content, expected) => result,  // Save button; expected is required, see "Saving over a file that moved"
  onDelete: async (filePath) => result,         // Delete button (asks appConfirm first)
  onClose: () => void,    // Close button
});

panel.open(title, filePath, content);  // load a file; a fourth `restore` argument is internal ("Snapshots and save tokens")
panel.getContent();                    // current editor content
panel.destroy();                       // tear down (rare; open() replaces)
```

## Toolbar buttons (visibility rules)

| Button | Shown when |
|---|---|
| `previewBtn` | `opts.preview` (always passed by `ViewerPanel`) and the path ends in `.md`/`.mdx` |
| `wrapBtn` | always (on by default for Markdown, off otherwise) |
| `gotoLineBtn` | always |
| `formatBtn` | `opts.format` and the path ends in `.json`/`.jsonl` |
| `deleteBtn` / `saveBtn` / `closeBtn` | `opts.onDelete` / `opts.onSave` / `opts.onClose` provided |
| `copyPathBtn` / `copyContentBtn` | `opts.copyPath` / `opts.copyContent` |
| `openExternalBtn` | `opts.openExternal`, a local absolute path and an allowlisted extension |
| `revealInFolderBtn` | `opts.revealInFolder` and a local absolute path |

The factory builds every configured button up front; `open()` toggles visibility by extension.

## Local file actions (#1203)

- Memory and Activity trace opt into both actions through `ViewerPanel` options. `createViewerFileActions` in `viewer-toolbar.js` gives the same controls to the Touched/Changes editor, including `.work-files` documents opened from a terminal link and local image previews.
- `setPath` updates the target when the displayed file changes. Before a path is set, and for virtual content, both buttons are hidden and disabled. The file panel passes no path for remote, loading, unreadable or non-file diff content.
- The actions operate on the saved disk file: neither saves nor replaces the editor buffer.
- A Changes row uses the already validated `path` that `readChangesFile` returns with the content pair, stored as `tab.localFilePath`. The renderer never rebuilds a disk path from the row, and the relative-path save/watch contracts are unchanged. A refresh recovers that path before the dirty-buffer early return, so a restored stash keeps both actions without saving or replacing the draft. Touched uses its `absolutePath`.
- **Open** always calls `openPath(path, {viewer: true})`; the main-process guards are authoritative. Main resolves the native realpath, requires a regular file, checks both the requested and the real extension and both against `isSensitivePath`, and opens the real path. On Windows a colon after the drive prefix (an alternate data stream) and any validation error refuse.
- **Allowlist**: PNG/JPG/JPEG/GIF/WebP/BMP/PDF, MD/MDX/TXT/LOG/JSON/JSONL/CSV/TSV. `SYSTEM_VIEWER_EXTENSIONS` in `src/main/files/panel-image.js` is the source; it is mirrored in the toolbar (`VIEWER_OPEN_EXTENSIONS`) and the Touched refusal fallback, and tests compare both copies to it. Every other extension, executables and scripts included, keeps Open hidden and disabled. Matching is case-insensitive and does not strip trailing dots or spaces.
- **Reveal** calls `showItemInFolder` after its path, Git-metadata, sensitive-path and regular-file checks.
- Both actions report an IPC refusal or failure through `appAlert`.
- A hidden button also gets an explicit `display: none`, because the shared `.icon-btn` display rule overrides the browser's `hidden` default.

Tests: `test/viewer-file-actions.test.js` (shipped renderer, both viewer call sites, path changes, dirty buffers, remote content, image previews, failures, computed visibility with the shipped CSS); `test/panel-image.test.js` runs the `open-path` and `show-item-in-folder` handlers extracted from `main.js` with a stubbed shell, including Windows executable extensions, mixed case and trailing dots/spaces. Neither launches Electron or an external application. Ported from Ali Basiri's upstream doctly/switchboard commit `5433e95b` and PR #105.

## Invariants

- **`open()` is the entry point, not the constructor.** The constructor creates an empty editor; `open()` puts content in. Opening again on the same instance reuses the CodeMirror view: `_setDocument` dispatches a whole-document change, then resets the undo history ("Undo").
- **File watch lifecycle**: each `open()` unwatches the previous path, then watches the new one. `destroy()` unwatches but is rarely called. **A new `ViewerPanel` built without destroying the old one keeps both watchers, and both `onFileChanged` listeners, alive.**
- **`format` is a renderer-only transform**: it changes the editor's document and writes nothing. Saving is separate.
- **Clipboard**: `ViewerPanel`'s copy-path and copy-content buttons still call `navigator.clipboard.writeText`. A new copy action uses `window.api.writeClipboard` (the main-process `clipboard-write-text` IPC), because the renderer clipboard is gated on focus/user activation and unreliable on Linux/Wayland.
- **Every markdown→`innerHTML` sink must sanitize marked's output with DOMPurify.** `marked` does not filter URL schemes, so Markdown links and images can carry `javascript:` URLs. `renderMarkdownPreview` in `viewer-toolbar.js` owns file preview rendering: the viewer toggle, `ViewerPanel._replaceContent` and the Changes diff preview all call it, and it sanitizes the escaped metadata header together with the parsed body. Transcript rendering in `jsonl-viewer.js` sanitizes independently; without DOMPurify it falls back to escaped plain text.

## Markdown frontmatter

- `renderMarkdownPreview` recognizes frontmatter only when an exact `---` line starts the file (optionally after a BOM) and an exact `---` or `...` line closes it; LF and CRLF both work. Incomplete blocks and delimiters elsewhere render as ordinary Markdown. The source document is never changed.
- The dependency-free parser (`parsePreviewFrontmatter`) accepts plain keys, plain and quoted strings, scalar inline/block lists, simple nested maps (up to 20 levels), comments, and literal/folded block strings with default or strip chomping. A folded block with more-indented text falls back to raw YAML. Values stay display text: no type construction, tags, anchors or aliases.
- Unsupported syntax, invalid indentation, duplicate keys and malformed quotes show the entire raw block in an escaped `<pre>` above the body. A block holding only comments and blank lines shows the same way, so text between two `---` lines never disappears.
- Brackets and braces are refused only inside inline lists; a plain value may contain them, and a block list may sit at its key's own indent.
- Rendering: name and title emphasized, description as a lead, other fields a two-column definition list; scalar lists comma-separated; validated nested maps as indented YAML. Every key and value goes through `escapeHtml` before the whole preview is sanitized. Styles use the existing surface, border, accent and muted-text variables, so both themes work.

Test: `test/viewer-frontmatter.test.js` evaluates the shipped renderer scripts with filenames in `test/dom-setup.js`'s jsdom context, with real marked/DOMPurify. It checks rendering, detection boundaries, fallback, escaping and the viewer toggle/refresh paths, and that the editor keeps the complete source.

## Saving over a file that moved

**One rule, enforced by main: every save carries, as `expected`, the exact disk content the user agreed to replace, and main refuses anything else.** The renderer's job is to know what the user agreed to; main's compare keeps a write the user did not agree to from being replaced. No path in the viewer or the MCP diff tab sends a save without `expected`, and main refuses one that does.

### Main

- `save-file-for-panel` and `save-memory` are the handlers `createMainPanelSaves` builds in `viewer-save-guard.js`. It takes the path checks (`isSensitivePath`, the memory allowlist) from `src/main/shared/ipc-path-validator.js` itself; `main.js` hands it only its own state (`getKnownProjectPaths`, `invalidateFtsSignature`, `onError`). `test/viewer-save-guard.test.js` builds the same handlers with `createMainPanelSaves`, so what it exercises is what main registers, and no binding in `main.js` can make the save path permissive.
- Each handler validates the path — `save-memory`: a `.md` file, resolved through the memory allowlist and written at the resolved path; both: the file exists — then `writeIfUnmoved`, which runs `refuseIfMoved`:
  - `expected` not a string → refused, `reason: 'invalid-expected'`. There is no blind write.
  - The disk, line endings folded to `\n`, differs from `expected` → refused, `reason: 'stale'`, with **`disk`: the text it compared**, folded the same way.
  - Otherwise the content is written and the Memory FTS signature invalidated (`save-file-for-panel`: only for a `.md` path).
- Before that, main's `save-file-for-panel` refuses a path with a `.git` segment, a symlink, a sensitive path and a file that is not valid UTF-8.
- A `save-file-for-panel` call with a version token (`{version}`, the Touched editor's local file outside Git) is checked on bytes instead: `versionOf` of the disk must equal the token, or the save is refused `stale` with the folded `disk`. The content is written with the file's sole line ending (`soleEol`, LF for a mixed file) and its UTF-8 BOM kept, and the answer carries the new `version`. A Git file goes through `writeTouchedChangesFile` (`.ai/contexts/touched-files.md`). `ViewerPanel`'s own saves (`save-memory`) send no version and keep the `expected` compare.
- **The compare and the write are not atomic**: a write landing between the read and `writeFileSync` is still replaced, the same window the Changes panel's version token has.

### The agreed base

`ViewerPanel` keeps `_agreedBase`, sent as `expected`, and `_lastSeenDisk`, the disk as last read. Both are held with line endings folded (`asEditorText`), because CodeMirror splits on `\r\n` and `\r` and hands its document back joined with `\n`.

`_agreedBase` moves only when the user has nothing to lose or has agreed:

| Event | `_agreedBase` becomes |
|---|---|
| `open()` | the content opened |
| a re-read while the buffer is clean (then reloaded) | the new disk |
| a re-read that finds the disk equal to the buffer | the new disk |
| a save that succeeded | what was written |
| **Keep my edits** | `_lastSeenDisk`, the disk the notice described |
| **Reload** | the disk re-read |
| a confirm after a stale refusal | the `disk` main returned |

A re-read while the buffer is **dirty never moves it**; it only updates `_lastSeenDisk` and raises the notice. The buffer is clean when it equals `_agreedBase` or the disk last seen before this read.

### A stale refusal

Main returns the disk text it compared. The panel shows the "not saved" notice, then asks `appConfirm` ("This file changed on disk since you opened it. Overwrite it with your edits?") — worded like the diff tab's, because a refusal can be the first the user hears of the other write (nothing raised "changed on disk" before it):

- On yes, that text becomes `_agreedBase` and the save is retried with it. If the retry is refused too, the disk moved while the confirm was open: the panel asks again with the new text, and never writes without a compare.
- If the panel switched to another file while the save or the confirm was pending (`_openGen`), nothing is retried and nothing is asked about the new file.
- On no, nothing is written and the notice says "This file changed on disk since you opened it — your edits were not saved", with **Reload** and **Overwrite**. **Overwrite** is a plain save through the same check and confirm.

A plain save while the "changed on disk" notice is up is refused the same way, because the dirty re-read did not move the base, and asks the same confirm. **Keep my edits** is the agreement given ahead of time: the next save carries the disk the notice described and goes out without asking, and a further write nobody has read is still refused.

The MCP diff tab follows the same rule. Its base (`tab.diskBaseline`) is the diff's `oldContent`, which `src/main/integrations/mcp/mcp-bridge.js` read from disk when the diff opened, folded. It moves to what was written after each save, and to main's returned `disk` on a confirmed `appConfirm` ("This file changed on disk since the diff opened. Overwrite it with your edits?"); a refused retry asks again. A declined confirm ends there. Any other refusal, or a rejected IPC, shows the persistent notice above the diff ("Could not save this file — your edits are kept; try Save again or copy them elsewhere.", the reason in its title) until a save succeeds or the diff is answered: Accept or Reject hides it, and Save is then off.

### What the rest is for

Everything below is presentation; none of it carries the rule.

- **Re-reads.** Every `file-changed` event re-reads the file through `rereadFromDisk` — queued while the document is not in the editor yet ("A document not yet in the editor").

  | On disk | Result |
  |---|---|
  | the save in flight (`_pendingSave`) | our own echo: nothing |
  | equal to the buffer | base moves, notice cleared |
  | equal to `_agreedBase` | a "gone", "cannot be read" or "changed" notice is cleared (a `touch`, an undone write, an identical recreate) |
  | changed, buffer clean | reloaded quietly |
  | changed, buffer dirty | buffer untouched; "This file changed on disk since you opened it…" with **Reload** and **Keep my edits** — unless the notice already says a save was not saved, which keeps its **Overwrite** |
  | missing (`ENOENT`) | buffer untouched; "This file no longer exists on disk", and that the edits are kept when there are any |
  | unreadable | buffer untouched; the reason |

  **Reload** asks `appConfirm` ("This file has unsaved edits. Discard them?") when the buffer is dirty, as the Changes panel does. `read-file-for-panel` returns the error's `code`, which is how the renderer tells `ENOENT` apart. A re-read that resolves after `open()` moved to another file is dropped (`_openGen`).
- **Notice after a save.** A successful save clears the notice unless a re-read raised "changed on disk" while it was in flight (`_noticeSeq`); the base has moved to what was written, so the next save against that later write is refused and asks.
- **The queue.** One save is in flight at a time (`_pendingSave`). A save requested meanwhile is queued and sent once the first returns ok, carrying the base that save left; if the session wrote in between, main refuses it and the panel asks. It is dropped if the first save fails. `open()` resets the pending save and the queue, so a save of the newly opened file goes out on its own, and the previous file's save touches neither when it resolves. The MCP diff tab queues a click during a save the same way (`tab.saving`) and drops it once the tab has lost its editor.
- **An answered diff.** Once a diff is answered (Accept or Reject, `tab.resolved`), the session writes the file itself and the base no longer describes the disk. Save is refused, and the shared diff Save button is disabled with a title saying why (or that the CLI stopped), until the session closes the tab. The button's state is set on each render of a diff tab, so a diff opened after an answered one has Save enabled again.
- **Other failures.** A `ViewerPanel` save refused for any other reason, or whose IPC rejects, shows `Save failed: <reason>` in the notice.

## Snapshots and save tokens

`snapshot()` returns the buffer, `_agreedBase` and `_lastSeenDisk` of the file on screen, and `open(title, path, buffer, restore)` reopens a file from one. The only caller is `rereadFromDisk`, which reopens the panel from its own snapshot while the document is not yet in the editor.

Each showing of a file carries a token (`_token`): a fresh `open()` makes a new one, a restore takes back the snapshot's, so the token names the showing, not the path. A save captures the token when it starts; when it resolves:

- if the viewer holds that token, the result is applied directly: a success moves the base to what was written, a failure shows `Save failed: <reason>`;
- otherwise the outcome is recorded under its token (`_detachedSaves`, a `WeakMap`) and applied, once, when that snapshot is restored.

Keying by path would hand one showing's result to another on the same file, which would take the saving one's base while still showing the old content.

## An open aimed at the panel

**Nothing a session triggers shows a modal, and no route drops unsaved edits without the user saying so.** A session's file panel has one tab slot (`state.currentTab`). Three routes fill it without the user choosing it in the panel: the MCP `openFile` tool and a file clicked in the terminal, both through `openTouchedPath` (`.ai/contexts/touched-files.md`, "One route into Touched"), and the MCP `openDiff` tool (`openDiffTab`). So an `'mcp'` open never asks; a `'link'` open is the user's click and may. A replacement goes through `destroyCurrentTab`, which stashes a dirty Changes buffer (`changesStash`) or a dirty Touched editor (`touchedStashes`, "Stashed edits" in the Touched context) instead of dropping it.

### Per route

| Route | Over a dirty Touched editor on another file | Over a clean one |
|---|---|---|
| a clicked file (`'link'`) | `appConfirm` ("This file has unsaved edits. Discard them?"); a no keeps the editor and reads nothing | replaced |
| `openFile` (`'mcp'`) | not replaced; the file is read and listed as opened | replaced, no question |
| either, the file already in the editor | kept as it is, not re-read; a line is revealed | the same |
| `openDiff` | the editor is stashed and comes back when the session closes the diff | replaced; closing the diff closes the panel |
| the panel's close button (the user's own click) | the same confirm; a no keeps the editor | closed |

An open only touches the slot of the session it is aimed at (for a panel shell, the session that owns it, `panelTerminalOwnerOf`).

### An open that arrives over a diff

An unanswered diff (`type 'diff'`, not `resolved`) is never replaced by an open: the CLI is waiting on its answer. The open is stored in `tab.pendingTouchedOpen` on that diff (`{filePath, line, origin}`; a later one replaces it) and replayed only when its own tab ends in the slot:

- the session closes it (`closeDiffByDiffId`, `closeAllDiffs`);
- the user answers it with Accept or Reject while an open waits: the diff tab ends there;
- the panel's close button on the diff, which answers reject.

Each of these reads and clears `pendingTouchedOpen` before `destroyCurrentTab`, then calls `endCurrentTab(sessionId, state, {pending, restoreStash})` (`endDiffTab` for the first two, with `restoreStash: true`; the close button passes `{pending}` only). `endCurrentTab` hides the panel, then replays the pending open, or, with `restoreStash`, opens Touched on the newest stash; otherwise the panel stays hidden. A replay runs as origin `'mcp'`, so it never asks; the stored origin only decides whether the remote check runs.

- Changes and Touched, by click or shortcut, park an unanswered diff by `diffId` in `state.parkedDiffs` and detach its merge editor without destroying it. The deferred open survives parking on its own tab; another diff ending cannot replay or clear it.
- The conditional Diff icon returns the oldest parked tab and its editor, including over an answered diff, and the open replays when its own tab ends in the slot.
- The CLI closing a parked diff clears only that diff and its deferred open, without disturbing the shown tool or another diff. MCP off and process exit clear all parked diffs and their deferred opens without sending another response.
- A second `openDiff` over a shown unanswered diff is parked behind it; one over an answered diff replaces it. See [tool-bar.md](tool-bar.md).
- With no open waiting, Accept and Reject keep the answered diff in the slot until the session closes it; the session's close of a diff that has already ended is a no-op.

### Unsaved edits on quit, reload and close

Nothing ends the window with unsaved file-panel edits without the user saying so. Scope: the Touched editor in the slot (a tab with an `absolutePath`) and every `touchedStashes` entry, in every session of `filePanelState`. The Memory panel, MCP diff tabs and Changes buffers are not covered.

- **Main** (`src/main/app/unsaved-guard.js`, `src/main/app/session-exit.js`) binds each exit to a window, attempt id, version, action and PTY-generation snapshot. App-menu Quit/Exit, Restart and a bare window close check unsaved edits first, then ask a separate session question naming the local sessions, plain terminals and panel shells that would stop (Stop/Cancel, or Stop/Move to background/Cancel when sessions can move). Quit and close skip it when only idle Claude sessions eligible for startup restore would stop; Restart (action `update`) always asks. Save/Discard does not grant Stop consent; a failed Save never reaches the session question. Only after both choices does the renderer's `flushStateForExit` (`public/app.js`) run, bounded to 2000 ms (`EXIT_FLUSH_BOUND_MS`, `public/file-panel.js`); a flush that must succeed because sessions moved to the background fails at the bound instead of resolving. With only attach/remote clients the edits check runs and the session question is omitted. Main supplies identities and types; renderer names are text only. Inventory and wording: [window-frame](window-frame.md), "Closing the window".
- **Handshake.** `unsaved-check` carries `(id, reason, detail)`; detail has action, attempt, version, external and snapshot. Stronger user intent upgrades the version and requires a new Stop choice. `unsaved-check-reason` carries detail and its own completion token. A detail-less reload answer arriving after an exit upgrade is stale: main re-sends `unsaved-check` with the current detail, handled through the normal edits, session-question and bounded-flush sequence. A late reason notification alone starts no choice or flush, and its completion timer cannot approve the pending check. ACK, result and reason completion count only from the requesting webContents; results must match attempt and version. Repeated gestures join one modal. Revalidation rejects added, replaced or re-keyed generations before commit (departed targets may disappear). Committed attempts gate interactive PTY admission and pending completions.
- **Invalidation.** `exit-attempt-invalidated` settles old choices, clears unload approval and pending continuations, releases `exitingApp` and its timer, and resumes suppressed working-set persistence at once; a later exit asks again. Reload alone keeps the edits-and-one-unload flow. `will-prevent-unload` still asks for reload; every exit checks the renderer, even with an empty inventory.
- **External exits.** An untagged `before-quit` skips only the session question; edits check, renderer flush, no-ACK/hung escapes and bounded shutdown remain. Windows `query-session-end`/`session-end` instead invalidate user attempts, send exit-flush and start a coalesced, bounded, non-destructive main drain without waiting for an ACK. The query expires after 60 s; user Quit, X and Restart never inherit that approval. Decided (JB, 2026-10-21): on macOS, Dock Quit and logout are untagged and can stop sessions without a session question when there are no unsaved edits; the app-menu Cmd+Q path is tagged and asks. Force termination bypasses this flow.
- **Bounded.** The renderer acknowledges (`unsaved-check-ack`) on receipt, before any dialog. The 2.5 s bound (`DEFAULT_TIMEOUT_MS`) covers only send to ack, and only checks other than `'close'` (quit, reload, update install): no ack answers yes, so a hung renderer never keeps the app from quitting. A `'close'` check has no such bound: a busy page shows the close question once it is free, and a hung one is ended when Electron reports it unresponsive or the user closes it again (window-frame, "A window that stops answering").
  - After an unanswered quit or update install the window is closed the usual way (`app.quit()`): a merely slow page closes as before, without the question, once it runs its `beforeunload`. A hung page never runs it, so that close would never finish: the guard destroys the window when Electron reports it `unresponsive`, or when it is closed again (the guard's own `close()` or `app.quit()` aside).
  - Electron reports `unresponsive` about 5 s after a close it has not completed and cannot tell hung from busy: a page still busy about 7.5 s after the quit (2.5 s bound + 5 s) is destroyed and its pending work lost (the debounced working-set save among it); a page that recovers before then closes normally.
  - A page reported unresponsive earlier, and neither `responsive` nor acknowledging a check since, is destroyed once the quit closes the window (its `close` event), so a quit still held by another `before-quit` handler (the ActivityWatch flush) is not cut short.
  - An acknowledged check never destroys the window. After the ack the guard waits without limit, so a slow user or a slow save loses nothing, and answers yes only if the renderer process is gone (`render-process-gone`, `destroyed`), a send fails, or a repeated close finds the page not answering. The bounds pause while the page shows a native dialog (window-frame, "A native dialog pauses the bounds"). A late answer is ignored.
- **Renderer** (`file-panel.js`). `askAboutUnsavedEdits()` lists the dirty tabs (`collectUnsavedFileTabs`) in `#unsaved-edits-dialog`, built on the add-project dialog's classes (already in the frameless no-drag list). Save writes every dirty entry — the slot's editor through `handleChangesSave`, a stash through `saveFileForPanel(filePath, content, savedContent, {git, version})`, removed from its session once written. A failed save (a moved disk included) keeps the dialog open with the reason and answers nothing. Discard answers yes; Cancel and Escape no. A second request while the dialog is open shares its answer.
- **`beforeunload`** vetoes an unload while an entry is dirty, unless `unloadApproved`, set for 10 s after the user answered yes. That stops a keyboard or devtools reload from slipping past, and keeps the veto from asking twice after an approved close.
- **Closing a session** does not drop its file panel: `destroySession` leaves `filePanelState` alone, so the tab and its stashes, dirty or not, are back when the session reopens, and the quit check still sees them. Deleting a session leaves its state in memory too, so its edits are asked about at quit rather than lost.

### A document not yet in the editor

`open()` puts its document in the editor only once the CodeMirror bundle has loaded. Until then the panel holds it as `_pendingContent`, and that is the buffer: `_isDirty` and `snapshot()` read it, so a snapshot taken before its editor exists keeps the edits.

- A re-read asked for while the load is in flight (`rereadFromDisk`, from the file watch) is queued (`_rereadQueued`) and runs once the document is in the editor; a new `open()` clears the queue. Reopening instead would call `open()` again, which clears the notice: a save failure just applied from a restored snapshot's record would vanish.
- Save does nothing, and the Save button is disabled, until the document is in the editor: the user has typed nothing yet, and `getContent()` would read the empty editor, which main would accept over a file still equal to `expected`. Copy copies `_pendingContent`. Format, wrap and go-to-line return while there is no editor.
- If the bundle fails to load, the open is no longer in flight but the document is still not in the editor. The next re-read opens the panel again from its own snapshot (buffer, bases, token), and the load is retried: `loadCodeMirrorBundle` forgets a failed load.

### Paths

Main resolves the `openFile` path (`path.resolve` in `src/main/integrations/mcp/mcp-bridge.js`), so `/repo/./a.md` reaches the renderer as `/repo/a.md`. The renderer compares paths with `filePathKey`: on `win32`, separators folded to `/` and case folded; elsewhere, exactly. macOS is not folded: APFS can be case-sensitive, where `A.md` and `a.md` are two files, and stashing one under the other's key would show the wrong buffer. A relative path is resolved against main's working directory, not the session's; the CLI sends absolute paths.

### The `ok` answer

`openFile` without a non-empty string `filePath` is answered with a JSON-RPC error (`-32602`) and opens nothing. Otherwise it answers `ok` as soon as main has sent the path to the renderer, before the renderer acts, whatever it then does: the panel's guards may refuse the file, an editor with unsaved edits leaves it listed only, an unanswered diff defers it. `mcp-bridge.js` reads nothing; the only read is the panel's guarded one.

## Undo

Undo steps only through the user's own edits to the file on screen. The two editors a `ViewerPanel` builds (`createPlanEditor`, `createEditableViewer`) hold `history()` in a compartment (`view._historyCompartment`). Whenever the panel puts content in the editor itself — `open()` of another file, `_createEditor`'s initial fill, a restored snapshot, a quiet reload, **Reload** — `_setDocument` replaces the document and then calls `cmResetHistory`. That helper, exported by `codemirror-setup.js`, reconfigures the compartment to nothing and back: removing the extension drops its state, and adding it back starts an empty history. Reconfiguring to `history()` in a single step would keep the old state, because the history field is the same.

Keeping those replacements out of the history is not enough. The user's earlier entries are mapped through a whole-document replace and stay undoable: a deletion made in one file would be re-inserted into the next file the panel opens, or into the content a quiet reload brought, and the next save — whose `expected` is the disk — would write it. One viewer opens file after file, so the text could land in another file. A restored snapshot starts with an empty history for the same reason; the history is not part of the snapshot. `test/viewer-panel-undo.test.js` drives both cases, with deletions, against the real CodeMirror.

## Watching the file

`watch-file` watches the **directory** holding the file and reports every event that names the file, whatever its type. A watch on the file itself is armed on its inode, and an atomic replace — `git checkout`, `sed -i`, most editors' save — writes a temporary file and renames it over the target, leaving the watch on an inode nothing writes to any more; a delete ends it outright, so the file's recreation is never seen. The directory entry outlives both, so a rename over the file, a delete, a recreate, and every write after them keep reaching the panel with nothing to re-arm.

- `watch-file` refuses a sensitive path. The path is resolved with `fs.realpathSync.native`, so the watched name carries the on-disk case and a symlinked file is watched in the directory of its target, where its writes happen. A path that does not resolve is watched as given.
- A symlink is **also** watched in its own directory, under the link's name: GNU `sed -i` without `--follow-symlinks` and rename-over editors replace the link itself with a regular file, which the target's directory never hears.
- Events for other files in the directory are dropped by name — case-insensitively on `win32` and `darwin` (`sameFileName`), exactly elsewhere. An event with no filename is reported, since the renderer re-reads and compares anyway.
- Events are debounced (300 ms) into one `file-changed`.
- An `error` from the watcher (its directory removed) is swallowed; the watch is then dead, the one case not recovered.

The renderer records a watch (`_watchedPath`) only once `watch-file` answers `ok`, so a failed watch is never released by a later `unwatch-file` that would take another panel's reference. A watch acknowledged after the panel has moved to another file is released at once.

`createViewerWatchRegistry` holds one watch per resolved path and **counts references**: the Memory panel and a Touched editor showing the same file share it, and only the last `unwatch-file` closes it. `closeAll()` is what the window's `closed` handler calls (`closeAllFileWatchers`).

The Changes panel's registry (`src/main/changes/git-changes-watch.js`) solves the same problem differently, by re-arming on the file after a `rename`. The two are not merged.

## Non-obvious behaviors

- **Markdown preview mode is persisted per `storageKey`** in `localStorage`: Memory uses `'markdownPreviewMode'`, Activity trace `'activityTracePreviewMode'`.
- **Line-wrap default depends on file type**: Markdown wraps, code does not. Wrap state is not persisted; it resets per file.
- **`format` for `.jsonl` is deliberately non-standard**: each line is pretty-printed and the lines joined with `\n---\n`. The result is readable but no longer valid JSON; the button is for viewing, not converting.
- **Cmd/Ctrl+S**: CodeMirror dispatches a `cm-save` custom event, which `ViewerPanel` listens for on its container. Chromium's "Save Page" default is blocked globally by the document-level `keydown` listener at the end of `viewer-toolbar.js` (`preventDefault` on Cmd/Ctrl+S without Shift/Alt).
- **The editor's surface is the app's, not the CodeMirror theme's**: `public/style.css` puts `.viewer-panel-editor .cm-editor`, its gutters and its active-line gutter on `--surface-sunken`, with a `--hairline` rule after the gutter. The same rule covers the file panel's editor hosts, so the Memory viewer, the MCP diff and the Changes and Touched editors share one surface (`.ai/contexts/changes-view.md`, "Look and feel").
- **The toolbar API exposes button refs directly** (`toolbar.saveBtn`, `toolbar.formatBtn`, …); `ViewerPanel` null-checks them instead of asking the toolbar.

## Gotchas

- **CodeMirror state holds DOM references**: `destroy()` then `open()` on the same container works because `_createEditor` rebuilds the editor; reordering that can leave the editor dangling.
- **`format` swallows parse errors**: an invalid `.json` file only flashes `!` on the button, with no message.
- **`onDelete` does not refresh a caller's list**: callers own any refresh after deletion. A successful delete calls `onClose`; a failed one shows a `delete-failed` notice in the panel.

## Changes mode (issue #251)

`public/file-panel.js`'s side panel has three tab types on the same per-session `filePanelState`: `'changes'`, `'touched'` and the MCP `'diff'`. Full design (why it skips `ViewerPanel`, the entry point, the no-polling refresh trigger, editing): `.ai/contexts/changes-view.md`. User-facing behavior: `docs/changes-view.md`.

The selected file of a Changes or Touched tab is edited in one of the CodeMirror views this component builds its own editors from — `createMergeViewer` (default), `createUnifiedMergeViewer` or `createEditableViewer`, picked by a three-way mode button and persisted under `localStorage.changesDiffMode` (the MCP diff tab's `filePanelDiffMode` is a separate key with a separate meaning); a read-only local file gets `createReadOnlyViewer`; a read-only remote file does too in the plain mode, and keeps a read-only merge or unified view in the two diff modes. What differs from `ViewerPanel`:

- **The tab owns the instance, not the panel.** It lives on `tab.editorView`, as the MCP `'diff'` tab's does, keyed by path + staged + mode, and a re-render reuses it instead of rebuilding — the Changes tab re-renders on every busy→idle edge, which would otherwise land on the user's cursor. `destroyCurrentTab()` and `closeChangesDiff()` end its life.
- **Reading the buffer back is asymmetric.** A side-by-side `MergeView` is read from `view.b.state.doc`, the inline and plain views from `view.state.doc` — the same asymmetry `handleDiffAction` navigates for the MCP tab.
- **A Changes row saves by session, not by path**: `gitChangesSave(sessionId, repoRelativePath, content, version)`, and the version token stops it overwriting a file the session has written in the meantime. The `localFilePath` the row keeps serves only the disk actions ("Local file actions"). A Touched file (`tab.absolutePath`) saves through `saveFileForPanel` with its `{git, version}`.
- **Watching**: a Changes row goes through `src/main/changes/git-changes-watch.js` (session-keyed, by relative path); a Touched file through `watch-file`. The in-flight save flag lives on the tab (`tab.saving`), not on a component.
- An MCP-driven open replaces whatever tab is showing, so a dirty Changes buffer is stashed on the session's panel state (`changesStash`) and restored when the tab is reopened; a dirty Touched editor is stashed the same way, in `touchedStashes` ("An open aimed at the panel").
- `Cmd/Ctrl+S` arrives as the same `cm-save` DOM event, and the listener sits on `#changes-diff-view`, as `ViewerPanel` puts its own on its container.
- The merge-view CSS in `public/style.css` is written for two hosts in one rule list — `#file-panel-body` (MCP tab) and `#changes-diff-host` (Changes tab). A new host means a new selector in those groups, not a copied block.
- **Save keys.** `createPlanEditor`, `createEditableViewer` and `createMergeViewer`'s `b` side carry `cmSaveKeymap`, which turns Ctrl/Cmd+S into the `cm-save` event. `createReadOnlyViewer` and `createUnifiedMergeViewer` carry `cmSaveDomHandler`, a DOM `keydown` handler, instead. No editor may have both, or one keystroke raises two saves. The `b` side and `createUnifiedMergeViewer` carry the editing extensions a writing surface needs — `history()` (Ctrl/Cmd+Z), `defaultKeymap`, `indentWithTab`, `indentOnInput`, `drawSelection`. `createUnifiedMergeViewer` takes `{mergeControls}`: the MCP diff tab keeps the per-chunk Accept/Reject buttons, the Changes panel turns them off. `test/codemirror-merge-editing.test.js` drives all of this against the real CodeMirror under jsdom — a stub that dispatches `cm-save` itself proves nothing about the keymap.
- All three factories take an `onChange` callback, and `docChangeListener` in `public/codemirror-setup.js` delivers it from a CodeMirror `updateListener` on `docChanged` rather than from a DOM `input` listener: it fires for typing, paste, undo/redo and programmatic dispatches alike, where a DOM `input` event reports only the first two. A Save button whose enabled state is computed from that callback is therefore still right after an undo.

## Shared controls and header paths (#467)

- Keep the select, button, icon button, info button and modal styles together in `public/style.css`. `control-select` shares the unchanged `settings-select` look; the Settings alias remains supported. `control-btn` aliases the panel button style; `icon-btn` and `info-btn` compose compact controls. `modal-overlay` and `modal-dialog` share the What's new dialog rules.
- `setViewerPath` in `public/viewer-toolbar.js` builds every file/diff header path: `ViewerPanel` (Memory, Activity trace), the Changes/Touched editors and the MCP diff header. It keeps the complete path in `title` and two text spans: the head shrinks first with an ellipsis, and an oversized filename tail can shrink with its own. A separator-ending path displays its last non-empty segment as the tail; `title` keeps the original path. CSS follows the available width without measuring text or injecting path markup. jsdom checks structure and hover paths; visual width needs a live run.

## Mermaid diagrams (#663)

Every file preview uses the marked + DOMPurify pass in `renderMarkdownPreview` (`viewer-toolbar.js`): frontmatter, the `ViewerPanel` toggle/external refresh, the Touched/Changes editor. Only fenced code with the exact info string `mermaid` is upgraded; other fences and raw HTML code blocks stay ordinary Markdown. The sanitized document shows at once; the returned promise tracks the diagrams. Source and editor content are never rewritten.

- **Loading.** `loadMermaidBundle` injects one local script into a shared off-screen iframe sized to the host viewport, shares concurrent loads and retries a failure by removing the failed frame. The frame has its own document and Mermaid realm; a `WeakMap` ties the library to that document, scratch containers attach there, and only sanitized SVG crosses back. `public/mermaid-setup.js` bundles the pinned Mermaid into the generated, ignored `public/mermaid-bundle.js`; start/build/release, CI and test-pr build it next to CodeMirror (test-pr skips it for older PRs without the bundle script), and packaging includes it through `public/**/*`. As with CodeMirror, only the bundled code ships, not the upstream source tree.
- **Queue and width.** A global serial queue keeps Mermaid configuration and temporary DOM exclusive, including previews scheduled from a running render. Each scratch takes the preview's `clientWidth` in pixels when its render starts, only if positive; a zero-width render leaves the width unset, is not cached; becoming visible keeps that fallback-width diagram until the next visible refresh re-renders it at the measured width and caches it. Reason: Gantt measures its SVG parent's `offsetWidth`, so the scratch must not inherit the iframe's initial viewport width after the panel narrows. Timeline and journey use their content bounds and XY charts their configured width; those intrinsic widths keep horizontal scrolling.
- **Scoped DOM.** `renderScopedMarkdownDiagram` installs, for the whole awaited render, a scratch-only `document.getElementById` on the scratch's owner document: exact ID comparison among scratch descendants, no page lookup, no ID interpolated into a selector. So sequence `addDetails` cannot read private page JSON whatever Mermaid's preprocessing does, and duplicate page IDs cannot shadow renderer IDs. The exact `document.querySelector('body')` also returns the scratch, because the mindmap/cose and architecture renderers append a `cy` layout container through D3 body selections and the scoped lookup must still find it; other selectors are untouched. Both methods' own descriptors (or inherited status) are restored in `finally`, on success, throw or rejection. Only the renderer frame is affected; host lookups and application callbacks (notifications) keep normal DOM access. Cytoscape's `__________cytoscape_stylesheet` under `head` is deliberately hidden from the scoped lookup; the guard snapshots existing copies and removes only newly inserted ones.
- **Config.** Each render initializes strict mode, disables HTML labels and automatic scanning, and locks every default config key against document frontmatter/directives. No `bindFunctions` callback runs.
- **Source refusal**, before any temporary DOM attaches: HTML-style tag openers, numeric/angle entities (`&#…`, `&lt;`), `img:`/`icon:` properties, `@import`, `url(`, `image-set(`. Unsupported features show the source plus a short error, like invalid syntax; this deliberate subset prevents loads before sanitization.
  - The tag-opener check ignores paired `<<…>>` annotations with no angle bracket, newline or `=` (`<<value-object>>`, `<<Service Provider>>` pass; `<<img src=x>>` does not). Entity and resource checks read the original source, annotations included. “See details below”, path backslashes and a bare comparison `<` are allowed; CSS escapes are rejected in the output pass.
  - The `details` pre-check tests four source forms: raw; raw without directives; with `/^﻿?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/` frontmatter stripped, then directives removed; CR/CRLF normalized to LF, frontmatter stripped with `/^([^\S\n]*)---[^\S\n]*\n[\s\S]*?\n\1---[^\S\n]*(?:\n|$)/`, then directives removed. Directive removal follows Mermaid 12.1.0's `directiveRegex` (`chunk-VPRB5NB3.mjs`), keeping Unicode line separators as Mermaid does. The fourth form covers trailing fence whitespace, matching indentation and BOM indentation; without it an unterminated directive in that metadata could hide directive-split keywords from the other forms.
  - A case-insensitive `/sequenceDiagram/i` in any form plus a case-insensitive `\bdetails[ \t]+[^\n:;]+[:;]` in any form (not necessarily the same one; no statement boundaries modelled; participant names with spaces or semicolons covered) refuses the source. This deliberately over-refuses labels such as “See details X:” and non-sequence diagrams mentioning “sequenceDiagram” with “details X:”.
  - The pattern is an early refusal, not the security boundary: Mermaid 12.1.0's `addDetails` reads `document.getElementById(text.text)` and parses that element's HTML as JSON properties/links, and the DOM guard returns null for page elements, which Mermaid handles in its own try/catch. `addLinks`/`addALink` parse the supplied text without a DOM lookup, so `link`/`links` stay allowed. Other bundled `getElementById` calls use internal element maps, generated render/marker IDs, the fixed `cy` container or generated popup code; the popup callback is never bound and SVG event handlers are sanitized away.
- **Output.** DOMPurify SVG + SVG-filter profiles sanitize before insertion. A second pass removes image/foreignObject/animation elements, non-fragment hrefs, resource attributes and CSS with imports, external URLs or escapes; local markers and safe generated styles survive. All IDs and their CSS/marker/ARIA/link references are namespaced per render. Temporary containers go in `finally`; `WeakMap` state and generation checks drop late results when content changes.
- **Cache.** Each preview keeps sanitized clones only for its current source, theme and fence index. A refresh builds the document off-DOM and inserts unchanged diagrams synchronously: no source flash, no bundle or render call. A changed source, palette or index invalidates the entry; removed diagrams are evicted on the next preview. Both the document replacement and the async diagram replacement keep the preview's scroll offsets.
- **Theme.** The app theme (Dark, Light, System; global `theme` setting, [theme.md](theme.md)) sets `data-theme` on the root. Diagrams take their palette from `--surface-sunken` or an explicit html/body `data-theme=light|dark` (`markdownDiagramTheme`); one observer (`watchMarkdownDiagramTheme`) watches root/body theme/class/style and re-renders connected previews when the effective palette changes. The viewBox width becomes the intrinsic width; wide diagrams scroll in their wrapper. The `main.js` renderer CSP is unchanged: self scripts, self/data images, self fonts, inline styles, no eval.

Tests: `test/viewer-mermaid.test.js` loads shipped code with real marked and DOMPurify, stubbing only the lazy Mermaid module edge (strict config, laziness, frontmatter, raw-HTML lookalikes, errors, hostile SVG, ID/reference isolation, async replacement, cleanup, theme changes, scrolling CSS, build wiring). Real Mermaid 12.1.0 jsdom tests compare raw SVG byte for byte with and without the guard for the eight diagram fixtures, colored markers and architecture, both sides on the production bundle built in memory (the baseline calls `mermaid.render` directly); geometry, clock, random IDs and hand-drawn seed are deterministic, so they prove output equivalence, not browser layout.

## File list workers

Memory is the only file list kind. `get-memories` goes through `file-lists-worker-client.js` to `workers/file-lists-query.js`; `file-lists.js` keeps `listMemories`. One lazy filesystem worker serves Memory, independently of Projects, with no main-thread filesystem fallback.

- **Path policy.** Main snapshots hidden projects and live roots; the worker adds roots derived from project folders and applies the shared `isAllowedMemoryPath` and `scan-md-files` guards. The hidden matcher gets the original transcript folder, so a hidden or deleted `.work-files/worktrees` entry still hides that worktree's memory after its project path has collapsed to the repository.
- **Client.** The Projects client pattern: one in-flight scan, one coalesced pending scan, fixed 30 s deadlines from caller registration, a 5 min dispatch ceiling, worker termination after errors or unobserved timed-out work, three bounded snapshot conflicts. Unlike the Projects client's read-only fallback, an exhausted policy conflict rejects the listing rather than publish files from an obsolete allowlist or hidden-project setting. Quit shuts the client down. A rejected load keeps the renderer's previous list and shows a persistent notice asking to reopen the tab; a successful reload clears it.
- Startup purges the retired `plan` and `work-file` search rows through `deleteSearchType` and awaits it before creating the window (`test/legacy-search-cleanup-1018.test.js`, against a real store: map, stored content, FTS postings, Memory and sessions preserved).
- Terminal path links and Touched open `.work-files` documents through the file panel. Agent Files keeps its own allowed-path reader/editor and the schedule failure notifications in `memory-workfiles-view.js`.

**Incremental indexing.**

- FTS preparation happens in the worker. It caches each Memory file's acceptance and first 32,768 characters by precise mtime, size and real path, empty files included; files no longer visited are evicted. `acceptMdFile` and `scanMdFiles` take an optional content reader after their normal guards, returning a string or `{content, nonempty}` — the latter keeps the acceptance of a file whose non-whitespace text starts beyond the FTS window without holding its whole body.
- The renderer payload has no bodies. Unchanged files produce no upserts; changed, added, removed and newly hidden entries produce targeted deltas; the title is part of the signature; duplicate Memory paths share one FTS row.
- Main is the sole SQLite writer. Its first request per type reads the existing indexed IDs so rows absent from the view can be removed. Signatures live for the app's lifetime; a restart refreshes the visible files once in the background.
- A valid view is published before FTS applies, and the client yields (`setImmediate`) before the first write. A published scan frees its scan slot at once, so the next request can scan and publish while indexing runs. Applies have their own single slot per kind and one coalesced pending delta, replaced by the latest published scan.
- Each scan snapshots the signatures SQLite has acknowledged. Main reconciles deletions against the currently acknowledged IDs before applying; if an omitted body has become necessary since the scan, it asks for a fresh background scan and keeps the published view. That covers writes the previous apply finished after the newer scan's snapshot, and changes in replaced pending applies.
- Cancelling or restarting a worker invalidates an apply but keeps its slot until it unwinds, so writes never overlap across worker generations. Expiring an unpublished scan terminates only that worker and leaves a published apply valid.
- Main applies at most `FILE_LIST_INDEX_MAX_ENTRIES` (50) changes and `FILE_LIST_INDEX_MAX_BODY_BYTES` (128 KiB of UTF-8 bodies) per `applySearchFileBatch` transaction, yielding with `setImmediate` between batches. An oversized body is clamped to the cap at a complete UTF-8 character, without changing the worker payload, so later entries still apply. Every batch first checks the apply generation and the hidden/live-root/save version.
- Accepted signatures advance only after a successful transaction. A conflict retries from the accepted batches even without pending callers; a failed write leaves its files dirty and logs, without retracting the published view. Apply failures retry through a fresh background scan (sharing an active one when possible) within the same three-discard limit, keeping unrelated active and queued callers. A published job's dispatch ceiling invalidates only that apply and retries its background work; the apply keeps its slot until it unwinds; retried scans get a fresh ceiling and publish only on their own reply. Caller timeouts never cancel a published apply; shutdown does.
- **Invalidation.** Save and delete hooks invalidate the given path, including Memory aliases of the resolved path, with Windows case and separator folding; resolved targets stay tied to listed IDs when their signatures go dirty. An inverse map from normalized literal and resolved keys to listed IDs is built when a manifest is accepted (seeded from SQLite IDs at the first snapshot), so a save normalizes only its own path and finds every matching ID, shared targets included, without scanning the index. Successful deletions leave the map; invalidation never adds unwritten entries to the accepted signatures.
- Unrelated Markdown saves leave the epochs alone: only Claude memory directories, project instruction files and known listed aliases invalidate. Before a first snapshot there is no per-path set; afterwards `FILE_LIST_MAX_INVALIDATED_PATHS` (256) bounds it and overflow collapses to whole-type invalidation until a successful apply. Saving an unlisted file does not grow the accepted-signature map. A call without a path still invalidates the whole type. Structured clone and the bounded SQLite/FTS writes stay on main.
- **Diagnostics.** `ipc.get-memories` records `totalMs` (to a valid view: queue, listing, pre-publication retries; not background index batches, nor a previous job's apply) and `entries` (listed descriptors, duplicate Memory paths included) behind the mutable `TRACE.on` guard; `test/activity-trace-probe-guards.test.js` inventories the probe. Only scan work can queue a list request.

Tests compare real-worker lists and initial FTS deltas with a frozen synchronous fixture, check unchanged-body read counts, per-file changes, path guards and hidden projects, exercise client deadlines, conflicts, errors and shutdown, run main's guarded batch writer, and verify row preservation, deletion and FTS integrity in an isolated real WAL database under Electron's Node mode. The normal CI runner discovers them.

## Bounds

`read-file-for-panel` refuses non-regular files and files above 2 MiB (`PANEL_FILE_MAX_BYTES`) after the Git metadata and sensitive-path guards, before reading. The path can come from a file link in terminal output, so the file's size is not the app's to choose: it is checked on `stat`, never by reading. Binary and invalid UTF-8 files are refused. The optional `image` flag enables signature-based raster responses after those guards and before the binary check; only Touched requests it, and only the local route honours it. Responses carry MIME, base64 bytes and byte size; without the flag the text route is kept. Size and binary errors keep their messages and add the reasons `too-large` and `binary`. `ViewerPanel` never requests images.

## If you change this, also check

- `public/app.js` and `public/activity-trace-panel.js` panel constructors (2 call sites) — a new option may need wiring there.
- `eslint.config.js` if you expose a new cross-file global (`flashButtonText`, `toggleMarkdownPreview` are already declared).
- `test/dom-memory-list.test.js` — keeps the Memory list and retry notice on worker failure.
- A new file-type-aware button mirrors the `_isJsonish()` / `_isMarkdown()` pattern with an `_isXyz()` helper rather than inlining the extension check.

## Message viewer search (#819)

The JSONL message viewer uses `public/message-search.js`, loaded before `jsonl-viewer.js`; it is separate from CodeMirror file search.

- Opening a session or subagent transcript focuses its message body unless a modal owns focus.
- Ctrl+F (Cmd+F on macOS) belongs to that viewer only while focus is inside it and the viewer is visible. User-configured shortcut bindings take precedence: the viewer checks `matchShortcut` for every configurable action before claiming Find. Otherwise the viewer consumes the event before global handlers; terminal Find keeps its owner and binding.
- The search bar has a labelled input, a live match counter, Previous/Next and Close buttons. Enter and Shift+Enter wrap through literal, case-insensitive matches; Escape closes and returns focus to the message body.
- Ranges can span inline Markdown within an entry but never cross entries. Navigating to a collapsed tool result expands it. CSS Highlights leave the rendered Markdown, links and handlers intact.
- A two-index sweep maps matches to `StaticRange` highlights, capped at 10,000, with `10000+` in the counter when more exist. Only navigation allocates a live Range, for scroll geometry.
- An observer refresh after live subagent content changes or expansion keeps the same connected range, or the nearest prior index after replacement, and never scrolls or expands a block. A new query selects and scrolls to the first match.
- Switching viewers or returning to the grid closes search, disconnects the observer and removes highlights without moving focus.

Test: `test/message-search-819.test.js`; jsdom verifies behavior, not native highlight painting or scroll geometry.
