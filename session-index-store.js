'use strict';
const { applySessionName, establishTranscriptBaseline } = require('./session-name');

// see .ai/contexts/session-index-writer.md
function openSessionIndexStore({ readonly = true, clock = () => performance.now(), onPinChange = () => {} } = {}) {
const Database = require('better-sqlite3');
const path = require('path');
const os = require('os');

const DATA_DIR = process.env.SWITCHBOARD_DATA_DIR
  ? path.resolve(process.env.SWITCHBOARD_DATA_DIR.replace(/^~(?=$|\/)/, os.homedir()))
  : path.join(os.homedir(), '.switchboard');
const fs = require('fs');
if (!readonly && !fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'switchboard.db');

const OLD_LOCATIONS = process.env.SWITCHBOARD_DATA_DIR ? [] : [
  path.join(os.homedir(), '.claude', 'browser', 'switchboard.db'),
  path.join(os.homedir(), '.claude', 'browser', 'session-browser.db'),
  path.join(os.homedir(), '.claude', 'session-browser.db'),
];

const IS_DEFAULT_DATA_DIR = !process.env.SWITCHBOARD_DATA_DIR;
if (!readonly && IS_DEFAULT_DATA_DIR && !fs.existsSync(DB_PATH)) {
  for (const oldPath of OLD_LOCATIONS) {
    if (fs.existsSync(oldPath)) {
      fs.renameSync(oldPath, DB_PATH);
      try { fs.renameSync(oldPath + '-wal', DB_PATH + '-wal'); } catch {}
      try { fs.renameSync(oldPath + '-shm', DB_PATH + '-shm'); } catch {}
      break;
    }
  }
}
const raw = new Database(DB_PATH, { readonly, fileMustExist: readonly, timeout: 100 });
let budget = null;
const measured = [];
let chunkSize = 32;
const totalChanges = () => raw.prepare('SELECT total_changes() AS n').get().n;
const db = new Proxy(raw, {
  get(target, key) {
    if (key === 'prepare') return sql => {
      const statement = raw.prepare(sql);
      return new Proxy(statement, { get(stmt, method) {
        const value = stmt[method];
        if (typeof value !== 'function') return value;
        if (!['run', 'get', 'all'].includes(method)) return value.bind(stmt);
        return (...args) => {
          if (!budget) return value.apply(stmt, args);
          budget.bytes += Buffer.byteLength(JSON.stringify(args));
          const changes = totalChanges();
          const started = clock();
          const result = value.apply(stmt, args);
          const ms = clock() - started;
          budget.statements.push(ms);
          budget.ms += ms;
          budget.rows += totalChanges() - changes;
          return result;
        };
      } });
    };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
if (!readonly) raw.exec('CREATE TEMP TABLE pin_changes (line TEXT NOT NULL)');
const pinChangesSelect = readonly ? null : raw.prepare('SELECT line FROM pin_changes ORDER BY rowid');
const pinChangesDelete = readonly ? null : raw.prepare('DELETE FROM pin_changes');
function recordPinChange(ids, before, after, source) {
  if (before === after || !ids.length) return;
  const prefixes = ids.map(id => String(id).slice(0, 8).replace(/[^a-zA-Z0-9-]/g, '?')).join(',');
  raw.prepare('INSERT INTO pin_changes (line) VALUES (?)').run(`[pin] ids=${prefixes} ${before}→${after} source=${source}`);
}
function transact(command) {
  let sample, pinLines;
  const result = raw.transaction(() => {
    budget = { bytes: 0, statements: [], ms: 0, rows: 0 };
    try {
      const value = command();
      sample = { ms: budget.ms, rows: budget.rows, bytes: budget.bytes, statements: budget.statements };
      pinLines = pinChangesSelect.all();
      if (pinLines.length) pinChangesDelete.run();
      return value;
    } finally { budget = null; }
  }).immediate();
  for (const { line } of pinLines) {
    try { onPinChange(line); } catch {}
  }
  measured.push(sample);
  if (measured.length > 256) measured.shift();
  if (sample.ms > 10) chunkSize = Math.max(1, Math.floor(chunkSize / Math.max(2, Math.ceil(sample.ms / 10))));
  else if (sample.ms < 5 && sample.rows <= 32 && sample.bytes <= 65536) chunkSize = Math.min(32, chunkSize + 1);
  return result;
}
function chunkUnit(fn, count, reserve = { rows: 1, bytes: 536 }) {
  const previous = { bytes: budget.bytes, rows: budget.rows };
  raw.exec('SAVEPOINT writer_unit');
  try {
    const result = fn();
    if (count && (budget.rows > 32 - reserve.rows || budget.bytes > 65536 - reserve.bytes)) {
      raw.exec('ROLLBACK TO writer_unit');
      Object.assign(budget, previous);
      return { deferred: true };
    }
    return { result };
  } finally { raw.exec('RELEASE writer_unit'); }
}

let searchFtsRecreated = false;
if (!readonly) {

db.exec(`
  CREATE TABLE IF NOT EXISTS project_delete_fences (
    projectKey TEXT PRIMARY KEY, epoch INTEGER NOT NULL, operationId TEXT, blocked INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_project_delete_blocked ON project_delete_fences(blocked);
  CREATE TABLE IF NOT EXISTS project_delete_operations (
    operationId TEXT PRIMARY KEY, projectKey TEXT NOT NULL, expectedEpoch INTEGER NOT NULL,
    ownedEpoch INTEGER, manifestHash TEXT NOT NULL, membershipDigest TEXT NOT NULL,
    writerMembershipDigest TEXT NOT NULL, optionsJson TEXT NOT NULL, state TEXT NOT NULL,
    phase TEXT NOT NULL, startRevision INTEGER, lastRevision INTEGER, nextUnit INTEGER NOT NULL,
    totalUnits INTEGER NOT NULL, sealed INTEGER NOT NULL, errorJson TEXT,
    createdAt INTEGER NOT NULL, finishedAt INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_project_delete_state ON project_delete_operations(projectKey, state);
  CREATE INDEX IF NOT EXISTS idx_project_delete_terminal ON project_delete_operations(finishedAt, operationId);
  CREATE TABLE IF NOT EXISTS project_delete_units (
    operationId TEXT NOT NULL REFERENCES project_delete_operations(operationId) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL, category TEXT NOT NULL, targetJson TEXT NOT NULL,
    status TEXT NOT NULL, resultJson TEXT, PRIMARY KEY(operationId, ordinal)
  );
  CREATE INDEX IF NOT EXISTS idx_project_delete_target ON project_delete_units(category, json_extract(targetJson, '$.id'));
  CREATE TRIGGER IF NOT EXISTS project_delete_units_cascade AFTER DELETE ON project_delete_operations
    BEGIN DELETE FROM project_delete_units WHERE operationId = OLD.operationId; END;
`);

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 100');

db.pragma('synchronous = NORMAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS session_requests (
    stemKey TEXT PRIMARY KEY, suppliedHash TEXT, rawHash TEXT, family TEXT NOT NULL,
    actualStem TEXT NOT NULL, resultBytes BLOB, createdAt INTEGER NOT NULL,
    completedAt INTEGER, revision INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_request_commands (
    domainId TEXT NOT NULL, actionToken TEXT NOT NULL, command TEXT NOT NULL,
    argsHash TEXT NOT NULL, rawHash TEXT, outcomeJson TEXT NOT NULL,
    revision INTEGER NOT NULL, createdAt INTEGER NOT NULL,
    PRIMARY KEY(domainId, actionToken)
  );
  CREATE INDEX IF NOT EXISTS idx_session_request_conflicts
    ON session_request_commands(domainId, command, rawHash);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS session_meta (
    sessionId TEXT PRIMARY KEY,
    name TEXT,
    starred INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0
  )
`);

db.exec(`CREATE TABLE IF NOT EXISTS session_meta_fields (
  sessionId TEXT NOT NULL, field TEXT NOT NULL, revision INTEGER NOT NULL, source TEXT NOT NULL,
  PRIMARY KEY (sessionId, field)
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_session_meta_fields_revision ON session_meta_fields(revision)');
if (!db.prepare('PRAGMA table_info(session_meta_fields)').all().some(c => c.name === 'transcriptTitle')) {
  db.exec('ALTER TABLE session_meta_fields ADD COLUMN transcriptTitle TEXT');
}
if (!db.prepare('PRAGMA table_info(session_meta_fields)').all().some(c => c.name === 'updatedAt')) {
  db.exec('ALTER TABLE session_meta_fields ADD COLUMN updatedAt INTEGER');
}

db.exec(`
  CREATE TABLE IF NOT EXISTS session_cache (
    sessionId TEXT PRIMARY KEY,
    folder TEXT NOT NULL,
    projectPath TEXT,
    summary TEXT,
    firstPrompt TEXT,
    created TEXT,
    modified TEXT,
    messageCount INTEGER DEFAULT 0,
    slug TEXT,
    aiTitle TEXT,
    parentSessionId TEXT,
    agentId TEXT,
    subagentType TEXT,
    description TEXT,
    fileMtime TEXT
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cache_meta (
    folder TEXT PRIMARY KEY,
    projectPath TEXT,
    indexMtimeMs REAL
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  )
`);

db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_folder ON session_cache(folder)');
db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_slug ON session_cache(slug)');

const migrations = [
  
  () => {},
  
  (db) => {
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
    try { db.exec('DELETE FROM search_map'); } catch {}
    try { db.exec('DROP TABLE IF EXISTS search_fts'); } catch {}
    searchFtsRecreated = true;
  },

  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN aiTitle TEXT'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },

  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN parentSessionId TEXT'); } catch {}
    try { db.exec('ALTER TABLE session_cache ADD COLUMN agentId TEXT'); } catch {}
    try { db.exec('ALTER TABLE session_cache ADD COLUMN subagentType TEXT'); } catch {}
    try { db.exec('ALTER TABLE session_cache ADD COLUMN description TEXT'); } catch {}
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_parent ON session_cache(parentSessionId)'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },

  (db) => {
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS session_metrics (
        sessionId TEXT NOT NULL,
        date TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        messageCount INTEGER DEFAULT 0,
        toolCallCount INTEGER DEFAULT 0,
        inputTokens INTEGER DEFAULT 0,
        outputTokens INTEGER DEFAULT 0,
        cacheReadTokens INTEGER DEFAULT 0,
        cacheCreationTokens INTEGER DEFAULT 0,
        PRIMARY KEY (sessionId, date, model)
      )`);
      if (db.prepare("SELECT type FROM sqlite_master WHERE name = 'session_metrics'").get()?.type === 'table') db.exec('CREATE INDEX IF NOT EXISTS idx_session_metrics_date ON session_metrics(date)');
    } catch {}
  },

  (db) => {
    try { db.exec('DROP TABLE IF EXISTS search_fts'); } catch {}
    try { db.exec('DROP TABLE IF EXISTS search_content'); } catch {}
    try { db.exec('DELETE FROM search_map'); } catch {}
    try { db.exec('VACUUM'); } catch {}
    searchFtsRecreated = true;
  },

  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN fileMtime TEXT'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },

  (db) => {
    try {
      const row = db.prepare('SELECT COUNT(*) AS cnt FROM session_cache').get();
      if (row.cnt > 0) {
        
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('initial_scan_complete', 'true')").run();
      }
    } catch {}
  },

  (db) => {
    try {

      const bad = db.prepare(`SELECT sessionId, folder FROM session_cache
         WHERE summary LIKE '<command-name>%' OR summary LIKE '<command-message>%'
            OR summary LIKE '<local-command-stdout>%'`
      ).all();
      if (bad.length === 0) return;
      const delRow = db.prepare('DELETE FROM session_cache WHERE sessionId = ?');
      const delFolderMeta = db.prepare('DELETE FROM cache_meta WHERE folder = ?');

      db.transaction(() => {
        for (const { sessionId, folder } of bad) {
          delRow.run(sessionId);
          if (folder) delFolderMeta.run(folder);
        }

        try {
          const delMetrics = db.prepare('DELETE FROM session_metrics WHERE sessionId = ?');
          const delFts = db.prepare("DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = 'session' AND id = ?)");
          const delContent = db.prepare("DELETE FROM search_content WHERE rowid IN (SELECT rowid FROM search_map WHERE type = 'session' AND id = ?)");
          const delMap = db.prepare("DELETE FROM search_map WHERE type = 'session' AND id = ?");
          for (const { sessionId } of bad) {
            delMetrics.run(sessionId);
            delFts.run(sessionId);
            delContent.run(sessionId);
            delMap.run(sessionId);
          }
        } catch {}
      })();
    } catch {}
  },
];

const currentDbVersion = (() => {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'db_version'").get();
    return row ? JSON.parse(row.value) : 0;
  } catch { return 0; }
})();

for (let i = currentDbVersion; i < migrations.length; i++) {
  migrations[i](db);
}
if (migrations.length > currentDbVersion) {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('db_version', ?)").run(JSON.stringify(migrations.length));
}

{
  const cols = new Set(db.prepare('PRAGMA table_info(session_cache)').all().map(c => c.name));
  let mustReindex = false;
  if (!cols.has('aiTitle')) db.exec('ALTER TABLE session_cache ADD COLUMN aiTitle TEXT');

  for (const col of ['parentSessionId', 'agentId', 'subagentType', 'description', 'bridgeSessionId', 'mergedIntoSessionId']) {
    if (!cols.has(col)) {
      db.exec(`ALTER TABLE session_cache ADD COLUMN ${col} TEXT`);
      mustReindex = true;
    }
  }
  // see .ai/contexts/session-cache.md ("SDK-launched sessions")
  if (!cols.has('entrypoint')) db.exec('ALTER TABLE session_cache ADD COLUMN entrypoint TEXT');
  if (!cols.has('scheduleSlug')) db.exec('ALTER TABLE session_cache ADD COLUMN scheduleSlug TEXT');
  if (!cols.has('continuationIndex')) db.exec('ALTER TABLE session_cache ADD COLUMN continuationIndex TEXT');
  if (!cols.has('runtime')) db.exec("ALTER TABLE session_cache ADD COLUMN runtime TEXT DEFAULT 'claude'");
  if (!cols.has('sessionFile')) db.exec('ALTER TABLE session_cache ADD COLUMN sessionFile TEXT');
  if (!cols.has('customTitle')) db.exec('ALTER TABLE session_cache ADD COLUMN customTitle TEXT');
  if (!cols.has('workflowRunId')) db.exec('ALTER TABLE session_cache ADD COLUMN workflowRunId TEXT');
  if (!cols.has('messageCountIndex')) db.exec('ALTER TABLE session_cache ADD COLUMN messageCountIndex TEXT');
  if (db.prepare("SELECT value FROM settings WHERE key = 'custom_title_backfill_version'").get()?.value !== '2') {
    db.transaction(() => {
      db.exec(`UPDATE session_meta_fields SET transcriptTitle = NULL WHERE field = 'name' AND source = 'user'
        AND sessionId IN (SELECT sessionId FROM session_cache WHERE parentSessionId IS NULL AND instr(folder, '::') = 0)`);
      db.exec("UPDATE session_cache SET customTitle = NULL WHERE parentSessionId IS NULL AND instr(folder, '::') = 0");
      db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES ('custom_title_backfill_version', '2')").run();
    })();
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_parent ON session_cache(parentSessionId)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_agent ON session_cache(agentId)');

  db.exec(`CREATE TABLE IF NOT EXISTS session_metrics (
    sessionId TEXT NOT NULL,
    date TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    messageCount INTEGER DEFAULT 0,
    toolCallCount INTEGER DEFAULT 0,
    inputTokens INTEGER DEFAULT 0,
    outputTokens INTEGER DEFAULT 0,
    cacheReadTokens INTEGER DEFAULT 0,
    cacheCreationTokens INTEGER DEFAULT 0,
    PRIMARY KEY (sessionId, date, model)
  )`);
  if (db.prepare("SELECT type FROM sqlite_master WHERE name = 'session_metrics'").get()?.type === 'table') db.exec('CREATE INDEX IF NOT EXISTS idx_session_metrics_date ON session_metrics(date)');
  if (!cols.has('fileMtime')) {
    db.exec('ALTER TABLE session_cache ADD COLUMN fileMtime TEXT');

    mustReindex = true;
  }
  if (!cols.has('fileSize')) db.exec('ALTER TABLE session_cache ADD COLUMN fileSize INTEGER');
  if (!cols.has('fullReadStamp')) db.exec('ALTER TABLE session_cache ADD COLUMN fullReadStamp TEXT');
  db.exec('CREATE TABLE IF NOT EXISTS session_name_derivation (sessionId TEXT PRIMARY KEY, witness TEXT)');
  db.exec('CREATE TRIGGER IF NOT EXISTS session_name_derivation_delete AFTER DELETE ON session_cache BEGIN DELETE FROM session_name_derivation WHERE sessionId = OLD.sessionId; END');
  const folderColumns = new Set(db.prepare('PRAGMA table_info(cache_meta)').all().map(row => row.name));
  for (const [name, type] of [['fullIndexVersion', 'INTEGER'], ['fullIndexConfig', 'TEXT'], ['fullIndexPending', 'TEXT'], ['readFailures', 'TEXT']]) {
    if (!folderColumns.has(name)) db.exec(`ALTER TABLE cache_meta ADD COLUMN ${name} ${type}`);
  }
  if (mustReindex) {
    db.exec('DELETE FROM session_cache');
    db.exec('DELETE FROM cache_meta');

    db.exec("DELETE FROM settings WHERE key = 'initial_scan_complete'");
  }
}

db.exec('CREATE TEMP TABLE search_staging (token TEXT PRIMARY KEY, id TEXT, type TEXT, folder TEXT, title TEXT, body TEXT)');
}
db.pragma('busy_timeout = 100');
const FTS_BODY_MAX_CHARS = 32768; 

const { createSessionSearch } = require('./fts-match');
const { mergeSearchBodyRefs } = require('./src/main/session-index/session-refs');

db.exec(`
  CREATE TABLE IF NOT EXISTS search_content (
    rowid INTEGER PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    body  TEXT NOT NULL DEFAULT ''
  )
`);

if (!readonly && (searchFtsRecreated || !db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'search_fts'").get())) {
  db.exec('UPDATE cache_meta SET fullIndexVersion = NULL, fullIndexConfig = NULL');
}
db.exec(`
  CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    title, body,
    content='search_content',
    tokenize='trigram case_sensitive 0'
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS search_map (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    type TEXT NOT NULL,
    folder TEXT
  )
`);

db.exec('CREATE INDEX IF NOT EXISTS idx_search_map_type_id ON search_map(type, id)');

let cacheUpsertStatement = null;
const stmts = {
  fullIndexBegin: db.prepare('UPDATE cache_meta SET fullIndexPending = ?, fullIndexVersion = NULL, fullIndexConfig = NULL WHERE folder = ?'),
  fullIndexInvalidate: db.prepare('UPDATE cache_meta SET fullIndexVersion = NULL, fullIndexConfig = NULL WHERE folder = ?'),
  fullIndexSeal: db.prepare('UPDATE cache_meta SET fullIndexVersion = ?, fullIndexConfig = ?, fullIndexPending = NULL WHERE folder = ? AND fullIndexPending = ?'),
  fullReadCertify: db.prepare('UPDATE session_cache SET fullReadStamp = ? WHERE sessionId = ? AND folder = ?'),
  fullReadInvalidate: db.prepare('UPDATE session_cache SET fullReadStamp = NULL WHERE sessionId = ?'),
  get: db.prepare('SELECT * FROM session_meta WHERE sessionId = ?'),
  getAll: db.prepare('SELECT * FROM session_meta'),
  upsertName: db.prepare(`
    INSERT INTO session_meta (sessionId, name) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET name = excluded.name
  `),
  upsertStar: db.prepare(`
    INSERT INTO session_meta (sessionId, starred) VALUES (?, 1)
    ON CONFLICT(sessionId) DO UPDATE SET starred = CASE WHEN starred = 1 THEN 0 ELSE 1 END
  `),
  setStar: db.prepare(`INSERT INTO session_meta (sessionId, starred) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET starred = excluded.starred`),
  upsertArchived: db.prepare(`
    INSERT INTO session_meta (sessionId, archived) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET archived = excluded.archived
  `),
  
  cacheCount: db.prepare('SELECT COUNT(*) as cnt FROM session_cache'),
  cacheGetAll: db.prepare('SELECT * FROM session_cache'),
  // see .ai/contexts/cli-harnesses.md (the writer's runtime and sessionFile columns)
  get cacheUpsert() { return cacheUpsertStatement || (cacheUpsertStatement = db.prepare(`
    INSERT INTO session_cache (sessionId, folder, projectPath, summary, firstPrompt, created, modified, messageCount, slug, aiTitle, parentSessionId, agentId, subagentType, description, fileMtime, bridgeSessionId, mergedIntoSessionId, entrypoint, scheduleSlug, continuationIndex, customTitle, fileSize, workflowRunId, messageCountIndex, runtime, sessionFile, fullReadStamp)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, 'claude'), ?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET
      runtime = COALESCE(?, session_cache.runtime), sessionFile = COALESCE(excluded.sessionFile, session_cache.sessionFile),
      folder = excluded.folder, projectPath = excluded.projectPath,
      summary = excluded.summary, firstPrompt = excluded.firstPrompt,
      created = excluded.created, modified = excluded.modified,
      messageCount = excluded.messageCount, slug = excluded.slug,
      messageCountIndex = excluded.messageCountIndex,
      aiTitle = excluded.aiTitle, fileMtime = excluded.fileMtime,
      fileSize = excluded.fileSize,
      fullReadStamp = excluded.fullReadStamp,
      workflowRunId = excluded.workflowRunId,
      parentSessionId = excluded.parentSessionId, agentId = excluded.agentId,
      subagentType = excluded.subagentType, description = excluded.description,
      bridgeSessionId = excluded.bridgeSessionId,
      mergedIntoSessionId = excluded.mergedIntoSessionId,
      entrypoint = excluded.entrypoint, scheduleSlug = excluded.scheduleSlug,
      continuationIndex = excluded.continuationIndex, customTitle = COALESCE(excluded.customTitle, session_cache.customTitle)
  `)); },
  cacheGetByParent: db.prepare('SELECT * FROM session_cache WHERE parentSessionId = ? ORDER BY created ASC'),

  cacheGetByFolder: db.prepare('SELECT * FROM session_cache WHERE folder = ?'),
  cacheGetMissingEntrypoint: db.prepare('SELECT sessionId, folder FROM session_cache WHERE entrypoint IS NULL AND parentSessionId IS NULL'),
  cacheSetEntrypoint: db.prepare('UPDATE session_cache SET entrypoint = ? WHERE sessionId = ?'),
  cacheSetContinuationIndex: db.prepare('UPDATE session_cache SET continuationIndex = ? WHERE sessionId = ?'),
  cacheSetFileSize: db.prepare('UPDATE session_cache SET fileSize = ? WHERE sessionId = ?'),
  cacheSetCustomTitle: db.prepare('UPDATE session_cache SET customTitle = ? WHERE sessionId = ? AND customTitle IS NULL AND fileMtime IS ?'),
  cacheGetMissingCustomTitle: db.prepare('SELECT sessionId, folder, fileMtime FROM session_cache WHERE customTitle IS NULL AND parentSessionId IS NULL'),
  cacheGetFolder: db.prepare('SELECT folder FROM session_cache WHERE sessionId = ?'),
  cacheGetSession: db.prepare('SELECT * FROM session_cache WHERE sessionId = ?'),
  cacheDeleteSession: db.prepare('DELETE FROM session_cache WHERE sessionId = ?'),
  cacheDeleteFolder: db.prepare('DELETE FROM session_cache WHERE folder = ?'),

  cacheTouchModified: db.prepare('UPDATE session_cache SET modified = ?, fileMtime = ? WHERE sessionId = ?'),
  
  metricsDeleteBySession: db.prepare('DELETE FROM session_metrics WHERE sessionId = ?'),
  metricsDeleteByFolder: db.prepare('DELETE FROM session_metrics WHERE sessionId IN (SELECT sessionId FROM session_cache WHERE folder = ?)'),
  metricsInsert: db.prepare(`
    INSERT INTO session_metrics
      (sessionId, date, model, messageCount, toolCallCount, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  
  metaGet: db.prepare('SELECT * FROM cache_meta WHERE folder = ?'),
  metaGetAll: db.prepare('SELECT * FROM cache_meta'),
  metaUpsert: db.prepare(`
    INSERT INTO cache_meta (folder, projectPath, indexMtimeMs)
    VALUES (?, ?, ?)
    ON CONFLICT(folder) DO UPDATE SET
      projectPath = excluded.projectPath, indexMtimeMs = excluded.indexMtimeMs
  `),
  metaDelete: db.prepare('DELETE FROM cache_meta WHERE folder = ?'),

  searchDeleteContentBySession: db.prepare('DELETE FROM search_content WHERE rowid IN (SELECT rowid FROM search_map WHERE type = \'session\' AND id = ?)'),
  searchDeleteBySession: db.prepare('DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = \'session\' AND id = ?)'),
  searchMapDeleteBySession: db.prepare('DELETE FROM search_map WHERE type = \'session\' AND id = ?'),
  searchDeleteContentByFolder: db.prepare('DELETE FROM search_content WHERE rowid IN (SELECT rowid FROM search_map WHERE type = \'session\' AND folder = ?)'),
  searchDeleteByFolder: db.prepare('DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = \'session\' AND folder = ?)'),
  searchMapDeleteByFolder: db.prepare('DELETE FROM search_map WHERE type = \'session\' AND folder = ?'),
  searchDeleteContentByType: db.prepare('DELETE FROM search_content WHERE rowid IN (SELECT rowid FROM search_map WHERE type = ?)'),
  searchDeleteByType: db.prepare('DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = ?)'),
  searchMapDeleteByType: db.prepare('DELETE FROM search_map WHERE type = ?'),

  searchInsertContent: db.prepare('INSERT OR REPLACE INTO search_content(rowid, title, body) VALUES (?, ?, ?)'),
  searchInsertFts: db.prepare('INSERT OR REPLACE INTO search_fts(rowid, title, body) SELECT rowid, title, body FROM search_content WHERE rowid = ?'),
  searchInsertMap: db.prepare('INSERT OR REPLACE INTO search_map(id, type, folder) VALUES (?, ?, ?)'),
  searchMapLookup: db.prepare('SELECT rowid FROM search_map WHERE id = ? AND type = ?'),

  searchUpdateTitle: db.prepare('UPDATE search_content SET title = ? WHERE rowid = (SELECT rowid FROM search_map WHERE id = ? AND type = ?)'),
  searchDeleteContentByRowid: db.prepare('DELETE FROM search_content WHERE rowid = ?'),
  searchDeleteByRowid: db.prepare('DELETE FROM search_fts WHERE rowid = ?'),
  searchMapDeleteByRowid: db.prepare('DELETE FROM search_map WHERE rowid = ?'),
  searchContentGet: db.prepare('SELECT title, body FROM search_content WHERE rowid = ?'),
  searchUpdateBody: db.prepare('UPDATE search_content SET body = ? WHERE rowid = ?'),

  searchFtsDeleteRow: db.prepare("INSERT INTO search_fts(search_fts, rowid, title, body) SELECT 'delete', rowid, title, body FROM search_content WHERE rowid = ?"),
  searchFtsInsertRow: db.prepare('INSERT INTO search_fts(rowid, title, body) SELECT rowid, title, body FROM search_content WHERE rowid = ?'),
  
  settingsGet: db.prepare('SELECT value FROM settings WHERE key = ?'),
  settingsUpsert: db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `),
  settingsDelete: db.prepare('DELETE FROM settings WHERE key = ?'),
  settingsKeysWithPrefix: db.prepare('SELECT key FROM settings WHERE substr(key, 1, ?) = ?'),
};

const metaFieldGet = db.prepare('SELECT revision, source, transcriptTitle, updatedAt FROM session_meta_fields WHERE sessionId = ? AND field = ?');
const metaGetWithNameSource = db.prepare(`SELECT m.*, f.source AS nameSource, f.revision AS nameRevision, f.transcriptTitle AS nameTranscriptTitle FROM session_meta m
  LEFT JOIN session_meta_fields f ON f.sessionId = m.sessionId AND f.field = 'name' WHERE m.sessionId = ?`);
const metaFieldNext = db.prepare('SELECT COALESCE(MAX(revision), 0) + 1 AS revision FROM session_meta_fields');
const metaFieldSet = db.prepare(`INSERT INTO session_meta_fields (sessionId, field, revision, source, transcriptTitle, updatedAt) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(sessionId, field) DO UPDATE SET revision = excluded.revision, source = excluded.source, transcriptTitle = excluded.transcriptTitle, updatedAt = excluded.updatedAt`);
function setMetaField(sessionId, field, revision, source, transcriptTitle, updatedAt = Date.now()) {
  metaFieldSet.run(sessionId, field, revision, source, transcriptTitle, updatedAt);
}

const rekeySessionMeta = db.transaction((oldId, newId, title) => {
  if (oldId === newId) return;
  const original = stmts.get.get(oldId);
  if (!original) return;
  const target = stmts.get.get(newId);
  const values = {};
  for (const field of ['name', 'starred', 'archived']) {
    const from = metaFieldGet.get(oldId, field), to = metaFieldGet.get(newId, field);
    const copy = field !== 'name' || (from ? from.source === 'user' : original.name !== title);
    const keepTarget = field !== 'name' || (to ? to.source === 'user' : target?.name !== stmts.cacheGetSession.get(newId)?.customTitle);
    const useOriginal = copy && (!target || !keepTarget || (from?.revision || 0) > (to?.revision || 0));
    values[field] = useOriginal ? original[field] : (keepTarget ? target?.[field] : null) ?? (field === 'name' ? null : 0);
    if (useOriginal) setMetaField(newId, field, from?.revision ?? 0, from?.source || 'user', from?.transcriptTitle ?? null, from?.updatedAt ?? null);
  }
  db.prepare(`INSERT INTO session_meta (sessionId, name, starred, archived) VALUES (?, ?, ?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET name = excluded.name, starred = excluded.starred, archived = excluded.archived`)
    .run(newId, values.name, values.starred, values.archived);
  recordPinChange([oldId, newId], target?.starred ? 1 : 0, values.starred ? 1 : 0, 'rekey');
});

const copySessionMeta = db.transaction((oldId, newId, title) => {
  if (oldId === newId) return;
  const original = stmts.get.get(oldId);
  if (!original) return;
  const target = stmts.get.get(newId);
  const values = {};
  for (const field of ['name', 'starred', 'archived']) {
    const from = metaFieldGet.get(oldId, field), to = metaFieldGet.get(newId, field);
    const sourceSet = field === 'name' ? (from ? from.source === 'user' : !!original.name && original.name !== title) : !!(from || original[field]);
    const targetSet = to?.source === 'user' && (to.revision || 0) > 0;
    const copy = sourceSet && !targetSet;
    values[field] = copy ? original[field] : target?.[field] ?? (field === 'name' ? null : 0);
    if (copy) setMetaField(newId, field, from?.revision ?? 0, from?.source || 'user', from?.transcriptTitle ?? null, from?.updatedAt ?? null);
  }
  db.prepare(`INSERT INTO session_meta (sessionId, name, starred, archived) VALUES (?, ?, ?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET name = excluded.name, starred = excluded.starred, archived = excluded.archived`)
    .run(newId, values.name, values.starred, values.archived);
  recordPinChange([oldId, newId], target?.starred ? 1 : 0, values.starred ? 1 : 0, 'copy');
});

function getMeta(sessionId, withNameSource = false) {
  if (withNameSource) return metaGetWithNameSource.get(sessionId) || null;
  return stmts.get.get(sessionId) || null;
}

function getAllMeta(withNameSource = false) {
  const rows = withNameSource ? db.prepare(`SELECT m.*, f.source AS nameSource, f.revision AS nameRevision, f.transcriptTitle AS nameTranscriptTitle FROM session_meta m
    LEFT JOIN session_meta_fields f ON f.sessionId = m.sessionId AND f.field = 'name'`).all() : stmts.getAll.all();
  const map = new Map();
  for (const row of rows) map.set(row.sessionId, row);
  return map;
}

const partIds = ids => Array.isArray(ids) ? [...new Set(ids)] : [ids];
const setName = db.transaction((ids, name, source = 'user') => {
  for (const sessionId of partIds(ids)) {
    const previous = getMeta(sessionId, true);
    const next = applySessionName(previous, sessionId, name, source, stmts.cacheGetSession.get(sessionId)?.customTitle ?? null);
    if (next === previous) continue;
    stmts.upsertName.run(sessionId, name);
    setMetaField(sessionId, 'name', metaFieldNext.get().revision, source, next.nameTranscriptTitle);
  }
});

const toggleStar = db.transaction(sessionId => {
  const before = getMeta(sessionId)?.starred ? 1 : 0;
  stmts.upsertStar.run(sessionId);
  setMetaField(sessionId, 'starred', metaFieldNext.get().revision, 'user', null);
  const row = stmts.get.get(sessionId);
  recordPinChange([sessionId], before, row.starred, 'icon');
  return row.starred;
});

const setStarred = db.transaction((ids, starred) => {
  const changed = [];
  for (const sessionId of partIds(ids)) {
    if (!!getMeta(sessionId)?.starred !== !!starred) changed.push(sessionId);
    stmts.setStar.run(sessionId, starred ? 1 : 0);
    setMetaField(sessionId, 'starred', metaFieldNext.get().revision, 'user', null);
  }
  recordPinChange(changed, starred ? 0 : 1, starred ? 1 : 0, 'icon');
  return starred ? 1 : 0;
});

const setArchived = db.transaction((ids, archived) => {
  for (const sessionId of partIds(ids)) {
    stmts.upsertArchived.run(sessionId, archived ? 1 : 0);
    setMetaField(sessionId, 'archived', metaFieldNext.get().revision, 'user', null);
  }
});

function isCachePopulated() {
  return stmts.cacheCount.get().cnt > 0;
}

function getAllCached() {
  return stmts.cacheGetAll.all();
}

const projectsRevisionQuery = db.prepare('SELECT total_changes() AS changes');
function getProjectsRevision() {
  return `${projectsRevisionQuery.get().changes}:${db.pragma('data_version', { simple: true })}`;
}

const upsertCachedSessionsBatch = db.transaction((sessions) => {
  for (const s of sessions) {
    const previous = getMeta(s.sessionId, true);
    const next = establishTranscriptBaseline(previous, s);
    stmts.cacheUpsert.run(
      s.sessionId, s.folder, s.projectPath, s.summary,
      s.firstPrompt, s.created, s.modified, s.messageCount || 0,
      s.slug || null, s.aiTitle || null,
      s.parentSessionId || null, s.agentId || null,
      s.subagentType || null, s.description || null,
      s.fileMtime || null, s.bridgeSessionId || null, s.mergedIntoSessionId || null,
      typeof s.entrypoint === 'string' ? s.entrypoint : null,
      s.scheduleSlug || null, s.continuationIndex || null, s.customTitle ?? null, s.fileSize ?? null, s.workflowRunId || null, s.messageCountIndex || null,
      s.runtime || null, s.sessionFile || null, s.fullReadStamp ?? null, s.runtime || null
    );
    if (next !== previous) setMetaField(s.sessionId, 'name', previous.nameRevision ?? 0, 'user', next.nameTranscriptTitle, metaFieldGet.get(s.sessionId, 'name')?.updatedAt ?? null);
  }
});

const replaceSessionMetricsBatch = db.transaction((sessionId, rows) => {
  stmts.metricsDeleteBySession.run(sessionId);
  for (const r of rows || []) stmts.metricsInsert.run(sessionId, r.date, r.model || '', r.messageCount | 0,
    r.toolCallCount | 0, r.inputTokens | 0, r.outputTokens | 0, r.cacheReadTokens | 0, r.cacheCreationTokens | 0);
});
function replaceSessionMetrics(sessionId, rows) { replaceSessionMetricsBatch(sessionId, rows); }

function getCachedByParent(parentSessionId) {
  return stmts.cacheGetByParent.all(parentSessionId);
}

function upsertCachedSessions(sessions) {
  upsertCachedSessionsBatch(sessions);
}

const setCachedCustomTitles = db.transaction((pairs) => {
  for (const { sessionId, customTitle, fileMtime, promoteName = false } of pairs) {
    const changed = stmts.cacheSetCustomTitle.run(customTitle || '', sessionId, fileMtime || null).changes;
    const field = metaFieldGet.get(sessionId, 'name');
    if (changed && (!field || field.source === 'user') && field?.transcriptTitle == null && getMeta(sessionId)?.name) {
      setMetaField(sessionId, 'name', field?.revision ?? 0, 'user', customTitle || '', field?.updatedAt ?? null);
    }
    if (changed && promoteName && customTitle && field?.source === 'transcript') setName(sessionId, customTitle, 'transcript');
  }
});

function getCachedMissingEntrypoint() {
  return stmts.cacheGetMissingEntrypoint.all();
}

function getCachedMissingCustomTitle() {
  return stmts.cacheGetMissingCustomTitle.all();
}

const setCachedEntrypoints = db.transaction((pairs) => {
  for (const { sessionId, entrypoint } of pairs) stmts.cacheSetEntrypoint.run(entrypoint, sessionId);
});

function getCachedByFolder(folder) {
  return stmts.cacheGetByFolder.all(folder);
}

function getCachedFolder(sessionId) {
  const row = stmts.cacheGetFolder.get(sessionId);
  return row ? row.folder : null;
}

function getCachedSession(sessionId) {
  return stmts.cacheGetSession.get(sessionId) || null;
}

function deleteCachedSession(sessionId) {
  stmts.metricsDeleteBySession.run(sessionId);
  stmts.cacheDeleteSession.run(sessionId);
}

function deleteCachedFolder(folder, opts) {

  stmts.metricsDeleteByFolder.run(folder);
  stmts.cacheDeleteFolder.run(folder);
  if (opts?.preserveFullIndex && getFolderMeta(folder)?.fullIndexPending) setFolderMeta(folder, null, 0);
  else stmts.metaDelete.run(folder);
}

function getFolderMeta(folder) {
  return stmts.metaGet.get(folder) || null;
}

function getAllFolderMeta() {
  const rows = stmts.metaGetAll.all();
  const map = new Map();
  for (const row of rows) map.set(row.folder, row);
  return map;
}

let folderFailuresStatement;
function setFolderMeta(folder, projectPath, indexMtimeMs, failures) {
  stmts.metaUpsert.run(folder, projectPath, indexMtimeMs);
  if (failures !== undefined) {
    folderFailuresStatement ||= db.prepare('UPDATE cache_meta SET readFailures = ? WHERE folder = ?');
    folderFailuresStatement.run(failures.length ? JSON.stringify(failures) : null, folder);
  }
}

function beginFullIndex(folder, token) {
  const previous = getFolderMeta(folder);
  if (!previous) setFolderMeta(folder, null, 0);
  stmts.fullIndexBegin.run(token, folder);
  return previous;
}

function invalidateFullIndex(folder) {
  stmts.fullIndexInvalidate.run(folder);
}

function sealFullIndex(folder, token, version, config, capturedConfig) {
  if (capturedConfig) {
    const root = JSON.parse(capturedConfig).roots[0];
    const current = require('./src/main/session-index/full-read-state').fullIndexConfig({ ...(getSetting('global') || {}), remappedProjects: getSetting('projectRemaps') || {} }, root);
    if (current !== capturedConfig) return false;
  }
  return stmts.fullIndexSeal
    .run(version, config, folder, token).changes === 1;
}

function certifyFullRead(folder, token, sessionId, stamp, witness) {
  if (getFolderMeta(folder)?.fullIndexPending !== token) return false;
  const row = getCachedSession(sessionId);
  if (!row || require('./src/main/session-index/full-read-state').rowWitness(row) !== witness) return false;
  return stmts.fullReadCertify.run(stamp, sessionId, folder).changes === 1;
}

let nameDerivationGet;
function getNameDerivation(sessionId) {
  nameDerivationGet ||= db.prepare('SELECT witness FROM session_name_derivation WHERE sessionId = ?');
  return nameDerivationGet.get(sessionId)?.witness ?? null;
}

function deriveCachedName(sessionId, expectedStamp, expectedMeta, collision) {
  const { nameDerivationWitness } = require('./src/main/session-index/full-read-state');
  const row = getCachedSession(sessionId);
  if (!row?.fullReadStamp || row.fullReadStamp !== expectedStamp || nameDerivationWitness(getMeta(sessionId, true), collision) !== expectedMeta) return false;
  const previous = getMeta(sessionId, true);
  if (row.customTitle && !collision && !(previous?.name === row.customTitle && previous?.nameSource === 'transcript'
    && previous?.nameTranscriptTitle === row.customTitle)) setName(sessionId, row.customTitle, 'transcript');
  const meta = getMeta(sessionId, true);
  const name = meta?.name || row.customTitle || row.aiTitle || '';
  const title = (name ? name + ' ' : '') + row.summary;
  const current = db.prepare("SELECT c.title FROM search_map m JOIN search_content c ON c.rowid = m.rowid WHERE m.id = ? AND m.type = 'session'").get(sessionId);
  if (current?.title !== title) updateSearchTitle(sessionId, 'session', title);
  return { witness: nameDerivationWitness(meta, collision), collision };
}

function certifyNameDerivation(sessionId, expectedStamp, witness, collision) {
  const { nameDerivationWitness } = require('./src/main/session-index/full-read-state');
  if (getCachedSession(sessionId)?.fullReadStamp !== expectedStamp || nameDerivationWitness(getMeta(sessionId, true), collision) !== witness) return false;
  const next = collision ? null : witness;
  if (getNameDerivation(sessionId) === next) return true;
  db.prepare('INSERT INTO session_name_derivation (sessionId, witness) VALUES (?, ?) ON CONFLICT(sessionId) DO UPDATE SET witness = excluded.witness')
    .run(sessionId, next);
  return true;
}

const upsertSearchEntriesBatch = db.transaction((entries) => {
  for (const e of entries) {
    if (e.refsMerge) {
      mergeSearchRefs(e);
      continue;
    }

    const existing = stmts.searchMapLookup.get(e.id, e.type);
    if (existing) {
      stmts.searchDeleteByRowid.run(existing.rowid);
      stmts.searchDeleteContentByRowid.run(existing.rowid);
      stmts.searchMapDeleteByRowid.run(existing.rowid);
    }
    const result = stmts.searchInsertMap.run(e.id, e.type, e.folder || null);
    const rid = result.lastInsertRowid;
    const title = e.title || '';

    const body = (e.body || '').slice(0, FTS_BODY_MAX_CHARS);

    stmts.searchInsertContent.run(rid, title, body);
    stmts.searchInsertFts.run(rid);
  }
});

// see docs/decisions/0006-search-refs.md
function mergeSearchRefs(entry) {
  const existing = stmts.searchMapLookup.get(entry.id, entry.type);
  const current = existing && stmts.searchContentGet.get(existing.rowid);
  if (!current) return;
  const body = mergeSearchBodyRefs(current.body, entry.refs || []);
  if (body === current.body) return;
  stmts.searchFtsDeleteRow.run(existing.rowid);
  stmts.searchUpdateBody.run(body, existing.rowid);
  stmts.searchFtsInsertRow.run(existing.rowid);
}

function beginSearchEntry(token, entry) {
  db.prepare("INSERT INTO search_staging(token, id, type, folder, title, body) VALUES (?, ?, ?, ?, ?, '')")
    .run(token, entry.id, entry.type, entry.folder || null, entry.title || '');
}
function appendSearchBody(token, body) {
  db.prepare('UPDATE search_staging SET body = body || ? WHERE token = ?').run(body, token);
}
function publishSearchEntry(token) {
  const entry = db.prepare('SELECT id, type, folder, title FROM search_staging WHERE token = ?').get(token);
  if (!entry) throw new Error('search staging entry missing');
  const row = entry.type === 'session' && getCachedSession(entry.id);
  const title = row ? ((getMeta(entry.id)?.name || row.customTitle || row.aiTitle || '') + ' ' + (row.summary || '')).trimStart() : entry.title;
  const existing = stmts.searchMapLookup.get(entry.id, entry.type);
  if (existing) {
    stmts.searchDeleteByRowid.run(existing.rowid);
    stmts.searchDeleteContentByRowid.run(existing.rowid);
    stmts.searchMapDeleteByRowid.run(existing.rowid);
  }
  const rid = stmts.searchInsertMap.run(entry.id, entry.type, entry.folder).lastInsertRowid;
  db.prepare('INSERT INTO search_content(rowid, title, body) SELECT ?, ?, body FROM search_staging WHERE token = ?').run(rid, title, token);
  stmts.searchInsertFts.run(rid);
  db.prepare('DELETE FROM search_staging WHERE token = ?').run(token);
}

function deleteSearchSession(sessionId) {

  stmts.searchDeleteBySession.run(sessionId);
  stmts.searchDeleteContentBySession.run(sessionId);
  stmts.searchMapDeleteBySession.run(sessionId);
}

function deleteSearchFolder(folder) {
  
  stmts.searchDeleteByFolder.run(folder);
  stmts.searchDeleteContentByFolder.run(folder);
  stmts.searchMapDeleteByFolder.run(folder);
}

function deleteSearchType(type) {
  
  stmts.searchDeleteByType.run(type);
  stmts.searchDeleteContentByType.run(type);
  stmts.searchMapDeleteByType.run(type);
}

function upsertSearchEntries(entries) {
  upsertSearchEntriesBatch(entries);
}

function getSearchFileIds(type) {
  return db.prepare('SELECT id FROM search_map WHERE type = ?').all(type).map(row => row.id);
}

const applySearchFileBatch = db.transaction((type, deletes, entries) => {
  for (const id of deletes) {
    const existing = stmts.searchMapLookup.get(id, type);
    if (!existing) continue;
    stmts.searchDeleteByRowid.run(existing.rowid);
    stmts.searchDeleteContentByRowid.run(existing.rowid);
    stmts.searchMapDeleteByRowid.run(existing.rowid);
  }
  upsertSearchEntriesBatch(entries);
});

function updateSearchTitle(id, type, title) {

  try {
    const mapRow = stmts.searchMapLookup.get(id, type);
    if (!mapRow) return;
    const rid = mapRow.rowid;
    const contentRow = stmts.searchContentGet.get(rid);
    if (!contentRow) return;
    
    stmts.searchFtsDeleteRow.run(rid);
    stmts.searchUpdateTitle.run(title, id, type);

    stmts.searchFtsInsertRow.run(rid);
  } catch {}
}

let sessionSearch;
function searchByType(type, query, limit = 50, titleOnly = false) {
  try {
    sessionSearch ||= createSessionSearch(db);
    return sessionSearch(type, query, limit, titleOnly);
  } catch {
    return [];
  }
}

function isSearchIndexPopulated() {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM search_map WHERE type = ?').get('session');
  return row.cnt > 0;
}

function getSetting(key) {
  const row = stmts.settingsGet.get(key);
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return row.value; }
}

function setSetting(key, value) {
  stmts.settingsUpsert.run(key, JSON.stringify(value));
}

function deleteSetting(key) {
  stmts.settingsDelete.run(key);
}

function listSettingKeys(prefix) {
  return stmts.settingsKeysWithPrefix.all(prefix.length, prefix).map(row => row.key);
}

const INITIAL_SCAN_COMPLETE_KEY = 'initial_scan_complete';

function isInitialScanComplete() {
  return getSetting(INITIAL_SCAN_COMPLETE_KEY) === true;
}

function setInitialScanComplete() {
  setSetting(INITIAL_SCAN_COMPLETE_KEY, true);
}

let dailyMetricsStmt;
function getDailyMetrics() {
  dailyMetricsStmt ??= db.prepare(`
    SELECT date,
           SUM(messageCount)            AS messageCount,
           SUM(toolCallCount)           AS toolCallCount,
           SUM(inputTokens + outputTokens) AS tokens,
           COUNT(DISTINCT sessionId)    AS sessionCount
    FROM session_metrics
    GROUP BY date
    ORDER BY date ASC
  `);
  return dailyMetricsStmt.all();
}

let dailyModelTokensStmt;
function getDailyModelTokens() {
  dailyModelTokensStmt ??= db.prepare(`
    SELECT date, model, SUM(inputTokens + outputTokens) AS tokens
    FROM session_metrics
    WHERE model != ''
    GROUP BY date, model
  `);
  const rows = dailyModelTokensStmt.all();
  const byDate = new Map();
  for (const r of rows) {
    let entry = byDate.get(r.date);
    if (!entry) {
      entry = { date: r.date, tokensByModel: {} };
      byDate.set(r.date, entry);
    }
    entry.tokensByModel[r.model] = r.tokens;
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

let modelUsageStmt;
function getModelUsage() {
  modelUsageStmt ??= db.prepare(`
    SELECT model,
           SUM(inputTokens)  AS inputTokens,
           SUM(outputTokens) AS outputTokens
    FROM session_metrics
    WHERE model != ''
    GROUP BY model
  `);
  const rows = modelUsageStmt.all();
  const out = {};
  for (const r of rows) {
    out[r.model] = { inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
  return out;
}

let totalSessionsStmt;
let totalMetricsStmt;
function getTotalCounts() {
  totalSessionsStmt ??= db.prepare(
    'SELECT COUNT(*) AS cnt FROM session_cache WHERE parentSessionId IS NULL AND mergedIntoSessionId IS NULL'
  );
  totalMetricsStmt ??= db.prepare(`
    SELECT
      SUM(messageCount)            AS totalMessages,
      SUM(toolCallCount)           AS totalToolCalls,
      SUM(inputTokens + outputTokens) AS totalTokens
    FROM session_metrics
  `);
  const sessions = totalSessionsStmt.get();
  const metrics = totalMetricsStmt.get();
  return {
    totalSessions: sessions.cnt || 0,
    totalMessages: metrics.totalMessages || 0,
    totalToolCalls: metrics.totalToolCalls || 0,
    totalTokens: metrics.totalTokens || 0,
  };
}

function closeDb() {
  if (!raw.open) return;
  if (!readonly) {
    const result = db.pragma('wal_checkpoint(TRUNCATE)');
    if (result.some(row => row.busy)) throw new Error('writer WAL checkpoint is busy');
  }
  db.close();
}

// see .ai/contexts/session-cache.md ("Bridge history divergence")
if (!readonly) try {
  if (getSetting('bridge_uuid_index_version') !== 1) {
    db.transaction(() => {
      const bridged = db.prepare("SELECT sessionId, folder FROM session_cache WHERE parentSessionId IS NULL AND bridgeSessionId IS NOT NULL AND bridgeSessionId != ''").all();
      setSetting('bridge_uuid_reindex_folders', [...new Set(bridged.map(row => row.folder))]);
      const deleteFolderMeta = db.prepare('DELETE FROM cache_meta WHERE folder = ?');
      for (const { sessionId, folder } of bridged) {
        deleteSearchSession(sessionId);
        deleteCachedSession(sessionId);
        deleteFolderMeta.run(folder);
      }
      setSetting('bridge_uuid_index_version', 1);
    })();
  }
} catch (err) {
  console.warn('Bridge UUID repair failed; will retry on next database open:', err.message);
}

// see .ai/contexts/cli-harnesses.md ("Codex adapter"): rows indexed before #1145 lack the codex exec mark
if (!readonly) try {
  if (getSetting('codex_exec_entrypoint_version') !== 1) {
    db.transaction(() => {
      db.exec("UPDATE session_cache SET fileMtime = NULL WHERE runtime = 'codex'");
      db.exec("UPDATE cache_meta SET indexMtimeMs = NULL WHERE folder LIKE 'codex/%'");
      setSetting('codex_exec_entrypoint_version', 1);
    })();
  }
} catch (err) {
  console.warn('Codex exec re-read failed; will retry on next database open:', err.message);
}

let producerOwnersReady = false, producerOwnersRevision, producerHistorySeen = false;
function prepareProducerOwners() {
  const history = projectDeletion.hasHistory(), revision = getProjectsRevision();
  if (producerOwnersReady && !producerHistorySeen && revision !== producerOwnersRevision) {
    db.exec('DROP TRIGGER session_owner_insert; DROP TRIGGER session_owner_update; DROP TRIGGER session_owner_delete; DROP TABLE session_owner_links');
    producerOwnersReady = false;
  }
  if (!producerOwnersReady) {
    db.transaction(() => {
      db.exec(`CREATE TEMP TABLE session_owner_links (sourceId TEXT NOT NULL, targetId TEXT NOT NULL, PRIMARY KEY(sourceId, targetId));
        CREATE INDEX idx_session_owner_target ON session_owner_links(targetId);
        INSERT OR IGNORE INTO session_owner_links SELECT sessionId, sessionId FROM session_cache;
        INSERT OR IGNORE INTO session_owner_links SELECT sessionId, parentSessionId FROM session_cache WHERE parentSessionId IS NOT NULL;
        INSERT OR IGNORE INTO session_owner_links SELECT sessionId, mergedIntoSessionId FROM session_cache WHERE mergedIntoSessionId IS NOT NULL;
        INSERT OR IGNORE INTO session_owner_links SELECT sessionId, bridgeSessionId FROM session_cache WHERE bridgeSessionId IS NOT NULL;
        INSERT OR IGNORE INTO session_owner_links SELECT s.sessionId, j.value FROM session_cache s,
          json_each(CASE WHEN json_valid(s.continuationIndex) THEN s.continuationIndex ELSE '{}' END, '$.ids') j WHERE j.type='text';`);
      const populate = `INSERT OR IGNORE INTO session_owner_links VALUES (NEW.sessionId, NEW.sessionId);
        INSERT OR IGNORE INTO session_owner_links SELECT NEW.sessionId, NEW.parentSessionId WHERE NEW.parentSessionId IS NOT NULL;
        INSERT OR IGNORE INTO session_owner_links SELECT NEW.sessionId, NEW.mergedIntoSessionId WHERE NEW.mergedIntoSessionId IS NOT NULL;
        INSERT OR IGNORE INTO session_owner_links SELECT NEW.sessionId, NEW.bridgeSessionId WHERE NEW.bridgeSessionId IS NOT NULL;
        INSERT OR IGNORE INTO session_owner_links SELECT NEW.sessionId, value FROM
          json_each(CASE WHEN json_valid(NEW.continuationIndex) THEN NEW.continuationIndex ELSE '{}' END, '$.ids') WHERE type='text';`;
      db.exec(`CREATE TEMP TRIGGER session_owner_insert AFTER INSERT ON session_cache WHEN EXISTS (SELECT 1 FROM project_delete_operations UNION ALL SELECT 1 FROM project_delete_fences WHERE blocked=1 LIMIT 1) BEGIN ${populate} END;
        CREATE TEMP TRIGGER session_owner_update AFTER UPDATE OF sessionId, parentSessionId, mergedIntoSessionId, bridgeSessionId, continuationIndex ON session_cache
          WHEN EXISTS (SELECT 1 FROM project_delete_operations UNION ALL SELECT 1 FROM project_delete_fences WHERE blocked=1 LIMIT 1) BEGIN DELETE FROM session_owner_links WHERE sourceId=OLD.sessionId; ${populate} END;
        CREATE TEMP TRIGGER session_owner_delete AFTER DELETE ON session_cache WHEN EXISTS (SELECT 1 FROM project_delete_operations UNION ALL SELECT 1 FROM project_delete_fences WHERE blocked=1 LIMIT 1) BEGIN DELETE FROM session_owner_links WHERE sourceId=OLD.sessionId; END;`);
    })();
    producerOwnersReady = true;
  }
  producerHistorySeen ||= history;
  producerOwnersRevision = getProjectsRevision();
}

let preparedDeletionStatements;
function deletionStatements() {
return preparedDeletionStatements ??= {
  ownerRows: null,
  hasFences: db.prepare('SELECT 1 FROM project_delete_fences LIMIT 1'),
  hasHistory: db.prepare('SELECT 1 FROM project_delete_operations UNION ALL SELECT 1 FROM project_delete_fences WHERE blocked=1 LIMIT 1'),
  sessionHistory: db.prepare("SELECT DISTINCT o.projectKey FROM project_delete_units u JOIN project_delete_operations o USING(operationId) WHERE u.category='session' AND json_extract(u.targetJson, '$.id')=?"),
  folderHistory: db.prepare("SELECT DISTINCT o.projectKey FROM project_delete_units u JOIN project_delete_operations o USING(operationId), json_each(u.targetJson, '$.folderKeys') f WHERE u.category='finalize' AND f.value=?"),
  projectHistory: db.prepare('SELECT 1 FROM project_delete_operations WHERE projectKey=? LIMIT 1'),
  historySealedThrough: db.prepare('SELECT 1 FROM project_delete_operations WHERE projectKey=? AND (sealed=0 OR ownedEpoch>?) LIMIT 1'),
  partial: db.prepare("SELECT 1 FROM project_delete_operations WHERE projectKey=? AND state='partial' AND sealed=1 AND ownedEpoch=? LIMIT 1"),
  fence: db.prepare('SELECT * FROM project_delete_fences WHERE projectKey = ?'),
  setFence: !readonly && db.prepare(`INSERT INTO project_delete_fences(projectKey, epoch, operationId, blocked) VALUES (?, ?, ?, ?)
    ON CONFLICT(projectKey) DO UPDATE SET epoch=excluded.epoch, operationId=excluded.operationId, blocked=excluded.blocked`),
  operation: db.prepare('SELECT * FROM project_delete_operations WHERE operationId = ?'),
  insert: !readonly && db.prepare(`INSERT INTO project_delete_operations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  progress: !readonly && db.prepare(`UPDATE project_delete_operations SET state=?, phase=?, lastRevision=?, nextUnit=?, sealed=?, errorJson=?, finishedAt=? WHERE operationId=?`),
  active: db.prepare('SELECT * FROM project_delete_operations WHERE sealed = 0 ORDER BY createdAt, operationId'),
  terminal: db.prepare('SELECT operationId, finishedAt, phase FROM project_delete_operations WHERE sealed = 1 ORDER BY finishedAt DESC, operationId DESC'),
  units: db.prepare('SELECT * FROM project_delete_units WHERE operationId = ? ORDER BY ordinal'),
  addUnit: !readonly && db.prepare('INSERT INTO project_delete_units VALUES (?, ?, ?, ?, ?, ?)'),
  unitResult: !readonly && db.prepare('UPDATE project_delete_units SET status=?, resultJson=? WHERE operationId=? AND ordinal=?'),
  purgeUnits: !readonly && db.prepare('DELETE FROM project_delete_units WHERE operationId=? AND ordinal IN (SELECT ordinal FROM project_delete_units WHERE operationId=? LIMIT 16)'),
  purgeOperation: !readonly && db.prepare('DELETE FROM project_delete_operations WHERE operationId=?'),
};
}
const projectDeletion = {
  eraseMetadata: id => {
    const before = getMeta(id)?.starred ? 1 : 0;
    db.prepare('DELETE FROM session_meta WHERE sessionId=?').run(id);
    db.prepare('DELETE FROM session_meta_fields WHERE sessionId=?').run(id);
    recordPinChange([id], before, 0, 'delete');
  },
  clearSearchStaging: id => db.prepare("DELETE FROM search_staging WHERE id=? AND type='session'").run(id),
  deleteFolderMeta: folder => stmts.metaDelete.run(folder),
  hasFences: () => !!deletionStatements().hasFences.get(),
  hasHistory: () => {
    const history = !!deletionStatements().hasHistory.get();
    if (!history) producerHistorySeen = false;
    return history;
  },
  prepareProducerOwners,
  ownerRows: id => (deletionStatements().ownerRows ??= db.prepare('SELECT s.* FROM session_owner_links l JOIN session_cache s ON s.sessionId=l.sourceId WHERE l.targetId=?')).all(id),
  sessionHistory: id => deletionStatements().sessionHistory.all(id),
  folderHistory: folder => deletionStatements().folderHistory.all(folder),
  projectHistory: key => !!deletionStatements().projectHistory.get(key),
  historySealedThrough: (key, epoch) => !deletionStatements().historySealedThrough.get(key, epoch),
  sealedPartial: (key, epoch) => !!deletionStatements().partial.get(key, epoch - 1),
  fence: key => deletionStatements().fence.get(key) || null,
  setFence: (key, epoch, id, blocked) => deletionStatements().setFence.run(key, epoch, id, blocked),
  operation: id => deletionStatements().operation.get(id) || null,
  insert: row => deletionStatements().insert.run(...['operationId', 'projectKey', 'expectedEpoch', 'ownedEpoch', 'manifestHash',
    'membershipDigest', 'writerMembershipDigest', 'optionsJson', 'state', 'phase', 'startRevision', 'lastRevision',
    'nextUnit', 'totalUnits', 'sealed', 'errorJson', 'createdAt', 'finishedAt'].map(key => row[key] ?? null)),
  progress: row => deletionStatements().progress.run(row.state, row.phase, row.lastRevision, row.nextUnit, row.sealed, row.errorJson, row.finishedAt, row.operationId),
  active: () => deletionStatements().active.all(), terminal: () => deletionStatements().terminal.all(),
  units: id => deletionStatements().units.all(id),
  addUnit: (id, ordinal, unit) => deletionStatements().addUnit.run(id, ordinal, unit.category, JSON.stringify(unit.target), 'pending', null),
  unitResult: (id, ordinal, status, result) => deletionStatements().unitResult.run(status, JSON.stringify(result ?? null), id, ordinal),
  purgeUnits: id => deletionStatements().purgeUnits.run(id, id),
  purgeOperation: id => deletionStatements().purgeOperation.run(id),
  metadataFields: () => db.prepare('SELECT * FROM session_meta_fields ORDER BY sessionId, field').all(),
};

let preparedRequestStatements;
const requestSchemaAvailable = () => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('session_requests', 'session_request_commands')").get().n === 2;
function requestStatements() {
  if (!requestSchemaAvailable()) throw Object.assign(new Error('Request journal schema is unavailable'), { code: 'SESSION_REQUEST_SCHEMA' });
  return preparedRequestStatements ??= {
    get: db.prepare('SELECT * FROM session_requests WHERE stemKey=?'),
    receipt: db.prepare('SELECT * FROM session_request_commands WHERE domainId=? AND actionToken=?'),
    conflict: db.prepare("SELECT outcomeJson FROM session_request_commands WHERE domainId=? AND command='recordSessionRequestConflict' AND rawHash=? ORDER BY revision LIMIT 1"),
    insert: !readonly && db.prepare('INSERT INTO session_requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    publish: !readonly && db.prepare('UPDATE session_requests SET resultBytes=?, completedAt=?, revision=? WHERE stemKey=? AND resultBytes IS NULL'),
    addReceipt: !readonly && db.prepare('INSERT INTO session_request_commands VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
  };
}
const sessionRequests = {
  available: requestSchemaAvailable,
  get: key => requestStatements().get.get(key) || null,
  receipt: (key, token) => requestStatements().receipt.get(key, token) || null,
  conflict: (key, hash) => requestStatements().conflict.get(key, hash)?.outcomeJson || null,
  insert: row => requestStatements().insert.run(row.stemKey, row.suppliedHash, row.rawHash, row.family,
    row.actualStem, row.resultBytes, row.createdAt, row.completedAt, row.revision),
  publish: row => requestStatements().publish.run(row.resultBytes, row.completedAt, row.revision, row.stemKey),
  addReceipt: row => requestStatements().addReceipt.run(row.domainId, row.actionToken, row.command, row.argsHash,
    row.rawHash, row.outcomeJson, row.revision, row.createdAt),
};

const deletionReadSections = {
  sessions: ['session_cache', 'sessionId', ['sessionId', 'folder', 'projectPath', 'runtime', 'sessionFile', 'parentSessionId', 'agentId', 'workflowRunId', 'mergedIntoSessionId', 'bridgeSessionId', 'continuationIndex']],
  folders: ['cache_meta', 'folder', ['folder', 'projectPath']],
  metadata: ['session_meta', 'sessionId', ['sessionId', 'name', 'starred', 'archived']],
  fields: ['session_meta_fields', 'rowid', ['sessionId', 'field', 'revision', 'source', 'transcriptTitle']],
  settings: ['settings', 'key', ['key', 'value']],
  fences: ['project_delete_fences', 'projectKey', ['projectKey', 'epoch', 'operationId', 'blocked']],
  operations: ['project_delete_operations', 'operationId', ['operationId', 'projectKey', 'expectedEpoch', 'ownedEpoch', 'state', 'phase', 'sealed', 'createdAt', 'finishedAt', 'optionsJson', 'lastRevision']],
};
function readProjectDeletionPage(section, cursor, limit, maxBytes) {
  const [table, key, columns] = deletionReadSections[section];
  const payload = `json_object(${columns.map(column => `'${column}', ${column}`).join(', ')})`;
  const overhead = 2 + columns.reduce((sum, column) => sum + Buffer.byteLength(JSON.stringify(column)) + 4, 0);
  const byteBound = `${overhead} + 6 * (${columns.map(column => `COALESCE(length(CAST(${column} AS BLOB)), 4)`).join(' + ')})`;
  const sizes = db.prepare(`SELECT CASE WHEN length(CAST(${key} AS BLOB)) <= ${maxBytes} THEN CAST(${key} AS TEXT) ELSE NULL END AS cursor, ${byteBound} AS bytes FROM ${table}
    WHERE ${cursor === null ? '1' : `${key} > ?`} ORDER BY ${key} LIMIT ?`).all(...(cursor === null ? [] : [cursor]), limit + 1);
  let bound = 0, count = 0;
  for (const row of sizes.slice(0, limit)) {
    if (bound + row.bytes > maxBytes) {
      if (!count) throw Object.assign(new Error('Snapshot row exceeds byte budget.'), { code: 'DISCOVERY_LIMIT' });
      break;
    }
    bound += row.bytes;
    count++;
  }
  const get = db.prepare(`SELECT ${payload} AS payload FROM ${table} WHERE ${key} = ?`);
  let bytes = 0;
  const rows = sizes.slice(0, count).map(row => {
    const value = get.get(row.cursor).payload;
    bytes += Buffer.byteLength(value);
    return JSON.parse(value);
  });
  return { rows, bytes, nextCursor: sizes.length > count ? sizes[count - 1].cursor : null };
}

return {
  sessionRequests,
  projectDeletionSnapshot: require('./src/main/projects/project-delete-snapshot').createProjectDeleteSnapshot(readProjectDeletionPage, () => getSetting('_writer_revision') || 0),
  projectDeletion,
  beginSearchEntry, appendSearchBody, publishSearchEntry,
  connection: db, transact, chunkUnit, changeCount: totalChanges, measurements: () => measured.slice(), nextChunkSize: () => chunkSize,
  rekeySessionMeta, copySessionMeta,
  getMeta, getAllMeta, setName, toggleStar, setStarred, setArchived,
  isCachePopulated, getAllCached, getCachedByFolder, getCachedMissingEntrypoint, setCachedEntrypoints, getCachedByParent, getCachedFolder, getCachedSession, upsertCachedSessions,
  touchCachedModified: (sessionId, modified, fileMtime = modified) => stmts.cacheTouchModified.run(modified, fileMtime, sessionId),
  setCachedContinuationIndex: (sessionId, index) => stmts.cacheSetContinuationIndex.run(index, sessionId),
  setCachedFileSize: (sessionId, fileSize) => stmts.cacheSetFileSize.run(fileSize, sessionId),
  setCachedCustomTitles, getCachedMissingCustomTitle,
  deleteCachedSession, deleteCachedFolder,
  replaceSessionMetrics,
  getFolderMeta, getAllFolderMeta, setFolderMeta,
  beginFullIndex, invalidateFullIndex, sealFullIndex, certifyFullRead, getNameDerivation, deriveCachedName, certifyNameDerivation,
  invalidateFullRead: sessionId => stmts.fullReadInvalidate.run(sessionId),
  upsertSearchEntries, updateSearchTitle, deleteSearchSession, deleteSearchFolder, deleteSearchType,
  getSearchFileIds, applySearchFileBatch,
  searchByType, isSearchIndexPopulated, searchFtsRecreated,
  getSetting, setSetting, deleteSetting, listSettingKeys,
  isInitialScanComplete, setInitialScanComplete,
  getDailyMetrics, getDailyModelTokens, getModelUsage, getTotalCounts,
  closeDb,

  DB_PATH,
  getProjectsRevision,
};

}

module.exports = { openSessionIndexStore };
