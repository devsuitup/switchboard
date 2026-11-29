#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { execFileSync } = require('node:child_process');
const { isAppPath, parseLabels } = require('./check-changelog');

function isDocPath(file) {
  return file.startsWith('docs/') || file.startsWith('.ai/contexts/') || file === 'README.md';
}

function coverPattern(glob) {
  if (typeof glob !== 'string' || !glob || glob.trim() !== glob
    || /[\\\s?:[\]{}!]/.test(glob) || glob.startsWith('/')
    || glob.split('/').some(part => !part || part === '.' || part === '..')
    || glob.split('/').some(part => part.includes('**') && part !== '**')) {
    throw new Error('covers entries must be repo-relative paths using only * or ** globs');
  }
  const parts = glob.split('/');
  const source = parts.map((part, i) => {
    if (part === '**') return i === parts.length - 1 ? '.*' : '(?:[^/]+/)*';
    return part.replace(/[.+^$()|]/g, '\\$&').replace(/\*/g, '[^/]*') + (i < parts.length - 1 ? '/' : '');
  }).join('');
  return new RegExp('^' + source + '$');
}

function coverageMap(documents, trackedFiles) {
  const coverage = new Map();
  const errors = [];
  for (const [doc, text] of Object.entries(documents)) {
    if (!isDocPath(doc) || !doc.endsWith('.md')) continue;
    const required = /^\.ai\/contexts\/[^/]+\.md$/.test(doc);
    const starts = /^\uFEFF?---[ \t]*\r?\n/.test(text);
    if (!starts) {
      if (required) errors.push(doc + ': missing covers front matter');
      continue;
    }
    try {
      const front = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m);
      if (!front) throw new Error('unterminated front matter');
      const data = yaml.load(front[1], { schema: yaml.JSON_SCHEMA });
      if (!data || typeof data !== 'object' || Array.isArray(data)
        || Object.keys(data).some(key => key !== 'covers') || !Array.isArray(data.covers)) {
        throw new Error('front matter must contain only covers: an array of source paths/globs');
      }
      const patterns = data.covers.map(glob => {
        const pattern = coverPattern(glob);
        if (!trackedFiles.some(file => pattern.test(file))) throw new Error('covers pattern matches no tracked file: ' + glob);
        return pattern;
      });
      coverage.set(doc, patterns);
    } catch (err) {
      errors.push(doc + ': ' + err.message);
    }
  }
  return { coverage, errors };
}

function checkDocs({ files, labels, body = '', documents = {}, trackedFiles = files }) {
  const { coverage, errors } = coverageMap(documents, trackedFiles);
  const covering = file => [...coverage].filter(([, patterns]) => patterns.some(pattern => pattern.test(file))).map(([doc]) => doc);
  const uncovered = [...new Set([...trackedFiles, ...files])].filter(isAppPath).filter(file => covering(file).length === 0);
  const report = ['Uncovered app files (' + uncovered.length + '), advisory:', ...uncovered.map(file => '  ' + file)];
  const hasDocs = files.some(file => isDocPath(file) && trackedFiles.includes(file));
  const reason = body.split(/\r?\n/).some(line => {
    const match = line.match(/^[ \t]*no docs:[ \t]*(\S.*)$/i);
    return match && match[1].trim() !== '<reason>';
  });
  const waived = labels.includes('no-docs') && reason;
  const missing = files.filter(isAppPath).filter(file => {
    const docs = covering(file);
    return docs.length ? !docs.some(doc => files.includes(doc)) : !hasDocs;
  });
  if (errors.length) return { ok: false, uncovered, message: [...errors, ...report].join('\n') };
  if (!waived && missing.length) {
    return {
      ok: false, uncovered,
      message: [
        'This PR changes the app without documentation:',
        ...missing.map(file => '  ' + file + (covering(file).length ? ' — update one of: ' + covering(file).join(', ') : ' — update any doc (uncovered)')),
        'Update a doc whose covers includes each changed app file.',
        'If none are needed, write "no docs: <reason>" in the body and add the "no-docs" label, then re-run this job.',
        ...report,
      ].join('\n'),
    };
  }
  return { ok: true, uncovered, message: ['docs check passed', ...report].join('\n') };
}

const USAGE = 'usage: check-docs.js --base <sha> --head <sha> (--labels <json array> [--body <text>] | --repo <owner/name> --pr <number>)';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--base', '--head', '--labels', '--body', '--repo', '--pr'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error(USAGE);
    opts[argv[i].slice(2)] = argv[i + 1];
  }
  if (!opts.base || !opts.head) throw new Error(USAGE);
  if (opts.labels === undefined && !(opts.repo && opts.pr)) throw new Error(USAGE);
  return opts;
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const labels = parseLabels(opts.labels !== undefined ? opts.labels
      : execFileSync('gh', ['api', `repos/${opts.repo}/issues/${opts.pr}/labels`, '--jq', '[.[].name]'], { encoding: 'utf8' }).trim());
    const files = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', `${opts.base}...${opts.head}`], { encoding: 'utf8' })
      .split('\0').filter(Boolean);
    const body = opts.body !== undefined ? opts.body : opts.repo && opts.pr
      ? execFileSync('gh', ['api', `repos/${opts.repo}/pulls/${opts.pr}`, '--jq', '.body // ""'], { encoding: 'utf8' }) : '';
    const root = path.join(__dirname, '..');
    const trackedFiles = execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, encoding: 'utf8' })
      .split('\0').filter(Boolean).filter(file => fs.existsSync(path.join(root, file)));
    const documents = Object.fromEntries(trackedFiles.filter(file => isDocPath(file) && file.endsWith('.md'))
      .map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
    const result = checkDocs({ files, labels, body, documents, trackedFiles });
    console.log(result.message);
    process.exitCode = result.ok ? 0 : 1;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
  }
}

module.exports = { checkDocs };
