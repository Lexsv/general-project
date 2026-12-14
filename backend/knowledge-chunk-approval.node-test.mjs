import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrateChunkApproval } from './knowledge-chunk-approval.mjs';

test('legacy approval migration preserves only unambiguous decisions and does not reapprove missing rows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE knowledge_documents(document_id TEXT PRIMARY KEY,processing_status TEXT);
    CREATE TABLE knowledge_batches(batch_id TEXT PRIMARY KEY,document_id TEXT,active INTEGER,status TEXT,integrity TEXT,approved_at TEXT,error TEXT);
    CREATE TABLE knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT REFERENCES knowledge_batches(batch_id) ON DELETE CASCADE);
    INSERT INTO knowledge_documents VALUES('ready','Ready'),('failed','Failed');
    INSERT INTO knowledge_batches VALUES
      ('valid','ready',1,'Approved','Passed','2026-01-01',NULL),
      ('pending','ready',1,'Pending Approval','Passed',NULL,NULL),
      ('ambiguous','ready',1,'Approved','Passed',NULL,NULL),
      ('unready','failed',1,'Approved','Passed','2026-01-01',NULL),
      ('retired','ready',0,'Approved','Passed','2026-01-01',NULL);
    INSERT INTO knowledge_chunks VALUES('one','valid'),('two','pending'),('three','ambiguous'),('four','unready'),('five','retired');`);
  migrateChunkApproval(db);
  const state = id => db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(id)?.state;
  assert.equal(state('one'),'APPROVED');
  for (const id of ['two','three','four','five']) assert.equal(state(id),'PENDING_APPROVAL');
  db.prepare('UPDATE knowledge_chunk_approval SET state=? WHERE chunk_id=?').run('EXCLUDED','one');
  db.prepare('DELETE FROM knowledge_chunk_approval WHERE chunk_id=?').run('two');
  migrateChunkApproval(db);
  assert.equal(state('one'),'EXCLUDED');
  assert.equal(state('two'),undefined);
  db.prepare('INSERT INTO knowledge_chunks VALUES(?,?)').run('new','valid');
  assert.equal(state('new'),'PENDING_APPROVAL');
  db.prepare('DELETE FROM knowledge_chunks WHERE chunk_id=?').run('new');
  assert.equal(state('new'),undefined);
  db.close();
});

test('migration failure rolls back schema changes', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT);');
  assert.throws(() => migrateChunkApproval(db));
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='knowledge_chunk_approval'").get().n,0);
  db.close();
});
test('invalid existing approval schema fails closed and rolls back upgrade',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE knowledge_chunk_approval(wrong TEXT);');
  assert.throws(()=>migrateChunkApproval(db),/schema is invalid/);
  assert(!db.prepare('PRAGMA table_info(knowledge_chunk_approval)').all().some(c=>c.name==='explicit'));
  db.close();
});
