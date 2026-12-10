// Shared jsdom bootstrap for renderer tests.
//
// public/*.js loads as classic <script> tags in Electron. To exercise it
// from node:test we set up a jsdom Window, then evaluate the renderer
// source inside that window's VM context. This mirrors what the browser
// does: every top-level `function`/`const`/`let` lands on the window.
//
// The helper hands back a `ctx` with:
//   - window / document — the jsdom window
//   - sidebar — the public/sidebar.js module evaluated in window's context
//   - destroy() — tear down jsdom and prevent global leaks between tests
//
// Cross-test isolation: each call to setupSidebarDom() returns a fresh
// window. Nothing is shared on the host's global object.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { loadAppFunctions } = require('./app-source');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MORPHDOM_PATH = require.resolve('morphdom/dist/morphdom-umd.js');

// Minimal DOM stub that index.html sets up. sidebar.js looks up several
// of these by id via document.getElementById — we just need them present.
const INDEX_HTML = `<!DOCTYPE html>
<html>
  <body>
    <div id="sidebar-content"></div>
    <div id="session-selection-bar" hidden></div>
    <div id="stats-content"></div>
    <div id="memory-content"></div>
    <div id="placeholder"></div>
    <div id="terminals"></div>
    <div id="app-notices" aria-live="polite"></div>
  </body>
</html>`;

function setupSidebarDom({ loadTaskRegistry = true, indexOrder = false } = {}) {
  const indexHtml = indexOrder ? fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8') : INDEX_HTML;
  const dom = new JSDOM(indexHtml, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;

  // Stub Electron preload bridge — every IPC call resolves to a sensible
  // default so user-event handlers don't throw when invoked. A couple of
  // "onX" registrations are captured explicitly (rather than falling through
  // to the generic stub below) so tests can simulate the main process firing
  // that event — sidebar.js registers these listeners once at eval time via
  // an IIFE, so we must capture the callback before the module evaluates.
  const apiTarget = {
    platform: process.platform,
    whatsNewStartup: () => Promise.resolve(null),
    onMainProcessError: cb => { apiTarget._mainProcessErrorCb = cb; },
    deleteSessionPreview: id => Promise.resolve({ ok: true, partIds: [id], parts: 1, transcripts: 1, subagents: 0, running: false }),
    onTaskSnapshot: cb => { apiTarget._taskSnapshotCb = cb; },
    getTaskSnapshots: () => Promise.resolve([]),
    onSubagentSpawned: (cb) => { apiTarget._subagentSpawnedCb = cb; },
    onSubagentCompleted: (cb) => { apiTarget._subagentCompletedCb = cb; },
    // initLocalTranscriptAdapter() registers this once — see
    // .ai/contexts/session-state.md (migration step 4).
    onSessionTranscriptActivity: (cb) => { apiTarget._sessionTranscriptActivityCb = cb; },
    // Manual remote reconnect (issue #252) — explicit defaults so a test that
    // doesn't care about these calls still gets a resolved promise; a test
    // that does override them per-call, the same way archiveSession etc. do.
    remoteHostsRefresh: () => Promise.resolve({ ok: true }),
    remoteHostRefresh: () => Promise.resolve({ ok: true }),
  };
  window.api = new Proxy(apiTarget, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return () => Promise.resolve({ ok: true });
    },
  });

  if (indexOrder) {
    window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
    apiTarget.getInitialTheme = () => require('../public/setting-defaults').SETTING_DEFAULTS.theme;
    try {
      for (const script of window.document.querySelectorAll('script[src]')) {
        const src = script.getAttribute('src');
        if (src === 'app.js') break;
        evalInWindow(dom, path.resolve(PUBLIC_DIR, src));
      }
    } catch (error) {
      window.close();
      throw error;
    }
  }

  // Stubs for cross-file renderer globals consumed by sidebar.js.
  // We intentionally use writable globals where sidebar.js mutates them.
  const stubGlobals = {
    // DOM handles normally set up by app.js
    sidebarContent: window.document.getElementById('sidebar-content'),
    statsContent: window.document.getElementById('stats-content'),
    memoryContent: window.document.getElementById('memory-content'),

    // State maps / sets used by sidebar.js — defaults are empty.
    openSessions: new Map(),
    activeSessionId: null,
    activePtyIds: new Set(),
    pendingSessions: new Map(),
    sessionMap: new Map(),
    lastActivityTime: new Map(),
    sortedOrder: [],
    searchMatchIds: null,
    searchMatchProjectPaths: null,
    searchSnippets: null,
    showStarredOnly: false,
    showRunningOnly: false,
    showTodayOnly: false,
    visibleSessionCount: 10,
    sessionMaxAgeDays: 3650, // generous so fixtures aren't filtered out by age
    // attentionSessions / responseReadySessions / sessionBusyState come from
    // the real session-activity.js (evaluated below), not a stub here — that
    // module owns them, and sidebar.js/remote-activity-ui.js must see the
    // exact same Maps/Sets it mutates.
    cachedProjects: [],
    cachedAllProjects: [],

    // Functions normally defined in other renderer files. Tests don't
    // exercise these click paths but rebindSidebarEvents wires the
    // handlers, so they must at least exist.
    showSession: () => {},
    confirmAndStopSession: () => {},
    pollActiveSessions: () => {},
    showNewSessionPopover: () => {},
    showRemoteLaunchDialog: () => {},
    openSettingsViewer: () => {},
    showResumeSessionDialog: () => {},
    showJsonlViewer: () => {},
    forkSession: () => {},
    openSession: () => {},
    loadProjects: () => {},
    launchScheduleCreator: () => {},
    // buildSlugGroup reads persisted slug expand-state from these (app.js);
    // tests default to "nothing expanded".
    getExpandedSlugs: () => new Set(),
    saveExpandedSlugs: () => {},
  };

  for (const [k, v] of Object.entries(stubGlobals)) {
    if (indexOrder) window[k] = v;
    else Object.defineProperty(window, k, { value: v, writable: true, configurable: true });
  }

  if (!indexOrder) {
    // morphdom: load the UMD build into the window so sidebar.js sees `morphdom` global.
    const morphdomSrc = fs.readFileSync(MORPHDOM_PATH, 'utf8');
    vm.runInContext(morphdomSrc, dom.getInternalVMContext(), { filename: 'morphdom-umd.js' });

    // Real utils.js and icons.js — small and dependency-free.
    evalInWindow(dom, path.join(PUBLIC_DIR, 'utils.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'icons.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'subagent-timing.js'));

    // session-state.js (pure domain) + session-activity-dom.js (DOM projection)
    // + session-activity.js (the local-pty adapter: localPtyStates,
    // setActivity/setAttention/purgeActivityFor) — load order mirrors
    // index.html. sidebar.js and remote-activity-ui.js call
    // setActivity/applyStateClasses/sessionItemEl from these.
    evalInWindow(dom, path.join(PUBLIC_DIR, 'session-state.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'session-status-projection.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'process-exit.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'session-activity-dom.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'session-activity.js'));

    // stop-session-ui.js: sidebar.js's archive/delete stop helper (issue #271, see .ai/contexts/session-state.md).
    evalInWindow(dom, path.join(PUBLIC_DIR, 'stop-session-ui.js'));

    // sidebar.js, then remote-activity-ui.js (seedRemoteActivity, called from
    // renderProjects) and local-transcript-adapter.js (onSessionTranscriptActivity).
    evalInWindow(dom, path.join(PUBLIC_DIR, 'bridge-url.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'worktree-nesting.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'modal-stack.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'choice-dialog.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'app-dialogs.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'app-notices.js'));
    if (loadTaskRegistry) evalInWindow(dom, path.join(PUBLIC_DIR, 'task-registry.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'session-selection.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'sidebar.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'remote-activity-ui.js'));
    evalInWindow(dom, path.join(PUBLIC_DIR, 'local-transcript-adapter.js'));
  }
  vm.runInContext('initLocalTranscriptAdapter()', dom.getInternalVMContext());

  const ctx = dom.getInternalVMContext();
  window.sandboxedSessions = new Map();
  loadAppFunctions(ctx, { functions: ['harnessBackgroundReason', 'backgroundActionReason'] });
  const read = (expr) => vm.runInContext(expr, ctx);

  return {
    window,
    document: window.document,
    context: ctx,
    sidebar: {
      renderProjects: window.renderProjects,
      buildSessionItem: window.buildSessionItem,
      buildSubagentItem: window.buildSubagentItem,
      folderId: window.folderId,
      showDeleteSessionDialog: window.showDeleteSessionDialog,
    },
    // The real state owned by session-activity.js — same objects sidebar.js
    // and remote-activity-ui.js read/mutate as bare identifiers.
    sessionBusyState: read('sessionBusyState'),
    attentionSessions: read('attentionSessions'),
    responseReadySessions: read('responseReadySessions'),
    setActivity: read('setActivity'),
    // remote-activity-ui.js's per-session adapter state (const, not a window property — see .ai/contexts/session-state.md).
    remoteSessionStates: read('remoteSessionStates'),
    read,
    evalPublic(name) { evalInWindow(dom, path.join(PUBLIC_DIR, name)); },
    // Simulate the main process emitting subagent-spawned/subagent-completed
    // (session-transitions.js) by invoking the callback sidebar.js registered
    // via window.api.onSubagentSpawned/onSubagentCompleted at eval time.
    emitSubagentSpawned(payload) {
      if (typeof apiTarget._subagentSpawnedCb === 'function') apiTarget._subagentSpawnedCb(payload);
    },
    emitTaskSnapshot(payload) {
      apiTarget._taskSnapshotCb(payload);
    },
    emitHeadTurn(sessionId, state, { revision = 1, lastEntryAt = Date.now() } = {}) {
      window.applyHeadTurnSnapshot({ sessionId, state, revision, lastEntryAt });
    },
    emitSubagentCompleted(payload) {
      if (typeof apiTarget._subagentCompletedCb === 'function') apiTarget._subagentCompletedCb(payload);
    },
    // Simulate the main process emitting session-transcript-activity
    // (local-transcript-adapter.js) — see .ai/contexts/session-state.md.
    emitSessionTranscriptActivity(payload) {
      if (typeof apiTarget._sessionTranscriptActivityCb === 'function') apiTarget._sessionTranscriptActivityCb(payload);
    },
    destroy() {
      window.close();
    },
  };
}

function evalInWindow(dom, file) {
  const src = fs.readFileSync(file, 'utf8');
  vm.runInContext(src, dom.getInternalVMContext(), { filename: file });
}

// Build a deterministic sample project fixture.
function makeSampleProject(overrides = {}) {
  const projectPath = overrides.projectPath || '/home/dev/myproj';
  const baseTime = Date.parse('2026-05-22T10:00:00Z');
  const t = (offset) => new Date(baseTime + offset).toISOString();

  // 2 top-level sessions, 3 subagents (one orphan — parent missing),
  // 1 starred, 1 archived.
  const sessions = [
    {
      sessionId: 's-top-1',
      name: 'main session',
      summary: 'top level 1',
      modified: t(0),
      starred: true,
      archived: 0,
      messageCount: 12,
    },
    {
      sessionId: 's-top-2',
      name: 'second session',
      summary: 'top level 2',
      modified: t(-1000),
      starred: false,
      archived: 1, // archived
      messageCount: 4,
    },
    {
      sessionId: 's-sub-1',
      parentSessionId: 's-top-1',
      subagentType: 'explore',
      description: 'explore subagent',
      modified: t(-2000),
      messageCount: 3,
    },
    {
      sessionId: 's-sub-2',
      parentSessionId: 's-top-1',
      subagentType: 'plan',
      description: 'plan subagent',
      modified: t(-3000),
      messageCount: 5,
    },
    {
      sessionId: 's-sub-orphan',
      parentSessionId: 's-missing-parent',
      subagentType: 'review',
      description: 'orphan subagent',
      modified: t(-4000),
      messageCount: 2,
    },
  ];

  return {
    projectPath,
    sessions,
    ...overrides,
  };
}

// Answer the showChoiceDialog modal (public/choice-dialog.js) once it opens:
// untick the named boxes, then click its confirm or its cancel button.
// Resolves to the overlay, or null when no dialog opened.
async function answerChoiceDialog(ctx, { confirm = true, uncheck = [] } = {}) {
  let overlay = null;
  for (let i = 0; i < 50 && !overlay; i++) {
    overlay = ctx.document.querySelector('.modal-overlay');
    if (!overlay) await new Promise(r => setTimeout(r, 0));
  }
  if (!overlay) return null;
  for (const id of uncheck) {
    const box = overlay.querySelector(`input[type="checkbox"][data-choice-id="${id}"]`);
    if (!box) throw new Error(`answerChoiceDialog: no box "${id}"`);
    box.checked = false;
  }
  overlay.querySelector(confirm ? '.choice-dialog-confirm' : '.choice-dialog-cancel').click();
  return overlay;
}

module.exports = { setupSidebarDom, makeSampleProject, answerChoiceDialog };
