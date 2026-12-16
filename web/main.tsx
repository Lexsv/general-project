import MonitorHeartOutlined from "@mui/icons-material/MonitorHeartOutlined";
import { MonitoringPage } from "./monitoring-page";
import { ReportsPage } from "./reports-page";
import {useExecutionProgress} from "./execution-progress";
import type { PendingRetry } from "./result-progress";
import { requestAiConfiguration } from "./ai-configuration-api";
import type { AiConfiguration, AiModelAssignment } from "../shared/ai-configuration-contract";
import { AiConfigurationPage } from "./ai-configuration-page";
import AccountTreeOutlined from "@mui/icons-material/AccountTreeOutlined";
import { requiresProviderKey } from "../shared/active-providers";
import { appConfig } from "../shared/app-config";
import {
  chatViews, labsViews, WorkspaceViewTabs,
  type ChatView, type LabsView,
} from "./labs-navigation";
import { KnowledgeBaseWorkspace } from "./knowledge-base-workspace";
import TuneOutlined from "@mui/icons-material/TuneOutlined";
import { WorkspaceHeaderSlot, WorkspaceTabs, WorkspaceTab, WorkspaceShell } from "./workspace-navigation";
import AccessTimeOutlined from "@mui/icons-material/AccessTimeOutlined";
import { SchedulerWorkspace } from "./scheduler-workspace";
import { ModelField,ProviderField } from "./model-field";
export { ModelField } from "./model-field";
import { credentials, configuredProviderProblem } from "./saved-credentials";
import {
  adjacentExpert,
  expertEditDraft,
  generationModelFor,
  selectExpertProvider,
} from "./interaction-safety";
import { initialLabTab } from "./navigation";
import { expertSettingsError } from "./expert-settings-validation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ThemeProvider,
  CssBaseline,
  Box,
  Stack,
  Typography,
  Paper,
  Button,
  IconButton,
  Checkbox,
  FormControlLabel,
  Radio,
  RadioGroup,
  Switch,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Alert,
  Tooltip,
} from "@mui/material";
import { WorkspaceSection as Section } from "./workspace-section";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import SmartToyOutlined from "@mui/icons-material/SmartToyOutlined";
import StorageOutlined from "@mui/icons-material/StorageOutlined";
import ExtensionOutlined from "@mui/icons-material/ExtensionOutlined";
import SettingsSuggestOutlined from "@mui/icons-material/SettingsSuggestOutlined";
import PlayArrow from "@mui/icons-material/PlayArrow";
import Add from "@mui/icons-material/Add";
import ContentCopyOutlined from "@mui/icons-material/ContentCopyOutlined";
import { duplicateExpert } from "./duplicate-expert";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import Close from "@mui/icons-material/Close";
import ScienceOutlined from "@mui/icons-material/ScienceOutlined";
import AssessmentOutlined from "@mui/icons-material/AssessmentOutlined";
import PeopleOutline from "@mui/icons-material/PeopleOutline";
import { theme } from "../shared/theme";
import {
  resolveExpert,
  type Expert,
  type Run,
  type Attempt,
  type Settings,
} from "../shared/models";
import { settings } from "../shared/openai-model-compat";
import { respond, type Adapter } from "../shared/openai";
import { generateWithProvider, generationReadiness, validateExperts } from "./generation";
import { createRun, Engine } from "./experiment-execution";
import { ConfigurationError, configurationProblem } from "./engine";
import { ConnectionController } from "./connection";
import {
  createProviderRegistry,
  type ProviderRegistry,
} from "../shared/provider-registry";
import { ModelParametersEditor } from "./model-parameters-editor";
import { RoutingStrategies } from "./routing-strategies";
import { strategyNames,launchConfigurationProblem,strategySummary,useRoutingSettings } from "./routing-settings";
import { questionValidator } from "../shared/question-validation";
import { MenuItem } from "@mui/material";
import { Providers } from "./providers";
import type { CredentialProviderId } from "../shared/active-providers";
type OpenCodeKeys = Record<Exclude<CredentialProviderId, "openai">, string>;
import { ExperimentResults } from "./experiment-results";
import { RoutedResult } from "./routed-result";
import { RunView } from "./results";
import { ExperimentPersistenceNotice, useExperimentWorkspace } from './experiment-workspace';
import { usage, seconds } from "./result-format";
import { BatchTaskList } from "./batch-task-list";
import { executeBatch, type BatchTask } from "../shared/batch-tasks";
import { ToolsPage } from "./tools-page";
import { KnowledgeChatWorkspace } from "./knowledge-chat-workspace";
import { createBuiltInToolRegistry } from "../shared/tool-runtime";
import { UsersPage } from "./users-page";
import { SessionListRequests } from './session-list-requests';
import { WorkerTemplates, type WorkerTemplate } from './worker-ui';
import { listWorkerRecords, workerFromRecord } from '../shared/worker-api';

const navigation = [
  { id: "lab", label: "Labs", icon: ScienceOutlined },
  { id: "agents", label: "Agents", icon: SmartToyOutlined },
  { id: "users", label: "Users", icon: PeopleOutline },
  { id: "tools", label: "Plugins", icon: ExtensionOutlined },
  { id: "worker", label: "Worker", icon: SettingsSuggestOutlined },
  { id: "scheduler", label: "Scheduler", icon: AccessTimeOutlined },
  { id: "settings", label: "Providers", icon: StorageOutlined },
  { id: "ai-configuration", label: "AI Configuration", icon: AccountTreeOutlined },
  { id: "monitoring", label: "Monitoring", icon: MonitorHeartOutlined },
  { id: "reports", label: "Reports", icon: AssessmentOutlined },
] as const;

type Page = (typeof navigation)[number]["id"];

function systemSettings(registry: ProviderRegistry, assignment?: AiModelAssignment): Settings {
  if (!assignment) return { model: "", maxTokens: 4096 };
  const { providerId: provider, modelId: model } = assignment;
  const defaults = provider === "openai" ? settings(model) : { model, maxTokens: 4096 };
  const limit = registry.capabilitiesFor(provider, model)?.maxOutputTokens;
  return { ...defaults, provider, ...(assignment.parameters !== undefined && {parameters: assignment.parameters, reasoning: undefined}), maxTokens: Math.min(defaults.maxTokens, limit ?? defaults.maxTokens) };
}

function toggleId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
}

export function hasUnsavedAgentChanges(
  saved: Expert | null | undefined,
  draft: Expert | null | undefined,
  draftActive: boolean,
  inactiveIds: readonly string[],
): boolean {
  if (!saved || !draft) return false;
  return (
    JSON.stringify(draft) !== JSON.stringify(saved) ||
    draftActive === inactiveIds.includes(saved.id)
  );
}

export function App({
  adapter = respond,
  controller,
  registry: suppliedRegistry,
  initialGenerationSettings,
  initialEvaluatorSettings,
  getProviderKey,
}: {
  adapter?: Adapter;
  controller?: ConnectionController;
  registry?: ProviderRegistry;
  initialGenerationSettings?: Settings;
  initialEvaluatorSettings?: Settings;
  getProviderKey?: (provider: string) => string;
}) {
  const credentialStates = useSyncExternalStore(credentials.subscribe, credentials.getSnapshot, credentials.getSnapshot);
  useEffect(() => { credentials.start(); }, []);
  const [connectionController] = useState(
    () => controller || new ConnectionController(undefined, true),
  );
  const connectionState = useSyncExternalStore(
    connectionController.subscribe,
    connectionController.getSnapshot,
    connectionController.getSnapshot,
  );
  const { key, verification } = connectionState;
  const experiment = useExperimentWorkspace({generationSettings:initialGenerationSettings,evaluatorSettings:initialEvaluatorSettings,openAIModel:
    initialGenerationSettings?.provider === "openai"
      ? initialGenerationSettings.model
      : "gpt-5.6-terra"});
  const {openAIModel,generationSettings:generationBase,evaluatorSettings:evaluatorBase}=experiment.workspace;
  const setOpenAIModel=experiment.field('openAIModel'),setGenerationBase=experiment.field('generationSettings');
  const [registry] = useState(
    () => suppliedRegistry ?? createProviderRegistry(adapter),
  );
  const [aiConfiguration, setAiConfiguration] = useState<AiConfiguration>();
  const [aiConfigurationLoadError, setAiConfigurationLoadError] = useState(false);
  const [aiConfigurationLoadAttempt, setAiConfigurationLoadAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    const refresh = () => {
      setAiConfigurationLoadError(false);
      void requestAiConfiguration().then(value => {
        if (current) setAiConfiguration(previous => !previous || value.revision >= previous.revision ? value : previous);
      }).catch(() => {if (current) setAiConfigurationLoadError(true);});
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { current = false; window.removeEventListener("focus", refresh); };
  }, [aiConfigurationLoadAttempt]);
  useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  useEffect(() => {
    const configured=registry.executionOptions().filter(({id})=>{
      if(!requiresProviderKey(id))return true;
      const status=credentialStates[id as keyof typeof credentialStates];
      // OpenAI's existing startup verification already performs GET /models.
      // Consume its successful cached result; do not automatically retry a failed check.
      if(id==='openai' && status?.verification!=='verified')return false;
      return status?.saved && !status.presencePending && status.verification!=='checking';
    }).map(({id})=>id);
    void registry.startDiscovery(configured);
  },[registry,credentialStates]);
  const [toolRegistry] = useState(() => createBuiltInToolRegistry());
  const [profileRevision, setProfileRevision] = useState(0);
  const [sessionsRevision, setSessionsRevision] = useState(0);
  const [week3SessionRequests] = useState(() => new SessionListRequests());
  const [openCodeKeys, setOpenCodeKeys] = useState<OpenCodeKeys>(() => ({
    "opencode-console": getProviderKey?.("opencode-console") ?? "",
  }));
  const [geminiKey, setGeminiKey] = useState("");
  const providerId = generationBase
    ? (generationBase.provider ?? "")
    : "openai";
  const model = generationModelFor(providerId, openAIModel, generationBase);
  const credential = Object.assign((id: string) =>
    id === "openai"
      ? connectionController.getKey()
      : id === "opencode-console"
        ? openCodeKeys[id]
        : (getProviderKey?.(id) ?? ""), {
    saved: (id: string) => (id === 'openai' || id === 'opencode-console') && credentialStates[id]?.saved === true && credentialStates[id]?.verification === 'verified',
  });
  const generationSettings = generationBase ?? systemSettings(registry, aiConfiguration?.assignments.architect);
  const architectProvider = generationSettings.provider ?? "";
  const evaluatorSettings = evaluatorBase ?? systemSettings(registry, aiConfiguration?.assignments.experimentEvaluator);
  const chatAssignment = aiConfiguration?.assignments.managerChat;
  const systemChat = chatAssignment ? { provider: chatAssignment.providerId, model: chatAssignment.modelId, parameters: chatAssignment.parameters } : null;
  const [tab, setTab] = useState<Page>(() =>
    initialLabTab(credential(providerId), generationBase ?? { ...settings(model), provider: providerId }, registry),
  );
  const [workers, setWorkers] = useState<WorkerTemplate[]>([]);
  const [workerLoadError,setWorkerLoadError] = useState('');
  const [workerLoading,setWorkerLoading] = useState(true);
  const [workerLoadAttempt,setWorkerLoadAttempt] = useState(0);
  const editorOpen=tab==="worker";
  const [loadedEditor,setLoadedEditor]=useState(false);
  useEffect(()=>{let active=true;setWorkerLoading(true);setWorkerLoadError('');listWorkerRecords(editorOpen).then(items=>{if(active){setWorkers(items.map(workerFromRecord));setLoadedEditor(editorOpen);}}).catch(()=>{if(active)setWorkerLoadError('Could not load Worker templates.');}).finally(()=>{if(active)setWorkerLoading(false);});return()=>{active=false;};},[workerLoadAttempt,editorOpen]);
  const {experts,inactiveIds,excludedExpertIds,excludedTaskIds,runMode,tasks,evaluationCriteria}=experiment.workspace;
  const setExperts=experiment.field('experts'),setInactiveIds=experiment.field('inactiveIds'),setExcludedExpertIds=experiment.field('excludedExpertIds'),setExcludedTaskIds=experiment.field('excludedTaskIds'),setRunMode=experiment.field('runMode'),setTasks=experiment.field('tasks');
  const [labsView, setLabsView] = useState<LabsView>("playground");
  const [chatView, setChatView] = useState<ChatView>("conversations");
  const [conversationsOpened, setConversationsOpened] = useState(false);
  const [knowledgeOpened, setKnowledgeOpened] = useState(false);
  const chatVisible = tab === "lab" && labsView === "chat";
  const conversationsVisible = chatVisible && chatView === "conversations";
  const knowledgeVisible = chatVisible && chatView !== "conversations";
  useEffect(() => { document.title = appConfig.displayTitle; }, []);
  useEffect(() => { if (conversationsVisible) setConversationsOpened(true); }, [conversationsVisible]);
  useEffect(() => { if (knowledgeVisible) setKnowledgeOpened(true); }, [knowledgeVisible]);
  const [clearOpen, setClearOpen] = useState(false);
  const [addText, setAddText] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [creationHelpOpen, setCreationHelpOpen] = useState(false);
  const [pendingAgentAction, setPendingAgentAction] = useState<{
    id: string;
    kind: "select" | "duplicate";
  } | null>(null);
  const [agentToDeleteId, setAgentToDeleteId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Expert | null>(null);
  const [draftActive, setDraftActive] = useState(true);
  const [agentTab, setAgentTab] = useState<"general" | "params">("general");
  const [requireExpertModel, setRequireExpertModel] = useState(false);
  const [editorRevision, setEditorRevision] = useState(0);
  const editAgent = useCallback((expert: Expert | null) => {
    setEditorRevision((current) => current + 1);
    setRequireExpertModel(false);
    setAgentTab("general");
    setEditing(expert && expertEditDraft(expert));
    setDraftActive(!expert || !inactiveIds.includes(expert.id));
  }, [inactiveIds]);
  const creationEntry = useRef<"agents" | "playground">("agents");
  const openArchitect = (entry: "agents" | "playground" = "agents") => {
    creationEntry.current = entry;
    setCreationHelpOpen(false);
    setGenerationError("");
    setAddOpen(true);
  };
  const [generating, setGenerating] = useState(false);
  const generationLock = useRef(false);
  const [generationAttempts, setGenerationAttempts] = useState<Attempt[]>([]);
  const [generationError, setGenerationError] = useState("");
  const [batchRunning, setBatchRunning] = useState(false);
  const experimentExecution = useExecutionProgress(true);
  const batchLock = useRef(false);
  const {runs,setRuns}=experiment;
  const allRuns = [...runs, ...experiment.historicalRuns];
  useEffect(()=>{editAgent(null);},[experiment.selected]);
  const [pendingRetry, setPendingRetry] = useState<PendingRetry>();
  const [runError, setRunError] = useState("");
  const [, redraw] = useState(0);
  const engine = useRef<Engine | null>(null);
  const checkpoint = useRef(experiment.checkpoint);checkpoint.current=experiment.checkpoint;
  if (!engine.current)
    engine.current = new Engine(
      () => redraw((n) => n + 1),
      adapter,
      {},
      registry,
      run => checkpoint.current(run),
    );
  const active = !!engine.current.active || batchRunning;
  const savedGenerationConnection = credential.saved(architectProvider);
  const useSavedGenerationKey = !credential(architectProvider).trim() && savedGenerationConnection;
  const generationProblem = !generationBase && !aiConfiguration ? "AI Configuration is unavailable." :
    generationReadiness(registry, generationSettings, !!credential(architectProvider).trim() || savedGenerationConnection);
  const activeExperts = experts.filter(
    (expert) => !inactiveIds.includes(expert.id),
  );
  const selectedExperts = activeExperts.filter(
    (expert) => !excludedExpertIds.includes(expert.id),
  );
  const selectedTasks = tasks.filter(
    (task) => !excludedTaskIds.includes(task.id),
  );
  const participants = activeExperts.map(expert => {
    const resolved = resolveExpert(expert, model, providerId);
    const provider = resolved.provider ?? "";
    const registeredProvider = registry.get(provider);
    const providerName = registeredProvider?.label || provider || "Provider not selected";
    const requiresKey = requiresProviderKey(provider);
    const savedVerified = credential.saved(provider);
    return {
      expert, resolved, providerName, requiresKey, registeredProvider,
      selected: !excludedExpertIds.includes(expert.id),
      verified: requiresKey ? savedVerified : registry.catalogStatus(provider).state === "available",
      missingVerification: Boolean(registeredProvider) && requiresKey && !credential(provider).trim() && !savedVerified,
    };
  });
  const expertProblem = participants.filter(participant => participant.selected).flatMap(
    ({ expert, resolved, providerName, requiresKey, registeredProvider, verified, missingVerification }) => {
      const problem = configurationProblem(registry, resolved, "Expert", false);
      if (missingVerification || (problem && registeredProvider && !requiresKey && !verified)) {
        const action = requiresKey ? "Verify the provider" : "Refresh its model catalog";
        return [`${expert.name} uses ${providerName}, which is not verified. ${action} in Providers or deselect this expert.`];
      }
      return problem ? [`${expert.name}: ${problem}`] : [];
    },
  ).join(" ");
  const strategies=useRoutingSettings();
  const [providerView,setProviderView]=useState<"settings"|"strategies">("settings");
  const mode=experiment.workspace.routingMode ?? experiment.workspace.routing?.mode ?? "manual";
  const automaticRouting=mode==="manual"?undefined:strategies.definitions[mode];
  const routingIssue=mode==="manual"?"":strategies.error || launchConfigurationProblem(automaticRouting,registry,id=>!!credential(id).trim() || credential.saved(id));
  const source=activeExperts.find(e=>e.id===experiment.workspace.routingExpertId) ?? activeExperts[0];
  const sharedDisabledReason = !experiment.selected || experiment.loading || experiment.error
    ? 'Wait for the durable workspace to load and resolve any persistence errors before running.'
    : active ? "An experiment or retry is active."
    : mode!=="manual" ? routingIssue || (source?"":"Select an active instruction source.")
    : !selectedExperts.length ? "Select at least one active agent to run an experiment." : expertProblem || "";
  const taskReadiness = (candidateTasks: readonly BatchTask[]) => {
    if (sharedDisabledReason) return sharedDisabledReason;
    if (automaticRouting) {
      for (const task of candidateTasks) {
        if (!task.answerFormat) return "Edit the task and choose an integer or integer array answer format.";
        try { questionValidator({...task,format:task.answerFormat}); }
        catch { return "Enter an expected answer matching the selected task format."; }
      }
      return "";
    }
    if (!candidateTasks.some(task => !!task.reference.trim())) return '';
    if (!evaluatorBase && !aiConfiguration) return 'AI Configuration is unavailable.';
    const evaluator = evaluatorSettings;
    return configurationProblem(registry, evaluator, 'Evaluator', true) ||
      (!evaluator.provider || (requiresProviderKey(evaluator.provider) && !credential(evaluator.provider).trim() && !credential.saved(evaluator.provider)) ? `Connect or verify provider ${evaluator.provider || '(not selected)'} in Providers.` : '');
  };
  const batchTasks = runMode === "all" ? tasks : selectedTasks;
  const batchDisabledReason = taskReadiness(batchTasks) ||
    (!batchTasks.length ? (tasks.length ? "Select at least one task." : "Add at least one task.") : "");
  const savedEditing = experts.find((agent) => agent.id === editing?.id);
  const editingDirty = hasUnsavedAgentChanges(
    savedEditing,
    editing,
    draftActive,
    inactiveIds,
  );
  useEffect(() => {
    if (tab === "agents" && !editing && !experiment.loading && experts[0])
      editAgent(experts[0]);
  }, [tab, editing, experiment.loading, experts, editAgent]);
  function navigate(next: Page) {
    const first = experts[0];
    if (next === "agents" && tab !== "agents" && !editingDirty && first && first.id !== editing?.id)
      editAgent(first);
    setTab(next);
  }
  function applyAgentAction({
    id,
    kind,
  }: NonNullable<typeof pendingAgentAction>) {
    if (kind === "duplicate") {
      const next = duplicateExpert(experts, id);
      const copy = next.find(
        (agent) => !experts.some((original) => original.id === agent.id),
      );
      if (!copy) return;
      setExperts(next);
      editAgent(copy);
    } else {
      const expert = experts.find((agent) => agent.id === id);
      if (expert) editAgent(expert);
    }
  }
  function requestAgentAction(action: NonNullable<typeof pendingAgentAction>) {
    if (action.kind === "select" && editing?.id === action.id) return;
    if (editingDirty) {
      setPendingAgentAction(action);
      return;
    }
    applyAgentAction(action);
  }
  const agentToDelete = experts.find((agent) => agent.id === agentToDeleteId);
  function deleteAgent(id: string) {
    setExperts((current) => current.filter((agent) => agent.id !== id));
    setInactiveIds((current) =>
      current.filter((inactiveId) => inactiveId !== id),
    );
    setExcludedExpertIds((current) =>
      current.filter((excludedId) => excludedId !== id),
    );
    if (editing?.id === id) editAgent(adjacentExpert(experts, id));
    setAgentToDeleteId(null);
  }
  async function generate() {
    if (generationLock.current || generationProblem) return;
    generationLock.current = true;
    const preserveParticipants = creationEntry.current === "playground";
    setGenerating(true);
    setGenerationError("");
    let result: Awaited<ReturnType<typeof generateWithProvider>>;
    try {
      result = await generateWithProvider(
        registry,
        generationSettings,
        credential,
        addText,
        false,
        useSavedGenerationKey,
      );
    } catch {
      setGenerationError(
        "The selected provider, model, or credentials could not be used for generation.",
      );
      setGenerating(false);
      generationLock.current = false;
      return;
    }
    const a = { id: crypto.randomUUID(), ...result };
    if (a.status === "succeeded") {
      try {
        const generated = validateExperts(a.text, false, generationSettings);
        setExperts((current) => [...current, ...generated]);
        if (preserveParticipants)
          setExcludedExpertIds(current => [...current, ...generated.map(expert => expert.id)]);
        if (!editingDirty) editAgent(generated[0]);
        setAddOpen(false);
        setAddText("");
      } catch {
        a.status = "failed";
        a.error =
          "The Architect returned malformed expert data. Existing experts are unchanged; retry generation.";
      }
    }
    setGenerationAttempts((v) => [...v, a]);
    if (a.status !== "succeeded")
      setGenerationError(a.error || "Generation failed");
    setGenerating(false);
    generationLock.current = false;
  }
  async function launchBatch(selectedTasks: readonly BatchTask[]) {
    if (
      taskReadiness(selectedTasks) ||
      !selectedTasks.length ||
      batchLock.current ||
      engine.current!.active
    )
      return;
    batchLock.current = true;
    setBatchRunning(true);
    setRunError("");
    const observer = experimentExecution.start();
    const capturedExperts = structuredClone(selectedExperts);
    const capturedEvaluator = evaluatorSettings.provider
      ? structuredClone(evaluatorSettings)
      : undefined;
    try {
      await experiment.flush();
      if (automaticRouting) {
        await engine.current!.executeRoutedBatch(selectedTasks,source!,automaticRouting,credential,
          run=>setRuns(current=>[run,...current]),observer.signal,observer.onEvent);
        return;
      }
      await executeBatch(
        selectedTasks,
        (task) =>
          createRun(
            task.question,
            task.reference,
            capturedExperts,
            model,
            providerId,
            registry,
            capturedEvaluator,
            { id: task.id, version: task.version },
            evaluationCriteria,
          ),
        (run) => engine.current!.execute(run, credential, undefined, false, observer.signal, observer.onEvent),
        (run) => {
          setRuns((current) => [run, ...current]);
        },
        observer.signal,
      );
    } catch (error) {
      setRunError(
        error instanceof ConfigurationError
          ? error.message
          : "The batch could not be completed. Check the task and expert settings.",
      );
    } finally {
      experimentExecution.finish(observer);
      batchLock.current = false;
      setBatchRunning(false);
    }
  }
  async function retrySavedRun(run: Run, index?: number, evaluationOnly=false) {
    if(batchLock.current || engine.current!.active)return;
    batchLock.current=true;setBatchRunning(true);setRunError('');
    const observer=experimentExecution.start();
    if(index !== undefined && run.results[index])setPendingRetry({runId:run.id,resultId:run.results[index].id,attempt:run.results[index].attempts.length+1,startedAt:Date.now()});
    try {await experiment.flush();await engine.current!.execute(run,credential,index,evaluationOnly,observer.signal,observer.onEvent);}
    catch {setRunError('The run could not be saved or completed. Resolve the persistence error before retrying.');}
    finally {experimentExecution.finish(observer);batchLock.current=false;setBatchRunning(false);setPendingRetry(undefined);}
  }
  const participantControls = (
    <Stack gap={1}>
      {participants.map(({ expert, resolved, providerName, selected, verified }, index) => {
        const detailsId = "playground-participant-details-" + index;
        return (
          <Paper key={expert.id} variant="outlined"
            sx={{ px: 1, bgcolor: "background.paper", borderColor: selected ? "primary.main" : "divider" }}>
            <FormControlLabel
              disableTypography
              sx={{ m: 0, width: "100%", py: 0.75, pr: 0.5, overflowWrap: "anywhere" }}
              control={
                <Checkbox size="small" checked={selected} disabled={active}
                  inputProps={{ "aria-label": expert.name, "aria-describedby": detailsId }}
                  onChange={() => setExcludedExpertIds(current => toggleId(current, expert.id))} />
              }
              label={
                <Box component="span" sx={{ display: "grid", minWidth: 0, gap: 0.25 }}>
                  <Typography component="span" variant="subtitle2">{expert.name}</Typography>
                  <Box component="span" id={detailsId} sx={{ display: "grid", gap: 0.25 }}>
                    <Typography component="span" variant="caption" color="text.secondary">
                      {resolved.model || "Model not selected"} · {providerName}
                    </Typography>
                    <Typography component="span" variant="caption" sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
                      <Box component="span" aria-hidden="true" sx={{
                        width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                        bgcolor: verified ? "success.main" : "error.main",
                      }} />
                      {verified ? "Verified" : "Not verified"}
                    </Typography>
                  </Box>
                </Box>
              }
            />
          </Paper>
        );
      })}
      {!activeExperts.length && <Typography variant="body2" color="text.secondary">No active agents.</Typography>}
    </Stack>
  );
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <WorkspaceShell pages={navigation} selected={tab} onSelect={navigate}
        providerProblem={Object.values(credentialStates).some(configuredProviderProblem)}>
        <Box role="tabpanel" id="panel-monitoring" aria-labelledby="tab-monitoring" hidden={tab !== "monitoring"}>
          {tab === "monitoring" && <MonitoringPage />}
        </Box>
        <Box role="tabpanel" id="panel-reports" aria-labelledby="tab-reports" hidden={tab !== "reports"}>
          {tab === "reports" && <ReportsPage />}
        </Box>
        <Box role="tabpanel" id="panel-lab" aria-labelledby="tab-lab" hidden={tab !== "lab"}>
          <Stack spacing={2} useFlexGap>
            <WorkspaceHeaderSlot module="lab" area="selector">
              <WorkspaceViewTabs scope="labs" label="Labs workspace" views={labsViews}
                value={labsView} change={setLabsView} segmented />
            </WorkspaceHeaderSlot>
            {labsView === "chat" && (
              <WorkspaceHeaderSlot module="lab" area="navigation">
                <WorkspaceViewTabs scope="chat" label="Chat views" views={chatViews}
                  value={chatView} change={setChatView} />
              </WorkspaceHeaderSlot>
            )}
            <Box role="tabpanel" id="labs-panel-playground" aria-labelledby="labs-tab-playground" hidden={labsView !== "playground"}>
              <Stack spacing={2}>
                {experiment.error && <ExperimentPersistenceNotice state={experiment}/>}
                <Box sx={{
                  display: "grid",
                  gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(260px, 1fr) minmax(0, 2fr)" },
                  gap: 2,
                  alignItems: "start",
                }}>
                  <Stack spacing={2} sx={{ minWidth: 0 }}>
                    <BatchTaskList
                      tasks={tasks}
                      onChange={setTasks}
                      active={active}
                      onRunTask={(task) => void launchBatch([task])}
                      disabledReason={sharedDisabledReason}
                      taskDisabledReason={(task) => taskReadiness([task])}
                      selection={{
                        excludedIds: excludedTaskIds,
                        onToggle: (id) =>
                          setExcludedTaskIds((current) => toggleId(current, id)),
                      }}
                    />
                    {mode === "manual" ? <Section title="Participating Experts" actions={
                      <IconButton size="small" aria-label="Create agent in Agents" onClick={() => {
                        document.getElementById("tab-agents")?.focus();
                        navigate("agents");
                        openArchitect("playground");
                      }}>
                        <Add fontSize="small" />
                      </IconButton>
                    }>
                      {participantControls}
                    </Section> : <Section title="Instruction source"><TextField select fullWidth size="small" label="Agent instructions" value={source?.id??""} disabled={active} onChange={e=>experiment.field("routingExpertId")(e.target.value)}>
                      {activeExperts.map(agent=><MenuItem key={agent.id} value={agent.id}>{agent.name}</MenuItem>)}
                    </TextField></Section>}
                    <Section title="Run Mode">
                      <TextField select fullWidth size="small" label="Execution mode" value={mode} disabled={active || experiment.loading} onChange={e=>experiment.field("routingMode")(e.target.value as typeof mode)}>
                        {Object.entries(strategyNames).map(([value,label])=><MenuItem key={value} value={value}>{label}</MenuItem>)}
                      </TextField>
                      {mode!=="manual" && <Stack spacing={0.5} sx={{py:1}}>
                        <Typography variant="body2">{strategySummary(automaticRouting)}</Typography>
                        <Typography role="status" variant="caption">{routingIssue || "Ready"}</Typography>
                        <Button size="small" sx={{alignSelf:"start"}} onClick={()=>{setProviderView("strategies");navigate("settings");}}>Configure strategy</Button>
                      </Stack>}
                      <RadioGroup
                        aria-label="Run Mode"
                        value={runMode}
                        onChange={(_, value) =>
                          setRunMode(value === "all" ? "all" : "selected")
                        }
                      >
                        <FormControlLabel
                          value="selected"
                          control={<Radio />}
                          label={`Run selected tasks (${selectedTasks.length})`}
                          disabled={active}
                        />
                        <FormControlLabel
                          value="all"
                          control={<Radio />}
                          label={`Run all tasks (${tasks.length})`}
                          disabled={active}
                        />
                      </RadioGroup>
                      <Tooltip describeChild title={batchDisabledReason}>
                        <Box component="span" sx={{ display: "block", mt: 1.5 }}
                          tabIndex={batchDisabledReason ? 0 : undefined}
                          role={batchDisabledReason ? "group" : undefined}
                          aria-label={batchDisabledReason ? "Run Experiment unavailable" : undefined}
                          aria-describedby={batchDisabledReason ? "batch-disabled-reason" : undefined}>
                          <Button fullWidth variant="contained" startIcon={<PlayArrow />} sx={{ py: 1.15 }}
                            disabled={!!batchDisabledReason}
                            aria-describedby={batchDisabledReason ? "batch-disabled-reason" : undefined}
                            onClick={() => void launchBatch(batchTasks)}>
                            Run Experiment
                          </Button>
                        </Box>
                      </Tooltip>
                      {batchRunning && <Button size="small" onClick={experimentExecution.stop}>Stop</Button>}
                      {batchRunning && (
                        <Typography variant="body2" role="status" mt={1}>
                          Running tasks in order…
                        </Typography>
                      )}
                      {batchDisabledReason && (
                        <Typography id="batch-disabled-reason" variant="body2" color="text.secondary" mt={1} aria-live="polite">
                          {batchDisabledReason}
                        </Typography>
                      )}
                      {runError && (
                        <Alert severity="error" sx={{ mt: 1 }}>
                          {runError}
                        </Alert>
                      )}
                    </Section>
                  </Stack>
                  <Box sx={{ minWidth: 0 }}>
                    <Section>
                      <ExperimentResults progress={experimentExecution.progress} pendingRetry={pendingRetry} key={experiment.selected} runs={allRuns} onDelete={experiment.deleteRun}
                        clearResults={{ disabled: active || !runs.length, onRequest: () => setClearOpen(true) }} renderRun={(run,resultIds,onDelete,onDetailsOpen)=>(run.snapshot.routing ? <RoutedResult run={run} onDetailsOpen={onDetailsOpen} onDelete={active || experiment.historicalRuns.includes(run)?undefined:onDelete}/> :
                          <RunView
                            key={run.id}
                            run={run}
                            resultIds={resultIds}
                            pendingRetry={pendingRetry?.runId === run.id ? pendingRetry : undefined}
                            onDetailsOpen={onDetailsOpen}
                            onDelete={experiment.historicalRuns.includes(run) ? undefined : onDelete}
                            disabled={active || experiment.historicalRuns.includes(run)}
                            historical={experiment.historicalRuns.includes(run)}
                            credential={credential}
                            registry={registry}
                            refresh={() => {redraw(n=>n+1);void experiment.checkpoint(run).catch(()=>{});}}
                            retry={(index) =>
                              void retrySavedRun(run, index)
                            }
                            retryEvaluation={() =>
                              void retrySavedRun(
                                run,
                                undefined,
                                true,
                              )
                            }
                          />
                        )}/>
                    </Section>
                  </Box>
                </Box>
              </Stack>
            </Box>
            <Box role="tabpanel" id="labs-panel-chat" aria-labelledby="labs-tab-chat" hidden={labsView !== "chat"}>
              <Box role="tabpanel" id="chat-panel-conversations" aria-labelledby="chat-tab-conversations" hidden={chatView !== "conversations"}>
                {(conversationsOpened || conversationsVisible) && (
                  <KnowledgeChatWorkspace visible={conversationsVisible}
                    workers={workers} profileRevision={profileRevision} sessionsRevision={sessionsRevision}
                    sessionListRequests={week3SessionRequests}
                    onSessionsChanged={() => setSessionsRevision(current => current + 1)}
                    onProfilesChanged={() => setProfileRevision(current => current + 1)}
                    toolRegistry={toolRegistry} registry={registry} openAIModel={openAIModel}
                    systemModel={systemChat} />
                )}
              </Box>
              {knowledgeOpened || knowledgeVisible ? <KnowledgeBaseWorkspace registry={registry} defaultModel={openAIModel}
                answerAssignment={aiConfiguration?.assignments.knowledgeAnswer ?? null}
                embeddingAssignment={aiConfiguration?.assignments.embeddings ?? null}
                active={knowledgeVisible} view={chatView === "conversations" ? null : chatView} /> :
                Object.keys(chatViews).filter(view => view !== "conversations").map(view =>
                  <Box key={view} role="tabpanel" id={`chat-panel-${view}`} aria-labelledby={`chat-tab-${view}`} hidden />)}
            </Box>
          </Stack>
        </Box>

        <Box role="tabpanel" id="panel-ai-configuration" aria-labelledby="tab-ai-configuration" hidden={tab !== "ai-configuration"}>
          {tab === "ai-configuration" && (aiConfiguration
            ? <AiConfigurationPage configuration={aiConfiguration} registry={registry} onChange={value =>
                setAiConfiguration(previous => !previous || value.revision >= previous.revision ? value : previous)} />
            : aiConfigurationLoadError
              ? <Alert severity="error" action={<Button color="inherit" onClick={() => setAiConfigurationLoadAttempt(value => value + 1)}>Retry</Button>}>Could not load AI Configuration.</Alert>
              : <Typography role="status">Loading AI Configuration…</Typography>)}
        </Box>

        <Box
          role="tabpanel"
          id="panel-agents"
          aria-labelledby="tab-agents"
          hidden={tab !== "agents"}
        >
          <Stack spacing={2}>
            {experiment.loading && experts.length === 0 && tab === "agents" ? (
              <Typography role="status">Loading agents…</Typography>
            ) : experts.length === 0 ? (
              <Paper variant="outlined" sx={{ px: 2, py: { xs: 6, md: 10 } }}>
                <Stack alignItems="center" spacing={1.5} textAlign="center">
                  <SmartToyOutlined color="primary" />
                  <Typography variant="h5" component="h2">
                    No agents yet
                  </Typography>
                  <Typography color="text.secondary">
                    Create your first agent to start building your team.
                  </Typography>
                  <Button
                    variant="contained"
                    startIcon={<Add />}
                    disabled={generating}
                    onClick={() => openArchitect()}
                  >
                    Create Agent
                  </Button>
                </Stack>
              </Paper>
            ) : (
              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: {
                    xs: "minmax(0, 1fr)",
                    md: "minmax(240px, 27%) minmax(0, 1fr)",
                  },
                  gap: 2,
                  alignItems: "start",
                }}
              >
                <Section title={`Agents (${experts.length})`} actions={
                  <Tooltip title="Create Agent">
                    <IconButton size="small" aria-label="Create Agent" disabled={generating}
                      onClick={() => openArchitect()}>
                      <Add fontSize="small" />
                    </IconButton>
                  </Tooltip>
                }>
                  <List disablePadding aria-label="Agents">
                    {experts.map((expert) => (
                      <ListItem
                        key={expert.id}
                        disablePadding
                        sx={{
                          alignItems: "center", borderRadius: 2, my: 0.5, pr: 0.5,
                          bgcolor: editing?.id === expert.id ? "action.selected" : undefined,
                          "&:hover, &:focus-within": { bgcolor: "action.hover" },
                          ...(editing?.id === expert.id && {
                            "&:hover, &:focus-within": { bgcolor: "action.selected" },
                          }),
                        }}
                      >
                        <ListItemButton
                          selected={editing?.id === expert.id}
                          aria-current={
                            editing?.id === expert.id ? "true" : undefined
                          }
                          onClick={() =>
                            requestAgentAction({
                              id: expert.id,
                              kind: "select",
                            })
                          }
                          sx={{
                            minWidth: 0,
                            px: 1,
                            borderRadius: 2,
                            "&:hover, &.Mui-selected, &.Mui-selected:hover": { bgcolor: "transparent" },
                          }}
                        >
                          <ListItemIcon sx={{ minWidth: 30 }}>
                            <SmartToyOutlined
                              color="primary"
                              fontSize="small"
                            />
                          </ListItemIcon>
                          <ListItemText
                            primary={expert.name}
                            secondary={expert.roleLabel}
                            sx={{ overflowWrap: "anywhere" }}
                          />
                        </ListItemButton>
                        <Stack direction="row" sx={{ flexShrink: 0, alignSelf: "center" }}>
                          <Tooltip title="Copy agent">
                            <IconButton size="small" aria-label={`Copy ${expert.name}`}
                              onClick={() => requestAgentAction({ id: expert.id, kind: "duplicate" })}>
                              <ContentCopyOutlined fontSize="small" />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Delete agent">
                            <IconButton size="small" color="error" aria-label={`Delete ${expert.name}`}
                              onClick={() => setAgentToDeleteId(expert.id)}>
                              <DeleteOutline fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </Stack>
                      </ListItem>
                    ))}
                  </List>
                </Section>
                {editing && (
                  <Paper variant="outlined" component="section" aria-labelledby="agent-details-title" sx={{ minWidth: 0 }}>
                    <Box component="header" sx={{
                      display: "grid",
                      gridTemplateColumns: { xs: "minmax(0, 1fr)", sm: "minmax(0, 1fr) auto minmax(0, 1fr)" },
                      alignItems: "center", gap: 1, p: 2, borderBottom: 1, borderColor: "divider",
                    }}>
                      <Typography id="agent-details-title" variant="h5" component="h2" sx={{
                        display: "flex", alignItems: "center", gap: 1, minWidth: 0,
                        "& .MuiSvgIcon-root": { flexShrink: 0 },
                      }}>
                        <SmartToyOutlined color="primary" />
                        <Box component="span" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>{editing.name}</Box>
                      </Typography>
                      <WorkspaceTabs value={agentTab}
                        onChange={(_, next: "general" | "params") => setAgentTab(next)}
                        aria-label="Agent details">
                        <WorkspaceTab id="agent-general-tab" aria-controls="agent-general-panel" value="general"
                          icon={<SmartToyOutlined fontSize="small" />} label="General" />
                        <WorkspaceTab id="agent-params-tab" aria-controls="agent-params-panel" value="params"
                          icon={<TuneOutlined fontSize="small" />} label="Params" />
                      </WorkspaceTabs>
                    </Box>
                    <Box sx={{ p: { xs: 2, md: 3 } }} key={editorRevision}>
                      <Box
                        role="tabpanel"
                        id="agent-general-panel"
                        aria-labelledby="agent-general-tab"
                        hidden={agentTab !== "general"}
                      >
                        <Stack spacing={2}>
                          <TextField
                            label="Name"
                            required
                            value={editing.name}
                            onChange={(e) =>
                              setEditing({ ...editing, name: e.target.value })
                            }
                          />
                          <TextField
                            label="Role"
                            value={editing.roleLabel ?? ""}
                            onChange={(event) =>
                              setEditing({
                                ...editing,
                                roleLabel: event.target.value,
                              })
                            }
                          />
                          <TextField
                            label="Description"
                            required
                            multiline
                            rows={5}
                            sx={{
                              "& textarea:not([aria-hidden='true'])": {
                                overflowY: "auto",
                              },
                            }}
                            value={editing.rolePrompt}
                            onChange={(event) =>
                              setEditing({
                                ...editing,
                                rolePrompt: event.target.value,
                              })
                            }
                            helperText="These instructions define the agent’s role in an experiment."
                          />
                          <Stack
                            direction={{ xs: "column", sm: "row" }}
                            gap={2}
                            sx={{ "& > *": { flex: 1 } }}
                          >
                            <ProviderField registry={registry} value={editing.provider??""}
                              onChange={id=>{if(id!==editing.provider)setRequireExpertModel(true);setEditing(selectExpertProvider(editing,id));}}/>
                            <ModelField
                              registry={registry}
                              providerId={editing.provider}
                              label="Model"
                              value={editing.model}
                              inherit={
                                !requireExpertModel &&
                                !!editing.provider &&
                                editing.provider === providerId
                              }
                              onChange={(v) => {
                                setRequireExpertModel(false);
                                setEditing({
                                  ...editing,
                                  model: v,
                                });
                              }}
                            />
                          </Stack>
                          {(editing.provider === "opencode-console") &&
                            !registry.capabilitiesFor(
                              editing.provider,
                              editing.model,
                            ) && (
                              <Alert severity="info">
                                Model capabilities must be discovered before
                                execution.
                              </Alert>
                            )}
                          <FormControlLabel
                            control={
                              <Switch
                                checked={draftActive}
                                onChange={(_, checked) =>
                                  setDraftActive(checked)
                                }
                              />
                            }
                            label="Active (available in experiments)"
                          />
                        </Stack>
                      </Box>
                      <Box
                        role="tabpanel"
                        id="agent-params-panel"
                        aria-labelledby="agent-params-tab"
                        hidden={agentTab !== "params"}
                      >
                        <ModelParametersEditor key={editing.id} registry={registry}
                          model={resolveExpert(editing, model, providerId).model}
                          settings={editing} onChange={settings => setEditing({ ...editing, ...settings })} />
                      </Box>
                      <Stack
                        direction="row"
                        flexWrap="wrap"
                        justifyContent="flex-end"
                        gap={1}
                        sx={{ mt: 2 }}
                      >
                        {((requireExpertModel && !editing.model) ||
                          expertSettingsError(
                            editing,
                            model,
                            registry,
                            providerId,
                          )) && (
                          <Typography
                            role="status"
                            color="error"
                            variant="body2"
                            sx={{ flexBasis: "100%" }}
                          >
                            {requireExpertModel && !editing.model
                              ? "Select a model for the selected provider."
                              : expertSettingsError(
                                  editing,
                                  model,
                                  registry,
                                  providerId,
                                )}
                          </Typography>
                        )}
                        <Button
                          onClick={() =>
                            editAgent(
                              experts.find(
                                (agent) => agent.id === editing.id,
                              ) ?? null,
                            )
                          }
                        >
                          Cancel Changes
                        </Button>
                        <Button
                          variant="contained"
                          disabled={
                            !editingDirty ||
                            (requireExpertModel && !editing.model) ||
                            !!expertSettingsError(
                              editing,
                              model,
                              registry,
                              providerId,
                            )
                          }
                          onClick={() => {
                            setExperts((current) =>
                              current.map((agent) =>
                                agent.id === editing.id
                                  ? structuredClone(editing)
                                  : agent,
                              ),
                            );
                            setInactiveIds((current) => {
                              const wasActive = !current.includes(editing.id);
                              return wasActive === draftActive
                                ? current
                                : toggleId(current, editing.id);
                            });
                          }}
                        >
                          Save
                        </Button>
                      </Stack>
                    </Box>
                  </Paper>
                )}
              </Box>
            )}
            {generationAttempts.length > 0 && (
              <Typography variant="caption" color="text.secondary">
                Architect usage: {usage(generationAttempts)} ·{" "}
                {seconds(
                  generationAttempts.reduce(
                    (total, attempt) => total + attempt.ms,
                    0,
                  ),
                )}
              </Typography>
            )}
          </Stack>
        </Box>
        <Box
          role="tabpanel"
          id="panel-users"
          aria-labelledby="tab-users"
          hidden={tab !== "users"}
        >
          <UsersPage sessionsRevision={sessionsRevision} profilesRevision={profileRevision} onProfileMutationStart={()=>week3SessionRequests.invalidate()} onProfileMutationSettled={()=>{week3SessionRequests.invalidate();setProfileRevision(current=>current+1);setSessionsRevision(current=>current+1);}} onProfilesChanged={()=>{week3SessionRequests.invalidate();setProfileRevision(current=>current+1);setSessionsRevision(current=>current+1);}} />
        </Box>
        <Box
          role="tabpanel"
          id="panel-tools"
          aria-labelledby="tab-tools"
          hidden={tab !== "tools"}
        >
          <ToolsPage visible={tab === "tools"} agents={experts} toolRegistry={toolRegistry} />
        </Box>
        <Box
          role="tabpanel"
          id="panel-worker"
          aria-labelledby="tab-worker"
          hidden={tab !== "worker"}
        >
          {!editorOpen ? null : workerLoading ? <Typography role="status">Loading Worker templates…</Typography> : workerLoadError ? <Alert severity="error" action={<Button onClick={()=>setWorkerLoadAttempt(n=>n+1)}>Retry</Button>}>{workerLoadError}</Alert> : !loadedEditor ? null : <WorkerTemplates workers={workers} onChange={setWorkers} />}
        </Box>
        <Box role="tabpanel" id="panel-scheduler" aria-labelledby="tab-scheduler" hidden={tab !== "scheduler"}>
          {tab === "scheduler" && <SchedulerWorkspace registry={registry} />}
        </Box>
        <Box
          role="tabpanel"
          id="panel-settings"
          aria-labelledby="tab-settings"
          hidden={tab !== "settings"}
        >
          <WorkspaceViewTabs scope="providers" label="Provider views" views={{settings:"Settings",strategies:"Strategies"}} value={providerView} change={setProviderView}/>
          <Box role="tabpanel" id="providers-panel-settings" aria-labelledby="providers-tab-settings" hidden={providerView!=="settings"}>
          <Providers
            model={openAIModel}
            openAIKeyPresent={!!key.trim()}
            registry={registry}
            adapter={adapter}
            keys={{ openai: key, ...openCodeKeys, gemini: geminiKey }}
            referencedProviders={experts.flatMap((expert) =>
              expert.provider ? [expert.provider] : [],
            )}
            onDiscovery={() => redraw((n) => n + 1)}
            onSaveBuiltin={(id, value, selectedModel, verified) => {
              if (id === "openai") {
                if (value !== connectionController.getKey())
                  connectionController.updateKey(value);
                if (selectedModel && selectedModel !== openAIModel) {
                  connectionController.invalidate();
                  setOpenAIModel(selectedModel);
                }
                if (verified) connectionController.adoptVerified(value);
                else if (verification !== "unverified")
                  connectionController.invalidate();
              } else if (id === "gemini") setGeminiKey(value);
              else setOpenCodeKeys((current) => ({ ...current, [id]: value }));
            }}
          />
          </Box>
          {providerView==="strategies" && <Box role="tabpanel" id="providers-panel-strategies" aria-labelledby="providers-tab-strategies"><RoutingStrategies registry={registry} settings={strategies}/></Box>}
        </Box>

        <Dialog
          open={clearOpen}
          onClose={() => {if(!experiment.saving)setClearOpen(false);}}
          aria-labelledby="clear-results-title"
        >
          <DialogTitle id="clear-results-title">Clear Results?</DialogTitle>
          <DialogContent>
            <Typography>
              Delete all {runs.length} current runs and their results? Earlier experiment history, expert configurations and tasks will be kept.
            </Typography>
            {experiment.error && <Alert severity="error">{experiment.error}</Alert>}
          </DialogContent>
          <DialogActions>
            <Button disabled={!!experiment.saving} onClick={() => setClearOpen(false)}>Cancel</Button>
            <Button
              color="error"
              variant="contained"
              disabled={active || !!experiment.saving}
              onClick={() => {
                void experiment.clear().then(()=>{setRunError("");setClearOpen(false);}).catch(()=>{});
              }}
            >
              Clear Results
            </Button>
          </DialogActions>
        </Dialog>
        <Dialog
          open={addOpen}
          aria-labelledby="add-agent-title"
          onClose={() => {
            if (!generating) setAddOpen(false);
          }}
          fullWidth
          maxWidth="sm"
        >
          <DialogTitle id="add-agent-title">
            Add Agent
            <IconButton
              aria-label="Close Add Agent"
              disabled={!!generating}
              onClick={() => setAddOpen(false)}
              sx={{ float: "right" }}
            >
              <Close />
            </IconButton>
          </DialogTitle>
          <DialogContent>
            <Stack spacing={2} sx={{my:2}}>
              <Typography variant="subtitle2">Agent generation model</Typography>
              <ProviderField registry={registry} value={architectProvider} onChange={provider=>setGenerationBase({provider,model:'',maxTokens:4096})}/>
              <ModelField label="Generation model" registry={registry} providerId={architectProvider} value={generationSettings.model} onChange={model=>{setGenerationBase({...generationSettings,model});if(architectProvider==='openai')setOpenAIModel(model);}}/>
              <ModelParametersEditor registry={registry} settings={generationSettings}
                onChange={setGenerationBase} label="Generation model parameters" />
            </Stack>
            <Stack
              direction="row"
              spacing={0.5}
              alignItems="center"
              sx={{ mb: 1 }}
            >
              <Typography
                component="label"
                htmlFor="agent-instructions"
                variant="subtitle2"
              >
                Describe one or more agents...
              </Typography>
              <Tooltip
                open={creationHelpOpen}
                onOpen={() => setCreationHelpOpen(true)}
                onClose={() => setCreationHelpOpen(false)}
                describeChild
                title={
                  <Box>
                    <Typography variant="subtitle2">
                      How to create agents
                    </Typography>
                    <Typography variant="caption" component="p">
                      Describe one or more agents in natural language. The
                      Architect will determine how many agents to create.
                    </Typography>
                    <Box component="ul" sx={{ my: 0.5, pl: 2 }}>
                      <li>Create a philosopher agent.</li>
                      <li>
                        Create two agents: a mathematician and a philosopher.
                        Give each a distinct role and expertise.
                      </li>
                    </Box>
                  </Box>
                }
              >
                <IconButton
                  size="small"
                  aria-label="How to create agents"
                  onClick={() => setCreationHelpOpen(true)}
                >
                  <InfoOutlined fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
            <TextField
              id="agent-instructions"
              autoFocus
              multiline
              minRows={4}
              disabled={generating}
              value={addText}
              onChange={(event) => setAddText(event.target.value)}
            />
            {generationError && (
              <Alert severity="error" sx={{ mt: 2 }}>
                {generationError}
              </Alert>
            )}
            {generationProblem ? (
              <Alert severity="info" sx={{ mt: 2 }}>
                {generationProblem}
              </Alert>
            ) : null}
          </DialogContent>
          <DialogActions>
            <Button disabled={!!generating} onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="contained"
              disabled={!!generating || !addText.trim() || !!generationProblem}
              onClick={() => void generate()}
            >
              {generating ? "Generating…" : "Create Agents"}
            </Button>
          </DialogActions>
        </Dialog>
        <Dialog
          open={pendingAgentAction !== null}
          onClose={() => setPendingAgentAction(null)}
          aria-labelledby="switch-agent-title"
        >
          <DialogTitle id="switch-agent-title">
            Discard unsaved agent changes?
          </DialogTitle>
          <DialogContent>
            <Typography>
              Opening another agent will discard changes to the current draft.
            </Typography>
          </DialogContent>
          <DialogActions>
            <Button autoFocus onClick={() => setPendingAgentAction(null)}>
              Keep Editing
            </Button>
            <Button
              onClick={() => {
                if (pendingAgentAction) applyAgentAction(pendingAgentAction);
                setPendingAgentAction(null);
              }}
            >
              Discard and Switch
            </Button>
          </DialogActions>
        </Dialog>
        <Dialog
          open={!!agentToDelete}
          onClose={() => setAgentToDeleteId(null)}
          aria-labelledby="delete-agent-title"
        >
          <DialogTitle id="delete-agent-title">Delete agent?</DialogTitle>
          <DialogContent>
            <Typography>Remove {agentToDelete?.name} from the team?</Typography>
            {editingDirty && editing?.id === agentToDeleteId && (
              <Typography sx={{ mt: 1 }}>Deleting this agent also discards its unsaved changes.</Typography>
            )}
          </DialogContent>
          <DialogActions>
            <Button autoFocus onClick={() => setAgentToDeleteId(null)}>
              Cancel
            </Button>
            <Button
              color="error"
              onClick={() => {
                if (agentToDelete) deleteAgent(agentToDelete.id);
              }}
            >
              Delete agent
            </Button>
          </DialogActions>
        </Dialog>
      </WorkspaceShell>
    </ThemeProvider>
  );
}
