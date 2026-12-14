import { Alert, Box, Card, Chip, Stack, Typography } from "@mui/material";
import type { QueryAnalysisSnapshot } from "../shared/knowledge-rag-config";
import { SnapshotJson } from "./knowledge-snapshot-json";
export function QueryAnalysisDetails({
  snapshot,
  disabled = false,
}: {
  snapshot?: QueryAnalysisSnapshot | null;
  disabled?: boolean;
}) {
  if (snapshot?.enabled === false || disabled)
    return <Typography>Query Analysis disabled.</Typography>;
  if (!snapshot) return <Typography>Query Analysis unavailable.</Typography>;
  const fields = [
    ["Original Question", snapshot.originalQuestion],
    ["Topic", snapshot.analysis?.topic],
    ["Semantic Query", snapshot.analysis?.semantic_query],
    [
      "Vector Search input",
      snapshot.retrievalInputs
        ? (snapshot.retrievalInputs.vector ?? "Not applicable")
        : "Unavailable",
    ],
    [
      "BM25 input",
      snapshot.retrievalInputs
        ? (snapshot.retrievalInputs.lexical ?? "Not applicable")
        : "Unavailable",
    ],
  ];
  return (
    <Stack spacing={1.5} sx={{ minWidth: 0 }}>
      <Typography variant="body2">
        Analysis: {snapshot.status} · {snapshot.provider ?? "Unavailable"} /{" "}
        {snapshot.model ?? "Unavailable"}
      </Typography>
      <Typography variant="body2">
        Requested model: {snapshot.model ?? "Unavailable"} · Returned model:{" "}
        {snapshot.returnedModel ?? "Unavailable"}
      </Typography>
      <Typography variant="body2">
        Provider-reported usage: {snapshot.usage?.inputTokens ?? "Unavailable"}{" "}
        input · {snapshot.usage?.outputTokens ?? "Unavailable"} output ·{" "}
        {snapshot.usage?.totalTokens ?? "Unavailable"} total tokens
      </Typography>
      {snapshot.error && <Alert severity="error">{snapshot.error}</Alert>}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
          gap: 1.5,
        }}
      >
        {fields.map(([label, value]) => (
          <Card
            variant="outlined"
            key={label}
            sx={{ p: 1.5, borderRadius: 1.5, minWidth: 0 }}
          >
            <Typography variant="subtitle2">{label}</Typography>
            <Typography
              variant="body2"
              sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
            >
              {value ?? "Unavailable"}
            </Typography>
          </Card>
        ))}
        <Card
          variant="outlined"
          sx={{ p: 1.5, borderRadius: 1.5, minWidth: 0 }}
        >
          <Typography variant="subtitle2">Keywords</Typography>
          {snapshot.analysis ? (
            <Stack direction="row" flexWrap="wrap" gap={0.5}>
              {snapshot.analysis.keywords.map((k, i) => (
                <Chip
                  key={i}
                  size="small"
                  label={k}
                  sx={{
                    maxWidth: "100%",
                    height: "auto",
                    "& .MuiChip-label": {
                      whiteSpace: "normal",
                      overflowWrap: "anywhere",
                    },
                  }}
                />
              ))}
            </Stack>
          ) : (
            <Typography>Unavailable</Typography>
          )}
        </Card>
      </Box>
      <Typography variant="subtitle2">Analysis Request and Response</Typography>
      <SnapshotJson title="Analysis Request JSON" snapshot={snapshot.request} />
      <SnapshotJson
        title="Analysis Response JSON"
        snapshot={snapshot.response}
      />
    </Stack>
  );
}
