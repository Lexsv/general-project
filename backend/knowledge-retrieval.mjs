import {
  collections,
  estimatedEmbeddingCost,
  embeddingProfile,
} from "../shared/embedding-config.ts";
import { independentRequest } from "./knowledge-retrieval-failure.mjs";
import { collectionForEmbedding, configuredEmbedding, selectModel } from "./knowledge-embeddings.mjs";
import { embedQuestion } from "./knowledge-embedding-service.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { searchApprovedCandidates } from './knowledge-approval-retrieval.mjs';

// Vector ranking belongs to Qdrant. Text and provenance come from the verified local manifest.
export class RetrievalService {
  constructor(index, embeddingProvider, getStore, options = {}) {
    Object.assign(this, { index, embeddingProvider, getStore });
    this.approvalEligibility = options.approvalEligibility ?? null;
    this.resolveEmbedding = options.resolveEmbedding ?? configuredEmbedding;
  }
  scope(q,stats={},options={}) {
    const localPreflight = !options.profile && q.embeddingAssignment?.providerId === "ollama";
    const name = options.profile ? collectionForEmbedding(q.strategy, options.profile) : collections[q.strategy];
    const active = this.index.activeBatches();
    const eligible = active.filter(b => {
      if (!localPreflight) return b.collection === name;
      const recorded = embeddingProfile(b.model);
      return b.strategy === q.strategy && recorded?.provider === "ollama" && recorded.modelId === q.embeddingAssignment.modelId;
    });
    stats.collection = localPreflight ? null : name;
    const documents = new Map(
      eligible.map((b) => [b.document_id, b.file_name]),
    );
    const incompatible = active.some(b => b.strategy === q.strategy &&
      !documents.has(b.document_id) && (Array.isArray(q.documentIds) ? q.documentIds.includes(b.document_id) : !eligible.length));
    if ((options.profile || localPreflight) && incompatible)
      throw new DocumentProblem("The selected documents are indexed with an incompatible embedding assignment. Index them explicitly with the assigned model or select a matching assignment.", 409);
    const ids = q.documentIds ?? [...documents.keys()];
    stats.eligibleDocuments = documents.size;
    stats.selectionMode = q.documentIds == null ? "all" : "selected";
    if (
      q.documentIds != null &&
      (!Array.isArray(ids) ||
        !ids.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== "string" || (!options.hybrid && !documents.has(id))))
    )
      throw new DocumentProblem(
        "Select eligible indexed documents for this strategy. The selection is empty, invalid or has changed.",
        400,
      );
    stats.selectedDocuments = ids.map((id) => ({
      id,
      file_name: documents.get(id),
    }));
    stats.selectedCount = ids.length;
    stats.topK = q.topK;
    stats.threshold = q.threshold;
    const chosen = new Set(ids);
    const batches = eligible.filter((b) => chosen.has(b.document_id));
    stats.indexRevision=batches.map(b=>({document_id:b.document_id,source_hash:b.source_hash??null,batch_id:b.batch_id,index_job:b.job??null})).sort((a,b)=>a.document_id.localeCompare(b.document_id));
    return {name,ids,chosen,batches};
  }
  async retrieve(q, stats, options = {}) {
    const remote = (invoke) => options.hybrid ? independentRequest("vector", invoke) : invoke();
    const assigned = q.embeddingAssignment ? await remote(() => this.resolveEmbedding(q.embeddingAssignment)) : undefined;
    const {name,ids,chosen,batches}=this.scope(q,stats,{...options,profile:assigned});
    if (!batches.length) return [];
    const profile = assigned ?? selectModel(batches[0].model);
    if (
      batches.some(
        (b) =>
          b.model !== profile.model ||
          b.dimensions !== profile.dimensions ||
          b.strategy !== q.strategy,
      )
    )
      throw new DocumentProblem(
        "Active batches have incompatible embedding configurations. Select a matching embedding assignment or explicitly rebuild the index.",
        409,
      );
    stats.embeddingModel = profile.model;
    // Validate static contracts before any recoverable remote operation.
    if (typeof this.getStore !== 'function' || typeof this.embeddingProvider?.embedOne !== 'function')
      throw new TypeError('Invalid retrieval adapter contract.');
    const store = await remote(() => this.getStore());
    if (!store || typeof store.collection !== 'function' || typeof store.search !== 'function')
      throw new TypeError('Invalid retrieval adapter contract.');
    await remote(() => store.collection(name, profile));
    const vector = await remote(() => embedQuestion(
      this.embeddingProvider,
      profile,
      q.question,
      stats,
    ));
    stats.embeddingCost = estimatedEmbeddingCost(
      stats.embeddingTokens,
      profile.model,
    );
    const tick = performance.now();
    try {
      const search = limit => remote(() => store.search(
        name,
        vector,
        batches.map((b) => b.batch_id),
        limit,
        q.threshold,
        ids,
      ));
      const hits = this.approvalEligibility
        ? await searchApprovedCandidates({search,eligibility:this.approvalEligibility,collection:name,model:profile.model,topK:q.topK,threshold:q.threshold,onSearch:attempt=>{(stats.searchAttempts??=[]).push(attempt);},onCandidates:candidates=>{stats.rawCandidates=candidates;stats.rawCandidateCount=candidates.length;stats.acceptedCandidateCount=candidates.some(candidate=>candidate.accepted==null)?null:candidates.filter(candidate=>candidate.accepted).length;}})
        : await search(q.topK);
      if (!this.approvalEligibility) {stats.rawCandidates=hits.map((hit,rank)=>({chunk_id:hit.id,score:hit.score,rank:rank+1,accepted:null,rejection_reason:null}));stats.rawCandidateCount=hits.length;stats.acceptedCandidateCount=null;}
      const allowed = new Set(batches.map((b) => b.batch_id));
      return hits.map(({ id, score }, i) => {
        const chunk = this.approvalEligibility ? hits[i].chunk : this.index.retrievalChunk(id, name, profile.model);
        if (
          !chunk ||
          !allowed.has(chunk.batch_id) ||
          !chosen.has(chunk.document_id) ||
          !Number.isFinite(score) ||
          (q.threshold !== null && score < q.threshold)
        )
          throw new DocumentProblem(
            "The search result no longer matches the active index. Check index reconciliation and retry.",
            409,
          );
        const {
          chunk_id,
          document_id,
          batch_id,
          source,
          title,
          file_name,
          section,
          page_references,
          text,
          chunking_strategy,
        } = chunk;
        return {
          ref: "S" + (i + 1),
          chunk_id,
          document_id,
          batch_id,
          source,
          title,
          file_name,
          section,
          page_references,
          text,
          chunking_strategy,
          score,
        };
      });
    } finally {
      stats.retrievalMs = Math.round(performance.now() - tick);
    }
  }
  filterCurrent(sources, stats) {
    const current=this.approvalEligibility.validate(sources.map(s=>s.chunk_id),stats.collection,stats.embeddingModel);
    return sources.filter(s=>{const c=current.get(s.chunk_id);return !!c && c.text===s.text && c.batch_id===s.batch_id && c.document_id===s.document_id;})
      .map((s,i)=>({...s,ref:'S'+(i+1)}));
  }
  checkCurrent(sources, stats) {
    if (this.approvalEligibility) {
      if (this.filterCurrent(sources,stats).length!==sources.length) throw new DocumentProblem('The selected index changed during the request. Submit the question again.',409);
      return;
    }
    if (
      sources.some(
        (s) =>
          !this.index.retrievalChunk(
            s.chunk_id,
            stats.collection,
            stats.embeddingModel,
          ),
      )
    )
      throw new DocumentProblem(
        "The selected index changed during the request. Submit the question again.",
        409,
      );
  }
}
