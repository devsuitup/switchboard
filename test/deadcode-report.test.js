'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const knipCommand = /\bnpx --no-install knip\b/;

test('knip is pinned to one exact version, the same in package.json and the lockfile', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  const version = pkg.devDependencies.knip;
  assert.match(version, /^\d+\.\d+\.\d+$/, 'an exact version, no range');
  assert.equal(pkg.dependencies.knip, undefined, 'a development tool only');
  assert.equal(lock.packages[''].devDependencies.knip, version);
  assert.equal(lock.packages['node_modules/knip'].version, version);
  assert.equal(lock.packages['node_modules/knip'].dev, true);
});

test('knip analyses the main process and leaves the renderer out', () => {
  const config = JSON.parse(read('knip.json'));
  assert.ok(config.ignore.includes('public/**'), 'public/ shares globals through <script> tags');
  for (const pattern of [...config.entry, ...config.project]) assert.doesNotMatch(pattern, /^public\//, pattern);
  for (const entry of ['preload.js!', 'workers/*.js!']) assert.ok(config.entry.includes(entry), entry);
  for (const project of ['*.js!', 'src/**/*.js!', 'harnesses/**/*.js!', 'workers/**/*.js!', 'scripts/**/*.{js,cjs}']) {
    assert.ok(config.project.includes(project), project);
  }
});

test('task deadcode runs the locked knip and no gate task depends on it', () => {
  const { tasks } = yaml.load(read('Taskfile.yaml'));
  assert.ok(tasks.deadcode, 'task deadcode exists');
  assert.ok(tasks.deadcode.cmds.some(cmd => knipCommand.test(cmd)), 'it runs the locked knip, never a downloaded one');
  for (const [name, task] of Object.entries(tasks)) {
    if (name === 'deadcode') continue;
    assert.ok(!(task.deps || []).includes('deadcode'), `${name} must not depend on deadcode`);
    assert.ok(!(task.cmds || []).some(cmd => (cmd?.task || '') === 'deadcode'), `${name} must not call deadcode`);
  }
});

test('the deadcode CI job runs on Node 22 Linux and fails on any finding', () => {
  const { jobs } = yaml.load(read('.github/workflows/test.yml'));
  const job = jobs.deadcode;
  assert.ok(job, 'test.yml has a deadcode job');
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job.if, undefined, 'it reports on pull requests and pushes alike');
  assert.equal(job.strategy, undefined, 'one cell only');
  const setup = job.steps.find(step => step.uses?.startsWith('actions/setup-node@'));
  assert.equal(setup.with['node-version'], 22);
  const install = job.steps.find(step => /\bnpm ci\b/.test(step.run || ''));
  assert.match(install.run, /--ignore-scripts/, 'knip needs no native rebuild');
  const report = job.steps.filter(step => knipCommand.test(step.run || ''));
  assert.equal(report.length, 1, 'one step runs knip');
  assert.equal(job['continue-on-error'], undefined, 'a finding fails the workflow');
  for (const step of job.steps) assert.equal(step['continue-on-error'], undefined, step.name || step.uses);
  assert.equal(report[0].shell, 'bash', 'bash runs with pipefail, so tee does not hide knip\'s exit');
  for (const [id, other] of Object.entries(jobs)) {
    assert.ok(![].concat(other.needs || []).includes('deadcode'), `${id} must not wait on deadcode`);
  }
});

test('knip silences its false positives export by export, never by a file or global switch', () => {
  const config = JSON.parse(read('knip.json'));
  assert.equal(config.ignoreExportsUsedInFile, undefined, 'no global export switch');
  assert.equal(config.includeEntryExports, undefined);
  assert.equal(config.rules, undefined, 'no issue type turned off for the whole project');
  assert.equal(config.exclude, undefined, 'no issue type excluded for the whole project');
  assert.equal(config.include, undefined, 'no issue type selection for the whole project');
  assert.equal(config.ignoreFiles, undefined);
  assert.equal(config.ignoreIssues, undefined, 'a file-wide ignore would hide a new unused export in that file');
  for (const pattern of config.ignore) assert.ok(pattern === 'public/**', `only the renderer is ignored whole: ${pattern}`);
  assert.equal(config.preprocessor, './scripts/knip-preprocessor.js', 'the per-export allow-list');
  assert.equal(config.preprocessorOptions, undefined);
});

test('neither the task nor the CI step replaces the configured preprocessor', () => {
  const { tasks } = yaml.load(read('Taskfile.yaml'));
  const { jobs } = yaml.load(read('.github/workflows/test.yml'));
  const commands = [...tasks.deadcode.cmds, ...jobs.deadcode.steps.map(step => step.run || '')];
  for (const cmd of commands.filter(c => knipCommand.test(c))) {
    assert.doesNotMatch(cmd, /--preprocessor|--no-exit-code|--max-issues|--include|--exclude/, cmd);
  }
});
