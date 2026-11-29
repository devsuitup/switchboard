'use strict';

// see .ai/contexts/terminal-refresh.md ("Main-process stall watchdog")

const REGISTER = ['handle', 'handleOnce', 'on', 'addListener', 'once', 'prependListener', 'prependOnceListener'];
const REMOVE = ['removeListener', 'off'];

function instrumentIpcMain(ipcMain, activity) {
  const wrappers = new WeakMap();
  let registering = 0;
  function wrapperFor(channel, listener) {
    let byChannel = wrappers.get(listener);
    if (!byChannel) {
      byChannel = new Map();
      wrappers.set(listener, byChannel);
    }
    let wrapped = byChannel.get(channel);
    if (!wrapped) {
      const label = `ipc ${String(channel)}`;
      wrapped = function ipcActivity(...args) {
        return activity.run(label, () => listener.apply(this, args));
      };
      byChannel.set(channel, wrapped);
    }
    return wrapped;
  }
  for (const name of REGISTER) {
    const original = ipcMain[name];
    if (typeof original !== 'function') continue;
    ipcMain[name] = function (channel, listener) {
      if (registering > 0 || typeof listener !== 'function') return original.call(this, channel, listener);
      registering += 1;
      try { return original.call(this, channel, wrapperFor(channel, listener)); } finally { registering -= 1; }
    };
  }
  for (const name of REMOVE) {
    const original = ipcMain[name];
    if (typeof original !== 'function') continue;
    ipcMain[name] = function (channel, listener) {
      const wrapped = typeof listener === 'function' ? wrappers.get(listener)?.get(channel) : undefined;
      return original.call(this, channel, wrapped || listener);
    };
  }
  return ipcMain;
}

module.exports = { instrumentIpcMain };
