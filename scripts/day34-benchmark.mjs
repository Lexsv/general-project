// Offline, deterministic provider scripts. Wall times include the local router and SQLite.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { ExperimentBudget, requestQuote } from "../shared/experiment-budget.ts";
import { routeQuestion } from "../shared/model-router.ts";
import { DEFAULT_ENDPOINTS } from "../shared/provider-endpoints.ts";
import { tokenCost, tokenPricing } from "../shared/token-billing.ts";
import { estimateContextInput } from "../shared/token-meter.ts";
import { historicalContext, summarizeBounded } from "../shared/context-compaction.ts";
import { createDailyAdmission } from "../backend/daily-admission.mjs";
import { tasks } from "./day34-tasks.mjs";

const candidates = ["gpt-5.6-terra", "gpt-5.6-luna"].map((model) => ({
  provider: "openai",
  model,
  maxTokens: 128,
}));
const price = (c) => tokenPricing(c.provider, c.model, DEFAULT_ENDPOINTS.openai);
const usage = { input: 96, output: 12, cachedInput: 0, cacheWriteInput: 0, longCacheWriteInput: 0 };
const receipt = {
  input_tokens: 96,
  output_tokens: 12,
  input_tokens_details: {
    cached_tokens: 0,
    cache_write_tokens: 0,
    cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 0 },
  },
};
const round = (n) => Number(n.toFixed(2));
async function batch(mode, scenario, width) {
  const db = new DatabaseSync(":memory:");
  const policy =
    mode === "budget" ? createDailyAdmission(db, { dailyUsd: 1, requests: 12 }) : undefined;
  const route = policy
    ? { mode, candidates }
    : { mode, primary: candidates[0], fallback: candidates[1] };
  const budget = new ExperimentBudget({ maxCostUsd: 1 });
  const times = [];
  let active = 0,
    peak = 0,
    attempts = 0,
    failures = 0,
    correct = 0;
  const start = performance.now();
  const run = async (i) => {
    const before = performance.now();
    let n = 0;
    const task = tasks[i % tasks.length];
    const result = await routeQuestion(route, task, budget, {
      assess: async (c) => ({ quote: requestQuote(512, 128, price(c)) }),
      dispatch: async (c) => {
        const hold = policy?.reserve(c.provider, {
          model: c.model,
          input: task.question,
          max_output_tokens: c.maxTokens,
        });
        attempts++;
        n++;
        peak = Math.max(peak, ++active);
        try {
          await delay(8);
          if (scenario === "outage" || (scenario === "transient" && n === 1)) {
            failures++;
            return { status: "failure", reason: "recoverable" }; // scripted gateway 503, no billing receipt
          }
          if (hold) assert.ok(hold.settle({ model: c.model, usage: receipt }));
          return {
            status: "response",
            text: task.reference,
            finish: "complete",
            usage,
            cost: { usd: tokenCost(usage, price(c)) },
          };
        } finally {
          active--;
          hold?.release();
        }
      },
    });
    if (result.reason === "accepted") correct++;
    times.push(performance.now() - before);
  };
  for (let j = 0; j < 12; j += width)
    await Promise.all(
      Array.from({ length: width }, (_, k) =>
        policy ? policy.within("general", String(j + k), () => run(j + k)) : run(j + k),
      ),
    );
  const elapsed = performance.now() - start;
  times.sort((a, b) => a - b);
  const successes = attempts - failures;
  assert.equal(correct, scenario === "outage" ? 0 : 12);
  assert.equal(attempts, scenario === "healthy" ? 12 : 24);
  assert.equal(peak, width);
  const stats = budget.snapshot;
  const row = {
    mode,
    scenario,
    width,
    peak,
    logical: times.length,
    attempts,
    failures,
    correct,
    input: successes * usage.input,
    output: successes * usage.output,
    observed: stats.observedUsd,
    quotedExposure: stats.exposureUsd,
    ms: round(elapsed),
    perSecond: round(12000 / elapsed),
    p50: round(times[5]),
    p95: round(times[11]),
  };
  if (policy) {
    assert.equal(db.prepare("SELECT count(*) n FROM daily_requests").get().n, 12);
    const ledger = db
      .prepare(
        "SELECT count(*) n,sum(charged) paid,sum(iif(charged IS NULL,reserved,0)) held FROM daily_attempts",
      )
      .get();
    assert.equal(ledger.n, attempts);
    assert.equal(ledger.paid / 1e9, stats.observedUsd);
    row.serviceHeld = ledger.held / 1e9;
  }
  db.close();
  console.log(JSON.stringify(row));
}
for (const scenario of ["healthy", "transient", "outage"])
  for (const width of [1, 2, 4])
    for (const mode of ["hybrid", "budget"]) await batch(mode, scenario, width);

// Identical required fact and current question, with a scripted summary. Count follow-up input only.
const fact = "Seven machines are available.";
const state = {
  messages: [{ role: "user", runId: "past", text: (fact + " ").repeat(64) }],
  toolExecutions: [],
};
const estimate = async (messages) =>
  (await estimateContextInput("gpt-4o-mini", messages)).estimatedInputTokens;
const history = () => [
  ...historicalContext(state, "now"),
  { role: "user", content: "How many machines are available?" },
];
const before = await estimate(history());
let summaryInput = 0;
const summary = await summarizeBounded(
  {
    assess: async (messages) => ({ tokens: await estimate(messages), limit: 8192 }),
    summarize: async (text) => {
      assert.ok(text.includes(fact));
      summaryInput += await estimate([{ role: "user", content: text }]);
      return fact;
    },
  },
  state.messages[0].text,
  async () => {},
);
state.contextEvents = [{ phase: "completed", coveredRunIds: ["past"], summary }];
const after = await estimate(history());
assert.ok(after < before && history()[0].content.includes(fact));
const answer = await estimate("7");
console.log(
  JSON.stringify({
    followUpInput: { before, after },
    summaryInput,
    summaryOutput: await estimate(summary),
    answer,
  }),
);
