'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const yaml = require('js-yaml');

const workflowPath = path.join(__dirname, '..', '.github', 'workflows', 'build.yml');
const workflow = yaml.load(fs.readFileSync(workflowPath, 'utf8'));
const nonMac = [
  { os: 'windows-2022', platform: 'win' },
  { os: 'ubuntu-latest', platform: 'linux', arch: 'x64' },
  { os: 'ubuntu-24.04-arm', platform: 'linux', arch: 'arm64' },
];

function evaluate(value, eventName, ref = 'refs/tags/v1.0.0', headRef = '', extra = {}, context = {}) {
  const expression = value.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/);
  return vm.runInNewContext(expression[1], {
    github: { event_name: eventName, ref, head_ref: headRef, workflow: 'Workflow', ...extra },
    fromJSON: JSON.parse,
    inputs: { mac_runner: 'none' },
    needs: { 'release-tag': { result: 'success' }, build: { result: 'success' } },
    cancelled: () => false,
    ...context,
    format: (template, ...args) => template.replace(/\{\{|\}\}|\{(\d+)\}/g, (match, i) => i === undefined ? match[0] : args[i]),
    startsWith: (value, prefix) => value.startsWith(prefix),
  }, { filename: workflowPath, timeout: 1000 });
}

function matrixFor(eventName, ref) {
  return evaluate(workflow.jobs.build.strategy.matrix.include, eventName, ref);
}

test('Linux pacman artifacts keep distinct architecture names when release downloads merge', () => {
  const { build, version } = require('../package.json');
  const { expandMacro } = require('app-builder-lib/out/util/macroExpander');
  const { Arch, getArtifactArchName } = require('builder-util/out/arch');
  const names = matrixFor('push').filter(({ platform }) => platform === 'linux').map(({ arch }) =>
    expandMacro(build.pacman.artifactName, getArtifactArchName(Arch[arch], 'pacman'), { version }, { ext: 'pacman' }));
  assert.equal(new Set(names).size, 2, 'merged release must retain both Linux pacman packages');
  assert.deepEqual(names, [
    `switchboard-doctly-${version}-x64.pacman`,
    `switchboard-doctly-${version}-aarch64.pacman`,
  ]);
  assert.ok(build.linux.target.includes('pacman'));
  assert.equal(build.pacman.packageName, 'switchboard-doctly');
  const upload = workflow.jobs.build.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.ok(upload.with.path.split(/\r?\n/).includes('dist/*.pacman'));
  const download = workflow.jobs.publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with['merge-multiple'], true);
});

test('pull requests build exactly Windows and both Linux architectures', () => {
  assert.deepEqual(matrixFor('pull_request'), nonMac);
});

test('tag pushes also build macOS on the existing runner', () => {
  assert.deepEqual(matrixFor('push'), [
    { os: 'macos-15-intel', platform: 'mac' }, ...nonMac,
  ]);
  assert.equal(workflow.jobs.build['runs-on'], '${{ matrix.os }}');
  assert.equal(workflow.jobs.build.if, undefined, 'tag builds cannot skip macOS');
});

test('dispatch builds the PR matrix even when dispatched on a tag ref', () => {
  for (const ref of ['refs/heads/main', 'refs/tags/v1.0.0']) {
    assert.deepEqual(matrixFor('workflow_dispatch', ref), nonMac);
  }
  assert.deepEqual(matrixFor('push', 'refs/heads/main'), nonMac);
});

test('macOS has a finite job timeout of at most 60 minutes', () => {
  assert.ok(matrixFor('push').some(({ platform }) => platform === 'mac'));
  const timeout = workflow.jobs.build['timeout-minutes'];
  assert.ok(Number.isInteger(timeout) && timeout > 0 && timeout <= 60,
    'macOS build job must have timeout-minutes between 1 and 60');
});

test('publish waits for builds but permits a missing mac build only after a successful tag check', () => {
  const { publish } = workflow.jobs;
  assert.deepEqual(publish.needs, ['build', 'release-tag']);
  assert.ok(publish.if.includes('!cancelled()'), 'publish must override the implicit success gate');
  for (const result of ['success', 'failure', 'cancelled', 'skipped']) {
    for (const tagResult of ['success', 'failure', 'cancelled', 'skipped']) {
      for (const cancelled of [false, true]) {
        assert.equal(evaluate(publish.if, 'push', 'refs/tags/v1.0.0', '', {}, {
          needs: { build: { result }, 'release-tag': { result: tagResult } }, cancelled: () => cancelled,
        }), !cancelled && tagResult === 'success', result + ': ' + tagResult);
      }
    }
  }
  assert.equal(workflow.jobs['release-tag'].if, "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
});

test('artifact validation is the first step after download and precedes release writes', () => {
  const steps = workflow.jobs.publish.steps;
  const download = steps.findIndex(step => step.uses?.startsWith('actions/download-artifact@'));
  const gate = steps[download + 1];
  assert.equal(gate.id, 'assets', 'downloaded artifacts must be gated before release creation');
  assert.equal(gate.run, 'node scripts/check-release-assets.js');
  assert.equal(gate.if, undefined);
  assert.ok(steps.findIndex(step => step.name === 'Create GitHub release') > download + 1);
});

test('notes disclose omitted macOS after the changelog and before the compare link', () => {
  const step = workflow.jobs.publish.steps.find(step => step.name === 'Fill in release notes');
  assert.equal(step.env.MACOS_INCLUDED, '${{ steps.assets.outputs.macos }}');
  assert.ok(step.run.includes('if [ "$MACOS_INCLUDED" = "false" ]; then'));
  const sentence = step.run.indexOf('macOS is not part of this release.');
  assert.ok(sentence > step.run.indexOf('node scripts/changelog-section.js'));
  assert.ok(sentence < step.run.indexOf('**Full changelog**'));
});

test('dispatch can add each selected mac runner while tags use macos-15-intel', () => {
  const input = workflow.on.workflow_dispatch?.inputs?.mac_runner;
  assert.ok(input, 'dispatch must expose mac_runner');
  assert.equal(input.type, 'choice');
  assert.equal(input.default, 'none');
  assert.deepEqual(input.options, ['none', 'macos-15', 'macos-15-intel', 'macos-14']);
  for (const runner of input.options) {
    for (const ref of ['refs/heads/main', 'refs/tags/v1.0.0']) {
      const context = { inputs: { mac_runner: runner } };
      assert.deepEqual(evaluate(workflow.jobs.build.strategy.matrix.include, 'workflow_dispatch', ref, '', {}, context),
        runner === 'none' ? nonMac : [{ os: runner, platform: 'mac' }, ...nonMac]);
      assert.equal(evaluate(workflow.jobs.publish.if, 'workflow_dispatch', ref, '', {}, context), false);
    }
    assert.deepEqual(evaluate(workflow.jobs.build.strategy.matrix.include, 'push', 'refs/tags/v1.0.0', '', {},
      { inputs: { mac_runner: runner } }), [{ os: 'macos-15-intel', platform: 'mac' }, ...nonMac]);
  }
  const { build } = require('../package.json');
  assert.deepEqual(build.mac.target, [
    { target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] },
  ]);
});

test('a final release compares its notes with the previous final, a beta with the previous tag', () => {
  const notes = workflow.jobs.publish.steps.find(step => step.name === 'Fill in release notes').run;
  assert.match(notes, /\*-\*\) PREV_TAG="\$\(git describe --tags --abbrev=0 "\$\{TAG\}\^"/);
  assert.match(notes, /\*\) PREV_TAG="\$\(git describe --tags --abbrev=0 --exclude '\*-\*' "\$\{TAG\}\^"/);
});

test('dispatch never publishes, including on a tag ref', () => {
  const condition = workflow.jobs.publish.if.startsWith('${{') ? workflow.jobs.publish.if : '${{ ' + workflow.jobs.publish.if + ' }}';
  for (const event of ['workflow_dispatch', 'pull_request', 'push']) {
    for (const ref of ['refs/heads/main', 'refs/tags/v1.0.0']) {
      assert.equal(evaluate(condition, event, ref), event === 'push' && ref.startsWith('refs/tags/v'), `${event}: ${ref}`);
    }
  }
});

test('build failures remain failures on PRs and tags', () => {
  assert.equal(workflow.jobs.build.strategy['fail-fast'], false);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job['continue-on-error'], undefined, name);
    for (const step of job.steps) {
      assert.equal(step['continue-on-error'], undefined, `${name}: ${step.name || step.uses}`);
    }
  }
});

test('the workflow runs on PRs to main and release branches and on version tags', () => {
  assert.deepEqual(workflow.on, {
    push: { tags: ['v*'] }, workflow_dispatch: workflow.on.workflow_dispatch,
    pull_request: { branches: ['main', 'release/*'], paths: [
      'package.json', 'package-lock.json', 'postinstall.js', 'scripts/**',
      '.github/workflows/build.yml', 'build/**',
    ] },
  });
});

const testWorkflow = yaml.load(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'test.yml'), 'utf8'));
const workflows = { Build: workflow, Test: testWorkflow };

test('every artifact has explicit retention for its workflow and event', () => {
  for (const [name, config] of Object.entries(workflows)) {
    const uploads = Object.values(config.jobs).flatMap(job => job.steps).filter(step => step.uses?.startsWith('actions/upload-artifact@'));
    assert.ok(uploads.length, name);
    const [prDays, otherDays] = name === 'Build' ? [1, 5] : [3, 14];
    for (const step of uploads) {
      assert.equal(step.with['retention-days'], "${{ github.event_name == 'pull_request' && " + prDays + ' || ' + otherDays + ' }}', name);
      for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
        assert.equal(evaluate(step.with['retention-days'], event), event === 'pull_request' ? prDays : otherDays);
      }
    }
  }
});

test('both workflows group PRs by number and give every other run its own group', () => {
  for (const [name, config] of Object.entries(workflows)) {
    assert.deepEqual(config.concurrency, {
      group: "${{ github.workflow }}-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.run_id }}",
      'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
    }, name);
    const group = (event, extra) => config.concurrency.group.replace(/\$\{\{([\s\S]*?)\}\}/g,
      (_, body) => evaluate('${{' + body + '}}', event, 'refs/heads/main', 'same-branch', extra));
    const fork = (number) => ({ event: { pull_request: { number } }, run_id: 1 });
    assert.equal(group('pull_request', fork(7)), 'Workflow-pr-7', name);
    assert.equal(group('pull_request', fork(7)), group('pull_request', { ...fork(7), run_id: 2 }), name);
    assert.notEqual(group('pull_request', fork(7)), group('pull_request', fork(8)), `${name}: same head branch name`);
    for (const event of ['push', 'workflow_dispatch']) {
      assert.notEqual(group(event, { run_id: 1 }), group(event, { run_id: 2 }), `${name}: ${event}`);
      assert.equal(group(event, { run_id: 5 }), 'Workflow-5', name);
    }
    for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
      assert.equal(evaluate(config.concurrency['cancel-in-progress'], event), event === 'pull_request', name);
    }
  }
});

test('jobs have bounded timeouts with the full packaging budget retained', () => {
  for (const [name, config] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(config.jobs)) {
      assert.equal(job['timeout-minutes'], id === 'build' ? 60 : id === 'test' ? 25 : 10, `${name}: ${id}`);
    }
  }
});

test('Test uses three PR cells and two main-push cells with stable context names', () => {
  const cells = [
    { 'node-version': 22, os: 'ubuntu-latest' },
    { 'node-version': 22, os: 'windows-2022' },
  ];
  const matrix = testWorkflow.jobs.test.strategy.matrix;
  assert.deepEqual(Object.keys(matrix), ['include']);
  assert.equal(typeof matrix.include, 'string');
  assert.deepEqual(evaluate(matrix.include, 'pull_request'), [{ 'node-version': 20, os: 'ubuntu-latest' }, ...cells]);
  assert.deepEqual(evaluate(matrix.include, 'push'), cells);
  for (const event of ['pull_request', 'push']) {
    for (const cell of evaluate(matrix.include, event)) {
      assert.deepEqual(Object.keys(cell), ['node-version', 'os'], `${event}: ${JSON.stringify(cell)}`);
    }
  }
  assert.equal(testWorkflow.jobs.test.name, undefined);
  assert.equal(testWorkflow.jobs.test['runs-on'], '${{ matrix.os }}');
});

test('Test runs on main and release branches and keeps real-bwrap, patch coverage, lint and e2e conditions', () => {
  assert.deepEqual(testWorkflow.on, { pull_request: { branches: ['main', 'release/*'] }, push: { branches: ['main', 'release/*'] } });
  for (const id of ['lint', 'e2e', 'test']) assert.equal(testWorkflow.jobs[id].if, '${{ !cancelled() }}', id);
  assert.equal(testWorkflow.jobs.changelog.if, "github.event_name == 'pull_request'");
  const steps = testWorkflow.jobs.test.steps;
  const bwrap = steps.find(step => step.name === 'Enable the real-sandbox tests');
  assert.equal(bwrap.if, "needs.changes.outputs.code != 'false' && (runner.os == 'Linux')");
  assert.match(bwrap.run, /SWITCHBOARD_REQUIRE_REAL_BWRAP=1/);
  assert.equal(steps.find(step => step.name?.startsWith('Patch coverage gate')).if,
    "needs.changes.outputs.code != 'false' && (matrix.node-version == 22 && matrix.os == 'ubuntu-latest' && github.event_name == 'pull_request')");
  assert.equal(steps.find(step => step.run === 'npm run coverage').if, "needs.changes.outputs.code != 'false' && (runner.os == 'Linux')");
  assert.equal(testWorkflow.jobs.e2e.steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).if, "needs.changes.outputs.code != 'false' && (failure())");
});

test('Windows runs platform-only without coverage and Linux retains coverage', () => {
  const steps = testWorkflow.jobs.test.steps;
  const windows = steps.find(step => step.run === 'node scripts/run-tests.js --platform-only');
  assert.ok(windows, 'Windows must have its own platform-only test step');
  assert.equal(windows.run, 'node scripts/run-tests.js --platform-only');
  const linux = steps.find(step => step.name === 'Run tests with coverage');
  assert.equal(linux.if, "needs.changes.outputs.code != 'false' && (runner.os == 'Linux')");
  assert.equal(linux.run, 'npm run coverage');
  assert.equal(testWorkflow.jobs.test.name, undefined);
});

test('every matrix OS and a future OS run exactly one test step', () => {
  const steps = testWorkflow.jobs.test.steps.filter(step =>
    step.run === 'npm run coverage' || step.run === 'node scripts/run-tests.js --platform-only');
  assert.equal(steps.length, 2);
  const runnerOs = os => os.startsWith('ubuntu-') ? 'Linux' : os.startsWith('windows-') ? 'Windows' : 'macOS';
  for (const event of ['pull_request', 'push', 'workflow_dispatch']) {
    const operatingSystems = evaluate(testWorkflow.jobs.test.strategy.matrix.include, event).map(cell => runnerOs(cell.os));
    for (const os of [...operatingSystems, 'macOS', 'FutureOS']) {
      const matched = steps.filter(step => vm.runInNewContext(step.if, { runner: { os }, needs: { changes: { outputs: { code: 'true' } } } }, { filename: workflowPath, timeout: 1000 }));
      assert.equal(matched.length, 1, `${event}: ${os} must run exactly one test step`);
      assert.equal(matched[0].run, os === 'Linux' ? 'npm run coverage' : 'node scripts/run-tests.js --platform-only');
    }
  }
});

const codeGuard = "needs.changes.outputs.code != 'false'";

test('changes classifies full-history checkouts and defaults to code on operational errors', () => {
  const job = testWorkflow.jobs.changes;
  assert.ok(job, 'Test must have a changes job');
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job.if, undefined);
  assert.equal(job.outputs.code, "${{ steps.classify.outputs.code || 'true' }}");
  const checkout = job.steps[0];
  assert.equal(checkout.uses, 'actions/checkout@v4');
  assert.equal(checkout.with['fetch-depth'], 0);
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(checkout['continue-on-error'], true);
  const classify = job.steps.find(step => step.id === 'classify');
  assert.ok(classify, 'changes publishes the classifier result');
  assert.equal(classify.if, 'always()');
  assert.equal(classify.shell, 'bash');
  assert.ok(classify.run.includes('node scripts/ci-changes.js'));
});

for (const id of ['test', 'e2e', 'lint', 'deadcode']) {
  test(id + ' starts with its existing name and gates every step after checkout', () => {
    const job = testWorkflow.jobs[id];
    assert.equal(job.needs, 'changes', id + ' waits for classification');
    assert.equal(job.if, '${{ !cancelled() }}', id + ' must start even when changes fails');
    for (const cancelled of [false, true]) {
      assert.equal(vm.runInNewContext(job.if.slice(3, -2), { cancelled: () => cancelled }, { filename: workflowPath }), !cancelled);
    }
    assert.equal(job.name, undefined);
    assert.equal(job['continue-on-error'], undefined);
    assert.equal(job.steps[0].uses, 'actions/checkout@v4');
    assert.equal(job.steps[0].if, undefined);
    for (const step of job.steps.slice(1)) {
      const label = id + ': ' + (step.name || step.uses);
      assert.ok(step.if?.startsWith(codeGuard), label + ' has the code guard');
      assert.equal(step['continue-on-error'], undefined, label);
      for (const code of ['false', 'true', '', undefined]) {
        for (const os of ['Linux', 'Windows']) {
          const context = {
            needs: { changes: { outputs: { code } } }, runner: { os },
            matrix: { 'node-version': 22, os: 'ubuntu-latest' },
            github: { event_name: 'pull_request' }, failure: () => true,
          };
          const condition = step.if.replaceAll('matrix.node-version', 'matrix["node-version"]');
          const actual = vm.runInNewContext(condition, context, { filename: workflowPath });
          const prior = condition.slice(codeGuard.length).replace(/^ && /, '') || 'true';
          const expected = code !== 'false' && vm.runInNewContext(prior, context, { filename: workflowPath });
          assert.equal(actual, expected, label + ': ' + code + '/' + os);
        }
      }
    }
  });
}

test('light jobs run independently without docs-only guards or artifact downloads', () => {
  for (const id of ['changelog', 'docs-refs', 'docs']) {
    const job = testWorkflow.jobs[id];
    assert.equal(job.needs, undefined, id);
    assert.equal(job.if, id === 'docs-refs' ? undefined : "github.event_name == 'pull_request'");
    for (const step of job.steps) assert.equal(step.if, undefined, id + ': ' + (step.name || step.uses));
  }
  for (const job of Object.values(testWorkflow.jobs)) {
    for (const step of job.steps) assert.ok(!step.uses?.startsWith('actions/download-artifact@'));
  }
});


function classifier() {
  return require('../scripts/ci-changes.js');
}

test('docs-only requires a nonempty list wholly inside docs/ or .ai/', () => {
  const { isDocsOnly } = classifier();
  for (const files of [['docs/guide.md'], ['.ai/shared-guidelines.md'], ['docs/a\nb.md', '.ai/contexts/build-release.md']]) {
    assert.equal(isDocsOnly(files), true, JSON.stringify(files));
  }
  for (const files of [[], null, [''], ['docs/guide.md', 'CHANGELOG.md'], ['README.md'], ['AGENTS.md'], ['CLAUDE.md'],
    ['main.js'], ['test/example.test.js'], ['.github/workflows/test.yml'], ['docs-old/a'], ['xai/a'], ['nested/docs/a']]) {
    assert.equal(isDocsOnly(files), false, JSON.stringify(files));
  }
});

test('PR classification skips only a complete docs diff and otherwise fails safe', () => {
  const { hasCodeChanges } = classifier();
  for (const diff of ['docs/a\0', '.ai/a\0', 'docs/a\nb\0.ai/c\0']) {
    assert.equal(hasCodeChanges('pull_request', 'release/0.1', (_, args) => {
      if (args[0] === 'grep') throw Object.assign(new Error('no match'), { status: 1 });
      return diff;
    }), false, JSON.stringify(diff));
  }
  for (const diff of ['', 'docs/a', 'docs/a\0\0', null, 'docs/a\0main.js\0', 'CHANGELOG.md\0']) {
    assert.equal(hasCodeChanges('pull_request', 'main', () => diff), true, JSON.stringify(diff));
  }
  assert.equal(hasCodeChanges('pull_request', 'main', () => { throw new Error('git diff failed'); }), true);
  let calls = 0;
  const readDiff = () => { calls++; return 'docs/a\0'; };
  for (const event of ['push', 'workflow_dispatch', '', undefined]) {
    assert.equal(hasCodeChanges(event, 'main', readDiff), true, event);
  }
  assert.equal(hasCodeChanges('pull_request', '', readDiff), true);
  assert.equal(calls, 0, 'non-PR events and missing bases must not diff');
});

function runClassifierCli(diff, event = 'pull_request', base = 'release/0.1') {
  const filename = path.join(__dirname, '..', 'scripts', 'ci-changes.js');
  const calls = [];
  const output = [];
  const module = { exports: {} };
  const fakeRequire = id => {
    assert.equal(id, 'node:child_process');
    return { execFileSync: (...args) => {
      calls.push(args);
      if (args[1][0] === 'grep') throw Object.assign(new Error('no match'), { status: 1 });
      if (diff instanceof Error) throw diff;
      return diff;
    } };
  };
  fakeRequire.main = module;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, require: fakeRequire, process: { env: { GITHUB_EVENT_NAME: event, GITHUB_BASE_REF: base } },
    console: { log: value => output.push(String(value)) },
  }, { filename });
  return { calls, output };
}

test('the CLI diffs the base merge-point with NUL paths and both sides of renames', () => {
  const { calls, output } = runClassifierCli('docs/a\0.ai/b\0');
  assert.deepEqual(output, ['false']);
  assert.equal(calls.filter(([, args]) => args[0] === 'diff').length, 1);
  assert.equal(calls[0][0], 'git');
  assert.deepEqual(Array.from(calls[0][1]), ['diff', '--name-only', '--no-renames', '-z', 'origin/release/0.1...HEAD', '--']);
  assert.equal(calls[0][2].encoding, 'utf8');
  assert.ok(calls[0][2].timeout > 0);
});

test('the CLI emits true for git errors, empty diffs and every non-PR event', () => {
  for (const diff of [new Error('missing base ref'), '', 'docs/a\0src/code.js\0']) {
    assert.deepEqual(runClassifierCli(diff).output, ['true']);
  }
  for (const event of ['push', 'workflow_dispatch', undefined]) {
    const result = runClassifierCli('docs/a\0', event === undefined ? '' : event);
    assert.deepEqual(result.output, ['true']);
    assert.equal(result.calls.length, 0);
  }
});

test('the workflow wrapper defaults to true for failed or malformed classifier output', () => {
  assert.ok(testWorkflow.jobs.changes, 'Test must have a changes job');
  const script = testWorkflow.jobs.changes.steps.find(step => step.id === 'classify').run;
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-changes-'));
  const output = path.join(folder, 'output');
  try {
    for (const [body, expected] of [
      ["printf 'false\\n'", 'false'], ["printf 'true\\n'", 'true'], ['return 1', 'true'],
      ["printf 'false\\n'; return 1", 'true'], ["printf 'unexpected\\n'", 'true'], ['return 0', 'true'],
    ]) {
      fs.writeFileSync(output, '');
      const result = spawnSync(process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash',
        ['-e', '-o', 'pipefail', '-c', 'node() { ' + body + '; };\n' + script], {
          encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output }, timeout: 10000,
        });
      assert.equal(result.status, 0, result.stderr || String(result.error));
      assert.equal(fs.readFileSync(output, 'utf8'), 'code=' + expected + '\n', body);
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('docs referenced by tests require heavy checks for full and split paths', () => {
  const { hasCodeChanges } = classifier();
  for (const [doc, reference] of [
    ['docs/settings.md', 'docs/settings.md'],
    ['.ai/contexts/ipc-bridge.md', 'ipc-bridge.md'],
  ]) {
    const lookups = [];
    const git = (_, args) => {
      if (args[0] === 'diff') return doc + '\0';
      lookups.push(args);
      if (args.some((arg, i) => arg === '-e' && args[i + 1] === reference)) return 'test/consumer.test.js\0';
      throw Object.assign(new Error('no match'), { status: 1 });
    };
    assert.equal(hasCodeChanges('pull_request', 'main', git), true, doc + ' is consumed by a test');
    assert.equal(lookups.length, 1);
    assert.equal(lookups[0][0], 'grep');
    assert.equal(lookups[0].at(-1), 'test/');
    assert.ok(lookups[0].includes('-F'));
  }
});

test('unreferenced docs skip heavy checks but grep failures require them', () => {
  const { hasCodeChanges } = classifier();
  for (const failure of [null, Object.assign(new Error('no match'), { status: 1 }),
    Object.assign(new Error('fatal grep'), { status: 2 }), new Error('timeout')]) {
    const git = (_, args) => {
      if (args[0] === 'diff') return 'docs/unreferenced.md\0';
      if (failure) throw failure;
      return '';
    };
    assert.equal(hasCodeChanges('pull_request', 'main', git), failure !== null && failure.status !== 1,
      failure?.message || 'empty grep output');
  }
});

test('real test references keep settings and IPC documentation in heavy CI', () => {
  const { hasCodeChanges } = classifier();
  const { execFileSync } = require('node:child_process');
  for (const doc of ['docs/settings.md', '.ai/contexts/ipc-bridge.md']) {
    const git = (command, args, options) => args[0] === 'diff' ? doc + '\0' :
      execFileSync(command, args, { ...options, cwd: path.join(__dirname, '..') });
    assert.equal(hasCodeChanges('pull_request', 'main', git), true, doc);
  }
});
