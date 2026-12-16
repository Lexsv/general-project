import { ModelParametersEditor } from "./model-parameters-editor";
import { useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Drawer,
  IconButton,
  Menu,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import MoreHoriz from "@mui/icons-material/MoreHoriz";
import Close from "@mui/icons-material/Close";
import { isActiveProvider } from "../shared/active-providers";
import { aiAssignmentProblem } from "../shared/ai-configuration-capabilities";
import {
  aiComponents,
  aiComponentIds,
  aiSystemDefaults,
  type AiComponentId,
  type AiConfiguration,
  type AiModelAssignment,
} from "../shared/ai-configuration-contract";
import {
  AiConfigurationRequestError,
  requestAiConfiguration,
  type AiConfigurationChange,
} from "./ai-configuration-api";
import type { ProviderRegistry } from "../shared/provider-registry";
import { WorkspaceHeaderSlot } from "./workspace-navigation";

const groups = {
  conversation: "Conversation",
  personalization: "Personalization",
  experiments: "Agent experiments",
  knowledge: "RAG & knowledge",
  workers: "Workers",
};

const responsibility: Record<AiComponentId, string> = {
  managerChat:
    "Answers, tools, memory, and conversational retrieval use the session’s admitted model.",
  instructionDetector:
    "Proposes profile instruction changes using the answer’s provider.",
  knowledgeAnswer:
    "Standalone questions and optional Query Analysis share one model.",
  embeddings:
    "Document indexing and vector retrieval must use the same embedding space.",
  architect:
    "Generates expert definitions when the experiment has no explicit generation model.",
  experimentEvaluator:
    "Evaluates new experiment runs when no evaluator is set on the experiment.",
  workerValidator:
    "Checks recorded Worker results against their evaluation criteria.",
};

function modelOptions(
  registry: ProviderRegistry,
  id: AiComponentId,
  providerId: string,
) {
  if (!isActiveProvider(providerId)) return [];
  const models =
    id === "embeddings"
      ? (registry.get(providerId)?.embeddingCatalog?.() ?? [])
      : registry.modelOptionsFor(providerId);
  return models.filter(
    (modelId) => !aiAssignmentProblem(registry, id, { providerId, modelId }),
  );
}

const lane = { p: 1.5, borderRadius: 2, bgcolor: "action.hover" };
const line = { mx: "auto", width: "1px", height: 18, bgcolor: "divider" };

export function AiConfigurationPage({
  configuration,
  registry,
  onChange,
}: {
  configuration: AiConfiguration;
  registry: ProviderRegistry;
  onChange: (configuration: AiConfiguration) => void;
}) {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("md"), { noSsr: true });
  const [base, setBase] = useState(configuration);
  const [edits, setEdits] = useState<
    Partial<Record<AiComponentId, AiModelAssignment>>
  >({});
  const [selected, select] = useState<AiComponentId | null>(
    narrow ? null : "managerChat",
  );
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState("");
  const writeLock = useRef(false);
  const cards = useRef<
    Partial<Record<AiComponentId, HTMLButtonElement | null>>
  >({});
  const component = selected ? aiComponents[selected] : null;
  const active = selected ? base.assignments[selected] : null;
  const pair = selected ? (edits[selected] ?? active) : null;
  const changed =
    pair?.providerId !== active?.providerId ||
    pair?.modelId !== active?.modelId ||
    JSON.stringify(pair?.parameters) !== JSON.stringify(active?.parameters);
  const models =
    selected && pair ? modelOptions(registry, selected, pair.providerId) : [];
  const parameterProblem = selected && pair?.modelId && models.includes(pair.modelId)
    ? aiAssignmentProblem(registry, selected, pair) : undefined;
  const unavailable = !!pair?.modelId && !models.includes(pair.modelId);
  const providerOptions = selected
    ? registry
        .executionOptions()
        .filter(
          ({ id }) =>
            id === pair?.providerId ||
            modelOptions(registry, selected, id).length > 0,
        )
    : [];

  function update(id: AiComponentId, value: AiModelAssignment) {
    setEdits((previous) => ({ ...previous, [id]: value }));
    setNotice("");
  }
  async function write(change?: AiConfigurationChange) {
    if (writeLock.current) return;
    writeLock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await requestAiConfiguration(change);
      setBase(next);
      onChange(next);
      setConflict(false);
      if (change && "id" in change) {
        const { id } = change;
        setEdits((previous) => {
          const remaining = { ...previous };
          delete remaining[id];
          return remaining;
        });
        setNotice(
          change.action === "applyComponent"
            ? `${aiComponents[id].label} assignment applied.`
            : `${aiComponents[id].label} default restored.`,
        );
      } else {
        setEdits({});
        if (change) setNotice("System defaults restored.");
      }
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "AI Configuration request failed.",
      );
      if (
        failure instanceof AiConfigurationRequestError &&
        failure.status === 409
      )
        setConflict(true);
    } finally {
      writeLock.current = false;
      setBusy(false);
      setRestore(false);
    }
  }

  const feedback = (
    <>
      {error && (
        <Alert
          severity="error"
          action={
            conflict ? (
              <Button
                color="inherit"
                disabled={busy}
                onClick={() => void write()}
              >
                Reload configuration
              </Button>
            ) : undefined
          }
        >
          {error}
        </Alert>
      )}
      {notice && (
        <Alert severity="success" onClose={() => setNotice("")}>
          {notice}
        </Alert>
      )}
    </>
  );

  return (
    <Stack
      spacing={2}
      sx={{
        width: "100%",
        maxWidth: 1280,
        mx: "auto",
        px: { xs: 1, sm: 2 },
        pb: 3,
      }}
    >
      <WorkspaceHeaderSlot module="ai-configuration" area="actions">
        <IconButton
          aria-label="AI Configuration actions"
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          disabled={busy}
          onClick={(event) => setAnchor(event.currentTarget)}
        >
          <MoreHoriz />
        </IconButton>
        <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
          <MenuItem
            disabled={conflict}
            onClick={() => {
              setAnchor(null);
              setRestore(true);
            }}
          >
            Restore All System Defaults
          </MenuItem>
        </Menu>
      </WorkspaceHeaderSlot>
      {(!narrow || !selected) && feedback}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: {
            xs: "1fr",
            md: "minmax(0,1fr) minmax(270px,330px)",
          },
          gap: 2,
          alignItems: "start",
        }}
      >
        <Paper
          component="section"
          variant="outlined"
          aria-label="AI component architecture"
          sx={{ p: { xs: 1.5, sm: 2 }, borderRadius: 2 }}
        >
          <Stack spacing={1.25}>
            {Object.entries(groups).map(([key, label]) => (
              <Box key={key} sx={lane}>
                <Typography component="h2" variant="subtitle2" sx={{ mb: 1 }}>
                  {label}
                </Typography>
                <Box
                  sx={{
                    display: "grid",
                    gap: 1,
                    gridTemplateColumns: {
                      xs: "1fr",
                      sm: "repeat(2,minmax(0,1fr))",
                    },
                  }}
                >
                  {aiComponentIds
                    .filter((id) => aiComponents[id].group === key)
                    .map((id) => (
                      <ButtonBase
                        key={id}
                        ref={(node) => {
                          cards.current[id] = node;
                        }}
                        aria-pressed={selected === id}
                        onClick={() => select(id)}
                        sx={{
                          display: "block",
                          p: 1.25,
                          textAlign: "left",
                          border: "1px solid",
                          borderRadius: 1.5,
                          bgcolor: "background.paper",
                          borderColor:
                            selected === id ? "primary.main" : "divider",
                          "&:hover": { borderColor: "primary.main" },
                          "&.Mui-focusVisible": {
                            outline: "2px solid",
                            outlineColor: "primary.main",
                          },
                        }}
                      >
                        <Typography component="span" variant="subtitle2">
                          {aiComponents[id].label}
                        </Typography>
                        <Typography
                          variant="body2"
                          color="text.secondary"
                          sx={{ overflowWrap: "anywhere" }}
                        >
                          {base.assignments[id].modelId}
                        </Typography>
                      </ButtonBase>
                    ))}
                </Box>
              </Box>
            ))}
          </Stack>
          <Box aria-hidden sx={line} />
          <Typography
            sx={{
              ...lane,
              textAlign: "center",
              bgcolor: "primary.main",
              color: "primary.contrastText",
            }}
            variant="subtitle2"
          >
            AI Configuration Resolver
          </Typography>
          <Box aria-hidden sx={line} />
          <Stack direction="row" spacing={1} justifyContent="center">
            <Typography
              variant="body2"
              sx={{ ...lane, flex: 1, textAlign: "center" }}
            >
              Conversational adapters
            </Typography>
            <Typography
              variant="body2"
              sx={{ ...lane, flex: 1, textAlign: "center" }}
            >
              Embedding interface
            </Typography>
          </Stack>
          <Box aria-hidden sx={line} />
          <Stack
            direction="row"
            spacing={1}
            justifyContent="center"
            flexWrap="wrap"
            useFlexGap
          >
            {registry.executionOptions().map(({ id, label }) => (
              <Chip key={id} size="small" variant="outlined" label={label} />
            ))}
          </Stack>
        </Paper>
        {component && selected && pair && (
          <Inspector
            narrow={narrow}
            close={() => {
              cards.current[selected]?.focus();
              select(null);
            }}
          >
            <Stack spacing={2}>
              <Box sx={{ position: "relative", pr: 3 }}>
                <Typography variant="caption" color="text.secondary">
                  {groups[component.group]}
                </Typography>
                <Typography component="h2" variant="h6">
                  {component.label}
                </Typography>
                <IconButton
                  aria-label="Close configuration inspector"
                  size="small"
                  sx={{ position: "absolute", right: -4, top: -3 }}
                  onClick={() => {
                    cards.current[selected]?.focus();
                    select(null);
                  }}
                >
                  <Close fontSize="small" />
                </IconButton>
              </Box>
              {narrow && feedback}
              <Typography variant="body2" color="text.secondary">
                {responsibility[selected]}
              </Typography>
              <TextField
                select
                label="Provider"
                size="small"
                fullWidth
                value={pair.providerId}
                disabled={busy}
                onChange={(event) => {
                  const providerId = event.target.value;
                  if (
                    isActiveProvider(providerId) &&
                    providerId !== pair.providerId
                  ) {
                    const preferred = registry.get(providerId)?.connection?.()?.model;
                    update(selected, {
                      providerId,
                      modelId: preferred && modelOptions(registry, selected, providerId).includes(preferred) ? preferred : "",
                    });
                  }
                }}
              >
                {providerOptions.map((option) => (
                  <MenuItem key={option.id} value={option.id}>
                    {option.label}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                select
                label="Model"
                size="small"
                fullWidth
                value={pair.modelId}
                disabled={busy}
                error={unavailable}
                helperText={
                  unavailable
                    ? "This model is unavailable or incompatible. Choose a compatible model."
                    : !models.length
                      ? "No compatible models are available for this provider."
                      : undefined
                }
                onChange={(event) =>
                  update(selected, { providerId: pair.providerId, modelId: event.target.value })
                }
              >
                <MenuItem value="" disabled>
                  Select a model
                </MenuItem>
                {unavailable && (
                  <MenuItem value={pair.modelId} disabled>
                    {pair.modelId}
                  </MenuItem>
                )}
                {models.map((id) => (
                  <MenuItem key={id} value={id}>
                    {id}
                  </MenuItem>
                ))}
              </TextField>
              {parameterProblem && <Alert severity="warning">{parameterProblem}</Alert>}
              <ModelParametersEditor registry={registry} settings={{ provider: pair.providerId, model: pair.modelId, parameters: pair.parameters }}
                embedding={component.kind === "embedding"}
                onChange={component.kind !== "embedding" ? ({ parameters }) => update(selected, { ...pair, parameters }) : undefined} />
              <Box>
                <Typography variant="caption" color="text.secondary">
                  Active assignment
                </Typography>
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                  {registry.displayName(base.assignments[selected].providerId)}{" "}
                  · {base.assignments[selected].modelId}
                </Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary">
                  System default
                </Typography>
                <Typography variant="body2">
                  OpenAI · {aiSystemDefaults[selected].modelId}
                </Typography>
              </Box>
              <Stack direction="row" spacing={1} justifyContent="flex-end">
                <Button
                  disabled={busy || conflict}
                  onClick={() =>
                    void write({
                      action: "restoreComponent",
                      id: selected,
                      expectedRevision: base.revision,
                    })
                  }
                >
                  Restore Default
                </Button>
                <Button
                  variant="contained"
                  disabled={
                    !changed || !pair.modelId || unavailable || busy || conflict || !!parameterProblem
                  }
                  onClick={() =>
                    void write({
                      action: "applyComponent",
                      id: selected,
                      assignment: pair,
                      expectedRevision: base.revision,
                    })
                  }
                >
                  Apply
                </Button>
              </Stack>
            </Stack>
          </Inspector>
        )}
      </Box>
      <Dialog
        open={restore}
        onClose={() => {
          if (!busy) setRestore(false);
        }}
        aria-labelledby="restore-ai-defaults-title"
      >
        <DialogTitle id="restore-ai-defaults-title">
          Restore All System Defaults?
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            This applies the OpenAI system defaults and clears the saved draft.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => setRestore(false)}>
            Cancel
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              void write({ action: "restore", expectedRevision: base.revision })
            }
          >
            Restore All System Defaults
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function Inspector({
  narrow,
  close,
  children,
}: {
  narrow: boolean;
  close: () => void;
  children: React.ReactNode;
}) {
  const content = (
    <Paper
      component="aside"
      aria-label="Component configuration"
      variant="outlined"
      sx={{
        p: 2,
        borderRadius: narrow ? 0 : 2,
        ...(narrow && { minHeight: "100%" }),
      }}
    >
      {children}
    </Paper>
  );
  return narrow ? (
    <Drawer
      anchor="right"
      open
      onClose={close}
      slotProps={{ paper: { sx: { width: "min(520px, 100vw)" } } }}
    >
      {content}
    </Drawer>
  ) : (
    content
  );
}
