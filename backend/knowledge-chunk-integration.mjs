import { validateIntegrity, sha } from "./knowledge-chunk-integrity.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { createSessionServer } from "../tests/admin-server.mjs";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import { createChunkStore } from "./knowledge-chunk-store.mjs";
import { generateBatch } from "./knowledge-chunk-worker.mjs";
import { inspectStructure } from "./knowledge-quality.mjs";
import { sentenceEnds } from "./knowledge-boundaries.mjs";
import {
  defaults,
  strategies,
  settingsIssue,
  chunkRoute,
} from "../shared/knowledge-chunk-config.ts";
import { ingestionConfig } from "../shared/knowledge-ingestion.ts";
import { normalizeDocument } from "./knowledge-extraction.mjs";
import { migrateChunkApproval } from './knowledge-chunk-approval.mjs';
import { createChunkApprovalService } from './knowledge-chunk-approval-service.mjs';
import { compareBatches } from "../web/knowledge-comparison-data.ts";
const source = (text, type = "Text", name = "sample.txt") => ({
  document_id: "fixture",
  file_type: type,
  file_name: name,
  title: name,
  normalized_text: text,
  source: "Local upload",
  structure: normalizeDocument(text, type).structure,
});
const run = (doc, strategy, settings = {}) =>
  generateBatch(doc, {
    strategy,
    settings: { ...defaults[strategy], ...settings },
    batch_id: "test",
    created_at: "2026-01-01T00:00:00Z",
  });
async function fixture(t, runner, chunkOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), "day21-chunk-test-"));
  const path = join(dir, "kb.sqlite");
  let db, documents, batches;
  function open() {
    db = new DatabaseSync(path);
    documents = createKnowledgeDocuments(db, join(dir, "originals"));
    batches = createChunkStore(db, documents, runner, chunkOptions);
  }
  async function close() {
    await batches.close();
    await documents.close();
    db.close();
  }
  open();
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  async function add(name, bytes) {
    const { document_id: id } = documents.add(name, Buffer.from(bytes));
    for (let i = 0; i < 500; i++) {
      if (documents.metadata(id).processing_status === "Ready") return id;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error("Ingestion timed out");
  }
  return {
    get db() {
      return db;
    },
    get store() {
      return batches;
    },
    get documents() {
      return documents;
    },
    add,
    async reopen() {
      await close();
      open();
    },
  };
}
test('isolated coordinated legacy approval preserves explicit chunk choices and fences indexing',async t=>{
  const f=await fixture(t,undefined,{chunkApprovals:true});migrateChunkApproval(f.db);
  const doc=await f.add('synthetic.txt','Synthetic content. '.repeat(180));
  const batch=f.store.generate(doc,'Fixed Size',defaults['Fixed Size']).batch_id;await f.store.idle();
  const rows=f.store.read(batch).chunks;assert(rows.length>=3);
  const scope={document_id:doc,batch_id:batch,strategy:'Fixed Size'},approval=createChunkApprovalService(f.db);
  approval.update({...scope,chunk_id:rows[0].chunk_id,state:'EXCLUDED'});
  approval.update({...scope,chunk_id:rows[1].chunk_id,state:'PENDING_APPROVAL'});
  f.store.approve(batch);
  assert.equal(approval.read({...scope,chunk_id:rows[0].chunk_id}).state,'EXCLUDED');
  assert.equal(approval.read({...scope,chunk_id:rows[1].chunk_id}).state,'PENDING_APPROVAL');
  assert.equal(approval.read({...scope,chunk_id:rows[2].chunk_id}).state,'APPROVED');
  const indexed=f.store.approvedBatch(batch).chunks.map(c=>c.chunk_id);
  assert(!indexed.includes(rows[0].chunk_id));assert(!indexed.includes(rows[1].chunk_id));assert(indexed.includes(rows[2].chunk_id));
  f.db.exec('CREATE TABLE kb_index_jobs(id TEXT PRIMARY KEY,batch_id TEXT,owner INTEGER)');
  f.db.prepare('INSERT INTO kb_index_jobs VALUES(?,?,?)').run('job',batch,process.pid);
  assert.throws(()=>approval.update({...scope,chunk_id:rows[2].chunk_id,state:'EXCLUDED'}),/Indexing is in progress/);
  await f.reopen();const reopened=createChunkApprovalService(f.db);
  assert.equal(reopened.read({...scope,chunk_id:rows[0].chunk_id}).state,'EXCLUDED');
});
test("exact fixed windows, Unicode offsets, coverage, defaults and settings", async () => {
  const doc = source("🌿é日本".repeat(250));
  for (const strategy of strategies) {
    assert.equal(defaults[strategy].size, 500);
    assert.equal(defaults[strategy].overlap, 75);
    assert.equal(defaults[strategy].maxInput, ingestionConfig.maxCharacters);
    for (const change of [
      { size: 0 },
      { overlap: -1 },
      { size: 9, overlap: 9 },
      { maxInput: 20 },
      { maxInput: ingestionConfig.maxCharacters + 1 },
      { size: 1.5 },
      { separators: "unrecognized" },
    ])
      assert.ok(settingsIssue({ ...defaults[strategy], ...change }, strategy));
    for (const size of [300, 500, 1000]) {
      const a = await run(doc, strategy, { size }),
        b = await run(doc, strategy, { size });
      assert.equal(a.integrity, "Passed");
      assert.deepEqual(
        a.chunks.map((c) => c.text),
        b.chunks.map((c) => c.text),
      );
      const chars = Array.from(doc.normalized_text);
      for (const [i, c] of a.chunks.entries()) {
        assert.equal(
          c.text,
          chars.slice(c.start_offset, c.end_offset).join(""),
        );
        assert.equal(c.character_count, Array.from(c.text).length);
        if (strategy === "Fixed Size" && i) assert.equal(c.actual_overlap, 75);
      }
      const changed = structuredClone(a.chunks);
      changed[0].text += "!";
      assert.throws(
        () =>
          validateIntegrity(chars, changed, { size, overlap: 75 }, strategy),
        /Integrity/,
      );
    }
  }
});
test("recursive separators retain punctuation, spaces, syntax, Unicode and original order", async () => {
  const message =
    "Dr. Ivers noted 3.14 units at https://example.org/file.ts. Next? Yes!";
  assert.deepEqual(
    sentenceEnds(message).map((i) => message[i - 1]),
    [".", "?", "!"],
  );
  const doc = source(
    "   \n# 開店\n\n| A | B |\n| --- | --- |\n| 一 | 二 |\n\n- parent\n  - item\n\n~~~ts\nfunction open() {\n   return 2;\n}\n~~~\n\n" +
      message.repeat(3) +
      "  \n",
    "Markdown",
    "notes.md",
  );
  for (const size of [1, 20, 57, 300])
    for (const separators of [
      "Document-aware",
      "Paragraphs and sentences",
      "Words and characters",
    ]) {
      const res = await run(doc, "Structure-based", {
        size,
        overlap: Math.min(5, size - 1),
        separators,
      });
      assert.equal(res.integrity, "Passed");
      assert.ok(res.chunks.every((c) => c.character_count <= size));
    }
});
test("quality evidence distinguishes rules, exact boundary positions, unknowns and shared cuts", async () => {
  const doc = source(
    "# Branch\n\nIntroductory passage with a deliberately long sentence and companion clause.\n\n| Code | Units |\n| --- | --- |\n| Test | 120 |\n\nFollow this list:\n- Open case\n  - Check case\n- Close case\n\n~~~ts\nfunction start() {\n  return true;\n}\n~~~\n",
    "Markdown",
    "branch.md",
  );
  const res = await run(doc, "Fixed Size", { size: 9, overlap: 0 });
  const warnings = res.chunks.flatMap((c) => [...c.structural, ...c.context]);
  for (const k of [
    "Broken sentences",
    "Broken paragraphs",
    "Broken code blocks",
    "Broken tables",
    "Broken lists",
    "Missing heading context",
    "Missing table header",
    "Missing list introduction",
    "Partial sentence",
    "Missing enclosing code context",
  ])
    assert.ok(
      warnings.some((w) => w.category === k),
      k,
    );
  assert.ok(
    warnings.some(
      (w) => w.category === "Broken tables" && w.confidence === "confirmed",
    ),
  );
  assert.equal(
    res.summary.metrics["Broken tables"],
    new Set(
      warnings
        .filter((w) => w.category === "Broken tables")
        .map((w) => w.position),
    ).size,
  );
  assert.ok(!("Broken functions" in res.summary.metrics));
  assert.ok(warnings.every((w) => w.chunk_id && Number.isInteger(w.position)));
  const code = await run(
    source(
      "class Branch {\n  public int calculate(int units) {\n    return units + 2;\n  }\n}\n",
      "Source code",
      "Branch.java",
    ),
    "Fixed Size",
    { size: 12, overlap: 3 },
  );
  assert.ok(code.summary.metrics["Broken functions"] > 0);
  assert.ok(code.summary.metrics["Missing function signature"] > 0);
  assert.deepEqual(
    inspectStructure(source("x", "Source code", "x.sql")).supported,
    [],
  );
});
test("real SQLite batches, duplicate scopes, retry, atomic replacement, approval, recovery and cascade", async (t) => {
  const f = await fixture(t),
    same = "abcdefgh",
    a = await f.add("a.txt", same + same + "x"),
    b = await f.add("b.txt", same + "other");
  const cfg = { ...defaults["Fixed Size"], size: 8, overlap: 0 };
  const first = f.store.generate(a, "Fixed Size", cfg).batch_id;
  assert.throws(() => f.store.generate(a, "Fixed Size", cfg), /in progress/);
  assert.throws(() => f.store.approve(first), /pending batch/);
  await f.store.idle();
  assert.equal(
    f.store.read(first).chunks.filter((c) => c.duplicate_group).length,
    2,
  );
  f.store.approve(first);
  assert.equal(f.store.approvedBatch(first).chunks.length, 3);
  const alternate = f.store.generate(a, "Structure-based", {
    ...defaults["Structure-based"],
    size: 8,
    overlap: 0,
  }).batch_id;
  await f.store.idle();
  const cross = f.store.generate(b, "Fixed Size", cfg).batch_id;
  await f.store.idle();
  assert.ok(f.store.read(cross).chunks[0].duplicate_group);
  const repeated = await f.add("overlap.txt", "xxxxx");
  const overlapping = f.store.generate(repeated, "Fixed Size", {
    ...cfg,
    size: 4,
    overlap: 3,
  }).batch_id;
  await f.store.idle();
  assert.ok(f.store.read(overlapping).chunks.every((c) => !c.duplicate_group));
  const separate = f.store.generate(b, "Structure-based", {
    ...defaults["Structure-based"],
    size: 50,
    overlap: 1,
  }).batch_id;
  await f.store.idle();
  assert.equal(f.store.read(separate).chunks[0].duplicate_group, null);
  const failure = f.store.generate(a, "Fixed Size", {
    ...cfg,
    maxInput: 8,
  }).batch_id;
  await f.store.idle();
  assert.equal(
    f.store.list().find((x) => x.batch_id === failure).status,
    "Failed",
  );
  assert.equal(
    f.store.approvedBatch(first).source_hash,
    sha(same + same + "x"),
  );
  f.db.exec(
    "CREATE TRIGGER kb_write_failure BEFORE INSERT ON knowledge_chunks BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END",
  );
  const storageFailure = f.store.generate(a, "Fixed Size", cfg).batch_id;
  await f.store.idle();
  assert.equal(
    f.store.list().find((x) => x.batch_id === storageFailure).status,
    "Failed",
  );
  assert.equal(f.store.approvedBatch(first).chunks.length, 3);
  f.db.exec("DROP TRIGGER kb_write_failure");
  const replacement = f.store.generate(a, "Fixed Size", {
    ...cfg,
    size: 10,
  }).batch_id;
  await f.store.idle();
  assert.throws(() => f.store.approvedBatch(first));
  assert.throws(() => f.store.approve(first));
  assert.throws(() => f.store.approvedBatch(replacement));
  assert.equal(f.store.read(alternate).chunks.length, 3);
  assert.equal(f.store.read(cross).chunks[0].duplicate_group, null);
  f.store.approve(replacement);
  await f.reopen();
  assert.equal(f.store.approvedBatch(replacement).settings.size, 10);
  // Simulate an abandoned worker while the usable result remains published.
  f.db
    .prepare(
      "INSERT INTO knowledge_batches(batch_id,document_id,strategy,settings,status,created_at,source_hash,owner) VALUES('abandoned',?,'Fixed Size','{}','Analyzing','now','hash',2147483647)",
    )
    .run(a);
  await f.reopen();
  assert.match(
    f.store.list().find((x) => x.batch_id === "abandoned").error,
    /interrupted/,
  );
  f.documents.remove(a);
  assert.equal(f.store.list().filter((x) => x.document_id === a).length, 0);
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
});
test("integrity-invalid results stay unpublished and cannot be approved", async (t) => {
  const f = await fixture(t, async (doc, b, progress) => ({
    ...(await generateBatch(doc, b, progress)),
    integrity: "Failed",
  }));
  const id = await f.add("sample.txt", "Field manual.");
  const b = f.store.generate(id, "Fixed Size", defaults["Fixed Size"]).batch_id;
  await f.store.idle();
  const row = f.store.list()[0];
  assert.equal(row.status, "Failed");
  assert.equal(row.integrity, "Failed");
  assert.equal(row.active, 0);
  assert.throws(() => f.store.approve(b));
  assert.throws(() => f.store.approvedBatch(b));
  assert.throws(() => f.store.read(b));
});
test("both strategies process the same nine Phase 3 originals at 300, 500 and 1000 characters", async (t) => {
  const f = await fixture(t),
    folder = new URL("../examples/knowledge-base/positive/", import.meta.url);
  const files = await readdir(folder),
    ids = [];
  for (const name of files)
    ids.push(await f.add(name, await readFile(new URL(name, folder))));
  for (const size of [300, 1000, 500]) {
    for (const id of ids)
      for (const strategy of strategies)
        f.store.generate(id, strategy, { ...defaults[strategy], size });
    await f.store.idle();
    const rows = f.store.list();
    assert.equal(rows.length, 18);
    assert.ok(rows.every((b) => b.active && b.integrity === "Passed"));
    const comparison = compareBatches(rows);
    assert.equal(comparison.mismatchedSources, false);
    assert.equal(comparison.differentSettings, false);
    for (const s of comparison.summaries)
      assert.ok(s.count >= 9 && s.max <= size);
    const pdf = rows.find((x) => x.file_name.endsWith(".pdf"));
    assert.equal(f.store.read(pdf.batch_id).chunks[0].page_references[0], 1);
  }
});
test("chunk HTTP routes enforce local access, method, readiness and real persisted results", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "day21-chunk-http-")),
    app = createSessionServer(join(dir, "sessions.sqlite"));
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(async () => {
    const done = once(app, "close");
    app.close();
    await done;
    await rm(dir, { recursive: true, force: true });
  });
  const host = "http://127.0.0.1:" + app.address().port,
    h = { "X-Day18-UI": "knowledge" },
    get = (path, opts = {}) =>
      fetch(host + path, { ...opts, headers: { ...h, ...opts.headers } }),
    post = (path, data) =>
      get(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(data),
      });
  assert.equal((await fetch(host + chunkRoute)).status, 403);
  assert.equal(
    (await get(chunkRoute, { headers: { origin: "https://other.invalid" } }))
      .status,
    403,
  );
  assert.deepEqual(await (await get(chunkRoute)).json(), []);
  assert.equal(
    (
      await post(chunkRoute, {
        document_id: "missing",
        strategy: "Fixed Size",
        settings: defaults["Fixed Size"],
      })
    ).status,
    409,
  );
  const doc = await (
    await get(ingestionConfig.route, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-document-name": "notes.txt",
      },
      body: "Northline desk notes.",
    })
  ).json();
  for (let i = 0; i < 100; i++) {
    if (
      (await (await get(ingestionConfig.route + "/" + doc.document_id)).json())
        .processing_status === "Ready"
    )
      break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const res = await post(chunkRoute, {
    document_id: doc.document_id,
    strategy: "Fixed Size",
    settings: defaults["Fixed Size"],
  });
  assert.equal(res.status, 202);
  const { batch_id } = await res.json();
  for (let i = 0; i < 500; i++) {
    if ((await (await get(chunkRoute)).json())[0]?.active) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(
    (await (await get(chunkRoute + "/" + batch_id)).json()).chunks[0].text,
    "Northline desk notes.",
  );
  assert.equal(
    (await post(chunkRoute + "/" + batch_id + "/approve", {})).status,
    200,
  );
  assert.equal(
    (await get(chunkRoute + "/" + batch_id + "?page=-1")).status,
    400,
  );
});

test('isolated coordinated backend migrates and exposes scoped approval only with safeguards enabled',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'day21-coordinated-')),path=join(dir,'sessions.sqlite');
  const points=new Map(),vec=()=>Array(1536).fill(.01);let embeddingCalls=0,llmCalls=0,lastPayload;
  const provider={revision:1,verify:async p=>({...p,actualTokens:0}),embedBatch:async(p,inputs)=>{embeddingCalls++;return {model:p.model,vectors:inputs.map(vec),tokens:1,durationMs:1}},embedOne:async p=>({model:p.model,vectors:[vec()],tokens:1,durationMs:0})};
  const store={collection:async()=>({}),get:async(n,ids)=>ids.map(id=>points.get(n+id)).filter(Boolean),put:async(n,ps)=>ps.forEach(p=>points.set(n+p.id,p)),verify:async(n,ps)=>ps.forEach(p=>assert.deepEqual(points.get(n+p.id).payload,p.payload)),search:async(n,v,batches,limit,threshold,docs)=>[...points.entries()].filter(([key,p])=>key.startsWith(n)&&batches.includes(p.payload.batch_id)&&docs.includes(p.payload.document_id)).slice(0,limit).map(([,p])=>({id:p.id,score:.8}))};
  const opts={chunkApprovals:true,embeddingProvider:provider,vectorStore:()=>store,credentialStore:{status:async()=>true,read:async()=> 'fixture-only',save:async()=>{},forget:async()=>{}},fetcher:async(_url,init)=>{llmCalls++;lastPayload=JSON.parse(init.body);return new Response(JSON.stringify({model:'gpt-5.6-luna',output:[{type:'message',content:[{type:'output_text',text:'Synthetic answer [S1]'}]}]}),{status:200});}};
  let app=createSessionServer(path,opts);async function open(){app.listen(0,'127.0.0.1');await once(app,'listening');return 'http://127.0.0.1:'+app.address().port;}
  async function close(){const done=once(app,'close');app.close();await done;}
  t.after(async()=>{if(app.listening)await close();await rm(dir,{recursive:true,force:true});});
  let base=await open();const h={'X-Day18-UI':'knowledge'};
  const get=async(path,options={})=>fetch(base+path,{...options,headers:{...h,...options.headers}});
  const post=(path,data)=>get(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const doc=await (await get(ingestionConfig.route,{method:'POST',headers:{'content-type':'application/octet-stream','x-document-name':'fixture.txt'},body:'Synthetic text. '.repeat(120)})).json();
  for(let i=0;i<300;i++){if((await (await get(ingestionConfig.route+'/'+doc.document_id)).json()).processing_status==='Ready')break;await new Promise(r=>setTimeout(r,10));}
  const batch=await (await post(chunkRoute,{document_id:doc.document_id,strategy:'Fixed Size',settings:defaults['Fixed Size']})).json();
  for(let i=0;i<300;i++){if((await (await get(chunkRoute)).json()).some(x=>x.batch_id===batch.batch_id&&x.active))break;await new Promise(r=>setTimeout(r,10));}
  const scope={document_id:doc.document_id,batch_id:batch.batch_id,strategy:'Fixed Size'},route='/api/knowledge/chunk-approval/';
  let list=await (await post(route+'list',scope)).json();assert(list.length>2);assert(list.every(x=>x.state==='PENDING_APPROVAL'));
  assert.equal((await post(route+'update',{...scope,chunk_id:list[0].chunk_id,state:'EXCLUDED'})).status,200);
  assert.equal((await post(chunkRoute+'/'+batch.batch_id+'/approve',{})).status,200);
  list=await (await post(route+'list',scope)).json();assert.equal(list[0].state,'EXCLUDED');assert(list.slice(1).every(x=>x.state==='APPROVED'));
  assert.equal(embeddingCalls,0);assert.equal(points.size,0);
  const model='text-embedding-3-small';assert.equal((await post('/api/knowledge/index/verify',{model,confirm:true})).status,200);
  const quote=await (await post('/api/knowledge/index/quote',{model,strategy:'Fixed Size',batches:[batch.batch_id]})).json();
  assert.equal(quote.total,list.length-1);assert.equal((await post('/api/knowledge/index/confirm',{ticket:quote.ticket,confirm:true})).status,202);
  for(let i=0;i<300;i++){const state=await (await get('/api/knowledge/index')).json();if(state.jobs.some(j=>j.batch_id===batch.batch_id&&j.status==='Indexed'))break;await new Promise(r=>setTimeout(r,10));}
  const q={question:'Synthetic?',enabled:true,strategy:'Fixed Size',topK:1,threshold:null,provider:'openai',model:'gpt-5.6-luna'};
  const response=await post('/api/knowledge/answer',q),answer=await response.json();assert.equal(response.status,200);assert.equal(llmCalls,1);assert.notEqual(answer.sources[0].chunk_id,list[0].chunk_id);assert(JSON.stringify(lastPayload).includes('Synthetic text'));
  const physical=points.size;assert.equal((await post(route+'update',{...scope,chunk_id:list[1].chunk_id,state:'EXCLUDED'})).status,200);
  const explorer=await get('/api/knowledge/explorer');assert.equal(explorer.status,200);assert.equal((await explorer.json()).points.length,list.length-2);assert.equal(points.size,physical);
  await close();app=createSessionServer(path,opts);base=await open();
  assert.equal((await (await post(route+'read',{...scope,chunk_id:list[0].chunk_id})).json()).state,'EXCLUDED');
  const again=await post('/api/knowledge/answer',q);assert.equal(again.status,200);assert.equal(llmCalls,2);
  assert.equal((await post(route+'bulk',{...scope,state:'EXCLUDED'})).status,200);
  const status=await (await get('/api/knowledge/index')).json();assert(!status.eligible.some(x=>x.batch_id===batch.batch_id));
  const empty=await (await post('/api/knowledge/answer',q)).json();assert.equal(empty.insufficient,true);assert.equal(llmCalls,2);
  const noPoints=await (await get('/api/knowledge/explorer')).json();assert.equal(noPoints.points.length,0);assert.equal(points.size,physical);
});

test("a newly ingested document becomes searchable independently after each verified index in the same running services", async t=>{
  const {createIndexService}=await import("./knowledge-index.mjs");
  const {RetrievalService}=await import("./knowledge-retrieval.mjs");
  const {defaultEmbeddingModel:model}=await import("../shared/embedding-config.ts");
  const f=await fixture(t);
  const points=new Map(),vector=()=>Array(1536).fill(.01);
  const provider={verify:async()=>({model}),embedBatch:async(p,ss)=>({vectors:ss.map(vector),tokens:ss.length,durationMs:1}),embedOne:async()=>({vectors:[vector()],tokens:1,model,durationMs:0})};
  const store={collection:async()=>{},get:async(n,ids)=>ids.map(i=>points.get(i)).filter(Boolean),put:async(n,ps)=>ps.forEach(p=>points.set(p.id,p)),verify:async(n,ps)=>ps.forEach(p=>assert.deepEqual(points.get(p.id).payload,p.payload)),
    search:async(n,v,batches,k,th,docs)=>[...points.values()].filter(p=>batches.includes(p.payload.batch_id)&&docs.includes(p.payload.document_id)).slice(0,k).map(p=>({id:p.id,score:.7}))};
  const index=createIndexService(f.db,f.store,provider,()=>store),retrieval=new RetrievalService(index,provider,()=>store);
  const q={question:"Return period?",strategy:strategies[1],topK:5,threshold:null};
  assert.deepEqual(await retrieval.retrieve(q,{}),[]);
  const id=await f.add("new-directory.txt","The counter accepts returns within 21 days with a receipt.");
  await index.verify(model);
  for(const s of strategies){
    const b=f.store.generate(id,s,defaults[s],true);
    const concurrent=f.store.generate(id,s,defaults[s],true);
    assert.equal(concurrent.batch_id,b.batch_id);await f.store.idle();
    assert.equal(f.store.list().find(row=>row.batch_id===b.batch_id).status,"Pending Approval");
    assert.deepEqual(await retrieval.retrieve({...q,strategy:s},{}),[]);
    f.store.approve(b.batch_id);
    await assert.rejects(retrieval.retrieve({...q,strategy:s,documentIds:[id]},{}),/eligible/);
    const quote=await index.quote(s,[b.batch_id],model);index.confirm(quote.ticket);await index.idle();
    const stats={};const hits=await retrieval.retrieve({...q,strategy:s,documentIds:[id]},stats);
    assert.equal(hits.length,1);assert.equal(hits[0].document_id,id);assert.equal(stats.selectedCount,1);assert.equal(stats.selectedDocuments[0].file_name,"new-directory.txt");
    assert.equal(f.store.generate(id,s,defaults[s],true).batch_id,b.batch_id);
    assert.equal(f.store.list().find(row=>row.batch_id===b.batch_id).status,"Approved");
    assert.equal(index.activeBatches().some(a=>a.batch_id===b.batch_id),true);
  }
  await index.close();
});

test('regeneration uses changed settings, atomically replaces only the selected batch and stays pending across restart', async t => {
 const f=await fixture(t), text='Retail policy sentence. '.repeat(100);
 const a=await f.add('one.txt',text), b=await f.add('two.txt',text+'independent');
 const initial={...defaults['Fixed Size'],size:500,overlap:50};
 const first=f.store.generate(a,'Fixed Size',initial).batch_id;
 const other=f.store.generate(a,'Structure-based',{...defaults['Structure-based'],size:400,overlap:20}).batch_id;
 const independent=f.store.generate(b,'Fixed Size',initial).batch_id;
 await f.store.idle();f.store.approve(first);
 const old=f.store.read(first).chunks;
 const updated={...initial,size:300,overlap:20};
 const next=f.store.generate(a,'Fixed Size',updated).batch_id;
 await f.store.idle();
 const batch=f.store.list().find(x=>x.batch_id===next), replacement=f.store.read(next).chunks;
 assert.equal(batch.settings.size,300);assert.equal(batch.settings.overlap,20);assert.equal(batch.status,'Pending Approval');
 assert.equal(old.length,6);assert.equal(replacement.length,9);
 assert.ok(replacement.length>old.length);assert.ok(replacement.every(c=>!old.some(x=>x.chunk_id===c.chunk_id)));
 assert.ok(replacement.slice(1).every(c=>c.actual_overlap===20));assert.ok(replacement.every(c=>c.content_hash===sha(c.text)));
 assert.equal(f.db.prepare('SELECT count(*) n FROM knowledge_chunks WHERE batch_id=?').get(first).n,0);
 assert.equal(f.store.read(other).chunks.length>0,true);assert.equal(f.store.read(independent).chunks.length>0,true);
 await f.reopen();assert.equal(f.store.list().find(x=>x.batch_id===next).status,'Pending Approval');assert.equal(f.store.read(next).chunks.length,replacement.length);
});

test('replaced chunks are fenced from retrieval and regeneration makes no embedding calls', async t => {
 const {createIndexService}=await import('./knowledge-index.mjs');
 const {RetrievalService}=await import('./knowledge-retrieval.mjs');
 const {defaultEmbeddingModel:model}=await import('../shared/embedding-config.ts');
 const f=await fixture(t),points=new Map();let calls=0;
 const provider={revision:1,verify:async()=>({model}),embedBatch:async(p,inputs)=>{calls++;return {vectors:inputs.map(()=>Array(1536).fill(.01)),tokens:inputs.length,durationMs:1}},embedOne:async()=>({vectors:[Array(1536).fill(.01)],tokens:1,model,durationMs:0})};
 const store={collection:async()=>{},get:async(n,ids)=>ids.map(id=>points.get(id)).filter(Boolean),put:async(n,ps)=>ps.forEach(p=>points.set(p.id,p)),verify:async(n,ps)=>ps.forEach(p=>assert.deepEqual(points.get(p.id).payload,p.payload)),search:async(n,v,bs)=>[...points.values()].filter(p=>bs.includes(p.payload.batch_id)).map(p=>({id:p.id,score:.7}))};
 const index=createIndexService(f.db,f.store,provider,()=>store),retrieval=new RetrievalService(index,provider,()=>store);
 const doc=await f.add('isolated.txt','retail policy. '.repeat(80)),cfg={...defaults['Fixed Size'],size:500,overlap:50};
 const old=f.store.generate(doc,'Fixed Size',cfg).batch_id;await f.store.idle();f.store.approve(old);await index.verify(model);
 const q=await index.quote('Fixed Size',[old],model);index.confirm(q.ticket);await index.idle();const callsBefore=calls;
 const newer=f.store.generate(doc,'Fixed Size',{...cfg,size:300,overlap:20}).batch_id;await f.store.idle();
 assert.equal(calls,callsBefore);assert.equal(f.store.list().find(x=>x.batch_id===newer).status,'Pending Approval');
 assert.equal(index.activeBatches().length,0);
 assert.deepEqual(await retrieval.retrieve({question:'policy?',strategy:'Fixed Size',topK:5,threshold:null},{}),[]);
 await index.close();
});

test('regeneration cleanup persists on Qdrant failure, recovers after restart and preserves shared embeddings', async t=>{
 const {createIndexService}=await import('./knowledge-index.mjs');
 const {identity}=await import('./knowledge-embedding-service.mjs');
 const {selectModel}=await import('./knowledge-embeddings.mjs');
 const {defaultEmbeddingModel:model}=await import('../shared/embedding-config.ts');
 const f=await fixture(t),points=new Map(),vec=()=>Array(1536).fill(.01);let calls=0,fail=true;
 const provider={revision:1,verify:async()=>({model}),embedBatch:async(p,inputs)=>{calls++;return {vectors:inputs.map(vec),tokens:inputs.length,durationMs:1}}};
 const store={collection:async()=>{},get:async(n,ids)=>ids.map(id=>points.get(n+id)).filter(Boolean),put:async(n,ps)=>ps.forEach(p=>points.set(n+p.id,p)),verify:async(n,ps)=>ps.forEach(p=>assert.deepEqual(points.get(n+p.id).payload,p.payload)),removeOwned:async(n,ids,owner)=>{if(fail)throw Error('offline');for(const id of ids){const p=points.get(n+id);if(p){assert.equal(p.payload.batch_id,owner.batch_id);points.delete(n+id)}}}};
 let index=createIndexService(f.db,f.store,provider,()=>store);await index.idle();
 const cfg={...defaults['Fixed Size'],size:500,overlap:0},a=await f.add('a.txt','a'.repeat(500)+'b'.repeat(500)),b=await f.add('b.txt','a'.repeat(500));
 const first=f.store.generate(a,'Fixed Size',cfg).batch_id,other=f.store.generate(b,'Fixed Size',cfg).batch_id;await f.store.idle();f.store.approve(first);f.store.approve(other);await index.verify(model);
 for(const id of [first,other]){const q=await index.quote('Fixed Size',[id],model);index.confirm(q.ticket);await index.idle();}
 const old=f.store.read(first).chunks,otherChunks=f.store.read(other).chunks,profile=selectModel(model),shared=identity(profile,old[0].content_hash),unshared=identity(profile,old[1].content_hash),before=calls;
 t.diagnostic(JSON.stringify({phase:'before',batch:first,parameters:{size:500,overlap:0},chunkIds:old.map(c=>c.chunk_id),pointIds:old.map(c=>c.chunk_id),sharedHash:old[0].content_hash,unsharedHash:old[1].content_hash,otherBatch:other}));
 assert.ok(f.db.prepare('SELECT 1 FROM kb_embedding_cache WHERE identity=?').get(shared));
 const replacement=f.store.generate(a,'Fixed Size',{...cfg,size:300,overlap:20}).batch_id;await f.store.idle();
 let batch=f.store.list().find(x=>x.batch_id===replacement);assert.equal(batch.status,'Pending Approval');assert.match(batch.error,/cleanup pending/i);assert.throws(()=>f.store.approve(replacement));assert.throws(()=>f.store.generate(a,'Fixed Size',cfg),/cleanup is pending/);assert.equal(calls,before);
 assert.equal(f.db.prepare('SELECT count(*) n FROM kb_regeneration_cleanup').get().n,1);assert.equal(index.activeBatches().some(x=>x.batch_id===first),false);
 await index.close();await f.reopen();fail=false;index=createIndexService(f.db,f.store,provider,()=>store);await index.idle();
 batch=f.store.list().find(x=>x.batch_id===replacement);assert.equal(batch.error,null);assert.equal(batch.status,'Pending Approval');assert.equal(f.db.prepare('SELECT count(*) n FROM kb_regeneration_cleanup').get().n,0);
 assert.ok(old.every(c=>![...points.values()].some(p=>p.id===c.chunk_id)));assert.ok(otherChunks.every(c=>[...points.values()].some(p=>p.id===c.chunk_id)));
 assert.ok(f.db.prepare('SELECT 1 FROM kb_embedding_cache WHERE identity=?').get(shared));assert.equal(f.db.prepare('SELECT 1 FROM kb_embedding_cache WHERE identity=?').get(unshared),undefined);assert.equal(calls,before);
 t.diagnostic(JSON.stringify({phase:'after',batch:replacement,parameters:{size:300,overlap:20},chunkIds:f.store.read(replacement).chunks.map(c=>c.chunk_id),oldPointCount:old.filter(c=>[...points.values()].some(p=>p.id===c.chunk_id)).length,otherPointCount:otherChunks.filter(c=>[...points.values()].some(p=>p.id===c.chunk_id)).length,sharedCached:true,unsharedCached:false,providerCalls:calls,status:batch.status}));
 const immediate=f.store.generate(b,'Fixed Size',{...cfg,size:300,overlap:20}).batch_id;await f.store.idle();
 assert.equal(f.store.list().find(x=>x.batch_id===immediate).error,null);assert.ok(otherChunks.every(c=>![...points.values()].some(p=>p.id===c.chunk_id)));assert.equal(f.db.prepare('SELECT 1 FROM kb_embedding_cache WHERE identity=?').get(shared),undefined);assert.equal(calls,before);
 await index.cleanup();await index.close();
});

test('regeneration removes unindexed single-chunk cache entries while preserving shared content', async t=>{
 const {createIndexService}=await import('./knowledge-index.mjs');
 const {identity}=await import('./knowledge-embedding-service.mjs');
 const {selectModel}=await import('./knowledge-embeddings.mjs');
 const {defaultEmbeddingModel:model}=await import('../shared/embedding-config.ts');
 const f=await fixture(t),provider={revision:1,embedBatch:async(p,inputs)=>({model:p.model,vectors:inputs.map(()=>Array(p.dimensions).fill(.01)),tokens:1})};
 const remote={collection:async()=>{},get:async()=>[]};
 const index=createIndexService(f.db,f.store,provider,()=>remote);
 const cfg={...defaults['Fixed Size'],size:500,overlap:0};
 const a=await f.add('single-a.txt','a'.repeat(500)+'b'.repeat(500)),b=await f.add('single-b.txt','a'.repeat(500));
 const first=f.store.generate(a,'Fixed Size',cfg).batch_id;f.store.generate(b,'Fixed Size',cfg);await f.store.idle();
 const chunks=f.store.read(first).chunks;
 for(const c of chunks)await index.generateEmbedding(first,c.chunk_id,model);
 const shared=identity(selectModel(model),chunks[0].content_hash),unique=identity(selectModel(model),chunks[1].content_hash);
 f.store.generate(a,'Fixed Size',{...cfg,size:300,overlap:20});await f.store.idle();
 assert.ok(f.db.prepare('SELECT 1 FROM kb_embedding_cache WHERE identity=?').get(shared));
 assert.equal(f.db.prepare('SELECT 1 FROM kb_embedding_cache WHERE identity=?').get(unique),undefined);
 assert.equal(f.db.prepare('SELECT count(*) n FROM kb_retired_cache_hash').get().n,0);
 await index.close();
});
test('regeneration during an embedding batch rejects the in-flight stale result',async t=>{
 const {createIndexService}=await import('./knowledge-index.mjs');const {defaultEmbeddingModel:model}=await import('../shared/embedding-config.ts');
 const f=await fixture(t);let release,requests=0;const provider={revision:1,embedBatch:async(p,inputs)=>{requests++;await new Promise(r=>{release=r});return {model:p.model,vectors:inputs.map(()=>Array(p.dimensions).fill(.01)),tokens:1}}};
 const remote={collection:async()=>{},get:async()=>[]};const index=createIndexService(f.db,f.store,provider,()=>remote);
 const doc=await f.add('stale-batch.txt','synthetic sentence. '.repeat(40)),cfg={...defaults['Fixed Size'],size:500,overlap:50};const old=f.store.generate(doc,'Fixed Size',cfg).batch_id;await f.store.idle();
 index.startEmbeddingBatch(old,model);while(!release)await new Promise(r=>setTimeout(r,1));const next=f.store.generate(doc,'Fixed Size',{...cfg,size:300,overlap:20}).batch_id;await f.store.idle();release();
 let status;for(let n=0;n<200;n++){status=index.embeddingBatchStatus(old,model);if(status.status!=='Running')break;await new Promise(r=>setTimeout(r,5))}
 assert.equal(status.status,'Partial');assert.ok(status.failed>0);assert.equal(f.db.prepare('SELECT count(*) n FROM kb_embedding_cache').get().n,0);assert.equal(f.store.list().find(b=>b.batch_id===next).status,'Pending Approval');assert.equal(requests,1);await index.close();
});
