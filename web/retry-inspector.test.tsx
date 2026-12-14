import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
  capturedEvidence,
  executionCapture,
  missingExecutionEvidence,
} from "../shared/execution-evidence";
import { ParticipantDetails } from "./results";
import { ExperimentResults } from "./experiment-results";
import { tableFixtureRuns } from "./result-table-fixture";
import { activeAttempt, ResultProgress } from "./result-progress";
import { createProviderRegistry } from "../shared/provider-registry";
import { ollamaModel } from "../shared/ollama-protocol";
import { Engine, createRun } from "./engine";

it("bounds and redacts captured JSON, including nested credentials, URLs and echoed known secrets", () => {
  const data = {
    endpoint: "https://user:pass@example.test/chat?key=private#secret",
    headers: { Authorization: "secret" },
    body: {
      messages: [{ content: "original\nquestion" }],
      password: "private",
      nested: { cookie: "session=private" },
      reply: "opaque-key-value",
      note: "api_key=private",
    },
  };
  const safe = JSON.stringify(capturedEvidence(data, "opaque-key-value"));
  for (const secret of ["opaque-key-value", "user:pass", "private", "session="])
    expect(safe).not.toContain(secret);
  expect(safe).toContain("original\\nquestion");
  expect(safe).toContain("https://example.test/chat");
  const cycle: any = {};
  cycle.self = cycle;
  expect(JSON.stringify(capturedEvidence(cycle))).toContain("capture limit");
  expect(
    new TextEncoder().encode(
      JSON.stringify(capturedEvidence({ huge: "x".repeat(200000) })),
    ).length,
  ).toBeLessThanOrEqual(65536);
  expect(data.body.password).toBe("private");
});
it("keeps capture immutable and does not invent a missing response", () => {
  const c = executionCapture();
  const raw = { body: { messages: [{ content: "first" }] } };
  c.request(raw);
  raw.body.messages[0].content = "changed";
  expect(JSON.stringify(c.evidence.request)).toContain("first");
  expect(c.evidence.response).toBeUndefined();
});
it("uses the Chunks inspectors, collapsed, with distinct historical attempt evidence", () => {
  const run = structuredClone(tableFixtureRuns()[0]),
    r = run.results[0];
  r.attempts[0].evidence = {
    request: { body: { input: "old request" } },
    response: { body: { text: "old response" } },
  };
  r.attempts.push({
    ...structuredClone(r.attempts[0]),
    id: "new",
    evidence: {
      request: { body: { input: "new request" } },
      response: { body: { text: "new response" } },
    },
  });
  const before = JSON.stringify(run);
  const html = renderToStaticMarkup(
    <ParticipantDetails
      run={run}
      result={r}
      disabled
      refresh={() => {}}
      retry={() => {}}
    />,
  );
  expect(html).toContain("old request");
  expect(html).toContain("new request");
  expect(html).toContain("old response");
  expect(html).toContain("new response");
  expect(
    html.match(/<details[^>]*>/g)?.every((tag) => !tag.includes(" open")),
  ).toBe(true);
  expect(html).toContain("Copy JSON");
  expect(html).toContain("json");
  expect(JSON.stringify(run)).toBe(before);
  delete r.attempts[1].evidence;
  expect(
    renderToStaticMarkup(
      <ParticipantDetails
        run={run}
        result={r}
        disabled
        refresh={() => {}}
        retry={() => {}}
      />,
    ),
  ).toContain(missingExecutionEvidence);
});
it("shows immediate retry progress and pins the active result beyond the first page", () => {
  const run = structuredClone(tableFixtureRuns()[0]),
    result = run.results[0];
  run.results = [result];
  const pending = {
    runId: run.id,
    resultId: result.id,
    attempt: result.attempts.length + 1,
    startedAt: Date.now() - 3000,
  };
  expect(activeAttempt(result, pending)?.number).toBe(2);
  const progress = renderToStaticMarkup(
    <ResultProgress result={result} pending={pending} />,
  );
  expect(progress).toContain("Retrying");
  expect(progress).toContain("Attempt ");
  expect(progress).toContain("3 s");
  expect(progress).toContain("MuiCircularProgress");
  const newer = Array.from({ length: 11 }, (_, i) => ({
    ...structuredClone(run),
    id: "newer-" + i,
    started: run.started + 1 + i,
    results: [{...structuredClone(result), id: "newer-result-" + i}],
  }));
  const html = renderToStaticMarkup(
    <ExperimentResults
      runs={[...newer, run]}
      pendingRetry={pending}
      onDelete={async () => {}}
      renderRun={(r) => <div>{r.id}</div>}
    />,
  );
  expect(html).toContain("1 active request");
  expect(html).toContain(result.expert.name);
  expect(html).toContain(run.id);
});
it.each(["succeeded", "failed", "timed-out"] as const)(
  "persists a %s retry exactly once and leaves the previous receipt intact",
  async (status) => {
    const model = ollamaModel("fixture:chat", {
      capabilities: ["completion"],
      model_info: {
        "general.architecture": "fixture",
        "fixture.context_length": 8192,
      },
    });
    const registry = createProviderRegistry(
      undefined,
      {},
      { catalogStorage: () => undefined, ollamaDiscover: async () => [model] },
    );
    await registry.startDiscovery(["ollama"]);
    const expert = {
      id: "expert",
      name: "Expert",
      description: "",
      rolePrompt: "Synthetic",
      provider: "ollama",
      model: model.id,
      maxTokens: 128,
    };
    const run = createRun(
      "question",
      "",
      [expert],
      "",
      "ollama",
      registry,
      { provider: "ollama", model: model.id, maxTokens: 128 },
      "current-v1",
    );
    run.results[0].attempts.push({
      id: "old",
      status: "failed",
      text: "old partial",
      usage: { input: 4, output: 2 },
      ms: 7,
      evidence: { request: { body: { old: true } } },
    });
    const previous = JSON.stringify(run.results[0].attempts[0]);
    let finish!: (value: any) => void;
    const provider = vi.fn(
      () =>
        new Promise<any>((resolve) => {
          finish = resolve;
        }),
    );
    registry.get("ollama")!.execute = provider;
    const saved: any[] = [];
    const notify = vi.fn();
    const engine = new Engine(notify, registry, async (r) => {
      saved.push(r);
    });
    const execution = engine.execute(run, () => "", 0);
    await vi.waitFor(() => expect(provider).toHaveBeenCalledTimes(1));
    expect(run.results[0].attempts.at(-1)?.startedAt).toBeTypeOf("number");
    expect(
      saved.some((r) => r.results[0].attempts.at(-1).status === "running"),
    ).toBe(true);
    await engine.execute(run, () => "", 0);
    expect(provider).toHaveBeenCalledTimes(1);
    finish({
      status,
      text: status === "succeeded" ? "answer" : "partial",
      ms: 123,
      usage: { input: 40, output: 10 },
      evidence: {
        request: { body: { input: "question" } },
        response: {
          status: status === "succeeded" ? 200 : 503,
          body: { model: model.id },
        },
      },
    });
    await execution;
    expect(run.results[0].attempts).toHaveLength(2);
    expect(JSON.stringify(run.results[0].attempts[0])).toBe(previous);
    expect(saved.at(-1)).toEqual(run);
    expect(run.results[0].attempts[1].status).toBe(status);
    expect(run.busy).toBe(false);
    expect(notify).toHaveBeenCalled();
  },
);

it("labels assembled streaming evidence separately from raw captured chunks", async()=>{
 const {SnapshotJson}=await import('./knowledge-snapshot-json');
 expect(renderToStaticMarkup(<SnapshotJson title="Response" snapshot={{representation:'stream-collected',body:{text:'assembled'}}}/>)).toContain('Assembled streaming response (not raw chunks)');
 expect(renderToStaticMarkup(<SnapshotJson title="Response" snapshot={{representation:'stream-chunks',chunks:[{delta:'part'}]}}/>)).toContain('Captured streaming chunks (not assembled)');
});
