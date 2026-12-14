import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { evaluate, observationScore } from "../docs/day25/evaluation/run.mjs";
test("versioned corpus reproduces chunk/evidence mappings and both ten-query retrieval comparisons", async () => {
  const first = await evaluate(),
    second = await evaluate();
  assert.deepEqual(first, second);
  assert.equal(first.results.length, 10);
  assert.equal(first.turns.length, 24);
  for (const row of first.results) {
    assert.equal(row.reconstructedOracle.evidenceScore.success, true);
    assert.equal(row.observed.citationPrecision, null);
    assert(
      row.original.evidenceScore.recall >= 0 &&
        row.original.evidenceScore.recall <= 1,
    );
  }
});
test("scoring detects wrong evidence, obsolete goals and lost constraints", async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL("../docs/day25/evaluation/manifest.json", import.meta.url),
    ),
  );
  const message = {
    expectedStandalone: "standalone",
    expectedEvidence: ["cache.expiry"],
    expectedMemory: {
      goal: "Deploy SKU-AB_42 v2.5.0",
      constraints: ["latency <30 ms"],
    },
  };
  const evidence = manifest.evidence.find((e) => e.id === "cache.expiry");
  const good = {
    standaloneQuestion: "standalone",
    memory: [
      message.expectedMemory.goal,
      ...message.expectedMemory.constraints,
    ],
    citations: [
      {
        evidenceId: evidence.id,
        document: evidence.document,
        start: evidence.start,
        end: evidence.end,
        text: evidence.text,
      },
    ],
  };
  assert.deepEqual(observationScore(message, good, manifest), {
    reconstructionExact: true,
    memoryRetention: 1,
    obsoleteGoalAbsent: true,
    citationPrecision: 1,
    citationRecall: 1,
  });
  const bad = observationScore(
    message,
    {
      ...good,
      standaloneQuestion: "wrong",
      memory: ["Deploy SKU-AB_42 v2.4.0"],
      citations: [{ ...good.citations[0], text: "fabricated" }],
    },
    manifest,
  );
  assert.equal(bad.memoryRetention, 0);
  assert.equal(bad.obsoleteGoalAbsent, false);
  assert.equal(bad.citationPrecision, 0);
  assert.equal(bad.reconstructionExact, false);
});

test("recorded reconstructions are retrieved separately and all later memory turns are scored", async () => {
  const result = await evaluate({
    "cache.03": {
      standaloneQuestion: "zzzzunmatchedterm",
      memory: [],
      citations: [],
    },
    "cache.08": { memory: ["Deploy SKU-AB_42 v2.4.0"], citations: [] },
  });
  const retrieval = result.results.find((row) => row.id === "cache.03");
  assert.equal(retrieval.reconstructedObserved.evidenceScore.recall, 0);
  assert.equal(retrieval.reconstructedOracle.evidenceScore.recall, 1);
  const memory = result.turns.find((row) => row.id === "cache.08").observed;
  assert.equal(memory.obsoleteGoalAbsent, false);
  assert.equal(memory.memoryRetention, 0);
});
