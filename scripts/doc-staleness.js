#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { coverageMap, isCoverageDoc } = require('./check-docs');

const USAGE = 'usage: doc-staleness.js [--json] [--limit <positive integer>] [--repo-root <dir>]';

function parseArgs(argv) {
  const opts = { repoRoot: process.cwd(), json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--limit') {
      const value = argv[++i];
      if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(USAGE);
      opts.limit = Number(value);
    } else if (arg === '--repo-root') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(USAGE);
      opts.repoRoot = path.resolve(value);
    } else {
      throw new Error(USAGE);
    }
  }
  return opts;
}

function runGit(cwd, args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

// see .ai/contexts/fast-check.md, "Documentation verification stamps"
function resolveStampCommit(git, sha) {
  try {
    return git(['rev-parse', '--verify', '--quiet', sha + '^{commit}']) || null;
  } catch (err) {
    if (err.status === 1 || (err.status === 128 && /ambiguous/i.test(String(err.stderr)))) return null;
    throw err;
  }
}

function isAncestor(git, commit) {
  try {
    git(['merge-base', '--is-ancestor', commit, 'HEAD']);
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw err;
  }
}

function collectStaleness(startDir) {
  const repoRoot = runGit(startDir, ['rev-parse', '--show-toplevel']);
  const git = args => runGit(repoRoot, args);
  git(['rev-parse', '--verify', 'HEAD^{commit}']);
  const trackedFiles = git(['ls-files', '-z', '--cached']).split('\0').filter(Boolean);
  const documents = Object.fromEntries(trackedFiles.filter(isCoverageDoc)
    .filter(file => fs.existsSync(path.join(repoRoot, file)))
    .map(file => [file, fs.readFileSync(path.join(repoRoot, file), 'utf8')]));
  const { coverage, verified, errors } = coverageMap(documents, trackedFiles);
  if (errors.length) throw new Error(errors.join('\n'));
  const rows = [];
  for (const [doc, patterns] of coverage) {
    const stamp = verified.get(doc);
    let status = 'unstamped';
    let commitsSince = null;
    if (stamp !== null) {
      let commit = resolveStampCommit(git, stamp.split(' ')[0]);
      if (commit && !isAncestor(git, commit)) commit = null;
      status = commit ? 'verified' : 'unknown sha';
      if (commit) {
        const files = trackedFiles.filter(file => patterns.some(pattern => pattern.test(file)));
        commitsSince = files.length
          ? Number(git(['rev-list', '--count', commit + '..HEAD', '--', ...files.map(file => ':(literal)' + file)]))
          : 0;
      }
    }
    rows.push({ doc, stamp, status, commitsSince });
  }
  return rows.sort((a, b) => Number(a.commitsSince !== null) - Number(b.commitsSince !== null)
    || (b.commitsSince ?? 0) - (a.commitsSince ?? 0)
    || (a.doc < b.doc ? -1 : a.doc > b.doc ? 1 : 0));
}

function formatTable(rows) {
  const cells = [['Doc', 'Stamp', 'Commits since'], ...rows.map(row => [
    row.doc, row.stamp ?? 'unstamped', row.commitsSince === null ? row.status : String(row.commitsSince),
  ])];
  const widths = [0, 1].map(column => Math.max(...cells.map(row => row[column].length)));
  return cells.map(row => row[0].padEnd(widths[0]) + '  ' + row[1].padEnd(widths[1]) + '  ' + row[2]).join('\n');
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const rows = collectStaleness(opts.repoRoot).slice(0, opts.limit);
    console.log(opts.json ? JSON.stringify(rows, null, 2) : formatTable(rows));
    process.exitCode = 0;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
  }
}

module.exports = { collectStaleness, resolveStampCommit };
