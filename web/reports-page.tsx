import { useState } from "react";
import { Box, Button, Stack, Typography } from "@mui/material";
import ArrowBack from "@mui/icons-material/ArrowBack";

const reports: ReadonlyArray<{ day: number; title?: string; url?: string }> = [
  { day: 28, title: "LLM Benchmark & QA", url: new URL("../docs/day28/day28-llm-benchmark.html", import.meta.url).href },
  { day: 29, title: "Local LLM Optimization Benchmark", url: new URL("../docs/day29/local-llm-benchmark.html", import.meta.url).href },
  { day: 30, title: "Model Routing & Budget Optimization", url: new URL("../docs/day30/model-routing.html", import.meta.url).href },
  { day: 31 }, { day: 32 },
  { day: 33, title: "Monitoring & AI-Assisted Troubleshooting", url: new URL("../docs/day33/monitoring.html", import.meta.url).href },
  { day: 34, title: "Reliability & Cost Controls", url: new URL("../docs/day34/reliability-cost.html", import.meta.url).href },
  { day: 35 },
];

export function ReportsPage() {
  const [selected, setSelected] = useState<(typeof reports)[number]>();
  if (selected?.url) return (
    <Stack spacing={1}>
      <Button autoFocus startIcon={<ArrowBack />} onClick={() => setSelected(undefined)} sx={{ alignSelf: "flex-start" }}>
        Back to Reports
      </Button>
      <Box component="iframe" title={selected.title} src={selected.url} allowFullScreen
        sx={{ width: "100%", height: "75dvh", border: 0, borderRadius: 1 }} />
    </Stack>
  );
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", sm: "repeat(4, minmax(0, 1fr))" },
      gap: { xs: 1, sm: 2 }, maxWidth: 800 }}>
      {reports.map(report => (
        <Button key={report.day} disabled={!report.url} onClick={() => setSelected(report)}
          variant="outlined" sx={{ aspectRatio: "1", flexDirection: "column", gap: 1, textTransform: "none",
            bgcolor: "background.paper", "&.Mui-disabled": { bgcolor: "action.hover", color: "text.secondary" } }}>
          <Typography component="span" variant="h6">Day {report.day}</Typography>
          {report.title && <Typography component="span" variant="body2">{report.title}</Typography>}
        </Button>
      ))}
    </Box>
  );
}
