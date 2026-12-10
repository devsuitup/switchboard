'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setupSidebarDom } = require('./dom-setup');

function setup(t) {
  const ctx = setupSidebarDom();
  t.after(() => ctx.destroy());
  return ctx.window;
}

test('toggle adds then removes a conversation', t => {
  const w = setup(t);
  const a = { sessionId: 'A' };
  w.sessionMap.set('A', a);
  w.sessionSelection.toggle(a);
  assert.equal(w.sessionSelection.has(a), true);
  assert.equal(w.sessionSelection.size(), 1);
  w.sessionSelection.toggle(a);
  assert.equal(w.sessionSelection.has(a), false);
  assert.equal(w.sessionSelection.size(), 0);
});

test('a row keeps its selection when a continuation part joins', t => {
  const w = setup(t);
  w.sessionMap.set('A', { sessionId: 'A' });
  w.sessionSelection.toggle(w.sessionMap.get('A'));
  const rowB = { sessionId: 'B', mergedMemberIds: ['A'] };
  w.sessionMap.set('A', rowB);
  w.sessionMap.set('B', rowB);
  assert.equal(w.sessionSelection.has(rowB), true);
  assert.equal(w.sessionSelection.sessions().length, 1);
});

test('entries whose conversation vanished are dropped', t => {
  const w = setup(t);
  w.sessionMap.set('A', { sessionId: 'A' });
  w.sessionSelection.toggle(w.sessionMap.get('A'));
  w.sessionMap.delete('A');
  assert.equal(w.sessionSelection.size(), 0);
});

test('clear empties and notifies', t => {
  const w = setup(t);
  const a = { sessionId: 'A' };
  w.sessionMap.set('A', a);
  w.sessionSelection.add([a]);
  let calls = 0;
  w.sessionSelection.onChange(() => { calls++; });
  w.sessionSelection.clear();
  assert.equal(calls, 1);
  assert.equal(w.sessionSelection.size(), 0);
});

test('one toggle deselects a row that merged two selected conversations', t => {
  const w = setup(t);
  const a = { sessionId: 'A' };
  const b = { sessionId: 'B' };
  w.sessionMap.set('A', a);
  w.sessionMap.set('B', b);
  w.sessionSelection.toggle(a);
  w.sessionSelection.toggle(b);
  const merged = { sessionId: 'B', mergedMemberIds: ['A'] };
  w.sessionMap.set('A', merged);
  w.sessionMap.set('B', merged);
  w.sessionSelection.toggle(merged);
  assert.equal(w.sessionSelection.has(merged), false);
  assert.equal(w.sessionSelection.size(), 0);
});

test('add of a row extending an existing entry keeps one entry', t => {
  const w = setup(t);
  const a = { sessionId: 'A' };
  w.sessionMap.set('A', a);
  w.sessionSelection.add([a]);
  const merged = { sessionId: 'B', mergedMemberIds: ['A'] };
  w.sessionMap.set('A', merged);
  w.sessionMap.set('B', merged);
  w.sessionSelection.add([merged]);
  assert.equal(w.sessionSelection.size(), 1);
});

test('anchor is the last toggled session', t => {
  const w = setup(t);
  const a = { sessionId: 'A' };
  const b = { sessionId: 'B' };
  w.sessionMap.set('A', a);
  w.sessionMap.set('B', b);
  w.sessionSelection.toggle(a);
  w.sessionSelection.toggle(b);
  assert.equal(w.sessionSelection.anchor, b);
});
