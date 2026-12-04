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

const withRepo = fn => {
  const saved = repo;
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-staleness-case-'));
  try {
    git('init');
    return fn();
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    repo = saved;
  }
};
const report = () => Object.fromEntries(load().collectStaleness(repo).map(row => [row.doc, row]));

test('GIVEN a stamp that is not an ancestor of HEAD WHEN reporting THEN it ranks as unknown sha', () => {
  withRepo(() => {
    write('src/a.js', 'base');
    commit('baseline');
    const main = git('rev-parse', 'HEAD');
    git('checkout', '-b', 'diverged');
    write('src/a.js', 'diverged');
    commit('diverged work');
    const stamp = git('rev-parse', 'HEAD');
    git('checkout', main);
    write('src/a.js', 'main one');
    commit('main one');
    write('src/a.js', 'main two');
    commit('main two');
    write('docs/diverged.md', doc(['src/a.js'], stamp + ' 2026-11-29'));
    write('docs/ancestor.md', doc(['src/a.js'], main + ' 2026-11-29'));
    commit('docs');
    const rows = report();
    assert.equal(rows['docs/diverged.md'].status, 'unknown sha');
    assert.equal(rows['docs/diverged.md'].commitsSince, null);
    assert.equal(rows['docs/ancestor.md'].status, 'verified');
    assert.equal(rows['docs/ancestor.md'].commitsSince, 2);
  });
});

test('GIVEN a sha git cannot resolve to one commit WHEN resolving THEN it is unknown, and other git failures throw', () => {
  const { resolveStampCommit } = load();
  assert.equal(typeof resolveStampCommit, 'function');
  const failing = (status, stderr) => () => {
    throw Object.assign(new Error('git failed'), { status, stderr });
  };
  assert.equal(resolveStampCommit(failing(1, ''), 'abcd'), null);
  assert.equal(resolveStampCommit(failing(128, 'error: short SHA1 abcd is ambiguous'), 'abcd'), null);
  assert.throws(() => resolveStampCommit(failing(128, 'fatal: not a git repository'), 'abcd'), /git failed/);
  assert.throws(() => resolveStampCommit(failing(null, ''), 'abcd'), /git failed/);
  withRepo(() => {
    const emptyTree = execFileSync('git', ['hash-object', '-t', 'tree', '-w', '--stdin'],
      { cwd: repo, input: '', encoding: 'utf8' }).trim();
    const fixedDate = '1700000000 +0000';
    const env = { ...process.env, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_AUTHOR_DATE: fixedDate,
      GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@example.com', GIT_COMMITTER_DATE: fixedDate };
    const commitTree = (input, ...parents) => execFileSync('git', ['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree',
      emptyTree, ...parents.flatMap(parent => ['-p', parent])], { cwd: repo, env, input, encoding: 'utf8' }).trim();
    const colliding = [19170, 22379].map(n => commitTree('collision ' + n + '\n'));
    assert.deepEqual(colliding, ['585bc065a4f9004617843a4d6194a7313862db7c', '585bc06e5e7e1b1922cd01af449e2c640335d3b9']);
    git('update-ref', 'HEAD', commitTree('join\n', ...colliding));
    const runGit = args => git(...args);
    assert.equal(resolveStampCommit(runGit, '585bc06'), null);
    assert.equal(resolveStampCommit(runGit, colliding[0]), colliding[0]);
    write('src/a.js', 'base');
    write('docs/ambiguous.md', doc(['src/a.js'], '585bc06 2026-11-29'));
    commit('ambiguous stamp');
    assert.equal(report()['docs/ambiguous.md'].status, 'unknown sha');
  });
});

test('GIVEN --repo-root inside a subdirectory WHEN reporting THEN the top level is used', () => {
  const { collectStaleness } = load();
  const sub = path.join(repo, 'src', 'deep');
  assert.deepEqual(collectStaleness(sub), collectStaleness(repo));
  const result = cli(['--repo-root', sub, '--json'], path.dirname(repo));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), collectStaleness(repo));
});

test('GIVEN a covered file with glob characters WHEN counting THEN the pathspec is literal', () => {
  withRepo(() => {
    write('src/a[1].js', 'base');
    write('src/a1.js', 'base');
    commit('baseline');
    const stamp = git('rev-parse', 'HEAD');
    write('docs/glob.md', doc(['src/*.js'], stamp + ' 2026-11-29'));
    commit('doc');
    write('src/a1.js', 'changed');
    commit('touch a1');
    git('rm', 'src/a1.js');
    commit('delete a1');
    assert.equal(report()['docs/glob.md'].commitsSince, 0);
    write('src/a[1].js', 'changed');
    commit('touch a[1]');
    assert.equal(report()['docs/glob.md'].commitsSince, 1);
  });
});

test('GIVEN a renamed and a deleted covered file WHEN counting THEN only commits on current paths count', () => {
  withRepo(() => {
    write('src/old.js', 'base');
    write('src/gone.js', 'base');
    write('src/keep.js', 'base');
    commit('baseline');
    const stamp = git('rev-parse', 'HEAD');
    write('docs/rename.md', doc(['src/*.js'], stamp + ' 2026-11-29'));
    write('docs/deleted.md', doc(['src/gone.js'], stamp + ' 2026-11-29'));
    commit('docs');
    write('src/old.js', 'edited before rename');
    commit('edit old');
    git('mv', 'src/old.js', 'src/new.js');
    commit('rename');
    write('src/gone.js', 'edited before delete');
    commit('edit gone');
    git('rm', 'src/gone.js');
    commit('delete gone');
    assert.throws(() => report(), /docs\/deleted.md: covers pattern matches no tracked file: src\/gone.js/);
    fs.rmSync(path.join(repo, 'docs/deleted.md'));
    git('rm', '--cached', 'docs/deleted.md');
    commit('drop doc covering only the deleted file');
    assert.equal(report()['docs/rename.md'].commitsSince, 1);
  });
});
