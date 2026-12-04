const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const sessionTransitions = require('../session-transitions');
const { detectSubagentTransitions, init } = sessionTransitions;
const { createTaskRegistry } = require('../public/task-registry');
const taskFixture = require('./fixtures/cli-tasks-2.1.296.json');

// detectSubagentTransitions arms the settle tick on every call. These tests
// drive the scan by hand, so a real 5 s timer would be a phantom that could
// fire onto an unrelated later test under CI load. Stub it out for the file:
// nothing here needs setTimeout, and the tick has its own suite.
const realSetTimeout = globalThis.setTimeout;
test.before(() => { globalThis.setTimeout = () => ({ unref() {} }); });
test.after(() => { globalThis.setTimeout = realSetTimeout; });

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'switchboard-st-'));
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

for (const kind of ['clear', 'fork']) {
  test(`shipped ${kind} detection moves CLI tasks without retaining an owner alias`, () => {
    const tmp = mkTmp();
    try {
      const folder = 'task-transition';
      fs.mkdirSync(path.join(tmp, folder));
      const registry = createTaskRegistry();
      registry.ingest('old-id', taskFixture.use);
      registry.ingest('old-id', taskFixture.launch);
      const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
      const wiring = main.split('\n').find(line => line.includes('rekeyActivity:'));
      const { rekeyActivity } = require('node:vm').runInNewContext('({' + wiring + '})', {
        activityReporter: { rekey() {} }, taskRecords: registry,
      });
      const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine', rekeyActivity });
      activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));
      if (kind === 'clear') writeClearTranscript(path.join(tmp, folder), 'new-id');
      else fs.writeFileSync(path.join(tmp, folder, 'new-id.jsonl'), JSON.stringify({ type: 'user', forkedFrom: { sessionId: 'old-id' } }) + '\n');
      sessionTransitions.detectSessionTransitions(folder);
      assert.equal(activeSessions.has('new-id'), true);
      assert.equal(registry.agents('new-id').length, 1);
      registry.note('old-id', 'old-agent', 'local-transcript');
      assert.deepEqual(registry.agents('old-id').map(t => t.id), ['old-agent']);
      registry.ownerDied('old-id');
      assert.equal(registry.agents('new-id').length, 1);
    } finally { cleanup(tmp); }
  });
}

/** Build a mock mainWindow that records every webContents.send call. */
function makeMockWindow() {
  const events = [];
  return {
    isDestroyed: () => false,
    webContents: {
      send: (channel, payload, ...rest) => events.push({ channel, payload, args: [payload, ...rest] }),
    },
    _events: events,
  };
}

/** Initialize the module with mocks. Returns the recorded-events array. */
function setupModule() {
  const win = makeMockWindow();
  init({
    PROJECTS_DIR: '/unused',
    activeSessions: new Map(),
    getMainWindow: () => win,
    log: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
    rekeyMcpServer: () => {},
  });
  return win._events;
}

/** Create N agent jsonl files under <folder>/<sessionId>/subagents/ and
 *  set their mtimes to (now - ageMs). Returns the subagents dir. */
function seedAgents(folder, sessionId, agents) {
  const subDir = path.join(folder, sessionId, 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  for (const { id, ageMs = 0, content = '' } of agents) {
    const filePath = path.join(subDir, `agent-${id}.jsonl`);
    fs.writeFileSync(filePath, content, 'utf8');
    if (ageMs) {
      const t = (Date.now() - ageMs) / 1000;
      fs.utimesSync(filePath, t, t);
    }
  }
  return subDir;
}

test('bootstrap is silent whatever the mtimes: every pre-existing file is recorded as finished', () => {
  // Switchboard owns the PTYs it spawns subagents from. They all die with the
  // process, so no file present at a session's first scan can belong to a live
  // agent — however recently it was written.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent-session';
    seedAgents(tmp, sessionId, [
      { id: 'a1', ageMs: 120_000 },
      { id: 'a2', ageMs: 120_000 },
      { id: 'a3', ageMs: 5_000 },
      { id: 'a4', ageMs: 5_000 },
      { id: 'a5', ageMs: 0 },
    ]);

    const session = {}; // knownSubagents undefined → bootstrap
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0, `bootstrap must emit nothing, got ${JSON.stringify(events)}`);
    assert.ok(session.knownSubagents instanceof Map);
    assert.equal(session.knownSubagents.size, 5);
    for (const [agentId, entry] of session.knownSubagents) {
      assert.equal(entry.completed, true, `${agentId} must be recorded as finished`);
      assert.ok(entry._completedAt, `${agentId} must carry _completedAt`);
    }
  } finally {
    cleanup(tmp);
  }
});

test('bootstrap marks an old-mtime agent (>60s) as completed: true', () => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    seedAgents(tmp, sessionId, [{ id: 'oldie', ageMs: 120_000 }]); // 2 minutes old

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0);
    const entry = session.knownSubagents.get('oldie');
    assert.ok(entry, 'expected an entry for oldie');
    assert.equal(entry.completed, true);
    assert.ok(entry._completedAt, 'expected _completedAt to be stamped');
  } finally {
    cleanup(tmp);
  }
});

test('bootstrap marks a just-written agent as completed too, and stays silent', () => {
  // The ghost this fixes: an agent that finished seconds before the app was
  // restarted used to be announced as a live spawn, lighting the parent's
  // activity glyph for a full STABLE_MS.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    seedAgents(tmp, sessionId, [{ id: 'fresh' }]); // mtime = now

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0, 'a just-written file at bootstrap must not emit a spawn');
    const entry = session.knownSubagents.get('fresh');
    assert.ok(entry);
    assert.equal(entry.completed, true);
    assert.ok(entry._completedAt, 'expected _completedAt to be stamped');
  } finally {
    cleanup(tmp);
  }
});

test('bootstrap opens no recheck window for history files, but keeps one for recent ones', () => {
  // A window over the whole history would mean one statSync per file per
  // flush, which the dir-mtime cache exists to avoid — and a file minutes old
  // cannot be the live agent anyway. A recent file is the only one that could
  // conceivably still be running, so it stays reversible: silent now, but
  // rehabilitated if it grows. Freezing it would trade a visible ghost for an
  // agent invisible for the whole session.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    seedAgents(tmp, sessionId, [{ id: 'history', ageMs: 300_000 }, { id: 'recent' }]);

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0, 'bootstrap stays silent either way');
    assert.equal(session.knownSubagents.get('history')._recheckStart, null,
      'a plainly historical file is frozen outright');
    assert.ok(session.knownSubagents.get('recent')._recheckStart,
      'a recent file keeps a recheck window');
  } finally {
    cleanup(tmp);
  }
});

test('bootstrap is reversible: a recent file that then grows is a live agent after all', (t) => {
  // The whole fix rests on "Switchboard owns the PTYs, so nothing survives a
  // restart". If that ever fails — an orphaned process still writing, say —
  // the agent must not vanish for the session. It is silent until it proves
  // itself, then announced.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = seedAgents(tmp, sessionId, [{ id: 'survivor' }]);
    const filePath = path.join(subDir, 'agent-survivor.jsonl');
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.length, 0, 'nothing announced at bootstrap');
    assert.equal(session.knownSubagents.get('survivor').completed, true, 'assumed finished for now');

    // It is still writing.
    t.mock.timers.tick(1_000);
    setMtime(filePath, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    const spawns = events.filter(e => e.channel === 'subagent-spawned');
    assert.equal(spawns.length, 1, `growth must produce exactly one spawn, got ${spawns.length}`);
    assert.equal(spawns[0].payload.agentId, 'survivor');
    assert.ok(!spawns[0].payload._heartbeat, 'it is a spawn, not a heartbeat');
    assert.equal(session.knownSubagents.get('survivor').completed, false, 'the assumption is undone');

    // And from there the normal lifecycle applies.
    detectSubagentTransitions(sessionId, session, tmp);
    t.mock.timers.tick(31_000);
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.filter(e => e.channel === 'subagent-completed').length, 1);
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('bootstrap window closes: a recent file that never moves is never announced', (t) => {
  // The ghost stays fixed: silence at bootstrap, and silence for good once the
  // window has elapsed without the file moving.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    seedAgents(tmp, sessionId, [{ id: 'justfinished' }]);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    detectSubagentTransitions(sessionId, session, tmp);
    t.mock.timers.tick(31_000);
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0, 'a finished agent seen at startup is never announced');
    assert.ok(!session.knownSubagents.get('justfinished')._recheckStart, 'window closed');
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('post-bootstrap: a brand-new agent file emits exactly one subagent-spawned event', () => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    // First, bootstrap with empty subagents dir
    fs.mkdirSync(path.join(tmp, sessionId, 'subagents'), { recursive: true });
    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.length, 0);
    assert.equal(session.knownSubagents.size, 0);

    // Now drop in a new agent file and re-run
    seedAgents(tmp, sessionId, [{ id: 'newcomer' }]);
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 1, `expected 1 event, got ${events.length}`);
    assert.equal(events[0].channel, 'subagent-spawned');
    assert.equal(events[0].payload.parentSessionId, sessionId);
    assert.equal(events[0].payload.agentId, 'newcomer');
    assert.equal(session.knownSubagents.get('newcomer').completed, false);
  } finally {
    cleanup(tmp);
  }
});

test('post-bootstrap with no new agents emits no additional events (IPC-flood regression)', () => {
  // The regression guard is that *subsequent* flushes with no new files must
  // not re-emit — the event count must not increase after the first call.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    // Use old agents (ageMs > 60s) so bootstrap stays silent — keeps the
    // test focused purely on the "no subsequent events" regression.
    seedAgents(tmp, sessionId, [
      { id: 'a', ageMs: 120_000 },
      { id: 'b', ageMs: 120_000 },
      { id: 'c', ageMs: 120_000 },
    ]);

    const session = {};
    // Bootstrap absorbs all three silently
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.length, 0, 'old-agent bootstrap must be silent');

    // Subsequent flushes with no new files must stay silent
    detectSubagentTransitions(sessionId, session, tmp);
    detectSubagentTransitions(sessionId, session, tmp);
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0, 'no events should fire when nothing changed');
  } finally {
    cleanup(tmp);
  }
});

test('completion: agent with stable mtime for >30s emits subagent-completed (driven via fake Date clock)', (t) => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = path.join(tmp, sessionId, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const filePath = path.join(subDir, 'agent-slow.jsonl');

    const session = {};
    // Enable fake Date with now=realNow so _stableStart gets a non-zero truthy value
    // (the stability timer check uses !known._stableStart which would be truthy for 0/epoch).
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    // Call 1: bootstrap on an empty dir. A live entry can only be created
    // afterwards — bootstrap never announces a spawn.
    detectSubagentTransitions(sessionId, session, tmp);

    // Call 2: the agent starts, and is announced.
    seedAgents(tmp, sessionId, [{ id: 'slow' }]);
    setMtime(filePath, Date.now());
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.filter(e => e.channel === 'subagent-spawned').length, 1);
    assert.equal(session.knownSubagents.get('slow').completed, false);

    // Call 3: mtime unchanged from the spawn → _stableStart is set to "now"
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(session.knownSubagents.get('slow').completed, false);

    // Advance the fake clock 31 seconds — well past the 30s STABLE_MS threshold
    t.mock.timers.tick(31_000);

    // Call 3: mtime still unchanged, _stableStart was set 31s ago → completion fires
    detectSubagentTransitions(sessionId, session, tmp);

    const completions = events.filter(e => e.channel === 'subagent-completed');
    assert.equal(completions.length, 1, `expected 1 completion event, got ${events.length}: ${JSON.stringify(events)}`);
    assert.equal(completions[0].channel, 'subagent-completed');
    assert.equal(completions[0].payload.parentSessionId, sessionId);
    assert.equal(completions[0].payload.agentId, 'slow');
    assert.equal(session.knownSubagents.get('slow').completed, true);
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('heartbeat: a subagent whose file keeps growing re-emits subagent-spawned (throttled to 20s), so the renderer TTL never evicts a live agent', (t) => {
  // The renderer keeps a 60s liveness TTL per agent (sidebar.js
  // pruneStaleSubagents). Before the heartbeat, that timestamp was only ever
  // set at spawn — any agent running longer than a minute was evicted and
  // the parent's has-busy-agents indicator went dark while the agent still
  // worked. Now every mtime advance re-emits an idempotent subagent-spawned
  // (payload._heartbeat) at most every HEARTBEAT_MS (20s), which the
  // renderer's existing spawn handler turns into a fresh last-seen stamp.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = path.join(tmp, sessionId, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const filePath = path.join(subDir, 'agent-longrun.jsonl');
    const heartbeats = () => events.filter(e => e.channel === 'subagent-spawned' && e.payload._heartbeat);

    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    // Bootstrap on an empty dir, then the agent starts: spawn, and the
    // heartbeat clock starts with it.
    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    seedAgents(tmp, sessionId, [{ id: 'longrun' }]);
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.filter(e => e.channel === 'subagent-spawned').length, 1, 'one real spawn');
    assert.equal(heartbeats().length, 0, 'no heartbeat at spawn');

    const realBaseMs = fs.statSync(filePath).mtimeMs;
    let bump = 0;
    const bumpMtime = () => {
      bump += 1;
      const d = new Date(realBaseMs + bump * 2000);
      fs.utimesSync(filePath, d, d);
    };

    // 25s later the file has grown → past the 20s throttle → heartbeat.
    t.mock.timers.tick(25_000);
    bumpMtime();
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(heartbeats().length, 1, 'file grew 25s after spawn — one heartbeat');
    assert.equal(heartbeats()[0].payload.parentSessionId, sessionId);
    assert.equal(heartbeats()[0].payload.agentId, 'longrun');

    // Only 5s later, another write — still inside the 20s throttle window.
    t.mock.timers.tick(5_000);
    bumpMtime();
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(heartbeats().length, 1, 'writes within 20s of the last heartbeat are throttled');

    // 20s more → next write heartbeats again.
    t.mock.timers.tick(20_000);
    bumpMtime();
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(heartbeats().length, 2, 'throttle window elapsed — second heartbeat');

    // File stops growing: NO heartbeat on the stable path (the orphan safety
    // net is unchanged — silence leads to completion or renderer TTL prune).
    detectSubagentTransitions(sessionId, session, tmp); // stable call — arms _stableStart
    t.mock.timers.tick(31_000);
    detectSubagentTransitions(sessionId, session, tmp); // stability elapsed — completes
    assert.equal(heartbeats().length, 2, 'a stable (non-growing) file must not heartbeat');
    const completions = events.filter(e => e.channel === 'subagent-completed');
    assert.equal(completions.length, 1, 'the normal 30s-stability completion still fires');
    assert.equal(session.knownSubagents.get('longrun').completed, true);
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

// BT6 — concurrent session monitoring: 2 sessions no cross-contamination
test('concurrent monitoring: detectSubagentTransitions for 2 distinct sessions emits independent events with no cross-contamination', () => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionA = 'session-alpha';
    const sessionB = 'session-beta';

    // Seed session A with 2 agents, session B with 1 agent (different ids)
    seedAgents(tmp, sessionA, [{ id: 'a-worker-1' }, { id: 'a-worker-2' }]);
    seedAgents(tmp, sessionB, [{ id: 'b-worker-1' }]);

    const sessA = {};
    const sessB = {};

    // Bootstrap both sessions
    detectSubagentTransitions(sessionA, sessA, tmp);
    detectSubagentTransitions(sessionB, sessB, tmp);

    // Both sessions should have their own independent knownSubagents maps
    assert.ok(sessA.knownSubagents instanceof Map, 'sessA must have knownSubagents');
    assert.ok(sessB.knownSubagents instanceof Map, 'sessB must have knownSubagents');

    assert.equal(sessA.knownSubagents.size, 2, 'sessA should know 2 agents');
    assert.equal(sessB.knownSubagents.size, 1, 'sessB should know 1 agent');

    // No cross-contamination: sessA has no knowledge of B's agent, and vice-versa
    assert.ok(!sessA.knownSubagents.has('b-worker-1'), 'sessA must not know about b-worker-1');
    assert.ok(!sessB.knownSubagents.has('a-worker-1'), 'sessB must not know about a-worker-1');
    assert.ok(!sessB.knownSubagents.has('a-worker-2'), 'sessB must not know about a-worker-2');

    // Add a new agent to session A only — should NOT appear in session B.
    // Force the subagents dir mtime past the value cached during bootstrap so
    // dirChanged=true: waiting on filesystem timestamp granularity is flaky.
    const subDirA = seedAgents(tmp, sessionA, [{ id: 'a-worker-new' }]);
    setMtime(subDirA, Date.now() + 1000);
    detectSubagentTransitions(sessionA, sessA, tmp);
    detectSubagentTransitions(sessionB, sessB, tmp);

    const spawnedForA = events.filter(
      e => e.channel === 'subagent-spawned' && e.payload.parentSessionId === sessionA
    );
    const spawnedForB = events.filter(
      e => e.channel === 'subagent-spawned' && e.payload.parentSessionId === sessionB
    );

    // The new a-worker-new event must carry sessionA's parentSessionId
    const newWorkerEvent = spawnedForA.find(e => e.payload.agentId === 'a-worker-new');
    assert.ok(newWorkerEvent, 'expected subagent-spawned for a-worker-new under sessionA');
    assert.equal(newWorkerEvent.payload.parentSessionId, sessionA);

    // Session B should not have been notified about a-worker-new
    const bHasNewWorker = spawnedForB.some(e => e.payload.agentId === 'a-worker-new');
    assert.ok(!bHasNewWorker, 'sessB must not receive spawn events for sessA agents');

    // Bootstrap announces nothing, so every spawn recorded here is a real one.
    assert.ok(!newWorkerEvent.payload._bootstrap, 'no spawn carries a _bootstrap flag any more');
  } finally {
    cleanup(tmp);
  }
});

// --- Resurrection guard ---
// A finished subagent's agent-<id>.jsonl stays on disk forever, but its
// knownSubagents entry used to be GC'd 5 minutes after completion. The next
// time the subagents dir mtime moved (i.e. every time a NEW subagent starts)
// the whole directory was rescanned, every GC'd file came back as "unknown",
// and the post-bootstrap branch announced it as a fresh spawn — lighting the
// running dot on every historical subagent except the one that had just
// finished (still in the map, still flagged completed).

/** Force a path's mtime to an exact epoch value — deterministic, unlike
 *  relying on filesystem timestamp granularity to advance on its own. */
function setMtime(p, ms) {
  const d = new Date(ms);
  fs.utimesSync(p, d, d);
}

test('post-GC: a long-finished agent whose file is still on disk is never re-announced as a spawn', (t) => {
  const events = setupModule();
  const tmp = mkTmp();
  const spawns = () => events.filter(e => e.channel === 'subagent-spawned');
  try {
    const sessionId = 'parent';
    const subDir = path.join(tmp, sessionId, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    // Bootstrap on an empty dir, then a genuine spawn.
    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    seedAgents(tmp, sessionId, [{ id: 'old' }]);
    setMtime(path.join(subDir, 'agent-old.jsonl'), Date.now());
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(spawns().length, 1, 'the genuine spawn is announced once');

    // It goes quiet and completes through the 30s stability window.
    detectSubagentTransitions(sessionId, session, tmp); // arms _stableStart
    t.mock.timers.tick(31_000);
    detectSubagentTransitions(sessionId, session, tmp); // completion fires
    assert.equal(events.filter(e => e.channel === 'subagent-completed').length, 1);

    // Six minutes later the GC pass at the end of a flush drops the entry
    // even though agent-old.jsonl is still sitting in the directory.
    t.mock.timers.tick(6 * 60_000);
    detectSubagentTransitions(sessionId, session, tmp);

    // Now a brand-new agent starts: the directory mtime moves and every file
    // in it is rescanned.
    seedAgents(tmp, sessionId, [{ id: 'fresh' }]);
    setMtime(path.join(subDir, 'agent-fresh.jsonl'), Date.now());
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    const late = spawns().slice(1);
    assert.equal(late.length, 1, `expected exactly 1 new spawn, got ${late.length}: ${JSON.stringify(late.map(e => e.payload.agentId))}`);
    assert.equal(late[0].payload.agentId, 'fresh', 'only the genuinely new agent is announced');
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('post-GC volume: 30 historical agent files plus 1 new one emit exactly one spawn', (t) => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const olds = Array.from({ length: 30 }, (_, i) => ({ id: `old-${i}`, ageMs: 120_000 }));
    const subDir = seedAgents(tmp, sessionId, olds);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    // Bootstrap absorbs all 30 silently (all older than FRESH_SIGHTING_MS).
    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.length, 0, 'bootstrap of old files must be silent');

    // Six minutes on, a flush runs its GC pass over those completed entries.
    t.mock.timers.tick(6 * 60_000);
    detectSubagentTransitions(sessionId, session, tmp);

    seedAgents(tmp, sessionId, [{ id: 'fresh' }]);
    setMtime(path.join(subDir, 'agent-fresh.jsonl'), Date.now());
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    const spawns = events.filter(e => e.channel === 'subagent-spawned');
    assert.equal(spawns.length, 1, `expected 1 spawn, got ${spawns.length}: ${JSON.stringify(spawns.map(e => e.payload.agentId))}`);
    assert.equal(spawns[0].payload.agentId, 'fresh');
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('post-bootstrap: an unknown file with an old mtime is recorded as finished, not announced as live', () => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = path.join(tmp, sessionId, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(session.knownSubagents.size, 0);

    // A file this session has never seen, already 5 minutes stale — it cannot
    // be a live spawn, whatever made the directory mtime move.
    seedAgents(tmp, sessionId, [{ id: 'stale', ageMs: 300_000 }]);
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    assert.equal(events.length, 0, 'a stale unknown file must not emit subagent-spawned');
    const entry = session.knownSubagents.get('stale');
    assert.ok(entry, 'it is still recorded so it is not rediscovered on the next scan');
    assert.equal(entry.completed, true);
  } finally {
    cleanup(tmp);
  }
});

test('late sighting: a stale file that then grows is a live agent — the withheld spawn is emitted', (t) => {
  // detectSubagentTransitions only runs from flushChanges, whose debounce is
  // shared across PROJECTS_DIR and has no maxWait: a burst of parallel
  // subagent writes can push the first flush past FRESH_SIGHTING_MS. The age
  // filter must be reversible, or a genuinely live agent discovered late would
  // be silently written off for the rest of the session.
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = path.join(tmp, sessionId, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);

    // The agent started 90s ago and its file is only being seen now.
    seedAgents(tmp, sessionId, [{ id: 'late' }]);
    const filePath = path.join(subDir, 'agent-late.jsonl');
    setMtime(filePath, Date.now() - 90_000);
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.length, 0, 'nothing announced on the stale first sighting');
    assert.equal(session.knownSubagents.get('late').completed, true, 'assumed finished for now');

    // It is still working: the file grows.
    t.mock.timers.tick(1_000);
    setMtime(filePath, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    const spawns = events.filter(e => e.channel === 'subagent-spawned');
    assert.equal(spawns.length, 1, `growth must produce exactly one spawn, got ${spawns.length}`);
    assert.equal(spawns[0].payload.agentId, 'late');
    assert.ok(!spawns[0].payload._heartbeat, 'it is a spawn, not a heartbeat');
    assert.equal(session.knownSubagents.get('late').completed, false, 'the assumption is undone');

    // From there the normal lifecycle applies: it completes on stability.
    detectSubagentTransitions(sessionId, session, tmp);
    t.mock.timers.tick(31_000);
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.filter(e => e.channel === 'subagent-completed').length, 1);
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('the recheck window closes: a stale file that never moves settles and is not re-announced', (t) => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = path.join(tmp, sessionId, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    seedAgents(tmp, sessionId, [{ id: 'history', ageMs: 300_000 }]);
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    // Motionless across a full stability window → settled, no more statSync.
    detectSubagentTransitions(sessionId, session, tmp);
    t.mock.timers.tick(31_000);
    detectSubagentTransitions(sessionId, session, tmp);
    assert.ok(!session.knownSubagents.get('history')._recheckStart, 'recheck window closed');

    // Even a late touch of a settled entry stays silent — it is history.
    t.mock.timers.tick(1_000);
    setMtime(path.join(subDir, 'agent-history.jsonl'), Date.now());
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(events.length, 0, 'a settled entry is never re-announced');
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('the recheck window does not reopen the mass-spawn: 30 motionless history files stay silent across flushes', (t) => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const olds = Array.from({ length: 30 }, (_, i) => ({ id: `old-${i}`, ageMs: 120_000 }));
    const subDir = seedAgents(tmp, sessionId, olds);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);

    // A new agent starts and keeps writing over the next couple of minutes.
    seedAgents(tmp, sessionId, [{ id: 'fresh' }]);
    const freshPath = path.join(subDir, 'agent-fresh.jsonl');
    setMtime(freshPath, Date.now());
    setMtime(subDir, Date.now());
    for (let i = 0; i < 8; i += 1) {
      detectSubagentTransitions(sessionId, session, tmp);
      t.mock.timers.tick(15_000);
      setMtime(freshPath, Date.now());
    }

    const spawns = events.filter(e => e.channel === 'subagent-spawned' && !e.payload._heartbeat);
    assert.equal(spawns.length, 1, `expected 1 spawn across every flush, got ${spawns.length}: ${JSON.stringify(spawns.map(e => e.payload.agentId))}`);
    assert.equal(spawns[0].payload.agentId, 'fresh');
  } finally {
    t.mock.timers.reset();
    cleanup(tmp);
  }
});

test('a completed agent whose file is deleted is forgotten (knownSubagents stays bounded by the disk)', () => {
  const events = setupModule();
  const tmp = mkTmp();
  try {
    const sessionId = 'parent';
    const subDir = seedAgents(tmp, sessionId, [
      { id: 'gone', ageMs: 120_000 },
      { id: 'stays', ageMs: 120_000 },
    ]);

    const session = {};
    detectSubagentTransitions(sessionId, session, tmp);
    assert.equal(session.knownSubagents.size, 2);

    fs.rmSync(path.join(subDir, 'agent-gone.jsonl'));
    setMtime(subDir, Date.now());
    detectSubagentTransitions(sessionId, session, tmp);

    assert.ok(!session.knownSubagents.has('gone'), 'entry dropped once its file left the disk');
    assert.ok(session.knownSubagents.has('stays'), 'entries whose file still exists are kept');
    assert.equal(events.length, 0);
  } finally {
    cleanup(tmp);
  }
});

/** Init the module with a capturing log and a caller-owned activeSessions map. */
function setupForkDetection(projectsDir, extra = {}) {
  const win = makeMockWindow();
  const activeSessions = new Map();
  const logLines = [];
  const capture = (...args) => logLines.push(args.join(' '));
  init({
    PROJECTS_DIR: projectsDir,
    activeSessions,
    getMainWindow: () => win,
    log: { info: capture, debug: capture, warn: capture, error: capture },
    rekeyMcpServer: () => {},
    ...extra,
  });
  return { events: win._events, activeSessions, logLines };
}

function makePtySession(folder, overrides = {}) {
  return {
    exited: false, isPlainTerminal: false, projectFolder: folder,
    knownJsonlFiles: new Set(), forkFrom: null, realSessionId: null,
    ...overrides,
  };
}

test('fork detection: new jsonl with matching forkedFrom re-keys the session and notifies the renderer', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { events, activeSessions } = setupForkDetection(tmp);
    activeSessions.set('old-id', makePtySession(folder));

    fs.writeFileSync(
      path.join(tmp, folder, 'new-id.jsonl'),
      JSON.stringify({ forkedFrom: { sessionId: 'old-id' }, type: 'user' }) + '\n',
      'utf8'
    );
    sessionTransitions.detectSessionTransitions(folder);

    assert.ok(!activeSessions.has('old-id'), 'old key removed after re-key');
    const session = activeSessions.get('new-id');
    assert.ok(session, 'session re-keyed under the new jsonl id');
    assert.equal(session.realSessionId, 'new-id');
    assert.ok(session.knownJsonlFiles.has('new-id.jsonl'), 'known files updated to current set');
    const forked = events.find(e => e.channel === 'session-forked');
    assert.equal(forked.payload, 'old-id', 'renderer notified with the original id');
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: forkFrom session logs NO MATCH for an unrelated new jsonl and is not re-keyed', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions, logLines } = setupForkDetection(tmp);
    activeSessions.set('pty-id', makePtySession(folder, { forkFrom: 'source-id' }));

    fs.writeFileSync(
      path.join(tmp, folder, 'other.jsonl'),
      JSON.stringify({ sessionId: 'unrelated', type: 'user' }) + '\n',
      'utf8'
    );
    sessionTransitions.detectSessionTransitions(folder);

    assert.ok(activeSessions.has('pty-id'), 'session keeps its original key');
    assert.equal(activeSessions.get('pty-id').realSessionId, null);
    assert.ok(logLines.some(l => l.includes('NO MATCH')), 'the no-match path was taken and logged');
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: an unreadable .jsonl entry is treated as signal-less and rechecked next cycle', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions } = setupForkDetection(tmp);
    activeSessions.set('pty-id', makePtySession(folder));

    // A directory named *.jsonl makes readNewSessionSignals hit its catch path
    fs.mkdirSync(path.join(tmp, folder, 'weird.jsonl'));
    sessionTransitions.detectSessionTransitions(folder);

    assert.ok(activeSessions.has('pty-id'), 'session untouched');
    assert.ok(
      !activeSessions.get('pty-id').knownJsonlFiles.has('weird.jsonl'),
      'signal-less file excluded from known set so it is rechecked next cycle'
    );
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: the re-key drops the subagent scan state, so the new session\'s history is not announced as spawns', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const { events, activeSessions } = setupForkDetection(tmp);

    // The pre-fork session has been scanning its own subagents dir.
    seedAgents(folderPath, 'old-id', [{ id: 'a-old', ageMs: 120_000 }]);
    const session = makePtySession(folder);
    activeSessions.set('old-id', session);
    fs.writeFileSync(
      path.join(folderPath, 'new-id.jsonl'),
      JSON.stringify({ forkedFrom: { sessionId: 'old-id' }, type: 'user' }) + '\n',
      'utf8'
    );
    // The forked-to session already has a subagents history of its own.
    seedAgents(folderPath, 'new-id', [
      { id: 'b-1', ageMs: 120_000 },
      { id: 'b-2', ageMs: 120_000 },
    ]);

    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(session.realSessionId, 'new-id', 'the re-key happened');
    assert.ok(!session.knownSubagents, 'scan state dropped — the next walk targets a different directory');
    assert.equal(session._prevDirMtime, undefined);

    // Next flush: the new directory bootstraps cleanly.
    sessionTransitions.detectSessionTransitions(folder);
    const spawns = events.filter(e => e.channel === 'subagent-spawned');
    assert.equal(spawns.length, 0, `the forked session's old subagents must stay silent, got ${JSON.stringify(spawns.map(e => e.payload.agentId))}`);
    assert.equal(session.knownSubagents.size, 2, 'and they are recorded so a later rescan does not rediscover them');
  } finally {
    cleanup(tmp);
  }
});

// see .ai/contexts/cli-session-state.md ("Owner of a /clear transcript")
function writeClearTranscript(folderPath, id, command = '/clear', args = '') {
  const rec = (o) => JSON.stringify({ sessionId: id, ...o });
  fs.writeFileSync(path.join(folderPath, `${id}.jsonl`), [
    rec({ type: 'mode', mode: 'normal' }),
    JSON.stringify({ type: 'file-history-snapshot', messageId: 'm1', snapshot: {} }),
    rec({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>' } }),
    rec({ type: 'user', message: { role: 'user', content: `<command-name>${command}</command-name>\n            <command-message>${command.slice(1)}</command-message>\n            <command-args>${args}</command-args>` } }),
  ].join('\n') + '\n', 'utf8');
}

function writeHeaderOnly(folderPath, id) {
  fs.writeFileSync(path.join(folderPath, `${id}.jsonl`), [
    JSON.stringify({ sessionId: id, type: 'mode', mode: 'normal' }),
    JSON.stringify({ type: 'file-history-snapshot', messageId: 'm1', snapshot: {} }),
    JSON.stringify({ sessionId: id, type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>Caveat: The messages below were generated by the user while running local commands.</local-command-caveat>' } }),
  ].join('\n') + '\n', 'utf8');
}

function writeSnapshotOnly(folderPath, id) {
  fs.writeFileSync(path.join(folderPath, `${id}.jsonl`),
    JSON.stringify({ type: 'file-history-snapshot', messageId: 'm1', snapshot: {} }) + '\n', 'utf8');
}

test('/clear: a transcript seen before its /clear record is written is followed once the record lands', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const timers = [];
    const { events, activeSessions } = setupForkDetection(tmp, {
      clearOwner: () => 'mine',
      setTimeout: (fn) => { timers.push(fn); return { unref() {} }; },
    });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));

    writeHeaderOnly(folderPath, 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('old-id'));
    assert.ok(!activeSessions.get('old-id').knownJsonlFiles.has('new-id.jsonl'), 'a header alone keeps the file eligible');
    assert.equal(timers.length, 1, 'and rechecked on its own while it is fresh');

    writeClearTranscript(folderPath, 'new-id');
    timers.shift()();
    assert.ok(activeSessions.has('new-id') && !activeSessions.has('old-id'));
    assert.equal(events.filter(e => e.channel === 'session-forked').length, 1);
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a header-only transcript older than the stale limit is recorded, and the session\'s own file never waits', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const timers = [];
    const { activeSessions } = setupForkDetection(tmp, {
      clearOwner: () => 'mine',
      setTimeout: (fn) => { timers.push(fn); return { unref() {} }; },
    });
    activeSessions.set('own-id', makePtySession(folder, { pty: { pid: 7 } }));

    writeHeaderOnly(folderPath, 'own-id');
    writeHeaderOnly(folderPath, 'old-header');
    const t = (Date.now() - 2 * 3600_000) / 1000;
    fs.utimesSync(path.join(folderPath, 'old-header.jsonl'), t, t);
    sessionTransitions.detectSessionTransitions(folder);
    const known = activeSessions.get('own-id').knownJsonlFiles;
    assert.ok(known.has('own-id.jsonl') && known.has('old-header.jsonl'));
    assert.equal(timers.length, 0);
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: a snapshot-only file is taken as the fork only when the CLI under this PTY owns it', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const owners = { stranger: 'other', mine: 'mine' };
    const { events, activeSessions } = setupForkDetection(tmp, { clearOwner: (id) => owners[id] });
    activeSessions.set('temp-id', makePtySession(folder, { pty: { pid: 9 }, forkFrom: 'source-id' }));

    writeSnapshotOnly(folderPath, 'stranger');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('temp-id'), 'another session\'s snapshot is not taken');
    assert.equal(events.filter(e => e.channel === 'session-forked').length, 0);
    assert.ok(!activeSessions.get('temp-id').knownJsonlFiles.has('stranger.jsonl'), 'kept eligible until its first turn');

    fs.appendFileSync(path.join(folderPath, 'stranger.jsonl'),
      JSON.stringify({ sessionId: 'stranger', type: 'user', message: { role: 'user', content: 'hello' } }) + '\n');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('temp-id'));
    assert.ok(activeSessions.get('temp-id').knownJsonlFiles.has('stranger.jsonl'), 'its first turn shows it is not the fork');

    writeSnapshotOnly(folderPath, 'mine');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('mine') && !activeSessions.has('temp-id'));
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: a snapshot-only file whose owner is not published yet is rechecked, then matched', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const timers = [];
    let owner = 'pending';
    const { activeSessions } = setupForkDetection(tmp, {
      clearOwner: () => owner,
      setTimeout: (fn) => { timers.push(fn); return { unref() {} }; },
    });
    activeSessions.set('temp-id', makePtySession(folder, { pty: { pid: 9 }, forkFrom: 'source-id' }));

    writeSnapshotOnly(folderPath, 'fork-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('temp-id'));
    assert.equal(timers.length, 1);
    owner = 'mine';
    timers.shift()();
    assert.ok(activeSessions.has('fork-id'));
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: a fork whose owner cannot be read is still matched by its first turn', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const timers = [];
    const { activeSessions } = setupForkDetection(tmp, {
      clearOwner: () => 'unknown',
      setTimeout: (fn) => { timers.push(fn); return { unref() {} }; },
    });
    activeSessions.set('temp-id', makePtySession(folder, { pty: { pid: 9 }, forkFrom: 'source-id' }));

    writeSnapshotOnly(folderPath, 'fork-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('temp-id'));
    assert.equal(timers.length, 0, 'nothing to wait for: the next change in the folder decides');
    fs.appendFileSync(path.join(folderPath, 'fork-id.jsonl'),
      JSON.stringify({ sessionId: 'source-id', type: 'user', message: { role: 'user', content: 'hello' } }) + '\n');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('fork-id'));
  } finally {
    cleanup(tmp);
  }
});

test('/clear: the original id resolves to the newest one after any number of clears', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
    activeSessions.set('id-0', makePtySession(folder, { pty: { pid: 7 } }));
    for (let i = 1; i <= 40; i++) {
      writeClearTranscript(folderPath, `id-${i}`);
      sessionTransitions.detectSessionTransitions(folder);
    }
    assert.ok(activeSessions.has('id-40'));
    assert.equal(sessionTransitions.currentSessionId('id-0'), 'id-40');
    assert.equal(sessionTransitions.currentSessionId('id-17'), 'id-40');
  } finally {
    cleanup(tmp);
  }
});

test('/clear: the new transcript of the CLI under this PTY re-keys the session', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const calls = [];
    const { events, activeSessions } = setupForkDetection(tmp, {
      clearOwner: (id, ptyPid) => { calls.push([id, ptyPid]); return 'mine'; },
    });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 4242 } }));

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);

    assert.deepEqual(calls, [['new-id', 4242]]);
    assert.ok(!activeSessions.has('old-id'));
    assert.equal(activeSessions.get('new-id').realSessionId, 'new-id');
    const forked = events.find(e => e.channel === 'session-forked');
    assert.equal(forked.payload, 'old-id');
  } finally {
    cleanup(tmp);
  }
});

for (const [command, args] of [['/reset', ''], ['/new', ''], ['/clear', 'payments']]) {
  test(`/clear: ${command}${args ? ' with a name' : ''} is followed like /clear`, () => {
    const tmp = mkTmp();
    try {
      const folder = 'proj';
      fs.mkdirSync(path.join(tmp, folder), { recursive: true });
      const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
      activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));
      writeClearTranscript(path.join(tmp, folder), 'new-id', command, args);
      sessionTransitions.detectSessionTransitions(folder);
      assert.ok(activeSessions.has('new-id'));
    } finally {
      cleanup(tmp);
    }
  });
}

test('/clear: a transcript owned by another process is recorded and never re-keys', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { events, activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'other' });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 1 } }));

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);

    assert.ok(activeSessions.has('old-id'));
    assert.ok(activeSessions.get('old-id').knownJsonlFiles.has('new-id.jsonl'), 'not rechecked');
    assert.equal(events.filter(e => e.channel === 'session-forked').length, 0);
  } finally {
    cleanup(tmp);
  }
});

test('/clear: an owner not yet published is rechecked on the next flush, then matched', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    let owner = 'pending';
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => owner });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('old-id'));
    assert.ok(!activeSessions.get('old-id').knownJsonlFiles.has('new-id.jsonl'), 'kept out of the known set');

    owner = 'mine';
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('new-id'));
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a pending owner on a transcript older than the wait is given up', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'pending' });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));

    writeClearTranscript(folderPath, 'new-id');
    const t = (Date.now() - 120_000) / 1000;
    fs.utimesSync(path.join(folderPath, 'new-id.jsonl'), t, t);
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.get('old-id').knownJsonlFiles.has('new-id.jsonl'));
  } finally {
    cleanup(tmp);
  }
});

test('/clear: an owner that cannot be established is never matched, even by the only Claude PTY in the folder', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const { events, activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'unknown' });
    activeSessions.set('a', makePtySession(folder, { pty: { pid: 1 } }));

    writeClearTranscript(folderPath, 'new-1');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('a') && !activeSessions.has('new-1'), 'a CLI outside the app may own it');
    assert.ok(activeSessions.get('a').knownJsonlFiles.has('new-1.jsonl'), 'recorded, not retried');
    assert.equal(events.filter(e => e.channel === 'session-forked').length, 0);
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a transcript whose first real turn is a prompt is not a /clear', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    let asked = false;
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => { asked = true; return 'mine'; } });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 1 } }));

    fs.writeFileSync(path.join(folderPath, 'new-id.jsonl'),
      JSON.stringify({ sessionId: 'new-id', type: 'user', message: { role: 'user', content: 'hello /clear' } }) + '\n', 'utf8');
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(asked, false);
    assert.ok(activeSessions.has('old-id'));
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a session that already completed its fork still follows a later /clear', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
    activeSessions.set('forked-id', makePtySession(folder, { pty: { pid: 9 }, forkFrom: 'source-id', realSessionId: 'forked-id' }));

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('new-id') && !activeSessions.has('forked-id'));
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a session still waiting for its fork is not matched to a /clear file', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    let asked = false;
    const { events, activeSessions } = setupForkDetection(tmp, { clearOwner: () => { asked = true; return 'mine'; } });
    activeSessions.set('temp-id', makePtySession(folder, { pty: { pid: 9 }, forkFrom: 'source-id' }));

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(asked, false);
    assert.ok(activeSessions.has('temp-id') && !activeSessions.has('new-id'), 'nor taken as its fork, though it starts with a snapshot');
    assert.equal(events.filter(e => e.channel === 'session-forked').length, 0);
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a pending owner is rechecked on its own, without waiting for another change in the folder', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const timers = [];
    let owner = 'pending';
    const { activeSessions } = setupForkDetection(tmp, {
      clearOwner: () => owner,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
    });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(timers.length, 1, 'one recheck per folder at a time');
    owner = 'mine';
    timers.shift().fn();
    assert.ok(activeSessions.has('new-id'));
    assert.equal(timers.length, 0, 'nothing left to wait for');
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a new transcript whose first records are not written yet is rechecked on its own while it is fresh', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const timers = [];
    const { activeSessions } = setupForkDetection(tmp, {
      clearOwner: () => 'mine',
      setTimeout: (fn) => { timers.push(fn); return { unref() {} }; },
    });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));

    fs.writeFileSync(path.join(folderPath, 'new-id.jsonl'), '{"type":"mo', 'utf8');
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(timers.length, 1);
    writeClearTranscript(folderPath, 'new-id');
    timers.shift()();
    assert.ok(activeSessions.has('new-id'));

    fs.writeFileSync(path.join(folderPath, 'old-partial.jsonl'), '{"type":"mo', 'utf8');
    const t = (Date.now() - 120_000) / 1000;
    fs.utimesSync(path.join(folderPath, 'old-partial.jsonl'), t, t);
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(timers.length, 0, 'an old one waits for the next change in the folder, as before');
  } finally {
    cleanup(tmp);
  }
});

test('/clear: the old id still leads to the session, so a trigger chain that sent /clear can go on', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
    const pty = { pid: 4242, write() {} };
    activeSessions.set('old-id', makePtySession(folder, { pty, cwd: '/w' }));
    const { createTriggerContext } = require('../src/main/triggers/trigger-context');
    const ctx = createTriggerContext({
      activeSessions, log: { info() {}, warn() {}, error() {}, debug() {} },
      getCliStatus: (id) => ({ status: 'idle', id }),
      resolveSessionId: (id) => sessionTransitions.currentSessionId(id),
    });

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    writeClearTranscript(path.join(tmp, folder), 'newer-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('newer-id'));

    assert.equal(sessionTransitions.currentSessionId('old-id'), 'newer-id');
    assert.equal(ctx.getPtyForSession('old-id').ptyProcess, pty);
    assert.equal(ctx.getCliStatus('old-id').id, 'newer-id', 'the status is read under the id the CLI writes now');
    assert.equal(sessionTransitions.currentSessionId('never-seen'), 'never-seen');
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a trigger aimed at the cleared id reaches the conversation reopened under it, not the terminal that cleared it', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
    const ptyA = { pid: 4242, write() {} };
    const ptyB = { pid: 5353, write() {} };
    activeSessions.set('old-id', makePtySession(folder, { pty: ptyA }));
    const { createTriggerContext } = require('../src/main/triggers/trigger-context');
    const ctx = createTriggerContext({
      activeSessions, log: { info() {}, warn() {}, error() {}, debug() {} },
      resolveSessionId: (id) => sessionTransitions.currentSessionId(id),
    });

    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(ctx.getPtyForSession('old-id').ptyProcess, ptyA, 'while nothing else holds the old id, it leads to the cleared terminal');

    activeSessions.set('old-id', makePtySession(folder, { pty: ptyB }));
    assert.equal(sessionTransitions.currentSessionId('old-id'), 'old-id');
    assert.equal(ctx.getPtyForSession('old-id').ptyProcess, ptyB, 'the reopened conversation owns its id');
    assert.equal(ctx.getPtyForSession('new-id').ptyProcess, ptyA);

    activeSessions.delete('old-id');
    assert.equal(sessionTransitions.currentSessionId('old-id'), 'old-id', 'the alias was dropped when its source came back');
  } finally {
    cleanup(tmp);
  }
});

test('/clear: an alias whose terminal has exited no longer resolves', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 4242 } }));
    writeClearTranscript(path.join(tmp, folder), 'new-id');
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(sessionTransitions.currentSessionId('old-id'), 'new-id');
    activeSessions.get('new-id').exited = true;
    assert.equal(sessionTransitions.currentSessionId('old-id'), 'old-id');
    activeSessions.get('new-id').exited = false;
    assert.equal(sessionTransitions.currentSessionId('old-id'), 'old-id', 'pruned, not just skipped');
  } finally {
    cleanup(tmp);
  }
});

test('the renderer is told whether a re-key is a /clear or a fork', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { events, activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'mine' });
    activeSessions.set('a', makePtySession(folder, { pty: { pid: 1 } }));
    writeClearTranscript(path.join(tmp, folder), 'b');
    sessionTransitions.detectSessionTransitions(folder);
    activeSessions.set('c', makePtySession(folder, { pty: { pid: 2 }, knownJsonlFiles: new Set(fs.readdirSync(path.join(tmp, folder))) }));
    fs.writeFileSync(path.join(tmp, folder, 'd.jsonl'), JSON.stringify({ sessionId: 'd', type: 'user', forkedFrom: { sessionId: 'c' } }) + '\n', 'utf8');
    sessionTransitions.detectSessionTransitions(folder);
    assert.deepEqual(events.filter(e => e.channel === 'session-forked').map(e => e.args), [['a', 'b', 'clear'], ['c', 'd', 'fork']]);
  } finally {
    cleanup(tmp);
  }
});

test('fork detection: NO MATCH is logged once per file, not on every flush', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    const { activeSessions, logLines } = setupForkDetection(tmp, { clearOwner: () => 'pending' });
    activeSessions.set('pty-id', makePtySession(folder, { forkFrom: 'source-id', pty: { pid: 3 } }));
    writeHeaderOnly(path.join(tmp, folder), 'stranger');
    for (let i = 0; i < 3; i++) sessionTransitions.detectSessionTransitions(folder);
    assert.equal(logLines.filter(l => l.includes('NO MATCH') && l.includes('stranger')).length, 1);
  } finally {
    cleanup(tmp);
  }
});

test('/clear: a pending owner is logged when it changes, not on every recheck', () => {
  const tmp = mkTmp();
  try {
    const folder = 'proj';
    fs.mkdirSync(path.join(tmp, folder), { recursive: true });
    let owner = 'pending';
    const { activeSessions, logLines } = setupForkDetection(tmp, { clearOwner: () => owner });
    activeSessions.set('old-id', makePtySession(folder, { pty: { pid: 7 } }));
    writeClearTranscript(path.join(tmp, folder), 'new-id');
    for (let i = 0; i < 3; i++) sessionTransitions.detectSessionTransitions(folder);
    owner = 'mine';
    sessionTransitions.detectSessionTransitions(folder);
    assert.ok(activeSessions.has('new-id'));
    assert.deepEqual(logLines.filter(l => l.includes('/clear file=new-id')).map(l => l.match(/owner=\w+/)[0]), ['owner=pending', 'owner=mine']);
  } finally {
    cleanup(tmp);
  }
});

test('a held header-only file is read again only when it changes', () => {
  const tmp = mkTmp();
  const realOpen = fs.openSync;
  try {
    const folder = 'proj';
    const folderPath = path.join(tmp, folder);
    fs.mkdirSync(folderPath, { recursive: true });
    const { activeSessions } = setupForkDetection(tmp, { clearOwner: () => 'other' });
    activeSessions.set('pty-id', makePtySession(folder, { pty: { pid: 3 } }));
    writeHeaderOnly(folderPath, 'stranger');
    const target = path.join(folderPath, 'stranger.jsonl');
    const second = Math.floor(Date.now() / 1000);
    fs.utimesSync(target, second, second);
    let opens = 0;
    fs.openSync = (p, ...rest) => { if (p === target) opens++; return realOpen(p, ...rest); };
    for (let i = 0; i < 3; i++) sessionTransitions.detectSessionTransitions(folder);
    assert.equal(opens, 1);
    fs.appendFileSync(target, JSON.stringify({ sessionId: 'stranger', type: 'user', message: { role: 'user', content: 'hi' } }) + '\n');
    fs.utimesSync(target, second, second);
    sessionTransitions.detectSessionTransitions(folder);
    assert.equal(opens, 2, 'a write within the same mtime still shows in the size');
  } finally {
    fs.openSync = realOpen;
    cleanup(tmp);
  }
});

const fork302 = fs.readFileSync(path.join(__dirname, 'fixtures/fork-2.1.302.jsonl'), 'utf8');

function fork302Fixture(tmp, extra = {}) {
  const folder = 'fork-302-project';
  const dir = path.join(tmp, folder);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'source-id.jsonl'), fork302.replaceAll('fork-302', 'source-id'));
  const h = setupForkDetection(tmp, extra);
  const session = makePtySession(folder, {
    forkFrom: 'source-id', knownJsonlFiles: new Set(['source-id.jsonl']), pty: { pid: 9 },
  });
  h.activeSessions.set('temp-id', session);
  return { ...h, folder, dir, session };
}

function assertFork302(h) {
  assert.equal(h.activeSessions.get('fork-302'), h.session, 'CLI 2.1.302 fork must replace the temporary tab key');
  assert.equal(h.activeSessions.has('temp-id'), false);
  assert.equal(h.session.realSessionId, 'fork-302');
  assert.deepEqual(h.events.filter(e => e.channel === 'session-forked').map(e => e.args),
    [['temp-id', 'fork-302', 'fork']], 'the existing renderer re-key event must be emitted once');
}

test('fork detection: CLI 2.1.302 custom-title first, new sessionId everywhere, no forkedFrom', () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    const entries = fork302.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(entries[0].type, 'custom-title');
    assert.ok(entries.every(e => !e.sessionId || e.sessionId === 'fork-302'));
    assert.ok(entries.every(e => !Object.hasOwn(e, 'forkedFrom')));
    fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), fork302);
    sessionTransitions.detectSessionTransitions(h.folder);
    assertFork302(h);
    fs.writeFileSync(path.join(h.dir, 'later-fork.jsonl'), fork302.replaceAll('fork-302', 'later-fork'));
    sessionTransitions.detectSessionTransitions(h.folder);
    assertFork302(h);
  } finally { cleanup(tmp); }
});

for (const difference of ['uuid', 'message', 'missing-uuid']) {
  test('fork detection: concurrent session differing in ' + difference + ' is not the CLI 2.1.302 fork', () => {
    const tmp = mkTmp();
    try {
      const h = fork302Fixture(tmp);
      const unrelated = fork302.trim().split('\n').map(line => {
        const entry = JSON.parse(line);
        if (entry.sessionId) entry.sessionId = 'a-unrelated';
        if (entry.type === 'user') {
          if (difference === 'uuid') entry.uuid = '33333333-3333-4333-8333-333333333333';
          if (difference === 'missing-uuid') delete entry.uuid;
          if (difference === 'message') entry.message.content = 'A different conversation';
        }
        return JSON.stringify(entry);
      }).join('\n') + '\n';
      fs.writeFileSync(path.join(h.dir, 'a-unrelated.jsonl'), unrelated);
      fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), fork302);
      sessionTransitions.detectSessionTransitions(h.folder);
      assert.equal(h.activeSessions.has('a-unrelated'), false, 'an unrelated concurrent transcript must not steal the tab');
      assertFork302(h);
    } finally { cleanup(tmp); }
  });
}

test('fork detection: a CLI 2.1.302 title-only write remains eligible when copied messages arrive', () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    const firstLineEnd = fork302.indexOf('\n') + 1;
    const file = path.join(h.dir, 'fork-302.jsonl');
    fs.writeFileSync(file, fork302.slice(0, firstLineEnd));
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.has('temp-id'), true);
    assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), false);
    fs.appendFileSync(file, fork302.slice(firstLineEnd));
    sessionTransitions.detectSessionTransitions(h.folder);
    assertFork302(h);
  } finally { cleanup(tmp); }
});


test('fork fallback: skips large metadata and matches a compact summary over 8 MiB behind the source tail', async t => {
  const tmp = mkTmp();
  try {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    t.mock.method(process, 'cpuUsage', () => ({ user: 0, system: 0 }));
    const h = fork302Fixture(tmp);
    const { source, fork, head } = require('./fixtures/compacted-fork.cjs').writeCompactedFork(h.dir);
    assert.equal(fork.split('\n')[299].includes('isCompactSummary'), true);
    assert.equal(fork.indexOf('{"type":"user"'), 1817552);
    assert.equal(Buffer.byteLength(head), 1067278);
    assert.throws(() => JSON.parse(head.slice(0, 512 * 1024).split('\n').at(-1)), SyntaxError);
    assert.throws(() => JSON.parse(fork.slice(0, 512 * 1024).split('\n').at(-1)), SyntaxError);
    const sourceText = fs.readFileSync(source, 'utf8');
    assert.ok(Buffer.byteLength(sourceText.slice(sourceText.indexOf('{"type":"user","uuid":"44444444'))) > 8 * 1024 * 1024,
      'the compact summary must be more than 8 MiB behind EOF');
    const asyncOpen = fs.promises.open;
    t.mock.method(fs.promises, 'open', async (...args) => {
      const file = await asyncOpen(...args);
      const read = file.read.bind(file);
      file.read = async (...readArgs) => {
        const result = await read(...readArgs);
        now += 1000;
        return result;
      };
      return file;
    });
    const sourceFds = new Set();
    const open = fs.openSync, read = fs.readSync, close = fs.closeSync;
    let sourceBytes = 0;
    t.mock.method(fs, 'openSync', (file, ...args) => {
      const fd = open(file, ...args);
      if (file === source) sourceFds.add(fd);
      return fd;
    });
    t.mock.method(fs, 'readSync', (fd, ...args) => {
      const bytes = read(fd, ...args);
      if (sourceFds.has(fd)) sourceBytes += bytes;
      return bytes;
    });
    t.mock.method(fs, 'closeSync', fd => { sourceFds.delete(fd); return close(fd); });
    sessionTransitions.detectSessionTransitions(h.folder);
    await settleForkScan(h.session);
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.get('fork-302'), h.session, 'compacted fork must match a summary more than 8 MiB behind EOF');
    assert.ok(sourceBytes < 2 * 1024 * 1024, 'deep source scan must use async reads, not sync reads on the main thread');
    assertFork302(h);
  } finally { cleanup(tmp); }
});

test('fork fallback: an incomplete last line preserves earlier legacy signals', () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'),
      JSON.stringify({ type: 'mode', forkedFrom: { sessionId: 'source-id' } }) + '\n{"type":"api-request-blob","data":"partial');
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.get('fork-302'), h.session, 'truncated tail must not erase a complete forkedFrom signal');
  } finally { cleanup(tmp); }
});

for (const signal of ['copied-turn', 'forkedFrom', 'parentSessionId']) {
  test('fork fallback: simultaneous forks keep distinct files with ' + signal, () => {
    const tmp = mkTmp();
    try {
      const h = fork302Fixture(tmp);
      const second = makePtySession(h.folder, { forkFrom: 'source-id', knownJsonlFiles: new Set(['source-id.jsonl']) });
      h.activeSessions.set('temp-two', second);
      for (const id of ['a-fork', 'b-fork']) {
        const content = signal === 'copied-turn' ? fork302.replaceAll('fork-302', id)
          : JSON.stringify({ type: 'user', ...(signal === 'forkedFrom'
            ? { forkedFrom: { sessionId: 'source-id' } } : { sessionId: 'source-id' }) }) + '\n';
        fs.writeFileSync(path.join(h.dir, id + '.jsonl'), content);
      }
      sessionTransitions.detectSessionTransitions(h.folder);
      assert.equal(h.activeSessions.size, 2, 'simultaneous forks must not overwrite the first assigned tab');
      assert.deepEqual(new Set(h.activeSessions.keys()), new Set(['a-fork', 'b-fork']));
      assert.deepEqual(new Set(h.activeSessions.values()), new Set([h.session, second]));
      assert.equal(second.knownJsonlFiles.has('a-fork.jsonl'), false, 'occupied candidates stay eligible for other tabs');
    } finally { cleanup(tmp); }
  });
}

test('fork fallback: even an exited keyed candidate cannot be overwritten and remains eligible', () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    const occupied = makePtySession(h.folder, { exited: true });
    h.activeSessions.set('fork-302', occupied);
    fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), fork302);
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.get('fork-302'), occupied, 'a keyed candidate must not be overwritten even when exited');
    assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), false);
    h.activeSessions.delete('fork-302');
    sessionTransitions.detectSessionTransitions(h.folder);
    assertFork302(h);
  } finally { cleanup(tmp); }
});

test('fork launch: its own transcript settles identity before a matching sibling is considered', () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    fs.writeFileSync(path.join(h.dir, 'a-sibling.jsonl'), fork302.replaceAll('fork-302', 'a-sibling'));
    fs.writeFileSync(path.join(h.dir, 'temp-id.jsonl'), '');
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.get('temp-id'), h.session, 'the requested transcript id must win over a sibling fork');
    assert.equal(h.session.realSessionId, 'temp-id', 'own transcript must end pending fork detection');
    assert.equal(h.events.filter(e => e.channel === 'session-forked').length, 0);
    fs.writeFileSync(path.join(h.dir, 'later.jsonl'), fork302.replaceAll('fork-302', 'later'));
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.get('temp-id'), h.session);
  } finally { cleanup(tmp); }
});

async function settleForkScan(session) {
  while (session._forkScanBusy) await new Promise(resolve => realSetTimeout(resolve, 1));
}

async function pollFork(predicate) {
  const until = performance.now() + 2000;
  while (!predicate() && performance.now() < until) await new Promise(resolve => realSetTimeout(resolve, 5));
}

for (const repair of [true, false]) {
  test('fork fallback: capped scan gets exactly one later retry, repair=' + repair, async t => {
    const tmp = mkTmp();
    try {
      let now = Date.now();
      t.mock.method(Date, 'now', () => now);
      t.mock.method(process, 'cpuUsage', () => ({ user: 0, system: 0 }));
      const timers = [];
      const h = fork302Fixture(tmp, { setTimeout: fn => { timers.push(fn); return { unref() {} }; } });
      const source = path.join(h.dir, 'source-id.jsonl');
      const turn = { type: 'user', uuid: 'buried-turn', message: { role: 'user', content: 'buried' } };
      const row = JSON.stringify(turn) + '\n';
      fs.writeFileSync(source, JSON.stringify({ type: 'user', uuid: 'head', message: { content: 'head' } }) + '\n' + row);
      const padding = JSON.stringify({ type: 'api-request', data: 'x'.repeat(1024 * 1024) }) + '\n';
      for (let i = 0; i < 68; i++) fs.appendFileSync(source, padding);
      fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), JSON.stringify({ type: 'custom-title', sessionId: 'fork-302' }) + '\n' + row);
      sessionTransitions.detectSessionTransitions(h.folder);
      await settleForkScan(h.session);
      assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), false, 'cap miss must keep the candidate eligible for one retry');
      assert.equal(timers.length, 1, 'cap miss must schedule a later retry');
      if (repair) fs.writeFileSync(source, row);
      now += 1001;
      timers.shift()();
      await settleForkScan(h.session);
      if (timers.length) timers.shift()();
      if (repair) assertFork302(h);
      else {
        assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), true, 'second cap miss must be terminal');
        for (let i = 0; i < 5; i++) sessionTransitions.detectSessionTransitions(h.folder);
        assert.equal(timers.length, 0, 'exhausted cap retries must not loop');
      }
    } finally { cleanup(tmp); }
  });
}

for (const signal of ['copied-turn', 'forkedFrom', 'parentSessionId']) {
  test('fork grace: a foreign ' + signal + ' cannot steal the requested id before 10 seconds', t => {
    const tmp = mkTmp();
    try {
      let now = Date.now();
      t.mock.method(Date, 'now', () => now);
      const timers = [];
      const h = fork302Fixture(tmp, { setTimeout: fn => { timers.push(fn); return { unref() {} }; } });
      h.session._openedAt = now;
      const content = signal === 'copied-turn' ? fork302 : JSON.stringify({ type: 'user',
        ...(signal === 'forkedFrom' ? { forkedFrom: { sessionId: 'source-id' } } : { sessionId: 'source-id' }) }) + '\n';
      fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), content);
      sessionTransitions.detectSessionTransitions(h.folder);
      assert.equal(h.activeSessions.get('temp-id'), h.session, 'foreign fork must wait while the requested id is pending');
      assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), false, 'grace must retain the foreign candidate');
      assert.equal(timers.length, 1, 'grace must arrange a later detection even without another file event');
      now += 9999;
      sessionTransitions.detectSessionTransitions(h.folder);
      assert.equal(h.activeSessions.get('temp-id'), h.session, 'grace must last the full 10 seconds');
      now++;
      timers.shift()();
      assertFork302(h);
    } finally { cleanup(tmp); }
  });
}

test('fork grace: requested file arriving after a foreign fork settles the original tab', () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    h.session._openedAt = Date.now();
    fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), fork302);
    sessionTransitions.detectSessionTransitions(h.folder);
    fs.writeFileSync(path.join(h.dir, 'temp-id.jsonl'), '');
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.equal(h.activeSessions.get('temp-id'), h.session, 'late requested file must retain its allocated tab');
    assert.equal(h.session.realSessionId, 'temp-id');
    assert.equal(h.events.length, 0);
  } finally { cleanup(tmp); }
});

test('header budget: ordinary detection stays at 512 KiB and a pending fork upgrades the cached header', t => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    h.session.forkFrom = null;
    const candidate = path.join(h.dir, 'fork-302.jsonl');
    fs.writeFileSync(candidate, JSON.stringify({ type: 'api-request', data: 'x'.repeat(600 * 1024) }) + '\n'
      + JSON.stringify({ type: 'user', sessionId: 'source-id', message: { role: 'user', content: 'copied' } }) + '\n');
    const fds = new Set();
    const open = fs.openSync, read = fs.readSync, close = fs.closeSync;
    let bytes = 0;
    t.mock.method(fs, 'openSync', (file, ...args) => { const fd = open(file, ...args); if (file === candidate) fds.add(fd); return fd; });
    t.mock.method(fs, 'readSync', (fd, ...args) => { const n = read(fd, ...args); if (fds.has(fd)) bytes += n; return n; });
    t.mock.method(fs, 'closeSync', fd => { fds.delete(fd); return close(fd); });
    sessionTransitions.detectSessionTransitions(h.folder);
    assert.ok(bytes <= 512 * 1024, 'ordinary candidates must read no more than 512 KiB');
    h.session.forkFrom = 'source-id';
    sessionTransitions.detectSessionTransitions(h.folder);
    assertFork302(h);
    assert.ok(bytes > 512 * 1024, 'pending fork must reread a header cached under the smaller budget');
  } finally { cleanup(tmp); }
});


test('fork fallback: backward search stops at the latest compact boundary', async () => {
  const tmp = mkTmp();
  try {
    const h = fork302Fixture(tmp);
    const source = path.join(h.dir, 'source-id.jsonl');
    fs.writeFileSync(source, JSON.stringify({ type: 'user', uuid: 'old-head', message: { content: 'old' } }) + '\n'
      + fork302.replaceAll('fork-302', 'source-id')
      + JSON.stringify({ type: 'system', subtype: 'compact_boundary' }) + '\n'
      + JSON.stringify({ type: 'user', uuid: 'new-summary', message: { content: 'new' } }) + '\n');
    fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), fork302);
    sessionTransitions.detectSessionTransitions(h.folder);
    await pollFork(() => { sessionTransitions.detectSessionTransitions(h.folder); return h.session.knownJsonlFiles.has('fork-302.jsonl'); });
    assert.equal(h.activeSessions.get('temp-id'), h.session, 'a copied turn before the latest compact boundary must not match');
    assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), true, 'boundary miss is terminal, not capped');
  } finally { cleanup(tmp); }
});

function backwardForkFixture(tmp, extra = {}) {
  const h = fork302Fixture(tmp, extra);
  const turn = { type: 'user', sessionId: 'fork-302', uuid: 'backward-target', message: { content: 'copied' } };
  const source = path.join(h.dir, 'source-id.jsonl');
  fs.writeFileSync(source, JSON.stringify({ type: 'user', uuid: 'head', message: { content: 'head' } }) + '\n'
    + JSON.stringify(turn) + '\n'
    + (JSON.stringify({ type: 'assistant', uuid: 'irrelevant', message: { content: 'x'.repeat(1024) } }) + '\n').repeat(1200));
  fs.writeFileSync(path.join(h.dir, 'fork-302.jsonl'), JSON.stringify(turn) + '\n');
  return { ...h, source, turn };
}

for (const contract of ['prefilter', 'read-slice']) {
  test('fork fallback: backward scan bounds ' + contract + ' work', async t => {
    const tmp = mkTmp();
    try {
      t.mock.method(process, 'cpuUsage', () => ({ user: 0, system: 0 }));
      t.mock.method(Date, 'now', () => 100000);
      const h = backwardForkFixture(tmp);
      const parse = JSON.parse, open = fs.promises.open;
      let scanning = false, unrelatedParses = 0, largestRead = 0;
      t.mock.method(fs.promises, 'open', async (...args) => {
        const file = await open(...args);
        const read = file.read.bind(file);
        file.read = async (buffer, offset, length, position) => {
          scanning = true;
          largestRead = Math.max(largestRead, length);
          return read(buffer, offset, length, position);
        };
        return file;
      });
      t.mock.method(JSON, 'parse', (line, ...args) => {
        if (scanning && line.includes('irrelevant')) unrelatedParses++;
        return parse(line, ...args);
      });
      sessionTransitions.detectSessionTransitions(h.folder);
      await settleForkScan(h.session);
      scanning = false;
      sessionTransitions.detectSessionTransitions(h.folder);
      assertFork302(h);
      if (contract === 'prefilter') assert.equal(unrelatedParses, 0, 'irrelevant backward lines must not reach JSON.parse');
      else assert.ok(largestRead <= 512 * 1024, 'backward reads must stay within a 512 KiB slice');
    } finally { cleanup(tmp); }
  });
}

test('fork fallback: CPU time cap is deterministic and excludes async wait time', async t => {
  const tmp = mkTmp();
  try {
    let cpu = 0;
    t.mock.method(Date, 'now', () => 100000);
    t.mock.method(process, 'cpuUsage', previous => ({ user: cpu - (previous?.user || 0), system: 0 }));
    const timers = [];
    const h = backwardForkFixture(tmp, { setTimeout: fn => { timers.push(fn); return { unref() {} }; } });
    fs.appendFileSync(h.source, JSON.stringify({ type: 'assistant', uuid: 'different', message: { content: h.turn.uuid } }) + '\n');
    const parse = JSON.parse, open = fs.promises.open;
    let scanning = false, reads = 0;
    t.mock.method(fs.promises, 'open', async (...args) => {
      const file = await open(...args);
      const read = file.read.bind(file);
      file.read = (...args) => { scanning = true; reads++; return read(...args); };
      return file;
    });
    t.mock.method(JSON, 'parse', (line, ...args) => {
      if (scanning && line.includes('different')) cpu += 251000;
      return parse(line, ...args);
    });
    sessionTransitions.detectSessionTransitions(h.folder);
    await settleForkScan(h.session);
    assert.equal(h.session._forkScans.get('fork-302.jsonl').result, 'capped', '251 ms of scan CPU must cap the attempt');
    assert.equal(reads, 1, 'CPU exhaustion must stop before the next read');
    assert.equal(timers.length, 1, 'CPU cap must schedule a retry');
    assert.equal(h.session.knownJsonlFiles.has('fork-302.jsonl'), false);
  } finally { cleanup(tmp); }
});

test('fork fallback: a rejected completion releases the busy flag and handles its rejection', async t => {
  const tmp = mkTmp();
  try {
    const h = backwardForkFixture(tmp);
    const then = Promise.prototype.then, open = fs.promises.open;
    const rejections = [];
    t.mock.method(Promise.prototype, 'then', function (...args) {
      const next = then.apply(this, args);
      then.call(next, undefined, error => { rejections.push(error); });
      return next;
    });
    let closed;
    const finished = new Promise(resolve => { closed = resolve; });
    t.mock.method(fs.promises, 'open', async (...args) => {
      const file = await open(...args);
      const close = file.close.bind(file);
      file.close = () => {
        void close().then(closed);
        throw new Error('injected close failure');
      };
      return file;
    });
    sessionTransitions.detectSessionTransitions(h.folder);
    await finished;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.session._forkScanBusy, false, 'a rejected scan must release the busy flag');
    assert.ok(rejections.some(error => error.message === 'injected close failure'), 'the injected completion rejection must be exercised');
  } finally { cleanup(tmp); }
});
