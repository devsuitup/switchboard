'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupSidebarDom, makeSampleProject } = require('./dom-setup');

function setup(t, { extra = [], preview = {}, deleteResult = {} } = {}) {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  const calls = { deleteSession: [], preview: [], stopSession: [], loadProjects: 0 };
  const modified = new Date().toISOString();
  const rows = [{ sessionId: 'A' }, { sessionId: 'B' }, ...extra]
    .map(row => ({ projectPath: '/project', summary: `Summary ${row.sessionId}`, modified, ...row }));
  for (const row of rows) ctx.window.sessionMap.set(row.sessionId, row);
  ctx.window.cachedAllProjects = [makeSampleProject({ sessions: rows })];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  ctx.window.api.bgAgentLiveJob = async () => ({ known: true, job: null });
  ctx.window.api.stopSession = async id => { calls.stopSession.push(id); return { ok: true }; };
  ctx.window.api.deleteSessionPreview = async id => {
    calls.preview.push(id);
    return preview[id] ?? { ok: true, partIds: [id], parts: 1, transcripts: 2, subagents: 1, running: false };
  };
  ctx.window.api.deleteSession = async (id, partIds) => {
    calls.deleteSession.push([id, [...partIds]]);
    return deleteResult[id] ?? { ok: true };
  };
  ctx.window.loadProjects = () => { calls.loadProjects++; };
  ctx.window.sessionSelection.clear();
  return { ...ctx, calls, sel: ctx.window.sessionSelection };
}

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
}

const bar = ctx => ctx.document.getElementById('session-selection-bar');
const button = (ctx, text) => [...bar(ctx).querySelectorAll('button')].find(b => b.textContent.startsWith(text));
const overlay = ctx => ctx.document.querySelector('.modal-overlay');
const notice = ctx => ctx.document.querySelector('[data-notice-id="bulk-delete"]');
const select = (ctx, ...ids) => ctx.sel.add(ids.map(id => ctx.window.sessionMap.get(id)));

async function clickDelete(ctx) {
  button(ctx, 'Delete').click();
  await settle();
}

test('the Delete button is offered with the per-row eligibility and reasons', t => {
  const ctx = setup(t, { extra: [{ sessionId: 'R', remoteAlias: 'box' }, { sessionId: 'N', canLaunch: false }] });
  const action = ctx.read('SESSION_GROUP_ACTIONS').find(a => a.id === 'delete');
  assert.equal(action.label, 'Delete');
  assert.equal(action.eligible(ctx.window.sessionMap.get('A')), true);
  assert.equal(action.eligible(ctx.window.sessionMap.get('R')), 'remote sessions cannot be deleted from here');
  assert.equal(action.eligible(ctx.window.sessionMap.get('N')), 'this session cannot be deleted from Switchboard');
  assert.equal(action.eligible({ sessionId: 'T', type: 'terminal' }), 'this session cannot be deleted from Switchboard');
  select(ctx, 'A', 'R');
  assert.equal(button(ctx, 'Delete').textContent, 'Delete (1)');
});

test('running rows are set aside and listed with their reason', async t => {
  const ctx = setup(t);
  ctx.window.activePtyIds.add('A');
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  const dialog = overlay(ctx);
  assert.ok(dialog, 'a confirmation opens');
  assert.match(dialog.textContent, /Summary B/);
  assert.match(dialog.textContent, /Set aside/);
  assert.match(dialog.textContent, /Summary A[^]*still running in this window/);
  assert.deepEqual(ctx.calls.preview, ['B'], 'a set-aside row is not previewed');
  dialog.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['B', ['B']]]);
  assert.deepEqual(ctx.calls.stopSession, [], 'a running session is never stopped');
  assert.equal(ctx.window.sessionMap.has('A'), true);
});

test('a selected row that the Delete button would not offer is set aside with its reason', async t => {
  const ctx = setup(t, { extra: [{ sessionId: 'R', remoteAlias: 'box' }] });
  select(ctx, 'A', 'R');
  await clickDelete(ctx);
  const dialog = overlay(ctx);
  assert.match(dialog.textContent, /Summary R[^]*remote sessions cannot be deleted from here/);
  assert.deepEqual(ctx.calls.preview, ['A']);
  dialog.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['A', ['A']]]);
});

test('a preview refusal sets the row aside', async t => {
  const ctx = setup(t, { preview: { B: { ok: false, error: 'x' } } });
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  const dialog = overlay(ctx);
  assert.match(dialog.textContent, /Set aside/);
  assert.match(dialog.textContent, /Summary B: x/);
  dialog.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['A', ['A']]]);
});

test('a preview that throws sets the row aside and the rest still runs', async t => {
  const ctx = setup(t);
  const previous = ctx.window.api.deleteSessionPreview;
  ctx.window.api.deleteSessionPreview = async id => {
    if (id === 'A') throw new Error('preview disconnected');
    return previous(id);
  };
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  assert.match(overlay(ctx).textContent, /Summary A: preview disconnected/);
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['B', ['B']]]);
});

test('confirmation totals files and subagents', async t => {
  const ctx = setup(t);
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  const text = overlay(ctx).textContent;
  assert.match(text, /2 conversations/);
  assert.match(text, /4 files on disk/);
  assert.match(text, /2 subagent transcripts/);
  assert.match(text, /permanently/);
  assert.match(text, /cannot be undone/);
  assert.match(text, /Archive/);
  assert.ok(overlay(ctx).querySelector('.choice-dialog-confirm').textContent.includes('Delete permanently'));
});

test('each row is deleted with its own preview part ids', async t => {
  const ctx = setup(t, { preview: { A: { ok: true, partIds: ['A', 'A2'], parts: 2, transcripts: 2, subagents: 0 } } });
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['A', ['A', 'A2']], ['B', ['B']]]);
});

test('one failure does not stop the batch', async t => {
  const ctx = setup(t, { deleteResult: { A: { ok: false, error: 'changed' } } });
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession.map(([id]) => id), ['A', 'B']);
  assert.equal(ctx.window.sessionMap.has('B'), false, 'the deleted row is forgotten');
  assert.equal(ctx.window.sessionMap.has('A'), true);
  const text = notice(ctx).textContent;
  assert.match(text, /1 session deleted\./);
  assert.match(text, /Summary A: changed/);
  assert.equal(notice(ctx).dataset.kind, 'error');
  assert.equal(ctx.calls.loadProjects, 1);
  assert.equal(ctx.sel.size(), 0, 'the selection is cleared after a confirmed run');
});

test('a fully successful run shows an info notice', async t => {
  const ctx = setup(t);
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.match(notice(ctx).textContent, /2 sessions deleted\./);
  assert.equal(notice(ctx).dataset.kind, 'info');
  assert.equal(ctx.calls.loadProjects, 1);
});

test('a row that starts running after the confirmation is not deleted', async t => {
  const ctx = setup(t);
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  ctx.window.activePtyIds.add('A');
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['B', ['B']]]);
  assert.match(notice(ctx).textContent, /Summary A[^]*still running in this window/);
});

test('the Delete count leaves out running rows', t => {
  const ctx = setup(t);
  ctx.window.activePtyIds.add('A');
  select(ctx, 'A', 'B');
  assert.equal(button(ctx, 'Delete').textContent, 'Delete (1)');
  ctx.window.activePtyIds.add('B');
  ctx.window.renderSelectionBar();
  assert.equal(button(ctx, 'Delete').textContent, 'Delete (0)');
  assert.equal(button(ctx, 'Delete').disabled, true);
});

test('nothing eligible shows an error notice and no dialog', async t => {
  const ctx = setup(t);
  ctx.window.activePtyIds.add('A');
  ctx.window.activePtyIds.add('B');
  select(ctx, 'A', 'B');
  await ctx.window.bulkDeleteSessions(ctx.sel.sessions());
  await settle();
  assert.equal(overlay(ctx), null);
  assert.equal(notice(ctx).dataset.kind, 'error');
  assert.match(notice(ctx).textContent, /Summary A[^]*still running/);
  assert.match(notice(ctx).textContent, /Summary B[^]*still running/);
  assert.deepEqual(ctx.calls.deleteSession, []);
  assert.equal(ctx.calls.loadProjects, 0);
});

test('a selected row whose project became missing is set aside, not deleted', async t => {
  const ctx = setup(t);
  select(ctx, 'A', 'B');
  const a = ctx.window.sessionMap.get('A');
  const b = ctx.window.sessionMap.get('B');
  ctx.window.cachedAllProjects = [
    makeSampleProject({ projectPath: '/gone', missing: true, sessions: [a] }),
    makeSampleProject({ sessions: [b] }),
  ];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  assert.equal(ctx.sel.size(), 2, 'the row stays selected');
  assert.equal(button(ctx, 'Delete').textContent, 'Delete (1)');
  await clickDelete(ctx);
  const dialog = overlay(ctx);
  assert.match(dialog.textContent, /Set aside/);
  assert.match(dialog.textContent, /Summary A[^]*project folder no longer exists/);
  assert.deepEqual(ctx.calls.preview, ['B']);
  dialog.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['B', ['B']]]);
  assert.equal(ctx.window.sessionMap.has('A'), true);
});

test('a missing-project row alone deletes nothing', async t => {
  const ctx = setup(t);
  select(ctx, 'A');
  ctx.window.cachedAllProjects = [makeSampleProject({ projectPath: '/gone', missing: true, sessions: [ctx.window.sessionMap.get('A')] })];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  assert.equal(button(ctx, 'Delete').disabled, true);
  await ctx.window.bulkDeleteSessions(ctx.sel.sessions());
  await settle();
  assert.equal(overlay(ctx), null);
  assert.deepEqual(ctx.calls.preview, []);
  assert.deepEqual(ctx.calls.deleteSession, []);
  assert.match(notice(ctx).textContent, /Summary A[^]*project folder no longer exists/);
});

test('a partial failure forgets exactly the removed parts and the rest is deleted', async t => {
  const ctx = setup(t, {
    extra: [{ sessionId: 'A2' }],
    preview: { A: { ok: true, partIds: ['A', 'A2'], parts: 2, transcripts: 2, subagents: 0 } },
    deleteResult: { A: { ok: false, error: 'disk busy', removedPartIds: ['A2'] } },
  });
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, [['A', ['A', 'A2']], ['B', ['B']]]);
  assert.equal(ctx.window.sessionMap.has('A2'), false, 'the removed part is forgotten');
  assert.equal(ctx.window.sessionMap.has('A'), true, 'the part still on disk is kept');
  assert.equal(ctx.window.sessionMap.has('B'), false);
  const text = notice(ctx).textContent;
  assert.match(text, /1 session deleted\./);
  assert.match(text, /Failed:[^]*Summary A: disk busy/);
  assert.equal(ctx.calls.loadProjects, 1);
});

test('a delete that throws is reported and the rest is still deleted', async t => {
  const ctx = setup(t, { extra: [{ sessionId: 'C' }] });
  const previous = ctx.window.api.deleteSession;
  ctx.window.api.deleteSession = async (id, partIds) => {
    if (id === 'B') {
      ctx.calls.deleteSession.push([id, [...partIds]]);
      throw new Error('ipc closed');
    }
    return previous(id, partIds);
  };
  select(ctx, 'A', 'B', 'C');
  await clickDelete(ctx);
  overlay(ctx).querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession.map(([id]) => id), ['A', 'B', 'C']);
  assert.equal(ctx.window.sessionMap.has('A'), false);
  assert.equal(ctx.window.sessionMap.has('B'), true, 'nothing is forgotten for the row that threw');
  assert.equal(ctx.window.sessionMap.has('C'), false);
  const text = notice(ctx).textContent;
  assert.match(text, /2 sessions deleted\./);
  assert.match(text, /Failed:[^]*Summary B: ipc closed/);
  assert.equal(notice(ctx).dataset.kind, 'error');
  assert.equal(ctx.calls.loadProjects, 1);
  assert.equal(ctx.sel.size(), 0);
});

test('cancel deletes nothing', async t => {
  const ctx = setup(t);
  select(ctx, 'A', 'B');
  await clickDelete(ctx);
  overlay(ctx).querySelector('.choice-dialog-cancel').click();
  await settle();
  assert.deepEqual(ctx.calls.deleteSession, []);
  assert.equal(ctx.calls.loadProjects, 0);
  assert.equal(ctx.sel.size(), 2, 'the selection is kept on cancel');
  assert.equal(notice(ctx), null);
});

test('a group action that throws is reported and the bar is usable again', async t => {
  const ctx = setup(t);
  select(ctx, 'A');
  await ctx.window.runSessionGroupAction({
    id: 'boom', label: 'Boom', eligible: () => true,
    run: async () => { throw new Error('kaboom'); },
  });
  const shown = ctx.document.querySelector('[data-notice-id="session-group-boom"]');
  assert.ok(shown, 'the failure is shown');
  assert.equal(shown.dataset.kind, 'error');
  assert.match(shown.textContent, /Boom failed[^]*kaboom/);
  assert.equal(button(ctx, 'Delete').disabled, false);
});
