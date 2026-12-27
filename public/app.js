const statusBarInfo = document.getElementById('status-bar-info');
const statusBarActivity = document.getElementById('status-bar-activity');
const indexingBanner = document.getElementById('indexing-banner');
const indexingBannerText = document.getElementById('indexing-banner-text');
const terminalsEl = document.getElementById('terminals');
const sidebarContent = document.getElementById('sidebar-content');
const placeholder = document.getElementById('placeholder');
const archiveToggle = document.getElementById('archive-toggle');
const starToggle = document.getElementById('star-toggle');
const searchInput = document.getElementById('search-input');
const terminalHeader = document.getElementById('terminal-header');
const terminalHeaderName = document.getElementById('terminal-header-name');
const terminalHeaderId = document.getElementById('terminal-header-id');
const terminalHeaderStatus = document.getElementById('terminal-header-status');
const terminalHeaderShell = document.getElementById('terminal-header-shell');
const terminalHeaderSandbox = document.getElementById('terminal-header-sandbox');
// sessionId -> whether that session's claude runs inside the bwrap sandbox.
const sandboxedSessions = new Map();
function setSessionSandboxed(sessionId, on) { sandboxedSessions.set(sessionId, !!on); }
const terminalStopBtn = document.getElementById('terminal-stop-btn');
const runningToggle = document.getElementById('running-toggle');
const todayToggle = document.getElementById('today-toggle');
const loadingStatus = document.getElementById('loading-status');
const sessionFilters = document.getElementById('session-filters');
const searchBar = document.getElementById('search-bar');
const statsContent = document.getElementById('stats-content');
const memoryContent = document.getElementById('memory-content');
const statsViewer = document.getElementById('stats-viewer');
const statsViewerBody = document.getElementById('stats-viewer-body');
const memoryViewer = document.getElementById('memory-viewer');
const memoryPanel = new ViewerPanel(memoryViewer, {
  copyPath: true, copyContent: true,
  openExternal: true, revealInFolder: true,
  language: 'markdown', storageKey: 'markdownPreviewMode',
  onSave: (filePath, content, expected) => window.api.saveMemory(filePath, content, expected),
});
const terminalArea = document.getElementById('terminal-area');
const settingsViewer = document.getElementById('settings-viewer');
const globalSettingsBtn = document.getElementById('global-settings-btn');
const addProjectBtn = document.getElementById('add-project-btn');
const resortBtn = document.getElementById('resort-btn');
const jsonlViewer = document.getElementById('jsonl-viewer');
const jsonlViewerTitle = document.getElementById('jsonl-viewer-title');
const jsonlViewerSessionId = document.getElementById('jsonl-viewer-session-id');
const jsonlViewerBody = document.getElementById('jsonl-viewer-body');
const gridViewer = document.getElementById('grid-viewer');
const gridViewerCount = document.getElementById('grid-viewer-count');
let gridViewActive = localStorage.getItem('gridViewActive') === '1';

// Map<sessionId, { terminal, element, fitAddon, session, closed }>
const openSessions = new Map();
window._openSessions = openSessions;
let activeSessionId = sessionStorage.getItem('activeSessionId') || null;
function setActiveSession(id) {
  activeSessionId = id;
  if (id) sessionStorage.setItem('activeSessionId', id);
  else sessionStorage.removeItem('activeSessionId');
  // Update file panel to show this session's open files/diffs
  if (typeof switchPanel === 'function') switchPanel(id);
  reportActivityFocus();
}

// see .ai/contexts/activitywatch.md ("Attention")
function reportActivityFocus() {
  if (!window.api || typeof window.api.reportActivityFocus !== 'function') return;
  const terminalShown = !terminalArea || terminalArea.style.display !== 'none';
  if (!activeSessionId || !document.hasFocus() || !terminalShown) { window.api.reportActivityFocus(null); return; }
  const s = sessionMap.get(activeSessionId) || {};
  window.api.reportActivityFocus({
    sessionId: activeSessionId,
    // see .ai/contexts/activitywatch.md ("What reaches the server")
    name: cleanDisplayName(s.name || s.aiTitle) || '',
    project: s.projectPath || '',
  });
}
// see .ai/contexts/activitywatch.md ("Running")
function reportActivityTitles() {
  if (!window.api || typeof window.api.reportActivityTitles !== 'function') return;
  const list = [];
  for (const id of openSessions.keys()) {
    const s = sessionMap.get(id) || {};
    list.push({ sessionId: id, name: cleanDisplayName(s.name || s.aiTitle) || '' });
  }
  window.api.reportActivityTitles(list);
}
window.addEventListener('focus', reportActivityFocus);
window.addEventListener('blur', reportActivityFocus);
// see .ai/contexts/activitywatch.md ("Attention")
if (terminalArea && typeof MutationObserver === 'function') {
  new MutationObserver(reportActivityFocus).observe(terminalArea, { attributes: true, attributeFilter: ['style'] });
}
// Persist slug group expand state across reloads
function getExpandedSlugs() {
  try { return new Set(JSON.parse(sessionStorage.getItem('expandedSlugs') || '[]')); } catch { return new Set(); }
}
function saveExpandedSlugs() {
  const expanded = [];
  document.querySelectorAll('.slug-group:not(.collapsed)').forEach(g => { if (g.id) expanded.push(g.id); });
  sessionStorage.setItem('expandedSlugs', JSON.stringify(expanded));
}
let showArchived = false;
let showStarredOnly = false;
let showRunningOnly = false;
let showTodayOnly = false;
let cachedProjects = [];
let cachedAllProjects = [];
let activePtyIds = new Set();
const ptyGenerations = new Map();
const pendingOpens = new Map();
let sortedOrder = []; // [{ projectPath, itemIds: [itemId, ...] }, ...] — single source of truth for sidebar order
let activeTab = 'sessions';
let visibleSessionCount = SETTING_DEFAULTS.visibleSessionCount;
let sessionMaxAgeDays = SETTING_DEFAULTS.sessionMaxAgeDays;
const pendingSessions = new Map(); // sessionId → { session, projectPath, folder }

// Bridge functions for settings-panel.js
window._setVisibleSessionCount = (v) => { visibleSessionCount = v; };
window._setSessionMaxAge = (v) => { sessionMaxAgeDays = v; };
window.bindTerminalThemes(() => openSessions);
// Live-apply the terminal right-click behavior (terminalRightClickMode lives in
// terminal-context-menu.js); takes effect on the next right-click, no relaunch.
window._applyTerminalRightClick = (mode) => { terminalRightClickMode = mode || SETTING_DEFAULTS.terminalRightClick; };

// --- Working-set persistence (open sessions → global.openWorkingSet) ---
// Guard: while restoring, suppress incremental persist calls.
let restoringWorkingSet = false;
let restoreRunDepth = 0;
let persistWorkingSetTimer = null;
const RESTORE_STAGGER_MS = 500;
const RESTORE_ACTIVE_WAIT_MS = 20000;
const LIVE_ELSEWHERE_NOTICE_MS = 15000;

// Cold-cache retry-until-indexed: see .ai/contexts/session-cache.md.
let restorePlanner = null;
let restoreMode = 'off';
let restoreIndexingDone = false;
let sessionOpenedOutsideRestore = false;
let continuationRetryCancelled = false;

// see .ai/contexts/cli-session-state.md ("Live elsewhere")
const skippedWorkingSetEntries = new Map();
let restoreSavedIndex = new Map();
let restoreAwaitingConsent = [];
const restoreInFlight = new Map();

// see .ai/contexts/session-cache.md ("Restore on click")
const dormantWorkingSet = new Map();

// see docs/session-restore.md ("A restored session whose CLI never connects")
const CLI_RESTART_EXIT_WAIT_MS = 10000;
const cliLiveness = createCliLiveness({
  isOnline: () => navigator.onLine !== false,
  onChange: sessionId => applyStateClasses(sessionId, storedActivitySnapshot(sessionId)),
  restart: sessionId => restartSessionWithoutCli(sessionId),
});
window.addEventListener('online', () => cliLiveness.online());
window.addEventListener('offline', () => cliLiveness.offline());

async function armCliLiveness(sessionId) {
  let reply = null;
  try { reply = await window.api.noCliRestartSpent(sessionId); } catch { reply = null; }
  cliLiveness.expect(sessionId, { restartSpent: reply?.ok !== true || reply.spent !== false });
}

function noCliRestartIdentity(entry) {
  return JSON.stringify([[...openSessions].filter(([, open]) => open === entry).map(([id]) => id),
    entry.session?.sessionId, entry.session?.headSessionId || null, [...(entry.session?.mergedMemberIds || [])].sort()]);
}

async function restartSessionWithoutCli(sessionId) {
  const entry = openSessions.get(sessionId);
  if (!entry || entry.closed || entry.attach || entry.session?.remoteAlias || !activePtyIds.has(sessionId)) return false;
  const projected = storedActivitySnapshot(sessionId);
  if (projected?.headTurn !== 'closed' || projected.busy !== false || projected.attention) return false;
  const identity = noCliRestartIdentity(entry);
  const wasActive = activeSessionId === sessionId;
  const closed = new Promise(resolve => { (entry.closedWaiters ||= []).push(resolve); });
  let stopped;
  try { stopped = await window.api.restartNoCliSession(sessionId); } catch { return false; }
  if (stopped?.ok !== true) return false;
  let timer;
  const exited = await Promise.race([closed.then(() => true),
    new Promise(resolve => { timer = setTimeout(() => resolve(false), CLI_RESTART_EXIT_WAIT_MS); })]);
  clearTimeout(timer);
  if (!exited || openSessions.get(sessionId) !== entry || noCliRestartIdentity(entry) !== identity) return false;
  cliLiveness.expect(sessionId, { restartSpent: true });
  try {
    await openSession(sessionMap.get(sessionId) || entry.session, undefined, {
      automatic: true, fromRestore: true, activate: wasActive, activeFrom: activeSessionId,
    });
  } finally {
    cliLiveness.settle(sessionId);
  }
  return true;
}

function dismissDormantSession(sessionId) {
  if (!dormantWorkingSet.delete(sessionId)) return;
  persistWorkingSet();
  refreshSidebar();
}

function indexedRowOf(sessionId) {
  return localMergedMemberRows.get(sessionId) || sessionMap.get(sessionId)
    || [...sessionMap.values()].find(s => s.mergedMemberIds?.includes(sessionId));
}

function indexedSessionById(sessionId) {
  const row = sessionMap.get(sessionId) || indexedRowOf(sessionId);
  return row && (row.sessionId === sessionId ? row : { ...row, sessionId, mergedMemberIds: [] });
}

function dormantRowIds(row) {
  return row ? [row.dataset.sessionId, ...(row.dataset.mergedMemberIds?.split(' ') || [])] : [];
}

function syncDormantRow(sessionId) {
  const row = sessionItemEl(sessionId);
  if (row) {
    row.classList.toggle('dormant', dormantRowIds(row).some(id => dormantWorkingSet.has(id)));
    paintSessionIcon(row.querySelector('.session-icon'), sessionId);
  }
}

function clearDormantRow(sessionId) {
  if (!dormantWorkingSet.size) return false;
  let cleared = false;
  for (const id of new Set([sessionId, ...dormantRowIds(sessionItemEl(sessionId))])) cleared = dormantWorkingSet.delete(id) || cleared;
  syncDormantRow(sessionId);
  return cleared;
}

// Serialise concurrent read-modify-write calls so two async persist paths
// (e.g. sidebar-resize and a working-set flush arriving in the same tick)
// cannot interleave and silently drop each other's keys.
let _persistChain = Promise.resolve();
window.flushProjectDeletionWrites = () => _persistChain;

function saveGlobalSettings(patch, { remove = [] } = {}) {
  const epoch = window.projectDeletionWriteEpoch;
  const defer = () => {
    const pending = window.projectDeletionDeferredSettings;
    window.projectDeletionDeferredSettings = {
      patch: { ...pending?.patch, ...patch },
      remove: [...new Set([...(pending?.remove || []).filter(key => !Object.hasOwn(patch, key)), ...remove])],
    };
    queueMicrotask(() => window.flushDeferredProjectDeletionWrites?.());
    return 'deferred';
  };
  const write = _persistChain.then(async () => {
    if (window.projectDeletionWritesBlocked || epoch !== window.projectDeletionWriteEpoch) return defer();
    await window.api.mergeGlobalSettings(patch, remove);
    return true;
  });
  _persistChain = write.catch(error => console.warn('[switchboard] failed to persist global settings', error));
  return write;
}

// see docs/session-restore.md ("Closing the app")
let exitingApp = false;
const exitHandoffs = new Map();
const exitBackgroundAttempts = new Map();
let exitingAppTimer = null;
let persistSkippedWhileExiting = false;
let savedWorkingSetRead = false;
const EXIT_FLUSH_GRACE_MS = 10000;

function persistWorkingSet({ final = false, checked = false } = {}) {
  if (exitingApp && !final) {
    persistSkippedWhileExiting = true;
    return _persistChain;
  }
  const defer = () => {
    window.projectDeletionDeferredWorkingSet = { final: final || !!window.projectDeletionDeferredWorkingSet?.final, checked };
    if (final) console.warn('[switchboard] final working-set flush deferred: project deletion is awaiting a reply or invalidated its snapshot');
    queueMicrotask(() => window.flushDeferredProjectDeletionWrites?.());
  };
  const write = _persistChain.then(async () => {
    if (window.projectDeletionWritesBlocked) return defer();
    const set = [];
    for (const [sessionId, entry] of openSessions) {
      if (entry.session.type === 'terminal') continue; // exclude plain shells
      if (entry.attach && (pendingRestoreEntries().some(({ item }) => item.sessionId === sessionId)
        || skippedWorkingSetEntries.get(sessionId)?.keepAttached)) continue;
      if (entry.closed) continue;
      // see docs/session-restore.md ("A session with no transcript yet")
      const fresh = pendingSessions.has(sessionId);
      if (fresh && (entry.session.remoteAlias || pendingSessions.get(sessionId).restorable === false)) continue;
      set.push({
        sessionId,
        projectPath: (typeof sessionMap !== 'undefined' && sessionMap.get(sessionId)?.projectPath) || entry.session.projectPath,
        active: sessionId === activeSessionId,
        ...(entry.attach ? { bg: true, ...(typeof entry.attachJobId === 'string' && entry.attachJobId ? { attachJobId: entry.attachJobId } : {}) } : {}),
        ...(entry.chosenPart && !entry.attach ? { chosenPart: entry.chosenPart } : {}),
        ...(fresh ? { fresh: true, ...(entry.session.runtime ? { runtime: entry.session.runtime } : {}) } : {}),
      });
    }
    const liveAttach = (id) => { const open = openSessions.get(id); return !!open && !open.closed && !!open.attach; };
    const failedBgAttach = (id) => { const open = openSessions.get(id); return !!open?.closed && !!open.attach && !!open.bgRestore; };
    const notStarted = pendingRestoreEntries()
      .filter(({ item }) => !openSessions.has(item.sessionId) || liveAttach(item.sessionId))
      .map(entry => ({ ...entry, keepAttached: liveAttach(entry.item.sessionId) }));
    const heldActive = notStarted.find(({ item }) => item.active);
    if (heldActive) for (const e of set) e.active = false;
    const held = [...new Map([...skippedWorkingSetEntries.values(), ...dormantWorkingSet.values(), ...notStarted]
      .filter(({ item, keepAttached }) => {
        if (keepAttached) return liveAttach(item.sessionId) || (item.bg && failedBgAttach(item.sessionId));
        const open = openSessions.get(item.sessionId);
        return !open || open.closed;
      }).map(entry => [entry.item.sessionId, entry])).values()]
      .sort((a, b) => a.index - b.index);
    for (const { item, index, keepAttached } of held) {
      const active = heldActive ? heldActive.item === item : !!keepAttached && item.sessionId === activeSessionId;
      const attachJobId = openSessions.get(item.sessionId)?.attachJobId || item.attachJobId;
      set.splice(Math.min(index, set.length), 0, { sessionId: item.sessionId, projectPath: item.projectPath, active, ...(item.chosenPart && !item.bg ? { chosenPart: item.chosenPart } : {}), ...(item.fresh ? { fresh: true, ...(item.runtime ? { runtime: item.runtime } : {}) } : {}), ...(item.bg || (keepAttached && liveAttach(item.sessionId)) ? { bg: true, ...(typeof attachJobId === 'string' && attachJobId ? { attachJobId } : {}) } : {}) });
    }
    if (!set.some(e => e.active)) {
      const opening = set.find(e => pendingSessions.get(e.sessionId)?.openingActive);
      if (opening) opening.active = true;
    }
    await window.api.mergeGlobalSettings({ openWorkingSet: set.filter(item => !window.isDeletedProjectRestoreTarget?.(item)) });
  });
  _persistChain = write.catch((e) => { if (!checked) console.warn('[switchboard] failed to persist working set', e); });
  return checked ? write : _persistChain;
}

// see .ai/contexts/session-cache.md ("Working-set restore: retry until indexing is done")
function pendingRestoreEntries() {
  const pending = [...restoreAwaitingConsent, ...restoreInFlight.values()];
  if (restorePlanner && !restorePlanner.isSettled()) pending.push(...restorePlanner.pending());
  return pending.filter(item => !window.isDeletedProjectRestoreTarget?.(item)).map(item => ({
    item,
    index: restoreSavedIndex.has(item.sessionId) ? restoreSavedIndex.get(item.sessionId) : Number.MAX_SAFE_INTEGER,
  }));
}

async function applyProjectDeletion(result) {
  if (!result?.ok || result.state !== 'committed' || !result.invalidation) return;
  const targets = result.invalidation.restoreTargets || [];
  for (const target of targets) {
    const key = projectDeletionKey(target);
    if (!projectDeletionRestoreTargets.has(key)) projectDeletionRestoreTargets.set(key, { ids: new Set(), loadGeneration: 0 });
    const tombstone = projectDeletionRestoreTargets.get(key);
    tombstone.ids.add(target.sessionId);
    tombstone.loadGeneration = loadProjects.state?.started || 0;
  }
  const matches = item => !!item && !!window.isDeletedProjectRestoreTarget(item);
  for (const target of targets) {
    const id = target.sessionId;
    const entry = openSessions.get(id);
    if (entry && matches({ ...entry.session, sessionId: id })) {
      closeAllDiffs(id);
      destroySession(id);
    }
    if (matches(restoreInFlight.get(id))) restoreInFlight.delete(id);
    const pending = pendingSessions.get(id);
    if (pending && matches({ ...pending.session, sessionId: id, projectPath: pending.projectPath })) pendingSessions.delete(id);
    for (const map of [dormantWorkingSet, skippedWorkingSetEntries]) if (matches(map.get(id)?.item)) map.delete(id);
    if (matches(sessionMap.get(id))) sessionMap.delete(id);
    restoreSavedIndex.delete(id);
    window._continuationChoices?.delete(id);
    window._startupResumeResolutions?.delete(id);
    if (typeof filePanelState !== 'undefined') {
      const state = filePanelState.get(id);
      const tab = state?.currentTab;
      const touched = tab?.type === 'touched' ? tab : tab?.returnList;
      if (touched?.type === 'touched') {
        const fresh = { ...touched, data: null, refreshing: false, refreshPending: false, loading: false };
        if (tab === touched) state.currentTab = fresh; else tab.returnList = fresh;
      }
    }
  }
  restoreAwaitingConsent = restoreAwaitingConsent.filter(item => !matches(item));
  if (!restoreAwaitingConsent.length) document.getElementById('restore-toast')?.remove();
  if (activeSessionId && !openSessions.has(activeSessionId)) {
    setActiveSession(null); switchPanel(null);
    placeholder.style.display = 'flex'; terminalHeader.style.display = 'none';
  }
  resetSearchFilter();
  queueSchedulesReload();
  if (typeof loadMemories === 'function') await loadMemories();
}

function schedulePersistWorkingSet() {
  if (!savedWorkingSetRead) return;
  if (restoringWorkingSet) return;
  if (exitingApp) {
    persistSkippedWhileExiting = true;
    return;
  }
  if (persistWorkingSetTimer) clearTimeout(persistWorkingSetTimer);
  persistWorkingSetTimer = setTimeout(() => {
    persistWorkingSetTimer = null;
    persistWorkingSet();
  }, 500);
}

async function flushStateForExit({ checked = false } = {}) {
  if (persistWorkingSetTimer) {
    clearTimeout(persistWorkingSetTimer);
    persistWorkingSetTimer = null;
  }
  exitingApp = true;
  persistSkippedWhileExiting = false;
  if (exitingAppTimer) clearTimeout(exitingAppTimer);
  exitingAppTimer = setTimeout(() => {
    exitingApp = false;
    exitingAppTimer = null;
    if (persistSkippedWhileExiting) {
      persistSkippedWhileExiting = false;
      persistWorkingSet();
    }
  }, EXIT_FLUSH_GRACE_MS);
  if (!savedWorkingSetRead) {
    if (checked) throw new Error('saved set not read');
    return _persistChain;
  }
  await persistWorkingSet({ final: true, checked });
  if (checked) return { saved: true };
}
window.flushStateForExit = flushStateForExit;
if (window.api.onExitFlush) window.api.onExitFlush(() => { if (typeof exitBackgroundAttempts !== 'undefined') for (const [attempt] of exitBackgroundAttempts) finishExitBackground(attempt, { external: true }); flushStateForExit(); });

function releaseExitState() {
  exitingApp = false;
  if (exitingAppTimer) clearTimeout(exitingAppTimer);
  exitingAppTimer = null;
  if (persistSkippedWhileExiting) {
    persistSkippedWhileExiting = false;
    persistWorkingSet();
  }
}
window.releaseExitState = releaseExitState;
if (window.api.onExitAttemptInvalidated) window.api.onExitAttemptInvalidated(() => releaseExitState());

async function runRestore(list, { retryAfterIndexing = !restoreIndexingDone } = {}) {
  restoreRunDepth++;
  const backgroundTasks = [];
  try {
    const indexedSessions = new Map(sessionMap);
    for (const row of sessionMap.values()) {
      for (const sessionId of row.mergedMemberIds || []) {
        if (!indexedSessions.has(sessionId)) indexedSessions.set(sessionId, rowHeadSession(row, sessionId));
      }
    }
    const startsFresh = item => !item.bg && item.fresh && !indexedSessions.has(item.sessionId);
    const pending = list.filter(item => !window.isDeletedProjectRestoreTarget?.(item) && (startsFresh(item) || indexedSessions.has(item.sessionId)) && !openSessions.has(item.sessionId));
    for (const item of pending) restoreInFlight.set(item.sessionId, item);
    const skippedNow = [];
    const startedAs = new Map();
    // see .ai/contexts/bg-agents.md ("Restore of background sessions")
    const savedActive = list.find(i => i.active) || null;
    const activeItem = savedActive && !startsFresh(savedActive) ? savedActive : null;
    const reorderRestoredTabs = () => {
      const order = new Map(restoreSavedIndex);
      for (const [id, newId] of startedAs) order.set(newId, order.get(id));
      const entries = [...openSessions];
      const saved = entries.filter(([id]) => order.has(id)).sort(([a], [b]) => order.get(a) - order.get(b));
      let savedPosition = 0;
      const ordered = entries.map(entry => order.has(entry[0]) ? saved[savedPosition++] : entry);
      openSessions.clear();
      for (const [id, entry] of ordered) openSessions.set(id, entry);
    };
    const RESTORE_BACKGROUND_CONCURRENCY = 2;
    const activeWaitMs = typeof RESTORE_ACTIVE_WAIT_MS === 'number' ? RESTORE_ACTIVE_WAIT_MS : 20000;
    let activeGate = null, activeGatePending = false;
    const nothingShown = () => !activeSessionId || !openSessions.has(activeSessionId);
    const showWhenOpened = item => ({ activate: nothingShown() && (!activeGatePending || item === activeItem), activeFrom: activeSessionId });
    const restoredFallbackId = () => {
      const shownItem = savedActive || list[list.length - 1];
      const activeId = shownItem && (startedAs.get(shownItem.sessionId) || shownItem.sessionId);
      const restoredIds = new Set([...list.map(item => startedAs.get(item.sessionId) || item.sessionId), ...skippedWorkingSetEntries.keys()]);
      const opened = id => openSessions.has(id) && !openingSessions.has(id);
      return activeId && opened(activeId) ? activeId
        : [...openSessions.keys()].find(id => restoredIds.has(id) && opened(id) && !openSessions.get(id).closed);
    };
    const fillEmptyScreen = () => {
      const fallbackId = restoredFallbackId();
      if (fallbackId && nothingShown()) showSession(fallbackId);
    };
    let backgroundSlots = 0;
    const backgroundWaiters = [];
    const acquireBackgroundSlot = () => backgroundSlots < RESTORE_BACKGROUND_CONCURRENCY
      ? (backgroundSlots++, Promise.resolve())
      : new Promise(resolve => backgroundWaiters.push(resolve)).then(() => { backgroundSlots++; });
    const releaseBackgroundSlot = () => { backgroundSlots--; backgroundWaiters.shift()?.(); };
    const acquireBackgroundSlotBefore = deadline => {
      if (backgroundSlots < RESTORE_BACKGROUND_CONCURRENCY) { backgroundSlots++; return Promise.resolve(true); }
      if (Date.now() >= deadline) return Promise.resolve(false);
      return new Promise(resolve => {
        let timer;
        const waiter = () => { clearTimeout(timer); backgroundSlots++; resolve(true); };
        backgroundWaiters.push(waiter);
        timer = setTimeout(() => {
          const index = backgroundWaiters.indexOf(waiter);
          if (index !== -1) backgroundWaiters.splice(index, 1);
          resolve(false);
        }, Math.max(0, deadline - Date.now()));
      });
    };

    let harnessLabels = null;
    const harnessLabel = async runtime => {
      if (!harnessLabels) {
        harnessLabels = new Map();
        try { for (const h of (await window.api.getHarnesses?.()) || []) if (h?.id) harnessLabels.set(h.id, h.label); } catch {}
      }
      return harnessLabels.get(runtime) || null;
    };
    try {
      const liveById = await liveElsewhereMany(pending.filter(item => !startsFresh(item)).map(item => item.sessionId), { api: window.api });
      const deferredItems = new Set(), backgroundTaskById = new Map();
      const ordered = activeItem ? [activeItem, ...list.filter(item => item !== activeItem)] : [...list];
      for (const item of ordered) {
        const position = list.indexOf(item);
        if (window.isDeletedProjectRestoreTarget?.(item)) continue;
        if (activeGate && item.bg !== true) await activeGate;
        if (startsFresh(item)) {
          if (!restoreInFlight.has(item.sessionId)) continue;
          try {
            const project = { projectPath: item.projectPath };
            const options = await resolveDefaultSessionOptions(project);
            if (window.isDeletedProjectRestoreTarget?.(item)) continue;
            delete options.worktree;
            delete options.worktreeName;
            if (item.runtime) { options.runtime = item.runtime; options.runtimeLabel = await harnessLabel(item.runtime); }
            const newId = await launchNewSession(project, options, item.sessionId, showWhenOpened(item));
            if (newId) startedAs.set(item.sessionId, newId);
          } finally {
            restoreInFlight.delete(item.sessionId);
          }
          await new Promise(r => setTimeout(r, RESTORE_STAGGER_MS));
          continue;
        }
        let s = indexedSessions.get(item.sessionId);
        if (!s || openSessions.has(item.sessionId)) {
          restoreInFlight.delete(item.sessionId);
          continue;
        }
        const originalId = item.sessionId;
        const originalSession = s;
        if (item.bg === true) {
          s = { ...s, projectPath: s.projectPath || item.projectPath };
          const index = restoreSavedIndex.get(originalId) ?? position;
          skippedWorkingSetEntries.set(originalId, { item, index });
          const session = s;
          const task = (async () => {
            try {
              await acquireBackgroundSlot();
              let holding = true;
              try {
                const background = await prepareBackgroundRestore(session, item, { pause: async (ms, deadline) => {
                  releaseBackgroundSlot();
                  holding = false;
                  await new Promise(resolve => setTimeout(resolve, ms));
                  holding = await acquireBackgroundSlotBefore(deadline);
                } });
                if (background && !window.isDeletedProjectRestoreTarget?.(item)) await openSession(session, undefined, { automatic: true, fromRestore: true, allowBgAttach: true, continuationResolved: true, ...showWhenOpened(item), ...background });
              } finally { if (holding) releaseBackgroundSlot(); }
              reorderRestoredTabs();
            } finally {
              restoreInFlight.delete(originalId);
              schedulePersistWorkingSet();
            }
          })();
          task.catch(err => showSessionActionFailure('Restore', session, err.message || String(err), 'Open it from the sidebar to retry restoring.'));
          backgroundTasks.push(task);
          backgroundTaskById.set(originalId, task);
          if (item === activeItem) {
            let timer;
            activeGatePending = true;
            const activeFrom = activeSessionId;
            const expired = new Promise(resolve => { timer = setTimeout(resolve, activeWaitMs); });
            activeGate = Promise.race([task.catch(() => {}), expired]).then(() => {
              activeGatePending = false;
              clearTimeout(timer);
              if (activeSessionId === activeFrom) fillEmptyScreen();
            });
          }
          continue;
        }
        let holdReason = { waitingForIndex: false };
        let continuationNotice;
        s = { ...s, projectPath: s.projectPath || item.projectPath };
        s = await resolveResumeSession(s, { automatic: true, api: window.api, chosenOver: item.chosenPart,
          choices: (window._continuationChoices ||= new Map()), rowKey: indexedRowOf(s.sessionId)?.sessionId || s.sessionId,
          memoryNotify: notice => showAppNotice(notice),
          resolveRow: candidate => {
            const row = indexedRowOf(candidate.sessionId);
            return row ? rowHeadSession(row) : { ...s, projectPath: item.projectPath || s.projectPath, sessionId: candidate.sessionId, headSessionId: candidate.sessionId, mergedMemberIds: [] };
          },
          notify: notice => { continuationNotice = notice; }, resolutions: window._startupResumeResolutions,
          onHold: reason => { holdReason = reason; } });
        if (window.isDeletedProjectRestoreTarget?.(item)) continue;
        if (!s) {
          const index = restoreSavedIndex.has(originalId) ? restoreSavedIndex.get(originalId) : position;
          skippedWorkingSetEntries.set(originalId, { item, index, retryContinuation: retryAfterIndexing });
          skippedNow.push({ session: originalSession, continuation: true, ...holdReason, retryAfterIndexing });
          restoreInFlight.delete(originalId);
          continue;
        }
        let keptChoice;
        {
          const partIds = [originalSession, s].flatMap(part => [part.sessionId, part.headSessionId, ...(part.mergedMemberIds || [])]);
          const background = [...list, ...[...skippedWorkingSetEntries.values()].map(entry => entry.item)]
            .find(other => other.bg === true && other.sessionId !== originalId && other.sessionId !== item.chosenPart && partIds.includes(other.sessionId));
          if (background && !deferredItems.has(item)) {
            deferredItems.add(item);
            ordered.push(item);
            continue;
          }
          if (background) {
            await backgroundTaskById.get(background.sessionId)?.catch(() => {});
            const open = openSessions.get(background.sessionId);
            if (!open || open.closed) {
              skippedWorkingSetEntries.set(originalId, { item, index: restoreSavedIndex.get(originalId) ?? position });
              skippedNow.push({ session: originalSession, continuation: true, reason: 'It continued in a background session that was not restored',
                recovery: 'Open it from the sidebar to choose what to open.' });
              restoreInFlight.delete(originalId);
              continue;
            }
          }
          if (s.sessionId === originalId && s.headSessionId && s.headSessionId !== originalId && s.headSessionId !== item.chosenPart
            && !(refusedBackgroundPart(s) && !(await window.api.getSessionLiveElsewhere(s.headSessionId).catch(() => null)))) s = rowHeadSession(s);
          if (item.chosenPart && [s.sessionId, ...(s.mergedMemberIds || [])].includes(item.chosenPart)) keptChoice = item.chosenPart;
        }
        if (s.sessionId !== originalId) {
          restoreSavedIndex.set(s.sessionId, restoreSavedIndex.get(originalId) ?? position);
          skippedWorkingSetEntries.delete(originalId);
          item.sessionId = s.sessionId;
        }
        let live = liveById[originalId] || null;
        if (s.sessionId !== originalId) {
          try { live = await window.api.getSessionLiveElsewhere(s.sessionId); } catch { live = null; }
        }
        let opened;
        if (window.isDeletedProjectRestoreTarget?.(item)) continue;
        let blockedBy;
        if (typeof armCliLiveness === 'function') await armCliLiveness(s.sessionId);
        try {
          opened = await openSession(s, undefined, {
            automatic: true, fromRestore: true, live, continuationResolved: true, chosenPart: keptChoice, allowBgAttach: s.sessionId !== originalId || item.bg === true, ...showWhenOpened(item),
            onBlocked: part => { blockedBy = { session: part.sessionId === s.sessionId ? s : { sessionId: part.sessionId, projectPath: part.live?.cwd }, live: part.live }; },
          });
        } finally {
          restoreInFlight.delete(originalId);
          if (typeof cliLiveness !== 'undefined') cliLiveness.settle(s.sessionId);
        }
        if (opened === false) {
          const index = restoreSavedIndex.has(item.sessionId) ? restoreSavedIndex.get(item.sessionId) : position;
          skippedWorkingSetEntries.set(item.sessionId, { item, index });
          if (blockedBy) skippedNow.push(blockedBy);
          else if (live) skippedNow.push({ session: s, live });
          continue;
        }
        reorderRestoredTabs();
        if (openSessions.has(s.sessionId) && !openSessions.get(s.sessionId).closed) {
          clearAppNotice(sessionActionNoticeId('Restore', originalSession));
          if (continuationNotice) showAppNotice(continuationNotice);
        }
        if (s.sessionId !== originalId && openSessions.get(s.sessionId)?.attach) {
          skippedWorkingSetEntries.set(s.sessionId, { item, index: restoreSavedIndex.get(s.sessionId), keepAttached: true });
        }
        await new Promise(r => setTimeout(r, RESTORE_STAGGER_MS));
      }
    } finally {
      for (const item of pending) if (!item.bg) restoreInFlight.delete(item.sessionId);
      if (backgroundTasks.length) {
        restoringWorkingSet = false;
        schedulePersistWorkingSet();
      }
    }
    if (skippedNow.length) showLiveElsewhereNotice(skippedNow);
    let indexingRetried = false;
    if (retryAfterIndexing && restoreIndexingDone && skippedNow.some(item => item.continuation)) {
      indexingRetried = true;
      await markRestoreIndexingDone();
    }
    await Promise.allSettled(backgroundTasks);
    if (!indexingRetried && retryAfterIndexing && restoreIndexingDone && skippedNow.some(item => item.continuation)) {
      await markRestoreIndexingDone();
    }
    fillEmptyScreen();
  } finally {
    try { await Promise.allSettled(backgroundTasks); }
    finally { restoreRunDepth--; }
  }
}


async function prepareBackgroundRestore(session, item, { attachOnly = false, interactive = false, onRefused, afterRespawn = false,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const RESTORE_BACKGROUND_VERB_RECONCILE_DESCRIPTOR_CHECK_TIMEOUT_MS = 120000;
  const RESTORE_BACKGROUND_TRANSITIONAL_STATE_MS = 30000;
  let result;
  let attempts = 0;
  let live;
  let recovery;
  let respawned = afterRespawn;
  let unusableFirst = false;
  let polling = false;
  let pollStarted = false;
  let cancelled = false;
  const polls = prepareBackgroundRestore.polls ||= new Map();
  const startedFrom = typeof activeSessionId === 'undefined' ? undefined : activeSessionId;
  const token = {};
  polls.set(item.sessionId, token);
  const firstAt = Date.now();
  const abandoned = () => exitingApp || polls.get(item.sessionId) !== token || openSessions.has(item.sessionId)
    || !skippedWorkingSetEntries.has(item.sessionId) || !!window.isDeletedProjectRestoreTarget?.(item);
  const deadline = firstAt + RESTORE_BACKGROUND_TRANSITIONAL_STATE_MS;
  for (; attempts < 3 || polling;) {
    if (polling) {
      await pause(1000, deadline);
      if (abandoned()) { cancelled = true; break; }
      if (Date.now() >= deadline) break;
    } else if (attempts) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (pollStarted && abandoned()) { cancelled = true; break; }
      if (pollStarted && Date.now() >= deadline) break;
    }
    attempts++;

    let timer;
    try {
      result = await Promise.race([(async () => {
        const outcome = await window.api.restoreBackgroundJob(item.sessionId, attachOnly || attempts > 1 ? { attachOnly: true } : interactive ? { interactive: true } : undefined);
        if (outcome?.action === 'respawned-not-attached') respawned = true;
        if (outcome?.recovery === 'respawn') recovery = 'respawn';
        else if (!recovery && ['attach', 'respawned-not-attached'].includes(outcome?.action)) recovery = 'attach';
        if (outcome?.action === 'attach' && outcome.sessionId === item.sessionId && typeof outcome.jobId === 'string' && outcome.jobId) {
          let descriptor;
          try { descriptor = await window.api.getSessionLiveElsewhere(outcome.sessionId); } catch {}
          if (descriptor?.kind === 'bg' && descriptor.jobId === outcome.jobId) return { ...outcome, live: descriptor };
          return { ...outcome, action: 'refuse', reason: 'The background descriptor is no longer available — not attached' };
        }
        return outcome;
      })(), new Promise(resolve => { timer = setTimeout(() => resolve({ action: 'refuse', reason: 'Background restore timed out — check the Agents view before retrying' }), RESTORE_BACKGROUND_VERB_RECONCILE_DESCRIPTOR_CHECK_TIMEOUT_MS); })]);
    } catch (err) { result = { action: 'refuse', reason: err.message || String(err) }; }
    finally { clearTimeout(timer); }
    if (pollStarted && abandoned()) { cancelled = true; break; }
    live = result?.live;
    const transient = result?.action === 'respawned-not-attached'
      || result?.action === 'refuse' && (/worker liveness unknown|background descriptor is no longer available|live worker has no attachable background descriptor/i.test(result.reason || '')
        || recovery && /worker is not live/i.test(result.reason || '')
        || ['missing', 'unreadable', 'unparsable', 'no-state', 'transitional-state', 'unknown-state'].includes(result.stateFile));
    if (attempts === 1 && result?.stateFile) unusableFirst = true;
    if (result?.stateFile === 'transitional-state') pollStarted = true;
    polling = result?.stateFile === 'transitional-state' && Date.now() < deadline;
    if (!transient || pollStarted && Date.now() >= deadline) break;
  }
  if (polls.get(item.sessionId) === token) polls.delete(item.sessionId);
  if (unusableFirst && !respawned && result?.action === 'refuse' && !result.recovery && typeof result.jobId === 'string' && result.jobId
    && /worker is not live/i.test(result.reason || '')) result = { ...result, recovery: 'respawn' };
  const id = sessionActionNoticeId('Restore', session);
  const nextStep = 'Check the Agents view. Open a conversation from the sidebar to retry attaching or resume an ended session.';
  const jobLine = (reason, log) => `${sessionActionDescription(session, { log })}, job ${result?.jobId || item.attachJobId || 'unknown'}: ${reason}`;
  const report = (reason, actionLabel, onAction, kind = 'error') => {
    const member = { id, kind, actionLabel, onAction, session, label: sessionActionLabel(session), logText: jobLine(reason, true), text: jobLine(reason, false) };
    showAppNotice({ id: 'Restore:background',
      members: [member], mergeMembers: true, persistent: true,
      memberOptions: members => {
        const errors = members.filter(value => value.kind === 'error');
        const actionable = errors.length ? errors : members.filter(value => value.onAction);
        return { kind: errors.length ? 'error' : 'info', persistent: errors.length > 0,
          actionLabel: actionable.length === 1 ? actionable[0].actionLabel : undefined,
          onAction: actionable.length === 1 ? actionable[0].onAction : undefined };
      },
      message: current => {
        const gone = current.every(value => value.kind !== 'error');
        const title = current.length === 1
          ? gone ? `The background worker of ${current[0].label} is gone.` : `Could not reattach ${current[0].label}.`
          : gone ? `The background workers of ${current.length} sessions are gone.` : `Could not reattach ${current.length} background sessions.`;
        return `${title}\n${nextStep}`;
      },
      details: current => current.map(value => value.text).join('\n'),
      logText: current => `Background session restore: ${current.map(value => value.logText).join('; ')}. ${nextStep}`,
      dismissOnAction: false });
  };
  const reportEnded = reason => {
    showAppNotice({ id: 'Restore:ended', kind: 'info', mergeMembers: true,
      members: [{ id: sessionActionNoticeId('Restore-ended', session), session, logText: jobLine(reason, true), text: jobLine(reason, false),
        ...(result.resume ? { actionLabel: 'Resume in background',
          onAction: () => window.offerBackgroundResume(result, session, result.jobId, () => retry(true), undefined,
            () => clearAppNotice(sessionActionNoticeId('Restore-ended', session))) } : {}) }],
      memberOptions: members => {
        const actionable = members.length === 1 ? members.filter(value => value.onAction) : [];
        return { persistent: actionable.length === 1, actionLabel: actionable.length === 1 ? actionable[0].actionLabel : undefined,
          onAction: actionable.length === 1 ? actionable[0].onAction : undefined };
      },
      message: current => current.length === 1
        ? '1 ended background job was removed from your open sessions.\nIts conversation stays in the sidebar.'
        : `${current.length} ended background jobs were removed from your open sessions.\nTheir conversations stay in the sidebar.`
          + (current.some(value => value.onAction) ? ' Resume them from the Agents view.' : ''),
      details: current => current.map(value => value.text).join('\n'),
      logText: current => `Ended background jobs removed from the open sessions: ${current.map(value => value.logText).join('; ')}.`,
      dismissOnAction: false });
  };
  const release = () => {
    skippedWorkingSetEntries.delete(item.sessionId);
    clearDormantRow(item.sessionId);
    restoreInFlight.delete(item.sessionId);
  };
  const logFailure = outcome => {
    const logId = value => String(value || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
    console.warn(`[restore-bg] session=${logId(item.sessionId)} job=${logId(result?.jobId || item.attachJobId)} outcome=${outcome} attempts=${attempts}${result?.stateFile ? ` stateFile=${logId(result.stateFile)} elapsedMs=${Math.max(0, Date.now() - firstAt)}` : ''}`);

  };
  if (cancelled) {
    logFailure('cancelled');
    return null;
  }
  const refusalKind = result?.action === 'refuse' && result.workerGone === true && !respawned ? 'info' : 'error';
  const recover = async respawn => {
    if (respawn) {
      try {
        const verb = await window.respawnBackgroundJob(result.jobId);
        if (verb?.code === 'background-resume-available') {
          let background = null;
          await window.offerBackgroundResume(verb, session, result.jobId, undefined,
            interactive ? sessionId => { background = { alternativeSessionId: sessionId }; } : undefined);
          return background;
        }
        if (!verb?.ok) { report(verb?.error || 'Respawn returned no result', 'Respawn', () => retry(true)); return null; }
      } catch (err) { report(err.message || String(err), 'Respawn', () => retry(true)); return null; }
    }
    if (respawn && !skippedWorkingSetEntries.has(item.sessionId)) {
      skippedWorkingSetEntries.set(item.sessionId, { item, index: restoreSavedIndex.get(item.sessionId) });
      await persistWorkingSet();
    }
    return prepareBackgroundRestore(session, item, { attachOnly: true, afterRespawn: respawn === true });
  };
  const retry = async respawn => {
    const background = await recover(respawn);
    if (background?.alternativeSessionId) await openSession(rowHeadSession(session, background.alternativeSessionId), undefined,
      { continuationResolved: true, chosenPart: session.sessionId });
    else if (background) await openSession(session, undefined, { automatic: true, fromRestore: true, allowBgAttach: true, continuationResolved: true, ...background });
  };
  if (result?.action === 'retire') {
    release();
    clearAppNotice(id);
    if (result.reason) reportEnded(result.reason);
    const successor = result.resumedAs || window.backgroundRowEntry?.({ bgJobId: result.jobId })?.resumedAs;
    if (successor) window.attachResumedJob?.(successor, { automatic: true, fromRestore: true, activate: !!item.active, activeFrom: startedFrom });
    schedulePersistWorkingSet();
    return interactive ? { retired: true } : null;
  }
  if (!interactive && !onRefused && !attachOnly && !respawned && !unusableFirst && result?.action === 'refuse' && result.ended === true) {
    release();
    clearAppNotice(id);
    reportEnded(result.reason);
    schedulePersistWorkingSet();
    return null;
  }
  if (result?.action === 'attach' && result.sessionId === item.sessionId && typeof result.jobId === 'string' && result.jobId
    && live?.kind === 'bg' && live.jobId === result.jobId) {
    return { live, backgroundRestoreJobId: result.jobId,
      onOpenError: error => { clearAppNotice(id); report(error); logFailure('attach-failed'); } };
  }
  logFailure(result?.action === 'respawned-not-attached' ? 'respawned-not-attached' : 'refuse');
  if (result?.code === 'background-resume-available') {
    if (interactive) {
      let background = null;
      await window.offerBackgroundResume(result, session, result.jobId,
        async () => { background = await recover(true); },
        sessionId => { background = { alternativeSessionId: sessionId }; });
      return background;
    }
    report(result.reason, result.resume ? 'Resume in background' : undefined,
      result.resume ? () => window.offerBackgroundResume(result, session, result.jobId, () => retry(true), undefined,
        () => clearAppNotice(id)) : undefined, refusalKind);
    return null;
  }
  if (onRefused && result?.action === 'refuse' && result.missing !== true) {
    const respawnable = result.recovery === 'respawn' || recovery === 'respawn';
    onRefused({ jobId: result.jobId || item.attachJobId, reason: result.reason, recovery: respawnable ? 'respawn' : undefined,
      recover: () => respawnable ? recover(true) : prepareBackgroundRestore(session, item, { interactive }) });
    return null;
  }
  if (result?.action === 'respawned-not-attached') report('Respawned, not attached: no live background descriptor within 15 seconds', 'Attach', () => retry(false));
  else if (result?.missing === true) {
    release();
    reportEnded('The background job no longer exists. Open the conversation from the sidebar to resume it');
    schedulePersistWorkingSet();
  }
  else if (result?.recovery === 'respawn') report(result.reason, 'Respawn', () => retry(true), refusalKind);
  else if (recovery && result?.action === 'refuse' && /worker liveness unknown|background descriptor|worker is not live/i.test(result.reason || '')) {
    report(`${respawned ? 'Respawned, not attached: ' : ''}${result.reason}`, recovery === 'respawn' ? 'Respawn' : 'Attach', () => retry(recovery === 'respawn'), refusalKind);
  }
  else report(result?.reason || 'The background restore backend is unavailable or returned no result', undefined, undefined, refusalKind);
  return null;
}

// see .ai/contexts/session-cache.md ("Restore on click")
async function reopenActiveSessionAfterReload() {
  if (!activeSessionId || openSessions.has(activeSessionId)) return;
  const g = await window.api.getSetting('global');
  if (g?.openWorkingSet?.some(item => item.sessionId === activeSessionId && item.bg === true)) return;
  let session = indexedSessionById(activeSessionId);
  if (!session) {
    const item = g?.openWorkingSet?.find(entry => entry.sessionId === activeSessionId);
    if (!item || isProjectHidden(g?.hiddenProjects, null, item.projectPath, g?.hiddenProjectScopes)) return;
    let live;
    try { live = await window.api.getActiveSessions(); } catch { return; }
    if (live.some(entry => entry.sessionId === item.sessionId)) {
      session = { sessionId: item.sessionId, projectPath: item.projectPath, summary: 'New session' };
      const folder = encodeProjectPath(item.projectPath);
      pendingSessions.set(item.sessionId, { session, projectPath: item.projectPath, folder });
      sessionMap.set(item.sessionId, session);
      await openSession(session, undefined, { automatic: true, reattachOnly: true, continuationResolved: true });
      return;
    }
    if (item.fresh) return;
    try {
      if (!(await window.api.getIndexingState()).finished) return;
      await loadProjects();
    } catch { return; }
    session = indexedSessionById(item.sessionId);
    if (!session) {
      const plan = createRestorePlanner({ savedSet: [item] }).tick({ sessionMap, openSessions, indexingDone: true });
      if (plan.unavailable.length) showNotRestoredNotice(plan.unavailable);
      return;
    }
  }
  const saved = g?.openWorkingSet?.find(item => item.sessionId === activeSessionId);
  const row = indexedRowOf(activeSessionId) || session;
  const partIds = [row.sessionId, row.headSessionId, ...(row.mergedMemberIds || [])];
  const backgroundPart = !saved?.chosenPart && (refusedBackgroundPart(row) && row.headSessionId !== activeSessionId
    || g?.openWorkingSet?.some(item => item.bg === true && partIds.includes(item.sessionId)));
  if (backgroundPart || ((g && g.restoreOnStartup) || SETTING_DEFAULTS.restoreOnStartup) === 'lazy') {
    const live = await window.api.getActiveSessions().catch(() => []);
    if (!live.some(e => e.sessionId === session.sessionId)) return;
    await openSession(session, undefined, { automatic: true, reattachOnly: true, continuationResolved: true });
    return;
  }
  let skipped;
  const opened = await openSession(session, undefined, {
    automatic: true, ...(saved?.chosenPart ? { chosenPart: saved.chosenPart } : {}),
    onBlocked: part => { skipped = { session: indexedSessionById(part.sessionId) || { sessionId: part.sessionId, projectPath: part.live?.cwd }, live: part.live }; },
    onHold: reason => { skipped = { session, continuation: true, ...reason, retryAfterIndexing: skippedWorkingSetEntries.get(session.sessionId)?.retryContinuation }; },
  });
  if (opened === false && skipped) showLiveElsewhereNotice([skipped]);
}

async function restoreWorkingSet() {
  const g = await window.api.getSetting('global');
  restoreMode = (g && g.restoreOnStartup) || SETTING_DEFAULTS.restoreOnStartup;
  const savedSet = (g && g.openWorkingSet) || [];
  restoreSavedIndex = new Map(savedSet.map((item, index) => [item.sessionId, index]));
  savedWorkingSetRead = true;

  document.getElementById('restore-cold-toast')?.remove();

  if (restoreMode === 'off') {
    restorePlanner = null;
    return;
  }

  // one planner per startup — see .ai/contexts/session-cache.md ("Working-set restore")
  if (!restorePlanner) {
    restorePlanner = createRestorePlanner({ savedSet, askOnce: restoreMode === 'ask' });
  }

  let finished = false;
  try {
    finished = Boolean((await window.api.getIndexingState()).finished);
  } catch { /* the event still arrives */ }
  if (finished) await markRestoreIndexingDone();
  else await tickRestorePlanner();
}

async function tickRestorePlanner() {
  if (tickRestorePlanner.running) {
    tickRestorePlanner.queued = true;
    return;
  }
  tickRestorePlanner.running = true;
  try {
    if (!restorePlanner) return;

    const plan = restorePlanner.tick({
      sessionMap,
      openSessions,
      indexingDone: restoreIndexingDone,
      sessionOpenedOutsideRestore: restoreMode !== 'lazy' && sessionOpenedOutsideRestore,
    });

    if (plan.action === 'wait') {
      if (restoreMode === 'ask') showColdCacheNotice(plan.remaining);
      return;
    }

    document.getElementById('restore-cold-toast')?.remove();
    if (plan.unavailable.length) showNotRestoredNotice(plan.unavailable);

    if (plan.action === 'nothing') return;

    const candidates = plan.candidates.filter(item => !window.isDeletedProjectRestoreTarget?.(item));

    if (restoreMode === 'lazy') {
      for (const item of candidates) restoreInFlight.set(item.sessionId, item);
      try {
        const live = new Set((await window.api.getActiveSessions().catch(() => [])).map(e => e.sessionId));
        for (const [position, item] of candidates.entries()) {
          if (!restoreInFlight.has(item.sessionId)) continue;
          const indexed = indexedSessionById(item.sessionId);
          if (item.fresh && !indexed) continue;
          const reattached = live.has(item.sessionId) && indexed
            && await openSession(indexed, undefined, { automatic: true, fromRestore: true, reattachOnly: true, continuationResolved: true, activate: false }) !== false
            && openSessions.has(item.sessionId) && !openSessions.get(item.sessionId).closed;
          const open = !openingSessions.has(item.sessionId) && openSessions.get(item.sessionId);
          const row = indexedRowOf(item.sessionId);
          const rowOpen = row && rowSessionIds(row).some(id => !openingSessions.has(id) && openSessions.has(id) && !openSessions.get(id).closed);
          if (!reattached && rowOpen) {
            clearDormantRow(item.sessionId);
            restoreInFlight.delete(item.sessionId);
          } else if (!reattached && (!open || open.closed)) {
            const index = restoreSavedIndex.has(item.sessionId) ? restoreSavedIndex.get(item.sessionId) : position;
            dormantWorkingSet.set(item.sessionId, { item, index });
            restoreInFlight.delete(item.sessionId);
          }
        }
      } finally {
        for (const item of candidates) restoreInFlight.delete(item.sessionId);
      }
      refreshSidebar();
      revealDormantSessions();
      return;
    }

    if (restoreMode === 'auto') {
      restoringWorkingSet = true;
      try {
        await runRestore(candidates);
      } finally {
        restoringWorkingSet = false;
      }
      persistWorkingSet();
      return;
    }

    // restoreMode === 'ask': non-modal toast; askOnce means it never re-asks mid-index
    const toast = document.createElement('div');
    toast.id = 'restore-toast';
    toast.className = 'restore-toast';
    toast.innerHTML = `<span class="restore-toast-msg">Restore ${candidates.length} session${candidates.length !== 1 ? 's' : ''} from last time?</span>` +
      `<button class="restore-toast-btn restore-toast-restore">Restore</button>` +
      `<button class="restore-toast-btn restore-toast-dismiss">Dismiss</button>`;
    document.body.appendChild(toast);
    window.trackUiNotice?.(toast, 'restore');
    restoreAwaitingConsent = candidates;

    toast.querySelector('.restore-toast-restore').addEventListener('click', async () => {
      toast.remove();
      restoreAwaitingConsent = [];
      restoringWorkingSet = true;
      try {
        await runRestore(candidates);
      } finally {
        restoringWorkingSet = false;
      }
      persistWorkingSet();
    });
    toast.querySelector('.restore-toast-dismiss').addEventListener('click', () => {
      toast.remove();
      restoreAwaitingConsent = [];
    });
  } finally {
    tickRestorePlanner.running = false;
    if (tickRestorePlanner.queued) {
      tickRestorePlanner.queued = false;
      await tickRestorePlanner();
    }
  }
}


function showColdCacheNotice(count) {
  document.getElementById('restore-cold-toast')?.remove();
  const toast = document.createElement('div');
  toast.id = 'restore-cold-toast';
  toast.className = 'restore-toast';
  toast.innerHTML = `<span class="restore-toast-msg">Finishing indexing before restoring ${count} session${count !== 1 ? 's' : ''} from last time…</span>` +
    `<button class="restore-toast-btn restore-toast-dismiss">Dismiss</button>`;
  document.body.appendChild(toast);
  toast.querySelector('.restore-toast-dismiss').addEventListener('click', () => {
    toast.remove();
    restorePlanner?.dismiss();
  });
  window.trackUiNotice?.(toast, 'restore');
}

function showRestoreNotice(id, text, session, logOptions = {}) {
  document.getElementById(id)?.remove();
  const toast = document.createElement('div');
  toast.id = id;
  toast.className = 'restore-toast';
  const msg = document.createElement('span');
  msg.className = 'restore-toast-msg';
  msg.textContent = text;
  const dismiss = document.createElement('button');
  dismiss.className = 'restore-toast-btn restore-toast-dismiss';
  dismiss.textContent = 'Dismiss';
  dismiss.addEventListener('click', () => toast.remove());
  toast.append(msg, dismiss);
  document.body.appendChild(toast);
  setTimeout(() => { toast.dataset.uiNoticeDismissReason = 'expired'; toast.remove(); }, LIVE_ELSEWHERE_NOTICE_MS);
  window.trackUiNotice?.(toast, 'restore', { sessions: [session], ...logOptions });
}

function showNotRestoredNotice(unavailable) {
  const members = unavailable.map(item => {
    const session = { ...item, ...sessionMap.get(item.sessionId) };
    return { id: sessionActionNoticeId('Restore', session), text: sessionActionDescription(session), logText: sessionActionDescription(session, { log: true }), session };
  });
  if (!members.length) return;
  showAppNotice({
    id: 'Restore:unavailable', kind: 'error', members, mergeMembers: true,
    message: current => `Restore failed for ${current.map(member => member.text).join('; ')}: The transcript is not in the index. Check the transcript in the project folder (restore it from backup if missing), then use Reindex all sessions and open the session from the sidebar to retry.`,
    logText: current => `Restore failed for ${current.map(member => member.logText).join('; ')}: The transcript is not in the index. Check the transcript in the project folder (restore it from backup if missing), then use Reindex all sessions and open the session from the sidebar to retry.`,
  });
}

function showLiveElsewhereNotice(skipped) {
  for (const pending of [true, false]) {
    const items = skipped.filter(item => !!((item.waitingForIndex || item.lookupFailed) && item.retryAfterIndexing) === pending);
    if (!items.length) continue;
    const members = items.map(item => {
      const session = { ...item.session, projectPath: item.live?.cwd || item.session?.projectPath };
      const waiting = !!item.waitingForIndex;
      const reason = item.reason || (item.lookupFailed ? "Switchboard could not check the conversation's continuations"
        : waiting ? 'Waiting for indexing'
        : item.continuation ? 'A continuation choice is needed'
          : 'The session is live outside this window in pid ' + (item.live?.pid || '?'));
      const recovery = item.recovery || ((waiting || item.lookupFailed) && item.retryAfterIndexing ? 'Restore will retry when indexing finishes. Open it from the sidebar to check.'
        : item.lookupFailed ? 'Open it from the sidebar to retry checking and restoring.'
        : item.continuation || waiting ? 'Open it from the sidebar to choose and retry restoring.'
          : 'Return to its own terminal at the location above to continue working or end it there, then open it from the sidebar to retry restoring.');
      return { id: sessionActionNoticeId('Restore', session), text: `${sessionActionDescription(session)}: ${reason}. ${recovery}`, logText: `${sessionActionDescription(session, { log: true })}: ${reason}. ${recovery}`, session };
    });
    const id = pending ? 'Restore:pending' : 'Restore:batch';
    for (const member of members) clearAppNotice(member.id, { membersOnly: true, exceptGroup: id });
    showAppNotice({
      id, kind: pending ? 'info' : 'error', members, mergeMembers: true,
      message: current => `${pending ? 'Restore pending' : 'Restore failed'} for ${current.map(member => member.text).join('; ')}`,
      logText: current => `${pending ? 'Restore pending' : 'Restore failed'} for ${current.map(member => member.logText).join('; ')}`,
    });
  }
}

async function markRestoreIndexingDone() {
  restoreIndexingDone = true;
  const held = () => [...skippedWorkingSetEntries.values()].filter(entry => entry.retryContinuation);
  const reportRetryFailure = (entries, reason) => {
    if (!entries.length) return;
    showLiveElsewhereNotice(entries.map(entry => ({
      session: { ...entry.item, ...sessionMap.get(entry.item.sessionId) }, continuation: true, reason,
      recovery: 'Open it from the sidebar to retry restoring.',
    })));
    clearAppNotice('Restore:pending');
  };
  if ((!restorePlanner || restorePlanner.isSettled()) && !held().length) {
    clearAppNotice('Restore:pending');
    return;
  }
  let reloaded = false;
  let reloadOutcome;
  for (let attempt = 0; attempt < 2 && !reloaded; attempt++) {
    try {
      reloadOutcome = await loadProjects();
      reloaded = true;
    } catch (e) {
      if (!loadProjects.state?.reportedErrors?.has(e)) console.warn('[switchboard] reload after indexing failed', e);
    }
  }
  if (!reloaded) {
    reportRetryFailure(held(), 'Could not reload sessions after indexing');
    return;
  }
  if (reloadOutcome?.accepted) await maybeRetryRestoreWorkingSet(reloadOutcome);
  else await tickRestorePlanner();
  const retry = held();
  if (!retry.length) {
    clearAppNotice('Restore:pending');
    return;
  }
  if (continuationRetryCancelled) {
    reportRetryFailure(retry, 'Automatic restore retry was cancelled after another session was opened');
    return;
  }
  for (const entry of retry) {
    entry.retryContinuation = false;
    window._startupResumeResolutions?.delete(entry.item.sessionId);
  }
  restoringWorkingSet = true;
  try {
    await runRestore(retry.map(entry => entry.item), { retryAfterIndexing: false });
    clearAppNotice('Restore:pending');
  } catch (error) {
    reportRetryFailure(retry.filter(entry => skippedWorkingSetEntries.has(entry.item.sessionId) && !openSessions.has(entry.item.sessionId)), `Could not retry restoring: ${error?.message || error || 'The backend is unavailable'}`);
    throw error;
  } finally { restoringWorkingSet = false; }
  await persistWorkingSet();
}

async function maybeRetryRestoreWorkingSet(outcome) {
  if (outcome?.accepted && typeof followProjectsSettlement === 'function') outcome = await followProjectsSettlement(outcome);
  if (!outcome?.accepted) return tickRestorePlanner();
  const current = maybeRetryRestoreWorkingSet.current;
  if (current?.generation === outcome.generation) return current.promise;
  const request = { generation: outcome.generation };
  maybeRetryRestoreWorkingSet.current = request;
  request.promise = Promise.resolve().then(() => tickRestorePlanner());
  return request.promise;
}

async function restoreSessionsAfterIndexing() {
  await markRestoreIndexingDone();
  if (activeSessionId && !indexedSessionById(activeSessionId)) await reopenActiveSessionAfterReload();
}

// Expose for tests
window._persistWorkingSet = () => persistWorkingSet();
window._restoreWorkingSet = () => restoreWorkingSet();
window._runRestore = (list) => runRestore(list);
window._maybeRetryRestoreWorkingSet = () => maybeRetryRestoreWorkingSet();

let searchMatchIds = null; // null = no search active; Set<string> = matched session IDs
let searchMatchProjectPaths = null; // Set<string> of project paths matched by name
let searchSnippets = null;
let searchReveal = null;

// --- Activity tracking ---
//
// Busy / response-ready / attention state lives in public/session-activity.js.
//
// sessionId → Date of last terminal output.
//
// Upstream removed this map (and trackActivity below) when it made
// session.modified the real last-message timestamp, which the sidebar and grid
// now sort and label from. We keep it because terminal-manager.js still calls
// trackActivity() on every data chunk — dropping the declaration alone turns
// that call into a ReferenceError on the terminal hot path. It is currently
// write-only; see the sync deliverable for the follow-up cleanup decision.
const lastActivityTime = new Map();

// Noise patterns — these don't count as activity
const activityNoiseRe = /file-history-snapshot|^\s*$/;

// Terminal output activity — updates lastActivityTime only, busy state driven by backend
function trackActivity(sessionId, data) {
  if (activityNoiseRe.test(data)) return;
  lastActivityTime.set(sessionId, new Date());
}

function clearNotifications(sessionId, watermark) {
  clearUnread(sessionId, 'clearNotifications', watermark);
  setAttention(sessionId, false, 'clearNotifications');
}
// Terminal themes, utils (cleanDisplayName, formatDate, escapeHtml, shellEscape)
// are defined in terminal-themes.js and utils.js (loaded before app.js).

// Terminal key bindings, write buffering, isAtBottom, safeFit, fitAndScroll → terminal-manager.js

// --- IPC listeners from main process ---

// Buffering + sync-block handling + activity tracking live in
// terminal-manager.js (handleTerminalData) so the flush interplay is
// covered by jsdom tests — app.js itself cannot be loaded in jsdom.
window.api.onTerminalData((sessionId, data) => handleTerminalData(sessionId, data));
initLocalTranscriptAdapter();

window.api.onSessionDetected((tempId, realId) => {
  if (window.ATRACE) window.atrace('recv.session-detected', realId, { tempId });
  rekeySessionTab(tempId, realId, 'detected', null, () => rekeyActivityState(tempId, realId));
});

function rekeySessionTab(oldId, newId, kind, background, rekeyActivity, { spawnAttach = true } = {}) {
  const entry = openSessions.get(oldId);
  if (!entry) return;

  entry.session.sessionId = newId;
  if (typeof rekeySessionEnvironment === 'function') rekeySessionEnvironment(oldId, newId);
  if (activeSessionId === oldId) setActiveSession(newId);

  if (kind === 'background') {
    const rekeyedEntries = [...openSessions].filter(([id]) => id === oldId || id !== newId).map(([id, value]) => [id === oldId ? newId : id, value]);
    openSessions.clear();
    for (const [id, value] of rekeyedEntries) openSessions.set(id, value);
  } else {
    openSessions.delete(oldId);
    openSessions.set(newId, entry);
  }

  if (typeof syncToolBar === 'function') syncToolBar();

  rekeyActivity();

  const pendingEntry = pendingSessions.get(oldId);
  pendingSessions.delete(oldId);
  if (pendingEntry) {
    pendingEntry.sessionId = newId;
    pendingSessions.set(newId, pendingEntry);
  } else if (kind === 'clear' && entry.session.projectPath) {
    // see .ai/contexts/cli-session-state.md ("Owner of a /clear transcript")
    const projectPath = entry.session.projectPath;
    const now = new Date().toISOString();
    entry.session = { sessionId: newId, summary: 'New session', firstPrompt: '', projectPath, name: null, starred: 0, archived: 0, messageCount: 0, modified: now, created: now };
    pendingSessions.set(newId, { session: entry.session, projectPath, folder: encodeProjectPath(projectPath), cleared: true });
  }
  sessionMap.delete(oldId);
  sessionMap.set(newId, entry.session);
  if (kind === 'background' && background?.jobId) {
    entry.session.bgJobId = background.jobId;
    entry.session.bgSessionId = newId;
    if (spawnAttach) entry.backgroundAttach = attachBackgroundContinuation(entry, background);
  }

  if (activeSessionId === newId) {
    terminalHeaderId.textContent = newId;
    if (kind === 'detected') terminalHeaderName.textContent = 'New session';
  }

  loadProjects().then(async outcome => {
    if (typeof followProjectsSettlement === 'function') await followProjectsSettlement(outcome);
    if (activeSessionId !== newId) return;
    const item = sessionItemEl(newId);
    if (item) {
      document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
      const summary = item.querySelector('.session-summary');
      if (summary) terminalHeaderName.textContent = summary.textContent;
    }
  }).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
  schedulePersistWorkingSet();
  pollActiveSessions();
}

window.api.onSessionForked((oldId, newId, kind, background) => {
  if (window.ATRACE) window.atrace('recv.session-forked', newId, { oldId, known: openSessions.has(oldId) });
  const exit = kind === 'background' ? exitHandoffs.get(oldId) : null;
  if (exit?.external) return;
  rekeySessionTab(oldId, newId, kind, background, () => {
    if (kind === 'background') rekeyActivityState(oldId, newId, true);
    else if (kind === 'continuation') rekeyActivityState(oldId, newId, false, true);
    else rekeyActivityState(oldId, newId);
  }, { spawnAttach: !exit });
  if (exit && background?.jobId) markExitBackground(exit, newId, background);
});

function applyProcessExit(sessionId, exitCode, signal, stopped) {
  if (window.ATRACE) window.atrace('recv.process-exited', sessionId, { exitCode, signal, stopped });
  const entry = openSessions.get(sessionId);
  const session = sessionMap.get(sessionId);
  // see .ai/contexts/panel-terminal.md
  if (typeof isPanelTerminalSession === 'function' && isPanelTerminalSession(sessionId)) {
    notePanelTerminalExit(sessionId, exitCode, signal, stopped);
    pollActiveSessions();
    return;
  }
  if (entry?.jobVerbPending) {
    entry.jobVerbPending.exit = { exitCode, signal,
      stopped: stopped || entry.jobVerbPending.previousEnding === 'stop',
      detached: !!(stopped && !entry.jobVerbPending.previousEnding) };
  }
  stopped ||= !!(entry?.attach && !entry.session?.remoteAlias && entry.jobEnding === 'stop');
  noteSessionExit(sessionId, exitCode, signal, stopped, !!(stopped && ((entry?.attach && !entry.jobEnding) || (entry?.session?.remoteAlias && entry.detachRequested))));
  if (typeof setSessionMcpState === 'function' && typeof filePanelState !== 'undefined' && filePanelState.get(sessionId)) setSessionMcpState(sessionId, 'off');
  if (typeof cliLiveness !== 'undefined') cliLiveness.exited(sessionId);
  // see .ai/contexts/session-state.md ("A session main drops")
  activePtyIds.delete(sessionId);
  if (!sessionItemEl(sessionId)?.dataset.remoteAlias) dropLocalPtySession(sessionId, 'process-exited');
  updateRunningIndicators();
  const exit = lastSessionExit(sessionId);
  if (entry) {
    entry.closed = true;
    entry.completeDetach?.();
    delete entry.completeDetach;
    for (const resolve of entry.closedWaiters?.splice(0) || []) resolve();
    if (entry.attach) skippedWorkingSetEntries.delete(sessionId);
    // Write a visible exit banner so the user can see when the process ended
    // and read any error output it printed (claude / devbox / shell stderr).
    // Without this, a fast-failing pre-launch command would tear down the
    // terminal before the user could read the error.
    writeSessionExitBanner(entry, exit);
  }

  // Plain terminal sessions are ephemeral — destroy immediately and remove from
  // the sidebar. Claude sessions stay mounted (see below) so the user can read
  // the exit reason.
  if (session?.type === 'terminal') {
    if (entry) destroySession(sessionId);
    if (gridViewActive) {
      gridViewerCount.textContent = gridCards.size + ' session' + (gridCards.size !== 1 ? 's' : '');
    } else if (activeSessionId === sessionId) {
      setActiveSession(null);
      terminalHeader.style.display = 'none';
      placeholder.style.display = '';
    }
    pendingSessions.delete(sessionId);
    for (const projList of [cachedProjects, cachedAllProjects]) {
      for (const proj of projList) {
        proj.sessions = proj.sessions.filter(s => s.sessionId !== sessionId);
      }
    }
    sessionMap.delete(sessionId);
    refreshSidebar();
    pollActiveSessions();
    return;
  }

  // Claude sessions: keep the terminal mounted with the exit banner visible so
  // the user can read what happened. Cleanup is deferred — openSession destroys
  // the closed entry when the user re-clicks the session (existing behavior).
  // If the session was pending (no .jsonl was written), leave the sidebar
  // entry in place too so the user has somewhere to relaunch from; it'll be
  // tidied up by the regular pending-reconciliation pass once it's clear no
  // real session file is coming.

  if (gridViewActive) {
    gridViewerCount.textContent = gridCards.size + ' session' + (gridCards.size !== 1 ? 's' : '');
  }

  // Claude session exited → update persisted working set (entry.closed=true → excluded from set)
  schedulePersistWorkingSet();
  pollActiveSessions();
}

// see .ai/contexts/session-state.md ("A session main drops")
function handleProcessExited(sessionId, exitCode, signal, stopped, generation) {
  const recorded = ptyGenerations.get(sessionId);
  if (typeof generation === 'number' && typeof recorded === 'number' && generation < recorded) return;
  const pending = pendingOpens.get(sessionId);
  if (pending) {
    pending.push({ args: [sessionId, exitCode, signal, stopped], generation });
    return;
  }
  applyProcessExit(sessionId, exitCode, signal, stopped);
}

function beginPtyOpen(sessionId) {
  pendingOpens.set(sessionId, []);
  if (typeof forgetObservedTurnEnd === 'function') forgetObservedTurnEnd(sessionId, { busy: true });
}

function settlePtyOpen(sessionId, result) {
  const buffered = pendingOpens.get(sessionId) || [];
  pendingOpens.delete(sessionId);
  const generation = result && result.generation;
  if (typeof generation === 'number') ptyGenerations.set(sessionId, generation);
  for (const exit of buffered) {
    if (typeof generation === 'number' && typeof exit.generation === 'number' && exit.generation < generation) continue;
    applyProcessExit(...exit.args);
  }
}

window.api.onProcessExited((sessionId, exitCode, signal, stopped, generation) => {
  handleProcessExited(sessionId, exitCode, signal, stopped, generation);
});

window.api.onRemoteResizeAllowed((sessionId) => {
  allowRemoteResize(sessionId);
});

// --- Terminal notifications (iTerm2 OSC 9 — "needs attention") ---
// see .ai/contexts/cli-harnesses.md ("Busy and attention per harness")
function terminalNotificationState(message, kind) {
  if (kind === 'attention' || kind === 'idle') return kind;
  if (/attention|approval|permission|needs your|wants to enter/i.test(message)) return 'attention';
  if (/waiting for your input/i.test(message)) return 'idle';
  return null;
}

window.api.onTerminalNotification((sessionId, message, kind) => {
  if (window.ATRACE) window.atrace('recv.terminal-notification', sessionId, { message: String(message).slice(0, 120), kind: kind || null, active: sessionId === activeSessionId });
  const state = terminalNotificationState(message, kind);
  if (state === 'attention' && sessionId !== activeSessionId) {
    setAttention(sessionId, true, 'onTerminalNotification');
  } else if (state === 'idle') {
    // see .ai/contexts/cli-harnesses.md ("Busy and attention per harness")
    setActivity(sessionId, false, 'onTerminalNotification');
  }

  // Show in header if active
  if (sessionId === activeSessionId && terminalHeaderPtyTitle) {
    terminalHeaderPtyTitle.textContent = message;
    terminalHeaderPtyTitle.style.display = '';
  }
});

// --- CLI busy state (OSC 0 title spinner detection) ---
window.api.onCliBusyState((sessionId, busy) => {
  if (window.ATRACE) window.atrace('recv.cli-busy-state', sessionId, { busy });
  setActivity(sessionId, busy, 'onCliBusyState');
});

function showArchivedSessionInSidebar(session) {
  window.closeSettingsViewer();
  document.querySelector('.sidebar-tab[data-tab="sessions"]')?.click();
  showArchived = true;
  showStarredOnly = showRunningOnly = showTodayOnly = false;
  document.getElementById('archive-toggle')?.classList.add('active');
  for (const id of ['star-toggle', 'running-toggle', 'today-toggle']) document.getElementById(id)?.classList.remove('active');
  clearSearch();
  if (clearRenderRaf) { cancelAnimationFrame(clearRenderRaf); clearRenderRaf = null; }
  refreshSidebar({ resort: true, keepFocus: true });
  const row = sessionItemEl(session.sessionId, sidebarContent);
  if (!row) return;
  for (let el = row.parentElement; el && el !== sidebarContent; el = el.parentElement) {
    if (el.classList.contains('slug-group')) el.classList.remove('collapsed');
    if (el.classList.contains('sessions-older') && el.style.display === 'none') el.previousElementSibling?.click();
    if (el.matches('.project-sessions, .worktree-sessions')) el.previousElementSibling?.classList.remove('collapsed');
  }
  row.tabIndex = -1; row.focus(); row.scrollIntoView?.({ block: 'nearest' });
}
window.showArchivedSessionInSidebar = showArchivedSessionInSidebar;

// --- Single entry point for all sidebar renders ---
// resort=true: re-sort items by priority+time (use for user-initiated actions)
// resort=false (default): preserve existing DOM order, new items go to top
function refreshSidebar({ resort = false, skipUnchanged = false, hiddenSettings, keepFocus = false } = {}) {
  if (hiddenSettings) renderProjects.hiddenSettings = hiddenSettings;
  // When searching, always use all projects (search ignores archive filter)
  let projects = (searchMatchIds !== null)
    ? cachedAllProjects
    : (showArchived ? cachedAllProjects : cachedProjects);

  if (searchMatchIds !== null) {
    projects = projects.map(p => {
      const hasMatchingSessions = p.sessions.some(s => [...rowSessionIds(s), rowHeadId(s)].some(id => searchMatchIds.has(id)));
      const projectMatched = searchMatchProjectPaths && searchMatchProjectPaths.has(p.projectPath);
      if (!hasMatchingSessions && !projectMatched) return null;
      return {
        ...p,
        sessions: hasMatchingSessions ? narrowSessionsToSearch(p.sessions, searchMatchIds) : [],
        _projectMatchedOnly: projectMatched && !hasMatchingSessions,
      };
    }).filter(Boolean);
  }

  const skipped = !!(skipUnchanged && !resort && renderProjects.unchanged?.(projects));
  if (!skipped) renderProjects(projects, resort, { keepFocus });
  paintProjectDeletionBusy();
  const counters = refreshSidebar.counters ||= { renders: 0, skips: 0 };
  if (skipped) counters.skips++;
  else counters.renders++;
  if (window.ATRACE) window.atrace('sidebar.refresh', null, { skipped, ...counters });
  pruneRemoteActivityTimers();
  pruneLocalTranscriptTimers();
}

// --- Archive toggle ---
archiveToggle.innerHTML = ICONS.archive(18);
archiveToggle.addEventListener('click', () => {
  showArchived = !showArchived;
  archiveToggle.classList.toggle('active', showArchived);
  refreshSidebar({ resort: true });
});

// --- Star filter toggle ---
starToggle.addEventListener('click', () => {
  showStarredOnly = !showStarredOnly;
  if (showStarredOnly) { showRunningOnly = false; runningToggle.classList.remove('active'); }
  starToggle.classList.toggle('active', showStarredOnly);
  refreshSidebar({ resort: true });
});

// --- Running filter toggle ---
runningToggle.addEventListener('click', () => {
  showRunningOnly = !showRunningOnly;
  if (showRunningOnly) { showStarredOnly = false; starToggle.classList.remove('active'); }
  runningToggle.classList.toggle('active', showRunningOnly);
  refreshSidebar({ resort: true });
});

// --- Today filter toggle ---
todayToggle.addEventListener('click', () => {
  showTodayOnly = !showTodayOnly;
  todayToggle.classList.toggle('active', showTodayOnly);
  refreshSidebar({ resort: true });
});

// --- Re-sort button ---
resortBtn.addEventListener('click', () => {
  reloadProjects({ resort: true });
});

// --- Global settings gear button ---
globalSettingsBtn.innerHTML = ICONS.gear(18);
globalSettingsBtn.addEventListener('click', () => {
  openSettingsViewer('global');
});

// --- Add project button ---
addProjectBtn.addEventListener('click', () => {
  showAddProjectDialog();
});

// --- Search (debounced, per-tab FTS) ---
// Trigram tokenizer makes 1-2 char queries the most expensive (they match
// enormous row sets). Treat any query shorter than this as "no filter".
const MIN_SEARCH_CHARS = 3;

let searchDebounceTimer = null;
let searchGeneration = 0;
// Pending rAF handle for clearSearch / resetSearchFilter.
// Cancelled before scheduling a new frame so rapid boundary-crossings
// (e.g. typing 3→2→1 chars) queue only one full-tree rebuild.
let clearRenderRaf = null;
const searchClear = document.getElementById('search-clear');
const searchTitlesToggle = document.getElementById('search-titles-toggle');
let searchTitlesOnly = false;

// Load persisted preference
(async () => {
  const saved = await window.api.getSetting('searchTitlesOnly');
  if (saved) {
    searchTitlesOnly = true;
    searchTitlesToggle.classList.add('active');
  }
})();

searchTitlesToggle.addEventListener('click', async () => {
  searchGeneration++;
  searchTitlesOnly = !searchTitlesOnly;
  searchTitlesToggle.classList.toggle('active', searchTitlesOnly);
  try {
    await window.api.setSetting('searchTitlesOnly', searchTitlesOnly);
  } finally {
    // Re-run current search if there's a query
    const query = searchInput.value.trim();
    if (query) {
      searchInput.dispatchEvent(new Event('input'));
    }
  }
});

function clearSearch() {
  searchGeneration++;
  // Clear the input and badge immediately so the user sees feedback at once.
  searchInput.value = '';
  searchBar.classList.remove('has-query');
  if (searchDebounceTimer) { clearTimeout(searchDebounceTimer); searchDebounceTimer = null; }
  if (activeTab === 'sessions') {
    endSessionSearch();
    // Defer the heavy full-tree rebuild to the next animation frame so the
    // input-cleared state paints first, eliminating the input-to-feedback stall
    // the user perceives as lag. The resort:true is required because sortedOrder
    // was overwritten during the search render to contain only matched projects.
    // Cancel any pending clear-render frame so rapid clears only trigger one rebuild.
    if (clearRenderRaf) cancelAnimationFrame(clearRenderRaf);
    clearRenderRaf = requestAnimationFrame(() => { clearRenderRaf = null; refreshSidebar({ resort: true }); });
  } else if (activeTab === 'memory') {
    renderMemories();
  }
}

// Reset search filter state without clearing the input text.
// Used when the query drops below MIN_SEARCH_CHARS while the user is still
// typing — we want no results filter applied, but we must not wipe the
// partially-typed text.
function resetSearchFilter() {
  searchGeneration++;
  if (activeTab === 'sessions') {
    endSessionSearch();
    // Defer the heavy full-tree rebuild to the next animation frame so the
    // partially-typed input keeps its current visual state while the sidebar
    // resets. resort:true is required — same reason as clearSearch.
    // Cancel any pending clear-render frame to avoid stacked rebuilds on rapid
    // boundary crossings (e.g. typing 3→2→1 chars before a frame fires).
    if (clearRenderRaf) cancelAnimationFrame(clearRenderRaf);
    clearRenderRaf = requestAnimationFrame(() => { clearRenderRaf = null; refreshSidebar({ resort: true }); });
  } else if (activeTab === 'memory') {
    renderMemories();
  }
}

searchClear.addEventListener('click', () => {
  clearSearch();
  searchInput.focus();
});

// see .ai/contexts/session-cache.md ("Search")
function endSessionSearch() {
  searchMatchIds = null;
  searchMatchProjectPaths = null;
  searchSnippets = null;
  paintSearchStatus(null);
  dropSearchReveal();
}

function dropSearchReveal(query) {
  if (!searchReveal || searchReveal.query === query) return;
  searchReveal = null;
  Promise.resolve(window.api.searchRevealHidden?.([])).then(() => loadProjects()).catch(error => console.warn('[switchboard] search reveal reset failed', error));
}

function hiddenSearchHits(results) {
  const visible = new Set();
  for (const project of cachedAllProjects) {
    for (const session of project.sessions) for (const id of [...rowSessionIds(session), rowHeadId(session)]) visible.add(id);
  }
  return results.map(result => result.id).filter(id => !visible.has(id));
}

function paintSearchStatus(status) {
  const el = document.getElementById('search-status');
  if (!el) return;
  el.replaceChildren();
  el.hidden = !status;
  if (!status) return;
  const text = document.createElement('span');
  text.textContent = status.hidden.length
    ? `${status.hidden.length} match${status.hidden.length === 1 ? '' : 'es'} in hidden sessions`
    : `No sessions match “${status.query}”`;
  el.appendChild(text);
  if (!status.hidden.length || status.revealed) return;
  const show = document.createElement('button');
  show.type = 'button';
  show.className = 'search-status-show';
  show.textContent = 'Show them';
  show.title = 'Show the hidden sessions that match, for this search only';
  show.addEventListener('click', () => revealHiddenSearchHits(status.query, status.hidden));
  el.appendChild(show);
}

async function revealHiddenSearchHits(query, ids) {
  searchReveal = { query, ids };
  try {
    await window.api.searchRevealHidden(ids);
    await loadProjects();
  } catch (error) {
    console.warn('[switchboard] search reveal failed', error);
  }
  if (searchReveal?.query === query) await runSearchQuery();
}

// Extracted so the rebuild-cache button and Enter handler can call it too.
async function runSearchQuery() {
  const query = searchInput.value.trim();
  if (!query) {
    clearSearch();
    return;
  }
  // 1-2 char queries are the most expensive for the trigram tokenizer (they
  // match enormous row sets). Treat them as "no filter" and show the full
  // unfiltered list — but do NOT call clearSearch(), which would wipe the
  // partially-typed text; instead use resetSearchFilter() to reset only the
  // filter state.
  if (query.length < MIN_SEARCH_CHARS) {
    resetSearchFilter();
    return;
  }
  const generation = ++searchGeneration;
  try {
    if (activeTab === 'sessions') {
      dropSearchReveal(query);
      const results = await window.api.search('session', query, searchTitlesOnly);
      if (generation !== searchGeneration) return;
      searchMatchIds = new Set(results.map(r => r.id));
      searchSnippets = new Map(results.filter(r => r.snippet).map(r => [r.id, r.snippet]));
      searchMatchProjectPaths = null;
      if (searchTitlesOnly) {
        const lowerQ = query.toLowerCase();
        for (const p of cachedAllProjects) {
          const shortName = shortProjectPath(p.projectPath);
          if (shortName.toLowerCase().includes(lowerQ)) {
            if (!searchMatchProjectPaths) searchMatchProjectPaths = new Set();
            searchMatchProjectPaths.add(p.projectPath);
          }
        }
      }
      refreshSidebar({ resort: true });
      const hidden = hiddenSearchHits(results);
      const nothing = results.length === 0 && !searchMatchProjectPaths;
      paintSearchStatus(hidden.length || nothing ? { query, hidden, revealed: searchReveal?.query === query } : null);
    } else if (activeTab === 'memory') {
      const results = await window.api.search('memory', query, searchTitlesOnly);
      if (generation !== searchGeneration) return;
      const matchIds = new Set(results.map(r => r.id));
      renderMemories(matchIds);
    }
  } catch {
    if (generation !== searchGeneration) return;
    if (activeTab === 'sessions') {
      endSessionSearch();
      refreshSidebar({ resort: true });
    }
  }
}

// Debounced search-as-you-type. Bumped from 200ms to 350ms — gentler under
// heavy workloads (many active subagents) and gives the user time to finish
// a word before searching. Enter and the refresh button bypass the debounce.
searchInput.addEventListener('input', () => {
  searchGeneration++;
  searchBar.classList.toggle('has-query', searchInput.value.length > 0);
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null;
    runSearchQuery();
  }, 350);
});

// see .ai/contexts/session-cache.md ("Search")
function onSearchKeydown(e) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if (searchDebounceTimer) { clearTimeout(searchDebounceTimer); searchDebounceTimer = null; }
  return runSearchQuery();
}
searchInput.addEventListener('keydown', onSearchKeydown);

const searchRefreshBtn = document.getElementById('search-refresh-btn');
if (searchRefreshBtn) {
  searchRefreshBtn.addEventListener('click', () => triggerRebuildAndSearch());
}

let rebuildInFlight = false;
async function triggerRebuildAndSearch() {
  if (rebuildInFlight) return;
  rebuildInFlight = true;
  if (searchRefreshBtn) searchRefreshBtn.classList.add('spinning');
  // Fire-and-forget: a manual refresh also reconnects every enabled remote
  // host (issue #252), but that must never block the local reindex below.
  window.api.remoteHostsRefresh().catch((err) => {
    console.error('remote hosts refresh failed', err);
  });
  try {
    await window.api.rebuildCache();
  } catch {}
  finally {
    rebuildInFlight = false;
    if (searchRefreshBtn) searchRefreshBtn.classList.remove('spinning');
  }
  // After reindex, refire the current query so the user sees fresh hits.
  await runSearchQuery();
}

// --- Stop session helper ---
// see .ai/contexts/session-state.md ("The two lifecycle verbs: detach and stop")
async function confirmAndStopSession(sessionOrId, btn, rowSession, retryTargets) {
  const isRow = typeof sessionOrId === 'object';
  const sessionId = isRow ? sessionOrId.sessionId : sessionOrId;
  const openEntry = openSessions.get(sessionId);
  const own = sessionMap.get(sessionId);
  const session = isRow ? sessionOrId : localMergedMemberRows.get(sessionId) || (own?.mergedMemberIds?.length ? own : null)
    || [...sessionMap.values()].find(row => row.mergedMemberIds?.includes(sessionId)) || own || openEntry?.session || rowSession || { sessionId };
  const rowEntry = openSessions.get(session.sessionId);
  const planned = await planSessionStop(session, { attach: !!(rowEntry?.attach && !rowEntry.closed), retryTargets, jobStop: true });
  const plan = await validateSessionStopPlan(session, planned);
  const { targets, excluded } = plan;
  if (!targets.length) {
    showAppNotice({ id: sessionActionNoticeId('Stop', session), kind: excluded.length ? 'error' : 'info', sessions: [session],
      logText: excluded.length ? plan.logText : 'Nothing is running to stop.',
      message: excluded.length ? plan.confirmText : 'Nothing is running to stop.' });
    return;
  }
  if (!await appConfirm({ title: plan.attach ? 'Detach tab?' : 'Stop session?', message: plan.confirmText, messageParts: plan.confirmParts, sessions: plan.sessions,
    confirmLabel: plan.attach ? 'Detach' : 'Stop', danger: !plan.attach })) return;
  const { failures, failedTargets, stopped } = await executeSessionStopTargets(targets);
  if (failures.length) {
    showSessionActionFailure('Stop', session, failures.join('\n'),
      'Check the connection or the session in its own terminal (the Agents view for a background session), then retry Stop from the sidebar.',
      () => confirmAndStopSession(sessionOrId, btn, rowSession, failedTargets));
  } else {
    clearAppNotice(sessionActionNoticeId('Stop', session));
  }
  if (stopped) refreshSidebar();
}

async function detachSession(sessionOrId, btn, retryTargets) {
  const isRow = typeof sessionOrId === 'object';
  const sessionId = isRow ? sessionOrId.sessionId : sessionOrId;
  const openEntry = openSessions.get(sessionId);
  const session = isRow ? sessionOrId : { ...(sessionMap.get(sessionId) || openEntry?.session), sessionId, mergedMemberIds: [] };
  if ((isRow ? rowSessionIds(session) : [sessionId]).some(id => openSessions.get(id)?.jobVerbPending)) {
    showAppNotice({ id: sessionActionNoticeId('Detach', session), kind: 'info',
      message: 'A background job action is in progress. Wait for it to finish before detaching.' });
    return;
  }
  const plan = planSessionDetach(session, { tabOnly: !isRow, retryTargets });
  if (!plan.targets.length) {
    showAppNotice({ id: sessionActionNoticeId('Detach', session), kind: 'info', message: 'Nothing is attached to detach.' });
    return;
  }
  const reattachments = new Map(plan.targets.filter(target => target.attach || target.remote).map(target => {
    const entry = openSessions.get(target.sessionId);
    const source = entry?.session || sessionMap.get(target.sessionId) || session;
    return [target.sessionId, { entry, session: target.remote ? { ...(isRow ? session : sessionMap.get(target.sessionId) || source) }
      : { ...source, sessionId: target.sessionId, mergedMemberIds: [] },
      options: target.remote ? null : { type: 'attach', jobId: target.jobId, cwd: entry?.attachCwd || source.projectPath } }];
  }));
  const operation = 'Detach';
  const failures = [];
  const failedTargets = [];
  let stopped = 0;
  for (const target of plan.targets) {
    const id = target.sessionId;
    const reattach = reattachments.get(id);
    if (reattach?.entry && !reattach.entry.closed) {
      reattach.entry.detachComplete ||= new Promise(resolve => { reattach.entry.completeDetach = resolve; });
    }
    let result;
    const entry = openSessions.get(id);
    const previousDetachRequested = entry?.detachRequested;
    try {
      if (entry) entry.detachRequested = true;
      const backend = window.api.stopSession;
      if (typeof backend !== 'function') throw new Error('The stop backend is unavailable');
      result = await backend(id);
      if (!result || (result.ok === false && result.error !== 'not running')) {
        throw new Error(result?.error || 'The stop backend is unavailable or returned no result');
      }
    } catch (error) {
      if (entry) entry.detachRequested = previousDetachRequested;
      failures.push(`Part ${id} ${target.where}: ${error?.message || error || 'unknown error'}`);
      failedTargets.push(target);
      continue;
    }
    activePtyIds.delete(id);
    if (!gridViewActive && activeSessionId === id) {
      setActiveSession(null);
      terminalHeader.style.display = 'none';
      placeholder.style.display = '';
    }
    stopped++;
    if (reattach) {
      const noticeId = sessionActionNoticeId('Detach undo', reattach.session);
      const logText = `Detached from ${sessionActionDescription(reattach.session, { log: true })}. ${target.remote
        ? `The session keeps running on ${remoteHostLabel(target.alias)}.` : 'The background session keeps running.'}`;
      const message = `Detached from the session.\n${target.remote
        ? `The session keeps running on ${remoteHostLabel(target.alias)}.` : 'The background session keeps running.'}\n${sessionActionDescription(reattach.session)}`;
      if (target.remote ? !reattach.session.remoteAttachable
        : typeof reattach.options.jobId !== 'string' || !/^[0-9a-f]{8}$/.test(reattach.options.jobId)) {
        showAppNotice({ id: noticeId, kind: 'info', sessions: [reattach.session],
          message, logText });
        continue;
      }
      showAppNotice({ id: noticeId, kind: 'undo', sessions: [reattach.session],
        message, logText,
        actionLabel: 'Undo', onAction: async () => {
          showAppNotice({ id: noticeId, kind: 'info', sessions: [reattach.session], message: `Reattaching to the session…\n${sessionActionDescription(reattach.session)}`, logText: `Reattaching to ${sessionActionDescription(reattach.session, { log: true })}…` });
          if (reattach.entry && !reattach.entry.closed && result?.error !== 'not running') {
            const detachExitTimeoutMs = 3000;
            let detachTimer;
            try {
              await Promise.race([reattach.entry.detachComplete, new Promise(resolve => {
                detachTimer = setTimeout(resolve, detachExitTimeoutMs);
              })]);
            } finally {
              clearTimeout(detachTimer);
            }
          }
          if (reattach.entry && openSessions.get(id) === reattach.entry && !reattach.entry.closed) {
            showAppNotice({ id: noticeId, kind: 'error', sessions: [reattach.session],
              message: `The session is still detaching.\nOpen it from the sidebar to retry.\n${sessionActionDescription(reattach.session)}`, logText: `The session is still detaching from ${sessionActionDescription(reattach.session, { log: true })}. Open it from the sidebar to retry.` });
            return;
          }
          let check;
          try { if (!target.remote) check = await window.api.bgAgentLiveJob?.(id); } catch {}
          if (check?.known === true && !check.job) {
            showAppNotice({ id: noticeId, kind: 'error', sessions: [reattach.session],
              message: `The background job has ended.\nThere is nothing to reattach.\n${sessionActionDescription(reattach.session)}`, logText: `The background job has ended for ${sessionActionDescription(reattach.session, { log: true })}; there is nothing to reattach.` });
            return;
          }
          try {
            const row = sessionMap.get(reattach.session.sessionId) || reattach.session;
            if (target.remote && !row.remoteAttachable) {
              showAppNotice({ id: noticeId, kind: 'info', message: `Cannot reattach to the session.\nOpen it from the sidebar to view its transcript.\nHost: ${remoteHostLabel(target.alias)}.`, logText: `The session is no longer attachable on ${remoteHostLabel(target.alias)}. Open it from the sidebar to view its transcript.` });
              return;
            }
            const opened = target.remote
              ? await openSession(rowHeadSession(row, row.remoteAttachSessionId || rowHeadId(row)))
              : await openSession(reattach.session, reattach.options);
            if (opened === false) {
              clearAppNotice(noticeId);
              return false;
            }
            showAppNotice({ id: noticeId, kind: 'info', sessions: [reattach.session], message: `Reattached to the session.\n${sessionActionDescription(reattach.session)}`, logText: `Reattached to ${sessionActionDescription(reattach.session, { log: true })}.` });
            return opened;
          } catch (error) {
            showAppNotice({ id: noticeId, kind: 'error', sessions: [reattach.session],
              message: `Could not reattach to the session.\nOpen the session from the sidebar to retry.\n${sessionActionDescription(reattach.session)}: ${error?.message || error || 'unknown error'}.`, logText: `Could not reattach to ${sessionActionDescription(reattach.session, { log: true })}: ${error?.message || error || 'unknown error'}.` });
          }
        } });
    }
  }
  if (failures.length) {
    showSessionActionFailure(operation, session, failures.join('\n'),
      'Check the connection or the session in its own terminal (the Agents view for a background session), then retry ' + operation + ' from the sidebar.',
      () => detachSession(sessionOrId, btn, failedTargets));
  } else {
    clearAppNotice(sessionActionNoticeId(operation, session));
  }
  if (stopped) refreshSidebar();
}

function harnessBackgroundReason(sessionId) {
  const runtime = openSessions.get(sessionId)?.session?.runtime;
  const harness = runtime && window._harnesses?.get(runtime);
  return harness?.capabilities?.bgJobs === false ? `${harness.label} sessions cannot be sent to the background` : null;
}

function backgroundActionReason(sessionId) {
  const entry = openSessions.get(sessionId);
  if (!entry || entry.closed || !activePtyIds.has(sessionId)) return 'Open this session in a running terminal to send it to the background';
  if (entry.attach) return 'This session already runs in the background';
  if (entry.session.type === 'terminal') return 'A plain terminal cannot be sent to the background because it has no Claude session';
  if (entry.session.remoteAlias) return 'A remote session cannot be sent to the background from Switchboard';
  const unsupported = harnessBackgroundReason(sessionId);
  if (unsupported) return unsupported;
  if (sandboxedSessions.get(sessionId)) return 'This session cannot be sent to the background because it runs in the sandbox and the background worker would run outside it';
  if (entry.backgrounding) return 'Moving to the background…';
  return null;
}

function rekeySessionEnvironment(oldId, newId) {
  if (oldId === newId) return;
  if (typeof rekeyFilePanelState === 'function') rekeyFilePanelState(oldId, newId);
  if (typeof rekeyWrittenActivity === 'function') rekeyWrittenActivity(oldId, newId);
  const terminalSession = openSessions.get(oldId)?.session;
  if (terminalSession?.headSessionId === oldId) terminalSession.headSessionId = newId;
  const session = sessionMap.get(oldId);
  if (session) {
    sessionMap.delete(oldId);
    session.sessionId = newId;
    if (session.headSessionId === oldId) session.headSessionId = newId;
    sessionMap.set(newId, session);
  }
  if (typeof window.rekeyPanelTerminalState === 'function') window.rekeyPanelTerminalState(oldId, newId);
  if (typeof window.rekeyTerminalBuffers === 'function') window.rekeyTerminalBuffers(oldId, newId);
  for (const map of [lastActivityTime, sandboxedSessions, ptyGenerations, pendingOpens]) {
    if (!map.has(oldId)) continue;
    const value = map.get(oldId);
    map.delete(oldId);
    map.set(newId, value);
  }
  if (activePtyIds.delete(oldId)) activePtyIds.add(newId);
  for (const map of [skippedWorkingSetEntries, restoreSavedIndex, openingSessions]) {
    const value = map.get(oldId);
    if (value === undefined) continue;
    map.delete(oldId);
    if (value.item) value.item = { ...value.item, sessionId: newId };
    map.set(newId, value);
  }
  if (typeof window.rekeyGridCard === 'function') window.rekeyGridCard(oldId, newId);
}

async function attachBackgroundContinuation(entry, background) {
  const sessionId = entry.session.sessionId;
  entry.attach = true;
  entry.attachJobId = background.jobId;
  entry.attachCwd = background.cwd || entry.session.projectPath;
  entry.bgRestore = true;
  const index = [...openSessions.keys()].indexOf(sessionId);
  skippedWorkingSetEntries.set(sessionId, { item: { sessionId, projectPath: entry.session.projectPath, bg: true }, index, keepAttached: true });
  beginPtyOpen(sessionId);
  try {
    const result = await window.api.openTerminal(sessionId, entry.session.projectPath, false,
      { type: 'attach', jobId: background.jobId, cwd: entry.attachCwd }, entry.initialSize);
    if (openSessions.get(sessionId) !== entry) return;
    entry.closed = !result?.ok;
    entry.openError = result?.ok ? null : result?.error || 'the attach tab did not open';
    settlePtyOpen(sessionId, result);
    if (result?.ok) {
      clearAppNotice(sessionActionNoticeId('Attach background', entry.session));
      syncPtySizeAfterOpen(entry, result);
    } else showSessionActionFailure('Attach background', entry.session, entry.openError,
      'The conversation now runs in the background. Open it from the sidebar to retry attaching.', undefined,
      { message: `Could not attach to the background session.\nOpen it from the sidebar to retry attaching.\n"${sessionActionLabel(entry.session)}" now runs in the background.`,
        details: `${sessionActionDescription(entry.session)}\n${entry.openError}` });
  } catch (err) {
    if (openSessions.get(sessionId) !== entry) return;
    settlePtyOpen(sessionId, null);
    entry.closed = true;
    entry.openError = err.message;
    showSessionActionFailure('Attach background', entry.session, err,
      'The conversation now runs in the background. Open it from the sidebar to retry attaching.', undefined,
      { message: `Could not attach to the background session.\nOpen it from the sidebar to retry attaching.\n"${sessionActionLabel(entry.session)}" now runs in the background.`,
        details: `${sessionActionDescription(entry.session)}\n${err?.message || err || 'The backend is unavailable or returned no result'}` });
  } finally {
    schedulePersistWorkingSet();
    pollActiveSessions();
  }
}

function markExitBackground(enrollment, sessionId, background) {
  const entry = enrollment.entry;
  if (!entry || openSessions.get(sessionId) !== entry) return;
  entry.attach = true;
  entry.attachJobId = background.jobId;
  entry.attachCwd = background.cwd || entry.session.projectPath;
  entry.bgRestore = true;
  entry.closed = true;
  enrollment.background = { ...background, sessionId };
  const index = [...openSessions.keys()].indexOf(sessionId);
  skippedWorkingSetEntries.set(sessionId, { item: { sessionId, projectPath: entry.session.projectPath, bg: true }, index, keepAttached: true });
}

function exitBackgroundFailure(name, result, verb) {
  const retry = verb === 'update' ? 'restart to update' : verb;
  const reason = result?.code === 'busy-timeout' ? `still working after 10 minutes. ${retry[0].toUpperCase() + retry.slice(1)} again once it is idle, or stop it.`
    : result?.code === 'needs-answer' ? `needs an answer in its terminal. Answer it, then ${retry} again, or stop it.`
      : result?.error || (['cancelled', 'declined'].includes(result?.code) ? 'Moving was cancelled.' : result?.code === 'pending' ? 'The handoff is not confirmed.' : 'The handoff backend is unavailable or returned no confirmed result.');
  return name + ': ' + reason;
}

function showExitBackgroundProgress(batch) {
  if (batch.external || batch.finished) return;
  const confirmed = [...batch.entries.values()].filter(row => row.result?.ok).length;
  const verb = batch.detail.action === 'update' ? 'update' : batch.detail.action === 'close' ? 'close' : window.api.platform === 'win32' ? 'exit' : 'quit';
  const lines = [];
  const logLines = [];
  for (const row of batch.entries.values()) {
    if (row.result && !row.result.ok) lines.push(exitBackgroundFailure(row.name, row.result, verb));
    else if (row.phase === 'waiting') lines.push(row.name + ' waits for its turn to end');
    else if (row.phase === 'confirming') lines.push(row.name + ' asks you to confirm in its terminal');
    const id = row.id.slice(0, 8);
    if (row.result && !row.result.ok) logLines.push(exitBackgroundFailure(id, row.result, verb));
    else if (row.phase === 'waiting') logLines.push(id + ' waits for its turn to end');
    else if (row.phase === 'confirming') logLines.push(id + ' asks you to confirm in its terminal');
  }
  const header = ['Moving sessions to the background.', `Switchboard is preparing to ${verb}.${lines.length ? ' Check the sessions below.' : ''} ${confirmed} of ${batch.entries.size} confirmed.`];
  lines.unshift(...header);
  logLines.unshift(...header);
  showAppNotice({ id: 'exit-background', kind: 'info', persistent: true, dismissible: false,
    sessions: [...batch.entries.values()].map(row => ({ sessionId: row.id, name: row.name })),
    message: lines.join('\n'), logText: logLines.join('\n'), actionLabel: 'Cancel', dismissOnAction: false,
    onAction: () => {
      batch.cancelled = true;
      window.api.exitBackgroundCancel(batch.checkId, batch.detail);
    } });
}

async function moveSessionsForExit(checkId, detail, ids) {
  let batch = exitBackgroundAttempts.get(detail.attempt);
  if (!batch) {
    batch = { entries: new Map(), detail, checkId, external: false, cancelled: false, finished: false };
    exitBackgroundAttempts.set(detail.attempt, batch);
  }
  batch.checkId = checkId;
  batch.detail = detail;
  batch.finished = false;
  const rows = ids.map(id => {
    const entry = openSessions.get(id);
    const session = entry?.session;
    const row = { attempt: detail.attempt, entry, id, name: session?.name || session?.aiTitle || session?.summary || id };
    batch.entries.set(id, row);
    exitHandoffs.set(id, row);
    return row;
  });
  showExitBackgroundProgress(batch);
  const external = new Promise(resolve => { batch.abortExternal = () => resolve(null); });
  const apply = result => {
    const row = batch.entries.get(result?.id);
    if (!row || row.result?.ok) return;
    row.result = result?.ok === true && result.sessionId && result.jobId ? result : { ...result, ok: false };
    row.phase = 'done';
    if (!row.result.ok) return;
    if (openSessions.get(row.id) === row.entry) {
      rekeySessionTab(row.id, result.sessionId, 'background', result,
        () => rekeyActivityState(row.id, result.sessionId, true), { spawnAttach: false });
    }
    markExitBackground(row, result.sessionId, result);
  };
  batch.apply = apply;
  batch.running = Promise.race([Promise.resolve().then(() => window.api.exitBackground(checkId, detail, ids)), external]);
  try {
    const results = await batch.running;
    batch.running = null;
    batch.finished = true;
    if (batch.external) return true;
    for (const row of rows) apply(Array.isArray(results) && results.find(result => result?.id === row.id) || { id: row.id, ok: false, error: 'The handoff backend is unavailable or returned no result' });
    const ok = !batch.cancelled && rows.every(row => row.result?.ok);
    if (!ok) await finishExitBackground(detail.attempt);
    return ok;
  } catch (error) {
    batch.running = null;
    batch.finished = true;
    if (batch.external) return true;
    for (const row of rows) if (!row.result) row.result = { ok: false, error: error.message };
    await finishExitBackground(detail.attempt);
    return false;
  } finally {
    batch.running = null;
    batch.finished = true;
    clearAppNotice('exit-background');
  }
}
window.moveSessionsForExit = moveSessionsForExit;
window.hasExitBackground = detail => exitBackgroundAttempts.has(detail?.attempt);

async function recoverExitBackground(batch) {
  releaseExitState();
  if (batch.recovered || batch.external) return;
  batch.recovered = true;
  exitBackgroundAttempts.delete(batch.detail.attempt);
  const confirmed = [...batch.entries.values()].filter(row => row.result?.ok);
  const failures = [...batch.entries.values()].filter(row => !row.result?.ok);
  for (const row of batch.entries.values()) exitHandoffs.delete(row.id);
  await Promise.all(confirmed.map(row => {
    if (openSessions.get(row.result.sessionId) !== row.entry) return;
    row.entry.backgroundAttach = attachBackgroundContinuation(row.entry, row.result);
    return row.entry.backgroundAttach;
  }));
  const lines = name => [...failures.map(row => exitBackgroundFailure(name(row), row.result, verb.toLowerCase())),
    ...(confirmed.length ? ['Moved: ' + confirmed.map(name).join(', ')] : [])].join('\n');
  const verb = batch.detail.action === 'update' ? 'Update' : batch.detail.action === 'close' ? 'Close' : window.api.platform === 'win32' ? 'Exit' : 'Quit';
  const message = batch.saveError
    ? 'Switchboard stayed open.\nCheck the save error in Details before trying again. Moved sessions keep running in the background.'
    : failures.length
      ? `Switchboard stayed open.\nCheck Details for each session, then try again or stop it. ${failures.length} of ${batch.entries.size} sessions could not move to the background.`
      : `Switchboard stayed open.\n${verb} again when you are ready. ${confirmed.length} of ${batch.entries.size} sessions moved to the background and keep running there.`;
  const details = batch.saveError || lines(row => row.name);
  const logText = `${message}\nSessions: ${[...batch.entries.values()].map(row => row.id.slice(0, 8)).join(', ')}\n${batch.saveError || lines(row => row.id.slice(0, 8))}`;
  showAppNotice({ id: 'exit-background-failure', kind: 'error', message: `${message}\nSessions: ${[...batch.entries.values()].map(row => row.name).join(', ')}`, details, logText,
    sessions: [...batch.entries.values()].map(row => ({ sessionId: row.id, name: row.name })) });
}

async function finishExitBackground(attempt, { reask = false, external = false, saveError } = {}) {
  const batch = exitBackgroundAttempts.get(attempt);
  if (!batch || reask) return;
  if (external) {
    batch.external = true;
    for (const row of batch.entries.values()) row.external = true;
    batch.abortExternal?.();
    clearAppNotice('exit-background');
    releaseExitState();
    return;
  }
  if (batch.external || batch.recovered) return;
  batch.cancelled = true;
  if (saveError) batch.saveError = saveError;
  window.api.exitBackgroundCancel(batch.checkId, batch.detail);
  if (batch.running && !batch.finished) {
    return;
  }
  await recoverExitBackground(batch);
}
window.finishExitBackground = finishExitBackground;

function clearExternalExitBackground() {
  for (const [attempt, batch] of exitBackgroundAttempts) {
    if (!batch.external) continue;
    for (const row of batch.entries.values()) {
      if (exitHandoffs.get(row.id) === row) exitHandoffs.delete(row.id);
    }
    exitBackgroundAttempts.delete(attempt);
  }
}
window.clearExternalExitBackground = clearExternalExitBackground;

function initExitBackgroundControl() {
  const questions = new Map();
  window.api.onBgContinuationChoiceCancel?.(token => {
    const cancel = questions.get(token);
    questions.delete(token);
    cancel?.(null);
  });
  window.api.onBgContinuationChoice?.(async (token, sessionId, jobs) => {
    let choice = 'cancel';
    const closeWith = new Promise(resolve => questions.set(token, resolve));
    try {
      const session = openSessions.get(sessionId)?.session || sessionMap.get(sessionId) || { sessionId };
      const label = session.name || session.aiTitle || session.summary || sessionId;
      const messageParts = [
        ['An older background job may still be running.'],
        ['Session: ', { session, label }],
        ...jobs.map(job => ['Old job: ', { session: { sessionId: job.sessionId }, label: job.name || job.id }, ' (' + job.id + ').']),
        ['Cancel keeps this session in the foreground. Other sessions in the batch continue.'],
      ];
      const result = await appChoose({ title: 'Choose what to do with the old background job.', messageParts,
        sessions: [session, ...jobs.map(job => ({ sessionId: job.sessionId, name: job.name }))],
        options: [
          { id: 'stop', label: 'Stop the old job', detail: 'Stop it, check that it ended, then move this session to the background.' },
          { id: 'keep', label: 'Keep it and continue', detail: 'Continue with another job that may share the same name and receive different messages.' },
        ], selectedId: 'stop', confirmLabel: 'Continue', closeWith,
        onShown: () => window.api.showBgContinuationChoice(token) });
      if (result && ['stop', 'keep'].includes(result.choice)) choice = result.choice;
    } catch {} finally {
      if (questions.delete(token)) window.api.answerBgContinuationChoice(token, choice);
    }
  });
  window.api.onExitBackgroundProgress?.((attempt, event) => {
    const batch = exitBackgroundAttempts.get(attempt);
    const row = batch?.entries.get(event.id);
    if (!row || batch.external || batch.finished) return;
    row.phase = event.phase;
    if (event.phase === 'done') batch.apply(event.result);
    showExitBackgroundProgress(batch);
  });
  window.api.onBgHandoffNotice?.((id) => {
    const enrollment = exitHandoffs.get(id);
    const batch = exitBackgroundAttempts.get(enrollment?.attempt);
    if (!batch || batch.external || batch.finished) return;
    enrollment.phase = 'confirming';
    showExitBackgroundProgress(batch);
  });
}
initExitBackgroundControl();

async function sendSessionToBackground(sessionId) {
  const reason = backgroundActionReason(sessionId);
  const source = openSessions.get(sessionId)?.session || sessionMap.get(sessionId) || { sessionId };
  if (reason) {
    const pending = !!openSessions.get(sessionId)?.backgrounding;
    showSessionActionFailure('Send to background', source, reason,
      pending ? 'Wait for the handoff to finish and check this terminal.' : 'Continue working in its own terminal, or open the session from the sidebar to check its state.',
      undefined, { headline: pending ? 'Moving to the background' : undefined, kind: pending ? 'info' : 'error',
        message: pending ? 'Moving to the background.\nWait for it to finish and check this terminal.'
          : `Could not send this session to the background.\n${reason}.`,
        details: `${sessionActionDescription(source)}\n${pending ? 'Wait for the handoff to finish and check this terminal.' : 'Continue working in its own terminal, or open the session from the sidebar to check its state.'}` });
    return;
  }
  const oldEntry = openSessions.get(sessionId);
  const index = [...openSessions.keys()].indexOf(sessionId);
  oldEntry.backgrounding = true;
  updateTerminalHeader();
  let destination;
  try {
    const count = activeSubagentsByParent.get(sessionId)?.size || 0;
    if (count && !await appConfirm({ title: 'Send to background?', message: `${count} subagent${count === 1 ? '' : 's'} are running in this session. Claude may stop them when the session moves to the background. Send it anyway?`, confirmLabel: 'Send to background', cancelLabel: 'Cancel' })) return;
    if (openSessions.get(sessionId) !== oldEntry) return;
    let result = await window.api.sendSessionToBackground(sessionId);
    if (result?.code === 'busy') {
      // see .ai/contexts/bg-agents.md ("Send to background")
      if (!await appConfirm({ title: 'Sending now stops the running command.', message: 'Claude ends this turn in the background. To avoid this, cancel and send again when Claude is idle.', confirmLabel: 'Send now' })) return;
      if (openSessions.get(sessionId) !== oldEntry) return;
      result = await window.api.sendSessionToBackground(sessionId, { force: true });
    }
    if (result?.code === 'declined') return;
    if (!result?.ok) throw new Error(result?.error || 'The handoff backend is unavailable or returned no result');
    destination = { ...source, sessionId: result.sessionId };
    clearAppNotice(sessionActionNoticeId('Send to background', source));
    const name = cleanDisplayName(oldEntry.session.name || oldEntry.session.aiTitle || oldEntry.session.summary) || sessionId;
    if (openSessions.get(result.sessionId) === oldEntry && oldEntry.backgroundAttach) {
      await oldEntry.backgroundAttach;
      if (oldEntry.closed) showSessionActionFailure('Attach background', destination, oldEntry.openError,
        'The conversation now runs in the background. Open it from the sidebar to retry attaching.', undefined,
        { message: `Could not attach to the background session.\nOpen it from the sidebar to retry attaching.\n"${sessionActionLabel(destination)}" now runs in the background.`,
          details: `${sessionActionDescription(destination)}\n${oldEntry.openError || 'The backend is unavailable or returned no result'}` });
      else {
        clearAppNotice(sessionActionNoticeId('Attach background', destination));
        showRestoreNotice('background-info:' + result.sessionId, `${name} now runs in the background. Closing this tab detaches it; the session keeps running.`, { ...destination, name }, { logText: `${result.sessionId.slice(0, 8)} now runs in the background. Closing this tab detaches it; the session keeps running.` });
      }
      return;
    }
    if (openSessions.get(sessionId) !== oldEntry || oldEntry.closed) {
      showRestoreNotice('background-info:' + result.sessionId, `${name} now runs in the background. Open it from the sidebar to attach.`, { ...destination, name }, { logText: `${result.sessionId.slice(0, 8)} now runs in the background. Open it from the sidebar to attach.` });
      return;
    }
    const active = activeSessionId === sessionId;
    rekeySessionEnvironment(sessionId, result.sessionId);
    if (typeof rekeyFilePanelState === 'function') rekeyFilePanelState(sessionId, result.sessionId);
    rekeyActivityState(sessionId, result.sessionId, true);
    if (openSessions.get(sessionId) === oldEntry) destroySession(sessionId);
    activePtyIds.delete(sessionId);
    dropLocalPtySession(sessionId, 'backgrounded');
    const target = openSessions.get(result.sessionId);
    if (target && (!target.attach || target.closed)) destroySession(result.sessionId);
    const session = { ...oldEntry.session, sessionId: result.sessionId, projectPath: oldEntry.session.projectPath || result.cwd, name,
      bgJobId: result.jobId, bgSessionId: result.sessionId };
    sessionMap.set(result.sessionId, session);
    skippedWorkingSetEntries.set(result.sessionId, { item: { sessionId: result.sessionId, projectPath: session.projectPath, bg: true }, index, keepAttached: true });
    let attachError;
    if (!openSessions.has(result.sessionId)) {
      await openSession(session, { type: 'attach', jobId: result.jobId, cwd: result.cwd || session.projectPath }, { activate: active, activeFrom: sessionId, onOpenError: error => { attachError = error; } });
    } else if (active) showSession(result.sessionId);
    const entry = openSessions.get(result.sessionId);
    if (entry) {
      const after = [...openSessions].filter(([id], at) => at >= index && id !== result.sessionId);
      if (index >= 0 && after.length) {
        for (const [id] of after) openSessions.delete(id);
        for (const [id, value] of after) openSessions.set(id, value);
      }
      entry.bgRestore = true;
      skippedWorkingSetEntries.set(result.sessionId, { item: { sessionId: result.sessionId, projectPath: session.projectPath, bg: true }, index, keepAttached: true });
    }
    schedulePersistWorkingSet();
    refreshSidebar();
    if (entry && !entry.closed) {
      clearAppNotice(sessionActionNoticeId('Attach background', destination));
      showRestoreNotice('background-info:' + result.sessionId, `${name} now runs in the background. Closing this tab detaches it; the session keeps running.`, { ...destination, name }, { logText: `${result.sessionId.slice(0, 8)} now runs in the background. Closing this tab detaches it; the session keeps running.` });
    } else showSessionActionFailure('Attach background', destination, attachError || entry?.openError || 'the attach tab did not open',
      'The conversation now runs in the background. Open it from the sidebar to retry attaching.', undefined,
      { message: `Could not attach to the background session.\nOpen it from the sidebar to retry attaching.\n"${sessionActionLabel(destination)}" now runs in the background.`,
        details: `${sessionActionDescription(destination)}\n${attachError || entry?.openError || 'the attach tab did not open'}` });
  } catch (err) {
    showSessionActionFailure(destination ? 'Attach background' : 'Send to background', destination || source, err,
      'Open the conversation from the sidebar to check where it is running, then retry the action.', undefined,
      destination ? {} : { message: `Could not send this session to the background.\n${err?.message || err || 'The backend is unavailable or returned no result'}`, details: `${sessionActionDescription(source)}\nOpen the conversation from the sidebar to check where it is running, then retry the action.` });
  } finally {
    oldEntry.backgrounding = false;
    updateTerminalHeader();
  }
}

function initTerminalBackgroundControl() {
  const button = document.getElementById('terminal-bg-btn');
  button.addEventListener('click', () => { if (activeSessionId) sendSessionToBackground(activeSessionId); });
  // see .ai/contexts/cli-harnesses.md ("Capabilities in the renderer")
  Promise.resolve(window.api.getHarnesses?.()).then(list => {
    window._harnesses = new Map((Array.isArray(list) ? list : []).filter(h => h?.id).map(h => [h.id, h]));
    updateTerminalHeader();
  }).catch(() => {});
  if (window.api.onBgHandoffNotice) window.api.onBgHandoffNotice((id, message) => {
    if (typeof exitHandoffs !== 'undefined' && exitHandoffs.has(id)) return;
    showAppNotice({ id: 'background-progress:' + id, kind: 'info', message });
  });
}
initTerminalBackgroundControl();

// --- Terminal header controls ---
terminalStopBtn.addEventListener('click', () => {
  if (activeSessionId) confirmAndStopSession(activeSessionId, terminalStopBtn);
});

function initTerminalDetachControl() {
  const button = document.getElementById('terminal-detach-btn');
  button?.addEventListener('click', () => {
    if (activeSessionId) detachSession(activeSessionId, button);
  });
}
initTerminalDetachControl();

function initTerminalRefreshControl() {
  const button = document.getElementById('terminal-refresh-btn');
  button.addEventListener('click', () => {
    if (activeSessionId) requestTerminalRefresh(activeSessionId);
  });
}
initTerminalRefreshControl();


// --- Poll for active PTY sessions ---
// Adaptive cadence: poll fast (3s) only while PTYs are running; when idle, back
// off to 30s. Every renderer path that starts a session (launchNewSession,
// openSession, launchTerminalSession, onSessionDetected/Forked) calls
// pollActiveSessions() explicitly, which re-arms the fast cadence immediately.
// The 30s idle floor still catches sessions started outside the renderer
// (scheduler-spawned PTYs, other windows) within at most 30s.
const POLL_FAST_MS = 3000;
const POLL_IDLE_MS = 30000;
let pollTimer = null;

function runningSessionCount() {
  return typeof countSessionsWithoutPanelShells === 'function'
    ? countSessionsWithoutPanelShells(activePtyIds)
    : activePtyIds.size;
}

function scheduleActiveSessionsPoll() {
  if (pollTimer) clearTimeout(pollTimer);
  // see .ai/contexts/panel-terminal.md
  const delay = runningSessionCount() > 0 ? POLL_FAST_MS : POLL_IDLE_MS;
  pollTimer = setTimeout(pollActiveSessions, delay);
}

async function pollActiveSessions({ stage = false } = {}) {
  try {
    const seq = currentActivitySeq();
    const entries = await window.api.getActiveSessions();
    if (stage) return { entries, seq };
    if (window.ATRACE) window.atrace('poll.recv', null, { sinceSeq: seq, entries });
    activePtyIds = new Set(entries.map(e => e.sessionId));
    reconcileBusyState(entries, seq);
    updateRunningIndicators();
    updateTerminalHeader();
  } catch {}
  if (!stage) scheduleActiveSessionsPoll();
}

// Signature of the pty-id set from the last updateRunningIndicators() call.
// Used to skip the two full querySelectorAll sidebar scans when nothing changed.
// A sorted join is a cheap O(n log n) signature — no hashing needed for the
// small counts expected (<20 active sessions). The gridCards loop runs every
// call regardless because sessionBusyState can change between polls without
// the pty-set changing (e.g. CLI-busy IPC updates).
let _lastPtySignature = '';

function updateRunningIndicators() {
  // Build a cheap signature for the current running set.
  const sig = Array.from(activePtyIds).sort().join(',');
  const ptySetChanged = sig !== _lastPtySignature;
  const previousPtyIds = new Set(_lastPtySignature ? _lastPtySignature.split(',') : []);
  _lastPtySignature = sig;

  if (ptySetChanged) {
    for (const sid of previousPtyIds) {
      if (activePtyIds.has(sid)) continue;
      if (sessionMap.get(sid)?.remoteAlias || sessionItemEl(sid)?.dataset.remoteAlias) continue;
      dropLocalPtySession(sid, 'pty-gone');
    }
    for (const sid of activePtyIds) {
      if (previousPtyIds.has(sid)) continue;
      if (sessionMap.get(sid)?.remoteAlias || sessionItemEl(sid)?.dataset.remoteAlias) continue;
      localTranscriptPtyTakeover(sid);
    }
    // Full sidebar DOM scan: only when the set of running sessions changed.
    // Each call hits every .session-item and every .slug-group in the sidebar
    // which can be expensive on large projects; skip when nothing moved.
    document.querySelectorAll('.session-item').forEach(item => {
      // Subagents have no PTY — see .ai/contexts/subagent-observability.md
      if (item.dataset.subagent) return;
      const id = item.dataset.sessionId;
      const session = sessionMap.get(id) || { sessionId: id };
      const ids = rowSessionIds(session);
      const running = ids.some(sid => activePtyIds.has(sid));
      item.classList.toggle('has-running-pty', running);
      item.classList.toggle('has-detachable-tab', planSessionDetach(session).targets.length > 0);
      if (item.dataset.remoteAlias) {
        for (const sid of ids) setRemoteAttached(sid, activePtyIds.has(sid));
      }
      const icon = item.querySelector('.session-icon');
      if (icon) {
        icon.classList.toggle('running', running);
        if (running && !item.dataset.remoteAlias) paintSessionIcon(icon, id);
      }
      if (window.ATRACE) window.atrace('class.toggle', id, { el: item.id || null, cls: 'has-running-pty', on: running, icon: !!icon, fn: 'updateRunningIndicators' });
    });
    // Update slug group running dots
    document.querySelectorAll('.slug-group').forEach(group => {
      const hasRunning = group.querySelector('.session-item.has-running-pty') !== null;
      const dot = group.querySelector('.slug-group-dot');
      if (dot) dot.classList.toggle('running', hasRunning);
    });
    renderDefaultStatus();
  }

  if (typeof updateGridSubagentPills === 'function') updateGridSubagentPills();
}

function updateTerminalHeader() {
  if (!activeSessionId) return;
  const running = activePtyIds.has(activeSessionId);
  if (running) forgetSessionExit(activeSessionId);
  paintTerminalHeaderStatus(activeSessionId);
  terminalStopBtn.style.display = running ? '' : 'none';
  terminalStopBtn.title = 'Stop session';
  terminalStopBtn.setAttribute('aria-label', terminalStopBtn.title);
  const detachButton = document.getElementById('terminal-detach-btn');
  if (detachButton) {
    const entry = openSessions.get(activeSessionId);
    detachButton.style.display = running && entry && !entry.closed && (entry.attach || entry.session?.remoteAlias) ? '' : 'none';
    detachButton.title = entry?.session?.remoteAlias ? `Detach (the session keeps running on ${remoteHostLabel(entry.session.remoteAlias)})` : 'Detach (the session keeps running)';
    detachButton.setAttribute('aria-label', detachButton.title);
  }
  const refreshButton = document.getElementById('terminal-refresh-btn');
  refreshButton.disabled = !running;
  refreshButton.setAttribute('aria-disabled', String(!running));
  refreshButton.title = running ? 'Refresh screen' : 'Open this session in a terminal to refresh its screen';
  const bgButton = document.getElementById('terminal-bg-btn');
  if (bgButton) {
    const entry = openSessions.get(activeSessionId);
    const reason = backgroundActionReason(activeSessionId);
    bgButton.style.display = running && entry && entry.session.type !== 'terminal' && !entry.session.remoteAlias && !entry.attach ? '' : 'none';
    bgButton.disabled = !!reason;
    bgButton.setAttribute('aria-disabled', String(!!reason));
    bgButton.title = reason || 'Send to background: the session keeps running in the claude daemon, and survives a Switchboard restart';
  }
  updatePtyTitle();
}

const terminalHeaderPtyTitle = document.getElementById('terminal-header-pty-title');

function updatePtyTitle() {
  if (!activeSessionId || !terminalHeaderPtyTitle) return;
  const entry = openSessions.get(activeSessionId);
  const title = entry?.ptyTitle || '';
  terminalHeaderPtyTitle.textContent = title;
  terminalHeaderPtyTitle.style.display = title ? '' : 'none';
}

scheduleActiveSessionsPoll();

// Refresh sidebar timeago labels every 30s so "just now" ticks forward
setInterval(() => {
  for (const project of renderProjects.lastProjects || []) {
    if (!project.remoteAlias) continue;
    const dot = document.getElementById('ph-' + folderId(project.projectPath, project.remoteAlias))?.querySelector('.remote-host-dot');
    if (!dot) continue;
    const title = remoteHostState(project).detail;
    if (dot.title !== title) dot.title = title;
  }
  for (const [sessionId, session] of sessionMap) {
    const item = document.getElementById('si-' + sessionId);
    if (!item) continue;
    const timeEl = item.querySelector('.session-time');
    if (timeEl && session.modified) {
      const msgSuffix = session.messageCount ? ' \u00b7 ' + session.messageCount + ' msgs' : '';
      const text = formatDate(new Date(session.modified)) + msgSuffix;
      if (timeEl.textContent !== text) timeEl.textContent = text;
    }
    const status = item.querySelector('.session-status');
    if (!status) continue;
    const snapshot = mergedRowSnapshot(rowSessionIds(session), sessionId, storedActivitySnapshot(sessionId, session), session);
    const label = typeof backgroundActivityLabel === 'function' ? backgroundActivityLabel(rowHeadId(session), snapshot, session)
      : session.bgJobId ? { text: 'Activity unavailable' } : null;
    const descriptor = localSessionForStatus(rowHeadId(session), session);
    const age = formatStatusAge(descriptor?.statusUpdatedAt);
    const why = descriptor?.status === 'waiting' ? descriptor.waitingFor : '';
    const text = label ? label.text : descriptor?.status ? [why, age].filter(Boolean).join(' · ') : '';
    if (status.textContent !== text) status.textContent = text;
  }
}, 30000);

// Shared session map so all caches reference the same objects
const sessionMap = new Map();

function dedup(projects) {
  dedup.projectionKeys ||= new WeakMap();
  const known = ['bgJobId', 'bgSessionId', 'bgJobName', 'identityJobId', 'identitySessionId', 'refusedJobState', 'descriptorOnly', 'headSessionId', 'mergedMemberIds', 'conversationParts', 'mergedMemberStatuses', 'status', 'statusUpdatedAt', 'waitingFor', 'remoteAlias', 'placeholder', 'remoteAttachable', 'remoteActiveAt'];
  for (const p of projects) {
    for (let i = 0; i < p.sessions.length; i++) {
      const s = p.sessions[i];
      const fresh = { ...s };
      const keys = Object.keys(fresh);
      if (sessionMap.has(s.sessionId)) {
        const existing = sessionMap.get(s.sessionId);
        const previous = dedup.projectionKeys.get(existing) || new Set(known);
        for (const key of previous) if (!Object.hasOwn(fresh, key)) delete existing[key];
        Object.assign(existing, fresh);
        dedup.projectionKeys.set(existing, new Set([...previous, ...(existing === s ? keys.filter(key => previous.has(key)) : keys)]));
        p.sessions[i] = existing;
      } else {
        sessionMap.set(s.sessionId, s);
        dedup.projectionKeys.set(s, new Set([...known, ...keys]));
      }
      if (!s.remoteAlias) {
        for (const id of s.mergedMemberIds || []) {
          const member = sessionMap.get(id);
          if (!member) continue;
          const status = s.mergedMemberStatuses?.[id];
          member.status = status?.status;
          member.statusUpdatedAt = status?.statusUpdatedAt;
        }
      }
    }
  }
  indexLocalMergedMemberRows(projects);
}

async function loadProjects({ resort = false } = {}) {
  const state = loadProjects.state ||= { started: 0, committed: 0, followers: new Set(), latest: null, outcome: null, reportedErrors: new WeakSet() };
  const job = { generation: ++state.started, resort, pending: true };
  for (const caller of state.followers) {
    caller.follow = job;
    job.resort ||= caller.resort;
  }
  state.latest = job;
  const following = new Promise((resolve, reject) => state.followers.add({ resolve, reject, requestedGeneration: job.generation, follow: job, resort }));
  job.settlement = following;
  following.catch(() => {});
  const obsolete = () => job.generation <= state.committed;
  const finish = (error, outcome) => {
    job.pending = false;
    for (const caller of state.followers) {
      if (caller.follow !== job) continue;
      state.followers.delete(caller);
      if (error) caller.reject(error);
      else caller.resolve({ ...outcome, requestedGeneration: caller.requestedGeneration,
        superseded: caller.requestedGeneration !== outcome.generation });
    }
  };
  const operation = async () => {
    const wasEmpty = cachedProjects.length === 0;
    if (wasEmpty) {
      loadingStatus.textContent = 'Loading\u2026';
      loadingStatus.className = 'active';
      loadingStatus.style.display = '';
    }
    const response = await window.api.getProjects('both');
    if (obsolete()) return state.outcome;
    const { defaultProjects, allProjects } = response;
    const [globalSettings, folderArchives] = await Promise.all([
      window.api.getSetting('global'), window.api.getSetting('archivedProjects'),
    ]);
    if (obsolete()) return state.outcome;
    let activeTerminals;
    try { activeTerminals = await window.api.getActiveTerminals(); } catch {}
    if (obsolete()) return state.outcome;
    const poll = await pollActiveSessions({ stage: true });
    if (obsolete()) return state.outcome;
    state.committed = job.generation;
    state.outcome = { accepted: true, generation: job.generation };
    sidebarContent.classList.remove('projects-provisional');
    setRemoteHostLabels(globalSettings?.remoteHosts);
    cachedProjects = defaultProjects;
    cachedAllProjects = allProjects;
    window.refreshArchivedManager?.(cachedAllProjects, globalSettings)?.catch(error => console.warn('[switchboard] archived refresh failed', error));
    window.clearReappearedProjectDeletionTargets?.(job.generation);
    loadingStatus.style.display = 'none';
    loadingStatus.className = '';
    loadingStatus.textContent = '';
    dedup([...cachedAllProjects, ...cachedProjects]);
    reportActivityFocus(); // see .ai/contexts/activitywatch.md ("Attention")
    reportActivityTitles();

    // Reconcile pending sessions: remove ones that now have real data
    let hasReinjected = false;
    const hiddenProjects = globalSettings?.hiddenProjects || [];
    for (const notice of document.querySelectorAll('#app-notices [data-notice-id^="archive-project:"]')) {
      if (job.generation <= Number(notice.dataset.loadGeneration || 0)) continue;
      const entry = notice.dataset.noticeId.slice('archive-project:'.length);
      if (!hiddenProjects.includes(entry) || globalSettings?.hiddenProjectKinds?.[entry] === 'delete') clearAppNotice(notice.dataset.noticeId);
    }
    for (const notice of document.querySelectorAll('#app-notices [data-notice-id^="archived-restored:"]')) {
      if (job.generation <= Number(notice.dataset.loadGeneration || 0)) continue;
      const entries = JSON.parse(notice.dataset.restoredEntries || '[]');
      if (entries.some(entry => hiddenProjects.includes(entry) || globalSettings?.hiddenProjectKinds?.[entry] === 'delete')) clearAppNotice(notice.dataset.noticeId);
    }
    for (const [sid, pending] of [...pendingSessions]) {
      const realExists = allProjects.some(p => p.projectPath === pending.projectPath
        && (p.remoteAlias || null) === (pending.session.remoteAlias || null)
        && p.sessions.some(s => rowSessionIds(s).some(id => id.toLowerCase() === sid.toLowerCase())));
      if (realExists) {
        pendingSessions.delete(sid);
        if (openSessions.has(sid)) schedulePersistWorkingSet();
      } else {
        const alias = pending.session.remoteAlias || null;
        if (isProjectHidden(hiddenProjects, alias, pending.projectPath, globalSettings?.hiddenProjectScopes)) continue;
        hasReinjected = true;
        // Still pending — re-inject into cached data
        for (const projList of [cachedProjects, cachedAllProjects]) {
          const pendingAlias = pending.session.remoteAlias || null;
          let proj = projList.find(p => p.projectPath === pending.projectPath && (p.remoteAlias || null) === pendingAlias);
          if (!proj && pending.cleared && projList === cachedProjects
            && allProjects.some(p => p.projectPath === pending.projectPath && (p.remoteAlias || null) === pendingAlias)) continue;
          if (!proj) {
            // Project not in list (no other sessions) — create a synthetic entry
            proj = { folder: pending.folder, projectPath: pending.projectPath, sessions: [] };
            if (pendingAlias) proj.remoteAlias = pendingAlias;
            if (isHiddenRepositoryWorktree(pending.projectPath, pendingAlias, hiddenProjects, globalSettings?.hiddenProjectScopes)) proj.hiddenRepository = true;
            projList.unshift(proj);
          }
          if (!proj.sessions.some(s => s.sessionId === sid)) {
            proj.sessions.unshift(pending.session);
          }
        }
      }
    }

    // Track active plain terminals in pendingSessions/sessionMap (data now comes from backend)
    if (activeTerminals) {
      for (const { sessionId, projectPath } of activeTerminals) {
        if (pendingSessions.has(sessionId)) continue; // already tracked
        const folder = encodeProjectPath(projectPath);
        // Find the session object already injected by the backend
        let session;
        for (const proj of cachedAllProjects) {
          session = proj.sessions.find(s => s.sessionId === sessionId);
          if (session) break;
        }
        if (!session) continue;
        pendingSessions.set(sessionId, { session, projectPath, folder });
        sessionMap.set(sessionId, session);
      }
    }
    indexLocalMergedMemberRows(cachedAllProjects);
    if (poll) {
      activePtyIds = new Set(poll.entries.map(e => e.sessionId));
      reconcileBusyState(poll.entries, poll.seq);
      updateRunningIndicators();
      updateTerminalHeader();
      scheduleActiveSessionsPoll();
    }
    if (typeof observeSessionProjection === 'function') observeSessionProjection({ generation: job.generation, cause: 'projects', provenance: response.projection });
    refreshSidebar({ resort: job.resort, skipUnchanged: true,
      hiddenSettings: [globalSettings?.hiddenProjects, globalSettings?.hiddenProjectKinds, globalSettings?.hiddenProjectScopes, folderArchives || {}] });
    renderDefaultStatus();
    return state.outcome;
  };
  operation().then(outcome => finish(null, outcome), error => {
    if (!error || typeof error !== 'object') error = new Error(String(error));
    if (state.latest === job && !obsolete()) {
      state.reportedErrors.add(error);
      console.warn('[switchboard] project reload failed', error);
      if (!cachedProjects.length || sidebarContent.classList.contains('projects-provisional')) {
        loadingStatus.textContent = 'Could not load projects. Reload to retry.';
        loadingStatus.className = 'active';
        loadingStatus.style.display = '';
      } else {
        loadingStatus.style.display = 'none';
        loadingStatus.className = '';
      }
    }
    finish(error);
  });
  return following;
}

// see .ai/contexts/session-cache.md ("Projects query worker")
async function followProjectsSettlement(outcome) {
  while (loadProjects.state?.latest?.pending) outcome = await loadProjects.state.latest.settlement;
  return loadProjects.state?.outcome?.generation > (outcome?.generation || 0) ? loadProjects.state.outcome : outcome;
}

function observeSessionProjection({ generation, cause, provenance } = {}) {
  try {
    const helper = window.SessionProjectionDiagnostics;
    if (!helper) return;
    const state = observeSessionProjection.state ||= { generation: 0, provenance: {},
      observer: helper.createSessionProjectionDiagnostics({ emit: record => window.api.sessionProjectionChanged?.(record) }) };
    if (generation !== undefined) state.generation = generation;
    if (provenance) {
      state.provenance = provenance;
      state.factsByMember = helper.indexProjectionFacts(provenance);
    }
    const visible = new Set(cachedProjects.flatMap(project => project.sessions.map(row =>
      helper.projectionScope(project.remoteAlias, project.projectPath) + '|' + row.sessionId.toLowerCase())));
    const rows = [];
    for (const project of cachedAllProjects) for (const row of project.sessions) {
      if (row.parentSessionId || row.type === 'terminal') continue;
      const selection = typeof selectBackgroundActivity === 'function' ? selectBackgroundActivity(rowHeadId(row), row) : null;
      const entry = selection?.entry;
      const rowScope = helper.projectionScope(project.remoteAlias, project.projectPath);
      const facts = state.factsByMember?.get(rowScope + '|' + row.sessionId.toLowerCase());
      const foreground = typeof backgroundActivityIsForeground === 'function' && backgroundActivityIsForeground(rowHeadId(row), row, selection);
      const scope = facts?.scope || rowScope;
      const visibleInDefault = visible.has(scope + '|' + row.sessionId.toLowerCase());
      const attaches = typeof backgroundAttachFacts === 'function' ? backgroundAttachFacts(row) : [];
      const attached = attaches.length > 0;
      const inputs = { ...(facts?.inputs || {}), projectsBuildId: state.provenance.buildId ?? facts?.inputs.projectsBuildId ?? null,
        cli: typeof agentsCliAvailable === 'undefined' || !agentsCliAvailable ? 'unavailable' : entry?.listed ? 'included' : 'omitted',
        cliEntryCount: typeof agentsCliEntryCount === 'undefined' ? 0 : agentsCliEntryCount,
        cachedJob: entry?.cachedJob ?? facts?.inputs.cachedJob ?? false, jobState: entry?.state || null,
        jobEvidenceValid: entry?.taskEvidence?.valid === true, jobEvidenceAt: entry?.taskEvidence?.at ?? null,
        descriptors: entry?.descriptorInputs || facts?.inputs.descriptors || [],
        attach: attaches.length === 1 ? attaches[0] : null,
        proof: facts?.inputs.proof || { kind: 'single', rootId: row.sessionId.toLowerCase(), partIds: rowSessionIds(row), valid: true, reason: null },
        filterReason: visibleInDefault ? null : row.archived ? 'archived'
          : state.provenance.removedInputs?.[scope + '|' + (facts?.rootId || row.sessionId.toLowerCase())]?.filterReason || facts?.inputs.filterReason || null };
      rows.push({ scope, rootId: facts?.rootId || row.sessionId.toLowerCase(), sessionId: row.sessionId.toLowerCase(),
        headSessionId: rowHeadId(row).toLowerCase(), memberIds: rowSessionIds(row),
        background: row.bgJobId ? { jobId: row.bgJobId, sessionId: row.bgSessionId || rowHeadId(row) } : null,
        activity: { source: foreground ? 'foreground' : selection?.source || 'none', selection: selection?.selection || 'none',
          jobId: entry?.id || null, valid: entry?.taskEvidence?.valid === true, state: entry?.state || null,
          hosted: entry?.hosted === true, attached, foreground: !!foreground }, visibleInDefault, inputs });
    }
    state.observer.observe({ generation: state.generation, rosterRevision: typeof agentsSnapshotRevision === 'undefined' ? 0 : agentsSnapshotRevision,
      cause: cause || 'projects', rows, removedInputs: state.provenance.removedInputs || {} });
  } catch {}
}

let startupProjectsHandedOver = false;

async function reloadProjects(options) {
  try {
    const outcome = await loadProjects(options);
    if (outcome?.accepted && startupProjectsHandedOver) {
      try { await window.api.triggerActionsReady?.(); }
      catch (error) { console.warn('[switchboard] trigger readiness announcement failed', error); }
    }
    if (outcome?.accepted && options?.restoreRetry) await maybeRetryRestoreWorkingSet(outcome);
    return outcome?.accepted === true;
  } catch (error) {
    return false;
  }
}

// Sidebar rendering (slugId, folderId, buildSlugGroup, renderProjects,
// rebindSidebarEvents, buildSessionItem, startRename) → sidebar.js


async function launchNewSession(project, sessionOptions, restoreSessionId, flags = {}) {
  if (flags.triggerAction && Date.now() >= flags.triggerAction.deadline) return null;
  const sessionId = flags.triggerAction ? flags.triggerAction.tabKey : crypto.randomUUID();
  const projectPath = project.projectPath;
  const session = {
    sessionId,
    summary: 'New session',
    firstPrompt: '',
    projectPath,
    name: flags.triggerAction ? flags.triggerAction.name : null,
    starred: 0,
    archived: 0,
    messageCount: 0,
    modified: new Date().toISOString(),
    created: new Date().toISOString(),
    ...(sessionOptions?.runtime ? { runtime: sessionOptions.runtime, runtimeLabel: sessionOptions.runtimeLabel || null, canLaunch: true } : {}),
  };

  // Track as pending (no .jsonl yet)
  const folder = encodeProjectPath(projectPath);
  const restorable = !(sessionOptions && (sessionOptions.forkFrom || sessionOptions.worktree));
  pendingSessions.set(sessionId, { session, projectPath, folder, ...(restorable ? {} : { restorable: false }) });

  // Inject into cached project data so it appears in sidebar immediately
  sessionMap.set(sessionId, session);
  const createdProjectRows = [];
  for (const projList of [cachedProjects, cachedAllProjects]) {
    let proj = projList.find(p => p.projectPath === projectPath);
    if (!proj) {
      proj = { folder, projectPath, sessions: [] };
      projList.unshift(proj);
      createdProjectRows.push({ projects: projList, project: proj });
    }
    proj.sessions.unshift(session);
  }
  const keepFocus = flags.activate === false;
  const mayShow = () => flags.activate !== false && (flags.activeFrom === undefined || activeSessionId === flags.activeFrom);
  refreshSidebar({ keepFocus });

  const entry = createTerminalEntry(session);
  if (flags.triggerAction) entry.triggerRequestId = flags.triggerAction.requestId;
  if (restoreSessionId) {
    if (restoreInFlight.get(restoreSessionId)?.active) pendingSessions.get(sessionId).openingActive = true;
    restoreInFlight.delete(restoreSessionId);
  }

  // Open terminal in main process with session options
  let result;
  if (flags.triggerAction) beginPtyOpen(sessionId);
  try {
    if (flags.triggerAction && Date.now() >= flags.triggerAction.deadline) return null;
    result = flags.triggerAction
      ? await window.api.openTerminal(sessionId, projectPath, true, sessionOptions || null, entry.initialSize, flags.triggerAction.requestId)
      : await window.api.openTerminal(sessionId, projectPath, true, sessionOptions || null, entry.initialSize);
  } finally {
    delete pendingSessions.get(sessionId)?.openingActive;
    if (flags.triggerAction) settlePtyOpen(sessionId, result);
    if (flags.triggerAction && !result?.ok) {
      destroySession(sessionId);
      pendingSessions.delete(sessionId);
      sessionMap.delete(sessionId);
      for (const projects of [cachedProjects, cachedAllProjects]) {
        for (const project of projects) project.sessions = project.sessions.filter(s => s.sessionId !== sessionId);
      }
      for (const { projects, project } of createdProjectRows) {
        const index = projects.indexOf(project);
        if (index !== -1 && project.sessions.length === 0) projects.splice(index, 1);
      }
      refreshSidebar({ keepFocus });
    }
  }
  if (!result?.ok) {
    if (flags.triggerAction) throw Object.assign(new Error(result?.error || 'session open failed'), { reason: result?.reason || 'session open failed' });
    entry.terminal.write(`\r\nError: ${result?.error || 'The terminal backend is unavailable'}\r\n`);
    entry.closed = true;
    if (mayShow()) showSession(sessionId);
    return null;
  }
  if (flags.triggerAction) entry.triggerGeneration = result.generation;
  syncPtySizeAfterOpen(entry, result);
  if (typeof setSessionMcpState === 'function') setSessionMcpState(sessionId, result.mcpState, result.mcpError);
  setSessionSandboxed(sessionId, result.sandbox);

  if (mayShow()) showSession(sessionId);
  schedulePersistWorkingSet();
  pollActiveSessions();
  return sessionId;
}

// see .ai/contexts/session-cache.md ("Remote hosts — launching a session")
async function launchRemoteSession(project, { cwd, options }) {
  const alias = project.remoteAlias;
  const sessionId = crypto.randomUUID();
  const session = {
    sessionId,
    summary: 'New session',
    firstPrompt: '',
    projectPath: cwd,
    name: null,
    starred: 0,
    archived: 0,
    messageCount: 0,
    modified: new Date().toISOString(),
    created: new Date().toISOString(),
    remoteAlias: alias,
  };

  const folder = alias + '::' + encodeProjectPath(cwd);
  pendingSessions.set(sessionId, { session, projectPath: cwd, folder });
  sessionMap.set(sessionId, session);
  for (const projList of [cachedProjects, cachedAllProjects]) {
    let proj = projList.find(p => p.remoteAlias === alias && p.projectPath === cwd);
    if (!proj) {
      proj = { folder, projectPath: cwd, remoteAlias: alias, sessions: [] };
      projList.unshift(proj);
    }
    proj.sessions.unshift(session);
  }
  refreshSidebar();

  const entry = createTerminalEntry(session);
  const result = await window.api.remoteLaunchSession({ alias, sessionId, cwd, options, initialSize: entry.initialSize });
  if (!result.ok) {
    entry.terminal.write(`\r\nError: ${result.error}\r\n`);
    entry.closed = true;
    showSession(sessionId);
    return;
  }
  syncPtySizeAfterOpen(entry, result);
  showSession(sessionId);
  schedulePersistWorkingSet();
  pollActiveSessions();
}

// Legacy alias
function openNewSession(project) {
  return launchNewSession(project);
}

async function showTerminalHeader(session) {
  const displayName = cleanDisplayName(session.name || session.aiTitle || session.summary);
  terminalHeaderName.textContent = displayName;
  terminalHeaderId.textContent = session.sessionId;
  terminalHeaderSandbox.style.display = sandboxedSessions.get(session.sessionId) ? '' : 'none';
  terminalStopBtn.title = 'Stop session';
  terminalStopBtn.setAttribute('aria-label', terminalStopBtn.title);
  terminalHeader.style.display = '';
  updateTerminalHeader();

  // Show active shell profile
  try {
    const effective = await window.api.getEffectiveSettings(session.projectPath);
    if (activeSessionId !== session.sessionId) return;
    const profileId = effective.shellProfile || SETTING_DEFAULTS.shellProfile;
    if (profileId === 'auto') {
      terminalHeaderShell.style.display = 'none';
    } else {
      const profiles = await window.api.getShellProfiles();
      if (activeSessionId !== session.sessionId) return;
      const profile = profiles.find(p => p.id === profileId);
      terminalHeaderShell.textContent = profile ? profile.name : profileId;
      terminalHeaderShell.style.display = '';
    }
  } catch {
    if (activeSessionId !== session.sessionId) return;
    terminalHeaderShell.style.display = 'none';
  }
}

// Terminal lifecycle (createTerminalEntry, destroySession, showSession, setupDragAndDrop) → terminal-manager.js

const openingSessions = new Map();

// see .ai/contexts/session-state.md ("Opening a session once")
function openSession(session, customOptions, flags = {}) {
  const inFlight = openingSessions.get(session.sessionId);
  const open = { byUser: !flags.automatic, after: null };
  if (inFlight) {
    if (inFlight.byUser || !open.byUser) return inFlight.promise;
    open.after = inFlight.promise.catch(() => {});
  }
  open.promise = openSessionNow(session, customOptions, flags, open).finally(() => {
    for (const [id, o] of openingSessions) if (o === open) openingSessions.delete(id);
    if (open.continuedInFlight) settleContinuedInFlight(open.continuedInFlight);
  });
  openingSessions.set(session.sessionId, open);
  return open.promise;
}

// see docs/session-restore.md ("Restore on click")
function settleContinuedInFlight(item) {
  restoreInFlight.delete(item.sessionId);
  const entry = openSessions.get(item.sessionId);
  if (entry && !entry.closed) return;
  dormantWorkingSet.set(item.sessionId, { item, index: restoreSavedIndex.get(item.sessionId) ?? Number.MAX_SAFE_INTEGER });
  syncDormantRow(item.sessionId);
  schedulePersistWorkingSet();
}

async function openSessionNow(session, customOptions, { automatic = false, fromRestore = false, live, continuationResolved = false, chosenPart, chooseAgain = false, allowBgAttach = false, activate = true, activeFrom, onBlocked, onHold, onOpenError, reattachOnly = false, backgroundRestoreJobId, triggerAction } = {}, open = null) {
  const restoreNoticeSessions = [session];
  let freshLive = false;
  if (!fromRestore && !restoreRunDepth) sessionOpenedOutsideRestore = true;
  if (!automatic) continuationRetryCancelled = true;
  if (open?.after) await open.after;
  if (triggerAction && Date.now() >= triggerAction.deadline) return false;
  const mayShow = () => activate && (activeFrom === undefined || activeSessionId === activeFrom);
  const currentOpenId = () => (triggerAction || customOptions?.type === 'attach'
    ? (openSessions.has(session.sessionId) && !openSessions.get(session.sessionId).closed ? session.sessionId : null)
    : rowOpenId(session));
  let openId = currentOpenId();
  const pending = openId && openingSessions.get(openId);
  if (pending && pending !== open) {
    // see .ai/contexts/session-cache.md ("Restore on click")
    await pending.promise.catch(() => {});
    const settled = currentOpenId();
    if (!settled && (pending.byUser || automatic)) return;
    if (!settled) {
      session = { ...session, sessionId: openId, mergedMemberIds: [] };
      if (open) openingSessions.set(openId, open);
    }
    openId = settled;
  }
  if (openId && !chooseAgain) {
    if (triggerAction?.mode === 'reattach' && ptyGenerations.get(openId) == null) {
      const result = await window.api.openTerminal(openId, triggerAction.project, false, { reattachOnly: true }, openSessions.get(openId).initialSize, triggerAction.requestId);
      if (!result?.ok || result.generation !== triggerAction.generation || Date.now() >= triggerAction.deadline) return false;
      settlePtyOpen(openId, result);
    }
    for (const target of restoreNoticeSessions) clearAppNotice(sessionActionNoticeId('Restore', target));
    if (clearDormantRow(openId)) schedulePersistWorkingSet();
    if (mayShow()) showSession(openId);
    return triggerAction ? { ok: true, generation: ptyGenerations.get(openId) } : undefined;
  }
  // see .ai/contexts/bg-agents.md ("The sidebar")
  if (!automatic && !customOptions && !triggerAction && !reattachOnly && !chooseAgain && /^[0-9a-f]{8}$/i.test(String(session.bgJobId || ''))
    && typeof session.bgSessionId === 'string' && session.bgSessionId.toLowerCase() === String(session.sessionId).toLowerCase()) {
    let current = null;
    try { current = await window.api.getSessionLiveElsewhere(session.sessionId); } catch { current = null; }
    if (current?.kind === 'bg' && typeof current.jobId === 'string' && current.jobId.toLowerCase() === session.bgJobId.toLowerCase()) {
      customOptions = { type: 'attach', jobId: current.jobId, cwd: current.cwd || session.projectPath };
    } else if (live === undefined) live = current;
  }
  const heldEntry = id => dormantWorkingSet.get(id) || skippedWorkingSetEntries.get(id);
  const mayBeHeld = !backgroundRestoreJobId && !reattachOnly && customOptions?.type !== 'attach';
  let backgroundHeld = mayBeHeld && heldEntry(session.sessionId);
  let heldSession = session;
  let chosenOver = null;
  let abandonedHeld = null;
  const partIds = [...new Set([session.sessionId, session.headSessionId, ...(session.mergedMemberIds || [])])].filter(Boolean);
  if (mayBeHeld && !automatic && !triggerAction && chosenPart && chosenPart !== session.sessionId && heldEntry(chosenPart)?.item?.bg === true) {
    abandonedHeld = rowHeadSession(session, chosenPart);
    restoreNoticeSessions.push(abandonedHeld);
  }
  if (mayBeHeld && !automatic && !triggerAction && backgroundHeld?.item?.bg !== true) {
    const heldId = partIds.find(id => id !== chosenPart && heldEntry(id)?.item?.bg === true);
    if (heldId) {
      backgroundHeld = heldEntry(heldId);
      heldSession = rowHeadSession(session, heldId);
    }
  }
  if (backgroundHeld?.item?.bg === true) {
    if (triggerAction) throw Object.assign(new Error('background session is not supported'), { reason: 'background session is not supported' });
    const heldId = heldSession.sessionId;
    skippedWorkingSetEntries.set(heldId, backgroundHeld);
    let refused, choice;
    let background = await prepareBackgroundRestore(heldSession, backgroundHeld.item, { interactive: !automatic,
      ...(!automatic && partIds.length > 1 ? { onRefused: value => { refused = value; } } : {}) });
    if (!background && refused) {
      choice = await chooseRefusedBackground(session, heldId, refused, { choose: question => appChoose(question),
        describe: id => {
          const row = indexedRowOf(id);
          const part = row?.conversationParts?.find(part => part.sessionId === id) || row;
          return { name: cleanDisplayName(part?.name || part?.aiTitle || part?.summary) };
        } });
      if (choice?.background) background = await refused.recover();
      else if (choice) chosenOver = heldSession;
    }
    if (background?.alternativeSessionId) {
      choice = { sessionId: background.alternativeSessionId };
      chosenOver = heldSession;
    }
    if (!background && !chosenOver) return false;
    const target = chosenOver ? choice.sessionId : background.retired ? session.sessionId : heldId;
    if (target !== session.sessionId) {
      session = rowHeadSession(session, target);
      const other = openingSessions.get(target);
      if (open && other && other !== open) await other.promise.catch(() => {});
      if (open) openingSessions.set(target, open);
    }
    if (chosenOver) {
      continuationResolved = true;
      chosenPart = heldId;
      restoreNoticeSessions.push(session, chosenOver);
    } else if (!background.retired) {
      restoreNoticeSessions.push(session);
      live = background.live;
      backgroundRestoreJobId = background.backgroundRestoreJobId;
      onOpenError = background.onOpenError;
      automatic = true;
      allowBgAttach = true;
      continuationResolved = true;
    }
  }
  if (mayBeHeld && !automatic && !triggerAction && !chooseAgain && backgroundHeld?.item?.bg !== true && partIds.length > 1
    && refusedBackgroundPart(session) === session.sessionId) {
    const heldId = session.sessionId, jobId = session.identityJobId;
    let current = null;
    try { current = await window.api.getSessionLiveElsewhere(heldId); } catch { current = null; }
    if (!current) {
      const choice = await chooseRefusedBackground(session, heldId, { jobId, recovery: 'respawn',
        reason: `Job ${jobId} (${session.refusedJobState}) has no running worker` }, { choose: question => appChoose(question),
        describe: id => {
          const row = indexedRowOf(id);
          const part = row?.conversationParts?.find(part => part.sessionId === id) || row;
          return { name: cleanDisplayName(part?.name || part?.aiTitle || part?.summary) };
        } });
      if (!choice) return false;
      if (choice.background) {
        let error;
        try {
          const verb = await window.respawnBackgroundJob(jobId);
          if (verb?.code === 'background-resume-available') { await window.offerBackgroundResume(verb, session, jobId); return false; }
          if (!verb?.ok) error = verb?.error || 'Respawn returned no result';
        } catch (err) { error = err.message || String(err); }
        for (let waited = 0; !error && waited <= 15000; waited += 500) {
          try { current = await window.api.getSessionLiveElsewhere(heldId); } catch { current = null; }
          if (current?.kind === 'bg' && current.jobId === jobId) break;
          current = null;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        if (!current) {
          showSessionActionFailure('Attach background', session, error || `Job ${jobId} was respawned but has no live background descriptor`, 'Check the background session in the Agents view.', undefined,
            { message: `${error ? 'Respawn failed.' : 'The respawned job did not appear.'}\nCheck the job in the Agents view.\nSession: "${sessionActionLabel(session)}".`,
              details: `${sessionActionDescription(session)}\n${error || `Job ${jobId} was respawned but has no live background descriptor`}` });
          return false;
        }
        customOptions = { type: 'attach', jobId, cwd: current.cwd || session.projectPath };
      } else {
        session = rowHeadSession(session, choice.sessionId);
        const other = openingSessions.get(choice.sessionId);
        if (open && other && other !== open) await other.promise.catch(() => {});
        if (open) openingSessions.set(choice.sessionId, open);
        restoreNoticeSessions.push(session);
        continuationResolved = true;
        chosenPart = heldId;
      }
    } else if (live === undefined) live = current;
  }
  let continuationNotice;
  if (!continuationResolved && customOptions?.type !== 'attach' && (chooseAgain || !openSessions.has(session.sessionId) || openSessions.get(session.sessionId).closed)) {
    const originalId = session.sessionId;
    let continuationLive;
    let holdReason = { waitingForIndex: false };
    session = await resolveResumeSession(session, { automatic, api: window.api, chosenOver: chosenPart || heldEntry(session.sessionId)?.item?.chosenPart, confirm: question => appConfirm(question),
      choices: (window._continuationChoices ||= new Map()), rowKey: indexedRowOf(session.sessionId)?.sessionId || session.sessionId, chooseAgain,
      memoryNotify: notice => showAppNotice(notice),
      choose: question => appChoose(question), notify: notice => { continuationNotice = notice; }, resolutions: window._startupResumeResolutions,
      onHold: reason => { holdReason = reason; },
      describe: id => {
        const row = indexedRowOf(id);
        const part = row?.conversationParts?.find(part => part.sessionId === id) || row;
        return { name: cleanDisplayName(part?.name || part?.aiTitle || part?.summary),
          runningHere: row ? !!rowOpenId(row) : !!openSessions.get(id) && !openSessions.get(id).closed };
      }, resolveRow: candidate => {
        const row = indexedRowOf(candidate.sessionId);
        return row ? rowHeadSession(row) : { ...session, sessionId: candidate.sessionId,
          headSessionId: candidate.sessionId, mergedMemberIds: [] };
      }, onLive: found => { continuationLive = found; freshLive = true; } });
    if (!session) {
      onHold?.(holdReason);
      return false;
    }
    restoreNoticeSessions.push(session);
    if (continuationLive !== undefined) live = continuationLive;
    if (session.sessionId !== originalId) {
      live = continuationLive;
      chosenPart = undefined;
      allowBgAttach = true;
      const held = skippedWorkingSetEntries.get(originalId);
      if (held || restoreSavedIndex.has(originalId)) {
        restoreSavedIndex.set(session.sessionId, held?.index ?? restoreSavedIndex.get(originalId));
      }
      if (held) {
        skippedWorkingSetEntries.set(session.sessionId, { ...held, item: { ...held.item, sessionId: session.sessionId } });
      }
      skippedWorkingSetEntries.delete(originalId);
      const inFlight = restoreMode === 'lazy' && restoreInFlight.get(originalId);
      if (inFlight && open) {
        restoreInFlight.delete(originalId);
        open.continuedInFlight = { ...inFlight, sessionId: session.sessionId };
        restoreInFlight.set(session.sessionId, open.continuedInFlight);
      }
      const dormant = dormantWorkingSet.get(originalId);
      if (dormant) {
        dormantWorkingSet.delete(originalId);
        dormantWorkingSet.set(session.sessionId, { ...dormant, item: { ...dormant.item, sessionId: session.sessionId } });
        syncDormantRow(originalId);
      }
      const other = openingSessions.get(session.sessionId);
      if (open && other && other !== open) await other.promise.catch(() => {});
      if (open) openingSessions.set(session.sessionId, open);
    }
  }
  const { sessionId, projectPath } = session;

  // If already open, handle closed-session cleanup or just show it
  const resolvedOpenId = currentOpenId() || sessionId;
  if (openSessions.has(resolvedOpenId)) {
    const entry = openSessions.get(resolvedOpenId);
    if (entry.closed) {
      const held = triggerAction && skippedWorkingSetEntries.get(resolvedOpenId);
      destroySession(resolvedOpenId);
      if (held) skippedWorkingSetEntries.set(resolvedOpenId, held);
    } else {
      for (const target of restoreNoticeSessions) clearAppNotice(sessionActionNoticeId('Restore', target));
      if (clearDormantRow(resolvedOpenId)) schedulePersistWorkingSet();
      if (mayShow()) showSession(resolvedOpenId);
      if (continuationNotice) showAppNotice(continuationNotice);
      return;
    }
  }

  // see .ai/contexts/cli-session-state.md ("Live elsewhere") and .ai/contexts/bg-agents.md ("Attach")
  const verdict = customOptions?.type === 'attach' ? true : await guardResume(session, { automatic, live, freshLive, allowBgAttach, onBlocked, api: window.api, name: cleanDisplayName(session.name || session.aiTitle || session.summary), confirm: question => appConfirm({ ...question }), notify: notice => showAppNotice(notice) });
  if (triggerAction && Date.now() >= triggerAction.deadline) return false;
  if (verdict === false) return false;
  if (backgroundRestoreJobId && (!verdict?.attach || verdict.attach !== backgroundRestoreJobId)) {
    showSessionActionFailure('Restore', session, `Job ${backgroundRestoreJobId} no longer has an attachable background descriptor`, 'Check the background session in the Agents view.');
    onOpenError?.(`Job ${backgroundRestoreJobId} no longer has an attachable background descriptor`);
    return false;
  }
  if (verdict && typeof verdict === 'object' && verdict.attach) {
    customOptions = { type: 'attach', jobId: verdict.attach, cwd: verdict.cwd || projectPath };
  }

  // Create new terminal entry (hidden until showSession)
  const entry = createTerminalEntry(session);
  const chosenOverId = chosenPart || heldEntry(sessionId)?.item?.chosenPart;
  if (chosenOverId) entry.chosenPart = chosenOverId;
  if (triggerAction) entry.triggerRequestId = triggerAction.requestId;

  // Open terminal in main process — see .ai/contexts/session-state.md ("Reopening a plain terminal")
  let resumeOptions = customOptions
    || (session.type === 'terminal' ? { type: 'terminal' } : await resolveDefaultSessionOptions({ projectPath }));
  if (reattachOnly) resumeOptions = { ...resumeOptions, reattachOnly: true };
  if (triggerAction && Date.now() >= triggerAction.deadline) {
    const held = skippedWorkingSetEntries.get(sessionId);
    destroySession(sessionId);
    if (held) skippedWorkingSetEntries.set(sessionId, held);
    return false;
  }
  entry.attach = resumeOptions.type === 'attach';
  entry.attachJobId = entry.attach ? resumeOptions.jobId : null;
  entry.attachCwd = entry.attach ? resumeOptions.cwd || projectPath : null;
  forgetSessionExit(sessionId);
  beginPtyOpen(sessionId);
  let result;
  try {
    result = triggerAction
      ? await window.api.openTerminal(sessionId, projectPath, false, resumeOptions, entry.initialSize, triggerAction.requestId)
      : await window.api.openTerminal(sessionId, projectPath, false, resumeOptions, entry.initialSize);
  } catch (err) {
    if (!automatic && !entry.attach) {
      settlePtyOpen(sessionId, null);
      throw err;
    }
    result = { ok: false, error: err.message || String(err) };
  }
  settlePtyOpen(sessionId, result);
  result ||= { ok: false, error: 'The terminal backend is unavailable or returned no result' };
  if (triggerAction && result.ok) entry.triggerGeneration = result.generation;
  if (result.notLive) {
    const held = triggerAction && skippedWorkingSetEntries.get(sessionId);
    destroySession(sessionId);
    if (held) skippedWorkingSetEntries.set(sessionId, held);
    return false;
  }
  if (!result.ok) {
    if (triggerAction) {
      const held = skippedWorkingSetEntries.get(sessionId);
      destroySession(sessionId);
      if (held) skippedWorkingSetEntries.set(sessionId, held);
      onOpenError?.(result.error, result.reason, result.generation ?? null);
      return false;
    }
    if (automatic || entry.attach) {
      showSessionActionFailure(automatic ? 'Restore' : 'Attach background', session, backgroundRestoreJobId ? `Job ${backgroundRestoreJobId}: ${result.error}` : result.error,
        entry.attach ? 'Check the background session in the Agents view, then open it from the sidebar to retry attaching.'
          : 'Check the transcript and connection, then open the session from the sidebar to retry restoring.', undefined,
        automatic ? {} : { message: `Could not attach to the background session.\nCheck it in the Agents view, then open it from the sidebar to retry attaching.\nSession: "${sessionActionLabel(session)}".`,
          details: `${sessionActionDescription(session)}\n${backgroundRestoreJobId ? `Job ${backgroundRestoreJobId}: ${result.error}` : result.error}` });
      const held = skippedWorkingSetEntries.get(sessionId);
      const index = restoreSavedIndex.get(sessionId) ?? [...openSessions.keys()].indexOf(sessionId);
      onOpenError?.(result.error);
      destroySession(sessionId);
      if (automatic || held) {
        skippedWorkingSetEntries.set(sessionId, {
          item: { sessionId, projectPath, ...held?.item, ...(entry.attach ? { bg: true, attachJobId: entry.attachJobId } : {}) },
          index: held?.index ?? index,
        });
      }
      schedulePersistWorkingSet();
      return false;
    }
    entry.terminal.write(`\r\nError: ${result.error}\r\n`);
    entry.openError = result.error;
    entry.closed = true;
    if (mayShow()) showSession(sessionId);
    return;
  }
  for (const target of restoreNoticeSessions) clearAppNotice(sessionActionNoticeId('Restore', target));
  if (entry.attach) clearAppNotice(sessionActionNoticeId('Attach background', session));
  if (continuationNotice) showAppNotice(continuationNotice);
  if (result.reattached) entry.attach = !!result.attach;
  skippedWorkingSetEntries.delete(sessionId);
  for (const dropped of [abandonedHeld, chosenOver]) if (dropped) {
    const index = skippedWorkingSetEntries.get(dropped.sessionId)?.index;
    if (Number.isFinite(index)) restoreSavedIndex.set(sessionId, index);
    for (const map of [skippedWorkingSetEntries, dormantWorkingSet, restoreInFlight]) map.delete(dropped.sessionId);
  }
  if (allowBgAttach && entry.attach && !backgroundRestoreJobId) {
    skippedWorkingSetEntries.set(sessionId, {
      item: { sessionId, projectPath },
      index: restoreSavedIndex.get(sessionId) ?? Number.MAX_SAFE_INTEGER,
      keepAttached: true,
    });
  }
  clearDormantRow(sessionId);
  syncPtySizeAfterOpen(entry, result);
  if (typeof setSessionMcpState === 'function') setSessionMcpState(sessionId, result.mcpState, result.mcpError);
  setSessionSandboxed(sessionId, result.sandbox);

  if (mayShow()) showSession(sessionId);
  schedulePersistWorkingSet();
  pollActiveSessions();
  if (triggerAction) return { ok: true, generation: result.generation };
}

async function handleTriggerSessionAction(request) {
  if (!request || typeof request !== 'object') return;
  const ack = { requestId: request.requestId, documentEpoch: request.documentEpoch, mode: request.mode,
    requestedSessionId: request.requestedSessionId, tabKey: request.tabKey, generation: null, ok: false };
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const validTabKey = request.mode === 'reattach'
    ? typeof request.tabKey === 'string' && request.tabKey.length > 0 : uuid.test(request.tabKey);
  let backendGeneration = null;
  const check = () => {
    if (Date.now() >= request.deadline) throw Object.assign(new Error('session action timed out'), { reason: 'session action timed out' });
  };
  try {
    if (!uuid.test(request.requestId) || !uuid.test(request.documentEpoch) || !validTabKey
      || !['new', 'resume', 'reattach'].includes(request.mode) || !Number.isFinite(request.deadline)
      || typeof request.project !== 'string' || !request.project
      || (request.mode === 'new' ? request.requestedSessionId !== null || typeof request.name !== 'string' || !request.name.trim()
        : !uuid.test(request.requestedSessionId)) || (request.mode === 'resume' && request.tabKey !== request.requestedSessionId)) {
      throw new Error('invalid session action');
    }
    check();
    if (request.mode === 'new') {
      const project = { projectPath: request.project };
      const options = await resolveDefaultSessionOptions(project);
      check();
      const result = await launchNewSession(project, options, null, { activate: false, triggerAction: request });
      if (result !== request.tabKey) throw new Error('session open failed');
    } else {
      const session = { ...request.session, sessionId: request.tabKey, headSessionId: request.tabKey,
        mergedMemberIds: [], projectPath: request.project };
      let blocked;
      const result = await openSession(session, null, { automatic: true, activate: false, continuationResolved: true,
        allowBgAttach: false, reattachOnly: request.mode === 'reattach', triggerAction: request,
        onOpenError: (error, reason, generation) => { backendGeneration = generation; blocked = { error, reason: reason || 'session open failed' }; },
        onBlocked: value => { blocked = value; } });
      if (blocked) throw Object.assign(new Error(blocked.error || blocked.reason || 'session live elsewhere'), { reason: blocked.reason || 'session live elsewhere' });
      if (result === false || result === null) throw new Error('session open failed');
    }
    check();
    const entry = openSessions.get(request.tabKey);
    const generation = ptyGenerations.get(request.tabKey);
    if (!entry || entry.closed || entry.openError || generation == null
      || (request.mode === 'reattach' && generation !== request.generation)) throw new Error('session open failed');
    ack.generation = generation;
    if (gridViewActive && !gridCards.has(request.tabKey)) {
      wrapInGridCard(request.tabKey);
      updateGridColumns();
      gridViewerCount.textContent = gridCards.size + ' session' + (gridCards.size === 1 ? '' : 's');
    }
    schedulePersistWorkingSet();
    ack.ok = true;
  } catch (error) {
    const entry = openSessions.get(request.tabKey);
    if (entry?.triggerRequestId === request.requestId && Number.isInteger(entry.triggerGeneration)) backendGeneration = entry.triggerGeneration;
    ack.generation = request.mode === 'reattach' ? request.generation
      : backendGeneration !== undefined ? backendGeneration : ptyGenerations.get(request.tabKey) ?? null;
    ack.reason = error.reason || 'session open failed';
    ack.error = error.message;
  }
  window.api.triggerSessionActionResult(ack);
}

// --- Terminal geometry re-sync ---
// All three listeners funnel into refitOpenTerminals() (terminal-manager.js),
// which only sends a resize to the PTY when the measured size actually changed.
// No polling: these are pure event handlers and cost nothing while idle.

// Window resize — the historical hook (window drag, sidebar drag, maximise).
window.addEventListener('resize', scheduleOpenTerminalsRefit);

// Safety net for the geometry changes that fire no 'resize' on this window:
// returning from sleep, the window being moved to a screen with a different
// DPI, or the renderer being un-hidden after Chromium throttled it. Each one
// used to leave xterm and the PTY disagreeing on the width until the user
// happened to resize the window or switch session.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refitOpenTerminals({ fitOffscreen: true });
});
window.addEventListener('focus', () => refitOpenTerminals({ fitOffscreen: true }));

// --- Tab switching ---
document.querySelectorAll('.sidebar-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const tabName = tab.dataset.tab;
    if (tabName === 'schedules' && !window.schedulesTabEnabled) return;
    if (tabName === activeTab) return;
    searchGeneration++;
    activeTab = tabName;
    document.getElementById('schedules-content').style.display = tabName === 'schedules' ? '' : 'none';
    setSchedulesVisible(tabName === 'schedules');
    document.querySelectorAll('.sidebar-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));

    // Clear search on tab switch
    searchInput.value = '';
    searchBar.classList.remove('has-query');
    endSessionSearch();

    // Hide all sidebar content areas
    sidebarContent.style.display = 'none';
    statsContent.style.display = 'none';
    memoryContent.style.display = 'none';
    sessionFilters.style.display = 'none';
    searchBar.style.display = 'none';

    if (tabName === 'sessions') {
      sessionFilters.style.display = '';
      searchBar.style.display = '';
      searchInput.placeholder = 'Search sessions...';
      sidebarContent.style.display = '';
      // Restore terminal area
      hideAllViewers();
      if (gridViewActive) {
        // Grid is still set up — just re-show it and refit
        placeholder.style.display = 'none';
        terminalHeader.style.display = 'none';
        gridViewer.style.display = 'block';
        refitOpenTerminals();
      } else if (activeSessionId && openSessions.has(activeSessionId)) {
        showSession(activeSessionId);
      } else {
        placeholder.style.display = '';
      }
      // Catch up on changes that happened while on another tab
      if (projectsChangedWhileAway) {
        projectsChangedWhileAway = false;
        reloadProjects({ restoreRetry: true }).catch(error => console.warn('[switchboard] restore retry failed', error));
      }
    } else if (tabName === 'stats') {
      statsContent.style.display = '';
      // Immediately show stats viewer in main area
      placeholder.style.display = 'none';
      terminalArea.style.display = 'none';
      memoryViewer.style.display = 'none';
      settingsViewer.style.display = 'none';
      if (typeof hideAgentsView === 'function') hideAgentsView({ restore: false });
      statsViewer.style.display = 'flex';
      loadStats();
    } else if (tabName === 'memory') {
      searchBar.style.display = '';
      searchInput.placeholder = 'Search agent files...';
      memoryContent.style.display = '';
      loadMemories();
    }
  });
});

// Grid view → grid-view.js
// Initialize grid observers now that DOM refs are ready
initGridObservers();
initGridGroupToggle();
initAgentsView();

// JSONL viewer (renderJsonlText, formatDuration, makeCollapsible, renderJsonlEntry, showJsonlViewer) → jsonl-viewer.js

// Stats view (loadStats, buildUsageSection, buildDailyBarChart, buildHeatmap, calculateStreak, buildStatsSummary) → stats-view.js

// see .ai/contexts/viewer-panel.md


// Dialogs (resolveDefaultSessionOptions, forkSession, showNewSessionPopover,
// showNewSessionDialog, showResumeSessionDialog, showAddProjectDialog, launchTerminalSession) → dialogs.js


// --- Sidebar toggle ---
{
  const sidebar = document.getElementById('sidebar');
  const collapseBtn = document.getElementById('sidebar-collapse-btn');
  const expandBtn = document.getElementById('sidebar-expand-btn');

  collapseBtn.addEventListener('click', () => sidebar.classList.add('collapsed'));
  expandBtn.addEventListener('click', () => sidebar.classList.remove('collapsed'));
}

// --- Sidebar resize ---
{
  const sidebar = document.getElementById('sidebar');
  const handle = document.getElementById('sidebar-resize-handle');
  let dragging = false;

  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const width = Math.min(600, Math.max(200, e.clientX));
    sidebar.style.width = width + 'px';
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    // Refit active terminal
    if (!gridViewActive && activeSessionId && openSessions.has(activeSessionId)) {
      const entry = openSessions.get(activeSessionId);
      safeFit(entry);
    }
    // Save sidebar width to settings
    const width = parseInt(sidebar.style.width);
    if (width) {
      void saveGlobalSettings({ sidebarWidth: width }).catch(() => {});
    }
  });
}

function handleGlobalShortcut(e) {
  if (e._handled || e.type !== 'keydown') return;
  if (hasOpenModal()) return;
  if (typeof handleFocusShortcut === 'function' && handleFocusShortcut(e)) return;
  if (matchShortcut('agentsToggle', e, isMac, appShortcuts)) {
    e.preventDefault();
    toggleAgentsView();
    return;
  }
  if (matchShortcut('gridToggle', e, isMac, appShortcuts)) {
    e.preventDefault();
    toggleGridView();
    return;
  }
  if (isSessionNavKey(e)) {
    handleSessionNavKey(e);
    return;
  }
  if (typeof handleToolShortcut === 'function') handleToolShortcut(e);
}

// --- Grid view toggle button (next to resort button in sidebar filters) ---
{
  const gridToggleBtn = document.createElement('button');
  gridToggleBtn.id = 'grid-toggle-btn';
  gridToggleBtn.title = 'Session overview';
  gridToggleBtn.innerHTML = '<svg width="14" height="14" stroke="currentColor" fill="none" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>';
  gridToggleBtn.addEventListener('click', toggleGridView);
  // Insert next to the resort button
  resortBtn.parentElement.insertBefore(gridToggleBtn, resortBtn);

  const agentsToggleBtn = document.createElement('button');
  agentsToggleBtn.id = 'agents-toggle-btn';
  agentsToggleBtn.title = 'Background agents';
  agentsToggleBtn.innerHTML = '<svg width="14" height="14" stroke="currentColor" fill="none" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"></circle><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"></path></svg>';
  agentsToggleBtn.addEventListener('click', toggleAgentsView);
  resortBtn.parentElement.insertBefore(agentsToggleBtn, resortBtn);

  // Global keyboard shortcuts (covers non-terminal focus)
  // When a terminal is focused, xterm's customKeyEventHandler fires first and sets
  // e._handled to prevent the document listener from double-firing the same action.
  document.addEventListener('keydown', handleGlobalShortcut);
}

// Warm up xterm.js renderer so first terminal open is fast
setTimeout(() => {
  const warmEl = document.createElement('div');
  warmEl.style.cssText = 'position:absolute;left:-9999px;width:400px;height:200px;';
  document.body.appendChild(warmEl);
  const warmTerm = new Terminal({ cols: 80, rows: 10 });
  const warmFit = new FitAddon.FitAddon();
  warmTerm.loadAddon(warmFit);
  warmTerm.open(warmEl);
  warmTerm.write(' ');
  requestAnimationFrame(() => {
    warmTerm.dispose();
    warmEl.remove();
  });
}, 100);


// --- Init: restore settings ---
(async () => {
  window.api.onSchedulesTabMigrated?.(async () => {
    const latest = await window.api.getSetting('global');
    const enabled = latest?.schedulesTab ?? SETTING_DEFAULTS.schedulesTab;
    window._applySchedulesTab(enabled);
    window._syncUntouchedGlobalToggle?.('sv-schedules-tab', enabled);
  });
  const global = await window.api.getSetting('global');
  if (global) {
    if (global.sidebarWidth) {
      document.getElementById('sidebar').style.width = global.sidebarWidth + 'px';
    }
    if (global.visibleSessionCount) {
      visibleSessionCount = global.visibleSessionCount;
    }
    if (global.sessionMaxAgeDays) {
      sessionMaxAgeDays = global.sessionMaxAgeDays;
    }
    if (global.terminalTheme && TERMINAL_THEMES[global.terminalTheme]) {
      currentThemeName = global.terminalTheme;
      TERMINAL_THEME = getTerminalTheme();
    }
    terminalRightClickMode = global.terminalRightClick || SETTING_DEFAULTS.terminalRightClick;
    if (global.shortcuts) setAppShortcuts(global.shortcuts);
  }
  window._applySchedulesTab(global?.schedulesTab ?? SETTING_DEFAULTS.schedulesTab);
})();

// Let the settings panel push updated key bindings live (no restart needed).
window._applyShortcuts = (stored) => setAppShortcuts(stored);

// see .ai/contexts/cli-session-state.md ("Conversation continuations")
async function restoreStartupSessions({ projectsLoaded = true } = {}) {
  if (!projectsLoaded) return;
  window._startupResumeResolutions = new Map();
  try {
    try {
      window._continuationChoices = new Map(Object.entries(await window.api.getSettingsByPrefix('continuationChoice:')));
    } catch { window._continuationChoices = new Map(); }
    if (localStorage.getItem('gridViewActive') === '1') showGridView();
    await reopenActiveSessionAfterReload();
    await restoreWorkingSet();
    restoreAgentsViewAtStartup();
  } finally { window._startupResumeResolutions = null; }
}

// see .ai/contexts/ipc-bridge.md ("Last known projects")
async function paintLastKnownProjects() {
  let last = null;
  try { last = await window.api.getLastKnownProjects?.(); }
  catch (error) { console.warn('[switchboard] last known projects unavailable', error); }
  if (!last || !Array.isArray(last.defaultProjects) || !Array.isArray(last.allProjects)) return false;
  if (loadProjects.state?.committed || cachedProjects.length || cachedAllProjects.length) return false;
  if (!paintLastKnownProjects.guarded) {
    paintLastKnownProjects.guarded = true;
    const inert = event => {
      if (!sidebarContent.classList.contains('projects-provisional')) return;
      if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
      event.stopPropagation();
      event.preventDefault();
    };
    for (const type of ['click', 'auxclick', 'dblclick', 'contextmenu', 'keydown']) sidebarContent.addEventListener(type, inert, true);
  }
  sidebarContent.classList.add('projects-provisional');
  cachedProjects = last.defaultProjects;
  cachedAllProjects = last.allProjects;
  dedup([...cachedAllProjects, ...cachedProjects]);
  if (cachedProjects.length > 0 && loadProjects.state?.latest?.pending) {
    loadingStatus.style.display = 'none';
    loadingStatus.className = '';
    loadingStatus.textContent = '';
  }
  refreshSidebar({ resort: true });
  return true;
}

// see .ai/contexts/session-cache.md ("Projects query worker")
async function loadStartupProjects() {
  if (typeof paintLastKnownProjects === 'function') paintLastKnownProjects().catch(error => console.warn('[switchboard] last known projects paint failed', error));
  let loaded = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await loadProjects(); loaded = true; break; }
    catch (error) {
      if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] startup project load failed', error);
    }
  }
  try {
    await restoreStartupSessions({ projectsLoaded: loaded });
    if (loaded) await window.api.triggerActionsReady?.();
  }
  catch (error) { console.warn('[switchboard] startup restore failed', error); }
  if (loaded) startupProjectsHandedOver = true;
  if (!loaded) {
    const retry = async remaining => {
      if (await reloadProjects()) {
        try { await restoreStartupSessions(); await window.api.triggerActionsReady?.(); }
        catch (error) { console.warn('[switchboard] startup restore failed', error); }
        startupProjectsHandedOver = true;
        return;
      }
      if (remaining > 1) setTimeout(() => retry(remaining - 1), 1000);
      else startupProjectsHandedOver = true;
    };
    setTimeout(() => retry(3), 1000);
  }
}

window.api.onTriggerSessionAction(handleTriggerSessionAction);
window.api.onProjectDeleteRecovery(reconcileProjectDeletions);
loadStartupProjects();

// Live-reload sidebar when filesystem changes are detected
let projectsChangedTimer = null;
let projectsChangedWhileAway = false;
window.api.onProjectsChanged(payload => {
  if (activeTab === 'schedules' && payload?.cause?.some(cause => ['archive', 'project-added', 'project-deleted', 'project-remap', 'worktree-deleted', 'watcher', 'session-exit', 'session-attach'].includes(cause))) queueSchedulesReload();
  // Debounce to avoid rapid re-renders during bulk changes
  if (projectsChangedTimer) clearTimeout(projectsChangedTimer);
  const archivedPage = document.getElementById('settings-page-archived');
  const archivedVisible = archivedPage && !archivedPage.hidden && document.getElementById('settings-viewer')?.style.display !== 'none';
  if (activeTab !== 'sessions' && !archivedVisible) {
    projectsChangedWhileAway = true;
    return;
  }
  // 300ms debounce was visibly flickering while live JSONLs trigger watcher
  // flushes every ~500ms; with the main-side notify throttle (1.5s) too the
  // sidebar redraws at most ~1×/sec.
  projectsChangedTimer = setTimeout(() => {
    projectsChangedTimer = null;
    reloadProjects({ restoreRetry: true }).catch(error => console.warn('[switchboard] restore retry failed', error));
  }, 900);
});

// Status bar
let activityTimer = null;

function renderDefaultStatus() {
  const totalSessions = cachedAllProjects.reduce((n, p) => n + p.sessions.filter(s => !s.parentSessionId).length, 0);
  const totalProjects = cachedAllProjects.length;
  const running = runningSessionCount();
  const parts = [];
  if (running > 0) parts.push(`${running} open here`);
  parts.push(`${totalSessions} sessions`);
  parts.push(`${totalProjects} projects`);
  statusBarInfo.textContent = parts.join(' \u00b7 ');
}

window.api.onStatusUpdate((text, type) => {
  if (activityTimer) clearTimeout(activityTimer);
  statusBarActivity.textContent = text;
  statusBarActivity.className = type === 'done' ? 'status-done' : '';
  if (!text || type === 'done') {
    activityTimer = setTimeout(() => {
      statusBarActivity.textContent = '';
      statusBarActivity.className = '';
    }, type === 'done' ? 3000 : 0);
  }
});

// --- First-run cold-start indexing banner ---
// A large ~/.claude/projects/ (1GB+, witnessed live) can take many minutes to
// fully index on first launch. Without this, the sidebar showed nothing but a
// bare "Loading…" the whole time — the user force-quit twice believing the
// app had hung. main.js/session-cache.js now stream `indexing-progress`
// events (only emitted when the scan started with an empty cache — see
// populateCacheViaWorker's coldStart capture), which this banner turns into
// an explanatory message with a real dismiss button (in addition to
// auto-hiding once indexing finishes). Warm-start rebuilds (including the
// full re-index that already runs on every startup) never emit these, so the
// banner never flashes outside a genuine first run.
let indexingBannerDismissed = false;
function updateIndexingBanner(payload) {
  if (!payload || !payload.coldStart) return;
  if (payload.done) {
    if (payload.error) {
      // A failed scan used to just hide the banner, leaving the tiny status
      // text as the only trace of the failure. Show it where the user was
      // already looking — even past a dismiss, since "your history didn't
      // finish indexing" is new information, not more of the same progress.
      indexingBannerText.textContent = formatIndexingBannerText(payload);
      indexingBanner.style.display = '';
      indexingBannerDismissed = false;
      return;
    }
    indexingBanner.style.display = 'none';
    indexingBannerDismissed = false; // a future cold-start run gets its own banner
    return;
  }
  if (indexingBannerDismissed) return;
  indexingBannerText.textContent = formatIndexingBannerText(payload);
  indexingBanner.style.display = '';
}
function dismissIndexingBanner() {
  indexingBanner.style.display = 'none';
  indexingBannerDismissed = true;
}
window.api.onIndexingProgress(updateIndexingBanner);
window.api.onIndexingFinished(restoreSessionsAfterIndexing);
document.getElementById('indexing-banner-dismiss').addEventListener('click', dismissIndexingBanner);

// Refocus the active terminal after a fullscreen transition (F11, menu, IPC).
// The transition reflows the window and drops keyboard focus on <body>, so
// without this the user lands in fullscreen unable to type.
window.api.onFullScreenChanged(() => {
  requestAnimationFrame(() => {
    const entry = activeSessionId && openSessions.get(activeSessionId);
    if (entry && !entry.closed && !hasOpenModal()) entry.terminal.focus();
  });
});

// --- Auto-update status + toast ---
const statusBarUpdater = document.getElementById('status-bar-updater');
let updaterStatusTimer = null;
function setUpdaterStatus(text, duration, options = {}) {
  if (updaterStatusTimer) clearTimeout(updaterStatusTimer);
  statusBarUpdater.textContent = text;
  window.trackUiNotice?.(statusBarUpdater, 'updater', options);
  if (duration) {
    updaterStatusTimer = setTimeout(() => { statusBarUpdater.dataset.uiNoticeDismissReason = 'expired'; statusBarUpdater.textContent = ''; window.trackUiNotice?.(statusBarUpdater, 'updater', options); }, duration);
  }
}
const updaterHandler = (type, data) => {
  switch (type) {
    case 'startup-notice':
      showAppNotice(data);
      break;
    case 'relaunch-required':
      showAppNotice({ id: 'updater-relaunch', kind: 'error', message: data.message,
        dismissible: false, dismissOnAction: false,
        actionLabel: 'Close Switchboard', onAction: () => window.api.updaterClose() });
      break;
    case 'checking':
      setUpdaterStatus('Checking for updates…');
      break;
    case 'update-available':
      setUpdaterStatus(`Downloading v${data.version}…`);
      break;
    case 'update-not-available':
      setUpdaterStatus('Up to date', 3000);
      break;
    case 'download-progress':
      setUpdaterStatus(`Updating… ${Math.round(data.percent)}%`, undefined, { progress: true });
      break;
    case 'update-downloaded': {
      setUpdaterStatus(`v${data.version} ready — restart to update`);
      const dismissed = localStorage.getItem('update-dismissed');
      if (dismissed === data.version) return;
      const toast = document.getElementById('update-toast');
      const msg = document.getElementById('update-toast-msg');
      const notice = (data.releaseName && data.releaseName !== `v${data.version}` && data.releaseName !== data.version) ? `<span class="update-summary">${escapeHtml(data.releaseName)}</span>` : '';
      msg.innerHTML = `New Version Ready<br><span class="update-version">v${data.version}</span> (<a href="https://github.com/devsuitup/switchboard/releases" target="_blank" class="update-notes-link">release notes</a>)${notice}`;
      toast.classList.remove('hidden');
      window.trackUiNotice?.(toast, 'updater');
      document.getElementById('update-restart-btn').onclick = () => window.api.updaterInstall();
      document.getElementById('update-dismiss-btn').onclick = () => {
        toast.classList.add('hidden');
        localStorage.setItem('update-dismissed', data.version);
      };
      break;
    }
    case 'error':
      setUpdaterStatus('Update check failed', 5000, { kind: 'error' });
      break;
  }
};
window.api.onUpdaterEvent(updaterHandler);

// --- Quota gauges in status bar ---
// One bar per limit window the usage API reports — a 5-hour session window, a
// weekly all-models window, and a weekly window per model. Which one bites
// first varies, and the 5-hour is usually the emptiest while resetting within
// the day, so showing a single window would read as "plenty left" while a
// weekly one is the one actually running out. Rows come from the API
// self-describing, so a newly launched model gets a bar without a code change.
const quotaGaugeEl = document.getElementById('status-bar-quota');
let quotaRequest = 0;
let codexQuotaRequest = 0;
let codexQuotaEnabled = true;
let disabledQuotaRuntimes = null;

function quotaWindowLabel(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return 'Usage';
  minutes = Math.round(minutes);
  if (minutes === 10080) return 'Week';
  if (minutes > 1440 && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function shortQuotaLabel(row) {
  const minutes = Object.hasOwn(row, 'windowMinutes') ? row.windowMinutes
    : row.kind === 'session' ? 300 : row.kind?.startsWith('weekly') ? 10080 : null;
  const windowLabel = quotaWindowLabel(minutes);
  if (row.model) return row.kind === 'codex' ? `${row.model} (${windowLabel})` : row.model;
  return windowLabel;
}

function buildQuotaBar(row) {
  const wrap = document.createElement('span');
  wrap.className = 'quota-item';

  const label = document.createElement('span');
  label.className = 'quota-label';
  label.textContent = shortQuotaLabel(row);
  wrap.appendChild(label);

  const track = document.createElement('span');
  track.className = 'quota-track';
  const fill = document.createElement('span');
  const pct = row.percent;
  fill.className = 'quota-fill' + (pct >= 80 ? ' quota-high' : pct >= 60 ? ' quota-mid' : '');
  fill.style.width = Math.min(Math.max(pct, 1), 100) + '%';
  track.appendChild(fill);
  wrap.appendChild(track);

  const pctEl = document.createElement('span');
  pctEl.className = 'quota-pct';
  pctEl.textContent = pct + '%';
  wrap.appendChild(pctEl);

  const runtime = row.kind === 'codex' ? 'Codex' : 'Claude';
  const title = row.label?.startsWith(runtime) ? row.label : `${runtime} · ${row.label}`;
  wrap.title = `${title}: ${pct}%` + (row.reset ? ` \u2014 resets ${row.reset}` : '');
  return wrap;
}

async function refreshQuotaGauge() {
  const request = ++quotaRequest;
  if (disabledQuotaRuntimes === null) {
    try {
      const settings = await window.api.getSetting?.('global');
      if (disabledQuotaRuntimes === null) applyUsageHarnesses(settings?.disabledHarnesses);
    } catch {}
  }
  if (request !== quotaRequest) return;
  const codexRefresh = refreshCodexQuotaGauge();
  try {
    const usage = await window.api.getUsage().catch(() => ({}));
    if (request !== quotaRequest) return;
    // Prefer the API's self-describing rows; fall back to the flat 5-hour keys.
    const rows = Array.isArray(usage?.limits) && usage.limits.length
      ? [...usage.limits]
      : (usage?.session !== undefined
        ? [{ kind: 'session', label: 'Current session', percent: usage.session, reset: usage.sessionReset }]
        : []);
    replaceQuotaRows(rows, 'claude');
  } catch {} finally {
    await codexRefresh;
  }
}

function replaceQuotaRows(rows, runtime) {
  let group = quotaGaugeEl.querySelector(`[data-runtime="${runtime}"]`);
  if (rows.length) {
    if (!group) {
      group = document.createElement('span');
      group.className = 'quota-group';
      group.dataset.runtime = runtime;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', runtime === 'claude' ? 'Claude usage' : 'Codex usage');
      if (runtime === 'claude') quotaGaugeEl.prepend(group);
      else quotaGaugeEl.append(group);
    }
    const label = document.createElement('span');
    label.className = 'quota-group-label';
    label.textContent = runtime === 'claude' ? 'Claude' : 'Codex';
    group.replaceChildren(label, ...rows.map(buildQuotaBar));
  } else group?.remove();
  const disabled = disabledQuotaRuntimes ?? SETTING_DEFAULTS.disabledHarnesses;
  for (const group of quotaGaugeEl.children) group.hidden = disabled.includes(group.dataset.runtime);
  quotaGaugeEl.style.display = [...quotaGaugeEl.children].some(group => !group.hidden) ? '' : 'none';
}

function applyUsageHarnesses(disabled) {
  disabledQuotaRuntimes = Array.isArray(disabled) ? disabled : SETTING_DEFAULTS.disabledHarnesses;
  for (const group of quotaGaugeEl.children) group.hidden = disabledQuotaRuntimes.includes(group.dataset.runtime);
  quotaGaugeEl.style.display = [...quotaGaugeEl.children].some(group => !group.hidden) ? '' : 'none';
}

async function refreshCodexQuotaGauge() {
  const request = ++codexQuotaRequest;
  if (!codexQuotaEnabled) {
    replaceQuotaRows([], 'codex');
    return;
  }
  let usage;
  try { usage = await window.api.getCodexUsage?.(); } catch {}
  if (request !== codexQuotaRequest) return;
  replaceQuotaRows(usage?.limits || [], 'codex');
}

function applyCodexUsage(enabled) {
  codexQuotaEnabled = enabled === true;
  return refreshCodexUsage();
}

function refreshCodexUsage() {
  return Promise.all([
    refreshCodexQuotaGauge(),
    window.refreshCodexStatsUsage?.(codexQuotaEnabled),
  ]);
}
window._applyCodexUsage = applyCodexUsage;
window._applyUsageHarnesses = applyUsageHarnesses;
refreshQuotaGauge();
setInterval(refreshQuotaGauge, 5 * 60 * 1000);
quotaGaugeEl.addEventListener('click', () => {
  document.querySelector('.sidebar-tab[data-tab="stats"]')?.click();
});

// --- Initialize file panel (MCP bridge UI) ---
if (typeof initFilePanel === 'function') initFilePanel();

async function showScheduleSessions(projectPath, slug, sessionIds = []) {
  document.querySelector('.sidebar-tab[data-tab="sessions"]')?.click();
  await loadProjects();
  const ids = new Set(sessionIds);
  const targets = cachedAllProjects.filter(p => !p.remoteAlias
    && (p.projectPath === projectPath || p.sessions.some(s => rowSessionIds(s).some(id => ids.has(id)))));
  const paths = new Set([...targets.map(p => p.projectPath), projectPath]);
  const expanded = getExpandedSlugs();
  let scrolled = false;
  for (const target of paths) {
    const id = 'schedule-' + encodeURIComponent(JSON.stringify(['', target, slug]));
    expanded.add(id);
    const group = document.getElementById(id);
    if (!group) continue;
    group.classList.remove('collapsed');
    group.closest('.project-group')?.classList.remove('collapsed');
    if (!scrolled) group.scrollIntoView?.({ block: 'start' });
    scrolled = true;
  }
  sessionStorage.setItem('expandedSlugs', JSON.stringify([...expanded]));
}

async function openScheduleRun(project, schedule, run) {
  try {
    await showScheduleSessions(project.projectPath, schedule.slug, [run.sessionId]);
    const session = cachedAllProjects.filter(p => !p.remoteAlias).flatMap(p => p.sessions).find(s => rowSessionIds(s).includes(run.sessionId));
    if (!session) throw new Error('The recorded session is no longer in the index');
    await openSession(session);
  } catch (error) {
    showAppNotice({ id: 'OpenScheduleRun:' + run.sessionId, kind: 'error', message: 'Could not open the scheduled run: ' + (error?.message || error) + '. Retry from Sessions.' });
  }
}

document.querySelector('.sidebar-tab[data-tab="schedules"]').innerHTML = ICONS.schedule(18);
