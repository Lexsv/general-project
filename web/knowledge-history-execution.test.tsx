import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode, ReactElement } from "react";
const hooks = vi.hoisted(() => ({
  cells: [] as any[],
  cursor: 0,
  effects: [] as (() => void)[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: any) => {
    const i = hooks.cursor++;
    if (!(i in hooks.cells))
      hooks.cells[i] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.cells[i],
      (value: any) => {
        hooks.cells[i] =
          typeof value === "function" ? value(hooks.cells[i]) : value;
      },
    ];
  },
  useRef: (initial: any) => {
    const i = hooks.cursor++;
    return hooks.cells[i] ?? (hooks.cells[i] = { current: initial });
  },
  useCallback: (fn: any, deps: any[]) => {
    const i = hooks.cursor++,
      old = hooks.cells[i];
    if (!old || deps.some((v, j) => v !== old.deps[j]))
      hooks.cells[i] = { deps, fn };
    return hooks.cells[i].fn;
  },
  useEffect: (fn: () => void, deps: any[]) => {
    const i = hooks.cursor++,
      old = hooks.cells[i];
    if (!old || deps.some((v, j) => v !== old[j])) {
      hooks.cells[i] = deps;
      hooks.effects.push(fn);
    }
  },
}));
import { isValidElement, cloneElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, Dialog } from "@mui/material";
import { HistoryTable, QueryHistoryView } from "./knowledge-query-history-view";
import {
  HistoryExecutionDetails,
  SnapshotJson,
  historicalCandidates,
  type HistoryRecord,
} from "./knowledge-history-details";
function OpenExecutionDetails({ record }: { record: HistoryRecord }) {
  return cloneElement(
    HistoryExecutionDetails({ record, navigation: { tab: 0, focus: null } }),
    { disablePortal: true, transitionDuration: 0 },
  );
}
const source = {
  chunk_id: "both",
  file_name: "deleted.txt",
  text: "Complete old chunk after regeneration",
  chunking_strategy: "Fixed Size" as const,
  vector_rank: 2,
  cosine_similarity: 0.8,
  lexical_rank: 1,
  bm25_score: -2,
  rrf_score: 1 / 62 + 1 / 61,
  final_rank: 1,
  included_in_context: true,
  ref: "S1",
};
const record: HistoryRecord = {
  id: "one",
  started_at: 1,
  status: "completed",
  request: {
    question: "Full original question",
    enabled: true,
    retrievalMode: "hybrid",
    strategy: "Fixed Size",
    provider: "openai",
    model: "synthetic",
    vectorTopK: 3,
    lexicalTopK: 3,
    finalTopK: 5,
    threshold: 0.5,
  },
  result: {
    answer: "**Complete answer** [S1]",
    warning:
      "Vector Search is unavailable. The answer uses Lexical Search results only.",
    sources: [source],
    candidates: [
      source,
      {
        ...source,
        chunk_id: "unselected",
        vector_rank: null,
        cosine_similarity: null,
        final_rank: 2,
        included_in_context: false,
        ref: undefined,
      },
    ],
    providerRequest: {
      provider: "openai",
      model: "synthetic",
      body: {
        instructions: "Actual system prompt",
        input: "Actual context",
        max_output_tokens: 768,
      },
    },
    providerResponse: {
      provider: "openai",
      model: "synthetic",
      representation: "json",
      body: {
        id: "response-id",
        usage: { input_tokens: 20, output_tokens: 5 },
      },
    },
    stats: {
      inputTokens: 20,
      outputTokens: 5,
      totalLlmTokens: 25,
      totalMs: 50,
      totalCost: 0.001,
      currency: "USD",
      contextIncluded: 1,
      retrieved: 2,
    },
  },
};
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  return Array.isArray(node)
    ? node.flatMap(nodes)
    : isValidElement<Record<string, any>>(node)
      ? [node, ...nodes(node.props.children)]
      : [];
}
function text(node: ReactNode): string {
  return Array.isArray(node)
    ? node.map(text).join(" ")
    : isValidElement<Record<string, any>>(node)
      ? text(node.props.children)
      : typeof node === "string" || typeof node === "number"
        ? String(node)
        : "";
}
function render(fn: () => ReactNode) {
  hooks.cursor = 0;
  return nodes(fn());
}
async function flush() {
  for (let i = 0; i < 20; i++) {
    hooks.effects.splice(0).forEach((fn) => fn());
    await Promise.resolve();
  }
}
const fetcher = vi.fn(),
  changed = vi.fn(),
  copy = vi.fn();
beforeEach(() => {
  hooks.cells = [];
  hooks.cursor = 0;
  hooks.effects = [];
  fetcher.mockReset();
  changed.mockReset();
  copy.mockReset();
  copy.mockResolvedValue(undefined);
  vi.stubGlobal("window", { dispatchEvent: changed });
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockResolvedValue({
    ok: true,
    json: async () => ({ items: [record], total: 21 }),
  });
});
afterEach(() => vi.unstubAllGlobals());
const button = (tree: ReturnType<typeof nodes>, label: string) =>
  tree
    .filter((n) => n.type === Button)
    .find((n) => text(n.props.children) === label)!;
it("canceling clear keeps persistent records and sends no mutation", async () => {
  render(() => QueryHistoryView());
  await flush();
  let tree = render(() => QueryHistoryView());
  button(tree, "Clear History").props.onClick();
  tree = render(() => QueryHistoryView());
  expect(tree.find((n) => n.type === Dialog)!.props.open).toBe(true);
  button(tree, "Cancel").props.onClick();
  tree = render(() => QueryHistoryView());
  expect(tree.find((n) => n.type === Dialog)!.props.open).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("clears once, resets expansion and pagination and refreshes statistics", async () => {
  render(() => QueryHistoryView());
  await flush();
  let tree = render(() => QueryHistoryView());
  button(tree, "Next page").props.onClick();
  await flush();
  tree = render(() => QueryHistoryView());
  tree.find((n) => n.type === HistoryTable)!.props.onToggle("one");
  tree = render(() => QueryHistoryView());
  expect(tree.find((n) => n.type === HistoryTable)!.props.expanded).toBe("one");
  button(tree, "Clear History").props.onClick();
  tree = render(() => QueryHistoryView());
  let release!: () => void;
  fetcher.mockImplementation(async (_url: string, options: any) => {
    if (options?.method === "DELETE")
      await new Promise<void>((resolve) => (release = resolve));
    return { ok: true, json: async () => ({ items: [], total: 0 }) };
  });
  const dialog = tree.find((n) => n.type === Dialog)!;
  const confirm = button(nodes(dialog), "Clear History");
  confirm.props.onClick();
  confirm.props.onClick();
  await flush();
  expect(
    fetcher.mock.calls.filter(([, o]) => o?.method === "DELETE"),
  ).toHaveLength(1);
  expect(
    button(
      render(() => QueryHistoryView()),
      "Clearing…",
    ).props.disabled,
  ).toBe(true);
  release();
  await flush();
  tree = render(() => QueryHistoryView());
  expect(tree.find((n) => n.type === HistoryTable)).toBeUndefined();
  expect(button(tree, "Previous page").props.disabled).toBe(true);
  expect(text(tree)).toContain("0 executions");
  expect(changed).toHaveBeenCalledOnce();
  expect(changed.mock.calls[0][0].type).toBe("knowledge-history-changed");
  expect(fetcher.mock.calls.at(-1)![0]).toContain("offset=0");
});
it("a failed clear preserves the displayed records and reports an actionable error", async () => {
  render(() => QueryHistoryView());
  await flush();
  let tree = render(() => QueryHistoryView());
  button(tree, "Clear History").props.onClick();
  tree = render(() => QueryHistoryView());
  fetcher.mockResolvedValue({ ok: false });
  button(
    nodes(tree.find((n) => n.type === Dialog)),
    "Clear History",
  ).props.onClick();
  await flush();
  tree = render(() => QueryHistoryView());
  expect(tree.find((n) => n.type === HistoryTable)!.props.rows).toEqual([
    record,
  ]);
  expect(text(tree)).toContain("Existing records were preserved");
  expect(changed).not.toHaveBeenCalled();
});
it("expanded rows retain full answers and actual errors while compact rows remain six columns", () => {
  const failed = {
    ...record,
    id: "failed",
    status: "failed",
    result: { error: "Conversational provider unavailable (HTTP 401)." },
  };
  const html = renderToStaticMarkup(
    <HistoryTable
      rows={[record, failed]}
      offset={0}
      expanded="one"
      onToggle={() => {}}
    />,
  );
  expect(html).toContain("<strong>Complete answer</strong>");
  expect(html).toContain("Full original question");
  expect(html).toContain("Execution details");
  expect(html).toContain("HTTP 401");
  expect(html).not.toContain("colSpan=");
  expect(html).not.toContain("Configuration execution metrics");
});
it("keeps concise statistics and warnings while removing historical chunk tables without changing snapshots", () => {
  const before = structuredClone(record);
  const html = renderToStaticMarkup(<OpenExecutionDetails record={record} />);
  for (const value of [
    "Vector Top K",
    "Lexical Top K",
    "Final Top K",
    "Unavailable",
    "Vector Search is unavailable",
    "provider-reported",
    "Estimated cost",
    "Final context chunk count",
  ])
    expect(html).toContain(value);
  expect(historicalCandidates(record)).toHaveLength(2);
  expect(html).not.toMatch(/<details[^>]*\bopen/);
  expect(html).not.toContain("Historical retrieved chunks");
  expect(html).not.toContain("Retrieved chunks");
  expect(html).not.toContain("Complete old chunk after regeneration");
  expect((html.match(/<table\b/g) ?? []).length).toBe(3);
  expect(record).toEqual(before);
});
it("renders three compact Metric/Value tables without a status badge and preserves applicable settings", () => {
  const html = renderToStaticMarkup(<OpenExecutionDetails record={record} />);
  for (const group of [
    "Configuration",
    "Token Usage",
    "Performance &amp; Retrieval",
  ])
    expect(html).toContain(group);
  expect(html).not.toContain("Execution status:");
  expect(html).not.toContain("MuiChip");
  const tables = html.match(/<table\b[\s\S]*?<\/table>/g)!;
  expect(tables).toHaveLength(3);
  for (const table of tables) {
    const head = table.match(/<thead[\s\S]*?<\/thead>/)![0];
    expect((head.match(/<th\b/g) ?? []).length).toBe(2);
    expect(head).toContain("Metric");
    expect(head).toContain("Value");
  }
  for (const label of [
    "Provider",
    "Model",
    "Retrieval mode",
    "Chunking strategy",
    "Input tokens",
    "Output tokens",
    "Total tokens",
    "Query embedding tokens",
    "Usage reporting source",
    "Execution duration",
    "Retrieved candidate count",
  ])
    expect(html).toContain(label);
  expect(html).toContain("font-weight:600");
  expect(html).toContain("overflow-wrap:anywhere");
  const lexical = renderToStaticMarkup(
    <OpenExecutionDetails
      record={{
        ...record,
        request: { ...record.request, retrievalMode: "lexical", topK: 4 },
      }}
    />,
  );
  expect(lexical).toContain("Lexical Top K");
  expect(lexical).not.toContain("Vector Top K");
  expect(lexical).not.toContain("Similarity threshold");
  const direct = renderToStaticMarkup(
    <OpenExecutionDetails
      record={{ ...record, request: { ...record.request, enabled: false } }}
    />,
  );
  expect(direct).toContain("Without RAG");
  expect(direct).not.toContain("Top K");
  expect(direct).not.toContain("Similarity threshold");
});
it("legacy records remain honest about absent snapshots, usage and context information", () => {
  const legacy: HistoryRecord = {
    id: "old",
    started_at: 0,
    status: "interrupted",
    request: { question: "Legacy", enabled: true },
    result: {
      sources: [
        { chunk_id: "old-chunk", text: "Old text", score: 0.7, rank: 1 },
      ],
    },
  };
  const html = renderToStaticMarkup(<OpenExecutionDetails record={legacy} />);
  expect(html).toContain("Vector Search");
  expect(html).not.toContain(">JSON<");
  expect(
    renderToStaticMarkup(<SnapshotJson title="Request JSON" expanded />),
  ).toContain("no captured payload");
  expect(html).toContain("Unavailable");
  expect(html).not.toContain("Actual system prompt");
  expect(html).not.toContain("provider-reported");
});
it("keeps reported, estimated and unknown cost provenance and explicit usage sources distinct", () => {
  for (const [flag, label] of [
    [false, "Reported cost"],
    [true, "Estimated cost"],
    [null, "Cost"],
  ] as const) {
    const fixture: HistoryRecord = {
      ...record,
      result: {
        ...record.result,
        stats: {
          ...record.result!.stats,
          totalCost: null,
          providerCost: 0.25,
          providerCostEstimated: flag,
          tokenUsageSource: "recorded usage source",
        },
      },
    };
    const before = structuredClone(fixture),
      html = renderToStaticMarkup(<OpenExecutionDetails record={fixture} />);
    expect(html).toContain(`>${label}</th>`);
    expect(html).toContain("recorded usage source");
    expect(fixture).toEqual(before);
    if (flag === null) {
      expect(html).not.toContain("Reported cost");
      expect(html).not.toContain("Estimated cost");
    }
  }
});
it("Request and Response JSON copy their captured values and report copy failures", async () => {
  let tree = render(() =>
    SnapshotJson({
      title: "Request JSON",
      snapshot: record.result!.providerRequest,
    }),
  );
  await button(tree, "Copy JSON").props.onClick();
  await flush();
  expect(JSON.parse(copy.mock.calls[0][0])).toEqual(
    record.result!.providerRequest,
  );
  tree = render(() =>
    SnapshotJson({
      title: "Response JSON",
      snapshot: record.result!.providerResponse,
    }),
  );
  copy.mockRejectedValue(Error("denied"));
  await button(tree, "Copy JSON").props.onClick();
  await flush();
  tree = render(() =>
    SnapshotJson({
      title: "Response JSON",
      snapshot: record.result!.providerResponse,
    }),
  );
  expect(text(tree)).toContain("Could not copy JSON");
});
it("copies long nested Unicode payloads unchanged despite visual wrapping", async () => {
  const snapshot = {
    provider: "openai",
    model: "synthetic",
    body: {
      prompt: "Русский текст ".repeat(100),
      technicalIdentifier: "uninterrupted_".repeat(100),
      nested: { secret: "[redacted]", enabled: true, missing: null },
    },
  };
  const before = structuredClone(snapshot);
  const tree = render(() => SnapshotJson({ title: "Request JSON", snapshot }));
  await button(tree, "Copy JSON").props.onClick();
  expect(copy).toHaveBeenCalledWith(JSON.stringify(before, null, 2));
  expect(JSON.parse(copy.mock.calls[0][0])).toEqual(before);
  expect(snapshot).toEqual(before);
});
