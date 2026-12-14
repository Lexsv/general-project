import test from 'node:test';
import assert from 'node:assert/strict';
import { explorerData, explorerRoute } from './knowledge-explorer.mjs';
const vector=Array(1536).fill(.2);
const batch={batch_id:'b',collection:'fixed',model:'text-embedding-3-small',dimensions:1536};
const chunk={chunk_id:'c',document_id:'d',batch_id:'b',file_name:'a.txt',chunking_strategy:'Fixed Size',text:'hello',section:null,page_references:[],content_hash:'hash'};
function fixture(){
 const payload={chunk_id:'c',document_id:'d',batch_id:'b',content_hash:'hash',source_hash:'source',embedding_provider:'openai',embedding_model:batch.model,embedding_dimensions:1536};
 const index={activeBatches:()=>[batch],retrievalChunk:()=>chunk};
 const chunks={approvedBatch:()=>({source_hash:'source',chunks:[chunk]})};
 const store={collection:async()=>{},get:async()=>[{id:'c',payload,vector}]};
 return {index,chunks,store};
}
test('explorer loads only verified active manifest points and changes revision on vector changes',async()=>{
 const f=fixture(),load=()=>explorerData(f.index,f.chunks,()=>f.store);
 const result=await load();assert.equal(result.points[0].dimensions,1536);assert.equal(result.points[0].id,'c');
 const originalGet=f.store.get;
 f.store.get=async(...args)=>{const records=await originalGet(...args);return records.map(record=>({...record,vector:record.vector.map((v,i)=>i===0?v+.1:v)}));};
 assert.notEqual((await load()).revision,result.revision);
 f.store.get=async()=>[{id:'c',payload:{chunk_id:'wrong'},vector}];await assert.rejects(load(),/manifest/);
 f.index.activeBatches=()=>[];assert.deepEqual((await load()).points,[]);
});
test('explorer rejects incompatible spaces, missing points and invalid vectors',async()=>{
 for(const mutation of [f=>f.index.activeBatches=()=>[batch,{...batch,model:'text-embedding-ada-002'}],f=>f.store.get=async()=>[],f=>f.index.retrievalChunk=()=>null]){
  const f=fixture();mutation(f);await assert.rejects(explorerData(f.index,f.chunks,()=>f.store));
 }
});
test('explorer endpoint requires loopback UI authorization',async()=>{
 const handler=explorerRoute(null,null,null);let status;
 await handler({method:'GET',headers:{host:'localhost',origin:'https://example.com'},socket:{remoteAddress:'127.0.0.1'}},'/api/knowledge/explorer',s=>status=s);
 assert.equal(status,403);
});
