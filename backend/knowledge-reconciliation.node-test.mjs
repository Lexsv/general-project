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
  const dir = mkdtempSync(join(tmpdir(), "d23-reconciliation-")),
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
    embedOne: async () => ({ model, vectors: [vector()], tokens: 1, durationMs: 0 }),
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

test("regression: exclude one indexed chunk, reconcile, and retrieve the remaining verified chunks", async (t) => {
  const f = await fixture(t),
    batch = await f.add();
  await f.start(batch);
  assert.equal(f.points.size, batch.chunks.length);
  const excluded = batch.chunks[0];
  f.approval(batch, excluded, "EXCLUDED");
  assert(!(await f.retrieve()).some((c) => c.chunk_id === excluded.chunk_id));
  await f.index.reconcile();
  const job = f.index.status().jobs[0];
  assert.equal(job.status, "Indexed");
  assert.equal(job.expected, batch.chunks.length - 1);
  assert.equal(f.points.size, batch.chunks.length - 1);
  assert.equal((await f.retrieve()).length, batch.chunks.length - 1);
});

test("reapproval restores cached vectors without generation; repeated reconciliation is idempotent", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    paid = f.calls.embedding;
  f.approval(b, c, "EXCLUDED");
  await f.index.reconcile();
  f.approval(b, c, "APPROVED");
  assert(!(await f.retrieve()).some((x) => x.chunk_id === c.chunk_id));
  assert.equal((await f.index.reconcile()).complete, true);
  assert.equal(f.calls.embedding, paid);
  assert.equal(f.points.size, b.chunks.length);
  assert.equal((await f.retrieve()).length, b.chunks.length);
  const before = {
    points: structuredClone([...f.points]),
    calls: { ...f.calls },
    jobs: f.index.status().jobs,
  };
  await f.index.reconcile();
  await f.index.reconcile();
  assert.deepEqual([...f.points], before.points);
  assert.deepEqual(f.calls, before.calls);
  assert.deepEqual(f.index.status().jobs, before.jobs);
});

test("pending and excluded chunks are fenced immediately; all-excluded batches become empty nonsearchable indexes", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  f.approval(b, b.chunks[0], "PENDING_APPROVAL");
  assert.equal(
    f.index.retrievalChunk(
      b.chunks[0].chunk_id,
      collections[b.strategy],
      model,
    ),
    null,
  );
  assert(
    !(await f.retrieve()).some((x) => x.chunk_id === b.chunks[0].chunk_id),
  );
  for (const c of b.chunks) f.approval(b, c, "EXCLUDED");
  assert.deepEqual(await f.retrieve(), []);
  assert.equal((await f.index.reconcile()).complete, true);
  assert.equal(f.points.size, 0);
  assert.equal(f.index.status().jobs[0].expected, 0);
  assert.equal(f.index.status().jobs[0].verified, 0);
  assert.deepEqual(f.index.activeBatches(), []);
  await f.index.reconcile();
  assert.equal(f.calls.delete, 1);
});

test("missing embeddings remain explicit; other verified chunks stay retrievable and confirmed indexing can recover", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = collections[b.strategy] + "/" + c.chunk_id,
    paid = f.calls.embedding;
  f.points.delete(key);
  f.db
    .prepare("DELETE FROM kb_embedding_cache WHERE identity=?")
    .run(identity(selectModel(model), c.content_hash));
  const result = await f.index.reconcile();
  assert.equal(result.complete, false);
  assert.match(result.results[0].error, /Explicitly generate embeddings/);
  assert.equal(f.calls.embedding, paid);
  assert.equal(f.index.status().jobs[0].verified, b.chunks.length - 1);
  assert.equal((await f.retrieve()).length, b.chunks.length - 1);
  await f.start(b);
  assert.equal(f.calls.embedding, paid + 1);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
  assert.equal((await f.retrieve()).length, b.chunks.length);
});

for (const after of [false, true])
  test(`deletion failure ${after ? "after" : "before"} remote mutation retains intent and supports retry across restart`, async (t) => {
    const f = await fixture(t),
      b = await f.add();
    await f.start(b);
    const c = b.chunks[0];
    f.approval(b, c, "EXCLUDED");
    const hook = after ? "deleteAfter" : "delete";
    f.controls[hook] = () => {
      throw Error("synthetic private transport detail");
    };
    await assert.rejects(
      f.index.reconcile(),
      (error) => !error.message.includes("private"),
    );
    assert.equal(f.index.status().jobs[0].status, "Partially Indexed");
    assert.equal(f.index.status().jobs[0].busy, false);
    assert.equal((await f.retrieve()).length, b.chunks.length - 1);
    const intent = f.db
      .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
      .get(c.chunk_id);
    assert.equal(intent.verified, 0);
    delete f.controls[hook];
    await f.reopen();
    await f.index.reconcile();
    assert.equal(f.points.size, b.chunks.length - 1);
    assert.equal(f.index.status().jobs[0].status, "Indexed");
    assert(
      !f.db
        .prepare("SELECT 1 FROM kb_index_manifest WHERE point=?")
        .get(c.chunk_id),
    );
  });

for (const after of [false, true])
  test(`upsert failure ${after ? "after" : "before"} remote mutation does not publish an unverified point`, async (t) => {
    const f = await fixture(t),
      b = await f.add();
    await f.start(b);
    const c = b.chunks[0];
    f.approval(b, c, "EXCLUDED");
    await f.index.reconcile();
    f.approval(b, c, "APPROVED");
    const hook = after ? "putAfter" : "put";
    f.controls[hook] = () => {
      throw Error("synthetic failure");
    };
    await assert.rejects(f.index.reconcile());
    assert.equal(
      f.db
        .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
        .get(c.chunk_id).verified,
      0,
    );
    assert(!(await f.retrieve()).some((x) => x.chunk_id === c.chunk_id));
    delete f.controls[hook];
    const paid = f.calls.embedding;
    await f.index.reconcile();
    assert.equal(f.calls.embedding, paid);
    assert.equal((await f.retrieve()).length, b.chunks.length);
  });

test("manifest discrepancies and absent physical points are repaired using the scoped current approval set", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0];
  f.db.prepare("DELETE FROM kb_index_manifest WHERE point=?").run(c.chunk_id);
  assert.equal((await f.index.reconcile()).complete, true);
  f.points.delete(collections[b.strategy] + "/" + c.chunk_id);
  const paid = f.calls.embedding;
  assert.equal((await f.index.reconcile()).complete, true);
  assert.equal(f.calls.embedding, paid);
  // An excluded point whose manifest receipt was lost is still found via SQLite chunk identity.
  f.approval(b, c, "EXCLUDED");
  f.db.prepare("DELETE FROM kb_index_manifest WHERE point=?").run(c.chunk_id);
  await f.index.reconcile();
  assert.equal(f.points.size, b.chunks.length - 1);
});

test("a Qdrant-only vector is cached before exclusion and reused after reapproval", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = identity(selectModel(model), c.content_hash),
    paid = f.calls.embedding;
  f.db.prepare("DELETE FROM kb_embedding_cache WHERE identity=?").run(key);
  f.approval(b, c, "EXCLUDED");
  await f.index.reconcile();
  assert(
    f.db.prepare("SELECT 1 FROM kb_embedding_cache WHERE identity=?").get(key),
  );
  f.approval(b, c, "APPROVED");
  await f.index.reconcile();
  assert.equal(f.calls.embedding, paid);
  assert.equal((await f.retrieve()).length, b.chunks.length);
});

test("corrupt cached embeddings are never uploaded or implicitly regenerated", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    paid = f.calls.embedding;
  f.points.delete(collections[b.strategy] + "/" + c.chunk_id);
  f.db
    .prepare("UPDATE kb_embedding_cache SET vector=? WHERE identity=?")
    .run(Buffer.from([0]), identity(selectModel(model), c.content_hash));
  assert.equal((await f.index.reconcile()).complete, false);
  assert.equal(f.calls.embedding, paid);
  assert.equal((await f.retrieve()).length, b.chunks.length - 1);
});

test("foreign point ownership is never deleted or overwritten; unmanaged IDs require review", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = collections[b.strategy] + "/" + c.chunk_id,
    original = structuredClone(f.points.get(key));
  f.approval(b, c, "EXCLUDED");
  f.points.get(key).payload.document_id = "foreign-document";
  const foreign = structuredClone(f.points.get(key)),
    deletes = f.calls.delete;
  await assert.rejects(f.index.reconcile(), /ownership/);
  assert.deepEqual(f.points.get(key), foreign);
  assert.equal(f.calls.delete, deletes);
  f.points.set(key, original);
  await f.index.reconcile();
  const extra = { ...original, id: "unmanaged-point" };
  f.points.set(collections[b.strategy] + "/" + extra.id, extra);
  const result = await f.index.reconcile();
  assert.equal(result.complete, false);
  assert.match(result.results[0].error, /Unmanaged/);
  assert(f.points.has(collections[b.strategy] + "/" + extra.id));
  assert.equal((await f.retrieve()).length, b.chunks.length - 1);
});

test("approval API, document removal and batch retirement are fenced while reconciliation owns the job", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  f.approval(b, b.chunks[0], "EXCLUDED");
  let visited = false;
  f.controls.delete = () => {
    visited = true;
    assert.equal(f.index.status().jobs[0].busy, true);
    assert.throws(() => f.approval(b, b.chunks[1], "EXCLUDED"), /in progress/);
    assert.throws(() => f.index.beforeRemove(b.document_id), /finish/);
    assert.throws(
      () =>
        f.db
          .prepare("DELETE FROM knowledge_batches WHERE batch_id=?")
          .run(b.batch_id),
      /finish/,
    );
  };
  await f.index.reconcile();
  assert(visited);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
});

test("an approval change during remote work prevents stale publication and is repaired on retry", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0];
  f.approval(b, c, "EXCLUDED");
  await f.index.reconcile();
  f.approval(b, c, "APPROVED");
  f.controls.putAfter = () =>
    f.db
      .prepare(
        "UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?",
      )
      .run(c.chunk_id);
  await assert.rejects(f.index.reconcile(), /changed during/);
  assert.equal(f.index.status().jobs[0].status, "Partially Indexed");
  assert.equal(
    f.db
      .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
      .get(c.chunk_id).verified,
    0,
  );
  assert(!(await f.retrieve()).some((x) => x.chunk_id === c.chunk_id));
  delete f.controls.putAfter;
  await f.index.reconcile();
  assert.equal(f.points.size, b.chunks.length - 1);
});

test("document and strategy scope preserves unrelated jobs, vectors and application records", async (t) => {
  const f = await fixture(t),
    a = await f.add(),
    b = await f.add(
      "other.txt",
      "Unrelated synthetic material. Other unique evidence. ",
    ),
    s = await f.add("synthetic.txt", undefined, "Structure-based");
  for (const batch of [a, b, s]) await f.start(batch);
  f.db.exec(
    "CREATE TABLE unrelated_module(id TEXT PRIMARY KEY,value BLOB); INSERT INTO unrelated_module VALUES('synthetic-record',X'00112233');",
  );
  const unrelated = f.db.prepare("SELECT * FROM unrelated_module").all();
  f.approval(a, a.chunks[0], "EXCLUDED");
  f.approval(b, b.chunks[0], "EXCLUDED");
  const unaffected = [...f.points].filter(
      ([, p]) => p.payload.batch_id !== a.batch_id,
    ),
    jobs = f.index.status().jobs.filter((j) => j.batch_id !== a.batch_id);
  await f.index.reconcile({ documents: [a.document_id], strategy: a.strategy });
  assert.deepEqual(
    [...f.points].filter(([, p]) => p.payload.batch_id !== a.batch_id),
    unaffected,
  );
  assert.deepEqual(
    f.index.status().jobs.filter((j) => j.batch_id !== a.batch_id),
    jobs,
  );
  assert.deepEqual(
    f.db.prepare("SELECT * FROM unrelated_module").all(),
    unrelated,
  );
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(
    f.db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
});

test("failed regeneration preserves the active index; successful regeneration replaces only its strategy with pending chunks", async (t) => {
  const f = await fixture(t),
    b = await f.add(),
    other = await f.add(
      "other.txt",
      "Different synthetic evidence. More evidence.",
    );
  await f.start(b);
  await f.start(other);
  const paid = f.calls.embedding;
  f.db.exec(
    "CREATE TRIGGER synthetic_storage_failure BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END",
  );
  const failed = f.chunks.generate(b.document_id, b.strategy, {
    ...defaults[b.strategy],
    size: 17,
    overlap: 0,
  }).batch_id;
  await f.chunks.idle();
  assert.equal(
    f.chunks.list().find((x) => x.batch_id === failed).status,
    "Failed",
  );
  assert.equal(f.chunks.approvedBatch(b.batch_id).batch_id, b.batch_id);
  assert.equal(f.index.activeBatches().length, 2);
  f.db.exec("DROP TRIGGER synthetic_storage_failure");
  const next = f.chunks.generate(b.document_id, b.strategy, {
    ...defaults[b.strategy],
    size: 17,
    overlap: 0,
  }).batch_id;
  await f.chunks.idle();
  assert.equal(
    f.chunks.list().find((x) => x.batch_id === next).status,
    "Pending Approval",
  );
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM knowledge_chunks WHERE batch_id=?")
      .get(b.batch_id).n,
    0,
  );
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM knowledge_chunk_approval a JOIN knowledge_chunks c USING(chunk_id) WHERE c.batch_id=? AND a.state<>?",
      )
      .get(next, "PENDING_APPROVAL").n,
    0,
  );
  assert(
    ![...f.points.values()].some((p) => p.payload.batch_id === b.batch_id),
  );
  assert(f.index.activeBatches().every((j) => j.batch_id !== b.batch_id));
  assert(f.index.activeBatches().some((j) => j.batch_id === other.batch_id));
  assert.equal(f.calls.embedding, paid);
});

test("empty schema initialization and legacy manifest migration are additive, preserve unrelated records and are idempotent", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.index.reconcile()).complete, true);
  assert.equal(f.points.size, 0);
  assert.equal(f.calls.embedding, 0);
  const b = await f.add();
  await f.start(b);
  const before = f.db
    .prepare("SELECT chunk_id,payload FROM knowledge_chunks ORDER BY chunk_id")
    .all();
  await f.reopen((db) => {
    db.exec(
      "CREATE TABLE unrelated_module(id TEXT PRIMARY KEY,value TEXT);INSERT INTO unrelated_module VALUES('keep','synthetic');DROP TRIGGER IF EXISTS kb_vector_approval_change;DROP TRIGGER IF EXISTS kb_vector_retire_document;DROP TRIGGER IF EXISTS kb_vector_retire_batch;ALTER TABLE kb_index_manifest DROP COLUMN verified;",
    );
  });
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM kb_index_manifest WHERE verified=1")
      .get().n,
    b.chunks.length,
  );
  assert.equal((await f.retrieve()).length, b.chunks.length);
  const schema = f.db
    .prepare("SELECT sql FROM sqlite_schema ORDER BY name")
    .all();
  await f.reopen();
  assert.deepEqual(
    f.db.prepare("SELECT sql FROM sqlite_schema ORDER BY name").all(),
    schema,
  );
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT chunk_id,payload FROM knowledge_chunks ORDER BY chunk_id",
      )
      .all(),
    before,
  );
  assert.equal(
    f.db.prepare("SELECT value FROM unrelated_module").get().value,
    "synthetic",
  );
  // Interrupted legacy jobs must not inherit verification receipts.
  await f.reopen((db) =>
    db.exec(
      "DROP TRIGGER IF EXISTS kb_vector_approval_change;DROP TRIGGER IF EXISTS kb_vector_retire_document;DROP TRIGGER IF EXISTS kb_vector_retire_batch;ALTER TABLE kb_index_manifest DROP COLUMN verified;UPDATE kb_index_jobs SET status='Partially Indexed',verified=0;",
    ),
  );
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM kb_index_manifest WHERE verified=1")
      .get().n,
    0,
  );
  await f.index.reconcile();
  assert.equal((await f.retrieve()).length, b.chunks.length);
});

test("reconciliation route requires confirmation and forwards document/strategy scope", async () => {
  let received;
  const route = indexRoutes({
    reconcile: async (scope) => {
      received = scope;
      return { complete: true };
    },
  });
  async function call(body) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, {
      method: "POST",
      headers: {
        host: "127.0.0.1:9999",
        "content-type": "application/json",
        "x-day18-ui": "knowledge",
      },
      socket: { remoteAddress: "127.0.0.1" },
    });
    let response;
    await route(req, "/api/knowledge/index/reconcile", (status, result) => {
      response = { status, result };
    });
    return response;
  }
  assert.equal((await call({})).status, 400);
  assert.equal(received, undefined);
  assert.equal(
    (
      await call({
        confirm: true,
        documents: ["synthetic"],
        strategy: "Fixed Size",
      })
    ).status,
    200,
  );
  assert.deepEqual(received, {
    documents: ["synthetic"],
    strategy: "Fixed Size",
  });
});

test("a late timed-out upsert remains excluded and is removed by the next manual reconciliation", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = collections[b.strategy] + "/" + c.chunk_id;
  f.approval(b, c, "EXCLUDED");
  await f.index.reconcile();
  f.approval(b, c, "APPROVED");
  let late;
  f.client.upsert = async (_name, { points }) => {
    late = structuredClone(points[0]);
    throw Error("synthetic timeout");
  };
  await assert.rejects(f.index.reconcile());
  f.approval(b, c, "EXCLUDED");
  await f.index.reconcile();
  f.points.set(key, late); // The old remote request completes after its timeout.
  assert(!(await f.retrieve()).some((x) => x.chunk_id === c.chunk_id));
  await f.index.reconcile();
  assert(!f.points.has(key));
  assert.equal(f.index.status().jobs[0].status, "Indexed");
});

test("paged obsolete deletion failure retains all intents and resumes without touching approved points", async (t) => {
  const f = await fixture(t),
    b = await f.add("paged.txt", "Synthetic paged content. ".repeat(80));
  await f.start(b);
  const excluded = b.chunks.slice(0, 70);
  assert.equal(excluded.length, 70);
  for (const c of excluded) f.approval(b, c, "EXCLUDED");
  f.controls.delete = () => {
    if (f.calls.delete === 2) throw Error("second page unavailable");
  };
  await assert.rejects(f.index.reconcile());
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM kb_index_manifest").get().n,
    b.chunks.length,
  );
  assert.equal(
    f.index.status().jobs[0].verified,
    b.chunks.length - excluded.length,
  );
  delete f.controls.delete;
  await f.index.reconcile();
  assert.equal(f.points.size, b.chunks.length - excluded.length);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
});

test("legacy manifest migration rolls back its additive schema change if backfilling receipts fails", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const before = f.db
    .prepare("SELECT job,point,identity FROM kb_index_manifest ORDER BY point")
    .all();
  await assert.rejects(
    f.reopen((db) =>
      db.exec(
        "DROP TRIGGER IF EXISTS kb_vector_approval_change;DROP TRIGGER IF EXISTS kb_vector_retire_document;DROP TRIGGER IF EXISTS kb_vector_retire_batch;ALTER TABLE kb_index_manifest DROP COLUMN verified;CREATE TRIGGER synthetic_migration_failure BEFORE UPDATE ON kb_index_manifest BEGIN SELECT RAISE(ABORT,'synthetic migration failure');END;",
      ),
    ),
    /synthetic migration failure/,
  );
  assert(
    !f.db
      .prepare("PRAGMA table_info(kb_index_manifest)")
      .all()
      .some((c) => c.name === "verified"),
  );
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT job,point,identity FROM kb_index_manifest ORDER BY point",
      )
      .all(),
    before,
  );
  f.db.exec("DROP TRIGGER synthetic_migration_failure");
  await f.reopen();
  assert.equal((await f.retrieve()).length, b.chunks.length);
});

for (const retirement of ["exclusion", "regeneration", "deletion"])
  test(`retained cleanup survives ${retirement} and restart after a delayed upsert`, async (t) => {
    const f = await fixture(t),
      b = await f.add(),
      other = await f.add(
        "unrelated.txt",
        "Unrelated evidence. More unrelated evidence.",
      ),
      strategy = await f.add("synthetic.txt", undefined, "Structure-based");
    await f.start(b);
    await f.start(other);
    await f.start(strategy);
    const c = b.chunks[0],
      key = collections[b.strategy] + "/" + c.chunk_id,
      unrelated = structuredClone(
        [...f.points].filter(
          ([, p]) =>
            p.payload.document_id !== b.document_id ||
            p.payload.chunking_strategy !== b.strategy,
        ),
      );
    f.approval(b, c, "EXCLUDED");
    await f.index.reconcile();
    f.approval(b, c, "APPROVED");
    let late;
    const upsert = f.client.upsert;
    f.client.upsert = async (_name, { points }) => {
      late = structuredClone(points[0]);
      throw Error("synthetic timeout");
    };
    await assert.rejects(f.index.reconcile());
    f.client.upsert = upsert;
    f.approval(b, c, "EXCLUDED");
    await f.index.reconcile();
    if (retirement === "regeneration") {
      f.chunks.generate(b.document_id, b.strategy, {
        ...defaults[b.strategy],
        size: 17,
        overlap: 0,
      });
      await f.chunks.idle();
    }
    if (retirement === "deletion") {
      f.index.beforeRemove(b.document_id);
      f.documents.remove(b.document_id);
      await f.index.cleanup(b.document_id);
    }
    // The ambiguous remote write outlives both the first cleanup and active records.
    await f.reopen();
    f.points.set(key, late);
    await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
    assert(!f.points.has(key));
    // A later completion must still be recoverable after a successful retry.
    f.points.set(key, late);
    await f.reopen();
    await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
    await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
    assert(!f.points.has(key));
    // Deleting a document intentionally retires both of its strategies.
    const expected =
      retirement === "deletion"
        ? unrelated.filter(([, p]) => p.payload.document_id !== b.document_id)
        : unrelated;
    assert.deepEqual(
      [...f.points].filter(
        ([, p]) =>
          p.payload.document_id !== b.document_id ||
          p.payload.chunking_strategy !== b.strategy,
      ),
      expected,
    );
  });

test("explicit invalid-cache repair preserves failed replacements and repairs shared references", async (t) => {
  const f = await fixture(t),
    b = await f.add(),
    other = await f.add(
      "shared.txt",
      "Alpha evidence. Beta evidence. Gamma evidence. Delta evidence. Extra unrelated tail.",
    );
  await f.start(b);
  await f.start(other);
  const c = b.chunks[0],
    key = identity(selectModel(model), c.content_hash),
    bad = Buffer.from([0]);
  f.db
    .prepare("UPDATE kb_embedding_cache SET vector=? WHERE identity=?")
    .run(bad, key);
  f.points.delete(collections[b.strategy] + "/" + c.chunk_id);
  await f.index.reconcile({ documents: [b.document_id] });
  assert.equal(
    (await f.index.inspectEmbeddings(b.batch_id, [c.chunk_id], model))[
      c.chunk_id
    ].status,
    "invalid",
  );
  const calls = f.calls.embedding;
  assert.throws(() => f.index.plan(b.strategy, [b.batch_id], model), /invalid/);
  assert.equal(f.calls.embedding, calls);
  const embed = f.provider.embedBatch;
  f.provider.embedBatch = async () => {
    throw Error("synthetic failure");
  };
  await assert.rejects(f.index.repairEmbedding(b.batch_id, c.chunk_id, model));
  assert.deepEqual(
    Buffer.from(
      f.db
        .prepare("SELECT vector FROM kb_embedding_cache WHERE identity=?")
        .get(key).vector,
    ),
    bad,
  );
  f.provider.embedBatch = async () => ({ model, vectors: [[NaN]], tokens: 1 });
  await assert.rejects(
    f.index.repairEmbedding(b.batch_id, c.chunk_id, model),
    /response/,
  );
  assert.deepEqual(
    Buffer.from(
      f.db
        .prepare("SELECT vector FROM kb_embedding_cache WHERE identity=?")
        .get(key).vector,
    ),
    bad,
  );
  f.provider.embedBatch = embed;
  await f.index.repairEmbedding(b.batch_id, c.chunk_id, model);
  assert.equal(
    (await f.index.reconcile({ documents: [b.document_id] })).complete,
    true,
  );
  assert.equal(
    (
      await f.index.inspectEmbeddings(
        other.batch_id,
        [other.chunks[0].chunk_id],
        model,
      )
    )[other.chunks[0].chunk_id].status,
    "available",
  );
});

test("failed successful-publication finalization never publishes fresh receipts and can be retried", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0];
  f.points.delete(collections[b.strategy] + "/" + c.chunk_id);
  const writer = new DatabaseSync(f.path);
  t.after(() => writer.close());
  const count = f.client.count;
  f.client.count = async (...args) => {
    const result = await count(...args);
    writer.exec("BEGIN IMMEDIATE");
    return result;
  };
  await assert.rejects(f.index.reconcile(), /finalization/);
  assert.equal(
    f.db
      .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
      .get(c.chunk_id).verified,
    0,
  );
  assert(!(await f.retrieve()).some((x) => x.chunk_id === c.chunk_id));
  writer.exec("COMMIT");
  f.client.count = count;
  assert.equal((await f.index.reconcile()).complete, true);
  assert.equal(f.index.status().jobs[0].busy, false);
});

test("pending finalization recovery never releases a genuinely active remote operation", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  f.approval(b, b.chunks[0], "EXCLUDED");
  let release,
    entered = false;
  f.controls.delete = async () => {
    entered = true;
    await new Promise((resolve) => {
      release = resolve;
    });
  };
  const first = f.index.reconcile();
  for (let n = 0; n < 100 && !entered; n++) await delay(1);
  assert(entered);
  await assert.rejects(f.index.reconcile(), /already in progress/);
  assert.equal(f.index.status().jobs[0].busy, true);
  assert.throws(() => f.approval(b, b.chunks[1], "EXCLUDED"), /in progress/);
  release();
  await first;
  assert.equal(f.index.status().jobs[0].busy, false);
});

test("transient SQLite failure during error finalization recovers without a process restart", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  f.approval(b, b.chunks[0], "EXCLUDED");
  const writer = new DatabaseSync(f.path);
  t.after(() => writer.close());
  f.controls.delete = () => {
    writer.exec("BEGIN IMMEDIATE");
    throw Error("remote failure while another SQLite writer owns the lock");
  };
  await assert.rejects(f.index.reconcile());
  assert.equal(f.index.status().jobs[0].busy, true);
  await assert.rejects(f.index.reconcile(), /finalization/);
  await assert.rejects(f.index.reconcile(), /finalization/);
  assert.equal(f.index.status().jobs[0].busy, true);
  writer.exec("COMMIT");
  delete f.controls.delete;
  assert.equal((await f.index.reconcile()).complete, true);
  assert.equal(f.index.status().jobs[0].busy, false);
});

test("repair and scoped cleanup routes require confirmation before invoking services", async () => {
  let repairs = 0,
    received;
  const route = indexRoutes({
    repairEmbedding: async () => {
      repairs++;
      return { status: "available" };
    },
    cleanup: async (scope) => {
      received = scope;
      return { complete: true };
    },
  });
  async function call(action, body) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, {
      method: "POST",
      headers: {
        host: "127.0.0.1:9999",
        "content-type": "application/json",
        "x-day18-ui": "knowledge",
      },
      socket: { remoteAddress: "127.0.0.1" },
    });
    let result;
    await route(req, "/api/knowledge/index/" + action, (status) => {
      result = status;
    });
    return result;
  }
  assert.equal(await call("repair-embedding", {}), 400);
  assert.equal(repairs, 0);
  assert.equal(await call("cleanup", {}), 400);
  assert.equal(received, undefined);
  assert.equal(
    await call("repair-embedding", {
      confirm: true,
      batch: "b",
      chunk: "c",
      model,
    }),
    200,
  );
  assert.equal(repairs, 1);
  assert.equal(
    await call("cleanup", {
      confirm: true,
      documents: ["deleted-doc"],
      strategy: "Fixed Size",
    }),
    200,
  );
  assert.deepEqual(received, {
    documents: ["deleted-doc"],
    strategy: "Fixed Size",
  });
});

test("SQLite-first direct cleanup invalidates receipts before deletion and reapproval stays unindexed until explicit cache-only repair", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    paid = f.calls.embedding;
  f.approval(b, c, "EXCLUDED");
  await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
  const receipt = f.db
    .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
    .get(c.chunk_id);
  assert(!receipt || receipt.verified === 0);
  f.approval(b, c, "APPROVED");
  assert.equal(
    f.index.retrievalChunk(c.chunk_id, collections[b.strategy], model),
    null,
  );
  assert.equal(f.index.status().jobs[0].status, "Partially Indexed");
  assert.equal(f.index.status().jobs[0].verified, b.chunks.length - 1);
  assert.equal((await f.retrieve()).length, b.chunks.length - 1);
  await f.index.reconcile({ documents: [b.document_id], strategy: b.strategy });
  assert.equal(f.calls.embedding, paid);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
  assert.equal((await f.retrieve()).length, b.chunks.length);
});

test("2,000 retained receipts use ownership groups and pages rather than per-point remote calls", async (t) => {
  const f = await fixture(t),
    collection = collections["Fixed Size"],
    dimensions = 1536;
  const insert = f.db.prepare(
    "INSERT INTO kb_vector_cleanup(collection,point,document_id,batch_id,strategy,source_hash,model,dimensions) VALUES(?,?,?,?,?,?,?,?)",
  );
  f.db.exec("BEGIN IMMEDIATE");
  for (let i = 0; i < 2000; i++) {
    const point = "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
      batch = i < 1000 ? "retired-a" : "retired-b";
    insert.run(
      collection,
      point,
      "retired-doc",
      batch,
      "Fixed Size",
      "synthetic-hash",
      model,
      dimensions,
    );
    f.points.set(collection + "/" + point, {
      id: point,
      payload: {
        document_id: "retired-doc",
        batch_id: batch,
        chunking_strategy: "Fixed Size",
        source_hash: "synthetic-hash",
        embedding_model: model,
        embedding_provider: "openai",
      },
      vector: [1],
    });
  }
  f.db.exec("COMMIT");
  const unrelated = [];
  for (const [n, doc, strategy] of [
    [2000, "another-retired-doc", "Fixed Size"],
    [2001, "retired-doc", "Structure-based"],
  ]) {
    const point = "00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
      name = collections[strategy];
    insert.run(
      name,
      point,
      doc,
      "unrelated-batch",
      strategy,
      "synthetic-hash",
      model,
      dimensions,
    );
    const entry = {
      id: point,
      payload: {
        document_id: doc,
        batch_id: "unrelated-batch",
        chunking_strategy: strategy,
        source_hash: "synthetic-hash",
        embedding_model: model,
        embedding_provider: "openai",
      },
      vector: [1],
    };
    f.points.set(name + "/" + point, entry);
    unrelated.push([name + "/" + point, structuredClone(entry)]);
  }
  await f.index.cleanup({ documents: ["retired-doc"], strategy: "Fixed Size" });
  t.diagnostic(
    JSON.stringify({
      phase: "populated",
      ...f.reads,
      deletions: f.calls.delete,
    }),
  );
  assert.equal(f.points.size, 2);
  assert.deepEqual([...f.points], unrelated);
  assert.equal(f.reads.collectionExists, 1);
  assert.equal(f.reads.collectionInfo, 1);
  assert.equal(f.reads.retrieve, 64);
  assert.equal(f.calls.delete, 32);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM kb_vector_cleanup").get().n,
    2002,
  );
  const before = { ...f.reads };
  await f.index.cleanup({ documents: ["retired-doc"], strategy: "Fixed Size" });
  assert.equal(f.reads.collectionExists - before.collectionExists, 1);
  assert.equal(f.reads.retrieve - before.retrieve, 64);
  assert.equal(f.calls.delete, 32);
  assert.deepEqual([...f.points], unrelated);
});

test("a failed SQLite cleanup preparation performs no vector-store requests and rolls back ownership", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0];
  f.approval(b, c, "EXCLUDED");
  const before = { ...f.reads },
    deletes = f.calls.delete;
  f.db.exec(
    "CREATE TRIGGER synthetic_prepare_failure BEFORE UPDATE OF verified ON kb_index_manifest BEGIN SELECT RAISE(ABORT,'synthetic preparation failure');END;",
  );
  await assert.rejects(
    f.index.cleanup({ documents: [b.document_id], strategy: b.strategy }),
    /synthetic preparation/,
  );
  assert.deepEqual(f.reads, before);
  assert.equal(f.calls.delete, deletes);
  assert.equal(f.index.status().jobs[0].busy, false);
  assert(f.points.has(collections[b.strategy] + "/" + c.chunk_id));
  f.db.exec("DROP TRIGGER synthetic_prepare_failure");
  await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
});

test("direct cleanup also demotes legacy excluded receipts before any remote deletion", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0];
  f.approval(b, c, "EXCLUDED");
  // Represent a receipt left stale by an earlier application version.
  f.db
    .prepare("UPDATE kb_index_manifest SET verified=1 WHERE point=?")
    .run(c.chunk_id);
  f.db
    .prepare("UPDATE kb_index_jobs SET status='Indexed',expected=?,verified=?")
    .run(b.chunks.length, b.chunks.length);
  let observed = false;
  f.controls.delete = () => {
    observed = true;
    assert.equal(
      f.db
        .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
        .get(c.chunk_id).verified,
      0,
    );
    assert.equal(f.index.status().jobs[0].expected, b.chunks.length - 1);
    assert.equal(f.index.status().jobs[0].verified, b.chunks.length - 1);
    assert(
      f.db
        .prepare("SELECT 1 FROM kb_vector_cleanup WHERE point=?")
        .get(c.chunk_id),
    );
  };
  await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
  assert(observed);
});

for (const action of ["regeneration", "deletion"])
  test(`${action} commits retirement and journal records before physical cleanup`, async (t) => {
    const f = await fixture(t),
      b = await f.add();
    await f.start(b);
    let observed = false;
    f.controls.delete = () => {
      observed = true;
      assert.equal(
        f.db
          .prepare("SELECT count(*) n FROM knowledge_chunks WHERE batch_id=?")
          .get(b.batch_id).n,
        0,
      );
      assert.equal(
        f.db
          .prepare("SELECT count(*) n FROM kb_index_manifest WHERE verified<>0")
          .get().n,
        0,
      );
      assert.equal(f.index.status().jobs[0].status, "Outdated");
      assert.equal(f.index.status().jobs[0].verified, 0);
      assert.equal(
        f.db
          .prepare("SELECT count(*) n FROM kb_vector_cleanup WHERE batch_id=?")
          .get(b.batch_id).n,
        b.chunks.length,
      );
    };
    if (action === "regeneration") {
      f.chunks.generate(b.document_id, b.strategy, {
        ...defaults[b.strategy],
        size: 17,
        overlap: 0,
      });
      await f.chunks.idle();
    } else {
      f.documents.remove(b.document_id);
      await f.index.cleanup(b.document_id);
    }
    assert(observed);
  });

test("failed exclusion transaction preserves approval, verification and journal without remote activity", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const before = {
    job: f.index.status().jobs[0],
    journal: f.db
      .prepare("SELECT * FROM kb_vector_cleanup ORDER BY point")
      .all(),
    reads: { ...f.reads },
  };
  f.db.exec(
    "CREATE TRIGGER synthetic_exclusion_failure BEFORE UPDATE OF verified ON kb_index_manifest BEGIN SELECT RAISE(ABORT,'synthetic exclusion failure');END;",
  );
  assert.throws(
    () => f.approval(b, b.chunks[0], "EXCLUDED"),
    /synthetic exclusion/,
  );
  assert.equal(
    f.db
      .prepare("SELECT state FROM knowledge_chunk_approval WHERE chunk_id=?")
      .get(b.chunks[0].chunk_id).state,
    "APPROVED",
  );
  assert.deepEqual(f.index.status().jobs[0], before.job);
  assert.deepEqual(
    f.db.prepare("SELECT * FROM kb_vector_cleanup ORDER BY point").all(),
    before.journal,
  );
  assert.deepEqual(f.reads, before.reads);
});

test("cleanup deletion failure retains committed eligibility and supports cached recovery after a late delete", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = collections[b.strategy] + "/" + c.chunk_id,
    paid = f.calls.embedding;
  f.approval(b, c, "EXCLUDED");
  const originalDelete = f.client.delete;
  let lateDelete;
  f.client.delete = async (...args) => {
    lateDelete = () => originalDelete(...args);
    throw Error("synthetic timeout before remote completion");
  };
  await assert.rejects(
    f.index.cleanup({ documents: [b.document_id], strategy: b.strategy }),
  );
  assert.equal(
    f.db
      .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
      .get(c.chunk_id).verified,
    0,
  );
  assert.equal(f.index.status().jobs[0].verified, b.chunks.length - 1);
  assert.equal(f.index.status().jobs[0].busy, false);
  f.approval(b, c, "APPROVED");
  assert.equal(
    f.index.retrievalChunk(c.chunk_id, collections[b.strategy], model),
    null,
  );
  f.client.delete = originalDelete;
  await f.index.reconcile({ documents: [b.document_id], strategy: b.strategy });
  await lateDelete();
  assert(!f.points.has(key));
  await f.index.reconcile({ documents: [b.document_id], strategy: b.strategy });
  assert(f.points.has(key));
  assert.equal(f.calls.embedding, paid);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
});

test("cleanup blocks API reapproval and detects a writer bypassing the ownership lock", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0];
  f.approval(b, c, "EXCLUDED");
  f.controls.delete = () => {
    assert.throws(() => f.approval(b, c, "APPROVED"), /in progress/);
  };
  f.controls.deleteAfter = () =>
    f.db
      .prepare(
        "UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?",
      )
      .run(c.chunk_id);
  await assert.rejects(
    f.index.cleanup({ documents: [b.document_id], strategy: b.strategy }),
    /Approval changed/,
  );
  assert.equal(f.index.status().jobs[0].status, "Partially Indexed");
  assert.equal(
    f.index.retrievalChunk(c.chunk_id, collections[b.strategy], model),
    null,
  );
  delete f.controls.delete;
  delete f.controls.deleteAfter;
  await f.index.reconcile({ documents: [b.document_id], strategy: b.strategy });
  assert.equal(f.index.status().jobs[0].status, "Indexed");
});

test("paged direct cleanup failure preserves other verified chunks and retries after restart", async (t) => {
  const f = await fixture(t),
    b = await f.add(
      "paged-cleanup.txt",
      "Synthetic grouped cleanup. ".repeat(80),
    );
  await f.start(b);
  for (const c of b.chunks.slice(0, 70)) f.approval(b, c, "EXCLUDED");
  f.controls.delete = () => {
    if (f.calls.delete === 2) throw Error("second page unavailable");
  };
  await assert.rejects(
    f.index.cleanup({ documents: [b.document_id], strategy: b.strategy }),
  );
  assert.equal(f.index.status().jobs[0].verified, b.chunks.length - 70);
  assert.equal(f.index.status().jobs[0].busy, false);
  assert(
    (await f.retrieve()).every(
      (c) => !b.chunks.slice(0, 70).some((e) => e.chunk_id === c.chunk_id),
    ),
  );
  delete f.controls.delete;
  await f.reopen();
  await f.index.cleanup({ documents: [b.document_id], strategy: b.strategy });
  assert.equal(f.points.size, b.chunks.length - 70);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM kb_index_manifest").get().n,
    b.chunks.length - 70,
  );
});

test("invalid-cache repair refuses a replacement when the shared cache changed during the provider request", async (t) => {
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = identity(selectModel(model), c.content_hash);
  f.db
    .prepare("UPDATE kb_embedding_cache SET vector=? WHERE identity=?")
    .run(Buffer.from([0]), key);
  let release,
    entered = false;
  f.provider.embedBatch = async () => {
    entered = true;
    await new Promise((resolve) => {
      release = resolve;
    });
    return { model, vectors: [vector()], tokens: 1 };
  };
  const repair = f.index.repairEmbedding(b.batch_id, c.chunk_id, model);
  for (let n = 0; n < 100 && !entered; n++) await delay(1);
  assert(entered);
  const other = Buffer.from(Float32Array.from(Array(1536).fill(0.25)).buffer);
  f.db
    .prepare("UPDATE kb_embedding_cache SET vector=? WHERE identity=?")
    .run(other, key);
  release();
  await assert.rejects(repair, /Cached embedding changed/);
  assert.deepEqual(
    Buffer.from(
      f.db
        .prepare("SELECT vector FROM kb_embedding_cache WHERE identity=?")
        .get(key).vector,
    ),
    other,
  );
});

test("the existing opt-in synchronization worker also commits invalidation and journal state before removal", async (t) => {
  const { installApprovalSync, createApprovalSync } =
    await import("./knowledge-approval-sync.mjs");
  const f = await fixture(t),
    b = await f.add();
  await f.start(b);
  const c = b.chunks[0],
    key = collections[b.strategy] + "/" + c.chunk_id,
    payload = structuredClone(f.points.get(key).payload),
    paid = f.calls.embedding;
  installApprovalSync(f.db);
  const worker = createApprovalSync(
    f.db,
    () => f.store,
    () => payload,
    { retryBaseMs: 1 },
  );
  t.after(() => worker.close());
  f.approval(b, c, "EXCLUDED");
  let observed = false;
  f.controls.delete = () => {
    observed = true;
    assert.equal(
      f.db
        .prepare("SELECT verified FROM kb_index_manifest WHERE point=?")
        .get(c.chunk_id).verified,
      0,
    );
    assert(
      f.db
        .prepare("SELECT 1 FROM kb_vector_cleanup WHERE point=?")
        .get(c.chunk_id),
    );
  };
  await worker.step();
  assert(observed);
  assert(!f.points.has(key));
  f.approval(b, c, "APPROVED");
  await worker.step();
  assert(f.points.has(key));
  assert.equal(f.calls.embedding, paid);
  assert.equal(f.index.status().jobs[0].status, "Indexed");
});
