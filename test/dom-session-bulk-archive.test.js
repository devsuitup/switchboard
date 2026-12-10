'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupSidebarDom, makeSampleProject } = require('./dom-setup');

function setup(t, extra = []) {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  const calls = [];
  const modified = new Date().toISOString();
  const rows = [{ sessionId: 'A' }, { sessionId: 'B' }, ...extra]
    .map(row => ({ projectPath: '/project', summary: `Summary ${row.sessionId}`, modified, ...row }));
  for (const row of rows) ctx.window.sessionMap.set(row.sessionId, row);
  ctx.window.cachedAllProjects = [makeSampleProject({ sessions: rows })];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  ctx.window.api.bgAgentLiveJob = async () => ({ known: true, job: null });
  ctx.window.api.stopSession = async () => ({ ok: true });
  ctx.window.api.archiveSession = async (id, value) => { calls.push(['archive', id, value]); return { ok: true }; };
  ctx.window.sessionSelection.clear();
  return { ...ctx, calls, sel: ctx.window.sessionSelection };
}

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve));
}

const bar = ctx => ctx.document.getElementById('session-selection-bar');
const button = (ctx, text) => [...bar(ctx).querySelectorAll('button')].find(b => b.textContent.startsWith(text));

test('bar shows the count and hidden count', t => {
  const ctx = setup(t);
  assert.equal(bar(ctx).hidden, true);
  ctx.sel.add([ctx.window.sessionMap.get('A'), ctx.window.sessionMap.get('B')]);
  assert.equal(bar(ctx).hidden, false);
  assert.match(bar(ctx).textContent, /2 selected/);
  assert.doesNotMatch(bar(ctx).textContent, /hidden/);
  ctx.sidebar.renderProjects([makeSampleProject({ sessions: [ctx.window.sessionMap.get('A')] })], true);
  assert.match(bar(ctx).textContent, /2 selected · 1 hidden/);
});

test('a button shows its own count when it differs', t => {
  const ctx = setup(t);
  ctx.window.sessionMap.get('A').archived = 1;
  ctx.sel.add([ctx.window.sessionMap.get('A'), ctx.window.sessionMap.get('B')]);
  assert.equal(button(ctx, 'Archive').textContent, 'Archive (1)');
  ctx.sel.clear();
  ctx.sel.add([ctx.window.sessionMap.get('A')]);
  assert.equal(button(ctx, 'Archive').disabled, true);
});

test('bulk archive lists every row by name and archives them', async t => {
  const ctx = setup(t);
  ctx.sel.add([ctx.window.sessionMap.get('A'), ctx.window.sessionMap.get('B')]);
  button(ctx, 'Archive').click();
  await settle();
  const overlay = ctx.document.querySelector('.modal-overlay');
  assert.ok(overlay, 'a confirmation opens');
  assert.match(overlay.textContent, /Summary A/);
  assert.match(overlay.textContent, /Summary B/);
  overlay.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls, [['archive', 'A', 1], ['archive', 'B', 1]]);
  assert.equal(ctx.sel.size(), 0);
  assert.ok([...ctx.document.querySelectorAll('#app-notices .app-notice-action')].some(b => b.textContent === 'Undo'));
});

test('cancel archives nothing and keeps the selection', async t => {
  const ctx = setup(t);
  ctx.sel.add([ctx.window.sessionMap.get('A'), ctx.window.sessionMap.get('B')]);
  button(ctx, 'Archive').click();
  await settle();
  ctx.document.querySelector('.modal-overlay .choice-dialog-cancel').click();
  await settle();
  assert.deepEqual(ctx.calls, []);
  assert.equal(ctx.sel.size(), 2);
});

test('the bar is hidden while the sessions list is hidden and the selection is kept', t => {
  const ctx = setup(t);
  ctx.sel.add([ctx.window.sessionMap.get('A')]);
  assert.equal(bar(ctx).hidden, false);
  ctx.window.sidebarContent.style.display = 'none';
  ctx.window.renderSelectionBar();
  assert.equal(bar(ctx).hidden, true);
  assert.equal(ctx.sel.size(), 1);
  ctx.window.sidebarContent.style.display = '';
  ctx.window.renderSelectionBar();
  assert.equal(bar(ctx).hidden, false);
});

test('rows hidden from the list are still named and archived', async t => {
  const ctx = setup(t);
  ctx.sel.add([ctx.window.sessionMap.get('A'), ctx.window.sessionMap.get('B')]);
  ctx.sidebar.renderProjects([makeSampleProject({ sessions: [ctx.window.sessionMap.get('A')] })], true);
  assert.match(bar(ctx).textContent, /1 hidden/);
  button(ctx, 'Archive').click();
  await settle();
  const overlay = ctx.document.querySelector('.modal-overlay');
  assert.match(overlay.textContent, /Summary A/);
  assert.match(overlay.textContent, /Summary B/);
  overlay.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls, [['archive', 'A', 1], ['archive', 'B', 1]]);
});

test('single-row archive of an idle row still has no dialog', async t => {
  const ctx = setup(t);
  await ctx.document.querySelector('#si-A .session-archive-btn').onclick({ stopPropagation() {} });
  assert.equal(ctx.document.querySelector('.modal-overlay'), null);
  assert.deepEqual(ctx.calls, [['archive', 'A', 1]]);
});

test('a selected row whose project became missing is not archived', async t => {
  const ctx = setup(t);
  const a = ctx.window.sessionMap.get('A');
  const b = ctx.window.sessionMap.get('B');
  ctx.sel.add([a, b]);
  ctx.window.cachedAllProjects = [
    makeSampleProject({ projectPath: '/gone', missing: true, sessions: [a] }),
    makeSampleProject({ sessions: [b] }),
  ];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  assert.equal(ctx.sel.size(), 2, 'the row stays selected');
  const action = ctx.read('SESSION_GROUP_ACTIONS').find(entry => entry.id === 'archive');
  assert.match(action.eligible(a), /project folder no longer exists/);
  assert.equal(button(ctx, 'Archive').textContent, 'Archive (1)');
  button(ctx, 'Archive').click();
  await settle();
  const overlay = ctx.document.querySelector('.modal-overlay');
  if (overlay) overlay.querySelector('.choice-dialog-confirm').click();
  await settle();
  assert.deepEqual(ctx.calls, [['archive', 'B', 1]]);
});
