import VisibilityOutlined from "@mui/icons-material/VisibilityOutlined";
import CodeOutlined from "@mui/icons-material/CodeOutlined";
import { WorkspaceHeaderSlot, WorkspaceTabs, WorkspaceTab } from "./workspace-navigation";
import LayersOutlined from "@mui/icons-material/LayersOutlined";
import ViewInArOutlined from "@mui/icons-material/ViewInArOutlined";
import {toolDescriptionStyle} from '../shared/tool-execution-type';
import { McpRegistryDialog } from "./mcp-registry-dialog";
import type { RegistryDraft } from "./mcp-registry";
import { McpDetails, McpRow, McpSettings } from './mcp-plugin';
import { mcpRequest, observeMcpSnapshot, type McpConnection } from './mcp-connections';
import { palette } from "../shared/theme";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { loadFunctions, saveFunction, deleteFunction } from '../shared/custom-functions-api';
import { parseFunction } from '../shared/custom-function-runtime';
import {
  Alert,
  Box,
  Button,
  Chip,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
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
import Add from "@mui/icons-material/Add";
import Close from "@mui/icons-material/Close";
import CalculateOutlined from "@mui/icons-material/CalculateOutlined";
import LanguageOutlined from "@mui/icons-material/LanguageOutlined";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import BuildOutlined from "@mui/icons-material/BuildOutlined";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import ChevronRight from "@mui/icons-material/ChevronRight";
import type { Expert } from "../shared/models";
import type { ToolCatalogItem, ToolRegistry } from "../shared/tool-runtime";
import { toolExecutionTypeMeta } from "../shared/tool-execution-type";
const FunctionIcon = toolExecutionTypeMeta.function.icon;

const toolTypes = ["Function", "API Tool", "AI Agent Tool"] as const;
type ToolType = (typeof toolTypes)[number];
type RequestParameter = {
  id: number;
  name: string;
  location: string;
  example: string;
};

const examples: Record<ToolType, string> = {
  Function:
    "Name: calculate_discount\n\nInputs:\n  price: number\n  discount: number\n\nFormula:\n  result = price * (1 - discount / 100)\n\nOutput:\n  result: number",
  "API Tool":
    'Name: currency_converter\nMethod: GET\nEndpoint: https://api.example.com/convert\n\nQuery parameters:\n  from: USD\n  to: CAD\n  amount: 100\n\nResult path: result\nExample response: { "result": 136.25 }',
  "AI Agent Tool":
    "Name: math_expert\nAgent: Analyst\n\nDescription:\n  Ask the selected agent to solve a specialized math problem.",
};

type FunctionConfig = { definition: string };
type ApiConfig = {
  endpoint: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  resultPath: string;
  parameters: RequestParameter[];
};
type AgentToolConfig = { agentId: string };
type ToolConfigMap = {
  Function: FunctionConfig;
  "API Tool": ApiConfig;
  "AI Agent Tool": AgentToolConfig;
};

export type ToolRecord = {
  id: string;
  name: string;
  type: ToolType;
  description: string;
  config: ToolConfigMap[ToolType];
};

type ToolDraft = {
  id: string;
  name: string;
  type: ToolType;
  description: string;
  config: ToolConfigMap[ToolType];
};

type RawPreview = "raw" | "preview";
const toolFromSaved = (item: {id:string;name:string;description:string;pseudocode:string}): ToolRecord => ({id:item.id,type:'Function',name:item.name,description:item.description,config:{definition:item.pseudocode}});

const typeIcons = {
  Function: CalculateOutlined,
  "API Tool": LanguageOutlined,
  "AI Agent Tool": SmartToyOutlined,
} as const;

const typeDescriptions: Record<ToolType, string> = {
  Function: "Define a function using inputs, a formula, and an output.",
  "API Tool":
    "Configure an HTTP request and identify the response value to use.",
  "AI Agent Tool": "Reference an existing agent for a specialized task.",
};

function emptyConfig(type: ToolType): ToolConfigMap[ToolType] {
  if (type === "Function") return { definition: "" };
  if (type === "API Tool")
    return { endpoint: "", method: "GET", resultPath: "", parameters: [] };
  return { agentId: "" };
}

function createDraft(type: ToolType): ToolDraft {
  return {
    id: crypto.randomUUID(),
    type,
    name: "",
    description: "",
    config: emptyConfig(type),
  };
}

function editDraft(tool: ToolRecord): ToolDraft {
  return structuredClone(tool);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function pseudocodePreviewHtml(source: string): string {
  const escaped = escapeHtml(source);
  const token =
    /(\/\/.*$|#.*$)|\b(if|then|else|for|while|return|function|input|output|let|set)\b|(-?\d+(?:\.\d+)?)|(\+|\-|\*|\/|!=|<=|>=|=|<|>)/gim;
  return escaped.replace(
    token,
    (match, comment: string, keyword: string, number: string, operator: string) => {
      if (comment)
        return `<span style="color:${palette.text.secondary};font-style:italic">${match}</span>`;
      if (keyword)
        return `<span style="color:${palette.primary.dark};font-weight:600">${match}</span>`;
      if (number) return `<span style="color:${palette.primary.main}">${match}</span>`;
      if (operator) return `<span style="color:${palette.warning.main}">${match}</span>`;
      return match;
    },
  );
}

export function rawToolConfiguration(tool: ToolRecord, agents: readonly Expert[]): string {
  if (tool.type === "Function") return (tool.config as FunctionConfig).definition;
  if (tool.type === "API Tool") {
    const config = tool.config as ApiConfig;
    return [
      `method: ${config.method}`,
      `endpoint: ${config.endpoint}`,
      `resultPath: ${config.resultPath || "(none)"}`,
      `parameters: ${JSON.stringify(config.parameters, null, 2)}`,
    ].join("\n");
  }
  const config = tool.config as AgentToolConfig;
  const agent = agents.find((item) => item.id === config.agentId);
  return [
    `agentId: ${config.agentId || "(none)"}`,
    `agentName: ${agent?.name ?? "(missing)"}`,
  ].join("\n");
}

function CodeBlock({ source, highlighted = false }: { source: string; highlighted?: boolean }) {
  return (
    <Box
      component="pre"
      sx={{
        p: 2,
        borderRadius: 1.5,
        border: 1,
        borderColor: "divider",
        bgcolor: "background.paper",
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
        overflow: "auto",
        maxHeight: 320,
        fontFamily:
          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        fontSize: "0.85rem",
      }}
      {...(highlighted
        ? { dangerouslySetInnerHTML: { __html: pseudocodePreviewHtml(source) } }
        : { children: source })}
    />
  );
}

export function validateToolDraft(draft: ToolDraft, agents: Expert[]): string | undefined {
  if (!draft.name.trim()) return "Tool name is required.";
  if (!draft.description.trim()) return "Description is required.";
  if (draft.type === 'Function') {
    try { parseFunction((draft.config as FunctionConfig).definition); }
    catch (error) { return error instanceof Error ? error.message : 'Invalid pseudocode.'; }
  }
  if (draft.type === "API Tool") {
    const config = draft.config as ApiConfig;
    if (!config.endpoint.trim()) return "Endpoint URL is required.";
  }
  if (draft.type === "AI Agent Tool") {
    const config = draft.config as AgentToolConfig;
    if (!config.agentId) return "Select an agent for this tool.";
    if (!agents.some((agent) => agent.id === config.agentId))
      return "Selected agent is unavailable.";
  }
  return undefined;
}

export function saveToolRecord(
  tools: readonly ToolRecord[],
  draft: ToolDraft,
  mode: "create" | "edit",
): ToolRecord[] {
  if (mode === "edit")
    return tools.map((tool) =>
      tool.id === draft.id ? structuredClone(draft) : structuredClone(tool),
    );
  return [...tools.map((tool) => structuredClone(tool)), structuredClone(draft)];
}

export function deleteToolRecord(
  tools: readonly ToolRecord[],
  id: string,
): ToolRecord[] {
  return tools.filter((tool) => tool.id !== id).map((tool) => structuredClone(tool));
}

function ToolDialog({
  draft,
  mode,
  agents,
  onSave,
  onClose,
  saving,
  saveDisabled,
  saveError,
}: {
  draft: ToolDraft;
  mode: "create" | "edit";
  agents: Expert[];
  onSave: (draft: ToolDraft) => void;
  onClose: () => void;
  saving?: boolean;
  saveDisabled?: boolean;
  saveError?: string;
}) {
  const [localDraft, setLocalDraft] = useState<ToolDraft>(() => structuredClone(draft));
  const [error, setError] = useState("");
  const [functionTab, setFunctionTab] = useState<RawPreview>("raw");
  const type = localDraft.type;
  const config = localDraft.config;
  const updateParameter = (id: number, change: Partial<RequestParameter>) =>
    setLocalDraft((current) => ({
      ...current,
      config: {
        ...(current.config as ApiConfig),
        parameters: (current.config as ApiConfig).parameters.map((row) =>
          row.id === id ? { ...row, ...change } : row,
        ),
      },
    }));

  const title = mode === "create" ? "Create Tool" : "Edit Tool";
  const saveLabel = mode === "create" ? "Create Tool" : "Save";
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="lg" aria-labelledby="tool-dialog-title">
      <DialogTitle id="tool-dialog-title" sx={{ pr: 7 }}>
        {title} <Chip label={type} sx={{ ml: 1, bgcolor: "secondary.light" }} />
        <IconButton
          aria-label={`Close ${title}`}
          onClick={onClose}
          sx={{ position: "absolute", right: 12, top: 12 }}
        >
          <Close />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: {
              xs: "minmax(0, 1fr)",
              md: "minmax(0, 1.2fr) minmax(0, 1fr)",
            },
            gap: 3,
          }}
        >
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField
              label="Name"
              required
              value={localDraft.name}
              onChange={(event) =>
                setLocalDraft((current) => ({ ...current, name: event.target.value }))
              }
            />
            <TextField
              label="Description"
              required
              multiline
              minRows={3}
              value={localDraft.description}
              onChange={(event) =>
                setLocalDraft((current) => ({
                  ...current,
                  description: event.target.value,
                }))
              }
            />
            {type === "Function" && (
              <Box>
                <Typography variant="subtitle1" fontWeight={700} sx={{ mb: 1 }}>
                  Pseudocode
                </Typography>
                <WorkspaceTabs
                  value={functionTab}
                  onChange={(_, next: RawPreview) => setFunctionTab(next)}
                  aria-label="Pseudocode mode"
                  sx={{ mb: 1 }}
                >
                  <WorkspaceTab value="raw" icon={<CodeOutlined fontSize="small" />} label="Raw" />
                  <WorkspaceTab value="preview" icon={<VisibilityOutlined fontSize="small" />} label="Preview" />
                </WorkspaceTabs>
                {functionTab === "raw" ? (
                  <TextField
                    label="Pseudocode"
                    multiline
                    minRows={6}
                    value={(config as FunctionConfig).definition}
                    onChange={(event) =>
                      setLocalDraft((current) => ({
                        ...current,
                        config: { definition: event.target.value },
                      }))
                    }
                  />
                ) : (
                  <CodeBlock source={(config as FunctionConfig).definition} highlighted />
                )}
              </Box>
            )}
            {type === "API Tool" && (
              <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
                <Stack spacing={2}>
                  <Typography variant="h6">API Configuration</Typography>
                  <TextField
                    label="Endpoint (URL)"
                    type="url"
                    required
                    value={(config as ApiConfig).endpoint}
                    onChange={(event) =>
                      setLocalDraft((current) => ({
                        ...current,
                        config: {
                          ...(current.config as ApiConfig),
                          endpoint: event.target.value,
                        },
                      }))
                    }
                  />
                  <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                    <TextField
                      select
                      label="Method"
                      value={(config as ApiConfig).method}
                      required
                      onChange={(event) =>
                        setLocalDraft((current) => ({
                          ...current,
                          config: {
                            ...(current.config as ApiConfig),
                            method: event.target.value as ApiConfig["method"],
                          },
                        }))
                      }
                    >
                      {["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => (
                        <MenuItem key={method} value={method}>
                          {method}
                        </MenuItem>
                      ))}
                    </TextField>
                    <TextField
                      label="Result path (JSON, optional)"
                      value={(config as ApiConfig).resultPath}
                      onChange={(event) =>
                        setLocalDraft((current) => ({
                          ...current,
                          config: {
                            ...(current.config as ApiConfig),
                            resultPath: event.target.value,
                          },
                        }))
                      }
                    />
                  </Stack>
                  <TableContainer>
                    <Table size="small" aria-label="Request parameters" sx={{ minWidth: 360 }}>
                      <TableHead>
                        <TableRow>
                          <TableCell>NAME</TableCell>
                          <TableCell>IN</TableCell>
                          <TableCell>VALUE / EXAMPLE</TableCell>
                          <TableCell>DELETE</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {(config as ApiConfig).parameters.map((row, index) => (
                          <TableRow key={row.id}>
                            <TableCell>
                              <TextField
                                value={row.name}
                                onChange={(event) =>
                                  updateParameter(row.id, { name: event.target.value })
                                }
                                slotProps={{
                                  htmlInput: {
                                    "aria-label": `Parameter ${index + 1} name`,
                                  },
                                }}
                              />
                            </TableCell>
                            <TableCell>
                              <TextField
                                select
                                value={row.location}
                                onChange={(event) =>
                                  updateParameter(row.id, { location: event.target.value })
                                }
                                SelectProps={{
                                  inputProps: {
                                    "aria-label": `Parameter ${index + 1} location`,
                                  },
                                }}
                              >
                                {["query", "path", "body"].map((location) => (
                                  <MenuItem key={location} value={location}>
                                    {location}
                                  </MenuItem>
                                ))}
                              </TextField>
                            </TableCell>
                            <TableCell>
                              <TextField
                                value={row.example}
                                onChange={(event) =>
                                  updateParameter(row.id, {
                                    example: event.target.value,
                                  })
                                }
                                slotProps={{
                                  htmlInput: {
                                    "aria-label": `Parameter ${index + 1} example`,
                                  },
                                }}
                              />
                            </TableCell>
                            <TableCell>
                              <IconButton
                                aria-label={`Delete request parameter ${index + 1}`}
                                onClick={() =>
                                  setLocalDraft((current) => ({
                                    ...current,
                                    config: {
                                      ...(current.config as ApiConfig),
                                      parameters: (current.config as ApiConfig).parameters.filter(
                                        (item) => item.id !== row.id,
                                      ),
                                    },
                                  }))
                                }
                              >
                                <Close fontSize="small" />
                              </IconButton>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableContainer>
                  <Box>
                    <Button
                      startIcon={<Add />}
                      onClick={() =>
                        setLocalDraft((current) => ({
                          ...current,
                          config: {
                            ...(current.config as ApiConfig),
                            parameters: [
                              ...(current.config as ApiConfig).parameters,
                              {
                                id:
                                  ((current.config as ApiConfig).parameters.at(-1)?.id ?? 0) +
                                  1,
                                name: "",
                                location: "query",
                                example: "",
                              },
                            ],
                          },
                        }))
                      }
                    >
                      Add parameter
                    </Button>
                  </Box>
                </Stack>
              </Paper>
            )}
            {type === "AI Agent Tool" && (
              <TextField
                select
                required
                label="Agent"
                value={(config as AgentToolConfig).agentId}
                onChange={(event) =>
                  setLocalDraft((current) => ({
                    ...current,
                    config: { agentId: event.target.value },
                  }))
                }
                helperText={
                  agents.length
                    ? "References the selected agent."
                    : "Create an agent in the Agents tab first."
                }
              >
                <MenuItem value="" disabled>
                  Select an agent
                </MenuItem>
                {agents.map((agent) => (
                  <MenuItem key={agent.id} value={agent.id}>
                    {agent.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
          </Stack>
          <Paper
            variant="outlined"
            sx={{
              p: 2.5,
              bgcolor: "background.paper",
              alignSelf: "start",
              minWidth: 0,
            }}
          >
            <Typography variant="h6">Example</Typography>
            <Typography variant="body2" color="text.secondary">
              Use this example to describe what the tool should do.
            </Typography>
            <Box
              component="pre"
              sx={{
                p: 2,
                borderRadius: 1.5,
                bgcolor: "background.paper",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                fontSize: "0.85rem",
              }}
            >
              {examples[type]}
            </Box>
          </Paper>
        </Box>
        {(error || saveError) && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {error || saveError}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button
          variant="contained"
          disabled={saving || saveDisabled}
          onClick={() => {
            const issue = validateToolDraft(localDraft, agents);
            if (issue) {
              setError(issue);
              return;
            }
            onSave(localDraft);
          }}
        >
          {saveLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function ToolDetailsDialog({
  tool,
  agents,
  onClose,
}: {
  tool: ToolRecord;
  agents: Expert[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState<RawPreview>("preview");
  const agent =
    tool.type === "AI Agent Tool"
      ? agents.find((item) => item.id === (tool.config as AgentToolConfig).agentId)
      : undefined;
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby="tool-details-title">
      <DialogTitle id="tool-details-title" sx={{ pr: 7 }}>
        {tool.name} <Chip label={tool.type} sx={{ ml: 1, bgcolor: "secondary.light" }} />
        <IconButton
          aria-label="Close Tool Details"
          onClick={onClose}
          sx={{ position: "absolute", right: 12, top: 12 }}
        >
          <Close />
        </IconButton>
      </DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography color="text.secondary">{tool.description}</Typography>
          <WorkspaceTabs
            value={tab}
            onChange={(_, next: RawPreview) => setTab(next)}
            aria-label="Tool details mode"
          >
            <WorkspaceTab value="raw" icon={<CodeOutlined fontSize="small" />} label="Raw" />
            <WorkspaceTab value="preview" icon={<VisibilityOutlined fontSize="small" />} label="Preview" />
          </WorkspaceTabs>
          {tab === "raw" ? (
            <CodeBlock
              source={
                tool.type === "Function"
                  ? (tool.config as FunctionConfig).definition
                  : rawToolConfiguration(tool, agents)
              }
              highlighted={tool.type === "Function"}
            />
          ) : tool.type === "Function" ? (
            <CodeBlock source={(tool.config as FunctionConfig).definition} highlighted />
          ) : tool.type === "API Tool" ? (
            <Stack spacing={1}>
              <Typography>
                <strong>Method:</strong> {(tool.config as ApiConfig).method}
              </Typography>
              <Typography sx={{ overflowWrap: "anywhere" }}>
                <strong>Endpoint:</strong> {(tool.config as ApiConfig).endpoint}
              </Typography>
              <Typography>
                <strong>Result path:</strong>{" "}
                {(tool.config as ApiConfig).resultPath || "(none)"}
              </Typography>
              <Typography>
                <strong>Parameters:</strong>
              </Typography>
              <CodeBlock
                source={JSON.stringify((tool.config as ApiConfig).parameters, null, 2)}
              />
            </Stack>
          ) : (
            <Stack spacing={1}>
              <Typography>
                <strong>Agent ID:</strong>{" "}
                {(tool.config as AgentToolConfig).agentId || "(none)"}
              </Typography>
              <Typography>
                <strong>Agent:</strong> {agent?.name ?? "Missing agent reference"}
              </Typography>
              {!!agent?.description && (
                <Typography color="text.secondary">{agent.description}</Typography>
              )}
            </Stack>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

function TypeSelectionDialog({
  onSelect,
  onClose,
}: {
  onSelect: (type: ToolType) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="add-tool-type-title">
      <DialogTitle id="add-tool-type-title">Add Tool</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          {toolTypes.map((type) => {
            const Icon = typeIcons[type];
            return (
              <Paper key={type} variant="outlined" sx={{ p: 1.25 }}>
                <Button
                  fullWidth
                  onClick={() => onSelect(type)}
                  sx={{ justifyContent: "flex-start", textAlign: "left", py: 1 }}
                  aria-label={`Select tool type ${type}`}
                >
                  <Stack direction="row" spacing={1.5} alignItems="flex-start">
                    <Box sx={{ display: "flex", p: 1, borderRadius: 1.5, bgcolor: "secondary.light", color: "primary.dark" }}>
                      <Icon fontSize="small" />
                    </Box>
                    <Box>
                      <Typography fontWeight={700}>{type}</Typography>
                      <Typography variant="body2" color="text.secondary">
                        {typeDescriptions[type]}
                      </Typography>
                    </Box>
                  </Stack>
                </Button>
              </Paper>
            );
          })}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
      </DialogActions>
    </Dialog>
  );
}

export function BuiltInToolRow({ tool, expanded = false, onToggle }: {
  tool: ToolCatalogItem; expanded?: boolean; onToggle: () => void;
}) {
  const meta = tool.executionType ? toolExecutionTypeMeta[tool.executionType] : undefined;
  const ExecutionIcon = meta?.icon;
  const nameId = `built-in-${tool.id}-name`;
  const detailsId = `built-in-${tool.id}-details`;
  return <Fragment>
    <TableRow hover>
      <TableCell component="th" scope="row">
        <Button id={nameId} size="small" onClick={onToggle} aria-expanded={expanded} aria-controls={detailsId}
          startIcon={<ChevronRight fontSize="small" sx={{ transform: expanded ? 'rotate(90deg)' : 'none' }} />}
          sx={{ justifyContent: 'flex-start', textAlign: 'left', minWidth: 0, p: 0.5, overflowWrap: 'anywhere' }}>
          {tool.name}
        </Button>
      </TableCell>
      <TableCell>{meta && ExecutionIcon ? <Chip size="small" icon={<ExecutionIcon fontSize="small" />} label={meta.label}
        sx={{ bgcolor: meta.background, color: meta.color, '& .MuiChip-icon': { color: meta.color } }} /> : '—'}</TableCell>
      <TableCell><Typography variant="body2" noWrap>{tool.description}</Typography></TableCell>
    </TableRow>
    <TableRow aria-hidden={!expanded}>
      <TableCell colSpan={3} sx={{ py: 0, borderBottom: expanded ? undefined : 0 }}>
        <Collapse in={expanded} timeout="auto">
          <Stack id={detailsId} role="region" aria-labelledby={nameId} spacing={1} sx={{ py: 1.5, minWidth: 0 }}>
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{tool.description}</Typography>
            {tool.inputSchema && <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle2">Input schema</Typography>
              <CodeBlock source={JSON.stringify(tool.inputSchema, null, 2)} />
            </Box>}
            {tool.executionType === 'library' && <Typography variant="caption">Runs automatically before each Manager Agent request. Not callable by the model.</Typography>}
          </Stack>
        </Collapse>
      </TableCell>
    </TableRow>
  </Fragment>;
}

export function PluginCollection({
  active, populated, loaded, loadError, loadingLabel, emptyTitle, description, icon, actions, children,
}: {
  active: boolean; populated: boolean; loaded: boolean; loadError: string;
  loadingLabel: string; emptyTitle: string; description: string;
  icon: ReactNode; actions: ReactNode; children: ReactNode;
}) {
  if (populated) return <>
    {active && <WorkspaceHeaderSlot module="tools" area="actions">{actions}</WorkspaceHeaderSlot>}
    {children}
  </>;
  if (loadError) return null;
  if (!loaded) return <Typography role="status" color="text.secondary">{loadingLabel}</Typography>;
  return (
    <Paper variant="outlined" sx={{ px: 2, py: { xs: 7, md: 10 } }}>
      <Stack alignItems="center" spacing={1.5} textAlign="center">
        {icon}
        <Typography variant="h5" component="h2">{emptyTitle}</Typography>
        <Typography color="text.secondary">{description}</Typography>
        {actions}
      </Stack>
    </Paper>
  );
}

export function ToolsPage({
  visible = true,
  agents,
  toolRegistry,
  initialTools = [],
}: {
  agents: Expert[];
  toolRegistry: ToolRegistry;
  initialTools?: ToolRecord[];
  visible?: boolean;
}) {
  const [tools, setTools] = useState<ToolRecord[]>(() => structuredClone(initialTools));
  const [loaded, setLoaded] = useState(false);
  const [loadingAttempt, setLoadingAttempt] = useState(0);
  const [storageError, setStorageError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active=true; setLoaded(false); setStorageError('');
    void loadFunctions().then(items=>{if(active){setTools(items.map(toolFromSaved));setLoaded(true);}})
      .catch(()=>{if(active)setStorageError('Could not load custom Functions. Please retry.');});
    return ()=>{active=false;};
  },[loadingAttempt]);
  const reconcile = async () => {
    try {setTools((await loadFunctions()).map(toolFromSaved));setLoaded(true);}
    catch {setLoaded(false);}
  };
  const [connections,setConnections]=useState<McpConnection[]>([]);
  const [connectionsLoaded, setConnectionsLoaded] = useState(false);
  const [connectionLoadError, setConnectionLoadError] = useState('');
  const [mcpError,setMcpError]=useState('');
  const [settings,setSettings]=useState<{ initial?: McpConnection; prefill?: RegistryDraft }>();
  const [browsing,setBrowsing]=useState(false);
  const [details,setDetails]=useState<McpConnection>();
  const [deleteConnection,setDeleteConnection]=useState<McpConnection>();
  const [deleting,setDeleting]=useState(false);
  const [deleteError,setDeleteError]=useState('');
  const removedConnections=useRef(new Set<string>());
  async function confirmDelete() {
    if (!deleteConnection || deleting) return;
    const {connectionId,revision}=deleteConnection;
    setDeleting(true);setDeleteError('');
    try {
      await mcpRequest('/'+connectionId,'DELETE',{revision});
      removedConnections.current.add(connectionId);
      setConnections(rows=>rows.filter(c=>c.connectionId!==connectionId));
      setDeleteConnection(undefined);setMcpError('');
    } catch(e) {
      setDeleteError((e as Error).message);
      try {
        const rows=await mcpRequest<McpConnection[]>();
        setConnections(rows.filter(c=>!removedConnections.current.has(c.connectionId)));
        const remaining=rows.find(c=>c.connectionId===connectionId);
        if(remaining) setDeleteConnection(remaining);
        else {removedConnections.current.add(connectionId);setDeleteConnection(undefined);}
      } catch { /* Keep the dialog open until deletion can be confirmed. */ }
    } finally {setDeleting(false);}
  }
  const [refreshing,setRefreshing]=useState<string[]>([]);
  useEffect(()=>{
    if (!visible || details || settings || refreshing.length || deleting) return;
    return observeMcpSnapshot<McpConnection[]>('', rows=>{
      setConnections(rows.filter(c=>!removedConnections.current.has(c.connectionId)));
      setConnectionsLoaded(true);
      setConnectionLoadError('');
    }, e=>setConnectionLoadError(e.message));
  },[loadingAttempt,visible,details,settings,refreshing.length,deleting]);
  function remember(item:McpConnection) {
    if (removedConnections.current.has(item.connectionId)) return;
    setConnections(rows=>[...rows.filter(c=>c.connectionId!==item.connectionId),item].sort((a,b)=>a.name.localeCompare(b.name)));
  }
  async function discoverCatalog(id:string) {
    remember(await mcpRequest<McpConnection>('/'+id+'/refresh','POST'));
  }
  async function refresh(id:string) {
    setRefreshing(ids=>[...ids,id]);setMcpError('');
    try { await discoverCatalog(id); }
    catch(e) {
      if(removedConnections.current.has(id))return;
      setMcpError((e as Error).message);
      try {const rows=await mcpRequest<McpConnection[]>();setConnections(rows.filter(c=>!removedConnections.current.has(c.connectionId)));} catch { /* Keep last known rows. */ }
    } finally {setRefreshing(ids=>ids.filter(x=>x!==id));}
  }
  // Resolving one historical duplicate also unlocks the surviving row.
  const displayedConnections = connections.map(item =>
    item.endpointConflict && !connections.some(other => other.connectionId !== item.connectionId && other.endpoint === item.endpoint)
      ? { ...item, endpointConflict: false }
      : item
  );
  const [section, setSection] = useState<"builtin" | "custom" | "mcp">("mcp");
  const builtInTools = toolRegistry.listBuiltIn();
  const [expandedBuiltIns, setExpandedBuiltIns] = useState<Set<string>>(() => new Set());
  const [typePickerOpen, setTypePickerOpen] = useState(false);
  const [comingSoonOpen, setComingSoonOpen] = useState(false);
  const [editor, setEditor] = useState<
    | {
        mode: "create" | "edit";
        draft: ToolDraft;
      }
    | null
  >(null);
  const [deleteToolId, setDeleteToolId] = useState<string | null>(null);
  const [detailsToolId, setDetailsToolId] = useState<string | null>(null);
  const deleteTool = useMemo(
    () => tools.find((tool) => tool.id === deleteToolId) ?? null,
    [tools, deleteToolId],
  );
  const detailsTool = useMemo(
    () => tools.find((tool) => tool.id === detailsToolId) ?? null,
    [tools, detailsToolId],
  );
  return (
    <Stack spacing={1.5} useFlexGap sx={{ minWidth: 0 }}>
      <WorkspaceHeaderSlot module="tools" area="navigation">
        <WorkspaceTabs value={section} onChange={(_, next) => setSection(next)} aria-label="Plugin categories">
          <WorkspaceTab value="builtin" id="plugins-builtin" aria-controls="plugins-builtin-panel" icon={<CodeOutlined />} label="Built-in Tools" />
          <WorkspaceTab value="custom" id="plugins-custom" aria-controls="plugins-custom-panel" icon={<ViewInArOutlined />} label="Custom Tools" />
          <WorkspaceTab value="mcp" id="plugins-mcp" aria-controls="plugins-mcp-panel" icon={<LayersOutlined />} label="MCP Servers" />
        </WorkspaceTabs>
      </WorkspaceHeaderSlot>
      <Box role="tabpanel" id="plugins-builtin-panel" aria-labelledby="plugins-builtin" hidden={section !== "builtin"}>
        <TableContainer component={Paper} variant="outlined" role="region" aria-labelledby="plugins-builtin" tabIndex={0}
          sx={{ maxWidth: '100%', overflowX: 'auto', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 } }}>
          <Table size="small" aria-label="Built-in tools" sx={{ minWidth: 680, tableLayout: 'fixed' }}>
            <TableHead><TableRow>
              <TableCell scope="col" sx={{ width: '26%' }}>Name</TableCell>
              <TableCell scope="col" sx={{ width: '17%' }}>Type</TableCell>
              <TableCell scope="col">Description</TableCell>
            </TableRow></TableHead>
            <TableBody>{builtInTools.map((tool) => <BuiltInToolRow key={tool.id} tool={tool} expanded={expandedBuiltIns.has(tool.id)}
              onToggle={() => setExpandedBuiltIns((current) => {
                const next = new Set(current);
                if (next.has(tool.id)) next.delete(tool.id); else next.add(tool.id);
                return next;
              })} />)}</TableBody>
          </Table>
        </TableContainer>
      </Box>
      <Box role="tabpanel" id="plugins-custom-panel" aria-labelledby="plugins-custom" hidden={section !== "custom"}>
        {storageError && !editor && <Alert severity="error" action={!loaded ? <Button onClick={()=>setLoadingAttempt(n=>n+1)}>Retry</Button> : undefined}>{storageError}</Alert>}
        <PluginCollection active={section === "custom"} populated={tools.length > 0} loaded={loaded} loadError={loaded ? "" : storageError}
          loadingLabel="Loading custom tools…" emptyTitle="No custom tools yet"
          description="Create your first custom tool to extend your agents’ capabilities." icon={<BuildOutlined color="primary" />}
          actions={<Button variant="contained" size="small" disabled={!loaded || saving} startIcon={<Add />} onClick={() => setTypePickerOpen(true)}>Add</Button>}>
          <TableContainer component={Paper} variant="outlined" role="region" aria-labelledby="plugins-custom" tabIndex={0} sx={{maxWidth: "100%", overflowX: "auto"}}>
            <Table size="small" aria-label="Custom tools" sx={{minWidth:790,tableLayout:"fixed"}}>
              <TableHead><TableRow><TableCell sx={{width:'23%'}}>Name</TableCell><TableCell sx={{width:'18%'}}>Type</TableCell><TableCell>Description</TableCell><TableCell align="right" sx={{width:152}}>Actions</TableCell></TableRow></TableHead>
              <TableBody>{tools.map(tool=><TableRow key={tool.id} hover sx={{'&:focus-within': {bgcolor:'action.hover'}}}>
                <TableCell component="th" scope="row" sx={{overflowWrap:"anywhere"}}>{tool.name}</TableCell>
                <TableCell><Chip size="small" icon={<FunctionIcon fontSize="small" />} label={tool.type === 'Function' ? toolExecutionTypeMeta.function.label : tool.type} sx={{bgcolor:toolExecutionTypeMeta.function.background,color:toolExecutionTypeMeta.function.color,'& .MuiChip-icon':{color:toolExecutionTypeMeta.function.color}}}/></TableCell><TableCell><Typography component="span" variant="inherit" sx={toolDescriptionStyle}>{tool.description}</Typography></TableCell>
                <TableCell align="right"><Stack direction="row" justifyContent="flex-end"><Tooltip title="Edit tool"><IconButton size="small" disabled={!loaded || saving} aria-label={`Edit tool ${tool.name}`} onClick={()=>{setStorageError('');setEditor({mode:"edit",draft:editDraft(tool)});}}><SettingsOutlined fontSize="small"/></IconButton></Tooltip>
                  <Tooltip title="Delete tool"><IconButton size="small" disabled={!loaded || saving} color="error" aria-label={`Delete tool ${tool.name}`} onClick={()=>{setStorageError('');setDeleteToolId(tool.id);}}><DeleteOutline fontSize="small"/></IconButton></Tooltip></Stack></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </TableContainer>
        </PluginCollection>
      </Box>
      <Box role="tabpanel" id="plugins-mcp-panel" aria-labelledby="plugins-mcp" hidden={section !== "mcp"}>
        <Stack spacing={1.5}>
          {connectionLoadError && <Alert severity="error">{connectionLoadError}</Alert>}
          {mcpError && <Alert severity="error" onClose={()=>setMcpError('')}>{mcpError}</Alert>}
          <PluginCollection active={section === "mcp"} populated={displayedConnections.length > 0}
            loaded={connectionsLoaded} loadError={connectionLoadError} loadingLabel="Loading MCP servers…"
            emptyTitle="No MCP servers yet" description="Connect your first MCP server to make its tools available."
            icon={<LayersOutlined color="primary" />}
            actions={<Stack direction="row" gap={1} alignItems="center" justifyContent="center" flexWrap="wrap">
              <Button size="small" variant="outlined" startIcon={<LayersOutlined />} onClick={()=>setBrowsing(true)}>Browse</Button>
              <Button variant="contained" size="small" startIcon={<Add />} onClick={()=>{setMcpError("");setSettings({});}}>Add</Button>
            </Stack>}>
            <TableContainer component={Paper} variant="outlined">
              <Table size="small" aria-label="MCP servers" sx={{minWidth:{sm:680}, "& td, & th": {py: 1.2},
                "@media (max-width:599px)": {
                  "& thead": {display:"none"}, "&, & tbody": {display:"block"},
                  "& tbody tr": {display:"grid",gridTemplateColumns:"1fr auto",alignItems:"center",gap:0.5,p:1.5,borderBottom:1,borderColor:"divider"},
                  "& tbody tr:last-child":{borderBottom:0},
                  "& tbody th, & td": {p:0,border:0,textAlign:"left"},
                  "& th button": {px:0}, "& td:nth-of-type(2)":{gridColumn:"1 / -1"},
                  "& td:nth-of-type(3)":{gridColumn:"1",gridRow:3}, "& td:nth-of-type(4)":{gridColumn:"1"},
                  "& td:last-child":{gridColumn:2,gridRow:"3 / span 2"},
                }}}>
                <TableHead><TableRow>
                  <TableCell sx={{width:"16%"}}>Name</TableCell><TableCell sx={{width:"15%"}}>Type</TableCell>
                  <TableCell>Description</TableCell><TableCell align="right">Tools</TableCell>
                  <TableCell sx={{width:100}}>Website</TableCell><TableCell align="right">Actions</TableCell>
                </TableRow></TableHead>
                <TableBody>
                  {displayedConnections.map(item=><McpRow key={item.connectionId} item={item} busy={refreshing.includes(item.connectionId)}
                remove={()=>{setDeleteError('');setDeleteConnection(item);}} open={()=>setDetails(item)} edit={()=>void mcpRequest<McpConnection[]>()
                  .then(rows => {
                    setConnections(rows);
                    const current = rows.find(row => row.connectionId === item.connectionId);
                    if (current) setSettings({initial: current});
                    else setMcpError("This connection is no longer available.");
                  }).catch(() => setMcpError("Could not load current connection settings. Try again."))} refresh={()=>void refresh(item.connectionId)}/>)}
                </TableBody>
              </Table>
            </TableContainer>
          </PluginCollection>
        </Stack>
      </Box>
      {deleteConnection && <Dialog open onClose={()=>{if(!deleting)setDeleteConnection(undefined);}} aria-labelledby="delete-mcp-title">
        <DialogTitle id="delete-mcp-title">Delete MCP connection?</DialogTitle>
        <DialogContent><Typography>Delete “{deleteConnection.name}” and its local tool catalog and saved credentials?</Typography>
          {deleteError && <Alert severity="error">{deleteError}</Alert>}</DialogContent>
        <DialogActions><Button disabled={deleting} onClick={()=>setDeleteConnection(undefined)}>Cancel</Button>
          <Button disabled={deleting} color="error" onClick={()=>void confirmDelete()}>Delete</Button></DialogActions>
      </Dialog>}
      {browsing && <McpRegistryDialog active={!settings} close={()=>setBrowsing(false)} select={draft=>{
        setMcpError("");setSettings({prefill: draft});
      }}/>}
      {settings && <McpSettings connections={connections} {...settings}
        back={settings.prefill ? () => setSettings(undefined) : undefined}
        close={() => { setSettings(undefined); setBrowsing(false); }}
        saved={remember} refresh={discoverCatalog}/>}
      {details && <McpDetails item={details} onChange={remember} close={()=>setDetails(undefined)}/>}
      {typePickerOpen && (
        <TypeSelectionDialog
          onClose={() => setTypePickerOpen(false)}
          onSelect={(type) => {
            setTypePickerOpen(false);
            if(type==='Function') {setStorageError('');setEditor({ mode: "create", draft: createDraft(type) });}
            else setComingSoonOpen(true);
          }}
        />
      )}
      <Dialog
        open={comingSoonOpen}
        onClose={() => setComingSoonOpen(false)}
        fullWidth
        maxWidth="xs"
        aria-labelledby="add-tool-coming-soon-title"
      >
        <DialogTitle id="add-tool-coming-soon-title">Coming Soon</DialogTitle>
        <DialogContent>
          <Typography color="text.secondary">
            Tool creation is not available yet. This workflow is still in progress.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setComingSoonOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
      {editor && (
        <ToolDialog
          mode={editor.mode}
          draft={editor.draft}
          agents={agents}
          saving={saving}
          saveDisabled={!loaded}
          saveError={storageError}
          onClose={() => {if(!saving){setEditor(null);if(loaded)setStorageError('');}}}
          onSave={async (draft) => {
            if(saving || !loaded || draft.type!=='Function') return;
            setSaving(true);setStorageError('');
            try {
              const saved=await saveFunction({id:draft.id,name:draft.name,description:draft.description,pseudocode:(draft.config as FunctionConfig).definition},editor.mode);
              const record:ToolRecord={id:saved.id,type:'Function',name:saved.name,description:saved.description,config:{definition:saved.pseudocode}};
              setTools(current=>saveToolRecord(current,record,editor.mode));setEditor(null);
            } catch {await reconcile();setStorageError('Could not confirm the Function save. Check the saved list and retry.');}
            finally {setSaving(false);}
          }}
        />
      )}
      {detailsTool && (
        <ToolDetailsDialog
          tool={detailsTool}
          agents={agents}
          onClose={() => setDetailsToolId(null)}
        />
      )}
      <Dialog open={!!deleteTool} onClose={() => setDeleteToolId(null)} aria-labelledby="delete-tool-title">
        <DialogTitle id="delete-tool-title">Delete tool?</DialogTitle>
        <DialogContent>
          <Typography>Remove {deleteTool?.name} from tools?</Typography>
          {storageError && <Alert severity="error" sx={{mt:1}}>{storageError}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button disabled={saving} onClick={() => setDeleteToolId(null)}>Cancel</Button>
          <Button
            color="error"
            disabled={saving}
            onClick={async () => {
              if (!deleteTool || saving) return;
              setSaving(true);setStorageError('');
              try {await deleteFunction(deleteTool.id);setTools(current=>deleteToolRecord(current,deleteTool.id));setDeleteToolId(null);}
              catch {await reconcile();setStorageError('Could not confirm the Function deletion. Check the saved list and retry.');}
              finally {setSaving(false);}
            }}
          >
            Delete tool
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
