'use strict';
// see .ai/contexts/session-selection.md

window.sessionSelection = (() => {
  const entries = [];
  const listeners = [];

  const notify = () => listeners.forEach(cb => cb());
  const indexOf = session => {
    const ids = rowSessionIds(session);
    return entries.findIndex(entry => ids.some(id => entry.has(id)));
  };
  const matching = session => {
    const ids = rowSessionIds(session);
    return entries.filter(entry => ids.some(id => entry.has(id)));
  };
  const resolve = entry => {
    for (const id of entry) {
      const session = sessionMap.get(id);
      if (session) return session;
    }
    return null;
  };

  const api = {
    anchor: null,
    toggle(session) {
      const hits = matching(session);
      if (hits.length === 0) entries.push(new Set(rowSessionIds(session)));
      else hits.forEach(entry => entries.splice(entries.indexOf(entry), 1));
      api.anchor = session;
      notify();
    },
    add(sessions) {
      for (const session of sessions) {
        const hits = matching(session);
        const merged = new Set(rowSessionIds(session));
        hits.forEach(entry => {
          entry.forEach(id => merged.add(id));
          entries.splice(entries.indexOf(entry), 1);
        });
        entries.push(merged);
      }
      notify();
    },
    has: session => indexOf(session) !== -1,
    clear() {
      entries.length = 0;
      api.anchor = null;
      notify();
    },
    sessions() {
      const out = [];
      for (const entry of entries) {
        const session = resolve(entry);
        if (session && !out.includes(session)) out.push(session);
      }
      return out;
    },
    size: () => api.sessions().length,
    onChange: cb => { listeners.push(cb); },
  };
  return api;
})();
