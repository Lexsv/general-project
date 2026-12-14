import { llmUsage } from "../shared/knowledge-llm-usage";
import { embeddingModelLabel } from "../shared/embedding-config";
import { compareBatches } from "./knowledge-comparison-data";
import { HybridCandidates } from "./knowledge-hybrid-candidates";
import type { HybridDiagnostics, RagStats, QueryAnalysisSnapshot } from "../shared/knowledge-rag-config";
import {isHybridRequest,isLexicalRequest,retrievalModeLabel,bm25Label} from "../shared/knowledge-rag-config";
import type { ChunkBatch, QualityMetric } from "../shared/knowledge-chunk-config";
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from "@mui/material";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
import type { IndexState } from "./knowledge-document-state";

type N = number | null | undefined;
type Source = {
  chunk_id: string;
  document_id?: string;
  file_name?: string;
  chunking_strategy?: string;
  text?: string;
  score?: number;
  bm25_score?: number | null;
  rrf_score?: number;
  final_rank?: number;
  search_source?: "vector" | "lexical" | "hybrid";
  rank?: number;
  accepted?: boolean | null;
  rejection_reason?: string | null;
  included_in_context?: boolean | null;
};
type Stats = Pick<RagStats,"analysis"|"queryAnalysisEnabled"|"answerTotalTokens"|"llmInputTokens"|"llmOutputTokens"> & {
  hybrid?: HybridDiagnostics;
  retrieved?: N;
  rawCandidateCount?: N;
  acceptedCandidateCount?: N;
  contextIncluded?: N;
  inputTokens?: N;
  outputTokens?: N;
  totalLlmTokens?: N;
  embeddingTokens?: N;
  contextTokens?: N;
  totalCost?: N;
  embeddingCost?: N;
  llmInputCost?: N;
  llmOutputCost?: N;
  providerCost?: N;
  providerCostEstimated?: boolean | null;
  currency?: string | null;
  embeddingMs?: N;
  retrievalMs?: N;
  contextMs?: N;
  llmMs?: N;
  totalMs?: N;
  embeddingModel?: string | null;
  selectionMode?: string;
  selectedDocuments?: { id: string; file_name: string }[];
  rawCandidates?: Source[] | null;
  pricingSnapshot?: {
    llm?: Record<string, unknown> | null;
    embedding?: Record<string, unknown> | null;
  } | null;
  tokenUsageSource?: string | null;
  embeddingTokenSource?: string | null;
  contextTokenMethod?: string | null;
  generationParameters?: Record<string, unknown> | null;
};
type RecordRow = {
  id: string;
  started_at: number;
  status: string;
  request: {
    question: string;
    enabled: boolean;
    retrievalMode?: "vector" | "lexical" | "hybrid" | null;
    strategy: string | null;
    provider: string;
    model: string;
    topK?: number | null;
    vectorTopK?: number; lexicalTopK?: number; finalTopK?: number;
    threshold?: number | null;
    documentIds?: string[] | null;
    generationParameters?: Record<string, unknown>;
  };
  result: null | {
    warning?: string | null;
    answer: string | null;
    error: string | null;
    sources: Source[];
    queryAnalysis?: QueryAnalysisSnapshot | null;
    stats: Stats;
  };
};
type Mode = {
  mode: string;
  executions: number;
  successful: N;
  failed: N;
  average_retrieved: N;
  measured_retrieved: N;
  average_context: N;
  average_input_tokens: N;
  average_output_tokens: N;
  average_total_tokens: N;
  average_cost: N;
  average_retrieval_ms: N;
  average_ms: N;
  average_similarity: N;
  measured_cost: N;
  measured_context?: N;
  measured_input_tokens?: N;
  measured_output_tokens?: N;
  measured_retrieval_ms?: N;
  measured_total_ms?: N;
  measured_total_tokens?: N;
  measured_similarity?: N;
};
type Overview = {
  executions: number;
  rag: N;
  direct: N;
  retrieved: N;
  context_included: N;
  total_llm_tokens: N;
  measured_total_llm_tokens?: N;
  input_tokens: N;
  measured_input_tokens?: N;
  output_tokens: N;
  measured_output_tokens?: N;
  known_cost: N;
  average_cost: N;
  known_cost_count: number;
  unknown_cost_count: number;
  average_ms: N;
  average_retrieval_ms: N;
  average_llm_ms: N;
  modes: Mode[];
  byDay: { day: string; rag: number; direct: number }[];
};
type Filters = {
  from: string;
  to: string;
  rag: string;
  strategy: string;
  provider: string;
  model: string;
  documentId: string;
  status: string;
  search: string;
};
export type StatisticsView = "index" | "history";
export function StatisticsViewSelector({value,onChange}:{value:StatisticsView;onChange:(view:StatisticsView)=>void}) {
  const views: [StatisticsView,string][] = [["index","Index"],["history","History"]];
  return <Stack direction="row" spacing={1} flexWrap="wrap" aria-label="Statistics views">{views.map(([view,label])=><Button key={view} aria-pressed={value===view} variant={value===view?"contained":"text"} onClick={()=>onChange(view)}>{label}</Button>)}</Stack>;
}
export const EMPTY_FILTERS: Filters = {
  from: "",
  to: "",
  rag: "",
  strategy: "",
  provider: "",
  model: "",
  documentId: "",
  status: "",
  search: "",
};
export function historyParams(f: Filters) {
  const p = new URLSearchParams();
  for (const [key, value] of Object.entries(f)) {
    if (!value) continue;
    if (key === "from" || key === "to") {
      const date = new Date(value + "T00:00:00Z");
      if (Number.isNaN(date.valueOf())) continue;
      p.set(key, String(date.valueOf() + (key === "to" ? 86399999 : 0)));
    } else p.set(key, value);
  }
  return p;
}
export function historyUrls(
  filters: Filters,
  sort: string,
  direction: string,
  offset: number,
) {
  const query = historyParams(filters);
  query.set("sort", sort);
  query.set("direction", direction);
  const download = "/api/knowledge/query-history/export?" + query.toString();
  query.set("limit", "20");
  query.set("offset", String(offset));
  return { list: "/api/knowledge/query-history?" + query.toString(), download };
}
export function historyPage(offset: number, direction: "next" | "previous") {
  return direction === "next" ? offset + 20 : Math.max(0, offset - 20);
}
const fmt = (n: N, d = 2) =>
  n == null ? "—" : n.toLocaleString(undefined, { maximumFractionDigits: d });
const costNumber = (n: number) =>
  n !== 0 && Math.abs(n) < 0.000001 ? n.toExponential(3) : n.toFixed(6);
const usd = (n: N) => (n == null ? "—" : "$" + costNumber(n));
const historicalCost = (n: N, currency: unknown) =>
  n == null
    ? "—"
    : `${typeof currency === "string" ? currency : "currency unavailable"} ${costNumber(n)}`;
const styles = {
  "& th": { fontWeight: 700, bgcolor: "action.hover", whiteSpace: "nowrap" },
  "& td,& th": { py: 0.75, borderColor: "divider" },
  "& td": { verticalAlign: "top" },
};
async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(path, {
    headers: { "X-Day18-UI": "knowledge" },
    cache: "no-store",
    signal,
  });
  if (!r.ok) throw Error("Statistics data is unavailable.");
  return r.json();
}
function useApi<T>(path: string, revision: number) {
  const [historyRevision,setHistoryRevision]=useState(0);
  useEffect(()=>{if(typeof window==='undefined')return;const changed=()=>setHistoryRevision(n=>n+1);window.addEventListener('knowledge-history-changed',changed);return()=>window.removeEventListener('knowledge-history-changed',changed);},[]);
  const [data, setData] = useState<T | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    get<T>(path, controller.signal)
      .then(setData)
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [path, revision, historyRevision]);
  return { data, error, loading };
}
export function StatisticsLoadState({
  loading,
  error,
  empty,
}: {
  loading: boolean;
  error: string;
  empty?: boolean;
}) {
  return loading ? (
    <Typography role="status">Loading statistics…</Typography>
  ) : error ? (
    <Alert severity="error">{error}</Alert>
  ) : empty ? (
    <Alert severity="info">No executions match these filters.</Alert>
  ) : null;
}
export function HistoryFilters({
  value,
  onChange,
  docs,
  onRefresh,
}: {
  value: Filters;
  onChange: (f: Filters) => void;
  docs: DocumentRecord[];
  onRefresh: () => void;
}) {
  const set = (key: keyof Filters, v: string) =>
    onChange({ ...value, [key]: v });
  return (
    <Paper variant="outlined" sx={{ p: 1.25 }}>
      <Stack direction="row" flexWrap="wrap" gap={1} alignItems="center">
        <TextField
          size="small"
          label="From (UTC)"
          type="date"
          slotProps={{ inputLabel: { shrink: true } }}
          value={value.from}
          onChange={(e) => set("from", e.target.value)}
        />
        <TextField
          size="small"
          label="To (UTC)"
          type="date"
          slotProps={{ inputLabel: { shrink: true } }}
          value={value.to}
          onChange={(e) => set("to", e.target.value)}
        />
        <TextField
          select
          size="small"
          label="RAG mode"
          value={value.rag}
          onChange={(e) => set("rag", e.target.value)}
          sx={{ minWidth: 130 }}
        >
          <MenuItem value="">All modes</MenuItem>
          <MenuItem value="true">With RAG</MenuItem>
          <MenuItem value="false">Without RAG</MenuItem>
        </TextField>
        <TextField
          select
          size="small"
          label="Strategy"
          value={value.strategy}
          onChange={(e) => set("strategy", e.target.value)}
          sx={{ minWidth: 150 }}
        >
          <MenuItem value="">All strategies</MenuItem>
          <MenuItem value="Fixed Size">Fixed Size</MenuItem>
          <MenuItem value="Structure-based">Structure-based</MenuItem>
        </TextField>
        <TextField
          size="small"
          label="Provider"
          value={value.provider}
          onChange={(e) => set("provider", e.target.value)}
          sx={{ width: 130 }}
        />
        <TextField
          size="small"
          label="Model"
          value={value.model}
          onChange={(e) => set("model", e.target.value)}
          sx={{ width: 160 }}
        />
        <TextField
          select
          size="small"
          label="Document scope"
          value={value.documentId}
          onChange={(e) => set("documentId", e.target.value)}
          sx={{ minWidth: 160, maxWidth: 230 }}
        >
          <MenuItem value="">All documents</MenuItem>
          {docs.map((d) => (
            <MenuItem key={d.document_id} value={d.document_id}>
              {d.file_name}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label="Status"
          value={value.status}
          onChange={(e) => set("status", e.target.value)}
          sx={{ minWidth: 130 }}
        >
          <MenuItem value="">All statuses</MenuItem>
          {["running", "completed", "failed", "interrupted"].map((s) => (
            <MenuItem key={s} value={s}>
              {s}
            </MenuItem>
          ))}
        </TextField>
        <Button onClick={onRefresh}>Refresh</Button>
        <Button onClick={() => onChange(EMPTY_FILTERS)}>Clear</Button>
      </Stack>
      <Typography variant="caption" color="text.secondary">
        Filters apply to historical executions; current index statistics are
        separate.
      </Typography>
    </Paper>
  );
}
export function ComparisonBars({ modes }: { modes: Mode[] }) {
  const f = modes.find((m) => m.mode === "Fixed Size"),
    s = modes.find((m) => m.mode === "Structure-based");
  const rows: [string, keyof Mode, string][] = [
    ["Retrieved chunks", "average_retrieved", "chunks"],
    ["Context included", "average_context", "chunks"],
    ["Input tokens", "average_input_tokens", "tokens"],
    ["Output tokens", "average_output_tokens", "tokens"],
    ["Estimated cost", "average_cost", "USD"],
    ["Retrieval duration", "average_retrieval_ms", "ms"],
    ["Total duration", "average_ms", "ms"],
  ];
  return (
    <Paper
      component="figure"
      variant="outlined"
      sx={{ m: 0, p: 1.5 }}
      aria-label="Fixed Size and Structure-based comparison"
    >
      <Typography variant="subtitle1">Strategy comparison · Vector Search</Typography>
      <Typography variant="caption">
        <Box component="span" sx={{ color: "primary.main" }}>
          ■
        </Box>{" "}
        Fixed Size ·{" "}
        <Box component="span" sx={{ color: "success.main" }}>
          ■
        </Box>{" "}
        Structure-based · measured records only
      </Typography>
      {rows.map(([label, key, unit]) => {
        const values = [f?.[key], s?.[key]].map((v) =>
            typeof v === "number" ? v : null,
          ),
          max = Math.max(0, ...values.map((v) => v ?? 0));
        const countKey: Partial<Record<keyof Mode, keyof Mode>> = {
          average_retrieved: "measured_retrieved",
          average_context: "measured_context",
          average_input_tokens: "measured_input_tokens",
          average_output_tokens: "measured_output_tokens",
          average_cost: "measured_cost",
          average_retrieval_ms: "measured_retrieval_ms",
          average_ms: "measured_total_ms",
        };
        return (
          <Box key={key} sx={{ mt: 1 }}>
            <Typography variant="caption">
              {label} ({unit})
            </Typography>
            {values.map((v, i) => (
              <Stack
                key={i}
                direction="row"
                gap={1}
                alignItems="center"
                aria-label={`${i ? "Structure-based" : "Fixed Size"} ${label}: ${fmt(v, 6)} ${unit}`}
              >
                <Box sx={{ flex: 1, bgcolor: "action.hover", height: 7 }}>
                  <Box
                    sx={{
                      width: max && v != null ? `${(v / max) * 100}%` : "0%",
                      height: 7,
                      bgcolor: i ? "success.main" : "primary.main",
                    }}
                  />
                </Box>
                <Typography
                  variant="caption"
                  sx={{ minWidth: 80, textAlign: "right" }}
                >
                  {unit === "USD" ? usd(v) : fmt(v)} {unit}{" "}
                  {countKey[key] && (
                    <span> (n={fmt((i ? s : f)?.[countKey[key]!] as N)})</span>
                  )}
                </Typography>
              </Stack>
            ))}
          </Box>
        );
      })}
    </Paper>
  );
}
export function VectorSummary({
  index,
  documentId,
}: {
  index: IndexState;
  documentId?: string;
}) {
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }}>
      <Typography variant="subtitle1">Vector indexes</Typography>
      <Typography variant="caption">
        Current state; historical filters do not apply. Counts are verified
        manifest points, not live Qdrant counts.
      </Typography>
      <TableContainer>
        <Table size="small" sx={styles} aria-label="Vector indexes">
          <TableHead>
            <TableRow>
              {[
                "Strategy",
                "Indexed points",
                "Documents",
                "Embedding model",
                "Status",
              ].map((v) => (
                <TableCell key={v}>{v}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {(["Fixed Size", "Structure-based"] as const).map((strategy) => {
              const eligible = index.eligible.filter(
                  (x) =>
                    x.strategy === strategy &&
                    (!documentId || x.document_id === documentId),
                ),
                docs = new Set(eligible.map((x) => x.document_id)),
                jobs = index.jobs.filter(
                  (j) =>
                    eligible.some((e) => e.batch_id === j.batch_id) &&
                    j.status === "Indexed",
                ),
                known =
                  jobs.length === eligible.length &&
                  jobs.every((j) => typeof j.verified === "number"),
                points = known
                  ? jobs.reduce((sum, j) => sum + (j.verified ?? 0), 0)
                  : null,
                models = [...new Set(jobs.map((j) => j.model).filter(Boolean))];
              return (
                <TableRow key={strategy}>
                  <TableCell>{strategy}</TableCell>
                  <TableCell align="right">{fmt(points)}</TableCell>
                  <TableCell align="right">{docs.size}</TableCell>
                  <TableCell>
                    {models.length ? models.join(", ") : "—"}
                  </TableCell>
                  <TableCell>
                    {index.sync?.failed
                      ? "Synchronization failed"
                      : index.sync?.pending
                        ? "Synchronization pending"
                        : index.sync?.synchronized === false
                          ? "Verification pending"
                          : docs.size
                            ? index.sync
                              ? "Available"
                              : "Indexed · synchronization inactive"
                            : "Unavailable"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
    </Paper>
  );
}
export function overviewMetrics(data: Overview) {
  const f = data.modes?.find((m) => m.mode === "Fixed Size"),
    s = data.modes?.find((m) => m.mode === "Structure-based");
  const total = data.executions,
    rag = data.rag ?? 0,
    direct = data.direct ?? 0,
    pc = total ? (100 * rag) / total : 0,
    measured = (f?.measured_retrieved ?? 0) + (s?.measured_retrieved ?? 0),
    avg = measured
      ? ((f?.average_retrieved ?? 0) * (f?.measured_retrieved ?? 0) +
          (s?.average_retrieved ?? 0) * (s?.measured_retrieved ?? 0)) /
        measured
      : null;
  const rows = [
    ["Queries", fmt(total), `${rag} with RAG · ${direct} without RAG`],
    [
      "Retrieved chunks",
      fmt(data.retrieved),
      `${fmt(avg)} average · ${fmt(data.context_included)} context included`,
    ],
    [
      "LLM tokens",
      fmt(data.total_llm_tokens),
      `${fmt(data.input_tokens)} input (n=${fmt(data.measured_input_tokens)}) · ${fmt(data.output_tokens)} output (n=${fmt(data.measured_output_tokens)}) · total n=${fmt(data.measured_total_llm_tokens)}/${total}`,
    ],
    [
      "Recorded USD cost",
      usd(data.known_cost),
      `${usd(data.average_cost)} average · ${data.known_cost_count}/${total} measured${data.unknown_cost_count ? " · partial" : ""}`,
    ],
    [
      "Latency",
      `${fmt(data.average_ms)} ms`,
      `Retrieval ${fmt(data.average_retrieval_ms)} ms · LLM adapter ${fmt(data.average_llm_ms)} ms`,
    ],
  ];
  return { total, rag, direct, pc, rows };
}
export function HistoryOverview({
  filters,
  revision,
  index,
  onQueries,
}: {
  filters: Filters;
  revision: number;
  index: IndexState;
  onQueries: () => void;
}) {
  const q = historyParams(filters).toString(),
    { data, error, loading } = useApi<Overview>(
      "/api/knowledge/query-history/overview?" + q,
      revision,
    ),
    recent = useApi<{ items: RecordRow[] }>(
      "/api/knowledge/query-history?" + q + "&limit=5",
      revision,
    );
  if (!data || error || loading)
    return <StatisticsLoadState loading={loading} error={error} />;
  const { total, rag, direct, pc, rows } = overviewMetrics(data);
  return (
    <Stack spacing={1.5}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "1fr",
            sm: "repeat(2,1fr)",
            lg: "repeat(5,1fr)",
          },
          gap: 1,
        }}
      >
        {rows.map(([name, value, desc]) => (
          <Paper key={name} variant="outlined" sx={{ p: 1.25 }}>
            <Typography variant="caption">{name}</Typography>
            <Typography variant="h6">{value}</Typography>
            <Typography variant="caption" color="text.secondary">
              {desc}
            </Typography>
          </Paper>
        ))}
      </Box>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "1fr 2fr" },
          gap: 1,
        }}
      >
        <Paper variant="outlined" sx={{ p: 1.5 }}>
          <Typography>RAG usage</Typography>
          <Box
            role="img"
            aria-label={`${rag} with RAG and ${direct} without RAG`}
            sx={{
              width: 120,
              height: 120,
              my: 1,
              borderRadius: "50%",
              display: "grid",
              placeItems: "center",
              background: theme => total
                ? `conic-gradient(${theme.palette.primary.main} ${pc}%, ${theme.palette.action.disabled} 0)`
                : theme.palette.action.disabledBackground,
            }}
          >
            <Box
              sx={{
                borderRadius: "50%",
                width: 76,
                height: 76,
                bgcolor: "background.paper",
                display: "grid",
                placeItems: "center",
              }}
            >
              {total}
            </Box>
          </Box>
          <Typography variant="caption">
            With RAG: {rag} ({total ? fmt((100 * rag) / total) : "—"}%) ·
            Without RAG: {direct} ({total ? fmt((100 * direct) / total) : "—"}%)
          </Typography>
        </Paper>
        <ComparisonBars modes={data.modes ?? []} />
      </Box>
      <VectorSummary index={index} />
      <Paper variant="outlined" sx={{ p: 1.5 }}>
        <Typography>Queries over time</Typography>
        <Typography variant="caption">
          <Box component="span" sx={{ color: "primary.main" }}>
            ■
          </Box>{" "}
          With RAG ·{" "}
          <Box component="span" sx={{ color: "grey.500" }}>
            ■
          </Box>{" "}
          Without RAG
        </Typography>
        {!data.byDay?.length ? (
          <Typography variant="body2">No executions in this period.</Typography>
        ) : (
          data.byDay.map((day) => {
            const max = Math.max(1, ...data.byDay.map((d) => d.rag + d.direct));
            return (
              <Stack key={day.day} direction="row" alignItems="center" gap={1}>
                <Typography variant="caption" sx={{ width: 90 }}>
                  {day.day}
                </Typography>
                <Box
                  aria-label={`${day.rag} with RAG and ${day.direct} without RAG`}
                  sx={{
                    display: "flex",
                    width: `${((day.rag + day.direct) / max) * 100}%`,
                    maxWidth: 400,
                    height: 10,
                  }}
                >
                  <Box
                    sx={{
                      width: `${(day.rag / (day.rag + day.direct)) * 100}%`,
                      bgcolor: "primary.main",
                    }}
                  />
                  <Box sx={{ flex: 1, bgcolor: "grey.500" }} />
                </Box>
                <Typography variant="caption">
                  {day.rag} RAG · {day.direct} direct
                </Typography>
              </Stack>
            );
          })
        )}
      </Paper>
      <Paper variant="outlined" sx={{ p: 1.5 }}>
        <Stack direction="row" justifyContent="space-between">
          <Typography>Recent queries</Typography>
          <Button onClick={onQueries}>All queries</Button>
        </Stack>
        {recent.error ? (
          <Alert severity="error">{recent.error}</Alert>
        ) : recent.loading ? (
          <Typography>Loading…</Typography>
        ) : recent.data?.items.length ? (
          recent.data.items.map((r) => (
            <Typography key={r.id} variant="body2">
              {new Date(r.started_at).toLocaleString()} · {r.request.question}
            </Typography>
          ))
        ) : (
          <Typography variant="body2">No recorded queries.</Typography>
        )}
      </Paper>
    </Stack>
  );
}
export function QueryDetailBody({ row }: { row: RecordRow }) {
  const tokens=llmUsage(row.result?.stats,row.result?.queryAnalysis);
  const s = row.result?.stats ?? {},
    price = s.pricingSnapshot, lexical=isLexicalRequest(row.request), hybrid=isHybridRequest(row.request);
  const line = (label: string, value: unknown) => (
    <Typography variant="body2">
      <strong>{label}:</strong>{" "}
      {value == null
        ? "Unavailable"
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value)}
    </Typography>
  );
  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h6">Question &amp; Answer</Typography>
        {line("Status", row.status)}
        {line("Question", row.request.question)}
        {line("Answer", row.result?.answer)}
        {row.result?.error && line("Error", row.result.error)}
        {(row.result?.warning ?? s.hybrid?.warning) && <Alert severity="warning">{row.result?.warning ?? s.hybrid?.warning}</Alert>}
      </Box>
      <Box>
        <Typography variant="h6">Configuration</Typography>
        {line(
          "Provider / model",
          `${row.request.provider} / ${row.request.model}`,
        )}
        {line(
          "Generation parameters",
          s.generationParameters ?? row.request.generationParameters,
        )}
        {line("RAG mode", row.request.enabled ? "Enabled" : "Disabled")}
        {line("Retrieval mode", retrievalModeLabel(row.request))}
        {line("Strategy", row.request.strategy)}
        {line(
          "Document scope",
          s.selectedDocuments ??
            row.request.documentIds ??
            "All eligible documents",
        )}
        {line("Embedding model", embeddingModelLabel(s.embeddingModel))}
        {line("Top K", row.request.topK)}
        {hybrid && line("Vector / Lexical / Final Top K", `${row.request.vectorTopK} / ${row.request.lexicalTopK} / ${row.request.finalTopK}`)}
        {line(
          "Similarity threshold",
          row.request.enabled && !lexical ? (row.request.threshold ?? "Disabled") : null,
        )}
      </Box>
      <Box>
        <Typography variant="h6">Retrieval</Typography>
        {line("Raw candidates", s.rawCandidateCount)}
        {line("SQLite-validated candidates", s.acceptedCandidateCount)}
        {line("Included in context", s.contextIncluded)}
        <Typography variant="caption">
          {hybrid ? "RRF combines ranks. BM25, RRF and cosine scores are not interchangeable. " : lexical ? "BM25 is a lexical score: lower is better. It is not cosine similarity. " : "Similarity is a vector score, not answer confidence. "}Context inclusion does not prove model use.
        </Typography>
        {s.hybrid && <HybridCandidates hybrid={s.hybrid} />}
        {s.rawCandidates?.map((c, i) => (
          <Paper key={c.chunk_id + i} variant="outlined" sx={{ p: 1, mt: 1 }}>
            {line("Candidate", c.chunk_id)}
            {line("Source document", c.file_name ?? c.document_id)}
            {line("Chunking strategy", c.chunking_strategy)}
            {line(hybrid ? "Final rank / RRF" : lexical ? "Rank / BM25" : "Rank / similarity", `${c.rank ?? "—"} / ${hybrid ? bm25Label(c.rrf_score) : lexical ? bm25Label(c.bm25_score??c.score) : fmt(c.score)}`)}
            {line(
              "Eligibility",
              c.accepted === true
                ? "Validated"
                : c.accepted === false
                  ? "Rejected"
                  : "Unverified",
            )}
            {line(
              "Context",
              c.included_in_context === true
                ? "Included"
                : c.included_in_context === false
                  ? "Not included"
                  : "Unavailable",
            )}
            {c.rejection_reason && line("Reason", c.rejection_reason)}
            {c.accepted === true && c.text && line("Text snapshot", c.text)}
          </Paper>
        ))}
        {!!row.result?.sources?.length && (
          <Typography variant="subtitle2" sx={{ mt: 1 }}>
            Selected source snapshots
          </Typography>
        )}
        {row.result?.sources?.map((c,i) => (
          <Paper key={c.chunk_id} variant="outlined" sx={{ p: 1, mt: 1 }}>
            {line("Source", c.file_name ?? c.document_id)}
            {line("Similarity", lexical || hybrid ? null : c.score)}
            {hybrid && line("Final rank / RRF", `${c.final_rank ?? c.rank} / ${bm25Label(c.rrf_score)}`)}
            {lexical && line("Rank / BM25", `${c.rank ?? i+1} / ${bm25Label(c.bm25_score??c.score)}`)}
            {line(
              "Context",
              c.included_in_context === true
                ? "Included"
                : c.included_in_context === false
                  ? "Not included"
                  : "Unavailable",
            )}
            {line("Snapshot", c.text)}
          </Paper>
        ))}
      </Box>
      <Box>
        <Typography variant="h6">Tokens &amp; cost</Typography>
        {line(
          "Embedding tokens / provenance",
          s.embeddingTokens == null
            ? null
            : `${s.embeddingTokens} · ${s.embeddingTokenSource ?? "source unavailable"}`,
        )}
        {line(
          "Context tokens / provenance",
          s.contextTokens == null
            ? null
            : `${s.contextTokens} · ${s.contextTokenMethod ?? "source unavailable"}`,
        )}
        {line(
          "Input / output / total LLM tokens",
          `${fmt(tokens.llmInputTokens)} / ${fmt(tokens.llmOutputTokens)} / ${fmt(tokens.totalLlmTokens)}`,
        )}
        {(row.result?.queryAnalysis?.enabled || s.queryAnalysisEnabled) && <>
          {line("Conversational input / output / total tokens",`${fmt(s.inputTokens)} / ${fmt(s.outputTokens)} / ${fmt(tokens.answerTotalTokens)}`)}
          {line("Analysis requested / returned model",`${row.result?.queryAnalysis?.model??s.analysis?.model??"Unavailable"} / ${row.result?.queryAnalysis?.returnedModel??s.analysis?.returnedModel??"Unavailable"}`)}
          {line("Analysis input / output / total tokens",`${fmt((row.result?.queryAnalysis??s.analysis)?.usage?.inputTokens)} / ${fmt((row.result?.queryAnalysis??s.analysis)?.usage?.outputTokens)} / ${fmt((row.result?.queryAnalysis??s.analysis)?.usage?.totalTokens)}`)}
        </>}
        {line("LLM token source", s.tokenUsageSource)}
        {line("Historical LLM rates", price?.llm)}
        {line("Historical embedding rates", price?.embedding)}
        {line(
          "Estimated embedding / LLM input / LLM output cost",
          `${historicalCost(s.embeddingCost, price?.embedding?.currency)} / ${historicalCost(s.llmInputCost, price?.llm?.currency)} / ${historicalCost(s.llmOutputCost, price?.llm?.currency)}`,
        )}
        {line(
          "Total estimated cost",
          s.totalCost == null
            ? null
            : `${s.currency ?? "currency unavailable"} ${s.totalCost}`,
        )}
        {line(
          "Provider-reported cost",
          s.providerCost == null
            ? null
            : `USD ${s.providerCost} (${s.providerCostEstimated ? "provider estimate" : "reported"})`,
        )}
      </Box>
      <Box>
        <Typography variant="h6">Timing</Typography>
        {line(
          "Embedding",
          s.embeddingMs == null ? null : `${s.embeddingMs} ms`,
        )}
        {line(
          hybrid ? "Hybrid retrieval" : lexical ? "Lexical retrieval" : "Vector retrieval",
          s.retrievalMs == null ? null : `${s.retrievalMs} ms`,
        )}
        {line(
          "Context preparation",
          s.contextMs == null ? null : `${s.contextMs} ms`,
        )}
        {line("LLM adapter request", s.llmMs == null ? null : `${s.llmMs} ms`)}
        {line("Total", s.totalMs == null ? null : `${s.totalMs} ms`)}
      </Box>
    </Stack>
  );
}
export function QueryDetail({
  row,
  close,
}: {
  row: RecordRow | null;
  close: () => void;
}) {
  return row ? (
    <Dialog open onClose={close} fullWidth maxWidth="md">
      <DialogTitle>Query details</DialogTitle>
      <DialogContent dividers>
        <QueryDetailBody row={row} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>Close</Button>
      </DialogActions>
    </Dialog>
  ) : null;
}
export function QueriesView({
  filters,
  onFilters,
  revision,
}: {
  filters: Filters;
  onFilters: (f: Filters) => void;
  revision: number;
}) {
  const [offset, setOffset] = useState(0),
    [sort, setSort] = useState("timestamp"),
    [direction, setDirection] = useState("desc"),
    [selected, setSelected] = useState<RecordRow | null>(null),
    [exportError, setExportError] = useState(""),
    [exporting, setExporting] = useState(false);
  const q = historyParams(filters).toString();
  useEffect(() => setOffset(0), [q, sort, direction]);
  const urls = historyUrls(filters, sort, direction, offset);
  const { data, error, loading } = useApi<{
    items: RecordRow[];
    total: number;
  }>(urls.list, revision);
  async function exportCsv() {
    setExporting(true);
    try {
      const r = await fetch(urls.download, {
        headers: { "X-Day18-UI": "knowledge" },
      });
      if (!r.ok) throw Error("CSV export failed.");
      const url = URL.createObjectURL(await r.blob()),
        a = document.createElement("a");
      a.href = url;
      a.download = "query-history.csv";
      a.click();
      URL.revokeObjectURL(url);
      setExportError("");
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "CSV export failed.");
    } finally {
      setExporting(false);
    }
  }
  return (
    <Stack spacing={1}>
      <Stack direction="row" flexWrap="wrap" gap={1}>
        <TextField
          size="small"
          label="Search questions"
          value={filters.search}
          onChange={(e) => onFilters({ ...filters, search: e.target.value })}
        />
        <TextField
          select
          size="small"
          label="Sort by"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          sx={{ minWidth: 160 }}
        >
          {[
            "timestamp",
            "retrieved",
            "similarity",
            "tokens",
            "cost",
            "duration",
          ].map((x) => (
            <MenuItem key={x} value={x}>
              {x}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label="Order"
          value={direction}
          onChange={(e) => setDirection(e.target.value)}
          sx={{ minWidth: 120 }}
        >
          <MenuItem value="desc">Descending</MenuItem>
          <MenuItem value="asc">Ascending</MenuItem>
        </TextField>
        <Button disabled={exporting} onClick={() => void exportCsv()}>
          Export filtered CSV
        </Button>
      </Stack>
      {exportError && <Alert severity="error">{exportError}</Alert>}
      <StatisticsLoadState
        loading={loading}
        error={error}
        empty={!loading && !error && !data?.items.length}
      />
      {!!data?.items.length && (
        <TableContainer>
          <Table size="small" sx={styles} aria-label="Query history">
            <TableHead>
              <TableRow>
                {[
                  "Date",
                  "Question",
                  "RAG",
                  "Strategy",
                  "Model",
                  "Retrieved",
                  "Similarity",
                  "Retrieval score / rank",
                  "Input / output",
                  "Cost USD",
                  "Duration",
                  "Status",
                  "Details",
                ].map((h) => (
                  <TableCell key={h}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {data.items.map((r) => {
                const s = r.result?.stats,
                  lexical=isLexicalRequest(r.request), hybrid=isHybridRequest(r.request), scores = lexical || hybrid ? [] :
                    r.result?.sources
                      ?.map((x) => x.score)
                      .filter((x): x is number => typeof x === "number") ?? [];
                return (
                  <TableRow key={r.id}>
                    <TableCell>
                      {new Date(r.started_at).toLocaleString()}
                    </TableCell>
                    <TableCell
                      title={r.request.question}
                      sx={{
                        maxWidth: 200,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {r.request.question}
                    </TableCell>
                    <TableCell>{retrievalModeLabel(r.request)}</TableCell>
                    <TableCell>{r.request.strategy ?? "—"}</TableCell>
                    <TableCell>{r.request.model}</TableCell>
                    <TableCell align="right">{fmt(s?.retrieved)}</TableCell>
                    <TableCell align="right">
                      {fmt(
                        scores.length
                          ? scores.reduce((a, b) => a + b, 0) / scores.length
                          : null,
                      )}
                    </TableCell>
                    <TableCell>{hybrid ? r.result?.sources.map(source=><Typography key={source.chunk_id} variant="caption" display="block">RRF {bm25Label(source.rrf_score)} · rank {source.final_rank??source.rank}</Typography>) : lexical ? r.result?.sources.map((source,i)=><Typography key={source.chunk_id} variant="caption" display="block">BM25 {bm25Label(source.bm25_score??source.score)} · rank {source.rank??i+1}</Typography>) : "—"}</TableCell>
                    <TableCell align="right">
                      {fmt(s?.inputTokens)} / {fmt(s?.outputTokens)}
                    </TableCell>
                    <TableCell align="right">
                      {s?.currency === "USD" ? usd(s.totalCost) : "—"}
                    </TableCell>
                    <TableCell align="right">
                      {s?.totalMs == null ? "—" : `${fmt(s.totalMs)} ms`}
                    </TableCell>
                    <TableCell>{r.status}</TableCell>
                    <TableCell>
                      <Button onClick={() => setSelected(r)}>View</Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Stack direction="row" alignItems="center">
        <Button
          disabled={!offset}
          onClick={() => setOffset(historyPage(offset, "previous"))}
        >
          Previous
        </Button>
        <Typography variant="caption">
          {data?.total
            ? `${offset + 1}–${Math.min(offset + 20, data.total)} of ${data.total}`
            : "0 records"}
        </Typography>
        <Button
          disabled={offset + 20 >= (data?.total ?? 0)}
          onClick={() => setOffset(historyPage(offset, "next"))}
        >
          Next
        </Button>
      </Stack>
      <QueryDetail row={selected} close={() => setSelected(null)} />
    </Stack>
  );
}
type Match = {
  manualComparisons: {
    direct: string[];
    fixed: string[];
    structured: string[];
  }[];
  method: string;
};
export function StrategyHistory({
  filters,
  revision,
}: {
  filters: Filters;
  revision: number;
}) {
  const q = historyParams(filters).toString(),
    overview = useApi<Overview>(
      "/api/knowledge/query-history/overview?" + q,
      revision,
    ),
    matches = useApi<Match>(
      "/api/knowledge/query-history/matches?" + q,
      revision,
    ),
    [details, setDetails] = useState<RecordRow[]>([]),
    [error, setError] = useState("");
  const inspect = useCallback(async (ids: string[]) => {
    try {
      setDetails(
        await Promise.all(
          ids.map((id) =>
            get<RecordRow>(
              "/api/knowledge/query-history/" + encodeURIComponent(id),
            ),
          ),
        ),
      );
      setError("");
    } catch {
      setError("Could not load comparison records.");
    }
  }, []);
  const modeColumns=["Without RAG", "Fixed Size", "Structure-based",...(overview.data?.modes.filter(m=>/^(Lexical|Hybrid) · /.test(m.mode)).map(m=>m.mode)??[])];
  const rows: [string, keyof Mode, string][] = [
    ["Executions", "executions", ""],
    ["Successful", "successful", ""],
    ["Failed", "failed", ""],
    ["Input tokens", "average_input_tokens", "tokens"],
    ["Output tokens", "average_output_tokens", "tokens"],
    ["Total tokens", "average_total_tokens", "tokens"],
    ["Cost", "average_cost", "USD"],
    ["Total duration", "average_ms", "ms"],
    ["Retrieval duration", "average_retrieval_ms", "ms"],
    ["Retrieved", "average_retrieved", "chunks"],
    ["Similarity", "average_similarity", ""],
  ];
  return (
    <Stack spacing={2}>
      <StatisticsLoadState
        loading={overview.loading || matches.loading}
        error={overview.error || matches.error}
      />
      {error && <Alert severity="error">{error}</Alert>}
      {overview.data && (
        <TableContainer>
          <Table
            size="small"
            sx={styles}
            aria-label="Execution mode comparison"
          >
            <TableHead>
              <TableRow>
                <TableCell>Metric</TableCell>
                {modeColumns.map((x) => (
                  <TableCell align="right" key={x}>
                    <Box
                      component="span"
                      sx={{
                        color:
                          x === "Fixed Size"
                            ? "primary.main"
                            : x === "Structure-based"
                              ? "success.main"
                              : "grey.500",
                      }}
                    >
                      ■
                    </Box>{" "}
                    {x.startsWith("Hybrid · ") ? x.replace("Hybrid · ","Hybrid Search · ") : x.startsWith("Lexical · ") ? x.replace("Lexical · ","Lexical Search · ") : x === "Without RAG" ? x : "Vector Search · "+x}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map(([label, key, unit]) => (
                <TableRow key={key}>
                  <TableCell>
                    {label} {unit && `(${unit})`}
                  </TableCell>
                  {modeColumns.map(
                    (mode) => {
                      const m = overview.data?.modes.find(
                          (x) => x.mode === mode,
                        ),
                        v = key === "average_similarity" && /^(Lexical|Hybrid) · /.test(mode) ? null : m?.[key];
                      return (
                        <TableCell align="right" key={mode}>
                          {typeof v === "number"
                            ? unit === "USD"
                              ? usd(v)
                              : fmt(v)
                            : "—"}
                          {key === "average_cost" && m && (
                            <span>
                              {" "}
                              (n={fmt(m.measured_cost)}/{m.executions})
                            </span>
                          )}
                        </TableCell>
                      );
                    },
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <Alert severity="info">
        Comparison Candidates — Not Verified Matches. Identical knowledge base
        and approval states cannot be established. Inspect answers and sources
        manually.
      </Alert>
      {matches.data?.manualComparisons.length
        ? matches.data.manualComparisons.map((g, i) => (
            <Paper variant="outlined" sx={{ p: 1 }} key={i}>
              <Typography>
                Candidate group {i + 1}: {g.direct.length} without RAG ·{" "}
                {g.fixed.length} Fixed Size · {g.structured.length}{" "}
                Structure-based
              </Typography>
              <Button
                onClick={() =>
                  void inspect([...g.direct, ...g.fixed, ...g.structured])
                }
              >
                Inspect candidates
              </Button>
            </Paper>
          ))
        : !matches.loading && (
            <Typography>No comparison candidates for these filters.</Typography>
          )}
      <Dialog
        open={!!details.length}
        onClose={() => setDetails([])}
        fullWidth
        maxWidth="lg"
      >
        <DialogTitle>Comparison Candidates — Not Verified Matches</DialogTitle>
        <DialogContent dividers>
          <Stack direction={{ xs: "column", md: "row" }} gap={2}>
            {details.map((r) => (
              <Paper
                key={r.id}
                variant="outlined"
                sx={{ p: 1.5, flex: 1, minWidth: 0 }}
              >
                <Typography variant="subtitle1">
                  {retrievalModeLabel(r.request)}{r.request.enabled ? " · "+r.request.strategy : ""}
                </Typography>
                <Typography variant="body2">
                  <strong>Question:</strong> {r.request.question}
                </Typography>
                <Typography variant="body2">
                  <strong>Answer:</strong>{" "}
                  {r.result?.answer ?? r.result?.error ?? "Unavailable"}
                </Typography>
                <Box component="details">
                  <summary>Execution configuration</summary>
                  <Typography
                    component="pre"
                    variant="caption"
                    sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                  >
                    {JSON.stringify(
                      {
                        request: r.request,
                        generation: r.result?.stats.generationParameters,
                        scope: r.result?.stats.selectedDocuments,
                        embeddingModel: r.result?.stats.embeddingModel,
                      },
                      null,
                      2,
                    )}
                  </Typography>
                </Box>
                <Typography variant="body2">
                  {r.request.provider} / {r.request.model} ·{" "}
                  {fmt(r.result?.stats.inputTokens)} /{" "}
                  {fmt(r.result?.stats.outputTokens)} tokens ·{" "}
                  {r.result?.stats.currency === "USD"
                    ? usd(r.result.stats.totalCost)
                    : "—"}{" "}
                  · {fmt(r.result?.stats.totalMs)} ms
                </Typography>
                {r.result?.sources?.map((s,i) => (
                  <Box key={s.chunk_id} sx={{ mt: 1 }}>
                    <Typography variant="caption">
                      {s.file_name ?? s.document_id} · {isHybridRequest(r.request) ? `RRF ${bm25Label(s.rrf_score)} · rank ${s.final_rank??s.rank??i+1}` : isLexicalRequest(r.request) ? `BM25 ${bm25Label(s.bm25_score??s.score)} · rank ${s.rank??i+1}` : `similarity ${fmt(s.score)}`}{" "}
                      ·{" "}
                      {s.included_in_context === true
                        ? "included in context"
                        : s.included_in_context === false
                          ? "not included"
                          : "inclusion unavailable"}
                    </Typography>
                    <Typography variant="body2">{s.text}</Typography>
                  </Box>
                ))}
              </Paper>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDetails([])}>Close</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

export function IndexAnalytics({
  batches,
  index,
}: {
  batches: ChunkBatch[];
  index: IndexState;
}) {
  const [showZero, setShowZero] = useState(false),
    summaries = compareBatches(batches).summaries;
  const keys: QualityMetric[] = [
    "Broken sentences",
    "Broken paragraphs",
    "Partial sentence",
    "Broken lists",
    "Broken functions",
    "Missing heading context",
  ];
  const quality = keys.map((label) => ({
    label,
    values: summaries.map((summary) => {
      const value = summary.metrics.get(label);
      return value && value.supported === summary.rows.length
        ? value.value
        : null;
    }),
  }));
  const visible = showZero
    ? quality
    : quality.filter((row) => !row.values.every((value) => value === 0));
  return (
    <Stack spacing={1.5}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "repeat(2,1fr)" },
          gap: 1,
        }}
      >
        {summaries.map((summary, i) => {
          const strategy = i ? "Structure-based" : "Fixed Size",
            jobs = index.jobs.filter(
              (j) =>
                summary.rows.some((b) => b.batch_id === j.batch_id) &&
                j.status === "Indexed",
            ),
            sum = (key: "tokens" | "cost" | "duration_ms") => {
              const known = jobs.filter((j) => typeof j[key] === "number");
              return {
                value: known.length
                  ? known.reduce((n, j) => n + (j[key] ?? 0), 0)
                  : null,
                known: known.length,
              };
            };
          const tokens = sum("tokens"),
            cost = sum("cost"),
            duration = sum("duration_ms");
          return (
            <Paper
              key={strategy}
              variant="outlined"
              sx={{
                p: 1.25,
                borderTop: 2,
                borderColor: i ? "success.main" : "primary.main",
              }}
            >
              <Typography variant="subtitle1">{strategy}</Typography>
              <Typography variant="body2">
                {summary.rows.length} documents · {summary.count} generated
                chunks
              </Typography>
              <Typography variant="caption">
                Current indexed batches: {jobs.length} · reported embedding
                tokens {fmt(tokens.value)} ({tokens.known}/{jobs.length}{" "}
                available) · estimated cost {usd(cost.value)} ({cost.known}/
                {jobs.length}) · duration {fmt(duration.value)} ms
              </Typography>
            </Paper>
          );
        })}
      </Box>
      <Paper variant="outlined" sx={{ p: 1.5 }}>
        <Stack
          direction="row"
          justifyContent="space-between"
          alignItems="center"
        >
          <Typography variant="subtitle1">Chunking quality</Typography>
          <Button onClick={() => setShowZero(!showZero)}>
            {showZero ? "Hide zero metrics" : "Show zero metrics"}
          </Button>
        </Stack>
        <Typography variant="caption">
          Fixed Size: blue · Structure-based: green. Unassessed metrics are
          unavailable.
        </Typography>
        {visible.map((row) => {
          const maximum = Math.max(0, ...row.values.map((v) => v ?? 0));
          return (
            <Box key={row.label} sx={{ mt: 1 }}>
              <Typography variant="caption">
                {row.label} (violations)
              </Typography>
              {row.values.map((value, i) => (
                <Stack
                  key={i}
                  direction="row"
                  gap={1}
                  alignItems="center"
                  aria-label={`${i ? "Structure-based" : "Fixed Size"} ${row.label}: ${fmt(value)} violations`}
                >
                  <Box sx={{ height: 7, flex: 1, bgcolor: "action.hover" }}>
                    <Box
                      sx={{
                        height: 7,
                        width:
                          maximum && value != null
                            ? `${(100 * value) / maximum}%`
                            : "0%",
                        bgcolor: i ? "success.main" : "primary.main",
                      }}
                    />
                  </Box>
                  <Typography
                    variant="caption"
                    sx={{ width: 55, textAlign: "right" }}
                  >
                    {fmt(value)}
                  </Typography>
                </Stack>
              ))}
            </Box>
          );
        })}
      </Paper>
    </Stack>
  );
}
