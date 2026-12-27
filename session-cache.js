const path = require('path');
const fs = require('fs');
const { performance } = require('node:perf_hooks');
const { Worker: NativeWorker } = require('worker_threads');
const scanWorkers = new Set();
const subsetScans = new Set();
let stopping = false;
class Worker extends NativeWorker {
  constructor(...args) {
    super(...args);
    scanWorkers.add(this);
    this.once('exit', () => scanWorkers.delete(this));
  }
}
async function shutdownProducers() {
  stopping = true;
  clearTimeout(populateRetryTimer);
  populateRetryTimer = null;
  clearTimeout(_activityTimer);
  clearTimeout(_notifyTimer);
  clearTimeout(_populateNotifyTimer);
  _populateNotifyTimer = null;
  _populateNotifyCauses.clear();
  _activityTimer = null;
  _notifyTimer = null;
  _notifyCooldown = false;
  _notifyCauses.clear();
  await Promise.all([...scanWorkers].map(worker => worker.terminate()));
  await Promise.allSettled([...subsetScans, populatePromise, entrypointBackfill, customTitleBackfill].filter(Boolean));
}

const { getFolderIndexMtimeMs } = require('./folder-index-state');
const { getHarness, DEFAULT_HARNESS, harnessForFolder, prefixedHarnesses, harnessFolderIndexMtimeMs } = require('./src/main/harnesses');
const { setRemappedProjectReader } = require('./encode-project-path');
const { deriveProjectPath, storedProjectPathMatchesFolder, resolveWorktreePath } = require('./derive-project-path');
const { readSessionFile, readSessionDisplayHeader, readSessionEntrypoint, isSdkEntrypoint, enumerateSessionFiles, resolveJsonlPath, mergeBridgeGroups, isCanonicalWorkflowPath } = require('./read-session-file');
const { classifyTranscriptPath, isWorkflowRunId } = require('./subagent-attribution');
const { readMessageCount, lastConversationAt } = require('./src/main/session-index/message-count');
const { encodeProjectPath, decodeProjectFolderBestEffort } = require('./encode-project-path');
const { parseFolderKey, joinFolderKey } = require('./src/main/remote/remote-hosts');
const { isPanelShellSession } = require('./src/main/terminals/panel-terminal-target');
const { SETTING_DEFAULTS } = require('./public/setting-defaults');
const { scanContinuationIndex, resolveContinuations, validId, continuationStamp, matchesContinuationStamp, continuationMtime, continuationRollup } = require('./session-continuations');
const { mergeLocalBackgroundSessions, conversationGroups, conversationMemberIds: resolveConversationMemberIds, scopedConversationRows } = require('./sidebar-bg-sessions');
const { projectionScope } = require('./public/session-projection-diagnostics');
const { conversationMeta } = require('./conversation-meta');
const { cleanDisplayName } = require('./public/utils');
const { searchBody, collectEntryRefs, newestFirst } = require('./src/main/session-index/session-refs');
const { isHostedJob } = require('./src/main/bg-agents/bg-agents-roster');
const { state: TRACE, trace } = require('./src/main/shared/activity-trace');
const { fullIndexConfig, SESSION_CONTENT_INDEX_VERSION, matchesFullRead, observation, nameDerivationWitness, sourceRelativePath, startupSourcePath, startupInventoryMatches, deferStartupSources, readFailures } = require('./src/main/session-index/full-read-state');

/**
 * Session cache module.
 * Call init(ctx) once with the shared context object.
 */
let PROJECTS_DIR, activeSessions, getMainWindow, log, writer;
let isProjectWriteBlocked;
let deleteCachedFolder, getCachedByFolder, upsertCachedSessions, deleteCachedSession, touchCachedModified, setCachedFileSize, replaceSessionMetrics;
let deleteSearchFolder, deleteSearchSession, upsertSearchEntries;
let setFolderMeta, getFolderMeta, getAllFolderMeta, getAllMeta, getAllCached, getSetting, setSetting, getMeta, setName;
let isInitialScanComplete, setInitialScanComplete;
let cacheBackend;
let getCachedMissingEntrypoint, setCachedEntrypoints, getCachedSession, setCachedContinuationIndex;
let entrypointBackfill = null;
let getLocalDescriptors = () => [];
let getLocalJobs = () => new Map();
let getSearchRevealedIds = () => [];
let setCachedCustomTitles, getCachedMissingCustomTitle;
let customTitleBackfill = null;
const continuationFiles = new Map();
const deferredContinuationFiles = new Map();
const deferredContinuationVersions = new Map();
let nextDeferralVersion = 0;
const CONTINUATION_BYTE_BUDGET = 1024 * 1024;

function continuationRefreshScope(folder, opts = {}) {
  if (!(opts.files instanceof Set) || !opts.files.size) return opts;
  return { ...opts, files: new Set([...opts.files, ...(deferredContinuationFiles.get(folder) || [])]) };
}

function applyContinuationRefresh(folder, collector, committed = false) {
  const outstanding = new Set(deferredContinuationFiles.get(folder) || []);
  for (const file of collector.deferred) {
    outstanding.add(file);
    deferredContinuationVersions.set(folder + '\0' + file, ++nextDeferralVersion);
  }
  if (committed) for (const file of collector.accounted) {
    const key = folder + '\0' + file;
    if (collector.versions && collector.versions.get(file) !== deferredContinuationVersions.get(key)) continue;
    outstanding.delete(file);
    deferredContinuationVersions.delete(key);
  }
  if (outstanding.size) deferredContinuationFiles.set(folder, outstanding);
  else deferredContinuationFiles.delete(folder);
}

function linkedContinuation(row) {
  if (row.parentSessionId || parseFolderKey(row.folder).alias !== null) return false;
  try {
    const index = JSON.parse(row.continuationIndex);
    return index?.format === 3 && index.version === 3 && Array.isArray(index.ids) && index.ids.length > 0;
  } catch { return false; }
}

function changedContinuation(row, file, stat) {
  const snapshot = continuationFiles.get(file);
  if (snapshot?.serialized === row.continuationIndex) return !sameContinuationStamp(snapshot, stat);
  let stamp;
  try { stamp = JSON.parse(row.continuationIndex)?.stamp; } catch {}
  return stamp ? !matchesContinuationStamp(stamp, stat)
    : row.fileMtime !== continuationMtime(stat);
}

async function scanContinuationFile(file, id, previous, chunkBytes = CONTINUATION_BYTE_BUDGET) {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError('chunkBytes must be a positive integer');
  chunkBytes = Math.min(chunkBytes, CONTINUATION_BYTE_BUDGET);
  let serialized = previous, index, stat, grew;
  let bytes = 0;
  do {
    serialized = scanCachedContinuation(file, id, serialized, chunkBytes);
    if (serialized === null) return null;
    index = JSON.parse(serialized);
    stat = continuationFiles.get(file);
    await new Promise(resolve => setImmediate(resolve));
    const after = fs.statSync(file, { bigint: true });
    grew = sameContinuationFile(stat, after) && after.size > stat.size;
    if (!sameContinuationStamp(stat, after) && !grew) {
      continuationFiles.delete(file);
      return null;
    }
    if (index.bytes <= bytes && (grew || (!index.complete && index.bytes < index.size))) {
      continuationFiles.delete(file);
      return null;
    }
    bytes = index.bytes;
  } while (grew || (!index.complete && index.bytes < index.size));
  return { serialized, stat };
}

async function prepareContinuationRefresh(folder, opts = {}) {
  opts = continuationRefreshScope(folder, opts);
  const prepared = new Map(), folderPath = resolveFolderDir(folder);
  if (!folderPath || parseFolderKey(folder).alias !== null) return prepared;
  for (const row of getCachedByFolder(folder)) {
    if (!linkedContinuation(row)) continue;
    const file = resolveJsonlPath(folderPath, { ...row, folder: '.' });
    if (opts.files?.size && !opts.files.has(path.relative(folderPath, file))) continue;
    try {
      const stat = fs.statSync(file, { bigint: true });
      if (!changedContinuation(row, file, stat)) continue;
      const previous = row.continuationIndex;
      const result = await scanContinuationFile(file, row.sessionId, previous);
      prepared.set(row.sessionId, result && { ...result, previous });
    } catch (error) {
      log?.warn?.(`[session-cache] ${row.sessionId} continuation read failed: ${error.message}`, error);
      prepared.set(row.sessionId, null);
    }
  }
  return prepared;
}

function sameContinuationFile(a, b) {
  return a?.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

function sameContinuationStamp(a, b) {
  return sameContinuationFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs;
}

function continuationHead(file, size, maxBytes = 64) {
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(Math.min(64, Number(size), maxBytes));
  try { return buffer.toString('hex', 0, fs.readSync(fd, buffer, 0, buffer.length, 0)); }
  finally { fs.closeSync(fd); }
}

function rememberContinuation(file, stat, head, serialized) {
  continuationFiles.delete(file);
  continuationFiles.set(file, { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs,
    size: stat.size, mtimeNs: stat.mtimeNs, head, serialized });
  while (continuationFiles.size > 128) continuationFiles.delete(continuationFiles.keys().next().value);
}

function resumesPersistedContinuation(previous, stat, head) {
  let index;
  try { index = JSON.parse(previous); } catch { return false; }
  const stamp = index?.stamp;
  if (matchesContinuationStamp(stamp, stat)) return true;
  if (!stamp || typeof index.head !== 'string' || !head.startsWith(index.head)) return false;
  try {
    return stamp.dev === stat.dev.toString() && stamp.ino === stat.ino.toString()
      && stamp.birthtimeNs === stat.birthtimeNs.toString() && BigInt(stamp.size) < stat.size;
  } catch { return false; }
}

// see .ai/contexts/session-cache.md ("Continuation index")
function scanCachedContinuation(file, id, previous, maxBytes, stat = fs.statSync(file, { bigint: true })) {
  const cached = continuationFiles.get(file);
  const head = continuationHead(file, stat.size, Math.max(0, maxBytes - 1));
  const reuse = cached?.serialized === previous && sameContinuationFile(cached, stat)
    ? sameContinuationStamp(cached, stat) || (stat.size > cached.size && head.startsWith(cached.head))
    : resumesPersistedContinuation(previous, stat, head);
  let serialized = scanContinuationIndex(file, id, reuse ? previous : undefined, maxBytes - head.length / 2);
  const after = fs.statSync(file, { bigint: true });
  if (!sameContinuationStamp(stat, after)) { continuationFiles.delete(file); return null; }
  serialized = JSON.stringify({ ...JSON.parse(serialized), stamp: continuationStamp(stat), head,
    mtime: continuationMtime(stat) });
  rememberContinuation(file, stat, head, serialized);
  return serialized;
}

function init(ctx) {
  continuationFiles.clear();
  deferredContinuationFiles.clear();
  deferredContinuationVersions.clear();
  stopping = false;
  clearTimeout(populateRetryTimer);
  populateRetryTimer = null;
  populateRetry = null;
  forcePopulateFollowup = false;
  populateNow = ctx.now || Date.now;
  PROJECTS_DIR = ctx.PROJECTS_DIR;
  cacheBackend = ctx.db;
  isProjectWriteBlocked = ctx.isProjectWriteBlocked;
  activeSessions = ctx.activeSessions;
  getLocalDescriptors = ctx.getLocalDescriptors || (() => []);
  getLocalJobs = ctx.getLocalJobs || (() => new Map());
  getSearchRevealedIds = ctx.getSearchRevealedIds || (() => []);
  setCachedCustomTitles = ctx.db.setCachedCustomTitles;
  getCachedMissingCustomTitle = ctx.db.getCachedMissingCustomTitle;
  customTitleBackfill = null;
  getMainWindow = ctx.getMainWindow;
  log = ctx.log;
  // DB functions
  deleteCachedFolder = ctx.db.deleteCachedFolder;
  getCachedByFolder = ctx.db.getCachedByFolder;
  upsertCachedSessions = ctx.db.upsertCachedSessions;
  touchCachedModified = ctx.db.touchCachedModified;
  setCachedFileSize = ctx.db.setCachedFileSize;
  deleteCachedSession = ctx.db.deleteCachedSession;
  replaceSessionMetrics = ctx.db.replaceSessionMetrics;
  deleteSearchFolder = ctx.db.deleteSearchFolder;
  deleteSearchSession = ctx.db.deleteSearchSession;
  upsertSearchEntries = ctx.db.upsertSearchEntries;
  setFolderMeta = ctx.db.setFolderMeta;
  getFolderMeta = ctx.db.getFolderMeta;
  getAllFolderMeta = ctx.db.getAllFolderMeta;
  getAllMeta = ctx.db.getAllMeta;
  getAllCached = ctx.db.getAllCached;
  getSetting = ctx.db.getSetting;
  setSetting = ctx.db.setSetting;
  setRemappedProjectReader((folder) => remappedProjectsSetting()[folder]);
  getMeta = ctx.db.getMeta;
  setName = ctx.db.setName;
  isInitialScanComplete = ctx.db.isInitialScanComplete;
  setInitialScanComplete = ctx.db.setInitialScanComplete;
  getCachedMissingEntrypoint = ctx.db.getCachedMissingEntrypoint;
  getCachedSession = ctx.db.getCachedSession;
  setCachedContinuationIndex = ctx.db.setCachedContinuationIndex;
  setCachedEntrypoints = ctx.db.setCachedEntrypoints;
  entrypointBackfill = null;
  lastReconcileAt = 0;
  writer = ctx.writer || {
    writeScannedFolder, writeScannedFolderPartial,
    setCachedEntrypoints, setCachedCustomTitles, setCachedContinuationIndex,
    setInitialScanComplete, setSetting,
  };
}

function hasCollisionName(id) {
  return getLocalDescriptors().some(d => d.sessionId?.toLowerCase() === id.toLowerCase() && d.nameSource === 'collision')
    || [...getLocalJobs().values()].some(job => job.sessionId?.toLowerCase() === id.toLowerCase() && job.nameSource === 'collision');
}

function setTranscriptName(id, name) {
  if (!hasCollisionName(id)) setName(id, name, 'transcript');
}

// alias -> that host's mirrored projects root; empty unless one is declared.
let remoteRoots = new Map();
function setRemoteRoots(roots) {
  remoteRoots = roots instanceof Map ? new Map(roots) : new Map();
}
function getRemoteRoots() {
  return new Map(remoteRoots);
}

/** Absolute directory for a folder key, local or `<alias>::<folder>`.
 *  Returns null when the key names a host that is not declared. */
function resolveFolderDir(folderKey) {
  const { alias, folder } = parseFolderKey(folderKey);
  if (alias === null) return path.join(PROJECTS_DIR, folder);
  const root = remoteRoots.get(alias);
  return root ? path.join(root, folder) : null;
}

// readSessionFile is imported from read-session-file.js (shared with worker)

const warnedRejectedFolders = new Set();

function warnRejectedCwd(folder, cwd) {
  if (warnedRejectedFolders.has(folder)) return;
  warnedRejectedFolders.add(folder);
  if (log && log.warn) log.warn(`[session-cache] no transcript of folder ${folder} has a cwd that encodes to it; first rejected cwd: ${JSON.stringify(cwd)}`);
}

// see .ai/contexts/session-cache.md ("A running session keeps its row")
const keptLiveRows = new Map();

function resetProjectsWorkerRetainedRows() { keptLiveRows.clear(); }
function getProjectsWorkerRetainedRows() { return [...keptLiveRows]; }

// see .ai/contexts/session-cache.md ("Projects query worker")
function applyProjectsWorkerEffects(result) {
  const writers = { upsertCachedSessions, deleteCachedSession, deleteCachedFolder,
    touchCachedModified, setCachedFileSize, setFolderMeta, setName, replaceSessionMetrics,
    deleteSearchFolder, deleteSearchSession, upsertSearchEntries };
  for (const { name, args } of result.effects) writers[name](...args);
  for (const [id, folder] of result.keptLiveRows) keptLiveRows.set(id, folder);
}

function isRunningSession(sessionId) {
  const s = activeSessions && activeSessions.get(sessionId);
  return !!s && !s.exited && !s.isPlainTerminal;
}

function keepIfRunning(sessionId, folder) {
  if (!isRunningSession(sessionId)) return false;
  keptLiveRows.set(sessionId, folder);
  return true;
}

function dropFolderRows(folder, { search = false, preserveFullIndex = false } = {}) {
  const rows = getCachedByFolder(folder);
  const dropped = rows.filter(r => !keepIfRunning(r.sessionId, folder));
  if (dropped.length === rows.length) {
    const hadProject = !!getFolderMeta?.(folder)?.projectPath;
    deleteCachedFolder(folder, { preserveFullIndex });
    if (search) deleteSearchFolder(folder);
    return dropped.length > 0 || hadProject;
  }
  for (const { sessionId } of dropped) {
    deleteCachedSession(sessionId);
    if (search) deleteSearchSession(sessionId);
  }
  return dropped.length > 0;
}

function getRetainedFolder(sessionId) { return keptLiveRows.get(sessionId); }

function releaseLiveSession(sessionId, opts = {}) {
  const folder = keptLiveRows.get(sessionId) ?? opts.retainedFolder;
  if (folder === undefined || isRunningSession(sessionId)) return false;
  if (opts.retainedFolder !== undefined && opts.retainedFolder !== folder) return false;
  keptLiveRows.delete(sessionId);
  refreshFolder(folder, opts);
  return true;
}

function deriveFolderProjectPath(folderPath, folderKey, onIncomplete) {
  const { alias, folder } = parseFolderKey(folderKey);
  return deriveProjectPath(folderPath, folder, {
    remote: alias !== null,
    onRejected: (cwd) => warnRejectedCwd(folder, cwd),
    onIncomplete,
  });
}

function remappedProjectsSetting() {
  const stored = getSetting ? getSetting('projectRemaps') : null;
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

/** Read one folder from filesystem by scanning .jsonl files directly */
function readFolderFromFilesystem(folder) {
  const folderPath = resolveFolderDir(folder);
  if (!folderPath) return { projectPath: null, sessions: [] };
  const projectPath = deriveFolderProjectPath(folderPath, folder);
  if (!projectPath) return { projectPath: null, sessions: [] };
  const sessions = [];

  for (const { filePath, parentSessionId, workflowRunId } of enumerateSessionFiles(folderPath)) {
    const s = readSessionFile(filePath, folder, projectPath, { parentSessionId, workflowRunId });
    if (s) sessions.push(s);
  }

  // Merge compaction mirrors sharing a bridgeSessionId -- see mergeBridgeGroups.
  // existingRows=[] (fresh scan): every group member is re-derived from scratch.
  const reread = (sessionId, cutoff, excludedMessageUuids, excludedMessageSignatures) => readSessionFile(
    path.join(folderPath, sessionId + '.jsonl'), folder, projectPath, { dedupeSinceTimestamp: cutoff, excludedMessageUuids, excludedMessageSignatures }
  );
  const { toUpsert } = mergeBridgeGroups([], sessions, reread);
  return { projectPath, sessions: toUpsert };
}

// see .ai/contexts/session-cache.md ("Watcher notification rules")
const PROJECT_ROW_FIELDS = ['sessionId', 'folder', 'projectPath', 'summary', 'firstPrompt',
  'created', 'slug', 'scheduleSlug', 'aiTitle', 'customTitle',
  'parentSessionId', 'agentId', 'subagentType', 'description', 'workflowRunId', 'bridgeSessionId',
  'mergedIntoSessionId', 'entrypoint'];
const PROJECT_META_FIELDS = ['name', 'starred', 'archived', 'nameSource', 'nameRevision'];
const PROJECT_ACTIVITY_FIELDS = ['modified', 'fileMtime', 'messageCount'];

function sidebarContinuation(row) {
  if (row.parentSessionId || parseFolderKey(row.folder).alias !== null) return null;
  let index;
  try { index = JSON.parse(row.continuationIndex); } catch {}
  if (!index) return null;
  if (index.format !== 3 || !index.complete || index.unresolved || !Array.isArray(index.ids)
    || (row.fileMtime && index.mtime !== row.fileMtime)) return false;
  return index.ids.length ? index.ids.map(id => String(id).toLowerCase()).sort() : null;
}

function sidebarRowState(row) {
  if (!row) return null;
  const meta = getMeta(row.sessionId, true);
  return JSON.stringify([
    ...PROJECT_ROW_FIELDS.map(field => field === 'entrypoint' ? isSdkEntrypoint(row[field]) : row[field] || null),
    ...PROJECT_META_FIELDS.map(field => meta?.[field] || null), sidebarContinuation(row),
  ]);
}

// see .ai/contexts/session-cache.md ("Harness folders")
function refreshHarnessFolder(harness, folder, opts = {}) {
  const dir = harness.folderPath(folder);
  if (!dir || !fs.existsSync(dir)) return dropFolderRows(folder, { search: true });
  const cached = new Map(getCachedByFolder(folder).map(row => [row.sessionId, row]));
  const failures = readFailures(getFolderMeta?.(folder), harness.id);
  let titleSnapshot;
  const unchangedFailure = (file, failure) => {
    if (opts.files instanceof Set && opts.files.has(path.basename(file))) return false;
    if (titleSnapshot === undefined) titleSnapshot = harness.readTitleSnapshot ? harness.readTitleSnapshot() : null;
    return matchesFullRead(file, failure.stamp, harness.id, path.basename(file), titleSnapshot);
  };
  const titles = harness.readSessionTitles ? harness.readSessionTitles() : null;
  const files = harness.listTranscripts(dir);
  const current = new Set();
  const sessionsToUpsert = [];
  const searchEntriesToUpsert = [];
  for (const file of files) {
    const sessionId = harness.sessionIdFromPath(file);
    if (!sessionId) continue;
    current.add(sessionId);
    const failure = failures.get(path.basename(file));
    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    const row = cached.get(sessionId);
    const title = titles instanceof Map ? titles.get(sessionId) || null : row?.aiTitle || null;
    if (failure ? unchangedFailure(file, failure)
      : row && row.fileMtime === stat.mtime.toISOString() && (row.fileSize ?? null) === stat.size && (row.aiTitle || null) === title) continue;
    const session = harness.readSessionFile(file, folder, null);
    if (!session) continue;
    failures.delete(path.basename(file));
    sessionsToUpsert.push(session);
    const name = getMeta(session.sessionId)?.name || session.customTitle || session.aiTitle || '';
    searchEntriesToUpsert.push({ id: session.sessionId, type: 'session', folder,
      title: (name ? name + ' ' : '') + session.summary, body: searchBody(session.textContent, session.refs) });
  }
  let changed = false;
  if (sessionsToUpsert.length) {
    upsertCachedSessions(sessionsToUpsert);
    for (const session of sessionsToUpsert) if (session.dailyMetrics) replaceSessionMetrics(session.sessionId, session.dailyMetrics);
    for (const entry of searchEntriesToUpsert) deleteSearchSession(entry.id);
    upsertSearchEntries(searchEntriesToUpsert);
    changed = true;
  }
  for (const sessionId of cached.keys()) {
    if (current.has(sessionId) || keepIfRunning(sessionId, folder)) continue;
    deleteCachedSession(sessionId);
    deleteSearchSession(sessionId);
    changed = true;
  }
  setFolderMeta(folder, null, harnessFolderIndexMtimeMs(harness, dir, files), [...failures]);
  return changed;
}

// see .ai/contexts/cli-harnesses.md ("Picker, toggles and settings")
function disabledHarnessIds() {
  const disabled = getSetting ? getSetting('global')?.disabledHarnesses : null;
  return Array.isArray(disabled) ? disabled : [];
}

function harnessReconciliationFolders(metaMap) {
  const out = [];
  for (const harness of prefixedHarnesses(disabledHarnessIds())) {
    const listed = new Set(harness.listFolders());
    for (const folder of metaMap.keys()) {
      if (folder.startsWith(harness.folderPrefix) && !listed.has(folder)) out.push({ folder, refresh: true });
    }
    for (const folder of listed) {
      const meta = metaMap.get(folder);
      const dir = harness.folderPath(folder);
      const refresh = !meta || !dir || harnessFolderIndexMtimeMs(harness, dir, harness.listTranscripts(dir)) > (meta.indexMtimeMs || 0);
      out.push({ folder, refresh });
    }
  }
  return out;
}

function refreshFolder(folder, opts = {}) {
  if (pendingRepairFolders().includes(folder)) cacheBackend.invalidateFullIndex?.(folder);
  const harness = harnessForFolder(folder);
  if (harness.folderPrefix) return refreshHarnessFolder(harness, folder, opts);
  opts = continuationRefreshScope(folder, opts);
  const collector = opts.continuationCollector || { deferred: new Set(), accounted: new Set() };
  const clearDeferred = () => {
    for (const file of deferredContinuationFiles.get(folder) || []) collector.accounted.add(file);
    if (!opts.managedContinuations) applyContinuationRefresh(folder, collector, true);
  };
  // null when the key names a host no longer declared — treated as vanished.
  const folderPath = resolveFolderDir(folder);
  if (!folderPath || !fs.existsSync(folderPath)) {
    clearDeferred();
    return dropFolderRows(folder, { search: true });
  }

  // Reuse the previously-derived projectPath when its directory still exists.
  // deriveProjectPath reads session JSONL heads, and refreshFolder runs on
  // every watcher flush -- deriving each time is wasted I/O on hot folders.
  // A vanished directory falls through to a fresh derive so the missing-
  // project remap detection keeps working.
  const knownMeta = getFolderMeta ? getFolderMeta(folder) : null;
  const failures = readFailures(knownMeta);
  let projectPath = knownMeta && knownMeta.projectPath && fs.existsSync(knownMeta.projectPath)
    && (parseFolderKey(folder).alias !== null || (storedProjectPathMatchesFolder(knownMeta.projectPath, folder)
      && resolveWorktreePath(knownMeta.projectPath) === knownMeta.projectPath))
    ? knownMeta.projectPath
    : null;
  let incomplete = false;
  if (!projectPath) projectPath = deriveFolderProjectPath(folderPath, folder, () => { incomplete = true; });
  if (!projectPath) {
    clearDeferred();
    const dropped = parseFolderKey(folder).alias === null && dropFolderRows(folder, { search: true });
    setFolderMeta(folder, null, incomplete ? 0 : getFolderIndexMtimeMs(folderPath));
    return !!dropped || !!knownMeta?.projectPath;
  }

  // Get what's currently cached for this folder.
  // cachedMap: DB sessionId -> { modified, filePath } so we can do mtime comparison
  // even for subagents whose DB sessionId differs from the on-disk filename.
  // filePathToDbId: inverted index so the per-file lookup is O(1) -- without it,
  // refreshing a folder with N cached sessions costs O(N^2) per flush (the watcher
  // fires frequently while live Claude sessions append JSONL, freezing the main
  // process for folders with thousands of subagents).
  const cachedSessions = getCachedByFolder(folder);
  // `folder` may carry an `<alias>::` prefix, which is not a path component.
  const jsonlPathFor = (row) => resolveJsonlPath(folderPath, { ...row, folder: '.' });
  const cachedMap = new Map();
  const filePathToDbId = new Map();
  for (const row of cachedSessions) {
    const filePath = jsonlPathFor(row);
    // Keep the full row so refresh can merge display-only header updates with
    // unchanged fields (created, textContent) without re-reading
    // the file body.
    cachedMap.set(row.sessionId, { ...row, filePath });
    filePathToDbId.set(filePath, row.sessionId);
  }

  // Targeted refresh: walk only the files the watcher said changed, not the
  // entire folder. Skips enumerateSessionFiles (which does many readdirSyncs on
  // every subagent subdir) and only stats the dirty files. Falls back to full
  // walk when opts.files is omitted (bootstrap / folder-level events / cold
  // delete-detection).
  const regrouping = knownMeta?.projectPath && knownMeta.projectPath !== projectPath;
  const targeted = !regrouping && opts.files instanceof Set && opts.files.size > 0;
  let filesToScan;
  if (targeted) {
    filesToScan = [];
    for (const rel of opts.files) {
      const classified = classifyTranscriptPath(rel);
      if (!classified || !isCanonicalWorkflowPath(folderPath, classified)) continue;
      const filePath = path.join(folderPath, ...rel.split(/[\\/]/));
      filesToScan.push({ filePath, ...classified });
    }
  } else {
    filesToScan = enumerateSessionFiles(folderPath);
  }

  for (const file of deferredContinuationFiles.get(folder) || []) {
    if (!fs.existsSync(path.join(folderPath, file))) collector.accounted.add(file);
  }
  let continuationBytesLeft = CONTINUATION_BYTE_BUDGET;
  const currentIds = new Set();
  let sidebarChanged = (knownMeta?.projectPath ?? null) !== projectPath;
  let activityChanged = false;

  // Collect all changes first, then batch DB writes to minimize lock duration
  const sessionsToUpsert = [];
  const searchEntriesToUpsert = [];
  const namesToSet = [];
  const sessionsToDelete = [];
  const sessionsToTouch = [];
  const sizesToAdopt = [];
  const metricsToReplace = [];
  const linkedVersions = new Map();
  const countRecountMtimes = new Map();
  // Full reads only (the "NEW file" branch below) -- kept separate from
  // sessionsToUpsert so mergeBridgeGroups never sees a header-only-refreshed
  // row and mistakes it for a safe-to-reread fresh read (it isn't: the whole
  // point of header-only refresh is to avoid a full re-read of a live file).
  const newFileReads = [];
  const refMerges = [];

  // Refresh strategy:
  //   - NEW file (no cache row): full readSessionFile -- small at first turn,
  //     seeds session_cache + FTS body in one shot.
  //   - EXISTING file (already cached): header-only read (~256 KB / 500 lines).
  //     Updates display fields (summary, slug, titles, mtime) without reading
  //     the full body. Avoids re-reading 200+ MB live host-session JSONLs on
  //     every watcher flush. Side-effect: FTS body for live sessions goes
  //     stale until the next cold-start (acceptable trade-off).
  //   - Header read failing (truncated chunk, partial JSON): fall back to a
  //     mtime-only DB touch so the sidebar still reflects activity.

  for (const { filePath, parentSessionId, workflowRunId } of filesToScan) {
    let stat, fileMtime;
    try {
      stat = fs.statSync(filePath, { bigint: true });
      fileMtime = continuationMtime(stat);
    } catch {
      collector.accounted.add(path.relative(folderPath, filePath));
      continue;
    }

    const cachedDbId = filePathToDbId.get(filePath) || null;
    const cachedEntry = cachedDbId ? cachedMap.get(cachedDbId) : null;
    const fileSize = Number(stat.size);
    const changedSize = cachedEntry && cachedEntry.fileSize != null && cachedEntry.fileSize !== fileSize;
    if (cachedEntry && cachedEntry.fileSize == null) sizesToAdopt.push({ sessionId: cachedDbId, fileSize });

    if (cachedDbId !== null) currentIds.add(cachedDbId);
    const relativeFile = path.relative(folderPath, filePath);
    const relativeSource = relativeFile.split(path.sep).join('/');
    const failure = failures.get(relativeSource);
    const retryFailure = !!failure && (targeted || !matchesFullRead(filePath, failure.stamp, 'claude', relativeSource));
    if (failure && !retryFailure && !cachedEntry) { collector.accounted.add(relativeFile); continue; }
    const linked = cachedEntry && !parentSessionId && linkedContinuation(cachedEntry);
    const changedLinked = linked && changedContinuation(cachedEntry, filePath, stat);
    const plan = opts.preparedContinuations?.get(cachedDbId);
    const validPlan = changedLinked && plan && plan.previous === cachedEntry.continuationIndex && sameContinuationStamp(plan.stat, stat);
    const defer = () => {
      collector.deferred.add(relativeFile);
      if (opts.continuationRetry) log?.info?.(`[session-cache] ${cachedDbId} continuation-refresh-raced`);
    };

    // Invalidation compares against the dedicated fileMtime column, not
    // `modified`. Upstream split the two (v7 migration): `modified` now holds
    // the last *message* timestamp for display, so it no longer tracks the
    // file's mtime and can't serve as the change-detection key. Comparing
    // `modified` here would miss on nearly every row and re-read every dirty
    // file on every watcher flush.
    const snapshot = continuationFiles.get(filePath);
    let persistedStamp;
    if (!snapshot) {
      try { persistedStamp = JSON.parse(cachedEntry?.continuationIndex)?.stamp; } catch {}
    }
    const changedIndex = snapshot ? !sameContinuationStamp(snapshot, stat)
      : persistedStamp && !matchesContinuationStamp(persistedStamp, stat);
    if (!retryFailure && !changedLinked && !changedSize && cachedEntry && cachedEntry.fileMtime === fileMtime && cachedEntry.projectPath === projectPath
      && (!cachedEntry.continuationIndex || !changedIndex || parentSessionId || cachedEntry.parentSessionId)) {
      collector.accounted.add(relativeFile);
      continue; // unchanged, skip
    }

    const fullReadPinned = (!failure || retryFailure) && changedSize && !linked && cachedEntry.fileMtime === fileMtime && fileSize <= continuationBytesLeft;
    let pinnedRead = null;
    if (fullReadPinned) {
      continuationBytesLeft = 0;
      pinnedRead = readSessionFile(filePath, folder, projectPath, { parentSessionId, workflowRunId });
    }
    if (!retryFailure && cachedEntry && !pinnedRead) {
      let continuationIndex = cachedEntry.continuationIndex;
      if (validPlan) continuationIndex = plan.serialized;
      else if (opts.preparedContinuations?.has(cachedDbId) && changedLinked) { defer(); continue; }
      else if (parentSessionId || cachedEntry.parentSessionId) continuationIndex = null;
      else if (continuationBytesLeft) {
        continuationIndex = scanCachedContinuation(filePath, cachedEntry.sessionId, continuationIndex, continuationBytesLeft, stat);
        continuationBytesLeft = 0;
      } else if (changedIndex) continuationIndex = null;
      if (changedLinked) {
        let index;
        try { index = JSON.parse(continuationIndex); } catch {}
        if (!index || index.bytes !== Number(stat.size) || !matchesContinuationStamp(index.stamp, stat)) { defer(); continue; }
      }
      if (!changedSize && cachedEntry.fileMtime === fileMtime && cachedEntry.projectPath === projectPath
        && continuationIndex === cachedEntry.continuationIndex) { collector.accounted.add(relativeFile); continue; }
      // EXISTING -- header-only refresh.
      const h = readSessionDisplayHeader(filePath, { parentSessionId, workflowRunId });
      const appendedRefs = new Set();
      let count = readMessageCount(filePath, cachedEntry.messageCountIndex, stat,
        !!(cachedEntry.mergedIntoSessionId || (cachedEntry.bridgeSessionId && !cachedEntry.messageCountIndex)), parseFolderKey(folder).alias !== null,
        entry => collectEntryRefs(entry, appendedRefs, cachedDbId));
      collector.accounted.add(relativeFile);
      if (linked) linkedVersions.set(cachedDbId, { stat, filePath, relativeFile });
      if (count?.needsFullRead) {
        const s = fullReadPinned || failure ? null : readSessionFile(filePath, folder, projectPath, { parentSessionId, workflowRunId });
        if (s) {
          newFileReads.push(s);
          countRecountMtimes.set(s.sessionId, fileMtime);
          continue;
        }
        count = null;
      }
      if (h) {
        const merged = {
          ...cachedEntry,
          ...count,
          fullReadStamp: null,
          continuationIndex,
          folder, projectPath,
          summary: h.summary || cachedEntry.summary,
          firstPrompt: h.firstPrompt || cachedEntry.firstPrompt,
          // The header read only sees the first 256 KB of the transcript, so it
          // cannot know the last message timestamp that upstream's `modified`
          // now means. Keep bumping `modified` to the file mtime here so live
          // sessions still sort to the top of the sidebar; the cold-start full
          // read (readSessionFile) corrects it to the real last-message time.
          // Same class of trade-off as the stale-FTS-body note above.
          modified: fileMtime,
          fileMtime,
          fileSize,
          slug: h.slug || cachedEntry.slug,
          scheduleSlug: h.scheduleSlugComplete ? h.scheduleSlug : h.scheduleSlug || cachedEntry.scheduleSlug,
          aiTitle: h.aiTitle || cachedEntry.aiTitle,
          customTitle: h.tailTitle || cachedEntry.customTitle || h.headTitle,
          parentSessionId: h.parentSessionId || cachedEntry.parentSessionId,
          workflowRunId: h.workflowRunId || cachedEntry.workflowRunId,
          agentId: h.agentId || cachedEntry.agentId,
          subagentType: h.subagentType || cachedEntry.subagentType,
          description: h.description || cachedEntry.description,
        };
        // see .ai/contexts/session-cache.md ("SDK-launched sessions")
        if (isSdkEntrypoint(cachedEntry.entrypoint)) {
          merged.entrypoint = readSessionEntrypoint(filePath) ?? cachedEntry.entrypoint;
        }
        sessionsToUpsert.push(merged);
        if (merged.customTitle && merged.customTitle !== cachedEntry.customTitle) {
          namesToSet.push({ id: merged.sessionId, name: merged.customTitle });
        }
      } else {
        // Header read couldn't extract signal -- just bump mtime so sort order
        // stays current. fileMtime has to move too, otherwise this file stays
        // permanently "dirty" and gets re-read on every watcher flush.
        if (count || changedSize || continuationIndex !== cachedEntry.continuationIndex) {
          sessionsToUpsert.push({ ...cachedEntry, ...count, fullReadStamp: null, continuationIndex, modified: fileMtime, fileMtime, fileSize });
        } else sessionsToTouch.push({ sessionId: cachedDbId, fileMtime });
      }
      // see docs/decisions/0006-search-refs.md
      if (appendedRefs.size) refMerges.push({ id: cachedDbId, type: 'session', folder, refsMerge: true, refs: newestFirst(appendedRefs) });
      continue;
    }

    // NEW file -- full readSessionFile so the FTS index gets seeded. Search
    // entry / metrics / name are built AFTER merge resolution below, from
    // whatever object actually survives (a compaction mirror's raw read here
    // may still be replaced by a cutoff-filtered re-derivation, or dropped).
    const s = fullReadPinned ? pinnedRead : readSessionFile(filePath, folder, projectPath, { parentSessionId, workflowRunId });
    if (s) {
      failures.delete(relativeSource);
      if (!parentSessionId && s.continuationIndex) {
        const head = continuationHead(filePath, stat.size);
        const after = fs.statSync(filePath, { bigint: true });
        if (sameContinuationStamp(stat, after)) rememberContinuation(filePath, stat, head, s.continuationIndex);
        else s.continuationIndex = null;
      }
      currentIds.add(s.sessionId);
      newFileReads.push(s);
    }
    collector.accounted.add(relativeFile);
  }

  // Remove sessions whose .jsonl files were deleted. Skip in targeted mode --
  // we only stat'd the dirty files, so cachedMap entries not in currentIds
  // weren't checked and may still exist on disk. Targeted-mode deletions are
  // handled by the watcher path-stat: missing files surface via statSync's
  // ENOENT in the loop above and produce no upsert. A full walk picks up any
  // drift on the next folder-level event.
  if (!targeted) {
    for (const sessionId of cachedMap.keys()) {
      if (!currentIds.has(sessionId) && !keepIfRunning(sessionId, folder)) {
        sessionsToDelete.push(sessionId);
      }
    }
  } else {
    // Targeted mode still needs to delete entries for files explicitly deleted
    // in this flush -- detected by statSync failing on a path we tried to scan.
    for (const { filePath } of filesToScan) {
      const dbId = filePathToDbId.get(filePath);
      if (!dbId) continue;
      try { fs.statSync(filePath); } catch {
        if (keepIfRunning(dbId, folder)) continue;
        sessionsToDelete.push(dbId);
      }
    }
  }

  // Merge compaction mirrors sharing a bridgeSessionId -- see mergeBridgeGroups.
  // Only newFileReads (this pass's full reads) are eligible for re-derivation;
  // cachedSessions is the folder's full pre-refresh state, independent of
  // `targeted`, so an already-cached parent is recognised without re-reading it.
  const reread = (sessionId, cutoff, excludedMessageUuids, excludedMessageSignatures) => readSessionFile(
    jsonlPathFor({ folder, sessionId }), folder, projectPath, { dedupeSinceTimestamp: cutoff, excludedMessageUuids, excludedMessageSignatures }
  );
  const deletedBridges = new Set(cachedSessions.filter(row => sessionsToDelete.includes(row.sessionId)).map(row => row.bridgeSessionId).filter(Boolean));
  for (const row of cachedSessions) {
    if (row.parentSessionId || !deletedBridges.has(row.bridgeSessionId) || sessionsToDelete.includes(row.sessionId)) continue;
    if (newFileReads.some(fresh => fresh.sessionId === row.sessionId)) continue;
    const full = reread(row.sessionId, null);
    if (full) newFileReads.push(full);
  }
  const { toUpsert: mergedRows, toDelete: mergeDeletes } = newFileReads.length
    ? mergeBridgeGroups(cachedSessions.filter(row => !sessionsToDelete.includes(row.sessionId)), newFileReads, reread)
    : { toUpsert: [], toDelete: [] };

  // Now that merge resolution is final, build the search entry / metrics /
  // name-set for each surviving row -- a plain fresh read, OR an
  // already-cached member re-derived because its recorded mergedIntoSessionId
  // disagreed with the winner just computed (see mergeBridgeGroups).
  for (const s of mergedRows) {
    if (countRecountMtimes.has(s.sessionId)) {
      s.modified = countRecountMtimes.get(s.sessionId);
      s.fullReadStamp = null;
    }
    sessionsToUpsert.push(s);
    metricsToReplace.push({ sessionId: s.sessionId, dailyMetrics: s.dailyMetrics });
    const name = getMeta(s.sessionId)?.name || s.customTitle || s.aiTitle || '';
    searchEntriesToUpsert.push({
      id: s.sessionId, type: 'session', folder: s.folder,
      title: (name ? name + ' ' : '') + s.summary, body: searchBody(s.textContent, s.refs),
    });
    if (s.customTitle) namesToSet.push({ id: s.sessionId, name: s.customTitle });
  }
  // An already-cached member whose re-derivation found nothing surviving the
  // newly-applicable cutoff must be removed outright -- leaving its old,
  // pre-cutoff row in place would keep the exact double-count this fix exists
  // to close.
  sessionsToDelete.push(...mergeDeletes);

  const racedRows = new Set([...collector.deferred].map(file => filePathToDbId.get(path.join(folderPath, file))).filter(Boolean));
  for (const [id, observed] of linkedVersions) {
    let current;
    try { current = fs.statSync(observed.filePath, { bigint: true }); } catch {}
    if (current && sameContinuationStamp(observed.stat, current)) continue;
    racedRows.add(id);
    collector.accounted.delete(observed.relativeFile);
    collector.deferred.add(observed.relativeFile);
    if (opts.continuationRetry) log?.info?.(`[session-cache] ${id} continuation-refresh-raced`);
  }
  for (let i = sessionsToUpsert.length - 1; i >= 0; i--) if (racedRows.has(sessionsToUpsert[i].sessionId)) sessionsToUpsert.splice(i, 1);
  for (let i = namesToSet.length - 1; i >= 0; i--) if (racedRows.has(namesToSet[i].id)) namesToSet.splice(i, 1);
  for (let i = metricsToReplace.length - 1; i >= 0; i--) if (racedRows.has(metricsToReplace[i].sessionId)) metricsToReplace.splice(i, 1);
  for (let i = searchEntriesToUpsert.length - 1; i >= 0; i--) if (racedRows.has(searchEntriesToUpsert[i].id)) searchEntriesToUpsert.splice(i, 1);
  for (let i = sessionsToDelete.length - 1; i >= 0; i--) if (racedRows.has(sessionsToDelete[i])) sessionsToDelete.splice(i, 1);
  const updatedRows = new Map(sessionsToUpsert.map(row => [row.sessionId, row]));
  const beforeRows = new Map([...updatedRows.keys()].map(id => [id, sidebarRowState(cachedMap.get(id))]));

  // Batch all DB writes to reduce lock contention
  if (sessionsToUpsert.length > 0) {
    stripBridgeEvidence(sessionsToUpsert);
    upsertCachedSessions(sessionsToUpsert);
  }
  for (const { sessionId, fileSize } of sizesToAdopt) {
    if (!racedRows.has(sessionId) && !updatedRows.has(sessionId) && !sessionsToDelete.includes(sessionId)) setCachedFileSize(sessionId, fileSize);
  }
  for (const { sessionId, fileMtime } of sessionsToTouch) {
    if (racedRows.has(sessionId)) continue;
    const before = cachedMap.get(sessionId);
    if (before.modified !== fileMtime || before.fileMtime !== fileMtime) activityChanged = true;
    touchCachedModified(sessionId, fileMtime);
  }
  for (const { sessionId, dailyMetrics } of metricsToReplace) {
    replaceSessionMetrics(sessionId, dailyMetrics);
  }
  for (const entry of searchEntriesToUpsert) {
    deleteSearchSession(entry.id);
  }
  if (searchEntriesToUpsert.length > 0) {
    upsertSearchEntries(searchEntriesToUpsert);
  }
  const rewritten = new Set(searchEntriesToUpsert.map(entry => entry.id));
  const refEntries = refMerges.filter(entry => !racedRows.has(entry.id) && !rewritten.has(entry.id) && !sessionsToDelete.includes(entry.id));
  if (refEntries.length) upsertSearchEntries(refEntries);
  for (const { id, name } of namesToSet) {
    setTranscriptName(id, name);
  }
  for (const sessionId of sessionsToDelete) {
    if (keepIfRunning(sessionId, folder)) continue;
    if (cachedMap.has(sessionId)) sidebarChanged = true;
    deleteCachedSession(sessionId);
    deleteSearchSession(sessionId);
  }

  // Update folder mtime
  const outstanding = new Set([...(deferredContinuationFiles.get(folder) || []), ...collector.deferred]);
  for (const file of collector.accounted) outstanding.delete(file);
  setFolderMeta(folder, projectPath, outstanding.size ? 0 : getFolderIndexMtimeMs(folderPath), [...failures]);
  if (!opts.managedContinuations) applyContinuationRefresh(folder, collector, true);
  if (sidebarChanged || [...updatedRows].some(([id, row]) => beforeRows.get(id) !== sidebarRowState(row))) return true;
  if (activityChanged || [...updatedRows].some(([id, row]) =>
    PROJECT_ACTIVITY_FIELDS.some(field => row[field] !== cachedMap.get(id)?.[field]))) return 'activity';
  return false;
}

// see .ai/contexts/session-cache.md ("Projects query worker")
const RECONCILE_THROTTLE_MS = 5000;
let lastReconcileAt = 0;
function reconciliationFolders(throttle) {
  const now = Date.now();
  if (throttle && now - lastReconcileAt < RECONCILE_THROTTLE_MS) return [];
  lastReconcileAt = now;
  const metaMap = getAllFolderMeta();
  if (disabledHarnessIds().includes(DEFAULT_HARNESS)) return harnessReconciliationFolders(metaMap);
  const ghostFolders = new Set(getAllCached().filter(row => {
    if (row.parentSessionId || !row.sessionId.startsWith('agent-') || parseFolderKey(row.folder).alias !== null) return false;
    try { fs.statSync(path.join(PROJECTS_DIR, row.folder, row.sessionId + '.jsonl')); return false; } catch { return true; }
  }).map(row => row.folder));
  let projectDirs = [];
  try { projectDirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return projectDirs
    .filter(d => d.isDirectory() && d.name !== '.git')
    .filter(d => {
      if (!isProjectWriteBlocked) return true;
      const stored = metaMap.get(d.name)?.projectPath;
      const projectPath = stored && storedProjectPathMatchesFolder(stored, d.name)
        ? stored : deriveFolderProjectPath(path.join(PROJECTS_DIR, d.name), d.name);
      return !isProjectWriteBlocked(null, projectPath);
    })
    .map(d => {
      const folder = d.name, meta = metaMap.get(folder);
      const refresh = ghostFolders.has(folder) || !meta || getFolderIndexMtimeMs(path.join(PROJECTS_DIR, folder)) > (meta.indexMtimeMs || 0)
        || (meta.projectPath && (!storedProjectPathMatchesFolder(meta.projectPath, folder)
          || resolveWorktreePath(meta.projectPath) !== meta.projectPath));
      return { folder, refresh };
    })
    .concat(harnessReconciliationFolders(metaMap));
}

async function reconcileCacheFromFilesystemAsync({ onFolder, throttle = true } = {}) {
  try {
    for (const { folder, refresh } of reconciliationFolders(throttle)) {
      try {
        if (refresh) {
          for (let attempt = 0; attempt < 2; attempt++) {
            const preparedContinuations = await prepareContinuationRefresh(folder);
            const continuationCollector = { deferred: new Set(), accounted: new Set() };
            refreshFolder(folder, { preparedContinuations, continuationCollector, continuationRetry: attempt === 1 });
            if (!continuationCollector.deferred.size) break;
          }
        }
        if (onFolder) onFolder(folder);
      } catch (err) {
        console.error('Error reconciling cache:', err);
      }
    }
  } catch (err) {
    console.error('Error reconciling cache:', err);
  }
}

function reconcileCacheFromFilesystem({ onFolder, throttle = true } = {}) {
  try {
    for (const { folder, refresh } of reconciliationFolders(throttle)) {
      if (refresh) refreshFolder(folder);
      if (onFolder) onFolder(folder);
    }
  } catch (err) {
    console.error('Error reconciling cache:', err);
  }
}

const ENTRYPOINT_BACKFILL_BATCH = 200;

// see .ai/contexts/session-cache.md ("SDK-launched sessions")
function backfillEntrypoints() {
  if (stopping) return Promise.resolve();
  if (entrypointBackfill) return entrypointBackfill;
  entrypointBackfill = new Promise((resolve, reject) => {
    const rows = getCachedMissingEntrypoint ? getCachedMissingEntrypoint() : [];
    let next = 0;
    let sdkFound = false;
    const step = async () => {
      const pairs = [];
      const end = Math.min(next + ENTRYPOINT_BACKFILL_BATCH, rows.length);
      for (; next < end; next++) {
        const row = rows[next];
        const dir = resolveFolderDir(row.folder);
        if (!dir) continue;
        const entrypoint = readSessionEntrypoint(resolveJsonlPath(dir, { ...row, folder: '.' }), { full: true });
        if (entrypoint === null) continue;
        if (isSdkEntrypoint(entrypoint)) sdkFound = true;
        pairs.push({ sessionId: row.sessionId, entrypoint });
      }
      if (pairs.length) await writer.setCachedEntrypoints(pairs);
      if (next < rows.length) {
        setImmediate(() => step().catch(reject));
        return;
      }
      if (sdkFound) notifyRendererProjectsChanged('entrypoint-backfill');
      resolve();
    };
    step().catch(reject);
  });
  return entrypointBackfill;
}

// see .ai/contexts/session-cache.md ("Local background sidebar rows")
function backfillCustomTitles() {
  if (stopping) return Promise.resolve();
  if (customTitleBackfill) return customTitleBackfill;
  if (!setCachedCustomTitles || !getCachedMissingCustomTitle) return (customTitleBackfill = Promise.resolve());
  const rows = getCachedMissingCustomTitle().filter(row => validId(row.sessionId) && parseFolderKey(row.folder).alias === null);
  if (!rows.length) return (customTitleBackfill = Promise.resolve());
  const files = rows.map(row => ({ sessionId: row.sessionId, fileMtime: row.fileMtime,
    file: resolveJsonlPath(resolveFolderDir(row.folder), { ...row, folder: '.' }) }));
  customTitleBackfill = new Promise(resolve => {
    let worker, settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => { worker?.terminate(); finish(false); }, SUBSET_SCAN_TIMEOUT_MS);
    try {
      worker = new Worker(path.join(__dirname, 'workers', 'scan-session-titles.js'), { workerData: { files } });
    } catch (err) {
      log.warn(`Title backfill failed: ${err.message}`);
      finish(false);
      return;
    }
    let writes = Promise.resolve();
    worker.on('message', pairs => {
      writes = writes.then(async () => {
        if (settled) return;
        try {
          await writer.setCachedCustomTitles(pairs.map(pair => ({ ...pair, promoteName: !hasCollisionName(pair.sessionId) })));
          if (pairs.length) notifyRendererProjectsChanged('title-backfill');
        } catch (err) {
          log.warn(`Title backfill failed: ${err.message}`);
          worker.terminate();
          finish(false);
        }
      });
    });
    worker.on('error', err => { log.warn(`Title backfill failed: ${err.message}`); finish(false); });
    worker.on('exit', code => { writes.then(() => finish(code === 0)); });
  }).then(ok => { if (!ok) customTitleBackfill = null; });
  return customTitleBackfill;
}

// see .ai/contexts/session-cache.md ("SDK-launched sessions")
function revealIfSdkSession(sessionId) {
  const row = getCachedSession ? getCachedSession(sessionId) : null;
  if (row && isSdkEntrypoint(row.entrypoint)) notifyRendererProjectsChanged('sdk-reveal');
}

// see .ai/contexts/session-cache.md ("SDK-launched sessions")
function hiddenSdkSessionIds(cachedRows, global, mergedChildrenByParent, rollup) {
  if (!(global.hideSdkSessions ?? SETTING_DEFAULTS.hideSdkSessions)) return new Set();
  const kept = new Set([...(global.openWorkingSet || []).map(item => item && item.sessionId), ...getSearchRevealedIds()]);
  for (const [sessionId, session] of activeSessions || []) {
    if (!session.exited) kept.add(sessionId);
  }
  const hidden = new Set();
  for (const row of cachedRows) {
    if (row.parentSessionId || row.mergedIntoSessionId || rollup.has(row.sessionId)) continue;
    if (!isSdkEntrypoint(row.entrypoint) || kept.has(row.sessionId)) continue;
    const children = mergedChildrenByParent.get(row.sessionId) || [];
    if (children.some(child => !isSdkEntrypoint(child.entrypoint) || kept.has(child.sessionId))) continue;
    hidden.add(row.sessionId);
    for (const child of children) hidden.add(child.sessionId);
  }
  return hidden;
}

function localBackgroundState() {
  const localDescriptors = [...getLocalDescriptors()];
  const localJobs = getLocalJobs();
  const descriptorIds = new Set(localDescriptors.map(descriptor => descriptor.sessionId.toLowerCase()));
  for (const [id, session] of activeSessions) {
    if (session.exited || !session.isAttach || session.host || !session.attachJobId) continue;
    const sessionId = session.realSessionId || id;
    const job = localJobs.get(session.attachJobId);
    if (!job?.sessionId || job.sessionId.toLowerCase() !== sessionId.toLowerCase()) continue;
    if (descriptorIds.has(sessionId.toLowerCase())) continue;
    if (!isHostedJob({ ...localJobs.get(session.attachJobId), id: session.attachJobId })) continue;
    localDescriptors.push({ sessionId, kind: 'bg', jobId: session.attachJobId,
      cwd: session.cwd || session.projectPath, startedAt: session._openedAt });
    descriptorIds.add(sessionId.toLowerCase());
  }
  return { localDescriptors, localJobs };
}

function conversationMemberIds(rows, id) {
  const { localDescriptors, localJobs } = localBackgroundState();
  return resolveConversationMemberIds(rows, id, localDescriptors, localJobs, { projectsDir: PROJECTS_DIR, folderMeta: getAllFolderMeta(), activeSessions,
    initialScanComplete: isInitialScanComplete?.() === true });
}

/** Build projects response from cached data */
let projectsProjection = { facts: {}, removedInputs: {} };
const workflowNames = new Map();

function getProjectsProjection() { return projectsProjection; }

function buildProjectsFromCache(showArchived, { longPath = null } = {}) {
  projectsProjection = { facts: {}, removedInputs: {} };
  const metaMap = getAllMeta(true);
  const cachedRows = scopedConversationRows(getAllCached());
  const groupingPaths = new Map(cachedRows.map(row => [row.sessionId,
    parseFolderKey(row.folder).alias === null && !getHarness(row.runtime).groupsByProject
      ? resolveWorktreePath(row.projectPath) : row.projectPath]));
  const workflowName = row => {
    if (!row.parentSessionId || !isWorkflowRunId(row.workflowRunId)) return null;
    const folderPath = resolveFolderDir(row.folder);
    if (!folderPath) return row.workflowRunId;
    const file = path.join(folderPath, row.parentSessionId, 'workflows', row.workflowRunId + '.json');
    let stat;
    try { stat = fs.statSync(file); } catch { workflowNames.delete(file); return row.workflowRunId; }
    const cached = workflowNames.get(file);
    if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
      let title = row.workflowRunId;
      try {
        const snapshot = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (typeof snapshot.workflowName === 'string' && snapshot.workflowName.trim()) title = snapshot.workflowName.trim();
      } catch {}
      workflowNames.set(file, { title, mtimeMs: stat.mtimeMs, size: stat.size });
    }
    return workflowNames.get(file).title;
  };
  const global = getSetting('global') || {};
  const hidden = require('./archived-projects').groupedHiddenMatcher(global.hiddenProjects, global.hiddenProjectScopes, longPath);

  // Group by projectPath, not on-disk folder name. Multiple ~/.claude/projects/<folder>/
  // directories can resolve to the same projectPath (Claude Code's folder-name encoding
  // scheme has changed over time, leaving legacy stragglers around), so we merge them into
  // a single sidebar group to avoid duplicate-id collisions in the morphdom render.
  // Only insert a project entry once we have a session that survives the archive filter --
  // otherwise folders whose sessions are all archived would appear in the sidebar as
  // undismissable phantom entries.
  // A compaction mirror keeps its own session_cache row (own fileMtime, own
  // incremental refresh) but must never appear as a second sidebar entry --
  // see mergeBridgeGroups in read-session-file.js. Roll its messageCount and
  // modified up onto the row it merged into before building sidebar entries.
  const mergedChildrenByParent = new Map();
  for (const row of cachedRows) {
    if (!row.mergedIntoSessionId) continue;
    if (!mergedChildrenByParent.has(row.mergedIntoSessionId)) {
      mergedChildrenByParent.set(row.mergedIntoSessionId, []);
    }
    mergedChildrenByParent.get(row.mergedIntoSessionId).push(row);
  }

  const rollup = continuationRollup(cachedRows.filter(row => getHarness(row.runtime).capabilities.continuations),
    { initialScanComplete: isInitialScanComplete?.() === true });
  for (const row of cachedRows) {
    const rootId = rollup.get(row.mergedIntoSessionId || row.sessionId);
    if (!rootId) continue;
    if (!mergedChildrenByParent.has(rootId)) mergedChildrenByParent.set(rootId, []);
    mergedChildrenByParent.get(rootId).push(row);
  }
  const hiddenSdkIds = hiddenSdkSessionIds(cachedRows, global, mergedChildrenByParent, rollup);
  const sdkOnlyProjectKeys = new Set();
  const added = getSetting('addedProjects');
  const normalizeAddedPath = require('./public/worktree-nesting').longVisibilityPath(longPath);
  const addedProjects = new Set((Array.isArray(added) ? added : []).map(projectPath => normalizeAddedPath(projectPath)));

  const cachedById = new Map(cachedRows.map(r => [r.sessionId, r]));
  const projectionSources = new Map(cachedRows.map(row => [row.sessionId.toLowerCase(), row]));
  const { localDescriptors, localJobs } = localBackgroundState();
  const conversations = conversationGroups(cachedRows, localDescriptors, localJobs, rollup,
    { projectsDir: PROJECTS_DIR, folderMeta: getAllFolderMeta(), activeSessions });
  const metadataFor = id => {
    const group = conversations.get(id.toLowerCase());
    return conversationMeta(group ? [...group.partIds] : [id], metaMap, group?.rootId || id);
  };
  const projectionInputs = (row, filterReason = null) => {
    const group = conversations.get(row.sessionId.toLowerCase());
    const rootId = (group?.rootId || row.sessionId).toLowerCase();
    const partIds = [...(group?.partIds || [row.sessionId])].map(id => id.toLowerCase()).sort();
    const target = group?.targets?.size === 1 ? [...group.targets.values()][0] : conversations.targets?.get(row.sessionId.toLowerCase());
    const jobId = target?.jobs.length === 1 ? target.jobs[0] : null;
    const job = jobId && localJobs.get(jobId);
    const proof = conversations.proofs?.get(row.sessionId.toLowerCase());
    const reason = partIds.length > 1 || !proof?.ids?.length ? null
      : proof.proven && proof.ids.some(id => !cachedById.has(id)) ? 'identity-lost' : 'proof-invalid';
    return { scope: projectionScope(parseFolderKey(row.folder).alias, groupingPaths.get(row.sessionId)), rootId,
      inputs: { projectsBuildId: null, cli: 'unavailable', cliEntryCount: 0, cachedJob: !!job,
        jobState: null, jobEvidenceValid: false, jobEvidenceAt: null,
        descriptors: [...(conversations.targets?.values() || [])].flatMap(t => t.descriptors)
          .filter(d => partIds.includes(d.sessionId.toLowerCase())).map(d => ({ sessionId: d.sessionId, jobId: d.jobId || null, kind: d.kind, pid: d.pid || null })),
        attach: target?.attaches.length === 1 ? { ...target.attaches[0], exited: false, host: null } : null,
        proof: { kind: partIds.length > 1 ? 'continuation' : 'single', rootId, partIds, valid: !reason, reason }, filterReason } };
  };
  const exclude = (row, reason) => {
    if (row.parentSessionId || row.type === 'terminal') return;
    const fact = projectionInputs(row, reason);
    projectsProjection.removedInputs[fact.scope + '|' + fact.rootId] = fact.inputs;
  };

  // Keyed on alias + projectPath: two hosts can hold the same absolute path.
  const projectMap = new Map();
  // '|' cannot occur in an alias (remote-hosts.js ALIAS_RE): the key is injective.
  const groupKey = (alias, projectPath) => (alias === null ? '' : alias) + '|' + projectPath;
  const disabledRuntimes = new Set(disabledHarnessIds());
  for (const row of cachedRows) {
    if (row.mergedIntoSessionId || rollup.has(row.sessionId)) continue;
    if (!row.projectPath) continue;
    const groupingPath = groupingPaths.get(row.sessionId);
    if (disabledRuntimes.has(row.runtime || DEFAULT_HARNESS)) { exclude(row, 'harness-off'); continue; }
    const { alias } = parseFolderKey(row.folder);
    if (hiddenSdkIds.has(row.sessionId) || hiddenSdkIds.has(row.parentSessionId)) {
      exclude(row, 'sdk-only');
      sdkOnlyProjectKeys.add(groupKey(alias, groupingPath));
      continue;
    }
    if (global.hiddenProjects?.length && hidden(alias, groupingPath, { runtime: row.runtime, folder: row.folder, cwd: row.projectPath })) { exclude(row, 'hidden-project'); continue; }
    const meta = metadataFor(row.sessionId);
    const children = mergedChildrenByParent.get(row.sessionId) || [];
    const orderedChildren = [...children].sort((a, b) =>
      (b.modified || '').localeCompare(a.modified || '') || a.sessionId.localeCompare(b.sessionId)
    );
    const head = [...children].sort((a, b) =>
      lastConversationAt(b).localeCompare(lastConversationAt(a)) || a.sessionId.localeCompare(b.sessionId))[0];
    const headSessionId = head && lastConversationAt(head) >= lastConversationAt(row) ? head.sessionId : row.sessionId;
    let messageCount = row.messageCount;
    let modified = row.modified;
    for (const child of children) {
      messageCount += child.messageCount || 0;
      if (child.modified && (!modified || child.modified > modified)) modified = child.modified;
    }
    const s = {
      sessionId: row.sessionId,
      summary: row.summary,
      firstPrompt: row.firstPrompt,
      created: row.created,
      modified,
      messageCount,
      projectPath: groupingPath,
      cwd: row.projectPath,
      sourceFolder: row.folder,
      runtime: row.runtime || DEFAULT_HARNESS,
      runtimeLabel: (row.runtime || DEFAULT_HARNESS) === DEFAULT_HARNESS ? null : getHarness(row.runtime).label,
      canLaunch: true,
      slug: row.slug || null,
      scheduleSlug: row.scheduleSlug || null,
      aiTitle: row.aiTitle || null,
      parentSessionId: row.parentSessionId || null,
      workflowRunId: row.workflowRunId || null,
      workflowName: workflowName(row),
      agentId: row.agentId || null,
      subagentType: row.subagentType || null,
      description: row.description || null,
      name: meta?.name || null,
      starred: meta?.starred || 0,
      archived: meta?.archived || 0,
      remoteAlias: alias,
      bridgeSessionId: row.bridgeSessionId || null,
      headSessionId,
      mergedMemberIds: orderedChildren.map(child => child.sessionId),
    };
    if (!showArchived && s.archived) { exclude(row, 'archived'); continue; }
    // see .ai/contexts/subagent-observability.md ("A subagent follows its archived conversation")
    if (!showArchived && s.parentSessionId && conversations.has(s.parentSessionId.toLowerCase())
      && metadataFor(s.parentSessionId).archived) continue;
    const key = groupKey(alias, groupingPath);
    if (!projectMap.has(key)) {
      projectMap.set(key, {
        folder: alias === null
          ? encodeProjectPath(groupingPath)
          : joinFolderKey(alias, encodeProjectPath(groupingPath)),
        projectPath: groupingPath,
        remoteAlias: alias,
        sessions: [],
        // A remote root is never on this filesystem. see .ai/contexts/session-cache.md ("Remote SSH hosts")
        missing: alias === null ? !fs.existsSync(groupingPath) : false,
      });
    }
    projectMap.get(key).sessions.push(s);
  }

  // Include empty project directories (no sessions yet). Resolve folder->projectPath
  // through cache_meta (populated by the indexer) instead of re-reading a JSONL off
  // disk for every directory on every render. Fall back to deriveProjectPath only
  // for folders the indexer hasn't seen yet, and backfill cache_meta so subsequent
  // renders are pure DB reads.
  //
  // While the INITIAL scan is still incomplete (completeness marker absent),
  // that fallback is forbidden: cache_meta is mostly/entirely empty, so
  // deriveProjectPath (readdir + up to 256 KB JSONL read) would run for every
  // folder under PROJECTS_DIR — twice per sidebar paint (the renderer's
  // showArchived false/true Promise.all) — synchronously on the main process,
  // undermining the "return whatever's cached, zero per-folder I/O" contract
  // of the non-blocking first launch. Use a best-effort decode of the folder
  // name instead (display-only, corrected per folder as the scan worker fills
  // cache_meta and fires projects-changed) and skip the fs.existsSync missing
  // probe for the same zero-I/O reason. Nothing is written to cache_meta on
  // this path — a lossy guess must never shadow the real derived path.
  try {
    const scanComplete = isInitialScanComplete ? isInitialScanComplete() : true;
    const folderMeta = getAllFolderMeta();
    const roots = [{ alias: null, dir: PROJECTS_DIR }];
    for (const [alias, dir] of remoteRoots) roots.push({ alias, dir });
    for (const { alias, dir } of roots) {
      let dirs;
      try {
        dirs = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== '.git');
      } catch { continue; }
      for (const d of dirs) {
        const folderKey = alias === null ? d.name : joinFolderKey(alias, d.name);
        let projectPath = folderMeta.get(folderKey)?.projectPath;
        if (projectPath && alias === null && !storedProjectPathMatchesFolder(projectPath, d.name)) projectPath = null;
        let placeholder = false;
        if (!projectPath) {
          if (scanComplete) {
            projectPath = deriveFolderProjectPath(path.join(dir, d.name), folderKey);
            if (projectPath && alias === null && !isProjectWriteBlocked?.(alias, projectPath)) setFolderMeta(folderKey, projectPath, 0);
          } else {
            projectPath = decodeProjectFolderBestEffort(d.name);
            placeholder = true;
          }
        }
        if (!projectPath) continue;
        if (hidden(alias, projectPath)) continue;
        const key = groupKey(alias, projectPath);
        if (projectMap.has(key) || (alias === null && sdkOnlyProjectKeys.has(key) && !addedProjects.has(normalizeAddedPath(projectPath)))) continue;
        // For a placeholder the on-disk name IS the ground truth — re-encoding
        // the lossy decode could diverge from it (>200-char hashed names).
        const bare = placeholder ? d.name : encodeProjectPath(projectPath);
        projectMap.set(key, {
          folder: alias === null ? bare : joinFolderKey(alias, bare),
          projectPath,
          remoteAlias: alias,
          sessions: [],
          // A remote root is never on this filesystem — see above.
          missing: (placeholder || alias !== null) ? false : !fs.existsSync(projectPath),
        });
      }
    }
  } catch {}

  // Inject active plain terminal sessions so they participate in sorting
  for (const [sessionId, session] of activeSessions) {
    if (session.exited || !session.isPlainTerminal) continue;
    // see .ai/contexts/panel-terminal.md ("A panel shell is not a session")
    if (isPanelShellSession(session)) continue;
    if (!session.projectPath) continue;
    if (hidden(null, session.projectPath)) continue;
    const localKey = groupKey(null, session.projectPath);
    if (!projectMap.has(localKey)) {
      projectMap.set(localKey, {
        folder: encodeProjectPath(session.projectPath),
        projectPath: session.projectPath,
        remoteAlias: null,
        sessions: [],
      });
    }
    const proj = projectMap.get(localKey);
    if (!proj.sessions.some(s => s.sessionId === sessionId)) {
      proj.sessions.push({
        sessionId, summary: 'Terminal', firstPrompt: '', projectPath: session.projectPath,
        name: null, starred: 0, archived: 0, messageCount: 0,
        modified: new Date(session._openedAt).toISOString(),
        created: new Date(session._openedAt).toISOString(),
        type: 'terminal',
      });
    }
  }

  const projects = mergeLocalBackgroundSessions([...projectMap.values()], cachedRows, localDescriptors, {
    hiddenMatcher: hidden, metaMap, showArchived, jobs: localJobs, conversations, activeSessions,
  });
  for (const proj of projects) {
    for (const session of proj.sessions) {
      if (!session.parentSessionId && session.type !== 'terminal') {
        const group = conversations.get(session.sessionId.toLowerCase());
        const source = projectionSources.get((group?.rootId || session.sessionId).toLowerCase())
          || { ...session, folder: proj.folder };
        const fact = projectionInputs(source, session.archived ? 'archived' : null);
        projectsProjection.facts[fact.scope + '|' + fact.rootId] = fact.inputs;
      }
      if (!session.mergedMemberIds?.length) continue;
      session.conversationParts = [session.sessionId, ...session.mergedMemberIds].map(id => {
        const descriptor = !proj.remoteAlias && session.bgSessionId === id
          ? localDescriptors.find(d => d.sessionId === id) : null;
        const part = cachedById.get(id) || (descriptor && {
          summary: (descriptor.nameSource !== 'collision' && descriptor.name) || 'Background session',
          modified: Number.isFinite(descriptor.startedAt) && Math.abs(descriptor.startedAt) <= 8640000000000000
            ? new Date(descriptor.startedAt).toISOString() : null,
        });
        return {
          sessionId: id,
          name: metaMap.get(id)?.name || null,
          aiTitle: part?.aiTitle || null,
          summary: part?.summary || null,
          modified: part?.modified || null,
          messageCount: part?.messageCount,
        };
      });
    }
    proj.sessions.sort((a, b) => new Date(b.modified) - new Date(a.modified));
  }

  projects.sort((a, b) => {
    // Missing projects go to the bottom
    if (a.missing && !b.missing) return 1;
    if (!a.missing && b.missing) return -1;
    // Empty projects go to the bottom
    if (a.sessions.length === 0 && b.sessions.length > 0) return 1;
    if (b.sessions.length === 0 && a.sessions.length > 0) return -1;
    const aDate = a.sessions[0]?.modified || '';
    const bDate = b.sessions[0]?.modified || '';
    return new Date(bDate) - new Date(aDate);
  });

  return projects;
}


// see .ai/contexts/session-cache.md ("Watcher notification rules")
const NOTIFY_THROTTLE_MS = 1500;
const ACTIVITY_NOTIFY_MIN_MS = 30000;
const POPULATE_NOTIFY_MIN_MS = 10000;
let _populateNotifyPromise = null;
let _populateNotifyTimer = null;
const _populateNotifyCauses = new Set();
let _notifyCooldown = false;
let _notifyTimer = null;
let _activityTimer = null;
const _notifyCauses = new Set();
function notifyRendererProjectsChanged(cause) {
  if (stopping) return;
  if (populatePromise && (cause === 'scan' || cause === 'conflict')) {
    _populateNotifyCauses.add(cause);
    if (_populateNotifyTimer === null) {
      _populateNotifyTimer = setTimeout(() => {
        _populateNotifyTimer = null;
        for (const pendingCause of _populateNotifyCauses) _notifyCauses.add(pendingCause);
        _populateNotifyCauses.clear();
        clearTimeout(_notifyTimer);
        _notifyTimer = null;
        _notifyCooldown = false;
        if (_notifyCauses.size) sendProjectsChanged();
      }, POPULATE_NOTIFY_MIN_MS);
      _populateNotifyTimer.unref?.();
    }
    if (_populateNotifyPromise !== populatePromise) {
      const observed = _populateNotifyPromise = populatePromise;
      const settled = () => {
        if (stopping || _populateNotifyPromise !== observed) return;
        if (populatePromise) { notifyRendererProjectsChanged('scan'); return; }
        _populateNotifyPromise = null;
        clearTimeout(_populateNotifyTimer);
        _populateNotifyTimer = null;
        for (const pendingCause of _populateNotifyCauses) _notifyCauses.add(pendingCause);
        _populateNotifyCauses.clear();
        _notifyCauses.add('scan');
        clearTimeout(_notifyTimer);
        _notifyTimer = null;
        _notifyCooldown = false;
        sendProjectsChanged();
      };
      populatePromise.then(settled, settled);
    }
    return;
  }
  if (cause === 'activity') {
    if (_activityTimer === null) {
      _activityTimer = setTimeout(() => {
        _activityTimer = null;
        _notifyCauses.add('activity');
        if (!_notifyCooldown) sendProjectsChanged();
      }, ACTIVITY_NOTIFY_MIN_MS);
      _activityTimer.unref?.();
    }
    return;
  }
  _notifyCauses.delete('activity');
  _notifyCauses.add(cause);
  if (_notifyCooldown) return;
  sendProjectsChanged();
}

function sendProjectsChanged() {
  clearTimeout(_activityTimer);
  _activityTimer = null;
  const cause = [..._notifyCauses];
  _notifyCauses.clear();
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('projects-changed', { cause });
    if (TRACE.on) trace('projects.changed', null, { cause });
  }
  _notifyCooldown = true;
  _notifyTimer = setTimeout(() => {
    _notifyTimer = null;
    _notifyCooldown = false;
    if (_notifyCauses.size) sendProjectsChanged();
  }, NOTIFY_THROTTLE_MS);
  _notifyTimer.unref?.();
}

function sendStatus(text, type) {
  if (text) log.info(`[status] (${type || 'info'}) ${text}`);
  const mw = getMainWindow();
  if (mw && !mw.isDestroyed()) {
    mw.webContents.send('status-update', text, type || 'info');
  }
}

// First-run cold-start progress, consumed by the renderer's dismissible
// indexing banner (see public/app.js). Deliberately separate from sendStatus:
// status-update already fires unconditionally on every populateCacheViaWorker
// run (cold start AND warm-start rebuilds AND manual rebuild-cache clicks) to
// feed the small, always-on statusBarActivity text -- overloading that stream
// to also drive a prominent banner would require the renderer to distinguish
// "genuine first run" from "routine background rebuild" by string-matching a
// human-readable message, which breaks the moment the wording changes.
// sendIndexingProgress instead only ever fires when populateCacheViaWorker
// captured coldStart=true at call time, so the banner's visibility is a pure
// function of "did I receive one of these events" -- never a warm-start flash.
function sendIndexingProgress(payload) {
  const mw = getMainWindow();
  if (mw && !mw.isDestroyed()) {
    mw.webContents.send('indexing-progress', payload);
  }
}

let indexingFinished = false;
function isIndexingFinished() { return indexingFinished && !populatePromise; }
// see .ai/contexts/session-cache.md ("Watchers during the cold scan")
let populateCold = false;
function coldScanInFlight() { return populatePromise && populateCold ? populatePromise : null; }

function sendIndexingFinished() {
  indexingFinished = true;
  notifyRendererProjectsChanged('scan');
  const mw = getMainWindow();
  if (mw && !mw.isDestroyed()) {
    mw.webContents.send('indexing-finished');
  }
}

/** Persist one `{type:'folder'}` result from workers/scan-projects.js.
 *  Delete-then-insert, so re-scanning an already-written folder never
 *  duplicates rows. `folder` already carries the `<alias>::` prefix when the
 *  worker was pointed at a remote mirror. Returns the session count written. */
function writeScannedFolder(r, unverifiedLocalFolder = null) {
  if (!r || r.unverified) {
    if (unverifiedLocalFolder) dropFolderRows(unverifiedLocalFolder, { search: true });
    return 0;
  }
  const { folder, projectPath, sessions, indexMtimeMs } = r;
  stripBridgeEvidence(sessions);
  dropFolderRows(folder, { search: true, preserveFullIndex: true });
  if (sessions.length > 0) {
    upsertCachedSessions(sessions);
    for (const s of sessions) {
      // Only JSONL custom-title (genuine user title) promotes to the DB name column.
      // AI titles must not -- see refreshFolder for the rationale.
      if (s.customTitle) setTranscriptName(s.sessionId, s.customTitle);
      // Worker called readSessionFile, so dailyMetrics is present.
      replaceSessionMetrics(s.sessionId, s.dailyMetrics);
    }
    upsertSearchEntries(sessions.map(s => {
      // Search title precedence matches the sidebar: user rename > custom-title > ai-title.
      const name = getMeta(s.sessionId)?.name || s.customTitle || s.aiTitle || '';
      return {
        id: s.sessionId, type: 'session', folder: s.folder,
        title: (name ? name + ' ' : '') + s.summary,
        body: searchBody(s.textContent, s.refs),
      };
    }));
  }
  setFolderMeta(folder, projectPath, indexMtimeMs, r.readFailures);
  const repairs = repairFoldersAfterScan(r, true);
  if (repairs && setSetting) setSetting('bridge_uuid_reindex_folders', repairs);
  return sessions.length;
}

// see .ai/contexts/session-cache.md ("Bridge history divergence")
function repairFoldersAfterScan(r, fullScan) {
  if (r.startup) return null;
  const pending = pendingRepairFolders();
  if (r.bridgeDeferred?.length && parseFolderKey(r.folder).alias !== null) return pending.includes(r.folder) ? null : [...pending, r.folder];
  if (!fullScan || !pending.includes(r.folder) || r.counters?.filesFailed > 0) return null;
  return pending.filter(key => key !== r.folder);
}

/** Persist one `{type:'folder', result:{partial:true}}` file-subset scan
 *  result. Upserts/deletes only the named rows, never the whole folder --
 *  see .ai/contexts/session-cache.md ("Remote hosts file-level rescan"). */
function writeScannedFolderPartial(r) {
  if (!r) return 0;
  const { folder, projectPath, sessions, toDelete, indexMtimeMs } = r;
  stripBridgeEvidence(sessions);
  if (sessions.length > 0) {
    upsertCachedSessions(sessions);
    for (const s of sessions) {
      if (s.customTitle) setTranscriptName(s.sessionId, s.customTitle);
      replaceSessionMetrics(s.sessionId, s.dailyMetrics);
    }
    for (const s of sessions) deleteSearchSession(s.sessionId);
    upsertSearchEntries(sessions.map(s => {
      const name = getMeta(s.sessionId)?.name || s.customTitle || s.aiTitle || '';
      return {
        id: s.sessionId, type: 'session', folder: s.folder,
        title: (name ? name + ' ' : '') + s.summary,
        body: searchBody(s.textContent, s.refs),
      };
    }));
  }
  for (const sessionId of (toDelete || [])) {
    if (keepIfRunning(sessionId, folder)) continue;
    deleteCachedSession(sessionId);
    deleteSearchSession(sessionId);
  }
  setFolderMeta(folder, projectPath, indexMtimeMs, r.readFailures);
  const repairs = repairFoldersAfterScan(r, false);
  if (repairs && setSetting) setSetting('bridge_uuid_reindex_folders', repairs);
  return sessions.length;
}

// Hard ceiling on one subset scan; a worker that never reports is terminated.
const SUBSET_SCAN_TIMEOUT_MS = 10 * 60 * 1000;

function stripBridgeEvidence(rows) {
  for (const row of rows) {
    delete row.messageUuids;
    delete row.messageUuidsComplete;
    delete row.messageSignatures;
  }
}

const SCANNED_FOLDER_YIELD_INTERVAL = 50;
const folderPublications = new Map();

function publishScannedFolder(msg, logRejectedReads = false) {
  const folder = msg.result?.folder || msg.folder || msg.unverifiedLocalFolder;
  const publication = (folderPublications.get(folder) || Promise.resolve()).catch(() => {})
    .then(() => publishScannedFolderNow(msg, logRejectedReads));
  folderPublications.set(folder, publication);
  const clear = () => {
    if (folderPublications.get(folder) === publication) folderPublications.delete(folder);
  };
  publication.then(clear, clear);
  return publication;
}

async function publishScannedFolderNow(msg, logRejectedReads = false) {
  const result = msg.result;
  const started = performance.now();
  let processed = 0;
  let ok = false;
  let logReads = false;
  try {
    if (msg.replan) throw Object.assign(new Error('Startup title snapshot changed'), { code: 'WRITER_STALE' });
    if (msg.error) throw new Error(msg.error);
    if (result?.startup) {
      if (result.fullIndexConfig !== startupConfig()
        || (result.runtime === 'codex' && !harnessForFolder(result.folder).matchesTitleSnapshot(result.titleSnapshot))) {
        throw Object.assign(new Error('Startup source configuration or titles changed before publication'), { code: 'WRITER_STALE' });
      }
      const raced = [];
      for (const [relativePath, stamp] of result.checks) {
        if (++processed % SCANNED_FOLDER_YIELD_INTERVAL === 0) await new Promise(resolve => setImmediate(resolve));
        const file = startupSourcePath(PROJECTS_DIR, result.folder, relativePath);
        if (!file || (stamp === null ? observation(file) !== null : !matchesFullRead(file, stamp, result.runtime || 'claude', relativePath, result.titleSnapshot))) {
          raced.push(relativePath);
        }
      }
      for (const row of result.sessions) {
        if (++processed % SCANNED_FOLDER_YIELD_INTERVAL === 0) await new Promise(resolve => setImmediate(resolve));
        const current = getCachedSession(row.sessionId);
        const previous = result.inventory.rows.find(entry => entry.sessionId === row.sessionId);
        const relativePath = sourceRelativePath(row);
        if (current && previous && relativePath && !current.fullReadStamp && JSON.stringify(current) !== JSON.stringify(previous)) raced.push(relativePath);
      }
      const checks = new Map(result.checks);
      deferStartupSources(result, raced);
      const diagnostics = new Map(result.readErrors || []);
      for (const relativePath of result.deferred || []) {
        if (++processed % SCANNED_FOLDER_YIELD_INTERVAL === 0) await new Promise(resolve => setImmediate(resolve));
        if (diagnostics.has(relativePath)) continue;
        const file = startupSourcePath(PROJECTS_DIR, result.folder, relativePath);
        diagnostics.set(relativePath, { size: JSON.parse(checks.get(relativePath) || 'null')?.size || (file && observation(file)?.size) || '0',
          error: raced.includes(relativePath) ? 'raced-before-publication' : 'bridge-sibling' });
      }
      result.readErrors = [...diagnostics];
      if (result.deferredIds?.length) {
        const retained = [];
        for (const row of result.sessions) {
          if (++processed % SCANNED_FOLDER_YIELD_INTERVAL === 0) await new Promise(resolve => setImmediate(resolve));
          if (result.deferredIds.includes(row.sessionId)) {
            const current = getCachedSession(row.sessionId);
            const previous = result.inventory.rows.find(entry => entry.sessionId === row.sessionId);
            if (current && JSON.stringify(current) !== JSON.stringify(previous)) continue;
          }
          retained.push(row);
        }
        result.sessions = retained;
      }
      applyContinuationRefresh(result.folder, { deferred: new Set((result.deferred || []).map(file => file.split('/').join(path.sep))), accounted: new Set() });
      if (result.fullIndexConfig !== startupConfig()
        || (result.runtime === 'codex' && !harnessForFolder(result.folder).matchesTitleSnapshot(result.titleSnapshot))
        || !startupInventoryMatches(cacheBackend, result)) {
        throw Object.assign(new Error('Startup inventory changed before publication'), { code: 'WRITER_STALE' });
      }
    }
    logReads = true;
    const written = result?.partial ? await writer.writeScannedFolderPartial(result)
      : await writer.writeScannedFolder(result, msg.unverifiedLocalFolder);
    ok = result?.fullIndexOutcome !== false && (result?.startup || !(result?.counters || msg.counters)?.filesFailed);
    if (result?.startup && (result.fullIndexOutcome !== false || result.fullIndexDeferred)) {
      const names = [];
      for (const row of getCachedByFolder(result.folder)) {
        if (++processed % SCANNED_FOLDER_YIELD_INTERVAL === 0) await new Promise(resolve => setImmediate(resolve));
        if (result.deferredIds?.includes(row.sessionId)) continue;
        const relativePath = sourceRelativePath(row);
        if (!relativePath) continue;
        const collision = hasCollisionName(row.sessionId);
        const witness = nameDerivationWitness(getMeta(row.sessionId, true), collision);
        if (!collision && cacheBackend.getNameDerivation?.(row.sessionId) === witness) continue;
        const file = startupSourcePath(PROJECTS_DIR, row.folder, relativePath);
        if (!file || !matchesFullRead(file, row.fullReadStamp, row.runtime || 'claude', relativePath, result.titleSnapshot)) continue;
        names.push({ sessionId: row.sessionId, stamp: row.fullReadStamp, witness, collision });
      }
      if (names.length && !await writer.deriveCachedNames(names)) {
        throw Object.assign(new Error('Metadata changed during startup derivation'), { code: 'WRITER_STALE' });
      }
      applyContinuationRefresh(result.folder, { deferred: new Set(), versions: new Map(result.inventory.deferralVersions || []),
        accounted: new Set(result.checks.map(([relativePath]) => relativePath.split('/').join(path.sep))) }, true);
    }
    if (result?.startup && result.deferred?.length && result.fullIndexDeferred) ok = true;
    if (result?.startup && !ok) throw new Error('Startup folder publication is not sealed');
    if (result?.startup && ok && result.goneFolder && !result.unverified) await writer.completeGoneFolder(result.folder);
    if (result?.startup && ok && !result.deferred?.length && pendingRepairFolders().includes(result.folder)) await writer.completeRepairFolders([result.folder]);
    return written;
  } finally {
    if (logReads || logRejectedReads) for (const [relativePath, failure] of new Map(result?.readErrors || [])) {
      const parent = classifyTranscriptPath(relativePath)?.parentSessionId;
      const name = (parent ? parent + '/' : '') + path.posix.basename(relativePath);
      log?.warn(`[index] read failed folder=${result.folder} file=${name} size=${failure.size} error=${failure.error}`);
    }
    log?.info('[session-cache] folder-indexed ' + JSON.stringify({
      folder: result?.folder || msg.folder || msg.unverifiedLocalFolder || null,
      runtime: result?.sessions?.[0]?.runtime || (result?.folder?.startsWith('codex/') ? 'codex' : 'claude'),
      mode: result?.partial ? 'partial' : 'full', reason: result?.reason || 'scan',
      filesEnumerated: 0, filesRead: 0, filesSkipped: 0, filesDeleted: 0, filesFailed: 0,
      readOperations: 0, bytesRead: 0, bytesSkipped: 0, auxiliaryBytesRead: 0, scanMs: 0,
      ...msg.counters, ...result?.counters, filesDeferred: result?.deferred?.length || 0, writeMs: performance.now() - started, ok,
    }));
  }
}

// see .ai/contexts/session-cache.md ("Bridge history divergence")
function pendingRepairFolders() {
  const folders = getSetting?.('bridge_uuid_reindex_folders');
  return Array.isArray(folders) ? folders : [];
}

function reindexRepairedFolders() {
  if (!pendingRepairFolders().length) return Promise.resolve({ ok: true, folders: 0 });
  return populateCacheViaWorker();
}

/** Index a caller-chosen subset of folders under an arbitrary projects root.
 *  Rows are keyed `<folderPrefix>::<folder>`. see .ai/contexts/session-cache.md ("Remote SSH hosts")
 *
 *  `fileSubsets` (optional Map<folder, Set<relPathWithinFolder>>) additively
 *  restricts named folders to just those files -- see
 *  .ai/contexts/session-cache.md ("Remote hosts file-level rescan"). */
function scanFoldersViaWorker(options) {
  if (stopping) return Promise.resolve({ ok: false, error: 'indexer shutting down' });
  const promise = scanFoldersViaWorkerInternal(options);
  subsetScans.add(promise);
  promise.finally(() => subsetScans.delete(promise)).catch(() => {});
  return promise;
}
function scanFoldersViaWorkerInternal({ projectsDir, folderPrefix, folders, fileSubsets, startup, onFolder,
  sessionCounts = { folders: new Map(), total: 0 }, deferredFolders = new Set() }) {
  const maxStartupReplans = 2;
  if (stopping) return Promise.resolve({ ok: false, error: 'indexer shutting down' });
  return new Promise((resolve) => {
    const hasFolders = Array.isArray(folders) && folders.length > 0;
    const subsets = fileSubsets instanceof Map ? fileSubsets : null;
    if (!hasFolders && !subsets && !startup) {
      resolve({ ok: true, folders: 0, sessions: 0 });
      return;
    }
    const fullFolders = hasFolders ? folders.filter(f => !subsets || !subsets.has(f)) : [];
    const targets = [];
    if (subsets) {
      for (const [folder, files] of subsets) {
        if (hasFolders && !folders.includes(folder)) continue;
        const folderKey = folderPrefix ? joinFolderKey(folderPrefix, folder) : folder;
        targets.push({ folder, files: [...files], existingRows: getCachedByFolder(folderKey) });
      }
    }
    if (fullFolders.length === 0 && targets.length === 0 && !startup) {
      resolve({ ok: true, folders: 0, sessions: 0 });
      return;
    }

    let settled = false;
    let scanned = 0;
    let writeError;
    let unknownFailure = false;
    const failedFolders = new Set(), replanFolders = new Set();
    let worker;
    let workerExited = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (!workerExited) worker?.terminate(); } catch {}
      resolve({ ...value, deferredFolders: [...deferredFolders] });
    };
    const timer = startup ? null : setTimeout(() => {
      settle({ ok: false, error: 'folder scan timed out', folders: scanned, sessions: sessionCounts.total });
    }, SUBSET_SCAN_TIMEOUT_MS);

    try {
      worker = new Worker(path.join(__dirname, 'workers', 'scan-projects.js'), {
        workerData: { projectsDir, folderPrefix, folders: fullFolders, targets, startup, remaps: remappedProjectsSetting(), disabledHarnesses: disabledHarnessIds() },
      });
    } catch (err) {
      settle({ ok: false, error: err.message, folders: 0, sessions: 0 });
      return;
    }

    let writes = Promise.resolve();
    worker.on('message', (msg) => {
      writes = writes.then(async () => {
        if (settled) return;
        if (msg.type === 'folder') {
          scanned++;
          try {
            const written = await publishScannedFolder(msg, (startup?.attempt || 0) >= maxStartupReplans);
            const folder = msg.folder || msg.result?.folder;
            if (msg.result?.startup && msg.result.readErrors?.some(([file, failure]) => msg.result.deferred?.includes(file)
              && failure.error && !['changed-during-read', 'raced-before-publication', 'bridge-sibling'].includes(failure.error))) deferredFolders.add(folder);
            else deferredFolders.delete(folder);
            sessionCounts.total += written - (sessionCounts.folders.get(folder) || 0);
            sessionCounts.folders.set(folder, written);
          } catch (err) {
            const folder = msg.folder || msg.result?.folder;
            if (!stopping && startup && folder && err.code === 'WRITER_STALE' && startup.config === startupConfig()) {
              replanFolders.add(folder);
              return;
            }
            if (!writeError || (folder && !failedFolders.size)) writeError = err.message;
            if (folder) failedFolders.add(folder);
            else unknownFailure = true;
            if (startup) log?.error(`[session-cache] folder write failed: ${err.message}`);
            else log?.warn(`[remote] folder write failed: ${err.message}`);
          }
          onFolder?.(msg, sessionCounts.total);
          return;
        }
        for (const folder of msg.failedFolders || []) failedFolders.add(folder);
        for (const folder of msg.replanFolders || []) replanFolders.add(folder);
        if (replanFolders.size) {
          if (!stopping && startup && (startup.attempt || 0) < maxStartupReplans && startup.config === startupConfig()) {
            try {
              const retry = await scanFoldersViaWorker({ projectsDir, folderPrefix, folders: [],
                startup: { ...startupSnapshot(startup.force, [...replanFolders]), attempt: (startup.attempt || 0) + 1 },
                onFolder, sessionCounts, deferredFolders });
              if (!retry.ok) {
                writeError ||= retry.error || 'Startup replan failed';
                unknownFailure ||= retry.unknownFailure;
                for (const folder of retry.failedFolders?.length ? retry.failedFolders : replanFolders) failedFolders.add(folder);
              }
            } catch (error) {
              writeError ||= error.message;
              for (const folder of replanFolders) failedFolders.add(folder);
            }
          } else {
            writeError ||= 'Startup replan limit reached';
            for (const folder of replanFolders) failedFolders.add(folder);
          }
        }
        settle({ ok: !!msg.ok && !writeError, error: writeError || msg.error, unknownFailure, failedFolders: [...failedFolders], folders: scanned, sessions: sessionCounts.total });
      }).catch(err => { writeError = err.message; settle({ ok: false, error: writeError, folders: scanned, sessions: sessionCounts.total }); });
    });
    worker.on('error', err => { writes.then(() => settle({ ok: false, error: err.message, folders: scanned, sessions: sessionCounts.total })); });
    worker.on('exit', code => { workerExited = true; writes.then(() => settle({ ok: false, error: writeError || `worker exited ${code} without completion`, folders: scanned, sessions: sessionCounts.total })); });
  });
}

// --- Worker-based cache population ---
// Returns a Promise that resolves when the in-flight scan finishes. Concurrent
// callers share the same Promise so the first get-projects after a migration
// can await it instead of seeing an empty list.
let populatePromise = null;
let populateRetry = null;
let populateRetryTimer = null;
let populateNow = Date.now;

function startupConfig() {
  return fullIndexConfig({ disabledHarnesses: disabledHarnessIds(), remappedProjects: remappedProjectsSetting() }, PROJECTS_DIR);
}

function startupSnapshot(force, scope) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const revision = cacheBackend.getProjectsRevision?.();
    const config = startupConfig();
    const rows = getAllCached();
    const metas = getAllFolderMeta();
    const metadata = getAllMeta(true);
    const keys = new Set([...metas.keys(), ...rows.map(row => row.folder)]);
    const inventory = [...keys].filter(folder => parseFolderKey(folder).alias === null
      && !disabledHarnessIds().includes(harnessForFolder(folder).id))
      .map(folder => ({ folder, meta: metas.get(folder) || null, rows: rows.filter(row => row.folder === folder),
        metadata: rows.filter(row => row.folder === folder).map(row => [row.sessionId, metadata.get(row.sessionId) || null]),
        deferralVersions: [...(deferredContinuationFiles.get(folder) || [])].map(file => [file, deferredContinuationVersions.get(folder + '\0' + file)]),
        deferred: [...(deferredContinuationFiles.get(folder) || [])].map(file => file.split(path.sep).join('/')) }));
    if (cacheBackend.getProjectsRevision?.() !== revision || config !== startupConfig()) continue;
    const invalid = inventory.some(entry => entry.meta && ((entry.meta.fullIndexVersion != null && entry.meta.fullIndexVersion !== SESSION_CONTENT_INDEX_VERSION)
      || (entry.meta.fullIndexConfig != null && entry.meta.fullIndexConfig !== config)));
    return { inventory, config, revision, scope: scope || undefined, repairs: pendingRepairFolders(),
      force: force || !isInitialScanComplete() || !(cacheBackend.isCachePopulated?.() ?? rows.length > 0)
        || cacheBackend.isSearchIndexPopulated?.() === false || invalid };
  }
  throw Object.assign(new Error('Startup inventory changed while captured'), { code: 'WRITER_STALE' });
}

let forcePopulateFollowup = false;
let populateFull = false;
function populateCacheViaWorker({ force = false } = {}, retryTimerFired = false) {
  if (stopping) return Promise.resolve({ ok: false, error: 'indexer shutting down' });
  if (populatePromise) {
    forcePopulateFollowup ||= force && !populateFull;
    return populatePromise;
  }
  if (force) populateRetry = null;
  if (!retryTimerFired && populateRetry && populateNow() < populateRetry.at) return Promise.resolve({ ok: false, error: 'scan retry deferred' });
  clearTimeout(populateRetryTimer);
  populateRetryTimer = null;
  const retryAttempt = populateRetry?.attempt || 0;
  const retryFolders = populateRetry?.folders;
  const coldStart = !isInitialScanComplete();
  populateCold = coldStart;
  populateFull = force || coldStart;
  indexingFinished = false;
  sendStatus('Scanning projects…', 'active');
  let lastProgressAt = 0, scanned = 0, total = 0, sessions = 0, indexedProjects = 0;
  const progress = (done, error) => {
    if (!coldStart) { if (done) sendIndexingFinished(); return; }
    const now = Date.now();
    if (!done && lastProgressAt && now - lastProgressAt < 250) return;
    lastProgressAt = now;
    sendIndexingProgress({ coldStart: true, current: scanned, total, sessionsSoFar: sessions, done, ...(error ? { error } : {}) });
    if (done) sendIndexingFinished();
  };
  populatePromise = Promise.resolve().then(async () => {
    let result;
    try {
      const config = startupConfig();
      let configInvalid = false;
      for (const [folder, meta] of getAllFolderMeta()) {
        if (parseFolderKey(folder).alias !== null || meta.fullIndexConfig == null || meta.fullIndexConfig === config) continue;
        configInvalid = true;
        await writer.invalidateFullIndex?.(folder);
      }
      for (const folder of pendingRepairFolders().filter(folder => parseFolderKey(folder).alias === null)) await writer.invalidateFullIndex?.(folder);
      const startup = startupSnapshot(force || configInvalid, configInvalid ? null : retryFolders);
      populateFull ||= startup.force;
      result = await scanFoldersViaWorker({ projectsDir: PROJECTS_DIR, folders: [], startup,
        onFolder: (msg, count) => {
          if (msg.rejected) warnRejectedCwd(msg.rejected.folder, msg.rejected.cwd);
          scanned = msg.current;
          total = msg.total;
          if (count > sessions) indexedProjects++;
          sessions = count;
          sendStatus(`Scanning projects (${scanned}/${total})…`, 'active');
          progress(false);
          notifyRendererProjectsChanged('scan');
        } });
      if (startup.config !== startupConfig()) {
        forcePopulateFollowup = true;
        result = { ok: false, error: 'Index configuration changed during population' };
      }
      if (result.ok) {
        if (setInitialScanComplete) await writer.setInitialScanComplete();
        const backoff = [30000, 120000, 600000][retryAttempt];
        populateRetry = result.deferredFolders?.length && backoff !== undefined ? { folders: result.deferredFolders,
          attempt: retryAttempt + 1, at: populateNow() + backoff } : null;
        sendStatus(populateFull ? `Indexed ${sessions} sessions across ${indexedProjects} projects` : 'Indexed session changes', 'done');
        setTimeout(() => sendStatus(''), 5000).unref?.();
        progress(true);
        notifyRendererProjectsChanged('scan');
        return result;
      }
    } catch (error) { result = { ok: false, error: error.message }; }
    const backoff = [30000, 120000, 600000][retryAttempt];
    populateRetry = { folders: !result.unknownFailure && result.failedFolders?.length ? [...new Set([...result.failedFolders, ...(result.deferredFolders || [])])] : null,
      attempt: retryAttempt + 1, at: backoff === undefined ? Infinity : populateNow() + backoff };
    const failed = result.failedFolders || [];
    const scope = failed.length ? ` for ${failed[0]}${failed.length > 1 ? ` (+${failed.length - 1})` : ''}` : '';
    sendStatus(`Scan failed${scope}: ${result.error}`, 'error');
    progress(true, result.error);
    return result;
  }).then(async result => {
    populatePromise = null;
    if (forcePopulateFollowup && !stopping) {
      forcePopulateFollowup = false;
      return populateCacheViaWorker({ force: true });
    }
    if (!stopping && populateRetry && Number.isFinite(populateRetry.at)) {
      populateRetryTimer = setTimeout(() => {
        populateRetryTimer = null;
        try { return populateCacheViaWorker({}, true).catch(error => log?.error('[session-cache] scan retry failed:', error)); }
        catch (error) { log?.error('[session-cache] scan retry failed:', error); }
      }, Math.max(0, populateRetry.at - populateNow()));
      populateRetryTimer.unref?.();
    }
    return result;
  });
  return populatePromise;
}

async function resolveSessionContinuations(sessionId, { chunkBytes = CONTINUATION_BYTE_BUDGET, getSessionLiveElsewhere } = {}) {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError('chunkBytes must be a positive integer');
  let diskEntries;
  const result = await resolveContinuations(sessionId, async id => {
    if (!validId(id)) return null;
    const row = getCachedSession?.(id);
    if (!row) {
      const { alias } = parseFolderKey(getCachedSession?.(sessionId)?.folder || '');
      if (alias === null) {
        const checked = getSessionLiveElsewhere ? await getSessionLiveElsewhere(id) : null;
        if (checked?.live) return { index: { ids: [] } };
        for (const [key, session] of activeSessions || []) {
          if (session && !session.exited && !session.host && !session.isPlainTerminal
            && String(session.realSessionId || key).toLowerCase() === id.toLowerCase()) return { index: { ids: [] } };
        }
        if (getSessionLiveElsewhere) {
          if (!checked?.known) return null;
          if (checked.live !== null) return null;
        }
      }
      const root = alias === null ? PROJECTS_DIR : remoteRoots.get(alias);
      diskEntries ||= fs.promises.readdir(root, { recursive: true, withFileTypes: true });
      const entries = await diskEntries;
      if (entries.some(entry => entry.isFile() && entry.name.toLowerCase() === id.toLowerCase() + '.jsonl')) return { waitingForIndex: true };
      return entries.some(entry => entry.isSymbolicLink()) ? null : { missing: true };
    }
    if (row.parentSessionId) return null;
    const file = resolveJsonlPath(resolveFolderDir(row.folder), { ...row, folder: '.' });
    const stat = fs.statSync(file, { bigint: true });
    let serialized = row.continuationIndex, index;
    try { index = JSON.parse(serialized); } catch {}
    const cached = continuationFiles.get(file);
    if (index?.format !== 3 || !index.complete || index.bytes !== Number(stat.size)
      || !(matchesContinuationStamp(index.stamp, stat)
        || (cached?.serialized === serialized && sameContinuationStamp(cached, stat)))) {
      const scanned = await scanContinuationFile(file, id, serialized, chunkBytes);
      if (!scanned) return null;
      serialized = scanned.serialized;
      index = JSON.parse(serialized);
      await writer.setCachedContinuationIndex(id, serialized);
    }
    return { index, modified: getCachedSession(id)?.modified || row.modified };
  });
  if (!result.candidates.length) return result;
  try {
    const cachedRows = getAllCached();
    const { localDescriptors, localJobs } = localBackgroundState();
    const conversations = conversationGroups(cachedRows, localDescriptors, localJobs, undefined,
      { projectsDir: PROJECTS_DIR, folderMeta: getAllFolderMeta(), activeSessions,
        initialScanComplete: isInitialScanComplete?.() === true });
    const metaMap = getAllMeta(true);
    result.candidates = result.candidates.map(candidate => {
      const row = getCachedSession(candidate.sessionId);
      const group = conversations.get(candidate.sessionId.toLowerCase());
      const meta = conversationMeta(group ? [...group.partIds] : [candidate.sessionId], metaMap, group?.rootId || candidate.sessionId);
      return { ...candidate, title: cleanDisplayName(meta.name || row?.customTitle || row?.aiTitle || row?.summary || '').slice(0, 200) || null,
        messageCount: row?.messageCount };
    });
  } catch (err) {
    log?.warn?.('[session-cache] continuation enrichment failed:', err.message);
    result.candidates = result.candidates.map(candidate => ({ ...candidate, title: null }));
  }
  return result;
}

module.exports = { shutdownProducers,
  getProjectsProjection,
  prepareContinuationRefresh,
  applyContinuationRefresh,
  continuationRefreshScope,
  getRetainedFolder,
  reconcileCacheFromFilesystemAsync,
  writeScannedFolder, writeScannedFolderPartial,
  resolveSessionContinuations,
  resumesPersistedContinuation,
  applyProjectsWorkerEffects,
  resetProjectsWorkerRetainedRows,
  getProjectsWorkerRetainedRows,
  init,
  readSessionFile,
  readFolderFromFilesystem,
  refreshFolder,
  dropFolderRows,
  releaseLiveSession,
  reconcileCacheFromFilesystem,
  buildProjectsFromCache,
  conversationMemberIds,
  backfillEntrypoints,
  backfillCustomTitles,
  revealIfSdkSession,
  notifyRendererProjectsChanged,
  sendStatus,
  populateCacheViaWorker,
  isIndexingFinished,
  coldScanInFlight,
  scanFoldersViaWorker,
  reindexRepairedFolders,
  setRemoteRoots,
  getRemoteRoots,
  resolveFolderDir,
};
