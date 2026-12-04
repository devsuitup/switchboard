'use strict';

// see docs/activity-trace.md ("Clipboard calls")

const { performance } = require('node:perf_hooks');

function registerClipboardIpc({ ipcMain, clipboard, activity, trace, traceOn, now = () => performance.now() }) {
  function timed(cat, name, call, fields) {
    const started = now();
    let ok = false;
    let result;
    try {
      result = activity.run(name, call);
      ok = true;
      return result;
    } finally {
      if (traceOn()) trace(cat, null, { durationMs: now() - started, ...fields(result, ok), ok });
    }
  }

  ipcMain.handle('read-clipboard', () => timed('clipboard.read-text', 'clipboard.readText',
    () => clipboard.readText(), (text, ok) => ({ len: ok && typeof text === 'string' ? text.length : null })));

  ipcMain.handle('clipboard-write-text', (_event, text) => {
    if (typeof text !== 'string') return;
    timed('clipboard.write-text', 'clipboard.writeText', () => { clipboard.writeText(text); }, () => ({ len: text.length }));
  });

  ipcMain.handle('clipboard-has-image', () => timed('clipboard.has-image', 'clipboard.readImage',
    () => !clipboard.readImage().isEmpty(), () => ({})));
}

module.exports = { registerClipboardIpc };
