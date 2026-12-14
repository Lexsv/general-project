// Combine reported stage usage only. Unknown splits/totals stay unknown; embeddings
// are deliberately excluded. Pure calculation also supports immutable legacy snapshots.
type Count = number | null;
type AnalysisUsage = {
  enabled?: boolean;
  status?: string;
  request?: unknown;
  usage?: {
    inputTokens?: Count;
    outputTokens?: Count;
    totalTokens?: Count;
  } | null;
};
type Stats = {
  inputTokens?: Count;
  outputTokens?: Count;
  answerTotalTokens?: Count;
  totalLlmTokens?: Count;
  llmMs?: Count;
  queryAnalysisEnabled?: boolean;
  analysis?: AnalysisUsage | null;
};
const count = (value: unknown): Count =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
const sum = (a: Count, b: Count): Count =>
  a !== null && b !== null ? count(a + b) : null;
export function llmUsage(stats: Stats = {}, snapshot?: AnalysisUsage | null) {
  const analysis = snapshot ?? stats.analysis;
  const enabled = snapshot?.enabled ?? stats.queryAnalysisEnabled ?? false;
  const answerInput = count(stats.inputTokens),
    answerOutput = count(stats.outputTokens);
  const answerTotalTokens =
    count(stats.answerTotalTokens) ??
    sum(answerInput, answerOutput) ??
    (!enabled && !Object.hasOwn(stats, "answerTotalTokens")
      ? count(stats.totalLlmTokens)
      : null);
  const answerActive =
    stats.llmMs != null ||
    answerInput !== null ||
    answerOutput !== null ||
    answerTotalTokens !== null;
  const analysisActive =
    enabled &&
    !["disabled", "pending", "not_started"].includes(analysis?.status ?? "");
  const stages: { input: Count; output: Count; total: Count }[] = [];
  if (answerActive)
    stages.push({
      input: answerInput,
      output: answerOutput,
      total: answerTotalTokens,
    });
  if (analysisActive) {
    const input = count(analysis?.usage?.inputTokens),
      output = count(analysis?.usage?.outputTokens);
    stages.push({
      input,
      output,
      total: count(analysis?.usage?.totalTokens) ?? sum(input, output),
    });
  }
  const total = (field: "input" | "output" | "total") =>
    stages.length
      ? stages.reduce<Count>((n, stage) => sum(n, stage[field]), 0)
      : null;
  return {
    answerTotalTokens,
    llmInputTokens: total("input"),
    llmOutputTokens: total("output"),
    totalLlmTokens: total("total"),
  };
}
