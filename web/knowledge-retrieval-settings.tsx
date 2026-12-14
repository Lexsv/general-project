import {
  Box,
  IconButton,
  FormControlLabel,
  Switch,
  MenuItem,
  Stack,
  Slider,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AddOutlined from "@mui/icons-material/AddOutlined";
import RemoveOutlined from "@mui/icons-material/RemoveOutlined";
import TuneOutlined from "@mui/icons-material/TuneOutlined";
import { KnowledgeCard, StrategyField } from "./knowledge-base-common";
import { ragConfig, type RetrievalMode } from "../shared/knowledge-rag-config";
import type { Strategy } from "../shared/knowledge-chunk-config";
type Change<T> = (value: T) => void;
export const invalidTopK = (value: string) =>
  !Number.isInteger(Number(value)) ||
  Number(value) < 1 ||
  Number(value) > ragConfig.maxTopK;
export function renderRetrievalSettings({
  enabled,
  busy,
  strategy,
  setStrategy,
  retrievalMode,
  setRetrievalMode,
  k,
  setK,
  lexicalK,
  setLexicalK,
  hybridVectorK,
  setHybridVectorK,
  hybridLexicalK,
  setHybridLexicalK,
  finalK,
  setFinalK,
  threshold,
  setThreshold,
  thresholdEnabled,
  setThresholdEnabled,
  setResult,
}: {
  enabled: boolean;
  busy: boolean;
  strategy: Strategy;
  setStrategy: Change<Strategy>;
  retrievalMode: RetrievalMode;
  setRetrievalMode: Change<RetrievalMode>;
  k: string;
  setK: Change<string>;
  lexicalK: string;
  setLexicalK: Change<string>;
  hybridVectorK: string;
  setHybridVectorK: Change<string>;
  hybridLexicalK: string;
  setHybridLexicalK: Change<string>;
  finalK: string;
  setFinalK: Change<string>;
  threshold: number;
  setThreshold: Change<number>;
  thresholdEnabled: boolean;
  setThresholdEnabled: Change<boolean>;
  setResult: (value: null) => void;
}) {
  const invalidValue = invalidTopK;
  return (
    <KnowledgeCard title="Retrieval Settings" icon={<TuneOutlined />}>
      <Stack spacing={1.5} sx={{ containerType: "inline-size" }}>
        <StrategyField
          disabled={!enabled || busy}
          value={strategy}
          change={(v) => {
            setStrategy(v);
            setResult(null);
          }}
        />
        <TextField
          fullWidth
          select
          label="Retrieval mode"
          value={retrievalMode}
          disabled={!enabled || busy}
          onChange={(e) => {
            setRetrievalMode(e.target.value as RetrievalMode);
            setResult(null);
          }}
        >
          <MenuItem value="vector">Vector Search</MenuItem>
          <MenuItem value="lexical">Lexical Search</MenuItem>
          <MenuItem value="hybrid">Hybrid Search</MenuItem>
        </TextField>
        {(retrievalMode === "hybrid"
          ? ([
              ["Vector Top K", hybridVectorK, setHybridVectorK],
              ["Lexical Top K", hybridLexicalK, setHybridLexicalK],
              ["Final Top K", finalK, setFinalK],
            ] as const)
          : retrievalMode === "lexical"
            ? ([["Lexical Top K", lexicalK, setLexicalK]] as const)
            : ([["Vector Top K", k, setK]] as const)
        ).map(([label, value, setValue]) => {
          const invalid = invalidValue(value);
          const change = (next: string) => {
            setValue(next);
            setResult(null);
          };
          const labelId = "rag-" + label.toLowerCase().replaceAll(" ", "-");
          return (
            <Stack key={label} spacing={0.5}>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                gap={1}
              >
                <Typography
                  id={labelId}
                  sx={{ minWidth: 0, overflowWrap: "anywhere" }}
                >
                  {label}
                </Typography>
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    height: 34,
                    flexShrink: 0,
                    border: 1,
                    borderColor: invalid ? "error.main" : "divider",
                    borderRadius: 1,
                  }}
                >
                  <IconButton
                    size="small"
                    sx={{ width: 32, height: 32, p: 0, borderRadius: 0 }}
                    aria-label={"Decrease " + label}
                    disabled={!enabled || busy || invalid || Number(value) <= 1}
                    onClick={() => change(String(Number(value) - 1))}
                  >
                    <RemoveOutlined fontSize="small" />
                  </IconButton>
                  <TextField
                    type="number"
                    label={label}
                    value={value}
                    disabled={!enabled || busy}
                    error={invalid}
                    variant="standard"
                    sx={{
                      width: 40,
                      height: 32,
                      m: 0,
                      "& .MuiInputBase-root": { height: 32, m: 0, p: 0 },
                      "& input": {
                        height: 32,
                        boxSizing: "border-box",
                        textAlign: "center",
                        p: 0,
                        m: 0,
                        lineHeight: "32px",
                        fontVariantNumeric: "tabular-nums",
                        MozAppearance: "textfield",
                      },
                      "& input::-webkit-inner-spin-button,& input::-webkit-outer-spin-button":
                        { WebkitAppearance: "none", m: 0 },
                    }}
                    slotProps={{
                      inputLabel: {
                        sx: {
                          position: "absolute",
                          width: 1,
                          height: 1,
                          p: 0,
                          overflow: "hidden",
                          clip: "rect(0,0,0,0)",
                          whiteSpace: "nowrap",
                        },
                      },
                      input: { disableUnderline: true },
                      htmlInput: {
                        min: 1,
                        max: ragConfig.maxTopK,
                        step: 1,
                        "aria-labelledby": labelId,
                        "aria-describedby": invalid
                          ? labelId + "-error"
                          : undefined,
                      },
                    }}
                    onChange={(e) => change(e.target.value)}
                  />
                  <IconButton
                    size="small"
                    sx={{ width: 32, height: 32, p: 0, borderRadius: 0 }}
                    aria-label={"Increase " + label}
                    disabled={
                      !enabled ||
                      busy ||
                      invalid ||
                      Number(value) >= ragConfig.maxTopK
                    }
                    onClick={() => change(String(Number(value) + 1))}
                  >
                    <AddOutlined fontSize="small" />
                  </IconButton>
                </Box>
              </Stack>
              {invalid && (
                <Typography
                  id={labelId + "-error"}
                  variant="caption"
                  color="error"
                  role="alert"
                >
                  Choose 1–{ragConfig.maxTopK}
                </Typography>
              )}
            </Stack>
          );
        })}
        {retrievalMode !== "lexical" && (
          <>
            <FormControlLabel
              control={
                <Switch
                  checked={thresholdEnabled}
                  disabled={!enabled || busy}
                  onChange={(_, v) => setThresholdEnabled(v)}
                />
              }
              label="Enable Similarity Threshold"
            />
            <Tooltip title="Cosine similarity measures vector similarity. It is not an answer confidence percentage.">
              <Box>
                <Typography>
                  Similarity threshold · {threshold.toFixed(2)}
                </Typography>
                <Box sx={{ px: 2.5, pt: 0.5 }}>
                  <Slider
                    aria-label="Similarity threshold"
                    disabled={!enabled || busy || !thresholdEnabled}
                    value={threshold}
                    onChange={(_, v) => setThreshold(v as number)}
                    min={0}
                    max={1}
                    step={0.01}
                    marks={[
                      { value: 0, label: "0.00" },
                      { value: 0.25, label: "0.25" },
                      { value: 0.5, label: "0.50" },
                      { value: 0.75, label: "0.75" },
                      { value: 1, label: "1.00" },
                    ]}
                  />
                  <Stack direction="row" justifyContent="space-between">
                    <Typography variant="caption" color="text.secondary">
                      Low
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      High
                    </Typography>
                  </Stack>
                </Box>
              </Box>
            </Tooltip>
          </>
        )}
      </Stack>
    </KnowledgeCard>
  );
}
