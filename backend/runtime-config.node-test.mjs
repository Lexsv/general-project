import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { createSessionServer } from '../tests/admin-server.mjs';
import { defaultDataDirectory, resolveRuntimeConfig, validateRuntimePaths, runtimeDiagnostics, qdrantConnection } from './runtime-config.mjs';

const syntheticKey = 'synthetic-d23-placeholder-not-a-real-key';
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'd23-runtime-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  return dir;
}
const blocked = () => { throw Error('External activity is forbidden in this isolated test.'); };
function normalOptions(dataDir) {
  return { dataDir, schedulerOptions:{pollMs:2147483647},
    credentialStore:{status:async()=>false,read:blocked,save:blocked,forget:blocked},
    fetcher:blocked,embeddingProvider:{embedOne:blocked,embedBatch:blocked},vectorStore:blocked };
}
async function close(app) {
  await new Promise(resolve=>app.close(()=>resolve()));
  await setImmediate();
}
async function initialize(dir, dataDir=dir) {
  const file=join(dir,'sessions.sqlite');
  const app=createSessionServer(file,normalOptions(dataDir));
  await close(app);
  return file;
}
function snapshot(directory) {
  return Object.fromEntries(readdirSync(directory,{withFileTypes:true}).flatMap(entry=>{
    const path=join(directory,entry.name);
    if(entry.isDirectory())return Object.entries(snapshot(path)).map(([name,value])=>[entry.name+'/'+name,value]);
    // SQLite read-only WAL connections can create empty coordination sidecars.
    // SHM read marks are volatile; committed WAL bytes are tested independently below.
    const bytes=readFileSync(path);
    if(entry.name.endsWith('-shm') || entry.name.endsWith('-wal') && !bytes.length)return [];
    return [[entry.name,createHash('sha256').update(bytes).digest('hex')]];
  }));
}
function schema(db) {
  return db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all();
}

test('default paths are backward compatible, explicit paths are independent, and diagnostics exclude secrets',()=>{
  const defaults=resolveRuntimeConfig({});
  assert.equal(defaults.databasePath,join(defaultDataDirectory,'sessions.sqlite'));
  assert.equal(defaults.originalsDir,join(defaultDataDirectory,'knowledge-base','originals'));
  assert.equal(defaults.qdrantUrl,'http://127.0.0.1:6333');
  const config=resolveRuntimeConfig({D21_DATA_DIR:'/tmp/d23-data',D21_DATABASE_PATH:'/tmp/d23-db/custom.sqlite',QDRANT_URL:'http://localhost:6335',QDRANT_API_KEY:syntheticKey});
  assert.equal(config.databasePath,'/tmp/d23-db/custom.sqlite');
  for(const [key,suffix] of [['originalsDir','knowledge-base/originals'],['logsDir','logs'],['backupsDir','backups'],['tlsDir','mcp-tls']])assert.equal(config[key],'/tmp/d23-data/'+suffix);
  assert(!JSON.stringify(config).includes(syntheticKey));
  assert(!JSON.stringify(runtimeDiagnostics(config)).includes('API_KEY'));
  assert.equal(qdrantConnection({QDRANT_URL:'http://localhost:9',QDRANT_API_KEY:syntheticKey}).apiKey,syntheticKey);
});

test('invalid explicit paths and Qdrant URLs fail without reflecting input or using defaults',()=>{
  for(const env of [{D21_DATA_DIR:''},{D21_DATA_DIR:'relative'},{D21_DATABASE_PATH:''},{D21_DATABASE_PATH:'relative'},{D21_DATABASE_PATH:':memory:'}])assert.throws(()=>resolveRuntimeConfig(env),/absolute filesystem path/);
  for(const url of ['',`http://user:${syntheticKey}@localhost:6333`,'https://localhost:6333','http://example.com:6333','http://localhost:6333/path']){
    assert.throws(()=>resolveRuntimeConfig({QDRANT_URL:url}),error=>!error.message.includes(syntheticKey)&&/Qdrant/.test(error.message));
  }
});

test('missing or invalid configured paths never create files, including normal explicit DB overrides',t=>{
  const dir=temporary(t),missing=join(dir,'missing.sqlite');
  const configured=resolveRuntimeConfig({D21_DATA_DIR:dir,D21_DATABASE_PATH:missing});
  assert.throws(()=>validateRuntimePaths(configured),/SQLite database must exist/);
  assert.throws(()=>createSessionServer(missing,{safeStartup:true,dataDir:dir}),/SQLite database must exist/);
  assert(!existsSync(missing));
  assert.throws(()=>createSessionServer(join(dir,'absent','sessions.sqlite'),{safeStartup:true,dataDir:join(dir,'absent')}),/data directory must exist/);
  assert(!existsSync(join(dir,'absent')));
  assert.throws(()=>createSessionServer(':memory:',{safeStartup:true,dataDir:dir}),/existing SQLite file/);
  assert.throws(()=>validateRuntimePaths(resolveRuntimeConfig({D21_DATA_DIR:dir,D21_DATABASE_PATH:dir})),/must be a file/);
});

test('normal factory preserves explicit temporary initialization and stores originals under configured data root',async t=>{
  const dir=temporary(t),data=join(dir,'external-data'),dbDir=join(dir,'db');mkdirSync(data);mkdirSync(dbDir);
  const app=createSessionServer(join(dbDir,'app.sqlite'),normalOptions(data));
  app.listen(0,'127.0.0.1');await once(app,'listening');t.after(()=>close(app));
  const origin='http://127.0.0.1:'+app.address().port;
  const health=await (await fetch(origin+'/api/health')).json();
  assert.equal(health.mode,'application');assert.equal(health.databasePath,join(dbDir,'app.sqlite'));
  const result=await fetch(origin+'/api/knowledge/documents',{method:'POST',headers:{'X-Day18-UI':'knowledge','Content-Type':'application/octet-stream','X-Document-Name':'synthetic.txt'},body:'Synthetic local document'});
  assert.equal(result.status,202);const doc=await result.json();
  assert(existsSync(join(data,'knowledge-base','originals',doc.document_id+'.original')));
  assert(!existsSync(join(dbDir,'knowledge-base')));
});

test('safe mode validates the current schema, serves only health, and bypasses all service constructors',async t=>{
  const dir=temporary(t),file=await initialize(dir),before=snapshot(dir);
  const options={safeStartup:true,dataDir:dir};
  for(const key of ['credentialStore','fetcher','embeddingProvider','vectorStore','schedulerOptions','mcpOptions','instructionDetector'])Object.defineProperty(options,key,{get:blocked});
  const savedInterval=globalThis.setInterval;let app;
  try {globalThis.setInterval=blocked;app=createSessionServer(file,options);}finally{globalThis.setInterval=savedInterval;}
  assert.equal(app.scheduledTasks,undefined);
  app.listen(0,'127.0.0.1');await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port;
  try {
    const response=await fetch(origin+'/api/health'),health=await response.json();
    assert.equal(response.status,200);assert.equal(health.status,'ready');assert.equal(health.mode,'safe-verification');
    assert.equal(health.applicationReady,false);assert.equal(health.schema,'compatible');assert.equal(health.writesEnabled,false);
    assert.equal(health.backgroundActivityEnabled,false);assert.equal(health.qdrant.connectivity,'not-checked');
    assert.equal((await fetch(origin+'/api/health',{method:'HEAD'})).status,200);
    for(const method of ['GET','POST','PUT','PATCH','DELETE','OPTIONS'])assert.equal((await fetch(origin+'/api/knowledge/documents',{method})).status,503);
    assert.equal((await fetch(origin+'/api/health',{method:'POST'})).status,503);
    assert.equal((await fetch(origin+'/api/health',{headers:{Origin:'https://untrusted.example'}})).status,403);
    assert.equal(await new Promise((resolve,reject)=>{const req=request(origin+'/api/health',{headers:{Host:'untrusted.example'}},res=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();}),403);
    await delay(50);
  } finally {await close(app);}
  assert.deepEqual(snapshot(dir),before);
});

test('legacy, missing-column, missing-trigger and invalid SQLite schemas are rejected without mutation',async t=>{
  for(const mutation of ["ALTER TABLE knowledge_chunk_approval RENAME COLUMN explicit TO legacy_explicit",'DROP TRIGGER knowledge_chunk_approval_default','DROP TABLE kb_regeneration_cleanup','DROP TRIGGER kb_vector_approval_change;DROP TRIGGER kb_vector_retire_document;DROP TRIGGER kb_vector_retire_batch;ALTER TABLE kb_index_manifest DROP COLUMN verified',
    'DROP TABLE kb_chunk_fts','DROP INDEX kb_lexical_chunk','DROP TRIGGER kb_chunk_fts_insert','DROP TRIGGER kb_chunk_fts_delete','DROP TRIGGER kb_chunk_fts_before_update','DROP TRIGGER kb_chunk_fts_update','DROP VIEW kb_lexical_content','DROP INDEX kb_vector_cleanup_scope','DROP TRIGGER kb_vector_retire_batch','DROP TRIGGER kb_vector_retire_job','DROP TRIGGER kb_vector_retire_document','DROP TRIGGER kb_vector_approval_change']){
    const dir=temporary(t),file=await initialize(dir);
    const db=new DatabaseSync(file);db.exec(mutation);db.close();const before=snapshot(dir);
    assert.throws(()=>createSessionServer(file,{safeStartup:true,dataDir:dir}),/schema is incompatible.*migration requires separate authorization/);
    assert.deepEqual(snapshot(dir),before);
  }
  const dir=temporary(t);
  const invalid=join(dir,'invalid.sqlite');writeFileSync(invalid,'synthetic non-database');
  assert.throws(()=>createSessionServer(invalid,{safeStartup:true,dataDir:dir}),/could not validate/);
  assert.equal(readFileSync(invalid,'utf8'),'synthetic non-database');
});

test('safe startup rejects reversed columns, incompatible collation and an incompatible cleanup index without WAL writes',async t=>{
  for(const mutation of [
    'DROP INDEX kb_active_batch;CREATE UNIQUE INDEX kb_active_batch ON knowledge_batches(strategy,document_id) WHERE active=1',
    'DROP INDEX kb_active_batch;CREATE UNIQUE INDEX kb_active_batch ON knowledge_batches(document_id COLLATE NOCASE,strategy) WHERE active=1',
    'DROP INDEX kb_vector_cleanup_scope;CREATE INDEX kb_vector_cleanup_scope ON kb_vector_cleanup(strategy,document_id,batch_id)',
    'DROP INDEX kb_vector_cleanup_scope;CREATE UNIQUE INDEX kb_vector_cleanup_scope ON kb_vector_cleanup(document_id,strategy,batch_id)',
    'DROP INDEX kb_vector_cleanup_scope;CREATE INDEX kb_vector_cleanup_scope ON kb_vector_cleanup(document_id,strategy,batch_id) WHERE 1=1',
  ]){
    const dir=temporary(t),file=await initialize(dir),writer=new DatabaseSync(file);
    try{writer.exec('PRAGMA journal_mode=WAL;'+mutation);const before=snapshot(dir),wal=readFileSync(file+'-wal');
      assert.throws(()=>createSessionServer(file,{safeStartup:true,dataDir:dir}),/schema is incompatible/);assert.deepEqual(snapshot(dir),before);assert.deepEqual(readFileSync(file+'-wal'),wal);
    }finally{writer.close();}
  }
});

test('queued document/deletion/index/history work remains unchanged and no recovery is triggered',async t=>{
  const dir=temporary(t),file=await initialize(dir);mkdirSync(join(dir,'knowledge-base','originals'),{recursive:true});
  const db=new DatabaseSync(file);
  const insert=db.prepare("INSERT INTO knowledge_documents(document_id,original_name,content_hash,title,file_name,file_type,mime_type,file_size,created_at,processing_status,owner_pid) VALUES(?,?,?,?,?,'Text','text/plain',9,'2026-01-01',?,2147483647)");
  for(const [id,status] of [['uploaded','Uploaded'],['deleting','Deleting'],['ready','Ready']]){insert.run(id,id+'.original',id,id,id+'.txt',status);writeFileSync(join(dir,'knowledge-base','originals',id+'.original'),'synthetic');}
  db.exec("INSERT INTO knowledge_batches(batch_id,document_id,strategy,settings,status,created_at,source_hash,owner) VALUES('batch','ready','Fixed Size','{}','Generating','2026-01-01','hash',2147483647)");
  db.exec("INSERT INTO kb_index_jobs(id,batch_id,document_id,strategy,model,dimensions,collection,source_hash,status,expected,rate,created_at,owner,cleanup) VALUES('job','batch','ready','Fixed Size','text-embedding-3-small',1536,'synthetic_collection','hash','Uploading Vectors',1,0,'2026-01-01',2147483647,1)");
  db.exec("INSERT INTO kb_regeneration_cleanup VALUES('job','batch'); INSERT INTO kb_single_embedding_lock VALUES('synthetic-identity',2147483647)");
  db.exec("INSERT INTO knowledge_query_history(id,started_at,owner,status,request) VALUES('query',1,2147483647,'running','{}')");
  db.exec(`INSERT INTO scheduled_tasks(id,instructions,provider,model,schedule,timezone,enabled,revision,created_at,updated_at,next_due_at)
    VALUES('due-task','Synthetic task must never execute','openai','synthetic-model','{"kind":"once","at":1}','UTC',1,1,1,1,1)`);
  const priorSchema=schema(db);db.close();const before=snapshot(dir);
  const app=createSessionServer(file,{safeStartup:true,dataDir:dir,vectorStore:blocked,fetcher:blocked,approvalSync:true});
  await delay(70);await close(app);assert.deepEqual(snapshot(dir),before);
  const after=new DatabaseSync(file,{readOnly:true});assert.deepEqual(schema(after),priorSchema);after.close();
});

test('safe mode reads committed WAL records without checkpointing or changing database/WAL bytes',async t=>{
  const dir=temporary(t),file=await initialize(dir),setup=new DatabaseSync(file);
  const trigger=setup.prepare("SELECT sql FROM sqlite_schema WHERE name='knowledge_chunk_approval_default'").get().sql;
  setup.exec('DROP TRIGGER knowledge_chunk_approval_default');setup.close();
  const writer=new DatabaseSync(file);
  // Compatibility depends on a required trigger that exists only in the WAL.
  // A validator using immutable=1 would miss this committed schema and fail.
  writer.exec(trigger);
  writer.exec("PRAGMA journal_mode=WAL; INSERT INTO knowledge_query_history(id,started_at,status,request) VALUES('wal-record',1,'running','{}')");
  const beforeMain=readFileSync(file),beforeWal=readFileSync(file+'-wal');
  try {
    const app=createSessionServer(file,{safeStartup:true,dataDir:dir});await close(app);
    assert.deepEqual(readFileSync(file),beforeMain);assert.deepEqual(readFileSync(file+'-wal'),beforeWal);
    assert.equal(writer.prepare("SELECT status FROM knowledge_query_history WHERE id='wal-record'").get().status,'running');
  } finally {writer.close();}
});

test('CLI loads a synthetic environment file, logs no credentials, and starts safe health on an ephemeral port',async t=>{
  const dir=temporary(t),file=await initialize(dir),envFile=join(dir,'runtime.env.example');
  writeFileSync(envFile,`D21_DATA_DIR=${dir}\nD21_DATABASE_PATH=${file}\nQDRANT_URL=http://127.0.0.1:9\nQDRANT_API_KEY=${syntheticKey}\n`);
  const before=snapshot(dir),env={...process.env};for(const name of ['D21_DATA_DIR','D21_DATABASE_PATH','QDRANT_URL','QDRANT_API_KEY'])delete env[name];
  const child=spawn(process.execPath,['--env-file='+envFile,'backend/sessions.mjs','--safe-startup','--port','0'],{cwd:dirname(new URL('../package.json',import.meta.url).pathname),env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',data=>stdout+=data);child.stderr.on('data',data=>stderr+=data);
  const exited=once(child,'exit');t.after(()=>{if(child.exitCode===null)child.kill('SIGTERM');});
  try {
    for(let n=0;n<200&&!stdout.includes('Session backend ready')&&child.exitCode===null;n++)await delay(20);
    const line=stdout.split('\n').find(line=>line.startsWith('{'));assert(line,stderr);
    const started=JSON.parse(line);assert.equal(started.databasePath,file);assert.equal(started.mode,'safe-verification');
    const response=await fetch(started.origin+'/api/health');assert.equal(response.status,200);
    assert(!(stdout+stderr+JSON.stringify(await response.json())).includes(syntheticKey));
  } finally {child.kill('SIGTERM');await exited;}
  assert.deepEqual(snapshot(dir),before);
});

test('safe startup rejects missing or incompatible critical indexes without modifying committed WAL',async t=>{
  for(const [name,table,columns,predicate] of [
    ['kb_active_batch','knowledge_batches','document_id,strategy','active=1'],
    ['kb_working_batch','knowledge_batches','document_id,strategy',"status IN ('Generating','Analyzing','Validating')"],
    ['kb_embedding_one_batch_running','kb_embedding_batch_job','batch_id',"status='Running'"],
  ])for(const replacement of ['',
    `CREATE INDEX ${name} ON ${table}(${columns}) WHERE ${predicate}`,
    `CREATE UNIQUE INDEX ${name} ON ${table}(model) WHERE ${predicate}`.replace('(model)',table==='knowledge_batches'?'(strategy)':'(model)'),
    `CREATE UNIQUE INDEX ${name} ON ${table}(${columns}) WHERE 1=1`,
    `CREATE UNIQUE INDEX ${name} ON ${table}(${columns})`,
  ]){
    const dir=temporary(t),file=await initialize(dir),writer=new DatabaseSync(file);
    try{
      writer.exec('PRAGMA journal_mode=WAL;DROP INDEX '+name+';'+replacement);
      const before=snapshot(dir),wal=readFileSync(file+'-wal');
      assert.throws(()=>createSessionServer(file,{safeStartup:true,dataDir:dir}),/schema is incompatible/);
      assert.deepEqual(snapshot(dir),before);assert.deepEqual(readFileSync(file+'-wal'),wal);
    }finally{writer.close();}
  }
});

test('safe startup rejects incompatible lexical definitions without changing records or committed WAL',async t=>{
  const mutations=[
    ...['insert','delete','before_update','update'].map(suffix=>`DROP TRIGGER kb_chunk_fts_${suffix};CREATE TRIGGER kb_chunk_fts_${suffix} AFTER INSERT ON knowledge_chunks BEGIN SELECT 1;END`),
    "DROP TABLE kb_chunk_fts;CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='knowledge_chunks',content_rowid='id',tokenize='unicode61')",
    "DROP TABLE kb_chunk_fts;CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='kb_lexical_content',content_rowid='rowid',tokenize='unicode61')",
    "DROP TABLE kb_chunk_fts;CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='kb_lexical_content',content_rowid='id',tokenize='porter')",
    "DROP VIEW kb_lexical_content;CREATE VIEW kb_lexical_content AS SELECT id,'wrong' text FROM kb_lexical_rows",
    'DROP TABLE kb_lexical_rows',
    "DROP TABLE kb_lexical_rows;CREATE TABLE kb_lexical_rows(id INT PRIMARY KEY,chunk_id TEXT NOT NULL REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE)",
    "DROP TABLE kb_lexical_rows;CREATE TABLE kb_lexical_rows(id INTEGER PRIMARY KEY,chunk_id TEXT NOT NULL)",
    "DROP INDEX kb_lexical_chunk;CREATE INDEX kb_lexical_chunk ON kb_lexical_rows(chunk_id)",
    "DROP INDEX kb_lexical_chunk;CREATE UNIQUE INDEX kb_lexical_chunk ON kb_lexical_rows(id)",
    "DROP INDEX kb_lexical_chunk;CREATE UNIQUE INDEX kb_lexical_chunk ON kb_lexical_rows(chunk_id COLLATE NOCASE)",
  ];
  for(const mutation of mutations){
    const dir=temporary(t),file=await initialize(dir),writer=new DatabaseSync(file);
    try{
      writer.exec(`PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;
        INSERT INTO knowledge_documents(document_id,original_name,content_hash,title,file_name,file_type,mime_type,file_size,created_at,processing_status,normalized_text)
          VALUES('lexical-document','synthetic.txt','synthetic-document-hash','Synthetic','synthetic.txt','Text','text/plain',6,'synthetic','Ready','needle');
        INSERT INTO knowledge_batches(batch_id,document_id,strategy,settings,status,active,created_at,source_hash,integrity,summary)
          VALUES('lexical-batch','lexical-document','Fixed Size','{}','Approved',1,'synthetic','source-hash','Passed','{"count":1}');
        INSERT INTO knowledge_chunks VALUES('lexical-chunk','lexical-batch',0,'hash',0,6,'{"text":"needle"}');
        UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id='lexical-chunk';
        INSERT INTO knowledge_query_history(id,started_at,status,request,result) VALUES('lexical-history',1,'completed','{}','{"answer":"synthetic snapshot"}');
        INSERT INTO kb_embedding_cache VALUES('synthetic-cache',x'0102');`);
      writer.exec(mutation);
      const records=()=>['knowledge_documents','knowledge_batches','knowledge_chunks','knowledge_chunk_approval','kb_embedding_cache','knowledge_query_history'].map(table=>writer.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
      const before=snapshot(dir),wal=readFileSync(file+'-wal'),saved=records();
      assert.throws(()=>createSessionServer(file,{safeStartup:true,dataDir:dir}),/lexical schema is incompatible/i);
      assert.deepEqual(snapshot(dir),before);assert.deepEqual(readFileSync(file+'-wal'),wal);assert.deepEqual(records(),saved);
    }finally{writer.close();}
  }
});
