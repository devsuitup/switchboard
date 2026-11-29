'use strict';

// see .ai/contexts/terminal-refresh.md ("Main-process stall watchdog")

const EMITTER_EVENTS = new Set(['newListener', 'removeListener', 'error']);

function instrumentIpcMain(ipcMain, activity) {
  let registering = 0;
  for (const name of ['handle', 'handleOnce']) {
    const original = ipcMain[name];
    if (typeof original !== 'function') continue;
    ipcMain[name] = function (channel, handler) {
      if (registering > 0 || typeof handler !== 'function') return original.call(this, channel, handler);
      const label = `ipc ${String(channel)}`;
      registering += 1;
      try {
        return original.call(this, channel, function ipcActivity(...args) {
          return activity.run(label, () => handler.apply(this, args));
        });
      } finally { registering -= 1; }
    };
  }
  const emit = ipcMain.emit;
  ipcMain.emit = function (channel, ...args) {
    if (typeof channel !== 'string' || EMITTER_EVENTS.has(channel)) return emit.call(this, channel, ...args);
    return activity.run(`ipc ${channel}`, () => emit.call(this, channel, ...args));
  };
  return ipcMain;
}

module.exports = { instrumentIpcMain };
