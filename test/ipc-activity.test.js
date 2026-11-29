'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { instrumentIpcMain } = require('../src/main/app/ipc-activity');
const { createHeartbeatBuffer, createActivityRecorder, readHeartbeat } = require('../src/main/app/main-hang-watchdog');

function fakeIpcMain() {
  const ipcMain = new EventEmitter();
  ipcMain.handlers = new Map();
  ipcMain.handle = (channel, fn) => { ipcMain.handlers.set(channel, fn); };
  ipcMain.handleOnce = (channel, fn) => { ipcMain.handlers.set(channel, fn); };
  ipcMain.invoke = (channel, ...args) => ipcMain.handlers.get(channel)({ sender: null }, ...args);
  return ipcMain;
}

function setup() {
  const buffer = createHeartbeatBuffer();
  const recorder = createActivityRecorder(buffer);
  const ipcMain = fakeIpcMain();
  instrumentIpcMain(ipcMain, recorder);
  return { ipcMain, current: () => readHeartbeat(buffer) };
}

test('GIVEN an instrumented handle WHEN the handler runs THEN the channel is the current activity and is cleared after', () => {
  const { ipcMain, current } = setup();
  let seen;
  ipcMain.handle('read-clipboard', (_event, arg) => { seen = current().activity; return arg * 2; });
  assert.equal(ipcMain.invoke('read-clipboard', 21), 42);
  assert.equal(seen, 'ipc read-clipboard');
  assert.equal(current().activity, '');
  assert.equal(current().last, 'ipc read-clipboard');
});

test('GIVEN a throwing handler WHEN invoked THEN the error reaches Electron and the activity is cleared', () => {
  const { ipcMain, current } = setup();
  ipcMain.handle('boom', () => { throw new Error('nope'); });
  assert.throws(() => ipcMain.invoke('boom'), /nope/);
  assert.equal(current().activity, '');
});

test('GIVEN an async handler WHEN its synchronous part returns THEN the activity is cleared before the promise settles', async () => {
  const { ipcMain, current } = setup();
  let release;
  ipcMain.handle('slow', async () => { await new Promise(resolve => { release = resolve; }); return 'done'; });
  const pending = ipcMain.invoke('slow');
  assert.equal(current().activity, '');
  release();
  assert.equal(await pending, 'done');
});

test('GIVEN handleOnce WHEN invoked THEN it is instrumented too', () => {
  const { ipcMain, current } = setup();
  let seen;
  ipcMain.handleOnce('once-channel', () => { seen = current().activity; });
  ipcMain.invoke('once-channel');
  assert.equal(seen, 'ipc once-channel');
});

test('GIVEN an instrumented on listener WHEN the channel is emitted THEN the listener sees its channel as activity with its arguments', () => {
  const { ipcMain, current } = setup();
  const calls = [];
  ipcMain.on('terminal-input', (event, id, data) => calls.push([event.tag, id, data, current().activity]));
  ipcMain.emit('terminal-input', { tag: 'e' }, 's1', 'ls');
  assert.deepEqual(calls, [['e', 's1', 'ls', 'ipc terminal-input']]);
  assert.equal(current().activity, '');
});

test('GIVEN a listener added with on or addListener WHEN removed with the original function THEN it no longer fires', () => {
  const { ipcMain } = setup();
  let calls = 0;
  const listener = () => { calls += 1; };
  ipcMain.on('a', listener);
  ipcMain.addListener('b', listener);
  ipcMain.removeListener('a', listener);
  ipcMain.off('b', listener);
  ipcMain.emit('a', {});
  ipcMain.emit('b', {});
  assert.equal(calls, 0);
  assert.equal(ipcMain.listenerCount('a'), 0);
  assert.equal(ipcMain.listenerCount('b'), 0);
});

test('GIVEN one function on two channels WHEN removed from one THEN it still fires on the other', () => {
  const { ipcMain } = setup();
  const seen = [];
  const listener = (_event, value) => seen.push(value);
  ipcMain.on('a', listener);
  ipcMain.on('b', listener);
  ipcMain.removeListener('a', listener);
  ipcMain.emit('a', {}, 1);
  ipcMain.emit('b', {}, 2);
  assert.deepEqual(seen, [2]);
});

test('GIVEN a once listener WHEN removed before firing THEN it never fires, and once fires only once otherwise', () => {
  const { ipcMain, current } = setup();
  let removed = 0;
  const gone = () => { removed += 1; };
  ipcMain.once('x', gone);
  ipcMain.removeListener('x', gone);
  ipcMain.emit('x', {});
  assert.equal(removed, 0);
  const seen = [];
  ipcMain.once('y', () => seen.push(current().activity));
  ipcMain.emit('y', {});
  ipcMain.emit('y', {});
  assert.deepEqual(seen, ['ipc y']);
});

test('GIVEN instrumentation WHEN registration methods are called THEN they still return ipcMain for chaining', () => {
  const { ipcMain } = setup();
  assert.equal(ipcMain.on('c', () => {}), ipcMain);
  assert.equal(ipcMain.once('c', () => {}), ipcMain);
  assert.equal(ipcMain.removeListener('c', () => {}), ipcMain);
});

test('GIVEN once and handleOnce implemented on top of on and handle WHEN they fire THEN the activity is recorded once, not nested', () => {
  const ipcMain = fakeIpcMain();
  ipcMain.handleOnce = function (channel, fn) { this.handle(channel, (event, ...args) => fn(event, ...args)); };
  const buffer = createHeartbeatBuffer();
  instrumentIpcMain(ipcMain, createActivityRecorder(buffer));
  const seen = [];
  ipcMain.handleOnce('h', () => seen.push(readHeartbeat(buffer).activity));
  ipcMain.once('o', () => seen.push(readHeartbeat(buffer).activity));
  ipcMain.invoke('h');
  ipcMain.emit('o', {});
  assert.deepEqual(seen, ['ipc h', 'ipc o']);
});

test('GIVEN an instrumented ipcMain WHEN a listener is added THEN listeners, rawListeners and listenerCount still expose the original function', () => {
  const { ipcMain } = setup();
  const listener = () => {};
  ipcMain.on('x', listener);
  assert.equal(ipcMain.listenerCount('x'), 1);
  assert.equal(ipcMain.listenerCount('x', listener), 1);
  assert.deepEqual(ipcMain.listeners('x'), [listener]);
  assert.deepEqual(ipcMain.rawListeners('x'), [listener]);
});

test('GIVEN an instrumented ipcMain WHEN listeners are added and removed THEN newListener and removeListener receive the original function, outside any activity', () => {
  const { ipcMain, current } = setup();
  const added = [];
  const removed = [];
  ipcMain.on('newListener', (channel, fn) => added.push([channel, fn, current().activity]));
  ipcMain.on('removeListener', (channel, fn) => removed.push([channel, fn, current().activity]));
  const listener = () => {};
  ipcMain.on('x', listener);
  ipcMain.removeListener('x', listener);
  assert.deepEqual(added.at(-1), ['x', listener, '']);
  assert.deepEqual(removed.at(-1), ['x', listener, '']);
});

test('GIVEN a listener registered before instrumentation WHEN its channel is emitted THEN its activity is recorded too', () => {
  const ipcMain = fakeIpcMain();
  const buffer = createHeartbeatBuffer();
  const seen = [];
  ipcMain.on('__ELECTRON_LOG__', () => seen.push(readHeartbeat(buffer).activity));
  instrumentIpcMain(ipcMain, createActivityRecorder(buffer));
  ipcMain.emit('__ELECTRON_LOG__', {});
  assert.deepEqual(seen, ['ipc __ELECTRON_LOG__']);
});

test('GIVEN a throwing listener WHEN emitted THEN the error propagates and the activity is cleared', () => {
  const { ipcMain, current } = setup();
  ipcMain.on('bad', () => { throw new Error('listener failed'); });
  assert.throws(() => ipcMain.emit('bad', {}), /listener failed/);
  assert.equal(current().activity, '');
});

test('GIVEN instrumentation WHEN a channel is emitted THEN emit still returns whether it had listeners', () => {
  const { ipcMain } = setup();
  assert.equal(ipcMain.emit('nobody', {}), false);
  ipcMain.on('somebody', () => {});
  assert.equal(ipcMain.emit('somebody', {}), true);
});
