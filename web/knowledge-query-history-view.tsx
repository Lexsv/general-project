import InfoOutlined from "@mui/icons-material/InfoOutlined";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  IconButton,
  Collapse,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import {
  HistoryExecutionDetails,
  type HistoryRecord,
  type HistoryNavigation,
} from "./knowledge-history-details";
export type { HistoryRecord } from "./knowledge-history-details";
import CheckCircleOutline from "@mui/icons-material/CheckCircleOutline";
import CancelOutlined from "@mui/icons-material/CancelOutlined";
import HelpOutline from "@mui/icons-material/HelpOutline";
import { AnswerMarkdown } from "./answer-markdown";
import { retrievalModeLabel } from "../shared/knowledge-rag-config";

const pageSize = 20;
export const executionNumber = (offset: number, index: number) =>
  offset + index + 1;
export const historyPageUrl = (offset: number) =>
  `/api/knowledge/query-history?limit=${pageSize}&offset=${offset}&sort=timestamp&direction=asc`;

function ExpandableCell({
  text,
  open,
  markdown,
  id,
  onCitation,
  verifiedRefs,
  unverifiedRefs,
}: {
  text: string;
  open: boolean;
  markdown?: boolean;
  id?: string;
  onCitation?: (ref: string) => void;
  verifiedRefs?: string[];
  unverifiedRefs?: string[];
}) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  return (
    <Box sx={{ position: "relative", minWidth: 0 }} id={id}>
      <Collapse in={open} collapsedSize={21} timeout={reduced ? 0 : 250}>
        <Box
          aria-hidden={!open}
          inert={!open}
          sx={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            visibility: open ? "visible" : "hidden",
          }}
        >
          {markdown ? (
            <AnswerMarkdown
              text={text}
              onCitation={onCitation}
              verifiedRefs={verifiedRefs}
              unverifiedRefs={unverifiedRefs}
            />
          ) : (
            <Typography
              variant="body2"
              sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            >
              {text}
            </Typography>
          )}
        </Box>
      </Collapse>
      {!open && (
        <Typography
          component="div"
          variant="body2"
          title={text}
          sx={{
            position: "absolute",
            inset: 0,
            bgcolor: "transparent",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            height: 21,
          }}
        >
          {onCitation ? (
            <AnswerMarkdown
              text={text}
              onCitation={onCitation}
              verifiedRefs={verifiedRefs}
              unverifiedRefs={unverifiedRefs}
            />
          ) : (
            text
          )}
        </Typography>
      )}
    </Box>
  );
}

export function HistoryTable({
  rows,
  offset,
  expanded,
  onToggle,
}: {
  rows: HistoryRecord[];
  offset: number;
  expanded: string | null;
  onToggle: (id: string) => void;
}) {
  const [dialog, setDialog] = useState<{
    id: string;
    navigation: HistoryNavigation;
  } | null>(null);
  const navigate = (id: string, tab: number, ref?: string) =>
    setDialog((previous) => ({
      id,
      navigation: {
        tab,
        focus: ref
          ? { ref, request: (previous?.navigation.focus?.request ?? 0) + 1 }
          : null,
      },
    }));
  const active = rows.find((row) => row.id === dialog?.id);
  return (
    <TableContainer
      sx={{ bgcolor: "background.paper", containerType: "inline-size" }}
    >
      <Table
        size="small"
        aria-label="Query history"
        sx={{
          tableLayout: "fixed",
          minWidth: 660,
          "& > thead > tr > th": {
            fontWeight: 700,
            bgcolor: "action.hover",
            color: "text.primary",
          },
          "& > thead > tr > th, & > tbody > tr > td": {
            py: 0.75,
            borderColor: "divider",
          },
        }}
      >
        <colgroup>
          <col style={{ width: 80 }} />
          <col />
          <col />
          <col style={{ width: 136 }} />
          <col style={{ width: 72 }} />
          <col style={{ width: 64 }} />
        </colgroup>
        <TableHead>
          <TableRow>
            <TableCell>Number</TableCell>
            <TableCell>Question</TableCell>
            <TableCell>Answer</TableCell>
            <TableCell>Retrieval Mode</TableCell>
            <TableCell align="center">RAG</TableCell>
            <TableCell align="center">Details</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => {
            const known =
              row.request.enabled === true || row.request.enabled === false;
            const title = !known
              ? "RAG state unavailable"
              : row.request.enabled
                ? "RAG enabled"
                : "RAG disabled";
            const answer =
              row.result?.answer ?? row.result?.error ?? "Unavailable";
            const isOpen = expanded === row.id;
            return (
              <TableRow
                key={row.id}
                hover
                tabIndex={0}
                aria-label={`Toggle answer for request ${executionNumber(offset, index)}`}
                aria-expanded={isOpen}
                aria-controls={`history-answer-${row.id}`}
                onClick={() => onToggle(row.id)}
                onKeyDown={(e) => {
                  if (
                    e.target === e.currentTarget &&
                    (e.key === "Enter" || e.key === " ")
                  ) {
                    e.preventDefault();
                    onToggle(row.id);
                  }
                }}
                sx={{
                  cursor: "pointer",
                  "& td": { verticalAlign: "top" },
                  "&:focus-visible": {
                    outline: 2,
                    outlineColor: "primary.main",
                    outlineOffset: -2,
                  },
                }}
              >
                <TableCell>{executionNumber(offset, index)}</TableCell>
                <TableCell>
                  <ExpandableCell
                    text={row.request.question}
                    open={isOpen}
                    markdown
                  />
                </TableCell>
                <TableCell>
                  <ExpandableCell
                    id={`history-answer-${row.id}`}
                    text={answer}
                    onCitation={(ref) => navigate(row.id, 4, ref)}
                    unverifiedRefs={row.result?.quotationValidation?.unverifiedReferences?.map(
                      (r) => r.ref,
                    )}
                    verifiedRefs={row.result?.quotationValidation?.confirmed.map(
                      (q) => q.ref,
                    )}
                    open={isOpen}
                    markdown
                  />
                </TableCell>
                <TableCell>
                  {known && row.request.enabled
                    ? retrievalModeLabel(row.request).replace(" Search", "")
                    : "—"}
                </TableCell>
                <TableCell align="center">
                  <Tooltip title={title}>
                    <Box
                      component="span"
                      role="img"
                      aria-label={title}
                      sx={{ display: "inline-flex" }}
                    >
                      {!known ? (
                        <HelpOutline color="disabled" fontSize="small" />
                      ) : row.request.enabled ? (
                        <CheckCircleOutline color="success" fontSize="small" />
                      ) : (
                        <CancelOutlined color="error" fontSize="small" />
                      )}
                    </Box>
                  </Tooltip>
                </TableCell>
                <TableCell align="center">
                  <Tooltip title="Execution details">
                    <IconButton
                      size="small"
                      color="primary"
                      aria-label={`Execution details for request ${executionNumber(offset, index)}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        navigate(row.id, 0);
                      }}
                    >
                      <InfoOutlined fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {active && (
        <HistoryExecutionDetails
          record={active}
          navigation={dialog!.navigation}
          onNavigate={(tab, ref) => navigate(active.id, tab, ref)}
          onClose={() => setDialog(null)}
        />
      )}
    </TableContainer>
  );
}

export function QueryHistoryView() {
  const [rows, setRows] = useState<HistoryRecord[]>([]),
    [offset, setOffset] = useState(0),
    [total, setTotal] = useState(0),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [expanded, setExpanded] = useState<string | null>(null);
  const sequence = useRef(0);
  const [confirmClear, setConfirmClear] = useState(false),
    [clearing, setClearing] = useState(false);
  const clearInFlight = useRef(false);
  const load = useCallback(async (next: number) => {
    const serial = ++sequence.current;
    setLoading(true);
    try {
      const response = await fetch(historyPageUrl(next), {
        headers: { "X-Day18-UI": "knowledge" },
        cache: "no-store",
      });
      if (!response.ok) throw Error("Query history is unavailable.");
      const data = (await response.json()) as {
        items: HistoryRecord[];
        total: number;
      };
      if (serial !== sequence.current) return;
      setRows(data.items);
      setTotal(data.total);
      setOffset(next);
      setExpanded(null);
      setError("");
    } catch (e) {
      if (serial === sequence.current)
        setError(
          e instanceof Error ? e.message : "Query history is unavailable.",
        );
    } finally {
      if (serial === sequence.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load(0);
    return () => {
      sequence.current++;
    };
  }, [load]);
  async function clearHistory() {
    if (clearInFlight.current) return;
    clearInFlight.current = true;
    setClearing(true);
    // Invalidate any list response already in flight before clearing storage.
    sequence.current++;
    try {
      const response = await fetch("/api/knowledge/query-history", {
        method: "DELETE",
        headers: {
          "X-Day18-UI": "knowledge",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirm: true }),
      });
      if (!response.ok)
        throw Error(
          "Could not clear query history. Existing records were preserved.",
        );
      setRows([]);
      setTotal(0);
      setOffset(0);
      setExpanded(null);
      setConfirmClear(false);
      setError("");
      window.dispatchEvent(new Event("knowledge-history-changed"));
      await load(0);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not clear query history.",
      );
    } finally {
      clearInFlight.current = false;
      setClearing(false);
    }
  }
  return (
    <Stack spacing={1}>
      <Stack direction="row" justifyContent="flex-end">
        <Button
          size="small"
          color="error"
          disabled={loading || clearing || !total}
          onClick={() => setConfirmClear(true)}
        >
          Clear History
        </Button>
      </Stack>
      <Dialog
        open={confirmClear}
        onClose={clearing ? undefined : () => setConfirmClear(false)}
        aria-labelledby="clear-history-title"
      >
        <DialogTitle id="clear-history-title">Clear Q&A history?</DialogTitle>
        <DialogContent>
          Delete all Q&A executions and their saved diagnostics, including
          failed and degraded requests? Documents, chunks, embeddings and
          provider settings will be preserved.
        </DialogContent>
        <DialogActions>
          <Button disabled={clearing} onClick={() => setConfirmClear(false)}>
            Cancel
          </Button>
          <Button
            color="error"
            disabled={clearing}
            onClick={() => void clearHistory()}
          >
            {clearing ? "Clearing…" : "Clear History"}
          </Button>
        </DialogActions>
      </Dialog>
      {error && <Alert severity="error">{error}</Alert>}
      {loading && !rows.length && (
        <Typography role="status">Loading history…</Typography>
      )}
      {!loading && !error && !rows.length && (
        <Typography color="text.secondary">No recorded executions.</Typography>
      )}
      {!!rows.length && (
        <HistoryTable
          rows={rows}
          offset={offset}
          expanded={expanded}
          onToggle={(id) =>
            setExpanded((current) => (current === id ? null : id))
          }
        />
      )}
      <Stack direction="row" alignItems="center" spacing={1}>
        <Button
          disabled={loading || clearing || offset === 0}
          onClick={() => void load(Math.max(0, offset - pageSize))}
        >
          Previous page
        </Button>
        <Typography variant="caption">
          {loading && !rows.length
            ? "Loading…"
            : total
              ? `${offset + 1}–${Math.min(offset + rows.length, total)} of ${total}`
              : "0 executions"}
        </Typography>
        <Button
          disabled={loading || clearing || offset + rows.length >= total}
          onClick={() => void load(offset + rows.length)}
        >
          Next page
        </Button>
      </Stack>
    </Stack>
  );
}
