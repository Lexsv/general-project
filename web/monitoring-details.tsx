import { useEffect, useState, useRef } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  LinearProgress,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import { InfrastructureContext } from "./monitoring-infrastructure";
import type {
  Analysis,
  EventDetails,
  SavedAnalysis,
} from "../shared/monitoring";
import { providerSupportsPricing } from "../shared/active-providers";
import { formatCost } from "../shared/request-cost";

export const monitoringHeaders = { "X-Day18-UI": "monitoring" };
const missing = "Unavailable";
const utc = (value: number) => new Date(value).toISOString();
const labels = { system: "System", filtered: "Filtered", error: "Error" };

const notApplicable = Symbol("Not applicable");
type Fields = Record<
  string,
  string | number | null | undefined | typeof notApplicable
>;

function Metadata({ fields, showAll }: { fields: Fields; showAll: boolean }) {
  const entries = Object.entries(fields).filter(
    ([, value]) => showAll || (value != null && value !== notApplicable),
  );
  if (!entries.length)
    return (
      <Typography variant="body2" color="text.secondary">
        No metadata recorded for this event.
      </Typography>
    );
  return (
    <Box
      component="dl"
      sx={{
        m: 0,
        display: "grid",
        columnGap: 1,
        rowGap: 0.5,
        gridTemplateColumns: "minmax(0,1fr)",
        "@container (min-width: 17rem)": {
          gridTemplateColumns: "repeat(2,minmax(0,1fr))",
        },
        "@container (min-width: 25rem)": {
          gridTemplateColumns: "repeat(3,minmax(0,1fr))",
        },
        "@container (min-width: 34rem)": {
          gridTemplateColumns: "repeat(4,minmax(0,1fr))",
        },
      }}
    >
      {entries.map(([label, value]) => (
        <Box
          key={label}
          sx={
            label === "Timestamp (UTC)"
              ? {
                  "@container (min-width: 17rem)": { gridColumn: "span 2" },
                }
              : undefined
          }
        >
          <Typography component="dt" variant="caption" color="text.secondary">
            {label}
          </Typography>
          <Typography
            component="dd"
            variant="body2"
            sx={{
              m: 0,
              overflowWrap: "anywhere",
              fontWeight: value == null || value === notApplicable ? 400 : 600,
              color:
                value == null || value === notApplicable
                  ? "text.secondary"
                  : "text.primary",
              ...(label.endsWith(" ID") &&
                value != null && {
                  fontFamily: "monospace",
                  userSelect: "all",
                }),
            }}
          >
            {value === notApplicable ? "Not applicable" : (value ?? missing)}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

export function AnalysisCard({ result }: { result: Analysis | SavedAnalysis }) {
  const sections = {
    "Incident Summary": result.summary,
    "Observed Facts": result.facts,
    "Probable Root Cause": result.probableCause,
    "Supporting Evidence": result.evidence,
    "Alternative Explanations": result.alternatives,
    "Confidence Level": result.confidence,
    "Recommended Actions": result.actions,
    "Verification Steps": result.verification,
    "Missing Information": result.missing.length
      ? result.missing
      : "No additional gaps identified in this sample.",
  };
  return (
    <Paper variant="outlined" sx={{ p: 2 }} aria-live="polite">
      <Typography variant="h6">
        {result.scope === "error"
          ? "AI Error Analysis"
          : labels[result.scope] + " analysis"}{" "}
        · {result.matched} events
        {result.partial ? " · Partial data" : ""}
      </Typography>
      {"analyzedAt" in result && (
        <Typography variant="caption" color="text.secondary">
          {utc(result.analyzedAt)} · {result.provider} ·{" "}
          {result.model ?? missing} · {result.coverage} evidence
        </Typography>
      )}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "repeat(2,minmax(0,1fr))" },
          gap: 1.5,
          mt: 1,
        }}
      >
        {Object.entries(sections).map(([heading, text]) => (
          <Box key={heading}>
            <Typography variant="subtitle2" color="primary.dark">
              {heading}
            </Typography>
            {(Array.isArray(text) ? text : [text]).map((line) => (
              <Typography key={line} variant="body2">
                {line}
              </Typography>
            ))}
          </Box>
        ))}
      </Box>
    </Paper>
  );
}

export function DetailContent({ data }: { data: EventDetails }) {
  const [showAll, setShowAll] = useState(true);
  const e = data.event;
  // Runtime lifecycle records have no inference request or billing context.
  const startup = e.operation === "listening";
  const runtime =
    startup || ["backend", "database", "export"].includes(e.operation ?? "");
  const event: Fields = {
    "Event ID": e.eventId,
    "Request ID": e.requestId,
    "Correlation ID": e.correlationId,
    Component: e.component,
    Operation: e.operation,
    Level: e.level.toUpperCase(),
    Service: e.service,
    Attempt: e.attempt ?? (runtime ? notApplicable : null),
    "Timestamp (UTC)": utc(e.timestamp),
  };
  const request: Fields = {
    Provider: e.provider ?? (runtime ? notApplicable : null),
    Model: e.model ?? (runtime ? notApplicable : null),
    "Duration (ms)": e.durationMs ?? (startup ? notApplicable : null),
    "HTTP status": e.httpStatus ?? (startup ? notApplicable : null),
    "Error category": e.category ?? (startup ? notApplicable : null),
    "Input tokens": e.inputTokens ?? (runtime ? notApplicable : null),
    "Output tokens": e.outputTokens ?? (runtime ? notApplicable : null),
    Cost:
      e.usd == null
        ? runtime || !providerSupportsPricing(e.provider)
          ? notApplicable
          : null
        : formatCost(e.usd) + (e.estimated ? " estimated" : " reported"),
  };
  const hasMissing = [...Object.values(event), ...Object.values(request)].some(
    (value) => value == null || value === notApplicable,
  );
  const compact =
    !showAll &&
    !data.related.length &&
    Object.values(request).every(
      (value) => value == null || value === notApplicable,
    );
  return (
    <Stack gap={1}>
      {data.partial && (
        <Alert severity="warning" sx={{ py: 0 }}>
          Partial application history
        </Alert>
      )}
      <Box
        sx={{
          display: "grid",
          gap: 1,
          gridTemplateColumns: "minmax(0,1fr)",
          "@container (min-width: 56rem)": {
            gridTemplateColumns: compact
              ? "2fr 1fr"
              : "repeat(2,minmax(0,1fr))",
          },
        }}
      >
        <Card
          variant="outlined"
          sx={{
            p: 1.25,
            containerType: "inline-size",
            "@container (min-width: 56rem)": {
              gridRow: compact ? "span 2" : "auto",
            },
          }}
        >
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            flexWrap="wrap"
            mb={0.5}
            sx={{
              borderBottom: 1,
              borderColor: "divider",
              pb: 0.5,
              minHeight: 34,
            }}
          >
            <Typography variant="subtitle1" fontWeight={700}>
              Event Details
            </Typography>
            {hasMissing && (
              <Button
                size="small"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {showAll ? "Hide unavailable fields" : "Show all fields"}
              </Button>
            )}
          </Stack>
          <Metadata fields={event} showAll={showAll} />
        </Card>
        <Card variant="outlined" sx={{ p: 1.25, containerType: "inline-size" }}>
          <Typography
            variant="subtitle1"
            fontWeight={700}
            sx={{
              borderBottom: 1,
              borderColor: "divider",
              pb: 0.5,
              mb: 0.5,
              minHeight: 34,
            }}
          >
            Request &amp; Response Metadata
          </Typography>
          <Metadata fields={request} showAll={showAll} />
        </Card>
        <Card
          variant="outlined"
          sx={{ px: 1.25, py: 1, gridColumn: compact ? "auto" : "1 / -1" }}
        >
          <Stack
            direction={data.related.length ? "column" : "row"}
            alignItems={data.related.length ? "stretch" : "center"}
            flexWrap="wrap"
            columnGap={1.5}
            rowGap={0.5}
          >
            <Typography variant="subtitle1" fontWeight={700}>
              Related Events{data.truncated ? " · Nearest 24" : ""}
            </Typography>
            {data.related.length ? (
              data.related.map((r) => (
                <Typography key={r.eventId} variant="body2">
                  {utc(r.timestamp)} · {r.reference} · {r.message}
                  {r.provider ? " · " + r.provider : ""}
                </Typography>
              ))
            ) : (
              <Typography variant="body2" color="text.secondary">
                No related records in this period.
              </Typography>
            )}
          </Stack>
        </Card>
      </Box>
      <InfrastructureContext context={data.infrastructure} />
    </Stack>
  );
}

export function EventPanel({
  query,
  analysis,
  saved,
  onSaved,
  busy,
  problem,
}: {
  query: string;
  analysis?: SavedAnalysis;
  saved?: boolean;
  onSaved?: (report: SavedAnalysis) => void;
  busy?: boolean;
  problem?: string;
}) {
  const [data, setData] = useState<EventDetails>();
  const [failed, setFailed] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy) top.current?.scrollIntoView({ block: "nearest" });
  }, [busy]);
  useEffect(() => {
    const c = new AbortController();
    setFailed(false);
    setData(undefined);
    void fetch("/api/monitoring/detail?" + query, {
      headers: monitoringHeaders,
      signal: c.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const details = await res.json();
        if (c.signal.aborted) return;
        setData(details);
        if (details.analysis) onSaved?.(details.analysis);
      })
      .catch(() => {
        if (!c.signal.aborted) setFailed(true);
      });
    return () => c.abort();
  }, [query, onSaved, saved]);
  const report = analysis ?? data?.analysis;
  return (
    <Stack
      spacing={1}
      sx={{
        py: 0.5,
        position: "sticky",
        left: (theme) => theme.spacing(2),
        maxWidth: (theme) => "calc(100cqi - " + theme.spacing(4) + ")",
        whiteSpace: "normal",
        overflowWrap: "anywhere",
      }}
    >
      {report ? (
        <AnalysisCard result={report} />
      ) : (
        (busy || problem || saved) && (
          <Stack
            ref={top}
            component={Card}
            aria-label="AI Error Analysis"
            spacing={1}
            sx={{ p: 1.25 }}
          >
            <Typography variant="h6">AI Error Analysis</Typography>
            {busy ? (
              <LinearProgress aria-label="Analyzing incident" />
            ) : problem ? (
              <Alert severity="warning">{problem}</Alert>
            ) : failed || data ? (
              <Alert severity="warning">
                Saved analysis unavailable. Refresh the list.
              </Alert>
            ) : (
              <LinearProgress aria-label="Loading saved analysis" />
            )}
          </Stack>
        )
      )}
      {failed ? (
        <Alert severity="error">
          Event details unavailable. Refresh the list.
        </Alert>
      ) : data ? (
        <DetailContent data={data} />
      ) : (
        <LinearProgress aria-label="Loading event details" />
      )}
    </Stack>
  );
}
