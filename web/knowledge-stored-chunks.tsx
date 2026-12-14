import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Pagination,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import CheckCircle from "@mui/icons-material/CheckCircle";
import Cancel from "@mui/icons-material/Cancel";
import Schedule from "@mui/icons-material/Schedule";
import RemoveCircleOutline from "@mui/icons-material/RemoveCircleOutline";
import HelpOutline from "@mui/icons-material/HelpOutline";
import ErrorOutline from "@mui/icons-material/ErrorOutline";
import ExpandMore from "@mui/icons-material/ExpandMore";
import LayersOutlined from "@mui/icons-material/LayersOutlined";
import { KnowledgeCard } from "./knowledge-base-common";
import { settingsLabel } from "./knowledge-stored-comparison";
import {
  chunkPageSize,
  type ChunkBatch,
  type StoredChunk,
  type BatchStatus,
} from "../shared/knowledge-chunk-config";
import { approvalRequest, chunkRequest, indexRequest } from "./knowledge-api";
import { VectorButton, type VectorStatus } from "./knowledge-vector-inspector";
import { defaultEmbeddingModel, type EmbeddingModel } from "../shared/embedding-config";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
export const workingBatch = (s: BatchStatus) =>
  s === "Generating" || s === "Analyzing" || s === "Validating";
export type ApprovalState = "PENDING_APPROVAL" | "APPROVED" | "EXCLUDED";
const stateLabels: Record<ApprovalState, string> = { PENDING_APPROVAL: "Pending Approval", APPROVED: "Approved", EXCLUDED: "Excluded" };
export function ApprovalIndicator({state}:{state?:ApprovalState|null}) {
  const label=state ? stateLabels[state] : "Approval status unknown";
  const Icon=state === "APPROVED" ? CheckCircle : state === "EXCLUDED" ? Cancel : state === "PENDING_APPROVAL" ? Schedule : HelpOutline;
  const color=state === "APPROVED" ? "success.main" : state === "EXCLUDED" ? "error.main" : state === "PENDING_APPROVAL" ? "warning.main" : "text.secondary";
  return <Tooltip title={label}><Box component="span" role="img" aria-label={label} sx={{display:"inline-flex",color}}><Icon fontSize="small"/></Box></Tooltip>;
}
export function EmbeddingIndicator({vector}:{vector?:VectorStatus}) {
  const label=!vector ? "Checking embedding availability" : vector.status === "available" ? "Compatible embedding available" : vector.status === "missing" ? "Embedding unavailable" : vector.message || "Embedding availability unknown";
  const Icon=vector?.status === "available" ? CheckCircle : vector?.status === "missing" ? RemoveCircleOutline : vector?.message ? ErrorOutline : HelpOutline;
  return <Tooltip title={label}><Box component="span" role="img" aria-label={label} sx={{display:"inline-flex",color:vector?.status === "available" ? "success.main" : vector?.message ? "warning.main" : "text.secondary"}}>{!vector ? <CircularProgress size={18}/> : <Icon fontSize="small"/>}</Box></Tooltip>;
}
export function approvalView(rows: StoredChunk[], approvals: Record<string, ApprovalState | null>, filter: "ALL" | ApprovalState, search: string) {
  const counts = {ALL: rows.length, PENDING_APPROVAL: 0, APPROVED: 0, EXCLUDED: 0};
  for (const c of rows) { const state=approvals[c.chunk_id]; if (state && state in stateLabels) counts[state]++; }
  return {counts, filtered:rows.filter(c => (filter === "ALL" || approvals[c.chunk_id] === filter) && c.text.toLocaleLowerCase().includes(search.toLocaleLowerCase()))};
}
export function groupSelectedChunks(pool: ChunkBatch[], rows: StoredChunk[], ids: string[]) {
  return pool.map(batch=>({batch,chunk_ids:rows.filter(row=>row.batch_id===batch.batch_id && ids.includes(row.chunk_id)).map(row=>row.chunk_id)})).filter(group=>group.chunk_ids.length);
}
export function ChunkDetails({ chunk: c, showText = true }: { chunk: StoredChunk; showText?: boolean }) {
  const info = {
    "Chunk ID": c.chunk_id,
    "Document ID": c.document_id,
    "Batch ID": c.batch_id,
    Source: c.source,
    Title: c.title,
    "File name": c.file_name,
    Section: c.section ?? "Unavailable",
    Strategy: c.chunking_strategy,
    "Chunk index (zero-based)": c.chunk_index,
    "Normalized offsets": "[" + c.start_offset + ", " + c.end_offset + ")",
    "Character count": c.character_count,
    "Token count": "Unavailable",
    "Actual overlap": c.actual_overlap,
    Pages: c.page_references.join(", ") || "Unavailable",
    "SHA-256": c.content_hash,
    Created: c.created_at,
  };
  return (
    <Stack spacing={1.25}>
      {showText && <Box
        component="pre"
        tabIndex={0}
        sx={{
          m: 0,
          p: 1.5,
          bgcolor: "background.default",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          maxHeight: 320,
          overflow: "auto",
        }}
      >
        {c.text}
      </Box>}
      <Box
        component="dl"
        sx={{
          display: "grid",
          gridTemplateColumns: "minmax(6em,auto) minmax(0,1fr)",
          gap: 0.5,
          fontSize: 13,
          m: 0,
          "& dd": { m: 0, overflowWrap: "anywhere" },
        }}
      >
        {Object.entries(info).map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </Box>
      {(["structural", "context"] as const).map((k) => (
        <Box key={k}>
          <Typography variant="subtitle2">
            {k === "structural" ? "Structural warnings" : "Context warnings"}
          </Typography>
          {c[k].length ? (
            c[k].map((w) => (
              <Typography variant="body2" key={w.category + w.position}>
                {w.category} · {w.confidence} · offset {w.position}.{" "}
                {w.explanation}
              </Typography>
            ))
          ) : (
            <Typography variant="body2">
              None detected by applicable rules.
            </Typography>
          )}
        </Box>
      ))}
      {c.duplicate_group && (
        <Alert severity="warning" sx={{ overflowWrap: "anywhere" }}>
          Exact duplicate group · {c.duplicate_group}
        </Alert>
      )}
    </Stack>
  );
}
function BatchInspector({
  b,
  pool,
  approve,
  busy,
  revision,
  embeddingModel,
}: {
  b: ChunkBatch;
  pool: ChunkBatch[];
  approve: (id: string) => void;
  busy: boolean;
  revision: string;
  embeddingModel: EmbeddingModel;
}) {
  const [page, setPage] = useState(1),
    [rows, setRows] = useState<StoredChunk[]>([]),
    [error, setError] = useState(""),
    [reload, setReload] = useState(0),
    [vectors, setVectors] = useState<Record<string,VectorStatus>>({});
  const [approvals, setApprovals] = useState<Record<string, ApprovalState | null>>({});
  const [syncStates, setSyncStates] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<"ALL" | ApprovalState>("ALL");
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState(0);
  const [copyMessage, setCopyMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectedBulkSupported, setSelectedBulkSupported] = useState(false);
  const [crossBatchSupported, setCrossBatchSupported] = useState(false);
  const savingLock = useRef(false);
  const scopeOf = (batch: ChunkBatch) => ({ document_id: batch.document_id, batch_id: batch.batch_id, strategy: batch.strategy });
  const poolKey = pool.map(batch=>batch.batch_id).join(",");
  const currentModel = useRef(embeddingModel);
  currentModel.current = embeddingModel;
  async function inspectVisible(signal?:AbortSignal) {
    const groups=pool.map(batch=>({batch,ids:visible.filter(row=>row.batch_id===batch.batch_id).map(row=>row.chunk_id)})).filter(group=>group.ids.length);
    const results=await Promise.all(groups.map(({batch,ids})=>indexRequest<Record<string,VectorStatus>>('/inspect-embeddings',{batch:batch.batch_id,chunks:ids,model:embeddingModel},signal)));
    return Object.assign({},...results) as Record<string,VectorStatus>;
  }
  useEffect(() => {
    const ctrl = new AbortController();
    setRows([]);
    setApprovals({});
    setSyncStates({});
    setSelectedBulkSupported(false);
    setCrossBatchSupported(false);
    setLoading(true);
    setError("");
    Promise.all(pool.map(batch => Promise.all([
      Promise.all(Array.from({length: Math.ceil((batch.summary?.count ?? 0) / chunkPageSize)}, (_, i) =>
        chunkRequest<{ chunks: StoredChunk[] }>("/" + batch.batch_id + "?page=" + (i + 1), undefined, ctrl.signal))),
      approvalRequest<{chunk_id:string;state:ApprovalState|null;sync?:string}[]>("list", scopeOf(batch), ctrl.signal),
      approvalRequest<{supportsSelectedBulk?:boolean;supportsApprovalPreconditions?:boolean;supportsCrossBatchBulk?:boolean}>("counts", scopeOf(batch), ctrl.signal),
    ])))
      .then(results => {
        if (!ctrl.signal.aborted) { setRows(results.flatMap(([pages]) => pages.flatMap(r=>r.chunks))); setApprovals(Object.fromEntries(results.flatMap(([,states])=>states.map(s=>[s.chunk_id,s.state]))));setSyncStates(Object.fromEntries(results.flatMap(([,states])=>states.map(s=>[s.chunk_id,s.sync ?? 'unknown'])))); setSelectedBulkSupported(results.every(([, ,capabilities])=>capabilities.supportsSelectedBulk === true && capabilities.supportsApprovalPreconditions === true));setCrossBatchSupported(results.every(([, ,capabilities])=>capabilities.supportsCrossBatchBulk === true)); setLoading(false); }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) { setError(e.message); setLoading(false); }
      });
    return () => ctrl.abort();
  }, [poolKey, revision, reload]);
  const {filtered, counts} = useMemo(() => approvalView(rows, approvals, filter, search), [rows, approvals, filter, search]);
  const visible = useMemo(() => filtered.slice((page - 1) * chunkPageSize, page * chunkPageSize), [filtered, page]);
  function changeView(nextFilter: typeof filter, nextSearch: string) { setFilter(nextFilter);setSearch(nextSearch);setPage(1);setSelectedIds([]); }
  async function changeApproval(state: ApprovalState, ids: string[], bulk: boolean) {
    if (savingLock.current || !ids.length || !selectedBulkSupported) return;
    const groups=groupSelectedChunks(pool,rows,ids);
    if(groups.reduce((n,group)=>n+group.chunk_ids.length,0)!==ids.length || (groups.length>1 && !crossBatchSupported)) return;
    if (bulk && !window.confirm(`${stateLabels[state]} ${ids.length} selected chunk${ids.length === 1 ? "" : "s"} across ${groups.length} batch${groups.length === 1 ? "" : "es"} (${b.strategy})?`)) return;
    savingLock.current=true;setSaving(true);setError("");
    try {
      const expected_states=Object.fromEntries(ids.map(id=>[id,approvals[id]]));
      await approvalRequest(bulk ? "bulk" : "update", groups.length>1 ? {strategy:b.strategy,state,expected_states,selections:groups.map(({batch,chunk_ids})=>({document_id:batch.document_id,batch_id:batch.batch_id,chunk_ids}))} : {...scopeOf(groups[0].batch),state,expected_states,...(bulk ? {chunk_ids:ids} : {chunk_id:ids[0]})});
      const states=(await Promise.all(pool.map(batch=>approvalRequest<{chunk_id:string;state:ApprovalState|null;sync?:string}[]>("list",scopeOf(batch))))).flat();
      setApprovals(Object.fromEntries(states.map(s=>[s.chunk_id,s.state])));setSyncStates(Object.fromEntries(states.map(s=>[s.chunk_id,s.sync ?? 'unknown'])));setSelectedIds([]);setPage(1);
    } catch(e) { setError(e instanceof Error ? e.message : "Approval update failed."); }
    finally {savingLock.current=false;setSaving(false);}
  }
  useEffect(() => {
    const ctrl=new AbortController();
    setVectors({});
    if (visible.length) inspectVisible(ctrl.signal)
      .then(setVectors).catch(()=>{if(!ctrl.signal.aborted)setVectors(Object.fromEntries(visible.map(c=>[c.chunk_id,{status:'unknown',message:'Vector availability could not be checked.'}])));});
    return ()=>ctrl.abort();
  }, [poolKey, visible, embeddingModel]);
  useEffect(()=>{
    if(!visible.length)return;
    const ctrl=new AbortController();let timer:number|undefined;
    const check=async()=>{try{const results=await Promise.all(pool.filter(batch=>visible.some(row=>row.batch_id===batch.batch_id)).map(batch=>indexRequest<{job:{status:string}|null}>('/batch-embedding-status',{batch:batch.batch_id,model:embeddingModel},ctrl.signal)));if(results.some(result=>result.job)){const values=await inspectVisible(ctrl.signal);if(!ctrl.signal.aborted)setVectors(values);}if(results.some(result=>result.job?.status==='Running')&&!ctrl.signal.aborted)timer=window.setTimeout(()=>void check(),2000);}catch{/* Initial inspection already reports availability errors. */}};
    void check();return()=>{ctrl.abort();if(timer!==undefined)window.clearTimeout(timer)};
  },[poolKey,visible,embeddingModel]);
  const stats = b.summary!;
  return (
    <Stack spacing={1.5}>
      {b.error && <Alert severity="warning">{b.error} Use Retry confirmed cleanup in Embeddings and indexing.</Alert>}
      {pool.length === 1 && <Accordion disableGutters variant="outlined" sx={{"&:before":{display:"none"}}}>
        <AccordionSummary expandIcon={<ExpandMore/>}><Typography variant="subtitle2">Batch diagnostics</Typography></AccordionSummary>
        <AccordionDetails><Typography variant="body2">{stats.count} chunks · Integrity {b.integrity}<br/>{settingsLabel(b)}<br/>Generated {b.completed_at}{b.approved_at && " · Approved " + b.approved_at}<br/>{stats.structuralAffected} chunks with structural warnings · {stats.contextAffected} with context warnings · {b.duplicates} exact duplicate occurrences<br/>{b.file_name} · {b.strategy}</Typography></AccordionDetails>
      </Accordion>}
      {pool.length === 1 ? <>
      <Button
        variant="outlined"
        sx={{ alignSelf: "start" }}
        disabled={
          busy || saving || loading || !selectedBulkSupported || !!b.error || b.status !== "Pending Approval" || b.integrity !== "Passed" || rows.length === 0 || rows.some(c => !approvals[c.chunk_id] || approvals[c.chunk_id] === "PENDING_APPROVAL") || !rows.some(c => approvals[c.chunk_id] === "APPROVED")
        }
        onClick={() => { if (window.confirm(`Finalize ${b.file_name} (${b.strategy}) for indexing? Only explicitly approved chunks are eligible.`)) approve(b.batch_id); }}
      >
        Finalize batch for indexing
      </Button>
      {b.status === "Pending Approval" && <Typography variant="caption" color="text.secondary">Review every chunk before finalizing the batch. At least one chunk must be approved.</Typography>}
      </> : <Typography variant="caption" color="text.secondary">Select a document batch to view its diagnostics and finalize it for indexing.</Typography>}
      {error && (
        <Alert
          severity="error"
          action={
            <Button onClick={() => setReload((n) => n + 1)}>Retry</Button>
          }
        >
          {error}
        </Alert>
      )}
      <Stack direction="row" flexWrap="wrap" gap={1} aria-label="Approval status filters">
        {(["ALL", "PENDING_APPROVAL", "APPROVED", "EXCLUDED"] as const).map(state => <Button key={state} size="small" variant={filter === state ? "contained" : "outlined"} aria-pressed={filter === state} onClick={() => changeView(state, search)}>{state === "ALL" ? "All Chunks" : stateLabels[state]} ({counts[state]})</Button>)}
      </Stack>
      <TextField size="small" label="Search chunk content" value={search} onChange={e => changeView(filter,e.target.value)} />
      {selectedIds.length > 0 && <Stack direction="row" flexWrap="wrap" alignItems="center" gap={1}>
        <Typography>{selectedIds.length} selected on this page</Typography>
        <Button disabled={saving || !selectedBulkSupported || (!crossBatchSupported && new Set(rows.filter(r=>selectedIds.includes(r.chunk_id)).map(r=>r.batch_id)).size>1)} onClick={() => void changeApproval("APPROVED",selectedIds,true)}>Approve Selected</Button>
        <Button disabled={saving || !selectedBulkSupported || (!crossBatchSupported && new Set(rows.filter(r=>selectedIds.includes(r.chunk_id)).map(r=>r.batch_id)).size>1)} onClick={() => void changeApproval("EXCLUDED",selectedIds,true)}>Exclude Selected</Button>
        <Button disabled={saving || !selectedBulkSupported || (!crossBatchSupported && new Set(rows.filter(r=>selectedIds.includes(r.chunk_id)).map(r=>r.batch_id)).size>1)} onClick={() => void changeApproval("PENDING_APPROVAL",selectedIds,true)}>Reset to Pending</Button>
        <Button disabled={saving} onClick={() => setSelectedIds([])}>Clear Selection</Button>
      </Stack>}
      {!loading && !selectedBulkSupported && <Alert severity="warning">Approval actions require the updated backend with concurrent-change protection.</Alert>}
      {!loading && !crossBatchSupported && selectedIds.length > 0 && new Set(rows.filter(r=>selectedIds.includes(r.chunk_id)).map(r=>r.batch_id)).size>1 && <Alert severity="warning">Cross-batch approval requires the updated backend.</Alert>}
      {loading ? <Typography role="status">Loading chunks and approval states…</Typography> : !visible.length ? <Typography>No chunks match this filter.</Typography> : <TableContainer component={Box} sx={{overflowX:"auto"}}>
        <Table size="small" aria-label="Chunk management" sx={{tableLayout:"fixed",minWidth:480}}>
          <colgroup><col style={{width:40}}/><col style={{width:"calc((100% - 220px) / 2)"}}/><col style={{width:"calc((100% - 220px) / 2)"}}/><col style={{width:80}}/><col style={{width:100}}/></colgroup>
          <TableHead><TableRow>
            <TableCell padding="checkbox"><Checkbox slotProps={{input:{"aria-label":"Select all visible chunks"}}} checked={visible.length > 0 && visible.every(c => selectedIds.includes(c.chunk_id))} indeterminate={selectedIds.length > 0 && selectedIds.length < visible.length} disabled={saving} onChange={e => setSelectedIds(e.target.checked ? visible.map(c=>c.chunk_id) : [])} /></TableCell>
            <TableCell>Chunk ID</TableCell><TableCell>Source</TableCell><TableCell align="center">Approval</TableCell><TableCell align="center">Embedding</TableCell>
          </TableRow></TableHead>
          <TableBody>{visible.map(c => <TableRow key={c.chunk_id} hover tabIndex={0} aria-label={`Open details for chunk ${c.chunk_id}`} onClick={()=>{setDetailTab(0);setCopyMessage("");setDetailId(c.chunk_id);}} onKeyDown={e=>{if(e.target===e.currentTarget && (e.key==="Enter" || e.key===" ")){e.preventDefault();setDetailTab(0);setCopyMessage("");setDetailId(c.chunk_id);}}} sx={{cursor:"pointer","&:focus-visible":{outline:2,outlineColor:"primary.main",outlineOffset:-2}}}>
            <TableCell padding="checkbox" onClick={e=>e.stopPropagation()} onKeyDown={e=>e.stopPropagation()}><Checkbox slotProps={{input:{"aria-label":`Select chunk ${c.chunk_id}`}}} checked={selectedIds.includes(c.chunk_id)} disabled={saving} onChange={e=>setSelectedIds(ids=>e.target.checked?[...ids,c.chunk_id]:ids.filter(id=>id!==c.chunk_id))}/></TableCell>
            <TableCell><Tooltip title={c.chunk_id}><Typography variant="body2" noWrap>{c.chunk_id}</Typography></Tooltip></TableCell>
            <TableCell><Tooltip title={c.file_name}><Typography variant="body2" noWrap>{c.file_name}</Typography></Tooltip></TableCell>
            <TableCell align="center"><ApprovalIndicator state={approvals[c.chunk_id]}/></TableCell>
            <TableCell align="center"><EmbeddingIndicator vector={vectors[c.chunk_id]}/>{syncStates[c.chunk_id] && syncStates[c.chunk_id] !== 'unknown' && <Tooltip title={syncStates[c.chunk_id] === 'indexed' ? 'Indexed in the manifest; physical state is checked during reconciliation' : syncStates[c.chunk_id] === 'failed' ? 'Index synchronization failed; retry pending' : syncStates[c.chunk_id] === 'pending' ? 'Index synchronization pending' : 'Not indexed'}><Typography component="span" aria-label={`Index ${syncStates[c.chunk_id].replace('_',' ')}`} sx={{display:'inline-block',ml:0.5,fontSize:11,color:syncStates[c.chunk_id] === 'failed' ? 'error.main' : syncStates[c.chunk_id] === 'pending' ? 'warning.main' : 'text.secondary'}}>{syncStates[c.chunk_id] === 'indexed' ? '✓' : syncStates[c.chunk_id] === 'failed' ? '!' : syncStates[c.chunk_id] === 'pending' ? '…' : '–'}</Typography></Tooltip>}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </TableContainer>}
      {detailId && (() => {
        const c=rows.find(row=>row.chunk_id===detailId);
        if(!c)return null;
        const state=approvals[c.chunk_id], vector=vectors[c.chunk_id];
        return <Dialog open onClose={()=>setDetailId(null)} fullWidth maxWidth="md" aria-labelledby="chunk-detail-title" slotProps={{paper:{sx:{height:{xs:"calc(100dvh - 32px)",sm:"min(700px, calc(100dvh - 64px))"},maxHeight:"calc(100dvh - 32px)",display:"flex",flexDirection:"column"}}}}>
          <DialogTitle id="chunk-detail-title">Chunk details</DialogTitle>
          <Stack direction="row" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} sx={{px:2,pb:1}}>
            <Tabs value={detailTab} onChange={(_,v:number)=>setDetailTab(v)} aria-label="Chunk detail views">{["Content","Details","Vector"].map((label,i)=><Tab key={label} label={label} id={`chunk-detail-tab-${i}`} aria-controls={`chunk-detail-panel-${i}`}/>)}</Tabs>
            <Stack direction="row" flexWrap="wrap" gap={0.5}>{(["APPROVED","EXCLUDED","PENDING_APPROVAL"] as const).map(s=><Button key={s} size="small" variant="outlined" disabled={saving || !state || !selectedBulkSupported || state===s} onClick={()=>void changeApproval(s,[c.chunk_id],false)}>{s==="APPROVED"?"Approve":s==="EXCLUDED"?"Exclude":"Reset to Pending"}</Button>)}</Stack>
          </Stack>
          <DialogContent dividers role="tabpanel" id={`chunk-detail-panel-${detailTab}`} aria-labelledby={`chunk-detail-tab-${detailTab}`} sx={{flex:"1 1 auto",minHeight:0,overflowY:"auto"}}>
            {error && <Alert severity="error">{error}</Alert>}
            {detailTab===0 && <Stack spacing={1}><Box component="pre" tabIndex={0} sx={{m:0,p:1.5,bgcolor:"background.default",whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{c.text}</Box><Button sx={{alignSelf:"start"}} onClick={()=>void navigator.clipboard.writeText(c.text).then(()=>setCopyMessage("Content copied.")).catch(()=>setCopyMessage("Could not copy content."))}>Copy content</Button>{copyMessage && <Typography role="status">{copyMessage}</Typography>}</Stack>}
            {detailTab===1 && <Stack spacing={2}><Typography>Approval: {state ? stateLabels[state] : "Unknown"} · Embedding: {vector?.status === "available" ? "Available" : vector?.status === "missing" ? "Unavailable" : "Unknown"} · Index synchronization: {(syncStates[c.chunk_id] ?? 'unknown').replace('_',' ')}</Typography><ChunkDetails chunk={c} showText={false}/></Stack>}
            {detailTab===2 && <VectorButton embedded key={`${c.chunk_id}/${embeddingModel}`} chunk={c} model={embeddingModel} status={vector} onBatchProgress={()=>{void inspectVisible().then(values=>{if(currentModel.current===embeddingModel)setVectors(values)}).catch(()=>{});}} onUpdate={value=>{if(currentModel.current!==embeddingModel)return;setVectors(prev=>{const next={...prev,[c.chunk_id]:{...value,vector:undefined}};if(value.status==='available'&&value.source==='cache')for(const row of visible)if(row.content_hash===c.content_hash)next[row.chunk_id]={...value,vector:undefined};return next;});}}/>}
          </DialogContent><DialogActions><Button onClick={()=>setDetailId(null)}>Close</Button></DialogActions>
        </Dialog>;
      })()}

      {filtered.length > chunkPageSize && <Pagination size="small" count={Math.ceil(filtered.length / chunkPageSize)} page={page} onChange={(_,v)=>{setPage(v);setSelectedIds([]);}} />}

    </Stack>
  );
}
export function StoredChunks({
  batches,
  approve,
  retry,
  busy,
  revision,
  ready,
  embeddingModel = defaultEmbeddingModel,
  inspectedDocument,
  onInspectDocument,
  documents,
}: {
  batches: ChunkBatch[];
  retry: (b: ChunkBatch) => void;
  approve: (id: string) => void;
  busy: boolean;
  revision: string;
  ready: number;
  embeddingModel?: EmbeddingModel | null;
  inspectedDocument?: string;
  onInspectDocument?: (id: string) => void;
  documents?: DocumentRecord[];
}) {
  const active = batches.filter((b) => b.active),
    [chosen, setChosen] = useState("all");
  const documentScope = inspectedDocument ?? chosen;
  const selected = active.find((b) => b.document_id === documentScope);
  const pool = documentScope === "all" ? active : selected ? [selected] : [];
  const documentOptions = documents ?? active;
  return (
    <KnowledgeCard title="Chunks" icon={<LayersOutlined />} aside={selected && <Chip label={selected.status} color={selected.status === "Approved" ? "success" : "default"}/> }>
      <Stack spacing={1.5}>
        {batches
          .filter((b) => !b.active && (documentScope === "all" || b.document_id === documentScope))
          .map((b) => (
            <Alert
              key={b.batch_id}
              severity={b.error ? "error" : "info"}
              action={
                b.status === "Failed" ? (
                  <Button disabled={busy} onClick={() => retry(b)}>
                    Retry generation
                  </Button>
                ) : undefined
              }
            >
              {b.file_name} · {b.status}
              {b.error && " · " + b.error}
            </Alert>
          ))}
        {!pool.length && (
          <Typography>
            {ready
              ? "Not generated. Generate chunks for the selected Ready documents."
              : "Select or add a Ready document to generate chunks."}
          </Typography>
        )}
        {ready>pool.length && pool.length>0 && <Typography variant="body2">{ready-pool.length} ready documents in this scope have no active batch for this strategy.</Typography>}
        {(
          <TextField
            select
            label="Inspect batch"
            value={documentScope}
            onChange={(e) => { setChosen(e.target.value); onInspectDocument?.(e.target.value); }}
          >
            <MenuItem value="all">All Documents</MenuItem>
            {documentOptions.map((d) => (
              <MenuItem key={d.document_id} value={d.document_id}>
                {d.file_name}
              </MenuItem>
            ))}
          </TextField>
        )}
        {pool.length > 0 && embeddingModel !== null && (
          <BatchInspector
            key={pool.map(b=>b.batch_id).join(",")}
            b={pool[0]}
            pool={pool}
            approve={approve}
            busy={busy}
            revision={revision}
            embeddingModel={embeddingModel}
          />
        )}
      </Stack>
    </KnowledgeCard>
  );
}
