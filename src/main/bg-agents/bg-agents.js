// see .ai/contexts/bg-agents.md
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  parseJobState, parseCliList, mergeRoster, dispatchArgs, parseDispatchOutput, stripShellNoise, JOB_ID_RE,
  dispatchRefusal, isHostedJob, SESSION_ID_RE, sessionIdFromLinkScanPath, sessionIdField,
} = require('./bg-agents-roster');
const { resolveProjectRoots, projectRootFromPattern, worktreeRootFromPattern } = require('../../../project-root');
const { classifyWorkerLiveness, liveWorkerIdentity, workerIdentityEnded, workerUnlisted, workerTimestamp } = require('./bg-worker-liveness');
const { createContinuationReader } = require('./bg-handoff');
const { encodeProjectPath } = require('../../../encode-project-path');

const DEFAULT_JOBS_DIR = path.join(os.homedir(), '.claude', 'jobs');
const FLUSH_MS = 250;
const MAX_JOBS = 200;
const LIST_TIMEOUT_MS = 20000;
const VERB_TIMEOUT_MS = 60000;
const VERBS = new Set(['stop', 'respawn', 'rm', 'transcript', 'dismiss', 'resume-background']);
const ROOT_CACHE_MAX = 500;
const ROOT_CONCURRENCY = 4;
const TRANSITIONAL_JOB_STATES = new Set(['starting', 'resuming', 'adopted', 'crashed']);

function stateReadFault(error) {
  return error instanceof SyntaxError ? 'unparsable' : error?.code === 'ENOENT' ? 'missing' : 'unreadable';
}

function stateFileFault(raw, job, id) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'unparsable';
  if (raw.id && raw.id !== id) return 'id-mismatch';
  if (raw.state === undefined) return 'no-state';
  if (!job?.state) return TRANSITIONAL_JOB_STATES.has(raw.state) ? 'transitional-state' : 'unknown-state';
  return null;

}

let jobsDir = DEFAULT_JOBS_DIR;
let homeDir = os.homedir();
let daemonRosterPath = path.join(path.dirname(DEFAULT_JOBS_DIR), 'daemon', 'roster.json');
let log = { info() {}, warn() {}, error() {}, debug() {} };
let runClaude = null;
let cliSessionState = null;
let makeIsOwnPid = () => () => false;
let isAttachedHere = () => false;
let resolveRoots = resolveProjectRoots;
let dispatchSettings = () => ({});
let resolveTranscriptPath = null;
let getSetting = () => null;
let setSetting = null;
let deleteSetting = null;
let listSettingKeys = () => [];
let carrySessionMeta = null;
const carryRuns = new Map();
const carriedKey = id => 'carriedBgCopy:' + id;
let dismissalWrites = Promise.resolve();
const failedStops = new Map();
const resumeOffers = new Map();
const resumePlanMemo = new Map();
const resumedJobs = new Map();
const resumedKey = id => 'resumedBgJob:' + id;
const invalidDismissals = new Set();
const dismissalKey = id => 'dismissedBgJob:' + id;
const jobRevision = job => Number.isFinite(job?.stateMtimeMs) ? JSON.stringify([sessionIdField(job.sessionId), job.stateMtimeMs]) : null;
const transcriptMemo = new Map();
const rootCache = new Map();
const rootPending = new Set();
const rootQueue = [];
let rootActive = 0;

let started = false;
let generation = 0;
let dirWatcher = null;
const jobWatchers = new Map();
const jobs = new Map();
let cliList = null;
let daemonReachable = false;
let roster = [];
let flushTimer = null;
let unsubscribeDescriptors = null;
const listeners = new Set();
const jobsListeners = new Set();
let jobsFlushTimer = null;
let jobsProjection = new Map();

function init(ctx) {
  stop();
  jobsDir = ctx.jobsDir || DEFAULT_JOBS_DIR;
  homeDir = ctx.homeDir || os.homedir();
  daemonRosterPath = ctx.daemonRosterPath || path.join(path.dirname(jobsDir), 'daemon', 'roster.json');
  log = ctx.log || log;
  runClaude = ctx.runClaude;
  cliSessionState = ctx.cliSessionState;
  makeIsOwnPid = ctx.makeIsOwnPid || (() => () => false);
  isAttachedHere = ctx.isAttachedHere || (() => false);
  resolveRoots = ctx.resolveProjectRoots || resolveProjectRoots;
  dispatchSettings = ctx.dispatchSettings || (() => ({}));
  resolveTranscriptPath = ctx.resolveTranscriptPath || null;
  getSetting = ctx.getSetting || (() => null);
  setSetting = ctx.setSetting || null;
  deleteSetting = ctx.deleteSetting || null;
  listSettingKeys = ctx.listSettingKeys || (() => []);
  carrySessionMeta = ctx.carrySessionMeta || null;
}

function onChange(listener) {
  listeners.add(listener);
  scheduleRebuild();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  };
}

function onJobsChanged(listener) {
  jobsListeners.add(listener);
  return () => { jobsListeners.delete(listener); };
}

function scheduleJobsChanged() {
  if (!started || !jobsListeners.size || jobsFlushTimer) return;
  jobsFlushTimer = setTimeout(() => {
    jobsFlushTimer = null;
    const next = new Map([...jobs].map(([id, job]) => [id, { state: job.state, name: job.name, nameSource: job.nameSource, sessionId: job.sessionId, transcriptPath: job.transcriptPath }]));
    const changed = next.size !== jobsProjection.size || [...next].some(([id, job]) => {
      const previous = jobsProjection.get(id);
      return !previous || ['state', 'name', 'nameSource', 'sessionId', 'transcriptPath'].some(field => previous[field] !== job[field]);
    });
    jobsProjection = next;
    if (changed) emitJobsChanged();
  }, FLUSH_MS);
  if (typeof jobsFlushTimer.unref === 'function') jobsFlushTimer.unref();
}

function emitJobsChanged() {
  for (const listener of jobsListeners) {
    try { listener(); } catch (err) { log.warn(`[bg-agents] jobs listener failed: ${err.message}`); }
  }
}

function getSnapshot() {
  return { roster, daemonReachable, cliAvailable: Array.isArray(cliList), cliEntryCount: cliList?.length || 0 };
}

function getCachedJobs() {
  return new Map(jobs);
}

function liveDescriptors() {
  return cliSessionState ? cliSessionState.readAllDescriptors() : [];
}

function emit() {
  const snapshot = getSnapshot();
  for (const listener of listeners) {
    try { listener(snapshot); } catch (err) { log.warn(`[bg-agents] listener failed: ${err.message}`); }
  }
}

function provisionalRoots(cwd) {
  return { projectRoot: projectRootFromPattern(cwd) || cwd, worktreeRoot: worktreeRootFromPattern(cwd) || cwd };
}

function rootsFor(cwd) {
  if (!cwd) return { projectRoot: null, worktreeRoot: null };
  return rootCache.get(cwd) || provisionalRoots(cwd);
}

function pumpRoots() {
  while (rootActive < ROOT_CONCURRENCY && rootQueue.length) {
    const cwd = rootQueue.shift();
    const gen = generation;
    rootActive++;
    Promise.resolve()
      .then(() => resolveRoots(cwd))
      .catch(() => null)
      .then((roots) => {
        if (gen !== generation) return;
        rootActive--;
        rootPending.delete(cwd);
        const value = roots && roots.projectRoot
          ? { projectRoot: roots.projectRoot, worktreeRoot: roots.worktreeRoot || roots.projectRoot }
          : { projectRoot: cwd, worktreeRoot: cwd };
        rootCache.set(cwd, value);
        while (rootCache.size > ROOT_CACHE_MAX) rootCache.delete(rootCache.keys().next().value);
        const shown = provisionalRoots(cwd);
        if (value.projectRoot !== shown.projectRoot || value.worktreeRoot !== shown.worktreeRoot) scheduleRebuild();
        pumpRoots();
      });
  }
}

function resolveMissingRoots(entries) {
  for (const e of entries) {
    if (!e.cwd || rootCache.has(e.cwd) || rootPending.has(e.cwd)) continue;
    rootPending.add(e.cwd);
    rootQueue.push(e.cwd);
  }
  pumpRoots();
}

function rebuild({ onlyIfChanged = false, workerSample: sample } = {}) {
  const previous = roster;
  let descriptors = [];
  let processesKnown = !!cliSessionState;
  try { descriptors = liveDescriptors(); } catch { processesKnown = false; }
  if (!sample) { try { sample = readWorkerSample(descriptors); } catch {} }
  const transcriptKeys = new Set();
  const resumePlanKeys = new Set();
  resumeOffers.clear();
  roster = mergeRoster({
    cli: daemonReachable ? cliList : null,
    jobs,
    descriptors,
    isOwnPid: makeIsOwnPid(),
    isAttachedHere, processesKnown, workerSample: sample,
  }).map(e => {
    const revision = jobRevision(e);
    const saved = e.id && getSetting(dismissalKey(e.id));
    const invalidKey = e.id + ':' + saved;
    if (saved && (revision !== saved || e.hasLiveProcess)) {
      if (!invalidDismissals.has(invalidKey)) {
        invalidDismissals.add(invalidKey);
        const remove = deleteSetting;
        dismissalWrites = dismissalWrites.catch(() => {}).then(() => remove?.(dismissalKey(e.id)));
        dismissalWrites.catch(err => log.warn('[bg-agents] cannot clear dismissal: ' + err.message));
      }
    }
    e.dismissed = !!(saved && revision === saved && processesKnown && !e.hasLiveProcess && !invalidDismissals.has(invalidKey));
    e.canDismiss = !!(revision && failedStops.get(e.id) === revision && processesKnown && !e.hasLiveProcess && !e.attachedHere);
    if (e.hasLiveProcess || failedStops.has(e.id) && failedStops.get(e.id) !== revision) failedStops.delete(e.id);
    const resumedAs = resumedJob(e.id);
    if (resumedAs) { e.resumedAs = resumedAs; e.detail = null; }
    else if (resumeEligible(e)) {
      resumePlanKeys.add(e.id);
      let memo = resumePlanMemo.get(e.id);
      if (!memo || memo.stateMtimeMs !== e.stateMtimeMs) {
        memo = { stateMtimeMs: e.stateMtimeMs, sessionId: e.sessionId?.toLowerCase(), plan: backgroundResumePlan(e.id) };
        resumePlanMemo.set(e.id, memo);
      }
      if (!memo.plan.error) {
        e.resume = { sessionId: memo.plan.sessionId, cwd: memo.plan.cwd };
        resumeOffers.set(e.id, e.resume);
      }
    }
    const key = JSON.stringify([e.sessionId, e.transcriptPath]);
    transcriptKeys.add(key);
    if (!transcriptMemo.has(key)) transcriptMemo.set(key, { sessionId: e.sessionId?.toLowerCase(), available: transcriptAvailable(e) });
    return { ...e, ...rootsFor(e.cwd), transcriptAvailable: transcriptMemo.get(key).available };
  });
  for (const key of transcriptMemo.keys()) if (!transcriptKeys.has(key)) transcriptMemo.delete(key);
  for (const key of resumePlanMemo.keys()) if (!resumePlanKeys.has(key)) resumePlanMemo.delete(key);
  if (onlyIfChanged && JSON.stringify(previous) === JSON.stringify(roster)) return;
  emit();
  resolveMissingRoots(roster);
}

function scheduleRebuild() {
  if (!started || !listeners.size || flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = null; rebuild({ onlyIfChanged: true }); }, FLUSH_MS);
  if (typeof flushTimer.unref === 'function') flushTimer.unref();
}

function invalidateTranscripts(sessionIds, { upsertOnly = false } = {}) {
  const ids = sessionIds && new Set(sessionIds.filter(id => typeof id === 'string').map(id => id.toLowerCase()));
  let changed = false;
  for (const [key, entry] of transcriptMemo) {
    if (ids && !ids.has(entry.sessionId)) continue;
    if (ids && upsertOnly && entry.available) continue;
    transcriptMemo.delete(key);
    changed = true;
  }
  for (const [key, entry] of resumePlanMemo) {
    if (ids && !ids.has(entry.sessionId)) continue;
    resumePlanMemo.delete(key);
    changed = true;
  }
  if (changed) scheduleRebuild();
}

function readJob(id, record) {
  if (record && jobs.get(id)?.stateMtimeMs > record.stateMtimeMs) return;
  let text;
  let stateMtimeMs;
  try {
    const file = path.join(jobsDir, id, 'state.json');
    text = record?.text ?? fs.readFileSync(file, 'utf8');
    stateMtimeMs = record ? record.stateMtimeMs : fs.statSync(file).mtimeMs;
  } catch {}
  const job = parseJobState(text);
  if (job) { jobs.set(id, { ...job, stateMtimeMs }); scheduleJobsChanged(); carryCopiedSession(id, job); }
  else {
    const previous = jobs.get(id);
    if (previous) jobs.set(id, { ...previous, stateMtimeMs: null, taskEvidence: { valid: false, at: null, tasks: [], inFlight: null, terminal: false } });
    log.debug(`[bg-agents] ${id}/state.json unreadable, retaining lifecycle with degraded activity`);
  }
}

// see .ai/contexts/bg-agents.md ("Sessions copied by the daemon (#1460)")
function copySource(id, sessionId) {
  return [...jobs].find(([otherId, other]) => otherId !== id && other.sessionId?.toLowerCase() === sessionId && other.copiedFromSessionId) || null;
}

function copyCycle(id, job) {
  const seen = new Set([job.sessionId?.toLowerCase()]);
  for (let parent = copySource(id, job.copiedFromSessionId); parent; parent = copySource(parent[0], parent[1].copiedFromSessionId)) {
    const sessionId = parent[1].sessionId.toLowerCase();
    if (seen.has(sessionId)) return true;
    seen.add(sessionId);
  }
  return false;
}

function carryCopiedSession(id, job) {
  const from = job.copiedFromSessionId, to = job.sessionId?.toLowerCase();
  if (!carrySessionMeta || !from || !to || from === to) return Promise.resolve();
  const key = from + '>' + to;
  if (carryRuns.has(key)) return carryRuns.get(key);
  const done = getSetting(carriedKey(id));
  if (done?.from === from && done?.to === to) {
    carryRuns.set(key, Promise.resolve());
    return carryRuns.get(key);
  }
  const carry = carrySessionMeta, save = setSetting, gen = generation;
  const run = Promise.resolve().then(() => {
    if (copyCycle(id, job)) throw new Error('the copies of ' + to + ' form a cycle');
    const parent = copySource(id, from);
    return parent && carryCopiedSession(parent[0], parent[1]);
  }).then(() => carry(from, to)).then(() => {
    if (save) {
      dismissalWrites = dismissalWrites.catch(() => {}).then(() => save(carriedKey(id), { from, to }));
      dismissalWrites.catch(error => log.warn('[bg-agents] cannot record carried metadata: ' + error.message));
    }
    if (gen === generation && started) emitJobsChanged();
  });
  run.catch(error => {
    if (carryRuns.get(key) === run) carryRuns.delete(key);
    log.warn('[bg-agents] cannot carry metadata of ' + from + ' to ' + to + ': ' + error.message);
  });
  carryRuns.set(key, run);
  return run;
}

function watchJob(id) {
  if (!started || jobWatchers.has(id)) return;
  readJob(id);
  try {
    const watcher = fs.watch(path.join(jobsDir, id), (_eventType, filename) => {
      if (filename && filename !== 'state.json') return;
      readJob(id);
      scheduleRebuild();
    });
    watcher.on('error', () => { try { watcher.close(); } catch {} jobWatchers.delete(id); });
    jobWatchers.set(id, watcher);
  } catch (err) {
    log.debug(`[bg-agents] cannot watch ${id}: ${err.message}`);
  }
}

function syncJobWatchers() {
  if (!started) return;
  let names;
  try { names = fs.readdirSync(jobsDir); } catch { names = []; }
  const ids = names.filter(n => JOB_ID_RE.test(n)).sort().slice(0, MAX_JOBS);
  const wanted = new Set(ids);
  for (const [id, watcher] of jobWatchers) {
    if (wanted.has(id)) continue;
    try { watcher.close(); } catch {}
    jobWatchers.delete(id);
    jobs.delete(id);
  }
  for (const id of ids) watchJob(id);
  scheduleJobsChanged();
  scheduleRebuild();
}

function start() {
  if (started) return true;
  started = true;
  try {
    dirWatcher = fs.watch(jobsDir, (eventType) => { if (eventType !== 'change') syncJobWatchers(); });
    dirWatcher.on('error', (err) => { log.warn(`[bg-agents] jobs watcher error: ${err.message}`); });
  } catch (err) {
    dirWatcher = null;
    log.debug(`[bg-agents] cannot watch ${jobsDir}: ${err.message}`);
  }
  syncJobWatchers();
  if (cliSessionState) {
    unsubscribeDescriptors = cliSessionState.onDescriptorsChanged(scheduleRebuild);
    try { cliSessionState.ensureWatching(); } catch {}
  }
  return true;
}

function stop() {
  started = false;
  generation++;
  if (dirWatcher) { try { dirWatcher.close(); } catch {} dirWatcher = null; }
  for (const watcher of jobWatchers.values()) { try { watcher.close(); } catch {} }
  jobWatchers.clear();
  jobs.clear();
  failedStops.clear();
  resumeOffers.clear();
  resumePlanMemo.clear();
  resumedJobs.clear();
  carryRuns.clear();
  invalidDismissals.clear();
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (jobsFlushTimer) { clearTimeout(jobsFlushTimer); jobsFlushTimer = null; }
  if (unsubscribeDescriptors) { unsubscribeDescriptors(); unsubscribeDescriptors = null; }
  listeners.clear();
  jobsListeners.clear();
  jobsProjection.clear();
  cliList = null;
  daemonReachable = false;
  roster = [];
  transcriptMemo.clear();
  rootCache.clear();
  rootPending.clear();
  rootQueue.length = 0;
  rootActive = 0;
}

async function run(argv, opts) {
  if (typeof runClaude !== 'function') return { code: null, stdout: '', stderr: 'claude runner not configured', notStarted: true };
  try {
    return await runClaude(argv, opts);
  } catch (err) {
    return { code: null, stdout: '', stderr: err && err.message ? err.message : String(err) };
  }
}

async function reconcile() {
  const gen = generation;
  const result = await run(['agents', '--json', '--all'], { cwd: homeDir, timeout: LIST_TIMEOUT_MS });
  if (gen !== generation || !started) return getSnapshot();
  const list = result.code === 0 ? parseCliList(result.stdout) : null;
  transcriptMemo.clear();
  resumePlanMemo.clear();
  if (list) {
    cliList = list;
    daemonReachable = true;
    syncJobWatchers();
  } else {
    cliList = null;
    daemonReachable = false;
    log.debug(`[bg-agents] claude agents --json failed: code=${result.code} ${String(result.stderr).trim().slice(0, 200)}`);
  }
  for (const id of jobs.keys()) readJob(id);
  let sample;
  try { sample = await workerSample(); } catch {}
  if (gen !== generation || !started) return getSnapshot();
  rebuild({ workerSample: sample });
  await sweepDismissedJobs();
  return getSnapshot();
}

function jobCwd(id) {
  if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8'));
    return typeof raw?.cwd === 'string' && raw.cwd ? raw.cwd : null;
  } catch { return null; }
}

function cwdFor(id) {
  const entry = roster.find(e => e.id === id);
  if (entry && entry.cwd && fs.existsSync(entry.cwd)) return entry.cwd;
  return homeDir;
}

function transcriptAvailable(entry) {
  try {
    if (!entry || !entry.sessionId) return false;
    if (resolveTranscriptPath) {
      const file = resolveTranscriptPath(entry.sessionId);
      return !!file && !!fs.statSync(file, { throwIfNoEntry: false })?.isFile();
    }
    return !!entry.transcriptPath && !!fs.statSync(entry.transcriptPath, { throwIfNoEntry: false })?.isFile();
  } catch { return false; }
}

function readWorkerSample(descriptors = liveDescriptors()) {
  const processEvidence = { ...cliSessionState?.readWorkerProcessEvidence?.() };
  let daemonRoster = null;
  try {
    const raw = JSON.parse(fs.readFileSync(daemonRosterPath, 'utf8'));
    daemonRoster = { proto: raw.proto, updatedAt: raw.updatedAt, supervisorPid: raw.supervisorPid,
      workers: raw.workers && typeof raw.workers === 'object' && !Array.isArray(raw.workers)
        ? Object.fromEntries(Object.entries(raw.workers).map(([key, worker]) => [key, { pid: worker?.pid, procStart: worker?.procStart }])) : null };
  } catch {}
  return { ...processEvidence, roster: daemonRoster, descriptors,
    bootTime: Date.now() - os.uptime() * 1000, sampledAt: Date.now() };
}

async function workerSample(force = false) {
  const gen = generation;
  let refreshFailed = false;
  try { await cliSessionState?.refreshProcessTable?.({ force }); } catch { refreshFailed = true; }
  if (gen !== generation) return {};
  const sample = readWorkerSample();
  if (refreshFailed) sample.processTableFresh = false;
  return sample;
}

function unchangedWorkerJob(job) {
  let latest;
  try { latest = parseJobState(fs.readFileSync(path.join(jobsDir, job.id, 'state.json'), 'utf8')); } catch {}
  return !!latest && ['state', 'daemonShort', 'updatedAt'].every(field => latest[field] === job[field])
    && (!latest.sessionId || latest.sessionId === job.sessionId);
}

async function workerEvidence(job, allStates = false, { previousWorker, fresh = false } = {}) {
  if (!allStates && !['running', 'working', 'blocked'].includes(job.state)) return {};
  const gen = generation;
  const first = await workerSample(fresh);
  if (gen !== generation) return { liveness: 'unknown' };
  const evidence = classifyWorkerLiveness(job, first);
  if (evidence === 'live') return { liveness: 'live', workerIdentity: liveWorkerIdentity(job, first) };
  if (evidence === 'dead' || workerIdentityEnded(job, previousWorker, first)) {
    return { liveness: unchangedWorkerJob(job) ? 'dead' : 'unknown' };
  }
  if (fresh || !first.processTableFresh || !first.roster
    || !Number.isInteger(first.roster.supervisorPid) || first.roster.supervisorPid <= 0
    || typeof first.tableEntry !== 'function' || first.tableEntry(first.roster.supervisorPid)
    || !(workerTimestamp(first.roster.updatedAt) >= workerTimestamp(job.updatedAt))) {
    return { liveness: evidence, ...(workerUnlisted(job, first) && unchangedWorkerJob(job) ? { unlisted: true } : {}) };
  }
  for (let round = 0, wait = 1000; round < 2 && wait > 0; round++) {
    await new Promise(resolve => setTimeout(resolve, wait));
    if (gen !== generation) return { liveness: 'unknown' };
    wait = Math.min(1000, first.observedAt + 1000 - Date.now());
  }
  const confirmed = classifyWorkerLiveness(job, first, await workerSample(true));
  return { liveness: gen !== generation || confirmed === 'dead' && !unchangedWorkerJob(job) ? 'unknown' : confirmed };
}

async function conversationCheck(id, { workerLiveness = true, previousWorker, freshWorker = false } = {}) {
  if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return { known: false, reason: 'invalid background session id' };
  const gen = generation;
  let job, resumeSessionId, raw;
  try {
    const text = fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8');
    job = parseJobState(text);
    try { raw = JSON.parse(text); } catch {}
    if (job?.state) {
      const target = raw.resumeSessionId;
      if (typeof target === 'string' && SESSION_ID_RE.test(target)) resumeSessionId = target.toLowerCase();
    }
  } catch (err) {
    return { known: false, reason: `cannot read job ${id}: ${err.message}`, stateFile: stateReadFault(err) };
  }
  if (!job || !job.state) return { known: false, reason: `job ${id} has an unknown or unreadable state`, stateFile: stateFileFault(raw, job, id) };
  const entry = roster.find(e => e.id === id);
  const sessionIds = [...new Set([job.sessionId, job.bridgeSessionId, entry && entry.sessionId]
    .filter(Boolean))];
  if (!sessionIds.length) return { known: false, reason: `job ${id} does not name its conversation` };
  const identified = { ...job, id, sessionId: job.sessionId || entry?.sessionId };
  const { liveness: evidence, workerIdentity, unlisted } = workerLiveness
    ? await workerEvidence(identified, workerLiveness === 'all', { previousWorker, fresh: freshWorker }) : {};
  if (gen !== generation) return { known: false, reason: 'background agent service changed while checking the worker' };
  return { known: true, sessionIds, state: job.state, workerLiveness: evidence, workerIdentity, ...(unlisted ? { workerUnlisted: true } : {}),
    continuationSessionIds: [...new Set([...sessionIds.filter(sid => SESSION_ID_RE.test(sid)), resumeSessionId].filter(Boolean))],
    hosted: isHostedJob(identified, liveDescriptors(), evidence) };
}

async function continuationJobCheck(sessionId, { excludeJobId, workerLiveness = new Map(), previousWorkers = new Map(), stoppedJobIds = new Set() } = {}) {
  const pending = [sessionId], seen = new Set(), owners = new Map();
  const evidence = new Map(workerLiveness);
  const unknownJobs = [];
  let uncertain = null;
  // see .ai/contexts/bg-agents.md ("Continuations already hosted")
  const unknown = reason => ({ known: false, reason, ...(owners.size ? { jobs: [...owners.values()] } : {}),
    ...(unknownJobs.length ? { unknownJobs } : {}) });
  while (pending.length) {
    const id = pending.shift().toLowerCase();
    if (seen.has(id)) continue;
    if (seen.size >= 64) return unknown('too many conversation continuations');
    seen.add(id);
    if (id !== sessionId.toLowerCase()) {
      let names;
      try { names = fs.readdirSync(jobsDir); }
      catch (err) { if (err.code !== 'ENOENT') return unknown('cannot read background jobs'); names = []; }
      for (const jobId of names.filter(name => JOB_ID_RE.test(name) && name !== excludeJobId)) {
        let job;
        try { job = parseJobState(fs.readFileSync(path.join(jobsDir, jobId, 'state.json'), 'utf8')); } catch {}
        const sid = job?.sessionId || roster.find(entry => entry.id === jobId)?.sessionId;
        if (sid?.toLowerCase() !== id) continue;
        if (['stopped', 'failed'].includes(job?.state) && !stoppedJobIds.has(jobId)) continue;
        const candidate = { ...job, id: jobId, sessionId: sid };
        const { liveness } = await workerEvidence(candidate, true, { previousWorker: previousWorkers.get(jobId), fresh: previousWorkers.has(jobId) });
        if (liveness === 'live' && stoppedJobIds.has(jobId)) return unknown('worker for stopped job ' + jobId + ' is live again');
        if (['stopped', 'failed'].includes(job?.state)) continue;
        if (liveness === 'live' && isHostedJob(candidate, liveDescriptors(), liveness)) owners.set(jobId, { id: jobId, state: job?.state, sessionId: id });
        if (liveness !== 'live' && liveness !== 'dead') {
          unknownJobs.push({ id: jobId, name: job?.name || roster.find(entry => entry.id === jobId)?.name || '', sessionId: id, state: job?.state });
          uncertain ??= 'worker liveness unknown for continuation job ' + jobId;
          continue;
        }
        evidence.set(jobId, liveness);
      }
      const owner = liveJobCheck(id, { workerLiveness: evidence, excludeJobId,
        excludeJobIds: new Set(unknownJobs.map(job => job.id)) });
      if (!owner.known) uncertain ??= owner.reason;
      if (owner.job) owners.set(owner.job.id, { ...owner.job, sessionId: id });
    }
    const file = resolveTranscriptPath?.(id);
    if (!file) continue;
    try { fs.statSync(file); }
    catch (err) { if (err.code === 'ENOENT') continue; return unknown('cannot read continuation transcript for ' + id); }
    const ids = await createContinuationReader(file, id)();
    if (!ids) return unknown('cannot read conversation continuations for ' + id);
    pending.push(...ids);
  }
  if (uncertain) return unknown(uncertain);
  if (owners.size > 1) return unknown('multiple live continuation jobs; check the Agents view');
  return { known: true, job: owners.values().next().value || null };
}

function findRestoreJob(sessionId, attachJobId, { ignoreUnrelatedInvalid = false, findNewer = false, restoreScan } = {}) {
  if (restoreScan && restoreScan.jobsDir !== jobsDir) {
    restoreScan.jobsDir = jobsDir;
    restoreScan.records.clear();
    delete restoreScan.names;
  }
  const same = value => typeof value === 'string' && value.toLowerCase() === sessionId.toLowerCase();
  const listed = id => roster.find(e => e.kind === 'background' && e.id === id) || null;
  const identity = (raw, id) => [raw?.sessionId, raw?.resumeSessionId,
    sessionIdFromLinkScanPath(raw?.linkScanPath), listed(id)?.sessionId].filter(value => typeof value === 'string' && value);
  const read = id => {
    let record = restoreScan?.records.get(id);
    if (!record) {
      try {
        const text = fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8');
        record = { text, raw: JSON.parse(text), job: parseJobState(text),
          stateMtimeMs: fs.statSync(path.join(jobsDir, id, 'state.json')).mtimeMs };
        record.stateFile = stateFileFault(record.raw, record.job, id);
      } catch (error) { record = { error, stateFile: stateReadFault(error) }; }
      if (!record.stateFile) restoreScan?.records.set(id, record);
    }
    if (record.error) throw Object.assign(new Error(record.error.message), { stateFile: record.stateFile });
    const { raw, job } = record;
    if (ignoreUnrelatedInvalid && !identity(raw, id).length) throw new Error(`job ${id} does not name its conversation; Switchboard uses the session id the Agents view last listed for that job; if Switchboard has no such list yet, a record that does not name its conversation refuses — open the Agents view, then retry`);
    if (record.stateFile) throw Object.assign(new Error(`job ${id} has an unknown or unreadable state`), { stateFile: record.stateFile });
    const rawTarget = raw.resumeSessionId ?? raw.sessionId;
    const resumeTarget = typeof rawTarget === 'string' && SESSION_ID_RE.test(rawTarget) ? rawTarget.toLowerCase() : null;
    const ownSessionId = sessionIdFromLinkScanPath(raw.linkScanPath) || sessionIdField(raw.sessionId);
    return { job: { ...job, id, resumeTarget }, ownSessionId, matches: ignoreUnrelatedInvalid ? identity(raw, id).some(same) : same(raw.sessionId) || same(raw.resumeSessionId) || same(job.sessionId) };
  };
  try {
    if (typeof attachJobId === 'string' && JOB_ID_RE.test(attachJobId)) {
      try {
        if (!fs.statSync(jobsDir).isDirectory()) throw new Error('background jobs path is not a directory');
        fs.statSync(path.join(jobsDir, attachJobId));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        return { known: false, missing: true, reason: `no background job record for ${sessionId}` };
      }
      const record = read(attachJobId);
      if (record.matches && findNewer) {
        let newer;
        try {
          const names = restoreScan ? (restoreScan.names ??= fs.readdirSync(jobsDir)) : fs.readdirSync(jobsDir);
          for (const id of names.filter(id => JOB_ID_RE.test(id) && id !== attachJobId)) {
            try {
              const candidate = read(id);
              if (same(candidate.ownSessionId) && workerTimestamp(candidate.job.updatedAt) > workerTimestamp(record.job.updatedAt)
                && (!newer || workerTimestamp(candidate.job.updatedAt) > workerTimestamp(newer.updatedAt))) newer = candidate.job;
            } catch {}
          }
        } catch {}
        if (newer) return { known: true, job: record.job, supersededBy: newer.id };
      }
      return record.matches ? { known: true, job: record.job }
        : { known: false, reason: `job ${attachJobId} does not match saved session ${sessionId}` };
    }
    const matches = [];
    let unreadable = false;
    let names;
    try { names = fs.readdirSync(jobsDir); } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      names = [];
    }
    for (const id of names.filter(id => JOB_ID_RE.test(id)).sort()) {
      try {
        const record = read(id);
        if (record.matches) matches.push(record.job);
      } catch (err) {
        let raw, parsed = false;
        try { raw = JSON.parse(fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8')); parsed = true; } catch {}
        if (ignoreUnrelatedInvalid) {
          if (parsed) {
            const ids = identity(raw, id);
            if (!ids.length || ids.some(same)) throw err;
            continue;
          }
        } else if (same(raw?.sessionId) || same(raw?.resumeSessionId)) throw err;
        unreadable = true;
      }
    }
    if (!matches.length && unreadable) return { known: false, reason: ignoreUnrelatedInvalid ? 'a background job record could not be read' : `cannot identify background job for ${sessionId}: unreadable job records` };
    if (matches.length !== 1) return { known: false, reason: matches.length
      ? `multiple background job records for ${sessionId}: ${matches.map(job => job.id).join(', ')}`
      : `no background job record for ${sessionId}`, ...(!matches.length ? { missing: true } : {}) };
    return { known: true, job: matches[0] };
  } catch (err) {
    return { known: false, reason: `cannot identify background job for ${sessionId}: ${err.message}`, ...(err.stateFile ? { stateFile: err.stateFile } : {}) };

  }
}

function backgroundResumePlan(id, record) {
  try {
    const text = record?.text ?? fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8');
    const raw = record?.raw ?? JSON.parse(text), job = record?.job ?? parseJobState(text);
    if (stateFileFault(raw, job, id) || !SESSION_ID_RE.test(job?.sessionId || '')) {
      return { error: 'The job no longer identifies a valid conversation. Retry Respawn.' };
    }
    if (typeof raw.cwd !== 'string' || !path.isAbsolute(raw.cwd) || !fs.statSync(raw.cwd, { throwIfNoEntry: false })?.isDirectory()) {
      return { error: 'The job project directory does not exist or is not a directory.' };
    }
    const candidates = [job.transcriptPath];
    try { candidates.push(resolveTranscriptPath?.(job.sessionId)); } catch {}
    candidates.push(path.join(homeDir, '.claude', 'projects', encodeProjectPath(raw.cwd), job.sessionId + '.jsonl'));
    if (!candidates.some(file => {
      if (!file || sessionIdFromLinkScanPath(file) !== job.sessionId) return false;
      try { return fs.statSync(file, { throwIfNoEntry: false })?.isFile(); } catch { return false; }
    })) return { error: 'This job\'s transcript is missing or unreadable. Resume in background is unavailable.' };
    const args = ['--bg', '--resume', job.sessionId];
    const flags = Array.isArray(raw.respawnFlags) ? raw.respawnFlags : [];
    for (const flag of ['--name', '--permission-mode', '--model']) {
      const index = flags.indexOf(flag);
      let value = index >= 0 ? flags[index + 1] : flags.find(value => typeof value === 'string' && value.startsWith(flag + '='))?.slice(flag.length + 1);
      if (flag === '--name' && raw.nameSource === 'collision' && typeof value === 'string') value = value.replace(/ \(\d+\)$/, '').trim();
      if (typeof value === 'string' && value && !value.startsWith('-') && !value.includes('\0')) args.push(flag, value);
    }
    return { sessionId: job.sessionId, cwd: raw.cwd, args };
  } catch { return { error: 'The background job could not be read. Retry Respawn.' }; }
}

function resumedJob(id) {
  const saved = resumedJobs.get(id) || getSetting(resumedKey(id)) || copiedSuccessor(id);
  if (!saved || !JOB_ID_RE.test(saved.id || '')) return null;
  const target = roster.find(entry => entry.id === saved.id) || jobs.get(saved.id);
  return { id: saved.id, name: target?.name || saved.name || null };
}

function copiedSuccessor(id) {
  const sessionId = jobs.get(id)?.sessionId?.toLowerCase();
  if (!sessionId) return null;
  const copies = [...jobs].filter(([otherId, job]) => otherId !== id && job.copiedFromSessionId === sessionId
    && job.sessionId?.toLowerCase() !== sessionId);
  if (copies.length > 1 && copies.some(([, job]) => !Number.isFinite(workerTimestamp(job.createdAt)))) return null;
  const newest = copies.reduce((best, copy) => !best || workerTimestamp(copy[1].createdAt) > workerTimestamp(best[1].createdAt) ? copy : best, null);
  return newest && { id: newest[0] };
}

function resumeEligible(entry) {
  return entry?.kind === 'background' && ['failed', 'stopped', 'done'].includes(entry.state)
    && entry.processesKnown && !entry.hasLiveProcess && !entry.hosted && !entry.attachedHere;
}

async function backgroundResumeOffer(id, { restoreScan } = {}) {
  if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return {};
  const gen = generation;
  const sample = await workerSample(true);
  if (gen !== generation) return {};
  const record = restoreScan?.jobsDir === jobsDir && Date.now() < restoreScan.expiresAt
    ? restoreScan.records.get(id) : undefined;
  readJob(id, record);
  resumePlanMemo.delete(id);
  if (record && jobs.get(id)?.stateMtimeMs === record.stateMtimeMs) resumePlanMemo.set(id, { stateMtimeMs: record.stateMtimeMs,
    sessionId: record.job.sessionId?.toLowerCase(), plan: backgroundResumePlan(id, record) });
  rebuild({ workerSample: sample });
  const entry = roster.find(entry => entry.id === id);
  if (entry?.resumedAs) return { resumedAs: entry.resumedAs };
  if (!resumeEligible(entry)) return {};
  const plan = resumePlanMemo.get(id)?.plan ?? backgroundResumePlan(id);
  return { code: 'background-resume-available', ...(plan.error ? { resumeError: plan.error } : { resume: entry.resume }) };
}

async function runVerb(verb, id, { confirmResumed = false, sessionId: offeredSessionId } = {}) {
  if (!VERBS.has(verb)) return { ok: false, refused: true, error: `unknown verb: ${String(verb)}` };
  if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return { ok: false, refused: true, error: 'invalid background session id' };
  const gen = generation;
  if (verb === 'dismiss') return dismissJob(id);
  const resumedAs = resumedJob(id);
  if (resumedAs && (verb === 'resume-background' || verb === 'respawn' && !confirmResumed)) {
    return { ok: false, refused: true, code: 'already-resumed', resumedAs,
      error: 'Resumed as ' + (resumedAs.name ? resumedAs.name + ' (' + resumedAs.id + ')' : resumedAs.id) + '. Respawning again may create another copy.' };
  }
  if (verb === 'transcript') {
    readJob(id);
    const entry = roster.find(e => e.id === id) || backgroundTranscriptEntry(id);
    return transcriptAvailable(entry) ? { ok: true, sessionId: entry.sessionId }
      : { ok: false, error: 'transcript does not exist or is not available yet' };
  }
  const live = roster.find(e => e.kind === 'background' && e.id === id);
  let fresh;
  try { fresh = parseJobState(fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8')); } catch {}
  const job = { ...live, ...fresh, id, state: fresh?.state || live?.state,
    sessionId: fresh?.sessionId || live?.sessionId };
  const { liveness: evidence } = verb === 'stop' ? {} : await workerEvidence(job);
  if (gen !== generation) return { ok: false, refused: true, error: 'background agent service changed while checking the worker; retry the action' };
  if (verb !== 'stop' && job.state === 'running' && evidence === 'unknown') {
    return { ok: false, refused: true, error: `cannot tell whether job ${id}'s worker is running — not ${verb === 'rm' ? 'deleted' : 'respawned'}` };
  }
  if (verb !== 'stop' && isHostedJob(job, liveDescriptors(), evidence)) {
    return { ok: false, refused: true, error: `cannot ${verb === 'rm' ? 'delete' : verb} a ${fresh?.state || live?.state || 'hosted'} session; stop it first` };
  }
  if (verb === 'resume-background') {
    const offered = resumeOffers.get(id);
    const offer = await backgroundResumeOffer(id);
    const plan = backgroundResumePlan(id);
    if (offeredSessionId !== undefined && !plan.error && sessionIdField(offeredSessionId) !== plan.sessionId) {
      return { ok: false, refused: true, error: 'The job conversation changed since Resume was offered. Reopen the resume dialog.' };
    }
    if (!offer.resume || plan.error || offered && (plan.sessionId !== offered.sessionId || plan.cwd !== offered.cwd)) {
      return { ok: false, refused: true, error: plan.error || 'The job changed or has no background resume offer. Retry Respawn.' };
    }
    if (!setSetting) return { ok: false, refused: true, error: 'Background resume requires durable settings.' };
    const refusal = dispatchRefusal(dispatchSettings(plan.cwd) || {});
    if (refusal) return { ok: false, refused: true, error: refusal };
    resumeOffers.delete(id);
    const result = await run(plan.args, { cwd: plan.cwd, timeout: VERB_TIMEOUT_MS, env: { LC_ALL: 'C' } });
    if (gen !== generation) return { ok: false, error: 'background agent service changed; check the Agents view' };
    if (result.code !== 0) return { ok: false, error: stripShellNoise(result.stderr) || 'Background resume result is unknown. Check the Agents view before retrying.' };
    const newId = parseDispatchOutput(result.stdout);
    if (!newId) return { ok: false, error: 'Background resume returned no job ID. Check the Agents view before retrying.' };
    const record = { id: newId };
    resumedJobs.set(id, record);
    try {
      const save = setSetting;
      dismissalWrites = dismissalWrites.catch(() => {}).then(() => save(resumedKey(id), record));
      await dismissalWrites;
    } catch (error) {
      return { ok: false, error: 'Started job ' + newId + ' but could not save the resume record: ' + error.message };
    }
    await reconcile();
    return { ok: true, id: newId };
  }
  resumeOffers.delete(id);
  const result = await run([verb, id], { cwd: verb === 'rm' ? homeDir : cwdFor(id), timeout: VERB_TIMEOUT_MS, env: { LC_ALL: 'C' } });
  const ok = result.code === 0;
  const error = ok ? null : (stripShellNoise(result.stderr) || `claude ${verb} exited with ${result.code}`);
  if (gen !== generation) return { ok: false, error: 'background agent service changed; retry the action' };
  if (verb === 'stop') {
    readJob(id);
    if (!ok) failedStops.set(id, jobRevision(jobs.get(id)));
    else failedStops.delete(id);
  }
  await reconcile();
  if (verb === 'respawn' && !ok) {
    const offer = await backgroundResumeOffer(id);
    return { ok: false, ...(result.notStarted === true ? { notStarted: true } : {}), outcomeUncertain: result.code == null && !result.notStarted, error: error + (offer.resumeError ? '. ' + offer.resumeError : ''), ...offer };
  }
  return ok ? { ok: true } : { ok: false, error };
}

async function dismissJob(id) {
  const gen = generation;
  let sample;
  try { sample = await workerSample(); } catch {}
  if (gen !== generation) return { ok: false, error: 'background agent service changed; retry the action' };
  readJob(id);
  rebuild({ workerSample: sample });
  const entry = roster.find(e => e.id === id);
  if (!entry?.canDismiss || !setSetting) return { ok: false, error: 'Dismiss requires a failed Stop and no live process with a readable job state.' };
  const revision = jobRevision(entry);
  try {
    const save = setSetting;
    dismissalWrites = dismissalWrites.catch(() => {}).then(() => save(dismissalKey(id), revision));
    await dismissalWrites;
  } catch (err) { return { ok: false, error: 'Could not save dismissal: ' + err.message }; }
  if (gen !== generation) return { ok: false, error: 'background agent service changed; retry the action' };
  invalidDismissals.delete(id + ':' + revision);
  readJob(id);
  rebuild();
  return { ok: true };
}

async function sweepDismissedJobs() {
  if (!deleteSetting) return;
  let names;
  try { names = fs.readdirSync(jobsDir); }
  catch (error) { if (error.code !== 'ENOENT') return; names = []; }
  const present = new Set([...names, ...roster.map(entry => entry.id)]);
  const remove = deleteSetting;
  const keys = listSettingKeys('dismissedBgJob:').filter(key => !present.has(key.slice('dismissedBgJob:'.length)));
  for (const key of listSettingKeys('carriedBgCopy:')) if (!present.has(key.slice('carriedBgCopy:'.length))) keys.push(key);
  for (const key of listSettingKeys('resumedBgJob:')) {
    const record = getSetting(key);
    if (!present.has(key.slice('resumedBgJob:'.length)) || !present.has(record?.id)) {
      keys.push(key);
      resumedJobs.delete(key.slice('resumedBgJob:'.length));
    }
  }
  for (const key of keys) {
    dismissalWrites = dismissalWrites.catch(() => {}).then(() => remove(key));
    try { await dismissalWrites; }
    catch (error) { log.warn('[bg-agents] cannot sweep dismissal: ' + error.message); }
  }
}

function backgroundTranscriptEntry(id) {
  const job = jobs.get(id);
  return job ? { sessionId: job.sessionId, transcriptPath: job.transcriptPath } : null;
}

async function dispatch(fields) {
  const built = dispatchArgs(fields);
  if (!built.ok) return { ok: false, error: built.error };
  if (!fs.existsSync(built.cwd)) return { ok: false, error: `project directory no longer exists: ${built.cwd}` };
  const refusal = dispatchRefusal(dispatchSettings(built.cwd) || {});
  if (refusal) return { ok: false, error: refusal };
  const { projectOperationGate, PROJECT_OPERATION_ERROR } = require('../shared/project-operation-gate');
  const admission = projectOperationGate.tryAdmit(built.cwd);
  if (!admission) return { ok: false, error: PROJECT_OPERATION_ERROR };
  try {
  const result = await run(built.args, { cwd: built.cwd, timeout: VERB_TIMEOUT_MS });
  if (result.code !== 0) {
    return { ok: false, error: String(result.stderr).trim() || `claude --bg exited with ${result.code}` };
  }
  const id = parseDispatchOutput(result.stdout);
  await reconcile();
  return { ok: true, id };
  } finally { admission.release(); }
}

function liveJobCheck(sessionId, { workerLiveness = new Map(), excludeJobId, excludeJobIds = new Set() } = {}) {
  const excluded = new Set([...excludeJobIds, excludeJobId]);
  const key = typeof sessionId === 'string' ? sessionId.toLowerCase() : '';
  if (!key) return { known: true, job: null };
  const sameSession = (sid) => typeof sid === 'string' && sid.toLowerCase() === key;
  const listed = (id) => roster.find(e => e.kind === 'background' && e.id === id) || null;
  const descriptors = liveDescriptors();
  let names;
  try { names = fs.readdirSync(jobsDir); } catch (err) {
    if (!(err && err.code === 'ENOENT')) return { known: false, reason: `cannot read ${jobsDir}: ${err && err.message}` };
    const cached = roster.find(e => !excluded.has(e.id) && isHostedJob(e, descriptors, workerLiveness.get(e.id)) && sameSession(e.sessionId));
    return { known: true, job: cached ? { id: cached.id, state: cached.state } : null };
  }
  let unknown = null;
  const read = new Set();
  for (const id of names) {
    if (!JOB_ID_RE.test(id) || excluded.has(id)) continue;
    let parsed;
    try { parsed = parseJobState(fs.readFileSync(path.join(jobsDir, id, 'state.json'), 'utf8')); } catch (err) {
      if (!(err && err.code === 'ENOENT')) unknown = unknown || `cannot read job ${id}`;
      continue;
    }
    read.add(id);
    if (!parsed) { unknown = unknown || `job ${id} has an unreadable state`; continue; }
    if (!parsed.state) { unknown = unknown || `job ${id} is in a state this version does not know`; continue; }
    const sid = parsed.sessionId || (listed(id) && listed(id).sessionId);
    if (!isHostedJob({ ...parsed, id, sessionId: sid }, descriptors, workerLiveness.get(id))) continue;
    if (!sid) { unknown = unknown || `live job ${id} does not name its session`; continue; }
    if (sameSession(sid)) return { known: true, job: { id, state: parsed.state } };
  }
  const cached = roster.find(e => !excluded.has(e.id) && !read.has(e.id) && isHostedJob(e, descriptors, workerLiveness.get(e.id)) && sameSession(e.sessionId));
  if (cached) return { known: true, job: { id: cached.id, state: cached.state } };
  return unknown ? { known: false, reason: unknown } : { known: true, job: null };
}

module.exports = {
  getDaemonRosterPath: () => daemonRosterPath,
  invalidateTranscripts,
  init, start, stop, onChange, onJobsChanged, getSnapshot, getCachedJobs, reconcile, runVerb, dispatch, liveJobCheck, conversationCheck, continuationJobCheck, findRestoreJob, jobCwd, backgroundResumeOffer,
  DEFAULT_JOBS_DIR, FLUSH_MS, MAX_JOBS, ROOT_CACHE_MAX, LIST_TIMEOUT_MS, VERB_TIMEOUT_MS,
};
