import { ModelParametersEditor } from "./model-parameters-editor";
import type { ProviderRegistry } from "../shared/provider-registry";
import {
  embeddingConnection,
  verifyEmbeddingConnection,
  failEmbeddingConnection,
  embeddingConnectionFailure,
  type EmbeddingConnection,
} from "./knowledge-embedding-connection";
import { indexing as working } from "./knowledge-document-state";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  IconButton,
  MenuItem,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
  Tooltip,
} from "@mui/material";
import PowerOutlined from "@mui/icons-material/PowerOutlined";
import PowerOffOutlined from "@mui/icons-material/PowerOffOutlined";
import { credentials } from "./saved-credentials";
import { KnowledgeCard } from "./knowledge-base-common";
import { indexRequest } from "./knowledge-api";
import {
  collections,
  defaultEmbeddingModel,
  embeddingModels,
  embeddingProfile,
  type EmbeddingModel,
} from "../shared/embedding-config";
import {
  strategies,
  type Strategy,
  type ChunkBatch,
} from "../shared/knowledge-chunk-config";
interface Quote {
  ticket?: string;
  strategy: Strategy;
  collection: string;
  model: EmbeddingModel;
  total: number;
  required: number;
  indexed: number;
  reusable: number;
  tokens: number;
  cost: number;
  documents: { title: string; batch: string }[];
}
interface Receipt {
  actualTokens: number | null;
  durationMs: number;
  cost: number | null;
  dimensions: number;
  verifiedAt: string;
}
interface Job {
  id: string;
  document_id: string;
  batch_id: string;
  strategy: Strategy;
  model: EmbeddingModel;
  dimensions: number;
  collection: string;
  status: string;
  expected: number;
  verified: number;
  uploaded: number;
  requests: number;
  generated: number;
  reused: number;
  tokens: number | null;
  cost: number | null;
  duration_ms: number;
  averageMs: number | null;
  error: string | null;
  indexed_at: string | null;
  cleanup: number;
  busy?: boolean;
}
interface Snapshot {
  jobs: Job[];
  eligible?: { batch_id: string }[];
  checks: Partial<Record<EmbeddingModel, Receipt>>;
  retiredCleanup?: { retained: number; failed: number };
}
const money = (n: number | null) =>
  n === null ? "Unavailable" : "$" + n.toFixed(8);
const msg = (e: unknown) =>
  e instanceof Error ? e.message : "Indexing service unavailable.";
const providerConfiguration = {
  provider: "openai",
  endpoint: "https://api.openai.com/v1",
};
const localProviderConfiguration = { provider: "ollama", endpoint: "/api/providers/ollama" };
const providerName = (model: EmbeddingModel) => embeddingProfile(model)?.provider === "ollama" ? "Ollama" : "OpenAI";
const unverifiedConnection = {
  status: "unverified" as const,
  label: "Embedding connection not verified.",
};
const verifiedConnection = {
  status: "connected" as const,
  label:
    "Connected: OpenAI model access verified without generating embeddings.",
};
const verifiedOllamaConnection = { status: "connected" as const, label: "Connected: local Ollama model discovered." };
const unavailableModel =
  "The selected embedding model is unavailable for this OpenAI account.";
export function IndexConfirmation({
  quote,
  busy,
  cancel,
  confirm,
}: {
  quote: Quote;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const profile = embeddingProfile(quote.model);
  return (
    <Dialog
      open
      onClose={busy ? undefined : cancel}
      aria-labelledby="index-confirm"
    >
      <DialogTitle id="index-confirm">Confirm indexing</DialogTitle>
      <DialogContent>
        <Stack spacing={1}>
          <Typography>
            {quote.documents.map((x) => x.title).join(", ")}
          </Typography>
          <Typography>
            {quote.strategy} · {providerName(quote.model)} · {profile?.modelId} ·{" "}
            {profile?.dimensions} dimensions
          </Typography>
          <Typography>{quote.collection}</Typography>
          <Typography>
            {quote.total} chunks · {quote.reusable} reusable · {quote.required}{" "}
            new embeddings
          </Typography>
          <Typography>
            {quote.tokens} estimated input tokens · {money(quote.cost)}{" "}
            estimated USD
          </Typography>
          <Typography variant="body2">
            Confirmation sends uncached chunk text to {providerName(quote.model)}. After
            verification, superseded points owned by these documents may be
            removed.
          </Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button disabled={busy} variant="contained" onClick={confirm}>
          Confirm indexing
        </Button>
      </DialogActions>
    </Dialog>
  );
}
export function IndexResults({
  jobs,
  names = {},
}: {
  jobs: Job[];
  names?: Record<string, string>;
}) {
  return (
    <Stack spacing={1}>
      {jobs.map((j) => (
        <Box key={j.id}>
          <Typography variant="subtitle2">
            {names[j.batch_id] && names[j.batch_id] + " · "}
            {j.status} · {j.verified}/{j.expected} verified · {j.uploaded}{" "}
            uploaded
          </Typography>
          {working(j.status) && <LinearProgress aria-label={j.status} />}
          <Typography variant="caption" display="block">
            {j.requests} API requests · {j.generated} generated · {j.reused}{" "}
            reused · {j.tokens ?? "Unavailable"} reported input tokens ·{" "}
            {money(j.cost)} estimated · {j.duration_ms} ms total ·{" "}
            {j.averageMs === null ? "—" : Math.round(j.averageMs)} ms/request
            {j.indexed_at && " · Indexed " + j.indexed_at}
          </Typography>
          {j.error && <Alert severity="warning">{j.error}</Alert>}
        </Box>
      ))}
    </Stack>
  );
}
export function IndexPanel({
  batches,
  docIds,
  strategy,
  comparison,
  selectedModel,
  onModelChange,
  systemAssigned = false,
  registry,
}: {
  batches: ChunkBatch[];
  docIds: string[];
  strategy: Strategy;
  comparison: boolean;
  selectedModel?: EmbeddingModel;
  onModelChange?: (model: EmbeddingModel) => void;
  systemAssigned?: boolean;
  registry?: ProviderRegistry;
}) {
  const local = !!selectedModel && embeddingProfile(selectedModel)?.provider === "ollama";
  const configuration = local ? localProviderConfiguration : providerConfiguration;
  const checkingAccess = local ? "Verifying local Ollama model access…" : "Verifying OpenAI model access…";
  const verifiedAccess = local ? verifiedOllamaConnection : verifiedConnection;
  const unavailable = local ? "The assigned embedding model is unavailable in Ollama." : unavailableModel;
  const [localModel, setLocalModel] = useState<EmbeddingModel>(
      defaultEmbeddingModel,
    ),
    [models, setModels] = useState<string[]>(),
    [state, setState] = useState<Snapshot>({ jobs: [], checks: {} }),
    [estimate, setEstimate] = useState<Quote>(),
    [quote, setQuote] = useState<Quote>(),
    [connectionCheck, setConnectionCheck] = useState(0),
    [credential, setCredential] = useState(
      () => local ? undefined : credentials.getSnapshot().openai,
    ),
    [connection, setConnection] = useState<{
      status: "unverified" | "loading" | "connected" | "failed";
      label: string;
    }>(() => {
      const cached = embeddingConnection(configuration, credential);
      if (cached.pending)
        return { status: "loading", label: checkingAccess };
      if (cached.error) return { status: "failed", label: cached.error };
      if (cached.models)
        return cached.models.includes(selectedModel ?? localModel)
          ? verifiedAccess
          : { status: "failed", label: unavailable };
      return unverifiedConnection;
    }),
    [indexConnection, setIndexConnection] = useState<{
      scope: string;
      ok: boolean;
      label: string;
    }>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const model = selectedModel ?? localModel;
  const actionInFlight = useRef(false);
  const connectionEpoch = useRef(0);
  const connectionRequest = useRef<EmbeddingConnection | null>(null);
  const manualCheck = useRef(0);
  const indexRequestState = useRef<{
    scope: string;
    promise: Promise<unknown>;
  } | null>(null);
  const connectionScope =
    configuration.provider + "/" + configuration.endpoint;
  const providerState = embeddingConnection(configuration, credential);
  const indexScope = `${strategy}/${model}/${connectionCheck}`;
  const latestIndexScope = useRef(indexScope);
  latestIndexScope.current = indexScope;
  const latestConnection = useRef({
    scope: connectionScope,
    credential,
    model,
  });
  latestConnection.current = { scope: connectionScope, credential, model };
  const priorCredential = useRef(credential);
  const previousErrors = useRef<Map<string, string | null> | null>(null);
  const observeSnapshot = useRef((_snapshot: Snapshot) => {});
  observeSnapshot.current = (snapshot) => {
    const previous = previousErrors.current;
    previousErrors.current = new Map(snapshot.jobs.map((j) => [j.id, j.error]));
    if (!previous) return;
    const indexFailed = snapshot.jobs.find(
      (j) =>
        j.strategy === strategy &&
        j.model === model &&
        j.error &&
        previous.get(j.id) !== j.error &&
        /Qdrant/i.test(j.error),
    );
    if (indexFailed?.error)
      setIndexConnection({
        scope: indexScope,
        ok: false,
        label: indexFailed.error,
      });
    const failed = snapshot.jobs.find(
      (j) =>
        j.model === model &&
        j.error &&
        previous.get(j.id) !== j.error &&
        embeddingConnectionFailure(j.error),
    );
    if (failed?.error) {
      connectionEpoch.current++;
      failEmbeddingConnection(providerState, failed.error);
      setConnection({ status: "failed", label: failed.error });
    }
  };
  const setModel = onModelChange ?? setLocalModel;
  const scoped = state.jobs.filter((j) => docIds.includes(j.document_id)),
    selected = scoped.filter(
      (j) => j.strategy === strategy && j.model === model,
    );
  const active = state.jobs.some((j) => j.busy || working(j.status)),
    eligible = batches.filter(
      (b) =>
        b.active &&
        b.strategy === strategy &&
        b.integrity === "Passed" &&
        b.status === "Approved",
    );
  const selection = eligible
      .map((b) => b.batch_id)
      .sort()
      .join(","),
    version = state.jobs
      .map((j) => [j.id, j.status, j.generated, j.verified].join("/"))
      .join(",");
  const refresh = useCallback(async () => {
    const snapshot = await indexRequest<Snapshot>();
    observeSnapshot.current(snapshot);
    setState(snapshot);
  }, []);
  useEffect(() => {
    if (local) return;
    const update = () => setCredential(credentials.getSnapshot().openai);
    update();
    return credentials.subscribe(update);
  }, [local]);
  useEffect(() => {
    if (priorCredential.current !== credential) {
      priorCredential.current = credential;
      setState((previous) => ({ ...previous, checks: {} }));
    }
  }, [credential]);
  useEffect(() => {
    let mounted = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const snapshot = await indexRequest<Snapshot>();
        if (mounted) {
          observeSnapshot.current(snapshot);
          setState(snapshot);
        }
      } catch (e) {
        if (mounted) setError(msg(e));
      }
      if (mounted) timer = setTimeout(poll, active ? 400 : 5000);
    }
    void poll();
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [active]);
  useEffect(() => {
    const controller = new AbortController();
    setQuote(undefined);
    setEstimate(undefined);
    setError("");
    if (selection && !comparison)
      indexRequest<Quote>(
        "/estimate",
        { model, strategy, batches: selection.split(",") },
        controller.signal,
      )
        .then(setEstimate)
        .catch((e) => {
          if (!controller.signal.aborted) setError(msg(e));
        });
    return () => controller.abort();
  }, [selection, strategy, model, comparison, version, credential]);
  useEffect(() => {
    let current = true;
    if (comparison) return;
    setIndexConnection(undefined);
    let request = indexRequestState.current;
    if (!request || request.scope !== indexScope) {
      request = {
        scope: indexScope,
        promise: indexRequest(
          "/connection",
          { strategy, model },
          AbortSignal.timeout(45000),
        ),
      };
      indexRequestState.current = request;
    }
    void request.promise.then(
      () => {
        if (current)
          setIndexConnection({
            scope: indexScope,
            ok: true,
            label: "Qdrant index ready.",
          });
      },
      (error) => {
        if (current)
          setIndexConnection({
            scope: indexScope,
            ok: false,
            label: msg(error),
          });
      },
    );
    return () => {
      current = false;
    };
  }, [strategy, model, comparison, indexScope]);
  useEffect(() => {
    const epoch = ++connectionEpoch.current;
    let current = true;
    const force = manualCheck.current !== connectionCheck;
    manualCheck.current = connectionCheck;
    if (comparison) return;
    const isCurrent = () =>
      current &&
      epoch === connectionEpoch.current &&
      latestConnection.current.scope === connectionScope &&
      latestConnection.current.credential === credential &&
      latestConnection.current.model === model;
    connectionRequest.current = providerState;
    if (
      credential?.presencePending ||
      credential?.verification === "checking"
    ) {
      setModels(undefined);
      setConnection({
        status: "loading",
        label: "Waiting for credential verification…",
      });
      return;
    }
    if (credential?.saved === false) {
      setModels(undefined);
      setConnection({
        status: "unverified",
        label: "No saved OpenAI connection. Configure OpenAI in Providers.",
      });
      return;
    }
    if (
      !force &&
      !providerState.pending &&
      !providerState.error &&
      providerState.models?.includes(model)
    ) {
      setModels(providerState.models);
      setConnection(verifiedAccess);
      return;
    }
    setConnection({
      status: "loading",
      label: checkingAccess,
    });
    const refreshModel =
      !!providerState.models && !providerState.models.includes(model);
    void verifyEmbeddingConnection(
      providerState,
      async () => {
        const result = await indexRequest<{ models: string[] }>(
          "/discover",
          {},
          AbortSignal.timeout(45000),
        );
        return result.models;
      },
      force || refreshModel,
    ).then(
      (models) => {
        if (isCurrent()) {
          setModels(models);
          setConnection(
            models.includes(model)
              ? verifiedAccess
              : { status: "failed", label: unavailable },
          );
        }
      },
      (error) => {
        if (isCurrent()) setConnection({ status: "failed", label: msg(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [
    model,
    comparison,
    connectionCheck,
    credential,
    connectionScope,
    providerState,
    checkingAccess,
    verifiedAccess,
    unavailable,
  ]);
  const providerConnected =
    connection.status === "connected" &&
    !providerState.error &&
    providerState.models?.includes(model) === true;
  const connected =
    providerConnected &&
    indexConnection?.scope === indexScope &&
    indexConnection.ok;
  async function action(fn: () => Promise<void>) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(msg(e));
      if (
        latestConnection.current.scope === connectionScope &&
        latestConnection.current.credential === credential &&
        latestConnection.current.model === model &&
        embeddingConnectionFailure(msg(e))
      ) {
        connectionEpoch.current++;
        failEmbeddingConnection(providerState, msg(e));
        setConnection({ status: "failed", label: msg(e) });
      }
      if (latestIndexScope.current === indexScope && /Qdrant/i.test(msg(e)))
        setIndexConnection({ scope: indexScope, ok: false, label: msg(e) });
      // A failed remote operation still persists a recoverable partial result.
      try {
        await refresh();
      } catch {
        /* Keep the original actionable error. */
      }
    } finally {
      actionInFlight.current = false;
      setBusy(false);
    }
  }
  const tools = (
    <Stack direction="row" gap={1} flexWrap="wrap">
      <Button
        disabled={busy || active || !docIds.length}
        aria-busy={busy || active}
        onClick={() => {
          if (
            window.confirm(
              "Reconcile indexes for the selected documents and strategies? Remove obsolete owned points and restore approved points using cached embeddings only. Missing embeddings require explicit generation. No provider requests will be made.",
            )
          )
            void action(async () => {
              await indexRequest("/reconcile", {
                confirm: true,
                documents: docIds,
                ...(comparison ? {} : { strategy }),
              });
            });
        }}
      >
        Reconcile stored indexes
      </Button>
      {Boolean(state.retiredCleanup?.retained) && (
        <Typography variant="caption">
          Retained cleanup receipts can be retried after delayed remote writes.
        </Typography>
      )}
      {state.jobs.some((j) => j.cleanup) && (
        <Typography color="warning.dark">Point cleanup pending.</Typography>
      )}
      {(state.jobs.some((j) => j.cleanup) ||
        Boolean(state.retiredCleanup?.retained)) && (
        <Button
          color="warning"
          disabled={busy || active}
          onClick={() => {
            if (
              window.confirm(
                "Remove only the recorded superseded or deleted document points?",
              )
            )
              void action(async () => {
                await indexRequest("/cleanup", { confirm: true });
              });
          }}
        >
          Retry confirmed cleanup
        </Button>
      )}
    </Stack>
  );
  if (comparison)
    return (
      <KnowledgeCard title="Vector indexes">
        <TableContainer>
          <Table size="small" aria-label="Index comparison">
            <TableHead>
              <TableRow>
                {["Metric", ...strategies].map((t) => (
                  <TableCell key={t}>{t}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {(() => {
                const cols = strategies.map((s) => {
                  const bs = batches.filter(
                      (b) => b.active && b.strategy === s,
                    ),
                    js = scoped.filter((j) => j.strategy === s),
                    current = js.filter((j) =>
                      bs.some((b) => b.batch_id === j.batch_id),
                    ),
                    total = bs.reduce((n, b) => n + (b.summary?.count ?? 0), 0),
                    indexed = current
                      .filter((j) => j.status === "Indexed")
                      .reduce((n, j) => n + j.verified, 0);
                  return [
                    total,
                    bs
                      .filter((b) => b.status === "Approved")
                      .reduce((n, b) => n + (b.summary?.count ?? 0), 0),
                    indexed,
                    total - indexed,
                    current
                      .filter((j) =>
                        ["Failed", "Partially Indexed"].includes(j.status),
                      )
                      .reduce((n, j) => n + j.expected - j.verified, 0),
                    js
                      .filter((j) => j.status === "Outdated")
                      .reduce((n, j) => n + j.expected, 0),
                    [
                      ...new Set(
                        current.map((j) => (embeddingProfile(j.model)?.modelId ?? j.model) + " · " + j.dimensions),
                      ),
                    ].join(", ") || "—",
                    js.some((j) => j.tokens === null)
                      ? "Unavailable"
                      : js.reduce((n, j) => n + (j.tokens ?? 0), 0),
                    money(
                      js.some((j) => j.cost === null)
                        ? null
                        : js.reduce((n, j) => n + (j.cost ?? 0), 0),
                    ),
                    js.reduce((n, j) => n + j.duration_ms, 0) + " ms",
                    [...new Set(js.map(j => j.collection))].join(", ") || collections[s],
                    [...new Set(js.map((j) => j.status))].join(", ") ||
                      "Not Indexed",
                  ];
                });
                return [
                  "Total chunks",
                  "Approved",
                  "Indexed",
                  "Pending indexing",
                  "Failed / incomplete",
                  "Outdated",
                  "Model · dimensions",
                  "Reported input tokens",
                  "Estimated cost from usage (USD)",
                  "Total indexing time",
                  "Collection",
                  "Status",
                ].map((label, i) => (
                  <TableRow key={label}>
                    <TableCell>{label}</TableCell>
                    {cols.map((c, k) => (
                      <TableCell key={k}>{c[i]}</TableCell>
                    ))}
                  </TableRow>
                ));
              })()}
            </TableBody>
          </Table>
        </TableContainer>
        {tools}
        {error && <Alert severity="error">{error}</Alert>}
        <Box component="details">
          <Box component="summary">Indexing history</Box>
          <IndexResults
            jobs={scoped}
            names={Object.fromEntries(
              batches.map((b) => [b.batch_id, b.file_name]),
            )}
          />
        </Box>
      </KnowledgeCard>
    );
  const receipt = state.checks[model];
  const generateDisabled =
    !estimate ||
    !connected ||
    !receipt ||
    busy ||
    active ||
    estimate.total === estimate.indexed;
  const generateHint =
    [error, ...new Set(selected.map((j) => j.error).filter(Boolean))]
      .filter(Boolean)
      .join("\n") ||
    (active
      ? "Indexing is already in progress."
      : !eligible.length
        ? "Approve chunks before generating."
        : !connected
          ? providerConnected
            ? (indexConnection?.label ?? "Checking Qdrant index readiness.")
            : connection.status === "failed"
              ? connection.label
              : "Verify the embedding connection using the plug icon."
          : !receipt
            ? "Embedding execution verification is required before generation."
            : !estimate
              ? "Preparing the indexing estimate."
              : estimate.total === estimate.indexed
                ? "All selected chunks are already indexed."
                : "");
  return (
    <>
      <KnowledgeCard
        title="Embeddings and indexing"
        aside={
          <Tooltip
            title={
              connection.status === "connected" && !providerConnected
                ? "Embedding connection not verified."
                : connection.label
            }
          >
            <span>
              <IconButton
                size="small"
                aria-label="Verify embedding connection"
                aria-busy={connection.status === "loading"}
                disabled={connection.status === "loading" || busy}
                onClick={() => {
                  if (connectionRequest.current?.pending) return;
                  if (credential?.saved === false) {
                    setConnection({
                      status: "failed",
                      label:
                        "No saved OpenAI connection. Configure OpenAI in Providers.",
                    });
                    return;
                  }
                  setConnectionCheck((n) => n + 1);
                }}
                color={
                  providerConnected
                    ? "success"
                    : connection.status === "failed"
                      ? "error"
                      : "default"
                }
              >
                {connection.status === "loading" ? (
                  <CircularProgress
                    size={20}
                    aria-label="Verifying embedding connection"
                  />
                ) : connection.status === "failed" ? (
                  <PowerOffOutlined />
                ) : (
                  <PowerOutlined
                    sx={
                      !providerConnected
                        ? { color: "text.disabled" }
                        : undefined
                    }
                  />
                )}
              </IconButton>
            </span>
          </Tooltip>
        }
      >
        <Stack spacing={1.5}>
          <TextField
            select
            value={configuration.provider}
            label="Embedding provider"
            disabled={systemAssigned}
            sx={{ maxWidth: 350 }}
          >
            <MenuItem value={configuration.provider}>{providerName(model)}</MenuItem>
          </TextField>
          <TextField
            select
            value={model}
            label="Embedding model"
            disabled={systemAssigned}
            sx={{ maxWidth: 350 }}
            onChange={(e) => setModel(e.target.value as EmbeddingModel)}
          >
            {(systemAssigned ? [model] : Object.keys(embeddingModels)).map((m) => (
              <MenuItem
                key={m}
                value={m}
                disabled={!!models && !models.includes(m)}
              >
                {embeddingProfile(m)?.modelId ?? m}
              </MenuItem>
            ))}
          </TextField>
          {registry && <ModelParametersEditor registry={registry} embedding
            settings={{ provider: configuration.provider, model: embeddingProfile(model)?.modelId ?? model }} />}
          <Tooltip title={generateHint} describeChild>
            <span
              style={{ display: "block" }}
              tabIndex={generateDisabled ? 0 : undefined}
            >
              <Button
                variant="contained"
                fullWidth
                disabled={generateDisabled}
                onClick={() =>
                  void action(async () =>
                    setQuote(
                      await indexRequest<Quote>("/quote", {
                        strategy,
                        model,
                        batches: selection.split(","),
                      }),
                    ),
                  )
                }
              >
                Generate
              </Button>
            </span>
          </Tooltip>
        </Stack>
      </KnowledgeCard>
      {quote && (
        <IndexConfirmation
          quote={quote}
          busy={busy}
          cancel={() => setQuote(undefined)}
          confirm={() =>
            void action(async () => {
              const ticket = quote.ticket;
              setQuote(undefined);
              await indexRequest("/confirm", { confirm: true, ticket });
            })
          }
        />
      )}
    </>
  );
}
