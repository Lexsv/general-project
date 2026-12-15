import { currentCard } from "../shared/topic-cards.ts";
import { createServerManagerLlmAdapter } from "./manager-llm-adapter.ts";
import { discloseDiagnostics, discloseRag } from "./invariant-disclosure.mjs";
import { REDACTION } from "./invariant-validator.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  ConversationalRag,
  retrievalNeeded,
  needsReconstruction,
  validateChatRag,
} from "./conversational-rag.mjs";
import { createSessionServer } from "../tests/admin-server.mjs";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import { createChunkStore } from "./knowledge-chunk-store.mjs";
import { defaults } from "../shared/knowledge-chunk-config.ts";
import { RagService, conversationalAdapter } from "./knowledge-rag.mjs";
import { createProviderRegistry } from "../shared/provider-registry.ts";
import { LexicalRetrievalService } from "./knowledge-lexical.mjs";
import {streamFrames} from "../shared/stream-frames.ts";

const settings = {
  enabled: true,
  queryAnalysis: false,
  retrievalMode: "lexical",
  strategy: "Fixed Size",
  topK: 3,
  vectorTopK: 3,
  lexicalTopK: 3,
  finalTopK: 5,
  threshold: null,
  documentIds: null,
};
const source = {
  chunk_id: "chunk",
  document_id: "document",
  batch_id: "batch",
  chunking_strategy: "Fixed Size",
  ref: "S1",
  text: "ERR-42 logs are retained for 30 days.",
  file_name: "policy.txt",
  search_source: "lexical",
  bm25_score: -1,
  rank: 1,
};
const structured = () =>
  JSON.stringify({
    outcome: "answer",
    answer: "ERR-42 logs are retained for 30 days [S1].",
    quotations: [{ ref: "S1", text: source.text }],
  });
function fixture(
  mode = "lexical",
  analysis = false,
  question = "Describe ERR-42 retention",
) {
  const calls = {
      reconstruct: 0,
      analysis: 0,
      vector: [],
      lexical: [],
      answer: 0,
    },
    control = {};
  const retrieval = (kind) => ({
    approvalEligibility: {},
    scope: (q) => {
      if (q.documentIds?.length === 0) throw Error("invalid scope");
    },
    retrieve: async (q, stats) => {
      calls[kind].push(q);
      if (control.failure) throw Error("failed retrieval");
      Object.assign(stats, {
        retrieved: control.empty ? 0 : 1,
        embeddingCost: 0,
      });
      return control.empty ? [] : structuredClone([source]);
    },
    checkCurrent: () => {
      if (control.changed) throw Error("approval changed");
    },
    dispatch: (_sources, _stats, send) => {
      if (control.changed) throw Error("approval changed");
      return send();
    },
  });
  const context = { assess: async () => ({ tokens: 100, limit: 10000 }) };
  const factory = Object.assign(
    async (_provider, _model, diagnostics, purpose) => ({
      context,
      complete: async ({ messages, onMeter, dispatchGuard }) => {
        const run = async () => {
          diagnostics?.request({
            provider: "openai",
            model: "mock",
            body: { messages },
          });
          const reconstruct = purpose?.schema?.properties?.standalone_question;
          calls[reconstruct ? "reconstruct" : "analysis"]++;
          if (control.analysisFailure)
            throw Error("synthetic provider failure");
          const text = reconstruct
            ? JSON.stringify({
                standalone_question:
                  control.rewrite ?? "Describe ERR-42 retention for 30 days.",
              })
            : JSON.stringify(
                control.malformed ?? {
                  topic: "ERR-42 retention",
                  keywords: ["ERR-42", "retention", "30 days"],
                  semantic_query: "ERR-42 retention for 30 days",
                },
              );
          diagnostics?.response({
            provider: "openai",
            model: "mock",
            body: { text },
          });
          await onMeter?.({
            status: "completed",
            id: randomUUID(),
            actualInputTokens: 100,
            actualOutputTokens: 30,
            actualTotalTokens: 130,
            estimatedRequestCost: 0.001,
          });
          return { text };
        };
        return dispatchGuard ? dispatchGuard(run) : run();
      },
    }),
    {
      prepare: async () => {},
      validate: () => {},
      analysisSettings: async () => ({ provider: "openai", model: "mock" }),
    },
  );
  const service = {
    adapter: factory,
    retrieval: retrieval("vector"),
    lexical: retrieval("lexical"),
  };
  service.hybrid = {
    ...retrieval("vector"),
    retrieve: async (q, s) => {
      const [v, l] = await Promise.all([
        service.retrieval.retrieve(
          { ...q, question: q.retrievalInputs?.vector ?? q.question },
          {},
        ),
        service.lexical.retrieve(
          { ...q, question: q.retrievalInputs?.lexical ?? q.question },
          {},
        ),
      ]);
      s.embeddingCost = 0;
      return v.length ? v : l;
    },
  };
  const input = {
    turnId: randomUUID(),
    question,
    provider: "openai",
    model: "mock",
    rag: { ...settings, retrievalMode: mode, queryAnalysis: analysis },
  };
  const rag = new ConversationalRag(service, input, () => {});
  const request = {
    messages: [
      {
        role: "system",
        content:
          "Session facts extracted from dialogue: Current goal: investigate ERR-42; never retry authentication failures.",
      },
      { role: "user", content: question },
    ],
    tools: [],
    onMeter: async () => {},
  };
  const invoke = async (args) => {
    calls.answer++;
    control.sent = args;
    await args.onMeter?.({
      id: randomUUID(),
      status: "completed",
      actualInputTokens: 40,
      actualOutputTokens: 10,
      actualTotalTokens: 50,
      estimatedRequestCost: 0.002,
    });
    return args.dispatchGuard
      ? args.dispatchGuard(() => ({ text: control.answer ?? structured() }))
      : { text: "Hello" };
  };
  return { calls, control, rag, request, invoke, context };
}
test("retrieval routing handles statements without question marks, ordinary conversation and task memory", () => {
  for (const text of [
    "Describe ERR-42 retention",
    "Explain the cache",
    "Срок хранения журналов",
  ])
    assert.equal(retrievalNeeded(text), true);
  for (const text of [
    "Hello!",
    "Thanks",
    "Remember my goal is to audit ERR-42",
    "What is my goal?",
  ])
    assert.equal(retrievalNeeded(text), false);
  assert.equal(needsReconstruction("Describe ERR-42 retention"), false);
  assert.equal(
    retrievalNeeded("Compare those policy rules with my goal"),
    true,
  );
  for (const t of [
    "What about its retention?",
    "And after closure",
    "А если это архив?",
  ])
    assert.equal(needsReconstruction(t), true);
});
test("RAG settings reject invalid selections and bounds locally", () => {
  assert.doesNotThrow(() => validateChatRag(settings));
  for (const patch of [
    { documentIds: [] },
    { topK: 0 },
    { threshold: 2 },
    { queryAnalysis: "yes" },
    { documentIds: ["a", "a"] },
  ])
    assert.throws(() => validateChatRag({ ...settings, ...patch }));
});
for (const mode of ["vector", "lexical", "hybrid"])
  for (const analysis of [false, true])
    test(`${mode}: analysis ${analysis ? "ON" : "OFF"}, original question retained, trusted sources and memory preserved`, async () => {
      const f = fixture(mode, analysis);
      const response = await f.rag.complete(f.request, f.invoke, {
        context: f.context,
        dispatchGuardSupported: true,
      });
      assert.match(response.text, /\[S1\]/);
      assert.equal(f.calls.reconstruct, 0);
      assert.equal(f.calls.analysis, analysis ? 1 : 0);
      assert.equal(f.calls.answer, 1);
      assert.equal(f.calls.vector.length, mode === "lexical" ? 0 : 1);
      assert.equal(f.calls.lexical.length, mode === "vector" ? 0 : 1);
      for (const q of [...f.calls.vector, ...f.calls.lexical]) {
        assert.equal(q.strategy, "Fixed Size");
        if (!analysis) assert.equal(q.question, f.rag.input.question);
        else assert.notEqual(q.question, f.rag.input.question);
      }
      assert.equal(
        f.control.sent.messages[1].content,
        f.request.messages[0].content,
      );
      assert(
        f.control.sent.messages.some((m) => m.content === f.rag.input.question),
      );
      const record = f.rag.snapshot(true);
      assert.equal(record.result.quotationValidation.confirmed.length, 1);
      assert.equal(record.result.sources[0].included_in_context, true);
      assert.equal(
        record.result.conversation.memory[0].content,
        f.request.messages[0].content,
      );
    });
for (const mode of ["vector", "lexical", "hybrid"])
  test(`${mode}: contextual reconstruction is separate from analysis and final original message`, async () => {
    const f = fixture(mode, true, "What about its retention for 30 days?");
    await f.rag.complete(f.request, f.invoke, {
      context: f.context,
      dispatchGuardSupported: true,
    });
    assert.equal(f.calls.reconstruct, 1);
    assert.equal(f.calls.analysis, 1);
    assert.equal(
      f.rag.snapshot(true).result.conversation.standaloneQuestion,
      "Describe ERR-42 retention for 30 days.",
    );
    assert(
      f.control.sent.messages.some((m) => m.content === f.rag.input.question),
    );
  });
for (const mode of ["vector", "lexical", "hybrid"])
  test(`${mode}: changed numeric constraints fail before retrieval and answer dispatch`, async () => {
    const f = fixture(mode, true, "What about its retention for 30 days?");
    f.control.rewrite = "ERR-42 retention for 40 days";
    await assert.rejects(
      f.rag.complete(f.request, f.invoke, {
        context: f.context,
        dispatchGuardSupported: true,
      }),
    );
    assert.equal(f.calls.analysis, 0);
    assert.equal(
      f.calls.vector.length + f.calls.lexical.length + f.calls.answer,
      0,
    );
  });
test("analysis failure is explicit and prevents retrieval and final dispatch", async () => {
  const f = fixture("hybrid", true);
  f.control.analysisFailure = true;
  await assert.rejects(
    f.rag.complete(f.request, f.invoke, {
      context: f.context,
      dispatchGuardSupported: true,
    }),
  );
  assert.equal(
    f.calls.answer + f.calls.vector.length + f.calls.lexical.length,
    0,
  );
  assert.equal(f.rag.snapshot().status, "failed");
});
test("no eligible context does not dispatch an answer; missing antecedent asks for clarification", async () => {
  const f = fixture();
  f.control.empty = true;
  assert.match(
    (
      await f.rag.complete(f.request, f.invoke, {
        context: f.context,
        dispatchGuardSupported: true,
      })
    ).text,
    /Insufficient/,
  );
  assert.equal(f.calls.answer, 0);
  const g = fixture("vector", false, "What about it?");
  g.request.messages = g.request.messages.slice(-1);
  assert.match(
    (
      await g.rag.complete(g.request, g.invoke, {
        context: g.context,
        dispatchGuardSupported: true,
      })
    ).text,
    /clarify/,
  );
  assert.equal(g.calls.answer + g.calls.reconstruct + g.calls.vector.length, 0);
});
test("native tools survive RAG and source validation applies only to final text", async () => {
  const f = fixture();
  const call = { id: "native", toolId: "mcp-tool", arguments: {} };
  const first = await f.rag.complete(
    f.request,
    async (args) =>
      args.dispatchGuard(() => ({ text: "draft", toolCalls: [call] })),
    { context: f.context, dispatchGuardSupported: true },
  );
  assert.deepEqual(first.toolCalls, [call]);
  assert.equal(first.text, undefined);
  await f.rag.complete(
    { ...f.request, tools: [{ id: "mcp-tool" }] },
    f.invoke,
    { context: f.context, dispatchGuardSupported: true },
  );
  assert.equal(f.calls.lexical.length, 1);
  assert.equal(f.control.sent.tools[0].id, "mcp-tool");
});
test("approval changes at dispatch fail closed and snapshot is independent of later source changes", async () => {
  const f = fixture();
  await f.rag.complete(f.request, f.invoke, {
    context: f.context,
    dispatchGuardSupported: true,
  });
  const snapshot = f.rag.snapshot(true);
  f.control.changed = true;
  await assert.rejects(
    f.rag.complete(f.request, f.invoke, {
      context: f.context,
      dispatchGuardSupported: true,
    }),
  );
  assert.equal(f.calls.answer, 1);
  f.rag.sources[0].text = "changed";
  assert.equal(snapshot.result.sources[0].text, source.text);
});

async function httpFixture(t, control = {}) {
  const dir = await mkdtemp(join(tmpdir(), "d25-chat-")),
    path = join(dir, "test.sqlite");
  let server, base;
  const seen = [],
    counts = { answer: 0, analysis: 0 };
  const transport = async (_url, options) => {
    const body = JSON.parse(options.body);
    seen.push(body);
    if (control.intercept) {
      const response = await control.intercept(body, () => server.stopExecutions(), _url);
      if (response) return response;
    }
    const analysis = body.text?.format?.name === "query_analysis";
    counts[analysis ? "analysis" : "answer"]++;
    const memory = body.text?.format?.name === "memory_proposal_v1";
    const review = JSON.stringify(body.input).includes("Independently review");
    const text = review
      ? '{"decision":"allow","ruleId":null}'
      : memory
        ? JSON.stringify((!JSON.stringify(body.input).includes("UNCONSTRAINED") && control.memoryProposal?.(body)) || {version:1,facts:[],topic:{kind:"dialogue"}})
        : analysis
          ? JSON.stringify({
              topic: "ERR-42 retention",
              keywords: ["ERR-42", "logs"],
              semantic_query: "ERR-42 retention",
            })
          : body.input.some((m) =>
                /Knowledge base evidence|using only evidence in the supplied sources/.test(JSON.stringify(m)),
              )
            ? structured()
            : "Hello from ordinary chat";
    const result = {
        id: "mock-response",
        model: body.model,
        status: "completed",
        text: body.text,
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text }],
          },
        ],
        usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 },
    };
    if (body.stream) return new Response([
      {type:"response.output_text.delta",delta:text},
      {type:"response.completed",response:result},
    ].map(event=>"data: "+JSON.stringify(event)+"\n\n").join(""),{headers:{"content-type":"text/event-stream"}});
    return Response.json(result);
  };
  const options = {
    ...(control.protected && {
      invariantAdapter: (providerId, model, limit, diagnostics) => {
        const adapter = createServerManagerLlmAdapter(
          { providerId, model },
          createProviderRegistry(),
          async (_provider, body, _current, _signal, guard, diag) => {
            const send = async () => {
              diag?.request({ body });
              const response = await transport("synthetic", {
                body: JSON.stringify(body),
              });
              const value = await response.json();
              diag?.response({ body: value });
              return { status: response.status, body: value };
            };
            return guard ? guard(send) : send();
          },
          limit,
          diagnostics,
        );
        const assess = adapter.context.assess;
        adapter.context.assess = async (messages, tools) => {
          if (
            messages.some((m) =>
              m.content.includes("Knowledge base evidence for the original"),
            )
          ) {
            control.finalAssessmentReached = true;
            if (control.cancel) {
              server.stopExecutions();
              throw Error("synthetic cancellation");
            }
            if (control.fail) throw Error("synthetic final assessment failure");
          }
          return assess(messages, tools);
        };
        return adapter;
      },
    }),
    credentialStore: {
      status: async () => true,
      read: async () => "synthetic-fixture-credential",
    },
    fetcher: transport,
    vectorStore: () => {
      throw Error("Qdrant must not be contacted by this fixture.");
    },
  };
  const start = async () => {
    server = createSessionServer(path, options);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port;
  };
  const stop = async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  };
  await start();
  const db = new DatabaseSync(path),
    docs = createKnowledgeDocuments(db, join(dir, "originals")),
    chunks = createChunkStore(db, docs, undefined, { chunkApprovals: true });
  const document = docs.add("policy.txt", Buffer.from(source.text)).document_id;
  for (
    let i = 0;
    i < 200 && docs.metadata(document).processing_status !== "Ready";
    i++
  )
    await delay(2);
  const batch = chunks.generate(document, "Fixed Size", {
    ...defaults["Fixed Size"],
    size: 500,
    overlap: 0,
  }).batch_id;
  await chunks.idle();
  chunks.approve(batch);
  const api = async (route, method = "GET", body) => {
    const res = await fetch(base + route, {
      method,
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  t.after(async () => {
    await chunks.close();
    await docs.close();
    db.close();
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    api,
    stream: (route, body, ui) => fetch(base+route,{method:"POST",body:JSON.stringify(body),signal:AbortSignal.timeout(5000),
      headers:{"content-type":"application/json",accept:"text/event-stream","X-Day18-UI":ui}}),
    counts,
    seen,
    db,
    document,
    async restart() {
      await stop();
      await start();
    },
  };
}
test("citation-backed Q&A validates the native answer before sending any text", async t => {
  const f=await httpFixture(t);
  const response=await f.stream("/api/knowledge/answer",{
    ...settings,documentIds:[f.document],provider:"openai",model:"gpt-5.6-luna",question:"Describe ERR-42 retention",
  },"knowledge");
  assert.match(response.headers.get("content-type"),/text\/event-stream/);
  const events=[];
  for await(const raw of streamFrames(response.body,"sse")) events.push(JSON.parse(raw));
  assert.ok(f.seen.some(body=>body.stream===true));
  assert.ok(events.some(e=>e.type==="stage" && e.stage==="retrieval"));
  assert.ok(events.some(e=>e.type==="stage" && e.stage==="validation"));
  assert.ok(events.every(e=>e.type!=="text-delta"));
  const terminal=events.at(-1);
  assert.equal(terminal.type,"completed");
  assert.match(terminal.result.answer,/\[S1\]/);
  assert.equal(terminal.result.quotationValidation.confirmed.length,1);
});
test("production HTTP: RAG ON/OFF, citations, memory, per-response diagnostics and persistence across restart", async (t) => {
  const f = await httpFixture(t);
  const created = await f.api("/api/week3/sessions", "POST", {});
  assert.equal(created.status, 201);
  const session = created.body.id,
    root = "/api/week4/sessions/" + session;
  for (const [question, rag] of [
    ["Hello", undefined],
    ["Hello", { ...settings, enabled: false, queryAnalysis: true }],
    ["Describe ERR-42 retention", { ...settings, documentIds: [f.document] }],
    [
      "ERR-42 retention",
      { ...settings, queryAnalysis: true, documentIds: [f.document] },
    ],
  ]) {
    const response = await f.api(root + "/invariant-turn", "POST", {
      provider: "openai",
      model: "gpt-5.6-luna",
      question,
      turnId: randomUUID(),
      execute: true,
      ...(rag ? { rag } : {}),
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.status, "completed");
  }
  let events = (await f.api("/api/week3/sessions/" + session + "/events")).body;
  const assistants = events.filter(
    (e) => e.type === "message" && e.payload.role === "assistant",
  );
  assert.equal(assistants.length, 4);
  assert.equal(assistants[0].payload.rag, undefined);
  assert.equal(assistants[1].payload.rag.request.enabled, false);
  assert.equal(assistants[1].payload.rag.result.queryAnalysis.enabled, false);
  assert.equal(
    assistants[2].payload.rag.result.quotationValidation.confirmed.length,
    1,
  );
  assert.equal(
    assistants[3].payload.rag.result.queryAnalysis.status,
    "succeeded",
  );
  assert.match(assistants[2].payload.text, /\[S1\]/);
  assert(
    assistants[3].payload.rag.result.conversation.memory.some((m) =>
      m.content.includes("ERR-42"),
    ),
  );
  for (const mode of ["vector", "hybrid"]) {
    const prior = f.seen.filter((body) =>
      JSON.stringify(body.input).includes("Knowledge base evidence"),
    ).length;
    const response = await f.api(root + "/invariant-turn", "POST", {
      provider: "openai",
      model: "gpt-5.6-luna",
      question: "Describe ERR-42 retention",
      turnId: randomUUID(),
      execute: true,
      rag: {
        ...settings,
        retrievalMode: mode,
        documentIds: mode === "vector" ? null : [f.document],
      },
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const current = (
      await f.api("/api/week3/sessions/" + session + "/events")
    ).body
      .filter((e) => e.type === "message" && e.payload.role === "assistant")
      .at(-1).payload;
    assert.equal(current.rag.result.stats.retrievalMode, mode);
    assert.equal(current.rag.result.insufficient, mode === "vector");
    if (mode === "vector")
      assert.equal(
        f.seen.filter((body) =>
          JSON.stringify(body.input).includes("Knowledge base evidence"),
        ).length,
        prior,
      ); // existing memory extraction only; no answer request
  }
  events = (await f.api("/api/week3/sessions/" + session + "/events")).body;
  const saved = JSON.stringify(events);
  await f.restart();
  events = (await f.api("/api/week3/sessions/" + session + "/events")).body;
  assert.equal(JSON.stringify(events), saved);
  const before = f.counts.answer + f.counts.analysis;
  const invalid = await f.api(root + "/invariant-turn", "POST", {
    provider: "openai",
    model: "gpt-5.6-luna",
    question: "Describe retention",
    turnId: randomUUID(),
    execute: true,
    rag: { ...settings, documentIds: [] },
  });
  assert.equal(invalid.status, 400);
  assert.equal(f.counts.answer + f.counts.analysis, before);
  f.db
    .prepare("DELETE FROM knowledge_documents WHERE document_id=?")
    .run(f.document);
  const historical = (await f.api("/api/week3/sessions/" + session + "/events"))
    .body;
  assert.equal(JSON.stringify(historical), saved);
});

test("missing antecedents do not mistake the memory honesty policy for conversation evidence", async () => {
  const f = fixture("lexical", false, "What about it?");
  f.request.messages[0].content =
    "Memory honesty policy: never invent missing memories.";
  const answer = await f.rag.complete(f.request, f.invoke, {
    context: f.context,
    dispatchGuardSupported: true,
  });
  assert.match(answer.text, /clarify/);
  assert.equal(
    f.calls.reconstruct + f.calls.lexical.length + f.calls.answer,
    0,
  );
});
test("RAG ON preserves direct MCP operations and builtin calculations without requiring knowledge matches", async () => {
  for (const [question, tools] of [
    ["Create a board named Audit", [{ id: "board", kind: "mcp" }]],
    ["Calculate the tax on 100", [{ id: "builtin.tax_calculator" }]],
  ]) {
    const f = fixture("lexical", true, question);
    f.request.tools = tools;
    await f.rag.complete(f.request, f.invoke, {
      context: f.context,
      dispatchGuardSupported: true,
    });
    assert.equal(
      f.calls.vector.length +
        f.calls.lexical.length +
        f.calls.reconstruct +
        f.calls.analysis,
      0,
    );
    assert.equal(f.calls.answer, 1);
  }
  assert.equal(
    retrievalNeeded("Create an audit summary based on the retention policy", [
      { kind: "mcp" },
    ]),
    true,
  );
});

test("explicit RAG OFF bypasses reconstruction, analysis and retrieval while retaining an execution snapshot", async () => {
  const f = fixture("hybrid", true, "What about its retention?");
  f.rag.input.rag.enabled = false;
  f.rag.record.request.enabled = false;
  const result = await f.rag.complete(f.request, f.invoke, {
    context: f.context,
    dispatchGuardSupported: true,
  });
  assert.equal(result.text, "Hello");
  assert.equal(
    f.calls.analysis +
      f.calls.reconstruct +
      f.calls.vector.length +
      f.calls.lexical.length,
    0,
  );
  assert.equal(f.calls.answer, 1);
  assert.equal(f.rag.snapshot(true).result.queryAnalysis.enabled, false);
});

for (const mode of ["success", "failure", "cancellation"])
  test(`protected RAG ${mode}: HTTP, persisted and reloaded diagnostics obey disclosure`, async (t) => {
    const control = {
      protected: true,
      fail: mode === "failure",
      cancel: mode === "cancellation",
    };
    const f = await httpFixture(t, control);
    const session = (await f.api("/api/week3/sessions", "POST", {})).body.id;
    const root = "/api/week3/sessions/" + session;
    assert.equal(
      (
        await f.api(root + "/invariants", "POST", {
          text: 'Never mention "30 days".',
        })
      ).status,
      201,
    );
    const turnId = randomUUID();
    const reply = await f.api(
      "/api/week4/sessions/" + session + "/invariant-turn",
      "POST",
      {
        provider: "openai",
        model: "gpt-5.6-luna",
        question: "Describe ERR-42 retention",
        turnId,
        execute: true,
        rag: { ...settings, documentIds: [f.document] },
      },
    );
    assert.equal(control.finalAssessmentReached, true);
    assert.equal(
      reply.status,
      mode === "success" ? 200 : 503,
      JSON.stringify(reply.body),
    );
    assert(!JSON.stringify(reply.body).includes("30 days"));
    const stored = f.db
      .prepare("SELECT error FROM week4_runs WHERE id=?")
      .get(turnId);
    assert(!JSON.stringify(stored).includes("30 days"));
    if (mode !== "success")
      assert(JSON.parse(stored.error).diagnostics.conversationalRag);
    const persisted = f.db
      .prepare("SELECT payload FROM week3_history_events WHERE sessionId=?")
      .all(session);
    assert(!JSON.stringify(persisted).includes("30 days"));
    await f.restart();
    const loaded = await f.api(root + "/events");
    assert(!JSON.stringify(loaded.body).includes("30 days"));
    // Reload the durable execution details independently of the history view.
    const reloadedError = JSON.parse(
      f.db.prepare("SELECT error FROM week4_runs WHERE id=?").get(turnId).error,
    );
    assert(!JSON.stringify(reloadedError).includes("30 days"));
  });
for (const rag of [true, false])
  test(`required literal withholds ${rag ? "RAG" : "ordinary Chat"} without losing commitment`, async (t) => {
    const f = await httpFixture(t, { protected: true });
    const session = (await f.api("/api/week3/sessions", "POST", {})).body.id;
    const root = "/api/week3/sessions/" + session;
    await f.api(root + "/invariants", "POST", {
      text: "Always mention VERIFIED.",
    });
    const reply = await f.api(
      "/api/week4/sessions/" + session + "/invariant-turn",
      "POST",
      {
        provider: "openai",
        model: "gpt-5.6-luna",
        question: "Describe ERR-42 retention",
        turnId: randomUUID(),
        execute: true,
        ...(rag ? { rag: { ...settings, documentIds: [f.document] } } : {}),
      },
    );
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const events = (await f.api(root + "/events")).body;
    const answer = events
      .filter((e) => e.type === "message" && e.payload.role === "assistant")
      .at(-1).payload;
    assert.equal(answer.text, REDACTION);
    if (rag) {
      assert.equal(answer.rag.result.withheld, true);
      assert.equal(typeof answer.rag.result.stats, "object");
      assert(!JSON.stringify(answer.rag).includes("30 days"));
    }
  });
test("disclosure traverses nested diagnostic values, withholds unsafe keys and unreviewed semantic content", () => {
  const rules = [{ text: 'Never mention "30 days".' }];
  const snapshot = {
    id: "test",
    request: { enabled: true },
    result: {
      sources: [{ text: "30 days" }],
      stats: { totalCost: 0.002 },
      providerResponse: { body: [{ text: "30 days" }] },
    },
  };
  assert(
    !JSON.stringify(
      discloseDiagnostics(
        { conversationalRag: snapshot, nested: [{ text: "30 days" }] },
        rules,
      ),
    ).includes("30 days"),
  );
  const unsafe = discloseRag(
    { ...snapshot, result: { "30 days": "value" } },
    rules,
  );
  assert.equal(unsafe.result.withheld, true);
  const semantic = discloseDiagnostics({ conversationalRag: snapshot }, [
    { text: "Never reveal retention policies." },
  ]);
  assert.equal(semantic.conversationalRag.result.withheld, true);
  assert.equal(semantic.conversationalRag.result.stats.totalCost, 0.002);
});
for (const question of [
  "What is ERR-42 retention and how long does it last?",
  "What is cache retention and how long does it last?",
  "Does the cache retain its entries after restart?",
  "Describe the log policy and its exceptions.",
])
  test(`self-contained internal reference: ${question}`, async () => {
    const f = fixture("lexical", false, question);
    f.request.messages = f.request.messages.slice(-1);
    await f.rag.complete(f.request, f.invoke, {
      context: f.context,
      dispatchGuardSupported: true,
    });
    assert.equal(f.calls.reconstruct, 0);
    assert.equal(f.calls.lexical.length, 1);
  });
test("unresolved question clarifies initially and reconstructs after relevant dialogue", async () => {
  for (const prior of [false, true]) {
    const f = fixture("lexical", false, "How long does it last?");
    if (!prior) f.request.messages = f.request.messages.slice(-1);
    const response = await f.rag.complete(f.request, f.invoke, {
      context: f.context,
      dispatchGuardSupported: true,
    });
    assert.equal(f.calls.reconstruct, prior ? 1 : 0);
    assert.equal(f.calls.lexical.length, prior ? 1 : 0);
    if (!prior) assert.match(response.text, /clarify/);
  }
});
for (const priced of [true, false])
  test(`bypass accounting preserves usage and ${priced ? "known" : "unknown"} cost without duplication`, async () => {
    const f = fixture();
    f.rag.input.rag.enabled = false;
    f.request.onMeter = async (m) => f.rag.recordMeter(m);
    await f.rag.complete(
      f.request,
      async (request) => {
        const meter = {
          id: "one",
          status: "completed",
          actualInputTokens: 40,
          actualOutputTokens: 10,
          ...(priced ? { estimatedRequestCost: 0.002 } : {}),
        };
        await request.onMeter(meter);
        await request.onMeter(meter);
        return { text: "Hello" };
      },
      { context: f.context },
    );
    const s = f.rag.snapshot(true).result.stats;
    assert.equal(s.inputTokens, 40);
    assert.equal(s.outputTokens, 10);
    assert.equal(s.answerTotalTokens, 50);
    assert.equal(s.embeddingCost, 0);
    assert.equal(s.llmCost, priced ? 0.002 : null);
    assert.equal(s.totalCost, priced ? 0.002 : null);
    assert.equal(s.conversationUsage.inputTokens, 40);
  });
test("clarification intentionally skips embedding and answer costs", async () => {
  const f = fixture("vector", false, "How long does it last?");
  f.request.messages = f.request.messages.slice(-1);
  await f.rag.complete(f.request, f.invoke, { context: f.context });
  const s = f.rag.snapshot().result.stats;
  assert.equal(s.embeddingCost, 0);
  assert.equal(s.totalCost, 0);
});

test("unusable diagnostic accounting is withheld without breaking the contract", () => {
  for (const stats of [null, "redacted", []]) {
    const result = discloseRag({ result: { stats } }, [], { withheld: true });
    assert.equal(result.result.withheld, true);
    assert.deepEqual(result.result.stats, {});
  }
});

// Live QA regressions: exact messages and preceding state, synthetic providers only.
test('QA F3: recent attribute is explicit in the reconstruction contract; ambiguity clarifies', async () => {
  const f = fixture('lexical', false, 'Explain that limit with the exact quotation.');
  f.request.messages = [
    {role:'user',content:'Describe SKU-AB_42 v2.4.0 cache eviction policy.'},
    {role:'assistant',content:'1000 entries; expiry 60 seconds.'},
    {role:'user',content:'How many entries can it hold?'},
    {role:'assistant',content:'1000 entries.'},
    {role:'user',content:'What about its expiry?'},
    {role:'assistant',content:'SKU-AB_42 v2.4.0 cache entries expire after 60 seconds. [S1]'},
    {role:'user',content:f.rag.input.question},
  ];
  f.control.rewrite = 'What is the expiry of SKU-AB_42 v2.4.0 cache entries? Include the exact quotation.';
  await f.rag.complete(f.request,f.invoke,{context:f.context,dispatchGuardSupported:true});
  const prompt=f.rag.snapshot().result.conversation.reconstruction.request.body.messages;
  assert.match(prompt[0].content,/recent_exchange first/);
  assert.deepEqual(JSON.parse(prompt[1].content).recent_exchange,f.request.messages.slice(-3,-1));
  assert.match(f.calls.lexical[0].question,/expiry/);
  assert.equal(f.calls.reconstruct,1);
  const ambiguous=fixture('lexical',false,'What about that limit?');
  ambiguous.control.rewrite='';
  const answer=await ambiguous.rag.complete(ambiguous.request,ambiguous.invoke,{context:ambiguous.context,dispatchGuardSupported:true});
  assert.match(answer.text,/clarify/);
  assert.equal(ambiguous.calls.lexical.length,0);
  assert.equal(ambiguous.rag.snapshot().result.conversation.reconstruction.status,'needs_clarification');
});

test('QA F4: qualified task-memory questions bypass every retrieval stage; mixed evidence still retrieves', async () => {
  for(const question of ['What are my current deployment constraints?','What are our updated task requirements?','What did we decide?']) {
    const f=fixture('hybrid',true,question);
    await f.rag.complete(f.request,f.invoke,{context:f.context,dispatchGuardSupported:true});
    assert.equal(f.calls.vector.length+f.calls.lexical.length+f.calls.analysis+f.calls.reconstruct,0);
    assert.equal(f.calls.answer,1);
    const result=f.rag.snapshot().result;
    assert.equal(result.conversation.retrievalRequired,false);
    assert.equal(result.stats.embeddingCost,0);
    assert.deepEqual(result.sources,[]);
  }
  for(const question of ['Compare those rules with my deployment goal.','Check my current deployment constraints against the source documents.','Describe ERR-42 log retention after closure.']) assert.equal(retrievalNeeded(question),true);
});

for (const scenario of ['cache','retention']) test(`QA F2: ${scenario} exact valid update and answer requests persist through restart`, async t => {
  const {readFile}=await import('node:fs/promises');
  const evidence=JSON.parse(await readFile(new URL(`./fixtures/day25-${scenario}-memory.json`,import.meta.url),'utf8'));
  const before=evidence.results.find(row=>row.id===`${scenario}.08`).memory;
  const control={memoryProposal:()=>({version:1,facts:[],topic:{kind:'write',updates:[{
    target:{kind:'existing',card:before.data.catalog.active,mention:{source:'current',quote:scenario==='cache'?'target version':'audit'}},
    edits:[{kind:'set',field:scenario==='cache'?'version':'scope',value:scenario==='cache'?'v2.5.0':'production only, not staging',evidence:{source:'current',quote:scenario==='cache'?'v2.5.0':'production only, not staging'}}]
  }]}})};
  const f=await httpFixture(t,control);
  const session=(await f.api('/api/week3/sessions','POST',{})).body.id;
  const root='/api/week3/sessions/'+session;
  f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(session,before.revision,JSON.stringify(before.data));
  const failed=evidence.results.filter(row=>row.http===422);
  for(const row of failed) {
    const result=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
      provider:'openai',model:'gpt-5.6-luna',question:row.question,turnId:randomUUID(),execute:true,
      rag:{...settings,documentIds:[f.document]},
    });
    assert.equal(result.status,200,row.id+': '+JSON.stringify(result.body));
  }
  const memory=(await f.api(root+'/memory')).body;
  const card=memory.data.catalog.cards.find(c=>c.id===before.data.catalog.active);
  assert(card.changes.some(change=>change.field===(scenario==='cache'?'version':'scope') && change.value===(scenario==='cache'?'v2.5.0':'production only, not staging')));
  assert.deepEqual(memory.data.facts,before.data.facts);
  await f.restart();
  assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

for(const mode of ['failed','cancelled','completed']) test(`QA F5: ${mode} turn retains every known provider usage meter after restart`,async t=>{
  const control={protected:true,fail:mode==='failed',cancel:mode==='cancelled'};
  const f=await httpFixture(t,control);
  const session=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+session;
  await f.api(root+'/invariants','POST',{text:'Never mention "30 days".'});
  const turnId=randomUUID();
  const response=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
    provider:'openai',model:'gpt-5.6-luna',question:'Describe ERR-42 retention',turnId,execute:true,rag:{...settings,documentIds:[f.document]},
  });
  assert.equal(response.status,mode==='completed'?200:503);
  const events=(await f.api(root+'/events')).body;
  const meters=new Map(events.filter(e=>e.type==='metering').map(e=>[e.payload.id,e.payload]));
  assert.equal([...meters.values()].reduce((sum,m)=>sum+(m.actualTotalTokens??0),0),f.seen.length*50);
  assert(!JSON.stringify(events).includes('30 days'));
  const totals=(await f.api(root+'/usage')).body;
  assert.equal(totals.total.knownTokens,f.seen.length*50);
  await f.restart();
  assert.deepEqual((await f.api(root+'/usage')).body,totals);
  const retried=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
    provider:'openai',model:'gpt-5.6-luna',question:'Describe ERR-42 retention',turnId,execute:true,rag:{...settings,documentIds:[f.document]},
  });
  assert([200,409].includes(retried.status));
  assert.deepEqual((await f.api(root+'/usage')).body,totals);
});

for (const value of ['staging', 'production only, not staging']) test(`R1: original retention HTTP restriction (${value}) survives reload/restart without contradictory writes`, async t => {
  const {readFile}=await import('node:fs/promises');
  const evidence=JSON.parse(await readFile(new URL('./fixtures/day25-retention-memory.json',import.meta.url),'utf8'));
  const before=evidence.results.find(row=>row.id==='retention.08').memory;
  const f=await httpFixture(t,{memoryProposal:()=>({version:1,facts:[],topic:{kind:'write',updates:[{
    target:{kind:'existing',card:before.data.catalog.active,mention:{source:'current',quote:'audit'}},
    edits:[{kind:'set',field:'scope',value,evidence:{source:'current',quote:value}}],
  }]}})});
  const session=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+session;
  f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(session,before.revision,JSON.stringify(before.data));
  const response=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
    provider:'openai',model:'gpt-5.6-luna',question:'Remember the audit covers production only, not staging.',
    turnId:randomUUID(),execute:true,rag:{...settings,documentIds:[f.document]},
  });
  assert.equal(response.status,value==='staging'?422:200,JSON.stringify(response.body));
  const memory=(await f.api(root+'/memory')).body;
  if(value==='staging') assert.deepEqual(memory,before);
  else {
    const card=memory.data.catalog.cards.find(c=>c.id===before.data.catalog.active);
    assert.equal(card.changes.filter(c=>c.field==='scope').at(-1).value,value);
    assert.deepEqual(memory.data.facts,before.data.facts);
    const old=before.data.catalog.cards.find(c=>c.id===card.id);
    assert.deepEqual(card.changes.filter(c=>c.field!=='scope'),old.changes.filter(c=>c.field!=='scope'));
  }
  await f.restart();
  assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

for (const question of [
  'Compare my constraints with cache expiry.',
  'Are my constraints compatible with the service?',
  'Check our requirements against the retention policy.',
  'Verify whether our deployment constraints comply with the service.',
  'Are our requirements consistent with cache expiry?',
  'Describe ERR-42 retention',
  'What is ERR-42 retention and how long does it last?',
]) test(`R2: full orchestration retrieves evidence with memory: ${question}`,async()=>{
  const f=fixture('hybrid',false,question);
  const answer=await f.rag.complete(f.request,f.invoke,{context:f.context,dispatchGuardSupported:true});
  assert.equal(f.calls.vector.length,1);assert.equal(f.calls.lexical.length,1);
  assert.equal(f.calls.reconstruct,0);assert.equal(f.calls.analysis,0);assert.equal(f.calls.answer,1);
  assert(f.control.sent.messages.some(m=>m.content===f.request.messages[0].content));
  const r=f.rag.snapshot(true).result;
  assert.equal(r.conversation.retrievalRequired,true);
  assert.equal(r.conversation.memory[0].content,f.request.messages[0].content);
  assert.equal(r.sources.length,1);assert.equal(r.sources[0].included_in_context,true);
  assert.equal(r.quotationValidation.confirmed.length,1);assert.match(answer.text,/\[S1\]/);
});
for(const question of ['What are my constraints?','What are my current deployment constraints?','What did we decide?','Remind me of our plan.']) test(`R2: full orchestration bypasses memory/history-only questions: ${question}`,async()=>{
  const f=fixture('hybrid',true,question);
  await f.rag.complete(f.request,f.invoke,{context:f.context,dispatchGuardSupported:true});
  assert.equal(f.calls.vector.length+f.calls.lexical.length+f.calls.analysis+f.calls.reconstruct,0);
  assert.equal(f.calls.answer,1);
  assert(f.control.sent.messages.some(m=>m.content===f.request.messages[0].content));
  const r=f.rag.snapshot(true).result;
  assert.equal(r.conversation.retrievalRequired,false);assert.deepEqual(r.sources,[]);
  assert.equal(r.stats.embeddingTokens,0);assert.equal(r.stats.embeddingCost,0);
});
test('R2: mixed questions abstain without external evidence, respect disabled RAG, and reconstruct contextual follow-ups',async()=>{
  const empty=fixture('lexical',false,'Compare my constraints with cache expiry.');empty.control.empty=true;
  const answer=await empty.rag.complete(empty.request,empty.invoke,{context:empty.context,dispatchGuardSupported:true});
  assert.equal(empty.calls.lexical.length,1);assert.equal(empty.calls.answer,0);assert.match(answer.text,/Insufficient/);
  assert.deepEqual(empty.rag.snapshot().result.sources,[]);
  const disabled=fixture('hybrid',true,'Are my constraints compatible with the service?');disabled.rag.input.rag.enabled=false;
  await disabled.rag.complete(disabled.request,disabled.invoke,{context:disabled.context});
  assert.equal(disabled.calls.vector.length+disabled.calls.lexical.length+disabled.calls.analysis+disabled.calls.reconstruct,0);
  assert.equal(disabled.calls.answer,1);assert.equal(disabled.rag.snapshot().result.stats.embeddingCost,0);
  const followup=fixture('lexical',false,'Compare my constraints with that limit.');
  await followup.rag.complete(followup.request,followup.invoke,{context:followup.context,dispatchGuardSupported:true});
  assert.equal(followup.calls.reconstruct,1);assert.equal(followup.calls.lexical.length,1);
  assert(followup.control.sent.messages.some(m=>m.content===followup.request.messages[0].content));
  assert.equal(followup.rag.snapshot().result.quotationValidation.confirmed.length,1);
});

for(const scenario of [
  {name:'one retry',failures:1},
  {name:'multiple retries',failures:2},
  {name:'no retry',failures:0},
  {name:'retry exhaustion',failures:99},
  {name:'provider error with usage',failures:1,status:400},
  {name:'retry with unknown usage',failures:1,unknown:true},
  {name:'cancellation during retry',failures:1,cancel:true},
]) test(`R3: HTTP ${scenario.name} keeps response and session accounting consistent after restart`,async t=>{
  let attempts=0;
  const f=await httpFixture(t,{intercept:async(body,cancel,url)=>{
    assert.equal(url,"https://api.openai.com/v1/responses");
    assert.equal(body.model,"gpt-5.6-luna");
    attempts++;
    if(scenario.cancel && attempts===2){cancel();throw Error('synthetic cancellation');}
    const failed=attempts<=scenario.failures;
    const usage=scenario.unknown && failed?undefined:{input_tokens:40,output_tokens:10,total_tokens:50};
    return Response.json(failed?{error:{message:'synthetic provider error'},usage}:{model:body.model,status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:structured()}]}],usage},{status:failed?(scenario.status??429):200});
  }});
  const session=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+session;
  const turnId=randomUUID(),input={provider:'openai',model:'gpt-5.6-luna',question:'Explain ERR-42 retention.',turnId,execute:true,rag:{...settings,documentIds:[f.document]}};
  const response=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',input);
  const failed=scenario.failures===99||scenario.status===400||scenario.cancel;
  assert.equal(response.status,failed?503:200,JSON.stringify(response.body));
  const events=(await f.api(root+'/events')).body;
  const totals=(await f.api(root+'/usage')).body;
  const meters=events.filter(e=>e.type==='metering' && e.payload.status!=='running');
  assert.equal(new Set(meters.map(e=>e.payload.id)).size,meters.length);
  assert.equal(totals.requestCount,attempts);
  const reported=attempts-(scenario.unknown?1:0)-(scenario.cancel?1:0);
  assert.equal(totals.total.knownTokens,reported*50);
  const snapshot=failed?response.body.diagnostics?.conversationalRag:events.findLast(e=>e.type==='message'&&e.payload.role==='assistant').payload.rag;
  assert(snapshot,JSON.stringify(response.body));
  const stats=snapshot.result.stats;
  assert.equal(stats.conversationUsage.totalTokens,scenario.unknown||scenario.cancel?null:attempts*50);
  assert.equal(stats.conversationUsage.inputTokens,scenario.unknown||scenario.cancel?null:attempts*40);
  assert.equal(stats.conversationUsage.outputTokens,scenario.unknown||scenario.cancel?null:attempts*10);
  assert.equal(stats.answerTotalTokens,stats.conversationUsage.totalTokens);
  assert.equal(stats.conversationUsage.cost,null); // fixture model has no configured pricing
  const runError=f.db.prepare('SELECT error FROM week4_runs WHERE id=?').get(turnId).error;
  if(failed) assert.deepEqual(JSON.parse(runError).diagnostics.conversationalRag.result.stats.conversationUsage,stats.conversationUsage);
  await f.restart();
  assert.equal(f.db.prepare('SELECT error FROM week4_runs WHERE id=?').get(turnId).error,runError);
  assert.deepEqual((await f.api(root+'/events')).body,events);
  assert.deepEqual((await f.api(root+'/usage')).body,totals);
  await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',input);
  assert.deepEqual((await f.api(root+'/usage')).body,totals);
});

test('R3: protected retry receipts update final diagnostics without exposing error or source content',async t=>{
 let retried=false;
 const f=await httpFixture(t,{intercept:body=>{
   if(!retried && JSON.stringify(body.input).includes('Knowledge base evidence for the original')){
     retried=true;
     return Response.json({error:{message:'30 days',nested:{text:'30 days'}},usage:{input_tokens:40,output_tokens:10,total_tokens:50,untrusted:'30 days'}},{status:429});
   }
 }});
 const session=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+session;
 await f.api(root+'/invariants','POST',{text:'Never mention "30 days".'});
 const response=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
   provider:'openai',model:'gpt-5.6-luna',question:'Explain ERR-42 retention.',turnId:randomUUID(),execute:true,rag:{...settings,documentIds:[f.document]},
 });
 assert.equal(response.status,200,JSON.stringify(response.body));assert.equal(retried,true);
 const events=(await f.api(root+'/events')).body, totals=(await f.api(root+'/usage')).body;
 const snapshot=events.findLast(e=>e.type==='message'&&e.payload.role==='assistant').payload.rag;
 assert(!JSON.stringify(response.body).includes('30 days'));assert(!JSON.stringify(events).includes('30 days'));
 assert.equal(totals.total.knownTokens,f.seen.length*50);
 assert.equal(snapshot.result.stats.conversationUsage.totalTokens,totals.total.knownTokens);
 assert.equal(snapshot.result.stats.answerTotalTokens,100);
 await f.restart();
 assert.deepEqual((await f.api(root+'/events')).body,events);
 assert.deepEqual((await f.api(root+'/usage')).body,totals);
});

// R1 final review: polarity is verified through the real HTTP memory boundary.
for(const [declaration,valid,invalid] of [
  ['The audit covers production','production','staging'],
  ['The audit covers production only','production only','production'],
  ['The audit covers production only, not staging','production only, not staging','staging'],
  ['The audit never covers staging','The audit never covers staging','staging'],
  ['The audit does not cover staging','The audit does not cover staging','staging'],
  ['The audit must not cover staging','The audit must not cover staging','staging'],
  ['The audit cannot cover staging','The audit cannot cover staging','staging'],
  ['The audit excludes staging','The audit excludes staging','staging'],
  ['The audit covers everything except staging','everything except staging','staging'],
  ['The audit never covers staging or development','The audit never covers staging or development','staging or development'],
  ['The audit covers production and testing, but not staging or development','production and testing, but not staging or development','staging or development'],
]) for(const accepted of [true,false]) test(`R1 final polarity HTTP ${accepted?'valid':'contradictory'}: ${declaration}`,async t=>{
  const {readFile}=await import('node:fs/promises');
  const evidence=JSON.parse(await readFile(new URL('./fixtures/day25-retention-memory.json',import.meta.url),'utf8'));
  const before=evidence.results.find(row=>row.id==='retention.08').memory;
  const value=accepted?valid:invalid;
  const f=await httpFixture(t,{memoryProposal:()=>({version:1,facts:[],topic:{kind:'write',updates:[{
    target:{kind:'existing',card:before.data.catalog.active,mention:{source:'current',quote:'audit'}},
    edits:[{kind:'set',field:'scope',value,evidence:{source:'current',quote:value}}],
  }]}})});
  const session=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+session;
  f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(session,before.revision,JSON.stringify(before.data));
  const response=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
    provider:'openai',model:'gpt-5.6-luna',question:`Remember ${declaration}.`,turnId:randomUUID(),execute:true,rag:{...settings,documentIds:[f.document]},
  });
  assert.equal(response.status,accepted?200:422,JSON.stringify(response.body));
  const memory=(await f.api(root+'/memory')).body;
  if(!accepted) assert.deepEqual(memory,before);
  else {
    const card=memory.data.catalog.cards.find(c=>c.id===before.data.catalog.active);
    const old=before.data.catalog.cards.find(c=>c.id===card.id);
    assert.equal(card.changes.filter(c=>c.field==='scope').at(-1).value,value);
    assert.deepEqual(card.changes.filter(c=>c.field!=='scope'),old.changes.filter(c=>c.field!=='scope'));
    assert.deepEqual(memory.data.facts,before.data.facts);
  }
  assert.deepEqual((await f.api(root+'/memory')).body,memory);
  await f.restart();
  assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

const completeRestrictionCases = [
 {text:'The audit scope is production and preview; exclude preview.',value:'production and preview',status:422},
 {text:'The audit covers production and preview; exclude preview.',value:'production and preview',status:422},
 {text:'The audit covers production and preview. Preview must be excluded.',value:'production and preview',status:422},
 {text:'The audit covers production and staging, but staging is prohibited.',value:'production and staging',status:422},
 {text:'The audit covers production and staging, but staging is prohibited.',value:'production and staging, but staging is prohibited',status:200},
 {text:'The audit covers production, preview and development; exclude preview and development.',value:'production, preview and development',status:422},
 {text:'The audit covers production and staging. Correction: production only.',value:'production and staging',status:422},
 {text:'The audit covers production and staging. Correction: production only.',value:'production only',status:422},
 {text:'The audit covers production and preview. Do not include preview in the audit.',value:'production and preview',status:422},
 {text:'The audit covers production. The deployment process excludes staging.',value:'production',status:200},
 {text:'The audit covers production and preview. A separate report excludes preview.',value:'production and preview',status:200},
 {text:'The audit scope is production only, replacing staging.',value:'production only, replacing staging',status:200},
];
// Full compound evidence is intentionally unsupported, not silently shortened.
for(const row of completeRestrictionCases.filter(r=>r.status===422&&/[.;]/.test(r.text.slice(0,-1))))
 completeRestrictionCases.push({...row,value:row.text});
for(const boundary of ['; ','. ','\n']) for(const before of [true,false]) {
 const declaration='The audit covers production and preview',exclusion='Exclude preview';
 completeRestrictionCases.push({text:(before?exclusion+boundary+declaration:declaration+boundary+exclusion).toUpperCase()+'.',value:'production and preview',status:422});
}
for(const [i,row] of completeRestrictionCases.entries()) test(`R1 complete instruction HTTP ${i}: ${row.text} / ${row.value}`,async t=>{
 const {readFile}=await import('node:fs/promises');
 const frozen=JSON.parse(await readFile(new URL('./fixtures/day25-retention-memory.json',import.meta.url),'utf8'));
 const before=structuredClone(frozen.results.find(r=>r.id==='retention.08').memory);
 const original=before.data.catalog.cards.find(c=>c.id===before.data.catalog.active);
 original.changes.push({id:'previous-scope',at:1,order:0,field:'scope',value:'old permitted scope',evidence:'old permitted scope'});
 const mention=/scope/i.test(row.text)?'The audit scope':'The audit covers';
 const f=await httpFixture(t,{memoryProposal:()=>({version:1,facts:[],topic:{kind:'write',updates:[{
  target:{kind:'existing',card:before.data.catalog.active,mention:{source:'current',quote:mention}},
  edits:[{kind:'set',field:'scope',value:row.value,evidence:{source:'current',quote:row.value}}],
 }]}})});
 const session=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+session;
 f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(session,before.revision,JSON.stringify(before.data));
 const response=await f.api('/api/week4/sessions/'+session+'/invariant-turn','POST',{
  provider:'openai',model:'gpt-5.6-luna',question:'Remember '+row.text,turnId:randomUUID(),execute:true,rag:{...settings,documentIds:[f.document]},
 });
 assert.equal(response.status,row.status,JSON.stringify(response.body));
 const memory=(await f.api(root+'/memory')).body;
 if(row.status===422)assert.deepEqual(memory,before);
 else {
  const card=memory.data.catalog.cards.find(c=>c.id===original.id);
  assert.equal(card.changes.filter(c=>c.field==='scope').at(-1).value,row.value);
  assert.deepEqual(card.changes.filter(c=>c.field!=='scope'),original.changes.filter(c=>c.field!=='scope'));
  assert.deepEqual(memory.data.facts,before.data.facts);
 }
 assert.deepEqual((await f.api(root+'/memory')).body,memory);
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

// Development integration replay: frozen wording, controlled extraction/answer
// receipts, empty sessions. This does not measure live semantic model quality.
for (const language of ['en','ru']) for(const scenarioIndex of [0,1]) test(`memory integration: frozen ${language}/${scenarioIndex} conversation from empty session survives restart`,async t=>{
 const {readFile}=await import('node:fs/promises');
 const frozen=JSON.parse(await readFile(new URL(language==='en'?'../docs/day25/conversations.json':'./fixtures/day25-ru-conversations.json',import.meta.url),'utf8'));
 const scenario=frozen.scenarios[scenarioIndex];
 const texts=language==='en'?scenario.messages.map(m=>m.text):scenario.turns.map(m=>m[0]);
 const cite=quote=>({source:'current',quote});
 const set=(field,value)=>({kind:'set',field,value,evidence:cite(value)});
 let proposal={version:1,facts:[],topic:{kind:'dialogue'}},extractions=0;
 const control={memoryProposal:()=>{extractions++;return proposal;},intercept:async body=>{
  if(!JSON.stringify(body.input).includes('Review a proposed complete conversation summary'))return;
  return new Response(JSON.stringify({id:'review',status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'{"preserved":true}'}]}],usage:{input_tokens:40,output_tokens:10,total_tokens:50}}),{status:200});
 }};
 const f=await httpFixture(t,control);
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 const goal=language==='ru'?texts[0].split(' — ')[1].split('.')[0]:texts[0].split('goal is to ')[1].split('. ')[0];
 const restriction=texts[0].slice(texts[0].indexOf('. ')+2);
 let memory,initialCard;
 for(let i=0;i<texts.length;i++){
  const text=texts[i],before=extractions;
  if(i===0) proposal={version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'new',description:goal,tags:[],mention:cite(goal)},edits:language==='ru'&&scenarioIndex===0?[set('scope',restriction)]:[{kind:'append_note',evidence:cite(restriction)}]}]}};
  else if(/^(?:Remember|Запомни)/u.test(text)) {
   const field=language==='en'&&scenarioIndex===1?'version':'scope';
   const value=field==='version'?'v2.5.0':language==='en'?'production only, not staging':text.replace(/^Запомни:\s*/u,'');
   const mention=language==='en'?(field==='version'?'target version':'audit'):'проверка';
   proposal={version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'existing',card:memory.data.catalog.active,mention:cite(mention)},edits:[set(field,value)]}]}};
  }else proposal={version:1,facts:[],topic:{kind:'dialogue'}};
  const result=await f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question:text,turnId:randomUUID(),execute:true,rag:{...settings,enabled:false,documentIds:[f.document]}});
  assert.equal(result.status,200,`${language}/${scenarioIndex}/${i+1}: ${JSON.stringify(result.body)}`);
  const next=(await f.api(root+'/memory')).body;
  assert.equal(next.data.catalog.cards.length,1);
  const effective=currentCard(next.data.catalog.cards[0]);
  assert.equal(effective.description,goal);
  if(i===0)assert.deepEqual(effective.fields[language==='ru'&&scenarioIndex===0?'scope':'notes'],language==='ru'&&scenarioIndex===0?restriction:[restriction]);
  else if(/^(?:Remember|Запомни)/u.test(text)){
   const field=language==='en'&&scenarioIndex===1?'version':'scope';
   assert.equal(effective.fields[field],field==='version'?'v2.5.0':language==='en'?'production only, not staging':text.replace(/^Запомни:\s*/u,''));
   for(const [key,value] of Object.entries(currentCard(memory.data.catalog.cards[0]).fields))if(key!==field)assert.deepEqual(effective.fields[key],value);
  }
  if(i===0){initialCard=structuredClone(next.data.catalog.cards[0]);assert.equal(initialCard.description,goal);assert(initialCard.changes.length>0);}
  else if(!/^(?:Remember|Запомни)/u.test(text))assert.deepEqual(next.data.catalog,memory.data.catalog,'answer-only requests cannot mutate task state');
  if(/^(?:Какова моя|Напомни|What (?:is our goal|are my current))/u.test(text)){
   assert.equal(extractions,before,'recall must not extract');
   assert(f.seen.slice(-1).some(b=>JSON.stringify(b).includes(goal)),'answer gets authoritative memory');
  }
  memory=next;
 }
 const card=memory.data.catalog.cards[0];
 if(language==='en'&&scenarioIndex===1)assert(card.changes.some(c=>c.field==='version'&&c.value==='v2.5.0'));
 else assert(card.changes.some(c=>c.field==='scope'&&c.value.includes(language==='en'?'production only, not staging':'только testing, не production')));
 if(language==='ru'&&scenarioIndex===0)assert.equal(card.changes.filter(c=>c.field==='scope').length,2);
 else for(const original of initialCard.changes)assert(card.changes.some(c=>JSON.stringify(c)===JSON.stringify(original)),'unrelated restrictions retained');
 const usage=(await f.api(root+'/usage')).body;
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,memory);assert.deepEqual((await f.api(root+'/usage')).body,usage);
});

for(const pendingIntent of ['read','write']) for(const independent of ['read','update']) test(`memory integration: stale ${pendingIntent} clarification cannot hijack independent ${independent}`,async t=>{
 const {readFile}=await import('node:fs/promises');
 const evidence=JSON.parse(await readFile(new URL('./fixtures/day25-cache-memory.json',import.meta.url),'utf8'));
 const before=structuredClone(evidence.results.find(row=>row.id==='cache.08').memory);
 before.data.catalog.pending={intent:pendingIntent,question:'Which unrelated task?',text:'Change scope to testing.',source:{id:'pending',at:1,order:0}};
 let extracted=0;
 const f=await httpFixture(t,{memoryProposal:()=>{extracted++;return {version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'existing',card:before.data.catalog.active,mention:{source:'current',quote:'target version'}},edits:[{kind:'set',field:'version',value:'v2.5.0',evidence:{source:'current',quote:'v2.5.0'}}]}]}};}});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(id,before.revision,JSON.stringify(before.data));
 const question=independent==='read'?'Explain temperature -30 °C deployment limits.':'Remember the target version is now v2.5.0, replacing v2.4.0.';
 const response=await f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question,turnId:randomUUID(),execute:true,rag:{...settings,enabled:false}});
 assert.equal(response.status,200,JSON.stringify(response.body));assert.equal(extracted,independent==='read'?0:1);
 const after=(await f.api(root+'/memory')).body;assert.equal(after.data.catalog.pending,undefined);
 if(independent==='read'){assert.deepEqual(after.data.catalog.cards,before.data.catalog.cards);assert(!JSON.stringify(f.seen).includes('Which unrelated task?'));}
 else assert(after.data.catalog.cards.some(c=>c.changes.some(ch=>ch.field==='version'&&ch.value==='v2.5.0')));
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,after);
});

for(const protectedContent of [false,true]) test(`memory integration: rejected proposal, bounded repair and persisted diagnostics (protected=${protectedContent})`,async t=>{
 const {readFile}=await import('node:fs/promises');
 const evidence=JSON.parse(await readFile(new URL('./fixtures/day25-retention-memory.json',import.meta.url),'utf8'));
 const before=evidence.results.find(row=>row.id==='retention.08').memory;
 let calls=0;const f=await httpFixture(t,{memoryProposal:()=>{
  const value=++calls===1?'staging':'production only, not staging';
  return {version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'existing',card:before.data.catalog.active,mention:{source:'current',quote:'audit'}},edits:[{kind:'set',field:'scope',value,evidence:{source:'current',quote:value}}]}]}};
 }});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(id,before.revision,JSON.stringify(before.data));
 if(protectedContent)await f.api(root+'/invariants','POST',{text:'Never mention "staging".'});
 const turnId=randomUUID();
 const response=await f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question:'Remember the audit covers production only, not staging.',turnId,execute:true,rag:{...settings,enabled:false}});
 assert.equal(response.status,protectedContent?409:200,JSON.stringify(response.body));assert.equal(calls,2);
 const events=(await f.api(root+'/events')).body;
 const entries=protectedContent?response.body.diagnostics.memoryValidation:events.filter(e=>e.type==='run').flatMap(e=>e.payload.memoryValidation??[]);
 assert.equal(entries.length,2);assert.equal(entries[0].reason,'Unsupported field evidence.');
 assert.equal(entries[0].source[0].role,'user');assert(entries[0].context.includes(before.data.catalog.active));
 assert.equal(entries[1].reason,undefined);
 if(protectedContent)assert(!JSON.stringify(entries).includes('staging'));
 else {assert.equal(entries[0].proposal.topic.updates[0].edits[0].value,'staging');assert.equal(entries[1].proposal.topic.updates[0].edits[0].value,'production only, not staging');}
 const memory=(await f.api(root+'/memory')).body;
 if(protectedContent){assert(!JSON.stringify(response.body).includes('staging'));assert.deepEqual(memory.data.catalog,before.data.catalog);}
 await f.restart();
 if(protectedContent){const error=f.db.prepare('SELECT error FROM week4_runs WHERE id=?').get(turnId).error;assert(!error.includes('staging'));assert.deepEqual(JSON.parse(error).diagnostics.memoryValidation,entries);}
 assert.deepEqual((await f.api(root+'/events')).body,events);assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

test('memory integration: clarification reply uses original provenance from an empty-session conversation',async t=>{
 const cite=(quote,source='current')=>({source,quote});
 let proposal;const f=await httpFixture(t,{memoryProposal:()=>proposal});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 const send=async question=>f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question,turnId:randomUUID(),execute:true,rag:{...settings,enabled:false}});
 proposal={version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'new',description:'prepare an audit',tags:[],mention:cite('prepare an audit')},edits:[]}]}};
 assert.equal((await send('Remember my goal is to prepare an audit.')).status,200);
 let memory=(await f.api(root+'/memory')).body;const card=memory.data.catalog.active;
 const original='Remember the audit covers production only, not staging.';
 proposal={version:1,facts:[],topic:{kind:'clarify',question:'Which task?',intent:'write'}};
 assert.equal((await send(original)).status,200);
 memory=(await f.api(root+'/memory')).body;assert.equal(memory.data.catalog.pending.text,original);
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,memory);
 proposal={version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'existing',card,mention:cite('audit')},edits:[{kind:'set',field:'scope',value:'production only, not staging',evidence:cite('production only, not staging','pending')}]}]}};
 const resolved=await send('audit');assert.equal(resolved.status,200,JSON.stringify(resolved.body));
 memory=(await f.api(root+'/memory')).body;assert.equal(memory.data.catalog.pending,undefined);
 const change=memory.data.catalog.cards[0].changes.find(c=>c.field==='scope');
 assert.equal(change.value,'production only, not staging');assert.equal(change.resolvedBy.evidence,'audit');assert.equal(change.evidence,'production only, not staging');
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

for(const language of ['en','ru'])for(const channel of ['scope','requirement','note','omitted'])test(`goal validation: contradictory ${language} initialization via ${channel} preserves prior memory across restart`,async t=>{
 const text=language==='en'?'Remember my goal is to audit production only. Constraint: staging.':'Запомни: моя цель — проверить только production. Ограничение: staging.';
 const goal=language==='en'?'to audit production only':'проверить только production',restriction=language==='en'?'Constraint: staging.':'Ограничение: staging.';
 const cite=quote=>({source:'current',quote});
 const edits=channel==='omitted'?[]:channel==='note'?[{kind:'append_note',evidence:cite(restriction)}]:[{kind:'set',field:channel,value:restriction,evidence:cite(restriction)}];
 const f=await httpFixture(t,{memoryProposal:()=>({version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'new',description:goal,tags:[],mention:cite(goal)},edits}]}})});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 const data={catalog:{cards:[{id:'prior',description:'Unrelated task',tags:[],changes:[{id:'old',at:1,order:1,field:'status',value:'active',evidence:'active'}]}]},covered:[],summary:'',facts:[],short:[],buffer:[],extracted:[]};
 f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(id,1,JSON.stringify(data));
 const before=(await f.api(root+'/memory')).body;
 const res=await f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question:text,execute:true,turnId:randomUUID(),rag:{...settings,enabled:false}});
 assert.equal(res.status,422,JSON.stringify(res.body));assert.deepEqual((await f.api(root+'/memory')).body,before);
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,before);
});

// Reviewed synthetic domain fixtures retain proposals, prior memory and user wording.
// Raw QA journals, transport envelopes and machine metadata remain private.
const {readFile:readFixture}=await import('node:fs/promises');
const capturedMemory=JSON.parse(await readFixture(new URL('./fixtures/day25-memory-proposals.json',import.meta.url),'utf8'));
test('captured memory evidence contains the unchanged 21 attempts across 13 turns and seven HTTP failures',()=>{
 assert.equal(capturedMemory.length,13);assert.equal(capturedMemory.reduce((n,r)=>n+r.entries.length,0),21);assert.equal(capturedMemory.filter(r=>r.recordedHttp===422).length,7);
});
for(const row of capturedMemory)test(`captured memory acceptance: ${row.id}`,async t=>{
 const {parseMemoryProposal,memoryValidationIssue}=await import('../shared/memory-proposal.ts');
 const {mapMemoryTopic,resolveProposalTarget}=await import('../shared/memory-proposal-mapper.ts');
 const before=structuredClone(row.before),catalog=structuredClone(before.data?.catalog??{cards:[]});
 const context=JSON.parse(row.entries[0].context);if(context.pending)catalog.pending=context.pending;else delete catalog.pending;
 const attempts=row.entries.map(entry=>{try{const p=parseMemoryProposal(entry.proposal);return {attempt:entry.attempt,plan:mapMemoryTopic(resolveProposalTarget(p.topic,catalog,row.question),catalog,row.question,{id:'replay',at:1900000000000,order:10000})};}catch(e){return {attempt:entry.attempt,issue:memoryValidationIssue(e)};}});
 let calls=0;const f=await httpFixture(t,{memoryProposal:()=>structuredClone(row.entries[Math.min(calls++,row.entries.length-1)].proposal)});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 if(before.data)f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(id,before.revision,JSON.stringify(before.data));
 const turnId=randomUUID(),res=await f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question:row.question,turnId,execute:true,rag:{...settings,enabled:false}});
 assert.equal(res.status,200,JSON.stringify(res.body));assert(calls<=2);
 const after=(await f.api(root+'/memory')).body,views=(after.data?.catalog?.cards??[]).map(currentCard);
 const writing=['cache.01','retention.01','retention.08','ru-cache.01','ru-cache.08','ru-auth.01','ru-auth.09'].includes(row.id);
 if(writing){
  assert.equal(res.body.memoryOutcome,'committed');assert.equal(views.length,1);
  assert.equal(views[0].description,row.entries[0].proposal.topic.updates[0].target.description);
  if(row.id==='cache.01')assert.equal(views[0].fields.requirement,'Keep latency <30 ms and never cache authentication errors.');
  else {const edit=row.entries[0].proposal.topic.updates[0].edits[0];assert.equal(views[0].fields[edit.field],edit.value);}
  assert(after.data.catalog.cards[0].changes.every(c=>c.evidence && c.id));
 }else{
  assert.deepEqual(after.data?.catalog?.cards??[],before.data?.catalog?.cards??[]);
  assert.equal(res.body.memoryOutcome,['cache.08','ru-cache.06'].includes(row.id)?'needs_clarification':'unchanged');
 }
 const events=(await f.api(root+'/events')).body;
 if(row.id==='cache.08'){assert(after.data.catalog.pending);assert(events.some(e=>e.type==='message'&&e.payload.role==='assistant'&&e.payload.text.includes('has not been saved')));}
 if(row.id==='cache.09'){assert.equal(calls,0);assert.equal(after.data?.catalog?.pending,undefined);}
 const usage=(await f.api(root+'/usage')).body;assert.equal(usage.total.knownTokens,f.seen.length*50);
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,after);assert.deepEqual((await f.api(root+'/usage')).body,usage);
 console.log('CAPTURED_MEMORY_RESULT '+JSON.stringify({id:row.id,recordedHttp:row.recordedHttp,http:res.status,memoryOutcome:res.body.memoryOutcome,attempts,consumedAttempts:calls,committedRecords:views,restart:true}));
});

test('memory write failures stay unsaved while independent reads and a subsequent valid initialization complete',async t=>{
 let proposal={version:1,facts:[],topic:{kind:'dialogue'}},calls=0;
 const f=await httpFixture(t,{memoryProposal:()=>{calls++;return proposal;}});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 const send=question=>f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question,turnId:randomUUID(),execute:true,rag:{...settings,enabled:false}});
 const failure=await send('Remember our goal is to prepare an ERR-42 retention audit. Never recommend retrying authentication failures.');
 assert.equal(failure.status,422);assert.equal(failure.body.memoryOutcome,'rejected');assert.equal(calls,2);
 assert.equal(failure.body.diagnostics.memoryValidation.at(-1).issue.path,'topic.kind');
 assert.deepEqual((await f.api(root+'/memory')).body,{revision:0,data:null});
 assert.equal((await f.api(root+'/events')).body.filter(e=>e.type==='message'&&e.payload.role==='assistant').length,0);
 const independent=await send('Find "connection reset" handling with delay <30ms.');assert.equal(independent.status,200);assert.equal(independent.body.memoryOutcome,'unchanged');assert.equal(calls,2);
 proposal=structuredClone(capturedMemory.find(r=>r.id==='retention.01').entries[0].proposal);
 assert.equal((await send(capturedMemory.find(r=>r.id==='retention.01').question)).body.memoryOutcome,'committed');
 let memory=(await f.api(root+'/memory')).body;const card=memory.data.catalog.active;
 proposal={version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'existing',card,mention:{source:'current',quote:'audit'}},edits:[{kind:'set',field:'requirement',value:'Never cache authentication failures.',evidence:{source:'current',quote:'Never cache authentication failures.'}}]}]}};
 const replacement=await send('Remember the audit requirement: Never cache authentication failures.');assert.equal(replacement.status,200,JSON.stringify(replacement.body));
 memory=(await f.api(root+'/memory')).body;
 assert.equal(currentCard(memory.data.catalog.cards[0]).fields.requirement,'Never cache authentication failures.');assert.equal(memory.data.catalog.cards[0].changes.filter(c=>c.field==='requirement').length,2);
 const recall=await send('What is our goal?');assert.equal(recall.status,200);assert.equal(recall.body.memoryOutcome,'unchanged');
 memory=(await f.api(root+'/memory')).body;await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,memory);
});

// Pending state is created through HTTP, not seeded as a synthetic authorization.
const pendingAuthorizationCases=[
 ...['Tell me the connection reset policy for the audit.','I need the audit connection reset policy.','Расскажи о политике повторов для аудита.','Нужна политика повторов для аудита.','Maybe audit.','Audit or release.','Наверное аудит.','Cancel the audit update.','Отмени обновление аудита.'].flatMap(question=>[false,true].map(proposeWrite=>({question,proposeWrite,expected:'unchanged'}))),
 ...['Audit.','For the audit.','I mean the audit.','Для аудита.'].map(question=>({question,proposeWrite:true,expected:'committed'})),
 ...['Update the audit version to v2.6.0.','Обнови версию аудита до v2.6.0.'].map(question=>({question,proposeWrite:true,expected:'committed',fresh:true})),
];
for(const c of pendingAuthorizationCases)test(`pending authorization HTTP: ${c.question} / proposalWrite=${c.proposeWrite}`,async t=>{
 let phase='clarify',calls=0;
 const f=await httpFixture(t,{memoryProposal:()=>{calls++;return {version:1,facts:[],topic:phase==='clarify'?{kind:'clarify',intent:'write',question:'Which task should receive version v2.5.0?'}:c.proposeWrite?{kind:'write',updates:[{target:{kind:'existing',card:'audit',mention:{source:'current',quote:/[а-я]/iu.test(c.question)?'аудит':'audit'}},edits:[{kind:'set',field:'version',value:c.fresh?'v2.6.0':'v2.5.0',evidence:{source:c.fresh?'current':'pending',quote:c.fresh?'v2.6.0':'v2.5.0'}}]}]}:{kind:'dialogue'}};}});
 const id=(await f.api('/api/week3/sessions','POST',{})).body.id,root='/api/week3/sessions/'+id;
 const catalog={active:'audit',cards:['audit','release'].map((name,i)=>({id:name,description:name==='audit'?'Audit':'Release',tags:name==='audit'?['аудит']:[],changes:[{id:'old-'+name,at:1,order:i,field:'version',value:'v2.4.0',evidence:'v2.4.0'}]}))};
 f.db.prepare('INSERT INTO week3_session_memory(sessionId,revision,data) VALUES(?,?,?)').run(id,1,JSON.stringify({catalog,covered:[],summary:'',facts:[],short:[],buffer:[],extracted:[]}));
 const send=question=>f.api('/api/week4/sessions/'+id+'/invariant-turn','POST',{provider:'openai',model:'gpt-5.6-luna',question,turnId:randomUUID(),execute:true,rag:{...settings,enabled:false}});
 const clarification=await send('Remember the target version is v2.5.0.');assert.equal(clarification.status,200);assert.equal(clarification.body.memoryOutcome,'needs_clarification');
 const pending=(await f.api(root+'/memory')).body;assert(pending.data.catalog.pending);assert.deepEqual(pending.data.catalog.cards,catalog.cards);
 phase='reply';const result=await send(c.question);assert.equal(result.status,200,JSON.stringify(result.body));assert.equal(result.body.memoryOutcome,c.expected);assert(calls<=2,'no extra extraction stage');
 const after=(await f.api(root+'/memory')).body;
 if(c.expected==='unchanged')assert.deepEqual(after.data.catalog.cards,catalog.cards);
 else {assert.equal(currentCard(after.data.catalog.cards[0]).fields.version,c.fresh?'v2.6.0':'v2.5.0');assert.equal(after.data.catalog.cards[0].changes.length,2);assert.deepEqual(after.data.catalog.cards[1],catalog.cards[1]);
  const change=after.data.catalog.cards[0].changes.at(-1);if(c.fresh)assert.equal(change.resolvedBy,undefined);else {assert.equal(change.id,pending.data.catalog.pending.source.id);assert(change.resolvedBy?.evidence);}}
 assert.equal(after.data.catalog.pending,undefined);
 await f.restart();assert.deepEqual((await f.api(root+'/memory')).body,after);
});

// Replays frozen RAG inputs/context. Provider outputs are controlled; this is
// contract verification, not a new live semantic evaluation.
const finalRagCaptures=JSON.parse(await readFixture(new URL('./fixtures/day25-rag-context.json',import.meta.url),'utf8'));
for(const id of ['cache.05','ru-cache.05','ru-cache.06','ru-cache.07','ru-auth.03','ru-auth.08'])test(`final RAG captured handoff: ${id}`,async()=>{
 const {turn,record}=finalRagCaptures.find(c=>c.turn.m.id===id);
 const standalone=id==='cache.05'?record.result.conversation.standaloneQuestion:turn.m.expectedStandalone;
 const f=fixture('lexical',false,turn.m.text);f.control.rewrite=standalone;
 f.request.messages=[...structuredClone(record.result.conversation.memory),{role:'user',content:turn.m.text}];
 const sources=structuredClone(record.result.sources.length?record.result.sources:finalRagCaptures.find(c=>c.turn.m.id==='ru-cache.05').record.result.sources);
 f.rag.service.lexical.retrieve=async(q)=>{f.calls.lexical.push(q);return sources;};
 const invoke=async args=>{
  const evidence=JSON.parse(args.messages.at(-1).content.slice(args.messages.at(-1).content.indexOf('{')));
  assert.equal(evidence.question,standalone,'answer must receive the same resolved question as retrieval');
  assert(args.messages.some(m=>m.content===turn.m.text),'original user instruction remains available');
  assert.match(args.messages[0].content,/resolved question/i);
  const source=id==='cache.05'?sources.find(s=>s.text.includes('expire after 60 seconds')):sources[0];
  const quote=id==='cache.05'?'SKU-AB_42 v2.4.0 cache entries expire after 60 seconds.':source.text;
  f.control.answer=JSON.stringify({outcome:'answer',answer:`${quote} [${source.ref}]`,quotations:[{ref:source.ref,text:quote}]});
  return f.invoke(args);
 };
 const result=await f.rag.complete(f.request,invoke,{context:f.context,dispatchGuardSupported:true});
 assert.equal(f.calls.reconstruct,1);assert.equal(f.calls.lexical.length,1);assert.equal(f.calls.lexical[0].question,standalone);assert.equal(f.calls.answer,1);
 assert.equal(f.rag.snapshot().result.quotationValidation.confirmed.length,1);
 if(id==='cache.05'){assert.match(result.text,/expire after 60 seconds/);assert.doesNotMatch(result.text,/1000 entries/);}
 const prompt=f.rag.snapshot().result.conversation.reconstruction.request.body.messages;
 assert.match(prompt[0].content,/environment/);assert.match(prompt[0].content,/Do not broaden/);
 assert.deepEqual(JSON.parse(prompt[1].content).recent_questions,f.request.messages.slice(0,-1).filter(m=>m.role==='user').slice(-3));
});
for(const [question,expected] of [
 ['А сколько действует этот токен?',true],['А какие между ними интервалы?',true],['Что произойдёт с этим значением?',true],
 ['Как работает кеш и когда он очищается?',false],['Расскажи о сервисе «Маяк» и его настройках.',false],
 ['What is ERR-42 retention and how long does it last?',false],['Explain the cache policy and how it works.',false],
 ['How do I change that setting in testing?',true],['А как изменить это значение в testing?',true],
 ['В сервисе «Маяк» как это настроить?',true],
])test(`final RAG EN/RU contextual decision: ${question}`,()=>assert.equal(needsReconstruction(question),expected));
for(const language of ['en','ru'])for(const path of ['no_history','ambiguous','empty','invalid_quote','model_insufficient'])test(`final RAG localized fallback: ${language}/${path}`,async()=>{
 const question=language==='ru'?'А как это настроить?':'How do I configure that?';
 const f=fixture('lexical',false,question);f.control.rewrite=path==='ambiguous'?'':(language==='ru'?'Как настроить сервис?':'How do I configure the service?');
 if(path==='no_history')f.request.messages=[{role:'user',content:question}];
 if(path==='empty')f.control.empty=true;
 if(path==='invalid_quote')f.control.answer=JSON.stringify({outcome:'answer',answer:'Claim [S1]',quotations:[{ref:'S1',text:'invented quotation'}]});
 if(path==='model_insufficient')f.control.answer=JSON.stringify({outcome:'insufficient_evidence',answer:'not enough',quotations:[]});
 const answer=await f.rag.complete(f.request,f.invoke,{context:f.context,dispatchGuardSupported:true});
 assert.match(answer.text,language==='ru'?/[А-Яа-яё]/u:/(clarify|Insufficient)/);
 if(language==='ru')assert.doesNotMatch(answer.text,/Please clarify|Insufficient knowledge/);
 assert.equal(f.rag.snapshot().result.insufficient,true);
 if(path==='invalid_quote'){assert.equal(f.rag.snapshot().result.quotationValidation.confirmed.length,0);assert.equal(f.rag.snapshot().result.quotationValidation.unconfirmed[0].reason,'not_verbatim');}
});

for(const question of ['How does that affect CACHE_TTL_SECONDS in testing?','А как это влияет на CACHE_TTL_SECONDS в testing?'])test(`final RAG preserves explicit parameter and environment: ${question}`,async()=>{
 const standalone='Explain the effect on CACHE_TTL_SECONDS for service Mayak in testing.';
 const f=fixture('lexical',false,question);f.control.rewrite=standalone;
 await f.rag.complete(f.request,f.invoke,{context:f.context,dispatchGuardSupported:true});
 assert.equal(f.calls.lexical[0].question,standalone);
 const data=JSON.parse(f.control.sent.messages.at(-1).content.split('\n').slice(1).join('\n'));
 assert.equal(data.question,standalone);assert.match(f.control.sent.messages[0].content,/specific entity.*parameter.*environment/);
 assert.match(f.control.sent.messages[0].content,/[а-я]/iu.test(question)?/Respond in Russian/:/Respond in English/);
 const changed=fixture('lexical',false,question);changed.control.rewrite=standalone.replace('CACHE_TTL_SECONDS','CACHE_MAX_ENTRIES');
 await assert.rejects(changed.rag.complete(changed.request,changed.invoke,{context:changed.context,dispatchGuardSupported:true}));
 assert.equal(changed.calls.answer+changed.calls.lexical.length,0);
});
