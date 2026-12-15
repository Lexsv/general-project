import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSessionServer} from '../tests/admin-server.mjs';
import {createSavedProviderTransport,MacKeychainStore} from './credentials.mjs';
import {FileCredentialStore} from './file-credential-store.mjs';
import {activeProviderIds,activeProviders,credentialProviderIds} from '../shared/active-providers.ts';
import {createProviderRegistry,ProviderRegistry} from '../shared/provider-registry.ts';
import {week2ProviderOptions} from '../web/week2-provider.ts';
import {openCodeAdapter} from '../shared/opencode-adapter.ts';
import {discoverModels} from '../shared/opencode-catalog.ts';

test('F1: every provider selector and credential list shares approved provider registrations and credential ownership',()=>{
 assert.deepEqual(activeProviderIds,['openai','opencode-console','ollama']);
 assert.deepEqual(createProviderRegistry().executionOptions(()=>true),week2ProviderOptions);
 for(const id of ['opencode-go','opencode_go','OpenCode Go','go','unknown']) {
  const registry=new ProviderRegistry();
  assert.throws(()=>registry.register({id,executionAvailable:false}),/Unsupported/);
  assert.equal(createProviderRegistry().get(id),undefined);
  assert.equal(createProviderRegistry().endpointFor(id),undefined);
 }
});

test('F1: removed identifiers never reach secure storage or transport across HTTP and restart',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'d25-provider-removal-'));
 const calls=[];
 const store={status:async id=>{calls.push(['status',id]);return true;},read:async id=>{calls.push(['read',id]);return 'synthetic';},save:async()=>{calls.push(['save']);},forget:async()=>{calls.push(['forget']);}};
 const fetcher=async()=>{calls.push(['network']);return Response.json({choices:[{message:{content:'synthetic'}}]});};
 let server,base;
 const start=async()=>{server=createSessionServer(join(dir,'test.sqlite'),{credentialStore:store,fetcher});server.listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;};
 const stop=async()=>{const done=once(server,'close');server.close();server.closeAllConnections();await done;};
 t.after(async()=>{await stop();await rm(dir,{recursive:true,force:true});});
 await start();
 for(let cycle=0;cycle<2;cycle++) {
  calls.length=0;
  for(const id of ['opencode-go','opencode_go','OpenCode%20Go','go']) for(const action of ['','/verify','/request','/models','/reveal']) {
   const response=await fetch(base+'/api/credentials/'+id+action,{method:action&&action!='/models'?'POST':'GET',headers:{origin:base,'content-type':'application/json'},...(action&&action!='/models'?{body:JSON.stringify({model:'synthetic',key:'synthetic'})}:{})});
   assert.equal(response.status,404,id+action);
  }
  const session=await(await fetch(base+'/api/week3/sessions',{method:'POST'})).json();
  const response=await fetch(base+'/api/week4/sessions/'+session.id+'/invariant-turn',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider:'opencode-go',model:'glm-5.3-flash',question:'Hi',execute:true})});
  assert.equal(response.status,400);
  assert.deepEqual(calls,[]);
  if(!cycle){await stop();await start();}
 }
 const transport=createSavedProviderTransport(store,fetcher);
 for(const id of credentialProviderIds){const response=await transport(id,{model:'synthetic',messages:[],input:[]});assert.equal(response.status,200);}
 assert.equal(calls.filter(c=>c[0]==='network').length,2);
 const fileStore=new FileCredentialStore(join(dir,'unused'));
 await assert.rejects(fileStore.status('opencode-go'),/Unsupported/);
 await assert.rejects(new MacKeychainStore().status('opencode-go'),/Unsupported/);
 await assert.rejects(openCodeAdapter('go',fetcher)('synthetic',{settings:{model:'synthetic'}}),/Unsupported/);
 await assert.rejects(discoverModels('go',fetcher),/Unsupported/);
});

test('F1: native secure adapter reads the same public provider definitions',async()=>{
 const swift=await readFile(new URL('./keychain.swift',import.meta.url),'utf8');
 assert.match(swift,/active-providers\.json/);
 assert(!swift.includes('opencode-go'));
 const definitions=JSON.parse(await readFile(new URL('../shared/active-providers.json',import.meta.url),'utf8'));
 assert.deepEqual(definitions,activeProviders);
});
