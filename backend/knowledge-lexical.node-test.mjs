import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import { createChunkStore } from "./knowledge-chunk-store.mjs";
import { migrateChunkApproval } from "./knowledge-chunk-approval.mjs";
import { createChunkApprovalService } from "./knowledge-chunk-approval-service.mjs";
import {
  installLexicalIndex,
  lexicalQuery,
  LexicalRetrievalService,
} from "./knowledge-lexical.mjs";
import { sha } from "./knowledge-chunk-integrity.mjs";
import { defaults } from "../shared/knowledge-chunk-config.ts";
import { RagService } from "./knowledge-rag.mjs";
import { createQueryHistory } from "./knowledge-query-history.mjs";
import { validateLexicalSchema } from "./knowledge-lexical-schema.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "d23-lexical-")),
    db = new DatabaseSync(join(dir, "synthetic.sqlite"));
  const documents = createKnowledgeDocuments(db, join(dir, "originals")),
    chunks = createChunkStore(db, documents, undefined, {
      chunkApprovals: true,
    });
  migrateChunkApproval(db);
  const service = new LexicalRetrievalService(db),
    approvals = createChunkApprovalService(db);
  t.after(async () => {
    await chunks.close();
    await documents.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function add(
    texts,
    {
      strategy = "Fixed Size",
      states = [],
      doc = randomUUID(),
      batch = randomUUID(),
    } = {},
  ) {
    const text = texts.join("\n");
    db.prepare(
      `INSERT OR IGNORE INTO knowledge_documents(document_id,original_name,content_hash,title,file_name,file_type,mime_type,file_size,created_at,processing_status,normalized_text)
      VALUES(?,?,?,?,?,'Text','text/plain',?,?,'Ready',?)`,
    ).run(
      doc,
      doc + ".txt",
      sha(doc),
      doc,
      doc + ".txt",
      text.length,
      new Date().toISOString(),
      text,
    );
    db.prepare(
      `INSERT INTO knowledge_batches(batch_id,document_id,strategy,settings,status,active,created_at,source_hash,integrity,summary)
      VALUES(?,?,?,?,'Approved',1,?,?,'Passed',?)`,
    ).run(
      batch,
      doc,
      strategy,
      JSON.stringify(defaults[strategy]),
      new Date().toISOString(),
      sha(text),
      JSON.stringify({ count: texts.length }),
    );
    const items = texts.map((text, i) => ({
      chunk_id: randomUUID(),
      batch_id: batch,
      document_id: doc,
      chunking_strategy: strategy,
      chunk_index: i,
      text,
      content_hash: sha(text),
      source: doc + ".txt",
      title: doc,
      file_name: doc + ".txt",
      section: null,
      page_references: [],
      character_count: text.length,
      start_offset: 0,
      end_offset: text.length,
      actual_overlap: 0,
    }));
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const c of items) {
        db.prepare("INSERT INTO knowledge_chunks VALUES(?,?,?,?,?,?,?)").run(
          c.chunk_id,
          batch,
          c.chunk_index,
          c.content_hash,
          0,
          c.text.length,
          JSON.stringify(c),
        );
        db.prepare(
          "UPDATE knowledge_chunk_approval SET state=? WHERE chunk_id=?",
        ).run(states[c.chunk_index] ?? "APPROVED", c.chunk_id);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return { doc, batch, strategy, items };
  }
  const search = (question, extra = {}) =>
    service.retrieve(
      { question, strategy: "Fixed Size", topK: 20, ...extra },
      {},
    );
  const approval = (b, index, state) =>
    approvals.update({
      document_id: b.doc,
      batch_id: b.batch,
      strategy: b.strategy,
      chunk_id: b.items[index].chunk_id,
      state,
    });
  return { db, documents, chunks, service, add, search, approval };
}

test("installed SQLite supports FTS5, external-content IDs and built-in BM25; empty initialization is idempotent", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.search("anything"), []);
  const schema = f.db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name LIKE 'kb_chunk_fts%' ORDER BY name",
    )
    .all();
  installLexicalIndex(f.db);
  installLexicalIndex(f.db);
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT sql FROM sqlite_schema WHERE name LIKE 'kb_chunk_fts%' ORDER BY name",
      )
      .all(),
    schema,
  );
  const b = f.add(["precise_symbol"]);
  const [result] = f.search("precise_symbol");
  assert.equal(result.chunk_id, b.items[0].chunk_id);
  assert(result.score < 0);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='kb_chunk_fts_content'",
      )
      .get().n,
    0,
  );
});

test("existing chunk backfill and repeated initialization preserve IDs without duplicate text or postings", (t) => {
  const f = fixture(t),
    b = f.add(["backfilled evidence", "second evidence"]);
  f.db.exec(
    "DROP TRIGGER kb_chunk_fts_insert;DROP TRIGGER kb_chunk_fts_delete;DROP TRIGGER kb_chunk_fts_update;DROP TRIGGER kb_chunk_fts_before_update;DROP TABLE kb_chunk_fts",
  );
  installLexicalIndex(f.db);
  installLexicalIndex(f.db);
  assert.equal(f.db.prepare("SELECT count(*) n FROM kb_chunk_fts").get().n, 2);
  assert.deepEqual(
    new Set(f.search("evidence").map((r) => r.chunk_id)),
    new Set(b.items.map((c) => c.chunk_id)),
  );
  f.db.exec("VACUUM");
  assert.equal(f.search("evidence").length, 2);
  f.documents.remove(b.doc);
  assert.deepEqual(f.search("evidence"), []);
});

test("BM25 rewards matching technical identifiers, uses ascending scores and deterministic ID ties", (t) => {
  const f = fixture(t),
    b = f.add([
      "get_user ERR_CACHE-409 v1.2.3 cache miss recovery",
      "get_user catalog terminology",
      "unrelated garden plants",
      "cache cache cache",
      "cache cache cache",
    ]);
  const hits = f.search("get_user ERR_CACHE-409");
  assert.equal(hits[0].chunk_id, b.items[0].chunk_id);
  for (let i = 1; i < hits.length; i++)
    assert(hits[i - 1].score <= hits[i].score);
  for (const query of ["get_user", "ERR_CACHE-409", "v1.2.3", '"cache miss"']) {
    const results = f.search(query);
    assert(results.some((r) => r.chunk_id === b.items[0].chunk_id));
    if (query !== "get_user")
      assert.equal(results[0].chunk_id, b.items[0].chunk_id);
    t.diagnostic(
      JSON.stringify({
        query,
        results: results.map((r) => ({
          chunk: r.chunk_index,
          rank: r.rank,
          bm25: r.score,
          source: r.search_source,
        })),
      }),
    );
  }
  const ties = f
    .search("cache")
    .filter(
      (r) =>
        r.chunk_id === b.items[3].chunk_id ||
        r.chunk_id === b.items[4].chunk_id,
    );
  assert.equal(ties.length, 2);
  assert.equal(ties[0].score, ties[1].score);
  assert.deepEqual(
    ties.map((r) => r.chunk_id),
    b.items
      .slice(3)
      .map((c) => c.chunk_id)
      .sort(),
  );
  assert.equal(f.search("cache", { topK: 1 }).length, 1);
  for (const topK of [0, 21, 1.5, "2"])
    assert.throws(() => f.search("cache", { topK }), /Top K/);
});

test("unicode61 handles English, Russian, punctuation, phrases and literal technical identifiers", (t) => {
  const f = fixture(t),
    b = f.add([
      "Функция получить_пользователя возвращает ошибку КЭШ-409.",
      "Продукт SKU-AB_42 версия 2.7.1.",
      "English café get_user cache miss.",
      "English cache unexpected miss.",
    ]);
  for (const [query, index] of [
    ["ПОЛУЧИТЬ_ПОЛЬЗОВАТЕЛЯ", 0],
    ["КЭШ-409", 0],
    ["SKU-AB_42", 1],
    ["2.7.1", 1],
    ["cafe", 2],
    ['"cache miss"', 2],
  ])
    assert.equal(f.search(query)[0].chunk_id, b.items[index].chunk_id);
  assert.equal(f.search('"cache miss"').length, 1);
  // Punctuation is a boundary, not a raw-byte equality test.
  assert.equal(f.search("get-user")[0].chunk_id, b.items[2].chunk_id);
  assert.deepEqual(f.search("функции"), []); // no Russian stemming
});

test("malformed MATCH syntax and SQL-like input are literal, bounded and parameterized", (t) => {
  const f = fixture(t);
  f.add(["ordinary safe evidence"]);
  for (const query of [
    '"',
    "***",
    "()",
    "{text}:^*",
    "NEAR(a,b)",
    "a OR (b NOT",
    '"unterminated phrase',
    "'); DROP TABLE knowledge_chunks; --",
    "\0\u0001",
    "safe\0evidence",
    '"" OR ""',
  ])
    assert.doesNotThrow(() => f.search(query));
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM knowledge_chunks").get().n,
    1,
  );
  assert.deepEqual(f.search("***"), []);
  assert.throws(() => lexicalQuery("a ".repeat(65)), /64/);
  assert.throws(() => lexicalQuery("x".repeat(8001)), /8000/);
  assert.throws(() => lexicalQuery(" "), /lexical query/);
});

test("documents and strategies are isolated and all scope never needs vector jobs or embeddings", (t) => {
  const f = fixture(t),
    a = f.add(["needle alpha"]),
    b = f.add(["needle beta"]),
    s = f.add(["needle structure"], {
      doc: a.doc,
      strategy: "Structure-based",
    });
  assert.equal(f.search("needle").length, 2);
  assert.equal(
    f.search("needle", { documentIds: [a.doc] })[0].chunk_id,
    a.items[0].chunk_id,
  );
  assert.equal(
    f.search("needle", { strategy: "Structure-based", documentIds: [a.doc] })[0]
      .chunk_id,
    s.items[0].chunk_id,
  );
  for (const documentIds of [[], [a.doc, a.doc], ["unknown"], [1]])
    assert.throws(() => f.search("needle", { documentIds }), /Select eligible/);
  assert.equal(f.search("needle", { documentIds: [b.doc] }).length, 1);
  assert.equal(
    f.db
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name IN ('kb_index_jobs','kb_embedding_cache')",
      )
      .get().n,
    0,
  );
});

test("pending, excluded, reset, retired and non-ready chunks are never eligible; reapproval needs no embedding", (t) => {
  const f = fixture(t),
    b = f.add(["needle approved", "needle pending", "needle excluded"], {
      states: ["APPROVED", "PENDING_APPROVAL", "EXCLUDED"],
    });
  assert.equal(f.search("needle").length, 1);
  f.approval(b, 0, "EXCLUDED");
  assert.deepEqual(f.search("needle"), []);
  f.approval(b, 1, "APPROVED");
  assert.equal(f.search("needle")[0].chunk_id, b.items[1].chunk_id);
  f.approval(b, 1, "PENDING_APPROVAL");
  assert.deepEqual(f.search("needle"), []);
  f.approval(b, 0, "APPROVED");
  f.db
    .prepare("UPDATE knowledge_batches SET active=0 WHERE batch_id=?")
    .run(b.batch);
  assert.deepEqual(f.search("needle"), []);
  f.db
    .prepare("UPDATE knowledge_batches SET active=1 WHERE batch_id=?")
    .run(b.batch);
  f.db
    .prepare(
      "UPDATE knowledge_documents SET processing_status='Failed' WHERE document_id=?",
    )
    .run(b.doc);
  assert.deepEqual(f.search("needle"), []);
});

test("chunk writes and FTS postings roll back together, including updates, deletes and cascades", (t) => {
  const f = fixture(t),
    b = f.add(["oldword evidence"]);
  f.db.exec("BEGIN IMMEDIATE");
  const c = {
    ...b.items[0],
    text: "newword evidence",
    content_hash: sha("newword evidence"),
  };
  f.db
    .prepare(
      "UPDATE knowledge_chunks SET payload=?,content_hash=? WHERE chunk_id=?",
    )
    .run(JSON.stringify(c), c.content_hash, c.chunk_id);
  assert.equal(f.search("newword").length, 1);
  assert.deepEqual(f.search("oldword"), []);
  f.db.exec("ROLLBACK");
  assert.equal(f.search("oldword").length, 1);
  assert.deepEqual(f.search("newword"), []);
  f.db.exec("BEGIN IMMEDIATE");
  f.db
    .prepare("DELETE FROM knowledge_documents WHERE document_id=?")
    .run(b.doc);
  assert.deepEqual(f.search("oldword"), []);
  f.db.exec("ROLLBACK");
  assert.equal(f.search("oldword").length, 1);
  f.db.exec(
    "CREATE TRIGGER synthetic_failure AFTER UPDATE ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'synthetic failure'); END",
  );
  assert.throws(
    () =>
      f.db
        .prepare("UPDATE knowledge_chunks SET payload=? WHERE chunk_id=?")
        .run(JSON.stringify(c), c.chunk_id),
    /synthetic/,
  );
  assert.equal(f.search("oldword").length, 1);
  assert.deepEqual(f.search("newword"), []);
});

test("failed backfill rolls back FTS schema installation and succeeds after repair", (t) => {
  const f = fixture(t),
    b = f.add(["needle"]);
  f.db.exec(
    "DROP TRIGGER kb_chunk_fts_insert;DROP TRIGGER kb_chunk_fts_delete;DROP TRIGGER kb_chunk_fts_update;DROP TRIGGER kb_chunk_fts_before_update;DROP TABLE kb_chunk_fts",
  );
  f.db.prepare("UPDATE knowledge_chunks SET payload=?").run("invalid JSON");
  assert.throws(() => installLexicalIndex(f.db));
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM sqlite_schema WHERE name='kb_chunk_fts'")
      .get().n,
    0,
  );
  f.db
    .prepare("UPDATE knowledge_chunks SET payload=?")
    .run(JSON.stringify(b.items[0]));
  installLexicalIndex(f.db);
  assert.equal(f.search("needle").length, 1);
});

test("successful regeneration removes old postings, leaves new chunks Pending and isolates another strategy", async (t) => {
  const f = fixture(t),
    b = f.add(["original evidence and a precise_function symbol."]),
    s = f.add(["original structure evidence"], {
      doc: b.doc,
      strategy: "Structure-based",
    });
  f.chunks.generate(b.doc, b.strategy, {
    ...defaults[b.strategy],
    size: 20,
    overlap: 0,
  });
  await f.chunks.idle();
  assert.deepEqual(f.search("original"), []);
  assert.equal(
    f.search("original", { strategy: s.strategy })[0].chunk_id,
    s.items[0].chunk_id,
  );
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM kb_lexical_rows WHERE chunk_id=?")
      .get(b.items[0].chunk_id).n,
    0,
  );
  const batch = f.chunks
    .list()
    .find((b) => b.strategy === "Fixed Size" && b.active);
  assert.equal(batch.status, "Pending Approval");
  f.chunks.approve(batch.batch_id);
  assert(
    f.search("original").length > 0,
    JSON.stringify(
      f.db
        .prepare(
          "SELECT c.chunk_id,json_extract(payload,'$.text') text,a.state FROM knowledge_chunks c JOIN knowledge_chunk_approval a USING(chunk_id) WHERE batch_id=?",
        )
        .all(batch.batch_id),
    ),
  );
});

test("failed regeneration rolls back retirement, postings and approvals; document deletion removes both strategies", async (t) => {
  const f = fixture(t),
    b = f.add(["original needle evidence to preserve."]);
  f.add(["needle structure"], { doc: b.doc, strategy: "Structure-based" });
  f.db.exec(
    "CREATE TRIGGER synthetic_generation_failure BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'synthetic generation failure'); END",
  );
  f.chunks.generate(b.doc, b.strategy, {
    ...defaults[b.strategy],
    size: 20,
    overlap: 0,
  });
  await f.chunks.idle();
  assert.equal(f.search("needle")[0].chunk_id, b.items[0].chunk_id);
  assert.equal(f.db.prepare("SELECT count(*) n FROM kb_chunk_fts").get().n, 2);
  f.documents.remove(b.doc);
  assert.equal(f.db.prepare("SELECT count(*) n FROM kb_chunk_fts").get().n, 0);
  assert.deepEqual(f.search("needle"), []);
  assert.deepEqual(f.search("needle", { strategy: "Structure-based" }), []);
});

test("Q&A uses lexical context and guarded dispatch, preserves BM25 history after deletion and charges no embedding cost", async (t) => {
  const f = fixture(t),
    b = f.add(["precise_function returns ERR_CACHE-409."]),
    history = createQueryHistory(f.db);
  let sent,
    calls = 0;
  const adapter = {
    dispatchGuardSupported: true,
    context: { assess: async () => ({ tokens: 10, limit: 1000 }) },
    complete: ({ messages, dispatchGuard, onMeter }) =>
      dispatchGuard(async () => {
        sent = messages;
        calls++;
        await onMeter({
          actualInputTokens: 10,
          actualOutputTokens: 3,
          estimatedRequestCost: 0.001,
        });
        return { text: JSON.stringify({outcome:"answer",answer:"ERR_CACHE-409 [S1]",quotations:[{ref:"S1",text:"ERR_CACHE-409"}]}) };
      }),
  };
  const never = () => {
    throw Error("vector or embedding service accessed");
  };
  const rag = new RagService(
    { retrieve: never },
    async () => adapter,
    undefined,
    history,
    f.service,
  );
  const q = {
    question: "precise_function",
    enabled: true,
    retrievalMode: "lexical",
    strategy: "Fixed Size",
    topK: 5,
    threshold: 0.99,
    provider: "openai",
    model: "mock",
  };
  const result = await rag.ask(q);
  assert.equal(result.status, 200);
  assert.equal(calls, 1);
  assert(JSON.stringify(sent).includes("precise_function"));
  assert.equal(result.body.stats.embeddingModel, null);
  assert.equal(result.body.stats.embeddingCost, 0);
  assert.equal(result.body.stats.totalCost, 0.001);
  assert.equal(result.body.stats.threshold, null);
  assert.equal(result.body.sources[0].search_source, "lexical");
  const id = f.db.prepare("SELECT id FROM knowledge_query_history").get().id;
  f.documents.remove(b.doc);
  const saved = history.read(id);
  assert.equal(saved.request.retrievalMode, "lexical");
  assert.equal(saved.result.stats.totalCost, 0.001);
  assert.equal(saved.result.stats.embeddingCost, 0);
  assert.equal(saved.result.sources[0].text, b.items[0].text);
  assert(saved.result.sources[0].bm25_score < 0);
  assert.equal((await rag.ask(q)).body.insufficient, true);
  assert.equal(calls, 1);
});

test("history clearing preserves real knowledge tables and snapshots survive regeneration and document deletion", async (t) => {
  const f=fixture(t),batch=f.add(["historical_function original evidence"]),history=createQueryHistory(f.db);
  const adapter={dispatchGuardSupported:true,context:{assess:async()=>({tokens:1,limit:1000})},complete:({dispatchGuard})=>dispatchGuard(()=>Promise.resolve({text:JSON.stringify({outcome:'answer',answer:'Evidence [S1]',quotations:[{ref:'S1',text:'historical_function original evidence'}]})}))};
  const rag=new RagService({},async()=>adapter,undefined,history,f.service);
  await rag.ask({question:'historical_function',enabled:true,retrievalMode:'lexical',strategy:'Fixed Size',topK:5,threshold:null,provider:'openai',model:'mock'});
  const row=history.list().items[0];assert.equal(row.result.candidates[0].text,batch.items[0].text);assert.equal(row.result.candidates[0].ref,'S1');
  const tables=()=>Object.fromEntries(f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name!='knowledge_query_history' ORDER BY name").all().map(({name})=>[name,f.db.prepare('SELECT * FROM "'+name+'"').all()]));
  const before=tables();assert.equal(history.clear().deleted,1);assert.deepEqual(tables(),before);
  // Restore a synthetic snapshot to verify independence through both lifecycle changes.
  const id=history.begin({...row.request,question:'Preserve snapshot'});history.finish(id,row.result);
  const snapshot=history.read(id).result;assert.equal(snapshot.quotationValidation.confirmed[0].text,'historical_function original evidence');
  f.chunks.generate(batch.doc,batch.strategy,{...defaults[batch.strategy],size:20,overlap:0});await f.chunks.idle();
  assert.deepEqual(history.read(id).result,snapshot);f.documents.remove(batch.doc);assert.deepEqual(history.read(id).result,snapshot);
  assert.equal(history.read(id).result.candidates[0].text,'historical_function original evidence');
});

test("lexical context is rebuilt after exclusion and dispatch rejects later approval changes", async (t) => {
  const f = fixture(t),
    b = f.add(["needle first", "needle second"]);
  let assess = 0,
    sent;
  const adapter = {
    dispatchGuardSupported: true,
    context: {
      assess: async () => {
        if (++assess === 1) f.approval(b, 0, "EXCLUDED");
        return { tokens: 10, limit: 1000 };
      },
    },
    complete: ({ messages, dispatchGuard }) =>
      dispatchGuard(() => {
        sent = messages;
        return Promise.resolve({ text: "Supported [S1]" });
      }),
  };
  const q = {
    question: "needle",
    enabled: true,
    retrievalMode: "lexical",
    strategy: b.strategy,
    topK: 5,
    threshold: null,
    provider: "openai",
    model: "mock",
  };
  const result = await new RagService(
    null,
    async () => adapter,
    undefined,
    null,
    f.service,
  ).ask(q);
  assert.equal(result.status, 200);
  assert(!JSON.stringify(sent).includes("needle first"));
  assert(JSON.stringify(sent).includes("needle second"));
  const sources = f.search("needle");
  f.approval(b, 1, "EXCLUDED");
  let invoked = false;
  assert.throws(
    () =>
      f.service.approvalEligibility.dispatch(sources, null, null, () => {
        invoked = true;
      }),
    /approval changed/,
  );
  assert.equal(invoked, false);
});

test("an FTS synchronization failure aborts chunk insertion, and approval rollback preserves eligibility", (t) => {
  const f = fixture(t),
    b = f.add(["needle original"]);
  const c = {
    ...b.items[0],
    chunk_id: randomUUID(),
    chunk_index: 1,
    text: "neverpublished",
    content_hash: sha("neverpublished"),
  };
  f.db.exec(
    "CREATE TRIGGER synthetic_fts_failure BEFORE INSERT ON kb_lexical_rows BEGIN SELECT RAISE(ABORT,'synthetic index failure');END",
  );
  assert.throws(
    () =>
      f.db
        .prepare("INSERT INTO knowledge_chunks VALUES(?,?,?,?,?,?,?)")
        .run(
          c.chunk_id,
          c.batch_id,
          1,
          c.content_hash,
          0,
          c.text.length,
          JSON.stringify(c),
        ),
    /synthetic index failure/,
  );
  assert.equal(
    f.db
      .prepare("SELECT count(*) n FROM knowledge_chunks WHERE chunk_id=?")
      .get(c.chunk_id).n,
    0,
  );
  assert.deepEqual(f.search("neverpublished"), []);
  f.db.exec("DROP TRIGGER synthetic_fts_failure;BEGIN IMMEDIATE");
  f.db
    .prepare(
      "UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?",
    )
    .run(b.items[0].chunk_id);
  assert.deepEqual(f.search("needle"), []);
  f.db.exec("ROLLBACK");
  assert.equal(f.search("needle").length, 1);
  f.db.exec(
    "INSERT INTO kb_chunk_fts(kb_chunk_fts,rank) VALUES('integrity-check',1)",
  );
});

test("dispatch holds the SQLite write lock through transport invocation and releases it on failure", (t) => {
  const f = fixture(t),
    b = f.add(["needle"]),
    path = f.db.prepare("PRAGMA database_list").get().file,
    writer = new DatabaseSync(path);
  t.after(() => writer.close());
  const sources = f.search("needle");
  let invoked = 0;
  f.service.approvalEligibility.dispatch(sources, null, null, () => {
    assert.throws(
      () =>
        writer
          .prepare(
            "UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?",
          )
          .run(b.items[0].chunk_id),
      /locked/,
    );
    invoked++;
  });
  assert.equal(invoked, 1);
  assert.throws(
    () =>
      f.service.approvalEligibility.dispatch(sources, null, null, () => {
        throw Error("synthetic transport failure");
      }),
    /synthetic transport/,
  );
  f.approval(b, 0, "EXCLUDED");
  assert.deepEqual(f.search("needle"), []);
});

test("interrupted lexical trigger installation rebuilds missing postings idempotently", (t) => {
  const f = fixture(t),
    b = f.add(["needle"]);
  f.db.exec("DROP TRIGGER kb_chunk_fts_insert");
  const c = {
    ...b.items[0],
    chunk_id: randomUUID(),
    chunk_index: 1,
    text: "newlystored",
    content_hash: sha("newlystored"),
  };
  f.db
    .prepare("INSERT INTO knowledge_chunks VALUES(?,?,?,?,?,?,?)")
    .run(
      c.chunk_id,
      c.batch_id,
      1,
      c.content_hash,
      0,
      c.text.length,
      JSON.stringify(c),
    );
  f.db
    .prepare(
      "UPDATE knowledge_chunk_approval SET state='APPROVED' WHERE chunk_id=?",
    )
    .run(c.chunk_id);
  assert.deepEqual(f.search("newlystored"), []);
  installLexicalIndex(f.db);
  installLexicalIndex(f.db);
  assert.equal(f.search("newlystored")[0].chunk_id, c.chunk_id);
  f.db.exec(
    "INSERT INTO kb_chunk_fts(kb_chunk_fts,rank) VALUES('integrity-check',1)",
  );
});

test("history keeps lexical scores separate from vector similarity statistics", (t) => {
  const f = fixture(t),
    history = createQueryHistory(f.db);
  for (const [retrievalMode, score] of [
    ["vector", 0.9],
    ["lexical", -1.7],
  ]) {
    const id = history.begin({
      question: "needle",
      enabled: true,
      retrievalMode,
      strategy: "Fixed Size",
      provider: "openai",
      model: "mock",
      topK: 1,
      threshold: null,
    });
    history.finish(id, {
      answer: "a",
      sources: [{ chunk_id: "synthetic", score, search_source: retrievalMode }],
      stats: {
        enabled: true,
        retrievalMode,
        retrieved: 1,
        llmMs: 1,
        llmCost: 0.1,
        embeddingCost: 0,
        totalCost: 0.1,
      },
    });
  }
  const modes = history.overview().modes;
  assert.equal(
    modes.find((m) => m.mode === "Fixed Size").average_similarity,
    0.9,
  );
  assert.equal(
    modes.find((m) => m.mode === "Lexical · Fixed Size").average_similarity,
    null,
  );
  assert.equal(
    modes.find((m) => m.mode === "Lexical · Fixed Size").measured_similarity,
    0,
  );
});

test("normal initialization rejects a same-name no-op lexical trigger", (t) => {
  const f = fixture(t);
  f.add(["needle"]);
  f.db.exec(
    "DROP TRIGGER kb_chunk_fts_insert;CREATE TRIGGER kb_chunk_fts_insert AFTER INSERT ON knowledge_chunks BEGIN SELECT 1;END",
  );
  assert.throws(
    () => installLexicalIndex(f.db),
    /lexical schema is incompatible/i,
  );
});

test("a missing mapping table is backfilled before existing postings can be used", (t) => {
  const f = fixture(t),
    b = f.add(["needle"]);
  f.db.exec("DROP TABLE kb_lexical_rows");
  installLexicalIndex(f.db);
  assert.equal(f.search("needle")[0]?.chunk_id, b.items[0].chunk_id);
  f.db.exec(
    "INSERT INTO kb_chunk_fts(kb_chunk_fts,rank) VALUES('integrity-check',1)",
  );
});

test("payload updates preserve the lower mapping ID and roll back postings together", (t) => {
  const f = fixture(t),
    b = f.add(["oldterm first", "unrelated second"]),
    c = b.items[0];
  const id = () =>
      f.db
        .prepare("SELECT id FROM kb_lexical_rows WHERE chunk_id=?")
        .get(c.chunk_id).id,
    original = id();
  const update = (text) =>
    f.db
      .prepare(
        "UPDATE knowledge_chunks SET payload=?,content_hash=? WHERE chunk_id=?",
      )
      .run(
        JSON.stringify({ ...c, text, content_hash: sha(text) }),
        sha(text),
        c.chunk_id,
      );
  update("newterm first");
  assert.equal(id(), original);
  assert.deepEqual(f.search("oldterm"), []);
  assert.equal(f.search("newterm")[0].chunk_id, c.chunk_id);
  f.db.exec("BEGIN IMMEDIATE");
  update("temporaryterm");
  assert.equal(id(), original);
  assert.equal(f.search("temporaryterm").length, 1);
  f.db.exec("ROLLBACK");
  assert.equal(id(), original);
  assert.equal(f.search("newterm").length, 1);
  assert.deepEqual(f.search("temporaryterm"), []);
});

const lexicalMutations = [
  ...["insert", "delete", "before_update", "update"].map(
    (suffix) =>
      `DROP TRIGGER kb_chunk_fts_${suffix};CREATE TRIGGER kb_chunk_fts_${suffix} AFTER INSERT ON knowledge_chunks BEGIN SELECT 1;END`,
  ),
  "DROP TABLE kb_chunk_fts;CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='knowledge_chunks',content_rowid='id',tokenize='unicode61')",
  "DROP TABLE kb_chunk_fts;CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='kb_lexical_content',content_rowid='rowid',tokenize='unicode61')",
  "DROP TABLE kb_chunk_fts;CREATE VIRTUAL TABLE kb_chunk_fts USING fts5(text,content='kb_lexical_content',content_rowid='id',tokenize='porter')",
  "DROP VIEW kb_lexical_content;CREATE VIEW kb_lexical_content AS SELECT id,'wrong content' text FROM kb_lexical_rows",
  "DROP INDEX kb_lexical_chunk;CREATE INDEX kb_lexical_chunk ON kb_lexical_rows(chunk_id)",
  "DROP INDEX kb_lexical_chunk;CREATE UNIQUE INDEX kb_lexical_chunk ON kb_lexical_rows(chunk_id COLLATE NOCASE)",
  "DROP TABLE kb_lexical_rows;CREATE TABLE kb_lexical_rows(id INTEGER,chunk_id TEXT NOT NULL REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE)",
  "DROP TABLE kb_lexical_rows;CREATE TABLE kb_lexical_rows(id INTEGER PRIMARY KEY,chunk_id TEXT NOT NULL REFERENCES knowledge_chunks(chunk_id) ON DELETE NO ACTION)",
];
for (const [i, mutation] of lexicalMutations.entries())
  test(`lexical contract rejects incompatible definition ${i + 1} without changing authoritative records`, (t) => {
    const f = fixture(t),
      b = f.add(["needle unchanged"]);
    const history = createQueryHistory(f.db);
    history.begin({
      question: "synthetic history",
      provider: "openai",
      model: "mock",
      enabled: false,
    });
    f.db.exec(
      "CREATE TABLE kb_embedding_cache(identity TEXT PRIMARY KEY,vector BLOB NOT NULL);INSERT INTO kb_embedding_cache VALUES('synthetic',x'0102')",
    );
    const records = () =>
      [
        "knowledge_documents",
        "knowledge_batches",
        "knowledge_chunks",
        "knowledge_chunk_approval",
        "kb_embedding_cache",
        "knowledge_query_history",
      ].map((name) =>
        f.db.prepare("SELECT * FROM " + name + " ORDER BY rowid").all(),
      );
    f.db.exec(mutation);
    const before = records(),
      schema = f.db
        .prepare("SELECT name,sql FROM sqlite_schema ORDER BY name")
        .all();
    assert.throws(
      () => validateLexicalSchema(f.db),
      /lexical schema is incompatible/i,
    );
    assert.throws(
      () => installLexicalIndex(f.db),
      /lexical schema is incompatible/i,
    );
    assert.deepEqual(records(), before);
    assert.deepEqual(
      f.db.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name").all(),
      schema,
    );
  });

test("populated pre-lexical databases backfill all derived objects exactly once", (t) => {
  const f = fixture(t),
    b = f.add(["backfillneedle", "anotherneedle"]);
  f.db.exec(
    "DROP TRIGGER kb_chunk_fts_insert;DROP TRIGGER kb_chunk_fts_delete;DROP TRIGGER kb_chunk_fts_before_update;DROP TRIGGER kb_chunk_fts_update;DROP TABLE kb_chunk_fts;DROP VIEW kb_lexical_content;DROP TABLE kb_lexical_rows",
  );
  installLexicalIndex(f.db);
  installLexicalIndex(f.db);
  validateLexicalSchema(f.db);
  assert.equal(f.search("backfillneedle")[0].chunk_id, b.items[0].chunk_id);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM kb_lexical_rows").get().n,
    2,
  );
  f.db.exec(
    "INSERT INTO kb_chunk_fts(kb_chunk_fts,rank) VALUES('integrity-check',1)",
  );
});

test("known prior update triggers upgrade atomically; a failed backfill restores the old schema and IDs", (t) => {
  const f = fixture(t),
    b = f.add(["needle first", "needle second"]);
  const beforeSql = f.db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='kb_chunk_fts_before_update'",
    )
    .get().sql;
  const afterSql = f.db
    .prepare("SELECT sql FROM sqlite_schema WHERE name='kb_chunk_fts_update'")
    .get().sql;
  const legacyBefore = beforeSql.replace(
    /END\s*$/,
    "DELETE FROM kb_lexical_rows WHERE chunk_id=OLD.chunk_id; END",
  );
  const legacyAfter = afterSql.replace(
    /UPDATE kb_lexical_rows[^;]+;/,
    "INSERT INTO kb_lexical_rows(chunk_id) VALUES(NEW.chunk_id);",
  );
  f.db.exec(
    "DROP TRIGGER kb_chunk_fts_before_update;DROP TRIGGER kb_chunk_fts_update;" +
      legacyBefore +
      ";" +
      legacyAfter,
  );
  assert.throws(() => validateLexicalSchema(f.db), /incompatible/);
  const ids = f.db.prepare("SELECT * FROM kb_lexical_rows ORDER BY id").all();
  f.db.exec(
    "CREATE TRIGGER synthetic_backfill_failure BEFORE INSERT ON kb_lexical_rows BEGIN SELECT RAISE(ABORT,'synthetic backfill failure');END",
  );
  const schema = f.db
    .prepare("SELECT name,sql FROM sqlite_schema ORDER BY name")
    .all();
  assert.throws(() => installLexicalIndex(f.db), /synthetic backfill/);
  assert.deepEqual(
    f.db.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name").all(),
    schema,
  );
  assert.deepEqual(
    f.db.prepare("SELECT * FROM kb_lexical_rows ORDER BY id").all(),
    ids,
  );
  f.db.exec("DROP TRIGGER synthetic_backfill_failure");
  installLexicalIndex(f.db);
  installLexicalIndex(f.db);
  validateLexicalSchema(f.db);
  assert.deepEqual(
    f.db.prepare("SELECT * FROM kb_lexical_rows ORDER BY id").all(),
    ids,
  );
  assert.equal(f.search("needle").length, 2);
  assert.equal(f.search("first")[0].chunk_id, b.items[0].chunk_id);
  f.db.exec(
    "INSERT INTO kb_chunk_fts(kb_chunk_fts,rank) VALUES('integrity-check',1)",
  );
});

test("an actual chunk-key change updates the mapping key while retaining its integer identity", (t) => {
  const f = fixture(t),
    b = f.add(["oldkeyterm", "other"]),
    c = b.items[0],
    next = {
      ...c,
      chunk_id: randomUUID(),
      text: "newkeyterm",
      content_hash: sha("newkeyterm"),
    };
  const before = f.db
    .prepare("SELECT id FROM kb_lexical_rows WHERE chunk_id=?")
    .get(c.chunk_id).id;
  f.db.exec("BEGIN IMMEDIATE;PRAGMA defer_foreign_keys=ON");
  f.db
    .prepare(
      "UPDATE knowledge_chunks SET chunk_id=?,payload=?,content_hash=? WHERE chunk_id=?",
    )
    .run(next.chunk_id, JSON.stringify(next), next.content_hash, c.chunk_id);
  f.db
    .prepare("UPDATE knowledge_chunk_approval SET chunk_id=? WHERE chunk_id=?")
    .run(next.chunk_id, c.chunk_id);
  f.db.exec("COMMIT");
  assert.equal(
    f.db
      .prepare("SELECT id FROM kb_lexical_rows WHERE chunk_id=?")
      .get(next.chunk_id).id,
    before,
  );
  assert.deepEqual(f.search("oldkeyterm"), []);
  assert.equal(f.search("newkeyterm")[0].chunk_id, next.chunk_id);
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
  f.db.exec(
    "INSERT INTO kb_chunk_fts(kb_chunk_fts,rank) VALUES('integrity-check',1)",
  );
});
