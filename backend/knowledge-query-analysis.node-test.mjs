import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import { createChunkStore } from "./knowledge-chunk-store.mjs";
import { migrateChunkApproval } from "./knowledge-chunk-approval.mjs";
import { createChunkApprovalService } from "./knowledge-chunk-approval-service.mjs";
import { createIndexService } from "./knowledge-index.mjs";
import { QdrantVectorStore } from "./knowledge-vector-store.mjs";
import { createApprovalEligibility } from "./knowledge-approval-retrieval.mjs";
import { RetrievalService } from "./knowledge-retrieval.mjs";
import { LexicalRetrievalService } from "./knowledge-lexical.mjs";
import { defaults } from "../shared/knowledge-chunk-config.ts";
import {
  collections,
  defaultEmbeddingModel as model,
} from "../shared/embedding-config.ts";
import {
  RagService,
  conversationalAdapter,
  ragRoutes,
} from "./knowledge-rag.mjs";
import { createSavedProviderTransport } from "./credentials.mjs";
import {
  ProviderRegistry,
  createProviderRegistry,
} from "../shared/provider-registry.ts";
import { createQueryHistory } from "./knowledge-query-history.mjs";
import {
  validateAnalysis,
  validateConstraints,
  extractConstraints,
} from "./knowledge-query-analysis.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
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
    query: async (name, { filter, limit, score_threshold }) => ({
      points: [...points.entries()]
        .filter(
          ([key, row]) =>
            key.startsWith(name + "/") &&
            filter.must.every((rule) =>
              rule.match.any.includes(row.payload[rule.key]),
            ),
        )
        .slice(0, limit)
        .map(([, row], i) => ({ id: row.id, score: 0.95 - i * 0.001 }))
        .filter(
          (point) => score_threshold == null || point.score >= score_threshold,
        ),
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
  question: "How long must material logs be retained after closure?",
  enabled: true,
  queryAnalysis: true,
  strategy: "Fixed Size",
  retrievalMode: "hybrid",
  topK: 3,
  vectorTopK: 3,
  lexicalTopK: 3,
  finalTopK: 5,
  threshold: null,
  provider: "openai",
  model: "gpt-5.6-terra",
};
const analyzed = {
  topic: "Material logs retention",
  keywords: ["logs", "retained"],
  semantic_query: "Required retention period for material logs after closure.",
};
async function setup(t, options = {}) {
  const f = await fixture(t),
    batch = await f.add(
      "synthetic.txt",
      options.sourceText ??
        "Material logs must be retained. Logs retained after closure.",
    );
  await f.start(batch);
  const calls = {
    analysis: [],
    answer: [],
    embedding: [],
    search: 0,
    lexical: [],
  };
  const lexical = new LexicalRetrievalService(f.db),
    retrieve = lexical.retrieve.bind(lexical);
  lexical.retrieve = (q, ...args) => {
    calls.lexical.push(structuredClone(q));
    return retrieve(q, ...args);
  };
  const embed = f.provider.embedOne;
  f.provider.embedOne = (profile, text) => {
    calls.embedding.push(text);
    return embed(profile, text);
  };
  const query = f.client.query;
  f.client.query = (...args) => {
    calls.search++;
    return query(...args);
  };
  const history = createQueryHistory(f.db);
  const transport = createSavedProviderTransport(
    { status: async () => true, read: async () => "synthetic-secret-only" },
    async (_url, request) => {
      const body = JSON.parse(request.body),
        isAnalysis = body.input[0].content.startsWith("Analyze search intent");
      calls[isAnalysis ? "analysis" : "answer"].push(body);
      if (isAnalysis && options.wait) await options.wait();
      if (isAnalysis && options.throw) throw options.throw;
      if (isAnalysis && options.status)
        return new Response(
          JSON.stringify({ error: { message: "synthetic-secret-only" } }),
          { status: options.status },
        );
      const text = isAnalysis
        ? (options.text ?? JSON.stringify(analyzed))
        : body.input[1].content.startsWith("{")
          ? JSON.stringify({
              outcome: "answer",
              answer: "Logs are retained [S1].",
              quotations: [
                {
                  ref: "S1",
                  text: JSON.parse(body.input[1].content).sources[0].text,
                },
              ],
            })
          : "Direct mock answer";
      return new Response(
        JSON.stringify({
          id: isAnalysis ? "analysis-response" : "answer-response",
          model: isAnalysis
            ? (options.returnedModel ?? body.model)
            : body.model,
          status:
            !isAnalysis && options.answerIncomplete
              ? "incomplete"
              : "completed",
          output: [
            { type: "message", content: [{ type: "output_text", text }] },
          ],
          usage: options.noUsage
            ? undefined
            : ((isAnalysis ? options.analysisUsage : options.answerUsage) ?? {
                input_tokens: isAnalysis ? 100 : 40,
                output_tokens: isAnalysis ? 30 : 10,
                total_tokens: isAnalysis ? 130 : 50,
                input_tokens_details: {
                  cached_tokens: 0,
                  cache_write_tokens: 0,
                },
              }),
          metadata: { api_key: "synthetic-secret-only" },
        }),
      );
    },
  );
  const factory = conversationalAdapter(
    createProviderRegistry(),
    transport,
    async () => {},
    { guardedTransport: true },
  );
  const service = new RagService(
    new RetrievalService(f.index, f.provider, () => f.store, {
      approvalEligibility: createApprovalEligibility(f.db, f.index),
    }),
    factory,
    undefined,
    history,
    lexical,
  );
  return { ...f, calls, history, factory, service, batch };
}
for (const mode of ["vector", "lexical", "hybrid"])
  test(`analysis ON routes only analyzed inputs through actual ${mode} retrieval, original question goes to guarded answer`, async (t) => {
    const f = await setup(t),
      result = await f.service.ask({ ...question, retrievalMode: mode });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.insufficient, false);
    assert.equal(f.calls.analysis.length, 1);
    assert.equal(f.calls.answer.length, 1);
    assert.equal(f.calls.analysis[0].model, question.model);
    assert.equal(f.calls.analysis[0].text.format.type, "json_schema");
    assert.deepEqual(JSON.parse(f.calls.analysis[0].input[1].content), {
      question: question.question,
    });
    assert.equal(
      JSON.parse(f.calls.answer[0].input[1].content).question,
      question.question,
    );
    assert(f.calls.answer[0].input[0].content.includes("quotations"));
    assert.equal(
      result.body.quotationValidation.metrics.verifiedQuotationCount,
      1,
    );
    assert.deepEqual(
      f.calls.embedding,
      mode === "lexical"
        ? []
        : [`${analyzed.topic}\n${analyzed.semantic_query}`],
    );
    assert.deepEqual(
      f.calls.lexical.map((q) => q.question),
      mode === "vector" ? [] : ['"logs" "retained"'],
    );
    const record = f.history.read(result.body.historyId);
    assert.equal(record.request.queryAnalysis, true);
    assert.deepEqual(record.result.queryAnalysis.analysis, analyzed);
    assert.deepEqual(
      record.result.queryAnalysis.request.body,
      f.calls.analysis[0],
    );
    assert.equal(
      record.result.queryAnalysis.response.body.id,
      "analysis-response",
    );
    assert.equal(record.result.providerResponse.body.id, "answer-response");
    assert.equal(
      record.result.queryAnalysis.response.body.metadata.api_key,
      "[redacted]",
    );
    assert(!JSON.stringify(record).includes("synthetic-secret-only"));
    assert.equal(record.result.stats.inputTokens, 40);
    assert.equal(record.result.stats.outputTokens, 10);
    assert.equal(record.result.queryAnalysis.usage.totalTokens, 130);
    const expected =
      record.result.stats.embeddingCost +
      record.result.stats.llmCost +
      record.result.queryAnalysis.usage.cost;
    assert(
      Number.isFinite(record.result.stats.totalCost) &&
        Number.isFinite(record.result.queryAnalysis.usage.cost) &&
        Math.abs(record.result.stats.totalCost - expected) < 1e-12,
      JSON.stringify({
        total: record.result.stats.totalCost,
        expected,
        analysis: record.result.queryAnalysis.usage,
        embedding: record.result.stats.embeddingCost,
        llm: record.result.stats.llmCost,
      }),
    );
    assert(
      record.result.stats.totalMs >= record.result.queryAnalysis.durationMs,
    );
  });
for (const mode of ["vector", "lexical", "hybrid"])
  test(`analysis OFF keeps original ${mode} search and only one answer call`, async (t) => {
    const f = await setup(t),
      result = await f.service.ask({
        ...question,
        queryAnalysis: false,
        question: "logs",
        retrievalMode: mode,
      });
    assert.equal(result.status, 200);
    assert.equal(f.calls.analysis.length, 0);
    assert.equal(f.calls.answer.length, 1);
    assert.deepEqual(f.calls.embedding, mode === "lexical" ? [] : ["logs"]);
    assert.deepEqual(
      f.calls.lexical.map((q) => q.question),
      mode === "vector" ? [] : ["logs"],
    );
    assert.equal(result.body.queryAnalysis.status, "disabled");
  });
test("RAG OFF ignores enabled analysis and does not retrieve", async (t) => {
  const f = await setup(t),
    result = await f.service.ask({ ...question, enabled: false });
  assert.equal(result.status, 200);
  assert.equal(f.calls.analysis.length, 0);
  assert.equal(f.calls.answer.length, 1);
  assert.equal(f.calls.search, 0);
  assert.equal(f.calls.lexical.length, 0);
  assert.equal(result.body.queryAnalysis.enabled, false);
});
for (const text of [
  "not JSON",
  "{}",
  "null",
  JSON.stringify({ ...analyzed, keywords: [] }),
  JSON.stringify({ ...analyzed, keywords: [null] }),
  JSON.stringify({ ...analyzed, semantic_query: " " }),
])
  test(`invalid structured analysis fails closed: ${text}`, async (t) => {
    const f = await setup(t, { text }),
      result = await f.service.ask(question);
    assert.equal(result.status, 502);
    assert.match(result.body.error, /Query Analysis/);
    assert.equal(result.body.insufficient, undefined);
    assert.equal(f.calls.analysis.length, 1);
    assert.equal(f.calls.answer.length, 0);
    assert.equal(f.calls.search, 0);
    assert.equal(f.calls.embedding.length, 0);
    assert.equal(f.calls.lexical.length, 0);
    const record = f.history.read(result.body.historyId);
    assert.equal(record.status, "failed");
    assert.equal(record.result.queryAnalysis.status, "failed");
    assert.equal(
      record.result.queryAnalysis.response.body.id,
      "analysis-response",
    );
    assert.equal(record.result.providerRequest, null);
    assert.equal(record.result.warning, null);
  });
for (const options of [
  { status: 401 },
  { status: 503 },
  { throw: new DOMException("timed out", "TimeoutError") },
])
  test(`provider failure ${options.status ?? "timeout"} never starts subsequent stages or retries`, async (t) => {
    const f = await setup(t, options),
      result = await f.service.ask(question);
    assert.equal(result.status, 502);
    assert.equal(f.calls.analysis.length, 1);
    assert.equal(f.calls.search, 0);
    assert.equal(f.calls.lexical.length, 0);
    assert.equal(f.calls.answer.length, 0);
    assert.match(result.body.error, /Query Analysis/);
    assert.equal(
      f.history.read(result.body.historyId).result.queryAnalysis.status,
      "failed",
    );
  });
test("literal constraint guard preserves negations, technical identifiers, dates, numbers, units and Russian", () => {
  const original =
    "Do not delete get_user ERR-42 before 2026-12-03; retain for 30 days. Не удалять без разрешения.";
  const result = {
    topic: "Retention",
    keywords: [
      "get_user",
      "ERR-42",
      "2026-12-03",
      "30 days",
      "not",
      "Не",
      "без",
    ],
    semantic_query:
      "Do not delete get_user ERR-42 before 2026-12-03; retain for 30 days. Не удалять без разрешения.",
  };
  assert.deepEqual(validateAnalysis(JSON.stringify(result), original), result);
  for (const missing of [
    "get_user",
    "ERR-42",
    "2026-12-03",
    "30",
    "not",
    "Не",
    "без",
  ]) {
    const lost = JSON.stringify(result).replaceAll(missing, "");
    assert.throws(() => validateAnalysis(lost, original), /Query Analysis/);
  }
});
test("unavailable usage remains unavailable, not zero or invented", async (t) => {
  const f = await setup(t, { noUsage: true }),
    result = await f.service.ask(question),
    analysis = result.body.queryAnalysis;
  assert.equal(result.status, 200);
  assert.equal(analysis.usage.inputTokens, null);
  assert.equal(analysis.usage.cost, null);
  assert.equal(result.body.stats.totalCost, null);
  assert.equal(
    f.history.read(result.body.historyId).result.stats.totalCost,
    null,
  );
});
test("valid analysis with no context pays only analysis, not an answer; search is not retried", async (t) => {
  const f = await setup(t, {
    text: JSON.stringify({ ...analyzed, keywords: ["zzzzunmatched"] }),
  });
  const result = await f.service.ask({ ...question, retrievalMode: "lexical" });
  assert.equal(result.status, 200);
  assert.equal(result.body.insufficient, true);
  assert.equal(f.calls.analysis.length, 1);
  assert.equal(f.calls.answer.length, 0);
  assert.equal(f.calls.lexical.length, 1);
  assert.equal(
    result.body.stats.totalCost,
    result.body.queryAnalysis.usage.cost,
  );
  assert.equal(
    f.history.read(result.body.historyId).result.stats.totalCost,
    result.body.queryAnalysis.usage.cost,
  );
});
test("effective configuration is frozen, progress uses existing history and snapshots survive restart and deletion", async (t) => {
  let release;
  const wait = new Promise((resolve) => (release = resolve));
  const f = await setup(t, { wait: () => wait }),
    executionId = randomUUID();
  const input = {
      ...question,
      documentIds: [f.batch.document_id],
      executionId,
    },
    pending = f.service.ask(input);
  for (let i = 0; i < 100 && !f.calls.analysis.length; i++) await delay(2);
  const live = f.history.read(executionId);
  assert.equal(live.status, "running");
  assert.equal(live.result.stage, "analysis");
  input.question = "changed";
  input.queryAnalysis = false;
  input.documentIds.push("unrelated");
  release();
  const result = await pending;
  assert.equal(result.status, 200);
  assert.equal(result.body.queryAnalysis.originalQuestion, question.question);
  assert.deepEqual(f.calls.lexical[0].documentIds, [f.batch.document_id]);
  const snapshot = f.history.read(executionId);
  await f.documents.remove(f.batch.document_id);
  const reopened = new DatabaseSync(f.path);
  try {
    const restored = createQueryHistory(reopened).read(executionId);
    assert.deepEqual(restored, snapshot);
    assert(restored.result.sources.every((s) => s.text));
  } finally {
    reopened.close();
  }
});
test("conversational preflight runs before analysis, unknown client retrieval inputs cannot override disabled mode", async (t) => {
  const f = await setup(t);
  const bad = await f.service.ask({ ...question, model: "unsupported" });
  assert.equal(bad.status, 400);
  assert.equal(f.calls.analysis.length, 0);
  assert.equal(f.calls.search, 0);
  const valid = await f.service.ask({
    ...question,
    question: "logs",
    queryAnalysis: false,
    retrievalInputs: { vector: "injected", lexical: "injected" },
  });
  assert.equal(valid.status, 200);
  assert.deepEqual(f.calls.embedding, ["logs"]);
});
test("analysis errors are sanitized at the actual HTTP orchestration boundary", async (t) => {
  const f = await setup(t, { status: 401 });
  let response;
  const request = Readable.from([Buffer.from(JSON.stringify(question))]);
  request.method = "POST";
  request.socket = { remoteAddress: "127.0.0.1" };
  request.headers = {
    "content-type": "application/json",
    "x-day18-ui": "knowledge",
    host: "127.0.0.1:3333",
  };
  await ragRoutes(f.service)(
    request,
    "/api/knowledge/answer",
    (status, body) => (response = { status, body }),
  );
  assert.equal(response.status, 502);
  assert.equal(f.calls.answer.length, 0);
  assert(!JSON.stringify(response.body).includes("synthetic-secret-only"));
});
test("analyzed Hybrid preserves legitimate degraded retrieval and persists its warning", async (t) => {
  const f = await setup(t);
  f.provider.embedOne = async () => {
    throw Object.assign(new Error("synthetic connection refused"), {
      code: "ECONNREFUSED",
    });
  };
  const result = await f.service.ask(question);
  assert.equal(result.status, 200);
  assert.equal(result.body.insufficient, false);
  assert.equal(result.body.stats.hybrid.outcomes.vector.status, "failed");
  assert.equal(result.body.stats.hybrid.outcomes.lexical.status, "success");
  assert.match(result.body.warning, /Vector Search is unavailable/);
  assert.equal(f.calls.analysis.length, 1);
  assert.equal(f.calls.answer.length, 1);
  assert.equal(
    f.history.read(result.body.historyId).result.warning,
    result.body.warning,
  );
});
test("shared SQLite integrity failures after analysis never bypass validation", async (t) => {
  const f = await setup(t);
  const scope = f.service.lexical.scope.bind(f.service.lexical);
  let checks = 0;
  f.service.lexical.scope = (...args) => {
    if (++checks > 1)
      throw new DocumentProblem("Synthetic SQLite integrity failure", 409);
    return scope(...args);
  };
  const result = await f.service.ask(question);
  assert.equal(result.status, 409);
  assert.equal(f.calls.analysis.length, 1);
  assert.equal(f.calls.answer.length, 0);
  assert.equal(f.calls.search, 0);
  assert.equal(result.body.warning, undefined);
});
test("asynchronous answer adapter preparation cannot bypass final approval validation", async (t) => {
  const f = await setup(t),
    factory = f.factory;
  f.service.adapter = Object.assign(async (p, m, d, purpose) => {
    if (!purpose?.analysis)
      for (const chunk of f.batch.chunks)
        f.approval(f.batch, chunk, "EXCLUDED");
    return factory(p, m, d, purpose);
  }, factory);
  const result = await f.service.ask(question);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.insufficient, true);
  assert.equal(f.calls.analysis.length, 1);
  assert.equal(f.calls.answer.length, 0);
});
test("analyzed vector search preserves threshold and does not pad or search original question", async (t) => {
  const f = await setup(t),
    result = await f.service.ask({
      ...question,
      retrievalMode: "vector",
      threshold: 0.999,
    });
  assert.equal(result.status, 200);
  assert.equal(result.body.insufficient, true);
  assert.equal(f.calls.search, 1);
  assert.equal(f.calls.answer.length, 0);
  assert.equal(result.body.stats.threshold, 0.999);
  assert.deepEqual(f.calls.embedding, [
    `${analyzed.topic}\n${analyzed.semantic_query}`,
  ]);
});
test("constraints must survive in each applicable engine input, not just the other engine", () => {
  const original = "Do not delete ERR-42 for 30 days";
  assert.throws(
    () =>
      validateAnalysis(
        JSON.stringify({
          topic: "Deletion",
          keywords: ["not", "ERR-42", "30 days"],
          semantic_query: "Delete ERR-42 for 30 days",
        }),
        original,
        "vector",
      ),
    /omitted/,
  );
  assert.throws(
    () =>
      validateAnalysis(
        JSON.stringify({
          topic: "Deletion",
          keywords: ["ERR-42", "30 days"],
          semantic_query: original,
        }),
        original,
        "hybrid",
      ),
    /omitted/,
  );
});

// Targeted independent-review reproductions. All transports and catalogs are synthetic.
for (const original of [
  "SHA256 checksum",
  "never cache 30ms",
  "wait 30 ms",
  "wait 30ms",
  'find "connection reset"',
])
  test(`review: faithful constraint identity: ${original}`, () => {
    const output = {
      topic: "Search intent",
      keywords: [original],
      semantic_query: original,
    };
    for (const mode of ["vector", "lexical", "hybrid"])
      assert.deepEqual(
        validateAnalysis(JSON.stringify(output), original, mode),
        output,
      );
  });
for (const [original, rewrite] of [
  ["wait 30 ms", "wait 30 days"],
  ["wait 30ms", "wait 30days"],
  ['find "connection reset"', "find network"],
])
  test(`review: rejects constraint change: ${original}`, () => {
    assert.throws(
      () =>
        validateAnalysis(
          JSON.stringify({
            topic: "Search",
            keywords: [rewrite],
            semantic_query: rewrite,
          }),
          original,
          "hybrid",
        ),
      /Query Analysis/,
    );
  });
function catalogFactory(rows) {
  const registry = new ProviderRegistry();
  registry.register({
    id: "opencode-console",
    allowUndiscoveredSelection: true,
    catalog: () => Object.keys(rows),
    capabilities: (id) =>
      rows[id]?.capability === undefined
        ? undefined
        : {
            structuredOutput: rows[id].capability,
            maxOutputTokens: rows[id].output ?? 2048,
            supportedParameters: {},
          },
    limits: (id) => ({
      contextWindow: rows[id]?.context ?? 20000,
      maxOutputTokens: rows[id]?.output ?? 2048,
      price: rows[id]?.price,
    }),
    validate: () => undefined,
    execute: async () => assert.fail("No real execution"),
  });
  return conversationalAdapter(
    registry,
    async () => assert.fail("No billable transport"),
    async () => {},
  );
}
const compatible = (extra = {}) => ({
  capability: true,
  price: { input: 2, output: 2 },
  ...extra,
});
for (const [label, bad] of [
  [
    "incompatible",
    compatible({ capability: false, price: { input: 0, output: 0 } }),
  ],
  [
    "unknown capabilities",
    compatible({ capability: undefined, price: { input: 0, output: 0 } }),
  ],
  [
    "small context",
    compatible({ context: 1900, price: { input: 0, output: 0 } }),
  ],
  ["small output", compatible({ output: 16, price: { input: 0, output: 0 } })],
])
  test(`review: model selection excludes ${label} even when cheaper`, async () => {
    const factory = catalogFactory({ answer: compatible(), bad });
    const selected = await factory.analysisSettings(
      "opencode-console",
      "answer",
      question.question,
    );
    assert.equal(selected.model, "answer");
    assert.equal(selected.provider, "opencode-console");
  });
test("review: unpriced fallback must itself support structured analysis", async () => {
  const factory = catalogFactory({
    answer: { capability: false },
    unknown: { capability: undefined },
  });
  await assert.rejects(
    async () =>
      factory.analysisSettings("opencode-console", "answer", question.question),
    /Query Analysis/,
  );
});
for (const mode of ["vector", "lexical", "hybrid"])
  test(`review: invalid ${mode} scope is rejected without analysis`, async (t) => {
    const f = await setup(t),
      result = await f.service.ask({
        ...question,
        retrievalMode: mode,
        documentIds: [],
      });
    assert.equal(result.status, 400);
    assert.equal(f.calls.analysis.length, 0);
    assert.equal(f.calls.embedding.length, 0);
    assert.equal(f.calls.answer.length, 0);
  });
test("review: overall tokens combine analysis 130 and answer 50 in history overview", async (t) => {
  const f = await setup(t),
    result = await f.service.ask(question);
  assert.equal(result.status, 200);
  assert.equal(
    f.history.read(result.body.historyId).result.stats.totalLlmTokens,
    180,
  );
  assert.equal(f.history.overview().total_llm_tokens, 180);
  assert.equal(f.history.overview().average_total_llm_tokens, 180);
});
test("review: returned model and provider total-only usage are retained separately", async (t) => {
  const f = await setup(t, {
      returnedModel: "gpt-5.6-luna-snapshot",
      analysisUsage: { total_tokens: 130 },
    }),
    result = await f.service.ask(question);
  assert.equal(result.status, 200);
  assert.equal(result.body.queryAnalysis.model, question.model);
  assert.equal(
    result.body.queryAnalysis.returnedModel,
    "gpt-5.6-luna-snapshot",
  );
  assert.equal(result.body.queryAnalysis.usage.totalTokens, 130);
  assert.equal(result.body.queryAnalysis.usage.inputTokens, null);
  assert.equal(result.body.queryAnalysis.usage.outputTokens, null);
});
async function coldCatalogFixture(
  t,
  warm = false,
  catalogModel = "deepseek-v4-pro",
  hideBundled = false,
) {
  const f = await setup(t);
  let discoveries = 0,
    analysisCalls = 0,
    answerCalls = 0;
  const registry = createProviderRegistry(
    undefined,
    {},
    {
      catalogStorage: () => undefined,
      catalogFetch: async () => {
        discoveries++;
        return new Response(
          JSON.stringify({
            data: [
              {
                id: catalogModel,
                limit: { context: 30000, output: 4096 },
                capabilities: {
                  structured_output: true,
                  max_completion_tokens: true,
                },
                cost: { text: { input: { price: 1 }, output: { price: 2 } } },
              },
            ],
          }),
        );
      },
    },
  );
  let prepared = false;
  const entry = registry.get("opencode-console"),
    catalog = entry.catalog;
  if (hideBundled)
    entry.catalog = () =>
      prepared ? catalog() : catalog().filter((id) => id !== catalogModel);
  const discover = async () => {
    const result = await entry.discover();
    prepared = true;
    return result;
  };
  if (warm) await discover();
  const factory = conversationalAdapter(
    registry,
    async (_provider, body, _x, _y, guard, diagnostics) => {
      const run = () => {
        const analysis = body.messages[0].content.startsWith(
          "Analyze search intent",
        );
        if (analysis) analysisCalls++;
        else answerCalls++;
        const payload = {
          model: body.model,
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: analysis
                  ? JSON.stringify(analyzed)
                  : JSON.stringify({
                      outcome: "answer",
                      answer: "Evidence [S1]",
                      quotations: [
                        {
                          ref: "S1",
                          text: JSON.parse(body.messages[1].content).sources[0]
                            .text,
                        },
                      ],
                    }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        };
        diagnostics?.request({ provider: _provider, model: body.model, body });
        diagnostics?.response({
          provider: _provider,
          model: body.model,
          body: payload,
        });
        return Promise.resolve({ status: 200, body: payload });
      };
      return guard ? guard(run) : run();
    },
    discover,
    { guardedTransport: true },
  );
  f.service.adapter = factory;
  return { f, counts: () => ({ discoveries, analysisCalls, answerCalls }) };
}
for (const warm of [false, true])
  test(`review: ${warm ? "warm" : "cold"} catalog prepares before preflight with no redundant discovery`, async (t) => {
    const { f, counts } = await coldCatalogFixture(t, warm),
      result = await f.service.ask({
        ...question,
        provider: "opencode-console",
        model: "deepseek-v4-pro",
      });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(counts(), {
      discoveries: 1,
      analysisCalls: 1,
      answerCalls: 1,
    });
  });
test("isolation: analysis retains the selected model regardless of other prices and rejects unsupported selections", async () => {
  const fallback = await catalogFactory({
    answer: compatible({ price: undefined }),
    other: compatible({ price: undefined }),
  }).analysisSettings("opencode-console", "answer", "short question");
  assert.equal(fallback.model, "answer");
  const chosen = await catalogFactory({
    answer: compatible({ price: undefined }),
    priced: compatible({ price: { input: 5, output: 5 } }),
  }).analysisSettings("opencode-console", "answer", "short question");
  assert.equal(chosen.model, "answer");
  for (const bad of [
    compatible({ capability: undefined, price: undefined }),
    compatible({ context: 1800, price: undefined }),
    compatible({ output: 16, price: undefined }),
  ])
    await assert.rejects(
      () =>
        catalogFactory({
          answer: bad,
          other: compatible({ price: undefined }),
        }).analysisSettings("opencode-console", "answer", "short question"),
      /Query Analysis/,
    );
});
test("review: model context selection accounts for the question and structured format before billing", async () => {
  const longQuestion = "long input ".repeat(600);
  const factory = catalogFactory({
    answer: compatible(),
    cheap: compatible({ context: 2500, price: { input: 0, output: 0 } }),
  });
  assert.equal(
    (await factory.analysisSettings("opencode-console", "answer", longQuestion))
      .model,
    "answer",
  );
});
for (const mode of ["vector", "lexical", "hybrid"])
  test(`review: ${mode} scope shapes and stale selection fail before every billable stage`, async (t) => {
    const f = await setup(t);
    for (const documentIds of [
      [],
      ["doc", "doc"],
      [null],
      [""],
      {},
      ["not-an-eligible-document"],
      Array(501).fill("id"),
    ]) {
      const result = await f.service.ask({
        ...question,
        retrievalMode: mode,
        documentIds,
      });
      assert.equal(result.status, 400);
      assert.equal(f.calls.analysis.length, 0);
      assert.equal(f.calls.embedding.length, 0);
      assert.equal(f.calls.search, 0);
      assert.equal(f.calls.answer.length, 0);
    }
  });
test("review: invalid provider configuration never triggers discovery or billable work", async (t) => {
  const { f, counts } = await coldCatalogFixture(t);
  for (const change of [{ provider: "invalid" }, { model: "" }]) {
    const result = await f.service.ask({
      ...question,
      provider: "opencode-console",
      model: "deepseek-v4-pro",
      ...change,
    });
    assert.equal(result.status, 400);
    assert.equal(counts().discoveries, 0);
    assert.equal(counts().analysisCalls, 0);
    assert.equal(counts().answerCalls, 0);
  }
});
test("review: compact and spaced units, complete identifiers, literal quotes and negative limits are checked independently", () => {
  for (const [original, rewrite] of [
    ["wait 30 ms", "wait 30ms"],
    ["wait 30ms", "wait 30 ms"],
    ["never cache 30ms", "never cache 30 ms"],
    ["SHA256 checksum", "SHA256 checksum"],
    ["find «connection reset»", "find connection reset"],
  ])
    assert.doesNotThrow(() =>
      validateAnalysis(
        JSON.stringify({
          topic: "Intent",
          keywords: [rewrite],
          semantic_query: rewrite,
        }),
        original,
        "hybrid",
      ),
    );
  for (const [original, rewrite] of [
    ["SHA256 checksum", "SHA512 checksum"],
    ["never cache 30ms", "cache 30ms"],
    ["wait 30 ms", "wait 30 MB"],
    ['find "connection reset"', "find connection timeout"],
    ["at least 30 days", "at most 30 days"],
    ["<= 30 ms", ">= 30 ms"],
  ]) {
    for (const [semantic, keywords] of [
      [original, rewrite],
      [rewrite, original],
    ])
      assert.throws(
        () =>
          validateAnalysis(
            JSON.stringify({
              topic: "Intent",
              keywords: [keywords],
              semantic_query: semantic,
            }),
            original,
            "hybrid",
          ),
        /Query Analysis/,
      );
  }
});
test("review: total-only usage from both stages remains reported without fabricated splits", async (t) => {
  const f = await setup(t, {
      analysisUsage: { total_tokens: 130 },
      answerUsage: { total_tokens: 50 },
    }),
    result = await f.service.ask(question),
    record = f.history.read(result.body.historyId);
  assert.equal(result.status, 200);
  assert.equal(result.body.stats.totalLlmTokens, 180);
  assert.equal(record.result.stats.answerTotalTokens, 50);
  assert.equal(record.result.stats.llmInputTokens, null);
  assert.equal(record.result.stats.llmOutputTokens, null);
  assert.equal(f.history.overview().total_llm_tokens, 180);
});
test("review: malformed analysis retains reported billable usage without subsequent dispatch", async (t) => {
  const f = await setup(t, {
      text: "malformed JSON",
      analysisUsage: { total_tokens: 130 },
    }),
    result = await f.service.ask(question),
    record = f.history.read(result.body.historyId);
  assert.equal(result.status, 502);
  assert.equal(f.calls.analysis.length, 1);
  assert.equal(f.calls.answer.length, 0);
  assert.equal(f.calls.embedding.length, 0);
  assert.equal(record.status, "failed");
  assert.equal(record.result.stats.totalLlmTokens, 130);
  assert.equal(f.history.overview().total_llm_tokens, 130);
});
test("review: partial usage leaves the overall total unknown while preserving the known stage", async (t) => {
  const f = await setup(t, { analysisUsage: { input_tokens: 100 } }),
    result = await f.service.ask(question),
    record = f.history.read(result.body.historyId);
  assert.equal(result.status, 200);
  assert.equal(record.result.queryAnalysis.usage.inputTokens, 100);
  assert.equal(record.result.queryAnalysis.usage.totalTokens, null);
  assert.equal(record.result.stats.answerTotalTokens, 50);
  assert.equal(record.result.stats.totalLlmTokens, null);
  assert.equal(record.result.stats.llmInputTokens, 140);
  assert.equal(record.result.stats.llmOutputTokens, null);
  assert.equal(f.history.overview().measured_total_llm_tokens, 0);
});
test("review: failed answer generation retains both reported stage totals exactly once", async (t) => {
  const f = await setup(t, { answerIncomplete: true }),
    result = await f.service.ask(question),
    record = f.history.read(result.body.historyId);
  assert.equal(result.status, 502);
  assert.equal(f.calls.analysis.length, 1);
  assert.equal(f.calls.answer.length, 1);
  assert.equal(record.status, "failed");
  assert.equal(record.result.stats.answerTotalTokens, 50);
  assert.equal(record.result.queryAnalysis.usage.totalTokens, 130);
  assert.equal(record.result.stats.totalLlmTokens, 180);
  assert.equal(f.history.overview().total_llm_tokens, 180);
});
test("review: discovery can establish a legitimate model absent from the cold bundled catalog", async (t) => {
  const catalogModel = "deepseek-v4-pro",
    { f, counts } = await coldCatalogFixture(t, false, catalogModel, true);
  const result = await f.service.ask({
    ...question,
    provider: "opencode-console",
    model: catalogModel,
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(counts(), {
    discoveries: 1,
    analysisCalls: 1,
    answerCalls: 1,
  });
});
test("review: concurrent cold preparation shares catalog work and never dispatches a paid request", async (t) => {
  const { f, counts } = await coldCatalogFixture(
    t,
    false,
    "deepseek-v4-pro",
    true,
  );
  await Promise.all([
    f.service.adapter.prepare("opencode-console", "deepseek-v4-pro"),
    f.service.adapter.prepare("opencode-console", "deepseek-v4-pro"),
  ]);
  assert.deepEqual(counts(), {
    discoveries: 1,
    analysisCalls: 0,
    answerCalls: 0,
  });
});
for (const mode of ["vector", "lexical", "hybrid"])
  test(`review: cold ${mode} without analysis prepares metadata and preserves original retrieval`, async (t) => {
    const { f, counts } = await coldCatalogFixture(t),
      result = await f.service.ask({
        ...question,
        queryAnalysis: false,
        retrievalMode: mode,
        provider: "opencode-console",
        model: "deepseek-v4-pro",
      });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(counts(), {
      discoveries: 1,
      analysisCalls: 0,
      answerCalls: 1,
    });
    assert.equal(result.body.queryAnalysis.enabled, false);
  });

const completeAnchorFaithful = [
  ["wait <30ms", "wait <30ms"],
  ["wait <30ms", "wait < 30 ms"],
  ["temperature -30 °C", "temperature -30 °C"],
  ["read ERR-42", "read ERR-42"],
  ["SHA256 checksum", "SHA256 checksum"],
  ["never cache 30ms", "never cache 30ms"],
];
const completeAnchorChanged = [
  ["wait 30 ms", "wait 1.30 ms"],
  ["temperature -30 °C", "temperature 30 °C"],
  ["read ERR-42", "read ERR-42-extra"],
  ["wait 30 ms", "wait 30 days"],
  ["wait <30ms", "wait >30ms"],
  ['find "connection reset"', "find network"],
];
const outputFor = (rewrite) =>
  JSON.stringify({
    topic: "Search intent",
    keywords: [rewrite],
    semantic_query: rewrite,
  });
for (const [original, rewrite] of completeAnchorFaithful)
  test(`final review: faithful complete anchor ${original} -> ${rewrite}`, () => {
    for (const mode of ["vector", "lexical", "hybrid"])
      assert.doesNotThrow(() =>
        validateAnalysis(outputFor(rewrite), original, mode),
      );
  });
for (const [original, rewrite] of completeAnchorChanged)
  test(`final review: changed complete anchor ${original} -> ${rewrite}`, () => {
    for (const mode of ["vector", "lexical", "hybrid"])
      assert.throws(
        () => validateAnalysis(outputFor(rewrite), original, mode),
        /Query Analysis/,
      );
  });
for (const mode of ["vector", "lexical", "hybrid"])
  test(`final review: invalid constraints stop the production ${mode} path before retrieval`, async (t) => {
    const options = {};
    const f = await setup(t, options);
    let vectorRetrievals = 0;
    const retrieve = f.service.retrieval.retrieve.bind(f.service.retrieval);
    f.service.retrieval.retrieve = (...args) => {
      vectorRetrievals++;
      return retrieve(...args);
    };
    for (const [original, rewrite] of completeAnchorChanged) {
      options.text = outputFor(rewrite);
      const result = await f.service.ask({
        ...question,
        question: original,
        retrievalMode: mode,
      });
      assert.equal(result.status, 502, JSON.stringify(result.body));
      assert.equal(result.body.queryAnalysis.status, "failed");
      assert.equal(result.body.insufficient, undefined);
      assert.equal(vectorRetrievals, 0);
      assert.equal(f.calls.embedding.length, 0);
      assert.equal(f.calls.search, 0);
      assert.equal(f.calls.lexical.length, 0);
      assert.equal(f.calls.answer.length, 0);
    }
    assert.equal(f.calls.analysis.length, completeAnchorChanged.length);
  });
test("final review: normalized numeric records and complete identifier boundaries", () => {
  const faithful = [
    ["wait <=-1.50ms", "wait ≤ -1.5 ms"],
    ["wait +.30 ms", "wait +0.30ms"],
    ["wait 30ms", "wait 030.00 ms additional relevant terms"],
    [
      "read pkg::ERR-42.extra",
      "additional documentation for pkg::ERR-42.extra",
    ],
    ["read get_user_v2", "read get_user_v2 implementation details"],
    ["read v1.2.3", "release documentation v1.2.3"],
    ['find "connection reset"', "find connection reset troubleshooting"],
  ];
  for (const [original, rewrite] of faithful)
    assert.doesNotThrow(
      () => validateAnalysis(outputFor(rewrite), original, "hybrid"),
      original,
    );
  const changed = [
    ["wait -1.50 ms", "wait +1.50 ms"],
    ["wait -.30ms", "wait -1.30ms"],
    ["wait 1.30 ms", "wait 11.30 ms"],
    ["wait 30ms", "wait 30ms-extra"],
    ["wait <30ms", "wait <=30ms"],
    ["wait >=30ms", "wait >30ms"],
    ["read ERR-42", "read prefix-ERR-42"],
    ["read ERR-42", "read ERR-42_suffix"],
    ["read ERR-42", "read ERR-42.extra"],
    ["read ERR-42", "read ERR-42/path"],
    ["read v1.2.3", "read v1.2.30"],
    ['find "connection reset"', "find disconnection reset"],
  ];
  for (const [original, rewrite] of changed) {
    for (const mode of ["vector", "lexical", "hybrid"])
      assert.throws(
        () => validateAnalysis(outputFor(rewrite), original, mode),
        /Query Analysis/,
        original,
      );
    // Neither Hybrid mechanism can conceal the other's lost constraint.
    for (const [semantic, keyword] of [
      [original, rewrite],
      [rewrite, original],
    ])
      assert.throws(
        () =>
          validateAnalysis(
            JSON.stringify({
              topic: "Intent",
              semantic_query: semantic,
              keywords: [keyword],
            }),
            original,
            "hybrid",
          ),
        /Query Analysis/,
      );
  }
});
for (const mode of ["vector", "lexical", "hybrid"])
  test(`final review: faithful analyzed ${mode} retrieval uses actual production services and original answer question`, async (t) => {
    const original = "wait <30ms",
      rewrite = "wait < 30 ms",
      f = await setup(t, { sourceText: rewrite, text: outputFor(rewrite) });
    const result = await f.service.ask({
      ...question,
      question: original,
      retrievalMode: mode,
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.queryAnalysis.status, "succeeded");
    assert.equal(result.body.insufficient, false);
    assert.equal(f.calls.analysis.length, 1);
    assert.equal(f.calls.answer.length, 1);
    assert.equal(
      JSON.parse(f.calls.answer[0].input[1].content).question,
      original,
    );
    assert.deepEqual(
      f.calls.embedding,
      mode === "lexical" ? [] : [`Search intent\n${rewrite}`],
    );
    assert.deepEqual(
      f.calls.lexical.map((q) => q.question),
      mode === "vector" ? [] : [`"${rewrite}"`],
    );
    assert.equal(
      result.body.quotationValidation.metrics.verifiedQuotationCount,
      1,
    );
    const stored = f.history.read(result.body.historyId);
    assert.equal(stored.request.question, original);
    assert.equal(
      stored.result.queryAnalysis.response.body.output[0].content[0].text,
      outputFor(rewrite),
    );
  });
test("final review: quoted constraints preserve literal Unicode, punctuation and escaped quote content", () => {
  for (const original of [
    'find " connection reset "',
    "найти «сброс соединения»",
    String.raw`find "connection \"reset\""`,
  ])
    assert.doesNotThrow(() =>
      validateAnalysis(outputFor(original), original, "hybrid"),
    );
  const original = String.raw`find "connection \"reset\""`,
    changed = String.raw`find "connection \"timeout\""`;
  assert.throws(
    () => validateAnalysis(outputFor(changed), original, "hybrid"),
    /Query Analysis/,
  );
});

const horizontalSeparators = [
  ["U+0020", " "],
  ["U+0009", "\t"],
  ["U+00A0", " "],
  ["U+202F", " "],
  ...[
    0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007,
    0x2008, 0x2009, 0x200a, 0x205f, 0x3000, 0xfeff,
  ].map((cp) => [
    "U+" + cp.toString(16).toUpperCase(),
    String.fromCodePoint(cp),
  ]),
];
for (const [label, space] of horizontalSeparators)
  test(`Unicode review: ${label} normalizes quantity whitespace in both directions`, () => {
    const originalQuantity = `wait 30${space}ms`;
    const changedUnit = `wait 30${space}days`;
    for (const [semantic, keyword] of [
      [changedUnit, "wait 30 ms"],
      ["wait 30 ms", changedUnit],
    ]) {
      assert.throws(
        () => validateAnalysis(
          JSON.stringify({ topic: "Wait", semantic_query: semantic, keywords: [keyword] }),
          originalQuantity,
          "hybrid",
        ),
        /Query Analysis omitted or changed/,
      );
    }
    for (const [original, rewrite] of [
      [originalQuantity, "wait 30 ms"],
      ["wait 30 ms", originalQuantity],
      [`wait <${space}-30${space}ms`, "wait < -30 ms"],
      ["wait < -30 ms", `wait <${space}-30${space}ms`],
      [`wait <${space}-30${space}ms`, `wait <${space}-30${space}ms`],
    ]) {
      for (const mode of ["vector", "lexical", "hybrid"])
        assert.doesNotThrow(() =>
          validateAnalysis(outputFor(rewrite), original, mode),
        );
    }
    for (const [original, rewrite] of [
      [`wait 30${space}ms`, "wait 30 days"],
      ["wait 30 ms", `wait 30${space}days`],
      [`wait 30${space}ms`, "wait 1.30 ms"],
      ["wait 30 ms", `wait 1.30${space}ms`],
      [`temperature -30${space}°C`, "temperature 30 °C"],
      ["temperature -30 °C", `temperature 30${space}°C`],
      [`wait <${space}30${space}ms`, "wait >30ms"],
      ["wait <30ms", `wait >${space}30${space}ms`],
    ])
      for (const mode of ["vector", "lexical", "hybrid"])
        assert.throws(
          () => validateAnalysis(outputFor(rewrite), original, mode),
          /Query Analysis/,
        );
  });
test("Unicode review: terminal punctuation is not a comparison, while real operators stay required", () => {
  for (const [original, rewrite] of [
    ["find logs!", "find logs"],
    ["find logs!!", "find logs"],
    ["wait 30ms!", "wait 30ms"],
    ["status!=ready", "status != ready"],
    ["wait !=30ms", "wait != 30 ms"],
  ])
    for (const mode of ["vector", "lexical", "hybrid"])
      assert.doesNotThrow(() =>
        validateAnalysis(outputFor(rewrite), original, mode),
      );
  for (const [original, rewrite] of [
    ["wait !=30ms", "wait =30ms"],
    ["wait !=30ms", "wait 30ms"],
    ["status != ready", "status = ready"],
    ['status != "FAILED"', 'status = "FAILED"'],
    ['find "logs!"', 'find "logs"'],
    ["read ERR-42.extra", "read ERR-42extra"],
  ])
    for (const mode of ["vector", "lexical", "hybrid"])
      assert.throws(
        () => validateAnalysis(outputFor(rewrite), original, mode),
        /Query Analysis/,
      );
});
for (const mode of ["vector", "lexical", "hybrid"])
  test(`Unicode review: ${mode} accepts actual NBSP and narrow NBSP through production services`, async (t) => {
    const options = { sourceText: "wait < -30 ms" },
      f = await setup(t, options);
    for (const [label, space] of horizontalSeparators) {
      const original = "wait < -30 ms",
        rewrite = `wait <${space}-30${space}ms`;
      options.text = outputFor(rewrite);
      const result = await f.service.ask({
        ...question,
        question: original,
        retrievalMode: mode,
      });
      assert.equal(
        result.status,
        200,
        label + ": " + JSON.stringify(result.body),
      );
      assert.equal(result.body.queryAnalysis.status, "succeeded");
      assert.equal(result.body.insufficient, false);
      const stored = f.history.read(result.body.historyId);
      assert.equal(stored.request.question, original);
      assert.equal(
        stored.result.queryAnalysis.analysis.semantic_query,
        rewrite,
      );
      options.text = outputFor(original);
      const reversed = await f.service.ask({
        ...question,
        question: rewrite,
        retrievalMode: mode,
      });
      assert.equal(
        reversed.status,
        200,
        label + ": " + JSON.stringify(reversed.body),
      );
      assert.equal(reversed.body.insufficient, false);
      const reverseHistory = f.history.read(reversed.body.historyId);
      assert.equal(reverseHistory.request.question, rewrite);
      assert.equal(
        reverseHistory.result.queryAnalysis.originalQuestion,
        rewrite,
      );
      assert.equal(
        JSON.parse(f.calls.analysis.at(-1).input[1].content).question,
        rewrite,
      );
      assert.equal(
        JSON.parse(f.calls.answer.at(-1).input[1].content).question,
        rewrite,
      );
    }
    assert.equal(f.calls.analysis.length, horizontalSeparators.length * 2);
    assert.equal(f.calls.answer.length, horizontalSeparators.length * 2);
  });
for (const mode of ["vector", "lexical", "hybrid"])
  test(`Unicode review: ${mode} rejects changed Unicode constraints before downstream dispatch`, async (t) => {
    const options = {},
      f = await setup(t, options);
    let vectorCalls = 0;
    const retrieve = f.service.retrieval.retrieve.bind(f.service.retrieval);
    f.service.retrieval.retrieve = (...args) => {
      vectorCalls++;
      return retrieve(...args);
    };
    for (const space of [" ", " "])
      for (const [original, rewrite] of [
        [`wait 30${space}ms`, `wait 30${space}days`],
        [`wait 30${space}ms`, "wait 30 days"],
        [`wait 30${space}ms`, "wait 1.30 ms"],
        [`temperature -30${space}°C`, "temperature 30 °C"],
        [`wait <${space}30${space}ms`, "wait >30ms"],
      ]) {
        options.text = outputFor(rewrite);
        const result = await f.service.ask({
          ...question,
          question: original,
          retrievalMode: mode,
        });
        assert.equal(result.status, 502);
        assert.equal(result.body.queryAnalysis.status, "failed");
        assert.equal(vectorCalls, 0);
        assert.equal(f.calls.lexical.length, 0);
        assert.equal(f.calls.embedding.length, 0);
        assert.equal(f.calls.search, 0);
        assert.equal(f.calls.answer.length, 0);
      }
    assert.equal(f.calls.analysis.length, 10);
  });
test("Unicode review: line and paragraph boundaries never join quantities, operators or word bounds", () => {
  for (const separator of [
    "\n",
    "\r",
    "\r\n",
    "\v",
    "\f",
    "\u0085",
    "\u2028",
    "\u2029",
  ]) {
    const anchors = extractConstraints(
      `wait <${separator}30${separator}ms at${separator}least`,
    ).anchors;
    assert(anchors.has(JSON.stringify(["quantity", "", "30", ""])));
    assert(!anchors.has(JSON.stringify(["quantity", "<", "30", "ms"])));
    assert(!anchors.has(JSON.stringify(["bound", "at least"])));
    assert(
      !extractConstraints(`status${separator}!=${separator}ready`).anchors.has(
        JSON.stringify(["operator", "!="]),
      ),
    );
    assert.throws(
      () =>
        validateConstraints("wait <30 ms", [
          `wait <${separator}30${separator}ms`,
        ]),
      /Query Analysis/,
    );
    assert.throws(
      () => validateConstraints("wait 30 ms", [`wait 30${separator}ms`]),
      /Query Analysis/,
    );
  }
});
test("Unicode review: horizontal normalization never rewrites literal quotations or technical IDs", () => {
  for (const [label, space] of horizontalSeparators) {
    const quoted = `find "30${space}ms"`;
    assert.doesNotThrow(() => validateConstraints(quoted, [quoted]), label);
    if (space !== " ")
      assert.throws(
        () => validateConstraints(quoted, ['find "30 ms"']),
        /Query Analysis/,
        label,
      );
    assert.throws(
      () => validateConstraints("read ERR-42", [`read ERR-${space}42`]),
      /Query Analysis/,
      label,
    );
    assert.doesNotThrow(
      () =>
        validateConstraints("at least 30 ms", [
          `at${space}least${space}30${space}ms`,
        ]),
      label,
    );
  }
});
test("Unicode review: complete numeric and contextual operators are retained without requiring terminal punctuation", () => {
  for (const op of [
    "<",
    "<=",
    ">",
    ">=",
    "=",
    "==",
    "!=",
    "===",
    "!==",
    "≤",
    "≥",
    "≠",
    "<>",
  ]) {
    assert.doesNotThrow(() =>
      validateAnalysis(
        outputFor(`wait ${op} 30 ms`),
        `wait ${op}30ms`,
        "hybrid",
      ),
    );
    assert.throws(
      () =>
        validateAnalysis(outputFor("wait 30ms"), `wait ${op}30ms`, "hybrid"),
      /Query Analysis/,
    );
  }
  for (const value of ["!", "!!", "?", "?!", ".", ",", ";"])
    assert.doesNotThrow(() =>
      validateAnalysis(outputFor("find logs"), `find logs${value}`, "hybrid"),
    );
  for (const [original, rewrite] of [
    ["!ready", "ready"],
    ['status != "FAILED"', 'status = "FAILED"'],
    ['find "logs!"', 'find "logs"'],
    ["read pkg::ERR-42.extra", "read pkg::ERR42.extra"],
  ])
    assert.throws(
      () => validateAnalysis(outputFor(rewrite), original, "hybrid"),
      /Query Analysis/,
    );
});
for (const mode of ["vector", "lexical", "hybrid"])
  test(`Unicode review: ${mode} handles terminal exclamation but rejects changed != before dispatch`, async (t) => {
    const options = { sourceText: "find logs", text: outputFor("find logs") },
      f = await setup(t, options);
    let vectorCalls = 0;
    const retrieve = f.service.retrieval.retrieve.bind(f.service.retrieval);
    f.service.retrieval.retrieve = (...args) => {
      vectorCalls++;
      return retrieve(...args);
    };
    const accepted = await f.service.ask({
      ...question,
      question: "find logs!",
      retrievalMode: mode,
    });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.insufficient, false);
    assert.equal(f.calls.answer.length, 1);
    assert.equal(
      JSON.parse(f.calls.answer[0].input[1].content).question,
      "find logs!",
    );
    const before = {
      vector: vectorCalls,
      lexical: f.calls.lexical.length,
      embedding: f.calls.embedding.length,
      search: f.calls.search,
      answer: f.calls.answer.length,
    };
    options.text = outputFor("wait = 30 ms");
    const rejected = await f.service.ask({
      ...question,
      question: "wait !=30ms",
      retrievalMode: mode,
    });
    assert.equal(rejected.status, 502);
    assert.equal(rejected.body.queryAnalysis.status, "failed");
    assert.deepEqual(
      {
        vector: vectorCalls,
        lexical: f.calls.lexical.length,
        embedding: f.calls.embedding.length,
        search: f.calls.search,
        answer: f.calls.answer.length,
      },
      before,
    );
    assert.equal(f.calls.analysis.length, 2);
  });
const originalProductionScenarios = [
  ["wait <30ms", "wait <30ms", true],
  ["wait <30ms", "wait < 30 ms", true],
  ["wait 30 ms", "wait 1.30 ms", false],
  ["temperature -30 °C", "temperature 30 °C", false],
  ["read ERR-42", "read ERR-42-extra", false],
  ["SHA256 checksum", "SHA256 checksum", true],
  ["never cache 30ms", "never cache 30ms", true],
  ["wait 30 ms", "wait 30 days", false],
  ["wait <30ms", "wait >30ms", false],
  ['find "connection reset"', "find network", false],
];
for (const mode of ["vector", "lexical", "hybrid"])
  test(`Unicode review: original ten scenarios through production ${mode} path`, async (t) => {
    for (const [original, rewrite, accept] of originalProductionScenarios) {
      const f = await setup(t, {
        sourceText: rewrite,
        text: outputFor(rewrite),
      });
      let retrievalCalls = 0;
      const retrieve = f.service.retrieval.retrieve.bind(f.service.retrieval);
      f.service.retrieval.retrieve = (...args) => {
        retrievalCalls++;
        return retrieve(...args);
      };
      const result = await f.service.ask({
        ...question,
        question: original,
        retrievalMode: mode,
      });
      assert.equal(
        result.status,
        accept ? 200 : 502,
        original + ": " + JSON.stringify(result.body),
      );
      assert.equal(f.calls.analysis.length, 1);
      assert.equal(f.calls.answer.length, accept ? 1 : 0);
      assert.equal(retrievalCalls, accept && mode !== "lexical" ? 1 : 0);
      assert.equal(f.calls.lexical.length, accept && mode !== "vector" ? 1 : 0);
      assert.equal(
        f.calls.embedding.length,
        accept && mode !== "lexical" ? 1 : 0,
      );
      assert.equal(f.calls.search, accept && mode !== "lexical" ? 1 : 0);
      if (accept) {
        assert.equal(result.body.insufficient, false);
        assert.equal(
          result.body.quotationValidation.metrics.verifiedQuotationCount,
          1,
        );
        assert.equal(
          JSON.parse(f.calls.answer[0].input[1].content).question,
          original,
        );
      } else {
        assert.equal(result.body.queryAnalysis.status, "failed");
        assert.equal(result.body.insufficient, undefined);
      }
    }
  });

for (const selected of [compatible(), compatible({capability:false}), compatible({context:1800})]) {
  test(`isolation: a cheaper compatible model never replaces selected analysis model ${JSON.stringify(selected)}`, async () => {
    const factory=catalogFactory({answer:selected,cheap:compatible({price:{input:0,output:0}})});
    if (selected.capability===false || selected.context===1800) {
      await assert.rejects(()=>factory.analysisSettings("opencode-console","answer","short question"), /Query Analysis/);
    } else {
      assert.deepEqual(await factory.analysisSettings("opencode-console","answer","short question"),{provider:"opencode-console",model:"answer"});
    }
  });
}

test("Q&A dispatches active model overrides and applies the same output budget in preflight", async () => {
  const { conversationalAdapter } = await import("./knowledge-rag.mjs");
  const { createProviderRegistry } = await import("../shared/provider-registry.ts");
  const requests = [];
  const factory = conversationalAdapter(createProviderRegistry(), async (id, request) => {
    requests.push({id, request});
    return {status: 200, body: {output: [{type: "message", content: [{type: "output_text", text: "Test answer"}]}]}};
  });
  const adapter = await factory("openai", "gpt-5.6-terra", undefined, {parameters: [
    {id: "effort", key: "reasoning_effort", value: "medium", enabled: true},
    {id: "limit", key: "max_output_tokens", value: "270", enabled: true},
    {id: "inactive", key: "temperature", value: "1", enabled: false},
  ]});
  assert.equal(adapter.generationParameters.maxOutputTokens, 270);
  await adapter.complete({messages: [{role: "user", content: "Synthetic Q&A"}], tools: []});
  assert.equal(requests.length, 1);
  assert.equal(requests[0].id, "openai");
  assert.equal(requests[0].request.max_output_tokens, 270);
  assert.deepEqual(requests[0].request.reasoning, {effort: "medium"});
  assert.deepEqual(requests[0].request.parameters, {});
});
