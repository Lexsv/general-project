// SQLite is authoritative. A missing state must never imply approval.
// Run this migration before making the approval service available.
export function migrateChunkApproval(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_chunk_approval'").get();
    if (!existing) {
      db.exec(`CREATE TABLE knowledge_chunk_approval (
        chunk_id TEXT PRIMARY KEY REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK(state IN ('PENDING_APPROVAL','APPROVED','EXCLUDED')),
        explicit INTEGER NOT NULL DEFAULT 0 CHECK(explicit IN (0,1))
      );
      INSERT INTO knowledge_chunk_approval(chunk_id,state)
      SELECT c.chunk_id, CASE WHEN b.active=1 AND b.status='Approved'
        AND b.integrity='Passed' AND b.approved_at IS NOT NULL AND b.error IS NULL
        AND d.processing_status='Ready' THEN 'APPROVED' ELSE 'PENDING_APPROVAL' END
      FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
        JOIN knowledge_documents d USING(document_id);`);
    } else if (!db.prepare('PRAGMA table_info(knowledge_chunk_approval)').all().some(c=>c.name==='explicit')) {
      // Existing per-chunk decisions may have been made explicitly; never overwrite them.
      db.exec('ALTER TABLE knowledge_chunk_approval ADD COLUMN explicit INTEGER NOT NULL DEFAULT 1 CHECK(explicit IN (0,1))');
    }
    const columns=db.prepare('PRAGMA table_info(knowledge_chunk_approval)').all();
    if(!columns.some(c=>c.name==='chunk_id' && c.pk===1) || !columns.some(c=>c.name==='state' && c.notnull===1) || !columns.some(c=>c.name==='explicit' && c.notnull===1))
      throw new Error('Chunk approval schema is invalid.');
    if(db.prepare("SELECT 1 FROM knowledge_chunk_approval WHERE state NOT IN ('PENDING_APPROVAL','APPROVED','EXCLUDED') OR state IS NULL OR explicit NOT IN (0,1) OR explicit IS NULL LIMIT 1").get())
      throw new Error('Chunk approval data is invalid.');
    db.exec(`CREATE TRIGGER IF NOT EXISTS knowledge_chunk_approval_default
      AFTER INSERT ON knowledge_chunks BEGIN
        INSERT INTO knowledge_chunk_approval(chunk_id,state) VALUES(NEW.chunk_id,'PENDING_APPROVAL');
      END;`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
