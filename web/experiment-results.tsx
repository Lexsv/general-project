import {ExecutionProgressView} from "./execution-progress";
import type {ExecutionProgress} from "../shared/execution-events";
import { ResultProgress, activeAttempt, type PendingRetry } from "./result-progress";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  Alert,
  Chip,
  Badge,
  IconButton,
  Tooltip,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Menu,
  MenuItem,
  Popover,
  Stack,
  TablePagination,
  TextField,
  Typography,
} from "@mui/material";
import FilterList from "@mui/icons-material/FilterList";
import MoreVert from "@mui/icons-material/MoreVert";
import { ComparisonReportDialog } from "./comparison-report";
import Close from "@mui/icons-material/Close";
import { last, type Run } from "../shared/models";
import { technicalStatus } from "../shared/result-status";
import { statusLabel } from "./labels";

export function filterRunGroups(runs: Run[], model: string, status: string) {
  return [...runs]
    .sort((a, b) => b.started - a.started || b.id.localeCompare(a.id))
    .map((run) => ({
      run,
      resultIds: run.results
        .filter((result) => {
          const attempt = last(result.attempts),
            value = technicalStatus(attempt);
          return (
            (!model || attempt?.actualModel === model) &&
            (!status ||
              (status === "unsuccessful"
                ? ["failed", "timed-out", "incomplete", "output-limit-reached"].includes(value)
                : value === status))
          );
        })
        .map((result) => result.id),
    }))
    .filter((group) => group.resultIds.length > 0);
}

export function ExperimentResults({
  runs,
  onDelete,
  renderRun,
  pendingRetry,
  progress,
  clearResults,
}: {
  runs: Run[];
  pendingRetry?: PendingRetry;
  progress?:Record<string,ExecutionProgress>;
  clearResults?: { disabled: boolean; onRequest: () => void };
  onDelete: (id: string) => Promise<void>;
  renderRun: (run: Run, resultIds: string[], onDelete: () => void, onDetailsOpen: (open: boolean) => void) => ReactNode;
}) {
  const actionsId = useId();
  const [actionsAnchor, setActionsAnchor] = useState<HTMLElement | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [openDetails, setOpenDetails] = useState<string[]>([]);
  const [model, setModel] = useState(""),
    [status, setStatus] = useState(""),
    [page, setPage] = useState(0),
    [size, setSize] = useState(10);
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [draftModel, setDraftModel] = useState(""),
    [draftStatus, setDraftStatus] = useState("");
  const statuses = [
    ...new Set(
      runs.flatMap((run) =>
        run.results.map((result) => technicalStatus(last(result.attempts))),
      ),
    ),
  ];
  const statusOptions = [
    ...new Set([
      "",
      ...statuses,
      ...(statuses.some((value) =>
        ["failed", "timed-out", "incomplete", "output-limit-reached"].includes(value),
      )
        ? ["unsuccessful"]
        : []),
      ...(draftStatus ? [draftStatus] : []),
    ]),
  ];
  const [deleting, setDeleting] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const groups = filterRunGroups(runs, model, status),
    currentPage = Math.min(
      page,
      Math.max(0, Math.ceil(groups.length / size) - 1),
    );
  useEffect(() => {
    if (page !== currentPage) setPage(currentPage);
  }, [page, currentPage]);
  const models = [
    ...new Set(
      runs
        .flatMap((run) =>
          run.results.map((result) => last(result.attempts)?.actualModel),
        )
        .filter((value): value is string => !!value),
    ),
  ].sort();
  const active = runs.filter(run => run.busy || pendingRetry?.runId === run.id).flatMap(run => run.results.filter(result => activeAttempt(result, pendingRetry?.runId === run.id ? pendingRetry : undefined)).map(result => ({run, result})));
  const evaluating = runs.filter(run => run.busy && run.evaluations.at(-1)?.status === "running");
  const activeCount = active.length + evaluating.length;
  const visible = groups.slice(currentPage * size, (currentPage + 1) * size);
  const pinned = runs.filter(run => openDetails.includes(run.id) || run.busy || active.some(item => item.run.id === run.id));
  const shown = [...visible.map(group => pinned.includes(group.run) ? {...group, resultIds:group.run.results.map(r=>r.id)} : group), ...pinned.filter(run => !visible.some(group=>group.run.id===run.id)).map(run=>({run,resultIds:run.results.map(r=>r.id)}))];
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography variant="h5" component="h2">Results</Typography>
          {!!activeCount && <Chip size="small" color="info" label={`${activeCount} active request${activeCount === 1 ? "" : "s"}`} />}
        </Stack>
        <Stack direction="row" alignItems="center">
          <Tooltip title="Filter results">
            <IconButton
              size="small"
              aria-label={
                model || status ? "Filter results (active)" : "Filter results"
              }
              aria-haspopup="dialog"
              onClick={(event) => {
                setDraftModel(model);
                setDraftStatus(status);
                setFilterAnchor(event.currentTarget);
              }}
            >
              <Badge color="primary" variant="dot" invisible={!model && !status}>
                <FilterList fontSize="small" />
              </Badge>
            </IconButton>
          </Tooltip>
          <Tooltip title="Results actions">
            <IconButton id={actionsId + "-button"} size="small" aria-label="Results actions"
              aria-haspopup="menu" aria-expanded={Boolean(actionsAnchor)}
              aria-controls={actionsAnchor ? actionsId : undefined}
              onClick={event => setActionsAnchor(event.currentTarget)}>
              <MoreVert fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </Stack>
      <Menu anchorEl={actionsAnchor} open={Boolean(actionsAnchor)} onClose={() => setActionsAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ list: { id: actionsId, "aria-labelledby": actionsId + "-button" } }}>
        <MenuItem onClick={() => { setActionsAnchor(null); setReportOpen(true); }}>Open Full Report</MenuItem>
        {clearResults && (
          <MenuItem disabled={clearResults.disabled} sx={{ color: "error.main" }}
            onClick={() => { setActionsAnchor(null); clearResults.onRequest(); }}>
            Clear Results
          </MenuItem>
        )}
      </Menu>
      <ComparisonReportDialog runs={runs} open={reportOpen} onClose={() => setReportOpen(false)} />
      <Popover
        open={!!filterAnchor}
        anchorEl={filterAnchor}
        onClose={() => setFilterAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{
          paper: { role: "dialog", "aria-labelledby": "filter-results-title" },
        }}
      >
        <Stack
          spacing={1.25}
          sx={{
            p: 1.5,
            width: 320,
            maxWidth: "calc(100vw - 32px)",
            boxSizing: "border-box",
          }}
        >
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
          >
            <Typography id="filter-results-title" variant="subtitle2">
              Filter results
            </Typography>
            <IconButton
              size="small"
              aria-label="Close filters"
              onClick={() => setFilterAnchor(null)}
            >
              <Close fontSize="small" />
            </IconButton>
          </Stack>
          <TextField
            select
            size="small"
            label="Model"
            slotProps={{
              select: { displayEmpty: true },
              inputLabel: { shrink: true },
            }}
            value={draftModel}
            fullWidth
            onChange={(e) => {
              setDraftModel(e.target.value);
            }}
          >
            <MenuItem value="">All models</MenuItem>
            {draftModel && !models.includes(draftModel) && (
              <MenuItem value={draftModel} disabled>
                {draftModel} (no remaining results)
              </MenuItem>
            )}
            {models.map((value) => (
              <MenuItem key={value} value={value}>
                {value}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            select
            size="small"
            label="Technical status"
            slotProps={{
              select: { displayEmpty: true },
              inputLabel: { shrink: true },
            }}
            value={draftStatus}
            fullWidth
            onChange={(e) => {
              setDraftStatus(e.target.value);
            }}
          >
            {statusOptions.map((value) => (
              <MenuItem key={value} value={value}>
                {value
                  ? value === "unsuccessful"
                    ? "Unsuccessful"
                    : statusLabel(value)
                  : "All statuses"}
              </MenuItem>
            ))}
          </TextField>
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            <Button
              onClick={() => {
                setModel("");
                setStatus("");
                setDraftModel("");
                setDraftStatus("");
                setPage(0);
              }}
            >
              Reset
            </Button>
            <Button
              variant="contained"
              onClick={() => {
                setModel(draftModel);
                setStatus(draftStatus);
                setPage(0);
                setFilterAnchor(null);
              }}
            >
              Apply filters
            </Button>
          </Stack>
        </Stack>
      </Popover>
      {!!activeCount && <Stack spacing={0.5} aria-label="Active requests">
        {active.map(({run,result})=><Stack key={`${run.id}:${result.id}`} spacing={0.25}>
          <Typography variant="caption">Run {run.id.slice(0,8)} · {result.expert.name} · {result.expert.model}</Typography>
          <ExecutionProgressView value={progress?.[result.attempts.at(-1)?.id ?? ""]} />
          <ResultProgress result={result} pending={pendingRetry?.runId === run.id ? pendingRetry : undefined} />
        </Stack>)}
        {evaluating.map(run=><Stack key={run.id} spacing={0.25}>
          <Typography variant="caption">Run {run.id.slice(0,8)} · Evaluation · {run.snapshot.evaluator.model}</Typography>
          <ResultProgress result={{id:run.id,attempts:run.evaluations}} />
        </Stack>)}
        <Typography variant="caption">Active results stay visible outside filters and pagination.</Typography>
      </Stack>}
      <Typography variant="caption">
        {groups.reduce((n, group) => n + group.resultIds.length, 0)} matching
        results · {groups.length} matching runs
      </Typography>
      {!groups.length && (
        <Typography sx={{ py: 2 }}>
          {runs.length
            ? "No results match the selected filters."
            : "No runs yet. Results will be saved automatically."}
        </Typography>
      )}
      {shown
        .map(({ run, resultIds }) => (
          <div key={run.id}>
            {renderRun(run, resultIds, () => {
              setError("");
              setDeleting(run.id);
            }, open => setOpenDetails(ids => open ? [...new Set([...ids,run.id])] : ids.filter(id=>id!==run.id)))}
          </div>
        ))}
      <TablePagination
        component="div"
        count={groups.length}
        page={currentPage}
        rowsPerPage={size}
        rowsPerPageOptions={[10, 25, 50, 100]}
        labelRowsPerPage="Runs per page"
        onPageChange={(_, value) => setPage(value)}
        onRowsPerPageChange={(e) => {
          setSize(Number(e.target.value));
          setPage(0);
        }}
        sx={{
          "& .MuiTablePagination-toolbar": { flexWrap: "wrap", px: 0 },
          "& .MuiTablePagination-spacer": { display: "none" },
        }}
      />
      <Dialog
        open={deleting !== null}
        onClose={() => {
          if (!busy) setDeleting(null);
        }}
        aria-labelledby="delete-run-title"
      >
        <DialogTitle id="delete-run-title">Delete run?</DialogTitle>
        <DialogContent>
          <Typography>
            This run and its results will be permanently deleted. Tasks, experts
            and other runs will be kept.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => setDeleting(null)}>
            Cancel
          </Button>
          <Button
            color="error"
            disabled={busy || !!runs.find((run) => run.id === deleting)?.busy}
            onClick={() => {
              if (!deleting) return;
              setBusy(true);
              void onDelete(deleting)
                .then(() => setDeleting(null))
                .catch((e) => setError(e.message))
                .finally(() => setBusy(false));
            }}
          >
            Delete run
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
