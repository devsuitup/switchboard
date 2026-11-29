#!/usr/bin/env node
'use strict';

// see docs/changelog.md ("Doc references")

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const USAGE = 'usage: check-doc-refs.js [--root <dir>] [--allow <file>]';
const CATEGORIES = ['path', 'line', 'anchor', 'symbol', 'setting'];
const PATH_EXT = /\.(?:js|cjs|mjs|ts|json|md|ya?ml|sh|ps1|css|html)$/;
const PATH_SHAPE = /^(?:\.{1,2}\/)*[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)*\/?$/;
const IDENT = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:\(\))?$/;
const DOC = /^(?:(?:docs|\.ai)\/.+\.md|README\.md)$/;

function listFiles(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000,
  });
  return [...new Set(out.split('\0').filter(Boolean))]
    .filter(file => fs.existsSync(path.join(root, file)))
    .sort();
}

function githubSlug(heading) {
  const text = heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`/g, '')
    .replace(/\*\*|__/g, '');
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

function parseDoc(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  const headings = [];
  const ids = [];
  let fence = null;
  let para = null;
  const flush = () => { if (para) blocks.push(para); para = null; };
  lines.forEach((line, i) => {
    const lineNo = i + 1;
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && !line.slice(fenceMatch[0].length).trim()) fence = null;
      return;
    }
    if (fenceMatch) { flush(); fence = fenceMatch[1]; return; }
    for (const m of line.matchAll(/<a\s+(?:[^>]*\s)?(?:id|name)="([^"]+)"/g)) ids.push(m[1]);
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/);
    if (heading) {
      flush();
      headings.push(heading[1]);
      blocks.push({ text: line, line: lineNo, kind: 'heading' });
      return;
    }
    if (/^\s*\|/.test(line)) {
      flush();
      blocks.push({ text: line, line: lineNo, kind: 'table' });
      return;
    }
    if (!line.trim()) { flush(); return; }
    if (para && /^\s{0,3}(?:=+|-+)\s*$/.test(line) && !para.text.includes('\n')) headings.push(para.text.trim());
    if (para) para.text += `\n${line}`;
    else para = { text: line, line: lineNo, kind: 'para' };
  });
  flush();
  return { blocks, headings, ids };
}

function anchorsOf(parsed) {
  const anchors = new Set(parsed.ids);
  const seen = new Map();
  for (const heading of parsed.headings) {
    const variants = new Set([githubSlug(heading), githubSlug(heading.replace(/(^|[^\w])_+|_+(?=[^\w]|$)/g, '$1'))]);
    for (const slug of variants) {
      const count = seen.get(slug) || 0;
      seen.set(slug, count + 1);
      anchors.add(count ? `${slug}-${count}` : slug);
    }
  }
  return anchors;
}

function codeSpans(text) {
  const spans = [];
  const re = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
  let m;
  while ((m = re.exec(text))) {
    spans.push({ start: m.index, end: m.index + m[0].length, content: m[2].replace(/\s*\n\s*/g, ' ').trim() });
  }
  return spans;
}

function mask(text, spans) {
  let out = '';
  let at = 0;
  for (const span of spans) {
    out += text.slice(at, span.start) + text.slice(span.start, span.end).replace(/[^\n]/g, ' ');
    at = span.end;
  }
  return out + text.slice(at);
}

function lineCount(content) {
  const lines = content.split('\n');
  return lines.at(-1) === '' ? lines.length - 1 : lines.length;
}

class Repo {
  constructor(root, files) {
    this.root = root;
    this.files = new Set(files);
    this.dirs = new Set();
    this.byBase = new Map();
    for (const file of files) {
      const parts = file.split('/');
      for (let i = 1; i < parts.length; i++) this.dirs.add(parts.slice(0, i).join('/'));
      const base = parts.at(-1);
      if (!this.byBase.has(base)) this.byBase.set(base, []);
      this.byBase.get(base).push(file);
    }
    this.cache = new Map();
  }

  read(file) {
    if (!this.cache.has(file)) this.cache.set(file, fs.readFileSync(path.join(this.root, file), 'utf8'));
    return this.cache.get(file);
  }

  exists(rel) { return this.files.has(rel) || this.dirs.has(rel); }

  resolveLink(docDir, target) {
    const joined = target.startsWith('/') ? target.slice(1) : path.posix.join(docDir, target);
    const rel = path.posix.normalize(joined).replace(/\/$/, '');
    if (rel === '..' || rel.startsWith('../')) return null;
    return this.exists(rel || '.') ? [rel] : null;
  }

  resolveCited(docDir, ref) {
    const clean = ref.replace(/\/$/, '');
    if (!clean.includes('/')) {
      if (this.exists(clean)) return [clean];
      const local = path.posix.join(docDir, clean);
      if (this.exists(local)) return [local];
      return this.byBase.get(clean) || [];
    }
    if (clean.startsWith('./') || clean.startsWith('../')) {
      const local = this.resolveLink(docDir, clean);
      if (local) return local;
      const stripped = clean.replace(/^(?:\.{1,2}\/)+/, '');
      const suffix = [...this.files, ...this.dirs].filter(rel => rel === stripped || rel.endsWith(`/${stripped}`));
      if (suffix.length) return suffix;
      return PATH_EXT.test(clean) ? null : [];
    }
    const first = clean.split('/')[0];
    if (!this.exists(first) && !this.exists(path.posix.join(docDir, first))) return [];
    const found = [clean, path.posix.normalize(path.posix.join(docDir, clean))].filter(rel => this.exists(rel));
    if (found.length) return found;
    const suffix = [...this.files, ...this.dirs].filter(rel => rel.endsWith(`/${clean}`));
    return suffix.length ? suffix : null;
  }
}

function citedPath(content) {
  const m = content.match(/^(.+?)(?::(\d+)(?:-(\d+))?)?$/);
  if (!m) return null;
  const ref = m[1];
  if (!PATH_SHAPE.test(ref) || /^(?:\.[A-Za-z0-9]+)+$/.test(ref)) return null;
  if (!ref.includes('/') && !PATH_EXT.test(ref)) return null;
  return { ref, from: m[2] && Number(m[2]), to: m[3] && Number(m[3]) };
}

function settingKeys(root) {
  const file = path.join(root, 'public', 'setting-defaults.js');
  if (!fs.existsSync(file)) return new Set();
  delete require.cache[require.resolve(file)];
  return new Set(Object.keys(require(file).SETTING_DEFAULTS || {}));
}

function checkDoc(repo, doc, keys, anchorCache, add) {
  const text = repo.read(doc);
  const parsed = parseDoc(text);
  const docDir = path.posix.dirname(doc);
  const citesDefaults = text.includes('setting-defaults.js');
  const anchorsFor = (file) => {
    if (!anchorCache.has(file)) anchorCache.set(file, anchorsOf(parseDoc(repo.read(file))));
    return anchorCache.get(file);
  };
  const lineOk = (files, from, to) => files.some(file => repo.files.has(file)
    && lineCount(repo.read(file)) >= Math.max(from, to || 0) && from >= 1 && (!to || to >= from));

  for (const block of parsed.blocks) {
    const spans = codeSpans(block.text);
    const masked = mask(block.text, spans);
    const at = offset => block.line + (block.text.slice(0, offset).match(/\n/g) || []).length;

    const links = [];
    for (const m of masked.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+[^)]*)?\)/g)) links.push({ target: m[1], offset: m.index });
    for (const m of masked.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?=\s|$)/gm)) links.push({ target: m[1], offset: m.index });
    for (const { target, offset } of links) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const hash = target.indexOf('#');
      let filePart = (hash < 0 ? target : target.slice(0, hash)).split('?')[0];
      const anchor = hash < 0 ? null : target.slice(hash + 1);
      try { filePart = decodeURIComponent(filePart); } catch { /* keep raw */ }
      const resolved = filePart ? repo.resolveLink(docDir, filePart) : [doc];
      if (!add('path', doc, at(offset), target, resolved !== null, 'linked file or directory does not exist')) continue;
      if (anchor === null || anchor === '') continue;
      const lines = anchor.match(/^L(\d+)(?:-L(\d+))?$/);
      if (lines) add('line', doc, at(offset), target, lineOk(resolved, Number(lines[1]), lines[2] && Number(lines[2])), 'line is past the end of the file');
      else if (resolved[0].endsWith('.md') && repo.files.has(resolved[0])) {
        add('anchor', doc, at(offset), target, anchorsFor(resolved[0]).has(decodeURIComponent(anchor).toLowerCase()), 'no heading or anchor with this slug');
      }
    }

    const cited = spans.map(span => {
      const setting = span.content.match(/^settings\.([A-Za-z_$][\w$]*)$/);
      if (setting && !PATH_EXT.test(span.content)) {
        add('setting', doc, at(span.start), span.content, keys.has(setting[1]), 'no such key in SETTING_DEFAULTS (public/setting-defaults.js)');
        return null;
      }
      const ref = citedPath(span.content);
      if (!ref) return null;
      const resolved = repo.resolveCited(docDir, ref.ref);
      if (resolved && resolved.length === 0) return null;
      if (!add('path', doc, at(span.start), ref.ref, resolved !== null, 'cited path does not exist')) return null;
      if (ref.from) add('line', doc, at(span.start), span.content, lineOk(resolved, ref.from, ref.to), 'line is past the end of the file');
      return resolved.filter(file => repo.files.has(file));
    });

    spans.forEach((span, i) => {
      const next = spans[i + 1];
      if (!next) return;
      const gap = block.text.slice(span.end, next.start);
      const isIdent = s => IDENT.test(s.content) && !PATH_EXT.test(s.content.replace(/\(\)$/, '')) && !s.content.startsWith('settings.');
      let ident;
      let files;
      let fileRef;
      if (isIdent(span) && cited[i + 1] && /^(?:\s+in\s+|\s*\(\s*)$/.test(gap)) [ident, files, fileRef] = [span.content, cited[i + 1], next.content];
      else if (cited[i] && isIdent(next) && /^ +$/.test(gap)) [ident, files, fileRef] = [next.content, cited[i], span.content];
      else return;
      if (!files.length) return;
      const word = ident.replace(/\(\)$/, '').split('.').at(-1).replace(/\$/g, '\\$');
      const re = new RegExp(`(^|[^\\w$])${word}($|[^\\w$])`);
      add('symbol', doc, at(span.start), `${ident} @ ${fileRef}`, files.some(file => re.test(repo.read(file))), 'identifier does not occur in the cited file');
    });
  }

  if (!citesDefaults) return;
  const tableBlocks = parsed.blocks.filter(block => block.kind === 'table');
  for (let i = 0; i < tableBlocks.length; i++) {
    const cells = block => mask(block.text, codeSpans(block.text)).split('|').slice(1, -1);
    const header = tableBlocks[i];
    const sep = tableBlocks[i + 1];
    if (!sep || sep.line !== header.line + 1 || !/^\s*\|[\s|:-]+\|?\s*$/.test(sep.text)) continue;
    const col = cells(header).findIndex(cell => cell.trim() === 'Key');
    if (col < 0) continue;
    for (let j = i + 2; j < tableBlocks.length && tableBlocks[j].line === tableBlocks[j - 1].line + 1; j++) {
      const row = tableBlocks[j];
      const masked = cells(row);
      if (masked.length <= col) continue;
      const start = 1 + masked.slice(0, col).reduce((sum, cell) => sum + cell.length + 1, 0) + row.text.indexOf('|');
      const cellText = row.text.slice(start, start + masked[col].length);
      for (const span of codeSpans(cellText)) {
        if (!/^[A-Za-z_$][\w$]*$/.test(span.content)) continue;
        add('setting', doc, row.line, span.content, keys.has(span.content), 'no such key in SETTING_DEFAULTS (public/setting-defaults.js)');
      }
    }
    i += 1;
  }
}

function validAllowEntry(entry) {
  return entry && typeof entry === 'object' && !Array.isArray(entry)
    && Object.keys(entry).sort().join(',') === 'doc,reason,ref'
    && ['doc', 'ref', 'reason'].every(key => typeof entry[key] === 'string' && entry[key].trim());
}

function checkDocRefs({ root, allow = [], files = listFiles(root) }) {
  const repo = new Repo(root, files);
  const keys = settingKeys(root);
  const allowErrors = [];
  const allowMap = new Map();
  for (const entry of allow) {
    if (!validAllowEntry(entry)) { allowErrors.push(`allow-list entry ${JSON.stringify(entry)} needs a non-empty doc, ref and reason`); continue; }
    allowMap.set(`${entry.doc}\0${entry.ref}`, { entry, used: false });
  }
  const counts = Object.fromEntries(CATEGORIES.map(category => [category, 0]));
  const failures = [];
  let allowed = 0;
  const add = (category, doc, line, ref, ok, message) => {
    counts[category] += 1;
    if (ok) return true;
    const hit = allowMap.get(`${doc}\0${ref}`) || allowMap.get(`${doc}\0${category}:*`);
    if (hit) { hit.used = true; allowed += 1; return false; }
    failures.push({ doc, line, category, ref, message });
    return false;
  };
  const anchorCache = new Map();
  for (const doc of files.filter(file => DOC.test(file))) checkDoc(repo, doc, keys, anchorCache, add);
  for (const { entry, used } of allowMap.values()) {
    if (!used) allowErrors.push(`unused allow-list entry: ${entry.doc} ${entry.ref}`);
  }
  return { ok: failures.length === 0 && allowErrors.length === 0, failures, allowErrors, allowed, counts };
}

function formatReport(result) {
  const lines = result.failures.map(f => `${f.doc}:${f.line}: ${f.category}: ${f.ref} — ${f.message}`);
  lines.push(...result.allowErrors);
  const checked = CATEGORIES.map(category => `${category} ${result.counts?.[category] || 0}`).join(', ');
  const n = result.failures.length;
  lines.push(`doc refs: checked ${checked}; ${n} failure${n === 1 ? '' : 's'}, ${result.allowed} allow-listed, ${result.allowErrors.length} allow-list error${result.allowErrors.length === 1 ? '' : 's'}`);
  if (!result.ok) lines.push('Fix the doc to match the code, or add {doc, ref, reason} to scripts/doc-refs-allow.json for a true exception.');
  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--root', '--allow'].includes(argv[i]) || argv[i + 1] === undefined) throw new Error(USAGE);
    opts[argv[i].slice(2)] = argv[i + 1];
  }
  return opts;
}

function loadAllow(file, required) {
  if (!required && !fs.existsSync(file)) return [];
  const allow = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(allow)) throw new Error(`${file} must hold a JSON array`);
  return allow;
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const root = path.resolve(opts.root || path.join(__dirname, '..'));
    const allow = loadAllow(opts.allow ? path.resolve(opts.allow) : path.join(root, 'scripts', 'doc-refs-allow.json'), Boolean(opts.allow));
    const result = checkDocRefs({ root, allow });
    (result.ok ? console.log : console.error)(formatReport(result));
    process.exitCode = result.ok ? 0 : 1;
  } catch (err) {
    console.error(`check-doc-refs: ${err.message}`);
    process.exitCode = 2;
  }
}

module.exports = { checkDocRefs, githubSlug, formatReport };
