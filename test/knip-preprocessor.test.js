'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const preprocess = require('../scripts/knip-preprocessor');
const { ALLOWED_UNUSED_EXPORTS, REASONS, createPreprocessor } = preprocess;

const exportIssue = (filePath, symbol) => ({ type: 'exports', filePath: path.resolve(filePath), symbol, fixes: [] });

function reportOf(pairs, extra = {}) {
  const exports = {};
  for (const [file, symbol] of pairs) {
    exports[file] = exports[file] || {};
    exports[file][symbol] = exportIssue(file, symbol);
  }
  const files = extra.files || {};
  return {
    report: { exports: true, files: true },
    issues: { exports, files },
    counters: { exports: pairs.length, files: Object.keys(files).length, processed: 10, total: 10 + Object.keys(files).length },
  };
}

const allPairs = ALLOWED_UNUSED_EXPORTS.map(entry => [entry.file, entry.symbol]);

test('every allowed pair names one file, one export and a known reason', () => {
  assert.ok(ALLOWED_UNUSED_EXPORTS.length > 0);
  const seen = new Set();
  for (const entry of ALLOWED_UNUSED_EXPORTS) {
    assert.deepEqual(Object.keys(entry).sort(), ['file', 'reason', 'symbol'], JSON.stringify(entry));
    assert.doesNotMatch(entry.file, /[*?{}[\]!\\]/, `${entry.file}: one posix path, no pattern`);
    assert.match(entry.symbol, /^[A-Za-z_$][\w$]*$/, entry.symbol);
    assert.ok(REASONS.includes(entry.reason), `${entry.file}#${entry.symbol}: ${entry.reason}`);
    const key = `${entry.file}#${entry.symbol}`;
    assert.ok(!seen.has(key), `${key} listed twice`);
    seen.add(key);
  }
});

test('GIVEN the allowed pairs and an unlisted export in the same file WHEN preprocessed THEN only the unlisted export remains and the counters match', async () => {
  const [file] = allPairs[0];
  const data = reportOf([...allPairs, [file, 'genuinelyUnused']]);
  const out = await preprocess(data);
  assert.deepEqual(Object.keys(out.issues.exports), [file]);
  assert.deepEqual(Object.keys(out.issues.exports[file]), ['genuinelyUnused']);
  assert.equal(out.counters.exports, 1);
  assert.equal(out.counters.total, 10, 'total counts files, not findings');
  assert.equal(out.counters.processed, 10);
});

test('GIVEN only the allowed pairs WHEN preprocessed THEN no export issue and no count remain', async () => {
  const out = await preprocess(reportOf(allPairs));
  assert.deepEqual(out.issues.exports, {});
  assert.equal(out.counters.exports, 0);
  assert.equal(out.counters.total, 10, 'total counts files, not findings');
});

test('GIVEN an allowed symbol in another file WHEN preprocessed THEN it is kept', async () => {
  const [, symbol] = allPairs[0];
  const out = await preprocess(reportOf([...allPairs, ['encode-project-path.js', symbol]]));
  assert.deepEqual(Object.keys(out.issues.exports), ['encode-project-path.js']);
  assert.equal(out.counters.exports, 1);
});

test('GIVEN other issue types WHEN preprocessed THEN they are left untouched', async () => {
  const files = { 'orphan.js': { 'orphan.js': { type: 'files', filePath: path.resolve('orphan.js'), symbol: 'orphan.js' } } };
  const out = await preprocess(reportOf(allPairs, { files }));
  assert.deepEqual(Object.keys(out.issues.files), ['orphan.js']);
  assert.equal(out.counters.files, 1);
  assert.equal(out.counters.total, 11, 'total counts files, not findings');
});

test('GIVEN an allowed pair knip no longer reports WHEN preprocessed THEN it fails and names the stale pair', async () => {
  const [file, symbol] = allPairs[allPairs.length - 1];
  await assert.rejects(preprocess(reportOf(allPairs.slice(0, -1))), error => {
    assert.match(error.message, new RegExp(`${file.replace(/[.]/g, '\\.')}#${symbol}`));
    return true;
  });
});

test('GIVEN a run that does not report exports WHEN preprocessed THEN nothing is checked or changed', async () => {
  const data = reportOf([]);
  data.report.exports = false;
  const out = await preprocess(data);
  assert.equal(out, data);
  assert.equal(out.counters.exports, 0);
});

test('GIVEN keys knip wrote with backslashes WHEN preprocessed THEN they match the posix allow-list', async () => {
  const run = createPreprocessor([{ file: 'src/a.js', symbol: 'x', reason: REASONS[0] }]);
  const data = reportOf([['src\\a.js', 'x']]);
  const out = await run(data);
  assert.deepEqual(out.issues.exports, {});
  assert.equal(out.counters.exports, 0);
});
