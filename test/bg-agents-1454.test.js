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

function fixture(t, { missing = false, indexed = false, message = "Couldn't read logs for e1bec713 — job not found — it may have already exited", code = 1, resumeResult } = {}) {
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
    name: 'harness-dev (2)', detail: 'exit 4', reapedMidWorkAt: Date.now(), respawnFlags: [...FLAGS, '--reply-on-resume', 'old reply', '--resume', OLD, '--fork-session', '--session-id', OLD, '--agent', 'old-agent', '--dangerously-skip-permissions', '--add-dir', cwd],
    ...(indexed ? {} : { linkScanPath: transcript }) };
  const write = () => fs.writeFileSync(file, JSON.stringify(raw));
  write();
  const calls = [], descriptors = [], activeSessions = new Map(), handlers = new Map(), descriptorListeners = new Set();
  const cliSessionState = { readAllDescriptors: () => descriptors, ensureWatching() {}, onDescriptorsChanged: fn => { descriptorListeners.add(fn); return () => descriptorListeners.delete(fn); },
    liveElsewhereChecked: async () => ({ known: true, live: descriptors[0] || null }) };
  const settingsFile = path.join(dir, 'settings.json');
  fs.writeFileSync(settingsFile, '{}');
  const settings = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const options = { jobsDir, homeDir: dir, cliSessionState, resolveProjectRoots: async () => null,
    resolveTranscriptPath: () => null,
    getSetting: key => settings()[key],
    setSetting: async (key, value) => fs.writeFileSync(settingsFile, JSON.stringify({ ...settings(), [key]: value })),
    deleteSetting: async key => { const data = settings(); delete data[key]; fs.writeFileSync(settingsFile, JSON.stringify(data)); },
    listSettingKeys: prefix => Object.keys(settings()).filter(key => key.startsWith(prefix)),
    runClaude: async (argv, opts) => {
      calls.push({ argv, opts });
      if (argv[0] === 'agents') return { code: 0, stdout: JSON.stringify(fs.existsSync(file) ? [{ kind: 'background', id: ID, sessionId: raw.sessionId, state: raw.state, cwd: raw.cwd }] : []), stderr: '' };
      if (argv[0] === '--bg') {
        if (resumeResult) return resumeResult;
        fs.mkdirSync(path.join(jobsDir, 'abcdef12'), { recursive: true });
        fs.writeFileSync(path.join(jobsDir, 'abcdef12', 'state.json'), JSON.stringify({ id: 'abcdef12', state: 'failed', sessionId: 'abcdef12-1111-4111-8111-111111111111', cwd, name: 'resumed worker' }));
        return { code: 0, stdout: 'Started background job abcdef12', stderr: '' };
      }
      return { code, stdout: '', stderr: message };
    } };
  const boot = () => { bg.init(options); bg.start(); };
  boot();
  const ports = ipc.init({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, bgAgents: bg,
    cliSessionState, activeSessions, getMainWindow: () => null, log: { warn() {} }, getSetting: () => ({ openWorkingSet: [{ bg: true, sessionId: SID, attachJobId: ID, projectPath: cwd }] }) });
  t.after(() => { ports(); bg.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const verb = (action, id = ID, opts) => handlers.get('bg-agent-verb')(null, action, id, opts);
  return { notifyDescriptors: () => { for (const fn of descriptorListeners) fn(); }, dir, cwd, transcript, file, raw, write, calls, descriptors, activeSessions, verb, boot, settings, jobsDir, options, restore: () => handlers.get('restore-background-job')(null, SID) };
}

for (const indexed of [false, true]) test('1454 lost job offers its own transcript and resumes with safe flags, project lookup=' + indexed, async t => {
  const f = fixture(t, { indexed });
  const result = await f.verb('respawn');
  assert.deepEqual(result.resume, { sessionId: SID, cwd: f.cwd }, 'lost job must offer its own transcript');
  assert.equal(result.code, 'background-resume-available');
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

for (const [message, code] of [["No job matching '00000000'. Run 'claude agents' to list running sessions.", 1], ["Couldn't read logs for e1bec713 — job not found — it may have already exited", 1], ['permission denied', 1], ['arbitrary respawn failure', null], ['bash: claude: command not found', 127]]) {
  test('1454 eligible failed job offers resume regardless of stderr: ' + message, async t => {
    const f = fixture(t, { message, code });
    const result = await f.verb('respawn');
    assert.deepEqual(result.resume, { sessionId: SID, cwd: f.cwd }, 'state must authorize the offer regardless of stderr');
    assert.ok(result.error.includes(message), 'original CLI error remains visible');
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
  const answer = await h.window.chooseRefusedBackground(session, SID, { jobId: ID, code: 'background-resume-available',
    resume: { sessionId: SID, cwd: '/project' }, reason: 'job not found' },
  { choose: async value => { question = value; return { choice: value.options[0].id }; } });
  assert.equal(question.options[0].label, 'Resume in background');
  assert.match(question.options[0].detail, /this job.s own transcript/i);
  assert.equal(question.options[1].session.sessionId, OLD);
  assert.match(question.message.join(' '), /continues from this job.s transcript in a new background session/i);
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
    return verb === 'respawn' ? { ok: false, code: 'background-resume-available', error: 'job not found', resume: { sessionId: SID, cwd: h.root } }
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

for (const state of ['failed', 'stopped', 'done']) test('1454 ' + state + ' row offers resume without first calling respawn', async t => {
  const f = fixture(t);
  f.raw.state = state; f.write();
  await bg.reconcile();
  const entry = bg.getSnapshot().roster.find(e => e.id === ID);
  assert.deepEqual(entry.resume, { sessionId: SID, cwd: f.cwd }, 'eligible row must offer its transcript directly');
  const h = renderer(t);
  h.window.applyAgentsSnapshot(bg.getSnapshot());
  assert.match(h.window.renderAgentDetail(entry), /data-verb="resume-background"/, 'Agents row needs an explicit action');
  const row = { sessionId: SID, identityJobId: ID, identitySessionId: SID, bgJobId: ID, bgSessionId: SID, name: 'harness-dev', projectPath: f.cwd };
  h.window.sessionMap.set(SID, row);
  const item = h.sidebar.buildSessionItem(row, { folder: '-project', projectPath: f.cwd, sessions: [row] });
  assert.ok(item.querySelector('.session-resume-bg-btn'), 'sidebar row needs an explicit action');
  h.window.api.bgAgentVerb = f.verb;
  h.window.api.getBgAgents = async () => bg.getSnapshot();
  h.window.appChoose = async question => ({ choice: question.options[0].id });
  await h.window.runAgentVerb('resume-background', entry);
  assert.equal(f.calls.filter(c => c.argv[0] === '--bg').length, 1);
  assert.equal(f.calls.some(c => c.argv[0] === 'respawn'), false);
});

test('1454 startup unknown worker refusal offers resume without invoking respawn', async t => {
  const f = fixture(t);
  const result = await f.restore();
  assert.equal(result.reason, 'Job e1bec713 (failed): worker liveness unknown — not respawned');
  assert.deepEqual(result.resume, { sessionId: SID, cwd: f.cwd }, 'startup refusal must carry the state-based offer');
  assert.equal(f.calls.some(c => c.argv[0] !== 'agents'), false);
  const h = setup(t, { [SID]: [], [OLD]: [] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  await h.app.prepareBackgroundRestore(h.rows.get(SID), { sessionId: SID, projectPath: f.cwd, bg: true, attachJobId: ID });
  assert.match(h.dom.window.document.body.textContent, /Resume in background/, 'startup notice exposes the action');
});

test('1454 collision names lose only the trailing numeric suffix', async t => {
  const f = fixture(t, { message: 'job not found: ' + ID });
  f.raw.nameSource = 'collision';
  f.raw.respawnFlags[1] = 'harness-dev (2)'; f.write();
  await f.verb('respawn');
  const result = await f.verb('resume-background');
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(f.calls.find(c => c.argv[0] === '--bg').argv, ['--bg', '--resume', SID, ...FLAGS], 'collision suffix must not become the next explicit name');
});

for (const gone of [ID, 'abcdef12']) test('1454 durable resumed link survives restart and is swept when ' + gone + ' disappears', async t => {
  const f = fixture(t, { message: 'job not found: ' + ID });
  await f.verb('respawn');
  await f.verb('resume-background');
  assert.equal(f.settings()['resumedBgJob:' + ID]?.id, 'abcdef12', 'successful resume must persist the new job ID');
  f.boot(); await bg.reconcile();
  const entry = bg.getSnapshot().roster.find(e => e.id === ID);
  assert.equal(entry.resume, undefined);
  assert.equal(entry.resumedAs.id, 'abcdef12');
  assert.equal(entry.detail, null, 'old exit detail must be cleared in the projection');
  assert.equal((await bg.runVerb('resume-background', ID)).ok, false);
  const attempts = f.calls.filter(c => c.argv[0] === 'respawn').length;
  const refused = await bg.runVerb('respawn', ID);
  assert.equal(refused.code, 'already-resumed');
  assert.equal(f.calls.filter(c => c.argv[0] === 'respawn').length, attempts, 'repeat respawn requires consent');
  fs.rmSync(path.join(f.jobsDir, gone), { recursive: true, force: true });
  await bg.reconcile();
  assert.equal(f.settings()['resumedBgJob:' + ID], undefined, 'either missing endpoint sweeps the durable link');
});

test('1454 successful recovery clears the Agents error and shows the new job', async t => {
  const f = fixture(t);
  const h = renderer(t);
  h.window.api.bgAgentVerb = f.verb;
  h.window.api.getBgAgents = async () => bg.getSnapshot();
  h.window.appChoose = async question => ({ choice: question.options[0].id });
  await bg.reconcile(); h.window.applyAgentsSnapshot(bg.getSnapshot());
  await h.window.runAgentVerb('respawn', bg.getSnapshot().roster.find(e => e.id === ID));
  const entry = bg.getSnapshot().roster.find(e => e.id === ID);
  const html = h.window.renderAgentDetail(entry);
  assert.match(html, /Resumed as .*abcdef12/, 'old row must identify the new job');
  assert.doesNotMatch(html, /exit 4|job not found|agents-detail-error|data-verb="resume-background"/);
});

for (const consent of [false, true]) test('1454 repeat Respawn warns before cloning, consent=' + consent, async t => {
  const h = renderer(t);
  const entry = { id: ID, kind: 'background', state: 'failed', hosted: false, sessionId: SID, resumedAs: { id: 'abcdef12', name: 'resumed worker' } };
  const calls = [], questions = [];
  h.window.api.bgAgentVerb = async (verb, id, options) => {
    calls.push({ verb, id, options });
    return options?.confirmResumed ? { ok: true } : { ok: false, code: 'already-resumed', resumedAs: entry.resumedAs, error: 'Already resumed' };
  };
  h.window.api.getBgAgents = async () => ({ roster: [entry], daemonReachable: true });
  h.window.appConfirm = async question => { questions.push(question); return consent; };
  await h.window.runAgentVerb('respawn', entry);
  assert.equal(questions.length, 1, 'Respawn must warn about the previous resume');
  assert.match(questions[0].message, /abcdef12/);
  assert.equal(calls.length, consent ? 2 : 1);
  if (consent) assert.equal(calls[1].options.confirmResumed, true);
});

for (const carrier of ['descriptor', 'cli-pid', 'unknown-processes', 'missing-transcript', 'running']) test('1454 no resume offer with ' + carrier, async t => {
  const f = fixture(t);
  if (carrier === 'descriptor') f.descriptors.push({ kind: 'bg', jobId: ID, sessionId: SID, pid: 123 });
  if (carrier === 'cli-pid') {
    const runner = f.options.runClaude;
    f.options.runClaude = async (argv, opts) => argv[0] === 'agents'
      ? { code: 0, stdout: JSON.stringify([{ kind: 'background', id: ID, sessionId: SID, state: 'failed', pid: 123 }]), stderr: '' } : runner(argv, opts);
    f.boot();
  }
  if (carrier === 'unknown-processes') f.options.cliSessionState.readAllDescriptors = () => { throw new Error('unreadable'); };
  if (carrier === 'missing-transcript') fs.unlinkSync(f.transcript);
  if (carrier === 'running') { f.raw.state = 'running'; f.write(); }
  await bg.reconcile();
  assert.equal(bg.getSnapshot().roster.find(e => e.id === ID).resume, undefined);
  assert.equal((await f.verb('resume-background')).ok, false);
  assert.equal(f.calls.some(c => c.argv[0] === '--bg'), false);
});

for (const surface of ['Agents', 'sidebar']) test('1454 explicit ' + surface + ' row action and resumed label', t => {
  const h = renderer(t);
  const entry = { id: ID, kind: 'background', state: 'failed', hosted: false, sessionId: SID, resume: { sessionId: SID, cwd: '/project' } };
  h.window.applyAgentsSnapshot({ roster: [entry], daemonReachable: true });
  const row = { sessionId: SID, identityJobId: ID, identitySessionId: SID, bgJobId: ID, bgSessionId: SID, name: 'harness-dev', projectPath: '/project' };
  h.window.sessionMap.set(SID, row);
  const render = () => surface === 'Agents' ? h.window.renderAgentDetail(entry)
    : h.sidebar.buildSessionItem(row, { folder: '-project', projectPath: '/project', sessions: [row] }).outerHTML;
  assert.match(render(), /Resume in background/, surface + ' must expose resume directly');
  delete entry.resume; entry.resumedAs = { id: 'abcdef12', name: 'resumed worker' };
  h.window.applyAgentsSnapshot({ roster: [entry], daemonReachable: true });
  assert.match(render(), /Resumed as .*abcdef12/, surface + ' must display the resumed job');
  assert.doesNotMatch(render(), /Resume in background/);
});

test('1454 immediate repeat through IPC is refused after successful resume', async t => {
  const f = fixture(t);
  await f.verb('respawn');
  assert.equal((await f.verb('resume-background')).ok, true);
  const calls = f.calls.length;
  const result = await f.verb('respawn');
  assert.equal(result.code, 'already-resumed', 'success hold must not conceal the repeat warning');
  assert.equal(f.calls.length, calls);
  const confirmed = await f.verb('respawn', ID, { confirmResumed: true });
  assert.equal(confirmed.ok, false, 'fixture respawn still fails');
  assert.equal(f.calls.filter(c => c.argv[0] === 'respawn').length, 2, 'confirmed repeat reaches the CLI port');
});

for (const liveness of ['unknown', 'dead']) test('1454 restart retires the resumed working-set entry with the new job, liveness=' + liveness, async t => {
  const f = fixture(t);
  assert.equal((await f.verb('resume-background')).ok, true);
  f.boot(); await bg.reconcile();
  if (liveness === 'dead') {
    const check = bg.conversationCheck;
    t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  }
  const result = await f.restore();
  assert.equal(result.action, 'retire', 'resumed entry must retire instead of repeating the old refusal');
  assert.match(result.reason, /Resumed as .*abcdef12/, 'restore must identify the replacement job');
  const item = { sessionId: SID, projectPath: f.cwd, bg: true, attachJobId: ID };
  const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  h.ctx.savedItem = item;
  vm.runInContext('skippedWorkingSetEntries.set(savedItem.sessionId, { item: savedItem, index: 0 });', h.ctx, { filename: __filename });
  let refused = false;
  await h.app.prepareBackgroundRestore(h.rows.get(SID), item, { onRefused: () => { refused = true; } });
  await h.app.persistWorkingSet();
  assert.equal(refused, false, 'retired entry must not open the older-parts chooser');
  assert.match(h.dom.window.document.body.textContent, /Resumed as .*abcdef12/);
  assert.deepEqual(h.settings().openWorkingSet, [], 'retired entry must not survive the next restart');
});

for (const resumeResult of [{ code: 4, stdout: '', stderr: 'resume CLI failed' }, { code: 0, stdout: 'launched', stderr: '' }]) {
  test('1454 failed background resume uses resume wording, exit=' + resumeResult.code, async t => {
    const f = fixture(t, { resumeResult });
    const result = await f.verb('resume-background');
    assert.equal(result.ok, false);
    assert.match(result.error, /Background resume/i, 'resume failure must be described as a resume');
    assert.doesNotMatch(result.error, /Respawn result/);
  });
  test('1454 failed background resume does not hold a later Respawn, exit=' + resumeResult.code, async t => {
    const f = fixture(t, { resumeResult });
    assert.equal((await f.verb('resume-background')).ok, false);
    const result = await f.verb('respawn');
    assert.equal(f.calls.filter(call => call.argv[0] === 'respawn').length, 1, 'Respawn must reach the CLI immediately after failed resume');
    assert.equal(result.code, 'background-resume-available');
  });
}

for (const changed of ['cwd', 'sessionId', 'vanished']) test('1454 rebuilt resume offers follow changed jobs: ' + changed, async t => {
  const f = fixture(t);
  await bg.reconcile();
  assert.ok(bg.getSnapshot().roster.find(entry => entry.id === ID).resume);
  if (changed === 'vanished') {
    fs.rmSync(path.dirname(f.file), { recursive: true, force: true });
    await bg.reconcile();
    assert.equal(bg.getSnapshot().roster.some(entry => entry.id === ID), false);
    fs.mkdirSync(path.dirname(f.file));
  }
  if (changed === 'sessionId') {
    f.raw.sessionId = '12345678-1111-4111-8111-111111111111';
    f.raw.linkScanPath = path.join(path.dirname(f.transcript), f.raw.sessionId + '.jsonl');
    fs.writeFileSync(f.raw.linkScanPath, '{}\n');
  } else f.raw.cwd = f.dir;
  f.write();
  await bg.reconcile();
  assert.deepEqual(bg.getSnapshot().roster.find(entry => entry.id === ID).resume, { sessionId: f.raw.sessionId, cwd: f.raw.cwd });
  const result = await f.verb('resume-background');
  assert.equal(result.ok, true, 'the latest displayed offer must be usable: ' + result.error);
  const launch = f.calls.find(call => call.argv[0] === '--bg');
  assert.equal(launch.argv[2], f.raw.sessionId);
  assert.equal(launch.opts.cwd, f.raw.cwd);
});

for (const missing of [false, true]) test('1454 unchanged rebuilds reuse the resume plan, missing=' + missing, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { missing });
  await bg.reconcile();
  bg.onChange(() => {});
  t.mock.timers.tick(bg.FLUSH_MS);
  const readFile = fs.readFileSync, stat = fs.statSync;
  let reads = 0, stats = 0;
  t.mock.method(fs, 'readFileSync', (file, ...args) => { if (file === f.file) reads++; return readFile(file, ...args); });
  t.mock.method(fs, 'statSync', (file, ...args) => { if ([f.cwd, f.transcript].includes(file)) stats++; return stat(file, ...args); });
  for (let i = 0; i < 3; i++) { f.notifyDescriptors(); t.mock.timers.tick(bg.FLUSH_MS); }
  assert.equal(reads, 0, 'unchanged rebuilds must not reread the resume state');
  assert.equal(stats, 0, 'unchanged rebuilds must not restat the resume cwd/transcript');
  if (missing) fs.writeFileSync(f.transcript, '{}\n');
  else fs.unlinkSync(f.transcript);
  bg.invalidateTranscripts([SID]);
  t.mock.timers.tick(bg.FLUSH_MS);
  assert.equal(!!bg.getSnapshot().roster.find(entry => entry.id === ID).resume, missing, 'transcript notifications must invalidate the plan');
  f.raw.cwd = path.join(f.dir, 'missing-project'); f.write();
  await bg.reconcile();
  assert.equal(bg.getSnapshot().roster.find(entry => entry.id === ID).resume, undefined, 'new state revision must invalidate the plan');
});

for (const state of ['done', 'stopped']) {
  for (const liveness of ['unknown', 'dead']) test('1459 startup offers own transcript for ' + state + '/' + liveness, async t => {
    const f = fixture1459(t);
    f.raw.state = state; f.write();
    if (liveness === 'dead') {
      const check = bg.conversationCheck;
      t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
    }
    const result = await f.restore();
    assert.deepEqual(result.resume, { sessionId: SID, cwd: f.cwd }, 'startup must offer the ended jobs own transcript');
    assert.equal(result.action, 'refuse');
    assert.equal(result.code, 'background-resume-available');
    assert.equal(f.calls.filter(c => c.argv[0] === 'respawn').length, state === 'done' && liveness === 'dead' ? 1 : 0);
    assert.equal(f.calls.some(c => c.argv[0] === '--bg'), false, 'startup must not submit transcript recovery');
    const h = setup(t, { [SID]: [], [OLD]: [] });
    h.ctx.api.restoreBackgroundJob = async () => result;
    await h.app.prepareBackgroundRestore(h.rows.get(SID), { sessionId: SID, projectPath: f.cwd, bg: true, attachJobId: ID });
    assert.match(h.dom.window.document.body.textContent, /Resume in background/);
  });
  for (const liveness of ['unknown', 'dead']) test('1459 startup names replacement for resumed ' + state + '/' + liveness, async t => {
    const f = fixture1459(t);
    assert.equal((await f.verb('resume-background')).ok, true);
    f.raw.state = state; f.write();
    f.boot(); await bg.reconcile();
    if (liveness === 'dead') {
      const check = bg.conversationCheck;
      t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
    }
    const result = await f.restore();
    assert.equal(result.action, 'retire', 'resumed ended entry must retire');
    assert.match(result.reason, /Resumed as resumed worker \(abcdef12\)/);
    assert.equal(f.calls.some(c => c.argv[0] === 'respawn'), false, 'replacement must prevent another launch');
  });
}

for (const guard of ['bg-descriptor', 'interactive-descriptor', 'cli-pid', 'attached', 'unknown-processes', 'missing-transcript', 'invalid-session', 'relative-cwd', 'missing-cwd', 'file-cwd']) {
  test('1459 done resume stays unavailable with ' + guard, async t => {
    const f = fixture1459(t);
    f.raw.state = 'done';
    if (guard === 'bg-descriptor') f.descriptors.push({ kind: 'bg', jobId: ID, sessionId: SID, pid: 123 });
    if (guard === 'interactive-descriptor') f.descriptors.push({ kind: 'interactive', sessionId: SID, pid: 123 });
    if (guard === 'cli-pid') {
      const runner = f.options.runClaude;
      f.options.runClaude = async (argv, opts) => argv[0] === 'agents'
        ? { code: 0, stdout: JSON.stringify([{ kind: 'background', id: ID, sessionId: SID, state: 'done', pid: 123 }]), stderr: '' } : runner(argv, opts);
    }
    if (guard === 'attached') f.options.isAttachedHere = id => id === ID;
    if (guard === 'unknown-processes') f.options.cliSessionState.readAllDescriptors = () => { throw new Error('unreadable'); };
    if (guard === 'missing-transcript') fs.unlinkSync(f.transcript);
    if (guard === 'invalid-session') { f.raw.sessionId = 'invalid'; delete f.raw.linkScanPath; delete f.raw.resumeSessionId; }
    if (guard === 'relative-cwd') f.raw.cwd = 'relative-project';
    if (guard === 'missing-cwd') f.raw.cwd = path.join(f.dir, 'missing');
    if (guard === 'file-cwd') f.raw.cwd = f.transcript;
    f.write(); f.boot(); await bg.reconcile();
    assert.equal(bg.getSnapshot().roster.find(e => e.id === ID).resume, undefined);
    assert.equal((await f.verb('resume-background')).ok, false);
    assert.equal(f.calls.some(c => c.argv[0] === '--bg'), false);
  });
}

function fixture1459(t, options) {
  const f = fixture(t, options);
  Object.assign(f.raw, { state: 'done', updatedAt: new Date().toISOString(),
    inFlight: { tasks: 2, queued: 0, kinds: ['session_cron'] }, fan: [] });
  f.write();
  return f;
}

for (const state of ['stopped', 'done']) test('1459 missing transcript preserves refusal chooser for ' + state, async t => {
  const f = fixture1459(t, { missing: true });
  f.raw.state = state; f.write();
  if (state === 'stopped') {
    const check = bg.conversationCheck;
    t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  }
  const result = await f.restore();
  const h = setup(t, { [SID]: [], [OLD]: [] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  let refused;
  await h.app.prepareBackgroundRestore(h.rows.get(SID), { sessionId: SID, bg: true, attachJobId: ID, projectPath: f.cwd },
    { interactive: true, onRefused: value => { refused = value; } });
  assert.ok(refused, 'missing transcript must reach onRefused');
  assert.equal(result.code, undefined, 'an unusable offer must not replace the original refusal');
  assert.equal(result.resume, undefined);
  assert.equal(result.missing, undefined, 'missing transcript is not a missing job');
  assert.equal(result.reason, state === 'stopped' ? 'Job e1bec713 (stopped): stopped job was not respawned automatically'
    : 'Job e1bec713 (done): worker liveness unknown — not respawned');
  if (state === 'stopped') {
    assert.equal(result.recovery, 'respawn');
    assert.equal(result.ended, true);
    assert.equal(result.workerGone, true);
  }
  let question;
  await h.ctx.chooseRefusedBackground({ ...h.rows.get(SID), mergedMemberIds: [OLD] }, SID, refused,
    { choose: async value => { question = value; return null; } });
  assert.equal(question.options[0].label, state === 'stopped' ? 'Respawn the background session' : 'Try the background session again',
    'R6 done with unknown liveness must retain the ordinary retry choice');
  if (state === 'done') assert.equal(result.recovery, undefined, 'R6 done/unknown cannot authorize Respawn');
  assert.ok(question.options.some(option => option.session.sessionId === OLD), 'other conversation parts remain available');
});

for (const selected of ['background', 'respawn']) test('1459 stopped dead chooser keeps resume and respawn: ' + selected, async t => {
  const f = fixture1459(t);
  f.raw.state = 'stopped'; f.write();
  const check = bg.conversationCheck;
  t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  const result = await f.restore();
  const h = setup(t, { [SID]: [], [OLD]: [] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  const verbs = [];
  h.ctx.api.bgAgentVerb = async verb => { verbs.push(verb); return { ok: false, error: 'fixture command refused' }; };
  let question;
  h.ctx.appChoose = async value => { question = value; return { choice: selected }; };
  await h.app.prepareBackgroundRestore({ ...h.rows.get(SID), mergedMemberIds: [OLD] },
    { sessionId: SID, bg: true, attachJobId: ID, projectPath: f.cwd }, { interactive: true });
  assert.ok(question.options.some(option => option.label === 'Resume in background'));
  assert.ok(question.options.some(option => option.label === 'Respawn the background session'), 'stopped dead chooser must retain Respawn beside Resume');
  assert.ok(question.options.some(option => option.session.sessionId === OLD));
  assert.deepEqual(verbs, [selected === 'respawn' ? 'respawn' : 'resume-background']);
});

test('1459 stopped dead startup removes saved entry with one informational resume notice', async t => {
  const f = fixture1459(t);
  f.raw.state = 'stopped'; f.write();
  const check = bg.conversationCheck;
  t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  const result = await f.restore();
  const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: f.cwd };
  const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  h.ctx.savedItem = item;
  vm.runInContext('skippedWorkingSetEntries.set(savedItem.sessionId, { item: savedItem, index: 0 });', h.ctx, { filename: __filename });
  await h.app.prepareBackgroundRestore(h.rows.get(SID), item);
  await h.app.persistWorkingSet();
  const notices = h.dom.window.document.querySelectorAll('.app-notice');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].dataset.kind, 'info', 'workerGone resume notice must remain informational');
  assert.match(notices[0].textContent, /ended background job.*removed/s);
  assert.match(notices[0].textContent, /Resume in background/);
  assert.deepEqual(h.settings().openWorkingSet, [], 'stopped job must leave the saved open set');
  const notice = vm.runInContext("appNoticeEntries.get('Restore:ended').options", h.ctx, { filename: __filename });
  let question;
  h.ctx.appChoose = async value => { question = value; return { choice: 'respawn' }; };
  const verbs = [];
  h.ctx.api.bgAgentVerb = async verb => { verbs.push(verb); return { ok: false, error: 'fixture command refused' }; };
  await notice.onAction();
  assert.ok(question.options.some(option => option.label === 'Resume in background'));
  assert.ok(question.options.some(option => option.label === 'Respawn the background session'));
  assert.deepEqual(verbs, ['respawn'], 'ended notice retains a working recovery callback after preparation returns');
  assert.equal(result.ended, true);
  assert.equal(result.workerGone, true);
  const next = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: h.settings().openWorkingSet });
  let calls = 0;
  next.ctx.api.restoreBackgroundJob = async () => { calls++; return result; };
  await next.restore();
  assert.equal(calls, 0, 'next startup must not restore the removed entry');
  assert.equal(next.dom.window.document.querySelectorAll('.app-notice').length, 0);
});

test('1459 terminal task evidence silently retires before a resume offer', async t => {
  const f = fixture1459(t);
  f.raw.inFlight = { tasks: 0, queued: 0, kinds: [] };
  f.raw.fan = [{ id: 'completed', kind: 'bash', startedAt: Date.now() - 2000, doneAt: Date.now() - 1000 }];
  f.write();
  let offers = 0;
  const offer = bg.backgroundResumeOffer;
  t.mock.method(bg, 'backgroundResumeOffer', async (...args) => { offers++; return offer(...args); });
  const result = await f.restore();
  assert.deepEqual(result, { action: 'retire', jobId: ID }, 'terminal done evidence must retire before offering recovery');
  assert.equal(offers, 0);
  assert.equal(f.calls.some(call => call.argv[0] !== 'agents'), false);
});

test('1459 ordinary finished row resume uses neutral wording', async t => {
  const h = renderer(t);
  let question;
  h.window.appChoose = async value => { question = value; return null; };
  await h.window.offerBackgroundResume({ resume: { sessionId: SID, cwd: '/project' } }, { sessionId: SID, name: 'Finished job' }, ID);
  assert.doesNotMatch([question.title, ...question.message].join(' '), /not restored|no reason was given/i,
    'ordinary row resume must not claim a restore failure');
  assert.equal(question.options[0].label, 'Resume in background');
});

function hold1459(h, item) {
  h.ctx.savedItem = item;
  vm.runInContext('skippedWorkingSetEntries.set(savedItem.sessionId, { item: savedItem, index: 0 });', h.ctx, { filename: __filename });
}

async function settles1459(pending, message) {
  let timer;
  try {
    const settled = await Promise.race([pending.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 500); })]);
    assert.equal(settled, true, message);
  } finally { clearTimeout(timer); }
}

for (const selected of ['respawn', 'part:' + OLD]) test('1459 R1/R5 clicked row settles and opens once: ' + selected, async t => {
  const f = fixture1459(t);
  f.raw.state = 'stopped'; f.write();
  const check = bg.conversationCheck;
  t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  const result = await f.restore();
  const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: f.cwd };
  const live = {};
  const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item], live, choice: selected });
  const clickedId = selected === 'respawn' ? SID : OLD;
  const session = h.rows.get(clickedId);
  Object.assign(session, { headSessionId: clickedId, mergedMemberIds: [clickedId === SID ? OLD : SID] });
  hold1459(h, item);
  const verbs = [], restores = [];
  h.ctx.api.restoreBackgroundJob = async (id, options) => {
    restores.push({ id, options });
    return options?.attachOnly && live[SID] ? { action: 'attach', sessionId: SID, jobId: ID } : result;
  };
  h.ctx.api.bgAgentVerb = async verb => {
    verbs.push(verb);
    live[SID] = { kind: 'bg', jobId: ID, cwd: f.cwd };
    return { ok: true };
  };
  const pending = h.app.openSession(session);
  await settles1459(pending, selected === 'respawn' ? 'R1 openSession must settle after chooser Respawn' : 'R5 openSession must settle after choosing the clicked alternative part');
  assert.equal(h.prompts.length, 1, 'one chooser per click');
  assert.equal(h.spawned.length, 1, 'the outer open must launch exactly one tab');
  assert.equal(h.spawned[0].id, clickedId);
  assert.deepEqual(verbs, selected === 'respawn' ? ['respawn'] : []);
  if (selected === 'respawn') {
    assert.equal(h.spawned[0].options.type, 'attach');
    assert.equal(h.spawned[0].options.jobId, ID);
    assert.equal(restores.at(-1).options.attachOnly, true);
  } else {
    assert.notEqual(h.spawned[0].options.type, 'attach');
    assert.equal(vm.runInContext('openSessions.get(' + JSON.stringify(OLD) + ').chosenPart', h.ctx), SID);
  }
  assert.equal(vm.runInContext('openingSessions.size', h.ctx), 0, 'the row must be released after opening');
});

test('1459 R2 done/dead failed auto-Respawn with no transcript reaches refusal chooser', async t => {
  const f = fixture1459(t, { missing: true });
  const check = bg.conversationCheck;
  t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  const result = await f.restore();
  assert.equal(f.calls.filter(call => call.argv[0] === 'respawn').length, 1, 'exercise failed automatic Respawn');
  const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: f.cwd };
  const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  let refused;
  await h.app.prepareBackgroundRestore(h.rows.get(SID), item, { interactive: true, onRefused: value => { refused = value; } });
  assert.ok(refused, 'R2 failed auto-Respawn without a usable offer must reach onRefused');
  assert.equal(result.code, undefined);
  assert.equal(result.resume, undefined);
  Object.assign(h.rows.get(SID), { mergedMemberIds: [OLD] });
  hold1459(h, item);
  await h.app.openSession(h.rows.get(SID));
  assert.equal(h.prompts.length, 1, 'R2 the clicked multi-part row must ask its chooser');
  assert.equal(h.prompts[0].options[0].label, 'Try the background session again');
  assert.deepEqual(h.spawned, []);
});

test('1459 R4 cancelling the startup resume chooser keeps its notice and action', async t => {
  const f = fixture1459(t);
  f.raw.state = 'stopped'; f.write();
  const check = bg.conversationCheck;
  t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  const result = await f.restore();
  const h = setup(t, { [SID]: [] });
  h.ctx.api.restoreBackgroundJob = async () => result;
  await h.app.prepareBackgroundRestore(h.rows.get(SID), { sessionId: SID, bg: true, attachJobId: ID, projectPath: f.cwd });
  const notice = h.dom.window.document.querySelector('.app-notice');
  notice.querySelector('.app-notice-action').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.prompts.length, 1, 'the real notice button must open the chooser');
  assert.equal(notice.isConnected, true, 'R4 cancelling the chooser must retain the startup notice');
  notice.querySelector('.app-notice-action').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.prompts.length, 2, 'the notice action must remain usable after cancellation');
  assert.deepEqual(h.spawned, []);
});

for (const secondActionable of [false, true]) test('1459 R3 merged startup notice directs both jobs to Agents: actionable=' + secondActionable, async t => {
  const h = setup(t, { [SID]: [], [OLD]: [] });
  h.ctx.api.restoreBackgroundJob = async id => ({ action: 'refuse', jobId: id === SID ? ID : '01f5f829',
    reason: 'stopped job was not respawned automatically', ended: true, workerGone: true,
    ...(id === SID || secondActionable ? { code: 'background-resume-available', resume: { sessionId: id, cwd: h.root } } : {}) });
  for (const id of [SID, OLD]) await h.app.prepareBackgroundRestore(h.rows.get(id), { sessionId: id, bg: true, projectPath: h.root });
  const notices = h.dom.window.document.querySelectorAll('.app-notice');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].querySelector('.app-notice-action'), null, 'R3 two merged jobs must not expose a single-job action');
  assert.match(notices[0].textContent, /Resume them from the Agents view/);
});


for (const surface of ['Agents', 'restore']) test('1456 N1 ' + surface + ' sends the session shown in the resume chooser', async t => {
  const h = surface === 'Agents' ? renderer(t) : setup(t, { [SID]: [] });
  const win = h.window || h.dom.window;
  const calls = [];
  win.api.bgAgentVerb = async (...args) => { calls.push(args); return { ok: false, error: 'fixture refusal' }; };
  win.appChoose = async () => ({ choice: 'background' });
  const offer = { code: 'background-resume-available', resume: { sessionId: SID, cwd: '/project' } };
  if (surface === 'Agents') await win.offerBackgroundResume(offer, { sessionId: SID }, ID);
  else {
    win.api.restoreBackgroundJob = async () => ({ action: 'refuse', jobId: ID, ...offer });
    await h.app.prepareBackgroundRestore(h.rows.get(SID), { sessionId: SID, bg: true }, { interactive: true });
  }
  assert.equal(calls[0]?.[2]?.sessionId, SID, 'the renderer must pin the offered sessionId');
});

test('1456 N1 main refuses a stale offered session after a roster rebuild', async t => {
  const f = fixture(t);
  await bg.reconcile();
  const offered = bg.getSnapshot().roster.find(entry => entry.id === ID).resume;
  f.raw.sessionId = OLD;
  f.raw.linkScanPath = path.join(path.dirname(f.transcript), OLD + '.jsonl');
  fs.writeFileSync(f.raw.linkScanPath, '{}\n');
  f.write();
  await bg.reconcile();
  const result = await f.verb('resume-background', ID, { sessionId: offered.sessionId });
  assert.equal(result.ok, false, 'a stale dialog must not resume a different conversation');
  assert.match(result.error, /conversation.*changed|session.*changed/i);
  assert.equal(f.calls.filter(call => call.argv[0] === '--bg').length, 0);
  const fresh = await f.verb('resume-background', ID, { sessionId: OLD.toUpperCase() });
  assert.equal(fresh.ok, true, fresh.error);
  assert.equal(f.calls.find(call => call.argv[0] === '--bg').argv[2], OLD);
});

for (const stderr of ['', 'Background resume result is unknown. Check the Agents view before retrying.', 'CLI timeout']) {
  test('1456 N2 resume uncertainty is wrapped once: ' + (stderr || 'empty stderr'), async t => {
    const f = fixture(t, { resumeResult: { code: 1, stdout: '', stderr } });
    const result = await f.verb('resume-background');
    assert.equal(result.ok, false);
    assert.equal((result.error.match(/Background resume result is unknown/g) || []).length, 1, 'uncertainty phrase must appear exactly once');
    if (stderr) assert.ok(result.error.includes(stderr));
  });
}

test('1456 N3 stopped dead replacement is named and retired without respawn', async t => {
  const f = fixture(t);
  assert.equal((await f.verb('resume-background')).ok, true);
  f.raw.state = 'stopped'; f.write();
  f.boot(); await bg.reconcile();
  const check = bg.conversationCheck;
  t.mock.method(bg, 'conversationCheck', async (...args) => ({ ...await check(...args), workerLiveness: 'dead' }));
  const result = await f.restore();
  assert.equal(result.action, 'retire', 'a stopped resumed job must retire');
  assert.deepEqual(result.resumedAs, { id: 'abcdef12', name: 'resumed worker' });
  assert.match(result.reason, /Resumed as resumed worker \(abcdef12\)/);
  assert.equal(f.calls.filter(call => call.argv[0] === 'respawn').length, 0);
});

test('1456 N4 restore scan cannot overwrite a newer job read during worker sampling', async t => {
  const f = fixture(t);
  await bg.reconcile();
  const restoreScan = { records: new Map(), expiresAt: Date.now() + 1000 };
  bg.findRestoreJob(SID, ID, { restoreScan });
  let release, entered;
  const sampling = new Promise(resolve => { entered = resolve; });
  f.options.cliSessionState.refreshProcessTable = async () => {
    entered();
    await new Promise(resolve => { release = resolve; });
  };
  const pending = bg.backgroundResumeOffer(ID, { restoreScan });
  await sampling;
  f.options.cliSessionState.refreshProcessTable = async () => {};
  Object.assign(f.raw, { state: 'stopped', sessionId: OLD, linkScanPath: path.join(path.dirname(f.transcript), OLD + '.jsonl') });
  fs.writeFileSync(f.raw.linkScanPath, '{}\n');
  f.write();
  const newer = new Date(restoreScan.records.get(ID).stateMtimeMs + 2000);
  fs.utimesSync(f.file, newer, newer);
  await bg.reconcile();
  release();
  const offer = await pending;
  assert.equal(bg.getCachedJobs().get(ID).state, 'stopped', 'restore scan must preserve the newer in-memory state');
  assert.equal(bg.getCachedJobs().get(ID).sessionId, OLD);
  assert.equal(offer.resume?.sessionId, OLD, 'resume memo must use the newer conversation too');
});

test('1456 N5 resume offer survives synchronous memo invalidation', async t => {
  const f = fixture(t);
  await bg.reconcile();
  const unsubscribe = bg.onChange(() => bg.invalidateTranscripts([SID]));
  t.after(unsubscribe);
  let offer;
  await assert.doesNotReject(async () => { offer = await bg.backgroundResumeOffer(ID); }, 'a synchronous listener may invalidate the resume memo');
  assert.deepEqual(offer.resume, { sessionId: SID, cwd: f.cwd });
});

for (const state of ['failed', 'stopped', 'done']) {
  test('1456 N6 timed-out Respawn holds retry and Resume for 15 seconds: ' + state, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t, { code: null, message: 'claude respawn timed out after 60000 ms' });
    f.raw.state = state; f.write();
    const first = await f.verb('respawn');
    assert.equal(first.code, 'background-resume-available');
    await f.verb('respawn');
    await f.verb('resume-background', ID, { sessionId: SID });
    const launches = () => f.calls.filter(call => ['respawn', '--bg'].includes(call.argv[0])).length;
    assert.equal(launches(), 1, 'an uncertain Respawn must hold both retry and Resume');
    t.mock.timers.tick(14999);
    await f.verb('resume-background', ID, { sessionId: SID });
    assert.equal(launches(), 1, 'duplicate hold must last the full 15 seconds');
    t.mock.timers.tick(1);
    await f.verb('respawn');
    assert.equal(launches(), 2, 'retry becomes available after the hold expires');
    t.mock.timers.tick(15000);
  });
}

test('1456 N6 late worker descriptor prevents a second copy after timed-out Respawn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { code: null, message: 'claude respawn timed out after 60000 ms' });
  await f.verb('respawn');
  await f.verb('resume-background', ID, { sessionId: SID });
  assert.equal(f.calls.filter(call => ['respawn', '--bg'].includes(call.argv[0])).length, 1, 'no second launch before the late descriptor');
  f.descriptors.push({ kind: 'bg', jobId: ID, sessionId: SID, pid: 4242, cwd: f.cwd });
  f.notifyDescriptors();
  for (const verb of ['respawn', 'resume-background']) assert.equal((await f.verb(verb, ID, { sessionId: SID })).ok, false);
  assert.equal(f.calls.filter(call => ['respawn', '--bg'].includes(call.argv[0])).length, 1, 'the published worker must block all later launches');
  t.mock.timers.tick(15000);
});

for (const withOffer of [false, true]) test('1456 S1 failed Respawn can open the clicked alternative part: initial offer=' + withOffer, async t => {
  const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: '/project' };
  const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
  const session = h.rows.get(OLD);
  Object.assign(session, { headSessionId: OLD, mergedMemberIds: [SID] });
  hold1459(h, item);
  const offer = { code: 'background-resume-available', resume: { sessionId: SID, cwd: h.root } };
  h.ctx.api.restoreBackgroundJob = async () => ({ action: 'refuse', jobId: ID, recovery: 'respawn', reason: 'stopped job', ...(withOffer ? offer : {}) });
  const verbs = [];
  h.ctx.api.bgAgentVerb = async verb => { verbs.push(verb); return { ok: false, error: 'job not found', ...offer }; };
  const questions = [];
  h.ctx.appChoose = async question => {
    questions.push(question);
    return { choice: questions.length === 1 ? withOffer ? 'respawn' : 'background' : 'part:' + OLD };
  };
  await settles1459(h.app.openSession(session), 'failed Respawn must settle after choosing the clicked part');
  assert.equal(questions.length, 2);
  assert.deepEqual(verbs, ['respawn']);
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0].id, OLD);
  assert.equal(vm.runInContext('openingSessions.size', h.ctx), 0);
  assert.equal(vm.runInContext('openSessions.get(' + JSON.stringify(OLD) + ').chosenPart', h.ctx), SID);
});

for (const actionable of [false, true]) test('1456 S2 merged ended notice mentions Resume only with an offer: ' + actionable, async t => {
  const h = setup(t, { [SID]: [], [OLD]: [] });
  h.ctx.api.restoreBackgroundJob = async id => id === OLD && actionable
    ? { action: 'refuse', ended: true, workerGone: true, jobId: ID, reason: 'stopped job', resume: { sessionId: id, cwd: h.root } }
    : id === SID ? { action: 'refuse', missing: true } : { action: 'retire', reason: 'Resumed as abcdef12' };
  for (const id of [SID, OLD]) await h.app.prepareBackgroundRestore(h.rows.get(id), { sessionId: id, bg: true });
  const notice = h.dom.window.document.querySelector('[data-notice-id="Restore:ended"]');
  assert.ok(notice);
  assert.equal(notice.textContent.includes('Resume them from the Agents view.'), actionable, 'resume guidance requires an actionable member');
});

for (const actionable of [true, false]) test('1456 S3 ended notice expires only without a resume action: ' + actionable, async t => {
  const h = setup(t, { [SID]: [] });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  h.dom.window.setTimeout = setTimeout;
  h.dom.window.clearTimeout = clearTimeout;
  h.dom.window.Date = Date;
  h.ctx.api.restoreBackgroundJob = async () => ({ action: 'refuse', ended: true, workerGone: true, jobId: ID, reason: 'stopped job',
    ...(actionable ? { resume: { sessionId: SID, cwd: h.root } } : {}) });
  await h.app.prepareBackgroundRestore(h.rows.get(SID), { sessionId: SID, bg: true });
  const notice = h.dom.window.document.querySelector('[data-notice-id="Restore:ended"]');
  assert.ok(notice);
  if (actionable) {
    notice.querySelector('.app-notice-action').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.prompts.length, 1);
  }
  t.mock.timers.tick(15001);
  assert.equal(notice.isConnected, actionable, 'an ended notice with an action must survive the 15 second expiry');
  if (actionable) {
    notice.querySelector('.app-notice-action').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.prompts.length, 2);
    notice.querySelector('.app-notice-dismiss').click();
    assert.equal(notice.isConnected, false, 'persistent notices remain dismissible');
  }
});


test('1456 round3 N1 notice retry removes the background saved entry and notice', async t => {
  const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: '/project' };
  const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
  const session = h.rows.get(OLD);
  Object.assign(session, { headSessionId: OLD, mergedMemberIds: [SID] });
  hold1459(h, item);
  const restores = [], verbs = [], questions = [];
  h.ctx.api.restoreBackgroundJob = async (...args) => {
    restores.push(args);
    return { action: 'refuse', jobId: ID, recovery: 'respawn', reason: 'failed job' };
  };
  h.ctx.api.bgAgentVerb = async verb => {
    verbs.push(verb);
    return { ok: false, error: 'respawn failed', ...(verbs.length === 2
      ? { code: 'background-resume-available', resume: { sessionId: SID, cwd: h.root } } : {}) };
  };
  h.ctx.appChoose = async question => {
    questions.push(question);
    return { choice: questions.length === 1 ? 'background' : 'part:' + OLD };
  };
  await h.app.openSession(session);
  assert.equal(verbs.length, 1);
  const notice = vm.runInContext("appNoticeEntries.get('Restore:background').options", h.ctx, { filename: __filename });
  assert.equal(notice.actionLabel, 'Respawn');
  const before = restores.length;
  await settles1459(notice.onAction(), 'notice retry must settle');
  assert.equal(h.spawned.length, 1, 'notice retry must open the chosen alternative');
  assert.equal(h.spawned[0].id, OLD);
  assert.equal(restores.length, before, 'choosing another part must not restore or respawn the held job');
  assert.deepEqual(verbs, ['respawn', 'respawn']);
  assert.equal(vm.runInContext('openSessions.get(' + JSON.stringify(OLD) + ').chosenPart', h.ctx), SID);
  await assertAlternativeReleased1456(h);
});

for (const missing of ['transcript', 'cwd']) test('1456 round2 N2 pinned resume reports missing ' + missing, async t => {
  const f = fixture(t);
  const offer = await bg.backgroundResumeOffer(ID);
  assert.equal(offer.resume.sessionId, SID);
  if (missing === 'transcript') fs.unlinkSync(f.transcript);
  else fs.rmdirSync(f.cwd);
  const result = await f.verb('resume-background', ID, { sessionId: offer.resume.sessionId });
  assert.equal(result.ok, false);
  assert.match(result.error, missing === 'transcript' ? /transcript.*(?:missing|does not exist)/i : /project directory.*(?:missing|does not exist)/i,
    'pinned resume must report the actual missing resource');
  assert.equal(f.calls.some(call => call.argv[0] === '--bg'), false);
});

for (const surface of ['ended', 'background']) for (const outcome of ['success', 'changed']) {
  test('1456 round2 N3 ' + surface + ' notice drops its consumed action after ' + outcome, async t => {
    const h = setup(t, { [SID]: [], [OLD]: [] });
    const session = h.rows.get(SID);
    h.ctx.api.restoreBackgroundJob = async () => ({ action: 'refuse', jobId: ID, reason: 'stopped job',
      ended: surface === 'ended', workerGone: true, code: 'background-resume-available', resume: { sessionId: SID, cwd: h.root } });
    await h.app.prepareBackgroundRestore(session, { sessionId: SID, bg: true });
    const group = 'Restore:' + surface;
    const options = vm.runInContext('appNoticeEntries.get(' + JSON.stringify(group) + ').options', h.ctx, { filename: __filename });
    const otherMember = { id: 'unrelated-member', session: h.rows.get(OLD), label: 'other', kind: 'info', text: 'other job', logText: 'other job' };
    h.ctx.showAppNotice({ ...options, members: [...options.members, otherMember], mergeMembers: false });
    h.ctx.appChoose = async () => ({ choice: 'background' });
    const calls = [];
    h.ctx.api.bgAgentVerb = async (...args) => {
      calls.push(args);
      return outcome === 'success' ? { ok: true, id: 'abcdef12' }
        : { ok: false, refused: true, error: 'The job conversation changed since Resume was offered. Reopen the resume dialog.' };
    };
    await options.onAction();
    const members = vm.runInContext('appNoticeEntries.get(' + JSON.stringify(group) + ').options.members', h.ctx, { filename: __filename });
    assert.equal(members.some(member => member.session.sessionId === SID), false, 'consumed resume member must be removed');
    assert.equal(members.some(member => member.id === 'unrelated-member'), true, 'other jobs must keep their notice');
    assert.equal(calls[0][2].sessionId, SID);
    assert.match(h.dom.window.document.body.textContent, outcome === 'success' ? /new background session/ : /conversation changed/);
  });
}

for (const failure of ['claude-not-found', 'spawn-throw', 'spawn-error', 'aborted', 'timeout']) {
  test('1456 round2 N4 runner marks only not-started failures: ' + failure, async t => {
    const filename = path.join(__dirname, '../main.js');
    const source = extractFunction(fs.readFileSync(filename, 'utf8'), 'runClaudeCommand');
    const shells = require('../src/main/terminals/shell-profiles');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let launches = 0;
    const controller = new AbortController();
    if (failure === 'aborted') controller.abort();
    const context = vm.createContext({ path, setTimeout, clearTimeout, isWindows: true,
      cleanPtyEnv: {}, getSetting: () => ({}), SETTING_DEFAULTS: {},
      resolveShell: () => ({ path: 'powershell.exe' }), isWslShell: () => false,
      resolveWindowsClaude: () => failure === 'claude-not-found' ? { error: 'claude not found' } : { program: 'claude.exe', args: [] },
      shellArgs: shells.shellArgs, quoteArgvForShell: shells.quoteArgvForShell,
      stopProcessTree: async () => true,
      spawnChild: () => {
        launches++;
        if (failure === 'spawn-throw') throw new Error('spawn failed');
        const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        if (failure === 'spawn-error') queueMicrotask(() => child.emit('error', new Error('spawn ENOENT')));
        else { child.pid = 4242; child.exitCode = null; child.signalCode = null; queueMicrotask(() => child.emit('spawn')); }
        return child;
      } });
    vm.runInContext(source, context, { filename });
    const pending = context.runClaudeCommand(['respawn', ID], { cwd: '/project', timeout: 1000, signal: controller.signal });
    if (failure === 'timeout') t.mock.timers.tick(1000);
    const result = await pending;
    assert.equal(result.notStarted === true, failure !== 'timeout', 'runner must distinguish no launch from an uncertain timeout');
    assert.equal(launches, ['claude-not-found', 'aborted'].includes(failure) ? 0 : 1);
  });
}

for (const failure of ['marked-not-started', 'runner-not-configured']) {
  test('1456 round2 N4 ' + failure + ' leaves Resume immediately available', async t => {
    const f = fixture(t);
    const runner = f.options.runClaude;
    f.options.runClaude = failure === 'runner-not-configured' ? null : async (argv, opts) => argv[0] === 'respawn'
      ? { code: null, stdout: '', stderr: 'spawn ENOENT', notStarted: true } : runner(argv, opts);
    f.boot();
    const result = await f.verb('respawn');
    assert.doesNotMatch(result.error, /Respawn result is unknown/, 'a command that never started must not be reported as uncertain');
    f.options.runClaude = runner; f.boot();
    const resumed = await f.verb('resume-background', ID, { sessionId: SID });
    assert.equal(resumed.ok, true, 'Resume must not wait 15 seconds after a not-started result');
    assert.equal(f.calls.filter(call => call.argv[0] === '--bg').length, 1);
  });
}

async function assertAlternativeReleased1456(h) {
  await h.app.persistWorkingSet();
  const saved = h.settings().openWorkingSet;
  assert.deepEqual({
    backgroundSaved: saved.some(item => item.sessionId === SID),
    backgroundNotice: !!h.dom.window.document.querySelector('[data-notice-id="Restore:background"]'),
    chosenPart: saved.find(item => item.sessionId === OLD)?.chosenPart,
  }, { backgroundSaved: false, backgroundNotice: false, chosenPart: SID },
  'choosing another part must remove the background saved entry and notice');
}

for (const surface of ['first chooser', 'startup notice']) {
  test('1456 round3 N6 ' + surface + ' removes the background saved entry and notice', async t => {
    const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: '/project' };
    const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
    for (const id of [SID, OLD]) Object.assign(h.rows.get(id), {
      headSessionId: id, mergedMemberIds: [id === SID ? OLD : SID],
    });
    h.ctx.api.restoreBackgroundJob = async () => ({ action: 'refuse', jobId: ID,
      reason: 'failed job', code: 'background-resume-available', resume: { sessionId: SID, cwd: h.root } });
    await h.restore();
    const notice = vm.runInContext("appNoticeEntries.get('Restore:background').options", h.ctx, { filename: __filename });
    assert.equal(notice.actionLabel, 'Resume in background');
    assert.equal(h.settings().openWorkingSet.some(item => item.sessionId === SID), true);
    const verbs = [];
    h.ctx.api.bgAgentVerb = async verb => { verbs.push(verb); return { ok: false }; };
    h.ctx.appChoose = async () => ({ choice: 'part:' + OLD });
    await settles1459(surface === 'first chooser' ? h.app.openSession(h.rows.get(OLD)) : notice.onAction(),
      surface + ' must settle after choosing another part');
    assert.deepEqual(verbs, [], 'choosing another part must not respawn or resume the background job');
    assert.equal(h.spawned.length, 1);
    assert.equal(h.spawned[0].id, OLD);
    await assertAlternativeReleased1456(h);
  });
}

for (const outcome of ['cancel', 'open failure']) {
  test('1456 round3 N6 startup alternative retains the background entry and notice on ' + outcome, async t => {
    const item = { sessionId: SID, bg: true, attachJobId: ID, projectPath: '/project' };
    const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries: [item] });
    Object.assign(h.rows.get(SID), { headSessionId: SID, mergedMemberIds: [OLD] });
    h.ctx.api.restoreBackgroundJob = async () => ({ action: 'refuse', jobId: ID,
      reason: 'failed job', code: 'background-resume-available', resume: { sessionId: SID, cwd: h.root } });
    await h.restore();
    const notice = vm.runInContext("appNoticeEntries.get('Restore:background').options", h.ctx, { filename: __filename });
    h.ctx.appChoose = async () => outcome === 'cancel' ? null : { choice: 'part:' + OLD };
    h.ctx.api.openTerminal = async () => ({ ok: false, error: 'terminal unavailable' });
    await notice.onAction();
    await h.app.persistWorkingSet();
    assert.equal(h.settings().openWorkingSet.some(item => item.sessionId === SID && item.bg), true);
    assert.ok(h.dom.window.document.querySelector('[data-notice-id="Restore:background"]'));
  });
}

for (const check of ['error', 'immediate retry']) {
  test('1456 round3 N7 not-started Respawn again preserves ' + check, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(t);
    assert.equal((await f.verb('resume-background')).ok, true);
    const runner = f.options.runClaude;
    let attempts = 0;
    f.options.runClaude = async (argv, opts) => {
      if (argv[0] !== 'respawn') return runner(argv, opts);
      attempts++;
      return { code: null, stdout: '', stderr: 'claude not found', notStarted: true };
    };
    f.boot();
    const first = await f.verb('respawn', ID, { confirmResumed: true });
    assert.equal(first.ok, false);
    assert.equal(first.code, undefined, 'an already-resumed job has no resume offer code');
    assert.equal(first.resumedAs.id, 'abcdef12');
    if (check === 'error') {
      assert.equal(first.error, 'claude not found', 'a not-started Respawn again must keep its definitive error');
      assert.equal(first.notStarted, true, 'runVerb must pass notStarted to IPC');
    } else {
      await f.verb('respawn', ID, { confirmResumed: true });
      assert.equal(attempts, 2, 'a not-started Respawn again must allow retry without the 15 second hold');
    }
  });
}

for (const outcome of ['attach succeeds', 'refused then cancel']) {
  test('1456 round4 R1 two saved background tabs: ' + outcome, async t => {
    const otherJob = '01f5f829';
    const savedEntries = [
      { sessionId: SID, bg: true, attachJobId: ID, projectPath: '/project' },
      { sessionId: OLD, bg: true, attachJobId: otherJob, projectPath: '/project' },
    ];
    const live = {};
    const h = setup(t, { [SID]: [], [OLD]: [] }, { savedEntries, live });
    for (const id of [SID, OLD]) Object.assign(h.rows.get(id), {
      name: id === OLD ? 'other' : 'first', headSessionId: id,
      mergedMemberIds: [id === SID ? OLD : SID],
      conversationParts: [{ sessionId: SID, name: 'first' }, { sessionId: OLD, name: 'other' }],
    });
    const refusal = id => ({ action: 'refuse', jobId: id === SID ? ID : otherJob,
      recovery: 'respawn', reason: 'failed job', ...(id === SID
        ? { code: 'background-resume-available', resume: { sessionId: SID, cwd: h.root } } : {}) });
    h.ctx.api.restoreBackgroundJob = async id => refusal(id);
    await h.restore();
    const before = h.settings().openWorkingSet;
    assert.deepEqual(before.map(item => item.sessionId).sort(), [SID, OLD].sort());
    const notice = vm.runInContext("appNoticeEntries.get('Restore:background').options", h.ctx, { filename: __filename });
    const first = notice.members.find(member => member.session.sessionId === SID);
    assert.equal(first.actionLabel, 'Resume in background');
    const restores = [], questions = [], results = [], verbs = [];
    h.ctx.api.restoreBackgroundJob = async id => {
      restores.push(id);
      return outcome === 'attach succeeds' && id === OLD
        ? { action: 'attach', sessionId: OLD, jobId: otherJob } : refusal(id);
    };
    if (outcome === 'attach succeeds') live[OLD] = { kind: 'bg', jobId: otherJob, cwd: h.root };
    h.ctx.api.bgAgentVerb = async verb => { verbs.push(verb); return { ok: false }; };
    h.ctx.appChoose = async question => {
      questions.push(question);
      return questions.length === 1 ? { choice: 'part:' + OLD } : null;
    };
    const openSession = h.ctx.openSession;
    t.mock.method(h.ctx, 'openSession', async (...args) => {
      const result = await openSession(...args);
      results.push(result);
      return result;
    });
    await first.onAction();
    assert.ok(questions[0].options.some(option => option.id === 'part:' + OLD && /other/.test(option.label)));
    assert.deepEqual(restores, [OLD], 'the abandoned job must not be prepared again');
    assert.deepEqual(verbs, [], 'choosing another part or cancelling must not respawn');
    await h.app.persistWorkingSet();
    if (outcome === 'attach succeeds') {
      assert.equal(questions.length, 1);
      assert.equal(h.spawned.length, 1);
      assert.equal(h.spawned[0].id, OLD);
      assert.equal(h.spawned[0].options.type, 'attach');
      assert.equal(h.spawned[0].options.jobId, otherJob);
      assert.deepEqual(h.settings().openWorkingSet.map(item => item.sessionId), [OLD]);
      assert.equal(h.settings().openWorkingSet[0].bg, true);
      assert.equal(h.dom.window.document.querySelector('[data-notice-id="Restore:background"]'), null,
        'successful attachment must clear the abandoned and selected restore notices');
    } else {
      assert.equal(questions.length, 2);
      assert.deepEqual(results, [false], 'cancelled alternative open must return false');
      assert.deepEqual(h.spawned, []);
      assert.deepEqual(h.settings().openWorkingSet, before, 'cancellation must preserve both saved background tabs');
      assert.ok(h.dom.window.document.querySelector('[data-notice-id="Restore:background"]'));
    }
  });
}
