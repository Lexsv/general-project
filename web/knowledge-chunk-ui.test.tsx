import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StoredComparison } from "./knowledge-stored-comparison";
import { StoredChunks, ChunkDetails } from "./knowledge-stored-chunks";
import { compareBatches } from "./knowledge-comparison-data";
import {
  defaults,
  strategies,
  type ChunkBatch,
  type StoredChunk,
} from "../shared/knowledge-chunk-config";
const batch: ChunkBatch = {
  batch_id: "batch",
  document_id: "doc",
  file_name: "retail.txt",
  strategy: "Fixed Size",
  settings: defaults["Fixed Size"],
  status: "Pending Approval",
  active: 1,
  created_at: "2026-11-30",
  completed_at: "2026-11-30",
  approved_at: null,
  source_hash: "source",
  integrity: "Passed",
  error: null,
  duplicates: 2,
  summary: {
    count: 3,
    min: 100,
    max: 500,
    total: 1100,
    structuralAffected: 2,
    contextAffected: 1,
    distribution: [1, 2, 0],
    metrics: { "Broken sentences": 2, "Partial sentence": 1 },
  },
};
describe("stored chunk views", () => {
  it("compares persisted batches by document, normalized hash and configuration; excludes unpublished attempts", () => {
    const other = {
      ...batch,
      batch_id: "other",
      strategy: strategies[1],
      settings: defaults["Structure-based"],
    };
    const data = compareBatches([
      batch,
      other,
      { ...batch, active: 0, summary: null },
    ]);
    expect(data.mismatchedSources).toBe(false);
    expect(data.differentSettings).toBe(false);
    expect(data.summaries[0]).toMatchObject({
      count: 3,
      avg: 366.7,
      duplicates: 2,
    });
    expect(
      compareBatches([batch, { ...other, source_hash: "changed" }])
        .mismatchedSources,
    ).toBe(true);
    expect(
      compareBatches([
        batch,
        { ...other, settings: { ...other.settings, size: 300 } },
      ]).differentSettings,
    ).toBe(true);
  });
  it("discloses unsupported and partial rule coverage alongside measured percentages", () => {
    const second = {
      ...batch,
      document_id: "other",
      summary: { ...batch.summary!, metrics: {} },
    };
    const html = renderToStaticMarkup(
      <StoredComparison batches={[batch, second]} />,
    );
    for (const text of [
      "1/2 documents assessed",
      "Unsupported",
      "66.7%",
      "33.3%",
      "strategies cover different documents",
      "500 characters",
    ])
      expect(html).toContain(text);
    expect(renderToStaticMarkup(<StoredComparison batches={[]} />)).toContain(
      "Generate a batch",
    );
  });
  it("exposes retries and genuine status without simulated outputs", () => {
    const html = renderToStaticMarkup(
      <StoredChunks
        batches={[
          {
            ...batch,
            active: 0,
            status: "Failed",
            error: "Stored failure",
            summary: null,
          },
        ]}
        approve={() => {}}
        retry={() => {}}
        busy={false}
        ready={1}
        revision=""
      />,
    );
    expect(html).toContain("Retry generation");
    expect(html).toContain("Stored failure");
    expect(html).not.toContain("faq-F1");
  });
  it("keeps the document selector available for a document without chunks", () => {
    const html = renderToStaticMarkup(<StoredChunks batches={[]} documents={[]} inspectedDocument="all" onInspectDocument={() => {}} approve={() => {}} retry={() => {}} busy={false} ready={1} revision="" />);
    expect(html).toContain("Inspect batch");
    expect(html).toContain("Not generated");
  });
  it("renders full source, position convention, separate warnings and exact duplicate group", () => {
    const c: StoredChunk = {
      chunk_id: "c",
      batch_id: "b",
      document_id: "d",
      chunk_index: 0,
      chunking_strategy: "Fixed Size",
      source: "Local upload",
      title: "s",
      file_name: "s.ts",
      section: null,
      start_offset: 0,
      end_offset: 4,
      character_count: 4,
      actual_overlap: 0,
      content_hash: "hash",
      page_references: [],
      created_at: "2026-11-30",
      text: "<x>🌿",
      structural: [
        {
          category: "Broken functions",
          explanation: "Method fragment",
          position: 4,
          chunk_id: "c",
          confidence: "heuristic",
        },
      ],
      context: [],
      duplicate_group: "Fixed Size:hash",
    };
    const html = renderToStaticMarkup(<ChunkDetails chunk={c} />);
    for (const detail of [
      "&lt;x&gt;🌿",
      "[0, 4)",
      "Unavailable",
      "Method fragment",
      "heuristic",
      "Structural warnings",
      "Context warnings",
      "Exact duplicate group",
    ])
      expect(html).toContain(detail);
    expect(html).not.toContain("<textarea");
  });
});
