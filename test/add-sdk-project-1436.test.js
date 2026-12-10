'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const openStore = require('./fixtures/conversation-store.cjs');
const workerHarness = require('./fixtures/project-deletion-worker.cjs');
const { createSessionIndexWriter } = require('../session-index-writer');
const { encodeProjectPath } = require('../encode-project-path');
const { readSessionFile } = require('../read-session-file');
const { loadProjectActionHandlers } = require('./project-action-harness');
const { fixture: openTrigger } = require('./fixtures/trigger-open.cjs');
const supported = { skip: !openStore.supported && 'SQLite needs Node 22 or a matching native ABI' };

function freshCache() {
  const filename = require.resolve('../session-cache');
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: createRequire(filename), module, exports: module.exports, __dirname: path.dirname(filename),
    process, console, Buffer, structuredClone, setTimeout, clearTimeout, setImmediate,
  }, { filename });
  return module.exports;
}

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'added-sdk-1436-'));
  const previousData = process.env.SWITCHBOARD_DATA_DIR;
  process.env.SWITCHBOARD_DATA_DIR = path.join(dir, 'data');
  const projectsDir = path.join(dir, 'transcripts');
  let db = openStore(), reader, cache, writer;
  db.setSetting('global', { hideSdkSessions: true });
  const projects = ['added', 'never-added'].map((name, i) => {
    const projectPath = path.join(dir, name), folder = encodeProjectPath(projectPath);
    const sessionId = '12345678-1234-1234-1234-123456789ab' + i;
    fs.mkdirSync(projectPath);
    fs.mkdirSync(path.join(projectsDir, folder), { recursive: true });
    const transcript = path.join(projectsDir, folder, sessionId + '.jsonl');
    const entries = [
      { type: 'user', message: { role: 'user', content: 'Review this project' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } },
    ].map(entry => ({ ...entry, cwd: projectPath, sessionId, entrypoint: 'sdk-cli', timestamp: '2026-12-10T09:00:00.000Z' }));
    fs.writeFileSync(transcript, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    db.upsertCachedSessions([readSessionFile(transcript, folder, projectPath)]);
    db.setFolderMeta(folder, projectPath, 0);
    return { projectPath, folder, sessionId, transcript };
  });
  db.setInitialScanComplete();
  const initReader = () => {
    cache = freshCache();
    cache.init({ PROJECTS_DIR: projectsDir, activeSessions: new Map(), getMainWindow: () => null,
      log: console, db: reader });
    cache.setRemoteRoots(new Map());
  };
  const start = async () => {
    reader = openStore({ readonly: true });
    const worker = workerHarness(db);
    worker.client.requestForWorkflow = (_lease, ...args) => worker.client.request(...args);
    writer = createSessionIndexWriter({ client: worker.client, readonlyBackend: reader }, freshCache());
    await writer.ready;
    writer.initializeCache({ PROJECTS_DIR: projectsDir, activeSessions: new Map(), getMainWindow: () => null, log: console });
    initReader();
  };
  t.after(() => {
    reader?.closeDb(); db.closeDb();
    if (previousData === undefined) delete process.env.SWITCHBOARD_DATA_DIR;
    else process.env.SWITCHBOARD_DATA_DIR = previousData;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await start();
  const filename = require.resolve('../main');
  const source = fs.readFileSync(filename, 'utf8');
  const startAt = source.indexOf("ipcMain.handle('add-project'");
  assert.ok(startAt >= 0);
  let add;
  vm.runInNewContext(source.slice(startAt, source.indexOf('\n});', startAt) + 4), {
    fs, path, PROJECTS_DIR: projectsDir, encodeProjectPath, require: createRequire(filename),
    writer, scheduleProjects: () => writer.scheduleRegistry(() => []), notifyRendererProjectsChanged() {},
    ipcMain: { handle: (_channel, handler) => { add = handler; } },
  }, { filename });
  const list = () => cache.buildProjectsFromCache(true);
  assert.equal(list().length, 0, 'SDK-only directories are hidden before Add project');
  const added = projects[0];
  const result = await add(null, added.projectPath);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fs.readdirSync(path.dirname(added.transcript)).length, 1, 'Add must not seed a visible transcript');
  return { ...added, list, db: () => db, writer: () => writer,
    remap: (oldPath, newPath) => loadProjectActionHandlers({
      PROJECTS_DIR: projectsDir, writer, notifyRendererProjectsChanged() {},
    }).get('remap-project')(null, oldPath, newPath),
    reload: initReader,
    async restart() { reader.closeDb(); db.closeDb(); db = openStore(); await start(); },
  };
}

for (const stage of ['immediately', 'after reload', 'after restart']) {
  test('Add project lists an SDK-only folder with no visible sessions ' + stage, supported, async t => {
    const h = await setup(t);
    if (stage === 'after reload') h.reload();
    if (stage === 'after restart') await h.restart();
    assert.deepEqual(Array.from(h.list(), project => ({ projectPath: project.projectPath, sessions: Array.from(project.sessions) })),
      [{ projectPath: h.projectPath, sessions: [] }], 'explicitly added SDK-only project must remain listed ' + stage);
    assert.equal(h.db().getCachedSession(h.sessionId).entrypoint, 'sdk-cli');
    await h.writer().hideProject(h.projectPath, 'archive');
    assert.equal(h.list().length, 0, 'explicit addition does not override project archive');
  });
}

test('open --project accepts an explicitly added SDK-only project after restart', supported, async t => {
  const h = await setup(t);
  await h.restart();
  const trigger = openTrigger();
  trigger.ctx.lifecycle.getProjectSnapshot = async () => ({
    allProjects: h.list(), hiddenProjects: [], hiddenProjectKinds: {},
  });
  const result = await trigger.new({ new: { project: h.projectPath, name: 'Task' } });
  assert.equal(result.outcome, 'opened', JSON.stringify(result));
  assert.equal(result.created, true);
  assert.equal(trigger.events.find(event => event[0] === 'renderer')[1].project, h.projectPath);
});

test('remapping a missing added SDK-only project preserves its visibility and every equivalent marker', supported, async t => {
  const h = await setup(t);
  const longOldPath = fs.realpathSync.native(h.projectPath);
  const equivalent = (process.platform === 'win32' ? longOldPath.toUpperCase().replace(/\\/g, '/') : longOldPath) + '/';
  const unrelated = h.projectPath + '-other';
  await h.writer().setSetting('addedProjects', [h.projectPath, equivalent, unrelated]);
  const newPath = path.join(path.dirname(longOldPath), 'remapped');
  fs.mkdirSync(newPath);
  fs.rmdirSync(h.projectPath);
  assert.equal(h.list()[0].missing, true, 'the explicitly added project is missing before remap');

  const result = await h.remap(h.projectPath, newPath);
  assert.equal(result.ok, true, JSON.stringify(result));
  const expected = [{ projectPath: newPath, sessions: [] }];
  const visible = () => Array.from(h.list(), project => ({ projectPath: project.projectPath, sessions: Array.from(project.sessions) }));
  assert.deepEqual(visible(), expected, 'remap must keep the explicitly added SDK-only project visible');
  assert.deepEqual(Array.from(h.db().getSetting('addedProjects')), [newPath, newPath, unrelated],
    'remap must replace every normalized old-path marker and preserve unrelated entries');
  assert.equal(h.db().getSetting('projectRemaps')[h.folder], newPath);
  assert.ok(fs.readFileSync(h.transcript, 'utf8').trim().split('\n').every(line => JSON.parse(line).cwd === newPath));
  assert.equal(h.list()[0].missing, false);
  await h.restart();
  assert.deepEqual(visible(), expected, 'the remapped SDK-only project remains visible after restart');
});
