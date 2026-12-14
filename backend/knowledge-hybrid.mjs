import { DocumentProblem } from "./knowledge-extraction.mjs";
import { lexicalQuery } from "./knowledge-lexical.mjs";
import { RetrievalUnavailable } from "./knowledge-retrieval-failure.mjs";
import { reciprocalRankFusion } from "./knowledge-rrf.mjs";

const warnings = {
  vector:
    "Vector Search is unavailable. The answer uses Lexical Search results only.",
  lexical:
    "Lexical Search is unavailable. The answer uses Vector Search results only.",
  both: "Both retrieval mechanisms failed. No answer was generated.",
};

export class HybridRetrievalService {
  states = new WeakMap();
  constructor(vector, lexical) {
    Object.assign(this, { vector, lexical });
    this.approvalEligibility = lexical.approvalEligibility;
  }
  async retrieve(q, stats) {
    const started = performance.now();
    // Shared scope/input validation happens before either independent search.
    lexicalQuery(q.retrievalInputs?.lexical ?? q.question);
    const scopeStats = {};
    this.lexical.scope(q, scopeStats);
    Object.assign(stats, scopeStats, {
      retrievalMode: "hybrid",
      threshold: q.threshold,
    });
    const vectorStats = { embeddingCost: 0 },
      lexicalStats = {};
    const settled = await Promise.allSettled([
      Promise.resolve().then(() =>
        this.vector.retrieve({ ...q, question:q.retrievalInputs?.vector ?? q.question, topK: q.vectorTopK }, vectorStats, {
          hybrid: true,
        }),
      ),
      Promise.resolve().then(() =>
        this.lexical.retrieve({ ...q, question:q.retrievalInputs?.lexical ?? q.question, topK: q.lexicalTopK }, lexicalStats, {
          hybrid: true,
        }),
      ),
    ]);
    const [v, l] = settled;
    const outcome = (r) => ({
      status:
        r.status === "rejected"
          ? "failed"
          : r.value.length
            ? "success"
            : "empty",
      candidateCount: r.status === "fulfilled" ? r.value.length : null,
    });
    stats.hybrid = {
      vectorTopK: q.vectorTopK,
      lexicalTopK: q.lexicalTopK,
      finalTopK: q.finalTopK,
      outcomes: { vector: outcome(v), lexical: outcome(l) },
      uniqueMergedCount: 0,
      candidates: [],
      degraded: false,
      warning: null,
    };
    Object.assign(stats, {
      retrievalMode: "hybrid",
      topK: q.finalTopK,
      threshold: q.threshold,
      collection: vectorStats.collection ?? null,
      embeddingModel: vectorStats.embeddingModel ?? null,
      embeddingCost: vectorStats.embeddingCost,
      embeddingTokens: vectorStats.embeddingTokens ?? null,
      embeddingMs: vectorStats.embeddingMs ?? null,
      embeddingTokenSource: vectorStats.embeddingTokenSource ?? null,
      retrievalMs: Math.round(performance.now() - started),
    });
    for (const [i, r] of settled.entries()) {
      if (
        r.status === "rejected" &&
        !(
          r.reason instanceof RetrievalUnavailable &&
          r.reason.mechanism === (i ? "lexical" : "vector")
        )
      ) {
        throw r.reason instanceof DocumentProblem
          ? r.reason
          : new DocumentProblem(
              "Shared retrieval validation failed. No answer was generated.",
              503,
            );
      }
    }
    const failed =
      v.status === "rejected" && l.status === "rejected"
        ? "both"
        : v.status === "rejected"
          ? "vector"
          : l.status === "rejected"
            ? "lexical"
            : null;
    stats.hybrid.degraded = failed === "vector" || failed === "lexical";
    stats.hybrid.warning = failed ? warnings[failed] : null;
    if (failed === "both") throw new DocumentProblem(warnings.both, 503);
    // Private per-request state is not serialized into responses/history.
    this.states.set(stats, {
      q,
      vectorStats,
      vector:
        v.status === "fulfilled"
          ? v.value.map((s, i) => ({ ...s, rank: i + 1 }))
          : [],
      lexical:
        l.status === "fulfilled"
          ? l.value.map((s, i) => ({ ...s, rank: i + 1 }))
          : [],
    });
    return this.filterCurrent([], stats);
  }
  filterCurrent(_sources, stats) {
    const state = this.states.get(stats);
    if (!state)
      throw new DocumentProblem("Hybrid retrieval state is unavailable.", 503);
    const { q, vectorStats } = state;
    // Both lists must pass authoritative approval/integrity checks; vector-only
    // contributions must additionally retain their verified index receipts.
    state.vector = this.lexical.filterCurrent(state.vector);
    if (state.vector.length)
      state.vector = this.vector.filterCurrent(state.vector, vectorStats);
    state.lexical = this.lexical.filterCurrent(state.lexical);
    const scoped = (s) =>
      s.chunking_strategy === q.strategy &&
      (q.documentIds == null || q.documentIds.includes(s.document_id));
    if ([...state.vector, ...state.lexical].some((s) => !scoped(s)))
      throw new DocumentProblem(
        "Hybrid candidates no longer match the requested scope.",
        409,
      );
    const candidates = reciprocalRankFusion(state.vector, state.lexical).map(
      ({ ref: _localRef, ...c }) => ({
        ...c,
        selected: c.final_rank <= q.finalTopK,
        included_in_context: null,
      }),
    );
    stats.hybrid.candidates = candidates;
    stats.hybrid.uniqueMergedCount = candidates.length;
    stats.rawCandidates = candidates.map((c) => ({
      ...c,
      accepted: true,
      rejection_reason: null,
    }));
    stats.rawCandidateCount = candidates.length;
    stats.acceptedCandidateCount = candidates.length;
    return candidates
      .filter((c) => c.selected)
      .map((c, i) => ({ ...c, ref: "S" + (i + 1) }));
  }
  checkCurrent(sources, stats) {
    const current = this.filterCurrent(sources, stats);
    if (
      current.length !== sources.length ||
      current.some(
        (s, i) =>
          s.chunk_id !== sources[i].chunk_id ||
          s.rrf_score !== sources[i].rrf_score,
      )
    )
      throw new DocumentProblem(
        "Hybrid eligibility changed before dispatch. Submit the question again.",
        409,
      );
  }
  dispatch(sources, stats, invoke) {
    // Lexical dispatch holds the existing BEGIN IMMEDIATE through the actual
    // transport invocation; vector verification is checked inside that lock.
    return this.approvalEligibility.dispatch(sources, null, null, () => {
      this.checkCurrent(sources, stats);
      return invoke();
    });
  }
}
