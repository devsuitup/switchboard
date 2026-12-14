'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { extractFunction } = require('./app-source');
const { setupSidebarDom } = require('./dom-setup');
const { setup } = require('./continuations-harness');
const bg = require('../src/main/bg-agents/bg-agents');
const ipc = require('../src/main/bg-agents/bg-agents-ipc');
const { projectOperationGate } = require('../src/main/shared/project-operation-gate');
const { encodeProjectPath } = require('../encode-project-path');
const ID = 'e1bec713';
const SID = 'e1bec713-31d9-4d7e-af2c-3bbecd4ffaf5';
const OLD = '01f5f829-1111-4111-8111-111111111111';
const FLAGS = ['--name', 'harness-dev', '--permission-mode', 'auto', '--model', 'claude-opus-5-5'];

function fixture(t, { missing = false, indexed = false, message = 'job not found: ' + ID, code = 1 } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-1454-')));
  const jobsDir = path.join(dir, 'jobs');
  const cwd = path.join(dir, 'project');
  const transcript = path.join(dir, '.claude', 'projects', encodeProjectPath(cwd), SID + '.jsonl');
  fs.mkdirSync(path.join(jobsDir, ID), { recursive: true });
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  if (!missing) fs.writeFileSync(transcript, '{}\n');
  const file = path.join(jobsDir, ID, 'state.json');
  const raw = { id: ID, state: 'failed', sessionId: SID, resumeSessionId: OLD, cwd,
    name: 'harness-dev (2)', respawnFlags: [...FLAGS, '--reply-on-resume', 'old reply', '--resume', OLD, '--fork-session', '--session-id', OLD, '--agent', 'old-agent'],
    ...(indexed ? {} : { linkScanPath: transcript }) };
  const write = () => fs.writeFileSync(file, JSON.stringify(raw));
  write();
  const calls = [], descriptors = [], activeSessions = new Map(), handlers = new Map();
  const cliSessionState = { readAllDescriptors: () => descriptors, ensureWatching() {}, onDescriptorsChanged: () => () => {},
    liveElsewhereChecked: async () => ({ known: true, live: descriptors[0] || null }) };
  bg.init({ jobsDir, homeDir: dir, cliSessionState, resolveProjectRoots: async () => null,
    resolveTranscriptPath: () => null,
    runClaude: async (argv, opts) => {
      calls.push({ argv, opts });
      if (argv[0] === 'agents') return { code: 0, stdout: '[]', stderr: '' };
      if (argv[0] === '--bg') return { code: 0, stdout: 'Started background job abcdef12', stderr: '' };
      return { code, stdout: '', stderr: message };
    } });
  bg.start();
  const ports = ipc.init({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, bgAgents: bg,
    cliSessionState, activeSessions, getMainWindow: () => null, log: { warn() {} }, getSetting: () => ({}) });
  t.after(() => { ports(); bg.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const verb = (action, id = ID) => handlers.get('bg-agent-verb')(null, action, id);
  return { dir, cwd, transcript, file, raw, write, calls, descriptors, activeSessions, verb };
}

for (const indexed of [false, true]) test('1454 lost job offers its own transcript and resumes with safe flags, project lookup=' + indexed, async t => {
  const f = fixture(t, { indexed });
  const result = await f.verb('respawn');
  assert.deepEqual(result.resume, { sessionId: SID, cwd: f.cwd }, 'lost job must offer its own transcript');
  assert.equal(result.code, 'job-not-found');
  const resumed = await f.verb('resume-background');
  assert.equal(resumed.ok, true, resumed.error);
  assert.equal(resumed.id, 'abcdef12');
  const launch = f.calls.find(call => call.argv[0] === '--bg');
  assert.deepEqual(launch.argv, ['--bg', '--resume', SID, ...FLAGS]);
  assert.equal(launch.opts.cwd, f.cwd);
  assert.equal(launch.opts.env.LC_ALL, 'C');
  await f.verb('resume-background');
  assert.equal(f.calls.filter(call => call.argv[0] === '--bg').length, 1, 'repeated requests cannot duplicate the launch');
});

test('1454 missing transcript has no resume offer and explains why', async t => {
  const f = fixture(t, { missing: true });
  const result = await f.verb('respawn');
  assert.match(result.error, /transcript.*(?:missing|does not exist)/i);
  assert.equal(result.resume, undefined);
  assert.equal((await f.verb('resume-background')).ok, false);
  assert.equal(f.calls.some(call => call.argv[0] === '--bg'), false);
});

for (const change of ['transcript', 'cwd', 'session', 'live', 'gate']) test('1454 resume rechecks ' + change + ' before launch', async t => {
  const f = fixture(t);
  assert.ok((await f.verb('respawn')).resume, 'recovery must first be offered');
  let hold;
  if (change === 'transcript') fs.unlinkSync(f.transcript);
  if (change === 'cwd') { f.raw.cwd = f.dir; f.write(); }
  if (change === 'session') { f.raw.sessionId = 'invalid'; delete f.raw.linkScanPath; delete f.raw.resumeSessionId; f.write(); }
  if (change === 'live') f.descriptors.push({ kind: 'interactive', sessionId: SID, pid: 123 });
  if (change === 'gate') { hold = projectOperationGate.hold(f.cwd); t.after(() => hold.release()); }
  const result = await f.verb('resume-background');
  assert.equal(result.ok, false, 'changed or held job must not resume');
  assert.equal(f.calls.some(call => call.argv[0] === '--bg'), false);
});

for (const [message, code] of [['permission denied', 1], ['job not found: ' + ID, null], ['bash: claude: command not found', 127]]) {
  test('1454 unrelated or uncertain CLI errors never offer resume: ' + message, async t => {
    const f = fixture(t, { message, code });
    assert.equal((await f.verb('respawn')).resume, undefined);
    assert.equal((await f.verb('resume-background')).ok, false);
    assert.equal(f.calls.some(call => call.argv[0] === '--bg'), false);
  });
}

function renderer(t) {
  const h = setupSidebarDom();
  t.after(() => h.destroy());
  h.evalPublic('resume-guard.js');
  h.evalPublic('agents-view.js');
  return h;
}

test('1454 fallback puts the failed jobs own transcript before older same-name parts', async t => {
  const h = renderer(t);
  let question;
  const session = { sessionId: SID, name: 'harness-dev', mergedMemberIds: [OLD],
    conversationParts: [{ sessionId: OLD, name: 'harness-dev', modified: '2026-12-13' }] };
  const answer = await h.window.chooseRefusedBackground(session, SID, { jobId: ID, code: 'job-not-found',
    resume: { sessionId: SID, cwd: '/project' }, reason: 'job not found' },
  { choose: async value => { question = value; return { choice: value.options[0].id }; } });
  assert.equal(question.options[0].label, 'Resume in background');
  assert.match(question.options[0].detail, /this job.s own transcript/i);
  assert.equal(question.options[1].session.sessionId, OLD);
  assert.match(question.message.join(' '), /new background job.*same conversation/i);
  assert.equal(answer.background, true);
});

for (const missing of [false, true]) test('1454 Agents failed Respawn presents recovery, transcript missing=' + missing, async t => {
  const f = fixture(t, { missing });
  const h = renderer(t);
  const entry = { id: ID, kind: 'background', state: 'failed', hosted: false, sessionId: SID, cwd: f.cwd, name: 'harness-dev' };
  h.window.api.bgAgentVerb = f.verb;
  h.window.api.getBgAgents = async () => bg.getSnapshot();
  let question;
  h.window.appChoose = async value => { question = value; return missing ? null : { choice: value.options[0].id }; };
  await h.window.runAgentVerb('respawn', entry);
  if (missing) {
    assert.match(h.document.body.textContent, /transcript.*(?:missing|does not exist)/i);
    assert.equal(f.calls.some(call => call.argv[0] === '--bg'), false);
  } else {
    assert.ok(question, 'failed Respawn must offer recovery');
    assert.equal(question.options[0].label, 'Resume in background');
    assert.deepEqual(f.calls.find(call => call.argv[0] === '--bg').argv, ['--bg', '--resume', SID, ...FLAGS]);
  }
});

test('1454 sidebar failed Respawn offers the same conversation first', async t => {
  const h = setup(t, { [SID]: [], [OLD]: [] }, { choice: 'background' });
  const session = h.rows.get(SID);
  Object.assign(session, { name: 'harness-dev', headSessionId: SID, mergedMemberIds: [OLD],
    identitySessionId: SID, identityJobId: ID, refusedJobState: 'failed' });
  const calls = [];
  h.ctx.api.bgAgentVerb = async verb => {
    calls.push(verb);
    return verb === 'respawn' ? { ok: false, code: 'job-not-found', error: 'job not found', resume: { sessionId: SID, cwd: h.root } }
      : { ok: true, id: 'abcdef12' };
  };
  await h.app.openSession(session);
  assert.equal(h.prompts.at(-1)?.options?.[0]?.label, 'Resume in background');
  assert.deepEqual(calls, ['respawn', 'resume-background']);
  assert.deepEqual(h.spawned, [], 'background recovery does not open an older conversation');
});

test('1454 background resume uses the dispatch launcher login shell and environment', async () => {
  const filename = path.join(__dirname, '../main.js');
  const source = extractFunction(fs.readFileSync(filename, 'utf8'), 'runClaudeCommand');
  const shells = require('../src/main/terminals/shell-profiles');
  let launch;
  const context = vm.createContext({ path, setTimeout, clearTimeout, isWindows: false,
    cleanPtyEnv: { PATH: '/custom/bin', LC_ALL: 'fr_FR.UTF-8', KEEP: 'yes' },
    getSetting: () => ({}), SETTING_DEFAULTS: {}, resolveShell: () => ({ path: '/bin/bash' }),
    shellArgs: shells.shellArgs, quoteArgvForShell: shells.quoteArgvForShell,
    spawnChild: (program, args, options) => {
      launch = { program, args, options };
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      queueMicrotask(() => child.emit('close', 0)); return child;
    } });
  vm.runInContext(source, context, { filename });
  await context.runClaudeCommand(['--bg', '--resume', SID, ...FLAGS], { cwd: '/project', timeout: 1000, env: { LC_ALL: 'C' } });
  assert.deepEqual(Array.from(launch.args.slice(0, 3)), ['-l', '-i', '-c']);
  assert.equal(launch.options.cwd, '/project');
  assert.equal(launch.options.env.LC_ALL, 'C');
  assert.equal(launch.options.env.PATH, '/custom/bin');
  assert.equal(launch.options.env.KEEP, 'yes');
});
