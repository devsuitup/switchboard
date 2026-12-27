'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const openStore = require('./fixtures/conversation-store.cjs');
const { fixture } = require('./fixtures/warm-start-1144.cjs');
const sqlite = { skip: !openStore.supported && 'SQLite requires native binding or Node 22' };
const turn = () => new Promise(resolve => setImmediate(resolve));

function latch() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('cold publication bounds synchronous source and row checks per event-loop turn', sqlite, async t => {
  const f = await fixture(t, { separateReader: true });
  const total = 2000;
  for (let i = 0; i < total; i++) f.write('yield-' + i);
  let measuring = false, operations = 0, maximum = 0, stats = 0, rows = 0, reset;
  const count = () => {
    if (!measuring) return;
    maximum = Math.max(maximum, ++operations);
    reset ||= setImmediate(() => { operations = 0; reset = null; });
  };
  const stat = fs.statSync;
  t.mock.method(fs, 'statSync', function (file, ...args) {
    if (measuring && typeof file === 'string' && file.startsWith(f.dir + path.sep) && file.endsWith('.jsonl')) {
      stats++;
      count();
    }
    return stat.call(this, file, ...args);
  });
  const getRow = f.reader.getCachedSession;
  t.mock.method(f.reader, 'getCachedSession', (...args) => {
    if (measuring) { rows++; count(); }
    return getRow(...args);
  });
  const emit = Worker.prototype.emit;
  t.mock.method(Worker.prototype, 'emit', function (event, msg, ...args) {
    if (event === 'message' && msg?.type === 'folder' && msg.result?.folder === f.folder) measuring = true;
    return emit.call(this, event, msg, ...args);
  });
  let acknowledged = false, names = [];
  t.mock.method(f.writer, 'writeScannedFolder', async result => {
    measuring = false;
    await turn();
    f.db.upsertCachedSessions(result.sessions);
    acknowledged = true;
    operations = 0;
    measuring = true;
    return result.sessions.length;
  });
  t.mock.method(f.writer, 'deriveCachedNames', async candidates => {
    assert.equal(acknowledged, true, 'names follow the body ACK');
    names = candidates;
    return true;
  });
  let result;
  try { result = await f.cache.populateCacheViaWorker(); }
  finally { measuring = false; clearImmediate(reset); }
  assert.equal(result.ok, true, result.error);
  assert.equal(stats, total * 2, 'both source validation and post-ACK name validation visit every transcript');
  assert.equal(rows, total, 'pre-publication row validation visits every transcript');
  assert.ok(maximum <= 50, 'publication performed ' + maximum + ' synchronous source/row checks in one turn; limit is 50');
  const cached = f.reader.getCachedByFolder(f.folder);
  assert.equal(cached.length, total);
  assert.ok(cached.every(row => row.fullReadStamp));
  assert.equal(names.length, total);
  assert.equal(f.reader.isInitialScanComplete(), true);
});

test('same-folder publications wait for a failed predecessor and then continue', sqlite, async t => {
  const f = await fixture(t);
  f.write('queued');
  const entered = latch(), release = latch(), secondResult = latch();
  let writes = 0, messages = 0;
  const emit = Worker.prototype.emit;
  t.mock.method(Worker.prototype, 'emit', function (event, msg, ...args) {
    if (event === 'message' && msg?.type === 'folder' && msg.result?.folder === f.folder && ++messages === 2) secondResult.resolve();
    return emit.call(this, event, msg, ...args);
  });
  const write = f.writer.writeScannedFolder;
  t.mock.method(f.writer, 'writeScannedFolder', async (...args) => {
    if (++writes === 1) {
      entered.resolve();
      await release.promise;
      throw new Error('injected publication failure');
    }
    return write(...args);
  });
  const options = { projectsDir: f.projects, folders: [f.folder] };
  const first = f.cache.scanFoldersViaWorker(options);
  await entered.promise;
  const second = f.cache.scanFoldersViaWorker(options);
  try {
    await secondResult.promise;
    await turn();
    assert.equal(writes, 1, 'a second publication must wait until the first publication settles');
  } finally {
    release.resolve();
    await Promise.all([first, second]);
  }
  assert.equal((await first).ok, false);
  assert.equal((await second).ok, true);
  assert.equal(writes, 2);
  assert.equal(f.db.getCachedByFolder(f.folder).length, 1);
});
