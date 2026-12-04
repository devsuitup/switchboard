const fs = require('node:fs');
const path = require('node:path');

const summary = { type: 'user', uuid: '44444444-4444-4444-8444-444444444444', isCompactSummary: true,
  message: { role: 'user', content: 'Synthetic compact summary from the source tail.' } };
const jsonl = entry => JSON.stringify(entry) + '\n';
function prefix(id, offset, lineCount) {
  const rows = ['custom-title', 'agent-name', 'mode', 'permission-mode', 'atis-latch', 'pr-link', 'bridge-session']
    .map(type => ({ type, sessionId: id }));
  for (let i = 0; i < 8; i++) rows.push({ type: 'file-history-snapshot', snapshot: { files: 'x'.repeat(117 * 1024) } });
  rows.push({ type: 'system', subtype: 'compact_boundary' });
  while (rows.length < lineCount - 2) rows.push({ type: 'api-request', requestId: String(rows.length) });
  const leading = rows.map(jsonl).join('');
  const blob = { type: 'api-request-blob', data: '' };
  blob.data = 'x'.repeat(offset - Buffer.byteLength(leading + jsonl(blob)));
  return leading + jsonl(blob);
}
function writeCompactedFork(dir) {
  const source = path.join(dir, 'source-id.jsonl');
  const head = prefix('source-id', 1067278, 25);
  fs.writeFileSync(source, head + jsonl({ type: 'user', sessionId: 'source-id', uuid: 'original-turn',
    message: { role: 'user', content: 'Original conversation before compaction.' } }) + '{"type":"api-request-blob","data":"');
  for (let i = 0; i < 24; i++) fs.appendFileSync(source, 'x'.repeat(1024 * 1024));
  const history = Array.from({ length: 144 }, (_, i) => jsonl({ type: 'assistant', uuid: 'copied-' + i,
    message: { role: 'assistant', content: 'x'.repeat(64 * 1024) } })).join('');
  fs.appendFileSync(source, '"}\n' + jsonl({ type: 'system', subtype: 'compact_boundary' })
    + jsonl({ ...summary, sessionId: 'source-id' }) + history + '{"type":"api-request');
  const fork = prefix('fork-302', 1817552, 300) + jsonl({ ...summary, sessionId: 'fork-302' }) + history;
  fs.writeFileSync(path.join(dir, 'fork-302.jsonl'), fork);
  return { source, fork, head };
}
module.exports = { writeCompactedFork };
