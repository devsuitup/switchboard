// test/bg-agents-ipc.test.js — the four handlers and the push. See .ai/contexts/bg-agents.md.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { init } = require('../src/main/bg-agents/bg-agents-ipc');

function fakeIpc() {
  const handlers = new Map();
  return { handlers, ipcMain: { handle: (name, fn) => handlers.set(name, fn) } };
}

function strictStopFixture({ after = 'live', changed = false, known = true, liveElsewhereChecked = async () => ({ known: true, live: null }), ...timing } = {}) {
  const { ipcMain, handlers } = fakeIpc(), bg = fakeBgAgents(), reads = [];
  let stopped = false;
  bg.conversationCheck = async (id, options) => {
    reads.push({ id, options });
    return { known, state: 'done', hosted: false, workerLiveness: stopped ? after : 'live',
      sessionIds: stopped && changed ? ['other'] : ['s1'] };
  };
  bg.runVerb = async (...args) => { stopped = true; bg.calls.push(args); return { ok: true }; };
  const ports = init({ ipcMain, bgAgents: bg, activeSessions: new Map(), getMainWindow: () => null,
    log: { warn() {} }, cliSessionState: { liveElsewhereChecked }, ...timing });
  const options = { strict: true, jobId: 'aaaaaaaa', sessionIds: ['s1'], deadline: Date.now() + 1000 };
  return { ports, options, bg, reads, handlers };
}

test('A4c2afix post-stop verification retains the jobs own live process evidence', async () => {
  const h = strictStopFixture({ after: 'dead', liveElsewhereChecked: async () => ({ known: true,
    live: { kind: 'bg', jobId: 'aaaaaaaa', pid: 4242 } }) });
  h.options.deadline = Date.now() + 60;
  const result = await h.ports.runStop('aaaaaaaa', h.options);
  assert.equal(h.bg.calls.filter(call => call[0] === 'stop').length, 1, 'preflight permits stopping the jobs own worker');
  assert.equal(result.ended, false, 'post-stop own live process is not death');
});

for (const dies of [true, false]) test(`A4c2afix bounded background polling dies=${dies}`, async () => {
  let time = Date.now(), polls = 0;
  const timers = new Map();
  const h = strictStopFixture({ now: () => time,
    schedule(fn, ms) { const token = {}; timers.set(token, { fn, ms }); return token; },
    cancel(token) { timers.delete(token); },
  });
  h.options.deadline = time + 100;
  h.bg.conversationCheck = async () => ({ known: true, sessionIds: ['s1'], state: 'done',
    workerLiveness: dies && ++polls >= 4 ? 'dead' : 'live' });
  let result;
  const pending = h.ports.runStop('aaaaaaaa', h.options).then(value => { result = value; });
  for (let step = 0; step < 10 && !result; step++) {
    await new Promise(resolve => setImmediate(resolve));
    if (result) break;
    const entry = timers.entries().next().value;
    assert.ok(entry, 'strict stop must schedule bounded verification');
    const [token, timer] = entry; timers.delete(token); time += timer.ms; timer.fn();
  }
  await pending;
  assert.equal(h.bg.calls.filter(call => call[0] === 'stop').length, 1, 'bounded polling issues exactly one stop');
  assert.equal(result.ended, dies, 'live samples must be retried until death or the deadline');
  assert.equal(timers.size, 0);
  if (!dies) assert.equal(time, h.options.deadline, 'fail closed at the caller deadline');
});

test('A4c2a background ports keep callable unsubscribe and never treat job-done as death', async () => {
  const h = strictStopFixture();
  assert.equal(typeof h.ports, 'function');
  assert.equal(typeof h.ports.checkStop, 'function', 'init must expose guarded checkStop');
  assert.equal(typeof h.ports.runStop, 'function', 'init must expose guarded runStop');
  assert.equal((await h.ports.checkStop('aaaaaaaa', h.options)).ok, true);
  const result = await h.ports.runStop('aaaaaaaa', h.options);
  assert.equal(result.ended, false, 'job-done with a live worker is not death');
  assert.equal(result.ok, false);
  assert.ok(h.reads.every(read => read.options.workerLiveness === 'all'));
  h.ports();
});

for (const [name, settings, ended] of [['dead', { after: 'dead' }, true], ['unknown', { after: 'unknown' }, false],
  ['changed conversation', { after: 'dead', changed: true }, false], ['unreadable', { known: false }, false]]) {
  test(`A4c2a guarded background stop ${name}`, async () => {
    const h = strictStopFixture(settings);
    assert.equal(typeof h.ports.runStop, 'function', 'init must expose guarded runStop');
    assert.equal((await h.ports.runStop('aaaaaaaa', h.options)).ended, ended);
    if (settings.known === false) assert.deepEqual(h.bg.calls, []);
  });
}

test('A4c2a background ownership, continuation and expired deadline refuse before a verb', async () => {
  const h = strictStopFixture({ after: 'dead' });
  assert.equal(typeof h.ports.runStop, 'function', 'init must expose guarded runStop');
  for (const options of [{ ...h.options, jobId: 'bbbbbbbb' }, { ...h.options, sessionIds: ['foreign'] },
    { ...h.options, deadline: 0 }]) assert.equal((await h.ports.runStop('aaaaaaaa', options)).ok, false);
  h.bg.continuationJobCheck = async () => ({ known: true, job: { id: 'bbbbbbbb' } });
  assert.equal((await h.ports.runStop('aaaaaaaa', h.options)).ok, false);
  assert.deepEqual(h.bg.calls, []);
});

function fakeBgAgents() {
  const calls = [];
  let listener = null;
  return {
    calls,
    start: () => { calls.push('start'); return true; },
    reconcile: async () => { calls.push('reconcile'); return { roster: [], daemonReachable: true }; },
    runVerb: async (verb, id) => { calls.push(['verb', verb, id]); return { ok: true }; },
    conversationCheck: () => ({ known: true, state: 'working', hosted: true, sessionIds: ['s-1'] }),
    dispatch: async (fields) => { calls.push(['dispatch', fields]); return { ok: true, id: 'aaaaaaaa' }; },
    liveJobCheck: (sessionId) => { calls.push(['liveJobCheck', sessionId]); return { known: true, job: null }; },
    continuationJobCheck: async () => ({ known: true, job: null }),
    jobCwd: () => '/fake-project',
    onChange: (l) => { listener = l; return () => { listener = null; }; },
    fire: (snap) => listener && listener(snap),
  };
}

function restoreFixture(t, { saved = [{ sessionId: 's1', projectPath: '/restore-project', bg: true, attachJobId: 'aaaaaaaa' }], state = 'working', liveness = 'dead', descriptors = [], verbResult = { ok: true } } = {}) {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  const listeners = new Set();
  const seen = [];
  bg.findRestoreJob = (sid, jobId) => { seen.push(['lookup', sid, jobId]); return { known: true, job: { id: 'aaaaaaaa', sessionId: sid, state } }; };
  bg.conversationCheck = (_id, options) => { seen.push(['check', options]); return { known: true, state, workerLiveness: liveness, hosted: liveness === 'live', sessionIds: ['s1'] }; };
  bg.runVerb = async (...args) => { seen.push(args); return verbResult; };
  const live = { value: descriptors };
  const unsubscribe = init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} }, getSetting: () => ({ openWorkingSet: saved }),
    activeSessions: new Map(), sessionHasPty: () => false, ptyPids: () => [],
    cliSessionState: { readAllDescriptors: () => live.value,
      onDescriptorsChanged: fn => { listeners.add(fn); return () => listeners.delete(fn); },
      liveElsewhereChecked: async () => ({ known: true, live: null }),
    },
  });
  t.after(() => assert.equal(listeners.size, 0, 'descriptor listener released'));
  const restore = handlers.get('restore-background-job');
  assert.equal(typeof restore, 'function', 'B-T7 restore IPC registered');
  return { manual: () => handlers.get('bg-agent-verb')({}, 'respawn', 'aaaaaaaa'),
    handoff: job => unsubscribe.respawnForHandoff(job), restore: (id = 's1', options) => restore({}, id, options), bg, seen, live, listeners,
    publish: value => { live.value = value; for (const fn of listeners) fn(); } };
}

test('restore refuses a held project without respawning and attachOnly remains available', async t => {
  const { projectOperationGate } = require('../src/main/shared/project-operation-gate');
  const h = restoreFixture(t, { descriptors: [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }] });
  const held = projectOperationGate.hold('/restore-project');
  t.after(() => held.release());
  const result = await h.restore();
  assert.equal(result.action, 'refuse', 'held project must refuse restore-background-job');
  assert.match(result.reason, /project.*operation|being deleted/i);
  assert.equal(h.seen.some(c => c[0] === 'respawn'), false);
  held.release();
  assert.equal((await h.restore()).action, 'attach');
  h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1', pid: 4242 }]);
});

test('attachOnly can attach a live background worker in a held project', async t => {
  const { projectOperationGate } = require('../src/main/shared/project-operation-gate');
  const h = restoreFixture(t, { liveness: 'live', descriptors: [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }] });
  const held = projectOperationGate.hold('/restore-project');
  t.after(() => held.release());
  assert.equal((await h.restore('s1', { attachOnly: true })).action, 'attach');
});

test('manual respawn refuses the saved project hold and releases its reservation after acknowledgement', async t => {
  const { projectOperationGate } = require('../src/main/shared/project-operation-gate');
  const h = restoreFixture(t, { state: 'stopped' });
  const held = projectOperationGate.hold('/restore-project');
  t.after(() => held.release());
  const refused = await h.manual();
  assert.equal(refused.ok, false, 'held saved project must refuse manual respawn');
  assert.match(refused.error, /project.*operation|being deleted/i);
  assert.equal(h.seen.some(call => call[0] === 'respawn'), false);
  held.release();
  let acknowledge, started;
  const launching = new Promise(resolve => { started = resolve; });
  h.bg.runVerb = () => { started(); return new Promise(resolve => { acknowledge = resolve; }); };
  const pending = h.manual();
  await launching;
  const during = projectOperationGate.hold('/restore-project');
  t.after(() => during.release());
  let ready = false;
  during.ready.then(() => { ready = true; });
  await Promise.resolve();
  assert.equal(ready, false, 'manual respawn must reserve the saved project until acknowledgement');
  acknowledge({ ok: true });
  assert.equal((await pending).ok, true);
  await during.ready;
  assert.equal(ready, true);
  h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1', pid: 4242 }]);
});

for (const saved of [[], [{ sessionId: 's1' }]]) {
  test(`B-T7 refuses ${saved.length ? 'non-bg' : 'absent'} saved entry before reading jobs`, async t => {
    const h = restoreFixture(t, { saved });
    const result = await h.restore();
    assert.equal(result.action, 'refuse');
    assert.match(result.reason, /saved.*background|background.*working set/i);
    assert.deepEqual(h.seen, []);
  });
}

test('B-T7 ambiguous legacy lookup names both matching job ids without invoking a verb', async t => {
  const h = restoreFixture(t, { saved: [{ sessionId: 's1', bg: true }] });
  h.bg.findRestoreJob = () => ({ known: false, reason: 'multiple records: aaaaaaaa, bbbbbbbb' });
  const result = await h.restore();
  assert.equal(result.action, 'refuse');
  assert.match(result.reason, /aaaaaaaa.*bbbbbbbb/);
  assert.deepEqual(h.seen, []);
});

for (const state of ['working', 'blocked', 'running', 'done', 'failed', 'stopped']) {
  for (const liveness of ['live', 'dead', 'unknown']) {
    test(`B main restore ${state}/${liveness} follows the classifier and checked verb`, async t => {
      const h = restoreFixture(t, { state, liveness, descriptors: [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }] });
      const result = await h.restore();
      const shouldRespawn = liveness === 'dead' && ['working', 'running', 'done', 'failed'].includes(state);
      const shouldAttach = liveness === 'live' || shouldRespawn;
      assert.equal(result.action, shouldAttach ? 'attach' : 'refuse');
      assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), shouldRespawn ? [['respawn', 'aaaaaaaa', {}]] : []);
      assert.ok(h.seen.some(call => call[0] === 'check' && call[1]?.workerLiveness === 'all'), 'S1a classifies every restore state');
      if (shouldRespawn) {
        assert.equal(h.listeners.size, 1, 'the descriptor present before the CLI call cannot release its marker');
        h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1', pid: 4242 }]);
        assert.equal(h.listeners.size, 0, 'a different pid releases the marker');
      }
      if (!shouldRespawn && liveness === 'dead') assert.equal(result.recovery, 'respawn');
      if (!shouldAttach) assert.match(result.reason, new RegExp(`aaaaaaaa.*${state}`));
    });
  }
}

for (const state of ['working', 'done', 'stopped', 'failed']) {
  test(`1033fix2 ${state}: publication during the CLI call immediately releases the hold`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = restoreFixture(t, { state });
    let calls = 0;
    h.bg.runVerb = async () => {
      calls++;
      await new Promise(resolve => setImmediate(resolve));
      h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1', pid: 4242 }]);
      return { ok: true };
    };
    assert.equal((await h.manual()).ok, true);
    assert.equal(h.listeners.size, 0, 'a worker published during the CLI call must immediately release the hold');
    h.publish([]);
    assert.equal((await h.manual()).ok, true);
    assert.equal(calls, 2, 'a worker that already died must permit a fresh manual respawn');
  });
}

test('1033fix2 updating the held session id cannot release on a previously unrelated bg pid', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = { kind: 'bg', sessionId: 'new-session', pid: 4242 };
  const h = restoreFixture(t, { descriptors: [old] });
  await h.manual();
  assert.deepEqual(await h.handoff({ id: 'aaaaaaaa', sessionId: 'new-session' }), { ok: true, attached: true });
  assert.equal(h.listeners.size, 1, 'a pid present before the CLI call must stay old after the job session id changes');
  h.publish([]);
  await h.manual();
  assert.equal(h.seen.filter(call => call[0] === 'respawn').length, 1, 'the old unrelated pid must not enable another respawn');
  h.publish([{ ...old, pid: 4243 }]);
  assert.equal(h.listeners.size, 0, 'a genuinely new pid matching the updated session id releases the hold');
});

test('1033fix2 an unreadable pre-CLI snapshot retains the hold until expiry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  const listeners = new Set();
  let unreadable = true;
  bg.conversationCheck = () => ({ known: true, state: 'done', hosted: false, sessionIds: [] });
  bg.runVerb = async () => { bg.calls.push(['respawn']); unreadable = false; return { ok: true }; };
  init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} },
    cliSessionState: {
      readAllDescriptors: () => { if (unreadable) throw Error('snapshot unavailable'); return [{ kind: 'bg', jobId: 'aaaaaaaa', pid: 4242 }]; },
      onDescriptorsChanged: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    },
  });
  const click = () => handlers.get('bg-agent-verb')({}, 'respawn', 'aaaaaaaa');
  await click();
  t.mock.timers.tick(14999);
  await click();
  assert.equal(bg.calls.length, 1, 'snapshot failure must retain the full conservative window');
  assert.equal(listeners.size, 1);
  t.mock.timers.tick(1);
  await click();
  assert.equal(bg.calls.length, 2);
  t.mock.timers.tick(15000);
  assert.equal(listeners.size, 0);
});

test('B dead worker respawn repeats the existing conversation guard', async t => {
  const h = restoreFixture(t);
  let checks = 0;
  h.bg.conversationCheck = () => (++checks === 1
    ? { known: true, state: 'working', workerLiveness: 'dead', hosted: false, sessionIds: ['s1'] }
    : { known: false, reason: 'interactive process now owns conversation' });
  const result = await h.restore();
  assert.equal(result.action, 'refuse');
  assert.match(result.reason, /aaaaaaaa.*working.*interactive process/);
  assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), []);
});

test('B respawn waits for its own bg descriptor then releases its listener', async t => {
  const h = restoreFixture(t);
  let started;
  const invoked = new Promise(resolve => { started = resolve; });
  h.bg.runVerb = async () => { started(); return { ok: true }; };
  const result = h.restore();
  await invoked;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.listeners.size, 2, 'attachment and the respawn marker both observe publication');
  h.publish([{ kind: 'interactive', sessionId: 's1' }, { kind: 'bg', jobId: 'bbbbbbbb', sessionId: 's1' }]);
  assert.equal(h.listeners.size, 2, 'neither interactive nor another job is attachment proof');
  h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }]);
  assert.deepEqual(await result, { action: 'attach', sessionId: 's1', jobId: 'aaaaaaaa' });
});

test('B missing descriptor after 15 seconds reports respawned-not-attached', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = restoreFixture(t);
  const result = h.restore();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(14999);
  assert.equal(h.listeners.size, 2, 'attachment and the respawn marker share the fifteen-second bound');
  t.mock.timers.tick(1);
  assert.deepEqual(await result, { action: 'respawned-not-attached', jobId: 'aaaaaaaa' });
});

test('B uncertain CLI failure is visible without waiting for attachment and releases its marker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = restoreFixture(t, { verbResult: { ok: false, error: 'cannot open: running in another terminal' } });
  const result = await h.restore();
  assert.equal(result.action, 'refuse');
  assert.match(result.reason, /aaaaaaaa.*working.*running in another terminal/);
  assert.match(result.reason, /unknown.*Agents view/);
  t.mock.timers.tick(15000);
});

test('B GUARD overlapping restore requests share one respawn', async t => {
  const h = restoreFixture(t, { descriptors: [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }] });
  const results = await Promise.all([h.restore(), h.restore()]);
  assert.equal(results[0].action, 'attach');
  assert.equal(results[1].action, 'attach');
  assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), [['respawn', 'aaaaaaaa', {}]]);
  assert.equal(h.listeners.size, 1, 'overlapping restores retain the marker for the existing descriptor');
  h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1', pid: 4242 }]);
});

test('B GUARD attach-only retry cannot respawn a dead worker', async t => {
  const h = restoreFixture(t);
  assert.equal((await h.restore('s1', { attachOnly: true })).action, 'refuse');
  assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), []);
});

for (const verb of ['respawn', 'rm', 'stop']) {
  test(`A-T8 ${verb === 'respawn' ? 'RED' : 'GUARD'} open-window refusal uses ${verb}'s wording`, async () => {
    const { handlers, ipcMain } = fakeIpc();
    const bg = fakeBgAgents();
    bg.conversationCheck = () => ({ known: true, hosted: false, state: 'running', sessionIds: ['s1'] });
    init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} }, activeSessions: new Map([['s1', {}]]) });
    for (const channel of ['check-bg-agent-verb', 'bg-agent-verb']) {
      const result = await handlers.get(channel)({}, verb, 'abcdef12');
      assert.equal(result.ok, false);
      assert.match(result.error, verb === 'stop' ? /not stopped$/ : verb === 'rm' ? /then retry Delete$/ : /then retry Respawn$/);
      if (verb !== 'rm') assert.doesNotMatch(result.error, /retry Delete/);
    }
    assert.deepEqual(bg.calls.filter(call => Array.isArray(call) && call[0] === 'verb'), []);
  });
}

for (const verb of ['stop', 'rm', 'respawn']) {
  for (const attachJobId of ['abcdef12', 'ABCDEF12', '00000000']) {
    test(`A11 ${verb} exempts only its own attach client (${attachJobId})`, async () => {
      const { handlers, ipcMain } = fakeIpc();
      const bg = fakeBgAgents();
      bg.conversationCheck = () => ({ known: true, hosted: false, state: 'done', sessionIds: ['s1'] });
      init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} },
        activeSessions: new Map([['s1', { isAttach: true, attachJobId }]]),
        cliSessionState: { liveElsewhereChecked: async () => ({ known: true, live: null }) },
        sessionHasPty: () => false, ptyPids: () => [],
      });
      const allowed = verb === 'stop' && attachJobId.toLowerCase() === 'abcdef12';
      const preview = await handlers.get('check-bg-agent-verb')({}, verb, 'abcdef12');
      assert.equal(preview.ok, allowed, 'only Stop ignores its own attach tab');
      if (verb === 'stop' && !allowed) {
        assert.match(preview.error, /not stopped/);
        assert.doesNotMatch(preview.error, /Delete/);
      }
      assert.deepEqual(await handlers.get('bg-agent-verb')({}, verb, 'abcdef12'), preview);
      assert.deepEqual(bg.calls.filter(call => Array.isArray(call) && call[0] === 'verb'),
        allowed ? [['verb', 'stop', 'abcdef12']] : []);
    });
  }
}

test('Stop refusal retains em dashes within the backend reason', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  bg.conversationCheck = () => ({ known: true, hosted: false, state: 'done', sessionIds: ['s1'] });
  bg.liveJobCheck = () => ({ known: false, reason: 'daemon unavailable — state read failed — retry later' });
  init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} } });
  const expected = { ok: false, error: 'cannot tell whether a background job is still running this session (daemon unavailable — state read failed — retry later) — not stopped' };
  assert.deepEqual(await handlers.get('check-bg-agent-verb')({}, 'stop', 'abcdef12'), expected);
  assert.deepEqual(await handlers.get('bg-agent-verb')({}, 'stop', 'abcdef12'), expected);
  assert.deepEqual(bg.calls.filter(call => Array.isArray(call) && call[0] === 'verb'), []);
});

test('get-bg-agents arms the watchers then reconciles; the verbs pass straight through', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} } });
  assert.deepEqual(await handlers.get('get-bg-agents')({}), { roster: [], daemonReachable: true });
  assert.deepEqual(bg.calls, ['start', 'reconcile']);
  assert.deepEqual(await handlers.get('bg-agent-verb')({}, 'stop', 'aaaaaaaa'), { ok: true });
  assert.deepEqual(await handlers.get('dispatch-bg-agent')({}, { prompt: 'p', cwd: '/x' }), { ok: true, id: 'aaaaaaaa' });
  assert.deepEqual(bg.calls.slice(2), [['verb', 'stop', 'aaaaaaaa'], ['dispatch', { prompt: 'p', cwd: '/x' }]]);
});

test('a roster change is pushed only after an Agents request, and skipped when the window is gone', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  const sent = [];
  let window = { isDestroyed: () => false, webContents: { send: (ch, payload) => sent.push([ch, payload]) } };
  init({ ipcMain, bgAgents: bg, getMainWindow: () => window, log: { warn() {} } });
  bg.fire({ roster: [], daemonReachable: false });
  assert.deepEqual(sent, [], 'initialization must not subscribe to the roster');
  await handlers.get('get-bg-agents')({});
  bg.fire({ roster: [{ id: 'aaaaaaaa' }], daemonReachable: true });
  assert.deepEqual(sent, [['bg-agents-changed', { roster: [{ id: 'aaaaaaaa' }], daemonReachable: true }]]);
  window = null;
  bg.fire({ roster: [], daemonReachable: false });
  assert.equal(sent.length, 1);
});

test('get-bg-agents restores the push after stop() cleared it, without ever doubling it', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const listeners = new Set();
  const bg = {
    start: () => true,
    reconcile: async () => ({ roster: [], daemonReachable: true }),
    onChange: (l) => { listeners.add(l); return () => listeners.delete(l); },
    stop: () => listeners.clear(),
  };
  const sent = [];
  const window = { isDestroyed: () => false, webContents: { send: (ch, payload) => sent.push([ch, payload]) } };
  init({ ipcMain, bgAgents: bg, getMainWindow: () => window, log: { warn() {} } });
  await handlers.get('get-bg-agents')({});
  bg.stop();
  await handlers.get('get-bg-agents')({});
  for (const l of listeners) l({ roster: [], daemonReachable: true });
  assert.deepEqual(sent, [['bg-agents-changed', { roster: [], daemonReachable: true }]]);
});

test('window close releases the roster subscription and a reopened window can subscribe once', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const listeners = new Set();
  const bg = {
    start: () => true,
    reconcile: async () => ({ roster: [], daemonReachable: true }),
    onChange: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const sent = [];
  let window = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push([channel, payload]) } };
  const close = init({ ipcMain, bgAgents: bg, getMainWindow: () => window, log: { warn() {} } });
  assert.equal(listeners.size, 0);
  await handlers.get('get-bg-agents')({});
  assert.equal(listeners.size, 1);
  close();
  close();
  window = null;
  assert.equal(listeners.size, 0);
  window = { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push([channel, payload]) } };
  await handlers.get('get-bg-agents')({});
  await handlers.get('get-bg-agents')({});
  assert.equal(listeners.size, 1);
  for (const listener of listeners) listener({ roster: [], daemonReachable: true });
  assert.equal(sent.length, 1);
  close();
});

test('bg-agent-live-job answers liveJobCheck for the id, coerced to a string', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} } });
  assert.deepEqual(await handlers.get('bg-agent-live-job')({}, 'S-1'), { known: true, job: null });
  await handlers.get('bg-agent-live-job')({}, undefined);
  await handlers.get('bg-agent-live-job')({}, { toString: () => 'x' });
  assert.deepEqual(bg.calls, [['liveJobCheck', 'S-1'], ['liveJobCheck', ''], ['liveJobCheck', 'x']]);
});

for (const verb of ['rm', 'respawn', 'stop']) {
  for (const scenario of ['unknown', 'hosted', 'own', 'external', 'unreadable', 'throwing', 'allowed']) {
    test(`PR6 check-only and execution agree for ${verb}: ${scenario}`, async () => {
      const { handlers, ipcMain } = fakeIpc();
      const bg = fakeBgAgents();
      bg.liveJobCheck = () => ({ known: true, job: null });
      bg.conversationCheck = () => {
        if (scenario === 'throwing') throw new Error('job read failed');
        return scenario === 'unknown' ? { known: false, reason: 'unreadable state' }
          : { known: true, hosted: scenario === 'hosted', state: 'working', sessionIds: ['s-1'] };
      };
      init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} },
        activeSessions: new Map(scenario === 'own' ? [['s-1', {}]] : []),
        cliSessionState: { liveElsewhereChecked: async () => scenario === 'unreadable'
          ? { known: false, reason: 'descriptor read failed' }
          : { known: true, live: scenario === 'external' ? { pid: 42 } : null } },
        sessionHasPty: () => false, ptyPids: () => [],
      });
      const checkOnly = handlers.get('check-bg-agent-verb');
      assert.equal(typeof checkOnly, 'function', 'check-only IPC must be registered');
      const preview = await checkOnly({}, verb, 'aaaaaaaa');
      assert.deepEqual(bg.calls, [], 'check-only must never invoke a verb or reconcile');
      const execution = await handlers.get('bg-agent-verb')({}, verb, 'aaaaaaaa');
      assert.deepEqual(preview, execution);
      const allowed = scenario === 'allowed' || (verb === 'stop' && ['unknown', 'hosted', 'throwing'].includes(scenario));
      assert.equal(preview.ok, allowed);
      assert.deepEqual(bg.calls, allowed ? [['verb', verb, 'aaaaaaaa']] : []);
    });
  }
}

test('PR6 execution rechecks a job that becomes hosted after an allowed preview', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  let hosted = false;
  bg.conversationCheck = () => ({ known: true, hosted, state: 'working', sessionIds: [] });
  init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} } });
  assert.equal(typeof handlers.get('check-bg-agent-verb'), 'function');
  assert.deepEqual(await handlers.get('check-bg-agent-verb')({}, 'rm', 'aaaaaaaa'), { ok: true });
  hosted = true;
  assert.deepEqual(await handlers.get('bg-agent-verb')({}, 'rm', 'aaaaaaaa'),
    { ok: false, error: 'cannot delete a working session; stop it first' });
  assert.deepEqual(bg.calls, []);
});

test('PR6 check-only rejects unsupported verbs and malformed ids without reading jobs', async () => {
  const { handlers, ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  bg.conversationCheck = () => { throw new Error('must not read an invalid request'); };
  init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} } });
  const check = handlers.get('check-bg-agent-verb');
  assert.equal(typeof check, 'function');
  for (const verb of ['attach', 'transcript', 'bogus', null]) {
    assert.deepEqual(await check({}, verb, 'aaaaaaaa'), { ok: false, error: `unknown verb: ${String(verb)}` });
  }
  for (const id of ['../jobs', 'AAAAAAAA', '', null, {}]) {
    assert.deepEqual(await check({}, 'stop', id), { ok: false, error: 'invalid background session id' });
  }
  assert.deepEqual(bg.calls, []);
});

test('PR6 preload forwards the check-only verb and id without invoking execution', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const calls = [];
  let api;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8'), {
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
      ipcRenderer: { invoke: async (...args) => { calls.push(args); return { ok: true }; } } }),
    process: { platform: 'win32', argv: [] },
  }, { filename: path.join(__dirname, '..', 'preload.js') });
  assert.equal(typeof api.checkBgAgentVerb, 'function');
  assert.deepEqual(await api.checkBgAgentVerb('rm', 'aaaaaaaa'), { ok: true });
  assert.deepEqual(calls, [['check-bg-agent-verb', 'rm', 'aaaaaaaa']]);
  assert.equal(typeof api.restoreBackgroundJob, 'function');
  await api.restoreBackgroundJob('s1', { attachOnly: true });
  assert.deepEqual(calls[1], ['restore-background-job', 's1', { attachOnly: true }]);
});


test('S2 shared checked respawn matches a descriptor without jobId using full job identity', async t => {
  const h = restoreFixture(t, { state: 'stopped', descriptors: [{ kind: 'bg', sessionId: 's1' }] });
  assert.deepEqual(await h.handoff({ id: 'aaaaaaaa', sessionId: 's1' }), { ok: true, attached: true });
  assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), [['respawn', 'aaaaaaaa', {}]]);
  assert.equal(h.listeners.size, 1, 'a legacy descriptor present at hold start is retained');
  h.publish([{ kind: 'bg', sessionId: 's1', pid: 4242 }]);
});

for (const failure of ['refuse', 'fail', 'throw']) {
  test('S2 shared checked respawn preserves failure kind: ' + failure, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const h = restoreFixture(t, { state: 'stopped', verbResult: { ok: false, error: 'verb failed' } });
    if (failure === 'refuse') h.bg.conversationCheck = () => ({ known: false, reason: 'unknown owner' });
    if (failure === 'throw') h.bg.runVerb = async () => { throw new Error('verb threw'); };
    const result = await h.handoff({ id: 'aaaaaaaa', sessionId: 's1' });
    assert.equal(result.ok, false);
    assert.equal(result.refused === true, failure === 'refuse');
    assert.match(result.error, failure === 'refuse' ? /unknown owner/ : failure === 'fail' ? /verb failed/ : /verb threw/);
    if (failure === 'refuse') assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), []);
    if (failure !== 'refuse') {
      assert.match(result.error, /unknown.*Agents view/);
      t.mock.timers.tick(15000);
    }
  });
}

for (const verb of ['rm', 'respawn']) {
  test('S2d GUARD Agents-view ' + verb + ' keeps its conversationCheck ids', async () => {
    const { handlers, ipcMain } = fakeIpc();
    const bg = fakeBgAgents();
    const checked = [];
    bg.conversationCheck = () => ({ known: true, state: 'stopped', hosted: false, workerLiveness: 'dead',
      sessionIds: ['listed-id'], resumeTarget: 'extra-id' });
    init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} }, activeSessions: new Map(),
      sessionHasPty: () => false, ptyPids: () => [],
      cliSessionState: { liveElsewhereChecked: async sid => {
        checked.push(sid);
        return { known: true, live: sid === 'extra-id' ? { pid: 777 } : null };
      } },
    });
    assert.equal((await handlers.get('check-bg-agent-verb')({}, verb, 'aaaaaaaa', ['extra-id'])).ok, true);
    assert.equal((await handlers.get('bg-agent-verb')({}, verb, 'aaaaaaaa', ['extra-id'])).ok, true);
    assert.deepEqual(checked, ['listed-id', 'listed-id']);
    assert.deepEqual(bg.calls.filter(call => call[0] === 'verb'), [['verb', verb, 'aaaaaaaa']]);
  });
}

test('S2d checked handoff lowercases and deduplicates extra conversation ids', async () => {
  const { ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  const checked = [];
  bg.conversationCheck = () => ({ known: true, state: 'stopped', hosted: false, workerLiveness: 'dead', sessionIds: ['S-1'] });
  const unsubscribe = init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} }, activeSessions: new Map(),
    sessionHasPty: () => false, ptyPids: () => [],
    cliSessionState: { readAllDescriptors: () => [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's-1' }],
      onDescriptorsChanged: () => () => {},
      liveElsewhereChecked: async sid => { checked.push(sid); return { known: true, live: null }; } },
  });
  assert.deepEqual(await unsubscribe.respawnForHandoff({ id: 'aaaaaaaa', sessionId: 's-1' }, ['s-1', 'EXTRA-ID', 'extra-id']),
    { ok: true, attached: true });
  assert.deepEqual(checked, ['s-1', 'extra-id']);
});

for (const outcome of ['succeeded', 'refused', 'threw']) {
for (const scenario of ['manual with extra ids', 'manual without extra ids', 'handoff with new extra ids']) {
  test('1020fix5 joining ' + scenario + ' after flight ' + outcome, async () => {
    const { handlers, ipcMain } = fakeIpc();
    const bg = fakeBgAgents();
    const checks = [], ids = [];
    let release, started;
    const running = new Promise(resolve => { started = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    bg.conversationCheck = async (_id, options) => {
      checks.push(options.workerLiveness);
      if (checks.length === 1 && outcome === 'refused') {
        started();
        await wait;
        return { known: false, reason: 'first flight refused' };
      }
      return { known: true, state: 'done', hosted: false, workerLiveness: 'dead', sessionIds: ['s1'] };
    };
    bg.runVerb = async () => {
      bg.calls.push(['verb']); started(); await wait;
      if (outcome === 'threw' && bg.calls.filter(call => call[0] === 'verb').length === 1) throw Error('first verb threw');
      return { ok: true };
    };
    let extraLive = false;
    const unsubscribe = init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} },
      activeSessions: new Map(), sessionHasPty: () => false, ptyPids: () => [],
      cliSessionState: { readAllDescriptors: () => [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }],
        onDescriptorsChanged: () => () => {},
        liveElsewhereChecked: async sid => { ids.push(sid); return { known: true, live: extraLive && sid === 'extra' ? { pid: 777 } : null }; } },
    });
    const job = { id: 'aaaaaaaa', sessionId: 's1' };
    const first = (scenario.startsWith('manual') ? handlers.get('bg-agent-verb')({}, 'respawn', job.id)
      : unsubscribe.respawnForHandoff(job, ['s1'])).catch(error => ({ ok: false, error: error.message }));
    await running;
    const second = unsubscribe.respawnForHandoff(job, scenario === 'manual without extra ids' ? [] : ['EXTRA']);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(checks.length, 1, 'the joiner must wait for the flight');
    extraLive = true;
    release();
    const firstResult = await first;
    assert.equal(firstResult.ok, outcome === 'succeeded');
    const result = await second;
    if (outcome === 'threw') {
      assert.equal(checks.length, 1, 'an uncertain flight must satisfy every joiner without another check');
      assert.equal(result.ok, false);
      assert.match(result.error, /unknown.*first verb threw.*Agents view/);
      assert.equal(ids.includes('extra'), false, 'uncertainty must not run a second guard');
      assert.equal(bg.calls.filter(call => call[0] === 'verb').length, 1);
      return;
    }
    if (outcome === 'succeeded') {
      assert.equal(checks.length, 1, 'a successful flight must satisfy every joiner');
      assert.equal(result.ok, true);
      assert.equal(result.attached, true);
      assert.equal(ids.includes('extra'), false, 'success must not run a second guard');
      assert.equal(bg.calls.filter(call => call[0] === 'verb').length, 1);
      return;
    }
    assert.equal(checks.length, 2, 'different parameters must run their own check');
    assert.deepEqual(checks, scenario.startsWith('manual') ? [true, 'all'] : ['all', 'all']);
    assert.equal(result.ok, scenario === 'manual without extra ids');
    if (scenario !== 'manual without extra ids') {
      assert.equal(result.refused, true);
      assert.ok(ids.includes('extra'), 'the new extra id must be checked');
    }
    assert.equal(bg.calls.filter(call => call[0] === 'verb').length,
      scenario === 'manual without extra ids' ? 1 : 0, 'only a permitted joiner may retry');
  });
}
}

test('1020fix4 compatible subset joins the same respawn result', async () => {
  const { ipcMain } = fakeIpc();
  const bg = fakeBgAgents();
  let release, started, checks = 0;
  const running = new Promise(resolve => { started = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  bg.conversationCheck = () => {
    checks++;
    return { known: true, state: 'done', hosted: false, workerLiveness: 'dead', sessionIds: ['s1'] };
  };
  bg.runVerb = async () => { bg.calls.push(['verb']); started(); await wait; return { ok: true }; };
  const unsubscribe = init({ ipcMain, bgAgents: bg, getMainWindow: () => null, log: { warn() {} },
    activeSessions: new Map(), sessionHasPty: () => false, ptyPids: () => [],
    cliSessionState: { readAllDescriptors: () => [{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1' }],
      onDescriptorsChanged: () => () => {}, liveElsewhereChecked: async () => ({ known: true, live: null }) },
  });
  const job = { id: 'aaaaaaaa', sessionId: 's1' };
  const first = unsubscribe.respawnForHandoff(job, ['EXTRA', 'other']);
  await running;
  const second = unsubscribe.respawnForHandoff(job, ['extra', 'EXTRA']);
  release();
  assert.deepEqual(await Promise.all([first, second]), [{ ok: true, attached: true }, { ok: true, attached: true }]);
  assert.equal(checks, 1);
  assert.deepEqual(bg.calls.filter(call => call[0] === 'verb'), [['verb']]);
});

for (const [name, setup] of [
  ['the job record', bg => { bg.jobCwd = id => id === 'aaaaaaaa' ? '/restore-project' : null; }],
  ['the Agents roster', bg => { bg.jobCwd = () => null; bg.getSnapshot = () => ({ roster: [{ id: 'aaaaaaaa', cwd: '/restore-project' }] }); }],
]) {
  test(`#1276 manual respawn of a job never saved is admitted through its project from ${name}`, async t => {
    const { projectOperationGate } = require('../src/main/shared/project-operation-gate');
    const h = restoreFixture(t, { saved: [], state: 'blocked' });
    setup(h.bg);
    const held = projectOperationGate.holdTree('/restore-project');
    t.after(() => held.release());
    const refused = await h.manual();
    assert.equal(refused.ok, false);
    assert.match(refused.error, /project.*operation/i);
    assert.equal(h.seen.some(call => call[0] === 'respawn'), false);
    held.release();
    let acknowledge, started;
    const launching = new Promise(resolve => { started = resolve; });
    h.bg.runVerb = (...args) => { h.seen.push(args); started(); return new Promise(resolve => { acknowledge = resolve; }); };
    const pending = h.manual();
    await launching;
    const deletion = projectOperationGate.hold('/restore-project');
    let drained = false;
    deletion.ready.then(() => { drained = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drained, false, 'the respawn holds its admission until it ends');
    acknowledge({ ok: true });
    assert.equal((await pending).ok, true);
    await deletion.ready;
    deletion.release();
    h.publish([{ kind: 'bg', jobId: 'aaaaaaaa', sessionId: 's1', pid: 4242 }]);
  });
}

test('#1276 manual respawn of a job whose project is unknown is refused', async t => {
  const h = restoreFixture(t, { saved: [], state: 'blocked' });
  h.bg.jobCwd = () => null;
  const result = await h.manual();
  assert.equal(result.ok, false);
  assert.match(result.error, /project/i);
  assert.equal(h.seen.some(call => call[0] === 'respawn'), false);
});

for (const [state, attachOnly, ended] of [['stopped', false, true], ['blocked', false, false], ['done', true, true], ['working', true, false]]) {
  test(`1023 restore marks a dead ${state} worker as gone${ended ? ' and the job as ended' : ''} (attachOnly=${attachOnly})`, async t => {
    const h = restoreFixture(t, { state });
    const result = await h.restore('s1', attachOnly ? { attachOnly: true } : undefined);
    assert.equal(result.action, 'refuse');
    assert.equal(result.workerGone, true);
    assert.equal(result.ended, ended ? true : undefined);
    assert.deepEqual(h.seen.filter(call => call[0] === 'respawn'), []);
  });
}

test('1023 an unknown worker liveness is neither gone nor ended', async t => {
  const h = restoreFixture(t, { state: 'stopped', liveness: 'unknown' });
  const result = await h.restore();
  assert.equal(result.action, 'refuse');
  assert.equal(result.workerGone, undefined);
  assert.equal(result.ended, undefined);
});
