import { DocumentProblem } from "./knowledge-extraction.mjs";
import { sha } from "./knowledge-chunk-integrity.mjs";
import { ragConfig } from "../shared/knowledge-rag-config.ts";
import { RetrievalUnavailable } from "./knowledge-retrieval-failure.mjs";
import { strategies } from "../shared/knowledge-chunk-config.ts";

export { installLexicalIndex } from "./knowledge-lexical-schema.mjs";

// Literal whitespace terms are ORed; quoted phrases are required. Punctuation
// inside a term follows unicode61 token boundaries, e.g. get_user => get user.
export function lexicalQuery(query) {
  if (
    typeof query !== "string" ||
    !query.trim() ||
    [...query].length > ragConfig.maxQuestionCharacters
  )
    throw new DocumentProblem(
      "Enter a lexical query of up to " +
        ragConfig.maxQuestionCharacters +
        " characters.",
      400,
    );
  const terms = [],
    phrases = [];
  for (const match of query
    .replace(/\p{Cc}/gu, " ")
    .matchAll(/"([^"]*)"|([^\s"]+)/gu)) {
    const value = match[1] ?? match[2];
    if (!/[\p{L}\p{N}\p{Co}]/u.test(value)) continue;
    (match[1] !== undefined ? phrases : terms).push(
      '"' + value.replaceAll('"', '""') + '"',
    );
    if (terms.length + phrases.length > 64)
      throw new DocumentProblem("Use up to 64 lexical terms or phrases.", 400);
  }
  return [
    ...phrases,
    ...(terms.length ? ["(" + [...new Set(terms)].join(" OR ") + ")"] : []),
  ].join(" AND ");
}

const joins = `FROM knowledge_chunks c JOIN knowledge_batches b USING(batch_id)
  JOIN knowledge_documents d USING(document_id) JOIN knowledge_chunk_approval a USING(chunk_id)`;
const eligible = `a.state='APPROVED' AND b.active=1 AND b.status='Approved' AND b.integrity='Passed'
  AND d.processing_status='Ready'`;
function content(row) {
  const c = JSON.parse(row.payload);
  if (
    c.chunk_id !== row.chunk_id ||
    c.batch_id !== row.batch_id ||
    c.document_id !== row.document_id ||
    c.chunking_strategy !== row.strategy ||
    typeof c.text !== "string" ||
    c.content_hash !== row.content_hash ||
    sha(c.text) !== row.content_hash
  )
    throw new DocumentProblem(
      "Lexical chunk integrity changed. Refresh the knowledge base.",
      409,
    );
  return c;
}

export class LexicalRetrievalService {
  constructor(db) {
    this.db = db;
    // Reuse the existing guarded transport contract without vector eligibility.
    this.approvalEligibility = {
      dispatch: (sources, _collection, _model, invoke) => {
        db.exec("BEGIN IMMEDIATE");
        try {
          this.checkCurrent(sources);
          const pending = invoke();
          db.exec("COMMIT");
          return pending;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    };
  }
  scope(q, stats = {}) {
    const db = this.db;
    // Scope availability is based on approved batches, never vector jobs.
    const batches = db
      .prepare(
        `SELECT b.batch_id,b.document_id,b.source_hash,d.file_name FROM knowledge_batches b
      JOIN knowledge_documents d USING(document_id) WHERE b.strategy=? AND b.active=1 AND b.status='Approved'
      AND b.integrity='Passed' AND d.processing_status='Ready' ORDER BY b.document_id`,
      )
      .all(q.strategy);
    const documents = new Map(batches.map((b) => [b.document_id, b.file_name])),
      ids = q.documentIds ?? [...documents.keys()];
    if (
      q.documentIds != null &&
      (!Array.isArray(ids) ||
        !ids.length ||
        ids.length > 500 ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== "string" || !documents.has(id)))
    )
      throw new DocumentProblem(
        "Select eligible approved documents for this strategy. The selection is empty, invalid or has changed.",
        400,
      );
    Object.assign(stats, {
      retrievalMode: "lexical",
      collection: null,
      embeddingModel: null,
      embeddingCost: 0,
      eligibleDocuments: documents.size,
      selectionMode: q.documentIds == null ? "all" : "selected",
      selectedDocuments: ids.map((id) => ({
        id,
        file_name: documents.get(id),
      })),
      selectedCount: ids.length,
      topK: q.topK,
      threshold: null,
      indexRevision: batches
        .filter((b) => ids.includes(b.document_id))
        .map((b) => ({ ...b, index_job: null })),
    });
    return { ids };
  }
  retrieve(q, stats = {}, options = {}) {
    if (
      !strategies.includes(q.strategy) ||
      !Number.isInteger(q.topK) ||
      q.topK < 1 ||
      q.topK > ragConfig.maxTopK
    )
      throw new DocumentProblem(
        "Choose a valid lexical strategy and Top K.",
        400,
      );
    const expression = lexicalQuery(q.question),
      db = this.db;
    const { ids } = this.scope(q, stats);
    const start = performance.now();
    try {
      if (!expression || !ids.length) {
        stats.rawCandidates = [];
        stats.rawCandidateCount = 0;
        stats.acceptedCandidateCount = 0;
        return [];
      }
      let rows;
      try { rows = db
        .prepare(
          `SELECT c.chunk_id,c.batch_id,c.content_hash,c.payload,b.document_id,b.strategy,
        bm25(kb_chunk_fts) score FROM kb_chunk_fts JOIN kb_lexical_rows r ON r.id=kb_chunk_fts.rowid JOIN knowledge_chunks c USING(chunk_id)
        JOIN knowledge_batches b USING(batch_id) JOIN knowledge_documents d USING(document_id)
        JOIN knowledge_chunk_approval a USING(chunk_id)
        WHERE kb_chunk_fts MATCH ? AND ${eligible} AND b.strategy=? AND b.document_id IN (${ids.map(() => "?").join(",")})
        ORDER BY score ASC,c.chunk_id COLLATE BINARY ASC LIMIT ?`,
        )
        .all(expression, q.strategy, ...ids, q.topK);
      } catch (error) {
        // Only a missing derived FTS service is an independent failure.
        // Corruption, I/O errors and authoritative-table errors must abort.
        if (options.hybrid && error.errcode === 1 && /no such (?:table: kb_chunk_fts|module: fts5)/i.test(error.message))
          throw new RetrievalUnavailable("lexical");
        throw error;
      }
      const results = rows.map((row, i) => ({
        ...content(row),
        ref: "S" + (i + 1),
        score: row.score,
        bm25_score: row.score,
        rank: i + 1,
        search_source: "lexical",
      }));
      stats.rawCandidates = results.map((s) => ({
        chunk_id: s.chunk_id,
        document_id: s.document_id,
        score: s.score,
        rank: s.rank,
        search_source: "lexical",
        accepted: true,
        rejection_reason: null,
      }));
      stats.rawCandidateCount = results.length;
      stats.acceptedCandidateCount = results.length;
      return results;
    } finally {
      stats.retrievalMs = Math.round(performance.now() - start);
    }
  }
  filterCurrent(sources) {
    if (!sources.length) return [];
    const current = new Map(
      this.db
        .prepare(
          `SELECT c.chunk_id,c.batch_id,c.content_hash,c.payload,b.document_id,b.strategy ${joins}
      WHERE ${eligible} AND c.chunk_id IN (${sources.map(() => "?").join(",")})`,
        )
        .all(...sources.map((s) => s.chunk_id))
        .map((row) => [row.chunk_id, content(row)]),
    );
    return sources
      .filter((s) => {
        const c = current.get(s.chunk_id);
        return (
          c &&
          c.text === s.text &&
          c.batch_id === s.batch_id &&
          c.document_id === s.document_id &&
          c.chunking_strategy === s.chunking_strategy
        );
      })
      .map((s, i) => ({ ...s, ref: "S" + (i + 1) }));
  }
  checkCurrent(sources) {
    if (this.filterCurrent(sources).length !== sources.length)
      throw new DocumentProblem(
        "Chunk approval changed before dispatch. Submit the question again.",
        409,
      );
  }
}
