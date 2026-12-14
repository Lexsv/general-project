import {executionHeaders,readExecutionResponse,rememberExecutionUsage,type ExecutionObserver} from "../shared/execution-stream-client.ts";
import { outputLimitReason, restrictedGeneration } from "../shared/completion-diagnostic.ts";
import { executionCapture, capturedEvidence, type ExecutionEvidence } from "../shared/execution-evidence.ts";
import { isCredentialProvider } from "../shared/active-providers.ts";
import { responseBilling } from '../shared/token-billing.ts';
import type { Attempt, Settings } from '../shared/models';
import { parseOpenAIResponses, parseOpenAIChatCompletions } from '../shared/manager-llm-adapter';
import { proxyResponseFailure } from "../shared/normalized-failure.ts";
import { cloudGenerationFields, generationParameterPayload } from '../shared/api-parameters';

/** Use the local saved-key proxy without ever exposing the key to the browser. */
export async function executeWithSavedProvider(provider: string, settings: Settings, instructions: string, input: string, schema?: object, signal?: AbortSignal, observer?: ExecutionObserver, routed=false): Promise<Omit<Attempt, 'id'>> {
  const started = performance.now();
  const capture = executionCapture();
  let received: Partial<Attempt> | undefined;
  if (!isCredentialProvider(provider)) return {status:'failed',text:'',error:'Saved credentials are unavailable for this provider.',ms:0};
  try {
    const parameters = generationParameterPayload(settings.parameters ?? [], settings.reasoning);
    const body = provider === "openai"
      ? {model:settings.model, instructions, input, ...cloudGenerationFields("responses", parameters, settings.parameters === undefined ? settings.maxTokens : undefined, true), ...(schema ? {text:{format:{type:"json_schema",name:"lab_output",strict:true,schema}}} : {})}
      : {model:settings.model, messages:[{role:"system",content:instructions},{role:"user",content:input}], ...cloudGenerationFields("chat", parameters, settings.maxTokens, true), ...(schema ? {response_format:{type:"json_schema",json_schema:{name:"lab_output",strict:true,schema}}} : {})};
    signal?.throwIfAborted();
    capture.request({boundary:"local saved-key proxy; provider dispatch not confirmed",method:"POST",endpoint:`/api/credentials/${provider}/request`,provider,model:settings.model,body});
    const stream = !schema && observer ? {...observer,onEvent:rememberExecutionUsage(observer.onEvent,event => {
      received = {
        usage:{input:event.input,output:event.output},
        ...(event.costUsd !== undefined && {cost:{usd:event.costUsd,source:"provider",estimated:event.costEstimated ?? false}}),
      };
    })} : undefined;
    const upstream = await fetch(`/api/credentials/${provider}/request`, {method:'POST',headers:{'Content-Type':'application/json','X-Experiment-Capture':'1',...executionHeaders(stream)},body:JSON.stringify(body), signal});
    const response = await readExecutionResponse(upstream,stream);
    capture.response({boundary:"local proxy",status:response.status,representation:"body-not-captured"});
    const data: any = await Promise.resolve().then(() => response.json()).catch(error => { if (response.ok) throw error; return null; });
    const {executionEvidence: _captured, ...proxyBody} = data ?? {};
    capture.response({boundary:"local proxy",status:response.status,representation:"json",body:data && typeof data === "object" && !Array.isArray(data) ? proxyBody : data});
    const evidence = {...capture.evidence, ...(data?.executionEvidence ? capturedEvidence(data.executionEvidence) as ExecutionEvidence : {})};
    const billing = {evidence, ...responseBilling(provider, data)};
    if (!response.ok) {
      const failure = proxyResponseFailure(response.status, data, response.headers?.get("retry-after"));
      if (routed && !data?.providerError?.status && failure.category==="service")
        return {...billing,status:"failed",text:"",error:"Saved credential transport returned an unclassified failure.",ms:performance.now()-started};
      return {...billing, failure, status:"failed", text:"", error:`Saved provider request failed (${failure.httpStatus}). ${failure.summary}`, ms:performance.now()-started};
    }
    if (routed && restrictedGeneration(data)) return {...billing,status:"failed",text:"",failure:{category:"refusal",summary:"Provider restricted generation."},ms:performance.now()-started};
    const result = data as {model?:string;service_tier?:unknown;status?:string; choices?:{finish_reason?:string}[]; usage?:{input_tokens?:number;output_tokens?:number;prompt_tokens?:number;completion_tokens?:number}};
    const text = (provider === 'openai' ? parseOpenAIResponses(data) : parseOpenAIChatCompletions(data)).text ?? '';
    if (routed && result.status==="incomplete" && data?.incomplete_details?.reason && !["max_output_tokens","max_messages"].includes(data.incomplete_details.reason))
      return {...billing,status:"failed",text:"",error:"Unclassified provider termination.",ms:performance.now()-started};
    if (result.status === 'incomplete' || result.choices?.some(choice => choice.finish_reason === 'length')) return {...billing,status:'incomplete',text,...(outputLimitReason(data) ? {incompleteReason:'max_output_tokens' as const} : {}),error:'The provider response was incomplete.',ms:performance.now()-started};
    if (routed && (provider==="openai" ? result.status!=="completed" : result.choices?.[0]?.finish_reason!=="stop"))
      return {...billing,status:"failed",text:"",error:"Unrecognized provider completion.",ms:performance.now()-started};
    if (!text.trim()) return {...billing,status:'failed',text:'',error:'The provider returned no response text.',ms:performance.now()-started};
    return {...billing,status:'succeeded',text,ms:performance.now()-started};
  } catch { return {...received,evidence:capture.evidence,status:'failed',text:'',error: signal?.aborted ? 'Request cancelled.' : 'Saved provider request could not complete. Check settings and retry.',ms:performance.now()-started}; }
}
