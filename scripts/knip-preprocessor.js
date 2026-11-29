'use strict';

const REASONS = ['namespace', 'test-namespace', 'fixture-spread', 'source-loaded', 'self-read'];

const ALLOWED_UNUSED_EXPORTS = [
  { file: 'archived-projects.js', symbol: 'filterArchivedProjects', reason: 'namespace' },
  { file: 'archived-projects.js', symbol: 'relatedEntries', reason: 'namespace' },
  { file: 'archived-projects.js', symbol: 'retireArchivedEntries', reason: 'namespace' },
  { file: 'archived-projects.js', symbol: 'undoArchiveProjectFolders', reason: 'namespace' },
  { file: 'jsonl-scan.js', symbol: 'MAX_LINE_BYTES', reason: 'self-read' },
  { file: 'project-remap.js', symbol: 'rewriteJsonlAtomic', reason: 'source-loaded' },
  { file: 'session-transitions.js', symbol: 'currentSessionId', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'detectPendingBackgroundContinuations', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'detectSessionTransitions', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'drainMetadataWrites', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'hasPendingLaunches', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'holdContinuationExit', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'refreshDescriptorSessions', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'resolvePendingLaunches', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'snapshotContinuations', reason: 'test-namespace' },
  { file: 'session-transitions.js', symbol: 'snapshotContinuationsBeforeSpawn', reason: 'namespace' },
  { file: 'session-transitions.js', symbol: 'sweepPendingLaunches', reason: 'namespace' },
  { file: 'src/main/changes/git-changes-file.js', symbol: 'resolveRepoDirs', reason: 'namespace' },
  { file: 'src/main/projects/project-delete-writer.js', symbol: 'buildDeletionUnits', reason: 'test-namespace' },
  { file: 'src/main/projects/project-delete-writer.js', symbol: 'buildFinalizationUnits', reason: 'test-namespace' },
  { file: 'src/main/remote/remote-ssh-binary.js', symbol: 'createBinaryResolver', reason: 'test-namespace' },
  { file: 'src/main/schedules/schedule-background.js', symbol: 'backgroundRefusal', reason: 'namespace' },
  { file: 'src/main/schedules/schedule-background.js', symbol: 'launchBackgroundSchedule', reason: 'namespace' },
  { file: 'src/main/schedules/schedule-delete-file.js', symbol: 'deleteScheduleFile', reason: 'source-loaded' },
  { file: 'src/main/schedules/schedule-ipc.js', symbol: 'ensureScheduleCreatorCommand', reason: 'namespace' },
  { file: 'src/main/schedules/schedule-ipc.js', symbol: 'init', reason: 'namespace' },
  { file: 'src/main/schedules/schedule-ipc.js', symbol: 'reportRunExit', reason: 'namespace' },
  { file: 'src/main/schedules/schedule-ipc.js', symbol: 'SHIPPED_CREATOR_TEMPLATE_SHA256', reason: 'test-namespace' },
  { file: 'src/main/schedules/schedule-run-results.js', symbol: 'writeScheduleRunResult', reason: 'test-namespace' },
  { file: 'src/main/session-index/read-counters.js', symbol: 'readBodyFile', reason: 'test-namespace' },
  { file: 'src/main/triggers/trigger-name.js', symbol: 'hasLoneSurrogate', reason: 'namespace' },
  { file: 'src/main/triggers/trigger-name.js', symbol: 'markerNaming', reason: 'namespace' },
  { file: 'src/main/triggers/trigger-name.js', symbol: 'recoveredNaming', reason: 'namespace' },
  { file: 'src/main/triggers/trigger-name.js', symbol: 'requestedNameFields', reason: 'namespace' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'deliverSingle', reason: 'test-namespace' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'isCompactCommand', reason: 'fixture-spread' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'SUBMITTED_RANK', reason: 'fixture-spread' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'submitWithVerify', reason: 'fixture-spread' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'waitForBusyFall', reason: 'fixture-spread' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'waitForCliIdleAfter', reason: 'fixture-spread' },
  { file: 'src/main/triggers/trigger-watcher.js', symbol: 'weakestSubmitted', reason: 'fixture-spread' },
  { file: 'worktree-delete.js', symbol: 'parseWorktreeList', reason: 'namespace' },
  { file: 'worktree-delete.js', symbol: 'removeWorktree', reason: 'namespace' },
  { file: 'worktree-delete.js', symbol: 'runningSessions', reason: 'namespace' },
  { file: 'worktree-delete.js', symbol: 'streamGit', reason: 'namespace' },
];

const toPosix = file => file.split('\\').join('/');

function createPreprocessor(allowed) {
  const allowedKeys = new Set(allowed.map(entry => `${entry.file}#${entry.symbol}`));
  return async function preprocess(data) {
    if (!data.report.exports) return data;
    const matched = new Set();
    const exports = {};
    for (const [file, symbols] of Object.entries(data.issues.exports)) {
      const kept = {};
      for (const [symbol, issue] of Object.entries(symbols)) {
        const key = `${toPosix(file)}#${symbol}`;
        if (allowedKeys.has(key)) matched.add(key);
        else kept[symbol] = issue;
      }
      if (Object.keys(kept).length > 0) exports[file] = kept;
    }
    const stale = [...allowedKeys].filter(key => !matched.has(key));
    if (stale.length > 0) {
      throw new Error(`scripts/knip-preprocessor.js allows unused exports knip no longer reports; remove them: ${stale.join(', ')}`);
    }
    const dropped = matched.size;
    return {
      ...data,
      issues: { ...data.issues, exports },
      counters: { ...data.counters, exports: data.counters.exports - dropped, total: data.counters.total - dropped },
    };
  };
}

module.exports = createPreprocessor(ALLOWED_UNUSED_EXPORTS);
module.exports.ALLOWED_UNUSED_EXPORTS = ALLOWED_UNUSED_EXPORTS;
module.exports.REASONS = REASONS;
module.exports.createPreprocessor = createPreprocessor;
