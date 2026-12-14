import { installLexicalIndex } from "./knowledge-lexical.mjs";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import {
  chunkPageSize,
  strategies,
  settingsIssue,
  chunkRoute,
} from "../shared/knowledge-chunk-config.ts";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { sha, ChunkIntegrityProblem } from "./knowledge-chunk-integrity.mjs";
import { localUiRequest, readConfig } from "./mcp-routes.mjs";

const working = "('Generating','Analyzing','Validating')";
const stamp = () => new Date().toISOString();
function workerJob(doc, batch, onStage) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./knowledge-chunk-worker.mjs", import.meta.url),
      {
        workerData: { kind: "knowledge-chunk-batch", doc, batch },
        execArgv: [],
      },
    );
    worker.on("message", (msg) => {
      if (msg.stage) {
        try {
          onStage(msg.stage);
        } catch (e) {
          reject(e);
          void worker.terminate();
        }
      } else if (msg.error)
        reject(
          msg.integrityFailed
            ? new ChunkIntegrityProblem(msg.error)
            : new DocumentProblem(msg.error),
        );
      else resolve(msg.result);
    });
    worker.once("error", reject);
    worker.once("exit", () =>
      reject(new Error("Worker exited before returning results")),
    );
  });
}
export function createChunkStore(db, documents, run = workerJob, options = {}) {
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_batches(batch_id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES knowledge_documents(document_id) ON DELETE CASCADE,strategy TEXT NOT NULL,settings TEXT NOT NULL,status TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,completed_at TEXT,approved_at TEXT,source_hash TEXT NOT NULL,integrity TEXT,error TEXT,summary TEXT,owner INTEGER);" +
      "CREATE UNIQUE INDEX IF NOT EXISTS kb_active_batch ON knowledge_batches(document_id,strategy) WHERE active=1;" +
      "CREATE UNIQUE INDEX IF NOT EXISTS kb_working_batch ON knowledge_batches(document_id,strategy) WHERE status IN " +
      working +
      ";" +
      "CREATE TABLE IF NOT EXISTS knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES knowledge_batches(batch_id) ON DELETE CASCADE,chunk_index INTEGER NOT NULL,content_hash TEXT NOT NULL,start_offset INTEGER NOT NULL,end_offset INTEGER NOT NULL,payload TEXT NOT NULL,UNIQUE(batch_id,chunk_index));" +
      "CREATE INDEX IF NOT EXISTS kb_chunk_hash ON knowledge_chunks(content_hash);" +
      "CREATE VIEW IF NOT EXISTS kb_occurrences AS SELECT c.chunk_id,c.batch_id,c.content_hash,c.start_offset,c.end_offset,b.strategy,b.document_id FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id) JOIN knowledge_documents d USING(document_id) WHERE b.active=1 AND d.processing_status='Ready';" +
      "CREATE VIEW IF NOT EXISTS kb_duplicates AS WITH groupset AS (SELECT strategy,content_hash,MIN(document_id) AS first_doc,MAX(document_id) AS last_doc,MIN(end_offset) AS first_end,MAX(start_offset) AS last_start FROM kb_occurrences GROUP BY strategy,content_hash HAVING count(*)>1) SELECT o.chunk_id,o.batch_id,o.strategy||':'||o.content_hash AS duplicate_group FROM kb_occurrences o JOIN groupset g USING(strategy,content_hash) WHERE first_doc<>last_doc OR first_end<=o.start_offset OR last_start>=o.end_offset;",
  );
  installLexicalIndex(db);
  const transaction = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const failed = db.prepare(
    "UPDATE knowledge_batches SET status='Failed',completed_at=?,error=?,integrity=?,owner=NULL WHERE batch_id=? AND status IN " +
      working,
  );
  for (const b of db
    .prepare(
      "SELECT batch_id,owner FROM knowledge_batches WHERE status IN " + working,
    )
    .all()) {
    try {
      process.kill(b.owner, 0);
    } catch (e) {
      if (e.code === "ESRCH")
        failed.run(
          stamp(),
          "Generation was interrupted. Generate again to retry.",
          null,
          b.batch_id,
        );
    }
  }
  const summaryRows = db.prepare(
    "SELECT b.*,d.file_name,COALESCE(x.n,0) AS duplicates FROM knowledge_batches b JOIN knowledge_documents d USING(document_id) LEFT JOIN (SELECT batch_id,count(*) AS n FROM kb_duplicates GROUP BY batch_id) x USING(batch_id) WHERE d.processing_status='Ready' ORDER BY b.created_at DESC,b.rowid DESC",
  );
  const list = () =>
    summaryRows.all().map(({ owner, ...r }) => ({
      ...r,
      settings: JSON.parse(r.settings),
      summary: JSON.parse(r.summary),
    }));
  const insert = db.prepare(
    "INSERT INTO knowledge_chunks VALUES(?,?,?,?,?,?,?)",
  );
  let pending = Promise.resolve(),
    closing = false,
    retire = async () => {};
  async function processBatch(docId, batch) {
    let verified = null;
    try {
      const doc = documents.readyForChunking(docId);
      const { chunks, summary, integrity } = await run(doc, batch, (stage) =>
        db
          .prepare("UPDATE knowledge_batches SET status=? WHERE batch_id=?")
          .run(stage, batch.batch_id),
      );
      if (integrity !== "Passed" || !chunks.length)
        throw new ChunkIntegrityProblem(
          "Chunk batch failed integrity validation.",
        );
      verified = integrity;
      let previous;
      transaction(() => {
        const current = documents.readyForChunking(docId);
        if (sha(current.normalized_text) !== batch.source_hash)
          throw new ChunkIntegrityProblem(
            "Normalized source changed during generation.",
          );
        if (
          !db
            .prepare(
              "SELECT 1 FROM knowledge_batches WHERE batch_id=? AND status='Validating'",
            )
            .get(batch.batch_id)
        )
          throw new DocumentProblem("Generation is no longer current.");
        previous = db.prepare("SELECT batch_id FROM knowledge_batches WHERE document_id=? AND strategy=? AND active=1").get(docId,batch.strategy)?.batch_id;
        db.prepare(
          "DELETE FROM knowledge_batches WHERE document_id=? AND strategy=? AND active=1",
        ).run(docId, batch.strategy);
        for (const c of chunks)
          insert.run(
            c.chunk_id,
            batch.batch_id,
            c.chunk_index,
            c.content_hash,
            c.start_offset,
            c.end_offset,
            JSON.stringify(c),
          );
        db.prepare(
          "UPDATE knowledge_batches SET active=1,status='Pending Approval',integrity=?,summary=?,completed_at=?,owner=NULL WHERE batch_id=?",
        ).run(integrity, JSON.stringify(summary), stamp(), batch.batch_id);
      });
      if (previous) { try { await retire(previous); } catch { /* Durable cleanup remains pending and is exposed on the batch. */ } }
    } catch (e) {
      failed.run(
        stamp(),
        e instanceof DocumentProblem
          ? e.message
          : "Could not finish or store the batch. Retry generation.",
        e instanceof ChunkIntegrityProblem ? "Failed" : verified,
        batch.batch_id,
      );
    }
  }
  function generate(docId, strategy, settings, onlyMissing=false) {
    if (closing) throw new DocumentProblem("Backend is shutting down.", 503);
    if (typeof docId !== "string" || !strategies.includes(strategy))
      throw new DocumentProblem("Select a valid document and strategy.", 400);
    const issue = settingsIssue(settings, strategy);
    if (issue) throw new DocumentProblem(issue, 400);
    const doc = documents.readyForChunking(docId);
    const { size, overlap, maxInput, separators } = settings;
    const batch = {
      batch_id: randomUUID(),
      strategy,
      settings: { size, overlap, maxInput, separators },
      created_at: stamp(),
      source_hash: sha(doc.normalized_text),
    };
    const existing = transaction(() => {
      if (db.prepare("SELECT 1 FROM knowledge_batches WHERE document_id=? AND strategy=? AND active=1 AND error='Vector cleanup pending. Retry cleanup if this persists.'").get(docId,strategy))
        throw new DocumentProblem('Vector cleanup is pending. Retry cleanup before regenerating.',409);
      if(onlyMissing){
        const found=db.prepare("SELECT batch_id,status FROM knowledge_batches WHERE document_id=? AND strategy=? AND ((active=1 AND integrity='Passed') OR status IN "+working+") LIMIT 1").get(docId,strategy);
        if(found) return found;
      }
      if (
        db
          .prepare(
            "SELECT 1 FROM knowledge_batches WHERE document_id=? AND strategy=? AND status IN " +
              working,
          )
          .get(docId, strategy)
      )
        throw new DocumentProblem(
          "Generation is already in progress for this document and strategy.",
          409,
        );
      db.prepare(
        "DELETE FROM knowledge_batches WHERE document_id=? AND strategy=? AND status='Failed'",
      ).run(docId, strategy);
      db.prepare(
        "INSERT INTO knowledge_batches(batch_id,document_id,strategy,settings,status,created_at,source_hash,owner) VALUES(?,?,?,?,'Generating',?,?,?)",
      ).run(
        batch.batch_id,
        docId,
        strategy,
        JSON.stringify(batch.settings),
        batch.created_at,
        batch.source_hash,
        process.pid,
      );
    });
    if(existing)return {...existing,skipped:true};
    pending = pending.then(() => processBatch(docId, batch));
    return { batch_id: batch.batch_id, status: "Generating" };
  }
  const activeBatch = (id) =>
    db
      .prepare(
        "SELECT b.* FROM knowledge_batches b JOIN knowledge_documents d USING(document_id) WHERE batch_id=? AND active=1 AND d.processing_status='Ready'",
      )
      .get(id);
  const content = db.prepare(
    "SELECT c.payload,g.duplicate_group FROM knowledge_chunks c LEFT JOIN kb_duplicates g USING(chunk_id) WHERE c.batch_id=? ORDER BY c.chunk_index LIMIT ? OFFSET ?",
  );
  function read(id, page = 1) {
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
      throw new DocumentProblem("Invalid page.", 400);
    const b = activeBatch(id);
    if (!b)
      throw new DocumentProblem(
        "Current batch unavailable. Refresh the list.",
        404,
      );
    return {
      chunks: content
        .all(id, chunkPageSize, (page - 1) * chunkPageSize)
        .map((r) => ({
          ...JSON.parse(r.payload),
          duplicate_group: r.duplicate_group,
        })),
      count: JSON.parse(b.summary).count,
    };
  }
  function approve(id) {
    return transaction(() => {
    const updated = db
      .prepare(
        "UPDATE knowledge_batches SET status='Approved',approved_at=? WHERE batch_id=? AND active=1 AND integrity='Passed' AND status='Pending Approval' AND error IS NULL AND document_id IN(SELECT document_id FROM knowledge_documents WHERE processing_status='Ready')",
      )
      .run(stamp(), id);
    if (!updated.changes)
      throw new DocumentProblem(
        "Only the current, integrity-valid pending batch can be approved.",
        409,
      );
    if (options.chunkApprovals) {
      const missing=db.prepare('SELECT 1 FROM knowledge_chunks c LEFT JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? AND a.chunk_id IS NULL LIMIT 1').get(id);
      if(missing) throw new DocumentProblem('Chunk approval state is unavailable.',409);
      db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE explicit=0 AND state='PENDING_APPROVAL' AND chunk_id IN (SELECT chunk_id FROM knowledge_chunks WHERE batch_id=?)").run(id);
    }
    return { approved: true };
    });
  }
  return {
    list,
    read,
    generate,
    approve,
    onRetire(callback) { retire = callback; },
    approvedBatch(id, {allowEmpty = false} = {}) {
      const b = activeBatch(id);
      if (b?.status !== "Approved" || b.integrity !== "Passed")
        throw new DocumentProblem(
          "An approved current batch is required.",
          409,
        );
      let rows=content.all(id,-1,0);
      if(options.chunkApprovals){
        if(db.prepare('SELECT 1 FROM knowledge_chunks c LEFT JOIN knowledge_chunk_approval a USING(chunk_id) WHERE c.batch_id=? AND a.chunk_id IS NULL LIMIT 1').get(id)) throw new DocumentProblem('Chunk approval state is unavailable.',409);
        rows=db.prepare("SELECT c.payload,g.duplicate_group FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id) LEFT JOIN kb_duplicates g USING(chunk_id) WHERE c.batch_id=? AND a.state='APPROVED' ORDER BY c.chunk_index").all(id);
        if(!rows.length && !allowEmpty) throw new DocumentProblem('No approved chunks are available for indexing.',409);
      }
      return {
        batch_id: id,
        document_id: b.document_id,
        strategy: b.strategy,
        settings: JSON.parse(b.settings),
        source_hash: b.source_hash,
        approved_at: b.approved_at,
        chunks: rows.map((c) => ({
          ...JSON.parse(c.payload),
          duplicate_group: c.duplicate_group,
        })),
      };
    },
    idle: () => pending,
    async close() {
      closing = true;
      await pending;
    },
  };
}
export function chunkRoutes(store) {
  return async (req, path, reply) => {
    if (path !== chunkRoute && !path.startsWith(chunkRoute + "/")) return false;
    try {
      if (!localUiRequest(req, "knowledge"))
        throw new DocumentProblem(
          "Use the local Knowledge Base interface.",
          403,
        );
      const rest = path.slice(chunkRoute.length);
      if (!rest && req.method === "GET") reply(200, store.list());
      else if (!rest && req.method === "POST") {
        const data = await readConfig(req);
        if (!data || typeof data !== "object")
          throw new DocumentProblem("Expected chunk settings.", 400);
        reply(
          202,
          store.generate(data.document_id, data.strategy, data.settings, data.onlyMissing===true),
        );
      } else if (/^\/[\da-f-]{36}$/.test(rest) && req.method === "GET")
        reply(
          200,
          store.read(
            rest.slice(1),
            Number(
              new URL(req.url, "http://localhost").searchParams.get("page") ??
                1,
            ),
          ),
        );
      else if (/^\/[\da-f-]{36}\/approve$/.test(rest) && req.method === "POST")
        reply(200, store.approve(rest.split("/")[1]));
      else throw new DocumentProblem("Chunk route unavailable.", 404);
    } catch (e) {
      if (e instanceof DocumentProblem) reply(e.status, { error: e.message });
      else if (e.name === "McpProblem" || Number.isInteger(e.status))
        reply(e.status ?? 400, { error: "Invalid chunk request." });
      else throw e;
    }
    return true;
  };
}
