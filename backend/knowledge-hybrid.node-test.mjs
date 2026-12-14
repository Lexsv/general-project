import { reciprocalRankFusion } from "./knowledge-rrf.mjs";
import { HybridRetrievalService } from "./knowledge-hybrid.mjs";
import { LexicalRetrievalService } from "./knowledge-lexical.mjs";
import { RetrievalUnavailable } from "./knowledge-retrieval-failure.mjs";
import { RagService, conversationalAdapter } from "./knowledge-rag.mjs";
import {
  OpenAIEmbeddingProvider,
  vectorValid,
} from "./knowledge-embeddings.mjs";
import { createProviderRegistry } from "../shared/provider-registry.ts";
import { QdrantClient, QdrantClientTimeoutError } from "@qdrant/js-client-rest";
import { createQueryHistory } from "./knowledge-query-history.mjs";
import { createCredentialRoutes } from "./credentials.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import { createChunkStore } from "./knowledge-chunk-store.mjs";
import { migrateChunkApproval } from "./knowledge-chunk-approval.mjs";
import { createChunkApprovalService } from "./knowledge-chunk-approval-service.mjs";
import { createIndexService } from "./knowledge-index.mjs";
import { QdrantVectorStore } from "./knowledge-vector-store.mjs";
import { createApprovalEligibility } from "./knowledge-approval-retrieval.mjs";
import { RetrievalService } from "./knowledge-retrieval.mjs";
import { defaults } from "../shared/knowledge-chunk-config.ts";
import {
  collections,
  defaultEmbeddingModel as model,
} from "../shared/embedding-config.ts";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { identity } from "./knowledge-embedding-service.mjs";
import { selectModel } from "./knowledge-embeddings.mjs";
import { indexRoutes } from "./knowledge-index-routes.mjs";
import { Readable } from "node:stream";

const vector = () => Array(1536).fill(0.125);
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "d23-hybrid-")),
    path = join(dir, "test.sqlite");
  let db, documents, chunks, index;
  const points = new Map(),
    calls = { embedding: 0, put: 0, delete: 0 };
  const controls = {};
  const reads = { collectionExists: 0, collectionInfo: 0, retrieve: 0 };
  // Exercise the actual Qdrant adapter, including its exact physical batch count.
  const client = {
    collectionExists: async () => {
      reads.collectionExists++;
      return { exists: true };
    },
    getCollection: async () => {
      reads.collectionInfo++;
      return {
        config: {
          params: { vectors: { size: 1536, distance: "Cosine" } },
          metadata: {
            embedding_provider: "openai",
            embedding_model: model,
            embedding_dimensions: 1536,
          },
        },
        points_count: points.size,
        status: "green",
      };
    },
    retrieve: async (name, { ids }) => {
      reads.retrieve++;
      await controls.get?.();
      return ids
        .map((id) => points.get(name + "/" + id))
        .filter(Boolean)
        .map((p) => structuredClone(p));
    },
    upsert: async (name, { points: rows }) => {
      calls.put++;
      await controls.put?.();
      for (const row of rows)
        points.set(name + "/" + row.id, structuredClone(row));
      await controls.putAfter?.();
    },
    count: async (name, { filter }) => ({
      count: [...points.entries()].filter(
        ([key, row]) =>
          key.startsWith(name + "/") &&
          filter.must.every(
            (rule) => row.payload[rule.key] === rule.match.value,
          ),
      ).length,
    }),
    delete: async (name, { filter }) => {
      calls.delete++;
      await controls.delete?.();
      for (const id of filter.must.find((rule) => rule.has_id).has_id) {
        const key = name + "/" + id,
          row = points.get(key);
        if (
          row &&
          filter.must
            .filter((rule) => rule.key)
            .every((rule) => row.payload[rule.key] === rule.match.value)
        )
          points.delete(key);
      }
      await controls.deleteAfter?.();
    },
    query: async (name, { filter, limit }) => ({
      points: [...points.entries()]
        .filter(
          ([key, row]) =>
            key.startsWith(name + "/") &&
            filter.must.every((rule) =>
              rule.match.any.includes(row.payload[rule.key]),
            ),
        )
        .slice(0, limit)
        .map(([, row], i) => ({ id: row.id, score: 0.95 - i * 0.001 })),
    }),
  };
  const store = new QdrantVectorStore(client);
  const provider = {
    revision: 0,
    verify: async () => ({ model, dimensions: 1536 }),
    embedOne: async () => ({
      model,
      vectors: [vector()],
      tokens: 1,
      durationMs: 0,
    }),
    async embedBatch(_p, texts) {
      calls.embedding++;
      return {
        model,
        vectors: texts.map(vector),
        tokens: texts.length,
        durationMs: 1,
      };
    },
  };
  function open() {
    db = new DatabaseSync(path);
    documents = createKnowledgeDocuments(db, join(dir, "originals"));
    chunks = createChunkStore(db, documents, undefined, {
      chunkApprovals: true,
    });
    migrateChunkApproval(db);
    index = createIndexService(db, chunks, provider, () => store, {
      enforceChunkApproval: true,
    });
  }
  async function close() {
    await index.close();
    await chunks.close();
    await documents.close();
    db.close();
  }
  open();
  t.after(async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function add(
    name = "synthetic.txt",
    text = "Alpha evidence. Beta evidence. Gamma evidence. Delta evidence. ",
    strategy = "Fixed Size",
  ) {
    let doc = documents.list().find((d) => d.file_name === name)?.document_id;
    if (!doc) {
      doc = documents.add(name, Buffer.from(text)).document_id;
      for (
        let n = 0;
        n < 200 && documents.metadata(doc).processing_status !== "Ready";
        n++
      )
        await delay(2);
    }
    const id = chunks.generate(doc, strategy, {
      ...defaults[strategy],
      size: 22,
      overlap: 0,
    }).batch_id;
    await chunks.idle();
    chunks.approve(id);
    return {
      ...chunks.approvedBatch(id),
      scope: { document_id: doc, batch_id: id, strategy },
    };
  }
  async function start(batch) {
    await index.verify(model);
    const quote = await index.quote(batch.strategy, [batch.batch_id], model);
    const result = index.confirm(quote.ticket);
    await index.idle();
    return result;
  }
  function approval(batch, chunk, state) {
    return createChunkApprovalService(db).update({
      ...batch.scope,
      chunk_id: chunk.chunk_id,
      state,
    });
  }
  async function retrieve(strategy = "Fixed Size") {
    const retrieval = new RetrievalService(index, provider, () => store, {
      approvalEligibility: createApprovalEligibility(db, index),
    });
    return retrieval.retrieve(
      {
        enabled: true,
        question: "Synthetic question",
        strategy,
        topK: 20,
        threshold: null,
      },
      {},
    );
  }
  return {
    path,
    get db() {
      return db;
    },
    get index() {
      return index;
    },
    get chunks() {
      return chunks;
    },
    get documents() {
      return documents;
    },
    points,
    store,
    client,
    provider,
    calls,
    reads,
    controls,
    add,
    start,
    approval,
    retrieve,
    async reopen(mutate) {
      await close();
      if (mutate) {
        const maintenance = new DatabaseSync(path);
        try {
          mutate(maintenance);
        } finally {
          maintenance.close();
        }
      }
      open();
    },
  };
}

const question = {
  enabled: true,
  retrievalMode: "hybrid",
  question: "evidence",
  strategy: "Fixed Size",
  topK: 5,
  vectorTopK: 3,
  lexicalTopK: 3,
  finalTopK: 5,
  threshold: null,
  provider: "openai",
  model: "mock",
};
const candidate = (id, score = 0.8) => ({
  chunk_id: id,
  score,
  document_id: "doc",
  batch_id: "batch",
  text: "evidence " + id,
  chunking_strategy: "Fixed Size",
  file_name: "synthetic.txt",
  page_references: [],
});

test("RRF adds equal one-based contributions, deduplicates per mechanism, preserves raw scores and orders ties by ID", () => {
  const hits = reciprocalRankFusion(
    [candidate("b", 0.9), candidate("a", 0.8), candidate("a", 0.7)],
    [candidate("a", -5), candidate("c", -3), candidate("c", -2)],
  );
  assert.equal(hits.length, 3);
  assert.deepEqual(
    hits.map((c) => c.chunk_id),
    ["a", "b", "c"],
  );
  assert.equal(hits[0].rrf_score, 1 / 62 + 1 / 61);
  assert.equal(hits[0].vector_rank, 2);
  assert.equal(hits[0].lexical_rank, 1);
  assert.equal(hits[0].cosine_similarity, 0.8);
  assert.equal(hits[0].bm25_score, -5);
  assert.equal(hits[1].bm25_score, null);
  assert.equal(hits[2].cosine_similarity, null);
  assert.deepEqual(
    reciprocalRankFusion([candidate("z")], [candidate("a")]).map(
      (c) => c.chunk_id,
    ),
    ["a", "z"],
  );
  assert.deepEqual(reciprocalRankFusion([], []), []);
});

function mockServices(vectorResults = [], lexicalResults = []) {
  const calls = [],
    valid = new Set(
      [...vectorResults, ...lexicalResults].map((c) => c.chunk_id),
    );
  const current = (sources) => sources.filter((c) => valid.has(c.chunk_id));
  const vector = {
    retrieve: async (q, stats) => {
      calls.push(["vector", q]);
      Object.assign(stats, {
        collection: "synthetic",
        embeddingModel: model,
        embeddingCost: 0,
      });
      return vectorResults.slice(0, q.topK);
    },
    filterCurrent: current,
  };
  const lexical = {
    scope: () => {},
    retrieve: async (q) => {
      calls.push(["lexical", q]);
      return lexicalResults.slice(0, q.topK);
    },
    filterCurrent: current,
    approvalEligibility: { dispatch: (_s, _c, _m, invoke) => invoke() },
  };
  let dispatches = 0,
    factories = 0;
  const adapter = {
    dispatchGuardSupported: true,
    context: { assess: async () => ({ tokens: 10, limit: 1000 }) },
    complete: ({ dispatchGuard }) =>
      dispatchGuard(() => {
        dispatches++;
        return Promise.resolve({ text: JSON.stringify({outcome:"answer",answer:"Evidence [S1]",quotations:[{ref:"S1",text:"evidence"}]}) });
      }),
  };
  const rag = new RagService(
    vector,
    async () => {
      factories++;
      return adapter;
    },
    undefined,
    null,
    lexical,
  );
  return {
    vector,
    lexical,
    calls,
    valid,
    adapter,
    rag,
    get dispatches() {
      return dispatches;
    },
    get factories() {
      return factories;
    },
  };
}

test("both searches run with original query/scope and independent Top K; Final Top K keeps the full comparison pool", async () => {
  const f = mockServices(
    [candidate("v1"), candidate("both"), candidate("v3")],
    [candidate("both", -4), candidate("l2", -2), candidate("l3", -1)],
  );
  const r = await f.rag.ask({
    ...question,
    question: "original_query",
    documentIds: ["doc"],
    vectorTopK: 2,
    lexicalTopK: 3,
    finalTopK: 2,
  });
  assert.equal(r.status, 200);
  assert.equal(f.dispatches, 1);
  assert.deepEqual(
    f.calls.map(([, q]) => [q.question, q.documentIds, q.strategy, q.topK]),
    [
      ["original_query", ["doc"], "Fixed Size", 2],
      ["original_query", ["doc"], "Fixed Size", 3],
    ],
  );
  assert.equal(r.body.stats.hybrid.uniqueMergedCount, 4);
  assert.equal(r.body.sources.length, 2);
  assert.equal(r.body.sources[0].chunk_id, "both");
  assert.equal(
    r.body.stats.hybrid.candidates.filter((c) => c.included_in_context).length,
    2,
  );
  assert.equal(
    r.body.stats.hybrid.candidates.filter((c) => !c.selected).length,
    2,
  );
  assert.equal(r.body.warning, null);
  tDiagnostic(r.body.stats.hybrid.candidates);
});
function tDiagnostic(candidates) {
  // Stable synthetic evidence for the implementation report.
  console.log(
    "Synthetic RRF candidates:",
    JSON.stringify(
      candidates.map(
        ({
          chunk_id,
          vector_rank,
          cosine_similarity,
          lexical_rank,
          bm25_score,
          rrf_score,
          final_rank,
          included_in_context,
        }) => ({
          chunk_id,
          vector_rank,
          cosine_similarity,
          lexical_rank,
          bm25_score,
          rrf_score,
          final_rank,
          included_in_context,
        }),
      ),
    ),
  );
}

for (const failed of ["vector", "lexical"]) {
  test(`${failed} failure keeps Hybrid mode, warns visibly, and dispatches exactly one eligible fallback chunk`, async () => {
    const f = mockServices([candidate("v")], [candidate("l", -2)]);
    f[failed].retrieve = async () => {
      throw new RetrievalUnavailable(failed);
    };
    const r = await f.rag.ask(question);
    assert.equal(r.status, 200);
    assert.equal(r.body.sources.length, 1);
    assert.equal(r.body.stats.retrievalMode, "hybrid");
    assert.equal(r.body.stats.hybrid.outcomes[failed].status, "failed");
    assert.match(
      r.body.warning,
      new RegExp(
        failed === "vector"
          ? "Vector Search is unavailable"
          : "Lexical Search is unavailable",
      ),
    );
    assert.equal(r.body.stats.hybrid.degraded, true);
    assert.equal(f.dispatches, 1);
    assert.equal(r.body.insufficient,false);
    assert.equal(r.body.quotationValidation.confirmed.length,1);
  });
  test(`${failed} failure with successful empty search returns insufficient evidence without conversational discovery/dispatch`, async () => {
    const f = mockServices();
    f[failed].retrieve = async () => {
      throw new RetrievalUnavailable(failed);
    };
    const r = await f.rag.ask(question);
    assert.equal(r.status, 200);
    assert.equal(r.body.insufficient, true);
    assert.equal(f.factories, 0);
    assert.equal(f.dispatches, 0);
    assert.equal(
      r.body.stats.hybrid.outcomes[failed === "vector" ? "lexical" : "vector"]
        .status,
      "empty",
    );
    assert(r.body.warning);
  });
}
test("both failures return explicit sanitized retrieval failure without conversational provider access", async () => {
  const f = mockServices();
  for (const key of ["vector", "lexical"])
    f[key].retrieve = async () => {
      throw new RetrievalUnavailable(key);
    };
  const r = await f.rag.ask(question);
  assert.equal(r.status, 503);
  assert.match(r.body.error, /Both retrieval mechanisms failed/);
  assert.equal(r.body.warning, r.body.error);
  assert.equal(f.factories, 0);
  assert.equal(f.dispatches, 0);
});
test("successful empty searches are not failures; one-result searches are never padded", async () => {
  const f = mockServices();
  const r = await f.rag.ask(question);
  assert.equal(r.body.insufficient, true);
  assert.equal(r.body.warning, null);
  assert.equal(r.body.stats.hybrid.outcomes.vector.status, "empty");
  assert.equal(f.factories, 0);
  const g = mockServices([candidate("one")], []);
  const one = await g.rag.ask({ ...question, finalTopK: 20 });
  assert.equal(one.body.sources.length, 1);
  assert.equal(one.body.warning, null);
});
for (const problem of [
  new DocumentProblem("Invalid local input", 400),
  new DocumentProblem("Integrity changed", 409),
  Object.assign(new Error("private SQLite error"), {
    code: "ERR_SQLITE_ERROR",
    errcode: 11,
  }),
]) {
  test(`shared ${problem.status ?? "SQLite"} errors cannot be bypassed by a successful mechanism`, async () => {
    const f = mockServices([candidate("v")], [candidate("l")]);
    f.lexical.retrieve = () => {
      throw problem;
    };
    const r = await f.rag.ask(question);
    assert.equal(r.status, problem.status ?? 503);
    assert.equal(f.factories, 0);
    assert.equal(f.dispatches, 0);
    assert.equal(r.body.warning, null);
    assert(!JSON.stringify(r.body).includes("private SQLite error"));
  });
}
test("invalid Hybrid Top K/scope/query fail before independent requests", async () => {
  for (const key of ["vectorTopK", "lexicalTopK", "finalTopK"]) {
    const f = mockServices();
    await assert.rejects(
      f.rag.ask({ ...question, [key]: 21 }),
      /valid strategy/,
    );
    assert.equal(f.calls.length, 0);
  }
  const f = mockServices();
  f.lexical.scope = () => {
    throw new DocumentProblem("Invalid scope", 400);
  };
  const r = await f.rag.ask(question);
  assert.equal(r.status, 400);
  assert.equal(f.calls.length, 0);
  const g = mockServices();
  const invalid = await g.rag.ask({
    ...question,
    question: Array(65).fill("term").join(" "),
  });
  assert.equal(invalid.status, 400);
  assert.equal(g.calls.length, 0);
});
test("independent searches overlap while the vector operation awaits I/O", async () => {
  const f = mockServices([candidate("v")], [candidate("l")]);
  let release;
  f.vector.retrieve = () =>
    new Promise((resolve) => {
      release = () => resolve([candidate("v")]);
    });
  const pending = f.rag.ask(question);
  await Promise.resolve();
  await Promise.resolve();
  assert(f.calls.some(([key]) => key === "lexical"));
  release();
  assert.equal((await pending).status, 200);
});
test("approval change rebuilds context and promotes the next candidate even when selected count is unchanged", async () => {
  const f = mockServices([candidate("a"), candidate("b")], []);
  let assessments = 0;
  f.adapter.context.assess = async () => {
    if (++assessments === 1) f.valid.delete("a");
    return { tokens: 10, limit: 1000 };
  };
  const r = await f.rag.ask({ ...question, finalTopK: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.sources[0].chunk_id, "b");
  assert.equal(assessments, 2);
  assert.equal(f.dispatches, 1);
});
test("approval change immediately before guarded transport rejects dispatch", async () => {
  const f = mockServices([candidate("a")], []);
  f.adapter.complete = ({ dispatchGuard }) => {
    f.valid.delete("a");
    return dispatchGuard(() => {
      throw Error("must not dispatch");
    });
  };
  const r = await f.rag.ask(question);
  assert.equal(r.status, 409);
  assert.equal(f.dispatches, 0);
  assert.equal(r.body.stats.hybrid.candidates.length, 0);
});

function actualServices(f) {
  const eligibility = createApprovalEligibility(f.db, f.index);
  const vector = new RetrievalService(f.index, f.provider, () => f.store, {
    approvalEligibility: eligibility,
  });
  const lexical = new LexicalRetrievalService(f.db);
  const hybrid = new HybridRetrievalService(vector, lexical);
  return { vector, lexical, hybrid };
}

test("actual services allow approved unindexed documents without calling embeddings or Qdrant", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  const { hybrid } = actualServices(f);
  f.provider.embedOne = () => {
    throw Error("must not embed");
  };
  f.store.collection = () => {
    throw Error("must not connect");
  };
  const stats = {};
  const hits = await hybrid.retrieve(
    { ...question, documentIds: [b.document_id] },
    stats,
  );
  assert(hits.length > 0);
  assert(hits.every((c) => c.vector_rank === null && c.lexical_rank > 0));
  assert.equal(stats.hybrid.outcomes.vector.status, "empty");
  assert.equal(stats.hybrid.degraded, false);
});
test("actual vector failures at Qdrant and embedding boundaries degrade safely; FTS failure uses vector fallback", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const { hybrid } = actualServices(f),
    search = f.store.search.bind(f.store),
    embed = f.provider.embedOne;
  f.store.search = () => {
    throw Object.assign(new Error("mock private network failure"), {
      code: "ECONNRESET",
    });
  };
  let stats = {};
  let hits = await hybrid.retrieve(question, stats);
  assert(hits.length > 0);
  assert.equal(stats.hybrid.outcomes.vector.status, "failed");
  assert(!JSON.stringify(stats).includes("private network"));
  f.store.search = search;
  f.provider.embedOne = () => {
    throw Object.assign(new Error("mock provider failed"), {
      code: "ECONNRESET",
    });
  };
  stats = {};
  hits = await hybrid.retrieve(question, stats);
  assert(hits.length > 0);
  assert.equal(stats.hybrid.outcomes.vector.status, "failed");
  f.provider.embedOne = embed;
  f.db.exec("DROP TABLE kb_chunk_fts");
  stats = {};
  hits = await hybrid.retrieve(question, stats);
  assert(hits.length > 0);
  assert.equal(stats.hybrid.outcomes.lexical.status, "failed");
});
test("actual SQLite eligibility errors never trigger fallback, including failures after vector search", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const { hybrid, vector } = actualServices(f);
  vector.approvalEligibility.validate = () => {
    throw Object.assign(new Error("SQLite corrupt synthetic"), { errcode: 11 });
  };
  await assert.rejects(
    hybrid.retrieve(question, {}),
    /Shared retrieval validation failed/,
  );
});
test("actual Pending, Excluded and stale vector points cannot enter Hybrid context; scope and strategy remain isolated", async (t) => {
  const f = await fixture(t),
    b = await f.add(),
    other = await f.add(
      "other.txt",
      "Other evidence. Separate evidence. Unique evidence. Final evidence. ",
    ),
    structured = await f.add("synthetic.txt", undefined, "Structure-based");
  await f.start(b);
  await f.start(other);
  await f.start(structured);
  f.approval(b, b.chunks[0], "EXCLUDED");
  f.approval(b, b.chunks[1], "PENDING_APPROVAL");
  const { hybrid } = actualServices(f);
  const stats = {};
  const hits = await hybrid.retrieve(
    {
      ...question,
      documentIds: [b.document_id],
      vectorTopK: 20,
      lexicalTopK: 20,
      finalTopK: 20,
    },
    stats,
  );
  assert(hits.length > 0);
  assert(
    hits.every(
      (c) =>
        c.document_id === b.document_id && c.chunking_strategy === "Fixed Size",
    ),
  );
  assert(
    !hits.some((c) =>
      b.chunks.slice(0, 2).some((old) => old.chunk_id === c.chunk_id),
    ),
  );
  assert.equal(
    f.points.size,
    b.chunks.length + other.chunks.length + structured.chunks.length,
  ); // stale physical points retained
  const expected = b.chunks.length - 2;
  assert.equal(hits.length, expected);
});
test("Hybrid guarded dispatch holds the SQLite lock against a concurrent approval writer", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const { hybrid } = actualServices(f),
    stats = {};
  const hits = await hybrid.retrieve(question, stats),
    competitor = new DatabaseSync(f.path);
  t.after(() => competitor.close());
  competitor.exec("PRAGMA busy_timeout=1");
  let sent = 0;
  hybrid.dispatch(hits, stats, () => {
    assert.throws(
      () =>
        competitor
          .prepare(
            "UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?",
          )
          .run(hits[0].chunk_id),
      /locked/,
    );
    sent++;
    return Promise.resolve();
  });
  assert.equal(sent, 1);
});
test("Hybrid pool loses retired chunks after successful regeneration and preserves the pool after failed regeneration", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const { hybrid } = actualServices(f),
    stats = {};
  const hits = await hybrid.retrieve(question, stats);
  assert(hits.length);
  f.db.exec(
    "CREATE TRIGGER synthetic_failure BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'synthetic failure');END",
  );
  f.chunks.generate(b.document_id, b.strategy, {
    ...defaults[b.strategy],
    size: 30,
    overlap: 0,
  });
  await f.chunks.idle();
  assert.equal(hybrid.filterCurrent(hits, stats).length, hits.length);
  f.db.exec("DROP TRIGGER synthetic_failure");
  f.chunks.generate(b.document_id, b.strategy, {
    ...defaults[b.strategy],
    size: 30,
    overlap: 0,
  });
  await f.chunks.idle();
  assert.deepEqual(hybrid.filterCurrent(hits, stats), []);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id) WHERE a.state!='PENDING_APPROVAL'",
      )
      .get().n,
    0,
  );
});
test("Hybrid history persists all candidates/outcomes/settings and snapshots survive document deletion; cosine statistics exclude RRF", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const { vector, lexical } = actualServices(f),
    history = createQueryHistory(f.db);
  const adapter = {
    dispatchGuardSupported: true,
    generationParameters: { maxOutputTokens: 10 },
    context: { assess: async () => ({ tokens: 10, limit: 1000 }) },
    complete: ({ dispatchGuard }) =>
      dispatchGuard(() => Promise.resolve({ text: JSON.stringify({outcome:"answer",answer:"Evidence [S1]",quotations:[{ref:"S1",text:"evidence"}]}) })),
  };
  const rag = new RagService(
    vector,
    async () => adapter,
    undefined,
    history,
    lexical,
  );
  f.store.search = () => {
    throw Object.assign(new Error("mock unavailable"), {
      code: "ECONNREFUSED",
    });
  };
  const result = await rag.ask({ ...question, finalTopK: 1 });
  assert.equal(result.status, 200);
  const record = history.list().items[0];
  assert.equal(record.request.retrievalMode, "hybrid");
  assert.equal(record.request.vectorTopK, 3);
  assert.equal(record.request.lexicalTopK, 3);
  assert.equal(record.request.finalTopK, 1);
  assert.equal(record.result.warning, result.body.warning);
  assert(record.result.stats.hybrid.candidates.length > 1);
  assert.equal(history.overview().modes[0].average_similarity, null);
  const snapshot = JSON.stringify(record.result);
  f.documents.remove(b.document_id);
  assert.equal(JSON.stringify(history.read(record.id).result), snapshot);
  assert.equal(record.result.sources[0].included_in_context, true);
});

test("Hybrid defaults are independent of legacy Top K, and omitted retrieval mode remains Vector Search", async () => {
  const f = mockServices([candidate("v")], [candidate("l")]);
  const r = await f.rag.ask({
    ...question,
    topK: undefined,
    vectorTopK: undefined,
    lexicalTopK: undefined,
    finalTopK: undefined,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.stats.hybrid.vectorTopK, 3);
  assert.equal(r.body.stats.hybrid.lexicalTopK, 3);
  assert.equal(r.body.stats.hybrid.finalTopK, 5);
  const g = mockServices([candidate("v")], []);
  g.vector.checkCurrent = () => {};
  g.adapter.complete = () => Promise.resolve({ text: JSON.stringify({outcome:"answer",answer:"Evidence [S1]",quotations:[{ref:"S1",text:"evidence"}]}) });
  const old = await g.rag.ask({ ...question, retrievalMode: undefined });
  assert.equal(old.body.stats.retrievalMode, "vector");
  assert.deepEqual(
    g.calls.map(([kind]) => kind),
    ["vector"],
  );
});
test("context validation failure never falls back or dispatches a provider request", async () => {
  const f = mockServices([candidate("v")], [candidate("l")]);
  f.adapter.context.assess = async () => ({ tokens: 2000, limit: 10 });
  const r = await f.rag.ask(question);
  assert.equal(r.status, 422);
  assert.equal(f.dispatches, 0);
  assert.equal(r.body.stats.hybrid.degraded, false);
});
test("invalid provider embedding response is an independent vector failure, not a usable vector", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const { hybrid } = actualServices(f);
  // Invalid vectors belong to the external API boundary, not embedOne's internal contract.
  const external = new OpenAIEmbeddingProvider({
    embedOpenAI: async () => ({
      status: 200,
      body: {
        model,
        data: [{ index: 0, embedding: [1] }],
        usage: { prompt_tokens: 1 },
      },
    }),
  });
  f.provider.embedOne = external.embedOne.bind(external);
  const stats = {};
  assert((await hybrid.retrieve(question, stats)).length > 0);
  assert.equal(stats.hybrid.outcomes.vector.status, "failed");
});

test("synthetic technical corpus exercises actual SQLite BM25 plus vector ranking and exposes every fused candidate", async (t) => {
  const f = await fixture(t);
  const b = await f.add(
    "technical.txt",
    "get_user ERR_CACHE-409. cache version v1.2.3. get_user retry works. Garden plants only. ",
  );
  await f.start(b);
  const { hybrid } = actualServices(f),
    stats = {};
  const hits = await hybrid.retrieve(
    { ...question, question: "get_user ERR_CACHE-409", finalTopK: 2 },
    stats,
  );
  assert.equal(stats.hybrid.outcomes.vector.status, "success");
  assert.equal(stats.hybrid.outcomes.lexical.status, "success");
  assert.equal(hits.length, 2);
  assert(stats.hybrid.candidates.length > hits.length);
  assert(
    stats.hybrid.candidates.some(
      (c) => c.vector_rank != null && c.lexical_rank != null,
    ),
  );
  for (const c of stats.hybrid.candidates) {
    assert.equal(
      c.rrf_score,
      (c.vector_rank == null ? 0 : 1 / (60 + c.vector_rank)) +
        (c.lexical_rank == null ? 0 : 1 / (60 + c.lexical_rank)),
    );
  }
  t.diagnostic(
    JSON.stringify(
      stats.hybrid.candidates.map((c) => ({
        chunk:
          "C" +
          (b.chunks.findIndex((original) => original.chunk_id === c.chunk_id) +
            1),
        text: c.text,
        vectorRank: c.vector_rank,
        cosine: c.cosine_similarity,
        lexicalRank: c.lexical_rank,
        bm25: c.bm25_score,
        rrf: c.rrf_score,
        finalRank: c.final_rank,
        selected: c.selected,
      })),
    ),
  );
});

// Exercise the actual retrieval/provider adapters; only external transports are
// mocked. Every database and vector point belongs to this disposable fixture.
async function remediationFixture(t) {
  const f = await fixture(t),
    batch = await f.add();
  await f.start(batch);
  const calls = { embedding: 0, vector: 0, lexical: 0, chat: 0, discovery: 0 };
  const controls = {},
    bodies = [],
    history = createQueryHistory(f.db);
  const provider = new OpenAIEmbeddingProvider({
    embedOpenAI: async () => {
      calls.embedding++;
      if (controls.embedding) return controls.embedding();
      return {
        status: 200,
        body: {
          model,
          data: [{ index: 0, embedding: vector() }],
          usage: { prompt_tokens: 1 },
        },
      };
    },
  });
  const query = f.client.query;
  f.client.query = async (...args) => {
    calls.vector++;
    return controls.query ? controls.query(...args) : query(...args);
  };
  const lexical = new LexicalRetrievalService(f.db),
    retrieve = lexical.retrieve.bind(lexical);
  lexical.retrieve = (...args) => {
    calls.lexical++;
    return retrieve(...args);
  };
  const vectorService = new RetrievalService(
    f.index,
    provider,
    () => (controls.store ? controls.store() : f.store),
    { approvalEligibility: createApprovalEligibility(f.db, f.index) },
  );
  const registry = createProviderRegistry();
  const factory = conversationalAdapter(
    registry,
    async (_id, body, _a, _b, guard) => {
      await controls.prepare?.();
      return guard(() => {
        calls.chat++;
        bodies.push(body);
        return Promise.resolve({
          status: 200,
          body: {
            model: "gpt-5.6-luna",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: JSON.stringify({outcome:"answer",answer:"Evidence [S1]",quotations:[{ref:"S1",text:"evidence"}]}) }],
              },
            ],
            usage: { input_tokens: 7, output_tokens: 2 },
          },
        });
      });
    },
    async () => {
      calls.discovery++;
      throw Error("No remote discovery permitted");
    },
    { guardedTransport: true },
  );
  const rag = new RagService(
    vectorService,
    factory,
    undefined,
    history,
    lexical,
  );
  const q = { ...question, model: "gpt-5.6-luna" };
  return {
    ...f,
    batch,
    calls,
    controls,
    bodies,
    history,
    provider,
    vectorService,
    lexical,
    registry,
    rag,
    q,
  };
}

for (const [name, fault] of [
  [
    "undefined store",
    (f) => {
      f.controls.store = () => undefined;
    },
  ],
  [
    "malformed store contract",
    (f) => {
      f.controls.store = () => ({ collection: 42, search: async () => [] });
    },
  ],
  [
    "malformed embedding contract",
    (f) => {
      f.provider.embedOne = undefined;
    },
  ],
  [
    "malformed embedding transport response",
    (f) => {
      f.controls.embedding = () => ({ status: "200" });
    },
  ],
  [
    "malformed embedding contract despite an unavailable store",
    (f) => {
      f.provider.embedOne = undefined;
      f.controls.store = () => {
        throw Object.assign(new Error("mock outage"), { code: "ECONNREFUSED" });
      };
    },
  ],
  [
    "factory programming exception",
    (f) => {
      f.controls.store = () => {
        throw new ReferenceError("synthetic private programming fault");
      };
    },
  ],
  [
    "Qdrant transport programming exception",
    (f) => {
      f.controls.query = () => {
        throw new TypeError("synthetic private adapter fault");
      };
    },
  ],
  [
    "embedding transport programming exception",
    (f) => {
      f.controls.embedding = () => {
        throw new ReferenceError("synthetic private provider fault");
      };
    },
  ],
]) {
  test(`remediation: ${name} fails closed instead of generating a degraded answer`, async (t) => {
    const f = await remediationFixture(t);
    fault(f);
    const result = await f.rag.ask(f.q);
    assert(result.status >= 400);
    assert.equal(f.calls.chat, 0);
    assert(!result.body.answer);
    assert.equal(result.body.warning ?? null, null);
    assert.equal(result.body.stats.hybrid?.degraded ?? false, false);
    assert(!JSON.stringify(result.body).includes("synthetic private"));
    assert.equal(f.history.list().items[0].status, "failed");
  });
}

for (const [name, fault] of [
  [
    "network connection",
    (f) => {
      f.controls.query = () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("mock connection"), {
            code: "ECONNREFUSED",
          }),
        });
      };
    },
  ],
  [
    "SDK timeout",
    (f) => {
      f.controls.query = () => {
        throw new QdrantClientTimeoutError("mock timeout");
      };
    },
  ],
  [
    "embedding timeout",
    (f) => {
      f.controls.embedding = () => {
        throw new DOMException("mock timeout", "TimeoutError");
      };
    },
  ],
  [
    "embedding authentication",
    (f) => {
      f.controls.embedding = () => ({ status: 401, body: {} });
    },
  ],
  [
    "embedding protocol",
    (f) => {
      f.controls.embedding = () => ({ status: 200, body: { model, data: [] } });
    },
  ],
  [
    "Qdrant protocol",
    (f) => {
      f.controls.query = () => ({ unexpected: "response" });
    },
  ],
  [
    "missing derived collection",
    (f) => {
      f.client.collectionExists = async () => ({ exists: false });
    },
  ],
]) {
  test(`remediation: recognized ${name} failure degrades and persists its independent outcome`, async (t) => {
    const f = await remediationFixture(t);
    fault(f);
    const result = await f.rag.ask(f.q);
    assert.equal(result.status, 200);
    assert.equal(f.calls.chat, 1);
    assert(result.body.sources.length > 0);
    assert.equal(result.body.stats.retrievalMode, "hybrid");
    assert.equal(result.body.stats.hybrid.outcomes.vector.status, "failed");
    assert.match(result.body.warning, /Vector Search is unavailable/);
    const saved = f.history.list().items[0];
    assert.equal(saved.result.warning, result.body.warning);
    assert.equal(saved.request.retrievalMode, "hybrid");
    assert.equal(saved.result.stats.hybrid.degraded, true);
  });
}
test("remediation: actual SDK HTTP authentication failure remains recoverable without a real connection", async (t) => {
  const f = await remediationFixture(t),
    original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ status: { error: "synthetic denial" } }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  try {
    const client = new QdrantClient({
      url: "http://127.0.0.1:1",
      checkCompatibility: false,
    });
    f.controls.store = () => new QdrantVectorStore(client);
    const result = await f.rag.ask(f.q);
    assert.equal(result.status, 200);
    assert.equal(f.calls.chat, 1);
    assert.equal(result.body.stats.hybrid.outcomes.vector.status, "failed");
    assert(result.body.warning);
  } finally {
    globalThis.fetch = original;
  }
});

test("remediation: unrecognized failures with HTTP-like statuses and shared SQLite errors cannot degrade", async (t) => {
  const f = await remediationFixture(t);
  for (const error of [
    new DocumentProblem("Synthetic local invariant", 503),
    Object.assign(new Error("private sqlite"), {
      code: "ERR_SQLITE_ERROR",
      errcode: 11,
    }),
    Object.assign(new Error("not an HTTP response"), { status: 503 }),
  ]) {
    f.controls.query = () => {
      throw error;
    };
    const result = await f.rag.ask(f.q);
    assert(result.status >= 400);
    assert.equal(f.calls.chat, 0);
    assert.equal(result.body.warning, null);
    assert(!JSON.stringify(result.body).includes("private sqlite"));
  }
});
test("remediation: shared integrity failure never permits a degraded answer", async (t) => {
  const f = await remediationFixture(t);
  f.vectorService.approvalEligibility.validate = () => {
    throw new DocumentProblem("Synthetic shared integrity failure", 409);
  };
  const result = await f.rag.ask(f.q);
  assert.equal(result.status, 409);
  assert.equal(f.calls.chat, 0);
  assert.equal(result.body.warning, null);
});

for (const settings of [
  { provider: "unsupported" },
  { model: "unsupported-model" },
  { model: "" },
]) {
  test(`remediation: invalid conversational settings ${JSON.stringify(settings)} prevent every retrieval request`, async (t) => {
    const f = await remediationFixture(t),
      result = await f.rag.ask({ ...f.q, ...settings });
    assert.equal(result.status, 400);
    assert.deepEqual(f.calls, {
      embedding: 0,
      vector: 0,
      lexical: 0,
      chat: 0,
      discovery: 0,
    });
  });
}
test("remediation: unavailable conversational context configuration is rejected before retrieval", async (t) => {
  const f = await remediationFixture(t);
  f.q.model = "synthetic-unbudgeted-model";
  f.registry.modelOptionsFor = () => [f.q.model];
  const result = await f.rag.ask(f.q);
  assert.equal(result.status, 422);
  assert.match(result.body.error, /Context limits are unavailable/);
  assert.deepEqual(f.calls, {
    embedding: 0,
    vector: 0,
    lexical: 0,
    chat: 0,
    discovery: 0,
  });
});
test("remediation: valid empty Hybrid context remains lazy and performs no conversational dispatch", async (t) => {
  const f = await remediationFixture(t);
  f.controls.query = () => ({ points: [] });
  const result = await f.rag.ask({ ...f.q, question: "uniquenonmatchingterm" });
  assert.equal(result.status, 200);
  assert.equal(result.body.insufficient, true);
  assert.equal(f.calls.chat, 0);
  assert.equal(f.calls.discovery, 0);
});
test("remediation: asynchronous real conversational preparation cannot bypass final approval checks", async (t) => {
  const f = await remediationFixture(t);
  f.controls.prepare = async () => {
    await Promise.resolve();
    for (const c of f.batch.chunks) f.approval(f.batch, c, "EXCLUDED");
  };
  const result = await f.rag.ask(f.q);
  assert(result.status >= 400);
  assert.equal(f.calls.chat, 0);
  assert(!result.body.answer);
  assert(
    result.body.stats.hybrid.candidates.every((c) => !Object.hasOwn(c, "ref")),
  );
});
test("remediation: RRF citation diagnostics match dispatched snapshots and omit references outside Final Top K", async (t) => {
  const f = await remediationFixture(t),
    result = await f.rag.ask({
      ...f.q,
      question: "Gamma",
      vectorTopK: 3,
      finalTopK: 2,
    });
  assert.equal(result.status, 200);
  const body = f.bodies[0],
    content = body.input.flatMap((message) =>
      Array.isArray(message.content)
        ? message.content.map((c) => c.text)
        : [message.content],
    );
  const dispatched = JSON.parse(
    content.find(
      (text) => typeof text === "string" && text.startsWith('{"question":'),
    ),
  ).sources;
  const record = f.history.list().items[0],
    sources = record.result.sources,
    candidates = record.result.stats.hybrid.candidates;
  assert.equal(candidates[0].vector_rank, 2); // lexical evidence promotes the second vector hit
  assert.equal(candidates[0].lexical_rank, 1);
  assert.equal(candidates[0].cosine_similarity, 0.949);
  assert.equal(candidates[0].rrf_score, 1 / 62 + 1 / 61);
  assert.equal(sources.length, 2);
  assert(candidates.length > sources.length);
  for (const candidate of [
    ...candidates,
    ...record.result.stats.rawCandidates,
  ]) {
    const canonical = sources.find((s) => s.chunk_id === candidate.chunk_id);
    if (candidate.included_in_context) {
      assert.equal(candidate.ref, canonical.ref);
      assert.equal(
        dispatched.find((s) => s.ref === candidate.ref).text,
        candidate.text,
      );
    } else assert(!Object.hasOwn(candidate, "ref"));
  }
  for (const source of sources)
    assert.equal(
      dispatched.find((s) => s.ref === source.ref).text,
      source.text,
    );
  const snapshot = JSON.stringify(record.result);
  f.documents.remove(f.batch.document_id);
  assert.equal(JSON.stringify(f.history.read(record.id).result), snapshot);
});

function externalEmbedding(f, respond) {
  // The production response decoder is used, with an entirely synthetic store
  // and injected HTTP transport. No Keychain or real provider access occurs.
  f.provider.transport = createCredentialRoutes(
    { read: async () => "synthetic-test-value" },
    async () => {
      f.calls.embedding++;
      return respond();
    },
  );
}
function assertBoundaryOutcome(
  f,
  result,
  {
    status,
    dispatches,
    degraded = false,
    vector = "failed",
    lexical = "success",
    both = false,
  },
) {
  assert.equal(result.status, status);
  assert.equal(f.calls.chat, dispatches);
  assert.equal(result.body.stats.retrievalMode, "hybrid");
  const hybrid = result.body.stats.hybrid;
  assert.equal(hybrid.outcomes.vector.status, vector);
  assert.equal(hybrid.outcomes.lexical.status, lexical);
  assert.equal(hybrid.degraded, degraded);
  if (degraded) {
    assert.match(result.body.warning, /Vector Search is unavailable/);
    assert(result.body.sources.length > 0);
  } else if (both)
    assert.match(result.body.warning, /Both retrieval mechanisms failed/);
  else assert.equal(result.body.warning ?? null, null);
  if (!dispatches)
    assert(!result.body.answer || result.body.insufficient === true);
  else if(status===200) {
    assert.equal(result.body.insufficient,false);
    assert.equal(result.body.quotationValidation.confirmed.length,1);
  }
  const saved = f.history.list().items[0];
  assert.equal(saved.request.retrievalMode, "hybrid");
  assert.deepEqual(saved.result.stats.hybrid, hybrid);
  assert.equal(saved.result.warning, result.body.warning ?? null);
  assert.equal(saved.status, result.body.error ? "failed" : "completed");
  assert(!JSON.stringify(result.body).includes("synthetic-private"));
  return hybrid;
}

test("boundary: A empty internal embedOne result fails closed", async (t) => {
  const f = await remediationFixture(t);
  f.provider.embedOne = async () => ({});
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 502,
    dispatches: 0,
  });
});
test("boundary: B null external embedding item permits lexical fallback", async (t) => {
  const f = await remediationFixture(t);
  externalEmbedding(
    f,
    () =>
      new Response(JSON.stringify({ model, data: [null] }), { status: 200 }),
  );
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 200,
    dispatches: 1,
    degraded: true,
  });
});
test("boundary: C invalid external JSON permits lexical fallback", async (t) => {
  const f = await remediationFixture(t);
  externalEmbedding(
    f,
    () => new Response("synthetic-private invalid JSON", { status: 200 }),
  );
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 200,
    dispatches: 1,
    degraded: true,
  });
});
test("boundary: D empty external collection information permits lexical fallback", async (t) => {
  const f = await remediationFixture(t);
  f.client.getCollection = async () => ({});
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 200,
    dispatches: 1,
    degraded: true,
  });
});
test("boundary: D installed Qdrant SDK empty collection information permits lexical fallback", async (t) => {
  const f = await remediationFixture(t),
    original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert(String(url).startsWith("http://127.0.0.1:1/collections/"));
    const result = String(url).endsWith("/exists") ? { exists: true } : {};
    return new Response(JSON.stringify({ result, status: "ok", time: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    f.controls.store = () =>
      new QdrantVectorStore(
        new QdrantClient({
          url: "http://127.0.0.1:1",
          checkCompatibility: false,
        }),
      );
    assertBoundaryOutcome(f, await f.rag.ask(f.q), {
      status: 200,
      dispatches: 1,
      degraded: true,
    });
  } finally {
    globalThis.fetch = original;
  }
});

const internalResult = () => ({
  model,
  vectors: [vector()],
  tokens: 1,
  durationMs: 0,
});
for (const [name, malformed] of [
  ["null", () => null],
  ["array", () => []],
  ["missing vectors", () => ({ model, tokens: 1, durationMs: 0 })],
  ["missing model", () => ({ vectors: [vector()], tokens: 1, durationMs: 0 })],
  ["wrong model", () => ({ ...internalResult(), model: "wrong" })],
  ["empty vectors", () => ({ ...internalResult(), vectors: [] })],
  ["null vector", () => ({ ...internalResult(), vectors: [null] })],
  ["wrong dimensions", () => ({ ...internalResult(), vectors: [[1]] })],
  [
    "missing tokens",
    () => {
      const r = internalResult();
      delete r.tokens;
      return r;
    },
  ],
  ["invalid tokens", () => ({ ...internalResult(), tokens: "1" })],
  [
    "missing duration",
    () => {
      const r = internalResult();
      delete r.durationMs;
      return r;
    },
  ],
  ["invalid duration", () => ({ ...internalResult(), durationMs: NaN })],
]) {
  test(`boundary: internal result ${name} cannot trigger fallback`, async (t) => {
    const f = await remediationFixture(t);
    f.provider.embedOne = async () => malformed();
    assertBoundaryOutcome(f, await f.rag.ask(f.q), {
      status: 502,
      dispatches: 0,
    });
  });
}
for (const [name, fault] of [
  [
    "internal SyntaxError",
    (f) => {
      f.provider.embedOne = async () => {
        throw new SyntaxError("synthetic-private internal fault");
      };
    },
  ],
  [
    "transport SyntaxError outside JSON decoding",
    (f) => {
      f.controls.embedding = () => {
        throw new SyntaxError("synthetic-private transport fault");
      };
    },
  ],
  [
    "missing method",
    (f) => {
      f.provider.embedOne = undefined;
    },
  ],
]) {
  test(`boundary: ${name} fails without conversational dispatch`, async (t) => {
    const f = await remediationFixture(t);
    fault(f);
    assertBoundaryOutcome(f, await f.rag.ask(f.q), {
      status:
        name === "transport SyntaxError outside JSON decoding" ? 502 : 503,
      dispatches: 0,
    });
  });
}
for (const code of ["ECONNRESET", "ECONNREFUSED"]) {
  test(`boundary: external ${code} permits lexical fallback`, async (t) => {
    const f = await remediationFixture(t);
    externalEmbedding(f, () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("mock socket failure"), { code }),
      });
    });
    assertBoundaryOutcome(f, await f.rag.ask(f.q), {
      status: 200,
      dispatches: 1,
      degraded: true,
    });
  });
}
test("boundary: external request timeout permits lexical fallback", async (t) => {
  const f = await remediationFixture(t);
  externalEmbedding(f, () => {
    throw new DOMException("mock timeout", "TimeoutError");
  });
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 200,
    dispatches: 1,
    degraded: true,
  });
});
test("boundary: shared SQLite failure cannot permit fallback", async (t) => {
  const f = await remediationFixture(t);
  f.db.exec("DROP TABLE knowledge_chunk_approval");
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 503,
    dispatches: 0,
    lexical: "failed",
  });
});
test("boundary: successful empty searches are not service failures", async (t) => {
  const f = await remediationFixture(t);
  f.controls.query = () => ({ points: [] });
  const result = await f.rag.ask({
    ...f.q,
    question: "syntheticunmatchedword",
  });
  assertBoundaryOutcome(f, result, {
    status: 200,
    dispatches: 0,
    vector: "empty",
    lexical: "empty",
  });
  assert.equal(result.body.insufficient, true);
});
test("boundary: both external retrieval mechanisms failing prevents dispatch", async (t) => {
  const f = await remediationFixture(t);
  f.db.exec("DROP TABLE kb_chunk_fts");
  externalEmbedding(f, () => {
    throw Object.assign(new Error("mock socket"), { code: "ECONNRESET" });
  });
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 503,
    dispatches: 0,
    lexical: "failed",
    both: true,
  });
});
test("boundary: no approved context prevents conversational dispatch", async (t) => {
  const f = await remediationFixture(t);
  for (const c of f.batch.chunks) f.approval(f.batch, c, "EXCLUDED");
  const result = await f.rag.ask(f.q);
  assertBoundaryOutcome(f, result, {
    status: 200,
    dispatches: 0,
    vector: "empty",
    lexical: "empty",
  });
  assert.equal(result.body.insufficient, true);
});

for (const [name, body] of [
  ["null envelope", () => null],
  ["array envelope", () => []],
  ["missing item fields", () => ({ model, data: [{}] })],
  ["array item", () => ({ model, data: [[]] })],
  ["null embedding", () => ({ model, data: [{ index: 0, embedding: null }] })],
  [
    "wrong item index type",
    () => ({ model, data: [{ index: "0", embedding: vector() }] }),
  ],
]) {
  test(`boundary: external embedding ${name} is a recognized protocol failure`, async (t) => {
    const f = await remediationFixture(t);
    externalEmbedding(
      f,
      () => new Response(JSON.stringify(body()), { status: 200 }),
    );
    assertBoundaryOutcome(f, await f.rag.ask(f.q), {
      status: 200,
      dispatches: 1,
      degraded: true,
    });
  });
}
for (const info of [
  null,
  [],
  { config: null },
  { config: { params: null } },
  { config: { params: { vectors: null } } },
]) {
  test(`boundary: external collection envelope ${JSON.stringify(info)} is rejected safely`, async (t) => {
    const f = await remediationFixture(t);
    f.client.getCollection = async () => info;
    assertBoundaryOutcome(f, await f.rag.ask(f.q), {
      status: 200,
      dispatches: 1,
      degraded: true,
    });
  });
}
test("boundary: non-JSON-decoding response exception fails closed", async (t) => {
  const f = await remediationFixture(t);
  externalEmbedding(f, () => ({
    status: 200,
    ok: true,
    json: async () => {
      throw new TypeError("synthetic-private decoder implementation fault");
    },
  }));
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 502,
    dispatches: 0,
  });
});
test("boundary: missing external authentication remains independently recoverable", async (t) => {
  const f = await remediationFixture(t);
  externalEmbedding(
    f,
    () => new Response("synthetic-private remote error", { status: 401 }),
  );
  assertBoundaryOutcome(f, await f.rag.ask(f.q), {
    status: 200,
    dispatches: 1,
    degraded: true,
  });
});

test("sparse-vector: indexed validation rejects unassigned coordinates", () => {
  for (const index of [0, 767, 1535]) {
    const embedding = vector();
    delete embedding[index];
    assert.equal(embedding.length, 1536);
    assert.equal(Object.hasOwn(embedding, index), false);
    assert.equal(vectorValid(embedding, 1536), false);
  }
});

test("sparse-vector: internal sparse embedding fails before SDK serialization or query dispatch", async (t) => {
  const f = await remediationFixture(t),
    original = globalThis.fetch;
  const embedding = vector();
  delete embedding[767];
  assert.equal(JSON.parse(JSON.stringify(embedding))[767], null);
  f.provider.embedOne = async () => ({
    model,
    vectors: [embedding],
    tokens: 1,
    durationMs: 0,
  });
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    assert(String(url).startsWith("http://127.0.0.1:1/collections/"));
    if (path.endsWith("/points/query")) {
      f.calls.vector++;
      const body = JSON.parse(init.body);
      assert.equal(body.query[767], null);
      return Response.json(
        { status: { error: "synthetic invalid coordinate" } },
        { status: 400 },
      );
    }
    const result = path.endsWith("/exists")
      ? { exists: true }
      : {
          config: {
            params: { vectors: { size: 1536, distance: "Cosine" } },
            metadata: {
              embedding_provider: "openai",
              embedding_model: model,
              embedding_dimensions: 1536,
            },
          },
          status: "green",
          points_count: f.batch.chunks.length,
        };
    return Response.json({ result, status: "ok", time: 0 });
  };
  try {
    f.controls.store = () =>
      new QdrantVectorStore(
        new QdrantClient({
          url: "http://127.0.0.1:1",
          checkCompatibility: false,
        }),
      );
    const result = await f.rag.ask(f.q);
    t.diagnostic(
      JSON.stringify({
        status: result.status,
        vectorQueries: f.calls.vector,
        conversationalDispatches: f.calls.chat,
        degraded: result.body.stats.hybrid.degraded,
        warning: result.body.warning ?? null,
        historyStatus: f.history.list().items[0].status,
      }),
    );
    assertBoundaryOutcome(f, result, { status: 502, dispatches: 0 });
    assert.equal(f.calls.vector, 0);
    assert.equal(f.history.list().items[0].status, "failed");
  } finally {
    globalThis.fetch = original;
  }
});

for (const [name, make, valid] of [
  ["dense", () => vector(), true],
  [
    "undefined coordinate",
    () => {
      const v = vector();
      v[767] = undefined;
      return v;
    },
    false,
  ],
  [
    "null coordinate",
    () => {
      const v = vector();
      v[767] = null;
      return v;
    },
    false,
  ],
  [
    "NaN coordinate",
    () => {
      const v = vector();
      v[767] = NaN;
      return v;
    },
    false,
  ],
  [
    "Infinity coordinate",
    () => {
      const v = vector();
      v[767] = Infinity;
      return v;
    },
    false,
  ],
  ["incorrect dimensions", () => vector().slice(1), false],
  ["zero vector", () => Array(1536).fill(0), false],
  ["null vector", () => null, false],
]) {
  test(`sparse-vector: ${name} preserves validation and internal failure semantics`, async (t) => {
    const f = await remediationFixture(t),
      embedding = make();
    assert.equal(vectorValid(embedding, 1536), valid);
    f.provider.embedOne = async () => ({
      model,
      vectors: [embedding],
      tokens: 1,
      durationMs: 0,
    });
    const result = await f.rag.ask(f.q);
    assertBoundaryOutcome(f, result, {
      status: valid ? 200 : 502,
      dispatches: valid ? 1 : 0,
      vector: valid ? "success" : "failed",
    });
    assert.equal(f.calls.vector, valid ? 1 : 0);
  });
}
