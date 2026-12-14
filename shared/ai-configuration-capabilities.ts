import { validateModelConfiguration } from "./provider-registry.ts";
import {
  aiComponents,
  type AiComponentId,
  type AiModelAssignment,
} from "./ai-configuration-contract.ts";
import { managerContextBudget, managerParameterProblem } from "./manager-llm-adapter.ts";
import type { ProviderRegistry } from "./provider-registry.ts";

/** Checks the requirements inherent to the component. Request-specific checks still run at dispatch. */
export function aiAssignmentProblem(
  registry: ProviderRegistry,
  id: AiComponentId,
  { providerId, modelId, parameters }: AiModelAssignment,
): string | undefined {
  const component = aiComponents[id];
  const provider = registry.get(providerId);
  if (!provider || provider.executionAvailable === false)
    return "This provider is unavailable for execution.";

  if (component.kind === "embedding") {
    if (parameters?.length) return "Embedding models have no configurable overrides.";
    if (!provider.embeddingCatalog?.().includes(modelId))
      return "This model has no supported embedding execution path.";
    return;
  }

  const capabilities = registry.capabilitiesFor(providerId, modelId);
  const minOutput =
    component.kind === "structured" ? component.outputTokens : 16;
  if (
    !registry.modelOptionsFor(providerId).includes(modelId) ||
    !capabilities ||
    !Number.isSafeInteger(capabilities.maxOutputTokens) ||
    capabilities.maxOutputTokens < minOutput
  )
    return "This model has no compatible completion capability.";
  if (component.kind === "structured" && !capabilities.structuredOutput)
    return "This component requires structured output.";
  const parameterProblem = ["architect", "experimentEvaluator"].includes(id)
    ? parameters && validateModelConfiguration(provider, { provider: providerId, model: modelId, maxTokens: Math.min(4096, capabilities.maxOutputTokens), parameters })
    : managerParameterProblem({ providerId, model: modelId, registry, parameters });
  if (parameterProblem) return parameterProblem;
  if (
    component.kind === "rag" ||
    component.kind === "chat" ||
    id === "instructionDetector" ||
    id === "workerValidator"
  ) {
    // Validator transport caps apply after preflight. Use the same default
    // reservation as their Manager adapter's request assessment.
    const { inputBudget } = managerContextBudget({
      providerId,
      model: modelId,
      registry, parameters,
    });
    if (inputBudget === undefined || inputBudget <= 0)
      return "This component requires a known context budget.";
  }
  if (component.kind === "chat" && providerId !== "openai") {
    const supportsTools =
      providerId === "ollama"
        ? provider.ollamaModel?.(modelId)?.tools
        : provider.modelFeatures?.(modelId)?.tools;
    if (supportsTools !== true)
      return "Manager Chat requires known tool support.";
  }
  if (
    provider.validate({
      provider: providerId,
      model: modelId,
      maxTokens: minOutput,
    })
  )
    return "This model does not support the component’s output settings.";
}
