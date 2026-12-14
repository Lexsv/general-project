import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import {
  characterCount,
  documentFormat,
  ingestionConfig,
  uploadIssue,
} from "../shared/knowledge-ingestion.ts";
import {
  DocumentProblem,
  extractDocument,
  normalizeDocument,
  preflight,
} from "./knowledge-extraction.mjs";
import { localUiRequest } from "./mcp-routes.mjs";

const columns =
  "document_id,source,title,file_name,file_type,mime_type,file_size,content_hash,created_at,processed_at,page_count,extracted_character_count,normalized_character_count,processing_status,validation,warnings,error,encoding";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const now = () => new Date().toISOString();
function present(row) {
  if (!row) return null;
  const value = { ...row, warnings: JSON.parse(row.warnings) };
  if (row.structure) value.structure = JSON.parse(row.structure);
  return value;
}
function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
export function createKnowledgeDocuments(
  db,
  directory,
  extract = extractDocument,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_documents (
    document_id TEXT PRIMARY KEY, original_name TEXT NOT NULL UNIQUE, content_hash TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL DEFAULT 'Local upload', title TEXT NOT NULL,file_name TEXT NOT NULL,file_type TEXT NOT NULL,
    mime_type TEXT NOT NULL,file_size INTEGER NOT NULL,created_at TEXT NOT NULL,processed_at TEXT,page_count INTEGER,
    extracted_character_count INTEGER NOT NULL DEFAULT 0,normalized_character_count INTEGER NOT NULL DEFAULT 0,
    processing_status TEXT NOT NULL,owner_pid INTEGER,validation TEXT NOT NULL DEFAULT 'Pending',
    warnings TEXT NOT NULL DEFAULT '[]',error TEXT,encoding TEXT,extracted_text TEXT,normalized_text TEXT,
    structure TEXT NOT NULL DEFAULT '{"pages":[],"sections":[]}'
  )`);
  const metadata = (id) =>
    present(
      db
        .prepare(
          "SELECT " + columns + " FROM knowledge_documents WHERE document_id=?",
        )
        .get(id),
    );
  const details = (id) =>
    present(
      db
        .prepare(
          "SELECT " +
            columns +
            ",extracted_text,normalized_text,structure FROM knowledge_documents WHERE document_id=?",
        )
        .get(id),
    );
  const list = () =>
    db
      .prepare(
        "SELECT " +
          columns +
          " FROM knowledge_documents ORDER BY created_at DESC,document_id",
      )
      .all()
      .map(present);
  const fail = (id, message) =>
    db
      .prepare(
        "UPDATE knowledge_documents SET processing_status='Failed',validation='Failed',error=?,processed_at=?,owner_pid=NULL WHERE document_id=?",
      )
      .run(message, now(), id);
  const original = (id) => join(directory, id + ".original");
  const removalTransaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(error){db.exec('ROLLBACK');throw error;}};
  function remove(id) {
    removalTransaction(()=>{
      const row = metadata(id);
      if (!row) throw new DocumentProblem("Document not found.", 404);
      if (!["Ready", "Failed", "Deleting"].includes(row.processing_status))throw new DocumentProblem("Wait for processing to finish before removing this document.",409);
      // Retirement triggers invalidate receipts and journal identifiers in this
      // same transaction, before filesystem removal or any Qdrant deletion.
      db.prepare("UPDATE knowledge_documents SET processing_status='Deleting',owner_pid=?,error=NULL WHERE document_id=?").run(process.pid,id);
    });
    try {
      try {
        unlinkSync(original(id));
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      removalTransaction(()=>db.prepare("DELETE FROM knowledge_documents WHERE document_id=?").run(id));
    } catch {
      const message =
        "Removal is incomplete. Check local storage permissions and retry removal.";
      db.prepare(
        "UPDATE knowledge_documents SET owner_pid=NULL,error=? WHERE document_id=?",
      ).run(message, id);
      throw new DocumentProblem(message, 503);
    }
  }
  async function processOne(id) {
    if (
      !db
        .prepare(
          "UPDATE knowledge_documents SET processing_status='Extracting',owner_pid=? WHERE document_id=? AND processing_status='Uploaded'",
        )
        .run(process.pid, id).changes
    )
      return;
    try {
      const row = metadata(id),
        bytes = readFileSync(original(id));
      if (bytes.length !== row.file_size || digest(bytes) !== row.content_hash)
        throw new DocumentProblem(
          "Stored original failed its integrity check. Remove the document and upload a new copy.",
        );
      const extracted = await extract(bytes, row.file_type, original(id));
      db.prepare(
        "UPDATE knowledge_documents SET processing_status='Normalizing',extracted_text=?,encoding=?,mime_type=?,page_count=?,warnings=?,extracted_character_count=? WHERE document_id=?",
      ).run(
        extracted.text,
        extracted.encoding,
        documentFormat(row.file_name).mime,
        extracted.pageCount,
        JSON.stringify(extracted.warnings),
        characterCount(extracted.text),
        id,
      );
      await yieldTurn();
      const normalized = normalizeDocument(extracted.text, row.file_type),
        warnings = [...extracted.warnings, ...normalized.warnings];
      db.prepare(
        "UPDATE knowledge_documents SET processing_status='Validating',normalized_text=?,structure=?,warnings=?,normalized_character_count=? WHERE document_id=?",
      ).run(
        normalized.text,
        JSON.stringify(normalized.structure),
        JSON.stringify(warnings),
        characterCount(normalized.text),
        id,
      );
      await yieldTurn();
      const validation = preflight(
        row.file_type,
        extracted.text,
        normalized.text,
        warnings,
      );
      db.prepare(
        "UPDATE knowledge_documents SET processing_status='Ready',validation=?,processed_at=?,owner_pid=NULL WHERE document_id=?",
      ).run(validation, now(), id);
    } catch (e) {
      fail(
        id,
        e instanceof DocumentProblem
          ? e.message
          : "Processing failed. Check that the original file is available and retry.",
      );
    }
  }
  let running,
    closing = false;
  function schedule() {
    if (running || closing) return;
    running = (async () => {
      await yieldTurn();
      while (!closing) {
        const row = db
          .prepare(
            "SELECT document_id FROM knowledge_documents WHERE processing_status='Uploaded' ORDER BY created_at LIMIT 1",
          )
          .get();
        if (!row) break;
        await processOne(row.document_id);
      }
    })().finally(() => {
      running = undefined;
    });
  }
  for (const row of db
    .prepare(
      "SELECT document_id,processing_status,owner_pid FROM knowledge_documents WHERE processing_status NOT IN ('Failed','Ready','Uploaded')",
    )
    .all()) {
    if (alive(row.owner_pid)) continue;
    if (row.processing_status === "Deleting") {
      try {
        remove(row.document_id);
      } catch {
        /* The saved error enables retry. */
      }
    } else
      fail(
        row.document_id,
        "Processing was interrupted. Retry from the stored original.",
      );
  }
  if (
    db
      .prepare(
        "SELECT 1 FROM knowledge_documents WHERE processing_status='Uploaded' LIMIT 1",
      )
      .get()
  )
    schedule();

  function add(name, bytes) {
    const issue = uploadIssue(name, bytes.length);
    if (issue)
      throw new DocumentProblem(
        issue,
        bytes.length > ingestionConfig.maxBytes ? 413 : 400,
      );
    const hash = digest(bytes),
      id = randomUUID(),
      kind = documentFormat(name).kind;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // Reserve the hash and file reference before writing. A crash always leaves a recoverable record.
    const saved = db
      .prepare(
        `INSERT INTO knowledge_documents(document_id,original_name,content_hash,title,file_name,file_type,mime_type,file_size,created_at,processing_status,owner_pid)
      VALUES(?,?,?,?,?,?,?,?,?,'Storing',?) ON CONFLICT(content_hash) DO NOTHING`,
      )
      .run(
        id,
        id + ".original",
        hash,
        name,
        name,
        kind,
        bytes.subarray(0, 5).toString() === "%PDF-"
          ? "application/pdf"
          : "application/octet-stream",
        bytes.length,
        now(),
        process.pid,
      );
    if (!saved.changes)
      throw new DocumentProblem(
        "Identical file contents already exist in Documents.",
        409,
      );
    try {
      writeFileSync(original(id), bytes, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      db.prepare(
        "UPDATE knowledge_documents SET processing_status='Uploaded',owner_pid=NULL WHERE document_id=?",
      ).run(id);
    } catch {
      fail(
        id,
        "Original file could not be saved completely. Check local storage and remove this record before uploading again.",
      );
      throw new DocumentProblem(
        "Original storage failed. See the failed document in Documents.",
        507,
      );
    }
    schedule();
    return metadata(id);
  }
  function retry(id) {
    if (!metadata(id)) throw new DocumentProblem("Document not found.", 404);
    const changed = db
      .prepare(
        `UPDATE knowledge_documents SET processing_status='Uploaded',validation='Pending',processed_at=NULL,error=NULL,
      extracted_text=NULL,normalized_text=NULL,warnings='[]',structure='{"pages":[],"sections":[]}',extracted_character_count=0,normalized_character_count=0,page_count=NULL,encoding=NULL
      WHERE document_id=? AND processing_status='Failed'`,
      )
      .run(id);
    if (!changed.changes)
      throw new DocumentProblem("Only failed documents can be retried.", 409);
    schedule();
    return metadata(id);
  }
  return {
    list,
    details,
    metadata,
    add,
    retry,
    remove,
    readyForChunking(id) {
      const doc = details(id);
      if (doc?.processing_status !== "Ready")
        throw new DocumentProblem("Document is not ready for chunking.", 409);
      return doc;
    },
    async close() {
      closing = true;
      await running;
    },
  };
}

export function knowledgeRoutes(store,indexService) {
  const base = ingestionConfig.route;
  return async function (req, path, reply) {
    if (path !== base && !path.startsWith(base + "/")) return false;
    try {
      if (!localUiRequest(req, "knowledge"))
        throw new DocumentProblem(
          "Use the local Knowledge Base interface.",
          403,
        );
      const [, id, action] = path.slice(base.length).split("/");
      if (!id && path === base && req.method === "GET")
        reply(200, store.list());
      else if (!id && path === base && req.method === "POST") {
        if (req.headers["content-type"] !== "application/octet-stream")
          throw new DocumentProblem("Send the original file bytes.", 415);
        let name;
        try {
          name = decodeURIComponent(req.headers["x-document-name"] ?? "");
        } catch {
          throw new DocumentProblem("Invalid encoded file name.", 400);
        }
        const declared = Number(req.headers["content-length"] ?? 1);
        const issue = uploadIssue(name, declared);
        if (issue)
          throw new DocumentProblem(
            issue,
            declared > ingestionConfig.maxBytes ? 413 : 400,
          );
        let size = 0;
        const parts = [];
        for await (const part of req.iterator({ destroyOnReturn: false })) {
          size += part.length;
          if (size > ingestionConfig.maxBytes) {
            req.resume();
            throw new DocumentProblem("File exceeds the upload limit.", 413);
          }
          parts.push(part);
        }
        reply(202, store.add(name, Buffer.concat(parts, size)));
      } else if (
        id &&
        /^[\da-f-]{36}$/.test(id) &&
        path === base + "/" + id &&
        req.method === "GET"
      ) {
        const doc = store.details(id);
        if (!doc) throw new DocumentProblem("Document not found.", 404);
        reply(200, doc);
      } else if (
        id &&
        path === base + "/" + id + "/retry" &&
        action === "retry" &&
        req.method === "POST"
      )
        reply(202, store.retry(id));
      else if (id && path === base + "/" + id && req.method === "DELETE") {
        indexService?.beforeRemove(id);
        store.remove(id);
        if(indexService){try{await indexService.cleanup(id);}catch{throw new DocumentProblem("Document removed locally. Recorded vector cleanup is pending. Use Retry confirmed cleanup in Chunks.",503);}}
        reply(200, { removed: true });
      } else throw new DocumentProblem("Document route not found.", 404);
    } catch (e) {
      if (!(e instanceof DocumentProblem)) throw e;
      reply(e.status, { error: e.message });
    }
    return true;
  };
}
