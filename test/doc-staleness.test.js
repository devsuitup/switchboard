'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'doc-staleness.js');
let repo;
let base;
let head;
const git = (...args) => execFileSync('git', [
  '-c', 'user.name=Doc test', '-c', 'user.email=doc-test@example.invalid',
  '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', ...args,
], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};
const commit = message => { git('add', '.'); git('commit', '-m', message); };
const doc = (covers, stamp) => '---\ncovers: ' + JSON.stringify(covers)
  + (stamp ? '\nverified: ' + stamp : '') + '\n---\n# Documentation\n';
const load = () => {
  assert.ok(fs.existsSync(SCRIPT), 'doc-staleness report must exist');
  return require(SCRIPT);
};
const cli = (args, cwd = repo) => {
  load();
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
};

test.before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-staleness-test-'));
  git('init');
  write('src/a.js', 'base');
  write('src/b.js', 'base');
  write('src/deep/c.js', 'base');
  write('src/literal[1].js', 'base');
  write('src/literal1.js', 'base');
  write('other.txt', 'base');
  commit('baseline');
  base = git('rev-parse', 'HEAD');
  write('docs/stamped.md', doc(['src/a.js'], base.slice(0, 7) + ' 2026-11-29'));
  write('docs/glob.md', doc(['src/**/*.js', 'src/a.js'], base + ' 2026-11-29'));
  write('docs/shallow.md', doc(['src/*.js'], base + ' 2026-11-29'));
  write('docs/unstamped.md', doc(['other.txt']));
  write('docs/unknown.md', doc(['other.txt'], '0000000000000000000000000000000000000000 2026-11-29'));
  write('docs/empty.md', doc([], base + ' 2026-11-29'));
  write('docs/plain.md', '# No coverage');
  write('src/a.js', 'first');
  write('src/b.js', 'first');
  commit('two covered files in one commit');
  write('other.txt', 'uncovered by stamped docs');
  commit('uncovered change');
  write('src/deep/c.js', 'nested');
  commit('nested covered change');
  write('src/a.js', 'second');
  commit('second direct change');
  head = git('rev-parse', 'HEAD');
  write('docs/current.md', doc(['other.txt'], head + ' 2026-11-29'));
  git('add', 'docs/current.md');
});

test.after(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
});

test('GIVEN real history WHEN reporting THEN unknown stamps rank first and covered commits are counted once', () => {
  const { collectStaleness } = load();
  const rows = collectStaleness(repo);
  assert.deepEqual(rows.map(row => [row.doc, row.status, row.commitsSince]), [
    ['docs/unknown.md', 'unknown sha', null],
    ['docs/unstamped.md', 'unstamped', null],
    ['docs/glob.md', 'verified', 3],
    ['docs/shallow.md', 'verified', 2],
    ['docs/stamped.md', 'verified', 2],
    ['docs/current.md', 'verified', 0],
    ['docs/empty.md', 'verified', 0],
  ]);
  assert.equal(rows.find(row => row.doc === 'docs/stamped.md').stamp, base.slice(0, 7) + ' 2026-11-29');
  assert.equal(rows.find(row => row.doc === 'docs/unstamped.md').stamp, null);
});

test('GIVEN stale docs WHEN invoking CLI THEN cwd, repo-root, JSON, table and limit work without failing the gate', () => {
  const { collectStaleness } = load();
  const result = cli(['--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), collectStaleness(repo));
  const limited = cli(['--repo-root', repo, '--limit', '3', '--json'], path.dirname(repo));
  assert.equal(limited.status, 0, limited.stderr);
  assert.deepEqual(JSON.parse(limited.stdout), collectStaleness(repo).slice(0, 3));
  const table = cli(['--limit', '2']);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Doc\s+Stamp\s+Commits since/);
  assert.match(table.stdout, /docs\/unknown.md.*unknown sha/);
  assert.match(table.stdout, /docs\/unstamped.md.*unstamped/);
  assert.equal(table.stdout.trim().split('\n').length, 3);
});

test('GIVEN malformed arguments WHEN invoking CLI THEN usage fails with no report', () => {
  load();
  for (const args of [['--limit'], ['--limit', '0'], ['--limit', '-1'], ['--limit', '1.5'],
    ['--limit', 'NaN'], ['--limit', '9007199254740992'], ['--repo-root'], ['--repo-root', ''],
    ['--other'], ['--json', 'true']]) {
    const result = cli(args);
    assert.equal(result.status, 2, JSON.stringify(args));
    assert.match(result.stderr, /usage:/);
    assert.equal(result.stdout, '');
  }
});

test('GIVEN invalid git context WHEN reporting THEN errors propagate instead of becoming zero counts', () => {
  const { collectStaleness } = load();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-staleness-outside-'));
  try {
    assert.throws(() => collectStaleness(outside), /git|repository|HEAD/i);
    assert.equal(cli(['--repo-root', outside]).status, 2);
    execFileSync('git', ['init'], { cwd: outside, stdio: 'pipe' });
    assert.throws(() => collectStaleness(outside), /git|HEAD/i);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('GIVEN invalid coverage metadata WHEN reporting THEN shared validation names the offending doc', () => {
  const { collectStaleness } = load();
  const file = path.join(repo, 'docs/stamped.md');
  const original = fs.readFileSync(file);
  try {
    write('docs/stamped.md', doc(['src/a.js'], 'bad'));
    assert.throws(() => collectStaleness(repo), /docs\/stamped.md: verified/);
    write('docs/stamped.md', doc(['src/missing*.js']));
    assert.throws(() => collectStaleness(repo), /docs\/stamped.md: covers pattern matches no tracked file/);
  } finally {
    fs.writeFileSync(file, original);
  }
});
