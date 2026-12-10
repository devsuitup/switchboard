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

function focusInSidebar({ document }) {
  const button = document.createElement('button');
  document.getElementById('sidebar-content').append(button);
  button.focus();
  return button;
}

function escape({ window, document }, target = document) {
  target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

test('Escape clears, except under a modal', t => {
  const ctx = setup(t);
  ctx.click('A', { ctrlKey: true });
  focusInSidebar(ctx);
  const overlay = ctx.document.createElement('div');
  overlay.className = 'modal-overlay';
  ctx.document.body.append(overlay);
  escape(ctx);
  assert.equal(ctx.sel.size(), 1);
  overlay.remove();
  escape(ctx);
  assert.equal(ctx.sel.size(), 0);
  assert.equal(ctx.document.getElementById('sidebar-content').classList.contains('selecting'), false);
});

test('Escape keeps the selection while the session context menu is open', t => {
  const ctx = setup(t);
  ctx.click('A', { ctrlKey: true });
  focusInSidebar(ctx);
  ctx.window.showSessionContextMenu({ clientX: 10, clientY: 10 }, 'B');
  assert.ok(ctx.document.querySelector('.session-context-menu, [role="menu"]'), 'the menu is open');
  focusInSidebar(ctx);
  escape(ctx);
  assert.equal(ctx.sel.size(), 1);
});

test('Escape clears when a click left focus on the body', t => {
  const ctx = setup(t);
  ctx.click('A', { ctrlKey: true });
  assert.equal(ctx.document.activeElement, ctx.document.body);
  escape(ctx);
  assert.equal(ctx.sel.size(), 0);
});

test('Escape with focus in a textarea outside the sidebar keeps the selection', t => {
  const ctx = setup(t);
  ctx.click('A', { ctrlKey: true });
  const input = ctx.document.createElement('textarea');
  ctx.document.body.append(input);
  input.focus();
  escape(ctx);
  assert.equal(ctx.sel.size(), 1);
});

function wrapInSidebar({ document }) {
  const sidebar = document.createElement('div');
  sidebar.id = 'sidebar';
  const content = document.getElementById('sidebar-content');
  content.before(sidebar);
  sidebar.append(content);
  return sidebar;
}

test('Escape typed in the sidebar search input keeps the selection', t => {
  const ctx = setup(t);
  const sidebar = wrapInSidebar(ctx);
  const search = ctx.document.createElement('input');
  search.id = 'search-input';
  search.type = 'text';
  sidebar.prepend(search);
  ctx.click('A', { ctrlKey: true });
  search.focus();
  assert.equal(ctx.document.activeElement, search);
  escape(ctx);
  assert.equal(ctx.sel.size(), 1);
});

test('Escape typed in an input or contenteditable among the rows keeps the selection', t => {
  const ctx = setup(t);
  wrapInSidebar(ctx);
  ctx.click('A', { ctrlKey: true });
  const rename = ctx.document.createElement('input');
  ctx.document.getElementById('si-B').append(rename);
  rename.focus();
  escape(ctx);
  assert.equal(ctx.sel.size(), 1);
  rename.remove();
  const editable = ctx.document.createElement('div');
  editable.setAttribute('contenteditable', 'true');
  editable.tabIndex = 0;
  ctx.document.getElementById('sidebar-content').append(editable);
  editable.focus();
  escape(ctx);
  assert.equal(ctx.sel.size(), 1);
  focusInSidebar(ctx);
  escape(ctx);
  assert.equal(ctx.sel.size(), 0, 'a non-editable element inside the sidebar still clears');
});

test('shift-click skips rows hidden by a collapsed project header', t => {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  const modified = new Date().toISOString();
  const rows = ['A', 'B', 'C'].map(sessionId => ({ sessionId, projectPath: '/p-' + sessionId, summary: sessionId, modified }));
  for (const row of rows) ctx.window.sessionMap.set(row.sessionId, row);
  ctx.window.cachedAllProjects = rows.map(row => makeSampleProject({ projectPath: row.projectPath, sessions: [row] }));
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  ctx.window.openSession = () => {};
  const sel = ctx.window.sessionSelection;
  sel.clear();
  const order = [...ctx.document.querySelectorAll('#sidebar-content .session-item')].map(el => el.dataset.sessionId);
  const middle = ctx.document.getElementById('si-' + order[1]);
  middle.closest('.project-group').querySelector('.project-header').classList.add('collapsed');
  const click = (id, init) => ctx.document.getElementById('si-' + id)
    .dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  click(order[0], { ctrlKey: true });
  click(order[2], { shiftKey: true });
  assert.deepEqual(order.map(id => sel.has(ctx.window.sessionMap.get(id))), [true, false, true]);
});

test('rows under a missing project are not selectable', t => {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  const row = { sessionId: 'M', projectPath: '/gone', summary: 'M', modified: new Date().toISOString() };
  ctx.window.sessionMap.set('M', row);
  ctx.window.cachedAllProjects = [makeSampleProject({ projectPath: '/gone', missing: true, sessions: [row] })];
  ctx.sidebar.renderProjects(ctx.window.cachedAllProjects, true);
  const sel = ctx.window.sessionSelection;
  sel.clear();
  ctx.document.getElementById('si-M').dispatchEvent(new ctx.window.MouseEvent('click', { bubbles: true, ctrlKey: true }));
  assert.equal(sel.size(), 0);
  assert.equal(ctx.document.querySelector('#si-M .session-select-box'), null);
});
