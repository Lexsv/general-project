import { DocumentProblem } from "./knowledge-extraction.mjs";

const approvedCount = `(SELECT count(*) FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id)
  WHERE c.batch_id=kb_index_jobs.batch_id AND a.state='APPROVED')`;
const verifiedCount = `(SELECT count(*) FROM kb_index_manifest m JOIN knowledge_chunks c ON c.chunk_id=m.point AND c.batch_id=kb_index_jobs.batch_id
  JOIN knowledge_chunk_approval a USING(chunk_id) WHERE m.job=kb_index_jobs.id AND m.verified=1 AND a.state='APPROVED')`;
const accounting = `expected=${approvedCount},verified=${verifiedCount},uploaded=${verifiedCount}`;

// Caller owns a SQLite write transaction. Never infer eligibility from Qdrant.
export function refreshIndexAccounting(db, jobId, error = null) {
  db.prepare(
    `UPDATE kb_index_jobs SET ${accounting},error=?,
    status=CASE WHEN status IN ('Indexed','Partially Indexed') THEN
      CASE WHEN ? IS NULL AND ${approvedCount}=${verifiedCount} THEN 'Indexed' ELSE 'Partially Indexed' END ELSE status END
    WHERE id=?`,
  ).run(error, error, jobId);
}
export function invalidateVectorReceipts(db, jobId, ids) {
  const demote = db.prepare(
    "UPDATE kb_index_manifest SET verified=0 WHERE job=? AND point=?",
  );
  for (const id of ids) demote.run(jobId, id);
}

// Receipts have no foreign keys to active data. A timeout gives no upper bound
// on remote completion, so successful cleanup never deletes these identifiers.
export function installVectorCleanup(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS kb_vector_cleanup(
    collection TEXT NOT NULL,point TEXT NOT NULL,document_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,strategy TEXT NOT NULL,source_hash TEXT NOT NULL,
    model TEXT NOT NULL,dimensions INTEGER NOT NULL,checked_at TEXT,error TEXT,
    PRIMARY KEY(collection,point));
    CREATE INDEX IF NOT EXISTS kb_vector_cleanup_scope ON kb_vector_cleanup(document_id,strategy,batch_id);
    DROP TRIGGER IF EXISTS kb_vector_retire_batch;
    CREATE TRIGGER kb_vector_retire_batch BEFORE DELETE ON knowledge_batches BEGIN
      INSERT OR IGNORE INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions)
      SELECT j.collection,c.chunk_id,j.document_id,j.batch_id,j.strategy,j.source_hash,j.model,j.dimensions
        FROM kb_index_jobs j JOIN knowledge_chunks c ON c.batch_id=j.batch_id WHERE j.batch_id=OLD.batch_id;
      UPDATE kb_index_manifest SET verified=0 WHERE job IN(SELECT id FROM kb_index_jobs WHERE batch_id=OLD.batch_id);
      UPDATE kb_index_jobs SET status='Outdated',expected=0,verified=0,uploaded=0,cleanup=1 WHERE batch_id=OLD.batch_id;
    END;
    CREATE TRIGGER IF NOT EXISTS kb_vector_retire_job BEFORE DELETE ON kb_index_jobs BEGIN
      INSERT OR IGNORE INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions)
      SELECT OLD.collection,m.point,OLD.document_id,OLD.batch_id,OLD.strategy,OLD.source_hash,OLD.model,OLD.dimensions
        FROM kb_index_manifest m WHERE m.job=OLD.id;
    END;
    INSERT OR IGNORE INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions)
      SELECT j.collection,m.point,j.document_id,j.batch_id,j.strategy,j.source_hash,j.model,j.dimensions
      FROM kb_index_jobs j JOIN kb_index_manifest m ON m.job=j.id;`);
  // These are metadata-only transitions. Physical deletion remains explicit or
  // part of the already established retirement callback, after commit.
  db.exec(`CREATE TRIGGER IF NOT EXISTS kb_vector_retire_document AFTER UPDATE OF processing_status ON knowledge_documents
    WHEN NEW.processing_status='Deleting' AND OLD.processing_status IS NOT 'Deleting' BEGIN
      SELECT CASE WHEN EXISTS(SELECT 1 FROM kb_index_jobs WHERE document_id=NEW.document_id AND owner IS NOT NULL)
        THEN RAISE(ABORT,'Wait for indexing before document deletion') END;
      INSERT OR IGNORE INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions)
        SELECT j.collection,m.point,j.document_id,j.batch_id,j.strategy,j.source_hash,j.model,j.dimensions
        FROM kb_index_jobs j JOIN kb_index_manifest m ON m.job=j.id WHERE j.document_id=NEW.document_id;
      UPDATE kb_index_manifest SET verified=0 WHERE job IN(SELECT id FROM kb_index_jobs WHERE document_id=NEW.document_id);
      UPDATE kb_index_jobs SET status='Outdated',expected=0,verified=0,uploaded=0,cleanup=1 WHERE document_id=NEW.document_id;
    END;`);
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='knowledge_chunk_approval'",
      )
      .get()
  )
    db.exec(`
    CREATE TRIGGER IF NOT EXISTS kb_vector_approval_change AFTER UPDATE OF state ON knowledge_chunk_approval
    WHEN OLD.state IS NOT NEW.state BEGIN
      UPDATE kb_index_manifest SET verified=0 WHERE point=NEW.chunk_id;
      INSERT OR IGNORE INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions)
        SELECT j.collection,c.chunk_id,j.document_id,j.batch_id,j.strategy,j.source_hash,j.model,j.dimensions
        FROM knowledge_chunks c JOIN kb_index_jobs j USING(batch_id) WHERE c.chunk_id=NEW.chunk_id;
      UPDATE kb_index_jobs SET ${accounting},
        error=CASE WHEN status IN ('Indexed','Partially Indexed') THEN 'Approval changed. Reconcile or clean up explicitly.' ELSE error END,
        status=CASE WHEN status IN ('Indexed','Partially Indexed') THEN 'Partially Indexed' ELSE status END
        WHERE batch_id IN(SELECT batch_id FROM knowledge_chunks WHERE chunk_id=NEW.chunk_id);
    END;`);
}

export function rememberVectorPoints(db, job, ids) {
  const fields = [
    "document_id",
    "batch_id",
    "strategy",
    "source_hash",
    "model",
    "dimensions",
  ];
  const read = db.prepare(
    "SELECT * FROM kb_vector_cleanup WHERE collection=? AND point=?",
  );
  const insert = db.prepare(
    "INSERT OR IGNORE INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions) VALUES(?,?,?,?,?,?,?,?)",
  );
  for (const point of ids) {
    const prior = read.get(job.collection, point);
    if (prior && fields.some((key) => prior[key] !== job[key]))
      throw new DocumentProblem(
        "Cleanup receipt ownership mismatch. Review before writing vectors.",
        409,
      );
    insert.run(job.collection, point, ...fields.map((key) => job[key]));
  }
}

// Protect current approvals even when a receipt outlives its original manifest.
export function protectedVector(db, row) {
  return !!db
    .prepare(
      `SELECT 1 FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
    JOIN knowledge_documents d USING(document_id) JOIN knowledge_chunk_approval a USING(chunk_id)
    WHERE c.chunk_id=? AND c.batch_id=? AND b.document_id=? AND b.strategy=? AND b.source_hash=?
      AND b.active=1 AND b.integrity='Passed' AND b.status='Approved' AND d.processing_status='Ready' AND a.state='APPROVED'`,
    )
    .get(
      row.point,
      row.batch_id,
      row.document_id,
      row.strategy,
      row.source_hash,
    );
}
