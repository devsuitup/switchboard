'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const {
  createHeartbeatBuffer, createActivityRecorder, readHeartbeat, createStallDetector,
  createHangLogWriter, startMainHangWatchdog, WORKER_PATH,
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

test('GIVEN the watchdog started WHEN the app quits THEN stop clears the heartbeat and terminates the unref\'d worker', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const timers = fakeTimers();
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  const watchdog = startMainHangWatchdog({
    buffer, recorder, logFile: 'C:/logs/main-hang.log', Worker: FakeWorker, log: { warn() {} }, env: {}, ...timers,
  });
  assert.equal(watchdog.running, true);
  assert.equal(created.length, 1);
  const worker = created[0];
  assert.equal(worker.file, WORKER_PATH);
  assert.equal(worker.options.workerData.buffer, buffer);
  assert.equal(worker.options.workerData.logFile, 'C:/logs/main-hang.log');
  assert.equal(worker.unrefs, 1, 'the worker never keeps the process alive');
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
});

test('GIVEN the worker reports a line WHEN main receives it THEN it is copied to the main log with a [hang] prefix', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const warnings = [];
  const watchdog = startMainHangWatchdog({
    buffer: createHeartbeatBuffer(), logFile: 'x', Worker: FakeWorker, log: { warn: line => warnings.push(line) }, env: {}, ...fakeTimers(),
  });
  created[0].handlers.message({ line: 'stall-end durationMs=4500' });
  created[0].handlers.message('not an object');
  assert.deepEqual(warnings, ['[hang] stall-end durationMs=4500']);
  watchdog.stop();
});

test('GIVEN the worker fails WHEN it errors or exits THEN the heartbeat stops and main does not throw', () => {
  const { FakeWorker, created } = fakeWorkerClass();
  const timers = fakeTimers();
  const warnings = [];
  const watchdog = startMainHangWatchdog({
    buffer: createHeartbeatBuffer(), logFile: 'x', Worker: FakeWorker, log: { warn: line => warnings.push(String(line)) }, env: {}, ...timers,
  });
  assert.doesNotThrow(() => created[0].handlers.error(new Error('worker crashed')));
  assert.equal(timers.timers[0].cleared, true);
  assert.equal(watchdog.running, false);
  assert.ok(warnings.some(line => line.includes('worker crashed')));
});

test('GIVEN an opt-out, no SharedArrayBuffer support or a throwing Worker WHEN started THEN a stopped no-op watchdog is returned', () => {
  const timers = fakeTimers();
  const optOut = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), logFile: 'x', Worker: fakeWorkerClass().FakeWorker,
    log: { warn() {} }, env: { SWITCHBOARD_MAIN_HANG_WATCHDOG: '0' }, ...timers });
  assert.equal(optOut.running, false);
  const noBuffer = startMainHangWatchdog({ buffer: null, logFile: 'x', Worker: fakeWorkerClass().FakeWorker, log: { warn() {} }, env: {}, ...timers });
  assert.equal(noBuffer.running, false);
  const warnings = [];
  const throwing = startMainHangWatchdog({ buffer: createHeartbeatBuffer(), logFile: 'x',
    Worker: class { constructor() { throw new Error('no workers here'); } }, log: { warn: line => warnings.push(String(line)) }, env: {}, ...timers });
  assert.equal(throwing.running, false);
  assert.equal(timers.timers.length, 0, 'no heartbeat is armed when the watchdog is off');
  assert.doesNotThrow(() => { optOut.stop(); noBuffer.stop(); throwing.stop(); });
  assert.ok(warnings.some(line => line.includes('no workers here')));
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
  const messages = [];
  const worker = new Worker(WORKER_PATH, { workerData: { buffer, logFile, thresholdMs: 150, checkMs: 25 } });
  worker.on('message', message => messages.push(message));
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
  await waitFor(() => messages.length >= 2, 5000, 'messages to main');
  assert.ok(messages.every(message => typeof message.line === 'string'));
});
