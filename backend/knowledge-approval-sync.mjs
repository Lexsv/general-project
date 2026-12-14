import { identity } from './knowledge-embedding-service.mjs';
import { collectionForEmbedding, selectModel, vectorValid } from './knowledge-embeddings.mjs';
import { samePayload } from './knowledge-vector-store.mjs';
import { sha } from './knowledge-chunk-integrity.mjs';
import { collections } from '../shared/embedding-config.ts';
import { rememberVectorPoints, invalidateVectorReceipts, refreshIndexAccounting } from './knowledge-vector-cleanup.mjs';
export const DEFAULT_RECONCILE_INTERVAL_MS = 5 * 60 * 1000;

// SQLite owns intent and approval. Qdrant operations are performed only after
// the transaction that created an intent has committed.
export function installApprovalSync(db) {
  db.exec('BEGIN IMMEDIATE');
  try { db.exec(`CREATE TABLE IF NOT EXISTS kb_approval_sync(
    chunk_id TEXT PRIMARY KEY REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE,
    version INTEGER NOT NULL DEFAULT 1, owner INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0, error TEXT
  );
  CREATE TABLE IF NOT EXISTS kb_approval_sync_revision(
    chunk_id TEXT PRIMARY KEY REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS kb_approval_sync_schedule(
    id INTEGER PRIMARY KEY CHECK(id=1),next_at INTEGER NOT NULL DEFAULT 0,
    last_started INTEGER NOT NULL DEFAULT 0,last_completed INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO kb_approval_sync_schedule(id) VALUES(1);
  INSERT INTO kb_approval_sync_revision(chunk_id,revision)
    SELECT c.chunk_id,coalesce(s.version,0) FROM knowledge_chunks c LEFT JOIN kb_approval_sync s USING(chunk_id) WHERE 1
    ON CONFLICT(chunk_id) DO UPDATE SET revision=max(revision,excluded.revision);
  DROP TRIGGER IF EXISTS kb_approval_sync_change;
  DROP TRIGGER IF EXISTS kb_approval_sync_finalize;
  CREATE TRIGGER IF NOT EXISTS kb_approval_sync_revision_new AFTER INSERT ON knowledge_chunks BEGIN
    INSERT OR IGNORE INTO kb_approval_sync_revision(chunk_id,revision) VALUES(NEW.chunk_id,0);
  END;
  CREATE TRIGGER kb_approval_sync_change AFTER UPDATE OF state ON knowledge_chunk_approval
  WHEN OLD.state IS NOT NEW.state BEGIN
    INSERT INTO kb_approval_sync_revision(chunk_id,revision) VALUES(NEW.chunk_id,1)
    ON CONFLICT(chunk_id) DO UPDATE SET revision=revision+1;
    INSERT INTO kb_approval_sync(chunk_id,version) SELECT chunk_id,revision FROM kb_approval_sync_revision WHERE chunk_id=NEW.chunk_id
    ON CONFLICT(chunk_id) DO UPDATE SET version=excluded.version,attempts=0,retry_at=0,error=NULL;
  END;
  CREATE TRIGGER kb_approval_sync_finalize AFTER UPDATE OF status,active,integrity,source_hash ON knowledge_batches
  WHEN OLD.status IS NOT NEW.status OR OLD.active IS NOT NEW.active OR OLD.integrity IS NOT NEW.integrity OR OLD.source_hash IS NOT NEW.source_hash BEGIN
    INSERT INTO kb_approval_sync_revision(chunk_id,revision)
    SELECT c.chunk_id,1 FROM knowledge_chunks c WHERE c.batch_id=NEW.batch_id
    ON CONFLICT(chunk_id) DO UPDATE SET revision=revision+1;
    INSERT INTO kb_approval_sync(chunk_id,version)
    SELECT c.chunk_id,r.revision FROM knowledge_chunks c JOIN kb_approval_sync_revision r USING(chunk_id)
      WHERE c.batch_id=NEW.batch_id
    ON CONFLICT(chunk_id) DO UPDATE SET version=excluded.version,attempts=0,retry_at=0,error=NULL;
  END;
  CREATE TRIGGER IF NOT EXISTS kb_approval_sync_busy_delete BEFORE DELETE ON knowledge_batches
  WHEN EXISTS(SELECT 1 FROM knowledge_chunks c JOIN kb_approval_sync s USING(chunk_id) WHERE c.batch_id=OLD.batch_id AND s.owner IS NOT NULL)
  BEGIN SELECT RAISE(ABORT,'Wait for vector synchronization before replacing this batch'); END;
  CREATE TRIGGER IF NOT EXISTS kb_approval_sync_busy_index BEFORE UPDATE OF owner ON kb_index_jobs
  WHEN NEW.owner IS NOT NULL AND EXISTS(SELECT 1 FROM knowledge_chunks c JOIN kb_approval_sync s USING(chunk_id) WHERE c.batch_id=NEW.batch_id AND s.owner IS NOT NULL)
  BEGIN SELECT RAISE(ABORT,'Wait for vector synchronization before indexing this batch'); END;
  CREATE TRIGGER IF NOT EXISTS kb_approval_sync_busy_index_new BEFORE INSERT ON kb_index_jobs
  WHEN NEW.owner IS NOT NULL AND EXISTS(SELECT 1 FROM knowledge_chunks c JOIN kb_approval_sync s USING(chunk_id) WHERE c.batch_id=NEW.batch_id AND s.owner IS NOT NULL)
  BEGIN SELECT RAISE(ABORT,'Wait for vector synchronization before indexing this batch'); END;`);
  db.exec('DROP TRIGGER IF EXISTS kb_approval_sync_cache');
  db.exec('COMMIT'); } catch(error) { db.exec('ROLLBACK');throw error; }
}

export function createApprovalSync(db, getStore, pointPayload, options = {}) {
  const sql=s=>db.prepare(s);
  const perPoint=sql('PRAGMA table_info(kb_index_manifest)').all().some(c=>c.name==='verified');
  const journal=perPoint && !!sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='kb_vector_cleanup'").get();
  const tx=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
  const interval=options.reconcileIntervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS;
  const tickMs=options.tickMs ?? 1000;
  const retryBaseMs=options.retryBaseMs ?? 1000;
  if(!Number.isSafeInteger(interval)||interval<10 || !Number.isSafeInteger(tickMs)||tickMs<1 || !Number.isSafeInteger(retryBaseMs)||retryBaseMs<1)throw Error('Invalid synchronization interval.');
  let closed=false, active=null, timer, stuck=null, reconciling=false, scanError=null;
  for(const row of sql('SELECT DISTINCT owner FROM kb_approval_sync WHERE owner IS NOT NULL').all()) {
    let alive=true;try{process.kill(row.owner,0);}catch(e){if(e.code==='ESRCH')alive=false;}
    if(!alive)sql('UPDATE kb_approval_sync SET owner=NULL WHERE owner=?').run(row.owner);
  }
  function claim() {return tx(()=>{
    const row=sql('SELECT s.chunk_id,s.version FROM kb_approval_sync s JOIN knowledge_chunks c USING(chunk_id) WHERE s.owner IS NULL AND s.retry_at<=? AND NOT EXISTS(SELECT 1 FROM kb_index_jobs j WHERE j.batch_id=c.batch_id AND j.owner IS NOT NULL) ORDER BY s.retry_at,s.rowid LIMIT 1').get(Date.now());
    if(!row)return null;
    return sql('UPDATE kb_approval_sync SET owner=? WHERE chunk_id=? AND owner IS NULL').run(process.pid,row.chunk_id).changes ? row : null;
  });}
  const current=id=>sql(`SELECT c.chunk_id,c.batch_id,c.content_hash,c.payload,b.document_id,b.strategy,b.source_hash,b.status AS batch_status,b.active,b.integrity,d.processing_status,a.state,r.revision
    FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id) JOIN knowledge_documents d USING(document_id)
    LEFT JOIN knowledge_chunk_approval a USING(chunk_id) LEFT JOIN kb_approval_sync_revision r USING(chunk_id) WHERE c.chunk_id=?`).get(id);
  function vectorFromCache(key, dimensions) {
    const item=sql('SELECT vector FROM kb_embedding_cache WHERE identity=?').get(key);
    if(!item)return null;
    const bytes=Uint8Array.from(item.vector);
    if(bytes.byteLength!==dimensions*4)throw Error('Stored embedding has invalid dimensions.');
    const vector=Array.from(new Float32Array(bytes.buffer));
    if(!vectorValid(vector,dimensions))throw Error('Stored embedding is invalid.');
    return vector;
  }
  function stillCurrent(row,c) {
    const fresh=current(row.chunk_id), queued=sql('SELECT version,owner FROM kb_approval_sync WHERE chunk_id=?').get(row.chunk_id);
    return !!fresh && !!queued && queued.owner===process.pid && queued.version===row.version && fresh.revision===row.version && fresh.state===c.state && fresh.batch_id===c.batch_id && fresh.batch_status===c.batch_status && fresh.active===c.active && fresh.integrity===c.integrity && fresh.source_hash===c.source_hash && fresh.processing_status===c.processing_status;
  }
  function ensureJobCurrent(j) {
    const fresh=sql('SELECT * FROM kb_index_jobs WHERE id=?').get(j.id);
    for(const key of ['batch_id','document_id','strategy','source_hash','collection','model','dimensions','status','verified','expected','cleanup','owner'])
      if(!fresh || fresh[key]!==j[key])throw Error('Index eligibility changed; synchronization will retry.');
  }
  async function apply(row) {
    const c=current(row.chunk_id); if(!c)return;
    const prepareRemoval=j=>{if(journal)tx(()=>{
      if(!stillCurrent(row,c))throw Error('Approval changed before removal. Retry the current intent.');
      rememberVectorPoints(db,j,[c.chunk_id]);
      if(j.id){invalidateVectorReceipts(db,j.id,[c.chunk_id]);refreshIndexAccounting(db,j.id,'Vector cleanup pending.');Object.assign(j,sql('SELECT * FROM kb_index_jobs WHERE id=?').get(j.id));}
    });};
    const removed=collection=>{if(journal)sql('UPDATE kb_vector_cleanup SET checked_at=?,error=NULL WHERE collection=? AND point=?').run(new Date().toISOString(),collection,c.chunk_id);};
    if(!stillCurrent(row,c))return;
    if(!['PENDING_APPROVAL','APPROVED','EXCLUDED'].includes(c.state))throw Error('Approval state is unavailable.');
    let chunk;try{chunk=JSON.parse(c.payload);}catch{throw Error('Chunk metadata is invalid.');}
    if(chunk.chunk_id!==c.chunk_id || chunk.batch_id!==c.batch_id || chunk.document_id!==c.document_id || chunk.chunking_strategy!==c.strategy || chunk.content_hash!==c.content_hash || typeof chunk.text!=='string' || sha(chunk.text)!==c.content_hash)throw Error('Chunk identity or content has changed.');
    const jobs=sql("SELECT * FROM kb_index_jobs WHERE batch_id=? AND status<>'Outdated' AND cleanup=0 AND owner IS NULL").all(c.batch_id);
    if(!jobs.length) {
      if(sql('SELECT 1 FROM kb_index_jobs WHERE batch_id=? LIMIT 1').get(c.batch_id))throw Error('Retired index cleanup requires separate review.');
      const collection=collections[c.strategy];if(!collection)throw Error('Chunk strategy is incompatible.');
      const store=getStore(), existing=(await store.get(collection,[c.chunk_id],true))[0];
      if(existing) {
        const owner={chunk_id:c.chunk_id,document_id:c.document_id,batch_id:c.batch_id};
        if(!samePayload(owner,existing.payload))throw Error('Point ownership mismatch; synchronization requires review.');
        const profile=selectModel(existing.payload?.embedding_model);
        if(!samePayload({content_hash:c.content_hash,source_hash:c.source_hash,embedding_provider:profile.provider,embedding_dimensions:profile.dimensions},existing.payload) || !vectorValid(existing.vector,profile.dimensions))throw Error('Existing vector cannot be preserved safely.');
        await store.collection(collection,profile);
        const key=identity(profile,c.content_hash);
        if(!vectorFromCache(key,profile.dimensions))tx(()=>sql('INSERT OR IGNORE INTO kb_embedding_cache(identity,vector) VALUES(?,?)').run(key,Buffer.from(Float32Array.from(existing.vector).buffer)));
        if(!stillCurrent(row,c))return;
        prepareRemoval({collection,document_id:c.document_id,batch_id:c.batch_id,strategy:c.strategy,source_hash:c.source_hash,...profile});
        await store.removeOwned(collection,[c.chunk_id],owner);
        removed(collection);
      }
    }
    for(const j of jobs) {
      const profile=selectModel(j.model), key=identity(profile,c.content_hash), store=getStore();
      if(j.document_id!==c.document_id || j.strategy!==c.strategy || j.source_hash!==c.source_hash || j.collection!==collectionForEmbedding(c.strategy,profile))throw Error('Index manifest ownership is inconsistent.');
      if(j.dimensions!==profile.dimensions)throw Error('Index embedding dimensions are incompatible.');
      await store.collection(j.collection,profile);
      const existing=(await store.get(j.collection,[c.chunk_id],true))[0];
      const owner={chunk_id:c.chunk_id,document_id:c.document_id,batch_id:c.batch_id};
      if(existing && !samePayload(owner,existing.payload))throw Error('Point ownership mismatch; synchronization requires review.');
      let vector=vectorFromCache(key,profile.dimensions);
      if(!vector && existing) {
        if(!samePayload({content_hash:c.content_hash,source_hash:c.source_hash,embedding_provider:profile.provider,embedding_model:profile.model,embedding_dimensions:profile.dimensions},existing.payload) || !vectorValid(existing.vector,profile.dimensions))throw Error('Existing vector cannot be preserved safely.');
        vector=existing.vector;
        tx(()=>sql('INSERT OR IGNORE INTO kb_embedding_cache(identity,vector) VALUES(?,?)').run(key,Buffer.from(Float32Array.from(vector).buffer)));
      }
      const wanted=c.state==='APPROVED' && c.active===1 && c.integrity==='Passed' && c.batch_status==='Approved' && c.processing_status==='Ready' &&
        (journal?['Indexed','Partially Indexed'].includes(j.status):j.status==='Indexed' && j.verified===j.expected);
      if(!wanted) {
        if(existing && !vector)throw Error('Existing vector could not be preserved.');
        if(existing) { if(!stillCurrent(row,c))return; ensureJobCurrent(j); prepareRemoval(j); await store.removeOwned(j.collection,[c.chunk_id],owner);removed(j.collection); }
      } else if(vector) {
        const expected={id:c.chunk_id,payload:{...pointPayload(chunk,{source_hash:c.source_hash},profile,j.created_at),sync_revision:row.version}};
        if(!existing || !samePayload(expected.payload,existing.payload) || !vectorValid(existing.vector,profile.dimensions)) { if(!stillCurrent(row,c))return; ensureJobCurrent(j); if(journal)tx(()=>rememberVectorPoints(db,j,[c.chunk_id])); await store.put(j.collection,[{...expected,vector}]); }
        const verified=(await store.get(j.collection,[c.chunk_id],true))[0];
        if(!verified || !samePayload(expected.payload,verified.payload) || !vectorValid(verified.vector,profile.dimensions))throw Error('Vector verification failed.');
      } else if(existing) throw Error('Existing vector is invalid.');
      ensureJobCurrent(j);
      tx(()=>{
        const pending=sql('SELECT version FROM kb_approval_sync WHERE chunk_id=? AND owner=?').get(c.chunk_id,process.pid), fresh=current(c.chunk_id);
        if(!pending || pending.version!==row.version || !fresh || fresh.state!==c.state || fresh.revision!==row.version || fresh.batch_id!==c.batch_id)return;
        if(wanted && vector) {
          sql('INSERT OR REPLACE INTO kb_index_manifest(job,point,identity) VALUES(?,?,?)').run(j.id,c.chunk_id,key);
          if(perPoint)sql('UPDATE kb_index_manifest SET verified=1 WHERE job=? AND point=?').run(j.id,c.chunk_id);
        }
        else if(c.state!=='APPROVED' || (j.status==='Indexed' && !vector)) sql('DELETE FROM kb_index_manifest WHERE job=? AND point=?').run(j.id,c.chunk_id);
        if(journal)refreshIndexAccounting(db,j.id);
        else if(j.status==='Indexed') sql("UPDATE kb_index_jobs SET expected=(SELECT count(*) FROM kb_index_manifest WHERE job=?),verified=(SELECT count(*) FROM kb_index_manifest WHERE job=?),uploaded=(SELECT count(*) FROM kb_index_manifest WHERE job=?) WHERE id=? AND owner IS NULL AND status='Indexed'").run(j.id,j.id,j.id,j.id);
        else sql("UPDATE kb_index_jobs SET expected=(SELECT count(*) FROM kb_index_manifest WHERE job=?),verified=0,uploaded=min(uploaded,(SELECT count(*) FROM kb_index_manifest WHERE job=?)) WHERE id=? AND owner IS NULL AND status<>'Indexed'").run(j.id,j.id,j.id);
      });
    }
  }
  async function step() {
    if(closed || active)return false;
    if(stuck) { sql('UPDATE kb_approval_sync SET owner=NULL WHERE chunk_id=? AND owner=?').run(stuck,process.pid);stuck=null; }
    const row=claim();if(!row)return false;
    active=(async()=>{try{
      await apply(row);
      tx(()=>{const fresh=current(row.chunk_id);if(fresh && fresh.revision!==row.version)sql('UPDATE kb_approval_sync SET version=?,owner=NULL,attempts=0,retry_at=0,error=NULL WHERE chunk_id=? AND owner=?').run(fresh.revision,row.chunk_id,process.pid);else {const done=sql('DELETE FROM kb_approval_sync WHERE chunk_id=? AND version=? AND owner=?').run(row.chunk_id,row.version,process.pid);if(!done.changes)sql('UPDATE kb_approval_sync SET owner=NULL WHERE chunk_id=? AND owner=?').run(row.chunk_id,process.pid);}});
    }catch(e){tx(()=>{const rowNow=sql('SELECT version,attempts FROM kb_approval_sync WHERE chunk_id=? AND owner=?').get(row.chunk_id,process.pid);if(!rowNow)return;const changed=rowNow.version!==row.version;const attempts=changed?0:rowNow.attempts+1;sql('UPDATE kb_approval_sync SET owner=NULL,attempts=?,retry_at=?,error=? WHERE chunk_id=? AND owner=?').run(attempts,changed?0:Date.now()+Math.min(60000,retryBaseMs*2**Math.min(attempts,6)),changed?null:(e instanceof Error ? e.message : 'Vector synchronization failed.'),row.chunk_id,process.pid);});}})();
    try{await active;}catch(error){stuck=row.chunk_id;throw error;}finally{active=null;}return true;
  }
  function queueReconciliation(force=true){
    if(reconciling)return status();
    reconciling=true;
    try{return tx(()=>{
      const now=Date.now(), schedule=sql('SELECT * FROM kb_approval_sync_schedule WHERE id=1').get();
      if(!force && (now<schedule.next_at || schedule.last_started>schedule.last_completed))return status();
      sql(`INSERT INTO kb_approval_sync(chunk_id,version)
        SELECT c.chunk_id,r.revision FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
        JOIN kb_approval_sync_revision r USING(chunk_id) WHERE b.active=1
        ON CONFLICT(chunk_id) DO NOTHING`).run();
      sql('UPDATE kb_approval_sync_schedule SET next_at=?,last_started=? WHERE id=1').run(now+interval,Math.max(now,schedule.last_started+1));
      return status();
    });}finally{reconciling=false;}
  }
  function finishReconciliation(){
    sql(`UPDATE kb_approval_sync_schedule SET last_completed=last_started
      WHERE id=1 AND last_started>last_completed AND NOT EXISTS(SELECT 1 FROM kb_approval_sync)`).run();
  }
  function start() {
    if(timer || closed)return;
    queueReconciliation(true);finishReconciliation();
    timer=setInterval(()=>{try{finishReconciliation();queueReconciliation(false);scanError=null;void step().then(finishReconciliation).catch(()=>{scanError=true;});}catch{scanError=true;}},tickMs);
    timer.unref();
  }
  async function close(){closed=true;if(timer)clearInterval(timer);if(active)try{await active;}catch{} if(stuck)try{sql('UPDATE kb_approval_sync SET owner=NULL WHERE chunk_id=? AND owner=?').run(stuck,process.pid);}catch{}}
  function status(){
    const result=sql('SELECT count(*) AS pending,sum(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END) AS failed FROM kb_approval_sync').get();
    const schedule=sql('SELECT last_started,last_completed FROM kb_approval_sync_schedule WHERE id=1').get();
    return {...result,failed:result.failed||0,synchronized:!scanError && result.pending===0 && schedule.last_started>0 && schedule.last_completed>=schedule.last_started,last_reconciled_at:schedule.last_completed||null};
  }
  function enqueueApproved(id){
    const eligible=sql(`SELECT 1 FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id) JOIN knowledge_batches b USING(batch_id)
      WHERE c.chunk_id=? AND a.state='APPROVED' AND b.active=1 AND b.status='Approved'`).get(id);
    if(!eligible)return;
    sql('INSERT INTO kb_approval_sync_revision(chunk_id,revision) VALUES(?,1) ON CONFLICT(chunk_id) DO UPDATE SET revision=revision+1').run(id);
    sql(`INSERT INTO kb_approval_sync(chunk_id,version) SELECT chunk_id,revision FROM kb_approval_sync_revision WHERE chunk_id=?
      ON CONFLICT(chunk_id) DO UPDATE SET version=excluded.version,attempts=0,retry_at=0,error=NULL`).run(id);
  }

  return {step,start,close,status,queueReconciliation,enqueueApproved};
}
