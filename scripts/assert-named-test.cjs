#!/usr/bin/env node
'use strict';

const { spawn } = require('node:child_process');

const [, , name, file] = process.argv;
if (!name || !file) {
  console.error('Usage: assert-named-test.cjs <exact test name> <file>');
  process.exitCode = 2;
} else {
  const timeoutMs = Number(process.env.ASSERT_NAMED_TEST_TIMEOUT_MS) || 60000;
  const pattern = '^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ['--test-reporter=tap', '--test-name-pattern=' + pattern, file], {
    stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', env,
  });
  let timedOut = false, overflow = false, size = 0;
  const chunks = [];
  const kill = () => {
    try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
    catch { child.kill('SIGKILL'); }
  };
  process.once('SIGTERM', () => {
    kill();
    process.exit(143);
  });
  const collect = chunk => {
    if (overflow) return;
    size += chunk.length;
    if (size > 1024 * 1024) {
      overflow = true; kill();
      child.stdout.destroy(); child.stderr.destroy();
    } else chunks.push(chunk);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const timer = setTimeout(() => { timedOut = true; kill(); child.stdout.destroy(); child.stderr.destroy(); }, timeoutMs);
  let spawnError = '';
  child.on('error', error => { spawnError = error.message; });
  child.on('close', code => {
    clearTimeout(timer);
    const output = spawnError || (overflow ? '' : Buffer.concat(chunks).toString('utf8'));
    const records = output.split(/\r?\n/).filter(line => /^ok \d+ - /.test(line));
    const matched = records.filter(line => line.replace(/^ok \d+ - /, '').replace(/ # SKIP\b.*$/, '') === name);
    const skipped = matched.some(line => / # SKIP\b/.test(line));
    const executed = matched.filter(line => !/ # SKIP\b/.test(line)).length;
    if (!timedOut && !overflow && code === 0 && executed > 0 && !skipped) {
      console.log(`PASS ${name} (${executed} executed, 0 failed)`);
    } else {
      console.error(`FAIL ${name}${timedOut ? ' timed out' : overflow ? ' output exceeded limit' : ' absent or failed'}`);
      if (!timedOut && !overflow) console.error(output.slice(-4000));
      process.exitCode = 1;
    }
  });
}
