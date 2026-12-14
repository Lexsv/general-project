import { ingestionConfig } from "./knowledge-ingestion.ts";
export const strategies = ["Fixed Size", "Structure-based"] as const;
export type Strategy = (typeof strategies)[number];
export interface ChunkSettings {
  maxInput: number;
  size: number;
  overlap: number;
  separators: string;
}
export const defaultOverlapPercentage = 15;
const size = 500;
const base = {
  maxInput: ingestionConfig.maxCharacters,
  size,
  overlap: (size * defaultOverlapPercentage) / 100,
};
export const separatorProfiles = [
  "Document-aware",
  "Paragraphs and sentences",
  "Words and characters",
] as const;
export const defaults: Record<Strategy, ChunkSettings> = {
  "Fixed Size": { ...base, separators: "" },
  "Structure-based": { ...base, separators: separatorProfiles[0] },
};
export const chunkRoute = "/api/knowledge/chunks";
export const chunkPageSize = 15;
export function settingsIssue(s: ChunkSettings, strategy?: Strategy) {
  if (
    !s ||
    !Number.isSafeInteger(s.maxInput) ||
    s.maxInput <= 0 ||
    s.maxInput > ingestionConfig.maxCharacters
  )
    return "Max input size must be a positive whole number within the ingestion limit.";
  if (!Number.isSafeInteger(s.size) || s.size <= 0 || s.size > s.maxInput)
    return "Chunk size must be positive and within the maximum input size.";
  if (!Number.isSafeInteger(s.overlap) || s.overlap < 0 || s.overlap >= s.size)
    return "Chunk overlap must be a non-negative whole number smaller than chunk size.";
  if (
    (strategy === "Fixed Size" && s.separators !== "") ||
    (strategy === "Structure-based" &&
      !separatorProfiles.some((p) => p === s.separators))
  )
    return "Select a supported separator profile.";
  return "";
}
export const structuralMetrics = [
  "Broken sentences",
  "Broken paragraphs",
  "Broken functions",
  "Broken code blocks",
  "Broken tables",
  "Broken lists",
] as const;
export const contextMetrics = [
  "Missing heading context",
  "Missing function signature",
  "Missing enclosing code context",
  "Missing table header",
  "Missing list introduction",
  "Partial sentence",
] as const;
export type QualityMetric =
  (typeof structuralMetrics)[number] | (typeof contextMetrics)[number];
export type BatchStatus =
  | "Generating"
  | "Analyzing"
  | "Validating"
  | "Pending Approval"
  | "Approved"
  | "Failed";
export interface QualityWarning {
  category: QualityMetric;
  explanation: string;
  confidence: "confirmed" | "heuristic";
  position: number;
  chunk_id: string;
}
export interface StoredChunk {
  chunk_id: string;
  batch_id: string;
  document_id: string;
  chunk_index: number;
  chunking_strategy: Strategy;
  source: string;
  title: string;
  file_name: string;
  section: string | null;
  start_offset: number;
  end_offset: number;
  character_count: number;
  actual_overlap: number;
  content_hash: string;
  page_references: number[];
  created_at: string;
  text: string;
  structural: QualityWarning[];
  context: QualityWarning[];
  duplicate_group: string | null;
}
export interface QualitySummary {
  count: number;
  min: number;
  max: number;
  total: number;
  structuralAffected: number;
  contextAffected: number;
  metrics: Partial<Record<QualityMetric, number>>;
  distribution: number[];
}
export interface ChunkBatch {
  batch_id: string;
  document_id: string;
  file_name: string;
  strategy: Strategy;
  settings: ChunkSettings;
  status: BatchStatus;
  active: number;
  created_at: string;
  completed_at: string | null;
  approved_at: string | null;
  source_hash: string;
  integrity: string | null;
  error: string | null;
  summary: QualitySummary | null;
  duplicates: number;
}
