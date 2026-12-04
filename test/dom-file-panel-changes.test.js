'use strict';

// Renderer tests for the Changes mode in public/file-panel.js (issue #251).
// Evaluate the real
// renderer files in a jsdom window, stub window.api, drive
// the public tab functions, and assert on the resulting DOM plus call counts.
//
// session-state.js + session-activity-dom.js + session-activity.js load
// alongside file-panel.js (same order as index.html) because the no-polling
// refresh hooks into session-activity.js's onSessionIdle — the very thing the
// zero-invocation test below is proving.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { registerPanelTerminals } = require('./terminal-manager-harness');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const INDEX_HTML = `<!DOCTYPE html>
<html>
  <body>
    <div id="terminal-area">
      <div id="terminals"></div>
    </div>
    <div id="terminal-header" style="display:none;">
      <div id="terminal-header-session">
        <button id="terminal-stop-btn"></button>
      </div>
    </div>
  </body>
</html>`;

function evalInWindow(dom, file) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), dom.getInternalVMContext(), { filename: file });
}

function makeStatusResult(overrides = {}) {
  return {
    ok: true,
    kind: 'local',
    branch: { head: 'main', upstream: 'origin/main', ahead: 1, behind: 0 },
    files: [
      { path: 'src/a.js', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'M', added: 3, deleted: 1 },
      { path: 'new.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'on-open' },
    ],
    totals: { files: 2, added: 3, deleted: 1, uncounted: 1 },
    ...overrides,
  };
}

const DEFAULT_PAIR = { ok: true, original: 'old\n', current: 'new\n', version: 'v1', binary: false, truncated: false };

test('Changes snapshots scroll before opening the diff and restores it without a status request', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    const list = ctx.document.getElementById('changes-list');
    const container = ctx.document.getElementById('file-panel-changes');
    let scroll = 234;
    let display = container.style.display;
    Object.defineProperty(container.style, 'display', {
      get: () => display,
      set: value => { display = value; if (value === 'none') scroll = 0; },
    });
    Object.defineProperty(list, 'scrollTop', {
      get: () => {
        if (container.style.display === 'none' || list.classList.contains('changes-list-split')) scroll = 0;
        return scroll;
      },
      set: value => { scroll = value; },
    });
    await ctx.window.openChangesDiff('s1', { path: 'src/a.js', staged: true });
    await flush();
    assert.equal(list.scrollTop, 0, 'the split layout loses its current scroll position');
    ctx.window.switchPanel('s2');
    await ctx.window.openChangesTab('s2');
    await flush();
    ctx.window.switchPanel('s1');
    const before = ctx.calls.status.length;
    ctx.document.getElementById('file-panel-back-btn').click();
    assert.equal(list.scrollTop, 234);
    assert.ok(list.querySelector('.selected'));
    assert.equal(ctx.calls.status.length, before);
  } finally { ctx.destroy(); }
});

// A stand-in for a CodeMirror view: it owns a DOM node, reports a document
// the test can rewrite (typing), and records its own destruction — enough for
// the reuse, dirty-buffer and save paths, none of the bundle.
function makeEditorStub(window, mode, doc, created, onChange) {
  const dom = window.document.createElement('div');
  dom.className = 'fake-editor fake-editor-' + mode;
  const box = {
    destroyed: false,
    mode,
    _text: doc,
    get text() { return this._text; },
    set text(value) { this._text = value; if (typeof onChange === 'function') onChange(); },
  };
  const docSide = { state: { doc: { toString: () => box.text } } };
  const view = {
    dom,
    box,
    destroy() {
      box.destroyed = true;
      if (dom.parentNode) dom.parentNode.removeChild(dom);
    },
  };
  if (mode === 'side-by-side') view.b = docSide;
  else view.state = docSide.state;
  created.push(view);
  return view;
}

function setupFilePanelDom({ statusImpl, diffImpl, fileImpl, saveImpl, confirmImpl, seedStorage } = {}) {
  const dom = new JSDOM(INDEX_HTML, { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  for (const [key, value] of Object.entries(seedStorage || {})) window.localStorage.setItem(key, value);

  const calls = { status: [], diff: [], file: [], save: [], watch: [], unwatch: [], confirm: [], readFile: [] };
  const editors = [];
  const fileChangedListeners = [];

  window.api = {
    onMcpOpenDiff: () => {},
    onMcpOpenFile: () => {},
    onMcpCloseAllDiffs: () => {},
    onMcpCloseTab: () => {},
    mcpDiffResponse: () => {},
    gitChangesStatus: (sessionId) => {
      calls.status.push(sessionId);
      return Promise.resolve((statusImpl || (() => makeStatusResult()))(sessionId));
    },
    gitChangesDiff: (sessionId, filePath, staged, untracked) => {
      calls.diff.push({ sessionId, filePath, staged, untracked });
      return Promise.resolve((diffImpl || (() => ({ ok: true, content: '@@ -1 +1 @@\n-old\n+new\n context\n', truncated: false })))(sessionId, filePath, staged, untracked));
    },
    gitChangesFile: (sessionId, filePath, opts) => {
      calls.file.push({ sessionId, filePath, staged: !!(opts && opts.staged) });
      return Promise.resolve((fileImpl || (() => DEFAULT_PAIR))(sessionId, filePath, opts));
    },
    gitChangesSave: (sessionId, filePath, content, version) => {
      calls.save.push({ sessionId, filePath, content, version });
      return Promise.resolve((saveImpl || (() => ({ ok: true, version: 'v2' })))(sessionId, filePath, content, version));
    },
    gitChangesWatch: (sessionId, filePath) => {
      calls.watch.push({ sessionId, filePath });
      return Promise.resolve({ ok: true });
    },
    gitChangesUnwatch: (sessionId, filePath) => {
      calls.unwatch.push({ sessionId, filePath });
      return Promise.resolve({ ok: true });
    },
    onGitChangesFileChanged: (cb) => { fileChangedListeners.push(cb); },
    readFileForPanel: (filePath) => {
      calls.readFile.push(filePath);
      return Promise.resolve({ ok: true, git: true, original: 'old\n', current: 'new\n', version: 'v1' });
    },
    watchFile: () => Promise.resolve({ ok: true }),
    unwatchFile: () => Promise.resolve({ ok: true }),
    resolveTerminalPaths: (_sessionId, texts) => Promise.resolve(texts.map(p => ({ ok: true, path: p }))),
    sessionTouchedFiles: () => Promise.resolve({ ok: true, files: [], unresolved: [], omitted: 0, coverage: {} }),
  };

  // jsdom's own window.confirm throws "not implemented"; the panel asks before
  // discarding unsaved edits, so the suite answers for the user.
  window.appConfirm = async ({ message: message }) => {
    calls.confirm.push(message);
    return confirmImpl ? confirmImpl(message) : true;
  };

  // file-panel.js defers every editor to the lazy bundle loader; the suite
  // stands in for both the loader and the factories it would provide.
  window.loadCodeMirrorBundle = () => Promise.resolve();
  window.createMergeViewer = (parent, original, modified, filename, opts) => {
    const view = makeEditorStub(window, 'side-by-side', modified, editors, opts && opts.onChange);
    view.opts = opts;
    view.opened = { original, modified, filename };
    parent.appendChild(view.dom);
    return view;
  };
  window.createUnifiedMergeViewer = (parent, original, modified, filename, opts) => {
    const view = makeEditorStub(window, 'inline', modified, editors, opts && opts.onChange);
    view.opened = { original, modified, filename };
    view.opts = opts;
    parent.appendChild(view.dom);
    return view;
  };
  window.createEditableViewer = (parent, content, filename, opts) => {
    const view = makeEditorStub(window, 'plain', content, editors, opts && opts.onChange);
    view.opts = opts;
    view.opened = { original: null, modified: content, filename };
    parent.appendChild(view.dom);
    return view;
  };

  Object.defineProperty(window, 'activeSessionId', { value: null, writable: true, configurable: true });

  evalInWindow(dom, path.join(PUBLIC_DIR, 'modal-stack.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'splitter.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'session-state.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'session-status-projection.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'session-activity-dom.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'session-activity.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'shortcuts.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'header-controls.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'tool-bar.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'viewer-toolbar.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'file-panel.js'));
  evalInWindow(dom, path.join(PUBLIC_DIR, 'touched-files-view.js'));

  window.openSessions = new Map();
  window.gridViewActive = false;
  window.gridCards = new Map();
  window.isMac = false;
  window.appShortcuts = {};
  window.initFilePanel();
  registerPanelTerminals(dom, ['s1', 's2']);

  const ctx = dom.getInternalVMContext();
  const read = (expr) => vm.runInContext(expr, ctx);

  return {
    window,
    document: window.document,
    calls,
    editors,
    fireFileChanged: (sessionId, filePath) => {
      for (const cb of fileChangedListeners) cb(sessionId, filePath);
    },
    setActivity: read('setActivity'),
    clampListHeight: read('clampChangesListHeight'),
    icons: read('FP_ICONS'),
    stashOf: (sessionId) => {
      const state = read('filePanelState').get(sessionId);
      return state ? state.changesStash : undefined;
    },
    stateOf: (sessionId) => read('filePanelState').get(sessionId),
    destroy: () => window.close(),
  };
}

// An icon as the DOM serialises it, so it compares with a button's innerHTML.
function iconHtml(ctx, name) {
  const holder = ctx.document.createElement('span');
  holder.innerHTML = ctx.icons[name];
  return holder.innerHTML;
}

function flush() {
  // The chains run several IPC round trips deep (save -> status -> content pair
  // -> bundle loader), so drain a generous number of microtask turns.
  let p = Promise.resolve();
  for (let i = 0; i < 12; i++) p = p.then(() => Promise.resolve());
  return p;
}

function clickRow(ctx, filePath) {
  ctx.document.querySelector(`.changes-file-row[data-path="${filePath}"]`)
    .dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
}

function closeEditorBtn(ctx) {
  return ctx.document.getElementById('changes-diff-close-btn');
}

test('shared back and Escape restore the Changes list DOM, scroll and selection without git calls', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    const list = ctx.document.getElementById('changes-list');
    const first = list.firstChild;
    list.scrollTop = 94;
    clickRow(ctx, 'src/a.js');
    await flush();
    const counts = [ctx.calls.status.length, ctx.calls.file.length, ctx.calls.diff.length];
    const back = ctx.document.getElementById('file-panel-back-btn');
    assert.ok(back);
    back.click();
    assert.equal(list.firstChild, first);
    assert.equal(list.scrollTop, 94);
    assert.ok(first.classList.contains('selected'));
    assert.equal(ctx.document.getElementById('changes-diff-view').style.display, 'none');
    assert.deepEqual([ctx.calls.status.length, ctx.calls.file.length, ctx.calls.diff.length], counts);
    clickRow(ctx, 'src/a.js');
    await flush();
    ctx.document.getElementById('changes-diff-view').dispatchEvent(new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(ctx.document.getElementById('changes-diff-view').style.display, 'none');
    assert.equal(list.firstChild, first);
  } finally { ctx.destroy(); }
});

async function openFile(ctx, sessionId, filePath) {
  ctx.window.switchPanel(sessionId);
  await ctx.window.openChangesTab(sessionId);
  await flush();
  clickRow(ctx, filePath);
  await flush();
}

test('Escape in a Changes diff with no return action reaches other listeners', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    const diff = ctx.document.getElementById('changes-diff-view');
    let reached = 0;
    ctx.document.addEventListener('keydown', event => { if (event.key === 'Escape') reached++; });
    const event = new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    diff.dispatchEvent(event);
    await flush();
    assert.equal(event.defaultPrevented, false);
    assert.equal(reached, 1);
    assert.equal(ctx.stateOf('s1').currentTab.selectedFile, null);
  } finally { ctx.destroy(); }
});

test('Escape that returns a clean Changes diff to its list is swallowed immediately', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    let reached = 0;
    ctx.document.addEventListener('keydown', () => { reached++; });
    const event = new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    ctx.document.getElementById('changes-diff-view').dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(reached, 0);
    assert.equal(ctx.stateOf('s1').currentTab.selectedFile, null);
  } finally { ctx.destroy(); }
});

test('Escape leaves a dirty Changes diff open and propagates when discard is cancelled', async () => {
  const ctx = setupFilePanelDom({ confirmImpl: () => false });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'unsaved edits';
    let reached = 0;
    ctx.document.addEventListener('keydown', () => { reached++; });
    const event = new ctx.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    ctx.document.getElementById('changes-diff-view').dispatchEvent(event);
    await flush();
    assert.equal(event.defaultPrevented, false);
    assert.equal(reached, 1);
    assert.ok(ctx.stateOf('s1').currentTab.selectedFile);
    assert.equal(ctx.editors[0].box.text, 'unsaved edits');
  } finally { ctx.destroy(); }
});

// --- Rendering ---------------------------------------------------------

test('openChangesTab loads status and renders the summary, branch info, and one row per file', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const summary = ctx.document.getElementById('changes-summary');
    assert.match(summary.textContent, /2 files changed \+3/);
    assert.match(summary.textContent, /−1/, 'unicode minus for deleted count');

    const branchInfo = ctx.document.getElementById('changes-branch-info');
    assert.match(branchInfo.textContent, /main/);
    assert.match(branchInfo.textContent, /↑1/, 'ahead-by-one arrow');

    const rows = ctx.document.querySelectorAll('.changes-file-row');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].dataset.path, 'src/a.js');
    assert.equal(rows[1].dataset.path, 'new.txt');
    assert.equal(ctx.calls.status.length, 1);
    assert.deepEqual(ctx.calls.status, ['s1']);
  } finally { ctx.destroy(); }
});

test('an error from gitChangesStatus renders as an error message, not a crash', async () => {
  const ctx = setupFilePanelDom({ statusImpl: () => ({ ok: false, error: 'not a git repository' }) });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const err = ctx.document.querySelector('.changes-error');
    assert.ok(err, 'an error element must be rendered');
    assert.match(err.textContent, /not a git repository/);
  } finally { ctx.destroy(); }
});

const REMOTE_STATUS = () => makeStatusResult({ kind: 'remote' });

test('clicking a file row on a remote session opens a read-only diff colored by line prefix', async () => {
  const ctx = setupFilePanelDom({ statusImpl: REMOTE_STATUS });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const row = ctx.document.querySelector('.changes-file-row[data-path="src/a.js"]');
    row.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    assert.equal(ctx.calls.file.length, 0, 'a remote session never asks for an editable content pair');
    assert.equal(ctx.calls.diff.length, 1);
    assert.deepEqual(ctx.calls.diff[0], { sessionId: 's1', filePath: 'src/a.js', staged: true, untracked: false });

    const addLine = ctx.document.querySelector('.changes-diff-add');
    const delLine = ctx.document.querySelector('.changes-diff-del');
    const hunkLine = ctx.document.querySelector('.changes-diff-hunk');
    assert.ok(addLine && addLine.textContent === '+new');
    assert.ok(delLine && delLine.textContent === '-old');
    assert.ok(hunkLine && hunkLine.textContent.startsWith('@@'));

    // Back returns to the file list without another status call.
    closeEditorBtn(ctx).click();
    assert.equal(ctx.document.getElementById('changes-list').style.display, 'block');
    assert.equal(ctx.calls.status.length, 1, 'returning to the list must not re-fetch status');
  } finally { ctx.destroy(); }
});

const UNTRACKED_DIFF_RESULT = {
  ok: true,
  content: 'diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+first\n+second\n',
  truncated: false,
  added: 2,
  deleted: 0,
};

test('clicking an untracked file fetches its diff like any other row, flagged untracked (mutation target: the old short-circuit)', async () => {
  const ctx = setupFilePanelDom({ statusImpl: REMOTE_STATUS, diffImpl: () => UNTRACKED_DIFF_RESULT });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const row = ctx.document.querySelector('.changes-file-row[data-path="new.txt"]');
    row.dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    assert.equal(ctx.calls.diff.length, 1, 'an untracked file is fetched, not short-circuited');
    assert.deepEqual(ctx.calls.diff[0], { sessionId: 's1', filePath: 'new.txt', staged: false, untracked: true });

    const body = ctx.document.querySelector('.changes-diff-body');
    assert.ok(!/nothing to diff/.test(body.textContent), 'the old placeholder note is gone');
    const addLines = Array.from(ctx.document.querySelectorAll('.changes-diff-add')).map((el) => el.textContent);
    assert.deepEqual(addLines, ['+first', '+second']);
    const headerLines = Array.from(ctx.document.querySelectorAll('.changes-diff-file-header')).map((el) => el.textContent);
    assert.deepEqual(headerLines, ['--- /dev/null', '+++ b/new.txt'], '--no-index header paths are classified as headers, not as a deletion and an addition');
  } finally { ctx.destroy(); }
});

test('an untracked file\'s counts and the header totals pick up the additions its diff reported', async () => {
  const ctx = setupFilePanelDom({ statusImpl: REMOTE_STATUS, diffImpl: () => UNTRACKED_DIFF_RESULT });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const before = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.equal(before.textContent, 'count on open', 'a remote untracked row says its count is pending, never blank');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /2 files changed \+3 −1 \(1 file not counted\)/);

    ctx.document.querySelector('.changes-file-row[data-path="new.txt"]')
      .dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    closeEditorBtn(ctx).click();

    const counts = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.ok(counts, 'the row now renders counts like any other row');
    assert.equal(counts.textContent, '+2−0');

    const summary = ctx.document.getElementById('changes-summary');
    assert.equal(summary.textContent, '2 files changed +5 −1', 'the untracked additions (2) join the tracked ones (3), and nothing is left out any more');
    assert.equal(ctx.calls.status.length, 1, 'no extra status fetch — the counts came with the diff');
  } finally { ctx.destroy(); }
});

test('an untracked binary file keeps null counts — the row says binary and the totals do not move', async () => {
  const binary = { ok: true, content: 'diff --git a/new.txt b/new.txt\nBinary files /dev/null and b/new.txt differ\n', truncated: false, added: null, deleted: null, countStatus: 'binary' };
  const ctx = setupFilePanelDom({
    fileImpl: () => ({ ok: false, error: 'binary file', reason: 'binary' }),
    diffImpl: () => binary,
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.querySelector('.changes-file-row[data-path="new.txt"]')
      .dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    const body = ctx.document.querySelector('.changes-diff-body');
    assert.match(body.textContent, /Binary files .* differ/);

    closeEditorBtn(ctx).click();

    const cell = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.equal(cell.textContent, 'binary', 'the marker moves from pending to what the diff found');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /\+3 −1 \(1 file not counted\)/, 'unknown counts must not be folded in as zero, and the header says so');
  } finally { ctx.destroy(); }
});

test('every count status renders its own marker, never a blank cell, and a tracked binary row is marked too', async () => {
  const status = {
    ok: true,
    kind: 'local',
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0 },
    files: [
      { path: 'img.png', origPath: null, staged: false, unstaged: true, untracked: false, renamed: false, state: 'M', added: null, deleted: null, countStatus: 'binary' },
      { path: 'a.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: 4, deleted: 0, countStatus: null },
      { path: 'big.log', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'too-large' },
      { path: 'late.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'over-cap' },
      { path: 'far.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'on-open' },
      { path: 'gone.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'unavailable' },
      { path: 'vendor/', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'collapsed' },
    ],
    totals: { files: 7, added: 4, deleted: 0, uncounted: 6 },
  };
  const ctx = setupFilePanelDom({ statusImpl: () => status });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const cell = (p) => ctx.document.querySelector(`.changes-file-row[data-path="${p}"] .changes-file-counts`).textContent;
    assert.equal(cell('img.png'), 'binary');
    assert.equal(cell('a.txt'), '+4−0');
    assert.equal(cell('big.log'), 'too large');
    assert.equal(cell('late.txt'), 'not counted');
    assert.equal(cell('far.txt'), 'count on open');
    assert.equal(cell('gone.txt'), 'no count');
    assert.equal(cell('vendor/'), 'directory', 'a collapsed directory entry is not promised a count on open');
    const title = (p) => ctx.document.querySelector(`.changes-file-row[data-path="${p}"] .changes-count-note`).title;
    assert.doesNotMatch(title('vendor/'), /open/i);
    assert.doesNotMatch(title('big.log'), /open/i, 'a file over the count limit is not promised a count on open');
    assert.equal(ctx.document.getElementById('changes-summary').textContent, '7 files changed +4 −0 (6 files not counted)');
  } finally { ctx.destroy(); }
});

test('an untracked count lands on the untracked record, never on a tracked row with the same path (mutation target: matching on path alone)', async () => {
  // `git rm --cached new.txt` leaves both a staged deletion and an untracked file at one path.
  const status = {
    ok: true,
    kind: 'remote',
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0 },
    files: [
      { path: 'new.txt', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'D', added: 0, deleted: 9, countStatus: null },
      { path: 'new.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'on-open' },
    ],
    totals: { files: 2, added: 0, deleted: 9, uncounted: 1 },
  };
  const ctx = setupFilePanelDom({ statusImpl: () => status, diffImpl: () => UNTRACKED_DIFF_RESULT });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.querySelectorAll('.changes-file-row')[1].dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();
    closeEditorBtn(ctx).click();

    const cells = [...ctx.document.querySelectorAll('.changes-file-row .changes-file-counts')].map((c) => c.textContent);
    assert.deepEqual(cells, ['+0−9', '+2−0'], 'the deletion keeps its own counts; the untracked file gets its count');
    assert.equal(ctx.document.getElementById('changes-summary').textContent, '2 files changed +2 −9');
  } finally { ctx.destroy(); }
});

test('a count computed against one status result is never applied to a later one (mutation target: dropping the identity check)', async () => {
  // v2 is what git says after the user staged and trimmed new.txt while the
  // untracked diff of v1 was still in flight: the file is tracked now, with
  // authoritative numstat counts that must not be overwritten.
  const v2 = {
    ok: true,
    branch: { head: 'main', upstream: 'origin/main', ahead: 1, behind: 0 },
    files: [
      { path: 'src/a.js', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'M', added: 3, deleted: 1 },
      { path: 'new.txt', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'A', added: 2, deleted: 7 },
    ],
    totals: { files: 2, added: 5, deleted: 8 },
  };
  let statusCall = 0;
  let releaseDiff;
  const ctx = setupFilePanelDom({
    statusImpl: () => (statusCall++ === 0 ? makeStatusResult({ kind: 'remote' }) : { ...v2, kind: 'remote' }),
    diffImpl: () => new Promise((resolve) => { releaseDiff = () => resolve(UNTRACKED_DIFF_RESULT); }),
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.querySelector('.changes-file-row[data-path="new.txt"]')
      .dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    // A busy→idle edge lands while the diff is still in flight.
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();
    assert.equal(ctx.calls.status.length, 2, 'the refresh happened');

    releaseDiff();
    await flush();

    closeEditorBtn(ctx).click();

    const counts = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.equal(counts.textContent, '+2−7', 'git\'s own counts must survive the stale diff');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /2 files changed \+5 −8/);
  } finally { ctx.destroy(); }
});

test('an overrun -uall listing degrades instead of blanking the panel: tracked rows render, with a note', async () => {
  const collapsed = {
    ok: true,
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0 },
    files: [
      { path: 'src/a.js', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'M', added: 3, deleted: 1 },
      { path: 'vendor/', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null },
    ],
    totals: { files: 2, added: 3, deleted: 1 },
    untrackedCollapsed: true,
  };
  const ctx = setupFilePanelDom({ statusImpl: () => collapsed });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2, 'tracked changes still render');
    const note = ctx.document.querySelector('.changes-degraded-note');
    assert.ok(note, 'the panel says why the untracked listing is coarse');
    assert.match(note.textContent, /collapsed/);
    assert.equal(ctx.document.querySelector('.changes-error'), null, 'this is a degraded listing, not an error');
  } finally { ctx.destroy(); }
});

test('the row list is capped, with a note for the remainder (mutation target: rendering one node per file unbounded)', async () => {
  const many = {
    ok: true,
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0 },
    files: Array.from({ length: 1200 }, (_, i) => ({
      path: `f${i}.txt`, origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null,
    })),
    totals: { files: 1200, added: 0, deleted: 0 },
  };
  const ctx = setupFilePanelDom({ statusImpl: () => many });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const rows = ctx.document.querySelectorAll('.changes-file-row');
    assert.ok(rows.length < 1200, 'the list must not build one node per file without a bound');
    assert.equal(rows.length, 500);
    const more = ctx.document.querySelector('.changes-more-note');
    assert.ok(more, 'the user must be told rows are missing');
    assert.equal(more.textContent, '+700 more files not shown');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /1200 files changed/, 'the header still counts every file');
  } finally { ctx.destroy(); }
});

test('a failed untracked diff surfaces the error and leaves the counts alone', async () => {
  const ctx = setupFilePanelDom({
    fileImpl: () => ({ ok: false, error: 'fatal: bad thing', reason: 'repo' }),
    diffImpl: () => ({ ok: false, error: 'fatal: bad thing' }),
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.querySelector('.changes-file-row[data-path="new.txt"]')
      .dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    const body = ctx.document.querySelector('.changes-diff-body');
    assert.match(body.textContent, /fatal: bad thing/);

    closeEditorBtn(ctx).click();
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts').textContent, 'count on open');
  } finally { ctx.destroy(); }
});

test('the Refresh button re-invokes gitChangesStatus', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.calls.status.length, 1);

    ctx.document.getElementById('changes-refresh-btn').click();
    await flush();

    assert.equal(ctx.calls.status.length, 2);
  } finally { ctx.destroy(); }
});

test('a count computed from the content pair is never applied to a later status either (mutation target: dropping the identity check on the editable path)', async () => {
  const v2 = {
    ok: true,
    kind: 'local',
    branch: { head: 'main', upstream: 'origin/main', ahead: 1, behind: 0 },
    files: [
      { path: 'src/a.js', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'M', added: 3, deleted: 1 },
      { path: 'new.txt', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'A', added: 2, deleted: 7 },
    ],
    totals: { files: 2, added: 5, deleted: 8 },
  };
  let statusCall = 0;
  let releasePair;
  const ctx = setupFilePanelDom({
    statusImpl: () => (statusCall++ === 0 ? makeStatusResult() : v2),
    fileImpl: () => new Promise((resolve) => {
      releasePair = () => resolve({ ok: true, original: '', current: 'first\nsecond\n', version: 'v1' });
    }),
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    clickRow(ctx, 'new.txt');
    await flush();

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();
    assert.equal(ctx.calls.status.length, 2, 'the refresh happened while the pair was in flight');

    releasePair();
    await flush();

    closeEditorBtn(ctx).click();
    const counts = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.equal(counts.textContent, '+2−7', 'git\'s own counts must survive the stale pair');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /2 files changed \+5 −8/);
  } finally { ctx.destroy(); }
});

// --- No-polling refresh trigger + zero-invocation proof -----------------

test('setActivity(id, false) refreshes an open Changes tab for that session only', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.calls.status.length, 1, 'the initial open');

    // A different, unrelated session going idle must not trigger a fetch for s1's tab.
    ctx.setActivity('s2', true);
    ctx.setActivity('s2', false);
    await flush();
    assert.equal(ctx.calls.status.length, 1, 'an unrelated session\'s idle transition must not refresh s1');

    // s1 itself finishing a turn (busy -> idle) must refresh its own open tab.
    ctx.setActivity('s1', true);
    await flush();
    assert.equal(ctx.calls.status.length, 1, 'going busy must never trigger a git invocation');

    ctx.setActivity('s1', false);
    await flush();
    assert.equal(ctx.calls.status.length, 2, 'going idle must refresh the open Changes tab exactly once');
  } finally { ctx.destroy(); }
});

test('zero git invocations while a session stays busy, or idle with no new event', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    const baseline = ctx.calls.status.length;
    assert.equal(baseline, 1);

    ctx.setActivity('s1', true);
    await flush();
    ctx.setActivity('s1', true); // duplicate busy signal — no transition
    await flush();
    assert.equal(ctx.calls.status.length, baseline, 'no invocation while busy');

    ctx.setActivity('s1', false);
    await flush();
    const afterFirstIdle = ctx.calls.status.length;
    assert.equal(afterFirstIdle, baseline + 1);

    // Idle again with no new busy->idle transition in between: setActivity's
    // own response-ready lock swallows the duplicate, so no second refresh.
    ctx.setActivity('s1', false);
    await flush();
    assert.equal(ctx.calls.status.length, afterFirstIdle, 'a duplicate idle signal with no new event must not re-invoke git');
  } finally { ctx.destroy(); }
});

// --- armReady:false duplicate idle (adversarial review, MINOR finding 5) ---
// A remote row's decay/detach path calls setActivity(id, false, ..., {armReady:false})
// (see .ai/contexts/session-cache.md, "Remote hosts — busy spinner") — that
// opt-out means the response-ready lock never arms, so two such idle calls in
// a row with no busy in between must not double-fire the refresh on their own.

test('two consecutive setActivity(id, false, ..., {armReady:false}) idles refresh only once (mutation target: firing notifySessionIdle on every !active call)', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.calls.status.length, 1, 'the initial open');

    ctx.setActivity('s1', true, 'remote-seed');
    await flush();
    ctx.setActivity('s1', false, 'remote-decay', { armReady: false });
    await flush();
    assert.equal(ctx.calls.status.length, 2, 'the busy->idle edge must refresh once');

    ctx.setActivity('s1', false, 'remote-decay', { armReady: false });
    await flush();
    assert.equal(ctx.calls.status.length, 2, 'a second armReady:false idle with no new busy edge must not refresh again');
  } finally { ctx.destroy(); }
});

test('busy, then idle, then busy again, then idle again: two edges, two refreshes — not swallowed by the armReady:false dedup', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.calls.status.length, 1);

    ctx.setActivity('s1', true, 'remote-seed');
    ctx.setActivity('s1', false, 'remote-decay', { armReady: false });
    await flush();
    assert.equal(ctx.calls.status.length, 2, 'first busy->idle edge');

    ctx.setActivity('s1', true, 'remote-seed');
    ctx.setActivity('s1', false, 'remote-decay', { armReady: false });
    await flush();
    assert.equal(ctx.calls.status.length, 3, 'second busy->idle edge must still refresh');
  } finally { ctx.destroy(); }
});

test('a session with no Changes tab open never calls gitChangesStatus, however often it goes idle', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.setActivity('s9', true);
    ctx.setActivity('s9', false);
    ctx.setActivity('s9', true);
    ctx.setActivity('s9', false);
    await flush();
    assert.equal(ctx.calls.status.length, 0);
  } finally { ctx.destroy(); }
});

// --- Toggle button -------------------------------------------------------

test('the Changes header button opens and closes the tab for the active session', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    const btn = ctx.document.getElementById('changes-toggle-btn');
    assert.ok(btn, 'the Changes toggle button must be created in the terminal header');

    btn.click();
    await flush();
    assert.equal(ctx.calls.status.length, 1);
    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true);
    assert.equal(btn.classList.contains('active'), true, 'the toggle shows the tab is open');
    assert.equal(btn.getAttribute('aria-pressed'), 'true');

    btn.click();
    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), false);
    assert.equal(btn.classList.contains('active'), false, 'the toggle shows the tab is closed');
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  } finally { ctx.destroy(); }
});

test('the Changes toggle follows the session the header shows', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    const btn = ctx.document.getElementById('changes-toggle-btn');
    btn.click();
    await flush();
    assert.equal(btn.classList.contains('active'), true);

    ctx.window.switchPanel('s2');
    assert.equal(btn.classList.contains('active'), false, 's2 has no Changes tab open');

    ctx.window.switchPanel('s1');
    assert.equal(btn.classList.contains('active'), true, 's1 still has its Changes tab');
  } finally { ctx.destroy(); }
});

test('the Changes toggle stays off while the panel shows Touched or an MCP diff', async () => {
  for (const takeover of ['touched', 'diff']) {
    const ctx = setupFilePanelDom();
    try {
      ctx.window.switchPanel('s1');
      const btn = ctx.document.getElementById('changes-toggle-btn');
      btn.click();
      await flush();
      assert.equal(btn.classList.contains('active'), true);

      if (takeover === 'touched') {
        ctx.window.openTouchedTab('s1');
      } else {
        ctx.window.openDiffTab('s1', 'd1', { oldFilePath: '/repo/other.js', oldContent: 'a\n', newContent: 'b\n' });
      }
      await flush();
      assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true, `the ${takeover} tab is shown`);
      assert.equal(btn.classList.contains('active'), false, `a ${takeover} tab is not the Changes tab`);
      assert.equal(btn.getAttribute('aria-pressed'), 'false');
    } finally { ctx.destroy(); }
  }
});

// --- Editing in place ----------------------------------------------------

test('a local changed file opens in an editable diff over the content pair, with Save and the mode toggle', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');

    assert.deepEqual(ctx.calls.file, [{ sessionId: 's1', filePath: 'src/a.js', staged: true }]);
    assert.equal(ctx.calls.diff.length, 0, 'the editable path does not also fetch a unified diff');

    assert.equal(ctx.editors.length, 1);
    assert.deepEqual(ctx.editors[0].opened, { original: 'old\n', modified: 'new\n', filename: 'src/a.js' });
    assert.equal(ctx.editors[0].box.mode, 'inline', 'the default at this panel width');
    assert.ok(ctx.document.querySelector('#changes-diff-host .fake-editor'), 'the editor is mounted in the diff host');
    assert.equal(ctx.document.querySelector('.changes-diff-body'), null, 'no inert diff text alongside the editor');

    assert.equal(ctx.document.getElementById('changes-diff-save-btn').style.display, '');
    assert.equal(ctx.document.getElementById('changes-diff-mode-btn').style.display, '');
    assert.equal(ctx.document.getElementById('changes-diff-path').textContent, 'src/a.js');
  } finally { ctx.destroy(); }
});

test('a remote session keeps the read-only renderer and offers no Save button (mutation target: the remote-write refusal)', async () => {
  const ctx = setupFilePanelDom({ statusImpl: REMOTE_STATUS });
  try {
    await openFile(ctx, 's1', 'src/a.js');

    assert.equal(ctx.editors.length, 0, 'a remote session never builds an editor');
    assert.equal(ctx.document.getElementById('changes-diff-save-btn').style.display, 'none');
    assert.equal(ctx.document.getElementById('changes-diff-mode-btn').style.display, 'none');
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /Remote session — read-only/);

    ctx.document.getElementById('changes-diff-save-btn').click();
    ctx.document.getElementById('changes-diff-view').dispatchEvent(new ctx.window.CustomEvent('cm-save', { bubbles: true }));
    await flush();
    assert.deepEqual(ctx.calls.save, [], 'neither the button nor Ctrl+S may write to a remote host');
  } finally { ctx.destroy(); }
});

test('a file the main process refuses to open for editing falls back to the read-only diff and says which limit it hit', async () => {
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ok: false, error: 'file too large to edit', reason: 'too-large' }) });
  try {
    await openFile(ctx, 's1', 'src/a.js');

    assert.equal(ctx.editors.length, 0);
    assert.equal(ctx.calls.diff.length, 1, 'the read-only diff is the fallback');
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /file too large to edit/);
    assert.ok(ctx.document.querySelector('.changes-diff-add'), 'the unified diff still renders');
    assert.equal(ctx.document.getElementById('changes-diff-save-btn').style.display, 'none');
  } finally { ctx.destroy(); }
});

test('an idle refresh with the same file open reuses the editor instead of rebuilding it (mutation target: tearing the render down every time)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const editor = ctx.editors[0];

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.calls.status.length, 2, 'the file list still refreshes');
    assert.equal(ctx.editors.length, 1, 'no second editor was built');
    assert.equal(editor.box.destroyed, false, 'the editor under the cursor survives the refresh');
    assert.equal(ctx.document.querySelector('#changes-diff-host .fake-editor'), editor.dom, 'and stays mounted');
  } finally { ctx.destroy(); }
});

test('an idle refresh does not detach the editor from the DOM either (mutation target: clearing the host on every render)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const host = ctx.document.getElementById('changes-diff-host');

    const records = [];
    const observer = new ctx.window.MutationObserver((list) => records.push(...list));
    observer.observe(host, { childList: true });

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();
    await flush();

    observer.disconnect();
    assert.deepEqual(records, [], 'the editor node is neither removed nor re-inserted — a detach loses focus and scroll');
  } finally { ctx.destroy(); }
});

test('an idle refresh never replaces a dirty buffer, and says the file moved under it (mutation target: the dirty-buffer guard)', async () => {
  let current = 'new\n';
  let version = 'v1';
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ok: true, original: 'old\n', current, version }) });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const editor = ctx.editors[0];

    editor.box.text = 'typed by the user\n';
    current = 'written by the session\n';
    version = 'v2';

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.editors.length, 1, 'no second editor');
    assert.equal(editor.box.destroyed, false);
    assert.equal(editor.box.text, 'typed by the user\n', 'the unsaved edit survives');
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /changed on disk/);
  } finally { ctx.destroy(); }
});

test('a dirty buffer over an unchanged file says nothing at all (mutation target: claiming staleness the code never checked)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'typed by the user\n';

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.editors[0].box.text, 'typed by the user\n');
    assert.equal(ctx.document.getElementById('changes-diff-notice').style.display, 'none',
      'nothing changed on disk, so there is nothing to warn about');
  } finally { ctx.destroy(); }
});

test('an idle refresh does reload a clean buffer when the file changed underneath', async () => {
  let current = 'new\n';
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ok: true, original: 'old\n', current }) });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const first = ctx.editors[0];

    current = 'written by the session\n';
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.calls.file.length, 2);
    assert.equal(ctx.editors.length, 2, 'a clean buffer picks up the new content');
    assert.equal(first.box.destroyed, true);
    assert.equal(ctx.editors[1].opened.modified, 'written by the session\n');
  } finally { ctx.destroy(); }
});

test('Save writes the edited buffer through git-changes-save and refreshes the status so the counts follow', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'edited\n';

    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    assert.deepEqual(ctx.calls.save, [{ sessionId: 's1', filePath: 'src/a.js', content: 'edited\n', version: 'v1' }]);
    assert.equal(ctx.calls.status.length, 2, 'the row counts are re-read after a save');
    assert.equal(ctx.document.getElementById('changes-diff-notice').style.display, 'none');
  } finally { ctx.destroy(); }
});

test('Ctrl/Cmd+S from the editor saves the same way the button does', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'edited by keyboard\n';

    ctx.editors[0].dom.dispatchEvent(new ctx.window.CustomEvent('cm-save', { bubbles: true }));
    await flush();

    assert.deepEqual(ctx.calls.save, [{ sessionId: 's1', filePath: 'src/a.js', content: 'edited by keyboard\n', version: 'v1' }]);
  } finally { ctx.destroy(); }
});

test('a refused save surfaces the reason and keeps the buffer', async () => {
  const ctx = setupFilePanelDom({ saveImpl: () => ({ ok: false, error: 'path resolves outside the repository', reason: 'outside' }) });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'edited\n';

    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /Save failed: path resolves outside the repository/);
    assert.equal(ctx.editors.length, 1);
    assert.equal(ctx.editors[0].box.text, 'edited\n');
    assert.equal(ctx.calls.status.length, 1, 'a failed save must not claim the tree changed');
  } finally { ctx.destroy(); }
});

test('the mode toggle cycles side-by-side → inline → plain, persists under its own key, and carries unsaved edits over', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'edited\n';

    const modeBtn = ctx.document.getElementById('changes-diff-mode-btn');
    assert.equal(modeBtn.dataset.mode, 'inline');
    assert.equal(modeBtn.textContent, '', 'an icon, not a word');
    assert.match(modeBtn.title, /^Inline diff — click for plain editor/);
    assert.equal(modeBtn.innerHTML, iconHtml(ctx, 'inline'), 'the icon is the current mode');

    modeBtn.click();
    await flush();
    assert.equal(modeBtn.innerHTML, iconHtml(ctx, 'plain'), 'the icon follows the mode, not the next one');
    assert.equal(ctx.window.localStorage.getItem('changesDiffMode'), 'plain');
    assert.equal(ctx.window.localStorage.getItem('filePanelDiffMode'), null, 'the MCP diff tab keeps its own key');
    assert.equal(ctx.editors[1].box.mode, 'plain');
    assert.equal(ctx.editors[1].opened.modified, 'edited\n', 'an unsaved edit is carried into the new view');

    modeBtn.click();
    await flush();
    assert.equal(ctx.editors[2].box.mode, 'side-by-side');
    assert.equal(modeBtn.innerHTML, iconHtml(ctx, 'side-by-side'));

    modeBtn.click();
    await flush();
    assert.equal(ctx.editors[3].box.mode, 'inline');
    assert.equal(modeBtn.innerHTML, iconHtml(ctx, 'inline'));
    assert.equal(ctx.window.localStorage.getItem('changesDiffMode'), 'inline');
  } finally { ctx.destroy(); }
});

test('an inline editor is read back from the view itself, a side-by-side one from its right-hand side', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');

    ctx.document.getElementById('changes-diff-mode-btn').click();  // inline -> plain
    ctx.document.getElementById('changes-diff-mode-btn').click();  // plain -> side-by-side
    await flush();
    const sideBySide = ctx.editors[ctx.editors.length - 1];
    assert.ok(sideBySide.b, 'the side-by-side view edits its b side');
    sideBySide.box.text = 'from the b side\n';
    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();
    assert.equal(ctx.calls.save[0].content, 'from the b side\n');

    ctx.document.getElementById('changes-diff-mode-btn').click();  // side-by-side -> inline
    await flush();
    const inline = ctx.editors[ctx.editors.length - 1];
    assert.equal(inline.b, undefined, 'the inline view has no b side');
    inline.box.text = 'from the single view\n';
    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();
    assert.equal(ctx.calls.save[1].content, 'from the single view\n');
  } finally { ctx.destroy(); }
});

test('an untracked local file opens with an empty original and its own lines as the added count', async () => {
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ok: true, original: '', current: 'first\nsecond\n' }) });
  try {
    await openFile(ctx, 's1', 'new.txt');

    assert.deepEqual(ctx.calls.file, [{ sessionId: 's1', filePath: 'new.txt', staged: false }]);
    assert.equal(ctx.editors[0].opened.original, '');

    closeEditorBtn(ctx).click();
    const counts = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.equal(counts.textContent, '+2−0');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /2 files changed \+5 −1/);
  } finally { ctx.destroy(); }
});

test('closing the panel and going back to the list both destroy the editor (mutation target: a leaked view)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    closeEditorBtn(ctx).click();
    assert.equal(ctx.editors[0].box.destroyed, true, 'Back destroys the editor');
    assert.equal(ctx.document.querySelector('#changes-diff-host .fake-editor'), null);

    clickRow(ctx, 'src/a.js');
    await flush();
    assert.equal(ctx.editors.length, 2);

    ctx.document.getElementById('changes-toggle-btn').click();
    assert.equal(ctx.editors[1].box.destroyed, true, 'closing the tab destroys the editor');
  } finally { ctx.destroy(); }
});

// --- The list and the editor together ------------------------------------

test('opening a file leaves the list on screen, with its row marked (mutation target: hiding the list)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');

    assert.equal(ctx.document.getElementById('changes-list').style.display, 'block',
      'the list is the point: reviewing a set of files must not be a round trip');
    assert.equal(ctx.document.getElementById('changes-summary').style.display, 'block');
    assert.equal(ctx.document.getElementById('changes-diff-view').style.display, 'flex');
    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2, 'every row is still there');

    const selected = ctx.document.querySelectorAll('.changes-file-row.selected');
    assert.equal(selected.length, 1);
    assert.equal(selected[0].dataset.path, 'src/a.js');
  } finally { ctx.destroy(); }
});

test('clicking another row swaps the editor\'s file without leaving the list', async () => {
  const ctx = setupFilePanelDom({
    fileImpl: (_s, filePath) => ({ ok: true, original: '', current: 'content of ' + filePath + '\n', version: 'v1' }),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    assert.equal(ctx.editors[0].opened.modified, 'content of src/a.js\n');

    clickRow(ctx, 'new.txt');
    await flush();

    assert.equal(ctx.document.getElementById('changes-diff-path').textContent, 'new.txt');
    assert.equal(ctx.editors[ctx.editors.length - 1].opened.modified, 'content of new.txt\n');
    assert.equal(ctx.document.getElementById('changes-list').style.display, 'block');
    const selected = ctx.document.querySelectorAll('.changes-file-row.selected');
    assert.equal(selected.length, 1, 'exactly one row is current');
    assert.equal(selected[0].dataset.path, 'new.txt');
  } finally { ctx.destroy(); }
});

test('switching rows with unsaved edits asks first, and a refusal stays on the file (mutation target: the row-switch guard)', async () => {
  const ctx = setupFilePanelDom({ confirmImpl: () => false });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    clickRow(ctx, 'new.txt');
    await flush();

    assert.equal(ctx.calls.confirm.length, 1, 'the same question the other exits ask');
    assert.equal(ctx.calls.file.length, 1, 'the refused switch fetched nothing');
    assert.equal(ctx.document.getElementById('changes-diff-path').textContent, 'src/a.js');
    assert.equal(ctx.editors[0].box.destroyed, false);
    assert.equal(ctx.editors[0].box.text, 'my edit\n');
    assert.equal(ctx.document.querySelector('.changes-file-row.selected').dataset.path, 'src/a.js');
  } finally { ctx.destroy(); }
});

test('switching rows with unsaved edits proceeds once the user confirms', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    clickRow(ctx, 'new.txt');
    await flush();

    assert.equal(ctx.calls.confirm.length, 1);
    assert.equal(ctx.document.getElementById('changes-diff-path').textContent, 'new.txt');
    assert.equal(ctx.editors[0].box.destroyed, true, 'the discarded buffer is gone');
  } finally { ctx.destroy(); }
});

test('clicking the row that is already open re-reads it without asking anything', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    clickRow(ctx, 'src/a.js');
    await flush();

    assert.equal(ctx.calls.confirm.length, 0, 'the current file is not another file');
  } finally { ctx.destroy(); }
});

test('a row switch confirmed by the user leaves no stash to resurrect (mutation target: the row-switch exit)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'I ASKED TO DISCARD THIS\n';

    // A live stash, the way the other exits are pinned.
    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    assert.ok(ctx.stashOf('s1'), 'the stash is live before the switch');
    await ctx.window.openChangesTab('s1');
    await flush();

    clickRow(ctx, 'new.txt');
    await flush();
    assert.equal(ctx.calls.confirm.length, 1);
    assert.equal(ctx.stashOf('s1'), null, 'switching away from a discarded buffer must not stash it');

    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.stashOf('s1'), null);
    assert.equal(ctx.document.getElementById('changes-diff-view').style.display, 'none',
      'and nothing from before the switch comes back — the editor region is closed');
  } finally { ctx.destroy(); }
});

test('an idle refresh rebuilds the list without disturbing the open editor', async () => {
  let files = null;
  const ctx = setupFilePanelDom({
    statusImpl: () => (files ? makeStatusResult({ files, totals: { files: files.length, added: 9, deleted: 0 } }) : makeStatusResult()),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const editor = ctx.editors[0];
    const host = ctx.document.getElementById('changes-diff-host');

    const records = [];
    const observer = new ctx.window.MutationObserver((list) => records.push(...list));
    observer.observe(host, { childList: true });

    files = [
      { path: 'src/a.js', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'M', added: 9, deleted: 0 },
      { path: 'new.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null },
      { path: 'third.js', origPath: null, staged: false, unstaged: true, untracked: false, renamed: false, state: 'M', added: 1, deleted: 1 },
    ];
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();
    await flush();
    observer.disconnect();

    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 3, 'the list followed the session');
    assert.deepEqual(records, [], 'and the editor was not touched');
    assert.equal(editor.box.destroyed, false);
    assert.equal(ctx.document.querySelector('.changes-file-row.selected').dataset.path, 'src/a.js',
      'the open file is still marked after the rebuild');
  } finally { ctx.destroy(); }
});

test('the list keeps an explicit height only while the editor is open, and the drag persists it', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const list = ctx.document.getElementById('changes-list');
    const splitter = ctx.document.getElementById('changes-list-splitter');
    assert.equal(list.style.height, '', 'with no editor the list takes the panel');
    assert.equal(splitter.style.display, 'none');

    clickRow(ctx, 'src/a.js');
    await flush();
    assert.equal(splitter.style.display, 'block');
    assert.notEqual(list.style.height, '', 'the split gives the list a bounded height');

    // Drag the handle down: the list grows by the delta.
    const before = parseInt(list.style.height, 10);
    splitter.dispatchEvent(new ctx.window.MouseEvent('mousedown', { clientY: 100, bubbles: true }));
    ctx.document.dispatchEvent(new ctx.window.MouseEvent('mousemove', { clientY: 160, bubbles: true }));
    ctx.document.dispatchEvent(new ctx.window.MouseEvent('mouseup', { bubbles: true }));

    const after = parseInt(list.style.height, 10);
    assert.ok(after > before, `the drag grew the list: ${before} -> ${after}`);
    assert.equal(ctx.window.localStorage.getItem('changesListHeight'), String(after),
      'and what the drag asked for is what is stored');

    closeEditorBtn(ctx).click();
    await flush();
    assert.equal(list.style.height, '', 'closing the editor gives the list the panel back');
  } finally { ctx.destroy(); }
});

// --- Staleness: the file moving under the editor -------------------------

test('a save carries the version token from the read, and a refused stale save keeps the buffer and says so (mutation target: the staleness refusal)', async () => {
  const ctx = setupFilePanelDom({
    saveImpl: () => ({ ok: false, error: 'this file changed on disk since it was opened', reason: 'stale' }),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    assert.equal(ctx.calls.save[0].version, 'v1', 'the token the read handed out goes back with the write');
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /changed on disk/);
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /Save failed/);
    assert.equal(ctx.editors[0].box.text, 'my edit\n', 'the refusal costs the user nothing');
    assert.equal(ctx.calls.status.length, 1, 'a refused save must not claim the tree changed');
  } finally { ctx.destroy(); }
});

test('the open file is watched while it is editable, and unwatched on the way out', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    assert.deepEqual(ctx.calls.watch, [{ sessionId: 's1', filePath: 'src/a.js' }]);

    closeEditorBtn(ctx).click();
    await flush();
    assert.deepEqual(ctx.calls.unwatch, [{ sessionId: 's1', filePath: 'src/a.js' }]);
  } finally { ctx.destroy(); }
});

test('a watcher event reloads a clean buffer without waiting for the session to go idle', async () => {
  let current = 'new\n';
  let version = 'v1';
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ok: true, original: 'old\n', current, version }) });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    assert.equal(ctx.editors.length, 1);

    current = 'written by the session\n';
    version = 'v2';
    ctx.fireFileChanged('s1', 'src/a.js');
    await flush();

    assert.equal(ctx.editors.length, 2, 'the editor picked up the session\'s write');
    assert.equal(ctx.editors[1].opened.modified, 'written by the session\n');
  } finally { ctx.destroy(); }
});

test('a watcher event on a dirty buffer warns instead of reloading (mutation target: the watcher clobbering the buffer)', async () => {
  let current = 'new\n';
  let version = 'v1';
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ok: true, original: 'old\n', current, version }) });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    current = 'written by the session\n';
    version = 'v2';
    ctx.fireFileChanged('s1', 'src/a.js');
    await flush();

    assert.equal(ctx.editors.length, 1);
    assert.equal(ctx.editors[0].box.text, 'my edit\n');
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /changed on disk/);
  } finally { ctx.destroy(); }
});

test('Reload asks before discarding unsaved edits and re-reads the file when allowed', async () => {
  let current = 'new\n';
  let allow = false;
  const ctx = setupFilePanelDom({
    fileImpl: () => ({ ok: true, original: 'old\n', current, version: 'v1' }),
    confirmImpl: () => allow,
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';
    current = 'session content\n';

    ctx.document.getElementById('changes-diff-reload-btn').click();
    await flush();
    assert.equal(ctx.editors.length, 1, 'a declined confirm keeps the buffer');
    assert.equal(ctx.editors[0].box.text, 'my edit\n');

    allow = true;
    ctx.document.getElementById('changes-diff-reload-btn').click();
    await flush();
    assert.equal(ctx.editors.length, 2);
    assert.equal(ctx.editors[1].opened.modified, 'session content\n');
  } finally { ctx.destroy(); }
});

test('Reload re-arms the watch, since a replaced file is exactly what makes a watch go deaf', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    assert.equal(ctx.calls.watch.length, 1);

    ctx.document.getElementById('changes-diff-reload-btn').click();
    await flush();

    assert.equal(ctx.calls.watch.length, 2, 'the reload arms a fresh watch');
    assert.equal(ctx.calls.unwatch.length, 1, 'and drops the old one first');
  } finally { ctx.destroy(); }
});

test('a save whose IPC rejects is reported and leaves the button usable (mutation target: the rejected-save path)', async () => {
  const rejections = [];
  const ctx = setupFilePanelDom({ saveImpl: () => { throw new Error('ipc blew up'); } });
  const onRejection = (err) => rejections.push(err);
  process.on('unhandledRejection', onRejection);
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /ipc blew up/);
    assert.equal(ctx.document.getElementById('changes-diff-save-btn').disabled, false,
      'the next click must do something');
    assert.equal(ctx.editors[0].box.text, 'my edit\n');
    assert.deepEqual(rejections, [], 'and nothing escapes as an unhandled rejection');
  } finally {
    process.off('unhandledRejection', onRejection);
    ctx.destroy();
  }
});

// --- Losing work by accident ---------------------------------------------

test('1203 fix1: restored unsaved Changes buffers recover both disk actions', async t => {
  const diskPath = '/repo/new.txt';
  const ctx = setupFilePanelDom({ fileImpl: () => ({ ...DEFAULT_PAIR, path: diskPath }) });
  t.after(() => ctx.destroy());
  const opened = [];
  const revealed = [];
  ctx.window.api.openPath = async (...args) => { opened.push(args); return ''; };
  ctx.window.api.showItemInFolder = async p => { revealed.push(p); return { ok: true }; };
  await openFile(ctx, 's1', 'new.txt');
  ctx.editors.at(-1).box.text = 'unsaved draft\n';
  ctx.window.openDiffTab('s1', 'other', { oldFilePath: '/repo/other.md', oldContent: 'other', newContent: 'other' });
  await flush();
  assert.ok(ctx.stashOf('s1'), 'the draft was stashed');
  await ctx.window.openChangesTab('s1');
  await flush();
  const header = ctx.document.querySelector('#changes-diff-view .viewer-toolbar');
  const open = header.querySelector('[aria-label="Open in default app"]');
  const reveal = header.querySelector('[aria-label="Reveal in folder"]');
  assert.equal(open.hidden, false, 'restored draft exposes Open');
  assert.equal(reveal.hidden, false, 'restored draft exposes Reveal');
  open.click(); reveal.click();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [[diskPath, { viewer: true }]]);
  assert.deepEqual(revealed, [diskPath]);
  assert.equal(ctx.editors.at(-1).box.text, 'unsaved draft\n');
  assert.deepEqual(ctx.calls.save, []);
});

test('a session opening its own file keeps the unsaved buffer and restores it (mutation target: the stash)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'work in progress\n';

    // The session — not the user — takes the panel over.
    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    assert.equal(ctx.calls.confirm.length, 0, 'an IPC-driven swap cannot stop to ask');

    await ctx.window.openChangesTab('s1');
    await flush();

    const restored = ctx.editors[ctx.editors.length - 1];
    assert.equal(restored.opened.modified, 'work in progress\n', 'the buffer comes back as it was');
    const notice = ctx.document.getElementById('changes-diff-notice').textContent;
    assert.match(notice, /restored/i);
    assert.match(notice, /the session opened something else/i, 'the notice must name the real reason');
    assert.equal(ctx.document.getElementById('changes-diff-path').textContent, 'src/a.js');
  } finally { ctx.destroy(); }
});

// Each exit is given its own live stash, so none of them can pass on the back
// of another having already cleared it.
for (const exit of ['toggle', 'panel-close', 'back']) {
  test(`the ${exit} exit clears the stash once the user confirms the discard (mutation target: the discard call on that path)`, async () => {
    const ctx = setupFilePanelDom();
    try {
      await openFile(ctx, 's1', 'src/a.js');
      ctx.editors[0].box.text = 'I ASKED TO DISCARD THIS\n';

      // A takeover puts the buffer in the stash; reopening restores it, so the
      // tab is dirty again and this exit is the one that must drop it.
      ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
      await flush();
      assert.ok(ctx.stashOf('s1'), 'the stash is live before the exit');
      await ctx.window.openChangesTab('s1');
      await flush();

      if (exit === 'toggle') ctx.document.getElementById('changes-toggle-btn').click();
      else if (exit === 'panel-close') ctx.document.querySelector('#file-panel-changes .fp-close-btn').click();
      else closeEditorBtn(ctx).click();
      await flush();

      assert.equal(ctx.calls.confirm.length, 1, 'the user was asked');
      assert.equal(ctx.stashOf('s1'), null, 'a confirmed discard must leave nothing to resurrect');

      await ctx.window.openChangesTab('s1');
      await flush();
      assert.equal(ctx.document.getElementById('changes-list').style.display, 'block',
        'reopening shows the file list, not the buffer the user threw away');
      assert.equal(ctx.document.getElementById('changes-diff-view').style.display, 'none',
        'and the diff view, where the restore notice lives, is off screen');
      assert.equal(ctx.editors[ctx.editors.length - 1].box.destroyed, true,
        'the discarded editor is gone, not merely hidden');
    } finally { ctx.destroy(); }
  });
}

test('a confirmed discard also drops a buffer stashed by an earlier takeover', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'stashed by the session\n';

    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    assert.ok(ctx.stashOf('s1'), 'the takeover stashed it');

    await ctx.window.openChangesTab('s1');
    await flush();
    ctx.document.getElementById('changes-toggle-btn').click();
    assert.equal(ctx.stashOf('s1'), null, 'the restored buffer was discarded on purpose');

    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.document.getElementById('changes-list').style.display, 'block');
  } finally { ctx.destroy(); }
});

test('a declined discard keeps both the buffer and the tab', async () => {
  const ctx = setupFilePanelDom({ confirmImpl: () => false });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'keep me\n';

    ctx.document.getElementById('changes-toggle-btn').click();
    assert.equal(ctx.editors[0].box.destroyed, false);
    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true);
  } finally { ctx.destroy(); }
});

// The pair of questions this feature turns on: a buffer may only be dropped
// when the user was asked about it, and must be dropped when they said yes.
test('closing the panel over the session\'s own tab keeps the stash, because nothing was asked (mutation target: clearing without asking)', async () => {
  for (const takeover of ['touched', 'diff']) {
    const ctx = setupFilePanelDom();
    try {
      await openFile(ctx, 's1', 'src/a.js');
      ctx.editors[0].box.text = 'work the user never abandoned\n';

      if (takeover === 'touched') {
        ctx.window.openTouchedTab('s1');
      } else {
        ctx.window.openDiffTab('s1', 'd1', { oldFilePath: '/repo/other.js', oldContent: 'a\n', newContent: 'b\n' });
      }
      await flush();
      assert.ok(ctx.stashOf('s1'), `the ${takeover} takeover stashed the buffer`);

      // The panel now shows the session's tab. Closing it asks nothing about
      // edits that are not in front of the user.
      ctx.window.handleClose();
      assert.equal(ctx.calls.confirm.length, 0, 'no question was put');
      assert.ok(ctx.stashOf('s1'), 'so the answer cannot be "discard"');

      await ctx.window.openChangesTab('s1');
      await flush();
      const restored = ctx.editors[ctx.editors.length - 1];
      assert.equal(restored.opened.modified, 'work the user never abandoned\n');
    } finally { ctx.destroy(); }
  }
});

test('an exit that asks nothing never drops a stash, even from the Changes tab itself', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'stashed\n';
    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();

    // Back in Changes, the restored buffer is saved, so the tab is clean: an
    // exit from here asks nothing, and a clean tab is not an instruction.
    await ctx.window.openChangesTab('s1');
    await flush();
    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();
    assert.equal(ctx.calls.confirm.length, 0);

    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    closeEditorBtn(ctx).click();
    assert.equal(ctx.calls.confirm.length, 0, 'a clean buffer is never asked about');
  } finally { ctx.destroy(); }
});

test('a clean buffer is not stashed, so reopening the tab shows the file list', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');

    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    await ctx.window.openChangesTab('s1');
    await flush();

    assert.equal(ctx.document.getElementById('changes-list').style.display, 'block');
    assert.equal(ctx.document.getElementById('changes-diff-notice').style.display, 'none');
  } finally { ctx.destroy(); }
});

test('a restored buffer still refuses to save against a file that moved', async () => {
  const ctx = setupFilePanelDom({
    saveImpl: () => ({ ok: false, error: 'this file changed on disk since it was opened', reason: 'stale' }),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'work in progress\n';
    ctx.window.openDiffTab('s1', 'd-other', { oldFilePath: '/repo/other.js', oldContent: 'other\n', newContent: 'other\n' });
    await flush();
    await ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    assert.equal(ctx.calls.save[0].version, 'v1', 'the token travelled with the stash');
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /changed on disk/);
  } finally { ctx.destroy(); }
});

test('Back asks before discarding unsaved edits, and a refusal keeps the editor (mutation target: the confirm)', async () => {
  const ctx = setupFilePanelDom({ confirmImpl: () => false });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    closeEditorBtn(ctx).click();
    await flush();

    assert.equal(ctx.calls.confirm.length, 1);
    assert.equal(ctx.editors[0].box.destroyed, false, 'the buffer is still there');
    assert.equal(ctx.document.getElementById('changes-diff-view').style.display, 'flex');
  } finally { ctx.destroy(); }
});

test('closing the tab and closing the panel both ask before discarding unsaved edits', async () => {
  const ctx = setupFilePanelDom({ confirmImpl: () => false });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    ctx.document.getElementById('changes-toggle-btn').click();
    assert.equal(ctx.editors[0].box.destroyed, false, 'the Changes button must not drop the buffer silently');

    ctx.document.querySelector('#file-panel-changes .fp-close-btn').click();
    assert.equal(ctx.editors[0].box.destroyed, false, 'neither must the panel close button');
    assert.equal(ctx.calls.confirm.length, 2);
  } finally { ctx.destroy(); }
});

test('two saves in a row issue one write (mutation target: the in-flight guard)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    // Ctrl+S twice: the keyboard path does not consult the button's disabled
    // state, so only the in-flight guard itself can stop the second write.
    ctx.editors[0].dom.dispatchEvent(new ctx.window.CustomEvent('cm-save', { bubbles: true }));
    ctx.editors[0].dom.dispatchEvent(new ctx.window.CustomEvent('cm-save', { bubbles: true }));
    await flush();

    assert.equal(ctx.calls.save.length, 1, 'the second save lands while the first write is in flight');

    // Saved, so there is nothing to save: the button says so.
    const saveBtn = ctx.document.getElementById('changes-diff-save-btn');
    assert.equal(saveBtn.disabled, true);

    // The post-save re-read may have rebuilt the view; type into the live one.
    ctx.editors[ctx.editors.length - 1].box.text = 'edited again\n';
    assert.equal(saveBtn.disabled, false, 'typing brings it back without a re-render');
    saveBtn.click();
    saveBtn.click();
    await flush();
    assert.equal(ctx.calls.save.length, 2, 'and the button is disabled for the duration of the write too');
  } finally { ctx.destroy(); }
});

// --- One host, one editor -------------------------------------------------

test('another session\'s editor never stacks in the shared host (mutation target: mounting without clearing)', async () => {
  const ctx = setupFilePanelDom({
    fileImpl: (sessionId) => ({ ok: true, original: 'old\n', current: 'content of ' + sessionId + '\n', version: 'v1' }),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    await openFile(ctx, 's2', 'src/a.js');

    ctx.window.switchPanel('s1');
    await flush();

    const host = ctx.document.getElementById('changes-diff-host');
    assert.equal(host.children.length, 1, 'exactly one editor on screen');
    assert.equal(host.children[0], ctx.editors[0].dom, 's1\'s own editor, not s2\'s');

    ctx.window.switchPanel('s2');
    await flush();
    assert.equal(host.children.length, 1);
    assert.equal(host.children[0], ctx.editors[1].dom);
  } finally { ctx.destroy(); }
});

// --- Things going wrong while a file is open ------------------------------

test('a file that disappears under the editor says so instead of showing a phantom', async () => {
  let gone = false;
  const ctx = setupFilePanelDom({
    fileImpl: () => (gone
      ? { ok: false, error: 'file is not in the working tree', reason: 'missing' }
      : { ok: true, original: 'old\n', current: 'new\n', version: 'v1' }),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    gone = true;

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /can no longer be read/);
    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /not in the working tree/);
  } finally { ctx.destroy(); }
});

test('a status refresh that fails while a file is open is visible in the diff view', async () => {
  let broken = false;
  const ctx = setupFilePanelDom({
    statusImpl: () => (broken ? { ok: false, error: 'fatal: not a git repository' } : makeStatusResult()),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    broken = true;

    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.match(ctx.document.getElementById('changes-diff-notice').textContent, /not a git repository/);
  } finally { ctx.destroy(); }
});

test('staging the open file mid-turn re-points the selection at its refreshed row', async () => {
  let staged = false;
  const statusImpl = () => makeStatusResult({
    files: [{ path: 'src/a.js', origPath: null, staged, unstaged: !staged, untracked: false, renamed: false, state: 'M', added: 3, deleted: 1 }],
    totals: { files: 1, added: 3, deleted: 1 },
  });
  const ctx = setupFilePanelDom({ statusImpl });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    assert.equal(ctx.calls.file[0].staged, false);

    staged = true;
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.calls.file[ctx.calls.file.length - 1].staged, true,
      'the pair is re-read against HEAD once the file is staged');
  } finally { ctx.destroy(); }
});

test('inline mode asks for a merge view with no accept/reject controls — this panel is not a git client', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');

    const inline = ctx.editors[ctx.editors.length - 1];
    assert.equal(inline.box.mode, 'inline', 'the default at this panel width');
    assert.equal(inline.opts.mergeControls, false, 'accept/reject chunk controls would revert working-tree changes');
  } finally { ctx.destroy(); }
});

test('the panel close button destroys the editor too', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');

    ctx.document.querySelector('#file-panel-changes .fp-close-btn').click();
    assert.equal(ctx.editors[0].box.destroyed, true);
    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), false);
  } finally { ctx.destroy(); }
});

// --- A file link from the terminal ----------------------------------------

test('a link opens the file in Touched and never opens a Changes editor', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openFileInPanel('s1', '/repo/src/a.js');
    await flush();

    assert.equal(ctx.calls.file.length, 0, 'no Changes editor is opened');
    assert.deepEqual(ctx.calls.readFile, ['/repo/src/a.js']);
    assert.equal(ctx.document.getElementById('file-panel-touched').style.display, 'flex');
    assert.equal(ctx.document.getElementById('file-panel-changes').style.display, 'none');
    assert.equal(ctx.stateOf('s1').currentTab.returnList?.type, 'touched');
  } finally { ctx.destroy(); }
});

test('a link over a dirty Changes editor asks nothing, and Changes gives the buffer back', async () => {
  const ctx = setupFilePanelDom({ confirmImpl: () => false });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'my edit\n';

    await ctx.window.openFileInPanel('s1', '/repo/new.txt');
    await flush();

    assert.equal(ctx.calls.confirm.length, 0);
    assert.equal(ctx.stateOf('s1').currentTab.absolutePath, '/repo/new.txt');
    assert.ok(ctx.stashOf('s1'), 'the Changes buffer is stashed');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.editors.at(-1).opened.modified, 'my edit\n');
  } finally { ctx.destroy(); }
});

for (const before of ['closed', 'Changes list']) {
  test(`a link is honoured when the panel is ${before}`, async () => {
    const ctx = setupFilePanelDom();
    try {
      ctx.window.switchPanel('s1');
      if (before === 'Changes list') {
        await ctx.window.openChangesTab('s1');
        await flush();
      }
      await ctx.window.openFileInPanel('s1', '/repo/src/a.js');
      await flush();

      assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true);
      assert.equal(ctx.document.getElementById('file-panel-touched').style.display, 'flex');
      assert.equal(ctx.stateOf('s1').currentTab.absolutePath, '/repo/src/a.js');
    } finally { ctx.destroy(); }
  });
}

test('the list height is clamped for display only, and never ratcheted down (mutation target: the clamp)', () => {
  const ctx = setupFilePanelDom();
  try {
    const clamp = ctx.clampListHeight;

    // Room for both: the drag gets what it asked for.
    assert.equal(clamp(200, 600), 200);

    // A short panel: the editor keeps its floor, the list gives way.
    assert.equal(clamp(500, 300), 180, 'available minus the editor floor');

    // Shorter than both floors: the list keeps its own and the region scrolls
    // rather than the list vanishing.
    assert.equal(clamp(500, 150), 96);
    assert.equal(clamp(10, 600), 96, 'a drag cannot take the list below its floor');

    // No layout to measure yet: keep what was asked for rather than guessing.
    assert.equal(clamp(250, 0), 250);
  } finally { ctx.destroy(); }
});

// --- A save must not make the change it just wrote disappear --------------

// The status a session reports after the file has been written: an untracked
// file is still untracked and still has no numstat counts of its own.
function statusAfterUntrackedSave() {
  return makeStatusResult({
    files: [
      { path: 'src/a.js', origPath: null, staged: true, unstaged: false, untracked: false, renamed: false, state: 'M', added: 1, deleted: 0 },
      { path: 'new.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null },
    ],
    totals: { files: 2, added: 1, deleted: 0 },
  });
}

test('saving an untracked file keeps its counts and the header total (mutation target: dropping the counts a save already has)', async () => {
  const ctx = setupFilePanelDom({
    statusImpl: () => statusAfterUntrackedSave(),
    fileImpl: (_s, _p) => ({ ok: true, original: '', current: 'one\ntwo\nthree\n', version: 'v1' }),
  });
  try {
    await openFile(ctx, 's1', 'new.txt');
    // The click derived them from the pair: three lines, all additions.
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts').textContent, '+3−0');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /\+4 −0/);

    ctx.editors[0].box.text = 'one\ntwo\nthree\nfour\n';
    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    assert.equal(ctx.calls.save.length, 1, 'the save happened');
    const counts = ctx.document.querySelector('.changes-file-row[data-path="new.txt"] .changes-file-counts');
    assert.ok(counts, 'the row must not lose the counts because the user saved');
    assert.equal(counts.textContent, '+4−0', 'and they follow the file as it now is');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /\+5 −0/,
      'the header stays consistent with the rows');
  } finally { ctx.destroy(); }
});

test('saving does not collapse the diff: the original side stays the side git compares against (mutation target: re-reading the original from the working tree)', async () => {
  let current = 'one\ntwo\n';
  const ctx = setupFilePanelDom({
    statusImpl: () => statusAfterUntrackedSave(),
    fileImpl: () => ({ ok: true, original: '', current, version: 'v' + current.length }),
    saveImpl: (_s, _p, content) => { current = content; return { ok: true, version: 'v' + content.length }; },
  });
  try {
    await openFile(ctx, 's1', 'new.txt');
    assert.equal(ctx.editors[0].opened.original, '', 'an untracked file has no original side');

    ctx.editors[0].box.text = 'one\ntwo\nthree\n';
    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    const editor = ctx.editors[ctx.editors.length - 1];
    assert.equal(editor.opened.original, '', 'still nothing on the left: the save wrote the working tree, not the index');
    assert.notEqual(editor.box.text, editor.opened.original, 'so there is still a difference on screen');
  } finally { ctx.destroy(); }
});

test('saving a tracked file keeps the diff against the index, with git\'s own counts', async () => {
  let numstat = { added: 2, deleted: 1 };
  const ctx = setupFilePanelDom({
    statusImpl: () => makeStatusResult({
      files: [{ path: 'src/a.js', origPath: null, staged: false, unstaged: true, untracked: false, renamed: false, state: 'M', added: numstat.added, deleted: numstat.deleted }],
      totals: { files: 1, added: numstat.added, deleted: numstat.deleted },
    }),
    fileImpl: () => ({ ok: true, original: 'indexed\n', current: 'worktree\n', version: 'v1' }),
    saveImpl: () => { numstat = { added: 3, deleted: 1 }; return { ok: true, version: 'v2' }; },
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'worktree edited\n';

    ctx.document.getElementById('changes-diff-save-btn').click();
    await flush();

    const editor = ctx.editors[ctx.editors.length - 1];
    assert.equal(editor.opened.original, 'indexed\n', 'the index is still what the diff is against');
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="src/a.js"] .changes-file-counts').textContent, '+3−1',
      'and the counts are git\'s, recomputed after the write');
  } finally { ctx.destroy(); }
});

// --- The panel and the sidebar draw from one set of values ----------------

test('the panel styles itself from the shared tokens rather than its own literals (mutation target: re-divergence)', () => {
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'style.css'), 'utf8');
  const root = css.slice(0, css.indexOf('}'));
  assert.match(root, /:root \{/, 'the shared set is defined in one place');
  for (const token of ['--surface-chrome', '--hairline', '--control-border', '--accent', '--text-muted']) {
    assert.match(root, new RegExp(token + ':'), `${token} is defined`);
  }

  // Every var() the stylesheet uses resolves against that set.
  const defined = new Set([...root.matchAll(/(--[a-z-]+):/g)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[a-z-]+)\)/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((t) => !defined.has(t)), [], 'no token is used without being defined');

  // The panel's own chrome, and the sidebar's, are the same value by reference.
  const panelRule = css.slice(css.indexOf('#file-panel {'), css.indexOf('}', css.indexOf('#file-panel {')));
  assert.match(panelRule, /background: var\(--surface-chrome\)/,
    'the panel sits on the surface the sidebar sits on');
  const sidebarRule = css.slice(css.indexOf('#sidebar {'), css.indexOf('}', css.indexOf('#sidebar {')));
  assert.match(sidebarRule, /background: var\(--surface-chrome\)/);

  // And the toolbar buttons are not a second treatment of their own.
  const btnRule = css.slice(css.indexOf('.fp-toolbar-btn {'), css.indexOf('}', css.indexOf('.fp-toolbar-btn {')));
  assert.match(btnRule, /border: 1px solid var\(--control-border\)/);
  assert.match(btnRule, /color: var\(--text-muted\)/);
});

test('Ctrl/Cmd+S on a clean buffer saves nothing, since the keyboard path never sees the disabled button', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    assert.equal(ctx.document.getElementById('changes-diff-save-btn').disabled, true,
      'nothing to save, nothing to press');

    ctx.editors[0].dom.dispatchEvent(new ctx.window.CustomEvent('cm-save', { bubbles: true }));
    await flush();

    assert.deepEqual(ctx.calls.save, [], 'and the keyboard path declines for the same reason');
  } finally { ctx.destroy(); }
});

test('the Refresh control is the icon this app already uses, not a word (mutation target: the icon)', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const btn = ctx.document.getElementById('changes-refresh-btn');
    assert.ok(btn.classList.contains('icon-btn'), 'it uses the app\'s icon button');
    assert.equal(btn.textContent.trim(), '', 'no word');
    const svg = btn.querySelector('svg');
    assert.ok(svg, 'an icon');
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24', 'the same one the search bar reindex button draws');
    assert.match(btn.title, /refresh/i, 'and it says what it does on hover');
  } finally { ctx.destroy(); }
});

test('the list and the editor toolbars carry icon buttons with a tooltip and an accessible name, never a word', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const buttons = [...ctx.document.querySelectorAll('#file-panel-changes .viewer-toolbar button')];
    assert.ok(buttons.length >= 6, 'refresh, close panel, close editor, mode, reload, save');
    for (const btn of buttons) {
      const name = btn.id || btn.title;
      assert.ok(btn.querySelector('svg'), `${name}: an icon`);
      assert.equal(btn.textContent.trim(), '', `${name}: no word`);
      assert.ok(btn.classList.contains('icon-btn'), `${name}: the app's icon button`);
      assert.ok(btn.title, `${name}: a tooltip`);
    }
    const modeBtn = ctx.document.getElementById('changes-diff-mode-btn');
    modeBtn.click();
    await flush();
    assert.equal(modeBtn.dataset.mode, 'plain');
    assert.equal(modeBtn.getAttribute('aria-label'), modeBtn.title);
    assert.equal(modeBtn.title, 'Plain editor, no diff — click for side-by-side diff');
  } finally { ctx.destroy(); }
});

test('the MCP diff tab\'s mode toggle is an icon button that names the current mode and the next one', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openDiffTab('s1', 'd1', { oldFilePath: '/repo/other.js', oldContent: 'a\n', newContent: 'b\n' });
    await flush();
    const btn = ctx.document.getElementById('diff-mode-btn');
    assert.ok(btn.querySelector('svg'));
    assert.equal(btn.textContent.trim(), '');
    assert.equal(btn.dataset.mode, 'side-by-side');
    assert.equal(btn.title, 'Side-by-side diff — click for inline diff');
    assert.equal(btn.innerHTML, iconHtml(ctx, 'side-by-side'));
    btn.click();
    await flush();
    assert.equal(btn.dataset.mode, 'inline');
    assert.equal(btn.innerHTML, iconHtml(ctx, 'inline'));
    assert.equal(btn.title, 'Inline diff — click for side-by-side diff');
    assert.equal(ctx.window.localStorage.getItem('filePanelDiffMode'), 'inline');
  } finally { ctx.destroy(); }
});

test('a row\'s state is a badge whose tooltip names the state', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();
    const titles = Object.fromEntries([...ctx.document.querySelectorAll('.changes-file-row')]
      .map((row) => [row.dataset.path, row.querySelector('.changes-file-state').title]));
    assert.deepEqual(titles, { 'src/a.js': 'Modified', 'new.txt': 'Untracked' });
  } finally { ctx.destroy(); }
});

test('an unmerged row is named Unmerged, not Added or Deleted', async () => {
  const conflicted = { path: 'c.js', origPath: null, staged: true, unstaged: true, untracked: false, renamed: false, state: 'U', added: null, deleted: null };
  const ctx = setupFilePanelDom({ statusImpl: () => makeStatusResult({ files: [conflicted], totals: { files: 1, added: 0, deleted: 0 } }) });
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();
    const badge = ctx.document.querySelector('.changes-file-row[data-path="c.js"] .changes-file-state');
    assert.equal(badge.textContent, 'U');
    assert.equal(badge.title, 'Unmerged');
  } finally { ctx.destroy(); }
});

test('Save follows the buffer in every mode, plain included (mutation target: the onChange wiring per mode)', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    const saveBtn = ctx.document.getElementById('changes-diff-save-btn');
    const modeBtn = ctx.document.getElementById('changes-diff-mode-btn');

    // inline (the default), then plain, then side-by-side.
    for (const expected of ['inline', 'plain', 'side-by-side']) {
      const editor = ctx.editors[ctx.editors.length - 1];
      assert.equal(editor.box.mode, expected);
      assert.equal(saveBtn.disabled, expected === 'inline', `${expected}: mode switches retain the dirty buffer`);
      editor.box.text = DEFAULT_PAIR.current;
      assert.equal(saveBtn.disabled, true, `${expected}: restoring the saved text clears the dirty state`);
      assert.equal(saveBtn.classList.contains('active'), false, `${expected}: a clean buffer is not lit`);

      editor.box.text = 'typed in ' + expected + '\n';
      assert.equal(saveBtn.disabled, false, `${expected}: typing must reach the button`);
      assert.equal(saveBtn.classList.contains('active'), true, `${expected}: a dirty buffer lights Save the way a toggle shows it is on`);

      modeBtn.click();
      await flush();
    }
  } finally { ctx.destroy(); }
});

// --- What the panel says, for each answer git can give ---------------------
// The Changes control is unconditional; the panel reports. See
// .ai/contexts/changes-view.md ("Not a repository").

function noRepoStatus() {
  return { ok: false, reason: 'not-a-repo', error: 'fatal: not a git repository (or any of the parent directories): .git' };
}

test('a work tree with changes lists its files under a count', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();

    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2);
    assert.match(ctx.document.getElementById('changes-summary').textContent, /2 files changed/);
  } finally { ctx.destroy(); }
});

test('a clean work tree keeps the Changes control and says there is nothing to show', async () => {
  const ctx = setupFilePanelDom({
    statusImpl: () => makeStatusResult({ files: [], totals: { files: 0, added: 0, deleted: 0 } }),
  });
  try {
    ctx.window.switchPanel('s1');
    assert.notEqual(ctx.document.getElementById('changes-toggle-btn').style.display, 'none');

    ctx.window.openChangesTab('s1');
    await flush();

    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 0);
    assert.match(ctx.document.getElementById('changes-summary').textContent, /No changes/);
  } finally { ctx.destroy(); }
});

test('a directory that is not a repository keeps the Changes control and says so in plain words', async () => {
  const ctx = setupFilePanelDom({ statusImpl: noRepoStatus });
  try {
    ctx.window.switchPanel('s1');
    assert.notEqual(ctx.document.getElementById('changes-toggle-btn').style.display, 'none',
      'a control that vanishes explains nothing; the panel explains instead');

    ctx.window.openChangesTab('s1');
    await flush();

    const note = ctx.document.querySelector('.changes-note');
    assert.ok(note, 'the answer reaches the panel as a note, not as a git failure');
    assert.match(note.textContent, /not a git repository/);
    assert.equal(ctx.document.querySelectorAll('.changes-error').length, 0);
    assert.doesNotMatch(note.textContent, /fatal:/, "git's own wording is not what this state says");
  } finally { ctx.destroy(); }
});

test("a repository git refuses shows git's own message, not the no-repository text (mutation target: the reason check)", async () => {
  const ctx = setupFilePanelDom({
    statusImpl: () => ({ ok: false, error: 'fatal: detected dubious ownership in repository at /srv/repo' }),
  });
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();

    const err = ctx.document.querySelector('.changes-error');
    assert.ok(err, 'a repository git will not open is a failure to report, with its own message');
    assert.match(err.textContent, /dubious ownership/);
    assert.equal(ctx.document.querySelectorAll('.changes-note').length, 0);
    assert.doesNotMatch(ctx.document.body.textContent, /This directory is not a git repository/,
      'telling the two apart is the whole point of the filesystem corroboration behind the reason');
    assert.notEqual(ctx.document.getElementById('changes-toggle-btn').style.display, 'none');
  } finally { ctx.destroy(); }
});

test('a repository that disappears under an open tab reports into it instead of closing it', async () => {
  let repo = true;
  const ctx = setupFilePanelDom({ statusImpl: () => (repo ? makeStatusResult() : noRepoStatus()) });
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2);

    repo = false;
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true,
      'the tab stays open and says what happened');
    assert.match(ctx.document.querySelector('.changes-note').textContent, /not a git repository/);

    repo = true;
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();
    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2,
      'and a git init is picked up by the next refresh, with no probe to re-ask');
  } finally { ctx.destroy(); }
});

test('a git failure after a no-repository answer is shown as a failure (mutation target: the reset)', async () => {
  let answer = noRepoStatus;
  const ctx = setupFilePanelDom({ statusImpl: () => answer() });
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();
    assert.ok(ctx.document.querySelector('.changes-note'));

    answer = () => ({ ok: false, error: 'fatal: detected dubious ownership in repository at /srv/repo' });
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    assert.equal(ctx.document.querySelectorAll('.changes-note').length, 0,
      'the previous answer must not colour the next one');
    assert.match(ctx.document.querySelector('.changes-error').textContent, /dubious ownership/);
  } finally { ctx.destroy(); }
});

// The three ways the tree under an open editor can stop answering: the
// repository removed, the directory itself gone, and a repository git refuses.
const TREE_LOST_PAYLOADS = [
  ['the repository removed', noRepoStatus],
  ['the working directory gone', () => ({ ok: false, error: 'the working directory no longer exists: /gone' })],
  ['a repository git refuses', () => ({ ok: false, error: 'fatal: detected dubious ownership in repository at /srv/repo' })],
];

for (const [label, lostStatus] of TREE_LOST_PAYLOADS) {
  test(`unsaved edits survive ${label}, and nothing is asked`, async () => {
    let repo = true;
    const ctx = setupFilePanelDom({
      confirmImpl: () => true,
      statusImpl: () => (repo ? makeStatusResult() : lostStatus()),
    });
    try {
      await openFile(ctx, 's1', 'src/a.js');
      ctx.editors[0].box.text = 'my unsaved edit\n';

      repo = false;
      ctx.setActivity('s1', true);
      ctx.setActivity('s1', false);
      await flush();

      assert.equal(ctx.calls.confirm.length, 0, 'nothing is being discarded, so nothing is asked');
      assert.equal(ctx.editors[0].box.destroyed, false);
      assert.equal(ctx.editors[0].box.text, 'my unsaved edit\n');
      assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true);
    } finally { ctx.destroy(); }
  });
}

test('the notice bar states the no-repository fact without borrowing the failure colour or its wording', async () => {
  let repo = true;
  const ctx = setupFilePanelDom({ statusImpl: () => (repo ? makeStatusResult() : noRepoStatus()) });
  try {
    await openFile(ctx, 's1', 'src/a.js');

    repo = false;
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    const notice = ctx.document.getElementById('changes-diff-notice');
    assert.match(notice.textContent, /This directory is not a git repository\./);
    assert.doesNotMatch(notice.textContent, /could not be refreshed/,
      'a directory that has no repository did not fail to refresh');
    assert.equal(notice.classList.contains('changes-error'), false,
      'the list below says this in a neutral note; the bar must not contradict it');
    assert.equal(notice.classList.contains('changes-diff-truncated'), true);
  } finally { ctx.destroy(); }
});

test('a genuine refresh failure still reaches the notice bar in the failure colour', async () => {
  let repo = true;
  const ctx = setupFilePanelDom({
    statusImpl: () => (repo ? makeStatusResult() : { ok: false, error: 'could not read directory: Permission denied' }),
  });
  try {
    await openFile(ctx, 's1', 'src/a.js');

    repo = false;
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();

    const notice = ctx.document.getElementById('changes-diff-notice');
    assert.match(notice.textContent, /The file list could not be refreshed: could not read directory/);
    assert.equal(notice.classList.contains('changes-error'), true);
  } finally { ctx.destroy(); }
});


// --- The panel's own X is a second close path -------------------------------
// `handleClose` clears currentTab and hides the panel directly, without passing
// through toggleChangesTab — see .ai/contexts/changes-view.md ("A dirty
// buffer is never overwritten, and never lied to").

test('the panel X closes a Changes tab on its own path, not through toggleChangesTab', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2);

    const toggles = [];
    const realToggle = ctx.window.toggleChangesTab;
    ctx.window.toggleChangesTab = (id) => { toggles.push(id); return realToggle(id); };

    const closeBtn = ctx.document.querySelector('#file-panel-changes .fp-close-btn');
    assert.ok(closeBtn, 'the Changes toolbar carries its own close button');
    closeBtn.click();

    assert.deepEqual(toggles, [],
      'this exit does not funnel through the toggle — a guard on one is not a guard on the other');
    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), false);

    // The tab is gone, so nothing refreshes it any more.
    const statusCalls = ctx.calls.status.length;
    ctx.setActivity('s1', true);
    ctx.setActivity('s1', false);
    await flush();
    assert.equal(ctx.calls.status.length, statusCalls);
  } finally { ctx.destroy(); }
});

test('the tab the panel X closed is reopened by the Changes button', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.querySelector('#file-panel-changes .fp-close-btn').click();

    ctx.document.getElementById('changes-toggle-btn').click();
    await flush();
    assert.equal(ctx.document.getElementById('file-panel').classList.contains('open'), true);
    assert.equal(ctx.document.querySelectorAll('.changes-file-row').length, 2);
  } finally { ctx.destroy(); }
});

// --- Subagent worktrees (issue #303) -------------------------------------

function subagentGroup(overrides = {}) {
  return {
    sessionId: 'sub:s1:aaaa',
    agentId: 'aaaa',
    label: 'worktree long',
    branch: { head: 'worktree-agent-aaaa', upstream: null, ahead: 0, behind: 0 },
    files: [
      { path: 'src/a.js', origPath: null, staged: false, unstaged: true, untracked: false, renamed: false, state: 'M', added: 2, deleted: 0 },
      { path: 'essai.md', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: 2, deleted: null },
    ],
    totals: { files: 2, added: 4, deleted: 0, uncounted: 0 },
    ...overrides,
  };
}

function subagentRows(ctx) {
  return Array.from(ctx.document.querySelectorAll('.changes-file-row[data-subagent]'));
}

test('a parent with no subagent worktrees renders no group header (mutation target: rendering an empty group)', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.document.querySelectorAll('.changes-subagent-header').length, 0);
    assert.equal(subagentRows(ctx).length, 0);
  } finally { ctx.destroy(); }
});

test('the parent panel lists each subagent worktree under a header naming the agent, rows kept apart from the parent rows', async () => {
  const ctx = setupFilePanelDom({ statusImpl: () => makeStatusResult({ subagents: [subagentGroup()] }) });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const headers = Array.from(ctx.document.querySelectorAll('.changes-subagent-header'));
    assert.equal(headers.length, 1);
    assert.match(headers[0].textContent, /worktree long/);
    assert.match(headers[0].textContent, /worktree-agent-aaaa/);

    assert.deepEqual(subagentRows(ctx).map((r) => r.dataset.path), ['src/a.js', 'essai.md']);
    assert.equal(ctx.document.querySelectorAll('.changes-file-row:not([data-subagent])').length, 2,
      'the parent keeps its own two rows, even where a path repeats');
    assert.match(ctx.document.getElementById('changes-summary').textContent, /2 files changed \+3/,
      'the header total stays the session own directory total');
  } finally { ctx.destroy(); }
});

test('subagent worktrees past the cap are counted, not silently dropped (mutation target: ignoring the omitted count)', async () => {
  const ctx = setupFilePanelDom({ statusImpl: () => makeStatusResult({ subagents: [subagentGroup()], subagentsOmitted: 3 }) });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    const notes = Array.from(ctx.document.querySelectorAll('.changes-more-note')).map((n) => n.textContent);
    assert.ok(notes.includes('+3 more subagent worktrees not shown'), JSON.stringify(notes));
  } finally { ctx.destroy(); }
});

test('with no subagent worktree omitted there is no such note', async () => {
  const ctx = setupFilePanelDom({ statusImpl: () => makeStatusResult({ subagents: [subagentGroup()], subagentsOmitted: 0 }) });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    assert.equal(ctx.document.querySelectorAll('.changes-more-note').length, 0);
  } finally { ctx.destroy(); }
});

test('with no change in its own directory the panel says so and still lists the subagent group', async () => {
  const empty = { files: [], totals: { files: 0, added: 0, deleted: 0, uncounted: 0 } };
  const ctx = setupFilePanelDom({ statusImpl: () => makeStatusResult({ ...empty, subagents: [subagentGroup()] }) });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    const summary = ctx.document.getElementById('changes-summary').textContent;
    assert.match(summary, /No changes/);
    assert.match(summary, /session/i, 'it is the session directory that has none');
    assert.equal(subagentRows(ctx).length, 2);
  } finally { ctx.destroy(); }
});

test('clicking a subagent row diffs it through the subagent id, read-only, with no editor and no watch (mutation target: opening the editor)', async () => {
  const ctx = setupFilePanelDom({ statusImpl: () => makeStatusResult({ subagents: [subagentGroup()] }) });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    subagentRows(ctx)[0].dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    assert.deepEqual(ctx.calls.diff, [{ sessionId: 'sub:s1:aaaa', filePath: 'src/a.js', staged: false, untracked: false }]);
    assert.equal(ctx.calls.file.length, 0, 'the editable content pair is never requested for a subagent row');
    assert.equal(ctx.calls.watch.length, 0);
    assert.equal(ctx.editors.length, 0);
    assert.ok(ctx.document.querySelector('.changes-diff-line, #changes-diff-view *'), 'the diff is shown');
  } finally { ctx.destroy(); }
});

test('selecting a subagent row does not select the parent row with the same path, and its counts never land on the parent record (mutation target: matching on path alone)', async () => {
  const group = subagentGroup({
    files: [{ path: 'new.txt', origPath: null, staged: false, unstaged: false, untracked: true, renamed: false, state: '?', added: null, deleted: null, countStatus: 'on-open' }],
    totals: { files: 1, added: 0, deleted: 0, uncounted: 1 },
  });
  const ctx = setupFilePanelDom({
    statusImpl: () => makeStatusResult({ subagents: [group] }),
    diffImpl: () => ({ ok: true, content: '--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,5 @@\n+a\n+b\n+c\n+d\n+e\n', truncated: false, added: 5, deleted: 0 }),
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    subagentRows(ctx)[0].dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();

    const selected = ctx.document.querySelectorAll('.changes-file-row.selected');
    assert.equal(selected.length, 1);
    assert.ok(selected[0].dataset.subagent, 'the subagent row is the selected one');
    const parentRow = ctx.document.querySelector('.changes-file-row[data-path="new.txt"]:not([data-subagent])');
    assert.match(parentRow.textContent, /count on open/, 'the parent record kept its own count status');
  } finally { ctx.destroy(); }
});

test('a diff failure on a subagent row is shown, not thrown', async () => {
  const ctx = setupFilePanelDom({
    statusImpl: () => makeStatusResult({ subagents: [subagentGroup()] }),
    diffImpl: () => ({ ok: false, error: 'the worktree of this subagent no longer exists' }),
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();
    subagentRows(ctx)[0].dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();
    assert.match(ctx.document.getElementById('changes-diff-view').textContent, /no longer exists/);
  } finally { ctx.destroy(); }
});

test('delayed discard consent cannot close a replacement MCP tab', async () => {
  const ctx = setupFilePanelDom();
  try {
    await openFile(ctx, 's1', 'src/a.js');
    ctx.editors[0].box.text = 'unsaved';
    let answer;
    ctx.window.appConfirm = () => new Promise(resolve => { answer = resolve; });
    const closing = ctx.window.handleClose();
    ctx.window.openDiffTab('s1', 'replacement', { oldFilePath: '/repo/other.js', oldContent: 'a', newContent: 'b' });
    await flush();
    answer(true);
    await closing;
    assert.equal(ctx.stateOf('s1').currentTab?.diffId, 'replacement');
  } finally { ctx.destroy(); }
});

// ── List/tree toggle (#828) ─────────────────────────────────────────

function treeStatus(paths, overrides = {}) {
  return {
    ok: true,
    kind: 'local',
    branch: { head: 'main', upstream: null, ahead: 0, behind: 0 },
    files: paths.map(p => ({ path: p, origPath: null, staged: false, unstaged: true, untracked: false, renamed: false, state: 'M', added: 1, deleted: 0 })),
    totals: { files: paths.length, added: paths.length, deleted: 0, uncounted: 0 },
    ...overrides,
  };
}

function listRowLabels(ctx) {
  return Array.from(ctx.document.querySelectorAll('#changes-list .changes-file-row, #changes-list .changes-folder-row'))
    .map(row => (row.classList.contains('changes-folder-row') ? 'folder:' : 'file:') + row.querySelector('.changes-file-path, .changes-folder-name').textContent);
}

test('the Changes list opens flat; the view toggle switches to a tree, persists under its own key and asks git nothing', async () => {
  const ctx = setupFilePanelDom();
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const viewBtn = ctx.document.getElementById('changes-list-view-btn');
    assert.ok(viewBtn, 'the toolbar carries a list/tree toggle');
    assert.equal(viewBtn.dataset.view, 'list', 'the default is the flat list');
    assert.equal(viewBtn.innerHTML, iconHtml(ctx, 'list'), 'the icon is the current view');
    assert.match(viewBtn.title, /^List — click for tree/);
    assert.equal(ctx.window.localStorage.getItem('changesListView'), null, 'the default is not written until chosen');
    assert.equal(ctx.document.querySelectorAll('.changes-folder-row').length, 0);
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="src/a.js"] .changes-file-path').textContent, 'src/a.js');

    viewBtn.click();
    await flush();
    assert.equal(ctx.calls.status.length, 1, 'switching views re-renders what is loaded; it is not a refresh');
    assert.equal(ctx.window.localStorage.getItem('changesListView'), 'tree');
    assert.equal(viewBtn.dataset.view, 'tree');
    assert.equal(viewBtn.innerHTML, iconHtml(ctx, 'tree'));
    assert.match(viewBtn.title, /^Tree — click for list/);
    assert.deepEqual(listRowLabels(ctx), ['folder:src', 'file:a.js', 'file:new.txt'], "folders first, then a folder's files indented, then root files");

    const folder = ctx.document.querySelector('.changes-folder-row[data-folder="src"]');
    assert.equal(folder.getAttribute('aria-expanded'), 'true');
    assert.equal(folder.querySelector('.changes-folder-count').textContent, '1');
    const nested = ctx.document.querySelector('.changes-file-row[data-path="src/a.js"]');
    assert.equal(nested.style.getPropertyValue('--depth'), '1');
    assert.equal(nested.title, 'src/a.js', 'the full path stays on the row as its tooltip');
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="new.txt"]').style.getPropertyValue('--depth'), '0');

    folder.click();
    await flush();
    assert.equal(ctx.calls.status.length, 1);
    const collapsed = ctx.document.querySelector('.changes-folder-row[data-folder="src"]');
    assert.equal(collapsed.getAttribute('aria-expanded'), 'false');
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="src/a.js"]'), null, 'a collapsed folder hides its files');
    assert.equal(ctx.document.activeElement, collapsed, 'focus stays on the folder that was toggled');

    collapsed.click();
    await flush();
    assert.ok(ctx.document.querySelector('.changes-file-row[data-path="src/a.js"]'), 'expanding brings the files back');

    viewBtn.click();
    await flush();
    assert.equal(ctx.window.localStorage.getItem('changesListView'), 'list');
    assert.equal(viewBtn.dataset.view, 'list');
    assert.deepEqual(listRowLabels(ctx), ['file:src/a.js', 'file:new.txt'], 'the list view is the flat view again');
  } finally { ctx.destroy(); }
});

test('a stored tree view is honoured at load, single-child folder chains are compacted, and a collapsed folder stands in for its selected file', async () => {
  const paths = ['top.txt', 'src/readme.md', 'src/b/two.js', 'deep/x/y/z.js', 'src/a10.js', 'src/b/one.js', 'src/a2.js'];
  const ctx = setupFilePanelDom({ statusImpl: () => treeStatus(paths), seedStorage: { changesListView: 'tree' } });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    assert.equal(ctx.document.getElementById('changes-list-view-btn').dataset.view, 'tree');
    assert.deepEqual(listRowLabels(ctx), [
      'folder:deep/x/y', 'file:z.js',
      'folder:src', 'folder:b', 'file:one.js', 'file:two.js', 'file:a2.js', 'file:a10.js', 'file:readme.md',
      'file:top.txt',
    ]);
    const chain = ctx.document.querySelector('.changes-folder-row[data-folder="deep/x/y"]');
    assert.ok(chain, 'a chain of single-child folders is one row keyed by its full path');
    assert.equal(chain.style.getPropertyValue('--depth'), '0');
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="deep/x/y/z.js"]').style.getPropertyValue('--depth'), '1');
    const b = ctx.document.querySelector('.changes-folder-row[data-folder="src/b"]');
    assert.equal(b.style.getPropertyValue('--depth'), '1');
    assert.equal(b.querySelector('.changes-folder-count').textContent, '2');
    assert.equal(ctx.document.querySelector('.changes-folder-row[data-folder="src"] .changes-folder-count').textContent, '5');

    clickRow(ctx, 'src/b/one.js');
    await flush();
    assert.ok(ctx.document.querySelector('.changes-file-row[data-path="src/b/one.js"]').classList.contains('selected'));

    ctx.document.querySelector('.changes-folder-row[data-folder="src"]').click();
    await flush();
    assert.deepEqual(listRowLabels(ctx), ['folder:deep/x/y', 'file:z.js', 'folder:src', 'file:top.txt']);
    const src = ctx.document.querySelector('.changes-folder-row[data-folder="src"]');
    assert.ok(src.classList.contains('selected'), 'the folder hiding the open file is highlighted in its place');
    assert.equal(ctx.document.querySelector('.changes-folder-row[data-folder="deep/x/y"]').classList.contains('selected'), false);
    assert.equal(ctx.editors.length, 1, 'folding a folder leaves the open editor alone');

    ctx.document.getElementById('changes-refresh-btn').click();
    await flush();
    assert.equal(ctx.document.querySelector('.changes-folder-row[data-folder="src"]').getAttribute('aria-expanded'), 'false', 'a refresh keeps the folded state');
  } finally { ctx.destroy(); }
});

test('subagent groups render as trees of their own, folded independently of the parent list', async () => {
  const ctx = setupFilePanelDom({
    statusImpl: () => makeStatusResult({ subagents: [subagentGroup()] }),
    seedStorage: { changesListView: 'tree' },
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const folders = Array.from(ctx.document.querySelectorAll('.changes-folder-row[data-folder="src"]'));
    assert.equal(folders.length, 2, 'the parent and the group each have their own src folder');
    const groupFolder = folders.find(row => row.dataset.subagent === 'sub:s1:aaaa');
    assert.ok(groupFolder);
    assert.equal(subagentRows(ctx).length, 2);

    groupFolder.click();
    await flush();
    assert.ok(ctx.document.querySelector('.changes-file-row[data-path="src/a.js"]:not([data-subagent])'), "the parent's file stays");
    assert.equal(ctx.document.querySelector('.changes-file-row[data-path="src/a.js"][data-subagent]'), null, "the group's file is folded away");
    assert.equal(ctx.document.querySelector('.changes-folder-row[data-folder="src"]:not([data-subagent])').getAttribute('aria-expanded'), 'true');
  } finally { ctx.destroy(); }
});

test('tree view keeps both records git reports at one path: the staged deletion and the untracked file (mutation target: keying leaves by name alone)', async () => {
  // `git rm --cached src/a.js`: porcelain v2 carries a staged deletion and an untracked entry at the same path.
  const { parseStatusPorcelainV2, mergeChanges } = require('../src/main/changes/git-changes');
  const porcelain = ['# branch.head main',
    '1 D. N... 100644 000000 000000 1111111111111111111111111111111111111111 0000000000000000000000000000000000000000 src/a.js',
    '? src/a.js', ''].join('\0');
  const merged = mergeChanges(parseStatusPorcelainV2(porcelain), { 'src/a.js': { added: 0, deleted: 9 } }, {});
  assert.deepEqual(merged.files.map(f => f.state), ['D', '?'], 'the shipped parser keeps both records');
  const group = subagentGroup({ files: merged.files.map(f => ({ ...f })), totals: merged.totals });
  const ctx = setupFilePanelDom({
    statusImpl: () => ({ ok: true, kind: 'local', ...merged, subagents: [group] }),
    diffImpl: () => UNTRACKED_DIFF_RESULT,
    seedStorage: { changesListView: 'tree' },
  });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    const parentRows = Array.from(ctx.document.querySelectorAll('.changes-file-row:not([data-subagent])'));
    assert.deepEqual(parentRows.map(row => row.querySelector('.changes-file-state').textContent), ['D', '?'], 'both records are leaves of the tree, in git order');
    assert.equal(ctx.document.querySelector('.changes-folder-row[data-folder="src"]:not([data-subagent]) .changes-folder-count').textContent, '2');
    assert.deepEqual(subagentRows(ctx).map(row => row.querySelector('.changes-file-state').textContent), ['D', '?'], 'a subagent group goes through the same builder');

    parentRows[0].dispatchEvent(new ctx.window.Event('click', { bubbles: true }));
    await flush();
    assert.deepEqual(ctx.calls.file.at(-1), { sessionId: 's1', filePath: 'src/a.js', staged: true }, 'the deletion row still opens the staged side');

    ctx.document.getElementById('changes-list-view-btn').click();
    await flush();
    assert.equal(ctx.document.querySelectorAll('.changes-file-row:not([data-subagent])').length, 2, 'the flat list shows the same two records');
  } finally { ctx.destroy(); }
});

test('a fold survives a refresh that compacts or splits the folder chain it was made on (mutation target: keying folds by the compacted row path)', async () => {
  let paths = ['src/readme.md', 'src/nested/one.js'];
  const ctx = setupFilePanelDom({ statusImpl: () => treeStatus(paths), seedStorage: { changesListView: 'tree' } });
  try {
    ctx.window.switchPanel('s1');
    await ctx.window.openChangesTab('s1');
    await flush();

    ctx.document.querySelector('.changes-folder-row[data-folder="src"]').click();
    await flush();
    assert.deepEqual(listRowLabels(ctx), ['folder:src']);

    paths = ['src/nested/one.js'];
    ctx.document.getElementById('changes-refresh-btn').click();
    await flush();
    const compact = ctx.document.querySelector('.changes-folder-row[data-folder="src/nested"]');
    assert.ok(compact, 'src/readme.md is clean, so src and nested compact into one row');
    assert.equal(compact.getAttribute('aria-expanded'), 'false', 'the row stands for src, which is folded');
    assert.deepEqual(listRowLabels(ctx), ['folder:src/nested']);

    compact.click();
    await flush();
    assert.deepEqual(listRowLabels(ctx), ['folder:src/nested', 'file:one.js'], 'unfolding the compact row unfolds every folder it stands for');

    paths = ['src/readme.md', 'src/nested/one.js'];
    ctx.document.getElementById('changes-refresh-btn').click();
    await flush();
    assert.deepEqual(listRowLabels(ctx), ['folder:src', 'folder:nested', 'file:one.js', 'file:readme.md'], 'no stale fold comes back once the chain splits again');

    ctx.document.querySelector('.changes-folder-row[data-folder="src/nested"]').click();
    await flush();
    paths = ['src/nested/one.js'];
    ctx.document.getElementById('changes-refresh-btn').click();
    await flush();
    assert.deepEqual(listRowLabels(ctx), ['folder:src/nested'], 'a fold made on nested holds when src compacts onto it');
  } finally { ctx.destroy(); }
});
