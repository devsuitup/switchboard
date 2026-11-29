'use strict';

const { Worker } = require('node:worker_threads');
const { createHeartbeatBuffer, createActivityRecorder, startMainHangWatchdog } = require('../../src/main/app/main-hang-watchdog');

const [mode, logFile] = process.argv.slice(2);
const buffer = createHeartbeatBuffer();
const watchdog = startMainHangWatchdog({ buffer, recorder: createActivityRecorder(buffer), logFile, Worker, env: {} });
process.stdout.write(`running=${watchdog.running}\n`);
if (mode === 'stop') watchdog.stop();
