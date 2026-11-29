'use strict';

// see .ai/contexts/terminal-refresh.md ("Main-process stall watchdog")

const fs = require('node:fs');
const path = require('node:path');

const WORKER_PATH = path.join(__dirname, 'workers', 'main-hang-watchdog-worker.js');
const DEFAULT_BEAT_MS = 250;
const DEFAULT_CHECK_MS = 500;
const DEFAULT_THRESHOLD_MS = 2000;
const FIRST_ONGOING_MS = 10_000;
const DEFAULT_LOG_MAX_BYTES = 1024 * 1024;
const NAME_BYTES = 200;

const COUNT = 0;
const SEQ = 1;
const CURRENT_LEN = 2;
const LAST_LEN = 3;
const BEAT_WALL = 0;
const LAST_ENDED_WALL = 1;
const FLOATS_OFFSET = 16;
const CURRENT_OFFSET = 32;
const LAST_OFFSET = CURRENT_OFFSET + NAME_BYTES;
const BUFFER_BYTES = LAST_OFFSET + NAME_BYTES;

function createHeartbeatBuffer() {
  return typeof SharedArrayBuffer === 'function' ? new SharedArrayBuffer(BUFFER_BYTES) : null;
}

function views(buffer) {
  return {
    ints: new Int32Array(buffer, 0, 4),
    floats: new Float64Array(buffer, FLOATS_OFFSET, 2),
    current: Buffer.from(buffer, CURRENT_OFFSET, NAME_BYTES),
    last: Buffer.from(buffer, LAST_OFFSET, NAME_BYTES),
  };
}

function createActivityRecorder(buffer, { wallNow = Date.now } = {}) {
  if (!buffer) {
    return { beat() {}, enter() {}, exit() {}, run: (_name, fn) => fn() };
  }
  const v = views(buffer);
  const stack = [];
  let latestPath = '';
  function publish(finished) {
    Atomics.add(v.ints, SEQ, 1);
    Atomics.store(v.ints, CURRENT_LEN, v.current.write(stack.join(' > '), 0, NAME_BYTES, 'utf8'));
    if (finished !== null) {
      Atomics.store(v.ints, LAST_LEN, v.last.write(finished, 0, NAME_BYTES, 'utf8'));
      v.floats[LAST_ENDED_WALL] = wallNow();
    }
    Atomics.add(v.ints, SEQ, 1);
  }
  function enter(name) {
    stack.push(String(name));
    latestPath = stack.join(' > ');
    publish(null);
  }
  function exit() {
    if (stack.length === 0) return;
    stack.pop();
    publish(stack.length === 0 ? latestPath : null);
  }
  return {
    beat() {
      v.floats[BEAT_WALL] = wallNow();
      Atomics.add(v.ints, COUNT, 1);
    },
    enter,
    exit,
    run(name, fn) {
      enter(name);
      try { return fn(); } finally { exit(); }
    },
  };
}

function readHeartbeat(buffer) {
  const v = views(buffer);
  const count = Atomics.load(v.ints, COUNT);
  const beatWall = v.floats[BEAT_WALL];
  for (let attempt = 0; attempt < 4; attempt++) {
    const seq = Atomics.load(v.ints, SEQ);
    if (seq % 2 !== 0) continue;
    const activity = v.current.toString('utf8', 0, Atomics.load(v.ints, CURRENT_LEN));
    const last = v.last.toString('utf8', 0, Atomics.load(v.ints, LAST_LEN));
    const lastEndedWall = v.floats[LAST_ENDED_WALL];
    if (Atomics.load(v.ints, SEQ) === seq) return { count, beatWall, activity, last, lastEndedWall };
  }
  return { count, beatWall, activity: '(changing)', last: '(changing)', lastEndedWall: 0 };
}

function createStallDetector({ read, now, wallNow = Date.now, write,
  thresholdMs = DEFAULT_THRESHOLD_MS, checkMs = DEFAULT_CHECK_MS }) {
  let lastCount = null;
  let lastChangeAt = 0;
  let lastCheckAt = null;
  let lastCheckWall = 0;
  let sinceFloor = 0;
  let stall = null;
  const iso = ms => new Date(ms).toISOString();
  return {
    check() {
      const t = now();
      const hb = read();
      const wall = wallNow();
      const gap = lastCheckAt === null ? 0 : t - lastCheckAt;
      const previousCheckWall = lastCheckWall;
      lastCheckAt = t;
      lastCheckWall = wall;
      if (lastCount === null) {
        lastCount = hb.count;
        lastChangeAt = t;
        return;
      }
      if (gap > checkMs + thresholdMs) {
        if (stall) {
          write(`${iso(previousCheckWall)} stall-end durationMs=${Math.round(previousCheckWall - stall.since)}`
            + ` since=${iso(stall.since)} activity=${JSON.stringify(stall.activity)} endedBy=watchdog-paused`);
          stall = null;
        }
        write(`${iso(wall)} watchdog-paused gapMs=${Math.round(gap)}`);
        lastCount = hb.count;
        lastChangeAt = t;
        sinceFloor = wall;
        return;
      }
      if (hb.count !== lastCount) {
        lastCount = hb.count;
        lastChangeAt = t;
        sinceFloor = 0;
        if (stall) {
          write(`${iso(wall)} stall-end durationMs=${Math.round(wall - stall.since)} since=${iso(stall.since)}`
            + ` activity=${JSON.stringify(stall.activity)}`);
          stall = null;
        }
        return;
      }
      if (!stall) {
        if (t - lastChangeAt <= thresholdMs) return;
        const since = Math.max(hb.beatWall > 0 ? hb.beatWall : wall - (t - lastChangeAt), sinceFloor);
        stall = { since, activity: hb.activity, nextMark: FIRST_ONGOING_MS };
        const lastEnded = hb.lastEndedWall > 0 ? Math.round(wall - hb.lastEndedWall) : null;
        write(`${iso(wall)} stall-start stalledMs=${Math.round(wall - since)} since=${iso(since)}`
          + ` activity=${JSON.stringify(hb.activity)} last=${JSON.stringify(hb.last)} lastEndedMsAgo=${lastEnded}`);
        return;
      }
      const stalledMs = wall - stall.since;
      if (stalledMs >= stall.nextMark) {
        stall.nextMark *= 2;
        write(`${iso(wall)} stall-ongoing stalledMs=${Math.round(stalledMs)} since=${iso(stall.since)}`
          + ` activity=${JSON.stringify(stall.activity)}`);
      }
    },
  };
}

function createHangLogWriter({ file, maxBytes = DEFAULT_LOG_MAX_BYTES, fsImpl = fs }) {
  const oldFile = /\.log$/.test(file) ? file.replace(/\.log$/, '.old.log') : `${file}.old`;
  let size = 0;
  try { size = fsImpl.statSync(file).size; } catch {}
  return {
    append(line) {
      const data = `${line}\n`;
      const bytes = Buffer.byteLength(data);
      try {
        if (size > 0 && size + bytes > maxBytes) {
          fsImpl.renameSync(file, oldFile);
          size = 0;
        }
        fsImpl.appendFileSync(file, data);
        size += bytes;
      } catch {}
    },
  };
}

const STOPPED = Object.freeze({ running: false, stop() {} });

function startMainHangWatchdog({ buffer, recorder, logFile, Worker, workerPath = WORKER_PATH,
  appendFile = (file, data) => fs.promises.appendFile(file, data), env = process.env, setInterval: schedule = setInterval, clearInterval: cancel = clearInterval,
  beatMs = DEFAULT_BEAT_MS, thresholdMs, checkMs }) {
  if (env.SWITCHBOARD_MAIN_HANG_WATCHDOG === '0' || !buffer) return STOPPED;
  const notice = text => {
    try { Promise.resolve(appendFile(logFile, `${new Date().toISOString()} ${text}
`)).catch(() => {}); } catch {}
  };
  const reason = error => JSON.stringify(error?.message || String(error));
  let worker;
  try {
    worker = new Worker(workerPath, { workerData: { buffer, logFile, thresholdMs, checkMs } });
  } catch (error) {
    notice(`watchdog-unavailable error=${reason(error)}`);
    return STOPPED;
  }
  const beats = recorder || createActivityRecorder(buffer);
  let heartbeat = null;
  let terminated = false;
  const handle = { running: true, stop };
  function halt() {
    handle.running = false;
    if (heartbeat) { cancel(heartbeat); heartbeat = null; }
  }
  function stop() {
    halt();
    if (terminated) return;
    terminated = true;
    try { Promise.resolve(worker.terminate()).catch(() => {}); } catch {}
  }
  worker.on('error', error => {
    notice(`watchdog-error error=${reason(error)}`);
    halt();
  });
  worker.on('exit', code => {
    if (!terminated) notice(`watchdog-exited code=${code}`);
    halt();
  });
  worker.unref();
  heartbeat = schedule(() => beats.beat(), beatMs);
  heartbeat.unref?.();
  return handle;
}

module.exports = {
  WORKER_PATH,
  createHeartbeatBuffer,
  createActivityRecorder,
  readHeartbeat,
  createStallDetector,
  createHangLogWriter,
  startMainHangWatchdog,
};
