import { llmUsage } from "../shared/knowledge-llm-usage.ts";
import { randomUUID } from 'node:crypto';
import { ragConfig } from '../shared/knowledge-rag-config.ts';
import { localUiRequest, readConfig } from './mcp-routes.mjs';
import { executionSnapshot } from './knowledge-execution-snapshot.mjs';

const SORTS={timestamp:'started_at',retrieved:"json_extract(result,'$.stats.retrieved')",similarity:"CASE WHEN coalesce(json_extract(request,'$.retrievalMode'),'vector')='vector' THEN (SELECT avg(CAST(json_extract(value,'$.score') AS REAL)) FROM json_each(result,'$.sources')) END",tokens:"kb_history_llm_tokens(result,'totalLlmTokens')",cost:"CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END",duration:"json_extract(result,'$.stats.totalMs')"};
function filters(input={}) {
  const conditions=[],args=[];
  const add=(condition,value)=>{conditions.push(condition);args.push(value);};
  if(input.search) add("instr(lower(json_extract(request,'$.question')),lower(?))>0",input.search);
  if(input.from!=null) add('started_at>=?',input.from);
  if(input.to!=null) add('started_at<=?',input.to);
  if(input.rag!=null) add("json_extract(request,'$.enabled')=?",input.rag?1:0);
  for(const [key,path] of [['strategy','strategy'],['provider','provider'],['model','model']]) if(input[key])add(`json_extract(request,'$.${path}')=?`,input[key]);
  if(input.status)add('status=?',input.status);
  if(input.documentId)add("EXISTS(SELECT 1 FROM json_each(result,'$.stats.selectedDocuments') WHERE json_extract(value,'$.id')=?)",input.documentId);
  return {where:conditions.length?'WHERE '+conditions.join(' AND '):'',args};
}
function parseParams(params) {
  const result={};
  for(const key of ['search','strategy','provider','model','status','documentId']) {const value=params.get(key);if(value){if(value.length>1000)throw Error('Invalid filter.');result[key]=value;}}
  for(const key of ['from','to']) if(params.has(key)){const value=Number(params.get(key));if(!Number.isSafeInteger(value)||value<0)throw Error('Invalid date.');result[key]=value;}
  if(result.from!=null&&result.to!=null&&result.from>result.to)throw Error('Invalid date range.');
  if(params.has('rag')){const value=params.get('rag');if(!['true','false'].includes(value))throw Error('Invalid RAG mode.');result.rag=value==='true';}
  if(result.strategy&&!['Fixed Size','Structure-based'].includes(result.strategy))throw Error('Invalid strategy.');
  if(result.status&&!['running','completed','failed','interrupted'].includes(result.status))throw Error('Invalid status.');
  const sort=params.get('sort')??'timestamp',direction=params.get('direction')??'desc';
  if(!Object.hasOwn(SORTS,sort)||!['asc','desc'].includes(direction))throw Error('Invalid sorting.');
  result.sort=sort;result.direction=direction;return result;
}
function csvCell(value) {
  const text=value==null?'':String(value),safe=/^[\s]*[=+@-]/.test(text)||/^[\t\r]/.test(text)?"'"+text:text;
  return '"'+safe.replaceAll('"','""')+'"';
}
// Snapshots deliberately contain only application data, never request headers or credentials.
function decodeRecord(row) {
  if(!row)return null;
  const result=row.result?JSON.parse(row.result):null;
  if(result?.stats)result.stats={...result.stats,...llmUsage(result.stats,result.queryAnalysis)};
  return {...row,request:JSON.parse(row.request),result};
}
export function createQueryHistory(db) {
  // Derived read-only values allow old analysis snapshots to aggregate correctly,
  // without rewriting any historical records or maintaining a second schema.
  db.function("kb_history_llm_tokens",{deterministic:true},(json,field)=>{
    if(json===null)return null;
    const result=JSON.parse(json);
    return llmUsage(result?.stats??{},result?.queryAnalysis)[field]??null;
  });
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_query_history(
    id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, finished_at INTEGER,
    owner INTEGER, status TEXT NOT NULL, request TEXT NOT NULL CHECK(json_valid(request)),
    result TEXT CHECK(result IS NULL OR json_valid(result))
  ); CREATE INDEX IF NOT EXISTS knowledge_query_history_started ON knowledge_query_history(started_at DESC);`);
  for (const row of db.prepare("SELECT DISTINCT owner FROM knowledge_query_history WHERE status='running' AND owner IS NOT NULL").all()) {
    let dead=false; try { process.kill(row.owner,0); } catch(e) { dead=e.code==='ESRCH'; }
    if(dead) db.prepare("UPDATE knowledge_query_history SET status='interrupted',finished_at=?,owner=NULL WHERE status='running' AND owner=?").run(Date.now(),row.owner);
  }
  const insert=db.prepare('INSERT INTO knowledge_query_history(id,started_at,owner,status,request) VALUES(?,?,?,?,?)');
  const finish=db.prepare("UPDATE knowledge_query_history SET status=?,result=?,finished_at=?,owner=NULL WHERE id=? AND status='running'");
  return {
    clear() {
      db.exec('SAVEPOINT clear_query_history');
      try {
        const {changes}=db.prepare('DELETE FROM knowledge_query_history').run();
        db.exec('RELEASE clear_query_history');
        return {deleted:Number(changes)};
      } catch(error) {
        db.exec('ROLLBACK TO clear_query_history; RELEASE clear_query_history');
        throw error;
      }
    },
    begin(q) {
      const id=q.executionId??randomUUID();
      const request={queryAnalysis:q.queryAnalysis===true,retrievalMode:q.enabled?(q.retrievalMode??"vector"):null,question:q.question,provider:q.provider,model:q.model,enabled:q.enabled,strategy:q.enabled?q.strategy:null,topK:q.enabled?(q.retrievalMode==='hybrid'?q.finalTopK:q.topK):null,...(q.enabled&&q.retrievalMode==='hybrid'?{vectorTopK:q.vectorTopK,lexicalTopK:q.lexicalTopK,finalTopK:q.finalTopK}:{}),threshold:q.enabled?q.threshold:null,documentIds:q.enabled?(q.documentIds??null):null,generationParameters:{configuredMaxOutputTokens:ragConfig.maxOutputTokens}};
      insert.run(id,Date.now(),process.pid,'running',JSON.stringify(request));return id;
    },
    progress(id,body) {
      db.prepare("UPDATE knowledge_query_history SET result=? WHERE id=? AND status='running'").run(JSON.stringify(executionSnapshot(body)),id);
    },
    finish(id,body) {
      const original=body.stats??{};
      const stats={...original,
        ...llmUsage(original,body.queryAnalysis),
        embeddingCost:original.retrievalMode==='hybrid' ? original.embeddingCost??null : original.retrievalMode==='lexical' ? 0 : original.enabled && original.embeddingTokens == null ? null : original.enabled ? original.embeddingCost??null : null,
        llmCost:original.llmMs == null ? null : original.llmCost??null,
        totalCost:original.totalCost??null,
        pricingSnapshot:original.pricingSnapshot ?? null, currency:original.totalCost == null ? null : (original.currency ?? original.pricingSnapshot?.llm?.currency ?? original.pricingSnapshot?.embedding?.currency ?? 'USD'),
        tokenUsageSource: original.inputTokens != null || original.outputTokens != null || original.answerTotalTokens != null ? 'provider-reported' : null};
      const llmCurrency=original.pricingSnapshot?.llm?.currency,embeddingCurrency=original.pricingSnapshot?.embedding?.currency;
      if(original.enabled && llmCurrency && embeddingCurrency && llmCurrency!==embeddingCurrency){stats.totalCost=null;stats.currency=null;}
      if(original.enabled && original.embeddingModel && original.embeddingTokens==null)stats.totalCost=null;
      if(original.llmMs != null && original.llmCost==null)stats.totalCost=null;
      if(!original.queryAnalysisEnabled && original.llmMs == null && (!original.enabled || original.embeddingTokens==null))stats.totalCost=null;
      if(stats.totalCost==null)stats.currency=null;
      const result={queryAnalysis:executionSnapshot(body.queryAnalysis??null),stage:body.stage??null,warning:body.warning??null,answer:body.answer??null,error:body.error??null,detail:body.detail??null,insufficient:body.insufficient??false,sources:body.sources??[],stats,
        quotationValidation:executionSnapshot(body.quotationValidation??null),citationWarning:body.citationWarning??null,modelResponse:executionSnapshot(body.modelResponse??null),
        candidates:body.candidates??null,providerRequest:executionSnapshot(body.providerRequest??null),providerResponse:executionSnapshot(body.providerResponse??null)};
      finish.run(body.error?'failed':'completed',JSON.stringify(result),Date.now(),id);
    },
    read(id) {
      const row=db.prepare('SELECT id,started_at,finished_at,status,request,result FROM knowledge_query_history WHERE id=?').get(id);
      return decodeRecord(row);
    },
    overview(input={}) {
      const {where,args}=filters(input);
      const totals=db.prepare(`SELECT count(*) AS executions,
        sum(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS successful,
        sum(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
        sum(CASE WHEN json_extract(request,'$.enabled')=1 THEN 1 ELSE 0 END) AS rag,
        sum(CASE WHEN json_extract(request,'$.enabled')=0 THEN 1 ELSE 0 END) AS direct,
        sum(json_extract(result,'$.stats.retrieved')) AS retrieved,
        sum(json_extract(result,'$.stats.contextIncluded')) AS context_included,
        sum(kb_history_llm_tokens(result,'llmInputTokens')) AS input_tokens,
        sum(kb_history_llm_tokens(result,'llmOutputTokens')) AS output_tokens,
        sum(kb_history_llm_tokens(result,'totalLlmTokens')) AS total_llm_tokens,
        avg(kb_history_llm_tokens(result,'totalLlmTokens')) AS average_total_llm_tokens,
        count(kb_history_llm_tokens(result,'totalLlmTokens')) AS measured_total_llm_tokens,
        avg(kb_history_llm_tokens(result,'llmInputTokens')) AS average_input_tokens,
        count(kb_history_llm_tokens(result,'llmInputTokens')) AS measured_input_tokens,
        avg(kb_history_llm_tokens(result,'llmOutputTokens')) AS average_output_tokens,
        count(kb_history_llm_tokens(result,'llmOutputTokens')) AS measured_output_tokens,
        sum(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS known_cost,
        avg(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS average_cost,
        count(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS known_cost_count,
        avg(json_extract(result,'$.stats.totalMs')) AS average_ms,
        count(json_extract(result,'$.stats.totalMs')) AS measured_total_ms,
        avg(json_extract(result,'$.stats.retrievalMs')) AS average_retrieval_ms,
        count(json_extract(result,'$.stats.retrievalMs')) AS measured_retrieval_ms,
        avg(json_extract(result,'$.stats.llmMs')) AS average_llm_ms,
        count(json_extract(result,'$.stats.llmMs')) AS measured_llm_ms
        FROM knowledge_query_history ${where}`).get(...args);
      const mode="CASE WHEN json_extract(request,'$.enabled')=0 THEN 'Without RAG' WHEN json_extract(request,'$.retrievalMode')='hybrid' THEN 'Hybrid · '||json_extract(request,'$.strategy') WHEN json_extract(request,'$.retrievalMode')='lexical' THEN 'Lexical · '||json_extract(request,'$.strategy') ELSE json_extract(request,'$.strategy') END";
      const modes=db.prepare(`SELECT ${mode} AS mode,count(*) AS executions,
        sum(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS successful,
        sum(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
        avg(CASE WHEN json_extract(request,'$.enabled')=1 THEN json_extract(result,'$.stats.retrieved') END) AS average_retrieved,
        count(CASE WHEN json_extract(request,'$.enabled')=1 THEN json_extract(result,'$.stats.retrieved') END) AS measured_retrieved,
        avg(kb_history_llm_tokens(result,'llmInputTokens')) AS average_input_tokens,
        count(kb_history_llm_tokens(result,'llmInputTokens')) AS measured_input_tokens,
        avg(kb_history_llm_tokens(result,'llmOutputTokens')) AS average_output_tokens,
        count(kb_history_llm_tokens(result,'llmOutputTokens')) AS measured_output_tokens,
        avg(kb_history_llm_tokens(result,'totalLlmTokens')) AS average_total_tokens,
        count(kb_history_llm_tokens(result,'totalLlmTokens')) AS measured_total_tokens,
        avg(json_extract(result,'$.stats.embeddingTokens')) AS average_embedding_tokens,
        count(json_extract(result,'$.stats.embeddingTokens')) AS measured_embedding_tokens,
        avg(json_extract(result,'$.stats.retrievalMs')) AS average_retrieval_ms,
        count(json_extract(result,'$.stats.retrievalMs')) AS measured_retrieval_ms,
        avg(CASE WHEN json_extract(request,'$.enabled')=1 THEN json_extract(result,'$.stats.contextIncluded') END) AS average_context,
        count(CASE WHEN json_extract(request,'$.enabled')=1 THEN json_extract(result,'$.stats.contextIncluded') END) AS measured_context,
        avg(CASE WHEN json_extract(request,'$.enabled')=1 AND coalesce(json_extract(request,'$.retrievalMode'),'vector')='vector' THEN (SELECT avg(CAST(json_extract(value,'$.score') AS REAL)) FROM json_each(result,'$.sources')) END) AS average_similarity,
        count(CASE WHEN json_extract(request,'$.enabled')=1 AND coalesce(json_extract(request,'$.retrievalMode'),'vector')='vector' THEN (SELECT avg(CAST(json_extract(value,'$.score') AS REAL)) FROM json_each(result,'$.sources')) END) AS measured_similarity,
        avg(json_extract(result,'$.stats.totalMs')) AS average_ms,
        count(json_extract(result,'$.stats.totalMs')) AS measured_total_ms,
        avg(json_extract(result,'$.stats.llmMs')) AS average_llm_ms,
        count(json_extract(result,'$.stats.llmMs')) AS measured_llm_ms,
        avg(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS average_cost,
        count(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS measured_cost
        FROM knowledge_query_history ${where} GROUP BY mode`).all(...args);
      const byDay=db.prepare(`SELECT date(started_at/1000,'unixepoch') AS day,count(*) AS executions,
        sum(CASE WHEN json_extract(request,'$.enabled')=1 THEN 1 ELSE 0 END) AS rag,
        sum(CASE WHEN json_extract(request,'$.enabled')=0 THEN 1 ELSE 0 END) AS direct
        FROM knowledge_query_history ${where} GROUP BY day ORDER BY day`).all(...args);
      const providers=db.prepare(`SELECT json_extract(request,'$.provider') AS provider,json_extract(request,'$.model') AS model,count(*) AS executions,
        avg(json_extract(result,'$.stats.totalMs')) AS average_ms,
        count(json_extract(result,'$.stats.totalMs')) AS measured_ms,
        avg(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS average_cost,
        count(CASE WHEN json_extract(result,'$.stats.currency')='USD' THEN json_extract(result,'$.stats.totalCost') END) AS measured_cost
        FROM knowledge_query_history ${where} GROUP BY provider,model`).all(...args);
      return {...totals,unknown_cost_count:totals.executions-totals.known_cost_count,cost_currency:'USD',modes,byDay,providers};
    },
    matches(input={}) {
      const {where,args}=filters(input);
      const records=db.prepare(`SELECT id,status,request,result FROM knowledge_query_history ${where} ORDER BY started_at,id`).all(...args);
      const groups=new Map(),manual=new Map(),insufficient=[],unmatched=[];
      for(const row of records) {
        const request=JSON.parse(row.request),result=row.result?JSON.parse(row.result):null,stats=result?.stats;
        if(row.status==='completed'&&stats?.generationParameters&&typeof request.question==='string') {
          const manualKey=JSON.stringify([request.question,request.provider,request.model,stats.generationParameters,request.queryAnalysis??false,request.retrievalMode??'vector']);
          if(!manual.has(manualKey))manual.set(manualKey,{direct:[],fixed:[],structured:[]});
          const target=!request.enabled?'direct':request.strategy==='Fixed Size'?'fixed':request.strategy==='Structure-based'?'structured':null;
          if(target)manual.get(manualKey)[target].push(row.id);
        }
        if(row.status!=='completed'||!request.enabled||!stats?.generationParameters||!Array.isArray(stats.indexRevision)||!stats.indexRevision.length||stats.indexRevision.some(v=>!v.document_id||!v.source_hash)||!stats.embeddingModel||!Number.isInteger(request.topK)||!['Fixed Size','Structure-based'].includes(request.strategy)) {insufficient.push(row.id);continue;}
        const docs=stats.indexRevision.map(v=>[v.document_id,v.source_hash]).sort((a,b)=>a[0].localeCompare(b[0]));
        const key=JSON.stringify([request.question,request.provider,request.model,stats.generationParameters,request.queryAnalysis??false,request.retrievalMode??'vector',request.vectorTopK??null,request.lexicalTopK??null,request.finalTopK??null,docs,request.topK,request.threshold,stats.embeddingModel]);
        if(!groups.has(key))groups.set(key,{fixed:[],structured:[]});
        groups.get(key)[request.strategy==='Fixed Size'?'fixed':'structured'].push(row.id);
      }
      const matched=[];for(const group of groups.values()) {if(group.fixed.length&&group.structured.length)matched.push(group);else unmatched.push(...group.fixed,...group.structured);}
      return {candidateMatches:matched,manualComparisons:[...manual.values()].filter(group=>[group.direct,group.fixed,group.structured].filter(items=>items.length).length>1),verified:[],unmatched,insufficient,method:'Candidates match exact question, provider, model, recorded generation settings, effective document source hashes, Top K, threshold and embedding model. Approval-state revisions are not captured; these groups are not verified experiments. Without-RAG records lack an index snapshot.'};
    },
    list(input={}) {
      const {limit=50,offset=0,sort='timestamp',direction='desc'}=input;
      if(!Object.hasOwn(SORTS,sort)||!['asc','desc'].includes(direction))throw Error('Invalid sorting.');
      const {where,args}=filters(input),column=SORTS[sort],order=direction.toUpperCase();
      const items=db.prepare(`SELECT id,started_at,finished_at,status,request,result FROM knowledge_query_history ${where} ORDER BY (${column}) IS NULL ASC,${column} ${order},id ASC LIMIT ? OFFSET ?`).all(...args,limit,offset).map(decodeRecord);
      return {items,total:db.prepare(`SELECT count(*) n FROM knowledge_query_history ${where}`).get(...args).n};
    }
  };
}
export function queryHistoryRoutes(service) {
  return async(req,path,reply)=>{
    const prefix='/api/knowledge/query-history/';
    const detail=path.startsWith(prefix) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(path.slice(prefix.length));
    if(!detail&&!['/api/knowledge/query-history','/api/knowledge/query-history/overview','/api/knowledge/query-history/export','/api/knowledge/query-history/matches'].includes(path))return false;
    if(req.method==='DELETE' && path==='/api/knowledge/query-history') {
      if(!localUiRequest(req,'knowledge')){reply(403,{error:'Use the local Knowledge Base interface.'});return true;}
      let input;try{input=await readConfig(req);}catch{reply(400,{error:'Confirm history deletion.'});return true;}
      if(input?.confirm!==true){reply(400,{error:'Confirm history deletion.'});return true;}
      try{reply(200,service.clear());}catch{reply(500,{error:'Could not clear query history. No records were deleted.'});}
      return true;
    }
    if(req.method!=='GET'||!localUiRequest(req,'knowledge')) {reply(req.method==='GET'?403:405,{error:'Use the local Knowledge Base interface.'});return true;}
    try { if(detail){const record=service.read(path.slice(prefix.length));reply(record?200:404,record??{error:'Query history record not found.'});return true;} const params=new URL(req.url,'http://localhost').searchParams; let filter;try{filter=parseParams(params);}catch{reply(400,{error:'Invalid history filter or sorting.'});return true;} if(path.endsWith('/overview')){reply(200,service.overview(filter));return true;} if(path.endsWith('/matches')){reply(200,service.matches(filter));return true;} if(path.endsWith('/export')) {const rows=[['Query ID','Started at UTC','Question','Status','RAG','Strategy','Provider','Model','Retrieved chunks','Context included','Input tokens','Output tokens','Estimated total cost USD','Duration ms']];let offset=0;while(true){const page=service.list({...filter,limit:100,offset});for(const r of page.items){const s=r.result?.stats??{},tokens=llmUsage(s,r.result?.queryAnalysis);rows.push([r.id,new Date(r.started_at).toISOString(),r.request.question,r.status,r.request.enabled?'Yes':'No',r.request.strategy,r.request.provider,r.request.model,s.retrieved,s.contextIncluded,tokens.llmInputTokens,tokens.llmOutputTokens,s.currency==='USD'?s.totalCost:null,s.totalMs]);}offset+=page.items.length;if(offset>=page.total||!page.items.length)break;}reply(200,rows.map(row=>row.map(csvCell).join(',')).join('\r\n'),{contentType:'text/csv; charset=utf-8'});return true;} const rawLimit=Number(params.get('limit')??50), rawOffset=Number(params.get('offset')??0); if(!Number.isSafeInteger(rawLimit)||rawLimit<1||rawLimit>100||!Number.isSafeInteger(rawOffset)||rawOffset<0) { reply(400,{error:'Invalid history page.'}); return true; } reply(200,service.list({...filter,limit:rawLimit,offset:rawOffset})); } catch { reply(500,{error:'Query history is unavailable.'}); }
    return true;
  };
}
