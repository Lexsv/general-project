import { WarningDonut, warningChartColors } from "./knowledge-warning-donut";
import {
  Alert,
  Box,
  Card,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { ComparisonChart } from "./knowledge-base-comparison";
import { compareBatches } from "./knowledge-comparison-data";
import {
  strategies,
  structuralMetrics,
  contextMetrics,
  type ChunkBatch,
  type QualityMetric,
} from "../shared/knowledge-chunk-config";
export const settingsLabel = (b: ChunkBatch) =>
  b.settings.size +
  " characters · " +
  b.settings.overlap +
  " overlap · " +
  b.settings.maxInput +
  " max" +
  (b.settings.separators ? " · " + b.settings.separators : "");
export function StoredComparison({ batches }: { batches: ChunkBatch[] }) {
  const { summaries, mismatchedSources, differentSettings } =
    compareBatches(batches);
  if (!summaries.some((s) => s.count))
    return (
      <Alert severity="info">
        Generate a batch in Chunks to compare the strategies.
      </Alert>
    );
  type S = (typeof summaries)[number];
  type V = string | number | null;
  const row = (label: string, read: (s: S) => V) => ({
    label,
    values: summaries.map((s) => (s.count ? read(s) : null)),
  });
  const metric = (key: QualityMetric) =>
    row(key, (s) => {
      const m = s.metrics.get(key);
      return !m
        ? "Unsupported"
        : m.supported === s.rows.length
          ? m.value
          : m.value +
            " (" +
            m.supported +
            "/" +
            s.rows.length +
            " documents assessed)";
    });
  const percent = (n: number, total: number) =>
    n + " (" + ((100 * n) / total).toFixed(1) + "%)";
  const warningCount = (s: S, key: "structural" | "context") => {
    const field =
      key === "structural" ? "structuralAffected" : "contextAffected";
    return s.rows.length &&
      s.rows.every((b) => {
        const value = b.summary?.[field];
        return (
          typeof value === "number" &&
          Number.isSafeInteger(value) &&
          value >= 0 &&
          value <= b.summary!.count
        );
      })
      ? s[key]
      : null;
  };
  const warningRow = (label: string, key: "structural" | "context") =>
    row(label, (s) => {
      const value = warningCount(s, key);
      return value === null ? "Unsupported" : percent(value, s.count);
    });
  const groups = [
    {
      title: "Chunk Statistics",
      rows: [
        row("Total chunks", (s) => s.count),
        row("Minimum size", (s) => s.min),
        row("Average size", (s) => s.avg),
        row("Maximum size", (s) => s.max),
      ],
    },
    { title: "Structural Integrity", rows: structuralMetrics.map(metric) },
    { title: "Context Integrity", rows: contextMetrics.map(metric) },
    {
      title: "Quality & Validation",
      rows: [
        warningRow("Chunks with structural warnings", "structural"),
        warningRow("Chunks with context warnings", "context"),
        row("Exact duplicate occurrences", (s) => s.duplicates),
        row("Integrity validation", (s) => s.integrity),
      ],
    },
  ];
  const grid = {
    display: "grid",
    gridTemplateColumns: {
      xs: "1fr",
      sm: "repeat(2,minmax(0,1fr))",
      lg: "repeat(4,minmax(0,1fr))",
    },
    gap: 1,
  };
  return (
    <Stack spacing={1}>
      {mismatchedSources && (
        <Alert severity="warning">
          The strategies cover different documents or normalized sources.
          Generate both for the same selection before comparing totals.
        </Alert>
      )}
      {differentSettings && (
        <Alert severity="warning">
          Generation settings differ across these batches. Size and warning
          rates may not be directly comparable.
        </Alert>
      )}
      <Box sx={grid}>
        {summaries.map((s, i) => (
          <Paper
            key={i}
            variant="outlined"
            sx={{
              p: 1.5,
              borderTop: 3,
              borderTopColor: i ? "success.main" : "primary.main",
            }}
          >
            <Typography variant="h6">{strategies[i]}</Typography>
            <Typography variant="h4">{s.count || "—"}</Typography>
            <Typography variant="body2">
              {s.count
                ? "chunks · " + s.rows.length + " documents"
                : "Not generated"}
            </Typography>
            {Array.from(new Set(s.rows.map(settingsLabel))).map((label) => (
              <Typography key={label} variant="caption" display="block">
                {label}
              </Typography>
            ))}
          </Paper>
        ))}
        <ComparisonChart
          title="Chunk count"
          compact
          rows={[
            {
              label: "Total chunks",
              values: summaries.map((s) => s.count || null),
            },
          ]}
        />
        <ComparisonChart
          title="Size distribution"
          compact
          rows={[
            "1–300 characters",
            "301–500 characters",
            "501+ characters",
          ].map((label, i) => ({
            label,
            values: summaries.map((s) => (s.count ? s.distribution[i] : null)),
          }))}
        />
      </Box>
      <Box
        component="section"
        aria-label="Detailed comparison"
        sx={{ minWidth: 0 }}
      >
        <Typography variant="h6" sx={{ mb: 0.5 }}>
          Detailed comparison
        </Typography>
        <Typography variant="body2" sx={{ mb: 1.5 }}>
          Structural totals count distinct source boundaries per document and
          category. Context totals count affected chunks.
        </Typography>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "minmax(0,1fr)",
              md: "repeat(2,minmax(0,1fr))",
            },
            gap: 1.5,
            alignItems: "stretch",
          }}
        >
          {groups.map((group) => (
            <Card
              key={group.title}
              variant="outlined"
              component="section"
              aria-label={group.title}
              sx={{ minWidth: 0, p: 1.5, borderRadius: 1.5 }}
            >
              <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                {group.title}
              </Typography>
              <TableContainer>
                <Table
                  size="small"
                  aria-label={`${group.title} comparison`}
                  sx={{
                    tableLayout: "fixed",
                    "& th,& td": {
                      px: { xs: 0.5, sm: 1 },
                      py: 0.5,
                      fontSize: 12,
                      verticalAlign: "top",
                      overflowWrap: "anywhere",
                      borderColor: "divider",
                    },
                    "& tbody tr:last-child th,& tbody tr:last-child td": {
                      borderBottom: 0,
                    },
                  }}
                >
                  <colgroup>
                    <col style={{ width: "44%" }} />
                    <col style={{ width: "28%" }} />
                    <col style={{ width: "28%" }} />
                  </colgroup>
                  <TableHead>
                    <TableRow>
                      {["Metric", ...strategies].map((name, i) => (
                        <TableCell
                          key={name}
                          align={i ? "right" : "left"}
                          sx={{
                            color: "text.secondary",
                            bgcolor: "action.hover",
                          }}
                        >
                          {name}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {group.rows.map((r) => (
                      <TableRow key={r.label}>
                        <TableCell
                          component="th"
                          scope="row"
                          sx={{ fontWeight: 400, color: "text.secondary" }}
                        >
                          {r.label}
                        </TableCell>
                        {r.values.map((value, i) => (
                          <TableCell
                            key={i}
                            align="right"
                            sx={{ fontWeight: 600 }}
                          >
                            {value ?? "—"}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </Card>
          ))}
        </Box>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "minmax(0,1fr)",
              md: "repeat(2,minmax(0,1fr))",
            },
            gap: 1.5,
            mt: 2,
          }}
        >
          {(["structural", "context"] as const).map((key) => (
            <Box
              key={key}
              component="section"
              aria-label={`${key === "structural" ? "Structural" : "Context"} warning rates`}
              sx={{ minWidth: 0 }}
            >
              <Typography variant="subtitle2" sx={{ mb: 1 }}>
                {key === "structural" ? "Structural" : "Context"} warnings
              </Typography>
              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: "repeat(2,minmax(0,1fr))",
                  gap: 1.5,
                }}
              >
                {summaries.map((summary, i) => (
                  <WarningDonut
                    key={strategies[i]}
                    kind={key === "structural" ? "Structural" : "Context"}
                    strategy={strategies[i]}
                    affected={warningCount(summary, key)}
                    total={summary.count}
                  />
                ))}
              </Box>
            </Box>
          ))}
        </Box>
        <Stack
          direction="row"
          flexWrap="wrap"
          gap={2}
          sx={{ mt: 1 }}
          aria-label="Warning chart legend"
        >
          {[
            { label: "With warnings", color: warningChartColors.warning },
            {
              label: "Without corresponding warnings",
              color: warningChartColors.clear,
            },
          ].map(({ label, color }) => (
            <Stack key={label} direction="row" alignItems="center" gap={0.75}>
              <Box
                component="span"
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: 0.5,
                  bgcolor: color,
                }}
              />
              <Typography variant="caption">{label}</Typography>
            </Stack>
          ))}
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Warning rates use affected chunks, not structural boundary totals.
          Structural and context warnings can overlap. Unavailable values are
          not zero.
        </Typography>
      </Box>
    </Stack>
  );
}
