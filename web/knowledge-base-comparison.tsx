import {
  Box,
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
import {
  comparison,
  contextWarnings,
  strategies,
  structuralWarnings,
  type Chunk,
} from "./knowledge-base-data";

const colors = ["primary.main", "success.main"] as const;
type Row = { label: string; values: (number | null)[] };
export function ComparisonChart({
  title,
  rows,
  compact = false,
}: {
  title: string;
  rows: Row[];
  compact?: boolean;
}) {
  const maximum = Math.max(
    1,
    ...rows.flatMap((row) => row.values.map((v) => v ?? 0)),
  );
  return (
    <Paper
      component="figure"
      aria-label={title}
      variant="outlined"
      sx={{ m: 0, p: compact ? 1.5 : 2.5, minWidth: 0 }}
    >
      <Typography component="figcaption" variant="h6" mb={compact ? 0.5 : 2}>
        {title}
      </Typography>
      <Stack spacing={compact ? 0.3 : 1.4}>
        {rows.map((row) => (
          <Box key={row.label}>
            <Typography variant="caption" color="text.secondary">
              {row.label}
            </Typography>
            {row.values.map((value, i) => (
              <Stack
                key={i}
                direction="row"
                alignItems="center"
                gap={1}
                aria-label={strategies[i] + ": " + value}
              >
                <Box
                  sx={{
                    height: 7,
                    flex: 1,
                    bgcolor: "background.default",
                    borderRadius: 1,
                  }}
                >
                  <Box
                    sx={{
                      height: "100%",
                      width: (100 * (value ?? 0)) / maximum + "%",
                      bgcolor: colors[i],
                      borderRadius: 1,
                    }}
                  />
                </Box>
                <Typography
                  variant="caption"
                  sx={{ minWidth: 20, textAlign: "right" }}
                >
                  {value ?? "—"}
                </Typography>
              </Stack>
            ))}
          </Box>
        ))}
      </Stack>
    </Paper>
  );
}
export function StrategyComparison({ chunks }: { chunks: Chunk[] }) {
  const summaries = strategies.map((s) =>
    comparison(chunks.filter((c) => c.strategy === s)),
  );
  type Summary = (typeof summaries)[number];
  const row = (label: string, get: (s: Summary) => number): Row => ({
    label,
    values: summaries.map(get),
  });
  const counts = row("Total chunks", (s) => s.count);
  const structural = [
    "Broken sentences",
    "Broken functions",
    "Broken tables",
    "Broken lists",
  ].map((label, i) => row(label, (s) => s.structural[i]));
  const context = contextWarnings.map((label, i) =>
    row(label, (s) => s.context[i]),
  );
  const metrics = [
    counts,
    row("Minimum size (characters)", (s) => s.min),
    row("Average size (characters)", (s) => s.avg),
    row("Maximum size (characters)", (s) => s.max),
    ...structural,
    ...context,
  ];
  const grid = {
    display: "grid",
    gridTemplateColumns: { xs: "1fr", sm: "repeat(2,minmax(0,1fr))" },
    gap: 2,
  };
  return (
    <Stack spacing={2}>
      <Box sx={grid}>
        {summaries.map((s, i) => (
          <Paper
            key={strategies[i]}
            variant="outlined"
            sx={{ p: 2.5, borderTop: 3, borderTopColor: colors[i] }}
          >
            <Typography variant="h6">{strategies[i]}</Typography>
            <Stack direction="row" alignItems="baseline" spacing={1}>
              <Typography variant="h4" component="div">
                {s.count}
              </Typography>
              <Typography variant="body2">chunks</Typography>
            </Stack>
            <Typography variant="body2" color="text.secondary" mt={1}>
              Min {s.min} · Avg {s.avg} · Max {s.max} characters
            </Typography>
            <Typography variant="body2">
              {s.violations} structural violations · {s.missing} chunks missing
              context
            </Typography>
          </Paper>
        ))}
      </Box>
      <Stack
        direction="row"
        alignItems="center"
        flexWrap="wrap"
        gap={2}
        aria-label="Chart legend"
      >
        {strategies.map((s, i) => (
          <Stack key={s} direction="row" gap={0.75} alignItems="center">
            <Box
              sx={{
                width: 12,
                height: 8,
                borderRadius: 0.5,
                bgcolor: colors[i],
              }}
            />
            <Typography variant="caption">{s}</Typography>
          </Stack>
        ))}
      </Stack>
      <Box sx={grid}>
        <ComparisonChart title="Chunk count" rows={[counts]} />
        <ComparisonChart
          title="Size distribution"
          rows={["1–80 characters", "81–120 characters", "121+ characters"].map(
            (label, i) => row(label, (s) => s.distribution[i]),
          )}
        />
        <ComparisonChart
          title="Structural violations"
          rows={structuralWarnings.map((label, i) =>
            row(label, (s) => s.structural[i]),
          )}
        />
        <ComparisonChart title="Context loss" rows={context} />
      </Box>
      <Paper variant="outlined" sx={{ minWidth: 0 }}>
        <Typography variant="h6" p={2}>
          Detailed comparison
        </Typography>
        <TableContainer>
          <Table size="small" aria-label="Detailed comparison">
            <TableHead>
              <TableRow>
                {["Metric", ...strategies].map((s, i) => (
                  <TableCell key={s} align={i ? "right" : "left"}>
                    {s}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {metrics.map((metric) => (
                <TableRow key={metric.label}>
                  <TableCell component="th" scope="row">
                    {metric.label}
                  </TableCell>
                  {metric.values.map((n, i) => (
                    <TableCell key={i} align="right">
                      {n}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>
    </Stack>
  );
}
