'use strict';

const { workerData, parentPort } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');
const { readHeartbeat, createStallDetector, createHangLogWriter } = require('../src/main/app/main-hang-watchdog');

const { buffer, logFile, thresholdMs = 2000, checkMs = 500 } = workerData;
const writer = createHangLogWriter({ file: logFile });
const detector = createStallDetector({
  read: () => readHeartbeat(buffer),
  now: () => performance.now(),
  wallNow: Date.now,
  thresholdMs,
  checkMs,
  write: line => writer.append(line),
});

parentPort.on('message', message => {
  if (message && typeof message.logFile === 'string') writer.setFile(message.logFile);
});

setInterval(() => detector.check(), checkMs);
