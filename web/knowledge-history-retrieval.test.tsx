import { beforeEach, afterEach, it, expect, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

// Execute the existing components, effects and event handlers using the project's
// controlled-hook testing approach. Networking returns persisted synthetic rows.
const hooks = vi.hoisted(() => ({
  cells: [] as any[],
  cursor: 0,
  effects: [] as (() => void)[],
  cleanups: [] as (() => void)[],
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
  useCallback: (fn: any) => fn,
  useEffect: (fn: () => void | (() => void), deps: any[]) => {
    const i = hooks.cursor++,
      old = hooks.cells[i];
    if (!old || deps.some((v, j) => v !== old[j])) {
      hooks.cells[i] = deps;
      hooks.effects.push(() => {
        const cleanup = fn();
        if (cleanup) hooks.cleanups.push(cleanup);
      });
    }
  },
}));
import { isValidElement } from "react";
import { Button, Dialog, Paper, TableCell, TableRow } from "@mui/material";
import { HistoryTable, QueryHistoryView } from "./knowledge-query-history-view";
import { HybridCandidates } from "./knowledge-hybrid-candidates";
import {
  EMPTY_FILTERS,
  QueriesView,
  QueryDetail,
  QueryDetailBody,
  StrategyHistory,
} from "./knowledge-statistics";

function record(id: string, mode?: "vector" | "lexical") {
  const source = {
    chunk_id: id + "-chunk",
    file_name: id + ".txt",
    text: "synthetic evidence",
    score: mode === "lexical" ? -0.000003 : 0.81,
    rank: 1,
    included_in_context: true,
  };
  return {
    id,
    started_at: 1,
    status: "completed",
    request: {
      question: id + " question",
      enabled: true,
      ...(mode ? { retrievalMode: mode } : {}),
      strategy: "Fixed Size",
      provider: "openai",
      model: "mock",
    },
    result: {
      answer: "synthetic answer",
      error: null,
      sources: [source],
      stats: {
        retrieved: 1,
        rawCandidates: [{ ...source, accepted: true }],
        currency: "USD",
        totalCost: 0,
      },
    },
  };
}
const records = [
  record("vector", "vector"),
  record("lexical", "lexical"),
  record("legacy"),
];
const fetcher = vi.fn();
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  return Array.isArray(node)
    ? node.flatMap(nodes)
    : isValidElement<Record<string, any>>(node)
      ? [node, ...nodes(node.props.children)]
      : [];
}
function words(node: ReactNode): string {
  if (Array.isArray(node))
    return node
      .map(words)
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  if (isValidElement<Record<string, any>>(node))
    return words(node.props.children);
  return typeof node === "string" || typeof node === "number"
    ? String(node).replace(/\s+/g, " ").trim()
    : "";
}
function render(fn: () => ReactNode) {
  hooks.cursor = 0;
  return nodes(fn());
}
async function flush() {
  for (let i = 0; i < 25; i++) {
    hooks.effects.splice(0).forEach((fn) => fn());
    await Promise.resolve();
  }
}
beforeEach(() => {
  hooks.cells = [];
  hooks.cursor = 0;
  hooks.effects = [];
  hooks.cleanups = [];
  fetcher.mockReset();
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () =>
      url.includes("/overview")
        ? {
            modes: [
              { mode: "Fixed Size", executions: 1, average_similarity: 0.81 },
              {
                mode: "Lexical · Fixed Size",
                executions: 1,
                average_similarity: -999,
              },
            ],
          }
        : url.includes("/matches")
          ? {
              manualComparisons: [
                { direct: [], fixed: records.map((r) => r.id), structured: [] },
              ],
              method: "synthetic grouping",
            }
          : url.includes("?")
            ? { items: records, total: 3 }
            : records.find((r) => url.endsWith("/" + r.id)),
  }));
});
afterEach(() => {
  hooks.cleanups.forEach((fn) => fn());
  vi.unstubAllGlobals();
});

it("the mounted compact history loads mixed records, labels legacy as vector and retains mode after expansion", async () => {
  render(() => QueryHistoryView());
  await flush();
  let tree = render(() => QueryHistoryView()),
    table = tree.find((n) => n.type === HistoryTable)!;
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(table.props.rows).toEqual(records);
  let rows = nodes(HistoryTable(table.props as any));
  expect(words(rows.filter((n) => n.type === TableRow))).toContain(
    "Lexical",
  );
  expect(
    words(rows.filter((n) => n.type === TableRow)).match(/Vector/g),
  ).toHaveLength(2);
  rows.find((n) => n.type === TableRow && n.key === "lexical")!.props.onClick();
  tree = render(() => QueryHistoryView());
  table = tree.find((n) => n.type === HistoryTable)!;
  expect(table.props.expanded).toBe("lexical");
  rows = nodes(HistoryTable(table.props as any));
  expect(
    rows.find((n) => n.type === TableRow && n.key === "lexical")!.props[
      "aria-expanded"
    ],
  ).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("mixed Statistics rows exclude BM25 from similarity and open lexical candidate/source details with rank", async () => {
  const view = () =>
    QueriesView({ filters: EMPTY_FILTERS, onFilters: vi.fn(), revision: 0 });
  render(view);
  await flush();
  let tree = render(view);
  for (const row of records) {
    const rendered = tree.find((n) => n.type === TableRow && n.key === row.id)!,
      cells = nodes(rendered.props.children).filter(
        (n) => n.type === TableCell,
      );
    expect(words(cells[2])).toBe(
      row.id === "lexical" ? "Lexical Search" : "Vector Search",
    );
    expect(words(cells[6]).trim()).toBe(row.id === "lexical" ? "—" : "0.81");
    if (row.id === "lexical")
      expect(words(cells[7])).toContain("BM25 -0.00000300000 · rank 1");
    else expect(words(cells[7])).toBe("—");
  }
  const lexical = tree.find((n) => n.type === TableRow && n.key === "lexical")!;
  nodes(lexical)
    .find((n) => n.type === Button && n.props.children === "View")!
    .props.onClick();
  tree = render(view);
  const detail = tree.find((n) => n.type === QueryDetail)!;
  expect(detail.props.row.id).toBe("lexical");
  const body = QueryDetailBody({ row: detail.props.row });
  expect(words(body)).toContain("Lexical Search");
  expect(words(body)).toContain("Rank / BM25");
  expect(words(body)).toMatch(/Similarity\s*:\s*Unavailable/);
  expect(words(body)).not.toContain("Rank / similarity");
  nodes(QueryDetail(detail.props as any))
    .find((n) => n.type === Button && n.props.children === "Close")!
    .props.onClick();
  expect(
    render(view).find((n) => n.type === QueryDetail)!.props.row,
  ).toBeNull();
});

it("comparison interactions load each persisted mode and never label lexical source scores as similarity", async () => {
  const view = () => StrategyHistory({ filters: EMPTY_FILTERS, revision: 0 });
  render(view);
  await flush();
  let tree = render(view);
  const similarity = tree.find(
    (n) => n.type === TableRow && n.key === "average_similarity",
  )!;
  const cells = nodes(similarity.props.children).filter(
    (n) => n.type === TableCell,
  );
  expect(words(cells.at(-1))).toBe("—"); // even a stale lexical similarity aggregate is unavailable
  tree
    .find(
      (n) => n.type === Button && n.props.children === "Inspect candidates",
    )!
    .props.onClick();
  await flush();
  tree = render(view);
  expect(tree.find((n) => n.type === Dialog)!.props.open).toBe(true);
  const lexical = tree.find((n) => n.type === Paper && n.key === "lexical")!;
  expect(words(lexical)).toContain("Lexical Search");
  expect(words(lexical)).toContain("BM25 -0.00000300000 · rank 1");
  expect(words(lexical)).not.toContain("similarity");
  for (const id of ["vector", "legacy"]) {
    const row = tree.find((n) => n.type === Paper && n.key === id)!;
    expect(words(row)).toContain("Vector Search");
    expect(words(row)).toContain("similarity 0.81");
  }
  tree
    .find((n) => n.type === Button && n.props.children === "Close")!
    .props.onClick();
  expect(render(view).find((n) => n.type === Dialog)!.props.open).toBe(false);
});

it("vector and legacy details retain similarity presentation; source flags do not override persisted mode", () => {
  for (const r of [records[0], records[2]]) {
    const body = QueryDetailBody({ row: r });
    expect(words(body)).toContain("Vector Search");
    expect(words(body)).toContain("Rank / similarity");
    expect(words(body)).not.toContain("Rank / BM25");
  }
  const lexical = {
    ...records[1],
    result: {
      ...records[1].result,
      sources: records[1].result.sources.map((s) => ({
        ...s,
        search_source: "vector" as const,
      })),
    },
  };
  expect(words(QueryDetailBody({ row: lexical }))).toContain("Rank / BM25");
});

function hybridRecord() {
  const base=record("hybrid","vector");
  const source={...base.result.sources[0],score:2/61,rrf_score:2/61,final_rank:1,vector_rank:1,lexical_rank:1,cosine_similarity:.81,bm25_score:-.000003};
  const warning="Vector Search is unavailable. The answer uses Lexical Search results only.";
  return {...base,request:{...base.request,retrievalMode:"hybrid" as const,vectorTopK:3,lexicalTopK:4,finalTopK:5},result:{...base.result,warning,sources:[source],stats:{...base.result.stats,rawCandidates:[{...source,accepted:true}],hybrid:{vectorTopK:3,lexicalTopK:4,finalTopK:5,warning,degraded:true,uniqueMergedCount:1,candidates:[source],outcomes:{vector:{status:"failed",candidateCount:null},lexical:{status:"success",candidateCount:1}}}}}};
}
it("mixed History keeps Hybrid separate from cosine averages and opens persisted comparison and warning details",async()=>{
  const hybrid=hybridRecord(),items=[...records,hybrid];
  fetcher.mockResolvedValue({ok:true,json:async()=>({items,total:items.length})});
  const view=()=>QueriesView({filters:EMPTY_FILTERS,onFilters:vi.fn(),revision:0});
  render(view);await flush();let tree=render(view);
  const row=tree.find(n=>n.type===TableRow&&n.key==="hybrid")!;
  const cells=nodes(row).filter(n=>n.type===TableCell);
  expect(words(cells[2])).toBe("Hybrid Search");expect(words(cells[6])).toBe("—");expect(words(cells[7])).toContain("RRF 0.0327869 · rank 1");
  nodes(row).find(n=>n.type===Button&&n.props.children==="View")!.props.onClick();tree=render(view);
  const detail=tree.find(n=>n.type===QueryDetail)!;const body=QueryDetailBody({row:detail.props.row});
  expect(words(body)).toContain(hybrid.result.warning);expect(words(body)).toContain("Vector / Lexical / Final Top K : 3 / 4 / 5");
  expect(words(body)).not.toContain("Rank / similarity");expect(words(body)).toMatch(/Similarity\s*:\s*Unavailable/);
  expect(nodes(body).find(n=>n.type===HybridCandidates)!.props.hybrid).toEqual(hybrid.result.stats.hybrid);
});
it("source comparisons label Hybrid snapshots as RRF and mode aggregates never interpret RRF as cosine",async()=>{
  const hybrid=hybridRecord();
  fetcher.mockImplementation(async(url:string)=>({ok:true,json:async()=>url.includes("/overview")?{modes:[{mode:"Hybrid · Fixed Size",executions:1,average_similarity:99}]}:url.includes("/matches")?{manualComparisons:[{direct:[],fixed:[hybrid.id],structured:[]}],method:"synthetic"}:hybrid}));
  const view=()=>StrategyHistory({filters:EMPTY_FILTERS,revision:0});render(view);await flush();let tree=render(view);
  const similarity=tree.find(n=>n.type===TableRow&&n.key==="average_similarity")!;
  expect(words(nodes(similarity).filter(n=>n.type===TableCell).at(-1))).toBe("—");
  tree.find(n=>n.type===Button&&n.props.children==="Inspect candidates")!.props.onClick();await flush();tree=render(view);
  const row=tree.find(n=>n.type===Paper&&n.key===hybrid.id)!;
  expect(words(row)).toContain("Hybrid Search");expect(words(row)).toContain("RRF 0.0327869 · rank 1");expect(words(row)).not.toContain("similarity");
});

it("remediation: mixed history uses a neutral retrieval heading while keeping cosine, BM25 and RRF distinct", async () => {
  const items=[...records,hybridRecord()];
  fetcher.mockResolvedValue({ok:true,json:async()=>({items,total:items.length})});
  const view=()=>QueriesView({filters:EMPTY_FILTERS,onFilters:vi.fn(),revision:0});
  render(view);await flush();const tree=render(view);
  const headers=tree.filter(n=>n.type===TableCell).map(n=>words(n.props.children));
  expect(headers).toContain("Retrieval score / rank");expect(headers).not.toContain("BM25 / rank");
  for(const row of items) {
    const cells=nodes(tree.find(n=>n.type===TableRow&&n.key===row.id)!).filter(n=>n.type===TableCell);
    if(row.id==="hybrid") {expect(words(cells[6])).toBe("—");expect(words(cells[7])).toContain("RRF 0.0327869 · rank 1");}
    else if(row.id==="lexical") {expect(words(cells[6])).toBe("—");expect(words(cells[7])).toContain("BM25 -0.00000300000 · rank 1");}
    else {expect(words(cells[6])).toBe("0.81");expect(words(cells[7])).toBe("—");}
  }
});
