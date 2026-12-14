import { afterEach, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
const hooks = vi.hoisted(() => ({
  cells: [] as any[],
  cursor: 0,
  effects: [] as (() => void)[],
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useState: (initial: any) => {
    const i = hooks.cursor++;
    if (!(i in hooks.cells)) hooks.cells[i] = initial;
    return [
      hooks.cells[i],
      (next: any) =>
        (hooks.cells[i] =
          typeof next === "function" ? next(hooks.cells[i]) : next),
    ];
  },
  useRef: (initial: any) => {
    const i = hooks.cursor++;
    return hooks.cells[i] ?? (hooks.cells[i] = { current: initial });
  },
  useEffect: (fn: () => void) => {
    hooks.effects.push(fn);
  },
}));
import { isValidElement, cloneElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Button,
  Dialog,
  Tabs,
  Box,
  Card,
  Tab,
  IconButton,
} from "@mui/material";
import { AnswerMarkdown } from "./answer-markdown";
import { RetrievedChunks, QuotationText } from "./knowledge-retrieved-chunks";
import {
  HistoryExecutionDetails,
  SnapshotJson,
  historicalContext,
  quotationMetricRows,
  type HistoryRecord,
} from "./knowledge-history-details";
import { HistoryTable } from "./knowledge-query-history-view";
import type { QuotationValidation } from "../shared/knowledge-rag-config";
const source = {
  ref: "S1",
  chunk_id: "old-chunk",
  document_id: "old-document",
  file_name: "deleted.txt",
  text: "До. Точная цитата. После.",
  chunking_strategy: "Fixed Size" as const,
  included_in_context: true,
};
const validation: QuotationValidation = {
  version: 1,
  outcome: "answer",
  confirmed: [
    {
      index: 0,
      ref: "S1",
      text: "Точная цитата.",
      chunk_id: source.chunk_id,
      document_id: source.document_id,
      file_name: source.file_name,
      title: null,
      section: null,
      ranges: [{ start: 4, end: 18 }],
    },
  ],
  unconfirmed: [
    { index: 1, ref: "S99", text: "fiction", reason: "unknown_source" },
  ],
  invalidReferences: [],
  metrics: {
    citedSourceCount: 1,
    totalQuotationCount: 2,
    verifiedQuotationCount: 1,
    unverifiedQuotationCount: 1,
    unverifiedQuotationPercentage: 50,
  },
};
const record: HistoryRecord = {
  id: "old",
  started_at: 1,
  status: "completed",
  request: { question: "Original?", enabled: true, retrievalMode: "hybrid" },
  result: {
    answer: "Ответ [S1]",
    quotationValidation: validation,
    sources: [source],
    providerRequest: {
      provider: "openai",
      model: "synthetic",
      body: { input: "original context" },
    },
    providerResponse: {
      provider: "openai",
      model: "synthetic",
      body: { raw: "actual response" },
    },
  },
};
function render(fn: () => ReactElement) {
  hooks.cursor = 0;
  hooks.effects = [];
  return fn();
}
function elements(node: ReactNode): ReactElement<any>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<any>;
  return [el, ...elements(el.props.children)];
}
function find(
  node: ReactNode,
  type: any,
  predicate: (props: any) => boolean = () => true,
) {
  return elements(node).find((el) => el.type === type && predicate(el.props))!;
}
function label(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(label).join("");
  if (isValidElement(node)) return label((node.props as any).children);
  return "";
}
afterEach(() => {
  hooks.cells = [];
  hooks.cursor = 0;
  hooks.effects = [];
  vi.restoreAllMocks();
});
it("highlights exact UTF-16 ranges, merges overlaps and safely renders Unicode and literal HTML text", () => {
  const html = renderToStaticMarkup(
    <QuotationText
      text={source.text + ' <img onerror="bad">'}
      ranges={[
        { start: 4, end: 17 },
        { start: 5, end: 18 },
        { start: -1, end: 2 },
      ]}
    />,
  );
  expect(html).toContain("<mark");
  expect(html).toContain("Точная цитата.");
  expect(html).toContain("&lt;img");
  expect(html.match(/<mark/g) ?? []).toHaveLength(1);
});
it("renders clickable verified references without trusting Markdown HTML or unsafe links", () => {
  const html = renderToStaticMarkup(
    <AnswerMarkdown
      text={
        "Ответ [S1] и [S2]. <script>bad()</script> [bad](javascript:alert(1))"
      }
      verifiedRefs={["S1"]}
      onCitation={() => {}}
    />,
  );
  expect(html).toContain("Literal quotation verified");
  expect(html).toContain("quotation validation unavailable");
  expect(html).toContain("<button");
  expect(html).not.toContain("<script");
  expect(html).not.toContain('href="javascript:');
  const click = vi.fn(),
    stop = vi.fn(),
    tree = AnswerMarkdown({
      text: "[S1]",
      verifiedRefs: ["S1"],
      onCitation: click,
    });
  const markdown = elements(tree).find((el) => el.props.components)?.props;
  const ast = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        children: [{ type: "text", value: "[S1]" }],
      },
    ],
  };
  markdown.rehypePlugins.at(-1)()(ast);
  const node = ast.children[0].children[0];
  const anchor = markdown.components.a({
    node,
    href: "#rag-citation-S1",
    children: "[S1]",
  });
  anchor.props.onClick({ stopPropagation: stop });
  expect(click).toHaveBeenCalledWith("S1");
  expect(stop).toHaveBeenCalledOnce();
});
it("reuses the chunk cards, opens and scrolls the exact selected source, without fetching active data", () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(Error("Unexpected network"));
  const focus = { ref: "S1", request: 1 };
  const tree = render(() =>
    RetrievedChunks({ sources: [source], validation, compact: true, focus }),
  );
  const details = elements(tree).find(
    (el) => el.props.component === "details",
  )!;
  const node = { open: false, scrollIntoView: vi.fn(), focus: vi.fn() };
  details.props.ref(node);
  hooks.effects.forEach((effect) => effect());
  expect(node.open).toBe(true);
  expect(node.scrollIntoView).toHaveBeenCalledOnce();
  expect(node.focus).toHaveBeenCalledOnce();
  const html = renderToStaticMarkup(tree);
  expect(html).toContain("Verified quotation");
  expect(html).not.toContain("Cosine similarity");
  expect(fetch).not.toHaveBeenCalled();
});
it("the shared dialog contains five tabs, equal outlined metric cards and unchanged captured payloads", () => {
  let navigation: { tab: number; focus: null } | null = { tab: 0, focus: null };
  const draw = () =>
    HistoryExecutionDetails({
      record,
      navigation,
      onNavigate: (tab) => {
        navigation = { tab, focus: null };
      },
      onClose: () => {
        navigation = null;
      },
    });
  let tree = render(draw);
  expect(find(tree, Dialog).props.open).toBe(true);
  expect(
    elements(tree)
      .filter((el) => el.type === Tab)
      .map((el) => el.props.label),
  ).toEqual(["Details", "Query Analysis", "Request", "Response", "Chunks"]);
  const cards = elements(tree).filter((el) => el.type === Card);
  expect(cards).toHaveLength(3);
  for (const card of cards) {
    expect(card.props.variant).toBe("outlined");
    expect(card.props.sx.p).toBe(1.5);
    expect(card.props.sx.borderRadius).toBe(1.5);
  }
  const layout = elements(tree).find(
    (el) => el.props.sx?.alignItems === "stretch",
  )!;
  expect(layout.props.sx.flexWrap).toBe("wrap");
  expect(layout.props.sx.gap).toBe(1.5);
  find(tree, Tabs).props.onChange({}, 2);
  tree = render(draw);
  expect(find(tree, SnapshotJson).props.snapshot).toBe(
    record.result!.providerRequest,
  );
  expect(find(tree, SnapshotJson).props.expanded).toBe(true);
  find(tree, Tabs).props.onChange({}, 3);
  tree = render(draw);
  expect(find(tree, SnapshotJson).props.snapshot).toBe(
    record.result!.providerResponse,
  );
  find(tree, Tabs).props.onChange({}, 4);
  tree = render(draw);
  expect(find(tree, RetrievedChunks).props.sources).toEqual([source]);
  expect(find(tree, RetrievedChunks).props.compact).toBe(true);
  expect(find(tree, Dialog).props.PaperProps.sx.width).toBe("90vw");
  find(tree, Dialog).props.onClose();
  expect(find(render(draw), Dialog).props.open).toBe(false);
});
it("the blue information control opens Details without toggling row expansion", () => {
  const onToggle = vi.fn(),
    stop = vi.fn();
  const draw = () =>
    HistoryTable({ rows: [record], offset: 0, expanded: null, onToggle });
  let tree = render(draw);
  const icon = find(
    tree,
    IconButton,
    (p) => p["aria-label"] === "Execution details for request 1",
  );
  expect(icon.props.color).toBe("primary");
  expect(icon.props.size).toBe("small");
  icon.props.onClick({ stopPropagation: stop });
  tree = render(draw);
  expect(stop).toHaveBeenCalledOnce();
  expect(onToggle).not.toHaveBeenCalled();
  expect(find(tree, HistoryExecutionDetails).props.navigation.tab).toBe(0);
  const row = elements(tree).find(
    (el) => el.props["aria-label"] === "Toggle answer for request 1",
  )!;
  row.props.onClick();
  expect(onToggle).toHaveBeenCalledWith(record.id);
  row.props.onKeyDown({
    target: "row",
    currentTarget: "row",
    key: "Enter",
    preventDefault: vi.fn(),
  });
  expect(onToggle).toHaveBeenCalledTimes(2);
});
it("History answer references open the same Chunks tab even from collapsed rows and preserve snapshots", () => {
  const before = structuredClone(record),
    fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(Error("Unexpected network"));
  const draw = () =>
    HistoryTable({
      rows: [record],
      offset: 0,
      expanded: null,
      onToggle: vi.fn(),
    });
  let tree = render(draw);
  const answer = elements(tree).find((el) => el.props.onCitation)!;
  answer.props.onCitation("S1");
  tree = render(draw);
  const details = find(tree, HistoryExecutionDetails).props;
  expect(details.navigation.tab).toBe(4);
  expect(details.navigation.focus.ref).toBe("S1");
  expect(details.record).toBe(record);
  expect(record).toEqual(before);
  expect(fetch).not.toHaveBeenCalled();
});
it("legacy history never fabricates verification and context selection excludes undispatched candidates", () => {
  const { included_in_context: _inclusion, ...legacySource } = source;
  const legacy = {
    ...record,
    result: {
      answer: "Legacy [S1]",
      sources: [legacySource],
    },
  };
  expect(historicalContext(legacy)).toEqual(legacy.result.sources);
  expect(quotationMetricRows()).toEqual(
    expect.arrayContaining([
      { label: "Verified quotation count", value: "Unavailable" },
    ]),
  );
  const zero = {
    ...validation,
    metrics: {
      ...validation.metrics,
      totalQuotationCount: 0,
      verifiedQuotationCount: 0,
      unverifiedQuotationCount: 0,
      unverifiedQuotationPercentage: null,
    },
  };
  expect(quotationMetricRows(zero).at(-1)?.value).toBe(
    "Not applicable (zero quotations)",
  );
  expect(
    historicalContext({
      ...record,
      result: {
        ...record.result,
        sources: [
          source,
          { ...source, chunk_id: "not-dispatched", included_in_context: false },
        ],
      },
    }),
  ).toEqual([source]);
  const html = renderToStaticMarkup(
    cloneElement(
      HistoryExecutionDetails({ record, navigation: { tab: 0, focus: null } }),
      { disablePortal: true, transitionDuration: 0 },
    ),
  );
  expect(html).toContain("50%");
  expect(html).toContain("Total quotation count");
  expect((html.match(/<table\b/g) ?? []).length).toBe(3);
  expect(html).not.toContain("Request JSON");
});
