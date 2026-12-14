import { it, expect } from "vitest";
import { llmUsage } from "../shared/knowledge-llm-usage";
it("combines reported stages once and keeps answer and embedding usage separate", () => {
  const stats = {
    llmMs: 1,
    inputTokens: 40,
    outputTokens: 10,
    answerTotalTokens: 50,
    totalLlmTokens: 180,
    queryAnalysisEnabled: true,
    analysis: {
      status: "succeeded",
      usage: { inputTokens: 100, outputTokens: 30, totalTokens: 130 },
    },
  };
  expect(llmUsage(stats)).toEqual({
    answerTotalTokens: 50,
    llmInputTokens: 140,
    llmOutputTokens: 40,
    totalLlmTokens: 180,
  });
  expect(llmUsage({ ...stats, queryAnalysisEnabled: false })).toEqual({
    answerTotalTokens: 50,
    llmInputTokens: 40,
    llmOutputTokens: 10,
    totalLlmTokens: 50,
  });
});
it("honors provider totals, zero usage, partially reported and failed stages", () => {
  expect(
    llmUsage({
      answerTotalTokens: 50,
      llmMs: 1,
      queryAnalysisEnabled: true,
      analysis: { status: "failed", usage: { totalTokens: 130 } },
    }),
  ).toEqual({
    answerTotalTokens: 50,
    llmInputTokens: null,
    llmOutputTokens: null,
    totalLlmTokens: 180,
  });
  expect(
    llmUsage({
      queryAnalysisEnabled: true,
      analysis: { status: "failed", usage: { inputTokens: 100 } },
    }).totalLlmTokens,
  ).toBeNull();
  expect(
    llmUsage({ inputTokens: 0, outputTokens: 0, answerTotalTokens: 0 })
      .totalLlmTokens,
  ).toBe(0);
  expect(
    llmUsage({ inputTokens: 40, outputTokens: 10, answerTotalTokens: 52 })
      .totalLlmTokens,
  ).toBe(52);
  expect(
    llmUsage({ inputTokens: 10, outputTokens: null }).llmOutputTokens,
  ).toBeNull();
});
it("supports legacy records and derives old analysis totals without rewriting snapshots", () => {
  expect(
    llmUsage({ inputTokens: 40, outputTokens: 10, totalLlmTokens: 50 })
      .totalLlmTokens,
  ).toBe(50);
  expect(
    llmUsage(
      { inputTokens: 40, outputTokens: 10, totalLlmTokens: 50 },
      { enabled: true, status: "succeeded", usage: { totalTokens: 130 } },
    ).totalLlmTokens,
  ).toBe(180);
  expect(llmUsage({ totalLlmTokens: 50 }).totalLlmTokens).toBe(50);
  expect(
    llmUsage({ queryAnalysisEnabled: true, inputTokens: 40, outputTokens: 10 })
      .totalLlmTokens,
  ).toBeNull();
  expect(
    llmUsage({
      queryAnalysisEnabled: true,
      analysis: { status: "not_started" },
    }).totalLlmTokens,
  ).toBeNull();
});
