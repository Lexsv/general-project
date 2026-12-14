import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { createIndexService } from "./knowledge-index.mjs";
import { indexRoutes } from "./knowledge-index-routes.mjs";
import {
  selectModel,
  inputTokens,
  embeddingGroups,
  createEmbeddingProvider,
  configuredEmbedding,
  collectionForEmbedding,
  OpenAIEmbeddingProvider,
  vectorValid,
} from "./knowledge-embeddings.mjs";
import { QdrantVectorStore } from "./knowledge-vector-store.mjs";
import { DocumentProblem } from "./knowledge-extraction.mjs";
import { sha } from "./knowledge-chunk-integrity.mjs";
import { createOllamaProvider } from "./ollama-provider.mjs";
import { RetrievalService } from "./knowledge-retrieval.mjs";
import { ConversationalRag } from "./conversational-rag.mjs";
import { ragConfig } from "../shared/knowledge-rag-config.ts";
import {
  defaultEmbeddingModel as model,
  collections,
} from "../shared/embedding-config.ts";
const p = selectModel(model),
  strategy = "Fixed Size",
  name = collections[strategy];
const vector = () => [1, ...Array(1535).fill(0)];
test("OpenAI discovers only embedding models and validates order, dimension, model and optional reported usage", async () => {
  let body;
  const transport = {
    discoverOpenAI: async () => ({
      status: 200,
      body: { ids: ["gpt-4o", model, "text-embedding-ada-002"] },
    }),
    embedOpenAI: async () => ({ status: 200, body }),
  };
  const provider = new OpenAIEmbeddingProvider(transport);
  assert.deepEqual(await provider.discover(), [
    model,
    "text-embedding-ada-002",
  ]);
  body = {
    model,
    data: [{ index: 0, embedding: vector() }],
    usage: { prompt_tokens: 6 },
  };
  const probe = await provider.verify(p);
  assert.equal(probe.cost, 0.00000012);
  assert.equal(probe.actualTokens, 6);
  assert.equal(probe.dimensions, 1536);
  body = {
    model,
    data: [
      { index: 1, embedding: vector().reverse() },
      { index: 0, embedding: vector() },
    ],
  };
  const r = await provider.embedBatch(p, ["a", "b"]);
  assert.equal(r.tokens, null);
  assert.equal(r.vectors[0][0], 1);
  for (const bad of [
    { ...body, model: "wrong" },
    { model, data: [{ index: 0, embedding: [1] }] },
    { model, data: [{ index: 0, embedding: [NaN, ...vector().slice(1)] }] },
    { model, data: [{ index: 1, embedding: vector() }] },
  ]) {
    body = bad;
    await assert.rejects(provider.embedOne(p, "x"));
  }
  transport.embedOpenAI = async () => ({ status: 403 });
  await assert.rejects(provider.embedOne(p, "text"), /HTTP 403/);
  assert.throws(() => selectModel("gpt-4o"));
  assert.throws(() => embeddingGroups([{ tokens: 8192 }]));
  assert.equal(embeddingGroups(Array(65).fill({ tokens: 1 })).length, 2);
  assert.ok(inputTokens("Café 東京") > 0);
  assert.ok(!vectorValid(Array(1536).fill(0), 1536));
});
test("official client adapter requires exact collection contract, never replaces incompatible collections", async () => {
  let exists = false,
    config,
    count = 0;
  const client = {
    collectionExists: async () => ({ exists }),
    createCollection: async (n, x) => {
      exists = true;
      count++;
      config = { params: { vectors: x.vectors }, metadata: x.metadata };
    },
    getCollection: async () => ({ config, points_count: 0, status: "green" }),
  };
  const store = new QdrantVectorStore(client);
  await assert.rejects(store.collection(name, p), /missing/);
  await store.collection(name, p, true);
  await store.collection(name, p, true);
  assert.equal(count, 1);
  await assert.rejects(
    store.collection(name, selectModel("text-embedding-ada-002"), true),
    /incompatible/,
  );
  config.metadata = null;
  await assert.rejects(store.collection(name, p, true), /incompatible/);
  assert.equal(count, 1);
  client.collectionExists = async () => {
    throw Object.assign(Error("private service error"), { status: 403 });
  };
  await assert.rejects(
    store.collection(name, p),
    (e) => e.message.includes("403") && !e.message.includes("private"),
  );
});
function setup(options = {}, embeddingProvider) {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "PRAGMA foreign_keys=ON; CREATE TABLE knowledge_documents(document_id TEXT PRIMARY KEY,processing_status TEXT,file_name TEXT);CREATE TABLE knowledge_batches(batch_id TEXT PRIMARY KEY,document_id TEXT REFERENCES knowledge_documents ON DELETE CASCADE,active INTEGER,integrity TEXT,status TEXT,source_hash TEXT,strategy TEXT,error TEXT); CREATE TABLE knowledge_chunks(chunk_id TEXT PRIMARY KEY,batch_id TEXT REFERENCES knowledge_batches ON DELETE CASCADE,payload TEXT,content_hash TEXT,chunk_index INTEGER);",
  );
  const batches = new Map(),
    points = new Map();
  const provider = {
    calls: 0,
    verify: async () => ({ ...p, actualTokens: 6, cost: 0.00000012 }),
    discover: async () => [model],
    async embedBatch(p, inputs) {
      this.calls++;
      return {
        vectors: inputs.map(vector),
        model: p.model,
        tokens: inputs.length * 2,
        durationMs: 7,
      };
    },
  };
  function add(docId, words, strat = strategy) {
    const id = randomUUID();
    db.prepare(
      "INSERT OR IGNORE INTO knowledge_documents(document_id,processing_status) VALUES(?,'Ready')",
    ).run(docId);
    db.prepare(
      "INSERT INTO knowledge_batches(batch_id,document_id,active,integrity,status,source_hash,strategy) VALUES(?,?,1,'Passed','Approved',?,?)",
    ).run(id, docId, sha(words.join("")),strat);
    const b = {
      batch_id: id,
      document_id: docId,
      source_hash: sha(words.join("")),
      strategy: strat,
      chunks: words.map((text, i) => ({
        chunk_id: randomUUID(),
        batch_id: id,
        document_id: docId,
        chunking_strategy: strat,
        chunk_index: i,
        text,
        source: "upload",
        title: "Sample",
        section: null,
        file_name: "sample.md",
        character_count: text.length,
        start_offset: i,
        end_offset: i + text.length,
        actual_overlap: 0,
        content_hash: sha(text),
        page_references: [],
      })),
    };
    for (const chunk of b.chunks) db.prepare("INSERT INTO knowledge_chunks VALUES(?,?,?,?,?)").run(chunk.chunk_id,id,JSON.stringify(chunk),chunk.content_hash,chunk.chunk_index);
    batches.set(id, b);
    return b;
  }
  const store = {
    collection: async (n, pr) => {
      if (pr.model !== model) throw new DocumentProblem("incompatible", 409);
    },
    get: async (n, ids) => ids.map((i) => points.get(n + i)).filter(Boolean),
    async put(n, ps) {
      for (const pt of ps) points.set(n + pt.id, structuredClone(pt));
      if (this.fail) throw new DocumentProblem("Qdrant unavailable", 503);
    },
    async verify(n, ps, pr, id) {
      for (const pt of ps) {
        const v = points.get(n + pt.id);
        if (
          v?.payload.content_hash !== pt.payload.content_hash ||
          v?.payload.batch_id !== id ||
          !vectorValid(v?.vector, pr.dimensions)
        )
          throw new DocumentProblem("Missing point", 409);
      }
    },
    async removeOwned(n, ids, owner) {
      if (this.deleteFailure)
        throw new DocumentProblem("Removal unavailable", 503);
      for (const id of ids) {
        const v = points.get(n + id);
        if (v) assert.equal(v.payload.batch_id, owner.batch_id);
        points.delete(n + id);
      }
    },
  };
  const approved = {
    approvedBatch(id) {
      const row = db
        .prepare(
          "SELECT * FROM knowledge_batches WHERE batch_id=? AND active=1 AND integrity='Passed' AND status='Approved'",
        )
        .get(id);
      if (!row) throw new DocumentProblem("Approval required", 409);
      return batches.get(id);
    },
  };
  const open = () => createIndexService(db, approved, embeddingProvider ?? provider, () => store, options);
  let service = open();
  async function start(b) {
    const q = await service.quote(b.strategy, [b.batch_id], model);
    const result = service.confirm(q.ticket);
    await service.idle();
    return result;
  }
  return {
    db,
    provider,
    store,
    points,
    add,
    start,
    get service() {
      return service;
    },
    async reopen() {
      await service.close();
      service = open();
    },
  };
}

test("local Ollama indexing, vector search and conversational RAG share one embedding space and preserve cloud points", async t => {
  const assignment = { providerId: "ollama", modelId: "nomic-embed-text:latest" };
  const calls = [];
  let digest = "initial", reported = assignment.modelId, vectorSize = 3;
  const ollama = createOllamaProvider({ baseUrl: "http://127.0.0.1:11434", fetcher: async (url, options) => {
    assert.equal(new URL(url).origin, "http://127.0.0.1:11434");
    const body = options.body && JSON.parse(options.body);
    const path = new URL(url).pathname;
    calls.push({ path, body });
    if (path === "/api/tags") return Response.json({ models: [{ name: assignment.modelId, digest }] });
    assert.equal(body.model, assignment.modelId);
    if (path === "/api/show") return Response.json({ capabilities: ["embedding"], model_info: {
      "general.architecture": "fixture", "fixture.embedding_length": 2,
    }});
    assert.equal(path, "/api/embed");
    assert.equal(body.truncate, false);
    return Response.json({ model: reported, embeddings: body.input.map(() => Array(vectorSize).fill(0.2)), prompt_eval_count: 4 });
  }});
  const forbidden = () => assert.fail("Unexpected OpenAI discovery or inference");
  const provider = createEmbeddingProvider({ discoverOpenAI: forbidden, embedOpenAI: forbidden }, ollama);
  const f = setup({}, provider);
  t.after(async () => { await f.service.close(); f.db.close(); });
  const batch = f.add("northline-fixture", ["Northline fixture inspection requires a torque check."]);
  const chunk = batch.chunks[0];
  const resolveEmbedding = selection => configuredEmbedding(selection, ollama);
  const local = await resolveEmbedding(assignment), collection = collectionForEmbedding(strategy, local);
  assert.equal(local.dimensions, 3);
  assert.deepEqual(await f.service.discover("ollama"), [local.model]);
  assert.notEqual(collection, name);
  let initialized = false;
  f.store.collection = async (named, profile, create, allowMissing) => {
    assert.equal(named, collection);
    assert.deepEqual(profile, local);
    if (create) initialized = true;
    if (!initialized && allowMissing) return null;
    assert(initialized);
    return { name: collection };
  };
  f.store.search = async (named, vector, ids, _limit, _threshold, docs) => {
    assert.equal(named, collection);
    assert(vectorValid(vector, local.dimensions));
    assert.deepEqual(ids, [batch.batch_id]);
    assert.deepEqual(docs, [batch.document_id]);
    return [{ id: chunk.chunk_id, score: 0.95 }];
  };
  const oldPoint = { id: chunk.chunk_id, payload: { embedding_provider: "openai" } };
  f.points.set(name + chunk.chunk_id, oldPoint);
  assert.equal((await f.service.inspectEmbeddings(batch.batch_id, [chunk.chunk_id], local.model))[chunk.chunk_id].status, "missing");
  assert.equal((await f.service.verify(local.model)).cost, 0);
  const quote = await f.service.quote(strategy, [batch.batch_id], local.model);
  assert.equal(quote.cost, 0);
  assert.equal(initialized, false);
  const { jobs } = f.service.confirm(quote.ticket, local.model);
  await f.service.idle();
  assert.equal(f.service.status().jobs.find(job => job.id === jobs[0]).status, "Indexed");
  assert.deepEqual(f.points.get(name + chunk.chunk_id), oldPoint);
  assert(f.points.has(collection + chunk.chunk_id));
  await f.reopen();

  const retrieval = new RetrievalService(f.service, provider, () => f.store, { resolveEmbedding });
  const { topK, vectorTopK, lexicalTopK, finalTopK, threshold } = ragConfig;
  const rag = { enabled: true, queryAnalysis: false, strategy, retrievalMode: "vector", documentIds: [batch.document_id], topK, vectorTopK, lexicalTopK, finalTopK, threshold };
  const query = { ...rag, question: "What inspection does Northline require?" };
  const stats = {};
  const sources = await retrieval.retrieve({ ...query, embeddingAssignment: assignment }, stats);
  assert.equal(sources[0].ref, "S1");
  assert.equal(sources[0].chunk_id, chunk.chunk_id);
  assert.equal(stats.embeddingCost, 0);
  const answerAdapter = { context: { assess: async () => ({ tokens: 20, limit: 1000 }) } };
  const conversation = new ConversationalRag({ retrieval, adapter: async () => answerAdapter }, {
    turnId: randomUUID(), rag, provider: "ollama", model: "fixture-chat:latest", question: query.question, embeddingAssignment: assignment,
  });
  const response = await conversation.complete({ messages: [{ role: "user", content: query.question }], tools: [] }, async request => {
    assert(request.messages.at(-1).content.includes(chunk.text));
    return { text: JSON.stringify({ outcome: "answer", answer: "The inspection requires a torque check [S1].", quotations: [{ ref: "S1", text: "a torque check" }] }) };
  }, answerAdapter);
  assert.match(response.text, /\[S1\]/);
  assert.equal(calls.filter(({path}) => path === "/api/embed").length, 5);

  digest = "replacement";
  vectorSize = 4;
  await assert.rejects(retrieval.retrieve({ ...query, embeddingAssignment: assignment }, {}), /incompatible embedding assignment/);
  await assert.rejects(provider.embedOne(local, "test"), /recorded embedding dimensions/);
  digest = "initial";
  vectorSize = 3;
  assert.deepEqual(await resolveEmbedding(assignment), local);
  reported = "other-model:latest";
  await assert.rejects(provider.embedOne(local, "test"), /mismatched embedding model/);
  reported = assignment.modelId;
  vectorSize = 2;
  await assert.rejects(provider.embedOne(local, "test"), /vector dimensions/);
});
test('single chunk generation persists a compatible vector without approval or indexing, rejects unknown and stale results, and serializes duplicates', async () => {
  const f=setup(), b=f.add(randomUUID(),['one synthetic chunk','another synthetic chunk']);
  f.db.prepare("UPDATE knowledge_batches SET status='Pending Approval' WHERE batch_id=?").run(b.batch_id);
  const c=b.chunks[0], initial=await f.service.inspectEmbeddings(b.batch_id,[c.chunk_id],model);
  assert.equal(initial[c.chunk_id].status,'missing');
  let release; const old=f.provider.embedBatch.bind(f.provider);
  f.provider.embedBatch=async (...args)=>{await new Promise(r=>{release=r});return old(...args)};
  const generating=f.service.generateEmbedding(b.batch_id,c.chunk_id,model);
  while(!release) await new Promise(r=>setTimeout(r,1));
  await assert.rejects(f.service.generateEmbedding(b.batch_id,c.chunk_id,model),/already in progress/);
  release(); const done=await generating;
  assert.equal(done.status,'available');assert.equal(done.vector.length,1536);assert.equal(f.provider.calls,1);
  assert.equal(f.db.prepare('SELECT status FROM knowledge_batches WHERE batch_id=?').get(b.batch_id).status,'Pending Approval');
  assert.equal(f.points.size,0);assert.equal(f.service.activeBatches().length,0);
  assert.equal((await f.service.generateEmbedding(b.batch_id,c.chunk_id,model)).reused,true);
  await f.reopen();assert.equal((await f.service.inspectEmbeddings(b.batch_id,[c.chunk_id],model,true))[c.chunk_id].status,'available');
  const other=b.chunks[1]; f.store.collection=async()=>{throw new Error('offline')};
  await assert.rejects(f.service.generateEmbedding(b.batch_id,other.chunk_id,model),/availability is unknown/);
  f.store.collection=async()=>{};
  f.provider.embedBatch=async (...args)=>{f.db.prepare('UPDATE knowledge_batches SET active=0 WHERE batch_id=?').run(b.batch_id);return old(...args)};
  await assert.rejects(f.service.generateEmbedding(b.batch_id,other.chunk_id,model),/changed during generation/);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM kb_embedding_cache').get().n,1);
  await f.service.close();f.db.close();
});
test('single chunk provider failures and invalid Float32 vectors leave no cache and can be retried', async () => {
  const f=setup(), b=f.add(randomUUID(),['unique retry fixture']), c=b.chunks[0], original=f.provider.embedBatch.bind(f.provider);
  f.provider.embedBatch=async()=>{throw new DocumentProblem('Mock provider unavailable',503)};
  await assert.rejects(f.service.generateEmbedding(b.batch_id,c.chunk_id,model),/unavailable/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,0);
  f.provider.embedBatch=async()=>({model,vectors:[[1e100,...Array(1535).fill(0)]],tokens:1});
  await assert.rejects(f.service.generateEmbedding(b.batch_id,c.chunk_id,model),/Float32/);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,0);
  f.provider.embedBatch=original;
  assert.equal((await f.service.generateEmbedding(b.batch_id,c.chunk_id,model)).status,'available');
  f.db.prepare('UPDATE knowledge_chunks SET content_hash=? WHERE chunk_id=?').run('corrupt',c.chunk_id);
  await assert.rejects(f.service.generateEmbedding(b.batch_id,c.chunk_id,model),/hash mismatch/);
  await f.service.close();f.db.close();
});
test('batch generation reuses duplicates, persists partial progress and retries only failures',async()=>{
  const f=setup(),b=f.add(randomUUID(),['same text','same text','bad text']),other=f.add(randomUUID(),['other document']),otherStrategy=f.add(b.document_id,['structure only'],'Structure-based');
  f.db.prepare("UPDATE knowledge_batches SET status='Pending Approval' WHERE batch_id=?").run(b.batch_id);
  let calls=0,fail=true;const original=f.provider.embedBatch.bind(f.provider);
  f.provider.embedBatch=async(p,inputs)=>{calls++;if(fail&&inputs[0]==='bad text')throw new DocumentProblem('Synthetic failure',503);return original(p,inputs)};
  const plan=await f.service.batchPlan(b.batch_id,model);assert.equal(plan.total,3);assert.equal(plan.uniqueMissing,2);
  f.service.startEmbeddingBatch(b.batch_id,model);
  assert.throws(()=>f.service.startEmbeddingBatch(b.batch_id,model),/already running/);
  let job;for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(job.status,'Partial');assert.equal(job.generated,1);assert.equal(job.reused,1);assert.equal(job.failed,1);assert.equal(job.tokens,null);assert.equal(job.cost,null);assert.equal(calls,2);
  const partial=await f.service.inspectEmbeddings(b.batch_id,b.chunks.map(c=>c.chunk_id),model,true);
  assert.equal(partial[b.chunks[0].chunk_id].status,'available');
  assert.equal(partial[b.chunks[1].chunk_id].status,'available');
  assert.equal(partial[b.chunks[2].chunk_id].status,'missing');
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,1);
  assert.equal(f.points.size,0);assert.equal(f.service.activeBatches().length,0);assert.equal(f.db.prepare('SELECT status FROM knowledge_batches WHERE batch_id=?').get(b.batch_id).status,'Pending Approval');
  assert.equal((await f.service.inspectEmbeddings(other.batch_id,[other.chunks[0].chunk_id],model))[other.chunks[0].chunk_id].status,'missing');
  assert.equal((await f.service.inspectEmbeddings(otherStrategy.batch_id,[otherStrategy.chunks[0].chunk_id],model))[otherStrategy.chunks[0].chunk_id].status,'missing');assert.equal(f.db.prepare('SELECT status FROM knowledge_batches WHERE batch_id=?').get(otherStrategy.batch_id).status,'Approved');
  await f.reopen();assert.equal(f.service.embeddingBatchStatus(b.batch_id,model).status,'Partial');fail=false;
  f.service.startEmbeddingBatch(b.batch_id,model,job.id);
  for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(job.status,'Completed');assert.equal(job.generated,2);assert.equal(job.reused,1);assert.equal(calls,3);
  const recovered=await f.service.inspectEmbeddings(b.batch_id,[b.chunks[2].chunk_id],model,true);
  assert.equal(recovered[b.chunks[2].chunk_id].status,'available');
  assert.equal(recovered[b.chunks[2].chunk_id].vector.length,1536);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,2);
  assert.equal(f.points.size,0);assert.equal(f.service.activeBatches().length,0);
  assert.equal(f.db.prepare('SELECT status FROM knowledge_batches WHERE batch_id=?').get(b.batch_id).status,'Pending Approval');
  await f.service.close();f.db.close();
});
test('interrupted batch is persisted and never resumed without confirmation',async()=>{
  const f=setup(),b=f.add(randomUUID(),['interrupted synthetic content']),id=randomUUID(),c=b.chunks[0];
  f.db.prepare("INSERT INTO kb_embedding_batch_job(id,batch_id,model,status,created_at,updated_at,started_at,owner) VALUES(?,?,?,'Running',?,?,?,?)").run(id,b.batch_id,model,new Date().toISOString(),new Date().toISOString(),new Date().toISOString(),2147483647);
  f.db.prepare("INSERT INTO kb_embedding_batch_item(job,chunk_id,position,status,error,content_hash) VALUES(?,?,0,'Processing',NULL,?)").run(id,c.chunk_id,c.content_hash);
  await f.reopen();const job=f.service.embeddingBatchStatus(b.batch_id,model);assert.equal(job.status,'Interrupted');assert.equal(job.remaining,1);assert.equal(job.tokens,null);assert.equal(f.provider.calls,0);assert.equal(job.items[0].status,'Interrupted');
  f.service.startEmbeddingBatch(b.batch_id,model,id);
  let done;for(let n=0;n<200;n++){done=f.service.embeddingBatchStatus(b.batch_id,model);if(done.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(done.status,'Completed');assert.equal(f.provider.calls,1);await f.service.close();f.db.close();
});
test('batch skips unknown availability and bounds provider rate-limit retries',async()=>{
  const f=setup(),b=f.add(randomUUID(),['rate limited']),original=f.provider.embedBatch.bind(f.provider);let attempts=0;
  f.store.collection=async()=>{throw new Error('offline')};
  f.service.startEmbeddingBatch(b.batch_id,model);let job;
  for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(job.skipped,1);assert.equal(f.provider.calls,0);
  f.store.collection=async()=>{};f.provider.embedBatch=async(...args)=>{attempts++;if(attempts<3)throw new DocumentProblem('Rate limited',429);return original(...args)};
  f.service.startEmbeddingBatch(b.batch_id,model);for(let n=0;n<300;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(job.status,'Completed');assert.equal(attempts,3);assert.equal(job.generated,1);await f.service.close();f.db.close();
});
test('batch rejects a chunk changed after confirmation before dispatch',async()=>{
  const f=setup(),b=f.add(randomUUID(),['first protected text','second protected text']),original=f.provider.embedBatch.bind(f.provider);let release;
  f.provider.embedBatch=async(...args)=>{await new Promise(r=>{release=r});return original(...args)};
  f.service.startEmbeddingBatch(b.batch_id,model);while(!release)await new Promise(r=>setTimeout(r,1));
  f.db.prepare('UPDATE knowledge_chunks SET content_hash=? WHERE chunk_id=?').run('changed',b.chunks[1].chunk_id);release();
  let job;for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(job.status,'Partial');assert.equal(job.generated,1);assert.equal(job.failed,1);assert.match(job.items[1].error,/changed/);assert.equal(f.provider.calls,1);
  await f.service.close();f.db.close();
});
test('isolated approval-aware batch skips exclusions and retry rechecks state',async()=>{
  const f=setup({enforceChunkApproval:true}),b=f.add(randomUUID(),['pending unique','approved unique','excluded unique','failed unique']);
  f.db.exec('CREATE TABLE knowledge_chunk_approval(chunk_id TEXT PRIMARY KEY,state TEXT NOT NULL)');
  const add=f.db.prepare('INSERT INTO knowledge_chunk_approval VALUES(?,?)');
  ['PENDING_APPROVAL','APPROVED','EXCLUDED','APPROVED'].forEach((s,i)=>add.run(b.chunks[i].chunk_id,s));
  const original=f.provider.embedBatch.bind(f.provider);let calls=0;
  f.provider.embedBatch=async(p,inputs)=>{calls++;if(inputs[0]==='failed unique')throw new DocumentProblem('Synthetic failure',503);return original(p,inputs)};
  f.service.startEmbeddingBatch(b.batch_id,model);let job;
  for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(calls,3);assert.equal(job.generated,2);assert.equal(job.failed,1);assert.equal(job.skipped,1);
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(b.chunks[3].chunk_id);
  f.service.startEmbeddingBatch(b.batch_id,model,job.id);
  for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(calls,3);assert.equal(job.generated,2);assert.equal(job.failed,0);assert.equal(job.skipped,2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,2);assert.equal(f.points.size,0);
  await f.service.close();f.db.close();
});
test('isolated approval-aware batch discards a vector excluded during provider execution',async()=>{
  const f=setup({enforceChunkApproval:true}),b=f.add(randomUUID(),['concurrent unique']);
  f.db.exec('CREATE TABLE knowledge_chunk_approval(chunk_id TEXT PRIMARY KEY,state TEXT NOT NULL)');
  f.db.prepare('INSERT INTO knowledge_chunk_approval VALUES(?,?)').run(b.chunks[0].chunk_id,'APPROVED');
  const original=f.provider.embedBatch.bind(f.provider);let release,calls=0;
  f.provider.embedBatch=async(...args)=>{calls++;await new Promise(r=>{release=r});return original(...args)};
  f.service.startEmbeddingBatch(b.batch_id,model);while(!release)await new Promise(r=>setTimeout(r,1));
  f.db.prepare("UPDATE knowledge_chunk_approval SET state='EXCLUDED' WHERE chunk_id=?").run(b.chunks[0].chunk_id);release();
  let job;for(let n=0;n<200;n++){job=f.service.embeddingBatchStatus(b.batch_id,model);if(job.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
  assert.equal(calls,1);assert.equal(job.skipped,1);assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,0);
  assert.equal(f.points.size,0);await f.service.close();f.db.close();
});
test("confirmed indexing reuses cached embeddings, preserves UUID occurrences and safe replacements", async () => {
  const f = setup(),
    a = f.add("retail", ["Opening hours", "Opening hours"]);
  assert.equal(f.service.plan(strategy, [a.batch_id], model).required, 1);
  await assert.rejects(
    f.service.quote(strategy, [a.batch_id], model),
    /Verify/,
  );
  await f.service.verify(model);
  const q = await f.service.quote(strategy, [a.batch_id], model);
  const q2 = await f.service.quote(strategy, [a.batch_id], model);
  assert.equal(q.reusable, 1);
  assert.equal(q.tokens, inputTokens("Opening hours"));
  f.service.confirm(q.ticket);
  assert.throws(() => f.service.confirm(q.ticket), /expired/);
  assert.throws(() => f.service.confirm(q2.ticket), /progress/);
  assert.throws(() => f.service.beforeRemove("retail"), /finish/);
  await f.service.idle();
  assert.equal(f.service.activeBatches().length, 1);
  assert.equal(f.points.size, 2);
  let job = f.service.status().jobs[0];
  assert.equal(job.generated, 1);
  assert.equal(job.tokens, 2);
  assert.equal(job.cost, 0.00000004);
  assert.equal(job.averageMs, 7);
  assert.deepEqual((await f.start(a)).jobs, []);
  assert.equal(f.provider.calls, 1);
  const b = f.add("retail", ["Opening hours"], "Structure-based");
  await f.start(b);
  assert.equal(f.provider.calls, 1);
  assert.equal(f.points.size, 3);
  const other = { id: randomUUID(), payload: { batch_id: "unrelated" } };
  f.points.set(name + other.id, other);
  f.db
    .prepare("DELETE FROM knowledge_batches WHERE batch_id=?")
    .run(a.batch_id);
  assert.equal(
    f.service.status().jobs.find((j) => j.batch_id === a.batch_id).status,
    "Outdated",
  );
  assert.equal(f.points.size, 4);
  const fresh = f.add("retail", ["Changed schedule"]);
  f.store.fail = true;
  await f.start(fresh);
  assert.ok(f.points.has(name + a.chunks[0].chunk_id));
  assert.equal(
    f.service.status().jobs.find((j) => j.batch_id === fresh.batch_id).status,
    "Partially Indexed",
  );
  const paid = f.provider.calls;
  await f.reopen();
  await f.service.verify(model);
  f.store.fail = false;
  await f.start(fresh);
  assert.equal(f.provider.calls, paid);
  assert.equal(f.points.size, 3);
  assert.ok(f.points.has(name + other.id));
  const id = fresh.chunks[0].chunk_id,
    stored = f.points.get(name + id);
  assert.deepEqual(stored.payload.page_references, []);
  assert.equal(stored.payload.text, "Changed schedule");
  assert.equal(stored.payload.embedding_provider, "openai");
  assert.equal(stored.payload.embedding_dimensions, 1536);
  f.points.delete(name + id);
  await f.service.reconcile();
  assert.equal(f.service.activeBatches().length, 1);
  await f.start(fresh);
  assert.equal(f.provider.calls, paid);
  f.db
    .prepare("DELETE FROM knowledge_documents WHERE document_id=?")
    .run("retail");
  f.store.deleteFailure = true;
  await assert.rejects(f.service.cleanup("retail"));
  assert.ok(f.service.status().jobs.every((j) => j.cleanup));
  f.store.deleteFailure = false;
  await f.service.cleanup();
  assert.equal(f.service.status().jobs.length, 0);
  assert.equal(f.points.size, 1);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM kb_embedding_cache").get().n,
    0,
  );
  await f.service.close();
  f.db.close();
});
test("recovery, missing approval and confirmation routes fail closed", async () => {
  const f = setup(),
    b = f.add("doc", ["Hello"]);
  await f.service.verify(model);
  const q = await f.service.quote(strategy, [b.batch_id], model);
  f.db.prepare("UPDATE knowledge_batches SET status='Pending Approval'").run();
  assert.throws(() => f.service.confirm(q.ticket), /Approval/);
  f.db.prepare("UPDATE knowledge_batches SET status='Approved'").run();
  await f.start(b);
  f.db.exec(
    "UPDATE kb_index_jobs SET owner=2147483647,status='Uploading Vectors',uploaded=1",
  );
  await f.reopen();
  assert.equal(f.service.status().jobs[0].status, "Partially Indexed");
  await f.service.reconcile();
  assert.equal(f.service.activeBatches().length, 1);
  assert.equal(f.provider.calls, 1);
  const route = indexRoutes(f.service);
  let status;
  await route(
    {
      headers: { host: "other.invalid" },
      socket: { remoteAddress: "127.0.0.1" },
    },
    "/api/knowledge/index",
    (s) => (status = s),
  );
  assert.equal(status, 403);
  await f.service.close();
  f.db.close();
});

test("rate limit backoff, missing usage, and stale credential confirmations", async () => {
  const f = setup(),
    b = f.add("fixture", ["fixture text"]);
  f.provider.revision = 1;
  await f.service.verify(model);
  const stale = await f.service.quote(strategy, [b.batch_id], model);
  f.provider.revision = 2;
  assert.throws(() => f.service.confirm(stale.ticket), /verification/);
  await f.service.verify(model);
  f.provider.embedBatch = async () => {
    if (++f.provider.calls === 1)
      throw new DocumentProblem("rate limited", 429);
    return { vectors: [vector()], tokens: null, durationMs: 3 };
  };
  await f.start(b);
  const job = f.service.status().jobs[0];
  assert.equal(job.requests, 2);
  assert.equal(job.tokens, null);
  assert.equal(job.cost, null);
  assert.equal(job.verified, 1);
  assert.equal(
    f.db.prepare("SELECT count(*) n FROM kb_embedding_dispatch").get().n,
    0,
  );
  assert.equal(
    f.db.prepare("SELECT estimated_tokens FROM kb_index_estimates").get()
      .estimated_tokens,
    inputTokens("fixture text"),
  );
  f.db.exec(
    "UPDATE kb_index_jobs SET owner=2147483647,status='Generating Embeddings',unknown_usage=0;INSERT INTO kb_embedding_dispatch SELECT id FROM kb_index_jobs",
  );
  await f.reopen();
  assert.equal(f.service.status().jobs[0].tokens, null);
  assert.equal(f.service.activeBatches().length, 0);
  await f.service.close();
  f.db.close();
});

test("retrieval reads only manifest-owned chunks of current approved, verified, source-matched batches", async () => {
  const f = setup(), batch = f.add("store", ["Cedar hours"]);
  const id = batch.chunks[0].chunk_id, read = () => f.service.retrievalChunk(id,name,model);
  assert.equal(read(), null);
  await f.service.verify(model);
  await f.start(batch);
  assert.deepEqual(read(), batch.chunks[0]);
  assert.equal(f.service.retrievalChunk(id,collections["Structure-based"],model), null);
  assert.equal(f.service.retrievalChunk(id,name,"text-embedding-ada-002"),null);
  for (const [table,change] of [
    ["knowledge_batches","active=0"],["knowledge_batches","status='Pending Approval'"],
    ["knowledge_batches","integrity='Failed'"],["knowledge_batches","source_hash='different'"],
    ["knowledge_documents","processing_status='Failed'"],["kb_index_jobs","status='Partially Indexed'"],
    ["kb_index_jobs","verified=0"],
  ]) {
    f.db.exec("SAVEPOINT change");
    f.db.exec("UPDATE "+table+" SET "+change);
    assert.equal(read(),null);
    f.db.exec("ROLLBACK TO change; RELEASE change");
  }
  f.db.exec("DELETE FROM kb_index_manifest");
  assert.equal(read(),null);
  await f.service.close();
  f.db.close();
});

test("embedding inspection returns cached vectors only for current valid chunks", async () => {
  const f = setup(), b = f.add("inspect", ["Sample text"]), c = b.chunks[0];
  assert.equal(f.service.inspectEmbedding(b.batch_id, c.chunk_id, model).cached, false);
  await f.service.verify(model);
  await f.start(b);
  const before = f.provider.calls;
  const result = f.service.inspectEmbedding(b.batch_id, c.chunk_id, model);
  assert.equal(result.cached, true);
  assert.equal(result.vector.length, 1536);
  assert.equal(f.provider.calls, before);
  assert.throws(() => f.service.inspectEmbedding(b.batch_id, "missing", model), /unavailable/);
  await f.reopen();
  assert.equal(f.service.inspectEmbedding(b.batch_id, c.chunk_id, model).cached, true);
  await f.service.close();
  f.db.close();
});

test('batched vector inspection distinguishes cache, verified index, missing and unknown without provider calls', async () => {
  const f=setup(), fixed=f.add('fixed',['first','second']), structured=f.add('structured',['third'],'Structure-based');
  const ids=fixed.chunks.map(c=>c.chunk_id), opts=(b,which=ids,include=false)=>f.service.inspectEmbeddings(b.batch_id,which,model,include);
  let state=await opts(fixed); assert.equal(state[ids[0]].status,'missing');
  await f.service.verify(model); await f.start(fixed);
  state=await opts(fixed,ids,true); assert.equal(state[ids[0]].source,'cache');assert.equal(state[ids[0]].vector.length,1536);
  f.db.prepare('DELETE FROM kb_embedding_cache').run();
  state=await opts(fixed,ids,true); assert.equal(state[ids[0]].source,'index');assert.equal(state[ids[0]].vector.length,1536);
  const calls=f.provider.calls;
  state=await f.service.inspectEmbeddings(structured.batch_id,[structured.chunks[0].chunk_id],model);assert.equal(state[structured.chunks[0].chunk_id].status,'missing');assert.equal(f.provider.calls,calls);
  const original=f.store.collection;f.store.collection=async()=>{throw new Error('offline')};state=await opts(fixed);assert.equal(state[ids[0]].status,'unknown');f.store.collection=original;
  state=await f.service.inspectEmbeddings(fixed.batch_id,ids,'text-embedding-ada-002');assert.equal(state[ids[0]].status,'unknown');
  const bad={...fixed.chunks[0],text:'modified'};f.db.prepare('UPDATE knowledge_chunks SET payload=? WHERE chunk_id=?').run(JSON.stringify(bad),ids[0]);await assert.rejects(opts(fixed),/hash mismatch/);
  await f.service.close();f.db.close();
});
