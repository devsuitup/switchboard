// --- Sidebar rendering ---
// Depends on globals: sidebarContent, openSessions, activeSessionId, activePtyIds,
// pendingSessions, sessionMap, sortedOrder, searchMatchIds, searchSnippets,
// searchMatchProjectPaths, showStarredOnly, showRunningOnly, showTodayOnly,
// visibleSessionCount, sessionMaxAgeDays, attentionSessions, responseReadySessions,
// sessionBusyState, cachedProjects, cachedAllProjects, gridCards, gridViewActive (app.js)
// Depends on: cleanDisplayName, formatDate, escapeHtml (utils.js), ICONS (icons.js),
// showSession (terminal-manager.js), confirmAndStopSession, pollActiveSessions,
// showNewSessionPopover, showRemoteLaunchDialog, openSettingsViewer, showResumeSessionDialog,
// showJsonlViewer, forkSession, openSession, loadProjects (app.js/dialogs.js), resolveSessionStop, isRemoteSessionAlive, stopBeforeArchive (stop-session-ui.js), showAppNotice (app-notices.js)

function showProjectArchiveUndo(entry, name) {
  const id = `archive-project:${entry}`;
  const notice = showAppNotice({
    id, kind: 'undo', message: `Project "${name}" archived. Its settings and cached sessions are kept; schedules resume on unarchive.`,
    actionLabel: 'Undo',
    onAction: async () => {
      try {
        const result = await window.api.unarchiveProject(entry);
        if (!result?.ok && result?.code !== 'NOT_ARCHIVED') throw new Error(result?.error || 'The backend returned no result');
        await Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
      } catch (error) {
        showAppNotice({ id, kind: 'error', message: `Could not unarchive project "${name}": ${error.message}` });
      }
    },
  });
  notice.dataset.loadGeneration = loadProjects.state?.started || 0;
}

function slugId(slug) {
  return 'slug-' + slug.replace(/[^a-zA-Z0-9_-]/g, '_');
}

const archivingSessionIds = new Set();
const archivingGroupIds = new Set();
const remappingProjectPaths = new Set();
const deletingWorktreePaths = new Set();

function remapFailureMessage(code) {
  if (code === 'path-back') return 'No change needed — the project\'s original folder is back; refresh the project list.';
  if (code === 'no-session-data') return 'Could not change the project path — no sessions are recorded for it any more; refresh the project list.';
  if (code === 'active-sessions') return 'Could not change the project path — stop this project\'s running sessions, then try Change path again.';
  if (code === 'target-missing' || code === 'target-not-directory') return 'Could not change the project path — choose an existing folder, then try Change path again.';
  return 'Could not change the project path — fix the cause below, then try Change path again.';
}
const ARCHIVE_CHECKING_TITLE = 'Checking the host before archiving…';
const unreadButtonTemplate = document.createElement('button');
unreadButtonTemplate.className = 'session-unread-btn';
unreadButtonTemplate.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 5 9 7 9-7"/></svg>';

// see .ai/contexts/session-state.md ("Archive/delete are stop-then-archive/delete")
function setArchiveBusy(sessionId, busy) {
  if (busy) archivingSessionIds.add(sessionId); else archivingSessionIds.delete(sessionId);
  const item = sessionItemEl(sessionId, sidebarContent);
  const btn = item && item.querySelector('.session-archive-btn');
  if (!btn) return;
  btn.disabled = busy;
  const session = sessionMap.get(sessionId);
  btn.title = busy ? ARCHIVE_CHECKING_TITLE : (session && session.archived ? 'Unarchive' : 'Archive');
}

function setGroupArchiveBusy(domId, busy) {
  if (busy) archivingGroupIds.add(domId); else archivingGroupIds.delete(domId);
  const el = document.getElementById(domId);
  const btn = el && el.querySelector('.slug-group-archive-btn, .project-archive-btn, .sessions-older-archive-btn');
  if (btn) btn.disabled = busy;
}

async function stopForArchive(session, unreachable, plan) {
  try {
    return await stopBeforeArchive(session, { unreachable, plan });
  } catch (err) {
    return { ok: false, error: (err && err.message) || 'unknown error' };
  }
}

function announceNotStopped(entries) {
  const hosts = new Map();
  for (const entry of entries) {
    if (!hosts.has(entry.alias)) hosts.set(entry.alias, []);
    hosts.get(entry.alias).push(entry);
  }
  for (const [alias, rows] of hosts) {
    const members = [...new Map(rows.map(({ session, error }) => [sessionActionNoticeId('Archive', session),
      { id: sessionActionNoticeId('Archive', session), text: sessionActionDescription(session), logText: sessionActionDescription(session, { log: true }), error, session }])).values()];
    showAppNotice({
      id: `Archive:${alias}:not-stopped`, kind: 'error', members, mergeMembers: true,
      message: current => `Archived, but not stopped: ${remoteHostLabel(alias)} did not answer (${[...new Set(current.map(member => member.error))].join('; ')}). ${current.map(member => member.text).join('; ')}. The sessions may still be running there; unarchive them to try again once the host is back.`,
      logText: current => `Archived, but not stopped: ${remoteHostLabel(alias)} did not answer (${[...new Set(current.map(member => member.error))].join('; ')}). ${current.map(member => member.logText).join('; ')}. The sessions may still be running there; unarchive them to try again once the host is back.`,
    });
  }
}

async function persistSessionArchive(session, value, stopped = false, onError) {
  const operation = value ? 'Archive' : 'Unarchive';
  try {
    if (typeof window.api.archiveSession !== 'function') throw new Error('The archive backend is unavailable');
    const result = await window.api.archiveSession(session.sessionId, value);
    if (!result || result.ok === false || result.error) throw new Error(result?.error || 'The archive backend returned no result');
    session.archived = value;
    if (value) {
      for (const notice of document.querySelectorAll('[data-notice-id^="archive-sessions:"]')) {
        if (!notice.archiveRows?.some(row => row.sessionId === session.sessionId)) continue;
        const remaining = notice.archiveRows.filter(row => row.sessionId !== session.sessionId);
        clearAppNotice(notice.dataset.noticeId);
        if (remaining.length) showSessionArchiveUndo(remaining, notice.didStop);
      }
    }
    clearAppNotice(sessionActionNoticeId(operation, session));
    if (!value) clearAppNotice(sessionActionNoticeId('Archive', session));
    return true;
  } catch (error) {
    const reason = stopped ? `The process was stopped, but the row is not archived: ${error.message || error}` : error;
    if (onError) onError(error);
    else showSessionActionFailure(operation, session, reason, 'Check the session location and connection, then retry ' + operation + ' from the sidebar.');
    return false;
  }
}

function showSessionArchiveUndo(rows, didStop) {
  const notice = showAppNotice({
    id: `archive-sessions:${rows.map(session => session.sessionId).join(':')}`, kind: 'undo',
    message: `${rows.length === 1 ? 'Session' : `${rows.length} sessions`} archived.${didStop ? ' Stopped processes stay stopped.' : ''}`,
    actionLabel: 'Undo',
    onAction: async () => {
      for (const session of rows) await persistSessionArchive(session, 0);
      Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
    },
  });
  notice.archiveRows = rows;
  notice.didStop = didStop;
}

async function confirmSessionArchivePlan(rows, prepared, ask, prepare = window.planSessionArchive) {
  while (prepared.ok) {
    const targets = prepared.plans.flatMap(({ plan }) => plan.targets);
    const result = await ask(prepared);
    if (!result) return null;
    if (!result.archiveSessions) return { prepared, result };
    const latest = await prepare(rows);
    if (!latest.ok) return { prepared: latest, result };
    const added = latest.plans.some(({ session, plan }) => prepare === prepareOlderArchive
      ? !prepared.plans.some(confirmed => confirmed.session.sessionId === session.sessionId)
      : plan.targets.some(target => !targets.some(confirmed =>
        confirmed.sessionId === target.sessionId && confirmed.alias === target.alias && confirmed.attach === target.attach)));
    prepared = latest;
    if (!added) return { prepared, result };
  }
  return { prepared };
}

function rowIsRunning(session, includePending = true) {
  return rowHasRunningSchedule(session) || rowHasLiveBackgroundJob(session)
    || rowSessionIds(session).some(id => activePtyIds.has(id) || (includePending && pendingSessions.has(id)));
}

function groupIsStale(rows) {
  if (rows.some(row => rowIsRunning(row))) return false;
  const mostRecent = rows[0]?.modified;
  return !!mostRecent && (Date.now() - new Date(mostRecent)) > sessionMaxAgeDays * 86400000;
}

function autoCollapseHeader(header) {
  header.classList.add('collapsed');
  header.dataset.autoCollapsed = '1';
}

function applyAgeCollapse(header, stale) {
  if (searchMatchIds !== null || showStarredOnly || showRunningOnly) header.dataset.autoCollapsed = 'filter';
  else if (stale()) autoCollapseHeader(header);
}

function carryGroupCollapse(fromEl, toEl) {
  const collapsed = fromEl.classList.contains('collapsed');
  if (fromEl.dataset.autoCollapsed === (collapsed ? '1' : 'filter')) return;
  toEl.classList.toggle('collapsed', collapsed);
  delete toEl.dataset.autoCollapsed;
}

function olderArchiveKeepReason(session) {
  const ids = [...new Set([...rowSessionIds(session), rowHeadId(session)])];
  if (ids.includes(activeSessionId)) return 'active session on screen';
  if (ids.some(id => openSessions.has(id))) return 'tab open here';
  if (ids.some(id => activePtyIds.has(id))) return 'running here';
  if (ids.some(id => pendingSessions.has(id) || isDormantSession(id))) return 'waiting to restore';
  if (session.starred) return 'pinned';
  if (session.remoteAlias && ids.some(id => isRemoteSessionAlive({ ...session, sessionId: id,
    remoteDescriptorSeen: session.remoteMemberDescriptorSeen?.[id] ?? session.remoteDescriptorSeen }))) return 'alive on its host';
  return null;
}

function olderArchiveList(title, rows, { log = false } = {}) {
  if (!rows.length) return '';
  return [title, ...rows.slice(0, 10).map(({ session, reason }) => `${log ? session.sessionId.slice(0, 8) : cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId}${reason ? ': ' + reason : ''}`),
    ...(rows.length > 10 ? [`+${rows.length - 10} more`] : [])].join('\n');
}

function olderArchiveParts(title, rows) {
  if (!rows.length) return [];
  return [title, ...rows.slice(0, 10).map(({ session, reason }) => [{ session,
    label: cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId }, reason ? ': ' + reason : '']),
  ...(rows.length > 10 ? [`+${rows.length - 10} more`] : [])];
}

async function prepareOlderArchive(rows) {
  const plans = [];
  const refusals = [];
  const kept = [];
  for (const session of rows) {
    if (session.archived) continue;
    try {
      let reason = olderArchiveKeepReason(session);
      if (!reason && !session.remoteAlias) {
        for (const id of new Set([...rowSessionIds(session), rowHeadId(session)])) {
          if (await window.api.getSessionLiveElsewhere(id)) {
            reason = 'live elsewhere';
            break;
          }
        }
      }
      reason ||= olderArchiveKeepReason(session);
      if (reason) {
        kept.push({ session, reason });
        continue;
      }
      const prepared = await window.planSessionArchive([session]);
      if (prepared.ok) {
        reason = olderArchiveKeepReason(session);
        if (reason || prepared.plans.some(({ plan }) => plan.targets.length)) kept.push({ session, reason: reason || 'running or attached' });
        else plans.push(...prepared.plans);
      } else refusals.push({ session, reason: prepared.error });
    } catch (error) {
      refusals.push({ session, reason: error.message });
    }
  }
  return { ok: true, plans, refusals, kept };
}

async function archiveSessionRows(rows, olderRule, { listNames = false } = {}) {
  const prepare = olderRule ? prepareOlderArchive : window.planSessionArchive;
  const confirmed = await confirmSessionArchivePlan(rows, await prepare(rows), async prepared => {
    if (olderRule && !prepared.plans.length) {
      showAppNotice({ id: 'archive-older-empty', kind: 'error', sessions: rows,
        logText: ['Nothing eligible to archive.', olderArchiveList('Kept:', prepared.kept, { log: true }), olderArchiveList('Refused:', prepared.refusals, { log: true })].filter(Boolean).join('\n'), message: ['Nothing eligible to archive.',
        olderArchiveList('Kept:', prepared.kept), olderArchiveList('Refused:', prepared.refusals)].filter(Boolean).join('\n') });
      return null;
    }
    const targets = prepared.plans.flatMap(({ plan }) => plan.targets);
    if (!targets.length && !olderRule && !listNames) return { archiveSessions: true };
    const running = targets.filter(target => !target.attach).length;
    const question = olderRule ? `Archive ${prepared.plans.length} older session${prepared.plans.length === 1 ? '' : 's'}?`
      : rows.length === 1 ? 'Archive this session?' : `Archive ${rows.length} sessions?`;
    const messageParts = [question,
      ...(listNames ? rows.map(session => [{ session, label: cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId }]) : []),
      ...(olderRule ? [olderRule, ...olderArchiveParts('To archive:', prepared.plans),
        ...olderArchiveParts('Kept:', prepared.kept), ...olderArchiveParts('Refused:', prepared.refusals),
        'Kept and refused sessions stay unarchived. Undo restores archived rows.'] : []),
        ...(running ? [`${running} running process${running === 1 ? '' : 'es'} will be stopped first.`] : []),
        ...prepared.plans.filter(({ plan }) => plan.targets.length).flatMap(({ plan }) => plan.confirmParts.slice(1))];
    if (!await appConfirm({
      title: question, confirmLabel: 'Archive', danger: targets.length > 0,
      sessions: messageParts.flat(Infinity).filter(part => part?.session).map(part => part.session), messageParts,
      message: messageParts.map(line => [line].flat(Infinity).map(part => part?.session ? part.label : part).join('')).join('\n'),
    })) return null;
    return { archiveSessions: true };
  }, prepare);
  if (!confirmed) return;
  const { prepared } = confirmed;
  for (const { session, reason } of prepared.refusals || []) surfaceStopFailure(null, reason, session);
  if (!prepared.ok) {
    surfaceStopFailure(null, prepared.error, prepared.session);
    return;
  }
  const unreachable = new Map();
  const notStopped = [];
  const archived = [];
  const kept = [...(prepared.kept || [])];
  let stoppedAny = false;
  for (const { session, plan } of prepared.plans) {
    if (olderRule) {
      const latest = await prepareOlderArchive([session]);
      kept.push(...latest.kept);
      for (const { session: refused, reason } of latest.refusals) surfaceStopFailure(null, reason, refused);
      if (!latest.plans.length) continue;
    }
    const result = await stopForArchive(session, unreachable, plan);
    stoppedAny ||= !!result.didStop;
    if (!result.ok) {
      surfaceStopFailure(null, result.error, session);
      continue;
    }
    const didStop = !!result.didStop;
    if (await persistSessionArchive(session, 1, didStop)) {
      archived.push(session);
      notStopped.push(...(result.notStopped || []).map(entry => ({ ...entry, session })));
    }
  }
  announceNotStopped(notStopped);
  if (archived.length) showSessionArchiveUndo(archived, stoppedAny);
  if (kept.length) showAppNotice({ id: 'archive-older-kept', kind: 'info', sessions: rows,
    logText: olderArchiveList(`${kept.length} kept because:`, kept, { log: true }),
    message: olderArchiveList(`${kept.length} kept because:`, kept) });
  pollActiveSessions();
  Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
  return true;
}

function folderId(projectPath, remoteAlias) {
  if (remoteAlias) return 'project-remote-' + encodeURIComponent(JSON.stringify([remoteAlias, projectPath]));
  return 'project-' + projectPath.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function projectStateKey(project) {
  return project.remoteAlias ? folderId(project.projectPath, project.remoteAlias) : project.projectPath;
}

function surfaceStopFailure(btn, message, session, operation = 'Archive') {
  session ||= sessionMap.get(btn?.closest('.session-item')?.dataset.sessionId);
  const reason = message?.message || String(message);
  const recovery = operation === 'Delete' && session?.remoteAlias
    ? 'Remote transcripts are read-only here. Use Archive in the sidebar to hide this session, or manage the transcript in its own terminal at the location above.'
    : /then retry Delete/i.test(reason) ? ''
    : 'Check the transcript and connection at the location above. If the session is running elsewhere, return to its own terminal and end it there. Then retry ' + operation + ' from the sidebar.';
  showSessionActionFailure(operation, session, message,
    recovery);
}

// see .ai/contexts/session-cache.md ("Remote hosts — freshness contract") and
// .ai/contexts/cli-session-state.md (local sessions use the same field pair)
function formatStatusAge(epochMs) {
  if (!Number.isFinite(epochMs)) return null;
  const deltaMs = Date.now() - epochMs;
  const s = Math.max(0, Math.floor(deltaMs / 1000));
  if (s < 60) return s + 's ago';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h ago';
  const d = Math.floor(h / 24);
  return d + 'd ago';
}

// see .ai/contexts/session-cache.md ("Remote hosts backoff" — manual reconnect, issue #252)
function formatNextAttemptIn(epochMs) {
  if (!Number.isFinite(epochMs)) return null;
  const deltaMs = epochMs - Date.now();
  if (deltaMs <= 0) return null;
  const s = Math.ceil(deltaMs / 1000);
  if (s < 60) return s + 's';
  return Math.ceil(s / 60) + 'm';
}

// Three states a remote host's project header can carry (issue #212): the last
// sync cycle failed (host unreachable, reason visible), the host has never
// been read yet, or it was read successfully and genuinely has no live
// session right now. See .ai/contexts/session-cache.md.
function remoteHostTierLines(profile) {
  if (!profile || typeof profile.tier !== 'string' || !Array.isArray(profile.missing)) return '';
  const watch = profile.tools && profile.tools.inotifywait === false
    ? '\nlive updates: inotifywait is not installed: only the periodic pull runs' : '';
  return '\nCapability: ' + profile.tier
    + profile.missing.map(m => '\n' + m.tier + ' unavailable: ' + m.reason).join('')
    + watch;
}

function remoteHostState(project) {
  const state = remoteHostStatus(project);
  state.detail += remoteHostTierLines(project.remoteHostProfile);
  return state;
}

function remoteHostStatus(project) {
  if (project.remoteHostError) {
    const age = formatStatusAge(project.remoteHostAt);
    const nextIn = formatNextAttemptIn(project.remoteHostNextAttemptAt);
    return {
      cls: 'remote-host-error',
      detail: 'host unreachable: ' + project.remoteHostError
        + (age ? ' (last confirmed ' + age + ')' : ', never confirmed')
        + (nextIn ? '; next automatic attempt in ' + nextIn : ''),
    };
  }
  if (!Number.isFinite(project.remoteHostAt)) {
    return { cls: 'remote-host-unknown', detail: 'not yet synced with this host' };
  }
  const age = formatStatusAge(project.remoteHostAt);
  const liveCount = (project.sessions || []).filter(s => s.status).length;
  return {
    cls: liveCount > 0 ? 'remote-host-live' : 'remote-host-empty',
    detail: (liveCount > 0 ? liveCount + ' live session' + (liveCount > 1 ? 's' : '') : 'no live session')
      + ' (confirmed ' + age + ')',
  };
}

// --- Subagent localStorage helpers ---

// One-time GC: prune sessionIds that no longer exist in sessionMap.
// Runs once per page load (lazily on first read) to keep the stored set
// from growing indefinitely across long-lived Switchboard instances.
let _expandedSubagentsGCDone = false;
function _gcExpandedSubagentsOnce() {
  if (_expandedSubagentsGCDone) return;
  _expandedSubagentsGCDone = true;
  const groups = new Set(sessionMap.keys());
  for (const session of sessionMap.values()) {
    if (session.parentSessionId && session.workflowRunId) groups.add('workflow:' + session.parentSessionId + ':' + session.workflowRunId);
  }
  try {
    const raw = new Set(JSON.parse(localStorage.getItem('expandedSubagents') || '[]'));
    const pruned = new Set([...raw].filter(id => groups.has(id)));
    if (pruned.size !== raw.size) {
      localStorage.setItem('expandedSubagents', JSON.stringify([...pruned]));
    }
  } catch {} // eslint: allowEmptyCatch
  try {
    const raw = new Set(JSON.parse(localStorage.getItem('expandedSubagentRest') || '[]'));
    const pruned = new Set([...raw].filter(k => !k.startsWith('p:') || groups.has(k.slice(2))));
    if (pruned.size !== raw.size) {
      localStorage.setItem('expandedSubagentRest', JSON.stringify([...pruned]));
    }
  } catch {} // eslint: allowEmptyCatch
}

function getExpandedSubagents() {
  _gcExpandedSubagentsOnce();
  try {
    return new Set(JSON.parse(localStorage.getItem('expandedSubagents') || '[]'));
  } catch (e) { return new Set(); }
}

function saveExpandedSubagents(set) {
  try {
    localStorage.setItem('expandedSubagents', JSON.stringify([...set]));
  } catch (e) {}
}

// see .ai/contexts/subagent-observability.md (capped subagent lists)
const SUBAGENT_PREVIEW_COUNT = 10;

function getExpandedSubagentRest() {
  _gcExpandedSubagentsOnce();
  try {
    return new Set(JSON.parse(localStorage.getItem('expandedSubagentRest') || '[]'));
  } catch { return new Set(); } // eslint: allowEmptyCatch
}

function saveExpandedSubagentRest(set) {
  try {
    localStorage.setItem('expandedSubagentRest', JSON.stringify([...set]));
  } catch {} // eslint: allowEmptyCatch
}

// Subagent type → accent color (background / border)
const SUBAGENT_TYPE_COLORS = {
  explore:   { bg: 'var(--explore-alpha-018)',  border: 'var(--state-explore)' },
  plan:      { bg: 'var(--accent-secondary-alpha-02)', border: 'var(--accent)' },
  implement: { bg: 'var(--implement-alpha-018)',  border: 'var(--agent-implement)' },
  review:    { bg: 'var(--review-alpha-018)',  border: 'var(--agent-review)' },
  test:      { bg: 'var(--error-alpha-018)', border: 'var(--agent-test)' },
  default:   { bg: 'var(--muted-alpha-015)', border: 'var(--agent-default)' },
};

function subagentTypeColor(type) {
  const key = (type || '').toLowerCase();
  return SUBAGENT_TYPE_COLORS[key] || SUBAGENT_TYPE_COLORS.default;
}

// --- Live subagent tracking — see .ai/contexts/subagent-observability.md ---
// parentSessionId → Map<agentId, Map<source, lastSeenAtMs>>.
const activeSubagentsByParent = window.taskRegistry?.agentView || new Map();

function isSubagentActive(parentSessionId, agentId) {
  const map = activeSubagentsByParent.get(parentSessionId);
  return !!map && map.has(agentId);
}

// remote-ssh/local-transcript parents have no PTY to feed activeSubagentsByParent — see .ai/contexts/subagent-observability.md
function parentHasActiveSubagent(parentSessionId) {
  const map = activeSubagentsByParent.get(parentSessionId);
  if (map && map.size > 0) return true;
  if (window.taskRegistry?.known(parentSessionId)) return false;
  if (typeof remoteSessionStates !== 'undefined') {
    const remote = remoteSessionStates.get(parentSessionId);
    if (remote && remote.snapshot().agentsBusy) return true;
  }
  if (typeof localTranscriptStates !== 'undefined') {
    const local = localTranscriptStates.get(parentSessionId);
    if (local && local.snapshot().agentsBusy) return true;
  }
  return false;
}

function pruneStaleSubagents() {
  const cutoff = Date.now() - SUBAGENT_LIVE_TTL_MS;
  for (const [parentId, map] of activeSubagentsByParent) {
    for (const [agentId, sources] of map) {
      for (const [source, at] of sources) {
        if (source !== 'cli-task' && at < cutoff) releaseSubagentSource(parentId, agentId, source, 'ttl');
      }
    }
  }
  if (window.ATRACE) window.atrace('subagents.prune', null, { map: 'activeSubagentsByParent', cutoff, parents: activeSubagentsByParent.size, agents: [...activeSubagentsByParent.values()].reduce((n, m) => n + m.size, 0), fn: 'pruneStaleSubagents' });
}

let subagentTtlTimer = null;

function scheduleSubagentTtlTick() {
  if (subagentTtlTimer) return;
  const oldest = window.taskRegistry?.oldestFallback() ?? Infinity;
  if (oldest === Infinity) return;
  const delay = Math.max(1, oldest + SUBAGENT_LIVE_TTL_MS + 1 - Date.now());
  subagentTtlTimer = setTimeout(runSubagentTtlTick, delay);
}

function runSubagentTtlTick() {
  subagentTtlTimer = null;
  const tracked = [];
  for (const [parentId, map] of activeSubagentsByParent) {
    for (const agentId of map.keys()) tracked.push([parentId, agentId]);
  }
  pruneStaleSubagents();
  for (const [parentId, agentId] of tracked) {
    if (!isSubagentActive(parentId, agentId)) reflectSubagentRunningState(parentId, agentId);
  }
  scheduleSubagentTtlTick();
}

// see .ai/contexts/subagent-observability.md (PTY cleanup provenance)
function releaseSubagentSource(parentSessionId, agentId, source, via) {
  const map = activeSubagentsByParent.get(parentSessionId);
  const sources = map?.get(agentId);
  if (!sources || (source !== undefined && !sources.has(source))) return;
  const from = Math.max(...sources.values());
  window.taskRegistry?.release(parentSessionId, agentId, source);
  const to = sources.size ? Math.max(...sources.values()) : null;

  if (window.ATRACE) window.atrace('recv.subagent-completed', parentSessionId, { map: 'activeSubagentsByParent', op: to === null ? 'delete' : 'set', agentId, from, to, source, via, fn: 'releaseSubagentSource' });
  reflectSubagentRunningState(parentSessionId, agentId);
}

function clearActiveSubagentsFor(parentSessionId, source) {
  const map = activeSubagentsByParent.get(parentSessionId);
  if (!map) return;
  for (const agentId of [...map.keys()]) releaseSubagentSource(parentSessionId, agentId, source, 'parent-cleared');
}

function rekeyActiveSubagents(oldId, newId) {
  window.taskRegistry?.rekey(oldId, newId);
}

function caretIdFor(parentSessionId) {
  return 'sub-caret-' + parentSessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function subagentDomId(parentSessionId, agentId) {
  return 'si-sub:' + parentSessionId + ':' + agentId;
}

function updateSessionSubagentCount(item, session) {
  if (!item) return;
  const count = window.taskRegistry?.runningAgentCount(rowSessionIds(session)) || 0;
  let text = item.querySelector('.session-subagent-count');
  if (!count) {
    text?.remove();
    return;
  }
  if (!text) {
    text = document.createElement('div');
    text.className = 'session-subagent-count';
    item.querySelector('.session-info').appendChild(text);
  }
  text.textContent = `${count} subagent${count === 1 ? '' : 's'} running`;
  text.setAttribute('aria-label', text.textContent);
}

function reflectSubagentRunningState(parentSessionId, agentId) {
  // Mirror the live-subagent count into the local-pty adapter — see .ai/contexts/session-state.md ("The local-pty adapter")
  if (typeof syncLocalPtyAgentsBusy === 'function') {
    const localMap = activeSubagentsByParent.get(parentSessionId);
    syncLocalPtyAgentsBusy(parentSessionId, !!(localMap && localMap.size > 0));
  }
  const parentEl = sessionItemEl(parentSessionId);
  const parentRow = parentEl && sessionMap.get(parentEl.dataset.sessionId);
  setHasBusyAgents(parentEl, rowSessionIds(parentRow || { sessionId: parentSessionId }).some(parentHasActiveSubagent));
  updateSessionSubagentCount(parentEl, parentRow || { sessionId: parentSessionId });
  // see .ai/contexts/subagent-observability.md
  if (parentEl) paintSessionIcon(parentEl.querySelector('.session-icon'), parentSessionId);
  if (window.ATRACE) {
    const running = isSubagentActive(parentSessionId, agentId);
    const el = document.getElementById(subagentDomId(parentSessionId, agentId));
    const caret = document.getElementById(caretIdFor(parentSessionId));
    window.atrace('class.subagent', parentSessionId, { agentId, running, childEl: el ? el.id : null, caretEl: caret ? caret.id : null, parentEl: parentEl ? parentEl.id : null, 'has-busy-agents': parentHasActiveSubagent(parentSessionId), fn: 'reflectSubagentRunningState' });
  }
}

// single write path into activeSubagentsByParent, sole emitter of recv.subagent-spawned — see docs/activity-trace.md
function noteSubagentActivity(parentSessionId, agentId, source, extra) {
  const previous = activeSubagentsByParent.get(parentSessionId)?.get(agentId);
  const from = previous ? Math.max(...previous.values()) : null;
  if (!window.taskRegistry?.note(parentSessionId, agentId, source || 'local-ipc', extra || {})) return;
  if (window.ATRACE) window.atrace('recv.subagent-spawned', parentSessionId, { map: 'activeSubagentsByParent', op: 'set', agentId, from, applied: true, source: source || 'local-ipc', fn: 'noteSubagentActivity', ...(extra || {}) });
  scheduleSubagentTtlTick();
  reflectSubagentRunningState(parentSessionId, agentId);
}

(function initSubagentLiveListeners() {
  if (!window.api) return; // guard for test/non-Electron contexts without preload

  if (typeof window.api.onSubagentSpawned === 'function') {
    window.api.onSubagentSpawned((payload) => {
      const { parentSessionId, agentId, _heartbeat } = payload || {};
      if (!parentSessionId || !agentId) return;
      const map = activeSubagentsByParent.get(parentSessionId);
      const sources = _heartbeat
        ? ['local-ipc', 'attached-ipc'].filter(source => map?.get(agentId)?.has(source))
        : [openSessions.get(parentSessionId)?.attach ? 'attached-ipc' : 'local-ipc'];
      if (!sources.length) {
        if (window.ATRACE) window.atrace('recv.subagent-spawned', parentSessionId, { map: 'activeSubagentsByParent', op: 'ignore', agentId, heartbeat: true, applied: false, reason: 'heartbeat-for-untracked-agent', fn: 'onSubagentSpawned' });
        return;
      }
      for (const source of sources) {
        noteSubagentActivity(parentSessionId, agentId, source, { subagentType: payload.subagentType, bootstrap: !!payload._bootstrap, heartbeat: !!_heartbeat });
      }
    });
  }

  if (typeof window.api.onSubagentCompleted === 'function') {
    window.api.onSubagentCompleted((payload) => {
      const { parentSessionId, agentId } = payload || {};
      if (!parentSessionId || !agentId) return;
      releaseSubagentSource(parentSessionId, agentId, 'local-ipc', 'ipc');
      releaseSubagentSource(parentSessionId, agentId, 'attached-ipc', 'ipc');
    });
  }
})();

function buildSubagentItem(session) {
  const item = document.createElement('div');
  item.className = 'sidebar-subagent session-item js-stateful';
  item.id = 'si-' + session.sessionId;
  setNeedsAttention(item, attentionSessions.has(session.sessionId));
  setResponseReady(item, responseReadySessions.has(session.sessionId));
  setCliBusy(item, !!sessionBusyState.get(session.sessionId));
  if (window.ATRACE) window.atrace('class.render', session.sessionId, { el: item.id, cls: item.className, parent: session.parentSessionId || null, agentId: session.agentId || null, fn: 'buildSubagentItem' });
  item.dataset.sessionId = session.sessionId;
  item.dataset.subagent = '1';

  const { bg, border } = subagentTypeColor(session.subagentType);
  item.style.borderLeftColor = border;

  const row = document.createElement('div');
  row.className = 'session-row';

  const typePill = document.createElement('span');
  typePill.className = 'sidebar-subagent-type';
  typePill.textContent = session.subagentType || 'sub';
  typePill.style.background = bg;
  typePill.style.borderColor = border;

  // One icon slot per row, painted by session-activity-dom.js — see .ai/contexts/session-state.md
  const icon = document.createElement('span');
  icon.className = 'session-icon';
  paintSessionIcon(icon, session.sessionId, session);

  const info = document.createElement('div');
  info.className = 'session-info';

  const summaryEl = document.createElement('div');
  summaryEl.className = 'session-summary';
  summaryEl.textContent = session.description || session.summary || session.aiTitle || session.sessionId;

  const metaEl = document.createElement('div');
  metaEl.className = 'session-meta';
  metaEl.textContent = session.messageCount ? session.messageCount + ' msgs' : '';

  info.appendChild(summaryEl);
  info.appendChild(metaEl);
  appendSearchSnippet(info, [session.sessionId]);

  row.appendChild(typePill);
  row.appendChild(icon);
  row.appendChild(info);
  item.appendChild(row);

  return item;
}

// see .ai/contexts/session-cache.md ("Search")
function appendSearchSnippet(info, ids) {
  if (searchMatchIds === null || !searchSnippets) return;
  const snippet = ids.map(id => searchSnippets.get(id)).find(Boolean);
  if (!snippet) return;
  const el = document.createElement('div');
  el.className = 'session-search-snippet';
  el.innerHTML = escapeHtml(snippet).replace(/&lt;(\/?)mark&gt;/g, '<$1mark>');
  info.appendChild(el);
}

function holdsSearchHit(children) {
  return searchMatchIds !== null && children.some(child => searchMatchIds.has(child.sessionId));
}

const searchGroupChoices = { search: null, open: new Map() };
function searchGroupChoice(key) {
  if (searchGroupChoices.search !== searchMatchIds) {
    searchGroupChoices.search = searchMatchIds;
    searchGroupChoices.open.clear();
  }
  return searchGroupChoices.open.get(key);
}

// see .ai/contexts/subagent-observability.md (capped subagent lists)
function splitSubagentsForPreview(list) {
  if (list.length <= SUBAGENT_PREVIEW_COUNT) return { shown: list, rest: [] };
  const recent = new Set(
    [...list]
      .sort((a, b) => new Date(b.modified || 0) - new Date(a.modified || 0))
      .slice(0, SUBAGENT_PREVIEW_COUNT)
      .map(s => s.sessionId)
  );
  const shown = [];
  const rest = [];
  for (const s of list) {
    if (recent.has(s.sessionId) || isSubagentActive(s.parentSessionId, s.agentId)) shown.push(s);
    else rest.push(s);
  }
  return { shown, rest };
}

// see .ai/contexts/subagent-observability.md (capped subagent lists)
const pendingSubagentRest = new Map();

function appendSubagentRestToggle(container, domKey, stateKey, rest) {
  if (rest.length === 0) return;
  const toggle = document.createElement('div');
  toggle.className = 'subagents-more-toggle js-stateful';
  toggle.id = 'submore-' + domKey;
  toggle.textContent = `+ ${rest.length} more`;
  pendingSubagentRest.set(toggle.id, { stateKey, rest });
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const pending = pendingSubagentRest.get(toggle.id);
    if (!pending) return;
    pendingSubagentRest.delete(toggle.id);
    const frag = document.createDocumentFragment();
    for (const s of pending.rest) frag.appendChild(buildSubagentItem(s));
    toggle.parentNode.insertBefore(frag, toggle);
    toggle.remove();
    const set = getExpandedSubagentRest();
    set.add(pending.stateKey);
    saveExpandedSubagentRest(set);
  });
  container.appendChild(toggle);
}

// Shared by buildSessionsList and buildSlugGroup — see .ai/contexts/subagent-observability.md
function appendSubagentChildren(parentEl, parentSessionId, subagentIndex) {
  const children = subagentIndex && subagentIndex.get(parentSessionId);
  if (!children || children.length === 0) return;
  parentEl.after(buildSubagentGroup(parentSessionId, children));
}

function appendSubagentRows(container, children, domKey, restKey, inWorkflow = false) {
  const workflows = new Map();
  const ordinary = [];
  for (const child of children) {
    if (!inWorkflow && child.workflowRunId) {
      const key = child.parentSessionId + ':' + child.workflowRunId;
      if (!workflows.has(key)) workflows.set(key, []);
      workflows.get(key).push(child);
    } else ordinary.push(child);
  }
  const restExpanded = searchMatchIds !== null || getExpandedSubagentRest().has(restKey);
  const { shown, rest } = restExpanded ? { shown: ordinary, rest: [] } : splitSubagentsForPreview(ordinary);
  for (const child of shown) container.appendChild(buildSubagentItem(child));
  appendSubagentRestToggle(container, domKey, restKey, rest);
  for (const [key, members] of workflows) {
    const group = document.createElement('div');
    group.className = 'sidebar-workflow-group';
    group.id = 'workflow-' + key;
    group.dataset.workflowRunId = members[0].workflowRunId;
    group.appendChild(buildSubagentGroup('workflow:' + key, members, members[0].workflowName || members[0].workflowRunId));
    container.appendChild(group);
  }
}

function buildSubagentGroup(parentSessionId, children, title) {

  const expandedSet = getExpandedSubagents();
  const caretId = caretIdFor(parentSessionId);
  const searching = searchMatchIds !== null;
  const choice = searching ? searchGroupChoice(parentSessionId) : undefined;
  const isExpanded = choice ?? (expandedSet.has(parentSessionId) || holdsSearchHit(children));

  const caret = document.createElement('div');
  caret.className = 'sidebar-children-caret js-stateful';
  caret.id = caretId;
  if (isExpanded) caret.classList.add('expanded');
  caret.innerHTML = `<span class="caret-arrow">&#9654;</span> ${title ? escapeHtml(title) + ' · ' : ''}${children.length} subagent${children.length !== 1 ? 's' : ''}`;

  const domKey = parentSessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const childrenContainer = document.createElement('div');
  childrenContainer.className = 'sidebar-subagents-container js-stateful';
  childrenContainer.id = 'subc-' + domKey;
  childrenContainer.style.display = isExpanded ? '' : 'none';
  if (searching) caret.dataset.searchOpen = childrenContainer.dataset.searchOpen = '1';

  const restKey = 'p:' + parentSessionId;
  appendSubagentRows(childrenContainer, children, domKey, restKey, !!title);

  caret.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = childrenContainer.style.display !== 'none';
    childrenContainer.style.display = open ? 'none' : '';
    caret.classList.toggle('expanded', !open);
    if (searchMatchIds !== null) {
      searchGroupChoice(parentSessionId);
      searchGroupChoices.open.set(parentSessionId, !open);
      return;
    }
    const set = getExpandedSubagents();
    if (open) { set.delete(parentSessionId); } else { set.add(parentSessionId); }
    saveExpandedSubagents(set);
  });

  const fragment = document.createDocumentFragment();
  fragment.append(caret, childrenContainer);
  return fragment;
}

function rowHeadSession(session, head = rowHeadId(session)) {
  const mergedMemberIds = [
    ...(session.mergedMemberIds || []).filter(id => id !== head),
    ...(session.sessionId !== head ? [session.sessionId] : []),
  ];
  return { ...session, sessionId: head, mergedMemberIds };
}

// See .ai/contexts/subagent-observability.md (slug-group orphan-detection fix)
function narrowSessionsToSearch(sessions, matchIds) {
  const matchedParents = new Set();
  for (const s of sessions) {
    if (s.parentSessionId && matchIds.has(s.sessionId)) matchedParents.add(s.parentSessionId);
  }
  return sessions.filter(s => [...rowSessionIds(s), rowHeadId(s)].some(id => matchIds.has(id) || matchedParents.has(id)));
}

function buildSlugGroup(slug, sessions, subagentIndex, project, legacyScheduleScopes) {
  const group = document.createElement('div');
  const id = 'schedule-' + encodeURIComponent(JSON.stringify([project.remoteAlias || '', project.projectPath, slug]));
  const expandedSlugs = getExpandedSlugs();
  try {
    const migrated = new Set(JSON.parse(sessionStorage.getItem('migratedScheduleSlugs') || '[]'));
    if (!migrated.has(id)) {
      migrated.add(id);
      sessionStorage.setItem('migratedScheduleSlugs', JSON.stringify([...migrated]));
      const legacyId = slugId(slug);
      if (!migrated.has(legacyId)) {
        migrated.add(legacyId);
        sessionStorage.setItem('migratedScheduleSlugs', JSON.stringify([...migrated]));
        if (legacyScheduleScopes.get(legacyId)?.size === 1 && expandedSlugs.has(legacyId)) {
          expandedSlugs.add(id);
          sessionStorage.setItem('expandedSlugs', JSON.stringify([...expandedSlugs]));
        }
      }
    }
  } catch {}
  const expanded = expandedSlugs.has(id);
  group.className = expanded ? 'slug-group js-stateful' : 'slug-group collapsed js-stateful';
  group.id = id;

  const mostRecent = sessions.reduce((a, b) =>
    new Date(b.modified) > new Date(a.modified) ? b : a);
  const displayName = slug;
  const mostRecentTime = new Date(mostRecent.modified);
  const timeStr = formatDate(mostRecentTime);

  const header = document.createElement('div');
  header.className = 'slug-group-header';

  const row = document.createElement('div');
  row.className = 'slug-group-row';

  const expand = document.createElement('span');
  expand.className = 'slug-group-expand';
  expand.innerHTML = '<span class="arrow">&#9654;</span>';

  const info = document.createElement('div');
  info.className = 'slug-group-info';

  const nameEl = document.createElement('div');
  nameEl.className = 'slug-group-name';
  nameEl.textContent = displayName;

  const hasScheduledRun = sessions.some(rowHasRunningSchedule);
  const hasRunning = hasScheduledRun || sessions.some(s => rowSessionIds(s).some(id => activePtyIds.has(id)));

  const meta = document.createElement('div');
  meta.className = 'slug-group-meta';
  meta.innerHTML = `<span class="slug-group-dot${hasRunning ? ' running' : ''}"></span><span class="slug-group-count">${sessions.length} sessions</span> ${escapeHtml(timeStr)}`;
  if (hasScheduledRun) meta.querySelector('.slug-group-dot').title = 'Scheduled run in progress';

  const archiveSlugBtn = document.createElement('button');
  archiveSlugBtn.className = 'slug-group-archive-btn';
  archiveSlugBtn.title = 'Archive all sessions in group';
  archiveSlugBtn.innerHTML = ICONS.archive(14);
  if (archivingGroupIds.has(id)) archiveSlugBtn.disabled = true;

  info.appendChild(nameEl);
  info.appendChild(meta);
  row.appendChild(expand);
  row.appendChild(info);
  row.appendChild(archiveSlugBtn);
  header.appendChild(row);

  const sessionsContainer = document.createElement('div');
  sessionsContainer.className = 'slug-group-sessions';

  const promoted = [];
  const rest = [];
  for (const session of sessions) {
    if (rowIsRunning(session, false)) {
      promoted.push(session);
    } else {
      rest.push(session);
    }
  }

  if (promoted.length > 0) {
    group.classList.add('has-promoted');
    for (const session of promoted) {
      const sessionEl = buildSessionItem(session);
      sessionsContainer.appendChild(sessionEl);
      appendSubagentChildren(sessionEl, session.sessionId, subagentIndex);
    }
    if (rest.length > 0) {
      const moreBtn = document.createElement('div');
      moreBtn.className = 'slug-group-more js-stateful';
      moreBtn.id = 'sgm-' + id;
      moreBtn.textContent = `+ ${rest.length} more`;

      const olderDiv = document.createElement('div');
      olderDiv.className = 'slug-group-older js-stateful';
      olderDiv.id = 'sgo-' + id;
      for (const session of rest) {
        const sessionEl = buildSessionItem(session);
        olderDiv.appendChild(sessionEl);
        appendSubagentChildren(sessionEl, session.sessionId, subagentIndex);
      }

      sessionsContainer.appendChild(moreBtn);
      sessionsContainer.appendChild(olderDiv);
    }
  } else {
    for (const session of sessions) {
      const sessionEl = buildSessionItem(session);
      sessionsContainer.appendChild(sessionEl);
      appendSubagentChildren(sessionEl, session.sessionId, subagentIndex);
    }
  }

  group.appendChild(header);
  group.appendChild(sessionsContainer);
  return group;
}

let sidebarRenderKey = null;
const deletingProjectKeys = new Set();
const projectDeletionOperations = new Map();
const completedProjectDeletionKeys = new Set();
const projectDeletionRestoreTargets = new Map();
const projectDeletionWriteKeys = new Map();
window.isDeletedProjectRestoreTarget = item => [...projectDeletionRestoreTargets].some(([key, { ids }]) =>
  ids.has(item?.sessionId) && typeof item.projectPath === 'string' &&
  projectDeletionKey({ projectPath: JSON.parse(key)[0] ? item.projectPath : window.worktreeGroupingPath(item.projectPath), alias: JSON.parse(key)[0] }) === key);
window.clearReappearedProjectDeletionTargets = generation => {
  for (const project of cachedAllProjects) {
    const key = projectDeletionKey(project);
    if (generation > projectDeletionRestoreTargets.get(key)?.loadGeneration) projectDeletionRestoreTargets.delete(key);
  }
};
window.flushDeferredProjectDeletionWrites = () => {
  if (window.projectDeletionWritesBlocked) return;
  const patch = window.projectDeletionDeferredSettings, workingSet = window.projectDeletionDeferredWorkingSet;
  window.projectDeletionDeferredSettings = null;
  window.projectDeletionDeferredWorkingSet = null;
  if (patch) void saveGlobalSettings(patch.patch, { remove: patch.remove }).then(result => {
    if (result === true && patch.patch.showCodexUsage === true) return window.refreshCodexUsage?.();
  }).catch(() => {
    showAppNotice({ id: 'settings-delete-busy', kind: 'error',
      message: 'Settings could not be saved after the project deletion. Open Settings to review your values and save again.',
      actionLabel: 'Open Settings', onAction: () => openSettingsViewer('global') });
  });
  if (workingSet) void window.persistWorkingSet(workingSet).catch(error => console.warn('[switchboard] failed to persist deferred working set', error));
};
let projectDeletionUnavailable = '';
let projectDeletionRecoveryRevision = 0;
const PROJECT_DELETION_RECOVERY_REASON = 'Project deletion is unavailable until recovery of an interrupted deletion finishes';

function projectDeletionKey(project) {
  const host = project.remoteAlias ?? project.host ?? project.alias ?? null;
  let path = project.projectPath || '';
  if (!host) {
    path = path.replace(/\\/g, '/');
    if (window.api.platform === 'win32') path = path.toLowerCase();
  }
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '.') continue;
    if (part === '..') { if (parts.length > 1) parts.pop(); }
    else if (part || !parts.length) parts.push(part);
  }
  path = parts.join('/');
  return JSON.stringify([host, path.replace(/\/+$/, '')]);
}

function isProjectDeleting(project) {
  return deletingProjectKeys.has(projectDeletionKey(project));
}

function paintProjectDeletionBusy(root = document) {
  const headers = new Map([...root.querySelectorAll('.project-header')].map(header => [header.id, header]));
  for (const project of cachedAllProjects) {
    const header = headers.get('ph-' + folderId(project.projectPath, project.remoteAlias));
    if (!header) continue;
    for (const button of header.querySelectorAll('.project-delete-btn, .project-archive-btn, .project-new-btn, .project-stop-all-btn, .project-schedule-btn')) {
      const busy = isProjectDeleting(project);
      if (busy) {
        if (!button.dataset.deleteBusy) {
          button.dataset.deleteWasDisabled = String(button.disabled);
          button.dataset.deleteBusy = 'true';
        }
        if (!button.disabled) button.disabled = true;
      } else if (button.dataset.deleteBusy) {
        button.disabled = button.dataset.deleteWasDisabled === 'true';
        delete button.dataset.deleteBusy; delete button.dataset.deleteWasDisabled;
      }
    }
    const deleting = header.querySelector('.project-delete-btn');
    const title = projectDeletionUnavailable || (isProjectDeleting(project) ? 'Project deletion in progress or unresolved' : 'Delete project from Switchboard');
    if (deleting && deleting.title !== title) deleting.title = title;
  }
  for (const button of document.querySelectorAll('[data-delete-project-key]')) {
    const disabled = deletingProjectKeys.has(button.dataset.deleteProjectKey);
    if (button.disabled !== disabled) button.disabled = disabled;
    const title = projectDeletionUnavailable || (button.disabled ? 'Project deletion in progress or unresolved' : '');
    if (button.title !== title) button.title = title;
  }
}

function setProjectDeletionBusy(project, busy) {
  const key = projectDeletionKey(project);
  if (busy) deletingProjectKeys.add(key); else deletingProjectKeys.delete(key);
  paintProjectDeletionBusy();
}

function setProjectDeletionWritesBlocked(project, blocked) {
  const key = projectDeletionKey(project);
  const count = projectDeletionWriteKeys.get(key) || 0;
  if (blocked && !count) window.projectDeletionWriteEpoch = (window.projectDeletionWriteEpoch || 0) + 1;
  if (blocked) projectDeletionWriteKeys.set(key, count + 1);
  else if (count > 1) projectDeletionWriteKeys.set(key, count - 1);
  else projectDeletionWriteKeys.delete(key);
  window.projectDeletionWritesBlocked = projectDeletionWriteKeys.size > 0;
  window.flushDeferredProjectDeletionWrites();
}

async function projectDeletionPreviewWait(port, read, deadline = Date.now() + PROJECT_DELETE_DIALOG_TIMEOUT_MS) {
  const startedAt = Date.now(), boundMs = Math.max(0, deadline - startedAt);
  let timer;
  const expired = () => new Error(`${port} timed out (${Date.now() - startedAt} ms elapsed; ${boundMs} ms bound). Retry preview, or cancel.`);
  try {
    if (!boundMs) throw expired();
    const value = await Promise.race([Promise.resolve().then(read), new Promise((_, reject) => {
      timer = setTimeout(() => reject(expired()), boundMs);
    })]);
    if (Date.now() >= deadline) throw expired();
    return value;
  } finally { clearTimeout(timer); }
}

async function projectDeletionCall(method, input, { retryRecovery = false, deadline } = {}) {
  const revision = projectDeletionRecoveryRevision;
  const reply = await (method === 'previewProjectDelete'
    ? projectDeletionPreviewWait(method, () => window.api[method](input), deadline).catch(error => {
      if (error.code === 'DISCOVERY_TIMEOUT') throw new Error(projectDeletionPlanReason(error));
      throw error;
    }) : window.api[method](input));
  if (reply?.code === 'NOT_READY') {
    projectDeletionRecoveryRevision++;
    projectDeletionUnavailable = PROJECT_DELETION_RECOVERY_REASON;
  } else if (retryRecovery && reply?.ok && revision === projectDeletionRecoveryRevision) projectDeletionUnavailable = '';
  paintProjectDeletionBusy();
  return reply;
}

function projectDeletionPlanReason(reply) {
  if (projectDeletionUnavailable) return projectDeletionUnavailable;
  if (reply?.code === 'NOT_READY') return PROJECT_DELETION_RECOVERY_REASON;
  if (reply?.code === 'DISCOVERY_TIMEOUT') return `${reply.port || 'previewProjectDelete'} timed out (${reply.elapsedMs ?? '?'} ms elapsed; ${reply.boundMs ?? '?'} ms bound). Retry preview, or cancel.`;
  const plan = reply?.plan;
  if (!plan) return reply?.error || 'Project deletion preview is unavailable. Close and reopen Delete to retry.';
  if (plan.jobs?.some(job => !['running', 'stopped'].includes(job.liveness?.state))) {
    return 'Background worker liveness cannot be verified. Check the Agents view. Stopping a job may not unblock project deletion.';
  }
  if (plan.jobs?.some(job => job.liveness?.state !== 'stopped') || plan.stops?.some(stop => stop.excluded || stop.jobId || stop.scheduleId || stop.evidence?.source === 'job')) {
    return 'Stop the background job from the Agents view first, then reopen Delete project.';
  }
  if (window.api.platform !== 'win32' && plan.stops?.some(stop => stop.evidence?.source === 'pty')) {
    return 'Stopping local terminals for project deletion is available on Windows only. Stop them first, then reopen Delete project.';
  }
  if (plan.refusals?.length) return plan.refusals.map(row => row.error || row.code).join('\n');
  if (!reply.ok || !reply.token || !plan.fingerprint) return reply.error || 'Project deletion is unavailable. Close and reopen Delete to retry.';
  return '';
}

function projectDeletionDetails(reply) {
  const plan = reply.plan;
  return JSON.stringify({ project: plan.project, counts: plan.counts, categories: plan.categories,
    groups: plan.groups, members: plan.members, tabs: plan.tabs, stops: plan.stops, jobs: plan.jobs,
    schedules: plan.schedules, worktrees: plan.worktrees, warnings: plan.warnings, refusals: plan.refusals }, null, 2);
}

function projectDeletionNotice(project, message, action) {
  showAppNotice({ id: 'project-delete:' + projectDeletionKey(project), kind: 'error',
    message: `${project.remoteAlias || project.host || 'Local'} — ${project.projectPath}: ${message}`, ...action });
}

async function settleProjectDeletion(project, result, { historical = false } = {}) {
  const key = projectDeletionKey(project);
  if (result?.state === 'committed' && result.ok && result.invalidation) {
    projectDeletionOperations.delete(key);
    if (!historical) completedProjectDeletionKeys.add(key);
    let refreshed = false;
    try {
      if (!historical) await applyProjectDeletion(result);
      await loadProjects();
      if (result.refresh) throw new Error('Some views could not be refreshed.');
      clearAppNotice('project-delete:' + key);
      refreshed = true;
      completedProjectDeletionKeys.delete(key);
    } catch (error) {
      projectDeletionNotice(project, 'Deletion completed. ' + error.message + ' Reload the window to refresh its views.',
        { actionLabel: 'Reload window', onAction: () => window.location.reload() });
    }
    setProjectDeletionBusy(project, !refreshed);
    return true;
  }
  if (result?.operationId && ['unknown', 'partial'].includes(result.state)) {
    projectDeletionOperations.set(key, { operationId: result.operationId, project, historical });
    setProjectDeletionBusy(project, true);
    projectDeletionNotice(project, `Deletion is ${result.state === 'unknown' ? 'unresolved' : 'partially completed'}. No deletion will be replayed. Reason: ${result.code || 'UNKNOWN'}.\n` +
      JSON.stringify({ completed: result.completed, kept: result.kept, failed: result.failed, skipped: result.skipped,
        stopped: result.stopped, stoppedHistoryUnknown: result.stoppedHistoryUnknown,
        worktrees: result.worktrees, worktreeHistoryUnknown: result.worktreeHistoryUnknown }, null, 2),
    result.state === 'partial' ? { actionLabel: 'Review remaining deletion', onAction: () => {
      projectDeletionOperations.delete(key); setProjectDeletionBusy(project, false);
      const current = cachedAllProjects.find(row => projectDeletionKey(row) === key) || project;
      return confirmAndDeleteProjectFolder(current);
    } } : { actionLabel: 'Check deletion state', onAction: () => reconcileProjectDeletions({ operations: [{ ...project, host: project.remoteAlias ?? project.host ?? null, operationId: result.operationId }] }) });
    return false;
  }
  if (result?.code === 'NOT_READY') {
    const operation = projectDeletionOperations.get(key);
    projectDeletionNotice(project, PROJECT_DELETION_RECOVERY_REASON + '. Reopen Delete or check its state to retry.',
      operation ? { actionLabel: 'Check deletion state', onAction: () => reconcileProjectDeletions({ operations: [
        { operationId: operation.operationId, host: project.remoteAlias ?? project.host ?? null, projectPath: project.projectPath },
      ] }) } : undefined);
  } else {
    const operation = projectDeletionOperations.get(key);
    projectDeletionNotice(project, (result?.error || result?.code || 'Deletion could not be completed.') +
      (result?.refresh ? ' Review a fresh preview before confirming again.' : ' Check the project, then retry.') + '\n' +
      JSON.stringify({ completed: result?.completed, kept: result?.kept, failed: result?.failed, skipped: result?.skipped, stopped: result?.stopped,
        worktrees: result?.worktrees, worktreeHistoryUnknown: result?.worktreeHistoryUnknown }, null, 2),
    operation ? { actionLabel: 'Check deletion state', onAction: () => reconcileProjectDeletions({ operations: [
      { operationId: operation.operationId, host: project.remoteAlias ?? project.host ?? null, projectPath: project.projectPath },
    ] }) } : { actionLabel: 'Review deletion', onAction: () => confirmAndDeleteProjectFolder(project) });
    if (!result?.state) projectDeletionOperations.delete(key);
  }
  if (result?.state === 'notStarted') projectDeletionOperations.delete(key);
  setProjectDeletionBusy(project, projectDeletionOperations.has(key));
  return false;
}

async function reconcileProjectDeletions({ operations = [] } = {}) {
  for (const operation of operations) {
    if (!operation?.operationId || typeof operation.projectPath !== 'string' || !(operation.host === null || typeof operation.host === 'string')) continue;
    const project = { projectPath: operation.projectPath, remoteAlias: operation.host };
    const key = projectDeletionKey(project);
    const historical = projectDeletionOperations.get(key)?.historical ?? true;
    projectDeletionOperations.set(key, { operationId: operation.operationId, project, historical });
    setProjectDeletionBusy(project, true);
    setProjectDeletionWritesBlocked(project, true);
    try {
      const state = await projectDeletionCall('projectDeleteState', { operationId: operation.operationId });
      if (state?.projectPath && projectDeletionKey(state) !== key) throw new Error('Recovered project identity changed. Reload to check again.');
      await settleProjectDeletion(project, state, { historical });
    } catch (error) {
      projectDeletionNotice(project, 'Deletion is unresolved. ' + error.message,
        { actionLabel: 'Check deletion state', onAction: () => reconcileProjectDeletions({ operations: [operation] }) });
    } finally {
      setProjectDeletionWritesBlocked(project, false);
    }
  }
}

async function confirmAndDeleteProjectFolder(project, button, { onUnavailable, onDialogOpen, reuseInitialPreview = false } = {}) {
  if (isProjectDeleting(project) || completedProjectDeletionKeys.has(projectDeletionKey(project))) return false;
  if (archivingGroupIds.has('ph-' + folderId(project.projectPath, project.remoteAlias)) ||
    project.sessions?.some(session => archivingSessionIds.has(session.sessionId))) {
    projectDeletionNotice(project, 'An archive is in progress. Wait for it to finish, then retry.'); return false;
  }
  setProjectDeletionBusy(project, true);
  let accepted = false, unresolved = false;
  const deadline = Date.now() + PROJECT_DELETE_DIALOG_TIMEOUT_MS;
  try {
    await projectDeletionPreviewWait('flushProjectDeletionWrites', () => window.flushProjectDeletionWrites?.(), deadline);
    let worktreeChoices = [];
    const request = options => ({ projectPath: project.projectPath, ...(project.folder ? { folderKey: project.folder } : {}),
      worktrees: worktreeChoices.filter((row, i) => options['worktree:' + i]).map(row => row.path),
      options: { sessions: options.sessions, settings: options.settings, schedules: false, transcripts: false, stopBackgroundJobs: false } });
    const initialValues = reuseInitialPreview ? {
      sessions: window.readRememberedChoice('deleteProject.sessions') === '1',
      settings: window.readRememberedChoice('deleteProject.settings') !== '0',
    } : { sessions: false, settings: false };
    const initialRequest = request(initialValues);
    const capabilities = await projectDeletionCall('previewProjectDelete', initialRequest, { retryRecovery: true, deadline });
    const initialReason = projectDeletionPlanReason(capabilities);
    const unavailableChoice = ['sessions', 'settings'].some(id => initialValues[id] && capabilities?.plan?.categories[id]?.available === false);
    if (!capabilities?.plan || (onUnavailable && initialReason && !unavailableChoice)) {
      if (onUnavailable) onUnavailable(capabilities, initialReason);
      else projectDeletionNotice(project, initialReason);
      return false;
    }
    let initialPreview = reuseInitialPreview ? capabilities : null;
    const categories = capabilities.plan.categories;
    worktreeChoices = (capabilities.plan.worktrees || []).map(row => ({ ...row }));
    onDialogOpen?.();
    const answers = await showChoiceDialog({
      title: 'Delete project from Switchboard?',
      message: [`${project.remoteAlias || 'Local'} — ${capabilities.plan.project.projectPath}`,
        'Choose which app data to discard. Retained session metadata is archived.',
        'Kept on disk: the project folder. Only individually selected linked worktree folders are removed, including their ignored files. All remote server files are kept.',
        'Other transcripts, schedules, memory and .work-files stay on disk. Worktree session metadata grouped under this project is discarded or archived with it. Independently owned worktree history is kept in Switchboard.',
        'Kept schedules may reactivate when you add the project again. Retained transcripts may restore their titles.',
        ...(capabilities.plan.warnings || []).filter(row => row.code === 'WORKTREE_UNAVAILABLE').map(row => 'Worktree inventory unavailable: ' + row.error)],
      choices: [
        { id: 'sessions', label: 'Discard session names, pins and app metadata', checked: false, rememberKey: 'deleteProject.sessions',
          disabled: categories.sessions?.available !== true, disabledReason: categories.sessions?.reason || 'Session metadata is unavailable' },
        { id: 'settings', label: 'Delete project settings', checked: true, rememberKey: 'deleteProject.settings',
          disabled: categories.settings?.available !== true, disabledReason: categories.settings?.reason || 'Project settings are unavailable' },
        ...worktreeChoices.map((row, i) => {
          const sessionLabel = row.sessionsKnown === false ? 'uncertain' : (row.sessions || []).map(session => session.sessionId || session.id).join(', ') || 'none';
          const kept = row.main || row.projectDirectory;
          const dirty = row.dirty?.slice(0, 5).join('; ') + (row.dirty?.length > 5 ? `; and ${row.dirty.length - 5} more` : '');
          const status = kept ? '' : ` ${row.statusKnown === false ? 'Status unavailable' : row.dirty?.length ? dirty : 'Clean'}. Sessions: ${sessionLabel}.`;
          const ignored = row.removable ? ` ${row.ignoredCount || 0} ignored entries. Ignored files are removed too.` : '';
          return { id: 'worktree:' + i,
            label: `${row.main ? 'Main checkout (kept)' : kept ? 'Project directory (kept)' : 'Remove worktree from disk'}: ${row.path} — ${row.branch}.${status}${ignored}`,
            checked: false, disabled: row.removable !== true || row.main || row.projectDirectory,
            disabledReason: row.reason ? row.reason : 'This worktree cannot be removed.' };
        }),
      ],
      onChange: async values => {
        const input = request(values), cached = initialPreview;
        initialPreview = null;
        const reply = cached && JSON.stringify(input) === JSON.stringify(initialRequest)
          ? cached : await projectDeletionCall('previewProjectDelete', input);
        if (!reply?.plan) throw new Error(projectDeletionPlanReason(reply));
        for (const id of ['sessions', 'settings']) if (values[id] && reply.plan.categories[id]?.available !== true) {
          throw new Error(reply.plan.categories[id]?.reason || 'This choice is no longer available. Close and reopen Delete.');
        }
        for (const [i, row] of worktreeChoices.entries()) if (values['worktree:' + i]) {
          const fresh = reply.plan.worktrees?.find(item => item.path === row.path);
          if (!fresh?.removable || fresh.main || fresh.projectDirectory || fresh.fingerprint !== row.fingerprint) throw new Error(fresh?.reason || 'Worktree changed. Close and reopen Delete.');
        }
        return reply;
      },
      planDetails: projectDeletionDetails, planUnavailable: projectDeletionPlanReason, planWaitManaged: true,
      confirmLabel: 'Delete project', danger: true, initialFocus: 'cancel', returnFocus: button,
      fallbackFocus: () => document.getElementById('sidebar-content'),
    });
    if (!answers) return false;
    if (projectDeletionUnavailable) { projectDeletionNotice(project, projectDeletionUnavailable); return false; }
    accepted = true;
    setProjectDeletionWritesBlocked(project, true);
    await window.flushProjectDeletionWrites?.();
    let result = await projectDeletionCall('deleteProject', { token: answers.plan.token, fingerprint: answers.plan.plan.fingerprint });
    const selectedWorktrees = request(answers).worktrees.length;
    const worktreeTimeout = selectedWorktrees ? PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS
      + selectedWorktrees * (2 * PROJECT_DELETE_WORKTREE_INSPECTION_TIMEOUT_MS + DIRECTORY_SCAN_MS + PROJECT_DELETE_WORKTREE_REMOVE_TIMEOUT_MS) : 0;
    const stateDeadline = Date.now() + PROJECT_DELETE_FOLLOWUP_TIMEOUT_MS + worktreeTimeout;
    while (result?.operationId && result.code === 'EXECUTION_PENDING') {
      const operationId = result.operationId;
      try {
        const next = await projectDeletionPreviewWait('projectDeleteState',
          () => projectDeletionCall('projectDeleteState', { operationId }), stateDeadline);
        if (next?.operationId && next.operationId !== operationId) throw new Error('Deletion operation identity changed.');
        result = next?.operationId === operationId && next.state ? next : { ...result, code: next?.code || 'STATE_READ_UNAVAILABLE' };
      } catch (error) {
        result = { ...result, code: 'STATE_READ_UNAVAILABLE', error: error.message };
      }
    }
    return await settleProjectDeletion(project, result);
  } catch (error) {
    unresolved = accepted;
    if (!accepted && onUnavailable) { onUnavailable(error, error.message); return false; }
    projectDeletionNotice(project, error.message + (accepted ? ' The outcome is unresolved. Reload to recover its state; do not repeat deletion.' : ' Reopen Delete to retry.'),
      accepted ? { actionLabel: 'Reload window', onAction: () => window.location.reload() } : undefined);
    return false;
  } finally {
    if (accepted) setProjectDeletionWritesBlocked(project, false);
    if (!unresolved && !projectDeletionOperations.has(projectDeletionKey(project)) && !completedProjectDeletionKeys.has(projectDeletionKey(project))) setProjectDeletionBusy(project, false);
    if (!onUnavailable && (!button?.isConnected || button.disabled)) {
      const target = document.getElementById('ph-' + folderId(project.projectPath, project.remoteAlias)) || document.getElementById('sidebar-content');
      if (target) { target.tabIndex = -1; target.focus(); }
    }
  }
}

let sidebarRenderPayload = null;
let sidebarRenderAllProjects = null;
let sidebarRenderDirty = true;
let sidebarScheduleRuns = new Map();
const sidebarRenderObserver = new MutationObserver(() => { sidebarRenderDirty = true; });
sidebarRenderObserver.observe(document.getElementById('sidebar-content'), { subtree: true, childList: true, attributes: true, characterData: true });

function sidebarRenderInputs(projects) {
  const now = Date.now();
  const storageEntries = Object.keys(localStorage)
    .filter(key => key === 'expandedSubagents' || key === 'expandedSubagentRest' || key.startsWith('orphanExpanded:'))
    .sort().map(key => [key, localStorage.getItem(key)]);
  const activity = projects.map(project => project.sessions.map(session => {
    const ids = [...new Set([...rowSessionIds(session), rowHeadId(session)])];
    const snapshot = mergedRowSnapshot(rowSessionIds(session), session.sessionId,
      storedActivitySnapshot(session.sessionId, session), session);
    const remoteAttention = !session.parentSessionId && ids.map(remoteAttentionSnapshot).find(Boolean);
    const label = typeof backgroundActivityLabel === 'function' ? backgroundActivityLabel(rowHeadId(session), snapshot, session)
      : session.bgJobId ? { text: 'Activity unavailable', title: `${renderSessionIcon(snapshot).title}\nJob activity unavailable` } : null;
    const descriptor = localSessionForStatus(rowHeadId(session), session);
    return [renderSessionIcon(remoteAttention || snapshot),
    !!snapshot.attention || !!remoteAttention, !!snapshot.responseReady, !!snapshot.unseenWrittenActivity,
    !!snapshot.busy, snapshot.liveness === 'alive' || !!(session.remoteAlias && isRemoteSessionAlive(session)),
    ids.some(parentHasActiveSubagent), ids.some(isDormantSession),
    typeof bgAgentSessionIds !== 'undefined' && ids.some(id => bgAgentSessionIds.has(String(id).toLowerCase())),
    session.parentSessionId ? [attentionSessions.has(session.sessionId), responseReadySessions.has(session.sessionId),
      !!sessionBusyState.get(session.sessionId)] : rowLifecycleLabel(session.sessionId, remoteAttention || snapshot, session),
    isSubagentActive(session.parentSessionId, session.agentId),
    window.taskRegistry?.runningAgentCount(rowSessionIds(session)) || 0,
    planSessionDetach(session).targets.length > 0,
    olderArchiveKeepReason(session),
    label && [label.title, label.text],
    descriptor && [descriptor.status, descriptor.waitingFor],
    new Date(session.modified).getTime() >= now - sessionMaxAgeDays * 86400000];
  }));
  return [activity, renderProjects.hiddenSettings, activeSessionId, [...activePtyIds], [...pendingSessions.keys()],
    [...openSessions].map(([id, entry]) => [id, !!entry.closed]),
    sortedOrder, searchMatchIds && [...searchMatchIds], searchMatchProjectPaths && [...searchMatchProjectPaths],
    showStarredOnly, showRunningOnly, showTodayOnly, visibleSessionCount, sessionMaxAgeDays,
    typeof showArchived !== 'undefined' && showArchived,
    typeof searchInput !== 'undefined' ? searchInput.value : '',
    [...getExpandedSlugs()], storageEntries,
    projects.map(project => remoteHostLabel(project.remoteAlias)),
    [...archivingSessionIds], [...archivingGroupIds], [...deletingProjectKeys], projectDeletionUnavailable,
    Math.floor(now / 30000), new Date(now).toDateString()];
}

renderProjects.unchanged = projects => {
  if (sidebarRenderPayload !== JSON.stringify(projects)) return false;
  if (sidebarRenderAllProjects !== JSON.stringify(cachedAllProjects)) return false;
  if (sidebarRenderObserver.takeRecords().length) sidebarRenderDirty = true;
  return !sidebarRenderDirty && sidebarRenderKey === JSON.stringify(sidebarRenderInputs(projects));
};

function archivedCounts(projects, entries = [], kinds = {}, folders = {}) {
  return {
    sessions: new Set(projects.flatMap(project => project.sessions.filter(session => session.archived && !session.parentSessionId).map(session => session.sessionId))).size,
    projects: new Set([...entries, ...Object.keys(folders)].filter(entry => kinds[entry] !== 'delete')).size,
  };
}

function renderProjects(projects, resort, { keepFocus = false } = {}) {
  const scheduleRuns = new Map();
  const changedScheduleItems = new Set();
  for (const project of projects) {
    for (const session of project.sessions.filter(rowHasRunningSchedule)) {
      const itemId = session.scheduleSlug
        ? 'schedule-' + encodeURIComponent(JSON.stringify([project.remoteAlias || '', project.projectPath, session.scheduleSlug]))
        : 'si-' + session.sessionId;
      const key = JSON.stringify([projectStateKey(project), itemId]);
      if (!scheduleRuns.has(key)) scheduleRuns.set(key, []);
      scheduleRuns.get(key).push([session.sessionId, [...session.runningScheduleIds].sort()]);
    }
  }
  for (const [key, runs] of scheduleRuns) scheduleRuns.set(key, JSON.stringify(runs.sort()));
  for (const key of new Set([...scheduleRuns.keys(), ...sidebarScheduleRuns.keys()])) {
    if (scheduleRuns.get(key) !== sidebarScheduleRuns.get(key)) changedScheduleItems.add(key);
  }
  sidebarScheduleRuns = scheduleRuns;
  const inputProjects = projects;
  sidebarRenderKey = null;
  sidebarRenderPayload = null;
  sidebarRenderAllProjects = null;
  sidebarRenderDirty = true;
  pruneStaleSubagents();
  pendingSubagentRest.clear();
  const legacyScheduleScopes = new Map();
  for (const project of [...cachedAllProjects, ...projects]) {
    for (const session of project.sessions) {
      const slug = session.scheduleSlug;
      if (session.parentSessionId || typeof slug !== 'string' || !slug) continue;
      const legacyId = slugId(slug);
      if (!legacyScheduleScopes.has(legacyId)) legacyScheduleScopes.set(legacyId, new Set());
      legacyScheduleScopes.get(legacyId).add(JSON.stringify([project.remoteAlias || '', project.projectPath, slug]));
    }
  }
  // see .ai/contexts/session-cache.md ("Remote hosts — busy spinner (issue #242)")
  for (const project of projects) {
    for (const session of project.sessions) seedRemoteActivity(session, project.remoteHostError);
  }
  const newSidebar = document.createElement('div');

  // Sort project groups using sortedOrder as source of truth
  if (!resort && sortedOrder.length > 0) {
    const orderIndex = new Map(sortedOrder.map((e, i) => [projectStateKey(e), i]));
    projects = [...projects].sort((a, b) => {
      const aPos = orderIndex.get(projectStateKey(a));
      const bPos = orderIndex.get(projectStateKey(b));
      if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
      if (aPos === undefined && bPos !== undefined) return -1;
      if (aPos !== undefined && bPos === undefined) return 1;
      return 0;
    });
  }
  // projects are now in the correct order (data order for resort, preserved order otherwise)

  // see .ai/contexts/session-cache.md ("Archived projects", worktree nesting)
  const nestKey = (project, projectPath = project.projectPath) => (project.remoteAlias || '') + '|' + projectPath;
  const listedGroups = new Set(projects.map(p => nestKey(p)));
  const worktreeMap = new Map(); // nestKey(parent) → [worktreeProject, ...]
  const worktreeSet = new Set();
  for (const project of projects) {
    const parentPath = worktreeParentPath(project.projectPath);
    if (parentPath === null) continue;
    if (project.hiddenRepository) {
      worktreeSet.add(nestKey(project));
      continue;
    }
    const parentKey = nestKey(project, parentPath);
    if (!listedGroups.has(parentKey)) continue;
    if (!worktreeMap.has(parentKey)) worktreeMap.set(parentKey, []);
    worktreeMap.get(parentKey).push(project);
    worktreeSet.add(nestKey(project));
  }

  const newSortedOrder = [];

  // Build subagent child index from all sessions in this project: parentSessionId → [sessions]
  function buildSubagentIndex(sessions) {
    const owners = new Map();
    for (const s of sessions) {
      if (!s.parentSessionId) owners.set(s.sessionId, s.sessionId);
    }
    for (const s of sessions) {
      if (s.parentSessionId) continue;
      for (const id of [...rowSessionIds(s), rowHeadId(s)]) if (!owners.has(id)) owners.set(id, s.sessionId);
    }
    const index = new Map();
    for (const s of sessions) {
      if (s.parentSessionId) {
        const parentId = owners.get(s.parentSessionId) || s.parentSessionId;
        if (!index.has(parentId)) index.set(parentId, []);
        index.get(parentId).push(s);
      }
    }
    return index;
  }

  // Process a project's sessions: filter, sort, slug-group, order, and truncate.
  // Returns { filtered, visible, older, sortOrderEntry } or null if project should be skipped.
  function processProjectSessions(project, resort) {
    // Separate subagents from top-level sessions
    const allSessions = project.sessions;
    const subagentIndex = buildSubagentIndex(allSessions);
    let filtered = allSessions.filter(s => !s.parentSessionId);
    if (showStarredOnly) filtered = filtered.filter(s => s.starred);
    if (showRunningOnly) filtered = filtered.filter(s => rowIsRunning(s, false));
    if (showTodayOnly) {
      const now = new Date();
      const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      filtered = filtered.filter(s => {
        if (!s.modified) return false;
        const d = new Date(s.modified);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` === todayStr;
      });
    }
    const anyFilterActive = showStarredOnly || showRunningOnly || showTodayOnly || searchMatchIds !== null;
    // see .ai/contexts/subagent-observability.md
    const keepForOrphanSubagents = subagentIndex.size > 0 && !showStarredOnly && !showRunningOnly && !showTodayOnly;
    if (filtered.length === 0 && !project._projectMatchedOnly && !keepForOrphanSubagents && (project.sessions.length > 0 || anyFilterActive)) return null;

    // Sort
    filtered = [...filtered].sort((a, b) => {
      const aRunning = rowIsRunning(a);
      const bRunning = rowIsRunning(b);
      const aPri = (a.starred && aRunning ? 3 : aRunning ? 2 : a.starred ? 1 : 0);
      const bPri = (b.starred && bRunning ? 3 : bRunning ? 2 : b.starred ? 1 : 0);
      if (aPri !== bPri) return bPri - aPri;
      return new Date(b.modified) - new Date(a.modified);
    });

    // Slug grouping
    const slugMap = new Map();
    const ungrouped = [];
    for (const session of filtered) {
      const scheduled = typeof session.scheduleSlug === 'string' && session.scheduleSlug.length > 0;
      const slug = scheduled ? session.scheduleSlug : null;
      if (slug) {
        if (!slugMap.has(slug)) slugMap.set(slug, []);
        slugMap.get(slug).push(session);
      } else {
        ungrouped.push(session);
      }
    }
    const allItems = [];
    for (const session of ungrouped) {
      const isRunning = rowIsRunning(session);
      allItems.push({ sortTime: new Date(session.modified).getTime(), pinned: !!session.starred, running: isRunning, dormant: rowSessionIds(session).some(isDormantSession), element: buildSessionItem(session) });
    }
    for (const [slug, sessions] of slugMap) {
      const mostRecentTime = Math.max(...sessions.map(s => new Date(s.modified).getTime()));
      const hasRunning = sessions.some(s => rowIsRunning(s));
      const hasPinned = sessions.some(s => s.starred);
      const hasDormant = sessions.some(s => rowSessionIds(s).some(isDormantSession));
      const element = buildSlugGroup(slug, sessions, subagentIndex, project, legacyScheduleScopes);
      allItems.push({ sortTime: mostRecentTime, pinned: hasPinned, running: hasRunning, dormant: hasDormant, element });
    }

    // Sort render items
    const prevEntry = sortedOrder.find(e => projectStateKey(e) === projectStateKey(project));
    if (resort || !prevEntry) {
      allItems.sort((a, b) => {
        const aPri = (a.pinned && a.running ? 3 : a.running ? 2 : a.pinned ? 1 : 0);
        const bPri = (b.pinned && b.running ? 3 : b.running ? 2 : b.pinned ? 1 : 0);
        if (aPri !== bPri) return bPri - aPri;
        return b.sortTime - a.sortTime;
      });
    } else {
      const orderIndex = new Map(prevEntry.itemIds.map((id, i) => [id, i]));
      allItems.sort((a, b) => {
        const aPos = orderIndex.get(a.element.id);
        const bPos = orderIndex.get(b.element.id);
        if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
        if (aPos === undefined && bPos !== undefined) return -1;
        if (aPos !== undefined && bPos === undefined) return 1;
        return b.sortTime - a.sortTime;
      });
      const changed = allItems.filter(item => changedScheduleItems.has(JSON.stringify([projectStateKey(project), item.element.id])));
      for (const item of changed) {
        allItems.splice(allItems.indexOf(item), 1);
        const priority = candidate => candidate.pinned && candidate.running ? 3 : candidate.running ? 2 : candidate.pinned ? 1 : 0;
        const index = allItems.findIndex(other => priority(item) > priority(other)
          || priority(item) === priority(other) && item.sortTime > other.sortTime);
        allItems.splice(index < 0 ? allItems.length : index, 0, item);
      }
    }

    // Truncate
    let visible = [];
    let older = [];
    if (searchMatchIds !== null || showStarredOnly || showRunningOnly || showTodayOnly) {
      visible = allItems;
    } else {
      let count = 0;
      const ageCutoff = Date.now() - sessionMaxAgeDays * 86400000;
      for (const item of allItems) {
        if (item.running || item.pinned || item.dormant || (count < visibleSessionCount && item.sortTime >= ageCutoff)) {
          visible.push(item);
          count++;
        } else {
          older.push(item);
        }
      }
      if (visible.length === 0 && older.length > 0) { visible = older; older = []; }
    }

    return {
      filtered, visible, older, subagentIndex,
      topLevelIds: new Set(allSessions.filter(s => !s.parentSessionId).map(s => s.sessionId)),
      sortOrderEntry: { projectPath: project.projectPath, ...(project.remoteAlias ? { remoteAlias: project.remoteAlias } : {}), itemIds: allItems.map(item => item.element.id) },
    };
  }

  // Build the sessions list DOM (shared between projects and worktrees)
  function buildSessionsList(fId, visible, older, subagentIndex, project, topLevelIds) {
    const sessionsList = document.createElement('div');
    sessionsList.className = 'project-sessions';
    sessionsList.id = 'sessions-' + fId;
    for (const item of visible) {
      sessionsList.appendChild(item.element);
      // Attach subagent children for top-level sessions
      const sid = item.element.dataset && item.element.dataset.sessionId;
      if (sid) appendSubagentChildren(item.element, sid, subagentIndex);
    }
    if (older.length > 0) {
      const moreBtn = document.createElement('div');
      moreBtn.className = 'sessions-more-toggle js-stateful';
      moreBtn.id = 'older-' + fId;
      const moreLabel = document.createElement('button');
      moreLabel.className = 'sessions-more-label';
      moreLabel.setAttribute('aria-expanded', 'false');
      moreLabel.setAttribute('aria-controls', 'older-list-' + fId);
      const archiveOlderBtn = document.createElement('button');
      archiveOlderBtn.className = 'sessions-older-archive-btn';
      archiveOlderBtn.title = 'Archive all older sessions';
      archiveOlderBtn.setAttribute('aria-label', archiveOlderBtn.title);
      archiveOlderBtn.innerHTML = ICONS.archive(14);
      archiveOlderBtn.disabled = archivingGroupIds.has(moreBtn.id);
      moreBtn.append(moreLabel, archiveOlderBtn);
      const olderList = document.createElement('div');
      olderList.className = 'sessions-older js-stateful';
      olderList.id = 'older-list-' + fId;
      olderList.style.display = 'none';
      for (const item of older) {
        olderList.appendChild(item.element);
        const sid = item.element.dataset && item.element.dataset.sessionId;
        if (sid) appendSubagentChildren(item.element, sid, subagentIndex);
      }
      const olderRows = [...olderList.querySelectorAll('.session-item:not([data-subagent]):not(.archived-item)')]
        .map(item => sessionMap.get(item.dataset.sessionId)).filter(Boolean);
      archiveOlderBtn.disabled ||= !olderRows.some(session => !olderArchiveKeepReason(session));
      moreLabel.textContent = `+ ${olderList.querySelectorAll('.session-item:not([data-subagent])').length} older`;
      sessionsList.appendChild(moreBtn);
      sessionsList.appendChild(olderList);
    }

    // Orphan subagents: children whose parentSessionId has no top-level session in this project.
    // see .ai/contexts/subagent-observability.md
    if (subagentIndex) {
      const orphans = [];
      for (const [parentId, kids] of subagentIndex) {
        if (!topLevelIds.has(parentId)) {
          for (const k of kids) orphans.push(k);
        }
      }
      if (orphans.length > 0) {
        // Persist expand/collapse per project. Default = collapsed: this
        // section is rarely the user's focus and can grow long on long-lived
        // projects (this very session has 1300+ orphan subagents).
        const orphanStateKey = 'orphanExpanded:' + projectStateKey(project);
        // see .ai/contexts/subagent-observability.md
        const expanded = searchMatchIds !== null || localStorage.getItem(orphanStateKey) === '1';

        const orphanGroup = document.createElement('div');
        orphanGroup.className = 'sidebar-orphan-subagents' + (expanded ? '' : ' collapsed');
        // Stable id so morphdom reconciles the element instead of rebuilding
        // it from scratch on every render, preventing minor flicker.
        orphanGroup.id = 'orphan-' + fId;

        const orphanLabel = document.createElement('div');
        orphanLabel.className = 'sidebar-orphan-label';
        orphanLabel.innerHTML = `<span class="orphan-caret">&#9656;</span> Orphan subagents <span class="orphan-count">${orphans.length}</span>`;
        orphanLabel.addEventListener('click', () => {
          const isCollapsed = orphanGroup.classList.toggle('collapsed');
          localStorage.setItem(orphanStateKey, isCollapsed ? '0' : '1');
        });
        orphanGroup.appendChild(orphanLabel);

        const restKey = 'o:' + projectStateKey(project);
        appendSubagentRows(orphanGroup, orphans, fId, restKey);
        sessionsList.appendChild(orphanGroup);
      }
    }

    return sessionsList;
  }

  for (const project of projects) {
    // Skip worktree projects — they'll be rendered nested under their parent
    if (worktreeSet.has(nestKey(project))) continue;

    const result = processProjectSessions(project, resort);
    if (!result) continue;
    const { filtered, visible, older, subagentIndex, topLevelIds, sortOrderEntry } = result;
    newSortedOrder.push(sortOrderEntry);
    const fId = folderId(project.projectPath, project.remoteAlias);

    // Build DOM
    const group = document.createElement('div');
    group.className = 'project-group' + (project.missing ? ' missing' : '');
    group.id = fId;

    const header = document.createElement('div');
    header.className = 'project-header js-stateful';
    header.id = 'ph-' + fId;
    const shortName = projectDisplayLabel(project);
    const missingIcon = project.missing ? '<svg class="project-missing-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg> ' : '';
    header.innerHTML = `<span class="arrow">&#9660;</span> ${missingIcon}<span class="project-name">${escapeHtml(shortName)}</span>`;

    // see .ai/contexts/session-cache.md ("Remote hosts — freshness contract")
    if (project.remoteAlias) {
      const state = remoteHostState(project);
      const hostDot = document.createElement('span');
      hostDot.className = 'session-status-dot remote-host-dot ' + state.cls;
      hostDot.title = state.detail;
      header.querySelector('.project-name').after(hostDot);

      // see .ai/contexts/session-cache.md ("Remote hosts backoff" — manual reconnect, issue #252)
      const hostRefreshBtn = document.createElement('button');
      hostRefreshBtn.className = 'remote-host-refresh-btn';
      hostRefreshBtn.title = 'Reconnect ' + remoteHostLabel(project.remoteAlias) + ' now';
      hostRefreshBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>';
      hostDot.after(hostRefreshBtn);
    }

    const scheduleBtn = document.createElement('button');
    scheduleBtn.className = 'project-schedule-btn';
    scheduleBtn.title = 'Create scheduled task';
    scheduleBtn.innerHTML = ICONS.schedule(16);
    header.appendChild(scheduleBtn);

    const settingsBtn = document.createElement('button');
    settingsBtn.className = 'project-settings-btn';
    settingsBtn.title = 'Project settings';
    settingsBtn.innerHTML = ICONS.gear(16);
    header.appendChild(settingsBtn);

    const stopAllBtn = document.createElement('button');
    stopAllBtn.className = 'project-stop-all-btn';
    stopAllBtn.type = 'button';
    stopAllBtn.textContent = 'Stop all';
    stopAllBtn.title = 'Stop all sessions in this folder and its worktrees';
    header.appendChild(stopAllBtn);

    const archiveGroupBtn = document.createElement('button');
    archiveGroupBtn.className = 'project-archive-btn';
    archiveGroupBtn.title = 'Archive folder';
    archiveGroupBtn.innerHTML = ICONS.archive(18);
    if (archivingGroupIds.has(header.id)) archiveGroupBtn.disabled = true;
    header.appendChild(archiveGroupBtn);

    const deleteProjectBtn = document.createElement('button');
    deleteProjectBtn.className = 'project-delete-btn';
    deleteProjectBtn.type = 'button';
    deleteProjectBtn.textContent = 'Delete';
    deleteProjectBtn.title = 'Delete project from Switchboard';
    header.appendChild(deleteProjectBtn);

    if (project.missing) {
      const remapBtn = document.createElement('button');
      remapBtn.className = 'project-remap-btn';
      remapBtn.title = 'Change project path';
      remapBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
      header.appendChild(remapBtn);
    }

    const newBtn = document.createElement('button');
    newBtn.className = 'project-new-btn js-stateful';
    newBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="6" y1="2" x2="6" y2="10"/><line x1="2" y1="6" x2="10" y2="6"/></svg>';
    if (project.remoteAlias) {
      const launch = project.remoteHostProfile && Array.isArray(project.remoteHostProfile.tiers)
        && project.remoteHostProfile.tiers.find(t => t.tier === 'launch');
      if (launch && launch.available) {
        newBtn.title = 'New session on ' + remoteHostLabel(project.remoteAlias);
      } else {
        newBtn.disabled = true;
        newBtn.title = launch && launch.reason
          ? 'New session unavailable on ' + remoteHostLabel(project.remoteAlias) + ': ' + launch.reason
          : 'Read-only mirror of ' + remoteHostLabel(project.remoteAlias) + ' — new sessions must be started on that host';
      }
    } else {
      newBtn.title = 'New session';
      newBtn.setAttribute('aria-haspopup', 'menu');
      newBtn.setAttribute('aria-expanded', 'false');
    }
    header.appendChild(newBtn);

    const sessionsList = buildSessionsList(fId, visible, older, subagentIndex, project, topLevelIds);
    const offerNotice = buildReenableNotice(project, fId);
    if (offerNotice) sessionsList.prepend(offerNotice);

    // see .ai/contexts/session-cache.md ("Sidebar group auto-collapse")
    if (project.missing || project._projectMatchedOnly) autoCollapseHeader(header);
    const ageRuleApplies = !project.missing && !project._projectMatchedOnly && !project.reenableOffer;
    const childRows = [];

    group.appendChild(header);
    group.appendChild(sessionsList);

    // Render nested worktree sub-groups
    const childWorktrees = worktreeMap.get(nestKey(project)) || [];
    for (const wt of childWorktrees) {
      const wtResult = processProjectSessions(wt, resort);
      if (!wtResult) continue;
      newSortedOrder.push(wtResult.sortOrderEntry);

      const wtName = worktreeName(wt.projectPath) || wt.projectPath.split('/').pop();
      const wtFId = folderId(wt.projectPath, wt.remoteAlias);

      const wtGroup = document.createElement('div');
      wtGroup.className = 'worktree-group';
      wtGroup.id = wtFId;

      const wtHeader = document.createElement('div');
      wtHeader.className = 'worktree-header js-stateful';
      wtHeader.id = 'ph-' + wtFId;
      wtHeader.dataset.remoteAlias = wt.remoteAlias || '';
      wtHeader.innerHTML = `<span class="worktree-branch-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8c0-2.76-2.46-5-5.5-5S2 5.24 2 8h2l1-1 1 1h4"/><path d="M13 7.14A5.82 5.82 0 0 1 16.5 6c3.04 0 5.5 2.24 5.5 5h-3l-1-1-1 1h-3"/><path d="M5.89 9.71c-2.15 2.15-2.3 5.47-.35 7.43l4.24-4.25.7-.7.71-.71 2.12-2.12c-1.95-1.96-5.27-1.8-7.42.35"/><path d="M11 15.5c.5 2.5-.17 4.5-1 6.5h4c2-5.5-.5-12-1-14"/></svg></span> <span class="worktree-name">${escapeHtml(wtName)}</span>`;

      const wtStopAllBtn = document.createElement('button');
      wtStopAllBtn.className = 'project-stop-all-btn';
      wtStopAllBtn.type = 'button';
      wtStopAllBtn.textContent = 'Stop all';
      wtStopAllBtn.title = 'Stop all sessions in this worktree';
      wtHeader.appendChild(wtStopAllBtn);

      const wtHideBtn = document.createElement('button');
      wtHideBtn.className = 'worktree-hide-btn';
      wtHideBtn.title = 'Archive project';
      wtHideBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      wtHeader.appendChild(wtHideBtn);

      const wtDeleteBtn = document.createElement('button');
      wtDeleteBtn.className = 'worktree-delete-btn';
      wtDeleteBtn.title = 'Delete worktree from disk';
      wtDeleteBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';
      wtHeader.appendChild(wtDeleteBtn);

      const wtNewBtn = document.createElement('button');
      wtNewBtn.className = 'project-new-btn worktree-new-btn js-stateful';
      wtNewBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5"><line x1="6" y1="2" x2="6" y2="10"/><line x1="2" y1="6" x2="10" y2="6"/></svg>';
      wtNewBtn.title = 'New session in worktree';
      wtNewBtn.setAttribute('aria-haspopup', 'menu');
      wtNewBtn.setAttribute('aria-expanded', 'false');
      wtHeader.appendChild(wtNewBtn);

      const wtSessionsList = buildSessionsList(wtFId, wtResult.visible, wtResult.older, wtResult.subagentIndex, wt, wtResult.topLevelIds);
      wtSessionsList.className = 'worktree-sessions';
      const wtOfferNotice = buildReenableNotice(wt, wtFId);
      if (wtOfferNotice) wtSessionsList.prepend(wtOfferNotice);

      childRows.push(...wtResult.filtered);
      if (!wt.reenableOffer) applyAgeCollapse(wtHeader, () => groupIsStale(wtResult.filtered));

      wtGroup.appendChild(wtHeader);
      wtGroup.appendChild(wtSessionsList);
      sessionsList.appendChild(wtGroup);
    }
    if (ageRuleApplies) applyAgeCollapse(header, () => groupIsStale(filtered) && !childRows.some(row => rowIsRunning(row)));

    newSidebar.appendChild(group);
  }

  if (typeof showArchived !== 'undefined' && showArchived) {
    const [entries, kinds, , folders] = renderProjects.hiddenSettings || [];
    const counts = archivedCounts(cachedAllProjects, entries, kinds, folders);
    const footer = document.createElement('div');
    footer.className = 'sidebar-archived-footer';
    footer.innerHTML = `${counts.sessions} archived session${counts.sessions === 1 ? '' : 's'} · ${counts.projects} archived ${counts.projects === 1 ? 'project or folder' : 'projects and folders'} — <button type="button" class="settings-action-btn">Manage</button>`;
    newSidebar.append(footer);
  }

  // Re-apply active state
  if (activeSessionId) {
    const activeItem = sessionItemEl(activeSessionId, newSidebar);
    if (activeItem) activeItem.classList.add('active');
  }

  revealDormantSessions(newSidebar);
  paintProjectDeletionBusy(newSidebar);

  morphdom(sidebarContent, newSidebar, {
    childrenOnly: true,
    onBeforeElUpdated(fromEl, toEl) {
      // Fast-path: the stateful branches below only apply to a small set of
      // container elements tagged with `js-stateful` at build time. The vast
      // majority of nodes (SVG paths, button children, info divs, etc.) carry
      // none of these classes, so we bail immediately — this alone removes
      // ~589 ms of per-node classList probe overhead on the full 22k-node tree.
      if (!fromEl.classList.contains('js-stateful')) return true;

      if (fromEl.classList.contains('project-new-btn') && fromEl.getAttribute('aria-expanded') === 'true') {
        toEl.setAttribute('aria-expanded', 'true');
      }
      if (fromEl.classList.contains('session-item') && fromEl === document.activeElement) {
        toEl.setAttribute('tabindex', '-1');
      }

      // Skip updating session items that have an active rename input
      if (fromEl.classList.contains('session-item') && fromEl.querySelector('.session-rename-input')) {
        return false;
      }
      if (fromEl.classList.contains('project-header') || fromEl.classList.contains('worktree-header')) {
        carryGroupCollapse(fromEl, toEl);
      }
      if (fromEl.classList.contains('slug-group')) {
        if (fromEl.classList.contains('collapsed')) {
          toEl.classList.add('collapsed');
        } else {
          toEl.classList.remove('collapsed');
        }
      }
      const searchOpen = fromEl.dataset?.searchOpen || toEl.dataset?.searchOpen;
      if (fromEl.classList.contains('sidebar-children-caret') && !searchOpen) {
        if (fromEl.classList.contains('expanded')) {
          toEl.classList.add('expanded');
        } else {
          toEl.classList.remove('expanded');
        }
      }
      if (fromEl.classList.contains('sidebar-subagents-container') && !searchOpen) {
        if (fromEl.style.display !== 'none') {
          toEl.style.display = '';
        } else {
          toEl.style.display = 'none';
        }
      }
      if (fromEl.classList.contains('sessions-older') && fromEl.style.display !== 'none') {
        toEl.style.display = '';
      }
      if (fromEl.classList.contains('sessions-more-toggle') && fromEl.classList.contains('expanded')) {
        toEl.classList.add('expanded');
        const label = toEl.querySelector('.sessions-more-label');
        label.textContent = '- hide older';
        label.setAttribute('aria-expanded', 'true');
      }
      if (fromEl.classList.contains('slug-group-older') && fromEl.style.display !== 'none') {
        toEl.style.display = '';
      }
      if (fromEl.classList.contains('slug-group-more') && fromEl.classList.contains('expanded')) {
        toEl.classList.add('expanded');
      }
      return true;
    },
    getNodeKey(node) {
      return node.id || undefined;
    }
  });

  renderProjects.lastProjects = inputProjects;

  // Save the full sorted order (project order + item order) as source of truth
  sortedOrder = newSortedOrder;

  rebindSidebarEvents(projects);
  const manageArchived = sidebarContent.querySelector('.sidebar-archived-footer button');
  if (manageArchived) manageArchived.onclick = () => openSettingsViewer('global', null, null, { section: 'archived' });
  paintProjectDeletionBusy();
  paintSessionSelection();
  if (typeof refreshGridCardMembers === 'function') refreshGridCardMembers();

  // Restore terminal focus after morphdom DOM updates, but not if the user is
  // interacting with an input/textarea (search box, rename input, dialogs, etc.)
  const ae = document.activeElement;
  const isUserTyping = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable || ae.closest('.modal-overlay'));
  if (activeSessionId && openSessions.has(activeSessionId) && !isUserTyping && !keepFocus) {
    openSessions.get(activeSessionId).terminal.focus();
  }
  sidebarRenderKey = JSON.stringify(sidebarRenderInputs(inputProjects));
  sidebarRenderPayload = JSON.stringify(inputProjects);
  sidebarRenderAllProjects = JSON.stringify(cachedAllProjects);
  sidebarRenderObserver.takeRecords();
  sidebarRenderDirty = false;
}

// see .ai/contexts/session-cache.md ("Archived projects", re-enable offers)
function buildReenableNotice(project, fId) {
  const offer = project.reenableOffer;
  if (!offer || !Array.isArray(offer.names) || offer.names.length === 0) return null;
  const n = offer.names.length;
  const el = document.createElement('div');
  el.className = 'schedule-reenable-notice';
  el.id = 'sro-' + fId;
  const text = document.createElement('div');
  text.className = 'schedule-reenable-text';
  text.textContent = window.schedulesTabEnabled
    ? `${n} schedule${n === 1 ? ' was' : 's were'} turned off when this folder was archived. See the Schedules tab.`
    : `${n} schedule${n === 1 ? ' was' : 's were'} turned off when this folder was archived: ${offer.names.join(', ')}`;
  el.appendChild(text);
  if (Array.isArray(offer.failed) && offer.failed.length > 0) {
    const failed = document.createElement('div');
    failed.className = 'schedule-reenable-failed';
    failed.textContent = 'Could not turn back on: ' + offer.failed.map(f => `${f.name}: ${f.error}`).join('; ');
    el.appendChild(failed);
  }
  const actions = document.createElement('div');
  actions.className = 'schedule-reenable-actions';
  const on = document.createElement('button');
  on.type = 'button';
  on.className = 'schedule-reenable-on';
  on.textContent = 'Turn back on';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'schedule-reenable-dismiss';
  dismiss.textContent = 'Dismiss';
  const show = document.createElement('button');
  show.type = 'button';
  show.className = 'schedule-reenable-show';
  show.textContent = 'Show in Schedules';
  show.addEventListener('click', () => showSchedules(project.projectPath));
  if (window.schedulesTabEnabled) actions.appendChild(show);
  actions.append(on, dismiss);
  el.appendChild(actions);
  return el;
}

const ARCHIVE_INDEXING_MESSAGE = 'Switchboard is still indexing sessions. Archive the folder once indexing has finished.';

function showFolderArchiveUndo(project, groups, archivedAt, rows, didStop, children, disabled, staysEnabled) {
  const id = `archive-folder:${project.remoteAlias || 'local'}:${project.projectPath}`;
  showAppNotice({
    id, kind: 'undo',
    message: [`Folder "${shortProjectPath(project.projectPath)}" archived.`,
      ...(didStop ? ['Stopped processes stay stopped.'] : []),
      ...(children.length ? [`Worktrees archived with it: ${children.map(child => child.projectPath).join(', ')}.`] : []),
      ...(disabled.length ? [window.schedulesTabEnabled
        ? `${disabled.length} schedule${disabled.length === 1 ? '' : 's'} turned off; Undo turns them back on. See the Schedules tab.`
        : `Schedules turned off: ${disabled.join(', ')}. Undo turns them back on.`] : []),
      ...staysEnabled].join(' '),
    actionLabel: 'Undo',
    onAction: async () => {
      try {
        const result = await window.api.undoArchiveProject(groups, archivedAt);
        if (result?.error === 'stale archive Undo') {
          showAppNotice({ id, kind: 'error', message: 'The folder was archived or restored again since; nothing was undone.' });
          return;
        }
        if (!result?.ok) throw new Error(result?.error || 'The backend returned no result');
        for (const session of rows) await persistSessionArchive(session, 0);
        if (result.failed?.length) throw new Error(result.failed.map(failure => `${failure.name}: ${failure.error}`).join('; '));
        await loadProjects();
      } catch (error) {
        showAppNotice({ id: sessionActionNoticeId('Undo Archive folder', project), kind: 'error',
          message: `Undo Archive folder failed for ${sessionActionDescription(project)}: ${error.message}. Review the folder and schedules before retrying.`,
          actionLabel: 'Open Archived', onAction: () => openSettingsViewer('global', null, null, { section: 'archived' }) });
      }
    },
  });
}

// see .ai/contexts/session-cache.md ("Archived projects")
async function archiveProjectFolder(project, button) {
  if (isProjectDeleting(project)) return;
  try {
    const counted = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const alias = project.remoteAlias || null;
    const parent = cachedAllProjects.find(p => (p.remoteAlias || null) === alias && p.projectPath === project.projectPath);
    if (!parent) {
      showSessionActionFailure('Archive folder', project, 'The folder is no longer in the index', 'Use Reindex all sessions, then retry Archive folder.');
      Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
      return;
    }
    const children = cachedAllProjects.filter(p => (p.remoteAlias || null) === alias && worktreeParentPath(p.projectPath) === parent.projectPath);
    const groups = [parent, ...children];
    const groupsArg = groups.map(g => ({ projectPath: g.projectPath, folderKey: g.folder }));
    const sessions = groups.flatMap(g => g.sessions.filter(s => !s.parentSessionId && !s.archived));

    const refuseWhileBusy = () => {
      if (isProjectDeleting(project)) return true;
      if (!sessions.some(s => archivingSessionIds.has(s.sessionId))) return false;
      showSessionActionFailure('Archive folder', project, 'An archive is still in progress', 'Try again when it finishes.');
      return true;
    };
    if (refuseWhileBusy()) return;

    const prepared = await window.planSessionArchive(sessions);
    if (!prepared.ok) {
      surfaceStopFailure(null, prepared.error, prepared.session);
      return;
    }
    const plan = await window.api.getProjectArchivePlan(groupsArg);
    if (!plan || plan.indexing) {
      showSessionActionFailure('Archive folder', project, ARCHIVE_INDEXING_MESSAGE, 'Try again when indexing finishes.');
      return;
    }
    const schedules = plan.schedules || [];
    const disableable = schedules.filter(s => s.disableable);
    const enabledCount = schedules.filter(s => !s.disableable).length;
    const staysEnabled = window.schedulesTabEnabled
      ? (enabledCount ? [`${enabledCount} schedule${enabledCount === 1 ? '' : 's'} stay${enabledCount === 1 ? 's' : ''} enabled; see the Schedules tab`] : [])
      : schedules.filter(s => !s.disableable).map(s => `${s.name} stays enabled: ${s.reason}`);

    const message = ['The folder is hidden from the sidebar until it is added again or a new session starts in it.', ...staysEnabled];
    if (children.length > 0) {
      message.push(`Its ${counted(children.length, 'worktree')} ${children.length === 1 ? 'is' : 'are'} archived with it.`);
    }
    const confirmed = await confirmSessionArchivePlan(sessions, prepared, async current => {
      const choices = [];
      const markedSessions = [];
      const running = current.plans.flatMap(({ session, plan }) => plan.targets.filter(target => !target.attach).map(target =>
        `${cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId}${rowSessionIds(session).length > 1 ? ` (part ${target.sessionId})` : ''}${target.possiblyLive ? ' (possibly running)' : ''} ${target.where}`));
      if (sessions.length > 0) {
        const label = checked => `Archive the ${counted(sessions.length, 'session')}${checked && running.length ? ` — stopped first: ${running.slice(0, 5).join('; ')}${running.length > 5 ? `; +${running.length - 5} more` : ''}` : ''}`;
        const runningParts = current.plans.flatMap(({ session, plan }) => plan.targets.filter(target => !target.attach).map(target =>
          [{ session, label: cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId },
          `${rowSessionIds(session).length > 1 ? ` (part ${target.sessionId})` : ''}${target.possiblyLive ? ' (possibly running)' : ''} ${target.where}`]));
        const labelParts = checked => {
          markedSessions.splice(0, markedSessions.length, ...(checked ? runningParts.slice(0, 5).map(parts => parts[0].session) : []));
          return [`Archive the ${counted(sessions.length, 'session')}`,
          ...(checked && running.length ? [' — stopped first: ', ...runningParts.slice(0, 5).flatMap((parts, i) => [i ? '; ' : '', ...parts]),
            running.length > 5 ? `; +${running.length - 5} more` : ''] : [])];
        };
        choices.push({ id: 'archiveSessions', label, labelParts, checked: true, rememberKey: 'archiveFolder.archiveSessions' });
      }
      if (disableable.length > 0) {
        choices.push({
          id: 'disableSchedules',
          label: window.schedulesTabEnabled
            ? `Disable the ${disableable.length} enabled schedule${disableable.length === 1 ? '' : 's'} (listed in the Schedules tab)`
            : `Disable the ${disableable.length} enabled schedule${disableable.length === 1 ? '' : 's'}: ${disableable.map(s => s.name).join(', ')}`,
          checked: true,
          rememberKey: 'archiveFolder.disableSchedules',
        });
      }

      if (!choices.length && !running.length) return {};
      return showChoiceDialog({
        title: `Archive ${shortProjectPath(parent.projectPath)}?`, sessions: markedSessions,
        message,
        choices,
        confirmLabel: 'Archive folder',
        danger: values => !!values.archiveSessions && running.length > 0,
        initialFocus: running.length ? 'cancel' : 'confirm',
        returnFocus: button,
      });
    });
    if (!confirmed) return;
    if (!confirmed.prepared.ok) {
      surfaceStopFailure(null, confirmed.prepared.error, confirmed.prepared.session);
      return;
    }
    const { result } = confirmed;
    if (refuseWhileBusy()) return;

    const archived = [];
    let didStop = false;
    if (result.archiveSessions) {
      let refused = false;
      const notStopped = [];
      const groupKey = 'ph-' + folderId(project.projectPath, project.remoteAlias);
      const own = sessions.filter(s => !archivingSessionIds.has(s.sessionId));
      const ownIds = new Map(own.map(s => [s, s.sessionId]));
      setGroupArchiveBusy(groupKey, true);
      for (const id of ownIds.values()) setArchiveBusy(id, true);
      const unreachable = new Map();
      try {
        for (const { session: s, plan: sessionPlan } of confirmed.prepared.plans.filter(({ session }) => own.includes(session))) {
          const stopResult = await stopForArchive(s, unreachable, sessionPlan);
          didStop ||= !!stopResult.didStop;
          if (!stopResult.ok) {
            setArchiveBusy(ownIds.get(s), false);
            ownIds.delete(s);
            refused = true;
            const item = document.getElementById('si-' + s.sessionId);
            surfaceStopFailure(item && item.querySelector('.session-archive-btn'), stopResult.error, s);
          } else {
            notStopped.push(...(stopResult.notStopped || []).map(entry => ({ ...entry, session: s })));
          }
        }
        if (refused) {
          pollActiveSessions();
          Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
          return;
        }
        for (const s of own) {
          try {
            if (!await persistSessionArchive(s, 1, didStop)) refused = true;
            else archived.push(s);
          } finally {
            setArchiveBusy(ownIds.get(s), false);
            ownIds.delete(s);
          }
        }
      } finally {
        for (const id of ownIds.values()) setArchiveBusy(id, false);
        setGroupArchiveBusy(groupKey, false);
      }
      announceNotStopped(notStopped.filter(entry => entry.session.archived));
      if (refused) {
        showSessionActionFailure('Archive folder', project, 'Some sessions could not be archived; the folder was kept', 'Successful session archives were kept. Retry Archive folder after resolving the session errors.');
        pollActiveSessions();
        Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
        return;
      }
    }

    const res = await window.api.archiveProject(groupsArg, {
      disableSchedules: result.disableSchedules ? disableable.map(s => s.filePath) : [],
    });
    if (!res || res.ok === false || res.error) {
      const reason = res?.error === 'indexing' ? ARCHIVE_INDEXING_MESSAGE : 'The folder could not be archived: ' + (res?.error || 'The backend returned no result');
      const disabled = res?.disabled?.length ? '. These schedules were turned off: ' + res.disabled.join(', ') : '';
      showSessionActionFailure('Archive folder', project, reason + disabled, window.schedulesTabEnabled
        ? 'Check the schedules in the Schedules tab, then retry Archive folder.'
        : 'Check schedule-*.md in the Agent Files tab, then retry Archive folder.');
    } else if (res.failed?.length) {
      showAppNotice({ id: sessionActionNoticeId('Archive folder', project), kind: 'error',
        message: `Archive folder partly done for ${sessionActionDescription(project)}: The folder is archived, but these schedules could not be disabled: ${res.failed.map(f => f.name + ': ' + f.error).join('; ')}. `
          + (window.schedulesTabEnabled ? 'Review the schedules in the Schedules tab.' : 'Review schedule-*.md in the Agent Files tab.')
          + ' To retry Archive folder, restore the folder in Archived first.',
        actionLabel: 'Open Archived', onAction: () => openSettingsViewer('global', null, null, { section: 'archived' }) });
    } else {
      clearAppNotice(sessionActionNoticeId('Archive folder', project));
    }
    if (res?.ok && !res.error && (didStop || (!sessions.length && !disableable.length))) {
      showFolderArchiveUndo(project, groupsArg, res.archivedAt, archived, didStop, children, res.disabled || [], staysEnabled);
    }
    pollActiveSessions();
    Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
  } catch (error) {
    showSessionActionFailure('Archive folder', project, error, 'Check the folder location and connection, then retry Archive folder from the sidebar.');
  }
}

function rebindSidebarEvents(projects) {
  for (const project of projects) {
    const fId = folderId(project.projectPath, project.remoteAlias);
    const header = document.getElementById('ph-' + fId);
    if (!header) continue;
    const deleteBtn = header.querySelector('.project-delete-btn');
    if (deleteBtn) deleteBtn.onclick = e => { e.stopPropagation(); return confirmAndDeleteProjectFolder(project, deleteBtn); };
    const newBtn = header.querySelector('.project-new-btn');
    const stopAllBtn = header.querySelector('.project-stop-all-btn');
    if (stopAllBtn) {
      stopAllBtn.onclick = (e) => { e.stopPropagation(); if (!isProjectDeleting(project)) return confirmAndStopProjectFolder(project); };
    }
    if (newBtn) {
      if (project.remoteAlias) {
        newBtn.onclick = (e) => {
          e.stopPropagation();
          if (!newBtn.disabled && !isProjectDeleting(project)) showRemoteLaunchDialog(project);
        };
      } else {
        newBtn.onclick = (e) => { e.stopPropagation(); if (!isProjectDeleting(project)) showNewSessionPopover(project, newBtn); };
      }
    }
    const scheduleBtn = header.querySelector('.project-schedule-btn');
    if (scheduleBtn) {
      scheduleBtn.onclick = (e) => { e.stopPropagation(); if (!isProjectDeleting(project)) launchScheduleCreator(project); };
    }
    const settingsBtn = header.querySelector('.project-settings-btn');
    if (settingsBtn) {
      settingsBtn.onclick = (e) => { e.stopPropagation(); openSettingsViewer('project', project.projectPath, project.folder); };
    }
    const offerNotice = document.getElementById('sro-' + fId);
    if (offerNotice) {
      offerNotice.querySelector('.schedule-reenable-on').onclick = async (e) => {
        e.stopPropagation();
        await window.api.reenableProjectSchedules(project.projectPath, project.folder);
        Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
      };
      offerNotice.querySelector('.schedule-reenable-dismiss').onclick = async (e) => {
        e.stopPropagation();
        await window.api.dismissScheduleReenableOffer(project.projectPath, project.folder);
        Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
      };
    }
    const archiveGroupBtn = header.querySelector('.project-archive-btn');
    if (archiveGroupBtn) {
      archiveGroupBtn.onclick = (e) => {
        e.stopPropagation();
        return archiveProjectFolder(project, archiveGroupBtn);
      };
    }
    const hostRefreshBtn = header.querySelector('.remote-host-refresh-btn');
    if (hostRefreshBtn) {
      hostRefreshBtn.onclick = async (e) => {
        e.stopPropagation();
        const hostDot = header.querySelector('.remote-host-dot');
        if (hostDot) hostDot.className = 'session-status-dot remote-host-dot remote-host-connecting';
        try {
          await window.api.remoteHostRefresh(project.remoteAlias);
        } catch (err) {
          console.error('remote host refresh failed for ' + project.remoteAlias, err);
        }
        Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
      };
    }
    const remapBtn = header.querySelector('.project-remap-btn');
    if (remapBtn) {
      remapBtn.onclick = async (e) => {
        e.stopPropagation();
        if (remappingProjectPaths.has(project.projectPath)) return;
        remappingProjectPaths.add(project.projectPath);
        try {
          try {
            const check = await window.api.checkRemapProject(project.projectPath);
            if (!check?.ok) throw new Error(check?.error || 'The remap check backend is unavailable');
          } catch (error) {
            showSessionActionFailure('Change path', project, error);
            return;
          }
          const newPath = await window.api.browseFolder();
          if (!newPath) return;
          const projectShortName = project.projectPath.split('/').filter(Boolean).slice(-2).join('/');
          if (!await appConfirm({ title: 'Remap?', message: `Remap ${projectShortName} to:\n${newPath}?`, confirmLabel: 'Remap', danger: true })) return;
          let failure;
          let code;
          try {
            const result = await window.api.remapProject(project.projectPath, newPath);
            failure = result && !result.error ? null : result?.error || 'The remap backend returned no result';
            code = result?.code;
          } catch (error) {
            failure = error?.message || String(error);
          }
          const noticeId = sessionActionNoticeId('Change path', project);
          if (failure) {
            const refresh = code === 'path-back' || code === 'no-session-data';
            showAppNotice({ id: noticeId, kind: code === 'path-back' ? 'info' : 'error', sessions: [project],
              message: remapFailureMessage(code) + '\n' + failure,
              actionLabel: refresh ? 'Refresh' : undefined,
              onAction: refresh ? () => Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); }) : undefined });
          } else {
            clearAppNotice(noticeId);
            Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
          }
        } finally {
          remappingProjectPaths.delete(project.projectPath);
        }
      };
    }
    header.onclick = (e) => {
      if (e.target.closest('.project-delete-btn') || e.target.closest('.project-stop-all-btn') || e.target.closest('.project-new-btn') || e.target.closest('.project-archive-btn') || e.target.closest('.project-settings-btn') || e.target.closest('.project-schedule-btn') || e.target.closest('.project-remap-btn') || e.target.closest('.remote-host-refresh-btn')) return;
      delete header.dataset.autoCollapsed;
      header.classList.toggle('collapsed');
    };
  }

  // Bind worktree header events
  sidebarContent.querySelectorAll('.worktree-header').forEach(wtHeader => {
    const wtFId = wtHeader.id.replace('ph-', '');
    const wtProject = projects.find(p => folderId(p.projectPath, p.remoteAlias) === wtFId
      && (p.remoteAlias || '') === wtHeader.dataset.remoteAlias);
    if (!wtProject) return;

    const wtStopAllBtn = wtHeader.querySelector('.project-stop-all-btn');
    if (wtStopAllBtn) {
      wtStopAllBtn.onclick = (e) => { e.stopPropagation(); return confirmAndStopProjectFolder(wtProject); };
    }

    const wtNewBtn = wtHeader.querySelector('.worktree-new-btn');
    if (wtNewBtn) {
      wtNewBtn.onclick = (e) => { e.stopPropagation(); showNewSessionPopover(wtProject, wtNewBtn); };
    }
    const wtHideBtn = wtHeader.querySelector('.worktree-hide-btn');
    if (wtHideBtn) {
      wtHideBtn.onclick = async (e) => {
        e.stopPropagation();
        const name = wtProject.projectPath.split('/').pop();
        const returnFocusId = wtHeader.closest('.project-group')?.querySelector('.project-header')?.id;
        try {
          const result = await window.api.archiveProjectSettings(wtProject.projectPath, wtProject.folder);
          if (result.error) throw new Error(result.error);
          window.showProjectArchiveUndo(result.entry, name);
          await Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
          if (!wtHideBtn.isConnected && document.activeElement === document.body) {
            const target = document.getElementById(returnFocusId) || sidebarContent;
            target.setAttribute('tabindex', '-1');
            target.focus();
          }
        } catch (err) {
          await showChoiceDialog({ title: 'Could not archive project', message: err.message, confirmLabel: 'OK', returnFocus: wtHideBtn });
        }
      };
    }
    const wtDeleteBtn = wtHeader.querySelector('.worktree-delete-btn');
    if (wtDeleteBtn) {
      wtDeleteBtn.onclick = async (e) => {
        e.stopPropagation();
        if (wtProject.remoteAlias) {
          showSessionActionFailure('Delete worktree', wtProject,
            new Error('Remote worktree deletion is unavailable here. Review and remove the worktree with git on its host.'));
          return;
        }
        if (deletingWorktreePaths.has(wtProject.projectPath)) return;
        deletingWorktreePaths.add(wtProject.projectPath);
        try {
          try {
            const check = await window.api.checkDeleteWorktree(wtProject.projectPath);
            if (!check?.ok) throw new Error(check?.error || 'The deletion check is unavailable');
          } catch (error) {
            showSessionActionFailure('Delete worktree', wtProject, error);
            return;
          }
          const name = wtProject.projectPath.split('/').pop();
          let freshStatus;
          for (;;) {
            const shown = await showDeleteWorktreeDialog(name, wtProject.projectPath, freshStatus);
            if (!shown) return;
            const result = await window.api.deleteWorktree(wtProject.projectPath, shown);
            if (result?.ok) {
              Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
              return;
            }
            showSessionActionFailure('Delete worktree', wtProject,
              new Error(result?.error || 'Deletion failed. Review the folder and try Delete again.'));
            if (!result?.refresh || !result.status?.ok) return;
            freshStatus = result.status;
          }
        } catch (error) {
          showSessionActionFailure('Delete worktree', wtProject,
            new Error(`${error.message} Review the folder and try Delete again.`));
        } finally {
          deletingWorktreePaths.delete(wtProject.projectPath);
        }
      };
    }
    wtHeader.onclick = (e) => {
      if (e.target.closest('.project-stop-all-btn') || e.target.closest('.worktree-new-btn') || e.target.closest('.worktree-hide-btn') || e.target.closest('.worktree-delete-btn')) return;
      delete wtHeader.dataset.autoCollapsed;
      wtHeader.classList.toggle('collapsed');
    };
  });

  sidebarContent.querySelectorAll('.slug-group-header').forEach(header => {
    const archiveBtn = header.querySelector('.slug-group-archive-btn');
    if (archiveBtn) {
      archiveBtn.onclick = async (e) => {
        e.stopPropagation();
        const group = header.parentElement;
        if (archivingGroupIds.has(group.id)) return;
        setGroupArchiveBusy(group.id, true);
        const todo = [...group.querySelectorAll('.session-item:not([data-subagent])')]
          .map(item => ({ item, sid: item.dataset.sessionId, session: sessionMap.get(item.dataset.sessionId) }))
          .filter(({ session, sid }) => session && !session.archived && !archivingSessionIds.has(sid));
        for (const { sid } of todo) setArchiveBusy(sid, true);
        try {
          await archiveSessionRows(todo.map(({ session }) => session));
        } finally {
          for (const { sid } of todo) if (archivingSessionIds.has(sid)) setArchiveBusy(sid, false);
          setGroupArchiveBusy(group.id, false);
        }
      };
    }
    header.onclick = (e) => {
      if (e.target.closest('.slug-group-archive-btn')) return;
      header.parentElement.classList.toggle('collapsed');
      saveExpandedSlugs();
    };
  });

  sidebarContent.querySelectorAll('.slug-group-more').forEach(moreBtn => {
    moreBtn.onclick = () => {
      const group = moreBtn.closest('.slug-group');
      if (group) {
        group.classList.remove('collapsed');
        saveExpandedSlugs();
      }
    };
  });

  sidebarContent.querySelectorAll('.sessions-more-toggle').forEach(moreBtn => {
    const olderList = moreBtn.nextElementSibling;
    if (!olderList || !olderList.classList.contains('sessions-older')) return;
    const count = olderList.querySelectorAll('.session-item:not([data-subagent])').length;
    const label = moreBtn.querySelector('.sessions-more-label');
    moreBtn.onclick = (event) => {
      if (event.target.closest('.sessions-older-archive-btn')) return;
      const showing = olderList.style.display !== 'none';
      olderList.style.display = showing ? 'none' : '';
      moreBtn.classList.toggle('expanded', !showing);
      label.textContent = showing ? `+ ${count} older` : '- hide older';
      label.setAttribute('aria-expanded', String(!showing));
    };
    const archiveBtn = moreBtn.querySelector('.sessions-older-archive-btn');
    const olderRows = () => [...olderList.querySelectorAll('.session-item:not([data-subagent]):not(.archived-item)')]
      .map(item => sessionMap.get(item.dataset.sessionId)).filter(session => session && !session.archived);
    const updateArchiveButton = () => {
      archiveBtn.disabled = archivingGroupIds.has(moreBtn.id) || !olderRows().some(session => !olderArchiveKeepReason(session));
    };
    updateArchiveButton();
    archiveBtn.onclick = async event => {
      event.stopPropagation();
      if (archivingGroupIds.has(moreBtn.id)) return;
      const rows = olderRows();
      if (!rows.length) return;
      const groupIds = [moreBtn.id, ...[...olderList.querySelectorAll('.slug-group')].map(group => group.id)];
      if (groupIds.some(id => archivingGroupIds.has(id)) || rows.some(row => archivingSessionIds.has(row.sessionId))) {
        showSessionActionFailure('Archive', rows[0], 'An archive is still in progress', 'Try again when it finishes.');
        return;
      }
      const rowIds = rows.map(row => row.sessionId);
      for (const id of groupIds) setGroupArchiveBusy(id, true);
      for (const id of rowIds) setArchiveBusy(id, true);
      const rule = `Older means rows or slug groups outside the first ${visibleSessionCount} visible items, or last modified more than ${sessionMaxAgeDays} days ago. Active sessions, tabs open here (including closed tabs), sessions live elsewhere and remote sessions alive on their host are kept. Pinned sessions and sessions waiting to restore are kept.`;
      try {
        await archiveSessionRows(rows, rule);
      } catch (error) {
        for (const row of rows.filter(row => !row.archived)) surfaceStopFailure(null, error.message, row);
      } finally {
        for (const id of rowIds) setArchiveBusy(id, false);
        for (const id of groupIds) setGroupArchiveBusy(id, false);
        updateArchiveButton();
      }
    };
  });

  sidebarContent.querySelectorAll('.session-item').forEach(item => {
    const sessionId = item.dataset.sessionId;
    const session = sessionMap.get(sessionId);
    if (!session) return;

    // Sessions under missing projects can't be opened — the path no longer exists
    if (item.closest('.project-group.missing')) {
      item.classList.add('disabled');
      item.title = 'Project path no longer exists — use "Change path" to fix';
      item.onclick = () => {};
      item.querySelector('.session-select-box')?.remove();
      return;
    }

    // see .ai/contexts/session-cache.md ("Remote SSH hosts")
    if (session.remoteAlias && !session.remoteAttachable) {
      item.title = session.remoteAttachBlocked
        ? 'Attach unavailable: ' + session.remoteAttachBlocked + ' — opening the transcript instead'
        : 'Not currently attachable — opening the transcript instead';
    }

    item.onclick = (e) => {
      if (handleSessionSelectClick(e, item, session)) return;
      if (item.dataset.subagent && session.parentSessionId) {
        showSubagentTranscript(session);
      } else if ((session.remoteAlias && !session.remoteAttachable) || session.canLaunch === false) {
        // see .ai/contexts/cli-harnesses.md ("The sidebar badge")
        showJsonlViewer(rowHeadSession(session));
      } else {
        const head = session.remoteAlias ? (session.remoteAttachSessionId || rowHeadId(session)) : rowHeadId(session);
        openSession(rowHeadSession(session, head));
      }
    };

    // Subagent items are read-only: skip pin, rename, stop, fork, archive, jsonl, launchConfig
    if (item.dataset.subagent) return;

    item.oncontextmenu = (event) => {
      event.preventDefault();
      event.stopPropagation();
      showSessionContextMenu(event, sessionId);
    };

    const pin = item.querySelector('.session-pin');
    if (pin) {
      pin.onclick = async (e) => {
        e.stopPropagation();
        const { starred } = await window.api.setStar(session.sessionId, !session.starred);
        session.starred = starred;
        refreshSidebar({ resort: true });
      };
    }

    const summaryEl = item.querySelector('.session-summary');
    if (summaryEl) {
      summaryEl.ondblclick = (e) => { e.stopPropagation(); startRename(summaryEl, session); };
    }

    const stopBtn = item.querySelector('.session-stop-btn');
    if (stopBtn) {
      stopBtn.onclick = (e) => {
        e.stopPropagation();
        return confirmAndStopSession(session, stopBtn);
      };
    }

    const detachBtn = item.querySelector('.session-detach-btn');
    if (detachBtn) {
      detachBtn.onclick = (e) => {
        e.stopPropagation();
        return detachSession(session, detachBtn);
      };
    }

    const sendBtn = item.querySelector('.session-send-btn');
    if (sendBtn) {
      sendBtn.onclick = (e) => {
        e.stopPropagation();
        if (session.remoteSendBlocked) return;
        showSendPromptDialog(session);
      };
    }

    const launchConfigBtn = item.querySelector('.session-launch-config-btn');
    if (launchConfigBtn) {
      launchConfigBtn.onclick = (e) => {
        e.stopPropagation();
        showResumeSessionDialog(rowHeadSession(session));
      };
    }

    const forkBtn = item.querySelector('.session-fork-btn');
    if (forkBtn) {
      forkBtn.onclick = async (e) => {
        e.stopPropagation();
        // Find the project for this session
        const project = [...cachedAllProjects, ...cachedProjects].find(p =>
          p.sessions.some(s => s.sessionId === session.sessionId)
        );
        if (project) {
          forkSession(rowHeadSession(session), project);
        }
      };
    }

    const bridgeBtn = item.querySelector('.session-bridge-btn');
    if (bridgeBtn) {
      bridgeBtn.onclick = (e) => {
        e.stopPropagation();
        const url = bridgeSessionUrl(session.bridgeSessionId);
        if (url) window.api.openExternal(url);
      };
    }

    const jsonlBtn = item.querySelector('.session-jsonl-btn');
    if (jsonlBtn) {
      jsonlBtn.onclick = (e) => {
        e.stopPropagation();
        showJsonlViewer(rowHeadSession(session));
      };
    }

    const unreadBtn = item.querySelector('.session-unread-btn');
    if (unreadBtn) unreadBtn.onclick = event => {
      event.stopPropagation();
      const head = rowHeadId(session);
      if (storedActivitySnapshot(head, session).responseReady) clearUnread(head, 'markRead');
      else markUnread(head);
    };

    const deleteBtn = item.querySelector('.session-delete-btn');
    if (deleteBtn) {
      deleteBtn.onclick = async (e) => {
        e.stopPropagation();
        try {
          const refusal = sessionDeleteRefusal(session);
          if (refusal) {
            surfaceStopFailure(deleteBtn, refusal, session, 'Delete');
            return;
          }
          const confirmation = await showDeleteSessionDialog(session);
          if (!confirmation) return;
          // see .ai/contexts/session-state.md (#271: remote Delete)
          const res = await window.api.deleteSession(session.sessionId, confirmation.partIds);
          if (!res || !res.ok) {
            surfaceStopFailure(deleteBtn, res?.error || 'The delete backend is unavailable or returned no result', session, 'Delete');
          } else {
            clearAppNotice(sessionActionNoticeId('Delete', session));
          }
          forgetDeletedParts(res?.ok ? confirmation.partIds : (res?.removedPartIds || []));
          if (res?.ok || Array.isArray(res?.removedPartIds)) {
            Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
          }
        } catch (error) {
          surfaceStopFailure(deleteBtn, error, session, 'Delete');
        }
      };
    }

    const archiveBtn = item.querySelector('.session-archive-btn');
    if (archiveBtn) {
      archiveBtn.onclick = async (e) => {
        e.stopPropagation();
        const newVal = session.archived ? 0 : 1;
        if (newVal) {
          const sessionId = session.sessionId;
          if (archivingSessionIds.has(sessionId)) return;
          setArchiveBusy(sessionId, true);
          try {
            await archiveSessionRows([session]);
          } finally {
            setArchiveBusy(sessionId, false);
          }
          return;
        }
        if (!await persistSessionArchive(session, newVal)) return;
        Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
      };
    }
  });

  // Auto-expand slug group if it contains the active session
  if (activeSessionId) {
    const activeItem = sessionItemEl(activeSessionId, sidebarContent);
    const collapsedGroup = activeItem?.closest('.slug-group.collapsed');
    if (collapsedGroup) {
      collapsedGroup.classList.remove('collapsed');
      saveExpandedSlugs();
    }
  }
}

const SESSION_MENU_EDGE_MARGIN = 4;
let activeSessionContextMenu = null;
let sessionMenuReturnFocus = null;

function closeSessionContextMenu() {
  activeSessionContextMenu?.remove();
  activeSessionContextMenu = null;
  document.removeEventListener('mousedown', onSessionMenuOutside, true);
  document.removeEventListener('keydown', onSessionMenuKey, true);
  document.removeEventListener('scroll', onSessionMenuScroll, true);
}

function runSessionMenuAction(action) {
  const returnFocus = sessionMenuReturnFocus;
  closeSessionContextMenu();
  const focusBeforeAction = document.activeElement;
  try {
    return action();
  } finally {
    if (returnFocus?.isConnected && document.activeElement === focusBeforeAction) returnFocus.focus();
  }
}

function onSessionMenuOutside(event) {
  if (!activeSessionContextMenu?.contains(event.target)) closeSessionContextMenu();
}

function onSessionMenuScroll(event) {
  if (!activeSessionContextMenu?.contains(event.target)) closeSessionContextMenu();
}

function positionSessionContextMenu(menu, x, y) {
  menu.style.left = Math.max(0, Math.min(x, window.innerWidth - menu.offsetWidth - SESSION_MENU_EDGE_MARGIN)) + 'px';
  menu.style.top = Math.max(0, Math.min(y, window.innerHeight - menu.offsetHeight - SESSION_MENU_EDGE_MARGIN)) + 'px';
}

function onSessionMenuKey(event) {
  const menu = activeSessionContextMenu;
  if (!menu) return;
  if (!menu.contains(event.target)) {
    closeSessionContextMenu();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeSessionContextMenu();
    if (sessionMenuReturnFocus?.isConnected) sessionMenuReturnFocus.focus();
    return;
  }
  if (event.key === 'Tab') {
    closeSessionContextMenu();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const list = menu.querySelector('.session-parts-menu');
  const partsButton = menu.querySelector('.session-parts-btn');
  if (event.key === 'ArrowLeft' && list && !list.hidden) {
    list.hidden = true;
    partsButton.setAttribute('aria-expanded', 'false');
    partsButton.focus();
  } else if (event.key === 'ArrowRight' && event.target === partsButton) {
    partsButton.click();
  } else {
    const scope = list && !list.hidden && list.contains(event.target) ? list : menu;
    const buttons = [...scope.querySelectorAll('button')].filter(b => !b.disabled && !b.closest('[hidden]'));
    const index = buttons.indexOf(document.activeElement);
    let next;
    if (event.key === 'ArrowDown') next = (index + 1) % buttons.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else if ((event.key === 'Enter' || event.key === ' ') && index >= 0) buttons[index].click();
    else return;
    if (next !== undefined) buttons[next]?.focus();
  }
  event.preventDefault();
  event.stopPropagation();
}

function rowPartIds(session) {
  return [...new Set([...rowSessionIds(session), rowHeadId(session)])];
}

function appendSessionPartsMenu(menu, session) {
  const partIds = rowPartIds(session);
  if (partIds.length < 2) return;
  const button = document.createElement('button');
  button.className = 'popover-option session-parts-btn';
  button.textContent = 'Parts';
  button.setAttribute('role', 'menuitem');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'session-parts-menu');
  const list = document.createElement('div');
  list.id = 'session-parts-menu';
  list.className = 'session-parts-menu';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', 'Parts');
  list.hidden = true;
  const metadata = new Map((session.conversationParts || []).map(part => [part.sessionId, part]));
  const parts = partIds.map(id => ({
    sessionId: id, ...metadata.get(id),
  }));
  const time = part => Date.parse(part.modified) || 0;
  parts.sort((a, b) => time(b) - time(a) || (a.sessionId === rowHeadId(session) ? -1 : b.sessionId === rowHeadId(session) ? 1 : a.sessionId.localeCompare(b.sessionId)));
  for (const part of parts) {
    const group = document.createElement('div');
    group.className = 'session-part';
    group.dataset.partId = part.sessionId;
    group.setAttribute('role', 'group');
    const label = document.createElement('div');
    label.className = 'session-part-label';
    label.id = 'session-part-' + part.sessionId;
    const name = cleanDisplayName(part.name || part.aiTitle || part.summary) || 'Untitled conversation';
    const date = part.modified && Number.isFinite(Date.parse(part.modified)) ? formatDate(new Date(part.modified)) : 'unknown';
    label.textContent = `${name} · last active ${date}`;
    group.setAttribute('aria-labelledby', label.id);
    group.appendChild(label);
    for (const [text, action] of [
      ['View messages', () => showJsonlViewer({ ...rowHeadSession(session, part.sessionId), name: null, aiTitle: null, summary: null, ...part })],
      ['Copy id', async () => {
        const noticeId = sessionActionNoticeId('Copy id', { ...session, sessionId: part.sessionId });
        try {
          await window.api.writeClipboard(part.sessionId);
          clearAppNotice(noticeId);
        } catch (error) {
          showAppNotice({
            id: noticeId, kind: 'error',
            message: `Could not copy the id ${part.sessionId.split('-')[0]}: ${error?.message || error || 'Clipboard unavailable'}. Try Copy id again.`,
          });
        }
      }],
    ]) {
      const item = document.createElement('button');
      item.className = 'popover-option';
      item.setAttribute('role', 'menuitem');
      item.textContent = text;
      item.onclick = () => runSessionMenuAction(action);
      group.appendChild(item);
    }
    list.appendChild(group);
  }
  button.onclick = () => {
    list.hidden = !list.hidden;
    button.setAttribute('aria-expanded', String(!list.hidden));
    positionSessionContextMenu(menu, parseFloat(menu.style.left), parseFloat(menu.style.top));
    if (!list.hidden) list.querySelector('button')?.focus();
  };
  menu.append(button, list);
}

function showSessionContextMenu(event, sessionId) {
  closeSessionContextMenu();
  sessionMenuReturnFocus = document.activeElement;
  const menu = document.createElement('div');
  menu.className = 'popover terminal-context-menu session-context-menu';
  menu.setAttribute('role', 'menu');
  const button = document.createElement('button');
  button.className = 'popover-option session-refresh-btn';
  button.setAttribute('role', 'menuitem');
  button.textContent = 'Refresh screen';
  const openId = rowOpenId(sessionMap.get(sessionId) || { sessionId });
  button.disabled = !openId;
  if (button.disabled) button.title = 'Open this session in a terminal to refresh its screen';
  button.onclick = () => runSessionMenuAction(() => requestTerminalRefresh(openId));
  menu.appendChild(button);
  const bgButton = document.createElement('button');
  bgButton.className = 'popover-option session-bg-btn';
  bgButton.setAttribute('role', 'menuitem');
  bgButton.textContent = 'Send to background';
  const reason = backgroundActionReason(openId);
  bgButton.disabled = !!reason;
  if (reason) bgButton.title = reason;
  bgButton.onclick = () => runSessionMenuAction(() => sendSessionToBackground(openId));
  menu.appendChild(bgButton);
  const row = sessionMap.get(sessionId) || { sessionId };
  if (window._continuationChoices?.has('continuationChoice:' + row.sessionId)) {
    const choose = document.createElement('button');
    choose.className = 'popover-option session-choose-part-btn';
    choose.setAttribute('role', 'menuitem');
    choose.textContent = 'Choose part to open…';
    choose.onclick = () => runSessionMenuAction(() => openSession(rowHeadSession(row), undefined, { chooseAgain: true }));
    menu.appendChild(choose);
  }
  appendSessionPartsMenu(menu, sessionMap.get(sessionId) || { sessionId });
  const dormantIds = rowSessionIds(sessionMap.get(sessionId) || { sessionId }).filter(isDormantSession);
  if (dormantIds.length) {
    const dismiss = document.createElement('button');
    dismiss.className = 'popover-option session-dismiss-dormant-btn';
    dismiss.setAttribute('role', 'menuitem');
    dismiss.textContent = "Don't restore";
    dismiss.title = 'Remove this session from the sessions to restore, without starting it';
    dismiss.onclick = () => runSessionMenuAction(() => dormantIds.forEach(dismissDormantSession));
    menu.appendChild(dismiss);
  }
  document.body.appendChild(menu);
  positionSessionContextMenu(menu, event.clientX, event.clientY);
  activeSessionContextMenu = menu;
  document.addEventListener('mousedown', onSessionMenuOutside, true);
  document.addEventListener('keydown', onSessionMenuKey, true);
  document.addEventListener('scroll', onSessionMenuScroll, true);
  menu.querySelector('button:not(:disabled)')?.focus();
}

// see .ai/contexts/session-state.md ("Descriptor-owned attention")
function remoteAttentionSnapshot(sessionId) {
  if (typeof remoteSessionStates === 'undefined') return null;
  const state = remoteSessionStates.get(sessionId);
  if (!state) return null;
  const snapshot = state.snapshot();
  return !snapshot.attached && snapshot.attention ? snapshot : null;
}

// see .ai/contexts/session-cache.md ("Restore on click")
function revealDormantSessions(root = sidebarContent) {
  for (const row of root.querySelectorAll('.session-item.dormant')) {
    let el = row;
    while (el && el !== root) {
      if (el.classList.contains('slug-group')) el.classList.remove('collapsed');
      const header = el.previousElementSibling;
      if ((el.classList.contains('project-sessions') || el.classList.contains('worktree-sessions'))
          && header && header.classList.contains('collapsed')) {
        header.classList.remove('collapsed');
      }
      el = el.parentElement;
    }
  }
}

function isDormantSession(sessionId) {
  return typeof dormantWorkingSet !== 'undefined' && dormantWorkingSet.has(sessionId);
}

// see .ai/contexts/session-selection.md
function isSelectableItem(item) {
  return !item.dataset.subagent && !item.classList.contains('is-terminal') && !item.closest('.project-group.missing');
}

function visibleSelectableItems() {
  return [...sidebarContent.querySelectorAll('.session-item')].filter(item => {
    if (!isSelectableItem(item)) return false;
    for (let el = item.parentElement; el && el !== sidebarContent; el = el.parentElement) {
      if (el.classList.contains('collapsed') || el.style.display === 'none') return false;
      if (el.previousElementSibling?.matches('.project-header.collapsed, .worktree-header.collapsed')) return false;
    }
    return true;
  });
}

function paintSessionSelection() {
  sidebarContent.classList.toggle('selecting', sessionSelection.size() > 0);
  sidebarContent.querySelectorAll('.session-item').forEach(item => {
    const session = sessionMap.get(item.dataset.sessionId);
    const selected = !!session && isSelectableItem(item) && sessionSelection.has(session);
    item.classList.toggle('selected', selected);
    const box = item.querySelector('.session-select-box');
    if (box) box.checked = selected;
  });
  if (typeof renderSelectionBar === 'function') renderSelectionBar();
}

function handleSessionSelectClick(e = {}, item, session) {
  if (!isSelectableItem(item)) return false;
  const modifier = window.api?.platform === 'darwin' ? e.metaKey : e.ctrlKey;
  if (modifier) {
    sessionSelection.toggle(session);
    return true;
  }
  if (e.shiftKey && sessionSelection.anchor) {
    const items = visibleSelectableItems();
    const ends = [sessionSelection.anchor, session].map(s => items.findIndex(el => el.dataset.sessionId === s.sessionId));
    if (ends.every(i => i !== -1)) {
      const [from, to] = ends[0] < ends[1] ? ends : [ends[1], ends[0]];
      sessionSelection.add(items.slice(from, to + 1).map(el => sessionMap.get(el.dataset.sessionId)).filter(Boolean));
      return true;
    }
  }
  if (sessionSelection.size() > 0) {
    sessionSelection.toggle(session);
    return true;
  }
  return false;
}

// see .ai/contexts/session-selection.md
const SESSION_GROUP_ACTIONS = [
  {
    id: 'archive',
    label: 'Archive',
    eligible: session => (sessionProjectMissing(session) ? SESSION_PROJECT_MISSING_REASON
      : session.archived ? 'already archived'
        : archivingSessionIds.has(session.sessionId) ? 'already being archived' : true),
    run: async rows => {
      if (await archiveSessionRows(rows, undefined, { listNames: true })) sessionSelection.clear();
    },
  },
  {
    id: 'delete',
    label: 'Delete',
    eligible: sessionBulkDeleteEligibility,
    run: () => bulkDeleteSessions(sessionSelection.sessions()),
  },
];

const SESSION_PROJECT_MISSING_REASON = 'the project folder no longer exists — use "Change path" first';

function sessionProjectMissing(session) {
  const ids = new Set(rowSessionIds(session));
  return (typeof cachedAllProjects === 'undefined' ? [] : cachedAllProjects).some(project =>
    project.missing && (project.sessions || []).some(s => ids.has(s.sessionId)));
}

function sessionDeleteEligibility(session) {
  if (sessionProjectMissing(session)) return SESSION_PROJECT_MISSING_REASON;
  if (session.remoteAlias) return 'remote sessions cannot be deleted from here';
  if (session.type === 'terminal' || session.canLaunch === false) return 'this session cannot be deleted from Switchboard';
  return true;
}

function sessionDeleteRefusal(session) {
  const liveParts = rowSessionIds(session).map(id => {
    if (activePtyIds.has(id) || (openSessions.has(id) && !openSessions.get(id).closed)) {
      return `Part ${id} is still running in this window — stop it first, then retry Delete`;
    }
    if (storedActivitySnapshot(id, session)?.liveness === 'alive') {
      return `Part ${id} is still running outside this window — return to its own terminal and end it there, then retry Delete`;
    }
    return null;
  }).filter(Boolean);
  return liveParts.length ? liveParts.join('\n') : null;
}

function sessionBulkDeleteEligibility(session) {
  const eligible = sessionDeleteEligibility(session);
  return eligible === true ? sessionDeleteRefusal(session) || true : eligible;
}

function forgetDeletedParts(partIds) {
  for (const id of partIds) {
    window._continuationChoices?.delete('continuationChoice:' + id);
    if (typeof pendingSessions !== 'undefined') pendingSessions.delete(id);
    if (typeof dismissDormantSession === 'function') dismissDormantSession(id);
    if (typeof sessionMap !== 'undefined') sessionMap.delete(id);
    if (typeof destroySession === 'function' && typeof openSessions !== 'undefined'
        && openSessions.has(id)) {
      destroySession(id);
    }
  }
}

function bulkDeleteCount(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function bulkDeleteList(heading, entries) {
  if (!entries.length) return [];
  return [heading, ...entries.map(({ session, reason }) => {
    const name = { session, label: cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId };
    return reason ? [name, ': ' + reason] : [name];
  })];
}

function bulkDeleteText(lines) {
  return lines.map(line => [line].flat(Infinity).map(part => part?.session ? part.label : part).join('')).join('\n');
}

async function bulkDeleteSessions(rows) {
  const setAside = [];
  const targets = [];
  for (const session of rows) {
    const eligible = sessionBulkDeleteEligibility(session);
    const reason = eligible === true ? null : eligible;
    if (reason) {
      setAside.push({ session, reason });
      continue;
    }
    try {
      if (!window.api.deleteSessionPreview) throw new Error('The delete preview backend is unavailable');
      const preview = await window.api.deleteSessionPreview(session.sessionId);
      if (!preview?.ok || !Array.isArray(preview.partIds)) {
        throw new Error(preview?.error || 'The delete preview backend is unavailable or returned no parts');
      }
      targets.push({ session, preview, partIds: [...preview.partIds] });
    } catch (error) {
      setAside.push({ session, reason: error?.message || String(error) });
    }
  }
  if (!targets.length) {
    showAppNotice({ id: 'bulk-delete', kind: 'error', sessions: rows,
      message: bulkDeleteText(['Nothing eligible to delete.', ...bulkDeleteList('Set aside:', setAside)]) });
    return false;
  }
  const files = targets.reduce((sum, { preview }) => sum + (Number(preview.transcripts) || 0), 0);
  const subagents = targets.reduce((sum, { preview }) => sum + (Number(preview.subagents) || 0), 0);
  const question = `Delete ${bulkDeleteCount(targets.length, 'session')} permanently?`;
  const messageParts = [question,
    [bulkDeleteCount(targets.length, 'conversation'), `${bulkDeleteCount(files, 'file')} on disk`,
      ...(subagents ? [bulkDeleteCount(subagents, 'subagent transcript')] : [])].join(', '),
    'The transcripts are removed from disk permanently. This cannot be undone — use Archive instead to hide sessions while keeping the files.',
    ...bulkDeleteList('To delete:', targets),
    ...bulkDeleteList('Set aside:', setAside)];
  if (!await appConfirm({
    title: question, confirmLabel: 'Delete permanently', danger: true,
    sessions: rows, messageParts, message: bulkDeleteText(messageParts),
  })) return false;
  const failed = [];
  let deleted = 0;
  for (const { session, partIds } of targets) {
    const refusal = sessionDeleteRefusal(session);
    if (refusal) {
      failed.push({ session, reason: refusal });
      continue;
    }
    let res;
    try {
      res = await window.api.deleteSession(session.sessionId, partIds);
    } catch (error) {
      failed.push({ session, reason: error?.message || String(error) });
      continue;
    }
    if (res?.ok) {
      deleted++;
      clearAppNotice(sessionActionNoticeId('Delete', session));
    } else {
      failed.push({ session, reason: res?.error || 'The delete backend is unavailable or returned no result' });
    }
    forgetDeletedParts(res?.ok ? partIds : (res?.removedPartIds || []));
  }
  Promise.resolve(loadProjects()).catch(error => { if (!loadProjects.state?.reportedErrors?.has(error)) console.warn('[switchboard] project reload failed', error); });
  showAppNotice({ id: 'bulk-delete', kind: setAside.length || failed.length ? 'error' : 'info', sessions: rows,
    message: bulkDeleteText([`${bulkDeleteCount(deleted, 'session')} deleted.`,
      ...bulkDeleteList('Set aside:', setAside), ...bulkDeleteList('Failed:', failed)]) });
  sessionSelection.clear();
  return true;
}

let sessionSelectionActionBusy = false;

async function runSessionGroupAction(action) {
  if (sessionSelectionActionBusy) return;
  const rows = sessionSelection.sessions().filter(session => action.eligible(session) === true);
  if (!rows.length) return;
  sessionSelectionActionBusy = true;
  renderSelectionBar();
  try {
    await action.run(rows);
  } catch (error) {
    showAppNotice({ id: `session-group-${action.id}`, kind: 'error', sessions: rows,
      message: `${action.label} failed: ${error?.message || String(error)}` });
  } finally {
    sessionSelectionActionBusy = false;
    renderSelectionBar();
  }
}

function renderSelectionBar() {
  const bar = document.getElementById('session-selection-bar');
  if (!bar) return;
  const total = sessionSelection.size();
  bar.hidden = total === 0 || sidebarContent.style.display === 'none';
  bar.replaceChildren();
  if (!total) return;
  const selected = sessionSelection.sessions();
  const visible = visibleSelectableItems().filter(item => {
    const session = sessionMap.get(item.dataset.sessionId);
    return session && sessionSelection.has(session);
  }).length;
  const hidden = total - visible;
  const count = document.createElement('span');
  count.className = 'session-selection-count';
  count.textContent = `${total} selected${hidden > 0 ? ` · ${hidden} hidden` : ''}`;
  bar.appendChild(count);
  for (const action of SESSION_GROUP_ACTIONS) {
    const eligible = selected.filter(session => action.eligible(session) === true).length;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `session-selection-action session-selection-${action.id}`;
    btn.textContent = eligible !== selected.length ? `${action.label} (${eligible})` : action.label;
    btn.disabled = sessionSelectionActionBusy || eligible === 0;
    btn.addEventListener('click', () => runSessionGroupAction(action));
    bar.appendChild(btn);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'session-selection-clear';
  close.title = 'Clear selection';
  close.setAttribute('aria-label', 'Clear selection');
  close.textContent = '×';
  close.disabled = sessionSelectionActionBusy;
  close.addEventListener('click', () => sessionSelection.clear());
  bar.appendChild(close);
}

sessionSelection.onChange(paintSessionSelection);
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || sessionSelection.size() === 0) return;
  if (activeSessionContextMenu || document.querySelector('.modal-overlay')) return;
  const scope = sidebarContent.closest('#sidebar') || sidebarContent;
  const focus = document.activeElement;
  if (focus && focus !== document.body && !scope.contains(focus)) return;
  if (focus && (focus.tagName === 'INPUT' || focus.tagName === 'TEXTAREA' || focus.tagName === 'SELECT'
    || focus.isContentEditable || focus.closest?.('[contenteditable]:not([contenteditable="false"])'))) return;
  sessionSelection.clear();
}, true);

function buildSessionItem(session) {
  const item = document.createElement('div');
  item.className = 'session-item js-stateful';
  item.id = 'si-' + session.sessionId;
  if (session.type === 'terminal') item.classList.add('is-terminal');
  if (session.archived) item.classList.add('archived-item');
  if (rowSessionIds(session).some(id => activePtyIds.has(id))) item.classList.add('has-running-pty');
  if (planSessionDetach(session).targets.length) item.classList.add('has-detachable-tab');
  const ids = rowSessionIds(session);
  item.dataset.headSessionId = rowHeadId(session);
  if (ids.some(isDormantSession)) item.classList.add('dormant');
  if (session.mergedMemberIds?.length) item.dataset.mergedMemberIds = session.mergedMemberIds.join(' ');
  const snapshot = mergedRowSnapshot(ids, session.sessionId,
    storedActivitySnapshot(session.sessionId, session), session);
  const remoteAttention = ids.map(remoteAttentionSnapshot).find(Boolean);
  setNeedsAttention(item, snapshot.attention || !!remoteAttention);
  setResponseReady(item, snapshot.responseReady);
  setUnseenWrittenActivity(item, snapshot.unseenWrittenActivity);
  setCliBusy(item, snapshot.busy);
  setHasBusyAgents(item, ids.some(id => parentHasActiveSubagent(id)));
  // initial-paint mirror of the remote-ssh adapter's liveness — see .ai/contexts/session-state.md
  setIsAlive(item, snapshot.liveness === 'alive' || (session.remoteAlias && isRemoteSessionAlive(session)));
  if (window.ATRACE && item.className !== 'session-item js-stateful') window.atrace('class.render', session.sessionId, { el: item.id, cls: item.className, fn: 'buildSessionItem' });
  item.dataset.sessionId = session.sessionId;
  if (session.remoteAlias) item.dataset.remoteAlias = session.remoteAlias;

  const modified = new Date(session.modified);
  const timeStr = formatDate(modified);
  const displayName = cleanDisplayName(session.name || session.aiTitle || session.summary);

  const row = document.createElement('div');
  row.className = 'session-row';

  // Pin
  const pin = document.createElement('span');
  pin.className = 'session-pin' + (session.starred ? ' pinned' : '');
  pin.innerHTML = session.starred
    ? '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1-.707.707c-.28-.28-.576-.49-.888-.656L10.073 9.333l-.07 3.181a.5.5 0 0 1-.853.354l-3.535-3.536-4.243 4.243a.5.5 0 1 1-.707-.707l4.243-4.243L1.372 5.11a.5.5 0 0 1 .354-.854l3.18-.07L8.37 .722A3.37 3.37 0 0 1 9.12.074a.5.5 0 0 1 .708.002l-.707.707z"/></svg>'
    : '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M9.828.722a.5.5 0 0 1 .354.146l4.95 4.95a.5.5 0 0 1-.707.707c-.28-.28-.576-.49-.888-.656L10.073 9.333l-.07 3.181a.5.5 0 0 1-.853.354l-3.535-3.536-4.243 4.243a.5.5 0 1 1-.707-.707l4.243-4.243L1.372 5.11a.5.5 0 0 1 .354-.854l3.18-.07L8.37 .722A3.37 3.37 0 0 1 9.12.074a.5.5 0 0 1 .708.002l-.707.707z"/></svg>';

  // One icon slot per row, painted by session-activity-dom.js — see .ai/contexts/session-state.md
  const icon = document.createElement('span');
  icon.className = 'session-icon' + (rowSessionIds(session).some(id => activePtyIds.has(id)) ? ' running' : '');
  const bgActivity = typeof backgroundActivityLabel === 'function' ? backgroundActivityLabel(rowHeadId(session), snapshot, session)
    : (session.bgJobId ? { text: 'Activity unavailable', title: `${renderSessionIcon(snapshot).title}\nJob activity unavailable` } : null);
  const descriptor = localSessionForStatus(rowHeadId(session), session);
  paintSessionIconFromSnapshot(icon, snapshot, bgActivity?.title, bgActivity?.text, !bgActivity && descriptor, session);
  if (remoteAttention) paintSessionIconFromSnapshot(icon, remoteAttention, undefined, undefined, !bgActivity && descriptor, session);

  // Info block
  const info = document.createElement('div');
  info.className = 'session-info';

  const summaryEl = document.createElement('div');
  summaryEl.className = 'session-summary';
  summaryEl.textContent = displayName;

  const metaEl = document.createElement('div');
  metaEl.className = 'session-meta';
  const timeEl = document.createElement('span');
  timeEl.className = 'session-time';
  timeEl.textContent = timeStr + (session.messageCount ? ' \u00b7 ' + session.messageCount + ' msgs' : '');
  const shortIdEl = document.createElement('span');
  shortIdEl.className = 'session-short-id';
  shortIdEl.title = rowHeadId(session);
  shortIdEl.textContent = rowHeadId(session).split('-')[0];

  // see .ai/contexts/session-state.md ("Surfacing status on the session object")
  const statusEl = document.createElement('span');
  statusEl.className = 'session-status';
  if (bgActivity) {
    statusEl.textContent = bgActivity.text;
  } else if (descriptor?.status) {
    const age = formatStatusAge(descriptor.statusUpdatedAt);
    const why = descriptor.status === 'waiting' ? descriptor.waitingFor : '';
    statusEl.textContent = [why, age].filter(Boolean).join(' · ');
  }
  metaEl.append(timeEl, shortIdEl, statusEl);
  const count = rowPartIds(session).length;
  if (count > 1) {
    const badge = document.createElement('span');
    badge.className = 'session-parts-badge';
    badge.textContent = `${count} parts`;
    badge.title = `This conversation has ${count} parts: compaction mirrors and continuations of one exchange`;
    metaEl.insertBefore(badge, statusEl);
  }

  if (session.remoteAlias) {
    const badge = document.createElement('span');
    badge.className = 'remote-badge';
    badge.title = session.remoteAttachable
      ? 'Live session on ' + remoteHostLabel(session.remoteAlias) + ' — click to attach'
      : session.remoteAttachBlocked
        ? 'Session on ' + remoteHostLabel(session.remoteAlias) + ' — attach unavailable: ' + session.remoteAttachBlocked + ', click to read its transcript'
        : 'Session on ' + remoteHostLabel(session.remoteAlias) + ' — no live process, click to read its transcript';
    badge.textContent = remoteHostLabel(session.remoteAlias);
    summaryEl.prepend(badge);
  }

  // see .ai/contexts/bg-agents.md ("The sidebar")
  if (session.bgJobId || (typeof bgAgentSessionIds !== 'undefined'
    && rowSessionIds(session).some(id => bgAgentSessionIds.has(String(id).toLowerCase())))) {
    const badge = document.createElement('span');
    badge.className = 'bg-badge';
    const jobName = typeof session.bgJobName === 'string' && session.bgJobName.trim() ? session.bgJobName.trim() : null;
    badge.title = 'Background session run by the claude daemon' + (jobName ? ' — job ' + jobName : '') + (session.bgJobId ? ' (' + session.bgJobId + ')' : '') + ' — click to attach';
    const launchName = name => (name || '').replace(/\s\(\d+\)$/, '');
    badge.textContent = jobName && launchName(jobName) !== launchName(displayName) ? 'bg · ' + jobName : 'bg';
    summaryEl.prepend(badge);
  }

  if (session.type === 'terminal') {
    const badge = document.createElement('span');
    badge.className = 'terminal-badge';
    badge.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"/></svg>';
    summaryEl.prepend(badge);
  }
  // see .ai/contexts/cli-harnesses.md ("The sidebar badge")
  if (session.runtimeLabel) {
    const badge = document.createElement('span');
    badge.className = 'runtime-badge';
    badge.dataset.runtime = session.runtime;
    badge.textContent = session.runtimeLabel;
    badge.title = 'Session of the ' + session.runtimeLabel + ' CLI';
    summaryEl.prepend(badge);
  }
  info.appendChild(summaryEl);
  info.appendChild(metaEl);
  appendSearchSnippet(info, [...ids, rowHeadId(session)]);

  // Action buttons container
  const actions = document.createElement('div');
  actions.className = 'session-actions';

  const stopBtn = document.createElement('button');
  stopBtn.className = 'session-stop-btn';
  stopBtn.title = 'Stop session';
  stopBtn.setAttribute('aria-label', stopBtn.title);
  stopBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor"><rect x="2" y="2" width="8" height="8" rx="1"/></svg>';

  const detachBtn = document.createElement('button');
  detachBtn.className = 'session-detach-btn';
  detachBtn.title = session.remoteAlias ? `Detach (the session keeps running on ${remoteHostLabel(session.remoteAlias)})` : 'Detach (the session keeps running)';
  detachBtn.setAttribute('aria-label', detachBtn.title);
  detachBtn.innerHTML = ICONS.detach(12);

  const sendBtn = document.createElement('button');
  sendBtn.className = 'session-send-btn';
  sendBtn.title = 'Send a prompt…';
  sendBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/></svg>';
  if (session.remoteSendBlocked) {
    sendBtn.disabled = true;
    sendBtn.title = 'Send unavailable: ' + session.remoteSendBlocked;
  }

  const archiveBtn = document.createElement('button');
  archiveBtn.className = 'session-archive-btn';
  archiveBtn.title = session.archived ? 'Unarchive' : 'Archive';
  archiveBtn.innerHTML = ICONS.archive(16);
  if (archivingSessionIds.has(session.sessionId)) {
    archiveBtn.disabled = true;
    archiveBtn.title = ARCHIVE_CHECKING_TITLE;
  }

  const forkBtn = document.createElement('button');
  forkBtn.className = 'session-fork-btn';
  forkBtn.title = 'Fork session';
  forkBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3h5v5"/><path d="M8 3h-5v5"/><path d="M21 3l-7.536 7.536a5 5 0 0 0-1.464 3.534v6.93"/><path d="M3 3l7.536 7.536a5 5 0 0 1 1.464 3.534v.93"/></svg>';

  const jsonlBtn = document.createElement('button');
  jsonlBtn.className = 'session-jsonl-btn';
  jsonlBtn.title = 'View messages';
  jsonlBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/></svg>';

  const unreadBtn = unreadButtonTemplate.cloneNode(true);
  unreadBtn.title = snapshot.responseReady ? 'Mark as read' : 'Mark as unread';
  unreadBtn.setAttribute('aria-label', unreadBtn.title);

  const bridgeBtn = document.createElement('button');
  bridgeBtn.className = 'session-bridge-btn';
  bridgeBtn.title = 'Open on claude.ai';
  bridgeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/></svg>';

  const deleteBtn = document.createElement('button');
  deleteBtn.className = 'session-delete-btn';
  deleteBtn.title = 'Delete session (removes the transcript from disk)';
  deleteBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

  const launchConfigBtn = document.createElement('button');
  launchConfigBtn.className = 'session-launch-config-btn';
  launchConfigBtn.title = 'Resume with config';
  launchConfigBtn.innerHTML = ICONS.launchConfig(14);

  actions.appendChild(stopBtn);
  actions.appendChild(detachBtn);
  if (session.remoteAlias) actions.appendChild(sendBtn);
  if (session.type !== 'terminal') {
    const launchable = session.canLaunch !== false;
    if (launchable) actions.appendChild(forkBtn);
    // see .ai/contexts/session-cache.md ("Remote hosts — descriptor-only sessions")
    if (!session.placeholder) actions.appendChild(jsonlBtn);
    actions.appendChild(unreadBtn);
    if (bridgeSessionUrl(session.bridgeSessionId)) actions.appendChild(bridgeBtn);
    actions.appendChild(archiveBtn);
    if (launchable) actions.appendChild(launchConfigBtn);
    if (!session.remoteAlias && launchable) actions.appendChild(deleteBtn);
  }

  if (isSelectableItem(item)) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'session-select-box';
    box.tabIndex = -1;
    box.setAttribute('aria-label', 'Select session');
    row.appendChild(box);
  }
  row.appendChild(pin);
  row.appendChild(icon);
  row.appendChild(info);
  row.appendChild(actions);
  item.appendChild(row);

  updateSessionSubagentCount(item, session);
  return item;
}

function startRename(summaryEl, session) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'session-rename-input';
  input.value = session.name || session.aiTitle || session.summary;

  summaryEl.replaceWith(input);
  input.focus();
  input.select();

  const save = async () => {
    const newName = input.value.trim();
    const fallback = session.aiTitle || session.summary;
    const nameToSave = (newName && newName !== fallback) ? newName : null;
    await window.api.renameSession(session.sessionId, nameToSave);
    session.name = nameToSave;

    const newSummary = document.createElement('div');
    newSummary.className = 'session-summary';
    newSummary.textContent = nameToSave || fallback;
    newSummary.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startRename(newSummary, session);
    });
    input.replaceWith(newSummary);
  };

  input.addEventListener('blur', save);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') {
      input.removeEventListener('blur', save);
      const restored = document.createElement('div');
      restored.className = 'session-summary';
      restored.textContent = session.name || session.aiTitle || session.summary;
      restored.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        startRename(restored, session);
      });
      input.replaceWith(restored);
    }
  });
}

// see .ai/contexts/session-state.md
async function showDeleteSessionDialog(session) {
  if (!window.api.deleteSessionPreview) throw new Error('The delete preview backend is unavailable');
  const p = await window.api.deleteSessionPreview(session.sessionId);
  if (!p?.ok || !Array.isArray(p.partIds)) {
    throw new Error(p?.error || 'The delete preview backend is unavailable or returned no parts');
  }
  const partIds = [...p.partIds];

  return enqueueModalQuestion(() => new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'new-session-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'new-session-dialog delete-worktree-dialog';

    const label = cleanDisplayName(session.name || session.aiTitle || session.summary) || session.sessionId;
    dialog.innerHTML = `
      <h3></h3>
      <div class="delete-worktree-warning">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        <span>The transcript is removed from disk permanently. This cannot be undone — use <strong>Archive</strong> instead to hide a session while keeping the file.</span>
      </div>
      <div class="delete-worktree-status" id="dss-status">
        <span class="dwt-loading">Checking what will be removed…</span>
      </div>
      <div class="new-session-actions">
        <button class="new-session-cancel-btn" id="dss-cancel">Cancel</button>
        <button class="delete-worktree-confirm-btn" id="dss-confirm">Delete permanently</button>
      </div>
    `;

    window.renderSessionText(dialog.querySelector('h3'), ['Delete session "', { session, label }, '"?']);

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const statusEl = dialog.querySelector('#dss-status');
    const projectLine = `<div class="dwt-dirty-label">Project: ${escapeHtml(session.projectPath || 'unknown')}</div>`;

    const parts = [];
    parts.push(p.parts > 1
      ? `${p.parts} parts of this conversation, ${p.transcripts} files on disk`
      : p.transcripts > 0
      ? `${p.transcripts} file${p.transcripts !== 1 ? 's' : ''} on disk`
      : 'no transcript on disk (this session never started)');
    if (p.subagents > 0) parts.push(`${p.subagents} subagent transcript${p.subagents !== 1 ? 's' : ''}`);
    statusEl.innerHTML = projectLine + `<pre class="dwt-dirty-list">${escapeHtml(parts.join('\n'))}</pre>`;

    const reportChoice = window.observeModalQuestion(dialog, 'delete-session', session);

    function close(confirmed) {
      reportChoice(confirmed ? 'Delete permanently' : 'cancel');
      overlay.remove();
      unregister();
      resolve(confirmed);
    }

    dialog.querySelector('#dss-cancel').onclick = () => close(false);
    dialog.querySelector('#dss-confirm').onclick = () => close({ partIds });
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });

    const unregister = registerModal({ overlay, cancel: () => close(false) });
    dialog.querySelector('#dss-cancel').focus();
  }));
}

// --- Delete worktree confirmation dialog ---
async function showDeleteWorktreeDialog(name, worktreePath, freshStatus) {
  return enqueueModalQuestion(() => new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'new-session-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'new-session-dialog delete-worktree-dialog';

    dialog.innerHTML = `
      <h3>Delete worktree "${escapeHtml(name)}"?</h3>
      <div class="delete-worktree-warning">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;margin-top:1px"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        <span>Any uncommitted changes in this worktree will be permanently lost.</span>
      </div>
      <div class="dwt-dirty-list" id="dwt-path" title="${escapeHtml(worktreePath)}">${escapeHtml(worktreePath)}</div>
      <div class="delete-worktree-status" id="dwt-status">
        <span class="dwt-loading">Checking worktree status…</span>
      </div>
      <div class="new-session-actions">
        <button class="new-session-cancel-btn" id="dwt-cancel">Cancel</button>
        <button class="delete-worktree-confirm-btn" id="dwt-confirm" disabled>Delete worktree</button>
      </div>
    `;

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const statusEl = dialog.querySelector('#dwt-status');
    const confirmBtn = dialog.querySelector('#dwt-confirm');
    const reportChoice = window.observeModalQuestion(dialog, 'delete-worktree');
    let shown;

    Promise.resolve().then(() => freshStatus || window.api.worktreeStatus(worktreePath)).then((status) => {
      if (!overlay.isConnected) return;
      if (!status?.ok || !Array.isArray(status.dirty) || typeof status.fingerprint !== 'string') {
        throw new Error(status?.error || 'The preview is unavailable');
      }
      shown = { fingerprint: status.fingerprint, confirmLocked: false, confirmSubmodules: false };
      const fullPath = worktreePath.replace(/\\/g, '/');
      const home = (status.homeDir || '').replace(/\\/g, '/').replace(/\/$/, '');
      const homePrefix = home && (fullPath === home || fullPath.startsWith(home + '/'));
      dialog.querySelector('#dwt-path').textContent = homePrefix ? '~' + fullPath.slice(home.length) : worktreePath;
      const details = `<div>Branch: ${escapeHtml(status.branch || '(detached HEAD)')}</div>`
        + `<div>Running sessions: ${(status.sessions || []).length ? status.sessions.map(session =>
          `<div>${escapeHtml(session.sessionId)} — ${escapeHtml(session.cwd)}</div>`).join('') : 'none'}</div>`
        + (status.ignoredCount > 0 ? `<div>${status.ignoredCount} ignored file or directory entries will also be deleted (including any .env or node_modules). Contents of ignored directories are not counted individually.</div>` : '');
      let changes;
      if (status.total === 0) {
        changes = '<span class="dwt-clean">Worktree is clean — no uncommitted changes.</span>';
      } else {
        const visible = status.dirty.slice(0, 10);
        const overflow = status.total - visible.length;
        const lines = visible.map(line => escapeHtml(line)).join('\n');
        const extra = overflow > 0 ? `\n+ ${overflow} more…` : '';
        changes = `<div class="dwt-dirty-label">${status.total} uncommitted file${status.total !== 1 ? 's' : ''}:</div><pre class="dwt-dirty-list">${lines}${extra}</pre>`;
      }
      statusEl.innerHTML = details + changes + (status.submodules?.length
        ? `<div>Submodules: ${status.submodules.slice(0, 10).map(escapeHtml).join(', ')}${status.submodules.length > 10 ? ` (+ ${status.submodules.length - 10} more)` : ''}</div><label><input type="checkbox" id="dwt-submodules-confirm"> Delete this worktree and its submodules with force</label>` : '') + (status.locked
        ? `<div class="dwt-error">Locked${status.lockReason ? ': ' + escapeHtml(status.lockReason) : ''}</div><label><input type="checkbox" id="dwt-lock-confirm"> Delete this locked worktree, overriding its lock</label>` : '');
      const updateConsent = () => {
        shown.confirmLocked = !!dialog.querySelector('#dwt-lock-confirm')?.checked;
        shown.confirmSubmodules = !!dialog.querySelector('#dwt-submodules-confirm')?.checked;
        confirmBtn.disabled = (!!status.locked && !shown.confirmLocked)
          || (!!status.submodules?.length && !shown.confirmSubmodules);
      };
      updateConsent();
      const lockConfirm = dialog.querySelector('#dwt-lock-confirm');
      if (lockConfirm) lockConfirm.onchange = updateConsent;
      const submodulesConfirm = dialog.querySelector('#dwt-submodules-confirm');
      if (submodulesConfirm) submodulesConfirm.onchange = updateConsent;
    }).catch((err) => {
      if (!overlay.isConnected) return;
      confirmBtn.disabled = true;
      statusEl.innerHTML = '<span class="dwt-error">Unable to read worktree status. Cancel, review the folder, then try Delete again.</span>';
      showSessionActionFailure('Delete worktree', { projectPath: worktreePath },
        new Error(`${err.message} Cancel, review the folder, then try Delete again.`));
    });

    function close(confirmed) {
      reportChoice(confirmed ? 'Delete worktree' : 'cancel');
      overlay.remove();
      unregister();
      resolve(confirmed);
    }

    dialog.querySelector('#dwt-cancel').onclick = () => close(false);
    confirmBtn.onclick = () => { if (shown && !confirmBtn.disabled) close(shown); };
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(false); });

    const unregister = registerModal({ overlay, cancel: () => close(false) });
    dialog.querySelector('#dwt-cancel').focus();
  }));
}
