import { expect, it, vi } from 'vitest';
import { createProviderRegistry } from '../shared/provider-registry';
import { ollamaModel } from '../shared/ollama-protocol';
import { DEFAULT_ENDPOINTS } from '../shared/provider-endpoints';
const model = ollamaModel('fixture:chat', { capabilities: ['completion', 'thinking'], model_info: { 'general.architecture': 'fixture', 'fixture.context_length': 8192 } });
const storage = () => { const data = new Map<string,string>(); return { getItem:(key:string)=>data.get(key)??null, setItem:(key:string,value:string)=>{data.set(key,value);}, data }; };

it('loads cached native capabilities immediately and performs one startup discovery, without selecting a model', async () => {
  const cache=storage(), discover=vi.fn(async()=>[model]);
  const options={catalogStorage:()=>cache,ollamaDiscover:discover};
  const first=createProviderRegistry(undefined,{},options);
  await first.startDiscovery(['ollama']);
  expect(discover).toHaveBeenCalledOnce();
  expect(first.catalogStatus('ollama')).toMatchObject({state:'available',lastSuccess:expect.any(Number)});
  const restored=createProviderRegistry(undefined,{},options);
  expect(restored.get('ollama')!.ollamaModel!(model.id)).toEqual(model);
  expect(restored.catalogStatus('ollama')).toMatchObject({state:'cached'});
  expect(discover).toHaveBeenCalledOnce();
  await Promise.all([restored.startDiscovery(['ollama']),restored.startDiscovery(['ollama'])]);
  await restored.startDiscovery(['ollama']); // navigation/re-render is not another startup
  expect(discover).toHaveBeenCalledTimes(2);
  expect(restored.get('ollama')!.validate({provider:'ollama',model:'missing',maxTokens:128})).toContain('unavailable');
});
it('retains cache and timestamp on offline startup, then replaces atomically on manual refresh', async () => {
  const cache=storage(), discover=vi.fn(async()=>[model]);
  const options={catalogStorage:()=>cache,ollamaDiscover:discover};
  await createProviderRegistry(undefined,{},options).startDiscovery(['ollama']);
  const before=[...cache.data.entries()];
  discover.mockRejectedValueOnce(new Error('unsafe upstream detail'));
  const offline=createProviderRegistry(undefined,{},options);
  const timestamp=offline.catalogStatus('ollama').lastSuccess;
  await offline.startDiscovery(['ollama']);
  expect(offline.get('ollama')!.catalog()).toEqual([model.id]);
  expect(offline.catalogStatus('ollama')).toMatchObject({state:'error',lastSuccess:timestamp});
  expect(JSON.stringify(offline.catalogStatus('ollama'))).not.toContain('unsafe upstream');
  expect([...cache.data.entries()]).toEqual(before);
  const next={...model,id:'fixture:next'};discover.mockResolvedValue([next]);
  await offline.get('ollama')!.discover!();
  expect(createProviderRegistry(undefined,{},options).get('ollama')!.catalog()).toEqual([next.id]);
});
it('deduplicates startup and manual discovery and preserves the old cache on storage failure', async () => {
  const cache=storage(); let complete!:(models:typeof model[])=>void;
  const discover=vi.fn(()=>new Promise<typeof model[]>(resolve=>{complete=resolve;}));
  const r=createProviderRegistry(undefined,{}, {catalogStorage:()=>cache,ollamaDiscover:discover});
  const a=r.startDiscovery(['ollama']),b=r.get('ollama')!.discover!();
  await Promise.resolve();complete([model]);await Promise.all([a,b]);
  expect(discover).toHaveBeenCalledOnce();
  const saved=[...cache.data.entries()];
  cache.setItem=()=>{throw Error('quota');};
  const c=r.get('ollama')!.discover!();await Promise.resolve();complete([{...model,id:'replacement'}]);
  await expect(c).rejects.toThrow('saved');
  expect(r.get('ollama')!.catalog()).toEqual([model.id]);expect([...cache.data.entries()]).toEqual(saved);
});
it('isolates native endpoint caches before discovery even when the replacement server is offline', async () => {
  const cache=storage();let endpoint='http://local-a.test:11434', offline=false;
  const fetcher=vi.fn<typeof fetch>(async input=>{
    if(String(input).endsWith('/config'))return Response.json({baseUrl:endpoint});
    if(offline)throw Error('offline');
    return Response.json({baseUrl:endpoint,models:[{...model,id:endpoint.includes('local-a')?'a':'b'}]});
  });
  const options={catalogStorage:()=>cache,catalogFetch:fetcher};
  await createProviderRegistry(undefined,{},options).startDiscovery(['ollama']);
  const restored=createProviderRegistry(undefined,{},options);expect(restored.get('ollama')!.catalog()).toEqual(['a']);
  endpoint='http://local-b.test:11434';offline=true;
  await restored.startDiscovery(['ollama']);
  expect(restored.get('ollama')!.catalog()).toEqual([]);
  expect(restored.catalogStatus('ollama').state).toBe('error');
  offline=false;await restored.get('ollama')!.discover!();
  expect(restored.get('ollama')!.catalog()).toEqual(['b']);
  endpoint='http://local-a.test:11434';offline=true;
  await expect(restored.get('ollama')!.discover!()).rejects.toThrow();
  expect(restored.get('ollama')!.catalog()).toEqual(['a']);
  expect(fetcher.mock.calls.every(([url,init])=>['/config','/models'].some(path=>String(url).endsWith(path))&&(!init?.method||init.method==='GET'))).toBe(true);
});
it('shares persistence with OpenAI and Console and only starts configured providers',async()=>{
  const cache=storage();const fetcher=vi.fn<typeof fetch>(async input=>String(input).includes('/openai/models')?Response.json({ids:['gpt-4o-mini']}):Response.json({data:[{id:'fixture',limit:{context:8192,output:2048},capabilities:{tools:{supported:true},structured_output:true}}]}));
  const options={catalogStorage:()=>cache,catalogFetch:fetcher,ollamaDiscover:vi.fn(async()=>[model])};
  const r=createProviderRegistry(undefined,{},options);
  await r.startDiscovery(['openai','opencode-console']);
  expect(options.ollamaDiscover).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledTimes(2);
  const reload=createProviderRegistry(undefined,{},options);
  expect(reload.get('openai')!.catalog()).toEqual(['gpt-4o-mini']);
  expect(reload.get('opencode-console')!.limits!('fixture')).toMatchObject({contextWindow:8192,maxOutputTokens:2048});
  expect(reload.catalogStatus('openai').state).toBe('cached');
  reload.setEndpoint('openai','https://different.test/v1/responses',true);
  expect(reload.catalogStatus('openai').lastSuccess).toBeUndefined();
  reload.setEndpoint('openai',DEFAULT_ENDPOINTS.openai);
  expect(reload.get('openai')!.catalog()).toEqual(['gpt-4o-mini']);
});
it('rejects malformed refreshed metadata without replacing a valid cache or exposing raw fields',async()=>{
  const cache=storage(),discover=vi.fn(async()=>[{...model,raw:'sensitive-placeholder'}]);
  const options={catalogStorage:()=>cache,ollamaDiscover:discover};
  const r=createProviderRegistry(undefined,{},options);await r.get('ollama')!.discover!();
  expect([...cache.data.values()].join()).not.toContain('sensitive-placeholder');
  const saved=[...cache.data.entries()];
  discover.mockResolvedValueOnce([{id:'broken'}] as any);
  await expect(r.get('ollama')!.discover!()).rejects.toThrow('Invalid');
  expect([...cache.data.entries()]).toEqual(saved);
  expect(r.get('ollama')!.catalog()).toEqual([model.id]);
});
it('persists a successful empty discovery and tolerates malformed or inaccessible storage',async()=>{
  const cache=storage(),options={catalogStorage:()=>cache,ollamaDiscover:async()=>[]};
  const r=createProviderRegistry(undefined,{},options);await r.startDiscovery(['ollama']);
  const restored=createProviderRegistry(undefined,{},options);
  expect(restored.catalogStatus('ollama')).toMatchObject({state:'cached',lastSuccess:expect.any(Number)});
  expect(restored.get('ollama')!.catalog()).toEqual([]);
  cache.getItem=()=>'{bad';expect(createProviderRegistry(undefined,{},options).catalogStatus('ollama').state).toBe('empty');
  cache.getItem=()=>{throw Error('storage blocked');};
  expect(createProviderRegistry(undefined,{},options).catalogStatus('ollama').state).toBe('empty');
});
it('reports cached, refreshing, successful and offline states to subscribers without polling',async()=>{
  let complete!:(models:typeof model[])=>void;
  const r=createProviderRegistry(undefined,{}, {catalogStorage:()=>storage(),ollamaDiscover:()=>new Promise(resolve=>{complete=resolve;})});
  const changed=vi.fn();const unsubscribe=r.subscribe(changed);
  const request=r.get('ollama')!.discover!();
  expect(r.catalogStatus('ollama').state).toBe('refreshing');
  complete([model]);await request;
  expect(changed).toHaveBeenCalledTimes(2);
  expect(r.catalogSource('ollama',model.id)).toBe('discovered');
  unsubscribe();expect(r.get('ollama')!.catalog()).toEqual([model.id]);
});
it('handles a blocked storage getter and invalid timestamps without crashing initialization or date rendering',async()=>{
  const r=createProviderRegistry(undefined,{}, {catalogStorage:()=>{throw Error('blocked');},ollamaDiscover:async()=>[model]});
  expect(r.catalogStatus('ollama').state).toBe('empty');
  await r.startDiscovery(['ollama']);
  expect(r.catalogStatus('ollama').state).toBe('error');
  const cache=storage();cache.setItem('expert-lab:model-catalog:v2:ollama',JSON.stringify({version:2,lastEndpoint:'http://fixture',entries:{'http://fixture':{models:[model],lastSuccess:1e100}}}));
  expect(createProviderRegistry(undefined,{}, {catalogStorage:()=>cache}).catalogStatus('ollama')).toMatchObject({state:'empty',lastSuccess:undefined});
});
