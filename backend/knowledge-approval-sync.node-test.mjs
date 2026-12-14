import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { installApprovalSync, createApprovalSync } from './knowledge-approval-sync.mjs';
import { sha } from './knowledge-chunk-integrity.mjs';
import { collections } from '../shared/embedding-config.ts';
import { QdrantClient } from '@qdrant/js-client-rest';
import { QdrantVectorStore } from './knowledge-vector-store.mjs';
import { selectModel } from './knowledge-embeddings.mjs';
import { randomUUID } from 'node:crypto';

async function waitFor(predicate, timeout=3000) { const until=Date.now()+timeout; while(Date.now()<until) { if(await predicate()) return; await new Promise(r=>setTimeout(r,10)); } assert.fail('Timed out waiting for automatic convergence'); }

function fixture(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE knowledge_documents(document_id TEXT PRIMARY KEY,processing_status TEXT);
  CREATE TABLE knowledge_batches(batch_id TEXT PRIMARY KEY,document_id TEXT,strategy TEXT,source_hash TEXT,status TEXT,active INTEGER,integrity TEXT);
  CREATE TABLE knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT,content_hash TEXT,payload TEXT);
  CREATE TABLE knowledge_chunk_approval(chunk_id TEXT PRIMARY KEY,state TEXT,explicit INTEGER DEFAULT 0);
  CREATE TABLE kb_embedding_cache(identity TEXT PRIMARY KEY,vector BLOB);
  CREATE TABLE kb_index_jobs(id TEXT PRIMARY KEY,batch_id TEXT,document_id TEXT,strategy TEXT,source_hash TEXT,collection TEXT,model TEXT,dimensions INTEGER,status TEXT,verified INTEGER,expected INTEGER,uploaded INTEGER,cleanup INTEGER,owner INTEGER,created_at TEXT);
  CREATE TABLE kb_index_manifest(job TEXT,point TEXT,identity TEXT,PRIMARY KEY(job,point));
  INSERT INTO knowledge_documents VALUES('doc','Ready');
  INSERT INTO knowledge_batches VALUES('batch','doc','Fixed Size','source','Approved',1,'Passed');`);
  const text='Synthetic synchronization fixture',hash=sha(text),id='00000000-0000-4000-8000-000000000001',chunk={chunk_id:id,batch_id:'batch',document_id:'doc',chunking_strategy:'Fixed Size',content_hash:hash,text};
  db.prepare('INSERT INTO knowledge_chunks VALUES(?,?,?,?)').run(id,'batch',hash,JSON.stringify(chunk));
  db.prepare("INSERT INTO knowledge_chunk_approval VALUES(?,'APPROVED',1)").run(id);
  db.prepare("INSERT INTO kb_index_jobs VALUES('job','batch','doc','Fixed Size','source',?,'text-embedding-3-small',1536,'Indexed',1,1,1,0,NULL,'2026')").run(collections['Fixed Size']);
  const key=`openai/text-embedding-3-small/1536/${hash}`;
  db.prepare("INSERT INTO kb_index_manifest VALUES('job',?,?)").run(id,key);
  const payload={...chunk,source_hash:'source',embedding_provider:'openai',embedding_model:'text-embedding-3-small',embedding_dimensions:1536,indexed_at:'2026'};
  const points=new Map([[id,{id,payload,vector:Array(1536).fill(.01)}]]);
  const store={collection:async()=>{},get:async(_name,ids)=>ids.filter(id=>points.has(id)).map(id=>points.get(id)),put:async(_name,items)=>items.forEach(p=>points.set(p.id,p)),removeOwned:async(_name,ids)=>ids.forEach(id=>points.delete(id))};
  installApprovalSync(db);
  const sync=createApprovalSync(db,()=>store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}));
  return {db,id,key,points,store,sync};
}

test('transactional intent preserves a Qdrant-only embedding before exclusion and restores it without a provider call',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  installApprovalSync(f.db);
  f.db.exec('BEGIN IMMEDIATE');f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);f.db.exec('ROLLBACK');
  assert.equal(f.sync.status().pending,0);assert.equal(f.points.size,1);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  assert.equal(f.sync.status().pending,1);await f.sync.step();
  assert.equal(f.points.size,0);assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache WHERE identity=?').get(f.key).n,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_index_manifest').get().n,0);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);await f.sync.step();
  assert.equal(f.points.size,1);assert.equal(f.db.prepare('SELECT count(*) n FROM kb_index_manifest').get().n,1);
});

test('failed operations retain approval and durable intent for bounded retry',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='PENDING_APPROVAL' WHERE chunk_id=?").run(f.id);
  const original=f.store.get;f.store.get=async()=>{throw Error('Synthetic Qdrant outage');};await f.sync.step();
  assert.equal(f.db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(f.id).state,'PENDING_APPROVAL');
  assert.equal(f.sync.status().failed,1);assert.equal(f.points.size,1);
  f.store.get=original;f.db.exec('UPDATE kb_approval_sync SET retry_at=0');await f.sync.step();
  assert.equal(f.sync.status().pending,0);assert.equal(f.points.size,0);
});

test('orphaned in-flight ownership is recovered on restart',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  f.db.prepare('UPDATE kb_approval_sync SET owner=? WHERE chunk_id=?').run(2147483647,f.id);
  const restarted=createApprovalSync(f.db,()=>f.store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}));
  t.after(()=>restarted.close());assert.equal(f.db.prepare('SELECT owner FROM kb_approval_sync WHERE chunk_id=?').get(f.id).owner,null);
  await restarted.step();assert.equal(f.points.size,0);
});
test('excluded points from a partially indexed job are removed without promoting the job',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  f.db.exec("UPDATE kb_index_jobs SET status='Partially Indexed',verified=0");
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);await f.sync.step();
  assert.equal(f.points.size,0);assert.equal(f.db.prepare('SELECT status FROM kb_index_jobs').get().status,'Partially Indexed');
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache WHERE identity=?').get(f.key).n,1);
});
test('an approved chunk with no vector or physical point is not reported as indexed',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());f.points.clear();
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);
  await f.sync.step();
  assert.equal(f.points.size,0);assert.equal(f.db.prepare('SELECT count(*) n FROM kb_index_manifest').get().n,0);
});
test('explicit reconciliation preserves and removes an owned orphan point without an index job',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  f.db.exec('DELETE FROM kb_index_manifest; DELETE FROM kb_index_jobs');
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  f.sync.queueReconciliation();await f.sync.step();
  assert.equal(f.points.size,0);assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache WHERE identity=?').get(f.key).n,1);
});

test('a newer approval cannot be lost while a previous operation is in flight',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());let release,started;
  const gate=new Promise(resolve=>{release=resolve}),entered=new Promise(resolve=>{started=resolve});
  const original=f.store.get;let first=true;f.store.get=async(...args)=>{if(first){first=false;started();await gate;}return original(...args);};
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  const running=f.sync.step();await entered;
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);
  release();await running;assert.equal(f.sync.status().pending,1);await f.sync.step();
  assert.equal(f.sync.status().pending,0);assert.equal(f.points.size,1);
  assert.equal(f.db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(f.id).state,'APPROVED');
});

test('an old in-flight Qdrant upsert cannot leave an excluded point after worker recovery',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  const original=f.points.get(f.id);f.points.clear();
  f.db.prepare('INSERT INTO kb_embedding_cache VALUES(?,?)').run(f.key,Buffer.from(Float32Array.from(original.vector).buffer));
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);
  let release,started;const gate=new Promise(resolve=>{release=resolve}),entered=new Promise(resolve=>{started=resolve});
  const put=f.store.put;f.store.put=async(...args)=>{started();await gate;return put(...args);};
  const oldRequest=f.sync.step();await entered;
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  // Simulate a crashed process: its network request can still arrive after the owner is recovered.
  f.db.prepare('UPDATE kb_approval_sync SET owner=NULL WHERE chunk_id=?').run(f.id);
  const recovery=createApprovalSync(f.db,()=>f.store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}),{reconcileIntervalMs:30,tickMs:5});
  t.after(()=>recovery.close());await recovery.step();assert.equal(recovery.status().pending,0);recovery.start();
  await waitFor(()=>recovery.status().synchronized);release();await oldRequest;
  assert.equal(f.points.has(f.id),true,'Test must reproduce the delayed upsert');
  await waitFor(()=>!f.points.has(f.id));
  assert.equal(f.db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(f.id).state,'EXCLUDED');
  assert.equal(f.points.has(f.id),false,'Late upsert left an excluded point in Qdrant');
});

test('a delayed delete is repaired by periodic reconciliation after a newer approval',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());let release,started;
  const gate=new Promise(r=>{release=r}),entered=new Promise(r=>{started=r});
  const remove=f.store.removeOwned;f.store.removeOwned=async(...args)=>{started();await gate;return remove(...args);};
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  const old=f.sync.step();await entered;
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);
  f.db.prepare('UPDATE kb_approval_sync SET owner=NULL WHERE chunk_id=?').run(f.id);
  const recovery=createApprovalSync(f.db,()=>f.store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}),{reconcileIntervalMs:30,tickMs:5});
  t.after(()=>recovery.close());await recovery.step();assert.equal(recovery.status().pending,0);
  recovery.start();await waitFor(()=>recovery.status().synchronized);release();await old;
  assert.equal(f.points.has(f.id),false,'Test must reproduce the delayed delete');
  await waitFor(()=>f.points.has(f.id));
  assert.equal(f.db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(f.id).state,'APPROVED');
});

test('automatic reconciliation retries outages and retains monotonic revisions',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  const get=f.store.get;let down=true;f.store.get=async(...args)=>{if(down)throw Error('offline');return get(...args);};
  const sync=createApprovalSync(f.db,()=>f.store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}),{reconcileIntervalMs:40,tickMs:5,retryBaseMs:10});t.after(()=>sync.close());
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  const first=f.db.prepare('SELECT revision FROM kb_approval_sync_revision WHERE chunk_id=?').get(f.id).revision;
  sync.start();await waitFor(()=>sync.status().failed>0);assert.equal(sync.status().synchronized,false);
  down=false;await waitFor(()=>!f.points.has(f.id));
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);
  await waitFor(()=>f.points.has(f.id));
  const next=f.db.prepare('SELECT revision FROM kb_approval_sync_revision WHERE chunk_id=?').get(f.id).revision;
  assert.ok(next>first);assert.equal(f.points.get(f.id).payload.sync_revision,next);
});

test('periodic scans do not overlap or replace an in-flight intent',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());let release,started,calls=0;
  const gate=new Promise(r=>{release=r}),entered=new Promise(r=>{started=r});const get=f.store.get;
  f.store.get=async(...args)=>{calls++;if(calls===1){started();await gate;}return get(...args);};
  const sync=createApprovalSync(f.db,()=>f.store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}),{reconcileIntervalMs:20,tickMs:5});t.after(()=>sync.close());
  sync.start();await entered;const startedAt=f.db.prepare('SELECT last_started FROM kb_approval_sync_schedule').get().last_started;
  await new Promise(r=>setTimeout(r,80));assert.equal(calls,1);assert.equal(f.db.prepare('SELECT last_started FROM kb_approval_sync_schedule').get().last_started,startedAt);
  release();await waitFor(()=>sync.status().synchronized);assert.equal(sync.status().pending,0);
});

test('automatic synchronization preserves the other strategy',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  const id='00000000-0000-4000-8000-000000000003',text='Other strategy',hash=sha(text);
  const chunk={chunk_id:id,batch_id:'structured',document_id:'doc',chunking_strategy:'Structure-based',content_hash:hash,text};
  f.db.prepare("INSERT INTO knowledge_batches VALUES('structured','doc','Structure-based','src2','Approved',1,'Passed')").run();
  f.db.prepare('INSERT INTO knowledge_chunks VALUES(?,?,?,?)').run(id,'structured',hash,JSON.stringify(chunk));
  f.db.prepare("INSERT INTO knowledge_chunk_approval VALUES(?,'APPROVED',1)").run(id);
  const unrelated={id,payload:{...chunk,source_hash:'src2'},vector:Array(1536).fill(.1)};f.points.set(id,unrelated);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  await f.sync.step();assert.equal(f.points.has(f.id),false);assert.deepEqual(f.points.get(id),unrelated);
  assert.equal(f.db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(id).state,'APPROVED');
});

test('partial cross-document failure preserves completed work and retries only outstanding intent',async t=>{
  const f=fixture(t);t.after(()=>f.sync.close());
  const id='00000000-0000-4000-8000-000000000002',text='Second synthetic document',hash=sha(text),key=`openai/text-embedding-3-small/1536/${hash}`;
  const chunk={chunk_id:id,batch_id:'batch2',document_id:'doc2',chunking_strategy:'Fixed Size',content_hash:hash,text};
  f.db.exec("INSERT INTO knowledge_documents VALUES('doc2','Ready'); INSERT INTO knowledge_batches VALUES('batch2','doc2','Fixed Size','source2','Approved',1,'Passed');");
  f.db.prepare('INSERT INTO knowledge_chunks VALUES(?,?,?,?)').run(id,'batch2',hash,JSON.stringify(chunk));
  f.db.prepare("INSERT INTO knowledge_chunk_approval VALUES(?,'APPROVED',1)").run(id);
  f.db.prepare("INSERT INTO kb_index_jobs VALUES('job2','batch2','doc2','Fixed Size','source2',?,'text-embedding-3-small',1536,'Indexed',1,1,1,0,NULL,'2026')").run(collections['Fixed Size']);
  f.db.prepare("INSERT INTO kb_index_manifest VALUES('job2',?,?)").run(id,key);
  f.points.set(id,{id,payload:{...chunk,source_hash:'source2',embedding_provider:'openai',embedding_model:'text-embedding-3-small',embedding_dimensions:1536,indexed_at:'2026'},vector:Array(1536).fill(.02)});
  f.db.exec("BEGIN IMMEDIATE; UPDATE knowledge_chunk_approval SET state='EXCLUDED'; COMMIT;");
  const remove=f.store.removeOwned;let failed=false;
  f.store.removeOwned=async(name,ids,owner)=>{if(ids.includes(id)&&!failed){failed=true;throw Error('Synthetic partial failure');}return remove(name,ids,owner);};
  await f.sync.step();await f.sync.step();
  assert.equal(f.points.has(f.id),false);assert.equal(f.points.has(id),true);assert.equal(f.sync.status().failed,1);
  f.db.exec('UPDATE kb_approval_sync SET retry_at=0');await f.sync.step();
  assert.equal(f.points.size,0);assert.equal(f.sync.status().pending,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,2);
});

test('isolated Qdrant physically removes and restores an owned point without regenerating its vector',{skip:!process.env.QDRANT_SYNC_TEST_URL},async t=>{
  const f=fixture(t),client=new QdrantClient({url:process.env.QDRANT_SYNC_TEST_URL,checkCompatibility:false}),actual=new QdrantVectorStore(client),name='stage4_sync_'+randomUUID().replaceAll('-','');
  const profile=selectModel('text-embedding-3-small');
  await actual.collection(name,profile,true);
  await actual.put(name,[f.points.get(f.id)]);
  const store={collection:(_n,...args)=>actual.collection(name,...args),get:(_n,...args)=>actual.get(name,...args),put:(_n,...args)=>actual.put(name,...args),removeOwned:(_n,...args)=>actual.removeOwned(name,...args)};
  const sync=createApprovalSync(f.db,()=>store,(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date}));
  t.after(async()=>{await sync.close();await f.sync.close();});
  assert.equal((await actual.get(name,[f.id])).length,1);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);await sync.step();
  assert.equal((await actual.get(name,[f.id])).length,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache WHERE identity=?').get(f.key).n,1);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);await sync.step();
  const restored=await actual.get(name,[f.id],true);assert.equal(restored.length,1);assert.equal(restored[0].vector.length,1536);
  console.log(JSON.stringify({isolatedCollection:name,pointsBefore:1,afterExclusion:0,afterReapproval:1,providerRequests:0}));
});

test('isolated Qdrant repairs a late physical upsert automatically after exclusion',{skip:!process.env.QDRANT_SYNC_TEST_URL},async t=>{
  const f=fixture(t), client=new QdrantClient({url:process.env.QDRANT_SYNC_TEST_URL,checkCompatibility:false});
  const actual=new QdrantVectorStore(client),name='stage41_race_'+randomUUID().replaceAll('-','');
  await actual.collection(name,selectModel('text-embedding-3-small'),true);
  const original=f.points.get(f.id);
  f.db.prepare('INSERT INTO kb_embedding_cache VALUES(?,?)').run(f.key,Buffer.from(Float32Array.from(original.vector).buffer));
  let release,started;const gate=new Promise(r=>{release=r}),entered=new Promise(r=>{started=r});let block=true;
  const store={collection:(_n,...a)=>actual.collection(name,...a),get:(_n,...a)=>actual.get(name,...a),
    put:async(_n,...a)=>{if(block){block=false;started();await gate;}return actual.put(name,...a);},removeOwned:(_n,...a)=>actual.removeOwned(name,...a)};
  const payload=(c,b,p,date)=>({...c,source_hash:b.source_hash,embedding_provider:p.provider,embedding_model:p.model,embedding_dimensions:p.dimensions,indexed_at:date});
  const old=createApprovalSync(f.db,()=>store,payload),fresh=createApprovalSync(f.db,()=>store,payload,{reconcileIntervalMs:50,tickMs:10});
  t.after(async()=>{await old.close();await fresh.close();await f.sync.close();});
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?").run(f.id);
  const inflight=old.step();await entered;
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(f.id);
  f.db.prepare('UPDATE kb_approval_sync SET owner=NULL WHERE chunk_id=?').run(f.id);
  await fresh.step();assert.equal(fresh.status().pending,0);fresh.start();await waitFor(()=>fresh.status().synchronized,5000);
  release();await inflight;
  assert.equal((await actual.get(name,[f.id])).length,1,'A stale upsert must physically arrive for this test');
  await waitFor(async()=>(await actual.get(name,[f.id])).length===0,5000);
  assert.equal(f.db.prepare('SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?').get(f.id).state,'EXCLUDED');
  console.log(JSON.stringify({isolatedCollection:name,lateUpsertPoints:1,afterAutomaticRecovery:0,providerRequests:0}));
});
