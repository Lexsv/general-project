import { AdmissionDenied } from "./daily-admission.mjs";
import {collectProviderStream,nativeStreamFields} from "../shared/provider-stream.ts";
import {plainCompletion,plainFailureReceipt,providerExecutionEvents,wantsExecutionStream} from "./execution-stream.mjs";
import { defaultProviderRequestTimeoutMs } from "../shared/provider-contract.ts";
import { httpFailure } from "../shared/normalized-failure.ts";
import { isProtectedModelParameter } from "../shared/api-parameters.ts";
import { executionCapture } from "../shared/execution-evidence.ts";
import { createOllamaProvider } from './ollama-provider.mjs';
import { consoleVerificationPlan } from "../shared/opencode-console-verification.ts";
import { credentialProviderEndpoints as endpoints, isCredentialProvider } from "../shared/active-providers.ts";
import { appConfig } from "../shared/app-config.ts";
import { serverClock, withServerTime } from "../shared/server-time-context.ts";
import { retryAfterMs } from '../shared/execution-policy.ts';
import { providerError } from '../shared/provider-error.mjs';
import { localUiRequest } from './mcp-routes.mjs';
import { spawn } from 'node:child_process';
import { executionSnapshot } from './knowledge-execution-snapshot.mjs';
import { fileURLToPath } from 'node:url';
import { IndependentRetrievalFailure } from './knowledge-retrieval-failure.mjs';
import { providerUsageReceipt } from '../shared/provider-usage.mjs';

// No Keychain operation runs at import or server startup. All queries use this app's exact service/account.
export class MacKeychainStore {
  async operation(action, provider, key) {
    if (!isCredentialProvider(provider) && !/^(?:mcp|ollama)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(provider)) throw new Error('Unsupported provider.');
    if (process.platform !== 'darwin') throw new Error('macOS Keychain unavailable.');
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/swift', [fileURLToPath(new URL('./keychain.swift', import.meta.url))], { stdio: ['pipe', 'pipe', 'pipe'] });
      let output = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Keychain operation failed.')); }, 30000);
      child.stdout.on('data', (chunk) => { output += chunk; if (output.length > 65536) child.kill(); });
      child.stderr.on('data', () => {}); // Compiler/OS errors are never returned or logged.
      child.on('error', () => { clearTimeout(timer); reject(new Error('Keychain operation failed.')); });
      child.on('close', (code) => {
        clearTimeout(timer);
        try { const result = JSON.parse(output); if (code !== 0 || !result.ok) throw new Error(); resolve(result); }
        catch { reject(new Error('Keychain operation failed.')); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ application: appConfig.id, action, provider, ...(key === undefined ? {} : { key }) }));
    });
  }
  async status(provider) { return (await this.operation('status', provider)).saved; }
  async save(provider, key) { await this.operation('save', provider, key); }
  async forget(provider) { await this.operation('forget', provider); }
  async read(provider) { return (await this.operation('read', provider)).key; }
}

// Internal transport; its result contains only sanitized response data or errors.
export function createSavedProviderTransport(store = new MacKeychainStore(), fetcher = fetch, waitForPending = async () => {}, clock = serverClock, ollama = createOllamaProvider({fetcher}), admission) {
  return async (provider, value, isCurrent = () => true, signal, dispatchGuard, diagnostics, stream) => {
    if(provider==='ollama')return ollama.request(withServerTime(value,clock()),isCurrent,signal,dispatchGuard,diagnostics,stream);
    if (typeof provider !== 'string' || !Object.hasOwn(endpoints, provider)) return { status: 404, body: { error: 'Unsupported saved-key provider.' } };
    let hold;
    try {
      await waitForPending(provider);
      const saved = await store.status(provider);
      if (!saved) return { status: 404, body: { saved: false, verification: 'unchecked' } };
      const key = await store.read(provider);
      if (typeof key !== 'string' || !key) throw new Error('Saved credential unavailable.');
      if (!isCurrent()) return { status: 409, body: { error: 'Credential operation superseded.' } };
      if (!value || typeof value.model !== 'string' || !value.model.trim() || value.model.length > 200) return { status: 400, body: { error: 'Model required.' } };
      const extra = value.parameters && typeof value.parameters === 'object' && !Array.isArray(value.parameters) ? value.parameters : {};
      if (Object.keys(extra).some(name => isProtectedModelParameter(name) || name === 'max_output_tokens' || name === 'max_completion_tokens')) return { status: 400, body: { error: 'A parameter conflicts with managed request fields.' } };
      const payload = provider === 'openai'
        ? { ...extra, model: value.model, store: false, input: value.input, ...(value.reasoning && typeof value.reasoning === 'object' ? {reasoning:value.reasoning} : {}), ...(typeof value.instructions === 'string' ? {instructions:value.instructions} : {}), ...(value.text && typeof value.text === 'object' ? {text:value.text} : {}), ...(value.tools ? {tools:value.tools, tool_choice:value.tool_choice ?? 'auto'} : {}), ...(Number.isSafeInteger(value.max_output_tokens) && value.max_output_tokens > 0 ? { max_output_tokens: value.max_output_tokens } : {}) }
        : { ...extra, model: value.model, messages: value.messages, ...(value.response_format && typeof value.response_format === 'object' ? {response_format:value.response_format} : {}), ...(value.tools ? {tools:value.tools, tool_choice:value.tool_choice ?? 'auto'} : {}), ...(Number.isSafeInteger(value.max_completion_tokens) && value.max_completion_tokens > 0 ? { max_completion_tokens: value.max_completion_tokens } : {}) };
      const protocol = provider === "openai" ? "responses" : "chat";
      const requestBody=JSON.stringify(withServerTime({...payload,...(stream && nativeStreamFields(protocol))}, clock()));
      const dispatch=()=>{
        signal?.throwIfAborted();
        diagnostics?.request(executionSnapshot({provider,model:value.model,method:"POST",endpoint:endpoints[provider],body:JSON.parse(requestBody)},key));
        hold = admission?.reserve(provider, JSON.parse(requestBody));
        return fetcher(endpoints[provider], { method:'POST', redirect:'error', signal:signal ?? AbortSignal.timeout(defaultProviderRequestTimeoutMs), headers:{'Content-Type':'application/json',Authorization:`Bearer ${key}`}, body:requestBody });
      };
      const upstream = await (dispatchGuard ? dispatchGuard(dispatch) : dispatch());
      const response = stream ? await collectProviderStream(upstream,protocol,stream,signal,key) : upstream;
      diagnostics?.response({provider,model:value.model,status:response.status,representation:"body-not-captured"});
      if (!response.ok) { const data = await response.json().catch(() => null); if(data!==null)diagnostics?.response(executionSnapshot({provider,model:value.model,status:response.status,representation:'json',body:data},key)); return { status:502, ...(signal ? {retryAfterMs:retryAfterMs(response.headers?.get('Retry-After') ?? null,Date.now())} : {}), body:{error:`Provider request failed (${response.status}).`,providerError:providerError(response.status,data),usage:providerUsageReceipt(data?.usage),retryAfter:httpFailure(response.status,undefined,response.headers?.get("retry-after")).retryAfter,...(data?.model===value.model && !value.model.includes(key) && {model:value.model}),...(["default","standard","auto"].includes(data?.service_tier) ? {service_tier:data.service_tier} : data?.service_tier != null ? {service_tier:"unknown"} : {})} }; }
      const data = await response.json();
      hold?.settle(data);
      const serialized=JSON.stringify(data);
      diagnostics?.response(executionSnapshot({provider,model:value.model,status:response.status,representation:'json',body:JSON.parse(serialized)},key));
      return {status:200,body:JSON.parse(serialized.split(JSON.stringify(key).slice(1,-1)).join('[redacted]'))};
    } catch (error) {
      if (error instanceof AdmissionDenied) return error.reply;
      return { status:503, body:{error:'Saved credential operation unavailable.'} };
    } finally { hold?.release(); }
  };
}

export function createCredentialRoutes(store = new MacKeychainStore(), fetcher = fetch, admission) {
  const statuses = new Map();
  let openAIModels;
  const modelIds = (data, key) => {
    if (!Array.isArray(data?.data)) throw Error('Invalid model list.');
    return [...new Set(data.data.map(item=>item?.id).filter(id=>typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(id) && !id.includes(key)))].sort();
  };
  const generations = new Map();
  const queues = new Map();
  const clientRevisions = new Map();
  const acceptClientRevision = (providers, client, revision) => {
    if (typeof client !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(client) ||
        !['string','number'].includes(typeof revision) || !/^[1-9]\d*$/.test(String(revision))) return false;
    const number = Number(revision);
    const ids = providers.map(provider => client + '/' + provider);
    if (!Number.isSafeInteger(number) || ids.some(id => number <= (clientRevisions.get(id) ?? 0))) return false;
    for (const id of ids) clientRevisions.set(id, number);
    return true;
  };
  const generation = (provider) => generations.get(provider) ?? 0;
  const mutate = (provider, operation) => {
    const pending = (queues.get(provider) ?? Promise.resolve()).catch(() => {}).then(operation);
    queues.set(provider, pending);
    return pending;
  };
  const requestSavedProvider = createSavedProviderTransport(store, fetcher, async provider => { await (queues.get(provider) ?? Promise.resolve()).catch(() => {}); }, undefined, undefined, admission);
  const snapshot = async (provider) => ({ saved: await store.status(provider), verification: statuses.get(provider)?.verification ?? 'unchecked', ...(statuses.get(provider)?.reason ? { reason: statuses.get(provider).reason } : {}) });
  const forget = async (provider) => {
    // Invalidate immediately, before waiting for a save already in progress.
    generations.set(provider, generation(provider) + 1);
    statuses.delete(provider);
    try {
      await mutate(provider, () => store.forget(provider));
      return { saved: false, verification: 'unchecked' };
    } catch {
      const saved = await store.status(provider).catch(() => true);
      if (!saved) return { saved: false, verification: 'unchecked' };
      const result = { saved, verification: 'retryable', reason: 'removal-failed', removalFailed: true };
      statuses.set(provider, result);
      return result;
    }
  };
  async function discoverOpenAI(refresh=false){
    const revision=generation('openai');
    await (queues.get('openai')??Promise.resolve());
    if(!await store.status('openai'))return {status:404,body:{error:'No saved OpenAI key.'}};
    if(!openAIModels||openAIModels.revision!==revision||refresh){
      const key=await store.read('openai');
      if(!key||generation('openai')!==revision)return {status:409,body:{error:'Credential changed.'}};
      const response=await fetcher('https://api.openai.com/v1/models',{method:'GET',headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(30000)});
      if(!response.ok)return {status:response.status,body:{error:'OpenAI model discovery failed.'}};
      const ids=modelIds(await response.json(),key);
      if(generation('openai')!==revision)return {status:409,body:{error:'Credential changed.'}};
      openAIModels={revision,ids};
    }
    if(generation('openai')!==revision)return {status:409,body:{error:'Credential changed.'}};
    return {status:200,body:{ids:openAIModels.ids}};
  }
  async function embedOpenAI(payload){
    await (queues.get('openai')??Promise.resolve());
    const revision=generation('openai'),key=await store.read('openai');
    if(!key||generation('openai')!==revision)return {status:401};
    let hold;
    try {
      hold = admission?.reserve("openai",payload);
      const response=await fetcher('https://api.openai.com/v1/embeddings',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(90000)});
      let body=null;
      if(response.ok) {
        try { body=await response.json(); }
        catch(error) {
          if(error instanceof SyntaxError)
            throw new IndependentRetrievalFailure('OpenAI embedding response could not be decoded.',502);
          throw error;
        }
      }
      return {status:response.status,body};
    } catch (error) {
      if (error instanceof AdmissionDenied) return error.reply;
      throw error;
    } finally { hold?.release(); }
  }
  const route = async (req, path, reply, interactiveSignal, openStream) => {
    const match = path.match(/^\/api\/credentials(?:\/([a-z-]+)(?:\/(verify|request|models|reveal))?)?$/);
    if (!match) return false;
    const [, provider, operation] = match;
    if (req.headers.origin !== `http://${req.headers.host}` && req.headers['sec-fetch-site'] !== 'same-origin') {
      reply(403, { error: 'Same-origin access required.' }); return true;
    }
    if (!provider) {
      if (req.method !== 'DELETE') { reply(405, { error: 'DELETE required.' }); return true; }
      if (!acceptClientRevision(Object.keys(endpoints), req.headers['x-credential-client'], req.headers['x-credential-revision'])) { reply(409, { error: 'A fresh client revision is required.' }); return true; }
      const results = Object.fromEntries(await Promise.all(Object.keys(endpoints).map(async (id) => [id, await forget(id)])));
      reply(200, { results, failed: Object.keys(results).filter((id) => results[id].removalFailed) }); return true;
    }
    if (!Object.hasOwn(endpoints, provider)) { reply(404, { error: 'Unsupported saved-key provider.' }); return true; }
    if (!operation && req.method === 'DELETE') {
      if (!acceptClientRevision([provider], req.headers['x-credential-client'], req.headers['x-credential-revision'])) { reply(409, { error: 'A fresh client revision is required.' }); return true; }
      reply(200, await forget(provider)); return true;
    }
    let revision = generation(provider);
    const record = (result) => { if (generation(provider) === revision) statuses.set(provider, result); };
    try {
      if (operation === 'reveal') {
        if (req.method !== 'POST') { reply(405, { error: 'POST required.' }); return true; }
        if (req.headers['x-day18-ui'] !== 'reveal-provider-key' || !localUiRequest(req, 'reveal-provider-key')) {
          reply(403, { error: 'Local provider settings access required.' }); return true;
        }
        await queues.get(provider);
        if (!await store.status(provider)) { reply(404, { error: 'No saved key.' }); return true; }
        if (generation(provider) !== revision) { reply(409, { error: 'Credential changed.' }); return true; }
        const key = await store.read(provider);
        if (generation(provider) !== revision) { reply(409, { error: 'Credential changed.' }); return true; }
        if (!key) { reply(404, { error: 'No saved key.' }); return true; }
        reply(200, { key }); return true;
      }
      if (operation === 'models') {
        if (provider !== 'openai' || req.method !== 'GET') { reply(405,{error:'OpenAI model discovery requires GET.'}); return true; }
        const r=await discoverOpenAI(new URL(req.url,'http://localhost').searchParams.has('refresh'));reply(r.status,r.body);return true;
      }
      if (!operation && req.method === 'GET') { reply(200, await snapshot(provider)); return true; }
      if (!operation || req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json')) {
        reply(405, { error: 'Use Verify to save a key after verification.' }); return true;
      }
      let body = '';
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 1048576) { reply(413, { error: 'Request too large.' }); return true; } }
      let value;
      try { value = JSON.parse(body); } catch { reply(400, { error: 'Invalid JSON.' }); return true; }
      const candidate = operation === 'verify' && Object.hasOwn(value, 'key');
      if (candidate && (typeof value.key !== 'string' || !value.key.trim() || value.key.length > 8192 || /[\r\n\0]/.test(value.key))) {
        reply(400, { error: 'Invalid key input.' }); return true;
      }
      if (operation === 'verify' && provider === 'opencode-console' &&
          (typeof value.model !== 'string' || !value.model.trim() || value.model.length > 200 || /[\p{Cc}]/u.test(value.model))) {
        reply(400, {error:'Select a Console model before verifying the connection. No model is chosen automatically.'}); return true;
      }
      const verificationPlan = operation === 'verify' && provider === 'opencode-console'
        ? consoleVerificationPlan(value.model,endpoints[provider]) : undefined;
      if (operation === 'verify' && provider === 'opencode-console' && !verificationPlan?.protectedAuthentication) {
        reply(400, {error:'Select a supported paid Console model for authenticated verification. No alternative model will be used.'}); return true;
      }
      if (operation === 'verify') {
        if (!acceptClientRevision([provider], value.clientId, value.revision)) { reply(409, { error: 'A fresh client revision is required.' }); return true; }
        // A newer explicit verification supersedes an older pending check/save.
        generations.set(provider, generation(provider) + 1);
        revision = generation(provider);
        record({ verification: 'checking' });
      }
      if (operation === "request" && wantsExecutionStream(req) && openStream && !value?.tools && !value?.text && !value?.response_format) {
        const stream = openStream();
        stream.start();
        const deadline = AbortSignal.any([stream.signal,AbortSignal.timeout(defaultProviderRequestTimeoutMs)]);
        const result = await requestSavedProvider(provider,value,()=>generation(provider)===revision,deadline,undefined,undefined,providerExecutionEvents(stream,provider,true));
        await stream.finish(result.body?.providerError?.status ?? result.status,
          result.status < 400 ? plainCompletion(provider,result.body) : undefined,
          result.status >= 400 ? plainFailureReceipt(provider,result) : undefined);
        return true;
      }
      if (operation === 'request') { const capture = req.headers['x-experiment-capture'] === '1' ? executionCapture() : undefined; const result = await requestSavedProvider(provider, value, () => generation(provider) === revision, AbortSignal.any([AbortSignal.timeout(defaultProviderRequestTimeoutMs), ...(interactiveSignal ? [interactiveSignal()] : [])]), undefined, capture); reply(result.status, capture ? {...result.body, executionEvidence: capture.evidence} : result.body); return true; }
      await (queues.get(provider) ?? Promise.resolve()).catch(() => {});
      const saved = await store.status(provider);
      if (!candidate && !saved) { record({ verification: 'unchecked' }); reply(operation === 'verify' ? 200 : 404, { saved: false, verification: 'unchecked' }); return true; }
      const key = candidate ? value.key.trim() : await store.read(provider);
      if (generation(provider) !== revision) { reply(409, { error: 'Credential operation superseded.' }); return true; }
      const extra = value.parameters && typeof value.parameters === 'object' && !Array.isArray(value.parameters) ? value.parameters : {};
      if (Object.keys(extra).some(name => isProtectedModelParameter(name) || name === 'max_output_tokens' || name === 'max_completion_tokens')) { reply(400, {error:'A parameter conflicts with managed request fields.'}); return true; }
      // OpenAI's authenticated models route is lightweight. Console's public catalog cannot prove authentication;
      // use a single-token request only to the explicitly selected Console model.
      const target = operation === 'verify' && provider === 'openai' ? 'https://api.openai.com/v1/models' : verificationPlan?.endpoint ?? endpoints[provider];
      const payload = verificationPlan?.protocol === 'responses'
        ? {model:value.model,store:false,input:[{role:'user',content:'OK'}],max_output_tokens:1}
        : {model:value.model,messages:[{role:'user',content:'OK'}],max_tokens:1};
      const probe = provider === "openai" ? undefined : withServerTime(payload,serverClock());
      // Only this managed, one-token Console verification uses legacy max_tokens.
      const verification = probe && admission?.reserve(provider, probe.max_tokens === 1
        ? {...probe,max_tokens:undefined,max_completion_tokens:1} : probe);
      let response;
      try {
        response = await fetcher(target, {
          method: probe ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          ...(probe && {body:JSON.stringify(probe)}),
        });
        if (verification && response.ok) verification.settle(await response.json().catch(()=>null));
      } finally { if (verification) verification.release(); }
      if (operation === 'verify') {
        if (generation(provider) !== revision) { reply(409, { error: 'Credential operation superseded.' }); return true; }
        if (!response.ok) {
          const result = { saved, verification: response.status === 401 ? 'not-authorized' : 'retryable', reason: response.status === 429 ? 'rate-limit' : response.status === 403 ? 'permission' : `http-${response.status}` };
          record(result); reply(200, result); return true;
        }
        if (candidate) {
          let committed = false;
          await mutate(provider, async () => {
            if (generation(provider) !== revision) return;
            await store.save(provider, key);
            committed = generation(provider) === revision;
          });
          if (!committed) { reply(409, { error: 'Credential operation superseded.' }); return true; }
        }
        if (provider === 'openai') {
          try { const ids = modelIds(await response.json(),key); if (generation(provider) === revision) openAIModels = {revision,ids}; }
          catch { /* Verification relies on HTTP status. A later refresh can retrieve the catalog. */ }
        }
        if (generation(provider) !== revision) { reply(409,{error:'Credential changed.'}); return true; }
        const result = { saved: true, verification: 'verified' };
        record(result); reply(200, result); return true;
      }
    } catch (error) {
      if (error instanceof AdmissionDenied && generation(provider) === revision) {
        record({verification:"unchecked"});
        reply(error.reply.status,error.reply.body); return true;
      }
      if (generation(provider) !== revision) { reply(409, { error: 'Credential operation superseded.' }); return true; }
      if (operation === 'verify') {
        const result = { saved: await store.status(provider).catch(() => true), verification: 'retryable', reason: error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network-or-store' };
        record(result); reply(200, result); return true;
      }
      reply(503, { error: 'Saved credential operation unavailable.' }); return true;
    }
  };
  return Object.assign(route,{discoverOpenAI,embedOpenAI,openAIRevision:()=>generation('openai')});
}
