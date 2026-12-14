import { StrategyField } from "./knowledge-base-common";
import ExpandMore from "@mui/icons-material/ExpandMore";
import { FileIcon } from "./knowledge-document-picker";
import {
  fileType,
  filterDocuments,
  lifecycle,
  type IndexState,
} from "./knowledge-document-state";
import {
  strategies,
  type ChunkBatch,
  type Strategy,
} from "../shared/knowledge-chunk-config";
import { useEffect, useRef, useState } from "react";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  TextField,
  MenuItem,
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import UploadFileOutlined from "@mui/icons-material/UploadFileOutlined";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import { WorkspaceTab, WorkspaceTabs } from "./workspace-navigation";
import {
  documentFormat,
  fileSize,
  ingestionConfig,
  isProcessing,
  uploadIssue,
  type DocumentRecord,
  type DocumentDetail,
} from "../shared/knowledge-ingestion";
import { documentsRequest, uploadFile } from "./knowledge-api";

type DialogProps = {
  docs: DocumentRecord[];
  refresh: () => Promise<void>;
  close: () => void;
};
type Selection = {
  key: string;
  file: File;
  issue: string;
  progress?: number;
  generation?: string;
  record?: DocumentRecord;
};
const message = (e: unknown) =>
  e instanceof Error
    ? e.message
    : "The document service could not complete the request.";
export function UploadDocuments({
  docs,
  refresh,
  close,
  generateMissing,
  batches,
  visible = true,
}: DialogProps & {
  visible?: boolean;
  generateMissing: (
    ids: string[],
    strategies: readonly Strategy[],
  ) => Promise<void>;
  batches: ChunkBatch[];
}) {
  const input = useRef<HTMLInputElement>(null),
    submitting = useRef(false);
  const [items, setItems] = useState<Selection[]>([]),
    [busy, setBusy] = useState(false),
    [drag, setDrag] = useState(false);
  const [strategy, setStrategy] = useState<Strategy | "Both strategies">(
    "Both strategies",
  );
  const addFiles = (files: FileList | null) => {
    if (!files || submitting.current) return;
    setItems((prev) => [
      ...prev,
      ...Array.from(files, (file) => ({
        key: crypto.randomUUID(),
        file,
        issue: uploadIssue(file.name, file.size),
      })),
    ]);
  };
  const update = (key: string, patch: Partial<Selection>) =>
    setItems((prev) =>
      prev.map((e) => (e.key === key ? { ...e, ...patch } : e)),
    );
  const queued = items.filter((e) => !e.issue && !e.record);
  async function send(withChunks: boolean) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      for (const item of queued) {
        update(item.key, { progress: 0 });
        try {
          const record = await uploadFile(item.file, (n) =>
            update(item.key, { progress: n }),
          );
          update(item.key, { record, progress: 100 });
          await refresh();
          if (withChunks) {
            let prepared = record;
            while (isProcessing(prepared.processing_status)) {
              await new Promise((ok) => setTimeout(ok, 300));
              prepared = await documentsRequest<DocumentDetail>(
                "/" + record.document_id,
              );
            }
            if (prepared.processing_status !== "Ready")
              throw Error(prepared.error ?? "Document preparation failed.");
            await generateMissing(
              [record.document_id],
              strategy === "Both strategies" ? strategies : [strategy],
            );
            update(item.key, { generation: strategy });
          }
        } catch (e) {
          update(item.key, { issue: message(e), progress: undefined });
          await refresh();
        }
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={visible}
      fullWidth
      maxWidth="sm"
      onClose={() => {
        if (!busy) close();
      }}
      aria-labelledby="kb-upload-title"
    >
      <DialogTitle id="kb-upload-title">Add Documents</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Box
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              addFiles(e.dataTransfer.files);
            }}
            sx={{
              border: "2px dashed",
              borderColor: drag ? "primary.main" : "divider",
              borderRadius: 2,
              p: 3,
              textAlign: "center",
              bgcolor: "background.default",
            }}
          >
            <UploadFileOutlined color="primary" sx={{ fontSize: 34 }} />
            <Typography variant="h6">Drop files here</Typography>
            <Typography variant="body2" mb={2}>
              Markdown, README, plain text, text-based PDF and source code
            </Typography>
            <Button
              disabled={busy}
              variant="outlined"
              onClick={() => input.current?.click()}
            >
              Browse Files
            </Button>
            <input
              hidden
              ref={input}
              type="file"
              multiple
              aria-label="Choose documents"
              onChange={(e) => {
                addFiles(e.target.files);
                e.target.value = "";
              }}
            />
          </Box>
          <StrategyField value={strategy} change={setStrategy} includeAll label="Generate with" disabled={busy}/>
          <Typography variant="caption">
            Stored locally · {fileSize(ingestionConfig.maxBytes)} per file ·{" "}
            {ingestionConfig.maxCharacters.toLocaleString()} characters per
            document
          </Typography>
          <Stack spacing={1} aria-live="polite">
            {items.map((e) => {
              const doc =
                docs.find((d) => d.document_id === e.record?.document_id) ??
                e.record;
              const status = e.issue
                ? "Rejected"
                : (doc?.processing_status ??
                  (e.progress === undefined
                    ? "Selected"
                    : "Uploading " + e.progress + "%"));
              return (
                <Paper
                  variant="outlined"
                  key={e.key}
                  sx={{ p: 1.5, overflowWrap: "anywhere" }}
                >
                  <Stack direction="row" justifyContent="space-between">
                    <Typography variant="subtitle2">{e.file.name}</Typography>
                    {!busy && !doc && (
                      <IconButton
                        size="small"
                        aria-label={"Remove selected " + e.file.name}
                        onClick={() =>
                          setItems((p) => p.filter((i) => i.key !== e.key))
                        }
                      >
                        <DeleteOutline fontSize="small" />
                      </IconButton>
                    )}
                  </Stack>
                  <Typography variant="caption">
                    {documentFormat(e.file.name)?.kind ?? "Unsupported"} ·{" "}
                    {fileSize(e.file.size)} · {status}
                  </Typography>
                  {e.progress !== undefined && !doc && !e.issue && (
                    <LinearProgress variant="determinate" value={e.progress} />
                  )}
                  {doc && isProcessing(doc.processing_status) && (
                    <LinearProgress aria-label={doc.processing_status} />
                  )}
                  {e.generation && (
                    <Typography variant="caption" display="block">
                      {(e.generation === "Both strategies"
                        ? strategies
                        : [e.generation]
                      )
                        .map(
                          (s) =>
                            s +
                            " · " +
                            (batches.find(
                              (b) =>
                                b.document_id === doc?.document_id &&
                                b.strategy === s,
                            )?.status ?? "Queued"),
                        )
                        .join(" / ")}
                    </Typography>
                  )}
                  {(e.issue || doc?.error) && (
                    <Alert severity="error">{e.issue || doc?.error}</Alert>
                  )}
                </Paper>
              );
            })}
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          {items.some((i) => i.record) ? "Done" : "Cancel"}
        </Button>
        <Button
          variant="contained"
          onClick={() => void send(false)}
          disabled={busy || !queued.length}
        >
          Add Document
        </Button>
        <Button
          variant="contained"
          onClick={() => void send(true)}
          disabled={busy || !queued.length}
        >
          Add &amp; Generate Chunks
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function DocumentPreview({ record }: { record: DocumentRecord }) {
  const [view, setView] = useState("Metadata"),
    [detail, setDetail] = useState<DocumentDetail>(),
    [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    setError("");
    setDetail(undefined);
    documentsRequest<DocumentDetail>(
      "/" + record.document_id,
      "GET",
      ctrl.signal,
    )
      .then(setDetail)
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(message(e));
      });
    return () => ctrl.abort();
  }, [record.document_id, record.processing_status]);
  if (error) return <Alert severity="error">{error}</Alert>;
  if (!detail) return <Typography role="status">Loading preview…</Typography>;
  return (
    <DocumentPreviewContent detail={detail} view={view} setView={setView} />
  );
}

export function DocumentPreviewContent({
  detail,
  view,
  setView,
}: {
  detail: DocumentDetail;
  view: string;
  setView: (value: string) => void;
}) {
  const normalized = view === "Normalized text";
  const text = normalized ? detail.normalized_text : detail.extracted_text;
  return (
    <Stack spacing={1.5}>
      <WorkspaceTabs
        value={view}
        onChange={(_, v) => setView(v)}
        aria-label="Document preview"
      >
        {["Metadata", "Extracted text", "Normalized text"].map((v) => (
          <WorkspaceTab key={v} value={v} label={v} />
        ))}
      </WorkspaceTabs>
      {view === "Metadata" ? (
        <Box
          component="dl"
          sx={{
            display: "grid",
            gridTemplateColumns: "minmax(7em,auto) minmax(0,1fr)",
            columnGap: 1,
            rowGap: 0.5,
            m: 0,
            fontSize: 14,
            "& dd": { m: 0, overflowWrap: "anywhere" },
            "& dt": { color: "text.secondary" },
          }}
        >
          {Object.entries({
            "Document ID": detail.document_id,
            Source: detail.source,
            Title: detail.title,
            "File name": detail.file_name,
            "File type": detail.file_type,
            "Detected MIME": detail.mime_type,
            "File size": detail.file_size + " bytes",
            "SHA-256": detail.content_hash,
            Created: detail.created_at,
            Processed: detail.processed_at ?? "Pending",
            Encoding: detail.encoding ?? "Undetermined",
            Status: detail.processing_status,
            Preflight: detail.validation,
            Pages: detail.page_count ?? "—",
            "Extracted characters": detail.extracted_character_count,
            "Normalized characters": detail.normalized_character_count,
          }).map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </Box>
      ) : (
        <>
          {normalized &&
            detail.extracted_text !== null &&
            detail.normalized_text !== null && (
              <Box>
                <Typography variant="subtitle2">
                  Normalization summary
                </Typography>
                <Typography variant="body2">
                  Extracted {detail.extracted_character_count} · Normalized{" "}
                  {detail.normalized_character_count} · Difference{" "}
                  {detail.normalized_character_count -
                    detail.extracted_character_count}{" "}
                  characters
                </Typography>
                <Typography variant="body2">
                  {detail.extracted_text === detail.normalized_text
                    ? "No normalization changes required."
                    : "Text changed. " +
                      (detail.structure.transformations?.join(" · ") ||
                        detail.warnings
                          .filter((w) => w.includes("control characters"))
                          .join(" · ") ||
                        "Transformation details were not recorded.")}
                </Typography>
              </Box>
            )}
          <Typography variant="body2">
            {normalized
              ? detail.normalized_character_count
              : detail.extracted_character_count}{" "}
            characters · read-only
          </Typography>
          {text === null ? (
            <Typography color="text.secondary">
              No text available for this stage.
            </Typography>
          ) : (
            <Box
              component="pre"
              tabIndex={0}
              aria-label={view + " preview"}
              sx={{
                maxHeight: 320,
                overflow: "auto",
                whiteSpace:
                  detail.file_type === "Source code" ? "pre" : "pre-wrap",
                overflowWrap: "anywhere",
                p: 2,
                m: 0,
                bgcolor: "background.default",
                borderRadius: 1,
                fontSize: 14,
              }}
            >
              {detail.file_type === "PDF"
                ? text.split("\f").map((page, i) => (
                    <Box component="span" display="block" key={i}>
                      <strong>Page {i + 1}</strong>
                      {"\n"}
                      {page}
                    </Box>
                  ))
                : text}
            </Box>
          )}
        </>
      )}
      {view === "Metadata" && detail.structure.sections.length > 0 && (
        <Typography variant="caption">
          Headings ·{" "}
          {detail.structure.sections
            .map((s) => s.title + " (line " + s.line + ")")
            .join(" · ")}
        </Typography>
      )}
      {detail.warnings.map((w) => (
        <Alert key={w} severity="warning">
          {w}
        </Alert>
      ))}
    </Stack>
  );
}
export function DocumentManager({
  batches,
  docs,
  refresh,
  index,
  visible: panelVisible = true,
  onAdd,
}: Omit<DialogProps, "close"> & { batches: ChunkBatch[]; index: IndexState; visible?: boolean; onAdd: () => void }) {
  const [expanded, setExpanded] = useState(""),
    [confirm, setConfirm] = useState<DocumentRecord>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [query, setQuery] = useState(""),
    [type, setType] = useState("");
  const visible = filterDocuments(docs, query, type);
  async function action(id: string, retry: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await documentsRequest(
        "/" + id + (retry ? "/retry" : ""),
        retry ? "POST" : "DELETE",
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setConfirm(undefined);
      await refresh();
      setBusy(false);
    }
  }
  const content = (
    <Stack spacing={1.5}>
      {error && <Alert severity="error">{error}</Alert>}
      {!docs.length && (
        <Typography>
          No documents. Add files to start your collection.
        </Typography>
      )}
      <Stack direction={{ xs: "column", sm: "row" }} gap={1}>
        <TextField
          fullWidth
          size="small"
          label="Search documents"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <TextField
          select
          size="small"
          sx={{ minWidth: 170 }}
          label="File type"
          value={type || "all"}
          onChange={(e) =>
            setType(e.target.value === "all" ? "" : e.target.value)
          }
        >
          <MenuItem value="all">All types</MenuItem>
          {[...new Set(docs.map(fileType))].sort().map((t) => (
            <MenuItem key={t} value={t}>
              {t}
            </MenuItem>
          ))}
        </TextField>
      </Stack>
      {(query || type) && (
        <Typography variant="caption">
          {visible.length} of {docs.length} documents
        </Typography>
      )}
      {visible.map((d) => {
        const open = expanded === d.document_id;
        const states = strategies.map((s) =>
          lifecycle(d, s, batches, index),
        );
        return (
          <Box key={d.document_id} sx={{ position: "relative" }}>
            <Accordion
              variant="outlined"
              disableGutters
              expanded={open}
              onChange={(_, v) => setExpanded(v ? d.document_id : "")}
              sx={{ borderRadius: 1, "&:before": { display: "none" } }}
            >
              <AccordionSummary
                aria-controls={"details-" + d.document_id}
                id={"summary-" + d.document_id}
                sx={{
                  "& .MuiAccordionSummary-content": {
                    display: "block",
                    my: 1,
                  },
                }}
              >
                <Stack gap={0.5}>
                  <Stack
                    direction="row"
                    gap={1}
                    alignItems="center"
                    sx={{ pr: 4 }}
                  >
                    <FileIcon doc={d} />
                    <Box>
                      <Typography
                        variant="subtitle2"
                        sx={{ overflowWrap: "anywhere" }}
                      >
                        {d.file_name}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                      >
                        {fileType(d)} · {fileSize(d.file_size)} ·{" "}
                        {new Date(d.created_at).toLocaleString()}
                      </Typography>
                    </Box>
                  </Stack>
                  <Stack
                    direction="row"
                    gap={0.5}
                    flexWrap="wrap"
                    alignItems="center"
                  >
                    <Chip
                      size="small"
                      variant="outlined"
                      label={"Preparation · " + d.processing_status}
                      color={
                        d.processing_status === "Failed"
                          ? "error"
                          : "default"
                      }
                    />
                    {strategies.map((s, i) => (
                      <Chip
                        key={s}
                        size="small"
                        label={s + " · " + states[i].state}
                        color={
                          states[i].available ? "success" : "default"
                        }
                      />
                    ))}
                  </Stack>
                  <ExpandMore
                    fontSize="small"
                    sx={{
                      alignSelf: "center",
                      transform: open ? "rotate(180deg)" : "none",
                    }}
                  />
                </Stack>
              </AccordionSummary>
              {open && (
                <AccordionDetails>
                  <Stack spacing={1}>
                    <Typography variant="body2">
                      Preparation · {d.processing_status} · Preflight ·{" "}
                      {d.validation}
                    </Typography>
                    {states.map(({ state, batch, lastIndexedAt, error }, i) => (
                      <Box key={strategies[i]}>
                        <Typography variant="body2">
                          {strategies[i]} · {batch?.summary?.count ?? 0}{" "}
                          chunks · {batch?.status ?? "No active batch"} ·{" "}
                          {state}
                          {lastIndexedAt &&
                            " · Last indexed " +
                              new Date(lastIndexedAt).toLocaleString()}
                        </Typography>
                        {error && error !== d.error && (
                          <Alert severity="error">{error}</Alert>
                        )}
                      </Box>
                    ))}
                    {d.error && <Alert severity="error">{d.error}</Alert>}
                    {d.processing_status === "Failed" && (
                      <Button
                        disabled={busy}
                        onClick={() => void action(d.document_id, true)}
                      >
                        Retry processing
                      </Button>
                    )}
                    <DocumentPreview record={d} />
                  </Stack>
                </AccordionDetails>
              )}
            </Accordion>
            <IconButton
              aria-label={"Delete " + d.file_name}
              color="error"
              size="small"
              disabled={busy || isProcessing(d.processing_status)}
              sx={{ position: "absolute", top: 6, right: 8 }}
              onClick={() => setConfirm(d)}
            >
              <DeleteOutline fontSize="small" />
            </IconButton>
          </Box>
        );
      })}
    </Stack>
  );
  return (
    <>
      <Paper variant="outlined" sx={{ p: 2 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={2}>
            <Typography component="h3" variant="h6">Documents ({docs.length})</Typography>
            <Button variant="contained" onClick={onAdd}>Upload documents</Button>
          </Stack>
          {content}
        </Paper>
      {panelVisible && confirm && (
        <Dialog
          open
          onClose={() => {
            if (!busy) setConfirm(undefined);
          }}
          aria-labelledby="kb-remove-title"
        >
          <DialogTitle id="kb-remove-title">
            Remove document and its indexed points?
          </DialogTitle>
          <DialogContent>
            Remove {confirm.file_name}, its original, processed text, chunks,
            and its recorded points from the shared Qdrant service?
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={() => setConfirm(undefined)}>
              Cancel
            </Button>
            <Button
              variant="contained"
              color="error"
              disabled={busy}
              onClick={() => void action(confirm.document_id, false)}
            >
              Remove document
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
