# Day 25 reproducible conversational evaluation

Run from `d21` with the existing dependencies and Node SQLite support:

```sh
node docs/day25/evaluation/run.mjs
node --test backend/conversational-evaluation.node-test.mjs
```

The runner creates and removes a disposable SQLite database, imports the four
synthetic UTF-8 documents, uses the production chunk generator, approval mechanism
and FTS5/BM25 retriever, and verifies corpus hashes, evidence spans and chunk
mappings. It never loads credentials, calls providers, or touches existing data.
The existing scenarios retain 12 messages and five contextual questions each.

`manifest.json` fixes corpus version `day25-synthetic-v1`, source SHA-256 hashes,
Unicode code-point spans (zero-based, end-exclusive), stable evidence IDs and
chunk IDs, and the complete configuration. Fixed Size uses 500 characters and no
overlap. Each source fits one chunk. Lexical Top K is 2, threshold is disabled,
Query Analysis is off, and document scope is the scenario's two source files.
Runtime database IDs are mapped to stable chunk IDs by source hash and offsets.
The runner normalizes retrieval order to stable IDs; this corpus has only two
eligible documents per scenario, so random ID tie-breaks cannot alter Top K membership.

Each contextual message in `../conversations.json` identifies its expected
standalone question, evidence, source documents, chunks, goal and constraints.
Original and oracle-reconstructed queries use exactly the same approved corpus
and configuration. The oracle is a fixed expected question, not a model-quality
claim. No paid evaluation was run. The coarse one-chunk-per-document corpus tests
reproducibility and scope; it is not a representative retrieval benchmark.

## Scoring

For each query, expected evidence is the set named on that message. Retrieved
evidence is every manifest evidence span wholly contained in a returned chunk.
Evidence success is 1 only if **all** expected evidence is retrieved. Recall is
intersection/expected; precision is intersection/retrieved. Empty retrieval has
precision 0. The same formulas are reported for stable chunk IDs. Aggregate
scores are macro averages across the ten contextual queries. Unrelated spans
within a relevant chunk count against evidence precision.

Model-dependent evaluation is separate. Optionally pass an observations JSON file:

```sh
node docs/day25/evaluation/run.mjs /absolute/path/to/observations.json
```

The object is keyed by message ID (e.g. `cache.05`). All 24 turns receive memory
scoring, including the changed constraints and version after turn 8. Contextual
queries with an observed standalone question also run `reconstructedObserved`
retrieval against the same corpus; it is reported separately from the oracle.
Each entry contains:

- `standaloneQuestion`: the reconstruction actually produced.
- `memory`: an array of canonical goal/constraint strings observed in saved memory.
- `citations`: objects with `evidenceId`, `document`, `start`, `end`, and `text`.

Reconstruction exact match is a strict reproducible baseline; a semantically
valid paraphrase requires a separately recorded human decision. Goal/constraint
retention is the fraction of expected canonical strings present. An obsolete
v2.4.0 goal after the v2.5.0 update fails `obsoleteGoalAbsent`. Citation precision
requires a relevant expected evidence ID, correct source, exact offsets and exact
quoted text. Citation recall measures expected evidence covered by correct quotes.
Missing observations yield null, never a fabricated pass. Empty citations for a
query requiring evidence score zero. A scenario passes model evaluation only when
all five reconstructions, goals/constraints, obsolete-goal checks and citation
scores pass. Retention and citation checks can also be applied to the remaining
messages using their explicit `check` and `expectedMemory` contracts; unsupported
password/price requests must abstain and must not fabricate evidence.

The checked-in `offline-results.json` records a local offline run. It establishes
reproducibility of retrieval, not production model accuracy, semantic citation
entailment, or vector/hybrid performance. New corpus/configuration changes require
a new version and regenerated mappings, never silent edits to these expectations.
