'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const script = path.join(__dirname, '..', 'scripts', 'check-release-assets.js');
const { version } = require('../package.json');
const windows = ['Switchboard-Setup-' + version + '.exe', 'Switchboard-Setup-' + version + '.exe.blockmap', 'latest.yml'];
const linux = [
  'Switchboard-' + version + '.AppImage', 'switchboard_' + version + '_amd64.deb',
  'switchboard-doctly-' + version + '-x64.pacman', 'latest-linux.yml',
  'Switchboard-' + version + '-arm64.AppImage', 'switchboard_' + version + '_arm64.deb',
  'switchboard-doctly-' + version + '-aarch64.pacman', 'latest-linux-arm64.yml',
];
const mac = ['arm64', 'x64'].flatMap(arch => ['dmg', 'zip'].flatMap(ext => [
  'Switchboard-' + version + '-' + arch + '.' + ext,
  'Switchboard-' + version + '-' + arch + '.' + ext + '.blockmap',
])).concat('latest-mac.yml');

function checker() {
  assert.ok(fs.existsSync(script), 'release asset validator must exist');
  return require('../scripts/check-release-assets.js').checkReleaseAssets;
}

function fixture(t, names) {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'release-assets-'));
  t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
  for (const name of names) fs.writeFileSync(path.join(dist, name), 'asset');
  return dist;
}

test('complete Windows and Linux assets permit a release without macOS', t => {
  const check = checker();
  assert.deepEqual(check(fixture(t, [...windows, ...linux])), { macos: false });
});

test('each Windows and Linux asset and manifest is mandatory, even with complete macOS', t => {
  const check = checker();
  for (const missing of [...windows, ...linux]) {
    const dist = fixture(t, [...windows, ...linux, ...mac].filter(name => name !== missing));
    assert.throws(() => check(dist), error => error.message.includes(missing), 'missing ' + missing + ' must block publication');
  }
});

test('complete macOS requires both architectures and all blockmaps and its manifest', t => {
  const check = checker();
  assert.deepEqual(check(fixture(t, [...windows, ...linux, ...mac])), { macos: true });
  for (const missing of mac) {
    const dist = fixture(t, [...windows, ...linux, ...mac].filter(name => name !== missing));
    assert.throws(() => check(dist), error => error.message.includes(missing), 'partial macOS: ' + missing);
  }
  assert.throws(() => check(fixture(t, [...windows, ...linux, 'latest-mac.yml'])), /macOS/);
});

test('empty files, directories and stale mac files cannot satisfy the gate', t => {
  const check = checker();
  for (const name of [...windows, ...linux, ...mac]) {
    const dist = fixture(t, [...windows, ...linux, ...mac]);
    fs.writeFileSync(path.join(dist, name), '');
    assert.throws(() => check(dist), error => error.message.includes(name), 'empty ' + name);
    fs.unlinkSync(path.join(dist, name));
    fs.mkdirSync(path.join(dist, name));
    assert.throws(() => check(dist), error => error.message.includes(name), 'directory ' + name);
  }
  assert.throws(() => check(fixture(t, [...windows, ...linux, 'old-release.dmg'])), /macOS/);
  assert.throws(() => check(fixture(t, [])), /Missing/);
});

function cli(dist, output) {
  checker();
  const module = { exports: {} };
  const require = createRequire(script);
  require.main = module;
  const process = { env: { DIST_DIR: dist, GITHUB_OUTPUT: output }, exitCode: 0 };
  const messages = [];
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), {
    require, module, process, console: { log: value => messages.push(value), error: value => messages.push(value) },
  }, { filename: script });
  return { code: process.exitCode, messages };
}

test('CLI reports omitted macOS with a warning and an explicit false output', t => {
  const dist = fixture(t, [...windows, ...linux]);
  const output = path.join(dist, 'output');
  const result = cli(dist, output);
  assert.equal(result.code, 0);
  assert.ok(result.messages.some(line => line.startsWith('::warning::') && line.includes('macOS')));
  assert.equal(fs.readFileSync(output, 'utf8'), 'macos=false\n');
});

test('CLI reports full macOS without warning and blocks missing Windows without success output', t => {
  const dist = fixture(t, [...windows, ...linux, ...mac]);
  const output = path.join(dist, 'output');
  const result = cli(dist, output);
  assert.equal(result.code, 0);
  assert.deepEqual(result.messages, []);
  assert.equal(fs.readFileSync(output, 'utf8'), 'macos=true\n');
  fs.unlinkSync(output);
  fs.unlinkSync(path.join(dist, windows[0]));
  const failed = cli(dist, output);
  assert.equal(failed.code, 1);
  assert.ok(failed.messages.some(line => line.startsWith('::error::')));
  assert.equal(fs.existsSync(output), false);
});
