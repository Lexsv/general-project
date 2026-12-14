import type { RegistryDraft } from "./mcp-registry";
import { endpointWebsiteOrigin, serviceWebsite } from "../shared/mcp-service-info";
import OpenInNew from "@mui/icons-material/OpenInNew";
import { Link } from "@mui/material";
import { AsyncEvents } from "./mcp-async-events";
import { JsonView } from "./json-view";
export { JsonView } from "./json-view";
import { McpExecutionMode } from "./mcp-execution-mode";
import { ParameterEditor } from "./parameter-editor";
import { type ApiParameter } from "../shared/api-parameters";
import { parameterRows, editableEndpoint, parameterEndpoint, sensitiveParameter } from "../shared/mcp-parameters";
import Visibility from "@mui/icons-material/VisibilityOutlined";
import VisibilityOff from "@mui/icons-material/VisibilityOffOutlined";
import ArrowBack from "@mui/icons-material/ArrowBack";
import { InputAdornment, InputBase } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Switch,
  IconButton,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  TableCell,
  TableRow,
  TextField,
  Typography,
  Tooltip,
} from "@mui/material";
import { normalizedMcpEndpoint } from "../shared/mcp-endpoint";
import { mcpPluginStyle, toolDescriptionStyle } from "../shared/tool-execution-type";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import Refresh from "@mui/icons-material/Refresh";
import Settings from "@mui/icons-material/SettingsOutlined";
import {
  mcpRequest,
  observeMcpSnapshot,
  type McpAuth,
  type McpCatalog,
  type McpConfig,
  type McpTool,
  type McpConnection,
} from "./mcp-connections";

export function connectionStatus(item: McpConnection) {
  if (item.deletionPending) return "Local deletion pending";
  if (item.endpointConflict)
    return "Duplicate endpoint · change the endpoint or delete the duplicate";
  if (item.error)
    return (
      "Discovery failed · " +
      item.error +
      (item.lastSuccess === null ? "" : " · stale catalog")
    );
  if (!item.lastSuccess) return "Awaiting discovery";
  return item.stale ? "Cached catalog · stale" : "Catalog up to date";
}
function oauthStatus(item?: McpConnection) {
  const status = item?.oauth?.status ?? "disconnected";
  return ({
    ready:"Authorized", expired:"Access token expired", pending:"Waiting for browser authorization",
    client_required:"Check client registration, then authorize again", required:"Reauthorization required", disconnected:"Disconnected",
  })[status];
}
function WebsiteLink({ item, placeholder = false }: {item: McpConnection; placeholder?:boolean}) {
  const href = serviceWebsite(item.websiteUrl, item.endpoint)
    ?? serviceWebsite(item.serverInfo?.websiteUrl, item.endpoint)
    ?? endpointWebsiteOrigin(item.endpoint);
  return href ? <Link href={href} target="_blank" rel="noopener noreferrer" underline="hover"
    aria-label={`Open ${item.name} website (opens in a new tab)`}
    sx={{display:"inline-flex", alignItems:"center", gap:0.5, fontWeight:600}}>
    Open <OpenInNew sx={{fontSize:"1em"}} />
  </Link> : placeholder ? <Box component="span" aria-label="Website unavailable" color="text.secondary">—</Box> : null;
}
export function McpRow({
  item,
  busy,
  open,
  edit,
  refresh,
  remove,
}: {
  item: McpConnection;
  busy: boolean;
  open: () => void;
  edit: () => void;
  refresh: () => void;
  remove: () => void;
}) {
  const Plug = mcpPluginStyle.icon;
  return (
    <TableRow>
      <TableCell component="th" scope="row">
        <Button
          onClick={open}
          sx={{ textAlign: "left", overflowWrap: "anywhere" }}
        >
          {item.name}
        </Button>
      </TableCell>
      <TableCell>
        <Chip
          size="small"
          label="MCP Plugin"
          icon={<Plug fontSize="small" />}
          sx={{
            color: mcpPluginStyle.color,
            bgcolor: mcpPluginStyle.background,
            "& .MuiChip-icon": { color: mcpPluginStyle.color },
          }}
        />
      </TableCell>
      <TableCell>
        <Typography
          component="span"
          variant="inherit"
          sx={toolDescriptionStyle}
        >
          {item.description}
        </Typography>
      </TableCell>
      <TableCell align="right"><Box component="span" sx={{display:{xs:"inline",sm:"none"}}}>Tools </Box>{item.toolCount}</TableCell>
      <TableCell><Box component="span" sx={{display:{xs:"inline",sm:"none"}}}>Website </Box><WebsiteLink item={item} placeholder/></TableCell>
      <TableCell align="right">
        <Stack direction="row" justifyContent="flex-end">
          <Tooltip title="Refresh catalog">
            <span>
              <IconButton
                size="small"
                disabled={busy || item.deletionPending || item.endpointConflict}
                aria-label={"Refresh " + item.name}
                onClick={refresh}
              >
                {busy ? (
                  <CircularProgress size={18} />
                ) : (
                  <Refresh fontSize="small" />
                )}
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Connection settings">
            <span>
              <IconButton
                size="small"
                disabled={busy || item.deletionPending}
                aria-label={"Settings for " + item.name}
                onClick={edit}
              >
                <Settings fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Delete connection">
            <IconButton
              size="small"
              color="error"
              aria-label={"Delete " + item.name}
              onClick={remove}
            >
              <DeleteOutline fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </TableCell>
    </TableRow>
  );
}

export function McpParameterValue({
  label,
  outlined = false,
  secret,
  value,
  change,
  reveal,
  onError,
}: {
  label: string;
  outlined?: boolean;
  secret: boolean;
  value: string;
  change: (value: string) => void;
  reveal?: () => Promise<string>;
  onError: (message: string) => void;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const input = {
    type: secret && shown === null ? "password" : "text",
    autoComplete: "off",
    placeholder: secret && reveal ? "••••••••" : undefined,
    value: shown ?? value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (shown !== null) setShown(e.target.value);
      change(e.target.value);
    },
  };
  const toggle = secret && (
    <IconButton
      size="small"
      disabled={loading}
      aria-label={(shown === null ? "Show " : "Hide ") + label}
      onClick={async () => {
        if (shown !== null) {
          setShown(null);
          return;
        }
        setLoading(true);
        try {
          setShown(value || (reveal ? await reveal() : ""));
        } catch (e) {
          onError(e instanceof Error ? e.message : "Could not show the saved value.");
        } finally {
          setLoading(false);
        }
      }}
    >
      {shown === null ? (
        <Visibility fontSize="small" />
      ) : (
        <VisibilityOff fontSize="small" />
      )}
    </IconButton>
  );
  if (outlined) return (
    <TextField {...input} fullWidth variant="outlined" label={label}
      slotProps={{
        inputLabel: {shrink: true},
        input: {endAdornment: <InputAdornment position="end">{toggle}</InputAdornment>},
      }}
    />
  );
  return (
    <Stack direction="row" alignItems="center">
      <InputBase {...input} fullWidth sx={{px:1}} inputProps={{"aria-label":label}} />
      {toggle}
    </Stack>
  );
}
type SettingsRow = ApiParameter & { secret?: boolean };
export function oauthDiscoveryOutcome(current: McpConnection, previousSuccess: number | null, previousError: string | null) {
  if (current.oauth?.status === "pending") return "pending";
  if (current.oauth?.status !== "ready") return "authorization-failed";
  if (current.lastSuccess !== null && current.lastSuccess !== previousSuccess && !current.error && !current.stale) return "complete";
  if (current.error && current.error !== previousError) return "discovery-failed";
  return "pending";
}
export function McpSettings({
  connections,
  initial,
  prefill,
  back,
  close,
  saved,
  refresh,
}: {
  connections: readonly McpConnection[];
  initial?: McpConnection;
  prefill?: RegistryDraft;
  back?: () => void;
  close: () => void;
  saved: (value: McpConnection) => void;
  refresh: (id: string) => Promise<void>;
}) {
  const defaults = initial ?? prefill;
  const [name, setName] = useState(defaults?.name ?? ""),
    [description, setDescription] = useState(defaults?.description ?? "");
  const [endpoint, setEndpoint] = useState(initial ? editableEndpoint(initial.endpoint, initial.auth) : prefill?.endpoint ?? ""),
    [transport, setTransport] = useState<McpConfig["transport"]>(
      defaults?.transport ?? "streamable-http",
    );
  const [type, setType] = useState<McpAuth["type"] | "choose">(
    initial?.auth.type ?? (prefill ? (prefill.authMethods?.length === 1 ? prefill.authMethods[0] : "choose") : "none"),
  );
  const [persisted, setPersisted] = useState(initial);
  const [authorization, setAuthorization] = useState<{url?:string; previousSuccess: number | null; previousError: string | null}>();
  const [clientId, setClientId] = useState("");
  const [issuer, setIssuer] = useState("");
  useEffect(() => {
    if (!authorization || !persisted) return;
    return observeMcpSnapshot<McpCatalog>("/" + persisted.connectionId, catalog => {
      const current = catalog.connection;
      const outcome = oauthDiscoveryOutcome(current, authorization.previousSuccess, authorization.previousError);
      if (current.oauth?.status === "pending") return;
      setPersisted(current);
      saved(current);
      if (outcome === "authorization-failed") {
        setAuthorization(undefined);
        setError("Authorization did not complete. Please try again.");
        return;
      }
      if (outcome === "complete") {
        setAuthorization(undefined);
        close();
      } else if (outcome === "discovery-failed") {
        setAuthorization(undefined);
        setError("Authorization succeeded, but tool discovery failed. Please retry.");
      }
    }, e => setError(e.message));
  }, [authorization,persisted,saved,close]);
  const savedRows = parameterRows(persisted?.auth ?? { type: "none" });
  const [rows, setRows] = useState<SettingsRow[]>(() =>
    savedRows.map((row) => ({
      ...row,
      id: crypto.randomUUID(),
      value: row.value ?? "",
    })),
  );
  const [token, setToken] = useState(""),
    [phase, setPhase] = useState(""),
    [error, setError] = useState("");
  const [editingMode, setEditingMode] = useState(false);
  const isTable = type === "headers" || type === "query";
  const privateRow = (r: SettingsRow) =>
    r.secret !== false || sensitiveParameter(r.key);
  const proposed: McpAuth = isTable
    ? {
        type,
        rows: rows.map((r) => ({
          key: r.key,
          enabled: r.enabled,
          secret: privateRow(r),
          ...(!privateRow(r) && { value: r.value }),
        })),
      }
    : { type: type === "choose" ? "none" : type };
  const auth =
    persisted &&
    type === persisted.auth.type &&
    JSON.stringify(parameterRows(proposed)) === JSON.stringify(savedRows)
      ? persisted.auth
      : proposed;
  const baseEndpoint = normalizedMcpEndpoint(endpoint);
  const identity = baseEndpoint && normalizedMcpEndpoint(parameterEndpoint(baseEndpoint, auth) ?? "");
  const [websiteEdit, setWebsiteEdit] = useState<string>();
  const originalEndpoint = initial?.endpoint ?? prefill?.endpoint;
  const sameService = !!identity && identity === normalizedMcpEndpoint(originalEndpoint ?? "");
  const website = websiteEdit ?? (sameService ? defaults?.websiteUrl ?? "" : "");
  const websiteUrl = serviceWebsite(website.trim(), identity ?? "");
  const registryVersion = sameService ? prefill?.registryVersion : undefined;
  const duplicate =
    !!identity &&
    connections.some(
      (c) =>
        c.connectionId !== persisted?.connectionId &&
        normalizedMcpEndpoint(c.endpoint) === identity,
    );
  const endpointError = duplicate
    ? "This endpoint already belongs to another MCP connection."
    : endpoint.trim() && !identity
      ? "Enter an HTTP or HTTPS endpoint without embedded credentials."
      : "";
  const sameDestination =
    persisted &&
    normalizedMcpEndpoint(persisted.endpoint) === identity &&
    persisted.transport === transport &&
    persisted.auth.type === type;
  const retained = (key: string) =>
    !!sameDestination &&
    savedRows.some((row) => row.key === key && row.secret);
  const reveal = (key: string) =>
    retained(key) && persisted
      ? async () =>
          (
            await mcpRequest<{ value: string }>(
              "/" + persisted.connectionId + "/reveal",
              "POST",
              { revision: persisted.revision, key },
            )
          ).value
      : undefined;
  const values =
    type === "bearer"
      ? [token || (retained("Authorization") ? null : "")]
      : isTable
        ? rows
            .filter(privateRow)
            .map((r) => r.value || (retained(r.key) ? null : ""))
        : [];
  const keep =
    persisted &&
    sameDestination &&
    JSON.stringify(persisted.auth) === JSON.stringify(auth) &&
    values.every((v) => v === null);
  const valid =
    type !== "choose" &&
    !!name.trim() &&
    !!identity &&
    !endpointError && (!website.trim() || !!websiteUrl) &&
    values.every((v) => v === null || !!v.trim()) &&
    (!isTable ||
      (rows.every((r) => !!r.key.trim()) &&
        new Set(
          rows.map((r) => (type === "headers" ? r.key.toLowerCase() : r.key)),
        ).size === rows.length));
  const submitting = useRef(false);
  const draft = useMemo(() => ({name, description, website, transport, endpoint, type, rows, token}),
    [name, description, website, transport, endpoint, type, rows, token]);
  const savedDraft = useRef<typeof draft | null>(null);
  async function submit(connect: boolean, authorize = false) {
    if (!valid || submitting.current) return;
    submitting.current = true;
    setError("");
    try {
      let connection = persisted;
      if (!connection || (savedDraft.current !== draft && !(authorize && initial && savedDraft.current === null &&
          name === initial.name && description === initial.description && website === (initial.websiteUrl ?? "") && sameDestination && keep))) {
        setPhase("Saving…");
        connection = await mcpRequest<McpConnection>(
          persisted ? "/" + persisted.connectionId : "",
          persisted ? "PUT" : "POST",
          {
            name, description, transport, endpoint, auth,
            ...(websiteUrl || initial?.websiteUrl ? {websiteUrl:websiteUrl ?? null} : {}),
            ...(registryVersion && {registryVersion}),
            ...(persisted ? {revision: persisted.revision} : {}),
            ...(!keep && values.length ? {secretValues: values} : {}),
          },
        );
        setPersisted(connection);
        savedDraft.current = draft;
        saved(connection);
      }
      if (authorize) {
        setPhase("Discovering authorization server…");
        const started = await mcpRequest<{authorizationUrl?:string}>("/" + connection.connectionId + "/oauth/start","POST",
          {revision:connection.revision,...(clientId && {clientId,issuer})});
        setAuthorization({url:started.authorizationUrl, previousSuccess:connection.lastSuccess, previousError:connection.error});
        return;
      }
      if (connect) {
        setPhase("Connecting and discovering tools…");
        await refresh(connection.connectionId);
      }
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not connect. Please retry.");
    } finally {
      submitting.current = false;
      setPhase("");
    }
  }
  async function leave(done: () => void) {
    if (submitting.current) return;
    if (authorization && persisted) {
      submitting.current = true;
      setPhase("Cancelling authorization…");
      try { await mcpRequest("/" + persisted.connectionId + "/oauth/cancel","POST",{revision:persisted.revision}); }
      catch { setError("Could not cancel authorization. Try again."); return; }
      finally { submitting.current = false; setPhase(""); }
    }
    done();
  }
  async function disconnect() {
    if (!persisted || submitting.current) return;
    submitting.current = true;
    setPhase("Disconnecting…");
    try {
      const current = await mcpRequest<McpConnection>("/" + persisted.connectionId + "/oauth/disconnect","POST",{revision:persisted.revision});
      setAuthorization(undefined); setPersisted(current); saved(current); setError("");
    } catch { setError("Could not disconnect. Try again."); }
    finally { submitting.current = false; setPhase(""); }
  }
  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={() => {
        void leave(close);
      }}
      aria-labelledby="mcp-settings-title"
    >
      <DialogTitle id="mcp-settings-title">
        {initial ? "MCP Plugin settings" : "Add MCP Plugin"}
      </DialogTitle>
      <DialogContent dividers>
        <Stack
          spacing={2}
          component="fieldset"
          disabled={!!phase || !!authorization}
          sx={{ border: 0, p: 0, m: 0, minWidth: 0 }}
        >
          <TextField
            required
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <TextField
            multiline
            label="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <TextField label="Website (optional)" type="url" value={website}
            onChange={e => setWebsiteEdit(e.target.value)}
            error={!!website.trim() && !websiteUrl}
            helperText={website.trim() && !websiteUrl ? "Enter a service website URL without credentials." : undefined} />
          <TextField
            select
            label="Transport"
            value={transport}
            onChange={(e) =>
              setTransport(e.target.value as McpConfig["transport"])
            }
          >
            <MenuItem value="streamable-http">Streamable HTTP</MenuItem>
            <MenuItem value="sse">Legacy HTTP + SSE</MenuItem>
          </TextField>
          <TextField
            required
            label="Endpoint"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            error={!!endpointError}
            helperText={
              endpointError ||
              "Use HTTPS or a local development HTTP address. Enter query credentials below."
            }
          />
          <TextField
            select
            label="Authentication"
            value={type}
            onChange={(e) => {
              const next = e.target.value as McpAuth["type"];
              setType(next);
              setToken("");
              setRows(
                next === persisted?.auth.type
                  ? savedRows.map((r) => ({
                      ...r,
                      id: crypto.randomUUID(),
                      value: r.value ?? "",
                    }))
                  : [],
              );
            }}
          >
            {prefill && <MenuItem value="choose" disabled>Choose authentication</MenuItem>}
            <MenuItem value="none">None</MenuItem>
            <MenuItem value="bearer">Bearer Token</MenuItem>
            <MenuItem value="oauth2">OAuth 2.0</MenuItem>
            <MenuItem value="query">Query Parameter</MenuItem>
            <MenuItem value="headers">Custom Headers</MenuItem>
          </TextField>
          {prefill?.authMethods && <Typography variant="caption">Registry-declared methods: {prefill.authMethods.map(method => method === "bearer" ? "Bearer Token" : "Custom Headers").join(", ")}</Typography>}
          {type === "oauth2" && <Stack spacing={1}>
            <Typography variant="body2" role="status">{authorization ? "Waiting for browser authorization" : oauthStatus(persisted)}</Typography>
            <details><summary>Pre-registered public client</summary>
              <Stack spacing={1} sx={{mt:1}}>
                <TextField size="small" label="Client ID" value={clientId} onChange={e=>setClientId(e.target.value)} />
                <TextField size="small" label="Authorization server issuer" value={issuer} onChange={e=>setIssuer(e.target.value)} />
                <Typography variant="caption">Redirect URI: {typeof location !== "undefined" && location.origin}/api/mcp-connections/oauth/callback</Typography>
              </Stack>
            </details>
          </Stack>}
          {type === "bearer" && (
            <McpParameterValue
              key={String(!!sameDestination)}
              outlined
              label="Bearer Token"
              secret
              value={token}
              change={setToken}
              reveal={reveal("Authorization")}
              onError={setError}
            />
          )}
          {isTable && (
            <ParameterEditor
              label={type === "query" ? "Query Parameters" : "Custom Headers"}
              parameters={rows}
              maxRows={16}
              validate={() => undefined}
              onChange={setRows}
              renderValue={(row, update) => {
                const secret = privateRow(row);
                return (
                  <McpParameterValue
                    key={JSON.stringify([row.key, !!sameDestination, secret])}
                    label={row.key || "Parameter value"}
                    secret={secret}
                    value={row.value}
                    change={(value) => update({ value })}
                    reveal={secret ? reveal(row.key) : undefined}
                    onError={setError}
                  />
                );
              }}
            />
          )}
          {initial && <Button variant="outlined" onClick={() => setEditingMode(true)}>Configure execution mode</Button>}
          {initial && editingMode && <McpExecutionMode id={initial.connectionId} name={initial.name} close={() => setEditingMode(false)} />}

        </Stack>
      </DialogContent>
      {authorization?.url && <Button component="a" href={authorization.url} target="_blank" rel="noopener noreferrer">Continue in browser</Button>}
      {error && <Alert severity="error" sx={{mx:3, mt:1}}>{error}</Alert>}
      {phase && <Stack role="status" direction="row" alignItems="center" spacing={1} sx={{mx:3, mt:1}}>
        <CircularProgress size={16}/><Typography variant="body2">{phase}</Typography>
      </Stack>}
      <DialogActions>
        {back && <Button startIcon={<ArrowBack />} disabled={!!phase} onClick={()=>void leave(back)} sx={{ mr: "auto" }}>
          Back
        </Button>}
        <Button disabled={!!phase} onClick={()=>void leave(close)}>
          Cancel
        </Button>
        {initial && (
          <Button
            disabled={!valid || !!phase || !!authorization}
            onClick={() => void submit(false)}
          >
            Save settings
          </Button>
        )}
        {type === "oauth2" && persisted?.oauth && persisted.oauth.status !== "disconnected" && !authorization &&
          <Button disabled={!!phase} onClick={()=>void disconnect()}>Disconnect</Button>}
        <Button
          variant="contained"
          disabled={!valid || !!phase || !!authorization}
          onClick={() => void submit(true, type === "oauth2")}
        >
          {type === "oauth2" ? (persisted?.oauth?.status === "ready" ? "Reauthorize" : "Authorize") : "Connect"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function CatalogContents({
  catalog,
  onRemove,
  onWatch,
  watchBusy,
}: {
  catalog: McpCatalog;
  onWatch?: (tool: McpTool) => void;
  watchBusy?: boolean;
  onRemove?: (tool: McpTool) => void;
}) {
  const [selected, setSelected] = useState("");
  const tool =
    catalog.tools.find((t) => t.toolId === selected) ?? catalog.tools[0];
  const { description, inputSchema, outputSchema, name, ...metadata } =
    tool?.document ?? {};
  return (
    <>
      {tool ? (
        <Box
          sx={{
            display: "grid",
            flex: "1 1 0",
            minHeight: 0,
            minWidth: 0,
            gap: { xs: 1, sm: 2 },
            gridTemplateColumns: {xs:"minmax(0,1fr)",sm:"minmax(0,3fr) minmax(0,7fr)"},
            gridTemplateRows: {xs:"minmax(52px, 26%) minmax(0,1fr)",sm:"minmax(0,1fr)"},
          }}
        >
          <List
            component="nav"
            aria-label="Discovered tools"
            sx={{
              minWidth: 0,
              minHeight: 0,
              scrollbarGutter: "stable",
              overflow: "auto",
            }}
          >
            {catalog.tools.map((t) => (
              <ListItemButton
                key={t.toolId}
                sx={{"&.Mui-selected":{color:"primary.main"}}}
                selected={tool.toolId === t.toolId}
                aria-current={tool.toolId === t.toolId || undefined}
                onClick={() => setSelected(t.toolId)}
              >
                <ListItemText
                  primary={t.originalName}
                  sx={{ overflowWrap: "anywhere" }}
                />
              </ListItemButton>
            ))}
          </List>
          <Paper
            key={tool.toolId}
            component="section"
            aria-label="Selected tool details"
            tabIndex={0}
            variant="outlined"
            sx={{
              p: { xs: 1, sm: 2 },
              minHeight: 0,
              minWidth: 0,
              overflow: "auto",
              scrollbarGutter: "stable",
              overflowWrap: "anywhere",
              "& pre": {bgcolor:"action.selected"},
            }}
          >
            <Stack spacing={1}>
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
              >
                <Typography variant="h6">{tool.originalName}</Typography>
                {onRemove && (
                  <Tooltip title="Remove local tool">
                    <IconButton
                      aria-label={"Remove " + tool.originalName}
                      size="small"
                      onClick={() => onRemove(tool)}
                    >
                      <DeleteOutline fontSize="small" />
                    </IconButton>
                  </Tooltip>
                )}
              </Stack>
              <AsyncEvents connection={catalog.connection} tool={tool} />
              {onWatch && (
                <FormControlLabel
                  sx={{alignSelf:"flex-start"}}
                  label="Automatic Resource Watching"
                  control={<Switch size="small" checked={tool.watchAttachedChats === true}
                    disabled={watchBusy || tool.watchAttachedChats === undefined}
                    onChange={() => onWatch(tool)} />}
                />
              )}
              {description && <Typography>{description}</Typography>}
              <Typography variant="subtitle2">Input JSON Schema</Typography>
              <JsonView value={inputSchema} />
              {outputSchema != null && (
                <>
                  <Typography variant="subtitle2">
                    Output JSON Schema
                  </Typography>
                  <JsonView value={outputSchema} />
                </>
              )}
              {!!Object.keys(metadata).length && (
                <>
                  <Typography variant="subtitle2">
                    Additional metadata
                  </Typography>
                  <JsonView value={metadata} />
                </>
              )}
            </Stack>
          </Paper>
        </Box>
      ) : (
        <Typography>No discovered tools.</Typography>
      )}
    </>
  );
}
export function McpDetails({
  item,
  onChange,
  close,
}: {
  item: McpConnection;
  onChange?: (item: McpConnection) => void;
  close: () => void;
}) {
  const [removing, setRemoving] = useState<McpTool>();
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [catalog, setCatalog] = useState<McpCatalog>(),
    [error, setError] = useState(""),
    [loadError, setLoadError] = useState("");
  useEffect(() => {
    if (busy) return;
    return observeMcpSnapshot<McpCatalog>("/" + item.connectionId, value => {
      setCatalog(value);
      setLoadError("");
    }, e => setLoadError(e.message));
  }, [item.connectionId, busy]);
  const connection = catalog?.connection ?? item;
  return (
    <Dialog
      open
      onClose={close}
      maxWidth={false}
      slotProps={{
        paper: {
          sx: {
            width: {xs:"calc(100vw - 16px)", sm:"90vw"},
            height: {xs:"calc(100dvh - 24px)",sm:"85dvh"},
            maxHeight:"calc(100dvh - 16px)",
            maxWidth: 1440,
            m: 0,
            overflow: "hidden",
          },
        },
      }}
      aria-labelledby="mcp-catalog-title"
    >
      <Box
        component="header"
        sx={{
          flexShrink: 0,
          px: { xs: 2, sm: 3 },
          py: 1.5,
          maxHeight: "35%",
          overflow: "auto",
          overflowWrap: "anywhere",
        }}
      >
        <Stack direction="row" alignItems="baseline" gap={1.5} flexWrap="wrap">
          <DialogTitle id="mcp-catalog-title" sx={{p:0, fontWeight:700}}>{connection.name}</DialogTitle>
          <WebsiteLink item={connection}/>
        </Stack>
        <Typography variant="body2" sx={{whiteSpace:"pre-wrap", mt:0.25}}>{connection.description}</Typography>
      </Box>
      <DialogContent
        dividers
        sx={{
          flex: "1 1 0",
          minHeight: 0,
          overflow: "hidden",
          p: { xs: 1.5, sm: 2 },
          display: "flex", flexDirection: "column", gap: 1,
        }}
      >
        <Typography component="h3" variant="h6" sx={{fontWeight:700}}>Tools ({catalog?.tools.length ?? connection.toolCount})</Typography>
        {(error || loadError) && <Alert severity="error">{error || loadError}</Alert>}
        {catalog ? (
          <CatalogContents
            catalog={catalog}
            watchBusy={busy}
            onWatch={async (tool) => {
              setBusy(true);
              setError("");
              try {
                const next = await mcpRequest<McpCatalog>(
                  `/${connection.connectionId}/tools/${tool.toolId}/watch-policy`,
                  "PUT",
                  {
                    revision: connection.revision,
                    enabled: !tool.watchAttachedChats,
                  },
                );
                setCatalog(next);
                onChange?.(next.connection);
              } catch (e) {
                setError(
                  e instanceof Error
                    ? e.message
                    : "Could not change automatic watching.",
                );
              } finally {
                setBusy(false);
              }
            }}
            onRemove={(tool) => {
              setRemoveError("");
              setRemoving(tool);
            }}
          />
        ) : !loadError && <CircularProgress aria-label="Loading catalog" />}
      </DialogContent>
      <DialogActions sx={{px:2, justifyContent:"space-between", gap:1}}>
        <Typography variant="body2" color="text.secondary">
          {connectionStatus(connection)}
          {connection.resourceError && " · Resource discovery failed"}
          {" · "}{connection.auth.type === "oauth2"
            ? `OAuth 2.0 · ${connection.oauth ? oauthStatus(connection) : "Status unavailable"}`
            : {none:"No authentication", bearer:"Bearer token configured", query:"Query parameters configured", headers:"Custom headers configured"}[connection.auth.type]}
        </Typography>
        <Button onClick={close}>Close</Button>
      </DialogActions>
      {removing && (
        <Dialog
          open
          onClose={() => {
            if (!busy) setRemoving(undefined);
          }}
          aria-labelledby="remove-local-tool"
        >
          <DialogTitle id="remove-local-tool">
            Remove {removing.originalName}?
          </DialogTitle>
          <DialogContent>
            <Typography>
              This removes the local tool and stops its automatic watches in
              every chat. Future catalog refreshes will keep it removed.
            </Typography>
            {removeError && <Alert severity="error">{removeError}</Alert>}
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={() => setRemoving(undefined)}>
              Cancel
            </Button>
            <Button
              color="error"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const next = await mcpRequest<McpCatalog>(
                    `/${connection.connectionId}/tools/${removing.toolId}`,
                    "DELETE",
                    { revision: connection.revision },
                  );
                  setCatalog(next);
                  onChange?.(next.connection);
                  setRemoving(undefined);
                } catch (e) {
                  setRemoveError(
                    e instanceof Error
                      ? e.message
                      : "Could not remove the local tool.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              Remove
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </Dialog>
  );
}
