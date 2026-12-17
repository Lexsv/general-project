import { admissionMessages } from "../shared/execution-policy";
import {
  AnalysisCard,
  EventPanel,
  monitoringHeaders as headers,
} from "./monitoring-details";
import { Fragment, useState, useEffect, useRef, useCallback } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  LinearProgress,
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
  Tooltip,
  Typography,
} from "@mui/material";
import CheckCircleOutline from "@mui/icons-material/CheckCircleOutline";
import { GrafanaIcon } from "./monitoring-grafana-icon";
import Refresh from "@mui/icons-material/Refresh";
import AutoAwesomeOutlined from "@mui/icons-material/AutoAwesomeOutlined";
import {
  periods,
  levels,
  components,
  type Analysis,
  type SavedAnalysis,
  type LogEntry,
  type Metrics,
  type LogPage,
} from "../shared/monitoring";
import { formatCost } from "../shared/request-cost";
import {
  WorkspaceHeaderSlot,
  WorkspaceTabs,
  WorkspaceTab,
} from "./workspace-navigation";

const time = (ms: number) => new Date(ms).toLocaleString();
const duration = (ms: number) =>
  ms.toLocaleString(undefined, { maximumFractionDigits: 1 }) + " ms";
const unavailable = "Unavailable";
const pageSize = 25;

export function MetricsTable({ data: m }: { data: Metrics }) {
  if (
    !m.partial &&
    !m.eventCount &&
    !m.requests &&
    !m.toolCalls &&
    !m.agentRuns
  )
    return <Alert severity="info">No events recorded in this period.</Alert>;
  const requestCoverage =
    m.requests == null
      ? unavailable
      : m.sources &&
          (!m.sources.journal ||
            !m.sources.playground ||
            m.sources.receiptSources < 2)
        ? "Partial request sources"
        : "All observed attempts";
  const priced = m.billing === "partial" ? "Partial · " : "";
  const rows = [
    [
      "Events",
      m.eventCount,
      m.eventErrors == null
        ? unavailable
        : m.eventErrors + " error or critical",
    ],
    ["Provider requests", m.requests, requestCoverage],
    ["Failed requests", m.errors, "Includes timeouts"],
    [
      "Local / cloud",
      m.local == null ? null : m.local + " / " + m.cloud,
      m.unknown == null ? unavailable : m.unknown + " unknown",
    ],
    [
      "Input tokens",
      m.inputTokens,
      m.requests == null ? unavailable : m.coverage.input + " receipts",
    ],
    [
      "Output tokens",
      m.outputTokens,
      m.requests == null ? unavailable : m.coverage.output + " receipts",
    ],
    [
      "Reported cost",
      m.reportedUsd == null ? null : formatCost(m.reportedUsd),
      priced + "Provider receipts · USD",
    ],
    [
      "Estimated cost",
      m.estimatedUsd == null ? null : formatCost(m.estimatedUsd),
      m.requests == null
        ? unavailable
        : priced +
          m.coverage.priced +
          " priced overall · USD" +
          (m.local ? " · Local API charge $0" : ""),
    ],
    [
      "Average latency",
      m.averageMs == null ? null : duration(m.averageMs),
      m.requests == null ? unavailable : m.coverage.timed + " timed requests",
    ],
    ["p95 latency", m.p95Ms == null ? null : duration(m.p95Ms), "Nearest rank"],
    [
      "Agent runs",
      m.agentRuns,
      m.agentErrors == null ? unavailable : m.agentErrors + " with failures",
    ],
    ["Provider fallbacks", m.fallbacks, "Hybrid routing"],
    ["Retries", m.retries, "Journal attempts after the first"],
    [
      "Tool calls",
      m.toolCalls,
      m.toolErrors == null ? unavailable : m.toolErrors + " failed",
    ],
  ];
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0,1fr)",
          lg: "minmax(0,3fr) minmax(0,2fr)",
        },
        alignItems: "start",
        gap: 2,
      }}
    >
      <Stack gap={2} sx={{ minWidth: 0 }}>
        <TableContainer component={Paper} variant="outlined">
          <Table size="small" aria-label="Provider and tool metrics">
            <TableHead>
              <TableRow>
                <TableCell>Metric</TableCell>
                <TableCell align="right">Value</TableCell>
                <TableCell>Coverage</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map(([label, value, detail]) => (
                <TableRow key={label}>
                  <TableCell component="th" scope="row">
                    {label}
                  </TableCell>
                  <TableCell
                    align="right"
                    sx={{ fontWeight: 650, fontVariantNumeric: "tabular-nums" }}
                  >
                    {value?.toLocaleString() ?? unavailable}
                  </TableCell>
                  <TableCell sx={{ color: "text.secondary" }}>
                    {detail}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {!!m.providers?.length && (
          <TableContainer component={Paper} variant="outlined">
            <Table size="small" aria-label="Provider reliability">
              <TableHead>
                <TableRow>
                  <TableCell>Provider</TableCell>
                  <TableCell>Model</TableCell>
                  <TableCell>Requests</TableCell>
                  <TableCell>Failures</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {m.providers.map((g, i) => (
                  <TableRow key={i}>
                    <TableCell>{g.provider ?? unavailable}</TableCell>
                    <TableCell>{g.model ?? unavailable}</TableCell>
                    <TableCell>{g.requests}</TableCell>
                    <TableCell>{g.errors}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {m.providersTruncated && (
              <Typography variant="caption">
                Top 20 groups by request count
              </Typography>
            )}
          </TableContainer>
        )}
      </Stack>
      <Stack spacing={2}>
        {(["slow", "expensive"] as const).map((key) => (
          <Paper key={key} variant="outlined" sx={{ p: 2 }}>
            <Typography variant="subtitle1" fontWeight={700}>
              {key === "slow" ? "Slowest requests" : "Most expensive requests"}
            </Typography>
            {!m[key].length && (
              <Typography color="text.secondary">{unavailable}</Typography>
            )}
            {m[key].map((item) => (
              <Stack
                direction="row"
                justifyContent="space-between"
                alignItems="baseline"
                gap={1}
                key={item.reference}
                sx={{ py: 0.6 }}
              >
                <Typography
                  component="code"
                  variant="body2"
                  fontFamily="monospace"
                  title={time(item.timestamp)}
                >
                  {item.reference}
                </Typography>
                <Typography variant="body2" fontWeight={600}>
                  {key === "slow"
                    ? duration(item.value)
                    : formatCost(item.value)}
                </Typography>
              </Stack>
            ))}
          </Paper>
        ))}
        <Typography variant="caption" color="text.secondary">
          Match references in Logs. Costs include known receipts only.
        </Typography>
      </Stack>
    </Box>
  );
}

function RowActions({
  entry,
  busy,
  running,
  done,
  failed,
  analyze,
}: {
  entry: LogEntry;
  busy: boolean;
  running: boolean;
  done: boolean;
  failed: boolean;
  analyze?: (id: string) => void;
}) {
  const id = entry.eventId;
  const label = done
    ? "Analysis complete · Saved in event details"
    : running
      ? "Analyzing error…"
      : busy
        ? "Another analysis is running"
        : failed
          ? "Retry error analysis"
          : "Analyze error";
  const grafanaLabel = entry.grafana
    ? "Open in Grafana"
    : "Grafana unavailable";
  return (
    <Stack direction="row" gap={0.5} alignItems="center">
      <Box sx={{ width: 30 }}>
        {id && (entry.level === "error" || entry.level === "critical") && (
          <Tooltip title={label} describeChild>
            <Box
              component="span"
              sx={{ display: "flex" }}
              onClick={(e) => e.stopPropagation()}
            >
              <IconButton
                size="small"
                color="primary"
                aria-label={label}
                aria-busy={running}
                disabled={busy || done || running}
                onClick={() => analyze?.(id)}
                sx={
                  done
                    ? { "&.Mui-disabled": { color: "success.main" } }
                    : undefined
                }
              >
                {done ? (
                  <CheckCircleOutline fontSize="small" />
                ) : running ? (
                  <CircularProgress size={20} aria-label="Analyzing error" />
                ) : (
                  <AutoAwesomeOutlined fontSize="small" />
                )}
              </IconButton>
            </Box>
          </Tooltip>
        )}
      </Box>
      <Tooltip title={grafanaLabel} describeChild>
        <Box
          component="span"
          sx={{ display: "flex" }}
          onClick={(e) => e.stopPropagation()}
        >
          <IconButton
            component="a"
            size="small"
            color="primary"
            aria-label={grafanaLabel}
            disabled={!entry.grafana}
            href={entry.grafana ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
          >
            <GrafanaIcon />
          </IconButton>
        </Box>
      </Tooltip>
    </Stack>
  );
}

export function LogTable({
  data,
  period = "24h",
  expanded,
  onExpand,
  analyze,
  busy,
  incident,
  reports = {},
  failures = {},
  onSaved,
}: {
  data: LogPage;
  period?: string;
  expanded?: string;
  onExpand?: (id?: string) => void;
  analyze?: (id: string) => void;
  busy?: boolean;
  incident?: string;
  reports?: Record<string, SavedAnalysis>;
  failures?: Record<string, string>;
  onSaved?: (report: SavedAnalysis) => void;
}) {
  if (!data.entries.length)
    return <Alert severity="info">No events match these filters.</Alert>;
  return (
    <TableContainer
      component={Paper}
      variant="outlined"
      sx={{ containerType: "inline-size" }}
    >
      <Table size="small" aria-label="Monitoring logs">
        <TableHead>
          <TableRow>
            {[
              "Time (local)",
              "Level",
              "Component",
              "Message",
              "Request reference",
              "Analysis",
            ].map((title) => (
              <TableCell key={title}>{title}</TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {data.entries.map((entry, i) => {
            const id = entry.eventId;
            const open = !!id && id === expanded;
            const eligible =
              !!id && (entry.level === "error" || entry.level === "critical");
            const analysis = eligible ? reports[id] : undefined;
            const done = !!analysis || entry.analysisStatus === "completed";
            const running =
              !done &&
              eligible &&
              ((!!busy && id === incident) ||
                entry.analysisStatus === "analyzing");
            const problem =
              eligible && !done && !running
                ? failures[id] ||
                  (entry.analysisStatus === "failed"
                    ? "Analysis failed. Use the analysis icon to retry."
                    : undefined)
                : undefined;
            const detailsId = "monitoring-event-" + id;
            const toggle = () => onExpand?.(open ? undefined : id);
            return (
              <Fragment key={id ?? i}>
                <TableRow
                  hover={!!id}
                  selected={open}
                  tabIndex={id ? 0 : undefined}
                  aria-expanded={id ? open : undefined}
                  aria-controls={open ? detailsId : undefined}
                  onClick={id ? toggle : undefined}
                  onKeyDown={(event) => {
                    if (!id || event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (!event.repeat) toggle();
                    }
                  }}
                  sx={{
                    cursor: id ? "pointer" : undefined,
                    "&:focus-visible": {
                      outline: 2,
                      outlineColor: "primary.main",
                      outlineOffset: -2,
                    },
                  }}
                >
                  <TableCell>{time(entry.timestamp)}</TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      variant="outlined"
                      color={
                        entry.level === "critical"
                          ? "error"
                          : entry.level === "debug"
                            ? "default"
                            : entry.level
                      }
                      label={entry.level.toUpperCase()}
                    />
                  </TableCell>
                  <TableCell>{entry.component}</TableCell>
                  <TableCell>{entry.message}</TableCell>
                  <TableCell sx={{ fontFamily: "monospace" }}>
                    {entry.reference}
                  </TableCell>
                  <TableCell>
                    <RowActions
                      entry={entry}
                      busy={!!busy}
                      running={running}
                      done={done}
                      failed={!!problem}
                      analyze={analyze}
                    />
                  </TableCell>
                </TableRow>
                {id && (
                  <TableRow aria-hidden={!open}>
                    <TableCell
                      colSpan={6}
                      sx={{
                        py: 0,
                        borderBottom: open ? undefined : 0,
                        bgcolor: "background.default",
                      }}
                    >
                      <Collapse
                        in={open}
                        timeout="auto"
                        unmountOnExit
                        onEntered={(panel) => {
                          if (running)
                            panel
                              .querySelector('[aria-label="AI Error Analysis"]')
                              ?.scrollIntoView({ block: "nearest" });
                        }}
                      >
                        <Box id={detailsId} sx={{ py: 0.75 }}>
                          <EventPanel
                            query={new URLSearchParams({
                              period,
                              eventId: id,
                              asOf: String(data.asOf),
                            }).toString()}
                            analysis={analysis}
                            saved={entry.analysisStatus === "completed"}
                            onSaved={onSaved}
                            busy={running}
                            problem={problem}
                          />
                        </Box>
                      </Collapse>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function Selector({
  label,
  value,
  options,
  change,
}: {
  label: string;
  value: string;
  options: readonly string[];
  change: (v: string) => void;
}) {
  return (
    <TextField
      select
      fullWidth={false}
      size="small"
      label={label}
      value={value}
      onChange={(e) => change(e.target.value)}
      sx={{ minWidth: 125 }}
    >
      {options.map((option) => (
        <MenuItem key={option} value={option}>
          {option}
        </MenuItem>
      ))}
    </TextField>
  );
}

export function MonitoringPage() {
  const [tab, select] = useState("metrics"),
    [period, setPeriod] = useState("24h");
  const [level, setLevel] = useState("All"),
    [component, setComponent] = useState("All");
  const [expanded, setExpanded] = useState<string>(),
    [incident, setIncident] = useState<string>();
  const [search, setSearch] = useState(""),
    [reference, setReference] = useState("");
  const [filters, setFilters] = useState({ search: "", reference: "" });
  const [page, setPage] = useState<{ offset: number; asOf?: number }>({
    offset: 0,
  });
  const [data, setData] = useState<Metrics | LogPage>(),
    [error, setError] = useState("");
  const [analysis, setAnalysis] = useState<Analysis>(),
    [busy, setBusy] = useState(false),
    [problem, setProblem] = useState("");
  const [reports, setReports] = useState<Record<string, SavedAnalysis>>({});
  const [failures, setFailures] = useState<Record<string, string>>({});
  const remember = useCallback((report: SavedAnalysis) => {
    setReports((previous) => ({ ...previous, [report.eventId]: report }));
  }, []);
  const pending = useRef<AbortController | null>(null);
  const reset = () => setPage({ offset: 0 });
  function addFilters(query: URLSearchParams) {
    if (level !== "All") query.set("level", level);
    if (component !== "All") query.set("component", component);
    if (filters.search) query.set("search", filters.search);
    if (filters.reference) query.set("reference", filters.reference);
  }
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ period });
    if (tab === "logs") {
      addFilters(query);
      if (page.asOf) query.set("asOf", String(page.asOf));
      query.set("offset", String(page.offset));
      query.set("limit", String(pageSize));
    }
    setExpanded(undefined);
    setIncident(undefined);
    setData(undefined);
    setReports({});
    setFailures({});
    setError("");
    setAnalysis(undefined);
    setProblem("");
    setBusy(false);
    let refresh: ReturnType<typeof setTimeout>;
    const load = () =>
      fetch("/api/monitoring/" + tab + "?" + query, {
        headers,
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw Error();
          const value = await response.json();
          if (controller.signal.aborted) return;
          setData(value);
          // Another tab may be analyzing. Recheck the same page without issuing a POST.
          if (
            value.entries?.some(
              (e: LogEntry) => e.analysisStatus === "analyzing",
            )
          ) {
            query.set("asOf", String(value.asOf));
            refresh = setTimeout(load, 5000);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setError("Monitoring data unavailable. Refresh to try again.");
        });
    void load();
    return () => {
      clearTimeout(refresh);
      controller.abort();
      pending.current?.abort();
      pending.current = null;
    };
  }, [period, tab, level, component, page, filters]);

  async function analyze(scope: Analysis["scope"], eventId?: string) {
    if (busy || pending.current || !data) return;
    if (
      eventId &&
      (reports[eventId] ||
        ("entries" in data &&
          data.entries.some(
            (e) =>
              e.eventId === eventId &&
              (e.analysisStatus === "completed" ||
                e.analysisStatus === "analyzing"),
          )))
    )
      return;
    const failed = (message: string) => {
      if (eventId) setFailures((prev) => ({ ...prev, [eventId]: message }));
      else setProblem(message);
    };
    setIncident(eventId);
    if (eventId) setExpanded(eventId);
    const query = new URLSearchParams({ period, scope });
    if (scope !== "system") query.set("asOf", String(data.asOf));
    if (scope === "filtered") addFilters(query);
    if (eventId) query.set("eventId", eventId);
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setProblem("");
    setAnalysis(undefined);
    try {
      const res = await fetch("/api/monitoring/analyze?" + query, {
        method: "POST",
        body: "{}",
        headers: { ...headers, "Content-Type": "application/json" },
        signal: controller.signal,
      });
      if (res.status === 403) {
        const {limitCode} = await res.json();
        if (!controller.signal.aborted && Object.hasOwn(admissionMessages,limitCode)) {
          failed(admissionMessages[limitCode as keyof typeof admissionMessages]);
          return;
        }
      }
      if (res.status === 422) {
        if (!controller.signal.aborted)
          failed(
            "Analysis budget exceeded. Review the configured token allowance.",
          );
        return;
      }
      if (!res.ok) throw Error();
      const result = await res.json();
      if (controller.signal.aborted) return;
      if (eventId) {
        if (result.eventId !== eventId || result.status !== "completed")
          throw Error();
        remember(result);
      } else setAnalysis(result);
    } catch {
      if (!controller.signal.aborted)
        failed(
          "Analysis unavailable. Check Manager Chat configuration and budget, then try again.",
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <Stack spacing={2}>
      <WorkspaceHeaderSlot module="monitoring" area="selector">
        <Selector
          label="Period"
          value={period}
          options={Object.keys(periods)}
          change={(value) => {
            setPeriod(value);
            reset();
          }}
        />
      </WorkspaceHeaderSlot>
      <WorkspaceHeaderSlot module="monitoring" area="navigation">
        <WorkspaceTabs
          value={tab}
          aria-label="Monitoring views"
          onChange={(_, v) => {
            select(v);
            reset();
          }}
        >
          <WorkspaceTab value="metrics" label="Metrics" />
          <WorkspaceTab value="logs" label="Logs" />
        </WorkspaceTabs>
      </WorkspaceHeaderSlot>
      <WorkspaceHeaderSlot module="monitoring" area="actions">
        <Button startIcon={<Refresh />} onClick={reset}>
          Refresh
        </Button>
        <Button
          variant="outlined"
          color="primary"
          startIcon={<AutoAwesomeOutlined />}
          disabled={!data || busy}
          onClick={() => analyze("system")}
        >
          {busy && !incident ? "Analyzing…" : "Analyze System"}
        </Button>
      </WorkspaceHeaderSlot>
      <Stack direction="row" alignItems="center" gap={2} flexWrap="wrap">
        {tab === "logs" && (
          <>
            <Selector
              label="Level"
              options={["All", ...levels]}
              value={level}
              change={(v) => {
                setLevel(v);
                reset();
              }}
            />
            <Selector
              label="Component"
              options={["All", ...components]}
              value={component}
              change={(v) => {
                setComponent(v);
                reset();
              }}
            />
            <Box
              component="form"
              sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}
              onSubmit={(e) => {
                e.preventDefault();
                setFilters({ search: search.trim(), reference });
                reset();
              }}
            >
              <TextField
                fullWidth={false}
                size="small"
                label="Search logs"
                value={search}
                onChange={(e) => setSearch(e.target.value.slice(0, 80))}
              />
              <TextField
                fullWidth={false}
                size="small"
                label="Request reference"
                value={reference}
                onChange={(e) =>
                  setReference(e.target.value.toLowerCase().slice(0, 12))
                }
                inputProps={{ pattern: "[a-f0-9]*" }}
              />
              <Button type="submit">Apply</Button>
            </Box>
            <Button
              variant="outlined"
              onClick={() => analyze("filtered")}
              disabled={
                !data ||
                busy ||
                search.trim() !== filters.search ||
                reference !== filters.reference ||
                ("entries" in data && !data.entries.length)
              }
            >
              Analyze Filtered
            </Button>
          </>
        )}
        <Typography variant="body2" color="text.secondary">
          Last {period}
          {data && " · Through " + time(data.asOf)}
          {tab === "logs" &&
            ` · ${data && "entries" in data ? (data.total ?? data.entries.length) : "…"} matching events across all pages. Analyze System ignores filters.`}
        </Typography>
      </Stack>
      {!data && !error && (
        <LinearProgress aria-label="Loading monitoring data" />
      )}
      {error && <Alert severity="error">{error}</Alert>}
      {busy && !incident && <LinearProgress aria-label="Analyzing scope" />}
      {!incident && problem && <Alert severity="warning">{problem}</Alert>}
      {data?.partial && (
        <Alert severity="warning">
          Partial data. Some records are unavailable or outside the scan limit.
        </Alert>
      )}
      {!incident && analysis && <AnalysisCard result={analysis} />}
      {data &&
        ("entries" in data ? (
          <>
            <LogTable
              data={data}
              period={period}
              expanded={expanded}
              onExpand={setExpanded}
              analyze={(id) => analyze("error", id)}
              incident={incident}
              busy={busy}
              reports={reports}
              failures={failures}
              onSaved={remember}
            />
            <Stack
              direction="row"
              justifyContent="flex-end"
              alignItems="center"
              gap={1}
            >
              <Button
                disabled={!page.offset}
                onClick={() =>
                  setPage({ offset: page.offset - pageSize, asOf: data.asOf })
                }
              >
                Previous
              </Button>
              <Typography variant="body2">
                Page {1 + page.offset / pageSize}
              </Typography>
              <Button
                disabled={!data.hasMore}
                onClick={() =>
                  setPage({ offset: page.offset + pageSize, asOf: data.asOf })
                }
              >
                Next
              </Button>
            </Stack>
          </>
        ) : (
          <MetricsTable data={data} />
        ))}
    </Stack>
  );
}
