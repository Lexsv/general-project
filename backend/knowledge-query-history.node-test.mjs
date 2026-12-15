import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createQueryHistory } from './knowledge-query-history.mjs';
import { RagService } from './knowledge-rag.mjs';

test('RAG and non-RAG executions retain independent immutable snapshots and unknown usage',async()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);let searches=0;
 const retrieval={checkCurrent:()=>{},retrieve:async()=>{searches++;return [{ref:'S1',chunk_id:'chunk',document_id:'doc',text:'synthetic source',score:.8}];}};
 const adapter=async()=>({context:{assess:async()=>({tokens:2,limit:100})},complete:async({onMeter})=>{await onMeter({actualInputTokens:3,actualOutputTokens:null,estimatedRequestCost:null});return {text:'Answer [S1]'};}});
 const service=new RagService(retrieval,adapter,undefined,history);
 const base={question:'Synthetic question?',provider:'openai',model:'test',enabled:true,strategy:'Fixed Size',topK:2,threshold:null};
 assert.equal((await service.ask(base)).status,200);
 assert.equal((await service.ask({...base,enabled:false})).status,200);
 assert.equal(searches,1);
 const rows=history.list().items;assert.equal(rows.length,2);
 const rag=rows.find(r=>r.request.enabled);assert.equal(rag.result.sources[0].text,'synthetic source');assert.equal(rag.result.stats.outputTokens,null);
 assert.equal(rows.find(r=>!r.request.enabled).request.strategy,null);
 assert.equal(createQueryHistory(db).list().total,2);db.close();
});
test('failed requests are recorded and history writes never repeat provider calls',async()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);let calls=0;
 const service=new RagService({},async()=>({context:{assess:async()=>({tokens:2,limit:100})},complete:async()=>{calls++;throw Error('provider failure');}}),undefined,history);
 const result=await service.ask({question:'Synthetic?',provider:'openai',model:'test',enabled:false});
 assert.equal(result.status,502);assert.equal(history.list().items[0].status,'failed');assert.equal(calls,1);db.close();
});
test('persistence failure after an answer reports a warning and never repeats the provider request',async()=>{
 let calls=0;const history={begin:()=> 'id',finish:()=>{throw Error('disk unavailable');}};
 const service=new RagService({},async()=>({context:{assess:async()=>({tokens:1,limit:10})},complete:async()=>{calls++;return {text:'Synthetic answer'};}}),undefined,history);
 const result=await service.ask({question:'Synthetic?',provider:'openai',model:'test',enabled:false});
 assert.equal(result.status,200);assert.match(result.body.historyWarning,/could not be saved/);assert.equal(calls,1);
});
test('history store recovers abandoned records as interrupted',()=>{
 const db=new DatabaseSync(':memory:');const history=createQueryHistory(db);const id=history.begin({question:'?',provider:'openai',model:'test',enabled:false});
 db.prepare('UPDATE knowledge_query_history SET owner=2147483647 WHERE id=?').run(id);
 const restarted=createQueryHistory(db);assert.equal(restarted.list().items[0].status,'interrupted');db.close();
});
test('history search and paging use stored question snapshots',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 for(const question of ['Alpha one','Beta','ALPHA two']) history.begin({question,provider:'openai',model:'test',enabled:false});
 const page=history.list({search:'alpha',limit:1,offset:0});assert.equal(page.total,2);assert.equal(page.items.length,1);
 assert.notEqual(history.list({search:'alpha',limit:1,offset:1}).items[0].id,page.items[0].id);db.close();
});
test('overview counts recorded modes and preserves unavailable usage',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 const direct=history.begin({question:'One?',provider:'openai',model:'test',enabled:false});history.finish(direct,{answer:'a',stats:{enabled:false,inputTokens:3,outputTokens:null,totalCost:null,totalMs:10}});
 const rag=history.begin({question:'Two?',provider:'openai',model:'test',enabled:true,strategy:'Fixed Size',topK:2,threshold:null});history.finish(rag,{answer:'b',stats:{enabled:true,retrieved:2,inputTokens:7,outputTokens:4,embeddingTokens:2,embeddingModel:'text-embedding-3-small',embeddingCost:0,llmMs:5,llmCost:.01,totalCost:.01,totalMs:20}});
 const data=history.overview();assert.equal(data.executions,2);assert.equal(data.rag,1);assert.equal(data.direct,1);assert.equal(data.input_tokens,10);assert.equal(data.output_tokens,4);assert.equal(data.known_cost_count,1);assert.equal(data.average_ms,15);db.close();
});
test('completed history survives reopening a separate SQLite connection',async()=>{
 const {mkdtempSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const path=join(mkdtempSync(join(tmpdir(),'rag-history-')),'history.sqlite');let db=new DatabaseSync(path),history=createQueryHistory(db);
 const id=history.begin({question:'Persistent synthetic question',provider:'openai',model:'test',enabled:false});history.finish(id,{answer:'Synthetic answer',sources:[],stats:{inputTokens:null,outputTokens:null}});db.close();
 db=new DatabaseSync(path);history=createQueryHistory(db);const record=history.list().items[0];assert.equal(record.id,id);assert.equal(record.result.answer,'Synthetic answer');assert.equal(record.result.stats.inputTokens,null);db.close();
});
test('filtered history and aggregates share scope with deterministic sorting',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 for(const [question,enabled,strategy,cost] of [['Alpha',true,'Fixed Size',.2],['Beta',true,'Structure-based',.1],['Gamma',false,null,null]]){
  const id=history.begin({question,provider:'openai',model:'test',enabled,strategy,topK:2,threshold:null});
  history.finish(id,{answer:'Synthetic',sources:[],stats:{enabled,selectedDocuments:enabled?[{id:'doc-1'}]:[],retrieved:enabled?1:0,inputTokens:2,outputTokens:3,llmMs:1,llmCost:cost,totalCost:cost,totalMs:4}});
 }
 assert.equal(history.list({rag:true}).total,2);assert.equal(history.overview({rag:true}).executions,2);
 assert.equal(history.list({strategy:'Fixed Size'}).total,1);assert.equal(history.list({documentId:'doc-1'}).total,2);
 assert.equal(history.list({provider:'openai',model:'test',status:'completed'}).total,3);
 assert.equal(history.list({sort:'cost',direction:'asc'}).items[0].request.question,'Beta');
 assert.equal(history.list({search:'alp'}).items[0].request.question,'Alpha');db.close();
});
test('comparison groups only sufficiently documented matching strategy executions',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 const add=(strategy,source='same',question='Synthetic?')=>{const enabled=!!strategy,id=history.begin({question,enabled,strategy,provider:'openai',model:'m',topK:5,threshold:null});history.finish(id,{answer:'answer',stats:{enabled,generationParameters:{maxOutputTokens:32},indexRevision:enabled?[{document_id:'doc',source_hash:source}]:[],embeddingModel:'text-embedding-3-small',llmMs:5,totalMs:6}});return id;};
 const f=add('Fixed Size'),s=add('Structure-based'),other=add('Fixed Size','different'),direct=add(null);
 const result=history.matches();assert.deepEqual(result.candidateMatches,[{fixed:[f],structured:[s]}]);assert.deepEqual(result.verified,[]);assert.equal(result.manualComparisons.length,1);assert.deepEqual(result.manualComparisons[0].direct,[direct]);assert.deepEqual([...result.manualComparisons[0].fixed].sort(),[f,other].sort());assert.deepEqual(result.manualComparisons[0].structured,[s]);assert.deepEqual(result.unmatched,[other]);assert.deepEqual(result.insufficient,[direct]);db.close();
});
test('captured pricing and partial usage remain historical when later pricing changes',async()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);let price={currency:'USD',inputPerMillion:2,outputPerMillion:4,source:'openai-model-page',asOf:'2026-01-01'};
 const service=new RagService({},async()=>({context:{assess:async()=>({tokens:1,limit:100})},complete:async({onMeter})=>{await onMeter({actualInputTokens:10,actualOutputTokens:5,actualPricing:price,estimatedRequestCost:.00004});return {text:'answer'};}}),undefined,history);
 await service.ask({question:'Synthetic price?',provider:'openai',model:'test',enabled:false});price={...price,inputPerMillion:100};
 const stats=history.list().items[0].result.stats;assert.equal(stats.pricingSnapshot.llm.inputPerMillion,2);assert.equal(stats.llmInputCost,.00002);assert.equal(stats.llmOutputCost,.00002);assert.equal(stats.totalLlmTokens,15);db.close();
});
test('filtered CSV export uses history filters and neutralizes formula-like questions',async()=>{
 const {queryHistoryRoutes}=await import('./knowledge-query-history.mjs');const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 for(const q of ['=SUM(A1)','Other']){const id=history.begin({question:q,enabled:false,provider:'openai',model:'test'});history.finish(id,{answer:'synthetic',stats:{enabled:false}});}
 const route=queryHistoryRoutes(history),req={method:'GET',url:'/api/knowledge/query-history/export?search=SUM',headers:{host:'127.0.0.1:1','x-day18-ui':'knowledge'},socket:{remoteAddress:'127.0.0.1'}};let response;
 await route(req,'/api/knowledge/query-history/export',(status,body,options)=>{response={status,body,options};});
 assert.equal(response.status,200);assert.match(response.options.contentType,/text\/csv/);assert.match(response.body,/"'=SUM\(A1\)"/);assert.doesNotMatch(response.body,/Other/);db.close();
});
test('isolated backend exposes filtered history and CSV after process restart',async()=>{
 const {createSessionServer}=await import('../tests/admin-server.mjs');const {mkdtempSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {once}=await import('node:events');
 const path=join(mkdtempSync(join(tmpdir(),'history-http-')),'isolated.sqlite');let app,base;
 const start=async()=>{app=createSessionServer(path,{schedulerOptions:{pollMs:2147483647}});app.listen(0,'127.0.0.1');await once(app,'listening');base='http://127.0.0.1:'+app.address().port;};
 const stop=async()=>{const closed=once(app,'close');app.close();await closed;};
 try{await start();const db=new DatabaseSync(path),history=createQueryHistory(db),id=history.begin({question:'=Synthetic?',enabled:false,provider:'openai',model:'test'});history.finish(id,{answer:'Synthetic',stats:{enabled:false,inputTokens:1,outputTokens:2,totalMs:3}});db.close();await stop();await start();
  const options={headers:{'X-Day18-UI':'knowledge'}};const detail=await fetch(base+'/api/knowledge/query-history/'+id,options);assert.equal(detail.status,200);assert.equal((await detail.json()).result.answer,'Synthetic');const res=await fetch(base+'/api/knowledge/query-history?rag=false&search=Synthetic',options);assert.equal(res.status,200);assert.equal((await res.json()).total,1);
  const csv=await fetch(base+'/api/knowledge/query-history/export?rag=false&search=Synthetic',options);assert.match(csv.headers.get('content-type'),/text\/csv/);assert.match(await csv.text(),/"'=Synthetic\?"/);
  const bad=await fetch(base+'/api/knowledge/query-history?sort=unexpected',options);assert.equal(bad.status,400);
 }finally{if(app?.listening)await stop();}
});
test('free prices remain zero while unavailable and partial costs remain unknown',async()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db),price={currency:'USD',inputPerMillion:0,outputPerMillion:0,source:'opencode-catalog',asOf:'2026-01-01'};
 for(const [question,meter] of [['Free?',{actualInputTokens:2,actualOutputTokens:3,actualPricing:price,estimatedRequestCost:0}],['Partial?',{actualInputTokens:2,actualOutputTokens:null,actualPricing:price}],['Unknown?',{}]]){
  const service=new RagService({},async()=>({context:{assess:async()=>({tokens:1,limit:100})},complete:async({onMeter})=>{await onMeter(meter);return {text:'answer'};}}),undefined,history);
  await service.ask({question,provider:'openai',model:'test',enabled:false});
 }
 const rows=history.list().items,find=q=>rows.find(r=>r.request.question===q).result.stats;
 assert.equal(find('Free?').totalCost,0);assert.equal(find('Partial?').totalCost,null);assert.equal(find('Partial?').totalLlmTokens,null);assert.equal(find('Unknown?').pricingSnapshot.llm,null);db.close();
});
test('aggregates do not combine incompatible currencies',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 for(const [currency,cost] of [['USD',1],['EUR',2]]) {const id=history.begin({question:currency,provider:'openai',model:'m',enabled:false});history.finish(id,{answer:'a',stats:{enabled:false,llmMs:1,llmCost:cost,totalCost:cost,currency}});}
 const overview=history.overview();assert.equal(overview.known_cost,1);assert.equal(overview.known_cost_count,1);assert.equal(overview.unknown_cost_count,1);
 assert.equal(history.list().items.find(r=>r.request.question==='EUR').result.stats.currency,'EUR');assert.deepEqual(history.list({sort:'cost',direction:'asc'}).items.map(r=>r.request.question),['USD','EUR']);db.close();
});
test('retrieval snapshots preserve counts, local context estimates and timing after source changes',async()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);let sourceText='Synthetic approved evidence';
 const retrieval={checkCurrent:()=>{},retrieve:async(_q,stats)=>{stats.embeddingTokens=4;stats.embeddingTokenSource='provider-reported';stats.embeddingMs=1;stats.retrievalMs=2;stats.rawCandidateCount=2;stats.acceptedCandidateCount=1;stats.rawCandidates=[{chunk_id:'excluded',score:.9,accepted:false},{chunk_id:'approved',score:.8,accepted:true}];return [{ref:'S1',chunk_id:'approved',document_id:'doc',text:sourceText,score:.8}];}};
 const adapter=async()=>({context:{assess:async()=>({tokens:2,limit:100})},complete:async({onMeter})=>{await onMeter({actualInputTokens:10,actualOutputTokens:4,estimatedRequestCost:null});return {text:'Synthetic [S1]'};}});
 const service=new RagService(retrieval,adapter,undefined,history);await service.ask({question:'Synthetic?',provider:'openai',model:'test',enabled:true,strategy:'Fixed Size',topK:2,threshold:null});sourceText='changed';
 const result=history.list().items[0].result,s=result.stats;assert.equal(s.rawCandidateCount,2);assert.equal(s.acceptedCandidateCount,1);assert.equal(s.contextIncluded,1);assert.equal(s.embeddingTokenSource,'provider-reported');assert.ok(s.contextTokens>0);assert.match(s.contextTokenMethod,/local/);assert.equal(result.sources[0].text,'Synthetic approved evidence');assert.equal(s.rawCandidates[0].included_in_context,false);assert.equal(s.rawCandidates[1].included_in_context,true);assert.ok(s.contextMs>=0);assert.ok(s.llmMs>=0);assert.ok(s.totalMs>=s.contextMs+s.llmMs);db.close();
});
test('mixed currencies within one execution cannot produce an aggregate total',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db),id=history.begin({question:'Mixed?',provider:'p',model:'m',enabled:true,strategy:'Fixed Size',topK:1,threshold:null});
 history.finish(id,{answer:'a',stats:{enabled:true,embeddingModel:'model',embeddingTokens:2,embeddingCost:1,llmMs:1,llmCost:2,totalCost:3,pricingSnapshot:{llm:{currency:'EUR'},embedding:{currency:'USD'}}}});
 const stats=history.read(id).result.stats;assert.equal(stats.totalCost,null);assert.equal(stats.currency,null);assert.equal(stats.embeddingCost,1);assert.equal(stats.llmCost,2);assert.equal(history.overview().known_cost_count,0);db.close();
});
test('all history endpoints apply matching compound filters',async()=>{
 const {queryHistoryRoutes}=await import('./knowledge-query-history.mjs');const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 for(const [provider,question] of [['p','Keep?'],['q','Drop?']]){const id=history.begin({question,provider,model:'m',enabled:true,strategy:'Fixed Size',topK:1,threshold:null});history.finish(id,{answer:'a',stats:{enabled:true,selectedDocuments:[{id:'doc'}],generationParameters:{maxOutputTokens:10},indexRevision:[{document_id:'doc',source_hash:'hash'}],embeddingModel:'model',retrieved:1,llmMs:1,totalMs:5}});}
 const route=queryHistoryRoutes(history),headers={host:'127.0.0.1:1','x-day18-ui':'knowledge'},socket={remoteAddress:'127.0.0.1'},qs='?provider=p&rag=true&strategy=Fixed%20Size&documentId=doc&status=completed';
 const get=async(path)=>{let output;await route({method:'GET',url:path+qs,headers,socket},path,(status,body)=>{output={status,body};});assert.equal(output.status,200);return output.body;};
 const list=await get('/api/knowledge/query-history'),overview=await get('/api/knowledge/query-history/overview'),matches=await get('/api/knowledge/query-history/matches'),csv=await get('/api/knowledge/query-history/export');
 assert.equal(list.total,1);assert.equal(overview.executions,1);assert.deepEqual(matches.unmatched,[list.items[0].id]);assert.match(csv,/Keep\?/);assert.doesNotMatch(csv,/Drop\?/);db.close();
});
test('query embedding timing and token provenance distinguish reported usage from missing usage',async()=>{
 const {embedQuestion}=await import('./knowledge-embedding-service.mjs');const profile={provider:'openai',model:'text-embedding-3-small',dimensions:1536};
 for(const tokens of [5,null]){const stats={};const vector=await embedQuestion({embedOne:async()=>({model:profile.model,vectors:[Array(1536).fill(.1)],tokens,durationMs:0})},profile,'Synthetic question',stats);assert.equal(vector.length,1536);assert.equal(stats.embeddingTokens,tokens);assert.equal(stats.embeddingTokenSource,tokens===null?null:'provider-reported');assert.ok(stats.embeddingMs>=0);}
});
test('stage-aware token totals normalize prior analysis snapshots without changing stored history',()=>{
 const db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 const insert=(name,status,result)=>{const id=history.begin({question:name,provider:'openai',model:'synthetic',enabled:true,queryAnalysis:name!=='legacy'});db.prepare('UPDATE knowledge_query_history SET status=?,result=? WHERE id=?').run(status,JSON.stringify(result),id);return id;};
 const legacy=insert('legacy','completed',{stats:{inputTokens:40,outputTokens:10,totalLlmTokens:50,llmMs:1}});
 const analyzed=insert('analysis-old','completed',{queryAnalysis:{enabled:true,status:'succeeded',usage:{inputTokens:100,outputTokens:30,totalTokens:130}},stats:{inputTokens:40,outputTokens:10,totalLlmTokens:50,llmMs:1}});
 const failed=insert('failed','failed',{queryAnalysis:{enabled:true,status:'failed',usage:{totalTokens:130}},stats:{llmMs:null}});
 const partial=insert('partial','failed',{queryAnalysis:{enabled:true,status:'failed',usage:{inputTokens:100}},stats:{llmMs:null}});
 const before=db.prepare('SELECT * FROM knowledge_query_history ORDER BY id').all();
 assert.equal(history.read(legacy).result.stats.totalLlmTokens,50);assert.equal(history.read(analyzed).result.stats.totalLlmTokens,180);assert.equal(history.read(failed).result.stats.totalLlmTokens,130);assert.equal(history.read(partial).result.stats.totalLlmTokens,null);
 const overview=history.overview();assert.equal(overview.total_llm_tokens,360);assert.equal(overview.average_total_llm_tokens,120);assert.equal(overview.measured_total_llm_tokens,3);assert.equal(overview.input_tokens,280);assert.equal(overview.output_tokens,50);
 const list=history.list({sort:'tokens',direction:'desc'});assert.deepEqual(list.items.map(row=>row.id),[analyzed,failed,legacy,partial]);assert.deepEqual(db.prepare('SELECT * FROM knowledge_query_history ORDER BY id').all(),before);
 db.close();
});
test('final review: CSV uses shared execution-wide usage for analysis, failed, partial, disabled and legacy records',async()=>{
 const {queryHistoryRoutes}=await import('./knowledge-query-history.mjs'),db=new DatabaseSync(':memory:'),history=createQueryHistory(db);
 const snapshot=(enabled=true,usage={inputTokens:100,outputTokens:30,totalTokens:130},status='succeeded')=>({enabled,status,usage});
 const cases=[
  {name:'analysis',analysis:snapshot(),stats:{inputTokens:40,outputTokens:10,llmMs:1},expected:['140','40']},
  {name:'disabled',analysis:snapshot(false),stats:{inputTokens:40,outputTokens:10,llmMs:1},expected:['40','10']},
  {name:'failed-analysis',error:'Query Analysis failed',analysis:snapshot(true,undefined,'failed'),stats:{inputTokens:null,outputTokens:null,llmMs:null},expected:['100','30']},
  {name:'failed-answer',error:'Answer failed',analysis:snapshot(),stats:{inputTokens:40,outputTokens:10,llmMs:1},expected:['140','40']},
  {name:'partial',analysis:snapshot(true,{inputTokens:100,outputTokens:null,totalTokens:null}),stats:{inputTokens:40,outputTokens:10,llmMs:1},expected:['140','']},
  {name:'total-only',analysis:snapshot(true,{inputTokens:null,outputTokens:null,totalTokens:130}),stats:{inputTokens:null,outputTokens:null,answerTotalTokens:50,llmMs:1},expected:['','']},
  {name:'legacy, "quoted"',stats:{inputTokens:40,outputTokens:10,totalLlmTokens:50,llmMs:1},expected:['40','10']},
 ];
 for(const c of cases){const id=history.begin({question:c.name,queryAnalysis:c.analysis?.enabled,enabled:true,provider:'openai',model:'fixture'});history.finish(id,{error:c.error,queryAnalysis:c.analysis,stats:c.stats});}
 const before=db.prepare('SELECT * FROM knowledge_query_history ORDER BY id').all();
 const route=queryHistoryRoutes(history),req={method:'GET',url:'/api/knowledge/query-history/export',headers:{host:'127.0.0.1:1','x-day18-ui':'knowledge'},socket:{remoteAddress:'127.0.0.1'}};let response;
 await route(req,'/api/knowledge/query-history/export',(status,body)=>response={status,body});assert.equal(response.status,200);
 const rows=response.body.split('\r\n').map(line=>[...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match=>match[1].replaceAll('""','"'))),header=rows.shift();
 for(const c of cases){const row=rows.find(row=>row[header.indexOf('Question')]===c.name);assert(row);assert.deepEqual([row[header.indexOf('Input tokens')],row[header.indexOf('Output tokens')]],c.expected,c.name);}
 assert.equal(header.length,14);assert.deepEqual(db.prepare('SELECT * FROM knowledge_query_history ORDER BY id').all(),before);db.close();
});
