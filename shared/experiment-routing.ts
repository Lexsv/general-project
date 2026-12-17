import { httpFailure } from "./normalized-failure";
import { serverClock, withServerTime } from "./server-time-context";
import { estimateContextInput } from "./token-meter";
import { tokenPricing } from "./token-billing";
import {
  providerSupportsPricing,
  requiresProviderKey,
} from "./active-providers";
import { requestQuote, type Quote } from "./experiment-budget";
import {
  validateModelConfiguration,
  type ProviderRegistry,
} from "./provider-registry";
import type { Attempt, Settings } from "./models";
import type { AnswerCheck, QuestionContract } from "./question-validation";
import type { Candidate, Decision, Outcome, Routing } from "./model-router";

export type AutomaticRouting = Exclude<Routing, { mode: "manual" }> & {
  maxCostUsd?: number;
  maxTotalTokens?: number;
  maxGenerationTokens: number;
  timeoutMs: number;
};
export type ExperimentRouting = AutomaticRouting | { mode: "manual" };
export type RoutingSnapshot = {
  groupId: string;
  config: AutomaticRouting;
  format: QuestionContract["format"];
};
export type AttemptRoute = {
  provider: string;
  model: string;
  effective: Settings;
  quote: Quote;
  check?: AnswerCheck;
  allowance?: Quote;
  reason?: string;
};
export type RoutingResult = {
  batchConsumed?: {tokens:number; usd?:number; observedUsd?:number; partialReceipts?:boolean; exposureUsd?:number};
  decisions: {
    provider: string;
    model: string;
    action: Decision["action"];
    reason: string;
  }[];
  reason?: string;
};
export const routeCandidates = (config: AutomaticRouting) =>
  config.mode === "hybrid"
    ? [config.primary, config.fallback]
    : config.candidates;
export const routeDecisions = (decisions: readonly Decision[]) =>
  decisions.map(({ candidate, action, reason }) => ({
    provider: candidate.provider,
    model: candidate.model,
    action,
    reason,
  }));

export function routingEndpoint(registry: ProviderRegistry, id: string) {
  return registry.get(id)?.baseUrl?.() ?? registry.endpointFor(id);
}

export function cappedSettings(
  candidate: Candidate,
  output: number,
): Candidate {
  const rows = candidate.parameters ?? [];
  const cap = rows.find((p) => p.key === "max_output_tokens");
  const other = rows.filter((p) => p.key !== "max_output_tokens");
  return {
    ...candidate,
    maxTokens: output,
    parameters: [
      ...other,
      {
        id: cap?.id ?? "routing-output-cap",
        key: "max_output_tokens",
        enabled: true,
        value: String(output),
      },
    ],
  };
}

export function candidateOutputLimit(candidate:Candidate, batchCap:number,modelCap:number) {
  const cap = candidate.parameters?.find(
    (row) => row.enabled && row.key === "max_output_tokens",
  );
  return Math.min(
    batchCap,
    candidate.maxTokens,
    modelCap,
    cap ? Number(cap.value) : Infinity,
  );
}

export async function assessCandidate(
  registry: ProviderRegistry,
  candidate: Candidate,
  config: AutomaticRouting,
  endpoints: Readonly<Record<string, string>>,
  instructions: string,
  question: string,
  credential: (id: string) => string,
  saved?: (id: string) => boolean,
) {
  const p = registry.get(candidate.provider);
  const caps = p?.capabilities(candidate.model);
  if (
    !p ||
    p.executionAvailable === false ||
    !caps ||
    !registry.modelOptionsFor(p.id).includes(candidate.model) ||
    !registry.modelKinds(p.id, candidate.model).includes("conversational")
  )
    return { skip: "model-unavailable" } as const;
  if (!endpoints[p.id] || endpoints[p.id] !== routingEndpoint(registry, p.id))
    return { skip: "endpoint-changed" } as const;
  if (requiresProviderKey(p.id) && !credential(p.id).trim()) {
    if (!saved?.(p.id)) return { skip: "credential-unavailable" } as const;
    if (endpoints[p.id] !== registry.originalEndpointFor(p.id))
      return { skip: "endpoint-changed" } as const;
  }
  const output = candidateOutputLimit(candidate,config.maxGenerationTokens,caps.maxOutputTokens);
  const settings = cappedSettings(candidate, output);
  if (validateModelConfiguration(p, settings))
    return { skip: "invalid-settings" } as const;
  const limits = p.limits?.(candidate.model);
  const ctx = settings.parameters?.find(
    (row) => row.enabled && row.key === "num_ctx",
  );
  const context = Number(
    ctx?.value ?? limits?.contextWindow ?? caps.contextWindow,
  );
  // Include both role frames, model and effective options. Apply headroom for protocol framing
  // and tokenizer differences; this is an admission estimate, never a provider usage receipt.
  // Use a fixed instant for sizing the outbound clock instruction across eligibility rechecks.
  const envelope = withServerTime(
    {
      model: candidate.model,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: question },
      ],
      settings,
    },
    serverClock(new Date(0)),
  );
  const estimate = await estimateContextInput(candidate.model, envelope);
  if (estimate.estimatedInputTokens === undefined)
    return { skip: "input-estimate-unavailable" } as const;
  const input = Math.ceil(
    estimate.estimatedInputTokens * (estimate.estimateApproximate ? 1.25 : 1.1),
  );
  if (
    !Number.isFinite(context) ||
    input + output > context ||
    input > (limits?.maxInputTokens ?? Infinity)
  )
    return { skip: "context-limit" } as const;
  const pricing = providerSupportsPricing(p.id)
    ? tokenPricing(p.id, candidate.model, endpoints[p.id], input, limits?.price)
    : p.ollamaModel?.(candidate.model)?.local
      ? "local-no-api-charge"
      : undefined;
  return { quote: requestQuote(input, output, pricing) } as const;
}

export function routingOutcome(
  a: Attempt,
  cancelled: boolean,
  timedOut: boolean,
): Outcome {
  const receipt = { usage: a.usage, cost: a.cost, ...(a.dispatched === false && {dispatched:false}) };
  // A proxy outage classification must never mask an explicit provider denial.
  const category = a.failure?.proxyStatus
    ? httpFailure(a.failure.proxyStatus).category
    : a.failure?.category;
  if (cancelled) return { ...receipt, status: "failure", reason: "cancelled" };
  if (category === "refusal" || a.incompleteReason === "content_filter")
    return { ...receipt, status: "failure", reason: "refusal" };
  if (
    ["authentication", "permission", "payment"].includes(a.failure?.category ?? "") ||
    category === "authentication" ||
    category === "permission" ||
    category === "payment"
  )
    return { ...receipt, status: "failure", reason: "policy-denied" };
  if (timedOut || a.status === "timed-out" || category === "timeout")
    return { ...receipt, status: "failure", reason: "timeout" };
  if (a.status === "succeeded" || a.status === "incomplete")
    return {
      ...receipt,
      status: "response",
      text: a.text,
      finish:
        a.status === "succeeded"
          ? "complete"
          : a.incompleteReason === "max_output_tokens"
            ? "output-limit"
            : "incomplete",
    };
  if (
    category === "transport" ||
    category === "service" ||
    category === "rate_limit"
  )
    return {
      ...receipt,
      status: "failure",
      reason: "recoverable",
      uncertain: true,
    };
  return { ...receipt, status: "failure", reason: "ambiguous" };
}
