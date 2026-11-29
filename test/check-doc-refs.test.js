'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkDocRefs, githubSlug, formatReport } = require('../scripts/check-doc-refs');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-doc-refs.js');
const ROOT = path.join(__dirname, '..');

const BASE_FILES = {
  'public/app.js': 'function fooBar() {}\nconst x = 1;\nmodule.exports = { fooBar };\n',
  'src/main/terminals/pty-ops.js': 'exports.spawnPty = () => {};\n',
  'public/setting-defaults.js': "const SETTING_DEFAULTS = { theme: 'dark', autoUpdate: true };\nmodule.exports = { SETTING_DEFAULTS };\n",
  'docs/other.md': '# Other\n\n## Real heading\n\n## The `foo()` call, again\n\n## Twice\n\n## Twice\n\n## Twice-1\n\n## Build &amp; test\n\n## The `__dirname` and `a &amp; b` code\n\n## Use [`foo()`](../public/app.js)\n\n## __Use `foo` now__\n\nName | Value\n--- | ---\na | b\n## A | B\n\n<a id="custom-anchor"></a>\n',
};

function repo(t, docs, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-refs-1352-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries({ ...BASE_FILES, ...extra, ...docs })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8', timeout: 60000 });
  assert.equal(init.status, 0, init.stderr);
  return root;
}

function failures(t, doc, extra) {
  const root = repo(t, { 'docs/guide.md': doc }, extra);
  return checkDocRefs({ root, allow: [] }).failures.map(f => `${f.category} ${f.ref}`);
}

test('GIVEN a relative link WHEN its target is missing THEN it fails, and existing, external and fenced links pass', (t) => {
  const doc = [
    '[ok](other.md) [up](../public/app.js) [dir](../src/main/) [web](https://example.com/x.md) [mail](mailto:a@b.c)',
    '[repository](../) [root](/) [here](./) [docs](../docs)',
    '[gone](missing.md)',
    '```',
    '[example](nowhere.md)',
    '```',
    '[ref]: ../public/vanished.js',
  ].join('\n');
  assert.deepEqual(failures(t, doc), ['path missing.md', 'path ../public/vanished.js']);
});

test('GIVEN backticked paths WHEN they resolve nowhere THEN they fail, bare filenames included; non-repo and placeholder paths are not checked', (t) => {
  const doc = [
    'See `public/app.js`, `terminals/pty-ops.js`, `app.js`, `other.md` and `src/main/`.',
    'Gone: `public/removed.js`, `../public/gone.js`, `./src/main/terminals/lost.js`, bare `coverage-report.test.js` and `external.json`.',
    'A branch name shaped like a repo path still fails, for the allow-list: `test/debug`.',
    'Not repo paths: `~/.switchboard/x.json`, `/usr/bin/env`, `projects/<id>.jsonl`, `node_modules/foo/index.js`, `a/b c.js`, `https://x.io/a.js`.',
    'Not checked: extensions `.ps1` and `.d.ts`, the require specifier `./session-touched-files`, the bare name `README` without extension.',
  ].join('\n');
  assert.deepEqual(failures(t, doc, { 'test/a.test.js': '' }), [
    'path public/removed.js', 'path ../public/gone.js', 'path ./src/main/terminals/lost.js',
    'path coverage-report.test.js', 'path external.json', 'path test/debug',
  ]);
});

test('GIVEN path:line and path:a-b WHEN the line is past the end of the file THEN it fails', (t) => {
  const doc = [
    '`public/app.js:3` `public/app.js:1-3` [l](../public/app.js#L2) [r](../public/app.js#L1-L3)',
    '`public/app.js:4` `public/app.js:2-9` [far](../public/app.js#L7) `app.js:4` `unknown.js:4`',
  ].join('\n');
  assert.deepEqual(failures(t, doc), ['line ../public/app.js#L7', 'line public/app.js:4', 'line public/app.js:2-9', 'line app.js:4', 'path unknown.js']);
});

test('GIVEN a category-wide allow-list entry WHEN the doc has failures of that category THEN only those are suppressed', (t) => {
  const root = repo(t, { 'docs/guide.md': '`public/app.js:40` `public/app.js:50` `public/gone.js`\n' });
  const result = checkDocRefs({ root, allow: [{ doc: 'docs/guide.md', ref: 'line:*', reason: 'pinned to a past commit' }] });
  assert.deepEqual(result.failures.map(f => `${f.category} ${f.ref}`), ['path public/gone.js']);
  assert.equal(result.allowed, 2);
  assert.deepEqual(result.allowErrors, []);
});

test('GIVEN anchors WHEN no heading has that GitHub slug THEN they fail', (t) => {
  const doc = [
    '# Guide',
    '',
    '## Own section',
    '',
    '[a](other.md#real-heading) [b](other.md#the-foo-call-again) [c](other.md#twice-1) [d](other.md#custom-anchor) [e](#own-section)',
    '[i](other.md#twice-1-1) [j](other.md#build--test) [k](other.md#the-__dirname-and-a-amp-b-code)',
    '[l](other.md#use-foo) [m](other.md#use-foo-now) [n](other.md#a--b)',
    '[f](other.md#not-there) [g](#nope) [h](other.md#twice-2)',
  ].join('\n');
  assert.deepEqual(failures(t, doc), ['anchor other.md#not-there', 'anchor #nope', 'anchor other.md#twice-2']);
});

test('githubSlug follows GitHub: rendered text, lower case, punctuation dropped, spaces to hyphens, underscores kept', () => {
  assert.equal(githubSlug('The `foo()` call, again'), 'the-foo-call-again');
  assert.equal(githubSlug('Settings → Sessions'), 'settings--sessions');
  assert.equal(githubSlug('SETTING_DEFAULTS and **bold**'), 'setting_defaults-and-bold');
  assert.equal(githubSlug('[Linked](x.md) title'), 'linked-title');
  assert.equal(githubSlug('The `__dirname` value'), 'the-__dirname-value');
  assert.equal(githubSlug('_emphasis_ and __strong__ text'), 'emphasis-and-strong-text');
  assert.equal(githubSlug('Build &amp; test &lt;x&gt; &#39;q&#39;'), 'build--test-x-q');
  assert.equal(githubSlug('`a &amp; b`'), 'a-amp-b');
});

test('githubSlug picks markers absent from the decoded heading and keeps the old emphasis, link and tag behaviour', (t) => {
  assert.equal(githubSlug('Use &#xE000;0&#xE001;'), 'use-0');
  assert.equal(githubSlug('Use &#xE000;`x`&#xE001;'), 'use-x');
  assert.equal(githubSlug('Use \uE000 `x` \uE001'), 'use--x-');
  assert.equal(githubSlug('Step 2 and `a` 10'), 'step-2-and-a-10');
  assert.equal(githubSlug('Use [x](&#xE000;&#xE001;) &#xE[002](a);0&#xE[003](b);'), 'use-x-0');
  assert.equal(githubSlug('Use [x](&#xE000;&#xE001;) [label]`a`(&#xE00<i></i>2;0&#xE00<i></i>3;)'), 'use-x-labela0');
  assert.equal(githubSlug('`x`_y_'), 'xy');
  assert.equal(githubSlug('_x_`y`'), 'xy');
  assert.equal(githubSlug('Use [link](`target`) `shown`'), 'use-link-shown');
  assert.equal(githubSlug('Use <span title="`hidden`">label</span> `shown`'), 'use-label-shown');
  const root = repo(t, {
    'docs/other.md': '# Use &#xE000;0&#xE001; bar\n',
    'docs/guide.md': '[a](other.md#use-0-bar) [b](other.md#use-undefined-bar)\n',
  });
  assert.deepEqual(checkDocRefs({ root, allow: [] }).failures.map(f => `${f.category} ${f.ref}`), ['anchor other.md#use-undefined-bar']);
});

test('GIVEN an identifier qualified by a cited file WHEN the file lacks it THEN it fails, also across a line wrap', (t) => {
  const doc = [
    '`fooBar()` in `public/app.js` and `public/app.js` `fooBar` and `spawnPty` (`src/main/terminals/pty-ops.js`).',
    '`gonePlace()` in `public/app.js`, `public/app.js` `alsoGone`, and `lostFn` in',
    '`src/main/terminals/pty-ops.js`. A lone `missingThing` cites no file; `lostParen` (`public/app.js`) does.',
    'Glossary form: (`public/app.js`, `fooBar`, `goneComma`) and (`src/main/terminals/pty-ops.js`, `spawnPty`); a plain list `public/app.js`, `notQualified` is not, nor a list of bare names (`app.js`, `Makefile`).',
  ].join('\n');
  assert.deepEqual(failures(t, doc), [
    'symbol gonePlace() @ public/app.js', 'symbol alsoGone @ public/app.js', 'symbol lostFn @ src/main/terminals/pty-ops.js',
    'symbol lostParen @ public/app.js', 'symbol goneComma @ public/app.js',
  ]);
});

test('GIVEN setting keys WHEN a settings.<key> or a Key-column row names an unknown key THEN it fails', (t) => {
  const doc = [
    'Defaults live in `public/setting-defaults.js`. `settings.theme` ok, `settings.noSuchKey` not, `settings.json` is a file.',
    '',
    '| Setting | Key | Default |',
    '|---|---|---|',
    '| Theme | `theme` | dark |',
    '| Gone | `removedKey` | x |',
    '| None | — | x |',
    '',
    'Key | Default',
    ':--- | ---',
    '`autoUpdate` | on',
    '`gonePipeless` | off',
  ].join('\n');
  assert.deepEqual(failures(t, doc, { 'settings.json': '{}\n' }), ['setting settings.noSuchKey', 'setting removedKey', 'setting gonePipeless']);
});

test('GIVEN a Key-column table WHEN the doc never cites setting-defaults THEN its keys are not settings', (t) => {
  const doc = '| Name | Key |\n|---|---|\n| x | `notASetting` |\n';
  assert.deepEqual(failures(t, doc), []);
});

test('GIVEN an allow-list WHEN an entry matches THEN the failure is suppressed; unused or reasonless entries are errors', (t) => {
  const root = repo(t, { 'docs/guide.md': '`public/gone.js` and `public/also-gone.js`\n' });
  const result = checkDocRefs({
    root,
    allow: [
      { doc: 'docs/guide.md', ref: 'public/gone.js', reason: 'created at runtime' },
      { doc: 'docs/guide.md', ref: 'public/never-cited.js', reason: 'stale' },
      { doc: 'docs/guide.md', ref: 'public/also-gone.js' },
    ],
  });
  assert.deepEqual(result.failures.map(f => `${f.category} ${f.ref}`), ['path public/also-gone.js']);
  assert.deepEqual(result.allowErrors, [
    'allow-list entry {"doc":"docs/guide.md","ref":"public/also-gone.js"} needs a non-empty doc, ref and reason',
    'unused allow-list entry: docs/guide.md public/never-cited.js',
  ]);
  assert.equal(result.allowed, 1);
  assert.equal(result.ok, false);
});

test('only docs/**, .ai/** and README.md are scanned', (t) => {
  const root = repo(t, {
    'README.md': '`public/a-gone.js`\n',
    '.ai/contexts/x.md': '`public/b-gone.js`\n',
    'CHANGELOG.md': '`public/c-gone.js`\n',
    'test/fixtures/x.md': '`public/d-gone.js`\n',
  });
  const result = checkDocRefs({ root, allow: [] });
  assert.deepEqual(result.failures.map(f => `${f.doc}:${f.line} ${f.ref}`).sort(), ['.ai/contexts/x.md:1 public/b-gone.js', 'README.md:1 public/a-gone.js']);
});

test('formatReport names doc, line, category and ref, then counts', (t) => {
  const root = repo(t, { 'docs/guide.md': 'ok\n\n`public/gone.js`\n' });
  const report = formatReport(checkDocRefs({ root, allow: [] }));
  assert.match(report, /^docs\/guide\.md:3: path: public\/gone\.js — /m);
  assert.match(report, /1 failure/);
});

test('CLI exits 1 on a failure, 0 when clean, 2 on an unreadable allow-list', (t) => {
  const run = (root, args = []) => spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8', timeout: 120000 });
  const bad = repo(t, { 'docs/guide.md': '`public/gone.js`\n' });
  const failed = run(bad);
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stdout + failed.stderr, /public\/gone\.js/);
  const clean = repo(t, { 'docs/guide.md': '`public/app.js`\n' });
  assert.equal(run(clean).status, 0);
  fs.writeFileSync(path.join(clean, 'allow.json'), '{not json');
  assert.equal(run(clean, ['--allow', path.join(clean, 'allow.json')]).status, 2);
  assert.equal(run(clean, ['--bogus']).status, 2);
});

test('wiring: blocking docs-refs job in test.yml, task check runs it, fast check runs it for staged markdown', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/test.yml'), 'utf8');
  const job = workflow.match(/\n {2}docs-refs:\r?\n([\s\S]*?)(?=\n {2}[\w-]+:|$)/);
  assert.ok(job, 'test.yml must carry a docs-refs job');
  assert.doesNotMatch(job[1], /if:/);
  assert.doesNotMatch(job[1], /continue-on-error/);
  assert.match(job[1], /run: node scripts\/check-doc-refs\.js\s*$/m);
  const tasks = fs.readFileSync(path.join(ROOT, 'Taskfile.yaml'), 'utf8');
  assert.match(tasks, /\n {2}check:\r?\n[^\n]*\n {4}deps: \[test, lint\]\r?\n {4}cmds:\r?\n {6}- node scripts\/check-doc-refs\.js/);
  const { runFast } = require('../scripts/check-fast');
  const calls = [];
  const spawn = (command, args, options) => { calls.push({ command, args, options }); return { status: 1 }; };
  assert.equal(runFast({ cwd: ROOT, files: ['docs/development.md'], env: { SKIP_TESTS: '1' }, spawn }), 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, process.execPath);
  assert.deepEqual(calls[0].args, [SCRIPT, '--root', ROOT]);
  calls.length = 0;
  assert.equal(runFast({ cwd: ROOT, files: ['public/foo.css'], env: {}, spawn }), 0);
  assert.deepEqual(calls, []);
});

test('the real allow-list is well formed', () => {
  const allow = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'doc-refs-allow.json'), 'utf8'));
  assert.ok(Array.isArray(allow));
  for (const entry of allow) assert.deepEqual(Object.keys(entry).sort(), ['doc', 'reason', 'ref']);
});

test('GIVEN YAML front matter WHEN references and anchors are checked THEN metadata is skipped and body lines stay exact', (t) => {
  const doc = '---\nmetadata: "[gone](missing.md) \x60public/gone.js\x60 settings.gone"\n# Metadata heading\n---\n# Body\n[bad](#metadata-heading) [ok](#body)\n\x60public/absent.js\x60\n';
  const root = repo(t, { 'docs/guide.md': doc });
  const result = checkDocRefs({ root, allow: [] });
  assert.deepEqual(result.failures.map(f => [f.category, f.line, f.ref]), [
    ['anchor', 6, '#metadata-heading'], ['path', 7, 'public/absent.js'],
  ]);
});
