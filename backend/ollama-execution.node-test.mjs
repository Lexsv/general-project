import { tmpdir } from "node:os";
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {join} from 'node:path';
import {createSessionServer} from '../tests/admin-server.mjs';

const model='fixture:small';
const metadata={capabilities:['completion','tools'],model_info:{'general.architecture':'fixture','fixture.context_length':32768}};
const native={model,done:true,done_reason:'stop',message:{role:'assistant',content:'Hello from local fixture.'},prompt_eval_count:40,eval_count:10,total_duration:4000000000,load_duration:1000000000,prompt_eval_duration:1000000000,eval_duration:2000000000};
const timing={totalMs:4000,loadMs:1000,promptMs:1000,generationMs:2000,tokensPerSecond:5,promptTokensPerSecond:40};

for(const mode of ['complete','incomplete','partial']) test(`native durable Chat ${mode}: history, usage and timing survive reload/restart`,async()=>{
 const dir=await mkdtemp(join(tmpdir(), 'd26-native-execution-'));let server;const calls=[];let forbidden=0;
 const deny=()=>{forbidden++;throw Error('Unexpected external dependency');};
 const options={ollamaBaseUrl:'http://fixture.invalid:11434',credentialStore:{status:deny,read:deny},fetcher:deny,vectorStore:deny,
  ollamaFetch:async(url,init)=>{
   const body=init.body?JSON.parse(init.body):undefined;calls.push({url,body});
   if(url.endsWith('/api/tags'))return Response.json({models:[{name:model}]});
   if(url.endsWith('/api/show'))return Response.json(metadata);
   assert(url.endsWith('/api/chat'));assert.equal(body.model,model);
   const extraction=body.format?.properties?.version || body.messages?.some(m=>m.role==='system'&&m.content.startsWith('Extract facts'));
   return Response.json({...native,...(mode==='incomplete'||mode==='partial'&&!extraction?{done_reason:'length'}:{}),message:{...native.message,content:extraction?JSON.stringify({version:1,topic:{kind:'dialogue'},facts:[]}):native.message.content}});
  }};
 const stop=async()=>{if(server){const closed=once(server,'close');server.close();server.closeAllConnections();await closed;server=undefined;}};
 const start=async()=>{server=createSessionServer(join(dir,'test.sqlite'),options);server.listen(0,'127.0.0.1');await once(server,'listening');return 'http://127.0.0.1:'+server.address().port;};
 let base=await start();
 const api=async(path,body)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return{status:r.status,body:await r.json()};};
 try {
  const {body:session}=await api('/api/week3/sessions',{});
  const result=await api(`/api/week4/sessions/${session.id}/invariant-turn`,{provider:'ollama',model,question:'Hello.',turnId:crypto.randomUUID(),execute:true});
  assert.equal(result.status,mode==='complete'?200:503,JSON.stringify(result.body));
  const path=`/api/week3/sessions/${session.id}`;
  const history=await api(path+'/events');
  const events=history.body;
  assert(Array.isArray(events),JSON.stringify(history.body));
  const meters=[...new Map(events.filter(e=>e.type==='metering').map(e=>[e.payload.id,e.payload])).values()];
  assert(meters.length>0);assert(meters.every(m=>m.actualTotalTokens===50));
  for(const meter of meters)assert.deepEqual(meter.timing,timing);
  const answers=events.filter(e=>e.type==='message'&&e.payload.role==='assistant');
  if(mode==='complete')assert(answers.some(e=>e.payload.text===native.message.content));else assert.equal(answers.length,0);
  const usage=await api(path+'/usage');
  assert.equal(usage.body.total.knownTokens,meters.length*50);
  assert.equal(forbidden,0);assert(calls.some(c=>c.url.endsWith('/api/chat')));
  await stop();base=await start();
  assert.deepEqual((await api(path+'/events')).body,history.body);
  assert.deepEqual((await api(path+'/usage')).body,usage.body);
 }finally{await stop();await rm(dir,{recursive:true,force:true});}
});
