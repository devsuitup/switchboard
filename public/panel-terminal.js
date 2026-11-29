// Panel shell: a terminal region below the right-hand panel's content, running
// in the owning session's own resolved working directory.
// see .ai/contexts/panel-terminal.md

const panelTerminals = new Map(); // ownerSessionId → { panelSessionId, error }
const panelSpawnsInFlight = new Map(); // ownerSessionId → state of its spawn whose openTerminal has not settled
const panelReopenAfterSpawn = new Set(); // owners whose Shell was clicked again mid-close

const PANEL_TERMINAL_ID_PREFIX = 'panel:';
const PANEL_SHELL_ONLY_CLASS = 'shell-only';
const PANEL_TERMINAL_HEIGHT_KEY = 'panelTerminalHeight';
const DEFAULT_PANEL_TERMINAL_HEIGHT = 220;
const MIN_PANEL_TERMINAL_HEIGHT = 80;
const MIN_PANEL_CONTENT_HEIGHT = 120;
const PANEL_TERMINAL_HANDLE_HEIGHT = 5;

let panelTerminalContentEl = null;
let panelTerminalRegionEl = null;
let panelTerminalHandleEl = null;
let panelTerminalMessageEl = null;
let panelTerminalToggleBtn = null;
let panelTerminalOwnerId = null; // the session the panel is currently showing
let panelTerminalDesiredHeight = 0; // the height the user asked for, before any clamp

function panelTerminalSessionId(ownerSessionId) {
  return panelTerminals.get(ownerSessionId)?.panelSessionId || PANEL_TERMINAL_ID_PREFIX + ownerSessionId;
}

function rekeyPanelTerminalState(oldId, newId) {
  const state = panelTerminals.get(oldId);
  if (state) {
    state.ownerSessionId = newId;
    panelTerminals.delete(oldId);
    panelTerminals.set(newId, state);
  }
  const spawning = panelSpawnsInFlight.get(oldId);
  if (spawning) {
    spawning.ownerSessionId = newId;
    panelSpawnsInFlight.delete(oldId);
    panelSpawnsInFlight.set(newId, spawning);
  }
  if (panelReopenAfterSpawn.delete(oldId)) panelReopenAfterSpawn.add(newId);
  if (panelTerminalOwnerId === oldId) panelTerminalOwnerId = newId;
}
window.rekeyPanelTerminalState = rekeyPanelTerminalState;

function isPanelTerminalSessionId(id) {
  return typeof id === 'string' && id.startsWith(PANEL_TERMINAL_ID_PREFIX);
}

// A panel shell is not a session of its own — see .ai/contexts/panel-terminal.md
function countSessionsWithoutPanelShells(sessionIds) {
  let n = 0;
  for (const id of sessionIds) {
    if (!isPanelTerminalSessionId(id)) n++;
  }
  return n;
}

function panelTerminalIsOpen(sessionId) {
  return !!sessionId && panelTerminals.has(sessionId);
}

function panelTerminalOwnerOf(panelSessionId) {
  for (const [ownerId, state] of panelTerminals) {
    if (state.panelSessionId === panelSessionId) return ownerId;
  }
  return null;
}

function isPanelTerminalSession(sessionId) {
  return panelTerminalOwnerOf(sessionId) !== null;
}

function storedPanelTerminalHeight() {
  const stored = parseInt(localStorage.getItem(PANEL_TERMINAL_HEIGHT_KEY), 10);
  return Number.isFinite(stored) ? Math.max(MIN_PANEL_TERMINAL_HEIGHT, stored) : DEFAULT_PANEL_TERMINAL_HEIGHT;
}

function clampPanelTerminalHeight(height, contentHeight) {
  const wanted = Math.max(MIN_PANEL_TERMINAL_HEIGHT, Math.round(height));
  if (!(contentHeight > 0)) return wanted;
  const ceiling = contentHeight - MIN_PANEL_CONTENT_HEIGHT - PANEL_TERMINAL_HANDLE_HEIGHT;
  return Math.min(wanted, Math.max(MIN_PANEL_TERMINAL_HEIGHT, ceiling));
}

// ── Region construction ─────────────────────────────────────────────

function initPanelTerminal(contentEl) {
  if (!contentEl || panelTerminalRegionEl) return;
  panelTerminalContentEl = contentEl;

  panelTerminalHandleEl = document.createElement('div');
  panelTerminalHandleEl.id = 'panel-terminal-handle';
  contentEl.appendChild(panelTerminalHandleEl);

  panelTerminalRegionEl = document.createElement('div');
  panelTerminalRegionEl.id = 'panel-terminal-region';
  contentEl.appendChild(panelTerminalRegionEl);
  panelTerminalDesiredHeight = storedPanelTerminalHeight();
  applyPanelTerminalHeight();

  panelTerminalMessageEl = document.createElement('div');
  panelTerminalMessageEl.id = 'panel-terminal-message';
  panelTerminalMessageEl.style.display = 'none';
  panelTerminalRegionEl.appendChild(panelTerminalMessageEl);

  setupPanelTerminalSplitter();
  addPanelTerminalToggle();
  hidePanelTerminalRegion();
  window.addEventListener('resize', reclampPanelTerminalHeight);
}

// see .ai/contexts/panel-terminal.md ("Layout")
function reclampPanelTerminalHeight() {
  if (!panelTerminalRegionEl || !panelTerminalIsOpen(panelTerminalOwnerId)) return;
  const before = panelTerminalRegionEl.style.height;
  applyPanelTerminalHeight();
  if (panelTerminalRegionEl.style.height !== before) refitPanelTerminal();
}

function addPanelTerminalToggle() {
  panelTerminalToggleBtn = document.getElementById('panel-terminal-toggle-btn');
}

function updatePanelTerminalToggle() {
  setHeaderToggle(panelTerminalToggleBtn, panelTerminalIsOpen(panelTerminalOwnerId));
  if (typeof syncToolBar === 'function') syncToolBar();
}

// ── Height ──────────────────────────────────────────────────────────

function currentPanelTerminalHeight() {
  const styled = parseInt(panelTerminalRegionEl.style.height, 10);
  return Number.isFinite(styled) ? styled : panelTerminalDesiredHeight;
}

// see .ai/contexts/panel-terminal.md ("Layout")
function applyPanelTerminalHeight() {
  const contentHeight = panelTerminalContentEl ? panelTerminalContentEl.clientHeight : 0;
  panelTerminalRegionEl.style.height = clampPanelTerminalHeight(panelTerminalDesiredHeight, contentHeight) + 'px';
}

function setupPanelTerminalSplitter() {
  createSplitter(panelTerminalHandleEl, {
    axis: 'y',
    getSize: () => panelTerminalRegionEl.offsetHeight || currentPanelTerminalHeight(),
    onDrag: (startSize, delta) => {
      panelTerminalDesiredHeight = Math.max(MIN_PANEL_TERMINAL_HEIGHT, Math.round(startSize - delta));
      applyPanelTerminalHeight();
    },
    onCommit: () => {
      localStorage.setItem(PANEL_TERMINAL_HEIGHT_KEY, String(panelTerminalDesiredHeight));
      refitPanelTerminal();
    },
  });
}

// see .ai/contexts/panel-terminal.md ("Layout")
function setPanelTerminalShellOnly(shellOnly) {
  if (!panelTerminalContentEl) return;
  const want = !!shellOnly;
  if (panelTerminalContentEl.classList.contains(PANEL_SHELL_ONLY_CLASS) === want) return;
  panelTerminalContentEl.classList.toggle(PANEL_SHELL_ONLY_CLASS, want);
  refitPanelTerminal();
}

function refitPanelTerminal() {
  const state = panelTerminals.get(panelTerminalOwnerId);
  if (!state) return;
  const entry = openSessions.get(state.panelSessionId);
  if (entry) safeFit(entry);
}

// ── Region visibility ───────────────────────────────────────────────

function showPanelTerminalRegion() {
  panelTerminalRegionEl.classList.add('open');
  panelTerminalHandleEl.classList.add('open');
  applyPanelTerminalHeight();
}

function hidePanelTerminalRegion() {
  panelTerminalRegionEl.classList.remove('open');
  panelTerminalHandleEl.classList.remove('open');
}

function showPanelTerminalMessage(text) {
  showPanelTerminalRegion();
  panelTerminalMessageEl.textContent = text;
  panelTerminalMessageEl.style.display = 'block';
}

function mountPanelTerminal(ownerSessionId) {
  const state = panelTerminals.get(ownerSessionId);
  if (!state) return;
  if (state.error) { showPanelTerminalMessage(state.error); return; }
  const entry = openSessions.get(state.panelSessionId);
  if (!entry) return;
  showPanelTerminalRegion();
  panelTerminalMessageEl.style.display = 'none';
  replayHiddenBuffer(state.panelSessionId);
  restoreTerminalWebgl(state.panelSessionId);
  entry.element.classList.add('visible');
  entry.panelMounted = true;
  fitAndScroll(entry);
}

// see .ai/contexts/panel-terminal.md ("The refusal")
function unmountPanelTerminal(ownerSessionId, state) {
  if (state.error) {
    panelTerminals.delete(ownerSessionId);
    return;
  }
  const entry = openSessions.get(state.panelSessionId);
  if (!entry) return;
  entry.element.classList.remove('visible');
  entry.panelMounted = false;
  suspendTerminalWebgl(state.panelSessionId);
}

// Called by switchPanel: the panel now shows sessionId, or nothing.
function syncPanelTerminal(sessionId) {
  panelTerminalOwnerId = sessionId || null;
  if (!panelTerminalRegionEl) return;
  for (const [ownerId, state] of panelTerminals) {
    if (ownerId !== panelTerminalOwnerId) unmountPanelTerminal(ownerId, state);
  }
  updatePanelTerminalToggle();
  if (!panelTerminalIsOpen(panelTerminalOwnerId)) {
    hidePanelTerminalRegion();
    return;
  }
  // Laid out before anything measures it — see .ai/contexts/panel-terminal.md
  showPanelTerminalRegion();
  mountPanelTerminal(panelTerminalOwnerId);
}

// ── Lifecycle ───────────────────────────────────────────────────────

function togglePanelTerminal(ownerSessionId) {
  if (!ownerSessionId) return;
  if (panelTerminals.has(ownerSessionId)) {
    closePanelTerminal(ownerSessionId);
    return;
  }
  // see .ai/contexts/panel-terminal.md ("Spawn races")
  if (panelSpawnsInFlight.has(ownerSessionId)) {
    if (!panelReopenAfterSpawn.delete(ownerSessionId)) panelReopenAfterSpawn.add(ownerSessionId);
    return;
  }
  return openPanelTerminal(ownerSessionId);
}

async function openPanelTerminal(ownerSessionId) {
  if (!panelTerminalRegionEl || panelTerminals.has(ownerSessionId)) return;
  if (panelSpawnsInFlight.has(ownerSessionId)) return;
  panelReopenAfterSpawn.delete(ownerSessionId);
  const panelSessionId = panelTerminalSessionId(ownerSessionId);
  // see .ai/contexts/panel-terminal.md ("The ordering rule")
  if (openSessions.has(panelSessionId)) destroySession(panelSessionId);

  const state = { panelSessionId, ownerSessionId, error: null };
  panelTerminals.set(ownerSessionId, state);
  resyncPanelFor(ownerSessionId);

  const owner = (typeof sessionMap !== 'undefined' && sessionMap.get(ownerSessionId)) || null;
  const projectPath = owner ? owner.projectPath : null;
  const session = { sessionId: panelSessionId, projectPath, summary: 'Shell', type: 'terminal' };
  const entry = createTerminalEntry(session, { mount: panelTerminalRegionEl, panel: true });
  mountPanelTerminal(ownerSessionId);

  panelSpawnsInFlight.set(ownerSessionId, state);
  let result;
  try {
    result = await window.api.openTerminal(
      panelSessionId, projectPath, true, { type: 'terminal', panelFor: ownerSessionId }, entry.initialSize,
    );
  } finally {
    ownerSessionId = state.ownerSessionId;
    panelSpawnsInFlight.delete(ownerSessionId);
  }
  if (panelTerminals.get(ownerSessionId) !== state) {
    // Closed while spawning: the PTY exists now, so stop it now.
    if (result && result.ok) stopPanelShell(panelSessionId);
    else if (openSessions.has(panelSessionId)) destroySession(panelSessionId);
    if (panelReopenAfterSpawn.delete(ownerSessionId) && panelTerminalOwnerId === ownerSessionId) {
      return openPanelTerminal(ownerSessionId);
    }
    return;
  }
  if (!result || !result.ok) {
    showPanelTerminalRefusal(ownerSessionId, (result && result.error) || 'could not start a shell for this session');
    return;
  }
  syncPtySizeAfterOpen(entry);
  if (typeof pollActiveSessions === 'function') pollActiveSessions();
  if (panelTerminalOwnerId === ownerSessionId) mountPanelTerminal(ownerSessionId);
}

// see .ai/contexts/panel-terminal.md ("The refusal")
function showPanelTerminalRefusal(ownerSessionId, message) {
  destroySession(panelTerminalSessionId(ownerSessionId));
  if (panelTerminalOwnerId !== ownerSessionId) return;
  panelTerminals.set(ownerSessionId, { panelSessionId: panelTerminalSessionId(ownerSessionId), error: message });
  resyncPanelFor(ownerSessionId);
}

function closePanelTerminal(ownerSessionId) {
  const state = panelTerminals.get(ownerSessionId);
  if (!state) return;
  panelTerminals.delete(ownerSessionId);
  stopPanelShell(state.panelSessionId);
  resyncPanel();
}

// Called from destroySession, with either an owner id or a panel shell's own id.
function destroyPanelTerminalFor(sessionId) {
  const ownerOfPanel = panelTerminalOwnerOf(sessionId);
  if (ownerOfPanel) {
    panelTerminals.delete(ownerOfPanel);
    stopPanelShell(sessionId, { alreadyDestroying: true });
    resyncPanel();
    return;
  }
  const state = panelTerminals.get(sessionId);
  if (!state) return;
  panelTerminals.delete(sessionId);
  stopPanelShell(state.panelSessionId);
  resyncPanel();
}

// switchPanel re-decides whether the panel itself stays open.
function resyncPanel() {
  resyncPanelFor(panelTerminalOwnerId);
}

function resyncPanelFor(sessionId) {
  if (typeof switchPanel === 'function') switchPanel(sessionId);
  else syncPanelTerminal(sessionId);
}

// see .ai/contexts/panel-terminal.md ("Lifecycle")
function notePanelTerminalExit(panelSessionId, exitCode, signal, stopped) {
  const entry = openSessions.get(panelSessionId);
  if (!entry) return;
  entry.closed = true;
  const exit = { exitCode, signal: signal || null, stopped: !!stopped };
  try {
    entry.terminal.write(`\r\n${exitBannerColour(exit)}── shell ${exitBannerPhrase(exit)} — toggle Shell off and on for a new one ──\x1b[0m\r\n`);
  } catch {}
}

function stopPanelShell(panelSessionId, opts = {}) {
  try { Promise.resolve(window.api.stopSession(panelSessionId)).catch(() => {}); } catch {}
  if (!opts.alreadyDestroying && openSessions.has(panelSessionId)) destroySession(panelSessionId);
}
