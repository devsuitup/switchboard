// bg-agents-ipc.js — see .ai/contexts/bg-agents.md and .ai/contexts/ipc-bridge.md
'use strict';

const { deleteSessionRefusal } = require('../../../delete-session-guard');
const { JOB_ID_RE } = require('./bg-agents-roster');
const { liveWorkerDescriptor } = require('./bg-worker-liveness');
const { resolveWorktreePath } = require('../../../derive-project-path');
const DESCRIPTOR_WAIT_MS = 15000;

function init({ ipcMain, bgAgents, getMainWindow, log, activeSessions, cliSessionState, sessionHasPty, ptyPids, getSetting,
  now = Date.now, schedule = setTimeout, cancel = clearTimeout }) {
  const push = (snapshot) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    try { win.webContents.send('bg-agents-changed', snapshot); } catch (err) { log.warn(`[bg-agents] push failed: ${err.message}`); }
  };
  let unsubscribe = null;
  const unsubscribeView = () => {
    if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  };
  const subscribe = () => {
    unsubscribeView();
    unsubscribe = bgAgents.onChange(push);
  };
  ipcMain.handle('get-bg-agents', async () => {
    subscribe();
    bgAgents.start();
    return bgAgents.reconcile();
  });
  const checkVerb = async (verb, id, restoring = false, extraSessionIds = []) => {
    if (verb === 'rm' || verb === 'respawn' || verb === 'stop') {
      const action = { rm: 'delete', respawn: 'respawn', stop: 'stop' }[verb];
      const declined = { rm: 'not deleted', respawn: 'not respawned', stop: 'not stopped' }[verb];
      let check;
      try {
        check = await bgAgents.conversationCheck(id, { workerLiveness: restoring ? 'all' : verb !== 'stop' });
        if (verb === 'stop' && (!check.known || check.hosted)) return { ok: true };
        if (!check.known) return { ok: false, error: `cannot tell whether this conversation is running (${check.reason}) — ${declined}` };
        if (verb !== 'stop' && check.state === 'running' && check.workerLiveness === 'unknown') {
          return { ok: false, error: `cannot tell whether this conversation's worker is running — ${declined}. Check the Agents view, then retry.` };
        }
        if (check.hosted) {
          return { ok: false, error: `cannot ${action} a ${check.state} session; stop it first` };
        }
        const sessionIds = new Set(extraSessionIds.length
          ? [...check.sessionIds, ...extraSessionIds].map(s => s.toLowerCase()) : check.sessionIds);
        if (verb === 'respawn') for (const sid of check.continuationSessionIds || []) sessionIds.add(sid);
        for (const sessionId of sessionIds) {
          const refusal = await deleteSessionRefusal(sessionId, {
            activeSessions: verb === 'stop' ? new Map([...activeSessions || []].filter(([, session]) =>
              !(session?.isAttach && String(session.attachJobId).toLowerCase() === id.toLowerCase()))) : activeSessions,
            liveJobCheck: sid => bgAgents.liveJobCheck(sid, restoring || verb === 'respawn'
              ? { workerLiveness: new Map([[id, check.workerLiveness]]) } : undefined), describeLiveProcess: true,
            liveElsewhereChecked: sid => cliSessionState.liveElsewhereChecked(sid, sessionHasPty, ptyPids, { includeOwnProcesses: true }),
          });
          if (refusal) return { ok: false, error: verb === 'stop'
            ? refusal.replace(/ — [^—]*(?:retry Delete|not deleted)$/, ' — not stopped')
            : refusal.replace('not deleted', declined).replace(/then retry Delete$/, verb === 'respawn' ? 'then retry Respawn' : 'then retry Delete') };
        }
        if (verb === 'respawn') {
          for (const sessionId of new Set([...(check.continuationSessionIds || check.sessionIds), ...extraSessionIds].map(s => s.toLowerCase()))) {
            const continuation = await bgAgents.continuationJobCheck(sessionId, {
              excludeJobId: id, workerLiveness: new Map([[id, check.workerLiveness]]),
            });
            if (!continuation.known) return { ok: false, error: `cannot check conversation continuations (${continuation.reason}) — not respawned. Check the Agents view, then retry.` };
            if (continuation.job) return { ok: false, error: `continuation job ${continuation.job.id} still runs this conversation — not respawned. Attach to it or stop it from the Agents view, then retry.` };
          }
        }
      } catch (err) {
        if (verb === 'stop' && !check) return { ok: true };
        return { ok: false, error: `cannot tell whether this conversation is running (${err.message}) — ${declined}` };
      }
    }
    return { ok: true };
  };
  ipcMain.handle('check-bg-agent-verb', (_event, verb, id) => {
    if (!['rm', 'respawn', 'stop'].includes(verb)) return { ok: false, error: `unknown verb: ${String(verb)}` };
    if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return { ok: false, error: 'invalid background session id' };
    return checkVerb(verb, id);
  });
  const respawning = new Map();
  const justRespawned = new Map();
  const holdRespawn = (key, value, job, previousPids) => {
    let unsubscribe;
    const clear = () => {
      clearTimeout(timer);
      unsubscribe?.();
      if (justRespawned.get(key)?.value === value) justRespawned.delete(key);
    };
    const timer = setTimeout(clear, DESCRIPTOR_WAIT_MS);
    timer.unref?.();
    const check = () => {
      try {
        if (previousPids && liveWorkerDescriptor(job, cliSessionState.readAllDescriptors()
          .filter(d => !previousPids.has(d?.pid)))) clear();
      } catch {}
    };
    justRespawned.set(key, { value, clear, job, check });
    try { unsubscribe = cliSessionState.onDescriptorsChanged(check); } catch {}
    check();
  };
  const runRespawn = (id, restoring = false, extraSessionIds = [], job = { id }, verb = 'respawn', options = {}) => {
    const key = String(id).toLowerCase();
    const recent = justRespawned.get(key);
    if (recent) {
      Object.assign(recent.job, job);
      recent.check();
      return Promise.resolve(recent.value);
    }
    const extraIds = new Set(extraSessionIds.map(sid => sid.toLowerCase()));
    const flight = respawning.get(key);
    if (flight) {
      Object.assign(flight.job, job);
      if (flight.restoring === restoring && [...extraIds].every(sid => flight.extraIds.has(sid))) return flight.pending;
      const retry = () => runRespawn(id, restoring, extraSessionIds, job, verb, options);
      return flight.pending.then(value => !value.refused ? value : retry(), retry);
    }
    const pending = (async () => {
      const check = await checkVerb('respawn', id, restoring, extraSessionIds);
      if (!check.ok) return { result: check, refused: true };
      let previousPids;
      try {
        previousPids = new Set(cliSessionState.readAllDescriptors()
          .filter(d => d?.kind === 'bg').map(d => d.pid));
      } catch {}
      let result;
      const verbOptions = { ...(options.confirmResumed === true ? { confirmResumed: true } : {}),
        ...(verb === 'resume-background' && options.sessionId !== undefined ? { sessionId: options.sessionId } : {}) };
      try { result = await (Object.keys(verbOptions).length
        ? bgAgents.runVerb(verb, id, verbOptions) : bgAgents.runVerb(verb, id)); }
      catch (err) { result = { ok: false, error: err?.message || String(err) }; }
      if (result?.refused || result?.notStarted === true || result?.code === 'background-resume-available' && !result.outcomeUncertain) return { result, refused: true };
      if (verb === 'resume-background') return { result: result?.ok ? result : { ...result, ok: false,
        error: /Background resume result is unknown/i.test(result?.error || '') ? result.error
          : `Background resume result is unknown (${result?.error || 'no result'}). Check the Agents view before retrying.` }, refused: false };
      const value = { result: result?.ok ? result : { ...result, ok: false,
        error: `Respawn result is unknown (${result?.error || 'no result'}). Check the Agents view before retrying.` }, refused: false };
      holdRespawn(key, value, job, previousPids);
      return value;
    })().finally(() => respawning.delete(key));
    respawning.set(key, { pending, restoring, extraIds, job });
    return pending;
  };
  const stopRead = async (read, deadline) => {
    if (!Number.isFinite(deadline) || now() >= deadline) throw new Error('stop deadline expired');
    let timer;
    try {
      const result = await Promise.race([Promise.resolve().then(read), new Promise((_, reject) => {
        timer = schedule(() => reject(new Error('stop deadline expired')), Math.min(15000, deadline - now()));
      })]);
      if (now() >= deadline) throw new Error('stop deadline expired');
      return result;
    } finally { cancel(timer); }
  };
  const checkStop = async (id, options = {}, verifying = false) => {
    if (!options.strict) return checkVerb('stop', id);
    const refuse = error => ({ ok: false, ended: false, error });
    const { sessionIds, jobId, deadline } = options;
    if (typeof id !== 'string' || !JOB_ID_RE.test(id) || jobId !== id || !Array.isArray(sessionIds)
      || !sessionIds.length || sessionIds.some(sid => typeof sid !== 'string' || !sid)) return refuse('stop ownership is unavailable');
    const ids = values => [...new Set(values.map(sid => sid.toLowerCase()))].sort().join('\n');
    try {
      const check = await stopRead(() => bgAgents.conversationCheck(id, { workerLiveness: 'all' }), deadline);
      if (!check?.known || !Array.isArray(check.sessionIds) || ids(check.sessionIds) !== ids(sessionIds)) return refuse('conversation ownership changed or is unknown');
      if (!['live', 'dead'].includes(check.workerLiveness)) return refuse('worker liveness is unknown');
      for (const sid of new Set([...sessionIds, ...check.continuationSessionIds || []])) {
        const continuation = await stopRead(() => bgAgents.continuationJobCheck(sid, {
          excludeJobId: id, workerLiveness: new Map([[id, check.workerLiveness]]),
        }), deadline);
        if (!continuation?.known || continuation.job) return refuse('conversation has another or unknown continuation job');
        let ownLiveProcess = false;
        const refusal = await stopRead(() => deleteSessionRefusal(sid, {
          activeSessions: new Map([...activeSessions || []].filter(([, session]) => !(session?.isAttach && session.attachJobId === id))),
          liveJobCheck: value => bgAgents.liveJobCheck(value, { excludeJobId: id, workerLiveness: new Map([[id, check.workerLiveness]]) }),
          liveElsewhereChecked: async value => {
            const other = await cliSessionState.liveElsewhereChecked(value, sessionHasPty, ptyPids, { includeOwnProcesses: true });
            ownLiveProcess = other?.known && other.live?.kind === 'bg' && other.live.jobId === id;
            return !verifying && ownLiveProcess ? { known: true, live: null } : other;
          },
        }), deadline);
        if (refusal) return { ...refuse(refusal), retryable: verifying && ownLiveProcess };
      }
      return { ok: true, ended: check.workerLiveness === 'dead', workerLiveness: check.workerLiveness };
    } catch (error) { return refuse(error.message || String(error)); }
  };
  const runStop = async (id, options = {}) => {
    const check = await checkStop(id, options);
    if (!check.ok) return check;
    if (!options.strict) {
      const result = await bgAgents.runVerb('stop', id);
      if (result?.ok) justRespawned.get(String(id).toLowerCase())?.clear();
      return result;
    }
    try {
      const result = await stopRead(() => bgAgents.runVerb('stop', id), options.deadline);
      if (!result?.ok) return { ok: false, ended: false, error: result?.error || 'stop was not acknowledged' };
      justRespawned.get(id)?.clear();
      for (;;) {
        const after = await checkStop(id, options, true);
        if (after.ok && after.ended) return { ok: true, ended: true, jobId: id, sessionIds: [...options.sessionIds], observedAt: now() };
        if ((!after.ok && !after.retryable) || now() >= options.deadline) {
          return { ok: false, ended: false, error: after.error || 'worker death is not proven' };
        }
        await new Promise(resolve => schedule(resolve, Math.min(25, options.deadline - now())));
      }
    } catch (error) { return { ok: false, ended: false, error: error.message || String(error) }; }
  };
  ipcMain.handle('bg-agent-verb', async (_event, verb, id, options) => {
    if (verb === 'stop') return runStop(id);
    if (verb === 'respawn' || verb === 'resume-background') {
      if (typeof id !== 'string' || !JOB_ID_RE.test(id)) return { ok: false, error: 'invalid background session id' };
      const global = await getSetting?.('global');
      const item = global?.openWorkingSet?.find(item => item.bg === true && (item.attachJobId
        ? item.attachJobId === id : bgAgents.findRestoreJob(item.sessionId)?.job?.id === id));
      const { projectOperationGate, PROJECT_OPERATION_ERROR } = require('../shared/project-operation-gate');
      const key = String(id).toLowerCase();
      const cwds = [bgAgents.jobCwd?.(key), bgAgents.getSnapshot?.()?.roster?.find(entry => String(entry.id).toLowerCase() === key)?.cwd]
        .filter(cwd => typeof cwd === 'string' && cwd);
      const projects = [item?.projectPath, ...cwds, ...cwds.map(resolveWorktreePath)].filter(project => typeof project === 'string' && project);
      if (!projects.length) return { ok: false, error: 'the project of this background session is unknown — not respawned. Check the Agents view, then retry.' };
      const admission = projectOperationGate.tryAdmitAll(projects);
      if (!admission) return { ok: false, error: PROJECT_OPERATION_ERROR };
      try { return (await runRespawn(id, false, [], { id }, verb, { confirmResumed: options?.confirmResumed === true,
        sessionId: options?.sessionId })).result; }
      finally { admission.release(); }
    }
    const check = await checkVerb(verb, id);
    if (!check.ok) return check;
    const result = await bgAgents.runVerb(verb, id);
    if ((verb === 'stop' || verb === 'rm') && result?.ok) justRespawned.get(String(id).toLowerCase())?.clear();
    return result;
  });
  ipcMain.handle('dispatch-bg-agent', (_event, fields) => bgAgents.dispatch(fields));
  ipcMain.handle('bg-agent-live-job', (_event, sessionId) => bgAgents.liveJobCheck(String(sessionId || '')));
  const restoring = new Map();
  let restoreScan;
  const waitForDescriptor = job => new Promise(resolve => {
    let unsubscribe;
    let timer;
    let settled = false;
    const finish = found => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe?.();
      resolve(found);
    };
    const check = () => {
      try { if (liveWorkerDescriptor(job, cliSessionState.readAllDescriptors())) finish(true); } catch { finish(false); }
    };
    try {
      unsubscribe = cliSessionState.onDescriptorsChanged(check);
      timer = setTimeout(() => finish(false), DESCRIPTOR_WAIT_MS);
      check();
    } catch { finish(false); }
  });
  const respawnForHandoff = async (job, extraSessionIds = []) => {
    try {
      const { result, refused } = await runRespawn(job.id, true, extraSessionIds, { ...job });
      if (!result?.ok) return { ...result, ok: false, ...(refused ? { refused: true } : {}), error: result?.error || 'respawn returned no result' };
      return { ok: true, attached: await waitForDescriptor(job) };
    } catch (err) { return { ok: false, error: err.message || String(err) }; }
  };
  const stillUnlisted = async (job, sessionIds) => {
    for (const sessionId of sessionIds) {
      const other = await cliSessionState.liveElsewhereChecked(sessionId, sessionHasPty, ptyPids, { includeOwnProcesses: true });
      if (!other?.known || other.live) return false;
    }
    const again = await bgAgents.conversationCheck(job.id, { workerLiveness: 'all' });
    return again.known && again.workerUnlisted === true && again.state === job.state;
  };
  const restoreBackgroundJob = async (sessionId, { attachOnly = false, interactive = false } = {}) => {
    let job;
    let admission;
    const refuse = (reason, recovery) => ({ action: 'refuse', ...(job ? { jobId: job.id } : {}),
      reason: job ? `Job ${job.id} (${job.state}): ${reason}` : reason, ...(recovery ? { recovery } : {}) });
    const recoveryResult = (reason, offer) => offer?.resumedAs
      ? { action: 'retire', jobId: job.id, resumedAs: offer.resumedAs,
        reason: 'Resumed as ' + (offer.resumedAs.name ? offer.resumedAs.name + ' (' + offer.resumedAs.id + ')' : offer.resumedAs.id) + '. Use the new job in Agents.' }
      : { ...refuse(reason), ...offer };
    try {
      if (typeof sessionId !== 'string' || !sessionId) return refuse('invalid saved session id');
      const global = await getSetting('global');
      const item = global?.openWorkingSet?.find(item => item.sessionId === sessionId && item.bg === true);
      if (!item) return refuse('session is not a saved background entry in the working set');
      if (!restoreScan || Date.now() >= restoreScan.expiresAt) {
        restoreScan = { records: new Map(), expiresAt: Date.now() + 1000 };
      }
      const lookup = bgAgents.findRestoreJob(sessionId, item.attachJobId, { findNewer: true, restoreScan });
      if (!lookup.known || !lookup.job) {
        return { ...refuse(lookup.reason || 'background job record unavailable'), ...(lookup.missing ? { missing: true } : {}),
          ...(lookup.stateFile ? { stateFile: lookup.stateFile } : {}) };
      }
      job = lookup.job;
      const tasks = job.taskEvidence;
      const check = await bgAgents.conversationCheck(job.id, { workerLiveness: 'all' });
      if (!check.known) return { ...refuse(check.reason || 'conversation liveness unknown'), ...(check.stateFile ? { stateFile: check.stateFile } : {}) };

      job.state = check.state;
      if (lookup.supersededBy && ['dead', 'unknown'].includes(check.workerLiveness)
        || job.state === 'done' && check.workerLiveness === 'unknown' && tasks?.valid && tasks.terminal
          && tasks.inFlight === 0 && tasks.queued === 0 && tasks.tasks.every(task => task.doneAt !== null)) {
        return { action: 'retire', jobId: job.id };
      }
      if (!attachOnly && !interactive && ['done', 'failed'].includes(job.state) && check.workerUnlisted) {
        const reason = 'The background job is ' + job.state + ' and its worker is no longer listed by the daemon';
        const offer = await bgAgents.backgroundResumeOffer?.(job.id, { restoreScan });
        if (!await stillUnlisted(job, check.continuationSessionIds || [sessionId])) return refuse('worker liveness unknown — not respawned');
        return offer?.resumedAs ? recoveryResult(reason, offer) : { action: 'retire', jobId: job.id, reason, ...offer };
      }
      if (!attachOnly) {
        const { projectOperationGate, PROJECT_OPERATION_ERROR } = require('../shared/project-operation-gate');
        admission = projectOperationGate.tryAdmit(item.projectPath);
        if (!admission) return refuse(PROJECT_OPERATION_ERROR);
      }
      if (check.workerLiveness !== 'live' && check.workerLiveness !== 'dead') {
        const reason = 'worker liveness unknown — not respawned';
        const offer = await bgAgents.backgroundResumeOffer?.(job.id, { restoreScan });
        return offer?.resume || offer?.resumedAs ? recoveryResult(reason, offer)
          : refuse(reason, check.state === 'stopped' ? 'respawn' : undefined);
      }
      if (check.workerLiveness === 'dead') {
        const gone = { workerGone: true, ...(['stopped', 'done'].includes(check.state) ? { ended: true } : {}) };
        if (attachOnly) return { ...refuse('worker is not live — not attached'), ...gone };
        if (!['working', 'done', 'running', 'failed'].includes(check.state)) {
          const offer = await bgAgents.backgroundResumeOffer?.(job.id, { restoreScan });
          const reason = check.state + ' job was not respawned automatically';
          return { ...(offer?.resume || offer?.resumedAs ? recoveryResult(reason, offer) : refuse(reason)), recovery: 'respawn', ...gone };
        }
        const result = await respawnForHandoff(job);
        if (result.ok && !result.attached && job.state === 'done' && tasks?.valid && tasks.queued > 0) {
          const after = await bgAgents.conversationCheck(job.id, { workerLiveness: 'all' });
          if (after.known && after.workerLiveness === 'dead') {
            return { action: 'retire', jobId: job.id, reason: 'The background session ended; its queued tasks can no longer run after recovery failed' };
          }
        }
        if (!result.ok) return recoveryResult(result.error, result.resumedAs ? { resumedAs: result.resumedAs }
          : result.resume ? { code: result.code, resume: result.resume } : undefined);
        return result.attached ? { action: 'attach', sessionId, jobId: job.id }
          : { action: 'respawned-not-attached', jobId: job.id };
      }
      if (await waitForDescriptor(job)) return { action: 'attach', sessionId, jobId: job.id };
      return refuse('live worker has no attachable background descriptor — not attached');
    } catch (err) { return refuse(err.message || String(err)); }
    finally { admission?.release(); }
  };
  ipcMain.handle('restore-background-job', (_event, sessionId, options) => {
    const attachOnly = options?.attachOnly === true;
    const interactive = options?.interactive === true;
    const key = JSON.stringify([sessionId, !attachOnly && !interactive]);
    if (restoring.has(key)) return restoring.get(key);
    const pending = restoreBackgroundJob(sessionId, { attachOnly, interactive })
      .finally(() => restoring.delete(key));
    restoring.set(key, pending);
    return pending;
  });
  unsubscribeView.respawnForHandoff = respawnForHandoff;
  unsubscribeView.checkStop = checkStop;
  unsubscribeView.runStop = runStop;
  return unsubscribeView;
}

module.exports = { init };
