import { createHash } from 'node:crypto';
import { localUiRequest } from './mcp-routes.mjs';
import { DocumentProblem } from './knowledge-extraction.mjs';
import { selectModel, vectorValid, inputTokens } from './knowledge-embeddings.mjs';
import { splitPages, samePayload } from './knowledge-vector-store.mjs';
import { embeddingProfile } from '../shared/embedding-config.ts';

// The manifest and the active-batch join remain the authority for visible points.
export async function explorerData(index, chunks, getStore, assignment) {
  const batches = () => index.activeBatches().filter(batch => {
    if (!assignment) return true;
    const profile = embeddingProfile(batch.model);
    return profile?.provider === assignment.providerId && profile.modelId === assignment.modelId;
  });
  const active = batches();
  if (active.length > 500) throw new DocumentProblem('Too many active batches to display.', 413);
  const contract = active[0];
  if (active.some(b => b.model !== contract.model || b.dimensions !== contract.dimensions))
    throw new DocumentProblem('Active indexes use incompatible embedding models. Select compatible indexes before exploring.',409);
  if (!active.length) return { points: [], revision: 'empty', profile: null };
  const profile = selectModel(contract.model);
  if (profile.dimensions !== contract.dimensions) throw new DocumentProblem('Index dimensions are incompatible.',409);
  const store = getStore(), points = [], approvalSnapshots=[];
  for (const name of [...new Set(active.map(b=>b.collection))]) await store.collection(name,profile);
  for (const batch of active) {
    const approved = index.explorerBatch ? index.explorerBatch(batch) : chunks.approvedBatch(batch.batch_id);
    if(index.explorerBatch) approvalSnapshots.push([batch,approved.chunks.map(c=>c.chunk_id)]);
    if (points.length + approved.chunks.length > 5000) throw new DocumentProblem('The active index exceeds the 5,000-point explorer limit.',413);
    for (const page of splitPages(approved.chunks)) {
      const results = await store.get(batch.collection,page.map(c=>c.chunk_id),true);
      const byId = new Map(results.map(x=>[x.id,x]));
      for (const chunk of page) {
        const record=byId.get(chunk.chunk_id);
        const expected={chunk_id:chunk.chunk_id,document_id:chunk.document_id,batch_id:batch.batch_id,content_hash:chunk.content_hash,source_hash:approved.source_hash,embedding_provider:profile.provider,embedding_model:profile.model,embedding_dimensions:profile.dimensions};
        if (!record || !samePayload(expected,record.payload) || !vectorValid(record.vector,profile.dimensions) || !index.retrievalChunk(chunk.chunk_id,batch.collection,profile.model))
          throw new DocumentProblem('An indexed point does not match its active manifest. Reconcile the index before exploring.',409);
        points.push({id:chunk.chunk_id,documentId:chunk.document_id,fileName:chunk.file_name,strategy:chunk.chunking_strategy,text:chunk.text,section:chunk.section,pages:chunk.page_references,tokenCount:inputTokens(chunk.text),dimensions:profile.dimensions,vector:record.vector,metadata:chunk});
      }
    }
  }
  const revision=createHash('sha256').update(JSON.stringify({profile,points})).digest('hex');
  const current=batches();
  if (JSON.stringify(active)!==JSON.stringify(current)) throw new DocumentProblem('Index changed during loading. Retry.',409);
  if(index.explorerBatch && approvalSnapshots.some(([batch,ids])=>JSON.stringify(ids)!==JSON.stringify(index.explorerBatch(batch).chunks.map(c=>c.chunk_id))))
    throw new DocumentProblem('Chunk approval changed during loading. Retry.',409);
  return { points, revision, profile };
}
export function explorerRoute(index,chunks,getStore,embeddingAssignment) {
  return async (req,path,reply) => {
    if(path!=='/api/knowledge/explorer')return false;
    if(req.method!=='GET'||!localUiRequest(req,'knowledge')) {reply(req.method==='GET'?403:405,{error:'Use the local Knowledge Base interface.'});return true;}
    try {reply(200,await explorerData(index,chunks,getStore,embeddingAssignment?.()));}
    catch(e) {reply(e instanceof DocumentProblem?e.status:503,{error:e instanceof DocumentProblem?e.message:'Unable to load vector data.'});}
    return true;
  };
}
