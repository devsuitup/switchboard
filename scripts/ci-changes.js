'use strict';

const { execFileSync } = require('node:child_process');

function isDocsOnly(files) {
  return Array.isArray(files) && files.length > 0 &&
    files.every(file => typeof file === 'string' && /^(docs|\.ai)\//.test(file));
}

function hasCodeChanges(eventName, baseRef, readGit = execFileSync) {
  if (eventName !== 'pull_request' || !baseRef) return true;
  try {
    const diff = readGit('git', ['diff', '--name-only', '--no-renames', '-z', 'origin/' + baseRef + '...HEAD', '--'], {
      encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    });
    if (typeof diff !== 'string' || !diff.endsWith('\0')) return true;
    const files = diff.slice(0, -1).split('\0');
    if (!isDocsOnly(files)) return true;
    return files.some(file => {
      try {
        return readGit('git', ['grep', '-l', '-z', '-F', '-e', file, '-e', file.slice(file.lastIndexOf('/') + 1), '--', 'test/'], {
          encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
        }) !== '';
      } catch (error) {
        return error.status !== 1;
      }
    });
  } catch {
    return true;
  }
}

module.exports = { isDocsOnly, hasCodeChanges };

if (require.main === module) {
  console.log(hasCodeChanges(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_BASE_REF));
}
