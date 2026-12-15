import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createSessionServer} from '../tests/admin-server.mjs';
import {workspace,run} from './fixtures/experiment.mjs';
import {outputLimitDiagnostic,capturedThinking} from '../shared/completion-diagnostic.ts';
const payload=JSON.parse(await readFile(new URL('../web/fixtures/ollama-output-limit.json',import.meta.url),'utf8'));
for(const text of ['', 'Synthetic partial answer']) test(`native length receipt survives SQLite reload/restart without overwriting prior attempts (${text||'empty'})`,async()=>{
 const dir=await mkdtemp(join(tmpdir(),'output-limit-'));let server,calls=0;
 const deny=()=>{throw Error('Unexpected external execution or credential access')};
 const options={credentialStore:{status:async()=>false,read:deny},fetcher:deny,ollamaBaseUrl:'http://synthetic.invalid:11434',ollamaFetch:async(url)=>{
  if(url.endsWith('/api/show'))return Response.json({capabilities:['completion'],model_info:{'general.architecture':'fixture','fixture.context_length':8192}});
  assert.ok(url.endsWith('/api/chat'));calls++;
  return Response.json({...payload,model:'fixture:chat',message:{...payload.message,content:text}});
 }};
 const start=async()=>{server=createSessionServer(join(dir,'test.sqlite'),options);server.listen(0,'127.0.0.1');await once(server,'listening');return `http://127.0.0.1:${server.address().port}`};
 const stop=async()=>{const closed=once(server,'close');server.close();server.closeAllConnections();await closed};
 try{
  let base=await start();
  const api=async(path,method='GET',body,headers={})=>{const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Day18-UI':path.includes('/ollama/')?'ollama':'experiments',...headers},...(body?{body:JSON.stringify(body)}:{})});assert.equal(res.status,method==='POST'&&path==='/api/experiments'?201:200);return res.json()};
  const reply=await api('/api/providers/ollama/request','POST',{model:'fixture:chat',messages:[{role:'user',content:'Synthetic question'}],options:{num_predict:2048},stream:false},{'X-Experiment-Capture':'1'});
  const r=run('output-limit');r.evaluationStatus='not_evaluated';r.evaluations=[];
  const prior=JSON.stringify(r.results[0].attempts[0]);
  r.results[0].attempts.push({id:'length',status:'incomplete',text,ms:10,usage:{output:2048},incompleteReason:'max_output_tokens',executionParameters:{options:{num_predict:2048}},evidence:reply.executionEvidence});
  await api('/api/experiments','POST',{id:'isolated',name:'Synthetic output limit',workspace:workspace()});
  await api('/api/experiments/isolated/runs/output-limit','PUT',{run:r,expectedRevision:0});
  const before=await api('/api/experiments/isolated');await stop();base=await start();
  const after=await api('/api/experiments/isolated');assert.deepEqual(after,before);
  assert.equal(JSON.stringify(r.results[0].attempts[0]),prior);
  const a=after.runs[0].run.results[0].attempts.at(-1);
  assert.equal(outputLimitDiagnostic(a).code,'OUTPUT_LIMIT_REACHED');assert.equal(capturedThinking(a),'...');assert.equal(a.text,text);assert.equal(a.usage.output,2048);assert.equal(calls,1);
 }finally{if(server?.listening)await stop();await rm(dir,{recursive:true,force:true})}
});
