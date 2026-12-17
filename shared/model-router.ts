import {compareQuotes} from "./routing-money.ts";
import type { Settings } from "./models";
import {
  ExperimentBudget,
  type Quote,
  type Receipt,
} from "./experiment-budget.ts";
import {
  questionValidator,
  type AnswerCheck,
  type QuestionContract,
} from "./question-validation.ts";

export type Candidate = Settings & { provider: string };
type Strategy =
  | { mode: "hybrid"; primary: Candidate; fallback: Candidate }
  | { mode: "budget"; candidates: readonly Candidate[] };

export type Routing =
  { mode: "manual" } | (Strategy & { maxAttempts?: number });
type Failure =
  | "recoverable"
  | "timeout"
  | "cancelled"
  | "refusal"
  | "policy-denied"
  | "ambiguous";
export type Outcome = Receipt & { dispatched?: boolean } &
  (
    | {
        status: "response";
        finish: "complete" | "output-limit" | "incomplete";
        text: string;
      }
    | { status: "failure"; reason: Failure; uncertain?: boolean }
  );

type Assessment = { quote: Quote } | { skip: string };
type Dependencies = {
  beforeDispatch?(candidate: Candidate, quote: Quote, decisions: readonly Decision[]): Promise<void>;
  afterAttempt?(attempt: RoutedAttempt, decisions: readonly Decision[]): Promise<void>;
  assess(
    candidate: Candidate,
    question: string,
    signal?: AbortSignal,
  ): Promise<Assessment>;
  dispatch(
    candidate: Candidate,
    question: string,
    plan: Readonly<Quote>,
    signal?: AbortSignal,
  ): Promise<Outcome>;
};

type RoutedAttempt = {
  candidate: Candidate;
  quote: Quote;
  outcome: Outcome;
  check?: AnswerCheck;
  allowance: ReturnType<ExperimentBudget["reconcile"]>;
};
export type Decision = {
  candidate: Candidate;
  action: "skip" | "dispatch" | "continue" | "stop";
  reason: string;
};

export async function routeQuestion(
  strategy: Exclude<Routing, { mode: "manual" }>,
  contract: QuestionContract,
  budget: ExperimentBudget,
  deps: Dependencies,
  signal?: AbortSignal,
) {
  const validate = questionValidator(contract);
  const question = contract.question;
  const maxAttempts = strategy.maxAttempts ?? 2;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1)
    throw new Error("Invalid attempt limit.");
  if (strategy.mode === "budget" && budget.maxCostUsd === undefined)
    throw new Error("Budget strategy requires a cost limit.");
  const candidates = structuredClone(
    strategy.mode === "hybrid"
      ? [strategy.primary, strategy.fallback]
      : strategy.candidates,
  );
  const identities = candidates.map((c) =>
    JSON.stringify([c.provider, c.model]),
  );
  if (
    !candidates.length ||
    candidates.some(
      (c) =>
        !c.provider.trim() ||
        !c.model.trim() ||
        !Number.isSafeInteger(c.maxTokens) ||
        c.maxTokens < 1,
    ) ||
    new Set(identities).size !== candidates.length
  )
    throw new Error("Invalid or duplicate routing candidate.");

  const remaining = new Set(candidates);
  const attempts: RoutedAttempt[] = [];
  const decisions: Decision[] = [];
  const finish = (reason: string) => ({ reason, attempts, decisions });
  async function assess(candidate: Candidate) {
    const assessment = await deps.assess(candidate, question, signal);
    const skip =
      "skip" in assessment
        ? assessment.skip
        : (budget.check(assessment.quote) ??
          (assessment.quote.output > candidate.maxTokens
            ? "generation-limit"
            : undefined));
    if (skip !== undefined) {
      remaining.delete(candidate);
      decisions.push({ candidate, action: "skip", reason: skip });
      return;
    }
    if ("quote" in assessment) return assessment.quote;
  }

  while (remaining.size && attempts.length < maxAttempts) {
    let selected: { candidate: Candidate; quote: Quote } | undefined;
    const ranked: { candidate: Candidate; quote: Quote }[] = [];
    let checking: Candidate | undefined;
    try {
      for (const candidate of remaining) {
        if (signal?.aborted) return finish("cancelled");
        checking = candidate;
        const quote = await assess(candidate);
        if (quote) ranked.push({ candidate, quote });
        if (quote && strategy.mode === "hybrid") break;
      }
      if (strategy.mode === "budget")
        ranked.sort((a, b) => compareQuotes(a.quote.usd, b.quote.usd));
      const first = ranked[0];
      if (first && !signal?.aborted) {
        checking = first.candidate;
        const quote = await assess(first.candidate);
        if (quote) {
          // A changed quote is usable if it still wins the configured price/order comparison.
          const next = ranked[1];
          if (
            next &&
            (compareQuotes(quote.usd, next.quote.usd) > 0 ||
              (compareQuotes(quote.usd, next.quote.usd) === 0 &&
                candidates.indexOf(first.candidate) >
                  candidates.indexOf(next.candidate)))
          ) {
            remaining.delete(first.candidate);
            decisions.push({
              candidate: first.candidate,
              action: "skip",
              reason: "quote-changed",
            });
          } else selected = { candidate: first.candidate, quote };
        }
      }
    } catch {
      if (checking)
        decisions.push({
          candidate: checking,
          action: "stop",
          reason: signal?.aborted ? "cancelled" : "ambiguous",
        });
      return finish(signal?.aborted ? "cancelled" : "ambiguous");
    }
    if (signal?.aborted) return finish("cancelled");
    if (!selected) continue;
    const { candidate, quote } = selected;
    remaining.delete(candidate);
    // Persistence errors must escape the provider failure classifier.
    const hold = budget.reserve(quote);
    if (typeof hold === "string") {
      decisions.push({ candidate, action: "skip", reason: hold });
      continue;
    }
    try {
      await deps.beforeDispatch?.(candidate, quote, decisions);
    } catch (error) {
      hold.cancel();
      throw error;
    }
    if (signal?.aborted) {
      hold.cancel();
      return finish("cancelled");
    }
    decisions.push({ candidate, action: "dispatch", reason: strategy.mode });
    let outcome: Outcome;
    try {
      outcome = await deps.dispatch(candidate, question, quote, signal);
    } catch {
      outcome = { status: "failure", reason: "ambiguous", uncertain: true };
    }
    const cancelled =
      signal?.aborted ||
      (outcome.status === "failure" && outcome.reason === "cancelled");
    const uncertain =
      !!cancelled ||
      (outcome.status === "failure" &&
        (outcome.reason === "timeout" ||
          outcome.reason === "ambiguous" ||
          !!outcome.uncertain));
    const allowance = outcome.dispatched === false
      ? (hold.cancel(), {input:0, output:0, usd:0})
      : hold.settle(outcome, uncertain);
    const check =
      !cancelled && outcome.status === "response"
        ? validate(outcome.text, outcome.finish)
        : undefined;
    attempts.push({ candidate, quote, outcome, check, allowance });

    const accepted =
      check?.correctness === "correct" && check.completeness === "complete";
    const terminal =
      cancelled ||
      accepted ||
      (outcome.status === "failure" &&
        outcome.reason !== "recoverable" &&
        outcome.reason !== "timeout");
    const reason = cancelled
      ? "cancelled"
      : accepted
        ? "accepted"
        : outcome.status === "failure"
          ? outcome.reason
          : check?.completeness === "incomplete"
            ? "incomplete"
            : check?.format === "invalid"
              ? "invalid-format"
              : "incorrect";
    decisions.push({
      candidate,
      action: terminal ? "stop" : "continue",
      reason,
    });
    await deps.afterAttempt?.(attempts[attempts.length - 1], decisions);
    if (terminal) return finish(reason);
  }
  return finish(
    attempts.length >= maxAttempts ? "attempt-limit" : "no-eligible-candidate",
  );
}
