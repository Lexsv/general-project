export const RRF_CONSTANT = 60;

// Lists are already ranked. Keep the first occurrence per mechanism, retaining
// original one-based positions when eligibility is revalidated later.
export function reciprocalRankFusion(vector, lexical) {
  const merged = new Map();
  for (const [kind, list] of [
    ["vector", vector],
    ["lexical", lexical],
  ]) {
    const seen = new Set();
    for (const [index, source] of list.entries()) {
      if (seen.has(source.chunk_id)) continue;
      seen.add(source.chunk_id);
      const rank = source.rank ?? index + 1;
      const candidate = merged.get(source.chunk_id) ?? {
        ...source,
        search_source: "hybrid",
        vector_rank: null,
        cosine_similarity: null,
        lexical_rank: null,
        bm25_score: null,
        rrf_score: 0,
      };
      if (kind === "vector") {
        candidate.vector_rank = rank;
        candidate.cosine_similarity = source.score;
      } else {
        candidate.lexical_rank = rank;
        candidate.bm25_score = source.bm25_score ?? source.score;
      }
      candidate.rrf_score += 1 / (RRF_CONSTANT + rank);
      merged.set(source.chunk_id, candidate);
    }
  }
  return [...merged.values()]
    .sort(
      (a, b) =>
        b.rrf_score - a.rrf_score ||
        (a.chunk_id < b.chunk_id ? -1 : a.chunk_id > b.chunk_id ? 1 : 0),
    )
    .map((c, index) => ({
      ...c,
      score: c.rrf_score,
      rank: index + 1,
      final_rank: index + 1,
    }));
}
