import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ollamaTiming } from "../shared/ollama-protocol";
import { performanceValue, formatPerformance } from "./performance-metrics";
import { resultMetadataRows, ResultMetadata } from "./result-metadata";
import { compareRuns } from "./comparison-report";
import {
  comparisonCells,
  comparisonDetails,
  comparisonDocument,
  comparisonPerformance,
} from "./comparison-report-pdf";
import { tableFixtureRuns } from "./result-table-fixture";
import { ParticipantDetails, RunView } from "./results";
import type { Attempt } from "../shared/models";

const timing = ollamaTiming({
  eval_count: 20,
  eval_duration: 2e9,
  prompt_eval_count: 80,
  prompt_eval_duration: 0.5e9,
  load_duration: 0.25e9,
  total_duration: 3e9,
});
const attempt: Attempt = {
  id: "synthetic",
  status: "succeeded",
  text: "Full synthetic answer",
  ms: 9000,
  usage: { input: 80, output: 20 },
  timing,
  executionParameters: {
    think: false,
    options: {
      temperature: 0.4,
      top_p: 0.8,
      top_k: 20,
      num_ctx: 8192,
      num_predict: 256,
      seed: 12,
    },
  },
};
it("calculates generation and prompt speeds from their respective native nanosecond durations", () => {
  expect(timing).toMatchObject({
    tokensPerSecond: 10,
    promptTokensPerSecond: 160,
    generationMs: 2000,
    promptMs: 500,
    totalMs: 3000,
    loadMs: 250,
  });
  expect(performanceValue(attempt, "tokensPerSecond")).toBe(10);
  expect(performanceValue(attempt, "promptTokensPerSecond")).toBe(160);
});
it.each([undefined, null, 0, -1, NaN, Infinity, "2000000000"])(
  "does not calculate speed from invalid duration %s or wall-clock total time",
  (duration) => {
    const invalid = ollamaTiming({
      eval_count: 20,
      eval_duration: duration,
      prompt_eval_count: 80,
      prompt_eval_duration: duration,
      total_duration: 1e9,
    });
    expect(invalid.tokensPerSecond).toBeUndefined();
    expect(invalid.promptTokensPerSecond).toBeUndefined();
    expect(
      formatPerformance(
        "tokensPerSecond",
        performanceValue({ ...attempt, timing: invalid }, "tokensPerSecond"),
      ),
    ).toBe("N/A");
  },
);
it.each([undefined, null, -1, NaN, Infinity, "20"])(
  "does not calculate speed from invalid token count %s",
  (count) => {
    const t = ollamaTiming({
      eval_count: count,
      eval_duration: 2e9,
      prompt_eval_count: count,
      prompt_eval_duration: 2e9,
    });
    expect(t.tokensPerSecond).toBeUndefined();
    expect(t.promptTokensPerSecond).toBeUndefined();
  },
);
it("keeps real zero throughput and rejects invalid historical rate/duration combinations", () => {
  expect(
    ollamaTiming({ eval_count: 0, eval_duration: 2e9 }).tokensPerSecond,
  ).toBe(0);
  for (const t of [
    { tokensPerSecond: Infinity, generationMs: 2 },
    { tokensPerSecond: 4 },
    { tokensPerSecond: 4, generationMs: 0 },
  ])
    expect(
      performanceValue({ ...attempt, timing: t }, "tokensPerSecond"),
    ).toBeUndefined();
});
it("groups compact metrics with captured Thinking and options while retaining the complete answer and prompt disclosure", () => {
  const run = structuredClone(tableFixtureRuns()[0]),
    result = run.results[0];
  result.expert = {
    ...result.expert,
    provider: "ollama",
    model: "fixture",
    rolePrompt: "Captured role",
    parameters: [{ id: "x", key: "think", value: "true", enabled: true }],
  };
  result.attempts = [attempt];
  const before = JSON.stringify(result),
    rows = resultMetadataRows(result, attempt);
  expect(rows.settings).toContainEqual(["Thinking mode", "Disabled"]); // actual capture, not current config
  expect(rows.settings).toContainEqual(["Output token limit", "256"]);
  expect(rows.settings).toContainEqual(["Temperature", "0.4"]);
  expect(rows.metrics).toContainEqual([
    "Generation Speed (tokens/sec)",
    "10.00",
  ]);
  expect(rows.metrics).toContainEqual(["Request cost (USD)", "N/A"]);
  const html = renderToStaticMarkup(
    <ResultMetadata result={result} attempt={attempt} />,
  );
  for (const group of ["Configuration", "Token Usage", "Performance"])
    expect(html).toContain(`aria-label="${group} execution metrics"`);
  expect(html).toContain("flex-wrap:wrap");
  expect(html).not.toContain("Participant captured settings");
  const detail = renderToStaticMarkup(
    <ParticipantDetails
      run={run}
      result={result}
      disabled
      refresh={() => {}}
      retry={() => {}}
    />,
  );
  expect(detail).toContain("Full synthetic answer");
  expect(detail).toContain("Captured role prompt");
  expect(detail).toContain('aria-expanded="false"');
  expect(JSON.stringify(result)).toBe(before);
});
it("shares generation speed across Week 1, comparison and PDF, with partial means rather than fabricated zeros", () => {
  const run = structuredClone(tableFixtureRuns()[0]);
  run.results = [run.results[0]];
  run.results[0].attempts = [attempt];
  const second = structuredClone(run);
  second.results[0].attempts = [
    { ...attempt, timing: { ...timing, tokensPerSecond: 30 } },
  ];
  const historical = structuredClone(run);
  delete historical.results[0].attempts[0].timing;
  const runs = [run, second, historical],
    rows = compareRuns(runs),
    details = comparisonDetails(runs);
  expect(comparisonPerformance(rows[0], "tokensPerSecond")).toBe(
    "20.00 (partial; 1 missing)",
  );
  expect(comparisonCells(rows[0], details).at(-1)).toBe(
    "20.00 (partial; 1 missing)",
  );
  const doc = JSON.stringify(comparisonDocument(rows, details, 3));
  for (const label of [
    "Generation Speed",
    "Prompt Processing Speed",
    "Model loading duration",
    "Generation duration",
    "Provider total duration",
  ])
    expect(doc).toContain(label);
  const html = renderToStaticMarkup(
    <RunView
      run={run}
      disabled
      refresh={() => {}}
      retry={() => {}}
      retryEvaluation={() => {}}
    />,
  );
  expect(html).not.toContain("Generation Speed");
  const detail = renderToStaticMarkup(
    <ParticipantDetails
      run={run}
      result={run.results[0]}
      disabled
      refresh={() => {}}
      retry={() => {}}
    />,
  );
  expect(detail).toContain("Generation Speed");
  expect(detail).toContain("10.00");
  const old = compareRuns([historical]);
  expect(comparisonCells(old[0], comparisonDetails([historical])).at(-1)).toBe(
    "N/A",
  );
});

it("derives historical speeds only when matching reported tokens and stage durations exist", () => {
  const historic = {
    ...attempt,
    timing: { generationMs: 2000, promptMs: 500, totalMs: 9000 },
  };
  expect(performanceValue(historic, "tokensPerSecond")).toBe(10);
  expect(performanceValue(historic, "promptTokensPerSecond")).toBe(160);
  expect(
    performanceValue(
      { ...historic, usage: undefined },
      "promptTokensPerSecond",
    ),
  ).toBeUndefined();
  expect(
    performanceValue(
      { ...historic, timing: { totalMs: 9000 } },
      "tokensPerSecond",
    ),
  ).toBeUndefined();
});
