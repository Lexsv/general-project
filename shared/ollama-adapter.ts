import {executionHeaders,readExecutionResponse,rememberExecutionUsage} from "./execution-stream-client.ts";
import { defaultProviderRequestTimeoutMs } from "./provider-contract.ts";
import { outputLimitReason, outputLimitExplanation } from "./completion-diagnostic.ts";
import { executionCapture, capturedEvidence, type ExecutionEvidence } from "./execution-evidence.ts";
import type { Adapter } from "./provider-contract";
import {
  OllamaValidationError,
  ollamaOptions,
  ollamaUsage,
  ollamaTiming,
  ollamaResponseFailure,
  ollamaRoute,
  type OllamaModel,
} from "./ollama-protocol.ts";
import { captureExecutionParameters } from "./execution-parameters.ts";
import { httpFailure, nativeReceipt, type NormalizedFailure } from "./normalized-failure.ts";

export function ollamaAdapter(
  metadata: (model: string) => OllamaModel | undefined,
  fetcher: typeof fetch = fetch,
): Adapter {
  return async (_key, request) => {
    const started = performance.now();
    const capture = executionCapture();
    const timeoutMs = request.deadline?.timeoutMs ?? defaultProviderRequestTimeoutMs;
    let receivedUsage: ReturnType<typeof ollamaUsage> | undefined;
    let executionParameters:
      ReturnType<typeof captureExecutionParameters> | undefined;
    try {
      const model = metadata(request.settings.model);
      if (!model)
        throw new OllamaValidationError(
          "Refresh Ollama models in Connections; the selected model is unavailable.",
        );
      const parameters = ollamaOptions(request.settings, model);
      executionParameters = captureExecutionParameters(parameters, "");
      const body = {
        model: request.settings.model,
        messages: [
          { role: "system", content: request.instructions },
          { role: "user", content: request.input },
        ],
        stream: false,
        ...parameters,
        ...(request.schema ? { format: request.schema } : {}),
      };
      capture.request({boundary:"local proxy; provider dispatch not confirmed",method:"POST",endpoint:ollamaRoute+"/request",provider:"ollama",model:body.model,body});
      request.signal?.throwIfAborted();
      const observer = request.stream?.observer;
      const stream = !request.schema && observer ? {...observer,
        onEvent:rememberExecutionUsage(observer.onEvent,event=>{receivedUsage={input:event.input,output:event.output};}),
      } : undefined;
      const upstream = await fetcher(ollamaRoute + "/request", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Day18-UI": "ollama", "X-Experiment-Capture": "1", ...executionHeaders(stream) },
        body: JSON.stringify(body),
        signal: request.signal,
      });
      const response = await readExecutionResponse(upstream,stream);
      capture.response({boundary:"local proxy",status:response.status,representation:"body-not-captured"});
      const data = await response.json();
      const {executionEvidence: _captured, ...proxyBody} = data ?? {};
      capture.response({boundary:"local proxy",status:response.status,representation:"json",body:data && typeof data === "object" && !Array.isArray(data) ? proxyBody : data});
      const metrics = {
        evidence: {...capture.evidence, ...(data?.executionEvidence ? capturedEvidence(data.executionEvidence) as ExecutionEvidence : {})},
        usage: ollamaUsage(data),
        timing: ollamaTiming(data),
        actualModel: typeof data?.model === "string" ? data.model : undefined,
        ms: performance.now() - started,
        executionParameters: captureExecutionParameters(
          { model: body.model, ...parameters },
          "",
        ),
      };
      if (!response.ok) {
        const { httpStatus, category } = nativeReceipt(data);
        const timeout = data?.failure?.category === "timeout";
        const failure: NormalizedFailure = httpStatus && httpStatus >= 400
          ? httpFailure(httpStatus)
          : timeout || category === "timeout"
            ? { category: "timeout", summary: "The request timed out.",
                ...(Number.isFinite(data.failure?.timeoutMs) && data.failure.timeoutMs > 0
                  ? { timeoutMs: data.failure.timeoutMs } : {}) }
            : category === "protocol"
              ? { category: "malformed_response", summary: "Ollama protocol error." }
              : category === "cancelled"
                ? { category, summary: "Ollama request cancelled." }
                : { category: "transport", summary: "No Ollama response received." };
        if (httpStatus !== undefined) failure.httpStatus = httpStatus;
        // Keep the local gateway decision separate from the upstream receipt.
        failure.proxyStatus = response.status;
        return {
          ...metrics,
          ...(data?.limitCode && response.status === 403 && {dispatched:false}),
          status: timeout ? "timed-out" : "failed",
          text:
            typeof data?.message?.content === "string"
              ? data.message.content
              : "",
          failure,
          error:
            typeof data?.error === "string"
              ? data.error
              : "Ollama request failed.",
        };
      }
      if (request.deadline && (data?.message?.refusal || data?.done_reason === "content_filter")) {
        return {...metrics,text:"",status:"failed",failure:{category:"refusal",summary:"Provider restricted generation."}};
      }
      if (request.deadline && data?.done_reason && !["length","stop"].includes(data.done_reason)) {
        return {...metrics,text:"",status:"failed",error:"Unrecognized model termination."};
      }
      const nativeFailure = ollamaResponseFailure(data);
      if (nativeFailure === "schema")
        return {
          ...metrics,
          status: "failed",
          text: "",
          error: "Ollama returned an invalid response.",
        };
      if (nativeFailure === "incomplete")
        return {
          ...metrics,
          status: "incomplete",
          text: typeof data?.message?.content === "string" ? data.message.content : "",
          ...(outputLimitReason(data) ? { incompleteReason: "max_output_tokens" as const } : {}),
          error: outputLimitReason(data)
            ? outputLimitExplanation(typeof data?.message?.content === "string" ? data.message.content : "")
            : "Ollama returned an incomplete response; the exact reason was not provided.",
        };
      if (
        typeof data?.message?.content !== "string" ||
        !data.message.content.trim()
      )
        return {
          ...metrics,
          status: "failed",
          text: "",
          error: "Ollama returned no answer text.",
        };
      return { ...metrics, status: "succeeded", text: data.message.content };
    } catch (error) {
      const timeout = error instanceof Error && error.name === "TimeoutError";
      return {
        evidence: capture.evidence,
        usage:receivedUsage,
        status: timeout ? "timed-out" : "failed",
        text: "",
        executionParameters,
        ...(timeout
          ? {
              failure: {
                category: "timeout" as const,
                summary: "The request timed out.",
                timeoutMs,
              },
            }
          : {}),
        ms: performance.now() - started,
        error: timeout
          ? "The request timed out."
          : request.signal?.aborted ? "Request cancelled." : error instanceof OllamaValidationError
            ? error.message
            : "Ollama is unavailable. Check the configured Base URL and server.",
      };
    }
  };
}
