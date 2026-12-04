'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { registerClipboardIpc } = require('../src/main/app/clipboard-ipc');
const { createHeartbeatBuffer, createActivityRecorder, readHeartbeat } = require('../src/main/app/main-hang-watchdog');

const SECRET = 'hunter2-do-not-trace';

function setup({ traceOn = true, clipboard = {} } = {}) {
  const handlers = new Map();
  const ipcMain = { handle: (channel, fn) => handlers.set(channel, fn) };
  const buffer = createHeartbeatBuffer();
  const activity = createActivityRecorder(buffer);
  const events = [];
  let clock = 0;
  const seenActivity = [];
  const fakeClipboard = {
    readText: () => { seenActivity.push(readHeartbeat(buffer).activity); clock += 7; return SECRET; },
    writeText: () => { seenActivity.push(readHeartbeat(buffer).activity); clock += 11; },
    readImage: () => { seenActivity.push(readHeartbeat(buffer).activity); clock += 13; return { isEmpty: () => false }; },
    ...clipboard,
  };
  registerClipboardIpc({
    ipcMain, clipboard: fakeClipboard, activity, now: () => clock,
    traceOn: () => traceOn, trace: (...args) => events.push(args),
  });
  return { invoke: (channel, ...args) => handlers.get(channel)({}, ...args), events, seenActivity, buffer };
}

test('GIVEN tracing on WHEN the renderer reads the clipboard THEN the text is returned and the event carries duration and length only', () => {
  const { invoke, events, seenActivity } = setup();
  assert.equal(invoke('read-clipboard'), SECRET);
  assert.deepEqual(events, [['clipboard.read-text', null, { durationMs: 7, len: SECRET.length, ok: true }]]);
  assert.deepEqual(seenActivity, ['clipboard.readText']);
});

test('GIVEN tracing on WHEN the renderer writes text THEN the event carries duration and length, never the content', () => {
  const { invoke, events, seenActivity } = setup();
  assert.equal(invoke('clipboard-write-text', SECRET), undefined);
  assert.deepEqual(events, [['clipboard.write-text', null, { durationMs: 11, len: SECRET.length, ok: true }]]);
  assert.ok(!JSON.stringify(events).includes(SECRET));
  assert.deepEqual(seenActivity, ['clipboard.writeText']);
});

test('GIVEN a non-string write WHEN invoked THEN the clipboard is untouched and nothing is traced', () => {
  const { invoke, events, seenActivity } = setup();
  invoke('clipboard-write-text', { not: 'text' });
  assert.deepEqual(events, []);
  assert.deepEqual(seenActivity, []);
});

test('GIVEN tracing on WHEN the renderer asks for an image THEN the answer is returned and the event carries duration only', () => {
  const { invoke, events, seenActivity } = setup();
  assert.equal(invoke('clipboard-has-image'), true);
  assert.deepEqual(events, [['clipboard.has-image', null, { durationMs: 13, ok: true }]]);
  assert.deepEqual(seenActivity, ['clipboard.readImage']);
});

test('GIVEN tracing off WHEN the clipboard is used THEN nothing is traced and results are unchanged', () => {
  const { invoke, events } = setup({ traceOn: false });
  assert.equal(invoke('read-clipboard'), SECRET);
  invoke('clipboard-write-text', SECRET);
  assert.equal(invoke('clipboard-has-image'), true);
  assert.deepEqual(events, []);
});

test('GIVEN a clipboard call that throws WHEN invoked THEN the error propagates, the failure is traced and the activity is cleared', () => {
  const { invoke, events, buffer } = setup({ clipboard: { readText: () => { throw new Error('clipboard busy'); } } });
  assert.throws(() => invoke('read-clipboard'), /clipboard busy/);
  assert.deepEqual(events, [['clipboard.read-text', null, { durationMs: 0, len: null, ok: false }]]);
  assert.equal(readHeartbeat(buffer).activity, '');
});
