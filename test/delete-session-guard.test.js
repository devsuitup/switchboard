// test/delete-session-guard.test.js — delete-session refuses a live session, and refuses when it cannot tell.
// Runs the real bg-agents and cli-session-state against temp dirs. See .ai/contexts/bg-agents.md.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { makeDeleteSessionGuard } = require('../delete-session-guard');
const bgAgents = require('../src/main/bg-agents/bg-agents');
const cliSessionState = require('../cli-session-state');

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const SID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const UPPER = SID.toUpperCase();

function setup({ jobsDir, descriptorsDir }) {
  bgAgents.init({
    jobsDir, log: silentLog, runClaude: async () => ({ code: 1, stdout: '', stderr: '' }),
    cliSessionState, homeDir: os.tmpdir(), resolveProjectRoots: async () => null,
  });
  cliSessionState.init({
    dir: descriptorsDir, activeSessions: new Map(), log: silentLog, onIdle: () => {},
    isProcessAlive: () => true, readProcStart: () => '111', readParentPid: () => 1, ownPid: 99999, platform: 'linux',
  });
}

function refusal(id, activeSessions = new Map()) {
  return makeDeleteSessionGuard({ activeSessions, bgAgents, cliSessionState, sessionHasPty: () => false, ptyPids: () => [] })(id);
}

function mergedRefusal(id, activeSessions = new Map()) {
  return makeDeleteSessionGuard({
    activeSessions, bgAgents, cliSessionState, sessionHasPty: () => false, ptyPids: () => [],
    getMergedMemberIds: () => [SID],
  })(id);
}

function writeJob(jobsDir, id, state) {
  fs.mkdirSync(path.join(jobsDir, id), { recursive: true });
  fs.writeFileSync(path.join(jobsDir, id, 'state.json'), JSON.stringify({
    state, linkScanPath: `/home/u/.claude/projects/-w/${SID}.jsonl`,
  }));
}

function writeDescriptor(descriptorsDir, pid, sessionId) {
  fs.mkdirSync(descriptorsDir, { recursive: true });
  fs.writeFileSync(path.join(descriptorsDir, `${pid}.json`), JSON.stringify({ pid, sessionId, procStart: '111', status: 'idle' }));
}

let root;
test.beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-del-guard-')); });
test.afterEach(() => {
  bgAgents.stop();
  cliSessionState.stop();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

test('nothing live and neither directory present: the delete may go ahead', async () => {
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir: path.join(root, 'sessions') });
  assert.equal(await refusal(SID), null);
});

test('deleting a merged representative refuses its member live in an open terminal', async () => {
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir: path.join(root, 'sessions') });
  assert.equal(await mergedRefusal('representative', new Map([[SID, { exited: false }]])), 'session is still running in this window — use Stop on its row in the sidebar, then retry Delete');
  assert.equal(await mergedRefusal('representative', new Map([[SID, { exited: true }]])), null);
});

test('the main-process delete guard reads merged member ids from the current cache before refusing', async () => {
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir: path.join(root, 'sessions') });
  const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
  const start = source.indexOf('function getConversationPartIds(');
  const guardStart = source.indexOf('const deleteSessionGuard = makeDeleteSessionGuard(', start);
  const end = source.indexOf(');', guardStart) + 2;
  const rows = [{ sessionId: SID, mergedIntoSessionId: 'representative', projectPath: '/p', folder: '-p' },
    { sessionId: 'representative', projectPath: '/p', folder: '-p' }];
  const context = vm.createContext({
    makeDeleteSessionGuard, activeSessions: new Map([[SID, { exited: false }]]),
    bgAgents, cliSessionState, sessionHasPty: () => false, ptyPids: () => [], getAllCached: () => rows,
    sessionCache: require('../sidebar-bg-sessions'),
    getCachedSession: id => rows.find(row => row.sessionId === id) || null, getHarness: require('../src/main/harnesses').getHarness,
  });
  const guard = vm.runInContext(source.slice(start, end) + '\ndeleteSessionGuard;', context, { filename: 'main.js' });
  assert.equal(await guard('REPRESENTATIVE'), 'session is still running in this window — use Stop on its row in the sidebar, then retry Delete');
  rows[0].mergedIntoSessionId = 'another representative';
  assert.equal(await guard('representative'), null);
});

test('deleting a merged representative refuses a member with a live background job', async () => {
  const jobsDir = path.join(root, 'jobs');
  writeJob(jobsDir, 'aaaaaaaa', 'working');
  setup({ jobsDir, descriptorsDir: path.join(root, 'sessions') });
  assert.match(await mergedRefusal('representative'), /background job aaaaaaaa is still running/);
});

test('deleting a merged representative refuses a member live outside this window', async () => {
  const descriptorsDir = path.join(root, 'sessions');
  writeDescriptor(descriptorsDir, 4242, SID);
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir });
  assert.match(await mergedRefusal('representative'), /session is still running outside this window/);
});

test('a job that is done does not hold the session', async () => {
  const jobsDir = path.join(root, 'jobs');
  writeJob(jobsDir, 'aaaaaaaa', 'done');
  setup({ jobsDir, descriptorsDir: path.join(root, 'sessions') });
  assert.equal(await refusal(SID), null);
});

test('no roster loaded and an unreadable jobs directory: refused, with the reason', async () => {
  const jobsDir = path.join(root, 'jobs');
  fs.writeFileSync(jobsDir, 'not a directory');
  setup({ jobsDir, descriptorsDir: path.join(root, 'sessions') });
  assert.match(await refusal(SID), /cannot tell whether a background job[\s\S]*not deleted/);
});

test('an unreadable descriptor directory: refused, with the reason', async () => {
  const descriptorsDir = path.join(root, 'sessions');
  fs.writeFileSync(descriptorsDir, 'not a directory');
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir });
  assert.match(await refusal(SID), /cannot tell whether this session is still running elsewhere/);
});

test('a live job, with no roster loaded, refuses the delete whatever the case of the id', async () => {
  for (const state of ['working', 'blocked']) {
    const jobsDir = path.join(root, `jobs-${state}`);
    writeJob(jobsDir, 'aaaaaaaa', state);
    setup({ jobsDir, descriptorsDir: path.join(root, 'sessions') });
    assert.match(await refusal(SID), /background job aaaaaaaa is still running/);
    assert.match(await refusal(UPPER), /background job aaaaaaaa is still running/);
  }
});

test('a live job whose state names no session cannot be ruled out: refused', async () => {
  const jobsDir = path.join(root, 'jobs');
  fs.mkdirSync(path.join(jobsDir, 'aaaaaaaa'), { recursive: true });
  fs.writeFileSync(path.join(jobsDir, 'aaaaaaaa', 'state.json'), JSON.stringify({ state: 'working' }));
  setup({ jobsDir, descriptorsDir: path.join(root, 'sessions') });
  assert.match(await refusal(SID), /does not name its session/);
});

test('a session live in another process refuses the delete whatever the case of the id', async () => {
  const descriptorsDir = path.join(root, 'sessions');
  writeDescriptor(descriptorsDir, 4242, SID);
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir });
  assert.match(await refusal(UPPER), /still running outside this window/);
  fs.rmSync(path.join(descriptorsDir, '4242.json'));
  writeDescriptor(descriptorsDir, 4242, UPPER);
  assert.match(await refusal(SID), /still running outside this window/);
});

test('an open terminal holds the session under any case, by its id or its real id', async () => {
  setup({ jobsDir: path.join(root, 'jobs'), descriptorsDir: path.join(root, 'sessions') });
  assert.match(await refusal(UPPER, new Map([[SID, { exited: false }]])), /Stop on its row in the sidebar/);
  assert.match(await refusal(UPPER, new Map([['tmp-1', { exited: false, realSessionId: SID }]])), /Stop on its row in the sidebar/);
  assert.equal(await refusal(UPPER, new Map([[SID, { exited: true }]])), null);
});

test('a job in a state this version does not know cannot be ruled out: refused', async () => {
  const jobsDir = path.join(root, 'jobs');
  writeJob(jobsDir, 'aaaaaaaa', 'paused');
  setup({ jobsDir, descriptorsDir: path.join(root, 'sessions') });
  assert.match(await refusal(SID), /state this version does not know/);
});

test('a stale cached working entry does not outvote a done job file', async () => {
  const jobsDir = path.join(root, 'jobs');
  writeJob(jobsDir, 'aaaaaaaa', 'working');
  bgAgents.init({
    jobsDir, log: silentLog, cliSessionState, homeDir: os.tmpdir(), resolveProjectRoots: async () => null,
    runClaude: async (argv) => (argv[0] === 'agents'
      ? { code: 0, stdout: JSON.stringify([{ id: 'aaaaaaaa', sessionId: SID, kind: 'background', state: 'working', cwd: root }]), stderr: '' }
      : { code: 1, stdout: '', stderr: '' }),
  });
  cliSessionState.init({
    dir: path.join(root, 'sessions'), activeSessions: new Map(), log: silentLog, onIdle: () => {},
    isProcessAlive: () => true, readProcStart: () => '111', readParentPid: () => 1, ownPid: 99999, platform: 'linux',
  });
  bgAgents.start();
  await bgAgents.reconcile();
  writeJob(jobsDir, 'aaaaaaaa', 'done');
  assert.equal(bgAgents.getSnapshot().roster.find(e => e.id === 'aaaaaaaa').state, 'working', 'the cache is still stale');
  assert.equal(await refusal(SID), null);
});

test('a cached live job whose state.json is missing still refuses the delete', async () => {
  for (const layout of ['no job directory', 'empty job directory']) {
    const jobsDir = path.join(root, `jobs-${layout.replace(/ /g, '-')}`);
    fs.mkdirSync(jobsDir, { recursive: true });
    if (layout === 'empty job directory') fs.mkdirSync(path.join(jobsDir, 'aaaaaaaa'));
    bgAgents.init({
      jobsDir, log: silentLog, cliSessionState, homeDir: os.tmpdir(), resolveProjectRoots: async () => null,
      runClaude: async (argv) => (argv[0] === 'agents'
        ? { code: 0, stdout: JSON.stringify([{ id: 'aaaaaaaa', sessionId: SID, kind: 'background', state: 'working', cwd: root }]), stderr: '' }
        : { code: 1, stdout: '', stderr: '' }),
    });
    cliSessionState.init({
      dir: path.join(root, 'sessions'), activeSessions: new Map(), log: silentLog, onIdle: () => {},
      isProcessAlive: () => true, readProcStart: () => '111', readParentPid: () => 1, ownPid: 99999, platform: 'linux',
    });
    bgAgents.start();
    await bgAgents.reconcile();
    assert.match(await refusal(UPPER), /background job aaaaaaaa is still running/, layout);
    bgAgents.stop();
  }
});

test('a live job of another session does not refuse the delete, from the file or from the cache', async () => {
  const OTHER = 'ffffffff-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const jobsDir = path.join(root, 'jobs');
  fs.mkdirSync(path.join(jobsDir, 'aaaaaaaa'), { recursive: true });
  fs.writeFileSync(path.join(jobsDir, 'aaaaaaaa', 'state.json'), JSON.stringify({
    state: 'working', linkScanPath: `/home/u/.claude/projects/-w/${OTHER}.jsonl`,
  }));
  bgAgents.init({
    jobsDir, log: silentLog, cliSessionState, homeDir: os.tmpdir(), resolveProjectRoots: async () => null,
    runClaude: async (argv) => (argv[0] === 'agents'
      ? { code: 0, stdout: JSON.stringify([
        { id: 'aaaaaaaa', sessionId: OTHER, kind: 'background', state: 'working', cwd: root },
        { id: 'bbbbbbbb', sessionId: OTHER, kind: 'background', state: 'blocked', cwd: root },
      ]), stderr: '' }
      : { code: 1, stdout: '', stderr: '' }),
  });
  cliSessionState.init({
    dir: path.join(root, 'sessions'), activeSessions: new Map(), log: silentLog, onIdle: () => {},
    isProcessAlive: () => true, readProcStart: () => '111', readParentPid: () => 1, ownPid: 99999, platform: 'linux',
  });
  bgAgents.start();
  await bgAgents.reconcile();
  assert.equal(await refusal(SID), null);
  assert.match(await refusal(OTHER.toUpperCase()), /background job aaaaaaaa is still running/);
});
