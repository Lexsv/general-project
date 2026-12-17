import { httpFailure, nativeCategories } from "../shared/normalized-failure.ts";
import { managerContextBudget, managerOutputFields } from "../shared/manager-llm-adapter.ts";
import { createDailyAdmission } from "./daily-admission.mjs";
import { monitoringReader } from "./monitoring-reader.mjs";
import { monitoringRoutes } from "./monitoring-routes.mjs";
import { startMonitoringExport } from "./monitoring-export.mjs";
import {accessStore, input} from "./access.mjs";
import {mobileRoutes} from "./mobile-routes.mjs";
import { readFileSync } from 'node:fs';
const environment = process.env.APP_ENV ?? 'STAGE';
if (!['STAGE', 'PROD'].includes(environment)) throw new Error('Invalid APP_ENV');
const backendVersion = readFileSync(new URL('./VERSION', import.meta.url), 'utf8').trim();
import {createExecutionStream} from "./execution-stream.mjs";
import { createOllamaConnection } from './ollama-connection.mjs';
import { createExperimentRepository } from './experiment-repository.mjs';
import { createExperimentRoutes } from './experiment-routes.mjs';
import { createAiConfigurationRepository } from './ai-configuration-repository.mjs';
import { createAiConfigurationRoutes } from './ai-configuration-routes.mjs';
import { aiSystemDefaults, parseAiAssignments } from '../shared/ai-configuration-contract.ts';
import { aiAssignmentProblem } from '../shared/ai-configuration-capabilities.ts';
import { providerTimingFields } from '../shared/ollama-protocol.ts';
import { isActiveProvider } from "../shared/active-providers.ts";
import { ConversationalRag } from "./conversational-rag.mjs";
import { createQueryHistory, queryHistoryRoutes } from './knowledge-query-history.mjs';
import { explorerRoute } from "./knowledge-explorer.mjs";
import { RagService, conversationalAdapter, ragRoutes } from "./knowledge-rag.mjs";
import { LexicalRetrievalService } from "./knowledge-lexical.mjs";
import { RetrievalService } from "./knowledge-retrieval.mjs";
import {createIndexService} from "./knowledge-index.mjs";
import {indexRoutes} from "./knowledge-index-routes.mjs";
import {QdrantVectorStore} from "./knowledge-vector-store.mjs";
import {configuredEmbedding, createEmbeddingProvider} from "./knowledge-embeddings.mjs";
import {createChunkStore,chunkRoutes} from "./knowledge-chunk-store.mjs";
import { migrateChunkApproval } from './knowledge-chunk-approval.mjs';
import { createChunkApprovalService, chunkApprovalRoutes } from './knowledge-chunk-approval-service.mjs';
import { createApprovalEligibility } from './knowledge-approval-retrieval.mjs';
import { prepareApprovalMigration } from './knowledge-approval-backup.mjs';
import { createKnowledgeDocuments, knowledgeRoutes } from "./knowledge-documents.mjs";
import { localServer } from "../shared/app-config.ts";
import {aggregateSessionStats} from "../shared/session-usage.ts";
import { serverClock, serverTimePath } from "../shared/server-time-context.ts";
import {sessionToolJournal} from "./session-tool-journal.mjs";
import {createWeek4Execution} from './week4-execution.mjs';
import { createSessionPermissionRoute } from "./session-mcp-permissions.mjs";
import { createSessionMcpRoutes } from "./session-mcp-connections.mjs";
import {createTopicRepository} from "./topic-repository.mjs";
import {createDevManagerMock} from "../shared/dev-manager-mock.ts";
import { invariantProvider } from "./invariant-provider.mjs";
import { migrateTaskOwnership } from "./scheduler-migration.mjs";
import { executeScheduledTurn } from "./scheduled-turn.mjs";
import { schedulerRoutes } from "./scheduler-routes.mjs";
import { schedulerLogger } from "./scheduler-log.mjs";
import { startScheduler } from "./scheduler-engine.mjs";
import { createScheduledTasks } from "./scheduled-tasks.mjs";
import { createChatCommands } from './chat-commands.mjs';
import { createInvariantStore } from './session-invariants.mjs';
import { createInvariantRoutes } from './invariant-routes.mjs';
import { InvariantError } from './invariant-turn.mjs';
import { createWeek3Routes } from './week3-sessions.mjs';
import { createWorkerRepository } from './worker-repository.mjs';
import { createWorkerRoutes } from './worker-routes.mjs';
import { createWorkerTransitionRepository } from './worker-transition-repository.mjs';
import { createWorkerAiValidator } from './worker-ai-validator.ts';
import { createContextProfileRepository } from './context-profile-repository.mjs';
import { createContextProfileRoutes } from './context-profile-routes.mjs';
import { createMcpRepository } from "./mcp-repository.mjs";
import { createMcpConnectionManager } from "./mcp-connection-manager.mjs";
import { createNotificationRoutes } from "./notification-routes.mjs";
import { createMcpRoutes } from "./mcp-routes.mjs";
import { MacKeychainStore, createCredentialRoutes, createSavedProviderTransport } from "./credentials.mjs";
import { createTurnContextStore } from './turn-context.ts';
import { createInstructionCoordinator } from './instruction-coordinator.ts';
import { createServerInstructionDetector } from './instruction-detector-config.ts';
import { createInstructionDetectorStartup } from './instruction-detector-startup.ts';
import { createInstructionProposalStore } from './instruction-proposals.ts';
import { resolveSessionPersonalization } from './session-personalization.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRuntimeConfig, validateRuntimePaths, runtimeDiagnostics, RuntimeConfigError } from './runtime-config.mjs';
import { createSafeStartupServer } from './safe-startup.mjs';

function validateEvent(event, sessionId) {
  if (!event || typeof event.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(event.id) || event.sessionId !== sessionId) return null;
  const p = event.payload;
  if (!p || typeof p !== 'object' || typeof p.id !== 'string' || typeof p.runId !== 'string' && event.type !== 'run') return null;
  if (event.type === 'context') return validateContext(p);
  if (event.type === 'metering') return validateMeter(p, sessionId);
  const fields = {
    message: ['id', 'conversationId', 'runId', 'createdAt', 'role', 'type', 'text'],
    run: ['id', 'conversationId', 'agentId', 'status', 'startedAt', 'endedAt', 'messageIds', 'toolExecutionIds'],
    'tool-call': ['id', 'runId', 'toolCallId', 'toolId', 'status', 'arguments', 'startedAt'],
    'tool-result': ['id', 'runId', 'toolCallId', 'toolId', 'status', 'arguments', 'output', 'error', 'startedAt', 'endedAt'],
  }[event.type];
  if (!fields || Object.keys(p).some((key) => !fields.includes(key))) return null;
  if (event.type === 'message' && (p.conversationId !== sessionId || p.type !== 'text' || !['user', 'assistant', 'system'].includes(p.role) || typeof p.text !== 'string' || !Number.isFinite(p.createdAt))) return null;
  if (event.type === 'run' && (p.conversationId !== sessionId || typeof p.agentId !== 'string' || !Array.isArray(p.messageIds) || !Array.isArray(p.toolExecutionIds))) return null;
  const statuses = event.type === 'tool-result' ? ['completed', 'failed', 'skipped', 'unknown'] : ['pending', 'running', 'completed', 'failed', 'incomplete'];
  if (event.type !== 'message' && (!Number.isFinite(p.startedAt) || !statuses.includes(p.status))) return null;
  if (event.type.startsWith('tool-') && (typeof p.toolId !== 'string' || typeof p.toolCallId !== 'string' || !Object.hasOwn(p, 'arguments'))) return null;
  if (event.type === 'tool-result' && !Number.isFinite(p.endedAt)) return null;
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(p, key)).map((key) => [key, p[key]]));
}

function validateContext(p) {
  const fields = ['id', 'runId', 'createdAt', 'phase', 'summary', 'coveredEventId', 'coveredRunIds', 'beforeTokens', 'afterTokens', 'failureStage', 'reason', 'constraint', 'budget'];
  if (Object.keys(p).some((key) => !fields.includes(key)) || !Number.isFinite(p.createdAt) || !['overflow', 'compacting', 'completed', 'retrying', 'failed', 'target-missed'].includes(p.phase)) return null;
  for (const key of ['beforeTokens', 'afterTokens']) if (p[key] !== undefined && (!Number.isSafeInteger(p[key]) || p[key] < 0)) return null;
  if (p.failureStage !== undefined && !['summary', 'answer-budget'].includes(p.failureStage)) return null;
  if (p.reason !== undefined && !['summary-unavailable', 'estimate-unavailable', 'not-reduced', 'over-limit'].includes(p.reason)) return null;
  if (p.constraint !== undefined && !['session', 'model'].includes(p.constraint)) return null;
  if (p.budget !== undefined) {
    if (!p.budget || typeof p.budget !== 'object' || Object.keys(p.budget).some(k => !['limit', 'modelInputBudget', 'requestTokenLimit', 'requiredTokens', 'currentInputTokens', 'retainedTurnsTokens', 'instructionsTokens', 'toolDefinitionTokens', 'requestOverheadTokens'].includes(k))) return null;
    if (Object.values(p.budget).some(v => !Number.isSafeInteger(v) || v < 0)) return null;
  }
  if (p.phase === 'completed') {
    if (typeof p.summary !== 'string' || !p.summary.trim() || p.summary.length > 200000 || typeof p.coveredEventId !== 'string' || !Array.isArray(p.coveredRunIds) || !p.coveredRunIds.length || p.coveredRunIds.some((v) => typeof v !== 'string')) return null;
  } else if (['summary', 'coveredEventId', 'coveredRunIds'].some((key) => p[key] !== undefined)) return null;
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(p, key)).map((key) => [key, p[key]]));
}

function validateMeter(p, sessionId) {
  if (p.category !== undefined && (p.provider !== "ollama" ||
      !(p.httpStatus >= 400 ? p.category === httpFailure(p.httpStatus).category : nativeCategories.includes(p.category)))) return null;
  if (p.httpStatus !== undefined && (!Number.isInteger(p.httpStatus) || p.httpStatus < 100 || p.httpStatus > 599)) return null;
  const fields = ['id', 'sessionId', 'runId', 'httpStatus', 'category', 'toolExecutionOffset', 'provider', 'model', 'actualModel', 'requestKind', 'sentInputTokens', 'beforeInputTokens', 'afterInputTokens', 'compacted', 'library', 'startedAt', 'endedAt', 'status', 'encoding', 'estimatedInputTokens', 'actualInputTokens', 'actualOutputTokens', 'actualTotalTokens', 'cachedInputTokens', 'cacheWriteTokens', 'longCacheWriteTokens', 'timing', 'providerRequestCost', 'providerCostEstimated', 'pricing', 'actualPricing', 'estimatedInputCost', 'estimatedRequestCost'];
  if (Object.keys(p).some((key) => !fields.includes(key)) || p.sessionId !== sessionId || p.library !== 'js-tiktoken' || !isActiveProvider(p.provider) || typeof p.model !== 'string' || p.model.length > 200 || !['running', 'completed', 'failed', 'incomplete'].includes(p.status)) return null;
  if (typeof p.runId !== 'string' || !Number.isFinite(p.startedAt) || (p.endedAt !== undefined && !Number.isFinite(p.endedAt))) return null;
  if (p.requestKind !== undefined && !['answer', 'summary', 'extraction'].includes(p.requestKind)) return null;
  if (p.compacted !== undefined && typeof p.compacted !== 'boolean') return null;
  if (p.actualModel !== undefined && (typeof p.actualModel !== 'string' || p.actualModel.length > 200)) return null;
  if (p.encoding !== undefined && !['o200k_base', 'cl100k_base'].includes(p.encoding)) return null;
  for (const key of ['sentInputTokens', 'beforeInputTokens', 'afterInputTokens', 'toolExecutionOffset', 'estimatedInputTokens', 'actualInputTokens', 'actualOutputTokens', 'actualTotalTokens', 'cachedInputTokens', 'cacheWriteTokens', 'longCacheWriteTokens']) if (p[key] !== undefined && (!Number.isSafeInteger(p[key]) || p[key] < 0)) return null;
  if(p.timing !== undefined && (!p.timing || typeof p.timing !== 'object' || Array.isArray(p.timing) || Object.entries(p.timing).some(([k,v])=>!providerTimingFields.includes(k)||!Number.isFinite(v)||v<0)))return null;
  if (p.providerCostEstimated !== undefined && typeof p.providerCostEstimated !== 'boolean') return null;
  for (const key of ['providerRequestCost', 'estimatedInputCost', 'estimatedRequestCost']) if (p[key] !== undefined && (!Number.isFinite(p[key]) || p[key] < 0)) return null;
  for (const name of ['pricing', 'actualPricing']) if (p[name] !== undefined) {
    const price = p[name];
    if (!price || typeof price !== 'object' || Object.keys(price).some((key) => !['currency', 'inputPerMillion', 'outputPerMillion', 'cachedInputPerMillion', 'cacheWritePerMillion', 'longCacheWritePerMillion', 'source', 'asOf'].includes(key)) || price.currency !== 'USD' || !['openai-model-page','google-pricing','opencode-discovery','opencode-mixed','opencode-catalog','opencode-fallback'].includes(price.source) || typeof price.asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(price.asOf)) return null;
    if (['inputPerMillion', 'outputPerMillion'].some((key) => !Number.isFinite(price[key]) || price[key] < 0) || ['cachedInputPerMillion','cacheWritePerMillion','longCacheWritePerMillion'].some(key => price[key] !== undefined && (!Number.isFinite(price[key]) || price[key] < 0))) return null;
  }
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(p, key)).map((key) => [key, p[key]]));
}

export function createSessionServer(databasePath, options = {}) {
  const runtime = resolveRuntimeConfig(process.env, {databasePath, dataDir:options.dataDir, safeStartup:options.safeStartup});
  validateRuntimePaths(runtime);
  if (runtime.safeStartup) return createSafeStartupServer(runtime);
  databasePath = runtime.databasePath;
  options = {...options, mcpOptions:{tlsDirectory:process.env.DAY18_MCP_TLS_DIR || runtime.tlsDir,...options.mcpOptions}};
  if(options.mockModel && process.env.NODE_ENV==='production')throw new Error('The test model is unavailable in production.');
  mkdirSync(dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  const admission = createDailyAdmission(db, options.admission);
  const credentialRoutes = createCredentialRoutes(options.credentialStore, options.fetcher, admission);
  const ollama=createOllamaConnection(db, {
    admission,
    fetcher:options.ollamaFetch??options.fetcher,baseUrl:options.ollamaBaseUrl,allowedOrigins:options.ollamaAllowedOrigins,
    store:options.credentialStore ?? new MacKeychainStore(),
    changed:()=>policyProvider.invalidateOllama(), authorized:req=>access.current(req)?.role==="ADMIN",
  });
  const experimentRoutes = createExperimentRoutes(createExperimentRepository(db));
  const legacyWorker = {
    providerId: process.env.DAY18_WORKER_VALIDATOR_PROVIDER,
    modelId: process.env.DAY18_WORKER_VALIDATOR_MODEL,
  };
  const initialAssignments = parseAiAssignments({ ...aiSystemDefaults, workerValidator: legacyWorker }) ?? aiSystemDefaults;
  const aiConfiguration = createAiConfigurationRepository(db, { defaults: aiSystemDefaults, initialAssignments });
  const profiles = createContextProfileRepository(db);
  const profileRoutes = createContextProfileRoutes(profiles);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 200),
      createdAt INTEGER NOT NULL
    );
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS history_events (
      id TEXT PRIMARY KEY,
      sessionId TEXT NOT NULL REFERENCES sessions(id),
      sequence INTEGER NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('message', 'run', 'tool-call', 'tool-result', 'metering', 'context')),
      payload TEXT NOT NULL CHECK(json_valid(payload)),
      UNIQUE(sessionId, sequence)
    );
    CREATE TABLE IF NOT EXISTS session_facts (
      sessionId TEXT PRIMARY KEY REFERENCES sessions(id),
      facts TEXT NOT NULL CHECK(json_valid(facts)),
      coveredMessageId TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS custom_functions (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, pseudocode TEXT NOT NULL
    );`);
  // SQLite cannot alter a CHECK constraint. Rebuild only the event table, atomically preserving every row.
  const historySchema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'history_events'").get().sql;
  if (!historySchema.includes("'context'")) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE history_events_extended (
        id TEXT PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES sessions(id), sequence INTEGER NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('message', 'run', 'tool-call', 'tool-result', 'metering', 'context')),
        payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(sessionId, sequence)
      );
      INSERT INTO history_events_extended SELECT id, sessionId, sequence, type, payload FROM history_events;
      DROP TABLE history_events;
      ALTER TABLE history_events_extended RENAME TO history_events;`);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); db.close(); throw error; }
  }
  if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'requestTokenLimit')) {
    db.exec('ALTER TABLE sessions ADD COLUMN requestTokenLimit INTEGER NOT NULL DEFAULT 0 CHECK(requestTokenLimit >= 0)');
  }
  const sessionColumns = db.prepare('PRAGMA table_info(sessions)').all().map(column => column.name);
  if (!sessionColumns.includes('contextStrategy')) db.exec("ALTER TABLE sessions ADD COLUMN contextStrategy TEXT NOT NULL DEFAULT 'token-budget' CHECK(contextStrategy IN ('token-budget','key-facts'))");
  if (!sessionColumns.includes('recentMessages')) db.exec('ALTER TABLE sessions ADD COLUMN recentMessages INTEGER NOT NULL DEFAULT 10 CHECK(recentMessages > 0)');
  if (!sessionColumns.includes('fullContext')) db.exec('ALTER TABLE sessions ADD COLUMN fullContext INTEGER NOT NULL DEFAULT 0 CHECK(fullContext IN (0,1))');
  if (!sessionColumns.includes('slidingSelected')) db.exec('ALTER TABLE sessions ADD COLUMN slidingSelected INTEGER NOT NULL DEFAULT 0 CHECK(slidingSelected IN (0,1))');
  if (!sessionColumns.includes('stickySelected')) {
    db.exec("ALTER TABLE sessions ADD COLUMN stickySelected INTEGER NOT NULL DEFAULT 0 CHECK(stickySelected IN (0,1)); UPDATE sessions SET stickySelected=1 WHERE contextStrategy='key-facts' AND fullContext=0 AND slidingSelected=0");
  }
  if (!sessionColumns.includes('memorySelected')) db.exec('ALTER TABLE sessions ADD COLUMN memorySelected INTEGER NOT NULL DEFAULT 0 CHECK(memorySelected IN (0,1))');
  db.exec(`CREATE TABLE IF NOT EXISTS sliding_sessions (
    parentId TEXT PRIMARY KEY REFERENCES sessions(id), childId TEXT UNIQUE NOT NULL REFERENCES sessions(id)
  )`);
  db.exec('CREATE TABLE IF NOT EXISTS sticky_sessions (parentId TEXT PRIMARY KEY REFERENCES sessions(id), childId TEXT UNIQUE NOT NULL REFERENCES sessions(id))');
  db.exec('CREATE TABLE IF NOT EXISTS memory_sessions (parentId TEXT PRIMARY KEY REFERENCES sessions(id), childId TEXT UNIQUE NOT NULL REFERENCES sessions(id))');
  db.exec("CREATE TABLE IF NOT EXISTS session_memory (sessionId TEXT PRIMARY KEY REFERENCES sessions(id), revision INTEGER NOT NULL DEFAULT 0, entries TEXT NOT NULL CHECK(json_valid(entries)))");
  if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'updatedAt')) {
    db.exec(`ALTER TABLE sessions ADD COLUMN updatedAt INTEGER NOT NULL DEFAULT 0;
      UPDATE sessions SET updatedAt = MAX(createdAt, COALESCE((SELECT MAX(COALESCE(json_extract(payload,'$.endedAt'), json_extract(payload,'$.createdAt'), json_extract(payload,'$.startedAt'),0)) FROM history_events WHERE sessionId = sessions.id),0));`);
  }
  const activeAssignments = () => aiConfiguration.get().assignments;
  const embeddingAssignment = () => activeAssignments().embeddings;
  const turnContexts=createTurnContextStore({resolve:id=>resolveSessionPersonalization(db,id),
    instructionAssignment: () => options.instructionDetector && (options.instructionDetectorEnabled?.() ?? true)
      ? activeAssignments().instructionDetector : undefined,
    now:options.turnContextOptions?.now,ttlMs:options.turnContextOptions?.ttlMs,maxEntries:options.turnContextOptions?.maxEntries});
  const instructionProposals=createInstructionProposalStore(options.instructionProposalOptions);
  const recordDetectorMeter=async ({sessionId,runId,meter})=>{
    const payload=validateMeter({...meter,sessionId,runId},sessionId);
    if (!payload || payload.requestKind!=='extraction') throw new Error('Invalid detector meter.');
    const run=db.prepare("SELECT 1 FROM week3_history_events WHERE sessionId=? AND type='run' AND json_extract(payload,'$.id')=? LIMIT 1").get(sessionId,runId);
    if (!run) throw new Error('Detector meter run unavailable.');
    db.prepare("INSERT INTO week3_history_events(id,sessionId,sequence,type,payload) VALUES(?,?,(SELECT COALESCE(MAX(sequence),0)+1 FROM week3_history_events WHERE sessionId=?),'metering',?)").run(randomUUID(),sessionId,sessionId,JSON.stringify(payload));
  };
  const unavailableDetector={detect:async()=>({ok:false,error:{code:'EXECUTION_FAILED'}})};
  const processInstructionTurn=async input=>{
    const detector={detect:async (value, assignment)=>{
      if(!assignment)return unavailableDetector.detect();
      try {
        const selections=db.prepare(`SELECT DISTINCT json_extract(payload,'$.provider') AS providerId,
          json_extract(payload,'$.model') AS model FROM week3_history_events
          WHERE sessionId=? AND type='metering' AND json_extract(payload,'$.runId')=?
          AND (json_extract(payload,'$.requestKind') IS NULL OR json_extract(payload,'$.requestKind')='answer')`).all(input.sessionId,input.runId);
        // Missing or conflicting historical selection cannot authorize an auxiliary call.
        if(selections.length!==1)return unavailableDetector.detect();
        if(selections[0].providerId!==assignment.providerId ||
          typeof selections[0].model!=='string' || !selections[0].model ||
          await assignmentProblem('instructionDetector', assignment) ||
          !policyProvider.registry.modelOptionsFor(assignment.providerId).includes(selections[0].model))return unavailableDetector.detect();
        return await createServerInstructionDetector({providerId:assignment.providerId,model:assignment.modelId,parameters:assignment.parameters},policyProvider.registry,
          meter=>(options.instructionDetectorMeter ?? recordDetectorMeter)({sessionId:input.sessionId,runId:input.runId,meter}),
          options.instructionDetectorTransport ?? transport).detect(value);
      } catch { return unavailableDetector.detect(); }
    }};
    return createInstructionCoordinator({db,profiles,resolve:resolveSessionPersonalization,contexts:turnContexts,proposals:instructionProposals,detector}).process(input);
  };
  const decideInstructionProposal=input=>createInstructionCoordinator({db,profiles,resolve:resolveSessionPersonalization,contexts:turnContexts,proposals:instructionProposals,detector:unavailableDetector}).decide(input);
  const week3Routes = createWeek3Routes(db, validateEvent, {topicProcess:options.topicProcess,mockModel:options.mockModel,mockSummaryFailure:options.mockSummaryFailure,decideInstructionProposal,checkChatWrite:(req,path)=>invariants.guard(req,path)});
  const mcpRepo = createMcpRepository(db);
  const sessionMcpRoutes = createSessionMcpRoutes(db, () => mcpManager.updateWatches());
  const mcpManager = createMcpConnectionManager(db, options.credentialStore ?? new MacKeychainStore(), options.mcpOptions, mcpRepo);
  const mcpRoutes = createMcpRoutes(mcpManager, options.mcpOptions?.oauth?.openBrowser);
  const permissionRoute = createSessionPermissionRoute(db, options.executionOptions?.readMcpPolicy);
  const workerRepository=createWorkerRepository(db),workerTransitions=createWorkerTransitionRepository(db, options.workerTransitionOptions);
  const evaluateWorker=async prepared=>{
    if(options.workerEvaluator)return options.workerEvaluator(prepared);
    const assignment = activeAssignments().workerValidator;
    const {providerId,modelId:model} = assignment;
    if(await assignmentProblem('workerValidator', assignment))return {ok:false,error:'configuration_error'};
    const {snapshot,state,revision,binding}=prepared;
    const steps=snapshot.document.steps;
    const sanitizedSteps=steps.map(({evaluation,...step})=>step);
    const input={sessionId:state.sessionId,revision,snapshot:{...snapshot,document:{schemaVersion:1,steps:sanitizedSteps}},results:state.results.map((entry,index)=>{
      const step=steps[index],value=entry.result;
      const result=value.type==='question'?`Selected option ${value.optionId}: ${step.options.find(option=>option.id===value.optionId).text}`:value.status==='problem'?`Problem: ${value.reason}`:'Completed';
      const criteria=step.evaluation.kind==='correct_option'?`${step.evaluation.criteria} Correct option ID: ${step.evaluation.optionId}.`:step.evaluation.criteria;
      return {stepId:step.id,result,criteria};
    })};
    const validator=createWorkerAiValidator({providerId,model,parameters:assignment.parameters},policyProvider.registry,{transport:options.workerValidatorTransport ?? transport,isCurrent:async()=>{
      const latest=workerTransitions.load(state.sessionId);
      return latest.ok && latest.data.revision===binding.sourceRevision;
    }});
    return validator.evaluate(input);
  };
  const workerRoutes = createWorkerRoutes(workerRepository,workerTransitions,evaluateWorker);
  const functions = db.prepare('SELECT id, name, description, pseudocode FROM custom_functions ORDER BY rowid');
  const findFunction = db.prepare('SELECT id, name, description, pseudocode FROM custom_functions WHERE id = ?');
  const insertFunction = db.prepare('INSERT INTO custom_functions (id, name, description, pseudocode) VALUES (?, ?, ?, ?)');
  const updateFunction = db.prepare('UPDATE custom_functions SET name = ?, description = ?, pseudocode = ? WHERE id = ?');
  const deleteFunction = db.prepare('DELETE FROM custom_functions WHERE id = ?');
  const invariantStore = createInvariantStore(db);
  migrateTaskOwnership(db,invariantStore);
  const providerAvailable = id => policyProvider.registry.executionOptions().some(p => p.id === id);
  // Resolve display labels locally. A legacy auto-name may contain instructions.
  const sink = options.schedulerOptions?.log;
  const log = sink && ((event, fields) => {
    let labels;
    try {
      const task = db.prepare("SELECT CASE WHEN name=substr(trim(instructions),1,80) THEN 'Scheduled task' ELSE name END AS taskName FROM scheduled_tasks WHERE id=?").get(fields.taskId);
      const tool = fields.toolId && db.prepare("SELECT t.original_name AS toolName,c.name AS connectionName FROM mcp_tools t JOIN mcp_connections c ON c.id=t.connection_id WHERE t.id=?").get(fields.toolId);
      labels = {...task, ...tool};
    } catch { /* Storage diagnostics must remain available if a label lookup fails. */ }
    sink(event, {...fields, ...labels, taskId: /^[0-9a-f-]{36}$/i.test(fields.taskId) ? fields.taskId : undefined});
  });
  const scheduledTasks = createScheduledTasks(db, {...options.executionOptions, providerAvailable, log});
  const week4Execution = createWeek4Execution(db,{...options.executionOptions,admission,mcpManager,scheduledTasks,schedulerLog:log});
  const send = createSavedProviderTransport(options.credentialStore,options.fetcher,undefined,undefined,ollama,admission);
  // Internal Manager calls can omit the wire limit. Enforce their existing reply
  // allowance when capped. Raw client requests must supply their own bound.
  const transport = (provider,body,...args) => {
    if (admission?.capped && provider !== "ollama" && body?.model &&
        body.max_output_tokens == null && body.max_completion_tokens == null) {
      const {replyTokens} = managerContextBudget({providerId:provider,model:body.model,registry:policyProvider.registry});
      body = {...body,...managerOutputFields(provider,body,replyTokens)};
    }
    return send(provider,body,...args);
  };
  const journalRoute=sessionToolJournal(db);
  const policyProvider = invariantProvider(week4Execution.transport(transport),options.catalogFetch,ollama.discover);
  async function assignmentProblem(componentId, assignment) {
    if (assignment.providerId !== 'openai' && !await policyProvider.discover(assignment.providerId))
      return 'Model catalog is unavailable. Refresh the provider and retry.';
    return aiAssignmentProblem(policyProvider.registry, componentId, assignment);
  }
  const aiConfigurationRoutes = createAiConfigurationRoutes(aiConfiguration, policyProvider);
  const compatibility = options.invariantAdapter ? async () => null : policyProvider.compatibility;
  const schedulerRoute = schedulerRoutes(db, scheduledTasks, journalRoute, policyProvider.parameterProblem);
  const commands = createChatCommands(db, invariantStore, options.invariantAdapter ?? policyProvider.adapter, compatibility, {
      turnContexts, processInstructionTurn, scheduledTasks, providerAvailable, embeddingAssignment, parameterProblem:policyProvider.parameterProblem,
      createConversationalRag:(input,current,publish)=>new ConversationalRag(chatRagService,input,current,publish),
      week4Execution, instrumentAdapter: !!options.invariantAdapter,
      mockAdapter:options.mockModel ? model=>createDevManagerMock(model,async()=>!!options.mockSummaryFailure?.()) : undefined,
      processSegments:options.topicProcess ? (id,run)=>options.topicProcess(createTopicRepository(db),id,run) : undefined,
    });
  const invariants = createInvariantRoutes(db, invariantStore, compatibility, commands);
  const notificationRoutes = createNotificationRoutes(db, mcpManager.visibleWatchIds, mcpManager.subscriptionIds, mcpManager.unsubscribe);
  const knowledge = createKnowledgeDocuments(db, runtime.originalsDir);
  const chunkApprovals=options.chunkApprovals!==false;
  const chunkStore = createChunkStore(db,knowledge,undefined,{chunkApprovals});
  if(chunkApprovals) { try { migrateChunkApproval(db); } catch(error) { db.close(); throw error; } }
  const approvalRoute=chunkApprovals ? chunkApprovalRoutes(createChunkApprovalService(db)) : null;
  const chunkRoute = chunkRoutes(chunkStore);
  const embeddingProvider=options.embeddingProvider??createEmbeddingProvider(credentialRoutes,ollama);
  const resolveEmbedding=assignment=>configuredEmbedding(assignment,ollama);
  const vectorStore=options.vectorStore??QdrantVectorStore.configured;
  const indexService=createIndexService(db,chunkStore,embeddingProvider,vectorStore,{enforceChunkApproval:chunkApprovals,approvalSync:chunkApprovals && options.approvalSync===true,approvalSyncOptions:options.approvalSyncOptions});
  const eligibility=chunkApprovals ? createApprovalEligibility(db,indexService) : null;
  const queryHistory=createQueryHistory(db);
  const queryHistoryRoute=queryHistoryRoutes(queryHistory);
  const ragService=new RagService(new RetrievalService(indexService,embeddingProvider,vectorStore,{approvalEligibility:eligibility,resolveEmbedding}),
    conversationalAdapter(policyProvider.registry,transport,policyProvider.discover,{guardedTransport:chunkApprovals}), undefined, queryHistory, new LexicalRetrievalService(db));
  const chatRagService={...ragService,adapter:conversationalAdapter(policyProvider.registry,week4Execution.transport(transport),policyProvider.discover,{guardedTransport:chunkApprovals})};
  const answerRoute=ragRoutes(ragService, {activeAssignments, assignmentProblem});
  const indexRoute=indexRoutes(indexService, embeddingAssignment, resolveEmbedding);
  const vectorExplorerRoute=explorerRoute(indexService,chunkStore,vectorStore,embeddingAssignment);
  const knowledgeRoute = knowledgeRoutes(knowledge,indexService);
  const access = accessStore(options.accessDb ?? db, environment === "PROD");
  const snapshot = monitoringReader(db);
  const monitoring = monitoringRoutes({db, admission, snapshot, ollama, monitoring:options.monitoring, activeAssignments, assignmentProblem, policyProvider, access});
  const mobile = mobileRoutes(db,commands,invariantStore,activeAssignments,policyProvider,transport,access);
  const handle = async (req, res) => {
    let protect;
    const interactiveSignal = () => {
      const controller = new AbortController();
      if (res.destroyed) controller.abort();
      else res.once("close", () => { if (!res.writableEnded) controller.abort(); });
      return controller.signal;
    };
    let executionStream;
    const openStream = (authorized) => executionStream ??= createExecutionStream(res, authorized);
    const reply = (status, body, options) => {
      const denied = status >= 500 && admission?.denial();
      if (denied) {
        ({status,body} = denied);
        options = {streamFailure:{message:body.error,receipt:body}};
      }
      if (executionStream?.started) { void executionStream.finish(status,body,options?.streamFailure?.receipt,options?.streamFailure?.message); return; }
      if (res.destroyed) return;
      if(protect && status>=200 && status<300)body=protect(body);
      res.writeHead(status, { 'Content-Type': options?.contentType ?? 'application/json', 'Cache-Control': 'no-store' });
      res.end(options?.contentType ? body : JSON.stringify(body));
    };
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) {
      reply(403, { error: "Host not allowed." }); return;
    }
    // Mutations must originate from the same local UI host. No cross-origin access is enabled.
    if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
      reply(403, { error: 'Origin not allowed.' }); return;
    }
    const path = new URL(req.url, 'http://localhost').pathname;
    try {
      if (path === '/api/version' && req.method === 'GET') {
        reply(200, { version: backendVersion, environment });
        return;
      }
      if (req.headers["sec-fetch-site"]==="cross-site" &&
          !(req.method==="GET" && path==="/api/mcp-connections/oauth/callback")) {
        return reply(403,{error:"Access denied."});
      }
      const client = access.current(req);
      if (path === '/api/health' && ['GET','HEAD'].includes(req.method)) {
        reply(200,{status:'ready',mode:'application',applicationReady:true,...(client?.role==='ADMIN' && runtimeDiagnostics(runtime))}); return;
      }
      if (path === "/api/access" && req.method === "GET") {
        reply(200,{role:client?.role ?? null,...(admission && {serverOnly:true})}); return;
      }
      if (["/api/access/mobile","/api/access/desktop"].includes(path) && req.method === "POST") {
        if (client || !req.headers.origin) return reply(403,{error:"Pairing denied."});
        let body;
        try { body=await input(req); } catch { return reply(400,{error:"Invalid request."}); }
        const role = path==="/api/access/mobile" ? "MOBILE" : "ADMIN";
        const cookie = Object.keys(body).length===1 && access.exchange(body.code,role);
        if (!cookie) return reply(403,{error:"Pairing denied."});
        res.setHeader("Set-Cookie",cookie);
        return reply(200,{role});
      }
      if (!client) return reply(401,{error:"Pairing required."});
      if (path.startsWith("/api/monitoring/")) {
        if (client.role !== "ADMIN") return reply(403,{error:"Access denied."});
        return await monitoring(req,path,reply,interactiveSignal());
      }
      if (client.role==="MOBILE")
        return await mobile(client,req,path,reply,openStream);
      if (client.role!=="ADMIN") return reply(403,{error:"Access denied."});
      if (await ollama.route(req,path,reply,interactiveSignal,openStream)) return;
      if (await experimentRoutes(req,path,reply)) return;
      if (await aiConfigurationRoutes(req,path,reply)) return;
      if (path === serverTimePath && req.method === 'GET') { reply(200, {...serverClock(), ...(admission && {serverOnly:true})}); return; }
      if (await invariants.route(req,path,reply,openStream)) return;
      protect=invariants.guard(req,path);
      const usageRoute = path.match(/^\/api\/week3\/sessions\/([a-zA-Z0-9-]+)\/usage$/);
      if (usageRoute && req.method === 'GET') {
        const [, id] = usageRoute;
        if (!db.prepare('SELECT 1 FROM week3_sessions WHERE id=?').get(id)) { reply(404,{error:'Session not found.'}); return; }
        const rows = db.prepare("SELECT type,payload,id,sessionId,sequence FROM week3_history_events WHERE sessionId=? AND type IN ('run','context','metering') ORDER BY sequence").all(id)
          .map(row=>({...row,payload:JSON.parse(row.payload)}));
        const filter = invariants.guard(req,path.replace(/usage$/, 'events'));
        const events = filter ? filter(rows) : rows;
        const byType = type => events.filter(row=>row.type===type).map(row=>row.payload);
        reply(200,aggregateSessionStats({conversation:{id},runs:byType('run'),contextEvents:byType('context'),requestMeters:byType('metering')}));
        return;
      }
      if (await profileRoutes(req, path, reply) || await week3Routes(req, path, reply)) {
        if (req.method === "DELETE") mcpManager.updateWatches();
        return;
      }
      if (await answerRoute(req,path,reply,interactiveSignal,openStream)) return;
      if (await queryHistoryRoute(req,path,reply)) return;
      if (await vectorExplorerRoute(req,path,reply)) return;
      if (await indexRoute(req,path,reply)) return;
      if (approvalRoute && await approvalRoute(req,path,reply)) return;
      if (await chunkRoute(req,path,reply)) return;
      if (await knowledgeRoute(req,path,reply)) return;
      if (await workerRoutes(req, path, reply)) return;
      if (await schedulerRoute(req,path,reply)) return;
      if (journalRoute(req,path,reply)) return;
      if (await permissionRoute(req, path, reply)) return;
      if (sessionMcpRoutes(req, path, reply)) return;
      if (notificationRoutes(req, path, reply)) return;
      if (await mcpRoutes(req, path, reply, res)) return;
      if (await credentialRoutes(req, path, reply, interactiveSignal, openStream)) return;
      const functionRoute = path.match(/^\/api\/functions(?:\/([a-zA-Z0-9-]{1,100}))?$/);
      if (functionRoute) {
        const functionId = functionRoute[1];
        if (req.method === 'GET' && !functionId) { reply(200, functions.all()); return; }
        if (req.method === 'DELETE' && functionId) {
          if (!deleteFunction.run(functionId).changes) { reply(404, {error:'Function not found.'}); return; }
          reply(200, {id:functionId}); return;
        }
        if ((req.method === 'POST' && !functionId) || (req.method === 'PUT' && functionId)) {
          if (!req.headers['content-type']?.startsWith('application/json')) { reply(415, {error:'JSON required.'}); return; }
          let body = '';
          for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 1048576) { reply(413, {error:'Function too large.'}); return; } }
          let value; try { value=JSON.parse(body); } catch { reply(400, {error:'Invalid JSON.'}); return; }
          if (!value || Object.keys(value).sort().join() !== 'description,id,name,pseudocode' || typeof value.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(value.id) || (functionId && value.id !== functionId) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200 || typeof value.description !== 'string' || !value.description.trim() || value.description.length > 10000 || typeof value.pseudocode !== 'string' || value.pseudocode.length > 500000) { reply(400, {error:'Invalid Function.'}); return; }
          if (req.method === 'POST') {
            if (findFunction.get(value.id)) { reply(409, {error:'Function already exists.'}); return; }
            insertFunction.run(value.id,value.name,value.description,value.pseudocode);
          } else if (!updateFunction.run(value.name,value.description,value.pseudocode,value.id).changes) { reply(404, {error:'Function not found.'}); return; }
          reply(req.method === 'POST' ? 201 : 200, findFunction.get(value.id)); return;
        }
        reply(405, {error:'Method not allowed.'}); return;
      }
      reply(404, { error: 'Not found.' });
    } catch (error) {
      if(error instanceof InvariantError){reply(error.status,{error:error.message});return;}
      snapshot.observe(error?.code === 'ERR_SQLITE_ERROR' ? 'database' : 'backend');
      reply(500, { error: 'Session storage operation failed.' });
    }
  };
  const server = createServer(admission
    ? (req,res) => admission.within("general", randomUUID(), () => handle(req,res))
    : handle);
  server.executeWeek4Turn = (sessionId, command) => commands.executeWeek4Turn(sessionId, command);
  server.scheduledTasks = {
    createTask: scheduledTasks.createTask, deleteTask: scheduledTasks.deleteTask, review: scheduledTasks.acknowledgeReview, getTask: scheduledTasks.getTask,
    configure: scheduledTasks.configure, materialize: scheduledTasks.materialize,
    getOccurrence: scheduledTasks.getOccurrence,
    start: id => scheduledTasks.changeLifecycle(id, "start"),
    pause: id => scheduledTasks.changeLifecycle(id, "pause"),
    resume: id => scheduledTasks.changeLifecycle(id, "resume"),
    stop: id => scheduledTasks.changeLifecycle(id, "stop"),
    executeOccurrence: id => week4Execution.service.track(scheduledTasks.executeOccurrence(id, (task, input) =>
      executeScheduledTurn(db, week4Execution, task, input, options.invariantAdapter ?? policyProvider.scheduledAdapter, !!options.invariantAdapter, log))),
  };
  const scheduler = startScheduler(scheduledTasks, server.scheduledTasks.executeOccurrence, {...options.schedulerOptions,log});
  if (options.monitoringDirectory)
    server.once("close", startMonitoringExport(snapshot, options.monitoringDirectory));
  server.once("listening", () => snapshot.observe("listening"));
  server.runtime = runtime;
  server.stopExecutions = async () => {
    await scheduler.close();
    week4Execution.service.shutdown();
  };
  server.on('close', async () => {
    await server.stopExecutions();
    await Promise.all([week4Execution.service.drain(), mcpManager.close()]);
    await indexService.close();
    await chunkStore.close();
    await knowledge.close();
    db.close();
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
  // Approval-to-Qdrant synchronization remains opt-in until in-flight crash fencing is resolved.
  const args=process.argv.slice(2);let databasePath;let options={safeStartup:args[0]==='--safe-startup'};let port=localServer.apiPort;
  if(options.safeStartup) {
    if(args.length!==1 && !(args.length===3 && args[1]==='--port')) throw new RuntimeConfigError('Usage: --safe-startup [--port <port>]');
    if(args.length===3){port=Number(args[2]);if(!Number.isSafeInteger(port)||port<0||port>65535)throw new RuntimeConfigError('Invalid backend port.');}
  }
  const runtime=resolveRuntimeConfig(process.env,{safeStartup:options.safeStartup});
  validateRuntimePaths(runtime);
  if (!args.length) {
    const productionPath=runtime.databasePath;
    if(existsSync(productionPath)) {
      const current=new DatabaseSync(productionPath,{readOnly:true});let needsMigration;
      try {
        const table=current.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_chunk_approval'").get();
        needsMigration=!table || !current.prepare('PRAGMA table_info(knowledge_chunk_approval)').all().some(c=>c.name==='explicit');
      } finally { current.close(); }
      if(needsMigration){const result=await prepareApprovalMigration(productionPath,runtime.backupsDir);console.log('Approval migration preflight passed; backup: '+result.backupPath);}
    }
  }
  if(args.length && !options.safeStartup){
    if(![3,5].includes(args.length) || args[0]!=='--topic-mock' || args[1]!=='--db' || !args[2] || (args.length===5 && args[3]!=='--port'))throw new Error('Usage: node backend/sessions.mjs [--topic-mock --db <temporary database path> [--port <port>]]');
    if(args.length===5){port=Number(args[4]);if(!Number.isSafeInteger(port) || port<0 || port>65535)throw new Error('Invalid backend port.');}
    if(process.env.NODE_ENV==='production')throw new RuntimeConfigError('The topic mock is unavailable in production.');
    const { realpathSync, lstatSync, existsSync }=await import('node:fs');const { resolve, dirname, sep }=await import('node:path');const { tmpdir }=await import('node:os');
    databasePath=resolve(args[2]);const parent=realpathSync(dirname(databasePath));const roots=[realpathSync(tmpdir()),realpathSync('/tmp')];
    if(!roots.some(root=>parent===root || parent.startsWith(root+sep)) || (existsSync(databasePath) && lstatSync(databasePath).isSymbolicLink()))throw new Error('The topic mock requires an isolated database under a temporary directory.');
    const mockProcessor=(await import('./dev-topic-mock.mjs')).processMockTopic;
    options={topicProcess:async(...parameters)=>{if(existsSync(databasePath+'.fail-topic'))throw new Error('Synthetic topic failure.');return mockProcessor(...parameters);},mockModel:true,
      mockSummaryFailure:()=>existsSync(databasePath+'.fail-summary'),
      credentialStore:{status:async()=>false,save:async()=>{throw new Error('Credentials are disabled in test mode.');},forget:async()=>{},read:async()=>{throw new Error('Credentials are disabled in test mode.');}},
      fetcher:async()=>{throw new Error('External provider requests are disabled in test mode.');}};
  }
  const detectorStartup=options.safeStartup ? null : createInstructionDetectorStartup(process.env.DAY18_INSTRUCTION_DETECTOR_PROVIDER,process.env.DAY18_INSTRUCTION_DETECTOR_MODEL);
  if(detectorStartup) options={...options,instructionDetector:detectorStartup.config,instructionDetectorEnabled:detectorStartup.isEnabled};
  if (!args.length) options.schedulerOptions = {log:schedulerLogger(runtime.logsDir)};
  const server = createSessionServer(databasePath,options);
  server.on('error',()=>{console.error('Backend listener failed; check the local port and permissions.');process.exitCode=1;server.close();});
  server.listen(port, localServer.host, () => console.log(JSON.stringify({message:'Session backend ready',origin:`http://127.0.0.1:${server.address().port}`,mode:options.safeStartup?'safe-verification':'application',...runtimeDiagnostics(server.runtime)})));
  // SIGUSR2 disables admission of future detector calls; admitted operations finish normally.
  if(detectorStartup) process.on('SIGUSR2', () => { detectorStartup.disable(); console.log('Instruction detection disabled.'); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.stopExecutions(); server.close(); });
  } catch(error) {
    console.error(error instanceof RuntimeConfigError || error.code==='D21_SCHEMA_INCOMPATIBLE' ? error.message : 'Backend startup failed; inspect configuration and schema using an isolated environment.');
    process.exitCode=1;
  }
}
