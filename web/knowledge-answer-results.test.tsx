import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AnswerContent,
  RequestStatistics,
  chunkRetrievalDetails,
} from "./knowledge-base-answer";
import type { RagResult, RagSource, RagStats } from "../shared/knowledge-rag-config";
const source = (id: string, extra: Partial<RagSource> = {}): RagSource => ({
  chunk_id: id,
  document_id: "private-document-uuid",
  batch_id: "batch",
  ref: "S1",
  source: "source.txt",
  title: "Source",
  file_name: id + ".txt",
  text: "Полный текст " + id,
  section: "Section",
  page_references: [2],
  chunking_strategy: "Fixed Size",
  score: 0.8123456789123,
  ...extra,
});
const statistics = (extra: Partial<RagStats> = {}): RagStats => ({
  enabled: true,
  retrievalMode: "vector",
  strategy: "Fixed Size",
  provider: "openai",
  model: "model",
  returnedModel: null,
  embeddingModel: "text-embedding-3-small",
  collection: "vectors",
  retrieved: 3,
  contextIncluded: 3,
  distinctSources: 2,
  eligibleDocuments: 4,
  selectedCount: 2,
  selectedDocuments: [{ id: "private-document-uuid", file_name: "source.txt" }],
  selectionMode: "selected",
  topK: 3,
  threshold: 0.32123456789123,
  embeddingTokens: 7,
  inputTokens: 20,
  outputTokens: 5,
  embeddingMs: 0.123456789123,
  retrievalMs: 2.123456789123,
  llmMs: 3.123456789123,
  totalMs: 5.123456789123,
  embeddingCost: 0,
  llmCost: 0.0000000123456789123,
  totalCost: 0.0000000123456789123,
  ...extra,
});
function hybrid(): RagResult {
  const sources = [
    source("vector", {
      search_source: "hybrid",
      vector_rank: 1,
      cosine_similarity: 0,
      lexical_rank: null,
      bm25_score: null,
      rrf_score: 1 / 61,
      final_rank: 2,
    }),
    source("bm25", {
      ref: "S2",
      search_source: "hybrid",
      vector_rank: null,
      cosine_similarity: null,
      lexical_rank: 1,
      bm25_score: -0.123456789123,
      rrf_score: 1 / 61,
      final_rank: 3,
    }),
    source("both", {
      ref: "S3",
      search_source: "hybrid",
      vector_rank: 2,
      cosine_similarity: 0.91,
      lexical_rank: 2,
      bm25_score: 0,
      rrf_score: 2 / 62,
      final_rank: 1,
    }),
  ];
  const candidates = [
    ...sources.map((s) => ({ ...s, included_in_context: true })),
    source("outside-final-k", {
      text: "Hidden candidate diagnostic",
      selected: false,
      included_in_context: false,
    }),
  ];
  return {
    answer: "Synthetic [S1]",
    sources,
    stats: statistics({
      retrievalMode: "hybrid",
      hybrid: {
        vectorTopK: 3,
        lexicalTopK: 4,
        finalTopK: 3,
        uniqueMergedCount: 4,
        candidates,
        outcomes: {
          vector: { status: "success", candidateCount: 2 },
          lexical: { status: "success", candidateCount: 2 },
        },
        degraded: false,
        warning: null,
      },
    }),
  };
}
it("uses per-chunk Hybrid provenance for Vector, BM25 and both badges and preserves original scores and context inclusion", () => {
  const result = hybrid(),
    before = structuredClone(result),
    html = renderToStaticMarkup(<AnswerContent busy={false} result={result} />);
  const cards = html.match(/<details\b[\s\S]*?<\/details>/g)!;
  expect(cards).toHaveLength(3);
  const labels = (card: string) =>
    [...card.matchAll(/<span class="MuiChip-label[^>]*>([^<]+)/g)].map(
      (match) => match[1],
    );
  expect(labels(cards[0])).toEqual(["Vector"]);
  expect(labels(cards[1])).toEqual(["BM25"]);
  expect(labels(cards[2])).toEqual(["Vector", "BM25"]);
  const plain = (card: string) =>
    card.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "");
  expect(plain(cards[0])).toContain("Cosine similarity: 0");
  expect(cards[1]).not.toContain("Cosine similarity:");
  expect(plain(cards[2])).toContain("BM25 score: 0");
  for (const [i, s] of result.sources.entries()) {
    expect(cards[i]).toContain(s.file_name);
    expect(cards[i]).toContain(s.text);
    expect(plain(cards[i])).toContain("Included in context: Yes");
    expect(cards[i]).toContain("RRF score:");
    expect(cards[i]).toContain(s.ref);
  }
  expect(html).not.toContain("Hybrid candidate comparison");
  expect(html).not.toContain("Hidden candidate diagnostic");
  expect(result).toEqual(before);
});
it("supports standalone lexical, explicitly tagged vector and existing vector diagnostics without inventing unknown provenance", () => {
  const vector = source("legacy-vector");
  const s = statistics({
    rawCandidates: [
      {
        chunk_id: vector.chunk_id,
        rank: 2,
        score: vector.score,
        accepted: null,
        included_in_context: true,
      },
    ],
  });
  expect(chunkRetrievalDetails(vector, s)).toMatchObject({
    vector: true,
    lexical: false,
    vectorRank: 2,
    cosine: vector.score,
    included: true,
  });
  expect(
    chunkRetrievalDetails(
      source("explicit", { search_source: "vector", rank: 3 }),
    ),
  ).toMatchObject({ vector: true, lexical: false, vectorRank: 3 });
  const lexical = source("lexical", {
    search_source: "lexical",
    rank: 2,
    score: -2,
  });
  expect(chunkRetrievalDetails(lexical)).toMatchObject({
    vector: false,
    lexical: true,
    lexicalRank: 2,
    bm25: -2,
  });
  const unknown = source("unknown", { search_source: "hybrid" }),
    html = renderToStaticMarkup(
      <AnswerContent
        busy={false}
        result={{
          answer: "a",
          sources: [unknown],
          stats: statistics({ retrievalMode: "hybrid" }),
        }}
      />,
    );
  expect(chunkRetrievalDetails(unknown)).toMatchObject({
    vector: false,
    lexical: false,
  });
  expect(html).toContain("Retrieval source unavailable");
  expect(html).toContain("Score unavailable");
  expect(html).not.toContain("MuiChip-label");
  expect(html).not.toContain("Ranked by Cosine similarity");
});
it("keeps requested Hybrid mode during degraded retrieval without giving lexical-only chunks a Vector badge", () => {
  const result = hybrid();
  result.sources = [result.sources[1]];
  result.warning =
    "Vector Search is unavailable. The answer uses Lexical Search results only.";
  result.stats!.hybrid!.outcomes.vector = {
    status: "failed",
    candidateCount: null,
  };
  result.stats!.hybrid!.degraded = true;
  const html = renderToStaticMarkup(
      <AnswerContent busy={false} result={result} />,
    ),
    card = html.match(/<details\b[\s\S]*?<\/details>/)![0];
  expect(html).toContain(result.warning);
  expect(html).toContain("Hybrid Search");
  expect(card).toContain(">BM25<");
  expect(card).not.toContain(">Vector<");
  expect(html).toContain("failed");
});
it("shows four shared compact tables with complete units/precision, counts and independent outcomes without document UUID lists", () => {
  const result = hybrid(),
    s = result.stats!,
    before = structuredClone(s),
    html = renderToStaticMarkup(<RequestStatistics s={s} />),
    tables = html.match(/<table\b[\s\S]*?<\/table>/g)!;
  expect(tables).toHaveLength(4);
  for (const title of [
    "Configuration",
    "Token Usage",
    "Retrieval",
    "Performance",
  ])
    expect(html).toContain(`${title} execution metrics`);
  for (const table of tables) {
    const head = table.match(/<thead[\s\S]*?<\/thead>/)![0];
    expect((head.match(/<th\b/g) ?? []).length).toBe(2);
    expect(head).toContain("Metric");
    expect(head).toContain("Value");
  }
  for (const text of [
    "Vector Top K",
    "Lexical Top K",
    "Final Top K",
    "Similarity threshold",
    "Total conversational tokens",
    "Usage reporting source",
    "Document scope",
    "Selected documents",
    "Eligible document count",
    "Selected document count",
    "Final context chunk count",
    "Distinct source document count",
    "Vector retrieval outcome",
    "BM25 retrieval outcome",
    String(s.threshold),
    `${s.embeddingMs} ms`,
    `${s.retrievalMs} ms`,
    `${s.llmMs} ms`,
    `${s.totalMs} ms`,
    `${s.totalCost} USD`,
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("private-document-uuid");
  expect(html).not.toContain("Completed");
  expect(s).toEqual(before);
});
it("omits irrelevant vector/embedding settings for lexical and direct requests and leaves missing usage unknown", () => {
  const lexical = statistics({
    retrievalMode: "lexical",
    embeddingModel: null,
    embeddingTokens: null,
    embeddingMs: null,
    collection: null,
    threshold: null,
  });
  let html = renderToStaticMarkup(<RequestStatistics s={lexical} />);
  expect(html).toContain("Lexical Top K");
  for (const label of [
    "Embedding model",
    "Similarity threshold",
    "Vector Top K",
    "Question embedding duration",
    "Query embedding tokens",
  ])
    expect(html).not.toContain(label);
  const direct = { ...lexical, enabled: false };
  html = renderToStaticMarkup(<RequestStatistics s={direct} />);
  expect(html).not.toContain("Retrieval execution metrics");
  expect(html).not.toContain("Top K");
  expect(html).not.toContain("Search duration");
  html = renderToStaticMarkup(
    <RequestStatistics
      s={{
        ...direct,
        inputTokens: null,
        outputTokens: null,
        llmMs: 3,
        totalCost: null,
      }}
    />,
  );
  expect(html).toContain("Unavailable");
  expect(html).not.toContain("provider-reported");
  html = renderToStaticMarkup(
    <RequestStatistics
      s={statistics({
        inputTokens: null,
        outputTokens: null,
        llmMs: null,
        embeddingTokenSource: "provider-reported",
      })}
    />,
  );
  const reportingRow = html
    .match(/<tr\b[\s\S]*?<\/tr>/g)!
    .find((row) => row.includes("Usage reporting source"))!;
  expect(reportingRow).toContain(">provider-reported<");
  expect(html).not.toContain("Conversational input tokens");
});
