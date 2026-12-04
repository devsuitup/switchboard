'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { spawnSync } = require('node:child_process');
const {
  createHeartbeatBuffer, createActivityRecorder, readHeartbeat, createStallDetector,
  createHangLogWriter, startMainHangWatchdog, trackLogFile, WORKER_PATH,
} = require('../src/main/app/main-hang-watchdog');

function clock(start = 1_000_000) {
  let mono = 0;
  let wall = start;
  return {
    advance(ms) { mono += ms; wall += ms; },
    now: () => mono,
    wallNow: () => wall,
  };
}

function detectorWith(time, buffer, overrides = {}) {
  const lines = [];
  const detector = createStallDetector({
    read: () => readHeartbeat(buffer), now: time.now, wallNow: time.wallNow,
    write: line => lines.push(line), thresholdMs: 2000, checkMs: 500, ...overrides,
  });
  return { detector, lines };
}

test('GIVEN a recorder WHEN main enters and leaves an activity THEN the worker-side reader sees it set, then cleared into last', () => {
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: () => 5000 });
  recorder.enter('ipc clipboard-write-text');
  recorder.enter('clipboard.writeText');
  assert.equal(readHeartbeat(buffer).activity, 'ipc clipboard-write-text > clipboard.writeText');
  recorder.exit();
  assert.equal(readHeartbeat(buffer).activity, 'ipc clipboard-write-text');
  recorder.exit();
  const after = readHeartbeat(buffer);
  assert.equal(after.activity, '');
  assert.equal(after.last, 'ipc clipboard-write-text > clipboard.writeText');
  assert.equal(after.lastEndedWall, 5000);
});

test('GIVEN run WHEN the function throws THEN the activity is still cleared and the error propagates', () => {
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  assert.throws(() => recorder.run('clipboard.readText', () => { throw new Error('boom'); }), /boom/);
  assert.equal(readHeartbeat(buffer).activity, '');
  assert.equal(readHeartbeat(buffer).last, 'clipboard.readText');
});

test('GIVEN a very long activity name WHEN recorded THEN it is truncated to the slot without corrupting UTF-8', () => {
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  recorder.enter('é'.repeat(500));
  const { activity } = readHeartbeat(buffer);
  assert.ok(activity.length > 0 && activity.length < 500);
  assert.match(activity, /^é+$/);
});

test('GIVEN beats WHEN the counter advances THEN the beat wall time is published', () => {
  const buffer = createHeartbeatBuffer();
  let wall = 100;
  const recorder = createActivityRecorder(buffer, { wallNow: () => wall });
  recorder.beat();
  wall = 350;
  recorder.beat();
  const hb = readHeartbeat(buffer);
  assert.equal(hb.count, 2);
  assert.equal(hb.beatWall, 350);
});

test('GIVEN a counter that keeps moving WHEN checked THEN nothing is written', () => {
  const time = clock();
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  for (let i = 0; i < 20; i++) { recorder.beat(); detector.check(); time.advance(500); }
  assert.deepEqual(lines, []);
});

test('GIVEN a counter stale past 2 s WHEN checked THEN one start line names the activity, and recovery writes the duration', () => {
  const time = clock(Date.UTC(2026, 10, 28, 22, 53, 0));
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  recorder.beat();
  detector.check();
  recorder.enter('ipc clipboard-write-text');
  recorder.enter('clipboard.writeText');
  for (let i = 0; i < 4; i++) { time.advance(500); detector.check(); }
  assert.deepEqual(lines, [], 'exactly 2 s stale is not yet a stall');
  time.advance(500);
  detector.check();
  assert.equal(lines.length, 1);
  assert.equal(lines[0], '2026-11-28T22:53:02.500Z stall-start stalledMs=2500 since=2026-11-28T22:53:00.000Z'
    + ' activity="ipc clipboard-write-text > clipboard.writeText" last="" lastEndedMsAgo=null');
  time.advance(500);
  detector.check();
  assert.equal(lines.length, 1, 'an open stall is not reported again before its ongoing mark');
  time.advance(1500);
  recorder.exit();
  recorder.exit();
  recorder.beat();
  detector.check();
  assert.equal(lines.length, 2);
  assert.equal(lines[1], '2026-11-28T22:53:04.500Z stall-end durationMs=4500 since=2026-11-28T22:53:00.000Z'
    + ' activity="ipc clipboard-write-text > clipboard.writeText"');
  time.advance(500);
  recorder.beat();
  detector.check();
  assert.equal(lines.length, 2, 'a recovered stall is closed once');
});

test('GIVEN an idle main with a finished activity WHEN it stalls THEN the start line carries last and how long ago it ended', () => {
  const time = clock(Date.UTC(2026, 10, 28, 22, 53, 0));
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  recorder.run('ipc get-projects', () => {});
  recorder.beat();
  detector.check();
  for (let i = 0; i < 5; i++) { time.advance(500); detector.check(); }
  assert.equal(lines.length, 1);
  assert.match(lines[0], / activity="" last="ipc get-projects" lastEndedMsAgo=2500$/);
});

test('GIVEN a stall that never recovers WHEN time passes THEN ongoing lines are written at 10 s, 20 s, 40 s only', () => {
  const time = clock();
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  recorder.beat();
  detector.check();
  for (let i = 0; i < 100; i++) { time.advance(500); detector.check(); }
  assert.deepEqual(lines.map(line => line.split(' ').slice(1, 3).join(' ')), [
    'stall-start stalledMs=2500', 'stall-ongoing stalledMs=10000', 'stall-ongoing stalledMs=20000', 'stall-ongoing stalledMs=40000',
  ]);
});

test('GIVEN the watchdog itself did not run for longer than the threshold WHEN checked THEN it logs the pause and does not report a main stall', () => {
  const time = clock();
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  recorder.beat();
  detector.check();
  time.advance(30_000);
  detector.check();
  assert.equal(lines.length, 1);
  assert.match(lines[0], / watchdog-paused gapMs=30000$/);
  time.advance(500);
  recorder.beat();
  detector.check();
  assert.equal(lines.length, 1);
});

test('GIVEN a stale counter at the first check WHEN checked THEN no stall is reported before a baseline exists', () => {
  const time = clock();
  const buffer = createHeartbeatBuffer();
  const { detector, lines } = detectorWith(time, buffer);
  time.advance(10_000);
  detector.check();
  time.advance(500);
  detector.check();
  assert.deepEqual(lines, []);
});

test('GIVEN a hang log past its cap WHEN a line is appended THEN the file is rotated to .old and the new line starts a fresh file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hang-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'main-hang.log');
  fs.writeFileSync(file, 'x'.repeat(90));
  const writer = createHangLogWriter({ file, maxBytes: 100 });
  writer.append('first');
  assert.equal(fs.readFileSync(file, 'utf8'), `${'x'.repeat(90)}first\n`);
  writer.append('second');
  assert.equal(fs.readFileSync(file, 'utf8'), 'second\n');
  assert.equal(fs.readFileSync(path.join(dir, 'main-hang.old.log'), 'utf8'), `${'x'.repeat(90)}first\n`);
});

test('GIVEN an unwritable hang log WHEN a line is appended THEN append does not throw', () => {
  const writer = createHangLogWriter({ file: path.join(os.tmpdir(), 'no-such-dir-1351', 'sub', 'main-hang.log') });
  assert.doesNotThrow(() => writer.append('line'));
});

function fakeWorkerClass() {
  const created = [];
  class FakeWorker {
    constructor(file, options) {
      this.file = file; this.options = options; this.handlers = {}; this.terminated = 0; this.unrefs = 0;
      created.push(this);
    }
    on(event, fn) { this.handlers[event] = fn; return this; }
    unref() { this.unrefs += 1; }
    terminate() { this.terminated += 1; return Promise.resolve(0); }
    postMessage(message) { (this.posted ||= []).push(message); }
  }
  return { FakeWorker, created };
}

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setInterval: (fn, ms) => { const timer = { fn, ms, cleared: false, unref() { this.unrefed = true; } }; timers.push(timer); return timer; },
    clearInterval: timer => { timer.cleared = true; },
  };
}

function noticeSink() {
  const notices = [];
  return { notices, appendFile: (file, data) => { notices.push([file, data]); return Promise.resolve(); } };
}

test('GIVEN the watchdog started WHEN the app quits THEN stop clears the heartbeat and terminates the unref\'d worker', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const timers = fakeTimers();
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  const sink = noticeSink();
  const watchdog = startMainHangWatchdog({
    buffer, recorder, logFile: 'C:/logs/main-hang.log', Worker: FakeWorker, env: {}, appendFile: sink.appendFile, ...timers,
  });
  assert.equal(watchdog.running, true);
  assert.equal(created.length, 1);
  const worker = created[0];
  assert.equal(worker.file, WORKER_PATH);
  assert.equal(worker.options.workerData.buffer, buffer);
  assert.equal(worker.options.workerData.logFile, 'C:/logs/main-hang.log');
  assert.equal(worker.unrefs, 1, 'the worker never keeps the process alive');
  assert.equal(worker.handlers.message, undefined, 'main never listens for worker messages');
  assert.equal(timers.timers.length, 1);
  assert.equal(timers.timers[0].ms, 250);
  assert.equal(timers.timers[0].unrefed, true);
  timers.timers[0].fn();
  assert.equal(readHeartbeat(buffer).count, 1, 'the heartbeat bumps the shared counter');
  watchdog.stop();
  assert.equal(timers.timers[0].cleared, true);
  assert.equal(worker.terminated, 1);
  assert.equal(watchdog.running, false);
  watchdog.stop();
  assert.equal(worker.terminated, 1, 'stop is idempotent');
  worker.handlers.exit(1);
  assert.deepEqual(sink.notices, [], 'an exit caused by stop is not a failure');
});

test('GIVEN the worker fails WHEN it errors THEN the heartbeat stops and one asynchronous notice goes to the hang log', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const timers = fakeTimers();
  const sink = noticeSink();
  const watchdog = startMainHangWatchdog({
    buffer: createHeartbeatBuffer(), logFile: 'L', Worker: FakeWorker, env: {}, appendFile: sink.appendFile, ...timers,
  });
  assert.doesNotThrow(() => created[0].handlers.error(new Error('worker crashed')));
  assert.equal(timers.timers[0].cleared, true);
  assert.equal(watchdog.running, false);
  assert.equal(sink.notices.length, 1);
  assert.equal(sink.notices[0][0], 'L');
  assert.match(sink.notices[0][1], / watchdog-error error="worker crashed"\n$/);
});

test('GIVEN the worker exits on its own WHEN main sees it THEN the heartbeat stops and the exit code is noted', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const timers = fakeTimers();
  const sink = noticeSink();
  startMainHangWatchdog({ buffer: createHeartbeatBuffer(), logFile: 'L', Worker: FakeWorker, env: {}, appendFile: sink.appendFile, ...timers });
  created[0].handlers.exit(3);
  assert.equal(timers.timers[0].cleared, true);
  assert.equal(sink.notices.length, 1);
  assert.match(sink.notices[0][1], / watchdog-exited code=3\n$/);
});

test('GIVEN a failing asynchronous notice WHEN it rejects THEN nothing throws', async () => {
  const { FakeWorker, created } = fakeWorkerClass();
  startMainHangWatchdog({ buffer: createHeartbeatBuffer(), logFile: 'L', Worker: FakeWorker, env: {},
    appendFile: () => Promise.reject(new Error('disk gone')), ...fakeTimers() });
  created[0].handlers.error(new Error('x'));
  await new Promise(resolve => setImmediate(resolve));
});

test('GIVEN an opt-out, no SharedArrayBuffer support or a throwing Worker WHEN started THEN a stopped no-op watchdog is returned', () => {
  const timers = fakeTimers();
  const sink = noticeSink();
  const optOut = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), logFile: 'x', Worker: fakeWorkerClass().FakeWorker,
    env: { SWITCHBOARD_MAIN_HANG_WATCHDOG: '0' }, appendFile: sink.appendFile, ...timers });
  assert.equal(optOut.running, false);
  const noBuffer = startMainHangWatchdog({ buffer: null, logFile: 'x', Worker: fakeWorkerClass().FakeWorker, env: {}, appendFile: sink.appendFile, ...timers });
  assert.equal(noBuffer.running, false);
  assert.deepEqual(sink.notices, []);
  const throwing = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), logFile: 'x',
    Worker: class { constructor() { throw new Error('no workers here'); } }, env: {}, appendFile: sink.appendFile, ...timers });
  assert.equal(throwing.running, false);
  assert.equal(timers.timers.length, 0, 'no heartbeat is armed when the watchdog is off');
  assert.doesNotThrow(() => { optOut.stop(); noBuffer.stop(); throwing.stop(); });
  assert.equal(sink.notices.length, 1);
  assert.match(sink.notices[0][1], / watchdog-unavailable error="no workers here"\n$/);
});

test('GIVEN a writer between its two sequence bumps WHEN the reader runs THEN it reports (changing), never a torn activity', () => {
  const buffer = createHeartbeatBuffer();
  const midWrite = [];
  const recorder = createActivityRecorder(buffer, { wallNow: () => { midWrite.push(readHeartbeat(buffer)); return 1; } });
  recorder.run('ipc first', () => {});
  assert.equal(midWrite.length, 1, 'wallNow runs inside the sequence-locked write');
  assert.equal(midWrite[0].activity, '(changing)');
  assert.equal(midWrite[0].last, '(changing)');
  const after = readHeartbeat(buffer);
  assert.equal(after.activity, '');
  assert.equal(after.last, 'ipc first');
});

test('GIVEN a stall open WHEN the watchdog itself is paused and main beats again THEN the stall ends at the pause and the sleep is not counted', () => {
  const time = clock(Date.UTC(2026, 10, 28, 22, 53, 0));
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  recorder.beat();
  detector.check();
  for (let i = 0; i < 6; i++) { time.advance(500); detector.check(); }
  assert.equal(lines.length, 1);
  time.advance(60_000);
  recorder.beat();
  detector.check();
  assert.deepEqual(lines.slice(1), [
    '2026-11-28T22:53:03.000Z stall-end durationMs=3000 since=2026-11-28T22:53:00.000Z activity="" endedBy=watchdog-paused',
    '2026-11-28T22:54:03.000Z watchdog-paused gapMs=60000',
  ]);
  for (let i = 0; i < 10; i++) { time.advance(500); recorder.beat(); detector.check(); }
  assert.equal(lines.length, 3);
});

test('GIVEN a stall open WHEN the watchdog is paused and main is still stalled after THEN a new stall starts after the threshold, counted from the pause', () => {
  const time = clock();
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer, { wallNow: time.wallNow });
  const { detector, lines } = detectorWith(time, buffer);
  recorder.beat();
  detector.check();
  for (let i = 0; i < 6; i++) { time.advance(500); detector.check(); }
  time.advance(60_000);
  detector.check();
  assert.deepEqual(lines.slice(1).map(line => line.split(' ')[1]), ['stall-end', 'watchdog-paused']);
  for (let i = 0; i < 4; i++) { time.advance(500); detector.check(); }
  assert.equal(lines.length, 3, 'not stale for 2 s since the pause yet');
  time.advance(500);
  detector.check();
  assert.equal(lines.length, 4);
  assert.match(lines[3], / stall-start stalledMs=2500 /);
});

function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() > deadline) return reject(new Error(`timed out waiting for ${label}`));
      setTimeout(poll, 20);
    };
    poll();
  });
}

test('GIVEN the real worker entry WHEN main stops beating then resumes THEN the log file receives a start and an end line', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hang-worker-'));
  const logFile = path.join(dir, 'main-hang.log');
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  const worker = new Worker(WORKER_PATH, { workerData: { buffer, logFile, thresholdMs: 150, checkMs: 25 } });
  t.after(async () => { await worker.terminate(); fs.rmSync(dir, { recursive: true, force: true }); });
  recorder.beat();
  recorder.enter('clipboard.readText');
  const read = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '');
  await waitFor(() => read().includes('stall-start'), 5000, 'stall-start');
  assert.match(read(), /stall-start stalledMs=\d+ since=\S+ activity="clipboard\.readText"/);
  recorder.exit();
  recorder.beat();
  await waitFor(() => read().includes('stall-end'), 5000, 'stall-end');
  assert.match(read(), /stall-end durationMs=\d+ since=\S+ activity="clipboard\.readText"\n$/);
});

const LIFECYCLE = path.join(__dirname, 'fixtures', 'main-hang-watchdog-lifecycle.cjs');

for (const mode of ['idle', 'stop']) {
  test(`GIVEN the production starter with a real worker WHEN the process has nothing else to do (${mode}) THEN it exits by itself, promptly`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hang-lifecycle-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const started = Date.now();
    const result = spawnSync(process.execPath, [LIFECYCLE, mode, path.join(dir, 'main-hang.log')], { timeout: 10_000, encoding: 'utf8' });
    const elapsed = Date.now() - started;
    assert.equal(result.error, undefined, `the child was killed after ${elapsed} ms: the watchdog held the event loop`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /running=true/);
    assert.ok(elapsed < 8000, `exit took ${elapsed} ms`);
  });
}

test('GIVEN the opt-out WHEN started THEN the log path is never resolved', () => {
  let resolved = 0;
  const watchdog = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), resolveLogFile: () => { resolved += 1; return 'x'; },
    Worker: fakeWorkerClass().FakeWorker, env: { SWITCHBOARD_MAIN_HANG_WATCHDOG: '0' }, appendFile: noticeSink().appendFile, ...fakeTimers() });
  assert.equal(watchdog.running, false);
  assert.equal(resolved, 0);
});

test('GIVEN a log path resolver that throws WHEN started THEN the watchdog is off, no worker starts and nothing throws', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const timers = fakeTimers();
  let watchdog;
  assert.doesNotThrow(() => {
    watchdog = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), resolveLogFile: () => { throw new Error('EACCES logs'); },
      Worker: FakeWorker, env: {}, appendFile: noticeSink().appendFile, ...timers });
  });
  assert.equal(watchdog.running, false);
  assert.equal(created.length, 0);
  assert.equal(timers.timers.length, 0);
  assert.doesNotThrow(() => watchdog.setLogFile('later'));
});

test('GIVEN no log path yet WHEN started THEN the worker starts without one and receives it once known', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const sink = noticeSink();
  const watchdog = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), resolveLogFile: () => null,
    Worker: FakeWorker, env: {}, appendFile: sink.appendFile, ...fakeTimers() });
  assert.equal(watchdog.running, true);
  assert.equal(created[0].options.workerData.logFile, null);
  watchdog.setLogFile('D:/logs/main-hang.log');
  watchdog.setLogFile('D:/logs/main-hang.log');
  assert.deepEqual(created[0].posted, [{ logFile: 'D:/logs/main-hang.log' }], 'an unchanged path is not posted again');
  created[0].handlers.error(new Error('late'));
  assert.equal(sink.notices[0][0], 'D:/logs/main-hang.log', 'notices go to the path known by then');
  watchdog.stop();
  watchdog.setLogFile('E:/other.log');
  assert.equal(created[0].posted.length, 1, 'nothing is posted after stop');
});

test('GIVEN no path and a failure WHEN noticed THEN nothing is written anywhere', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const sink = noticeSink();
  startMainHangWatchdog({ buffer: createHeartbeatBuffer(), resolveLogFile: () => null, Worker: FakeWorker, env: {},
    appendFile: sink.appendFile, ...fakeTimers() });
  created[0].handlers.error(new Error('early'));
  assert.deepEqual(sink.notices, []);
});

test('GIVEN a writer without a file WHEN lines arrive THEN the last 32 are kept and flushed in order once the file is set', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hang-pending-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const writer = createHangLogWriter({ file: null });
  for (let i = 0; i < 40; i++) writer.append(`line ${i}`);
  const file = path.join(dir, 'main-hang.log');
  writer.setFile(file);
  writer.append('after');
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 33);
  assert.equal(lines[0], 'line 8');
  assert.equal(lines[31], 'line 39');
  assert.equal(lines[32], 'after');
});

test('GIVEN a file transport WHEN electron-log resolves its path THEN the tracker reports it, keeps the result and this, and notifies only changes', () => {
  const transport = { fileName: 'main.log', resolvePathFn(vars) { return path.join(vars.dir, this.fileName); } };
  const seen = [];
  const tracker = trackLogFile(transport, file => seen.push(file));
  assert.equal(tracker.current(), null);
  assert.equal(transport.resolvePathFn({ dir: 'A' }), path.join('A', 'main.log'));
  transport.resolvePathFn({ dir: 'A' });
  assert.equal(transport.resolvePathFn({ dir: 'B' }), path.join('B', 'main.log'));
  assert.equal(tracker.current(), path.join('B', 'main.log'));
  assert.deepEqual(seen, [path.join('A', 'main.log'), path.join('B', 'main.log')]);
});

test('GIVEN a transport without resolvePathFn or a throwing listener WHEN tracked THEN nothing throws and the path is still returned', () => {
  assert.equal(trackLogFile({}, () => {}).current(), null);
  const transport = { resolvePathFn: () => 'p/main.log' };
  trackLogFile(transport, () => { throw new Error('listener'); });
  assert.equal(transport.resolvePathFn({}), 'p/main.log');
});

test('GIVEN the installed electron-log WHEN the app name changes after the first write THEN the tracked path is the file electron-log actually writes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hang-elog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, APPDATA: dir, XDG_CONFIG_HOME: dir, HOME: dir, USERPROFILE: dir };
  const result = spawnSync(process.execPath, [path.join(__dirname, 'fixtures', 'main-hang-electron-log-path.cjs')], { env, timeout: 30_000, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const { tracked, logged } = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.ok(tracked.startsWith(dir), tracked);
  assert.ok(fs.existsSync(tracked), `electron-log wrote ${tracked}`);
  assert.equal(path.basename(tracked), 'main.log');
  assert.match(fs.readFileSync(tracked, 'utf8'), /second line/, 'the line written after the rename went to the tracked file');
  assert.ok(!tracked.includes('Switchboard (dev)'), 'electron-log memoised its first directory');
  assert.equal(logged, tracked);
});

test('GIVEN the real worker started without a path WHEN main stalls and the path arrives later THEN the buffered stall-start reaches the file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hang-late-'));
  const logFile = path.join(dir, 'main-hang.log');
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  const worker = new Worker(WORKER_PATH, { workerData: { buffer, logFile: null, thresholdMs: 150, checkMs: 25 } });
  t.after(async () => { await worker.terminate(); fs.rmSync(dir, { recursive: true, force: true }); });
  recorder.beat();
  recorder.enter('ipc slow');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(fs.existsSync(logFile), false);
  worker.postMessage({ logFile });
  const read = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '');
  await waitFor(() => read().includes('stall-start'), 5000, 'stall-start after the path');
  assert.match(read(), /stall-start stalledMs=\d+ since=\S+ activity="ipc slow"/);
});
