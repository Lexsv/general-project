import type {ProviderStreaming} from "../shared/execution-events.ts";
import type { ApiParameter } from "../shared/api-parameters.ts";
import { isActiveProvider } from "../shared/active-providers.ts";
import {verifyProposalFormat,strictProposalFormat} from "./memory-proposal-provider.ts";
import { createSavedProviderTransport } from './credentials.mjs';
import { createManagerLlmAdapter, type ProviderId } from '../shared/manager-llm-adapter.ts';
import { DEFAULT_ENDPOINTS } from '../shared/provider-endpoints.ts';
import type { ProviderRegistry } from '../shared/provider-registry';
import type { ManagerLlmAdapter } from '../shared/manager-agent';

type InternalTransport = (provider:string,request:Record<string,unknown>,isCurrent?:()=>boolean,signal?:AbortSignal,guard?:<T>(send:()=>T)=>T,diagnostics?:{request(value:unknown):void;response(value:unknown):void}, stream?:ProviderStreaming)=>Promise<{status:number;body:unknown}>;

/** Configuration and dependencies must originate from trusted server code, never a memory request. */
export function createServerManagerLlmAdapter(
  config:{providerId:string;model:string;parameters?:ApiParameter[];streaming?:ProviderStreaming},
  registry:ProviderRegistry,
  transport:InternalTransport=createSavedProviderTransport(),
  requestTokenLimit?:number,
  diagnostics?:{request(value:unknown):void;response(value:unknown):void},
):ManagerLlmAdapter {
  if (!config || Object.keys(config).some(key=>!['providerId','model','parameters','streaming'].includes(key))) throw new Error('Invalid server provider configuration.');
  const {providerId,model}=config;
  if (!isActiveProvider(providerId)) throw new Error('Unsupported server provider.');
  const provider=providerId as ProviderId;
  if (typeof model!=='string' || !model.trim() || !registry.get(provider) || !registry.modelOptionsFor(provider).includes(model)) throw new Error('Unsupported server model.');
  if(registry.endpointFor(provider)!==DEFAULT_ENDPOINTS[provider])throw new Error('Server provider requires the fixed endpoint.');
  return createManagerLlmAdapter({proposalFormat:async(onMeter)=>await verifyProposalFormat(provider,model,transport,onMeter) ? strictProposalFormat(provider) : {},providerId:provider,model,parameters:config.parameters,apiKey:'',registry,requestTokenLimit,transportSupportsDispatchGuard:true,stream:config.streaming,transport:async(id,body,guard,stream)=>{
    const result=await (guard || diagnostics || stream ? transport(id,body,undefined,undefined,guard,diagnostics,stream) : transport(id,body));
    return result;
  }});
}
