import type { Attempt } from "./models";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};

/** Native termination metadata only; token counts and error prose are not evidence. */
export function outputLimitReason(payload: unknown): string | undefined {
  const body = record(payload);
  if (body.done === true && body.done_reason === "length") return "length";
  if (body.status === "incomplete" && record(body.incomplete_details).reason === "max_output_tokens")
    return "max_output_tokens";
  if (Array.isArray(body.choices) && record(body.choices[0]).finish_reason === "length")
    return "length";
}

export function restrictedGeneration(payload: unknown): boolean {
  const body=record(payload);
  return record(body.incomplete_details).reason==="content_filter" ||
    (Array.isArray(body.choices) && body.choices.some(c=>record(c).finish_reason==="content_filter" || !!record(record(c).message).refusal)) ||
    (Array.isArray(body.output) && body.output.some(m=>Array.isArray(m?.content) && m.content.some((v:unknown)=>record(v).type==="refusal")));
}

function capturedResponse(attempt?: Attempt) {
  const response = record(attempt?.evidence?.response);
  return { response, body: record(response.body) };
}

/** Read-only projection: historical receipts and evaluation records are never rewritten. */
export function outputLimitDiagnostic(attempt?: Attempt) {
  if (attempt?.status !== "incomplete" || attempt.failure) return undefined;
  const { response, body } = capturedResponse(attempt);
  const httpStatus = typeof response.status === "number" && Number.isInteger(response.status)
    && response.status >= 100 && response.status <= 599 ? response.status : undefined;
  if (httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300)) return undefined;
  const nativeReason = outputLimitReason(body);
  if (!nativeReason && attempt.incompleteReason !== "max_output_tokens") return undefined;
  return { code: "OUTPUT_LIMIT_REACHED" as const, nativeReason, httpStatus };
}

/** Recover only an actually captured final/partial answer, never the thinking channel. */
export function capturedAnswer(attempt?: Attempt): string {
  if (attempt?.text || attempt?.status !== "incomplete") return attempt?.text ?? "";
  const { body } = capturedResponse(attempt);
  const content = record(body.message).content;
  if (typeof content === "string") return content;
  const choice = Array.isArray(body.choices) ? record(body.choices[0]) : {};
  const chatContent = record(choice.message).content;
  if (typeof chatContent === "string") return chatContent;
  if (Array.isArray(body.output)) return body.output.flatMap(item => {
    const message = record(item);
    return message.type === "message" && Array.isArray(message.content)
      ? message.content.flatMap(part => {
        const value = record(part);
        return value.type === "output_text" && typeof value.text === "string" ? [value.text] : [];
      }) : [];
  }).join("\n");
  return "";
}

/** Only explicitly returned reasoning fields; no inferred or fabricated reasoning. */
export function capturedThinking(attempt?: Attempt): string | undefined {
  const { body } = capturedResponse(attempt);
  const thinking = record(body.message).thinking;
  if (typeof thinking === "string" && thinking.trim()) return thinking;
  const choice = Array.isArray(body.choices) ? record(body.choices[0]) : {};
  const message = record(choice.message);
  const reasoning = message.reasoning_content ?? message.reasoning;
  if (typeof reasoning === "string" && reasoning.trim()) return reasoning;
  // Responses API exposes returned summaries, not private or encrypted reasoning.
  const summaries = Array.isArray(body.output) ? body.output.flatMap(item => {
    const entry = record(item);
    return entry.type === "reasoning" && Array.isArray(entry.summary)
      ? entry.summary.flatMap(part => {
        const value = record(part);
        return value.type === "summary_text" && typeof value.text === "string" ? [value.text] : [];
      }) : [];
  }).join("\n") : "";
  return summaries.trim() ? summaries : undefined;
}

export function outputLimitExplanation(text: string): string {
  return text.trim()
    ? "The model exhausted its output token budget before completing the answer. The partial answer is preserved and has not been evaluated."
    : "The model exhausted its output token budget before producing a final answer.";
}
