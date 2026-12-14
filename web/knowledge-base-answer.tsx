import {ExecutionProgressView,useExecutionProgress} from "./execution-progress";
import type { ApiParameter } from "../shared/api-parameters";
import { managerParameterProblem } from "../shared/manager-llm-adapter";
import { ModelParametersEditor, ModelSettingsDialog } from "./model-parameters-editor";
import { useRetrievalSettings } from "./knowledge-retrieval-state";
import { embeddingModelLabel } from "../shared/embedding-config";
import { renderRetrievalSettings } from "./knowledge-retrieval-settings";
import { llmUsage } from "../shared/knowledge-llm-usage";
import { QueryAnalysisDetails } from "./knowledge-query-analysis-details";
import { AnswerMarkdown } from "./answer-markdown";
import { RetrievedChunks } from "./knowledge-retrieved-chunks";
export { chunkRetrievalDetails } from "./knowledge-retrieved-chunks";
import { ExecutionTable } from "./knowledge-execution-table";
import { DocumentPicker } from "./knowledge-document-picker";
import {
  emptyIndex,
  lifecycle,
  lexicalAvailable,
  type IndexState,
} from "./knowledge-document-state";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
import type { ChunkBatch } from "../shared/knowledge-chunk-config";
import { useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  IconButton,
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Stack,
  Switch,
  Tooltip,
  TextField,
  Typography,
} from "@mui/material";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import ChatBubbleOutline from "@mui/icons-material/ChatBubbleOutline";
import FormatQuoteOutlined from "@mui/icons-material/FormatQuoteOutlined";
import SegmentOutlined from "@mui/icons-material/SegmentOutlined";
import { KnowledgeCard } from "./knowledge-base-common";
import {
  ragConfig,
  retrievalModeLabel,
  type RagResult,
  type RagStats,
} from "../shared/knowledge-rag-config";
import { answerRequest, watchExecution } from "./knowledge-api";
import type { ProviderRegistry } from "../shared/provider-registry";
import type { AiModelAssignment } from "../shared/ai-configuration-contract";

const metric = (value: number | null | undefined) =>
  typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : "Unavailable";
const time = (value: number | null | undefined) =>
  value == null ? "Unavailable" : `${metric(value)} ms`;
export function RequestStatistics({ s }: { s: RagStats }) {
  const tokens = llmUsage(s);
  const mode = s.retrievalMode ?? "vector",
    embedding =
      s.embeddingModel != null ||
      s.embeddingTokens != null ||
      s.embeddingMs != null,
    conversational =
      s.llmMs != null || s.inputTokens != null || s.outputTokens != null;
  const configuration: { label: string; value: string; note?: string }[] = [
    { label: "Conversational provider", value: s.provider ?? "Unavailable" },
    {
      label: "Conversational model",
      value: s.returnedModel ?? s.model ?? "Unavailable",
    },
    ...(embedding
      ? [{ label: "Embedding model", value: embeddingModelLabel(s.embeddingModel) ?? "Unavailable" }]
      : []),
    { label: "Retrieval mode", value: retrievalModeLabel(s) },
    ...(s.enabled
      ? [
          { label: "Chunking strategy", value: s.strategy ?? "Unavailable" },
          ...(mode === "hybrid"
            ? [
                { label: "Vector Top K", value: metric(s.hybrid?.vectorTopK) },
                {
                  label: "Lexical Top K",
                  value: metric(s.hybrid?.lexicalTopK),
                },
                { label: "Final Top K", value: metric(s.hybrid?.finalTopK) },
              ]
            : [
                {
                  label: mode === "lexical" ? "Lexical Top K" : "Vector Top K",
                  value: metric(s.topK),
                },
              ]),
          ...(mode !== "lexical"
            ? [
                {
                  label: "Similarity threshold",
                  value:
                    s.threshold === null ? "Disabled" : metric(s.threshold),
                },
              ]
            : []),
        ]
      : []),
  ];
  if (s.analysis)
    configuration.push(
      { label: "Query Analysis", value: s.analysis.status },
      {
        label: "Analysis model",
        value: `${s.analysis.provider??"Unavailable"} / ${s.analysis.model??"Unavailable"}`,
        note: s.analysis.returnedModel
          ? `Returned model: ${s.analysis.returnedModel}`
          : undefined,
      },
    );
  const usage = [
    ...(embedding
      ? [
          {
            label: "Query embedding tokens",
            value: metric(s.embeddingTokens),
            note: s.embeddingTokenSource ?? undefined,
          },
        ]
      : []),
    ...(conversational
      ? [
          {
            label: "Conversational input tokens",
            value: metric(s.inputTokens),
          },
          {
            label: "Conversational output tokens",
            value: metric(s.outputTokens),
          },
          {
            label: "Total conversational tokens",
            value: metric(tokens.answerTotalTokens),
          },
        ]
      : []),
    ...(embedding || conversational
      ? [
          {
            label: "Usage reporting source",
            value:
              s.tokenUsageSource ??
              (s.inputTokens != null ||
              s.outputTokens != null ||
              s.answerTotalTokens != null
                ? "provider-reported"
                : !conversational
                  ? (s.embeddingTokenSource ?? "Unavailable")
                  : "Unavailable"),
          },
        ]
      : []),
  ];
  if (s.analysis)
    usage.push(
      {
        label: "Analysis input tokens",
        value: metric(s.analysis.usage?.inputTokens),
      },
      {
        label: "Analysis output tokens",
        value: metric(s.analysis.usage?.outputTokens),
      },
      {
        label: "Analysis total tokens",
        value: metric(s.analysis.usage?.totalTokens),
      },
    );
  if (s.analysis)
    usage.push(
      {
        label: "Overall LLM input tokens",
        value: metric(tokens.llmInputTokens),
      },
      {
        label: "Overall LLM output tokens",
        value: metric(tokens.llmOutputTokens),
      },
      { label: "Overall LLM tokens", value: metric(tokens.totalLlmTokens) },
    );
  const retrieval = [
    {
      label: "Document scope",
      value:
        s.selectionMode === "all"
          ? "All eligible documents"
          : s.selectionMode === "selected"
            ? "Selected documents"
            : "Unavailable",
    },
    { label: "Eligible document count", value: metric(s.eligibleDocuments) },
    { label: "Selected document count", value: metric(s.selectedCount) },
    { label: "Retrieved chunk count", value: metric(s.retrieved) },
    { label: "Final context chunk count", value: metric(s.contextIncluded) },
    {
      label: "Distinct source document count",
      value: metric(s.distinctSources),
    },
    ...(s.hybrid
      ? Object.entries(s.hybrid.outcomes).map(([mechanism, outcome]) => ({
          label: `${mechanism === "vector" ? "Vector" : "BM25"} retrieval outcome`,
          value: outcome.status,
          note:
            outcome.candidateCount == null
              ? undefined
              : `${metric(outcome.candidateCount)} candidates`,
        }))
      : []),
  ];
  const performance = [
    ...(embedding
      ? [{ label: "Question embedding duration", value: time(s.embeddingMs) }]
      : []),
    ...(s.enabled
      ? [
          {
            label: "Search duration",
            value: time(s.retrievalMs),
            note: s.hybrid ? "Combined hybrid retrieval stage" : undefined,
          },
        ]
      : []),
    ...(conversational
      ? [{ label: "LLM request duration", value: time(s.llmMs) }]
      : []),
    { label: "Total execution duration", value: time(s.totalMs) },
    {
      label: "Estimated total cost",
      value:
        s.totalCost == null
          ? "Unavailable"
          : `${metric(s.totalCost)} ${s.currency ?? "USD"}`,
    },
    ...(s.totalQuotationCount === undefined
      ? []
      : [
          { label: "Cited source count", value: metric(s.citedSourceCount) },
          {
            label: "Total quotation count",
            value: metric(s.totalQuotationCount),
          },
          {
            label: "Verified quotation count",
            value: metric(s.verifiedQuotationCount),
          },
          {
            label: "Unverified quotation count",
            value: metric(s.unverifiedQuotationCount),
          },
          {
            label: "Unverified quotation percentage",
            value:
              s.unverifiedQuotationPercentage == null
                ? "Not applicable (zero quotations)"
                : `${metric(s.unverifiedQuotationPercentage)}%`,
          },
        ]),
  ];
  if (s.analysis)
    performance.push(
      { label: "Analysis duration", value: time(s.analysis.durationMs) },
      {
        label: "Analysis cost",
        value:
          s.analysis.usage?.cost == null
            ? "Unavailable"
            : `${metric(s.analysis.usage.cost)} ${s.analysis.usage.currency ?? ""}`,
        note: s.analysis.usage?.costSource ?? undefined,
      },
    );
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="subtitle2" sx={{ mb: 1 }}>
        Request statistics
      </Typography>
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          gap: 1.5,
        }}
      >
        <ExecutionTable
          title="Configuration"
          rows={configuration}
          basis={200}
        />
        {!!usage.length && (
          <ExecutionTable title="Token Usage" rows={usage} basis={200} />
        )}
        {s.enabled && (
          <ExecutionTable title="Retrieval" rows={retrieval} basis={200} />
        )}
        <ExecutionTable title="Performance" rows={performance} basis={200} />
      </Box>
    </Box>
  );
}
export function AnswerContent({
  busy,
  result,
  stage,
}: {
  stage?: string;
  busy: boolean;
  result: RagResult | null;
}) {
  const [citationFocus, setCitationFocus] = useState<{
    ref: string;
    request: number;
  } | null>(null);
  return (
    <Stack spacing={2}>
      {result?.queryAnalysis?.enabled && (
        <Box component="details">
          <Typography
            component="summary"
            variant="subtitle2"
            sx={{ cursor: "pointer" }}
          >
            Query Analysis
          </Typography>
          <QueryAnalysisDetails snapshot={result.queryAnalysis} />
        </Box>
      )}
      <KnowledgeCard title="Answer" icon={<FormatQuoteOutlined />}>
        <Stack spacing={2} aria-live="polite" aria-busy={busy}>
          {busy ? (
            <>
              <LinearProgress />
              <Typography role="status">
                {stage === "analysis"
                  ? "Analyzing query…"
                  : stage === "retrieval"
                    ? "Retrieving evidence…"
                    : stage === "answer"
                      ? "Generating answer…"
                      : "Processing question…"}
              </Typography>
            </>
          ) : result ? (
            <>
              {(result.warning ?? result.stats?.hybrid?.warning) && (
                <Alert severity="warning">
                  {result.warning ?? result.stats?.hybrid?.warning}
                </Alert>
              )}
              {result.error ? (
                <Alert severity="error">{result.error}</Alert>
              ) : result.insufficient ? (
                <Alert severity="info">
                  {result.answer} {result.detail}
                </Alert>
              ) : (
                <AnswerMarkdown
                  text={result.answer ?? ""}
                  verifiedRefs={result.quotationValidation?.confirmed.map(
                    (q) => q.ref,
                  )}
                  unverifiedRefs={result.quotationValidation?.unverifiedReferences?.map(
                    (r) => r.ref,
                  )}
                  onCitation={(ref) =>
                    setCitationFocus((previous) => ({
                      ref,
                      request: (previous?.request ?? 0) + 1,
                    }))
                  }
                />
              )}
              {result.citationWarning && (
                <Alert severity="warning">{result.citationWarning}</Alert>
              )}
              {result.historyWarning && (
                <Alert severity="warning">{result.historyWarning}</Alert>
              )}
              {result.stats && <RequestStatistics s={result.stats} />}
            </>
          ) : (
            <Typography color="text.secondary">
              Submit a question to see the answer here.
            </Typography>
          )}
        </Stack>
      </KnowledgeCard>
      <KnowledgeCard title="Retrieved chunks" icon={<SegmentOutlined />}>
        <RetrievedChunks
          sources={result?.sources}
          stats={result?.stats}
          validation={result?.quotationValidation}
          focus={citationFocus}
        />
      </KnowledgeCard>
    </Stack>
  );
}
export function KnowledgeAnswer({
  docs = [],
  batches = [],
  index = emptyIndex,
  defaultModel,
  systemAssignment,
  registry,
}: {
  docs?: DocumentRecord[];
  batches?: ChunkBatch[];
  index?: IndexState;
  defaultModel: string;
  systemAssignment?: AiModelAssignment | null;
  registry: ProviderRegistry;
}) {
  const [question, setQuestion] = useState(""),
    [enabled, setEnabled] = useState(ragConfig.enabled),
    [selectedProvider, setProvider] = useState<string>(),
    [selectedModel, setModel] = useState<string>(),
    [result, setResult] = useState<RagResult | null>(null),
    [busy, setBusy] = useState(false),
    [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [parameterEdits, setParameterEdits] = useState<ApiParameter[]>();
  const provider = selectedProvider ?? (systemAssignment === undefined ? "openai" : systemAssignment?.providerId ?? "");
  const model = selectedModel ?? (systemAssignment === undefined ? defaultModel : systemAssignment?.modelId ?? "");
  const parameters = parameterEdits ?? (selectedProvider === undefined ? systemAssignment?.parameters : undefined);
  const parameterProblem = managerParameterProblem({ providerId: provider, model, registry, maxOutputTokens: ragConfig.maxOutputTokens, parameters });
  const { retrievalMode, setRetrievalMode, strategy, setStrategy, k, setK,
    lexicalK, setLexicalK, hybridVectorK, setHybridVectorK, hybridLexicalK,
    setHybridLexicalK, finalK, setFinalK, threshold, setThreshold,
    thresholdEnabled, setThresholdEnabled, effective } = useRetrievalSettings();
  const lock = useRef(false);
  const execution = useExecutionProgress();
  const [selection, setSelection] = useState<string[] | null>(null);
  const [queryAnalysis, setQueryAnalysis] = useState(false);
  const [stage, setStage] = useState("preflight");
  const selectedIds = docs
    .filter(
      (d) =>
        (retrievalMode !== "vector"
          ? lexicalAvailable(d, strategy, batches)
          : lifecycle(d, strategy, batches, index).available) &&
        (selection === null || selection.includes(d.document_id)),
    )
    .map((d) => d.document_id);
  const noScope = enabled && !selectedIds.length;
  const models = registry.modelOptionsFor(provider);
  const endpointSupported =
    registry.endpointFor(provider) === registry.originalEndpointFor(provider);
  const invalidValue = (value: string) =>
    !Number.isInteger(Number(value)) ||
    Number(value) < 1 ||
    Number(value) > ragConfig.maxTopK;
  const invalidK =
    enabled &&
    (retrievalMode === "hybrid"
      ? [hybridVectorK, hybridLexicalK, finalK].some(invalidValue)
      : invalidValue(retrievalMode === "lexical" ? lexicalK : k));
  const questionText = question.trim();
  const canAsk =
    !!questionText &&
    !busy &&
    !noScope &&
    endpointSupported &&
    !invalidK &&
    !parameterProblem &&
    !!model;
  async function ask() {
    if (lock.current || !canAsk) return;
    lock.current = true;
    setBusy(true);
    const observer = execution.start();
    setResult(null);
    setStage("preflight");
    const effectiveAnalysis = enabled && queryAnalysis;
    const executionId = effectiveAnalysis ? crypto.randomUUID() : undefined;
    const stop = executionId ? watchExecution(executionId, setStage) : () => {};
    try {
      setResult(
        await answerRequest({
          question: questionText,
          enabled,
          queryAnalysis: effectiveAnalysis,
          ...(executionId ? { executionId } : {}),
          ...effective,
          documentIds: enabled && selection !== null ? selectedIds : null,
          threshold: enabled ? effective.threshold : null,
          ...(systemAssignment && selectedProvider === undefined && parameterEdits === undefined
            ? {} : { provider, model, ...(parameters && {parameters}) }),
        },observer.signal,observer),
      );
    } catch {
      setResult({
        error:
          observer.signal?.aborted ? "Generation stopped." : "Could not reach the Knowledge Base backend. Check the connection before retrying.",
        sources: [],
      });
    } finally {
      execution.finish(observer);
      stop();
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "1fr",
          md: "minmax(270px,.5fr) minmax(0,1.5fr)",
        },
        gap: 2,
        alignItems: "start",
      }}
    >
      <Stack spacing={1}>
        <KnowledgeCard
          title="Question"
          icon={<ChatBubbleOutline />}
          aside={
            <Tooltip title="Model Settings">
              <IconButton
                size="small"
                aria-label="Open Model Settings"
                aria-haspopup="dialog"
                aria-expanded={modelSettingsOpen}
                aria-controls={
                  modelSettingsOpen ? "rag-model-settings" : undefined
                }
                onClick={() => setModelSettingsOpen(true)}
              >
                <SettingsOutlined fontSize="small" />
              </IconButton>
            </Tooltip>
          }
        >
          <Stack spacing={1}>
            <TextField
              disabled={busy}
              multiline
              minRows={3}
              label="Your question"
              value={question}
              onChange={(e) => {
                setQuestion(e.target.value);
                setResult(null);
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  (e.ctrlKey || e.metaKey) &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void ask();
                }
              }}
            />
            <DocumentPicker
              docs={docs}
              retrievalMode={retrievalMode}
              strategy={strategy}
              index={index}
              batches={batches}
              selection={selection}
              change={(v) => {
                setSelection(v);
                setResult(null);
              }}
              disabled={!enabled || busy}
            />
            <Stack direction="row" alignItems="center">
              <FormControlLabel
                label="Query Analysis"
                control={
                  <Switch
                    checked={queryAnalysis}
                    disabled={!enabled || busy}
                    onChange={(_, value) => {
                      setQueryAnalysis(value);
                      setResult(null);
                    }}
                  />
                }
              />
            </Stack>
            <Stack
              direction="row"
              justifyContent="space-between"
              alignItems="center"
            >
              <FormControlLabel
                control={
                  <Switch
                    checked={enabled}
                    disabled={busy}
                    onChange={(_, v) => {
                      setEnabled(v);
                      setResult(null);
                    }}
                  />
                }
                label="Enable RAG"
              />
              {busy ? <Button onClick={execution.stop}>Stop</Button> : <Button
                disabled={!canAsk}
                variant="contained"
                onClick={() => void ask()}
              >
                Ask
              </Button>}
            </Stack>
            {busy && <ExecutionProgressView value={execution.progress.current} />}
            {!endpointSupported && (
              <Alert severity="warning">
                The saved conversational connection requires the provider’s
                standard endpoint.
              </Alert>
            )}
          </Stack>
          <ModelSettingsDialog id="rag-model-settings" title="Model Settings" open={modelSettingsOpen}
            onClose={() => setModelSettingsOpen(false)}>
            <Stack spacing={1.5}>
              <TextField
                select
                fullWidth
                disabled={busy}
                label="Conversational provider"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setParameterEdits(undefined);
                  setModel("");
                  setResult(null);
                }}
              >
                {registry
                  .executionOptions()
                  .map((p) => (
                    <MenuItem key={p.id} value={p.id}>
                      {p.label}
                    </MenuItem>
                  ))}
              </TextField>
              <TextField
                fullWidth
                select
                disabled={busy}
                label="Conversational model"
                value={model}
                onChange={(e) => {
                  setProvider(provider);
                  setModel(e.target.value);
                  setParameterEdits(undefined);
                  setResult(null);
                }}
              >
                {models.map((id) => (
                  <MenuItem key={id} value={id}>
                    {id}
                  </MenuItem>
                ))}
              </TextField>
              {parameterProblem && <Alert severity="warning">{parameterProblem}</Alert>}
              <ModelParametersEditor registry={registry} settings={{ provider, model, parameters }}
                onChange={settings => { setParameterEdits(settings.parameters); setResult(null); }} />
            </Stack>
          </ModelSettingsDialog>
        </KnowledgeCard>
        {renderRetrievalSettings({enabled,busy,strategy,setStrategy,retrievalMode,setRetrievalMode,k,setK,lexicalK,setLexicalK,hybridVectorK,setHybridVectorK,hybridLexicalK,setHybridLexicalK,finalK,setFinalK,threshold,setThreshold,thresholdEnabled,setThresholdEnabled,setResult})}
      </Stack>
      <AnswerContent busy={busy} result={result} stage={stage} />
    </Box>
  );
}
