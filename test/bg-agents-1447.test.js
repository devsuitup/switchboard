'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { extractFunction } = require('./app-source');
const { setupSidebarDom } = require('./dom-setup');
const openStore = require('./fixtures/conversation-store.cjs');
const bg = require('../src/main/bg-agents/bg-agents');
const roster = require('../src/main/bg-agents/bg-agents-roster');
const ID = 'e8b5a6b2';
const SID = 'e8b5a6b2-1111-4111-8111-111111111111';
const CLI_ERROR = "couldn't confirm e8b5a6b2 was stopped — the background service may be restarting. Try again in a moment.";
const FRENCH = 'bash: impossible de régler le groupe de processus du terminal (-1): Ioctl() inapproprié pour un périphérique\nbash: pas de contrôle de tâche dans ce shell\n';
const DAY = 24 * 60 * 60 * 1000;

function fixture(t, settings = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-1447-')));
  const jobsDir = path.join(dir, 'jobs');
  const jobDir = path.join(jobsDir, ID);
  fs.mkdirSync(jobDir, { recursive: true });
  const file = path.join(jobDir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ id: ID, sessionId: SID, name: 'slack-migration', state: 'blocked' }));
  const old = new Date(Date.now() - 10 * DAY);
  fs.utimesSync(file, old, old);
  const calls = [], descriptors = [];
  let descriptorError = false;
  const options = { jobsDir, homeDir: dir, ...settings,
    resolveProjectRoots: async () => null,
    runClaude: async (argv, opts) => {
      calls.push({ argv, opts });
      return argv[0] === 'agents' ? { code: 0, stdout: '[]', stderr: '' }
        : { code: 1, stdout: '', stderr: FRENCH + CLI_ERROR };
    },
    cliSessionState: { readAllDescriptors: () => { if (descriptorError) throw new Error('unreadable'); return descriptors; },
      ensureWatching() {}, onDescriptorsChanged: () => () => {} },
  };
  const boot = () => { bg.init(options); bg.start(); };
  boot();
  t.after(() => { bg.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { file, calls, descriptors, boot, sessionState: options.cliSessionState, dir, unreadable: value => { descriptorError = value; } };
}

function ui(t, entry) {
  const h = setupSidebarDom();
  t.after(() => h.destroy());
  h.evalPublic('agents-view.js');
  h.window.applyAgentsSnapshot({ roster: [entry], daemonReachable: true });
  const row = { sessionId: SID, identityJobId: ID, identitySessionId: SID, bgJobId: ID, bgSessionId: SID,
    name: 'slack-migration', projectPath: '/project', modified: '2026-01-01T00:00:00Z' };
  h.window.sessionMap.set(SID, row);
  const project = { folder: '-project', projectPath: '/project', sessions: [row] };
  return { ...h, row, project };
}
const stale = { id: ID, sessionId: SID, name: 'slack-migration', kind: 'background', state: 'blocked', hosted: true,
  stale: true, hasLiveProcess: false, canDismiss: true, stateMtimeMs: 1 };

test('1447 only recognized shell job-control prologues are removed', () => {
  assert.equal(roster.stripShellNoise(FRENCH + CLI_ERROR), CLI_ERROR);
  assert.equal(roster.stripShellNoise('/bin/bash: beliebige Meldung\n' + CLI_ERROR), '/bin/bash: beliebige Meldung\n' + CLI_ERROR);
  assert.equal(roster.stripShellNoise('bash: claude: command not found'), 'bash: claude: command not found');
  assert.equal(roster.stripShellNoise(CLI_ERROR + '\nbash: diagnostic inside CLI output'), CLI_ERROR + '\nbash: diagnostic inside CLI output');
});

test('1447 verb child keeps PATH and login flags while forcing C locale', async () => {
  const filename = path.join(__dirname, '../main.js');
  const source = extractFunction(fs.readFileSync(filename, 'utf8'), 'runClaudeCommand');
  const shells = require('../src/main/terminals/shell-profiles');
  let launch;
  const context = vm.createContext({ path, setTimeout, clearTimeout, isWindows: false,
    cleanPtyEnv: { PATH: '/custom/bin:/usr/bin', LANG: 'fr_FR.UTF-8', LC_ALL: 'fr_FR.UTF-8', KEEP: 'yes' },
    getSetting: () => ({}), SETTING_DEFAULTS: {}, resolveShell: () => ({ path: '/bin/bash' }),
    shellArgs: shells.shellArgs, quoteArgvForShell: shells.quoteArgvForShell,
    spawnChild: (program, args, options) => {
      launch = { program, args, options };
      const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      queueMicrotask(() => child.emit('close', 1)); return child;
    },
  });
  vm.runInContext(source, context, { filename });
  await context.runClaudeCommand(['stop', ID], { cwd: '/project', timeout: 1000, env: { LC_ALL: 'C' } });
  assert.equal(launch.options.env.LC_ALL, 'C', 'verb shell uses the C locale');
  assert.equal(launch.options.env.LANG, 'fr_FR.UTF-8');
  assert.equal(launch.options.env.PATH, '/custom/bin:/usr/bin');
  assert.equal(launch.options.env.KEEP, 'yes');
  assert.deepEqual(Array.from(launch.args.slice(0, 3)), ['-l', '-i', '-c']);
});

test('1447 failing Stop returns only CLI error and enables dismissal without a process', async t => {
  const f = fixture(t);
  await bg.reconcile();
  const result = await bg.runVerb('stop', ID);
  assert.equal(result.error, CLI_ERROR, 'Stop displays only the CLI message');
  assert.equal(f.calls.find(c => c.argv[0] === 'stop').opts.env.LC_ALL, 'C');
  assert.equal(bg.getSnapshot().roster[0].canDismiss, true, 'failed Stop offers dismissal');
});

test('1447 old process-free blocked job becomes stale; fresh and live jobs do not', async t => {
  const f = fixture(t);
  assert.equal((await bg.reconcile()).roster[0].stale, true, 'ten-day blocked job is stale');
  f.descriptors.push({ kind: 'bg', jobId: ID, sessionId: SID, pid: 123, status: 'waiting' });
  assert.equal((await bg.reconcile()).roster[0].stale, false);
  f.descriptors.length = 0;
  const now = new Date(); fs.utimesSync(f.file, now, now);
  assert.equal((await bg.reconcile()).roster[0].stale, false);
});

test('1447 stale threshold is 24 hours with an inclusive boundary', () => {
  assert.equal(roster.ORPHANED_JOB_MS, DAY, 'named stale threshold');
  const now = 20 * DAY;
  for (const [age, expected] of [[DAY - 1, false], [DAY, true]]) {
    const entry = roster.mergeRoster({ jobs: new Map([[ID, { sessionId: SID, state: 'blocked', stateMtimeMs: now - age }]]), descriptors: [], now })[0];
    assert.equal(entry.stale, expected);
  }
});

test('1447 dismissal persists through the settings store and revives on mtime or process', { skip: !openStore.supported && 'SQLite unavailable on this Node version' }, async t => {
  const dbDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-1447-db-')));
  const previous = process.env.SWITCHBOARD_DATA_DIR;
  process.env.SWITCHBOARD_DATA_DIR = dbDir;
  let store = openStore();
  t.after(() => { store.closeDb(); process.env.SWITCHBOARD_DATA_DIR = previous; fs.rmSync(dbDir, { recursive: true, force: true }); });
  const f = fixture(t, { getSetting: key => store.getSetting(key), setSetting: (key, value) => store.setSetting(key, value),
    deleteSetting: key => store.deleteSetting(key) });
  const original = fs.readFileSync(f.file);
  assert.equal((await bg.runVerb('dismiss', ID)).ok, false, 'must first fail Stop');
  await bg.runVerb('stop', ID);
  assert.equal((await bg.runVerb('dismiss', ID)).ok, true, 'process-free failed Stop can be dismissed');
  assert.equal(bg.getSnapshot().roster[0].dismissed, true);
  assert.deepEqual(fs.readFileSync(f.file), original, 'dismiss never edits the job file');
  assert.equal(f.calls.some(c => c.argv[0] === 'dismiss' || c.argv[0] === 'rm'), false);
  bg.stop(); store.closeDb(); store = openStore(); f.boot();
  assert.equal((await bg.reconcile()).roster[0].dismissed, true, 'settings survive restart');
  const changed = new Date(Date.now() - 2 * DAY); fs.utimesSync(f.file, changed, changed);
  assert.equal((await bg.reconcile()).roster[0].dismissed, false, 'new mtime revives row');
  await bg.runVerb('stop', ID); assert.equal((await bg.runVerb('dismiss', ID)).ok, true);
  f.descriptors.push({ kind: 'bg', jobId: ID, sessionId: SID, pid: 123 });
  assert.equal((await bg.reconcile()).roster[0].dismissed, false, 'new process revives row');
  f.descriptors.length = 0;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await bg.reconcile()).roster[0].dismissed, false, 'returning process permanently clears dismissal');
});

test('1447 dismissal refuses a process that returned after Stop or unreadable descriptors', async t => {
  const f = fixture(t);
  await bg.runVerb('stop', ID);
  assert.equal(bg.getSnapshot().roster[0].canDismiss, true);
  f.descriptors.push({ kind: 'interactive', sessionId: SID, pid: 123 });
  assert.equal((await bg.runVerb('dismiss', ID)).ok, false);
  f.descriptors.length = 0; f.unreadable(true);
  assert.equal((await bg.runVerb('dismiss', ID)).ok, false);
});

test('1447 Agents and sidebar label stale jobs distinctly from live blocked jobs', t => {
  const h = ui(t, stale);
  const list = h.document.createElement('div'); list.innerHTML = h.window.renderAgentRow(stale);
  assert.match(list.querySelector('.agents-row-state').textContent, /Stale/);
  assert.equal(list.querySelector('.session-icon').classList.contains('running'), false);
  const item = h.sidebar.buildSessionItem(h.row);
  assert.equal(item.querySelector('.session-status').textContent, 'Stale');
  const live = { ...stale, stale: false, hasLiveProcess: true, canDismiss: false };
  h.window.applyAgentsSnapshot({ roster: [live] });
  assert.equal(h.window.agentStateMeta(live).label, 'Blocked');
});

test('1447 both views offer explicit hide-only dismissal after failed Stop', async t => {
  const h = ui(t, stale);
  const detail = h.document.createElement('div'); detail.innerHTML = h.window.renderAgentDetail(stale);
  const button = detail.querySelector('[data-verb="dismiss"]');
  assert.ok(button, 'Agents offers Dismiss after failed Stop');
  assert.match(button.title, /hide/i); assert.match(button.title, /does not stop or delete/i);
  h.sidebar.renderProjects([h.project], true);
  const sidebarButton = h.document.querySelector('.session-dismiss-bg-btn');
  assert.ok(sidebarButton, 'sidebar offers Dismiss after failed Stop');
  const calls = []; let confirmation;
  h.window.appConfirm = async options => { confirmation = options; return true; };
  h.window.api.bgAgentVerb = async (verb, id) => { calls.push([verb, id]); return { ok: true }; };
  h.window.api.getBgAgents = async () => ({ roster: [{ ...stale, dismissed: true }] });
  await sidebarButton.onclick({ stopPropagation() {} });
  assert.deepEqual(calls, [['dismiss', ID]]);
  assert.match(confirmation.message, /does not stop or delete/i);
});

test('1447 dismissed rows disappear in Agents and sidebar and reappear on new snapshot', t => {
  const h = ui(t, { ...stale, dismissed: true });
  assert.equal(h.read('agentsRoster.length'), 0, 'Agents hides dismissed row');
  h.sidebar.renderProjects([h.project], true);
  assert.equal(h.document.querySelectorAll('.session-item').length, 0, 'sidebar hides dismissed row');
  h.window.applyAgentsSnapshot({ roster: [stale] });
  h.sidebar.renderProjects([h.project], true);
  assert.equal(h.document.querySelectorAll('.session-item').length, 1);
  h.window.applyAgentsSnapshot({ roster: [{ ...stale, dismissed: true }] });
  h.window.activePtyIds.add(SID);
  h.sidebar.renderProjects([h.project], true);
  assert.equal(h.document.querySelectorAll('.session-item').length, 1, 'never hide a local live session');
});


test('1447 command-not-found survives when more stderr follows', () => {
  const error = 'bash: line 1: claude: command not found\nCheck PATH and retry';
  assert.equal(roster.stripShellNoise(error), error, 'real shell error must survive');
  assert.equal(roster.stripShellNoise(FRENCH + error), error);
});

test('1447 daemon roster worker keeps an old job attachable without a descriptor', async t => {
  const f = fixture(t);
  const daemonShort = 'abcdef12';
  const raw = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  fs.writeFileSync(f.file, JSON.stringify({ ...raw, daemonShort }));
  const old = new Date(Date.now() - 10 * DAY); fs.utimesSync(f.file, old, old);
  const procStart = String(BigInt(Date.now()) * 10000n + 116444736000000000n);
  fs.mkdirSync(path.join(f.dir, 'daemon'));
  fs.writeFileSync(path.join(f.dir, 'daemon', 'roster.json'), JSON.stringify({ proto: 1,
    updatedAt: new Date().toISOString(), workers: { [daemonShort]: { pid: 123, procStart } } }));
  f.sessionState.refreshProcessTable = async () => {};
  f.sessionState.readWorkerProcessEvidence = () => ({ processTableFresh: true,
    tableEntry: pid => pid === 123 ? { created: procStart } : undefined });
  const entry = (await bg.reconcile()).roster[0];
  assert.equal(entry.stale, false, 'a roster.json live worker is never stale');
  assert.equal(entry.hasLiveProcess, true);
  const h = ui(t, entry);
  assert.equal(h.window.agentVerbAvailability(entry, true).attach, true);
  assert.equal(h.read('bgAgentSessionIds').has(SID), true, 'sidebar keeps click-to-attach');
  await bg.runVerb('stop', ID);
  assert.equal(bg.getSnapshot().roster[0].canDismiss, false, 'live daemon worker cannot be dismissed');
  f.sessionState.readWorkerProcessEvidence = () => ({ processTableFresh: true,
    tableEntry: () => ({ created: String(BigInt(procStart) + 100000000n) }) });
  assert.equal((await bg.reconcile()).roster[0].stale, true, 'reused PID is not a live carrier');
});

test('1447 job revisions normalize raw and roster UUIDs identically', () => {
  const filename = path.join(__dirname, '../src/main/bg-agents/bg-agents.js');
  const context = vm.createContext({ require: createRequire(filename), module: { exports: {} },
    upper: { sessionId: SID.toUpperCase(), stateMtimeMs: 42 }, lower: { sessionId: SID, stateMtimeMs: 42 } });
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  assert.equal(vm.runInContext('jobRevision(upper)', context), vm.runInContext('jobRevision(lower)', context),
    'raw uppercase UUID and roster UUID must share one revision');
});

test('1447 uppercase UUID still offers Dismiss after failed Stop', async t => {
  const f = fixture(t, { setSetting: async () => {} });
  const raw = JSON.parse(fs.readFileSync(f.file, 'utf8'));
  fs.writeFileSync(f.file, JSON.stringify({ ...raw, sessionId: SID.toUpperCase() }));
  await bg.runVerb('stop', ID);
  assert.equal(bg.getSnapshot().roster[0].canDismiss, true);
  assert.equal((await bg.runVerb('dismiss', ID)).ok, true);
});

test('1447 reconcile sweeps orphan dismissal keys through the settings writer',
  { skip: !openStore.supported && 'SQLite unavailable on this Node version' }, async t => {
    const dbDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bg-1447-sweep-')));
    const previous = process.env.SWITCHBOARD_DATA_DIR;
    process.env.SWITCHBOARD_DATA_DIR = dbDir;
    const store = openStore();
    t.after(() => { store.closeDb(); process.env.SWITCHBOARD_DATA_DIR = previous; fs.rmSync(dbDir, { recursive: true, force: true }); });
    const removed = [];
    const f = fixture(t, { getSetting: key => store.getSetting(key), setSetting: (key, value) => store.setSetting(key, value),
      listSettingKeys: prefix => store.listSettingKeys(prefix),
      deleteSetting: async key => { removed.push(key); store.deleteSetting(key); } });
    await bg.runVerb('stop', ID);
    await bg.runVerb('dismiss', ID);
    const saved = store.getSetting('dismissedBgJob:' + ID);
    store.setSetting('dismissedBgJob:deadbeef', 'orphan');
    store.setSetting('continuationChoice:deadbeef', 'untouched');
    await bg.reconcile();
    assert.equal(store.getSetting('dismissedBgJob:deadbeef'), null, 'orphan dismissal must be swept');
    assert.equal(store.getSetting('dismissedBgJob:' + ID), saved, 'existing job dismissal persists');
    assert.equal(store.getSetting('continuationChoice:deadbeef'), 'untouched');
    bg.stop(); fs.rmSync(path.dirname(f.file), { recursive: true }); f.boot();
    await bg.reconcile();
    assert.equal(store.getSetting('dismissedBgJob:' + ID), null, 'deleted job dismissal is swept after restart');
    assert.deepEqual(removed, ['dismissedBgJob:deadbeef', 'dismissedBgJob:' + ID]);
  });

test('1447 sidebar session lookup avoids rescanning background entries per row', t => {
  const h = ui(t, stale);
  const entries = h.read('bgActivityEntries');
  const values = entries.values.bind(entries);
  let scans = 0;
  entries.values = () => { scans++; return values(); };
  for (let i = 0; i < 50; i++) h.window.backgroundRowEntry({ sessionId: 'unrelated-' + i });
  assert.equal(h.window.backgroundRowEntry({ sessionId: SID.toUpperCase() }).id, ID);
  assert.equal(scans, 0, 'non-background rows must not scan the roster');
  h.window.applyAgentsSnapshot({ roster: [stale, { ...stale, id: 'abcdef12' }] });
  assert.equal(h.window.backgroundRowEntry({ sessionId: SID }), null, 'ambiguous session stays unmatched');
  h.window.applyAgentsSnapshot({ roster: [] });
  assert.equal(h.window.backgroundRowEntry({ sessionId: SID }), null, 'index clears with snapshot');
});
