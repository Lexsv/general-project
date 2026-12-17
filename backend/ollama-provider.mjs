import {collectProviderStream,nativeStreamFields} from "../shared/provider-stream.ts";
import { AdmissionDenied } from "./daily-admission.mjs";
import {plainCompletion,plainFailureReceipt,providerExecutionEvents,wantsExecutionStream} from "./execution-stream.mjs";
import { defaultProviderRequestTimeoutMs } from "../shared/provider-contract.ts";
import { executionCapture } from "../shared/execution-evidence.ts";
import {
  ollamaUsage,
  OllamaValidationError,
  ollamaModel,
  ollamaEmbeddingDimensions,
  ollamaOptions,
  validOllamaModel,
  ollamaOrigin,
  ollamaRoute,
} from "../shared/ollama-protocol.ts";
import { localUiRequest, readConfig } from "./mcp-routes.mjs";
import { executionSnapshot } from "./knowledge-execution-snapshot.mjs";
import { recognizedNetworkFailure } from "./knowledge-retrieval-failure.mjs";
import { embeddingVerificationText, vectorValid } from "./knowledge-vector-contracts.ts";

export function ollamaBaseUrl(value = process.env.OLLAMA_BASE_URL) {
  const origin = ollamaOrigin(value);
  if (!origin)
    throw new OllamaValidationError(
      "OLLAMA_BASE_URL must be a local Ollama origin without credentials, path, query or fragment.",
    );
  return origin;
}
export function createOllamaProvider({
  baseUrl,
  admission,
  fetcher = fetch,
  timeoutMs = defaultProviderRequestTimeoutMs,
} = {}) {
  let base;
  try {
    base = ollamaBaseUrl(baseUrl);
  } catch {
    /* Invalid native configuration must not disable other providers. */
  }
  async function call(path, body, signal, diagnostics, stream) {
    if (!base)
      throw new OllamaValidationError(
        "Ollama is disabled or unconfigured. Set an approved origin in Providers or OLLAMA_BASE_URL.",
      );
    signal?.throwIfAborted();
    if (admission && (path === "/api/chat" || path === "/api/embed")) {
      const hold = admission.reserve("ollama", body, true);
      try { return await send(path,body,signal,diagnostics,stream); }
      finally { hold.release(); hold.settle(); }
    }
    return send(path,body,signal,diagnostics,stream);
  }
  async function send(path,body,signal,diagnostics,stream) {
    const upstream = await fetcher(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const response = stream ? await collectProviderStream(upstream,"ollama",stream,signal) : upstream;
    diagnostics?.response(executionSnapshot({provider:"ollama",model:body?.model,status:response.status,representation:"body-not-captured"}));
    let data;
    try {
      data = await response.json();
    } catch {
      const error = new OllamaValidationError("Ollama returned an invalid response.");
      error.upstreamStatus = response.status;
      throw error;
    }
    diagnostics?.response(executionSnapshot({provider:"ollama", model:body?.model, status:response.status, representation:"json", body:data}));
    if (!response.ok || data?.error) {
      const error = new OllamaValidationError(
        response.status === 404
          ? "The selected Ollama model is unavailable. Refresh models; no alternative model was used."
          : `Ollama request failed (HTTP ${response.status}).`,
      );
      error.upstreamStatus = response.status;
      error.status = response.status === 404 ? 404 : 502;
      const usage = ollamaUsage(data);
      error.receipt = {
        prompt_eval_count: usage.input,
        eval_count: usage.output,
      };
      throw error;
    }
    return data;
  }
  async function describe(model, signal) {
    if (!validOllamaModel(model))
      throw new OllamaValidationError("Select an installed Ollama model.");
    return ollamaModel(model, await call("/api/show", { model }, signal));
  }
  async function installedModels() {
    const data = await call("/api/tags");
    if (!Array.isArray(data?.models))
      throw new OllamaValidationError(
        "Ollama returned an invalid model catalog.",
      );
    return data.models.filter(item => validOllamaModel(item?.name));
  }
  const embeddingProbes = new Map();
  const requestEmbedding = (model, input) => call("/api/embed", { model, input, truncate: false });
  async function probeEmbeddingDimensions(model) {
    const probe = () => requestEmbedding(model, [embeddingVerificationText]);
    const response = admission ? await admission.within("service:catalog",crypto.randomUUID(),probe) : await probe();
    const vector = response?.embeddings?.[0];
    if (response?.model !== model || !Array.isArray(response.embeddings) ||
        response.embeddings.length !== 1 || !vector?.length || !vectorValid(vector, vector.length)) {
      const error = new OllamaValidationError("Ollama could not verify the embedding dimensions: the probe returned an invalid model or vector.");
      error.status = 502;
      throw error;
    }
    return vector.length;
  }
  async function withEmbeddingDimensions(metadata, digest) {
    if (!metadata.local || !metadata.embedding) return metadata;
    // A tag can be replaced. Cache only against an installed model digest, and
    // clear failed probes so discovery can retry after the provider recovers.
    const { id } = metadata;
    let dimensions;
    if (typeof digest !== "string" || !digest) {
      dimensions = await probeEmbeddingDimensions(id);
    } else {
      let probe = embeddingProbes.get(id);
      if (probe?.digest !== digest) {
        probe = { digest, result: probeEmbeddingDimensions(id) };
        embeddingProbes.set(id, probe);
      }
      try { dimensions = await probe.result; }
      catch (error) {
        if (embeddingProbes.get(id) === probe) embeddingProbes.delete(id);
        throw error;
      }
    }
    return { ...metadata, embeddingDimensions: dimensions, embeddingDimensionSource: "probe" };
  }
  async function describeEmbedding(model) {
    const metadata = await describe(model);
    if (!metadata.local || !metadata.embedding) return metadata;
    const item = (await installedModels()).find(entry => entry.name === model);
    if (!item) throw new OllamaValidationError("The selected Ollama embedding model is not installed. Refresh models.");
    return withEmbeddingDimensions(metadata, item.digest);
  }
  async function discover(probeEmbeddings = true) {
    const models = [];
    for (const item of await installedModels()) {
      const metadata = await describe(item.name);
      if (!probeEmbeddings) { models.push(metadata); continue; }
      try { models.push(await withEmbeddingDimensions(metadata, item.digest)); }
      catch (error) {
        // One unavailable embedding model must not hide the rest of the catalog.
        if (!(error instanceof OllamaValidationError) && !(error instanceof AdmissionDenied) && !recognizedNetworkFailure(error)) throw error;
        models.push(metadata);
      }
    }
    return models;
  }
  async function embed(model, dimensions, input) {
    if (ollamaEmbeddingDimensions(await describeEmbedding(model)) !== dimensions)
      throw new OllamaValidationError("The installed Ollama model does not match the recorded embedding dimensions.");
    return requestEmbedding(model, input);
  }
  async function request(
    value,
    isCurrent = () => true,
    signal,
    guard,
    diagnostics,
    stream,
  ) {
    try {
      if (
        !value ||
        Object.keys(value).some(
          (k) =>
            ![
              "model",
              "messages",
              "stream",
              "options",
              "think",
              "tools",
              "format",
            ].includes(k),
        ) ||
        !Array.isArray(value.messages) ||
        value.stream !== false
      )
        throw new OllamaValidationError("Invalid native Ollama request.");
      const model = await describe(value.model, signal);
      if (!isCurrent() || signal?.aborted)
        return {
          status: 409,
          body: { error: "Ollama request cancelled or superseded.", upstreamStatus:null, nativeFailure:"cancelled" },
        };
      const options = value.options ?? {};
      if (Object.hasOwn(options, "max_output_tokens"))
        throw new OllamaValidationError("The native Ollama output option is num_predict.");
      // Native answer streams and structured calls benefit from a direct answer
      // when the model supports suppressing thinking. Explicit choices still win.
      const defaultThink = (stream || value.format !== undefined) && model.thinking.includes(false) ? false : undefined;
      const think = value.think === undefined ? defaultThink : value.think;
      const params = Object.entries({
        ...options,
        ...(think === undefined ? {} : { think }),
      })
        .filter(([key]) => key !== "num_predict")
        .map(([key, v]) => ({
          id: key,
          enabled: true,
          key,
          value: JSON.stringify(v),
        }));
      const selected = ollamaOptions(
        {
          model: value.model,
          maxTokens: options.num_predict ?? 1024,
          parameters: params,
        },
        model,
      );
      if (value.tools?.length && !model.tools)
        throw new OllamaValidationError(
          "The selected Ollama model does not support tools. Select a compatible model explicitly.",
        );
      if (
        value.messages.some(
          (m) =>
            !m ||
            !["system", "user", "assistant", "tool"].includes(m.role) ||
            typeof m.content !== "string",
        )
      )
        throw new OllamaValidationError(
          "Invalid Ollama conversation messages.",
        );
      const body = { ...value, ...selected, stream: false, ...(stream && nativeStreamFields("ollama")) };
      const dispatch = () => {
        diagnostics?.request(
          executionSnapshot({ provider: "ollama", model: value.model, method:"POST", endpoint:base + "/api/chat", body }),
        );
        return call("/api/chat", body, signal, diagnostics,stream);
      };
      const data = await (guard ? guard(dispatch) : dispatch());
      if (data?.model !== value.model)
        throw new OllamaValidationError(
          "Ollama returned a different model. The response was rejected.",
        );

      return { status: 200, body: data };
    } catch (error) {
      if (error instanceof AdmissionDenied) return error.reply;
      const timeout = error?.name === "TimeoutError",
        cancelled = signal?.aborted && !timeout;
      const message = timeout
        ? "Ollama timed out. Check the server or retry explicitly."
        : cancelled
          ? "Ollama request cancelled."
          : error instanceof OllamaValidationError
            ? error.message
            : "Ollama is unavailable. Check OLLAMA_BASE_URL and the server.";
      return {
        status:
          error.status ??
          (timeout
            ? 504
            : cancelled
              ? 409
              : error instanceof OllamaValidationError
                ? 422
                : 503),
        body: {
          error: message,
          // Preserve the proxy status for retry policy. Only this field describes the upstream.
          upstreamStatus: Number.isInteger(error.upstreamStatus) && error.upstreamStatus >= 100 && error.upstreamStatus <= 599 ? error.upstreamStatus : null,
          ...(error.upstreamStatus >= 400 ? {} : {nativeFailure: timeout ? "timeout" : cancelled ? "cancelled" :
            error instanceof OllamaValidationError ? "protocol" : "transport"}),
          ...(error.receipt ?? {}),
          ...(timeout
            ? {
                failure: {
                  category: "timeout",
                  summary: "The request timed out.",
                  timeoutMs,
                },
              }
            : {}),
        },
      };
    }
  }
  async function route(req, path, reply, interactiveSignal, openStream) {
    if (!path.startsWith(ollamaRoute + "/")) return false;
    if (!localUiRequest(req, "ollama")) {
      reply(403, { error: "Local UI access required." });
      return true;
    }
    try {
      if (path === ollamaRoute + "/config" && req.method === "GET") {
        reply(
          base ? 200 : 503,
          base ? { baseUrl: base } : { error: "Invalid Ollama configuration." },
        );
        return true;
      }
      if (path === ollamaRoute + "/models" && req.method === "GET") {
        reply(200, { models: await discover(), baseUrl: base });
        return true;
      }
      if (path === ollamaRoute + "/request" && req.method === "POST") {
        const capture = req.headers["x-experiment-capture"] === "1" ? executionCapture() : undefined;
        const body = await readConfig(req);
        if (wantsExecutionStream(req) && openStream && !body?.format && !body?.tools) {
          const stream = openStream();
          stream.start();
          const deadline = AbortSignal.any([stream.signal,AbortSignal.timeout(timeoutMs)]);
          const result = await request(body,undefined,deadline,undefined,undefined,providerExecutionEvents(stream,"ollama",true));
          await stream.finish(result.status,result.status < 400 ? plainCompletion("ollama",result.body) : undefined,
            result.status >= 400 ? plainFailureReceipt("ollama",result) : undefined);
          return true;
        }
        const result = await request(body, undefined, AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(interactiveSignal ? [interactiveSignal()] : [])]), undefined, capture);
        reply(result.status, capture ? {...result.body, executionEvidence: capture.evidence} : result.body);
        return true;
      }
      reply(404, { error: "Unsupported Ollama operation." });
    } catch (error) {
      reply([400, 413, 415].includes(error?.status) ? error.status : 503, {
        error: [400, 413, 415].includes(error?.status)
          ? "Invalid native Ollama request."
          : "Ollama model discovery is unavailable. Check OLLAMA_BASE_URL and the server.",
      });
    }
    return true;
  }
  return { discover, describe, describeEmbedding, embed, request, route, baseUrl: base };
}
