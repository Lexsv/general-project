import { useRetrievalSettings } from "./knowledge-retrieval-state";
import { useEffect, useState } from "react";
import {
  Alert,
  FormControlLabel,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import { DocumentPicker } from "./knowledge-document-picker";
import { invalidTopK } from "./knowledge-retrieval-settings";
import { documentsRequest, chunkRequest, indexRequest } from "./knowledge-api";
import { emptyIndex, type IndexState } from "./knowledge-document-state";
import { ragConfig, type RetrievalMode } from "../shared/knowledge-rag-config";
import type { ChunkBatch, Strategy } from "../shared/knowledge-chunk-config";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
export type ChatRagSettings = {
  enabled: boolean;
  queryAnalysis: boolean;
  retrievalMode: RetrievalMode;
  strategy: Strategy;
  topK: number;
  vectorTopK: number;
  lexicalTopK: number;
  finalTopK: number;
  threshold: number | null;
  documentIds: string[] | null;
};
export const defaultChatRag: ChatRagSettings = {
  enabled: false,
  queryAnalysis: false,
  retrievalMode: "vector",
  strategy: ragConfig.strategy,
  topK: ragConfig.topK,
  vectorTopK: ragConfig.vectorTopK,
  lexicalTopK: ragConfig.lexicalTopK,
  finalTopK: ragConfig.finalTopK,
  threshold: null,
  documentIds: null,
};
// Knowledge grounding is opt-in for new conversations. Preserve saved choices.
export function initializeChatRagSettings(session: string) {
  try {
    const key = "d25-rag-" + session;
    if (localStorage.getItem(key) === null)
      localStorage.setItem(key, JSON.stringify({ config: {
        enabled: defaultChatRag.enabled,
        queryAnalysis: defaultChatRag.queryAnalysis,
        documentIds: defaultChatRag.documentIds,
      } }));
  } catch { /* Existing safe fallback applies when browser storage is unavailable. */ }
}
export function useChatRagSettings(session: string, available: boolean) {
  const key = "d25-rag-" + session;
  const shared = useRetrievalSettings();
  type SessionSettings = Pick<
    ChatRagSettings,
    "enabled" | "queryAnalysis" | "documentIds"
  >;
  function load(): SessionSettings {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "null");
      const source = stored?.config ?? stored;
      return {
        enabled: source?.enabled === true,
        queryAnalysis: source?.queryAnalysis === true,
        documentIds:
          Array.isArray(source?.documentIds) &&
          source.documentIds.every((id: unknown) => typeof id === "string")
            ? source.documentIds
            : null,
      };
    } catch {
      return { enabled: false, queryAnalysis: false, documentIds: null };
    }
  }
  const [saved, setSaved] = useState(() => ({ session, value: load() }));
  const sessionConfig = saved.session === session ? saved.value : load();
  const config = { ...shared.effective, ...sessionConfig };
  const setConfig = (change: (current: SessionSettings) => SessionSettings) =>
    setSaved({ session, value: change(sessionConfig) });
  useEffect(() => {
    if (available && saved.session === session)
      try {
        localStorage.setItem(key, JSON.stringify({ config: saved.value }));
      } catch {
        /* Settings remain usable in memory. */
      }
  }, [available, key, session, saved]);
  const [docs, setDocs] = useState<DocumentRecord[]>([]),
    [batches, setBatches] = useState<ChunkBatch[]>([]),
    [index, setIndex] = useState<IndexState>(emptyIndex),
    [error, setError] = useState("");
  useEffect(() => {
    if (!available) return;
    let current = true;
    Promise.all([
      documentsRequest<DocumentRecord[]>(),
      chunkRequest<ChunkBatch[]>(),
      indexRequest<IndexState>(),
    ])
      .then(([d, b, i]) => {
        if (current) {
          setDocs(d);
          setBatches(b);
          setIndex(i);
          setError("");
        }
      })
      .catch(() => {
        if (current)
          setError(
            "Could not load knowledge-base document eligibility. Reopen the chat to retry.",
          );
      });
    return () => {
      current = false;
    };
  }, [
    available,
    session,
    config.strategy,
    config.retrievalMode,
    config.enabled,
  ]);
  const invalid = [
    config.topK,
    config.vectorTopK,
    config.lexicalTopK,
    config.finalTopK,
  ].some((value) => invalidTopK(String(value)));
  return {
    settings: config,
    problem:
      available && config.enabled
        ? error || invalid
          ? "Check retrieval settings and document availability."
          : config.documentIds?.length === 0
            ? "Select at least one eligible document."
            : ""
        : "",
    render: (busy: boolean) =>
      available ? (
        <Stack
          component="section"
          aria-label="Knowledge Base settings"
          spacing={1}
        >
          <Typography variant="subtitle2">Knowledge Base</Typography>
          <FormControlLabel
            label="Enable RAG"
            control={
              <Switch
                checked={config.enabled}
                disabled={busy}
                onChange={(_, enabled) => setConfig((c) => ({ ...c, enabled }))}
              />
            }
          />
          <FormControlLabel
            label="Query Analysis"
            control={
              <Switch
                checked={config.queryAnalysis}
                disabled={!config.enabled || busy}
                onChange={(_, queryAnalysis) =>
                  setConfig((c) => ({ ...c, queryAnalysis }))
                }
              />
            }
          />
          {error && <Alert severity="warning">{error}</Alert>}
          <DocumentPicker
            label="Select Documents"
            docs={docs}
            batches={batches}
            index={index}
            strategy={config.strategy}
            retrievalMode={config.retrievalMode}
            selection={config.documentIds}
            disabled={!config.enabled || busy}
            change={(documentIds) => setConfig((c) => ({ ...c, documentIds }))}
          />
        </Stack>
      ) : null,
  };
}
