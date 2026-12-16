import { ollamaAdapter } from "./ollama-adapter.ts";
import { ollamaRoute, ollamaOptions, ollamaNumericOptions, ollamaEmbeddingDimensions, publicOllamaModels, type OllamaModel, type OllamaConnection } from "./ollama-protocol.ts";
import { activeProviders, isActiveProvider } from "./active-providers.ts";
import {embeddingModels,isEmbeddingModel} from "./embedding-config.ts";
import {browserCatalogStorage, loadModelCatalog, ModelCatalog, publicCatalogModels, type CatalogStatus, type CatalogStorage} from './model-catalog-storage.ts';
import type { ModelFeatures } from "./model-capabilities";
import type { Settings } from "./models";
import {
  validSettings,
  initialParameters,
  validateNewOpenAISettings,
} from "./openai-model-compat.ts";
import { capabilities, openAIContextLimits, catalog as openAICatalog } from "./openai-model-catalog.ts";
import { respond, respondAtEndpoint } from "./openai.ts";
import { DEFAULT_ENDPOINTS, discoveryEndpoint, validateEndpoint, type BuiltinEndpointId } from "./provider-endpoints.ts";
import type { Adapter } from "./provider-contract";
import { validateParameters, type ApiParameter } from "./api-parameters.ts";
import { modelParameterDefinitions, modelParameterProblem } from "./model-parameters.ts";
import { consoleModelSelectable } from "./opencode-console-verification.ts";
import { openCodeAdapter } from "./opencode-adapter.ts";
import {
  catalog,
  discoverModels,
  type DiscoveredModel,
} from "./opencode-catalog.ts";

export type ParameterSupport = "supported" | "unsupported" | "unknown";
export function parameterSupport(
  metadata: Readonly<Record<string, boolean>> | undefined,
  key: string,
): ParameterSupport {
  return metadata?.[key] === true
    ? "supported"
    : metadata?.[key] === false
      ? "unsupported"
      : "unknown";
}
export type ProviderModelCapabilities = {
  structuredOutput: boolean;
  reasoningEfforts?: readonly string[];
  defaultReasoning?: string;
  modelReasoningDefault?: string;
  maxOutputTokens: number;
  contextWindow?: number;
  supportedParameters: Readonly<Record<string, boolean>>;
};
export const providerInfo = activeProviders;

export type ProviderAdapter = {
  label?:string;
  connection?:()=>OllamaConnection|undefined;
  ollamaModel?:(model:string)=>OllamaModel|undefined;
  baseUrl?:()=>string|undefined;
  savedOnly?:boolean;
  id: string;
  allowUndiscoveredSelection?: boolean;
  executionAvailable?: boolean;
  catalog: () => readonly string[];
  embeddingCatalog?: () => readonly string[];
  modelKinds?: (model:string) => readonly string[];
  discover?: (refresh?:boolean) => Promise<readonly DiscoveredModel[]>;
  capabilities: (model: string) => ProviderModelCapabilities | undefined;
  modelFeatures?: (model: string) => ModelFeatures | undefined;
  limits?: (model: string) => { contextWindow?: number; maxOutputTokens?: number; maxInputTokens?: number; price?: DiscoveredModel["price"] } | undefined;
  validate: (settings: Settings) => string | undefined;
  validateHistorical?: (settings: Settings) => string | undefined;
  initialParameters?: (model: string, maxTokens: number) => ApiParameter[];
  execute: Adapter;
  onEndpointChanged?: () => void;
};
export function validateModelConfiguration(provider: ProviderAdapter, config: Settings): string | undefined {
  const error = validateParameters(config.parameters ?? []);
  if (error) return error;
  return provider.validate(config) ?? modelParameterProblem(modelParameterDefinitions(provider, config.model), config);
}
export class ProviderRegistry {
  private readonly catalogs = new Map<string, Pick<ModelCatalog, "models" | "status">>();
  private readonly startup = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private catalogRevision = 0;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => {this.listeners.delete(listener);}; };
  getSnapshot = () => this.catalogRevision;
  catalogChanged = () => {this.catalogRevision++;this.listeners.forEach(listener=>listener());};
  attachCatalog(id:string, catalog:Pick<ModelCatalog, "models" | "status">) { this.catalogs.set(id,catalog); }
  catalogStatus(id:string):CatalogStatus { return this.catalogs.get(id)?.status??{state:'empty',endpoint:this.endpointFor(id)??''}; }
  catalogSource(id:string, model:string) {
    const catalog=this.catalogs.get(id);
    return catalog?.models?.some(m=>m.id===model) ? catalog.status.state==='available'?'discovered':'cached' : 'bundled';
  }
  async startDiscovery(configured:readonly string[]) {
    await Promise.all(configured.map(async id=>{
      const provider=this.get(id);
      if(this.startup.has(id)||!provider?.discover)return;
      this.startup.add(id);
      try {await provider.discover(false);} catch {/* Status exposes failure; retry is manual. */}
    }));
  }
  private parameterTemplates: Record<string, Record<string, ApiParameter[]>> = {};
  templatesFor = (provider: string) => this.parameterTemplates[provider] ?? {};
  saveParameterTemplates(provider: string, templates: Record<string, ApiParameter[]>) {
    this.parameterTemplates = { ...this.parameterTemplates, [provider]: templates };
    this.catalogChanged();
  }
  private readonly providers = new Map<string, ProviderAdapter>();
  private readonly endpoints: Record<BuiltinEndpointId, string> = { ...DEFAULT_ENDPOINTS };
  constructor(providers: readonly ProviderAdapter[] = []) {
    providers.forEach((provider) => this.register(provider));
  }
  register(provider: ProviderAdapter) {
    if (!isActiveProvider(provider.id) && !(provider.id === "gemini" && provider.executionAvailable === false)) throw new Error("Unsupported active provider.");
    if (this.providers.has(provider.id))
      throw new Error("Provider already registered.");
    this.providers.set(provider.id, provider);
  }
  displayName(id: string) {
    return this.get(id)?.label ?? providerInfo[id as keyof typeof providerInfo]?.label ?? id;
  }
  executionOptions(isSaved?: (id: string) => boolean) {
    return [...this.providers.values()]
      .filter(p => p.executionAvailable !== false && (!isSaved || !p.savedOnly || isSaved(p.id)))
      .map(p => ({ id: p.id, label: this.displayName(p.id) }));
  }
  get(id: string) {
    return this.providers.get(id);
  }
  endpointFor(id: string): string | undefined {
    return Object.hasOwn(this.endpoints, id) ? this.endpoints[id as BuiltinEndpointId] : undefined;
  }
  originalEndpointFor(id: string): string | undefined {
    return Object.hasOwn(DEFAULT_ENDPOINTS, id) ? DEFAULT_ENDPOINTS[id as BuiltinEndpointId] : undefined;
  }
  setEndpoint(id: BuiltinEndpointId, endpoint: string, confirmed = false): void {
    const problem = validateEndpoint(id, endpoint);
    if (problem) throw new Error(problem);
    if (endpoint !== DEFAULT_ENDPOINTS[id] && !confirmed) throw new Error("Confirm the custom endpoint before applying it.");
    if (this.endpoints[id] !== endpoint) {
      this.endpoints[id] = endpoint;
      this.get(id)?.onEndpointChanged?.();
    }
  }
  modelKinds(providerId:string,id:string):readonly string[]{
    const declared=this.get(providerId)?.modelKinds?.(id);
    if(declared)return declared;
    if(providerId==="openai"&&isEmbeddingModel(id))return ["embedding"];
    return this.capabilitiesFor(providerId,id)?["conversational"]:[];
  }
  modelOptionsFor(providerId: string | undefined): readonly string[] {
    const provider = providerId ? this.providers.get(providerId) : undefined;
    return provider
      ? provider.catalog().filter((model) => !(provider.id==="openai"&&isEmbeddingModel(model)) && (provider.allowUndiscoveredSelection || !!provider.capabilities(model)))
      : [];
  }
  initialParametersFor(
    providerId: string | undefined,
    modelId: string,
    maxTokens: number,
  ): ApiParameter[] {
    const provider = providerId ? this.providers.get(providerId) : undefined;
    return provider?.initialParameters?.(modelId, maxTokens) ?? [];
  }
  capabilitiesFor(providerId: string | undefined, modelId: string) {
    return providerId
      ? this.providers.get(providerId)?.capabilities(modelId)
      : undefined;
  }
}
export function createProviderRegistry(
  openAI: Adapter = respond,
  overrides: Record<string, Adapter> = {},
  options: {ollamaDiscover?:()=>Promise<OllamaModel[]>; catalogFetch?:typeof fetch; catalogStorage?: () => CatalogStorage | undefined} = {},
) {
  const registry = new ProviderRegistry();
  const storage = () => (options.catalogStorage ?? browserCatalogStorage)();
  const fetchCatalog = (...args: Parameters<typeof fetch>) => (options.catalogFetch ?? fetch)(...args);
  const accountCatalog = new ModelCatalog({provider:'openai',endpoint:registry.endpointFor('openai')!,storage,
    normalize:publicCatalogModels,changed:registry.catalogChanged,
    discover:async(refresh)=>{
      if (registry.endpointFor("openai") !== DEFAULT_ENDPOINTS.openai) throw Error("Saved-key discovery requires the official OpenAI endpoint.");
      const response = await fetchCatalog("/api/credentials/openai/models" + (refresh ? "?refresh=1" : ""), {credentials:"same-origin",redirect:"error"});
      if (!response.ok) throw Error("Model discovery failed (HTTP " + response.status + ").");
      const data = await response.json();
      if (!Array.isArray(data?.ids) || !data.ids.every((id:unknown)=>typeof id === "string" && id)) throw Error("Invalid model catalog.");
      return [...new Set<string>(data.ids)].map(id=>({id,name:id}));
    }});
  registry.attachCatalog('openai',accountCatalog);
  registry.register({
    id: "openai", label:providerInfo.openai.label, limits:openAIContextLimits,
    catalog: () => accountCatalog.models?.map(m=>m.id) ?? openAICatalog,
    embeddingCatalog:()=>accountCatalog.models?.map(m=>m.id).filter(isEmbeddingModel)??Object.keys(embeddingModels),
    onEndpointChanged: () => accountCatalog.setEndpoint(registry.endpointFor('openai')!),
    discover: accountCatalog.discover,
    capabilities: (model) => {
      const c = capabilities(model);
      return c
        ? {
            structuredOutput: c.structuredOutput,
            reasoningEfforts: c.reasoningEfforts,
            defaultReasoning: c.defaultReasoning,
            modelReasoningDefault: c.modelReasoningDefault,
            maxOutputTokens: c.maxOutputTokens,
            supportedParameters: c.parameterSupport ?? {},
          }
        : undefined;
    },
    initialParameters: (model, maxTokens) =>
      capabilities(model) ? initialParameters(maxTokens) : [],
    validate: validateNewOpenAISettings,
    validateHistorical: (config) =>
      validSettings(config) ? undefined : "Invalid historical OpenAI settings.",
    execute: openAI === respond ? (key, request) => respondAtEndpoint(key, request, registry.endpointFor("openai")!) : openAI,
  });
  {
    const mode = "console";
    const id = "opencode-console";
    const consoleCatalog = new ModelCatalog({provider:id,endpoint:registry.endpointFor(id)!,storage,
      normalize:publicCatalogModels,changed:registry.catalogChanged,
      legacy:endpoint=>loadModelCatalog(endpoint,storage()),
      discover:(_refresh,endpoint)=>discoverModels(mode,fetchCatalog,discoveryEndpoint(id,endpoint))});
    registry.attachCatalog(id,consoleCatalog);
    const discovered=(model:string)=>consoleCatalog.models?.find(m=>m.id===model);
    registry.register({
      id, label:providerInfo[id].label,
      allowUndiscoveredSelection: true,
      limits: discovered,
      modelFeatures: (model) => discovered(model)?.features,
      catalog: () => Array.from(new Set([...catalog.map((model) => model.id), ...(consoleCatalog.models??[]).map(m=>m.id)])).filter((model) => consoleModelSelectable(model, discovered(model))),
      discover: consoleCatalog.discover,
      capabilities: (model) => {
        const data = discovered(model);
        if (
          !data ||
          data.maxOutputTokens === undefined
        )
          return undefined;
        return {
          structuredOutput: data.structuredOutput === true,
          maxOutputTokens: data.maxOutputTokens,
          supportedParameters: data.parameterSupport ?? {},
        };
      },
      validate: (config) => {
        const data = discovered(config.model);
        if (!data || data.maxOutputTokens === undefined)
          return "OpenCode model capabilities are unknown. Discover the model before execution.";
        const invalid = validateParameters(config.parameters ?? []);
        if (invalid) return invalid;
        if (config.reasoning)
          return "OpenCode reasoning support is unknown for this model.";
        const outputSupport = parameterSupport(
          data.parameterSupport,
          "max_completion_tokens",
        );
        if (outputSupport === "unsupported")
          return "The model does not support the OpenCode output limit.";
        if (
          !Number.isInteger(config.maxTokens) ||
          config.maxTokens < 16 ||
          config.maxTokens > data.maxOutputTokens
        )
          return "Output limit is unsupported for this model.";
        for (const parameter of config.parameters ?? []) {
          if (!parameter.enabled) continue;
          if (
            [
              "model",
              "messages",
              "response_format",
              "max_completion_tokens",
            ].includes(parameter.key)
          )
            return `The '${parameter.key}' field is managed by OpenCode.`;
          if (parameter.key === "max_output_tokens") {
            const value = Number(parameter.value);
            if (
              !Number.isInteger(value) ||
              value < 16 ||
              value > data.maxOutputTokens
            )
              return "Output limit is unsupported for this model.";
          } else {
            const support = parameterSupport(
              data.parameterSupport,
              parameter.key,
            );
            if (support === "unsupported")
              return `Parameter is unsupported by this model: ${parameter.key}.`;
          }
        }
        return undefined;
      },
      onEndpointChanged: () => consoleCatalog.setEndpoint(registry.endpointFor(id)!),
      execute: overrides[id] ?? openCodeAdapter(mode, fetch, () => registry.endpointFor(id)!),
    });
  }
  const geminiModels = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"];
  registry.register({
    id: "gemini",
    executionAvailable: false,
    catalog: () => geminiModels,
    // Google Gemini API model documentation: structured output and 65,536 output tokens.
    capabilities: (model) => geminiModels.includes(model)
      ? { structuredOutput: true, maxOutputTokens: 65536, supportedParameters: {} }
      : undefined,
    validate: () => "Gemini execution is not available yet.",
    execute: async () => ({ status: "failed", text: "", ms: 0, error: "Gemini execution is not available yet." }),
  });
  let connection:OllamaConnection|undefined;
  const localCatalog = new ModelCatalog<OllamaModel>({provider:'ollama',endpoint:ollamaRoute,storage,
    normalize:publicOllamaModels,changed:registry.catalogChanged,restoreLastEndpoint:true,
    ...(!options.ollamaDiscover?{resolveEndpoint:async()=>{
      const response=await fetchCatalog(ollamaRoute+'/config',{headers:{'X-Day18-UI':'ollama'},credentials:'same-origin',redirect:'error'});
      if(!response.ok)throw Error('Ollama configuration unavailable.');
      const data=await response.json();
      const url=new URL(data.baseUrl);
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Invalid Ollama origin.');
      connection=data;
      return url.origin;
    }}:{}),
    discover:async(_refresh,endpoint)=>{
      if(options.ollamaDiscover)return options.ollamaDiscover();
      if(connection?.enabled===false)return [];
      const response=await fetchCatalog(ollamaRoute+'/models',{headers:{'X-Day18-UI':'ollama'},credentials:'same-origin',redirect:'error'});
      if(!response.ok)throw Error('Ollama discovery failed. Check OLLAMA_BASE_URL and the server.');
      const data=await response.json();
      if(data.baseUrl!==endpoint)throw Error('Endpoint changed during model discovery. Retry Refresh.');
      return data.models;
    }});
  registry.attachCatalog('ollama',localCatalog);
  const localModel=(model:string)=>localCatalog.models?.find(m=>m.id===model);
  registry.register({id:'ollama',get label(){return connection?.name || providerInfo.ollama.label;},connection:()=>connection,
    catalog:()=>(localCatalog.models??[]).map(m=>m.id),ollamaModel:localModel,baseUrl:()=>localCatalog.status.endpoint===ollamaRoute?undefined:localCatalog.status.endpoint,
    onEndpointChanged:()=>localCatalog.setEndpoint(registry.endpointFor('ollama')!),
    discover:localCatalog.discover,
    embeddingCatalog:()=>(localCatalog.models??[]).filter(ollamaEmbeddingDimensions).map(model=>model.id),
    modelKinds:model=>{const m=localModel(model);return [...(m?.completion?['conversational']:[]),...(m?.embedding?['embedding']:[])];},
    capabilities:model=>{
      const m=localModel(model);
      if (!m?.local || !m.completion || m.maxOutputTokens <= 0) return undefined;
      return {structuredOutput:true,maxOutputTokens:m.maxOutputTokens,contextWindow:m.contextWindow,
        supportedParameters:{...Object.fromEntries(ollamaNumericOptions(m).map(([key])=>[key,true])),think:m.thinking.length>0}};
    },
    limits:model=>{const m=localModel(model);return m?.contextWindow ? m : undefined;},
    validate:config=>{const m=localModel(config.model);if(!m)return 'Refresh Ollama models; the selected model is unavailable.';try{ollamaOptions(config,m);}catch(e){return e instanceof Error?e.message:'Invalid Ollama settings.';}},
    execute:ollamaAdapter(model=>localModel(model)),
  });
  return registry;
}
