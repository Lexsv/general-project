import { migrateChunkApproval } from "../../../backend/knowledge-chunk-approval.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createKnowledgeDocuments } from "../../../backend/knowledge-documents.mjs";
import { createChunkStore } from "../../../backend/knowledge-chunk-store.mjs";
import { LexicalRetrievalService } from "../../../backend/knowledge-lexical.mjs";

const here = new URL("./", import.meta.url);
const json = async (url) => JSON.parse(await readFile(url, "utf8"));
const hash = (text) => createHash("sha256").update(text).digest("hex");
export function retrievalScore(expected, retrieved) {
  const want = new Set(expected),
    got = new Set(retrieved);
  const matched = [...want].filter((id) => got.has(id)).length;
  return {
    success: matched === want.size,
    recall: want.size ? matched / want.size : null,
    precision: got.size ? matched / got.size : 0,
  };
}
export function observationScore(message, observation, manifest) {
  if (!observation)
    return {
      reconstructionExact: null,
      memoryRetention: null,
      citationPrecision: null,
      citationRecall: null,
    };
  const expectedMemory = [
    message.expectedMemory.goal,
    ...message.expectedMemory.constraints,
  ];
  const memory = observation.memory ?? [];
  const quotes = observation.citations ?? [];
  const correct = quotes.filter((q) => {
    const evidence = manifest.evidence.find((e) => e.id === q.evidenceId);
    return (
      evidence &&
      message.expectedEvidence?.includes(evidence.id) &&
      q.document === evidence.document &&
      q.start === evidence.start &&
      q.end === evidence.end &&
      q.text === evidence.text
    );
  });
  return {
    reconstructionExact: message.expectedStandalone
      ? observation.standaloneQuestion === message.expectedStandalone
      : null,
    memoryRetention:
      expectedMemory.filter((value) => memory.includes(value)).length /
      expectedMemory.length,
    obsoleteGoalAbsent: !memory.some(
      (value) =>
        message.expectedMemory.goal.includes("v2.5.0") &&
        value.includes("v2.4.0"),
    ),
    citationPrecision: message.expectedEvidence
      ? quotes.length
        ? correct.length / quotes.length
        : 0
      : null,
    citationRecall: message.expectedEvidence
      ? new Set(correct.map((q) => q.evidenceId)).size /
        message.expectedEvidence.length
      : null,
  };
}
export async function evaluate(observations = {}) {
  const manifest = await json(new URL("manifest.json", here));
  const scenarios = (await json(new URL("../conversations.json", here)))
    .scenarios;
  const dir = await mkdtemp(join(tmpdir(), "day25-evaluation-"));
  const db = new DatabaseSync(join(dir, "evaluation.sqlite"));
  let docs, chunks;
  try {
    docs = createKnowledgeDocuments(db, join(dir, "originals"));
    chunks = createChunkStore(db, docs, undefined, { chunkApprovals: true });
    migrateChunkApproval(db);
    const ids = new Map(),
      chunkIds = new Map();
    for (const document of manifest.documents) {
      const text = await readFile(
        new URL("corpus/" + document.file, here),
        "utf8",
      );
      assert.equal(
        hash(text),
        document.sha256,
        "Corpus hash changed: " + document.file,
      );
      const id = docs.add(document.file, Buffer.from(text)).document_id;
      for (
        let attempt = 0;
        attempt < 500 && docs.metadata(id).processing_status !== "Ready";
        attempt++
      )
        await delay(2);
      assert.equal(docs.metadata(id).processing_status, "Ready");
      ids.set(document.file, id);
      const batch = chunks.generate(
        id,
        manifest.configuration.strategy,
        manifest.configuration.settings,
      ).batch_id;
      await chunks.idle();
      chunks.approve(batch);
      const rows = db
        .prepare(
          "SELECT payload FROM knowledge_chunks WHERE batch_id=? ORDER BY chunk_index",
        )
        .all(batch)
        .map((row) => JSON.parse(row.payload));
      assert.equal(rows.length, document.expectedChunks.length);
      for (const [i, row] of rows.entries()) {
        const expected = document.expectedChunks[i];
        assert.equal(row.content_hash, expected.sha256);
        assert.equal(row.start_offset, expected.start);
        assert.equal(row.end_offset, expected.end);
        chunkIds.set(row.chunk_id, expected.id);
      }
      for (const evidence of manifest.evidence.filter(
        (e) => e.document === document.id,
      )) {
        assert.equal(
          Array.from(text).slice(evidence.start, evidence.end).join(""),
          evidence.text,
        );
        assert(
          evidence.chunks.every((id) =>
            document.expectedChunks.some(
              (c) =>
                c.id === id &&
                c.start <= evidence.start &&
                c.end >= evidence.end,
            ),
          ),
        );
      }
    }
    const service = new LexicalRetrievalService(db),
      results = [];
    for (const scenario of scenarios) {
      assert.equal(scenario.messages.length, 12);
      assert.equal(
        scenario.messages.filter((m) => m.context_dependent).length,
        5,
      );
      for (const message of scenario.messages.filter(
        (m) => m.context_dependent,
      )) {
        const modes = {};
        for (const [mode, question] of [
          ["original", message.text],
          ["reconstructedOracle", message.expectedStandalone],
          ...(typeof observations[message.id]?.standaloneQuestion === "string"
            ? [
                [
                  "reconstructedObserved",
                  observations[message.id].standaloneQuestion,
                ],
              ]
            : []),
        ]) {
          const sources = service.retrieve(
            {
              ...manifest.configuration,
              question,
              documentIds: scenario.documents.map((file) => ids.get(file)),
            },
            {},
          );
          const retrievedChunks = sources
            .map((s) => chunkIds.get(s.chunk_id))
            .sort();
          const evidenceIds = manifest.evidence
            .filter((e) => e.chunks.some((id) => retrievedChunks.includes(id)))
            .map((e) => e.id);
          modes[mode] = {
            chunks: retrievedChunks,
            evidence: evidenceIds,
            chunkScore: retrievalScore(message.expectedChunks, retrievedChunks),
            evidenceScore: retrievalScore(
              message.expectedEvidence,
              evidenceIds,
            ),
          };
        }
        results.push({
          id: message.id,
          ...modes,
          observed: observationScore(
            message,
            observations[message.id],
            manifest,
          ),
        });
      }
    }
    const aggregate = Object.fromEntries(
      ["original", "reconstructedOracle"].map((mode) => [
        mode,
        {
          evidenceSuccessRate:
            results.filter((r) => r[mode].evidenceScore.success).length /
            results.length,
          meanEvidenceRecall:
            results.reduce((n, r) => n + r[mode].evidenceScore.recall, 0) /
            results.length,
          meanEvidencePrecision:
            results.reduce((n, r) => n + r[mode].evidenceScore.precision, 0) /
            results.length,
        },
      ]),
    );
    return {
      corpusVersion: manifest.version,
      configuration: manifest.configuration,
      execution:
        "offline production chunking + FTS5; oracle reconstruction, not measured model quality",
      aggregate,
      turns: scenarios.flatMap((scenario) =>
        scenario.messages.map((message) => ({
          id: message.id,
          observed: observationScore(
            message,
            observations[message.id],
            manifest,
          ),
        })),
      ),
      results,
    };
  } finally {
    await chunks?.close();
    await docs?.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const observations = process.argv[2] ? await json(process.argv[2]) : {};
  console.log(JSON.stringify(await evaluate(observations), null, 2));
}
