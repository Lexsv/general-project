import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThemeProvider } from "@mui/material";
import { theme } from "../shared/theme";
import { RunView, ParticipantDetails } from "./results";
import { tableFixtureRuns } from "./result-table-fixture";
import { ResultBadge } from "./result-badge";

const render = (child: React.ReactNode) =>
  renderToStaticMarkup(<ThemeProvider theme={theme}>{child}</ThemeProvider>);
describe("compact results table", () => {
  it("labels correctness and technical status separately with accessible automated attribution", () => {
    for (const [value, label] of Object.entries({
      correct: "Correct",
      incorrect: "Incorrect",
      unable_to_assess: "Unable to assess",
      stale: "Stale",
      pending: "Pending",
      "Not available": "Not available",
    })) {
      const html = render(<ResultBadge value={value} automated />);
      expect(html).toContain(`AI evaluation: ${label}`);
      expect(html).not.toContain("AI:");
    }
    for (const value of [
      "succeeded",
      "failed",
      "incomplete",
      "timed-out",
      "pending",
      "running",
    ]) {
      const html = render(<ResultBadge value={value} />);
      expect(html).toContain("Technical status:");
      if (value === "running") expect(html).toContain("MuiCircularProgress");
    }
  });
  it("preserves full answers, meaningful token values, manual distinction, and shared table sizing", () => {
    const run = tableFixtureRuns()[0];
    const before = JSON.stringify(run);
    const html = render(
      <RunView
        run={run}
        disabled={false}
        refresh={() => {}}
        retry={() => {}}
        retryEvaluation={() => {}}
      />,
    );
    const headers = [...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(
      (m) => m[1],
    );
    expect(headers).toEqual(["Expert", "Actual model", "Status"]);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('tabindex="0"');
    expect(html).not.toContain("ChevronRightIcon");
    expect(html).toContain("Total experiment cost:");
    expect(html).not.toContain("UnbrokenAnswer");
    expect(html).not.toContain("min-width:70rem");
    const detail = render(
      <ParticipantDetails
        run={run}
        result={run.results[0]}
        judgment={run.evaluations.at(-1)?.judgments?.[0]}
        disabled
        refresh={() => {}}
        retry={() => {}}
      />,
    );
    expect(detail).toContain("123,456,789");
    expect(detail).toContain("987,654,321");
    expect(detail).toContain("UnbrokenAnswer".repeat(60));
    expect(detail).toContain("Manual verdict override");
    expect(detail).toContain("table-layout:fixed");
    expect(JSON.stringify(run)).toBe(before);
  });
  it("hides outdated judgments and preserves missing and pending verdict states", () => {
    const runs = tableFixtureRuns();
    for (const [run, expected] of [
      [runs[1], "Stale"],
      [runs[2], "Pending"],
    ] as const) {
      const html = render(
        <RunView
          run={run}
          disabled
          refresh={() => {}}
          retry={() => {}}
          retryEvaluation={() => {}}
        />,
      );
      expect(html).toContain(`Evaluation: ${expected}`);
      expect(html).not.toContain("AI evaluation: Incorrect");
    }
  });
  it("shows each run's captured question once, immediately under its header", () => {
    const run = structuredClone(tableFixtureRuns()[0]);
    (run.snapshot as { question: string }).question =
      "Первый вопрос\nSecond line";
    const html = render(
      <RunView
        run={run}
        disabled
        refresh={() => {}}
        retry={() => {}}
        retryEvaluation={() => {}}
      />,
    );
    expect(html.match(/Первый вопрос/g)).toHaveLength(1);
    expect(html.indexOf("Первый вопрос")).toBeGreaterThan(
      html.indexOf(`Run ${run.id.slice(0, 8)}`),
    );
    expect(html).toContain("Первый вопрос\nSecond line");
    expect(html).toContain("white-space:pre-wrap");
  });
});

it.each(["succeeded", "failed", "timed-out"] as const)(
  "shows one summary without redundant history or totals for a single %s attempt",
  (status) => {
    const run = tableFixtureRuns()[0],
      result = run.results[0];
    result.attempts[0].status = status;
    const before = JSON.stringify(run),
      html = render(
        <ParticipantDetails
          run={run}
          result={result}
          disabled
          refresh={() => {}}
          retry={() => {}}
        />,
      );
    for (const label of [
      "Configuration execution metrics",
      "Token Usage execution metrics",
      "Performance execution metrics",
    ])
      expect(html.split(`aria-label="${label}"`).length - 1).toBe(1);
    expect(html).not.toContain("Attempt history");
    expect(html).not.toContain("Total input tokens across");
    expect(html).not.toContain("Total output tokens across");
    expect(html).not.toContain("Total participant request time");
    expect(html.split(">API Parameters<").length - 1).toBe(1);
    expect(JSON.stringify(run)).toBe(before);
  },
);
it("keeps differing prior attempt diagnostics and parameters while referring to the current summary once", () => {
  const run = tableFixtureRuns()[0],
    result = run.results[0],
    current = result.attempts[0];
  current.executionParameters = { temperature: 0.7 };
  result.attempts.unshift({
    ...current,
    id: "prior",
    status: "failed",
    text: "Prior partial output",
    actualModel: "prior-model",
    usage: { input: 17, output: 3 },
    error: "Prior diagnostic",
    executionParameters: { temperature: 0.2 },
  });
  const before = JSON.stringify(run),
    html = render(
      <ParticipantDetails
        run={run}
        result={result}
        disabled
        refresh={() => {}}
        retry={() => {}}
      />,
    );
  expect(html).toContain("Attempt history · 2");
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("Attempt 2 is shown in the main summary above.");
  expect(html).toContain("Prior diagnostic");
  expect(html).toContain("Prior partial output");
  expect(html).toContain("prior-model");
  expect(html).toContain("0.2");
  expect(html).toContain("0.7");
  expect(html).toContain("Total input tokens across");
  expect(
    html.split('aria-label="Performance execution metrics"').length - 1,
  ).toBe(2);
  expect(JSON.stringify(run)).toBe(before);
});
it("does not repeat identical historical configuration and API parameters", () => {
  const run = tableFixtureRuns()[0],
    result = run.results[0],
    current = result.attempts[0];
  current.executionParameters = { temperature: 0.7 };
  result.attempts.unshift({
    ...current,
    id: "prior",
    usage: { input: 17, output: 3 },
  });
  const html = render(
    <ParticipantDetails
      run={run}
      result={result}
      disabled
      refresh={() => {}}
      retry={() => {}}
    />,
  );
  expect(
    html.split('aria-label="Configuration execution metrics"').length - 1,
  ).toBe(1);
  expect(html.split(">API Parameters<").length - 1).toBe(1);
  expect(html).toContain("API parameters match the current attempt.");
  expect(
    html.split('aria-label="Token Usage execution metrics"').length - 1,
  ).toBe(2);
});

it.each([
  ["succeeded", "correct", "Manual: Correct"],
  ["succeeded", "incorrect", "Manual: Incorrect"],
  ["failed", undefined, "Not evaluated"],
  ["timed-out", undefined, "Not evaluated"],
] as const)(
  "places independent compact status chips before the answer (%s / %s)",
  (status, manual, label) => {
    const run = tableFixtureRuns()[0],
      result = run.results[0];
    Object.assign(result.attempts[0], { status, manual });
    const before = JSON.stringify(run);
    const html = render(
      <ParticipantDetails
        run={run}
        result={result}
        disabled
        refresh={() => {}}
        retry={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Result status"');
    expect(html.indexOf(label)).toBeLessThan(html.indexOf("Full answer"));
    expect(html.split(">" + label + "<").length - 1).toBe(1);
    expect(html).toContain("align-self:flex-start");
    expect(html).toContain("flex-direction:row");
    expect(JSON.stringify(run)).toBe(before);
  },
);

it.each(["succeeded", "failed", "timed-out"] as const)(
  "shows the complete historical question before the answer for %s results without mutating the run",
  (status) => {
    const run = structuredClone(tableFixtureRuns()[0]);
    const question =
      "**Original task**\n\nFind x² + y² = 25.\n\n" +
      "Complete historical content ".repeat(60) +
      "END OF QUESTION";
    (run.snapshot as { question: string }).question = question;
    run.results[0].attempts[0].status = status;
    run.results[0].attempts[0].text = "**Saved answer**";
    // A later editable task is deliberately different; details receive only the run snapshot.
    const currentTask = { question: "Replacement editable question" };
    const before = JSON.stringify(run);
    const html = render(
      <ParticipantDetails
        run={run}
        result={run.results[0]}
        disabled
        refresh={() => {}}
        retry={() => {}}
      />,
    );
    expect(html).toContain("<strong>Original task</strong>");
    expect(html).toContain("<strong>Saved answer</strong>");
    expect(html).toContain("Find x² + y² = 25.");
    expect(html).toContain(
      "Complete historical content ".repeat(60) + "END OF QUESTION",
    );
    expect(html).not.toContain(currentTask.question);
    const statusIndex = html.indexOf('aria-label="Result status"');
    const questionIndex = html.indexOf('aria-label="Question"');
    const answerIndex = html.indexOf("Full answer");
    expect(questionIndex).toBeGreaterThan(statusIndex);
    expect(answerIndex).toBeGreaterThan(questionIndex);
    expect(html.indexOf("Captured role prompt")).toBeGreaterThan(answerIndex);
    expect(html.match(/>Question</g)).toHaveLength(1);
    expect(html).toContain("Copy question");
    expect(html).toContain("Copy answer");
    expect(JSON.stringify(run)).toBe(before);
  },
);
