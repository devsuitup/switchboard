'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupSidebarDom, makeSampleProject } = require('./dom-setup');

function setup(t, extra = []) {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  const modified = new Date().toISOString();
  const rows = ['A', 'B', 'C', 'D'].map(sessionId => ({ sessionId })).concat(extra)
    .map(row => ({ projectPath: '/project', summary: row.sessionId, modified, ...row }));
  for (const row of rows) ctx.window.sessionMap.set(row.sessionId, row);
  ctx.window.cachedAllProjects = [makeSampleProject({ sessions: rows })];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  const opens = [];
  ctx.window.openSession = (...args) => opens.push(args);
  const sel = ctx.window.sessionSelection;
  sel.clear();
  const click = (id, init = {}) => ctx.document.getElementById('si-' + id)
    .dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  return { ...ctx, opens, sel, click, rows };
}

test('plain click opens when nothing is selected', t => {
  const { click, opens, sel } = setup(t);
  click('A');
  assert.equal(opens.length, 1);
  assert.equal(sel.size(), 0);
});

test('ctrl-click selects without opening and shows checkboxes', t => {
  const { click, opens, sel, window, document } = setup(t);
  click('A', { ctrlKey: true });
  assert.ok(sel.has(window.sessionMap.get('A')));
  assert.ok(document.getElementById('sidebar-content').classList.contains('selecting'));
  assert.equal(opens.length, 0);
});

test('plain click toggles once a selection exists', t => {
  const { click, opens, sel } = setup(t);
  click('A', { ctrlKey: true });
  click('B');
  assert.equal(sel.size(), 2);
  assert.equal(opens.length, 0);
});

test('shift-click selects the visible range', t => {
  const { click, sel, window, document } = setup(t);
  const c = document.getElementById('si-C');
  const wrap = document.createElement('div');
  wrap.className = 'collapsed';
  c.replaceWith(wrap);
  wrap.append(c);
  click('A', { ctrlKey: true });
  click('D', { shiftKey: true });
  const has = id => sel.has(window.sessionMap.get(id));
  assert.deepEqual(['A', 'B', 'C', 'D'].map(has), [true, true, false, true]);
});

test('subagent and terminal rows are not selectable', t => {
  const { click, sel, document } = setup(t, [{ sessionId: 'T', type: 'terminal' }]);
  document.getElementById('si-B').dataset.subagent = '1';
  click('B', { ctrlKey: true });
  click('T', { ctrlKey: true });
  assert.equal(sel.size(), 0);
  assert.equal(document.querySelector('#si-T .session-select-box'), null);
});

test('selection survives a re-render', t => {
  const { click, sidebar, window, document } = setup(t);
  click('A', { ctrlKey: true });
  sidebar.renderProjects(window.cachedAllProjects, true);
  const row = document.getElementById('si-A');
  assert.ok(row.classList.contains('selected'));
  assert.equal(row.querySelector('.session-select-box').checked, true);
  assert.equal(document.getElementById('si-B').classList.contains('selected'), false);
});

test('Escape clears, except under a modal or the context menu', t => {
  const { click, sel, window, document } = setup(t);
  click('A', { ctrlKey: true });
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  document.body.append(overlay);
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(sel.size(), 1);
  overlay.remove();
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(sel.size(), 0);
  assert.equal(document.getElementById('sidebar-content').classList.contains('selecting'), false);
});
