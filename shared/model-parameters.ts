import { isProtectedModelParameter, maxModelParameterRows, maxModelParameterValueLength, modelParameterKeyPattern, parseParameterValue, validateParameters, type ApiParameter } from "./api-parameters.ts";
import { consoleVerificationPlan } from "./opencode-console-verification.ts";
import { DEFAULT_ENDPOINTS } from "./provider-endpoints.ts";
import type { Settings } from "./models";
import { ollamaNumericOptions, validOllamaStopSequences } from "./ollama-protocol.ts";
import type { ProviderAdapter } from "./provider-registry.ts";

export type ParameterDefinition = {
  key: string;
  wireKey?: string;
  label: string;
  description: string;
  documentation: string;
  required?: boolean;
  modelDefault?: string;
  providerDefault?: string;
  applicationDefault?: string;
  modelRangeUnknown?: boolean;
  modelMaximum?: number;
} & (
  | { type: "number"; min?: number; max?: number; integer?: boolean }
  | { type: "boolean" | "enum"; choices: readonly string[] }
  | { type: "string-array" }
);

const documentationByProvider: Record<string, { label: string; href: string }> = {
  openai: { label: "OpenAI Responses API", href: "https://developers.openai.com/api/reference/resources/responses/methods/create" },
  "opencode-console": { label: "OpenCode Inference API", href: "https://opencode.ai/docs/console/api/inference/" },
  ollama: { label: "Ollama Modelfile reference", href: "https://docs.ollama.com/modelfile#valid-parameters-and-values" },
};

const embeddingDocumentation = {
  openai: { label: "OpenAI Embeddings API", href: "https://developers.openai.com/api/reference/resources/embeddings/methods/create" },
  ollama: { label: "Ollama Embeddings API", href: "https://docs.ollama.com/api/embed" },
} as Record<string, { label: string; href: string }>;

export function modelParameterDocumentation(providerId: string | undefined, embedding = false) {
  return providerId ? (embedding ? embeddingDocumentation : documentationByProvider)[providerId] : undefined;
}

// Ollama's published Modelfile defaults can be overridden by the installed model.
const numericParameters = [
  { key: "temperature", label: "Temperature", description: "Controls how much randomness sampling introduces.", min: 0, max: 2, ollamaDefault: "0.8" },
  { key: "top_p", label: "Top P", description: "Samples from tokens within the specified cumulative probability.", min: 0, max: 1, ollamaDefault: "0.9" },
  { key: "top_k", label: "Top K", description: "Limits sampling to the most likely tokens.", min: 0, integer: true, ollamaDefault: "40" },
  { key: "num_ctx", label: "Context length", description: "Sets how many tokens the model can hold in context.", min: 1, integer: true },
  { key: "repeat_last_n", label: "Repetition window", description: "Sets how far back repetition detection looks.", ollamaDefault: "64" },
  { key: "repeat_penalty", label: "Repetition penalty", description: "Adjusts the penalty for repeated tokens.", ollamaDefault: "1.1" },
  { key: "frequency_penalty", label: "Frequency penalty", description: "Penalizes tokens based on how often they have appeared.", min: -2, max: 2 },
  { key: "presence_penalty", label: "Presence penalty", description: "Penalizes tokens that have already appeared.", min: -2, max: 2 },
  { key: "seed", label: "Seed", description: "Sets the starting seed for random sampling.", integer: true, ollamaDefault: "0" },
] as const;

export function modelParameterDefinitions(provider: ProviderAdapter | undefined, model: string): ParameterDefinition[] {
  const caps = provider?.capabilities(model);
  if (!provider || !caps) return [];
  const docs = modelParameterDocumentation(provider.id)?.href;
  if (!docs) return [];
  const local = provider.ollamaModel?.(model);
  const native = local ? ollamaNumericOptions(local) : [];
  const definitions: ParameterDefinition[] = [];
  if (local?.thinking.length) {
    definitions.push({ key: "think", label: "Thinking", type: "boolean",
      description: "Controls whether the model returns thinking output.",
      documentation: "https://docs.ollama.com/capabilities/thinking",
      choices: local.thinking.map(String),
      ...(local.thinkingDefault !== undefined && { modelDefault: String(local.thinkingDefault) }) });
  }
  const levels = caps.reasoningEfforts ?? provider.modelFeatures?.(model)?.reasoningLevels;
  if (levels?.length && caps.supportedParameters.reasoning_effort !== false) {
    definitions.push({ key: "reasoning_effort", label: "Reasoning effort", type: "enum",
      description: "Adjusts how much effort the model spends reasoning before answering.",
      documentation: docs,
      choices: levels, modelDefault: caps.modelReasoningDefault, applicationDefault: caps.defaultReasoning });
  }
  const consoleProtocol = provider.id === "opencode-console"
    ? consoleVerificationPlan(model, DEFAULT_ENDPOINTS["opencode-console"])?.protocol : undefined;
  for (const definition of numericParameters) {
    if ((definition.key === "frequency_penalty" || definition.key === "presence_penalty") && consoleProtocol !== "chat") continue;
    const rule = native.find(([key]) => definition.key === key);
    if (rule || caps.supportedParameters[definition.key] === true) {
      definitions.push({
        ...definition, type: "number", documentation: docs,
        modelRangeUnknown: provider.id === "opencode-console" || !!local,
        ...(rule && { min: rule[1], max: Number.isFinite(rule[2]) ? rule[2] : undefined, integer: rule[3] }),
        ...(local && "ollamaDefault" in definition && { providerDefault: definition.ollamaDefault }),
        ...(local && definition.key === "num_ctx" && {
          documentation: "https://docs.ollama.com/context-length", applicationDefault: String(local.contextWindow),
          modelMaximum: local.maxContextWindow,
        }),
      });
    }
  }
  if (provider.id === "openai" && caps.supportedParameters.top_logprobs !== false) definitions.push({
    key: "top_logprobs", label: "Token log probabilities", type: "number", min: 0, max: 20, integer: true,
    modelRangeUnknown: true, description: "Requests log probabilities for the most likely tokens.", documentation: docs,
  });
  if (local) definitions.push({ key: "stop", label: "Stop sequences", type: "string-array",
    description: "Stops generation at any of the listed sequences.", documentation: docs });
  if (caps.maxOutputTokens > 0 && caps.supportedParameters.max_output_tokens !== false &&
    (provider.id !== "opencode-console" || caps.supportedParameters.max_completion_tokens !== false)) {
    const wireKey = local ? "num_predict" :
      consoleProtocol === "chat"
        ? "max_completion_tokens" : undefined;
    definitions.push({ key: "max_output_tokens", wireKey, label: "Maximum output tokens", type: "number",
      description: local
        ? "Caps generated tokens. The cap must be smaller than the configured context length."
        : "Caps the tokens the model may generate for one response.",
      documentation: docs, min: local ? 1 : 16, max: caps.maxOutputTokens, integer: true, modelRangeUnknown: !!local,
      ...(!local && {modelMaximum: caps.maxOutputTokens}) });
  }
  return definitions;
}

export function modelParameterRowsProblem(
  definitions: ParameterDefinition[],
  parameters: ApiParameter[],
  reasoning?: string,
): string | undefined {
  return validateParameters(parameters) ?? modelParameterProblem(definitions, { parameters, reasoning });
}

export function modelParameterProblem(definitions: ParameterDefinition[], config: Pick<Settings, "parameters" | "reasoning">): string | undefined {
  const rows = config.parameters ?? [];
  if (rows.length > maxModelParameterRows) return `Use at most ${maxModelParameterRows} parameter rows.`;
  const keys = new Set<string>();
  for (const row of rows) {
    if (!row.key && !row.enabled && !row.value) continue;
    if (!modelParameterKeyPattern.test(row.key)) return "Enter a parameter key using lowercase letters, digits, and underscores.";
    if (keys.has(row.key)) return `Duplicate parameter: ${row.key}.`;
    if (row.value.length > maxModelParameterValueLength) return `The value for ${row.key} exceeds ${maxModelParameterValueLength} characters.`;
    keys.add(row.key);
  }
  const reasoning = config.reasoning;
  if (reasoning && !definitions.some(definition =>
    definition.key === "reasoning_effort" && definition.type === "enum" &&
    definition.choices.includes(reasoning))) {
    return "The configured reasoning level is unavailable for this model.";
  }
  for (const row of rows) {
    if (!row.enabled) continue;
    if (isProtectedModelParameter(row.key)) return `The ${row.key} field is managed by the application.`;
    const definition = definitions.find(option => option.key === row.key);
    if (!definition)
      return `Parameter support is unavailable for this model: ${row.key}. Disable or remove the override.`;
    if (row.key === "reasoning_effort" && reasoning)
      return "The configuration contains two reasoning overrides.";
    if (definition.type === "number") {
      const value = parseParameterValue(row.value);
      if (typeof value !== "number" || !Number.isFinite(value) ||
        (definition.integer && !Number.isInteger(value)) ||
        (definition.min !== undefined && value < definition.min) ||
        (definition.max !== undefined && value > definition.max))
        return `Invalid value for ${definition.label}.`;
    } else if (definition.type === "string-array") {
      if (!validOllamaStopSequences(parseParameterValue(row.value))) return "stop must be a JSON array of 1–8 nonempty strings.";
    } else if (!definition.choices.includes(row.value)) {
      return `Invalid value for ${definition.label}.`;
    }
  }
}
