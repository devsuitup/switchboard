// trigger-context.js — see .ai/contexts/trigger-watcher.md
'use strict';

const path = require('path');
const fs = require('fs');
const cliSessionState = require('../../../cli-session-state');
const { normalizeSessionId, isClearCommand } = require('../../../session-transitions');
const { scanContinuationIndex, resolveContinuationsSync, validId } = require('../../../session-continuations');
const { classifyUserText } = require('../../../read-session-file');

const { createTranscriptTurnReader } = require('../../../transcript-turn');
const { createSessionStatus } = require('./session-status');

const WRITER_CHANGED = 'session target changed';

// Local session handle — see .ai/contexts/trigger-watcher.md, "Session handle".
function inputAttachedAt(session) {
  return session.inputAttach ? session.inputAttach.attachedAt : undefined;
}

function createLocalSessionHandle(ptyProcess) {
  return {
    write(data) { ptyProcess.write(data); },
    isAlive() {
      if (!ptyProcess || typeof ptyProcess.pid !== 'number') return false;
      try {
        process.kill(ptyProcess.pid, 0);
        return true;
      } catch (e) {
        return e.code === 'EPERM';
      }
    },
  };
}

/**
 * Build the `ctx` object trigger-watcher's `start(ctx)` expects.
 *
 * @param {object} deps
 * @param {Map} deps.activeSessions
 * @param {object} deps.log  electron-log compatible logger
 * @param {function} [deps.isPtyAlive]  (ptyProcess) => boolean
 * @param {function} [deps.getCliStatus]  (sessionId) => { status, statusUpdatedAt } | undefined
 * @param {string} [deps.projectsDir]  root of the CLI's transcript folders (~/.claude/projects)
 * @returns {object} ctx
 */
function createTriggerContext(deps) {
  const { activeSessions, log, isPtyAlive, getCliStatus, getLiveDescriptor, projectsDir } = deps;
  // see .ai/contexts/trigger-watcher.md, "Re-keyed sessions"
  const resolve = id => normalizeSessionId((deps.resolveSessionId || (value => value))(normalizeSessionId(id)));
  const source = deps.cliSessionState || cliSessionState;
  const observe = deps.observeTabWriter || ((pid) => source.observeTabWriter(pid));
  const eligible = session => !session.isPlainTerminal && session.host == null && !session.isAttach;
  const live = () => [...new Set([...activeSessions.values()].filter(session => session && !session.exited))];
  const matching = id => [...new Set([...activeSessions].filter(([key, session]) => normalizeSessionId(key) === normalizeSessionId(id)
    && session && !session.exited).map(([, session]) => session))];
  const indexes = new Map();
  let indexBytes = 0;
  const makeEntry = (session, keyKind = 'direct') => ({ session, generation: session.generation, ptyProcess: session.pty,
    cwd: session.cwd, keyKind, handle: session.host == null ? createLocalSessionHandle(session.pty) : session.handle });
  function transcriptPath(session, id) {
    const folder = path.join(projectsDir, session.projectFolder);
    const expected = path.join(folder, id + '.jsonl');
    try {
      const names = fs.readdirSync(folder).filter(name => name.endsWith('.jsonl') && normalizeSessionId(name.slice(0, -6)) === normalizeSessionId(id));
      return names.length === 1 ? path.join(folder, names[0]) : names.length ? null : expected;
    } catch (err) { return err.code === 'ENOENT' ? expected : null; }
  }
  function lookup(id) {
    const direct = matching(id);
    if (direct.length > 1) return { ambiguous: true };
    if (direct.length) return makeEntry(direct[0]);
    const aliases = matching(resolve(id));
    if (aliases.length > 1) return { ambiguous: true };
    return aliases.length ? makeEntry(aliases[0], 'historical') : null;
  }
  function bounded(promise, deadline) {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())); })])
      .finally(() => clearTimeout(timer));
  }
  const ctx = {
    log,
    resolveSessionId: resolve,
    getPtyForSession(sessionId) {
      return lookup(sessionId);
    },
    isSessionBusy(sessionId, binding) {
      const session = binding?.tab || lookup(sessionId)?.session;
      return session ? !!session._cliBusy : false;
    },
    getComposerState(sessionId) {
      const session = lookup(sessionId)?.session;
      if (!session || session.exited || !session.composerState) return null;
      const { pending, lastInputAt } = session.composerState;
      return { pending, lastInputAt };
    },
    getInputAttachedAt(sessionId) {
      const session = lookup(sessionId)?.session;
      return session && !session.exited ? inputAttachedAt(session) : undefined;
    },
  };
  if (deps.lifecycle) ctx.lifecycle = deps.lifecycle;
  if (deps.getStopCheckCommand) ctx.getStopCheckCommand = deps.getStopCheckCommand;
  ctx.sessionRequests = deps.sessionRequests;
  ctx.sessionStatus = deps.sessionStatus || createSessionStatus({ activeSessions, ...deps.statusSources,
    getPtyStart: pid => source.deliveryPtyStart(pid),
    probe: (id, deadline) => source.readStatusEvidence(id, deadline),
    observeOwned: (session, deadline) => {
      if (session.sandbox) return source.observeTabWriterV1({ session, pty: session.pty, generation: session.generation,
        ptyStart: session.hostPtyStart ?? source.deliveryPtyStart(session.pty.pid), deadline });
      if (process.platform === 'win32' && !source.deliveryProcessTableFresh()) return null;
      const observed = source.observeTabWriter(session.pty.pid);
      if (observed?.writer && normalizeSessionId(observed.writer.sessionId) !== normalizeSessionId(session.realSessionId
        || [...activeSessions].find(([, s]) => s === session)?.[0])) return null;
      return observed;
    },
  });
  ctx.lookupDeliveryFallback = async (id, deadline, { v1 = false } = {}) => {
    const tabs = live().filter(eligible);
    if (v1) {
      const sandboxed = tabs.filter(tab => tab.sandbox).filter(session => {
        const observed = source.observeTabWriterV1({ session, pty: session.pty, generation: session.generation,
          ptyStart: source.deliveryPtyStart(session.pty.pid), deadline });
        return !observed.uncertain && normalizeSessionId(observed.writer?.sessionId) === normalizeSessionId(id);
      });
      if (sandboxed.length > 1) return { ambiguous: true };
      if (sandboxed.length) return { entry: makeEntry(sandboxed[0], 'descriptor') };
    }
    function find(hint) {
      const found = source.findDeliveryTab(id, tabs, hint);
      if (found.background || found.ambiguous) return found;
      const matches = tabs.filter(tab => {
        const writer = observe(tab.pty?.pid).writer;
        return writer && normalizeSessionId(writer.sessionId) === normalizeSessionId(id);
      });
      if (matches.length > 1) return { ambiguous: true };
      return matches.length ? { tab: matches[0] } : found;
    }
    let found = find();
    if (found.pending && Date.now() < deadline) {
      await bounded(source.refreshProcessTable(), deadline);
      found = find(found.hint);
    }
    return found.tab ? { entry: makeEntry(found.tab, 'descriptor') } : found;
  };
  ctx.pinDelivery = (requestedId, entry, chain, { v1 = false, deadline } = {}) => {
    const session = entry.session;
    const pty = entry.ptyProcess;
    const generation = session.generation;
    let pid = v1 && pty?.pid === 0 ? null : pty?.pid;
    const own = eligible(session);
    let start = own ? (v1 && session.hostPtyStart != null ? session.hostPtyStart : source.deliveryPtyStart(pid)) : null;
    const binding = { tab: session, entry, requestedId, effectiveId: normalizeSessionId(requestedId), reset: null,
      resetAuthorized: false, step: null, observation: null, lastDialog: null, writerIdentity: null, revoked: false,
      ...(v1 ? { deadline } : {}) };
    const sandboxV1 = v1 && session.sandbox;
    const observationForTab = () => sandboxV1
      ? source.observeTabWriterV1({ session, pty, generation, ptyStart: start, deadline: binding.deadline }) : observe(pid);
    function fail(reason, background, deadline = false) {
      const error = new Error(reason);
      error.deliveryRefusal = true;
      error.background = background;
      error.deadline = deadline;
      throw error;
    }
    function valid() {
      if (!live().includes(session) || session.exited || session.generation !== generation || session.pty !== pty) return false;
      if (pid === null && Number.isInteger(pty?.pid) && pty.pid > 0) pid = pty.pid;
      if (pid !== null && pty?.pid !== pid) return false;
      if (session.host != null && session.handle !== entry.handle) return false;
      const currentStart = own ? source.deliveryPtyStart(pid) : null;
      if (start != null && currentStart != null && start !== currentStart) return false;
      start ??= currentStart;
      const direct = matching(requestedId);
      return binding.resetAuthorized || !direct.length || (direct.length === 1 && direct[0] === session);
    }
    function graph(id) {
      if (!projectsDir || !session.projectFolder) return { unresolved: true, reachable: [], candidates: [] };
      let remainingBytes = 512 * 1024 * 1024;
      return resolveContinuationsSync(id, nodeId => {
        const folder = path.join(projectsDir, session.projectFolder);
        const names = fs.readdirSync(folder).filter(name => name.endsWith('.jsonl') && normalizeSessionId(name.slice(0, -6)) === normalizeSessionId(nodeId));
        if (names.length > 1) return null;
        if (!names.length) return { missing: true };
        const file = path.join(folder, names[0]);
        try {
          const stat = fs.statSync(file, { bigint: true });
          const size = Number(stat.size);
          if (size > remainingBytes) return null;
          remainingBytes -= size;
          const cached = indexes.get(file);
          const sameFile = cached?.dev === stat.dev && cached.ino === stat.ino && cached.birthtimeNs === stat.birthtimeNs;
          let index = sameFile && cached.size === stat.size && cached.mtimeNs === stat.mtimeNs ? cached.index : null;
          if (!index) {
            const fd = fs.openSync(file, 'r');
            const buffer = Buffer.alloc(Math.min(64, size));
            let head;
            try { head = buffer.toString('hex', 0, fs.readSync(fd, buffer, 0, buffer.length, 0)); }
            finally { fs.closeSync(fd); }
            let serialized = sameFile && stat.size > cached.size && head.startsWith(cached.head) ? cached.serialized : undefined;
            do {
              serialized = scanContinuationIndex(file, names[0].slice(0, -6), serialized, 1024 * 1024);
              index = JSON.parse(serialized);
            } while (!index.complete && index.bytes < index.size);
            const after = fs.statSync(file, { bigint: true });
            if (after.dev !== stat.dev || after.ino !== stat.ino || after.birthtimeNs !== stat.birthtimeNs
              || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs) return null;
            delete index.pending;
            indexBytes -= indexes.get(file)?.bytes || 0;
            indexes.delete(file);
            const bytes = Buffer.byteLength(serialized);
            indexes.set(file, { size: stat.size, mtimeNs: stat.mtimeNs, dev: stat.dev, ino: stat.ino,
              birthtimeNs: stat.birthtimeNs, head, index, serialized, bytes });
            indexBytes += bytes;
            while (indexes.size > 128 || indexBytes > 32 * 1024 * 1024) {
              const oldest = indexes.keys().next().value;
              indexBytes -= indexes.get(oldest).bytes;
              indexes.delete(oldest);
            }
          }
          return { index: { ...index, ids: index.ids.map(normalizeSessionId), unresolved: index.unresolved || !index.complete } };
        } catch (err) { return err.code === 'ENOENT' ? { missing: true } : null; }
      }, { includeReachable: true });
    }
    function forget() {
      ctx.forgetTranscriptTurn?.(requestedId, binding);
    }
    function resetBookkeeping() {
      const reset = binding.reset;
      const id = normalizeSessionId(session.realSessionId);
      if (!reset || binding.resetCompletionObserved || !valid() || !validId(id) || id === reset.uiId || id === reset.preId) return;
      const file = transcriptPath(session, id);
      if (!file) return;
      let fd;
      try {
        fd = fs.openSync(file, 'r');
        const buffer = Buffer.alloc(64 * 1024);
        const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
        for (const line of buffer.toString('utf8', 0, length).split('\n')) {
          let record;
          try { record = JSON.parse(line); } catch { continue; }
          const at = Date.parse(record.timestamp);
          if (record.type !== 'user' || normalizeSessionId(record.sessionId) !== id || !Number.isFinite(at) || at < reset.enterAt) continue;
          const text = record.message?.content;
          if (typeof text !== 'string') continue;
          const classified = classifyUserText(text);
          if (classified.kind === 'command' && isClearCommand(classified.text)) { binding.resetCompletionObserved = true; return; }
        }
      } catch {} finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch {} } }
    }
    function authorizeWriter(id) {
      if (binding.reset || id === binding.effectiveId) return { ok: true };
      const continuation = graph(binding.effectiveId);
      if (continuation.unresolved || continuation.waitingForIndex) return { outcome: 'unknown' };
      if (continuation.reachable?.includes(id)) return { ok: true };
      if (continuation.incomplete) return { outcome: 'unknown' };
      return { outcome: 'other', reason: `ownership writer names ${id}, outside conversation ${binding.effectiveId}` };
    }
    function inspect() {
      if (!own) return { outcome: 'mine' };
      if (binding.revoked) return { outcome: 'other', reason: WRITER_CHANGED };
      const outcome = inspectOwnership();
      const observed = binding.observation;
      if (!v1 || !observed || observed.uncertain || !observed.identity) return outcome;
      if (binding.writerIdentity !== null && observed.identity !== binding.writerIdentity) {
        binding.revoked = true;
        return { outcome: 'other', reason: WRITER_CHANGED };
      }
      if (outcome.outcome === 'mine' && observed.writer) binding.writerIdentity = observed.identity;
      return outcome;
    }
    function inspectOwnership() {
      resetBookkeeping();
      let observation;
      try { observation = observationForTab(); } catch { return { outcome: 'unknown' }; }
      binding.observation = observation;
      const writer = observation?.writer;
      if (!writer) return { outcome: 'unknown' };
      const id = normalizeSessionId(writer.sessionId);
      const authorization = authorizeWriter(id);
      if (!authorization.ok) return authorization;
      if (binding.reset?.identity && observation.identity !== binding.reset.identity) {
        return { outcome: 'other', reason: 'ownership writer process generation changed after reset' };
      }
      if (observation.uncertain) return { outcome: 'unknown', reason: 'tab writer not proven' };
      if (binding.reset) {
        const reset = binding.reset;
        reset.identity ||= observation.identity;
        if (id === reset.preId) return { outcome: 'mine', lag: true };
        binding.effectiveId = id;
        binding.reset = null;
        binding.resetCompletionObserved = true;
        forget();
        return { outcome: 'mine', writer };
      }
      if (id === binding.effectiveId) return { outcome: 'mine', writer };
      binding.effectiveId = id;
      forget();
      return { outcome: 'mine', writer };
    }
    function check(phase) {
      const boundedWrite = phase === 'text' || v1;
      if (v1 && ctx.lifecycle?.launchAllowed() === false) fail('Switchboard is closing.');
      if (v1) binding.validateAction?.();
      if (v1 && binding.expectedCwd !== undefined) {
        const normalize = require('./trigger-watcher').normalizeCwd;
        if (normalize(session.cwd) === null) fail("this session's cwd could not be determined; refusing rather than risk targeting the wrong session");
        if (normalize(session.cwd) !== normalize(binding.expectedCwd)) fail("expectedCwd does not match this session's actual cwd");
      }
      if (boundedWrite && Number.isFinite(binding.deadline) && Date.now() >= binding.deadline) fail('the delivery deadline passed; no further bytes were written', null, true);
      if (!valid()) fail('the pinned tab/PTY generation binding changed; no further bytes were written');
      if (!(isPtyAlive ? isPtyAlive(pty) : entry.handle.isAlive())) fail('the pinned tab process exited; no further bytes were written');
      if (binding.key === 'escape') binding.observation = null;
      const outcome = inspect();
      if (boundedWrite && Number.isFinite(binding.deadline) && Date.now() >= binding.deadline) fail('the ownership inspection exhausted the delivery deadline; no further bytes were written', null, true);
      if (binding.key === 'escape') {
        if (!own || binding.observation?.supported === false) {
          fail('escape needs a session whose state can be observed here (unsupported on this platform or tab)');
        }
        const writer = binding.observation?.writer;
        const status = writer?.status ?? 'unknown';
        if (status !== 'waiting') fail(`session not waiting on a dialog (status: ${status})`);
        if (outcome.outcome !== 'mine' || !writer || normalizeSessionId(writer.sessionId) !== binding.effectiveId) {
          fail(outcome.reason || 'ownership of the Escape target writer is not mine; nothing was written');
        }
      }
      if (outcome.outcome === 'other') fail(outcome.reason);
      if (outcome.outcome === 'unknown' && (sandboxV1 || entry.keyKind !== 'direct') && !binding.reset) fail('ownership of the pinned alias writer is unknown; no further bytes were written');
      return outcome;
    }
    binding.prepareText = async deadline => {
      while (true) {
        if (Date.now() >= deadline) fail('the ownership wait exhausted the delivery deadline; nothing more was written', null, true);
        if (!valid()) fail('the pinned tab/PTY generation binding changed; nothing more was written');
        if (pid === null) {
          await bounded(new Promise(resolve => setTimeout(resolve, 10)), deadline);
          continue;
        }
        const observation = inspect();
        if (Date.now() >= deadline) fail('the ownership inspection exhausted the delivery deadline; nothing more was written', null, true);
        if (observation.outcome === 'other') fail(observation.reason);
        if (observation.outcome === 'mine' || (!sandboxV1 && entry.keyKind === 'direct') || binding.reset) return;
        if (Date.now() >= deadline) fail('ownership of the pinned alias writer stayed unknown at the deadline; nothing more was written');
        await bounded(source.refreshProcessTable(), Math.min(deadline, Date.now() + 50));
        await bounded(new Promise(resolve => setTimeout(resolve, 10)), deadline);
      }
    };
    binding.admit = async deadline => {
      if (own) {
        let observation;
        try { observation = observationForTab(); } catch {}
        const writer = observation?.writer;
        if (v1 && writer && !observation.uncertain && observation.identity
          && authorizeWriter(normalizeSessionId(writer.sessionId)).ok) binding.writerIdentity ??= observation.identity;
        if (!writer || normalizeSessionId(writer.sessionId) !== normalizeSessionId(requestedId) || observation.hasBackground) {
          const continuation = graph(normalizeSessionId(requestedId));
          for (const candidate of continuation.candidates || []) {
            if (lookup(candidate.sessionId)) continue;
            const background = source.findDeliveryTab(candidate.sessionId, []).background;
            if (background) fail('background session, not attached here', background);
          }
        }
      }
      await binding.prepareText(deadline);
      check();
    };
    binding.beginStep = command => { binding.resetCompletionObserved = false; binding.step = { command, text_written: false, enter_written: false, written: false }; };
    async function waitKeyProcessTable(deadline) {
      if (!own || source.deliveryProcessTableFresh?.() !== false) return;
      try { if (observe(pid)?.supported === false) return; } catch {}
      if (Date.now() >= deadline) fail('process table not fresh', null, true);
      try { await bounded(source.refreshProcessTable(), deadline); }
      catch { fail('process table not fresh'); }
      if (Date.now() >= deadline || !source.deliveryProcessTableFresh()) fail('process table not fresh', null, Date.now() >= deadline);
    }
    binding.prepareKey = async (key, deadline) => {
      binding.key = key;
      binding.deadline = deadline;
      await waitKeyProcessTable(deadline);
      check();
    };
    binding.writeKey = async deadline => {
      await waitKeyProcessTable(deadline);
      handle.write('\x1b');
    };
    binding.resetCompleted = () => { inspect(); return binding.resetCompletionObserved; };
    binding.readId = () => {
      const observed = inspect();
      if (binding.reset || observed.outcome === 'other') return null;
      return binding.effectiveId;
    };
    binding.checkStop = () => check('stop');
    binding.observeName = (admitted = () => true) => {
      try {
        if (!own || binding.revoked || !valid() || pid === null || !admitted()) return null;
        const observed = observationForTab();
        const writer = observed?.writer;
        if (!writer || observed.uncertain || !observed.identity
          || normalizeSessionId(writer.sessionId) !== normalizeSessionId(requestedId)
          || (binding.writerIdentity !== null && observed.identity !== binding.writerIdentity)) return null;
        if (!sandboxV1 && (!admitted() || !source.confirmDeliveryWriter(writer))) return null;
        if (!valid() || start == null || source.deliveryPtyStart(pid) !== start) return null;
        return typeof writer.name === 'string' && writer.name ? writer.name : null;
      } catch { return null; }
    };
    const handle = { isAlive: () => valid() && entry.handle.isAlive(), write(data) {
      const outcome = check(data === '\r' ? 'enter' : 'text');
      const preId = binding.effectiveId;
      const identity = binding.observation?.identity;
      const uiId = normalizeSessionId(session.realSessionId);
      const enterAt = Date.now();
      if (data === '\r' && binding.step.enter_written && isClearCommand(binding.step.command) && binding.resetCompletionObserved) {
        fail('ownership reset completion was observed; recovery Enter was suppressed in the successor');
      }
      entry.handle.write(data);
      if (data !== '\r') binding.step.text_written = true;
      else {
        const firstEnter = !binding.step.enter_written;
        binding.step.enter_written = true;
        binding.step.written = binding.step.text_written;
        if (firstEnter && chain && isClearCommand(binding.step.command)) {
          binding.reset = own ? { preId, identity, uiId, enterAt } : null;
          binding.resetAuthorized = true;
          forget();
        }
      }
      return outcome;
    } };
    const scoped = { ...ctx, delivery: binding, getPtyForSession: () => valid() ? { ...entry, handle } : null,
      isSessionBusy: () => ctx.isSessionBusy(requestedId, binding),
      getComposerState: () => valid() && session.composerState ? { pending: session.composerState.pending, lastInputAt: session.composerState.lastInputAt } : null,
      getInputAttachedAt: () => valid() ? inputAttachedAt(session) : undefined,
      getCliStatus: () => {
        const observed = inspect();
        if (sandboxV1) return observed.outcome === 'mine' && !binding.observation?.uncertain ? binding.observation?.writer : undefined;
        const unavailable = binding.reset || observed.outcome === 'other';
        const status = unavailable ? undefined : ctx.getCliStatus?.(requestedId, binding);
        if (status?.status === 'waiting') binding.lastDialog = status;
        else if (status) binding.lastDialog = null;
        return status || binding.lastDialog || undefined;
      },
      getTranscriptTurn: (_id, cursor) => {
        return ctx.getTranscriptTurn?.(requestedId, cursor, binding) ?? null;
      }, forgetTranscriptTurn: forget,
    };
    return { binding, ctx: scoped, handle };
  };
  if (isPtyAlive) ctx.isPtyAlive = isPtyAlive;
  if (getLiveDescriptor) ctx.getLiveDescriptor = (sessionId) => getLiveDescriptor(resolve(sessionId));
  if ('remote' in deps) Object.defineProperty(ctx, 'remote', {
    get() {
      const remote = deps.remote;
      if (!remote) return undefined;
      return {
        lookup(sessionId) {
          const aliases = remote.indexer.findSessionAliases(sessionId, remote.isEnabled);
          if (!aliases.length) return null;
          if (aliases.length > 1) return { aliases };
          const alias = aliases[0];
          const { sessions, at, error } = remote.indexer.getRemoteSessions(alias);
          const descriptor = sessions.find(s => s && s.sessionId === sessionId);
          if (!descriptor) return null;
          return { alias, descriptor, at, error, maxAgeMs: remote.maxAgeMs };
        },
        send(alias, descriptor, text) { return remote.adapter.send(alias, descriptor, text); },
      };
    },
  });
  // see .ai/contexts/trigger-watcher.md, "Transcript fallback while the descriptor stays busy"
  if (projectsDir) {
    const reader = createTranscriptTurnReader();
    const readPaths = new Map();
    ctx.getTranscriptTurn = (sessionId, compactionCursor, binding) => {
      const session = binding?.tab || lookup(sessionId)?.session;
      if (!session || session.exited || session.host != null || !session.projectFolder) return null;
      const id = binding ? binding.readId() : session.realSessionId || resolve(sessionId);
      if (id == null) return null;
      const filePath = transcriptPath(session, id);
      if (!filePath) return null;
      const key = binding || sessionId;
      const previous = readPaths.get(key);
      if (previous !== undefined && previous !== filePath) reader.forget(previous);
      readPaths.set(key, filePath);
      return reader.read(filePath, compactionCursor);
    };
    ctx.forgetTranscriptTurn = (sessionId, binding) => {
      const key = binding || sessionId;
      const filePath = readPaths.get(key);
      if (filePath === undefined) return;
      readPaths.delete(key);
      reader.forget(filePath);
    };
  }
  if (getCliStatus) {
    ctx.getCliStatus = (sessionId, binding) => {
      const id = binding ? binding.readId() : resolve(sessionId);
      if (id == null) return undefined;
      const session = binding?.tab || lookup(sessionId)?.session;
      if (!session || session.host != null) return undefined;
      return getCliStatus(id);
    };
  }
  return ctx;
}

module.exports = { createTriggerContext, createLocalSessionHandle };
