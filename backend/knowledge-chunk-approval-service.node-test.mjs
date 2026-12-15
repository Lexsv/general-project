import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { migrateChunkApproval } from './knowledge-chunk-approval.mjs';
import { createChunkApprovalService, chunkApprovalRoutes } from './knowledge-chunk-approval-service.mjs';
import { createSessionServer } from '../tests/admin-server.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'chunk-approval-')),path=join(dir,'test.sqlite');
  let db=new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE knowledge_documents(document_id TEXT PRIMARY KEY,processing_status TEXT);
    CREATE TABLE knowledge_batches(batch_id TEXT PRIMARY KEY,document_id TEXT,strategy TEXT,active INTEGER,status TEXT,integrity TEXT,approved_at TEXT,error TEXT);
    CREATE TABLE knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT REFERENCES knowledge_batches(batch_id) ON DELETE CASCADE,chunk_index INTEGER,content_hash TEXT);
    CREATE TABLE kb_embedding_cache(identity TEXT PRIMARY KEY,vector TEXT);
    CREATE TABLE kb_index_jobs(id TEXT PRIMARY KEY,batch_id TEXT,owner INTEGER);
    CREATE TABLE kb_index_manifest(id TEXT PRIMARY KEY);
    INSERT INTO knowledge_documents VALUES('doc','Ready'),('other','Ready');
    INSERT INTO knowledge_batches VALUES('fixed','doc','Fixed Size',1,'Pending Approval','Passed',NULL,NULL),('structured','doc','Structure-based',1,'Pending Approval','Passed',NULL,NULL),('otherbatch','other','Fixed Size',1,'Pending Approval','Passed',NULL,NULL),('retired','doc','Fixed Size',0,'Approved','Passed','2026',NULL);
    INSERT INTO knowledge_chunks VALUES('c1','fixed',0,'same'),('c2','fixed',1,'same'),('s1','structured',0,'same'),('o1','otherbatch',0,'same');
    INSERT INTO kb_embedding_cache VALUES('same','synthetic');`);
  migrateChunkApproval(db);
  const open=()=>{db=new DatabaseSync(path);db.exec('PRAGMA foreign_keys=ON');};
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  return {get db(){return db},get service(){return createChunkApprovalService(db)},reopen(){db.close();open();},path,dir};
}
const scope={document_id:'doc',batch_id:'fixed',strategy:'Fixed Size'};
const chunk=(id,state)=>({...scope,chunk_id:id,...(state?{state}:{})});

test('individual transitions, idempotency, scope and storage independence',t=>{
  const f=fixture(t),s=f.service;
  assert.equal(s.read(chunk('c1')).state,'PENDING_APPROVAL');
  for(const state of ['APPROVED','EXCLUDED','PENDING_APPROVAL','EXCLUDED','APPROVED','PENDING_APPROVAL']) {
    assert.equal(s.update(chunk('c1',state)).changed,1);
    assert.equal(s.update(chunk('c1',state)).changed,0);
  }
  assert.throws(()=>s.update(chunk('c1','INVALID')),/Invalid approval/);
  assert.throws(()=>s.read(chunk('absent')),/not found/);
  assert.throws(()=>s.read({...chunk('c1'),document_id:'other'}),/does not match/);
  assert.throws(()=>s.read({...chunk('c1'),strategy:'Structure-based'}),/does not match/);
  assert.throws(()=>s.list({...scope,batch_id:'retired'}),/retired/);
  s.update(chunk('c1','APPROVED'));s.update(chunk('c2','EXCLUDED'));
  assert.deepEqual(s.counts(scope),{PENDING_APPROVAL:0,APPROVED:1,EXCLUDED:1,unknown:0});
  assert.equal(s.read({document_id:'doc',batch_id:'structured',strategy:'Structure-based',chunk_id:'s1'}).state,'PENDING_APPROVAL');
  assert.equal(s.read({document_id:'other',batch_id:'otherbatch',strategy:'Fixed Size',chunk_id:'o1'}).state,'PENDING_APPROVAL');
  f.db.exec("UPDATE knowledge_batches SET status='Approved' WHERE batch_id='fixed'");
  assert.equal(s.read(chunk('c2')).state,'EXCLUDED');
  f.reopen();assert.equal(f.service.read(chunk('c2')).state,'EXCLUDED');
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_index_jobs').get().n,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_index_manifest').get().n,0);
});

test('bulk operations roll back on failure and reject regeneration in progress',t=>{
  const f=fixture(t),s=f.service;
  for(const state of ['APPROVED','EXCLUDED','PENDING_APPROVAL']) assert.equal(s.bulk({...scope,state}).affected,2);
  f.db.exec("CREATE TRIGGER fail_second BEFORE UPDATE ON knowledge_chunk_approval WHEN OLD.chunk_id='c2' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  assert.throws(()=>s.bulk({...scope,state:'APPROVED'}));
  assert.equal(s.read(chunk('c1')).state,'PENDING_APPROVAL');
  f.db.exec("DROP TRIGGER fail_second; INSERT INTO knowledge_batches VALUES('working','doc','Fixed Size',0,'Generating',NULL,NULL,NULL)");
  assert.throws(()=>s.update(chunk('c1','APPROVED')),/in progress/);
  assert.equal(s.read(chunk('c1')).state,'PENDING_APPROVAL');
  f.db.exec("DELETE FROM knowledge_batches WHERE batch_id='working'; DELETE FROM knowledge_chunk_approval WHERE chunk_id='c2'");
  assert.throws(()=>s.bulk({...scope,state:'APPROVED'}),/unavailable/);
  assert.equal(s.counts(scope).unknown,1);
});

test('selected bulk operations affect only validated chunks and reject stale or duplicate selections atomically',t=>{
  const f=fixture(t),s=f.service;
  assert.equal(s.bulk({...scope,state:'APPROVED',chunk_ids:['c1']}).affected,1);
  assert.equal(s.read(chunk('c2')).state,'PENDING_APPROVAL');
  assert.throws(()=>s.bulk({...scope,state:'EXCLUDED',chunk_ids:['c1','s1']}),/not in the active batch/);
  assert.throws(()=>s.bulk({...scope,state:'EXCLUDED',chunk_ids:['c1','c1']}),/Invalid selected/);
  assert.throws(()=>s.bulk({...scope,state:'EXCLUDED',chunk_ids:['c1','c2'],expected_states:{c1:'PENDING_APPROVAL',c2:'PENDING_APPROVAL'}}),/state changed/);
  assert.throws(()=>s.update({...chunk('c1','EXCLUDED'),expected_states:{c1:'PENDING_APPROVAL'}}),/state changed/);
  assert.equal(s.read(chunk('c1')).state,'APPROVED');
  assert.equal(s.read(chunk('c2')).state,'PENDING_APPROVAL');
  assert.equal(s.update({...chunk('c1','EXCLUDED'),expected_states:{c1:'APPROVED'}}).changed,1);
});

test('cross-document bulk validates every scope and expected state before atomic updates',t=>{
  const f=fixture(t),s=f.service;
  const input={strategy:'Fixed Size',state:'APPROVED',selections:[{document_id:'doc',batch_id:'fixed',chunk_ids:['c1']},{document_id:'other',batch_id:'otherbatch',chunk_ids:['o1']}],expected_states:{c1:'PENDING_APPROVAL',o1:'PENDING_APPROVAL'}};
  assert.equal(s.bulk(input).affected,2);
  assert.equal(s.read(chunk('c2')).state,'PENDING_APPROVAL');
  assert.throws(()=>s.bulk({...input,state:'EXCLUDED'}),/state changed/);
  assert.equal(s.read(chunk('c1')).state,'APPROVED');
  assert.throws(()=>s.bulk({...input,state:'EXCLUDED',expected_states:{c1:'APPROVED',o1:'APPROVED'},selections:[input.selections[0],{document_id:'doc',batch_id:'structured',chunk_ids:['s1']}]}),/does not match/);
  f.db.exec("CREATE TRIGGER fail_other BEFORE UPDATE ON knowledge_chunk_approval WHEN OLD.chunk_id='o1' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  assert.throws(()=>s.bulk({...input,state:'EXCLUDED',expected_states:{c1:'APPROVED',o1:'APPROVED'}}));
  assert.equal(s.read(chunk('c1')).state,'APPROVED');
  assert.equal(s.read({document_id:'other',batch_id:'otherbatch',strategy:'Fixed Size',chunk_id:'o1'}).state,'APPROVED');
  f.reopen();
  assert.equal(f.service.read(chunk('c1')).state,'APPROVED');
  assert.equal(f.service.read({document_id:'other',batch_id:'otherbatch',strategy:'Fixed Size',chunk_id:'o1'}).state,'APPROVED');
});

test('an in-flight writer cannot race an approval transaction',t=>{
  const f=fixture(t), other=new DatabaseSync(f.path);
  other.exec('BEGIN IMMEDIATE');
  try {
    assert.throws(()=>f.service.update(chunk('c1','APPROVED')),/locked/i);
  } finally { other.exec('ROLLBACK');other.close(); }
  assert.equal(f.service.read(chunk('c1')).state,'PENDING_APPROVAL');
});

async function listen(server) { server.listen(0,'127.0.0.1');await once(server,'listening');return `http://127.0.0.1:${server.address().port}`; }
const headers={'content-type':'application/json','x-day18-ui':'knowledge'};
async function post(base,path,body,extra={}) { const r=await fetch(base+path,{method:'POST',headers,...extra,body:JSON.stringify(body)});return {status:r.status,body:await r.json()}; }
function isolatedServer(db) { const route=chunkApprovalRoutes(createChunkApprovalService(db));return createServer(async(req,res)=>{const reply=(status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body))};if(!await route(req,new URL(req.url,'http://localhost').pathname,reply))reply(404,{error:'Not found'});}); }
test('isolated API validates requests and survives server/database restart',async t=>{
  const f=fixture(t);let server=isolatedServer(f.db),base=await listen(server);const path='/api/knowledge/chunk-approval/';
  let r=await post(base,path+'update',chunk('c1','APPROVED'));assert.equal(r.status,200);
  r=await post(base,path+'read',chunk('c1'));assert.equal(r.body.state,'APPROVED');
  assert.equal((await post(base,path+'update',chunk('c1','BAD'))).status,400);
  assert.equal((await post(base,path+'read',chunk('none'))).status,404);
  assert.equal((await post(base,path+'bulk',{...scope,document_id:'other',state:'EXCLUDED'})).status,409);
  assert.equal((await post(base,path+'bulk',{...scope,batch_id:'retired',state:'EXCLUDED'})).status,409);
  assert.equal((await post(base,path+'counts',scope,{headers:{'content-type':'application/json'}})).status,403);
  assert.equal((await post(base,path+'counts',scope)).body.supportsSelectedBulk,true);
  assert.equal((await post(base,path+'bulk',{...scope,state:'APPROVED',chunk_ids:['c2']})).body.affected,1);
  await new Promise(resolve=>server.close(resolve));f.reopen();server=isolatedServer(f.db);base=await listen(server);
  assert.equal((await post(base,path+'read',chunk('c1'))).body.state,'APPROVED');
  assert.equal((await post(base,path+'bulk',{...scope,state:'EXCLUDED'})).body.changed,2);
  assert.equal((await post(base,path+'counts',scope)).body.EXCLUDED,2);
  f.db.exec('DROP TABLE knowledge_chunk_approval');r=await post(base,path+'counts',scope);assert.equal(r.status,500);assert.equal(r.body.error,'Approval service unavailable.');
  await new Promise(resolve=>server.close(resolve));
});

test('explicit legacy test mode does not expose approval mutation routes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'normal-backend-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const server=createSessionServer(join(dir,'session.sqlite'),{chunkApprovals:false,credentialStore:{status:async()=>false,read:async()=>null,save:async()=>{},forget:async()=>{}}});
  const base=await listen(server);const r=await fetch(base+'/api/knowledge/chunk-approval/update',{method:'POST',headers,body:JSON.stringify(chunk('c1','APPROVED'))});
  assert.equal(r.status,404);await new Promise(resolve=>server.close(resolve));
});

test('approval states persist across isolated backend process restart',async t=>{
  const f=fixture(t), helper=new URL('./knowledge-chunk-approval-test-server.mjs',import.meta.url);
  async function start() {
    const child=fork(helper,[f.path],{stdio:['ignore','ignore','ignore','ipc']});
    const [message]=await once(child,'message');return {child,base:`http://127.0.0.1:${message.port}`};
  }
  async function stop(child) { const exited=once(child,'exit');child.kill('SIGTERM');await exited; }
  let run=await start();
  try {
    assert.equal((await post(run.base,'/api/knowledge/chunk-approval/update',chunk('c1','EXCLUDED'))).status,200);
    await stop(run.child);run=await start();
    assert.equal((await post(run.base,'/api/knowledge/chunk-approval/read',chunk('c1'))).body.state,'EXCLUDED');
  } finally {if(run.child.exitCode===null)await stop(run.child);}
});
