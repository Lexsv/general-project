import { useCallback, useEffect, useState } from "react";
import { experimentRequest } from "./experiment-api";
import {
  cappedSettings,
  candidateOutputLimit,
  routeCandidates,
  routingEndpoint,
  type AutomaticRouting,
} from "../shared/experiment-routing";
import { defaultProviderRequestTimeoutMs } from "../shared/provider-contract";
import {
  validateModelConfiguration,
  type ProviderRegistry,
} from "../shared/provider-registry";
import type { Candidate } from "../shared/model-router";
import { requiresProviderKey } from "../shared/active-providers";
import { tokenPricing } from "../shared/token-billing";

export type StrategyMode = AutomaticRouting["mode"];
export type Definitions = Partial<Record<StrategyMode, AutomaticRouting>>;
export const strategyNames = {
  manual: "Manual",
  hybrid: "Hybrid",
  budget: "Budget",
};
export const blankCandidate = (): Candidate => ({
  provider: "",
  model: "",
  maxTokens: 1024,
});
export function newStrategy(mode: StrategyMode): AutomaticRouting {
  const limits = {
    maxAttempts: 2,
    timeoutMs: defaultProviderRequestTimeoutMs,
    maxGenerationTokens: 1024,
  };
  return mode === "hybrid"
    ? { ...limits, mode, primary: blankCandidate(), fallback: blankCandidate() }
    : { ...limits, mode, candidates: [], maxCostUsd: undefined };
}
export function candidateRates(registry: ProviderRegistry, c: Candidate) {
  const adapter = registry.get(c.provider);
  if (adapter?.ollamaModel?.(c.model)?.local)
    return { inputPerMillion: 0, outputPerMillion: 0 };
  const rates = tokenPricing(
    c.provider,
    c.model,
    routingEndpoint(registry, c.provider),
    0,
    adapter?.limits?.(c.model)?.price,
  );
  return rates?.source === "opencode-fallback" ? undefined : rates;
}
export function strategyProblem(
  c: AutomaticRouting | undefined,
  registry: ProviderRegistry,
): string {
  if (!c) return "Configuration required.";
  const positive = (n: number | undefined) =>
    Number.isSafeInteger(n) && Number(n) > 0;
  if (!positive(c.maxGenerationTokens))
    return "Enter a positive whole-number output limit.";
  if (!positive(c.timeoutMs) || c.timeoutMs > defaultProviderRequestTimeoutMs)
    return "Request timeout must be within the provider deadline.";
  if (!positive(c.maxAttempts ?? 2) || (c.maxAttempts ?? 2) > 100)
    return "Choose between 1 and 100 attempts.";
  if (
    (c.mode === "budget" || c.maxCostUsd !== undefined) &&
    (!Number.isFinite(c.maxCostUsd) || Number(c.maxCostUsd) < 0)
  )
    return "Enter a nonnegative experiment cost in USD.";
  if (
    c.maxTotalTokens !== undefined &&
    (!Number.isSafeInteger(c.maxTotalTokens) || c.maxTotalTokens < 0)
  )
    return "Enter a nonnegative whole-number cumulative token limit.";
  const candidates = routeCandidates(c);
  if (!candidates.length || candidates.length > 100)
    return "Choose between 1 and 100 candidates.";
  const identities = new Set<string>();
  for (const candidate of candidates) {
    const adapter = registry.get(candidate.provider);
    const caps = adapter?.capabilities(candidate.model);
    if (
      !adapter ||
      adapter.executionAvailable === false ||
      !caps ||
      !registry.modelOptionsFor(candidate.provider).includes(candidate.model) ||
      !registry
        .modelKinds(candidate.provider, candidate.model)
        .includes("conversational")
    )
      return "Choose an available generation model for each candidate.";
    const identity = JSON.stringify([candidate.provider, candidate.model]);
    if (identities.has(identity))
      return "Choose distinct provider and model pairs.";
    identities.add(identity);
    if (!positive(candidate.maxTokens))
      return "Enter a positive output limit for each candidate.";
    const rawProblem = validateModelConfiguration(adapter, candidate);
    if (rawProblem) return rawProblem;
    const cap = candidateOutputLimit(
      candidate,
      c.maxGenerationTokens,
      caps.maxOutputTokens,
    );
    const problem = validateModelConfiguration(
      adapter,
      cappedSettings(candidate, cap),
    );
    if (problem) return problem;
  }
  return "";
}
// Saved definitions have already passed structural validation. Availability can
// change independently, and the router can still use another eligible model.
export function launchConfigurationProblem(
  config: AutomaticRouting | undefined,
  registry: ProviderRegistry,
  connected: (provider: string) => boolean,
) {
  if (!config) return "Configure this strategy in Providers.";
  const candidates = routeCandidates(config);
  const usable = candidates.filter((c) => {
    const adapter = registry.get(c.provider);
    return (
      adapter &&
      adapter.executionAvailable !== false &&
      registry.modelOptionsFor(c.provider).includes(c.model) &&
      registry.modelKinds(c.provider, c.model).includes("conversational") &&
      (!requiresProviderKey(c.provider) || connected(c.provider))
    );
  });
  if (!usable.length)
    return "Connect a configured provider or select an available model in Providers.";
  if (
    config.maxCostUsd !== undefined &&
    !usable.some((c) => candidateRates(registry, c))
  )
    return "No configured candidate has known pricing for the cost cap.";
  return "";
}
export function strategySummary(c?: AutomaticRouting) {
  if (!c) return "No configuration saved";
  const list = routeCandidates(c).map((x) => x.model);
  return (
    (c.mode === "hybrid" ? list.join(" → ") : list.join(", ")) +
    " · " +
    (c.maxAttempts ?? 2) +
    " attempts" +
    (c.maxCostUsd === undefined ? "" : " · $" + c.maxCostUsd + " cap")
  );
}
export function useRoutingSettings() {
  const [definitions, setDefinitions] = useState<Definitions>({});
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      setDefinitions(
        await experimentRequest<Definitions>("/config/strategies"),
      );
      setError("");
    } catch {
      setError("Strategy settings could not be loaded. Reload before saving.");
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  async function save(
    config: AutomaticRouting,
    previous: AutomaticRouting | null,
  ) {
    setDefinitions(
      await experimentRequest<Definitions>("/config/strategies", "PUT", {
        config,
        previous,
      }),
    );
    setError("");
  }
  return { definitions, error, reload, save };
}
