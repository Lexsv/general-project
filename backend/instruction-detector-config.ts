import { aiComponents } from "../shared/ai-configuration-contract.ts";
import { explicitManagerOutput, managerOutputFields } from "../shared/manager-llm-adapter.ts";
import type { ApiParameter } from "../shared/api-parameters.ts";
import { createSavedProviderTransport } from './credentials.mjs';
import { createServerManagerLlmAdapter } from './manager-llm-adapter.ts';
import { createInstructionDetector } from '../shared/persistent-instruction-detector.ts';
import type { ProviderRegistry } from '../shared/provider-registry.ts';
import type { RequestMeter } from '../shared/token-meter.ts';

type Transport = (provider:string,body:Record<string,unknown>)=>Promise<{status:number;body:unknown}>;


// Strict Responses API schema; local validation remains authoritative for grounding and edits.
const operationSchema = (action:'ADD'|'UPDATE'|'REMOVE') => {
  const properties:Record<string,unknown> = {action:{type:'string',enum:[action]},sourceQuote:{type:'string'}};
  if (action!=='ADD') properties.targetLine={type:'string'};
  if (action!=='REMOVE') properties.newInstruction={type:'string'};
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
};
const responseFormat = {type:'json_schema',name:'persistent_instruction_operations',strict:true,schema:{
  type:'object',properties:{operations:{type:'array',items:{anyOf:['ADD','UPDATE','REMOVE'].map(action=>operationSchema(action as 'ADD'|'UPDATE'|'REMOVE'))}}},
  required:['operations'],additionalProperties:false,
}};

/** Selection comes from the validated completed turn, never the detector output. */
export function createServerInstructionDetector(
  config:{providerId:string;model:string;parameters?:ApiParameter[]},
  registry:ProviderRegistry,
  onMeter:(meter:RequestMeter)=>Promise<void>,
  transport:Transport=createSavedProviderTransport(),
) {
  if (typeof onMeter!=='function') throw new Error('Detector metering is required.');
  const adapter=createServerManagerLlmAdapter(config,registry,(provider,body)=>transport(provider,{
    ...body,
    ...managerOutputFields(provider, body, explicitManagerOutput({...config, registry}, aiComponents.instructionDetector.outputTokens)),
    ...(provider === "openai" ? { text: { format: responseFormat } } :
      provider === "ollama" ? { format: responseFormat.schema } :
        { response_format: { type: "json_schema", json_schema: responseFormat } }),
  }));
  if (registry.capabilitiesFor(config.providerId,config.model)?.structuredOutput !== true) throw new Error('The selected model does not support structured instruction detection.');
  return createInstructionDetector(adapter,onMeter);
}
