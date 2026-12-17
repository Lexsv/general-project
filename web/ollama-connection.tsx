import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import { ollamaOrigin, ollamaRoute, type OllamaConnection } from "../shared/ollama-protocol";

type Model = { id: string; tools: boolean };
const headers = { "X-Day18-UI": "ollama", "Content-Type": "application/json" };

export function canSaveOllama(data: OllamaConnection, key: string) {
  const origin = ollamaOrigin(data.baseUrl);
  return !!origin && !!data.name.trim() &&
    Number.isInteger(data.timeoutMs) && data.timeoutMs >= 1000 && data.timeoutMs <= 300000 &&
    (data.authentication === "network" || (origin.startsWith("https://") && (data.hasCredential || !!key)));
}

export function OllamaSettings({
  data,
  models,
  busy,
  change,
}: {
  data: OllamaConnection;
  models: Model[];
  busy: boolean;
  change: (patch: Partial<OllamaConnection>) => void;
}) {
  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      <Stack spacing={2} direction={{ xs: "column", sm: "row" }}>
        <TextField
          fullWidth
          required
          label="Provider name"
          value={data.name}
          disabled={busy}
          onChange={(e) => change({ name: e.target.value.slice(0, 64) })}
        />
        <TextField
          fullWidth
          label="Provider type"
          value="Ollama"
          slotProps={{ input: { readOnly: true } }}
        />
      </Stack>
      <TextField
        required
        label="API base URL"
        value={data.baseUrl}
        disabled={busy}
        helperText="Use an operator-approved private origin. Keep credentials out of this URL."
        onChange={(e) => change({ baseUrl: e.target.value })}
      />
      <TextField
        select
        label="Authentication"
        disabled={busy}
        value={data.authentication}
        onChange={(e) =>
          change({
            authentication: e.target
              .value as OllamaConnection["authentication"],
          })
        }
      >
        <MenuItem value="network">Private network / Tailscale</MenuItem>
        <MenuItem value="bearer">HTTPS proxy · Bearer</MenuItem>
      </TextField>
      <TextField
        select
        label="Preferred model"
        disabled={busy || !models.length}
        value={data.model}
        helperText="Optional. Test the connection to select a model. Saving the URL keeps existing AI Configuration assignments."
        onChange={(e) => change({ model: e.target.value })}
      >
        <MenuItem value="">
          No preferred model
        </MenuItem>
        {data.model && !models.some((m) => m.id === data.model) && (
          <MenuItem disabled value={data.model}>
            {data.model} · Unverified
          </MenuItem>
        )}
        {models.map((m) => (
          <MenuItem key={m.id} value={m.id}>
            {m.id}
            {m.tools ? " · Tools" : ""}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        type="number"
        label="Request timeout (seconds)"
        value={data.timeoutMs / 1000 || ""}
        disabled={busy}
        slotProps={{ htmlInput: { min: 1, max: 300 } }}
        onChange={(e) => change({ timeoutMs: Number(e.target.value) * 1000 })}
      />
      <FormControlLabel
        control={
          <Switch
            checked={data.enabled}
            disabled={busy}
            onChange={(e) => change({ enabled: e.target.checked })}
          />
        }
        label="Enabled"
      />
    </Stack>
  );
}

export function OllamaConnectionDialog({
  close,
  saved,
  requestedModel,
}: {
  close: () => void;
  saved: () => Promise<void>;
  requestedModel?: string;
}) {
  const [data, setData] = useState<OllamaConnection>();
  const [key, setKey] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    void fetch(ollamaRoute + "/config", {
      headers,
      redirect: "error",
      signal: abort.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const config = await response.json();
        if (!abort.signal.aborted)
          setData({ ...config, model: requestedModel || config.model });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setError("Ollama settings unavailable. Reopen to retry.");
      });
    return () => abort.abort();
  }, [requestedModel]);
  function change(patch: Partial<OllamaConnection>) {
    if (!data) return;
    const changedOrigin = patch.baseUrl !== undefined;
    if (changedOrigin || patch.authentication !== undefined) {
      setKey("");
      setModels([]);
      patch.hasCredential = false;
      if (changedOrigin) patch.model = "";
    }
    setError("");
    setNotice("");
    setData({ ...data, ...patch });
  }
  async function submit(save: boolean) {
    const signal = controller.current?.signal;
    if (!data || busy || !signal) return;
    setBusy(true);
    setError("");
    setNotice("");
    const { hasCredential: _, ...config } = data;
    try {
      const result = await fetch(ollamaRoute + (save ? "/config" : "/test"), {
        method: save ? "PUT" : "POST",
        headers,
        signal,
        redirect: "error",
        body: JSON.stringify({ ...config, ...(key ? { key } : {}) }),
      });
      const body = await result.json();
      if (signal.aborted) return;
      if (!result.ok) {
        setError(body.error || "Ollama connection failed.");
        setModels([]);
        return;
      }
      if (save) {
        setKey("");
        await saved();
        if (body.warning) {
          setError(body.warning);
          setData({
            ...config,
            revision: body.revision,
            hasCredential: body.hasCredential,
          });
        } else close();
      } else {
        setModels(body.models);
        setNotice(
          body.models.length
            ? "Connected. Select an installed model."
            : "Connected. No compatible local chat models found.",
        );
      }
    } catch {
      if (!signal.aborted)
        setError("Could not reach the application. Retry the connection.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <Dialog open onClose={busy ? undefined : close} fullWidth maxWidth="sm">
      <DialogTitle>
        {data?.revision === 0 ? "Add Ollama connection" : "Ollama settings"}
      </DialogTitle>
      <DialogContent>
        {data ? (
          <>
            <OllamaSettings
              data={data}
              models={models}
              busy={busy}
              change={change}
            />
            {data.hasCredential && (
              <Button
                color="error"
                disabled={busy}
                onClick={() => {
                  change({ enabled: false, authentication: "network" });
                  setNotice(
                    "Save to disable Ollama and remove the saved proxy credential.",
                  );
                }}
              >
                Remove proxy credential
              </Button>
            )}
            {data.authentication === "bearer" && (
              <TextField
                fullWidth
                type="password"
                label="Proxy credential"
                autoComplete="new-password"
                disabled={busy}
                value={key}
                helperText={
                  data.hasCredential
                    ? "Leave blank to keep the saved credential."
                    : "Stored on the backend after verification."
                }
                onChange={(e) => {
                  setKey(e.target.value);
                  setModels([]);
                  setNotice("");
                }}
              />
            )}
          </>
        ) : (
          !error && <Typography>Loading settings…</Typography>
        )}
        {notice && <Alert severity="info">{notice}</Alert>}
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={close}>
          Cancel
        </Button>
        <Button disabled={!data || busy} onClick={() => void submit(false)}>
          Test connection
        </Button>
        <Button
          variant="contained"
          disabled={!data || busy || !canSaveOllama(data, key)}
          onClick={() => void submit(true)}
        >
          {busy ? "Checking…" : "Save"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
