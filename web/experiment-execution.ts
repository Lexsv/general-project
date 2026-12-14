import type {ExecutionListener} from "../shared/execution-events";
// OpenAI compatibility is isolated at the application composition boundary.
import {
  createRun as createProviderRun,
  ConfigurationError,
  Engine as ProviderEngine,
  type CredentialSource,
} from "./engine";
import {
  createProviderRegistry,
  type ProviderRegistry,
} from "../shared/provider-registry";
import { respond } from "../shared/openai";
import type { Adapter } from "../shared/provider-contract";
import { type Expert, type Settings, type Run } from "../shared/models";
import { settings } from "../shared/openai-model-compat";
export function createRun(
  question: string,
  reference: string,
  experts: Expert[],
  defaultModel: string,
  defaultProvider = "openai",
  registry = createProviderRegistry(),
  evaluatorSettings?: Settings,
  batchTask?: Readonly<{ id: string; version: number }>,
  evaluationCriteria?: string,
) {
  if (experts.some((expert) => !expert.provider))
    throw new ConfigurationError(
      "Provider identity is required for new configurations.",
    );
  if (reference.trim() && !evaluatorSettings && defaultProvider !== "openai")
    throw new ConfigurationError(
      "Evaluator configuration is required for this provider; no provider-scoped defaults are configured.",
    );
  if (reference.trim() && !evaluatorSettings && !defaultModel.trim())
    throw new ConfigurationError("Select a model for the evaluator.");
  return createProviderRun(
    question,
    reference,
    experts,
    defaultModel,
    defaultProvider,
    registry,
    evaluatorSettings ?? {
      ...settings(defaultModel),
      provider: defaultProvider,
    },
    "current-v1",
    batchTask,
    evaluationCriteria,
  );
}
export class Engine extends ProviderEngine {
  constructor(
    notify: () => void,
    adapter: Adapter = respond,
    overrides: Record<string, Adapter> = {},
    registry: ProviderRegistry = createProviderRegistry(adapter, overrides),
    checkpoint?: (run: Run) => Promise<void>,
  ) {
    super(notify, registry, checkpoint);
  }
  execute(
    run: Run,
    key: string | CredentialSource,
    retryIndex?: number,
    evaluationOnly = false,
    signal?: AbortSignal,
    onEvent?: ExecutionListener,
  ) {
    const resolve =
      typeof key === "string"
        ? (provider: string) => (provider === "openai" ? key : "")
        : key;
    return super.execute(run, resolve, retryIndex, evaluationOnly, signal, onEvent);
  }
}
