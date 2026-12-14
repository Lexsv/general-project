import { llmUsage } from "../shared/knowledge-llm-usage";
import { RetrievedChunks } from "./knowledge-retrieved-chunks";
import { SnapshotJson } from "./knowledge-snapshot-json";
export { SnapshotJson } from "./knowledge-snapshot-json";
import { QueryAnalysisDetails } from "./knowledge-query-analysis-details";
import { ExecutionTable } from "./knowledge-execution-table";
import {
  Alert,
  Box,
  Button,
  Card,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Tabs,
  Tab,
  Stack,
  Typography,
} from "@mui/material";
import {
  retrievalModeLabel,
  type HybridCandidate,
  type RagQuestion,
  type RagStats,
  type RetrievalMode,
  type QuotationValidation,
  type QueryAnalysisSnapshot,
} from "../shared/knowledge-rag-config";

export type HistoryCandidate = Partial<HybridCandidate> & {
  chunk_id: string;
  accepted?: boolean | null;
  rejection_reason?: string | null;
};
export type ProviderSnapshot = {
  provider: string;
  model: string;
  body: unknown;
  status?: number;
  representation?: string;
};
export type HistoryRecord = {
  id: string;
  started_at: number;
  finished_at?: number | null;
  status: string;
  request: Omit<Partial<RagQuestion>, "retrievalMode" | "strategy"> & {
    question: string;
    enabled: boolean;
    retrievalMode?: RetrievalMode | null;
    strategy?: RagQuestion["strategy"] | null;
  };
  result?: null | {
    insufficient?:boolean;
    withheld?: boolean;
    conversation?:{originalQuestion?:string;standaloneQuestion?:string;retrievalInputs?:{vector:string|null;lexical:string|null};retrievalRequired?:boolean;memory?:unknown;reconstruction?:{status?:string;provider?:string;model?:string;usage?:unknown;durationMs?:number;request?:unknown;response?:unknown}};
    queryAnalysis?: QueryAnalysisSnapshot | null;
    quotationValidation?: QuotationValidation | null;
    citationWarning?: string | null;
    modelResponse?: string | null;
    answer?: string | null;
    error?: string | null;
    warning?: string | null;
    detail?: string | null;
    providerRequest?: ProviderSnapshot | null;
    providerResponse?: ProviderSnapshot | null;
    candidates?: HistoryCandidate[] | null;
    sources?: HistoryCandidate[];
    stats?: Partial<RagStats> & {
      contextIncluded?: number | null;
      rawCandidateCount?: number | null;
      rawCandidates?: HistoryCandidate[] | null;
      totalLlmTokens?: number | null;
      tokenUsageSource?: string | null;
      embeddingTokenSource?: string | null;
      providerCost?: number | null;
      providerCostEstimated?: boolean | null;
      currency?: string | null;
    };
  };
};
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString(undefined, { maximumFractionDigits: 8 })
    : "Unavailable";
export function historicalCandidates(
  record: HistoryRecord,
): HistoryCandidate[] {
  const result = record.result;
  if (result?.candidates) return result.candidates;
  if (result?.stats?.hybrid) return result.stats.hybrid.candidates;
  const sources = new Map(result?.sources?.map((s) => [s.chunk_id, s]) ?? []);
  const raw = result?.stats?.rawCandidates;
  return raw?.length
    ? raw.map((candidate) => ({
        ...sources.get(candidate.chunk_id),
        ...candidate,
      }))
    : (result?.sources ?? []);
}
export function HistoryExecutionDetails({
  record,
  navigation,
  onNavigate,
  onClose,
  detailsExtra,
  compactChunks = true,
}: {
  record: HistoryRecord;
  detailsExtra?: import("react").ReactNode;
  compactChunks?:boolean;
  navigation?: HistoryNavigation | null;
  onNavigate?: (tab: number, ref?: string) => void;
  onClose?: () => void;
}) {
  const current = navigation ?? null;
  const navigate = (tab: number, ref?: string) => onNavigate?.(tab, ref);
  const close = () => onClose?.();
  const { request: q, result: r } = record,
    s = r?.stats,
    mode = q.retrievalMode ?? "vector";
  const warning = r?.warning ?? s?.hybrid?.warning;
  const tokens = llmUsage(s, r?.queryAnalysis);
  const total = tokens.answerTotalTokens;
  const configuration: { label: string; value: string; note?: string }[] = [
    { label: "Provider", value: q.provider ?? "Unavailable" },
    { label: "Model", value: q.model ?? "Unavailable" },
    { label: "Retrieval mode", value: retrievalModeLabel(q) },
    {
      label: "Chunking strategy",
      value: q.enabled ? (q.strategy ?? "Unavailable") : "—",
    },
    ...(q.enabled
      ? mode === "hybrid"
        ? [
            { label: "Vector Top K", value: number(q.vectorTopK) },
            { label: "Lexical Top K", value: number(q.lexicalTopK) },
            { label: "Final Top K", value: number(q.finalTopK) },
          ]
        : [
            {
              label: mode === "lexical" ? "Lexical Top K" : "Vector Top K",
              value: number(q.topK),
            },
          ]
      : []),
    ...(q.enabled && mode !== "lexical"
      ? [
          {
            label: "Similarity threshold",
            value:
              q.threshold === undefined
                ? "Unavailable"
                : q.threshold === null
                  ? "Disabled"
                  : number(q.threshold),
          },
        ]
      : []),
  ];
  configuration.push({
    label: "Query Analysis",
    value:
      q.queryAnalysis === undefined
        ? "Unavailable"
        : q.queryAnalysis
          ? "Enabled"
          : "Disabled",
  });
  if (r?.queryAnalysis?.enabled)
    configuration.push(
      {
        label: "Analysis provider",
        value: r.queryAnalysis.provider ?? "Unavailable",
      },
      {
        label: "Analysis model",
        value: r.queryAnalysis.model ?? "Unavailable",
        note: r.queryAnalysis.returnedModel
          ? `Returned model: ${r.queryAnalysis.returnedModel}`
          : undefined,
      },
    );
  const usage = [
    {
      label: r?.queryAnalysis?.enabled
        ? "Conversational input tokens"
        : "Input tokens",
      value: number(s?.inputTokens),
    },
    {
      label: r?.queryAnalysis?.enabled
        ? "Conversational output tokens"
        : "Output tokens",
      value: number(s?.outputTokens),
    },
    {
      label: r?.queryAnalysis?.enabled
        ? "Total conversational tokens"
        : "Total tokens",
      value: number(total),
    },
    { label: "Query embedding tokens", value: number(s?.embeddingTokens) },
    {
      label: "Usage reporting source",
      value:
        s?.tokenUsageSource ??
        (s?.inputTokens != null ||
        s?.outputTokens != null ||
        s?.answerTotalTokens != null
          ? "provider-reported"
          : "Unavailable"),
      note: s?.embeddingTokenSource
        ? `Query embedding: ${s.embeddingTokenSource}`
        : undefined,
    },
  ];
  if (r?.queryAnalysis?.enabled)
    usage.push(
      {
        label: "Analysis input tokens",
        value: number(r.queryAnalysis.usage?.inputTokens),
      },
      {
        label: "Analysis output tokens",
        value: number(r.queryAnalysis.usage?.outputTokens),
      },
      {
        label: "Analysis total tokens",
        value: number(r.queryAnalysis.usage?.totalTokens),
        note: r.queryAnalysis.usage?.reportingSource ?? undefined,
      },
    );
  if (r?.queryAnalysis?.enabled)
    usage.push(
      {
        label: "Overall LLM input tokens",
        value: number(tokens.llmInputTokens),
      },
      {
        label: "Overall LLM output tokens",
        value: number(tokens.llmOutputTokens),
      },
      { label: "Overall LLM tokens", value: number(tokens.totalLlmTokens) },
    );
  const validation = r?.quotationValidation;
  const inclusion = historicalInclusion(record);
  const performance = [
    {
      label: "Execution duration",
      value: s?.totalMs == null ? "Unavailable" : `${number(s.totalMs)} ms`,
    },
    {
      label:
        s?.totalCost != null
          ? "Estimated cost"
          : s?.providerCost != null && s.providerCostEstimated === false
            ? "Reported cost"
            : s?.providerCost != null && s.providerCostEstimated == null
              ? "Cost"
              : "Estimated cost",
      value:
        s?.totalCost != null
          ? `${number(s.totalCost)} ${s.currency ?? "USD"}`
          : number(s?.providerCost),
      note:
        s?.totalCost != null && s?.providerCost != null
          ? `${s.providerCostEstimated === true ? "Estimated" : s.providerCostEstimated === false ? "Reported" : "Recorded"} provider cost: ${number(s.providerCost)}`
          : undefined,
    },
    {
      label: "Retrieved candidate count",
      value: number(
        s?.hybrid?.uniqueMergedCount ??
          s?.rawCandidateCount ??
          s?.retrieved ??
          (r?.candidates ? historicalCandidates(record).length : null),
      ),
    },
    { label: "Final context chunk count", value: number(s?.contextIncluded) },
    ...quotationMetricRows(validation),
  ];
  if (r?.queryAnalysis?.enabled)
    performance.push(
      {
        label: "Analysis duration",
        value:
          r.queryAnalysis.durationMs == null
            ? "Unavailable"
            : `${number(r.queryAnalysis.durationMs)} ms`,
      },
      {
        label: "Analysis cost",
        value:
          r.queryAnalysis.usage?.cost == null
            ? "Unavailable"
            : `${number(r.queryAnalysis.usage.cost)} ${r.queryAnalysis.usage.currency ?? ""}`,
        note: r.queryAnalysis.usage?.costSource ?? undefined,
      },
    );
  if(s?.conversationUsage)usage.push({label:"All chat stages — input tokens",value:number(s.conversationUsage.inputTokens)},{label:"All chat stages — output tokens",value:number(s.conversationUsage.outputTokens)},{label:"All chat stages — total tokens",value:number(s.conversationUsage.totalTokens)});
  return (
    <Dialog
      open={!!current}
      aria-labelledby={`execution-title-${record.id}`}
      onClose={close}
      maxWidth={false}
      fullWidth
      PaperProps={{
        sx: { width: "90vw", maxWidth: "90vw", height: "85vh", m: 1 },
      }}
    >
      <DialogTitle id={`execution-title-${record.id}`}>
        Execution details
      </DialogTitle>
      <Tabs
        value={current?.tab ?? 0}
        onChange={(_, tab) => navigate(tab)}
        aria-label="Execution details tabs"
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
      >
        <Tab
          id={`details-${record.id}`}
          aria-controls={`snapshot-${record.id}`}
          label="Details"
        />
        <Tab
          id={`analysis-${record.id}`}
          aria-controls={`snapshot-${record.id}`}
          label="Query Analysis"
        />
        <Tab
          id={`request-${record.id}`}
          aria-controls={`snapshot-${record.id}`}
          label="Request"
        />
        <Tab
          id={`response-${record.id}`}
          aria-controls={`snapshot-${record.id}`}
          label="Response"
        />
        <Tab
          id={`chunks-${record.id}`}
          aria-controls={`snapshot-${record.id}`}
          label="Chunks"
        />
      </Tabs>
      <DialogContent dividers sx={{ minWidth: 0, overflow: "auto" }}>
        <Stack spacing={1} sx={{ mb: 1 }}>
          {r?.citationWarning && (
            <Alert severity="warning">{r.citationWarning}</Alert>
          )}
          {r?.error && <Alert severity="error">{r.error}</Alert>}
          {warning && <Alert severity="warning">{warning}</Alert>}
          {r?.detail && <Typography variant="body2">{r.detail}</Typography>}
        </Stack>
        <Box
          role="tabpanel"
          id={`snapshot-${record.id}`}
          aria-labelledby={`${["details", "analysis", "request", "response", "chunks"][current?.tab ?? 0]}-${record.id}`}
        >
          {current?.tab === 0 && (
            <Box
              sx={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "stretch",
                gap: 1.5,
              }}
            >
              {detailsExtra}
              {[
                { title: "Configuration", rows: configuration },
                { title: "Token Usage", rows: usage },
                { title: "Performance & Retrieval", rows: performance },
              ].map(({ title, rows }) => (
                <Card
                  key={title}
                  variant="outlined"
                  sx={{
                    flex: "1 1 260px",
                    minWidth: 0,
                    p: 1.5,
                    borderRadius: 1.5,
                  }}
                >
                  <ExecutionTable title={title} rows={rows} />
                </Card>
              ))}
            </Box>
          )}
          {current?.tab === 1 && (
            <QueryAnalysisDetails
              snapshot={r?.queryAnalysis}
              disabled={q.queryAnalysis === false}
            />
          )}
          {current?.tab === 2 && (
            <SnapshotJson
              title="Request JSON"
              snapshot={r?.providerRequest}
              expanded
            />
          )}
          {current?.tab === 3 && (
            <SnapshotJson
              title="Response JSON"
              snapshot={r?.providerResponse}
              expanded
            />
          )}
          {current?.tab === 4 && (
            <>
              <Typography variant="caption">
                {validation
                  ? "Verification indicates literal quotation matching only, not factual correctness."
                  : "Historical quotation validation unavailable."}
              </Typography>
              {(inclusion.unknown > 0 || inclusion.excluded > 0) && (
                <Typography variant="body2" color="text.secondary">
                  {inclusion.confirmed} confirmed context chunks ·{" "}
                  {inclusion.unknown} unknown inclusion · {inclusion.excluded}{" "}
                  excluded candidates. Unknown and excluded candidates are not
                  shown as supplied context.
                </Typography>
              )}
              {inclusion.legacy > 0 && (
                <Typography variant="body2" color="text.secondary">
                  Legacy snapshots: context inclusion was not recorded and
                  remains unavailable.
                </Typography>
              )}
              <RetrievedChunks
                sources={historicalContext(record)}
                stats={s}
                validation={validation}
                compact={compactChunks}
                focus={current.focus}
              />
            </>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

export type HistoryNavigation = {
  tab: number;
  focus: { ref: string; request: number } | null;
};
// Use immutable snapshots only. Never request current chunks or infer missing text.
export function historicalContext(record: HistoryRecord): HistoryCandidate[] {
  return (record.result?.sources ?? []).filter(
    (source) =>
      source.included_in_context === true ||
      !Object.hasOwn(source, "included_in_context"),
  );
}
export function historicalInclusion(record: HistoryRecord) {
  const sources = record.result?.sources ?? [];
  return {
    confirmed: sources.filter((s) => s.included_in_context === true).length,
    excluded: sources.filter((s) => s.included_in_context === false).length,
    unknown: sources.filter(
      (s) =>
        Object.hasOwn(s, "included_in_context") &&
        s.included_in_context !== true &&
        s.included_in_context !== false,
    ).length,
    legacy: sources.filter((s) => !Object.hasOwn(s, "included_in_context"))
      .length,
  };
}
export function quotationMetricRows(validation?: QuotationValidation | null) {
  const metrics = validation?.metrics;
  return [
    { label: "Cited source count", value: number(metrics?.citedSourceCount) },
    {
      label: "Total quotation count",
      value: number(metrics?.totalQuotationCount),
    },
    {
      label: "Verified quotation count",
      value: number(metrics?.verifiedQuotationCount),
    },
    {
      label: "Unverified quotation count",
      value: number(metrics?.unverifiedQuotationCount),
    },
    {
      label: "Unverified quotation percentage",
      value: metrics
        ? metrics.unverifiedQuotationPercentage === null
          ? "Not applicable (zero quotations)"
          : `${number(metrics.unverifiedQuotationPercentage)}%`
        : "Unavailable",
    },
  ];
}
