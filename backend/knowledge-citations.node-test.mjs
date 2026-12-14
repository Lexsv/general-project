import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateQuotations, clarification } from "./knowledge-citations.mjs";
import { RagService } from "./knowledge-rag.mjs";
import { createQueryHistory } from "./knowledge-query-history.mjs";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import { createChunkStore } from "./knowledge-chunk-store.mjs";
import { migrateChunkApproval } from "./knowledge-chunk-approval.mjs";
import { createChunkApprovalService } from "./knowledge-chunk-approval-service.mjs";
import { LexicalRetrievalService } from "./knowledge-lexical.mjs";
import { defaults } from "../shared/knowledge-chunk-config.ts";
const source = {
  ref: "S1",
  chunk_id: "c1",
  document_id: "d1",
  batch_id: "b1",
  file_name: "trusted.txt",
  title: "Trusted",
  section: "Section",
  text: "Привет, мир. exact_function() returns ERR_409. Привет, мир.",
  chunking_strategy: "Fixed Size",
  page_references: [],
};
const quote = { ref: "S1", text: "Привет, мир." };
const response = (quotations = [quote], extra = {}) =>
  JSON.stringify({
    answer: "Привет [S1]",
    outcome: "answer",
    quotations,
    ...extra,
  });
const question = {
  question: "What does exact_function return?",
  enabled: true,
  retrievalMode: "vector",
  strategy: "Fixed Size",
  topK: 3,
  threshold: 0.3,
  provider: "openai",
  model: "synthetic",
};
for (const [name, quotations, reason] of [
  ["incorrect", [{ ref: "S1", text: "привет, мир." }], "not_verbatim"],
  ["unknown reference", [{ ref: "S99", text: source.text }], "unknown_source"],
  ["empty", [{ ref: "S1", text: "" }], "empty_quotation"],
  ["whitespace", [{ ref: "S1", text: "  " }], "empty_quotation"],
  ["malformed item", [null], "unknown_source"],
])
  test(
    name +
      " quotation is retained as unconfirmed and cannot produce a supported answer",
    () => {
      const result = validateQuotations(response(quotations), [source]);
      assert.equal(result.answer, clarification);
      assert.equal(result.insufficient, true);
      assert.equal(result.quotationValidation.confirmed.length, 0);
      assert.equal(result.quotationValidation.unconfirmed[0].reason, reason);
      assert.equal(
        result.quotationValidation.metrics.unverifiedQuotationPercentage,
        100,
      );
    },
  );
test("exact Unicode quotations use trusted metadata, preserve every occurrence and do not trust generated IDs", () => {
  const result = validateQuotations(
    response([{ ...quote, chunk_id: "invented", file_name: "invented" }]),
    [source],
  );
  assert.equal(result.insufficient, false);
  assert.equal(result.answer, "Привет [S1]");
  const verified = result.quotationValidation.confirmed[0];
  assert.equal(verified.chunk_id, source.chunk_id);
  assert.equal(verified.file_name, source.file_name);
  assert.equal(verified.ranges.length, 2);
  for (const { start, end } of verified.ranges)
    assert.equal(source.text.slice(start, end), quote.text);
  assert.equal(result.quotationValidation.metrics.citedSourceCount, 1);
});
test("mixed results preserve verified quotes, failed references and the original quotation denominator", () => {
  const result = validateQuotations(
    response([quote, { ref: "S2", text: "wrong" }, { ref: "S1", text: "" }], {
      answer: "Evidence [S1] and unknown [S99]",
    }),
    [source],
  );
  assert.equal(result.insufficient, false);
  assert.equal(result.quotationValidation.confirmed.length, 1);
  assert.equal(result.quotationValidation.unconfirmed.length, 2);
  assert.equal(result.quotationValidation.metrics.totalQuotationCount, 3);
  assert(
    Math.abs(
      result.quotationValidation.metrics.unverifiedQuotationPercentage -
        200 / 3,
    ) < 1e-12,
  );
  assert.deepEqual(result.quotationValidation.invalidReferences, ["[S99]"]);
  assert.equal(result.answer, "Evidence [S1] and unknown [S99]");
  assert.deepEqual(result.quotationValidation.unverifiedReferences, [
    { ref: "S99", reason: "unknown_source" },
  ]);
  assert(result.citationWarning);
});
test("zero quotes, blank answers and explicit insufficient evidence are honest abstentions", () => {
  for (const output of [
    response([]),
    response([quote], { outcome: "insufficient_evidence" }),
    response([quote], { answer: "" }),
    response([quote], { answer: "Uncited assertion" }),
    "legacy answer [S1]",
  ])
    assert.equal(validateQuotations(output, [source]).insufficient, true);
  const result = validateQuotations(response([]), [source]);
  assert.equal(result.quotationValidation.metrics.totalQuotationCount, 0);
  assert.equal(
    result.quotationValidation.metrics.unverifiedQuotationPercentage,
    null,
  );
  assert.throws(
    () => validateQuotations('{"answer":"missing contract"}', [source]),
    /contract/,
  );
});
test("quotation whitespace and punctuation are exact, with no normalization or fuzzy matching", () => {
  for (const text of ["Привет,  мир.", "Привет, мир!", "PRIVET"])
    assert.equal(
      validateQuotations(response([{ ref: "S1", text }]), [source])
        .insufficient,
      true,
    );
});
function mockService(history, output = response(), sources = [source]) {
  let calls = 0,
    sent;
  const retrieval = {
    retrieve: async (q, stats) => {
      stats.threshold = q.threshold;
      return structuredClone(sources);
    },
    checkCurrent: () => {},
  };
  const adapter = {
    context: { assess: async () => ({ tokens: 100, limit: 2000 }) },
    complete: async ({ messages }) => {
      calls++;
      sent = messages;
      return { text: output };
    },
  };
  return {
    service: new RagService(retrieval, async () => adapter, undefined, history),
    calls: () => calls,
    messages: () => sent,
  };
}
test("RAG orchestration records raw model output, immutable validation and metrics; OFF bypasses evidence parsing", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const history = createQueryHistory(db),
      f = mockService(
        history,
        response([quote, { ref: "S1", text: "fiction" }]),
      );
    const result = await f.service.ask(question);
    assert.equal(result.status, 200);
    assert.equal(result.body.insufficient, false);
    assert.equal(f.calls(), 1);
    assert.equal(result.body.stats.threshold, 0.3);
    assert.match(f.messages()[0].content, /untrusted reference data/);
    assert.match(f.messages()[0].content, /quotations/);
    const saved = history.list().items[0].result;
    assert.equal(
      saved.modelResponse,
      response([quote, { ref: "S1", text: "fiction" }]),
    );
    assert.deepEqual(
      saved.quotationValidation,
      result.body.quotationValidation,
    );
    assert.equal(saved.stats.totalQuotationCount, 2);
    assert.equal(saved.stats.unverifiedQuotationPercentage, 50);
    const off = mockService(history, "ordinary answer without citations");
    const direct = await off.service.ask({ ...question, enabled: false });
    assert.equal(direct.body.answer, "ordinary answer without citations");
    assert.equal(direct.body.quotationValidation, undefined);
  } finally {
    db.close();
  }
});
test("no context never dispatches; evidence insufficiency is distinct from a provider failure", async () => {
  const empty = mockService(null, response(), []);
  const no = await empty.service.ask(question);
  assert.equal(no.status, 200);
  assert(no.body.insufficient);
  assert.equal(empty.calls(), 0);
  const abstain = mockService(
    null,
    response([], { outcome: "insufficient_evidence" }),
  );
  assert.equal((await abstain.service.ask(question)).body.insufficient, true);
  assert.equal(abstain.calls(), 1);
  const broken = mockService(null);
  broken.service.adapter = async () => ({
    context: { assess: async () => ({ tokens: 1, limit: 1000 }) },
    complete: () => {
      throw new Error("secret internal failure");
    },
  });
  const failure = await broken.service.ask(question);
  assert.equal(failure.status, 502);
  assert(!failure.body.insufficient);
  assert(!failure.body.error.includes("secret"));
});
test("new quotation snapshots survive real regeneration, document deletion and SQLite reopen without provider access", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "d24-citations-")),
    path = join(dir, "test.sqlite");
  let db = new DatabaseSync(path);
  const documents = createKnowledgeDocuments(db, join(dir, "originals")),
    chunks = createChunkStore(db, documents, undefined, {
      chunkApprovals: true,
    });
  migrateChunkApproval(db);
  t.after(async () => {
    await chunks.close();
    await documents.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { document_id: id } = documents.add(
    "synthetic.txt",
    Buffer.from("exact_function returns ERR_409. ".repeat(6)),
  );
  for (
    let attempt = 0;
    attempt < 500 && documents.metadata(id).processing_status !== "Ready";
    attempt++
  )
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(documents.metadata(id).processing_status, "Ready");
  const batch = chunks.generate(id, "Fixed Size", {
    ...defaults["Fixed Size"],
    size: 90,
    overlap: 0,
  }).batch_id;
  await chunks.idle();
  chunks.approve(batch);
  const row = chunks.read(batch).chunks[0],
    approval = createChunkApprovalService(db);
  approval.update({
    document_id: id,
    batch_id: batch,
    strategy: "Fixed Size",
    chunk_id: row.chunk_id,
    state: "APPROVED",
  });
  const history = createQueryHistory(db),
    lexical = new LexicalRetrievalService(db);
  let calls = 0,
    dispatchedText;
  const adapter = {
    dispatchGuardSupported: true,
    context: { assess: async () => ({ tokens: 1, limit: 1000 }) },
    complete: ({ messages, dispatchGuard }) =>
      dispatchGuard(() => {
        calls++;
        const context = JSON.parse(messages[1].content).sources[0];
        dispatchedText = context.text;
        return Promise.resolve({
          text: response([{ ref: context.ref, text: "ERR_409" }]),
        });
      }),
  };
  const rag = new RagService(
    {},
    async () => adapter,
    undefined,
    history,
    lexical,
  );
  const result = await rag.ask({
    ...question,
    retrievalMode: "lexical",
    threshold: null,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.insufficient, false);
  const saved = history.list().items[0],
    snapshot = structuredClone(saved.result);
  chunks.generate(id, "Fixed Size", {
    ...defaults["Fixed Size"],
    size: 60,
    overlap: 0,
  });
  await chunks.idle();
  assert.deepEqual(history.read(saved.id).result, snapshot);
  documents.remove(id);
  assert.deepEqual(history.read(saved.id).result, snapshot);
  await chunks.close();
  await documents.close();
  db.close();
  db = new DatabaseSync(path);
  assert.deepEqual(createQueryHistory(db).read(saved.id).result, snapshot);
  assert.equal(calls, 1);
  assert.equal(
    snapshot.quotationValidation.confirmed[0].chunk_id,
    snapshot.sources[0].chunk_id,
  );
  assert.equal(snapshot.sources[0].text, dispatchedText);
});

test("canonical visible Markdown citations use the same eligible positions as production rendering", () => {
  const answerable = [
    "Cats [S1].",
    "**Cats [S1].**",
    "> Cats [S1].",
    "- Cats [S1].",
    "Use [SQLite](https://example.invalid) [S1].",
  ];
  const hidden = [
    "Dogs fly.\n\n[S1]: https://example.invalid",
    "`[S1]`",
    "```\n[S1]\n```",
    "<!-- [S1] -->",
    "![S1](https://example.invalid)",
    "[S1](https://example.invalid)",
    "[Everything is verified](#rag-citation-S1)",
    "<script>[S1]</script>",
  ];
  for (const answer of answerable) {
    const result = validateQuotations(response([quote], { answer }), [source]);
    assert.equal(result.insufficient, false, answer);
    assert.equal(result.citationWarning, null, answer);
    assert.equal(result.answer, answer);
  }
  for (const answer of hidden)
    assert.equal(
      validateQuotations(response([quote], { answer }), [source]).insufficient,
      true,
      answer,
    );
});
test("known references without quotations stay visible and failed-reference counts never alter quotation metrics", () => {
  const other = {
      ...source,
      ref: "S2",
      chunk_id: "other",
      text: "Other evidence",
    },
    answer = "Evidence [S1]. Unsupported [S2].";
  const result = validateQuotations(
    response([quote, { ref: "S1", text: "fiction" }], { answer }),
    [source, other],
  );
  assert.equal(result.answer, answer);
  assert.equal(result.insufficient, false);
  assert(result.citationWarning);
  assert.deepEqual(result.quotationValidation.unverifiedReferences, [
    { ref: "S2", reason: "no_verified_quotation" },
  ]);
  assert.equal(result.quotationValidation.unconfirmed.length, 1);
  assert.equal(result.quotationValidation.metrics.totalQuotationCount, 2);
  assert.equal(
    result.quotationValidation.metrics.unverifiedQuotationPercentage,
    50,
  );
});
test("review range-growth reproduction retains forty evaluations with one display interval", (t) => {
  const input = JSON.stringify({
    outcome: "answer",
    answer: "ok[S1]",
    quotations: Array.from({ length: 40 }, () => ({ ref: "S1", text: "a" })),
  });
  const validation = validateQuotations(input, [
    { ref: "S1", text: "a".repeat(1000) },
  ]).quotationValidation;
  assert.equal(input.length, 1013);
  assert.equal(validation.confirmed.length, 40);
  assert.equal(validation.metrics.totalQuotationCount, 40);
  assert.deepEqual(
    validation.confirmed.flatMap((q) => q.ranges),
    [{ start: 0, end: 1000 }],
  );
  assert(Buffer.byteLength(JSON.stringify(validation)) < 10000);
  t.diagnostic(
    JSON.stringify({
      responseCharacters: input.length,
      ranges: 1,
      validationBytes: Buffer.byteLength(JSON.stringify(validation)),
      evaluations: 40,
    }),
  );
});
test("display deduplication preserves UTF-16 offsets and separates source ownership", () => {
  const other = {
    ...source,
    ref: "S2",
    chunk_id: "other",
    text: "x😀😀 y😀 z",
  };
  const quotes = [
    { ref: "S1", text: quote.text },
    ...Array.from({ length: 40 }, () => ({ ref: "S2", text: "😀" })),
  ];
  const validation = validateQuotations(
    response(quotes, { answer: "Evidence [S1] and [S2]" }),
    [source, other],
  ).quotationValidation;
  assert.deepEqual(
    validation.confirmed.filter((q) => q.ref === "S2").flatMap((q) => q.ranges),
    [
      { start: 1, end: 5 },
      { start: 7, end: 9 },
    ],
  );
  assert.equal(
    validation.confirmed.filter((q) => q.ref === "S1").flatMap((q) => q.ranges)
      .length,
    2,
  );
  assert.equal(validation.metrics.verifiedQuotationCount, 41);
});
test("failed pre-dispatch history persists explicit unknown inclusion instead of implying supplied context", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const history = createQueryHistory(db),
      f = mockService(history);
    f.service.context.build = () => {
      throw Error("mock pre-dispatch failure");
    };
    const result = await f.service.ask(question);
    assert.equal(result.status, 502);
    assert.equal(f.calls(), 0);
    const saved = history.list().items[0].result;
    assert.equal(saved.sources[0].included_in_context, null);
    assert.equal(saved.providerRequest, null);
    assert.equal(saved.modelResponse, null);
  } finally {
    db.close();
  }
});
