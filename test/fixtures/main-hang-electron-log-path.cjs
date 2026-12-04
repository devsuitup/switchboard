'use strict';

const log = require('electron-log/node');
const { trackLogFile } = require('../../src/main/app/main-hang-watchdog');

log.transports.console.level = false;
log.transports.file.setAppName('switchboard');
const tracker = trackLogFile(log.transports.file, () => {});
log.info('first line');
log.transports.file.setAppName('Switchboard (dev)');
log.info('second line');
process.stdout.write(`${JSON.stringify({ tracked: tracker.current(), logged: log.transports.file.getFile().path })}\n`);
