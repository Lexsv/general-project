import {
  createEmbeddingService,
  identity,
} from "./knowledge-embedding-service.mjs";
import { randomUUID } from "node:crypto";
import {
  collections,
  estimatedEmbeddingCost,
  embeddingProfile,
} from "../shared/embedding-config.ts";
import {
  selectModel,
  collectionForEmbedding,
  inputTokens,
  embeddingGroups,
  vectorValid,
} from "./knowledge-embeddings.mjs";
import { splitPages, samePayload } from "./knowledge-vector-store.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { sha } from "./knowledge-chunk-integrity.mjs";
import { createApprovalEligibility } from './knowledge-approval-retrieval.mjs';
import { installApprovalSync, createApprovalSync } from './knowledge-approval-sync.mjs';
import { reconcileIndexJob } from './knowledge-index-reconciliation.mjs';
import { installVectorCleanup, rememberVectorPoints, protectedVector, invalidateVectorReceipts, refreshIndexAccounting } from './knowledge-vector-cleanup.mjs';
const now = () => new Date().toISOString(),
  issue = (message, status = 409) => new DocumentProblem(message, status);
const activeIndex = (allowPartial = false) => "SELECT j.id AS job,j.document_id,d.file_name,j.batch_id,j.collection,j.model,j.dimensions,j.strategy,j.source_hash FROM kb_index_jobs j JOIN knowledge_batches b USING(batch_id) JOIN knowledge_documents d USING(document_id) WHERE " +
  (allowPartial ? "((j.status='Indexed' AND j.verified=j.expected) OR (j.status='Partially Indexed' AND j.verified>0))" : "j.status='Indexed' AND j.verified=j.expected") +
  " AND b.active=1 AND b.integrity='Passed' AND b.status='Approved' AND d.processing_status='Ready' AND b.source_hash=j.source_hash";
const ongoing =
  "('Ready for Indexing','Generating Embeddings','Uploading Vectors','Verifying Index')";
function pointPayload(c, b, p, date) {
  const fields = [
    "chunk_id",
    "document_id",
    "batch_id",
    "chunking_strategy",
    "chunk_index",
    "source",
    "title",
    "file_name",
    "section",
    "text",
    "character_count",
    "start_offset",
    "end_offset",
    "actual_overlap",
    "content_hash",
    "page_references",
  ];
  return {
    ...Object.fromEntries(fields.map((k) => [k, c[k]])),
    source_hash: b.source_hash,
    embedding_provider: p.provider,
    embedding_model: p.model,
    embedding_dimensions: p.dimensions,
    indexed_at: date,
  };
}
export function createRetrievalIndex(db, {enforceChunkApproval = false} = {}) {
  const sql = s => db.prepare(s);
  const perPoint = sql('PRAGMA table_info(kb_index_manifest)').all().some(c=>c.name==='verified');
  const active = activeIndex(perPoint && enforceChunkApproval);
  return {
    activeBatches: () => sql(active).all(),
    retrievalChunk(id,collection,model) {
      const row = sql(`SELECT c.payload FROM (${active}) a
        JOIN kb_index_manifest m ON m.job=a.job JOIN knowledge_chunks c ON c.chunk_id=m.point AND c.batch_id=a.batch_id
        WHERE c.chunk_id=? AND a.collection=? AND a.model=? ${perPoint?'AND m.verified=1':''}
        ${enforceChunkApproval?"AND EXISTS(SELECT 1 FROM knowledge_chunk_approval approval WHERE approval.chunk_id=c.chunk_id AND approval.state='APPROVED')":''}`).get(id,collection,model);
      return row ? JSON.parse(row.payload) : null;
    },
  };
}
export function createIndexService(db, chunks, provider, getStore, options = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS kb_embedding_cache(identity TEXT PRIMARY KEY,vector BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS kb_index_jobs(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,document_id TEXT NOT NULL,strategy TEXT NOT NULL,model TEXT NOT NULL,dimensions INTEGER NOT NULL,collection TEXT NOT NULL,source_hash TEXT NOT NULL,status TEXT NOT NULL,expected INTEGER NOT NULL,verified INTEGER NOT NULL DEFAULT 0,uploaded INTEGER NOT NULL DEFAULT 0,requests INTEGER NOT NULL DEFAULT 0,generated INTEGER NOT NULL DEFAULT 0,reused INTEGER NOT NULL DEFAULT 0,tokens INTEGER NOT NULL DEFAULT 0,unknown_usage INTEGER NOT NULL DEFAULT 0,request_ms INTEGER NOT NULL DEFAULT 0,duration_ms INTEGER NOT NULL DEFAULT 0,rate REAL NOT NULL,created_at TEXT NOT NULL,indexed_at TEXT,error TEXT,owner INTEGER,cleanup INTEGER NOT NULL DEFAULT 0,UNIQUE(batch_id,model));
 CREATE TABLE IF NOT EXISTS kb_index_manifest(job TEXT NOT NULL REFERENCES kb_index_jobs(id) ON DELETE CASCADE,point TEXT NOT NULL,identity TEXT NOT NULL,verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1)),PRIMARY KEY(job,point));
 CREATE TABLE IF NOT EXISTS kb_embedding_dispatch(job TEXT PRIMARY KEY REFERENCES kb_index_jobs ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS kb_index_estimates(job TEXT PRIMARY KEY REFERENCES kb_index_jobs ON DELETE CASCADE,estimated_tokens INTEGER NOT NULL,confirmed_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS kb_regeneration_cleanup(job TEXT PRIMARY KEY REFERENCES kb_index_jobs(id) ON DELETE CASCADE,new_batch TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS kb_single_embedding_lock(identity TEXT PRIMARY KEY,owner INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS kb_embedding_batch_job(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL,model TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,started_at TEXT,owner INTEGER,tokens INTEGER NOT NULL DEFAULT 0,unknown_usage INTEGER NOT NULL DEFAULT 0,elapsed_ms INTEGER NOT NULL DEFAULT 0);
 CREATE UNIQUE INDEX IF NOT EXISTS kb_embedding_one_batch_running ON kb_embedding_batch_job(batch_id) WHERE status='Running';
 CREATE TABLE IF NOT EXISTS kb_embedding_batch_item(job TEXT NOT NULL REFERENCES kb_embedding_batch_job(id) ON DELETE CASCADE,chunk_id TEXT NOT NULL,position INTEGER NOT NULL,status TEXT NOT NULL,error TEXT,content_hash TEXT NOT NULL DEFAULT '',PRIMARY KEY(job,chunk_id));
 CREATE TABLE IF NOT EXISTS kb_retired_cache_hash(new_batch TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(new_batch,hash));
 CREATE TRIGGER IF NOT EXISTS kb_busy_index_batch BEFORE DELETE ON knowledge_batches WHEN EXISTS(SELECT 1 FROM kb_index_jobs WHERE batch_id=OLD.batch_id AND owner IS NOT NULL) BEGIN SELECT RAISE(ABORT,'Wait for indexing to finish before replacing this batch'); END;
 CREATE TRIGGER IF NOT EXISTS kb_index_retire AFTER DELETE ON knowledge_batches BEGIN UPDATE kb_index_jobs SET status='Outdated',owner=NULL WHERE batch_id=OLD.batch_id; END;
 CREATE TRIGGER IF NOT EXISTS kb_index_document_remove AFTER DELETE ON knowledge_documents BEGIN UPDATE kb_index_jobs SET status='Outdated',cleanup=1,owner=NULL WHERE document_id=OLD.document_id; END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS kb_queue_regeneration_cleanup AFTER DELETE ON knowledge_batches
    WHEN EXISTS(SELECT 1 FROM knowledge_batches n WHERE n.document_id=OLD.document_id AND n.strategy=OLD.strategy AND n.status='Validating')
    BEGIN
      INSERT OR IGNORE INTO kb_regeneration_cleanup(job,new_batch)
        SELECT j.id,n.batch_id FROM kb_index_jobs j JOIN knowledge_batches n ON n.document_id=OLD.document_id AND n.strategy=OLD.strategy AND n.status='Validating' WHERE j.batch_id=OLD.batch_id;
      UPDATE kb_index_jobs SET cleanup=1 WHERE batch_id=OLD.batch_id;
      UPDATE knowledge_batches SET error='Vector cleanup pending. Retry cleanup if this persists.' WHERE batch_id IN (SELECT new_batch FROM kb_regeneration_cleanup);
    END;`);
  if(!db.prepare('PRAGMA table_info(kb_embedding_batch_item)').all().some(c=>c.name==='content_hash')) db.exec("ALTER TABLE kb_embedding_batch_item ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''");
  if(!db.prepare('PRAGMA table_info(kb_embedding_batch_job)').all().some(c=>c.name==='started_at')) db.exec('ALTER TABLE kb_embedding_batch_job ADD COLUMN started_at TEXT');
  db.exec("UPDATE kb_embedding_batch_job SET unknown_usage=1 WHERE status='Interrupted' AND EXISTS(SELECT 1 FROM kb_embedding_batch_item i WHERE i.job=kb_embedding_batch_job.id AND i.status='Interrupted')");
  db.exec(`CREATE TRIGGER IF NOT EXISTS kb_collect_retired_cache BEFORE DELETE ON knowledge_batches
    BEGIN INSERT OR IGNORE INTO kb_retired_cache_hash(new_batch,hash)
      SELECT n.batch_id,c.content_hash FROM knowledge_batches n JOIN knowledge_chunks c ON c.batch_id=OLD.batch_id
      WHERE n.document_id=OLD.document_id AND n.strategy=OLD.strategy AND n.status='Validating'; END;
    CREATE TRIGGER IF NOT EXISTS kb_prune_retired_cache AFTER UPDATE OF active ON knowledge_batches WHEN NEW.active=1 AND OLD.active=0
    BEGIN
      DELETE FROM kb_embedding_cache WHERE substr(identity,-64) IN (SELECT hash FROM kb_retired_cache_hash WHERE new_batch=NEW.batch_id)
        AND NOT EXISTS(SELECT 1 FROM kb_index_manifest m WHERE m.identity=kb_embedding_cache.identity)
        AND NOT EXISTS(SELECT 1 FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id) WHERE b.active=1 AND c.content_hash=substr(kb_embedding_cache.identity,-64));
      DELETE FROM kb_retired_cache_hash WHERE new_batch=NEW.batch_id;
    END;`);
  const sql = (s) => db.prepare(s),
    tx = (fn) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const v = fn();
        db.exec("COMMIT");
        return v;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    };
  if(!sql('PRAGMA table_info(kb_index_manifest)').all().some(c=>c.name==='verified')) tx(()=>{
    sql('ALTER TABLE kb_index_manifest ADD COLUMN verified INTEGER NOT NULL DEFAULT 0 CHECK(verified IN (0,1))').run();
    // Preserve only complete legacy verification receipts; interrupted intents stay unverified.
    sql("UPDATE kb_index_manifest SET verified=1 WHERE job IN (SELECT id FROM kb_index_jobs WHERE status='Indexed' AND verified=expected AND expected=(SELECT count(*) FROM kb_index_manifest m WHERE m.job=kb_index_jobs.id))").run();
  });
  tx(()=>installVectorCleanup(db));
  const finalizations=new Map();
  let activeReconciliation, activeCleanup;
  function recoverFinalizations() {
    if(activeReconciliation || activeCleanup)return;
    for(const [id,finalize] of finalizations) {
      try {finalize();finalizations.delete(id);} catch {throw issue('SQLite finalization is still pending. Restore database writability and retry.',503);}
    }
  }
  const jobs = () =>
    sql("SELECT * FROM kb_index_jobs ORDER BY created_at DESC").all();
  const state = (id) => sql("SELECT * FROM kb_index_jobs WHERE id=?").get(id);
  const retrievalIndex=createRetrievalIndex(db,{enforceChunkApproval:options.enforceChunkApproval});
  let approvalSync;
  if(options.approvalSync) { installApprovalSync(db); approvalSync=createApprovalSync(db,getStore,pointPayload,options.approvalSyncOptions);approvalSync.start(); }
  const approvalEligibility=options.enforceChunkApproval ? createApprovalEligibility(db,retrievalIndex) : null;
  function explorerBatch(batch) {
    const row=sql('SELECT source_hash FROM knowledge_batches WHERE batch_id=? AND active=1').get(batch.batch_id);
    if(!row) throw issue('The active index changed. Retry.');
    const rows=sql('SELECT c.chunk_id,g.duplicate_group FROM kb_index_manifest m JOIN knowledge_chunks c ON c.chunk_id=m.point AND c.batch_id=? LEFT JOIN kb_duplicates g USING(chunk_id) WHERE m.job=? ORDER BY c.chunk_index').all(batch.batch_id,batch.job);
    const ids=rows.map(x=>x.chunk_id),duplicates=new Map(rows.map(x=>[x.chunk_id,x.duplicate_group]));
    const selected=[];
    for(const page of splitPages(ids)){const valid=approvalEligibility.validate(page,batch.collection,batch.model);for(const id of page)if(valid.has(id))selected.push({...valid.get(id),duplicate_group:duplicates.get(id)});}
    return {source_hash:row.source_hash,chunks:selected};
  }
  const activeBatches=()=>{
    const active=retrievalIndex.activeBatches();
    return approvalEligibility ? active.filter(batch=>explorerBatch(batch).chunks.length>0) : active;
  };
  const manifest = (id) =>
    sql("SELECT point,identity,verified FROM kb_index_manifest WHERE job=?").all(id);
  const cached = (id) => {
    const row=sql('SELECT vector FROM kb_embedding_cache WHERE identity=?').get(id);
    if(!row)return false;
    const dimensions=Number(id.split('/').at(-2)),bytes=Uint8Array.from(row.vector);
    if(bytes.length!==dimensions*4 || !vectorValid(Array.from(new Float32Array(bytes.buffer)),dimensions))
      throw issue('A cached embedding is invalid. Use explicit invalid-cache repair before indexing.');
    return true;
  };
  for (const lock of sql('SELECT identity,owner FROM kb_single_embedding_lock').all()) {
    try { process.kill(lock.owner, 0); } catch (e) { if (e.code === 'ESRCH') sql('DELETE FROM kb_single_embedding_lock WHERE identity=? AND owner=?').run(lock.identity,lock.owner); }
  }
  for (const job of sql("SELECT id,owner FROM kb_embedding_batch_job WHERE status='Running'").all()) {
    let alive=Boolean(job.owner);if(alive)try{process.kill(job.owner,0)}catch(e){if(e.code==='ESRCH')alive=false}
    if(!alive)tx(()=>{const inFlight=Boolean(sql("SELECT 1 FROM kb_embedding_batch_item WHERE job=? AND status='Processing' LIMIT 1").get(job.id));sql("UPDATE kb_embedding_batch_job SET status='Interrupted',owner=NULL,unknown_usage=max(unknown_usage,?),updated_at=? WHERE id=?").run(Number(inFlight),now(),job.id);sql("UPDATE kb_embedding_batch_item SET status='Interrupted',error='Interrupted; confirm retry before resuming. Provider usage may be unknown.' WHERE job=? AND status IN ('Pending','Processing')").run(job.id)});
  }
  const generateMissing = createEmbeddingService({ sql, tx, cached, provider });
  let running = Promise.resolve(),
    closed = false;
  const batchWorkers = new Set();
  const verified = new Map(),
    quotes = new Map();
  for (const j of jobs().filter((j) => j.owner)) {
    let alive = true;
    try {
      process.kill(j.owner, 0);
    } catch (e) {
      alive = e.code !== "ESRCH";
    }
    if (!alive) {
      if (sql("SELECT 1 FROM kb_embedding_dispatch WHERE job=?").get(j.id)) {
        sql("UPDATE kb_index_jobs SET unknown_usage=1 WHERE id=?").run(j.id);
        sql("DELETE FROM kb_embedding_dispatch WHERE job=?").run(j.id);
      }
      sql(
        "UPDATE kb_index_jobs SET status=?,owner=NULL,error=? WHERE id=?",
      ).run(
        j.uploaded ||
          ["Uploading Vectors", "Verifying Index"].includes(j.status)
          ? "Partially Indexed"
          : "Failed",
        "Interrupted. Reconcile or confirm a retry. An interrupted provider request may have incurred usage.",
        j.id,
      );
    }
  }
  const providerRevision = model => provider.revisionFor?.(selectModel(model).provider) ?? provider.revision;
  const currentChecks = () =>
    Object.fromEntries(
      [...verified]
        .filter(([model, v]) => v.revision === providerRevision(model))
        .map(([key, v]) => [key, v.receipt]),
    );
  async function verify(model) {
    const revision = providerRevision(model);
    const receipt = await provider.verify(selectModel(model));
    if (revision !== providerRevision(model))
      throw issue(
        "Embedding provider connection changed. Verify the selected model again.",
      );
    verified.set(model, { revision, receipt });
    return receipt;
  }
  function selected(strategy, ids) {
    if (
      !Object.hasOwn(collections, strategy) ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 500 ||
      new Set(ids).size !== ids.length ||
      ids.some((x) => typeof x !== "string")
    )
      throw issue("Select current approved batches.", 400);
    return ids.map((id) => {
      const b = chunks.approvedBatch(id);
      if (b.strategy !== strategy) throw issue("Batch strategy changed.");
      return b;
    });
  }
  function plan(strategy, ids, model) {
    const p = selectModel(model),
      bs = selected(strategy, ids),
      seen = new Set();
    let tokens = 0,
      total = 0,
      indexed = 0;
    for (const b of bs) {
      const j = sql(
        "SELECT * FROM kb_index_jobs WHERE batch_id=? AND model=?",
      ).get(b.batch_id, model);
      if (j && ["Indexed","Partially Indexed"].includes(j.status)) {
        if(options.enforceChunkApproval){const points=new Set(manifest(j.id).filter(m=>m.verified===1).map(m=>m.point));indexed+=b.chunks.filter(c=>points.has(c.chunk_id)).length;}
        else indexed += j.verified;
      }
      for (const c of b.chunks) {
        if (c.content_hash !== sha(c.text))
          throw issue("Chunk content hash mismatch.");
        total++;
        const k = identity(p, c.content_hash);
        if (seen.has(k) || cached(k)) continue;
        seen.add(k);
        const n = inputTokens(c.text);
        embeddingGroups([{ tokens: n }]);
        tokens += n;
      }
    }
    return {
      strategy,
      model,
      dimensions: p.dimensions,
      provider: p.provider,
      collection: collectionForEmbedding(strategy,p),
      documents: bs.map((b) => ({
        id: b.document_id,
        batch: b.batch_id,
        title: b.chunks[0].file_name,
      })),
      total,
      indexed,
      required: seen.size,
      reusable: total - seen.size,
      tokens,
      cost: estimatedEmbeddingCost(tokens, model),
    };
  }
  function canInitializeCollection(name, profile) {
    return profile.provider === "ollama" &&
      !sql("SELECT 1 FROM kb_index_jobs WHERE collection=? AND (indexed_at IS NOT NULL OR uploaded>0) LIMIT 1").get(name) &&
      !sql("SELECT 1 FROM kb_vector_cleanup WHERE collection=? LIMIT 1").get(name);
  }
  async function quote(strategy, ids, model) {
    const details = plan(strategy, ids, model);
    const profile = selectModel(model);
    await getStore().collection(details.collection, profile, false, canInitializeCollection(details.collection, profile));
    if (!currentChecks()[model])
      throw issue("Verify the selected embedding model before indexing.");
    for (const [k, v] of quotes) if (v.expires < Date.now()) quotes.delete(k);
    if (quotes.size > 128) quotes.delete(quotes.keys().next().value);
    const ticket = randomUUID();
    quotes.set(ticket, {
      revision: providerRevision(model),
      ids: [...ids],
      details,
      expires: Date.now() + 300000,
    });
    return { ...details, ticket };
  }
  const setStage = (id, s) => {
    if (
      !sql("UPDATE kb_index_jobs SET status=? WHERE id=? AND owner=?").run(
        s,
        id,
        process.pid,
      ).changes
    )
      throw issue("Indexing batch is no longer current.");
  };
  function cleanupScope(input,oldBatchId) {
    const scope=typeof input==='string'?{documents:[input],batch:oldBatchId}:input??{batch:oldBatchId};
    if(scope.documents!==undefined && (!Array.isArray(scope.documents)||!scope.documents.length||scope.documents.length>500||scope.documents.some(id=>typeof id!=='string'||!id)||new Set(scope.documents).size!==scope.documents.length))throw issue('Select distinct document identifiers for cleanup.',400);
    if(scope.strategy!==undefined&&!Object.hasOwn(collections,scope.strategy))throw issue('Unknown chunk strategy.',400);
    return scope;
  }
  const inCleanupScope=(row,scope)=>(!scope.documents||scope.documents.includes(row.document_id))&&(!scope.strategy||scope.strategy===row.strategy)&&(!scope.batch||scope.batch===row.batch_id)&&(!scope.collection||scope.collection===row.collection);
  async function performCleanup(scope) {
    // Prepare ALL groups atomically. No vector-store operation can precede this commit.
    const prepared=tx(()=>{
      const retiring=jobs().filter(j=>j.cleanup && inCleanupScope(j,scope));
      for(const j of retiring) {
        if(j.owner)throw issue('Wait for the active index operation before cleanup.');
        rememberVectorPoints(db,j,manifest(j.id).map(m=>m.point));
        invalidateVectorReceipts(db,j.id,manifest(j.id).map(m=>m.point));
        sql("UPDATE kb_index_jobs SET status='Outdated',expected=0,verified=0,uploaded=0 WHERE id=?").run(j.id);
      }
      const filters=[],parameters=[];
      if(scope.documents){filters.push('document_id IN ('+scope.documents.map(()=>'?').join(',')+')');parameters.push(...scope.documents);}
      if(scope.strategy){filters.push('strategy=?');parameters.push(scope.strategy);}
      if(scope.batch){filters.push('batch_id=?');parameters.push(scope.batch);}
      const records=sql('SELECT * FROM kb_vector_cleanup'+(filters.length?' WHERE '+filters.join(' AND '):'')+' ORDER BY collection,point').all(...parameters);
      const grouped=new Map(),owned=new Map();
      for(const row of records) {
        if(options.enforceChunkApproval && protectedVector(db,row))continue;
        const batch=sql('SELECT active FROM knowledge_batches WHERE batch_id=?').get(row.batch_id);
        if(!options.enforceChunkApproval && batch?.active)continue;
        const profile=selectModel(row.model);
        if(profile.dimensions!==row.dimensions || row.collection!==collectionForEmbedding(row.strategy,profile))throw issue('Cleanup embedding space is inconsistent. Review before deletion.');
        const job=sql('SELECT * FROM kb_index_jobs WHERE batch_id=? AND model=?').get(row.batch_id,row.model);
        if(batch?.active && !job)throw issue('An active cleanup receipt has no index job. Review before cleanup.');
        if(job && ['document_id','batch_id','strategy','source_hash','collection','model','dimensions'].some(k=>job[k]!==row[k]))throw issue('Cleanup ownership is inconsistent. Review before deletion.');
        const key=JSON.stringify([row.collection,row.document_id,row.batch_id,row.strategy,row.source_hash,row.model,row.dimensions]);
        if(!grouped.has(key))grouped.set(key,{...row,job,ids:[],done:false});
        grouped.get(key).ids.push(row.point);
      }
      const groups=[...grouped.values()];
      for(const j of [...retiring,...groups.map(g=>g.job).filter(Boolean)])if(!owned.has(j.id)) {
        if(sql('UPDATE kb_index_jobs SET owner=? WHERE id=? AND owner IS NULL').run(process.pid,j.id).changes!==1)throw issue('Index operation is busy.');
        owned.set(j.id,j);
      }
      for(const group of groups) {
        if(group.job) {
          invalidateVectorReceipts(db,group.job.id,group.ids);
          if(options.enforceChunkApproval && !group.job.cleanup)refreshIndexAccounting(db,group.job.id,'Vector cleanup is pending. Retry explicitly if interrupted.');
        }
        const mark=sql('UPDATE kb_vector_cleanup SET error=? WHERE collection=? AND point=?');
        for(const point of group.ids)mark.run('Vector cleanup is pending. Retry explicitly if interrupted.',group.collection,point);
      }
      const retired=retiring.map(j=>({...j,identities:manifest(j.id).map(m=>m.identity),replacements:sql('SELECT new_batch FROM kb_regeneration_cleanup WHERE job=?').all(j.id).map(r=>r.new_batch)}));
      return {groups,owned,retired,retained:records.length};
    });
    const assertGroup=group=>{
      if(group.job && state(group.job.id)?.owner!==process.pid)throw issue('Cleanup ownership changed. Retry with the current scope.');
      if(options.enforceChunkApproval && group.ids.some(point=>protectedVector(db,{...group,point})))throw issue('Approval changed during cleanup. Reconcile the approved points explicitly.');
    };
    const finish=error=>tx(()=>{
      const update=sql('UPDATE kb_vector_cleanup SET error=? WHERE collection=? AND point=?');
      for(const group of prepared.groups)if(!group.done)for(const point of group.ids)update.run(error,group.collection,point);
      for(const [id,j] of prepared.owned) {
        if(state(id)?.owner!==process.pid)throw issue('Cleanup ownership changed before finalization.');
        const complete=prepared.groups.filter(g=>g.job?.id===id).every(g=>g.done);
        if(options.enforceChunkApproval && !j.cleanup)refreshIndexAccounting(db,id,complete?null:error);
        if(j.cleanup)sql('UPDATE kb_index_jobs SET error=? WHERE id=?').run(complete?null:error,id);
        if(!j.cleanup || !complete)sql('UPDATE kb_index_jobs SET owner=NULL WHERE id=? AND owner=?').run(id,process.pid);
      }
      for(const j of prepared.retired)if(prepared.groups.filter(g=>g.job?.id===j.id).every(g=>g.done)) {
        sql('DELETE FROM kb_index_jobs WHERE id=? AND owner=? AND cleanup=1').run(j.id,process.pid);
        const remove=sql('DELETE FROM kb_embedding_cache WHERE identity=? AND NOT EXISTS(SELECT 1 FROM kb_index_manifest m WHERE m.identity=kb_embedding_cache.identity) AND NOT EXISTS(SELECT 1 FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id) WHERE b.active=1 AND c.content_hash=substr(kb_embedding_cache.identity,-64))');
        for(const key of j.identities)remove.run(key);
        for(const batch of j.replacements)sql("UPDATE knowledge_batches SET error=NULL WHERE batch_id=? AND error='Vector cleanup pending. Retry cleanup if this persists.' AND NOT EXISTS(SELECT 1 FROM kb_regeneration_cleanup WHERE new_batch=?)").run(batch,batch);
      }
    });
    const operation='cleanup:'+randomUUID();
    try {
      const adapter=prepared.groups.length?getStore():null,contracts=new Set();
      for(const group of prepared.groups) {
        assertGroup(group);
        const contract=JSON.stringify([group.collection,group.model,group.dimensions]);
        if(!contracts.has(contract)){await adapter.collection(group.collection,selectModel(group.model));contracts.add(contract);}
        assertGroup(group);
        await adapter.removeOwned(group.collection,group.ids,{document_id:group.document_id,batch_id:group.batch_id,chunking_strategy:group.strategy,source_hash:group.source_hash,embedding_model:group.model});
        tx(()=>{
          assertGroup(group);
          const update=sql('UPDATE kb_vector_cleanup SET checked_at=?,error=NULL WHERE collection=? AND point=?');
          const remove=group.job && sql('DELETE FROM kb_index_manifest WHERE job=? AND point=? AND verified=0');
          for(const point of group.ids){update.run(now(),group.collection,point);remove?.run(group.job.id,point);}
        });
        group.done=true;
      }
      const finalize=()=>finish(null);finalizations.set(operation,finalize);finalize();finalizations.delete(operation);
      return {complete:true,checked:prepared.groups.reduce((n,g)=>n+g.ids.length,0),retained:prepared.retained};
    } catch(error) {
      const message=error instanceof DocumentProblem?error.message:'Recorded vector cleanup failed. Retry the same scope.';
      const finalize=()=>finish(message);finalizations.set(operation,finalize);
      try{finalize();finalizations.delete(operation);}catch{throw issue('SQLite cleanup finalization is pending. Restore writability and retry cleanup.',503);}
      throw error instanceof DocumentProblem?error:issue(message,503);
    }
  }
  async function cleanup(input,oldBatchId,collection) {
    if(closed)throw issue('Backend is shutting down.');
    if(activeCleanup || activeReconciliation)throw issue('Wait for the active vector operation before cleanup.');
    recoverFinalizations();
    activeCleanup=performCleanup({...cleanupScope(input,oldBatchId),collection});
    try{return await activeCleanup;}finally{activeCleanup=null;}
  }
  chunks.onRetire?.(async oldBatchId => cleanup(undefined,oldBatchId));
  running = running.then(async () => {
    const pending = sql('SELECT DISTINCT j.batch_id FROM kb_index_jobs j JOIN kb_regeneration_cleanup r ON r.job=j.id').all();
    for (const row of pending) { try { await cleanup(undefined,row.batch_id); } catch { /* The durable marker remains available for manual retry. */ } }
  });
  async function execute(id) {
    const j = state(id);
    if (!j?.owner) return;
    const p = selectModel(j.model),
      start = performance.now();
    try {
      const b = chunks.approvedBatch(j.batch_id),
        adapter = getStore();
      if (j.collection !== collectionForEmbedding(j.strategy,p) || j.dimensions !== p.dimensions)
        throw issue("Index job embedding profile is incompatible.");
      await adapter.collection(j.collection, p, canInitializeCollection(j.collection,p));
      setStage(id, "Generating Embeddings");
      await generateMissing(b, p, j, () => chunks.approvedBatch(j.batch_id));
      setStage(id, "Uploading Vectors");
      const points = b.chunks.map((c) => ({
        id: c.chunk_id,
        payload: pointPayload(c, b, p, j.created_at),
      }));
      let uploaded = 0;
      for (const page of splitPages(points)) {
        chunks.approvedBatch(j.batch_id);
        const existing = await adapter.get(
          j.collection,
          page.map((x) => x.id),
        );
        const expected = new Map(page.map((x) => [x.id, x.payload]));
        if (
          existing.some((x) => {
            const e = expected.get(x.id);
            return (
              !e ||
              !samePayload(
                {
                  document_id: e.document_id,
                  batch_id: e.batch_id,
                  content_hash: e.content_hash,
                  source_hash: e.source_hash,
                  embedding_model: p.model,
                },
                x.payload,
              )
            );
          })
        )
          throw issue(
            "An existing point has incompatible ownership or model. Review before indexing.",
          );
        const vectors = page.map((point) => {
          const bytes = sql(
            "SELECT vector FROM kb_embedding_cache WHERE identity=?",
          ).get(identity(p, point.payload.content_hash)).vector;
          return {
            ...point,
            vector: Array.from(new Float32Array(Uint8Array.from(bytes).buffer)),
          };
        });
        tx(()=>rememberVectorPoints(db,j,page.map(point=>point.id)));
        await adapter.put(j.collection, vectors);
        uploaded += page.length;
        sql("UPDATE kb_index_jobs SET uploaded=? WHERE id=?").run(uploaded, id);
      }
      setStage(id, "Verifying Index");
      await adapter.verify(j.collection, points, p, b.batch_id);
      tx(() => {
        chunks.approvedBatch(j.batch_id);
        sql('UPDATE kb_index_manifest SET verified=1 WHERE job=?').run(id);
        sql(
          "UPDATE kb_index_jobs SET status='Indexed',verified=expected,indexed_at=?,error=NULL,owner=NULL WHERE id=?",
        ).run(now(), id);
        sql(
          "UPDATE kb_index_jobs SET cleanup=1 WHERE document_id=? AND strategy=? AND collection=? AND status='Outdated' AND id<>?",
        ).run(b.document_id, b.strategy, j.collection, id);
      });
      try {
        await cleanup({documents:[j.document_id],strategy:j.strategy},undefined,j.collection);
      } catch {
        sql("UPDATE kb_index_jobs SET error=? WHERE id=?").run(
          "Replacement verified. Superseded point cleanup is pending.",
          id,
        );
      }
    } catch (e) {
      if (sql("SELECT 1 FROM kb_embedding_dispatch WHERE job=?").get(id)) {
        sql("UPDATE kb_index_jobs SET unknown_usage=1 WHERE id=?").run(id);
        sql("DELETE FROM kb_embedding_dispatch WHERE job=?").run(id);
      }
      const row = state(id);
      if (row?.owner)
        sql(
          "UPDATE kb_index_jobs SET status=?,verified=(SELECT count(*) FROM kb_index_manifest WHERE job=? AND verified=1),error=?,owner=NULL WHERE id=?",
        ).run(
          ["Uploading Vectors", "Verifying Index"].includes(row.status) ||
            row.uploaded
            ? "Partially Indexed"
            : "Failed",
          id,
          e instanceof DocumentProblem
            ? e.message
            : "Indexing interrupted. Reconcile or confirm a retry.",
          id,
        );
    } finally {
      sql("UPDATE kb_index_jobs SET duration_ms=duration_ms+? WHERE id=?").run(
        Math.round(performance.now() - start),
        id,
      );
    }
  }
  function confirm(ticket, configuredModel) {
    if (closed) throw issue("Backend is shutting down.");
    const q = quotes.get(ticket);
    quotes.delete(ticket);
    if (!q || q.expires < Date.now())
      throw issue("Estimate expired. Review a fresh estimate.");
    const { strategy, model } = q.details;
    if (configuredModel !== undefined && model !== configuredModel)
      throw issue("The embedding assignment changed. Review a fresh estimate.", 409);
    if (!currentChecks()[model] || q.revision !== providerRevision(model))
      throw issue("Embedding provider verification has changed. Review a fresh estimate.");
    const ids = tx(() => {
      const fresh = plan(strategy, q.ids, model);
      if (sql('SELECT 1 FROM kb_single_embedding_lock LIMIT 1').get() || sql("SELECT 1 FROM kb_embedding_batch_job WHERE status='Running' LIMIT 1").get()) throw issue('Wait for embedding generation to finish.');
      if (jobs().some((j) => q.ids.includes(j.batch_id) && j.owner))
        throw issue("Indexing already in progress.");
      if (fresh.tokens > q.details.tokens)
        throw issue("Estimate increased. Review the updated cost.");
      const quotedContent = new Set();
      return selected(strategy, q.ids)
        .map((b) => {
          let j = sql(
            "SELECT * FROM kb_index_jobs WHERE batch_id=? AND model=?",
          ).get(b.batch_id, model);
          if(j && options.enforceChunkApproval){
            const current=new Map(b.chunks.map(c=>[c.chunk_id,identity(selectModel(model),c.content_hash)])),saved=manifest(j.id);
            const valid=saved.filter(m=>current.get(m.point)===m.identity).length;
            if(valid!==current.size || (j.status!=='Indexed' && saved.length!==current.size))
              throw issue('Chunk approval changed since the index job was created. Reconcile the index before retrying.');
          }
          if (j?.status === "Indexed" && (!options.enforceChunkApproval || b.chunks.every(c=>manifest(j.id).some(m=>m.point===c.chunk_id && m.verified===1)))) return null;
          if (!j) {
            const id = randomUUID();
            sql(
              "INSERT INTO kb_index_jobs(id,batch_id,document_id,strategy,model,dimensions,collection,source_hash,status,expected,rate,created_at,owner) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ).run(
              id,
              b.batch_id,
              b.document_id,
              strategy,
              model,
              fresh.dimensions,
              fresh.collection,
              b.source_hash,
              "Ready for Indexing",
              b.chunks.length,
              embeddingProfile(model).rate,
              now(),
              process.pid,
            );
            j = state(id);
            const add = sql("INSERT INTO kb_index_manifest(job,point,identity) VALUES(?,?,?)");
            for (const c of b.chunks)
              add.run(
                id,
                c.chunk_id,
                identity(selectModel(model), c.content_hash),
              );
          } else
            sql(
              "UPDATE kb_index_jobs SET status='Ready for Indexing',error=NULL,owner=? WHERE id=?",
            ).run(process.pid, j.id);
          let estimated = 0;
          for (const c of b.chunks) {
            const key = identity(selectModel(model), c.content_hash);
            if (!quotedContent.has(key) && !cached(key)) {
              estimated += inputTokens(c.text);
              quotedContent.add(key);
            }
          }
          sql("INSERT OR REPLACE INTO kb_index_estimates VALUES(?,?,?)").run(
            j.id,
            estimated,
            now(),
          );
          return j.id;
        })
        .filter(Boolean);
    });
    for (const id of ids) running = running.then(() => execute(id));
    return { jobs: ids };
  }
  async function reconcile(scope = {}) {
    if(closed) throw issue('Backend is shutting down.');
    if(activeReconciliation || activeCleanup) throw issue('Index reconciliation is already in progress.');
    recoverFinalizations();
    if(sql('SELECT 1 FROM kb_single_embedding_lock LIMIT 1').get()||sql("SELECT 1 FROM kb_embedding_batch_job WHERE status='Running' LIMIT 1").get())throw issue('Wait for explicit embedding operations before reconciliation.');
    if(scope.documents !== undefined && (!Array.isArray(scope.documents) || !scope.documents.length || scope.documents.length>500 || new Set(scope.documents).size!==scope.documents.length || scope.documents.some(id=>typeof id!=='string')))
      throw issue('Select distinct document identifiers for reconciliation.',400);
    if(scope.strategy !== undefined && !Object.hasOwn(collections,scope.strategy)) throw issue('Unknown chunk strategy.',400);
    if (approvalSync?.status().pending) throw issue("Wait for approval synchronization before verifying indexes.");
    if (jobs().some((j) => j.owner))
      throw issue("Wait for indexing to finish before verifying indexes.");
    const selectedJobs=jobs().filter(j=>!j.owner && !j.cleanup && j.status!=='Outdated' &&
      (!scope.documents || scope.documents.includes(j.document_id)) && (!scope.strategy || scope.strategy===j.strategy));
    if(options.enforceChunkApproval) {
      activeReconciliation=(async()=>{
        const results=[];
        for(const j of selectedJobs) results.push(await reconcileIndexJob({db,chunks,getStore,pointPayload,finalizations},j.id));
        return {checked:true,complete:results.every(r=>r.complete),results};
      })();
      try {return await activeReconciliation;} finally {activeReconciliation=null;}
    }
    for (const j of selectedJobs) {
      let b;
      try {
        b = chunks.approvedBatch(j.batch_id);
      } catch {
        continue;
      }
      const adapter = getStore(),
        p = selectModel(j.model);
      try {
        await adapter.collection(j.collection, p);
      } catch (e) {
        if (e.status === 409)
          sql(
            "UPDATE kb_index_jobs SET status='Outdated',verified=0,error=? WHERE id=? AND owner IS NULL",
          ).run(
            "Collection contract is missing or incompatible. Explicit migration or reindexing required.",
            j.id,
          );
        throw e;
      }
      try {
        await adapter.verify(
          j.collection,
          b.chunks.map((c) => ({
            id: c.chunk_id,
            payload: pointPayload(c, b, p, j.created_at),
          })),
          p,
          b.batch_id,
        );
      } catch (e) {
        if (e.status === 409)
          sql(
            "UPDATE kb_index_jobs SET status='Partially Indexed',verified=0,error=? WHERE id=? AND owner IS NULL AND status<>'Outdated'",
          ).run("Point verification failed. Review and confirm repair.", j.id);
        else throw e;
        continue;
      }
      tx(() => {
        chunks.approvedBatch(j.batch_id);
        sql('UPDATE kb_index_manifest SET verified=1 WHERE job=?').run(j.id);
        sql(
          "UPDATE kb_index_jobs SET status='Indexed',verified=expected,uploaded=expected,indexed_at=coalesce(indexed_at,?),error=NULL WHERE id=? AND owner IS NULL AND status<>'Outdated'",
        ).run(now(), j.id);
        sql(
          "UPDATE kb_index_jobs SET cleanup=1 WHERE document_id=? AND strategy=? AND status='Outdated'",
        ).run(j.document_id, j.strategy);
      });
    }
    return { checked: true };
  }
  const jobStatus = id => {
    const j=sql('SELECT id,batch_id,model,status,created_at,updated_at,started_at,tokens,unknown_usage,elapsed_ms FROM kb_embedding_batch_job WHERE id=?').get(id);
    if(!j) throw issue('Embedding job not found.',404);
    const items=sql('SELECT chunk_id,status,error FROM kb_embedding_batch_item WHERE job=? ORDER BY position').all(id);
    const count=s=>items.filter(i=>i.status===s).length, processed=items.filter(i=>!['Pending','Processing','Interrupted'].includes(i.status)).length;
    return {...j,elapsed_ms:j.elapsed_ms+(j.status==='Running'&&j.started_at?Math.max(0,Date.now()-Date.parse(j.started_at)):0),items,total:items.length,processed,generated:count('Generated'),reused:count('Reused'),failed:count('Failed'),skipped:count('Skipped'),remaining:items.length-processed,tokens:j.unknown_usage?null:j.tokens,cost:j.unknown_usage?null:estimatedEmbeddingCost(j.tokens,j.model)};
  };
  const batchIds = batchId => {
    if(!sql("SELECT 1 FROM knowledge_batches b JOIN knowledge_documents d USING(document_id) WHERE b.batch_id=? AND b.active=1 AND b.integrity='Passed' AND d.processing_status='Ready'").get(batchId)) throw issue('Current batch unavailable. Refresh the list.',404);
    return sql('SELECT chunk_id,content_hash,payload FROM knowledge_chunks WHERE batch_id=? ORDER BY chunk_index').all(batchId);
  };
  const checkBatchEmbeddingApproval = (batchId, chunkId) => {
    if (!options.enforceChunkApproval) return;
    const row=sql(`SELECT a.state FROM knowledge_chunks c LEFT JOIN knowledge_chunk_approval a USING(chunk_id)
      JOIN knowledge_batches b USING(batch_id) WHERE c.chunk_id=? AND c.batch_id=? AND b.active=1`).get(chunkId,batchId);
    if (!row || !['APPROVED','PENDING_APPROVAL'].includes(row.state)) {
      const error=issue('Chunk is excluded or approval state is unavailable.');error.skipEmbedding=true;throw error;
    }
  };
  async function batchPlan(batchId,model) {
    selectModel(model);const rows=batchIds(batchId);if(!rows.length)throw issue('No chunks available.',400);
    let available=0,missing=0,unknown=0,invalid=0,tokens=0,skipped=0;const hashes=new Set();
    for(let i=0;i<rows.length;i+=50){const page=rows.slice(i,i+50).filter(r=>{try{checkBatchEmbeddingApproval(batchId,r.chunk_id);return true}catch(e){if(!e.skipEmbedding)throw e;skipped++;return false}});if(!page.length)continue;const statuses=await service.inspectEmbeddings(batchId,page.map(r=>r.chunk_id),model);
      for(const r of page){const v=statuses[r.chunk_id];if(v.status==='available')available++;else if(v.status==='invalid')invalid++;else if(v.status==='unknown')unknown++;else {missing++;if(!hashes.has(r.content_hash)){hashes.add(r.content_hash);tokens+=v.estimatedTokens}}}}
    return {total:rows.length,available,missing,unknown,invalid,...(options.enforceChunkApproval?{skipped}:{}),uniqueMissing:hashes.size,tokens,cost:estimatedEmbeddingCost(tokens,model)};
  }
  async function runEmbeddingBatch(id) {
    const started=performance.now(),job=sql('SELECT * FROM kb_embedding_batch_job WHERE id=?').get(id);
    try {
      for(const item of sql("SELECT chunk_id,content_hash FROM kb_embedding_batch_item WHERE job=? AND status='Pending' ORDER BY position").all(id)){
        if(closed)break;
        sql("UPDATE kb_embedding_batch_item SET status='Processing',error=NULL WHERE job=? AND chunk_id=?").run(id,item.chunk_id);
        try {
          const current=sql('SELECT content_hash FROM knowledge_chunks WHERE batch_id=? AND chunk_id=?').get(job.batch_id,item.chunk_id);
          if(!current||!item.content_hash||current.content_hash!==item.content_hash)throw issue('Chunk changed since batch confirmation.');
          checkBatchEmbeddingApproval(job.batch_id,item.chunk_id);
          const check=(await service.inspectEmbeddings(job.batch_id,[item.chunk_id],job.model))[item.chunk_id];
          if(check.status==='unknown'){sql("UPDATE kb_embedding_batch_item SET status='Skipped',error=? WHERE job=? AND chunk_id=?").run('Availability is unknown.',id,item.chunk_id);continue}
          let result;
          for(let retry=0;;retry++)try{result=await service.generateEmbedding(job.batch_id,item.chunk_id,job.model,id);break}catch(e){if(e.status!==429||retry>=2)throw e;await new Promise(r=>setTimeout(r,250*2**retry))}
          tx(()=>{sql('UPDATE kb_embedding_batch_item SET status=?,error=NULL WHERE job=? AND chunk_id=?').run(result.reused?'Reused':'Generated',id,item.chunk_id);sql('UPDATE kb_embedding_batch_job SET tokens=tokens+?,unknown_usage=max(unknown_usage,?),updated_at=? WHERE id=?').run(result.tokens??0,Number(result.tokens===null),now(),id)});
        }catch(e){tx(()=>{sql("UPDATE kb_embedding_batch_item SET status=?,error=? WHERE job=? AND chunk_id=?").run(e.skipEmbedding?'Skipped':'Failed',e instanceof DocumentProblem?e.message:'Embedding request failed. Retry explicitly.',id,item.chunk_id);sql('UPDATE kb_embedding_batch_job SET unknown_usage=1,updated_at=? WHERE id=?').run(now(),id)})}
      }
    } finally {
      tx(()=>{const pending=sql("SELECT 1 FROM kb_embedding_batch_item WHERE job=? AND status IN ('Pending','Processing') LIMIT 1").get(id);if(pending)sql("UPDATE kb_embedding_batch_item SET status='Interrupted',error='Interrupted; confirm retry before resuming.' WHERE job=? AND status IN ('Pending','Processing')").run(id);sql('UPDATE kb_embedding_batch_job SET status=?,owner=NULL,updated_at=?,elapsed_ms=elapsed_ms+? WHERE id=?').run(pending?'Interrupted':sql("SELECT 1 FROM kb_embedding_batch_item WHERE job=? AND status IN ('Failed','Skipped') LIMIT 1").get(id)?'Partial':'Completed',now(),Math.round(performance.now()-started),id)});
    }
  }
  function launchEmbeddingBatch(id) {const task=runEmbeddingBatch(id);batchWorkers.add(task);void task.then(()=>batchWorkers.delete(task),()=>batchWorkers.delete(task));}
  const service = {
    verify,
    async inspectEmbeddings(batchId, chunkIds, model, includeVector = false) {
      const p = selectModel(model);
      if (!Array.isArray(chunkIds) || !chunkIds.length || chunkIds.length > 50 || new Set(chunkIds).size !== chunkIds.length || chunkIds.some(id => typeof id !== 'string'))
        throw issue('Select up to 50 distinct chunks.', 400);
      const read = sql(`SELECT c.payload,c.content_hash AS stored_hash,b.source_hash,b.strategy,b.document_id FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
        JOIN knowledge_documents d USING(document_id) WHERE c.chunk_id=? AND c.batch_id=? AND b.active=1 AND b.integrity='Passed' AND d.processing_status='Ready'`);
      const results = {}, pending = [];
      for (const id of chunkIds) {
        const row = read.get(id,batchId);
        if (!row) throw issue('Current chunk unavailable. Refresh the list.',404);
        const c = JSON.parse(row.payload);
        if (c.content_hash !== sha(c.text) || c.content_hash !== row.stored_hash || c.chunk_id !== id || c.batch_id !== batchId || c.document_id !== row.document_id || c.chunking_strategy !== row.strategy)
          throw issue('Chunk identity or content hash mismatch.');
        const entry = sql('SELECT vector FROM kb_embedding_cache WHERE identity=?').get(identity(p,c.content_hash));
        if (entry) {
          const bytes = Uint8Array.from(entry.vector);
          const vector = bytes.byteLength === p.dimensions * 4 ? Array.from(new Float32Array(bytes.buffer)) : [];
          if (!vectorValid(vector,p.dimensions)) { results[id]={status:'invalid',message:'Cached embedding is invalid. Explicit repair is required.',model:p.model,dimensions:p.dimensions,estimatedTokens:inputTokens(c.text),estimatedCost:estimatedEmbeddingCost(inputTokens(c.text),model)}; continue; }
          results[id]={status:'available',provider:p.provider,model:p.model,dimensions:p.dimensions,source:'cache',...(includeVector?{vector}:{})};
        } else pending.push({id,c,row});
      }
      if (pending.length) {
        try {
          const strategy = pending[0].row.strategy;
          if (!Object.hasOwn(collections,strategy)) throw issue('Unknown chunk strategy.');
          const adapter = getStore(), collection = collectionForEmbedding(strategy,p);
          const contract = await adapter.collection(collection,p,false,canInitializeCollection(collection,p));
          const records = contract === null ? [] : await adapter.get(collection,pending.map(x=>x.id),true);
          const byId = new Map(records.map(record=>[record.id,record]));
          for (const {id,c,row} of pending) {
            const current=read.get(id,batchId);
            if (!current || current.payload !== row.payload || current.stored_hash !== row.stored_hash || current.source_hash !== row.source_hash) throw issue('Chunk changed during inspection. Refresh the list.');
            const record=byId.get(id);
            if (!record) {const tokens=inputTokens(c.text);results[id]={status:'missing',estimatedTokens:tokens,estimatedCost:estimatedEmbeddingCost(tokens,model)};continue;}
            const expected={chunk_id:id,document_id:c.document_id,batch_id:batchId,chunking_strategy:strategy,content_hash:c.content_hash,source_hash:row.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions};
            if (!samePayload(expected,record.payload) || !vectorValid(record.vector,p.dimensions)) {results[id]={status:'unknown',message:'The indexed vector is incompatible or its identity could not be verified.'};continue;}
            results[id]={status:'available',provider:p.provider,model:p.model,dimensions:p.dimensions,source:'index',...(includeVector?{vector:record.vector}:{})};
          }
        } catch {
          for (const {id} of pending) results[id]={status:'unknown',message:'The vector store could not be verified. Check the connection and model.'};
        }
      }
      return results;
    },
    inspectEmbedding(batchId, chunkId, model) {
      const p = selectModel(model);
      const row = sql(`SELECT c.payload FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
        JOIN knowledge_documents d USING(document_id)
        WHERE c.chunk_id=? AND c.batch_id=? AND b.active=1 AND b.integrity='Passed' AND d.processing_status='Ready'`).get(chunkId, batchId);
      if (!row) throw issue("Current chunk unavailable. Refresh the list.", 404);
      const c = JSON.parse(row.payload);
      if (c.content_hash !== sha(c.text)) throw issue("Chunk content hash mismatch.");
      const cachedVector = sql("SELECT vector FROM kb_embedding_cache WHERE identity=?").get(identity(p,c.content_hash));
      // A missing cache entry does not establish that Qdrant has no vector.
      if (!cachedVector) return { cached:false, model:p.model, provider:p.provider, dimensions:p.dimensions };
      const bytes = Uint8Array.from(cachedVector.vector);
      if (bytes.byteLength !== p.dimensions * 4) throw issue("Cached embedding is invalid.");
      const vector = Array.from(new Float32Array(bytes.buffer));
      if (!vectorValid(vector,p.dimensions)) throw issue("Cached embedding is invalid.");
      return {cached:true,model:p.model,provider:p.provider,dimensions:p.dimensions,vector};
    },
    async generateEmbedding(batchId, chunkId, model, batchJobId, repairInvalid=false) {
      if (closed) throw issue('Backend is shutting down.');
      recoverFinalizations();
      const p=selectModel(model);
      const read=sql(`SELECT c.payload,c.content_hash AS stored_hash,b.source_hash,b.strategy,b.document_id FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
        JOIN knowledge_documents d USING(document_id) WHERE c.chunk_id=? AND c.batch_id=? AND b.active=1 AND b.integrity='Passed' AND d.processing_status='Ready'`);
      const original=read.get(chunkId,batchId);
      if (!original) throw issue('Current chunk unavailable. Refresh the list.',404);
      const c=JSON.parse(original.payload);
      if (c.content_hash!==sha(c.text)||c.content_hash!==original.stored_hash||c.chunk_id!==chunkId||c.batch_id!==batchId||c.document_id!==original.document_id||c.chunking_strategy!==original.strategy) throw issue('Chunk identity or content hash mismatch.');
      const key=identity(p,c.content_hash), revision=providerRevision(model);
      const priorCache=sql('SELECT vector FROM kb_embedding_cache WHERE identity=?').get(key)?.vector;
      tx(()=>{
        if(sql('SELECT 1 FROM kb_index_jobs WHERE owner IS NOT NULL LIMIT 1').get()) throw issue('Wait for indexing to finish before generating an embedding.');
        const activeBatch=sql("SELECT id FROM kb_embedding_batch_job WHERE status='Running' LIMIT 1").get();
        if(activeBatch&&activeBatch.id!==batchJobId)throw issue('A batch embedding job is already running for this document and strategy.');
        if(sql('SELECT 1 FROM kb_single_embedding_lock WHERE identity=?').get(key)) throw issue('Embedding generation is already in progress.');
        sql('INSERT INTO kb_single_embedding_lock VALUES(?,?)').run(key,process.pid);
      });
      try {
        const status=(await service.inspectEmbeddings(batchId,[chunkId],model,true))[chunkId];
        if(batchJobId) checkBatchEmbeddingApproval(batchId,chunkId);
        if(repairInvalid) {
          if(status.status!=='invalid')throw issue('Only an invalid cached embedding can be repaired. Refresh its availability.');
          checkBatchEmbeddingApproval(batchId,chunkId);
        } else {
          if (status.status==='available') { if(approvalSync) tx(()=>approvalSync.enqueueApproved(chunkId)); return {...status,reused:true,tokens:0,cost:0}; }
          if(status.status==='invalid')throw issue('Explicit invalid-cache repair confirmation is required.');
          if (status.status!=='missing') throw issue('Embedding availability is unknown. Verify the vector store and retry.');
        }
        embeddingGroups([{tokens:inputTokens(c.text)}]);
        if(batchJobId) checkBatchEmbeddingApproval(batchId,chunkId);
        const r=await provider.embedBatch(p,[c.text]);
        if (revision!==providerRevision(model) || r.model!==p.model || !Array.isArray(r.vectors) || r.vectors.length!==1 || !vectorValid(r.vectors[0],p.dimensions)) throw issue('Embedding response or provider configuration changed; no vector was saved.');
        const packed=Float32Array.from(r.vectors[0]);
        if (!vectorValid(Array.from(packed),p.dimensions)) throw issue('Embedding cannot be represented as a valid Float32 vector.');
        tx(()=>{
          if(batchJobId) checkBatchEmbeddingApproval(batchId,chunkId);
          const current=read.get(chunkId,batchId);
          if(!current||current.payload!==original.payload||current.stored_hash!==original.stored_hash||current.source_hash!==original.source_hash) throw issue('Chunk changed during generation; no vector was saved.');
          if(repairInvalid) {
            checkBatchEmbeddingApproval(batchId,chunkId);
            if(sql('UPDATE kb_embedding_cache SET vector=? WHERE identity=? AND vector=?').run(Buffer.from(packed.buffer),key,priorCache).changes!==1)throw issue('Cached embedding changed during repair. No replacement was saved.');
          } else sql('INSERT OR IGNORE INTO kb_embedding_cache VALUES(?,?)').run(key,Buffer.from(packed.buffer));
          approvalSync?.enqueueApproved(chunkId);
        });
        return {...(await service.inspectEmbeddings(batchId,[chunkId],model,true))[chunkId],reused:false,tokens:r.tokens??null,cost:estimatedEmbeddingCost(r.tokens??null,model),durationMs:r.durationMs??null};
      } finally { sql('DELETE FROM kb_single_embedding_lock WHERE identity=? AND owner=?').run(key,process.pid); }
    },
    repairEmbedding:(batch,chunk,model)=>service.generateEmbedding(batch,chunk,model,undefined,true),
    batchPlan,
    embeddingBatchStatus(batchId,model) {selectModel(model);const j=sql('SELECT id FROM kb_embedding_batch_job WHERE batch_id=? AND model=? ORDER BY rowid DESC LIMIT 1').get(batchId,model);return j?jobStatus(j.id):null;},
    startEmbeddingBatch(batchId,model,retryJob) {
      if(closed)throw issue('Backend is shutting down.');selectModel(model);const rows=batchIds(batchId);let id;
      tx(()=>{
        if(sql("SELECT 1 FROM kb_embedding_batch_job WHERE status='Running' LIMIT 1").get())throw issue('Embedding generation is already running.');
        if(sql('SELECT 1 FROM kb_single_embedding_lock LIMIT 1').get()||sql('SELECT 1 FROM kb_index_jobs WHERE owner IS NOT NULL LIMIT 1').get())throw issue('Wait for the current embedding or indexing request to finish.');
        if(retryJob){const j=sql('SELECT * FROM kb_embedding_batch_job WHERE id=? AND batch_id=? AND model=?').get(retryJob,batchId,model);if(!j||!['Partial','Interrupted'].includes(j.status))throw issue('No failed or interrupted job to retry.');id=j.id;sql("UPDATE kb_embedding_batch_item SET status='Pending',error=NULL WHERE job=? AND status IN ('Failed','Interrupted')").run(id);if(!sql("SELECT 1 FROM kb_embedding_batch_item WHERE job=? AND status='Pending'").get(id))throw issue('No failed chunks to retry.');sql("UPDATE kb_embedding_batch_job SET status='Running',owner=?,updated_at=?,started_at=? WHERE id=?").run(process.pid,now(),now(),id);
        }else{id=randomUUID();sql("INSERT INTO kb_embedding_batch_job(id,batch_id,model,status,created_at,updated_at,started_at,owner) VALUES(?,?,?,'Running',?,?,?,?)").run(id,batchId,model,now(),now(),now(),process.pid);const insert=sql("INSERT INTO kb_embedding_batch_item(job,chunk_id,position,status,error,content_hash) VALUES(?,?,?,'Pending',NULL,?)");rows.forEach((r,i)=>insert.run(id,r.chunk_id,i,r.content_hash));}
      });
      launchEmbeddingBatch(id);return jobStatus(id);
    },
    quote,
    plan,
    confirm,
    reconcile,
    cleanup,
    discover: providerId => provider.discover(true,providerId),
    async connection(strategy, model) {
      if (!Object.hasOwn(collections, strategy))
        throw issue("Unknown chunk strategy.");
      const profile = selectModel(model), name = collectionForEmbedding(strategy,profile);
      return await getStore().collection(name,profile,false,canInitializeCollection(name,profile)) ?? { name, status: "pending" };
    },
    status: () => ({
      checks: currentChecks(),
      sync: approvalSync ? approvalSync.status() : undefined,
      retiredCleanup: {retained:sql('SELECT count(*) n FROM kb_vector_cleanup').get().n,failed:sql('SELECT count(*) n FROM kb_vector_cleanup WHERE error IS NOT NULL').get().n},
      eligible: activeBatches(),
      jobs: jobs().map(({ owner, ...j }) => ({
        ...j,
        busy: Boolean(owner),
        tokens: j.unknown_usage ? null : j.tokens,
        cost: j.rate === 0 ? 0 : j.unknown_usage ? null : (j.tokens * j.rate) / 1e6,
        averageMs: j.requests ? j.request_ms / j.requests : null,
      })),
    }),
    beforeRemove(id) {
      if (approvalSync && sql('SELECT 1 FROM kb_approval_sync s JOIN knowledge_chunks c USING(chunk_id) JOIN knowledge_batches b USING(batch_id) WHERE b.document_id=? LIMIT 1').get(id))
        throw issue('Wait for vector synchronization before removing this document.');
      if (
        sql(
          "SELECT 1 FROM kb_index_jobs WHERE document_id=? AND (owner IS NOT NULL OR status IN " +
            ongoing + ")",
        ).get(id)
      )
        throw issue(
          "Wait for indexing to finish before removing this document.",
        );
    },
    ...retrievalIndex,
    activeBatches,
    ...(approvalEligibility ? {explorerBatch} : {}),
    idle: () => running,
    queueApprovalReconciliation: approvalSync ? () => approvalSync.queueReconciliation() : undefined,
    async close() {
      closed = true;
      await approvalSync?.close();
      await activeReconciliation?.catch(()=>{});
      await activeCleanup?.catch(()=>{});
      await running;
      await Promise.allSettled([...batchWorkers]);
    },
  };
  return service;
}
