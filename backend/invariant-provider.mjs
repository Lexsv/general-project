import { createProviderRegistry } from "../shared/provider-registry.ts";
import { managerContextBudget, managerParameterProblem } from "../shared/manager-llm-adapter.ts";
import { createServerManagerLlmAdapter } from "./manager-llm-adapter.ts";

// Only the public model catalog is fetched during capability discovery.
export function invariantProvider(transport, fetcher = fetch, ollamaDiscover) {
  const registry = createProviderRegistry(
    undefined,
    {},
    {
      ollamaDiscover,
      catalogFetch: (url, options) =>
        fetcher(url, { ...options, signal: AbortSignal.timeout(5000) }),
    },
  );
  const catalogs = new Map();
  async function discover(provider) {
    const cached = catalogs.get(provider);
    if (cached && cached.until > Date.now()) return cached.promise;
    const entry = { until: Date.now() + 300000 };
    entry.promise = registry
      .get(provider)
      .discover()
      .then(
        () => true,
        () => {
          entry.until = Date.now() + 15000;
          return false;
        },
      );
    catalogs.set(provider, entry);
    return entry.promise;
  }
  async function compatibility(s, provider, model) {
    if (!["opencode-console","ollama"].includes(provider) || !model)
      return null;
    if (await discover(provider)) {
      const { inputBudget } = managerContextBudget({
        providerId: provider,
        model,
        registry,
      });
      if (Number.isSafeInteger(inputBudget) && inputBudget > 0) return null;
    }
    return {
      maintenanceOnly: false,
      message: "Summary memory requires a verified model input budget. This provider has no usable context limit for the selected model. Choose another model.",
    };
  }
  const adapter = (providerId, model, limit, diagnostics, parameters, streaming) =>
    createServerManagerLlmAdapter({ providerId, model, parameters, ...(streaming && {streaming}) }, registry, transport, limit, diagnostics);
  return {
    registry, compatibility, adapter, discover,
    invalidateOllama() {
      catalogs.delete("ollama");
      registry.get("ollama").onEndpointChanged();
    },
    async parameterProblem(providerId, model, parameters) {
      if (registry.get(providerId)?.discover) await discover(providerId);
      if (!registry.modelOptionsFor(providerId).includes(model)) return "Unsupported generation model.";
      return managerParameterProblem({ providerId, model, registry, parameters });
    },
    async scheduledAdapter(providerId, model, limit, diagnostics, parameters) {
      // A browser's discovered catalog is not available to an unattended process.
      if (registry.get(providerId)?.discover) await discover(providerId);
      return adapter(providerId, model, limit, diagnostics, parameters);
    },
  };
}
