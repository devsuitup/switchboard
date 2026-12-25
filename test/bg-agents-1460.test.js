'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { setupSidebarDom } = require('./dom-setup');
const { setup } = require('./continuations-harness');
const bg = require('../src/main/bg-agents/bg-agents');
const { parseJobState } = require('../src/main/bg-agents/bg-agents-roster');
const { encodeProjectPath } = require('../encode-project-path');

const OLD_JOB = '305bc432';
const OLD_SID = '305bc432-d92e-4cb0-a9a2-82f13d1a7639';
const NEW_JOB = '42b5b83f';
const NEW_SID = '42b5b83f-a695-416b-b111-9c2d42c97f64';

function fixture(t, { oldState = 'failed', copied = true, carry, extraJobs = {}, oldExtra = {} } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-1460-')));
  const jobsDir = path.join(dir, 'jobs');
  const cwd = path.join(dir, 'project');
  fs.mkdirSync(cwd);
  const transcript = path.join(dir, '.claude', 'projects', encodeProjectPath(cwd), OLD_SID + '.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  fs.writeFileSync(transcript, '{}\n');
  const write = (id, raw) => {
    fs.mkdirSync(path.join(jobsDir, id), { recursive: true });
    fs.writeFileSync(path.join(jobsDir, id, 'state.json'), JSON.stringify(raw));
  };
  const oldRaw = { state: oldState, detail: 'before restart', sessionId: OLD_SID, cwd, name: 'supervision-locale',
    linkScanPath: transcript, respawnFlags: ['--name', 'supervision-locale'], updatedAt: '2026-12-25T18:00:00.000Z', ...oldExtra };
  const newRaw = { state: 'working', detail: '(idle — send a prompt to start)', sessionId: NEW_SID, resumeSessionId: NEW_SID,
    cwd, name: 'supervision-locale', nameSource: 'user', updatedAt: '2026-12-25T18:29:31.868Z',
    ...(copied ? { copiedFromSessionId: OLD_SID.toUpperCase() } : {}) };
  write(OLD_JOB, oldRaw);
  write(NEW_JOB, newRaw);
  for (const [id, raw] of Object.entries(extraJobs)) write(id, { cwd, ...raw });
  const descriptors = [{ kind: 'bg', jobId: NEW_JOB, sessionId: NEW_SID, pid: 4242, cwd }];
  const cliSessionState = { readAllDescriptors: () => descriptors, ensureWatching() {}, onDescriptorsChanged: () => () => {} };
  const settings = {};
  const carried = [];
  const options = { jobsDir, homeDir: dir, cliSessionState, resolveProjectRoots: async () => null, resolveTranscriptPath: () => null,
    getSetting: key => settings[key], setSetting: async (key, value) => { settings[key] = value; },
    deleteSetting: async key => { delete settings[key]; }, listSettingKeys: prefix => Object.keys(settings).filter(key => key.startsWith(prefix)),
    carrySessionMeta: async (from, to) => { carried.push([from, to]); if (carry) await carry(from, to); },
    runClaude: async argv => argv[0] === 'agents'
      ? { code: 0, stdout: JSON.stringify([
        ...Object.entries(extraJobs).map(([id, raw]) => ({ kind: 'background', id, sessionId: raw.sessionId, state: raw.state, cwd })),
        { kind: 'background', id: OLD_JOB, sessionId: OLD_SID, state: oldState, cwd },
        { kind: 'background', id: NEW_JOB, sessionId: NEW_SID, state: 'working', cwd, pid: 4242 }]), stderr: '' }
      : { code: 1, stdout: '', stderr: 'job not found' } };
  bg.init(options); bg.start();
  t.after(() => { bg.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, cwd, jobsDir, write, oldRaw, newRaw, carried, settings, options };
}

test('1460 job state exposes the session it was copied from', () => {
  const job = parseJobState(JSON.stringify({ state: 'working', sessionId: NEW_SID, copiedFromSessionId: OLD_SID.toUpperCase() }));
  assert.equal(job.copiedFromSessionId, OLD_SID, 'copiedFromSessionId must be read and normalised');
  assert.equal(parseJobState(JSON.stringify({ state: 'working', sessionId: NEW_SID, copiedFromSessionId: 'not-a-uuid' })).copiedFromSessionId, null);
});

for (const oldState of ['failed', 'done']) test('1460 a job copied by the daemon supersedes the old row, old state=' + oldState, async t => {
  fixture(t, { oldState });
  await bg.reconcile();
  const old = bg.getSnapshot().roster.find(e => e.id === OLD_JOB);
  assert.deepEqual(old.resumedAs, { id: NEW_JOB, name: 'supervision-locale' }, 'old row must name the job that continues it');
  assert.equal(old.resume, undefined, 'a superseded row must not offer another resume');
  assert.equal(old.detail, null);
  const refused = await bg.runVerb('respawn', OLD_JOB);
  assert.equal(refused.code, 'already-resumed', 'Respawn of the superseded job must ask first');
  assert.equal(bg.getSnapshot().roster.find(e => e.id === NEW_JOB).resumedAs, undefined, 'the new job is not superseded by itself');
});

test('1460 a job without copiedFromSessionId supersedes nothing', async t => {
  const f = fixture(t, { copied: false });
  await bg.reconcile();
  assert.equal(bg.getSnapshot().roster.find(e => e.id === OLD_JOB).resumedAs, undefined);
  assert.deepEqual(f.carried, []);
});

test('1460 per-session metadata is carried once per copy, across rereads', async t => {
  const f = fixture(t);
  let notified = 0;
  bg.onJobsChanged(() => { notified++; });
  await bg.reconcile();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(notified >= 1, 'a carried copy must refresh the sidebar even when no job field changed');
  await bg.reconcile();
  f.write(NEW_JOB, { ...f.newRaw, detail: 'working on it' });
  await bg.reconcile();
  assert.deepEqual(f.carried, [[OLD_SID, NEW_SID]], 'carry-over must run exactly once for one copy');
});

test('1460 a failed carry-over is retried on the next read', async t => {
  let fail = true;
  const f = fixture(t, { carry: async () => { if (fail) { fail = false; throw new Error('writer busy'); } } });
  await bg.reconcile();
  await new Promise(resolve => setImmediate(resolve));
  await bg.reconcile();
  await new Promise(resolve => setImmediate(resolve));
  await bg.reconcile();
  assert.deepEqual(f.carried, [[OLD_SID, NEW_SID], [OLD_SID, NEW_SID]]);
});

test('1460 main wires the carry-over to the one-time metadata copy', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const init = main.slice(main.indexOf('bgAgents.init({'), main.indexOf('\n});', main.indexOf('bgAgents.init({')));
  assert.match(init, /carrySessionMeta: \(fromId, toId\) => writer\.copySessionMeta\(fromId, toId\)/);
});

function renderer(t) {
  const h = setupSidebarDom();
  t.after(() => h.destroy());
  h.evalPublic('resume-guard.js');
  h.evalPublic('agents-view.js');
  return h;
}

const oldEntry = { id: OLD_JOB, kind: 'background', state: 'done', hosted: false, sessionId: OLD_SID, resumedAs: { id: NEW_JOB, name: 'supervision-locale' } };
const newEntry = { id: NEW_JOB, kind: 'background', state: 'working', hosted: true, sessionId: NEW_SID, cwd: '/project', name: 'supervision-locale' };
const oldRow = () => ({ sessionId: OLD_SID, identityJobId: OLD_JOB, identitySessionId: OLD_SID, bgJobId: OLD_JOB, bgSessionId: OLD_SID,
  name: 'supervision-locale', projectPath: '/project', starred: 1 });

for (const live of [true, false]) test('1460 the superseded sidebar row reaches the new job before its first prompt, live=' + live, async t => {
  const h = renderer(t);
  h.window.applyAgentsSnapshot({ roster: [oldEntry, { ...newEntry, hosted: live }], daemonReachable: true });
  const row = oldRow();
  h.window.sessionMap.set(OLD_SID, row);
  const opened = [];
  h.window.openSession = (session, options, flags) => { opened.push({ session, options, flags }); };
  h.sidebar.renderProjects([{ folder: '-project', projectPath: '/project', sessions: [row] }], true);
  const item = h.document.getElementById('si-' + OLD_SID);
  assert.ok(item, 'the superseded row must render');
  assert.match(item.textContent, /Resumed as supervision-locale \(42b5b83f\)/);
  const attach = item.querySelector('.session-resumed-attach-btn');
  if (!live) { assert.equal(attach, null, 'no attach action while the new job has no live worker'); return; }
  assert.ok(attach, 'superseded row must offer to attach the new job');
  attach.click();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].session.sessionId, NEW_SID);
  assert.deepEqual({ ...opened[0].options }, { type: 'attach', jobId: NEW_JOB, cwd: '/project' });
});

test('1460 restore attaches the replacement job in place of the retired entry', async t => {
  const item = { sessionId: OLD_SID, projectPath: '/project', bg: true, attachJobId: OLD_JOB, active: true };
  const h = setup(t, { [OLD_SID]: [] }, { savedEntries: [item] });
  const attached = [];
  h.dom.window.attachResumedJob = (target, flags) => { attached.push({ target, flags }); return true; };
  h.dom.window.backgroundRowEntry = row => row.bgJobId === OLD_JOB ? oldEntry : null;
  h.ctx.savedItem = item;
  vm.runInContext('skippedWorkingSetEntries.set(savedItem.sessionId, { item: savedItem, index: 0 });', h.ctx, { filename: __filename });
  for (const result of [{ action: 'retire', jobId: OLD_JOB, resumedAs: { id: NEW_JOB }, reason: 'Resumed as 42b5b83f.' },
    { action: 'retire', jobId: OLD_JOB }]) {
    h.ctx.api.restoreBackgroundJob = async () => result;
    await h.app.prepareBackgroundRestore(h.rows.get(OLD_SID), item);
  }
  assert.equal(attached.length, 2, 'both retire shapes must attach the job that continues the session');
  assert.equal(attached[0].target.id, NEW_JOB);
  assert.equal(attached[1].target.id, NEW_JOB, 'a retire without resumedAs uses the roster replacement');
  assert.equal(attached[0].flags.automatic, true);
  assert.equal(attached[0].flags.fromRestore, true);
  assert.equal(attached[0].flags.activate, true);
});

test('1460 restore attach of the replacement opens it without switching views', async t => {
  const h = renderer(t);
  h.window.applyAgentsSnapshot({ roster: [oldEntry, newEntry], daemonReachable: true });
  const opened = [];
  h.window.openSession = (session, options, flags) => { opened.push({ session, options, flags }); };
  assert.equal(h.window.attachResumedJob({ id: NEW_JOB }, { automatic: true, fromRestore: true, activate: false }), true);
  assert.equal(opened[0].options.jobId, NEW_JOB);
  assert.equal(opened[0].flags.fromRestore, true);
  assert.equal(h.window.attachResumedJob({ id: 'ffffffff' }, { automatic: true }), false, 'an unknown replacement opens nothing');
  assert.equal(opened.length, 1);
});

const openStore = require('./fixtures/conversation-store.cjs');
const { createWriterCommands } = require('../session-index-commands');
const storeSupported = { skip: !openStore.supported && 'native SQLite ABI differs; node:sqlite requires Node 22' };

function store(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-1460-'));
  const prior = process.env.SWITCHBOARD_DATA_DIR;
  process.env.SWITCHBOARD_DATA_DIR = root;
  const db = openStore();
  t.after(() => {
    db.closeDb();
    if (prior === undefined) delete process.env.SWITCHBOARD_DATA_DIR;
    else process.env.SWITCHBOARD_DATA_DIR = prior;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const commands = createWriterCommands(db);
  const carry = (from, to) => (commands.copySessionMeta || commands.rekeySessionMeta)(from, to);
  return { db, commands, carry };
}

test('1460 the carried pin is idempotent and never undoes a later unpin of the new session', storeSupported, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-1460-'));
  const prior = process.env.SWITCHBOARD_DATA_DIR;
  process.env.SWITCHBOARD_DATA_DIR = root;
  const db = openStore();
  t.after(() => {
    db.closeDb();
    if (prior === undefined) delete process.env.SWITCHBOARD_DATA_DIR;
    else process.env.SWITCHBOARD_DATA_DIR = prior;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const commands = createWriterCommands(db);
  const carry = (from, to) => (commands.copySessionMeta || commands.rekeySessionMeta)(from, to);
  db.setStarred([OLD_SID], true);
  carry(OLD_SID, NEW_SID);
  assert.equal(db.getMeta(NEW_SID).starred, 1, 'the pin must follow the copy');
  carry(OLD_SID, NEW_SID);
  assert.equal(db.getMeta(NEW_SID).starred, 1, 'a repeated carry-over changes nothing');
  db.setStarred([NEW_SID], false);
  carry(OLD_SID, NEW_SID);
  assert.equal(db.getMeta(NEW_SID).starred, 0, 'a later unpin of the new session survives a repeated carry-over');
  assert.equal(db.getMeta(OLD_SID).starred, 1, 'the old session keeps its own pin');
});

test('1460 R2 a legacy pin follows the copy even when the new session already has a title row', storeSupported, t => {
  const { db, carry } = store(t);
  db.connection.prepare('INSERT INTO session_meta (sessionId, name, starred) VALUES (?, ?, ?)').run(OLD_SID, null, 1);
  db.setName(NEW_SID, 'title from transcript', 'transcript');
  assert.equal(db.getMeta(NEW_SID).starred, 0);
  carry(OLD_SID, NEW_SID);
  assert.equal(db.getMeta(NEW_SID).starred, 1, 'an untouched target field must take the source pin');
  assert.equal(db.getMeta(NEW_SID).name, 'title from transcript', 'no user rename on the source: the target title stays');
});

test('1460 R2 an explicit edit of the new session wins over the copy', storeSupported, t => {
  const { db, carry } = store(t);
  db.setStarred([OLD_SID], true);
  db.setStarred([NEW_SID], false);
  db.setName([NEW_SID], 'chosen here', 'user');
  db.setName([OLD_SID], 'older name', 'user');
  carry(OLD_SID, NEW_SID);
  assert.equal(db.getMeta(NEW_SID).starred, 0);
  assert.equal(db.getMeta(NEW_SID).name, 'chosen here');
});

test('1460 R3 a restart never repeats a completed carry over later edits', storeSupported, async t => {
  const { db, carry } = store(t);
  db.setStarred([OLD_SID], true);
  db.setName([OLD_SID], 'first name', 'user');
  const f = fixture(t, { carry: async (from, to) => carry(from, to) });
  await bg.reconcile();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(db.getMeta(NEW_SID).starred, 1, 'the initial carry must happen');
  db.setStarred([NEW_SID], false);
  db.setName([NEW_SID], 'my new session', 'user');
  db.setStarred([OLD_SID], true);
  db.setName([OLD_SID], 'old record', 'user');
  db.setArchived([OLD_SID], true);
  bg.stop(); bg.init(f.options); bg.start();
  await bg.reconcile();
  await new Promise(resolve => setImmediate(resolve));
  const meta = db.getMeta(NEW_SID);
  assert.deepEqual({ starred: meta.starred, name: meta.name, archived: meta.archived }, { starred: 0, name: 'my new session', archived: 0 });
  assert.equal(f.carried.length, 1, 'a completed copy is never carried again');
});

test('1460 R1 the newest copy stays the successor when an older copy changes state', async t => {
  const OTHER_JOB = 'bbbbbbbb', OTHER_SID = 'bbbbbbbb-1111-4111-8111-111111111111';
  const f = fixture(t, { extraJobs: { [OTHER_JOB]: { state: 'working', sessionId: OTHER_SID, copiedFromSessionId: OLD_SID,
    createdAt: '2026-12-25T18:10:00.000Z', updatedAt: '2026-12-25T18:10:05.000Z' } } });
  f.write(NEW_JOB, { ...f.newRaw, createdAt: '2026-12-25T18:20:00.000Z' });
  await bg.reconcile();
  assert.equal(bg.getSnapshot().roster.find(e => e.id === OLD_JOB).resumedAs.id, NEW_JOB);
  f.write(OTHER_JOB, { cwd: f.cwd, state: 'stopped', sessionId: OTHER_SID, copiedFromSessionId: OLD_SID,
    createdAt: '2026-12-25T18:10:00.000Z', updatedAt: '2026-12-25T18:30:00.000Z' });
  await bg.reconcile();
  assert.equal(bg.getSnapshot().roster.find(e => e.id === OLD_JOB).resumedAs.id, NEW_JOB, 'stopping an older copy must not replace the newer successor');
});

test('1460 R1 copies without a creation time are ambiguous and link nothing', async t => {
  const OTHER_JOB = 'bbbbbbbb', OTHER_SID = 'bbbbbbbb-1111-4111-8111-111111111111';
  fixture(t, { extraJobs: { [OTHER_JOB]: { state: 'working', sessionId: OTHER_SID, copiedFromSessionId: OLD_SID, updatedAt: '2026-12-25T18:40:00.000Z' } } });
  await bg.reconcile();
  assert.equal(bg.getSnapshot().roster.find(e => e.id === OLD_JOB).resumedAs, undefined);
});

test('1460 R4 a late replacement attach keeps the tab the user selected meanwhile', async t => {
  const item = { sessionId: OLD_SID, projectPath: '/project', bg: true, attachJobId: OLD_JOB, active: true };
  const h = setup(t, { [OLD_SID]: [] }, { savedEntries: [item] });
  const attached = [];
  h.dom.window.attachResumedJob = (target, flags) => { attached.push(flags); return true; };
  h.ctx.savedItem = item;
  vm.runInContext('skippedWorkingSetEntries.set(savedItem.sessionId, { item: savedItem, index: 0 });', h.ctx, { filename: __filename });
  let reply;
  h.ctx.api.restoreBackgroundJob = () => new Promise(resolve => { reply = resolve; });
  const pending = h.app.prepareBackgroundRestore(h.rows.get(OLD_SID), item);
  await new Promise(resolve => setImmediate(resolve));
  vm.runInContext("activeSessionId = 'user-tab';", h.ctx, { filename: __filename });
  reply({ action: 'retire', jobId: OLD_JOB, resumedAs: { id: NEW_JOB } });
  await pending;
  assert.equal(attached.length, 1);
  const shows = attached[0].activate !== false && (attached[0].activeFrom === undefined || attached[0].activeFrom === 'user-tab');
  assert.equal(shows, false, 'the replacement must not take focus from the tab the user selected');
});

test('1460 R4 a replacement still takes focus when nothing changed since restore started', async t => {
  const item = { sessionId: OLD_SID, projectPath: '/project', bg: true, attachJobId: OLD_JOB, active: true };
  const h = setup(t, { [OLD_SID]: [] }, { savedEntries: [item] });
  const attached = [];
  h.dom.window.attachResumedJob = (target, flags) => { attached.push(flags); return true; };
  h.ctx.savedItem = item;
  vm.runInContext('skippedWorkingSetEntries.set(savedItem.sessionId, { item: savedItem, index: 0 });', h.ctx, { filename: __filename });
  h.ctx.api.restoreBackgroundJob = async () => ({ action: 'retire', jobId: OLD_JOB, resumedAs: { id: NEW_JOB } });
  await h.app.prepareBackgroundRestore(h.rows.get(OLD_SID), item);
  assert.equal(attached[0].activate, true);
  assert.equal(attached[0].activeFrom, vm.runInContext('activeSessionId', h.ctx));
});

test('1460 a copy of a copy inherits the root metadata whatever the read order, across restarts', storeSupported, async t => {
  const { db, carry } = store(t);
  const CHILD_JOB = '11111111', CHILD_SID = '11111111-2222-4333-8444-555555555555';
  db.setStarred([OLD_SID], true);
  db.setName([OLD_SID], 'root name', 'user');
  const f = fixture(t, { carry: async (from, to) => carry(from, to),
    extraJobs: { [CHILD_JOB]: { state: 'working', sessionId: CHILD_SID, copiedFromSessionId: NEW_SID, createdAt: '2026-12-25T18:40:00.000Z' } } });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
  await bg.reconcile();
  await settle();
  assert.equal(db.getMeta(NEW_SID)?.starred, 1, 'the intermediate copy inherits the root pin');
  assert.equal(db.getMeta(CHILD_SID)?.starred, 1, 'the copy of the copy inherits the root pin');
  assert.equal(db.getMeta(CHILD_SID)?.name, 'root name');
  bg.stop(); bg.init(f.options); bg.start();
  await bg.reconcile();
  await settle();
  assert.equal(db.getMeta(CHILD_SID)?.starred, 1, 'the chain stays converged after restart');
});

const settled = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
const THIRD_JOB = '0c0c0c0c', THIRD_SID = '0c0c0c0c-1111-4111-8111-111111111111';

for (const size of [2, 3]) test('1460 a ' + size + '-session copy cycle settles and carries once the cycle is repaired', async t => {
  const f = fixture(t, size === 2
    ? { oldExtra: { copiedFromSessionId: NEW_SID } }
    : { oldExtra: { copiedFromSessionId: THIRD_SID }, extraJobs: { [THIRD_JOB]: { state: 'working', sessionId: THIRD_SID, copiedFromSessionId: NEW_SID, createdAt: '2026-12-25T18:40:00.000Z' } } });
  await bg.reconcile();
  await settled();
  assert.deepEqual(f.carried, [], 'a cycle has no root to carry from');
  f.write(OLD_JOB, f.oldRaw.copiedFromSessionId ? Object.fromEntries(Object.entries(f.oldRaw).filter(([key]) => key !== 'copiedFromSessionId')) : f.oldRaw);
  await bg.reconcile();
  await settled();
  const expected = size === 2 ? [[OLD_SID, NEW_SID]] : [[OLD_SID, NEW_SID], [NEW_SID, THIRD_SID]];
  assert.deepEqual([...f.carried].sort(), expected.sort(), 'after the repair, reads must carry without a restart');
  assert.ok(f.settings['carriedBgCopy:' + NEW_JOB], 'the repaired carry is recorded');
});
