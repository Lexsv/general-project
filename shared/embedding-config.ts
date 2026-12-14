import { validOllamaModel } from "./ollama-protocol.ts";

export const embeddingModels = {
  "text-embedding-3-small": { dimensions: 1536, inputPerMillion: 0.02 },
  "text-embedding-3-large": { dimensions: 3072, inputPerMillion: 0.13 },
  "text-embedding-ada-002": { dimensions: 1536, inputPerMillion: 0.1 },
} as const;
type OpenAIEmbeddingModel = keyof typeof embeddingModels;
type OllamaEmbeddingModel = `ollama|${number}|${string}`;
export type EmbeddingModel = OpenAIEmbeddingModel | OllamaEmbeddingModel;
export const defaultEmbeddingModel: EmbeddingModel = "text-embedding-3-small";
export const embeddingTariffDate = "2026-11-30";
export const indexRoute = "/api/knowledge/index";
export const collections = {
  "Fixed Size": "challenge_kb_fixed",
  "Structure-based": "challenge_kb_structured",
} as const;
export const isEmbeddingModel = (id: string): id is OpenAIEmbeddingModel =>
  Object.hasOwn(embeddingModels, id);
export function ollamaEmbeddingKey(id: string, dimensions: number): OllamaEmbeddingModel {
  return `ollama|${dimensions}|${id}`;
}
// Legacy OpenAI IDs remain unchanged. Local keys carry the recorded vector space
// in existing cache and job columns, independently of subsequent model discovery.
export function embeddingProfile(key: string) {
  if (isEmbeddingModel(key))
    return { provider: "openai", modelId: key, dimensions: embeddingModels[key].dimensions, rate: embeddingModels[key].inputPerMillion } as const;
  const match = typeof key === "string" && /^ollama\|([1-9]\d*)\|(.+)$/.exec(key);
  if (!match || !validOllamaModel(match[2])) return undefined;
  const dimensions = Number(match[1]);
  if (!Number.isSafeInteger(dimensions)) return undefined;
  return { provider: "ollama", modelId: match[2], dimensions, rate: 0 } as const;
}
export function embeddingModelLabel(key: string | null | undefined) {
  return key == null ? key : embeddingProfile(key)?.modelId ?? key;
}
export function embeddingPricing(provider: string, model: string) {
  return provider === "openai" && isEmbeddingModel(model)
    ? {
        inputPerMillion: embeddingModels[model].inputPerMillion,
        currency: "USD",
        asOf: embeddingTariffDate,
      }
    : undefined;
}
export function estimatedEmbeddingCost(
  tokens: number | null,
  model: EmbeddingModel,
) {
  const rate = embeddingProfile(model)?.rate;
  return rate === 0 ? 0 : tokens === null || rate === undefined
    ? null
    : (tokens * rate) / 1_000_000;
}
