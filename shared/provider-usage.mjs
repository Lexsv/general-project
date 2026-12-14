// Preserve numeric provider receipts on non-2xx responses without carrying any
// arbitrary error text, headers or nested diagnostic content into accounting.
const numbers = new Set(["input_tokens", "output_tokens", "total_tokens", "prompt_tokens", "completion_tokens", "cached_tokens", "cache_write_tokens", "ttl_30m_tokens", "ttl_12h_tokens", "reasoning_tokens", "cost", "input", "output", "reasoning", "cache_read", "cache_write_5m", "cache_write_1h"]);
const objects = new Set(["input_tokens_details", "output_tokens_details", "prompt_tokens_details", "completion_tokens_details", "cache_write_tokens_details", "opencode", "tokens"]);
export function providerUsageReceipt(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || depth > 3) return;
  const safe = {};
  for (const [key, value] of Object.entries(raw)) {
    if (numbers.has(key) && typeof value === "number" && Number.isFinite(value) && value >= 0) safe[key] = value;
    else if (key === "estimated" && typeof value === "boolean") safe[key] = value;
    else if (objects.has(key)) {
      const nested = providerUsageReceipt(value, depth + 1);
      if (nested) safe[key] = nested;
    }
  }
  return Object.keys(safe).length ? safe : undefined;
}

// Both arguments to the recursive merge have passed the receipt allowlist.
function mergeKnownUsage(previous, update) {
  const result = {...previous};
  for (const [key, value] of Object.entries(update)) {
    result[key] = objects.has(key) ? mergeKnownUsage(previous?.[key], value) : value;
  }
  return result;
}

export function mergeProviderUsageReceipt(previous, raw) {
  const update = providerUsageReceipt(raw);
  return update ? mergeKnownUsage(previous, update) : previous;
}
