import {providerExecutionEvents,wantsExecutionStream} from "./execution-stream.mjs";
import { defaultProviderRequestTimeoutMs } from "../shared/provider-contract.ts";
import { readParameterRows } from "../shared/api-parameters.ts";
import { isActiveProvider } from "../shared/active-providers.ts";
import {
  analyzeQuestion,
  analysisSchema,
  analysisMessages,
} from "./knowledge-query-analysis.mjs";
import { HybridRetrievalService } from "./knowledge-hybrid.mjs";
import { ragConfig, ragRoute } from "../shared/knowledge-rag-config.ts";
import { llmUsage } from "../shared/knowledge-llm-usage.ts";
import { estimateContextInput } from "../shared/token-meter.ts";
import { embeddingPricing, embeddingProfile } from "../shared/embedding-config.ts";
import { inputTokens } from "./knowledge-embeddings.mjs";
import { strategies } from "../shared/knowledge-chunk-config.ts";
import {
  createManagerLlmAdapter,
  managerContextBudget, managerParameterProblem, managerOutputFields,
  estimateManagerRequest,
  ManagerProviderError,
} from "../shared/manager-llm-adapter.ts";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { ContextBuilder, insufficient } from "./knowledge-context.mjs";
import { localUiRequest, readConfig } from "./mcp-routes.mjs";

export function conversationalAdapter(
  registry,
  transport,
  discover,
  options = {},
) {
  const selection = (providerId, model, requireKnown = true) => {
    if (
      !isActiveProvider(providerId) ||
      !registry.get(providerId) ||
      registry.endpointFor(providerId) !==
        registry.originalEndpointFor(providerId)
    )
      throw new DocumentProblem(
        "Select a supported saved conversational provider and standard endpoint.",
        400,
      );
    if (
      typeof model !== "string" ||
      !model.trim() ||
      model.length > 200 ||
      /[\p{Cc}]/u.test(model) ||
      (requireKnown && !registry.modelOptionsFor(providerId).includes(model))
    )
      throw new DocumentProblem(
        "Select a supported conversational model in Providers.",
        400,
      );
  };
  const validateSettings = (providerId, model, parameters) => {
    selection(providerId, model);
    const config = {
      providerId,
      model,
      registry,
      maxOutputTokens: ragConfig.maxOutputTokens, parameters,
    };
    const problem = managerParameterProblem(config);
    if (problem) throw new DocumentProblem(problem, 422);
    const { replyTokens, inputBudget } = managerContextBudget(config);
    if (!inputBudget)
      throw new DocumentProblem(
        "Context limits are unavailable for this model. Refresh the provider catalog or choose another model.",
      );
    return { config, replyTokens };
  };
  const preparing = new Map();
  const prepare = async (provider, model, parameters) => {
    selection(provider, model, provider === "openai"); // Unknown catalog entries may be resolved by public discovery; invalid provider/input never is.
    const metadata = registry.capabilitiesFor(provider, model);
    const budget = managerContextBudget({
      providerId: provider,
      model,
      registry,
      maxOutputTokens: ragConfig.maxOutputTokens,
    });
    if (
      provider !== "openai" &&
      (!metadata ||
        !Number.isFinite(budget.inputBudget) ||
        !Number.isSafeInteger(metadata.maxOutputTokens))
    ) {
      const key = provider + registry.endpointFor(provider);
      let pending = preparing.get(key);
      if (!pending) {
        pending = Promise.resolve().then(() => discover(provider));
        preparing.set(key, pending);
      }
      try {
        await pending;
      } finally {
        if (preparing.get(key) === pending) preparing.delete(key);
      }
    }
    return validateSettings(provider, model, parameters);
  };
  const factory = async (providerId, model, diagnostics, purpose = {}) => {
    const { config, replyTokens } = await prepare(providerId, model, purpose.parameters);
    if (
      purpose.analysis &&
      registry.capabilitiesFor(providerId, model)?.structuredOutput !== true
    )
      throw new DocumentProblem(
        "Query Analysis requires a model with known structured-output support.",
        422,
      );
    const adapter = createManagerLlmAdapter({
      ...config,
      apiKey: "",
      signal: purpose.signal,
      stream:purpose.stream,
      transportSupportsDispatchGuard: options.guardedTransport === true,
      transport: (id, body, guard, stream) => {
        const { tools, tool_choice, ...request } = body; // Single-turn text only.
        const bound = managerOutputFields(id, request, replyTokens);
        const format = purpose.analysis
          ? id === "openai"
            ? {
                text: {
                  format: {
                    type: "json_schema",
                    name: "query_analysis",
                    strict: true,
                    schema: purpose.schema ?? analysisSchema,
                  },
                },
              }
            : id === "ollama" ? {format:purpose.schema ?? analysisSchema} : { response_format: { type: "json_object" } }
          : {};
        return transport(
          id,
          { ...request, ...bound, ...format },
          undefined,
          purpose.signal && AbortSignal.any([purpose.signal, AbortSignal.timeout(defaultProviderRequestTimeoutMs)]),
          guard,
          diagnostics,
          stream,
        );
      },
    });
    return {
      ...adapter,
      generationParameters: { maxOutputTokens: replyTokens },
    };
  };
  return Object.assign(factory, {
    validate: validateSettings,
    prepare,
    async analysisSettings(provider, model, question = "", parameters) {
      const { config } = await prepare(provider, model, parameters);
      const capability = registry.capabilitiesFor(provider, model);
      const unavailable = () => new DocumentProblem(
        "Query Analysis requires the selected model to support structured output and a sufficient context/output budget. Select a compatible model or disable Query Analysis; no alternative model will be used.",
        422,
      );
      if (capability?.structuredOutput !== true ||
          !Number.isSafeInteger(capability.maxOutputTokens) ||
          capability.maxOutputTokens < ragConfig.maxOutputTokens) throw unavailable();
      const estimate = await estimateManagerRequest({...config, messages: analysisMessages(question), tools: []});
      const schema = await estimateContextInput(model, analysisSchema);
      if (estimate.replyTokens < ragConfig.maxOutputTokens ||
          !Number.isFinite(estimate.inputBudget) ||
          !Number.isFinite(estimate.estimatedInputTokens) ||
          !Number.isFinite(schema.estimatedInputTokens) ||
          estimate.estimatedInputTokens + schema.estimatedInputTokens + 64 > estimate.inputBudget) throw unavailable();
      return { provider, model };
    },
  });
}
function validate(q) {
  if (
    !q ||
    typeof q.question !== "string" ||
    !q.question.trim() ||
    [...q.question].length > ragConfig.maxQuestionCharacters
  )
    throw new DocumentProblem(
      "Enter a question of up to " +
        ragConfig.maxQuestionCharacters +
        " characters.",
      400,
    );
  if (
    (q.queryAnalysis !== undefined && typeof q.queryAnalysis !== "boolean") ||
    (q.executionId !== undefined && (typeof q.executionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(q.executionId))) ||
    typeof q.enabled !== "boolean" ||
    typeof q.provider !== "string" ||
    typeof q.model !== "string"
  )
    throw new DocumentProblem("Select a RAG mode, provider and model.", 400);
  if (
    q.enabled &&
    (!strategies.includes(q.strategy) ||
      (q.retrievalMode !== "hybrid" && (!Number.isInteger(q.topK) || q.topK < 1 || q.topK > ragConfig.maxTopK)) ||
      (q.retrievalMode !== undefined && !["vector","lexical","hybrid"].includes(q.retrievalMode)) ||
      (q.retrievalMode === "hybrid" && [q.vectorTopK ?? ragConfig.vectorTopK,q.lexicalTopK ?? ragConfig.lexicalTopK,q.finalTopK ?? ragConfig.finalTopK].some(k => !Number.isInteger(k) || k < 1 || k > ragConfig.maxTopK)) ||
      (q.retrievalMode !== "lexical" && q.threshold !== null &&
        (!Number.isFinite(q.threshold) || Math.abs(q.threshold) > 1)))
  )
    throw new DocumentProblem(
      "Choose a valid strategy, Top K and Cosine threshold (−1 to 1).",
      400,
    );
}
function safeError(e) {
  if (e instanceof DocumentProblem) return e;
  if (e instanceof ManagerProviderError) {
    const { status, kind } = e.metadata;
    if (kind === "context-overflow")
      return new DocumentProblem(
        "Provider context limit exceeded. Reduce Top K or shorten the question.",
        422,
      );
    if ([401, 403, 404].includes(status))
      return new DocumentProblem(
        "Conversational provider unavailable (HTTP " +
          status +
          "). Check saved credentials and model access in Providers.",
        502,
      );
    return new DocumentProblem(
      "Conversational provider request failed (HTTP " + status + ").",
      502,
    );
  }
  return new DocumentProblem(
    "The conversational provider could not complete the answer. Check the saved connection and retry.",
    502,
  );
}
export class RagService {
  inFlight = new Set();
  constructor(retrieval, adapter, context = new ContextBuilder(), history = null, lexical = null) {
    Object.assign(this, { retrieval, adapter, context, history, lexical });
    this.hybrid = lexical ? new HybridRetrievalService(retrieval, lexical) : null;
  }
  async ask(input, signal, stream) {
    validate(input);
    const q={...input,retrievalInputs:undefined,queryAnalysis:input.enabled && input.queryAnalysis===true,documentIds:Array.isArray(input.documentIds)?[...input.documentIds]:input.documentIds,retrievalMode:input.retrievalMode??"vector",...(input.retrievalMode==="lexical"?{threshold:null}:{})};
    if (q.retrievalMode === "hybrid") Object.assign(q, { vectorTopK:q.vectorTopK??ragConfig.vectorTopK, lexicalTopK:q.lexicalTopK??ragConfig.lexicalTopK, finalTopK:q.finalTopK??ragConfig.finalTopK, topK:q.finalTopK??ragConfig.finalTopK });
    const retrieval=q.enabled && q.retrievalMode==="hybrid" ? this.hybrid : q.enabled && q.retrievalMode==="lexical" ? this.lexical : this.retrieval;
    if(q.enabled && !retrieval)throw new DocumentProblem("The selected retrieval mode is unavailable.",503);
    const started = performance.now();
    const stats = {
      retrievalMode: q.enabled ? q.retrievalMode : null,
      enabled: q.enabled,
      queryAnalysisEnabled:q.queryAnalysis,
      strategy: q.enabled ? q.strategy : null,
      provider: q.provider,
      model: q.model,
      returnedModel: null,
      embeddingModel: null,
      collection: null,
      rawCandidates: q.enabled ? null : [], rawCandidateCount:q.enabled ? null : 0, acceptedCandidateCount:q.enabled ? null : 0, contextIncluded: q.enabled ? null : 0, retrieved: 0, distinctSources:0, selectedDocuments:[], selectedCount:0, eligibleDocuments:null, selectionMode:"off",topK:null,threshold:null,
      embeddingTokens: null,
      inputTokens: null,
      outputTokens: null,
      answerTotalTokens:null,
      embeddingMs: null,
      retrievalMs: null,
      llmMs: null,
      contextMs: null,
      totalMs: 0,
      embeddingCost: 0,
      llmCost: 0,
      totalCost: null,
    };
    const requestKey = JSON.stringify([
      q.provider,
      q.model, q.parameters,
      q.question.trim(), q.queryAnalysis,
      q.enabled ? [q.retrievalMode, q.strategy, q.topK, q.vectorTopK, q.lexicalTopK, q.finalTopK, q.threshold, Array.isArray(q.documentIds)?[...q.documentIds].sort():q.documentIds??null] : false,
    ]);
    if (this.inFlight.has(requestKey))
      throw new DocumentProblem(
        "The same question and settings are already processing.",
        409,
      );
    signal?.throwIfAborted();
    this.inFlight.add(requestKey);
    const adapterPurpose = () => ({ parameters:q.parameters, ...(signal && {signal}),
      ...(stream && {stream:providerExecutionEvents(stream,q.provider,!q.enabled)}) });
    const analysis={enabled:q.queryAnalysis,status:q.queryAnalysis?"pending":"disabled",originalQuestion:q.question,provider:null,model:null,returnedModel:null,analysis:null,retrievalInputs:null,request:null,response:null,usage:null,durationMs:null,error:null};
    let stage="preflight";
    const progress=()=>{
      if(q.queryAnalysis && historyId)this.history?.progress?.(historyId,{stage,queryAnalysis:analysis,stats});
      if (["preflight","retrieval","analysis","context","generation","validation","commit"].includes(stage))
        void stream?.publish({type:"stage",stage});
    };
    let sources = [], retrievedSnapshot = [], dispatched = false, result, historyId;
    let providerRequest = null, providerResponse = null, modelResponse = null;
    const diagnostics = {request: value => {providerRequest=value;},response: value => {providerResponse=value;}};
    try { historyId=this.history?.begin(q); } catch { this.inFlight.delete(requestKey); throw new DocumentProblem("Query history is unavailable; the question was not sent.",503); }
    try {
      if (q.enabled && q.documentIds != null && (
        !Array.isArray(q.documentIds) || !q.documentIds.length || q.documentIds.length > 500 ||
        new Set(q.documentIds).size !== q.documentIds.length ||
        Array.from(q.documentIds).some(id => typeof id !== "string" || !id.trim())
      )) throw new DocumentProblem("Select a nonempty, valid document scope.",400);
      if(q.queryAnalysis) {
        if(q.retrievalMode==="hybrid")this.lexical.scope(q,{});
        else retrieval.scope?.(q,{});
      }
      if (stream || (q.enabled && (q.retrievalMode === "hybrid" || q.queryAnalysis))) {
        await this.adapter.prepare?.(q.provider,q.model,q.parameters);
        this.adapter.validate?.(q.provider,q.model,q.parameters);
      }
      signal?.throwIfAborted();
      stream?.start(q.executionId);
      void stream?.publish({type:"stage",stage:"preflight"});
      let adapter;
      if (!q.enabled || q.retrievalMode !== "hybrid") {
        adapter = await this.adapter(q.provider, q.model, diagnostics, adapterPurpose());
        stats.generationParameters=adapter.generationParameters??null;
      }
      let search=q;
      if(q.queryAnalysis) {
        stage="analysis";
        await analyzeQuestion(q,this.adapter,analysis,progress,signal);
        search=q.retrievalMode==="hybrid" ? {...q,retrievalInputs:analysis.retrievalInputs} : {...q,question:analysis.retrievalInputs[q.retrievalMode==="lexical"?"lexical":"vector"]};
      }
      if (q.enabled) {
        stage="retrieval"; progress();
        sources = await retrieval.retrieve(search, stats);
        stats.retrieved = sources.length;
        retrievedSnapshot = sources.map(source => ({...source}));
        stats.distinctSources = new Set(sources.map(s=>s.document_id)).size;
        if (!sources.length)
          return result = {
            status: 200,
            body: {
              answer: insufficient,
              insufficient: true,
              detail: q.retrievalMode==="hybrid" ? "No eligible chunks were returned by the available retrieval mechanisms." : q.retrievalMode==="lexical"
                ? "No approved chunks matched the lexical query in this scope."
                : !stats.embeddingModel
                ? "There are no eligible indexed batches for this strategy."
                : q.threshold !== null
                  ? "No eligible chunk met the selected similarity threshold."
                  : "The vector search returned no eligible chunks.",
              sources,
              stats,
            },
          };
      }
      if (!adapter) {
        adapter = await this.adapter(q.provider, q.model, diagnostics, adapterPurpose());
        stats.generationParameters=adapter.generationParameters??null;
      }
      stage="context"; progress();
      signal?.throwIfAborted();
      let messages;
      for (let attempt=0; ; attempt++) {
        const contextStarted=performance.now();
        try { messages = await this.context.build(q, sources, adapter); }
        finally { stats.contextMs=(stats.contextMs ?? 0)+Math.round(performance.now()-contextStarted); }
        if (!q.enabled || !retrieval.approvalEligibility) break;
        const current=retrieval.filterCurrent(sources,stats);
        if (current.length===sources.length && current.every((c,i)=>c.chunk_id===sources[i].chunk_id && c.score===sources[i].score)) break;
        sources=current;stats.retrieved=sources.length;stats.distinctSources=new Set(sources.map(s=>s.document_id)).size;
        if (!sources.length) return result = {status:200,body:{answer:insufficient,insufficient:true,detail:'No eligible knowledge base context remains.',sources,stats}};
        if (attempt>=3) throw new DocumentProblem('Approval changed repeatedly. Submit the question again.',409);
      }
      if (q.enabled) {
        try {
          retrieval.checkCurrent(sources, stats);
        } catch (error) {
          sources = [];
          stats.retrieved = 0;
          throw error;
        }
      }
      stage="answer"; progress();
      void stream?.publish({type:"stage",stage:"generation"});
      const start = performance.now();
      stats.llmCost = null;
      let output;
      try {
        const eligibility=q.enabled && retrieval.approvalEligibility;
        if (eligibility && adapter.dispatchGuardSupported !== true)
          throw new DocumentProblem('Guarded provider dispatch is unavailable.',503);
        output = await adapter.complete({
          messages,
          tools: [],
          provisionalText: !q.enabled,
          ...(eligibility ? {dispatchGuard:(invoke)=>{ const send=()=>{dispatched=true;return invoke();}; return retrieval.dispatch ? retrieval.dispatch(sources,stats,send) : eligibility.dispatch(sources,stats.collection,stats.embeddingModel,send); }} : {}),
          onMeter: async (m) => {
            stats.returnedModel = m.actualModel ?? null;
            stats.inputTokens = m.actualInputTokens ?? null;
            stats.outputTokens = m.actualOutputTokens ?? null;
            stats.answerTotalTokens = m.actualTotalTokens ?? (m.actualInputTokens!=null && m.actualOutputTokens!=null ? m.actualInputTokens+m.actualOutputTokens : null);
            stats.llmCost = m.estimatedRequestCost ?? null;
            stats.llmPricing = m.actualPricing && m.actualInputTokens != null ? {...m.actualPricing,unit:'USD per 1M tokens'} : null;
            stats.providerCost = m.providerRequestCost ?? null;
            stats.providerCostEstimated = m.providerCostEstimated ?? null;
            stats.usageBuckets = {cachedInput:m.cachedInputTokens??null,cacheWrite:m.cacheWriteTokens??null,longCacheWrite:m.longCacheWriteTokens??null};
            stats.llmOutputCost = stats.llmPricing && m.actualOutputTokens != null ? m.actualOutputTokens*m.actualPricing.outputPerMillion/1_000_000 : null;
            stats.llmInputCost = m.estimatedRequestCost != null && stats.llmOutputCost != null ? Math.max(0,m.estimatedRequestCost-stats.llmOutputCost) : null;
          },
        });
      } finally {
        stats.llmMs = Math.round(performance.now() - start);
      }
      signal?.throwIfAborted();
      if (!q.enabled || !retrieval.approvalEligibility) dispatched=true;
      const answer = output.text?.trim();
      if (!answer || output.toolCalls?.length)
        throw new DocumentProblem(
          "The model returned no usable text answer.",
          502,
        );
      void stream?.publish({type:"stage",stage:"validation"});
      modelResponse = output.text;
      const evidence = q.enabled ? this.context.validate(answer, sources) : null;
      if (evidence) Object.assign(stats,evidence.quotationValidation.metrics);
      return result = {
        status: 200,
        body: {
          answer: evidence?.answer ?? answer,
          insufficient: evidence?.insufficient ?? false,
          ...(evidence ? {quotationValidation:evidence.quotationValidation,citationWarning:evidence.citationWarning} : {}),
          sources,
          stats,
        },
      };
    } catch (e) {
      const problem = safeError(e);
      if(q.queryAnalysis && analysis.status==="pending") {analysis.status="not_started";analysis.error="Query Analysis was not started because request preparation failed.";}
      return result = {
        status: problem.status,
        body: { error: problem.message, sources, stats },
      };
    } finally {
      this.inFlight.delete(requestKey);
      stats.analysis=q.queryAnalysis?{provider:analysis.provider,model:analysis.model,returnedModel:analysis.returnedModel,status:analysis.status,usage:analysis.usage,durationMs:analysis.durationMs}:undefined;
      if(result){result.body.queryAnalysis=analysis; result.body.stage="finished"; if(historyId)result.body.historyId=historyId;}
      Object.assign(stats,llmUsage(stats,analysis));
      stats.totalMs = Math.round(performance.now() - started);
      stats.totalCost =
        stats.llmCost === null || stats.embeddingCost === null
          ? null
          : stats.embeddingCost + stats.llmCost;
      if(q.queryAnalysis) {
        const currencies=[stats.llmPricing?.currency,analysis.usage?.currency].filter(Boolean);
        stats.totalCost=stats.totalCost==null || analysis.usage?.cost==null || new Set(currencies).size>1 || (stats.embeddingModel && analysis.usage?.currency!=="USD") ? null : stats.totalCost+analysis.usage.cost;
        stats.currency=stats.totalCost==null?null:analysis.usage.currency;
      }
      if (dispatched) {
        stats.contextIncluded=sources.length;
        try { stats.contextTokens=q.enabled ? sources.reduce((n,source)=>n+inputTokens(source.text),0) : null; stats.contextTokenMethod=q.enabled?'local cl100k_base estimate of chunk text only':null; }
        catch { stats.contextTokens=null; }
      }
      const embedding = stats.embeddingModel ? embeddingProfile(stats.embeddingModel) : undefined;
      const embeddingRate = embedding?.provider === 'ollama'
        ? { inputPerMillion: 0, currency: 'USD', source: 'local-runtime' }
        : embedding && { ...embeddingPricing(embedding.provider,embedding.modelId), source: 'openai-model-page' };
      stats.pricingSnapshot={llm:stats.llmPricing??null,embedding:embeddingRate?{...embeddingRate,provider:embedding.provider,model:embedding.modelId,unit:'USD per 1M tokens'}:null,method:'Provider usage multiplied by captured rates; cached-token buckets use the existing token accounting service.'};
      const included=new Set(dispatched ? sources.map(s=>s.chunk_id) : []);
      if(Array.isArray(stats.rawCandidates))stats.rawCandidates=stats.rawCandidates.map(candidate=>({...candidate,included_in_context:candidate.accepted===false ? false : dispatched ? included.has(candidate.chunk_id) : null}));
      if (stats.hybrid) {
        const references=new Map(dispatched ? sources.map(s=>[s.chunk_id,s.ref]) : []);
        const finalizeCandidate = ({ref: _localRef,...candidate}) => ({...candidate,
          included_in_context:dispatched ? included.has(candidate.chunk_id) : null,
          ...(references.has(candidate.chunk_id) ? {ref:references.get(candidate.chunk_id)} : {})});
        stats.hybrid.candidates=stats.hybrid.candidates.map(finalizeCandidate);
        stats.rawCandidates=stats.rawCandidates?.map(finalizeCandidate) ?? stats.rawCandidates;
        if (dispatched) retrievedSnapshot=sources.map(s=>({...s}));
        if (result) result.body.warning=stats.hybrid.warning;
      }
      if (historyId && result) {
        const snapshots = new Map(retrievedSnapshot.map(source=>[source.chunk_id,source]));
        const actual = new Map(dispatched ? sources.map(source=>[source.chunk_id,source]) : []);
        const candidates = (stats.hybrid?.candidates ?? stats.rawCandidates ?? retrievedSnapshot).map(candidate=>{
          const {ref:_localRef,...snapshot}={...snapshots.get(candidate.chunk_id),...candidate};
          return {...snapshot,included_in_context:included.has(candidate.chunk_id),
            ...(actual.has(candidate.chunk_id)?{ref:actual.get(candidate.chunk_id).ref}:{})};
        });
        const historicalSources= retrievedSnapshot.map(({ref:_localRef,...source},index)=>({...source,rank:index+1,
          included_in_context:included.has(source.chunk_id) ? true : dispatched ? false : null,
          ...(actual.has(source.chunk_id)?{ref:actual.get(source.chunk_id).ref}:{})}));
        void stream?.publish({type:"stage",stage:"commit"});
        try { this.history.finish(historyId,{...result.body,modelResponse,providerRequest,providerResponse,candidates,sources:historicalSources}); }
        catch { result.body.historyWarning="The answer completed, but its history could not be saved."; }
      }
    }
  }
}
export function ragRoutes(service, options = {}) {
  return async (req, path, reply, interactiveSignal, openStream) => {
    if (path !== ragRoute) return false;
    if (req.method !== "POST" || !localUiRequest(req, "knowledge")) {
      reply(req.method === "POST" ? 403 : 405, {
        error: "Submit through the local Knowledge Base interface.",
      });
      return true;
    }
    try {
      const input = await readConfig(req);
      const assignments = options.activeAssignments?.();
      if (assignments && input && typeof input === "object") {
        delete input.embeddingAssignment;
        if (input.enabled && input.retrievalMode !== "lexical")
          input.embeddingAssignment = assignments.embeddings;
      }
      if (assignments && input && typeof input === "object" &&
          !Object.hasOwn(input, "provider") && !Object.hasOwn(input, "model")) {
        const assignment = assignments.knowledgeAnswer;
        const problem = await options.assignmentProblem("knowledgeAnswer", assignment);
        if (problem) throw new DocumentProblem(problem, 422);
        input.provider = assignment.providerId;
        input.model = assignment.modelId;
        input.parameters = assignment.parameters;
      }
      if (input?.parameters !== undefined) {
        const parameters = readParameterRows(input.parameters);
        if (!parameters) throw new DocumentProblem("Invalid model parameter overrides.", 400);
        input.parameters = parameters;
      }
      const stream = openStream && wantsExecutionStream(req) ? openStream() : undefined;
      const signal = stream?.signal ?? interactiveSignal?.();
      const { status, body } = await service.ask(input, signal, stream);
      // The history retains its existing diagnostic view. The SSE subscriber
      // receives only the validated analysis, without raw provider payloads.
      const result = stream?.started && body.queryAnalysis
        ? {...body, queryAnalysis:{...body.queryAnalysis,request:null,response:null}}
        : body;
      // The service maps domain and provider errors to approved public messages.
      reply(status, result, status >= 400 && stream?.started ? {streamFailure:{
        message:result.error,receipt:{historyId:result.historyId,stats:{
          inputTokens:result.stats?.inputTokens,outputTokens:result.stats?.outputTokens,
          totalCost:result.stats?.totalCost,providerCost:result.stats?.providerCost,
        }},
      }} : undefined);
    } catch (e) {
      reply(e.status ?? 500, {
        error:
          e instanceof DocumentProblem
            ? e.message
            : "Invalid question request.",
      });
    }
    return true;
  };
}
