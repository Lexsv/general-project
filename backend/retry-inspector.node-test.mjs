import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createSessionServer } from '../tests/admin-server.mjs';
import { workspace, run } from './fixtures/experiment.mjs';

for (const status of [200,429]) test(`captures actual native Ollama exchange (${status}) and retains evidence through SQLite restart`, async()=>{
  const dir=await mkdtemp(join(tmpdir(),'retry-inspector-'));let server;
  const calls=[];
  const options={credentialStore:{status:async()=>false,read:async()=>{throw Error('Forbidden')}},ollamaBaseUrl:'http://synthetic.invalid:11434',ollamaFetch:async(url,init)=>{
    const body=JSON.parse(init.body);calls.push({url,body});
    if(url.endsWith('/api/show'))return Response.json({capabilities:['completion'],model_info:{'general.architecture':'fixture','fixture.context_length':8192}});
    assert.ok(url.endsWith('/api/chat'));
    return Response.json({model:'fixture:chat',message:{role:'assistant',content:'synthetic'},done:true,done_reason:'stop',prompt_eval_count:40,eval_count:10,eval_duration:500000000,headers:{authorization:'private'},metadata:{cookie:'private'},...(status!==200?{error:'rate limit'}:{})},{status});
  }};
  const start=async()=>{server=createSessionServer(join(dir,'test.sqlite'),options);server.listen(0,'127.0.0.1');await once(server,'listening');return `http://127.0.0.1:${server.address().port}`};
  const stop=async()=>{const closed=once(server,'close');server.close();server.closeAllConnections();await closed;};
  try{
    let base=await start();
    const api=async(path,method='GET',body,extra={})=>{const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Day18-UI':path.includes('/ollama/')?'ollama':'experiments',...extra},...(body?{body:JSON.stringify(body)}:{})});return {status:res.status,body:await res.json()}};
    const reply=await api('/api/providers/ollama/request','POST',{model:'fixture:chat',messages:[{role:'user',content:'Question'}],options:{num_predict:128},stream:false},{'X-Experiment-Capture':'1'});
    const evidence=reply.body.executionEvidence;
    assert.deepEqual(evidence.request.body,calls.find(c=>c.url.endsWith('/api/chat')).body);
    assert.equal(evidence.request.endpoint,'http://synthetic.invalid:11434/api/chat');assert.equal(evidence.request.method,'POST');
    assert.equal(evidence.response.status,status);assert.equal(evidence.response.body.eval_count,10);assert.equal(evidence.response.body.eval_duration,500000000);
    assert.ok(!JSON.stringify(evidence).includes('private'));
    await api('/api/experiments','POST',{id:'isolated',name:'Isolated',workspace:workspace()});
    const r=run('captured');r.results[0].attempts[0].evidence=evidence;r.results[0].attempts[0].startedAt=123;
    assert.equal((await api('/api/experiments/isolated/runs/captured','PUT',{run:r,expectedRevision:0})).status,200);
    const before=(await api('/api/experiments/isolated')).body;
    await stop();base=await start();
    const after=(await api('/api/experiments/isolated')).body;
    assert.deepEqual(after,before);
    // Immutable prior evidence cannot be overwritten by a later save.
    r.results[0].attempts[0].evidence.response.body.eval_count=99;
    assert.equal((await api('/api/experiments/isolated/runs/captured','PUT',{run:r,expectedRevision:1})).status,409);
    assert.deepEqual((await api('/api/experiments/isolated')).body,after);
  }finally{if(server?.listening)await stop();await rm(dir,{recursive:true,force:true});}
});

test('saved-key capture uses the actual dispatched body and redacts provider credential echoes',async()=>{
 const {createSavedProviderTransport}=await import('./credentials.mjs');
 const {executionCapture}=await import('../shared/execution-evidence.ts');
 const key='synthetic-opaque-credential';let sent;
 const transport=createSavedProviderTransport({status:async()=>true,read:async()=>key},async(_url,init)=>{sent=JSON.parse(init.body);return Response.json({model:'selected-model',status:'completed',output:[],error:{message:key},cookie:'private'},{status:429})});
 const capture=executionCapture();await transport('openai',{model:'selected-model',input:'Synthetic input',instructions:'Synthetic role',max_output_tokens:128},undefined,undefined,undefined,capture);
 assert.deepEqual(capture.evidence.request.body,sent);
 assert.equal(capture.evidence.request.method,'POST');assert.equal(capture.evidence.response.status,429);
 assert.ok(!JSON.stringify(capture.evidence).includes(key));assert.ok(!JSON.stringify(capture.evidence).includes('private'));
});
