#!/usr/bin/env node
'use strict';

// see docs/changelog.md ("Doc references")

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function renderPlain(text) {
  return decodeEntities(text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/(\*\*|\*)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}_])(__|_)(?=\S)([\s\S]*?\S)\2(?![\p{L}\p{N}_])/gu, '$1$3'));
}

function* unusedMarkerChars(heading, spans) {
  let outside = '';
  let from = 0;
  for (const span of spans) {
    outside += heading.slice(from, span.start);
    from = span.end;
  }
  outside += heading.slice(from);
  const used = new Set(heading + decodeEntities(heading) + renderPlain(outside));
  for (let c = 0xe000; c <= 0xf8ff; c++) if (!used.has(String.fromCharCode(c))) yield String.fromCharCode(c);
}

function renderWithMarkers(heading, spans, open, close) {
  let protectedText = '';
  let at = 0;
  spans.forEach((span, i) => {
    protectedText += `${heading.slice(at, span.start)}${open}${i}${close}`;
    at = span.end;
  });
  const rendered = renderPlain(protectedText + heading.slice(at));
  const pattern = new RegExp(`${open}(\\d+)${close}`, 'g');
  const seen = new Set();
  for (const m of rendered.matchAll(pattern)) {
    const index = Number(m[1]);
    if (index >= spans.length || seen.has(index)) return null;
    seen.add(index);
  }
  const rest = rendered.replace(pattern, '');
  if (rest.includes(open) || rest.includes(close)) return null;
  return rendered.replace(pattern, (whole, i) => spans[Number(i)].content);
}

function githubSlug(heading) {
  const spans = codeSpans(heading);
  const free = unusedMarkerChars(heading, spans);
  let text = null;
  for (let open = free.next(), close = free.next(); text === null && !close.done; open = free.next(), close = free.next()) {
    text = renderWithMarkers(heading, spans, open.value, close.value);
  }
  if (text === null) throw new Error('no usable private-use marker pair for heading slug');
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

function cellRanges(line) {
  const masked = mask(line, codeSpans(line));
  const seps = [];
  for (let i = 0; i < masked.length; i++) if (masked[i] === '|' && masked[i - 1] !== '\\') seps.push(i);
  let start = 0;
  let end = masked.length;
  const lead = line.search(/\S/);
  if (lead >= 0 && seps[0] === lead) { start = lead + 1; seps.shift(); }
  const trail = line.trimEnd().length - 1;
  if (trail >= start && seps.at(-1) === trail) { end = trail; seps.pop(); }
  const ranges = [];
  let from = start;
  for (const sep of seps) { ranges.push([from, sep]); from = sep + 1; }
  ranges.push([from, end]);
  return { ranges, pipes: masked.slice(lead).includes('|') };
}

function tableStarts(header, delimiter) {
  if (header === undefined || delimiter === undefined) return false;
  const head = cellRanges(header);
  const delim = cellRanges(delimiter);
  if (!head.pipes || !delimiter.includes('-')) return false;
  if (head.ranges.length !== delim.ranges.length) return false;
  return delim.ranges.every(([from, to]) => /^\s*:?-+:?\s*$/.test(delimiter.slice(from, to)));
}

function parseDoc(text) {
  const body = /^\uFEFF?---[ \t]*\r?\n/.test(text) ? text.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m, front => front.replace(/[^\r\n]/g, '')) : text;
  const lines = body.split(/\r?\n/);
  const blocks = [];
  const headings = [];
  const ids = [];
  let fence = null;
  let para = null;
  let table = null;
  let tables = 0;
  const flush = () => { if (para) blocks.push(para); para = null; };
  lines.forEach((line, i) => {
    const lineNo = i + 1;
    if (table && !fence) {
      const newBlock = /^\s{0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|>)/.test(line);
      if (line.trim() && line.includes('|') && !newBlock) {
        blocks.push({ text: line, line: lineNo, kind: 'table', table: table.id, row: table.rows++ });
        return;
      }
      table = null;
    }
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
    if (tableStarts(line, lines[i + 1])) {
      flush();
      table = { id: tables++, rows: 1 };
      blocks.push({ text: line, line: lineNo, kind: 'table', table: table.id, row: 0 });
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
  const occurrences = new Map();
  for (const heading of parsed.headings) {
    const base = githubSlug(heading);
    let slug = base;
    while (occurrences.has(slug)) {
      occurrences.set(base, occurrences.get(base) + 1);
      slug = `${base}-${occurrences.get(base)}`;
    }
    occurrences.set(slug, 0);
    anchors.add(slug);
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
    const rel = path.posix.normalize(joined || '.').replace(/\/$/, '') || '.';
    if (rel === '..' || rel.startsWith('../')) return null;
    if (rel === '.') return ['.'];
    return this.exists(rel) ? [rel] : null;
  }

  resolveCited(docDir, ref) {
    const clean = ref.replace(/\/$/, '');
    if (!clean.includes('/')) {
      if (this.exists(clean)) return [clean];
      const local = path.posix.join(docDir, clean);
      if (this.exists(local)) return [local];
      return this.byBase.get(clean) || (PATH_EXT.test(clean) ? null : []);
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
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file, timeout: 1000 });
  return new Set(Object.keys(sandbox.module.exports.SETTING_DEFAULTS || {}));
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

    const isIdent = s => IDENT.test(s.content) && !PATH_EXT.test(s.content.replace(/\(\)$/, '')) && !s.content.startsWith('settings.');
    const checkSymbol = (identSpan, files, fileRef) => {
      if (!files.length) return;
      const word = identSpan.content.replace(/\(\)$/, '').split('.').at(-1).replace(/\$/g, '\\$');
      const re = new RegExp(`(^|[^\\w$])${word}($|[^\\w$])`);
      add('symbol', doc, at(identSpan.start), `${identSpan.content} @ ${fileRef}`, files.some(file => re.test(repo.read(file))), 'identifier does not occur in the cited file');
    };
    spans.forEach((span, i) => {
      const next = spans[i + 1];
      if (!next) return;
      const gap = block.text.slice(span.end, next.start);
      if (isIdent(span) && cited[i + 1] && /^(?:\s+in\s+|\s*\(\s*)$/.test(gap)) checkSymbol(span, cited[i + 1], next.content);
      else if (cited[i] && isIdent(next) && /^ +$/.test(gap)) checkSymbol(next, cited[i], span.content);
      else if (cited[i] && span.content.includes('/') && /\(\s*$/.test(block.text.slice(0, span.start))) {
        for (let j = i + 1; j < spans.length && isIdent(spans[j]) && /^,\s*$/.test(block.text.slice(spans[j - 1].end, spans[j].start)); j++) {
          checkSymbol(spans[j], cited[i], span.content);
        }
      }
    });
  }

  if (!citesDefaults) return;
  let col = -1;
  for (const row of parsed.blocks.filter(block => block.kind === 'table')) {
    const cells = cellRanges(row.text).ranges.map(([from, to]) => row.text.slice(from, to));
    if (row.row === 0) col = cells.findIndex(cell => cell.trim() === 'Key');
    if (row.row < 2 || col < 0 || cells.length <= col) continue;
    for (const span of codeSpans(cells[col])) {
      if (!/^[A-Za-z_$][\w$]*$/.test(span.content)) continue;
      add('setting', doc, row.line, span.content, keys.has(span.content), 'no such key in SETTING_DEFAULTS (public/setting-defaults.js)');
    }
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
