#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { execFileSync } = require('node:child_process');
const { isAppPath, parseLabels } = require('./check-changelog');

const HUB_FILES = new Set([
  'main.js', 'preload.js', 'public/app.js', 'public/file-panel.js',
  'public/style.css', 'public/sidebar.js', 'public/index.html',
]);

function isDocPath(file) {
  return file.startsWith('docs/') || file.startsWith('.ai/contexts/') || file === 'README.md';
}

function isCoverageDoc(file) {
  return isDocPath(file) && file.endsWith('.md')
    && !/^(docs\/(decisions|product)\/|\.ai\/contexts\/_issues\.md$)|(^|\/)README\.md$/i.test(file);
}

function docBody(text = '') {
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(text)) return text.replace(/\r\n/g, '\n');
  return text.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m, '').replace(/\r\n/g, '\n');
}

function coverPattern(glob) {
  if (typeof glob !== 'string' || !glob || glob.trim() !== glob
    || /[\\\s?:[\]{}!]/.test(glob) || glob.startsWith('/')
    || glob.startsWith('*') || (!glob.includes('/') && glob.includes('*'))
    || glob.split('/').some(part => !part || part === '.' || part === '..')
    || glob.split('/').some(part => part.includes('**') && part !== '**')) {
    throw new Error('covers entries must be repo-relative paths with a literal directory/file prefix using only * or ** globs');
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
  const verified = new Map();
  const errors = [];
  for (const [doc, text] of Object.entries(documents)) {
    if (!isCoverageDoc(doc)) continue;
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
        || Object.keys(data).some(key => key !== 'covers' && key !== 'verified') || !Array.isArray(data.covers)) {
        throw new Error('front matter must contain only covers: an array of source paths/globs and optional verified');
      }
      if (Object.hasOwn(data, 'verified') && (typeof data.verified !== 'string'
        || !/^[0-9a-fA-F]{7,40} [0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(data.verified))) {
        throw new Error('verified must be a string matching <hex sha 7-40> <YYYY-MM-DD> with one space');
      }
      const patterns = data.covers.map(glob => {
        const pattern = coverPattern(glob);
        if (!trackedFiles.some(file => pattern.test(file))) throw new Error('covers pattern matches no tracked file: ' + glob);
        return pattern;
      });
      coverage.set(doc, patterns);
      verified.set(doc, data.verified ?? null);
    } catch (err) {
      errors.push(doc + ': ' + err.message);
    }
  }
  for (const file of new Set(trackedFiles)) {
    const owners = [...coverage].filter(([, patterns]) => patterns.some(pattern => pattern.test(file))).map(([doc]) => doc);
    if (owners.length > 4) errors.push(file + ': covered by ' + owners.length + ' docs (maximum 4): ' + owners.join(', '));
  }
  return { coverage, verified, errors };
}

function checkDocs({ files, labels, body = '', documents = {}, previousDocuments = {}, trackedFiles = files }) {
  const { coverage, errors } = coverageMap(documents, trackedFiles);
  const covering = file => [...coverage].filter(([, patterns]) => patterns.some(pattern => pattern.test(file))).map(([doc]) => doc);
  const uncovered = [...new Set([...trackedFiles, ...files])].filter(isAppPath).filter(file => covering(file).length === 0);
  const report = ['Uncovered app files (' + uncovered.length + '), advisory:', ...uncovered.map(file => '  ' + file)];
  const visible = text => docBody(text).replace(/[\s\p{Cc}\p{Cf}]/gu, '');
  const visibleLines = text => docBody(text).split('\n').map(visible).filter(Boolean);
  const deletedLines = new Set(Object.keys(previousDocuments).filter(doc => !Object.hasOwn(documents, doc))
    .flatMap(doc => visibleLines(previousDocuments[doc])));
  const changedBody = doc => Object.hasOwn(documents, doc) && visible(documents[doc]) !== visible(previousDocuments[doc])
    && (Object.hasOwn(previousDocuments, doc) || visibleLines(documents[doc]).some(line => !deletedLines.has(line)));
  const hasChangedCoverageDoc = files.some(file => isCoverageDoc(file) && trackedFiles.includes(file) && changedBody(file));
  const reason = body.split(/\r?\n/).some(line => {
    const match = line.match(/^[ \t]*(?:[-*+][ \t]+)?no docs:[ \t]*(\S.*)$/i);
    return match && match[1].trim() !== '<reason>';
  });
  const waived = labels.includes('no-docs') && reason;
  const missing = files.filter(isAppPath).filter(file => {
    if (HUB_FILES.has(file)) return !hasChangedCoverageDoc;
    const docs = covering(file);
    return docs.length ? !docs.some(doc => files.includes(doc) && changedBody(doc)) : !hasChangedCoverageDoc;
  });
  if (errors.length) return { ok: false, uncovered, message: [...errors, ...report].join('\n') };
  if (!waived && missing.length) {
    return {
      ok: false, uncovered,
      message: [
        'This PR changes the app without documentation:',
        ...missing.map(file => '  ' + file + (HUB_FILES.has(file) ? ' — update the body of any coverage doc (hub)' : covering(file).length ? ' — update one of: ' + covering(file).join(', ') : ' — update any coverage doc (uncovered)')),
        'Change non-whitespace body content outside front matter: any coverage doc for hubs, a matching owner for other covered files.',
        'If none are needed, write "- no docs: <reason>" on its own line in the body and add the "no-docs" label, then re-run this job.',
        ...report,
      ].join('\n'),
    };
  }
  return { ok: true, uncovered, message: ['docs check passed', ...report].join('\n') };
}

const USAGE = 'usage: check-docs.js --validate | --base <sha> --head <sha> (--labels <json array> [--body <text>] | --repo <owner/name> --pr <number>)';

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--validate') return { validate: true };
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
    const labels = opts.validate ? [] : parseLabels(opts.labels !== undefined ? opts.labels
      : execFileSync('gh', ['api', `repos/${opts.repo}/issues/${opts.pr}/labels`, '--jq', '[.[].name]'], { encoding: 'utf8' }).trim());
    const root = path.join(__dirname, '..');
    const trackedFiles = (opts.validate
      ? execFileSync('git', ['ls-files', '-z', '--cached'], { cwd: root, encoding: 'utf8' })
        .split('\0').filter(Boolean).filter(file => fs.existsSync(path.join(root, file)))
      : execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', opts.head], { cwd: root, encoding: 'utf8' })
        .split('\0').filter(Boolean));
    const documents = Object.fromEntries(trackedFiles.filter(file => isDocPath(file) && file.endsWith('.md'))
      .map(file => [file, opts.validate ? fs.readFileSync(path.join(root, file), 'utf8')
        : execFileSync('git', ['show', opts.head + ':' + file], { cwd: root, encoding: 'utf8' })]));
    let result;
    if (opts.validate) {
      result = checkDocs({ files: [], labels: [], documents, trackedFiles });
    } else {
      const files = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', `${opts.base}...${opts.head}`], { encoding: 'utf8' })
        .split('\0').filter(Boolean);
      const body = opts.body !== undefined ? opts.body : opts.repo && opts.pr
        ? execFileSync('gh', ['api', `repos/${opts.repo}/pulls/${opts.pr}`, '--jq', '.body // ""'], { encoding: 'utf8' }) : '';
      const base = execFileSync('git', ['merge-base', opts.base, opts.head], { cwd: root, encoding: 'utf8' }).trim();
      const baseFiles = new Set(execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', base], { cwd: root, encoding: 'utf8' }).split('\0'));
      const status = execFileSync('git', ['diff', '--name-status', '-M', '-C', '--find-copies-harder', '-z', `${opts.base}...${opts.head}`], { encoding: 'utf8' }).split('\0');
      const sources = new Map();
      for (let i = 0; i < status.length - 1;) {
        if (/^[RC]/.test(status[i])) { sources.set(status[i + 2], status[i + 1]); i += 3; } else i += 2;
      }
      const source = file => sources.get(file) || file;
      const previousDocuments = Object.fromEntries(files.filter(file => isCoverageDoc(file) && baseFiles.has(source(file)))
        .map(file => [file, execFileSync('git', ['show', base + ':' + source(file)], { cwd: root, encoding: 'utf8' })]));
      result = checkDocs({ files, labels, body, documents, previousDocuments, trackedFiles });
    }
    console.log(result.message);
    process.exitCode = result.ok ? 0 : 1;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 2;
  }
}

module.exports = { checkDocs, coverageMap, isCoverageDoc };
