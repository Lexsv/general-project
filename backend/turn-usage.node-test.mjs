import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {usageEvent} from './turn-usage.mjs';
import {aggregateSessionStats} from '../shared/session-usage.ts';
import {providerUsageReceipt} from '../shared/provider-usage.mjs';
import {createSavedProviderTransport} from './credentials.mjs';
import {finishMeter} from '../shared/token-meter.ts';
import {activeProviderEndpoints} from '../shared/active-providers.ts';

const meter=()=>({id:randomUUID(),provider:'opencode-console',model:'30 days',library:'js-tiktoken',startedAt:1,status:'failed',actualInputTokens:40,actualOutputTokens:10,actualTotalTokens:50,providerRequestCost:0.002,providerCostEstimated:false});
const stats=requestMeters=>aggregateSessionStats({conversation:{id:'session'},requestMeters,runs:[],contextEvents:[]});
test('F5: accounting is content-free, preserves actual receipts, deduplicates and isolates sessions',()=>{
 const m=meter();
 const event=usageEvent({...m,nested:{secret:'30 days'},error:'30 days'},'session','run',[{text:'Never mention "30 days".'}]);
 assert(!JSON.stringify(event).includes('30 days'));
 const result=stats([event.payload,event.payload,{...event.payload,id:randomUUID(),sessionId:'other'}]);
 assert.equal(result.total.knownTokens,50);
 assert.equal(result.summary.usd,0.002);
 assert.equal(result.cost.providerReportedRequests,1);
 assert.equal(result.requestCount,1);
});
test('F5: unknown price is excluded while an explicit zero receipt remains priced',()=>{
 const unknown=meter();delete unknown.providerRequestCost;delete unknown.providerCostEstimated;
 const zero={...meter(),providerRequestCost:0};
 const result=stats([unknown,zero].map(m=>usageEvent(m,'session','run').payload));
 assert.equal(result.total.knownTokens,100);
 assert.equal(result.cost.pricedRequests,1);
 assert.equal(result.cost.excludedRequests,1);
 assert.equal(result.summary.usd,0);
 const pending=usageEvent({id:randomUUID(),provider:'openai',model:'unknown',status:'running',startedAt:1},'session','run');
 assert.equal(pending.payload.status,'incomplete');
 assert.equal(pending.payload.actualTotalTokens,undefined);
 assert.equal(stats([pending.payload]).input.missingRequests,1);
});
test('F5: a non-2xx provider response retains reported usage without arbitrary diagnostics',async()=>{
 const raw={prompt_tokens:40,completion_tokens:10,total_tokens:50,cost:0.002,opencode:{estimated:false,secret:'30 days'},secret:'30 days'};
 const send=createSavedProviderTransport({status:async()=>true,read:async()=>'synthetic'},async()=>Response.json({error:{message:'rejected'},usage:raw},{status:400}));
 const result=await send('opencode-console',{model:'kimi-k3',messages:[]});
 assert.equal(result.status,502);
 assert(!JSON.stringify(result.body.usage).includes('30 days'));
 const m=finishMeter({...meter(),model:'kimi-k3'},result.body,activeProviderEndpoints['opencode-console']);
 assert.equal(m.actualTotalTokens,50);
 assert.equal(m.providerRequestCost,0.002);
 assert.deepEqual(providerUsageReceipt({arbitrary:{input_tokens:5}}),undefined);
});

test('F5: retry attempts retain separate receipts and deduplicate the final provider call',async()=>{
 const {ExecutionService}=await import('./execution-service.mjs');
 const service=Object.create(ExecutionService.prototype);
 const firstAttemptId=randomUUID();
 service.model=async(_ctx,_provider,invoke)=>{try{return await invoke(undefined,undefined,{attemptId:firstAttemptId});}catch{return invoke(undefined,undefined,{attemptId:randomUUID()});}};
 const initial={...meter(),model:'kimi-k3',status:'running'};
 delete initial.actualInputTokens;delete initial.actualOutputTokens;delete initial.actualTotalTokens;delete initial.providerRequestCost;
 const ctx={usageMeters:new Map([[initial.id,initial]])};
 let attempt=0;
 const response=await service.providerRequest(ctx,'opencode-console','request',async()=>{
  attempt++;
  return {status:attempt===1?429:200,body:{choices:[{message:{content:'synthetic'}}],usage:{prompt_tokens:40,completion_tokens:10,total_tokens:50,cost:0.002,opencode:{estimated:false}}}};
 },initial.id);
 assert.equal(response.status,200);
 assert.equal(ctx.usageMeters.size,2);
 const values=[...ctx.usageMeters.values()].map(m=>usageEvent(m,'session','run').payload);
 assert.equal(values.find(m=>m.priorAttemptId===firstAttemptId)?.httpStatus,429);
 assert.equal(values.find(m=>m.id===initial.id)?.httpStatus,200);
 const totals=stats([...values,values.find(m=>m.id===initial.id)]);
 assert.equal(totals.total.knownTokens,100);
 assert.equal(totals.summary.usd,0.004);
});

for (const pricing of ['actual','estimated','unknown','zero']) test(`R3: retry projection uses ${pricing} pricing, deduplicates receipts and excludes protected payloads`,async()=>{
 const {ExecutionService}=await import('./execution-service.mjs');
 const {ConversationalRag}=await import('./conversational-rag.mjs');
 const service=Object.create(ExecutionService.prototype);
 service.model=async(_ctx,_provider,invoke)=>{for(let n=0;n<3;n++){try{return await invoke();}catch(e){if(n===2)throw e;}}};
 const initial={id:randomUUID(),provider:'opencode-console',model:'fixture-unpriced',status:'running',startedAt:1};
 const rag=new ConversationalRag({}, {turnId:'run',question:'memory',rag:{enabled:false}});
 const ctx={usageMeters:new Map([[initial.id,initial]]),onUsageMeter:m=>rag.recordMeter(m)};
 let attempts=0;
 await rag.invokeAnswer({},async()=>{
   const result=await service.providerRequest(ctx,'opencode-console','request',async()=>({status:++attempts<3?429:200,body:{choices:[{message:{content:'30 days'}}],usage:{prompt_tokens:40,completion_tokens:10,total_tokens:50,...(pricing==='unknown'?{}:{cost:pricing==='zero'?0:0.002,opencode:{estimated:pricing==='estimated'}})}}}),initial.id);
   const final=ctx.usageMeters.get(initial.id);
   ctx.onUsageMeter(final);ctx.onUsageMeter(final);
   return {text:'synthetic',result};
 });
 const payloads=[...ctx.usageMeters.values()].map(m=>usageEvent(m,'session','run',[{text:'Never mention "30 days".'}]).payload);
 assert(!JSON.stringify(payloads).includes('30 days'));
 const totals=stats([...payloads,payloads[0]]), snapshot=rag.snapshot(true);
 assert.equal(totals.total.knownTokens,150);assert.equal(totals.requestCount,3);
 assert.equal(snapshot.result.stats.conversationUsage.totalTokens,150);
 assert.equal(snapshot.result.stats.answerTotalTokens,150);
 assert.equal(snapshot.result.stats.inputTokens,120);assert.equal(snapshot.result.stats.outputTokens,30);
 if(pricing==='actual'||pricing==='zero') {
   assert.equal(snapshot.result.stats.conversationUsage.cost,pricing==='zero'?0:0.006);
   assert.equal(totals.summary.usd,pricing==='zero'?0:0.006);
   assert.equal(totals.cost.providerReportedRequests,3);
 } else if(pricing==='unknown') {
   assert.equal(snapshot.result.stats.conversationUsage.cost,null);
   assert.equal(totals.cost.excludedRequests,3);
 } else {
   assert(payloads.every(m=>m.providerCostEstimated===true));
   assert.equal(totals.cost.providerReportedRequests,0);
   assert.equal(totals.summary.usd,0.006);
   assert.equal(snapshot.result.stats.conversationUsage.cost,0.006);
 }
 const frozen=structuredClone(snapshot);rag.recordMeter({...initial,status:'failed',actualInputTokens:1});
 assert.deepEqual(snapshot,frozen);
});

test('native failed-turn timing projection retains only finite nonnegative allowlisted numbers',()=>{
 const m={...meter(),provider:'ollama',model:'fixture',timing:{totalMs:4000,loadMs:0,promptMs:1000,generationMs:2000,tokensPerSecond:5,promptTokensPerSecond:40}};
 assert.deepEqual(usageEvent(m,'session','run').payload.timing,m.timing);
 for(const invalid of [NaN,Infinity,-1,'20',null,{},[]]) {
  const event=usageEvent({...m,timing:{...m.timing,generationMs:invalid,raw:'30 days',nested:{secret:'30 days'}}},'session','run');
  assert.deepEqual(event.payload.timing,{totalMs:4000,loadMs:0,promptMs:1000,tokensPerSecond:5,promptTokensPerSecond:40});
  assert(!JSON.stringify(event.payload.timing).includes('30 days'));
 }
 assert.equal(usageEvent({...m,timing:undefined},'session','run').payload.timing,undefined);
});
