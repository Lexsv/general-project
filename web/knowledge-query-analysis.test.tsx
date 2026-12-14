import { retrievalStore } from "./knowledge-retrieval-state";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import type { ReactNode, ReactElement } from "react";
const hooks = vi.hoisted(() => ({ cells: [] as any[], cursor: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  useState: (initial: any) => {
    const i = hooks.cursor++;
    if (!(i in hooks.cells))
      hooks.cells[i] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.cells[i],
      (value: any) =>
        (hooks.cells[i] =
          typeof value === "function" ? value(hooks.cells[i]) : value),
    ];
  },
  useRef: (initial: any) => {
    const i = hooks.cursor++;
    return hooks.cells[i] ?? (hooks.cells[i] = { current: initial });
  },
}));
vi.mock("./knowledge-api", () => ({
  answerRequest: vi.fn(),
  watchExecution: vi.fn(),
}));
import { isValidElement, cloneElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Tabs, Tab, Dialog, Button, Chip, Card } from "@mui/material";
import { KnowledgeAnswer, AnswerContent } from "./knowledge-base-answer";
import { QueryAnalysisDetails } from "./knowledge-query-analysis-details";
import {
  HistoryExecutionDetails,
  SnapshotJson,
  type HistoryRecord,
} from "./knowledge-history-details";
import { answerRequest, watchExecution } from "./knowledge-api";
import { createProviderRegistry } from "../shared/provider-registry";
import type { QueryAnalysisSnapshot } from "../shared/knowledge-rag-config";
const registry = createProviderRegistry(),
  props = {
    registry,
    defaultModel: "gpt-5.6-luna",
    docs: [
      {
        document_id: "doc",
        file_name: "synthetic.txt",
        processing_status: "Ready",
      },
    ] as any,
    batches: [
      {
        document_id: "doc",
        batch_id: "batch",
        strategy: "Structure-based",
        status: "Approved",
        integrity: "Passed",
        active: 1,
      },
    ] as any,
  };
function nodes(n: ReactNode): ReactElement<any>[] {
  return Array.isArray(n)
    ? n.flatMap(nodes)
    : isValidElement(n)
      ? [n as ReactElement<any>, ...nodes((n.props as any).children)]
      : [];
}
const render = () => {
  hooks.cursor = 0;
  return nodes(KnowledgeAnswer(props));
};
const field = (label: string) => render().find((n) => n.props.label === label)!;
const ask = () => render().find((n) => n.props.children === "Ask")!;
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const analysis: QueryAnalysisSnapshot = {
  enabled: true,
  status: "succeeded",
  originalQuestion: "Не удалять ERR-42 в течение 30 дней?",
  provider: "openai",
  model: "gpt-5.6-luna",
  analysis: {
    topic: "Хранение",
    keywords: ["ERR-42", "30 дней", "не удалять"],
    semantic_query: "Хранение ERR-42 не менее 30 дней.",
  },
  retrievalInputs: {
    vector: "Хранение\nХранение ERR-42 не менее 30 дней.",
    lexical: '"ERR-42" "30 дней" "не удалять"',
  },
  request: {
    provider: "openai",
    model: "gpt-5.6-luna",
    body: { input: "captured question" },
  },
  response: {
    provider: "openai",
    model: "gpt-5.6-luna",
    body: { id: "analysis-response", output: "captured response" },
  },
  usage: {
    inputTokens: 100,
    outputTokens: 30,
    totalTokens: 130,
    cost: 0.000056,
    currency: "USD",
    costSource: "estimated",
    reportingSource: "provider-reported",
  },
  durationMs: 25,
  error: null,
};
beforeEach(() => {
  retrievalStore.refresh();
  hooks.cells = [];
  hooks.cursor = 0;
  vi.mocked(answerRequest)
    .mockReset()
    .mockResolvedValue({ answer: "mock", sources: [] });
  vi.mocked(watchExecution).mockReset().mockReturnValue(vi.fn());
});
afterEach(() => vi.restoreAllMocks());
it("switch is OFF, immediately above RAG, and disabled when RAG is off", () => {
  expect(field("Query Analysis").props.control.props.checked).toBe(false);
  const all = render();
  expect(all.findIndex((n) => n.props.label === "Query Analysis")).toBeLessThan(
    all.findIndex((n) => n.props.label === "Enable RAG"),
  );
  field("Enable RAG").props.control.props.onChange(null, false);
  expect(field("Query Analysis").props.control.props.disabled).toBe(true);
});
it("analysis ON snapshots settings and displays real execution progress, then stops history polling", async () => {
  field("Retrieval mode").props.onChange({ target: { value: "hybrid" } });
  field("Your question").props.onChange({
    target: { value: analysis.originalQuestion },
  });
  field("Query Analysis").props.control.props.onChange(null, true);
  let release: (r: any) => void = () => {};
  vi.mocked(answerRequest).mockImplementation(
    () => new Promise((resolve) => (release = resolve)),
  );
  ask().props.onClick();
  const submitted = vi.mocked(answerRequest).mock.calls[0][0];
  expect(submitted.queryAnalysis).toBe(true);
  expect(submitted.question).toBe(analysis.originalQuestion);
  expect(submitted.executionId).toMatch(/^[a-f0-9-]{36}$/);
  expect(field("Query Analysis").props.control.props.disabled).toBe(true);
  expect(render().some(n=>n.props.children==="Stop")).toBe(true);
  const stop = vi.mocked(watchExecution).mock.results[0].value;
  vi.mocked(watchExecution).mock.calls[0][1]("analysis");
  expect(render().find((n) => n.type === AnswerContent)!.props.stage).toBe(
    "analysis",
  );
  release({ answer: "mock", sources: [], queryAnalysis: analysis });
  await flush();
  expect(stop).toHaveBeenCalledOnce();
  expect(ask().props.disabled).toBe(false);
});
it("RAG OFF sends effective analysis false and performs no progress polling", async () => {
  field("Query Analysis").props.control.props.onChange(null, true);
  field("Enable RAG").props.control.props.onChange(null, false);
  field("Your question").props.onChange({
    target: { value: "Direct question" },
  });
  ask().props.onClick();
  await flush();
  expect(vi.mocked(answerRequest).mock.calls[0][0].queryAnalysis).toBe(false);
  expect(watchExecution).not.toHaveBeenCalled();
});
it("analysis failure is visible without a degraded answer and the switch remains selected", async () => {
  field("Retrieval mode").props.onChange({ target: { value: "lexical" } });
  field("Your question").props.onChange({ target: { value: "logs" } });
  field("Query Analysis").props.control.props.onChange(null, true);
  vi.mocked(answerRequest).mockResolvedValue({
    sources: [],
    error: "Query Analysis returned invalid JSON.",
    queryAnalysis: {
      ...analysis,
      status: "failed",
      error: "Query Analysis returned invalid JSON.",
    },
  });
  ask().props.onClick();
  await flush();
  const answer = render().find((n) => n.type === AnswerContent)!;
  expect(answer.props.result.error).toContain("Query Analysis");
  expect(field("Query Analysis").props.control.props.checked).toBe(true);
});
it("analysis details show generated fields separately from actual inputs, Chips, captured JSON and unavailable states", () => {
  const html = renderToStaticMarkup(
    <QueryAnalysisDetails snapshot={analysis} />,
  );
  for (const label of [
    "Original Question",
    "Topic",
    "Keywords",
    "Semantic Query",
    "Vector Search input",
    "BM25 input",
    "Analysis Request JSON",
    "Analysis Response JSON",
    "ERR-42",
    "30 дней",
  ])
    expect(html).toContain(label);
  const tree = QueryAnalysisDetails({ snapshot: analysis });
  expect(nodes(tree).filter((n) => n.type === Chip)).toHaveLength(3);
  expect(
    nodes(tree)
      .filter((n) => n.type === SnapshotJson)
      .map((n) => n.props.snapshot),
  ).toEqual([analysis.request, analysis.response]);
  expect(
    renderToStaticMarkup(
      <QueryAnalysisDetails
        snapshot={{
          ...analysis,
          retrievalInputs: { vector: null, lexical: "logs" },
        }}
      />,
    ),
  ).toContain("Not applicable");
  expect(renderToStaticMarkup(<QueryAnalysisDetails />)).toContain(
    "Query Analysis unavailable.",
  );
  expect(renderToStaticMarkup(<QueryAnalysisDetails disabled />)).toContain(
    "Query Analysis disabled.",
  );
});
it("history has five tabs, defaults to Details, opens analysis and preserves captured request/response and chunks tabs", () => {
  const record: HistoryRecord = {
    id: "snapshot",
    status: "completed",
    started_at: 1,
    request: {
      question: analysis.originalQuestion,
      enabled: true,
      queryAnalysis: true,
    },
    result: {
      queryAnalysis: analysis,
      providerRequest: analysis.request,
      providerResponse: analysis.response,
    },
  };
  let tab = 0;
  const draw = () =>
    HistoryExecutionDetails({
      record,
      navigation: { tab, focus: null },
      onNavigate: (value) => (tab = value),
    });
  let tree = draw();
  expect(
    nodes(tree)
      .filter((n) => n.type === Tab)
      .map((n) => n.props.label),
  ).toEqual(["Details", "Query Analysis", "Request", "Response", "Chunks"]);
  nodes(tree)
    .find((n) => n.type === Tabs)!
    .props.onChange(null, 1);
  tree = draw();
  expect(
    nodes(tree).find((n) => n.type === QueryAnalysisDetails)!.props.snapshot,
  ).toBe(analysis);
  tab = 2;
  expect(
    nodes(draw()).find((n) => n.type === SnapshotJson)!.props.snapshot,
  ).toBe(analysis.request);
  tab = 3;
  expect(
    nodes(draw()).find((n) => n.type === SnapshotJson)!.props.snapshot,
  ).toBe(analysis.response);
  tab = 0;
  const html = renderToStaticMarkup(
    cloneElement(draw(), { disablePortal: true, transitionDuration: 0 }),
  );
  for (const metric of [
    "Analysis input tokens",
    "Analysis output tokens",
    "Analysis total tokens",
    "Analysis duration",
    "Analysis cost",
    "130",
    "25 ms",
  ])
    expect(html).toContain(metric);
});
it("current execution exposes diagnostics and analysis stage without changing original answer rendering", () => {
  expect(
    renderToStaticMarkup(<AnswerContent busy stage="analysis" result={null} />),
  ).toContain("Analyzing query");
  const html = renderToStaticMarkup(
    <AnswerContent
      busy={false}
      result={{
        answer: "Original answer",
        sources: [],
        queryAnalysis: analysis,
      }}
    />,
  );
  expect(html).toContain("Original answer");
  expect(html).toContain("Query Analysis");
});
it("read-only execution progress is bounded, cancelable and ignores stale responses", async () => {
  vi.useFakeTimers();
  const real =
    await vi.importActual<typeof import("./knowledge-api")>("./knowledge-api");
  let release: (r: any) => void = () => {};
  const fetcher = vi
    .fn()
    .mockImplementation(() => new Promise((resolve) => (release = resolve)));
  vi.stubGlobal("fetch", fetcher);
  try {
    const update = vi.fn(),
      stop = real.watchExecution("synthetic-id", update);
    await vi.advanceTimersByTimeAsync(350);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toBe(
      "/api/knowledge/query-history/synthetic-id",
    );
    expect(fetcher.mock.calls[0][1].headers["X-Day18-UI"]).toBe("knowledge");
    stop();
    release(
      new Response(
        JSON.stringify({ status: "running", result: { stage: "analysis" } }),
      ),
    );
    await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(update).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockResolvedValue(
      new Response(
        JSON.stringify({ status: "running", result: { stage: "analysis" } }),
      ),
    );
    const active = real.watchExecution("second-id", update);
    await vi.advanceTimersByTimeAsync(350);
    expect(update).toHaveBeenCalledWith("analysis");
    fetcher.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            status: "completed",
            result: { stage: "finished" },
          }),
        ),
      ),
    );
    await vi.advanceTimersByTimeAsync(750);
    expect(update).toHaveBeenCalledWith("finished");
    const count = fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetcher).toHaveBeenCalledTimes(count);
    active();
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
it("History distinguishes requested and returned analysis models and shows total-only usage without fabricated splits", () => {
  const snapshot = {
    ...analysis,
    returnedModel: "gpt-5.6-luna-snapshot",
    usage: {
      ...analysis.usage!,
      inputTokens: null,
      outputTokens: null,
      totalTokens: 130,
    },
  };
  const html = renderToStaticMarkup(
    <QueryAnalysisDetails snapshot={snapshot} />,
  );
  expect(html).toContain("Requested model:");
  expect(html).toContain("Returned model:");
  expect(html).toContain("gpt-5.6-luna-snapshot");
  expect(html).toContain("Unavailable");
  expect(html).toContain("130");
  const record: HistoryRecord = {
    id: "usage",
    started_at: 1,
    status: "completed",
    request: {
      question: analysis.originalQuestion,
      enabled: true,
      queryAnalysis: true,
    },
    result: {
      queryAnalysis: snapshot,
      stats: {
        llmMs: 1,
        inputTokens: 40,
        outputTokens: 10,
        answerTotalTokens: 50,
        totalLlmTokens: 180,
      },
    },
  };
  const dialog = HistoryExecutionDetails({
    record,
    navigation: { tab: 0, focus: null },
  });
  const markup = renderToStaticMarkup(
    cloneElement(dialog, { disablePortal: true, transitionDuration: 0 }),
  );
  expect(markup).toContain("Total conversational tokens");
  expect(markup).toContain("Overall LLM tokens");
  expect(markup).toContain("180");
  expect(markup).toContain("Returned model: gpt-5.6-luna-snapshot");
  const tables = nodes(dialog).filter((n) => n.type === Card);
  expect(tables).toHaveLength(3);
});
