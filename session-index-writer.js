'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { AsyncLocalStorage } = require('node:async_hooks');
const archive = require('./archived-projects');
const { encodeProjectPath } = require('./encode-project-path');
const { parseFolderKey } = require('./src/main/remote/remote-hosts');
const { createWhatsNew } = require('./src/main/app/changelog');
const { remapProjectTranscripts } = require('./project-remap');
const { createWriterWorkerClient } = require('./session-index-writer-client');
const { createCacheEffects } = require('./cache-effects');
const { projectArchiveWorkflows, archiveProjectIdentity } = require('./src/main/projects/project-archive-workflow');
const { worktreeParentPath } = require('./public/worktree-nesting');
const { settleLongPathForms, pruneLongPathForms, longPathLookup } = require('./src/main/shared/long-path');
const { stable } = require('./src/main/projects/project-delete-identity');
const { SESSION_CONTENT_INDEX_VERSION, fullIndexConfig, rowWitness, folderReadWitness, observation, startupFolderPath, startupTouchedIds, startupInventoryMatches } = require('./src/main/session-index/full-read-state');
const { randomUUID } = require('node:crypto');

function archiveLongPathCandidates(projects, global) {
  const values = (global.hiddenProjects || []).filter(entry => typeof entry === 'string' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}::/.test(entry));
  for (const project of projects || []) {
    if (project.remoteAlias) continue;
    values.push(project.projectPath, worktreeParentPath(project.projectPath));
    for (const session of project.sessions || []) values.push(session.cwd, session.recordedCwd);
  }
  return values;
}

function createSessionIndexWriter(options = {}, cache = require('./session-cache')) {
  const mirror = new Map();
  let recoveryBootstrap = null;
  const notify = (ids, change) => {
    try { options.onSessionsChanged?.(ids, change); }
    catch (error) { (options.log || console).warn('[session-index-writer] sessions observer failed: ' + (error?.message ?? String(error))); }
  };
  const prepareSessionsChanged = effects => {
    if (!options.onSessionsChanged) return;
    if (effects.some(effect => ['deleteCachedFolder', 'cleanupWorktree', 'dropRemoteFolder'].includes(effect.name))) return () => notify(null);
    const upserts = new Set(), invalidations = new Set();
    for (const { name, args } of effects) {
      if (name === 'upsertCachedSessions') for (const row of args[0]) {
        const previous = backend.getCachedFolder(row.sessionId);
        if (previous !== null && previous !== row.folder) invalidations.add(row.sessionId);
        upserts.add(row.sessionId);
      }
      else if (name === 'deleteCachedSession') invalidations.add(args[0]);
    }
    for (const id of invalidations) upserts.delete(id);
    return () => {
      if (invalidations.size) notify([...invalidations]);
      if (upserts.size) notify([...upserts], { upsertOnly: true });
    };
  };
  const client = options.client || createWriterWorkerClient({
    log: options.log || console,
    onBusyCounts: options.onBusyCounts,
    workerFactory: options.workerFactory || (() => new Worker(path.join(__dirname, 'workers', 'session-index-writer.js'))),
    onSettings: entries => { mirror.clear(); for (const [key, value] of entries) mirror.set(key, value); if (backend) backend.applySettingsAcknowledgment(entries); },
    ...options.clientOptions,
    onBootstrap: message => {
      recoveryBootstrap = structuredClone({ recoveredProjectDeletions: message.recoveredProjectDeletions || [] });
      options.onBootstrap?.(structuredClone(recoveryBootstrap));
    },
  });
  const workflows = projectArchiveWorkflows(client);
  const workflowProof = () => workflows.current()?.proof;
  const send = async (name, ...args) => {
    workflows.assertLive();
    const lease = workflows.current();
    try { return await (lease ? client.requestForWorkflow(lease.id, name, ...args) : client.request(name, ...args)); }
    catch (error) {
      if (lease && (error.code === 'WRITER_TIMEOUT' || /outcome unknown|timed out|exited/.test(error.message))) lease.sealed = true;
      throw error;
    }
  };
  let backend, recorder, projectsDir, cacheTail = Promise.resolve(), closing, accepting = true, terminated = false;
  const pending = new Set();
  const scanResumes = new Map();
  const commandScope = new AsyncLocalStorage();
  const owner = {};
  const admitted = () => !terminated && (accepting || commandScope.getStore() === owner);
  const track = promise => { pending.add(promise); promise.finally(() => pending.delete(promise)).catch(() => {}); return promise; };
  const ready = client.ready.then(bootstrap => {
    backend = options.readonlyBackend || require('./db');
    backend.setReadLogger?.(options.log || console);
    if (bootstrap) backend.searchFtsRecreated = bootstrap.searchFtsRecreated;
    if (!options.client) backend.applySettingsAcknowledgment([...mirror]);
    recorder = createCacheEffects(backend);
  });
  ready.catch(() => {});
  const request = (name, ...args) => !admitted() ? Promise.reject(new Error('writer is closing')) : track(ready.then(async () => {
    const notifyChanges = prepareSessionsChanged([{ name, args }]);
    const value = await send(name, ...args);
    notifyChanges?.();
    return value;
  }));
  const compute = (name, ...args) => {
    if (!admitted()) return Promise.reject(new Error('writer is closing'));
    const sourceVersion = backend?.getProjectsRevision?.();
    const work = cacheTail.then(async () => {
      await ready;
      const scanFolder = ['writeScannedFolder', 'writeScannedFolderPartial'].includes(name) ? args[0]?.folder
        : name === 'refreshFolder' ? args[0] : name === 'releaseLiveSession' ? cache.getRetainedFolder?.(args[0]) : undefined;
      const currentConfig = () => fullIndexConfig({ ...(backend.getSetting('global') || {}), remappedProjects: backend.getSetting('projectRemaps') || {} },
        args[0]?.fullIndexConfig ? JSON.parse(args[0].fullIndexConfig).roots[0] : projectsDir);
      const scanResult = ['writeScannedFolder', 'writeScannedFolderPartial'].includes(name) ? args[0] : null;
      if (scanResult?.startup && !startupInventoryMatches(backend, scanResult)) {
        throw Object.assign(new Error('Startup folder changed while queued'), { code: 'WRITER_STALE' });
      }
      if (scanResult) scanResult.fullIndexOutcome = false;
      const folder = name === 'refreshFolder' ? args[0] : name === 'releaseLiveSession' ? cache.getRetainedFolder?.(args[0]) : undefined;
      let continuationRetry = false, combinedResult;
      for (let attempt = 0; ; attempt++) {
        const sessionIds = scanResult?.startup ? startupTouchedIds(scanResult) : null;
        let startupFence = scanResult?.startup ? { folder: scanFolder, sessionIds, witness: folderReadWitness(backend, scanFolder, sessionIds) } : null;
        if (name === 'applyProjectsWorkerEffects' && backend.getProjectsRevision() !== sourceVersion) throw Object.assign(new Error('Projects effect snapshot changed while queued'), { code: 'WRITER_STALE' });
        const continuationCollector = { deferred: new Set(), accounted: new Set() };
        let computeArgs = args, computeName = name;
        const resumed = new Map();
        const previous = scanResult?.startup && !scanResult.unverified && scanResumes.get(scanFolder);
        if (previous && previous.config === scanResult.fullIndexConfig && previous.config === currentConfig()
          && backend.getFolderMeta(scanFolder)?.fullIndexPending === previous.token) {
          for (const row of scanResult.sessions) {
            const candidate = previous.rows.get(row.sessionId);
            const durable = backend.getCachedSession(row.sessionId);
            if (candidate && row.fullReadStamp === candidate.stamp && rowWitness(row) === candidate.witness
              && durable?.fullReadStamp === candidate.stamp && rowWitness(durable) === candidate.witness) resumed.set(row.sessionId, candidate);
          }
          if (resumed.size) {
            const present = new Set(scanResult.sessions.map(row => row.sessionId));
            computeName = 'writeScannedFolderPartial';
            computeArgs = [{ ...scanResult, sessions: scanResult.sessions.filter(row => !resumed.has(row.sessionId)),
              toDelete: scanResult.partial ? scanResult.toDelete : scanResult.inventory.rows.filter(row => !present.has(row.sessionId)).map(row => row.sessionId) }];
          }
        }
        if (folder !== undefined && cache.prepareContinuationRefresh) {
          const opts = name === 'refreshFolder' ? args[1] : {};
          const preparedContinuations = await cache.prepareContinuationRefresh(folder, opts);
          computeArgs = [args[0], { ...opts, preparedContinuations, continuationCollector,
            managedContinuations: true, continuationRetry, retainedFolder: folder }];
        }
        recorder.begin();
        let result, revision, effects;
        try {
          result = cache[computeName](...computeArgs);
          if (resumed.size) result += resumed.size;
          revision = recorder.revision();
        } finally {
          effects = recorder.finish();
          if (folder !== undefined) cache.applyContinuationRefresh?.(folder, continuationCollector);
        }
        const certificates = [];
        const fullIds = new Set(effects.filter(effect => effect.name === 'replaceSessionMetrics').map(effect => effect.args[0]));
        const publications = new Map();
        const forwarded = name === 'applyProjectsWorkerEffects';
        if (projectsDir) {
          const candidates = effects.filter(effect => effect.name === 'upsertCachedSessions').flatMap(effect => effect.args[0]).filter(row => fullIds.has(row.sessionId));
          const folders = new Set(candidates.map(row => row.folder));
          if (scanFolder && !scanResult?.unverified && (name === 'writeScannedFolder' || scanResult?.startup && (scanResult.deferred?.length || scanResult.readFailures?.length || effects.some(effect => effect.name === 'deleteCachedSession')))) folders.add(scanFolder);
          for (const key of folders) {
            const publication = { token: randomUUID(), config: scanResult?.fullIndexConfig || currentConfig(), began: false };
            publications.set(key, publication);
            try {
              const receipt = await send('beginFullIndex', key, publication.token, { ...(startupFence ? { expectedFolder: startupFence.witness, sessionIds } : { expectedRevision: revision }), receipt: true,
                projects: [...new Set(candidates.filter(row => row.folder === key).map(row => row.projectPath).filter(Boolean))] });
              publication.previousIndex = receipt.previous;
              publication.began = true;
              revision = receipt.committedRevision;
              if (startupFence) startupFence = { folder: key, sessionIds, witness: receipt.folderWitness };
            } catch (error) {
              if (scanResult?.startup) throw error;
              (options.log || console).warn(`[session-index-writer] full index begin ${error.code === 'WRITER_STALE' ? 'refused (stale)' : 'outcome unknown'}: ${error.message}`);
            }
          }
        }
        if (scanResult) {
          const upsertIds = new Set(effects.filter(effect => effect.name === 'upsertCachedSessions').flatMap(effect => effect.args[0].map(row => row.sessionId)));
          const deletedIds = new Set(effects.flatMap(effect => effect.name === 'deleteCachedSession' ? [effect.args[0]]
            : effect.name === 'deleteCachedFolder' ? backend.getCachedByFolder(effect.args[0]).map(row => row.sessionId) : []));
          scanResult.counters = { ...scanResult.counters, filesDeleted: [...deletedIds].filter(id => !upsertIds.has(id)).length };
        }
        if (publications.size) {
          effects.unshift(...[...publications.keys()].map(key => ({ name: 'invalidateFullIndex', args: [key] })));
          const affectedIds = new Set([...(scanResult?.deferredIds || []), ...fullIds, ...effects.filter(effect => effect.name === 'deleteCachedSession').map(effect => effect.args[0])]);
          effects.splice(1, 0, ...[...affectedIds].map(id => ({ name: 'invalidateFullRead', args: [id] })));
          for (const effect of effects) if (effect.name === 'upsertCachedSessions') {
            for (const row of effect.args[0]) {
              if (!fullIds.has(row.sessionId)) continue;
              if (row.fullReadStamp) certificates.push({ folder: row.folder, sessionId: row.sessionId, stamp: row.fullReadStamp, witness: rowWitness(row) });
              row.fullReadStamp = null;
            }
          }
        }
        const notifyChanges = prepareSessionsChanged(effects);
        let acknowledgment;
        try {
          acknowledgment = effects.length ? await send('effects', effects, revision, startupFence) : null;
          if (folder !== undefined) cache.applyContinuationRefresh?.(folder, continuationCollector, true);
        }
        catch (error) {
          if (error.code !== 'WRITER_STALE' || attempt === 2 || name === 'applyProjectsWorkerEffects' || scanResult?.startup) throw error;
          continue;
        }
        notifyChanges?.();
        if (scanResult?.startup && !publications.size) scanResult.fullIndexOutcome = true;
        combinedResult = combinedResult === true || result === true ? true : combinedResult === 'activity' || result === 'activity' ? 'activity' : result;
        if (continuationCollector.deferred.size && !continuationRetry) {
          continuationRetry = true;
          attempt--;
          continue;
        }
        const bodyAcknowledgment = acknowledgment;
        let continuous = true;
        for (const [key, publication] of publications) {
          if (!publication?.began || publication.failed) continue;
          const rows = certificates.filter(row => row.folder === key);
          if (scanResult?.startup) scanResumes.set(key, { token: publication.token, config: publication.config,
            rows: new Map([...resumed, ...rows.map(row => [row.sessionId, row])]) });
          if (!rows.length) continue;
          try {
            const certificateAck = await send('certifyFullReads', key, publication.token, rows, { receipt: forwarded });
            if ((forwarded ? certificateAck.certified : certificateAck) === false) publication.failed = true;
            if (forwarded && certificateAck?.committedRevision !== undefined) {
              if (certificateAck.continuous === false) continuous = false;
              if (acknowledgment?.committedRevision !== undefined && certificateAck.beforeRevision !== acknowledgment.committedRevision) continuous = false;
              acknowledgment = certificateAck;
            }
          } catch (error) {
            publication.failed = true;
            continuous = false;
            (options.log || console).warn('[session-index-writer] full index certificate outcome unknown: ' + error.message);
          }
        }
        for (const [key, publication] of publications) if (publication.began && !publication.failed) {
          try {
            if (!scanResult?.startup && (backend.getSetting('bridge_uuid_reindex_folders') || []).includes(key)) continue;
            if (publication.config === currentConfig() && (scanResult?.startup || !scanResult?.counters?.filesFailed)) {
              const full = scanResult?.startup || name === 'writeScannedFolder';
              const sealed = await send('sealFullIndex', key, publication.token, full ? SESSION_CONTENT_INDEX_VERSION : publication.previousIndex?.fullIndexVersion ?? null,
                full ? publication.config : publication.previousIndex?.fullIndexConfig ?? null, publication.config, { receipt: forwarded });
              if (forwarded) {
                if (acknowledgment?.committedRevision !== undefined && sealed.beforeRevision !== acknowledgment.committedRevision) continuous = false;
                acknowledgment = sealed;
              } else if (scanResult) {
                scanResult.fullIndexOutcome = sealed;
                if (sealed) scanResumes.delete(key);
              }
            }
          } catch (error) { (options.log || console).warn('[session-index-writer] full index seal outcome unknown: ' + error.message); }
        }
        if (!continuous) acknowledgment = bodyAcknowledgment;
        return name === 'applyProjectsWorkerEffects' && acknowledgment?.committedRevision !== undefined ? acknowledgment : combinedResult;
      }
    });
    cacheTail = work.catch(() => {});
    return track(work);
  };
  const admit = fn => {
    if (!admitted()) return Promise.reject(new Error('writer is closing'));
    return track(commandScope.run(owner, () => Promise.resolve().then(fn)));
  };
  const deletionResult = (input, state) => {
    if (state.state === 'committed' && state.invalidation) notify(state.invalidation.sessionIds,
      { operationId: input.operationId, expectedProjectEpoch: input.expectedProjectEpoch, committedRevision: state.committedRevision });
    workflows.settleDeletion(input, state);
    return state;
  };
  const writer = {
    ready,
    getRecoveryBootstrap: () => structuredClone(recoveryBootstrap),
    readProjectDeletionSnapshot: input => request('readProjectDeletionSnapshot', input),
    readProjectDeletionRevision: () => request('readProjectDeletionRevision'),
    listProjectDeletionOperations: input => request('listProjectDeletionOperations', input),
    initializeCache(ctx) {
      if (!backend) throw new Error('await writer.ready before initializeCache');
      projectsDir = ctx.PROJECTS_DIR;
      recorder.begin();
      cache.init({ ...ctx, writer, db: recorder.adapter });
      recorder.finish();
    },
    withCache(otherCache) { return createSessionIndexWriter({ ...options, client, readonlyBackend: backend || options.readonlyBackend }, otherCache); },
    reserveProjectDeletion(projects) { return workflows.reserve(projects); },
    async querySessionRequestOutcome(input) { return request('querySessionRequestOutcome', input); },
    async recordConsumedSessionStatusRequest(input) { return request('recordConsumedSessionStatusRequest', input); },
    async recordSessionRequestConflict(input) { return request('recordSessionRequestConflict', input); },
    async claimSessionResultNamespace(input) { return request('claimSessionResultNamespace', input); },
    async recordSessionResultPublication(input) { return request('recordSessionResultPublication', input); },
    async getProjectDeletionState(input) { return deletionResult(input, await request('getProjectDeletionState', input)); },
    async readProjectDeletionScope(input) { return request('readProjectDeletionScope', input); },
    async fenceProjectDeletion(input) { await workflows.waitForHold(input.project); return deletionResult(input, await request('fenceProjectDeletion', input)); },
    completeProjectDeletion(input) {
      if (!admitted()) return Promise.reject(new Error('writer is closing'));
      let lease;
      try { lease = workflows.deletionLease(input); }
      catch (error) { return Promise.reject(error); }
      const hash = stable(input);
      if (lease.hash && lease.hash !== hash) return Promise.reject(Object.assign(new Error('Operation manifest changed'), { code: 'DELETION_HASH' }));
      if (lease.completion) return lease.completion;
      lease.hash = hash;
      lease.completion = admit(async () => {
        await lease.hold.ready;
        try { return deletionResult(input, await request('completeProjectDeletion', input)); }
        catch (error) {
          if (['DELETION_ID', 'DELETION_MANIFEST', 'DELETION_OWNERSHIP', 'WRITER_STALE', 'DELETION_SCOPE', 'SHARED_SETTINGS', 'SETTINGS_OWNERSHIP_UNKNOWN', 'PROJECT_EPOCH_STALE', 'DELETION_LIMIT', 'DELETION_HASH', 'DELETION_TERMINAL', 'DELETION_BUSY'].includes(error.code)) workflows.settleDeletion(input, { terminal: true });
          throw error;
        }
      });
      return lease.completion;
    },
    async patchGlobal(fields) { return request('patchGlobal', fields); },
    async mergeGlobal(fields, remove = []) { return request('mergeGlobal', fields, remove); },
    async migrateSchedulesTabDefault() { return request('migrateSchedulesTabDefault'); },
    async renameSession(id, name) { return request('renameSession', id, name); },
    async rekeySessionMeta(from, to) { return request('rekeySessionMeta', from, to); },
    async copySessionMeta(from, to) { return request('copySessionMeta', from, to); },
    async completeRepairFolders(folders) { return request('completeRepairFolders', folders); },
    async pruneUndeclaredRepairFolders(folders) { return request('pruneUndeclaredRepairFolders', folders); },
    async invalidateFullIndex(folder) { return request('invalidateFullIndex', folder); },
    async deriveCachedName(...args) {
      const result = await request('deriveCachedName', ...args);
      return !!result && request('certifyNameDerivation', args[0], args[1], result.witness, result.collision);
    },
    async deriveCachedNames(rows) { return request('deriveCachedNames', rows); },
    async buildProjectsFromCache(showArchived) { return compute('buildProjectsFromCache', showArchived); },
    async refreshFolder(folder, opts) { return compute('refreshFolder', folder, opts); },
    async dropFolderRows(folder, opts) { return compute('dropFolderRows', folder, opts); },
    async releaseLiveSession(id) {
      if (terminated || closing) throw new Error('writer is closing');
      return commandScope.run(owner, () => admit(() => compute('releaseLiveSession', id)));
    },
    async writeScannedFolder(result, unverified) { return compute('writeScannedFolder', result, unverified); },
    async writeScannedFolderPartial(result) { return compute('writeScannedFolderPartial', result); },
    async completeGoneFolder(folder) {
      const dir = startupFolderPath(projectsDir, folder);
      if (!dir || observation(dir) !== null) throw new Error('Gone folder reappeared or cannot be inspected');
      if (backend.getCachedByFolder(folder).length) return false;
      return compute('dropFolderRows', folder, { search: true });
    },
    async applyProjectsWorkerEffects(result) {
      if (result.effects?.length === 0 && result.keptLiveRows?.length === 0) return;
      return compute('applyProjectsWorkerEffects', result);
    },
    async archiveProjectFolders(groups, opts, deps) {
      await ready;
      if (!backend.isInitialScanComplete()) return { error: 'indexing' };
      const targets = archive.validArchiveGroups(groups).map(group => ({ group, alias: parseFolderKey(group.folderKey).alias }));
      const disabled = [], failed = [];
      try {
        const diskIds = [];
        for (const { group, alias } of targets) {
          const folders = new Set([alias ? alias + '::' + encodeProjectPath(group.projectPath) : encodeProjectPath(group.projectPath)]);
          for (const row of backend.getAllCached()) if (row.projectPath === group.projectPath && parseFolderKey(row.folder).alias === alias) folders.add(row.folder);
          const ids = [];
          for (const folder of folders) {
            const dir = cache.resolveFolderDir(folder);
            if (!dir || !fs.existsSync(dir)) continue;
            await writer.refreshFolder(folder);
            for (const file of fs.readdirSync(dir)) if (file.endsWith('.jsonl')) ids.push(file.slice(0, -6));
          }
          diskIds.push(ids);
        }
        const projects = deps.mergeProjects(await writer.buildProjectsFromCache(true));
        const now = deps.now();
        const offers = backend.getSetting('scheduleReenableOffers') || {};
        const entries = targets.map(({ group, alias }, i) => {
          const entry = archive.archivedEntry(alias, group.projectPath);
          const disabledFiles = (offers[entry]?.disabledSchedules || []).filter(file => {
            try { return require('./src/main/schedules/schedule-runner').parseFrontmatter(fs.readFileSync(file, 'utf8')).meta.enabled === 'false'; } catch { return false; }
          });
          return { entry, disabledFiles, record: { archivedAt: now,
            knownSessionIds: archive.knownIdsForGroup({ projects, activeSessions: deps.activeSessions, diskIds: diskIds[i], alias, projectPath: group.projectPath }) } };
        });
        const accepted = await request('beginArchive', entries, workflowProof());
        const registered = await writer.scheduleRegistry(deps.seedProjects).list();
        const completed = {};
        for (const { group, alias } of targets) {
          const entry = archive.archivedEntry(alias, group.projectPath);
          completed[entry] = [];
          for (const schedule of archive.archivePlanForGroups([group], { registered, scan: deps.scan, realpath: deps.realpath })) {
            if (!schedule.disableable || !opts?.disableSchedules?.includes(schedule.filePath)) continue;
            let result;
            workflows.assertLive();
            try { result = await deps.setEnabled(schedule.filePath, false, { projectRoot: group.projectPath }); }
            catch (error) { result = { error: error.message }; }
            if (result.ok) { completed[entry].push(schedule.filePath); disabled.push(schedule.name); }
            else failed.push({ name: schedule.name, error: result.error });
          }
        }
        const completedArchive = await request('completeArchive', accepted, completed, workflowProof());
        deps.notify();
        if (!completedArchive) return { error: 'archive changed before schedule completion', disabled };
        return { ok: true, archivedAt: now, disabled, failed };
      } catch (error) { return { error: error.message, disabled }; }
    },
    async undoArchiveProjectFolders(groups, archivedAt, deps) {
      const result = await request('undoArchiveProjectFolders', groups, archivedAt, workflowProof());
      if (result.error) return result;
      const enabled = [], failed = [];
      for (const { filePaths, projectRoot } of result.schedules) {
        workflows.assertLive();
        const restored = await (deps.reenable || archive.reenableScheduleFiles)(filePaths, projectRoot);
        enabled.push(...restored.enabled);
        failed.push(...restored.failed.map(f => ({ name: f.name, error: f.error })));
      }
      deps.notify();
      return { ok: true, enabled, failed };
    },
    async applyAndPersistArchived(projects, showArchived) {
      await ready;
      let kept;
      for (let attempt = 0; ; attempt++) {
        const candidates = () => archiveLongPathCandidates(projects, backend.getSetting('global') || {});
        const settled = await settleLongPathForms(candidates);
        const longPath = longPathLookup(pruneLongPathForms(settled, candidates()));
        const archived = backend.getSetting('archivedProjects') || {};
        const snapshot = { archivedProjects: archived, hiddenProjects: (backend.getSetting('global') || {}).hiddenProjects || [],
          hiddenProjectScopes: (backend.getSetting('global') || {}).hiddenProjectScopes || {},
          scheduleReenableOffers: backend.getSetting('scheduleReenableOffers') || {} };
        const updates = new Map();
        const copies = projects.map(project => {
          const copy = { ...project };
          if (project.sessions) copy.sessions = project.sessions.map(session => ({ ...session }));
          return copy;
        });
        kept = archive.applyAndPersistArchived(copies, showArchived, {
          getSetting: key => updates.has(key) ? updates.get(key) : backend.getSetting(key),
          setSetting: (key, value) => updates.set(key, value),
          scheduleName: () => null, longPath,
        });
        if (!updates.has('archivedProjects')) break;
        const lease = workflows.current();
        const cleared = Object.keys(archived).filter(entry => !Object.hasOwn(updates.get('archivedProjects'), entry));
        const entries = cleared.filter(entry =>
          !lease || lease.projects.some(project => project.key === archiveProjectIdentity(entryProject(entry)).key));
        const keepArchived = retired => {
          if (showArchived) return;
          const skipped = new Set(cleared.filter(entry => !retired.includes(entry)));
          kept = archive.filterArchivedProjects(kept, Object.fromEntries([...skipped].map(entry => [entry, archived[entry]])), false);
        };
        keepArchived(entries);
        if (!entries.length) break;
        try {
          const proof = workflowProof();
          const retired = await request('retireArchivedEntries', entries, snapshot, ...(proof === undefined ? [] : [proof]));
          keepArchived(retired || entries);
          break;
        } catch (error) {
          if (error.code !== 'WRITER_STALE') throw error;
          if (attempt === 2) {
            keepArchived(entries.filter(entry => {
              try { return !backend.projectDeletion?.fence(archiveProjectIdentity(entryProject(entry)).key)?.blocked; }
              catch { return false; }
            }));
            break;
          }
        }
      }
      const offers = backend.getSetting('scheduleReenableOffers') || {};
      for (const project of kept) {
        const matching = archive.relatedEntries(project, offers).map(entry => offers[entry]);
        const offer = { disabledSchedules: [...new Set(matching.flatMap(value => value.disabledSchedules || []))], failed: matching.flatMap(value => value.failed || []) };
        const names = (offer?.disabledSchedules || []).map(file => {
          try { return require('./src/main/schedules/schedule-runner').parseFrontmatter(fs.readFileSync(file, 'utf8')).meta.name || path.basename(file); } catch { return null; }
        }).filter(Boolean);
        if (names.length) project.reenableOffer = offer.failed?.length ? { names, failed: offer.failed } : { names };
      }
      return kept;
    },
    async reenableOfferedSchedules(projectPath, folderKey, deps) {
      if (typeof projectPath !== 'string' || projectPath === '') return { error: 'invalid project path' };
      const entries = [...new Set([archive.archivedEntry(parseFolderKey(folderKey).alias, projectPath),
        ...archive.relatedEntries({ projectPath, remoteAlias: parseFolderKey(folderKey).alias }, backend.getSetting('scheduleReenableOffers'))])];
      const enabled = [], failed = [];
      for (const entry of entries) {
        const offer = await request('beginOffer', entry, workflowProof());
        if (!offer) continue;
        workflows.assertLive();
        const result = await (deps.reenable || archive.reenableScheduleFiles)(offer.disabledSchedules, parseFolderKey(entry).folder);
        enabled.push(...result.enabled);
        failed.push(...result.failed.map(f => ({ name: f.name, error: f.error })));
        const completed = await request('completeOffer', entry, offer, result, workflowProof());
        if (!completed) return { error: 'schedule offer changed before completion', enabled, failed };
      }
      deps.notify();
      return { ok: true, enabled, failed };
    },
    async dismissReenableOffer(projectPath, folderKey, deps) {
      if (typeof projectPath !== 'string' || projectPath === '') return { error: 'invalid project path' };
      const entries = [...new Set([archive.archivedEntry(parseFolderKey(folderKey).alias, projectPath),
        ...archive.relatedEntries({ projectPath, remoteAlias: parseFolderKey(folderKey).alias }, backend.getSetting('scheduleReenableOffers'))])];
      for (const entry of entries) {
        const { alias, folder } = parseFolderKey(entry);
        const result = await request('dismissReenableOffer', folder, alias ? entry : null, workflowProof());
        if (!result.ok) return result;
      }
      deps.notify();
      return { ok: true };
    },
    async cleanupWorktree(projectPath, _log, longForms = null) { return request('cleanupWorktree', projectPath, longForms); },
    async remapProjectTranscripts(args) {
      await request('recordRemap', args.folder, args.newPath, args.oldPath);
      remapProjectTranscripts({ ...args, getSetting: () => null, setSetting() {} });
      await request('completeRemap', args.folder, args.newPath);
    },
    scheduleRegistry(seed) {
      const call = async (action, projectPath) => {
        await ready;
        return request('scheduleRegistry', action, backend.getSetting('scheduleProjects') == null ? seed() : [], projectPath);
      };
      return { list: () => admit(() => call('list')), add: p => admit(() => call('add', p)), remove: p => admit(() => call('remove', p)) };
    },
    createWhatsNew(options) {
      const menu = createWhatsNew({ ...options, getSetting: () => null, setSetting() {} });
      return {
        startup: () => admit(async () => {
          const { readChangelog, log, ...data } = options;
          let text;
          try { text = readChangelog(); } catch (error) { log.warn('[whats-new] ' + error.message); return null; }
          const result = await request('whatsNewStartup', data, text);
          if (result.error) log.warn('[whats-new] ' + result.error);
          return result.sections ? { version: data.currentVersion, sections: result.sections } : null;
        }),
        dismissed: () => admit(() => request('patchGlobal', { lastSeenVersion: options.currentVersion })),
        forMenu: menu.forMenu,
      };
    },
    async closeDb() {
      if (closing) return closing;
      accepting = false;
      closing = (async () => {
        await ready;
        while (pending.size) await Promise.allSettled([...pending]);
        backend.closeDb();
        await client.close();
      })();
      return closing;
    },
    beginShutdown(drain) {
      accepting = false;
      return commandScope.run(owner, () => Promise.resolve().then(drain));
    },
    terminate() {
      accepting = false;
      terminated = true;
      return client.terminate();
    },
    async drain() {
      await ready;
      await Promise.allSettled([...pending]);
      await client.request('drain');
    },
    measurements: () => request('measurements'),
    clearArchivedEntry: (alias, projectPath) => request('clearArchivedEntry', alias, projectPath, workflowProof()),
    hideProject: (entry, kind, scope) => request('hideProject', entry, kind, scope, workflowProof()),
    unhideProject: (entry, alias, projectPath) => request('unhideProject', entry, alias, projectPath, workflowProof()),
    revealAddedProject: projectPath => request('revealAddedProject', projectPath, workflowProof()),
  };
  for (const name of ['setSetting', 'deleteSetting', 'toggleStar', 'setStarred', 'setArchived', 'deleteCachedSession',
    'deleteSearchSession', 'deleteCachedFolder', 'deleteSearchFolder', 'deleteSearchType', 'applySearchFileBatch',
    'setCachedEntrypoints', 'setCachedCustomTitles', 'setCachedContinuationIndex', 'setCachedFileSize', 'setInitialScanComplete',
    'dropRemoteFolder',
    'upsertCachedSessions', 'replaceSessionMetrics', 'upsertSearchEntries', 'setName']) writer[name] = (...args) => request(name, ...args);
  const groupProjects = groups => archive.validArchiveGroups(groups).map(group => ({ alias: parseFolderKey(group.folderKey).alias, projectPath: group.projectPath }));
  const entryProject = entry => { const { alias, folder } = parseFolderKey(entry); return { alias, projectPath: alias && folder === '' ? '/' : folder }; };
  const offerTargets = (projectPath, folderKey) => [{ alias: parseFolderKey(folderKey).alias, projectPath },
    ...archive.relatedEntries({ projectPath, remoteAlias: parseFolderKey(folderKey).alias }, backend?.getSetting('scheduleReenableOffers')).map(entryProject)];
  const workflowTargets = {
    archiveProjectFolders: groupProjects,
    undoArchiveProjectFolders: groupProjects,
    reenableOfferedSchedules: offerTargets,
    dismissReenableOffer: offerTargets,
    clearArchivedEntry: (alias, projectPath) => [{ alias, projectPath }],
    hideProject: (entry, _kind, scope) => [{ ...entryProject(entry), ...(scope ? { alias: scope.alias } : {}) }],
    unhideProject: (entry, alias, projectPath) => [{ alias, projectPath }],
    revealAddedProject: projectPath => [{ alias: null, projectPath }],
    applyAndPersistArchived: projects => projects.flatMap(project => {
      const identity = { alias: project.remoteAlias || null, projectPath: project.projectPath };
      const parent = worktreeParentPath(project.projectPath);
      const entries = archive.relatedEntries(project, backend.getSetting('archivedProjects')).map(entryProject);
      return parent === null || !Object.hasOwn(backend.getSetting('archivedProjects') || {}, archive.archivedEntry(identity.alias, parent))
        ? [identity, ...entries] : [identity, ...entries, { ...identity, projectPath: parent }];
    }),
  };
  for (const [name, fn] of Object.entries(writer)) {
    if (typeof fn !== 'function' || ['getRecoveryBootstrap', 'initializeCache', 'withCache', 'reserveProjectDeletion', 'completeProjectDeletion', 'scheduleRegistry', 'createWhatsNew', 'closeDb', 'drain', 'beginShutdown', 'terminate', 'releaseLiveSession'].includes(name)) continue;
    if (workflowTargets[name]) {
      writer[name] = (...args) => {
        if (!admitted()) return Promise.reject(new Error('writer is closing'));
        if (name === 'applyAndPersistArchived' && !backend) return admit(async () => { await ready; return writer[name](...args); });
        if (['reenableOfferedSchedules', 'dismissReenableOffer'].includes(name) && (typeof args[0] !== 'string' || !args[0])) return admit(() => fn(...args));
        return track(commandScope.run(owner, () => workflows.run(workflowTargets[name](...args), async lease => {
          await ready;
          let needsProof = true;
          if (name === 'applyAndPersistArchived') {
            try { needsProof = backend.projectDeletion?.hasFences?.() !== false; } catch { /* see .ai/contexts/project-delete.md */ }
          }
          if (needsProof) {
            lease.proof = await request('readProjectArchiveEpochs', lease.projects.map(({ alias, projectPath }) => ({ alias, projectPath })), ['applyAndPersistArchived', 'unhideProject', 'revealAddedProject'].includes(name));
          }
          return fn(...args);
        }, { skipInvalid: name === 'applyAndPersistArchived' })));
      };
      continue;
    }
    writer[name] = (...args) => admit(() => fn(...args));
  }
  return writer;
}

module.exports = { createSessionIndexWriter };
