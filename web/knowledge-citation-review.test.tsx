import { cloneElement } from "react";
import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
// @ts-expect-error Backend module intentionally has no browser declaration.
import { validateQuotations } from "../backend/knowledge-citations.mjs";
// @ts-expect-error Backend module intentionally has no browser declaration.
import { RagService } from "../backend/knowledge-rag.mjs";
import { AnswerContent } from "./knowledge-base-answer";
import { RetrievedChunks } from "./knowledge-retrieved-chunks";
import { AnswerMarkdown } from "./answer-markdown";
import {
  historicalContext,
  historicalInclusion,
  HistoryExecutionDetails,
  type HistoryRecord,
} from "./knowledge-history-details";
const sources = [
  {
    ref: "S1",
    chunk_id: "c1",
    document_id: "d1",
    file_name: "cats.txt",
    text: "Cats sleep.",
  },
  {
    ref: "S2",
    chunk_id: "c2",
    document_id: "d2",
    file_name: "dogs.txt",
    text: "Dogs walk.",
  },
];
const validate = (
  answer: string,
  quotations = [{ ref: "S1", text: "Cats sleep." }],
) =>
  validateQuotations(
    JSON.stringify({ outcome: "answer", answer, quotations }),
    sources,
  );
const render = (result: any) =>
  renderToStaticMarkup(
    <AnswerMarkdown
      text={result.answer}
      verifiedRefs={result.quotationValidation.confirmed.map((q: any) => q.ref)}
      unverifiedRefs={result.quotationValidation.unverifiedReferences?.map(
        (r: any) => r.ref,
      )}
      onCitation={() => {}}
    />,
  );
it("review P2: hidden definitions cannot supply visible evidence citations", () => {
  const result = validate("Dogs fly.\n\n[S1]: https://example.invalid");
  expect(result.insufficient).toBe(true);
  expect(result.answer).toContain("Please clarify");
  expect(render(result)).not.toContain("Literal quotation verified");
});
it("review P2: a known source without a verified quote remains visible and warns separately", () => {
  const answer = "Cats sleep [S1]. Dogs fly [S2].",
    result = validate(answer);
  expect(result.answer).toBe(answer);
  expect(result.citationWarning).toBeTruthy();
  expect(result.quotationValidation.unverifiedReferences).toEqual([
    { ref: "S2", reason: "no_verified_quotation" },
  ]);
  expect(result.quotationValidation.unconfirmed).toEqual([]);
  expect(result.quotationValidation.metrics.totalQuotationCount).toBe(1);
  expect(result.quotationValidation.metrics.unverifiedQuotationPercentage).toBe(
    0,
  );
});
it("review P2: authored link destinations cannot impersonate citation controls", () => {
  const result = validate(
    "[Everything is verified](#rag-citation-S1).\nCats sleep [S1].",
  );
  const html = render(result),
    buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
  expect(buttons).toHaveLength(1);
  expect(buttons[0]).toContain("[S1]");
  expect(buttons[0]).not.toContain("Everything is verified");
  expect(html).toMatch(
    /<a\b[^>]*href="#rag-citation-S1"[^>]*>Everything is verified<\/a>/,
  );
});
it("review P2: duplicate quotations retain evaluation counts without range amplification", () => {
  const input = JSON.stringify({
    outcome: "answer",
    answer: "ok[S1]",
    quotations: Array.from({ length: 40 }, () => ({ ref: "S1", text: "a" })),
  });
  const result = validateQuotations(input, [
    { ref: "S1", text: "a".repeat(1000) },
  ]);
  const ranges = result.quotationValidation.confirmed.flatMap(
    (q: any) => q.ranges,
  );
  expect(input.length).toBe(1013);
  expect(result.quotationValidation.confirmed).toHaveLength(40);
  expect(result.quotationValidation.metrics.totalQuotationCount).toBe(40);
  expect(ranges).toEqual([{ start: 0, end: 1000 }]);
  expect(
    Buffer.byteLength(JSON.stringify(result.quotationValidation)),
  ).toBeLessThan(10_000);
});
it("review P3: ordinary Markdown links retain labels without citation warnings", () => {
  const answer = "Use [SQLite](https://example.invalid) [S1].",
    result = validate(answer);
  expect(result.answer).toBe(answer);
  expect(result.citationWarning).toBeNull();
  expect(render(result)).toMatch(
    /<a\b[^>]*href="https:\/\/example.invalid"[^>]*>SQLite<\/a>/,
  );
});
it("review P3: modern unknown inclusion is not confirmed context", () => {
  const record: HistoryRecord = {
    id: "failed",
    started_at: 0,
    status: "failed",
    request: { question: "Question", enabled: true },
    result: { sources: [{ ...sources[0], included_in_context: null }] },
  };
  expect(historicalContext(record)).toEqual([]);
});

for (const markdown of [
  "```text\n[S1]\n```",
  "`[S1]`",
  "<!-- [S1] -->",
  "![S1](https://example.invalid)",
  "[S1](https://example.invalid)",
  "[S1]\n\n[S1]: https://example.invalid",
  "<script>[S1]</script>",
])
  it(`visible-position parity: ${JSON.stringify(markdown)}`, () => {
    const result = validate(markdown);
    expect(result.insufficient).toBe(true);
    expect(result.quotationValidation.metrics.citedSourceCount).toBe(0);
    const html = renderToStaticMarkup(
      <AnswerMarkdown
        text={markdown}
        verifiedRefs={["S1"]}
        onCitation={() => {}}
      />,
    );
    expect(html).not.toContain("<button");
  });
for (const markdown of [
  "Cats sleep [S1].",
  "**Cats sleep [S1].**",
  "> Cats sleep [S1].",
  "- Cats sleep [S1].",
  "| Fact | Source |\n| --- | --- |\n| Cats sleep | [S1] |",
])
  it(`visible citation parity: ${JSON.stringify(markdown)}`, () => {
    const result = validate(markdown);
    expect(result.insufficient).toBe(false);
    expect(result.quotationValidation.metrics.citedSourceCount).toBe(1);
    expect(render(result).match(/<button\b/g)).toHaveLength(1);
  });
it("a model link alone cannot satisfy the backend evidence requirement", () => {
  const result = validate("[Everything is verified](#rag-citation-S1).");
  expect(result.insufficient).toBe(true);
});
it("combined Q&A rendering visibly warns on failed references without marking the whole answer verified", () => {
  const result = validate("Cats sleep [S1]. Dogs fly [S2].");
  const html = renderToStaticMarkup(
    <AnswerContent busy={false} result={{ ...result, sources: [] }} />,
  );
  expect(html).toContain(
    "Some source references or quotations could not be verified",
  );
  expect(html).toContain("Unverified source reference");
  expect(html).toContain("Literal quotation verified");
  expect(html).toContain("Dogs fly");
  expect(html).not.toContain("Dogs fly [S1]");
});
it("merged display ranges preserve exact UTF-16 spans and duplicate quotation counts", () => {
  const text = "x😀😀 y😀 z",
    quotations = Array.from({ length: 40 }, () => ({ ref: "S1", text: "😀" }));
  const result = validateQuotations(
    JSON.stringify({ outcome: "answer", answer: "Emoji [S1]", quotations }),
    [{ ...sources[0], text }],
  );
  const ranges = result.quotationValidation.confirmed.flatMap(
    (q: any) => q.ranges,
  );
  expect(ranges).toEqual([
    { start: 1, end: 5 },
    { start: 7, end: 9 },
  ]);
  expect(result.quotationValidation.metrics.verifiedQuotationCount).toBe(40);
  const html = renderToStaticMarkup(
    <RetrievedChunks
      sources={[{ ...sources[0], text }]}
      validation={result.quotationValidation}
    />,
  );
  expect(html.match(/<mark/g)).toHaveLength(2);
  expect(html).toContain("😀😀");
});
it("failed pre-dispatch snapshots stay unknown after JSON persistence and never appear as supplied context", async () => {
  let saved: any,
    dispatches = 0;
  const source = {
    ...sources[0],
    batch_id: "b",
    chunking_strategy: "Fixed Size",
  };
  const service = new RagService(
    { retrieve: async () => [source], checkCurrent: () => {} },
    async () => ({
      context: {
        assess: () => {
          throw Error("mock context failure");
        },
      },
      complete: () => {
        dispatches++;
      },
    }),
    undefined,
    {
      begin: () => "history",
      finish: (_id: any, body: any) => {
        saved = JSON.parse(JSON.stringify(body));
      },
    },
  );
  const result = await service.ask({
    question: "Cats?",
    enabled: true,
    strategy: "Fixed Size",
    retrievalMode: "vector",
    topK: 3,
    threshold: null,
    provider: "openai",
    model: "mock",
  });
  expect(result.status).toBe(502);
  expect(dispatches).toBe(0);
  expect(saved.sources[0].included_in_context).toBeNull();
  const record: HistoryRecord = {
    id: "failed",
    started_at: 1,
    status: "failed",
    request: { question: "Cats?", enabled: true },
    result: saved,
  };
  expect(historicalContext(record)).toEqual([]);
  expect(historicalInclusion(record)).toEqual({
    confirmed: 0,
    excluded: 0,
    unknown: 1,
    legacy: 0,
  });
  expect(
    renderToStaticMarkup(
      cloneElement(
        HistoryExecutionDetails({
          record,
          navigation: { tab: 4, focus: null },
        }),
        { disablePortal: true, transitionDuration: 0 },
      ),
    ),
  ).toContain("unknown inclusion");
});
it("legacy fallback applies per source only when inclusion metadata is absent", () => {
  const record: HistoryRecord = {
    id: "mixed",
    started_at: 1,
    status: "completed",
    request: { question: "Cats?", enabled: true },
    result: {
      sources: [
        { ...sources[0], chunk_id: "confirmed", included_in_context: true },
        { ...sources[0], chunk_id: "excluded", included_in_context: false },
        { ...sources[0], chunk_id: "unknown", included_in_context: null },
        { ...sources[0], chunk_id: "legacy" },
      ],
    },
  };
  expect(historicalContext(record).map((s) => s.chunk_id)).toEqual([
    "confirmed",
    "legacy",
  ]);
  expect(historicalInclusion(record)).toEqual({
    confirmed: 1,
    excluded: 1,
    unknown: 1,
    legacy: 1,
  });
});
