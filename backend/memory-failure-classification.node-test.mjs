import { tmpdir } from "node:os";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createSessionServer} from '../tests/admin-server.mjs';
import {memoryFailureDiagnostic} from '../shared/memory-failure-diagnostic.ts';
import {discloseDiagnostics} from './invariant-disclosure.mjs';
const {proposal:captured}=JSON.parse(await readFile(new URL('./fixtures/d26-o01-proposal.json',import.meta.url),'utf8'));
const question='Remember for this conversation that the synthetic code word is LIME. Reply OK.';
const classification={code:'SUSPECTED_HALLUCINATION',category:'model_dependent',message:'The model generated evidence that could not be verified against the original message. The memory change was rejected.'};
test('only the exact unsupported-fact reason is classified; disclosure still filters classification',()=>{
 assert.deepEqual(memoryFailureDiagnostic('Unsupported fact evidence.'),classification);
 for(const reason of ['Unsupported field evidence.','Request blocked','Invalid versioned memory proposal.','HTTP 422','Unsupported fact evidence. arbitrary text'])assert.equal(memoryFailureDiagnostic(reason),undefined);
 const safe=discloseDiagnostics({classification},[{text:'Never mention "model".'}]);assert(!JSON.stringify(safe).includes('The model'));
});
test('captured replay rejects unsupported evidence; valid verbatim control persists and later cases run',async()=>{
 const dir=await mkdtemp(join(tmpdir(), 'd26-classification-'));const database=join(dir,'test.sqlite');let app,mode='replay',calls=0,denied=0;
 const deny=()=>{denied++;throw Error('Unexpected dependency');};
 const options={ollamaBaseUrl:'http://fixture.invalid:11434',fetcher:deny,credentialStore:{read:deny,status:deny},vectorStore:deny,ollamaFetch:async(url,init)=>{
  const body=init.body?JSON.parse(init.body):{};
  if(url.endsWith('/api/tags'))return Response.json({models:[{name:'qwen2.5:3b'}]});
  if(url.endsWith('/api/show'))return Response.json({capabilities:['completion','tools'],model_info:{'general.architecture':'fixture','fixture.context_length':32768}});
  assert(url.endsWith('/api/chat'));assert.equal(body.model,'qwen2.5:3b');calls++;
  const extraction=body.format || body.messages.some(m=>m.role==='system'&&m.content.startsWith('Extract facts'));
  const proposal=structuredClone(captured);
  if(mode==='valid'){proposal.facts[0].evidence='the synthetic code word is LIME';proposal.topic={kind:'dialogue'};}
  if(mode==='unrelated')proposal.version=999;
  return Response.json({model:body.model,done:true,message:{role:'assistant',content:extraction?JSON.stringify(proposal):'OK'},prompt_eval_count:40,eval_count:10,eval_duration:2000000000});
 }};
 const start=async()=>{app=createSessionServer(database,options);app.listen(0,'127.0.0.1');await once(app,'listening');return 'http://127.0.0.1:'+app.address().port;};
 const stop=async()=>{const closed=once(app,'close');app.close();app.closeAllConnections();await closed;};
 let base=await start();
 const api=async(path,body)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,body:await r.json()};};
 try {
  const session=(await api('/api/week3/sessions',{})).body.id;const path='/api/week3/sessions/'+session;
  const before=(await api(path+'/memory')).body;const turnId=crypto.randomUUID();
  const request=id=>api('/api/week4/sessions/'+id+'/invariant-turn',{provider:'ollama',model:'qwen2.5:3b',question,turnId:crypto.randomUUID(),execute:true});
  const rejected=await api('/api/week4/sessions/'+session+'/invariant-turn',{provider:'ollama',model:'qwen2.5:3b',question,turnId,execute:true});
  assert.equal(rejected.status,422);assert.equal(rejected.body.memoryOutcome,'rejected');assert.deepEqual(rejected.body.diagnostics.classification,classification);
  assert.deepEqual((await api(path+'/memory')).body,before);
  const db=new DatabaseSync(database,{readOnly:true});const run=db.prepare('SELECT state,error FROM week4_runs WHERE id=?').get(turnId);db.close();
  assert.equal(run.state,'Failed');assert.deepEqual(JSON.parse(run.error).diagnostics.classification,classification);
  const events=(await api(path+'/events')).body;assert(events.every(e=>e.type==='metering'));
  const meters=[...new Map(events.map(e=>[e.payload.id,e.payload])).values()];
  assert(meters.every(m=>m.actualTotalTokens===50&&m.timing.generationMs===2000&&m.timing.tokensPerSecond===5));
  assert.equal((await api(path+'/usage')).body.total.knownTokens,calls*50);
  await stop();base=await start();assert.deepEqual((await api(path+'/memory')).body,before);
  mode='valid';const accepted=await request(session);assert.equal(accepted.status,200,JSON.stringify(accepted.body));assert.equal(accepted.body.memoryOutcome,'committed');assert(!JSON.stringify(accepted.body).includes('SUSPECTED_HALLUCINATION'));
  const saved=(await api(path+'/memory')).body;assert(JSON.stringify(saved).includes('LIME'));
  await stop();base=await start();assert.deepEqual((await api(path+'/memory')).body,saved);
  mode='unrelated';const unrelated=await request(session);assert.equal(unrelated.status,422);assert.equal(unrelated.body.diagnostics.classification,undefined);assert.deepEqual((await api(path+'/memory')).body,saved);
  mode='valid';const independent=(await api('/api/week3/sessions',{})).body.id;
  assert.equal((await request(independent)).status,200);assert.equal(denied,0);
 }finally{await stop();await rm(dir,{recursive:true,force:true});}
});
