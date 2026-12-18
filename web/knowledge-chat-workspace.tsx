import {useExecutionProgress} from "./execution-progress";
import { readParameterRows } from "../shared/api-parameters";
import { managerParameterProblem } from "../shared/manager-llm-adapter";
import { ModelParametersEditor, ModelSettingsDialog } from "./model-parameters-editor";
import { requiresProviderKey, isCredentialProvider } from "../shared/active-providers";
import { aiAssignmentProblem } from "../shared/ai-configuration-capabilities";
import { initializeChatRagSettings, useChatRagSettings } from "./conversational-rag-settings";
import { appConfig } from "../shared/app-config.ts";
import {ProviderField,CatalogModelField} from "./model-field";
import { refreshResourceNotifications } from "./notification-center";
import {SessionTools,useSessionToolJournal} from "./session-tool-journal";
import { SessionMcpTools } from "./session-mcp-tools";
import { usePolicyStatus, ChatInvariants, invariantRequest, InvariantRequestError, InvariantNotice } from './chat-invariants';
import { readSessionSelection, resolveWorkerSelection, writeSessionSelection, type SessionSelection } from './session-selection';
import { eventRunId, mergeHistoryPages, prependedScrollTop } from './history-pagination';
import { sessionLimitOnClose } from "./session-limit";
import { SessionStatsPanel, SessionStatsContent, SessionStatsFrame, sessionChatColumns } from "./session-stats-panel";
import { restoreSessionModelPair, type SessionModelPair } from "./session-model-selection";
import { ChatComposer } from "./chat-composer";
import { TopicCardsPanel } from "./topic-cards-panel";
import { ChatRunLog } from "./chat-run-log";
import { contextPhaseLabel } from "../shared/context-compaction";
import { createAndSelectSession } from "./session-creation";
import { EmptySessionChat, SessionCreateButton } from "./session-empty-state";
import { NewSessionDialog } from "./new-session-dialog";
import { WorkerSessionPreview, workerStateLabels, type WorkerTemplate } from './worker-ui';
import { createWorkerSession, deleteWorkerSession, renameWorkerSession, listWorkerSessions, type WorkerSession } from '../shared/worker-api';
import { loadProfiles, type ContextProfile } from "./users-page";
import { profileName } from './profile-session-utils';
import { SessionListRequests } from './session-list-requests';
import type { ModelRequestMeter } from "../shared/token-meter";
import { isWeek2Provider as isConversationProvider, unsupportedWeek2ProviderMessage as unsupportedConversationProviderMessage } from "./week2-provider";
import { AnimatedActionsToggle, useAnimatedActions } from "./grand-finale/AnimatedActionManager";
import { SessionDeletion } from "./session-deletion";
import { SessionRow, type SessionActivity } from "./session-row";
import { submitSession } from "./session-send";
import { instructionOutcomeNotice } from './instruction-turn-flow';
import { HabitsConfirmationCard, createHabitsDecision, decisionNotice, proposalIsActionable, scheduleProposalExpiry, type HabitsProposal } from './habits-confirmation-card';
import { credentials } from "./saved-credentials";
import { restoreHistory } from "../shared/conversation-history";
import * as week3Api from "../shared/week3-session-api";
import { DEFAULT_SHORT_TERM_TOKEN_BUDGET, type MemorySnapshot } from '../shared/session-memory';
import { SessionMemoryCard } from './session-memory-card';
import { estimateMemoryTokenStats, type MemoryTokenCache, type MemoryTokenStats } from './memory-token-stats';
import { useCallback, useLayoutEffect, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import {
  Alert,
  Box,
  Button,
  GlobalStyles,
  IconButton,
  Menu,
  MenuItem,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Divider,
  List,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import type { ProviderRegistry } from "../shared/provider-registry";
import type { ToolRegistry } from "../shared/tool-runtime";
import type { ManagerConversationState } from "../shared/manager-agent";
import type { ToolExecutionType } from "../shared/tool-execution-type";
import { toolExecutionTypeMeta } from "../shared/tool-execution-type";


export type TimelineEvent =
  | { kind: "metering"; id: string; createdAt: number; runId: string; meter: ModelRequestMeter }
  | {
      kind: "message";
      id: string;
      createdAt: number;
      role: "user" | "assistant" | "system";
      text: string;
      rag?: import("./knowledge-history-details").HistoryRecord;
      blocked?: true;
      runId: string;
    }
  | {
      kind: "tool";
      id: string;
      createdAt: number;
      runId: string;
      toolId: string;
      toolName: string;
      toolCallId?: string;
      executionType?: ToolExecutionType;
      status: ManagerConversationState["toolExecutions"][number]["status"];
      arguments: unknown;
      output?: unknown;
      error?: string;
      durationMs: number;
      category: "TOOL";
    }
  | {
      kind: "manager";
      id: string;
      createdAt: number;
      runId: string;
      category: "MANAGER" | "SYSTEM";
      status: "pending" | "running" | "completed" | "failed" | "incomplete";
      description: string;
    };

export const technicalEventMaxWidth = { xs: "100%", md: "70%" } as const;

export function timelineToolCategoryLabel(executionType?: ToolExecutionType): string {
  if (!executionType) return "TOOL";
  return toolExecutionTypeMeta[executionType].label.toUpperCase();
}

export function buildConversationTimeline(
  state: ManagerConversationState | null,
  toolRegistry: ToolRegistry,
): TimelineEvent[] {
  if (!state) return [];
  const messages: TimelineEvent[] = [...state.messages, ...(state.blockedQuestions ?? [])].map((message) => ({
    kind: "message",
    blocked: message.blocked,
    id: message.id,
    createdAt: message.createdAt,
    role: message.role,
    text: message.text,
    rag: message.rag,
    runId: message.runId,
  }));
  const tools: TimelineEvent[] = state.toolExecutions.map((execution) => {
    const registered = toolRegistry.get(execution.toolId);
    return {
      kind: "tool",
      id: execution.id,
      createdAt: execution.startedAt,
      runId: execution.runId,
      toolId: execution.toolId,
      toolName: registered?.name ?? execution.toolId,
      toolCallId: execution.toolCallId,
      executionType: registered?.executionType,
      status: execution.status,
      arguments: execution.arguments,
      output: execution.output,
      error: execution.error,
      durationMs: Math.max(0, (execution.endedAt ?? execution.startedAt) - execution.startedAt),
      category: "TOOL",
    };
  });
  const runs: TimelineEvent[] = state.runs.flatMap((run) => {
    const started: TimelineEvent = {
      kind: "manager",
      id: `${run.id}:start`,
      createdAt: run.startedAt,
      runId: run.id,
      category: "MANAGER",
      status: "running",
      description: "Run started",
    };
    const ended = run.endedAt
      ? {
          kind: "manager" as const,
          id: `${run.id}:end`,
          createdAt: run.endedAt,
          runId: run.id,
          category: (run.status === "failed" ? "SYSTEM" : "MANAGER") as
            | "SYSTEM"
            | "MANAGER",
          status: run.status,
          description: run.status === "failed" ? "Run failed" : "Run completed",
        }
      : undefined;
    if (run.status === 'incomplete') {
      started.status = 'incomplete';
      started.category = 'SYSTEM';
      started.description = 'Run incomplete after interruption';
    }
    return ended ? [started, ended] : [started];
  });
  const runOrder = new Map(state.runs.map((run, index) => [run.id, index]));
  const messageOrder = new Map(state.messages.map((message, index) => [message.id, index]));
  const toolOrder = new Map(state.toolExecutions.map((execution, index) => [execution.id, index]));
  const phase = (event: TimelineEvent): number => {
    if (event.kind === "metering") return 2;
    if (event.kind === "message") return event.role === "user" ? 0 : 3;
    if (event.kind === "tool") return 2;
    return event.id.endsWith(":start") ? 1 : 4;
  };
  const insertionOrder = (event: TimelineEvent): number => {
    if (event.kind === "message") return messageOrder.get(event.id) ?? 0;
    if (event.kind === "tool") return (toolOrder.get(event.id) ?? 0) * 2 + 1;
    if (event.kind === "metering") return (event.meter.toolExecutionOffset ?? 0) * 2;
    return 0;
  };
  const meters: TimelineEvent[] = (state.requestMeters ?? []).map((meter) => ({ kind: 'metering', id: meter.id, createdAt: meter.startedAt, runId: meter.runId, meter }));
  const contexts: TimelineEvent[] = (state.contextEvents ?? []).map((event) => {
    const run = state.runs.find((item) => item.id === event.runId);
    const pending = ['compacting', 'retrying'].includes(event.phase);
    const latest = state.contextEvents?.filter((item) => item.runId === event.runId).at(-1);
    const status = event.phase === 'failed' ? 'failed'
      : pending && run?.status === 'incomplete' ? 'incomplete'
      : pending && run?.status === 'running' && latest?.id === event.id ? 'running' : 'completed';
    return {
      kind: 'manager', id: event.id, createdAt: event.createdAt, runId: event.runId, category: 'SYSTEM', status,
      description: contextPhaseLabel[event.phase] + (event.afterTokens !== undefined
        ? ` · ${event.beforeTokens} → ${event.afterTokens} estimated input tokens` : '') + (event.budget?.requestTokenLimit && event.afterTokens !== undefined && event.afterTokens > event.budget.requestTokenLimit ? ` · Compaction target ${event.budget.requestTokenLimit.toLocaleString('en-US')} not reached` : '') + (event.budget?.limit !== undefined ? ` · Limit ${event.budget.limit.toLocaleString('en-US')}` : '') + (event.budget?.requiredTokens !== undefined ? ` · Required ${event.budget.requiredTokens.toLocaleString('en-US')}` : ''),
    };
  });
  return [...messages, ...tools, ...runs, ...meters, ...contexts].sort(
    (a, b) =>
      a.createdAt - b.createdAt ||
      (runOrder.get(a.runId) ?? 0) - (runOrder.get(b.runId) ?? 0) ||
      phase(a) - phase(b) ||
      insertionOrder(a) - insertionOrder(b),
  );
}

type ConversationWorkspaceProps = {
  visible?: boolean;
  workers?: readonly WorkerTemplate[];
  profileRevision?: number;
  sessionsRevision?: number;
  onSessionsChanged?: () => void;
  onProfilesChanged?: () => void;
  sessionListRequests?: SessionListRequests;
  toolRegistry: ToolRegistry;
  registry: ProviderRegistry;
  openAIModel: string;
  systemModel?: SessionModelPair | null;
};

export function SessionListErrorNotice({message,onRetry}:{message:string;onRetry:()=>void}) {
  return <Alert severity="error" action={<Button onClick={onRetry}>Retry</Button>}>{message}</Alert>;
}

export function KnowledgeChatWorkspace(props: ConversationWorkspaceProps) {
  const visible = props.visible ?? true;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [sessionsExpanded, setSessionsExpanded] = useState(false);
  const sidebarId = useId();
  const actions = useAnimatedActions(visible, sessionsExpanded);
  const { listSessions, createSession: persistSession, renameSession, emptySession, deleteSession } = week3Api;
  const [sessions, setSessions] = useState<ManagerConversationState[]>([]);
  const [sessionProfiles, setSessionProfiles] = useState<Record<string, string | undefined>>({});
  const [profiles, setProfiles] = useState<ContextProfile[]>([]);
  const [profilesError, setProfilesError] = useState(false);
  const [profilesAttempt, setProfilesAttempt] = useState(0);
  const [localListRequests] = useState(() => new SessionListRequests());
  const listRequests = props.sessionListRequests ?? localListRequests;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sessionActivity,setSessionActivity] = useState<Record<string,SessionActivity>>({});
  const updateActivity = useCallback((sessionId:string,activity?:SessionActivity) => {
    setSessionActivity(current=>{
      if (current[sessionId] === activity) return current;
      const next = {...current};
      if (activity) next[sessionId] = activity;
      else delete next[sessionId];
      return next;
    });
  },[]);
  const [workerSessions, setWorkerSessions] = useState<WorkerSession[]>([]);
  const [workerListError,setWorkerListError] = useState('');
  const [workerListLoading,setWorkerListLoading] = useState(true);
  const [workerListAttempt,setWorkerListAttempt] = useState(0);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const [workerListResolved, setWorkerListResolved] = useState(false);
  const selectedIntent = useRef<SessionSelection | null | undefined>(undefined);
  if (selectedIntent.current === undefined) {
    try { selectedIntent.current = readSessionSelection(localStorage); }
    catch { selectedIntent.current = null; }
  }
  const recordSelection = (selection: SessionSelection | null) => {
    selectedIntent.current = selection;
    if (visibleRef.current) { try { writeSessionSelection(localStorage, selection); } catch { /* storage unavailable */ } }
  };
  const workerListGeneration=useRef(0);
  useEffect(()=>{if (!visible) return; let active=true;const generation=++workerListGeneration.current;setWorkerListLoading(true);setWorkerListError('');listWorkerSessions().then(items=>{if(active && generation===workerListGeneration.current){setWorkerSessions(items);
    const resolution = resolveWorkerSelection(selectedIntent.current, items.map(item=>item.id));
    if (resolution.kind === 'select') setSelectedWorkerId(resolution.id);
    else if (resolution.kind === 'missing') { recordSelection(null); setSelectedWorkerId(null); }
    else setSelectedWorkerId(current=>current && items.some(item=>item.id===current)?current:null);
    setWorkerListResolved(true);}}).catch(()=>{if(active && generation===workerListGeneration.current)setWorkerListError('Could not load Worker sessions.');}).finally(()=>{if(active && generation===workerListGeneration.current)setWorkerListLoading(false);});return()=>{active=false;};},[props.profileRevision,props.sessionsRevision,workerListAttempt,visible]);
  const [proposalSwitchNotice,setProposalSwitchNotice]=useState('');
  const [context, setContext] = useState<{ id: string; x: number; y: number; worker?: boolean } | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionSelection | null>(null);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [listError, setListError] = useState('');
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const saveLock = useRef(false);
  const [chatDeletion] = useState(() => new SessionDeletion(async id=>{
    listRequests.invalidate();
    try { await deleteSession(id); }
    finally { listRequests.invalidate(); setLoadAttempt(n=>n+1); }
  }, (id) => {
    actions.emit("CHAT_DELETED", id);
    setSessions((current) => current.filter((session) => session.conversation.id !== id));
    setSessionProfiles(current=>{const next={...current};delete next[id];return next;});
    props.onSessionsChanged?.();
    setSelectedId(current=>current===id ? null : current);
  }));
  const [workerDeletion] = useState(() => new SessionDeletion(deleteWorkerSession, id => {
    actions.emit("CHAT_DELETED", `worker-${id}`);
    workerListGeneration.current++;
    setWorkerListLoading(false);
    setWorkerSessions(current => current.filter(item => item.id !== id));
    setSelectedWorkerId(current => current === id ? null : current);
    if (selectedIntent.current?.type === 'worker' && selectedIntent.current.id === id) recordSelection(null);
    props.onSessionsChanged?.();
  }));
  const chatDeleteState = useSyncExternalStore(chatDeletion.subscribe, chatDeletion.getSnapshot, chatDeletion.getSnapshot);
  const workerDeleteState = useSyncExternalStore(workerDeletion.subscribe, workerDeletion.getSnapshot, workerDeletion.getSnapshot);
  const deletion = workerDeleteState.target ? workerDeletion : chatDeletion;
  const deleteState = workerDeleteState.target ? workerDeleteState : chatDeleteState;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    if(!loaded)setLoading(true);
    setListError('');
    void listRequests.load(listSessions, (items) => {
      if (!active) return;
      setSessions(current=>items.map(item=>current.find(session=>session.conversation.id===item.id) ?? emptySession(item)));
      setSessionProfiles(Object.fromEntries(items.map(item=>[item.id,item.profileId])));
      setLoaded(true);
      let last:string|null=null;
      try {last=localStorage.getItem('expert-lab:d11:week3:last-session');} catch { /* storage may be unavailable */ }
      const preferred = selectedIntent.current?.type === 'chat' ? selectedIntent.current.id : last;
      const selected=items.find(item=>item.id===preferred) ?? [...items].sort((a,b)=>(b.updatedAt || b.createdAt)-(a.updatedAt || a.createdAt))[0];
      setSelectedId(current=>items.some(item=>item.id===current) ? current : selected?.id ?? null);
      setLoading(false);
    }, () => {
      if (active) { setListError("Could not load sessions. Check the local backend and retry."); setLoading(false); }
    });
    return () => { active = false; listRequests.invalidate(); };
  }, [loadAttempt,props.profileRevision, props.sessionsRevision, visible]);
  useEffect(()=>{
    if (!visible) return;
    let active=true;setProfiles([]);setProfilesError(false);
    loadProfiles().then(items=>{if(active)setProfiles(items);}).catch(()=>{if(active)setProfilesError(true);});
    return ()=>{active=false;};
  },[props.profileRevision,profilesAttempt,visible]);
  useEffect(()=>{
    if(!loaded || !visible)return;
    try {if(selectedId)localStorage.setItem('expert-lab:d11:week3:last-session',selectedId);else localStorage.removeItem('expert-lab:d11:week3:last-session');} catch {/* storage may be unavailable */}
    if (workerListResolved) recordSelection(selectedWorkerId ? {type:'worker',id:selectedWorkerId} : selectedId ? {type:'chat',id:selectedId} : null);
  },[selectedId,selectedWorkerId,loaded,workerListResolved,visible]);
  const createDisabled = loading || !loaded || saving || deleteState.pending;
  const openNewSession = () => { setError(""); setNewSessionOpen(true); };
  const createSession = (name: string, userId: string, worker?: WorkerTemplate) => {
    if (worker) {
      if(saveLock.current)return;
      saveLock.current=true;workerListGeneration.current++;setWorkerListLoading(false);setSaving(true);setError('');
      void createWorkerSession(name,userId,worker.id).then(session=>{
        actions.emit("CHAT_CREATED", `worker-${session.id}`);
        setWorkerListError('');setWorkerSessions(current=>[...current,session]);recordSelection({type:'worker',id:session.id});setSelectedWorkerId(session.id);setNewSessionOpen(false);props.onSessionsChanged?.();}).catch(()=>setError('Could not create Worker session. Please retry.')).finally(()=>{saveLock.current=false;setSaving(false);});
      return;
    }
    setSelectedWorkerId(null);
    void createAndSelectSession({
    lock: saveLock, ready: loaded && !loading && !deleteState.pending, create: async () => {
      const created = await persistSession(userId);
      try { return await renameSession(created.id, name); }
      catch { setError('Session was created, but its name could not be saved. You can rename it later.'); return created; }
    },
    onPending: value=>{listRequests.invalidate();setSaving(value);if(!value)setLoadAttempt(n=>n+1);}, onError: setError,
    onCreated: (saved) => {
      const session = emptySession(saved);
      initializeChatRagSettings(saved.id);
      actions.emit("CHAT_CREATED", saved.id);
      setSessions((current) => [...current, session]);
      setSessionProfiles(current=>({...current,[session.conversation.id]:saved.profileId}));
      props.onSessionsChanged?.();
      recordSelection({type:'chat',id:session.conversation.id});
      setSelectedId(session.conversation.id);
      setNewSessionOpen(false);
    },
  }); };
  const rename = async () => {
    if (!title.trim() || !renameTarget || saveLock.current) return;
    saveLock.current = true;
    setSaving(true);
    setError("");
    try {
      if (renameTarget.type === 'worker') {
        const saved = await renameWorkerSession(renameTarget.id, title.trim());
        workerListGeneration.current++;
        setWorkerListLoading(false);
        setWorkerSessions(current => current.map(item => item.id === saved.id
          ? { ...item, name: saved.name, updatedAt: Math.max(item.updatedAt ?? 0, saved.updatedAt ?? 0) } : item));
        setRenameTarget(null);
        props.onSessionsChanged?.();
        return;
      }
      const saved = await renameSession(renameTarget.id, title.trim());
      setSessions((current) => current.map((session) =>
        session.conversation.id === saved.id
          ? { ...session, conversation: { ...session.conversation, title: saved.title } }
          : session,
      ));
      setRenameTarget(null);
    } catch {
      setError(renameTarget.type === "worker" ? "Could not rename the Worker session. Check the name and retry." : "Could not rename session. The saved title is unchanged. Please retry.");
    } finally { saveLock.current = false; setSaving(false); }
  };
  const sessionSidebar = (
      <Paper component="aside" variant="outlined" aria-label="Sessions" sx={{ p: 1.25, minWidth: 0, bgcolor:"white" }}>
        <Button sx={{ display: { xs: "inline-flex", md: "none" } }} aria-expanded={sessionsExpanded}
          aria-controls={sidebarId} onClick={() => setSessionsExpanded(value => !value)}>
          Sessions
        </Button>
        <Box id={sidebarId} sx={{ display: { xs: sessionsExpanded ? "block" : "none", md: "block" } }}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 1 }}>
          <Typography variant="h6" component="h2" sx={{ display: { xs: "none", md: "block" } }}>Sessions</Typography>
          <SessionCreateButton compact onCreate={openNewSession} pending={saving} disabled={createDisabled} />
        </Stack>
        {loading && <Typography variant="caption" role="status">Loading sessions…</Typography>}
        {workerListLoading && <Typography variant="caption" role="status">Loading Worker sessions…</Typography>}
        {listError && <SessionListErrorNotice message={listError} onRetry={() => setLoadAttempt(n=>n+1)} />}
        {workerListError && <SessionListErrorNotice message={workerListError} onRetry={() => setWorkerListAttempt(n=>n+1)} />}
        {error && <Alert severity="error">{error}</Alert>}
        <AnimatedActionsToggle manager={actions} />
        <List ref={actions.list} disablePadding aria-label="Session list">
          {sessions.map((session) => (
            <SessionRow key={session.conversation.id} id={session.conversation.id} title={session.conversation.title ?? 'New session'} owner={profileName(sessionProfiles[session.conversation.id],profiles)}
              activity={sessionActivity[session.conversation.id]}
              selected={!selectedWorkerId && selectedId === session.conversation.id} menuOpen={!context?.worker && context?.id === session.conversation.id}
              disabled={saving || deleteState.pending} onSelect={() => { recordSelection({type:'chat',id:session.conversation.id}); setSelectedWorkerId(null); setSelectedId(session.conversation.id); }}
              onActions={(position) => setContext({ id: session.conversation.id, ...position })} />
          ))}
          {workerSessions.map(session=><SessionRow key={session.id} id={`worker-${session.id}`} title={session.name} owner={`Worker · ${profileName(session.profileId,profiles)}`}
            status={workerStateLabels[session.state]} selected={selectedWorkerId===session.id} menuOpen={context?.worker===true && context.id===session.id} disabled={saving||deleteState.pending}
            onSelect={()=>{recordSelection({type:'worker',id:session.id});setSelectedWorkerId(session.id);}}
            onActions={position=>setContext({id:session.id,worker:true,...position})}/>)}
        </List>
        </Box>
      </Paper>
  );
  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: selectedWorkerId ? "minmax(0,1fr)" : "220px minmax(0, 1fr)" }, gap: 1.5, alignItems: selectedWorkerId ? "stretch" : "start" }}>
      {!selectedWorkerId && sessionSidebar}
      <Box sx={{ minWidth: 0 }}>
        {proposalSwitchNotice && <Alert severity="warning" onClose={()=>setProposalSwitchNotice('')}>{proposalSwitchNotice}</Alert>}
        {!selectedWorkerId && !selectedId && (
          <Box sx={{ display: "grid", gridTemplateColumns: sessionChatColumns, gap: 2, alignItems: "start", minWidth: 0 }}>
            <EmptySessionChat showEmptyState={loaded && !loading && sessions.length === 0}
              onCreate={openNewSession} pending={saving} disabled={createDisabled} />
            <SessionStatsFrame><SessionStatsContent compact={{}} /></SessionStatsFrame>
          </Box>
        )}
        {/* Keep each keyed chat mounted: its draft, timeline and pending run belong to that session. */}
        {sessions.map((session) => (
          <Box key={session.conversation.id} data-session-id={session.conversation.id} hidden={!!selectedWorkerId || selectedId !== session.conversation.id}>
            <SessionChat {...props} onActivityChange={updateActivity} onProposalDismissed={setProposalSwitchNotice} active={!selectedWorkerId && selectedId === session.conversation.id} initialConversation={session} title={session.conversation.title ?? "New session"} />
          </Box>
        ))}
        {workerSessions.map(session => <Box key={session.id} hidden={selectedWorkerId!==session.id}><WorkerSessionPreview session={session} sidebar={selectedWorkerId===session.id ? sessionSidebar : undefined} active={selectedWorkerId===session.id} onAttempt={attempt=>{
          setWorkerSessions(current=>[...current.filter(item=>item.id!==attempt.id),attempt]);
          if(selectedIntent.current?.type==='worker' && selectedIntent.current.id===session.id){recordSelection({type:'worker',id:attempt.id});setSelectedWorkerId(attempt.id);}
          props.onSessionsChanged?.();
        }} onRefresh={updated=>setWorkerSessions(current=>current.map(item=>item.id===updated.id && updated.revision>=item.revision?{...updated,name:(updated.updatedAt ?? 0)<(item.updatedAt ?? 0)?item.name:updated.name}:item))}/></Box>)}
      </Box>
      <NewSessionDialog open={visible && newSessionOpen} workers={props.workers} users={profiles} workerUsers={profiles} pending={saving} error={error} persisted profilesError={profilesError} onRetryProfiles={()=>setProfilesAttempt(current=>current+1)} onClose={()=>setNewSessionOpen(false)} onCreate={createSession} />
      <Menu id="session-actions-menu" slotProps={{ list: { "aria-labelledby": context ? `session-actions-${context.worker?"worker-":""}${context.id}` : undefined } }} open={visible && !!context} onClose={() => setContext(null)} anchorReference="anchorPosition"
        anchorPosition={context ? { top: context.y, left: context.x } : undefined}>
        <MenuItem disabled={saving || deleteState.pending} onClick={() => {
          if (!context) return;
          setError("");
          setRenameTarget({type: context.worker ? 'worker' : 'chat', id: context.id});
          setTitle(context.worker ? workerSessions.find(item => item.id === context.id)?.name ?? "" : sessions.find((session) => session.conversation.id === context.id)?.conversation.title ?? "");
          setContext(null);
        }}>Rename</MenuItem>
        <MenuItem disabled={saving || deleteState.pending} onClick={() => {
          const worker = context?.worker && workerSessions.find(item => item.id === context.id);
          if (worker) workerDeletion.request({id: worker.id, title: worker.name});
          const session = !context?.worker && sessions.find((entry) => entry.conversation.id === context?.id);
          if (session) chatDeletion.request({ id: session.conversation.id, title: session.conversation.title ?? 'New session' });
          setContext(null);
        }}>Delete</MenuItem>
      </Menu>
      <Dialog open={visible && !!deleteState.target} onClose={() => deletion.cancel()} aria-labelledby="delete-session-title" aria-describedby="delete-session-description" fullWidth maxWidth="xs">
        <DialogTitle id="delete-session-title">Delete session “{deleteState.target?.title}”?</DialogTitle>
        <DialogContent>
          <Typography id="delete-session-description">{workerDeleteState.target ? "This Worker session and its entire history, including saved answers and evaluations, will be permanently deleted." : "This session and its entire history, including messages, tool calls, results, and Timeline entries, will be permanently deleted."}</Typography>
          {deleteState.error && <Alert severity="error" sx={{ mt: 1 }}>{deleteState.error}</Alert>}
        </DialogContent>
        <DialogActions><Button autoFocus disabled={deleteState.pending} onClick={() => deletion.cancel()}>Cancel</Button><Button color="error" disabled={deleteState.pending} onClick={() => void deletion.confirm()}>{deleteState.pending ? 'Deleting…' : 'Delete'}</Button></DialogActions>
      </Dialog>
      <Dialog open={visible && !!renameTarget} onClose={() => { if (!saving) setRenameTarget(null); }} fullWidth maxWidth="xs">
        <Box component="form" onSubmit={(event) => { event.preventDefault(); void rename(); }}>
          <DialogTitle>Rename session</DialogTitle>
          <DialogContent>{error && <Alert severity="error">{error}</Alert>}<TextField autoFocus fullWidth margin="dense" label="Session title" inputProps={{ maxLength: 200 }} disabled={saving} value={title} onChange={(event) => setTitle(event.target.value)} /></DialogContent>
          <DialogActions><Button disabled={saving} onClick={() => setRenameTarget(null)}>Cancel</Button><Button type="submit" disabled={saving || !title.trim()}>Save</Button></DialogActions>
        </Box>
      </Dialog>
    </Box>
  );
}

type SessionActivityChange = (sessionId:string,activity?:SessionActivity)=>void;
type SessionChatProps = ConversationWorkspaceProps & {initialConversation: ManagerConversationState; active?: boolean; title: string;onProposalDismissed?:(message:string)=>void;onActivityChange?:SessionActivityChange};

export function SessionChat(props: SessionChatProps) {
  const [explicitSelection,setSelection] = useState<SessionModelPair>();
  const selection = explicitSelection ?? (props.systemModel === undefined
    ? {provider:'openai',model:props.openAIModel}
    : props.systemModel ?? {provider:'',model:''});
  const [modelChoices,setModelChoices] = useState<Record<string,string>>(
    props.systemModel === undefined ? {openai:props.openAIModel} : {},
  );
  const restoredSelection = useRef(false);
  return (
    <SessionChatView {...props} selection={selection} inheritedSelection={explicitSelection === undefined}
      setSelection={setSelection} modelChoices={modelChoices} setModelChoices={setModelChoices} restoredSelection={restoredSelection} />
  );
}

function SessionChatView({
  onProfilesChanged,
  onProposalDismissed,
  onActivityChange,
  toolRegistry,
  registry,
  initialConversation,
  active = true,
  title,
  selection, systemModel, inheritedSelection, setSelection, modelChoices, setModelChoices, restoredSelection,
}: {
  onProfilesChanged?:()=>void;
  onProposalDismissed?:(message:string)=>void;
  onActivityChange?:SessionActivityChange;
  toolRegistry: ToolRegistry;
  registry: ProviderRegistry;
  initialConversation: ManagerConversationState;
  active?: boolean;
  title: string;
  selection: SessionModelPair;
  systemModel?: SessionModelPair | null;
  inheritedSelection: boolean;
  setSelection: (pair: SessionModelPair) => void;
  modelChoices: Record<string,string>;
  setModelChoices: Dispatch<SetStateAction<Record<string,string>>>;
  restoredSelection: {current:boolean};
}) {
  const policyRoot = initialConversation.conversation.id;
  const { loadHistoryPage, saveSessionRequestTokenLimit } = week3Api;
  const chatRag = useChatRagSettings(policyRoot, true);
  const { provider, model: selectedModel } = selection;
  const parameterKey = `expert-lab:chat-parameters:${policyRoot}:${JSON.stringify([provider, selectedModel])}`;
  const [parameterEdits, setParameterEdits] = useState<Record<string, import("../shared/api-parameters").ApiParameter[]>>({});
  const savedParameters = () => {
    try { return readParameterRows(JSON.parse(localStorage.getItem(parameterKey) ?? "null")); }
    catch { return undefined; }
  };
  const systemParameters = systemModel?.provider === provider && systemModel.model === selectedModel
    ? systemModel.parameters : undefined;
  const parameters = parameterEdits[parameterKey] ?? savedParameters() ?? systemParameters;
  const parameterProblem = managerParameterProblem({ providerId: provider, model: selectedModel, registry, parameters });
  const [requestTokenLimit, setRequestTokenLimit] = useState(initialConversation.conversation.requestTokenLimit ?? 0);
  const [limitDraft, setLimitDraft] = useState(String(initialConversation.conversation.requestTokenLimit ?? 0));
  const [limitSaving, setLimitSaving] = useState(false);
  const [limitError, setLimitError] = useState("");
  const limitLock = useRef(false);
  const saveLimit = async () => {
    const value = sessionLimitOnClose(limitDraft, requestTokenLimit);
    if (limitLock.current) return;
    setLimitDraft(String(value));
    if (value === requestTokenLimit) return;
    limitLock.current = true; setLimitSaving(true); setLimitError("");
    try {
      const saved = await saveSessionRequestTokenLimit(initialConversation.conversation.id, value);
      setRequestTokenLimit(saved.requestTokenLimit ?? 0);
    } catch { setLimitError("Could not save the compaction target. The saved value is unchanged."); }
    finally { limitLock.current = false; setLimitSaving(false); }
  };
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const execution = useExecutionProgress();
  const progress = execution.progress.current;
  const activity = running && !progress?.terminal
    ? progress?.stage === 'queued' ? 'queued'
      : progress?.stage === 'generation' ? (progress.text ? 'generating' : 'waiting')
        : 'working'
    : undefined;
  useEffect(()=>{onActivityChange?.(policyRoot,activity);},[onActivityChange,policyRoot,activity]);
  useEffect(()=>()=>onActivityChange?.(policyRoot),[onActivityChange,policyRoot]);
  const [uiEvents, setUiEvents] = useState<TimelineEvent[]>([]);
  const [conversation, setConversation] = useState<ManagerConversationState | null>(() => structuredClone(initialConversation));
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const pageEvents = useRef<import('../shared/conversation-history').HistoryEvent[]>([]);
  const fullHistory = useRef(false);
  const [visibleRuns, setVisibleRuns] = useState<Set<string> | null>(null);
  const [pageCursor, setPageCursor] = useState<{before:number|null; snapshot:number}>();
  const [olderLoading, setOlderLoading] = useState(false);
  const [olderError, setOlderError] = useState('');
  const olderLock = useRef(false);
  const pageGeneration = useRef(0);
  const prependAnchor = useRef<{height:number;top:number} | null>(null);
  const [dialogueCounts, setDialogueCounts] = useState<week3Api.HistoryPage['dialogueTokens']>();
  const [factsRevision, setFactsRevision] = useState(0);
  const [sessionMemorySnapshot,setSessionMemorySnapshot] = useState<MemorySnapshot>();
  const [devMockModel,setDevMockModel]=useState(false);
  const [memoryTokens,setMemoryTokens] = useState<MemoryTokenStats>();
  const memoryTokenCache=useRef<MemoryTokenCache>({});
  useEffect(()=>{if(!active)return;let live=true;void week3Api.loadSessionMemory(initialConversation.conversation.id).then(value=>{if(live)setSessionMemorySnapshot(value);}).catch(()=>{if(live)setHistoryError('Could not load session memory.');});return()=>{live=false;};},[active,initialConversation.conversation.id,factsRevision]);
  useEffect(()=>{setDevMockModel(false);if(!active)return;let live=true;void week3Api.topicProcessingMode(initialConversation.conversation.id).then(value=>{if(live){setDevMockModel(value.mockModel);}}).catch(()=>{if(live)setHistoryError('Could not load topic processing configuration.');});return()=>{live=false;};},[active,initialConversation.conversation.id]);
  useEffect(()=>{if(!sessionMemorySnapshot){setMemoryTokens(undefined);return;}let live=true;setMemoryTokens(undefined);void estimateMemoryTokenStats(sessionMemorySnapshot.data,selectedModel,memoryTokenCache.current).then(value=>{if(live)setMemoryTokens(value);});return()=>{live=false;};},[selectedModel,sessionMemorySnapshot]);

  const [historyError, setHistoryError] = useState("");
  const [instructionNotice,setInstructionNotice]=useState('');
  const [instructionSuccess,setInstructionSuccess]=useState('');
  const [habitsProposal,setHabitsProposal]=useState<{proposal:HabitsProposal;deadline:number}>();
  const [decisionPending,setDecisionPending]=useState(false);
  const decisionLock=useRef(false);
  const activeRef=useRef(active), sessionGeneration=useRef(0);
  if(activeRef.current && !active)sessionGeneration.current++;
  activeRef.current=active;
  useEffect(()=>{
    if(!active && habitsProposal){
      setHabitsProposal(undefined);
      onProposalDismissed?.(decisionLock.current ? 'Profile confirmation dismissed; a submitted decision may still complete.' : 'Pending profile confirmation dismissed after switching sessions.');
    }
  },[active,habitsProposal,onProposalDismissed]);
  useEffect(()=>{
    if(!habitsProposal)return;
    return scheduleProposalExpiry(habitsProposal.deadline,()=>{
      if(decisionLock.current)return;
      setHabitsProposal(current=>current?.proposal.proposalId===habitsProposal.proposal.proposalId ? undefined : current);
      setInstructionNotice('Profile confirmation expired; no decision was sent.');
    });
  },[habitsProposal]);
  const [decideHabits]=useState(()=>createHabitsDecision(initialConversation.conversation.id));
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const sendLock = useRef(false);
  const uncertainTurn = useRef<{question:string;provider:string;model:string;settings:string;id:string} | null>(null);
  const pendingQuestionId = useRef<string | null>(null);
  function applyHistoryPage(page:week3Api.HistoryPage) {
    pageEvents.current = page.events;
    fullHistory.current = page.nextBefore === null;
    setPageCursor({before:page.nextBefore,snapshot:page.snapshot});
    setVisibleRuns(new Set(page.events.map(eventRunId)));
    setDialogueCounts(page.dialogueTokens);
    setConversation(restoreHistory(initialConversation, page.events));
    setHistoryLoaded(true);
  }
  useEffect(() => {
    if (!active || historyLoaded) return;
    let current = true;
    setHistoryError("");
    loadHistoryPage(initialConversation.conversation.id).then((page) => {
      if (!current) return;
      const accounting = restoreHistory(initialConversation, page.accountingEvents ?? page.events);
      const pair = restoreSessionModelPair(accounting, registry, "");
      if (!restoredSelection.current) {
        if (pair.model || pair.notice) {
          setSelection(pair); setModelChoices(current => ({ ...current, [pair.provider]: pair.model }));
        }
        restoredSelection.current=true;
      }
      applyHistoryPage(page);
    }).catch(() => { if (current) setHistoryError("Could not load conversation history. Retry before sending."); });
    return () => { current = false; };
  }, [active, historyLoaded, historyAttempt, initialConversation]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const chatViewportRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const lastScrollTop = useRef(0);
  const positioningRef = useRef(false);
  const followLatest = (container:HTMLDivElement) => {
    const bottom = Math.max(0, container.scrollHeight - container.clientHeight);
    if (Math.ceil(container.scrollTop) < Math.min(lastScrollTop.current,bottom))
      stickToBottomRef.current = false;
    if (!stickToBottomRef.current) return;
    container.scrollTop = container.scrollHeight;
    lastScrollTop.current = container.scrollTop;
  };
  const loadOlder = async () => {
    if (!active || !historyLoaded || running || olderLock.current || pageCursor?.before == null) return;
    const generation = pageGeneration.current;
    olderLock.current = true; setOlderLoading(true); setOlderError('');
    try {
      const page = await loadHistoryPage(initialConversation.conversation.id, pageCursor.before, pageCursor.snapshot);
      if (generation !== pageGeneration.current) return;
      const container = scrollRef.current;
      if(container)prependAnchor.current = {height:container.scrollHeight,top:container.scrollTop};
      stickToBottomRef.current = false;
      pageEvents.current = mergeHistoryPages(pageEvents.current,page.events);
      setVisibleRuns(current=>new Set([...(current??[]),...page.events.map(eventRunId)]));
      if(!fullHistory.current)setConversation(restoreHistory(initialConversation,pageEvents.current));
      setPageCursor({before:page.nextBefore,snapshot:page.snapshot});
    } catch {if (generation === pageGeneration.current) setOlderError('Could not load older messages. Please retry.');}
    finally {olderLock.current = false; setOlderLoading(false);}
  };


  // Root startup and explicit Refresh own discovery; Chat only observes catalog changes.
  useSyncExternalStore(registry.subscribe, registry.getSnapshot, registry.getSnapshot);
  const providerModels = registry.modelOptionsFor(provider);
  const selectionProblem = !provider && inheritedSelection ? "AI Configuration is unavailable." :
    !isConversationProvider(provider) ? unsupportedConversationProviderMessage :
    selectedModel && !providerModels.includes(selectedModel) ? 'The selected model is unavailable for this provider. Select an available model.' :
    inheritedSelection && selectedModel ? aiAssignmentProblem(registry, "managerChat", { providerId: provider, modelId: selectedModel }) ?? "" : "";
  const providerLabel = registry.displayName(provider);
  const credentialStates = useSyncExternalStore(credentials.subscribe, credentials.getSnapshot, credentials.getSnapshot);
  const savedCredential = isCredentialProvider(provider) ? credentialStates[provider] : undefined;
  const hasCredential = !requiresProviderKey(provider) || devMockModel || (!!savedCredential?.saved && savedCredential.verification === 'verified');
  const timeline = useMemo(
    () =>
      [...buildConversationTimeline(conversation, toolRegistry).filter(event=>!visibleRuns || visibleRuns.has(event.runId)), ...uiEvents].sort(
        // Stable sorting retains causal conversation order and UI insertion order on ties.
        (a, b) => a.createdAt - b.createdAt,
      ),
    [conversation, uiEvents, toolRegistry, visibleRuns],
  );
  const pendingPrompt = running ? uiEvents.find(event=>event.kind === "message" && event.role === "user") : undefined;

  useLayoutEffect(() => {
    if (!active || !historyLoaded) return;
    positioningRef.current = true;
    stickToBottomRef.current = true;
    lastScrollTop.current = 0;
    const container = scrollRef.current;
    if(container)followLatest(container);
    // Ignore programmatic scroll events while the newest page settles. A second
    // frame catches layout changes from rendering the restored conversation.
    let second = 0;
    const first = requestAnimationFrame(() => {
      if (container) followLatest(container);
      second = requestAnimationFrame(() => {positioningRef.current = false;});
    });
    return () => {cancelAnimationFrame(first);cancelAnimationFrame(second);positioningRef.current = false;};
  }, [active,historyLoaded]);
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    if(!active){prependAnchor.current=null;return;}
    if(prependAnchor.current){
      container.scrollTop = prependedScrollTop(prependAnchor.current,container.scrollHeight);
      lastScrollTop.current = container.scrollTop;
      prependAnchor.current = null;
    } else followLatest(container);
  }, [timeline, running, active, execution.progress]);
  useLayoutEffect(() => {
    const composer = composerRef.current, viewport = chatViewportRef.current;
    if (!active || !composer || !viewport) return;
    const measure = () => {
      viewport.style.setProperty('--chat-composer-height', `${composer.getBoundingClientRect().height}px`);
      const scroller = scrollRef.current;
      if (scroller) followLatest(scroller);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    // Markdown layout can settle after a deferred React render.
    const content = scrollRef.current?.firstElementChild;
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [active]);

  const chatBase='/api/week3/sessions/'+encodeURIComponent(initialConversation.conversation.id);
  const [invariantNotice,setInvariantNotice]=useState<string | InvariantRequestError>('');
  const refreshProtectedHistory=async()=>{
    const generation = ++pageGeneration.current;
    try {
      const page = await loadHistoryPage(initialConversation.conversation.id);
      if (generation !== pageGeneration.current) return;
      applyHistoryPage(page);
      setUiEvents([]);
      setFactsRevision(n=>n+1);
      return page;
    } catch {
      setUiEvents([]);
      setHistoryError('Could not refresh conversation history. Retry before sending.');
      setHistoryLoaded(false);
    }
  };
  const turnBase = '/api/week4/sessions/' + encodeURIComponent(policyRoot);
  const policy=usePolicyStatus(chatBase,provider,selectedModel,active);
  const budgetWarning=policy.status?.budget;
  const modelProblem=selectionProblem || parameterProblem || (budgetWarning && (!budgetWarning.maintenanceOnly || !/[?？]/u.test(input)) ? budgetWarning.message : "");
  const journalRevision=[policy.status?.revision,running,historyAttempt,historyLoaded,conversation?.runs.length].join("/");
  const journal=useSessionToolJournal(policyRoot,active && historyLoaded,journalRevision,running);
  const policyChannel=useRef<BroadcastChannel | null>(null);
  useEffect(()=>{
    if(typeof BroadcastChannel==='undefined')return;
    const channel=new BroadcastChannel(`${appConfig.id}-scheduler-background-tasks:${policyRoot}`);
    policyChannel.current=channel;channel.onmessage=()=>{policy.refresh();};
    return ()=>{channel.close();policyChannel.current=null;};
  },[policyRoot]);
  const send = () => {
    const rag = structuredClone(chatRag.settings);
    const requestSettings = JSON.stringify([parameters ?? null,rag]);
    return submitSession({
      lock: sendLock, draft: input, ready: !running && historyLoaded && !limitSaving,
      model: selectedModel, provider, hasCredential:true, modelProblem:modelProblem||chatRag.problem,
      onBlocked: (description) => setUiEvents((events) => [...events, {
        kind: 'manager', id: crypto.randomUUID(), createdAt: Date.now(), runId: 'ui',
        category: 'SYSTEM', status: 'failed', description,
      }]),
      onAccepted: () => {
        setSelection({provider,model:selectedModel});
        setModelChoices(current => ({...current,[provider]:selectedModel}));
        setRunning(true); setInput(""); setInstructionNotice(''); setInstructionSuccess(''); stickToBottomRef.current=true; lastScrollTop.current=0;
        const previous=uncertainTurn.current;
        const id=previous?.question===input.trim() && previous.provider===provider && previous.model===selectedModel && previous.settings===requestSettings ? previous.id : crypto.randomUUID();
        uncertainTurn.current=null; pendingQuestionId.current=id;
        setUiEvents(events=>[...events,{kind:'message',id,runId:id,role:'user',text:input.trim(),createdAt:Date.now()}]);
      },
      onSettled: () => setRunning(false),
      run: async (question) => {
        const turnGeneration=sessionGeneration.current;
        const id=pendingQuestionId.current!;
        const observer = execution.start({sessionId:policyRoot,runId:id});
        try {
          setInvariantNotice('');
          const turn=await invariantRequest(turnBase+'/invariant-turn','POST',{provider,model:selectedModel,question,turnId:id,execute:true,rag,...(parameters && {parameters})},observer).catch(error=>{
            if(error instanceof InvariantRequestError && error.uncertain)uncertainTurn.current={question,provider,model:selectedModel,settings:requestSettings,id};
            throw error;
          });
          if (turn.status !== 'completed') throw new InvariantRequestError('Could not confirm the durable chat turn.');
          pendingQuestionId.current = null;
          await refreshProtectedHistory();
          refreshResourceNotifications();
          const outcome: week3Api.InstructionTurnOutcome | undefined = turn.instructionOutcome;
          if (outcome) {
            const notice = instructionOutcomeNotice(outcome);
            if (notice) setInstructionNotice(notice);
            if (outcome.status === 'confirmation_required') {
              if (activeRef.current && turnGeneration === sessionGeneration.current) {
                setHabitsProposal({ proposal: outcome, deadline: performance.now() + outcome.expiresInMs });
              } else {
                onProposalDismissed?.('Pending profile confirmation dismissed after switching sessions.');
              }
            }
            if (outcome.status === 'applied') onProfilesChanged?.();
          }
          if (turn.maintenanceFailed) setHistoryError('The turn was saved. Topic segment processing needs a retry.');
        } catch (error) {
          if (observer.signal?.aborted) {
            const id = pendingQuestionId.current;
            pendingQuestionId.current = null;
            setUiEvents(events=>events.filter(event=>event.id!==id));
            setInvariantNotice("Generation stopped.");
            const page = await refreshProtectedHistory();
            if (!page?.events.some(event=>event.type==='message' && event.payload.role==='user' && event.payload.runId===id))
              setInput(current=>current || question);
            return;
          }
          if (error instanceof InvariantRequestError && error.blocked) {
            pendingQuestionId.current = null;
            setInvariantNotice(error);
            await refreshProtectedHistory();
            return;
          }
          // A confirmed server turn is already in history even if a later profile update fails.
          if(pendingQuestionId.current){
            setInput(current=>current || question);
            const id=pendingQuestionId.current; pendingQuestionId.current=null;
            setUiEvents(events=>events.filter(event=>event.id!==id));
          }
          if(error instanceof InvariantRequestError){setInvariantNotice(error);return;}
          setInvariantNotice('Could not complete the chat turn. Check the session history before retrying.');
        } finally {
          execution.finish(observer);
          policy.refresh();
        }
      },
    });
  };

  const composer = (
    <Box ref={composerRef} sx={{
      // A sibling layer can paint above the native scrollbar as well as the message content.
      gridArea: 'messages', alignSelf: 'end', position: 'relative', zIndex: 'fab', pb: 4.5,
      ml: 1, mr: 0.5, pointerEvents: 'none', '& > *': { pointerEvents: 'auto' },
    }}>
      {habitsProposal && <HabitsConfirmationCard proposal={habitsProposal.proposal} pending={decisionPending || running} onDecision={decision=>{
        if(decisionLock.current)return;
        if(!proposalIsActionable(activeRef.current,habitsProposal.deadline)){setHabitsProposal(undefined);setInstructionNotice('Profile confirmation is no longer available; no decision was sent.');return;}
        decisionLock.current=true;
        setDecisionPending(true);setInstructionNotice('');setInstructionSuccess('');
        void decideHabits(habitsProposal.proposal.proposalId,decision).then(result=>{
          if(!result)return;
          setHabitsProposal(current=>current?.proposal.proposalId===habitsProposal.proposal.proposalId ? undefined : current);
          const message=decisionNotice(result.status);
          if(result.status==='applied'){setInstructionSuccess(message);onProfilesChanged?.();}
          else if(message)setInstructionNotice(message);
        }).finally(()=>{decisionLock.current=false;setDecisionPending(false);});
      }} />}
      <ChatComposer
        floating
        draft={input}
        onDraftChange={setInput}
        onSend={() => void send()}
        onStop={execution.stop}
        disabled={running || !historyLoaded}
        sendDisabled={!!modelProblem||!!chatRag.problem}
        running={running}
      />
    </Box>
  );

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: sessionChatColumns, gap: 2, alignItems: "start", minWidth: 0 }}>
    <GlobalStyles styles={{ html: { overscrollBehaviorY: 'none' } }} />
    <Stack spacing={2} sx={{ minWidth: 0 }}>
      {historyError && <Alert severity="error" action={<Button disabled={running} onClick={() => setHistoryAttempt(n => n + 1)}>Retry</Button>}>{historyError}</Alert>}
      {invariantNotice && <InvariantNotice notice={invariantNotice}/>}
      {instructionNotice && <Alert severity="warning">{instructionNotice}</Alert>}
      {instructionSuccess && <Alert severity="success">{instructionSuccess}</Alert>}
      <Paper variant="outlined" sx={{ p: 2, pb: 0 }}>
        <Stack spacing={1}>
          <SessionMcpTools sessionId={policyRoot} visible={active} header={addTools => (
            <Stack direction="row" alignItems="flex-start" justifyContent="space-between" gap={1} sx={{ minWidth: 0 }}>
              <Typography variant="h6" component="h3" sx={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>
                {title}
              </Typography>
              <Stack direction="row" spacing={0.5} alignItems="center" sx={{ flexShrink: 0 }}>
                {addTools}
                <IconButton
                  size="small"
                  aria-label="Open chat settings"
                  aria-haspopup="dialog"
                  aria-expanded={modelSettingsOpen}
                  aria-controls={modelSettingsOpen ? "conversation-model-settings" : undefined}
                  onClick={() => { setLimitDraft(String(requestTokenLimit)); setModelSettingsOpen(true); }}
                >
                  <SettingsOutlined fontSize="small" />
                </IconButton>
              </Stack>
            </Stack>
          )} />
          {limitError && <Alert severity="error">{limitError}</Alert>}
          {!timeline.length && (
            <Typography color="text.secondary">
              Start a conversation.
            </Typography>
          )}
          {selection.notice && <Alert severity="warning">{selection.notice}</Alert>}
          {modelProblem && <Alert severity="warning">{modelProblem}</Alert>}
          {!isConversationProvider(provider) && <Alert severity="warning">{unsupportedConversationProviderMessage}</Alert>}
          {!hasCredential && (
            <Typography variant="caption" color="text.secondary">
              Credentials for {providerLabel} are managed in Providers.
            </Typography>
          )}
          <ModelSettingsDialog open={modelSettingsOpen} title="Conversation Settings" id="conversation-model-settings"
            onClose={() => { setModelSettingsOpen(false); void saveLimit(); }}>
            <Stack spacing={1.5} sx={{ minWidth: 0 }}>
              <ProviderField registry={registry} allow={isConversationProvider} value={provider} onChange={id=>{
                const next=id;
                setSelection({provider:next,model:modelChoices[next] ?? ""});
              }}/>
              <CatalogModelField value={selectedModel} options={providerModels} disabledModel={budgetWarning&&!budgetWarning.maintenanceOnly?selectedModel:undefined}
                onChange={value=>{setSelection({provider,model:value});setModelChoices(current=>({...current,[provider]:value}));}}/>
              <ModelParametersEditor registry={registry} settings={{ provider, model: selectedModel, parameters }}
                onChange={({ parameters: value }) => {
                  if (!value) return;
                  setParameterEdits(current => ({ ...current, [parameterKey]: value }));
                  try { localStorage.setItem(parameterKey, JSON.stringify(value)); } catch { /* Session remains editable. */ }
                }} />
              <ChatInvariants key={chatBase} revision={policy.status?.revision} base={chatBase} disabled={running} onChange={()=>{setInvariantNotice('');policy.refresh();policyChannel.current?.postMessage('changed');}}/>
              <Divider/>
              {chatRag.render(running)}
              {limitError && <Alert severity="error">{limitError}</Alert>}

            </Stack>
          </ModelSettingsDialog>
          <Box ref={chatViewportRef} sx={{display:'grid',gridTemplateAreas:'"messages"',isolation:'isolate',mx:-1}}>
          <Box
            ref={scrollRef}
            sx={{
              minHeight: 440,
              maxHeight: 560,
              gridArea: 'messages',
              overflowY: "auto",
              overflowAnchor: "none",
              pr: 0.5,
              paddingBottom: 'var(--chat-composer-height)',
              scrollPaddingBottom: 'var(--chat-composer-height)',
            }}
            onScroll={(event) => {
              const element = event.currentTarget;
              if (positioningRef.current) return;
              const nearBottom =
                element.scrollHeight - (element.scrollTop + element.clientHeight) < 80;
              stickToBottomRef.current = nearBottom && Math.ceil(element.scrollTop) >= lastScrollTop.current;
              lastScrollTop.current = element.scrollTop;
              if(element.scrollTop < 80)void loadOlder();
            }}
            aria-label="Conversation history"
          >
            <Stack spacing={1}>
            {!historyLoaded && !historyError && <Typography role="status">Loading history…</Typography>}
            {pageCursor?.before != null && <Button size="small" disabled={olderLoading || running} onClick={()=>void loadOlder()}>{olderLoading?'Loading older messages…':'Load older messages'}</Button>}
            {olderError && <Alert severity="error">{olderError}</Alert>}
            <ChatRunLog journal={journal?.data ?? []} week3 events={timeline}
              security={policy.status?.events.filter(event => event.sessionId === initialConversation.conversation.id)}
              pendingAssistant={pendingPrompt && {runId:pendingPrompt.runId,createdAt:pendingPrompt.createdAt,progress}} />
            </Stack>
          </Box>
          {composer}
          </Box>
        </Stack>
      </Paper>
    </Stack>
    <Box sx={{ minWidth: 0 }}><SessionStatsPanel compact={{model:selectedModel,security:policy.status?.counts}} state={conversation ?? initialConversation} draft={input}
      request={{ providerId: provider, model: selectedModel, registry, requestTokenLimit, parameters: parameterProblem ? undefined : parameters }} tools={toolRegistry}
      active={active} loaded={historyLoaded} running={running} usageUrl={chatBase+'/usage'} dialogueCounts={dialogueCounts}
      fullContext>
      {active && <SessionTools key={policyRoot+"-"+(policy.status?.revision??0)} session={policyRoot} rows={journal?.data} error={journal?.error} revision={journalRevision}/>}
      </SessionStatsPanel>
      <SessionMemoryCard snapshot={sessionMemorySnapshot} shortTokens={memoryTokens?.shortTermTokens ?? undefined} summaryTokens={memoryTokens?.mediumTermTokens ?? undefined} factTokens={memoryTokens?.longTermTokens ?? undefined} shortLimit={DEFAULT_SHORT_TERM_TOKEN_BUDGET} />
      {sessionMemorySnapshot?.data?.catalog && <TopicCardsPanel catalog={sessionMemorySnapshot.data.catalog} disabled={running} finish={async()=>{
        const response=await fetch(chatBase+'/finish-task',{method:'POST',headers:{'If-Match':String(sessionMemorySnapshot.revision)}});
        setFactsRevision(n=>n+1);
        if(!response.ok)throw Error('Could not finish the task. Refresh the chat and try again.');
      }} />}
    </Box>
    </Box>
  );
}
