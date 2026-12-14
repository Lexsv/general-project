import { sha } from './knowledge-chunk-integrity.mjs';
import { DocumentProblem } from './knowledge-extraction.mjs';
import { selectModel } from './knowledge-embeddings.mjs';
import { identity } from './knowledge-embedding-service.mjs';

// Isolated implementation: this module is not registered by the normal backend.
// The existing index remains responsible for active batch and manifest checks.
export function createApprovalEligibility(db, index, options = {}) {
  const perPoint=db.prepare('PRAGMA table_info(kb_index_manifest)').all().some(c=>c.name==='verified');
  const service = {
    validate(ids, collection, model) {
      if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== 'string'))
        throw new DocumentProblem('Invalid candidate identifiers.',400);
      const accepted = new Map(), unique = [...new Set(ids)];
      if (!unique.length) return accepted;
      const profile=selectModel(model), dimensions=profile.dimensions;
      options.onQuery?.();
      const rows=db.prepare(`SELECT c.chunk_id,c.payload,c.content_hash,c.batch_id,b.document_id,b.strategy,m.identity
        FROM knowledge_chunks c JOIN knowledge_chunk_approval a ON a.chunk_id=c.chunk_id AND a.state='APPROVED'
        JOIN knowledge_batches b ON b.batch_id=c.batch_id
        JOIN knowledge_documents d ON d.document_id=b.document_id
        JOIN kb_index_jobs j ON j.batch_id=b.batch_id AND j.document_id=b.document_id AND j.strategy=b.strategy
        JOIN kb_index_manifest m ON m.job=j.id AND m.point=c.chunk_id
        WHERE c.chunk_id IN (${unique.map(()=>'?').join(',')}) AND j.collection=? AND j.model=? AND j.dimensions=?
          AND ${perPoint ? "((j.status='Indexed' AND j.verified=j.expected) OR (j.status='Partially Indexed' AND j.verified>0)) AND m.verified=1" : "j.status='Indexed' AND j.verified=j.expected"} AND b.active=1 AND b.integrity='Passed'
          AND b.status='Approved' AND d.processing_status='Ready' AND b.source_hash=j.source_hash`).all(...unique,collection,model,dimensions);
      for (const row of rows) {
        const id=row.chunk_id;
        let chunk;try { chunk=JSON.parse(row.payload); } catch { continue; }
        if (!chunk || row.identity !== identity(profile,row.content_hash) || chunk.chunk_id !== id || chunk.batch_id !== row.batch_id ||
          chunk.document_id !== row.document_id || chunk.chunking_strategy !== row.strategy ||
          typeof chunk.text !== 'string' || chunk.content_hash !== row.content_hash ||
          sha(chunk.text) !== row.content_hash) continue;
        accepted.set(id,chunk);
      }
      return accepted;
    },
    dispatch(sources, collection, model, invoke) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const allowed=service.validate(sources.map(s=>s.chunk_id),collection,model);
        if (sources.some(s=>{const c=allowed.get(s.chunk_id);return !c || c.text!==s.text || c.batch_id!==s.batch_id || c.document_id!==s.document_id;}))
          throw new DocumentProblem('Approval changed before dispatch. Submit the question again.',409);
        // invoke must synchronously start transport; never await while holding this lock.
        const pending=invoke();
        db.exec('COMMIT');
        return pending;
      } catch (error) { db.exec('ROLLBACK');throw error; }
    },
  };
  return service;
}

// Search returns a ranked prefix. Increase the requested prefix only when filtering
// removes candidates; stop after four attempts or 200 candidates, whichever is first.
export async function searchApprovedCandidates({search, eligibility, collection, model, topK, threshold, onCandidates, onSearch}) {
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 200) throw new DocumentProblem('Invalid Top K.',400);
  let limit=topK;
  for (let attempt=0;attempt<4;attempt++) {
    const hits=await search(limit,threshold);
    if (!Array.isArray(hits)) throw new DocumentProblem('Invalid vector search response.',503);
    onSearch?.({attempt:attempt+1,requested:limit,returned:hits.length});
    const unique=[];const seen=new Set();
    for (const hit of hits) {
      if (typeof hit.id !== 'string' || !Number.isFinite(hit.score) || seen.has(hit.id) || (threshold !== null && hit.score < threshold)) continue;
      seen.add(hit.id);unique.push(hit);
    }
    onCandidates?.(unique.map((hit,rank)=>({chunk_id:hit.id,score:hit.score,rank:rank+1,accepted:null,rejection_reason:'Eligibility not verified'})));
    const approved=eligibility.validate(unique.map(h=>h.id),collection,model);
    onCandidates?.(unique.map((hit,rank)=>{const chunk=approved.get(hit.id);return {chunk_id:hit.id,score:hit.score,rank:rank+1,accepted:!!chunk,rejection_reason:chunk?null:'Not eligible or not verified by SQLite',...(chunk?{document_id:chunk.document_id??null,chunking_strategy:chunk.chunking_strategy??null,file_name:chunk.file_name??null,text:chunk.text??null}:{})};}));
    const selected=unique.filter(h=>approved.has(h.id)).slice(0,topK).map(h=>({...h,chunk:approved.get(h.id)}));
    if(selected.length>=topK || hits.length<limit || limit===200 || attempt===3) return selected;
    limit=Math.min(200,limit*2);
  }
  return [];
}
