import { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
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
import EditOutlined from "@mui/icons-material/EditOutlined";
import ArrowUpward from "@mui/icons-material/ArrowUpward";
import ArrowDownward from "@mui/icons-material/ArrowDownward";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import { ModelField, ProviderField } from "./model-field";
import { ModelParametersEditor } from "./model-parameters-editor";
import {
  candidateOutputLimit,
  routeCandidates,
  type AutomaticRouting,
} from "../shared/experiment-routing";
import {
  blankCandidate,
  candidateRates,
  newStrategy,
  strategyNames,
  strategyProblem,
  strategySummary,
  type StrategyMode,
  type useRoutingSettings,
} from "./routing-settings";
import type { ProviderRegistry } from "../shared/provider-registry";
import type { Candidate } from "../shared/model-router";

const descriptions = {
  hybrid:
    "Try the preferred model first, then the configured fallback when permitted.",
  budget:
    "Choose the cheapest eligible candidate before each request. Configured order breaks equal-cost ties.",
};
const budgetHelp =
  "The cap is a conservative application estimate. Provider invoices may differ. Local hardware consumption is unmeasured.";
export function RoutingStrategies({
  registry,
  settings,
}: {
  registry: ProviderRegistry;
  settings: ReturnType<typeof useRoutingSettings>;
}) {
  const [draft, setDraft] = useState<AutomaticRouting>();
  const [previous, setPrevious] = useState<AutomaticRouting | null>(null);
  const [edit, setEdit] = useState<number>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const list = draft ? routeCandidates(draft) : [];
  const changeList = (items: Candidate[]) => {
    if (draft)
      setDraft(
        draft.mode === "hybrid"
          ? { ...draft, primary: items[0], fallback: items[1] }
          : { ...draft, candidates: items },
      );
  };
  const changeCandidate = (i: number, c: Candidate) =>
    changeList(list.map((v, j) => (i === j ? c : v)));
  const start = (mode: StrategyMode) => {
    const current = settings.definitions[mode];
    setPrevious(current ?? null);
    setDraft(structuredClone(current ?? newStrategy(mode)));
    setEdit(undefined);
    setError("");
  };
  const close = () => {
    if (!busy) setDraft(undefined);
  };
  const issue = draft ? strategyProblem(draft, registry) : "";
  function editor(c: Candidate, i: number, label: string) {
    return (
      <Stack
        key={label}
        spacing={1.5}
        component="fieldset"
        sx={{
          m: 0,
          minWidth: 0,
          p: 1.5,
          border: 1,
          borderColor: "divider",
          borderRadius: 1,
        }}
      >
        <Typography component="legend" variant="subtitle2">
          {label}
        </Typography>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
            gap: 1,
          }}
        >
          <ProviderField
            value={c.provider}
            registry={registry}
            onChange={(provider) =>
              changeCandidate(i, {
                ...blankCandidate(),
                provider,
                maxTokens: draft!.maxGenerationTokens,
              })
            }
          />
          <ModelField
            label="Model"
            value={c.model}
            providerId={c.provider}
            allowCustom={false}
            registry={registry}
            onChange={(model) => {
              const adapter = registry.get(c.provider);
              const maxTokens = Math.min(
                draft!.maxGenerationTokens,
                adapter?.capabilities(model)?.maxOutputTokens ??
                  draft!.maxGenerationTokens,
              );
              changeCandidate(i, {
                provider: c.provider,
                model,
                maxTokens,
                parameters: structuredClone(
                  registry.templatesFor(c.provider)[model] ??
                    adapter?.initialParameters?.(model, maxTokens) ??
                    [],
                ),
              });
            }}
          />
        </Box>
        {c.model && (
          <>
            <TextField
              size="small"
              label="Candidate output limit"
              type="number"
              value={c.maxTokens || ""}
              onChange={(e) =>
                changeCandidate(i, { ...c, maxTokens: Number(e.target.value) })
              }
            />
            <ModelParametersEditor
              registry={registry}
              settings={c}
              onChange={(next) => changeCandidate(i, next)}
            />
          </>
        )}
      </Stack>
    );
  }
  return (
    <Stack spacing={2} sx={{ pt: 2 }}>
      {settings.error && (
        <Alert
          severity="error"
          action={
            <Button onClick={() => void settings.reload()}>Reload</Button>
          }
        >
          {settings.error}
        </Alert>
      )}
      <TableContainer component={Paper} variant="outlined">
        <Table size="small" aria-label="Routing strategies">
          <TableHead>
            <TableRow>
              {[
                "Strategy",
                "Description",
                "Configuration",
                "Status",
                "Actions",
              ].map((label) => (
                <TableCell key={label}>{label}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {(["hybrid", "budget"] as const).map((mode) => {
              const config = settings.definitions[mode],
                issue = strategyProblem(config, registry);
              return (
                <TableRow hover key={mode}>
                  <TableCell component="th" scope="row">
                    {strategyNames[mode]}
                  </TableCell>
                  <TableCell>{descriptions[mode]}</TableCell>
                  <TableCell>{strategySummary(config)}</TableCell>
                  <TableCell>
                    <Tooltip title={issue}>
                      <Chip
                        size="small"
                        color={issue ? "default" : "success"}
                        label={issue ? "Needs configuration" : "Ready"}
                      />
                    </Tooltip>
                  </TableCell>
                  <TableCell>
                    <IconButton
                      aria-label={"Configure " + strategyNames[mode]}
                      disabled={!!settings.error}
                      onClick={() => start(mode)}
                    >
                      <EditOutlined fontSize="small" />
                    </IconButton>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>
      {draft && (
        <Dialog
          open
          fullWidth
          maxWidth="md"
          onClose={close}
          aria-labelledby="strategy-title"
        >
          <DialogTitle id="strategy-title">
            {strategyNames[draft.mode]} configuration
          </DialogTitle>
          <DialogContent dividers>
            <Stack spacing={2}>
              <Typography variant="body2">
                {descriptions[draft.mode]}{" "}
                {draft.mode === "hybrid" &&
                  "Switch after an incorrect, malformed or incomplete answer, an incomplete token-limited response, timeout, recoverable provider failure or an unaffordable primary. Cancellation, safety refusal and non-recoverable failures stop the run."}
              </Typography>
              {draft.mode === "hybrid" ? (
                list.map((c, i) =>
                  editor(c, i, i === 0 ? "Primary model" : "Fallback model"),
                )
              ) : (
                <>
                  <TableContainer>
                    <Table size="small" aria-label="Budget candidates">
                      <TableHead>
                        <TableRow>
                          {[
                            "Provider / model",
                            "Input / 1M",
                            "Output / 1M",
                            "Token cap",
                            "Actions",
                          ].map((h) => (
                            <TableCell key={h}>{h}</TableCell>
                          ))}
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {list.map((c, i) => {
                          const rates = candidateRates(registry, c);
                          const move = (j: number) => {
                            const next = [...list];
                            [next[i], next[j]] = [next[j], next[i]];
                            changeList(next);
                            setEdit(undefined);
                          };
                          return (
                            <TableRow key={i}>
                              <TableCell>
                                {registry.get(c.provider)?.label}{" "}
                                {c.model || "Select a model"}
                              </TableCell>
                              <TableCell>
                                {rates
                                  ? "$" + rates.inputPerMillion
                                  : "Unknown"}
                              </TableCell>
                              <TableCell>
                                {rates
                                  ? "$" + rates.outputPerMillion
                                  : "Unknown"}
                              </TableCell>
                              <TableCell>
                                {candidateOutputLimit(
                                  c,
                                  draft.maxGenerationTokens,
                                  registry.capabilitiesFor(c.provider, c.model)
                                    ?.maxOutputTokens ?? Infinity,
                                )}
                              </TableCell>
                              <TableCell sx={{ whiteSpace: "nowrap" }}>
                                <IconButton
                                  size="small"
                                  aria-label={`Edit candidate ${i + 1}`}
                                  onClick={() => setEdit(i)}
                                >
                                  <EditOutlined fontSize="small" />
                                </IconButton>
                                <IconButton
                                  size="small"
                                  aria-label="Move up"
                                  disabled={!i}
                                  onClick={() => move(i - 1)}
                                >
                                  <ArrowUpward fontSize="small" />
                                </IconButton>
                                <IconButton
                                  size="small"
                                  aria-label="Move down"
                                  disabled={i === list.length - 1}
                                  onClick={() => move(i + 1)}
                                >
                                  <ArrowDownward fontSize="small" />
                                </IconButton>
                                <IconButton
                                  size="small"
                                  aria-label="Remove candidate"
                                  onClick={() => {
                                    changeList(list.filter((_, j) => j !== i));
                                    setEdit(undefined);
                                  }}
                                >
                                  <DeleteOutline fontSize="small" />
                                </IconButton>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </TableContainer>
                  <Button
                    sx={{ alignSelf: "start" }}
                    onClick={() => {
                      changeList([...list, blankCandidate()]);
                      setEdit(list.length);
                    }}
                  >
                    Add candidate
                  </Button>
                  {edit !== undefined &&
                    list[edit] &&
                    editor(list[edit], edit, `Candidate ${edit + 1}`)}
                </>
              )}
              <Box
                sx={{
                  display: "grid",
                  gap: 1.5,
                  gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
                }}
              >
                {(
                  [
                    [
                      "maxGenerationTokens",
                      "Maximum output tokens",
                      "Upper limit for each dispatched request.",
                    ],
                    ["maxCostUsd", "Maximum experiment cost (USD)", budgetHelp],
                    [
                      "maxTotalTokens",
                      "Maximum cumulative tokens",
                      "Input and output across the batch, including failed attempts.",
                    ],
                    [
                      "timeoutMs",
                      "Request timeout (ms)",
                      "Deadline for each attempt.",
                    ],
                    [
                      "maxAttempts",
                      "Maximum attempts",
                      "Dispatches per question. Skipped candidates do not consume attempts.",
                    ],
                  ] as const
                ).map(([key, label, help]) => (
                  <Tooltip key={key} title={help} describeChild disableInteractive>
                    <TextField
                      size="small"
                      type="number"
                      label={label}
                      required={
                        key === "maxCostUsd"
                          ? draft.mode === "budget"
                          : key !== "maxTotalTokens"
                      }
                      value={draft[key] ?? ""}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          [key]:
                            e.target.value === ""
                              ? undefined
                              : Number(e.target.value),
                        })
                      }
                    />
                  </Tooltip>
                ))}
              </Box>
              {(error || issue) && (
                <Alert severity={error ? "error" : "info"}>
                  {error || issue}
                </Alert>
              )}
            </Stack>
          </DialogContent>
          <DialogActions>
            <Button onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="contained"
              disabled={!!issue || busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await settings.save(draft, previous);
                  setDraft(undefined);
                } catch {
                  setError(
                    "Could not save. Close this dialog and reload the latest settings before retrying.",
                  );
                  await settings.reload();
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save strategy
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </Stack>
  );
}
