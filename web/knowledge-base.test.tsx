import {
  mockAnswer,
  mockChunks,
  seedChunks,
  seedDocuments,
} from "./test-fixtures/knowledge-base";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { KnowledgeBaseWorkspace } from "./knowledge-base-workspace";
import { chatViews, WorkspaceViewTabs } from "./labs-navigation";
import { DocumentPreviewContent } from "./knowledge-base-documents";
import type { DocumentDetail } from "../shared/knowledge-ingestion";
import { KnowledgeAnswer } from "./knowledge-base-answer";
import { ChunkList, DocumentScope } from "./knowledge-base-chunks";
import { StrategyComparison } from "./knowledge-base-comparison";
import { createProviderRegistry } from "../shared/provider-registry";
import {
  charCount,
  comparison,
  defaults,
  fileKind,
  settingsIssue,
  strategies,
} from "./knowledge-base-data";

describe("Knowledge Base ingestion workspace and isolated Phase 2 fixtures", () => {
  it("offers one Chat navigation with matching workspace panels and an empty persistent collection", () => {
    const navigation = renderToStaticMarkup(
      <WorkspaceViewTabs scope="chat" label="Chat views" views={chatViews} value="documents" change={() => {}} />,
    );
    expect(Array.from(navigation.matchAll(/role="tab"[^>]*>([^<]+)</g), match => match[1]))
      .toEqual(["Conversations", "Q&amp;A", "Docs", "Chunks", "Statistics", "RAG 3D"]);
    const html = renderToStaticMarkup(
      <KnowledgeBaseWorkspace
        registry={createProviderRegistry()}
        defaultModel="gpt-5.6-terra" view="documents"
      />,
    );
    for (const tab of ["questions", "documents", "chunks", "statistics", "explorer"]) {
      expect(navigation).toContain(`aria-controls="chat-panel-${tab}"`);
      expect(html).toContain(`id="chat-panel-${tab}" aria-labelledby="chat-tab-${tab}"`);
    }
    expect(html).not.toContain('id="chat-panel-knowledge"');
    expect(html).not.toContain('aria-label="Knowledge Base views"');
    expect(html).toContain("Upload documents");
    expect(html).toContain("No documents.");
    expect(html).not.toContain("Northline Retail");
  });
  it.each([
    "README",
    "guide.md",
    "notes.txt",
    "policy.PDF",
    "helper.ts",
    "example.py",
  ])("recognizes %s from metadata", (file) =>
    expect(fileKind(file)).toBeTruthy(),
  );
  it("rejects unrelated files", () =>
    expect(fileKind("archive.zip")).toBeUndefined());
  it.each([
    { size: 0 },
    { maxInput: 0 },
    { overlap: -1 },
    { size: 32, overlap: 32 },
    { maxInput: 20, size: 32 },
    { size: 2.5 },
    { size: NaN },
  ])("validates character limits %o", (change) => {
    expect(
      settingsIssue({ ...defaults["Fixed Size"], ...change }),
    ).toBeTruthy();
  });
  it("copies the selected settings into generated chunks and counts actual characters", () => {
    const settings = { ...defaults["Fixed Size"], overlap: 0 };
    const batch = mockChunks(seedDocuments[0], "Fixed Size", settings);
    settings.overlap = 9;
    expect(
      batch.every(
        (c) =>
          !c.approved &&
          c.docId === seedDocuments[0].id &&
          c.settings.overlap === 0,
      ),
    ).toBe(true);
    expect(charCount("A🌿B")).toBe(3);
    expect(settingsIssue({ ...settings, size: 10, maxInput: 10 })).toBe("");
    expect(
      mockChunks({ ...seedDocuments[0], bytes: 0 }, "Structure-based"),
    ).toEqual([]);
  });
  it("has unique chunk IDs, exact per-strategy distribution and warning totals", () => {
    expect(new Set(seedChunks.map((c) => c.id)).size).toBe(seedChunks.length);
    for (const strategy of strategies) {
      const batch = seedChunks.filter((c) => c.strategy === strategy);
      const stats = comparison(batch),
        sizes = batch.map((c) => charCount(c.text));
      expect(stats.avg).toBe(
        Math.round(sizes.reduce((a, b) => a + b, 0) / batch.length),
      );
      expect([stats.min, stats.max]).toEqual([
        Math.min(...sizes),
        Math.max(...sizes),
      ]);
      expect(stats.violations).toBe(batch.flatMap((c) => c.structural).length);
      expect(stats.missing).toBe(batch.filter((c) => c.context.length).length);
      expect(stats.distribution.reduce((a, b) => a + b)).toBe(batch.length);
    }
    expect(comparison([])).toMatchObject({ count: 0, min: 0, max: 0, avg: 0 });
    expect(renderToStaticMarkup(<StrategyComparison chunks={[]} />)).toContain(
      'aria-label="Detailed comparison"',
    );
  });
  it("limits ranked results to a matching document in the selected index", () => {
    const query = "What is the return window?",
      result = mockAnswer(query, "Fixed Size", 1, seedChunks);
    expect(result.answer).toContain("30 days");
    expect(result.hits?.map((h) => h.chunk.id)).toEqual(["faq-F1"]);
    expect(
      mockAnswer(query, "Structure-based", 3, seedChunks).hits?.[0].chunk.id,
    ).toBe("faq-S1");
    expect(
      mockAnswer(
        query,
        "Fixed Size",
        1,
        seedChunks.filter((c) => c.docId !== "faq"),
      ).error,
    ).toBeTruthy();
    expect(
      mockAnswer("Unmapped question", "Fixed Size", 1, seedChunks).error,
    ).toBeTruthy();
    expect(
      mockAnswer("locations", "Fixed Size", 1, seedChunks).answer,
    ).not.toContain("Cedar");
  });
  it("makes added documents available by name only after their mock batch exists", () => {
    const doc = { ...seedDocuments[0], id: "upload", name: "notes.txt" };
    const ask = (chunks: typeof seedChunks) =>
      mockAnswer("Show notes.txt", "Structure-based", 3, chunks, [doc]);
    expect(ask([]).error).toContain("Generate mock chunks");
    const batch = mockChunks(doc, "Structure-based");
    expect(ask(batch).hits?.[0].chunk.docId).toBe(doc.id);
    expect(ask(batch).answer).toBe(batch[0].text);
  });

  it("shows per-chunk validation and approval metadata, and an empty state", () => {
    const render = (chunks: typeof seedChunks) =>
      renderToStaticMarkup(
        <ChunkList chunks={chunks} docs={seedDocuments} approve={() => {}} />,
      );
    expect(render([])).toContain("No chunks for this selection");
    const html = render([{ ...seedChunks[0], approved: true }]);
    expect(html).toContain("Table split");
    expect(html).toContain("1 of 1 approved");
    expect(html).toContain(seedChunks[0].id);
  });
});

const stored: DocumentDetail = {
  document_id: "sample",
  source: "Local upload",
  title: "handover.pdf",
  file_name: "handover.pdf",
  file_type: "PDF",
  mime_type: "application/pdf",
  file_size: 512,
  content_hash: "a".repeat(64),
  created_at: "2026-11-30T12:00:00Z",
  processed_at: "2026-11-30T12:00:01Z",
  page_count: 2,
  extracted_character_count: 12,
  normalized_character_count: 11,
  processing_status: "Ready",
  validation: "Passed with warnings",
  warnings: ["Review layout"],
  error: null,
  encoding: "PDF text layer",
  extracted_text: "first\r\n\f<xx>",
  normalized_text: "first\n\f<xx>",
  structure: {
    sections: [],
    pages: [
      { page: 1, start: 0, end: 6 },
      { page: 2, start: 7, end: 11 },
    ],
  },
};
describe("stored documents across Knowledge Base views", () => {
  it.each(["Extracted text", "Normalized text"])(
    "renders %s as escaped read-only text with page labels and its own count",
    (view) => {
      const html = renderToStaticMarkup(
        <DocumentPreviewContent
          detail={stored}
          view={view}
          setView={() => {}}
        />,
      );
      expect(html).toContain("<pre");
      expect(html).not.toContain("<textarea");
      expect(html).toContain("&lt;xx&gt;");
      expect(html).toContain("Page 2");
      expect(html).toContain("Review layout");
      expect(html).toContain(
        (view === "Normalized text" ? "11" : "12") + " characters · read-only",
      );
    },
  );
  it("reports persisted metadata and preflight", () => {
    const html = renderToStaticMarkup(
      <DocumentPreviewContent
        detail={stored}
        view="Metadata"
        setView={() => {}}
      />,
    );
    for (const value of [
      "handover.pdf",
      stored.content_hash,
      "Ready",
      "Passed with warnings",
    ])
      expect(html).toContain(value);
  });
  it("uses the real collection in selection and offers a stateless answer form", () => {
    const scope = renderToStaticMarkup(
      <DocumentScope
        docs={[stored]}
        id={stored.document_id}
        select={() => {}}
      />,
    );
    expect(scope).toContain(stored.file_name);
    expect(scope).not.toContain("store_locations.md");
    const answer = renderToStaticMarkup(
      <KnowledgeAnswer registry={createProviderRegistry()} docs={[stored]} defaultModel="Test model" />,
    );
    expect(answer).toContain("1 total");
    expect(answer).toContain("Enable RAG");
    expect(answer).not.toContain("faq-F1");
  });
});
