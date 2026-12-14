import { it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ComparisonBars,
  EMPTY_FILTERS,
  HistoryFilters,
  QueryDetailBody,
  VectorSummary,
  StatisticsViewSelector,
  StatisticsLoadState,
  StrategyHistory,
  QueriesView,
  historyParams,
  historyUrls,
  historyPage,
  overviewMetrics,
} from "./knowledge-statistics";
it('labels persisted lexical candidate and source scores as BM25, never cosine similarity',()=>{
  const row={id:'lexical',started_at:0,status:'completed',request:{question:'needle',enabled:true,retrievalMode:'lexical',strategy:'Fixed Size',provider:'openai',model:'mock'},result:{answer:'a',error:null,sources:[{chunk_id:'c',score:-1.7,rank:1,text:'needle'}],stats:{rawCandidates:[{chunk_id:'c',score:-1.7,rank:1,accepted:true}]}}} as unknown as Parameters<typeof QueryDetailBody>[0]['row'];
  const html=renderToStaticMarkup(<QueryDetailBody row={row}/>);
  expect(html).toContain('Lexical Search');expect(html).toContain('BM25');expect(html).toContain('Rank');expect(html).not.toContain('Rank / similarity');expect(html).not.toContain('Similarity is a vector score');
});
it("serializes the same filters for historical endpoints and UTC day bounds", () => {
  const params = historyParams({
    ...EMPTY_FILTERS,
    from: "2026-01-01",
    to: "2026-01-02",
    rag: "false",
    strategy: "Fixed Size",
    documentId: "doc",
    search: "a & b",
  });
  expect(params.get("rag")).toBe("false");
  expect(params.get("documentId")).toBe("doc");
  expect(params.get("search")).toBe("a & b");
  expect(Number(params.get("to")) - Number(params.get("from"))).toBe(172799999);
});
it("shows filter controls and preserves the boundary between historical and current data", () => {
  const html = renderToStaticMarkup(
    <HistoryFilters
      value={EMPTY_FILTERS}
      onChange={() => {}}
      docs={[]}
      onRefresh={() => {}}
    />,
  );
  for (const value of [
    "RAG mode",
    "Strategy",
    "Provider",
    "Model",
    "Document scope",
    "Status",
    "current index statistics are separate",
  ])
    expect(html).toContain(value);
});
it("renders verified manifest counts without claiming a live point count", () => {
  const html = renderToStaticMarkup(
    <VectorSummary
      index={{
        eligible: [{ document_id: "d", batch_id: "b", strategy: "Fixed Size" }],
        jobs: [
          {
            document_id: "d",
            batch_id: "b",
            strategy: "Fixed Size",
            status: "Indexed",
            indexed_at: null,
            error: null,
            verified: 5,
            model: "embedding",
          },
        ],
      }}
    />,
  );
  expect(html).toContain("verified manifest points");
  expect(html).toContain("embedding");
  expect(html).toContain(">5<");
  expect(html).toContain("Structure-based");
});
it("compares each metric on a shared scale and exposes missing values", () => {
  const modes = [
    { mode: "Fixed Size", executions: 1, average_retrieved: 2 },
    { mode: "Structure-based", executions: 1, average_retrieved: 4 },
  ] as Parameters<typeof ComparisonBars>[0]["modes"];
  const html = renderToStaticMarkup(<ComparisonBars modes={modes} />);
  expect(html).toContain("Fixed Size Retrieved chunks: 2 chunks");
  expect(html).toContain("Structure-based Retrieved chunks: 4 chunks");
  expect(html).toContain("50%");
  expect(html).toContain("—");
});
it("details distinguish excluded candidates and show recorded historical prices", () => {
  const row = {
    id: "x",
    started_at: 0,
    status: "completed",
    request: {
      question: "Question",
      enabled: true,
      strategy: "Fixed Size",
      provider: "openai",
      model: "model",
    },
    result: {
      answer: "Answer",
      error: null,
      sources: [],
      stats: {
        rawCandidates: [
          {
            chunk_id: "excluded",
            score: 0.9,
            accepted: false,
            rejection_reason: "Not eligible",
            included_in_context: false,
          },
        ],
        pricingSnapshot: { llm: { inputPerMillion: 2, source: "model page" } },
      },
    },
  } as Parameters<typeof QueryDetailBody>[0]["row"];
  const html = renderToStaticMarkup(<QueryDetailBody row={row} />);
  expect(html).toContain("Rejected");
  expect(html).toContain("Not eligible");
  expect(html).toContain("inputPerMillion");
  expect(html).toContain("does not prove model use");
});
it("does not render rejected candidate text even if an inconsistent payload includes it", () => {
  const row = {
    id: "x",
    started_at: 0,
    status: "completed",
    request: {
      question: "q",
      enabled: true,
      strategy: "Fixed Size",
      provider: "p",
      model: "m",
    },
    result: {
      answer: "a",
      error: null,
      sources: [],
      stats: {
        rawCandidates: [
          {
            chunk_id: "x",
            accepted: false,
            text: "REJECTED PRIVATE TEXT",
            rejection_reason: "Not eligible",
          },
        ],
      },
    },
  } as Parameters<typeof QueryDetailBody>[0]["row"];
  const html = renderToStaticMarkup(<QueryDetailBody row={row} />);
  expect(html).toContain("Not eligible");
  expect(html).not.toContain("REJECTED PRIVATE TEXT");
});

it("exposes only Index and History and the selected state", () => {
  const html = renderToStaticMarkup(
    <StatisticsViewSelector value="index" onChange={() => {}} />,
  );
  for (const label of ["Index", "History"]) expect(html).toContain(label);
  expect(html).toContain('aria-pressed="true"');
  expect(html).not.toContain("Strategy Comparison");
  expect(html).not.toContain(">Overview<");
});
it("keeps index summary counts within the selected document scope", () => {
  const index = {
    eligible: [
      { document_id: "one", batch_id: "b1", strategy: "Fixed Size" as const },
      { document_id: "two", batch_id: "b2", strategy: "Fixed Size" as const },
    ],
    jobs: [
      {
        document_id: "one",
        batch_id: "b1",
        strategy: "Fixed Size" as const,
        status: "Indexed",
        indexed_at: null,
        error: null,
        verified: 3,
        model: "emb",
      },
      {
        document_id: "two",
        batch_id: "b2",
        strategy: "Fixed Size" as const,
        status: "Indexed",
        indexed_at: null,
        error: null,
        verified: 8,
        model: "emb",
      },
    ],
  };
  const html = renderToStaticMarkup(
    <VectorSummary index={index} documentId="one" />,
  );
  expect(html).toContain(">3<");
  expect(html).not.toContain(">11<");
});

it("announces loading, empty and error states distinctly", () => {
  expect(
    renderToStaticMarkup(<StatisticsLoadState loading error="" />),
  ).toContain("Loading statistics");
  expect(
    renderToStaticMarkup(
      <StatisticsLoadState loading={false} error="" empty />,
    ),
  ).toContain("No executions");
  expect(
    renderToStaticMarkup(
      <StatisticsLoadState loading={false} error="Unavailable" />,
    ),
  ).toContain("Unavailable");
});
it("labels unverified comparisons and does not imply non-RAG retrieval", () => {
  const html = renderToStaticMarkup(
    <StrategyHistory filters={EMPTY_FILTERS} revision={0} />,
  );
  expect(html).toContain("Comparison Candidates — Not Verified Matches");
  expect(html).toContain("approval states cannot be established");
});
it("query view exposes search, sorting, paging and filtered export controls", () => {
  const html = renderToStaticMarkup(
    <QueriesView filters={EMPTY_FILTERS} onFilters={() => {}} revision={0} />,
  );
  for (const label of [
    "Search questions",
    "Sort by",
    "Order",
    "Export filtered CSV",
    "Previous",
    "Next",
  ])
    expect(html).toContain(label);
});
it("does not relabel non-USD historical cost components as USD", () => {
  const row = {
    id: "x",
    started_at: 0,
    status: "completed",
    request: {
      question: "q",
      enabled: false,
      strategy: null,
      provider: "p",
      model: "m",
    },
    result: {
      answer: "a",
      error: null,
      sources: [],
      stats: {
        llmInputCost: 2,
        llmOutputCost: 1,
        pricingSnapshot: { llm: { currency: "EUR" } },
      },
    },
  } as Parameters<typeof QueryDetailBody>[0]["row"];
  const html = renderToStaticMarkup(<QueryDetailBody row={row} />);
  expect(html).toContain("EUR 2.000000");
  expect(html).toContain("EUR 1.000000");
  expect(html).not.toContain("$2.000000");
});
it("does not imply synchronization is complete from an empty pending queue", () => {
  const html = renderToStaticMarkup(
    <VectorSummary
      index={{
        eligible: [],
        jobs: [],
        sync: { pending: 0, failed: 0, synchronized: false },
      }}
    />,
  );
  expect(html).toContain("Verification pending");
});

it("statistics view controls dispatch the intended navigation selection", () => {
  const onChange = vi.fn();
  const group = StatisticsViewSelector({ value: "index", onChange });
  const buttons = group.props.children as { props: { onClick: () => void } }[];
  buttons[1].props.onClick();
  buttons[0].props.onClick();
  expect(onChange.mock.calls).toEqual([["history"], ["index"]]);
});

it("history paging and CSV share filters and sorting without exporting a single page", () => {
  const urls = historyUrls(
    { ...EMPTY_FILTERS, rag: "true", provider: "openai", search: "solar" },
    "cost",
    "asc",
    20,
  );
  const list = new URL(urls.list, "http://localhost"),
    csv = new URL(urls.download, "http://localhost");
  for (const key of ["rag", "provider", "search", "sort", "direction"])
    expect(list.searchParams.get(key)).toBe(csv.searchParams.get(key));
  expect(list.searchParams.get("offset")).toBe("20");
  expect(csv.searchParams.has("offset")).toBe(false);
  expect(historyPage(0, "previous")).toBe(0);
  expect(historyPage(20, "previous")).toBe(0);
  expect(historyPage(20, "next")).toBe(40);
});

it("overview metrics retain unknown values and disclose partial cost coverage", () => {
  const result = overviewMetrics({
    executions: 2,
    rag: 1,
    direct: 1,
    retrieved: 2,
    context_included: 1,
    total_llm_tokens: null,
    input_tokens: 4,
    output_tokens: null,
    known_cost: 0.001,
    average_cost: 0.001,
    known_cost_count: 1,
    unknown_cost_count: 1,
    average_ms: 12,
    average_retrieval_ms: null,
    average_llm_ms: 8,
    modes: [
      {
        mode: "Fixed Size",
        executions: 1,
        average_retrieved: 2,
        measured_retrieved: 1,
        successful: 1,
        failed: 0,
        average_context: null,
        average_input_tokens: null,
        average_output_tokens: null,
        average_total_tokens: null,
        average_cost: null,
        average_retrieval_ms: null,
        average_ms: null,
        average_similarity: null,
        measured_cost: 0,
      },
    ],
    byDay: [],
  } as Parameters<typeof overviewMetrics>[0]);
  expect(result.rows.find((r) => r[0] === "LLM tokens")?.[1]).toBe("—");
  expect(result.rows.find((r) => r[0] === "Recorded USD cost")?.[2]).toContain(
    "partial",
  );
  expect(result.rows.find((r) => r[0] === "Retrieved chunks")?.[2]).toContain(
    "2 average",
  );
});
it('separates answer and analysis usage from overall LLM statistics',()=>{
 const row={id:'analysis',started_at:0,status:'completed',request:{question:'q',enabled:true,strategy:'Fixed Size',provider:'openai',model:'answer'},result:{answer:'a',error:null,sources:[],stats:{queryAnalysisEnabled:true,inputTokens:40,outputTokens:10,answerTotalTokens:50,totalLlmTokens:180,llmMs:1,analysis:{provider:'openai',model:'requested-analysis',returnedModel:'returned-analysis',status:'succeeded',durationMs:1,usage:{inputTokens:100,outputTokens:30,totalTokens:130,cost:null,currency:null,costSource:null,reportingSource:'provider-reported'}}}}} as Parameters<typeof QueryDetailBody>[0]['row'];
 const html=renderToStaticMarkup(<QueryDetailBody row={row}/>);
 expect(html).toContain('140 / 40 / 180');expect(html).toContain('40 / 10 / 50');expect(html).toContain('100 / 30 / 130');expect(html).toContain('requested-analysis / returned-analysis');
});
