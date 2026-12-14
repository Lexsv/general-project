import { outputLimitDiagnostic } from "./completion-diagnostic.ts";
import type { Attempt } from "./models";
export type TechnicalStatus = Attempt["status"] | "pending" | "output-limit-reached";
/** Only recorded classifications authorize a timeout label; duration and prose do not. */
export function technicalStatus(attempt?: Attempt): TechnicalStatus {
  if (!attempt) return "pending";
  if (attempt.status === "succeeded") return "succeeded";
  return attempt.status === "timed-out" ||
    attempt.failure?.category === "timeout"
    ? "timed-out"
    : outputLimitDiagnostic(attempt) ? "output-limit-reached" : attempt.status;
}
export const timeoutExplanation =
  "The model did not return a complete response within the configured timeout limit. Available partial output and metrics are preserved.";
