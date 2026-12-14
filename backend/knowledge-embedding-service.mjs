import {
  inputTokens,
  embeddingGroups,
  vectorValid,
} from "./knowledge-embeddings.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
export const identity = (p, hash) =>
  [p.provider, p.model, p.dimensions, hash].join("/");
export function createEmbeddingService({ sql, tx, cached, provider }) {
  return async function generateMissing(b, p, j, assertCurrent) {
    const id = j.id;
    const inputs = new Map();
    for (const c of b.chunks) {
      const k = identity(p, c.content_hash);
      if (!cached(k) && !inputs.has(k))
        inputs.set(k, { key: k, text: c.text, tokens: inputTokens(c.text) });
    }
    sql("UPDATE kb_index_jobs SET reused=? WHERE id=?").run(
      Math.max(0, j.expected - inputs.size - j.generated),
      id,
    );

    for (const group of embeddingGroups([...inputs.values()])) {
      let r;
      for (let retry = 0; ; retry++) {
        assertCurrent();
        const tick = performance.now();
        tx(() => {
          sql("INSERT INTO kb_embedding_dispatch(job) VALUES(?)").run(id);
          sql("UPDATE kb_index_jobs SET requests=requests+1 WHERE id=?").run(
            id,
          );
        });
        try {
          r = await provider.embedBatch(
            p,
            group.map((x) => x.text),
          );
          break;
        } catch (e) {
          sql("DELETE FROM kb_embedding_dispatch WHERE job=?").run(id);
          sql(
            "UPDATE kb_index_jobs SET request_ms=request_ms+? WHERE id=?",
          ).run(Math.round(performance.now() - tick), id);
          if (e.status !== 429 || retry >= 2) {
            if (![400, 401, 403, 404, 429].includes(e.status))
              sql("UPDATE kb_index_jobs SET unknown_usage=1 WHERE id=?").run(
                id,
              );
            throw e;
          }
          await new Promise((ok) => setTimeout(ok, 250 * 2 ** retry));
        }
      }
      tx(() => {
        sql("DELETE FROM kb_embedding_dispatch WHERE job=?").run(id);
        for (const [i, item] of group.entries()) {
          if (!vectorValid(r.vectors[i], p.dimensions))
            throw new DocumentProblem(
              "Embedding dimensions or values are invalid.",
            );
          sql("INSERT OR IGNORE INTO kb_embedding_cache VALUES(?,?)").run(
            item.key,
            Buffer.from(Float32Array.from(r.vectors[i]).buffer),
          );
        }
        sql(
          "UPDATE kb_index_jobs SET generated=generated+?,tokens=tokens+?,unknown_usage=max(unknown_usage,?),request_ms=request_ms+? WHERE id=?",
        ).run(
          group.length,
          r.tokens ?? 0,
          Number(r.tokens === null),
          r.durationMs,
          id,
        );
      });
    }
  };
}

/** A query is transient and never enters the persistent document embedding cache. */
export async function embedQuestion(provider, profile, question, stats) {
  embeddingGroups([{tokens:inputTokens(question)}]);
  const start = performance.now();
  stats.embeddingCost = null;
  try {
    const result = await provider.embedOne(profile, question);
    // This is an internal adapter result, not an upstream JSON envelope. A
    // malformed result indicates a contract violation and must never degrade.
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
        typeof result.model !== 'string' || result.model !== profile.model ||
        !Array.isArray(result.vectors) || result.vectors.length !== 1 ||
        !vectorValid(result.vectors[0],profile.dimensions) ||
        !(result.tokens === null || Number.isSafeInteger(result.tokens) && result.tokens >= 0) ||
        !Number.isFinite(result.durationMs) || result.durationMs < 0)
      throw new DocumentProblem("Internal embedding adapter returned an invalid result.",502);
    stats.embeddingTokens = result.tokens;
    stats.embeddingTokenSource = result.tokens == null ? null : 'provider-reported';
    return result.vectors[0];
  } finally {stats.embeddingMs = Math.round(performance.now()-start);}
}
