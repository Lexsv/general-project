import { StatisticsViewSelector } from './knowledge-statistics';
import { QueryHistoryView } from './knowledge-query-history-view';
import { KnowledgeExplorer } from "./knowledge-explorer";
import { defaultEmbeddingModel, isEmbeddingModel, ollamaEmbeddingKey, type EmbeddingModel } from "../shared/embedding-config";
import { ollamaEmbeddingDimensions } from "../shared/ollama-protocol";
import {
  emptyIndex,
  indexing,
  type IndexState,
} from "./knowledge-document-state";
import { indexRequest } from "./knowledge-api";
import { IndexPanel } from "./knowledge-index-panel";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import { KnowledgeAnswer } from "./knowledge-base-answer";
import { DocumentToolbar, ChunkingSettings } from "./knowledge-base-chunks";
import { DocumentManager, UploadDocuments } from "./knowledge-base-documents";

import { defaults, type Strategy } from "./knowledge-base-data";
import { StoredComparison } from "./knowledge-stored-comparison";
import { StoredChunks, workingBatch } from "./knowledge-stored-chunks";
import type { ChunkBatch } from "../shared/knowledge-chunk-config";
import { chunkRequest, documentsRequest } from "./knowledge-api";
import { isProcessing, type DocumentRecord } from "../shared/knowledge-ingestion";
import type { ProviderRegistry } from "../shared/provider-registry";
import type { AiModelAssignment } from "../shared/ai-configuration-contract";
import type { KnowledgeView } from "./labs-navigation";
export function confirmRegeneration(strategy: Strategy, hasExisting: boolean, confirm: (message: string) => boolean) {
  return !hasExisting || confirm(
    "Regenerate existing " + strategy + " batches in this scope? A successful replacement removes the previous chunks and approval, retires their index, and removes obsolete vectors and unreferenced cached embeddings. If vector cleanup fails, it remains pending for retry. New chunks require review and approval and may require new embedding and indexing costs.",
  );
}
export function KnowledgeBaseWorkspace({
  registry,
  defaultModel,
  answerAssignment,
  embeddingAssignment,
  active = true,
  view,
}: {
  registry: ProviderRegistry;
  defaultModel: string;
  answerAssignment?: AiModelAssignment | null;
  embeddingAssignment?: AiModelAssignment | null;
  active?: boolean;
  view: KnowledgeView | null;
}) {
  const [statsView,setStatsView]=useState<"index"|"history">("index");
  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [chunksOpened, setChunksOpened] = useState(false);
  useEffect(() => {
    if (active && view === "chunks") setChunksOpened(true);
  }, [active, view]);
  const [statsDoc, setStatsDoc] = useState<DocumentRecord | null>(null);
  const [dialog, setDialog] = useState<"upload" | null>(null);
  const [strategy, setStrategy] = useState<Strategy>("Fixed Size"),
    [settings, setSettings] = useState(defaults);
  const [inspectedDocument, setInspectedDocument] = useState("all");
  const [batches, setBatches] = useState<ChunkBatch[]>([]),
    [busy, setBusy] = useState(false),
    [actionError, setActionError] = useState("");
  const [index, setIndex] = useState<IndexState>(emptyIndex);
  const [localEmbeddingModel, setEmbeddingModel] = useState<EmbeddingModel>(defaultEmbeddingModel);
  useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  const ollama = registry.get("ollama");
  const localAssignedId = embeddingAssignment?.providerId === "ollama" ? embeddingAssignment.modelId : undefined;
  const dimensions = localAssignedId ? ollamaEmbeddingDimensions(ollama?.ollamaModel?.(localAssignedId)) : undefined;
  useEffect(() => {
    if (active && view === "chunks" && localAssignedId)
      void ollama?.discover?.(true).catch(() => {});
  }, [active, view, localAssignedId, ollama]);
  const embeddingModel = embeddingAssignment === undefined ? localEmbeddingModel :
    embeddingAssignment?.providerId === "openai" && isEmbeddingModel(embeddingAssignment.modelId)
      ? embeddingAssignment.modelId : localAssignedId && dimensions ? ollamaEmbeddingKey(localAssignedId, dimensions) : null;
  const workspace = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const serial = ++request.current;
    try {
      const [rows, results, snapshot] = await Promise.all([
        documentsRequest<DocumentRecord[]>(),
        chunkRequest<ChunkBatch[]>(),
        indexRequest<IndexState>(),
      ]);
      if (serial !== request.current) return;
      setIndex({ ...snapshot, eligible: snapshot.eligible ?? [] });
      setDocs(rows);
      setBatches(results);
      setLoaded(true);
      setError("");
      setInspectedDocument((v) =>
        v === "all" || rows.some((d) => d.document_id === v) ? v : "all",
      );
    } catch (e) {
      if (serial === request.current)
        setError(e instanceof Error ? e.message : "Could not load documents.");
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    void refresh();
    return () => {
      request.current++;
    };
  }, [refresh, view, active]);
  const pending =
    docs.some((d) => isProcessing(d.processing_status)) ||
    batches.some((b) => workingBatch(b.status));
  useEffect(() => {
    const t = setInterval(
      () => {
        if (!document.hidden && workspace.current?.getClientRects().length)
          void refresh();
      },
      pending || index.jobs.some((j) => indexing(j.status)) ? 400 : 3500,
    );
    return () => clearInterval(t);
  }, [pending, refresh, index.jobs.some((j) => indexing(j.status))]);
  const scope = docs.filter((d) => inspectedDocument === "all" || d.document_id === inspectedDocument);
  const ready = scope.filter((d) => d.processing_status === "Ready");
  const scoped = batches.filter((b) =>
    scope.some((d) => d.document_id === b.document_id),
  );
  const selected = scoped.filter((b) => b.strategy === strategy);
  const generating = selected.some((b) => workingBatch(b.status));
  async function generateMissing(ids: string[], selected: readonly Strategy[]) {
    const errors: string[] = [];
    for (const id of ids)
      for (const s of selected) {
        if (
          batches.some(
            (b) =>
              b.document_id === id &&
              b.strategy === s &&
              (workingBatch(b.status) ||
                (b.active && b.integrity === "Passed")),
          )
        )
          continue;
        try {
          await chunkRequest("", {
            document_id: id,
            strategy: s,
            settings: settings[s],
            onlyMissing: true,
          });
        } catch (e) {
          errors.push(
            s + " · " + (e instanceof Error ? e.message : "Generation failed."),
          );
        }
      }
    await refresh();
    if (errors.length) throw Error(errors.join(" "));
  }
  async function act(batchId?: string, retry?: ChunkBatch) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      if (batchId) await chunkRequest("/" + batchId + "/approve", {});
      else if (retry)
        await chunkRequest("", {
          document_id: retry.document_id,
          strategy: retry.strategy,
          settings: retry.settings,
        });
      else {
        if (!confirmRegeneration(strategy, selected.some((b) => b.active), (message) => window.confirm(message)))
          return;
        const issues: string[] = [];
        for (const d of ready) {
          try {
            await chunkRequest("", {
              document_id: d.document_id,
              strategy,
              settings: settings[strategy],
            });
          } catch (e) {
            issues.push(
              d.file_name +
                " · " +
                (e instanceof Error ? e.message : "Generation failed."),
            );
          }
        }
        setActionError(issues.join(" "));
      }
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Chunk operation failed.",
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  return (
    <Stack
      ref={workspace}
      spacing={1}
      sx={{ maxWidth: 1480, mx: "auto", width: "100%", ...(view === null && { display: "none" }) }}
    >
      {!loaded && !error && (
        <Typography role="status">Loading documents…</Typography>
      )}
      {error && (
        <Alert
          severity="error"
          action={<Button onClick={() => void refresh()}>Retry</Button>}
        >
          {error}
        </Alert>
      )}
      {!!index.sync?.pending && <Alert severity={index.sync.failed ? "error" : "warning"}>Vector synchronization {index.sync.failed ? "has failures and will retry" : "is pending"}: {index.sync.pending} chunk(s){index.sync.failed ? ` · ${index.sync.failed} failed` : ""}. SQLite approval remains authoritative.</Alert>}
      {index.sync?.synchronized === false && !index.sync.pending && <Alert severity="warning">Vector synchronization has not completed its latest verification. SQLite approval remains authoritative.</Alert>}
      <Box role="tabpanel" id="chat-panel-questions" aria-labelledby="chat-tab-questions" hidden={view !== "questions"}>
        <KnowledgeAnswer registry={registry} docs={docs} batches={batches} index={index}
          defaultModel={defaultModel} systemAssignment={answerAssignment} />
      </Box>
      <Box role="tabpanel" id="chat-panel-documents" aria-labelledby="chat-tab-documents" hidden={view !== "documents"}>
        <DocumentManager batches={batches} docs={docs} refresh={refresh} index={index}
          visible={active && view === "documents"} onAdd={() => setDialog("upload")} />
      </Box>
      <Box role="tabpanel" id="chat-panel-chunks" aria-labelledby="chat-tab-chunks" hidden={view !== "chunks"}>
        {actionError && <Alert severity="error">{actionError}</Alert>}
        {(chunksOpened || view === "chunks") && (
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
            <Stack spacing={2}>
              <ChunkingSettings
                strategy={strategy}
                changeStrategy={setStrategy}
                value={settings[strategy]}
                change={(v) =>
                  setSettings((p) => ({ ...p, [strategy]: v }))
                }
                canGenerate={ready.length > 0 && !busy && !generating}
                generate={() => void act()}
              />
              {embeddingModel ? <IndexPanel
                key={embeddingModel}
                batches={scoped}
                docIds={scope.map((d) => d.document_id)}
                strategy={strategy}
                comparison={false}
                selectedModel={embeddingModel}
                systemAssigned={embeddingAssignment !== undefined}
                registry={registry}
                onModelChange={setEmbeddingModel}
              /> : registry.catalogStatus("ollama").state === "refreshing" && localAssignedId
                ? <Alert severity="info">Discovering the assigned Ollama embedding model…</Alert>
                : <Alert severity="error">The embedding assignment is unavailable. Check AI Configuration.</Alert>}
            </Stack>
            <StoredChunks
              batches={batches.filter((b) => b.strategy === strategy)}
              documents={docs}
              ready={ready.length}
              approve={(id) => void act(id)}
              retry={(b) => void act(undefined, b)}
              busy={busy || generating}
              embeddingModel={embeddingModel}
              inspectedDocument={inspectedDocument}
              onInspectDocument={setInspectedDocument}
              revision={batches
                .filter((b) => b.active)
                .map((b) => b.batch_id)
                .join(",") + JSON.stringify(index.jobs.map(j=>[j.batch_id,j.status,j.indexed_at])) + JSON.stringify(index.sync)}
            />
          </Box>
        )}
      </Box>
      <Box role="tabpanel" id="chat-panel-statistics" aria-labelledby="chat-tab-statistics" hidden={view !== "statistics"}
        sx={{ "& .MuiTableCell-head": { fontWeight: 700, bgcolor: "action.hover" }, "& .MuiTableCell-root": { py: .75, borderColor: "divider" }, "& .MuiTableContainer-root": { overflowX: "auto" } }}>
        {view === "statistics" && <StatisticsViewSelector value={statsView} onChange={setStatsView}/>}
        {view === "statistics" && statsView === "index" && (
          <DocumentToolbar
            docs={docs}
            id={statsDoc?.document_id ?? "all"}
            showAllValue
            select={(value) => setStatsDoc(docs.find((d) => d.document_id === value) ?? null)}
          />
        )}
        {view === "statistics" && (statsView === "history" ? <QueryHistoryView /> : (
          <StoredComparison batches={statsDoc ? batches.filter(b => b.document_id === statsDoc.document_id) : batches} />
        ))}
      </Box>
      <Box role="tabpanel" id="chat-panel-explorer" aria-labelledby="chat-tab-explorer" hidden={view !== "explorer"}>
        {active && view === "explorer" && <KnowledgeExplorer indexRevision={JSON.stringify(index.eligible)} />}
      </Box>
      {dialog === "upload" && (
        <UploadDocuments
          visible={active && view === "documents"}
          batches={batches}
          generateMissing={generateMissing}
          docs={docs}
          refresh={refresh}
          close={() => setDialog(null)}
        />
      )}
    </Stack>
  );
}
