'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const { spawn } = require('node:child_process');
const openStore = require('./fixtures/conversation-store.cjs');
require('./fixtures/isolated-codex-home.cjs')(test);
const cache = require('../session-cache');
const { fixture, OLD } = require('./fixtures/continuation-718.cjs');

test('the delayed worker fixture wraps async reconciliation and delays after folder progress', async t => {
  const h = fixture(t); h.write(OLD);
  const reconcile = cache.reconcileCacheFromFilesystemAsync, sync = cache.reconcileCacheFromFilesystem;
  t.after(() => { cache.reconcileCacheFromFilesystemAsync = reconcile; cache.reconcileCacheFromFilesystem = sync; });
  const events = [];
  const filename = path.join(__dirname, 'fixtures/projects-worker-delayed.cjs');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require(name) {
      if (name === 'node:worker_threads') return { workerData: { reconcileFolderDelayMs: 17 } };
      if (name === '../../session-cache') return cache;
      assert.equal(name, '../../workers/projects-query');
      return {};
    },
    Atomics: { wait(_array, index, value, delay) { assert.equal(index, 0); assert.equal(value, 0); events.push(['delay', delay]); } },
  }, { filename });
  await cache.reconcileCacheFromFilesystemAsync({ throttle: false, onFolder: folder => events.push(['progress', folder]) });
  assert.deepEqual(events, [['progress', h.folder], ['delay', 17]]);
  assert.ok(h.rows.has(OLD), 'the actual async sweep indexed the source');
});

async function runReconcileFixture(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-worker-reconcile-'));
  let child;
  let closed;
  try {
    child = spawn(process.execPath, [path.join(__dirname, 'fixtures', 'projects-worker-slow-reconcile.cjs')], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, SWITCHBOARD_DATA_DIR: dir, ...extraEnv },
      signal: t.signal,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '', failure;
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', error => { failure = error; });
    closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    const { code, signal } = await closed;
    const details = 'projects worker fixture: code=' + code + ', signal=' + signal
      + ', error=' + (failure?.code || 'none') + '\n' + stderr + '\n' + stdout;
    assert.ifError(failure);
    assert.equal(code, 0, details);
    return stdout;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const RECONCILE_FIXTURE_TIMEOUT_MS = 120000;
const sqliteOptions = { timeout: RECONCILE_FIXTURE_TIMEOUT_MS, skip: !openStore.supported && 'SQLite requires a compatible native module or Node 22' };

test('an injected slow real sweep persists folders and completes after its caller deadline', sqliteOptions, async t => {
  assert.match(await runReconcileFixture(t), /slow reconcile progress verified/);
});

test('a hung real reconcile rejects outstanding waiters at its hard ceiling and restarts', sqliteOptions, async t => {
  assert.match(await runReconcileFixture(t, { PROJECTS_WORKER_HUNG_RECONCILE: '1' }), /hung reconcile ceiling verified/);
});
