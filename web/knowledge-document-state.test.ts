import { expect, it } from "vitest";
import {
  emptyIndex,
  fileType,
  filterDocuments,
  lifecycle,
  pendingChunks,
  type IndexState,
} from "./knowledge-document-state";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
import type { ChunkBatch } from "../shared/knowledge-chunk-config";
const make = (
  id: string,
  file_name: string,
  file_type: DocumentRecord["file_type"],
  processing_status: DocumentRecord["processing_status"] = "Ready",
) =>
  ({
    document_id: id,
    file_name,
    file_type,
    processing_status,
  }) as DocumentRecord;
const directory = make("1", "Directory.TXT", "Text"),
  js = make("2", "directory.js", "Source code"),
  failed = make("3", "broken.pdf", "PDF", "Failed");
const docs = [directory, js, failed];
const batch = {
  active: 1,
  integrity: "Passed",
  status: "Pending Approval",
  document_id: "1",
  strategy: "Fixed Size",
  batch_id: "b",
} as ChunkBatch;
it("combines case-insensitive filename and derived file type filters", () => {
  expect(fileType(js)).toBe("JavaScript");
  expect(filterDocuments(docs, "DIRECTORY", "")).toEqual([directory, js]);
  expect(filterDocuments(docs, "DIRECTORY", "Plain Text")).toEqual([directory]);
  expect(filterDocuments(docs, "directory", "PDF")).toEqual([]);
});
it("counts each pending eligible document once, breaks down missing strategies, and isolates ingestion failures", () => {
  expect(pendingChunks(docs, [batch])).toEqual({
    count: 2,
    byStrategy: [1, 2],
    failed: 1,
  });
  expect(lifecycle(failed, "Fixed Size", [], emptyIndex).state).toBe("Failed");
});
it("requires a matching active verified batch for availability and distinguishes workflow stages", () => {
  const state = (batchList: ChunkBatch[], index: IndexState = emptyIndex) =>
    lifecycle(directory, "Fixed Size", batchList, index).state;
  expect(state([])).toBe("Not Chunked");
  expect(state([batch])).toBe("Chunked");
  const approved: ChunkBatch = { ...batch, status: "Approved" };
  expect(state([approved])).toBe("Approved");
  const job = {
    document_id: "1",
    batch_id: "b",
    strategy: batch.strategy,
    status: "",
    indexed_at: null,
    error: null,
  };
  for (const [status, expected] of [
    ["Generating Embeddings", "Indexing"],
    ["Partially Indexed", "Partially Indexed"],
    ["Outdated", "Outdated"],
    ["Failed", "Failed"],
  ])
    expect(
      state([approved], { eligible: [], jobs: [{ ...job, status }] }),
    ).toBe(expected);
  const valid = {
    eligible: [{ document_id: "1", batch_id: "b", strategy: batch.strategy }],
    jobs: [{ ...job, status: "Indexed" }],
  };
  expect(state([approved], valid)).toBe("Indexed");
  expect(state([batch], valid)).toBe("Outdated");
  expect(state([{ ...approved, batch_id: "new" }], valid)).toBe("Approved");
});
