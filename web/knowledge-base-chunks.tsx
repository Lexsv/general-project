import type { DocumentRecord } from "../shared/knowledge-ingestion";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Autocomplete,
  Alert,
  Box,
  Button,
  Chip,
  Divider,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import ExpandMore from "@mui/icons-material/ExpandMore";
import FolderOpenOutlined from "@mui/icons-material/FolderOpenOutlined";
import UploadFileOutlined from "@mui/icons-material/UploadFileOutlined";
import TuneOutlined from "@mui/icons-material/TuneOutlined";
import LayersOutlined from "@mui/icons-material/LayersOutlined";
import { KnowledgeCard, StrategyField } from "./knowledge-base-common";
import {
  charCount,
  settingsIssue,
  type Chunk,
  type ChunkSettings,
  type KnowledgeDocument,
  type Strategy,
} from "./knowledge-base-data";

export function DocumentToolbar({
  docs,
  id,
  select,
  action,
  manage,
  add,
  showAllValue = false,
}: {
  action?: React.ReactNode;
  manage?: () => void;
  add?: () => void;
  showAllValue?: boolean;
  docs: DocumentRecord[];
  id: string;
  select: (v: string) => void;
}) {
  return (
    <Paper variant="outlined" sx={{ p: 2 }}>
      <Stack direction="row" flexWrap="wrap" gap={2} alignItems="center">
        <Autocomplete
          sx={{ width: { xs: "100%", sm: 350 }, minWidth: 0 }}
          options={showAllValue ? ["all", ...docs.map((d) => d.document_id)] : docs.map((d) => d.document_id)}
          value={id === "all" ? (showAllValue ? "all" : null) : (docs.some(d => d.document_id === id) ? id : null)}
          getOptionLabel={(value) => value === "all" ? "All Documents" : (docs.find(d => d.document_id === value)?.file_name ?? "")}
          onChange={(_, value) => select(value ?? "all")}
          renderInput={(params) => (
            <TextField
              {...params}
              label="Document"
              placeholder="All Documents"
            />
          )}
        />
        {(action || manage || add) && (
          <Stack
            direction="row"
            flexWrap="wrap"
            alignItems="center"
            gap={1}
            sx={{ ml: { sm: "auto" } }}
          >
            {action}
            {manage && (
              <Button
                variant="outlined"
                startIcon={<FolderOpenOutlined />}
                onClick={manage}
              >
                Documents ({docs.length})
              </Button>
            )}
            {add && (
              <Button
                variant="contained"
                startIcon={<UploadFileOutlined />}
                onClick={add}
              >
                Add Documents
              </Button>
            )}
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
export const DocumentScope = DocumentToolbar;
export function ChunkingSettings({
  strategy,
  changeStrategy,
  value,
  change,
  generate,
  canGenerate,
}: {
  strategy: Strategy;
  changeStrategy: (strategy: Strategy) => void;
  value: ChunkSettings;
  change: (settings: ChunkSettings) => void;
  generate: () => void;
  canGenerate: boolean;
}) {
  const issue = settingsIssue(value, strategy);
  return (
    <KnowledgeCard title="Chunking settings" icon={<TuneOutlined />}>
      <Stack spacing={2}>
        <StrategyField value={strategy} change={changeStrategy}/>
        {(
          [
            ["size", "Chunk size"],
            ["overlap", "Chunk overlap"],
          ] as const
        ).map(([key, label]) => (
          <TextField
            key={key}
            label={label + " (characters)"}
            type="number"
            value={Number.isNaN(value[key]) ? "" : value[key]}
            onChange={(e) =>
              change({
                ...value,
                [key]: e.target.value === "" ? NaN : Number(e.target.value),
              })
            }
            slotProps={{
              htmlInput: { min: key === "overlap" ? 0 : 1, step: 1 },
            }}
          />
        ))}
        {issue && <Alert severity="error">{issue}</Alert>}
        <Button
          fullWidth
          variant="contained"
          disabled={!!issue || !canGenerate}
          onClick={generate}
        >
          Generate
        </Button>
      </Stack>
    </KnowledgeCard>
  );
}

function ChunkRow({ chunk, doc }: { chunk: Chunk; doc: KnowledgeDocument }) {
  return (
    <Accordion
      disableGutters
      elevation={0}
      sx={{
        borderBottom: 1,
        borderColor: "divider",
        "&:before": { display: "none" },
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMore />}
        sx={{ px: 0, "& .MuiAccordionSummary-content": { minWidth: 0 } }}
      >
        <Stack spacing={0.7} minWidth={0}>
          <Stack direction="row" flexWrap="wrap" gap={1} alignItems="center">
            <Typography
              variant="subtitle2"
              color="primary.dark"
              sx={{ overflowWrap: "anywhere" }}
            >
              {chunk.id}
            </Typography>
            <Typography variant="body2" fontWeight={600}>
              {chunk.section}
            </Typography>
          </Stack>
          <Typography variant="caption" sx={{ overflowWrap: "anywhere" }}>
            {doc.name} · {charCount(chunk.text)} characters · {chunk.strategy}
          </Typography>
          <Stack direction="row" flexWrap="wrap" gap={0.75}>
            <Chip
              size="small"
              variant="outlined"
              color={chunk.structural.length ? "warning" : "default"}
              label={
                chunk.structural.length
                  ? "Structure warning"
                  : "Structure intact"
              }
            />
            <Chip
              size="small"
              variant="outlined"
              color={chunk.context.length ? "warning" : "default"}
              label={
                chunk.context.length ? "Context missing" : "Context retained"
              }
            />
            {chunk.approved && (
              <Chip size="small" label="Approved" color="success" />
            )}
          </Stack>
        </Stack>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 0 }}>
        <Stack spacing={1.25}>
          <Box
            component="pre"
            sx={{
              m: 0,
              p: 1.5,
              bgcolor: "background.default",
              borderRadius: 1,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              fontSize: 13,
            }}
          >
            {chunk.text}
          </Box>
          <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
            {doc.title} · {doc.kind} · Document {doc.id} ·{" "}
            {chunk.approved ? "Approved" : "Awaiting approval"}
          </Typography>
          <Typography variant="body2">
            Max input {chunk.settings.maxInput} · Size {chunk.settings.size} ·
            Overlap {chunk.settings.overlap} characters
            {chunk.strategy === "Structure-based" &&
              " · Separators: " + (chunk.settings.separators || "None")}
          </Typography>
          <Typography variant="body2">
            Structural warnings · {chunk.structural.join(", ") || "None"}
          </Typography>
          <Typography variant="body2">
            Context warnings · {chunk.context.join(", ") || "None"}
          </Typography>
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}
export function ChunkList({
  chunks,
  docs,
  approve,
}: {
  chunks: Chunk[];
  docs: KnowledgeDocument[];
  approve: () => void;
}) {
  const approved = chunks.filter((c) => c.approved).length;
  return (
    <KnowledgeCard
      title="Chunks"
      icon={<LayersOutlined />}
      aside={<Chip size="small" label={chunks.length} />}
    >
      {chunks.length ? (
        <>
          <Stack
            direction="row"
            justifyContent="space-between"
            flexWrap="wrap"
            alignItems="center"
            gap={1}
            mb={1}
          >
            <Typography variant="body2" color="text.secondary">
              {approved} of {chunks.length} approved
            </Typography>
            <Button
              variant="outlined"
              disabled={approved === chunks.length}
              onClick={approve}
            >
              Approve chunks
            </Button>
          </Stack>
          <Divider />
          {chunks.map((c) => (
            <ChunkRow
              key={c.id}
              chunk={c}
              doc={docs.find((d) => d.id === c.docId)!}
            />
          ))}
        </>
      ) : (
        <Typography color="text.secondary">
          No chunks for this selection. Add a non-empty document and generate a
          batch.
        </Typography>
      )}
    </KnowledgeCard>
  );
}
