import { restrictedGeneration } from "./completion-diagnostic.ts";
import {collectProviderStream,nativeStreamFields} from "./provider-stream.ts";
import { executionCapture } from "./execution-evidence.ts";
import { responseBilling } from './token-billing.ts';
import { requestClock, withServerTime } from "./server-time-context.ts";
import { responseFailure, type NormalizedFailure } from "./normalized-failure.ts";
import { cloudGenerationFields, generationParameterPayload } from "./api-parameters.ts";
import { captureExecutionParameters } from "./execution-parameters.ts";
import { consoleTransportUrl } from "./opencode-console-transport.ts";
import { consoleVerificationPlan } from "./opencode-console-verification.ts";
import { providerRequestDeadline, type Adapter, type Request } from "./provider-contract.ts";
import { DEFAULT_ENDPOINTS } from "./provider-endpoints.ts";
import { responsesOutputText } from "./manager-llm-adapter.ts";



export type OpenCodeMode = "console";
export const INFERENCE_ENDPOINTS = {
  console: DEFAULT_ENDPOINTS["opencode-console"],
} as const;

// Separate boundary: never forward credentials to arbitrary or redirected URLs.
export function openCodeAdapter(
  mode: OpenCodeMode,
  fetcher: typeof fetch = fetch,
  endpoint: () => string = () => INFERENCE_ENDPOINTS[mode],
): Adapter {
  const execute = async (key: string, request: Request, capture: ReturnType<typeof executionCapture>): ReturnType<Adapter> => {
    if (mode !== "console") throw new Error("Unsupported provider mode.");
    const started = performance.now();
    if (!key.trim() || !request.settings.model.trim())
      return {
        status: "failed",
        text: "",
        error: "OpenCode key or model is missing.",
        ms: performance.now() - started,
      };
    const deadline = request.deadline ?? providerRequestDeadline(request.signal);
    try {
      const plan = mode === "console" ? consoleVerificationPlan(request.settings.model, endpoint()) : undefined;
      if (mode === "console" && !plan) return { status: "failed", text: "", error: "OpenCode Console protocol is unavailable for this model or endpoint.", failure: { category: "unsupported_protocol", summary: "The model protocol is unavailable for this endpoint." } satisfies NormalizedFailure, ms: performance.now() - started };
      const parameters = generationParameterPayload(request.settings.parameters ?? []);
      const fields = cloudGenerationFields(plan?.protocol ?? "chat", parameters, request.settings.maxTokens);
      const body = plan?.protocol === "responses" ? {
        ...fields,
        model: request.settings.model,
        instructions: request.instructions,
        input: request.input,
        ...(request.schema ? { text: { format: { type: "json_schema", name: "lab_output", strict: true, schema: request.schema } } } : {}),
      } : {
        ...fields,
        model: request.settings.model,
        messages: [
          { role: "system", content: request.instructions },
          { role: "user", content: request.input },
        ],
        ...(request.schema ? { response_format: { type: "json_schema", json_schema: { name: "lab_output", strict: true, schema: request.schema } } } : {}),
      };
      const configuration = { ...body };
      delete (configuration as Record<string, unknown>).messages;
      delete (configuration as Record<string, unknown>).input;
      delete (configuration as Record<string, unknown>).instructions;
      const executionParameters = captureExecutionParameters(
        configuration,
        key,
      );
      const stream = !request.schema && request.stream;
      const protocol = plan?.protocol ?? "chat";
      const dispatched = withServerTime({...body,...(stream && nativeStreamFields(protocol))}, await requestClock(deadline.signal, true));
      const requestBody = JSON.stringify(dispatched);
      capture.request({provider:"opencode-console",model:request.settings.model,method:"POST",endpoint:plan?.endpoint ?? endpoint(),body:JSON.parse(requestBody)});
      deadline.signal.throwIfAborted();
      const upstream = await fetcher(plan ? consoleTransportUrl(plan.endpoint) : endpoint(), {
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
      const response = stream ? await collectProviderStream(upstream,protocol,stream,deadline.signal,key) : upstream;
      capture.response({status:response.status,representation:"body-not-captured"});
      if (!response.ok) {
        const payload = await Promise.resolve().then(() => response.json()).catch(() => null);
        if (payload !== null) capture.response({status:response.status,representation:"json",body:payload});
        const billing = responseBilling("opencode-" + mode, payload, endpoint() === INFERENCE_ENDPOINTS[mode], key);
        const failure = responseFailure(response, payload, key);
        return {
          status: "failed",
          text: "",
          failure,
          ...billing,
          error: failure.providerMessage
            ? `OpenCode request failed (${response.status}): ${failure.providerMessage}`
            : `OpenCode request failed (${response.status}). Check account access, model and settings.`,
          ms: performance.now() - started,
          executionParameters,
        };
      }
      let data: any;
      try { data = await response.json(); capture.response({status:response.status,representation:"json",body:data}); }
      catch { return { status: "failed", text: "", error: "The provider returned an invalid response.", failure: { category: "malformed_response", summary: "The provider returned an invalid response.", httpStatus: response.status }, ms: performance.now() - started, executionParameters }; }
      if (!data || typeof data !== "object" || Array.isArray(data)) return { status: "failed", text: "", error: "The provider returned an invalid response.", failure: { category: "malformed_response", summary: "The provider returned an invalid response.", httpStatus: response.status }, ms: performance.now() - started, executionParameters };
      const choice = data.choices?.[0];
      const text = plan?.protocol === "responses"
        ? responsesOutputText(data, "")
        : typeof choice?.message?.content === "string" ? choice.message.content : "";
      const provider = "opencode-" + mode;
      const billing = responseBilling(provider, data, endpoint() === INFERENCE_ENDPOINTS[mode], key);
      const common = {
        text,
        ...billing,
        ms: performance.now() - started,
        executionParameters,
      };
      if (request.deadline && restrictedGeneration(data) && choice?.finish_reason !== "content_filter" && data.incomplete_details?.reason !== "content_filter")
        return {...common,text:"",status:"failed",failure:{category:"refusal",summary:"Provider refused generation."}};
      if (choice?.finish_reason === "length" || (plan?.protocol === "responses" && data.status === "incomplete" && data.incomplete_details?.reason === "max_output_tokens"))
        return {
          ...common,
          status: "incomplete",
          incompleteReason: "max_output_tokens",
          error: "The response reached its output limit.",
        };
      if (choice?.finish_reason === "content_filter" || (plan?.protocol === "responses" && data.status === "incomplete" && data.incomplete_details?.reason === "content_filter"))
        return {
          ...common,
          status: "incomplete",
          incompleteReason: "content_filter",
          error: "The response was restricted by a content filter.",
        };
      if (!text.trim() || (plan?.protocol === "responses" ? data.status !== "completed" : choice?.finish_reason !== "stop"))
        return {
          ...common,
          status: "failed",
          error: "No complete text answer was returned.",
          failure: { category: "malformed_response", summary: "No complete text answer was returned.", httpStatus: response.status },
        };
      return { ...common, status: "succeeded" };
    } catch {
      return {
        status: deadline.timedOut ? "timed-out" : "failed",
        text: "",
        error: deadline.timedOut
          ? "OpenCode request timed out; the remote request may still be billable."
          : request.signal?.aborted ? "Request cancelled." : "OpenCode request could not complete. Check the network and settings.",
        failure: deadline.timedOut
          ? { category: "timeout", summary: "The request timed out.", timeoutMs: deadline.timeoutMs }
          : { category: "transport", summary: "The request could not complete. A network, browser CORS, or local proxy issue may be responsible." },
        ms: performance.now() - started,
      };
    } finally {
      deadline.close();
    }
  };
  return async (key, request) => {
    const capture = executionCapture(key);
    const result = await execute(key, request, capture);
    return {...result, evidence:capture.evidence};
  };
}
