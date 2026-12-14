import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import {
  createQueryHistory,
  queryHistoryRoutes,
} from "./knowledge-query-history.mjs";
import { RagService, conversationalAdapter } from "./knowledge-rag.mjs";
import { createSavedProviderTransport } from "./credentials.mjs";
import { createProviderRegistry } from "../shared/provider-registry.ts";
import { executionSnapshot } from "./knowledge-execution-snapshot.mjs";
import { RetrievalUnavailable } from "./knowledge-retrieval-failure.mjs";
const question = {
  question: "Which synthetic source?",
  enabled: true,
  strategy: "Fixed Size",
  retrievalMode: "vector",
  topK: 3,
  threshold: null,
  provider: "openai",
  model: "gpt-5.6-luna",
};
const chunk = {
  ref: "S1",
  chunk_id: "c1",
  batch_id: "b",
  document_id: "d",
  file_name: "synthetic.txt",
  text: "Original immutable evidence",
  score: 0.9,
  chunking_strategy: "Fixed Size",
};
function fixture(t, { status = 200, guard = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "d23-history-execution-")),
    path = join(dir, "test.sqlite"),
    db = new DatabaseSync(path),
    history = createQueryHistory(db);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const calls = [];
  // Synthetic store only: never access the real credential store.
  const key = "fixture-only-secret-value";
  const raw = {
    id: "response-synthetic",
    model: question.model,
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify({outcome:"answer",answer:"Evidence [S1]",quotations:[{ref:"S1",text:chunk.text}]}) }],
      },
    ],
    usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 },
    status: "completed",
    metadata: {
      api_key: key,
      nested: { authorization: "Bearer fixture-private" },
      echo: key,
    },
  };
  const transport = createSavedProviderTransport(
    { status: async () => true, read: async () => key },
    async (_url, options) => {
      calls.push(JSON.parse(options.body));
      return new Response(
        JSON.stringify(
          status === 200
            ? raw
            : {
                error: {
                  message: "synthetic denied " + key,
                  code: "invalid_api_key",
                },
              },
        ),
        { status },
      );
    },
    async () => {},
    () => ({ timeZone: "UTC", localDateTime: "2026-12-02T12:00:00+00:00" }),
  );
  const retrieval = {
    approvalEligibility: {},
    retrieve: async (_q, stats) => {
      stats.rawCandidates = [
        { ...chunk, rank: 1, accepted: true },
        {
          ...chunk,
          chunk_id: "other",
          text: "Outside context",
          score: 0.7,
          rank: 2,
          accepted: true,
        },
      ];
      stats.rawCandidateCount = 2;
      return [{ ...chunk }];
    },
    filterCurrent: (s) => s,
    checkCurrent: () => {},
    dispatch: (_s, _stats, invoke) => {
      if (!guard) throw Error("Synthetic eligibility failure");
      return invoke();
    },
  };
  const factory = conversationalAdapter(
    createProviderRegistry(),
    transport,
    async () => {},
    { guardedTransport: true },
  );
  return {
    db,
    history,
    calls,
    key,
    raw,
    path,
    factory,
    service: new RagService(retrieval, factory, undefined, history),
  };
}
test("persists the exact dispatched body, sanitized raw response, usage and complete immutable candidates", async (t) => {
  const f = fixture(t),
    answer = await f.service.ask(question);
  assert.equal(answer.status, 200);
  assert.equal(f.calls.length, 1);
  const r = f.history.list().items[0].result;
  assert.deepEqual(r.providerRequest.body, f.calls[0]);
  assert.match(
    r.providerRequest.body.instructions,
    /Current server time: 2026/,
  );
  assert.match(
    r.providerRequest.body.input[0].content,
    /Answer the question using only evidence/,
  );
  assert.equal(
    JSON.parse(r.providerRequest.body.input[1].content).question,
    question.question,
  );
  assert.equal(
    JSON.parse(r.providerRequest.body.input[1].content).sources[0].text,
    chunk.text,
  );
  assert.equal(r.providerRequest.body.max_output_tokens, 768);
  assert.equal(r.providerResponse.body.id, "response-synthetic");
  assert.equal(r.providerResponse.body.usage.total_tokens, 25);
  assert.equal(r.providerResponse.body.status, "completed");
  assert.equal(r.providerResponse.representation, "json");
  assert.equal(r.stats.inputTokens, 20);
  assert.equal(r.stats.outputTokens, 5);
  assert.equal(r.stats.totalLlmTokens, 25);
  assert.equal(r.candidates.length, 2);
  assert.equal(r.candidates[0].ref, "S1");
  assert.equal(r.candidates[1].ref, undefined);
  assert.equal(r.candidates[1].included_in_context, false);
  assert(!JSON.stringify(r).includes(f.key));
  assert(!JSON.stringify(r).includes("fixture-private"));
  assert.equal(r.providerResponse.body.metadata.api_key, "[redacted]");
  // Reopen a separate connection: snapshots do not depend on active source rows.
  const reopened = new DatabaseSync(f.path);
  try {
    assert.deepEqual(createQueryHistory(reopened).list().items[0].result, r);
  } finally {
    reopened.close();
  }
});
test("failed provider responses preserve sanitized actual bodies and errors without replay", async (t) => {
  const f = fixture(t, { status: 401 }),
    answer = await f.service.ask(question),
    row = f.history.list().items[0];
  assert.equal(answer.status, 502);
  assert.equal(f.calls.length, 1);
  assert.equal(row.status, "failed");
  assert.equal(row.result.providerResponse.status, 401);
  assert.match(row.result.error, /provider/);
  assert(!JSON.stringify(row).includes(f.key));
  assert.match(row.result.providerResponse.body.error.message, /redacted/);
});
test("guard rejection and empty retrieval never fabricate dispatched request or response snapshots", async (t) => {
  const f = fixture(t, { guard: false });
  await f.service.ask(question);
  assert.equal(f.calls.length, 0);
  assert.equal(f.history.list().items[0].result.providerRequest, null);
  const empty = new RagService(
    { retrieve: async () => [], checkCurrent: () => {} },
    async () => ({}),
    undefined,
    f.history,
  );
  assert.equal(
    (await empty.ask({ ...question, question: "Empty evidence?" })).body
      .insufficient,
    true,
  );
  assert.equal(
    f.history.list().items.find((r) => r.request.question === "Empty evidence?")
      .result.providerResponse,
    null,
  );
});
test("clear is persistent, idempotent, removes all execution types and rolls back atomically", (t) => {
  const f = fixture(t);
  // Sentinel records represent independent modules; no cascade may leave history.
  f.db.exec(
    "CREATE TABLE preserved_modules(kind TEXT PRIMARY KEY,payload TEXT); INSERT INTO preserved_modules VALUES('documents','doc'),('chunks','chunk'),('approvals','approved'),('embeddings','cached'),('indexes','verified'),('provider','configured');",
  );
  const preserved = f.db
    .prepare("SELECT * FROM preserved_modules ORDER BY kind")
    .all();
  for (const status of ["completed", "failed", "degraded"]) {
    const id = f.history.begin({ ...question, question: status });
    f.history.finish(id, {
      answer: status,
      error: status === "failed" ? "sanitized error" : null,
      warning: status === "degraded" ? "Vector unavailable" : null,
      providerRequest: { body: { input: "synthetic" } },
      stats: {},
    });
  }
  f.history.begin({ ...question, question: "running" });
  f.db.exec(
    "CREATE TRIGGER prevent_history_clear BEFORE DELETE ON knowledge_query_history WHEN OLD.request LIKE '%failed%' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;",
  );
  assert.throws(() => f.history.clear(), /synthetic failure/);
  assert.equal(f.history.list().total, 4);
  f.db.exec("DROP TRIGGER prevent_history_clear");
  assert.equal(f.history.clear().deleted, 4);
  assert.deepEqual(
    f.db.prepare("SELECT * FROM preserved_modules ORDER BY kind").all(),
    preserved,
  );
  assert.equal(f.history.overview().executions, 0);
  assert.equal(f.history.clear().deleted, 0);
  const reopened = new DatabaseSync(f.path);
  try {
    assert.equal(createQueryHistory(reopened).list().total, 0);
  } finally {
    reopened.close();
  }
});
test("clear route requires local origin, JSON and explicit confirmation", async (t) => {
  const f = fixture(t),
    route = queryHistoryRoutes(f.history);
  f.history.begin(question);
  async function request(body, origin) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, {
      method: "DELETE",
      url: "/api/knowledge/query-history",
      headers: {
        host: "127.0.0.1:1",
        "content-type": "application/json",
        "x-day18-ui": "knowledge",
        ...(origin ? { origin } : {}),
      },
      socket: { remoteAddress: "127.0.0.1" },
    });
    let response;
    await route(req, req.url, (status, body) => {
      response = { status, body };
    });
    return response;
  }
  assert.equal(
    (await request({ confirm: true }, "https://evil.invalid")).status,
    403,
  );
  assert.equal((await request({ confirm: false })).status, 400);
  assert.equal(f.history.list().total, 1);
  assert.equal((await request({ confirm: true })).body.deleted, 1);
  assert.equal(f.history.list().total, 0);
});
test("redaction excludes nested authentication metadata but preserves content and usage fields", () => {
  const snapshot = executionSnapshot({
    headers: { Authorization: "fixture" },
    nested: [
      {
        access_token: "fixture",
        password: "fixture",
        text: "Bearer fixture-secret sk-fixture123456",
      },
    ],
    usage: { input_tokens: 1, output_tokens: 2 },
  });
  assert.equal(snapshot.headers, "[redacted]");
  assert.equal(snapshot.nested[0].access_token, "[redacted]");
  assert.equal(snapshot.nested[0].password, "[redacted]");
  assert(!JSON.stringify(snapshot).includes("fixture-secret"));
  assert.equal(snapshot.usage.input_tokens, 1);
});

test("degraded Hybrid history retains its warning, outcomes, actual payloads and dispatched candidate references", async (t) => {
  const f = fixture(t);
  const lexical = {
    scope: () => {},
    retrieve: async () => [
      { ...chunk, rank: 1, search_source: "lexical", bm25_score: -1 },
    ],
    filterCurrent: (s) => s,
    approvalEligibility: { dispatch: (_s, _c, _m, invoke) => invoke() },
  };
  const vector = {
    retrieve: async () => {
      throw new RetrievalUnavailable("vector");
    },
  };
  const rag = new RagService(vector, f.factory, undefined, f.history, lexical);
  const answer = await rag.ask({
    ...question,
    retrievalMode: "hybrid",
    vectorTopK: 3,
    lexicalTopK: 3,
    finalTopK: 5,
  });
  assert.equal(answer.status, 200);
  assert.equal(f.calls.length, 1);
  const row = f.history.list().items[0];
  assert.equal(row.request.retrievalMode, "hybrid");
  assert.equal(row.result.stats.hybrid.degraded, true);
  assert.equal(row.result.stats.hybrid.outcomes.vector.status, "failed");
  assert.equal(row.result.stats.hybrid.outcomes.lexical.status, "success");
  assert.match(row.result.warning, /Vector Search is unavailable/);
  assert.equal(row.result.candidates[0].ref, "S1");
  assert.equal(row.result.candidates[0].included_in_context, true);
  assert.deepEqual(row.result.providerRequest.body, f.calls[0]);
  assert.equal(row.result.providerResponse.body.id, "response-synthetic");
});

test("historical source and candidate citations match final dispatch after an eligibility change", async (t) => {
  const f = fixture(t),
    a = { ...chunk },
    b = {
      ...chunk,
      chunk_id: "second",
      ref: "S2",
      text: "Second eligible evidence",
    };
  f.service.retrieval.retrieve = async (_q, stats) => {
    stats.rawCandidates = [
      { ...a, rank: 1 },
      { ...b, rank: 2 },
    ];
    return [a, b];
  };
  f.service.retrieval.filterCurrent = (sources) =>
    sources
      .filter((s) => s.chunk_id === "second")
      .map((s) => ({ ...s, ref: "S1" }));
  const answer = await f.service.ask(question);
  assert.equal(answer.status, 200);
  const dispatched = JSON.parse(f.calls[0].input[1].content).sources;
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].ref, "S1");
  assert.equal(dispatched[0].text, b.text);
  const r = f.history.list().items[0].result;
  assert.equal(r.sources.find((s) => s.chunk_id === "second").ref, "S1");
  assert.equal(r.sources.find((s) => s.chunk_id === a.chunk_id).ref, undefined);
  assert.equal(r.candidates.find((s) => s.chunk_id === "second").ref, "S1");
  assert.equal(
    r.candidates.find((s) => s.chunk_id === a.chunk_id).ref,
    undefined,
  );
});

test("chat-provider diagnostics preserve the actual server-timed payload, finish reason and usage without headers", async () => {
  let sent, request, response;
  const transport = createSavedProviderTransport(
    { status: async () => true, read: async () => "synthetic-secret" },
    async (_url, options) => {
      sent = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          id: "chat-id",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: "Synthetic answer" },
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
        }),
      );
    },
    async () => {},
    () => ({ timeZone: "UTC", localDateTime: "2026-12-02T12:00:00+00:00" }),
  );
  await transport(
    "opencode-console",
    {
      model: "synthetic",
      messages: [
        { role: "system", content: "Actual instruction" },
        { role: "user", content: "Question" },
      ],
      max_completion_tokens: 768,
      parameters: { temperature: 0.2 },
    },
    undefined,
    undefined,
    undefined,
    {
      request: (value) => {
        request = value;
      },
      response: (value) => {
        response = value;
      },
    },
  );
  assert.deepEqual(request.body, sent);
  assert.match(request.body.messages[0].content, /Current server time/);
  assert.equal(request.body.temperature, 0.2);
  assert.equal(response.body.choices[0].finish_reason, "stop");
  assert.equal(response.body.usage.total_tokens, 5);
  assert(!JSON.stringify({ request, response }).includes("Authorization"));
});
