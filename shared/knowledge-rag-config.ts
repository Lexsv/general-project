import type { ApiParameter } from "./api-parameters";
import type { Strategy } from "./knowledge-chunk-config.ts";
export const ragRoute = "/api/knowledge/answer";
export type RetrievalMode = "vector" | "lexical" | "hybrid";
export const isHybridRequest = (request: RetrievalRequest) =>
  request.enabled && request.retrievalMode === "hybrid";
type RetrievalRequest = { enabled: boolean; retrievalMode?: string | null };
export const isLexicalRequest = (request: RetrievalRequest) =>
  request.enabled && request.retrievalMode === "lexical";
export const retrievalModeLabel = (request: RetrievalRequest) =>
  !request.enabled
    ? "Without RAG"
    : isHybridRequest(request)
      ? "Hybrid Search"
      : isLexicalRequest(request)
        ? "Lexical Search"
        : "Vector Search";
export const bm25Label = (score: number | null | undefined) =>
  typeof score === "number" && Number.isFinite(score)
    ? score.toPrecision(6)
    : "Unavailable";
export const ragConfig = {
  enabled: true,
  retrievalMode: "vector" as RetrievalMode,
  strategy: "Structure-based" as Strategy,
  topK: 5,
  vectorTopK: 3,
  lexicalTopK: 3,
  finalTopK: 5,
  threshold: null as number | null,
  maxTopK: 20,
  maxQuestionCharacters: 8000,
  maxOutputTokens: 768,
};
export interface QueryAnalysisSnapshot {
  enabled: boolean;
  status:
    "disabled" | "pending" | "not_started" | "running" | "succeeded" | "failed";
  originalQuestion: string;
  provider: string | null;
  model: string | null;
  returnedModel?: string | null;
  analysis: {
    topic: string;
    keywords: string[];
    semantic_query: string;
  } | null;
  retrievalInputs: { vector: string | null; lexical: string | null } | null;
  request: {
    provider: string;
    model: string;
    body: unknown;
    representation?: string;
  } | null;
  response: {
    provider: string;
    model: string;
    body: unknown;
    status?: number;
    representation?: string;
  } | null;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    cost: number | null;
    currency: string | null;
    costSource: string | null;
    reportingSource: string | null;
  } | null;
  durationMs: number | null;
  error: string | null;
}
export interface RagQuestion {
  parameters?: ApiParameter[];
  queryAnalysis?: boolean;
  executionId?: string;
  retrievalMode?: RetrievalMode;
  vectorTopK?: number;
  lexicalTopK?: number;
  finalTopK?: number;
  documentIds?: string[] | null;
  question: string;
  enabled: boolean;
  strategy: Strategy;
  topK: number;
  threshold: number | null;
  provider: string;
  model: string;
}
export interface RagSource {
  search_source?: RetrievalMode;
  bm25_score?: number | null;
  vector_rank?: number | null;
  cosine_similarity?: number | null;
  lexical_rank?: number | null;
  rrf_score?: number;
  final_rank?: number;
  selected?: boolean;
  included_in_context?: boolean | null;
  rank?: number;
  ref: string;
  chunk_id: string;
  document_id: string;
  batch_id: string;
  source: string;
  title: string;
  file_name: string;
  section: string | null;
  page_references: number[];
  text: string;
  score: number;
  chunking_strategy: Strategy;
}
export type HybridCandidate = Omit<RagSource, "ref"> & { ref?: string };
export interface HybridDiagnostics {
  vectorTopK: number;
  lexicalTopK: number;
  finalTopK: number;
  outcomes: Record<
    "vector" | "lexical",
    { status: "success" | "empty" | "failed"; candidateCount: number | null }
  >;
  uniqueMergedCount: number;
  candidates: HybridCandidate[];
  degraded: boolean;
  warning: string | null;
}
export interface RagStats {
  conversationUsage?:{inputTokens:number|null;outputTokens:number|null;totalTokens:number|null;cost:number|null};
  queryAnalysisEnabled?: boolean;
  analysis?: Pick<
    QueryAnalysisSnapshot,
    "provider" | "model" | "returnedModel" | "status" | "usage" | "durationMs"
  >;
  citedSourceCount?: number;
  totalQuotationCount?: number;
  verifiedQuotationCount?: number;
  unverifiedQuotationCount?: number;
  unverifiedQuotationPercentage?: number | null;
  contextIncluded?: number | null;
  rawCandidateCount?: number | null;
  rawCandidates?: Array<{
    chunk_id: string;
    rank?: number;
    score?: number;
    search_source?: RetrievalMode;
    accepted?: boolean | null;
    included_in_context?: boolean | null;
  }> | null;
  answerTotalTokens?: number | null;
  llmInputTokens?: number | null;
  llmOutputTokens?: number | null;
  totalLlmTokens?: number | null;
  tokenUsageSource?: string | null;
  embeddingTokenSource?: string | null;
  currency?: string | null;
  hybrid?: HybridDiagnostics;
  retrievalMode?: RetrievalMode | null;
  selectedDocuments?: { id: string; file_name: string }[];
  selectedCount?: number;
  eligibleDocuments?: number | null;
  distinctSources?: number;
  selectionMode?: "off" | "all" | "selected";
  topK?: number | null;
  threshold?: number | null;
  enabled: boolean;
  strategy: Strategy | null;
  provider: string;
  model: string;
  returnedModel: string | null;
  embeddingModel: string | null;
  collection: string | null;
  retrieved: number;
  embeddingTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  embeddingMs: number | null;
  retrievalMs: number | null;
  llmMs: number | null;
  totalMs: number;
  embeddingCost: number | null;
  llmCost: number | null;
  totalCost: number | null;
}
export interface QuotationValidation {
  version: 1;
  outcome: "answer" | "insufficient_evidence";
  confirmed: {
    index: number;
    ref: string;
    text: string;
    chunk_id: string;
    document_id: string;
    file_name: string;
    title: string | null;
    section: string | null;
    ranges: { start: number; end: number }[];
  }[];
  unconfirmed: {
    index: number;
    ref: string | null;
    text: string | null;
    reason: string;
  }[];
  invalidReferences: string[];
  unverifiedReferences?: {
    ref: string;
    reason: "unknown_source" | "no_verified_quotation";
  }[];
  metrics: {
    citedSourceCount: number;
    totalQuotationCount: number;
    verifiedQuotationCount: number;
    unverifiedQuotationCount: number;
    unverifiedQuotationPercentage: number | null;
  };
}
export interface RagResult {
  withheld?: boolean;
  queryAnalysis?: QueryAnalysisSnapshot | null;
  stage?: string;
  historyId?: string;
  quotationValidation?: QuotationValidation | null;
  citationWarning?: string | null;
  warning?: string | null;
  historyWarning?: string;
  answer?: string;
  error?: string;
  insufficient?: boolean;
  detail?: string;
  sources: RagSource[];
  stats?: RagStats;
}
