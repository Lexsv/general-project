import { readParameterRows, type ApiParameter } from "./api-parameters.ts";
import { isActiveProvider, type ActiveProviderId } from "./active-providers.ts";
import { defaultEmbeddingModel } from "./embedding-config.ts";

export const aiConfigurationRoute = "/api/ai-configuration";
export const aiConfigurationSchemaVersion = 1;

export const aiComponents = {
  managerChat: { group: "conversation", label: "Manager Chat", kind: "chat" },
  instructionDetector: {
    group: "personalization",
    label: "Profile Instruction Detector",
    kind: "structured",
    outputTokens: 512,
  },
  knowledgeAnswer: {
    group: "knowledge",
    label: "Knowledge Base Q&A",
    kind: "rag",
  },
  embeddings: { group: "knowledge", label: "Embeddings", kind: "embedding" },
  architect: {
    group: "experiments",
    label: "Architect",
    kind: "structured",
    outputTokens: 16,
  },
  experimentEvaluator: {
    group: "experiments",
    label: "Evaluator",
    kind: "structured",
    outputTokens: 16,
  },
  workerValidator: {
    group: "workers",
    label: "AI Validator",
    kind: "structured",
    outputTokens: 2048,
  },
} as const;

export type AiComponentId = keyof typeof aiComponents;
export const aiComponentIds = Object.freeze(
  Object.keys(aiComponents) as AiComponentId[],
);
export function isAiComponentId(value: unknown): value is AiComponentId {
  return typeof value === "string" && Object.hasOwn(aiComponents, value);
}

export type AiModelAssignment = Readonly<{
  providerId: ActiveProviderId;
  modelId: string;
  parameters?: ApiParameter[];
}>;
export type AiAssignments = Readonly<Record<AiComponentId, AiModelAssignment>>;
export type AiConfiguration = Readonly<{
  schemaVersion: typeof aiConfigurationSchemaVersion;
  revision: number;
  activeRevision: number;
  updatedAt: number;
  assignments: AiAssignments;
  draft: Readonly<{ baseRevision: number; assignments: AiAssignments }> | null;
}>;

const textDefault = Object.freeze({
  providerId: "openai",
  modelId: "gpt-5.6-terra",
} as const);
export const aiSystemDefaults: AiAssignments = Object.freeze({
  managerChat: textDefault,
  instructionDetector: textDefault,
  knowledgeAnswer: textDefault,
  embeddings: Object.freeze({
    providerId: "openai",
    modelId: defaultEmbeddingModel,
  }),
  architect: textDefault,
  experimentEvaluator: textDefault,
  workerValidator: textDefault,
});

export function parseAiModelAssignment(
  value: unknown,
): AiModelAssignment | undefined {
  if (
    !isRecord(value) ||
    !Object.hasOwn(value, "providerId") ||
    !Object.hasOwn(value, "modelId") ||
    Object.keys(value).some(key => !["providerId", "modelId", "parameters"].includes(key))
  )
    return;
  const { providerId, modelId } = value;
  if (
    !isActiveProvider(providerId) ||
    typeof modelId !== "string" ||
    !modelId ||
    modelId.length > 200 ||
    modelId !== modelId.trim() ||
    /[\p{Cc}]/u.test(modelId)
  )
    return;
  const parameters = readParameterRows(value.parameters);
  if (value.parameters !== undefined && !parameters) return;
  return Object.freeze({ providerId, modelId, ...(parameters && { parameters }) });
}

export function parseAiAssignments(value: unknown): AiAssignments | undefined {
  if (!isRecord(value) || Object.keys(value).length !== aiComponentIds.length)
    return;
  const entries: [AiComponentId, AiModelAssignment][] = [];
  for (const id of aiComponentIds) {
    if (!Object.hasOwn(value, id)) return;
    const pair = parseAiModelAssignment(value[id]);
    if (!pair) return;
    entries.push([id, pair]);
  }
  // Every entry is checked against the complete component list above.
  return Object.freeze(Object.fromEntries(entries)) as AiAssignments;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
