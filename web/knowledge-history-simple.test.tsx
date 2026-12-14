import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  HistoryTable,
  executionNumber,
  historyPageUrl,
  type HistoryRecord,
} from "./knowledge-query-history-view";

const record: HistoryRecord = {
  id: "one",
  started_at: 1700000000000,
  status: "completed",
  request: { question: "A long question", enabled: true },
  result: { answer: "First paragraph\n\n**Bold answer**" },
};
describe("compact query history", () => {
  it("renders six columns, single-line truncation and independent accessible RAG states", () => {
    const other: HistoryRecord = {
      ...record,
      id: "two",
      request: { question: "Direct question", enabled: false },
    };
    const html = renderToStaticMarkup(
      <HistoryTable
        rows={[record, other]}
        offset={20}
        expanded={null}
        onToggle={() => {}}
      />,
    );
    const head = html.match(/<thead[\s\S]*?<\/thead>/)?.[0] ?? "";
    expect((head.match(/<th\b/g) ?? []).length).toBe(6);
    for (const label of [
      "Number",
      "Question",
      "Answer",
      "Retrieval Mode",
      "RAG",
      "Details",
    ])
      expect(head).toContain(label);
    expect(html).toContain("RAG enabled");
    expect(html).toContain("RAG disabled");
    expect(html).toContain("Toggle answer for request 21");
    expect(html).toContain("text-overflow:ellipsis");
    expect(html).toContain("background-color:transparent");
    expect(html).toContain("visibility:hidden");
    expect(html).not.toContain("Request details");
  });
  it("separates retrieval modes from RAG indicators, including legacy and disabled records", () => {
    const rows: HistoryRecord[] = [
      {
        ...record,
        id: "vector",
        request: { ...record.request, retrievalMode: "vector" },
      },
      {
        ...record,
        id: "lexical",
        request: { ...record.request, retrievalMode: "lexical" },
      },
      {
        ...record,
        id: "hybrid",
        request: { ...record.request, retrievalMode: "hybrid" },
      },
      { ...record, id: "legacy" },
      {
        ...record,
        id: "disabled",
        request: { ...record.request, enabled: false, retrievalMode: "hybrid" },
      },
    ];
    const html = renderToStaticMarkup(
      <HistoryTable
        rows={rows}
        offset={0}
        expanded={null}
        onToggle={() => {}}
      />,
    );
    const body = html.match(/<tbody[\s\S]*?<\/tbody>/)![0];
    const rendered = body.match(/<tr\b[\s\S]*?<\/tr>/g)!;
    const modes = ["Vector", "Lexical", "Hybrid", "Vector", "—"];
    rendered.forEach((row, i) => {
      const cells = row.match(/<td\b[\s\S]*?<\/td>/g)!;
      expect(cells).toHaveLength(6);
      expect(cells[3]).toContain(modes[i]);
      expect(cells[4]).toContain(i === 4 ? "RAG disabled" : "RAG enabled");
      expect(cells[4]).not.toMatch(/Vector|Lexical|Hybrid/);
    });
    expect(html.indexOf("Retrieval Mode")).toBeLessThan(html.indexOf(">RAG<"));
  });
  it("renders the complete markdown answer only for the expanded row", () => {
    const html = renderToStaticMarkup(
      <HistoryTable
        rows={[record]}
        offset={0}
        expanded="one"
        onToggle={vi.fn()}
      />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("First paragraph");
    expect(html).toContain("<strong>Bold answer</strong>");
    expect((html.match(/<tr\b/g) ?? []).length).toBe(2);
    expect(html).not.toContain("colSpan=");
    expect(html).not.toContain("Configuration execution metrics");
    expect(html).not.toContain(">JSON<");
    expect(html).toContain("Execution details for request 1");
  });
  it("uses bounded chronological pagination", () => {
    expect(executionNumber(20, 0)).toBe(21);
    expect(historyPageUrl(20)).toContain(
      "offset=20&sort=timestamp&direction=asc",
    );
  });
});
