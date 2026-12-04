const path = require('path');
const fs = require('fs');
const { StringDecoder } = require('node:string_decoder');
const { isDeepStrictEqual } = require('node:util');
const { readSubagentMeta, classifyUserText, workflowRunDirectories } = require('./read-session-file');
const { classifyTranscriptPath } = require('./subagent-attribution');
const { scanContinuationIndex } = require('./session-continuations');
const { state: TRACE, trace } = require('./src/main/shared/activity-trace');
const { SUBAGENT_LIVE_TTL_MS } = require('./public/subagent-timing');
const { releaseWindowsPty } = require('./src/main/terminals/pty-ops');
const { encodeProjectPath } = require('./encode-project-path');

/**
 * Fork detection for active PTY sessions.
 * Call init(ctx) once with shared context.
 */
let PROJECTS_DIR, activeSessions, getMainWindow, log, rekeyMcpServer, rekeyActivity, clearOwner, getDescriptorIdentity, setTimeoutFn, hasTaskRecord, getBackgroundTarget, rekeyMetadata, backgroundJobExists;
let onBackgroundConfirmed;
let getLiveDescriptors, onDescriptorSession;
const descriptorSessions = new Map();
const descriptorFailures = new Map();
const DESCRIPTOR_RETRY_MS = 30000;
let rekeyGeneration = 0;

function init(ctx) {
  PROJECTS_DIR = ctx.PROJECTS_DIR;
  activeSessions = ctx.activeSessions;
  getMainWindow = ctx.getMainWindow;
  log = ctx.log;
  rekeyMcpServer = ctx.rekeyMcpServer;
  rekeyActivity = ctx.rekeyActivity || (() => {});
  clearOwner = ctx.clearOwner || (() => 'pending');
  getDescriptorIdentity = ctx.getDescriptorIdentity || (() => null);
  setTimeoutFn = ctx.setTimeout || setTimeout;
  hasTaskRecord = ctx.hasTaskRecord || (() => false);
  getBackgroundTarget = ctx.getBackgroundTarget || (() => null);
  rekeyMetadata = ctx.rekeyMetadata || (() => {});
  backgroundJobExists = ctx.backgroundJobExists || (() => false);
  onBackgroundConfirmed = ctx.onBackgroundConfirmed || (() => {});
  getLiveDescriptors = ctx.getLiveDescriptors || (() => []);
  onDescriptorSession = ctx.onDescriptorSession || (() => {});
  descriptorSessions.clear();
  descriptorFailures.clear();
  launchMatches.clear();
  rekeyGeneration = 0;
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  rekeyed.clear();
  signalsCache.clear();
  for (const timer of recheckTimers.values()) clearTimeout(timer);
  recheckTimers.clear();
}

// see .ai/contexts/cli-session-state.md ("Owner of a /clear transcript")
const rekeyed = new Map();

function isLive(sessionId) {
  const session = activeSessions && activeSessions.get(sessionId);
  return !!session && !session.exited;
}

/** The id a session is keyed under now, following the re-keys of forks and /clear. */
const CLEAR_COMMANDS = new Set(['/clear', '/reset', '/new']);

const normalizeSessionId = id => typeof id === 'string' ? id.toLowerCase() : id;

function isClearCommand(command) {
  return typeof command === 'string' && CLEAR_COMMANDS.has(command.trim().split(/\s+/)[0]);
}

function logOwnerOnce(session, file, line) {
  const logged = session._ownerLogged || (session._ownerLogged = new Map());
  if (logged.get(file) === line) return;
  logged.set(file, line);
  log.info(line);
}

function currentSessionId(sessionId) {
  const key = normalizeSessionId(sessionId);
  const liveKeys = [...(activeSessions || [])].filter(([id, session]) => normalizeSessionId(id) === key && session && !session.exited);
  if (liveKeys.length) {
    rekeyed.delete(key);
    return liveKeys.length === 1 ? liveKeys[0][0] : key;
  }
  const target = rekeyed.get(key);
  if (target === undefined) return key;
  const live = [...(activeSessions || [])].some(([id, session]) => normalizeSessionId(id) === target && session && !session.exited);
  if (!live) {
    rekeyed.delete(key);
    return key;
  }
  const targetKeys = [...activeSessions].filter(([id, session]) => normalizeSessionId(id) === target && session && !session.exited);
  return targetKeys.length === 1 ? targetKeys[0][0] : target;
}

function recordRekey(oldId, newId) {
  oldId = normalizeSessionId(oldId);
  newId = normalizeSessionId(newId);
  for (const [from, to] of rekeyed) if (to === oldId) rekeyed.set(from, newId);
  rekeyed.set(oldId, newId);
}

const recheckTimers = new Map();
const RECHECK_MS = 1000;

function scheduleRecheck(folder, ms = RECHECK_MS) {
  if (recheckTimers.has(folder)) return;
  const timer = setTimeoutFn(() => {
    recheckTimers.delete(folder);
    detectSessionTransitions(folder);
  }, ms);
  if (timer && typeof timer.unref === 'function') timer.unref();
  recheckTimers.set(folder, timer);
}

// --- Subagent spawn / completion detection ---

// see .ai/contexts/subagent-observability.md
const SETTLE_TICK_MS = 5000;
const STABLE_MS = 30000;
const MAX_STABLE_MS = 300000;
const STABLE_LADDER_MS = [STABLE_MS, 120000, MAX_STABLE_MS];
let settleTimer = null;

function nextStableMs(current) {
  const i = STABLE_LADDER_MS.indexOf(current || STABLE_MS);
  if (i < 0 || i + 1 >= STABLE_LADDER_MS.length) return MAX_STABLE_MS;
  return STABLE_LADDER_MS[i + 1];
}

function hasUnsettledSubagents(session) {
  if (!session.knownSubagents) return false;
  for (const known of session.knownSubagents.values()) {
    if (known._cliTask) continue;
    if (!known.completed || known._recheckStart) return true;
  }
  return false;
}

function armSubagentSettleTick(session) {
  if (settleTimer || !hasUnsettledSubagents(session)) return;
  settleTimer = setTimeout(runSubagentSettleTick, SETTLE_TICK_MS);
  if (typeof settleTimer.unref === 'function') settleTimer.unref();
}

function runSubagentSettleTick() {
  settleTimer = null;
  if (!activeSessions) return;
  for (const [sessionId, session] of [...activeSessions, ...descriptorSessions]) {
    if (session.exited || session.isPlainTerminal || session.isAttach || !session.projectFolder) continue;
    if (!hasUnsettledSubagents(session)) continue;
    detectSubagentTransitions(
      session.realSessionId || sessionId,
      session,
      path.join(PROJECTS_DIR, session.projectFolder)
    );
  }
}

function refreshDescriptorSessions() {
  let descriptors;
  try { descriptors = getLiveDescriptors(); }
  catch (err) {
    log.warn(`[descriptor-subagents] refresh failed: ${err.message}`);
    return;
  }
  const observed = new Set();
  const owned = new Set([...activeSessions].filter(([, s]) => s && !s.exited && !s.isPlainTerminal && !s.isAttach)
    .map(([key, s]) => normalizeSessionId(s.realSessionId || key)));
  const owners = new Map();
  const selected = new Map();
  for (const descriptor of descriptors) {
    try {
      const id = normalizeSessionId(descriptor.sessionId);
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
        || typeof descriptor.cwd !== 'string' || !path.isAbsolute(descriptor.cwd) || owned.has(id)) continue;
      if (!owners.has(id)) owners.set(id, new Set());
      owners.get(id).add(JSON.stringify([descriptor.pid, descriptor.startedAt]));
      const previous = selected.get(id);
      if (!previous || (descriptor.startedAt ?? Infinity) < (previous.startedAt ?? Infinity)
        || (descriptor.startedAt === previous.startedAt && descriptor.pid < previous.pid)) selected.set(id, descriptor);
    } catch (err) {
      log.warn(`[descriptor-subagents] ?: ${err.message}`);
    }
  }
  for (const descriptor of selected.values()) {
    let sessionId;
    let identity;
    try {
      sessionId = normalizeSessionId(descriptor.sessionId);
      observed.add(sessionId);
      const projectFolder = encodeProjectPath(descriptor.cwd);
      const descriptorOwners = owners.get(sessionId);
      const previous = descriptorSessions.get(sessionId) || descriptorFailures.get(sessionId);
      const continuing = previous?.projectFolder === projectFolder
        && [...descriptorOwners].some(owner => previous.descriptorOwners.has(owner));
      identity = continuing ? previous.identity : JSON.stringify([sessionId, descriptor.pid, descriptor.startedAt, projectFolder]);
      if (descriptorSessions.get(sessionId)?.identity === identity) {
        descriptorSessions.get(sessionId).descriptorOwners = descriptorOwners;
        continue;
      }
      const failure = descriptorFailures.get(sessionId);
      if (failure?.identity === identity && Date.now() - failure.failedAt < DESCRIPTOR_RETRY_MS) continue;
      if (failure?.identity !== identity) descriptorFailures.delete(sessionId);
      const session = { projectFolder, identity, descriptorOwners, descriptorBacked: true };
      descriptorSessions.set(sessionId, session);
      const folderPath = path.join(PROJECTS_DIR, projectFolder);
      detectSubagentTransitions(sessionId, session, folderPath);
      Promise.resolve(onDescriptorSession(sessionId, session, folderPath))
        .catch(err => log.warn(`[descriptor-subagents] ${sessionId}: ${err.message}`));
    } catch (err) {
      const session = descriptorSessions.get(sessionId);
      if (sessionId) descriptorSessions.delete(sessionId);
      const failure = descriptorFailures.get(sessionId);
      if (!failure || failure.identity !== identity) log.warn(`[descriptor-subagents] ${sessionId || '?'}: ${err.message}`);
      if (sessionId) descriptorFailures.set(sessionId, { identity, failedAt: Date.now(),
        projectFolder: session?.projectFolder || failure?.projectFolder,
        descriptorOwners: owners.get(sessionId) });
    }
  }
  for (const id of descriptorSessions.keys()) if (!observed.has(id)) descriptorSessions.delete(id);
  for (const id of descriptorFailures.keys()) if (!observed.has(id)) descriptorFailures.delete(id);
}

/** Walk <folder>/<sessionId>/subagents/ and detect new or completed subagent files.
 *  Mutates session.knownSubagents (Map<agentId, { mtimeMs, completed }>).
 *  Emits IPC 'subagent-spawned' and 'subagent-completed' via mainWindow. */
function detectSubagentTransitions(sessionId, session, folderPath) {
  const subagentsDir = path.join(folderPath, sessionId, 'subagents');

  // --- Hot-path cache: avoid readdirSync + N×statSync when dir is quiet ---
  // With 1000+ subagents, the full scan blocks the main thread ~70 ms per
  // flush. We cache the dir's mtime; when it hasn't changed, no new files
  // could have appeared, so we skip readdirSync AND statSync for unknown
  // files. Known-active entries still get statSync for the stability timer.
  //
  // Session-local state:
  //   _prevDirMtime  — subagentsDir mtime at the last readdirSync
  //   _subFileList   — .jsonl file list from that scan
  let dirMtime;
  try {
    dirMtime = fs.statSync(subagentsDir).mtimeMs;
  } catch {
    return; // directory doesn't exist yet — normal
  }

  const isBootstrap = !session.knownSubagents;
  const runDirs = workflowRunDirectories(subagentsDir);
  const workflowFiles = [];
  for (const dir of runDirs) {
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && classifyTranscriptPath(path.join(sessionId, 'subagents', 'workflows', path.basename(dir), entry.name))?.agentId) {
          workflowFiles.push(path.relative(subagentsDir, path.join(dir, entry.name)));
        }
      }
    } catch {}
  }
  const workflowStamp = JSON.stringify(workflowFiles.sort());
  const workflowsChanged = workflowStamp !== session._workflowStamp;

  // dirChanged: true when dir mtime moved or we have no prior scan yet.
  // Also true when the prior scan returned 0 files: the dir mtime may not
  // advance within the same filesystem-clock tick on fast writes, so we
  // must rescan until we see at least one file to avoid missing arrivals.
  const prevFileList = session._subFileList;
  const dirChanged = isBootstrap
    || workflowsChanged
    || session._prevDirMtime !== dirMtime
    || !prevFileList
    || prevFileList.length === 0;

  let files;
  if (dirChanged) {
    try {
      files = fs.readdirSync(subagentsDir).filter(f => f.endsWith('.jsonl'));
      files.push(...workflowFiles);
      files = files.filter(file => classifyTranscriptPath(path.join(sessionId, 'subagents', file))?.agentId);
    } catch {
      return;
    }
    session._prevDirMtime = dirMtime;
    session._workflowStamp = workflowStamp;
    session._subFileList = files;
  } else {
    // Dir mtime unchanged and we saw files before — reuse cached list; no
    // new files can have appeared.
    files = prevFileList;
  }

  if (isBootstrap) {
    session.knownSubagents = new Map();
  }

  const mainWindow = getMainWindow();
  const now = Date.now();
  const FRESH_SIGHTING_MS = 60000; // post-bootstrap: first sighting counts as live if newer than this
  const LIVE_RECHECK_MS = 300000; // an agent completed by the stability timer stays falsifiable this long
  // Re-emit subagent-spawned (idempotent on the renderer side — it just
  // refreshes the entry's last-seen timestamp) at most every HEARTBEAT_MS
  // while an agent's file keeps growing. Without this, the renderer's 60s
  // liveness TTL evicts any subagent that runs longer than a minute — the
  // common case — and the parent's indicator goes dark while the agent is
  // still working. A file that stops growing needs no heartbeat: it either
  // completes via the 30s stability timer (subagent-completed) or, if the
  // parent PTY died first, the renderer TTL prunes it — both under 60s of
  // silence, so the orphan behavior is unchanged.
  const HEARTBEAT_MS = 20000;
  let historyCount, newestAgeMs;
  if (TRACE.on && isBootstrap) { historyCount = 0; newestAgeMs = null; }

  for (const file of files) {
    const classified = classifyTranscriptPath(path.join(sessionId, 'subagents', file));
    if (!classified?.agentId) continue;
    const agentId = classified.agentId;
    if (hasTaskRecord(sessionId, agentId)) {
      const entry = session.knownSubagents.get(agentId);
      if (entry) entry._cliTask = true;
      continue;
    }
    const filePath = path.join(subagentsDir, file);

    const known = session.knownSubagents.get(agentId);

    // Completed and settled — nothing more to do, skip statSync. An entry
    // still carrying a recheck window is the exception: it was only assumed
    // finished, and growth would disprove that.
    if (known && known.completed && !known._recheckStart) continue;

    // Dir unchanged → no new entries can exist; skip statSync for unknown files.
    if (!known && !dirChanged) continue;

    let stat;
    try { stat = fs.statSync(filePath); } catch { continue; }
    const mtimeMs = stat.mtimeMs;

    if (!known) {
      const isFresh = (now - mtimeMs) < FRESH_SIGHTING_MS;
      const looksAlive = !isBootstrap && isFresh;
      if (!looksAlive) {
        const recheck = session.descriptorBacked || !isBootstrap || isFresh;
        session.knownSubagents.set(agentId, {
          mtimeMs,
          completed: true,
          _completedAt: now,
          subagentType: null,
          description: null,
          _lastHeartbeatAt: now,
          _recheckStart: recheck ? now : null,
        });
        if (TRACE.on) {
          const ageMs = now - mtimeMs;
          if (isBootstrap && !recheck) {
            historyCount++;
            newestAgeMs = newestAgeMs === null ? ageMs : Math.min(newestAgeMs, ageMs);
          } else if (isBootstrap) {
            trace('subagent.bootstrap-candidate', sessionId, { agentId, ageMs, recheck, source: 'transcript-mtime', confidence: 'inferred' });
          } else {
            trace('subagent.assumed-finished', sessionId, { agentId, ageMs, bootstrap: false, recheck, source: 'transcript-mtime', confidence: 'inferred' });
          }
        }
        continue;
      }

      // First sighting of a live file — always post-bootstrap, so a genuine spawn.
      const meta = readSubagentMeta(filePath) || {};
      session.knownSubagents.set(agentId, {
        mtimeMs,
        completed: false,
        _completedAt: null,
        subagentType: meta.agentType || null,
        description: meta.description || null,
        _lastHeartbeatAt: now,
      });
      log.info(`[subagent-spawn] parent=${sessionId} agentId=${agentId} type=${meta.agentType || 'unknown'}`);
      if (TRACE.on) trace('subagent.spawned', sessionId, { agentId, kind: 'spawn', subagentType: meta.agentType || null, ageMs: now - mtimeMs, source: 'transcript-mtime', confidence: 'inferred', sent: !!(mainWindow && !mainWindow.isDestroyed()) });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('subagent-spawned', {
          parentSessionId: sessionId,
          agentId,
          subagentType: meta.agentType || null,
          description: meta.description || null,
        });
      }
    } else if (known.completed) {
      // Inside the recheck window of an assumed-finished entry. A file that
      // grows is alive: undo the assumption and emit the withheld spawn.
      if (mtimeMs !== known.mtimeMs) {
        const meta = readSubagentMeta(filePath) || {};
        if (TRACE.on) trace('subagent.rehabilitated', sessionId, { agentId, withheldForMs: now - known._recheckStart, subagentType: meta.agentType || null, source: 'transcript-mtime', confidence: 'inferred', sent: !!(mainWindow && !mainWindow.isDestroyed()) });
        known.mtimeMs = mtimeMs;
        known.completed = false;
        known._completedAt = null;
        if (known._recheckMs) known._stableMs = nextStableMs(known._stableMs);
        known._recheckStart = null;
        known._recheckMs = null;
        known._stableStart = null;
        known.subagentType = meta.agentType || null;
        known.description = meta.description || null;
        known._lastHeartbeatAt = now;
        log.info(`[subagent-spawn-late] parent=${sessionId} agentId=${agentId} type=${meta.agentType || 'unknown'}`);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('subagent-spawned', {
            parentSessionId: sessionId,
            agentId,
            subagentType: meta.agentType || null,
            description: meta.description || null,
          });
        }
      } else if (now - known._recheckStart >= (known._recheckMs || STABLE_MS)) {
        // Observed motionless for a full stability window — settled.
        known._recheckStart = null;
        known._recheckMs = null;
      }
    } else {
      if (mtimeMs !== known.mtimeMs) {
        // File is still being written — update mtime, reset stability clock
        known.mtimeMs = mtimeMs;
        known._stableStart = null;
        // Still-alive heartbeat (throttled) — see HEARTBEAT_MS above.
        const unseenForMs = now - (known._lastHeartbeatAt || 0);
        if (unseenForMs >= HEARTBEAT_MS && mainWindow && !mainWindow.isDestroyed()) {
          // see .ai/contexts/subagent-observability.md
          const stale = unseenForMs >= SUBAGENT_LIVE_TTL_MS;
          known._lastHeartbeatAt = now;
          if (TRACE.on) trace('subagent.spawned', sessionId, { agentId, kind: stale ? 'reannounce' : 'heartbeat', subagentType: known.subagentType || null, source: 'transcript-mtime', confidence: 'inferred', sent: true });
          mainWindow.webContents.send('subagent-spawned', {
            parentSessionId: sessionId,
            agentId,
            subagentType: known.subagentType || null,
            description: known.description || null,
            ...(stale ? {} : { _heartbeat: true }),
          });
        }
      } else {
        // mtime stable — start or continue stability timer
        if (!known._stableStart) {
          known._stableStart = now;
        } else if (now - known._stableStart >= (known._stableMs || STABLE_MS)) {
          known.completed = true;
          known._completedAt = now;
          known._recheckStart = now;
          known._recheckMs = LIVE_RECHECK_MS;
          log.info(`[subagent-complete] parent=${sessionId} agentId=${agentId}`);
          if (TRACE.on) trace('subagent.completed', sessionId, { agentId, stableForMs: now - known._stableStart, reason: 'mtime-stable', source: 'transcript-mtime', confidence: 'inferred', sent: !!(mainWindow && !mainWindow.isDestroyed()) });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('subagent-completed', {
              parentSessionId: sessionId,
              agentId,
            });
          }
        }
      }
    }
  }

  // GC: forget an entry only once its file has left the disk, which bounds the
  // map by the directory's own size. See .ai/contexts/subagent-observability.md
  if (dirChanged && session.knownSubagents.size > files.length) {
    const onDisk = new Set();
    for (const file of files) {
      const classified = classifyTranscriptPath(path.join(sessionId, 'subagents', file));
      if (classified?.agentId) onDisk.add(classified.agentId);
    }
    for (const agentId of session.knownSubagents.keys()) {
      if (!onDisk.has(agentId)) session.knownSubagents.delete(agentId);
    }
  }

  if (TRACE.on && isBootstrap) trace('subagent.history-summary', sessionId, { historyCount, newestAgeMs, source: 'transcript-mtime', confidence: 'historical' });
  armSubagentSettleTick(session);
}

// --- Fork detection ---

// see .ai/contexts/cli-session-state.md ("Fork tab identity")
const signalsCache = new Map();
const SIGNALS_CACHE_MAX = 256;
const SIGNAL_READ_BYTES = 512 * 1024;
const FORK_SIGNAL_READ_BYTES = 8 * 1024 * 1024;
const FORK_SOURCE_CHUNK_BYTES = 512 * 1024;
const FORK_SOURCE_MAX_BYTES = 64 * 1024 * 1024;
const FORK_SOURCE_MAX_CPU_US = 250000;
const FORK_ID_GRACE_MS = 10000;

function readNewSessionSignals(filePath, budget = SIGNAL_READ_BYTES) {
  let stat;
  try { stat = fs.statSync(filePath); } catch { stat = null; }
  const cached = stat && signalsCache.get(filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.budget === budget) return cached.signals;
  const signals = readSignalsFromDisk(filePath, stat ? Math.min(stat.size, budget) : budget);
  if (stat) {
    if (signalsCache.size >= SIGNALS_CACHE_MAX) signalsCache.clear();
    signalsCache.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs, budget, signals });
  }
  return signals;
}

function* readSignalEntries(filePath, length, position = 0) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let skipPartial = position > 0 && fs.readSync(fd, buf, 0, 1, position - 1) > 0 && buf[0] !== 10;
    while (length > 0) {
      const bytesRead = fs.readSync(fd, buf, 0, Math.min(length, buf.length), position);
      if (!bytesRead) break;
      length -= bytesRead;
      position += bytesRead;
      const lines = (pending + decoder.write(buf.subarray(0, bytesRead))).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (skipPartial) { skipPartial = false; continue; }
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        if (entry && typeof entry === 'object') yield entry;
      }
      if (skipPartial) pending = '';
    }
    if (!skipPartial && pending) {
      let entry;
      try { entry = JSON.parse(pending + decoder.end()); } catch {}
      if (entry && typeof entry === 'object') yield entry;
    }
  } finally { fs.closeSync(fd); }
}

function readSignalsFromDisk(filePath, length) {
  let forkedFrom = null;
  let slug = null;
  let parentSessionId = null;
  let hasSnapshots = false;
  let cleared = false;
  let hasTurn = false;
  let firstTurn = null;
  try {
    for (const entry of readSignalEntries(filePath, length)) {
      if (entry.type === 'file-history-snapshot') { hasSnapshots = true; continue; }
      if (entry.type?.startsWith('api-request')) continue;
      if (entry.forkedFrom) forkedFrom = entry.forkedFrom.sessionId;
      if (entry.slug && !slug) slug = entry.slug;
      if (entry.sessionId && !parentSessionId) parentSessionId = entry.sessionId;
      if (entry.type === 'user') {
        const text = typeof entry.message?.content === 'string' ? entry.message.content : '';
        const kind = classifyUserText(text);
        if (kind.kind === 'skip') continue;
        cleared = kind.kind === 'command' && isClearCommand(kind.text);
      }
      if (entry.type === 'user' || entry.type === 'assistant') {
        hasTurn = true;
        firstTurn = { uuid: entry.uuid, type: entry.type, message: entry.message };
        break;
      }
    }
  } catch {}
  return { forkedFrom, slug, parentSessionId, hasSnapshots, cleared, hasTurn, firstTurn };
}

function sameTurn(entry, turn) {
  return entry?.uuid === turn.uuid && entry.type === turn.type && isDeepStrictEqual(entry.message, turn.message);
}

async function sourceContainsTurn(filePath, turn) {
  let file;
  try {
    let cpuUsed = 0;
    file = await fs.promises.open(filePath, 'r');
    let position = (await file.stat()).size;
    let remaining = FORK_SOURCE_MAX_BYTES;
    let pending = Buffer.alloc(0);
    while (position > 0 && remaining > 0) {
      const length = Math.min(position, remaining, FORK_SOURCE_CHUNK_BYTES);
      position -= length;
      remaining -= length;
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, position);
      if (bytesRead !== length) return 'capped';
      const cpuStart = process.cpuUsage();
      const data = Buffer.concat([buffer, pending]);
      let end = data.length;
      while (end > 0) {
        const newline = data.lastIndexOf(10, end - 1);
        if (newline < 0 && position > 0) break;
        const line = data.subarray(newline + 1, end).toString('utf8');
        end = Math.max(0, newline);
        if (!line.includes(turn.uuid) && !line.includes('compact_boundary')) continue;
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        if (sameTurn(entry, turn)) return 'matched';
        if (entry?.type === 'system' && entry.subtype === 'compact_boundary') return 'miss';
      }
      pending = Buffer.from(data.subarray(0, end));
      const cpu = process.cpuUsage(cpuStart);
      cpuUsed += cpu.user + cpu.system;
      if (cpuUsed >= FORK_SOURCE_MAX_CPU_US) return 'capped';
      await new Promise(resolve => setImmediate(resolve));
    }
    return position > 0 ? 'capped' : 'miss';
  } catch { return 'miss'; }
  finally { if (file) await file.close().catch(() => {}); }
}

function copiedTurnMatch(sessionId, session, newFile, filePath, turn) {
  const scans = session._forkScans || (session._forkScans = new Map());
  let scan = scans.get(newFile);
  if (scan) {
    if (scan.result !== 'capped') return scan.result;
    if (Date.now() < scan.retryAt) {
      scheduleRecheck(session.projectFolder, scan.retryAt - Date.now());
      return 'pending';
    }
  }
  if (sameTurn(readNewSessionSignals(filePath, FORK_SIGNAL_READ_BYTES).firstTurn, turn)) return 'matched';
  if (session._forkScanBusy) return 'pending';
  scan = { result: 'pending', attempts: (scan?.attempts || 0) + 1 };
  scans.set(newFile, scan);
  session._forkScanBusy = true;
  const owners = activeSessions;
  const sourceId = session.forkFrom;
  void sourceContainsTurn(filePath, turn).then(result => {
    session._forkScanBusy = false;
    if (activeSessions !== owners || owners.get(sessionId) !== session || session.exited
      || session.stopRequested || session.realSessionId || session.forkFrom !== sourceId) return;
    scan.result = result === 'capped' && scan.attempts >= 2 ? 'miss' : result;
    scan.retryAt = Date.now() + RECHECK_MS;
    scheduleRecheck(session.projectFolder);
  }).catch(() => { session._forkScanBusy = false; });
  return 'pending';
}

const CLEAR_OWNER_WAIT_MS = 60000;
const STALE_EMPTY_MS = 3600000;

function ageMs(filePath) {
  try { return Date.now() - fs.statSync(filePath).mtimeMs; } catch { return Infinity; }
}

function isFresh(filePath) {
  return ageMs(filePath) < CLEAR_OWNER_WAIT_MS;
}

// see .ai/contexts/session-state.md ("Proven continuation re-key")
const metadataWrites = new Set();
function transitionReason(session, sourceId, targetId, kind, jobId, reason, metadataCopied = false, error) {
  const key = JSON.stringify([sourceId, targetId, kind, jobId].map(value => typeof value === 'string' ? value.toLowerCase() : value));
  const diagnostics = session._transitionDiagnostics || (session._transitionDiagnostics = new Map());
  let reasons = diagnostics.get(key);
  if (!reasons) diagnostics.set(key, reasons = new Set());
  if (!error && reasons.has(reason)) return;
  reasons.add(reason);
  const message = `[session-transition] ${sourceId} → ${targetId} (${kind}) jobId=${jobId || 'none'} ${reason} metadataCopied=${metadataCopied}`;
  if (error) log?.error?.(message, error.message, error);
  else log?.info?.(message);
}

function backgroundProofMatches(context) {
  const { session, sourceId, targetId, jobId, projectFolder } = context;
  let fresh;
  try { fresh = freshContinuationIndex(session, sourceId, path.join(PROJECTS_DIR, projectFolder, sourceId + '.jsonl')); } catch {}
  const target = getBackgroundTarget(targetId);
  return backgroundCommandMatches(session, sourceId) && fresh?.complete && !fresh.unresolved
    && fresh.ids.length === 1 && normalizeSessionId(fresh.ids[0]) === normalizeSessionId(targetId)
    && target?.kind === 'bg' && normalizeSessionId(target.jobId) === normalizeSessionId(jobId);
}

function rekeySession(sessionId, newId, session, currentFiles, kind, background) {
  const sourceId = session.realSessionId || sessionId;
  const jobId = background?.jobId;
  const report = (reason, copied, error) => transitionReason(session, sourceId, newId, kind, jobId, reason, copied, error);
  if (session._metadataRekey) { report('metadata-pending', !!session._backgroundRekey?.copied); return; }
  let attempt;
  if (background) {
    const tuple = JSON.stringify([sourceId, newId, jobId].map(normalizeSessionId));
    attempt = session._backgroundRekey;
    if (attempt?.tuple !== tuple) {
      attempt = { tuple, copied: false, confirmed: false, context: { session, sourceKey: sessionId, sourceId,
        targetId: newId, jobId, projectFolder: session.projectFolder, exitDrain: session.exitDrain } };
      session._backgroundRekey = attempt;
    }
    if (!attempt.confirmed) {
      attempt.confirmed = true;
      try {
        Promise.resolve(onBackgroundConfirmed(attempt.context)).catch(error => report('confirmation-failed', attempt.copied, error));
      } catch (error) { report('confirmation-failed', attempt.copied, error); }
    }
  }
  const complete = () => {
    if (attempt) attempt.copied = true;
    let reason;
    if (activeSessions.get(sessionId) !== session) reason = 'source-replaced';
    else if (normalizeSessionId(session.realSessionId || sessionId) !== normalizeSessionId(sourceId)) reason = 'source-id-changed';
    else if (isLive(newId)) reason = 'target-live';
    else if (session.stopRequested) reason = 'source-stopped';
    else if (background && !backgroundProofMatches(attempt.context)) reason = 'background-proof-changed';
    else if (background && !backgroundJobExists(jobId)) reason = 'background-job-gone';
    if (reason) { report(reason, true); return; }
    publishRekey(sessionId, newId, session, currentFiles, kind, background);
    delete session._backgroundRekey;
  };
  try {
    if (attempt?.copied) { complete(); return; }
    const acknowledgment = rekeyMetadata(background ? sourceId : sessionId, newId, kind);
    if (acknowledgment?.then) {
      const pending = Promise.resolve(acknowledgment).then(complete)
        .catch(error => { report('metadata-failed', false, error); })
        .finally(() => {
          if (session._metadataRekey === pending) delete session._metadataRekey;
          if (activeSessions.get(sessionId) !== session && session._backgroundRekey === attempt) delete session._backgroundRekey;
          metadataWrites.delete(pending);
        });
      session._metadataRekey = pending;
      metadataWrites.add(pending);
      return;
    }
    if (background) complete();
    else publishRekey(sessionId, newId, session, currentFiles, kind, background);
  } catch (error) { report('metadata-failed', false, error); }
}

async function drainMetadataWrites() { await Promise.all([...metadataWrites]); }

function publishRekey(sessionId, newId, session, currentFiles, kind, background) {
  rekeyGeneration++;
  log.info(`[session-transition] ${sessionId} → ${newId} (${kind})`);
  session.knownJsonlFiles = new Set(currentFiles);
  for (const oldId of new Set([sessionId, session.realSessionId].filter(Boolean).map(normalizeSessionId))) {
    if (Number.isInteger(session.generation) && activeSessions.statusGenerations?.get(oldId) === session.generation) {
      activeSessions.statusGenerations.delete(oldId);
      activeSessions.statusExits?.delete(oldId);
    }
  }
  if (Number.isInteger(session.generation)) {
    (activeSessions.statusGenerations ||= new Map()).set(normalizeSessionId(newId), session.generation);
    activeSessions.statusExits?.delete(normalizeSessionId(newId));
  }
  session.realSessionId = newId;
  session.knownSubagents = null;
  session._prevDirMtime = undefined;
  session._subFileList = null;
  session._continuation = null;
  session.continuationSnapshot = session.projectFolder
    ? snapshotContinuations(path.join(PROJECTS_DIR, session.projectFolder, newId + '.jsonl'), newId) : null;
  session.backgroundCommandSource = null;
  session._pendingBackgroundContinuation = false;
  activeSessions.delete(sessionId);
  activeSessions.set(newId, session);
  recordRekey(sessionId, newId);
  rekeyMcpServer(sessionId, newId);
  rekeyActivity(sessionId, newId, kind);
  const mainWindow = getMainWindow();
  if (background) { session.backgrounded = true; session.backgroundJobId = background.jobId; void releaseWindowsPty(session.pty); }
  if (TRACE.on) trace('session.forked', sessionId, { newId, kind, jobId: background?.jobId || null, wasBusy: !!session._cliBusy, sent: !!(mainWindow && !mainWindow.isDestroyed()) });
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (background) mainWindow.webContents.send('session-forked', sessionId, newId, kind, background);
    else mainWindow.webContents.send('session-forked', sessionId, newId, kind);
  }
  if (background && session._continuationExit) session._continuationExit(true);
}

// see .ai/contexts/session-state.md ("Proven continuation re-key")
function detectContinuation(sessionId, session, folderPath, currentFiles, descriptorIdentity, descriptorSnapshot, backgroundOnly = false) {
  const sourceId = session.realSessionId || sessionId;
  const sourceFile = path.join(folderPath, sourceId + '.jsonl');
  let cached = session._continuation;
  if (!cached || cached.sourceId !== sourceId) cached = session._continuation = { sourceId, index: null, other: new Map() };
  let index;
  try {
    cached.index = scanContinuationIndex(sourceFile, sourceId, cached.index);
    index = JSON.parse(cached.index);
  } catch { return false; }
  if (!index.complete && (index.bytes < index.size || isFresh(sourceFile))) scheduleRecheck(session.projectFolder);
  const targets = new Set(index.ids);
  let fresh;
  try { fresh = freshContinuationIndex(session, sourceId, sourceFile); } catch {}
  const authorized = backgroundCommandMatches(session, sourceId);
  session._pendingBackgroundContinuation = !!(authorized && fresh && (!fresh.complete || (!fresh.unresolved && fresh.ids.length === 1)));
  if (session.exited && session._continuationExit && fresh?.complete && (fresh.unresolved || fresh.ids.length !== 1)) {
    session._continuationExit(false);
    return false;
  }
  if (authorized && fresh?.complete && !fresh.unresolved && fresh.ids.length === 1 && !session.isAttach && (!session.backgrounding || session.backgrounded)) {
    const newId = fresh.ids[0];
    if (normalizeSessionId(newId) !== normalizeSessionId(sourceId)) {
      const background = getBackgroundTarget(newId);
      if (background?.kind === 'bg' && background.jobId && backgroundJobExists(background.jobId)) {
        rekeySession(sessionId, newId, session, currentFiles, 'background', background);
        return !isLive(newId) || activeSessions.get(newId) === session;
      }
      transitionReason(session, sourceId, newId, 'background', background?.jobId,
        background?.kind === 'bg' && background.jobId ? 'background-job-pending' : 'background-proof-pending');
    }
  }
  if (session.exited || backgroundOnly) return false;
  for (const target of cached.other.keys()) if (!targets.has(target)) cached.other.delete(target);
  let identity;
  for (const newId of targets) {
    if (newId === sourceId || !currentFiles.includes(newId + '.jsonl') || isLive(newId)) continue;
    const file = path.join(folderPath, newId + '.jsonl');
    let mtimeMs;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch { continue; }
    try { identity ??= descriptorIdentity(); } catch { continue; }
    const previous = cached.other.get(newId);
    if (identity != null && previous && previous.mtimeMs === mtimeMs && previous.identity === identity) continue;
    let owner;
    try { owner = clearOwner(newId, session.pty && session.pty.pid, { closestWriter: true, descriptorSnapshot }); } catch { continue; }
    if (owner === 'mine') {
      rekeySession(sessionId, newId, session, currentFiles, 'continuation');
      return true;
    }
    const waiting = (owner === 'pending' || owner === 'absent') && isFresh(file);
    if (owner === 'other' || (owner === 'absent' && !waiting) || owner === 'unsupported') cached.other.set(newId, { mtimeMs, identity });
    else cached.other.delete(newId);
    if (waiting) scheduleRecheck(session.projectFolder);
  }
  return false;
}

function holdContinuationExit(sessionId, session, finish) {
  if (session.isPlainTerminal || session.isAttach || session.stopRequested || !session.projectFolder) return false;
  if (session.backgrounded) { finish(true); return true; }
  const sourceId = session.realSessionId || sessionId;
  if (!backgroundCommandMatches(session, sourceId)) return false;
  let index;
  try {
    const previous = session._continuation?.sourceId === sourceId ? session._continuation : { sourceId, index: null, other: new Map() };
    previous.index = scanContinuationIndex(path.join(PROJECTS_DIR, session.projectFolder, sourceId + '.jsonl'), sourceId, previous.index);
    session._continuation = previous;
    const file = path.join(PROJECTS_DIR, session.projectFolder, sourceId + '.jsonl');
    do { index = freshContinuationIndex(session, sourceId, file); } while (index && index.bytes < index.size);
  }
  catch { return false; }
  if (!index || index.unresolved || index.ids.length !== 1 || index.ids[0] === sourceId) return false;
  const timer = setTimeoutFn(() => {
    delete session._continuationExit;
    finish(false);
  }, 15000);
  if (timer?.unref) timer.unref();
  session._continuationExit = suppress => {
    clearTimeout(timer);
    delete session._continuationExit;
    finish(suppress);
  };
  detectSessionTransitions(session.projectFolder);
  return true;
}

/** Detect fork and /clear transitions for active PTY sessions in a folder */
function detectSessionTransitions(folder) {
  refreshDescriptorSessions();
  const generation = rekeyGeneration;
  const folderPath = path.join(PROJECTS_DIR, folder);
  let currentFiles;
  try {
    currentFiles = fs.readdirSync(folderPath).filter(f => f.endsWith('.jsonl'));
  } catch { return; }
  let descriptorIdentity;
  const descriptorSnapshot = {};
  const readIdentity = () => (descriptorIdentity ??= getDescriptorIdentity(descriptorSnapshot));

  for (const [sessionId, session] of [...activeSessions]) {
    // Run subagent detection for all non-exited, non-terminal sessions in this folder
    if (!session.exited && !session.isPlainTerminal && !session.isAttach && session.projectFolder === folder) {
      const effectiveSessionId = session.realSessionId || sessionId;
      detectSubagentTransitions(effectiveSessionId, session, folderPath);
    }

    if (!session.isPlainTerminal && session.knownJsonlFiles && session.projectFolder === folder
      && detectContinuation(sessionId, session, folderPath, currentFiles, readIdentity, descriptorSnapshot)) continue;

    if (session.exited || session.isPlainTerminal || !session.knownJsonlFiles || session.projectFolder !== folder) {
      if (!session.exited && !session.isPlainTerminal && session.forkFrom) {
        log.info(`[fork-detect] skipped session=${sessionId} forkFrom=${session.forkFrom||'none'} reason=${session.exited ? 'exited' : session.isPlainTerminal ? 'terminal' : !session.knownJsonlFiles ? 'noKnown' : 'folderMismatch('+session.projectFolder+' vs '+folder+')'}`);
      }
      continue;
    }

    if (session.forkFrom && !session.realSessionId && currentFiles.includes(sessionId + '.jsonl')) {
      session.realSessionId = sessionId;
      session.knownJsonlFiles.add(sessionId + '.jsonl');
      continue;
    }

    const awaitingFork = Boolean(session.forkFrom && !session.realSessionId);
    const graceRemaining = FORK_ID_GRACE_MS - (Date.now() - (session._openedAt || 0));
    if (awaitingFork && graceRemaining > 0) {
      scheduleRecheck(folder, graceRemaining);
      continue;
    }

    const newFiles = currentFiles.filter(f => !session.knownJsonlFiles.has(f));

    if (newFiles.length > 0) log.debug(`[detect] session=${sessionId} forkFrom=${session.forkFrom||'none'} folder=${folder} newFiles=${newFiles.length} knownCount=${session.knownJsonlFiles.size} currentCount=${currentFiles.length}`);

    if (newFiles.length === 0) continue;

    const emptyFiles = new Set(); // files with no signals yet (still being written)
    let recheck = false;

    for (const newFile of newFiles) {
      const newFilePath = path.join(folderPath, newFile);
      const newId = path.basename(newFile, '.jsonl');
      if (activeSessions.has(newId)) {
        if (newId !== sessionId) emptyFiles.add(newFile);
        continue;
      }
      const signals = readNewSessionSignals(newFilePath, awaitingFork ? FORK_SIGNAL_READ_BYTES : SIGNAL_READ_BYTES);

      // File exists but has no parseable content yet — skip and retry next cycle
      // But if the file's mtime is older than 1 hour, treat it as stale and archive it
      if (!signals.forkedFrom && !signals.parentSessionId && !signals.slug) {
        if (signals.hasSnapshots && session.forkFrom && !session.realSessionId) {
          log.info(`[detect] session=${sessionId} snapshot-only file=${newId} while awaiting a fork`);
        } else {
          const stale = ageMs(newFilePath) > STALE_EMPTY_MS;
          if (stale) {
            log.info(`[detect] session=${sessionId} archiving stale empty file=${newId}`);
          } else {
            emptyFiles.add(newFile);
            if (isFresh(newFilePath)) recheck = true;
          }
          continue;
        }
      }

      if (session.forkFrom) {
        log.info(`[detect] session=${sessionId} checking newFile=${newId} signals=${JSON.stringify({forkedFrom: signals.forkedFrom||null, parentSessionId: signals.parentSessionId||null, slug: signals.slug||null})} forkFrom=${session.forkFrom}`);
      } else {
        log.debug(`[detect] session=${sessionId} checking newFile=${newId} signals=${JSON.stringify({forkedFrom: signals.forkedFrom||null, parentSessionId: signals.parentSessionId||null, slug: signals.slug||null})} forkFrom=none`);
      }

      let matched = false;

      // Fork: forkedFrom.sessionId matches this active PTY or the session it was forked from
      if (signals.forkedFrom === sessionId || (session.forkFrom && signals.forkedFrom === session.forkFrom)) {
        matched = true;
      }
      // --fork-session: new file's parentSessionId matches the forkFrom source,
      // and the new file's name (newId) differs from both our PTY id and the source
      if (!matched && session.forkFrom && signals.parentSessionId === session.forkFrom && newId !== session.forkFrom) {
        matched = true;
      }
      if (!matched && awaitingFork && newId !== session.forkFrom && newId !== sessionId
        && typeof signals.firstTurn?.uuid === 'string' && signals.firstTurn.uuid && signals.firstTurn.message) {
        const result = copiedTurnMatch(sessionId, session, newFile,
          path.join(folderPath, session.forkFrom + '.jsonl'), signals.firstTurn);
        matched = result === 'matched';
        if (result === 'pending' || result === 'capped') {
          emptyFiles.add(newFile);
          continue;
        }
      }
      let pendingOwner = false;
      // see .ai/contexts/cli-session-state.md ("Owner of a /clear transcript")
      if (!matched && awaitingFork && signals.hasSnapshots && !signals.hasTurn) {
        const owner = clearOwner(newId, session.pty && session.pty.pid);
        if (owner === 'mine') matched = true;
        else pendingOwner = owner === 'pending';
        logOwnerOnce(session, newFile, `[detect] session=${sessionId} snapshot-only fork file=${newId} owner=${owner} matched=${matched}`);
      }
      if (!matched && signals.cleared && !awaitingFork && newId !== (session.realSessionId || sessionId)) {
        const owner = clearOwner(newId, session.pty && session.pty.pid);
        if (owner === 'mine') {
          matched = true;
        } else if (owner === 'pending' && isFresh(newFilePath)) {
          emptyFiles.add(newFile);
          recheck = true;
        }
        logOwnerOnce(session, newFile, `[detect] session=${sessionId} /clear file=${newId} owner=${owner} matched=${matched}`);
      }

      if (!matched && !signals.hasTurn && newId !== (session.realSessionId || sessionId) && ageMs(newFilePath) <= STALE_EMPTY_MS) {
        emptyFiles.add(newFile);
        if (isFresh(newFilePath) && (pendingOwner || !awaitingFork)) recheck = true;
      }

      if (session.forkFrom && !matched && !(session._noMatchLogged || (session._noMatchLogged = new Set())).has(newFile)) {
        session._noMatchLogged.add(newFile);
        log.info(`[detect] session=${sessionId} NO MATCH for newFile=${newId} forkFrom=${session.forkFrom} parentSessionId=${signals.parentSessionId||'null'} forkedFrom=${signals.forkedFrom||'null'}`);
      }

      if (matched) {
        rekeySession(sessionId, newId, session, currentFiles, signals.cleared && !awaitingFork ? 'clear' : 'fork');
        break; // Only one transition per session per flush
      }
    }

    // Update known files, but exclude empty ones so they get rechecked next cycle
    const updated = new Set(currentFiles);
    for (const f of emptyFiles) updated.delete(f);
    session.knownJsonlFiles = updated;
    if (recheck) scheduleRecheck(folder);
  }
  if (rekeyGeneration !== generation) refreshDescriptorSessions();
  for (const [sessionId, session] of descriptorSessions) {
    if (session.projectFolder === folder) detectSubagentTransitions(sessionId, session, folderPath);
  }
}


function snapshotContinuations(file, sourceId) {
  let index, serialized;
  try {
    do {
      serialized = scanContinuationIndex(file, sourceId, serialized);
      index = JSON.parse(serialized);
    } while (index.bytes < index.size);
    return continuationSnapshot(index, sourceId);
  } catch (err) {
    return err.code === 'ENOENT' ? { sourceId, bytes: 0, ids: [], freshIndex: null } : null;
  }
}

function continuationSnapshot(index, sourceId) {
  const pending = Buffer.from(index.pending || '', 'base64');
  const freshIndex = JSON.stringify({ ...index, ids: [], sealedIds: [], pending: '', invalid: false,
    unresolved: false, skipLine: !!pending.length || index.skipLine, complete: true });
  return { sourceId, bytes: index.bytes, ids: index.ids.map(normalizeSessionId), freshIndex };
}

async function snapshotContinuationsBeforeSpawn(file, sourceId) {
  let index, serialized;
  try {
    do {
      serialized = scanContinuationIndex(file, sourceId, serialized);
      index = JSON.parse(serialized);
      if (index.bytes < index.size) await new Promise(resolve => setImmediate(resolve));
    } while (index.bytes < index.size);
    return continuationSnapshot(index, sourceId);
  } catch (err) {
    return err.code === 'ENOENT' ? { sourceId, bytes: 0, ids: [], freshIndex: null } : null;
  }
}

function freshContinuationIndex(session, sourceId, file) {
  const snapshot = session.continuationSnapshot;
  if (!snapshot || normalizeSessionId(snapshot.sourceId) !== normalizeSessionId(sourceId)) return null;
  const cached = session._continuation;
  const stat = fs.statSync(file);
  if (stat.size < snapshot.bytes) return null;
  let previous = cached.freshIndex || snapshot.freshIndex;
  const fd = fs.openSync(file, 'r');
  const tailAt = position => {
    const tail = Buffer.alloc(Math.min(64, position));
    const bytes = fs.readSync(fd, tail, 0, tail.length, position - tail.length);
    return bytes === tail.length ? tail.toString('hex') : null;
  };
  try {
    if (snapshot.bytes && tailAt(snapshot.bytes) !== JSON.parse(snapshot.freshIndex).tail) return null;
    if (previous) {
      let candidate = JSON.parse(previous);
      if (candidate.bytes > stat.size || candidate.size > stat.size || candidate.tail !== tailAt(candidate.bytes)) {
        candidate = snapshot.freshIndex ? JSON.parse(snapshot.freshIndex) : null;
      }
      if (candidate) candidate.mtime = stat.mtime.toISOString();
      previous = candidate ? JSON.stringify(candidate) : null;
    }
  } finally { fs.closeSync(fd); }
  cached.freshIndex = scanContinuationIndex(file, sourceId, previous);
  const index = JSON.parse(cached.freshIndex);
  if (index.size < snapshot.bytes) return null;
  return { ...index, ids: index.ids.filter(id => !snapshot.ids.includes(normalizeSessionId(id))) };
}

function backgroundCommandMatches(session, sourceId) {
  return session.backgrounded || normalizeSessionId(session.backgroundCommandSource) === normalizeSessionId(sourceId);
}

function detectPendingBackgroundContinuations() {
  for (const [sessionId, session] of [...activeSessions]) {
    if (!session._pendingBackgroundContinuation || session.isAttach || session.isPlainTerminal || !session.projectFolder) continue;
    const folderPath = path.join(PROJECTS_DIR, session.projectFolder);
    detectContinuation(sessionId, session, folderPath, [...session.knownJsonlFiles], () => null, {}, true);
  }
}

// see .ai/contexts/cli-harnesses.md ("Launching: a session that learns its id afterwards")
const launchMatches = new Map();

function pendingLaunchSessions() {
  return [...activeSessions].filter(([, session]) => session && !session.exited && session.pendingLaunch && !session.realSessionId);
}

function hasPendingLaunches() {
  return pendingLaunchSessions().length > 0;
}

function resolvePendingLaunches(harness, candidatePaths) {
  if (!harness?.matchesLaunch || !harness.readLaunchSignals) return 0;
  const pending = pendingLaunchSessions().filter(([, session]) => session.runtime === harness.id);
  if (!pending.length) return 0;
  const candidates = [];
  for (const filePath of new Set(candidatePaths)) {
    const signals = harness.readLaunchSignals(filePath);
    if (signals?.sessionId && !isLive(signals.sessionId)) candidates.push(signals);
  }
  const bySession = new Map(pending.map(([tempId]) => [tempId, []]));
  const byCandidate = new Map(candidates.map(signals => [signals, []]));
  for (const [tempId, session] of pending) {
    for (const signals of candidates) {
      const match = harness.matchesLaunch(signals, session.pendingLaunch);
      if (!match) continue;
      bySession.get(tempId).push({ signals, match });
      byCandidate.get(signals).push({ tempId, session, match });
      if (!launchMatches.has(signals.sessionId)) launchMatches.set(signals.sessionId, new Set());
      launchMatches.get(signals.sessionId).add(tempId);
    }
  }
  let adopted = 0;
  const settled = new Set();
  const adoptable = signals => !settled.has(signals) && launchMatches.get(signals.sessionId)?.size === 1;
  const adopt = (tempId, session, signals) => {
    log.info(`[launch-detect] ${tempId} → ${signals.sessionId} (${harness.id}, originator=${signals.originator || 'none'})`);
    const kind = session.pendingLaunch.forkFrom ? 'fork' : 'new';
    session.pendingLaunch = null;
    settled.add(tempId);
    settled.add(signals);
    launchMatches.delete(signals.sessionId);
    rekeySession(tempId, signals.sessionId, session, [], kind);
    adopted++;
  };
  for (const [signals, owners] of byCandidate) {
    const exact = owners.filter(o => o.match === 'tag');
    if (exact.length === 1 && !settled.has(exact[0].tempId)) adopt(exact[0].tempId, exact[0].session, signals);
  }
  for (const [signals, owners] of byCandidate) {
    if (!adoptable(signals)) continue;
    const open = owners.filter(o => !settled.has(o.tempId));
    if (open.length !== 1) continue;
    const { tempId, session } = open[0];
    if (bySession.get(tempId).filter(c => adoptable(c.signals)).length !== 1) continue;
    adopt(tempId, session, signals);
  }
  return adopted;
}

function sweepPendingLaunches() {
  const { getHarness } = require('./src/main/harnesses');
  const since = new Map();
  for (const [, session] of pendingLaunchSessions()) {
    const harness = getHarness(session.runtime);
    if (!harness.matchesLaunch || !harness.folderPrefix) continue;
    const at = session.pendingLaunch.spawnedAt;
    since.set(harness, Math.min(since.get(harness) ?? at, at));
  }
  let adopted = 0;
  for (const [harness, spawnedAt] of since) {
    const candidates = [];
    for (const folder of harness.listFolders()) {
      const dir = harness.folderPath(folder);
      if (!dir) continue;
      for (const filePath of harness.listTranscripts(dir)) {
        try { if (fs.statSync(filePath).mtimeMs >= spawnedAt - 60000) candidates.push(filePath); } catch {}
      }
    }
    adopted += resolvePendingLaunches(harness, candidates);
  }
  return adopted;
}

module.exports = { drainMetadataWrites, init, detectSessionTransitions, detectSubagentTransitions, refreshDescriptorSessions, detectPendingBackgroundContinuations, snapshotContinuations, snapshotContinuationsBeforeSpawn, holdContinuationExit, currentSessionId, isClearCommand, normalizeSessionId,
  hasPendingLaunches, resolvePendingLaunches, sweepPendingLaunches };
