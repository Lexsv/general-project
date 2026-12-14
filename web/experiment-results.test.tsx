import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { filterRunGroups, ExperimentResults } from "./experiment-results";
import { technicalStatus } from "../shared/result-status";
import { tableFixtureRuns } from "./result-table-fixture";
import { ParticipantDetails, RunView } from "./results";
import { resultMetadataRows } from "./result-metadata";

it("filters actual models and technical statuses before pagination, newest first, without mutating complete reports", () => {
  const runs = tableFixtureRuns(),
    before = JSON.stringify(runs);
  runs[0].started = 1;
  runs[1].started = 3;
  runs[2].started = 2;
  const groups = filterRunGroups(runs, "", "");
  expect(groups.map((g) => g.run.started)).toEqual([3, 2, 1]);
  const mixed = filterRunGroups(runs, "gpt-5.6-terra", "unsuccessful");
  expect(mixed.length).toBeGreaterThan(0);
  for (const group of mixed)
    for (const id of group.resultIds) {
      const a = group.run.results.find((r) => r.id === id)!.attempts.at(-1)!;
      expect(a.actualModel).toBe("gpt-5.6-terra");
      expect(["failed", "timed-out", "incomplete", "output-limit-reached"]).toContain(
        technicalStatus(a),
      );
    }
  expect(filterRunGroups(runs, "missing", "succeeded")).toEqual([]);
  expect(
    filterRunGroups(runs, "", "succeeded").flatMap((g) => g.resultIds).length,
  ).toBeGreaterThan(0);
  expect(groups[0].run).toBe(runs[1]);
  expect(runs[0].results.length).toBe(8);
  expect(JSON.parse(before)[0].results).toEqual(runs[0].results);
});
it("renders ten newest runs by default and retains complete data for filters", () => {
  const base = tableFixtureRuns()[0],
    runs = Array.from({ length: 26 }, (_, i) => ({
      ...base,
      id: String(i),
      started: i,
    }));
  const html = renderToStaticMarkup(
    <ExperimentResults
      runs={runs}
      onDelete={async () => {}}
      renderRun={(run) => <article>{run.id}</article>}
    />,
  );
  expect((html.match(/<article>/g) || []).length).toBe(10);
  expect(html).toContain("26 matching runs");
  expect(html).toContain("<article>25</article>");
  expect(html).not.toContain("<article>0</article>");
  expect(runs.length).toBe(26);
});
it("classifies only recorded timeouts, preserving generic failures and technical success", () => {
  const a = tableFixtureRuns()[0].results[0].attempts[0];
  expect(
    technicalStatus({ ...a, status: "failed", ms: 120001, error: "timeout" }),
  ).toBe("failed");
  expect(
    technicalStatus({
      ...a,
      status: "failed",
      failure: { category: "timeout", summary: "Timed out" },
    }),
  ).toBe("timed-out");
  expect(
    technicalStatus({
      ...a,
      status: "succeeded",
      failure: { category: "timeout", summary: "old" },
    }),
  ).toBe("succeeded");
});
it("timeout details preserve partial output, known metrics and actual limit; incomplete answers are not evaluated", () => {
  const run = tableFixtureRuns()[0],
    result = run.results[0],
    a = result.attempts[0];
  Object.assign(a, {
    status: "timed-out",
    ms: 120142,
    text: "Partial output",
    failure: { category: "timeout", summary: "Timed out", timeoutMs: 120000 },
  });
  const before = JSON.stringify(run),
    html = renderToStaticMarkup(
      <ParticipantDetails
        run={run}
        result={result}
        disabled
        refresh={() => {}}
        retry={() => {}}
        judgment={{
          resultId: result.id,
          verdict: "incorrect",
          explanation: "stale",
        }}
      />,
    );
  expect(html).toContain("Technical status: Timeout");
  expect(html).toContain("AccessTimeIcon");
  expect(html).toContain("Partial output");
  expect(html).toContain("Not evaluated");
  expect(html).not.toContain("AI evaluation: Incorrect");
  expect(html).toContain("Configured timeout limit");
  expect(html).toContain("120.0 s");
  expect(html).toContain("120.1 s");
  expect(html).toContain("123,456,789");
  expect(html).toContain("within the configured timeout limit");
  expect(JSON.stringify(run)).toBe(before);
  delete a.failure;
  expect(resultMetadataRows(result, a).settings).toContainEqual([
    "Configured timeout limit",
    "N/A",
  ]);
});
it("uses Partial failure only for mixed participant outcomes", () => {
  const run = tableFixtureRuns()[0];
  run.results = run.results.filter((r) =>
    ["failed", "incomplete", "timed-out"].includes(
      r.attempts.at(-1)?.status ?? "",
    ),
  );
  const render = () =>
    renderToStaticMarkup(
      <RunView
        run={run}
        disabled
        refresh={() => {}}
        retry={() => {}}
        retryEvaluation={() => {}}
      />,
    );
  expect(render()).not.toContain("Partial failure:");
  expect(render()).toContain("Unsuccessful results");
  run.results.push(tableFixtureRuns()[0].results[0]);
  expect(render()).toContain("Partial failure");
});
