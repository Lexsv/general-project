// One conservative schema contract for normal initialization and read-only startup.
// Equivalent formatting is accepted; unknown SQL definitions require review.
const definitions = [
  [
    "kb_lexical_rows",
    "table",
    `CREATE TABLE kb_lexical_rows(
    id INTEGER PRIMARY KEY,chunk_id TEXT NOT NULL REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE)`,
  ],
  [
    "kb_lexical_chunk",
    "index",
    "CREATE UNIQUE INDEX kb_lexical_chunk ON kb_lexical_rows(chunk_id)",
  ],
  [
    "kb_lexical_content",
    "view",
    `CREATE VIEW kb_lexical_content AS SELECT r.id,json_extract(c.payload,'$.text') text
    FROM kb_lexical_rows r JOIN knowledge_chunks c USING(chunk_id)`,
  ],
  [
    "kb_chunk_fts",
    "table",
    `CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='kb_lexical_content',content_rowid='id',tokenize='unicode61')`,
  ],
  [
    "kb_chunk_fts_insert",
    "trigger",
    `CREATE TRIGGER kb_chunk_fts_insert AFTER INSERT ON knowledge_chunks BEGIN
    INSERT INTO kb_lexical_rows(chunk_id) VALUES(NEW.chunk_id);
    INSERT INTO kb_chunk_fts(rowid,text) SELECT id,json_extract(NEW.payload,'$.text') FROM kb_lexical_rows WHERE chunk_id=NEW.chunk_id;
  END`,
  ],
  [
    "kb_chunk_fts_delete",
    "trigger",
    `CREATE TRIGGER kb_chunk_fts_delete BEFORE DELETE ON knowledge_chunks BEGIN
    INSERT INTO kb_chunk_fts(kb_chunk_fts,rowid,text) SELECT 'delete',id,json_extract(OLD.payload,'$.text') FROM kb_lexical_rows WHERE chunk_id=OLD.chunk_id;
    DELETE FROM kb_lexical_rows WHERE chunk_id=OLD.chunk_id;
  END`,
  ],
  [
    "kb_chunk_fts_before_update",
    "trigger",
    `CREATE TRIGGER kb_chunk_fts_before_update BEFORE UPDATE OF chunk_id,payload ON knowledge_chunks BEGIN
    INSERT INTO kb_chunk_fts(kb_chunk_fts,rowid,text) SELECT 'delete',id,json_extract(OLD.payload,'$.text') FROM kb_lexical_rows WHERE chunk_id=OLD.chunk_id;
  END`,
  ],
  [
    "kb_chunk_fts_update",
    "trigger",
    `CREATE TRIGGER kb_chunk_fts_update AFTER UPDATE OF chunk_id,payload ON knowledge_chunks BEGIN
    UPDATE kb_lexical_rows SET chunk_id=NEW.chunk_id WHERE chunk_id=OLD.chunk_id AND OLD.chunk_id IS NOT NEW.chunk_id;
    INSERT INTO kb_chunk_fts(rowid,text) SELECT id,json_extract(NEW.payload,'$.text') FROM kb_lexical_rows WHERE chunk_id=NEW.chunk_id;
  END`,
  ],
];
const legacyUpdates = {
  kb_chunk_fts_before_update: `CREATE TRIGGER kb_chunk_fts_before_update BEFORE UPDATE OF chunk_id,payload ON knowledge_chunks BEGIN
    INSERT INTO kb_chunk_fts(kb_chunk_fts,rowid,text) SELECT 'delete',id,json_extract(OLD.payload,'$.text') FROM kb_lexical_rows WHERE chunk_id=OLD.chunk_id;
    DELETE FROM kb_lexical_rows WHERE chunk_id=OLD.chunk_id;
  END`,
  kb_chunk_fts_update: `CREATE TRIGGER kb_chunk_fts_update AFTER UPDATE OF chunk_id,payload ON knowledge_chunks BEGIN
    INSERT INTO kb_lexical_rows(chunk_id) VALUES(NEW.chunk_id);
    INSERT INTO kb_chunk_fts(rowid,text) SELECT id,json_extract(NEW.payload,'$.text') FROM kb_lexical_rows WHERE chunk_id=NEW.chunk_id;
  END`,
};
function normalized(sql) {
  return (
    sql?.match(
      /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|[a-zA-Z_][a-zA-Z_0-9]*|[^\s]/g,
    ) ?? []
  )
    .filter((t) => !t.startsWith("--") && !t.startsWith("/*"))
    .map((t) => (/^['"`\[]/.test(t) ? t : t.toLowerCase()))
    .join(" ")
    .replace(/\bif not exists\b/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*;\s*$/, "")
    .trim();
}
function incompatible(detail) {
  const error = new Error(
    "Existing lexical schema is incompatible (" +
      detail +
      "). Initialization or migration requires separate authorization.",
  );
  error.code = "D21_SCHEMA_INCOMPATIBLE";
  throw error;
}

export function validateLexicalSchema(
  db,
  { allowMissing = false, allowLegacy = false } = {},
) {
  const objects = new Map(
    db
      .prepare("SELECT name,type,sql FROM sqlite_schema")
      .all()
      .map((row) => [row.name, row]),
  );
  const missing = [],
    legacy = [];
  for (const [name, type, sql] of definitions) {
    const actual = objects.get(name);
    if (!actual) {
      if (!allowMissing) incompatible("missing " + name);
      missing.push(name);
      continue;
    }
    if (actual.type !== type) incompatible("object type " + name);
    if (normalized(actual.sql) !== normalized(sql)) {
      if (
        allowLegacy &&
        legacyUpdates[name] &&
        normalized(actual.sql) === normalized(legacyUpdates[name])
      )
        legacy.push(name);
      else incompatible("definition " + name);
    }
  }
  if (objects.has("kb_lexical_rows")) {
    const columns = db.prepare("PRAGMA table_xinfo(kb_lexical_rows)").all();
    if (
      columns.length !== 2 ||
      columns[0].name !== "id" ||
      columns[0].type.toUpperCase() !== "INTEGER" ||
      columns[0].pk !== 1 ||
      columns[0].hidden !== 0 ||
      columns[1].name !== "chunk_id" ||
      columns[1].type.toUpperCase() !== "TEXT" ||
      columns[1].notnull !== 1 ||
      columns[1].pk !== 0 ||
      columns[1].hidden !== 0
    )
      incompatible("mapping primary key or columns");
    const keys = db.prepare("PRAGMA foreign_key_list(kb_lexical_rows)").all();
    if (
      keys.length !== 1 ||
      keys[0].table !== "knowledge_chunks" ||
      keys[0].from !== "chunk_id" ||
      keys[0].to !== "chunk_id" ||
      keys[0].on_delete !== "CASCADE" ||
      keys[0].on_update !== "NO ACTION"
    )
      incompatible("mapping foreign key");
    if (objects.has("kb_lexical_chunk")) {
      const index = db
        .prepare("PRAGMA index_list(kb_lexical_rows)")
        .all()
        .find((r) => r.name === "kb_lexical_chunk");
      const columns = db
        .prepare("PRAGMA index_xinfo(kb_lexical_chunk)")
        .all()
        .filter((r) => r.key === 1);
      if (
        !index ||
        index.unique !== 1 ||
        index.partial !== 0 ||
        columns.length !== 1 ||
        columns[0].name !== "chunk_id" ||
        columns[0].desc !== 0 ||
        columns[0].coll !== "BINARY"
      )
        incompatible("mapping uniqueness");
    }
  }
  if (!missing.length) {
    try {
      db.prepare(
        "SELECT rowid FROM kb_chunk_fts WHERE kb_chunk_fts MATCH ? LIMIT 0",
      ).all('"schema-probe"');
    } catch {
      incompatible("FTS5 index is unavailable");
    }
  }
  return { missing, legacy };
}

export function installLexicalIndex(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    // Inspect before creating anything. Never retain an unknown trigger/view.
    const state = validateLexicalSchema(db, {
      allowMissing: true,
      allowLegacy: true,
    });
    for (const name of state.legacy) db.exec("DROP TRIGGER " + name);
    for (const [name, , sql] of definitions)
      if (state.missing.includes(name) || state.legacy.includes(name))
        db.exec(sql);
    if (state.missing.length || state.legacy.length) {
      db.exec(
        "INSERT OR IGNORE INTO kb_lexical_rows(chunk_id) SELECT chunk_id FROM knowledge_chunks;INSERT INTO kb_chunk_fts(kb_chunk_fts) VALUES('rebuild')",
      );
    }
    validateLexicalSchema(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
