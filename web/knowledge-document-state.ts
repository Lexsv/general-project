import {
  strategies,
  type ChunkBatch,
  type Strategy,
} from "../shared/knowledge-chunk-config";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
export type IndexState = {
  sync?: { pending: number; failed: number | null; synchronized?: boolean; last_reconciled_at?: number | null };
  eligible: { document_id: string; batch_id: string; strategy: Strategy }[];
  jobs: {
    document_id: string;
    batch_id: string;
    strategy: Strategy;
    status: string;
    indexed_at: string | null;
    error: string | null;
    model?: string;
    verified?: number;
    collection?: string;
    dimensions?: number;
    tokens?: number | null;
    cost?: number | null;
    duration_ms?: number | null;
  }[];
};
export const emptyIndex: IndexState = { eligible: [], jobs: [] };
export function lexicalAvailable(d: DocumentRecord, strategy: Strategy, batches: ChunkBatch[]) {
  return d.processing_status === "Ready" && batches.some(b => b.document_id === d.document_id && b.strategy === strategy && b.active && b.integrity === "Passed" && b.status === "Approved");
}
export const indexing = (status: string) =>
  [
    "Ready for Indexing",
    "Generating Embeddings",
    "Uploading Vectors",
    "Verifying Index",
  ].includes(status);
export function lifecycle(
  d: DocumentRecord,
  s: Strategy,
  batches: ChunkBatch[],
  index: IndexState,
) {
  const history = batches.filter(
    (b) => b.document_id === d.document_id && b.strategy === s,
  );
  const batch = history.find((b) => b.active && b.integrity === "Passed");
  const job = index.jobs.find((j) => j.batch_id === batch?.batch_id);
  const retired = index.jobs.find(
    (j) =>
      j.document_id === d.document_id &&
      j.strategy === s &&
      j.status === "Outdated",
  );
  const available =
    d.processing_status === "Ready" &&
    batch?.status === "Approved" &&
    index.eligible.some(
      (b) =>
        b.document_id === d.document_id &&
        b.strategy === s &&
        b.batch_id === batch?.batch_id,
    );
  const stage = history[0]?.status;
  const generating = ["Generating", "Analyzing", "Validating"].includes(
    stage ?? "",
  );
  let state = "Not Chunked";
  if (available) state = "Indexed";
  else if (d.processing_status === "Failed") state = "Failed";
  else if (job && indexing(job.status)) state = "Indexing";
  else if (
    job &&
    ["Partially Indexed", "Failed", "Outdated"].includes(job.status)
  )
    state = job.status;
  else if (job?.status === "Indexed" || retired) state = "Outdated";
  else if (batch) state = batch.status === "Approved" ? "Approved" : "Chunked";
  else if (stage === "Failed") state = "Failed";
  else if (generating) state = stage;
  return {
    state,
    batch,
    job,
    available: !!available,
    missing: d.processing_status === "Ready" && !batch && !generating,
    stage,
    lastIndexedAt:
      index.jobs
        .filter(
          (j) =>
            j.document_id === d.document_id && j.strategy === s && j.indexed_at,
        )
        .map((j) => j.indexed_at!)
        .sort()
        .at(-1) ?? null,
    error: history[0]?.error || job?.error || d.error,
  };
}
export function pendingChunks(docs: DocumentRecord[], batches: ChunkBatch[]) {
  const missing = (d: DocumentRecord, s: Strategy) =>
    lifecycle(d, s, batches, emptyIndex).missing;
  return {
    count: docs.filter((d) => strategies.some((s) => missing(d, s))).length,
    byStrategy: strategies.map((s) => docs.filter((d) => missing(d, s)).length),
    failed: docs.filter((d) => d.processing_status === "Failed").length,
  };
}
export function fileType(d: DocumentRecord) {
  if (d.file_type === "Text") return "Plain Text";
  if (d.file_type !== "Source code") return d.file_type;
  const ext = d.file_name.split(".").pop()?.toLowerCase() ?? "";
  const kinds: Record<string, string> = {
    js: "JavaScript",
    jsx: "JavaScript",
    mjs: "JavaScript",
    cjs: "JavaScript",
    ts: "TypeScript",
    tsx: "TypeScript",
    mts: "TypeScript",
    cts: "TypeScript",
    py: "Python",
    java: "Java",
    kt: "Kotlin",
    kts: "Kotlin",
    cpp: "C++",
    hpp: "C++",
    rs: "Rust",
    rb: "Ruby",
    sh: "Shell",
  };
  return kinds[ext] ?? ext.toUpperCase();
}
export const filterDocuments = (
  docs: DocumentRecord[],
  query: string,
  type: string,
) =>
  docs.filter(
    (d) =>
      d.file_name.toLowerCase().includes(query.trim().toLowerCase()) &&
      (!type || fileType(d) === type),
  );
