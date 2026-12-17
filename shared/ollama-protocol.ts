import { parameterPayload } from "./api-parameters.ts";
import type { Usage, Settings } from "./models";

export const providerTimingFields = ['totalMs', 'loadMs', 'promptMs', 'generationMs', 'tokensPerSecond', 'promptTokensPerSecond'] as const;
export type ProviderTiming = Partial<Record<typeof providerTimingFields[number], number>>;

/** Native envelope validation shared by single-request and durable conversation execution.
 * Semantic text/tool/schema validation remains the responsibility of the existing adapters.
 */
export function ollamaResponseFailure(data: unknown): 'schema' | 'incomplete' | undefined {
  const value = data as {error?: unknown; done?: unknown; done_reason?: unknown; message?: {role?: unknown; content?: unknown; tool_calls?: unknown}} | null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.error || typeof value.done !== 'boolean') return 'schema';
  if (!value.done || value.done_reason === 'length') return 'incomplete';
  if ((value.message?.role !== undefined && value.message.role !== 'assistant') || typeof value.message?.content !== 'string' ||
      (value.message.tool_calls !== undefined && !Array.isArray(value.message.tool_calls))) return 'schema';
}
export type OllamaConnection = {
  type: "ollama";
  name: string;
  baseUrl: string;
  enabled: boolean;
  timeoutMs: number;
  authentication: "network" | "bearer";
  hasCredential: boolean;
  model: string;
  revision: number;
};

export type OllamaModel = {
  id: string;
  name: string;
  completion: boolean;
  embedding: boolean;
  declaredEmbeddingDimensions?: number;
  embeddingDimensions?: number;
  embeddingDimensionSource?: "probe";
  local: boolean;
  contextWindow: number;
  maxContextWindow: number;
  maxOutputTokens: number;
  tools: boolean;
  thinking: boolean[];
  thinkingDefault?: boolean;
};
export const ollamaNumericOptions = (metadata: OllamaModel) => [
  ["temperature", 0, 2, false],
  ["top_p", 0, 1, false],
  ["top_k", 0, 100000, true],
  ["seed", 0, 2147483647, true],
  ["num_ctx", 512, metadata.maxContextWindow, true],
  ["repeat_last_n", -1, metadata.maxContextWindow, true],
  ["repeat_penalty", 0, Infinity, false],
] as const;
export function validOllamaStopSequences(value: unknown): value is string[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 8 &&
    value.every(item => typeof item === "string" && item.length > 0 && item.length <= 64);
}
export class OllamaValidationError extends Error {}
export const ollamaRoute = "/api/providers/ollama";

// Syntax only. The backend separately enforces the operator's approved origins.
export function ollamaOrigin(value: string | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) &&
        url.href === url.origin + "/" && !/(^|\.)ollama\.com$/i.test(url.hostname))
      return url.origin;
  } catch {
    // An incomplete URL is normal while editing.
  }
}
export const validOllamaModel = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** Rate from actual provider tokens and the corresponding stage duration, never wall time. */
export function providerTokenRate(tokens: unknown, milliseconds: unknown): number | undefined {
  return count(tokens) && typeof milliseconds === 'number' && Number.isFinite(milliseconds) && milliseconds > 0
    ? tokens / (milliseconds / 1000) : undefined;
}
export function ollamaUsage(data: unknown): Usage {
  const v = data as Record<string, unknown> | null;
  return {
    input: count(v?.prompt_eval_count) ? v.prompt_eval_count : undefined,
    output: count(v?.eval_count) ? v.eval_count : undefined,
  };
}
export function ollamaTiming(data: unknown): ProviderTiming {
  const v = data as Record<string, unknown> | null;
  const duration = (key: string) =>
    count(v?.[key]) ? (v![key] as number) / 1e6 : undefined;
  return {
    totalMs: duration("total_duration"),
    loadMs: duration("load_duration"),
    promptMs: duration("prompt_eval_duration"),
    generationMs: duration("eval_duration"),
    tokensPerSecond: providerTokenRate(v?.eval_count, duration('eval_duration')),
    promptTokensPerSecond: providerTokenRate(v?.prompt_eval_count, duration('prompt_eval_duration')),
  };
}
export function ollamaModel(id: string, raw: unknown): OllamaModel {
  const v = raw as Record<string, unknown> | null;
  const info = v?.model_info as Record<string, unknown> | undefined;
  const caps = Array.isArray(v?.capabilities) ? v.capabilities : [];
  const architecture = info?.["general.architecture"];
  if (!validOllamaModel(id) || !v || typeof v !== "object" || Array.isArray(v))
    throw new OllamaValidationError("Invalid Ollama model metadata.");
  // Discovery describes installed models; execution eligibility is checked separately.
  const local =
    !v.remote_host && !v.remote_model && typeof architecture === "string";
  const completion = caps.includes("completion");
  const context =
    typeof architecture === "string"
      ? info?.[architecture + ".context_length"]
      : undefined;
  const max = count(context) ? context : 0;
  const dimensions = typeof architecture === "string" ? info?.[architecture + ".embedding_length"] : undefined;
  const thinkingInfo = v.thinking as
    { values?: unknown; default?: unknown } | undefined;
  const thinking = thinkingInfo?.values;
  // Older servers advertise a boolean thinking capability; explicit newer metadata wins.
  const choices = Array.isArray(thinking)
    ? thinking.filter((x: unknown) => typeof x === "boolean")
    : caps.includes("thinking")
      ? [true, false]
      : [];
  return {
    id,
    name: id,
    completion,
    embedding: caps.includes("embedding"),
    ...(count(dimensions) && dimensions > 0 ? { declaredEmbeddingDimensions: dimensions } : {}),
    local,
    contextWindow: Math.min(max, 32768),
    maxContextWindow: max,
    maxOutputTokens:
      local && completion && max >= 2048 ? Math.min(max - 1024, 16384) : 0,
    tools: caps.includes("tools"),
    thinking: choices,
    ...(typeof thinkingInfo?.default === "boolean"
      ? { thinkingDefault: thinkingInfo.default }
      : {}),
  };
}
export function ollamaOptions(config: Settings, metadata: OllamaModel) {
  if (!metadata.local || !metadata.completion || metadata.maxOutputTokens <= 0)
    throw new OllamaValidationError(
      "Select an installed local conversational model with usable context metadata.",
    );
  if (config.reasoning)
    throw new OllamaValidationError(
      "Ollama does not support reasoning-effort levels. Use the native Thinking control.",
    );
  let params: Record<string, unknown>;
  try {
    params = parameterPayload(config.parameters ?? []);
  } catch {
    throw new OllamaValidationError("Invalid native Ollama parameters.");
  }
  const numeric = ollamaNumericOptions(metadata);
  if (Object.keys(params).some((key) => key !== "think" && key !== "stop" && key !== "max_output_tokens" && !numeric.some(([name]) => name === key)))
    throw new OllamaValidationError(
      "Unsupported Ollama parameter. Use the native parameter controls.",
    );
  const { think, max_output_tokens: maxTokens = config.maxTokens, ...options } = params;
  if (
    think !== undefined &&
    (typeof think !== "boolean" || !metadata.thinking.includes(think))
  )
    throw new OllamaValidationError(
      "This model does not support the selected Thinking value.",
    );
  for (const [key, min, max, integer] of numeric) {
    const value = options[key];
    if (
      value !== undefined &&
      (typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < min ||
        value > max ||
        (integer && !Number.isInteger(value)))
    )
      throw new OllamaValidationError("Invalid Ollama parameter: " + key);
  }
  if (options.stop !== undefined && !validOllamaStopSequences(options.stop))
    throw new OllamaValidationError("stop must be a JSON array of 1–8 nonempty strings.");
  const context = options.num_ctx ?? metadata.contextWindow;
  if (
    typeof maxTokens !== "number" ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1 ||
    maxTokens > metadata.maxOutputTokens ||
    maxTokens >= Number(context)
  )
    throw new OllamaValidationError(
      "Maximum output tokens must fit the selected model and be smaller than context length.",
    );
  return {
    options: { ...options, num_ctx: context, num_predict: maxTokens },
    ...(think === undefined ? {} : { think }),
  };
}

/** Public normalized metadata only; cached data cannot add transport options or raw payloads. */
export function publicOllamaModels(value: unknown): OllamaModel[] {
  if (!Array.isArray(value)) throw new OllamaValidationError('Invalid Ollama catalog.');
  return value.map(m => {
    if (!m || !validOllamaModel(m.id) || typeof m.name !== 'string' ||
        !['completion','embedding','local','tools'].every(k => typeof m[k] === 'boolean') ||
        !['contextWindow','maxContextWindow','maxOutputTokens'].every(k => count(m[k])) ||
        (m.embeddingDimensions !== undefined && (!count(m.embeddingDimensions) || m.embeddingDimensions === 0)) ||
        !Array.isArray(m.thinking) || !m.thinking.every((v:unknown) => typeof v === 'boolean') ||
        (m.thinkingDefault !== undefined && typeof m.thinkingDefault !== 'boolean')) throw new OllamaValidationError('Invalid Ollama catalog.');
    const dimensions = ollamaEmbeddingDimensions(m);
    return { id:m.id,name:m.name,completion:m.completion,embedding:m.embedding,local:m.local,
      contextWindow:m.contextWindow,maxContextWindow:m.maxContextWindow,maxOutputTokens:m.maxOutputTokens,
      tools:m.tools,thinking:[...m.thinking],...(m.thinkingDefault===undefined?{}:{thinkingDefault:m.thinkingDefault}),
      ...(count(m.declaredEmbeddingDimensions) && m.declaredEmbeddingDimensions > 0 ? { declaredEmbeddingDimensions: m.declaredEmbeddingDimensions } : {}),
      ...(dimensions === undefined ? {} : { embeddingDimensions: dimensions, embeddingDimensionSource: 'probe' }) };
  });
}

export function ollamaEmbeddingDimensions(model: OllamaModel | undefined) {
  const dimensions = model?.embeddingDimensions;
  return model?.embedding && model.local && model.embeddingDimensionSource === "probe" && count(dimensions) && dimensions > 0 ? dimensions : undefined;
}
