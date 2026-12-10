'use strict';

const { execFileSync } = require('node:child_process');

function isDocsOnly(files) {
  return Array.isArray(files) && files.length > 0 &&
    files.every(file => typeof file === 'string' && /^(docs|\.ai)\//.test(file));
}

function hasCodeChanges(eventName, baseRef, readDiff = execFileSync) {
  if (eventName !== 'pull_request' || !baseRef) return true;
  try {
    const diff = readDiff('git', ['diff', '--name-only', '--no-renames', '-z', 'origin/' + baseRef + '...HEAD', '--'], {
      encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    });
    if (typeof diff !== 'string' || !diff.endsWith('\0')) return true;
    return !isDocsOnly(diff.slice(0, -1).split('\0'));
  } catch {
    return true;
  }
}

module.exports = { isDocsOnly, hasCodeChanges };

if (require.main === module) {
  console.log(hasCodeChanges(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_BASE_REF));
}
