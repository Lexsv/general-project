import {
  contextualRules,
  memoryRules,
  redactValue,
  REDACTION,
} from "./invariant-validator.mjs";

// Only numeric accounting survives withholding. Never copy provider text or source
// metadata into this fallback: unreviewed semantic restrictions cannot be localized.
export function safeAccounting(stats = {}) {
  if (!stats || typeof stats !== "object" || Array.isArray(stats)) return {};
  const keys = [
    "input",
    "output",
    "total",
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "answerTotalTokens",
    "embeddingTokens",
    "embeddingCost",
    "llmCost",
    "totalCost",
    "totalMs",
    "llmMs",
    "retrievalMs",
    "embeddingMs",
  ];
  const safe = Object.fromEntries(
    keys
      .filter(
        (k) =>
          stats[k] === null ||
          (typeof stats[k] === "number" &&
            Number.isFinite(stats[k]) &&
            stats[k] >= 0),
      )
      .map((k) => [k, stats[k]]),
  );
  if (stats.conversationUsage)
    safe.conversationUsage = Object.fromEntries(
      ["inputTokens", "outputTokens", "totalTokens", "cost"].map((k) => [
        k,
        typeof stats.conversationUsage[k] === "number" &&
        Number.isFinite(stats.conversationUsage[k])
          ? stats.conversationUsage[k]
          : null,
      ]),
    );
  return safe;
}
export function discloseRag(
  snapshot,
  rules,
  { reviewed = false, withheld = false } = {},
) {
  if (!snapshot || typeof snapshot !== "object") withheld = true;
  const safe = redactValue(snapshot, rules);
  if (
    !withheld &&
    (!contextualRules(memoryRules(rules)).length || reviewed) &&
    safe &&
    typeof safe === "object" &&
    safe.result &&
    typeof safe.result === "object" &&
    safe.result.stats &&
    typeof safe.result.stats === "object"
  )
    return safe;
  return {
    id: redactValue(snapshot?.id ?? "withheld", rules),
    started_at:
      typeof snapshot?.started_at === "number" ? snapshot.started_at : 0,
    status: ["running", "completed", "failed"].includes(snapshot?.status)
      ? snapshot.status
      : "failed",
    request: { enabled: false, question: REDACTION },
    result: {
      withheld: true,
      answer: REDACTION,
      sources: [],
      stats: safeAccounting(snapshot?.result?.stats),
    },
  };
}
export function discloseDiagnostics(value, rules) {
  if (!value) return value;
  const safe = contextualRules(memoryRules(rules)).length
    ? { ...(value.usage && { usage: safeAccounting(value.usage) }) }
    : redactValue(value, rules);
  const result = safe && typeof safe === "object" ? safe : {};
  if (value.conversationalRag)
    result.conversationalRag = discloseRag(value.conversationalRag, rules);
  return result;
}
