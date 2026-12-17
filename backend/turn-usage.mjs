import { nativeCategories } from "../shared/normalized-failure.ts";
import { createHash } from "node:crypto";
import { contextualRules, memoryRules, redactValue, REDACTION } from "./invariant-validator.mjs";
import { isActiveProvider } from "../shared/active-providers.ts";
import { providerTimingFields } from "../shared/ollama-protocol.ts";

const numeric = ["startedAt", "endedAt", "toolExecutionOffset", "sentInputTokens", "beforeInputTokens", "afterInputTokens", "estimatedInputTokens", "actualInputTokens", "actualOutputTokens", "actualTotalTokens", "cachedInputTokens", "cacheWriteTokens", "longCacheWriteTokens", "providerRequestCost", "estimatedInputCost", "estimatedRequestCost"];
const rates = ["inputPerMillion", "outputPerMillion", "cachedInputPerMillion", "cacheWritePerMillion", "longCacheWritePerMillion"];
const finite = value => typeof value === "number" && Number.isFinite(value) && value >= 0;

export const usageDigest = (sessionId, runId, meterId) =>
  createHash("sha256").update(JSON.stringify([sessionId, runId, meterId])).digest("hex");

/** Accounting is a separate, content-free contract, never a diagnostic payload. */
export function usageEvent(meter, sessionId, runId, rules = []) {
  if (!meter || typeof meter.id !== "string" || !isActiveProvider(meter.provider)) return;
  const id = usageDigest(sessionId, runId, meter.id);
  const text = value => contextualRules(memoryRules(rules)).length ? REDACTION : redactValue(value, rules);
  const payload = { service: "backend", id: meter.id, sessionId, runId, provider: meter.provider,
    model: text(typeof meter.model === "string" ? meter.model : "unknown"), library: "js-tiktoken",
    status: ["completed", "failed", "incomplete"].includes(meter.status) ? meter.status : "incomplete" };
  // IDs from provider implementations are opaque. Hash non-UUID IDs rather than
  // publishing arbitrary strings or colliding redacted identifiers.
  if (!/^[a-f0-9-]{36}$/i.test(payload.id)) payload.id = id;
  // Server-only fields. Client-posted meters cannot set these fields.
  if (typeof meter.priorAttemptId === "string" && /^[a-f0-9-]{36}$/i.test(meter.priorAttemptId))
    payload.priorAttemptId = meter.priorAttemptId;
  if (Number.isInteger(meter.httpStatus) && meter.httpStatus >= 100 && meter.httpStatus <= 599) payload.httpStatus = meter.httpStatus;
  if (nativeCategories.includes(meter.category)) payload.category = meter.category;
  for (const key of numeric) if (finite(meter[key])) payload[key] = meter[key];
  const timing = Object.fromEntries(providerTimingFields.filter(key => finite(meter.timing?.[key])).map(key => [key, meter.timing[key]]));
  if (Object.keys(timing).length) payload.timing = timing;
  for (const key of ["compacted", "providerCostEstimated"]) if (typeof meter[key] === "boolean") payload[key] = meter[key];
  if (["answer", "summary", "extraction"].includes(meter.requestKind)) payload.requestKind = meter.requestKind;
  if (["o200k_base", "cl100k_base"].includes(meter.encoding)) payload.encoding = meter.encoding;
  if (typeof meter.actualModel === "string") payload.actualModel = text(meter.actualModel);
  for (const key of ["pricing", "actualPricing"]) {
    const price = meter[key];
    if (!price || price.currency !== "USD" || !["openai-model-page", "google-pricing", "opencode-discovery", "opencode-mixed", "opencode-catalog", "opencode-fallback"].includes(price.source) || !/^\d{4}-\d{2}-\d{2}$/.test(price.asOf)) continue;
    payload[key] = {currency: "USD", source: price.source, asOf: price.asOf};
    for (const rate of rates) if (finite(price[rate])) payload[key][rate] = price[rate];
  }
  return {id: "usage-" + id, sessionId, type: "metering", payload};
}

/** Append after rollback; the existing history ledger supplies reload/statistics. */
export function persistFailedUsage(db, store, scope, meters, runId, rules) {
  if (!meters?.size || !store.scope(scope.week3, scope.id)) return;
  const table = scope.week3 ? "week3_history_events" : "history_events";
  const existing = db.prepare(`SELECT payload FROM ${table} WHERE sessionId=? AND type='metering'`).all(scope.id);
  const recorded = new Set(existing.map(row => JSON.parse(row.payload).id));
  let sequence = db.prepare(`SELECT COALESCE(MAX(sequence),0) AS n FROM ${table} WHERE sessionId=?`).get(scope.id).n;
  const insert = db.prepare(`INSERT OR IGNORE INTO ${table}(id,sessionId,sequence,type,payload) VALUES(?,?,?,?,?)`);
  for (const meter of meters.values()) {
    const event = usageEvent(meter, scope.id, runId, rules);
    if (!event || recorded.has(event.payload.id)) continue;
    insert.run(event.id, scope.id, ++sequence, event.type, JSON.stringify(event.payload));
    recorded.add(event.payload.id);
    if (rules.length) store.attest(scope, rules, event);
  }
}
