import {collectProviderStream,nativeStreamFields} from "./provider-stream.ts";
import { responsesOutputText } from "./manager-llm-adapter.ts";
import { outputLimitExplanation } from "./completion-diagnostic.ts";
import { executionCapture } from "./execution-evidence.ts";
import { DEFAULT_ENDPOINTS } from "./provider-endpoints.ts";
import { responseBilling } from './token-billing.ts';
import { requestClock, withServerTime } from "./server-time-context.ts";
import { capabilities } from "./openai-model-catalog.ts";
import {
  captureExecutionParameters,
  type ExecutionParameters,
} from "./execution-parameters.ts";
import { cloudGenerationFields, generationParameterPayload, validateParameters } from "./api-parameters.ts";
import { incompleteExplanation } from "./result-explanations.ts";
import type { Usage, IncompleteReason } from "./models";
import { validSettings } from "./openai-model-compat.ts";
import { responseFailure } from "./normalized-failure.ts";
import { providerRequestDeadline, type Adapter, type Request } from "./provider-contract.ts";
import type { Attempt } from "./models";


export type { Adapter, Request } from "./provider-contract";
const statusError = (status: number) =>
  status === 401
    ? "Authentication failed (401). Check your key privately in connection settings."
    : status === 429
      ? "Rate limit or quota exceeded (429). Check your account quota and request limits before retrying."
      : status === 403
        ? "Access denied (403). Check project and model permissions."
        : status === 400
          ? "Request rejected (400). Check model capabilities, input length, and settings."
          : status === 404
            ? "Model unavailable (404). Check the model ID and project access."
            : `OpenAI request failed (${status}). Check service status before retrying.`;
async function respondInternal(
  key: string,
  request: Request,
  onDispatch: (body: Record<string, unknown>) => void,
  endpoint: string,
  capture: ReturnType<typeof executionCapture>,
): Promise<Omit<Attempt, "id">> {
  const start = performance.now();
  const deadline = request.deadline ?? providerRequestDeadline(request.signal);
  let usage: Usage | undefined;
  let actualModel: string | undefined;
  let text = "";
  try {
    if (!key.trim() || !validSettings({ ...request.settings, parameters: undefined }))
      return {
        status: "failed",
        text: "",
        error:
          "Invalid model settings. Check the selected model’s reasoning options and output token limit.",
        ms: performance.now() - start,
      };
    if (
      request.schema &&
      !capabilities(request.settings.model)?.structuredOutput
    )
      return {
        status: "failed",
        text: "",
        error:
          "Structured generation requires a catalog model. Custom model capabilities are unverified.",
        ms: performance.now() - start,
      };
    const parameterError = validateParameters(request.settings.parameters ?? []);
    if (parameterError) return { status: "failed", text: "", error: parameterError, ms: performance.now() - start };
    const generation = generationParameterPayload(request.settings.parameters ?? [], request.settings.reasoning);
    const body: Record<string, unknown> = {
      model: request.settings.model,
      store: false,
      instructions: request.instructions,
      input: request.input,
      ...cloudGenerationFields("responses", generation, request.settings.parameters === undefined ? request.settings.maxTokens : undefined),
      ...(request.schema
        ? {
            text: {
              format: {
                type: "json_schema",
                name: "lab_output",
                strict: true,
                schema: request.schema,
              },
            },
          }
        : {}),
    };
    onDispatch(body);
    const stream = !request.schema && request.stream;
    const dispatched = withServerTime({...body,...(stream && nativeStreamFields("responses"))}, await requestClock(deadline.signal, true));
    const requestBody = JSON.stringify(dispatched);
      capture.request({provider:"openai",model:request.settings.model,method:"POST",endpoint,body:JSON.parse(requestBody)});
    deadline.signal.throwIfAborted();
    const upstream = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      signal: deadline.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: requestBody,
    });
    const res = stream ? await collectProviderStream(upstream,"responses",stream,deadline.signal,key) : upstream;
    capture.response({status:res.status,representation:"body-not-captured"});
    if (!res.ok) {
      const payload = await Promise.resolve().then(() => res.json()).catch(() => null);
      if (payload !== null) capture.response({status:res.status,representation:"json",body:payload});
      const failure = responseFailure(res, payload, key);
      return {
        ...responseBilling("openai", payload, endpoint === DEFAULT_ENDPOINTS.openai, key),
        status: "failed", text: "", failure,
        error: failure.providerMessage ? `OpenAI request failed (${res.status}): ${failure.providerMessage}` : statusError(res.status),
        ms: performance.now() - start,
      };
    }
    const data = await res.json();
    capture.response({status:res.status,representation:"json",body:data});
    ({ actualModel, usage } = responseBilling("openai", data, endpoint === DEFAULT_ENDPOINTS.openai, key));
    const content = (Array.isArray(data.output) ? data.output : []).flatMap(
      (v: { content?: unknown[] }) =>
        Array.isArray(v.content) ? v.content : [],
    ) as { type: string; text?: string }[];
    text = responsesOutputText(data);
    if (content.some((c) => c.type === "refusal"))
      return {
        status: "failed",
        text: "",
        ...(request.deadline && {failure: {category:"refusal" as const,summary:"Provider refused generation."}}),
        error:
          "The model refused this request. Review the input before retrying.",
        usage, actualModel,
        ms: performance.now() - start,
      };
    if (data.status === "incomplete") {
      const rawReason: unknown = data.incomplete_details?.reason;
      const incompleteReason =
        typeof rawReason === "string" &&
        [
          "max_output_tokens",
          "content_filter",
          "max_messages",
          "steered",
        ].includes(rawReason)
          ? (rawReason as IncompleteReason)
          : undefined;
      if (request.deadline && rawReason && (!incompleteReason || incompleteReason==="steered"))
        return {status:"failed",text:"",usage,actualModel,error:"Unclassified provider termination.",ms:performance.now()-start};
      return {
        status: "incomplete",
        text,
        usage, actualModel,
        incompleteReason,
        error: incompleteReason === "max_output_tokens" ? outputLimitExplanation(text) : incompleteExplanation(incompleteReason),
        ms: performance.now() - start,
      };
    }
    if (data.status !== "completed" || !text.trim())
      return {
        status: "failed",
        text,
        usage, actualModel,
        error: "No complete text answer was returned.",
        ms: performance.now() - start,
      };
    return {
      status: "succeeded",
      text,
      usage,
      actualModel: actualModel ?? (request.deadline ? undefined : request.settings.model),
      ms: performance.now() - start,
    };
  } catch {
    return {
      status: deadline.timedOut ? "timed-out" : "failed",
      ...(deadline.timedOut ? {failure:{category:"timeout" as const,summary:"The request timed out.",timeoutMs:deadline.timeoutMs}} : {}),
      text,
      usage,
      error: deadline.timedOut
        ? `Request timed out after ${deadline.timeoutMs / 1000} seconds. A remote request may still be billable.`
        : request.signal?.aborted ? "Request cancelled." : "Request could not complete. Check network, browser restrictions, and configuration. No automatic retry was made.",
      ms: performance.now() - start,
    };
  } finally {
    deadline.close();
  }
}

export const respondAtEndpoint = async (key: string, request: Request, endpoint: string) => {
  let executionParameters: ExecutionParameters | undefined;
  const capture = executionCapture(key);
  const result = await respondInternal(key, request, (body) => {
    executionParameters = captureExecutionParameters(body, key);
  }, endpoint, capture);
  return executionParameters === undefined
    ? { ...result, evidence: capture.evidence }
    : { ...result, executionParameters, evidence: capture.evidence };
};
export const respond: Adapter = (key, request) => respondAtEndpoint(key, request, "https://api.openai.com/v1/responses");
