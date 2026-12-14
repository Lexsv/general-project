import {CatalogModelField} from "./model-field";
import { CredentialFeedback, CredentialIndicator, credentialStatusFromText } from "./credential-indicator";
import { revealSavedKey, savedProviders, type SavedCredentialStatus } from "./saved-credentials";
import { useEffect, useRef, useState } from "react";
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, InputAdornment, Stack, TextField, Typography } from "@mui/material";
import Close from "@mui/icons-material/Close";
import ExpandMore from "@mui/icons-material/ExpandMore";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import Visibility from "@mui/icons-material/Visibility";
import VisibilityOff from "@mui/icons-material/VisibilityOff";
import { ModelParametersEditor } from "./model-parameters-editor";
import { modelParameterDefinitions, modelParameterRowsProblem } from "../shared/model-parameters";
import type { ApiParameter } from "../shared/api-parameters";
import type { ProviderRegistry } from "../shared/provider-registry";
import { validateEndpoint, consoleConfiguredEndpoint, type BuiltinEndpointId } from "../shared/provider-endpoints";

export type ProviderDraft = { id: string; name: string; endpoint: string; key: string; model: string; models: string[]; parameters: ApiParameter[]; builtin: boolean };

export function ProviderConfigurationDialog({ registry, draft, onChange, onClose, onSave, onDelete, onVerify, status, onDiscover, isVerifying = false, hasSavedKey = false, credentialStatus }: {
  registry: ProviderRegistry;
  draft: ProviderDraft; onChange: (draft: ProviderDraft) => void; onClose: () => void; onSave: () => void;
  onDelete?: () => void; onVerify?: () => void; status: string; onDiscover?: () => void; isVerifying?: boolean; hasSavedKey?: boolean; credentialStatus?: SavedCredentialStatus;
}) {
  const [showDraft, setShowDraft] = useState(false);
  const [savedValue, setSavedValue] = useState("");
  const [revealError, setRevealError] = useState(false);
  const [loadingKey, setLoadingKey] = useState(false);
  const request = useRef<AbortController | null>(null);
  const savedProvider = savedProviders.find(id => draft.builtin && id === draft.id);
  const visible = draft.key ? showDraft : hasSavedKey && !!savedValue;
  useEffect(() => () => request.current?.abort(), []);
  const hideKey = () => {
    request.current?.abort();
    request.current = null;
    setSavedValue("");
    setShowDraft(false);
    setLoadingKey(false);
    setRevealError(false);
  };
  const toggleKey = async () => {
    if (visible || request.current) { hideKey(); return; }
    if (draft.key) { setShowDraft(true); return; }
    if (!savedProvider || !hasSavedKey) return;
    const controller = new AbortController();
    request.current = controller;
    setLoadingKey(true);
    setRevealError(false);
    try {
      const key = await revealSavedKey(savedProvider, controller.signal);
      if (!controller.signal.aborted) setSavedValue(key);
    } catch {
      if (!controller.signal.aborted) setRevealError(true);
    } finally {
      if (!controller.signal.aborted) { request.current = null; setLoadingKey(false); }
    }
  };
  const [modelInput, setModelInput] = useState("");
  let validEndpoint = false;
  try { const url = new URL(draft.endpoint); validEndpoint = url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash; } catch { /* Invalid URL. */ }
  let endpointError: string | undefined;
  try { endpointError = draft.builtin ? validateEndpoint(draft.id as BuiltinEndpointId, draft.id === "opencode-console" ? consoleConfiguredEndpoint(draft.endpoint) : draft.endpoint) : undefined; }
  catch { endpointError = "Use a valid HTTPS base URL with the path /inference."; }
  if (endpointError) validEndpoint = false;
  const error = modelParameterRowsProblem(modelParameterDefinitions(registry.get(draft.id), draft.model), draft.parameters);
  const displayedStatus = isVerifying ? { saved: hasSavedKey, verification: 'checking' as const } : credentialStatus ?? credentialStatusFromText(status, hasSavedKey);

  return <Dialog open onClose={onClose} fullWidth maxWidth="md" scroll="paper" slotProps={{ paper: { sx: { borderRadius: "16px" } } }}>
    <DialogTitle sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontWeight: 700, gap: 2 }}>
      <Box component="span" sx={{ overflowWrap: "anywhere" }}>{draft.name || "Custom Provider"}</Box><IconButton aria-label="Close provider settings" onClick={onClose}><Close /></IconButton>
    </DialogTitle>
    <DialogContent><Stack spacing={2.5} sx={{ pt: 1 }}>
      <CatalogModelField required={draft.id!=="opencode-console"} value={draft.model} options={draft.models} onChange={model=>onChange({...draft,model})}/>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems="flex-start">
        <TextField fullWidth label="API Key" type={visible ? "text" : "password"} autoComplete="off"
          placeholder={hasSavedKey ? "••••••••" : undefined} value={visible && !draft.key ? savedValue : draft.key}
          onChange={e => { setRevealError(false); onChange({ ...draft, key: e.target.value }); }}
          error={revealError} helperText={revealError ? "Could not show the saved key. Try again." :
            savedProvider ? "Verify saves an accepted key. Console checks may use tokens." : "Stored in memory only."}
          slotProps={{ inputLabel: { shrink: true }, input: { readOnly: loadingKey || (!!savedValue && visible),
            endAdornment: <InputAdornment position="end"><IconButton
              disabled={isVerifying || (!draft.key && !(hasSavedKey && savedProvider))}
              aria-label={loadingKey ? "Cancel showing API key" : visible ? "Hide API key" : "Show API key"}
              aria-pressed={visible} onClick={toggleKey}>{visible || loadingKey ? <VisibilityOff /> : <Visibility />}</IconButton></InputAdornment>,
          } }} />
        <Button variant="contained" size="small" onClick={() => { hideKey(); onVerify?.(); }} disabled={!onVerify || (!draft.key.trim() && !hasSavedKey) || (!["opencode-console"].includes(draft.id) && !draft.model) || isVerifying} sx={{ flexShrink: 0 }}>Verify</Button>
      </Stack>
      <Stack direction={{ xs: "column", sm: "row" }} gap={1} justifyContent="space-between" alignItems={{ sm: "center" }}>
        <Box sx={{ minWidth: 0 }}><CredentialIndicator provider={draft.name} showProvider={false} status={displayedStatus} /></Box>
      </Stack>
      <CredentialFeedback status={displayedStatus} />
      {error && <Alert severity="error">Check the parameter templates in Advanced settings.</Alert>}
      <Accordion disableGutters elevation={0} sx={{ borderTop: 1, borderColor: "divider", "&:before": { display: "none" } }}>
        <AccordionSummary expandIcon={<ExpandMore />} aria-controls="provider-advanced-content" id="provider-advanced-heading" sx={{ px: 0 }}><SettingsOutlined sx={{ mr: 1.5 }} /><Typography fontWeight={700}>Advanced settings</Typography></AccordionSummary>
        <AccordionDetails sx={{ p: { xs: 1, sm: 2 }, border: 1, borderColor: "divider", borderRadius: 2 }}><Stack spacing={2}>
          <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
            <TextField fullWidth required label="Provider Name" value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} slotProps={{ input: { readOnly: draft.builtin } }} />
            <TextField fullWidth required label={draft.id === "opencode-console" ? "Base URL" : "Endpoint URL"} value={draft.endpoint} onChange={(e) => onChange({ ...draft, endpoint: e.target.value })} error={!!endpointError} helperText={endpointError ?? (draft.id === "gemini" ? "For future use; execution is unavailable." : "HTTPS URL without credentials, query, or fragment.")} />
          </Stack>
          {!draft.builtin && <Stack direction={{ xs: "column", sm: "row" }} spacing={1}><TextField size="small" fullWidth label="Model ID" value={modelInput} onChange={(e) => setModelInput(e.target.value)} /><Button disabled={!modelInput.trim() || draft.models.includes(modelInput.trim())} onClick={() => { const id = modelInput.trim(); onChange({ ...draft, model: id, models: [...draft.models, id] }); setModelInput(""); }}>Add Model</Button></Stack>}
          {draft.id !== "opencode-console" && onDiscover && <Box><Button onClick={onDiscover}>Discover capabilities</Button></Box>}
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="h6">Parameter templates</Typography>
            <Typography variant="body2">Templates are saved separately from agent and generation settings.</Typography>
            <ModelParametersEditor editingTemplate registry={registry} settings={{provider:draft.id,model:draft.model,parameters:draft.parameters}}
              onChange={draft.model ? ({ parameters }) => onChange({ ...draft, parameters }) : undefined} />
          </Box>
        </Stack></AccordionDetails>
      </Accordion>
    </Stack></DialogContent>
    <DialogActions sx={{ p: 2, justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}><Button color="error" onClick={() => { hideKey(); onDelete?.(); }} disabled={!onDelete}>Forget key</Button><Box><Button onClick={onClose}>Cancel</Button><Button variant="contained" onClick={onSave} disabled={!draft.name.trim() || !validEndpoint || !!error || (!draft.model && draft.parameters.length > 0) || isVerifying}>Save</Button></Box></DialogActions>
  </Dialog>;
}
