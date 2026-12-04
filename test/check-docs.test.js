'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { checkDocs } = require('../scripts/check-docs');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check-docs.js');
const SOURCE = fs.readFileSync(SCRIPT, 'utf8');

test('each runtime path requires documentation, including non-JS renderer files', () => {
  for (const file of ['main.js', 'preload.js', 'session-cache.js', 'src/main/service.js',
    'public/app.js', 'public/index.html', 'public/style.css', 'workers/search.js',
    'src/main/harnesses/claude.js', 'scripts/claude-sandbox.sh']) {
    const result = checkDocs({ files: [file, 'test/fixture.js'], labels: [] });
    assert.equal(result.ok, false, file);
    assert.ok(result.message.includes(file));
    assert.ok(!result.message.includes('test/fixture.js'));
    assert.match(result.message, /no-docs/);
  }
});

test('test-only, CI-only, tooling-only and docs-only PRs pass', () => {
  for (const files of [[], ['test/main.test.js'], ['.github/workflows/test.yml'],
    ['scripts/check-docs.js', 'eslint.config.js', 'package-lock.json'],
    ['docs/guide.md'], ['.ai/contexts/build-release.md'], ['README.md']]) {
    assert.equal(checkDocs({ files, labels: [] }).ok, true, files.join(', '));
  }
});

test('any accepted documentation path satisfies the fallback for uncovered app files', () => {
  for (const file of ['docs/guide.md', 'docs/nested/guide.md', '.ai/contexts/cli.md']) {
    assert.equal(checkDocs({ files: ['new-service.js', file], labels: [], trackedFiles: ['new-service.js', file, 'other.js'],
      documents: { [file]: '---\ncovers: ["other.js"]\n---\n# Guide\nNew section.' } }).ok, true, file);
  }
});

test('changelog, guidelines and similarly named paths do not substitute for documentation', () => {
  for (const file of ['CHANGELOG.md', '.ai/shared-guidelines.md', 'docs-old/guide.md',
    '.ai/contexts-old/cli.md', 'test/README.md', 'README.md.bak']) {
    assert.equal(checkDocs({ files: ['main.js', file], labels: [] }).ok, false, file);
  }
});

test('only the exact no-docs label waives runtime documentation', () => {
  assert.equal(checkDocs({ files: ['main.js'], labels: ['bug', 'no-docs'], body: 'no docs: internal refactor' }).ok, true);
  for (const label of ['no-changelog', 'no-docs-please', 'No-Docs']) {
    assert.equal(checkDocs({ files: ['main.js'], labels: [label] }).ok, false, label);
  }
});

function runCli(args, { files = ['main.js'], labels = '[]', body = '', documents = {}, trackedFiles = files, previousDocuments = {}, headDocuments = documents, renames = [], failCommand } = {}) {
  const calls = [];
  const output = [];
  const module = { exports: {} };
  const localRequire = createRequire(SCRIPT);
  const require = (name) => name === 'node:child_process' ? {
    execFileSync(command, argv, options) {
      calls.push({ command, argv: Array.from(argv), options: { ...options } });
      if (command === failCommand) throw new Error(`${command} unavailable`);
      assert.ok(['git', 'gh'].includes(command), command);
      if (command === 'git' && argv[0] === 'merge-base') return 'merge-base-sha';
      if (command === 'git' && argv[0] === 'diff' && argv.includes('--name-status')) return renames.map(entry => entry.join('\0') + '\0').join('');
      if (command === 'git' && argv[0] === 'ls-tree') return (argv.at(-1) === 'head-sha' ? trackedFiles : Object.keys(previousDocuments)).join('\0');
      if (command === 'git' && argv[0] === 'show') {
        const [ref, file] = argv[1].split(':');
        const snapshot = ref === 'head-sha' ? headDocuments : previousDocuments;
        assert.ok(Object.hasOwn(snapshot, file), argv[1]);
        return snapshot[file];
      }
      if (command === 'git') return (argv[0] === 'ls-files' ? trackedFiles : files).join('\0') + '\0';
      return argv.includes('.body // ""') ? body : labels;
    },
  } : name === 'node:fs' ? { readFileSync: (file) => {
    const relative = path.relative(path.join(__dirname, '..'), file).split(path.sep).join('/');
    assert.ok(Object.hasOwn(documents, relative), relative);
    return documents[relative];
  }, existsSync: () => true } : localRequire(name);
  require.main = module;
  const process = { argv: ['node', SCRIPT, ...args] };
  vm.runInNewContext(SOURCE, {
    require, module, process, __dirname: path.dirname(SCRIPT),
    console: { log: (s) => output.push(s), error: (s) => output.push(s) },
  }, { filename: SCRIPT });
  return { code: process.exitCode, calls, output: output.join('\n') };
}

const REFS = ['--base', 'base-sha', '--head', 'head-sha'];

test('CLI reads the whole PR diff with renames exposed and uses exit codes 0 and 1', () => {
  const result = runCli([...REFS, '--labels', '[]']);
  assert.equal(result.code, 1, result.output);
  assert.deepEqual(result.calls.filter(call => call.argv[0] === 'diff'), [{ command: 'git',
    argv: ['diff', '--name-only', '--no-renames', '-z', 'base-sha...head-sha'],
    options: { encoding: 'utf8' } }, { command: 'git',
    argv: ['diff', '--name-status', '-M', '-C', '--find-copies-harder', '-z', 'base-sha...head-sha'],
    options: { encoding: 'utf8' } }]);
  assert.equal(runCli([...REFS, '--labels', '[]'], { files: ['main.js', 'docs/guide.md'], documents: { 'docs/guide.md': '# Guide' } }).code, 0);
  assert.equal(runCli([...REFS, '--labels', '["no-docs"]', '--body', 'no docs: refactor']).code, 0);
});

test('CLI reads current labels from the PR at run time', () => {
  const result = runCli([...REFS, '--repo', 'owner/repo', '--pr', '7'], { labels: '["no-docs"]', body: 'no docs: refactor' });
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(result.calls[0], { command: 'gh',
    argv: ['api', 'repos/owner/repo/issues/7/labels', '--jq', '[.[].name]'],
    options: { encoding: 'utf8' } });
  assert.equal(runCli([...REFS, '--repo', 'owner/repo', '--pr', '7']).code, 1);
});

test('CLI preserves quoted, Unicode and whitespace-containing git paths', () => {
  const result = runCli([...REFS, '--labels', '[]'], { files: ['public/é "a"\n b.js'] });
  assert.equal(result.code, 1);
  assert.ok(result.output.includes('public/é "a"\n b.js'));
});

test('CLI fails closed with exit 2 on invalid arguments, labels or command failures', () => {
  for (const args of [[], ['--base'], REFS, [...REFS, '--unknown', 'x']]) {
    const result = runCli(args);
    assert.equal(result.code, 2);
    assert.match(result.output, /usage: check-docs.js/);
    assert.equal(result.calls.length, 0);
  }
  for (const labels of ['invalid', '{}', '[1]']) {
    assert.equal(runCli([...REFS, '--labels', labels]).code, 2);
    assert.equal(runCli([...REFS, '--repo', 'o/r', '--pr', '7'], { labels }).code, 2);
  }
  assert.equal(runCli([...REFS, '--labels', '[]'], { failCommand: 'git' }).code, 2);
  assert.equal(runCli([...REFS, '--repo', 'o/r', '--pr', '7'], { failCommand: 'gh' }).code, 2);
});

test('workflow runs the docs gate on PRs with full history, live labels and PR SHAs', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '..', '.github/workflows/test.yml'), 'utf8');
  const job = workflow.match(/\n  docs:\r?\n([\s\S]*?)(?=\n  [\w-]+:|$)/);
  assert.ok(job, 'test.yml must carry a docs job');
  assert.match(job[1], /if: github\.event_name == 'pull_request'/);
  assert.match(job[1], /fetch-depth: 0/);
  assert.match(job[1], /persist-credentials: false/);
  assert.match(job[1], /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(job[1], /run: npm ci --ignore-scripts/);
  assert.equal(job[1].match(/run: (node scripts\/check-docs\.js.*)/)[1], 'node scripts/check-docs.js'
    + ' --base "${{ github.event.pull_request.base.sha }}"'
    + ' --head "${{ github.event.pull_request.head.sha }}"'
    + ' --repo "${{ github.repository }}"'
    + ' --pr "${{ github.event.pull_request.number }}"');
});

const COVERAGE = {
  'docs/terminal.md': '---\ncovers: ["public/terminal*.js"]\n---\n# Terminal',
  '.ai/contexts/index.md': '---\ncovers:\n  - "src/main/index/**/*.js"\n---\n# Index',
  'docs/alternative.md': '---\ncovers: ["public/terminal.js"]\n---\n# Alternate',
  'docs/unrelated.md': '# Unrelated',
};
const TRACKED = [...Object.keys(COVERAGE), 'public/terminal.js', 'public/terminal-links.js',
  'public/terminal/nested.js', 'src/main/index/query.js', 'src/main/index/deep/query.js', 'main.js'];
const covered = (files, extra = {}) => checkDocs({ files, labels: [], documents: COVERAGE, trackedFiles: TRACKED, ...extra });

test('GIVEN a covered app file WHEN only unrelated docs change THEN the PR fails', () => {
  const result = covered(['public/terminal.js', 'docs/unrelated.md']);
  assert.equal(result.ok, false);
  assert.match(result.message, /public\/terminal.js/);
  assert.match(result.message, /docs\/terminal.md/);
});

test('GIVEN two covered areas WHEN only one doc changes THEN the other area fails', () => {
  assert.equal(covered(['public/terminal.js', 'src/main/index/deep/query.js', 'docs/terminal.md']).ok, false);
});

test('GIVEN matching docs WHEN each changed area has one THEN the PR passes', () => {
  assert.equal(covered(['public/terminal-links.js', 'src/main/index/query.js', 'src/main/index/deep/query.js',
    'docs/terminal.md', '.ai/contexts/index.md']).ok, true);
  assert.equal(covered(['public/terminal.js', 'docs/alternative.md']).ok, true);
});

test('GIVEN uncovered files WHEN any doc changes THEN fallback passes and reports all uncovered app paths', () => {
  const result = covered(['main.js', 'docs/unrelated.md']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.uncovered, ['public/terminal/nested.js', 'main.js']);
  assert.match(result.message, /Uncovered app files \(2\)/);
  assert.match(result.message, /public\/terminal\/nested.js/);
});

test('GIVEN a single-star pattern WHEN a nested path changes THEN it remains uncovered', () => {
  const result = covered(['public/terminal/nested.js', 'docs/unrelated.md']);
  assert.ok(result.uncovered?.includes('public/terminal/nested.js'));
});

test('GIVEN no-docs WHEN the body lacks a nonempty reason on that line THEN it cannot waive coverage', () => {
  for (const body of ['', 'no docs:', 'no docs:   \n## Tests', 'some no docs: text', 'no docs: <reason>']) {
    assert.equal(covered(['public/terminal.js'], { labels: ['no-docs'], body }).ok, false, JSON.stringify(body));
  }
  assert.equal(covered(['public/terminal.js'], { labels: ['no-docs'], body: '## Docs\nno docs: internal refactor' }).ok, true);
  assert.equal(covered(['public/terminal.js'], { body: 'no docs: internal refactor' }).ok, false);
});

test('GIVEN invalid covers metadata WHEN checking even a docs-only PR THEN it fails closed', () => {
  for (const metadata of ['covers: ["public/missing*.js"]', 'cover: ["main.js"]',
    'covers: main.js', 'covers: [7]', 'covers: null', 'covers: ["../main.js"]',
    'covers: ["/main.js"]', 'covers: ["public/../main.js"]',
    'covers: ["public/?.js"]', 'covers: ["main.js"]\nother: true',
    'covers: ["main.js"]\ncovers: ["main.js"]', 'covers: [']) {
    const result = checkDocs({ files: ['docs/a.md'], labels: [], trackedFiles: ['main.js'],
      documents: { 'docs/a.md': '---\n' + metadata + '\n---\n# Doc' } });
    assert.equal(result.ok, false, metadata);
    assert.match(result.message, /docs\/a.md/);
  }
});

test('GIVEN missing or unterminated context front matter WHEN checked THEN it fails', () => {
  for (const text of ['# Context', '---\ncovers: ["main.js"]', '---\n{}\n---\n# Context']) {
    assert.equal(checkDocs({ files: [], labels: [], trackedFiles: ['main.js'],
      documents: { '.ai/contexts/a.md': text } }).ok, false, text);
  }
});

test('GIVEN an inventory-only context WHEN covers is empty THEN it is valid but covers nothing', () => {
  const result = checkDocs({ files: ['main.js', '.ai/contexts/README.md'], labels: [], trackedFiles: ['main.js', '.ai/contexts/README.md'],
    documents: { '.ai/contexts/README.md': '---\ncovers: []\n---\n# Index' } });
  assert.equal(result.ok, false);
  assert.deepEqual(result.uncovered, ['main.js']);
});

test('GIVEN literal regex punctuation WHEN coverage is matched THEN dots are literal', () => {
  const result = checkDocs({ files: ['mainXjs', 'docs/a.md'], labels: [], trackedFiles: ['main.js', 'public/aXjs'],
    documents: { 'docs/a.md': '---\ncovers: ["main.js"]\n---\n# Doc' } });
  assert.deepEqual(result.uncovered, ['public/aXjs']);
});

test('GIVEN CLI input WHEN tracked docs cover the changed file THEN unrelated or deleted docs cannot waive it', () => {
  const options = { documents: COVERAGE, trackedFiles: TRACKED };
  assert.equal(runCli([...REFS, '--labels', '[]'], { ...options, files: ['public/terminal.js', 'docs/unrelated.md'] }).code, 1);
  assert.equal(runCli([...REFS, '--labels', '[]'], { ...options, files: ['public/terminal.js', 'docs/terminal.md'] }).code, 0);
  const remaining = { 'docs/alternative.md': COVERAGE['docs/alternative.md'] };
  assert.equal(runCli([...REFS, '--labels', '[]'], { documents: remaining, trackedFiles: ['public/terminal.js', ...Object.keys(remaining)],
    files: ['public/terminal.js', 'docs/terminal.md'] }).code, 1);
});

test('GIVEN live no-docs label WHEN the live PR body has no reason THEN CLI rejects the waiver', () => {
  assert.equal(runCli([...REFS, '--repo', 'o/r', '--pr', '7'], { labels: '["no-docs"]' }).code, 1);
});

const root = path.join(__dirname, '..');
const { execFileSync } = require('node:child_process');
const realFiles = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const realDocuments = Object.fromEntries(realFiles.filter(file => /^(docs\/|\.ai\/contexts\/|README\.md$)/.test(file) && file.endsWith('.md'))
  .map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));

for (const doc of ['docs/decisions/0001.md', 'docs/product/GLOSSARY.md', '.ai/contexts/_issues.md', '.ai/contexts/README.md', 'docs/nested/README.md', 'README.md']) {
  test('GIVEN ineligible ' + doc + ' WHEN declaring covers THEN it cannot cover code', () => {
    const result = checkDocs({ files: [], labels: [], trackedFiles: ['main.js'],
      documents: { [doc]: '---\ncovers: ["main.js"]\n---\n# Navigation or historical note' } });
    assert.deepEqual(result.uncovered, ['main.js']);
  });
}

for (const glob of ['**', '**/*.js', '*.js', '*/app.js']) {
  test('GIVEN unprefixed glob ' + glob + ' WHEN validating THEN it fails', () => {
    const result = checkDocs({ files: [], labels: [], trackedFiles: ['main.js', 'public/app.js'],
      documents: { 'docs/a.md': '---\ncovers: ["' + glob + '"]\n---\n# A' } });
    assert.equal(result.ok, false, glob);
  });
}

test('GIVEN five owners WHEN validating THEN the fifth fails even with a waiver', () => {
  const documents = Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['docs/owner-' + i + '.md', '---\ncovers: ["main.js", "main.js"]\n---\n# Owner']));
  const input = { files: [], labels: ['no-docs'], body: 'no docs: internal', trackedFiles: ['main.js'], documents };
  assert.equal(checkDocs(input).ok, false, 'five documents must fail validation');
  assert.match(checkDocs(input).message, /main.js.*5.*4/);
  delete documents['docs/owner-4.md'];
  assert.equal(checkDocs(input).ok, true, 'four documents, even with duplicate patterns, are allowed');
});

test('GIVEN front-matter-only edits WHEN a covering doc is touched THEN it fails until its body changes', () => {
  const previousDocuments = { 'docs/terminal.md': COVERAGE['docs/terminal.md'].replace('public/terminal*.js', 'public/terminal.js') };
  const files = ['public/terminal.js', 'docs/terminal.md'];
  assert.equal(covered(files, { previousDocuments }).ok, false, 'metadata alone must not satisfy coverage');
  assert.equal(covered(files, { previousDocuments, documents: { ...COVERAGE, 'docs/terminal.md': COVERAGE['docs/terminal.md'] + '\nUpdated behavior.' } }).ok, true);
  assert.equal(covered(files, { previousDocuments: COVERAGE }).ok, false, 'unchanged bodies must fail');
});

test('GIVEN CLI comparison WHEN only front matter changes THEN it fails using the merge-base document', () => {
  const options = { files: ['public/terminal.js', 'docs/terminal.md'], documents: COVERAGE, trackedFiles: TRACKED,
    previousDocuments: { 'docs/terminal.md': COVERAGE['docs/terminal.md'].replace('public/terminal*.js', 'public/terminal.js') } };
  const result = runCli([...REFS, '--labels', '[]'], options);
  assert.equal(result.code, 1, 'CLI must reject metadata-only coverage edits');
  assert.ok(result.calls.some(call => call.argv[0] === 'show' && call.argv[1] === 'merge-base-sha:docs/terminal.md'));
  assert.equal(runCli([...REFS, '--labels', '[]'], { ...options, documents: { ...COVERAGE, 'docs/terminal.md': COVERAGE['docs/terminal.md'] + '\nBehavior changed.' } }).code, 0);
});

for (const marker of ['- ', '* ', '+ ']) {
  test('GIVEN a list waiver ' + marker + ' WHEN the exact label and reason exist THEN it passes', () => {
    assert.equal(covered(['public/terminal.js'], { labels: ['no-docs'], body: marker + 'no docs: internal refactor' }).ok, true);
    for (const reason of ['', '<reason>']) assert.equal(covered(['public/terminal.js'], { labels: ['no-docs'], body: marker + 'no docs: ' + reason }).ok, false);
  });
}

test('GIVEN validate mode WHEN checking a checkout THEN no PR metadata is needed and invalid covers fail', () => {
  assert.equal(runCli(['--validate'], { documents: COVERAGE, trackedFiles: TRACKED }).code, 0);
  assert.equal(runCli(['--validate'], { documents: { '.ai/contexts/broken.md': '# No covers' }, trackedFiles: ['.ai/contexts/broken.md'] }).code, 1);
  const task = require('js-yaml').load(fs.readFileSync(path.join(root, 'Taskfile.yaml'), 'utf8'));
  assert.ok(task.tasks.check.cmds.includes('node scripts/check-docs.js --validate'));
});

test('GIVEN the real checkout WHEN validating covers THEN declarations are valid and excluded docs have none', () => {
  const result = checkDocs({ files: [], labels: [], documents: realDocuments, trackedFiles: realFiles });
  assert.equal(result.ok, true, result.message);
  for (const [doc, text] of Object.entries(realDocuments)) {
    if (/^(docs\/(decisions|product)\/|\.ai\/contexts\/_issues\.md$)|(^|\/)README\.md$/i.test(doc)) {
      assert.doesNotMatch(text, /^covers:/m, doc);
    }
  }
});

for (const hub of ['main.js', 'preload.js', 'public/app.js', 'public/sidebar.js', 'session-cache.js']) {
  test('GIVEN the real checkout WHEN counting owners of ' + hub + ' THEN there are one to four', () => {
    const owners = Object.entries(realDocuments).filter(([doc, text]) => !checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: text } }).uncovered.includes(hub)).map(([doc]) => doc);
    assert.ok(owners.length >= 1 && owners.length <= 4, hub + ': ' + owners.length + ' owners');
  });
}

for (const file of ['src/main/projects/project-delete-deadline.js', 'src/main/projects/project-delete-inventory.js', 'src/main/projects/project-delete-snapshot.js', 'src/main/terminals/windows-job-helper.js']) {
  test('GIVEN the owning context WHEN checking ' + file + ' THEN it is covered', () => {
    const doc = '.ai/contexts/' + (file.includes('project-delete') ? 'project-delete' : 'cli-session-state') + '.md';
    const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
    assert.ok(!result.uncovered.includes(file), file + ' must be covered by ' + doc);
  });
}

test('GIVEN horizontal rules in the body WHEN their enclosed prose changes THEN it counts as a body edit', () => {
  const file = 'docs/terminal.md';
  const previousDocuments = { [file]: COVERAGE[file] + '\n\n---\nOld behavior\n---\n' };
  const documents = { ...COVERAGE, [file]: previousDocuments[file].replace('Old behavior', 'New behavior') };
  assert.equal(covered(['public/terminal.js', file], { documents, previousDocuments }).ok, true);
  const noFront = { [file]: '# Terminal\n\n---\nOld behavior\n---\n' };
  assert.equal(covered(['public/terminal.js', file], { documents, previousDocuments: noFront }).ok, true);
  assert.equal(covered(['public/terminal.js', file], { documents: { ...COVERAGE, [file]: '---\ncovers: ["public/terminal.js"]\n---\n' + noFront[file] }, previousDocuments: noFront }).ok, false, 'adding front matter above existing horizontal rules is metadata-only');
});

for (const hub of ['main.js', 'preload.js', 'public/app.js', 'public/file-panel.js', 'public/style.css', 'public/sidebar.js', 'public/index.html']) {
  test('GIVEN hub ' + hub + ' WHEN an eligible non-owner body changes THEN it passes', () => {
    const documents = { 'docs/owner.md': '---\ncovers: ["' + hub + '"]\n---\n# Owner', 'docs/other.md': '# Before' };
    const previousDocuments = { ...documents };
    documents['docs/other.md'] = '# After';
    const input = { files: [hub, 'docs/other.md'], labels: [], documents, previousDocuments, trackedFiles: [hub, ...Object.keys(documents)] };
    assert.equal(checkDocs(input).ok, true, hub + ' must accept a changed non-owner body');
    assert.equal(checkDocs({ ...input, files: [hub] }).ok, false, 'doc must be in the PR diff');
    assert.equal(checkDocs({ ...input, previousDocuments: documents }).ok, false, 'unchanged body is insufficient');
    assert.equal(checkDocs({ ...input, files: [hub, 'docs/owner.md'], documents: { ...documents, 'docs/owner.md': documents['docs/owner.md'] + '\nBehavior changed.' } }).ok, true);
  });
}

for (const doc of ['docs/decisions/0001.md', 'docs/product/GLOSSARY.md', '.ai/contexts/_issues.md', '.ai/contexts/README.md', 'docs/README.md', 'README.md']) {
  test('GIVEN uncovered code WHEN only ineligible ' + doc + ' changes THEN fallback fails', () => {
    assert.equal(checkDocs({ files: ['new-service.js', doc], labels: [], documents: { [doc]: '# Updated' } }).ok, false, 'ineligible docs must not satisfy uncovered files');
  });
}

test('GIVEN uncovered code WHEN a coverage doc changes only its front matter THEN fallback fails', () => {
  const before = '---\ncovers: ["docs-only.js"]\n---\n# Guide\nBody.';
  const after = '---\ncovers: ["docs-only.js", "other.js"]\n---\n# Guide\nBody.';
  const result = checkDocs({ files: ['new-service.js', 'docs/guide.md'], labels: [], trackedFiles: ['new-service.js', 'docs/guide.md', 'docs-only.js', 'other.js'],
    documents: { 'docs/guide.md': after }, previousDocuments: { 'docs/guide.md': before } });
  assert.equal(result.ok, false, 'metadata alone must not satisfy uncovered files');
});

const TERMINAL_DOC = '---\ncovers: ["public/terminal.js"]\n---\n# Terminal\nBody.';

for (const [kind, status] of [['rename', 'R100'], ['copy', 'C100']]) {
  test('GIVEN an owner doc ' + kind + ' with an unchanged body WHEN the CLI checks THEN it fails', () => {
    const options = { files: ['public/terminal.js', 'docs/new.md'], trackedFiles: ['public/terminal.js', 'docs/new.md'],
      headDocuments: { 'docs/new.md': TERMINAL_DOC }, previousDocuments: { 'docs/old.md': TERMINAL_DOC }, renames: [[status, 'docs/old.md', 'docs/new.md']] };
    const result = runCli([...REFS, '--labels', '[]'], options);
    assert.equal(result.code, 1, kind + ' alone must not satisfy coverage');
    assert.ok(result.calls.some(call => call.argv.join(' ') === 'show merge-base-sha:docs/old.md'), status);
  });
}

test('GIVEN an owner moved as an unpaired delete and add WHEN only its front matter changes THEN the CLI fails', () => {
  const moved = TERMINAL_DOC.replace('---\ncovers', '---\n# moved\ncovers');
  const options = { files: ['public/terminal.js', 'docs/new.md', 'docs/old.md'], trackedFiles: ['public/terminal.js', 'docs/new.md'],
    headDocuments: { 'docs/new.md': moved }, previousDocuments: { 'docs/old.md': TERMINAL_DOC } };
  assert.equal(runCli([...REFS, '--labels', '[]'], options).code, 1, 'a move git does not pair must not satisfy coverage');
  const rewritten = { ...options, headDocuments: { 'docs/new.md': moved + '\nNew section.' } };
  assert.equal(runCli([...REFS, '--labels', '[]'], rewritten).code, 0, 'a moved doc with new text satisfies coverage');
});

for (const change of ['\0', '\u200b', '\u0007']) {
  test('GIVEN a control or format character body change ' + JSON.stringify(change) + ' WHEN checking an owner THEN it fails', () => {
    const result = checkDocs({ files: ['public/terminal.js', 'docs/terminal.md'], labels: [], trackedFiles: ['public/terminal.js', 'docs/terminal.md'],
      documents: { 'docs/terminal.md': TERMINAL_DOC + change }, previousDocuments: { 'docs/terminal.md': TERMINAL_DOC } });
    assert.equal(result.ok, false, 'invisible characters must not satisfy coverage');
  });
}

for (const glob of ['s*', 'main*.js']) {
  test('GIVEN root glob ' + glob + ' WHEN validating THEN exact paths are required', () => {
    const result = checkDocs({ files: [], labels: [], trackedFiles: ['service.js', 'main.js'], documents: { 'docs/a.md': '---\ncovers: ["' + glob + '"]\n---\n# A' } });
    assert.equal(result.ok, false, 'root globs must fail validation');
  });
}

for (const change of ['\n', '   ', '\t', '\n \t\n']) {
  test('GIVEN whitespace-only body change ' + JSON.stringify(change) + ' WHEN checking an owner THEN it fails', () => {
    const documents = { ...COVERAGE, 'docs/terminal.md': COVERAGE['docs/terminal.md'] + change };
    assert.equal(covered(['public/terminal.js', 'docs/terminal.md'], { documents, previousDocuments: COVERAGE }).ok, false, 'whitespace alone must not satisfy coverage');
  });
}

test('GIVEN a merge checkout with main-only prose WHEN PR head changes only metadata THEN CLI fails', () => {
  const options = { files: ['public/terminal.js', 'docs/terminal.md'], trackedFiles: TRACKED,
    previousDocuments: { ...COVERAGE, 'docs/terminal.md': COVERAGE['docs/terminal.md'].replace('public/terminal*.js', 'public/terminal.js') },
    headDocuments: COVERAGE, documents: { ...COVERAGE, 'docs/terminal.md': COVERAGE['docs/terminal.md'] + '\nProse landed on main.' } };
  const result = runCli([...REFS, '--labels', '[]'], options);
  assert.equal(result.code, 1, 'merge-only prose must not satisfy PR-head coverage');
  assert.equal(runCli([...REFS, '--labels', '[]'], { ...options, headDocuments: { ...COVERAGE, 'docs/terminal.md': COVERAGE['docs/terminal.md'] + '\nPR behavior.' } }).code, 0);
});

test('GIVEN main.js WHEN ADR whitespace or ipc-bridge metadata alone changes THEN it fails', () => {
  const adr = 'docs/decisions/0001.md';
  const doc = '.ai/contexts/ipc-bridge.md';
  const previousDocuments = { [adr]: '# ADR', [doc]: '---\ncovers: ["main.js"]\n---\n# Bridge' };
  const documents = { [adr]: '# ADR\n', [doc]: previousDocuments[doc].replace('["main.js"]', '["main.js", "preload.js"]') };
  for (const changed of [adr, doc]) {
    assert.equal(checkDocs({ files: ['main.js', changed], labels: [], documents, previousDocuments, trackedFiles: ['main.js', 'preload.js', adr, doc] }).ok, false, changed);
  }
  assert.equal(checkDocs({ files: ['main.js', doc], labels: [], documents: { [doc]: '---\ncovers: []\n---\n# Bridge\n' }, previousDocuments: { [doc]: '---\ncovers: []\n---\n# Bridge' }, trackedFiles: ['main.js', doc] }).ok, false);
});

test("GIVEN app-dialogs WHEN checking documented public/choice-dialog.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/app-dialogs.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/choice-dialog.js"), "public/choice-dialog.js must be covered by app-dialogs");
});

test("GIVEN app-dialogs WHEN checking documented public/resume-guard.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/app-dialogs.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/resume-guard.js"), "public/resume-guard.js must be covered by app-dialogs");
});

test("GIVEN bg-agents WHEN checking documented claude-binary.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/bg-agents.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("claude-binary.js"), "claude-binary.js must be covered by bg-agents");
});

test("GIVEN bg-agents WHEN checking documented delete-session-guard.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/bg-agents.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("delete-session-guard.js"), "delete-session-guard.js must be covered by bg-agents");
});

test("GIVEN bg-agents WHEN checking documented public/resume-guard.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/bg-agents.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/resume-guard.js"), "public/resume-guard.js must be covered by bg-agents");
});

test("GIVEN trigger-watcher WHEN checking documented src/main/terminals/terminal-input.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/trigger-watcher.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/terminals/terminal-input.js"), "src/main/terminals/terminal-input.js must be covered by trigger-watcher");
});

test("GIVEN trigger-watcher WHEN checking documented src/main/terminals/stop-session.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/trigger-watcher.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/terminals/stop-session.js"), "src/main/terminals/stop-session.js must be covered by trigger-watcher");
});

test("GIVEN trigger-watcher WHEN checking documented src/main/terminals/input-attach.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/trigger-watcher.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/terminals/input-attach.js"), "src/main/terminals/input-attach.js must be covered by trigger-watcher");
});

test("GIVEN ipc-bridge WHEN checking documented claude-auth.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/ipc-bridge.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("claude-auth.js"), "claude-auth.js must be covered by ipc-bridge");
});

test("GIVEN ipc-bridge WHEN checking documented delete-session-target.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/ipc-bridge.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("delete-session-target.js"), "delete-session-target.js must be covered by ipc-bridge");
});

test("GIVEN ipc-bridge WHEN checking documented public/utils.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/ipc-bridge.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/utils.js"), "public/utils.js must be covered by ipc-bridge");
});

test("GIVEN ipc-bridge WHEN checking documented src/main/terminals/stop-process-tree.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/ipc-bridge.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/terminals/stop-process-tree.js"), "src/main/terminals/stop-process-tree.js must be covered by ipc-bridge");
});

test("GIVEN ipc-bridge WHEN checking documented public/session-projection-diagnostics.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/ipc-bridge.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/session-projection-diagnostics.js"), "public/session-projection-diagnostics.js must be covered by ipc-bridge");
});

test("GIVEN session-cache WHEN checking documented conversation-meta.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/session-cache.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("conversation-meta.js"), "conversation-meta.js must be covered by session-cache");
});

test("GIVEN session-cache WHEN checking documented public/bridge-url.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/session-cache.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/bridge-url.js"), "public/bridge-url.js must be covered by session-cache");
});

test("GIVEN session-cache WHEN checking documented src/main/session-index/read-counters.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/session-cache.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/session-index/read-counters.js"), "src/main/session-index/read-counters.js must be covered by session-cache");
});

test("GIVEN session-cache WHEN checking documented src/main/app/main-loop-monitor.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/session-cache.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/app/main-loop-monitor.js"), "src/main/app/main-loop-monitor.js must be covered by session-cache");
});

test("GIVEN schedule-runner WHEN checking documented src/main/shared/normalize-project-path.js THEN ownership is declared", () => {
  const doc = ".ai/contexts/schedule-runner.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("src/main/shared/normalize-project-path.js"), "src/main/shared/normalize-project-path.js must be covered by schedule-runner");
});

test("GIVEN session-state WHEN checking documented public/index.html THEN ownership is declared", () => {
  const doc = ".ai/contexts/session-state.md";
  const result = checkDocs({ files: [], labels: [], trackedFiles: realFiles, documents: { [doc]: realDocuments[doc] } });
  assert.ok(!result.uncovered.includes("public/index.html"), "public/index.html must be covered by session-state");
});

test('GIVEN replay dd7afe72 WHEN checking current owners THEN its documentation is accepted', () => {
  const files = [".ai/contexts/app-dialogs.md",".ai/contexts/window-frame.md","CHANGELOG.md","docs/background-agents.md","docs/session-restore.md","public/app.js","public/file-panel.js","test/dom-file-panel-unsaved-guard.test.js","test/dom-ui-notice-log.test.js"];
  const result = checkDocs({ files, labels: [], documents: realDocuments, trackedFiles: realFiles });
  assert.equal(result.ok, true, result.message);
});

test('GIVEN replay 3f382b5f WHEN checking current owners THEN its documentation is accepted', () => {
  const files = [".ai/contexts/app-dialogs.md",".ai/contexts/bg-agents.md","CHANGELOG.md","public/app.js","public/resume-guard.js","test/attach-resume-wording.test.js","test/detach-undo.test.js","test/resume-guard-live.test.js","test/schedule-live-resume.test.js","test/send-to-background-renderer.test.js"];
  const result = checkDocs({ files, labels: [], documents: realDocuments, trackedFiles: realFiles });
  assert.equal(result.ok, true, result.message);
});

for (const stamp of ['abcdef0 2026-11-29', 'ABCDEF01'.repeat(5) + ' 2026-01-02']) {
  test('GIVEN valid verified stamp ' + stamp + ' WHEN validating THEN it is accepted without resolving git', () => {
    const result = checkDocs({ files: [], labels: [], trackedFiles: ['main.js'],
      documents: { 'docs/stamped.md': '---\ncovers: ["main.js"]\nverified: ' + stamp + '\n---\n# Doc' } });
    assert.equal(result.ok, true, result.message);
  });
}

for (const value of ['null', 'true', '123', '[]', '{}', '""', '"abcdef 2026-11-29"',
  '"' + 'a'.repeat(41) + ' 2026-11-29"', '"ghijklm 2026-11-29"', '"abcdef0 2026-1-29"',
  '"abcdef0  2026-11-29"', '"abcdef0\\t2026-11-29"', '"abcdef0 2026-11-29 extra"', '" abcdef0 2026-11-29"', '"abcdef0 2026-11-29\\n"']) {
  test('GIVEN malformed verified ' + value + ' WHEN validating THEN the doc and stamp reason are reported', () => {
    const result = checkDocs({ files: [], labels: [], trackedFiles: ['main.js'],
      documents: { 'docs/stamped.md': '---\ncovers: ["main.js"]\nverified: ' + value + '\n---\n# Doc' } });
    assert.equal(result.ok, false);
    assert.match(result.message, /docs\/stamped\.md: verified must be a string/);
  });
}

test('GIVEN a valid verified stamp WHEN another unknown key is present THEN it is still rejected', () => {
  const result = checkDocs({ files: [], labels: [], trackedFiles: ['main.js'],
    documents: { 'docs/stamped.md': '---\ncovers: ["main.js"]\nverified: abcdef0 2026-11-29\nother: true\n---\n# Doc' } });
  assert.equal(result.ok, false);
  assert.match(result.message, /docs\/stamped\.md:.*only covers.*verified/);
});

test('GIVEN a stamp-only edit WHEN covered code changes THEN the DoD gate still requires a body change', () => {
  const doc = 'docs/terminal.md';
  const previousDocuments = { [doc]: TERMINAL_DOC.replace('covers:', 'verified: abcdef0 2026-11-28\ncovers:') };
  const documents = { [doc]: previousDocuments[doc].replace('abcdef0 2026-11-28', '1234567 2026-11-29') };
  const options = { files: ['public/terminal.js', doc], trackedFiles: ['public/terminal.js', doc], documents, previousDocuments };
  const result = runCli([...REFS, '--labels', '[]'], options);
  assert.equal(result.code, 1);
  assert.match(result.output, /This PR changes the app without documentation/);
  assert.doesNotMatch(result.output, /front matter must/);
  assert.equal(runCli([...REFS, '--labels', '[]'], { ...options, documents: { [doc]: documents[doc] + '\nCorrected behavior.' } }).code, 0);
});

const ownerDoc = body => '---\ncovers: ["public/terminal.js"]\n---\n' + body;
const movementCases = [
  { name: 'reorder and repeat deleted lines', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc('Section B\nSection A\nSection A') }, ok: false },
  { name: 'rewrap deleted words onto a new line', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc('Section A Section B') }, ok: true },
  { name: 'split A+B into A and B', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/a.md': ownerDoc('Section A'), 'docs/b.md': ownerDoc('Section B') }, ok: false },
  { name: 'merge A and B into A+B', before: { 'docs/a.md': ownerDoc('Section A'), 'docs/b.md': ownerDoc('Section B') },
    after: { 'docs/new.md': ownerDoc('Section A\nSection B') }, ok: false },
  { name: 'move with one new visible line', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc('Section A\nSection B\nNew behavior.') }, ok: true },
  { name: 'brand-new doc without deletions', before: {}, after: { 'docs/new.md': ownerDoc('New behavior.') }, ok: true },
  { name: 'split with blank-only lines', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc('Section A\n \t\n') }, ok: false },
  { name: 'split with whitespace-only line differences', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc(' S e c t i o n\tA\u00a0\n') }, ok: false },
  { name: 'split with control and format characters', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc('Section\0 A\u200b\u0007\n\u200b\0') }, ok: false },
  { name: 'move with a line reused from a deleted non-owner',
    before: { 'docs/old.md': ownerDoc('Section A'), 'docs/unrelated.md': '# Unrelated\nBorrowed behavior.' },
    after: { 'docs/new.md': ownerDoc('Section A\nBorrowed behavior.') }, ok: false },
  { name: 'new doc with only invisible body lines', before: {}, after: { 'docs/new.md': ownerDoc('\n \t\u200b\0\n') }, ok: false },
  { name: 'move with metadata-only new lines', before: { 'docs/old.md': ownerDoc('Section A\nSection B') },
    after: { 'docs/new.md': ownerDoc('Section A').replace('covers:', '# New metadata\ncovers:') }, ok: false },
  { name: 'new line matching deleted front matter only', before: { 'docs/old.md': ownerDoc('Section A').replace('covers:', '# Metadata\ncovers:') },
    after: { 'docs/new.md': ownerDoc('Section A\n# Metadata') }, ok: true },
  { name: 'move with a line reused from a retained non-owner',
    before: { 'docs/old.md': ownerDoc('Section A'), 'docs/unrelated.md': 'Borrowed behavior.' },
    after: { 'docs/new.md': ownerDoc('Section A\nBorrowed behavior.'), 'docs/unrelated.md': 'Borrowed behavior.' }, ok: true },
];

for (const { name, before, after, ok } of movementCases) {
  for (const boundary of ['checkDocs', 'CLI']) {
    test('GIVEN unpaired docs WHEN ' + name + ' THEN ' + boundary + ' applies visible-line novelty', () => {
      for (const app of ['public/terminal.js', 'main.js', 'new-service.js']) {
        const files = [app, ...new Set([...Object.keys(before), ...Object.keys(after)])];
        const trackedFiles = [...new Set([app, 'public/terminal.js', ...Object.keys(after)])];
        if (boundary === 'checkDocs') {
          const result = checkDocs({ files, labels: [], trackedFiles, documents: after, previousDocuments: before });
          assert.equal(result.ok, ok, name + ': ' + app);
        } else {
          const renames = [
            ...Object.keys(before).filter(doc => !Object.hasOwn(after, doc)).map(doc => ['D', doc]),
            ...Object.keys(after).map(doc => [Object.hasOwn(before, doc) ? 'M' : 'A', doc]),
          ];
          const cli = runCli([...REFS, '--labels', '[]'], { files, trackedFiles, headDocuments: after, previousDocuments: before, renames });
          assert.equal(cli.code, ok ? 0 : 1, name + ': CLI ' + app + '\n' + cli.output);
        }
      }
    });
  }
}

test('GIVEN an R-status doc WHEN removing or borrowing lines THEN the previous-body comparison is preserved', () => {
  const before = ownerDoc('Section A\nSection B');
  const options = { files: ['public/terminal.js', 'docs/old.md', 'docs/new.md', 'docs/unrelated.md'],
    trackedFiles: ['public/terminal.js', 'docs/new.md'],
    previousDocuments: { 'docs/old.md': before, 'docs/unrelated.md': 'Borrowed behavior.' },
    renames: [['R090', 'docs/old.md', 'docs/new.md']] };
  for (const [after, expected] of [[before, 1], [ownerDoc('Section A'), 0], [before + '\nBorrowed behavior.', 0]]) {
    const result = runCli([...REFS, '--labels', '[]'], { ...options, headDocuments: { 'docs/new.md': after } });
    assert.equal(result.code, expected, 'R status must compare with its previous body: ' + after);
    assert.ok(result.calls.some(call => call.argv.join(' ') === 'show merge-base-sha:docs/old.md'));
  }
});
