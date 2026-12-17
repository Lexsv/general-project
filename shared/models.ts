import type { RequestCost } from "./request-cost";
import type { NormalizedFailure } from "./normalized-failure";
import type { ExecutionParameters } from "./execution-parameters";
import type { ApiParameter } from "./api-parameters";
export type Settings = {
  provider?: string;
  model: string;
  maxTokens: number;
  reasoning?: string;
  parameters?: ApiParameter[];
};
export type Expert = Settings & {
  id: string;
  name: string;
  roleLabel?: string;
  description: string;
  rolePrompt: string;
};
// Resolve only the explicit model identity; provider policy lives at the boundary.
export const resolveExpert = (
  expert: Expert,
  defaultModel: string,
  defaultProvider?: string,
): Expert => ({
  ...expert,
  model:
    expert.model ||
    (expert.provider && expert.provider === defaultProvider
      ? defaultModel
      : ""),
});
export type Usage = { input?: number; output?: number; reasoning?: number; cachedInput?: number; cacheWriteInput?: number; longCacheWriteInput?: number; billingIncomplete?: boolean };
export type IncompleteReason =
  "max_output_tokens" | "content_filter" | "max_messages" | "steered";
export type Attempt = {
  dispatched?: boolean;
  route?: import("./experiment-routing").AttemptRoute;
  id: string;
  executionParameters?: ExecutionParameters;
  evidence?: import("./execution-evidence").ExecutionEvidence;
  startedAt?: number;
  actualModel?: string;
  timing?: import("./ollama-protocol").ProviderTiming;
  status: "running" | "succeeded" | "failed" | "timed-out" | "incomplete";
  text: string;
  error?: string;
  failure?: NormalizedFailure;
  incompleteReason?: IncompleteReason;
  usage?: Usage;
  cost?: RequestCost;
  ms: number;
  manual?: Verdict;
};
export type Verdict = "correct" | "incorrect" | "unable_to_assess";
export type Judgment = {
  resultId: string;
  verdict: Verdict;
  explanation: string;
};
export type Result = { id: string; expert: Expert; attempts: Attempt[] };
export type EvaluationAttempt = Attempt & { judgments?: Judgment[] };
export type Run = {
  routingResult?: import("./experiment-routing").RoutingResult;
  id: string;
  snapshot: Readonly<{
    routing?: import("./experiment-routing").RoutingSnapshot;
    validationPolicy?: "current-v1" | "historical-openai-v0";
    providerEndpoints?: Readonly<Record<string, string>>;
    question: string;
    reference: string;
    batchTask?: Readonly<{ id: string; version: number }>;
    evaluationRequested?: boolean;
    evaluationCriteria?: string;
    experts: Expert[];
    evaluator: Settings;
  }>;
  results: Result[];
  evaluations: EvaluationAttempt[];
  evaluationStatus:
    | "pending"
    | "running"
    | "completed"
    | "failed"
    | "skipped"
    | "stale"
    | "not_evaluated";
  started: number;
  ended?: number;
  busy: boolean;
  interrupted?: boolean;
};
export const evaluationRequested = (run: Run) =>
  run.snapshot.evaluationRequested ?? !!run.snapshot.reference.trim();
export const last = <T>(items: T[]) => items.at(-1);
export function totals(attempts: Attempt[]) {
  const sum = (field: "input" | "output") => {
    const values = attempts.flatMap((a) =>
      a.usage?.[field] === undefined ? [] : [a.usage[field]!],
    );
    return values.length
      ? values.reduce((total, value) => total + value, 0)
      : undefined;
  };
  return {
    input: sum("input"),
    output: sum("output"),
    partial: attempts.some(
      (a) => a.usage?.input === undefined || a.usage?.output === undefined,
    ),
  };
}
