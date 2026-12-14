import {parseModels, type DiscoveredModel} from './opencode-catalog.ts';

export type CatalogStorage = Pick<Storage, 'getItem' | 'setItem'>;
export const browserCatalogStorage = () => typeof window === 'undefined' ? undefined : window.localStorage;
const key = (endpoint: string) => `expert-lab:d8:console-catalog:${encodeURIComponent(endpoint)}`;

export function loadModelCatalog(endpoint: string, storage?: CatalogStorage): DiscoveredModel[] {
  try {
    const snapshot = JSON.parse(storage?.getItem(key(endpoint)) ?? 'null');
    return snapshot?.version === 1 ? parseModels(snapshot) : [];
  } catch {return [];}
}

// Store only the public fields used by the app, never an upstream response or
// provider configuration. Use the discovery parser again when restoring.
export function saveModelCatalog(endpoint: string, models: readonly DiscoveredModel[], storage?: CatalogStorage) {
  if (!storage) return;
  const data = publicCatalogData(models);
  storage.setItem(key(endpoint), JSON.stringify({version:1,data}));
}

function publicCatalogData(models: readonly DiscoveredModel[]) {
  return models.map(model => ({
    id:model.id, name:model.name, disabled:model.disabled, available:model.available,
    modalities:{input:model.features?.input, output:model.features?.output},
    capabilities:{
      ...model.parameterSupport, structured_output:model.structuredOutput,
      tools:{supported:model.features?.tools},
      reasoning:{supported:model.features?.reasoning,levels:model.features?.reasoningLevels},
    },
    limit:{context:model.contextWindow,output:model.maxOutputTokens},
    cost:{text:{input:{price:model.price?.input,cache:{read:model.price?.cacheRead,write:model.price?.cacheWrite}},output:{price:model.price?.output}}},
  }));
}

/** Round-trip only the public discovery contract, never raw responses/configuration. */
export function publicCatalogModels(value: unknown): DiscoveredModel[] {
  if (!Array.isArray(value) || value.some(m => !m || typeof m.id !== 'string' || !m.id)) throw Error('Invalid model catalog.');
  return parseModels({data:publicCatalogData(value)});
}
export type CatalogStatus = {
  state: 'empty' | 'cached' | 'refreshing' | 'available' | 'error';
  endpoint: string;
  lastSuccess?: number;
  error?: string;
};
type CatalogEntry<T> = {models:T[];lastSuccess?:number};

/** One lifecycle for all providers. A single storage replacement commits models + timestamp. */
export class ModelCatalog<T extends DiscoveredModel = DiscoveredModel> {
  models: T[] | undefined;
  status: CatalogStatus;
  private revision = 0;
  private flight?: Promise<readonly T[]>;
  private readonly cacheKey: string;
  private readonly options: {
    provider: string; endpoint: string; storage: () => CatalogStorage | undefined;
    normalize: (value: unknown) => T[];
    discover: (refresh: boolean, endpoint: string) => Promise<readonly T[]>;
    resolveEndpoint?: () => Promise<string>;
    restoreLastEndpoint?: boolean;
    legacy?: (endpoint: string) => T[];
    changed: () => void;
  };
  constructor(options: ModelCatalog<T>["options"]) {
    this.options=options;
    this.cacheKey=`expert-lab:model-catalog:v2:${options.provider}`;
    let endpoint=options.endpoint;
    if(options.restoreLastEndpoint)endpoint=this.read().lastEndpoint??endpoint;
    this.status={state:'empty',endpoint};
    this.restore(endpoint);
  }
  private read(): {entries:Record<string,CatalogEntry<T>>;lastEndpoint?:string} {
    const entries:Record<string,CatalogEntry<T>>=Object.create(null);
    try {
      const data=JSON.parse(this.options.storage()?.getItem(this.cacheKey)??'null');
      if(data?.version!==2 || !data.entries || typeof data.entries!=='object')return {entries};
      for(const [endpoint,entry] of Object.entries(data.entries) as [string,any][]) {
        if(!/^https?:\/\//.test(endpoint) && !endpoint.startsWith('/api/'))continue;
        if(!entry || !Number.isSafeInteger(entry.lastSuccess) || entry.lastSuccess<0 || entry.lastSuccess>8640000000000000)continue;
        try {entries[endpoint]={models:this.options.normalize(entry.models),lastSuccess:entry.lastSuccess};} catch {/* Ignore invalid cache entries. */}
      }
      return {entries,...(typeof data.lastEndpoint==='string' && Object.hasOwn(entries,data.lastEndpoint)?{lastEndpoint:data.lastEndpoint}:{})};
    } catch {return {entries};}
  }
  private restore(endpoint:string) {
    const saved=this.read().entries[endpoint];
    let legacy:T[]|undefined;
    try {legacy=!saved?this.options.legacy?.(endpoint):undefined;} catch {/* Storage access may be blocked. */}
    this.models=saved?.models??(legacy?.length?legacy:undefined);
    this.status={endpoint,state:this.models?'cached':'empty',lastSuccess:saved?.lastSuccess};
  }
  setEndpoint(endpoint:string) {
    this.revision++;
    this.flight=undefined;
    this.restore(endpoint);
    this.options.changed();
  }
  discover=(refresh=true):Promise<readonly T[]>=>{
    if(this.flight)return this.flight;
    const version=this.revision;
    this.status={...this.status,state:'refreshing',error:undefined};this.options.changed();
    const work=async()=>{
      try {
        if(this.options.resolveEndpoint) {
          const endpoint=await this.options.resolveEndpoint();
          if(version!==this.revision)throw Error('Endpoint changed during model discovery.');
          if(endpoint!==this.status.endpoint) {
            this.restore(endpoint);
            this.status={...this.status,state:'refreshing'};this.options.changed();
          }
        }
        const endpoint=this.status.endpoint;
        const models=this.options.normalize(await this.options.discover(refresh,endpoint));
        if(version!==this.revision)throw Error('Endpoint changed during model discovery.');
        const lastSuccess=Date.now();
        const saved=this.read();
        saved.entries[endpoint]={models,lastSuccess};
        try {this.options.storage()?.setItem(this.cacheKey,JSON.stringify({version:2,entries:saved.entries,lastEndpoint:endpoint}));}
        catch {throw Error('Model catalog could not be saved. Retry Refresh Models.');}
        // Publish only after the complete snapshot was stored successfully.
        this.models=models;this.status={endpoint,state:'available',lastSuccess};this.options.changed();
        return models;
      } catch(error) {
        if(version===this.revision){this.status={...this.status,state:'error',error:'Discovery unavailable. Cached models are not verified; retry Refresh.'};this.options.changed();}
        throw error;
      }
    };
    const flight=work();this.flight=flight;
    void flight.finally(()=>{if(this.flight===flight)this.flight=undefined;}).catch(()=>{});
    return flight;
  };
}

export function catalogStatusText(status: CatalogStatus): string {
  switch(status.state) {
    case 'available': return 'Catalog reachable — discovery successful.';
    case 'cached': return 'Cached models — availability not yet verified.';
    case 'refreshing': return 'Refreshing catalog — cached models are not yet verified.';
    case 'error': return status.error ?? 'Discovery unavailable. Retry Refresh.';
    default: return 'No discovered catalog. Refresh to check availability.';
  }
}
