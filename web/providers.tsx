import { OllamaConnectionDialog } from "./ollama-connection";
import { catalogStatusText } from "../shared/model-catalog-storage";
import { providerSupportsPricing } from "../shared/active-providers";
import SpeedOutlined from "@mui/icons-material/SpeedOutlined";
import SellOutlined from "@mui/icons-material/SellOutlined";
import ViewInArOutlined from "@mui/icons-material/ViewInArOutlined";
import { WorkspaceTabs, WorkspaceTab } from "./workspace-navigation";
import { CredentialIndicator } from "./credential-indicator";
import { credentials, credentialLabel, savedProviders, uncheckedCredential, type SavedCredentialStatus, type SavedProvider } from "./saved-credentials";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List, ListItemButton, ListItemIcon, ListItemText, MenuItem, Paper, Stack, TextField, Tooltip, Typography } from "@mui/material";
import StorageOutlined from "@mui/icons-material/StorageOutlined";
import Refresh from "@mui/icons-material/Refresh";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import { ProviderModelTable, type ModelView } from "./provider-model-table";
import { ProviderConfigurationDialog, type ProviderDraft } from "./provider-configuration-dialog";
import { createProviderRegistry, type ProviderRegistry } from "../shared/provider-registry";

import type { Adapter } from "../shared/provider-contract";
import type { ApiParameter } from "../shared/api-parameters";
import { ModelParametersEditor } from "./model-parameters-editor";
import { modelParameterDefinitions, modelParameterRowsProblem } from "../shared/model-parameters";
import { switchTemplateModel } from "./provider-template-state";
import { DEFAULT_ENDPOINTS, consoleBaseEndpoint, consoleConfiguredEndpoint } from "../shared/provider-endpoints";
import { consoleVerificationPlan } from "../shared/opencode-console-verification";

type BuiltinId = "openai" | "opencode-console" | "gemini" | "ollama";
type CustomProvider = { id: string; name: string; endpoint: string; key: string; models: { id: string; parameters: ApiParameter[] }[] };
const LEGACY_STORAGE = "expert-lab:d5:custom-providers";
const STORAGE = "expert-lab:d5:custom-providers-v2";
function readProviders(): CustomProvider[] {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(STORAGE) || sessionStorage.getItem(LEGACY_STORAGE) || "[]");
    if (!Array.isArray(data)) return [];
    return data.filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && typeof p.endpoint === "string" && Array.isArray(p.models)).map((p) => ({ ...p, key: "" }));
  } catch { return []; }
}
function ProviderParameterSettings({ registry, provider, models, selectedModel, templates, onSave }: {
  registry: ProviderRegistry;
  provider: string;
  models: readonly string[];
  selectedModel: string;
  templates: Record<string, ApiParameter[]>;
  onSave: (model: string, rows: ApiParameter[]) => void;
}) {
  const [modelOverride, setModelOverride] = useState<string>();
  const [draftRows, setDraftRows] = useState<ApiParameter[] | null>(null);
  const model = modelOverride ?? selectedModel;
  const rows = draftRows ?? templates[model] ?? [];
  const options = model && !models.includes(model) ? [model, ...models] : models;
  const issue = modelParameterRowsProblem(modelParameterDefinitions(registry.get(provider), model), rows);

  return (
    <Stack spacing={1.5} sx={{ minWidth: 0 }}>
      <Typography variant="h6" component="h3">API Parameters</Typography>
      <TextField
        select
        label="Template model"
        value={model}
        disabled={!options.length || draftRows !== null}
        sx={{ maxWidth: 420 }}
        onChange={(event) => {
          setModelOverride(event.target.value);
        }}
      >
        <MenuItem value="" disabled>Select a model</MenuItem>
        {options.map((id) => <MenuItem key={id} value={id}>{id}</MenuItem>)}
      </TextField>
      <ModelParametersEditor editingTemplate registry={registry} settings={{ provider, model, parameters: rows }}
        onChange={model ? ({ parameters }) => setDraftRows(parameters) : undefined} />
      {model && (
        <>
          <Stack direction="row" spacing={1} justifyContent="flex-end">
            <Button disabled={!draftRows} onClick={() => setDraftRows(null)}>Cancel</Button>
            <Button variant="contained" disabled={!draftRows || !!issue} onClick={() => {
              onSave(model, rows);
              setDraftRows(null);
            }}>Save parameters</Button>
          </Stack>
        </>
      )}
    </Stack>
  );
}

export function Providers({ model, openAISettings: _oldOpenAISettings, openCodeSettings: _oldOpenCodeSettings, registry: suppliedRegistry, keys, onSaveBuiltin, adapter, onDiscovery }: {
  model: string; openAISettings?: ReactNode; openCodeSettings?: ReactNode; openAIKeyPresent?: boolean;
  registry?: ProviderRegistry; keys?: Partial<Record<BuiltinId, string>>; onSaveBuiltin?: (id: BuiltinId, key: string, model: string, verified: boolean) => void;
  adapter?: Adapter; referencedProviders?: string[]; onDiscovery?: () => void;
}) {
  const [registry] = useState(() => suppliedRegistry ?? createProviderRegistry(adapter));
  useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  const credentialStates = useSyncExternalStore(credentials.subscribe, credentials.getSnapshot, credentials.getSnapshot);
  const builtins = registry.executionOptions(id=>!!credentialStates[id as SavedProvider]?.saved)
    .map(p=>({id:p.id as BuiltinId,name:p.label,endpoint:registry.originalEndpointFor(p.id)??"",subtitle:p.id==="opencode-console"?"Pay as you go":""}));
  const local=registry.get("ollama")?.connection?.();
  const localStatus=local?.baseUrl==="" ? "Not configured" : local?.enabled===false ? "Disabled" : local?.authentication==="bearer" ? "Local inference · HTTPS proxy" : "Local inference · no API key";
  const localBusy=registry.catalogStatus('ollama').state==='refreshing';
  const refreshLocal=()=>refreshModels('ollama');
  const [forgetError, setForgetError] = useState("");
  const [forgetting, setForgetting] = useState(false);
  const [confirmForgetAll, setConfirmForgetAll] = useState(false);
  const [providers, setProviders] = useState(readProviders);
  const [selectedId, setSelectedId] = useState("openai");
  const [view, setView] = useState<ModelView | "settings">("models");
  const [draft, setDraft] = useState<ProviderDraft | null>(null);
  const [parameterMap, setParameterMap] = useState<Record<string, ApiParameter[]>>({});
  const [savedModels, setSavedModels] = useState<Record<string, string>>({});
  const [candidateCheck, setCandidateCheck] = useState<SavedCredentialStatus>();
  const [status, setStatus] = useState("Not verified");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmEndpoint, setConfirmEndpoint] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [storageWarning, setStorageWarning] = useState(false);
  const version = useRef(0);
  const persist = (next: CustomProvider[]) => {
    setProviders(next);
    try { sessionStorage.setItem(STORAGE, JSON.stringify(next.map(({ key: _key, ...rest }) => ({ ...rest, key: "" })))); setStorageWarning(false); }
    catch { setStorageWarning(true); }
  };
  const saveCustomProvider = (provider: CustomProvider) =>
    persist([...providers.filter((entry) => entry.id !== provider.id), provider]);
  const close = () => { version.current++; setIsVerifying(false); setDraft(null); setConfirmDelete(false); setConfirmEndpoint(false); };
  const configuredEndpoint = (id: string, endpoint: string) => {
    try { return id === "opencode-console" ? consoleConfiguredEndpoint(endpoint) : endpoint; } catch { return ""; }
  };
  const openBuiltin = (id: BuiltinId, requestedModel?: string) => {
    const provider = builtins.find((p) => p.id === id)!;
    const savedModel = id === "openai" ? model : (savedModels[id] ?? "");
    const chosen = requestedModel ?? savedModel;
    const params = structuredClone(registry.templatesFor(id));
    setParameterMap(params);
    setDraft({ ...provider, endpoint: id === "opencode-console" ? consoleBaseEndpoint(registry.endpointFor(id) ?? provider.endpoint) : registry.endpointFor(id) ?? provider.endpoint, builtin: true, key: credentialStates[id as SavedProvider]?.saved ? "" : (keys?.[id] ?? ""), model: chosen, models: [...registry.modelOptionsFor(id)], parameters: params[chosen] ?? [] });
    setCandidateCheck(undefined);
    setStatus(credentialLabel(credentialStates[id as SavedProvider]));
  };
  const openCustom = (provider?: CustomProvider, requestedModel?: string) => {
    const p = provider ?? { id: crypto.randomUUID(), name: "", endpoint: "", key: "", models: [] };
    const chosen = requestedModel ?? p.models[0]?.id ?? "";
    const params = Object.fromEntries(p.models.map((m) => [m.id, structuredClone(m.parameters)]));
    setParameterMap(params);
    setDraft({ id: p.id, name: p.name, endpoint: p.endpoint, key: p.key, model: chosen, models: p.models.map((m) => m.id), parameters: params[chosen] ?? [], builtin: false });
    setCandidateCheck(undefined);
    setStatus("Custom provider verification and execution are unavailable.");
  };
  const changeDraft = (next: ProviderDraft) => {
    if (!draft) return;
    const connectionChanged = next.key !== draft.key || next.endpoint !== draft.endpoint;
    const verifiedModelChanged = next.id !== "opencode-console" && next.model !== draft.model;
    if (connectionChanged || verifiedModelChanged) {
      version.current++;
      setIsVerifying(false);
      setCandidateCheck(undefined);
      setStatus(next.id === "gemini" ? "Verification not supported yet. Gemini execution is also unavailable." : !next.builtin ? "Custom provider verification and execution are unavailable." : next.id === "opencode-console" ? "Authentication: not checked. Model: not checked." : "Not verified");
    }
    if (next.model !== draft.model) {
      const switched = switchTemplateModel(parameterMap, draft.model, draft.parameters, next.model);
      setParameterMap(switched.templates);
      next = { ...next, parameters: switched.rows };
    }
    setDraft(next);
  };
  const save = (confirmed = false) => {
    if (!draft) return;
    if (draft.builtin && configuredEndpoint(draft.id, draft.endpoint) !== registry.endpointFor(draft.id)) {
      if (configuredEndpoint(draft.id, draft.endpoint) !== DEFAULT_ENDPOINTS[draft.id as BuiltinId] && !confirmed) { setConfirmEndpoint(true); return; }
      try { registry.setEndpoint(draft.id as BuiltinId, configuredEndpoint(draft.id, draft.endpoint), confirmed); }
      catch { setStatus("Invalid endpoint. Check the URL and required path."); return; }
      onDiscovery?.();
    }
    const params = { ...parameterMap, [draft.model]: structuredClone(draft.parameters) };
    if (draft.builtin) {
      registry.saveParameterTemplates(draft.id, params);
      setSavedModels((current) => ({ ...current, [draft.id]: draft.model }));
      onSaveBuiltin?.(draft.id as BuiltinId, draft.key, draft.model, status === "Verified");
    } else {
      setSelectedId(draft.id);
      saveCustomProvider({ id: draft.id, name: draft.name, endpoint: draft.endpoint, key: draft.key, models: draft.models.map((id) => ({ id, parameters: params[id] ?? [] })) });
    }
    close();
  };
  useEffect(() => {
    if (draft?.builtin && !draft.key.trim() && credentialStates[draft.id as SavedProvider]) setStatus(credentialLabel(credentialStates[draft.id as SavedProvider]));
  }, [credentialStates, draft?.id, draft?.key]);
  const requestVerify = () => {
    if (draft?.builtin && savedProviders.includes(draft.id as SavedProvider)) {
      if (isVerifying || forgetting) return;
      const selected = draft;
      const revision = ++version.current;
      setIsVerifying(true); setStatus('Checking…');
      void credentials.verify(selected.id as SavedProvider, selected.key.trim() || undefined, selected.model).then((result) => {
        if (version.current !== revision || !result) return;
        setStatus(credentialLabel(result));
        setCandidateCheck(selected.key.trim() ? result : undefined);
        if (result.verification === 'verified' && selected.key.trim()) {
          setDraft((current) => current?.id === selected.id ? { ...current, key: '' } : current);
          onSaveBuiltin?.(selected.id as BuiltinId, '', selected.id === 'openai' ? model : savedModels[selected.id] ?? '', false);
        }
      }).finally(() => { if (version.current === revision) setIsVerifying(false); });
    }
  };
  const discover = async () => {
    if (!draft) return;
    const id = draft.id, current = ++version.current;
    if (id === "opencode-console") setStatus((value) => value === "Verifying connection…" ? "Authentication: not checked. Model: not checked." : value);
    try {
      await registry.get(id)?.discover?.();
      onDiscovery?.();
      if (version.current === current) setDraft((p) => p && p.id === id ? { ...p, models: [...registry.modelOptionsFor(id)] } : p);
    } catch { if (version.current === current) setStatus("Model discovery failed. Authentication was not checked."); }
  };
  const clearTemporary = (ids: readonly string[]) => {
    version.current++;
    setIsVerifying(false);
    setDraft((current) => current && ids.includes(current.id) ? { ...current, key: '' } : current);
    setProviders((current) => current.map((provider) => ids.includes(provider.id) ? { ...provider, key: '' } : provider));
    setCandidateCheck(undefined);
    setStatus('Not verified');
    for (const id of ids) if (['openai', 'opencode-console', 'gemini'].includes(id)) onSaveBuiltin?.(id as BuiltinId, '', id === 'openai' ? model : savedModels[id] ?? '', false);
  };
  const remove = async () => {
    if (!draft || forgetting) return;
    const id = draft.id;
    clearTemporary([id]); setForgetting(true); setForgetError('');
    try {
      if (savedProviders.includes(id as SavedProvider)) {
        const result = await credentials.forget(id as SavedProvider);
        if (result.removalFailed) { setForgetError('Could not remove the saved key. Temporary credentials were cleared. Retry Forget key.'); return; }
      }
      close();
    } finally { setForgetting(false); }
  };
  const forgetAll = async () => {
    if (forgetting) return;
    clearTemporary([...savedProviders, 'gemini', ...providers.map((provider) => provider.id)]);
    setForgetting(true); setForgetError(''); setConfirmForgetAll(false); setConfirmDelete(false);
    try {
      const failed = await credentials.forgetAll();
      if (failed.length) setForgetError(`Could not remove saved keys for: ${failed.join(', ')}. Temporary credentials were cleared. Retry Forget all cloud keys.`);
    } finally { setForgetting(false); }
  };
  const selectedBuiltin = builtins.find((provider) => provider.id === selectedId);
  const selectedCustom = providers.find((provider) => provider.id === selectedId);
  const selectedModel = selectedCustom
    ? selectedCustom.models[0]?.id ?? ""
    : selectedId === "openai" ? model : selectedId === "ollama" ? local?.model ?? "" : savedModels[selectedId] ?? "";
  const modelIds = selectedBuiltin ? (selectedId === "openai" ? [...new Set([...(registry.get("openai")?.catalog()??[]),...(registry.get("openai")?.embeddingCatalog?.()??[])])] : selectedId === "ollama" ? [...(registry.get(selectedId)?.catalog()??[])] : registry.modelOptionsFor(selectedId)) : selectedCustom?.models.map((entry) => entry.id) ?? [];
  const visibleModelIds = [...new Set(selectedId === "ollama" ? modelIds : modelIds.filter(id => registry.modelKinds(selectedId, id).length))];
  const openSelected = (requestedModel?: string) => {
    if (selectedBuiltin) openBuiltin(selectedBuiltin.id, requestedModel);
    else if (selectedCustom) openCustom(selectedCustom, requestedModel);
  };
  async function refreshModels(id: string) {
    try {await registry.get(id)?.discover?.();onDiscovery?.();}
    catch {/* The shared catalog status retains safe error and cached metadata. */}
  }
  const connection = selectedBuiltin ?? selectedCustom;
  const isConsole = selectedId === "opencode-console";
  const providerStatus = (id: string) => credentialStates[id as SavedProvider] ?? uncheckedCredential;
  const selectedCredential = providerStatus(selectedId);
  const draftCredential = draft?.key.trim()
    ? candidateCheck ?? uncheckedCredential
    : providerStatus(draft?.id ?? "");
  const configuredUrl = (selectedId === "ollama" ? local?.baseUrl : undefined) ?? registry.endpointFor(selectedId) ?? connection?.endpoint ?? "";
  const refreshId = selectedId as SavedProvider;
  const refreshBusy = registry.catalogStatus(selectedId).state === "refreshing" || selectedCredential.verification === "checking";
  const endpoint = isConsole
    ? consoleVerificationPlan(selectedModel, configuredUrl)?.endpoint ?? configuredUrl
    : configuredUrl;
  const templates = selectedCustom
    ? Object.fromEntries(selectedCustom.models.map(({ id, parameters }) => [id, parameters]))
    : registry.templatesFor(selectedId);
  const saveParameterTemplate = (modelId: string, rows: ApiParameter[]) => {
    if (selectedCustom) {
      saveCustomProvider({
        ...selectedCustom,
        models: selectedCustom.models.map((entry) =>
          entry.id === modelId ? { ...entry, parameters: structuredClone(rows) } : entry,
        ),
      });
    } else if (selectedBuiltin) {
      registry.saveParameterTemplates(selectedId, { ...registry.templatesFor(selectedId), [modelId]: structuredClone(rows) });
    }
  };

  return <Stack spacing={2}>
    {storageWarning && <Alert severity="warning">Custom provider settings could not be retained across reloads.</Alert>}
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(210px, 1fr) minmax(0, 3.4fr)" }, gap: 2, alignItems: "start" }}>
      <Paper variant="outlined" sx={{ p: 2 }}>
        <Typography variant="h6" component="h2">Connections ({builtins.length})</Typography>
        <List aria-label="Providers" sx={{ my: 0.5 }}>
          {builtins.map((provider) => (
            <ListItemButton key={provider.id} selected={selectedId === provider.id} onClick={() => { setSelectedId(provider.id); setView("models"); }} sx={{ borderRadius: 1.5, mb: 0.5 }}>
              <ListItemIcon sx={{ minWidth: 34 }}><StorageOutlined color="primary" fontSize="small" /></ListItemIcon>
              <ListItemText primary={provider.name} slotProps={{ secondary: { component: "span", sx: { display: "block", mt: 0.5 } } }} secondary={provider.id === "ollama" ? localStatus : <CredentialIndicator plain provider={provider.name} showProvider={false} status={providerStatus(provider.id)} />} sx={{ overflowWrap: "anywhere" }} />
            </ListItemButton>
          ))}
        </List>
        {local?.revision===0 && <Button onClick={()=>{setSelectedId("ollama");openBuiltin("ollama");}}>Add Ollama connection</Button>}
        <Button color="error" disabled={forgetting} onClick={() => setConfirmForgetAll(true)}>Forget all cloud keys</Button>
      </Paper>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        {forgetError && <Alert severity="error">{forgetError}</Alert>}
        {connection && <Paper variant="outlined" sx={{minWidth:0}}>
          <Stack spacing={1.5} sx={{p:{xs:1.5,sm:2.5},pb:{xs:1,sm:1.5}}}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
              <Stack direction="row" alignItems="baseline" gap={1.5} flexWrap="wrap">
                <Typography variant="h5" component="h3" sx={{overflowWrap:"anywhere"}}>{connection.name}</Typography>
                {selectedId === "ollama" ? <Typography variant="body2">{localStatus}</Typography> : <CredentialIndicator plain provider={connection.name} showProvider={false} status={selectedCredential} />}
              </Stack>
              <Stack direction="row" spacing={0.5}>
                {selectedId === "ollama" && <IconButton disabled={localBusy || local?.enabled===false || local?.baseUrl===""} aria-label="Refresh Ollama models" onClick={()=>void refreshLocal()}><Refresh/></IconButton>}
                {savedProviders.includes(refreshId) && <Tooltip title={selectedCredential.saved ? "Refresh model catalog (no inference)" : "Save an API key to refresh models"}>
                  <span><IconButton size="small" aria-label={`Refresh ${connection.name} models`}
                    aria-busy={refreshBusy}
                    disabled={!selectedCredential.saved || refreshBusy || forgetting}
                    onClick={()=>void refreshModels(refreshId)}>
                    {refreshBusy
                      ? <CircularProgress size={20} color="inherit" /> : <Refresh fontSize="small" />}
                  </IconButton></span>
                </Tooltip>}
                <IconButton size="small" aria-label={`Open ${connection.name} settings`} onClick={() => openSelected()}>
                  <SettingsOutlined fontSize="small" />
                </IconButton>
              </Stack>
            </Stack>
            <Stack component="dl" direction="row" useFlexGap flexWrap="wrap" columnGap={3} rowGap={0.5} sx={{m:0}}>
              {[[ "Current model", selectedModel || "No model selected" ], [ "API endpoint", endpoint ]].map(([label,value])=>
                <Box key={label} sx={{minWidth:0}}>
                  <Typography component="dt" variant="caption" color="text.secondary">{label}</Typography>
                  <Typography component="dd" variant="body2" sx={{m:0,overflowWrap:"anywhere"}}>{value}</Typography>
                </Box>)}
            </Stack>
            {selectedId === "ollama" && local?.baseUrl==="" ? <Typography variant="body2" role="status">Configure a backend-approved API base URL in Ollama settings.</Typography> :
            selectedId === "ollama" && local?.enabled===false ? <Typography variant="body2" role="status">Ollama is disabled. Edit settings to enable this connection.</Typography> : <>
            <Typography variant="body2" role="status">{catalogStatusText(registry.catalogStatus(selectedId))}</Typography>
            <Typography variant="caption" color="text.secondary">Last successful refresh: {registry.catalogStatus(selectedId).lastSuccess === undefined ? 'Never' : new Date(registry.catalogStatus(selectedId).lastSuccess!).toISOString()}</Typography>
            </>}
            {isConsole && <Typography variant="caption" color="text.secondary">The public catalog does not verify account authentication or inference access.</Typography>}
            <Box sx={{alignSelf:"flex-start",maxWidth:"100%"}}>
            <WorkspaceTabs value={view} onChange={(_, next: ModelView | "settings") => setView(next)} aria-label="Provider details">
              <WorkspaceTab id="provider-models-tab" aria-controls="provider-detail" value="models" icon={<ViewInArOutlined fontSize="small" />} label={`Models (${visibleModelIds.length})`} />
              {providerSupportsPricing(selectedId) && <WorkspaceTab id="provider-pricing-tab" aria-controls="provider-detail" value="pricing" icon={<SellOutlined fontSize="small" />} label="Pricing" />}
              <WorkspaceTab id="provider-limits-tab" aria-controls="provider-detail" value="limits" icon={<SpeedOutlined fontSize="small" />} label="Limits" />
              <WorkspaceTab id="provider-settings-tab" aria-controls="provider-detail" value="settings" icon={<SettingsOutlined fontSize="small" />} label="Settings" />
            </WorkspaceTabs>
            </Box>
          </Stack>
          <Box role="tabpanel" id="provider-detail" aria-labelledby={`provider-${view}-tab`} sx={{ px: { xs: 1.5, sm: 2.5 }, pb: 2, minWidth: 0 }}>
            {view === "settings" ? (
              <ProviderParameterSettings
                key={selectedId}
                registry={registry}
                provider={selectedId}
                models={selectedId === "ollama" ? registry.modelOptionsFor(selectedId) : modelIds}
                selectedModel={selectedModel}
                templates={templates}
                onSave={saveParameterTemplate}
              />
            ) : <ProviderModelTable ids={view === "models" || view === "pricing" ? visibleModelIds : modelIds} provider={selectedId} selectedModel={selectedModel} view={view} registry={registry} onConfigure={openSelected} />}
          </Box>
        </Paper>}
      </Stack>
    </Box>
    {draft?.id === "ollama" && <OllamaConnectionDialog requestedModel={draft.model} close={close} saved={async()=>{
      registry.get("ollama")?.onEndpointChanged?.();
      await refreshLocal();
    }}/>}
    {draft && draft.id !== 'ollama' && <ProviderConfigurationDialog key={draft.id} registry={registry} draft={draft} onChange={changeDraft} onClose={close} onSave={() => save()} hasSavedKey={!!credentialStates[draft.id as SavedProvider]?.saved} status={draft.builtin && !["openai", "opencode-console"].includes(draft.id) && configuredEndpoint(draft.id, draft.endpoint) !== registry.endpointFor(draft.id) ? "Save the endpoint before verification or discovery." : status} onDelete={draft.builtin || providers.some((p) => p.id === draft.id) ? () => setConfirmDelete(true) : undefined} isVerifying={isVerifying} credentialStatus={draftCredential} onVerify={draft.builtin && draft.id !== "gemini" && !forgetting && registry.catalogStatus(draft.id).state !== 'refreshing' ? requestVerify : undefined} onDiscover={(draft.id === "opencode-console") && configuredEndpoint(draft.id, draft.endpoint) === registry.endpointFor(draft.id) ? () => void discover() : undefined} />}
    <Dialog open={confirmEndpoint} onClose={() => setConfirmEndpoint(false)}><DialogTitle>Confirm custom endpoint</DialogTitle><DialogContent><Typography>Requests for {draft?.name} will send its API credential to {draft?.endpoint}. Confirm only if you trust this destination.</Typography></DialogContent><DialogActions><Button onClick={() => setConfirmEndpoint(false)}>Cancel</Button><Button onClick={() => save(true)}>Confirm endpoint</Button></DialogActions></Dialog>
    <Dialog open={confirmDelete} onClose={() => { if (!forgetting) setConfirmDelete(false); }}><DialogTitle>Forget key?</DialogTitle><DialogContent><Typography>This clears the saved key and temporary credential. Provider settings and all conversation history are preserved.</Typography>{forgetError && <Alert severity="error">{forgetError}</Alert>}</DialogContent><DialogActions><Button disabled={forgetting} onClick={() => setConfirmDelete(false)}>Cancel</Button><Button disabled={forgetting} color="error" onClick={() => void remove()}>Forget key</Button></DialogActions></Dialog>
    <Dialog open={confirmForgetAll} onClose={() => setConfirmForgetAll(false)}><DialogTitle>Forget all cloud keys?</DialogTitle><DialogContent><Typography>Clear saved cloud API keys and temporary credentials? Manage any separate Ollama proxy credential in Ollama settings. Provider settings, sessions, messages, and Timeline entries will be preserved.</Typography></DialogContent><DialogActions><Button onClick={() => setConfirmForgetAll(false)}>Cancel</Button><Button color="error" onClick={() => void forgetAll()}>Forget all cloud keys</Button></DialogActions></Dialog>
  </Stack>;
}
