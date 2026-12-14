import { expect, it, vi } from "vitest";
import { createManagerLlmAdapter, type ProviderId } from "../shared/manager-llm-adapter";
import { ProviderRegistry } from "../shared/provider-registry";
import { createManagerConversation } from "../shared/manager-agent";
import { restoreSessionModelPair } from "./session-model-selection";

const registry=()=>new ProviderRegistry(["openai","opencode-console"].map(id=>({id,catalog:()=>["selected"],allowUndiscoveredSelection:true,capabilities:()=>undefined,limits:()=>({contextWindow:32768,maxOutputTokens:4096}),validate:()=>undefined,execute:vi.fn()})));
const payload=(provider:string)=>provider==="openai"?{output:[{type:"message",content:[{type:"output_text",text:"OK"}]}]}:{choices:[{message:{content:"OK"}}]};
it.each(["openai","opencode-console"] as const)("keeps %s and its model through asynchronous answer, summary, memory and repair calls",async provider=>{
  let started!:()=>void,release!:()=>void;
  const entered=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>release=resolve);
  const calls:{provider:string;model:unknown}[]=[];
  const transport=vi.fn(async (id:ProviderId,body:Record<string,unknown>)=>{
    calls.push({provider:id,model:body.model});
    if(calls.length===1){started();await gate;}
    return {status:200,body:payload(id)};
  });
  const model=provider==="openai"?"gpt-5.6-terra":"selected";
  const config={providerId:provider as ProviderId,model,apiKey:"",registry:registry(),transport};
  const adapter=createManagerLlmAdapter(config);
  const request={messages:[{role:"user" as const,content:"Synthetic question"}],tools:[]};
  const first=adapter.complete(request);await entered;
  config.providerId=provider==="openai"?"opencode-console":"openai";config.model="other";
  release();await first;
  await adapter.context!.summarize("Synthetic conversation");
  await adapter.complete({...request,memoryProposal:true});
  await adapter.complete({...request,messages:[...request.messages,{role:"user",content:"Repair the response"}]});
  expect(calls).toEqual(Array.from({length:4},()=>({provider,model})));
});
it.each(["openai","opencode-console"] as const)("does not replace unavailable saved %s models",provider=>{
  const state=createManagerConversation();
  state.requestMeters=[{id:"r",sessionId:state.conversation.id,runId:"turn",provider,model:"unavailable",library:"js-tiktoken",startedAt:1,status:"failed"}];
  expect(restoreSessionModelPair(state,registry(),"selected")).toMatchObject({provider,model:"unavailable",notice:expect.stringContaining("unavailable")});
});
it.each(["openai","opencode-console"] as const)("does not call an alternative after %s fails",async provider=>{
  const transport=vi.fn(async()=>({status:503,body:{error:"Synthetic unavailable"}}));
  const adapter=createManagerLlmAdapter({providerId:provider,model:"selected",apiKey:"",registry:registry(),transport});
  await expect(adapter.complete({messages:[{role:"user",content:"Question"}],tools:[]})).rejects.toThrow();
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0]?.slice(0,2)).toMatchObject([provider,{model:"selected"}]);
});

it('restores the answer selection rather than a legacy auxiliary model',()=>{
  const state=createManagerConversation();
  const base={sessionId:state.conversation.id,runId:'turn',library:'js-tiktoken' as const,startedAt:1,status:'completed' as const};
  state.requestMeters=[{...base,id:'answer',provider:'opencode-console',model:'selected',requestKind:'answer'}, {...base,id:'extraction',provider:'openai',model:'legacy-auxiliary',requestKind:'extraction'}];
  expect(restoreSessionModelPair(state,registry(),'default')).toEqual({provider:'opencode-console',model:'selected'});
});
