import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRetrievalIndex } from './knowledge-index.mjs';
import { createApprovalEligibility, searchApprovedCandidates } from './knowledge-approval-retrieval.mjs';
import { sha } from './knowledge-chunk-integrity.mjs';
import { RetrievalService } from './knowledge-retrieval.mjs';
import { RagService, conversationalAdapter } from './knowledge-rag.mjs';
import { createSavedProviderTransport } from './credentials.mjs';
import { createProviderRegistry } from '../shared/provider-registry.ts';
import { collections } from '../shared/embedding-config.ts';

function fixture(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec(`CREATE TABLE knowledge_documents(document_id TEXT PRIMARY KEY,file_name TEXT,processing_status TEXT);
    CREATE TABLE knowledge_batches(batch_id TEXT PRIMARY KEY,document_id TEXT,active INTEGER,integrity TEXT,status TEXT,source_hash TEXT,strategy TEXT);
    CREATE TABLE knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT,content_hash TEXT,payload TEXT);
    CREATE TABLE knowledge_chunk_approval(chunk_id TEXT PRIMARY KEY,state TEXT);
    CREATE TABLE kb_index_jobs(id TEXT PRIMARY KEY,document_id TEXT,batch_id TEXT,collection TEXT,model TEXT,dimensions INTEGER,strategy TEXT,status TEXT,verified INTEGER,expected INTEGER,source_hash TEXT);
    CREATE TABLE kb_index_manifest(job TEXT,point TEXT,identity TEXT);
    INSERT INTO knowledge_documents VALUES('doc','synthetic.txt','Ready');
    INSERT INTO knowledge_batches VALUES('batch','doc',1,'Passed','Approved','source','Fixed Size');
    INSERT INTO kb_index_jobs VALUES('job','doc','batch','collection','text-embedding-3-small',1536,'Fixed Size','Indexed',4,4,'source');`);
  for(const [id,text,state] of [['a','same text','EXCLUDED'],['b','same text','APPROVED'],['c','pending text','PENDING_APPROVAL'],['d','missing state',null]]) {
    const hash=sha(text),chunk={chunk_id:id,batch_id:'batch',document_id:'doc',chunking_strategy:'Fixed Size',text,content_hash:hash};
    db.prepare('INSERT INTO knowledge_chunks VALUES(?,?,?,?)').run(id,'batch',hash,JSON.stringify(chunk));
    db.prepare('INSERT INTO kb_index_manifest VALUES(?,?,?)').run('job',id,['openai','text-embedding-3-small',1536,hash].join('/'));
    if(state)db.prepare('INSERT INTO knowledge_chunk_approval VALUES(?,?)').run(id,state);
  }
  return {db,eligibility:createApprovalEligibility(db,createRetrievalIndex(db))};
}
test('SQLite approval and existing manifest jointly gate indexed candidates',t=>{
  const f=fixture(t), check=()=>f.eligibility.validate(['a','b','c','d'],'collection','text-embedding-3-small');
  assert.deepEqual([...check().keys()],['b']);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='b'").run();
  assert.equal(check().size,0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM kb_index_manifest').get().n,4);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id='b'").run();
  f.db.prepare("UPDATE kb_index_manifest SET identity='stale' WHERE point='b'").run();
  assert.equal(check().size,0);
  f.db.prepare("DELETE FROM kb_index_manifest WHERE point='b'").run();
  assert.equal(check().size,0);
});
test('bounded widening replaces excluded higher-ranked candidates while preserving threshold and order',async t=>{
  const f=fixture(t),requests=[];
  const hits=[{id:'a',score:.95},{id:'c',score:.9},{id:'b',score:.8},{id:'d',score:.7}];
  const selected=await searchApprovedCandidates({search:async(limit,threshold)=>{requests.push({limit,threshold});return hits.slice(0,limit)},eligibility:f.eligibility,collection:'collection',model:'text-embedding-3-small',topK:1,threshold:.75});
  assert.deepEqual(selected.map(x=>x.id),['b']);
  assert.deepEqual(requests.map(x=>x.limit),[1,2,4]);
  assert(requests.every(x=>x.threshold===.75));
});
test('unknown database state and invalid source content fail closed',t=>{
  const f=fixture(t);f.db.prepare("UPDATE knowledge_chunks SET content_hash='bad' WHERE chunk_id='b'").run();
  assert.equal(f.eligibility.validate(['b'],'collection','text-embedding-3-small').size,0);
  f.db.exec('DROP TABLE knowledge_chunk_approval');
  assert.throws(()=>f.eligibility.validate(['b'],'collection','text-embedding-3-small'));
});
test('eligibility uses one query for one or 100 candidate identifiers',t=>{
  const f=fixture(t);let queries=0;
  const eligibility=createApprovalEligibility(f.db,createRetrievalIndex(f.db),{onQuery:()=>queries++});
  eligibility.validate(['b'],'collection','text-embedding-3-small');assert.equal(queries,1);
  queries=0;eligibility.validate(['b',...Array.from({length:99},(_,i)=>'missing'+i)],'collection','text-embedding-3-small');assert.equal(queries,1);
});
test('isolated actual RAG path sends only approved candidates to a mock adapter',async t=>{
  const f=fixture(t),collection=collections['Fixed Size'];
  f.db.prepare('UPDATE kb_index_jobs SET collection=?').run(collection);
  const index=createRetrievalIndex(f.db), requests=[];
  const store={collection:async()=>{},search:async(_name,_vector,_batches,limit)=>[
    {id:'a',score:.99},{id:'c',score:.98},{id:'b',score:.9},{id:'d',score:.8}
  ].slice(0,limit)};
  const embed={embedOne:async()=>({model:'text-embedding-3-small',tokens:1,durationMs:0,vectors:[Array(1536).fill(.1)]})};
  const retrieval=new RetrievalService(index,embed,()=>store,{approvalEligibility:f.eligibility});
  const adapter={dispatchGuardSupported:true,context:{assess:async()=>({tokens:10,limit:1000})},complete:({messages,dispatchGuard})=>dispatchGuard(()=>{requests.push(messages);return Promise.resolve({text:'Answer [S1]'})})};
  const rag=new RagService(retrieval,async()=>adapter);
  const result=await rag.ask({question:'What is in the document?',enabled:true,strategy:'Fixed Size',topK:1,threshold:null,provider:'openai',model:'gpt-5.6-luna'});
  assert.equal(result.body.sources[0].chunk_id,'b');
  assert.equal(JSON.parse(requests[0][1].content).sources[0].text,'same text');
  assert(!requests[0][1].content.includes('pending text'));
});
test('default retrieval spans newly eligible documents while explicit scope and approval remain enforced',async t=>{
  const f=fixture(t),collection=collections['Fixed Size'];
  f.db.prepare('UPDATE kb_index_jobs SET collection=?').run(collection);
  const requests=[],store={collection:async()=>{},search:async(_name,_vector,_batches,limit,_threshold,ids)=>[{id:'a',score:.99,doc:'doc'},{id:'c',score:.98,doc:'doc'},{id:'b',score:.9,doc:'doc'},{id:'second',score:.8,doc:'doc2'}].filter(hit=>ids.includes(hit.doc)).slice(0,limit)};
  const embed={embedOne:async()=>({model:'text-embedding-3-small',tokens:1,durationMs:0,vectors:[Array(1536).fill(.1)]})};
  const adapter={dispatchGuardSupported:true,context:{assess:async()=>({tokens:10,limit:1000})},complete:({messages,dispatchGuard})=>dispatchGuard(()=>{requests.push(messages);return Promise.resolve({text:'Answer [S1]'})})};
  const rag=new RagService(new RetrievalService(createRetrievalIndex(f.db),embed,()=>store,{approvalEligibility:f.eligibility}),async()=>adapter);
  const query={question:'Synthetic?',enabled:true,strategy:'Fixed Size',topK:5,threshold:null,provider:'openai',model:'gpt-5.6-luna'};
  const initial=await rag.ask(query);assert.deepEqual(initial.body.sources.map(s=>s.chunk_id),['b']);
  f.db.exec("INSERT INTO knowledge_documents VALUES('doc2','second.txt','Ready'); INSERT INTO knowledge_batches VALUES('batch2','doc2',1,'Passed','Approved','source2','Fixed Size');");
  const text='second approved source',hash=sha(text),chunk={chunk_id:'second',batch_id:'batch2',document_id:'doc2',chunking_strategy:'Fixed Size',text,content_hash:hash};
  f.db.prepare('INSERT INTO knowledge_chunks VALUES(?,?,?,?)').run('second','batch2',hash,JSON.stringify(chunk));
  f.db.prepare('INSERT INTO knowledge_chunk_approval VALUES(?,?)').run('second','APPROVED');
  f.db.prepare('INSERT INTO kb_index_jobs VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('job2','doc2','batch2',collection,'text-embedding-3-small',1536,'Fixed Size','Indexed',1,1,'source2');
  f.db.prepare('INSERT INTO kb_index_manifest VALUES(?,?,?)').run('job2','second',['openai','text-embedding-3-small',1536,hash].join('/'));
  const all=await rag.ask(query);assert.deepEqual(all.body.sources.map(s=>s.chunk_id),['b','second']);
  const textSent=requests[1][1].content;assert(textSent.includes('second approved source'));assert(!textSent.includes('pending text'));
  const selected=await rag.ask({...query,documentIds:['doc2']});assert.deepEqual(selected.body.sources.map(s=>s.chunk_id),['second']);
});
test('isolated RAG rebuilds context after exclusion during context assessment',async t=>{
  const f=fixture(t),collection=collections['Fixed Size'];
  f.db.prepare('UPDATE kb_index_jobs SET collection=?').run(collection);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id='a'").run();
  const index=createRetrievalIndex(f.db),store={collection:async()=>{},search:async()=>[{id:'a',score:.99},{id:'b',score:.9}]};
  const embed={embedOne:async()=>({model:'text-embedding-3-small',tokens:1,durationMs:0,vectors:[Array(1536).fill(.1)]})};
  let assessments=0,sent;
  const adapter={dispatchGuardSupported:true,context:{assess:async()=>{if(++assessments===1)f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='a'").run();return {tokens:10,limit:1000}}},complete:({messages,dispatchGuard})=>dispatchGuard(()=>{sent=messages;return Promise.resolve({text:'Answer [S1]'})})};
  const rag=new RagService(new RetrievalService(index,embed,()=>store,{approvalEligibility:f.eligibility}),async()=>adapter);
  const result=await rag.ask({question:'Synthetic?',enabled:true,strategy:'Fixed Size',topK:2,threshold:null,provider:'openai',model:'gpt-5.6-luna'});
  assert.equal(assessments,2);assert.deepEqual(result.body.sources.map(s=>s.chunk_id),['b']);
  assert.equal(JSON.parse(sent[1].content).sources.length,1);
});

test('real adapter guards transport after asynchronous clock and metering preparation',async t=>{
  const originalWindow=globalThis.window,originalFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;});
  for(const scenario of ['normal','rebuild','clock','meter','credential','validation-failure','rag-off']) {
    const f=fixture(t),collection=collections['Fixed Size'];
    f.db.prepare('UPDATE kb_index_jobs SET collection=?').run(collection);
    if(scenario==='rebuild')f.db.prepare("UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id='a'").run();
    const exclude=()=>f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='b'").run();
    let clocks=0,providerCalls=0,meters=[],payloads=[];
    globalThis.window={};
    globalThis.fetch=async()=>{
      clocks++;
      if(scenario==='clock' && clocks===2) {await Promise.resolve();exclude();}
      return new Response(JSON.stringify({timeZone:'UTC',localDateTime:'2026-01-01T00:00:00+00:00'}));
    };
    const credentials={status:async()=>{if(scenario==='credential')exclude();return true;},read:async()=> 'fixture-only'};
    const fetcher=async(_url,init)=>{providerCalls++;const body=JSON.parse(init.body);payloads.push(body);assert(!JSON.stringify(body).includes('pending text'));return new Response(JSON.stringify({model:'gpt-5.6-luna',output:[{type:'message',content:[{type:'output_text',text:'Answer [S1]'}]}],usage:{input_tokens:7,output_tokens:2}}),{status:200});};
    const transport=createSavedProviderTransport(credentials,fetcher);
    const factory=conversationalAdapter(createProviderRegistry(),transport,async()=>true,{guardedTransport:true});
    const index=createRetrievalIndex(f.db),store={collection:async()=>{},search:async()=>scenario==='rebuild'?[{id:'a',score:.99},{id:'b',score:.9}]:[{id:'b',score:.9}]};
    const embed={embedOne:async()=>({model:'text-embedding-3-small',tokens:1,durationMs:0,vectors:[Array(1536).fill(.1)]})};
    const retrieval=new RetrievalService(index,embed,()=>store,{approvalEligibility:f.eligibility});
    const rag=new RagService(retrieval,async(...args)=>{
      const adapter=await factory(...args),complete=adapter.complete;
      if(scenario==='rebuild'){const assess=adapter.context.assess;let calls=0;adapter.context.assess=async(...v)=>{const result=await assess(...v);if(++calls===1)f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='a'").run();return result;};}
      adapter.complete=input=>complete({...input,onMeter:async m=>{meters.push({id:m.id,status:m.status});if(scenario==='meter'&&m.status==='running')exclude();if(scenario==='validation-failure'&&m.status==='running')f.db.exec('DROP TABLE knowledge_chunk_approval');await input.onMeter?.(m)}});
      return adapter;
    });
    const result=await rag.ask({question:'Synthetic?',enabled:scenario!=='rag-off',strategy:'Fixed Size',topK:scenario==='rebuild'?2:1,threshold:null,provider:'openai',model:'gpt-5.6-luna'});
    assert.equal(providerCalls,['normal','rebuild','rag-off'].includes(scenario)?1:0,scenario);
    assert.equal(new Set(meters.map(m=>m.id)).size,1,scenario);
    assert.equal(meters.at(-1).status,['normal','rebuild','rag-off'].includes(scenario)?'completed':'failed',scenario);
    assert.equal(result.status,['normal','rebuild','rag-off'].includes(scenario)?200:502,scenario);
    if(scenario==='normal'){assert.equal(result.body.stats.inputTokens,7);assert(JSON.stringify(payloads[0]).includes('same text'));}
    if(scenario==='rebuild'){assert.deepEqual(result.body.sources.map(s=>s.chunk_id),['b']);assert.equal(providerCalls,1);}
  }
});
test('dispatch lock serializes a competing approval writer through transport invocation',async t=>{
  const f=fixture(t),dir=mkdtempSync(join(tmpdir(),'approval-boundary-')),path=join(dir,'fixture.sqlite');
  await backup(f.db,path);const a=new DatabaseSync(path),b=new DatabaseSync(path);
  t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true})});
  const eligibility=createApprovalEligibility(a,createRetrievalIndex(a)),sources=[{...JSON.parse(a.prepare("SELECT payload FROM knowledge_chunks WHERE chunk_id='b'").get().payload)}];
  let invoked=0;
  await eligibility.dispatch(sources,'collection','text-embedding-3-small',()=>{
    assert.throws(()=>b.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='b'").run(),/locked/i);
    invoked++;return Promise.resolve();
  });
  assert.equal(invoked,1);
  b.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='b'").run();
  assert.throws(()=>eligibility.dispatch(sources,'collection','text-embedding-3-small',()=>{invoked++}),/Approval changed/);
  assert.equal(invoked,1);
});

test('all RAG conversational providers enforce the guard at the saved transport boundary',async t=>{
  const endpoints={openai:'https://api.openai.com/v1/responses','opencode-console':'https://opencode.ai/inference/openai/v1/chat/completions','opencode-console':'https://opencode.ai/inference/openai/v1/chat/completions'};
  for(const provider of Object.keys(endpoints)) for(const exclude of [false,true]) {
    const f=fixture(t),collection=collections['Fixed Size'],model=provider==='openai'?'gpt-5.6-luna':'fixture-model';
    f.db.prepare('UPDATE kb_index_jobs SET collection=?').run(collection);
    const registry={modelOptionsFor:()=>[model],endpointFor:id=>endpoints[id],originalEndpointFor:id=>endpoints[id],capabilitiesFor:()=>({structuredOutput:true,maxOutputTokens:1000}),get:()=>({limits:()=>({contextWindow:100000,maxOutputTokens:1000})})};
    let providerCalls=0;
    const credentials={status:async()=>{if(exclude)f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id='b'").run();return true;},read:async()=> 'fixture-only'};
    const fetcher=async(_url,init)=>{providerCalls++;assert(JSON.stringify(JSON.parse(init.body)).includes('same text'));return new Response(JSON.stringify(provider==='openai'?{model,output:[{type:'message',content:[{type:'output_text',text:'Answer [S1]'}]}]}:{model,choices:[{message:{content:'Answer [S1]'},finish_reason:'stop'}]}),{status:200});};
    const transport=createSavedProviderTransport(credentials,fetcher),index=createRetrievalIndex(f.db);
    const store={collection:async()=>{},search:async()=>[{id:'b',score:.9}]};
    const embed={embedOne:async()=>({model:'text-embedding-3-small',tokens:1,durationMs:0,vectors:[Array(1536).fill(.1)]})};
    const rag=new RagService(new RetrievalService(index,embed,()=>store,{approvalEligibility:f.eligibility}),conversationalAdapter(registry,transport,async()=>true,{guardedTransport:true}));
    const result=await rag.ask({question:'Synthetic?',enabled:true,strategy:'Fixed Size',topK:1,threshold:null,provider,model});
    assert.equal(providerCalls,exclude?0:1,provider);
    assert.equal(result.status,exclude?502:200,provider);
  }
});
test('unguarded transports fail closed for RAG but remain usable with RAG disabled',async t=>{
  const f=fixture(t),collection=collections['Fixed Size'];f.db.prepare('UPDATE kb_index_jobs SET collection=?').run(collection);
  const index=createRetrievalIndex(f.db),store={collection:async()=>{},search:async()=>[{id:'b',score:.9}]};
  const embed={embedOne:async()=>({model:'text-embedding-3-small',tokens:1,durationMs:0,vectors:[Array(1536).fill(.1)]})};let calls=0;
  const adapter={context:{assess:async()=>({tokens:10,limit:1000})},complete:async()=>{calls++;return {text:'Answer'}}};
  const rag=new RagService(new RetrievalService(index,embed,()=>store,{approvalEligibility:f.eligibility}),async()=>adapter);
  const q={question:'Synthetic?',enabled:true,strategy:'Fixed Size',topK:1,threshold:null,provider:'openai',model:'gpt-5.6-luna'};
  const guarded=await rag.ask(q);assert.equal(guarded.status,503);assert.match(guarded.body.error,/Guarded provider dispatch/);assert.equal(calls,0);
  const direct=await rag.ask({...q,enabled:false});assert.equal(direct.status,200);assert.equal(calls,1);
});
test('candidate audit records identifiers and rejection without excluded content',async()=>{
  const {searchApprovedCandidates}=await import('./knowledge-approval-retrieval.mjs');let observed;
  const result=await searchApprovedCandidates({search:async()=>[{id:'excluded',score:.99},{id:'approved',score:.9}],eligibility:{validate:()=>new Map([['approved',{text:'allowed'}]])},collection:'test',model:'test',topK:1,threshold:null,onCandidates:items=>{observed=items;}});
  assert.equal(result[0].id,'approved');assert.equal(observed[0].accepted,false);assert.equal(observed[0].chunk_id,'excluded');assert.equal(Object.hasOwn(observed[0],'text'),false);
});
test('candidate audit retains only non-sensitive identifiers if SQLite validation fails',async()=>{
 const {searchApprovedCandidates}=await import('./knowledge-approval-retrieval.mjs');let audit;
 await assert.rejects(searchApprovedCandidates({search:async()=>[{id:'candidate',score:.9,payload:{text:'private'}}],eligibility:{validate(){throw Error('offline');}},collection:'test',model:'test',topK:1,threshold:null,onCandidates:items=>{audit=items;}}));
 assert.deepEqual(audit,[{chunk_id:'candidate',score:.9,rank:1,accepted:null,rejection_reason:'Eligibility not verified'}]);
});
