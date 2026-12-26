'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { getDatabase } = require('./conversation-store.cjs');
const filename = path.join(__dirname, '../../workers/projects-query.js');
const nativeRequire = createRequire(filename);
const Database = getDatabase();
vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
  process, performance, Buffer, console, structuredClone,
  require: id => id === 'better-sqlite3' ? Database : nativeRequire(id),
}, { filename });
