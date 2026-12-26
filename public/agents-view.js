// see .ai/contexts/bg-agents.md

const AGENTS_RECONCILE_MS = 30000;
const bgAgentSessionIds = new Set();
const bgActivityEntries = new Map();
const bgEntriesBySession = new Map();
const bgActivityUpdatedAt = new Map();
let agentsSnapshotRevision = 0;
let agentsViewActive = false;
let agentsRoster = [];
let agentsDaemonReachable = true;
let agentsCliAvailable = false;
let agentsCliEntryCount = 0;
let agentsSelectedKey = null;
let agentsShowFinished = true;
let agentsGroupBy = 'state';
let agentsGroupWorktrees = true;
const AGENTS_COLLAPSE_MAX = 200;
let agentsCollapsedGroups = new Set();
let agentsReconcileTimer = null;
let agentsOpenAtStartup = false;
const agentsPendingVerbs = new Set();
const agentsInFlightVerbs = new Set();
const agentsVerbErrors = new Map();

function agentsEscapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function agentsEntryKey(entry) {
  return entry.id ? 'bg:' + entry.id : 'int:' + entry.sessionId;
}

function agentDisplayName(entry) {
  const session = typeof sessionMap !== 'undefined' && sessionMap.get(entry.sessionId);
  const continuation = session?.bgSessionId === entry.sessionId && session?.mergedMemberIds?.length > 0;
  if (entry.nameSource !== 'collision' && !continuation && entry.name) return entry.name;
  return session?.name || session?.aiTitle || session?.summary
    || (entry.nameSource !== 'collision' && entry.name) || entry.sessionId || entry.id || '';
}

function agentJobIsLive(entry) {
  return entry.kind === 'background' && entry.hosted === true && !entry.stale;
}

function agentIsLive(entry) {
  return entry.kind === 'interactive' || agentJobIsLive(entry);
}

function sortAgentEntries(entries) {
  return entries.slice().sort((a, b) => {
    const rank = (e) => (agentIsLive(e) ? 0 : 1);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    const sa = Number.isFinite(a.startedAt) ? a.startedAt : -Infinity;
    const sb = Number.isFinite(b.startedAt) ? b.startedAt : -Infinity;
    return sb - sa;
  });
}

const AGENTS_GROUP_MODES = ['none', 'state', 'project'];
const AGENT_STATE_META = {
  working: { emoji: '⚙️', label: 'Active' },
  blocked: { emoji: '✋', label: 'Blocked' },
  idle: { emoji: '💤', label: 'Idle' },
  running: { emoji: '💤', label: 'Idle' },
  done: { emoji: '✅', label: 'Done' },
  stopped: { emoji: '⏹️', label: 'Stopped' },
  failed: { emoji: '❌', label: 'Failed' },
  external: { emoji: '🖥️', label: 'External' },
  unknown: { emoji: '❓', label: 'Unknown' },
  stale: { emoji: '⌛', label: 'Stale' },
};

function normalizeAgentsGroupBy(value) {
  return AGENTS_GROUP_MODES.includes(value) ? value : 'state';
}

function agentStateGroupKey(entry) {
  if (entry.kind === 'interactive') return 'external';
  if (entry.stale) return 'stale';
  if (['working', 'blocked', 'running'].includes(entry.state) && !agentJobIsLive(entry)) return 'unknown';
  if (agentJobIsLive(entry) && entry.status === 'busy') {
    const snapshot = typeof storedActivitySnapshot === 'function' ? storedActivitySnapshot(entry.sessionId)
      : typeof taskActivitySnapshot === 'function' ? taskActivitySnapshot(entry.sessionId, {}) : null;
    if ((snapshot?.headTurn ?? 'unknown') !== 'closed') return 'working';
  }
  if (agentJobIsLive(entry) && ['done', 'running'].includes(entry.state) && entry.status === 'waiting') return 'working';
  if (['done', 'running'].includes(entry.state) && agentJobIsLive(entry)) return 'idle';
  const known = entry.state && entry.state !== 'external' && entry.state !== 'unknown' && Object.hasOwn(AGENT_STATE_META, entry.state);
  return known ? entry.state : 'unknown';
}

function agentStateMeta(entry) {
  const key = agentStateGroupKey(entry);
  return { key, ...AGENT_STATE_META[key] };
}

function agentPathSegments(cwd) {
  return String(cwd).split(/[\\/]+/).filter(Boolean);
}

function bucketAgentsByPath(entries, keyOf) {
  const buckets = new Map();
  for (const entry of entries) {
    const key = keyOf(entry) || '';
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(entry);
  }
  return [...buckets].map(([key, list]) => {
    const segs = agentPathSegments(key);
    return { key, segs, label: segs[segs.length - 1] || key, title: key, entries: list };
  });
}

function disambiguatePathLabels(groups, eligible) {
  const relabel = (pick) => {
    const counts = new Map();
    for (const g of groups) if (eligible(g)) counts.set(g.label, (counts.get(g.label) || 0) + 1);
    for (const g of groups) if (eligible(g) && counts.get(g.label) > 1) g.label = pick(g);
  };
  relabel((g) => (g.segs.length > 1 ? `${g.segs[g.segs.length - 1]} (${g.segs[g.segs.length - 2]})` : g.key));
  relabel((g) => g.key);
}

function agentLiveRank(group) {
  return group.entries.some(agentIsLive) ? 0 : 1;
}

function agentsByLabel(a, b) {
  return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
}

function groupAgentsByWorktree(projectKey, entries) {
  const groups = bucketAgentsByPath(entries, e => e.worktreeRoot || e.cwd);
  for (const g of groups) g.main = !!projectKey && g.key === projectKey;
  for (const g of groups) if (g.main) g.label = 'main';
  disambiguatePathLabels(groups, g => !g.main);
  groups.sort((a, b) => agentLiveRank(a) - agentLiveRank(b) || Number(b.main) - Number(a.main) || agentsByLabel(a, b));
  return groups.map(({ key, label, title, entries: list }) => ({ key, label, title, entries: list }));
}

function groupAgentsByProject(entries, worktrees) {
  const groups = bucketAgentsByPath(entries, e => e.projectRoot || e.cwd);
  for (const g of groups) if (!g.key) g.label = 'No project';
  disambiguatePathLabels(groups, g => !!g.key);
  groups.sort((a, b) => agentLiveRank(a) - agentLiveRank(b) || Number(!a.key) - Number(!b.key) || agentsByLabel(a, b));
  return groups.map(({ key, label, title, entries: list }) => {
    const group = { key, label, title, entries: list };
    if (worktrees && key) {
      const children = groupAgentsByWorktree(key, list);
      if (children.length > 1) group.children = children;
    }
    return group;
  });
}

function groupAgentEntries(entries, mode, opts = {}) {
  if (!entries.length) return [];
  const m = normalizeAgentsGroupBy(mode);
  if (m === 'none') return [{ key: '', label: '', title: '', entries: entries.slice() }];
  if (m === 'project') return groupAgentsByProject(entries, !!opts.worktrees);
  return Object.entries(AGENT_STATE_META)
    .map(([key, meta]) => ({ key, label: meta.label, emoji: meta.emoji, title: '', entries: entries.filter(e => agentStateGroupKey(e) === key) }))
    .filter(g => g.entries.length);
}

function agentRowIcon(entry) {
  const row = { ...(typeof localActivityRow === 'function' && localActivityRow(entry.sessionId)),
    sessionId: entry.sessionId, headSessionId: entry.sessionId, bgJobId: entry.id, bgSessionId: entry.sessionId };
  const selection = selectBackgroundActivity(entry.sessionId, row);
  const stored = typeof storedActivitySnapshot === 'function' ? storedActivitySnapshot(entry.sessionId, row, selection) : {};
  const foreground = entry.kind === 'background' && backgroundActivityIsForeground(entry.sessionId, row, selection);
  const live = foreground ? stored.liveness === 'alive'
    || typeof activePtyIds !== 'undefined' && activePtyIds.has(entry.sessionId) : agentIsLive(entry);
  const ports = foreground ? stored : {
    ...stored,
    liveness: live ? 'alive' : 'dead',
    attention: entry.kind === 'interactive' ? live && entry.status === 'waiting' : stored.attention,
    waitingForInput: live && (!(typeof activePtyIds !== 'undefined' && activePtyIds.has(entry.sessionId)) || !!stored.waitingForInput),
    stale: !live,
    promptHint: entry.kind === 'interactive' && entry.status === 'idle' || stored.promptHint,
    idleHintAt: entry.kind === 'interactive' && entry.status === 'idle' && Number.isFinite(entry.statusUpdatedAt)
      ? Math.max(stored.idleHintAt ?? -Infinity, entry.statusUpdatedAt) : stored.idleHintAt,
  };
  let snapshot = typeof taskActivitySnapshot === 'function' ? taskActivitySnapshot(entry.sessionId, ports, row, selection) : { ...ports, headTurn: 'unknown' };
  if (entry.kind === 'background' && !foreground) snapshot = projectBackgroundActivity(entry, snapshot);
  const icon = renderSessionIcon(snapshot);
  const title = entry.kind === 'background' && agentStateGroupKey(entry) === 'blocked'
    ? entry.sessionId && backgroundActivityLabel(entry.sessionId, snapshot, row, selection)?.title || `${icon.title} · job blocked` : icon.title;
  return { slotClass: icon.slotClasses[0], live, glyph: icon.glyph, title };
}

function backgroundAttachFacts(row, { headOnly = false } = {}) {
  const lower = id => String(id || '').toLowerCase();
  const members = new Set([row.sessionId, ...(row.mergedMemberIds || []), row.headSessionId].filter(Boolean).map(lower));
  const head = lower(row.headSessionId || row.sessionId);
  const facts = new Map();
  if (typeof openSessions !== 'undefined') for (const [id, open] of openSessions) {
    const target = lower(open.realSessionId || id);
    if (!open.attach || open.exited || open.closed || open.session?.remoteAlias || !members.has(target) || headOnly && target !== head) continue;
    const projectPath = open.session?.projectPath || open.projectPath || open.cwd;
    if (row.remoteAlias || !row.projectPath || !projectPath || row.projectPath !== projectPath) continue;
    const projected = lower(row.attachSessionId) === target && row.attachJobId;
    const jobId = lower(open.attachJobId || open.session?.bgJobId || projected);
    const entry = bgActivityEntries.get(jobId);
    if (!entry || lower(entry.sessionId) !== target || entry.cachedJob === false && lower(projected) !== jobId) continue;
    facts.set(jobId + '|' + target, { jobId, sessionId: target, exited: false, host: null });
  }
  return [...facts.values()];
}

function selectBackgroundActivity(sessionId, row) {
  const lower = id => String(id || '').toLowerCase();
  row ||= typeof localActivityRow === 'function' ? localActivityRow(sessionId) : null;
  row ||= { sessionId };
  const head = lower(row.headSessionId || row.sessionId || sessionId);
  const superseded = entry => entry && !entry.stale && ['working', 'blocked', 'running'].includes(entry.state) && !agentJobIsLive(entry)
    && !(typeof activePtyIds !== 'undefined' && activePtyIds.has(sessionId));
  const finish = (entry, selection, unavailable = false) => superseded(entry)
    ? { entry: null, selection: 'none', unavailable: false, source: 'none' } : ({ entry: entry || null, selection,
    unavailable, source: entry ? entry.taskEvidence?.valid === true ? 'job-valid' : 'job-invalid' : unavailable ? 'unavailable' : 'none' });
  const exact = (jobId, target, selection) => {
    const entry = bgActivityEntries.get(lower(jobId));
    return entry && lower(entry.sessionId) === head && (!target || lower(target) === head)
      ? finish(entry, selection) : finish(null, selection, true);
  };
  if (lower(sessionId) !== head) return finish(null, 'none');
  if (row.bgJobId) return exact(row.bgJobId, row.bgSessionId, 'marker');
  const attaches = new Map();
  for (const attach of backgroundAttachFacts(row, { headOnly: true })) {
    const candidate = exact(attach.jobId, attach.sessionId, 'attach');
    if (candidate.entry) attaches.set(attach.jobId, candidate);
  }
  if (attaches.size > 1) return finish(null, 'attach', true);
  if (attaches.size === 1) return attaches.values().next().value;
  if (row.identityJobId && (!row.identitySessionId || lower(row.identitySessionId) === head)) return exact(row.identityJobId, row.identitySessionId || 'missing', 'identity');
  const entries = [...bgActivityEntries.values()].filter(e => lower(e.sessionId) === head && !superseded(e));
  return entries.length === 1 ? finish(entries[0], 'unique-head') : finish(null, 'none', entries.length > 1);
}

function backgroundActivityEntry(sessionId, row, selection) {
  return (selection || selectBackgroundActivity(sessionId, row)).entry;
}

function backgroundActivityIsForeground(sessionId, row, selection) {
  selection ||= selectBackgroundActivity(sessionId, row);
  const entry = selection.entry;
  if (selection.selection === 'attach' || typeof openSessions !== 'undefined' && [...openSessions].some(([id, open]) => open.attach
    && !open.closed && !open.exited && String(open.realSessionId || id).toLowerCase() === String(sessionId).toLowerCase())) return false;
  return typeof activePtyIds !== 'undefined' && activePtyIds.has(sessionId) && (!entry || !agentJobIsLive(entry))
    || entry?.conversationOwn && !agentJobIsLive(entry) && ['done', 'stopped', 'failed'].includes(entry.state);
}

function projectBackgroundActivity(entry, snapshot) {
  const live = agentJobIsLive(entry);
  const terminal = ['done', 'stopped', 'failed'].includes(entry.state);
  const turnEnded = terminal || entry.state === 'running';
  const blocked = live && entry.state === 'blocked';
  const status = entry.status ?? snapshot.descriptorStatus;
  const descriptorBusy = live && status === 'busy' && (snapshot.headTurn ?? 'unknown') !== 'closed';
  const doneIdle = live && ['done', 'running'].includes(entry.state) && status === 'idle';
  const turnActive = live && (!turnEnded && !blocked || descriptorBusy);
  const lifecycleWaiting = blocked || live && turnEnded && !doneIdle;
  const headTurn = descriptorBusy ? undefined : lifecycleWaiting && snapshot.headTurn === 'unknown' ? 'closed' : snapshot.headTurn;
  return { ...snapshot, headTurn, liveness: live ? 'alive' : terminal ? 'dead' : 'unknown', stale: !live && terminal,
    titleOverride: !live && !terminal ? 'Liveness unknown' : null,
    waitingFor: entry.waitingFor ?? snapshot.waitingFor,
    attention: live && (status === 'waiting' || !!snapshot.attention), busy: turnActive && (descriptorBusy || headTurn === 'open'),
    responseReady: turnActive && !descriptorBusy && snapshot.responseReady,
    agentsBusy: turnActive && snapshot.agentsBusy,
    backgroundWork: turnActive && snapshot.backgroundWork,
    waitingForInput: !descriptorBusy && !doneIdle && (blocked || live && (turnEnded || headTurn !== 'open')
      && (!(typeof activePtyIds !== 'undefined' && activePtyIds.has(entry.sessionId)) || !!snapshot.waitingForInput)) };
}

function backgroundActivitySnapshot(sessionId, snapshot, row, selection) {
  selection ||= selectBackgroundActivity(sessionId, row);
  const entry = selection.entry;
  return entry && !backgroundActivityIsForeground(sessionId, row, selection) ? projectBackgroundActivity(entry, snapshot) : snapshot;
}

function backgroundActivityLabel(sessionId, snapshot, row, selection) {
  selection ||= selectBackgroundActivity(sessionId, row);
  const entry = selection.entry;
  if (!entry) {
    return selection.unavailable ? { text: 'Activity unavailable', title: `${renderSessionIcon(snapshot).title}\nJob activity unavailable` } : null;
  }
  if (backgroundActivityIsForeground(sessionId, row, selection)) return { text: renderSessionIcon(snapshot).title, title: '' };
  if (entry.stale) return { text: 'Stale', title: 'No live process observed and no job state change for at least 24 hours.' };
  const state = ['working', 'blocked', 'running'].includes(entry.state) && !agentJobIsLive(entry) ? agentStateGroupKey(entry) : entry.state;
  const valid = entry.taskEvidence?.valid === true;
  const terminal = ['done', 'stopped', 'failed'].includes(entry.state);
  const kinds = valid ? (entry.taskEvidence.inFlightKinds || []).map(k => k.label).join(', ') : '';
  const source = valid ? `Job updated ${new Date(entry.taskEvidence.at).toLocaleString()} (job metadata)${kinds ? ` · ${kinds}` : ''}` : 'Job activity unavailable';
  const title = `${renderSessionIcon(snapshot).title} · job ${state || 'unknown'}\n${source}`;
  if (agentJobIsLive(entry) && snapshot.attention) return { text: 'Needs attention', title };
  if (agentJobIsLive(entry) && snapshot.busy && ['blocked', 'done', 'running'].includes(entry.state)) return { text: '', title };
  if (['done', 'running'].includes(state) && agentJobIsLive(entry)) return { text: 'Idle', title };
  const text = state === 'unknown' ? 'Unknown' : state === 'blocked' ? 'Blocked' : terminal ? `Job ${state}`
    : state === 'working' && snapshot.attention ? 'Needs attention' : !valid ? 'Activity unavailable'
    : state === 'working' ? '' : 'Activity unavailable';
  return { text, title };
}

function backgroundRowEntry(row) {
  if (row.remoteAlias) return null;
  const id = row.bgJobId || row.identityJobId;
  if (id) return bgActivityEntries.get(String(id).toLowerCase()) || null;
  const sid = String(row.headSessionId || row.sessionId).toLowerCase();
  return bgEntriesBySession.get(sid) || null;
}

function backgroundRowDismissed(row) {
  const entry = backgroundRowEntry(row);
  const ids = [row.sessionId, row.headSessionId, ...(row.mergedMemberIds || [])].filter(Boolean);
  if (!entry?.dismissed || row.remoteAlias || ids.some(id => typeof activePtyIds !== 'undefined' && activePtyIds.has(id))) return false;
  return ![...bgActivityEntries.values()].some(other => other !== entry && !other.dismissed && ids.some(id => other.sessionId?.toLowerCase() === id.toLowerCase()));
}

function agentVerbAvailability(entry, daemonReachable) {
  const bg = entry.kind === 'background';
  const live = agentJobIsLive(entry);
  const reachable = !!daemonReachable;
  return {
    transcript: !!entry.sessionId && entry.transcriptAvailable !== false,
    resume: entry.kind === 'interactive' && !!entry.sessionId,
    attach: live && reachable,
    stop: bg && (live || !!entry.stale) && reachable,
    dismiss: bg && entry.canDismiss === true,
    'resume-background': bg && !!entry.resume && !entry.resumedAs && !live && !entry.conversationPid,
    respawn: bg && !entry.stale && !live && !entry.conversationPid && reachable,
    rm: bg && !entry.stale && !live && !entry.conversationPid && reachable,
  };
}

function formatTokens(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1000) return String(n);
  if (n < 1_000_000) return Math.round(n / 1000) + 'k';
  return (n / 1_000_000).toFixed(1) + 'M';
}

function formatAgentAge(startedAt, now = Date.now()) {
  if (!Number.isFinite(startedAt)) return '';
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' h';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

function agentsSelectedEntry() {
  return agentsRoster.find(e => agentsEntryKey(e) === agentsSelectedKey) || null;
}

function applyAgentsSnapshot(snapshot) {
  agentsSnapshotRevision++;
  const activityFields = entries => JSON.stringify([...entries].map(([id, entry]) =>
    [id, entry.sessionId, entry.state, entry.taskEvidence?.valid, entry.taskEvidence?.at, entry.taskEvidence?.tasks, entry.taskEvidence?.inFlight,
      entry.hosted, entry.attachedHere, entry.conversationOwn, entry.status, entry.waitingFor, entry.stale, entry.dismissed, entry.canDismiss, entry.resume, entry.resumedAs]).sort(([a], [b]) => a.localeCompare(b)));
  const previous = activityFields(bgActivityEntries);
  const previousJobs = new Map(bgActivityEntries);
  const selected = agentsSelectedEntry();
  const entries = Array.isArray(snapshot && snapshot.roster) ? snapshot.roster : [];
  agentsRoster = entries.filter(entry => !entry.dismissed);
  for (const entry of agentsRoster) {
    if (entry.resumedAs && !previousJobs.get(String(entry.id).toLowerCase())?.resumedAs) agentsVerbErrors.delete(agentsEntryKey(entry));
  }
  if (selected && !selected.id && !agentsRoster.some(e => agentsEntryKey(e) === agentsSelectedKey)) {
    const matches = agentsRoster.filter(e => e.id && e.sessionId?.toLowerCase() === selected.sessionId?.toLowerCase());
    if (matches.length === 1) agentsSelectedKey = agentsEntryKey(matches[0]);
  }
  agentsDaemonReachable = !snapshot || snapshot.daemonReachable !== false;
  agentsCliAvailable = snapshot?.cliAvailable === true;
  agentsCliEntryCount = snapshot?.cliEntryCount || 0;
  bgActivityEntries.clear();
  bgEntriesBySession.clear();
  for (const entry of entries) {
    if (entry.kind !== 'background' || !entry.sessionId) continue;
    const id = String(entry.id).toLowerCase();
    const at = bgActivityUpdatedAt.get(id);
    if (entry.taskEvidence?.valid && Number.isFinite(at) && entry.taskEvidence.at < at) {
      entry.taskEvidence = { ...entry.taskEvidence, valid: false };
    }
    if (entry.taskEvidence?.valid) bgActivityUpdatedAt.set(id, entry.taskEvidence.at);
    bgActivityEntries.set(id, entry);
  }
  for (const entry of bgActivityEntries.values()) {
    const sid = entry.sessionId.toLowerCase();
    bgEntriesBySession.set(sid, bgEntriesBySession.has(sid) ? null : entry);
  }
  for (const id of bgActivityUpdatedAt.keys()) if (!bgActivityEntries.has(id)) bgActivityUpdatedAt.delete(id);
  for (const [id, entry] of previousJobs) if (bgActivityEntries.get(id)?.sessionId !== entry.sessionId) window.taskRegistry?.applyJob(entry.sessionId, null, { jobId: id });
  for (const [id, entry] of bgActivityEntries) window.taskRegistry?.applyJob(entry.sessionId, entry.taskEvidence, { jobId: id });
  const next = new Set(agentsRoster.filter(e => agentJobIsLive(e) && e.sessionId).map(e => String(e.sessionId).toLowerCase()));
  let changed = next.size !== bgAgentSessionIds.size;
  if (!changed) for (const id of next) if (!bgAgentSessionIds.has(id)) { changed = true; break; }
  if (changed) {
    bgAgentSessionIds.clear();
    for (const id of next) bgAgentSessionIds.add(id);
  }
  if ((changed || previous !== activityFields(bgActivityEntries)) && typeof refreshSidebar === 'function') refreshSidebar();
  if (typeof observeSessionProjection === 'function') observeSessionProjection({ cause: 'roster' });
  if (agentsViewActive) renderAgentsView();
}

async function refreshAgentsRoster() {
  const revision = ++agentsSnapshotRevision;
  try {
    const snapshot = await window.api.getBgAgents();
    if (revision === agentsSnapshotRevision) applyAgentsSnapshot(snapshot);
  } catch (err) {
    console.warn('[agents-view] roster refresh failed', err);
  }
}

function selectAgentsRow(id) {
  agentsSelectedKey = 'bg:' + id;
  if (agentsViewActive) renderAgentsView();
}

function renderAgentRow(entry, nested = false) {
  const key = agentsEntryKey(entry);
  const icon = agentRowIcon(entry);
  const { label: state, emoji: stateEmoji } = agentStateMeta(entry);
  const classes = ['agents-row'];
  if (nested) classes.push('agents-row--nested');
  if (key === agentsSelectedKey) classes.push('selected');
  if (agentsPendingVerbs.has(key)) classes.push('pending');
  return `<div class="${classes.join(' ')}" data-key="${agentsEscapeAttr(key)}">
    <span class="session-icon ${icon.slotClass}${icon.live ? ' running' : ''}" data-glyph="${agentsEscapeAttr(icon.glyph)}" title="${agentsEscapeAttr(icon.title)}" role="img" aria-label="${agentsEscapeAttr(icon.title.split('\n')[0])}"></span>
    <span class="agents-row-name">${escapeHtml(agentDisplayName(entry))}</span>
    <span class="agents-row-agent">${escapeHtml(entry.agent || '—')}</span>
    <span class="agents-row-state"><span class="agents-state-emoji" aria-hidden="true">${stateEmoji}</span> ${escapeHtml(state)}</span>
    <span class="agents-row-cwd" title="${agentsEscapeAttr(entry.cwd || '')}">${escapeHtml(entry.cwd ? shortProjectPath(entry.cwd) : '')}</span>
    <span class="agents-row-age">${escapeHtml(formatAgentAge(entry.startedAt))}</span>
  </div>`;
}

function agentsCollapseKey(mode, group, parentKey) {
  if (mode === 'worktree') return `worktree:${parentKey}|${group.key}`;
  return `${mode}:${group.key}`;
}

function parseCollapsedGroups(text) {
  let list;
  try { list = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const keys = [...new Set(list.filter(k => typeof k === 'string'))];
  return keys.slice(-AGENTS_COLLAPSE_MAX);
}

function serializeCollapsedGroups(keys) {
  return JSON.stringify([...keys].slice(-AGENTS_COLLAPSE_MAX));
}

function readAgentsCollapsedGroups() {
  try {
    return new Set(parseCollapsedGroups(localStorage.getItem('agentsCollapsedGroups')));
  } catch {
    return new Set();
  }
}

function toggleAgentsGroup(collapseKey) {
  if (agentsCollapsedGroups.has(collapseKey)) agentsCollapsedGroups.delete(collapseKey);
  else agentsCollapsedGroups.add(collapseKey);
  while (agentsCollapsedGroups.size > AGENTS_COLLAPSE_MAX) agentsCollapsedGroups.delete(agentsCollapsedGroups.values().next().value);
  try { localStorage.setItem('agentsCollapsedGroups', serializeCollapsedGroups(agentsCollapsedGroups)); } catch {}
  renderAgentsView();
}

function renderAgentHeader(cls, group, collapseKey, collapsed) {
  const title = group.title ? ` title="${agentsEscapeAttr(group.title)}"` : '';
  const emoji = group.emoji ? `<span class="agents-group-emoji" aria-hidden="true">${group.emoji}</span> ` : '';
  const chevron = `<span class="agents-group-chevron" aria-hidden="true">${collapsed ? '▸' : '▾'}</span> `;
  return `<div class="${cls}" data-collapse="${agentsEscapeAttr(collapseKey)}" role="button" tabindex="0" aria-expanded="${collapsed ? 'false' : 'true'}"${title}>${chevron}${emoji}<span class="agents-group-label">${escapeHtml(group.label)}</span> · <span class="agents-group-count">${group.entries.length}</span></div>`;
}

function renderAgentGroup(group) {
  const key = agentsCollapseKey(agentsGroupBy, group);
  const collapsed = agentsCollapsedGroups.has(key);
  const head = renderAgentHeader('agents-group-header', group, key, collapsed);
  if (collapsed) return head;
  if (!group.children) return head + group.entries.map(e => renderAgentRow(e)).join('');
  return head + group.children.map((c) => {
    const subKey = agentsCollapseKey('worktree', c, group.key);
    const subCollapsed = agentsCollapsedGroups.has(subKey);
    const subHead = renderAgentHeader('agents-subgroup-header', c, subKey, subCollapsed);
    return subCollapsed ? subHead : subHead + c.entries.map(e => renderAgentRow(e, true)).join('');
  }).join('');
}

function renderAgentList(visible) {
  if (agentsGroupBy === 'none') return visible.map(e => renderAgentRow(e)).join('');
  return groupAgentEntries(visible, agentsGroupBy, { worktrees: agentsGroupWorktrees }).map(renderAgentGroup).join('');
}

function readAgentsGroupWorktrees() {
  try {
    return localStorage.getItem('agentsGroupWorktrees') !== '0';
  } catch {
    return true;
  }
}

function readAgentsGroupBy() {
  try {
    return normalizeAgentsGroupBy(localStorage.getItem('agentsGroupBy'));
  } catch {
    return 'state';
  }
}

function renderAgentDetail(entry) {
  const key = agentsEntryKey(entry);
  const v = agentVerbAvailability(entry, agentsDaemonReachable);
  const pending = agentsPendingVerbs.has(key);
  const reason = (verb) => {
    const pid = entry.conversationPid || (entry.kind === 'interactive' && entry.pid);
    if (verb === 'dismiss') return 'Hide this row in Switchboard. This does not stop or delete the job. It reappears when its state changes or a process returns.';
    if (verb === 'resume') return 'Resume this conversation here; it asks first, because it is running in another process';
    if (verb === 'transcript' && !v.transcript) return 'Transcript does not exist or is not available yet';
    if ((verb === 'rm' || verb === 'respawn') && pid) return entry.conversationOwn
      ? `Conversation is open in this window (pid ${pid}). Stop it from its sidebar row first.` : `Conversation is running in another process (pid ${pid}). End that process first.`;
    return '';
  };
  const btn = (verb, label, enabled) =>
    `<button type="button" class="control-btn agents-verb-btn" data-verb="${verb}" aria-label="${agentsEscapeAttr(label)}" title="${agentsEscapeAttr(reason(verb) || (verb === 'attach' ? label : ''))}"${enabled && !pending ? '' : ' disabled'}>${label}</button>`;
  const meta = [];
  const state = entry.stale ? 'Stale' : ['working', 'blocked', 'running'].includes(entry.state) && agentStateGroupKey(entry) === 'unknown'
    ? 'Unknown' : entry.jobState || entry.state;
  if (entry.id) meta.push('job ' + entry.id + (state ? ' · ' + state : ''));
  if (Number.isFinite(entry.tokens)) meta.push(formatTokens(entry.tokens) + ' tokens');
  if (entry.model) meta.push(entry.model);
  if (Number.isFinite(entry.startedAt)) meta.push('started ' + new Date(entry.startedAt).toLocaleString());
  if (entry.pid) meta.push('pid ' + entry.pid);
  const fan = (entry.fan || []).map((f) => {
    const dur = Number.isFinite(f.startedAt) && Number.isFinite(f.doneAt) ? formatAgentAge(f.startedAt, f.doneAt) : '';
    const tail = f.doneAt ? (dur ? ` (${dur}, done)` : ' (done)') : ' (running)';
    return `<li>${escapeHtml(f.label || f.id || '')}${escapeHtml(tail)}</li>`;
  }).join('');
  const children = (entry.children || []).filter(c => c.href)
    .map(c => `<a href="#" class="agents-link" data-href="${agentsEscapeAttr(c.href)}">${escapeHtml(c.id || c.href)}</a>`)
    .join(' · ');
  const error = agentsVerbErrors.get(key);
  return `
    <div class="agents-detail-head">
      <span class="agents-detail-name">${escapeHtml(agentDisplayName(entry))}</span>
      <span class="agents-detail-actions">
        ${entry.kind === 'interactive' ? btn('resume', 'Resume', v.resume) : ''}${btn('attach', entry.attachedHere ? 'Go to tab' : 'Attach', v.attach)}${btn('transcript', 'Transcript', v.transcript)}${btn('stop', 'Stop', v.stop)}${v['resume-background'] ? btn('resume-background', 'Resume in background', true) : ''}${btn('respawn', 'Respawn', v.respawn)}${btn('rm', 'Delete', v.rm)}${v.dismiss ? btn('dismiss', 'Dismiss', true) : ''}
      </span>
    </div>
    ${entry.resumedAs ? `<div class="agents-detail-line">Resumed as ${escapeHtml(entry.resumedAs.name || '')} (${escapeHtml(entry.resumedAs.id)})</div>` : ''}
    ${entry.detail ? `<div class="agents-detail-line">${escapeHtml(entry.detail)}</div>` : ''}
    ${entry.transcriptSource === 'live-session' ? `<div class="agents-detail-line">Transcript opens the live session, not the job's pre-compaction file.</div>` : ''}
    ${meta.length ? `<div class="agents-detail-meta">${escapeHtml(meta.join(' · '))}</div>` : ''}
    ${entry.kind === 'interactive' ? `<div class="agents-detail-meta">${escapeHtml(entry.cwd || '')}${entry.status ? ' · ' + escapeHtml(entry.status) : ''}</div>` : ''}
    ${fan ? `<div class="agents-detail-section">Subagents<ul>${fan}</ul></div>` : ''}
    ${children ? `<div class="agents-detail-section">Produced: ${children}</div>` : ''}
    ${entry.result ? `<div class="agents-detail-section">Last result: ${escapeHtml(entry.result)}</div>` : ''}
    ${error ? `<div class="agents-detail-error">${escapeHtml(error)}</div>` : ''}
  `;
}

function renderAgentsView() {
  const listEl = document.getElementById('agents-list');
  const detailEl = document.getElementById('agents-detail');
  const countEl = document.getElementById('agents-viewer-count');
  const bannerEl = document.getElementById('agents-viewer-banner');
  if (!listEl || !detailEl) return;
  const visible = sortAgentEntries(agentsRoster.filter(e => agentsShowFinished || agentIsLive(e)));
  const running = agentsRoster.filter(agentJobIsLive).length;
  const external = agentsRoster.filter(e => e.kind === 'interactive' && !e.jobState).length;
  const finished = agentsRoster.filter(e => e.jobState || (e.kind === 'background' && !agentJobIsLive(e))).length;
  const worktreesBox = document.getElementById('agents-group-worktrees');
  if (worktreesBox) worktreesBox.disabled = agentsGroupBy !== 'project';
  if (countEl) countEl.textContent = `${running} running · ${finished} finished${external ? ` · ${external} external` : ''}`;
  if (bannerEl) {
    bannerEl.textContent = 'The daemon is not answering; state comes from files only.';
    bannerEl.style.display = agentsDaemonReachable ? 'none' : '';
  }
  if (agentsSelectedKey && !visible.some(e => agentsEntryKey(e) === agentsSelectedKey)) agentsSelectedKey = null;

  const nextList = document.createElement('div');
  nextList.id = 'agents-list';
  nextList.innerHTML = visible.length
    ? renderAgentList(visible)
    : '<div class="plans-empty">No background agents. <code>claude --bg</code> starts one, or New agent.</div>';
  morphdom(listEl, nextList);

  const selected = agentsSelectedEntry();
  const nextDetail = document.createElement('div');
  nextDetail.id = 'agents-detail';
  nextDetail.innerHTML = selected ? renderAgentDetail(selected) : '<div class="agents-detail-empty">Select an agent</div>';
  morphdom(detailEl, nextDetail);
}

function attachBgAgent(entry, flags) {
  if (!entry || !agentJobIsLive(entry) || !entry.sessionId) return false;
  for (const [id, opened] of openSessions) {
    if (opened.attach && !opened.closed && opened.attachJobId === entry.id) {
      if (!flags) {
        hideAgentsView({ restore: gridViewActive });
        showSession(id);
      }
      return true;
    }
  }
  let session = sessionMap.get(entry.sessionId);
  if (!session) {
    session = { sessionId: entry.sessionId, projectPath: entry.cwd, name: entry.name, summary: entry.name || entry.id, firstPrompt: '' };
    sessionMap.set(entry.sessionId, session);
  }
  if (!flags && agentsViewActive && gridViewActive) hideAgentsView();
  openSession(session, { type: 'attach', jobId: entry.id, cwd: entry.cwd }, flags);
  return true;
}

// see .ai/contexts/bg-agents.md ("Sessions copied by the daemon (#1460)")
function resumedJobEntry(resumedAs) {
  const entry = resumedAs?.id && bgActivityEntries.get(String(resumedAs.id).toLowerCase());
  return entry && agentJobIsLive(entry) && entry.sessionId ? entry : null;
}

function attachResumedJob(resumedAs, flags) {
  return attachBgAgent(resumedJobEntry(resumedAs), flags);
}

async function runEndedAgentVerb(verb, key) {
  const entry = agentsRoster.find(candidate => agentsEntryKey(candidate) === key);
  const availability = entry && agentVerbAvailability(entry, agentsDaemonReachable);
  let reason;
  if (!entry) reason = 'This job is no longer available.';
  else if (agentsPendingVerbs.has(key) || agentsInFlightVerbs.has(key)) reason = 'An action is already in progress for this job.';
  else if (!availability[verb]) {
    if (verb === 'transcript') reason = 'Its transcript is not available yet.';
    else if (!agentsDaemonReachable) reason = 'The daemon is not answering.';
    else if (agentJobIsLive(entry)) reason = 'Its worker is running.';
    else if (entry.conversationPid) reason = 'Its conversation is running in another process.';
    else reason = 'This job can no longer be respawned.';
  }
  if (!reason) {
    await runAgentVerb(verb, entry);
    reason = agentsVerbErrors.get(key);
  }
  if (reason) showAppNotice({ id: 'agents-ended-job', message: reason });
}

async function runAgentVerb(verb, entry) {
  if (!entry) return;
  const key = agentsEntryKey(entry);
  if (verb === 'resume') {
    if (!agentVerbAvailability(entry, agentsDaemonReachable).resume) return;
    const row = indexedRowOf(entry.sessionId);
    return openSession(row ? rowHeadSession(row)
      : { sessionId: entry.sessionId, projectPath: entry.cwd, name: entry.name });
  }
  if (verb === 'transcript') {
    if (!agentVerbAvailability(entry, agentsDaemonReachable).transcript) return;
    if (!entry.id) {
      showJsonlViewer(sessionMap.get(entry.sessionId) || { sessionId: entry.sessionId, name: entry.name, projectPath: entry.cwd });
      return;
    }
    let result;
    try { result = await window.api.bgAgentVerb(verb, entry.id); } catch (err) { result = { ok: false, error: err.message }; }
    if (result && result.ok && result.sessionId) {
      agentsVerbErrors.delete(key);
      showJsonlViewer(sessionMap.get(result.sessionId) || { sessionId: result.sessionId, name: entry.name, projectPath: entry.cwd });
    } else {
      agentsVerbErrors.set(key, (result && result.error) || 'Transcript does not exist or is not available yet');
      if (agentsViewActive) renderAgentsView();
    }
    return;
  }
  if (verb === 'attach') {
    attachBgAgent(entry);
    return;
  }
  if (verb === 'resume-background') {
    if (!entry.resume || entry.resumedAs) return;
    await window.offerBackgroundResume(entry, entry, entry.id);
    return;
  }
  if (agentsInFlightVerbs.has(key)) return;
  agentsInFlightVerbs.add(key);
  agentsVerbErrors.delete(key);
  try {
    if (verb === 'dismiss' && (!entry.canDismiss || !await appConfirm({ title: 'Dismiss background job?',
      message: 'Hide this row in Switchboard. This does not stop or delete the job. It reappears when its state changes or a process returns.',
      confirmLabel: 'Dismiss' }))) return;
    if (verb === 'stop' || verb === 'rm') {
      const check = await window.api.checkBgAgentVerb(verb, entry.id);
      if (!check || check.ok !== true) {
        agentsVerbErrors.set(key, (check && check.error) || 'Cannot check this background session');
        return;
      }
      const confirmation = verb === 'stop'
        ? { title: 'Stop?', message: `Stop background job "${agentDisplayName(entry)}" (${entry.id})? Its process ends; the conversation is kept.`,
          messageParts: [['Stop background job "', { session: entry, label: agentDisplayName(entry) }, `" (${entry.id})? Its process ends; the conversation is kept.`]], confirmLabel: 'Stop', danger: true }
        : { title: 'Delete?', message: 'Delete this background session? Its conversation goes, and its worktree when that is safe.', confirmLabel: 'Delete', danger: true };
      if (!await appConfirm({ ...confirmation, sessions: [{ ...entry, name: agentDisplayName(entry) }] })) return;
    }
    agentsPendingVerbs.add(key);
    if (agentsViewActive) renderAgentsView();
    const result = entry.attachedHere && (verb === 'stop' || verb === 'rm')
      ? await runAttachedJobVerb(verb, entry.id, entry.sessionId)
      : verb === 'respawn' ? await window.respawnBackgroundJob(entry.id) : await window.api.bgAgentVerb(verb, entry.id);
    if (!result || result.ok === false) {
      agentsVerbErrors.set(key, (result && result.error) || 'unknown error');
      if (verb === 'respawn' && result?.code === 'background-resume-available') await window.offerBackgroundResume(result, entry, entry.id);
    } else if (entry.attachedHere && (verb === 'stop' || verb === 'rm')) {
      try { await window.api.stopSession(entry.sessionId); } catch {}
    }
  } catch (err) {
    agentsVerbErrors.set(key, err && err.message ? err.message : String(err));
  } finally {
    agentsInFlightVerbs.delete(key);
    agentsPendingVerbs.delete(key);
    if (agentsViewActive) renderAgentsView();
  }
  await refreshAgentsRoster();
}

function setAgentsToggleActive(on) {
  const btn = document.getElementById('agents-toggle-btn');
  if (btn) btn.classList.toggle('active', on);
}

async function showAgentsView() {
  hideAllViewers();
  placeholder.style.display = 'none';
  terminalArea.style.display = 'none';
  terminalHeader.style.display = 'none';
  const el = document.getElementById('agents-viewer');
  if (el) el.style.display = 'flex';
  agentsViewActive = true;
  localStorage.setItem('agentsViewActive', '1');
  setAgentsToggleActive(true);
  renderAgentsView();
  await refreshAgentsRoster();
  if (!agentsReconcileTimer) {
    agentsReconcileTimer = setInterval(() => { if (agentsViewActive) refreshAgentsRoster(); }, AGENTS_RECONCILE_MS);
  }
}

function hideAgentsView({ restore = true } = {}) {
  const el = document.getElementById('agents-viewer');
  if (el) el.style.display = 'none';
  const wasActive = agentsViewActive;
  agentsViewActive = false;
  if (wasActive) localStorage.setItem('agentsViewActive', '0');
  if (agentsReconcileTimer) { clearInterval(agentsReconcileTimer); agentsReconcileTimer = null; }
  setAgentsToggleActive(false);
  if (!wasActive || !restore) return;
  terminalArea.style.display = '';
  if (gridViewActive) {
    placeholder.style.display = 'none';
    terminalHeader.style.display = 'none';
    gridViewer.style.display = 'block';
    refitOpenTerminals();
  } else if (activeSessionId && openSessions.has(activeSessionId)) {
    showSession(activeSessionId);
  } else {
    placeholder.style.display = '';
  }
}

function toggleAgentsView() {
  if (agentsViewActive) hideAgentsView();
  else showAgentsView();
}

async function restoreAgentsViewAtStartup() {
  if (!agentsOpenAtStartup) return;
  agentsOpenAtStartup = false;
  await showAgentsView();
}

function initAgentsView() {
  agentsOpenAtStartup = localStorage.getItem('agentsViewActive') === '1';
  agentsShowFinished = localStorage.getItem('agentsShowFinished') !== '0';
  const box = document.getElementById('agents-show-finished');
  if (box) {
    box.checked = agentsShowFinished;
    box.addEventListener('change', () => {
      agentsShowFinished = box.checked;
      localStorage.setItem('agentsShowFinished', agentsShowFinished ? '1' : '0');
      renderAgentsView();
    });
  }
  agentsGroupBy = readAgentsGroupBy();
  const groupSel = document.getElementById('agents-group-by');
  if (groupSel) {
    groupSel.value = agentsGroupBy;
    groupSel.addEventListener('change', () => {
      agentsGroupBy = normalizeAgentsGroupBy(groupSel.value);
      try { localStorage.setItem('agentsGroupBy', agentsGroupBy); } catch {}
      renderAgentsView();
    });
  }
  agentsCollapsedGroups = readAgentsCollapsedGroups();
  agentsGroupWorktrees = readAgentsGroupWorktrees();
  const worktreesBox = document.getElementById('agents-group-worktrees');
  if (worktreesBox) {
    worktreesBox.checked = agentsGroupWorktrees;
    worktreesBox.disabled = agentsGroupBy !== 'project';
    worktreesBox.addEventListener('change', () => {
      agentsGroupWorktrees = worktreesBox.checked;
      try { localStorage.setItem('agentsGroupWorktrees', agentsGroupWorktrees ? '1' : '0'); } catch {}
      renderAgentsView();
    });
  }
  const newBtn = document.getElementById('agents-new-btn');
  if (newBtn) {
    newBtn.addEventListener('click', () => {
      if (typeof showDispatchAgentDialog !== 'function') return;
      const active = activeSessionId ? sessionMap.get(activeSessionId) : null;
      showDispatchAgentDialog(active && active.projectPath ? { projectPath: active.projectPath, remoteAlias: active.remoteAlias } : null);
    });
  }
  const viewer = document.getElementById('agents-viewer');
  if (viewer) {
    viewer.addEventListener('click', (e) => {
      const link = e.target.closest('.agents-link');
      if (link) {
        e.preventDefault();
        window.api.openExternal(link.dataset.href);
        return;
      }
      const verbBtn = e.target.closest('.agents-verb-btn');
      if (verbBtn) {
        if (!verbBtn.disabled) runAgentVerb(verbBtn.dataset.verb, agentsSelectedEntry());
        return;
      }
      const head = e.target.closest('[data-collapse]');
      if (head) {
        toggleAgentsGroup(head.dataset.collapse);
        return;
      }
      const row = e.target.closest('.agents-row');
      if (row) {
        agentsSelectedKey = row.dataset.key;
        renderAgentsView();
      }
    });
  }
  if (viewer) {
    viewer.addEventListener('dblclick', (e) => {
      if (e.target.closest('.agents-verb-btn, .agents-link, [data-collapse]')) return;
      const row = e.target.closest('.agents-row');
      if (!row) return;
      const entry = agentsRoster.find(x => agentsEntryKey(x) === row.dataset.key);
      if (!entry) return;
      const availability = agentVerbAvailability(entry, agentsDaemonReachable);
      if (availability.attach) attachBgAgent(entry);
      else if (entry.kind === 'background' && !agentJobIsLive(entry) && ['stopped', 'done', 'failed'].includes(entry.state)) {
        const key = agentsEntryKey(entry);
        const actions = [];
        const busy = agentsPendingVerbs.has(key) || agentsInFlightVerbs.has(key);
        if (availability['resume-background'] && !busy) {
          actions.push({ label: 'Resume in background', onAction: () => runEndedAgentVerb('resume-background', key) });
        }
        if (availability.respawn && !busy) {
          actions.push({ label: 'Respawn', onAction: () => runEndedAgentVerb('respawn', key) });
        }
        if (availability.transcript && !busy) {
          actions.push({ label: 'Open transcript', onAction: () => runEndedAgentVerb('transcript', key) });
        }
        showAppNotice({ id: 'agents-ended-job', message: actions.length ? 'This job has ended.'
          : busy ? 'This job has ended. An action is already in progress for it.'
            : 'This job has ended. Its transcript is not available yet.', actions });
      }
    });
    viewer.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const head = e.target.closest && e.target.closest('[data-collapse]');
      if (!head) return;
      e.preventDefault();
      toggleAgentsGroup(head.dataset.collapse);
    });
  }
  window.api.onBgAgentsChanged((snapshot) => applyAgentsSnapshot(snapshot));
  void refreshAgentsRoster();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { sortAgentEntries, agentRowIcon, agentVerbAvailability, formatTokens, formatAgentAge, agentsEntryKey, groupAgentEntries, normalizeAgentsGroupBy, AGENT_STATE_META, agentStateMeta,
    agentsCollapseKey, parseCollapsedGroups, serializeCollapsedGroups, AGENTS_COLLAPSE_MAX };
}
